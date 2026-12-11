// Tes skenario ujung-ke-ujung alur pembayaran & job otomatis dengan MySQL sungguhan
// (docs/payment-flow.md §11 skenario 1, 2, dan 8). Hanya jalan jika DB_TEST=1.
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const request = require('supertest');
const { createTestCategory, deleteTestCategory } = require('./helpers/testCategory');

test(
  'skenario pembayaran ujung-ke-ujung (skenario 1, 2, dan 8) ke database',
  { skip: process.env.DB_TEST !== '1' },
  async (t) => {
    const knex = require('knex')(require('../knexfile'));
    const db = require('../src/config/db');
    const env = require('../src/config/env');
    const createApp = require('../src/app');
    const { createGateway } = require('../src/payments/gateway');
    const { sign } = require('../src/payments/signature');
    const { signToken } = require('../src/utils/token');

    const suffix = randomUUID().slice(0, 8);
    const ids = {
      customer: randomUUID(),
      providerUser: randomUUID(),
      admin: randomUUID(),
      provider: randomUUID(),
      service: randomUUID(),
    };
    const recordedEventIds = [];
    const sentOtps = [];

    t.after(async () => {
      const bookingRows = await knex('bookings')
        .where({ provider_id: ids.provider })
        .select('id', 'code');
      const bookingIds = bookingRows.map((row) => row.id);
      const bookingCodes = bookingRows.map((row) => row.code);

      const payoutRows = await knex('payouts')
        .where({ provider_id: ids.provider })
        .select('id', 'gateway_transfer_id');
      const payoutIds = payoutRows.map((row) => row.id);
      const transferIds = payoutRows.map((row) => row.gateway_transfer_id).filter(Boolean);

      const accountIds = await knex('provider_bank_accounts')
        .where({ provider_id: ids.provider })
        .pluck('id');
      const invoiceIds = bookingIds.length
        ? await knex('payments').whereIn('booking_id', bookingIds).pluck('gateway_invoice_id')
        : [];

      await knex('admin_actions').where({ admin_id: ids.admin }).del();
      if (recordedEventIds.length) {
        await knex('gateway_events').whereIn('event_id', recordedEventIds).del();
      }
      if (invoiceIds.length) {
        const placeholders = invoiceIds.map(() => '?').join(', ');
        await knex('gateway_events')
          .whereRaw(
            `JSON_UNQUOTE(JSON_EXTRACT(payload, '$.invoice_id')) IN (${placeholders})`,
            invoiceIds,
          )
          .del();
      }
      if (transferIds.length) {
        const placeholders = transferIds.map(() => '?').join(', ');
        await knex('gateway_events')
          .whereRaw(
            `JSON_UNQUOTE(JSON_EXTRACT(payload, '$.transfer_id')) IN (${placeholders})`,
            transferIds,
          )
          .del();
      }
      if (payoutIds.length) {
        await knex('mock_gateway_transfers').whereIn('reference', payoutIds).del();
      }
      if (bookingCodes.length) {
        await knex('mock_gateway_invoices').whereIn('reference', bookingCodes).del();
      }

      await knex('ledger_entries').where({ provider_id: ids.provider }).del();
      await knex('payouts').where({ provider_id: ids.provider }).del();
      if (accountIds.length) {
        await knex('bank_account_otps').whereIn('bank_account_id', accountIds).del();
      }
      await knex('provider_bank_accounts').where({ provider_id: ids.provider }).del();

      if (bookingIds.length) {
        await knex('payments').whereIn('booking_id', bookingIds).del();
        await knex('booking_status_history').whereIn('booking_id', bookingIds).del();
        await knex('bookings').whereIn('id', bookingIds).del();
      }

      await knex('services').where({ provider_id: ids.provider }).del();
      await knex('provider_availability').where({ provider_id: ids.provider }).del();
      await knex('provider_profiles').where({ id: ids.provider }).del();
      await knex('users').whereIn('id', [ids.customer, ids.providerUser, ids.admin]).del();
      await deleteTestCategory(knex, suffix);
      await knex.destroy();
      await db.closePool();
    });

    await knex.migrate.latest();
    const category = await createTestCategory(knex, suffix);

    await knex('users').insert([
      {
        id: ids.customer,
        role: 'customer',
        full_name: 'Uji Pelanggan Skenario',
        email: `uji-scen-cust-${suffix}@djc.test`,
        phone: '+6281299990031',
        password_hash: 'x',
      },
      {
        id: ids.providerUser,
        role: 'provider',
        full_name: 'Uji Penyedia Skenario',
        email: `uji-scen-prov-${suffix}@djc.test`,
        phone: '+6281299990032',
        password_hash: 'x',
      },
      {
        id: ids.admin,
        role: 'admin',
        full_name: 'Uji Admin Skenario',
        email: `uji-scen-admin-${suffix}@djc.test`,
        phone: '+6281299990033',
        password_hash: 'x',
      },
    ]);

    await knex('provider_profiles').insert({
      id: ids.provider,
      user_id: ids.providerUser,
      display_name: 'Uji Penyedia Skenario',
      alumni_reg_no: `UJI-SC-${suffix}`,
      city: 'Kota Bandung',
      address_detail: 'Jl. Uji Skenario No. 1',
      lat: -6.9,
      lng: 107.6,
      public_lat: -6.9,
      public_lng: 107.6,
      verification_status: 'verified',
    });

    await knex('provider_availability').insert({
      id: randomUUID(),
      provider_id: ids.provider,
      day_of_week: 1,
      start_time: '08:00',
      end_time: '16:00',
    });

    await knex('services').insert({
      id: ids.service,
      provider_id: ids.provider,
      category_id: category.id,
      title: 'Layanan Skenario 150k',
      pricing_type: 'fixed',
      price_amount: 150000,
      service_mode: 'at_provider',
    });

    // Senin 2 November 2026 pukul 10.00 WIB
    let clockNow = new Date('2026-11-02T03:00:00.000Z');
    let app;
    const gateway = createGateway({
      now: () => clockNow,
      schedule: () => null,
      notify: async (event) => {
        recordedEventIds.push(event.event_id);
        const body = JSON.stringify(event);
        await request(app)
          .post('/api/v1/payments/webhook')
          .set('content-type', 'application/json')
          .set('x-mock-signature', sign(env.payments.mockSecret, body))
          .send(body);
      },
    });
    const mailer = {
      async sendBankOtp(payload) {
        sentOtps.push(payload);
      },
    };
    app = createApp({ gateway, mailer, now: () => clockNow });
    const jobs = app.locals.jobs;

    const asCustomer = `Bearer ${signToken({ id: ids.customer, role: 'customer' }).token}`;
    const asProvider = `Bearer ${signToken({ id: ids.providerUser, role: 'provider' }).token}`;
    const asAdmin = `Bearer ${signToken({ id: ids.admin, role: 'admin' }).token}`;

    let scenario1BookingId;

    await t.test('Skenario 1: pesan → bayar → auto-confirm → rekening → cairkan', async () => {
      const created = await request(app)
        .post('/api/v1/bookings')
        .set('Authorization', asCustomer)
        .send({
          service_id: ids.service,
          scheduled_date: '2026-11-09',
          start_time: '09:00',
          service_mode: 'at_provider',
        });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      scenario1BookingId = created.body.data.id;

      const payRes = await request(app)
        .post(`/api/v1/bookings/${scenario1BookingId}/pay`)
        .set('Authorization', asCustomer)
        .send({});
      assert.equal(payRes.status, 200, JSON.stringify(payRes.body));

      const payment1 = await knex('payments').where({ booking_id: scenario1BookingId }).first();
      assert.ok(payment1);
      await gateway.payInvoice(payment1.gateway_invoice_id, { outcome: 'success' });

      // Maju ke tanggal jadwal (Senin 9 Nov 2026 10.00 WIB), lalu start dan finish.
      clockNow = new Date('2026-11-09T03:00:00.000Z');
      const started = await request(app)
        .post(`/api/v1/bookings/${scenario1BookingId}/start`)
        .set('Authorization', asProvider)
        .send({});
      assert.equal(started.status, 200, JSON.stringify(started.body));

      const finished = await request(app)
        .post(`/api/v1/bookings/${scenario1BookingId}/finish`)
        .set('Authorization', asProvider)
        .send({});
      assert.equal(finished.status, 200, JSON.stringify(finished.body));

      // Tanpa konfirmasi pelanggan, maju 25 jam lalu jalankan auto-confirm.
      clockNow = new Date(clockNow.getTime() + 25 * 3600 * 1000);
      const confirmJob = await jobs.run('auto-confirm');
      assert.ok(confirmJob.processed >= 1);

      const bookingRow = await knex('bookings').where({ id: scenario1BookingId }).first();
      assert.equal(bookingRow.status, 'completed');

      const heldSummary = await request(app)
        .get('/api/v1/provider/earnings/summary')
        .set('Authorization', asProvider);
      assert.equal(heldSummary.status, 200);
      assert.equal(heldSummary.body.data.held, 135000);
      assert.equal(heldSummary.body.data.available, 0);

      // Tambah rekening dan verifikasi OTP dari mailer palsu.
      const addBank = await request(app)
        .post('/api/v1/provider/bank-account')
        .set('Authorization', asProvider)
        .send({
          bank_code: 'BCA',
          account_number: '1234567890',
          holder_name: 'Uji Penyedia Skenario',
        });
      assert.equal(addBank.status, 202, JSON.stringify(addBank.body));
      assert.equal(sentOtps.length, 1);

      const verifyRes = await request(app)
        .post('/api/v1/provider/bank-account/verify-otp')
        .set('Authorization', asProvider)
        .send({ code: sentOtps[0].code });
      assert.equal(verifyRes.status, 200, JSON.stringify(verifyRes.body));

      // Maju 72 jam → masa tahan & cooldown rekening selesai → available 135000.
      clockNow = new Date(clockNow.getTime() + 72 * 3600 * 1000);
      const availSummary = await request(app)
        .get('/api/v1/provider/earnings/summary')
        .set('Authorization', asProvider);
      assert.equal(availSummary.status, 200);
      assert.equal(availSummary.body.data.available, 135000);
      assert.equal(availSummary.body.data.held, 0);

      // Cairkan dana → 201, net_amount 132500.
      const payoutRes = await request(app)
        .post('/api/v1/provider/payouts')
        .set('Authorization', asProvider)
        .set('Idempotency-Key', `scen-1-payout-${suffix}`)
        .send({});
      assert.equal(payoutRes.status, 201, JSON.stringify(payoutRes.body));
      assert.equal(payoutRes.body.data.net_amount, 132500);

      const payoutRow = await knex('payouts').where({ id: payoutRes.body.data.id }).first();
      assert.ok(payoutRow.gateway_transfer_id);

      await gateway.settleTransfer(payoutRow.gateway_transfer_id);

      const settledSummary = await request(app)
        .get('/api/v1/provider/earnings/summary')
        .set('Authorization', asProvider);
      assert.equal(settledSummary.status, 200);
      assert.equal(settledSummary.body.data.paid_out, 135000);
      assert.equal(settledSummary.body.data.available, 0);
      assert.equal(settledSummary.body.data.processing, 0);
    });

    await t.test(
      'Skenario 2: pesanan tidak dibayar melewati batas waktu menjadi expired',
      async () => {
        const created = await request(app)
          .post('/api/v1/bookings')
          .set('Authorization', asCustomer)
          .send({
            service_id: ids.service,
            scheduled_date: '2026-11-16',
            start_time: '10:00',
            service_mode: 'at_provider',
          });
        assert.equal(created.status, 201, JSON.stringify(created.body));
        const booking2Id = created.body.data.id;

        const payRes = await request(app)
          .post(`/api/v1/bookings/${booking2Id}/pay`)
          .set('Authorization', asCustomer)
          .send({});
        assert.equal(payRes.status, 200, JSON.stringify(payRes.body));
        const payment2 = await knex('payments').where({ booking_id: booking2Id }).first();
        assert.ok(payment2);

        // Maju 31 menit lalu jalankan job kedaluwarsa.
        clockNow = new Date(clockNow.getTime() + 31 * 60 * 1000);
        const expireJob = await jobs.run('expire-payments');
        assert.ok(expireJob.processed >= 1);

        const bookingRow = await knex('bookings').where({ id: booking2Id }).first();
        assert.equal(bookingRow.status, 'expired');

        const mockInvoice = await knex('mock_gateway_invoices')
          .where({ id: payment2.gateway_invoice_id })
          .first();
        assert.equal(mockInvoice.status, 'expired');

        const ledgerRows = await knex('ledger_entries').where({ booking_id: booking2Id });
        assert.equal(ledgerRows.length, 0);
      },
    );

    await t.test(
      'Skenario 8: refund admin setelah dicairkan membuat saldo minus dan dilewati pencairan terjadwal',
      async () => {
        const refundRes = await request(app)
          .post(`/api/v1/admin/bookings/${scenario1BookingId}/refund`)
          .set('Authorization', asAdmin)
          .send({ reason: 'Sengketa pelanggan terbukti valid oleh admin.' });
        assert.equal(refundRes.status, 200, JSON.stringify(refundRes.body));
        assert.equal(refundRes.body.data.status, 'refunded');

        const negSummary = await request(app)
          .get('/api/v1/provider/earnings/summary')
          .set('Authorization', asProvider);
        assert.equal(negSummary.status, 200);
        assert.equal(negSummary.body.data.available, -135000);

        const blockedPayout = await request(app)
          .post('/api/v1/provider/payouts')
          .set('Authorization', asProvider)
          .set('Idempotency-Key', `scen-8-neg-${suffix}`)
          .send({});
        assert.equal(blockedPayout.status, 422);
        assert.equal(blockedPayout.body.error.details[0].reason, 'NEGATIVE_BALANCE');

        const payoutsBefore = Number(
          (await knex('payouts').where({ provider_id: ids.provider }).count('* as n').first()).n,
        );

        // Set jam ke Senin berikutnya 08.05 WIB (16 Nov 2026 01.05 UTC).
        clockNow = new Date('2026-11-16T01:05:00.000Z');
        const schedJob = await jobs.run('scheduled-payouts');
        assert.equal(schedJob.skipped, undefined);

        const payoutsAfter = Number(
          (await knex('payouts').where({ provider_id: ids.provider }).count('* as n').first()).n,
        );
        assert.equal(payoutsAfter, payoutsBefore);
      },
    );
  },
);
