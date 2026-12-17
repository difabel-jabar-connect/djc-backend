# djc-backend

REST API Difabel Jabar Connect, marketplace jasa berbasis lokasi bagi alumni penyandang disabilitas di Jawa Barat. Node.js + Express dengan database MySQL 8, di-deploy ke Railway, sesuai keputusan stack Week 1 (`docs/project-management/meeting-notes/2026-10-04-week-1-decisions.md` dan `docs/technical/stack-comparison.md` di repository dokumentasi [deonaja/difabel-jabar-connect](https://github.com/deonaja/difabel-jabar-connect)).

Status: repository disiapkan melalui deonaja/difabel-jabar-connect#13; fondasi Express/MySQL dan API contract ditambahkan melalui deonaja/difabel-jabar-connect#15. Yang sudah ada: `GET /api/v1/health`, auth (register, login, logout, me, lupa/reset kata sandi, Google OAuth), kategori (daftar publik, kelola admin), profil provider (jadwal, foto, portofolio), pencarian layanan, booking (pemesanan dan status), review, dan admin (dasbor, verifikasi, moderasi, suspend); endpoint fitur mengikuti [`docs/api-contract.md`](docs/api-contract.md).

Baca [CONTRIBUTING.md](CONTRIBUTING.md) sebelum membuat branch atau pull request.

## Kebutuhan

- Node.js 20 atau lebih baru (`node -v`)
- **MySQL 8** (disarankan 8.4 LTS). Railway juga memakai MySQL 8, jadi lokal sebaiknya sama.

> Jangan pakai MySQL bawaan XAMPP. XAMPP berisi **MariaDB**, bukan MySQL 8; beberapa fitur yang dipakai model data (CHECK constraint, JSON, foreign key komposit) perilakunya bisa berbeda dengan server Railway.

### Cara pasang MySQL 8 di Windows (pilih satu)

1. **MySQL Installer resmi**: unduh "MySQL Community Server 8.4 LTS" dari <https://dev.mysql.com/downloads/mysql/>, pilih setup "Server only", catat password `root`.
2. **Docker Desktop** (jika sudah terpasang):

   ```bash
   docker run -d --name djc-mysql -p 3306:3306 \
     -e MYSQL_ROOT_PASSWORD=rootpass \
     -e MYSQL_DATABASE=difabel_jabar_connect \
     -e MYSQL_USER=djc -e MYSQL_PASSWORD=djcpass \
     mysql:8.4
   ```

### Buat database dan user (jika pakai MySQL Installer)

Buka MySQL Shell / MySQL Workbench sebagai `root`, lalu:

```sql
CREATE DATABASE difabel_jabar_connect CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER 'djc'@'localhost' IDENTIFIED BY 'djcpass';
GRANT ALL PRIVILEGES ON difabel_jabar_connect.* TO 'djc'@'localhost';
FLUSH PRIVILEGES;
```

## Setup lokal

```bash
npm install
cp .env.example .env      # Windows CMD: copy .env.example .env
```

Isi `.env` sesuai MySQL kamu (`DB_USER`, `DB_PASSWORD`, `DB_NAME`). Isi juga `JWT_SECRET` dengan string acak panjang, misalnya hasil `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`. Jika kosong, server development memakai secret acak sementara sehingga semua sesi hilang setiap restart; di production server menolak jalan.

Repository ini memakai akhir baris LF di semua OS (`.gitattributes`). Jika kamu meng-clone sebelum file itu ada dan `npm run format:check` gagal di Windows, pastikan tidak ada perubahan yang belum di-commit, lalu jalankan sekali `git rm -r --cached . -q` dan `git reset --hard` untuk checkout ulang dengan LF (file `.env` tidak ikut terhapus).

Cek koneksi database:

```bash
npm run db:check
# Koneksi MySQL berhasil (djc@127.0.0.1:3306/difabel_jabar_connect), versi server 8.4.x.
```

Jalankan API:

```bash
npm run dev               # auto-restart saat file berubah
```

Buka <http://localhost:5000/api/v1/health>:

```json
{ "data": { "status": "ok", "database": "up", "redis": "disabled", "timestamp": "..." } }
```

Jika MySQL mati, endpoint yang sama mengembalikan HTTP 503 dengan `"database": "down"`. `redis` bernilai `disabled` jika `REDIS_URL` kosong, atau `up`/`down`; Redis mati membuat `status` jadi `degraded` tetapi tetap HTTP 200.

## Docker dan Redis

Redis **opsional**. Jika `REDIS_URL` diisi, Redis dipakai untuk:

- **Rate limit** login gagal dan permintaan reset kata sandi: hitungan dibagi semua instance API dan tidak hilang saat server restart. Saat Redis putus, hitungan sementara disimpan di memori sehingga batas tetap berlaku.
- **Cache** `GET /categories` selama 5 menit, dihapus otomatis setiap admin menambah atau mengubah kategori.

Tanpa Redis, API berjalan seperti biasa (rate limit di memori, tanpa cache).

`docker-compose.yml` menyediakan mode standar Docker Compose v5 (butuh Docker Desktop yang sedang jalan):

```bash
# 1. Redis saja; API tetap `npm run dev` dengan MySQL lokal.
docker compose up -d
# lalu isi .env: REDIS_URL=redis://localhost:6379

# 2. Semuanya di Docker (disarankan untuk tim): Redis + MySQL 8.4 (port host 3308) + Auto-Migrate + API (port 5000) dengan live reload.
docker compose --profile full up --watch

# 3. Isi data dummy demo (1x saja — menghapus data lama):
docker compose --profile seed run --rm seed
```

MySQL di mode 2 adalah database baru yang terpisah dari MySQL lokal. `migrate` berjalan otomatis sebelum `api` menyala. Matikan dengan `docker compose --profile full down` (tambah `-v` untuk menghapus datanya). Jika `npm run dev` lokal sedang jalan, hentikan dulu karena port 5000 dipakai container API.

`Dockerfile` menggunakan multi-stage build (`node:22-alpine`): target `dev` untuk development lokal (`docker compose`) dan target `prod` (default, tanpa devDependencies) untuk deployment produksi.

Deploy demo ke satu VPS (Docker Compose + Caddy, frontend di Vercel): lihat [`deploy/vps/README.md`](deploy/vps/README.md).

## Auth

| Endpoint                            | Fungsi                                                             |
| ----------------------------------- | ------------------------------------------------------------------ |
| `POST /api/v1/auth/register`        | Daftar akun customer (akun mitra dibuat admin, `role` lain 403)    |
| `POST /api/v1/auth/login`           | Masuk, JWT dikirim di cookie HttpOnly `djc_token` dan di body      |
| `POST /api/v1/auth/logout`          | Menghapus cookie                                                   |
| `GET /api/v1/auth/me`               | User yang sedang login, plus status verifikasi untuk provider      |
| `POST /api/v1/auth/password/forgot` | Minta tautan reset kata sandi (berlaku 30 menit)                   |
| `POST /api/v1/auth/password/reset`  | Simpan kata sandi baru dengan token dari tautan                    |
| `GET /api/v1/auth/google`           | Login dengan Google (redirect ke Google, lalu kembali ke frontend) |
| `POST /api/v1/auth/google`          | Masuk/daftar dengan Google dari popup (kirim `code` dan `intent`)  |

Request dan respons memakai `name` untuk nama lengkap (kolom `users.full_name`). Sesi berlaku 24 jam, atau 7 hari jika login dengan `"remember": true`. Login gagal 10 kali dari IP yang sama dalam 15 menit dikunci sementara (429). Detail request dan respons ada di API contract bagian 4.

Jika SMTP di `.env` belum diisi, link reset muncul di terminal backend (`[mailer] Reset kata sandi untuk …`).

### Kirim email lewat Gmail

1. Pakai akun Gmail khusus proyek (bukan email pribadi) dan aktifkan Verifikasi 2 Langkah.
2. Buka Google Account → Security → App passwords, buat App Password, salin kode 16 karakternya.
3. Isi di `.env`: `SMTP_USER` (alamat Gmail), `SMTP_PASS` (App Password), dan opsional `MAIL_FROM`, mis. `"Difabel Jabar Connect <alamat@gmail.com>"`. `SMTP_HOST=smtp.gmail.com` dan `SMTP_PORT=465` sudah ada di `.env.example`.
4. Restart backend (Ctrl+C, lalu `npm run dev`) setelah mengubah `.env`.

Gmail membatasi sekitar 500 email per hari. Penyedia email final masih menunggu STK-OPN-03. Paket Railway yang lebih rendah bisa memblokir SMTP keluar; jika begitu, production perlu API email berbasis HTTP (mis. Resend atau Brevo) di balik fungsi `sendPasswordReset` yang sama di `src/services/mailer.js`.

<<<<<<< HEAD

### Login dengan Google

Tombol Google di frontend membuka `GET /api/v1/auth/google?redirect=/path`. Backend mengarahkan ke Google, lalu `/api/v1/auth/google/callback` memasang cookie `djc_token` (email terdaftar) atau mengarahkan ke `/register?google=not_registered&email=…&name=…` (email belum terdaftar). Detail di API contract A7.

1. Buka console.cloud.google.com, buat atau pilih project.
2. APIs & Services → OAuth consent screen: External, status Testing, tambahkan Gmail sendiri sebagai Test users.
3. APIs & Services → Credentials → Create credentials → OAuth client ID, tipe Web application.
4. Authorized redirect URIs: `http://localhost:5000/api/v1/auth/google/callback`.
5. Isi `GOOGLE_CLIENT_ID` dan `GOOGLE_CLIENT_SECRET` di `.env` (`GOOGLE_REDIRECT_URI` boleh kosong untuk lokal), lalu restart backend.

Frontend memakai popup Google Identity Services: tombol mengirim `code` ke `POST /api/v1/auth/google` dengan `intent` `login` (email belum terdaftar `404`) atau `register` (customer saja, wajib `phone`; email sudah ada `409`). Untuk alur ini:

- `VITE_GOOGLE_CLIENT_ID` di frontend harus sama dengan `GOOGLE_CLIENT_ID` di backend (satu OAuth client).
- Authorized JavaScript origins: `http://localhost:5173` (dan domain Vercel saat deploy).

Detail di API contract A8. Tanpa client ID/secret, `GET` kembali ke `/login?google_error=unavailable` dan `POST` dijawab `503`.

=======

> > > > > > > Coba dari terminal setelah `npm run db:seed` (PowerShell: pakai `curl.exe`):

```bash
curl -c cookie.txt -H "Content-Type: application/json" \
  -d '{"email":"budi@djc.test","password":"Demo12345"}' \
  http://localhost:5000/api/v1/auth/login
curl -b cookie.txt http://localhost:5000/api/v1/auth/me
```

Router fitur lain melindungi endpoint dengan middleware dari `src/middlewares/auth.js`:

```js
const { requireAuth, requireRole, requireActiveUser } = require('../middlewares/auth');
router.post('/bookings', requireAuth, requireRole('customer'), requireActiveUser(), createBooking);
// req.auth berisi { userId, role }
```

`requireActiveUser()` menolak aksi tulis (POST/PUT/PATCH/DELETE) dari akun `suspended` dengan `403 ACCOUNT_SUSPENDED`; GET tetap boleh. Pasang di setiap route tulis.

## Perintah

| Perintah                                    | Fungsi                                               |
| ------------------------------------------- | ---------------------------------------------------- |
| `npm run dev`                               | Menjalankan API dengan auto-restart (`node --watch`) |
| `npm start`                                 | Menjalankan API (production)                         |
| `npm run db:check`                          | Mengecek koneksi MySQL dari `.env`                   |
| `npm run db:migrate`                        | Menjalankan migrasi yang belum jalan (knex)          |
| `npm run db:rollback`                       | Membatalkan batch migrasi terakhir                   |
| `npm run db:fresh`                          | Rollback semua lalu migrasi ulang dari nol           |
| `npm run db:make-migration -- nama_migrasi` | Membuat file migrasi baru di `db/migrations/`        |
| `npm run db:seed`                           | Mengisi data dummy dari `db/seeds/`                  |
| `npm test`                                  | Menjalankan test (Node test runner + Supertest)      |
| `npm run lint` / `npm run lint:fix`         | ESLint                                               |
| `npm run format` / `npm run format:check`   | Prettier                                             |

Tes yang memakai MySQL sungguhan (koneksi, skema, seeder, auth) ikut dijalankan jika `DB_TEST=1`. Tes seeder mengisi ulang database dengan data dummy.

```bash
DB_TEST=1 npm test            # PowerShell: $env:DB_TEST=1; npm test
```

## Kategori

| Endpoint                           | Fungsi                                                             |
| ---------------------------------- | ------------------------------------------------------------------ |
| `GET /api/v1/categories`           | Kategori aktif, urut `sort_order` (publik, tanpa token)            |
| `POST /api/v1/admin/categories`    | Admin menambah kategori; slug dibuat dari nama jika tidak dikirim  |
| `PUT /api/v1/admin/categories/:id` | Admin mengubah kategori atau menonaktifkannya (`is_active: false`) |

Nama atau slug yang sudah dipakai ditolak `409`. Setiap perubahan admin dicatat di `admin_actions`. Coba dengan akun demo `admin@djc.test` / `Demo12345`.

<<<<<<< HEAD
=======

## Pencarian layanan

| Endpoint                   | Fungsi                                                         |
| -------------------------- | -------------------------------------------------------------- |
| `GET /api/v1/services`     | Cari layanan dengan kata kunci, filter, urutan, dan pagination |
| `GET /api/v1/services/:id` | Detail layanan beserta jadwal provider                         |

Filter: `q`, `category_id` atau `category` (slug), `city`, `min_price`, `max_price`, `min_rating`, `day_of_week`, `sort` (`newest`, `price_asc`, `price_desc`, `rating_desc`), `page`, `limit` (maks 50). Hanya layanan aktif milik provider verified yang tampil, dan koordinat provider hanya `public_lat`/`public_lng`. Contoh: `http://localhost:5000/api/v1/services?category=jahit&sort=price_asc`.

## Booking

| Endpoint                                            | Fungsi                                                             |
| --------------------------------------------------- | ------------------------------------------------------------------ |
| `POST /api/v1/bookings`                             | Customer memesan layanan (status awal `requested`)                 |
| `GET /api/v1/bookings`                              | Daftar pesanan milik customer atau yang masuk ke provider          |
| `GET /api/v1/bookings/:id`                          | Detail pesanan beserta riwayat status                              |
| `PUT`/`POST /api/v1/bookings/:id/accept`, `reject`  | Provider menerima atau menolak (`reason` wajib) pesanan            |
| `PUT`/`POST /api/v1/bookings/:id/start`, `complete` | Provider memulai dan menyelesaikan pesanan                         |
| `POST /api/v1/bookings/:id/reviews`                 | Customer memberi rating 1–5 dan ulasan setelah pesanan selesai     |
| `PUT`/`POST /api/v1/bookings/:id/cancel`            | Customer (requested/accepted) atau provider (accepted) membatalkan |

Alur status: `requested → accepted → in_progress → completed`, ditambah `rejected` dan `cancelled`. Lompatan status ditolak `409 INVALID_TRANSITION`, dan setiap perubahan dicatat di `booking_status_history` dalam transaksi yang sama. Telepon dan alamat lawan transaksi hanya terbuka saat status `accepted` atau `in_progress`, lalu dikunci lagi setelah selesai, ditolak, atau dibatalkan (BE-07); admin tidak melihat kontak atau alamat. Satu ulasan per pesanan; `rating_avg`/`rating_count` provider dihitung ulang otomatis. Pesanan `requested` yang tidak direspons 24 jam dibatalkan otomatis oleh sistem (dicek setiap `AUTO_CANCEL_INTERVAL_MINUTES`, default 5 menit). Coba dengan akun demo `budi@djc.test` (customer) dan `deni@djc.test` (provider).

## Chat per booking (BE-10)

| Endpoint                                   | Fungsi                                                                   |
| ------------------------------------------ | ------------------------------------------------------------------------ |
| `GET /api/v1/bookings/:id/messages`        | Riwayat pesan (`?limit=50&before_id=…`), plus `provider_disability_type` |
| `POST /api/v1/bookings/:id/messages`       | Kirim pesan `{ "message_text": "…" }` (1–1000 karakter), di-broadcast    |
| `PATCH /api/v1/bookings/:id/messages/read` | Tandai semua pesan yang diterima sebagai dibaca (`messages_read`)        |
| `GET /api/v1/chat/inbox`                   | Daftar percakapan: pesan terakhir dan jumlah belum dibaca                |

Yang boleh membaca hanya customer pemilik booking, provider penerima, atau admin (admin cuma bisa membaca). Selain itu ditolak `403`. Kirim pesan hanya bisa saat status `requested`, `accepted`, atau `in_progress`. Setelah `completed`, `rejected`, atau `cancelled`, chat jadi read-only (`400 CHAT_READ_ONLY`). Tag HTML/script di pesan dibuang server, tapi frontend tetap harus menampilkan pesan sebagai teks biasa.

Real-time lewat Socket.io di port yang sama dengan API (path `/socket.io`). Login dibaca dari cookie `djc_token`, jadi di frontend cukup `io(API_ORIGIN, { withCredentials: true })`. Klien lain bisa mengirim `auth: { token }`.

| Event dari klien | Payload                     | Event yang diterima                                 |
| ---------------- | --------------------------- | --------------------------------------------------- |
| `join_room`      | `{ booking_id }`            | ack `{ ok, data: { status, can_send } }`            |
| `send_message`   | `{ booking_id, text }`      | `new_message` ke room `booking:<id>`                |
| `typing`         | `{ booking_id, is_typing }` | `user_typing` ke peserta lain di room               |
| `mark_read`      | `{ booking_id }`            | `messages_read` ke room                             |
| `leave_room`     | `{ booking_id }`            | –                                                   |
| (otomatis)       | –                           | `inbox_updated` ke room `user:<id>` tiap pesan baru |

Setiap event menerima callback ack `{ ok: true, data }` atau `{ ok: false, error: { code, message } }`. Tanpa ack, error dikirim sebagai event `chat_error`. Coba pakai akun demo `budi@djc.test` (booking `DJC-0003`, provider `rina@djc.test`).

## Profil provider

| Endpoint                                  | Fungsi                                                                |
| ----------------------------------------- | --------------------------------------------------------------------- |
| `GET /api/v1/providers/:id`               | Profil publik provider verified (hanya koordinat kasar, tanpa alamat) |
| `GET`/`PUT /api/v1/provider/profile`      | Provider melihat dan mengubah profilnya sendiri, termasuk data privat |
| `GET`/`PUT /api/v1/provider/availability` | Jadwal mingguan provider; `PUT` mengganti seluruh jadwal              |
| `PUT /api/v1/provider/photo`              | Unggah foto profil ke Cloudinary (wajib `image_alt`)                  |
| `GET`/`POST /api/v1/provider/portfolio`   | Daftar dan tambah karya portofolio (gambar ke Cloudinary)             |
| `DELETE /api/v1/provider/portfolio/:id`   | Hapus karya portofolio milik sendiri                                  |

Saat provider menyimpan `lat`/`lng`, server menyimpan `public_lat`/`public_lng` = dibulatkan 2 desimal (sekitar 1,1 km), mis. `-6.238321, 106.975612` → `-6.24, 106.98` (`src/utils/location.js`). Endpoint publik tidak pernah mengirim koordinat asli, alamat, nomor alumni, atau jenis disabilitas. Coba dengan akun demo `deni@djc.test` / `Demo12345`.

### Upload gambar (Cloudinary)

Gambar dikirim sebagai data URI base64 di body JSON (`{ "image": "data:image/jpeg;base64,…", "image_alt": "…" }`), maks 5 MB, JPG/PNG/WebP/GIF/AVIF. Teks alternatif (`image_alt`) wajib; kosong atau hanya spasi ditolak `400`. Cloudinary menyimpan gambar sebagai WebP, maks 1200 px, kualitas otomatis.

1. Daftar gratis di cloudinary.com.
2. Buka Dashboard (Product Environment), salin **Cloud name**, **API Key**, dan **API Secret**.
3. Isi `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` di `.env`, lalu restart backend.

Tanpa ketiga nilai itu, endpoint upload menjawab `503` ("Upload gambar belum diaktifkan.").

## Admin

| Endpoint                                 | Fungsi                                                              |
| ---------------------------------------- | ------------------------------------------------------------------- |
| `GET /api/v1/admin/dashboard`            | Ringkasan jumlah user, provider, booking, dan ulasan                |
| `POST /api/v1/admin/providers`           | Admin membuat akun mitra (profil `pending`)                         |
| `PUT /api/v1/admin/providers/:id/verify` | Verifikasi (`verified`) atau tolak (`rejected`, wajib `note`) mitra |
| `PUT /api/v1/admin/reviews/:id/moderate` | Sembunyikan/tampilkan ulasan; rating provider dihitung ulang        |
| `PUT /api/v1/admin/users/:id/suspend`    | Tangguhkan akun (wajib `reason`); booking aktifnya dibatalkan       |
| `PUT /api/v1/admin/users/:id/activate`   | Aktifkan kembali akun                                               |

Semua aksi admin dicatat di `admin_actions`. Admin tidak bisa menangguhkan akunnya sendiri atau admin lain. Coba dengan akun demo `admin@djc.test` / `Demo12345`. Detail di API contract bagian 9a.

> > > > > > > origin/fix/admin-lists-review-locks

## Database: migrasi dan data dummy

Skema 12 tabel mengikuti `docs/technical/data-model.md` di repository dokumentasi (SP1-02): UUID `CHAR(36)`, waktu `DATETIME(6)` UTC, uang `BIGINT` rupiah, dan semua CHECK constraint. Tabel ke-13, `booking_messages`, ditambahkan untuk chat per booking (BE-10). Satu file migrasi per tabel di `db/migrations/`.

```bash
npm run db:migrate            # buat semua tabel
npm run db:seed               # HAPUS semua data lalu isi data dummy
npm run db:fresh              # drop semua tabel lalu migrasi ulang dari nol
```

Data dummy (SP1-09) berisi 10 user, 6 provider di 6 kota, 8 kategori, 8 layanan, 7 booking (satu per status), 2 review, dan 9 pesan chat (sebagian belum dibaca, untuk mencoba badge inbox). ID-nya tetap sama setiap seed ulang, dan tanggal booking dihitung dari hari ini.

Semua akun demo memakai password `Demo12345` (ganti lewat `SEED_PASSWORD` di `.env`):

| Peran                       | Email                                                              |
| --------------------------- | ------------------------------------------------------------------ |
| Admin                       | `admin@djc.test`                                                   |
| Customer                    | `budi@djc.test`, `ani@djc.test`, `citra@djc.test`                  |
| Provider verified           | `deni@djc.test`, `siti@djc.test`, `asep@djc.test`, `rina@djc.test` |
| Provider pending / rejected | `yusuf@djc.test` / `dewi@djc.test`                                 |

Di `NODE_ENV=production` seeder menolak jalan kecuali `SEED_FORCE=1`, supaya data asli tidak terhapus tanpa sengaja.

## Package yang dipakai

| Package              | Untuk apa                                                                                                 |
| -------------------- | --------------------------------------------------------------------------------------------------------- |
| `express`            | Web framework REST API                                                                                    |
| `mysql2`             | Driver MySQL 8                                                                                            |
| `knex`               | Migrasi dan seeder (`db/migrations`, `db/seeds`), sesuai kewajiban migration + seeder di keputusan Week 1 |
| `dotenv`             | Membaca `.env`                                                                                            |
| `cors`, `helmet`     | Izin origin frontend dan header keamanan dasar                                                            |
| `cookie-parser`      | Membaca cookie JWT `djc_token` (API contract 1.4)                                                         |
| `jsonwebtoken`       | Membuat dan memverifikasi JWT                                                                             |
| `bcryptjs`           | Hash password (NFR-SEC-01, salt rounds 10); JS murni, tidak perlu build tools di Windows                  |
| `zod`                | Validasi body dan query request                                                                           |
| `express-rate-limit` | Membatasi percobaan login berulang                                                                        |
| `redis`              | Client Redis (opsional) untuk rate limit bersama dan cache                                                |
| `rate-limit-redis`   | Store Redis untuk `express-rate-limit`                                                                    |

Dev: `eslint`, `prettier`, `supertest` (test HTTP), dan test runner bawaan Node (`node --test`).

## Struktur folder

```
djc-backend/
├── docs/api-contract.md       # API contract Draft v0.1
├── src/
│   ├── app.js                 # Membuat app Express (dipakai server dan test)
│   ├── server.js              # Menjalankan app.listen
│   ├── config/
│   │   ├── env.js             # Membaca .env
│   │   ├── db.js              # Pool koneksi mysql2 + ping
│   │   └── redis.js           # Client Redis opsional (REDIS_URL)
│   ├── routes/
│   │   ├── index.js           # Router /api/v1
│   │   ├── health.js          # GET /api/v1/health
│   │   ├── auth.js            # /api/v1/auth: register, login, logout, me, reset kata sandi
│   │   ├── categories.js      # /api/v1/categories (publik), /api/v1/admin/categories
│   │   ├── services.js        # /api/v1/services: pencarian dan detail layanan
│   │   ├── bookings.js        # /api/v1/bookings: pemesanan dan transisi status
│   │   ├── chat.js            # /api/v1/bookings/:id/messages dan /api/v1/chat/inbox
│   │   ├── admin.js           # /api/v1/admin: dasbor, mitra, moderasi, suspend
│   │   ├── providers.js       # /api/v1/providers/:id (publik), /api/v1/provider/* (provider)
│   │   ├── providerMedia.js   # Upload foto profil dan portofolio (Cloudinary)
│   │   └── googleAuth.js      # /api/v1/auth/google (OAuth redirect)
│   ├── middlewares/
│   │   ├── auth.js            # requireAuth, requireRole, requireActiveUser
│   │   ├── notFound.js        # 404 berformat standar
│   │   └── errorHandler.js    # Error berformat standar
│   ├── repositories/          # Query SQL per tabel (user, category, provider, service, booking, review, admin, chat)
│   ├── services/              # Mailer, Cloudinary, auto-cancel, chat, cache dan store rate limit Redis
│   ├── realtime/chatSocket.js # Socket.io chat per booking (BE-10)
│   ├── utils/
│   │   ├── response.js        # sendSuccess, ApiError
│   │   ├── token.js           # JWT dan cookie djc_token
│   │   └── validate.js        # Validasi body dengan zod
│   └── scripts/check-db.js    # npm run db:check
├── db/
│   ├── migrations/            # Migrasi knex, satu file per tabel
│   └── seeds/                 # Seeder data dummy
├── knexfile.js                # Konfigurasi knex, membaca .env
├── tests/                     # *.test.js
├── Dockerfile                 # Image production API
├── docker-compose.yml         # Redis (default), MySQL + API (profile full)
├── .env.example
├── eslint.config.js
└── .prettierrc.json
```

Fitur baru ditambahkan sebagai router di `src/routes/` dan didaftarkan di `src/routes/index.js`.

## Format respons

Sukses: `{ "data": ..., "meta": { ...pagination } }`
Error: `{ "error": { "code": "VALIDATION_ERROR", "message": "...", "details": [...] } }`

Untuk melempar error dari route: `throw new ApiError(404, 'NOT_FOUND', 'Provider tidak ditemukan.')`. Express 5 meneruskan error dari fungsi `async` ke error handler secara otomatis.

Daftar kode error lengkap ada di [`docs/api-contract.md`](docs/api-contract.md) bagian 1.3.
