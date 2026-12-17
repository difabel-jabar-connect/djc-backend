/**
 * Aturan kapan mock payment gateway boleh dipakai (docs/payment-flow.md §5).
 * Di production mock hanya boleh untuk demo, lewat ALLOW_MOCK_PAYMENT=true yang disetel eksplisit.
 */

/** Pesan error konfigurasi pembayaran yang membuat server tidak boleh start, atau null jika aman. */
function paymentConfigError({ isProduction, payments }) {
  if (!isProduction || !payments.mockEnabled) return null;
  if (!payments.allowMockInProduction) {
    return 'PAYMENT_GATEWAY=mock tidak boleh dipakai di production. Untuk demo, set ALLOW_MOCK_PAYMENT=true.';
  }
  if (!payments.mockSecret) {
    return 'MOCK_GATEWAY_SECRET wajib diisi saat ALLOW_MOCK_PAYMENT=true di production.';
  }
  if (/^http:\/\/localhost(:\d+)?$/.test(payments.apiPublicUrl)) {
    return 'API_PUBLIC_URL wajib diisi dengan URL publik API saat ALLOW_MOCK_PAYMENT=true di production.';
  }
  return null;
}

/** Halaman bayar palsu (/mock-gateway) dipasang di development, atau di production mode demo. */
function isMockPageEnabled({ isProduction, payments }) {
  return payments.mockEnabled && (!isProduction || payments.allowMockInProduction);
}

module.exports = { paymentConfigError, isMockPageEnabled };
