// Tes endpoint admin dengan MySQL sungguhan. Hanya jalan jika DB_TEST=1.
// Membuat admin, customer, provider, layanan, booking, dan ulasan uji dengan id acak, lalu
// menghapus semuanya lagi (termasuk admin_actions). Data lain tidak disentuh.
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const request = require('supertest');
const { createTestCategory, deleteTestCategory } = require('./helpers/testCategory');

test(
  'admin: buat mitra, verifikasi, moderasi, suspend ke database',
  { skip: process.env.DB_TEST !== '1' },
  async (t) => {
    const knex = require('knex')(require('../knexfile'));
    const db = require('../src/config/db');
    const createApp = require('../src/app');
    const { createGateway } = require('../src/payments/gateway');
    const { signToken } = require('../src/utils/token');
    const { encryptNik, hashNik } = require('../src/utils/nik');

    const suffix = randomUUID().slice(0, 8);
    const ids = {
      admin: randomUUID(),
      customer: randomUUID(),
      providerUser: randomUUID(),
      provider: randomUUID(),
      service: randomUUID(),
      review: randomUUID(),
    };
    const createdEmail = `uji-mitra-baru-${suffix}@djc.test`;
    const invoiceIds = [];

    t.after(async () => {
      const createdUser = await knex('users').where({ email: createdEmail }).first();
      const userIds = [ids.admin, ids.customer, ids.providerUser, createdUser?.id].filter(Boolean);
      const profileIds = await knex('provider_profiles').whereIn('user_id', userIds).pluck('id');
      const bookingIds = await knex('bookings').whereIn('provider_id', profileIds).pluck('id');
      await knex('admin_actions').where({ admin_id: ids.admin }).del();
      if (invoiceIds.length) {
        await knex('mock_gateway_invoices').whereIn('id', invoiceIds).del();
      }
      if (bookingIds.length) {
        await knex('ledger_entries').whereIn('booking_id', bookingIds).del();
        await knex('payments').whereIn('booking_id', bookingIds).del();
        await knex('reviews').whereIn('booking_id', bookingIds).del();
        await knex('booking_status_history').whereIn('booking_id', bookingIds).del();
        await knex('bookings').whereIn('id', bookingIds).del();
      }
      if (profileIds.length) {
        await knex('services').whereIn('provider_id', profileIds).del();
        await knex('provider_profiles').whereIn('id', profileIds).del();
      }
      if (userIds.length) {
        await knex('users').whereIn('id', userIds).del();
      }
      await deleteTestCategory(knex, suffix);
      await knex.destroy();
      await db.closePool();
    });

    await knex.migrate.latest();
    const category = await createTestCategory(knex, suffix);
    const user = (id, role, name) => ({
      id,
      role,
      full_name: name,
      email: `uji-${role}-${id.slice(0, 8)}@djc.test`,
      phone: '+6281299990017',
      password_hash: 'x',
    });
    await knex('users').insert([
      user(ids.admin, 'admin', 'Uji Admin'),
      user(ids.customer, 'customer', 'Uji Pelanggan'),
      user(ids.providerUser, 'provider', 'Uji Mitra'),
    ]);
    await knex('provider_profiles').insert({
      id: ids.provider,
      user_id: ids.providerUser,
      display_name: 'Uji Mitra',
      alumni_reg_no: `UJI-A-${suffix}`,
      city: 'Kota Bandung',
      address_detail: 'Jl. Uji Admin No. 1',
      lat: -6.9,
      lng: 107.6,
      public_lat: -6.9,
      public_lng: 107.6,
    });
    await knex('services').insert({
      id: ids.service,
      provider_id: ids.provider,
      category_id: category.id,
      title: 'Uji admin',
      pricing_type: 'fixed',
      price_amount: 50000,
      service_mode: 'at_provider',
    });
    const booking = (status, extra = {}) => ({
      id: randomUUID(),
      code: `DJC-A${randomUUID().slice(0, 8).toUpperCase()}`,
      customer_id: ids.customer,
      provider_id: ids.provider,
      service_id: ids.service,
      scheduled_date: '2026-11-09',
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
    const futureDate = new Date(Date.now() + 3600000);
    const done = booking('completed');
    const open1 = booking('pending_payment', { payment_due_at: futureDate });
    const open2 = booking('paid', { paid_at: new Date() });
    // R-14: pesanan yang sedang dikerjakan ikut direfund, supaya tidak tertahan (tanpa baris payments → dilewati).
    const open3 = booking('in_progress', { paid_at: new Date() });
    await knex('bookings').insert([done, open1, open2, open3]);

    const open2InvoiceId = `inv_uji_${suffix}_open2`;
    invoiceIds.push(open2InvoiceId);
    await knex('mock_gateway_invoices').insert({
      id: open2InvoiceId,
      reference: open2.code,
      amount: 50000,
      status: 'paid',
      expires_at: futureDate,
      return_url: 'http://localhost:5173/return',
    });
    await knex('payments').insert({
      id: randomUUID(),
      booking_id: open2.id,
      gateway: 'mock',
      gateway_invoice_id: open2InvoiceId,
      amount: 50000,
      status: 'succeeded',
      pay_url: `http://localhost:5000/mock-gateway/pay/${open2InvoiceId}`,
      expires_at: futureDate,
      paid_at: new Date(),
    });

    await knex('reviews').insert({
      id: ids.review,
      booking_id: done.id,
      customer_id: ids.customer,
      provider_id: ids.provider,
      rating: 1,
      comment: 'Ulasan uji',
    });
    await knex('provider_profiles')
      .where({ id: ids.provider })
      .update({ rating_avg: 1, rating_count: 1 });

    const app = createApp({ gateway: createGateway({ notify: async () => {} }) });
    const auth = `Bearer ${signToken({ id: ids.admin, role: 'admin' }).token}`;
    const call = (method, url, body) =>
      request(app)[method](`/api/v1/admin${url}`).set('Authorization', auth).send(body);

    const dashboard = await call('get', '/dashboard');
    assert.equal(dashboard.status, 200);
    assert.ok(dashboard.body.data.users.admins >= 1);

    // Daftar untuk tabel admin (review #25): dicari lewat nomor alumni/email uji.
    const providers = await call('get', `/providers?status=pending&q=UJI-A-${suffix}`);
    assert.equal(providers.status, 200);
    assert.equal(providers.body.meta.total_items, 1);
    assert.equal(providers.body.data[0].id, ids.provider);
    assert.equal(providers.body.data[0].alumni_reg_no, `UJI-A-${suffix}`);
    assert.equal(providers.body.data[0].has_location, true);
    assert.equal(providers.body.data[0].user.name, 'Uji Mitra');

    const reviewList = await call('get', `/reviews?provider_id=${ids.provider}`);
    assert.equal(reviewList.status, 200);
    assert.deepEqual(
      reviewList.body.data.map((r) => [r.id, r.is_hidden, r.customer.name, r.booking_code]),
      [[ids.review, false, 'Uji Pelanggan', done.code]],
    );

    // AD10: monitoring pesanan lintas akun, filter status dan kode.
    const bookingList = await call('get', `/bookings?status=pending_payment,paid&q=${open1.code}`);
    assert.equal(bookingList.status, 200);
    assert.deepEqual(
      bookingList.body.data.map((b) => [b.id, b.status, b.category.id]),
      [[open1.id, 'pending_payment', category.id]],
    );
    const inRange = await call('get', '/bookings?date_from=2026-11-09&date_to=2026-11-09&limit=50');
    assert.ok(inRange.body.data.some((b) => b.id === done.id));
    assert.equal(
      (await call('get', '/bookings?date_from=2026-11-10&q=DJC-A')).body.data.filter((b) =>
        [done.id, open1.id, open2.id, open3.id].includes(b.id),
      ).length,
      0,
    );
    assert.equal(
      (await call('get', `/reviews?provider_id=${ids.provider}&hidden=true`)).body.data.length,
      0,
    );

    const userList = await call('get', `/users?role=customer&q=${ids.customer.slice(0, 8)}`);
    assert.equal(userList.status, 200);
    assert.deepEqual(
      userList.body.data.map((u) => u.id),
      [ids.customer],
    );
    assert.equal(userList.body.data[0].password_hash, undefined);

    // Admin membuat akun mitra; tercatat create_provider.
    const created = await call('post', '/providers', {
      name: 'Uji Mitra Baru',
      email: createdEmail,
      phone: '+6281299990018',
      password: 'Rahasia123',
      alumni_reg_no: `UJI-N-${suffix}`,
      city: 'Kota Bogor',
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const newProfile = created.body.data.provider_profile.id;
    assert.equal(
      (await knex('provider_profiles').where({ id: newProfile }).first()).verification_status,
      'pending',
    );

    // R-10: kata sandi awal dari admin wajib diganti; penanda hilang setelah diganti.
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: createdEmail, password: 'Rahasia123' });
    assert.equal(login.body.data.user.must_change_password, true);
    const changed = await request(app)
      .put('/api/v1/me/password')
      .set('Authorization', `Bearer ${login.body.data.token}`)
      .send({ current_password: 'Rahasia123', new_password: 'SandiSendiri123' });
    assert.equal(changed.status, 200, JSON.stringify(changed.body));
    assert.equal(
      Boolean((await knex('users').where({ email: createdEmail }).first()).must_change_password),
      false,
    );

    // Mitra baru belum punya lokasi: tidak bisa diverifikasi (CHECK database).
    assert.equal(
      (await call('put', `/providers/${newProfile}/verify`, { status: 'verified' })).status,
      400,
    );
    // Verifikasi ditolak selama NIK belum diisi.
    assert.equal(
      (await call('put', `/providers/${ids.provider}/verify`, { status: 'verified' })).status,
      400,
    );
    const nik = '3275011205950001';
    await knex('provider_profiles')
      .where({ id: ids.provider })
      .update({
        nik_encrypted: encryptNik(nik),
        nik_hash: hashNik(nik),
        nik_submitted_at: knex.fn.now(6),
      });
    const nikRes = await call('get', `/providers/${ids.provider}/nik`);
    assert.equal(nikRes.status, 200);
    assert.equal(nikRes.body.data.nik, nik);
    const verified = await call('put', `/providers/${ids.provider}/verify`, { status: 'verified' });
    assert.equal(verified.status, 200);
    const verifiedRow = await knex('provider_profiles').where({ id: ids.provider }).first();
    assert.equal(verifiedRow.verification_status, 'verified');
    assert.equal(verifiedRow.verified_by, ids.admin);
    assert.ok(verifiedRow.verified_at);

    // Moderasi: ulasan disembunyikan → rating provider dihitung ulang (tidak ada ulasan tampil).
    const hidden = await call('put', `/reviews/${ids.review}/moderate`, {
      is_hidden: true,
      reason: 'Mengandung kata kasar.',
    });
    assert.equal(hidden.status, 200);
    let profile = await knex('provider_profiles').where({ id: ids.provider }).first();
    assert.equal(profile.rating_count, 0);
    assert.equal(Number(profile.rating_avg), 0);
    await call('put', `/reviews/${ids.review}/moderate`, { is_hidden: false });
    profile = await knex('provider_profiles').where({ id: ids.provider }).first();
    assert.equal(profile.rating_count, 1);

    // Suspend provider: pending_payment → cancelled, paid/in_progress → refunded berantai.
    const suspended = await call('put', `/users/${ids.providerUser}/suspend`, {
      reason: 'Melanggar ketentuan layanan.',
    });
    assert.equal(suspended.status, 200);
    assert.equal(suspended.body.data.cancelled_bookings, 3);
    const open1Row = await knex('bookings').where({ id: open1.id }).first();
    assert.equal(open1Row.status, 'cancelled');
    assert.equal(open1Row.cancelled_by, 'admin');
    assert.ok(open1Row.status_reason);
    assert.equal(open1Row.refunded_at, null);
    for (const id of [open2.id, open3.id]) {
      const row = await knex('bookings').where({ id }).first();
      assert.equal(row.status, 'refunded');
      assert.equal(row.cancelled_by, 'admin');
      assert.ok(row.status_reason);
      assert.ok(row.refunded_at);
    }
    const open2Payment = await knex('payments').where({ booking_id: open2.id }).first();
    assert.equal(open2Payment.status, 'refunded');
    assert.ok(open2Payment.refunded_at);
    const open2Invoice = await knex('mock_gateway_invoices').where({ id: open2InvoiceId }).first();
    assert.equal(open2Invoice.status, 'refunded');
    assert.equal((await knex('bookings').where({ id: done.id }).first()).status, 'completed');
    assert.equal((await knex('users').where({ id: ids.providerUser }).first()).status, 'suspended');
    assert.equal(
      (await call('put', `/users/${ids.admin}/suspend`, { reason: 'Uji diri sendiri saja' }))
        .status,
      403,
    );

    const actions = await knex('admin_actions')
      .where({ admin_id: ids.admin })
      .orderBy('created_at')
      .pluck('action');
    assert.deepEqual(actions, [
      'create_provider',
      'view_provider_nik',
      'verify_provider',
      'hide_review',
      'unhide_review',
      'suspend_user',
    ]);

    // AD11: jejak audit yang sama lewat API, terbaru dulu, dengan nama admin.
    const audit = await call('get', `/audit?admin_id=${ids.admin}&limit=50`);
    assert.equal(audit.status, 200);
    assert.deepEqual(
      audit.body.data.map((a) => a.action),
      [...actions].reverse(),
    );
    assert.equal(audit.body.data[0].target_id, ids.providerUser);
    assert.ok(audit.body.data[0].admin.name);
    const onlyReview = await call('get', `/audit?target_type=review&target_id=${ids.review}`);
    assert.deepEqual(
      onlyReview.body.data.map((a) => a.action),
      ['unhide_review', 'hide_review'],
    );

    await t.test(
      'refund sengketa pesanan completed memotong ledger dan mencatat audit',
      async () => {
        const disputed = booking('completed', {
          unit_price_snapshot: 150000,
          estimated_total: 150000,
          final_total: 150000,
          price_total: 150000,
          commission_amount: 15000,
          paid_at: new Date(),
          completed_at: new Date(),
        });
        await knex('bookings').insert(disputed);

        const disputedInvoiceId = `inv_uji_${suffix}_dispute`;
        invoiceIds.push(disputedInvoiceId);
        await knex('mock_gateway_invoices').insert({
          id: disputedInvoiceId,
          reference: disputed.code,
          amount: 150000,
          status: 'paid',
          expires_at: futureDate,
          return_url: 'http://localhost:5173/return',
        });
        await knex('payments').insert({
          id: randomUUID(),
          booking_id: disputed.id,
          gateway: 'mock',
          gateway_invoice_id: disputedInvoiceId,
          amount: 150000,
          status: 'succeeded',
          pay_url: `http://localhost:5000/mock-gateway/pay/${disputedInvoiceId}`,
          expires_at: futureDate,
          paid_at: new Date(),
        });

        const refundRes = await call('post', `/bookings/${disputed.id}/refund`, {
          reason: 'Sengketa pelanggan disetujui oleh admin.',
        });
        assert.equal(refundRes.status, 200, JSON.stringify(refundRes.body));
        assert.equal(refundRes.body.data.status, 'refunded');
        assert.equal(refundRes.body.data.clawback, 135000);
        assert.ok(refundRes.body.data.refunded_at);

        const bookingRow = await knex('bookings').where({ id: disputed.id }).first();
        assert.equal(bookingRow.status, 'refunded');
        assert.equal(bookingRow.cancelled_by, 'admin');
        assert.ok(bookingRow.refunded_at);

        const paymentRow = await knex('payments').where({ booking_id: disputed.id }).first();
        assert.equal(paymentRow.status, 'refunded');
        assert.ok(paymentRow.refunded_at);

        const invoiceRow = await knex('mock_gateway_invoices')
          .where({ id: disputedInvoiceId })
          .first();
        assert.equal(invoiceRow.status, 'refunded');

        const ledgerRows = await knex('ledger_entries').where({ booking_id: disputed.id });
        assert.equal(ledgerRows.length, 1);
        assert.equal(ledgerRows[0].type, 'refund_clawback');
        assert.equal(Number(ledgerRows[0].amount), -135000);
        assert.equal(ledgerRows[0].dedupe_key, `${disputed.id}:clawback`);

        const refundActions = await knex('admin_actions').where({
          admin_id: ids.admin,
          action: 'refund_booking',
          target_id: disputed.id,
        });
        assert.equal(refundActions.length, 1);
        assert.equal(refundActions[0].target_type, 'booking');
        assert.equal(refundActions[0].note, 'Sengketa pelanggan disetujui oleh admin.');

        // Audit menyertakan kode pesanan agar admin tidak hanya melihat potongan id.
        const bookingAudit = await call(
          'get',
          `/audit?target_type=booking&target_id=${disputed.id}`,
        );
        assert.equal(bookingAudit.status, 200);
        assert.equal(bookingAudit.body.data[0].target_code, disputed.code);
      },
    );
  },
);
