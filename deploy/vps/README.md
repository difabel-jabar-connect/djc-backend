# Deploy backend ke VPS (Docker Compose + Caddy)

Untuk demo di satu VPS Ubuntu kecil (diuji untuk ukuran 1 vCPU / 1 GB RAM). Frontend tetap di Vercel dan memanggil
API lewat rewrite `/api/*` dan `/socket.io/*` (DPL-01), sehingga cookie login tetap first-party di domain Vercel.

```
Browser ──HTTPS──> Vercel (frontend + rewrite) ──HTTPS──> Caddy :443 ──> api:5000 ──> mysql, redis
Browser ──HTTPS──> Caddy :443 (halaman bayar palsu /mock-gateway, lewat API_PUBLIC_URL)
```

## 1. Siapkan VPS (sekali)

```bash
# Swap 2 GB: build image dan MySQL butuh lebih dari 1 GB RAM saat puncak.
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile
sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab

# Docker Engine + Compose plugin (skrip resmi Docker).
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker $USER   # keluar lalu login SSH lagi

# Firewall: hanya SSH, HTTP, HTTPS.
sudo ufw allow OpenSSH && sudo ufw allow 80/tcp && sudo ufw allow 443/tcp && sudo ufw enable
```

Port Docker yang dibuka di `compose.yaml` hanya 80 dan 443 (Caddy). MySQL dan Redis tidak punya port publik.

## 2. Ambil kode dan isi konfigurasi

```bash
git clone https://github.com/difabel-jabar-connect/djc-backend.git
cd djc-backend/deploy/vps
cp vps.env.example .env && chmod 600 .env
nano .env
```

Isi minimal: `API_DOMAIN`, `DB_ROOT_PASSWORD`, `DB_PASSWORD`, `CORS_ORIGIN`, `FRONTEND_URL`, `JWT_SECRET`,
`NIK_SECRET`, `MOCK_GATEWAY_SECRET`, `API_PUBLIC_URL`, `SEED_PASSWORD`. Buat secret dengan `openssl rand -hex 48`.

Tanpa domain sendiri, `API_DOMAIN` bisa memakai `<ip-dengan-strip>.sslip.io` (mis. `203-0-113-10.sslip.io`) yang
otomatis mengarah ke IP itu. Jika domain Vercel belum ada, isi `CORS_ORIGIN`/`FRONTEND_URL` belakangan lalu jalankan
`docker compose up -d` lagi.

## 3. Jalankan

```bash
docker compose up -d --build     # build image, migrasi otomatis, API, Caddy
docker compose ps                # semua Up; migrate Exited (0)
curl https://$API_DOMAIN/api/v1/health
```

Health yang sehat: `{"data":{"status":"ok","database":"up","redis":"up",...}}`. Sertifikat HTTPS diambil Caddy saat
request pertama; lihat `docker compose logs caddy` jika gagal (port 80/443 harus terbuka dan domain harus mengarah
ke IP VPS).

Isi data demo **sekali saja** (menghapus semua data):

```bash
docker compose run --rm -e SEED_SET=demo -e SEED_FORCE=1 migrate npx knex seed:run
```

## 4. Update setelah ada perubahan di `main`

```bash
cd djc-backend && git pull
cd deploy/vps && docker compose up -d --build
```

Migrasi baru berjalan otomatis lewat service `migrate` sebelum API start.

## 5. Backup dan pemulihan

```bash
# Backup ke file di VPS, lalu salin ke laptop (scp) dan simpan di luar VPS.
docker compose exec mysql sh -c 'mysqldump -uroot -p"$MYSQL_ROOT_PASSWORD" --single-transaction "$MYSQL_DATABASE"' > backup-$(date +%F).sql

# Pulihkan dari file backup.
docker compose exec -T mysql sh -c 'mysql -uroot -p"$MYSQL_ROOT_PASSWORD" "$MYSQL_DATABASE"' < backup-YYYY-MM-DD.sql
```

## Catatan keamanan mode demo

- `ALLOW_MOCK_PAYMENT=true`: siapa pun yang membuka tautan bayar bisa menandai tagihan lunas. Hanya untuk demo tanpa
  uang asli.
- `Caddyfile` mempercayai `X-Forwarded-For` dari mana pun agar IP klien asli dari Vercel terbaca (`TRUST_PROXY=2`).
  Klien yang memanggil domain API langsung bisa memalsukan IP untuk menghindari rate limit per IP.
- `DEV_SIMULATION` selalu mati di production, jadi `/api/v1/dev/sim/*` tidak tersedia.
