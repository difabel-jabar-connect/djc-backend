const db = require('../config/db');

/** Membaca offset jam aplikasi (ms) dari baris tunggal app_clock. */
async function getOffset() {
  const [rows] = await db.getPool().query('SELECT offset_ms FROM app_clock WHERE id = 1 LIMIT 1');
  if (!rows.length) return 0;
  return Number(rows[0].offset_ms) || 0;
}

/** Menyimpan offset jam aplikasi (ms) ke baris tunggal app_clock. */
async function setOffset(ms) {
  await db.getPool().query('UPDATE app_clock SET offset_ms = ? WHERE id = 1', [ms]);
}

module.exports = { getOffset, setOffset };
