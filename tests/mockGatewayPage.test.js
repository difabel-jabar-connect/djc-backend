process.env.NODE_ENV = 'test';

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const createApp = require('../src/app');

function makeInvoice(overrides = {}) {
  return {
    id: 'inv_1234567890abcdef1234567890abcdef',
    reference: 'DJC-7K2M9QXA',
    amount: 150000,
    status: 'open',
    expires_at: '2026-12-10T04:30:00.000Z',
    return_url: 'http://localhost:5173/bookings/DJC-7K2M9QXA/pembayaran',
    ...overrides,
  };
}

describe('halaman bayar palsu (/mock-gateway/pay/:invoiceId)', () => {
  test('GET tagihan open mengembalikan 200 dengan nominal Rupiah, tiga tombol, dan CSP', async () => {
    const invoice = makeInvoice();
    const app = createApp({
      pingDb: async () => ({}),
      gateway: {
        findInvoice: async (id) => (id === invoice.id ? invoice : null),
        payInvoice: async () => ({ invoice }),
      },
    });

    const res = await request(app).get(`/mock-gateway/pay/${invoice.id}`);

    assert.equal(res.status, 200);
    assert.match(res.text, /Rp\s?150\.000/);
    assert.match(res.text, /Bayar sukses/);
    assert.match(res.text, /Gagal/);
    assert.match(res.text, /Kedaluwarsa/);
    assert.match(res.headers['content-security-policy'], /form-action 'self'/);
  });

  test('GET tagihan tidak ada mengembalikan 404', async () => {
    const app = createApp({
      pingDb: async () => ({}),
      gateway: {
        findInvoice: async () => null,
        payInvoice: async () => {
          throw new Error('Tagihan tidak ditemukan.');
        },
      },
    });

    const res = await request(app).get('/mock-gateway/pay/inv_tidak_ada');

    assert.equal(res.status, 404);
    assert.match(res.text, /Tagihan tidak ditemukan/);
  });

  test('POST outcome=success&duplicate=1 mengembalikan 303 ke return_url dan memanggil payInvoice', async () => {
    const invoice = makeInvoice();
    let capturedCall = null;
    const app = createApp({
      pingDb: async () => ({}),
      gateway: {
        findInvoice: async () => invoice,
        payInvoice: async (id, options) => {
          capturedCall = { id, options };
          return { invoice: { ...invoice, status: 'paid' } };
        },
      },
    });

    const res = await request(app)
      .post(`/mock-gateway/pay/${invoice.id}`)
      .type('form')
      .send('outcome=success&duplicate=1');

    assert.equal(res.status, 303);
    assert.equal(res.headers.location, invoice.return_url);
    assert.deepEqual(capturedCall, {
      id: invoice.id,
      options: { outcome: 'success', duplicate: true },
    });
  });

  test('POST saat payInvoice melempar error mengembalikan 409', async () => {
    const invoice = makeInvoice();
    const app = createApp({
      pingDb: async () => ({}),
      gateway: {
        findInvoice: async () => invoice,
        payInvoice: async () => {
          throw new Error('Tagihan ini sudah diproses.');
        },
      },
    });

    const res = await request(app)
      .post(`/mock-gateway/pay/${invoice.id}`)
      .type('form')
      .send('outcome=success');

    assert.equal(res.status, 409);
    assert.match(res.text, /Tagihan ini sudah diproses\./);
  });

  test('nilai referensi berisi tag script tampil ter-escape pada HTML', async () => {
    const invoice = makeInvoice({ reference: '<script>alert("xss")</script>' });
    const app = createApp({
      pingDb: async () => ({}),
      gateway: {
        findInvoice: async () => invoice,
        payInvoice: async () => ({ invoice }),
      },
    });

    const res = await request(app).get(`/mock-gateway/pay/${invoice.id}`);

    assert.equal(res.status, 200);
    assert.doesNotMatch(res.text, /<script>/);
    assert.match(res.text, /&lt;script&gt;alert\(&quot;xss&quot;\)&lt;\/script&gt;/);
  });
});
