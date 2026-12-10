const { createHash } = require('node:crypto');

// Urutan hapus aman terhadap relasi FK: anak dulu, induk terakhir.
const TABLES = [
  'ledger_entries',
  'payouts',
  'bank_account_otps',
  'provider_bank_accounts',
  'gateway_events',
  'payments',
  'mock_gateway_transfers',
  'mock_gateway_invoices',
  'booking_messages',
  'admin_actions',
  'reviews',
  'booking_status_history',
  'bookings',
  'services',
  'portfolio_items',
  'provider_availability',
  'provider_skills',
  'provider_profiles',
  'skills',
  'categories',
  'users',
];

const NAMESPACE = 'difabel-jabar-connect/seed';

/** UUID v5-style yang stabil dari sebuah kunci, mis. id('user:budi'). */
function id(key) {
  const hash = createHash('sha1').update(`${NAMESPACE}:${key}`).digest('hex');
  const variant = ((parseInt(hash[16], 16) & 0x3) | 0x8).toString(16);
  return [
    hash.slice(0, 8),
    hash.slice(8, 12),
    `5${hash.slice(13, 16)}`,
    `${variant}${hash.slice(17, 20)}`,
    hash.slice(20, 32),
  ].join('-');
}

const CATEGORIES = [
  { slug: 'kebersihan', name: 'Kebersihan' },
  { slug: 'servis-elektronik', name: 'Servis Elektronik' },
  { slug: 'jahit', name: 'Jahit' },
  { slug: 'kuliner', name: 'Kuliner' },
  { slug: 'kerajinan', name: 'Kerajinan' },
  { slug: 'desain', name: 'Desain' },
  { slug: 'terapi', name: 'Terapi' },
  { slug: 'lainnya', name: 'Lainnya' },
];

const SKILLS = [
  { slug: 'servis-elektronik', name: 'Servis elektronik' },
  { slug: 'instalasi-listrik', name: 'Instalasi listrik' },
  { slug: 'menjahit', name: 'Menjahit' },
  { slug: 'permak-pakaian', name: 'Permak pakaian' },
  { slug: 'kebersihan-rumah', name: 'Kebersihan rumah' },
  { slug: 'memasak', name: 'Memasak' },
  { slug: 'kerajinan-tangan', name: 'Kerajinan tangan' },
  { slug: 'terapi-pijat', name: 'Terapi pijat' },
];

module.exports = { TABLES, NAMESPACE, CATEGORIES, SKILLS, id };
