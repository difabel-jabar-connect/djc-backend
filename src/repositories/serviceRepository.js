const { randomUUID } = require('node:crypto');
const db = require('../config/db');

// Hanya layanan aktif dari kategori aktif, milik provider `verified` dengan akun `active`.
// Koordinat yang dipilih hanya public_lat/public_lng; lat, lng, dan alamat tidak pernah dibaca.
const VISIBLE = `sv.is_active = TRUE AND c.is_active = TRUE
  AND p.verification_status = 'verified' AND u.status = 'active'`;

const FROM = `FROM services sv
  JOIN categories c ON c.id = sv.category_id
  JOIN provider_profiles p ON p.id = sv.provider_id
  JOIN users u ON u.id = p.user_id`;

const COLUMNS = `sv.id, sv.title, sv.description, sv.image_url, sv.image_alt,
  sv.pricing_type, sv.price_amount, sv.min_hours,
  sv.duration_estimate_min, sv.service_mode, sv.created_at,
  c.id AS category_id, c.name AS category_name, c.slug AS category_slug,
  p.id AS provider_id, p.display_name, p.photo_url, p.photo_alt, p.city, p.district,
  p.public_lat, p.public_lng, p.rating_avg, p.rating_count`;

const SORTS = {
  newest: 'sv.created_at DESC, sv.id',
  price_asc: 'sv.price_amount ASC, sv.id',
  price_desc: 'sv.price_amount DESC, sv.id',
  rating_desc: 'p.rating_avg DESC, p.rating_count DESC, sv.id',
};

const toNumber = (value) => (value === null || value === undefined ? null : Number(value));

function toService(row) {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    image_url: row.image_url ?? null,
    image_alt: row.image_alt ?? null,
    pricing_type: row.pricing_type,
    price_amount: Number(row.price_amount),
    min_hours: row.min_hours,
    duration_estimate_min: row.duration_estimate_min,
    service_mode: row.service_mode,
    created_at: row.created_at,
    category: { id: row.category_id, name: row.category_name, slug: row.category_slug },
    provider: {
      id: row.provider_id,
      display_name: row.display_name,
      photo_url: row.photo_url,
      photo_alt: row.photo_alt,
      city: row.city,
      district: row.district,
      public_lat: toNumber(row.public_lat),
      public_lng: toNumber(row.public_lng),
      rating_avg: toNumber(row.rating_avg),
      rating_count: row.rating_count,
    },
  };
}

/** `%` dan `_` dari input pengguna dicari sebagai huruf biasa, bukan wildcard LIKE. */
const likePattern = (text) => `%${text.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;

/** Kata pengisi yang tidak menyaring apa pun ("harga 50rb", "rp 100.000", "di Bandung"). */
const FILLER_WORDS = new Set(['rp', 'harga', 'di', 'sampai', 'maks', 'max', 'budget']);

/**
 * Nominal dari kata kunci: "50000", "50.000", "rp50.000", "50rb", "50ribu", "50k", "1,5jt",
 * "2juta" → angka rupiah; selain itu null.
 */
function parsePriceWord(word) {
  const match = /^(?:rp\.?)?(\d+(?:[.,]\d+)*)(rb|ribu|k|jt|juta)?$/i.exec(word);
  if (!match) return null;
  const [, digits, unit] = match;
  const multiplier = !unit ? 1 : /^(rb|ribu|k)$/i.test(unit) ? 1000 : 1000000;
  // Dengan satuan, koma/titik tunggal = desimal (1,5jt); tanpa satuan = pemisah ribuan.
  const value = unit
    ? Number(digits.replace(',', '.')) * multiplier
    : Number(digits.replace(/[.,]/g, ''));
  return Number.isFinite(value) && value >= 1000 ? Math.round(value) : null;
}

function buildFilters(filters) {
  const where = [VISIBLE];
  const params = [];

  if (filters.q) {
    // Pencarian universal: setiap kata harus cocok dengan judul, deskripsi, nama penyedia,
    // kategori, kota, atau kecamatan. Kata berupa nominal ("50rb", "100.000") juga
    // mencocokkan layanan dengan harga sampai nominal itu.
    for (const word of filters.q.split(/\s+/).filter(Boolean)) {
      if (FILLER_WORDS.has(word.toLowerCase())) continue;
      const text =
        '(sv.title LIKE ? OR sv.description LIKE ? OR p.display_name LIKE ? OR c.name LIKE ?' +
        ' OR p.city LIKE ? OR p.district LIKE ?)';
      const pattern = likePattern(word);
      const price = parsePriceWord(word);
      if (price === null) {
        where.push(text);
        params.push(pattern, pattern, pattern, pattern, pattern, pattern);
      } else {
        where.push(`(${text} OR sv.price_amount <= ?)`);
        params.push(pattern, pattern, pattern, pattern, pattern, pattern, price);
      }
    }
  }
  if (filters.categoryId) {
    where.push('c.id = ?');
    params.push(filters.categoryId);
  }
  if (filters.category) {
    where.push('c.slug = ?');
    params.push(filters.category);
  }
  if (filters.city) {
    where.push('p.city = ?');
    params.push(filters.city);
  }
  if (filters.minPrice !== undefined) {
    where.push('sv.price_amount >= ?');
    params.push(filters.minPrice);
  }
  if (filters.maxPrice !== undefined) {
    where.push('sv.price_amount <= ?');
    params.push(filters.maxPrice);
  }
  if (filters.minRating !== undefined) {
    where.push('p.rating_avg >= ?');
    params.push(filters.minRating);
  }
  if (filters.dayOfWeek !== undefined) {
    where.push(
      'EXISTS (SELECT 1 FROM provider_availability pa WHERE pa.provider_id = p.id AND pa.day_of_week = ?)',
    );
    params.push(filters.dayOfWeek);
  }
  return { where: where.join(' AND '), params };
}

/** Pencarian layanan publik. Mengembalikan { items, total } untuk halaman yang diminta. */
async function search(filters) {
  const pool = db.getPool();
  const { where, params } = buildFilters(filters);

  const [[{ total }]] = await pool.query(`SELECT COUNT(*) AS total ${FROM} WHERE ${where}`, params);
  const [rows] = await pool.query(
    `SELECT ${COLUMNS} ${FROM} WHERE ${where}
     ORDER BY ${SORTS[filters.sort] ?? SORTS.newest}
     LIMIT ? OFFSET ?`,
    [...params, filters.limit, (filters.page - 1) * filters.limit],
  );
  return { items: rows.map(toService), total: Number(total) };
}

/** Detail satu layanan publik beserta jadwal provider, atau null jika tidak tampil publik. */
async function findPublicById(id) {
  const pool = db.getPool();
  const [rows] = await pool.query(`SELECT ${COLUMNS} ${FROM} WHERE sv.id = ? AND ${VISIBLE}`, [id]);
  if (!rows[0]) return null;

  const service = toService(rows[0]);
  const [slots] = await pool.query(
    `SELECT day_of_week, start_time, end_time FROM provider_availability
     WHERE provider_id = ? ORDER BY day_of_week, start_time`,
    [service.provider.id],
  );
  service.provider.availability = slots.map((slot) => ({
    day_of_week: slot.day_of_week,
    start_time: String(slot.start_time).slice(0, 5),
    end_time: String(slot.end_time).slice(0, 5),
  }));
  return service;
}

// ---- Katalog milik provider sendiri (SP2-07, FR-PROV-06) ----
// Provider melihat semua layanannya, termasuk yang nonaktif atau berkategori nonaktif.

const OWN_COLUMNS = `sv.id, sv.title, sv.description, sv.image_url, sv.image_alt,
  sv.pricing_type, sv.price_amount, sv.min_hours,
  sv.duration_estimate_min, sv.service_mode, sv.is_active, sv.created_at, sv.updated_at,
  c.id AS category_id, c.name AS category_name, c.slug AS category_slug,
  c.is_active AS category_is_active`;

const OWN_FROM = 'FROM services sv JOIN categories c ON c.id = sv.category_id';

function toOwnService(row) {
  if (!row) return null;
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    image_url: row.image_url ?? null,
    image_alt: row.image_alt ?? null,
    pricing_type: row.pricing_type,
    price_amount: Number(row.price_amount),
    min_hours: row.min_hours,
    duration_estimate_min: row.duration_estimate_min,
    service_mode: row.service_mode,
    is_active: Boolean(row.is_active),
    category: {
      id: row.category_id,
      name: row.category_name,
      slug: row.category_slug,
      is_active: Boolean(row.category_is_active),
    },
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

/** Semua layanan milik provider, yang aktif dulu lalu terbaru. */
async function listOwn(providerId) {
  const [rows] = await db.getPool().query(
    `SELECT ${OWN_COLUMNS} ${OWN_FROM}
       WHERE sv.provider_id = ? ORDER BY sv.is_active DESC, sv.created_at DESC, sv.id`,
    [providerId],
  );
  return rows.map(toOwnService);
}

/** Satu layanan milik provider ini saja, atau null. */
async function findOwn(providerId, id) {
  const [rows] = await db
    .getPool()
    .query(`SELECT ${OWN_COLUMNS} ${OWN_FROM} WHERE sv.id = ? AND sv.provider_id = ?`, [
      id,
      providerId,
    ]);
  return toOwnService(rows[0]);
}

const WRITABLE = [
  'category_id',
  'title',
  'description',
  'pricing_type',
  'price_amount',
  'min_hours',
  'duration_estimate_min',
  'service_mode',
  'is_active',
];

async function createOwn(providerId, data) {
  const id = randomUUID();
  const columns = WRITABLE.filter((key) => data[key] !== undefined);
  await db.getPool().query(
    `INSERT INTO services (id, provider_id, ${columns.join(', ')})
       VALUES (?, ?, ${columns.map(() => '?').join(', ')})`,
    [id, providerId, ...columns.map((key) => data[key])],
  );
  return findOwn(providerId, id);
}

/** Mengubah layanan milik provider ini. Mengembalikan null jika bukan miliknya. */
async function updateOwn(providerId, id, changes) {
  const columns = WRITABLE.filter((key) => changes[key] !== undefined);
  if (columns.length > 0) {
    await db.getPool().query(
      `UPDATE services SET ${columns.map((key) => `${key} = ?`).join(', ')}
         WHERE id = ? AND provider_id = ?`,
      [...columns.map((key) => changes[key]), id, providerId],
    );
  }
  return findOwn(providerId, id);
}

/**
 * Mengaktifkan/menonaktifkan sekaligus semua layanan milik provider ini, atau hanya `ids`
 * (milik provider ini) jika diisi. Mengembalikan jumlah layanan yang statusnya berubah.
 */
/** Gambar layanan milik provider; `url = null` menghapusnya. True bila layanan ditemukan. */
async function setImageOwn(providerId, id, { url, alt }) {
  const [result] = await db
    .getPool()
    .query('UPDATE services SET image_url = ?, image_alt = ? WHERE id = ? AND provider_id = ?', [
      url,
      url ? alt : null,
      id,
      providerId,
    ]);
  return result.affectedRows > 0;
}

async function setActiveOwn(providerId, isActive, ids) {
  const params = [isActive, providerId, !isActive];
  let filter = '';
  if (ids?.length) {
    filter = ` AND id IN (${ids.map(() => '?').join(', ')})`;
    params.push(...ids);
  }
  const [result] = await db
    .getPool()
    .query(
      `UPDATE services SET is_active = ? WHERE provider_id = ? AND is_active = ?${filter}`,
      params,
    );
  return result.affectedRows;
}

module.exports = {
  parsePriceWord,
  search,
  findPublicById,
  listOwn,
  findOwn,
  createOwn,
  updateOwn,
  setActiveOwn,
  setImageOwn,
  SORTS,
};
