# BHUMI GARUDA CyberWatch

**CyberWatch** adalah aplikasi web untuk membantu operator laboratorium pusat data memantau aset, telemetry host, event keamanan, alert, insiden, dan kesiapan pemulihan. Produk ini terdiri dari frontend React, REST API Express, agent host Python, dan worker untuk pekerjaan latar.

> **Status:** aplikasi telah dijalankan dan diverifikasi pada lingkungan lab lokal. Vercel dipilih sebagai target deployment berikutnya; deployment cloud belum dilakukan.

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

- Agent mengirim heartbeat, telemetry host, dan hasil probe ke API; ia tidak dapat membaca database aplikasi.
- Integrasi HMPS dan Proxmox berjalan dari backend. Proxmox menggunakan endpoint monitoring GET read-only; token tidak dikirim ke browser.
- Backup mencakup database lab yang dikonfigurasi. Berkas diverifikasi dengan ukuran, header, dan SHA-256.
- Uji pemulihan dibatasi ke `bgcw_recovery`; data utama tidak dipakai sebagai target restore.
- Mode live dan demo terpisah. Data demo tidak mencampur telemetry provider.

## Deployment Vercel

Aiven MySQL 8.4.11 dipakai sebagai database staging. Koneksi remote wajib memakai TLS dan CA Aiven. Backend menerima `DATABASE_SSL_CA_PATH` untuk CA PEM lokal atau `DATABASE_SSL_CA_BASE64` untuk environment deployment; migrasi staging lokal memakai `STAGING_DATABASE_URL` dan `STAGING_DATABASE_SSL_CA_PATH`. Nilai koneksi dan CA aktif tidak disimpan dalam Git.

Worker menghapus raw telemetry (`server_metrics`, `agent_heartbeats`, `service_checks`) yang diterima lebih dari 2 jam sebelumnya. Security events, alerts, incidents, audit logs, dan backup records tidak ikut terhapus oleh pembersihan ini.

Build FE dan BE lokal sudah lulus. Konfigurasi backend mengekspor Express untuk Vercel Functions dan menyediakan Daemon terpisah untuk purge telemetry; project Vercel CyberWatch sendiri belum dibuat. Tetapkan root project `frontend` dan `backend`, lalu isi environment Production backend dengan database Aiven ber-TLS, `SESSION_SECRET`, serta origin frontend. Monitoring Proxmox saat ini diperbarui saat endpoint monitoring diminta, belum menjadi sampling kontinu yang disimpan sebagai time series. Backup/restore cloud masih menunggu adapter object storage privat karena filesystem Daemon tidak persisten; jangan jalankan worker backup lokal sebagai worker produksi.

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

Vercel dipilih sebagai target, tetapi project belum dideploy. Frontend sudah memiliki fallback SPA untuk deep link React Router. Sebelum aplikasi cloud dapat berfungsi penuh, repository perlu dihubungkan ke Vercel, database MySQL cloud dan object storage backup perlu disiapkan, serta collector dan worker perlu dipindahkan dari siklus proses lokal ke runtime yang sesuai. Lihat dokumentasi resmi [Vercel Daemons](https://vercel.com/daemons) dan perhatikan batasannya.

## Lisensi

Lisensi repository belum ditentukan.
