const test = require('node:test');
const assert = require('node:assert/strict');
const { parsePriceWord } = require('../src/repositories/serviceRepository');

test('kata kunci nominal dibaca sebagai harga rupiah', () => {
  assert.equal(parsePriceWord('50000'), 50000);
  assert.equal(parsePriceWord('50.000'), 50000);
  assert.equal(parsePriceWord('Rp150.000'), 150000);
  assert.equal(parsePriceWord('rp.75000'), 75000);
  assert.equal(parsePriceWord('50rb'), 50000);
  assert.equal(parsePriceWord('50ribu'), 50000);
  assert.equal(parsePriceWord('75k'), 75000);
  assert.equal(parsePriceWord('1,5jt'), 1500000);
  assert.equal(parsePriceWord('2juta'), 2000000);
});

test('kata biasa, angka kecil, dan nomor bukan harga', () => {
  assert.equal(parsePriceWord('bandung'), null);
  assert.equal(parsePriceWord('24'), null, 'angka kecil (mis. "24 jam") bukan harga');
  assert.equal(parsePriceWord('rp'), null);
  assert.equal(parsePriceWord('50rb-an'), null);
});
