const crypto = require('node:crypto');

const HEX_SHA256_RE = /^[0-9a-f]{64}$/i;

/** Membuat tanda tangan hex HMAC-SHA256 dari body mentah. */
function sign(secret, body) {
  return crypto.createHmac('sha256', secret).update(body).digest('hex');
}

/** Memverifikasi tanda tangan hex HMAC-SHA256 secara tahan timing attack. */
function verify(secret, body, signature) {
  if (!secret || typeof secret !== 'string') return false;
  if (typeof signature !== 'string' || !HEX_SHA256_RE.test(signature)) return false;
  if (typeof body !== 'string' && !Buffer.isBuffer(body)) return false;

  const expected = Buffer.from(sign(secret, body), 'hex');
  const actual = Buffer.from(signature, 'hex');
  return crypto.timingSafeEqual(expected, actual);
}

module.exports = { sign, verify };
