# Dashboard 5 ruangan dan rekap bulanan

Dibangun di atas versi tampilan yang Anda kirim (index.html, style.css, app.js).

## Yang baru

1. **Semua ruangan.** Lima kartu (ruang, alat acuan, suhu, RH, status) di atas halaman, dengan satu kalimat ringkasan ("Semua 5 ruangan normal" atau "1 perlu perhatian, 1 offline"). Klik kartu untuk membuka detail ruang itu.
2. **Data induk ruang dan alat** di `dashboard/points.json`.
3. **Rekap bulanan** di `/report` (tombol "Rekap bulanan"): lembar mirip PR01/6.3-001, tanggal 1 sampai 31 dengan Suhu dan RH Pagi/Siang/Sore, ditambah Min/Maks/Rata-rata, siap cetak A4 satu halaman, dan unduh CSV.

## Memasang

1. Ganti folder `dashboard/` dengan folder dari paket ini.
2. Di `docker-compose.yml`, pada layanan `dashboard`, tambahkan (agar `points.json` bisa diubah tanpa membangun ulang):
   ```
       volumes:
         - ./dashboard/points.json:/app/points.json:ro
   ```
3. Jalankan `docker compose up -d --build dashboard`.
4. Buka `http://IP_SERVER:8080` dan `http://IP_SERVER:8080/report`.

## Mengubah data ruang dan alat

Edit `dashboard/points.json`. Berkas dibaca ulang otomatis, tidak perlu menyalakan ulang.

- `device_id` harus **sama persis** dengan `DEVICE_ID` di firmware ESP32 untuk ruang itu.
- `ruang`, `termohigrometer` (tulisan persis seperti di kepala formulir), `nama_singkat` (untuk kartu).
- `resolusi`: jumlah desimal yang ditampilkan di rekap (suhu 1, RH 0 mengikuti formulir 2.49A). Nilai asli di database tidak dibulatkan.
- Bagian `form` berisi judul, nomor dokumen, edisi, tanggal terbit, dan catatan status yang dicetak di kepala dan kaki lembar.

ESP32 uji Anda (`ems-wf-01`) tetap tampil sebagai kartu "Belum terdaftar". Untuk memakainya sebagai salah satu ruang, ubah `device_id` salah satu baris di `points.json` menjadi `ems-wf-01`.

## Mencetak

Buka `/report`, pilih ruang dan bulan, klik "Cetak atau simpan PDF". Pilih kertas A4, skala 100%, dan matikan "Header and footers" di dialog cetak.

## Perlu Anda pastikan

- Alat nomor 2 (Extech 0418) saya taruh di ruang **2.49A** (dari formulir). Alat lain: 1 = 2.49, 3 = 2.46, 4 = 2.50, 5 = 2.50 A, sesuai urutan yang Anda tulis.
- Resolusi suhu 1 desimal dan RH bulat baru terkonfirmasi untuk formulir 2.49A. Samakan dengan formulir ruang lain.
- Arti "TF02" pada alat 3 dan 4 (saya tulis apa adanya pada nomor seri).
- Kepala formulir meniru PR01/6.3-001 Edisi 11/01 tanpa logo. Kaki lembar mencetak "Draf dari sistem monitoring (prototipe). Belum disahkan sebagai rekaman resmi." Ubah teks itu di `points.json` setelah penanggung jawab mutu menyetujui.
- Nilai di rekap berasal dari sensor, bukan dari termometer acuan. Keputusan apakah ini menggantikan pencatatan manual ada pada penanggung jawab mutu.
- Ambang suhu dan RH masih usulan (23 ± 2 °C, 40 sampai 60 %RH). Data formulir menunjukkan RH 64 dan 65, sehingga dashboard akan menandai kondisi itu "Waspada". Isi ambang dari SOP lewat variabel `TEMP_*` dan `RH_MIN`/`RH_MAX`.

## Perubahan pada berkas Anda

- `index.html`: tombol Rekap bulanan (2 tempat), bagian "Semua ruangan", baris Ruang dan Alat acuan di panel Perangkat.
- `style.css`: blok gaya kartu ruangan dan satu aturan untuk layar HP.
- `app.js`: `renderRooms`, `updateReportLinks`, `load()` memakai `/api/points`, `renderDevice` menampilkan ruang dan alat, pilihan perangkat berlabel ruang.
- Baru: `report.html`, `report.css`, `report.js`, `points.json`. `app.py` menambah `/api/points`, `/api/report`, `/report`.

## Status pengujian

Diuji: semua endpoint pada PostgreSQL 16 (batas bulan WIB, data ganda terbaru menang, slot tak dikenal diabaikan, pembulatan setengah ke atas, perangkat tak terdaftar), mode demo lima titik, tampilan desktop dan HP, cetak A4 satu halaman untuk bulan 30 dan 31 hari.

Belum diuji: dengan data ESP32 dan Telegraf nyata, dan `docker compose up --build` penuh.

## Belum ada (usulan berikutnya)

Pengisian manual dengan keterangan untuk slot kosong, cek silang dengan termohigrometer acuan, data sertifikat kalibrasi, dan ambang per ruangan.
