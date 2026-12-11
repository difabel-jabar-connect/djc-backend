// Migrasi ke alur pembayaran lewat platform dengan mock payment gateway (docs/payment-flow.md §4).
// Mengubah status/kolom bookings, menghapus provider_payment_accounts, dan membuat 10 tabel baru.

exports.up = async (knex) => {
  // 1. Pemetaan data lama agar lolos constraint baru.
  await knex.raw(`
    UPDATE bookings
    SET status = 'cancelled',
        cancelled_by = 'system',
        status_reason = 'Dibatalkan saat migrasi ke alur pembayaran baru'
    WHERE status IN ('requested', 'accepted')
  `);

  await knex.raw(`
    UPDATE bookings
    SET status = 'cancelled',
        cancelled_by = 'provider'
    WHERE status = 'rejected'
  `);

  // 2. Hapus CHECK dan kolom pembayaran langsung yang lama.
  await knex.raw(`
    ALTER TABLE bookings
      DROP CHECK bookings_status_reason_check,
      DROP CHECK bookings_cancelled_by_check,
      DROP CHECK bookings_paid_at_check,
      DROP COLUMN paid_at,
      DROP COLUMN payment_status,
      DROP COLUMN payment_method
  `);

  // 3. Perbarui ENUM status bookings dan riwayat status (gabungan status lama dan baru).
  await knex.raw(`
    ALTER TABLE bookings
      MODIFY status ENUM(
        'pending_payment', 'paid', 'in_progress', 'completed', 'expired', 'cancelled', 'refunded'
      ) NOT NULL DEFAULT 'pending_payment'
  `);

  await knex.raw(`
    ALTER TABLE booking_status_history
      MODIFY from_status ENUM(
        'requested', 'accepted', 'rejected',
        'pending_payment', 'paid', 'in_progress', 'completed', 'expired', 'cancelled', 'refunded'
      ) NULL,
      MODIFY to_status ENUM(
        'requested', 'accepted', 'rejected',
        'pending_payment', 'paid', 'in_progress', 'completed', 'expired', 'cancelled', 'refunded'
      ) NOT NULL
  `);

  // 4. Tambah kolom harga, komisi, dan penanda waktu alur baru pada bookings.
  await knex.raw(`
    ALTER TABLE bookings
      ADD COLUMN price_total BIGINT NULL AFTER final_total,
      ADD COLUMN commission_amount BIGINT NULL AFTER price_total,
      ADD COLUMN payment_due_at DATETIME(6) NULL AFTER status_reason,
      ADD COLUMN paid_at DATETIME(6) NULL AFTER payment_due_at,
      ADD COLUMN provider_done_at DATETIME(6) NULL AFTER paid_at,
      ADD COLUMN confirm_due_at DATETIME(6) NULL AFTER provider_done_at,
      ADD COLUMN completed_at DATETIME(6) NULL AFTER confirm_due_at,
      ADD COLUMN refunded_at DATETIME(6) NULL AFTER completed_at
  `);

  await knex.raw(`
    UPDATE bookings
    SET price_total = estimated_total,
        commission_amount = ROUND(estimated_total * 0.1)
  `);

  await knex.raw(`
    ALTER TABLE bookings
      MODIFY price_total BIGINT NOT NULL,
      MODIFY commission_amount BIGINT NOT NULL,
      ADD KEY bookings_status_payment_due_index (status, payment_due_at),
      ADD KEY bookings_status_confirm_due_index (status, confirm_due_at)
  `);

  // 5. Pasang CHECK baru pada bookings.
  await knex.raw(`
    ALTER TABLE bookings
      ADD CONSTRAINT bookings_cancelled_by_check
        CHECK ((status IN ('cancelled', 'refunded')) = (cancelled_by IS NOT NULL)),
      ADD CONSTRAINT bookings_status_reason_check CHECK (
        status_reason IS NOT NULL
        OR NOT (
          status IN ('cancelled', 'refunded')
          AND cancelled_by IN ('provider', 'admin', 'system')
        )
      ),
      ADD CONSTRAINT bookings_commission_check
        CHECK (commission_amount >= 0 AND commission_amount <= price_total)
  `);

  // 6. Hapus tabel rekening pembayaran langsung lama.
  await knex.raw('DROP TABLE provider_payment_accounts');

  // 7. Buat 10 tabel baru (urutan memenuhi ketergantungan FK).
  await knex.raw(`
    CREATE TABLE payments (
      id                 CHAR(36)     NOT NULL,
      booking_id         CHAR(36)     NOT NULL,
      gateway            VARCHAR(20)  NOT NULL,
      gateway_invoice_id VARCHAR(64)  NOT NULL,
      amount             BIGINT       NOT NULL,
      status             ENUM('pending', 'succeeded', 'failed', 'expired', 'refunded') NOT NULL,
      pay_url            VARCHAR(500) NOT NULL,
      expires_at         DATETIME(6)  NOT NULL,
      paid_at            DATETIME(6)  NULL,
      refunded_at        DATETIME(6)  NULL,
      created_at         DATETIME(6)  NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
      updated_at         DATETIME(6)  NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
      PRIMARY KEY (id),
      UNIQUE KEY payments_gateway_invoice_id_unique (gateway_invoice_id),
      KEY payments_booking_status_index (booking_id, status),
      CONSTRAINT payments_booking_id_foreign
        FOREIGN KEY (booking_id) REFERENCES bookings (id),
      CONSTRAINT payments_amount_check CHECK (amount > 0)
    ) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci
  `);

  await knex.raw(`
    CREATE TABLE gateway_events (
      event_id     VARCHAR(64) NOT NULL,
      type         VARCHAR(40) NOT NULL,
      payload      JSON        NOT NULL,
      result       VARCHAR(40) NOT NULL,
      processed_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
      PRIMARY KEY (event_id)
    ) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci
  `);

  await knex.raw(`
    CREATE TABLE provider_bank_accounts (
      id                       CHAR(36)     NOT NULL,
      provider_id              CHAR(36)     NOT NULL,
      bank_code                VARCHAR(20)  NOT NULL,
      account_number_encrypted TEXT         NOT NULL,
      account_last4            CHAR(4)      NOT NULL,
      holder_name              VARCHAR(100) NOT NULL,
      status                   ENUM('pending_otp', 'active', 'replaced', 'cancelled') NOT NULL,
      usable_from              DATETIME(6)  NULL,
      activated_at             DATETIME(6)  NULL,
      created_at               DATETIME(6)  NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
      updated_at               DATETIME(6)  NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
      PRIMARY KEY (id),
      KEY provider_bank_accounts_provider_status_index (provider_id, status),
      CONSTRAINT provider_bank_accounts_provider_id_foreign
        FOREIGN KEY (provider_id) REFERENCES provider_profiles (id)
    ) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci
  `);

  await knex.raw(`
    CREATE TABLE bank_account_otps (
      id              CHAR(36)    NOT NULL,
      bank_account_id CHAR(36)    NOT NULL,
      code_hash       CHAR(64)    NOT NULL,
      expires_at      DATETIME(6) NOT NULL,
      attempts        TINYINT     NOT NULL DEFAULT 0,
      consumed_at     DATETIME(6) NULL,
      created_at      DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
      PRIMARY KEY (id),
      KEY bank_account_otps_bank_account_index (bank_account_id),
      CONSTRAINT bank_account_otps_bank_account_id_foreign
        FOREIGN KEY (bank_account_id) REFERENCES provider_bank_accounts (id)
    ) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci
  `);

  await knex.raw(`
    CREATE TABLE payouts (
      id                  CHAR(36)     NOT NULL,
      provider_id         CHAR(36)     NOT NULL,
      idempotency_key     VARCHAR(80)  NOT NULL,
      source              ENUM('manual', 'scheduled') NOT NULL,
      amount              BIGINT       NOT NULL,
      fee                 BIGINT       NOT NULL,
      net_amount          BIGINT       NOT NULL,
      bank_account_id     CHAR(36)     NOT NULL,
      status              ENUM('requested', 'processing', 'succeeded', 'failed') NOT NULL,
      gateway_transfer_id VARCHAR(64)  NULL,
      failure_reason      VARCHAR(255) NULL,
      flagged_at          DATETIME(6)  NULL,
      requested_at        DATETIME(6)  NOT NULL,
      completed_at        DATETIME(6)  NULL,
      created_at          DATETIME(6)  NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
      updated_at          DATETIME(6)  NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
      PRIMARY KEY (id),
      UNIQUE KEY payouts_provider_idempotency_unique (provider_id, idempotency_key),
      KEY payouts_status_requested_index (status, requested_at),
      KEY payouts_bank_account_index (bank_account_id),
      CONSTRAINT payouts_provider_id_foreign
        FOREIGN KEY (provider_id) REFERENCES provider_profiles (id),
      CONSTRAINT payouts_bank_account_id_foreign
        FOREIGN KEY (bank_account_id) REFERENCES provider_bank_accounts (id),
      CONSTRAINT payouts_amount_check
        CHECK (amount > 0 AND fee >= 0 AND net_amount = amount - fee AND net_amount > 0)
    ) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci
  `);

  await knex.raw(`
    CREATE TABLE ledger_entries (
      id           CHAR(36)     NOT NULL,
      provider_id  CHAR(36)     NOT NULL,
      booking_id   CHAR(36)     NULL,
      payout_id    CHAR(36)     NULL,
      type         ENUM('earning', 'commission', 'payout', 'payout_reversal', 'refund_clawback') NOT NULL,
      amount       BIGINT       NOT NULL,
      available_at DATETIME(6)  NOT NULL,
      dedupe_key   VARCHAR(80)  NULL,
      note         VARCHAR(255) NULL,
      created_at   DATETIME(6)  NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
      PRIMARY KEY (id),
      UNIQUE KEY ledger_entries_dedupe_key_unique (dedupe_key),
      KEY ledger_entries_provider_available_index (provider_id, available_at),
      KEY ledger_entries_booking_index (booking_id),
      KEY ledger_entries_payout_index (payout_id),
      CONSTRAINT ledger_entries_provider_id_foreign
        FOREIGN KEY (provider_id) REFERENCES provider_profiles (id),
      CONSTRAINT ledger_entries_booking_id_foreign
        FOREIGN KEY (booking_id) REFERENCES bookings (id),
      CONSTRAINT ledger_entries_payout_id_foreign
        FOREIGN KEY (payout_id) REFERENCES payouts (id)
    ) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci
  `);

  await knex.raw(`
    CREATE TABLE app_clock (
      id         TINYINT     NOT NULL,
      offset_ms  BIGINT      NOT NULL DEFAULT 0,
      updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
      PRIMARY KEY (id),
      CONSTRAINT app_clock_id_check CHECK (id = 1)
    ) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci
  `);

  await knex.raw(`
    CREATE TABLE mock_gateway_invoices (
      id         VARCHAR(64)  NOT NULL,
      reference  VARCHAR(64)  NOT NULL,
      amount     BIGINT       NOT NULL,
      status     ENUM('open', 'paid', 'failed', 'expired', 'refunded') NOT NULL,
      expires_at DATETIME(6)  NOT NULL,
      return_url VARCHAR(500) NOT NULL,
      created_at DATETIME(6)  NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
      updated_at DATETIME(6)  NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
      PRIMARY KEY (id)
    ) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci
  `);

  await knex.raw(`
    CREATE TABLE mock_gateway_transfers (
      id            VARCHAR(64) NOT NULL,
      reference     VARCHAR(64) NOT NULL,
      amount        BIGINT      NOT NULL,
      bank_code     VARCHAR(20) NOT NULL,
      account_last4 CHAR(4)     NOT NULL,
      status        ENUM('processing', 'succeeded', 'failed') NOT NULL,
      force_outcome ENUM('succeeded', 'failed') NULL,
      created_at    DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
      updated_at    DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
      PRIMARY KEY (id)
    ) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci
  `);

  await knex.raw(`
    CREATE TABLE mock_gateway_settings (
      id                    TINYINT NOT NULL,
      next_transfer_outcome ENUM('succeeded', 'failed') NULL,
      PRIMARY KEY (id),
      CONSTRAINT mock_gateway_settings_id_check CHECK (id = 1)
    ) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci
  `);

  await knex.raw('INSERT INTO app_clock (id, offset_ms) VALUES (1, 0)');
  await knex.raw('INSERT INTO mock_gateway_settings (id, next_transfer_outcome) VALUES (1, NULL)');
};

exports.down = async (knex) => {
  // Hapus 10 tabel baru dengan urutan aman terhadap FK.
  await knex.raw('DROP TABLE IF EXISTS mock_gateway_settings');
  await knex.raw('DROP TABLE IF EXISTS mock_gateway_transfers');
  await knex.raw('DROP TABLE IF EXISTS mock_gateway_invoices');
  await knex.raw('DROP TABLE IF EXISTS app_clock');
  await knex.raw('DROP TABLE IF EXISTS ledger_entries');
  await knex.raw('DROP TABLE IF EXISTS payouts');
  await knex.raw('DROP TABLE IF EXISTS bank_account_otps');
  await knex.raw('DROP TABLE IF EXISTS provider_bank_accounts');
  await knex.raw('DROP TABLE IF EXISTS gateway_events');
  await knex.raw('DROP TABLE IF EXISTS payments');

  // Buat ulang provider_payment_accounts persis seperti migrasi 20261127000200.
  await knex.raw(`
    CREATE TABLE provider_payment_accounts (
      id             CHAR(36)     NOT NULL,
      provider_id    CHAR(36)     NOT NULL,
      type           ENUM('bank', 'ewallet', 'qris') NOT NULL,
      provider_name  VARCHAR(50)  NOT NULL,
      account_number VARCHAR(40)  NULL,
      account_holder VARCHAR(100) NULL,
      qris_image_url VARCHAR(500) NULL,
      created_at     DATETIME(6)  NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
      updated_at     DATETIME(6)  NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
      PRIMARY KEY (id),
      KEY provider_payment_accounts_provider_index (provider_id, type),
      CONSTRAINT provider_payment_accounts_provider_id_foreign
        FOREIGN KEY (provider_id) REFERENCES provider_profiles (id) ON DELETE CASCADE,
      CONSTRAINT provider_payment_accounts_name_check
        CHECK (CHAR_LENGTH(TRIM(provider_name)) >= 2),
      CONSTRAINT provider_payment_accounts_fields_check CHECK (
        (type = 'qris' AND qris_image_url IS NOT NULL
          AND account_number IS NULL)
        OR (type <> 'qris' AND qris_image_url IS NULL
          AND account_number IS NOT NULL AND account_holder IS NOT NULL)
      )
    ) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci
  `);

  // Hapus constraint/index baru dan perluas ENUM sementara untuk memetakan status baru ke lama.
  await knex.raw(`
    ALTER TABLE bookings
      DROP CHECK bookings_commission_check,
      DROP CHECK bookings_status_reason_check,
      DROP CHECK bookings_cancelled_by_check,
      DROP INDEX bookings_status_payment_due_index,
      DROP INDEX bookings_status_confirm_due_index,
      MODIFY status ENUM(
        'requested', 'accepted', 'rejected',
        'pending_payment', 'paid', 'in_progress', 'completed', 'expired', 'cancelled', 'refunded'
      ) NOT NULL DEFAULT 'requested'
  `);

  await knex.raw(`
    UPDATE bookings
    SET status = 'cancelled',
        cancelled_by = 'system',
        status_reason = COALESCE(status_reason, 'Dibatalkan saat rollback migrasi pembayaran')
    WHERE status IN ('pending_payment', 'expired')
  `);

  await knex.raw(`
    UPDATE bookings
    SET status = 'accepted',
        cancelled_by = NULL,
        status_reason = NULL
    WHERE status = 'paid'
  `);

  await knex.raw(`
    UPDATE bookings
    SET status = 'cancelled',
        cancelled_by = COALESCE(cancelled_by, 'system'),
        status_reason = COALESCE(status_reason, 'Dibatalkan saat rollback migrasi pembayaran')
    WHERE status = 'refunded'
  `);

  await knex.raw(`
    DELETE FROM booking_status_history
    WHERE from_status IN ('pending_payment', 'paid', 'expired', 'refunded')
       OR to_status IN ('pending_payment', 'paid', 'expired', 'refunded')
  `);

  await knex.raw(`
    ALTER TABLE booking_status_history
      MODIFY from_status ENUM('requested', 'accepted', 'in_progress', 'completed', 'rejected', 'cancelled') NULL,
      MODIFY to_status ENUM('requested', 'accepted', 'in_progress', 'completed', 'rejected', 'cancelled') NOT NULL
  `);

  await knex.raw(`
    ALTER TABLE bookings
      MODIFY status ENUM('requested', 'accepted', 'in_progress', 'completed', 'rejected', 'cancelled')
        NOT NULL DEFAULT 'requested',
      DROP COLUMN refunded_at,
      DROP COLUMN completed_at,
      DROP COLUMN confirm_due_at,
      DROP COLUMN provider_done_at,
      DROP COLUMN paid_at,
      DROP COLUMN payment_due_at,
      DROP COLUMN commission_amount,
      DROP COLUMN price_total
  `);

  await knex.raw(`
    ALTER TABLE bookings
      ADD COLUMN payment_method ENUM('cod', 'transfer', 'qris') NOT NULL DEFAULT 'cod'
        AFTER final_total,
      ADD COLUMN payment_status ENUM('unpaid', 'paid') NOT NULL DEFAULT 'unpaid'
        AFTER payment_method,
      ADD COLUMN paid_at DATETIME(6) NULL AFTER payment_status,
      ADD CONSTRAINT bookings_cancelled_by_check CHECK (
        (status = 'cancelled' AND cancelled_by IS NOT NULL)
        OR (status <> 'cancelled' AND cancelled_by IS NULL)
      ),
      ADD CONSTRAINT bookings_status_reason_check CHECK (
        status_reason IS NOT NULL
        OR NOT (status = 'rejected' OR (status = 'cancelled' AND cancelled_by IN ('provider', 'admin', 'system')))
      ),
      ADD CONSTRAINT bookings_paid_at_check
        CHECK ((payment_status = 'paid') = (paid_at IS NOT NULL))
  `);
};
