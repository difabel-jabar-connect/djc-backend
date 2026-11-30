// Mengganti kolom foto KTP dengan NIK terenkripsi (AES-256-GCM) + HMAC-SHA256 hash.
// Dibuat sebagai migrasi baru agar DB lokal/staging/production yang sudah menjalankan
// 20261127000300_add_ktp_to_provider_profiles.js tetap bisa bermigrasi tanpa `db:fresh`.

const BASE_ACTIONS = [
  'verify_provider',
  'reject_provider',
  'hide_review',
  'unhide_review',
  'suspend_user',
  'activate_user',
  'create_category',
  'update_category',
  'create_provider',
];

const enumOf = (values) => `ENUM(${values.map((value) => `'${value}'`).join(', ')})`;

exports.up = async (knex) => {
  await knex('admin_actions').where({ action: 'view_provider_ktp' }).del();
  await knex.raw(
    `ALTER TABLE admin_actions MODIFY action ${enumOf([...BASE_ACTIONS, 'view_provider_nik'])} NOT NULL`,
  );
  await knex.raw(`
    ALTER TABLE provider_profiles
      DROP CHECK provider_profiles_ktp_pair_check,
      DROP COLUMN ktp_uploaded_at,
      DROP COLUMN ktp_public_id,
      ADD COLUMN nik_encrypted    VARCHAR(255) NULL AFTER alumni_reg_no,
      ADD COLUMN nik_hash         CHAR(64)     NULL AFTER nik_encrypted,
      ADD COLUMN nik_submitted_at DATETIME(6)  NULL AFTER nik_hash,
      ADD UNIQUE KEY provider_profiles_nik_hash_unique (nik_hash),
      ADD CONSTRAINT provider_profiles_nik_pair_check
        CHECK ((nik_encrypted IS NULL) = (nik_hash IS NULL)
           AND (nik_encrypted IS NULL) = (nik_submitted_at IS NULL))
  `);
};

exports.down = async (knex) => {
  await knex('admin_actions').where({ action: 'view_provider_nik' }).del();
  await knex.raw(
    `ALTER TABLE admin_actions MODIFY action ${enumOf([...BASE_ACTIONS, 'view_provider_ktp'])} NOT NULL`,
  );
  await knex.raw(`
    ALTER TABLE provider_profiles
      DROP CHECK provider_profiles_nik_pair_check,
      DROP INDEX provider_profiles_nik_hash_unique,
      DROP COLUMN nik_submitted_at,
      DROP COLUMN nik_hash,
      DROP COLUMN nik_encrypted,
      ADD COLUMN ktp_public_id   VARCHAR(255) NULL AFTER alumni_reg_no,
      ADD COLUMN ktp_uploaded_at DATETIME(6)  NULL AFTER ktp_public_id,
      ADD CONSTRAINT provider_profiles_ktp_pair_check
        CHECK ((ktp_public_id IS NULL) = (ktp_uploaded_at IS NULL))
  `);
};
