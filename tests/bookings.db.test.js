// Tes alur booking baru, pembayaran mock gateway, refund, dan ledger dengan MySQL sungguhan.
// Hanya jalan jika DB_TEST=1. Data uji dibuat dengan id acak lalu dihapus kembali di t.after.
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const request = require('supertest');
const { createTestCategory, deleteTestCategory } = require('./helpers/testCategory');

test(
  'siklus booking bayar dulu, webhook, refund, dan ledger ke database',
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
      otherProviderUser: randomUUID(),
      provider: randomUUID(),
      otherProvider: randomUUID(),
      fixed: randomUUID(),
    };
    const recordedEventIds = [];

    t.after(async () => {
      const bookings = await knex('bookings')
        .where({ provider_id: ids.provider })
        .select('id', 'code');
      const bookingIds = bookings.map((row) => row.id);
      const bookingCodes = bookings.map((row) => row.code);

      if (recordedEventIds.length) {
        await knex('gateway_events').whereIn('event_id', recordedEventIds).del();
      }
      if (bookingIds.length) {
        const invoiceIds = await knex('payments')
          .whereIn('booking_id', bookingIds)
          .pluck('gateway_invoice_id');
        if (invoiceIds.length) {
          const placeholders = invoiceIds.map(() => '?').join(', ');
          await knex('gateway_events')
            .whereRaw(
              `JSON_UNQUOTE(JSON_EXTRACT(payload, '$.invoice_id')) IN (${placeholders})`,
              invoiceIds,
            )
            .del();
        }
        await knex('ledger_entries').whereIn('booking_id', bookingIds).del();
        await knex('payments').whereIn('booking_id', bookingIds).del();
        await knex('booking_status_history').whereIn('booking_id', bookingIds).del();
        await knex('bookings').whereIn('id', bookingIds).del();
      }
      if (bookingCodes.length) {
        await knex('mock_gateway_invoices').whereIn('reference', bookingCodes).del();
      }
      await knex('services').where({ provider_id: ids.provider }).del();
      await knex('provider_availability').where({ provider_id: ids.provider }).del();
      await knex('provider_profiles').whereIn('id', [ids.provider, ids.otherProvider]).del();
      await knex('users')
        .whereIn('id', [ids.customer, ids.providerUser, ids.otherProviderUser])
        .del();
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
        full_name: 'Uji Pemesan',
        email: `uji-pemesan-${suffix}@djc.test`,
        phone: '+6281299990013',
        password_hash: 'x',
      },
      {
        id: ids.providerUser,
        role: 'provider',
        full_name: 'Uji Penyedia Booking',
        email: `uji-penyedia-${suffix}@djc.test`,
        phone: '+6281299990014',
        password_hash: 'x',
      },
      {
        id: ids.otherProviderUser,
        role: 'provider',
        full_name: 'Uji Penyedia Lain',
        email: `uji-penyedia-lain-${suffix}@djc.test`,
        phone: '+6281299990016',
        password_hash: 'x',
      },
    ]);
    await knex('provider_profiles').insert([
      {
        id: ids.provider,
        user_id: ids.providerUser,
        display_name: 'Uji Penyedia Booking',
        alumni_reg_no: `UJI-B-${suffix}`,
        city: 'Kota Bandung',
        address_detail: 'Jl. Uji No. 2',
        lat: -6.9,
        lng: 107.6,
        public_lat: -6.9,
        public_lng: 107.6,
        verification_status: 'verified',
      },
      {
        id: ids.otherProvider,
        user_id: ids.otherProviderUser,
        display_name: 'Uji Penyedia Lain',
        alumni_reg_no: `UJI-BL-${suffix}`,
        city: 'Kota Bandung',
        address_detail: 'Jl. Uji No. 9',
        lat: -6.9,
        lng: 107.6,
        public_lat: -6.9,
        public_lng: 107.6,
        verification_status: 'verified',
      },
    ]);
    await knex('provider_availability').insert({
      id: randomUUID(),
      provider_id: ids.provider,
      day_of_week: 1,
      start_time: '08:00',
      end_time: '16:00',
    });
    await knex('services').insert({
      id: ids.fixed,
      provider_id: ids.provider,
      category_id: category.id,
      title: 'Uji harga tetap 150k',
      pricing_type: 'fixed',
      price_amount: 150000,
      service_mode: 'at_provider',
    });

    // Senin 2 November 2026 pukul 10.00 WIB; jadwal pesanan adalah Senin minggu depan (2026-11-09).
    let clockNow = new Date('2026-11-02T03:00:00.000Z');
    const SCHEDULE_DATE = '2026-11-09';

    let app;
    const gateway = createGateway({
      now: () => clockNow,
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
    app = createApp({ gateway, now: () => clockNow });

    const asCustomer = `Bearer ${signToken({ id: ids.customer, role: 'customer' }).token}`;
    const asProvider = `Bearer ${signToken({ id: ids.providerUser, role: 'provider' }).token}`;
    const asOtherProvider = `Bearer ${
      signToken({ id: ids.otherProviderUser, role: 'provider' }).token
    }`;

    const bookAt = async (startTime) =>
      request(app).post('/api/v1/bookings').set('Authorization', asCustomer).send({
        service_id: ids.fixed,
        scheduled_date: SCHEDULE_DATE,
        start_time: startTime,
        service_mode: 'at_provider',
      });

    // (a) Pesan → pay → bayar sukses (notifikasi duplikat) → booking paid, riwayat & event 1 baris.
    const createdA = await bookAt('09:00');
    assert.equal(createdA.status, 201, JSON.stringify(createdA.body));
    const bookingA = createdA.body.data;
    assert.equal(bookingA.status, 'pending_payment');

    const payA = await request(app)
      .post(`/api/v1/bookings/${bookingA.id}/pay`)
      .set('Authorization', asCustomer)
      .send({});
    assert.equal(payA.status, 200, JSON.stringify(payA.body));
    const paymentA = await knex('payments').where({ booking_id: bookingA.id }).first();
    assert.ok(paymentA);

    const { event: eventA } = await gateway.payInvoice(paymentA.gateway_invoice_id, {
      outcome: 'success',
      duplicate: true,
    });

    const storedA = await knex('bookings').where({ id: bookingA.id }).first();
    assert.equal(storedA.status, 'paid');
    assert.ok(storedA.paid_at);

    const paidHistoryA = await knex('booking_status_history').where({
      booking_id: bookingA.id,
      to_status: 'paid',
    });
    assert.equal(paidHistoryA.length, 1);

    const eventsA = await knex('gateway_events').where({ event_id: eventA.event_id });
    assert.equal(eventsA.length, 1);
    assert.equal(eventsA[0].result, 'paid');

    // (b) Pesanan kedua jam lain → bayar gagal → expired → jam sama bisa dipesan lagi (201).
    const createdB = await bookAt('11:00');
    assert.equal(createdB.status, 201, JSON.stringify(createdB.body));
    const bookingB = createdB.body.data;

    const payB = await request(app)
      .post(`/api/v1/bookings/${bookingB.id}/pay`)
      .set('Authorization', asCustomer)
      .send({});
    assert.equal(payB.status, 200, JSON.stringify(payB.body));
    const paymentB = await knex('payments').where({ booking_id: bookingB.id }).first();

    await gateway.payInvoice(paymentB.gateway_invoice_id, { outcome: 'failed' });
    const storedB = await knex('bookings').where({ id: bookingB.id }).first();
    assert.equal(storedB.status, 'expired');

    const rebookB = await bookAt('11:00');
    assert.equal(rebookB.status, 201, JSON.stringify(rebookB.body));

    // (c) Pesanan (a): maju ke tanggal jadwal → start → finish → confirm → 2 baris ledger = 135000.
    clockNow = new Date('2026-11-09T03:00:00.000Z');
    const started = await request(app)
      .post(`/api/v1/bookings/${bookingA.id}/start`)
      .set('Authorization', asProvider)
      .send({});
    assert.equal(started.status, 200, JSON.stringify(started.body));
    assert.equal(started.body.data.status, 'in_progress');

    const finished = await request(app)
      .post(`/api/v1/bookings/${bookingA.id}/finish`)
      .set('Authorization', asProvider)
      .send({});
    assert.equal(finished.status, 200, JSON.stringify(finished.body));
    assert.ok(finished.body.data.provider_done_at);

    const confirmed = await request(app)
      .post(`/api/v1/bookings/${bookingA.id}/confirm`)
      .set('Authorization', asCustomer)
      .send({});
    assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
    assert.equal(confirmed.body.data.status, 'completed');

    const completedA = await knex('bookings').where({ id: bookingA.id }).first();
    const ledgerA = await knex('ledger_entries').where({ booking_id: bookingA.id });
    assert.equal(ledgerA.length, 2);
    const netSum = ledgerA.reduce((sum, entry) => sum + Number(entry.amount), 0);
    assert.equal(netSum, 135000);
    const expectedAvailableMs = new Date(completedA.completed_at).getTime() + 3 * 86400000;
    for (const entry of ledgerA) {
      assert.equal(new Date(entry.available_at).getTime(), expectedAvailableMs);
    }

    // (d) Pesanan ketiga dibayar lalu dibatalkan pelanggan → refunded di booking, payment, & mock.
    const createdC = await bookAt('13:00');
    assert.equal(createdC.status, 201, JSON.stringify(createdC.body));
    const bookingC = createdC.body.data;

    const payC = await request(app)
      .post(`/api/v1/bookings/${bookingC.id}/pay`)
      .set('Authorization', asCustomer)
      .send({});
    assert.equal(payC.status, 200, JSON.stringify(payC.body));
    const paymentC = await knex('payments').where({ booking_id: bookingC.id }).first();

    await gateway.payInvoice(paymentC.gateway_invoice_id, { outcome: 'success' });
    const cancelledC = await request(app)
      .post(`/api/v1/bookings/${bookingC.id}/cancel`)
      .set('Authorization', asCustomer)
      .send({});
    assert.equal(cancelledC.status, 200, JSON.stringify(cancelledC.body));
    assert.equal(cancelledC.body.data.status, 'refunded');

    const storedPaymentC = await knex('payments').where({ id: paymentC.id }).first();
    assert.equal(storedPaymentC.status, 'refunded');
    const mockInvoiceC = await knex('mock_gateway_invoices')
      .where({ id: paymentC.gateway_invoice_id })
      .first();
    assert.equal(mockInvoiceC.status, 'refunded');
    const ledgerC = await knex('ledger_entries').where({ booking_id: bookingC.id });
    assert.equal(ledgerC.length, 0);

    // (e) Penyedia lain membuka pesanan (a) → 404.
    const foreignView = await request(app)
      .get(`/api/v1/bookings/${bookingA.id}`)
      .set('Authorization', asOtherProvider);
    assert.equal(foreignView.status, 404);
  },
);
