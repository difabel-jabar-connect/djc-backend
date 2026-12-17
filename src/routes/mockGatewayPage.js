const express = require('express');
const env = require('../config/env');

const RUPIAH_FORMAT = new Intl.NumberFormat('id-ID', {
  style: 'currency',
  currency: 'IDR',
  maximumFractionDigits: 0,
});

const WIB_FORMAT = new Intl.DateTimeFormat('id-ID', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Asia/Jakarta',
});

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatRupiah(amount) {
  return RUPIAH_FORMAT.format(Number(amount) || 0);
}

function formatWib(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return String(value ?? '');
  return `${WIB_FORMAT.format(date)} WIB`;
}

function renderPage({ title, body }) {
  return `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)}</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 24px 16px;
      font-family: system-ui, -apple-system, sans-serif;
      background: #f5f7fa;
      color: #1f2937;
    }
    main {
      max-width: 480px;
      margin: 0 auto;
      background: #ffffff;
      border: 1px solid #e5e7eb;
      border-radius: 12px;
      padding: 24px;
    }
    h1 { margin: 0 0 12px; font-size: 1.35rem; }
    .notice {
      background: #fef3c7;
      color: #92400e;
      padding: 12px;
      border-radius: 8px;
      font-size: 0.9rem;
      margin: 0 0 16px;
    }
    dl { margin: 0 0 20px; }
    dt { font-size: 0.85rem; color: #6b7280; margin-top: 10px; }
    dd { margin: 2px 0 0; font-size: 1rem; font-weight: 600; word-break: break-word; }
    .amount { font-size: 1.5rem; }
    .actions { display: flex; flex-direction: column; gap: 10px; margin-top: 16px; }
    button {
      min-height: 44px;
      padding: 12px 16px;
      font-size: 1rem;
      font-weight: 600;
      border-radius: 8px;
      border: 1px solid transparent;
      cursor: pointer;
    }
    button[value="success"] { background: #15803d; color: #ffffff; }
    button[value="failed"] { background: #b91c1c; color: #ffffff; }
    button[value="expired"] { background: #4b5563; color: #ffffff; }
    label.checkbox {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 0.95rem;
      margin-top: 12px;
    }
    a.back {
      display: inline-block;
      margin-top: 16px;
      padding: 12px 16px;
      min-height: 44px;
      background: #1d4ed8;
      color: #ffffff;
      text-decoration: none;
      border-radius: 8px;
      font-weight: 600;
    }
  </style>
</head>
<body>
  <main>${body}</main>
</body>
</html>`;
}

/** Halaman bayar simulasi di luar /api/v1 (mock gateway; di production hanya bila ALLOW_MOCK_PAYMENT=true). */
function createMockGatewayPageRouter({ gateway, frontendUrl = env.app.frontendUrl }) {
  const router = express.Router();
  const formAction = frontendUrl ? `'self' ${frontendUrl}` : "'self'";
  const csp = `default-src 'none'; style-src 'unsafe-inline'; form-action ${formAction}; base-uri 'none'; frame-ancestors 'none'`;

  router.use((req, res, next) => {
    res.set('Content-Security-Policy', csp);
    next();
  });

  router.get('/pay/:invoiceId', async (req, res) => {
    const invoice = await gateway.findInvoice(req.params.invoiceId);
    if (!invoice) {
      return res
        .status(404)
        .type('html')
        .send(
          renderPage({
            title: 'Tagihan tidak ditemukan',
            body: '<h1>Tagihan tidak ditemukan</h1><p>Tagihan pembayaran yang diminta tidak tersedia.</p>',
          }),
        );
    }

    if (invoice.status !== 'open') {
      const returnHref = escapeHtml(invoice.return_url || '#');
      return res
        .status(200)
        .type('html')
        .send(
          renderPage({
            title: 'Tagihan ini sudah diproses',
            body: `<h1>Tagihan ini sudah diproses</h1>
              <p>Status tagihan saat ini: <strong>${escapeHtml(invoice.status)}</strong>.</p>
              <a class="back" href="${returnHref}">Kembali ke aplikasi</a>`,
          }),
        );
    }

    const actionUrl = escapeHtml(req.originalUrl);
    return res
      .status(200)
      .type('html')
      .send(
        renderPage({
          title: 'Halaman Bayar Simulasi',
          body: `<h1>Halaman Bayar Simulasi</h1>
            <p class="notice">Ini halaman pembayaran palsu untuk pengujian. Tidak ada uang sungguhan.</p>
            <dl>
              <dt>Nominal</dt>
              <dd class="amount">${escapeHtml(formatRupiah(invoice.amount))}</dd>
              <dt>Referensi pesanan</dt>
              <dd>${escapeHtml(invoice.reference)}</dd>
              <dt>Batas waktu pembayaran</dt>
              <dd>${escapeHtml(formatWib(invoice.expires_at))}</dd>
            </dl>
            <form method="post" action="${actionUrl}">
              <label class="checkbox">
                <input type="checkbox" name="duplicate" value="1">
                Kirim notifikasi dua kali
              </label>
              <div class="actions">
                <button type="submit" name="outcome" value="success">Bayar sukses</button>
                <button type="submit" name="outcome" value="failed">Gagal</button>
                <button type="submit" name="outcome" value="expired">Kedaluwarsa</button>
              </div>
            </form>`,
        }),
      );
  });

  router.post('/pay/:invoiceId', express.urlencoded({ extended: false }), async (req, res) => {
    try {
      const { invoice } = await gateway.payInvoice(req.params.invoiceId, {
        outcome: req.body?.outcome,
        duplicate: req.body?.duplicate === '1',
      });
      return res.redirect(303, invoice.return_url);
    } catch (error) {
      return res
        .status(409)
        .type('html')
        .send(
          renderPage({
            title: 'Pembayaran tidak dapat diproses',
            body: `<h1>Pembayaran tidak dapat diproses</h1><p>${escapeHtml(error.message)}</p>`,
          }),
        );
    }
  });

  return router;
}

module.exports = { createMockGatewayPageRouter };
