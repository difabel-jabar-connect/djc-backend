const env = require('../config/env');
const clockRepository = require('../repositories/clockRepository');

const PROD_ERROR = 'Jam aplikasi tidak bisa diubah di production.';

/**
 * Jam aplikasi terpusat (docs/payment-flow.md §2). Di development/test offset bisa dimajukan
 * untuk menguji batas waktu pembayaran, konfirmasi, masa tahan, dan cooldown rekening.
 */
function createClock({
  repository = clockRepository,
  isProduction = env.isProduction,
  base = () => Date.now(),
} = {}) {
  let offset = 0;

  function now() {
    return new Date(base() + offset);
  }

  function offsetMs() {
    return offset;
  }

  async function load() {
    if (isProduction) {
      offset = 0;
      return offset;
    }
    const stored = await repository.getOffset();
    offset = Number(stored) || 0;
    return offset;
  }

  async function advance(ms) {
    if (isProduction) {
      throw new Error(PROD_ERROR);
    }
    if (!Number.isInteger(ms) || ms < 0) {
      throw new Error('Pergeseran jam harus bilangan bulat >= 0.');
    }
    const next = offset + ms;
    await repository.setOffset(next);
    offset = next;
    return offset;
  }

  async function reset() {
    if (isProduction) {
      throw new Error(PROD_ERROR);
    }
    await repository.setOffset(0);
    offset = 0;
    return offset;
  }

  return { now, offsetMs, load, advance, reset };
}

module.exports = { createClock };
