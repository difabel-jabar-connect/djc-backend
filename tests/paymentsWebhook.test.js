// Tes endpoint webhook pembayaran (/api/v1/payments/webhook) tanpa MySQL.
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const createApp = require('../src/app');
const { sign, verify } = require('../src/payments/signature');

const SECRET = 'rahasia-webhook-uji';
const NOW = new Date('2026-12-10T04:00:00.000Z');

function setup({ processInvoiceEvent, bookings = null, chatHub = undefined } = {}) {
  const calls = { processInvoiceEvent: [], markLateRefunded: [], refund: [] };
  const payments = {
    async processInvoiceEvent(args) {
      calls.processInvoiceEvent.push(args);
      return processInvoiceEvent ? processInvoiceEvent(args) : { duplicate: false, result: 'paid' };
    },
    async markLateRefunded(paymentId, at) {
      calls.markLateRefunded.push({ paymentId, at });
      return true;
    },
  };
  const gateway = {
    verifySignature: (raw, sig) => verify(SECRET, raw, sig),
    async refund(args) {
      calls.refund.push(args);
      return { refundId: 'rf_1' };
    },
  };
  const app = createApp({
    payments,
    gateway,
    payouts: null,
    now: () => NOW,
    ...(bookings ? { bookings } : {}),
    ...(chatHub ? { chatHub } : {}),
  });
  return { app, calls };
}

function sendWebhook(app, rawBody, signature = sign(SECRET, rawBody)) {
  const req = request(app).post('/api/v1/payments/webhook').set('content-type', 'application/json');
  if (signature !== null) {
    req.set('x-mock-signature', signature);
  }
  return req.send(rawBody);
}

test('webhook: tanda tangan salah atau kosong ditolak 401 INVALID_SIGNATURE', async () => {
  const { app } = setup();
  const body = JSON.stringify({
    event_id: 'evt_1',
    type: 'invoice.paid',
    invoice_id: 'inv_1',
    amount: 150000,
  });

  const badSig = await sendWebhook(app, body, sign('kunci-salah', body));
  assert.equal(badSig.status, 401);
  assert.equal(badSig.body.error.code, 'INVALID_SIGNATURE');

  const noSig = await sendWebhook(app, body, null);
  assert.equal(noSig.status, 401);
  assert.equal(noSig.body.error.code, 'INVALID_SIGNATURE');
});

test('webhook: body bukan JSON yang valid ditolak 400 VALIDATION_ERROR', async () => {
  const { app } = setup();
  const raw = '{bukan-json';

  const res = await sendWebhook(app, raw);
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, 'VALIDATION_ERROR');
});

test('webhook: invoice.paid diteruskan ke processInvoiceEvent dan mengembalikan hasil paid', async () => {
  const { app, calls } = setup();
  const payload = {
    event_id: 'evt_paid_1',
    type: 'invoice.paid',
    invoice_id: 'inv_1',
    amount: 150000,
    occurred_at: NOW.toISOString(),
  };

  const res = await sendWebhook(app, JSON.stringify(payload));
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual(res.body.data, { received: true, duplicate: false, result: 'paid' });
  assert.equal(calls.processInvoiceEvent.length, 1);
  assert.equal(calls.processInvoiceEvent[0].event.event_id, 'evt_paid_1');
  assert.equal(calls.processInvoiceEvent[0].now.toISOString(), NOW.toISOString());
});

test('webhook: notifikasi duplikat mengembalikan duplicate: true', async () => {
  const { app } = setup({
    processInvoiceEvent: async () => ({ duplicate: true }),
  });
  const body = JSON.stringify({
    event_id: 'evt_dup_1',
    type: 'invoice.paid',
    invoice_id: 'inv_1',
    amount: 150000,
  });

  const res = await sendWebhook(app, body);
  assert.equal(res.status, 200);
  assert.equal(res.body.data.received, true);
  assert.equal(res.body.data.duplicate, true);
});

test('webhook: nominal tidak cocok (amount_mismatch) mengembalikan 400 AMOUNT_MISMATCH', async () => {
  const { app } = setup({
    processInvoiceEvent: async () => ({ duplicate: false, result: 'amount_mismatch' }),
  });
  const body = JSON.stringify({
    event_id: 'evt_mismatch_1',
    type: 'invoice.paid',
    invoice_id: 'inv_1',
    amount: 999,
  });

  const res = await sendWebhook(app, body);
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, 'AMOUNT_MISMATCH');
});

test('webhook: late_payment memicu gateway.refund dan markLateRefunded lalu tetap 200', async () => {
  const { app, calls } = setup({
    processInvoiceEvent: async () => ({
      duplicate: false,
      result: 'late_payment',
      bookingId: 'b_1',
      refund: { paymentId: 'pay_1', invoiceId: 'inv_late', amount: 150000 },
    }),
  });
  const body = JSON.stringify({
    event_id: 'evt_late_1',
    type: 'invoice.paid',
    invoice_id: 'inv_late',
    amount: 150000,
  });

  const res = await sendWebhook(app, body);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.data, { received: true, duplicate: false, result: 'late_payment' });
  assert.deepEqual(calls.refund, [{ invoiceId: 'inv_late', amount: 150000 }]);
  assert.equal(calls.markLateRefunded.length, 1);
  assert.equal(calls.markLateRefunded[0].paymentId, 'pay_1');
  assert.equal(calls.markLateRefunded[0].at.toISOString(), NOW.toISOString());
});

test('webhook: transfer.succeeded tanpa payouts mengembalikan result ignored', async () => {
  const { app } = setup();
  const body = JSON.stringify({
    event_id: 'evt_trf_1',
    type: 'transfer.succeeded',
    transfer_id: 'trf_1',
    amount: 132500,
  });

  const res = await sendWebhook(app, body);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.data, { received: true, duplicate: false, result: 'ignored' });
});

test('webhook: invoice.paid mengabari pelanggan & penyedia lewat booking_updated', async () => {
  const emitted = [];
  const { app } = setup({
    processInvoiceEvent: async () => ({ duplicate: false, result: 'paid', bookingId: 'bk-1' }),
    bookings: {
      async findById(id) {
        return {
          id,
          code: 'DJC-ABC',
          status: 'paid',
          customer_id: 'cust-1',
          provider_user_id: 'prov-user-1',
        };
      },
    },
    chatHub: {
      attach() {},
      toBooking() {},
      toUser: (userId, event, payload) => emitted.push({ userId, event, payload }),
    },
  });
  const body = JSON.stringify({
    event_id: 'evt_rt_1',
    type: 'invoice.paid',
    invoice_id: 'inv_rt_1',
    amount: 150000,
  });
  const res = await sendWebhook(app, body);
  assert.equal(res.status, 200);
  assert.deepEqual(
    emitted.map((e) => [e.userId, e.event, e.payload.status]),
    [
      ['cust-1', 'booking_updated', 'paid'],
      ['prov-user-1', 'booking_updated', 'paid'],
    ],
  );
});
