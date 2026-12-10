process.env.NODE_ENV = 'test';

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { createMockGateway } = require('../src/payments/mockGateway');
const signature = require('../src/payments/signature');

function createFakeMockGatewayRepo() {
  const invoices = new Map();
  const transfers = new Map();
  let nextTransferOutcome = null;

  return {
    async insertInvoice({ id, reference, amount, expiresAt, returnUrl }) {
      invoices.set(id, {
        id,
        reference,
        amount,
        status: 'open',
        expires_at: expiresAt,
        return_url: returnUrl,
      });
    },
    async findInvoice(id) {
      const row = invoices.get(id);
      return row ? { ...row } : null;
    },
    async updateInvoiceStatus(id, { from, to }) {
      const row = invoices.get(id);
      if (!row || row.status !== from) return false;
      row.status = to;
      return true;
    },
    async insertTransfer({ id, reference, amount, bankCode, accountLast4 }) {
      transfers.set(id, {
        id,
        reference,
        amount,
        bank_code: bankCode,
        account_last4: accountLast4,
        status: 'processing',
        force_outcome: null,
      });
    },
    async findTransfer(id) {
      const row = transfers.get(id);
      return row ? { ...row } : null;
    },
    async updateTransferStatus(id, { from, to }) {
      const row = transfers.get(id);
      if (!row || row.status !== from) return false;
      row.status = to;
      return true;
    },
    async setTransferForce(id, outcome) {
      const row = transfers.get(id);
      if (row) row.force_outcome = outcome;
    },
    async getNextTransferOutcome() {
      return nextTransferOutcome;
    },
    async setNextTransferOutcome(outcome) {
      nextTransferOutcome = outcome;
    },
    async consumeNextTransferOutcome() {
      const current = nextTransferOutcome;
      nextTransferOutcome = null;
      return current;
    },
  };
}

function setupGateway(overrides = {}) {
  const repository = createFakeMockGatewayRepo();
  const events = [];
  const scheduled = [];
  const fixedNow = new Date('2026-12-10T04:00:00.000Z');

  const gateway = createMockGateway({
    repository,
    secret: 'rahasia-uji-mock',
    webhookUrl: 'http://localhost:5000/api/v1/payments/webhook',
    apiPublicUrl: 'http://localhost:5000',
    transferDelayMs: 3000,
    now: () => fixedNow,
    notify: async (event) => {
      events.push(event);
    },
    schedule: (fn, ms) => {
      scheduled.push({ fn, ms });
      return null;
    },
    ...overrides,
  });

  return { gateway, repository, events, scheduled, fixedNow };
}

describe('mock payment gateway dan tanda tangan notifikasi', () => {
  test('createInvoice menghasilkan payUrl berawalan apiPublicUrl/mock-gateway/pay/inv_', async () => {
    const { gateway } = setupGateway();

    const result = await gateway.createInvoice({
      reference: 'DJC-ABC12345',
      amount: 150000,
      expiresAt: new Date('2026-12-10T04:30:00.000Z'),
      returnUrl: 'http://localhost:5173/bookings/DJC-ABC12345/pembayaran',
    });

    assert.match(result.invoiceId, /^inv_[0-9a-f]{32}$/);
    assert.ok(result.payUrl.startsWith('http://localhost:5000/mock-gateway/pay/inv_'));
    assert.equal(result.payUrl, `http://localhost:5000/mock-gateway/pay/${result.invoiceId}`);
  });

  test('payInvoice(success) mengirim 1 event invoice.paid dengan nominal benar', async () => {
    const { gateway, events } = setupGateway();
    const { invoiceId } = await gateway.createInvoice({
      reference: 'DJC-001',
      amount: 150000,
      expiresAt: new Date('2026-12-10T04:30:00.000Z'),
      returnUrl: 'http://localhost:5173/kembali',
    });

    const { invoice, event } = await gateway.payInvoice(invoiceId, { outcome: 'success' });

    assert.equal(invoice.status, 'paid');
    assert.equal(events.length, 1);
    assert.equal(event.type, 'invoice.paid');
    assert.equal(event.invoice_id, invoiceId);
    assert.equal(event.amount, 150000);
    assert.match(event.event_id, /^evt_[0-9a-f]{32}$/);
  });

  test('payInvoice dengan duplicate: true mengirim 2 notifikasi ber-event_id sama', async () => {
    const { gateway, events } = setupGateway();
    const { invoiceId } = await gateway.createInvoice({
      reference: 'DJC-002',
      amount: 150000,
      expiresAt: new Date('2026-12-10T04:30:00.000Z'),
      returnUrl: 'http://localhost:5173/kembali',
    });

    await gateway.payInvoice(invoiceId, { outcome: 'success', duplicate: true });

    assert.equal(events.length, 2);
    assert.equal(events[0].event_id, events[1].event_id);
  });

  test('payInvoice kedua kali pada tagihan sama melempar error sudah diproses', async () => {
    const { gateway } = setupGateway();
    const { invoiceId } = await gateway.createInvoice({
      reference: 'DJC-003',
      amount: 150000,
      expiresAt: new Date('2026-12-10T04:30:00.000Z'),
      returnUrl: 'http://localhost:5173/kembali',
    });

    await gateway.payInvoice(invoiceId, { outcome: 'success' });

    await assert.rejects(() => gateway.payInvoice(invoiceId, { outcome: 'success' }), {
      message: 'Tagihan ini sudah diproses.',
    });
  });

  test('refund berhasil setelah paid dan ditolak untuk tagihan open', async () => {
    const { gateway } = setupGateway();
    const openInv = await gateway.createInvoice({
      reference: 'DJC-OPEN',
      amount: 100000,
      expiresAt: new Date('2026-12-10T04:30:00.000Z'),
      returnUrl: 'http://localhost:5173/kembali',
    });
    await assert.rejects(() => gateway.refund({ invoiceId: openInv.invoiceId, amount: 100000 }), {
      message: 'Refund ditolak gateway.',
    });

    await gateway.payInvoice(openInv.invoiceId, { outcome: 'success' });
    const { refundId } = await gateway.refund({ invoiceId: openInv.invoiceId, amount: 100000 });
    const after = await gateway.findInvoice(openInv.invoiceId);

    assert.match(refundId, /^rf_[0-9a-f]{32}$/);
    assert.equal(after.status, 'refunded');
  });

  test('createTransfer + settleTransfer mengikuti default sukses dan nextTransferOutcome sekali pakai', async () => {
    const { gateway, events } = setupGateway();

    const first = await gateway.createTransfer({
      reference: 'payout-1',
      amount: 132500,
      bankCode: 'BCA',
      accountLast4: '1234',
    });
    const firstEvent = await gateway.settleTransfer(first.transferId);
    assert.equal(firstEvent.type, 'transfer.succeeded');
    assert.equal(firstEvent.transfer_id, first.transferId);

    await gateway.setNextTransferOutcome('failed');
    assert.equal(await gateway.getNextTransferOutcome(), 'failed');

    const second = await gateway.createTransfer({
      reference: 'payout-2',
      amount: 132500,
      bankCode: 'BCA',
      accountLast4: '1234',
    });
    const secondEvent = await gateway.settleTransfer(second.transferId);
    assert.equal(secondEvent.type, 'transfer.failed');
    assert.ok(secondEvent.failure_reason);

    const third = await gateway.createTransfer({
      reference: 'payout-3',
      amount: 132500,
      bankCode: 'BCA',
      accountLast4: '1234',
    });
    const thirdEvent = await gateway.settleTransfer(third.transferId);
    assert.equal(thirdEvent.type, 'transfer.succeeded');
    assert.equal(events.length, 3);
  });

  test('forceTransferOutcome pada transfer processing langsung menghasilkan transfer.failed', async () => {
    const { gateway, events } = setupGateway();
    const { transferId } = await gateway.createTransfer({
      reference: 'payout-force',
      amount: 97500,
      bankCode: 'BNI',
      accountLast4: '5678',
    });

    const event = await gateway.forceTransferOutcome(transferId, 'failed');

    assert.equal(event.type, 'transfer.failed');
    assert.equal(event.transfer_id, transferId);
    assert.ok(event.failure_reason);
    assert.equal(events.length, 1);
  });

  test('createTransfer menjadwalkan penyelesaian dengan transferDelayMs', async () => {
    const { gateway, scheduled } = setupGateway({ transferDelayMs: 4500 });

    await gateway.createTransfer({
      reference: 'payout-sched',
      amount: 50000,
      bankCode: 'BRI',
      accountLast4: '9999',
    });

    assert.equal(scheduled.length, 1);
    assert.equal(scheduled[0].ms, 4500);
  });

  test('signature.verify memvalidasi tanda tangan sah dan menolak body diubah atau bukan hex', () => {
    const secret = 'kunci-rahasia';
    const body = JSON.stringify({ event_id: 'evt_1', amount: 150000 });
    const sig = signature.sign(secret, body);

    assert.equal(signature.verify(secret, body, sig), true);
    assert.equal(signature.verify(secret, `${body} `, sig), false);
    assert.equal(signature.verify(secret, body, 'bukan-hex-64-karakter'), false);
    assert.equal(signature.verify('', body, sig), false);
  });
});
