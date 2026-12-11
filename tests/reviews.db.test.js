// Tes ulasan, hitung ulang rating, serta expireOne & autoConfirmOne dengan MySQL sungguhan.
// Hanya jalan jika DB_TEST=1. Semua data uji (user, provider, layanan, booking, payments,
// ledger, riwayat, review) memakai id acak dan dihapus lagi di t.after.
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const request = require('supertest');
const { createTestCategory, deleteTestCategory } = require('./helpers/testCategory');

test(
  'ulasan, rating provider, expireOne, dan autoConfirmOne ke database',
  { skip: process.env.DB_TEST !== '1' },
  async (t) => {
    const knex = require('knex')(require('../knexfile'));
    const db = require('../src/config/db');
    const createApp = require('../src/app');
    const bookingRepository = require('../src/repositories/bookingRepository');
    const { signToken } = require('../src/utils/token');

    const suffix = randomUUID().slice(0, 8);
    const ids = {
      customer: randomUUID(),
      providerUser: randomUUID(),
      provider: randomUUID(),
      service: randomUUID(),
    };

    t.after(async () => {
      const bookingIds = await knex('bookings').where({ provider_id: ids.provider }).pluck('id');
      if (bookingIds.length) {
        await knex('ledger_entries').whereIn('booking_id', bookingIds).del();
        await knex('payments').whereIn('booking_id', bookingIds).del();
        await knex('reviews').whereIn('booking_id', bookingIds).del();
        await knex('booking_status_history').whereIn('booking_id', bookingIds).del();
        await knex('bookings').whereIn('id', bookingIds).del();
      }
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
        full_name: 'Uji Pengulas',
        email: `uji-pengulas-${suffix}@djc.test`,
        phone: '+6281299990015',
        password_hash: 'x',
      },
      {
        id: ids.providerUser,
        role: 'provider',
        full_name: 'Uji Diulas',
        email: `uji-diulas-${suffix}@djc.test`,
        phone: '+6281299990016',
        password_hash: 'x',
      },
    ]);
    await knex('provider_profiles').insert({
      id: ids.provider,
      user_id: ids.providerUser,
      display_name: 'Uji Diulas',
      alumni_reg_no: `UJI-R-${suffix}`,
      city: 'Kota Bandung',
    });
    await knex('services').insert({
      id: ids.service,
      provider_id: ids.provider,
      category_id: category.id,
      title: 'Uji ulasan',
      pricing_type: 'fixed',
      price_amount: 50000,
      service_mode: 'at_provider',
    });

    const booking = (status, extra = {}) => ({
      id: randomUUID(),
      code: `DJC-U${randomUUID().slice(0, 8).toUpperCase()}`,
      customer_id: ids.customer,
      provider_id: ids.provider,
      service_id: ids.service,
      scheduled_date: '2026-11-02',
      start_time: '09:00',
      service_mode: 'at_provider',
      pricing_type_snapshot: 'fixed',
      unit_price_snapshot: 50000,
      quantity: 1,
      estimated_total: 50000,
      price_total: 50000,
      commission_amount: 5000,
      status,
      ...(status === 'completed' ? { final_total: 50000 } : {}),
      ...extra,
    });
    const done1 = booking('completed');
    const done2 = booking('completed');
    const paid = booking('paid');
    await knex('bookings').insert([done1, done2, paid]);

    const app = createApp();
    const auth = `Bearer ${signToken({ id: ids.customer, role: 'customer' }).token}`;
    const post = (id, body) =>
      request(app).post(`/api/v1/bookings/${id}/reviews`).set('Authorization', auth).send(body);

    assert.equal((await post(done1.id, { rating: 5, comment: 'Mantap' })).status, 201);
    let profile = await knex('provider_profiles').where({ id: ids.provider }).first();
    assert.equal(Number(profile.rating_avg), 5);
    assert.equal(profile.rating_count, 1);

    assert.equal((await post(done2.id, { rating: 2 })).status, 201);
    profile = await knex('provider_profiles').where({ id: ids.provider }).first();
    assert.equal(Number(profile.rating_avg), 3.5);
    assert.equal(profile.rating_count, 2);

    const duplicate = await post(done1.id, { rating: 1 });
    assert.equal(duplicate.status, 409);
    assert.equal((await post(paid.id, { rating: 4 })).status, 409);
    assert.equal(
      await knex('reviews')
        .where({ provider_id: ids.provider })
        .count('* as n')
        .first()
        .then((r) => Number(r.n)),
      2,
    );

    const detail = await request(app)
      .get(`/api/v1/bookings/${done1.id}`)
      .set('Authorization', auth);
    assert.equal(detail.body.data.can_review, false);

    // P4 dan GET /provider/reviews (#42): profil publik hanya untuk provider verified dan
    // tidak pernah membawa ulasan yang disembunyikan; provider melihat semuanya.
    const publicReviews = () => request(app).get(`/api/v1/providers/${ids.provider}/reviews`);
    assert.equal((await publicReviews()).status, 404, 'provider pending tidak publik');
    await knex('provider_profiles').where({ id: ids.provider }).update({
      address_detail: 'Jl. Uji Ulasan',
      lat: -6.9,
      lng: 107.6,
      public_lat: -6.9,
      public_lng: 107.6,
      verification_status: 'verified',
    });
    await knex('reviews')
      .where({ booking_id: done2.id })
      .update({ is_hidden: true, hidden_reason: 'Disembunyikan untuk uji' });
    const visible = await publicReviews();
    assert.equal(visible.status, 200);
    assert.deepEqual(
      visible.body.data.map((r) => [r.rating, r.comment, r.reviewer_name, r.service_title]),
      [[5, 'Mantap', 'Uji P.', 'Uji ulasan']],
    );
    const own = await request(app)
      .get('/api/v1/provider/reviews')
      .set(
        'Authorization',
        `Bearer ${signToken({ id: ids.providerUser, role: 'provider' }).token}`,
      );
    assert.equal(own.status, 200);
    assert.deepEqual(own.body.data.map((r) => [r.rating, r.is_hidden]).sort(), [
      [2, true],
      [5, false],
    ]);
    await knex('reviews').where({ booking_id: done2.id }).update({ is_hidden: false });

    // Ulasan bersamaan untuk provider yang sama tidak boleh deadlock (review #24): baris
    // provider dikunci lebih dulu, jadi semuanya tersimpan bergantian.
    const reviewRepository = require('../src/repositories/reviewRepository');
    const concurrent = Array.from({ length: 6 }, () => booking('completed'));
    await knex('bookings').insert(concurrent);
    await Promise.all(
      concurrent.map((row, index) =>
        reviewRepository.createForBooking({
          bookingId: row.id,
          customerId: ids.customer,
          providerId: ids.provider,
          rating: index % 2 ? 5 : 3,
          comment: null,
        }),
      ),
    );
    profile = await knex('provider_profiles').where({ id: ids.provider }).first();
    assert.equal(profile.rating_count, 8);
    assert.equal(Number(profile.rating_avg), 3.9);

    // expireOne dan autoConfirmOne: hanya memproses booking yang melewati batas waktu.
    const checkNow = new Date('2026-11-02T03:00:00.000Z');
    const overduePay = booking('pending_payment', {
      payment_due_at: new Date('2026-11-02T02:00:00.000Z'),
    });
    const freshPay = booking('pending_payment', {
      payment_due_at: new Date('2026-11-02T04:00:00.000Z'),
    });
    const dueConfirm = booking('in_progress', {
      provider_done_at: new Date('2026-11-01T02:00:00.000Z'),
      confirm_due_at: new Date('2026-11-02T02:00:00.000Z'),
    });
    const freshConfirm = booking('in_progress', {
      provider_done_at: new Date('2026-11-01T05:00:00.000Z'),
      confirm_due_at: new Date('2026-11-02T05:00:00.000Z'),
    });
    // Layanan per jam: tanpa actual_quantity, baris 'completed' melanggar CHECK di database.
    const dueConfirmHourly = booking('in_progress', {
      pricing_type_snapshot: 'hourly',
      unit_price_snapshot: 60000,
      quantity: 3,
      estimated_total: 180000,
      price_total: 180000,
      commission_amount: 18000,
      start_time: '12:00',
      provider_done_at: new Date('2026-11-01T02:00:00.000Z'),
      confirm_due_at: new Date('2026-11-02T02:00:00.000Z'),
    });
    await knex('bookings').insert([
      overduePay,
      freshPay,
      dueConfirm,
      freshConfirm,
      dueConfirmHourly,
    ]);

    const pendingInvoiceId = `inv_uji_${suffix}`;
    await knex('payments').insert({
      id: randomUUID(),
      booking_id: overduePay.id,
      gateway: 'mock',
      gateway_invoice_id: pendingInvoiceId,
      amount: 50000,
      status: 'pending',
      pay_url: `http://localhost:5000/mock-gateway/pay/${pendingInvoiceId}`,
      expires_at: new Date('2026-11-02T02:00:00.000Z'),
    });

    const overdueIds = await bookingRepository.listOverduePayments(checkNow);
    assert.ok(overdueIds.includes(overduePay.id));
    assert.ok(!overdueIds.includes(freshPay.id));

    assert.equal(await bookingRepository.expireOne(freshPay.id, checkNow), null);
    assert.equal(
      (await knex('bookings').where({ id: freshPay.id }).first()).status,
      'pending_payment',
    );

    const expiredResult = await bookingRepository.expireOne(overduePay.id, checkNow);
    assert.deepEqual(expiredResult, { invoiceIds: [pendingInvoiceId] });
    const expiredRow = await knex('bookings').where({ id: overduePay.id }).first();
    assert.equal(expiredRow.status, 'expired');
    assert.equal(expiredRow.status_reason, 'Batas waktu pembayaran habis.');
    const expireHistory = await knex('booking_status_history')
      .where({ booking_id: overduePay.id })
      .first();
    assert.equal(expireHistory.from_status, 'pending_payment');
    assert.equal(expireHistory.to_status, 'expired');
    assert.equal(expireHistory.changed_by, null);
    assert.equal(expireHistory.reason, 'Batas waktu pembayaran habis.');
    const expiredPayment = await knex('payments')
      .where({ gateway_invoice_id: pendingInvoiceId })
      .first();
    assert.equal(expiredPayment.status, 'expired');
    assert.equal(await bookingRepository.expireOne(overduePay.id, checkNow), null);

    const asCustomer = await request(app)
      .get(`/api/v1/bookings/${overduePay.id}`)
      .set('Authorization', auth);
    assert.equal(asCustomer.body.data.history.at(-1).changed_by_role, 'system');

    const dueConfirmIds = await bookingRepository.listDueConfirmations(checkNow);
    assert.ok(dueConfirmIds.includes(dueConfirm.id));
    assert.ok(!dueConfirmIds.includes(freshConfirm.id));

    assert.equal(await bookingRepository.autoConfirmOne(freshConfirm.id, checkNow, 3), null);
    assert.equal(
      (await knex('bookings').where({ id: freshConfirm.id }).first()).status,
      'in_progress',
    );
    assert.equal((await knex('ledger_entries').where({ booking_id: freshConfirm.id })).length, 0);

    const confirmedResult = await bookingRepository.autoConfirmOne(dueConfirm.id, checkNow, 3);
    assert.deepEqual(confirmedResult, { id: dueConfirm.id });
    const confirmedRow = await knex('bookings').where({ id: dueConfirm.id }).first();
    assert.equal(confirmedRow.status, 'completed');
    assert.equal(Number(confirmedRow.final_total), 50000);
    assert.equal(new Date(confirmedRow.completed_at).getTime(), checkNow.getTime());
    const confirmHistory = await knex('booking_status_history')
      .where({ booking_id: dueConfirm.id })
      .first();
    assert.equal(confirmHistory.from_status, 'in_progress');
    assert.equal(confirmHistory.to_status, 'completed');
    assert.equal(confirmHistory.changed_by, null);
    assert.equal(confirmHistory.reason, 'Dikonfirmasi otomatis setelah batas konfirmasi.');

    const ledgerRows = await knex('ledger_entries').where({ booking_id: dueConfirm.id });
    assert.equal(ledgerRows.length, 2);
    const earningRow = ledgerRows.find((entry) => entry.type === 'earning');
    const commissionRow = ledgerRows.find((entry) => entry.type === 'commission');
    assert.equal(Number(earningRow.amount), 50000);
    assert.equal(Number(commissionRow.amount), -5000);
    const expectedAvailableMs = checkNow.getTime() + 3 * 24 * 60 * 60 * 1000;
    for (const entry of ledgerRows) {
      assert.equal(new Date(entry.available_at).getTime(), expectedAvailableMs);
    }
    assert.equal(await bookingRepository.autoConfirmOne(dueConfirm.id, checkNow, 3), null);

    // Pesanan per jam: jam aktual = jam yang dipesan & dibayar (K9: estimasi = total final).
    assert.deepEqual(await bookingRepository.autoConfirmOne(dueConfirmHourly.id, checkNow, 3), {
      id: dueConfirmHourly.id,
    });
    const hourlyRow = await knex('bookings').where({ id: dueConfirmHourly.id }).first();
    assert.equal(hourlyRow.status, 'completed');
    assert.equal(Number(hourlyRow.actual_quantity), 3);
    assert.equal(Number(hourlyRow.final_total), 180000);
    const hourlyLedger = await knex('ledger_entries').where({ booking_id: dueConfirmHourly.id });
    assert.equal(hourlyLedger.length, 2);

    // Baris yang sedang dikunci transaksi lain (FOR UPDATE) dilewati (null), lalu diproses
    // pada putaran berikutnya setelah kunci dilepas.
    const busyExpire = booking('pending_payment', {
      payment_due_at: new Date('2026-11-02T01:00:00.000Z'),
    });
    const busyConfirm = booking('in_progress', {
      provider_done_at: new Date('2026-11-01T01:00:00.000Z'),
      confirm_due_at: new Date('2026-11-02T01:00:00.000Z'),
    });
    await knex('bookings').insert([busyExpire, busyConfirm]);
    const trx = await knex.transaction();
    try {
      await trx('bookings').whereIn('id', [busyExpire.id, busyConfirm.id]).forUpdate();
      assert.equal(
        await bookingRepository.expireOne(busyExpire.id, checkNow),
        null,
        'booking pending_payment terkunci dilewati',
      );
      assert.equal(
        await bookingRepository.autoConfirmOne(busyConfirm.id, checkNow, 3),
        null,
        'booking in_progress terkunci dilewati',
      );
    } finally {
      await trx.rollback();
    }
    assert.deepEqual(await bookingRepository.expireOne(busyExpire.id, checkNow), {
      invoiceIds: [],
    });
    assert.deepEqual(await bookingRepository.autoConfirmOne(busyConfirm.id, checkNow, 3), {
      id: busyConfirm.id,
    });
  },
);
