# Migrasi InfluxDB ke PostgreSQL

Alur baru: ESP32 → Mosquitto → **Telegraf** → **PostgreSQL** → Grafana dan Dashboard web. Alert bot dan pencatat Google Sheets membaca langsung dari MQTT, jadi tidak berubah.

## Apa yang berubah

| Berkas / folder | Tindakan |
|---|---|
| `docker-compose.yml` | **Ganti** (InfluxDB diganti PostgreSQL; dashboard dan sheets-logger sudah digabung; port MQTT tetap `11883`) |
| `telegraf.conf` | **Ganti** (output ke PostgreSQL) |
| `db/init.sql` | **Baru** (tabel dan akun baca-saja) |
| `dashboard/` | **Ganti** (membaca PostgreSQL dengan SQL) |
| `sheets_logger/` | Sama seperti sebelumnya (boleh ditimpa) |
| `docker-compose.override.yml` | **Hapus** (isinya sudah ada di `docker-compose.yml`) |
| `.env` | **Perbarui** dari `.env.example` (kini ada `PG_PASSWORD`, `PG_RO_PASSWORD`) |
| `mosquitto.conf`, `alert_bot.py`, `Simulator.py`, firmware | Tidak berubah |

## Langkah

1. Di terminal, folder `ems-lab`, hentikan yang lama **sebelum** mengganti berkas:
   ```
   docker compose down
   ```
2. Ganti/tambahkan berkas sesuai tabel di atas. Simpan `docker-compose.yml` lama dengan nama lain bila ingin cadangan.
3. Salin `.env.example` menjadi `.env`, lalu isi kata sandi (hindari tanda `'` dan `\`). Nilai bawaan hanya untuk uji.
4. Jalankan:
   ```
   docker compose up -d --build
   docker compose ps
   ```
5. Pastikan data masuk (tunggu sekitar 30 detik setelah ESP32 atau simulator mengirim):
   ```
   docker compose logs telegraf
   docker compose exec postgres psql -U ems -d ems -c "select time, device_id, type, temp_c, rh_pct from environment order by time desc limit 5"
   ```
   Log Telegraf yang sehat tidak berisi `Error`. Kalau kosong, kirim hasil kedua perintah di atas.
6. Buka `http://localhost:8080` untuk dashboard.

Catatan: `init.sql` hanya berjalan saat volume database masih kosong. Kalau Anda mengubah `PG_RO_PASSWORD` setelah database terbentuk, jalankan `docker compose down -v` (menghapus semua data database) atau ubah kata sandinya dengan `ALTER ROLE ems_ro PASSWORD '...'`.

## Grafana

Tambahkan sumber data sekali saja: **Connections > Data sources > Add > PostgreSQL**

- Host: `postgres:5432`
- Database: `ems`
- User: `ems_ro`, Password: isi `PG_RO_PASSWORD`
- TLS/SSL mode: `disable`

Contoh query panel Time series (suhu):

```sql
SELECT time, temp_c AS "Suhu"
FROM environment
WHERE type = 'realtime' AND device_id = 'ems-wf-01' AND $__timeFilter(time)
ORDER BY time
```

Untuk kelembapan, ganti `temp_c` menjadi `rh_pct`. Panel dari InfluxDB lama tidak ikut pindah; buat ulang dengan query seperti di atas.

## Data lama di InfluxDB

Data uji di InfluxDB tidak dipindahkan. Volume lamanya masih ada di Docker; hapus bila sudah tidak perlu:
```
docker volume ls
docker volume rm <nama-volume-yang-berakhiran-influxdb_data>
```

## Hal yang perlu diketahui

- Hanya `ems_ro` (baca-saja) yang dipakai dashboard dan Grafana. Telegraf memakai akun `ems` yang berhak menulis.
- Port 5432 tidak dibuka ke luar container. Untuk DBeaver di laptop yang sama, hapus tanda `#` pada bagian `ports` layanan `postgres`.
- Data tidak dihapus otomatis. Satu perangkat menghasilkan sekitar 5.800 baris per hari, jadi ukurannya kecil. Untuk penyimpanan jangka panjang, rencanakan cadangan: `docker compose exec postgres pg_dump -U ems ems > cadangan.sql`.
- Bila nanti datanya sangat besar, PostgreSQL bisa dilengkapi TimescaleDB tanpa mengubah query SQL dasar.

## Status pengujian

Sudah diuji dengan PostgreSQL 16 sungguhan: `init.sql`, akun baca-saja (baca boleh, tulis ditolak), semua endpoint dashboard (perangkat, grafik 1 jam sampai 7 hari, rekaman terjadwal, input jahat, database mati → 503).

**Belum diuji:** Telegraf menulis ke PostgreSQL dan `docker compose up` (lingkungan pengembangan tidak punya Docker dan Telegraf). Bagian ini yang pertama perlu diperiksa di langkah 5.
