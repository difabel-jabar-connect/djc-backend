// Koordinat publik provider (keputusan #8 data-model): koordinat asli dibulatkan ke
// 2 desimal (sekitar 1,1 km) di server. Hanya hasil ini yang boleh dikirim ke publik.

/** 27 Kota & Kabupaten resmi di Provinsi Jawa Barat (Kemendagri/BPS). */
const JABAR_CITIES = Object.freeze([
  'Kabupaten Bandung',
  'Kabupaten Bandung Barat',
  'Kabupaten Bekasi',
  'Kabupaten Bogor',
  'Kabupaten Ciamis',
  'Kabupaten Cianjur',
  'Kabupaten Cirebon',
  'Kabupaten Garut',
  'Kabupaten Indramayu',
  'Kabupaten Karawang',
  'Kabupaten Kuningan',
  'Kabupaten Majalengka',
  'Kabupaten Pangandaran',
  'Kabupaten Purwakarta',
  'Kabupaten Subang',
  'Kabupaten Sukabumi',
  'Kabupaten Sumedang',
  'Kabupaten Tasikmalaya',
  'Kota Bandung',
  'Kota Banjar',
  'Kota Bekasi',
  'Kota Bogor',
  'Kota Cimahi',
  'Kota Cirebon',
  'Kota Depok',
  'Kota Sukabumi',
  'Kota Tasikmalaya',
]);

/** Batas geografis wilayah Provinsi Jawa Barat (WGS84). */
const JABAR_BOUNDS = Object.freeze({
  south: -7.95,
  north: -5.85,
  west: 106.3,
  east: 108.95,
});

const CITY_LOOKUP = (() => {
  const map = new Map();
  for (const name of JABAR_CITIES) {
    const lower = name.toLowerCase();
    map.set(lower, name);
    if (lower.startsWith('kabupaten ')) {
      const bare = lower.slice('kabupaten '.length);
      map.set(`kab. ${bare}`, name);
      map.set(`kab ${bare}`, name);
      map.set(`${bare} regency`, name);
      // Untuk kabupaten yang tidak punya kembaran "Kota ...", nama pendek juga diterima.
      if (!JABAR_CITIES.some((c) => c.toLowerCase() === `kota ${bare}`)) {
        map.set(bare, name);
      }
    } else if (lower.startsWith('kota ')) {
      const bare = lower.slice('kota '.length);
      map.set(bare, name);
      map.set(`${bare} city`, name);
    }
  }
  map.set('west bandung regency', 'Kabupaten Bandung Barat');
  return map;
})();

/**
 * Menormalkan nama Kota/Kabupaten ke nama resmi Jawa Barat, atau null bila tidak valid.
 * Contoh: "bandung" → "Kota Bandung", "Kab. Bogor" → "Kabupaten Bogor", "Mars" → null.
 */
function normalizeJabarCity(value) {
  if (typeof value !== 'string') return null;
  const cleaned = value.trim().replace(/\s+/g, ' ').toLowerCase();
  if (!cleaned) return null;
  return CITY_LOOKUP.get(cleaned) ?? null;
}

/** Apakah titik koordinat (lat, lng) berada dalam batas wilayah Jawa Barat. */
function isInJabar(lat, lng) {
  return (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= JABAR_BOUNDS.south &&
    lat <= JABAR_BOUNDS.north &&
    lng >= JABAR_BOUNDS.west &&
    lng <= JABAR_BOUNDS.east
  );
}

/** -6.238321 → -6.24, 106.975612 → 106.98. */
function fuzzCoordinate(value) {
  if (value === null || value === undefined) return null;
  return Number((Math.round(Number(value) * 100) / 100).toFixed(2));
}

module.exports = { JABAR_CITIES, JABAR_BOUNDS, normalizeJabarCity, isInJabar, fuzzCoordinate };
