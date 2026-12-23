const express = require('express');
const { z } = require('zod');
const { ApiError, sendSuccess } = require('../utils/response');
const { validate } = require('../utils/validate');
const { notifyBookingById } = require('../realtime/bookingEvents');

const EVENT_TYPES = [
  'invoice.paid',
  'invoice.failed',
  'invoice.expired',
  'transfer.succeeded',
  'transfer.failed',
];

const webhookSchema = z.object({
  event_id: z.string('event_id wajib diisi.').min(1).max(64),
  type: z.enum(EVENT_TYPES, 'Tipe notifikasi tidak dikenal.'),
  amount: z.number('Nominal wajib berupa angka.').int().min(0),
  invoice_id: z.string().optional(),
  transfer_id: z.string().optional(),
  occurred_at: z.string().optional(),
  failure_reason: z.string().optional(),
});

/** Router webhook pembayaran dari gateway (tanpa login, diverifikasi lewat tanda tangan HMAC). */
function createPaymentsWebhookRouter({
  gateway,
  payments,
  payouts = null,
  bookings = null,
  chatHub = null,
  now = () => new Date(),
  logger = console,
}) {
  const router = express.Router();

  router.post('/webhook', express.raw({ type: () => true, limit: '100kb' }), async (req, res) => {
    const raw = Buffer.isBuffer(req.body)
      ? req.body.toString('utf8')
      : typeof req.body === 'string'
        ? req.body
        : '';

    if (!gateway.verifySignature(raw, req.get('x-mock-signature'))) {
      throw new ApiError(401, 'INVALID_SIGNATURE', 'Tanda tangan notifikasi tidak valid.');
    }

    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new ApiError(400, 'VALIDATION_ERROR', 'Body notifikasi bukan JSON yang valid.');
    }

    const event = validate(webhookSchema, parsed);
    const at = now();

    if (event.type.startsWith('invoice.')) {
      const outcome = await payments.processInvoiceEvent({ event, now: at });
      if (outcome.duplicate) {
        return sendSuccess(res, {
          received: true,
          duplicate: true,
          result: outcome.result,
        });
      }
      if (outcome.result === 'amount_mismatch') {
        throw new ApiError(400, 'AMOUNT_MISMATCH', 'Nominal pembayaran tidak sesuai.');
      }
      if (outcome.result === 'late_payment' && outcome.refund) {
        try {
          await gateway.refund({
            invoiceId: outcome.refund.invoiceId,
            amount: outcome.refund.amount,
          });
          await payments.markLateRefunded(outcome.refund.paymentId, now());
        } catch (error) {
          logger.error(`[webhook] gagal refund pembayaran terlambat: ${error.message}`);
        }
      }
      // Pesanan dibayar/kedaluwarsa: kabari pelanggan & penyedia lewat socket.
      if (outcome.bookingId) await notifyBookingById(chatHub, bookings, outcome.bookingId);
      return sendSuccess(res, {
        received: true,
        duplicate: false,
        result: outcome.result,
      });
    }

    const outcome = payouts?.processTransferEvent
      ? await payouts.processTransferEvent({ event, now: at })
      : { duplicate: false, result: 'ignored' };

    return sendSuccess(res, {
      received: true,
      duplicate: Boolean(outcome.duplicate),
      result: outcome.result,
    });
  });

  return router;
}

module.exports = { createPaymentsWebhookRouter };
