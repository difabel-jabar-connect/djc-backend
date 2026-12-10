// Tes unit job otomatis (kedaluwarsa pembayaran, konfirmasi otomatis, pencairan terjadwal,
// pencairan macet) dengan repository & service palsu.
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createJobs, JOB_NAMES } = require('../src/services/jobs');

function defaultConfig(overrides = {}) {
  return {
    payments: {
      holdDays: 3,
      payoutMin: 50000,
      payoutStuckMinutes: 30,
      ...overrides,
    },
  };
}

function silentLogger() {
  const infos = [];
  const errors = [];
  return {
    infos,
    errors,
    info(message) {
      infos.push(message);
    },
    error(message) {
      errors.push(message);
    },
  };
}

test('expirePayments memanggil expireOne per id dan gateway.expireInvoice per invoice; error expireInvoice tidak menghentikan job', async () => {
  const fixedNow = new Date('2026-12-14T02:00:00.000Z');
  const expiredCalls = [];
  const invoiceCalls = [];
  const logger = silentLogger();

  const jobs = createJobs({
    now: () => fixedNow,
    config: defaultConfig(),
    logger,
    bookings: {
      async listOverduePayments(at) {
        assert.equal(at.getTime(), fixedNow.getTime());
        return ['b1', 'b2', 'b3'];
      },
      async expireOne(id, at) {
        expiredCalls.push({ id, at });
        if (id === 'b1') return { invoiceIds: ['inv-1', 'inv-2'] };
        if (id === 'b2') return null;
        return { invoiceIds: ['inv-3'] };
      },
    },
    payouts: {},
    payoutService: {},
    gateway: {
      async expireInvoice(invoiceId) {
        invoiceCalls.push(invoiceId);
        if (invoiceId === 'inv-1') {
          throw new Error('gateway timeout');
        }
      },
    },
  });

  const result = await jobs.expirePayments();
  assert.deepEqual(result, { processed: 2 });
  assert.deepEqual(
    expiredCalls.map((call) => call.id),
    ['b1', 'b2', 'b3'],
  );
  assert.deepEqual(invoiceCalls, ['inv-1', 'inv-2', 'inv-3']);
  assert.equal(logger.errors.length, 1);
  assert.match(logger.errors[0], /inv-1/);
  assert.match(logger.errors[0], /gateway timeout/);
});

test('autoConfirm memakai holdDays dari config untuk setiap kandidat', async () => {
  const fixedNow = new Date('2026-12-14T02:00:00.000Z');
  const calls = [];

  const jobs = createJobs({
    now: () => fixedNow,
    config: defaultConfig({ holdDays: 5 }),
    logger: silentLogger(),
    bookings: {
      async listDueConfirmations(at) {
        assert.equal(at.getTime(), fixedNow.getTime());
        return ['b1', 'b2', 'b3'];
      },
      async autoConfirmOne(id, at, holdDays) {
        calls.push({ id, at, holdDays });
        return id === 'b2' ? null : { id };
      },
    },
    payouts: {},
    payoutService: {},
    gateway: {},
  });

  const result = await jobs.autoConfirm();
  assert.deepEqual(result, { processed: 2 });
  assert.deepEqual(calls, [
    { id: 'b1', at: fixedNow, holdDays: 5 },
    { id: 'b2', at: fixedNow, holdDays: 5 },
    { id: 'b3', at: fixedNow, holdDays: 5 },
  ]);
});

test('scheduledPayouts: di luar jendela dilewati; di Senin 08.00 WIB memanggil requestScheduled per kandidat', async () => {
  let candidateCalls = 0;
  const outsideJobs = createJobs({
    // Senin 07.59 WIB = 00.59 UTC (di luar jendela)
    now: () => new Date('2026-12-14T00:59:00.000Z'),
    config: defaultConfig(),
    logger: silentLogger(),
    bookings: {},
    payouts: {
      async listScheduledCandidates() {
        candidateCalls += 1;
        return ['p1'];
      },
    },
    payoutService: {},
    gateway: {},
  });

  const skipped = await outsideJobs.scheduledPayouts();
  assert.deepEqual(skipped, { processed: 0, skipped: 'outside_window' });
  assert.equal(candidateCalls, 0);

  // Senin 08.00 WIB = 2026-12-14T01:00:00Z
  const mondayMorning = new Date('2026-12-14T01:00:00.000Z');
  const requestCalls = [];
  const logger = silentLogger();

  const insideJobs = createJobs({
    now: () => mondayMorning,
    config: defaultConfig({ payoutMin: 50000 }),
    logger,
    bookings: {},
    payouts: {
      async listScheduledCandidates(at, minimum) {
        assert.equal(at.getTime(), mondayMorning.getTime());
        assert.equal(minimum, 50000);
        return ['p1', 'p2', 'p3', 'p4', 'p5'];
      },
    },
    payoutService: {
      async requestScheduled(args) {
        requestCalls.push(args);
        if (args.providerId === 'p1') return { payout: { id: 'po-1' }, created: true };
        if (args.providerId === 'p2') return { rejection: { reason: 'BANK_ACCOUNT_COOLDOWN' } };
        if (args.providerId === 'p3') return { payout: { id: 'po-3' }, created: false };
        if (args.providerId === 'p4') throw new Error('koneksi db putus');
        return { payout: { id: 'po-5' }, created: true };
      },
    },
    gateway: {},
  });

  const result = await insideJobs.scheduledPayouts();
  assert.deepEqual(result, { processed: 2, rejected: 1 });
  assert.deepEqual(requestCalls, [
    { providerId: 'p1', key: 'scheduled-2026-12-14' },
    { providerId: 'p2', key: 'scheduled-2026-12-14' },
    { providerId: 'p3', key: 'scheduled-2026-12-14' },
    { providerId: 'p4', key: 'scheduled-2026-12-14' },
    { providerId: 'p5', key: 'scheduled-2026-12-14' },
  ]);
  assert.equal(logger.errors.length, 1);
  assert.match(logger.errors[0], /p4/);
  assert.match(logger.errors[0], /koneksi db putus/);
});

test('flagStuckPayouts memakai olderThan = now - 30 menit', async () => {
  const fixedNow = new Date('2026-12-14T02:00:00.000Z');
  let captured = null;

  const jobs = createJobs({
    now: () => fixedNow,
    config: defaultConfig({ payoutStuckMinutes: 30 }),
    logger: silentLogger(),
    bookings: {},
    payouts: {
      async flagStuck(args) {
        captured = args;
        return 4;
      },
    },
    payoutService: {},
    gateway: {},
  });

  const result = await jobs.flagStuckPayouts();
  assert.deepEqual(result, { processed: 4 });
  assert.equal(captured.now.toISOString(), '2026-12-14T02:00:00.000Z');
  assert.equal(captured.olderThan.toISOString(), '2026-12-14T01:30:00.000Z');
});

test('penjaga sedang berjalan melewatkan panggilan tumpang tindih pada job yang sama', async () => {
  let release;
  let callCount = 0;

  const jobs = createJobs({
    now: () => new Date('2026-12-14T02:00:00.000Z'),
    config: defaultConfig(),
    logger: silentLogger(),
    bookings: {
      listOverduePayments() {
        callCount += 1;
        return new Promise((resolve) => {
          release = resolve;
        });
      },
    },
    payouts: {
      async flagStuck() {
        return 1;
      },
    },
    payoutService: {},
    gateway: {},
  });

  const first = jobs.expirePayments();
  const overlapped = await jobs.expirePayments();
  assert.deepEqual(overlapped, { processed: 0, skipped: 'running' });

  // Job lain tetap dapat berjalan meski expire-payments sedang berjalan.
  const other = await jobs.run('flag-stuck-payouts');
  assert.deepEqual(other, { processed: 1 });

  release([]);
  assert.deepEqual(await first, { processed: 0 });
  assert.equal(callCount, 1);

  // Setelah selesai, panggilan berikutnya kembali berjalan normal.
  const second = jobs.expirePayments();
  release([]);
  assert.deepEqual(await second, { processed: 0 });
  assert.equal(callCount, 2);
});

test('run menolak nama job yang tidak dikenal dan mendukung semua JOB_NAMES', async () => {
  assert.deepEqual(JOB_NAMES, [
    'expire-payments',
    'auto-confirm',
    'scheduled-payouts',
    'flag-stuck-payouts',
  ]);

  const jobs = createJobs({
    now: () => new Date('2026-12-14T00:00:00.000Z'),
    config: defaultConfig(),
    logger: silentLogger(),
    bookings: {
      async listOverduePayments() {
        return [];
      },
      async listDueConfirmations() {
        return [];
      },
    },
    payouts: {
      async flagStuck() {
        return 0;
      },
    },
    payoutService: {},
    gateway: {},
  });

  for (const name of JOB_NAMES) {
    const res = await jobs.run(name);
    assert.equal(res.processed, 0);
  }
  await assert.rejects(() => jobs.run('tidak-ada'), /Job tidak dikenal\./);
  await assert.rejects(() => jobs.run('toString'), /Job tidak dikenal\./);
});

test('start memanggil keempat job berurutan dan error satu job tidak menghentikan lainnya', async () => {
  const order = [];
  const logger = silentLogger();
  let finishAll;
  const allRan = new Promise((resolve) => {
    finishAll = resolve;
  });

  const jobs = createJobs({
    now: () => new Date('2026-12-14T01:00:00.000Z'),
    config: defaultConfig(),
    logger,
    bookings: {
      async listOverduePayments() {
        order.push('expire-payments');
        return ['b1'];
      },
      async expireOne() {
        return { invoiceIds: [] };
      },
      async listDueConfirmations() {
        order.push('auto-confirm');
        throw new Error('database mati');
      },
    },
    payouts: {
      async listScheduledCandidates() {
        order.push('scheduled-payouts');
        return [];
      },
      async flagStuck() {
        order.push('flag-stuck-payouts');
        finishAll();
        return 2;
      },
    },
    payoutService: {},
    gateway: {},
  });

  jobs.start(60_000);
  await allRan;
  // Tunggu microtask terakhir agar log logger.info untuk job ke-4 selesai ditulis.
  await new Promise((resolve) => setImmediate(resolve));
  jobs.stop();

  assert.deepEqual(order, [
    'expire-payments',
    'auto-confirm',
    'scheduled-payouts',
    'flag-stuck-payouts',
  ]);
  assert.equal(logger.errors.length, 1);
  assert.match(logger.errors[0], /\[jobs\] auto-confirm gagal: database mati/);
  assert.ok(logger.infos.some((msg) => msg.includes('expire-payments')));
  assert.ok(logger.infos.some((msg) => msg.includes('flag-stuck-payouts')));
});
