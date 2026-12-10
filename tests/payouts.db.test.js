// Tes integrasi pendapatan, rekening ber-OTP, cooldown, pencairan bersamaan, dan webhook transfer
// dengan MySQL sungguhan. Hanya jalan jika DB_TEST=1. Data uji dihapus kembali di t.after.
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const request = require('supertest');
const { createTestCategory, deleteTestCategory } = require('./helpers/testCategory');

test(
  'siklus pendapatan penyedia, rekening OTP cooldown, pencairan bersamaan, dan webhook transfer',
  { skip: process.env.DB_TEST !== '1' },
  async (t) => {
    const knex = require('knex')(require('../knexfile'));
    const db = require('../src/config/db');
    const env = require('../src/config/env');
    const createApp = require('../src/app');
    const ledgerRepository = require('../src/repositories/ledgerRepository');
    const { createGateway } = require('../src/payments/gateway');
    const { sign } = require('../src/payments/signature');
    const { signToken } = require('../src/utils/token');

    const suffix = randomUUID().slice(0, 8);
    const ids = {
      customer: randomUUID(),
      providerUser: randomUUID(),
      provider: randomUUID(),
      service: randomUUID(),
      bookings: [randomUUID(), randomUUID(), randomUUID()],
    };
    const recordedEventIds = [];
    const sentOtps = [];

    t.after(async () => {
      const payoutRows = await knex('payouts')
        .where({ provider_id: ids.provider })
        .select('id', 'gateway_transfer_id');
      const payoutIds = payoutRows.map((row) => row.id);
      const transferIds = payoutRows.map((row) => row.gateway_transfer_id).filter(Boolean);
      const accountIds = await knex('provider_bank_accounts')
        .where({ provider_id: ids.provider })
        .pluck('id');

      if (recordedEventIds.length) {
        await knex('gateway_events').whereIn('event_id', recordedEventIds).del();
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
      await knex('mock_gateway_settings').where({ id: 1 }).update({ next_transfer_outcome: null });
      await knex('ledger_entries').where({ provider_id: ids.provider }).del();
      await knex('payouts').where({ provider_id: ids.provider }).del();
      if (accountIds.length) {
        await knex('bank_account_otps').whereIn('bank_account_id', accountIds).del();
      }
      await knex('provider_bank_accounts').where({ provider_id: ids.provider }).del();
      await knex('booking_status_history').whereIn('booking_id', ids.bookings).del();
      await knex('bookings').whereIn('id', ids.bookings).del();
      await knex('services').where({ id: ids.service }).del();
      await knex('provider_profiles').where({ id: ids.provider }).del();
      await knex('users').whereIn('id', [ids.customer, ids.providerUser]).del();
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
        full_name: 'Uji Pelanggan Payout',
        email: `uji-pelanggan-pay-${suffix}@djc.test`,
        phone: '+6281299990021',
        password_hash: 'x',
      },
      {
        id: ids.providerUser,
        role: 'provider',
        full_name: 'Uji Penyedia Payout',
        email: `uji-penyedia-pay-${suffix}@djc.test`,
        phone: '+6281299990022',
        password_hash: 'x',
      },
    ]);

    await knex('provider_profiles').insert({
      id: ids.provider,
      user_id: ids.providerUser,
      display_name: 'Uji Penyedia Payout',
      alumni_reg_no: `UJI-P-${suffix}`,
      city: 'Kota Bandung',
      address_detail: 'Jl. Uji Payout No. 1',
      lat: -6.9,
      lng: 107.6,
      public_lat: -6.9,
      public_lng: 107.6,
      verification_status: 'verified',
    });

    await knex('services').insert({
      id: ids.service,
      provider_id: ids.provider,
      category_id: category.id,
      title: 'Layanan Uji Payout 150k',
      pricing_type: 'fixed',
      price_amount: 150000,
      service_mode: 'at_provider',
    });

    let clockNow = new Date('2026-11-02T03:00:00.000Z'); // Senin 2 Nov 2026 10.00 WIB
    const availableAt = new Date(clockNow.getTime() + 3 * 24 * 3600 * 1000);

    for (let i = 0; i < ids.bookings.length; i += 1) {
      const bookingId = ids.bookings[i];
      await knex('bookings').insert({
        id: bookingId,
        code: `DJC-P${i + 1}${suffix.slice(0, 6).toUpperCase()}`,
        status: 'completed',
        customer_id: ids.customer,
        provider_id: ids.provider,
        service_id: ids.service,
        scheduled_date: '2026-11-02',
        start_time: `${String(9 + i * 2).padStart(2, '0')}:00:00`,
        service_mode: 'at_provider',
        pricing_type_snapshot: 'fixed',
        unit_price_snapshot: 150000,
        quantity: 1,
        estimated_total: 150000,
        final_total: 150000,
        price_total: 150000,
        commission_amount: 15000,
        completed_at: clockNow,
      });
      await ledgerRepository.insertCompletion(db.getPool(), {
        providerId: ids.provider,
        bookingId,
        priceTotal: 150000,
        commissionAmount: 15000,
        availableAt,
      });
    }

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

    const asProvider = `Bearer ${signToken({ id: ids.providerUser, role: 'provider' }).token}`;

    // (a) Ringkasan awal: held 405000, available 0; POST pencairan → 422 NO_BANK_ACCOUNT.
    const summaryA = await request(app)
      .get('/api/v1/provider/earnings/summary')
      .set('Authorization', asProvider);
    assert.equal(summaryA.status, 200, JSON.stringify(summaryA.body));
    assert.equal(summaryA.body.data.held, 405000);
    assert.equal(summaryA.body.data.available, 0);
    assert.equal(summaryA.body.data.can_withdraw, false);
    assert.equal(summaryA.body.data.reason, 'NO_BANK_ACCOUNT');

    const payoutNoBank = await request(app)
      .post('/api/v1/provider/payouts')
      .set('Authorization', asProvider)
      .set('Idempotency-Key', `db-no-bank-${suffix}`)
      .send({});
    assert.equal(payoutNoBank.status, 422);
    assert.equal(payoutNoBank.body.error.details[0].reason, 'NO_BANK_ACCOUNT');

    // (b) Tambah rekening + verifikasi OTP → cooldown 24 jam → maju 1 jam → 422 BANK_ACCOUNT_COOLDOWN.
    const addBank = await request(app)
      .post('/api/v1/provider/bank-account')
      .set('Authorization', asProvider)
      .send({
        bank_code: 'BCA',
        account_number: '1234567890',
        holder_name: 'Uji Penyedia Payout',
      });
    assert.equal(addBank.status, 202, JSON.stringify(addBank.body));
    assert.equal(sentOtps.length, 1);

    const verified = await request(app)
      .post('/api/v1/provider/bank-account/verify-otp')
      .set('Authorization', asProvider)
      .send({ code: sentOtps[0].code });
    assert.equal(verified.status, 200, JSON.stringify(verified.body));
    assert.equal(
      new Date(verified.body.data.active.usable_from).getTime(),
      clockNow.getTime() + 24 * 3600 * 1000,
    );

    clockNow = new Date(clockNow.getTime() + 1 * 3600 * 1000);
    const payoutCooldown = await request(app)
      .post('/api/v1/provider/payouts')
      .set('Authorization', asProvider)
      .set('Idempotency-Key', `db-cooldown-${suffix}`)
      .send({});
    assert.equal(payoutCooldown.status, 422);
    assert.equal(payoutCooldown.body.error.details[0].reason, 'BANK_ACCOUNT_COOLDOWN');

    // (c) Maju 72 jam → available 405000, held 0; 2 pencairan 300000 bersamaan → 1x 201 & 1x 422 EXCEEDS_AVAILABLE.
    clockNow = new Date(clockNow.getTime() + 72 * 3600 * 1000);
    const summaryC = await request(app)
      .get('/api/v1/provider/earnings/summary')
      .set('Authorization', asProvider);
    assert.equal(summaryC.status, 200);
    assert.equal(summaryC.body.data.available, 405000);
    assert.equal(summaryC.body.data.held, 0);
    assert.equal(summaryC.body.data.can_withdraw, true);

    const [res1, res2] = await Promise.all([
      request(app)
        .post('/api/v1/provider/payouts')
        .set('Authorization', asProvider)
        .set('Idempotency-Key', `db-race-1-${suffix}`)
        .send({ amount: 300000 }),
      request(app)
        .post('/api/v1/provider/payouts')
        .set('Authorization', asProvider)
        .set('Idempotency-Key', `db-race-2-${suffix}`)
        .send({ amount: 300000 }),
    ]);

    const raceResults = [res1, res2];
    const winner = raceResults.find((r) => r.status === 201);
    const loser = raceResults.find((r) => r.status === 422);
    assert.ok(
      winner,
      `Harus ada satu pencairan 201: ${JSON.stringify(raceResults.map((r) => r.body))}`,
    );
    assert.ok(
      loser,
      `Harus ada satu pencairan 422: ${JSON.stringify(raceResults.map((r) => r.body))}`,
    );
    assert.equal(loser.body.error.details[0].reason, 'EXCEEDS_AVAILABLE');

    // (d) Settle transfer payout pemenang → succeeded, paid_out 300000, available 105000, net 297500.
    const winnerRow = await knex('payouts').where({ id: winner.body.data.id }).first();
    assert.ok(winnerRow.gateway_transfer_id);
    assert.equal(Number(winnerRow.net_amount), 297500);

    await gateway.settleTransfer(winnerRow.gateway_transfer_id);

    const settledWinner = await knex('payouts').where({ id: winnerRow.id }).first();
    assert.equal(settledWinner.status, 'succeeded');

    const summaryD = await request(app)
      .get('/api/v1/provider/earnings/summary')
      .set('Authorization', asProvider);
    assert.equal(summaryD.status, 200);
    assert.equal(summaryD.body.data.paid_out, 300000);
    assert.equal(summaryD.body.data.available, 105000);
    assert.equal(summaryD.body.data.processing, 0);

    // (e) Transfer gagal → status failed, ledger payout_reversal +105000, available kembali 105000.
    await gateway.setNextTransferOutcome('failed');
    const failKey = `db-fail-${suffix}`;
    const failedReq = await request(app)
      .post('/api/v1/provider/payouts')
      .set('Authorization', asProvider)
      .set('Idempotency-Key', failKey)
      .send({ amount: 105000 });
    assert.equal(failedReq.status, 201, JSON.stringify(failedReq.body));

    const failedRow = await knex('payouts').where({ id: failedReq.body.data.id }).first();
    await gateway.settleTransfer(failedRow.gateway_transfer_id);

    const settledFailed = await knex('payouts').where({ id: failedRow.id }).first();
    assert.equal(settledFailed.status, 'failed');

    const reversal = await knex('ledger_entries')
      .where({ payout_id: failedRow.id, type: 'payout_reversal' })
      .first();
    assert.ok(reversal);
    assert.equal(Number(reversal.amount), 105000);

    const summaryE = await request(app)
      .get('/api/v1/provider/earnings/summary')
      .set('Authorization', asProvider);
    assert.equal(summaryE.status, 200);
    assert.equal(summaryE.body.data.available, 105000);
    assert.equal(summaryE.body.data.last_failed_payout.id, failedRow.id);

    // (f) Kunci idempotensi sama dikirim ulang → 200 dan jumlah payout tidak bertambah.
    const countBefore = await knex('payouts').where({ provider_id: ids.provider }).count('* as n');
    const replay = await request(app)
      .post('/api/v1/provider/payouts')
      .set('Authorization', asProvider)
      .set('Idempotency-Key', failKey)
      .send({ amount: 105000 });
    assert.equal(replay.status, 200);
    assert.equal(replay.body.data.id, failedRow.id);

    const countAfter = await knex('payouts').where({ provider_id: ids.provider }).count('* as n');
    assert.equal(Number(countAfter[0].n), Number(countBefore[0].n));
  },
);
