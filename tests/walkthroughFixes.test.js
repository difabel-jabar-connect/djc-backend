// Perbaikan dari walkthrough pengguna (W6 jam terisi, W11 limit per akun, W13 jam server).
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const request = require('supertest');
const createApp = require('../src/app');
const { signToken } = require('../src/utils/token');

const PROVIDER_ID = randomUUID();
const NOW = new Date('2026-12-14T03:00:00Z');

function appWith(overrides = {}) {
  const calls = [];
  const bookings = {
    async listBookedRanges(providerId, date, now) {
      calls.push({ providerId, date, now });
      return [{ start_time: '14:00', end_time: '15:00' }];
    },
  };
  const reviews = {
    async isPublicProvider(id) {
      return id === PROVIDER_ID;
    },
  };
  const app = createApp({
    bookings,
    reviews,
    pingDb: async () => {},
    now: () => NOW,
    ...overrides,
  });
  return { app, calls };
}

test('W6 GET /providers/:id/booked-slots mengembalikan rentang jam terisi tanpa data pelanggan', async () => {
  const { app, calls } = appWith();
  const res = await request(app).get(
    `/api/v1/providers/${PROVIDER_ID}/booked-slots?date=2026-12-15`,
  );
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.data, [{ start_time: '14:00', end_time: '15:00' }]);
  assert.equal(calls[0].date, '2026-12-15');
  assert.equal(calls[0].now, NOW);
});

test('W6 booked-slots: tanggal tidak valid 400, penyedia tidak publik 404', async () => {
  const { app } = appWith();
  assert.equal(
    (await request(app).get(`/api/v1/providers/${PROVIDER_ID}/booked-slots?date=15-12`)).status,
    400,
  );
  assert.equal(
    (await request(app).get(`/api/v1/providers/${randomUUID()}/booked-slots?date=2026-12-15`))
      .status,
    404,
  );
});

test('W11 limit API dihitung per akun untuk pengguna login, terpisah dari tamu di IP yang sama', async () => {
  const user = { id: randomUUID(), role: 'customer' };
  const { app } = appWith({ apiLimit: 2, redis: null });
  const bearer = `Bearer ${signToken(user).token}`;
  // Tamu menghabiskan jatah IP (2).
  await request(app).get('/api/v1/health');
  await request(app).get('/api/v1/health');
  assert.equal((await request(app).get('/api/v1/health')).status, 429);
  // Pengguna login di IP yang sama tetap punya jatah sendiri (2 × 2 = 4).
  for (let i = 0; i < 4; i += 1) {
    assert.notEqual(
      (await request(app).get('/api/v1/health').set('Authorization', bearer)).status,
      429,
    );
  }
  assert.equal((await request(app).get('/api/v1/health').set('Authorization', bearer)).status, 429);
});
