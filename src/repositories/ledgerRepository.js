const { randomUUID } = require('node:crypto');

/**
 * Mencatat 2 baris pendapatan (earning dan commission) saat pesanan selesai dalam transaksi
 * yang sama. Ledger bersifat append-only (tidak ada UPDATE/DELETE).
 */
async function insertCompletion(
  connection,
  { providerId, bookingId, priceTotal, commissionAmount, availableAt, createdAt },
) {
  const sql = `INSERT INTO ledger_entries
    (id, provider_id, booking_id, type, amount, available_at, dedupe_key, note, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP(6)))`;

  await connection.query(sql, [
    randomUUID(),
    providerId,
    bookingId,
    'earning',
    Number(priceTotal),
    availableAt,
    `${bookingId}:earning`,
    'Pendapatan pesanan',
    createdAt ?? null,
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
    createdAt ?? null,
  ]);
}

/**
 * Mencatat potongan pendapatan (`refund_clawback`) saat admin me-refund pesanan yang sudah
 * selesai. Ledger bersifat append-only (tidak ada UPDATE/DELETE).
 */
async function insertClawback(
  connection,
  { providerId, bookingId, amount, availableAt, createdAt },
) {
  await connection.query(
    `INSERT INTO ledger_entries
      (id, provider_id, booking_id, type, amount, available_at, dedupe_key, note, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP(6)))`,
    [
      randomUUID(),
      providerId,
      bookingId,
      'refund_clawback',
      -Math.abs(Number(amount)),
      availableAt,
      `${bookingId}:clawback`,
      'Potongan refund sengketa',
      createdAt ?? null,
    ],
  );
}

module.exports = { insertCompletion, insertClawback };
