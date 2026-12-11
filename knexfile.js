// Konfigurasi migrasi dan seeder (knex). Koneksi diambil dari .env yang sama dengan API.
const env = require('./src/config/env');

module.exports = {
  client: 'mysql2',
  connection: {
    host: env.db.host,
    port: env.db.port,
    user: env.db.user,
    password: env.db.password,
    database: env.db.database,
    timezone: 'Z',
  },
  pool: {
    // Sesi UTC, sama seperti pool API di src/config/db.js.
    afterCreate(connection, done) {
      connection.query("SET time_zone = '+00:00'", (error) => done(error, connection));
    },
  },
  migrations: {
    directory: './db/migrations',
    tableName: 'knex_migrations',
  },
  seeds: {
    directory: process.env.SEED_SET === 'demo' ? './db/seeds-demo' : './db/seeds',
  },
};
