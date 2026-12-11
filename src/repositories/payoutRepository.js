const { randomUUID } = require('node:crypto');
const db = require('../config/db');
const { payoutRejection } = require('../services/payoutRules');

const PAYOUT_COLUMNS = `p.id, p.provider_id, p.idempotency_key, p.source, p.amount, p.fee,
  p.net_amount, p.bank_account_id, p.status, p.gateway_transfer_id, p.failure_reason,
  p.flagged_at, p.requested_at, p.completed_at, p.created_at, p.updated_at,
  ba.bank_code, ba.account_last4`;

const PAYOUT_FROM = `FROM payouts p
  JOIN provider_bank_accounts ba ON ba.id = p.bank_account_id`;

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

function normalizePayout(row) {
  if (!row) return null;
  return {
    ...row,
    amount: Number(row.amount),
    fee: Number(row.fee),
    net_amount: Number(row.net_amount),
  };
}

async function selectByIdempotencyKey(executor, providerId, idempotencyKey) {
  const [rows] = await executor.query(
    `SELECT ${PAYOUT_COLUMNS}
     ${PAYOUT_FROM}
     WHERE p.provider_id = ? AND p.idempotency_key = ?
     LIMIT 1`,
    [providerId, idempotencyKey],
  );
  return normalizePayout(rows[0] ?? null);
}

async function selectById(executor, payoutId) {
  const [rows] = await executor.query(
    `SELECT ${PAYOUT_COLUMNS}
     ${PAYOUT_FROM}
     WHERE p.id = ?
     LIMIT 1`,
    [payoutId],
  );
  return normalizePayout(rows[0] ?? null);
}

/**
 * Membuat pencairan baru berstatus `requested` beserta entri ledger `payout` secara atomik
 * (docs/payment-flow.md §7 langkah 1–4). Idempoten berdasarkan `(provider_id, idempotency_key)`.
 */
async function createRequested({
  providerId,
  idempotencyKey,
  amount,
  source = 'manual',
  now,
  config,
}) {
  try {
    return await inTransaction(async (connection) => {
      // Kunci penyedia WAJIB jadi pembacaan pertama di transaksi. Di REPEATABLE READ, snapshot
      // dibuat oleh SELECT biasa pertama; bila itu terjadi sebelum kunci, permintaan kedua yang
      // menunggu tidak melihat pencairan pertama dan saldo bisa dicairkan dua kali.
      await connection.query('SELECT id FROM provider_profiles WHERE id = ? FOR UPDATE', [
        providerId,
      ]);

      const existing = await selectByIdempotencyKey(connection, providerId, idempotencyKey);
      if (existing) {
        return { payout: existing, created: false };
      }

      // Pembacaan mengunci (FOR UPDATE) selalu membaca versi terbaru yang sudah di-commit.
      const [[availRow]] = await connection.query(
        `SELECT COALESCE(SUM(amount), 0) AS available
         FROM ledger_entries
         WHERE provider_id = ? AND available_at <= ?
         FOR UPDATE`,
        [providerId, now],
      );
      const available = Number(availRow?.available ?? 0);

      const [accountRows] = await connection.query(
        `SELECT id, provider_id, bank_code, account_last4, holder_name, status, usable_from, activated_at
         FROM provider_bank_accounts
         WHERE provider_id = ? AND status = 'active'
         ORDER BY activated_at DESC, created_at DESC, id DESC
         LIMIT 1`,
        [providerId],
      );
      const account = accountRows[0] ?? null;

      const rejection = payoutRejection({ available, account, amount, now, config });
      if (rejection) {
        return { rejection };
      }

      const payoutAmount = amount === undefined || amount === null ? available : Number(amount);
      const fee = Number(config.payoutFee);
      const netAmount = payoutAmount - fee;
      const payoutId = randomUUID();

      await connection.query(
        `INSERT INTO payouts
           (id, provider_id, idempotency_key, source, amount, fee, net_amount,
            bank_account_id, status, requested_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'requested', ?)`,
        [
          payoutId,
          providerId,
          idempotencyKey,
          source,
          payoutAmount,
          fee,
          netAmount,
          account.id,
          now,
        ],
      );

      await connection.query(
        `INSERT INTO ledger_entries
           (id, provider_id, payout_id, type, amount, available_at, dedupe_key, note, created_at)
         VALUES (?, ?, ?, 'payout', ?, ?, ?, ?, ?)`,
        [
          randomUUID(),
          providerId,
          payoutId,
          -payoutAmount,
          now,
          `${payoutId}:payout`,
          'Pencairan dana',
          now,
        ],
      );

      const payout = await selectById(connection, payoutId);
      return { payout, created: true, account };
    });
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') {
      const existing = await selectByIdempotencyKey(db.getPool(), providerId, idempotencyKey);
      if (existing) {
        return { payout: existing, created: false };
      }
    }
    throw error;
  }
}

/** Memindahkan status pencairan dari `requested` ke `processing` setelah gateway membuat transfer. */
async function markProcessing(payoutId, transferId) {
  const pool = db.getPool();
  await pool.query(
    `UPDATE payouts
     SET status = 'processing', gateway_transfer_id = ?
     WHERE id = ? AND status = 'requested'`,
    [transferId, payoutId],
  );
  return selectById(pool, payoutId);
}

/** Membaca satu pencairan milik penyedia. */
async function findById(providerId, payoutId) {
  const [rows] = await db.getPool().query(
    `SELECT ${PAYOUT_COLUMNS}
     ${PAYOUT_FROM}
     WHERE p.id = ? AND p.provider_id = ?
     LIMIT 1`,
    [payoutId, providerId],
  );
  return normalizePayout(rows[0] ?? null);
}

/** Daftar pencairan milik penyedia dengan paginasi, urut terbaru. */
async function list(providerId, { page = 1, limit = 20 }) {
  const pool = db.getPool();
  const offset = (page - 1) * limit;

  const [[countRow]] = await pool.query(
    'SELECT COUNT(*) AS total FROM payouts WHERE provider_id = ?',
    [providerId],
  );
  const [rows] = await pool.query(
    `SELECT ${PAYOUT_COLUMNS}
     ${PAYOUT_FROM}
     WHERE p.provider_id = ?
     ORDER BY p.requested_at DESC, p.created_at DESC, p.id DESC
     LIMIT ? OFFSET ?`,
    [providerId, limit, offset],
  );

  return {
    items: rows.map(normalizePayout),
    total: Number(countRow?.total ?? 0),
  };
}

/** Pencairan gagal terbaru milik penyedia sejak tanggal `since`, atau null. */
async function findLatestFailed(providerId, since) {
  const [rows] = await db.getPool().query(
    `SELECT id, amount, failure_reason, completed_at
     FROM payouts
     WHERE provider_id = ? AND status = 'failed' AND completed_at >= ?
     ORDER BY completed_at DESC, id DESC
     LIMIT 1`,
    [providerId, since],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    id: row.id,
    amount: Number(row.amount),
    failure_reason: row.failure_reason ?? null,
    completed_at: row.completed_at,
  };
}

/** Memproses notifikasi webhook transfer.* secara idempoten dalam satu transaksi. */
async function processTransferEvent({ event, now }) {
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
      const [payoutRows] = await connection.query(
        `SELECT id, provider_id, amount, net_amount, status
         FROM payouts
         WHERE gateway_transfer_id = ?
         FOR UPDATE`,
        [event.transfer_id ?? ''],
      );
      const payout = payoutRows[0] ?? null;

      if (!payout) {
        result = 'unknown_transfer';
      } else if (Number(event.amount) !== Number(payout.net_amount)) {
        result = 'amount_mismatch';
      } else if (
        event.type === 'transfer.succeeded' &&
        (payout.status === 'requested' || payout.status === 'processing')
      ) {
        await connection.query(
          `UPDATE payouts SET status = 'succeeded', completed_at = ? WHERE id = ?`,
          [now, payout.id],
        );
        result = 'payout_succeeded';
      } else if (
        event.type === 'transfer.failed' &&
        (payout.status === 'requested' || payout.status === 'processing')
      ) {
        const reason = event.failure_reason ?? 'Transfer gagal.';
        await connection.query(
          `UPDATE payouts SET status = 'failed', failure_reason = ?, completed_at = ? WHERE id = ?`,
          [reason, now, payout.id],
        );
        await connection.query(
          `INSERT INTO ledger_entries
             (id, provider_id, payout_id, type, amount, available_at, dedupe_key, note, created_at)
           VALUES (?, ?, ?, 'payout_reversal', ?, ?, ?, ?, ?)`,
          [
            randomUUID(),
            payout.provider_id,
            payout.id,
            Number(payout.amount),
            now,
            `${payout.id}:reversal`,
            'Pencairan gagal, dana dikembalikan',
            now,
          ],
        );
        result = 'payout_failed';
      }

      await connection.query('UPDATE gateway_events SET result = ? WHERE event_id = ?', [
        result,
        event.event_id,
      ]);

      return { duplicate: false, result };
    });
  } catch (error) {
    if (error.isDuplicateEvent) return { duplicate: true };
    throw error;
  }
}

/**
 * Daftar id penyedia yang layak dicairkan terjadwal: punya rekening aktif dengan masa tunggu
 * sudah lewat (`usable_from <= now`) dan saldo siap dicairkan >= `minimum` (saldo minus otomatis
 * tidak masuk).
 */
async function listScheduledCandidates(now, minimum) {
  const [rows] = await db.getPool().query(
    `SELECT le.provider_id
     FROM ledger_entries le
     WHERE le.available_at <= ?
       AND EXISTS (
         SELECT 1
         FROM provider_bank_accounts ba
         WHERE ba.provider_id = le.provider_id
           AND ba.status = 'active'
           AND ba.usable_from <= ?
       )
     GROUP BY le.provider_id
     HAVING SUM(le.amount) >= ?
     ORDER BY le.provider_id`,
    [now, now, Number(minimum)],
  );
  return rows.map((row) => row.provider_id);
}

/** Menandai pencairan `requested`/`processing` yang terlalu lama belum selesai (`flagged_at`). */
async function flagStuck({ now, olderThan }) {
  const [result] = await db.getPool().query(
    `UPDATE payouts
     SET flagged_at = ?
     WHERE status IN ('requested', 'processing')
       AND requested_at <= ?
       AND flagged_at IS NULL`,
    [now, olderThan],
  );
  return result.affectedRows;
}

module.exports = {
  createRequested,
  markProcessing,
  findById,
  list,
  findLatestFailed,
  processTransferEvent,
  listScheduledCandidates,
  flagStuck,
};
