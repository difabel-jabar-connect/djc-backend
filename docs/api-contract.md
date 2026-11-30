# Difabel Jabar Connect — API Contract

## Kendali dokumen

| Atribut         | Nilai                                                                                                                                                                                                                                  |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pemilik dokumen | Backend (deonaja/difabel-jabar-connect#15)                                                                                                                                                                                             |
| Pemeriksa       | Software Engineering (kesesuaian requirement dan flow), Full-stack (integrasi Express dan React/Vite)                                                                                                                                  |
| Versi           | Draft v0.1                                                                                                                                                                                                                             |
| Status          | `Proposed`                                                                                                                                                                                                                             |
| Target          | Baseline v1 setelah review SE dan Full-stack, paling lambat 25 Oktober 2026                                                                                                                                                            |
| Acuan           | Di repository dokumentasi [deonaja/difabel-jabar-connect](https://github.com/deonaja/difabel-jabar-connect): `docs/technical/data-model.md`, `docs/requirements/*` (deonaja/difabel-jabar-connect#11), notulen Week 1 (4 Oktober 2026) |

Kontrak ini hanya mencakup **core flow** `Search → Provider → Location → Booking → Review` beserta autentikasi. Endpoint pengelolaan provider, admin, dan Cloudinary didaftar di bagian akhir sebagai rencana, belum dirinci.

Seluruh endpoint di dokumen ini berstatus `Proposed` sampai direview. Yang sudah diimplementasikan: `GET /api/v1/health`, auth A1–A8, kategori C1–C3, profil provider P3, P5, P6, upload foto dan portofolio P7, P8, pencarian layanan L1, L2, booking B1–B3, status S1–S5, ulasan R1, serta admin AD1–AD11.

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
| 401  | `UNAUTHENTICATED`     | Belum login atau token tidak valid/kedaluwarsa                 |
| 401  | `INVALID_CREDENTIALS` | Email atau password salah                                      |
| 403  | `FORBIDDEN`           | Peran tidak sesuai atau bukan pemilik data                     |
| 403  | `ACCOUNT_SUSPENDED`   | Akun `suspended` mencoba aksi tulis                            |
| 404  | `NOT_FOUND`           | Data tidak ada, atau ada tetapi tidak boleh dilihat pemanggil  |
| 409  | `CONFLICT`            | Data bentrok, mis. email sudah terdaftar, review sudah ada     |
| 409  | `INVALID_TRANSITION`  | Transisi status booking tidak diizinkan dari status sekarang   |
| 410  | `TOKEN_EXPIRED`       | Tautan reset kata sandi rusak, kedaluwarsa, atau sudah dipakai |
| 413  | `PAYLOAD_TOO_LARGE`   | Body terlalu besar                                             |
| 429  | `TOO_MANY_REQUESTS`   | Terlalu banyak percobaan dari IP yang sama (lihat A2, A5)      |
| 500  | `INTERNAL_ERROR`      | Kesalahan server                                               |
| 503  | `SERVICE_UNAVAILABLE` | Layanan pendukung belum tersedia, mis. email reset (A5)        |
| 503  | –                     | Health check saat database tidak terhubung                     |

Untuk data yang tidak boleh dilihat (mis. booking milik orang lain), API mengembalikan **404**, bukan 403, agar keberadaan data tidak bocor.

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

| #    | Method | Path                            | Peran                | Flow             | Status implementasi |
| ---- | ------ | ------------------------------- | -------------------- | ---------------- | ------------------- |
| H1   | GET    | `/health`                       | Publik               | Monitoring       | Sudah ada           |
| A1   | POST   | `/auth/register`                | Publik               | Akun             | Sudah ada           |
| A2   | POST   | `/auth/login`                   | Publik               | Akun             | Sudah ada           |
| A3   | POST   | `/auth/logout`                  | Login                | Akun             | Sudah ada           |
| A4   | GET    | `/auth/me`                      | Login                | Akun             | Sudah ada           |
| A5   | POST   | `/auth/password/forgot`         | Publik               | Akun             | Sudah ada           |
| A6   | POST   | `/auth/password/reset`          | Publik               | Akun             | Sudah ada           |
| A7   | GET    | `/auth/google`                  | Publik               | Akun             | Sudah ada           |
| A7   | GET    | `/auth/google/callback`         | Publik (dari Google) | Akun             | Sudah ada           |
| A8   | POST   | `/auth/google`                  | Publik               | Akun             | Sudah ada           |
| M1   | PATCH  | `/me`                           | Login (aktif)        | Akun Saya        | Sudah ada           |
| M2   | PUT    | `/me/password`                  | Login (aktif)        | Akun Saya        | Sudah ada           |
| M3   | PUT    | `/me/photo`                     | Login (aktif)        | Akun Saya        | Sudah ada           |
| M3   | DELETE | `/me/photo`                     | Login (aktif)        | Akun Saya        | Sudah ada           |
| M4   | GET    | `/me/addresses`                 | Login                | Akun Saya, Pesan | Sudah ada           |
| M4   | POST   | `/me/addresses`                 | Login (aktif)        | Akun Saya, Pesan | Sudah ada           |
| M4   | PATCH  | `/me/addresses/:id`             | Login (aktif)        | Akun Saya        | Sudah ada           |
| M4   | DELETE | `/me/addresses/:id`             | Login (aktif)        | Akun Saya        | Sudah ada           |
| C1   | GET    | `/categories`                   | Publik               | Search           | Sudah ada           |
| C2   | POST   | `/admin/categories`             | Admin                | Kelola kategori  | Sudah ada           |
| C3   | PUT    | `/admin/categories/:id`         | Admin                | Kelola kategori  | Sudah ada           |
| P1   | GET    | `/providers`                    | Publik               | Search           | Proposed            |
| P2   | GET    | `/providers/map`                | Publik               | Location         | Proposed            |
| P3   | GET    | `/providers/:id`                | Publik               | Provider         | Sudah ada           |
| P5   | GET    | `/provider/profile`             | Provider             | Profil provider  | Sudah ada           |
| P5   | PUT    | `/provider/profile`             | Provider             | Profil provider  | Sudah ada           |
| P6   | GET    | `/provider/availability`        | Provider             | Profil provider  | Sudah ada           |
| P6   | PUT    | `/provider/availability`        | Provider             | Profil provider  | Sudah ada           |
| P7   | PUT    | `/provider/photo`               | Provider             | Profil provider  | Sudah ada           |
| P8   | GET    | `/provider/portfolio`           | Provider             | Profil provider  | Sudah ada           |
| P8   | POST   | `/provider/portfolio`           | Provider             | Profil provider  | Sudah ada           |
| P8   | DELETE | /provider/portfolio/:id         | Provider             | Profil provider  | Sudah ada           |
| P9   | GET    | `/provider/services`            | Provider             | Katalog provider | Sudah ada           |
| P9   | POST   | `/provider/services`            | Provider             | Katalog provider | Sudah ada           |
| P9   | GET    | /provider/services/:id          | Provider             | Katalog provider | Sudah ada           |
| P9   | PUT    | /provider/services/:id          | Provider             | Katalog provider | Sudah ada           |
| P9   | PUT    | `/provider/services/active`     | Provider             | Katalog provider | Sudah ada           |
| P11  | GET    | `/provider/payment-accounts`    | Provider             | Pembayaran       | Sudah ada           |
| P11  | POST   | `/provider/payment-accounts`    | Provider             | Pembayaran       | Sudah ada           |
| P11  | DELETE | /provider/payment-accounts/:id  | Provider             | Pembayaran       | Sudah ada           |
| P12  | PUT    | `/provider/nik`                 | Provider             | Verifikasi mitra | Sudah ada           |
| P4   | GET    | `/providers/:id/reviews`        | Publik               | Provider, Review | Sudah ada           |
| P10  | GET    | `/provider/reviews`             | Provider             | Dasbor provider  | Sudah ada           |
| L1   | GET    | `/services`                     | Publik               | Search           | Sudah ada           |
| L2   | GET    | `/services/:id`                 | Publik               | Search, Booking  | Sudah ada           |
| B1   | POST   | `/bookings`                     | Customer             | Booking          | Sudah ada           |
| B2   | GET    | `/bookings`                     | Customer, Provider   | Booking          | Sudah ada           |
| B3   | GET    | `/bookings/:id`                 | Pihak booking, Admin | Booking          | Sudah ada           |
| S1   | POST   | `/bookings/:id/accept`          | Provider             | Status booking   | Sudah ada           |
| S2   | POST   | `/bookings/:id/reject`          | Provider             | Status booking   | Sudah ada           |
| S3   | POST   | `/bookings/:id/start`           | Provider             | Status booking   | Sudah ada           |
| S4   | POST   | `/bookings/:id/complete`        | Provider             | Status booking   | Sudah ada           |
| S5   | POST   | `/bookings/:id/cancel`          | Customer, Provider   | Status booking   | Sudah ada           |
| PY1  | POST   | `/bookings/:id/confirm-payment` | Provider             | Pembayaran       | Sudah ada           |
| AD12 | GET    | `/admin/providers/:id/nik`      | Admin                | Verifikasi mitra | Sudah ada           |
| R1   | POST   | `/bookings/:id/review`          | Customer             | Review           | Sudah ada           |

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

### P11 `/provider/payment-accounts` (rekening, e-wallet, QRIS)

Tujuan pembayaran milik provider untuk metode `transfer`/`qris` (bagian 7a). Paling banyak 5. Tidak pernah tampil di profil publik.

`POST` body salah satu dari:

| `type`    | Field lain                                                                                                       |
| --------- | ---------------------------------------------------------------------------------------------------------------- |
| `bank`    | `provider_name` (mis. "BCA", 2–50), `account_number` (6–30 angka; spasi/strip dibuang), `account_holder` (2–100) |
| `ewallet` | sama dengan `bank` (mis. "DANA", nomor HP)                                                                       |
| `qris`    | `image` (data URI seperti P7, maks 5 MB), `provider_name` opsional (default "QRIS")                              |

Sukses `201`: objek `{ id, type, provider_name, account_number, account_holder, qris_image_url, created_at, updated_at }`. `GET` mengembalikan daftar; `DELETE /provider/payment-accounts/:id` menghapus milik sendiri (gambar QRIS ikut dihapus dari Cloudinary). Error: `400 VALIDATION_ERROR`, `404 NOT_FOUND`, `409 CONFLICT` (sudah 5), `503 SERVICE_UNAVAILABLE` (upload QRIS gagal).

### P12 `PUT /provider/nik`

Provider mengisi atau memperbarui NIK untuk verifikasi admin. Body `{ "nik": "3275011205950001" }` (16 digit angka). NIK tidak disimpan sebagai teks biasa di database: backend menyimpannya sebagai `nik_encrypted` (AES-256-GCM) dan `nik_hash` (HMAC-SHA256 unik untuk mencegah duplikasi lintas akun).

Sukses `200`: `{ "has_nik": true, "nik_masked": "3275••••••••0001", "nik_submitted_at": "…" }`. `GET /provider/profile` berisi `has_nik`, `nik_masked` (bila sudah diisi, contoh `"3275••••••••0001"`), dan `nik_submitted_at` (tanpa nilai NIK mentah/hash/ciphertext). Error: `400 VALIDATION_ERROR` (bukan 16 digit angka), `409 CONFLICT` (NIK sudah dipakai akun penyedia lain atau akun sudah berstatus `verified`).

Admin: `GET /admin/providers` berisi `has_nik` dan `nik_submitted_at`; `GET /admin/providers/:id/nik` (AD12) mendekripsi dan mengembalikan `{ "nik": "3275011205950001", "submitted_at": "…" }` dengan `Cache-Control: no-store, private`. Setiap penayangan yang berhasil dicatat `view_provider_nik` di jejak audit. Error: `404 NOT_FOUND` (belum mengisi NIK), `503 SERVICE_UNAVAILABLE` (gagal dekripsi). `PUT /admin/providers/:id/verify` dengan `verified` ditolak `400` jika NIK belum diisi.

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

Field kontak dan alamat di respons booking mengikuti **access matrix** di `data-model.md`. Ringkasnya, serializer server mengisi atau mengosongkan field berikut menurut status dan siapa yang meminta:

| Field respons                                                                        | `requested`                     | `accepted`, `in_progress` | `completed`, `rejected`, `cancelled`                                 |
| ------------------------------------------------------------------------------------ | ------------------------------- | ------------------------- | -------------------------------------------------------------------- |
| `customer.name` (dilihat provider)                                                   | Nama depan + inisial            | Nama lengkap              | Nama lengkap jika pernah `accepted`, selain itu nama depan + inisial |
| `customer.phone` / `provider.phone` (untuk lawan transaksi)                          | `null`                          | Terisi                    | `null`                                                               |
| `location.address`, `location.lat`, `location.lng` (`at_customer`, dilihat provider) | `null`, hanya `location.area`   | Terisi                    | `null`, hanya `location.area`                                        |
| `provider.address_detail` (`at_provider`, dilihat customer)                          | `null`, hanya `city`/`district` | Terisi                    | `null`                                                               |

### B1 `POST /bookings`

|             |                                     |
| ----------- | ----------------------------------- |
| Tujuan      | Customer membuat permintaan booking |
| Peran       | Customer (`active`)                 |
| Requirement | FR-CUST-06, FR-CUST-07, US-CUST-05  |
| Layar       | Form booking dari `/provider/:id`   |

Request body:

| Field                          | Tipe                           | Wajib              | Aturan                                                                                                                                                                                                                     |
| ------------------------------ | ------------------------------ | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `service_id`                   | uuid                           | ya                 | Layanan aktif milik provider `verified` dan `active`                                                                                                                                                                       |
| `scheduled_date`               | `YYYY-MM-DD`                   | ya                 | Tanggal yang benar-benar ada (mis. `2026-02-30` ditolak), tidak di masa lalu, paling jauh 90 hari dari hari ini (WIB)                                                                                                      |
| `start_time`                   | `HH:mm`                        | ya                 | Di dalam slot `provider_availability` hari tersebut dan pesanan selesai paling lambat di akhir slot (jam mulai + `quantity` jam; selain hourly dihitung 1 jam); jika tanggalnya hari ini, tidak sebelum jam sekarang (WIB) |
| `service_mode`                 | `at_customer` \| `at_provider` | ya                 | Diizinkan oleh `services.service_mode`                                                                                                                                                                                     |
| `quantity`                     | number                         | jika hourly        | Jam, ≥ `min_hours`; selain hourly selalu 1                                                                                                                                                                                 |
| `location_area`                | string                         | jika `at_customer` | Kecamatan dan kota                                                                                                                                                                                                         |
| `location_address`             | string                         | jika `at_customer` | Alamat lengkap                                                                                                                                                                                                             |
| `location_lat`, `location_lng` | number                         | jika `at_customer` | Titik pin peta lokasi customer; dipakai penyedia untuk navigasi (`location.navigation_url` di B3)                                                                                                                          |
| `customer_note`                | string                         | tidak              | Maks 500 karakter                                                                                                                                                                                                          |
| `payment_method`               | `cod` \| `transfer` \| `qris`  | tidak              | Default `cod`. `transfer` butuh rekening bank/e-wallet penyedia, `qris` butuh QRIS penyedia (P11); jika belum ada → 400 di `payment_method`                                                                                |

```json
{
  "service_id": "s5…",
  "scheduled_date": "2026-10-20",
  "start_time": "09:00",
  "service_mode": "at_customer",
  "quantity": 3,
  "location_area": "Bekasi Timur, Kota Bekasi",
  "location_address": "Jl. Melati No. 10, RT 02/RW 05",
  "customer_note": "Rumah pagar hijau."
}
```

Server mengisi `code`, `provider_id`, `pricing_type_snapshot`, `unit_price_snapshot`, `estimated_total`, dan menulis baris pertama `booking_status_history`. Klien tidak boleh mengirim field tersebut.

Sukses `201`: objek booking seperti B3.

Error:

| HTTP | `code`              | Contoh pesan                                                                                                                                                                                                    |
| ---- | ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 400  | `VALIDATION_ERROR`  | "Jam yang dipilih berada di luar jam operasional penyedia." / "Minimal 2 jam untuk layanan ini." / "Jam yang dipilih sudah lewat." / "Durasi pesanan melewati jam operasional penyedia (tutup pukul 16:00)."    |
| 401  | `UNAUTHENTICATED`   | "Silakan masuk dengan akun Customer untuk memesan layanan ini."                                                                                                                                                 |
| 403  | `FORBIDDEN`         | Pemanggil bukan customer                                                                                                                                                                                        |
| 403  | `ACCOUNT_SUSPENDED` | "Akun Anda sedang ditangguhkan."                                                                                                                                                                                |
| 404  | `NOT_FOUND`         | Layanan tidak ada, nonaktif, atau provider tidak publik                                                                                                                                                         |
| 409  | `CONFLICT`          | "Anda sudah punya pesanan aktif ke penyedia ini di jam yang sama." (customer yang sama, booking aktif bertabrakan) / "Jam ini sudah terisi pesanan lain. Silakan pilih jam lain." (jam sudah diterima provider) |

### B2 `GET /bookings`

|             |                                                                                      |
| ----------- | ------------------------------------------------------------------------------------ |
| Tujuan      | Daftar booking milik pemanggil (customer: yang ia buat; provider: yang masuk ke dia) |
| Peran       | Customer, Provider                                                                   |
| Requirement | FR-CUST-08, FR-PROV-07                                                               |
| Layar       | Riwayat pesanan customer, dasbor pesanan provider                                    |

Query: `status` (opsional, bisa koma: `requested,accepted`), `page`, `limit` (default 12, maks 50). Urut `scheduled_date` lalu `start_time` terbaru. `meta` berbentuk `{ page, limit, total_items, total_pages }`, sama dengan L1.

Sukses `200`: array ringkas booking (tanpa riwayat status) + `meta`. Field kontak mengikuti access matrix.

### B3 `GET /bookings/:id`

|             |                                            |
| ----------- | ------------------------------------------ |
| Tujuan      | Detail satu booking beserta riwayat status |
| Peran       | Pihak booking, Admin                       |
| Requirement | FR-CUST-08, FR-CUST-10, US-CUST-06         |
| Layar       | Detail pesanan customer dan provider       |

Contoh sukses `200`, dilihat customer saat status `accepted`, mode `at_customer`:

```json
{
  "data": {
    "id": "b1…",
    "code": "DJC-0001",
    "status": "accepted",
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
      "lat": null,
      "lng": null
    },
    "customer_note": "Rumah pagar hijau.",
    "pricing_type_snapshot": "hourly",
    "unit_price_snapshot": 40000,
    "quantity": 3,
    "estimated_total": 120000,
    "actual_quantity": null,
    "final_total": null,
    "cancelled_by": null,
    "status_reason": null,
    "can_review": false,
    "history": [
      {
        "from_status": null,
        "to_status": "requested",
        "changed_by_role": "customer",
        "reason": null,
        "created_at": "2026-10-12T03:00:00.000Z"
      },
      {
        "from_status": "requested",
        "to_status": "accepted",
        "changed_by_role": "provider",
        "reason": null,
        "created_at": "2026-10-12T05:00:00.000Z"
      }
    ]
  }
}
```

Admin boleh melihat detail booking mana pun (hanya baca). Error: `401 UNAUTHENTICATED`, `404 NOT_FOUND` (termasuk booking milik orang lain dan id bukan UUID).

**Status implementasi (BE-07):** access matrix di awal bagian 7 sudah diterapkan di B1, B2, dan B3 (daftar dan detail memakai aturan yang sama). Telepon customer dan provider, alamat customer (`location.address`, `lat`, `lng` untuk `at_customer`), dan `provider.address_detail` (untuk `at_provider`) hanya terisi untuk **lawan transaksi** saat status `accepted` atau `in_progress`; saat `requested`, `completed`, `rejected`, dan `cancelled` berisi `null`. Nama customer untuk provider: nama depan + inisial saat `requested`, nama lengkap setelah pernah `accepted`. Data milik sendiri selalu terlihat oleh pemiliknya (customer melihat alamat yang ia isi, provider melihat teleponnya sendiri). **Admin tidak melihat kontak maupun alamat** di endpoint ini (default paling aman). Endpoint publik (P3, L1, L2) tidak pernah memuat telepon atau alamat. `can_review` bernilai `true` hanya untuk customer pemilik saat status `completed` dan booking belum diulas (BE-08).

---

### 7a. Pembayaran langsung ke penyedia (tanpa payment gateway)

Keputusan revisi 2026-11-27: aplikasi **tidak** memakai payment gateway berlangganan (Midtrans dll). Uang tidak lewat aplikasi; pelanggan membayar langsung ke penyedia jasa, dan aplikasi hanya mencatat metode serta status lunas.

| Metode     | Cara bayar                                       | Data yang dilihat pelanggan              |
| ---------- | ------------------------------------------------ | ---------------------------------------- |
| `cod`      | Tunai di tempat saat/sesudah layanan             | —                                        |
| `transfer` | Transfer ke rekening bank atau e-wallet penyedia | Rekening `bank`/`ewallet` penyedia (P11) |
| `qris`     | Scan QRIS milik penyedia                         | Gambar QRIS penyedia (P11)               |

B2/B3 berisi objek `payment`:

```json
{
  "payment": {
    "method": "transfer",
    "status": "unpaid",
    "paid_at": null,
    "accounts": [
      {
        "id": "…",
        "type": "bank",
        "provider_name": "BCA",
        "account_number": "1234567890",
        "account_holder": "Deni Saputra",
        "qris_image_url": null
      }
    ]
  }
}
```

- `accounts` hanya diisi di **B3 untuk customer pemilik**, metode bukan `cod`, belum lunas, dan status `accepted`/`in_progress` (aturan buka-tutup yang sama dengan kontak). Selain itu `null`. Hanya tujuan yang cocok dengan metode yang dikirim.
- `location.navigation_url` (B3, hanya untuk provider saat lokasi customer terbuka): link Google Maps `https://www.google.com/maps/dir/?api=1&destination=<lat>,<lng>` ke titik pin customer. Gratis, tanpa API key.

#### PY1 `POST /bookings/:id/confirm-payment`

Provider pemilik booking menandai pembayaran sudah diterima (tunai, transfer, atau QRIS). Body kosong. Juga tersedia sebagai `PUT`.

- Boleh saat status `accepted`, `in_progress`, atau `completed`; status booking tidak berubah.
- `payment.status` menjadi `paid` dan `paid_at` diisi.
- Error: `403 FORBIDDEN` (bukan provider), `404 NOT_FOUND` (booking orang lain), `409 INVALID_TRANSITION` (requested/rejected/cancelled), `409 CONFLICT` ("Pembayaran pesanan ini sudah dikonfirmasi.").

## 8. Status booking

Setiap aksi di bawah memvalidasi status sekarang, peran, kepemilikan, dan status akun pemanggil, lalu menulis satu baris `booking_status_history` dalam satu transaksi database. Transisi yang tidak ada di tabel lifecycle data model ditolak `409 INVALID_TRANSITION`.

Semua aksi mengembalikan `200` dengan objek booking terbaru (bentuk B3). Error umum untuk semua aksi: `401 UNAUTHENTICATED`, `403 ACCOUNT_SUSPENDED`, `403 FORBIDDEN` (pihak booking dengan peran yang tidak boleh melakukan aksi itu, mis. customer memanggil `accept`, atau admin), `404 NOT_FOUND`, `409 INVALID_TRANSITION`.

Setiap aksi bisa dipanggil dengan `POST` (kontrak ini) maupun `PUT` (issue #11), mis. `PUT /bookings/:id/accept`. Status dibaca ulang dan dikunci (`SELECT … FOR UPDATE`) di dalam transaksi, jadi dua aksi bersamaan tidak bisa melompati state machine. Alasan `cancel` dari provider wajib minimal 10 karakter (sama dengan `reject`); dari customer opsional.

| #   | Endpoint                      | Dari → Ke                      | Peran                                                    | Body                                              | Validasi khusus                                                                                                                                                                                                                                             | Requirement / layar                             |
| --- | ----------------------------- | ------------------------------ | -------------------------------------------------------- | ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| S1  | `POST /bookings/:id/accept`   | requested → accepted           | Provider pemilik                                         | –                                                 | Rentang jam (jam mulai + `quantity` jam; selain hourly 1 jam) tidak tumpang tindih dengan pesanan lain provider ini yang `accepted`/`in_progress` di tanggal yang sama, jika ada `409 CONFLICT`; pesanan yang pas bersambung (09:00–11:00 lalu 11:00) boleh | FR-PROV-07, US-PROV-05; dasbor pesanan provider |
| S2  | `POST /bookings/:id/reject`   | requested → rejected           | Provider pemilik                                         | `{ "reason": "Kapasitas penuh di jam tersebut" }` | `reason` wajib, minimal 10 karakter (`02-user-flow.md` 3.2)                                                                                                                                                                                                 | FR-PROV-07, US-PROV-05                          |
| S3  | `POST /bookings/:id/start`    | accepted → in_progress         | Provider pemilik                                         | –                                                 | Hari ini ≥ `scheduled_date` (WIB)                                                                                                                                                                                                                           | FR-PROV-08                                      |
| S4  | `POST /bookings/:id/complete` | in_progress → completed        | Provider pemilik                                         | Lihat bawah                                       | Lihat bawah                                                                                                                                                                                                                                                 | FR-PROV-08, FR-PROV-09, US-PROV-06              |
| S5  | `POST /bookings/:id/cancel`   | requested/accepted → cancelled | Customer pemilik; provider pemilik hanya dari `accepted` | `{ "reason": "…" }`                               | `reason` wajib jika provider                                                                                                                                                                                                                                | FR-CUST-09, FR-PROV-10                          |

Body S4 `complete` menurut tipe harga:

| `pricing_type_snapshot` | Body                        | Perhitungan server                                                |
| ----------------------- | --------------------------- | ----------------------------------------------------------------- |
| `fixed`                 | `{}`                        | `final_total = estimated_total`                                   |
| `starting_from`         | `{ "final_total": 110000 }` | Wajib ≥ `unit_price_snapshot`, jika kurang `400 VALIDATION_ERROR` |
| `hourly`                | `{ "actual_quantity": 3 }`  | Wajib > 0; `final_total = unit_price_snapshot × actual_quantity`  |

Pembatalan oleh sistem tidak punya endpoint publik. Ada dua pemicu:

- Aksi admin `suspend_user`: booking `requested`/`accepted`/`in_progress` milik akun tersebut dibatalkan (QA-02 R-14: booking yang sedang dikerjakan tidak dibiarkan tertahan).
- **Batas waktu respons (usulan dari review PM di deonaja/difabel-jabar-connect#11):** booking `requested` yang tidak direspons provider dalam 24 jam otomatis menjadi `cancelled` dengan `cancelled_by = system` dan `status_reason` terisi. Ini mengubah keputusan #3 di `data-model.md` (sebelumnya: tetap `requested` tanpa batas waktu), sehingga data model perlu diperbarui setelah deonaja/difabel-jabar-connect#11 diterima. Mekanisme pemicunya (job terjadwal atau pengecekan saat booking dibaca) ditentukan saat implementasi booking.
- **Implementasi (BE-08):** server menjalankan pengecekan berkala (`AUTO_CANCEL_INTERVAL_MINUTES`, default 5 menit, `0` = mati; juga sekali saat server menyala). Booking `requested` yang `created_at`-nya ≥ 24 jam lalu menjadi `cancelled`, `cancelled_by = system`, `status_reason` = "Batas waktu konfirmasi 24 jam terlampaui (dibatalkan otomatis oleh sistem)", dan satu baris riwayat dengan `changed_by` NULL (`changed_by_role: "system"` di B3), semuanya dalam satu transaksi dengan baris dikunci `FOR UPDATE`.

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
| AD5  | `PUT /admin/users/:id/suspend`    | `suspend_user`                      | Tangguhkan akun, booking aktif dibatalkan berantai   |
| AD6  | `PUT /admin/users/:id/activate`   | `activate_user`                     | Aktifkan kembali akun                                |
| AD7  | `GET /admin/providers`            | –                                   | Daftar mitra untuk tabel verifikasi                  |
| AD8  | `GET /admin/reviews`              | –                                   | Daftar ulasan untuk moderasi                         |
| AD9  | `GET /admin/users`                | –                                   | Daftar akun untuk penangguhan                        |
| AD10 | `GET /admin/bookings`             | –                                   | Monitoring semua pesanan lintas akun (hanya baca)    |
| AD11 | `GET /admin/audit`                | –                                   | Jejak audit `admin_actions` (hanya baca)             |

**AD1** sukses `200`:

```json
{
  "data": {
    "users": { "total": 11, "customers": 4, "providers": 6, "admins": 1, "suspended": 0 },
    "providers": { "pending": 1, "verified": 4, "rejected": 1 },
    "bookings": {
      "total": 7,
      "requested": 1,
      "accepted": 1,
      "in_progress": 1,
      "completed": 2,
      "rejected": 1,
      "cancelled": 1
    },
    "reviews": { "total": 2, "hidden": 1, "average_rating": 5.0 }
  }
}
```

**AD2** request: `{ "name", "email", "phone", "password", "alumni_reg_no", "city" }` (aturan sama dengan register untuk nama, email, telepon, dan kata sandi awal; `alumni_reg_no` wajib maks 50; `city` wajib). Kata sandi di-hash bcrypt. Sukses `201`: `{ "user": { "id", "role": "provider", "name", "email", "phone", "status" }, "provider_profile": { "id", "verification_status": "pending" } }`. Email ganda `409 CONFLICT`. Mitra lalu melengkapi lokasi lewat P5 sebelum bisa diverifikasi.

**AD3** request: `{ "status": "verified" }` atau `{ "status": "rejected", "note": "…" }`. Penolakan wajib `note` minimal 10 karakter (FR-ADM-02). `verified` ditolak `400` jika `address_detail` atau koordinat belum ada (sesuai CHECK `provider_profiles_verified_complete_check`). Server mengisi `verified_by` dan `verified_at`. Sukses `200`: `{ "id", "display_name", "verification_status", "verified_by", "verified_at" }`.

**AD4** request: `{ "is_hidden": true, "reason": "…" }` (alasan wajib minimal 10 karakter saat menyembunyikan) atau `{ "is_hidden": false }`. `rating_avg`/`rating_count` provider dihitung ulang tanpa ulasan tersembunyi, dalam transaksi yang sama. Baris provider dikunci (`FOR UPDATE`) di awal transaksi, sama seperti R1, supaya tidak deadlock dengan ulasan baru untuk provider yang sama. Status yang sama dengan sekarang → `409 CONFLICT`.

**AD5** request: `{ "reason": "…" }` (wajib minimal 10 karakter). Booking `requested`/`accepted`/`in_progress` milik akun itu (sebagai customer maupun provider) dibatalkan dengan `cancelled_by = admin` (pembatalan dipicu aksi admin, jadi dicatat sebagai admin, bukan `system`; RBAC-09), `status_reason`, dan riwayat status. Sukses `200`: `{ "user": { …, "status": "suspended" }, "cancelled_bookings": 2 }`. Admin tidak bisa menangguhkan akunnya sendiri atau admin lain (`403`); akun yang sudah ditangguhkan → `409`.

**AD6** body opsional `{ "reason": "…" }`; mengaktifkan kembali akun (booking yang sudah dibatalkan tidak dipulihkan).

**AD7–AD9 (daftar untuk tabel admin, FE-05).** Semua memakai `page` (default 1) dan `limit` (default 12, maks 50); `meta` sama dengan B2 dan L1: `{ "page", "limit", "total_items", "total_pages" }`. Hasil kosong tetap `200` dengan `data: []`. Query tidak valid → `400 VALIDATION_ERROR`.

- **AD7** `GET /admin/providers?status=pending&q=…`: `status` (`pending`/`verified`/`rejected`, opsional), `q` (nama tampilan, email, atau nomor alumni). Urutan: paling lama mendaftar dulu (antrean verifikasi). Item: `{ "id", "display_name", "alumni_reg_no", "city", "district", "address_detail", "has_location", "has_photo", "has_portfolio", "has_service", "has_schedule", "has_nik", "nik_submitted_at", "verification_status", "verified_at", "rating_avg", "rating_count", "created_at", "user": { "id", "name", "email", "phone", "status" } }`. Nomor alumni, alamat, status kelengkapan profil/NIK, dan kontak dikirim karena admin perlu meninjaunya saat verifikasi (FR-ADM-02); `has_location` menandai mitra yang sudah bisa diverifikasi (AD3). Koordinat mentah (`lat`, `lng`) dan nilai NIK tidak dikirim di daftar ini.
- **AD8** `GET /admin/reviews?hidden=true&provider_id=…`: `hidden` (`true`/`false`, opsional; tanpa filter ulasan tersembunyi ikut tampil), `provider_id` (UUID). Urutan: terbaru dulu. Item: `{ "id", "booking_id", "booking_code", "rating", "comment", "is_hidden", "hidden_reason", "created_at", "provider": { "id", "display_name" }, "customer": { "id", "name" } }`.
- **AD9** `GET /admin/users?role=provider&status=active&q=…`: `role`, `status` (`active`/`suspended`), `q` (nama atau email). Urutan: terbaru dulu. Item: `{ "id", "role", "name", "email", "phone", "status", "created_at" }`.
- **AD10** `GET /admin/bookings?status=requested,accepted&q=…&date_from=2026-11-01&date_to=2026-11-30`: `status` (satu atau beberapa status booking, dipisah koma), `q` (kode pesanan, nama customer, nama provider, atau judul layanan), `date_from`/`date_to` (`YYYY-MM-DD`, rentang `scheduled_date`, inklusif; `date_from` tidak boleh setelah `date_to`). Urutan: jadwal terbaru dulu. Item: `{ "id", "code", "status", "scheduled_date", "start_time", "service_mode", "location_area", "pricing_type_snapshot", "estimated_total", "final_total", "cancelled_by", "status_reason", "created_at", "updated_at", "service": { "id", "title" }, "category": { "id", "name" }, "provider": { "id", "display_name", "city" }, "customer": { "id", "name" } }`. Alamat lengkap, koordinat, dan nomor telepon tidak dikirim; admin membuka detail lewat B3.
- **AD11** `GET /admin/audit?action=suspend_user&target_type=user&target_id=…&admin_id=…`: semua filter opsional; `action` salah satu nilai enum `admin_actions.action`, `target_type` (`user`/`provider_profile`/`review`/`category`). Urutan: terbaru dulu. Item: `{ "id", "action", "target_type", "target_id", "note", "created_at", "admin": { "id", "name" } }`.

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
- CH2 hanya saat status `requested`, `accepted`, atau `in_progress` (di issue tertulis `pending`/`confirmed`). Status lain `400 CHAT_READ_ONLY`.
- `message_text` 1–1000 karakter setelah dibersihkan: tag HTML/`<script>` dan karakter kontrol dibuang, lalu di-trim.
- `provider_disability_type` (CH1) dan `counterpart.disability_type` (inbox) untuk customer hanya terisi setelah booking diterima (`accepted`, `in_progress`, `completed`); sebelumnya `null` (QA-02 R-12, data pribadi spesifik UU PDP). Provider dan admin selalu menerimanya.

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

CH4 query `page`, `limit` (maks 50). Isinya booking milik pemanggil yang masih berjalan atau sudah punya pesan, diurutkan dari aktivitas terakhir. Tiap item berisi `booking { id, code, status, service_title }`, `counterpart` (provider: `name`, `photo_url`, `photo_alt`, `disability_type`; customer: `name`, disingkat "Budi S." sebelum pesanan pernah diterima), `last_message`, `unread_count`, dan `can_send`.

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

| Flow     | Layar                                                                           | Endpoint          |
| -------- | ------------------------------------------------------------------------------- | ----------------- |
| Akun     | `/register`, `/login`, header/navbar                                            | A1, A2, A3, A4    |
| Search   | Homepage, `/services`                                                           | C1, P1            |
| Location | Peta sebaran                                                                    | C1, P2            |
| Provider | `/provider/:id`                                                                 | P3, P4            |
| Booking  | Form booking, riwayat pesanan customer, dasbor pesanan provider, detail pesanan | B1, B2, B3, S1–S5 |
| Review   | Detail pesanan customer, `/provider/:id`                                        | R1, P4            |

---

## 11. Di luar kontrak core flow (rencana, belum dirinci)

| Area                                 | Endpoint rencana                                                                                                     | Issue/backlog         |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------- | --------------------- |
| Admin membuat akun mitra             | Sudah ada di bagian 9a (AD2, `POST /admin/providers`)                                                                | API-04                |
| Jadwal, layanan, portofolio provider | Sudah ada di P6 (jadwal), P8 (portofolio), dan P9 (layanan)                                                          | FR-PROV-04–06, SP1-08 |
| Admin verifikasi dan moderasi        | Sudah ada di bagian 9a (AD1, AD3–AD6)                                                                                | FR-ADM-01–06          |
| Email reset/verifikasi               | Reset sudah ada (A5–A6, SMTP atau tautan di terminal); penyedia email final dan verifikasi email menunggu STK-OPN-03 | –                     |
| Payment sandbox                      | Stretch goal                                                                                                         | STR-01                |

---

## 12. Keputusan dan pertanyaan untuk review

| ID     | Pertanyaan                                     | Usulan draft                                                                                                                         | Reviewer      | Status       |
| ------ | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ------------- | ------------ |
| API-01 | Mekanisme token (STK-04)                       | JWT sudah disepakati tim (review PM di deonaja/difabel-jabar-connect#11). Usulan penyimpanan: cookie HttpOnly, Bearer tetap diterima | Full-stack    | `Proposed`   |
| API-08 | Auto-cancel booking `requested` setelah 24 jam | Ikut review PM di deonaja/difabel-jabar-connect#11; keputusan #3 data model diperbarui                                               | PM + SE       | `Proposed`   |
| API-02 | Cookie lintas domain Vercel ↔ Railway          | `SameSite=None; Secure` atau rewrite Vercel; diputuskan di SP1-10                                                                    | Full-stack    | `Proposed`   |
| API-03 | Login akun suspended                           | Boleh login, baca saja (ikut data model dan SP1-05; bertentangan dengan system flow 2.1 dan US-ADM-04)                               | SE            | `Proposed`   |
| API-04 | Pendaftaran provider                           | Akun mitra dibuat admin (keputusan tim, 26 Okt 2026); endpoint admin menyusul. `POST /auth/register` hanya untuk customer            | SE + Product  | `Diputuskan` |
| API-05 | Pencarian per provider atau per layanan        | Per layanan: `GET /services` (L1) dibuat di BE-05 sesuai issue #10; `GET /providers` (P1)                                            | SE + Frontend | `Proposed`   |
| API-06 | Bentuk endpoint transisi status                | Satu endpoint per aksi (`/accept`, `/reject`, …)                                                                                     | Full-stack    | `Proposed`   |
| API-07 | Data milik orang lain                          | `404`, bukan `403`                                                                                                                   | SE            | `Proposed`   |
