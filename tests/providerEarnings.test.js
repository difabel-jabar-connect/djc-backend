// Tes endpoint pendapatan penyedia, pencairan dana, rekening ber-OTP, dan webhook transfer tanpa MySQL.
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const request = require('supertest');
const createApp = require('../src/app');
const env = require('../src/config/env');
const { sign, verify } = require('../src/payments/signature');
const { signToken } = require('../src/utils/token');
const { payoutRejection } = require('../src/services/payoutRules');

const PROVIDER_ID = randomUUID();
const providerUser = {
  id: randomUUID(),
  role: 'provider',
  status: 'active',
  full_name: 'Siti Rahmawati',
  email: 'siti@djc.test',
};
const customerUser = {
  id: randomUUID(),
  role: 'customer',
  status: 'active',
  full_name: 'Budi Santoso',
  email: 'budi@djc.test',
};

const NOW = new Date('2026-11-05T03:00:00.000Z'); // Kamis 5 Nov 2026 10.00 WIB
const bearer = (user) => `Bearer ${signToken(user).token}`;

function createHarness({
  ledgerEntries = [],
  bankAccount = null,
  payoutList = [],
  nowFn = () => NOW,
  transferOutcome,
} = {}) {
  const ledger = [...ledgerEntries];
  const payoutsStore = [...payoutList];
  const accounts = bankAccount ? [{ ...bankAccount }] : [];
  const otps = [];
  const sentEmails = [];
  const gatewayCalls = [];
  const webhookCalls = [];

  const users = {
    async findById(id) {
      if (id === providerUser.id) return providerUser;
      if (id === customerUser.id) return customerUser;
      return null;
    },
  };

  const bookings = {
    async findProviderProfileId(userId) {
      return userId === providerUser.id ? PROVIDER_ID : null;
    },
  };

  const earnings = {
    async summary(providerId, at) {
      const atMs = at.getTime();
      const mine = ledger.filter((entry) => entry.provider_id === providerId);
      const held = mine
        .filter(
          (e) =>
            (e.type === 'earning' || e.type === 'commission') &&
            new Date(e.available_at).getTime() > atMs,
        )
        .reduce((sum, e) => sum + Number(e.amount), 0);
      const available = mine
        .filter((e) => new Date(e.available_at).getTime() <= atMs)
        .reduce((sum, e) => sum + Number(e.amount), 0);
      const myPayouts = payoutsStore.filter((p) => p.provider_id === providerId);
      const processing = myPayouts
        .filter((p) => p.status === 'requested' || p.status === 'processing')
        .reduce((sum, p) => sum + Number(p.amount), 0);
      const paidOut = myPayouts
        .filter((p) => p.status === 'succeeded')
        .reduce((sum, p) => sum + Number(p.amount), 0);
      const releases = mine
        .filter((e) => e.type === 'earning' && new Date(e.available_at).getTime() > atMs)
        .map((e) => new Date(e.available_at).getTime());
      const nextRelease = releases.length ? new Date(Math.min(...releases)) : null;
      return { held, available, next_release_at: nextRelease, processing, paid_out: paidOut };
    },
    async listTransactions(providerId, { now: at, type, status, page = 1, limit = 20 }) {
      const atMs = at.getTime();
      const filtered = ledger
        .filter((e) => e.provider_id === providerId)
        .filter((e) => !type || e.type === type)
        .filter((e) => {
          if (!status) return true;
          const isHeld = new Date(e.available_at).getTime() > atMs;
          return status === 'held' ? isHeld : !isHeld;
        })
        .map((e) => ({
          ...e,
          amount: Number(e.amount),
          status: new Date(e.available_at).getTime() > atMs ? 'held' : 'available',
        }));
      const start = (page - 1) * limit;
      return { items: filtered.slice(start, start + limit), total: filtered.length };
    },
    async bookingEarning(providerId, bookingId, at) {
      const rows = ledger.filter((e) => e.provider_id === providerId && e.booking_id === bookingId);
      if (!rows.length) return null;
      const earning = rows.find((r) => r.type === 'earning');
      const commission = rows.find((r) => r.type === 'commission');
      const clawback = rows.find((r) => r.type === 'refund_clawback');
      const priceTotal = Number(earning?.amount ?? 0);
      const comm = Math.abs(Number(commission?.amount ?? 0));
      const availableAt = earning?.available_at ?? rows[0].available_at;
      return {
        booking_id: bookingId,
        booking_code: rows[0].booking_code,
        service_title: rows[0].service_title,
        price_total: priceTotal,
        commission: comm,
        net: priceTotal - comm,
        available_at: availableAt,
        status: new Date(availableAt).getTime() > at.getTime() ? 'held' : 'available',
        clawback: clawback ? Math.abs(Number(clawback.amount)) : 0,
      };
    },
  };

  const toPublicAccount = (row) => ({
    id: row.id,
    provider_id: row.provider_id,
    bank_code: row.bank_code,
    account_last4: row.account_last4,
    holder_name: row.holder_name,
    status: row.status,
    usable_from: row.usable_from,
    activated_at: row.activated_at,
  });

  const bankAccounts = {
    accounts,
    async findActive(providerId) {
      return accounts.find((a) => a.provider_id === providerId && a.status === 'active') ?? null;
    },
    async findPending(providerId) {
      return (
        accounts.find((a) => a.provider_id === providerId && a.status === 'pending_otp') ?? null
      );
    },
    async createPending({
      id,
      providerId,
      bankCode,
      accountNumberEncrypted,
      accountLast4,
      holderName,
      otpHash,
      otpExpiresAt,
    }) {
      for (const acc of accounts) {
        if (acc.provider_id === providerId && acc.status === 'pending_otp') {
          acc.status = 'cancelled';
        }
      }
      const created = {
        id,
        provider_id: providerId,
        bank_code: bankCode,
        account_number_encrypted: accountNumberEncrypted,
        account_last4: accountLast4,
        holder_name: holderName,
        status: 'pending_otp',
        usable_from: null,
        activated_at: null,
      };
      accounts.push(created);
      otps.push({
        id: randomUUID(),
        bank_account_id: id,
        code_hash: otpHash,
        expires_at: otpExpiresAt,
        attempts: 0,
        consumed_at: null,
      });
      return toPublicAccount(created);
    },
    async verifyOtp({ providerId, codeHashFor, now: at, cooldownHours, maxAttempts = 5 }) {
      const account = accounts.find(
        (a) => a.provider_id === providerId && a.status === 'pending_otp',
      );
      if (!account) return { result: 'NO_PENDING' };
      const otp = [...otps]
        .reverse()
        .find((o) => o.bank_account_id === account.id && !o.consumed_at);
      if (!otp || new Date(otp.expires_at).getTime() <= at.getTime()) {
        return { result: 'EXPIRED' };
      }
      if (otp.attempts >= maxAttempts) {
        return { result: 'TOO_MANY_ATTEMPTS' };
      }
      if (codeHashFor(account.id) !== otp.code_hash) {
        otp.attempts += 1;
        return { result: 'INVALID', remaining: maxAttempts - otp.attempts };
      }
      otp.consumed_at = at;
      for (const acc of accounts) {
        if (acc.provider_id === providerId && acc.status === 'active') {
          acc.status = 'replaced';
        }
      }
      account.status = 'active';
      account.activated_at = at;
      account.usable_from = new Date(at.getTime() + cooldownHours * 3600 * 1000);
      return { result: 'OK', account: toPublicAccount(account) };
    },
  };

  const payouts = {
    store: payoutsStore,
    async createRequested({ providerId, idempotencyKey, amount, source, now: at, config }) {
      const existing = payoutsStore.find(
        (p) => p.provider_id === providerId && p.idempotency_key === idempotencyKey,
      );
      if (existing) return { payout: { ...existing }, created: false };

      const { available } = await earnings.summary(providerId, at);
      const account = await bankAccounts.findActive(providerId);
      const rejection = payoutRejection({ available, account, amount, now: at, config });
      if (rejection) return { rejection };

      const payoutAmount = amount ?? available;
      const fee = config.payoutFee;
      const payout = {
        id: randomUUID(),
        provider_id: providerId,
        idempotency_key: idempotencyKey,
        source,
        amount: payoutAmount,
        fee,
        net_amount: payoutAmount - fee,
        bank_account_id: account.id,
        bank_code: account.bank_code,
        account_last4: account.account_last4,
        status: 'requested',
        gateway_transfer_id: null,
        failure_reason: null,
        requested_at: at,
        completed_at: null,
      };
      payoutsStore.push(payout);
      ledger.push({
        id: randomUUID(),
        provider_id: providerId,
        payout_id: payout.id,
        booking_id: null,
        booking_code: null,
        service_title: null,
        type: 'payout',
        amount: -payoutAmount,
        available_at: at,
        note: 'Pencairan dana',
        created_at: at,
      });
      return { payout: { ...payout }, created: true, account };
    },
    async markProcessing(payoutId, transferId) {
      const found = payoutsStore.find((p) => p.id === payoutId && p.status === 'requested');
      if (found) {
        found.status = 'processing';
        found.gateway_transfer_id = transferId;
      }
      return found ? { ...found } : null;
    },
    async findById(providerId, payoutId) {
      const found = payoutsStore.find((p) => p.id === payoutId && p.provider_id === providerId);
      return found ? { ...found } : null;
    },
    async list(providerId, { page = 1, limit = 20 }) {
      const mine = payoutsStore.filter((p) => p.provider_id === providerId);
      const start = (page - 1) * limit;
      return { items: mine.slice(start, start + limit), total: mine.length };
    },
    async findLatestFailed(providerId, since) {
      const found = payoutsStore
        .filter(
          (p) =>
            p.provider_id === providerId &&
            p.status === 'failed' &&
            new Date(p.completed_at).getTime() >= since.getTime(),
        )
        .sort((a, b) => new Date(b.completed_at) - new Date(a.completed_at))[0];
      return found
        ? {
            id: found.id,
            amount: found.amount,
            failure_reason: found.failure_reason,
            completed_at: found.completed_at,
          }
        : null;
    },
    async processTransferEvent(args) {
      webhookCalls.push(args);
      return transferOutcome ?? { duplicate: false, result: 'payout_failed' };
    },
  };

  const mailer = {
    async sendBankOtp(payload) {
      sentEmails.push(payload);
    },
  };

  const gateway = {
    async createTransfer(args) {
      gatewayCalls.push(args);
      return { transferId: `trf_${gatewayCalls.length}` };
    },
    verifySignature(rawBody, signature) {
      return verify(env.payments.mockSecret, rawBody, signature);
    },
  };

  const app = createApp({
    users,
    bookings,
    earnings,
    payouts,
    bankAccounts,
    mailer,
    gateway,
    now: nowFn,
  });

  return { app, sentEmails, gatewayCalls, webhookCalls, accounts, payoutsStore };
}

test('ringkasan pendapatan menghitung saldo, kelayakan cair, dan payout gagal 7 hari terakhir', async () => {
  const readyAccount = {
    id: randomUUID(),
    provider_id: PROVIDER_ID,
    bank_code: 'BCA',
    account_last4: '5678',
    holder_name: 'Siti Rahmawati',
    status: 'active',
    usable_from: new Date('2026-11-01T00:00:00.000Z'),
  };
  const { app } = createHarness({
    bankAccount: readyAccount,
    ledgerEntries: [
      {
        id: randomUUID(),
        provider_id: PROVIDER_ID,
        type: 'earning',
        amount: 150000,
        available_at: new Date('2026-11-04T00:00:00.000Z'),
        created_at: new Date('2026-11-01T00:00:00.000Z'),
      },
      {
        id: randomUUID(),
        provider_id: PROVIDER_ID,
        type: 'commission',
        amount: -15000,
        available_at: new Date('2026-11-04T00:00:00.000Z'),
        created_at: new Date('2026-11-01T00:00:00.000Z'),
      },
      {
        id: randomUUID(),
        provider_id: PROVIDER_ID,
        type: 'earning',
        amount: 100000,
        available_at: new Date('2026-11-08T00:00:00.000Z'),
        created_at: new Date('2026-11-05T00:00:00.000Z'),
      },
      {
        id: randomUUID(),
        provider_id: PROVIDER_ID,
        type: 'commission',
        amount: -10000,
        available_at: new Date('2026-11-08T00:00:00.000Z'),
        created_at: new Date('2026-11-05T00:00:00.000Z'),
      },
    ],
    payoutList: [
      {
        id: 'pay-failed-1',
        provider_id: PROVIDER_ID,
        status: 'failed',
        amount: 75000,
        fee: 2500,
        net_amount: 72500,
        bank_code: 'BCA',
        account_last4: '5678',
        failure_reason: 'Rekening ditolak.',
        completed_at: new Date('2026-11-03T00:00:00.000Z'),
        requested_at: new Date('2026-11-03T00:00:00.000Z'),
        source: 'manual',
      },
    ],
  });

  const res = await request(app)
    .get('/api/v1/provider/earnings/summary')
    .set('Authorization', bearer(providerUser));

  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.data.held, 90000);
  assert.equal(res.body.data.held_days, 3);
  assert.equal(res.body.data.next_release_at, '2026-11-08T00:00:00.000Z');
  assert.equal(res.body.data.available, 135000);
  assert.equal(res.body.data.processing, 0);
  assert.equal(res.body.data.paid_out, 0);
  assert.equal(res.body.data.minimum, 50000);
  assert.equal(res.body.data.fee, 2500);
  assert.equal(res.body.data.can_withdraw, true);
  assert.equal(res.body.data.reason, null);
  assert.equal(res.body.data.reason_message, null);
  assert.equal(res.body.data.reason_detail, null);
  assert.equal(res.body.data.last_failed_payout.id, 'pay-failed-1');
  assert.equal(res.body.data.last_failed_payout.amount, 75000);
  assert.ok(res.body.data.next_scheduled_payout_at);
});

test('daftar transaksi pendapatan mendukung filter tipe, status, dan paginasi serta detail booking', async () => {
  const bookingId = randomUUID();
  const { app } = createHarness({
    ledgerEntries: [
      {
        id: 'le-1',
        provider_id: PROVIDER_ID,
        booking_id: bookingId,
        booking_code: 'DJC-BOOK0001',
        service_title: 'Terapi Wicara',
        payout_id: null,
        type: 'earning',
        amount: 150000,
        available_at: new Date('2026-11-04T00:00:00.000Z'),
        note: 'Pendapatan pesanan',
        created_at: new Date('2026-11-01T00:00:00.000Z'),
      },
      {
        id: 'le-2',
        provider_id: PROVIDER_ID,
        booking_id: bookingId,
        booking_code: 'DJC-BOOK0001',
        service_title: 'Terapi Wicara',
        payout_id: null,
        type: 'commission',
        amount: -15000,
        available_at: new Date('2026-11-04T00:00:00.000Z'),
        note: 'Komisi platform',
        created_at: new Date('2026-11-01T00:00:00.000Z'),
      },
      {
        id: 'le-3',
        provider_id: PROVIDER_ID,
        booking_id: randomUUID(),
        booking_code: 'DJC-BOOK0002',
        service_title: 'Pendampingan',
        payout_id: null,
        type: 'earning',
        amount: 200000,
        available_at: new Date('2026-11-09T00:00:00.000Z'),
        note: 'Pendapatan pesanan',
        created_at: new Date('2026-11-05T00:00:00.000Z'),
      },
    ],
  });

  const heldOnly = await request(app)
    .get('/api/v1/provider/earnings/transactions?status=held&type=earning&page=1&limit=10')
    .set('Authorization', bearer(providerUser));
  assert.equal(heldOnly.status, 200);
  assert.equal(heldOnly.body.data.length, 1);
  assert.equal(heldOnly.body.data[0].id, 'le-3');
  assert.equal(heldOnly.body.data[0].status, 'held');
  assert.deepEqual(heldOnly.body.meta, { page: 1, limit: 10, total_items: 1, total_pages: 1 });

  const detail = await request(app)
    .get(`/api/v1/provider/earnings/bookings/${bookingId}`)
    .set('Authorization', bearer(providerUser));
  assert.equal(detail.status, 200);
  assert.equal(detail.body.data.price_total, 150000);
  assert.equal(detail.body.data.commission, 15000);
  assert.equal(detail.body.data.net, 135000);

  const missing = await request(app)
    .get(`/api/v1/provider/earnings/bookings/${randomUUID()}`)
    .set('Authorization', bearer(providerUser));
  assert.equal(missing.status, 404);
});

test('pencairan dana 201 memanggil gateway dengan net_amount, kunci sama mengembalikan 200 tanpa transfer ganda', async () => {
  const readyAccount = {
    id: randomUUID(),
    provider_id: PROVIDER_ID,
    bank_code: 'MANDIRI',
    account_last4: '4321',
    holder_name: 'Siti Rahmawati',
    status: 'active',
    usable_from: new Date('2026-11-01T00:00:00.000Z'),
  };
  const { app, gatewayCalls } = createHarness({
    bankAccount: readyAccount,
    ledgerEntries: [
      {
        id: 'le-ready',
        provider_id: PROVIDER_ID,
        type: 'earning',
        amount: 135000,
        available_at: new Date('2026-11-04T00:00:00.000Z'),
        created_at: new Date('2026-11-01T00:00:00.000Z'),
      },
    ],
  });

  const first = await request(app)
    .post('/api/v1/provider/payouts')
    .set('Authorization', bearer(providerUser))
    .set('Idempotency-Key', 'payout-key-0001')
    .send({});
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.equal(first.body.data.status, 'processing');
  assert.equal(first.body.data.amount, 135000);
  assert.equal(first.body.data.fee, 2500);
  assert.equal(first.body.data.net_amount, 132500);
  assert.deepEqual(first.body.data.bank, {
    bank_code: 'MANDIRI',
    bank_name: 'Bank Mandiri',
    masked: '****4321',
  });
  assert.equal(gatewayCalls.length, 1);
  assert.equal(gatewayCalls[0].amount, 132500);
  assert.equal(gatewayCalls[0].reference, first.body.data.id);

  // Kirim ulang dengan kunci idempotensi yang sama → 200, tidak memicu transfer kedua.
  const replay = await request(app)
    .post('/api/v1/provider/payouts')
    .set('Authorization', bearer(providerUser))
    .set('Idempotency-Key', 'payout-key-0001')
    .send({});
  assert.equal(replay.status, 200);
  assert.equal(replay.body.data.id, first.body.data.id);
  assert.equal(gatewayCalls.length, 1);

  const listed = await request(app)
    .get('/api/v1/provider/payouts')
    .set('Authorization', bearer(providerUser));
  assert.equal(listed.status, 200);
  assert.equal(listed.body.data.length, 1);
  assert.equal(listed.body.data[0].bank.masked, '****4321');
});

test('header Idempotency-Key kosong atau format tidak valid ditolak 400 VALIDATION_ERROR', async () => {
  const { app } = createHarness();

  const missing = await request(app)
    .post('/api/v1/provider/payouts')
    .set('Authorization', bearer(providerUser))
    .send({});
  assert.equal(missing.status, 400);
  assert.equal(missing.body.error.code, 'VALIDATION_ERROR');
  assert.equal(missing.body.error.details[0].field, 'Idempotency-Key');

  const shortKey = await request(app)
    .post('/api/v1/provider/payouts')
    .set('Authorization', bearer(providerUser))
    .set('Idempotency-Key', 'abc')
    .send({});
  assert.equal(shortKey.status, 400);
  assert.equal(shortKey.body.error.details[0].field, 'Idempotency-Key');

  const badChars = await request(app)
    .post('/api/v1/provider/payouts')
    .set('Authorization', bearer(providerUser))
    .set('Idempotency-Key', 'kunci dengan spasi!')
    .send({});
  assert.equal(badChars.status, 400);
  assert.equal(badChars.body.error.details[0].field, 'Idempotency-Key');
});

test('pencairan ditolak 422 dengan details[0].reason untuk NO_BANK_ACCOUNT, COOLDOWN, BELOW_MINIMUM, NEGATIVE_BALANCE', async () => {
  const readyAccount = {
    id: randomUUID(),
    provider_id: PROVIDER_ID,
    bank_code: 'BCA',
    account_last4: '1111',
    holder_name: 'Siti',
    status: 'active',
    usable_from: new Date('2026-11-01T00:00:00.000Z'),
  };
  const cooldownAccount = {
    ...readyAccount,
    usable_from: new Date('2026-11-06T03:00:00.000Z'),
  };

  // NO_BANK_ACCOUNT
  const hNoBank = createHarness({
    ledgerEntries: [
      { id: '1', provider_id: PROVIDER_ID, type: 'earning', amount: 150000, available_at: NOW },
    ],
  });
  const rNoBank = await request(hNoBank.app)
    .post('/api/v1/provider/payouts')
    .set('Authorization', bearer(providerUser))
    .set('Idempotency-Key', 'key-no-bank-1')
    .send({});
  assert.equal(rNoBank.status, 422);
  assert.equal(rNoBank.body.error.code, 'PAYOUT_REJECTED');
  assert.equal(rNoBank.body.error.details[0].reason, 'NO_BANK_ACCOUNT');

  // BANK_ACCOUNT_COOLDOWN
  const hCooldown = createHarness({
    bankAccount: cooldownAccount,
    ledgerEntries: [
      { id: '1', provider_id: PROVIDER_ID, type: 'earning', amount: 150000, available_at: NOW },
    ],
  });
  const rCooldown = await request(hCooldown.app)
    .post('/api/v1/provider/payouts')
    .set('Authorization', bearer(providerUser))
    .set('Idempotency-Key', 'key-cooldown-1')
    .send({});
  assert.equal(rCooldown.status, 422);
  assert.equal(rCooldown.body.error.details[0].reason, 'BANK_ACCOUNT_COOLDOWN');

  // BELOW_MINIMUM
  const hBelowMin = createHarness({
    bankAccount: readyAccount,
    ledgerEntries: [
      { id: '1', provider_id: PROVIDER_ID, type: 'earning', amount: 30000, available_at: NOW },
    ],
  });
  const rBelowMin = await request(hBelowMin.app)
    .post('/api/v1/provider/payouts')
    .set('Authorization', bearer(providerUser))
    .set('Idempotency-Key', 'key-below-min-1')
    .send({});
  assert.equal(rBelowMin.status, 422);
  assert.equal(rBelowMin.body.error.details[0].reason, 'BELOW_MINIMUM');

  // NEGATIVE_BALANCE
  const hNegative = createHarness({
    bankAccount: readyAccount,
    ledgerEntries: [
      {
        id: '1',
        provider_id: PROVIDER_ID,
        type: 'refund_clawback',
        amount: -135000,
        available_at: NOW,
      },
    ],
  });
  const rNegative = await request(hNegative.app)
    .post('/api/v1/provider/payouts')
    .set('Authorization', bearer(providerUser))
    .set('Idempotency-Key', 'key-negative-1')
    .send({});
  assert.equal(rNegative.status, 422);
  assert.equal(rNegative.body.error.details[0].reason, 'NEGATIVE_BALANCE');
  assert.equal(rNegative.body.error.details[0].amount, 135000);
});

test('alur rekening bank: tambah 202 mengirim OTP, verifikasi salah 400, verifikasi benar aktif dengan usable_now false', async () => {
  const { app, sentEmails } = createHarness();

  const created = await request(app)
    .post('/api/v1/provider/bank-account')
    .set('Authorization', bearer(providerUser))
    .send({
      bank_code: 'BCA',
      account_number: '1234567890',
      holder_name: 'Siti Rahmawati',
    });
  assert.equal(created.status, 202, JSON.stringify(created.body));
  assert.equal(created.body.data.pending.bank_code, 'BCA');
  assert.equal(created.body.data.pending.bank_name, 'BCA');
  assert.equal(created.body.data.pending.masked, '****7890');
  assert.equal(created.body.data.pending.usable_now, false);
  assert.ok(created.body.data.otp_expires_at);
  assert.match(created.body.data.otp_sent_to, /^.{1,2}\*\*\*@/);

  // Kode OTP dan nomor rekening penuh tidak pernah muncul di respons.
  const rawCreated = JSON.stringify(created.body);
  assert.equal(sentEmails.length, 1);
  assert.equal(sentEmails[0].to, 'siti@djc.test');
  assert.match(sentEmails[0].code, /^\d{6}$/);
  assert.ok(!rawCreated.includes('1234567890'));
  assert.ok(!rawCreated.includes(sentEmails[0].code));

  // Verifikasi kode salah → 400 OTP_INVALID dengan sisa percobaan.
  const wrongCode = sentEmails[0].code === '000000' ? '999999' : '000000';
  const wrong = await request(app)
    .post('/api/v1/provider/bank-account/verify-otp')
    .set('Authorization', bearer(providerUser))
    .send({ code: wrongCode });
  assert.equal(wrong.status, 400);
  assert.equal(wrong.body.error.code, 'OTP_INVALID');
  assert.match(wrong.body.error.message, /Sisa 4 percobaan/);

  // Verifikasi kode benar → rekening aktif, tetapi dalam masa cooldown (usable_now: false).
  const ok = await request(app)
    .post('/api/v1/provider/bank-account/verify-otp')
    .set('Authorization', bearer(providerUser))
    .send({ code: sentEmails[0].code });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.data.pending, null);
  assert.equal(ok.body.data.active.status, 'active');
  assert.equal(ok.body.data.active.masked, '****7890');
  assert.equal(ok.body.data.active.usable_now, false);
  assert.equal(
    new Date(ok.body.data.active.usable_from).getTime(),
    NOW.getTime() + 24 * 3600 * 1000,
  );
});

test('otorisasi endpoint pendapatan: pelanggan 403 dan tanpa login 401', async () => {
  const { app } = createHarness();

  const unauth = await request(app).get('/api/v1/provider/earnings/summary');
  assert.equal(unauth.status, 401);

  const forbidden = await request(app)
    .get('/api/v1/provider/earnings/summary')
    .set('Authorization', bearer(customerUser));
  assert.equal(forbidden.status, 403);
});

test('webhook transfer.failed bertanda tangan memanggil payouts.processTransferEvent', async () => {
  const { app, webhookCalls } = createHarness({
    transferOutcome: { duplicate: false, result: 'payout_failed' },
  });
  const payload = {
    event_id: 'evt_trf_fail_1',
    type: 'transfer.failed',
    transfer_id: 'trf_99',
    amount: 132500,
    failure_reason: 'Rekening tidak aktif.',
    occurred_at: NOW.toISOString(),
  };
  const body = JSON.stringify(payload);

  const res = await request(app)
    .post('/api/v1/payments/webhook')
    .set('content-type', 'application/json')
    .set('x-mock-signature', sign(env.payments.mockSecret, body))
    .send(body);

  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual(res.body.data, {
    received: true,
    duplicate: false,
    result: 'payout_failed',
  });
  assert.equal(webhookCalls.length, 1);
  assert.equal(webhookCalls[0].event.transfer_id, 'trf_99');
  assert.equal(webhookCalls[0].event.type, 'transfer.failed');
  assert.equal(webhookCalls[0].now.toISOString(), NOW.toISOString());
});
