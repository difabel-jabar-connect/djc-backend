// admin_actions: tambah aksi `refund_booking` dan target_type `booking` untuk
// refund sengketa oleh admin (docs/payment-flow.md §3, §8), beserta CHECK catatan wajib.

const ACTIONS = [
  'verify_provider',
  'reject_provider',
  'view_provider_nik',
  'hide_review',
  'unhide_review',
  'suspend_user',
  'activate_user',
  'create_category',
  'update_category',
  'create_provider',
];

const TARGET_TYPES = ['user', 'provider_profile', 'review', 'category'];

const enumOf = (values) => `ENUM(${values.map((value) => `'${value}'`).join(', ')})`;

exports.up = async (knex) => {
  await knex.raw(
    `ALTER TABLE admin_actions
       MODIFY action ${enumOf([...ACTIONS, 'refund_booking'])} NOT NULL,
       MODIFY target_type ${enumOf([...TARGET_TYPES, 'booking'])} NOT NULL`,
  );
  await knex.raw(
    `ALTER TABLE admin_actions
       ADD CONSTRAINT admin_actions_refund_note_check
         CHECK (action <> 'refund_booking' OR (note IS NOT NULL AND CHAR_LENGTH(TRIM(note)) >= 10))`,
  );
};

exports.down = async (knex) => {
  await knex.raw('ALTER TABLE admin_actions DROP CHECK admin_actions_refund_note_check');
  await knex.raw(
    `DELETE FROM admin_actions WHERE action = 'refund_booking' OR target_type = 'booking'`,
  );
  await knex.raw(
    `ALTER TABLE admin_actions
       MODIFY action ${enumOf(ACTIONS)} NOT NULL,
       MODIFY target_type ${enumOf(TARGET_TYPES)} NOT NULL`,
  );
};
