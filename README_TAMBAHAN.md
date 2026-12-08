# Tambahan: Dashboard Web dan Pencatat Google Sheets

Isi folder ini ditambahkan ke proyek EMS yang sudah berjalan (Mosquitto, Telegraf, InfluxDB, Grafana). Tidak ada berkas lama yang perlu diubah.

| Komponen | Fungsi |
|---|---|
| `dashboard/` | Web dashboard (port 8080) untuk jaringan BSN: suhu, RH, status perangkat, tabel rekaman jam 08/12/16, ekspor CSV |
| `sheets_logger/` | Menangkap data terjadwal dari MQTT dan mengirimnya ke Google Sheets |
| `sheets_logger/apps_script.gs` | Kode penerima di sisi Google |
| `docker-compose.override.yml` | Menambah dua layanan di atas ke Docker Compose Anda |
| `.env.example` | Contoh pengaturan rahasia |

## 1. Salin berkas

Letakkan di folder yang sama dengan `docker-compose.yml`:

- folder `dashboard/` dan `sheets_logger/`
- `docker-compose.override.yml`
- `.env.example` (salin menjadi `.env`)

## 2. Siapkan Google Sheets

1. Buat Google Sheet baru (mis. "Log Lingkungan Lab").
2. Buka **Extensions > Apps Script**, hapus isi bawaan, tempel seluruh isi `sheets_logger/apps_script.gs`, lalu simpan.
3. Buka **Project Settings > Script Properties > Add script property**: nama `SECRET`, nilai bebas dan sulit ditebak (mis. 20 karakter acak).
4. Klik **Deploy > New deployment > Web app**:
   - Execute as: **Me**
   - Who has access: **Anyone**
   - Klik Deploy, setujui izin yang diminta, lalu salin URL yang berakhiran `/exec`.
5. Cek: buka URL tersebut di browser. Harus muncul `{"ok":true,"info":"EMS webhook aktif"}`.

Setiap kali kode Apps Script diubah, buat **New deployment** (atau Manage deployments > Edit > New version) agar perubahan berlaku.

Sheet "Log Harian" dan "Data Mentah" dibuat otomatis saat data pertama masuk.

## 3. Isi `.env`

```
INFLUX_TOKEN=<sama dengan token InfluxDB Anda>
DASH_USER=<nama login dashboard>
DASH_PASS=<kata sandi dashboard>
SHEETS_WEBHOOK_URL=<URL /exec dari langkah 2>
SHEETS_SECRET=<sama persis dengan SECRET di Apps Script>
SHEET_URL=<tautan Google Sheet, untuk tombol "Buka Google Sheet">
```

## 4. Jalankan

```
docker compose up -d --build
docker compose ps
docker compose logs -f sheets-logger
```

Dashboard: `http://IP_SERVER:8080` dari komputer lain di jaringan BSN. Cek IP server dengan `ipconfig`.

Agar komputer lain bisa mengakses, buka port di Windows Firewall (PowerShell **Administrator**), dibatasi hanya jaringan lokal:

```
New-NetFirewallRule -DisplayName "EMS Dashboard 8080" -Direction Inbound -Protocol TCP -LocalPort 8080 -Action Allow -RemoteAddress LocalSubnet
```

## 5. Uji tanpa menunggu jam 08/12/16

Jalankan simulator dengan pengiriman terjadwal tiap 20 detik:

```
python simulator.py --port 11883 --scheduled-every 20
```

Dalam beberapa detik data muncul di dashboard dan di Google Sheet (lihat log `sheets-logger`: baris "Terkirim: ...").

Untuk melihat tampilan dashboard saja tanpa InfluxDB (data contoh):

```
cd dashboard
pip install -r requirements.txt
DEMO=1 uvicorn app:app --port 8080
```

## Cara kerja pencatat (singkat)

- Data jam 08/12/16 diterima dari topik `ems/+/scheduled`, **ditulis dulu ke antrean berkas**, baru dikirim ke Google.
- Bila internet putus atau container dimulai ulang, data tidak hilang; dikirim ulang tiap 60 detik sampai berhasil.
- Satu baris per tanggal dan perangkat, kolom Pagi/Siang/Sore. Pengiriman ganda hanya menimpa sel yang sama.
- Kata sandi bersama (`SECRET`) menolak permintaan dari pihak lain.

## Status pengujian

Sudah diuji di lingkungan pengembangan:

- Dashboard (mode demo): API, tampilan terang/gelap, layar HP, tooltip dan keyboard.
- Pencatat: konversi waktu WIB, validasi, antrean saat server mati, kirim ulang, secret salah (dengan webhook palsu).
- Apps Script: logika baris/kolom, idempoten, dua perangkat, penolakan input salah (dengan tiruan layanan Google).

**Belum diuji dan perlu Anda cek sendiri:** `docker compose up --build` di komputer Anda, pembacaan InfluxDB sungguhan oleh dashboard (jika tampil kosong, periksa `INFLUX_TOKEN` dan `docker compose logs dashboard`), dan deployment Apps Script sungguhan.

## Catatan keamanan

- Token `ganti-token-ini` dan kata sandi bawaan hanya untuk uji. Ganti sebelum dipasang permanen (token InfluxDB di `docker-compose.yml` dan `.env` harus sama).
- Isi `DASH_USER`/`DASH_PASS`. Basic auth tanpa HTTPS mengirim kata sandi apa adanya di jaringan lokal; cukup untuk LAN internal, bukan untuk internet.
- Jangan port-forward 8080 ke internet. Untuk akses dari luar BSN, minta tim TI menyediakan VPN.
- Google Sheets berarti data suhu dan RH keluar dari jaringan BSN ke layanan Google. Pastikan ini sesuai kebijakan instansi.
- Server (laptop/PC/Raspberry Pi) harus menyala terus agar pencatatan jam 08/12/16 tidak terlewat. Bila ESP32 mengirim saat server mati, data dikirim ESP32 dari buffer-nya setelah server kembali.
- Pada BSN-Hotspot yang mengisolasi perangkat, komputer lain mungkin tidak bisa membuka dashboard; gunakan jaringan kabel/Wi-Fi staf yang sama dengan server atau minta TI membuka aksesnya.
