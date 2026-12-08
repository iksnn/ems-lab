# EMS Lab Waktu dan Frekuensi - Kode Awal

Sistem monitoring suhu dan kelembapan: ESP32 + SHT31 -> MQTT -> InfluxDB -> Grafana + alert Telegram.

## Isi paket

| File | Fungsi |
|------|--------|
| `ems_firmware.ino` | Firmware ESP32 (SHT31, NTP, MQTT, buffer offline, jadwal 08/12/16) |
| `simulator.py` | Pengganti ESP32 untuk uji tanpa alat |
| `alert_bot.py` | Evaluasi aturan alert + notifikasi Telegram |
| `docker-compose.yml` | Mosquitto, InfluxDB, Telegraf, Grafana |
| `mosquitto.conf`, `telegraf.conf` | Konfigurasi pendukung |

Letakkan `docker-compose.yml`, `mosquitto.conf`, dan `telegraf.conf` di folder yang sama.

## Uji tanpa perangkat keras

### 1. Jalankan backend
```bash
docker compose up -d
```
Butuh Docker. Di laptop Windows/Mac gunakan Docker Desktop.

### 2. Jalankan simulator
```bash
pip install paho-mqtt requests
python simulator.py --host localhost --interval 5
```
Opsi uji:
- `--anomaly-after 60` : suhu naik bertahap 60 detik setelah mulai (untuk menguji alert)
- `--scheduled-every 120` : kirim data "terjadwal" tiap 2 menit (untuk menguji slot pagi/siang/sore tanpa menunggu jam asli)

### 3. Atur Grafana
1. Buka http://localhost:3000 (login awal `admin` / `admin`).
2. *Connections -> Data sources -> Add -> InfluxDB*.
3. Query language: **Flux**. URL: `http://influxdb:8086`. Organization: `bsn-snsu`. Token: sesuai `docker-compose.yml`. Default bucket: `ems`.
4. Buat panel dengan query contoh:
```flux
from(bucket: "ems")
  |> range(start: v.timeRangeStart, stop: v.timeRangeStop)
  |> filter(fn: (r) => r._measurement == "environment" and r.type == "realtime")
  |> filter(fn: (r) => r._field == "temp_c" or r._field == "rh_pct")
```
Untuk tabel rekaman harian, ganti `r.type == "scheduled"`.

### 4. Jalankan bot alert
```bash
python alert_bot.py
```
Tanpa token Telegram, bot berjalan dalam **mode uji** (pesan dicetak ke layar). Untuk mengaktifkan Telegram:
1. Buat bot lewat @BotFather, ambil token.
2. Kirim satu pesan ke bot Anda, lalu ambil `chat_id` (misalnya lewat `https://api.telegram.org/bot<TOKEN>/getUpdates`).
3. Jalankan:
```bash
export TELEGRAM_TOKEN="isi_token"
export TELEGRAM_CHAT_ID="isi_chat_id"
python alert_bot.py
```

Skenario uji yang disarankan:
- `python simulator.py --anomaly-after 60` -> bot memberi WARNING lalu CRITICAL suhu.
- Hentikan simulator dengan `Ctrl+C` -> alert perangkat OFFLINE.
- Jalankan lagi -> notifikasi PULIH.

## Saat alat sudah ada

1. Rangkai: SHT31 VIN->3V3, GND->GND, SDA->GPIO21, SCL->GPIO22, ADDR->GND (alamat 0x44). Pisahkan sensor dari ESP32 dengan kabel pendek agar panas ESP32 tidak memengaruhi pembacaan.
2. Arduino IDE: pasang paket board *esp32 by Espressif* dan library *Adafruit SHT31*, *PubSubClient*, *ArduinoJson (7.x)*.
3. Edit bagian KONFIGURASI di `ems_firmware.ino` (Wi-Fi, IP broker, `DEVICE_ID`).
4. Upload, buka Serial Monitor 115200, dan periksa log `[sensor]`, `[mqtt]`, `[waktu]`.
5. Verifikasi pembacaan dengan termohigrometer referensi sebelum data dipakai sebagai catatan resmi.

## Catatan dan keterbatasan

- **Firmware belum dikompilasi dan belum diuji di perangkat.** Kemungkinan perlu penyesuaian kecil saat pertama kali di-compile.
- **QoS:** PubSubClient hanya mengirim QoS 0. Kehilangan data saat jaringan putus ditutup oleh buffer LittleFS, tetapi bukan jaminan pengiriman QoS 1. Jika butuh QoS 1 penuh, pertimbangkan library ESP-MQTT/AsyncMqttClient.
- **Waktu:** firmware tidak mengirim data sebelum NTP tersinkron, karena data tanpa waktu valid tidak layak dicatat. Ganti `NTP_SERVER` ke server NTP internal lab bila tersedia.
- **Duplikat terjadwal:** jika ESP32 restart pada jendela 5 menit setelah jam terjadwal, slot yang sama bisa terkirim dua kali.
- **Keamanan:** konfigurasi ini hanya untuk uji coba (broker tanpa login, tanpa TLS, password/token default). Perbaiki sebelum dipasang di jaringan lab.
- **Watchdog:** baru ada restart otomatis bila Wi-Fi putus > 10 menit. Watchdog perangkat keras (WDT) belum dipasang.
- **Ambang alert** di `alert_bot.py` adalah usulan awal; sesuaikan dengan SOP laboratorium.
