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

/**
 * Mencatat potongan pendapatan (`refund_clawback`) saat admin me-refund pesanan yang sudah
 * selesai. Ledger bersifat append-only (tidak ada UPDATE/DELETE).
 */
async function insertClawback(connection, { providerId, bookingId, amount, availableAt }) {
  await connection.query(
    `INSERT INTO ledger_entries
      (id, provider_id, booking_id, type, amount, available_at, dedupe_key, note)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      randomUUID(),
      providerId,
      bookingId,
      'refund_clawback',
      -Math.abs(Number(amount)),
      availableAt,
      `${bookingId}:clawback`,
      'Potongan refund sengketa',
    ],
  );
}

module.exports = { insertCompletion, insertClawback };
