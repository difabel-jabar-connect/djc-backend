# Agar email reset kata sandi & OTP tidak masuk spam

Email dari backend (reset kata sandi, OTP rekening) dikirim lewat SMTP biasa. Masuk ke
folder spam hampir selalu karena **reputasi dan autentikasi pengirim**, bukan isi
email. Kode backend sudah mengirim email yang rapi: nama pengirim, versi teks dan HTML,
header `Auto-Submitted`, dan id unik per email. Sisanya diatur di sisi layanan email dan DNS.

## Pilihan 1: tetap Gmail (paling cepat, cocok untuk demo)

1. Pakai satu akun Gmail khusus aplikasi, mis. `difabeljabarconnect@gmail.com`, dengan
   App Password (lihat `.env.example`).
2. `MAIL_FROM` harus **alamat Gmail yang sama** dengan `SMTP_USER`. Jika berbeda, Gmail
   mengganti atau menandai pengirim dan email lebih mudah dianggap palsu.
3. Isi `MAIL_FROM_NAME=Difabel Jabar Connect` (atau tulis langsung
   `MAIL_FROM="Difabel Jabar Connect <alamat@gmail.com>"`).
4. Akun baru belum punya reputasi. Pada percobaan awal, minta penguji membuka email di folder
   Spam lalu klik **Bukan spam**. Gmail cepat belajar dari tindakan ini.

Keterbatasan: kuota Gmail sekitar 500 email/hari, dan reputasi bergantung pada satu akun pribadi.

## Pilihan 2: layanan email transaksional + domain sendiri (disarankan untuk produksi)

Pakai layanan seperti Brevo, Resend, Mailgun, atau Amazon SES dengan domain milik proyek
(mis. `djc.or.id`). Pengirim menjadi `noreply@djc.or.id`.

1. Daftarkan domain di layanan tersebut. Layanan akan memberi data DNS untuk ditambahkan
   di pengelola domain:
   - **SPF** (TXT di domain), mis. `v=spf1 include:<dari-layanan> ~all`.
     Hanya boleh ada **satu** record SPF per domain.
   - **DKIM** (TXT/CNAME dari layanan), yaitu tanda tangan digital email.
   - **DMARC** (TXT di `_dmarc.<domain>`). Mulai dengan
     `v=DMARC1; p=none; rua=mailto:<email-admin>`, lalu naikkan ke `p=quarantine` setelah
     semua email lolos.
2. Tunggu status domain **Verified** di dashboard layanan.
3. Isi variabel backend dengan kredensial SMTP layanan itu:
   `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM=noreply@<domain>`,
   `MAIL_FROM_NAME=Difabel Jabar Connect`. Opsional `MAIL_REPLY_TO=<email admin UPTD>`
   agar balasan pengguna sampai ke orang.
4. Restart backend, kirim satu email reset ke Gmail, buka **Tampilkan asli** (Show original),
   lalu pastikan SPF, DKIM, dan DMARC bertuliskan `PASS`.

## Cek cepat bila masih masuk spam

- Uji di <https://www.mail-tester.com>: kirim reset kata sandi ke alamat uji yang diberikan.
  Target skor ≥ 9/10.
- Tautan di email mengarah ke domain frontend (`FRONTEND_URL`). Domain sendiri lebih
  dipercaya daripada subdomain hosting gratis.
- Jangan mengirim banyak email uji berturut-turut ke alamat yang sama dalam waktu singkat.
