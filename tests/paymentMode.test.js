process.env.NODE_ENV = 'test';

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { paymentConfigError, isMockPageEnabled } = require('../src/config/paymentMode');

function makeEnv({ isProduction = true, ...payments } = {}) {
  return {
    isProduction,
    payments: {
      mockEnabled: true,
      allowMockInProduction: false,
      mockSecret: 'rahasia-mock',
      apiPublicUrl: 'https://api.contoh.id',
      ...payments,
    },
  };
}

describe('paymentConfigError', () => {
  test('development dengan mock tidak error', () => {
    assert.equal(paymentConfigError(makeEnv({ isProduction: false, mockSecret: '' })), null);
  });

  test('production dengan gateway bukan mock tidak diperiksa di sini', () => {
    assert.equal(paymentConfigError(makeEnv({ mockEnabled: false })), null);
  });

  test('production dengan mock tanpa ALLOW_MOCK_PAYMENT menolak start', () => {
    assert.match(paymentConfigError(makeEnv()), /ALLOW_MOCK_PAYMENT=true/);
  });

  test('mode demo tanpa MOCK_GATEWAY_SECRET menolak start', () => {
    const env = makeEnv({ allowMockInProduction: true, mockSecret: '' });
    assert.match(paymentConfigError(env), /MOCK_GATEWAY_SECRET wajib/);
  });

  test('mode demo dengan API_PUBLIC_URL bawaan localhost menolak start', () => {
    const env = makeEnv({ allowMockInProduction: true, apiPublicUrl: 'http://localhost:5000' });
    assert.match(paymentConfigError(env), /API_PUBLIC_URL wajib/);
  });

  test('mode demo dengan secret dan URL publik boleh start', () => {
    assert.equal(paymentConfigError(makeEnv({ allowMockInProduction: true })), null);
  });
});

describe('isMockPageEnabled', () => {
  test('aktif di development dengan mock', () => {
    assert.equal(isMockPageEnabled(makeEnv({ isProduction: false })), true);
  });

  test('mati di production tanpa mode demo', () => {
    assert.equal(isMockPageEnabled(makeEnv()), false);
  });

  test('aktif di production mode demo', () => {
    assert.equal(isMockPageEnabled(makeEnv({ allowMockInProduction: true })), true);
  });

  test('mati bila gateway bukan mock', () => {
    assert.equal(isMockPageEnabled(makeEnv({ isProduction: false, mockEnabled: false })), false);
  });
});
