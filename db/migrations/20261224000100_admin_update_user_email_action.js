// admin_actions: tambah aksi `update_user_email` (admin memperbaiki email akun yang salah
// ketik, mis. akun mitra penyedia yang dibuat admin sehingga OTP rekening tidak sampai).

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
  'refund_booking',
];

const enumOf = (values) => `ENUM(${values.map((value) => `'${value}'`).join(', ')})`;

exports.up = (knex) =>
  knex.raw(
    `ALTER TABLE admin_actions MODIFY action ${enumOf([...ACTIONS, 'update_user_email'])} NOT NULL`,
  );

exports.down = async (knex) => {
  await knex.raw(`DELETE FROM admin_actions WHERE action = 'update_user_email'`);
  await knex.raw(`ALTER TABLE admin_actions MODIFY action ${enumOf(ACTIONS)} NOT NULL`);
};
