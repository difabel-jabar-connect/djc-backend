// Seeder minimal (default): hanya menghapus data lama lalu mengisi akun admin awal,
// katalog kategori, dan katalog keahlian untuk diisi data real-case lewat aplikasi.

const bcrypt = require('bcryptjs');
const env = require('../../src/config/env');
const { TABLES, CATEGORIES, SKILLS, id } = require('../seed-data/catalog');

const DEFAULT_PASSWORD = process.env.SEED_PASSWORD || 'Demo12345';

const ADMIN = { key: 'admin', name: 'Pengelola UPTD PPSGHD', email: 'admin@djc.test' };

exports.seed = async function seed(knex) {
  if (env.isProduction && process.env.SEED_FORCE !== '1') {
    throw new Error('Seeder menghapus semua data. Di production jalankan dengan SEED_FORCE=1.');
  }

  const passwordHash = await bcrypt.hash(DEFAULT_PASSWORD, env.auth.bcryptSaltRounds);

  await knex.transaction(async (trx) => {
    for (const table of TABLES) await trx(table).del();

    await trx('users').insert({
      id: id(`user:${ADMIN.key}`),
      role: 'admin',
      full_name: ADMIN.name,
      email: ADMIN.email,
      phone: '+6281200000001',
      password_hash: passwordHash,
      status: 'active',
    });

    await trx('categories').insert(
      CATEGORIES.map((c, i) => ({
        id: id(`category:${c.slug}`),
        name: c.name,
        slug: c.slug,
        icon: c.slug,
        sort_order: i + 1,
      })),
    );

    await trx('skills').insert(
      SKILLS.map((s) => ({
        id: id(`skill:${s.slug}`),
        name: s.name,
        slug: s.slug,
      })),
    );

    await trx('app_clock').update({ offset_ms: 0 });
    await trx('mock_gateway_settings').update({ next_transfer_outcome: null });
  });
};
