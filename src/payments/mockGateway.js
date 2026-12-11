const { randomUUID } = require('node:crypto');
const { sign, verify } = require('./signature');

const INVOICE_OUTCOMES = {
  success: { status: 'paid', type: 'invoice.paid' },
  failed: { status: 'failed', type: 'invoice.failed' },
  expired: { status: 'expired', type: 'invoice.expired' },
};

const TRANSFER_OUTCOMES = new Set(['succeeded', 'failed']);
const FAILURE_REASON = 'Rekening tujuan menolak transfer (simulasi).';

function makeId(prefix) {
  return `${prefix}_${randomUUID().replace(/-/g, '')}`;
}

function defaultSchedule(fn, ms) {
  const timer = setTimeout(fn, ms);
  timer.unref?.();
  return timer;
}

/**
 * Implementasi mock payment gateway (docs/payment-flow.md §5).
 * Hanya membaca/menulis tabel mock_gateway_* dan mengirim notifikasi lewat webhook.
 */
function createMockGateway({
  repository,
  secret,
  webhookUrl,
  apiPublicUrl,
  transferDelayMs,
  now = () => new Date(),
  notify,
  schedule = defaultSchedule,
  logger = console,
}) {
  const baseUrl = String(apiPublicUrl || '').replace(/\/+$/, '');

  const sendNotification =
    notify ||
    (async (event) => {
      const body = JSON.stringify(event);
      try {
        await fetch(webhookUrl, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-mock-signature': sign(secret, body),
          },
          body,
        });
      } catch (error) {
        logger.error(`[mock-gateway] gagal mengirim notifikasi: ${error.message}`);
      }
    });

  async function createInvoice({ reference, amount, expiresAt, returnUrl }) {
    const invoiceId = makeId('inv');
    await repository.insertInvoice({
      id: invoiceId,
      reference,
      amount,
      expiresAt,
      returnUrl,
    });
    return {
      invoiceId,
      payUrl: `${baseUrl}/mock-gateway/pay/${invoiceId}`,
    };
  }

  async function findInvoice(invoiceId) {
    return repository.findInvoice(invoiceId);
  }

  async function payInvoice(invoiceId, { outcome, duplicate = false }) {
    const mapped = INVOICE_OUTCOMES[outcome];
    if (!mapped) {
      throw new Error('Hasil pembayaran tidak dikenal.');
    }
    const existing = await repository.findInvoice(invoiceId);
    if (!existing) {
      throw new Error('Tagihan tidak ditemukan.');
    }
    const updated = await repository.updateInvoiceStatus(invoiceId, {
      from: 'open',
      to: mapped.status,
    });
    if (!updated) {
      throw new Error('Tagihan ini sudah diproses.');
    }

    const event = {
      event_id: makeId('evt'),
      type: mapped.type,
      invoice_id: invoiceId,
      amount: Number(existing.amount),
      occurred_at: now().toISOString(),
    };
    await sendNotification(event);
    if (duplicate) {
      await sendNotification(event);
    }

    const invoice = await repository.findInvoice(invoiceId);
    return { invoice, event };
  }

  async function expireInvoice(invoiceId) {
    return repository.updateInvoiceStatus(invoiceId, { from: 'open', to: 'expired' });
  }

  async function refund({ invoiceId, amount }) {
    const existing = await repository.findInvoice(invoiceId);
    if (!existing || existing.status !== 'paid' || Number(existing.amount) !== Number(amount)) {
      throw new Error('Refund ditolak gateway.');
    }
    const updated = await repository.updateInvoiceStatus(invoiceId, {
      from: 'paid',
      to: 'refunded',
    });
    if (!updated) {
      throw new Error('Refund ditolak gateway.');
    }
    return { refundId: makeId('rf') };
  }

  async function settleTransfer(transferId) {
    const transfer = await repository.findTransfer(transferId);
    if (!transfer || transfer.status !== 'processing') {
      return null;
    }

    let outcome = transfer.force_outcome;
    if (!outcome) {
      outcome = (await repository.consumeNextTransferOutcome()) || 'succeeded';
    }

    const updated = await repository.updateTransferStatus(transferId, {
      from: 'processing',
      to: outcome,
    });
    if (!updated) {
      return null;
    }

    const event = {
      event_id: makeId('evt'),
      type: outcome === 'succeeded' ? 'transfer.succeeded' : 'transfer.failed',
      transfer_id: transferId,
      amount: Number(transfer.amount),
      occurred_at: now().toISOString(),
      ...(outcome === 'failed' ? { failure_reason: FAILURE_REASON } : {}),
    };
    await sendNotification(event);
    return event;
  }

  async function createTransfer({ reference, amount, bankCode, accountLast4 }) {
    const transferId = makeId('trf');
    await repository.insertTransfer({
      id: transferId,
      reference,
      amount,
      bankCode,
      accountLast4,
    });
    schedule(() => {
      settleTransfer(transferId).catch((error) => {
        logger.error(`[mock-gateway] gagal menyelesaikan transfer: ${error.message}`);
      });
    }, transferDelayMs);
    return { transferId };
  }

  async function forceTransferOutcome(transferId, outcome) {
    if (!TRANSFER_OUTCOMES.has(outcome)) {
      throw new Error('Hasil transfer tidak dikenal.');
    }
    const transfer = await repository.findTransfer(transferId);
    if (!transfer) {
      throw new Error('Transfer tidak ditemukan.');
    }
    await repository.setTransferForce(transferId, outcome);
    if (transfer.status === 'processing') {
      return settleTransfer(transferId);
    }
    return null;
  }

  async function setNextTransferOutcome(outcome) {
    if (outcome !== null && !TRANSFER_OUTCOMES.has(outcome)) {
      throw new Error('Hasil transfer tidak dikenal.');
    }
    await repository.setNextTransferOutcome(outcome);
  }

  async function getNextTransferOutcome() {
    return repository.getNextTransferOutcome();
  }

  function verifySignature(rawBody, signature) {
    return verify(secret, rawBody, signature);
  }

  return {
    createInvoice,
    findInvoice,
    payInvoice,
    expireInvoice,
    refund,
    createTransfer,
    settleTransfer,
    forceTransferOutcome,
    setNextTransferOutcome,
    getNextTransferOutcome,
    verifySignature,
  };
}

module.exports = { createMockGateway };
