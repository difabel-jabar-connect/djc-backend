const crypto = require('node:crypto');
const env = require('../config/env');
const { ApiError } = require('../utils/response');
const { hmacFor, encryptFor } = require('../utils/nik');
const { BANKS, maskAccount } = require('./payoutRules');

const OTP_PURPOSE = 'djc:bank-otp:v1';
const ACCOUNT_CIPHER_PURPOSE = 'djc:bank-account:aes-256-gcm:v1';
const OTP_TTL_MS = 10 * 60 * 1000;

function defaultRandomCode() {
  return String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
}

function codeHash(accountId, code) {
  return hmacFor(OTP_PURPOSE, `${accountId}:${code}`);
}

/** "deni.setiawan@gmail.com" → "de***@gmail.com" (cukup untuk dikenali pemiliknya). */
function maskEmail(email) {
  const [local, domain] = String(email ?? '').split('@');
  if (!local || !domain) return null;
  return `${local.slice(0, Math.min(2, local.length))}***@${domain}`;
}

function formatAccount(row, currentNow) {
  if (!row) return null;
  const usableFrom = row.usable_from ?? null;
  const usableNow = Boolean(
    row.status === 'active' && usableFrom && new Date(usableFrom).getTime() <= currentNow.getTime(),
  );
  return {
    id: row.id,
    bank_code: row.bank_code,
    bank_name: BANKS[row.bank_code] ?? row.bank_code,
    masked: maskAccount(row.account_last4),
    holder_name: row.holder_name,
    usable_from: usableFrom,
    usable_now: usableNow,
    status: row.status,
  };
}

/**
 * Layanan pengelolaan rekening bank penyedia dengan verifikasi OTP email
 * dan masa tunggu (cooldown) sebelum rekening aktif bisa dipakai mencairkan dana.
 */
function createBankAccountService({
  bankAccounts,
  users,
  mailer,
  now = () => new Date(),
  config = env,
  randomCode = defaultRandomCode,
}) {
  const lastOtps = config.devSimulation ? new Map() : null;

  async function getAccounts(providerId) {
    const currentNow = now();
    const [active, pending] = await Promise.all([
      bankAccounts.findActive(providerId),
      bankAccounts.findPending(providerId),
    ]);
    return {
      active: formatAccount(active, currentNow),
      pending: formatAccount(pending, currentNow),
    };
  }

  async function requestChange({ providerId, userId, bankCode, accountNumber, holderName }) {
    const user = await users.findById(userId);
    if (!user) {
      throw new ApiError(401, 'UNAUTHENTICATED', 'Silakan masuk terlebih dahulu.');
    }

    const currentNow = now();
    const accountId = crypto.randomUUID();
    const code = String(randomCode()).padStart(6, '0');
    const otpExpiresAt = new Date(currentNow.getTime() + OTP_TTL_MS);
    const digits = String(accountNumber).trim();
    const accountLast4 = digits.slice(-4);
    const accountNumberEncrypted = encryptFor(ACCOUNT_CIPHER_PURPOSE, digits);
    const otpHash = codeHash(accountId, code);

    const created = await bankAccounts.createPending({
      id: accountId,
      providerId,
      bankCode,
      accountNumberEncrypted,
      accountLast4,
      holderName,
      otpHash,
      otpExpiresAt,
    });

    if (lastOtps) {
      lastOtps.set(created.id, { code, expires_at: otpExpiresAt });
    }

    await mailer.sendBankOtp({
      to: user.email,
      name: user.full_name,
      code,
      bankName: BANKS[bankCode] ?? bankCode,
      masked: maskAccount(accountLast4),
    });

    return {
      pending: formatAccount(created, currentNow),
      otp_expires_at: otpExpiresAt,
      // Penyedia perlu tahu ke mana OTP dikirim, agar salah email bisa segera dilaporkan.
      otp_sent_to: maskEmail(user.email),
    };
  }

  async function verify({ providerId, code }) {
    const currentNow = now();
    const cooldownHours = config.payments?.bankCooldownHours ?? env.payments.bankCooldownHours;
    const outcome = await bankAccounts.verifyOtp({
      providerId,
      codeHashFor: (accountId) => codeHash(accountId, code),
      now: currentNow,
      cooldownHours,
    });

    if (outcome.result === 'NO_PENDING') {
      throw new ApiError(404, 'NOT_FOUND', 'Tidak ada rekening yang menunggu verifikasi.');
    }
    if (outcome.result === 'EXPIRED') {
      throw new ApiError(410, 'OTP_EXPIRED', 'Kode OTP sudah kedaluwarsa. Minta kode baru.');
    }
    if (outcome.result === 'TOO_MANY_ATTEMPTS') {
      throw new ApiError(429, 'OTP_LOCKED', 'Terlalu banyak percobaan. Minta kode baru.');
    }
    if (outcome.result === 'INVALID') {
      throw new ApiError(
        400,
        'OTP_INVALID',
        `Kode OTP salah. Sisa ${outcome.remaining} percobaan.`,
      );
    }

    if (lastOtps && outcome.account?.id) {
      lastOtps.delete(outcome.account.id);
    }
    return getAccounts(providerId);
  }

  function getDevOtp(accountId) {
    return lastOtps ? (lastOtps.get(accountId) ?? null) : null;
  }

  return { codeHash, getAccounts, requestChange, verify, getDevOtp };
}

module.exports = {
  maskEmail,
  createBankAccountService,
};
