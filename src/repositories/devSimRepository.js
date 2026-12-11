const db = require('../config/db');

const RESET_TABLES = [
  'ledger_entries',
  'payouts',
  'bank_account_otps',
  'provider_bank_accounts',
  'gateway_events',
  'payments',
  'reviews',
  'booking_messages',
  'booking_status_history',
  'bookings',
  'mock_gateway_transfers',
  'mock_gateway_invoices',
];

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

/** Daftar akun untuk fitur ganti akun cepat di panel simulasi dev. */
async function listAccounts(limit = 100) {
  const [rows] = await db.getPool().query(
    `SELECT id, full_name, email, role, status
     FROM users
     ORDER BY role, full_name, id
     LIMIT ?`,
    [Number(limit)],
  );
  return rows;
}

/** Daftar pesanan pending_payment beserta invoice pending terbaru (bila ada). */
async function listPendingPayments() {
  const [rows] = await db.getPool().query(
    `SELECT b.id AS booking_id, b.code,
            cu.full_name AS customer_name,
            pp.display_name AS provider_name,
            b.price_total, b.payment_due_at,
            (SELECT p.gateway_invoice_id
             FROM payments p
             WHERE p.booking_id = b.id AND p.status = 'pending'
             ORDER BY p.created_at DESC, p.id DESC
             LIMIT 1) AS invoice_id
     FROM bookings b
     JOIN users cu ON cu.id = b.customer_id
     JOIN provider_profiles pp ON pp.id = b.provider_id
     WHERE b.status = 'pending_payment'
     ORDER BY b.created_at DESC, b.id DESC`,
  );
  return rows.map((row) => ({
    booking_id: row.booking_id,
    code: row.code,
    customer_name: row.customer_name,
    provider_name: row.provider_name,
    price_total: Number(row.price_total),
    payment_due_at: row.payment_due_at,
    invoice_id: row.invoice_id ?? null,
  }));
}

/** Invoice pending terbaru untuk sebuah pesanan, atau null bila belum ada. */
async function findLatestPendingPayment(bookingId) {
  const [rows] = await db.getPool().query(
    `SELECT gateway_invoice_id
     FROM payments
     WHERE booking_id = ? AND status = 'pending'
     ORDER BY created_at DESC, id DESC
     LIMIT 1`,
    [bookingId],
  );
  return rows[0] ?? null;
}

/** Daftar pencairan terbaru lintas penyedia untuk pemantauan di panel simulasi dev. */
async function listRecentPayouts(limit = 20) {
  const [rows] = await db.getPool().query(
    `SELECT p.id, pp.display_name AS provider_name, p.amount, p.net_amount, p.status,
            p.gateway_transfer_id, p.failure_reason, p.flagged_at, p.requested_at
     FROM payouts p
     JOIN provider_profiles pp ON pp.id = p.provider_id
     ORDER BY p.requested_at DESC, p.created_at DESC, p.id DESC
     LIMIT ?`,
    [Number(limit)],
  );
  return rows.map((row) => ({
    id: row.id,
    provider_name: row.provider_name,
    amount: Number(row.amount),
    net_amount: Number(row.net_amount),
    status: row.status,
    gateway_transfer_id: row.gateway_transfer_id ?? null,
    failure_reason: row.failure_reason ?? null,
    flagged_at: row.flagged_at ?? null,
    requested_at: row.requested_at,
  }));
}

/** Pesanan selesai terbaru (untuk simulasi refund setelah dana dicairkan). */
async function listRecentCompleted(limit = 20) {
  const [rows] = await db.getPool().query(
    `SELECT b.id AS booking_id, b.code, pp.display_name AS provider_name, b.price_total,
            b.completed_at
     FROM bookings b
     JOIN provider_profiles pp ON pp.id = b.provider_id
     WHERE b.status = 'completed'
     ORDER BY b.completed_at DESC, b.id DESC
     LIMIT ?`,
    [Number(limit)],
  );
  return rows.map((row) => ({ ...row, price_total: Number(row.price_total) }));
}

/** Rekening bank penyedia yang sedang menunggu verifikasi OTP. */
async function listPendingBankAccounts() {
  const [rows] = await db.getPool().query(
    `SELECT ba.id, pp.display_name AS provider_name, ba.bank_code, ba.account_last4, ba.created_at
     FROM provider_bank_accounts ba
     JOIN provider_profiles pp ON pp.id = ba.provider_id
     WHERE ba.status = 'pending_otp'
     ORDER BY ba.created_at DESC, ba.id DESC`,
  );
  return rows;
}

/** Mencari ringkasan pencairan berdasarkan id untuk aksi paksa hasil transfer. */
async function findPayout(id) {
  const [rows] = await db.getPool().query(
    `SELECT id, gateway_transfer_id, status
     FROM payouts
     WHERE id = ?
     LIMIT 1`,
    [id],
  );
  return rows[0] ?? null;
}

/**
 * Menghapus semua data transaksi (pesanan, pembayaran, ledger, payout, rekening bank,
 * OTP, ulasan, chat, dan tabel mock) dalam satu transaksi tanpa menyentuh akun, profil,
 * layanan, jadwal, portofolio, maupun kategori. Mengembalikan jumlah booking yang dihapus.
 */
async function resetTransactions() {
  return inTransaction(async (connection) => {
    let deletedBookings = 0;
    for (const table of RESET_TABLES) {
      const [result] = await connection.query(`DELETE FROM ${table}`);
      if (table === 'bookings') {
        deletedBookings = Number(result.affectedRows ?? 0);
      }
    }
    await connection.query('UPDATE provider_profiles SET rating_avg = 0, rating_count = 0');
    await connection.query(
      'UPDATE mock_gateway_settings SET next_transfer_outcome = NULL WHERE id = 1',
    );
    await connection.query("DELETE FROM admin_actions WHERE target_type = 'booking'");
    return deletedBookings;
  });
}

module.exports = {
  listAccounts,
  listPendingPayments,
  findLatestPendingPayment,
  listRecentPayouts,
  listRecentCompleted,
  listPendingBankAccounts,
  findPayout,
  resetTransactions,
};
