const crypto = require('node:crypto');
const db = require('../config/db');

const { randomUUID } = crypto;

// Kolom aman untuk dibaca; nomor rekening terenkripsi tidak pernah dikembalikan keluar.
const PUBLIC_COLUMNS = `id, provider_id, bank_code, account_last4, holder_name, status,
  usable_from, activated_at, created_at, updated_at`;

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

function hashEquals(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

/** Rekening bank aktif milik penyedia, atau null bila belum ada. */
async function findActive(providerId) {
  const [rows] = await db.getPool().query(
    `SELECT ${PUBLIC_COLUMNS}
     FROM provider_bank_accounts
     WHERE provider_id = ? AND status = 'active'
     ORDER BY activated_at DESC, created_at DESC, id DESC
     LIMIT 1`,
    [providerId],
  );
  return rows[0] ?? null;
}

/** Rekening bank yang sedang menunggu verifikasi OTP milik penyedia, atau null. */
async function findPending(providerId) {
  const [rows] = await db.getPool().query(
    `SELECT ${PUBLIC_COLUMNS}
     FROM provider_bank_accounts
     WHERE provider_id = ? AND status = 'pending_otp'
     ORDER BY created_at DESC, id DESC
     LIMIT 1`,
    [providerId],
  );
  return rows[0] ?? null;
}

/**
 * Menyimpan rekening baru berstatus `pending_otp` beserta OTP-nya dalam satu transaksi.
 * Rekening `pending_otp` lama milik penyedia yang sama dibatalkan otomatis.
 */
async function createPending({
  id = randomUUID(),
  providerId,
  bankCode,
  accountNumberEncrypted,
  accountLast4,
  holderName,
  otpHash,
  otpExpiresAt,
}) {
  return inTransaction(async (connection) => {
    await connection.query('SELECT id FROM provider_profiles WHERE id = ? FOR UPDATE', [
      providerId,
    ]);

    await connection.query(
      `UPDATE provider_bank_accounts
       SET status = 'cancelled'
       WHERE provider_id = ? AND status = 'pending_otp'`,
      [providerId],
    );

    await connection.query(
      `INSERT INTO provider_bank_accounts
         (id, provider_id, bank_code, account_number_encrypted, account_last4, holder_name, status)
       VALUES (?, ?, ?, ?, ?, ?, 'pending_otp')`,
      [id, providerId, bankCode, accountNumberEncrypted, accountLast4, holderName],
    );

    await connection.query(
      `INSERT INTO bank_account_otps
         (id, bank_account_id, code_hash, expires_at, attempts)
       VALUES (?, ?, ?, ?, 0)`,
      [randomUUID(), id, otpHash, otpExpiresAt],
    );

    const [rows] = await connection.query(
      `SELECT ${PUBLIC_COLUMNS} FROM provider_bank_accounts WHERE id = ? LIMIT 1`,
      [id],
    );
    return rows[0] ?? null;
  });
}

/**
 * Memverifikasi kode OTP untuk rekening `pending_otp` milik penyedia.
 * Percobaan gagal tetap di-commit agar batas percobaan (`maxAttempts`) terjaga.
 */
async function verifyOtp({ providerId, codeHashFor, now, cooldownHours, maxAttempts = 5 }) {
  return inTransaction(async (connection) => {
    await connection.query('SELECT id FROM provider_profiles WHERE id = ? FOR UPDATE', [
      providerId,
    ]);

    const [accountRows] = await connection.query(
      `SELECT ${PUBLIC_COLUMNS}
       FROM provider_bank_accounts
       WHERE provider_id = ? AND status = 'pending_otp'
       ORDER BY created_at DESC, id DESC
       LIMIT 1
       FOR UPDATE`,
      [providerId],
    );
    const account = accountRows[0] ?? null;
    if (!account) {
      return { result: 'NO_PENDING' };
    }

    const [otpRows] = await connection.query(
      `SELECT id, bank_account_id, code_hash, expires_at, attempts, consumed_at
       FROM bank_account_otps
       WHERE bank_account_id = ? AND consumed_at IS NULL
       ORDER BY created_at DESC, id DESC
       LIMIT 1
       FOR UPDATE`,
      [account.id],
    );
    const otp = otpRows[0] ?? null;
    const nowDate = now instanceof Date ? now : new Date(now);
    if (!otp || new Date(otp.expires_at).getTime() <= nowDate.getTime()) {
      return { result: 'EXPIRED' };
    }

    const currentAttempts = Number(otp.attempts);
    if (currentAttempts >= maxAttempts) {
      return { result: 'TOO_MANY_ATTEMPTS' };
    }

    const expectedHash = codeHashFor(account.id);
    if (!hashEquals(expectedHash, otp.code_hash)) {
      const nextAttempts = currentAttempts + 1;
      await connection.query('UPDATE bank_account_otps SET attempts = ? WHERE id = ?', [
        nextAttempts,
        otp.id,
      ]);
      return { result: 'INVALID', remaining: Math.max(0, maxAttempts - nextAttempts) };
    }

    const usableFrom = new Date(nowDate.getTime() + Number(cooldownHours) * 3600 * 1000);
    await connection.query('UPDATE bank_account_otps SET consumed_at = ? WHERE id = ?', [
      nowDate,
      otp.id,
    ]);
    await connection.query(
      `UPDATE provider_bank_accounts
       SET status = 'replaced'
       WHERE provider_id = ? AND status = 'active'`,
      [providerId],
    );
    await connection.query(
      `UPDATE provider_bank_accounts
       SET status = 'active', activated_at = ?, usable_from = ?
       WHERE id = ?`,
      [nowDate, usableFrom, account.id],
    );

    const [updatedRows] = await connection.query(
      `SELECT ${PUBLIC_COLUMNS} FROM provider_bank_accounts WHERE id = ? LIMIT 1`,
      [account.id],
    );
    return { result: 'OK', account: updatedRows[0] ?? null };
  });
}

module.exports = { findActive, findPending, createPending, verifyOtp };
