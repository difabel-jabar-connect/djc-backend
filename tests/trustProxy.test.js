process.env.NODE_ENV = 'test';

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

const envPath = path.join(__dirname, '..', 'src', 'config', 'env.js');

/** Membaca env.trustProxy di proses terpisah karena env.js dibaca sekali saat require. */
function readTrustProxy(value) {
  const childEnv = { PATH: process.env.PATH, NODE_ENV: 'test', DOTENV_CONFIG_QUIET: 'true' };
  if (value !== undefined) childEnv.TRUST_PROXY = value;
  const output = execFileSync(
    process.execPath,
    ['-e', `process.stdout.write(String(require(${JSON.stringify(envPath)}).trustProxy))`],
    { env: childEnv, encoding: 'utf8' },
  );
  return Number(output.trim().split('\n').at(-1));
}

describe('TRUST_PROXY', () => {
  test('bawaan 1 proxy bila kosong', () => {
    assert.equal(readTrustProxy(undefined), 1);
  });

  test('2 untuk Vercel rewrite + Caddy', () => {
    assert.equal(readTrustProxy('2'), 2);
  });
});
