// Tes booking, pembayaran gateway, dan transisi status tanpa MySQL: repository diganti
// versi in-memory yang menjalankan cek bentrok, `decide`, dan `effects` seperti asli.
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const request = require('supertest');
const createApp = require('../src/app');
const env = require('../src/config/env');
const { shortName, todayInJakarta } = require('../src/routes/bookings');
const { signToken } = require('../src/utils/token');

const customer = {
  id: randomUUID(),
  role: 'customer',
  status: 'active',
  full_name: 'Budi Santoso',
};
const otherCustomer = { id: randomUUID(), role: 'customer', status: 'active', full_name: 'Ani' };
const providerUser = { id: randomUUID(), role: 'provider', status: 'active' };
const otherProviderUser = { id: randomUUID(), role: 'provider', status: 'active' };
const admin = { id: randomUUID(), role: 'admin', status: 'active' };
const suspended = { id: randomUUID(), role: 'customer', status: 'suspended', full_name: 'S' };
const PROVIDER_ID = randomUUID();
const OTHER_PROVIDER_ID = randomUUID();

// "Hari ini" tetap untuk tes: Senin 2 November 2026 pukul 10.00 WIB.
const NOW = new Date('2026-11-02T03:00:00.000Z');
const MONDAY = '2026-11-02';
const NEXT_MONDAY = '2026-11-09';

const SERVICES = {
  fixed: {
    id: randomUUID(),
    pricing_type: 'fixed',
    price_amount: 50000,
    min_hours: null,
    service_mode: 'both',
  },
  premium: {
    id: randomUUID(),
    pricing_type: 'fixed',
    price_amount: 150000,
    min_hours: null,
    service_mode: 'both',
  },
  hourly: {
    id: randomUUID(),
    pricing_type: 'hourly',
    price_amount: 40000,
    min_hours: 2,
    service_mode: 'at_customer',
  },
  from: {
    id: randomUUID(),
    pricing_type: 'starting_from',
    price_amount: 75000,
    min_hours: null,
    service_mode: 'at_provider',
  },
};

const bearer = (user) => `Bearer ${signToken(user).token}`;

function fakeUsers() {
  const rows = new Map(
    [customer, otherCustomer, providerUser, otherProviderUser, admin, suspended].map((u) => [
      u.id,
      u,
    ]),
  );
  return {
    async findById(id) {
      return rows.get(id) ?? null;
    },
  };
}

function fakeBookings() {
  const rows = new Map();
  const transitionCalls = [];
  const names = new Map([customer, otherCustomer, suspended].map((u) => [u.id, u.full_name]));
  const owners = new Map([
    [PROVIDER_ID, providerUser.id],
    [OTHER_PROVIDER_ID, otherProviderUser.id],
  ]);
  const withHistory = (row) => (row ? { ...row, history: [...row.history] } : null);

  return {
    rows,
    transitionCalls,
    async findBookableService(id) {
      const service = Object.values(SERVICES).find((s) => s.id === id);
      return service ? { ...service, provider_id: PROVIDER_ID } : null;
    },
    async listSlotsForDay(providerId, day) {
      // Provider buka Senin–Jumat 08:00–16:00, Sabtu 24 jam (00:00–23:59), Minggu tutup.
      if (day === 6) return [{ start_time: '00:00', end_time: '23:59' }];
      return day === 0 ? [] : [{ start_time: '08:00', end_time: '16:00' }];
    },
    async findProviderProfileId(userId) {
      return [...owners].find(([, user]) => user === userId)?.[0] ?? null;
    },
    async create(booking, { changedBy, now }) {
      const [h, m] = String(booking.startTime).split(':').map(Number);
      const startSec = h * 3600 + m * 60;
      const endSec = startSec + Number(booking.quantity) * 3600;

      // Sama dengan repository asli: paid/in_progress atau pending_payment yang belum lewat batas.
      const overlapping = [...rows.values()].filter((row) => {
        const start =
          Number(row.start_time.slice(0, 2)) * 3600 + Number(row.start_time.slice(3, 5)) * 60;
        const holdsSlot =
          row.status === 'paid' ||
          row.status === 'in_progress' ||
          (row.status === 'pending_payment' && new Date(row.payment_due_at) > now);
        return (
          row.provider_id === booking.providerId &&
          row.scheduled_date === booking.scheduledDate &&
          holdsSlot &&
          start < endSec &&
          start + Number(row.quantity) * 3600 > startSec
        );
      });
      if (overlapping.some((row) => row.customer_id === booking.customerId)) {
        throw Object.assign(new Error('Jadwal bentrok.'), {
          code: 'SLOT_CONFLICT',
          conflict: 'customer',
        });
      }
      if (overlapping.length > 0) {
        throw Object.assign(new Error('Jadwal bentrok.'), {
          code: 'SLOT_CONFLICT',
          conflict: 'provider',
        });
      }

      const row = {
        id: randomUUID(),
        code: `DJC-${rows.size + 1}`,
        status: 'pending_payment',
        customer_id: booking.customerId,
        provider_id: booking.providerId,
        service_id: booking.serviceId,
        service_title: 'Layanan uji',
        provider_user_id: owners.get(booking.providerId),
        provider_display_name: 'Deni',
        provider_photo_url: 'https://res.cloudinary.com/djc/image/upload/deni.webp',
        provider_photo_alt: 'Foto Deni',
        provider_city: 'Kota Bekasi',
        provider_district: null,
        customer_full_name: names.get(booking.customerId),
        scheduled_date: booking.scheduledDate,
        start_time: `${booking.startTime}:00`,
        service_mode: booking.serviceMode,
        location_area: booking.locationArea,
        location_address: booking.locationAddress,
        location_lat: booking.locationLat,
        location_lng: booking.locationLng,
        customer_note: booking.customerNote,
        pricing_type_snapshot: booking.pricingType,
        unit_price_snapshot: booking.unitPrice,
        quantity: booking.quantity,
        estimated_total: booking.estimatedTotal,
        actual_quantity: null,
        final_total: null,
        price_total: booking.priceTotal,
        commission_amount: booking.commissionAmount,
        payment_due_at: booking.paymentDueAt,
        paid_at: null,
        provider_done_at: null,
        confirm_due_at: null,
        completed_at: null,
        refunded_at: null,
        cancelled_by: null,
        status_reason: null,
        was_paid: 0,
        has_review: 0,
        created_at: now,
        history: [
          {
            from_status: null,
            to_status: 'pending_payment',
            changed_by_role: 'customer',
            reason: null,
            created_at: now,
          },
        ],
        changedBy,
      };
      rows.set(row.id, row);
      return withHistory(row);
    },
    async findById(id) {
      return withHistory(rows.get(id));
    },
    async list({ customerId, providerId, statuses, page, limit }) {
      const items = [...rows.values()].filter(
        (row) =>
          (!customerId || row.customer_id === customerId) &&
          (!providerId || row.provider_id === providerId) &&
          (!statuses || statuses.includes(row.status)),
      );
      return { items: items.slice((page - 1) * limit, page * limit), total: items.length };
    },
    async transition(id, { to, changedBy, decide, at }) {
      transitionCalls.push({ id, to, changedBy, at });
      const row = rows.get(id);
      const snapshot = { ...row, history: [...row.history] };
      const {
        changes = {},
        reason = null,
        effects,
      } = await decide({ ...row }, { connection: null });
      const role = [customer, otherCustomer, providerUser, otherProviderUser].find(
        (u) => u.id === changedBy,
      ).role;

      Object.assign(row, changes, { status: to });
      if (to !== snapshot.status) {
        row.history.push({
          from_status: snapshot.status,
          to_status: to,
          changed_by_role: role,
          reason,
          created_at: at,
        });
      }
      if (effects) {
        try {
          await effects(null, { ...snapshot });
        } catch (error) {
          // Rollback bila efek samping di dalam transaksi gagal.
          rows.set(id, snapshot);
          throw error;
        }
      }
      return withHistory(row);
    },
  };
}

function fakePayments() {
  const rows = [];
  return {
    rows,
    async createPending({ bookingId, gateway, invoiceId, amount, payUrl, expiresAt }) {
      const row = {
        id: randomUUID(),
        booking_id: bookingId,
        gateway,
        gateway_invoice_id: invoiceId,
        amount,
        status: 'pending',
        pay_url: payUrl,
        expires_at: expiresAt,
        paid_at: null,
        refunded_at: null,
      };
      rows.push(row);
      return { ...row };
    },
    async findReusable(bookingId, now) {
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        const row = rows[i];
        if (
          row.booking_id === bookingId &&
          row.status === 'pending' &&
          new Date(row.expires_at) > now
        ) {
          return { ...row };
        }
      }
      return null;
    },
    async listPendingForUpdate(_conn, bookingId) {
      return rows
        .filter((row) => row.booking_id === bookingId && row.status === 'pending')
        .map((row) => ({ ...row }));
    },
    async findSucceededForUpdate(_conn, bookingId) {
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        const row = rows[i];
        if (row.booking_id === bookingId && row.status === 'succeeded') {
          return { ...row };
        }
      }
      return null;
    },
    async setStatus(_conn, paymentId, { from, to, at }) {
      const row = rows.find((item) => item.id === paymentId && item.status === from);
      if (!row) return false;
      row.status = to;
      if (to === 'succeeded') row.paid_at = at;
      if (to === 'refunded') row.refunded_at = at;
      return true;
    },
  };
}

function fakeLedger() {
  const entries = [];
  return {
    entries,
    async insertCompletion(
      _conn,
      { providerId, bookingId, priceTotal, commissionAmount, availableAt },
    ) {
      entries.push(
        {
          providerId,
          bookingId,
          type: 'earning',
          amount: Number(priceTotal),
          availableAt,
          dedupeKey: `${bookingId}:earning`,
        },
        {
          providerId,
          bookingId,
          type: 'commission',
          amount: -Number(commissionAmount),
          availableAt,
          dedupeKey: `${bookingId}:commission`,
        },
      );
    },
  };
}

function fakeGateway() {
  const calls = { createInvoice: [], expireInvoice: [], refund: [] };
  const gw = {
    calls,
    failRefund: false,
    async createInvoice(args) {
      calls.createInvoice.push(args);
      const invoiceId = `inv_${calls.createInvoice.length}`;
      return { invoiceId, payUrl: `http://localhost:5000/mock-gateway/pay/${invoiceId}` };
    },
    async expireInvoice(invoiceId) {
      calls.expireInvoice.push(invoiceId);
      return true;
    },
    async refund(args) {
      if (gw.failRefund) throw new Error('Gateway refund gagal');
      calls.refund.push(args);
      return { refundId: `rf_${calls.refund.length}` };
    },
  };
  return gw;
}

function markPaid(bookings, id, { payments, at = NOW } = {}) {
  const row = bookings.rows.get(id);
  const from = row.status;
  row.status = 'paid';
  row.paid_at = at;
  row.was_paid = 1;
  row.history.push({
    from_status: from,
    to_status: 'paid',
    changed_by_role: 'system',
    reason: null,
  });
  if (payments) {
    const pending = payments.rows.find((p) => p.booking_id === id && p.status === 'pending');
    if (pending) {
      pending.status = 'succeeded';
      pending.paid_at = at;
    } else {
      payments.rows.push({
        id: randomUUID(),
        booking_id: id,
        gateway: 'mock',
        gateway_invoice_id: `inv_paid_${id.slice(0, 8)}`,
        amount: row.price_total,
        status: 'succeeded',
        pay_url: 'http://localhost:5000/mock-gateway/pay/inv_paid',
        expires_at: row.payment_due_at,
        paid_at: at,
        refunded_at: null,
      });
    }
  }
}

function setup() {
  let currentNow = NOW;
  const bookings = fakeBookings();
  const payments = fakePayments();
  const ledger = fakeLedger();
  const gateway = fakeGateway();
  const emitted = [];
  const chatHub = {
    attach() {},
    toBooking() {},
    toUser: (userId, event, payload) => emitted.push({ userId, event, payload }),
  };
  const app = createApp({
    bookings,
    payments,
    ledger,
    gateway,
    chatHub,
    users: fakeUsers(),
    now: () => currentNow,
  });
  return {
    app,
    emitted,
    bookings,
    payments,
    ledger,
    gateway,
    setNow: (date) => {
      currentNow = date;
    },
  };
}

const fixedBody = {
  service_id: SERVICES.fixed.id,
  scheduled_date: MONDAY,
  start_time: '11:00',
  service_mode: 'at_provider',
};

const atCustomerBody = {
  service_id: SERVICES.fixed.id,
  scheduled_date: MONDAY,
  start_time: '11:00',
  service_mode: 'at_customer',
  location_area: 'Bekasi Timur',
  location_address: 'Jl. Melati No. 10',
  location_lat: -6.238321,
  location_lng: 106.975612,
};

async function createBooking(app, body = fixedBody, user = customer) {
  const res = await request(app)
    .post('/api/v1/bookings')
    .set('Authorization', bearer(user))
    .send(body);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.data;
}

const act = (app, user, id, name, body = {}, method = 'post') =>
  request(app)
    [method](`/api/v1/bookings/${id}/${name}`)
    .set('Authorization', bearer(user))
    .send(body);

test('helper: nama singkat dan tanggal WIB', () => {
  assert.equal(shortName('Budi Santoso'), 'Budi S.');
  assert.equal(shortName('Ani'), 'Ani');
  assert.equal(todayInJakarta(new Date('2026-11-01T18:00:00Z')), '2026-11-02');
});

test('B1 membuat pesanan pending_payment dengan harga, komisi 10%, dan batas bayar 30 menit', async () => {
  const { app } = setup();
  const booking = await createBooking(app, {
    ...fixedBody,
    service_id: SERVICES.premium.id,
    scheduled_date: NEXT_MONDAY,
    start_time: '12:30',
  });

  assert.equal(booking.status, 'pending_payment');
  assert.equal(booking.price.total, 150000);
  assert.equal(booking.price.commission, null, 'komisi disembunyikan untuk customer');
  assert.equal(booking.price.net, null);
  assert.equal(
    new Date(booking.payment.due_at).toISOString(),
    new Date(NOW.getTime() + 30 * 60000).toISOString(),
  );
  assert.deepEqual(booking.allowed_actions, ['pay', 'cancel']);
  assert.deepEqual(
    booking.history.map((h) => [h.from_status, h.to_status]),
    [[null, 'pending_payment']],
  );

  // Penyedia melihat komisi 10% dan pendapatan bersih.
  const asProvider = await request(app)
    .get(`/api/v1/bookings/${booking.id}`)
    .set('Authorization', bearer(providerUser));
  assert.equal(asProvider.body.data.price.total, 150000);
  assert.equal(asProvider.body.data.price.commission, 15000);
  assert.equal(asProvider.body.data.price.net, 135000);
});

test('B1 validasi: tanggal lampau, di luar jam, mode tidak tersedia, jam minimum, lokasi', async () => {
  const { app } = setup();
  const post = (body) =>
    request(app).post('/api/v1/bookings').set('Authorization', bearer(customer)).send(body);
  const hourly = {
    service_id: SERVICES.hourly.id,
    scheduled_date: MONDAY,
    start_time: '11:00',
    service_mode: 'at_customer',
    quantity: 3,
    location_area: 'Bekasi Timur',
    location_address: 'Jl. Melati No. 10',
    location_lat: -6.24,
    location_lng: 106.98,
  };
  const cases = [
    [{ ...fixedBody, scheduled_date: '2026-11-01' }, 'scheduled_date'],
    [{ ...fixedBody, start_time: '16:00' }, 'start_time'],
    [{ ...fixedBody, scheduled_date: '2026-11-08' }, 'start_time'],
    [
      {
        ...hourly,
        service_mode: 'at_provider',
        location_area: undefined,
        location_address: undefined,
      },
      'service_mode',
    ],
    [{ ...hourly, quantity: 1 }, 'quantity'],
    [{ ...hourly, quantity: undefined }, 'quantity'],
    [{ ...hourly, location_address: undefined }, 'location_address'],
    [{ ...fixedBody, start_time: '9:00' }, 'start_time'],
    [{ ...fixedBody, scheduled_date: '2026-11-31' }, 'scheduled_date'],
    [{ ...hourly, start_time: '14:00' }, 'start_time'],
    [{ ...fixedBody, start_time: '15:30' }, 'start_time'],
  ];
  for (const [body, field] of cases) {
    const res = await post(body);
    assert.equal(res.status, 400, `${field}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.error.details[0].field, field);
  }

  assert.equal((await post({ ...fixedBody, service_id: randomUUID() })).status, 404);
});

test('B1 hari ini: jam yang sudah lewat (WIB) ditolak, jam berikutnya boleh', async () => {
  const { app } = setup();
  const late = await request(app)
    .post('/api/v1/bookings')
    .set('Authorization', bearer(customer))
    .send({ ...fixedBody, start_time: '09:30' });
  assert.equal(late.status, 400);
  assert.deepEqual(late.body.error.details, [
    { field: 'start_time', message: 'Jam yang dipilih sudah lewat.' },
  ]);

  await createBooking(app, { ...fixedBody, start_time: '10:00' });
  await createBooking(app, { ...fixedBody, scheduled_date: NEXT_MONDAY, start_time: '08:00' });
});

test('B1 jadwal 24 jam (00:00–23:59): jam mulai 23:00 diterima, 23:30 untuk 1 jam ditolak', async () => {
  const { app } = setup();
  const SATURDAY = '2026-11-07';
  await createBooking(app, { ...fixedBody, scheduled_date: SATURDAY, start_time: '23:00' });
  await createBooking(app, { ...fixedBody, scheduled_date: SATURDAY, start_time: '00:00' });

  const late = await request(app)
    .post('/api/v1/bookings')
    .set('Authorization', bearer(customer))
    .send({ ...fixedBody, scheduled_date: SATURDAY, start_time: '23:30' });
  assert.equal(late.status, 400);
  assert.equal(late.body.error.details[0].field, 'start_time');
});

test('B1 hanya customer aktif: provider 403, customer suspended 403, tanpa login 401', async () => {
  const { app } = setup();
  const post = (user) => {
    const req = request(app).post('/api/v1/bookings').send(fixedBody);
    return user ? req.set('Authorization', bearer(user)) : req;
  };

  assert.equal((await post()).status, 401);
  assert.equal((await post(providerUser)).status, 403);
  const res = await post(suspended);
  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, 'ACCOUNT_SUSPENDED');
});

test('B2/B3 akses: pemilik melihat, pihak lain 404, admin boleh melihat', async () => {
  const { app } = setup();
  const booking = await createBooking(app);
  await createBooking(app, { ...fixedBody, start_time: '13:00' }, otherCustomer);

  const mine = await request(app).get('/api/v1/bookings').set('Authorization', bearer(customer));
  assert.equal(mine.body.data.length, 1);
  assert.deepEqual(mine.body.meta, { page: 1, limit: 12, total_items: 1, total_pages: 1 });

  const forProvider = await request(app)
    .get('/api/v1/bookings')
    .set('Authorization', bearer(providerUser));
  assert.equal(forProvider.body.data.length, 2);
  assert.equal(forProvider.body.data[0].customer.name, 'Budi S.', 'provider melihat nama singkat');

  const filtered = await request(app)
    .get('/api/v1/bookings?status=paid,completed')
    .set('Authorization', bearer(providerUser));
  assert.equal(filtered.body.data.length, 0);

  const otherProvider = await request(app)
    .get('/api/v1/bookings')
    .set('Authorization', bearer(otherProviderUser));
  assert.equal(otherProvider.body.data.length, 0);

  for (const user of [otherCustomer, otherProviderUser]) {
    const res = await request(app)
      .get(`/api/v1/bookings/${booking.id}`)
      .set('Authorization', bearer(user));
    assert.equal(res.status, 404);
  }
  const asAdmin = await request(app)
    .get(`/api/v1/bookings/${booking.id}`)
    .set('Authorization', bearer(admin));
  assert.equal(asAdmin.status, 200);
  assert.equal(
    (await request(app).get('/api/v1/bookings/bukan-uuid').set('Authorization', bearer(customer)))
      .status,
    404,
  );
  assert.equal(
    (await request(app).get('/api/v1/bookings?status=aneh').set('Authorization', bearer(customer)))
      .status,
    400,
  );
});

test('B1 tanggal pesanan maksimal 90 hari ke depan', async () => {
  const { app } = setup();
  const post = (date) =>
    request(app)
      .post('/api/v1/bookings')
      .set('Authorization', bearer(customer))
      .send({ ...fixedBody, scheduled_date: date });

  assert.equal((await post('2027-01-30')).status, 201);
  const far = await post('2027-02-01');
  assert.equal(far.status, 400);
  assert.equal(far.body.error.details[0].field, 'scheduled_date');
  assert.equal((await post('2099-12-31')).status, 400);
});

test('B3 detail pesanan membawa kategori layanan dan rating penyedia', async () => {
  const { app, bookings } = setup();
  const booking = await createBooking(app);
  Object.assign(bookings.rows.get(booking.id), {
    category_id: '7a0e6a8e-1f7e-4b55-9a4d-2f6a1d3e4c5b',
    category_name: 'Servis Elektronik',
    category_slug: 'servis-elektronik',
    provider_rating_avg: '4.5',
    provider_rating_count: 2,
  });

  const res = await request(app)
    .get(`/api/v1/bookings/${booking.id}`)
    .set('Authorization', bearer(customer));
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.data.service.category, {
    id: '7a0e6a8e-1f7e-4b55-9a4d-2f6a1d3e4c5b',
    name: 'Servis Elektronik',
    slug: 'servis-elektronik',
  });
  assert.equal(res.body.data.provider.rating_avg, 4.5);
  assert.equal(res.body.data.provider.rating_count, 2);
});

test('B1 layanan di lokasi customer wajib titik pin; penyedia dapat link navigasi setelah dibayar', async () => {
  const { app, bookings } = setup();
  const noPin = await request(app)
    .post('/api/v1/bookings')
    .set('Authorization', bearer(customer))
    .send({ ...atCustomerBody, location_lat: undefined, location_lng: undefined });
  assert.equal(noPin.status, 400);
  assert.equal(noPin.body.error.details[0].field, 'location_lat');

  const booking = await createBooking(app, atCustomerBody);
  const view = (user) =>
    request(app).get(`/api/v1/bookings/${booking.id}`).set('Authorization', bearer(user));
  assert.equal((await view(providerUser)).body.data.location.navigation_url, null);

  markPaid(bookings, booking.id);
  assert.equal(
    (await view(providerUser)).body.data.location.navigation_url,
    'https://www.google.com/maps/dir/?api=1&destination=-6.238321,106.975612',
  );
  assert.equal((await view(customer)).body.data.location.navigation_url, null);
});

test('pay: membuat tagihan sekali, memakai ulang tagihan yang masih berlaku, dan memvalidasi return_url', async () => {
  const { app, gateway } = setup();
  const booking = await createBooking(app);

  // return_url di luar frontendUrl ditolak 400.
  const badReturn = await act(app, customer, booking.id, 'pay', {
    return_url: 'https://situs-lain.example/hack',
  });
  assert.equal(badReturn.status, 400);
  assert.equal(badReturn.body.error.details[0].field, 'return_url');

  const first = await act(app, customer, booking.id, 'pay', {});
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(gateway.calls.createInvoice.length, 1);
  assert.equal(
    gateway.calls.createInvoice[0].returnUrl,
    `${env.app.frontendUrl}/bookings/${booking.code}/pembayaran`,
  );
  assert.equal(first.body.data.pay_url, 'http://localhost:5000/mock-gateway/pay/inv_1');
  assert.equal(first.body.data.booking.payment.pay_url, first.body.data.pay_url);

  // Memanggil pay lagi memakai ulang tagihan yang masih berlaku.
  const second = await act(app, customer, booking.id, 'pay', {
    return_url: `${env.app.frontendUrl}/custom`,
  });
  assert.equal(second.status, 200);
  assert.equal(gateway.calls.createInvoice.length, 1);
  assert.equal(second.body.data.pay_url, first.body.data.pay_url);

  // GET detail oleh customer saat pending_payment ikut membawa pay_url.
  const detail = await request(app)
    .get(`/api/v1/bookings/${booking.id}`)
    .set('Authorization', bearer(customer));
  assert.equal(detail.body.data.payment.pay_url, first.body.data.pay_url);
});

test('pay: 409 bila bukan pending_payment atau batas bayar lewat; provider 403; pelanggan lain 404', async () => {
  const { app, bookings, setNow } = setup();
  const booking = await createBooking(app);

  assert.equal((await act(app, providerUser, booking.id, 'pay')).status, 403);
  assert.equal((await act(app, otherCustomer, booking.id, 'pay')).status, 404);

  // Lewati batas waktu 30 menit → 409 PAYMENT_EXPIRED.
  setNow(new Date(NOW.getTime() + 31 * 60000));
  const expired = await act(app, customer, booking.id, 'pay');
  assert.equal(expired.status, 409);
  assert.equal(expired.body.error.code, 'PAYMENT_EXPIRED');

  // Sudah paid → 409 INVALID_TRANSITION.
  setNow(NOW);
  markPaid(bookings, booking.id);
  const alreadyPaid = await act(app, customer, booking.id, 'pay');
  assert.equal(alreadyPaid.status, 409);
  assert.equal(alreadyPaid.body.error.code, 'INVALID_TRANSITION');
});

test('bentrok jadwal: pesanan pending yang masih berlaku memegang jam, yang sudah lewat batas tidak', async () => {
  const { app, setNow } = setup();
  const post = (body, user = customer) =>
    request(app).post('/api/v1/bookings').set('Authorization', bearer(user)).send(body);

  await createBooking(app, { ...fixedBody, scheduled_date: NEXT_MONDAY, start_time: '11:00' });

  // Masih dalam jendela 30 menit: customer sama maupun orang lain ditolak 409.
  const sameCustomer = await post(
    { ...fixedBody, scheduled_date: NEXT_MONDAY, start_time: '11:00' },
    customer,
  );
  assert.equal(sameCustomer.status, 409);
  assert.match(sameCustomer.body.error.message, /sudah punya pesanan aktif/);

  const otherBlocked = await post(
    { ...fixedBody, scheduled_date: NEXT_MONDAY, start_time: '11:30' },
    otherCustomer,
  );
  assert.equal(otherBlocked.status, 409);
  assert.match(otherBlocked.body.error.message, /sudah terisi/);

  // Setelah melewati batas bayar 30 menit, jadwal dilepas dan bisa dipesan lagi.
  setNow(new Date(NOW.getTime() + 31 * 60000));
  const afterExpiry = await post(
    { ...fixedBody, scheduled_date: NEXT_MONDAY, start_time: '11:00' },
    otherCustomer,
  );
  assert.equal(afterExpiry.status, 201, JSON.stringify(afterExpiry.body));
});

test('alur paid → in_progress → ditandai selesai → konfirmasi → completed dengan 2 baris pendapatan', async () => {
  const { app, bookings, ledger, setNow } = setup();
  const booking = await createBooking(app, { ...fixedBody, service_id: SERVICES.premium.id });
  markPaid(bookings, booking.id);

  // start hanya pada/setelah tanggal jadwal (MONDAY === NOW)
  const started = await act(app, providerUser, booking.id, 'start');
  assert.equal(started.status, 200);
  assert.equal(started.body.data.status, 'in_progress');
  assert.deepEqual(started.body.data.allowed_actions, ['finish', 'cancel']);

  // finish pada +1 jam
  const finishTime = new Date(NOW.getTime() + 3600000);
  setNow(finishTime);
  const finished = await act(app, providerUser, booking.id, 'finish');
  assert.equal(finished.status, 200);
  assert.equal(finished.body.data.status, 'in_progress');
  assert.equal(
    new Date(finished.body.data.provider_done_at).toISOString(),
    finishTime.toISOString(),
  );
  assert.equal(
    new Date(finished.body.data.confirm_due_at).toISOString(),
    new Date(finishTime.getTime() + 24 * 3600000).toISOString(),
  );
  assert.deepEqual(finished.body.data.allowed_actions, []);

  // confirm pada +2 jam
  const confirmTime = new Date(NOW.getTime() + 2 * 3600000);
  setNow(confirmTime);
  const confirmed = await act(app, customer, booking.id, 'confirm');
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
  assert.equal(confirmed.body.data.status, 'completed');
  assert.equal(confirmed.body.data.final_total, 150000);
  assert.equal(new Date(confirmed.body.data.completed_at).toISOString(), confirmTime.toISOString());

  // 2 baris pendapatan dengan availableAt = confirmTime + 3 hari.
  assert.equal(ledger.entries.length, 2);
  const expectedAvailable = new Date(confirmTime.getTime() + 3 * 86400000).toISOString();
  assert.equal(ledger.entries[0].type, 'earning');
  assert.equal(ledger.entries[0].amount, 150000);
  assert.equal(ledger.entries[0].availableAt.toISOString(), expectedAvailable);
  assert.equal(ledger.entries[1].type, 'commission');
  assert.equal(ledger.entries[1].amount, -15000);
  assert.equal(ledger.entries[1].availableAt.toISOString(), expectedAvailable);

  // Riwayat tidak menambah baris baru saat finish (status tetap in_progress).
  assert.deepEqual(
    confirmed.body.data.history.map((h) => `${h.from_status}->${h.to_status}`),
    [
      'null->pending_payment',
      'pending_payment->paid',
      'paid->in_progress',
      'in_progress->completed',
    ],
  );
});

test('konfirmasi pesanan per jam mengisi jam aktual = jam yang dipesan (syarat CHECK completed)', async () => {
  const { app, bookings, setNow } = setup();
  const booking = await createBooking(app, {
    service_id: SERVICES.hourly.id,
    scheduled_date: MONDAY,
    start_time: '11:00',
    service_mode: 'at_customer',
    quantity: 3,
    location_area: 'Bekasi Timur',
    location_address: 'Jl. Melati No. 10',
    location_lat: -6.24,
    location_lng: 106.98,
  });
  markPaid(bookings, booking.id);
  assert.equal((await act(app, providerUser, booking.id, 'start')).status, 200);
  setNow(new Date(NOW.getTime() + 3600000));
  assert.equal((await act(app, providerUser, booking.id, 'finish')).status, 200);
  setNow(new Date(NOW.getTime() + 2 * 3600000));

  const confirmed = await act(app, customer, booking.id, 'confirm');
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
  assert.equal(confirmed.body.data.status, 'completed');
  assert.equal(confirmed.body.data.actual_quantity, 3);
  assert.equal(confirmed.body.data.final_total, 120000);
});

test('start hanya pada atau setelah tanggal jadwal (WIB)', async () => {
  const { app, bookings } = setup();
  const booking = await createBooking(app, { ...fixedBody, scheduled_date: NEXT_MONDAY });
  markPaid(bookings, booking.id);

  const res = await act(app, providerUser, booking.id, 'start');
  assert.equal(res.status, 400);
  assert.match(res.body.error.message, /tanggal jadwal/);
});

test('aksi status mengirim booking_updated real-time ke pelanggan dan penyedia', async () => {
  const { app, bookings, emitted } = setup();
  const booking = await createBooking(app);
  markPaid(bookings, booking.id);

  const res = await act(app, providerUser, booking.id, 'start');
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const sent = emitted.filter((e) => e.event === 'booking_updated');
  assert.deepEqual(sent.map((e) => e.userId).sort(), [customer.id, providerUser.id].sort());
  assert.deepEqual(sent[0].payload, {
    booking_id: booking.id,
    code: booking.code,
    status: 'in_progress',
  });
});

test('finish/confirm: urutan dan peran yang salah ditolak', async () => {
  const { app, bookings } = setup();
  const booking = await createBooking(app);

  // Belum paid → start/finish/confirm ditolak 409.
  assert.equal((await act(app, providerUser, booking.id, 'start')).status, 409);
  assert.equal((await act(app, providerUser, booking.id, 'finish')).status, 409);
  assert.equal((await act(app, customer, booking.id, 'confirm')).status, 409);

  markPaid(bookings, booking.id);
  // Customer tidak bisa start/finish (403); admin tidak bisa mengubah (403).
  assert.equal((await act(app, customer, booking.id, 'start')).status, 403);
  assert.equal((await act(app, admin, booking.id, 'start')).status, 403);
  assert.equal((await act(app, customer, booking.id, 'finish')).status, 403);

  await act(app, providerUser, booking.id, 'start');
  // Belum ditandai selesai → confirm ditolak 409.
  assert.equal((await act(app, customer, booking.id, 'confirm')).status, 409);

  await act(app, providerUser, booking.id, 'finish');
  // Finish kedua kali ditolak 409.
  const doubleFinish = await act(app, providerUser, booking.id, 'finish');
  assert.equal(doubleFinish.status, 409);
  assert.equal(doubleFinish.body.error.code, 'INVALID_TRANSITION');

  // Provider tidak bisa confirm (403).
  const providerConfirm = await act(app, providerUser, booking.id, 'confirm');
  assert.equal(providerConfirm.status, 403);
});

test('cancel: pending_payment → cancelled dan tagihan dikedaluwarsakan; paid → refunded lewat gateway', async () => {
  const { app, bookings, payments, gateway } = setup();

  // pending_payment dengan tagihan pending → cancelled & expireInvoice dipanggil.
  const pendingBooking = await createBooking(app);
  await act(app, customer, pendingBooking.id, 'pay');
  const cancelled = await act(app, customer, pendingBooking.id, 'cancel');
  assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
  assert.equal(cancelled.body.data.status, 'cancelled');
  assert.equal(cancelled.body.data.cancelled_by, 'customer');
  assert.equal(gateway.calls.expireInvoice.length, 1);
  assert.equal(payments.rows[0].status, 'expired');

  // paid → refunded lewat gateway & payment menjadi refunded.
  const paidBooking = await createBooking(app, { ...fixedBody, start_time: '13:00' });
  await act(app, customer, paidBooking.id, 'pay');
  markPaid(bookings, paidBooking.id, { payments });
  const refunded = await act(app, customer, paidBooking.id, 'cancel');
  assert.equal(refunded.status, 200, JSON.stringify(refunded.body));
  assert.equal(refunded.body.data.status, 'refunded');
  assert.equal(refunded.body.data.cancelled_by, 'customer');
  assert.ok(refunded.body.data.payment.refunded_at);
  assert.equal(gateway.calls.refund.length, 1);
  assert.equal(gateway.calls.refund[0].amount, 50000);
  const paymentRow = payments.rows.find((p) => p.booking_id === paidBooking.id);
  assert.equal(paymentRow.status, 'refunded');
});

test('cancel: provider wajib alasan; tidak bisa setelah menandai selesai; refund gateway gagal → 502 dan status tetap', async () => {
  const { app, bookings, payments, gateway } = setup();
  const booking = await createBooking(app);
  markPaid(bookings, booking.id, { payments });

  // Provider batal tanpa alasan atau alasan < 10 karakter → 400.
  assert.equal((await act(app, providerUser, booking.id, 'cancel')).status, 400);
  assert.equal(
    (await act(app, providerUser, booking.id, 'cancel', { reason: 'Singkat' })).status,
    400,
  );

  // Gateway gagal refund → 502 GATEWAY_ERROR dan status booking tetap paid.
  gateway.failRefund = true;
  const failed = await act(app, providerUser, booking.id, 'cancel', {
    reason: 'Ada keperluan mendadak sekali',
  });
  assert.equal(failed.status, 502);
  assert.equal(failed.body.error.code, 'GATEWAY_ERROR');
  assert.equal(bookings.rows.get(booking.id).status, 'paid');
  gateway.failRefund = false;

  // Setelah mulai dan ditandai selesai, provider tidak bisa membatalkan lagi (409).
  await act(app, providerUser, booking.id, 'start');
  await act(app, providerUser, booking.id, 'finish');
  const afterFinish = await act(app, providerUser, booking.id, 'cancel', {
    reason: 'Sudah terlanjur selesai tapi batal',
  });
  assert.equal(afterFinish.status, 409);
  assert.equal(afterFinish.body.error.code, 'INVALID_TRANSITION');
});

test('aksi status mengirim at yang sama dengan now() yang disuntikkan ke transition', async () => {
  const { app, bookings, setNow } = setup();
  const booking = await createBooking(app);
  markPaid(bookings, booking.id);

  const startAt = new Date('2026-11-02T04:15:00.000Z');
  setNow(startAt);
  const started = await act(app, providerUser, booking.id, 'start');
  assert.equal(started.status, 200);
  assert.equal(bookings.transitionCalls.length, 1);
  assert.equal(bookings.transitionCalls[0].at, startAt);
  assert.equal(
    new Date(started.body.data.history.at(-1).created_at).toISOString(),
    startAt.toISOString(),
  );
});

test('endpoint lama accept/reject/complete/confirm-payment sudah tidak ada (404)', async () => {
  const { app } = setup();
  const booking = await createBooking(app);

  for (const name of ['accept', 'reject', 'complete', 'confirm-payment']) {
    const postRes = await act(app, providerUser, booking.id, name, {}, 'post');
    assert.equal(postRes.status, 404, `POST ${name}`);
    const putRes = await act(app, providerUser, booking.id, name, {}, 'put');
    assert.equal(putRes.status, 404, `PUT ${name}`);
  }
});
