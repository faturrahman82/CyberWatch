# BHUMI GARUDA CyberWatch

**CyberWatch** adalah aplikasi web untuk membantu operator laboratorium pusat data memantau aset, telemetry host, event keamanan, alert, insiden, dan kesiapan pemulihan. Produk ini terdiri dari frontend React, REST API Express, agent host Python, dan worker untuk pekerjaan latar.

> **Status:** aplikasi berjalan di lab lokal dan frontend/API telah dideploy ke Vercel. Health check API produksi terverifikasi pada 3 Desember 2026. Login operator, MFA admin, worker restore produksi, serta telemetry HMPS dan Proxmox belum diverifikasi sebagai satu alur operasional.

## Fitur

CyberWatch menyediakan 16 layar operasional:

1. Masuk dan sesi pengguna
2. Ringkasan kondisi operasi
3. Monitoring infrastruktur
4. Daftar aset dan detail server
5. Monitoring keamanan
6. Triage alert
7. Pengelolaan insiden
8. Detail insiden, bukti, dan timeline
9. Backup
10. Uji pemulihan ke sandbox
11. Laporan, analitik, dan ekspor CSV
12. Pengguna dan peran
13. Audit log
14. Pengaturan umum
15. Aturan deteksi
16. Topologi infrastruktur (**Pratinjau P2**)

Status operasional menggunakan data dari agent, database, serta sumber monitoring yang dikonfigurasi. Mode demo dipisahkan dan berlabel **Demo · Data ilustratif**. Bila data belum ada atau terlambat, antarmuka menampilkan status kosong, stale, unknown, atau `N/A`; nilai tidak dibuat-buat.

## Arsitektur

```text
Browser
  └── Frontend React/Vite
        └── REST API Express 5
              ├── Prisma ORM 7 ── MySQL
              ├── Agent Python ── heartbeat, metrik host, probe layanan
              ├── Collector HMPS dan Proxmox ── permintaan monitoring GET
              └── Worker ── backup, verifikasi, uji pemulihan sandbox
```

Frontend berkomunikasi hanya dengan API; kredensial provider dan database berada di backend. Agent tidak memiliki akses langsung ke database. Collector Proxmox memakai akses read-only. Worker membatasi restore ke database sandbox yang ditetapkan.

### Teknologi

| Bagian | Teknologi | Tanggung jawab |
|---|---|---|
| Frontend | React, TypeScript, Vite, Tailwind CSS | Antarmuka dan routing 16 layar |
| Data UI | TanStack Query | Cache, status loading/error, dan refresh data operasional |
| Grafik | Recharts | Grafik telemetry dan analitik |
| Ikon | Lucide React | Ikon navigasi dan kontrol |
| Backend | Node.js, Express 5, TypeScript | REST API, validasi, sesi, kontrol akses, dan audit |
| Database | MySQL 8, Prisma ORM 7, Prisma Migrate | Model data, query, dan migrasi skema |
| Agent | Python, `psutil` | Heartbeat, metrik host, dan probe yang diizinkan |
| Worker | Node.js, utilitas MySQL | Backup, checksum, dan pemulihan terisolasi |

## Struktur repository

```text
CyberWatch/
├── README.md
├── .gitignore
├── frontend/
│   ├── e2e/                   # Skenario browser Playwright
│   ├── public/                # Aset statis
│   ├── src/
│   │   ├── app/               # Model, environment, dan hook bersama
│   │   ├── components/        # Komponen UI bersama
│   │   ├── lib/               # Klien REST API
│   │   ├── pages/             # Operasi, keamanan, insiden, pemulihan, admin
│   │   ├── App.tsx            # Shell dan deklarasi route
│   │   └── main.tsx           # Bootstrap aplikasi
│   ├── vercel.json            # Fallback route untuk React Router
│   ├── package.json
│   └── vite.config.ts
└── backend/
    ├── agent/                 # Agent Python dan contoh konfigurasinya
    ├── prisma/
    │   ├── migrations/        # SQL migrasi yang ditinjau
    │   ├── schema.prisma      # Model database
    │   └── seed.ts            # Data awal lab
    ├── scripts/               # Setup admin/agent, preflight, dan tooling tes
    ├── src/
    │   ├── routes/            # Modul API: auth, infra, insiden, laporan, admin
    │   ├── server.ts          # Middleware dan komposisi route Express
    │   ├── external-monitoring.ts
    │   ├── worker.ts          # Job backup dan pemulihan
    │   └── db.ts              # Prisma Client dan adapter MySQL
    ├── openapi.yaml           # Kontrak API
    ├── prisma.config.ts
    └── package.json
```

## Persiapan lab lokal

### Prasyarat

- Windows dan Laragon dengan MySQL 8.0 aktif di `127.0.0.1:3306`
- Node.js dan npm yang kompatibel dengan dependensi proyek
- Python 3.11 atau lebih baru
- `mysql.exe` dan `mysqldump.exe` dari instalasi MySQL Laragon

Buat database terpisah untuk `bgcw_development`, `bgcw_shadow`, `bgcw_test`, `bgcw_lab`, dan `bgcw_recovery`. Jangan gunakan database aplikasi lain.

### Instalasi

Jalankan perintah dari PowerShell di root repository:

```powershell
Copy-Item backend/.env.example backend/.env
```

Isi `backend/.env` dengan konfigurasi mesin lokal. Jangan gunakan contoh password apa pun sebagai kredensial sungguhan. File environment, konfigurasi token agent, akun admin lokal, dan backup tidak disimpan di Git.

```powershell
Push-Location backend
npm ci
npm run prisma:generate
npm run db:migrate:dev
npm run db:migrate:deploy
npm run db:seed
Pop-Location

Push-Location frontend
npm ci
Pop-Location

Push-Location backend
py -m venv .venv
.\.venv\Scripts\Activate.ps1
py -m pip install -r agent/requirements.txt
Pop-Location
```

`db:migrate:dev` membuat migrasi pengembangan dan memakai `bgcw_shadow`. Tinjau SQL yang dihasilkan sebelum menjalankan `db:migrate:deploy` pada database lab. Buat akun admin pertama lewat `npm run setup:admin`; tidak ada akun atau password admin bawaan.

### Menjalankan aplikasi

Jalankan tiap proses di terminal tersendiri:

```powershell
# API — terminal 1
cd backend
npm run dev
```

```powershell
# Worker — terminal 2
cd backend
npm run worker
```

```powershell
# Agent — terminal 3, setelah database dan admin siap
cd backend
.\.venv\Scripts\Activate.ps1
npm run setup:agent
npm run agent
```

```powershell
# Frontend — terminal 4
cd frontend
npm run dev
```

Buka `http://127.0.0.1:5173`. API health tersedia di `http://127.0.0.1:4000/health`; kontrak OpenAPI tersedia di `http://127.0.0.1:4000/api/openapi.yaml`.

## Data dan integrasi

### Trafik website dan layanan per server

Di **Monitoring Infrastruktur**, pilih server untuk melihat metrik host, probe layanan, serta request dan error 5xx per website. Tampilan trafik yang sama tersedia di Ringkasan, Monitoring Keamanan, detail aset, dan Laporan. Alert HTTP menyertakan nama website jika log sumber menyediakan nama tersebut. Panel laporan trafik mencakup satu jam terakhir, mengikuti jendela pengumpulan trafik.

Pada setiap server Apache yang dikelola, masukkan [konfigurasi log CyberWatch](backend/agent/apache-cyberwatch.conf) di konfigurasi global Apache, lalu muat ulang Apache. Arahkan `traffic_log_path` pada konfigurasi agent server itu ke `logs/cyberwatch-websites.log` dengan path absolut. Daftarkan setiap agent ke aset servernya sendiri. Agent mengirim jumlah request dan error per website, tanpa alamat IP, URL halaman, atau isi request. Log lama berformat Common ditampilkan sebagai website belum teridentifikasi. Layanan lain terlihat setelah probe yang sesuai dikonfigurasi.

Untuk layanan TCP tambahan, administrator membuka **Daftar Aset → detail server → Tambah layanan TCP**. Daftarkan nama layanan dan kode seperti `tcp_postgresql`, lalu tambahkan `"tcp_probes": { "tcp_postgresql": 5432 }` ke `backend/agent/config.json` pada server tersebut. Mulai ulang agent agar ia memeriksa port lokal itu. Status menunjukkan hasil koneksi TCP.

### Menghubungkan website dan layanan HMPS atau Proxmox

Di **Monitoring Infrastruktur → Server HMPS dan Proxmox**, pilih **Daftarkan sebagai aset** untuk mengaitkan identitas host atau VM dari integrasi. Buka **Atur agent dan layanan** pada baris server yang sama. Angka jaringan HMPS berupa laju transfer. Jika Proxmox menyediakan penghitung jaringan, angka ditampilkan sebagai total byte. Jumlah request HTTP dihitung dari log website pada bagian terpisah.

1. Di detail aset, pilih **Enroll agent** dan simpan token di server yang sesuai. Untuk website yang berjalan di dalam VM atau kontainer Proxmox, jalankan agent di dalam VM atau kontainer tersebut. Gunakan agent di node hanya untuk layanan dan web server yang memang berjalan di node.
2. Salin `main.py`, `requirements.txt`, dan `config.example.json` ke host itu. Buat `config.json` dari contoh, isi token aset, set `api_url` ke alamat HTTPS CyberWatch yang bisa dijangkau host, dan gunakan `"probes": []` untuk menonaktifkan probe bawaan khusus lab Laragon. Backend lab yang hanya mendengarkan loopback memerlukan jalur HTTPS yang disetujui sebelum host lain bisa mengirim data.
3. Gunakan format log [Apache](backend/agent/apache-cyberwatch.conf) atau [Nginx](backend/agent/nginx-cyberwatch.conf). Arahkan `traffic_log_path` ke file agregasi dan beri akun agent akses baca ke file tersebut. Tambahkan port ke `tcp_probes` setelah probe layanan didaftarkan pada asetnya.
4. Instal dependensi pada lingkungan Python host dan jalankan `python3 main.py` dari direktori agent. Panel server menampilkan status sumber log dan layanan setelah sampel pertama masuk.

- Agent mengirim heartbeat, telemetry host, dan hasil probe ke API; ia tidak dapat membaca database aplikasi.
- Pada Windows Laragon, setup agent otomatis mencari `logs/access.log` Apache yang aktif. Jika lokasinya berbeda, set `CYBERWATCH_APACHE_ACCESS_LOG` sebelum `npm run setup:agent`. Agent mengubah baris Apache menjadi jumlah request dan error 5xx per menit; baris mentah dan alamat IP tidak dikirim. Jendela trafik disimpan 24 jam.
- Rule `security.http_traffic_anomaly` membuka alert dugaan anomali bila satu menit memuat sedikitnya 120 request dan 20% error 5xx, atau mencapai dua kali ambang request (default 240 request/menit). Ini sinyal lonjakan/beban, bukan bukti bahwa serangan DDoS terjadi. Kondisi pulih setelah dua jendela menit normal yang berurutan.
- Rule `security.password_spray` membuka alert bila satu sumber memiliki sedikitnya lima akun berbeda dengan login gagal dalam lima menit. Identitas sumber disimpan sebagai HMAC pseudonim; worker memulihkan kondisi setelah lima menit tanpa login gagal baru.
- Halaman Monitoring Keamanan menunjukkan konektivitas dan aktivitas terbaru dua sumber tersebut. Halaman Alert menyertakan ringkasan bukti agar operator dapat menilai alert dan menghubungkannya dengan insiden.
- Probe MySQL dan API CyberWatch membuka satu alert per gangguan setelah tiga kegagalan berturut-turut secara default. Dua probe sukses menandai kondisi pulih dengan status triage tetap tercatat. Jalankan migrasi sebelum menjalankan API dan worker versi ini. Untuk memantau kegagalan total API ingest atau database CyberWatch sendiri, gunakan monitor independen yang bisa mengirim peringatan tanpa kedua komponen tersebut.
- Integrasi HMPS dan Proxmox berjalan dari backend. Proxmox menggunakan endpoint monitoring GET read-only; token tidak dikirim ke browser.
- Backup mencakup database lab yang dikonfigurasi. Berkas diverifikasi dengan ukuran, header, dan SHA-256.
- Uji pemulihan dibatasi ke `bgcw_recovery`; data utama tidak dipakai sebagai target restore.
- Mode live dan demo terpisah. Data demo tidak mencampur telemetry provider.

## Deployment Vercel

Aiven MySQL 8.4.11 menjadi database remote. Koneksi produksi wajib memakai TLS dan CA Aiven. Backend membaca CA dari `DATABASE_SSL_CA_BASE64` di Vercel, sedangkan migrasi manual lokal menggunakan `STAGING_DATABASE_URL` dan `STAGING_DATABASE_SSL_CA_PATH`. Simpan semua nilai rahasia di environment Vercel atau file lokal yang diabaikan Git.

Repository terhubung ke dua project Vercel, `cyberwatch-api` dan `cyberwatch-web`, dengan deployment dari branch `main`. Backend menjalankan Express sebagai Function dan `Dockerfile.worker` sebagai Daemon untuk job backup, verifikasi, uji pemulihan, serta pembersihan telemetry. Frontend meneruskan `/api/*` ke domain backend agar sesi tetap satu origin. Backend membutuhkan `DATABASE_URL`, `DATABASE_SSL_CA_BASE64`, `SESSION_SECRET`, `SESSION_SECURE=true`, `FRONTEND_ORIGIN`, `PROXMOX_BASE_URL`, `PROXMOX_ALLOWED_HOSTS`, `PROXMOX_API_TOKEN`, `BACKUP_STORAGE_DRIVER=blob`, `BACKUP_SOURCE_DATABASE`, `BACKUP_SOURCE_CONFIG_KEY`, `RECOVERY_DATABASE`, serta token Blob privat dari integrasi Vercel Storage. Nilai rahasia dikelola melalui environment target dan tidak dicatat di dokumentasi.

Backup privat disimpan di Vercel Blob; file sementara worker dihapus setelah dipakai. Pastikan target database pemulihan terpisah dan diizinkan sebelum menjalankan uji restore. Worker menghapus raw telemetry (`server_metrics`, `agent_heartbeats`, `service_checks`) yang diterima lebih dari 2 jam sebelumnya; security events, alerts, incidents, audit logs, dan backup records tetap mengikuti retensinya sendiri.

Integrasi Proxmox mengambil data saat endpoint monitoring diminta. Function tidak menyimpan polling kontinu di memori; Worker berjalan terpisah untuk job dan purge. Tanpa konfigurasi HMON, panel HMON menampilkan keadaan belum terhubung. Vercel Daemons masih dalam public beta dan pemakaian mengikuti kuota akun.

Jangan menaruh token, API key, password, file `.env`, konfigurasi agent aktif, atau backup di source code, README, issue publik, maupun screenshot.

## Pemeriksaan

```powershell
Push-Location backend
npm run db:migrate:test
npm run lint
npm run typecheck
npm run build
npm test
npm run test:browser
Pop-Location

Push-Location frontend
npm run lint
npm run build
npm run test:e2e
Pop-Location
```

Tes backend/browser memakai database khusus `bgcw_test`. Pastikan `TEST_DATABASE_URL` menunjuk ke schema tes yang terpisah sebelum menjalankan tes. Jangan arahkan pengujian ke database lab.

## Status deployment

Deployment dilakukan dari branch `main`. Periksa domain frontend/backend, migrasi database, login admin pertama, monitoring, worker, dan Blob setelah setiap project terbit. Vercel Daemons berjalan terpisah dari request HTTP, sedangkan collector host lokal tetap dijalankan dari komputer yang dipantau. Lihat [dokumentasi Vercel Daemons](https://vercel.com/docs/daemons) untuk status beta dan batas platform.

Status rilis: kedua project Vercel aktif, migrasi produksi diterapkan otomatis sebelum deployment, dan health check API mengonfirmasi database terhubung. Verifikasi login, MFA admin, worker dan database pemulihan, serta data live dari HMPS dan Proxmox masih menjadi syarat sebelum menyatakan sistem siap untuk operasi internet.

## Lisensi

Lisensi repository belum ditentukan.
