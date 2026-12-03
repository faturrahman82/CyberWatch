# Integrasi agent CyberWatch

Agent mengirim heartbeat, metrik host, hasil probe, rekap trafik Apache per website, dan event keamanan ke API CyberWatch. Pasang satu agent pada setiap host yang ingin dipantau. Container Proxmox perlu agent sendiri agar metrik dan log yang terbaca benar-benar berasal dari container itu.

## Trafik tiap website

Konfigurasikan Apache dengan `apache-cyberwatch.conf` atau tambahkan format `cyberwatch_website` dari `nginx-cyberwatch.conf` pada blok `http`, lalu aktifkan access log khusus pada setiap virtual host. Jangan matikan access log utama yang digunakan operator.

```nginx
access_log /var/log/cyberwatch/websites.log cyberwatch_website;
```

Set `traffic_log_path` ke file tersebut. Agent mengirim hitungan per domain dan menit; IP mentah tidak dimasukkan ke rekap trafik. Log historis dilewati saat sumber pertama kali dihubungkan.

## Login website, firewall, dan reverse proxy

Sumber keamanan memakai satu file JSON Lines (satu objek JSON pada tiap baris). `security_logs` dapat berisi beberapa file sekaligus, masing-masing mempunyai checkpoint sendiri.

```json
{"event_id":"auth-01HABCDEF1234567890","event_type":"login_failed","observed_at":"2026-12-03T08:20:00Z","website":"portal.example.id","actor_ref":"operator@example.id","source_ref":"203.0.113.42","result":"failed"}
{"event_id":"fw-01HABCDEF1234567890","event_type":"firewall_denied","observed_at":"2026-12-03T08:21:00Z","source_ref":"203.0.113.42","protocol":"tcp","port":443,"action":"deny"}
{"event_id":"proxy-01HABCDEF1234567890","event_type":"proxy_blocked","observed_at":"2026-12-03T08:22:00Z","website":"portal.example.id","source_ref":"203.0.113.42","decision":"blocked"}
```

Event yang didukung:

| `event_type` | `source` | Kategori di CyberWatch |
| --- | --- | --- |
| `login_failed` | `website_auth` | `security.login_failed` |
| `login_succeeded` | `website_auth` | `security.login_succeeded` |
| `firewall_denied` | `firewall` atau `reverse_proxy` | `security.firewall.denied` |
| `connection_rate_limited` | `firewall` | `network.connection_limited` |
| `proxy_blocked` | `reverse_proxy` | `security.reverse_proxy.blocked` |

Untuk percobaan login gagal, sertakan `source_ref` dan `actor_ref`. `source_ref` dipseudonimkan menggunakan HMAC di API dan tidak ditampilkan sebagai alamat IP. `actor_ref` juga disamarkan sebelum disimpan. Jangan tulis kata sandi, token sesi, header otorisasi, atau isi formulir ke file ini.

CyberWatch tidak mengubah konfigurasi atau memblokir trafik pada website/firewall. Aplikasi, firewall, atau pipeline log di host harus menulis event terstruktur ke file yang dipantau. Pada setup awal, agent melewati isi file lama dan hanya mengirim baris baru. Berikan hak baca minimal kepada akun agent.

## Konfigurasi

Salin `config.example.json` menjadi `config.json`, ganti token dengan token enrollment aset terkait, lalu sesuaikan lokasi log pada host. `security_logs` boleh berisi sumber yang tersedia saja; hapus baris sumber yang belum dipasang. Konfigurasi lama dengan `security_log_path` dan `security_log_source` tunggal tetap didukung.
