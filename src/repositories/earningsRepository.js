const db = require('../config/db');

/**
 * Menghitung ringkasan pendapatan penyedia jasa (docs/payment-flow.md §6):
 * - held: earning + commission yang masih dalam masa tahan (available_at > now)
 * - next_release_at: kapan dana tertahan paling awal lepas ke Siap dicairkan (null bila tidak ada)
 * - available: semua entri ledger yang sudah jatuh tempo (available_at <= now), boleh negatif
 * - processing: nominal payout berstatus requested/processing
 * - paid_out: nominal payout berstatus succeeded
 */
async function summary(providerId, now) {
  const pool = db.getPool();
  const [[ledgerRow]] = await pool.query(
    `SELECT
       COALESCE(SUM(CASE WHEN type IN ('earning', 'commission') AND available_at > ? THEN amount ELSE 0 END), 0) AS held,
       COALESCE(SUM(CASE WHEN available_at <= ? THEN amount ELSE 0 END), 0) AS available,
       MIN(CASE WHEN type = 'earning' AND available_at > ? THEN available_at END) AS next_release_at
     FROM ledger_entries
     WHERE provider_id = ?`,
    [now, now, now, providerId],
  );
  const [[payoutRow]] = await pool.query(
    `SELECT
       COALESCE(SUM(CASE WHEN status IN ('requested', 'processing') THEN amount ELSE 0 END), 0) AS processing,
       COALESCE(SUM(CASE WHEN status = 'succeeded' THEN amount ELSE 0 END), 0) AS paid_out
     FROM payouts
     WHERE provider_id = ?`,
    [providerId],
  );

  return {
    held: Number(ledgerRow?.held ?? 0),
    available: Number(ledgerRow?.available ?? 0),
    next_release_at: ledgerRow?.next_release_at ? new Date(ledgerRow.next_release_at) : null,
    processing: Number(payoutRow?.processing ?? 0),
    paid_out: Number(payoutRow?.paid_out ?? 0),
  };
}

/** Daftar transaksi ledger milik penyedia dengan filter tipe/status dan paginasi. */
async function listTransactions(providerId, { now, type, status, page = 1, limit = 20 }) {
  const pool = db.getPool();
  const conditions = ['le.provider_id = ?'];
  const params = [providerId];

  if (type) {
    conditions.push('le.type = ?');
    params.push(type);
  }
  if (status === 'held') {
    conditions.push('le.available_at > ?');
    params.push(now);
  } else if (status === 'available') {
    conditions.push('le.available_at <= ?');
    params.push(now);
  }

  const whereSql = conditions.join(' AND ');
  const offset = (page - 1) * limit;

  const [[countRow]] = await pool.query(
    `SELECT COUNT(*) AS total FROM ledger_entries le WHERE ${whereSql}`,
    params,
  );

  const [rows] = await pool.query(
    `SELECT le.id, le.type, le.amount, le.available_at, le.note, le.created_at,
            le.booking_id, b.code AS booking_code, s.title AS service_title, le.payout_id
     FROM ledger_entries le
     LEFT JOIN bookings b ON b.id = le.booking_id
     LEFT JOIN services s ON s.id = b.service_id
     WHERE ${whereSql}
     ORDER BY le.created_at DESC, le.id DESC
     LIMIT ? OFFSET ?`,
    [...params, limit, offset],
  );

  const nowMs = (now instanceof Date ? now : new Date(now)).getTime();
  const items = rows.map((row) => ({
    id: row.id,
    type: row.type,
    amount: Number(row.amount),
    available_at: row.available_at,
    status: new Date(row.available_at).getTime() > nowMs ? 'held' : 'available',
    note: row.note ?? null,
    created_at: row.created_at,
    booking_id: row.booking_id ?? null,
    booking_code: row.booking_code ?? null,
    service_title: row.service_title ?? null,
    payout_id: row.payout_id ?? null,
  }));

  return { items, total: Number(countRow?.total ?? 0) };
}

/** Rincian pendapatan satu pesanan milik penyedia dari ledger dan tabel bookings. */
async function bookingEarning(providerId, bookingId, now) {
  const [rows] = await db.getPool().query(
    `SELECT le.type, le.amount, le.available_at,
            b.id AS booking_id, b.code AS booking_code,
            b.price_total, b.commission_amount,
            s.title AS service_title
     FROM ledger_entries le
     JOIN bookings b ON b.id = le.booking_id AND b.provider_id = le.provider_id
     LEFT JOIN services s ON s.id = b.service_id
     WHERE le.provider_id = ? AND le.booking_id = ?`,
    [providerId, bookingId],
  );

  if (rows.length === 0) return null;

  const first = rows[0];
  const earningRow = rows.find((row) => row.type === 'earning');
  const commissionRow = rows.find((row) => row.type === 'commission');
  const clawbackRow = rows.find((row) => row.type === 'refund_clawback');

  const priceTotal = earningRow ? Number(earningRow.amount) : Number(first.price_total);
  const commission = commissionRow
    ? Math.abs(Number(commissionRow.amount))
    : Number(first.commission_amount);
  const availableAt = earningRow ? earningRow.available_at : first.available_at;
  const nowMs = (now instanceof Date ? now : new Date(now)).getTime();

  return {
    booking_id: first.booking_id,
    booking_code: first.booking_code,
    service_title: first.service_title ?? null,
    price_total: priceTotal,
    commission,
    net: priceTotal - commission,
    available_at: availableAt,
    status: new Date(availableAt).getTime() > nowMs ? 'held' : 'available',
    clawback: clawbackRow ? Math.abs(Number(clawbackRow.amount)) : 0,
  };
}

module.exports = { summary, listTransactions, bookingEarning };
