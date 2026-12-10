// Tes endpoint simulasi dev (/api/v1/dev/sim) tanpa MySQL memakai fake in-memory.
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const express = require('express');
const cookieParser = require('cookie-parser');
const request = require('supertest');
const createApp = require('../src/app');
const env = require('../src/config/env');
const { createDevSimulationRouter } = require('../src/routes/devSimulation');
const { JOB_NAMES } = require('../src/services/jobs');
const { signToken } = require('../src/utils/token');
const notFound = require('../src/middlewares/notFound');
const errorHandler = require('../src/middlewares/errorHandler');

const adminUser = {
  id: randomUUID(),
  role: 'admin',
  status: 'active',
  full_name: 'Pengelola UPTD PPSGHD',
  email: 'admin@djc.test',
  phone: '+6281200000001',
  avatar_url: null,
  has_password: true,
  must_change_password: false,
  email_verified_at: null,
};

const customerUser = {
  id: randomUUID(),
  role: 'customer',
  status: 'active',
  full_name: 'Budi Santoso',
  email: 'budi@djc.test',
  phone: '+6281200000010',
  avatar_url: null,
  has_password: true,
  must_change_password: false,
  email_verified_at: null,
};

const suspendedAdmin = {
  id: randomUUID(),
  role: 'admin',
  status: 'suspended',
  full_name: 'Admin Nonaktif',
  email: 'suspended@djc.test',
  phone: '+6281200000099',
  avatar_url: null,
  has_password: true,
  must_change_password: false,
  email_verified_at: null,
};

const BASE_MS = Date.parse('2026-12-10T03:00:00.000Z');
const bearer = (user) => `Bearer ${signToken(user).token}`;

function setup() {
  const userMap = new Map([
    [adminUser.id, adminUser],
    [customerUser.id, customerUser],
    [suspendedAdmin.id, suspendedAdmin],
  ]);

  let offset = 0;
  const clockCalls = { advance: [], reset: 0 };
  const clock = {
    now: () => new Date(BASE_MS + offset),
    offsetMs: () => offset,
    async advance(ms) {
      clockCalls.advance.push(ms);
      offset += ms;
      return offset;
    },
    async reset() {
      clockCalls.reset += 1;
      offset = 0;
      return 0;
    },
  };

  const jobCalls = [];
  const jobs = {
    async run(name) {
      jobCalls.push(name);
      return { processed: 2 };
    },
  };

  const bookingMap = new Map();
  const pendingPaymentMap = new Map();
  const payoutMap = new Map();
  const pendingBankAccounts = [
    {
      id: randomUUID(),
      provider_name: 'Deni Setiawan',
      bank_code: 'BCA',
      account_last4: '4321',
      created_at: new Date(BASE_MS - 60000).toISOString(),
    },
    {
      id: randomUUID(),
      provider_name: 'Siti Rahmawati',
      bank_code: 'BRI',
      account_last4: '9876',
      created_at: new Date(BASE_MS - 120000).toISOString(),
    },
  ];
  const devOtpMap = new Map([
    [
      pendingBankAccounts[0].id,
      { code: '654321', expires_at: new Date(BASE_MS + 600000).toISOString() },
    ],
  ]);

  const bankAccountService = {
    getDevOtp(accountId) {
      return devOtpMap.get(accountId) ?? null;
    },
  };

  const gatewayCalls = {
    createInvoice: [],
    payInvoice: [],
    setNextTransferOutcome: [],
    forceTransferOutcome: [],
  };
  let nextTransferOutcome = null;
  const gateway = {
    async createInvoice(args) {
      gatewayCalls.createInvoice.push(args);
      const invoiceId = `inv_new_${gatewayCalls.createInvoice.length}`;
      return { invoiceId, payUrl: `http://localhost:5000/mock-gateway/pay/${invoiceId}` };
    },
    async payInvoice(invoiceId, options) {
      gatewayCalls.payInvoice.push({ invoiceId, ...options });
      // Simulasikan efek webhook memperbarui status booking.
      for (const row of bookingMap.values()) {
        if (pendingPaymentMap.get(row.id) === invoiceId) {
          row.status = options.outcome === 'success' ? 'paid' : 'expired';
          if (options.outcome === 'success') row.paid_at = clock.now().toISOString();
        }
      }
      return {
        invoice: {
          id: invoiceId,
          status: options.outcome === 'success' ? 'paid' : options.outcome,
        },
        event: { event_id: `evt_${invoiceId}_${options.outcome}` },
      };
    },
    async getNextTransferOutcome() {
      return nextTransferOutcome;
    },
    async setNextTransferOutcome(outcome) {
      gatewayCalls.setNextTransferOutcome.push(outcome);
      nextTransferOutcome = outcome;
    },
    async forceTransferOutcome(transferId, outcome) {
      gatewayCalls.forceTransferOutcome.push({ transferId, outcome });
      return {
        event_id: `evt_trf_${outcome}`,
        type: `transfer.${outcome}`,
        transfer_id: transferId,
      };
    },
  };

  const paymentCalls = [];
  const payments = {
    async createPending(entry) {
      paymentCalls.push(entry);
      pendingPaymentMap.set(entry.bookingId, entry.invoiceId);
      return { id: randomUUID(), ...entry, status: 'pending' };
    },
  };

  const bookings = {
    add(overrides) {
      const row = {
        id: randomUUID(),
        code: `DJC-SIM${bookingMap.size + 1}`,
        status: 'pending_payment',
        price_total: 150000,
        commission_amount: 15000,
        payment_due_at: new Date(BASE_MS + 1800000).toISOString(),
        paid_at: null,
        ...overrides,
      };
      bookingMap.set(row.id, row);
      return row;
    },
    async findById(id) {
      const row = bookingMap.get(id);
      return row ? { ...row } : null;
    },
  };

  let resetCalls = 0;
  const devSim = {
    async listAccounts() {
      return [...userMap.values()].map((u) => ({
        id: u.id,
        full_name: u.full_name,
        email: u.email,
        role: u.role,
        status: u.status,
      }));
    },
    async listPendingPayments() {
      return [...bookingMap.values()]
        .filter((b) => b.status === 'pending_payment')
        .map((b) => ({
          booking_id: b.id,
          code: b.code,
          customer_name: customerUser.full_name,
          provider_name: 'Deni Setiawan',
          price_total: b.price_total,
          payment_due_at: b.payment_due_at,
          invoice_id: pendingPaymentMap.get(b.id) ?? null,
        }));
    },
    async findLatestPendingPayment(bookingId) {
      const invoiceId = pendingPaymentMap.get(bookingId);
      return invoiceId ? { gateway_invoice_id: invoiceId } : null;
    },
    async listRecentPayouts() {
      return [...payoutMap.values()];
    },
    async listPendingBankAccounts() {
      return pendingBankAccounts.map((acc) => ({ ...acc }));
    },
    async findPayout(id) {
      return payoutMap.get(id) ?? null;
    },
    async resetTransactions() {
      resetCalls += 1;
      const count = bookingMap.size;
      bookingMap.clear();
      pendingPaymentMap.clear();
      payoutMap.clear();
      return count;
    },
  };

  const refundCalls = [];
  const disputeRefund = {
    async refund(args) {
      refundCalls.push(args);
      return {
        booking: { id: args.bookingId, code: 'DJC-DONE', status: 'refunded' },
        clawback: 135000,
      };
    },
  };

  const users = {
    async findById(id) {
      return userMap.get(id) ?? null;
    },
  };

  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use(
    '/api/v1/dev/sim',
    createDevSimulationRouter({
      users,
      bookings,
      clock,
      jobs,
      gateway,
      payments,
      bankAccountService,
      devSim,
      disputeRefund,
      now: clock.now,
    }),
  );
  app.use(notFound);
  app.use(errorHandler);

  return {
    app,
    clockCalls,
    jobCalls,
    gatewayCalls,
    paymentCalls,
    refundCalls,
    bookings,
    pendingPaymentMap,
    payoutMap,
    pendingBankAccounts,
    getResetCalls: () => resetCalls,
  };
}

test('POST /dev/sim/login-as mengembalikan user, token, dan cookie Set-Cookie; user asing 404', async () => {
  const { app } = setup();

  const res = await request(app)
    .post('/api/v1/dev/sim/login-as')
    .send({ user_id: customerUser.id });

  assert.equal(res.status, 200);
  assert.equal(res.body.data.user.id, customerUser.id);
  assert.equal(res.body.data.user.name, customerUser.full_name);
  assert.equal(res.body.data.user.role, 'customer');
  assert.ok(typeof res.body.data.token === 'string' && res.body.data.token.length > 10);
  assert.ok(typeof res.body.data.expires_at === 'string');
  const cookies = res.headers['set-cookie'] ?? [];
  assert.ok(
    cookies.some((header) => header.startsWith('djc_token=')),
    'Set-Cookie djc_token wajib dikirim',
  );

  const missing = await request(app)
    .post('/api/v1/dev/sim/login-as')
    .send({ user_id: randomUUID() });
  assert.equal(missing.status, 404);

  const invalid = await request(app)
    .post('/api/v1/dev/sim/login-as')
    .send({ user_id: 'bukan-uuid' });
  assert.equal(invalid.status, 400);
});

test('rute simulasi admin: 401 tanpa login, 403 untuk customer, 403 admin suspended saat tulis', async () => {
  const { app } = setup();

  assert.equal((await request(app).get('/api/v1/dev/sim/state')).status, 401);
  assert.equal((await request(app).post('/api/v1/dev/sim/clock/reset')).status, 401);

  const asCustomer = await request(app)
    .get('/api/v1/dev/sim/state')
    .set('Authorization', bearer(customerUser));
  assert.equal(asCustomer.status, 403);
  assert.equal(asCustomer.body.error.code, 'FORBIDDEN');

  const suspendedWrite = await request(app)
    .post('/api/v1/dev/sim/clock/advance')
    .set('Authorization', bearer(suspendedAdmin))
    .send({ hours: 1 });
  assert.equal(suspendedWrite.status, 403);
  assert.equal(suspendedWrite.body.error.code, 'ACCOUNT_SUSPENDED');
});

test('GET /dev/sim/state menyertakan jam, pengaturan mock, daftar job, dan OTP dev rekening pending', async () => {
  const { app, pendingBankAccounts } = setup();

  const res = await request(app)
    .get('/api/v1/dev/sim/state')
    .set('Authorization', bearer(adminUser));

  assert.equal(res.status, 200);
  assert.deepEqual(res.body.data.clock, {
    now: new Date(BASE_MS).toISOString(),
    offset_ms: 0,
    offset_hours: 0,
  });
  assert.deepEqual(res.body.data.mock, { next_transfer_outcome: null });
  assert.deepEqual(res.body.data.jobs, JOB_NAMES);
  assert.equal(res.body.data.accounts.length, 3);
  assert.equal(res.body.data.pending_bank_accounts.length, 2);
  assert.equal(res.body.data.pending_bank_accounts[0].id, pendingBankAccounts[0].id);
  assert.equal(res.body.data.pending_bank_accounts[0].otp.code, '654321');
  assert.equal(res.body.data.pending_bank_accounts[1].otp, null);
});

test('POST /dev/sim/clock/advance memajukan jam (72 jam) dan menolak hours tidak valid 400; reset mengembalikan 0', async () => {
  const { app, clockCalls } = setup();

  const res = await request(app)
    .post('/api/v1/dev/sim/clock/advance')
    .set('Authorization', bearer(adminUser))
    .send({ hours: 72 });

  assert.equal(res.status, 200);
  assert.deepEqual(clockCalls.advance, [72 * 3600000]);
  assert.equal(res.body.data.offset_ms, 72 * 3600000);
  assert.equal(res.body.data.now, new Date(BASE_MS + 72 * 3600000).toISOString());

  for (const bad of [
    { hours: 0 },
    { hours: -1 },
    { hours: 2001 },
    { hours: 0.1 },
    { hours: '72' },
    {},
  ]) {
    const invalid = await request(app)
      .post('/api/v1/dev/sim/clock/advance')
      .set('Authorization', bearer(adminUser))
      .send(bad);
    assert.equal(invalid.status, 400, JSON.stringify(bad));
  }

  const reset = await request(app)
    .post('/api/v1/dev/sim/clock/reset')
    .set('Authorization', bearer(adminUser));
  assert.equal(reset.status, 200);
  assert.equal(clockCalls.reset, 1);
  assert.equal(reset.body.data.offset_ms, 0);
  assert.equal(reset.body.data.now, new Date(BASE_MS).toISOString());
});

test('POST /dev/sim/jobs/:name/run menjalankan job valid dan mengembalikan 404 untuk nama tidak valid', async () => {
  const { app, jobCalls } = setup();

  const ok = await request(app)
    .post('/api/v1/dev/sim/jobs/expire-payments/run')
    .set('Authorization', bearer(adminUser));
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body.data, { name: 'expire-payments', result: { processed: 2 } });
  assert.deepEqual(jobCalls, ['expire-payments']);

  const missing = await request(app)
    .post('/api/v1/dev/sim/jobs/job-asing/run')
    .set('Authorization', bearer(adminUser));
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error.code, 'NOT_FOUND');
});

test('POST /dev/sim/bookings/:id/pay memakai invoice ada atau membuat baru, memanggil payInvoice, dan 409 jika bukan pending', async () => {
  const { app, bookings, pendingPaymentMap, gatewayCalls, paymentCalls } = setup();

  // 1. Booking sudah punya invoice pending.
  const withInvoice = bookings.add({ status: 'pending_payment' });
  pendingPaymentMap.set(withInvoice.id, 'inv_existing_1');

  const resExisting = await request(app)
    .post(`/api/v1/dev/sim/bookings/${withInvoice.id}/pay`)
    .set('Authorization', bearer(adminUser))
    .send({ outcome: 'success', duplicate: true });

  assert.equal(resExisting.status, 200);
  assert.equal(gatewayCalls.createInvoice.length, 0);
  assert.equal(paymentCalls.length, 0);
  assert.deepEqual(gatewayCalls.payInvoice[0], {
    invoiceId: 'inv_existing_1',
    outcome: 'success',
    duplicate: true,
  });
  assert.equal(resExisting.body.data.booking.status, 'paid');
  assert.equal(resExisting.body.data.event_id, 'evt_inv_existing_1_success');

  // 2. Booking belum punya invoice pending -> buat invoice + payment dulu.
  const withoutInvoice = bookings.add({
    code: 'DJC-NOINV',
    status: 'pending_payment',
    price_total: 80000,
  });

  const resNew = await request(app)
    .post(`/api/v1/dev/sim/bookings/${withoutInvoice.id}/pay`)
    .set('Authorization', bearer(adminUser))
    .send({ outcome: 'failed' });

  assert.equal(resNew.status, 200);
  assert.equal(gatewayCalls.createInvoice.length, 1);
  assert.equal(gatewayCalls.createInvoice[0].reference, 'DJC-NOINV');
  assert.equal(
    gatewayCalls.createInvoice[0].returnUrl,
    `${env.app.frontendUrl}/bookings/DJC-NOINV/pembayaran`,
  );
  assert.equal(paymentCalls.length, 1);
  assert.equal(paymentCalls[0].bookingId, withoutInvoice.id);
  assert.deepEqual(gatewayCalls.payInvoice[1], {
    invoiceId: 'inv_new_1',
    outcome: 'failed',
    duplicate: false,
  });
  assert.equal(resNew.body.data.booking.status, 'expired');

  // 3. Booking bukan pending_payment -> 409.
  const alreadyPaid = bookings.add({ status: 'paid' });
  const conflict = await request(app)
    .post(`/api/v1/dev/sim/bookings/${alreadyPaid.id}/pay`)
    .set('Authorization', bearer(adminUser))
    .send({ outcome: 'success' });
  assert.equal(conflict.status, 409);

  // 4. Booking tidak ada -> 404.
  const missing = await request(app)
    .post(`/api/v1/dev/sim/bookings/${randomUUID()}/pay`)
    .set('Authorization', bearer(adminUser))
    .send({ outcome: 'success' });
  assert.equal(missing.status, 404);
});

test('POST /dev/sim/payouts/next-outcome dan /payouts/:id/force mengatur & memaksa transfer; tanpa transfer 409', async () => {
  const { app, payoutMap, gatewayCalls } = setup();

  const setFail = await request(app)
    .post('/api/v1/dev/sim/payouts/next-outcome')
    .set('Authorization', bearer(adminUser))
    .send({ outcome: 'failed' });
  assert.equal(setFail.status, 200);
  assert.deepEqual(setFail.body.data, { next_transfer_outcome: 'failed' });

  const clearOutcome = await request(app)
    .post('/api/v1/dev/sim/payouts/next-outcome')
    .set('Authorization', bearer(adminUser))
    .send({ outcome: null });
  assert.equal(clearOutcome.status, 200);
  assert.deepEqual(gatewayCalls.setNextTransferOutcome, ['failed', null]);

  const noTransferId = randomUUID();
  payoutMap.set(noTransferId, { id: noTransferId, gateway_transfer_id: null, status: 'requested' });
  const conflict = await request(app)
    .post(`/api/v1/dev/sim/payouts/${noTransferId}/force`)
    .set('Authorization', bearer(adminUser))
    .send({ outcome: 'succeeded' });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.error.message, 'Pencairan belum dikirim ke gateway.');

  const withTransferId = randomUUID();
  payoutMap.set(withTransferId, {
    id: withTransferId,
    gateway_transfer_id: 'trf_001',
    status: 'processing',
  });
  const forced = await request(app)
    .post(`/api/v1/dev/sim/payouts/${withTransferId}/force`)
    .set('Authorization', bearer(adminUser))
    .send({ outcome: 'failed' });
  assert.equal(forced.status, 200);
  assert.deepEqual(gatewayCalls.forceTransferOutcome, [
    { transferId: 'trf_001', outcome: 'failed' },
  ]);
  assert.equal(forced.body.data.event.type, 'transfer.failed');

  const missing = await request(app)
    .post(`/api/v1/dev/sim/payouts/${randomUUID()}/force`)
    .set('Authorization', bearer(adminUser))
    .send({ outcome: 'succeeded' });
  assert.equal(missing.status, 404);
});

test('POST /dev/sim/bookings/:id/refund-after-payout memanggil disputeRefund.refund dengan alasan default atau kustom', async () => {
  const { app, refundCalls } = setup();
  const bookingId = randomUUID();

  const defaultRes = await request(app)
    .post(`/api/v1/dev/sim/bookings/${bookingId}/refund-after-payout`)
    .set('Authorization', bearer(adminUser))
    .send({});
  assert.equal(defaultRes.status, 200);
  assert.deepEqual(defaultRes.body.data, { status: 'refunded', clawback: 135000 });
  assert.deepEqual(refundCalls[0], {
    bookingId,
    adminId: adminUser.id,
    reason: 'Simulasi refund setelah dana dicairkan.',
  });

  const customRes = await request(app)
    .post(`/api/v1/dev/sim/bookings/${bookingId}/refund-after-payout`)
    .set('Authorization', bearer(adminUser))
    .send({ reason: 'Uji sengketa khusus.' });
  assert.equal(customRes.status, 200);
  assert.equal(refundCalls[1].reason, 'Uji sengketa khusus.');
});

test('POST /dev/sim/reset wajib confirm RESET; jika sah memanggil resetTransactions dan clock.reset', async () => {
  const { app, bookings, clockCalls, getResetCalls } = setup();
  bookings.add({});
  bookings.add({});

  for (const bad of [{}, { confirm: 'reset' }, { confirm: 'YA' }]) {
    const res = await request(app)
      .post('/api/v1/dev/sim/reset')
      .set('Authorization', bearer(adminUser))
      .send(bad);
    assert.equal(res.status, 400, JSON.stringify(bad));
  }
  assert.equal(getResetCalls(), 0);
  assert.equal(clockCalls.reset, 0);

  const ok = await request(app)
    .post('/api/v1/dev/sim/reset')
    .set('Authorization', bearer(adminUser))
    .send({ confirm: 'RESET' });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body.data, { deleted_bookings: 2 });
  assert.equal(getResetCalls(), 1);
  assert.equal(clockCalls.reset, 1);
});

test('router simulasi tidak terpasang saat env.devSimulation false', async () => {
  const prevDevSim = env.devSimulation;
  try {
    env.devSimulation = false;
    const app = createApp({
      users: {
        async findById(id) {
          return id === adminUser.id ? adminUser : null;
        },
      },
    });
    const loginAs = await request(app)
      .post('/api/v1/dev/sim/login-as')
      .send({ user_id: adminUser.id });
    assert.equal(loginAs.status, 404);

    const state = await request(app)
      .get('/api/v1/dev/sim/state')
      .set('Authorization', bearer(adminUser));
    assert.equal(state.status, 404);
  } finally {
    env.devSimulation = prevDevSim;
  }
});
