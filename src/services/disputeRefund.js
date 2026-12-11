const { z } = require('zod');
const { ApiError } = require('../utils/response');

const idSchema = z.uuid();
const notFound = () => new ApiError(404, 'NOT_FOUND', 'Pesanan tidak ditemukan.');

/**
 * Layanan refund sengketa pesanan selesai: refund penuh lewat gateway, potong pendapatan
 * mitra (clawback di ledger), dan catat aksi admin dalam satu transaksi booking.
 */
function createDisputeRefund({
  bookings,
  payments,
  ledger,
  gateway,
  admin,
  now = () => new Date(),
}) {
  async function refund({ bookingId, adminId, reason }) {
    const existing = idSchema.safeParse(bookingId).success
      ? await bookings.findById(bookingId)
      : null;
    if (!existing) throw notFound();

    const at = now();
    let clawback = 0;
    const booking = await bookings.transition(existing.id, {
      to: 'refunded',
      changedBy: adminId,
      at,
      decide: (current) => {
        if (!current) throw notFound();
        if (current.status !== 'completed') {
          throw new ApiError(
            409,
            'INVALID_TRANSITION',
            'Hanya pesanan selesai yang bisa direfund admin.',
          );
        }
        clawback = Number(current.price_total) - Number(current.commission_amount);
        return {
          changes: { cancelled_by: 'admin', status_reason: reason, refunded_at: at },
          reason,
          effects: async (connection, cur) => {
            const payment = await payments.findSucceededForUpdate(connection, cur.id);
            if (!payment) {
              throw new ApiError(
                409,
                'PAYMENT_NOT_FOUND',
                'Data pembayaran pesanan ini tidak ditemukan.',
              );
            }
            try {
              await gateway.refund({
                invoiceId: payment.gateway_invoice_id,
                amount: Number(payment.amount),
              });
            } catch {
              throw new ApiError(502, 'GATEWAY_ERROR', 'Refund gagal diproses. Silakan coba lagi.');
            }
            await payments.setStatus(connection, payment.id, {
              from: 'succeeded',
              to: 'refunded',
              at,
            });
            await ledger.insertClawback(connection, {
              providerId: cur.provider_id,
              bookingId: cur.id,
              amount: clawback,
              availableAt: at,
              createdAt: at,
            });
            await admin.recordAction(connection, {
              adminId,
              action: 'refund_booking',
              targetType: 'booking',
              targetId: cur.id,
              note: reason,
            });
          },
        };
      },
    });

    return { booking, clawback };
  }

  return { refund };
}

module.exports = { createDisputeRefund };
