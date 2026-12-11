# Difabel Jabar Connect — API Contract

## Kendali dokumen

| Atribut         | Nilai                                                                                                                                                                                                                                  |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pemilik dokumen | Backend (deonaja/difabel-jabar-connect#15)                                                                                                                                                                                             |
| Pemeriksa       | Software Engineering (kesesuaian requirement dan flow), Full-stack (integrasi Express dan React/Vite)                                                                                                                                  |
| Versi           | Draft v0.2 (alur bayar di muka, 12 Desember 2026)                                                                                                                                                                                      |
| Status          | `Proposed`                                                                                                                                                                                                                             |
| Target          | Baseline v1 setelah review SE dan Full-stack, paling lambat 25 Oktober 2026                                                                                                                                                            |
| Acuan           | Di repository dokumentasi [deonaja/difabel-jabar-connect](https://github.com/deonaja/difabel-jabar-connect): `docs/technical/data-model.md`, `docs/requirements/*` (deonaja/difabel-jabar-connect#11), notulen Week 1 (4 Oktober 2026) |

Kontrak ini hanya mencakup **core flow** `Search → Provider → Location → Booking → Review` beserta autentikasi. Endpoint pengelolaan provider, admin, dan Cloudinary didaftar di bagian akhir sebagai rencana, belum dirinci.

Seluruh endpoint di dokumen ini berstatus `Proposed` sampai direview. Yang sudah diimplementasikan: `GET /api/v1/health`, auth A1–A8, Akun Saya M1–M4, kategori C1–C3, profil provider P3–P10, P12–P14, pencarian layanan L1, L2, booking B1–B4, status S3 dan S5–S7, webhook pembayaran PG1, pendapatan dan pencairan E1–E6, ulasan R1, admin AD1–AD13, serta chat CH1–CH4.

**Perubahan v0.2 (djc-backend#47, 10–11 Desember 2026):** pesanan dibayar di muka lewat payment gateway (saat ini gateway tiruan/mock untuk pengembangan), tanpa langkah terima/tolak penyedia. Pembayaran langsung ke penyedia (COD/transfer/QRIS, P11 dan PY1) dihapus. Spesifikasi teknis lengkap (skema, ledger, job otomatis, skenario uji) ada di [`docs/payment-flow.md`](payment-flow.md); kontrak ini memuat bentuk request dan respons yang dipakai frontend.

---

## 1. Konvensi

### 1.1 URL dan versi

- Base URL lokal: `http://localhost:5000/api/v1`
- Semua endpoint diawali `/api/v1`. Perubahan yang merusak kompatibilitas memakai `/api/v2`.
- Path memakai kata benda jamak dan `kebab-case`; field JSON memakai `snake_case`, sama dengan kolom database.
- ID berupa UUID v4 (string 36 karakter).

### 1.2 Format respons

Sukses:

```json
{
  "data": { "...": "..." },
  "meta": { "page": 1, "per_page": 12, "total": 40, "total_pages": 4 }
}
```

`meta` hanya ada pada respons daftar yang memakai pagination.

Error:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Data yang dikirim belum valid.",
    "details": [{ "field": "email", "message": "Format email tidak valid." }]
  }
}
```

`message` ditulis dalam bahasa Indonesia dan aman ditampilkan ke pengguna. `details` hanya ada untuk error validasi.

### 1.3 Kode error umum

| HTTP | `code`                | Kapan                                                          |
| ---- | --------------------- | -------------------------------------------------------------- |
| 400  | `VALIDATION_ERROR`    | Field wajib kosong, format salah, nilai di luar aturan         |
| 400  | `INVALID_JSON`        | Body bukan JSON valid                                          |
| 400  | `OTP_INVALID`         | Kode OTP rekening salah (E6), pesan memuat sisa percobaan      |
| 400  | `AMOUNT_MISMATCH`     | Nominal notifikasi gateway beda dengan tagihan (PG1)           |
| 401  | `UNAUTHENTICATED`     | Belum login atau token tidak valid/kedaluwarsa                 |
| 401  | `INVALID_CREDENTIALS` | Email atau password salah                                      |
| 401  | `INVALID_SIGNATURE`   | Tanda tangan notifikasi gateway tidak valid (PG1)              |
| 403  | `FORBIDDEN`           | Peran tidak sesuai atau bukan pemilik data                     |
| 403  | `ACCOUNT_SUSPENDED`   | Akun `suspended` mencoba aksi tulis                            |
| 404  | `NOT_FOUND`           | Data tidak ada, atau ada tetapi tidak boleh dilihat pemanggil  |
| 409  | `CONFLICT`            | Data bentrok, mis. email sudah terdaftar, review sudah ada     |
| 409  | `INVALID_TRANSITION`  | Transisi status booking tidak diizinkan dari status sekarang   |
| 409  | `PAYMENT_EXPIRED`     | Batas bayar pesanan sudah lewat (B4)                           |
| 409  | `PAYMENT_NOT_FOUND`   | Refund admin, tetapi pembayaran sukses tidak ditemukan (AD13)  |
| 410  | `TOKEN_EXPIRED`       | Tautan reset kata sandi rusak, kedaluwarsa, atau sudah dipakai |
| 410  | `OTP_EXPIRED`         | Kode OTP rekening sudah lewat 10 menit (E6)                    |
| 422  | `PAYOUT_REJECTED`     | Pencairan ditolak aturan saldo/rekening (E4), lihat `details`  |
| 413  | `PAYLOAD_TOO_LARGE`   | Body terlalu besar                                             |
| 429  | `TOO_MANY_REQUESTS`   | Terlalu banyak permintaan (lihat A2, A5, dan catatan di bawah) |
| 429  | `OTP_LOCKED`          | Salah OTP 5 kali; minta kode baru lewat E5 (E6)                |
| 500  | `INTERNAL_ERROR`      | Kesalahan server                                               |
| 502  | `GATEWAY_ERROR`       | Payment gateway gagal memproses refund (AD13)                  |
| 503  | `SERVICE_UNAVAILABLE` | Layanan pendukung belum tersedia, mis. email reset (A5)        |
| 503  | –                     | Health check saat database tidak terhubung                     |

Untuk data yang tidak boleh dilihat (mis. booking milik orang lain), API mengembalikan **404**, bukan 403, agar keberadaan data tidak bocor.

Batas umum seluruh `/api/v1`: jendela 15 menit, 300 permintaan per IP untuk tamu dan 600 per akun untuk pengguna yang login (dihitung per akun, bukan per IP, supaya polling halaman menunggu pembayaran tidak menabrak pengguna lain di jaringan yang sama). Login dan reset kata sandi tetap punya batas per IP sendiri (A2, A5).

### 1.4 Autentikasi (usulan untuk STK-04)

STK-04 di `stack-comparison.md` menyerahkan kontrak autentikasi ke issue fondasi backend ini. Pemakaian JWT sudah disepakati tim (review PM di deonaja/difabel-jabar-connect#11). Usulan detailnya:

- Login mengembalikan JWT di **cookie `HttpOnly`** bernama `djc_token` (`SameSite=Lax`, `Secure` di production). Frontend memanggil API dengan `credentials: 'include'`.
- Umur sesi 24 jam (NFR-SEC-02, `JWT_EXPIRES_IN=1d`) dan cookie-nya cookie sesi, hilang saat browser ditutup. Jika login dengan `remember: true` ("Ingat saya"), token berlaku 7 hari (`JWT_REMEMBER_EXPIRES_IN=7d`) dan cookie disimpan sampai waktu yang sama.
- Header `Authorization: Bearer <token>` tetap diterima untuk Postman dan testing.
- Payload JWT: `sub` (user id), `role`, `exp`. Status akun **dicek ulang ke database** pada setiap aksi tulis (middleware `requireActiveUser`), sehingga suspend berlaku langsung.
- Password di-hash dengan bcrypt, salt rounds 10 (NFR-SEC-01).

Catatan untuk review Full-stack: frontend di Vercel dan API di Railway berbeda domain. Cookie lintas domain butuh `SameSite=None; Secure`, atau frontend memakai proxy/rewrite Vercel ke API. Pilihan final dicatat saat proof of deployment (SP1-10).

### 1.5 Peran

| Label                       | Arti                                                                                 |
| --------------------------- | ------------------------------------------------------------------------------------ |
| Publik                      | Tanpa login                                                                          |
| Login                       | Semua peran yang sudah login, termasuk akun `suspended` (baca saja)                  |
| Customer / Provider / Admin | Hanya peran tersebut                                                                 |
| Pihak booking               | Customer atau provider pada booking yang sama, mengikuti access matrix di data model |

Aturan akun suspended mengikuti data model: tetap bisa login dan membaca data miliknya, tetapi semua `POST`, `PUT`, `PATCH`, `DELETE` ditolak dengan `403 ACCOUNT_SUSPENDED` ("Akun Anda sedang dinonaktifkan. Anda hanya dapat melihat data."). Middleware `requireActiveUser` dipasang setelah `requireAuth` di setiap route tulis; logout tidak memakainya supaya akun suspended tetap bisa keluar.

> **Perlu dicek SE:** `03-system-flow.md` bagian 2.1 menulis login akun suspended langsung ditolak 403, dan `04-user-stories.md` US-ADM-04 menulis "sesi token pengguna diblokir". Sebaliknya `data-model.md` (acuan implementasi) dan backlog SP1-05 menulis akun suspended tetap bisa login dan membaca, hanya aksi tulis yang ditolak. Kontrak ini mengikuti data model dan SP1-05.

### 1.6 Waktu, uang, dan pagination

- Waktu dikirim sebagai ISO 8601 UTC, mis. `2026-10-20T02:00:00.000Z`. Frontend menampilkan dalam WIB.
- `scheduled_date` berformat `YYYY-MM-DD`, `start_time` berformat `HH:mm` (waktu lokal WIB sesuai jadwal provider).
- Uang berupa integer rupiah, mis. `75000`.
- Pagination: `page` (default 1) dan `per_page` (default 12, maks 50).

---

## 2. Ringkasan endpoint core flow

| #    | Method | Path                                     | Peran                               | Flow             | Status implementasi      |
| ---- | ------ | ---------------------------------------- | ----------------------------------- | ---------------- | ------------------------ |
| H1   | GET    | `/health`                                | Publik                              | Monitoring       | Sudah ada                |
| A1   | POST   | `/auth/register`                         | Publik                              | Akun             | Sudah ada                |
| A2   | POST   | `/auth/login`                            | Publik                              | Akun             | Sudah ada                |
| A3   | POST   | `/auth/logout`                           | Login                               | Akun             | Sudah ada                |
| A4   | GET    | `/auth/me`                               | Login                               | Akun             | Sudah ada                |
| A5   | POST   | `/auth/password/forgot`                  | Publik                              | Akun             | Sudah ada                |
| A6   | POST   | `/auth/password/reset`                   | Publik                              | Akun             | Sudah ada                |
| A7   | GET    | `/auth/google`                           | Publik                              | Akun             | Sudah ada                |
| A7   | GET    | `/auth/google/callback`                  | Publik (dari Google)                | Akun             | Sudah ada                |
| A8   | POST   | `/auth/google`                           | Publik                              | Akun             | Sudah ada                |
| M1   | PATCH  | `/me`                                    | Login (aktif)                       | Akun Saya        | Sudah ada                |
| M2   | PUT    | `/me/password`                           | Login (aktif)                       | Akun Saya        | Sudah ada                |
| M3   | PUT    | `/me/photo`                              | Login (aktif)                       | Akun Saya        | Sudah ada                |
| M3   | DELETE | `/me/photo`                              | Login (aktif)                       | Akun Saya        | Sudah ada                |
| M4   | GET    | `/me/addresses`                          | Login                               | Akun Saya, Pesan | Sudah ada                |
| M4   | POST   | `/me/addresses`                          | Login (aktif)                       | Akun Saya, Pesan | Sudah ada                |
| M4   | PATCH  | `/me/addresses/:id`                      | Login (aktif)                       | Akun Saya        | Sudah ada                |
| M4   | DELETE | `/me/addresses/:id`                      | Login (aktif)                       | Akun Saya        | Sudah ada                |
| C1   | GET    | `/categories`                            | Publik                              | Search           | Sudah ada                |
| C2   | POST   | `/admin/categories`                      | Admin                               | Kelola kategori  | Sudah ada                |
| C3   | PUT    | `/admin/categories/:id`                  | Admin                               | Kelola kategori  | Sudah ada                |
| P1   | GET    | `/providers`                             | Publik                              | Search           | Proposed                 |
| P2   | GET    | `/providers/map`                         | Publik                              | Location         | Proposed                 |
| P3   | GET    | `/providers/:id`                         | Publik                              | Provider         | Sudah ada                |
| P5   | GET    | `/provider/profile`                      | Provider                            | Profil provider  | Sudah ada                |
| P5   | PUT    | `/provider/profile`                      | Provider                            | Profil provider  | Sudah ada                |
| P6   | GET    | `/provider/availability`                 | Provider                            | Profil provider  | Sudah ada                |
| P6   | PUT    | `/provider/availability`                 | Provider                            | Profil provider  | Sudah ada                |
| P7   | PUT    | `/provider/photo`                        | Provider                            | Profil provider  | Sudah ada                |
| P8   | GET    | `/provider/portfolio`                    | Provider                            | Profil provider  | Sudah ada                |
| P8   | POST   | `/provider/portfolio`                    | Provider                            | Profil provider  | Sudah ada                |
| P8   | DELETE | `/provider/portfolio/:id`                | Provider                            | Profil provider  | Sudah ada                |
| P9   | GET    | `/provider/services`                     | Provider                            | Katalog provider | Sudah ada                |
| P9   | POST   | `/provider/services`                     | Provider                            | Katalog provider | Sudah ada                |
| P9   | GET    | `/provider/services/:id`                 | Provider                            | Katalog provider | Sudah ada                |
| P9   | PUT    | `/provider/services/:id`                 | Provider                            | Katalog provider | Sudah ada                |
| P9   | PUT    | `/provider/services/active`              | Provider                            | Katalog provider | Sudah ada                |
| P12  | PUT    | `/provider/nik`                          | Provider                            | Verifikasi mitra | Sudah ada                |
| P13  | GET    | `/providers/:id/booked-slots`            | Publik                              | Booking          | Sudah ada                |
| P14  | POST   | `/provider/verification/resubmit`        | Provider                            | Verifikasi mitra | Sudah ada                |
| P4   | GET    | `/providers/:id/reviews`                 | Publik                              | Provider, Review | Sudah ada                |
| P10  | GET    | `/provider/reviews`                      | Provider                            | Dasbor provider  | Sudah ada                |
| L1   | GET    | `/services`                              | Publik                              | Search           | Sudah ada                |
| L2   | GET    | `/services/:id`                          | Publik                              | Search, Booking  | Sudah ada                |
| B1   | POST   | `/bookings`                              | Customer                            | Booking          | Sudah ada                |
| B2   | GET    | `/bookings`                              | Customer, Provider                  | Booking          | Sudah ada                |
| B3   | GET    | `/bookings/:id`                          | Pihak booking, Admin                | Booking          | Sudah ada                |
| B4   | POST   | `/bookings/:id/pay`                      | Customer                            | Pembayaran       | Sudah ada                |
| PG1  | POST   | `/payments/webhook`                      | Payment gateway (tanda tangan HMAC) | Pembayaran       | Sudah ada (gateway mock) |
| S3   | POST   | `/bookings/:id/start`                    | Provider                            | Status booking   | Sudah ada                |
| S6   | POST   | `/bookings/:id/finish`                   | Provider                            | Status booking   | Sudah ada                |
| S7   | POST   | `/bookings/:id/confirm`                  | Customer                            | Status booking   | Sudah ada                |
| S5   | POST   | `/bookings/:id/cancel`                   | Customer, Provider                  | Status booking   | Sudah ada                |
| E1   | GET    | `/provider/earnings/summary`             | Provider                            | Pendapatan       | Sudah ada                |
| E2   | GET    | `/provider/earnings/transactions`        | Provider                            | Pendapatan       | Sudah ada                |
| E3   | GET    | `/provider/earnings/bookings/:bookingId` | Provider                            | Pendapatan       | Sudah ada                |
| E4   | POST   | `/provider/payouts`                      | Provider                            | Pencairan        | Sudah ada                |
| E4   | GET    | `/provider/payouts`                      | Provider                            | Pencairan        | Sudah ada                |
| E5   | GET    | `/provider/bank-account`                 | Provider                            | Pencairan        | Sudah ada                |
| E5   | POST   | `/provider/bank-account`                 | Provider                            | Pencairan        | Sudah ada                |
| E6   | POST   | `/provider/bank-account/verify-otp`      | Provider                            | Pencairan        | Sudah ada                |
| AD12 | GET    | `/admin/providers/:id/nik`               | Admin                               | Verifikasi mitra | Sudah ada                |
| AD13 | POST   | `/admin/bookings/:id/refund`             | Admin                               | Pembayaran       | Sudah ada                |
| R1   | POST   | `/bookings/:id/review`                   | Customer                            | Review           | Sudah ada                |

Dihapus pada v0.2 (alur bayar di muka): S1 `POST /bookings/:id/accept`, S2 `POST /bookings/:id/reject`, S4 `POST /bookings/:id/complete`, PY1 `POST /bookings/:id/confirm-payment`, dan P11 `/provider/payment-accounts`. Path lama tidak lagi terdaftar dan dijawab `404`.

Endpoint simulasi pengembangan `/dev/sim/*` tidak termasuk kontrak ini (lihat bagian 7a dan `docs/payment-flow.md` §10).

Semua path di bawah ditulis relatif terhadap `/api/v1`.

---

## 3. Health

### H1 `GET /health`

|              |                                                    |
| ------------ | -------------------------------------------------- |
| Tujuan       | Memastikan API berjalan dan database terhubung     |
| Peran        | Publik                                             |
| Query / body | –                                                  |
| Dipakai oleh | Frontend saat setup (SP1-01), health check Railway |

Sukses `200`:

```json
{ "data": { "status": "ok", "database": "up", "timestamp": "2026-10-12T10:40:04.372Z" } }
```

Database mati `503`:

```json
{ "data": { "status": "degraded", "database": "down", "timestamp": "2026-10-12T10:40:07.396Z" } }
```

---

## 4. Auth

### A1 `POST /auth/register`

|             |                                 |
| ----------- | ------------------------------- |
| Tujuan      | Mendaftarkan akun customer baru |
| Peran       | Publik                          |
| Requirement | FR-CUST-01, US-CUST-01          |
| Layar       | `/register`                     |

Pendaftaran mandiri hanya untuk customer. Akun mitra (provider) dibuat oleh admin (API-04, lihat bagian 11 dan 12).

Request body:

| Field      | Tipe       | Wajib | Aturan                                                 |
| ---------- | ---------- | ----- | ------------------------------------------------------ |
| `role`     | `customer` | tidak | Default `customer`; nilai lain ditolak `403 FORBIDDEN` |
| `name`     | string     | ya    | Nama lengkap, 2–100 karakter (kolom `users.full_name`) |
| `email`    | string     | ya    | Format email, unik, disimpan huruf kecil               |
| `phone`    | string     | ya    | Format `+62` diikuti 8–13 digit                        |
| `password` | string     | ya    | 8–72 karakter (batas bcrypt)                           |

```json
{
  "role": "customer",
  "name": "Budi Santoso",
  "email": "budi@example.com",
  "phone": "+6281234567890",
  "password": "rahasia123"
}
```

Nama field mengikuti form Daftar di frontend: request dan semua respons auth memakai `name`, yang disimpan di kolom `users.full_name`. Field lain diabaikan.

Registrasi tidak langsung login; frontend mengarahkan ke `/login` dengan pesan sukses (US-CUST-01).

Sukses `201`:

```json
{
  "data": {
    "user": {
      "id": "0b6c…",
      "role": "customer",
      "name": "Budi Santoso",
      "email": "budi@example.com",
      "phone": "+6281234567890",
      "status": "active"
    }
  }
}
```

Error: `400 VALIDATION_ERROR`, `403 FORBIDDEN` untuk `role` selain `customer` ("Akun mitra dibuat oleh admin. Silakan hubungi pengelola."), `409 CONFLICT` ("Email ini sudah terdaftar. Silakan masuk atau gunakan email lain.").

### A2 `POST /auth/login`

|             |                                      |
| ----------- | ------------------------------------ |
| Tujuan      | Masuk dan mendapatkan sesi           |
| Peran       | Publik                               |
| Requirement | FR-CUST-01, FR-PROV-01, SP1-03       |
| Layar       | `/login`, lalu redirect sesuai peran |

Request: `{ "email": "budi@example.com", "password": "rahasia123", "remember": true }`

`remember` opsional (boolean, default `false`), lihat umur sesi di 1.4.

Sukses `200` + `Set-Cookie: djc_token=…; HttpOnly`:

```json
{
  "data": {
    "user": {
      "id": "0b6c…",
      "role": "customer",
      "name": "Budi Santoso",
      "email": "budi@example.com",
      "phone": "+6281234567890",
      "status": "active"
    },
    "token": "eyJhbGciOi…",
    "expires_at": "2026-10-27T02:00:00.000Z"
  }
}
```

`token` di body hanya untuk klien yang memakai header Bearer; frontend cukup memakai cookie. Akun `suspended` tetap bisa login (1.5), `user.status` memberi tahu frontend untuk menampilkan mode baca saja.

Error: `400 VALIDATION_ERROR`, `401 INVALID_CREDENTIALS` ("Email atau kata sandi salah.", sama untuk email tidak terdaftar dan kata sandi salah), `429 TOO_MANY_REQUESTS` setelah 10 login gagal dari IP yang sama dalam 15 menit (login berhasil tidak dihitung).

### A3 `POST /auth/logout`

Peran: siapa saja, termasuk akun `suspended` dan klien yang tokennya sudah kedaluwarsa (QA-02 R-05). Selalu menghapus cookie sesi dan menjawab `200`: `{ "data": { "logged_out": true } }`. Jika token yang dikirim masih valid, `jti`-nya dicabut sehingga token itu ditolak `401` di request berikutnya, termasuk di Socket.io.

### A4 `GET /auth/me`

|        |                                                                  |
| ------ | ---------------------------------------------------------------- |
| Tujuan | Mengambil user yang sedang login (dipakai Auth Context frontend) |
| Peran  | Login                                                            |
| Layar  | Semua halaman yang butuh status login                            |

Sukses `200`:

```json
{
  "data": {
    "user": {
      "id": "0b6c…",
      "role": "provider",
      "name": "Deni Setiawan",
      "email": "deni@example.com",
      "phone": "+62…",
      "avatar_url": null,
      "has_password": true,
      "must_change_password": false,
      "email_verified": true,
      "status": "active"
    },
    "provider_profile": { "id": "7f1a…", "verification_status": "verified" }
  }
}
```

`avatar_url` foto profil dari Akun Saya (M3) atau `null`. `has_password` `false` untuk akun yang dibuat lewat Google dan belum membuat kata sandi sendiri (lewat Lupa Kata Sandi); layar Keamanan memakainya untuk menyembunyikan form ganti kata sandi. `email_verified` dari kolom `email_verified_at`. `must_change_password` `true` untuk akun mitra baru yang kata sandinya dibuat admin (AD2, QA-02 R-10); frontend sebaiknya langsung membuka form ganti kata sandi (M2), dan penanda hilang setelah kata sandi diganti atau di-reset. Field-field ini juga ada di respons A1, A2, A8, M1, dan M3.

`provider_profile` hanya ada untuk provider (`null` jika profilnya belum ada). Error: `401 UNAUTHENTICATED`, juga jika akun pemilik token sudah dihapus (cookie ikut dihapus).

### A5 `POST /auth/password/forgot`

|        |                                             |
| ------ | ------------------------------------------- |
| Tujuan | Meminta tautan reset kata sandi lewat email |
| Peran  | Publik                                      |
| Layar  | `/lupa-kata-sandi`, lalu layar "Cek email"  |

Request: `{ "email": "budi@example.com" }`. Sukses `200`: `{ "data": { "sent": true } }`.

Tautan berbentuk `<FRONTEND_URL>/reset-kata-sandi?token=…` dan berlaku 30 menit (`RESET_TOKEN_EXPIRES_IN`). Token ditandatangani bersama hash kata sandi user, jadi otomatis tidak berlaku setelah kata sandi diganti (sekali pakai).

Email dikirim lewat SMTP jika `SMTP_HOST`, `SMTP_USER`, dan `SMTP_PASS` diisi (sementara Gmail + App Password; penyedia final menunggu STK-OPN-03). Jika SMTP belum diisi, di development tautan ditulis ke terminal backend dan di production endpoint ini mengembalikan `503 SERVICE_UNAVAILABLE`. Gagal kirim lewat SMTP juga `503`.

Error: `400 VALIDATION_ERROR`, `404 NOT_FOUND` ("Email tidak terdaftar.", layar menampilkan ajakan daftar; register 409 sudah memberi tahu email mana yang terdaftar, jadi tidak ada kebocoran baru), `429 TOO_MANY_REQUESTS` setelah 5 permintaan dari IP yang sama dalam 15 menit, `503 SERVICE_UNAVAILABLE`.

### A6 `POST /auth/password/reset`

|        |                                             |
| ------ | ------------------------------------------- |
| Tujuan | Menyimpan kata sandi baru dari tautan email |
| Peran  | Publik (pemegang token reset)               |
| Layar  | `/reset-kata-sandi?token=…`                 |

Request: `{ "token": "eyJhbGciOi…", "password": "SandiBaru123" }` (`password` 8–72 karakter, sama dengan register). Sukses `200`: `{ "data": { "password_reset": true } }`, cookie sesi ikut dihapus sehingga user masuk ulang dengan kata sandi baru.

Error: `400 VALIDATION_ERROR`, `410 TOKEN_EXPIRED` ("Tautan reset sudah tidak berlaku. Silakan minta tautan baru.") untuk token rusak, kedaluwarsa, atau sudah dipakai.

### A7 `GET /auth/google` dan `GET /auth/google/callback`

|             |                                                                                    |
| ----------- | ---------------------------------------------------------------------------------- |
| Tujuan      | Masuk dengan akun Google (OAuth 2.0 authorization code flow)                       |
| Peran       | Publik                                                                             |
| Requirement | MVP (permintaan tim, 26 Okt 2026)                                                  |
| Layar       | Tombol "Masuk dengan Google" di `/login` dan "Daftar dengan Google" di `/register` |

Bukan endpoint JSON: browser dibuka langsung ke URL ini, lalu server mengarahkan (302) ke Google dan kembali ke frontend.

1. `GET /auth/google?redirect=/bookings`: `redirect` opsional, hanya path internal frontend (diawali `/`, bukan `//`). Server membuat `state` acak, menyimpannya bersama `redirect` di cookie HttpOnly `djc_oauth` (10 menit, `SameSite=Lax`, path `/api/v1/auth/google`), lalu 302 ke `https://accounts.google.com/o/oauth2/v2/auth` dengan `client_id`, `redirect_uri` (`GOOGLE_REDIRECT_URI`), `response_type=code`, `scope=openid email profile`, `state`, dan `prompt=select_account`.
2. Google mengembalikan browser ke `GET /auth/google/callback?code=…&state=…`. Server mencocokkan `state` dengan cookie (lalu menghapus cookie itu), menukar `code` ke `https://oauth2.googleapis.com/token` memakai `GOOGLE_CLIENT_SECRET`, dan memverifikasi `id_token` dengan kunci publik Google (RS256, `aud` = `GOOGLE_CLIENT_ID`, `iss` = `accounts.google.com`, `email_verified = true`).

Hasil redirect ke frontend (`FRONTEND_URL`):

| Kondisi                                                                            | Redirect                                                                 |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Email sudah terdaftar                                                              | `<redirect atau halaman awal peran>?google=success` + cookie `djc_token` |
| Email belum terdaftar                                                              | `/register?google=not_registered` (email dan nama tidak ditaruh di URL)  |
| Email terdaftar tetapi belum terverifikasi (`users.email_verified_at` kosong)      | `/login?google_error=unverified`                                         |
| `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` belum diisi                              | `/login?google_error=unavailable`                                        |
| State tidak cocok, error dari Google, penukaran code gagal, `id_token` tidak valid | `/login?google_error=failed` (alasan dicatat di log server)              |

Halaman awal peran sama dengan frontend: customer `/`, provider `/dashboard/provider`, admin `/admin`. Cookie `djc_token` sama dengan login biasa tanpa "Ingat saya" (cookie sesi, token 24 jam); akun `suspended` tetap boleh masuk. Akun **tidak** dibuat otomatis karena register butuh nomor telepon yang tidak diberikan Google.

Saat deploy lintas domain (Vercel ↔ Railway), cookie `djc_token` dari callback ikut keputusan cookie yang sama dengan login biasa (API-02), dan `GOOGLE_REDIRECT_URI` diisi URL callback di Railway.

**Catatan untuk frontend:** frontend saat ini memakai popup (A8). Alur redirect ini tetap tersedia:

- `onClick` tombol Google yang sudah ada cukup `window.location.href = \`${API_BASE}/auth/google?redirect=${encodeURIComponent(next ?? '')}\``.
- Setelah kembali dengan `?google=success`, panggil `GET /auth/me` untuk memuat user (cookie sudah terpasang, tetapi sesi di `sessionStorage` belum terisi).
- Baca `google_error` (`unavailable`, `failed`, atau `unverified`) di halaman Masuk untuk menampilkan pesan, dan `google=not_registered` di halaman Daftar.

**Verifikasi email sebelum login Google.** Login Google (A7 dan A8 `intent: login`) hanya untuk akun dengan `users.email_verified_at` terisi, supaya akun yang didaftarkan orang lain memakai email kita (A1 belum memverifikasi email) tidak bisa diambil alih. Kolom ini terisi saat daftar lewat Google (A8 `register`) atau setelah reset kata sandi lewat tautan email (A6). Akun yang didaftarkan lewat form cukup reset kata sandi sekali, lalu bisa masuk dengan Google.

### A8 `POST /auth/google`

|             |                                                                                                      |
| ----------- | ---------------------------------------------------------------------------------------------------- |
| Tujuan      | Masuk/daftar dengan Google lewat popup Google Identity Services (alur yang dipakai frontend)         |
| Peran       | Publik                                                                                               |
| Requirement | MVP (permintaan tim, 26 Okt 2026)                                                                    |
| Layar       | Tombol "Masuk dengan Google" di `/login` dan "Daftar dengan Google" di `/register` (`useGoogleAuth`) |

Frontend membuka popup `google.accounts.oauth2.initCodeClient` (`ux_mode: 'popup'`) dengan `VITE_GOOGLE_CLIENT_ID`, lalu mengirim `code` sekali pakai ke endpoint ini. Server menukar `code` ke `https://oauth2.googleapis.com/token` dengan `redirect_uri: 'postmessage'` dan `GOOGLE_CLIENT_SECRET`, lalu memverifikasi `id_token` sama seperti A7 (`aud` = `GOOGLE_CLIENT_ID`, `email_verified = true`). **`VITE_GOOGLE_CLIENT_ID` frontend dan `GOOGLE_CLIENT_ID` backend harus OAuth client yang sama**, dan origin frontend (`http://localhost:5173`, domain Vercel) didaftarkan di _Authorized JavaScript origins_.

Request:

```json
{ "code": "4/0Ab…", "intent": "login", "role": "customer", "phone": "+6281234567890" }
```

- `intent` wajib: `login` atau `register`.
- `register`: `phone` wajib (format sama dengan A1, kolom `users.phone` wajib dan Google tidak memberikannya). Hanya customer: `role` selain `customer` ditolak `403 FORBIDDEN` "Akun mitra dibuat oleh admin. Silakan hubungi pengelola." (API-04). `city`/`category` diabaikan. Nama diambil dari profil Google; kata sandi diisi acak dengan `has_password: false` (pemilik bisa membuatnya lewat Lupa Kata Sandi).

Sukses `200` (login) atau `201` (register), cookie `djc_token` sama dengan login tanpa "Ingat saya":

```json
{
  "data": {
    "user": {
      "id": "uuid",
      "role": "customer",
      "name": "Budi Santoso",
      "email": "budi@gmail.com",
      "phone": "+6281234567890",
      "status": "active"
    }
  }
}
```

| Kondisi                                               | Respons                   |
| ----------------------------------------------------- | ------------------------- |
| Body tidak valid, `phone` kosong saat `register`      | `400 VALIDATION_ERROR`    |
| `code` ditolak Google atau `id_token` tidak valid     | `401 INVALID_CREDENTIALS` |
| `register` dengan `role` mitra                        | `403 FORBIDDEN`           |
| `login`, email akun belum terverifikasi (lihat A7)    | `403 FORBIDDEN`           |
| `login`, email belum terdaftar                        | `404 NOT_FOUND`           |
| `register`, email sudah terdaftar                     | `409 CONFLICT`            |
| Percobaan gagal 10 kali per IP dalam 15 menit         | `429 TOO_MANY_REQUESTS`   |
| `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` belum diisi | `503 SERVICE_UNAVAILABLE` |

---

## 4a. Akun Saya

Halaman Profil Saya (`/profil`) di frontend. Semua endpoint wajib login; akun `suspended` hanya bisa membaca (`GET /me/addresses`), aksi lain `403 ACCOUNT_SUSPENDED`. Email tidak bisa diganti di sini. Respons M1 dan M3 berisi `{ "user": … }` dengan bentuk yang sama dengan A4.

### M1 `PATCH /me`

Mengubah data diri. Request: `{ "name": "Budi Santoso", "phone": "+6281234567890" }`, minimal satu field. `name` 2–100 karakter, `phone` format sama dengan A1. Error `400 VALIDATION_ERROR`.

### M2 `PUT /me/password`

Request: `{ "current_password": "…", "new_password": "…" }`. Kata sandi baru 8–72 karakter dan harus berbeda dari yang lama. Sukses `200`: `{ "data": { "password_changed": true } }`. Sesi yang sedang berjalan tetap berlaku; tautan reset yang belum dipakai otomatis tidak berlaku (A5). Frontend hanya menampilkan form ini untuk akun `has_password`.

| Kondisi                                    | Respons                                           |
| ------------------------------------------ | ------------------------------------------------- |
| Kata sandi saat ini salah                  | `400 VALIDATION_ERROR` (field `current_password`) |
| Akun Google tanpa kata sandi               | `409 PASSWORD_NOT_SET`                            |
| Kata sandi salah 10 kali per IP / 15 menit | `429 TOO_MANY_REQUESTS`                           |

Akun Google tanpa kata sandi membuat kata sandi lewat Lupa Kata Sandi.

### M3 `PUT /me/photo` dan `DELETE /me/photo`

`PUT` request: `{ "image": "data:image/jpeg;base64,…" }`, aturan gambar sama dengan P7 (JPG/PNG/WebP/GIF/AVIF, maks 5 MB, batas body 8 MB). Gambar diunggah ke Cloudinary folder `djc/users/<user id>` lalu URL-nya disimpan di `users.avatar_url`. `DELETE` mengosongkannya. Error: `400 VALIDATION_ERROR`, `503 SERVICE_UNAVAILABLE` jika Cloudinary belum dikonfigurasi atau gagal.

### M4 Alamat tersimpan `/me/addresses`

Dipakai Akun Saya dan langkah Detail Pesanan (alamat dipilih lewat pin peta). Maksimal 10 alamat per akun. Tepat satu alamat utama selama ada alamat: alamat pertama otomatis utama, `is_primary: true` memindahkan utama, dan bila alamat utama dihapus, alamat terbaru berikutnya menjadi utama.

Bentuk alamat (respons `GET` berupa array, urut utama lalu terbaru):

```json
{
  "id": "uuid",
  "label": "Rumah",
  "address": "Jl. Cigadung Raya No. 12, Cibeunying Kaler, Bandung",
  "detail": "Pagar hijau",
  "area": "Cibeunying Kaler",
  "lat": -6.876512,
  "lng": 107.623401,
  "is_primary": true,
  "created_at": "2026-11-17T03:00:00.000Z",
  "updated_at": "2026-11-17T03:00:00.000Z"
}
```

- `POST`: `label` (2–30), `address` (10–300), `lat`, `lng` wajib; `detail` (maks 120), `area` (maks 100), `is_primary` opsional. Sukses `201`.
- `PATCH /me/addresses/:id`: field yang sama, semuanya opsional (minimal satu); `lat`/`lng` dikirim bersamaan; `detail`/`area` kosong menjadi `null`. `is_primary: false` diabaikan (pilih alamat lain sebagai utama).
- `DELETE /me/addresses/:id`: sukses `{ "data": { "deleted": true } }`.
- Alamat milik akun lain atau id bukan UUID `404 NOT_FOUND`. Sudah 10 alamat `409 CONFLICT`.

Saat memesan, frontend tetap mengirim salinan alamat ke B1 (`location_address`, `location_area`, `location_lat`, `location_lng`), jadi mengubah atau menghapus alamat tidak mengubah pesanan lama.

---

## 5. Kategori

### C1 `GET /categories`

|             |                                                                   |
| ----------- | ----------------------------------------------------------------- |
| Tujuan      | Daftar kategori untuk homepage, filter pencarian, dan filter peta |
| Peran       | Publik                                                            |
| Requirement | FR-CUST-02, FR-ADM-03, SP1-06                                     |
| Layar       | Homepage, `/services`, peta                                       |

Hanya kategori `is_active = true`, urut `sort_order` lalu `name`. Tidak perlu token.

Sukses `200`:

```json
{
  "data": [
    {
      "id": "c1…",
      "name": "Servis Elektronik",
      "slug": "servis-elektronik",
      "icon": "plug",
      "sort_order": 2
    }
  ]
}
```

Error: tidak ada selain `500`.

### C2 `POST /admin/categories`

|             |                                       |
| ----------- | ------------------------------------- |
| Tujuan      | Admin menambah kategori layanan       |
| Peran       | Admin (akun aktif, bukan `suspended`) |
| Requirement | FR-ADM-03, SP1-06                     |
| Layar       | Dasbor admin, tabel kategori          |

Request body:

| Field        | Tipe    | Wajib | Aturan                                                                          |
| ------------ | ------- | ----- | ------------------------------------------------------------------------------- |
| `name`       | string  | ya    | 2–50 karakter, unik tanpa beda huruf besar/kecil                                |
| `slug`       | string  | tidak | Huruf kecil, angka, tanda hubung, maks 60, unik. Jika kosong dibuat dari `name` |
| `icon`       | string  | tidak | Nama ikon, maks 50, boleh `null`                                                |
| `sort_order` | integer | tidak | 0–32767, default `0`                                                            |
| `is_active`  | boolean | tidak | Default `true`                                                                  |

```json
{ "name": "Pijat & Refleksi", "icon": "spa", "sort_order": 9 }
```

Sukses `201`: objek kategori lengkap, termasuk `is_active`, mis. `{ "data": { "id": "…", "name": "Pijat & Refleksi", "slug": "pijat-refleksi", "icon": "spa", "sort_order": 9, "is_active": true } }`.

Aksi dicatat ke `admin_actions` (`create_category`, `target_type = category`) dalam transaksi yang sama.

Error: `400 VALIDATION_ERROR`, `401 UNAUTHENTICATED`, `403 FORBIDDEN` (bukan admin), `403 ACCOUNT_SUSPENDED`, `409 CONFLICT` ("Kategori dengan nama atau slug ini sudah ada.").

### C3 `PUT /admin/categories/:id`

|             |                                                            |
| ----------- | ---------------------------------------------------------- |
| Tujuan      | Admin mengubah kategori atau mengaktifkan/menonaktifkannya |
| Peran       | Admin (akun aktif, bukan `suspended`)                      |
| Requirement | FR-ADM-03, SP1-06                                          |

Body berisi field C2 yang ingin diubah saja (minimal satu); slug tidak ikut berubah saat nama diganti kecuali dikirim. `{ "is_active": false }` menyembunyikan kategori dari C1. Sukses `200`: objek kategori terbaru. Aksi dicatat sebagai `update_category` beserta kolom yang diubah.

Error: `400 VALIDATION_ERROR`, `401 UNAUTHENTICATED`, `403 FORBIDDEN`, `403 ACCOUNT_SUSPENDED`, `404 NOT_FOUND`, `409 CONFLICT`.

---

## 6. Pencarian dan detail provider

Semua endpoint di bagian ini hanya menampilkan provider dengan `verification_status = verified` **dan** `users.status = active`. Field yang dikirim hanya yang berlabel Publik; `lat`, `lng`, `address_detail`, `alumni_reg_no`, dan `disability_type` tidak pernah dikirim.

### L1 `GET /services`

|             |                                                                     |
| ----------- | ------------------------------------------------------------------- |
| Tujuan      | Mencari layanan dengan kata kunci dan filter multi-kriteria (BE-05) |
| Peran       | Publik                                                              |
| Requirement | FR-CUST-02, US-CUST-02, API-05                                      |
| Layar       | `/services` (halaman Cari Layanan)                                  |

Hanya layanan `is_active = true` dari kategori aktif, milik provider `verified` dengan akun `active`. Semua parameter opsional; parameter kosong (`?city=`) diabaikan.

| Param                    | Contoh              | Keterangan                                                                    |
| ------------------------ | ------------------- | ----------------------------------------------------------------------------- |
| `q`                      | `servis kipas`      | Setiap kata harus cocok dengan judul, deskripsi, nama provider, atau kategori |
| `category_id`            | UUID                | Filter kategori (id)                                                          |
| `category`               | `servis-elektronik` | Filter kategori (slug), alternatif `category_id`                              |
| `city`                   | `Kota Bekasi`       | Kota provider (cocok persis)                                                  |
| `min_price`, `max_price` | `10000`, `100000`   | Rentang `price_amount` (rupiah); `min_price` ≤ `max_price`                    |
| `min_rating`             | `4`                 | `rating_avg` provider minimal (0–5)                                           |
| `day_of_week`            | `1`                 | Provider punya jadwal di hari itu (0 = Minggu … 6 = Sabtu)                    |
| `sort`                   | `price_asc`         | `newest` (default), `price_asc`, `price_desc`, `rating_desc`                  |
| `page`, `limit`          | `1`, `12`           | Pagination; `limit` default 12, maks 50                                       |

Sukses `200`:

```json
{
  "data": [
    {
      "id": "s2…",
      "title": "Ganti kabel dan stop kontak",
      "description": null,
      "pricing_type": "fixed",
      "price_amount": 50000,
      "min_hours": null,
      "duration_estimate_min": 60,
      "service_mode": "at_customer",
      "created_at": "2026-10-25T10:00:00.000Z",
      "category": { "id": "c1…", "name": "Servis Elektronik", "slug": "servis-elektronik" },
      "provider": {
        "id": "7f1a…",
        "display_name": "Deni Setiawan",
        "photo_url": null,
        "photo_alt": null,
        "city": "Kota Bekasi",
        "district": "Bekasi Timur",
        "public_lat": -6.24,
        "public_lng": 106.98,
        "rating_avg": 5.0,
        "rating_count": 1
      }
    }
  ],
  "meta": { "page": 1, "limit": 12, "total_items": 6, "total_pages": 1 }
}
```

Koordinat provider hanya `public_lat`/`public_lng` (dibulatkan 2 desimal); `lat`, `lng`, alamat, dan nomor alumni tidak pernah dikirim. Hasil kosong: `data: []`, `total_pages: 0`. Format `meta` di sini mengikuti issue #10 (`limit`, `total_items`), berbeda dengan konvensi 1.6 (`per_page`, `total`).

Error: `400 VALIDATION_ERROR` (mis. `sort` tidak dikenal, angka tidak valid, `min_price` > `max_price`, `limit` > 50).

### L2 `GET /services/:id`

Detail satu layanan publik dengan bentuk sama seperti item L1, ditambah `provider.availability` (jadwal mingguan provider, bentuk P6) untuk memilih jadwal pemesanan. Error: `404 NOT_FOUND` jika layanan tidak ada, nonaktif, kategorinya nonaktif, providernya belum verified/suspended, atau id bukan UUID.

### P1 `GET /providers`

|             |                                                                           |
| ----------- | ------------------------------------------------------------------------- |
| Tujuan      | Mencari provider berdasarkan kata kunci, kategori, kota, dan keterampilan |
| Peran       | Publik                                                                    |
| Requirement | FR-CUST-02, US-CUST-02                                                    |
| Layar       | `/services` (halaman pencarian/katalog)                                   |

Query:

| Param              | Contoh              | Keterangan                                               |
| ------------------ | ------------------- | -------------------------------------------------------- |
| `q`                | `servis kipas`      | Cocok ke nama layanan, `display_name`, atau keterampilan |
| `category`         | `servis-elektronik` | Slug kategori                                            |
| `city`             | `Kota Bekasi`       | Kota provider                                            |
| `skill`            | `servis-elektronik` | Slug keterampilan                                        |
| `page`, `per_page` | `1`, `12`           | Pagination                                               |

Sukses `200`:

```json
{
  "data": [
    {
      "id": "7f1a…",
      "display_name": "Deni Setiawan",
      "photo_url": "https://res.cloudinary.com/…/p1.webp",
      "photo_alt": "Foto Deni tersenyum di bengkel servis",
      "city": "Kota Bekasi",
      "district": "Bekasi Timur",
      "rating_avg": 5.0,
      "rating_count": 1,
      "skills": [{ "name": "Servis elektronik", "slug": "servis-elektronik" }],
      "categories": [{ "name": "Servis Elektronik", "slug": "servis-elektronik" }],
      "starting_price": { "pricing_type": "fixed", "price_amount": 50000 }
    }
  ],
  "meta": { "page": 1, "per_page": 12, "total": 1, "total_pages": 1 }
}
```

Hasil kosong tetap `200` dengan `data: []`, dipakai frontend untuk Empty State. Error: `400 VALIDATION_ERROR` (mis. `per_page` > 50).

> **Perlu dicek SE:** `02-user-flow.md` menyebut `/api/v1/services/search`, sedangkan issue deonaja/difabel-jabar-connect#15 menyebut pencarian provider. Draft ini mengembalikan kartu provider. Jika UI butuh kartu per layanan, tambah `GET /services` dengan query yang sama.

### P2 `GET /providers/map`

|             |                                                            |
| ----------- | ---------------------------------------------------------- |
| Tujuan      | Data marker peta Leaflet, ringan dan hanya koordinat kasar |
| Peran       | Publik                                                     |
| Requirement | FR-CUST-03, FR-CUST-04, FR-PROV-03, NFR-PERF-03            |
| Layar       | Peta sebaran (homepage/halaman peta)                       |

Query: `category`, `city` (opsional). Tanpa pagination, karena jumlah provider MVP kecil.

Sukses `200`:

```json
{
  "data": [
    {
      "id": "7f1a…",
      "display_name": "Deni Setiawan",
      "public_lat": -6.24,
      "public_lng": 106.98,
      "rating_avg": 5.0,
      "photo_url": "https://res.cloudinary.com/…/p1.webp",
      "photo_alt": "Foto Deni tersenyum di bengkel servis",
      "primary_skill": "Servis elektronik",
      "starting_price": 50000
    }
  ]
}
```

### P3 `GET /providers/:id`

|             |                                                                                                |
| ----------- | ---------------------------------------------------------------------------------------------- |
| Tujuan      | Profil lengkap provider: bio, keterampilan, layanan, jadwal, portofolio, preferensi komunikasi |
| Peran       | Publik                                                                                         |
| Requirement | FR-CUST-05, US-CUST-04, SP1-07                                                                 |
| Layar       | `/provider/:id`                                                                                |

Sukses `200`:

```json
{
  "data": {
    "id": "7f1a…",
    "display_name": "Deni Setiawan",
    "photo_url": "https://res.cloudinary.com/…/p1.webp",
    "photo_alt": "Foto Deni tersenyum di bengkel servis",
    "bio": "Servis kipas, rice cooker, dan setrika.",
    "communication_prefs": ["chat", "bisindo"],
    "city": "Kota Bekasi",
    "district": "Bekasi Timur",
    "public_lat": -6.24,
    "public_lng": 106.98,
    "service_radius_km": 10,
    "rating_avg": 5.0,
    "rating_count": 1,
    "skills": [{ "name": "Servis elektronik", "slug": "servis-elektronik" }],
    "services": [
      {
        "id": "s2…",
        "title": "Ganti kabel dan stop kontak",
        "category": { "name": "Servis Elektronik", "slug": "servis-elektronik" },
        "pricing_type": "fixed",
        "price_amount": 50000,
        "min_hours": null,
        "duration_estimate_min": 60,
        "service_mode": "at_customer"
      }
    ],
    "availability": [{ "day_of_week": 1, "start_time": "08:00", "end_time": "16:00" }],
    "portfolio": [
      {
        "id": "pf1…",
        "title": "Perbaikan kipas angin",
        "item_type": "work_result",
        "image_url": "https://res.cloudinary.com/…/pf1.webp",
        "image_alt": "Kipas angin berdiri yang sudah diperbaiki di atas meja kerja"
      }
    ]
  }
}
```

Hanya layanan `is_active = true` dari kategori aktif yang dikirim. `public_lat`/`public_lng` adalah koordinat asli yang dibulatkan 2 desimal (sekitar 1,1 km); `lat`, `lng`, `address_detail`, `alumni_reg_no`, dan `disability_type` tidak pernah dikirim. Error: `404 NOT_FOUND` jika provider tidak ada, belum verified, atau suspended.

### P5 `GET /provider/profile` dan `PUT /provider/profile`

|             |                                                      |
| ----------- | ---------------------------------------------------- |
| Tujuan      | Provider melihat dan mengubah profilnya sendiri      |
| Peran       | Provider (akun aktif untuk `PUT`, bukan `suspended`) |
| Requirement | FR-PROV-02, FR-PROV-03, SP1-07                       |
| Layar       | Dasbor provider, edit profil                         |

`GET` mengembalikan profil lengkap milik provider sendiri, termasuk data privat (`address_detail`, `lat`, `lng`, `disability_type`, `alumni_reg_no`, `phone`) dan `verification_status`.

`PUT` menerima sebagian field (minimal satu):

| Field                 | Tipe            | Aturan                                                           |
| --------------------- | --------------- | ---------------------------------------------------------------- |
| `display_name`        | string          | 2–100 karakter                                                   |
| `bio`                 | string \| null  | Maks 500 karakter                                                |
| `communication_prefs` | array           | Isi dari `chat`, `call`, `video_call`, `bisindo`, tanpa duplikat |
| `disability_type`     | string \| null  | Maks 50 karakter, privat                                         |
| `phone`               | string          | Format `+62`, disimpan di `users.phone`                          |
| `address_detail`      | string \| null  | Maks 500 karakter, privat                                        |
| `city`                | string          | 2–50 karakter                                                    |
| `district`            | string \| null  | Maks 50 karakter                                                 |
| `lat`, `lng`          | number \| null  | Wajib dikirim bersamaan; -90..90 dan -180..180                   |
| `service_radius_km`   | integer \| null | 1–500                                                            |

Setiap kali `lat`/`lng` berubah, server menghitung `public_lat`/`public_lng` dengan membulatkan ke 2 desimal, mis. `-6.238321, 106.975612` → `-6.24, 106.98`. Provider `verified` tidak boleh mengosongkan `address_detail` atau koordinat (`400`), sesuai CHECK `provider_profiles_verified_complete_check`. Sukses `200`: profil lengkap terbaru (bentuk `GET`). Foto profil diunggah lewat P7.

Error: `400 VALIDATION_ERROR`, `401 UNAUTHENTICATED`, `403 FORBIDDEN` (bukan provider), `403 ACCOUNT_SUSPENDED`, `404 NOT_FOUND` (profil belum ada).

### P6 `GET /provider/availability` dan `PUT /provider/availability`

Jadwal mingguan provider (`0` = Minggu … `6` = Sabtu). `PUT` mengganti seluruh jadwal sekaligus:

```json
{
  "availability": [
    { "day_of_week": 1, "start_time": "08:00", "end_time": "16:00" },
    { "day_of_week": 6, "start_time": "09:00", "end_time": "12:00" }
  ]
}
```

Aturan: jam berformat `HH:mm`, `end_time` > `start_time`, slot di hari yang sama tidak boleh tumpang tindih, maks 28 slot; daftar kosong berarti tidak ada jadwal. Sukses `200`: daftar slot terurut hari lalu jam (bentuk yang sama dipakai `availability` di P3).

Error: `400 VALIDATION_ERROR`, `401 UNAUTHENTICATED`, `403 FORBIDDEN`, `403 ACCOUNT_SUSPENDED`, `404 NOT_FOUND`.

### P7 `PUT /provider/photo`

|             |                                                         |
| ----------- | ------------------------------------------------------- |
| Tujuan      | Provider mengunggah foto profil ke Cloudinary           |
| Peran       | Provider (akun aktif, bukan `suspended`)                |
| Requirement | FR-PROV-02, FR-PROV-05, NFR-ACC-03, NFR-PERF-02, SP1-08 |
| Layar       | Dasbor provider, edit profil                            |

Request JSON: `{ "image": "data:image/jpeg;base64,…", "image_alt": "Foto Deni tersenyum di bengkel" }`. Gambar dikirim sebagai data URI base64 (mis. hasil `FileReader.readAsDataURL` di frontend), bukan multipart. Batas body khusus endpoint upload 8 MB; endpoint lain tetap 1 MB.

Aturan gambar: JPG, PNG, WebP, GIF, atau AVIF, maks 5 MB. `image_alt` wajib, 1–250 karakter setelah spasi di awal/akhir dibuang; kosong atau hanya spasi ditolak sebelum gambar dikirim ke Cloudinary. Cloudinary menyimpan gambar sebagai WebP, maks 1200 px, kualitas otomatis (target < 300 KB).

Sukses `200`: `{ "data": { "photo_url": "https://res.cloudinary.com/…/1.webp", "photo_alt": "Foto Deni tersenyum di bengkel" } }`. `photo_url` dan `photo_alt` ikut tampil di P3.

Error: `400 VALIDATION_ERROR`, `401 UNAUTHENTICATED`, `403 FORBIDDEN`, `403 ACCOUNT_SUSPENDED`, `404 NOT_FOUND` (profil belum ada), `503 SERVICE_UNAVAILABLE` ("Upload gambar belum diaktifkan." jika `CLOUDINARY_*` belum diisi, atau "Upload gambar gagal. Silakan coba lagi." jika Cloudinary menolak).

### P8 `GET`/`POST /provider/portfolio` dan `DELETE /provider/portfolio/:id`

Portofolio karya provider (`portfolio_items`). `GET` mengembalikan daftar milik provider sendiri, urut `sort_order`. `POST` mengunggah gambar ke Cloudinary lalu menyimpan karya di urutan terakhir:

```json
{
  "image": "data:image/jpeg;base64,…",
  "image_alt": "Kipas angin berdiri yang sudah diperbaiki di atas meja kerja",
  "title": "Perbaikan kipas angin",
  "description": "Ganti kapasitor dan bearing.",
  "item_type": "work_result"
}
```

Aturan gambar dan `image_alt` sama dengan P7. `title` 2–120 karakter, `description` opsional maks 500, `item_type` `work_result` atau `physical_product`. Sukses `201`: `{ "data": { "id", "title", "description", "item_type", "image_url", "image_alt", "sort_order" } }`. Karya tampil di `portfolio` pada P3.

`DELETE` menghapus karya milik provider sendiri (`200 { "deleted": true }`); karya provider lain atau id yang tidak ada dapat `404`. Berkas di Cloudinary belum ikut dihapus.

Error: sama dengan P7, ditambah `404 NOT_FOUND` untuk karya yang tidak ada.

### P9 `GET`/`POST /provider/services` dan `GET`/`PUT /provider/services/:id`

|             |                                               |
| ----------- | --------------------------------------------- |
| Tujuan      | Provider mengelola katalog layanannya sendiri |
| Peran       | Provider (akun aktif, bukan `suspended`)      |
| Requirement | FR-PROV-06, US-PROV-07, SP2-07                |
| Layar       | Dasbor provider, katalog layanan              |

`POST` menambah layanan:

```json
{
  "category_id": "uuid-kategori-aktif",
  "title": "Les BISINDO privat",
  "description": "Belajar bahasa isyarat dasar untuk keluarga.",
  "pricing_type": "hourly",
  "price_amount": 75000,
  "min_hours": 2,
  "duration_estimate_min": 120,
  "service_mode": "both"
}
```

Aturan: `category_id` wajib kategori aktif. `title` 3–120 karakter, `description` opsional maks 2000. `pricing_type` `fixed`, `starting_from`, atau `hourly`. `price_amount` rupiah bulat > 0 (untuk `hourly` berarti harga per jam). `min_hours` (1–24) wajib untuk `hourly` dan tidak boleh diisi untuk model lain. `duration_estimate_min` opsional 1–1440 menit. `service_mode` `at_customer`, `at_provider`, atau `both`. `is_active` opsional, default `true`.

Sukses `201`:

```json
{
  "data": {
    "id": "uuid",
    "title": "Les BISINDO privat",
    "description": "Belajar bahasa isyarat dasar untuk keluarga.",
    "pricing_type": "hourly",
    "price_amount": 75000,
    "min_hours": 2,
    "duration_estimate_min": 120,
    "service_mode": "both",
    "is_active": true,
    "category": { "id": "uuid", "name": "Pendidikan", "slug": "pendidikan", "is_active": true },
    "created_at": "…",
    "updated_at": "…"
  }
}
```

`GET /provider/services` mengembalikan semua layanan milik provider (termasuk yang nonaktif), yang aktif dulu lalu terbaru. `GET /provider/services/:id` mengembalikan satu layanan.

`PUT /provider/services/:id` mengubah sebagian field (minimal satu). Mengganti `pricing_type` dari `hourly` ke model lain otomatis mengosongkan `min_hours`; mengganti ke `hourly` wajib menyertakan `min_hours`. Pindah kategori hanya ke kategori aktif. Menonaktifkan layanan cukup `{ "is_active": false }`: layanan hilang dari L1/L2 dan tidak bisa dipesan, tapi barisnya tetap ada untuk riwayat booking. Tidak ada endpoint hapus.

Layanan tampil di L1, L2, dan P3 hanya jika layanan dan kategorinya aktif serta provider `verified` dan akunnya aktif.

Error: `400 VALIDATION_ERROR`, `401 UNAUTHENTICATED`, `403 FORBIDDEN`, `403 ACCOUNT_SUSPENDED`, `404 NOT_FOUND` (profil belum ada, atau layanan bukan milik provider ini).

#### P9b `PUT /provider/services/active` (nonaktifkan / aktifkan semua)

Body `{ "is_active": false }` mengubah semua layanan milik provider sekaligus; tambahkan `"ids": ["…"]` (1–100 uuid) untuk layanan terpilih saja. Id milik provider lain diabaikan. Pesanan yang sudah masuk tidak ikut dibatalkan.

Sukses `200`: `{ "changed": 3, "items": [ …daftar layanan seperti GET /provider/services ] }`.

### P11 `/provider/payment-accounts` (dihapus pada v0.2)

Tujuan pembayaran milik penyedia (rekening, e-wallet, QRIS) untuk pembayaran langsung sudah dihapus beserta tabelnya. Penyedia kini hanya menyimpan **rekening pencairan** lewat E5–E6 (bagian 8a), dan pelanggan selalu membayar lewat aplikasi (B4).

### P12 `PUT /provider/nik`

Provider mengisi atau memperbarui NIK untuk verifikasi admin. Body `{ "nik": "3275011205950001" }` (16 digit angka). NIK tidak disimpan sebagai teks biasa di database: backend menyimpannya sebagai `nik_encrypted` (AES-256-GCM) dan `nik_hash` (HMAC-SHA256 unik untuk mencegah duplikasi lintas akun).

Sukses `200`: `{ "has_nik": true, "nik_masked": "3275••••••••0001", "nik_submitted_at": "…" }`. `GET /provider/profile` berisi `has_nik`, `nik_masked` (bila sudah diisi, contoh `"3275••••••••0001"`), dan `nik_submitted_at` (tanpa nilai NIK mentah/hash/ciphertext). Error: `400 VALIDATION_ERROR` (bukan 16 digit angka), `409 CONFLICT` (NIK sudah dipakai akun penyedia lain atau akun sudah berstatus `verified`).

Admin: `GET /admin/providers` berisi `has_nik` dan `nik_submitted_at`; `GET /admin/providers/:id/nik` (AD12) mendekripsi dan mengembalikan `{ "nik": "3275011205950001", "submitted_at": "…" }` dengan `Cache-Control: no-store, private`. Setiap penayangan yang berhasil dicatat `view_provider_nik` di jejak audit. Error: `404 NOT_FOUND` (belum mengisi NIK), `503 SERVICE_UNAVAILABLE` (gagal dekripsi). `PUT /admin/providers/:id/verify` dengan `verified` ditolak `400` jika NIK belum diisi.

### P13 `GET /providers/:id/booked-slots`

Publik. Query wajib `date` (`YYYY-MM-DD`). Mengembalikan rentang jam yang sudah terisi pada tanggal itu supaya form booking tidak menawarkan jam penuh:

```json
{ "data": [{ "start_time": "09:00", "end_time": "11:00" }] }
```

Yang dihitung terisi: pesanan `paid`, `in_progress`, dan `pending_payment` yang batas bayarnya belum lewat (aturan yang sama dengan cek bentrok di B1). Tidak ada data pelanggan di respons. Penyedia yang tidak publik (belum `verified` atau akunnya nonaktif) dan id bukan UUID → `404 NOT_FOUND`; format tanggal salah → `400 VALIDATION_ERROR`.

### P14 `POST /provider/verification/resubmit`

Penyedia yang berstatus `rejected` mengajukan verifikasi ulang setelah memperbaiki datanya. Body kosong. Syaratnya sama dengan saat admin menyetujui (AD3): NIK sudah diisi (P12), `address_detail` terisi, dan titik lokasi peta ada.

Sukses `200`: profil seperti `GET /provider/profile`, dengan `verification_status` kembali `pending`. Error: `400 VALIDATION_ERROR` ("Lengkapi NIK, alamat lengkap, titik lokasi peta sebelum mengajukan verifikasi ulang.", hanya bagian yang belum ada), `409 CONFLICT` (profil tidak sedang `rejected`). Selama berstatus `rejected`, `GET /provider/profile` memuat `rejection_note` (alasan penolakan terakhir dari admin) supaya penyedia tahu apa yang harus diperbaiki; setelah pengajuan ulang nilainya `null`.

### P4 `GET /providers/:id/reviews`

|             |                               |
| ----------- | ----------------------------- |
| Tujuan      | Ulasan publik provider        |
| Peran       | Publik                        |
| Requirement | FR-CUST-05, FR-PROV-11        |
| Layar       | `/provider/:id` bagian ulasan |

Query: `page` (default 1), `limit` (default 10, maks 50), sama dengan L1 dan B2. Hanya review `is_hidden = false`; nama reviewer berupa nama depan + inisial. Urutan: terbaru dulu. Provider yang belum `verified` atau akunnya `suspended` → `404`.

Sukses `200`:

```json
{
  "data": [
    {
      "id": "r1…",
      "rating": 5,
      "comment": "Cepat, rapi, penjelasannya jelas.",
      "reviewer_name": "Citra P.",
      "service_title": "Servis kipas angin",
      "created_at": "2026-10-20T08:00:00.000Z"
    }
  ],
  "meta": { "page": 1, "limit": 10, "total_items": 1, "total_pages": 1 }
}
```

Error: `400 VALIDATION_ERROR` (`page`/`limit` tidak valid), `404 NOT_FOUND`.

### P10 `GET /provider/reviews`

Provider membaca riwayat ulasannya sendiri untuk dasbor (FR-PROV-11, issue #42), termasuk ulasan yang disembunyikan admin. Query dan `meta` sama dengan P4. Item P4 ditambah `booking_code`, `is_hidden`, dan `hidden_reason` (alasan dari moderasi admin, AD4). Error: `401 UNAUTHENTICATED`, `403 FORBIDDEN` (bukan provider), `404 NOT_FOUND` (profil belum ada).

---

## 7. Booking

Field kontak dan alamat di respons booking mengikuti **access matrix** di `data-model.md`, disesuaikan dengan status alur bayar di muka. Serializer server mengisi atau mengosongkan field berikut menurut status dan siapa yang meminta:

| Field respons                                                                        | `pending_payment`               | `paid`, `in_progress` | `completed`, `expired`, `cancelled`, `refunded`                  |
| ------------------------------------------------------------------------------------ | ------------------------------- | --------------------- | ---------------------------------------------------------------- |
| `customer.name` (dilihat provider)                                                   | Nama depan + inisial            | Nama lengkap          | Nama lengkap jika pernah `paid`, selain itu nama depan + inisial |
| `customer.phone` / `provider.phone` (untuk lawan transaksi)                          | `null`                          | Terisi                | `null`                                                           |
| `location.address`, `location.lat`, `location.lng` (`at_customer`, dilihat provider) | `null`, hanya `location.area`   | Terisi                | `null`, hanya `location.area`                                    |
| `provider.address_detail` (`at_provider`, dilihat customer)                          | `null`, hanya `city`/`district` | Terisi                | `null`                                                           |
| `price.commission`, `price.net`                                                      | Provider dan admin              | Provider dan admin    | Provider dan admin (customer selalu `null`)                      |

### B1 `POST /bookings`

|             |                                                   |
| ----------- | ------------------------------------------------- |
| Tujuan      | Customer membuat pesanan yang menunggu pembayaran |
| Peran       | Customer (`active`)                               |
| Requirement | FR-CUST-06, FR-CUST-07, US-CUST-05                |
| Layar       | Form booking dari `/provider/:id`                 |

Request body:

| Field                          | Tipe                           | Wajib              | Aturan                                                                                                                                                                                                                     |
| ------------------------------ | ------------------------------ | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `service_id`                   | uuid                           | ya                 | Layanan aktif milik provider `verified` dan `active`                                                                                                                                                                       |
| `scheduled_date`               | `YYYY-MM-DD`                   | ya                 | Tanggal yang benar-benar ada (mis. `2026-02-30` ditolak), tidak di masa lalu, paling jauh 90 hari dari hari ini (WIB)                                                                                                      |
| `start_time`                   | `HH:mm`                        | ya                 | Di dalam slot `provider_availability` hari tersebut dan pesanan selesai paling lambat di akhir slot (jam mulai + `quantity` jam; selain hourly dihitung 1 jam); jika tanggalnya hari ini, tidak sebelum jam sekarang (WIB) |
| `service_mode`                 | `at_customer` \| `at_provider` | ya                 | Diizinkan oleh `services.service_mode`                                                                                                                                                                                     |
| `quantity`                     | number                         | jika hourly        | Jam, kelipatan 0,5, ≥ `min_hours`; selain hourly selalu 1                                                                                                                                                                  |
| `location_area`                | string                         | jika `at_customer` | Kecamatan dan kota, 3–100 karakter                                                                                                                                                                                         |
| `location_address`             | string                         | jika `at_customer` | Alamat lengkap, 5–500 karakter                                                                                                                                                                                             |
| `location_lat`, `location_lng` | number                         | jika `at_customer` | Titik pin peta lokasi customer, dikirim berpasangan; dipakai penyedia untuk navigasi (`location.navigation_url` di B3)                                                                                                     |
| `customer_note`                | string                         | tidak              | Maks 500 karakter                                                                                                                                                                                                          |

Field `payment_method` dari v0.1 sudah tidak dipakai; semua pesanan dibayar lewat aplikasi (B4).

```json
{
  "service_id": "s5…",
  "scheduled_date": "2026-10-20",
  "start_time": "09:00",
  "service_mode": "at_customer",
  "quantity": 3,
  "location_area": "Bekasi Timur, Kota Bekasi",
  "location_address": "Jl. Melati No. 10, RT 02/RW 05",
  "location_lat": -6.2486,
  "location_lng": 107.0141,
  "customer_note": "Rumah pagar hijau."
}
```

Server mengisi `code`, `provider_id`, `pricing_type_snapshot`, `unit_price_snapshot`, `estimated_total`, `price_total` (= `estimated_total`), `commission_amount` (10% dari total, dibulatkan), `payment_due_at` (sekarang + 30 menit), dan menulis baris pertama `booking_status_history`. Klien tidak boleh mengirim field tersebut. Harga "mulai dari" dan "per jam" dibayar sebesar estimasi di muka, dan nilai itu menjadi total final.

Sukses `201`: objek booking seperti B3 dengan `status: "pending_payment"` dan `allowed_actions: ["pay", "cancel"]`. Lanjutkan dengan B4 untuk mendapat tautan bayar.

Error:

| HTTP | `code`              | Contoh pesan                                                                                                                                                                                                                                             |
| ---- | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 400  | `VALIDATION_ERROR`  | "Jam yang dipilih berada di luar jam operasional penyedia." / "Minimal 2 jam untuk layanan ini." / "Jam yang dipilih sudah lewat." / "Durasi pesanan melewati jam operasional penyedia (tutup pukul 16:00)."                                             |
| 401  | `UNAUTHENTICATED`   | "Silakan masuk dengan akun Customer untuk memesan layanan ini."                                                                                                                                                                                          |
| 403  | `FORBIDDEN`         | Pemanggil bukan customer                                                                                                                                                                                                                                 |
| 403  | `ACCOUNT_SUSPENDED` | "Akun Anda sedang ditangguhkan."                                                                                                                                                                                                                         |
| 404  | `NOT_FOUND`         | Layanan tidak ada, nonaktif, atau provider tidak publik                                                                                                                                                                                                  |
| 409  | `CONFLICT`          | "Anda sudah punya pesanan aktif ke penyedia ini di jam yang sama." (customer yang sama) / "Jam ini sudah terisi pesanan lain. Silakan pilih jam lain." (jam dipegang pesanan `paid`, `in_progress`, atau `pending_payment` yang belum lewat batas bayar) |

### B2 `GET /bookings`

|             |                                                                                      |
| ----------- | ------------------------------------------------------------------------------------ |
| Tujuan      | Daftar booking milik pemanggil (customer: yang ia buat; provider: yang masuk ke dia) |
| Peran       | Customer, Provider                                                                   |
| Requirement | FR-CUST-08, FR-PROV-07                                                               |
| Layar       | Riwayat pesanan customer, dasbor pesanan provider                                    |

Query: `status` (opsional, bisa koma: `paid,in_progress`; nilai: `pending_payment`, `paid`, `in_progress`, `completed`, `expired`, `cancelled`, `refunded`), `page`, `limit` (default 12, maks 50). Urut `scheduled_date` lalu `start_time` terbaru. `meta` berbentuk `{ page, limit, total_items, total_pages }`, sama dengan L1.

Sukses `200`: array booking (tanpa `history`) + `meta`. Field kontak mengikuti access matrix. Dasbor penyedia biasanya memfilter `paid,in_progress` karena pesanan `pending_payment` belum dibayar.

### B3 `GET /bookings/:id`

|             |                                            |
| ----------- | ------------------------------------------ |
| Tujuan      | Detail satu booking beserta riwayat status |
| Peran       | Pihak booking, Admin                       |
| Requirement | FR-CUST-08, FR-CUST-10, US-CUST-06         |
| Layar       | Detail pesanan customer dan provider       |

Contoh sukses `200`, dilihat customer saat status `paid`, mode `at_customer`:

```json
{
  "data": {
    "id": "b1…",
    "code": "DJC-48GKDX22",
    "status": "paid",
    "service": {
      "id": "s5…",
      "title": "Bersih-bersih rumah",
      "category": { "id": "c2…", "name": "Kebersihan", "slug": "kebersihan" }
    },
    "provider": {
      "id": "p3…",
      "display_name": "Asep Kurniawan",
      "photo_url": "https://res.cloudinary.com/…/p3.webp",
      "photo_alt": "Foto profil Asep Kurniawan",
      "rating_avg": 4.5,
      "rating_count": 2,
      "city": "Kota Bogor",
      "district": "Bogor Tengah",
      "phone": "+6281…",
      "address_detail": null
    },
    "customer": { "name": "Budi Santoso", "phone": "+6281…" },
    "scheduled_date": "2026-10-20",
    "start_time": "09:00",
    "service_mode": "at_customer",
    "location": {
      "area": "Bekasi Timur, Kota Bekasi",
      "address": "Jl. Melati No. 10, RT 02/RW 05",
      "lat": -6.2486,
      "lng": 107.0141,
      "navigation_url": null
    },
    "customer_note": "Rumah pagar hijau.",
    "pricing_type_snapshot": "hourly",
    "unit_price_snapshot": 40000,
    "quantity": 3,
    "estimated_total": 120000,
    "actual_quantity": null,
    "final_total": null,
    "price": { "total": 120000, "commission": null, "net": null },
    "payment": {
      "due_at": "2026-10-12T03:30:00.000Z",
      "paid_at": "2026-10-12T03:05:00.000Z",
      "refunded_at": null,
      "pay_url": null
    },
    "provider_done_at": null,
    "confirm_due_at": null,
    "completed_at": null,
    "cancelled_by": null,
    "status_reason": null,
    "allowed_actions": ["cancel"],
    "can_review": false,
    "created_at": "2026-10-12T03:00:00.000Z",
    "history": [
      {
        "from_status": null,
        "to_status": "pending_payment",
        "changed_by_role": "customer",
        "reason": null,
        "created_at": "2026-10-12T03:00:00.000Z"
      },
      {
        "from_status": "pending_payment",
        "to_status": "paid",
        "changed_by_role": "system",
        "reason": null,
        "created_at": "2026-10-12T03:05:00.000Z"
      }
    ],
    "server_now": "2026-10-12T03:10:00.000Z"
  }
}
```

Field yang ditambahkan pada v0.2:

| Field                 | Isi                                                                                                                                                                |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `price`               | `total` = nominal yang dibayar pelanggan. `commission` (komisi platform) dan `net` (pendapatan penyedia) hanya untuk provider dan admin; customer menerima `null`. |
| `payment.due_at`      | Batas bayar (30 menit sejak pesanan dibuat).                                                                                                                       |
| `payment.paid_at`     | Waktu notifikasi bayar sukses diterima.                                                                                                                            |
| `payment.refunded_at` | Waktu dana dikembalikan (status `refunded`).                                                                                                                       |
| `payment.pay_url`     | Hanya untuk customer saat `pending_payment` dan ada tagihan yang masih berlaku; selain itu `null`. Tagihan dibuat lewat B4.                                        |
| `provider_done_at`    | Waktu penyedia menandai pekerjaan selesai (S6).                                                                                                                    |
| `confirm_due_at`      | Batas konfirmasi pelanggan (24 jam sejak S6); lewat batas, sistem mengonfirmasi otomatis.                                                                          |
| `completed_at`        | Waktu pesanan selesai (S7 atau konfirmasi otomatis).                                                                                                               |
| `allowed_actions`     | Aksi yang boleh dilakukan pemanggil saat ini (lihat bagian 8). Frontend menampilkan tombol hanya dari daftar ini.                                                  |
| `server_now`          | Jam server saat respons dibuat. Dipakai frontend untuk hitung mundur batas bayar, supaya tidak bergantung pada jam perangkat.                                      |

Saat pesanan selesai, `final_total` = `price_total`; untuk layanan per jam, `actual_quantity` = `quantity` yang dibayar.

Admin boleh melihat detail booking mana pun (hanya baca). Error: `401 UNAUTHENTICATED`, `404 NOT_FOUND` (termasuk booking milik orang lain dan id bukan UUID).

**Status implementasi:** access matrix di awal bagian 7 diterapkan sama di B1, B2, B3, dan B4. Telepon customer dan provider, alamat customer (`location.address`, `lat`, `lng` untuk `at_customer`), dan `provider.address_detail` (untuk `at_provider`) hanya terisi untuk **lawan transaksi** saat status `paid` atau `in_progress`. Data milik sendiri selalu terlihat oleh pemiliknya. **Admin tidak melihat kontak maupun alamat** di endpoint ini. `location.navigation_url` (link Google Maps ke titik pin customer, tanpa API key) hanya diisi untuk provider selama lokasi customer terbuka. Endpoint publik (P3, P13, L1, L2) tidak pernah memuat telepon atau alamat. `can_review` bernilai `true` hanya untuk customer pemilik saat status `completed` dan booking belum diulas.

---

### 7a. Pembayaran lewat payment gateway

Keputusan 10 Desember 2026 (menggantikan pembayaran langsung ke penyedia dari revisi 27 November): pelanggan membayar ke platform lewat payment gateway sebelum pesanan diteruskan ke penyedia. Penyedia menerima pendapatan bersih (total dikurangi komisi 10%) setelah masa tahan, lalu mencairkannya ke rekening (bagian 8a). Untuk pengembangan dan demo dipakai **gateway tiruan** (`PAYMENT_GATEWAY=mock`); server menolak menyala di production bila gateway masih `mock`.

Alur singkat:

1. Customer membuat pesanan (B1) → `pending_payment`.
2. Customer meminta tautan bayar (B4) dan membuka `pay_url`.
3. Gateway mengirim notifikasi ke PG1 → pesanan `paid`, atau `expired` bila gagal/kedaluwarsa.
4. Gateway mengarahkan browser kembali ke `return_url`; frontend membaca ulang B3 (polling) sampai status berubah.

#### B4 `POST /bookings/:id/pay`

Customer pemilik pesanan meminta tagihan pembayaran. Body opsional `{ "return_url": "https://<FRONTEND_URL>/bookings/DJC-…/pembayaran" }`; harus berupa URL frontend aplikasi ini (sama dengan `FRONTEND_URL` atau path di bawahnya), maks 500 karakter. Default `${FRONTEND_URL}/bookings/:code/pembayaran`.

- Hanya saat status `pending_payment` dan batas bayar belum lewat.
- Tagihan yang masih berlaku dipakai ulang, jadi memanggil B4 berulang tidak membuat tagihan ganda.

Sukses `200`:

```json
{
  "data": {
    "pay_url": "http://localhost:5000/mock-gateway/pay/inv_…",
    "expires_at": "2026-10-12T03:30:00.000Z",
    "booking": { "…": "bentuk B3 tanpa history" }
  }
}
```

Error: `400 VALIDATION_ERROR` (`return_url` bukan URL aplikasi ini), `403 FORBIDDEN` (bukan customer), `404 NOT_FOUND` (pesanan orang lain), `409 INVALID_TRANSITION` (status bukan `pending_payment`), `409 PAYMENT_EXPIRED` ("Batas waktu pembayaran sudah lewat. Silakan pesan ulang.").

#### PG1 `POST /payments/webhook`

Dipanggil payment gateway, tanpa login. Body dibaca mentah (maks 100 KB) dan diverifikasi dengan header `X-Mock-Signature` = hex HMAC-SHA256(`MOCK_GATEWAY_SECRET`, body persis yang dikirim).

```json
{
  "event_id": "evt_…",
  "type": "invoice.paid",
  "invoice_id": "inv_…",
  "amount": 120000,
  "occurred_at": "2026-10-12T03:05:00.000Z"
}
```

`type` salah satu dari `invoice.paid`, `invoice.failed`, `invoice.expired`, `transfer.succeeded`, `transfer.failed` (dua terakhir untuk pencairan, bagian 8a; membawa `transfer_id` dan, bila gagal, `failure_reason`).

- `invoice.paid` → pesanan `paid`, `paid_at` diisi. `invoice.failed`/`invoice.expired` → pesanan `expired` dan jadwalnya dilepas.
- Notifikasi dengan `event_id` yang sama hanya diproses sekali; kiriman ulang dijawab `200 { "received": true, "duplicate": true, "result": "…" }`.
- Bayar sukses yang datang setelah pesanan sudah `expired`/`cancelled` (bayar terlambat) dikembalikan otomatis lewat refund gateway.
- Error: `401 INVALID_SIGNATURE`, `400 VALIDATION_ERROR` (bukan JSON atau field salah), `400 AMOUNT_MISMATCH` (nominal beda dengan tagihan).

#### Halaman bayar tiruan dan simulasi (hanya pengembangan)

- `GET /mock-gateway/pay/:invoiceId` (di luar `/api/v1`) menampilkan halaman bayar tiruan dengan pilihan **Bayar sukses**, **Gagal**, **Kedaluwarsa**, dan opsi kirim notifikasi dua kali. Hanya terpasang saat `PAYMENT_GATEWAY=mock` dan bukan production.
- `/api/v1/dev/sim/*` (jam aplikasi, jalankan job, paksa hasil transfer, reset data, ganti akun) hanya terpasang bila `DEV_SIMULATION` aktif dan bukan production. **`POST /dev/sim/login-as` bisa masuk sebagai akun siapa pun, jadi `DEV_SIMULATION=false` wajib di server publik mana pun (staging/demo).** Rinciannya di `docs/payment-flow.md` §10.

## 8. Status booking

Status: `pending_payment` → `paid` → `in_progress` → `completed`, dengan status akhir lain `expired`, `cancelled`, dan `refunded`. Setiap aksi memvalidasi status sekarang, peran, kepemilikan, dan status akun pemanggil, lalu menulis perubahan dan baris `booking_status_history` dalam satu transaksi database dengan baris dikunci (`SELECT … FOR UPDATE`), jadi dua aksi bersamaan tidak bisa melompati state machine.

Semua aksi mengembalikan `200` dengan objek booking terbaru (bentuk B3), dan bisa dipanggil dengan `POST` maupun `PUT`. Error umum: `401 UNAUTHENTICATED`, `403 ACCOUNT_SUSPENDED`, `403 FORBIDDEN` (peran yang tidak boleh melakukan aksi itu, termasuk admin), `404 NOT_FOUND`, `409 INVALID_TRANSITION`.

| #   | Endpoint                     | Dari → Ke                                                                     | Peran                                                                                                               | Body                | Validasi khusus                                                                                                                                         |
| --- | ---------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S3  | `POST /bookings/:id/start`   | paid → in_progress                                                            | Provider pemilik                                                                                                    | –                   | Hari ini ≥ `scheduled_date` (WIB), jika belum `400 VALIDATION_ERROR`                                                                                    |
| S6  | `POST /bookings/:id/finish`  | in_progress (tetap)                                                           | Provider pemilik                                                                                                    | –                   | Mengisi `provider_done_at` dan `confirm_due_at` (+24 jam); tidak menulis riwayat karena status tidak berubah. Sudah ditandai → `409 INVALID_TRANSITION` |
| S7  | `POST /bookings/:id/confirm` | in_progress → completed                                                       | Customer pemilik                                                                                                    | –                   | Hanya setelah S6. Mengisi `completed_at`, `final_total`, dan mencatat pendapatan penyedia (bagian 8a)                                                   |
| S5  | `POST /bookings/:id/cancel`  | pending_payment → cancelled; paid/in_progress → refunded (dana kembali penuh) | Customer: dari `pending_payment` atau `paid`. Provider: dari `paid`, atau `in_progress` yang belum ditandai selesai | `{ "reason": "…" }` | `reason` wajib ≥ 10 karakter bila provider; opsional bila customer. Pembatalan `pending_payment` juga mematikan tagihan yang masih terbuka              |

`allowed_actions` di respons booking mengikuti aturan yang sama:

| Peminta  | Aksi dan syaratnya                                                                                                                                                             |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Customer | `pay` (pending_payment, batas bayar belum lewat), `cancel` (pending_payment atau paid), `confirm` (in_progress dan sudah ditandai selesai), `review` (completed, belum diulas) |
| Provider | `start` (paid dan tanggal jadwal sudah tiba), `finish` (in_progress, belum ditandai), `cancel` (paid, atau in_progress yang belum ditandai)                                    |
| Admin    | `refund` (completed, lewat AD13)                                                                                                                                               |

Perubahan status oleh sistem (job otomatis tiap 60 detik, `changed_by_role: "system"` di riwayat):

- **Kedaluwarsa pembayaran:** `pending_payment` yang lewat `payment_due_at` → `expired`, tagihan di gateway ikut dimatikan.
- **Konfirmasi otomatis:** `in_progress` yang lewat `confirm_due_at` → `completed`, dengan pencatatan pendapatan yang sama seperti S7.
- **Suspend akun oleh admin (AD5):** pesanan `pending_payment` → `cancelled`; `paid`/`in_progress` → `refunded`; `cancelled_by = admin`.

Job pembatalan otomatis 24 jam untuk pesanan `requested` (v0.1, `AUTO_CANCEL_INTERVAL_MINUTES`) sudah dihapus karena status `requested` tidak ada lagi.

### 8a. Pendapatan dan pencairan penyedia

Semua endpoint di bagian ini khusus provider yang aktif (`requireAuth` + `requireRole('provider')` + `requireActiveUser`). Provider tanpa profil → `404 NOT_FOUND`.

Aturan uang (bilangan bulat rupiah):

- Saat pesanan `completed`, pendapatan penyedia dicatat dua baris: `earning` (+total) dan `commission` (−10%). Keduanya **tertahan 3 hari** (72 jam) sejak selesai.
- Saldo dihitung dari catatan yang hanya bisa ditambah (ledger), tidak disimpan sebagai angka tunggal: **Tertahan**, **Siap dicairkan** (boleh minus setelah refund admin), **Sedang diproses**, **Sudah dicairkan**.
- Pencairan minimal Rp50.000 dengan biaya Rp2.500 per pencairan. Pencairan otomatis berjalan tiap **Senin 08.00 WIB** untuk penyedia yang memenuhi syarat.
- Refund admin setelah selesai (AD13) menambah baris `refund_clawback` sebesar pendapatan bersih pesanan itu.

**E1 `GET /provider/earnings/summary`**

```json
{
  "data": {
    "held": 108000,
    "available": 135000,
    "processing": 0,
    "paid_out": 90000,
    "minimum": 50000,
    "fee": 2500,
    "next_scheduled_payout_at": "2026-12-14T01:00:00.000Z",
    "can_withdraw": true,
    "reason": null,
    "reason_message": null,
    "reason_detail": null,
    "last_failed_payout": null
  }
}
```

Bila tidak bisa mencairkan, `can_withdraw: false`, `reason` berisi kode (tabel di E4), `reason_message` kalimat siap tampil, dan `reason_detail` objek lengkapnya. `last_failed_payout` (`{ id, amount, failure_reason, completed_at }`) diisi bila ada pencairan gagal dalam 7 hari terakhir, untuk banner di dasbor.

**E2 `GET /provider/earnings/transactions`**: query `type` (`earning`, `commission`, `payout`, `payout_reversal`, `refund_clawback`), `status` (`held`/`available`), `page`, `limit` (default 20, maks 50). Terbaru dulu. Item: `{ id, type, amount (bertanda), available_at, status, note, created_at, booking_id, booking_code, service_title, payout_id }`.

**E3 `GET /provider/earnings/bookings/:bookingId`**: rincian pendapatan satu pesanan milik provider: `{ booking_id, booking_code, service_title, price_total, commission, net, available_at, status, clawback }`. Pesanan yang belum selesai atau milik orang lain → `404 NOT_FOUND`.

**E4 `POST /provider/payouts`**: header wajib `Idempotency-Key` (8–80 karakter huruf, angka, `-`, `_`); body opsional `{ "amount": 100000 }`, default seluruh saldo Siap dicairkan. Kunci yang sama mengembalikan pencairan yang sudah ada (`200`) tanpa membuat baru; pencairan baru → `201`. Dua permintaan bersamaan dikunci per penyedia, jadi saldo tidak bisa dicairkan dua kali.

Bentuk pencairan (juga item `GET /provider/payouts`, berpaginasi `page`, `limit` default 20):

```json
{
  "id": "…",
  "status": "processing",
  "amount": 135000,
  "fee": 2500,
  "net_amount": 132500,
  "bank": { "bank_code": "BCA", "bank_name": "BCA", "masked": "****1234" },
  "failure_reason": null,
  "requested_at": "…",
  "completed_at": null,
  "source": "manual"
}
```

`status`: `requested` → `processing` → `succeeded` atau `failed` (diperbarui lewat notifikasi `transfer.*` di PG1). Pencairan gagal mengembalikan dananya ke Siap dicairkan. `source`: `manual` (E4) atau `scheduled` (Senin 08.00 WIB).

Penolakan `422 PAYOUT_REJECTED`, `details: [{ reason, … }]`, alasan pertama yang berlaku:

| `reason`                | Data tambahan | Pesan                                                                  |
| ----------------------- | ------------- | ---------------------------------------------------------------------- |
| `NO_BANK_ACCOUNT`       | –             | "Tambahkan rekening bank terlebih dahulu."                             |
| `BANK_ACCOUNT_COOLDOWN` | `usable_from` | "Rekening baru bisa dipakai mulai Minggu, 13 Desember 2026 10.00 WIB." |
| `NEGATIVE_BALANCE`      | `amount`      | "Ada potongan Rp27.000 dari pendapatan berikutnya."                    |
| `BELOW_MINIMUM`         | `minimum`     | "Minimal pencairan Rp50.000."                                          |
| `EXCEEDS_AVAILABLE`     | `available`   | "Jumlah melebihi pendapatan yang siap dicairkan."                      |

Error lain: `400 VALIDATION_ERROR` (header `Idempotency-Key` tidak ada/salah format, `amount` bukan bilangan bulat positif).

**E5 `GET /provider/bank-account`** → `{ "active": Rekening | null, "pending": Rekening | null }`, dengan Rekening = `{ id, bank_code, bank_name, masked, holder_name, usable_from, usable_now, status }`. Nomor rekening lengkap tidak pernah dikirim (hanya `masked`, mis. `****1234`); di database disimpan terenkripsi.

**E5 `POST /provider/bank-account`** body `{ "bank_code": "BCA", "account_number": "1234567890", "holder_name": "Asep Kurniawan" }`. `bank_code`: `BCA`, `BNI`, `BRI`, `MANDIRI`, `BSI`, `CIMB`, `PERMATA`, `BJB`; nomor 6–20 digit; nama 3–100 karakter. Membuat rekening `pending_otp` (pengajuan lama yang belum diverifikasi dibatalkan) dan mengirim OTP 6 digit ke email penyedia, berlaku 10 menit. Sukses `202`: `{ "pending": Rekening, "otp_expires_at": "…" }`.

**E6 `POST /provider/bank-account/verify-otp`** body `{ "code": "123456" }`. Maksimal 5 percobaan. Benar → rekening `active` (yang lama menjadi `replaced`) dan baru bisa dipakai mencairkan **24 jam** kemudian (`usable_from`). Sukses `200`: bentuk sama dengan `GET /provider/bank-account`. Error: `400 OTP_INVALID` ("Kode OTP salah. Sisa 3 percobaan."), `404 NOT_FOUND` (tidak ada rekening yang menunggu verifikasi), `410 OTP_EXPIRED`, `429 OTP_LOCKED`.

---

## 9. Review

### R1 `POST /bookings/:id/review`

|             |                                                                        |
| ----------- | ---------------------------------------------------------------------- |
| Tujuan      | Customer memberi rating dan ulasan setelah layanan selesai             |
| Peran       | Customer pemilik booking (`active`)                                    |
| Requirement | FR-CUST-11, US-CUST-07                                                 |
| Layar       | Detail pesanan customer, form ulasan (muncul jika `can_review = true`) |

Request: `{ "rating": 5, "comment": "Cepat, rapi, penjelasannya jelas." }`

| Field     | Aturan                       |
| --------- | ---------------------------- |
| `rating`  | Integer 1–5, wajib           |
| `comment` | Maks 1000 karakter, opsional |

`customer_id` dan `provider_id` diisi server dari booking. Server menghitung ulang `rating_avg` (rata-rata 1 desimal) dan `rating_count` provider dari ulasan yang tidak disembunyikan, dalam transaksi yang sama. Baris provider dikunci (`FOR UPDATE`) di awal transaksi, jadi ulasan bersamaan untuk provider yang sama tersimpan bergantian tanpa deadlock. Endpoint juga bisa dipanggil sebagai `POST /bookings/:id/reviews` (issue #13). Hanya customer pemilik booking; customer lain mendapat `404`, provider/admin `403`.

Sukses `201`:

```json
{
  "data": {
    "id": "r1…",
    "booking_id": "b4…",
    "rating": 5,
    "comment": "Cepat, rapi, penjelasannya jelas.",
    "is_hidden": false,
    "created_at": "2026-10-20T08:00:00.000Z"
  }
}
```

Error: `400 VALIDATION_ERROR`, `401 UNAUTHENTICATED`, `403 ACCOUNT_SUSPENDED`, `404 NOT_FOUND`, `409 INVALID_TRANSITION` (booking belum `completed`), `409 CONFLICT` (booking sudah diulas).

---

## 9a. Admin dan tata kelola (BE-09)

Semua endpoint di bagian ini khusus admin (`requireAuth` + `requireRole('admin')` + `requireActiveUser()`): tanpa token `401`, bukan admin `403 FORBIDDEN`, admin `suspended` `403 ACCOUNT_SUSPENDED`. Setiap perubahan dicatat append-only ke `admin_actions` dalam transaksi yang sama.

| #    | Endpoint                          | Aksi `admin_actions`                | Ringkas                                              |
| ---- | --------------------------------- | ----------------------------------- | ---------------------------------------------------- |
| AD1  | `GET /admin/dashboard`            | –                                   | Ringkasan metrik user, provider, booking, dan ulasan |
| AD2  | `POST /admin/providers`           | `create_provider`                   | Admin membuat akun mitra (API-04), profil `pending`  |
| AD3  | `PUT /admin/providers/:id/verify` | `verify_provider`/`reject_provider` | Verifikasi atau tolak mitra                          |
| AD4  | `PUT /admin/reviews/:id/moderate` | `hide_review`/`unhide_review`       | Sembunyikan/tampilkan ulasan, rating dihitung ulang  |
| AD5  | `PUT /admin/users/:id/suspend`    | `suspend_user`                      | Tangguhkan akun, booking aktif dibatalkan/direfund   |
| AD6  | `PUT /admin/users/:id/activate`   | `activate_user`                     | Aktifkan kembali akun                                |
| AD7  | `GET /admin/providers`            | –                                   | Daftar mitra untuk tabel verifikasi                  |
| AD8  | `GET /admin/reviews`              | –                                   | Daftar ulasan untuk moderasi                         |
| AD9  | `GET /admin/users`                | –                                   | Daftar akun untuk penangguhan                        |
| AD10 | `GET /admin/bookings`             | –                                   | Monitoring semua pesanan lintas akun (hanya baca)    |
| AD11 | `GET /admin/audit`                | –                                   | Jejak audit `admin_actions` (hanya baca)             |
| AD12 | `GET /admin/providers/:id/nik`    | `view_provider_nik`                 | Lihat NIK mitra saat verifikasi (lihat P12)          |
| AD13 | `POST /admin/bookings/:id/refund` | `refund_booking`                    | Refund sengketa pesanan selesai                      |

**AD1** sukses `200`:

```json
{
  "data": {
    "users": { "total": 11, "customers": 4, "providers": 6, "admins": 1, "suspended": 0 },
    "providers": { "pending": 1, "verified": 4, "rejected": 1 },
    "bookings": {
      "total": 9,
      "pending_payment": 1,
      "paid": 1,
      "in_progress": 1,
      "completed": 3,
      "expired": 1,
      "cancelled": 1,
      "refunded": 1
    },
    "reviews": { "total": 2, "hidden": 1, "average_rating": 5.0 }
  }
}
```

**AD2** request: `{ "name", "email", "phone", "password", "alumni_reg_no", "city" }` (aturan sama dengan register untuk nama, email, telepon, dan kata sandi awal; `alumni_reg_no` wajib maks 50; `city` wajib). Kata sandi di-hash bcrypt. Sukses `201`: `{ "user": { "id", "role": "provider", "name", "email", "phone", "status" }, "provider_profile": { "id", "verification_status": "pending" } }`. Email ganda `409 CONFLICT`. Mitra lalu melengkapi lokasi lewat P5 sebelum bisa diverifikasi.

**AD3** request: `{ "status": "verified" }` atau `{ "status": "rejected", "note": "…" }`. Penolakan wajib `note` minimal 10 karakter (FR-ADM-02). `verified` ditolak `400` jika `address_detail` atau koordinat belum ada (sesuai CHECK `provider_profiles_verified_complete_check`). Server mengisi `verified_by` dan `verified_at`. Sukses `200`: `{ "id", "display_name", "verification_status", "verified_by", "verified_at" }`.

**AD4** request: `{ "is_hidden": true, "reason": "…" }` (alasan wajib minimal 10 karakter saat menyembunyikan) atau `{ "is_hidden": false }`. `rating_avg`/`rating_count` provider dihitung ulang tanpa ulasan tersembunyi, dalam transaksi yang sama. Baris provider dikunci (`FOR UPDATE`) di awal transaksi, sama seperti R1, supaya tidak deadlock dengan ulasan baru untuk provider yang sama. Status yang sama dengan sekarang → `409 CONFLICT`.

**AD5** request: `{ "reason": "…" }` (wajib minimal 10 karakter). Booking aktif milik akun itu (sebagai customer maupun provider) dihentikan dengan `cancelled_by = admin`: `pending_payment` → `cancelled`, `paid`/`in_progress` → `refunded` (dana pelanggan dikembalikan penuh) (pembatalan dipicu aksi admin, jadi dicatat sebagai admin, bukan `system`; RBAC-09), `status_reason`, dan riwayat status. Sukses `200`: `{ "user": { …, "status": "suspended" }, "cancelled_bookings": 2 }`. Admin tidak bisa menangguhkan akunnya sendiri atau admin lain (`403`); akun yang sudah ditangguhkan → `409`.

**AD6** body opsional `{ "reason": "…" }`; mengaktifkan kembali akun (booking yang sudah dibatalkan tidak dipulihkan).

**AD7–AD9 (daftar untuk tabel admin, FE-05).** Semua memakai `page` (default 1) dan `limit` (default 12, maks 50); `meta` sama dengan B2 dan L1: `{ "page", "limit", "total_items", "total_pages" }`. Hasil kosong tetap `200` dengan `data: []`. Query tidak valid → `400 VALIDATION_ERROR`.

- **AD7** `GET /admin/providers?status=pending&q=…`: `status` (`pending`/`verified`/`rejected`, opsional), `q` (nama tampilan, email, atau nomor alumni). Urutan: paling lama mendaftar dulu (antrean verifikasi). Item: `{ "id", "display_name", "alumni_reg_no", "city", "district", "address_detail", "has_location", "has_photo", "has_portfolio", "has_service", "has_schedule", "has_nik", "nik_submitted_at", "verification_status", "verified_at", "rating_avg", "rating_count", "created_at", "user": { "id", "name", "email", "phone", "status" } }`. Nomor alumni, alamat, status kelengkapan profil/NIK, dan kontak dikirim karena admin perlu meninjaunya saat verifikasi (FR-ADM-02); `has_location` menandai mitra yang sudah bisa diverifikasi (AD3). Koordinat mentah (`lat`, `lng`) dan nilai NIK tidak dikirim di daftar ini.
- **AD8** `GET /admin/reviews?hidden=true&provider_id=…`: `hidden` (`true`/`false`, opsional; tanpa filter ulasan tersembunyi ikut tampil), `provider_id` (UUID). Urutan: terbaru dulu. Item: `{ "id", "booking_id", "booking_code", "rating", "comment", "is_hidden", "hidden_reason", "created_at", "provider": { "id", "display_name" }, "customer": { "id", "name" } }`.
- **AD9** `GET /admin/users?role=provider&status=active&q=…`: `role`, `status` (`active`/`suspended`), `q` (nama atau email). Urutan: terbaru dulu. Item: `{ "id", "role", "name", "email", "phone", "status", "created_at" }`.
- **AD10** `GET /admin/bookings?status=paid,in_progress&q=…&date_from=2026-11-01&date_to=2026-11-30`: `status` (satu atau beberapa dari `pending_payment`, `paid`, `in_progress`, `completed`, `expired`, `cancelled`, `refunded`, dipisah koma), `q` (kode pesanan, nama customer, nama provider, atau judul layanan), `date_from`/`date_to` (`YYYY-MM-DD`, rentang `scheduled_date`, inklusif; `date_from` tidak boleh setelah `date_to`). Urutan: jadwal terbaru dulu. Item: `{ "id", "code", "status", "scheduled_date", "start_time", "service_mode", "location_area", "pricing_type_snapshot", "estimated_total", "final_total", "price": { "total", "commission", "net" }, "payment": { "due_at", "paid_at", "refunded_at" }, "provider_done_at", "completed_at", "cancelled_by", "status_reason", "created_at", "updated_at", "service": { "id", "title" }, "category": { "id", "name" }, "provider": { "id", "display_name", "city" }, "customer": { "id", "name" } }`. Alamat lengkap, koordinat, dan nomor telepon tidak dikirim; admin membuka detail lewat B3.
- **AD11** `GET /admin/audit?action=suspend_user&target_type=user&target_id=…&admin_id=…`: semua filter opsional; `action` salah satu nilai enum `admin_actions.action`, `target_type` (`user`/`provider_profile`/`review`/`category`/`booking`). Urutan: terbaru dulu. Item: `{ "id", "action", "target_type", "target_id", "target_code", "note", "created_at", "admin": { "id", "name" } }`. `target_code` berisi kode pesanan (mis. `DJC-48GKDX22`) bila `target_type = booking`, selain itu `null`.
- **AD13** `POST /admin/bookings/:id/refund` body `{ "reason": "…" }` (10–500 karakter). Hanya pesanan `completed` → `refunded`: dana pelanggan dikembalikan penuh lewat gateway, dan pendapatan bersih penyedia ditarik lewat baris `refund_clawback` (saldo Siap dicairkan bisa menjadi minus bila dana sudah dicairkan; pencairan berikutnya ditolak `NEGATIVE_BALANCE` sampai tertutup pendapatan baru). Sukses `200`: `{ "id", "code", "status": "refunded", "refunded_at", "clawback" }`. Error: `409 INVALID_TRANSITION` ("Hanya pesanan selesai yang bisa direfund admin."), `409 PAYMENT_NOT_FOUND`, `502 GATEWAY_ERROR`.

Error umum: `400 VALIDATION_ERROR`, `401 UNAUTHENTICATED`, `403 FORBIDDEN`, `403 ACCOUNT_SUSPENDED`, `404 NOT_FOUND` (id tidak ada atau bukan UUID), `409 CONFLICT`.

---

## 9b. Chat per booking (BE-10)

Issue #32. Percakapan customer ↔ provider per booking, lewat REST dan Socket.io. Semua endpoint wajib login.

| #   | Endpoint                            | Siapa                      | Ringkas                                                      |
| --- | ----------------------------------- | -------------------------- | ------------------------------------------------------------ |
| CH1 | `GET /bookings/:id/messages`        | Customer, provider, admin  | Riwayat pesan, urut lama → baru                              |
| CH2 | `POST /bookings/:id/messages`       | Customer, provider (aktif) | Kirim pesan, broadcast `new_message` ke `booking:<id>`       |
| CH3 | `PATCH /bookings/:id/messages/read` | Customer, provider (aktif) | Tandai pesan yang diterima dibaca, broadcast `messages_read` |
| CH4 | `GET /chat/inbox`                   | Customer, provider         | Daftar percakapan dengan pesan terakhir dan unread           |

Aturan:

- Booking tidak ada atau id bukan UUID `404 NOT_FOUND`. Ada tapi pemanggil bukan partisipan `403 FORBIDDEN` (sesuai issue #32). Ini beda dengan B3, yang menjawab 404.
- Admin hanya membaca. CH2/CH3 oleh admin `403`. Akun `suspended` boleh membaca, tapi CH2/CH3 ditolak `403 ACCOUNT_SUSPENDED`.
- CH2 hanya saat status `paid` atau `in_progress` (percakapan dibuka setelah pesanan dibayar). Status lain `400 CHAT_READ_ONLY`.
- `message_text` 1–1000 karakter setelah dibersihkan: tag HTML/`<script>` dan karakter kontrol dibuang, lalu di-trim.
- `provider_disability_type` (CH1) dan `counterpart.disability_type` (inbox) untuk customer hanya terisi setelah booking dibayar (`paid`, `in_progress`, `completed`); sebelumnya `null` (QA-02 R-12, data pribadi spesifik UU PDP). Provider dan admin selalu menerimanya.

CH1 query: `limit` (1–100, default 50), `before_id` (id pesan, ambil pesan yang lebih lama). Respons:

```json
{
  "data": {
    "booking": { "id": "…", "code": "DJC-0003", "status": "in_progress", "can_send": true },
    "provider_disability_type": "tunadaksa",
    "messages": [
      {
        "id": "…",
        "booking_id": "…",
        "sender_id": "…",
        "sender_role": "provider",
        "message_text": "Saya sudah sampai, sedang mulai masak.",
        "is_read": false,
        "read_at": null,
        "created_at": "2026-11-04T06:30:00.000Z"
      }
    ]
  },
  "meta": { "limit": 50, "has_more": false, "next_before_id": null }
}
```

CH3 respons: `{ "data": { "booking_id", "reader_id", "reader_role", "read_at", "count" } }`.

CH4 query `page`, `limit` (maks 50). Isinya booking milik pemanggil yang masih berjalan atau sudah punya pesan, diurutkan dari aktivitas terakhir. Tiap item berisi `booking { id, code, status, service_title }`, `counterpart` (provider: `name`, `photo_url`, `photo_alt`, `disability_type`; customer: `name`, disingkat "Budi S." sebelum pesanan pernah dibayar), `last_message`, `unread_count`, dan `can_send`.

Socket.io (path `/socket.io`, port API). Handshake membaca cookie `djc_token`, `auth.token`, atau header `Authorization: Bearer`. Tanpa token valid, koneksi ditolak (`connect_error`, `data.code = UNAUTHENTICATED`). Token juga dicek ulang di setiap event: jika sudah dicabut setelah tersambung (logout, ganti atau reset kata sandi), event dibalas `{ ok: false, error: { code: "UNAUTHENTICATED" } }` lalu koneksi diputus.

| Event klien    | Payload                     | Server                                                          |
| -------------- | --------------------------- | --------------------------------------------------------------- |
| `join_room`    | `{ booking_id }`            | Cek partisipan (aturan CH1), lalu `socket.join('booking:<id>')` |
| `send_message` | `{ booking_id, text }`      | Aturan CH2, broadcast `new_message` (bentuk pesan CH1)          |
| `typing`       | `{ booking_id, is_typing }` | Wajib sudah join, broadcast `user_typing` ke peserta lain       |
| `mark_read`    | `{ booking_id }`            | Aturan CH3, broadcast `messages_read`                           |
| `leave_room`   | `{ booking_id }`            | Keluar room                                                     |

Setiap koneksi juga masuk room `user:<id>` dan menerima `inbox_updated { booking_id, message }` setiap ada pesan baru di bookingnya. Error event dikirim lewat callback ack (`{ ok: false, error: { code, message } }`), atau event `chat_error` kalau tidak ada ack.

---

## 10. Hubungan Flow → Layar → Endpoint

| Flow       | Layar                                                                           | Endpoint              |
| ---------- | ------------------------------------------------------------------------------- | --------------------- |
| Akun       | `/register`, `/login`, header/navbar                                            | A1, A2, A3, A4        |
| Search     | Homepage, `/services`                                                           | C1, P1                |
| Location   | Peta sebaran                                                                    | C1, P2                |
| Provider   | `/provider/:id`                                                                 | P3, P4                |
| Booking    | Form booking, riwayat pesanan customer, dasbor pesanan provider, detail pesanan | B1–B3, P13, S3, S5–S7 |
| Bayar      | Halaman menunggu pembayaran, halaman bayar gateway                              | B4, PG1, B3 (polling) |
| Pendapatan | Dasbor penyedia: Pendapatan, Rekening, Riwayat pencairan                        | E1–E6                 |
| Review     | Detail pesanan customer, `/provider/:id`                                        | R1, P4                |

---

## 11. Di luar kontrak core flow (rencana, belum dirinci)

| Area                                 | Endpoint rencana                                                                                                     | Issue/backlog         |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------- | --------------------- |
| Admin membuat akun mitra             | Sudah ada di bagian 9a (AD2, `POST /admin/providers`)                                                                | API-04                |
| Jadwal, layanan, portofolio provider | Sudah ada di P6 (jadwal), P8 (portofolio), dan P9 (layanan)                                                          | FR-PROV-04–06, SP1-08 |
| Admin verifikasi dan moderasi        | Sudah ada di bagian 9a (AD1, AD3–AD6)                                                                                | FR-ADM-01–06          |
| Email reset/verifikasi               | Reset sudah ada (A5–A6, SMTP atau tautan di terminal); penyedia email final dan verifikasi email menunggu STK-OPN-03 | –                     |
| Payment gateway                      | Alur sudah ada dengan gateway tiruan (bagian 7a, 8a); integrasi gateway asli (sandbox penyedia pembayaran) belum     | STR-01                |

---

## 12. Keputusan dan pertanyaan untuk review

| ID     | Pertanyaan                                     | Usulan draft                                                                                                                         | Reviewer      | Status       |
| ------ | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ------------- | ------------ |
| API-01 | Mekanisme token (STK-04)                       | JWT sudah disepakati tim (review PM di deonaja/difabel-jabar-connect#11). Usulan penyimpanan: cookie HttpOnly, Bearer tetap diterima | Full-stack    | `Proposed`   |
| API-08 | Auto-cancel booking `requested` setelah 24 jam | Digantikan alur bayar di muka: tidak ada status `requested`; pesanan tak dibayar kedaluwarsa 30 menit (bagian 8)                     | PM + SE       | `Digantikan` |
| API-02 | Cookie lintas domain Vercel ↔ Railway          | `SameSite=None; Secure` atau rewrite Vercel; diputuskan di SP1-10                                                                    | Full-stack    | `Proposed`   |
| API-03 | Login akun suspended                           | Boleh login, baca saja (ikut data model dan SP1-05; bertentangan dengan system flow 2.1 dan US-ADM-04)                               | SE            | `Proposed`   |
| API-04 | Pendaftaran provider                           | Akun mitra dibuat admin (keputusan tim, 26 Okt 2026); endpoint admin menyusul. `POST /auth/register` hanya untuk customer            | SE + Product  | `Diputuskan` |
| API-05 | Pencarian per provider atau per layanan        | Per layanan: `GET /services` (L1) dibuat di BE-05 sesuai issue #10; `GET /providers` (P1)                                            | SE + Frontend | `Proposed`   |
| API-06 | Bentuk endpoint transisi status                | Satu endpoint per aksi (`/accept`, `/reject`, …)                                                                                     | Full-stack    | `Proposed`   |
| API-07 | Data milik orang lain                          | `404`, bukan `403`                                                                                                                   | SE            | `Proposed`   |
| API-09 | Alur pembayaran                                | Bayar di muka lewat gateway, tanpa terima/tolak penyedia; COD/transfer/QRIS langsung dihapus; estimasi = total final (10 Des 2026)   | PM + SE       | `Diputuskan` |
| API-10 | Pencairan dana penyedia                        | Komisi 10%, tahan 3 hari, minimal Rp50.000, biaya Rp2.500, otomatis Senin 08.00 WIB; rekening diverifikasi OTP + jeda 24 jam         | PM + SE       | `Diputuskan` |
