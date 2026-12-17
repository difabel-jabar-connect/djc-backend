# Alur Booking & Payment (Dummy, Mock Payment Gateway): spesifikasi teknis backend

Status: disetujui 10 Des 2026. Dokumen ini adalah acuan implementasi. Dasar: dokumen "Alur BE" dan "Alur FE:
Booking & Payment (Dummy)" (30 Nov 2026). Keputusan produk: pesanan dibayar dulu tanpa langkah terima/tolak penyedia,
pembayaran langsung ke penyedia (COD/Transfer/QRIS) dihapus, harga "mulai dari"/"per jam" dibayar sebesar estimasi di muka
dan itu menjadi total final.

Prinsip: backend memegang semua keputusan status dan uang. Frontend hanya menampilkan data dan mengirim aksi.

---

## 1. Konstanta (env, nilai default untuk dummy)

| Env                        | Default                                                       | Arti                                                                                           |
| -------------------------- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `PAYMENT_GATEWAY`          | `mock`                                                        | Implementasi gateway. Saat ini hanya `mock`. Production menolak start bila `mock` (lihat §10). |
| `MOCK_GATEWAY_SECRET`      | fallback ke `JWT_SECRET` di dev/test                          | Kunci HMAC tanda tangan notifikasi mock                                                        |
| `MOCK_GATEWAY_WEBHOOK_URL` | `http://localhost:${PORT}/api/v1/payments/webhook`            | Tujuan notifikasi mock                                                                         |
| `MOCK_TRANSFER_DELAY_MS`   | `3000`                                                        | Jeda sebelum transfer pencairan mock dianggap selesai                                          |
| `DEV_SIMULATION`           | `true` bila `NODE_ENV` bukan `production`, selain itu `false` | Memasang `/api/v1/dev/sim/*`                                                                   |
| `COMMISSION_BP`            | `1000`                                                        | Komisi platform dalam basis poin (1000 = 10%)                                                  |
| `PAYMENT_WINDOW_MINUTES`   | `30`                                                          | Batas bayar sejak pesanan dibuat                                                               |
| `CONFIRM_WINDOW_HOURS`     | `24`                                                          | Batas konfirmasi pelanggan sejak penyedia menandai selesai                                     |
| `HOLD_DAYS`                | `3`                                                           | Masa tahan pendapatan sejak pesanan selesai                                                    |
| `PAYOUT_MIN`               | `50000`                                                       | Minimal pencairan                                                                              |
| `PAYOUT_FEE`               | `2500`                                                        | Biaya pencairan                                                                                |
| `BANK_COOLDOWN_HOURS`      | `24`                                                          | Masa tunggu rekening baru/ganti sebelum bisa dipakai                                           |
| `PAYOUT_STUCK_MINUTES`     | `30`                                                          | Pencairan di `requested`/`processing` lebih lama dari ini ditandai                             |
| `JOBS_INTERVAL_SECONDS`    | `60`                                                          | Selang penjadwal job (0 = mati, dipakai test)                                                  |

Semua nominal adalah bilangan bulat rupiah (`BIGINT`), tanpa desimal. Komisi = `Math.round(total * COMMISSION_BP / 10000)`.
Contoh: total 150.000 → komisi 15.000 → pendapatan bersih 135.000. Pencairan 135.000 → diterima 132.500.

## 2. Jam aplikasi (`src/services/clock.js`)

- `createClock({ repository })` → `{ now(), offsetMs(), advance(ms), reset(), load() }`.
- `now()` = `new Date(Date.now() + offsetMs)`. Offset disimpan di tabel `app_clock` (1 baris, `id = 1`), dimuat saat start
  (`load()`), dan diubah hanya lewat simulasi dev. Di production offset selalu 0 dan `advance` melempar error.
- **Semua** keputusan waktu baru (batas bayar, batas konfirmasi, tanggal bisa dicairkan, job, cooldown rekening, kedaluwarsa
  OTP) memakai `clock.now()` yang dikirim sebagai parameter ke SQL, **bukan** `CURRENT_TIMESTAMP`/`NOW()` di SQL.
  Waktu catatan transaksi juga memakai `clock.now()`: `bookings.created_at`, riwayat status, ulasan, `ledger_entries`,
  `payments`, pencairan, dan pesan chat. Yang masih memakai default database: `updated_at`, `admin_actions`, dan
  `users.created_at` (beda hanya terlihat di development saat jam aplikasi dimajukan).
- `createApp({ now })` yang sudah ada tetap dipakai test. Di runtime, `now = clock.now`.

## 3. Status pesanan

`bookings.status` ENUM baru: `pending_payment`, `paid`, `in_progress`, `completed`, `expired`, `cancelled`, `refunded`.
`booking_status_history.from_status/to_status` ENUM = gabungan status lama dan baru (riwayat lama tetap sah):
`requested`, `accepted`, `rejected`, `pending_payment`, `paid`, `in_progress`, `completed`, `expired`, `cancelled`, `refunded`.

Transisi sah (selain ini → `409 INVALID_TRANSITION`):

| Dari                                   | Ke                     | Pemicu                                                                                                                         | Efek                                                                                                                    |
| -------------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| (baru)                                 | `pending_payment`      | `POST /bookings` (customer)                                                                                                    | `payment_due_at = now + PAYMENT_WINDOW_MINUTES`, harga & komisi disimpan                                                |
| `pending_payment`                      | `paid`                 | webhook `invoice.paid`                                                                                                         | `paid_at = now`, payment `succeeded`                                                                                    |
| `pending_payment`                      | `expired`              | webhook `invoice.failed`/`invoice.expired`, atau job kedaluwarsa (`payment_due_at <= now`)                                     | payment pending → `failed`/`expired`, jadwal dilepas                                                                    |
| `pending_payment`                      | `cancelled`            | customer batal                                                                                                                 | payment pending → `expired`                                                                                             |
| `paid`                                 | `in_progress`          | provider **Mulai** (paling cepat di tanggal jadwal, WIB)                                                                       | –                                                                                                                       |
| `in_progress`                          | (tetap)                | provider **Selesai**                                                                                                           | `provider_done_at = now`, `confirm_due_at = now + CONFIRM_WINDOW_HOURS`; tidak ada baris riwayat (status tidak berubah) |
| `in_progress`                          | `completed`            | customer **Konfirmasi selesai** (hanya bila `provider_done_at` terisi), atau job konfirmasi otomatis (`confirm_due_at <= now`) | `completed_at = now`, `final_total = price_total`, 2 baris ledger (§6)                                                  |
| `paid`                                 | `refunded`             | customer batal, atau provider batal (alasan ≥ 10 karakter)                                                                     | refund penuh lewat gateway, tidak ada ledger                                                                            |
| `in_progress`                          | `refunded`             | provider batal sebelum menandai Selesai (alasan ≥ 10)                                                                          | refund penuh, tidak ada ledger                                                                                          |
| `completed`                            | `refunded`             | admin refund sengketa (alasan ≥ 10)                                                                                            | refund penuh + ledger `refund_clawback` (§6)                                                                            |
| `paid`/`in_progress`/`pending_payment` | `refunded`/`cancelled` | admin suspend akun pelanggan/penyedia                                                                                          | `pending_payment` → `cancelled`; lainnya → `refunded`                                                                   |

`cancelled_by` (`customer`/`provider`/`admin`/`system`) diisi untuk `cancelled` dan `refunded`. `status_reason` wajib bila
`cancelled_by` ∈ {`provider`, `admin`, `system`}.

Status yang **memegang jadwal** (cek bentrok saat pesan): `paid`, `in_progress`, dan `pending_payment` yang
`payment_due_at > now`. Bentrok dengan pesanan pelanggan sendiri → `409 CONFLICT` "Anda sudah punya pesanan aktif…";
dengan pesanan orang lain → `409 CONFLICT` "Jam ini sudah terisi…".

Kontak & alamat lawan transaksi terbuka saat `paid` dan `in_progress` (menggantikan `accepted`/`in_progress`). Nama lengkap
pelanggan untuk penyedia: terbuka bila pesanan pernah `paid` (riwayat `to_status = 'paid'`), selain itu nama depan + inisial.
Chat terbuka saat `paid` dan `in_progress`; catatan disabilitas terlihat saat `paid`, `in_progress`, `completed`.

## 4. Skema (satu migrasi baru `db/migrations/20261210000100_payment_gateway_flow.js`)

Migrasi lama **tidak diubah**. Migrasi baru, berurutan:

1. Data lama di `bookings` dipetakan supaya lolos constraint baru: `requested`/`accepted` → `cancelled`
   (`cancelled_by = 'system'`, `status_reason = 'Dibatalkan saat migrasi ke alur pembayaran baru'`), `rejected` → `cancelled`
   (`cancelled_by = 'provider'`, alasan lama dipertahankan). `in_progress`/`completed`/`cancelled` tetap.
2. Drop CHECK yang menyebut status/kolom lama (`bookings_status_reason_check`, `bookings_cancelled_by_check`,
   `bookings_paid_at_check`), drop kolom `payment_method`, `payment_status`, `paid_at` lama.
3. Ubah ENUM `bookings.status` (default `pending_payment`) dan ENUM riwayat (gabungan).
4. Tambah kolom `bookings`: `price_total BIGINT NULL`, `commission_amount BIGINT NULL`, `payment_due_at DATETIME(6) NULL`,
   `paid_at DATETIME(6) NULL`, `provider_done_at DATETIME(6) NULL`, `confirm_due_at DATETIME(6) NULL`,
   `completed_at DATETIME(6) NULL`, `refunded_at DATETIME(6) NULL`; isi `price_total = estimated_total`,
   `commission_amount = ROUND(estimated_total * 0.1)` untuk baris lama; lalu `price_total`/`commission_amount` NOT NULL.
   Index `(status, payment_due_at)` dan `(status, confirm_due_at)`.
5. CHECK baru: `bookings_cancelled_by_check` → `(status IN ('cancelled','refunded')) = (cancelled_by IS NOT NULL)`;
   `bookings_status_reason_check` → `status_reason IS NOT NULL OR NOT (status IN ('cancelled','refunded') AND cancelled_by IN ('provider','admin','system'))`;
   `bookings_commission_check` → `commission_amount >= 0 AND commission_amount <= price_total`.
6. Drop tabel `provider_payment_accounts`.
7. Tabel baru (semua `ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`, id `CHAR(36)` UUID kecuali disebut):

| Tabel                    | Kolom                                                                                                                                                                                                                                                                                                                                                                                                                                  | Kunci & aturan                                                                                                                                                                                                       |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `payments`               | `id`, `booking_id` FK, `gateway` VARCHAR(20), `gateway_invoice_id` VARCHAR(64), `amount` BIGINT, `status` ENUM(`pending`,`succeeded`,`failed`,`expired`,`refunded`), `pay_url` VARCHAR(500), `expires_at` DATETIME(6), `paid_at` DATETIME(6) NULL, `refunded_at` DATETIME(6) NULL, `created_at`, `updated_at`                                                                                                                          | UNIQUE `gateway_invoice_id`; INDEX `(booking_id, status)`; CHECK `amount > 0`                                                                                                                                        |
| `gateway_events`         | `event_id` VARCHAR(64) PK, `type` VARCHAR(40), `payload` JSON, `result` VARCHAR(40), `processed_at` DATETIME(6)                                                                                                                                                                                                                                                                                                                        | PK = idempotensi notifikasi                                                                                                                                                                                          |
| `ledger_entries`         | `id`, `provider_id` FK `provider_profiles`, `booking_id` FK NULL, `payout_id` FK NULL, `type` ENUM(`earning`,`commission`,`payout`,`payout_reversal`,`refund_clawback`), `amount` BIGINT (bertanda), `available_at` DATETIME(6), `note` VARCHAR(255) NULL, `created_at`                                                                                                                                                                | INDEX `(provider_id, available_at)`; UNIQUE `(booking_id, type)` untuk `earning`/`commission`/`refund_clawback` lewat kolom bantu `dedupe_key` VARCHAR(80) NULL UNIQUE; **tidak ada UPDATE/DELETE** di kode aplikasi |
| `payouts`                | `id`, `provider_id` FK, `idempotency_key` VARCHAR(80), `source` ENUM(`manual`,`scheduled`), `amount` BIGINT, `fee` BIGINT, `net_amount` BIGINT, `bank_account_id` FK, `status` ENUM(`requested`,`processing`,`succeeded`,`failed`), `gateway_transfer_id` VARCHAR(64) NULL, `failure_reason` VARCHAR(255) NULL, `flagged_at` DATETIME(6) NULL, `requested_at` DATETIME(6), `completed_at` DATETIME(6) NULL, `created_at`, `updated_at` | UNIQUE `(provider_id, idempotency_key)`; CHECK `net_amount = amount - fee AND net_amount > 0`                                                                                                                        |
| `provider_bank_accounts` | `id`, `provider_id` FK, `bank_code` VARCHAR(20), `account_number_encrypted` TEXT, `account_last4` CHAR(4), `holder_name` VARCHAR(100), `status` ENUM(`pending_otp`,`active`,`replaced`,`cancelled`), `usable_from` DATETIME(6) NULL, `activated_at` DATETIME(6) NULL, `created_at`, `updated_at`                                                                                                                                       | INDEX `(provider_id, status)`; paling banyak 1 `active` dan 1 `pending_otp` per penyedia (ditegakkan di transaksi)                                                                                                   |
| `bank_account_otps`      | `id`, `bank_account_id` FK, `code_hash` CHAR(64), `expires_at` DATETIME(6), `attempts` TINYINT DEFAULT 0, `consumed_at` DATETIME(6) NULL, `created_at`                                                                                                                                                                                                                                                                                 | –                                                                                                                                                                                                                    |
| `app_clock`              | `id` TINYINT PK (=1), `offset_ms` BIGINT DEFAULT 0, `updated_at`                                                                                                                                                                                                                                                                                                                                                                       | baris id 1 dibuat oleh migrasi                                                                                                                                                                                       |
| `mock_gateway_invoices`  | `id` VARCHAR(64) PK, `reference` VARCHAR(64), `amount` BIGINT, `status` ENUM(`open`,`paid`,`failed`,`expired`,`refunded`), `expires_at`, `return_url` VARCHAR(500), `created_at`, `updated_at`                                                                                                                                                                                                                                         | milik mock saja                                                                                                                                                                                                      |
| `mock_gateway_transfers` | `id` VARCHAR(64) PK, `reference` VARCHAR(64), `amount` BIGINT, `bank_code`, `account_last4`, `status` ENUM(`processing`,`succeeded`,`failed`), `force_outcome` ENUM(`succeeded`,`failed`) NULL, `created_at`, `updated_at`                                                                                                                                                                                                             | –                                                                                                                                                                                                                    |
| `mock_gateway_settings`  | `id` TINYINT PK (=1), `next_transfer_outcome` ENUM(`succeeded`,`failed`) NULL                                                                                                                                                                                                                                                                                                                                                          | –                                                                                                                                                                                                                    |

Migrasi `down` menghapus tabel baru, mengembalikan kolom pembayaran lama dan `provider_payment_accounts` (kosong), dan
memetakan status baru ke lama (`pending_payment`/`expired` → `cancelled`, `paid` → `accepted`, `refunded` → `cancelled`).

## 5. Gateway (`src/payments/`)

- `gateway.js`: `createGateway({ env, ... })` memilih implementasi. Antarmuka (semua async):
  `createInvoice({ reference, amount, expiresAt, returnUrl })` → `{ invoiceId, payUrl }`;
  `expireInvoice(invoiceId)`; `refund({ invoiceId, amount })` → `{ refundId }` (mock: sinkron berhasil);
  `createTransfer({ reference, amount, bankCode, accountLast4 })` → `{ transferId }`;
  `verifySignature(rawBody, signatureHeader)` → boolean.
- `mockGateway.js`: menyimpan tagihan/transfer di tabel `mock_gateway_*`, **tidak pernah** menyentuh `bookings`,
  `payments`, `payouts`, atau `ledger_entries`. Notifikasi dikirim lewat fungsi `notify(event)` yang bisa diganti di test;
  default `fetch` POST ke `MOCK_GATEWAY_WEBHOOK_URL` dengan body JSON dan header `X-Mock-Signature` =
  hex HMAC-SHA256(`MOCK_GATEWAY_SECRET`, body persis yang dikirim).
- Bentuk notifikasi: `{ "event_id": "evt_<uuid>", "type": "invoice.paid" | "invoice.failed" | "invoice.expired" |
"transfer.succeeded" | "transfer.failed", "invoice_id"?: string, "transfer_id"?: string, "amount": number,
"occurred_at": ISO string, "failure_reason"?: string }`.
- Halaman bayar palsu (hanya saat `PAYMENT_GATEWAY=mock` dan bukan production, atau production dengan `ALLOW_MOCK_PAYMENT=true` untuk demo), di luar `/api/v1`:
  `GET /mock-gateway/pay/:invoiceId` → HTML sederhana berbahasa Indonesia (nominal Rupiah, kode referensi, tombol
  **Bayar sukses**, **Gagal**, **Kedaluwarsa**, centang **Kirim notifikasi dua kali**). Form `POST /mock-gateway/pay/:invoiceId`
  (`outcome`, `duplicate`) → ubah status tagihan, kirim notifikasi (dua kali dengan `event_id` sama bila dicentang),
  lalu `303` ke `return_url`. Tagihan bukan `open` → halaman info "Tagihan ini sudah diproses".
- Transfer: `createTransfer` menyimpan `processing`, lalu setelah `MOCK_TRANSFER_DELAY_MS` (timer; di test bisa
  dipanggil manual lewat `settleTransfer(id)`) menentukan hasil: `force_outcome` transfer itu, atau `next_transfer_outcome`
  (dipakai sekali lalu dikosongkan), atau `succeeded`; lalu mengirim `transfer.succeeded`/`transfer.failed`.

## 6. Pendapatan (ledger)

Saat pesanan `completed` (transaksi yang sama): `earning` +`price_total` dan `commission` −`commission_amount`, keduanya
`available_at = completed_at + HOLD_DAYS`, `dedupe_key = '<booking_id>:earning'`/`':commission'`.
Admin refund setelah selesai: `refund_clawback` −(`price_total` − `commission_amount`), `available_at = now`,
`dedupe_key = '<booking_id>:clawback'`.
Pencairan dibuat: `payout` −`amount`, `available_at = now`. Pencairan gagal: `payout_reversal` +`amount`, `available_at = now`.

Ringkasan (dihitung, tidak disimpan):

- **Tertahan** = Σ `amount` entri `earning`/`commission` dengan `available_at > now`.
- **Siap dicairkan** = Σ `amount` semua entri dengan `available_at <= now` (boleh negatif).
- **Sedang diproses** = Σ `payouts.amount` status `requested`/`processing`.
- **Sudah dicairkan** = Σ `payouts.amount` status `succeeded`.

## 7. Pencairan & rekening

`POST /provider/payouts` (header wajib `Idempotency-Key`, 8–80 karakter; body `{ amount? }`). Dalam satu transaksi:

1. Payout dengan `(provider_id, idempotency_key)` sudah ada → kembalikan payout itu (`200`), tanpa membuat baru.
2. Kunci `provider_profiles` baris penyedia (`FOR UPDATE`), hitung **Siap dicairkan** saat itu.
3. Tolak (`422 PAYOUT_REJECTED`, `details: [{ reason, ... }]`) dengan `reason` pertama yang berlaku:
   `NO_BANK_ACCOUNT` (tidak ada rekening `active`), `BANK_ACCOUNT_COOLDOWN` (+`usable_from`), `NEGATIVE_BALANCE`
   (+`amount` minusnya), `BELOW_MINIMUM` (+`minimum`), `EXCEEDS_AVAILABLE` (+`available`). Jumlah default = seluruh Siap dicairkan.
4. Simpan payout `requested` + ledger `payout`. Commit.
5. Di luar transaksi: `gateway.createTransfer({ reference: payout.id, amount: net_amount, ... })` → payout `processing`
   - `gateway_transfer_id`. Bila panggilan gateway gagal, payout tetap `requested` (job macet akan menandainya).

Notifikasi `transfer.succeeded` → payout `succeeded`, `completed_at`. `transfer.failed` → payout `failed`,
`failure_reason`, + ledger `payout_reversal`. Keduanya idempoten lewat `gateway_events` dan cek status payout.

Rekening: `POST /provider/bank-account` `{ bank_code, account_number, holder_name }` → rekening `pending_otp` (yang lama
`pending_otp` milik penyedia itu → `cancelled`), OTP 6 digit acak, hash HMAC-SHA256 (kunci turunan seperti `utils/nik.js`),
berlaku 10 menit, dikirim lewat mailer (tanpa SMTP di dev: ditulis ke log). `POST /provider/bank-account/verify-otp`
`{ code }` → maksimal 5 percobaan; benar → rekening `active`, `usable_from = now + BANK_COOLDOWN_HOURS`, rekening `active`
lama → `replaced`. `GET /provider/bank-account` → `{ active: {bank_code, bank_name, masked: '****1234', holder_name,
usable_from, usable_now}, pending: {...} | null }`. Bank yang diterima: `BCA`, `BNI`, `BRI`, `MANDIRI`, `BSI`, `CIMB`,
`PERMATA`, `BJB`. Nomor rekening 6–20 digit.

## 8. Endpoint

Booking (`/api/v1/bookings`), respons memakai bentuk booking yang ada ditambah:
`price: { total, commission?, net? }` (commission & net hanya untuk penyedia dan admin), `payment: { due_at, paid_at, refunded_at,
pay_url? }` (`pay_url` hanya untuk pelanggan saat `pending_payment` dan ada tagihan pending), `provider_done_at`,
`confirm_due_at`, `completed_at`, `allowed_actions: string[]`.

| Endpoint                                                                    | Peran             | Catatan                                                                                                                                                                                                                                                |
| --------------------------------------------------------------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `POST /bookings`                                                            | customer          | body lama tanpa `payment_method`. → `201` booking `pending_payment`                                                                                                                                                                                    |
| `POST /bookings/:id/pay`                                                    | customer pemilik  | `pending_payment` dan `payment_due_at > now`; tagihan pending yang masih berlaku dipakai ulang. Body opsional `{ return_url }` harus diawali `FRONTEND_URL`, default `${FRONTEND_URL}/bookings/:code/pembayaran`. → `{ pay_url, expires_at, booking }` |
| `GET /bookings`, `GET /bookings/:id`                                        | customer/provider | filter status memakai status baru                                                                                                                                                                                                                      |
| `POST /bookings/:id/start`                                                  | provider          | `paid` → `in_progress`                                                                                                                                                                                                                                 |
| `POST /bookings/:id/finish`                                                 | provider          | `in_progress`, belum ditandai selesai                                                                                                                                                                                                                  |
| `POST /bookings/:id/confirm`                                                | customer          | `in_progress` + sudah ditandai selesai                                                                                                                                                                                                                 |
| `POST /bookings/:id/cancel`                                                 | customer/provider | aturan §3; provider wajib `reason` ≥ 10                                                                                                                                                                                                                |
| `POST /bookings/:id/reviews`                                                | customer          | tetap (setelah `completed`)                                                                                                                                                                                                                            |
| `POST /payments/webhook`                                                    | gateway           | body mentah (`express.raw`), tanda tangan salah → `401`; nominal beda → `400`; duplikat → `200 { duplicate: true }`                                                                                                                                    |
| `GET /provider/earnings/summary`                                            | provider          | `{ held, available, processing, paid_out, next_scheduled_payout_at, can_withdraw, reason?, minimum, fee, last_failed_payout? }`                                                                                                                        |
| `GET /provider/earnings/transactions`                                       | provider          | daftar ledger berpaginasi, filter `type`, `status` (`held`/`available`), tiap baris `available_at` + rujukan pesanan/pencairan                                                                                                                         |
| `POST /provider/payouts`, `GET /provider/payouts`                           | provider          | §7                                                                                                                                                                                                                                                     |
| `GET/POST /provider/bank-account`, `POST /provider/bank-account/verify-otp` | provider          | §7                                                                                                                                                                                                                                                     |
| `POST /admin/bookings/:id/refund`                                           | admin             | `completed` → `refunded`, `reason` ≥ 10                                                                                                                                                                                                                |

`allowed_actions`: customer → `pay` (pending_payment & belum lewat batas), `cancel` (pending_payment/paid), `confirm`
(in_progress & provider_done_at), `review` (completed & belum diulas). provider → `start` (paid & tanggal jadwal sudah
tiba), `finish` (in_progress & belum ditandai), `cancel` (paid, atau in_progress & belum ditandai). admin → `refund` (completed).

Dihapus: `POST/PUT /bookings/:id/accept|reject|complete|confirm-payment`, `/provider/payment-accounts`.

## 9. Job otomatis (`src/services/jobs.js`, menggantikan `services/autoCancel.js`)

`createJobs({ bookings, payouts, gateway, clock, logger })` → `{ expirePayments, autoConfirm, scheduledPayouts,
flagStuckPayouts, start(intervalMs), stop() }`. Tiap job aman dijalankan dua kali (kunci baris `FOR UPDATE SKIP LOCKED`,
cek status ulang) dan mengembalikan ringkasan `{ processed: n }`.

- `expirePayments`: `pending_payment` dengan `payment_due_at <= now` → `expired` (+ `gateway.expireInvoice`).
- `autoConfirm`: `in_progress` dengan `confirm_due_at <= now` → `completed` + ledger.
- `scheduledPayouts`: bila waktu WIB `now` adalah Senin ≥ 08.00, untuk tiap penyedia dengan Siap dicairkan ≥ `PAYOUT_MIN`,
  tidak minus, dan rekening siap → alur §7 dengan `source = scheduled` dan `Idempotency-Key = scheduled-<YYYY-MM-DD>`
  (tanggal Senin itu), sehingga hanya sekali per minggu.
- `flagStuckPayouts`: payout `requested`/`processing` dengan `requested_at <= now - PAYOUT_STUCK_MINUTES` dan `flagged_at`
  kosong → isi `flagged_at`.

## 10. Simulasi dev (`/api/v1/dev/sim`, hanya bila `DEV_SIMULATION` aktif dan bukan production)

Semua butuh login admin, kecuali `POST /dev/sim/login-as` yang hanya ada di development. Endpoint:
`GET /state` (jam, offset, pesanan pending, payout terakhir, OTP terakhir per rekening pending, pengaturan mock, daftar
akun untuk ganti akun), `POST /clock/advance { hours }`, `POST /clock/reset`, `POST /jobs/:name/run`
(`expire-payments`, `auto-confirm`, `scheduled-payouts`, `flag-stuck-payouts`), `POST /bookings/:id/pay { outcome, duplicate }`
(meniru klik di halaman bayar palsu), `POST /payouts/next-outcome { outcome }`, `POST /payouts/:id/force { outcome }`,
`POST /bookings/:id/refund-after-payout` (= admin refund), `POST /reset` (hapus data transaksi: pesanan, pembayaran,
ledger, payout, rekening, OTP, tabel mock; reset jam), `POST /login-as { user_id }` (set cookie sesi seperti login).
Production: router tidak dipasang, dan `createApp` melempar error bila `PAYMENT_GATEWAY=mock` saat `NODE_ENV=production`.

## 11. Skenario uji (harus lolos sebagai test integrasi DB)

| #   | Skenario                                                                       | Hasil                                                                               |
| --- | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| 1   | Pesan Rp150.000 → bayar → mulai → selesai → konfirmasi → maju 72 jam → cairkan | Tertahan 135.000 → Siap 135.000 → payout, diterima 132.500, Sudah dicairkan 135.000 |
| 2   | Tidak dibayar sampai batas                                                     | `expired`, tanpa ledger                                                             |
| 3   | Bayar gagal                                                                    | `expired`, pelanggan bisa pesan ulang jam yang sama                                 |
| 4   | Notifikasi bayar dua kali                                                      | diproses sekali                                                                     |
| 5   | Batal setelah bayar                                                            | `refunded`, tanpa ledger                                                            |
| 6   | Dua permintaan cair bersamaan melebihi saldo                                   | satu berhasil, satu `EXCEEDS_AVAILABLE`/`BELOW_MINIMUM`                             |
| 7   | Pencairan gagal                                                                | dana kembali ke Siap dicairkan                                                      |
| 8   | Refund setelah dicairkan                                                       | Siap dicairkan minus, `NEGATIVE_BALANCE`, pencairan terjadwal melewati penyedia itu |
| 9   | Ganti rekening lalu langsung cairkan                                           | `BANK_ACCOUNT_COOLDOWN`                                                             |
| 10  | Penyedia membuka pesanan orang lain                                            | `404`                                                                               |
