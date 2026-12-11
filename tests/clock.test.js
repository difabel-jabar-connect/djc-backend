process.env.NODE_ENV = 'test';

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { createClock } = require('../src/services/clock');

function createFakeClockRepository(initialOffset = 0) {
  let stored = initialOffset;
  let reads = 0;
  let writes = 0;
  return {
    get reads() {
      return reads;
    },
    get writes() {
      return writes;
    },
    get stored() {
      return stored;
    },
    async getOffset() {
      reads += 1;
      return stored;
    },
    async setOffset(ms) {
      writes += 1;
      stored = ms;
    },
  };
}

describe('layanan jam aplikasi (clock)', () => {
  const baseMs = Date.parse('2026-12-10T01:00:00.000Z');

  test('now() mengembalikan base + offset setelah load()', async () => {
    const repo = createFakeClockRepository(60_000);
    const clock = createClock({ repository: repo, isProduction: false, base: () => baseMs });

    await clock.load();

    assert.equal(clock.offsetMs(), 60_000);
    assert.equal(clock.now().getTime(), baseMs + 60_000);
    assert.equal(repo.reads, 1);
  });

  test('advance() menggeser now() dan menyimpan offset ke repository', async () => {
    const repo = createFakeClockRepository(0);
    const clock = createClock({ repository: repo, isProduction: false, base: () => baseMs });
    const shift = 72 * 3600 * 1000;

    await clock.advance(shift);

    assert.equal(clock.offsetMs(), shift);
    assert.equal(clock.now().getTime(), baseMs + shift);
    assert.equal(repo.stored, shift);
    assert.equal(repo.writes, 1);
  });

  test('reset() mengembalikan offset ke 0 dan menyimpan ke repository', async () => {
    const repo = createFakeClockRepository(0);
    const clock = createClock({ repository: repo, isProduction: false, base: () => baseMs });

    await clock.advance(3600 * 1000);
    await clock.reset();

    assert.equal(clock.offsetMs(), 0);
    assert.equal(clock.now().getTime(), baseMs);
    assert.equal(repo.stored, 0);
  });

  test('di production advance dan reset melempar, load tidak membaca repository', async () => {
    const repo = createFakeClockRepository(5000);
    const clock = createClock({ repository: repo, isProduction: true, base: () => baseMs });

    await clock.load();

    assert.equal(repo.reads, 0);
    assert.equal(clock.offsetMs(), 0);
    assert.equal(clock.now().getTime(), baseMs);
    await assert.rejects(() => clock.advance(1000), /production/);
    await assert.rejects(() => clock.reset(), /production/);
  });

  test('advance menolak nilai negatif dan bukan bilangan bulat', async () => {
    const repo = createFakeClockRepository(0);
    const clock = createClock({ repository: repo, isProduction: false, base: () => baseMs });

    await assert.rejects(() => clock.advance(-1), /bilangan bulat/);
    await assert.rejects(() => clock.advance(1.5), /bilangan bulat/);
    assert.equal(repo.writes, 0);
  });
});
