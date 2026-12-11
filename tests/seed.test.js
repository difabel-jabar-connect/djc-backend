// Tes seeder minimal dan demo dengan MySQL sungguhan. Hanya jalan jika DB_TEST=1.
// Perhatian: tes ini menjalankan seeder, jadi isi database diganti data seed.
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');

const NEW_BOOKING_STATUSES = new Set([
  'pending_payment',
  'paid',
  'in_progress',
  'completed',
  'expired',
  'cancelled',
  'refunded',
]);

test(
  'seeder minimal mengisi hanya admin, kategori, dan keahlian tanpa transaksi',
  { skip: process.env.DB_TEST !== '1' },
  async (t) => {
    const knex = require('knex')(require('../knexfile'));
    t.after(() => knex.destroy());

    await knex.migrate.latest();
    // Dijalankan dua kali untuk memastikan seed ulang tidak gagal relasi.
    await knex.seed.run({ directory: './db/seeds' });
    await knex.seed.run({ directory: './db/seeds' });

    const count = async (table) => Number((await knex(table).count({ n: '*' }))[0].n);
    assert.equal(await count('users'), 1);
    assert.equal(await count('categories'), 8);
    assert.equal(await count('skills'), 8);
    assert.equal(await count('bookings'), 0);
    assert.equal(await count('provider_profiles'), 0);
    assert.equal(await count('payments'), 0);
    assert.equal(await count('ledger_entries'), 0);

    const admin = await knex('users').first();
    assert.equal(admin.role, 'admin');
    assert.equal(admin.email, 'admin@djc.test');
    assert.equal(admin.status, 'active');
    assert.ok(await bcrypt.compare(process.env.SEED_PASSWORD || 'Demo12345', admin.password_hash));
  },
);

test(
  'seeder demo mengisi data contoh sesuai alur pembayaran baru',
  { skip: process.env.DB_TEST !== '1' },
  async (t) => {
    const knex = require('knex')(require('../knexfile'));
    t.after(() => knex.destroy());

    await knex.migrate.latest();
    // Dijalankan dua kali untuk memastikan seed ulang tidak gagal relasi.
    await knex.seed.run({ directory: './db/seeds-demo' });
    await knex.seed.run({ directory: './db/seeds-demo' });

    const count = async (table) => Number((await knex(table).count({ n: '*' }))[0].n);
    const expected = {
      users: 10,
      provider_profiles: 6,
      skills: 8,
      provider_skills: 12,
      portfolio_items: 4,
      categories: 8,
      services: 8,
      bookings: 7,
      booking_status_history: 18,
      payments: 4,
      ledger_entries: 4,
      reviews: 2,
      admin_actions: 6,
      booking_messages: 9,
    };
    for (const [table, total] of Object.entries(expected)) {
      assert.equal(await count(table), total, table);
    }

    const statuses = await knex('bookings').distinct('status').pluck('status');
    for (const status of statuses) {
      assert.ok(NEW_BOOKING_STATUSES.has(status), `status tidak sah: ${status}`);
    }
    assert.deepEqual(statuses.sort(), [
      'cancelled',
      'completed',
      'expired',
      'in_progress',
      'paid',
      'pending_payment',
    ]);

    // Setiap booking completed punya tepat 2 baris ledger (earning + dan commission -).
    const completedBookings = await knex('bookings').where({ status: 'completed' });
    assert.equal(completedBookings.length, 2);
    for (const booking of completedBookings) {
      const entries = await knex('ledger_entries').where({ booking_id: booking.id });
      assert.equal(entries.length, 2, `ledger ${booking.code}`);
      const earning = entries.find((e) => e.type === 'earning');
      const commission = entries.find((e) => e.type === 'commission');
      assert.ok(earning && Number(earning.amount) === Number(booking.price_total));
      assert.ok(commission && Number(commission.amount) === -Number(booking.commission_amount));
    }

    // Setiap booking paid / in_progress / completed punya tepat 1 payment succeeded.
    const paidBookings = await knex('bookings').whereIn('status', [
      'paid',
      'in_progress',
      'completed',
    ]);
    assert.equal(paidBookings.length, 4);
    for (const booking of paidBookings) {
      const payRows = await knex('payments').where({ booking_id: booking.id });
      assert.equal(payRows.length, 1, `payment ${booking.code}`);
      assert.equal(payRows[0].status, 'succeeded', `payment status ${booking.code}`);
    }

    const budi = await knex('users').where({ email: 'budi@djc.test' }).first();
    assert.ok(await bcrypt.compare(process.env.SEED_PASSWORD || 'Demo12345', budi.password_hash));

    const deni = await knex('provider_profiles').where({ display_name: 'Deni Setiawan' }).first();
    assert.equal(Number(deni.public_lat), -6.24);
    assert.equal(Number(deni.public_lng), 106.98);
    // R2 milik Deni disembunyikan admin, jadi hanya R1 (bintang 5) yang dihitung.
    assert.equal(Number(deni.rating_avg), 5);
    assert.equal(deni.rating_count, 1);
  },
);
