// Tes booking dan transisi status tanpa MySQL: repository booking diganti versi in-memory
// yang menjalankan `decide` sama seperti repository asli.
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const request = require('supertest');
const createApp = require('../src/app');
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
const NOW = new Date('2026-11-02T03:00:00Z');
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
  const names = new Map([customer, otherCustomer, suspended].map((u) => [u.id, u.full_name]));
  const owners = new Map([
    [PROVIDER_ID, providerUser.id],
    [OTHER_PROVIDER_ID, otherProviderUser.id],
  ]);
  const withHistory = (row) => (row ? { ...row, history: [...row.history] } : null);
  return {
    rows,
    async findBookableService(id) {
      const service = Object.values(SERVICES).find((s) => s.id === id);
      return service ? { ...service, provider_id: PROVIDER_ID } : null;
    },
    async listSlotsForDay(providerId, day) {
      // Provider buka Senin–Sabtu 08:00–16:00, Minggu tutup.
      return day === 0 ? [] : [{ start_time: '08:00', end_time: '16:00' }];
    },
    async findProviderProfileId(userId) {
      return [...owners].find(([, user]) => user === userId)?.[0] ?? null;
    },
    async findCreateConflict({ customerId, providerId, date, startSec, endSec }) {
      // Sama dengan repository asli: booking aktif yang jamnya tumpang tindih.
      const overlapping = [...rows.values()].filter((row) => {
        const start =
          Number(row.start_time.slice(0, 2)) * 3600 + Number(row.start_time.slice(3, 5)) * 60;
        return (
          row.provider_id === providerId &&
          row.scheduled_date === date &&
          ['requested', 'accepted', 'in_progress'].includes(row.status) &&
          start < endSec &&
          start + Number(row.quantity) * 3600 > startSec
        );
      });
      if (overlapping.some((row) => row.customer_id === customerId)) return 'customer';
      if (overlapping.some((row) => row.status !== 'requested')) return 'provider';
      return null;
    },
    async create(booking, { changedBy }) {
      const row = {
        id: randomUUID(),
        code: `DJC-${rows.size + 1}`,
        status: 'requested',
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
        payment_method: booking.paymentMethod,
        payment_status: 'unpaid',
        paid_at: null,
        cancelled_by: null,
        status_reason: null,
        history: [
          { from_status: null, to_status: 'requested', changed_by_role: 'customer', reason: null },
        ],
        changedBy,
      };
      rows.set(row.id, row);
      return withHistory(row);
    },
    async findById(id) {
      return withHistory(rows.get(id));
    },
    async markPaid(id) {
      const row = rows.get(id);
      if (row.payment_status === 'paid') return null;
      Object.assign(row, { payment_status: 'paid', paid_at: NOW });
      return withHistory(row);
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
    async transition(id, { to, changedBy, decide }) {
      const row = rows.get(id);
      // Sama dengan repository asli: rentang start_time + quantity jam yang tumpang tindih.
      const range = (b) => {
        const start = Number(b.start_time.slice(0, 2)) * 60 + Number(b.start_time.slice(3, 5));
        return [start, start + Number(b.quantity) * 60];
      };
      const hasScheduleConflict = async () =>
        [...rows.values()].some(
          (other) =>
            other.id !== id &&
            other.provider_id === row.provider_id &&
            other.scheduled_date === row.scheduled_date &&
            ['accepted', 'in_progress'].includes(other.status) &&
            range(other)[0] < range(row)[1] &&
            range(other)[1] > range(row)[0],
        );
      const { changes = {}, reason = null } = await decide({ ...row }, { hasScheduleConflict });
      const role = [customer, otherCustomer, providerUser, otherProviderUser].find(
        (u) => u.id === changedBy,
      ).role;
      row.history.push({ from_status: row.status, to_status: to, changed_by_role: role, reason });
      Object.assign(row, changes, { status: to });
      return withHistory(row);
    },
  };
}

function fakePaymentAccounts() {
  const byProvider = new Map();
  return {
    byProvider,
    async listByProvider(providerId) {
      return byProvider.get(providerId) ?? [];
    },
  };
}

function setup() {
  const bookings = fakeBookings();
  const paymentAccounts = fakePaymentAccounts();
  const app = createApp({ bookings, paymentAccounts, users: fakeUsers(), now: () => NOW });
  return { app, bookings, paymentAccounts };
}

const fixedBody = {
  service_id: SERVICES.fixed.id,
  scheduled_date: MONDAY,
  start_time: '11:00',
  service_mode: 'at_provider',
};

async function createBooking(app, body = fixedBody, user = customer) {
  const res = await request(app)
    .post('/api/v1/bookings')
    .set('Authorization', bearer(user))
    .send(body);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.data;
}

const act = (app, user, id, name, body = {}, method = 'put') =>
  request(app)
    [method](`/api/v1/bookings/${id}/${name}`)
    .set('Authorization', bearer(user))
    .send(body);

test('helper: nama singkat dan tanggal WIB', () => {
  assert.equal(shortName('Budi Santoso'), 'Budi S.');
  assert.equal(shortName('Ani'), 'Ani');
  assert.equal(todayInJakarta(new Date('2026-11-01T18:00:00Z')), '2026-11-02');
});

test('B1 customer membuat booking requested dengan snapshot harga dan riwayat', async () => {
  const { app } = setup();

  const booking = await createBooking(app, {
    service_id: SERVICES.hourly.id,
    scheduled_date: NEXT_MONDAY,
    start_time: '12:30',
    service_mode: 'at_customer',
    quantity: 3,
    location_area: 'Bekasi Timur, Kota Bekasi',
    location_address: 'Jl. Melati No. 10',
    location_lat: -6.24,
    location_lng: 106.98,
    customer_note: 'Rumah pagar hijau.',
  });

  assert.equal(booking.status, 'requested');
  assert.equal(booking.pricing_type_snapshot, 'hourly');
  assert.equal(booking.unit_price_snapshot, 40000);
  assert.equal(booking.quantity, 3);
  assert.equal(booking.estimated_total, 120000);
  assert.equal(booking.location.address, 'Jl. Melati No. 10', 'customer melihat alamatnya sendiri');
  assert.equal(booking.provider.phone, null);
  assert.equal(booking.provider.photo_url, 'https://res.cloudinary.com/djc/image/upload/deni.webp');
  assert.equal(booking.provider.photo_alt, 'Foto Deni');
  assert.deepEqual(
    booking.history.map((h) => [h.from_status, h.to_status]),
    [[null, 'requested']],
  );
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
  // NOW = Senin 10.00 WIB; slot 08:00–16:00 masih buka, tetapi 09:30 sudah lewat.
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
  await createBooking(app, fixedBody, otherCustomer);

  const mine = await request(app).get('/api/v1/bookings').set('Authorization', bearer(customer));
  assert.equal(mine.body.data.length, 1);
  assert.deepEqual(mine.body.meta, { page: 1, limit: 12, total_items: 1, total_pages: 1 });

  const forProvider = await request(app)
    .get('/api/v1/bookings')
    .set('Authorization', bearer(providerUser));
  assert.equal(forProvider.body.data.length, 2);
  assert.equal(forProvider.body.data[0].customer.name, 'Budi S.', 'provider melihat nama singkat');

  const filtered = await request(app)
    .get('/api/v1/bookings?status=accepted,completed')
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

test('alur lengkap requested → accepted → in_progress → completed tercatat di riwayat', async () => {
  const { app } = setup();
  const booking = await createBooking(app);

  assert.equal((await act(app, providerUser, booking.id, 'accept')).body.data.status, 'accepted');
  assert.equal(
    (await act(app, providerUser, booking.id, 'start', {}, 'post')).body.data.status,
    'in_progress',
  );
  const done = await act(app, providerUser, booking.id, 'complete');
  assert.equal(done.status, 200);
  assert.equal(done.body.data.status, 'completed');
  assert.equal(done.body.data.final_total, 50000, 'fixed: final_total = estimated_total');

  const detail = await request(app)
    .get(`/api/v1/bookings/${booking.id}`)
    .set('Authorization', bearer(customer));
  assert.deepEqual(
    detail.body.data.history.map((h) => `${h.from_status}->${h.to_status}:${h.changed_by_role}`),
    [
      'null->requested:customer',
      'requested->accepted:provider',
      'accepted->in_progress:provider',
      'in_progress->completed:provider',
    ],
  );
});

test('state machine: lompat status ditolak 409 INVALID_TRANSITION', async () => {
  const { app } = setup();
  const booking = await createBooking(app);

  for (const name of ['start', 'complete']) {
    const res = await act(app, providerUser, booking.id, name);
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'INVALID_TRANSITION');
  }
  await act(app, providerUser, booking.id, 'accept');
  assert.equal((await act(app, providerUser, booking.id, 'accept')).status, 409);
  assert.equal(
    (await act(app, providerUser, booking.id, 'reject', { reason: 'Kapasitas penuh hari itu' }))
      .status,
    409,
  );
});

test('accept ditolak 409 jika jadwalnya tumpang tindih dengan pesanan yang sudah diterima', async () => {
  const { app } = setup();
  const first = await createBooking(app);
  const second = await createBooking(app, fixedBody, otherCustomer);
  const otherTime = await createBooking(app, { ...fixedBody, start_time: '13:00' });
  // Per jam 13:30 selama 2 jam menabrak blok 13:00–14:00; 14:00 pas setelahnya boleh.
  const hourly = {
    service_id: SERVICES.hourly.id,
    scheduled_date: MONDAY,
    service_mode: 'at_customer',
    quantity: 2,
    location_area: 'Bekasi Timur',
    location_address: 'Jl. Melati No. 10',
    location_lat: -6.24,
    location_lng: 106.98,
  };
  const overlapping = await createBooking(app, { ...hourly, start_time: '13:30' }, otherCustomer);
  const adjacent = await createBooking(app, { ...hourly, start_time: '14:00' });

  assert.equal((await act(app, providerUser, first.id, 'accept')).status, 200);
  const clash = await act(app, providerUser, second.id, 'accept');
  assert.equal(clash.status, 409);
  assert.equal(clash.body.error.code, 'CONFLICT');
  assert.equal((await act(app, providerUser, otherTime.id, 'accept')).status, 200);
  assert.equal((await act(app, providerUser, overlapping.id, 'accept')).status, 409);
  assert.equal((await act(app, providerUser, adjacent.id, 'accept')).status, 200);

  // Setelah pesanan pertama dibatalkan, jadwal itu kosong lagi.
  await act(app, customer, first.id, 'cancel');
  assert.equal((await act(app, providerUser, second.id, 'accept')).status, 200);
});

test('B1 menolak pesanan dobel dari customer yang sama dan jam yang sudah diterima', async () => {
  const { app } = setup();
  const post = (body, user = customer) =>
    request(app).post('/api/v1/bookings').set('Authorization', bearer(user)).send(body);

  const first = await createBooking(app);
  const dobel = await post(fixedBody);
  assert.equal(dobel.status, 409);
  assert.equal(dobel.body.error.code, 'CONFLICT');
  assert.match(dobel.body.error.message, /sudah punya pesanan aktif/);

  // Customer lain masih boleh mengajukan jam yang sama selama belum ada yang diterima.
  const second = await createBooking(app, fixedBody, otherCustomer);
  assert.equal((await act(app, providerUser, second.id, 'accept')).status, 200);

  // Setelah jam itu diterima penyedia, pesanan baru yang menabraknya ditolak.
  await act(app, customer, first.id, 'cancel');
  const taken = await post({ ...fixedBody, start_time: '11:30' });
  assert.equal(taken.status, 409);
  assert.match(taken.body.error.message, /sudah terisi/);

  // Jam yang tidak bertabrakan tetap boleh.
  assert.equal((await post({ ...fixedBody, start_time: '12:00' })).status, 201);
});

test('B1 tanggal pesanan maksimal 90 hari ke depan', async () => {
  const { app } = setup();
  const post = (date) =>
    request(app)
      .post('/api/v1/bookings')
      .set('Authorization', bearer(customer))
      .send({ ...fixedBody, scheduled_date: date });

  // NOW = Senin 2 Nov 2026; batasnya 31 Jan 2027 (Minggu, provider tutup).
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

test('reject wajib alasan minimal 10 karakter dan tersimpan sebagai status_reason', async () => {
  const { app } = setup();
  const booking = await createBooking(app);

  assert.equal((await act(app, providerUser, booking.id, 'reject')).status, 400);
  assert.equal(
    (await act(app, providerUser, booking.id, 'reject', { reason: 'Penuh' })).status,
    400,
  );

  const res = await act(app, providerUser, booking.id, 'reject', {
    reason: 'Kapasitas penuh di jam tersebut',
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.status, 'rejected');
  assert.equal(res.body.data.status_reason, 'Kapasitas penuh di jam tersebut');
  assert.equal(res.body.data.history.at(-1).reason, 'Kapasitas penuh di jam tersebut');
});

test('start hanya pada atau setelah tanggal jadwal (WIB)', async () => {
  const { app } = setup();
  const booking = await createBooking(app, { ...fixedBody, scheduled_date: NEXT_MONDAY });
  await act(app, providerUser, booking.id, 'accept');

  const res = await act(app, providerUser, booking.id, 'start');
  assert.equal(res.status, 400);
  assert.match(res.body.error.message, /tanggal jadwal/);
});

test('complete: hourly wajib actual_quantity, starting_from wajib final_total ≥ harga awal', async () => {
  const { app } = setup();
  const toInProgress = async (body) => {
    const booking = await createBooking(app, body);
    await act(app, providerUser, booking.id, 'accept');
    await act(app, providerUser, booking.id, 'start');
    return booking;
  };

  const hourly = await toInProgress({
    service_id: SERVICES.hourly.id,
    scheduled_date: MONDAY,
    start_time: '11:00',
    service_mode: 'at_customer',
    quantity: 2,
    location_area: 'Bekasi Timur',
    location_address: 'Jl. Melati No. 10',
    location_lat: -6.24,
    location_lng: 106.98,
  });
  assert.equal((await act(app, providerUser, hourly.id, 'complete')).status, 400);
  const hourlyDone = await act(app, providerUser, hourly.id, 'complete', { actual_quantity: 2.5 });
  assert.equal(hourlyDone.body.data.actual_quantity, 2.5);
  assert.equal(hourlyDone.body.data.final_total, 100000);

  const from = await toInProgress({ ...fixedBody, service_id: SERVICES.from.id });
  assert.equal((await act(app, providerUser, from.id, 'complete')).status, 400);
  const tooLow = await act(app, providerUser, from.id, 'complete', { final_total: 50000 });
  assert.equal(tooLow.status, 400);
  assert.equal(tooLow.body.error.details[0].field, 'final_total');
  const fromDone = await act(app, providerUser, from.id, 'complete', { final_total: 110000 });
  assert.equal(fromDone.body.data.final_total, 110000);
});

test('cancel: customer dari requested/accepted; provider hanya dari accepted dengan alasan', async () => {
  const { app } = setup();

  const first = await createBooking(app);
  const byCustomer = await act(app, customer, first.id, 'cancel');
  assert.equal(byCustomer.status, 200);
  assert.equal(byCustomer.body.data.cancelled_by, 'customer');

  const second = await createBooking(app);
  assert.equal(
    (await act(app, providerUser, second.id, 'cancel', { reason: 'Ada keperluan mendadak' }))
      .status,
    409,
  );
  await act(app, providerUser, second.id, 'accept');
  assert.equal((await act(app, providerUser, second.id, 'cancel')).status, 400);
  const byProvider = await act(app, providerUser, second.id, 'cancel', {
    reason: 'Ada keperluan mendadak',
  });
  assert.equal(byProvider.status, 200);
  assert.equal(byProvider.body.data.cancelled_by, 'provider');
  assert.equal(byProvider.body.data.status_reason, 'Ada keperluan mendadak');

  const third = await createBooking(app);
  await act(app, providerUser, third.id, 'accept');
  await act(app, providerUser, third.id, 'start');
  assert.equal(
    (await act(app, customer, third.id, 'cancel')).status,
    409,
    'in_progress tidak bisa dibatalkan',
  );
});

test('peran salah: customer tidak bisa accept (403), provider lain dan admin tidak bisa mengubah', async () => {
  const { app } = setup();
  const booking = await createBooking(app);

  const res = await act(app, customer, booking.id, 'accept');
  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, 'FORBIDDEN');
  assert.equal((await act(app, otherProviderUser, booking.id, 'accept')).status, 404);
  assert.equal((await act(app, admin, booking.id, 'accept')).status, 403);
});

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

test('B1 layanan di lokasi customer wajib titik pin; penyedia dapat link navigasi setelah diterima', async () => {
  const { app } = setup();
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
  assert.equal((await act(app, providerUser, booking.id, 'accept')).status, 200);
  assert.equal(
    (await view(providerUser)).body.data.location.navigation_url,
    'https://www.google.com/maps/dir/?api=1&destination=-6.238321,106.975612',
  );
  assert.equal((await view(customer)).body.data.location.navigation_url, null);
});

test('pembayaran: default COD; transfer/QRIS hanya jika penyedia punya tujuan pembayarannya', async () => {
  const { app, paymentAccounts } = setup();
  const cod = await createBooking(app);
  assert.deepEqual(cod.payment, { method: 'cod', status: 'unpaid', paid_at: null, accounts: null });

  const post = (body) =>
    request(app).post('/api/v1/bookings').set('Authorization', bearer(customer)).send(body);
  for (const method of ['transfer', 'qris']) {
    const res = await post({ ...fixedBody, start_time: '13:00', payment_method: method });
    assert.equal(res.status, 400, method);
    assert.equal(res.body.error.details[0].field, 'payment_method');
  }
  assert.equal((await post({ ...fixedBody, payment_method: 'gopay' })).status, 400);

  const bank = {
    id: randomUUID(),
    type: 'bank',
    provider_name: 'BCA',
    account_number: '1234567890',
    account_holder: 'Deni',
    qris_image_url: null,
    created_at: NOW,
  };
  const qris = {
    id: randomUUID(),
    type: 'qris',
    provider_name: 'QRIS',
    account_number: null,
    account_holder: null,
    qris_image_url: 'https://res.cloudinary.com/demo/image/upload/qris.webp',
    created_at: NOW,
  };
  paymentAccounts.byProvider.set(PROVIDER_ID, [qris, bank]);
  const transfer = await createBooking(app, {
    ...fixedBody,
    start_time: '13:00',
    payment_method: 'transfer',
  });
  assert.equal(transfer.payment.method, 'transfer');

  const view = (user) =>
    request(app).get(`/api/v1/bookings/${transfer.id}`).set('Authorization', bearer(user));
  // Rekening baru terlihat oleh customer setelah pesanan diterima, dan hanya yang cocok.
  assert.equal((await view(customer)).body.data.payment.accounts, null);
  await act(app, providerUser, transfer.id, 'accept');
  const opened = (await view(customer)).body.data.payment.accounts;
  assert.deepEqual(
    opened.map((a) => [a.type, a.account_number]),
    [['bank', '1234567890']],
  );
  assert.equal((await view(providerUser)).body.data.payment.accounts, null);
});

test('P1 confirm-payment: hanya penyedia, sejak diterima, sekali saja', async () => {
  const { app } = setup();
  const booking = await createBooking(app);
  const confirm = (user) => act(app, user, booking.id, 'confirm-payment', {}, 'post');

  assert.equal((await confirm(providerUser)).status, 409, 'requested belum bisa');
  await act(app, providerUser, booking.id, 'accept');
  assert.equal((await confirm(customer)).status, 403);
  assert.equal((await confirm(otherProviderUser)).status, 404);

  const paid = await confirm(providerUser);
  assert.equal(paid.status, 200, JSON.stringify(paid.body));
  assert.equal(paid.body.data.payment.status, 'paid');
  assert.ok(paid.body.data.payment.paid_at);
  assert.equal(paid.body.data.status, 'accepted', 'status pesanan tidak berubah');
  assert.equal((await confirm(providerUser)).status, 409);
});
