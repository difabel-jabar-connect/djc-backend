const { randomUUID } = require('node:crypto');

/**
 * Mencatat 2 baris pendapatan (earning dan commission) saat pesanan selesai dalam transaksi
 * yang sama. Ledger bersifat append-only (tidak ada UPDATE/DELETE).
 */
async function insertCompletion(
  connection,
  { providerId, bookingId, priceTotal, commissionAmount, availableAt },
) {
  const sql = `INSERT INTO ledger_entries
    (id, provider_id, booking_id, type, amount, available_at, dedupe_key, note)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`;

  await connection.query(sql, [
    randomUUID(),
    providerId,
    bookingId,
    'earning',
    Number(priceTotal),
    availableAt,
    `${bookingId}:earning`,
    'Pendapatan pesanan',
  ]);

  await connection.query(sql, [
    randomUUID(),
    providerId,
    bookingId,
    'commission',
    -Number(commissionAmount),
    availableAt,
    `${bookingId}:commission`,
    'Komisi platform',
  ]);
}

module.exports = { insertCompletion };
