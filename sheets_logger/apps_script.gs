/**
 * Penerima data jadwal EMS -> Google Sheets.
 *
 * Pasang di: Google Sheet > Extensions > Apps Script.
 * Lalu: Project Settings > Script Properties > tambah SECRET = (kata sandi bebas,
 * sama persis dengan SHEETS_SECRET di berkas .env).
 * Deploy > New deployment > Web app > Execute as: Me > Who has access: Anyone.
 *
 * Satu baris per tanggal dan perangkat di sheet "Log Harian". Data yang sama
 * dikirim dua kali hanya menimpa sel yang sama (aman untuk pengiriman ulang).
 * Sheet "Data Mentah" menyimpan jejak setiap data yang masuk.
 */
var SHEET_DAILY = 'Log Harian';
var SHEET_RAW = 'Data Mentah';
var HEADER_DAILY = ['Tanggal', 'Perangkat', 'Lokasi',
  'Pagi Suhu (°C)', 'Pagi RH (%)', 'Pagi Waktu',
  'Siang Suhu (°C)', 'Siang RH (%)', 'Siang Waktu',
  'Sore Suhu (°C)', 'Sore RH (%)', 'Sore Waktu'];
var HEADER_RAW = ['Dicatat', 'Tanggal', 'Waktu', 'Perangkat', 'Slot', 'Suhu (°C)', 'RH (%)'];
var SLOT_COL = { pagi: 4, siang: 7, sore: 10 };

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function getSheet_(name, header) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, header.length).setValues([header]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return sh;
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var d = JSON.parse(e.postData.contents);
    var secret = PropertiesService.getScriptProperties().getProperty('SECRET');
    if (!secret || d.secret !== secret) return json_({ ok: false, error: 'unauthorized' });

    var col = SLOT_COL[d.slot];
    if (!col) return json_({ ok: false, error: 'slot tidak dikenal' });
    var temp = Number(d.temp_c);
    var rh = Number(d.rh_pct);
    if (isNaN(temp) || isNaN(rh) || !d.date || !d.device_id) {
      return json_({ ok: false, error: 'data tidak valid' });
    }

    // Sheet harian: cari baris (tanggal + perangkat), buat bila belum ada
    var sh = getSheet_(SHEET_DAILY, HEADER_DAILY);
    var last = sh.getLastRow();
    var row = -1;
    if (last > 1) {
      var keys = sh.getRange(2, 1, last - 1, 2).getValues();
      for (var i = 0; i < keys.length; i++) {
        if (String(keys[i][0]) === d.date && String(keys[i][1]) === d.device_id) { row = i + 2; break; }
      }
    }
    if (row === -1) {
      row = last + 1;
      sh.getRange(row, 1, 1, 3).setNumberFormats([['@', '@', '@']]).setValues([[d.date, d.device_id, d.location || '']]);
    }
    sh.getRange(row, col, 1, 3).setNumberFormats([['0.0', '0.0', '@']]).setValues([[temp, rh, d.time || '']]);

    // Sheet mentah: jejak audit, selalu menambah baris
    var raw = getSheet_(SHEET_RAW, HEADER_RAW);
    var r = raw.getLastRow() + 1;
    raw.getRange(r, 1, 1, 7)
      .setNumberFormats([['yyyy-mm-dd hh:mm:ss', '@', '@', '@', '@', '0.0', '0.0']])
      .setValues([[new Date(), d.date, d.time || '', d.device_id, d.slot, temp, rh]]);

    return json_({ ok: true });
  } catch (err) {
    return json_({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}

/** Dapat dibuka di browser untuk memeriksa deployment hidup. */
function doGet() {
  return json_({ ok: true, info: 'EMS webhook aktif' });
}
