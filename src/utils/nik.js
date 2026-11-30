const crypto = require('node:crypto');
const env = require('../config/env');

const CIPHER_PREFIX = 'v1';
const IV_BYTES = 12;
const TAG_BYTES = 16;

let devSecret;

function getMasterSecret() {
  const configured = env.security.nikSecret || env.auth.jwtSecret;
  if (configured) return configured;
  if (env.isProduction) {
    throw new Error('NIK_SECRET atau JWT_SECRET wajib diisi di production.');
  }
  if (!devSecret) {
    devSecret = crypto.randomBytes(48).toString('hex');
  }
  return devSecret;
}

function deriveKey(purpose) {
  return crypto.createHmac('sha256', getMasterSecret()).update(purpose).digest();
}

/**
 * Menghasilkan HMAC-SHA256 deterministik (64 hex) untuk cek duplikasi NIK di DB
 * tanpa menyimpan nilai mentah dan tahan terhadap brute-force tabel rainbow.
 */
function hashNik(nik) {
  const key = deriveKey('djc:nik:hmac-sha256:v1');
  return crypto.createHmac('sha256', key).update(String(nik)).digest('hex');
}

/**
 * Mengenkripsi NIK dengan AES-256-GCM sehingga hanya backend yang bisa mendekripsinya
 * untuk ditinjau admin saat proses verifikasi mitra.
 */
function encryptNik(nik) {
  const key = deriveKey('djc:nik:aes-256-gcm:v1');
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(String(nik), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [
    CIPHER_PREFIX,
    iv.toString('base64url'),
    tag.toString('base64url'),
    encrypted.toString('base64url'),
  ].join(':');
}

/** Mendekripsi payload hasil `encryptNik()`. Melempar error jika format rusak atau tag tidak valid. */
function decryptNik(payload) {
  if (typeof payload !== 'string') throw new Error('Payload NIK tidak valid.');
  const parts = payload.split(':');
  if (parts.length !== 4 || parts[0] !== CIPHER_PREFIX) {
    throw new Error('Format enkripsi NIK tidak dikenali.');
  }
  const iv = Buffer.from(parts[1], 'base64url');
  const tag = Buffer.from(parts[2], 'base64url');
  const ciphertext = Buffer.from(parts[3], 'base64url');
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES || ciphertext.length === 0) {
    throw new Error('Payload enkripsi NIK rusak.');
  }
  const key = deriveKey('djc:nik:aes-256-gcm:v1');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

/** Menyamarkan NIK untuk konfirmasi ke pemilik akun (contoh: 3275••••••••0001). */
function maskNik(nik) {
  const value = String(nik);
  if (value.length <= 8) return '••••••••';
  return `${value.slice(0, 4)}${'•'.repeat(value.length - 8)}${value.slice(-4)}`;
}

module.exports = { hashNik, encryptNik, decryptNik, maskNik };
