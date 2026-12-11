const { randomUUID } = require('node:crypto');
const db = require('../config/db');

const PAYMENT_COLUMNS = `id, booking_id, gateway, gateway_invoice_id, amount, status,
  pay_url, expires_at, paid_at, refunded_at, created_at, updated_at`;

async function inTransaction(fn) {
  const connection = await db.getPool().getConnection();
  try {
    await connection.beginTransaction();
    const result = await fn(connection);
    await connection.commit();
    return result;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

function insertHistory(connection, { bookingId, from, to, changedBy, reason, at }) {
  return connection.query(
    `INSERT INTO booking_status_history
       (id, booking_id, from_status, to_status, changed_by, reason, created_at)
     VALUES (?, ?, ?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP(6)))`,
    [randomUUID(), bookingId, from, to, changedBy, reason, at ?? null],
  );
}

/** Membuat baris pembayaran pending baru untuk tagihan gateway. */
async function createPending({
  bookingId,
  gateway,
  invoiceId,
  amount,
  payUrl,
  expiresAt,
  createdAt,
}) {
  const id = randomUUID();
  const pool = db.getPool();
  await pool.query(
    `INSERT INTO payments
       (id, booking_id, gateway, gateway_invoice_id, amount, status, pay_url, expires_at,
        created_at)
     VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, COALESCE(?, CURRENT_TIMESTAMP(6)))`,
    [id, bookingId, gateway, invoiceId, amount, payUrl, expiresAt, createdAt ?? null],
  );
  const [rows] = await pool.query(`SELECT ${PAYMENT_COLUMNS} FROM payments WHERE id = ? LIMIT 1`, [
    id,
  ]);
  return rows[0] ?? null;
}

/** Pembayaran pending terbaru milik booking yang belum melewati batas waktu. */
async function findReusable(bookingId, now) {
  const [rows] = await db.getPool().query(
    `SELECT ${PAYMENT_COLUMNS} FROM payments
     WHERE booking_id = ? AND status = 'pending' AND expires_at > ?
     ORDER BY created_at DESC, id DESC
     LIMIT 1`,
    [bookingId, now],
  );
  return rows[0] ?? null;
}

/** Mengunci semua pembayaran pending milik booking dalam transaksi pemanggil. */
async function listPendingForUpdate(connection, bookingId) {
  const [rows] = await connection.query(
    `SELECT ${PAYMENT_COLUMNS} FROM payments
     WHERE booking_id = ? AND status = 'pending'
     FOR UPDATE`,
    [bookingId],
  );
  return rows;
}

/** Mengunci pembayaran succeeded terbaru milik booking dalam transaksi pemanggil. */
async function findSucceededForUpdate(connection, bookingId) {
  const [rows] = await connection.query(
    `SELECT ${PAYMENT_COLUMNS} FROM payments
     WHERE booking_id = ? AND status = 'succeeded'
     ORDER BY paid_at DESC, created_at DESC, id DESC
     LIMIT 1
     FOR UPDATE`,
    [bookingId],
  );
  return rows[0] ?? null;
}

/** Mengubah status pembayaran secara kondisional tanpa mengubah kolom waktu lain. */
async function setStatus(connection, paymentId, { from, to, at }) {
  const sets = ['status = ?'];
  const params = [to];
  if (to === 'succeeded') {
    sets.push('paid_at = ?');
    params.push(at);
  } else if (to === 'refunded') {
    sets.push('refunded_at = ?');
    params.push(at);
  }
  params.push(paymentId, from);
  const [result] = await connection.query(
    `UPDATE payments SET ${sets.join(', ')} WHERE id = ? AND status = ?`,
    params,
  );
  return result.affectedRows === 1;
}

/** Memproses notifikasi webhook invoice.* secara idempoten dalam satu transaksi. */
async function processInvoiceEvent({ event, now }) {
  try {
    return await inTransaction(async (connection) => {
      try {
        await connection.query(
          `INSERT INTO gateway_events (event_id, type, payload, result)
           VALUES (?, ?, ?, 'processing')`,
          [event.event_id, event.type, JSON.stringify(event)],
        );
      } catch (error) {
        if (error.code === 'ER_DUP_ENTRY') {
          const dup = new Error('Notifikasi duplikat.');
          dup.isDuplicateEvent = true;
          throw dup;
        }
        throw error;
      }

      let result = 'ignored';
      let booking = null;
      let refund;

      const [paymentRows] = await connection.query(
        `SELECT ${PAYMENT_COLUMNS} FROM payments WHERE gateway_invoice_id = ? FOR UPDATE`,
        [event.invoice_id ?? ''],
      );
      const payment = paymentRows[0] ?? null;

      if (!payment) {
        result = 'unknown_invoice';
      } else if (Number(event.amount) !== Number(payment.amount)) {
        result = 'amount_mismatch';
      } else {
        const [bookingRows] = await connection.query(
          'SELECT id, status FROM bookings WHERE id = ? FOR UPDATE',
          [payment.booking_id],
        );
        booking = bookingRows[0] ?? null;

        if (event.type === 'invoice.paid') {
          if (payment.status !== 'pending') {
            result = 'ignored';
          } else {
            await setStatus(connection, payment.id, {
              from: 'pending',
              to: 'succeeded',
              at: now,
            });
            if (booking && booking.status === 'pending_payment') {
              await connection.query(
                `UPDATE bookings SET status = 'paid', paid_at = ? WHERE id = ?`,
                [now, booking.id],
              );
              await insertHistory(connection, {
                bookingId: booking.id,
                from: 'pending_payment',
                to: 'paid',
                changedBy: null,
                reason: null,
                at: now,
              });
              result = 'paid';
            } else {
              result = 'late_payment';
              refund = {
                paymentId: payment.id,
                invoiceId: payment.gateway_invoice_id,
                amount: Number(payment.amount),
              };
            }
          }
        } else if (event.type === 'invoice.failed' || event.type === 'invoice.expired') {
          if (payment.status === 'pending') {
            const paymentNext = event.type === 'invoice.failed' ? 'failed' : 'expired';
            await setStatus(connection, payment.id, {
              from: 'pending',
              to: paymentNext,
              at: now,
            });
            if (booking && booking.status === 'pending_payment') {
              const reason =
                event.type === 'invoice.failed'
                  ? 'Pembayaran gagal.'
                  : 'Batas waktu pembayaran habis.';
              await connection.query(
                `UPDATE bookings SET status = 'expired', status_reason = ? WHERE id = ?`,
                [reason, booking.id],
              );
              await insertHistory(connection, {
                bookingId: booking.id,
                from: 'pending_payment',
                to: 'expired',
                changedBy: null,
                reason,
                at: now,
              });
              result = 'expired';
            } else {
              result = 'ignored';
            }
          } else {
            result = 'ignored';
          }
        }
      }

      await connection.query('UPDATE gateway_events SET result = ? WHERE event_id = ?', [
        result,
        event.event_id,
      ]);

      const output = { duplicate: false, result, bookingId: booking?.id ?? null };
      if (refund) output.refund = refund;
      return output;
    });
  } catch (error) {
    if (error.isDuplicateEvent) return { duplicate: true };
    throw error;
  }
}

/** Menandai pembayaran terlambat yang telah direfund di gateway. */
async function markLateRefunded(paymentId, now) {
  const [result] = await db.getPool().query(
    `UPDATE payments SET status = 'refunded', refunded_at = ?
     WHERE id = ? AND status = 'succeeded'`,
    [now, paymentId],
  );
  return result.affectedRows === 1;
}

module.exports = {
  createPending,
  findReusable,
  listPendingForUpdate,
  findSucceededForUpdate,
  setStatus,
  processInvoiceEvent,
  markLateRefunded,
};
