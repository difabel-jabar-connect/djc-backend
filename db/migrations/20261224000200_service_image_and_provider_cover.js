// Gambar layanan (#13: penyedia memberi gambaran jasa yang dijual) dan foto sampul profil
// penyedia (banner). Teks alternatif wajib diisi bersama URL-nya (NFR-ACC-03).

exports.up = async (knex) => {
  await knex.raw(
    `ALTER TABLE services
       ADD COLUMN image_url VARCHAR(500) NULL AFTER description,
       ADD COLUMN image_alt VARCHAR(250) NULL AFTER image_url,
       ADD CONSTRAINT services_image_alt_check
         CHECK (image_url IS NULL OR (image_alt IS NOT NULL AND CHAR_LENGTH(TRIM(image_alt)) > 0))`,
  );
  await knex.raw(
    `ALTER TABLE provider_profiles
       ADD COLUMN cover_url VARCHAR(500) NULL AFTER photo_alt,
       ADD COLUMN cover_alt VARCHAR(250) NULL AFTER cover_url,
       ADD CONSTRAINT provider_profiles_cover_alt_check
         CHECK (cover_url IS NULL OR (cover_alt IS NOT NULL AND CHAR_LENGTH(TRIM(cover_alt)) > 0))`,
  );
};

exports.down = async (knex) => {
  await knex.raw(
    `ALTER TABLE provider_profiles
       DROP CHECK provider_profiles_cover_alt_check,
       DROP COLUMN cover_alt,
       DROP COLUMN cover_url`,
  );
  await knex.raw(
    `ALTER TABLE services
       DROP CHECK services_image_alt_check,
       DROP COLUMN image_alt,
       DROP COLUMN image_url`,
  );
};
