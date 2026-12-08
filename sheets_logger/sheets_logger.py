#!/usr/bin/env python3
"""Pencatat Google Sheets untuk EMS.

Berlangganan topik MQTT `ems/+/scheduled` (data jam 08, 12, 16), lalu mengirim
tiap data ke webhook Google Apps Script yang menuliskannya ke Google Sheets.

Data disimpan dulu di antrean berkas (pending.jsonl) sebelum dikirim, jadi tidak
hilang bila internet putus atau container dimulai ulang. Pengiriman diulang
berkala sampai berhasil. Webhook bersifat idempoten (satu sel per tanggal,
perangkat, dan slot), sehingga pengiriman ganda tidak membuat baris dobel.

Variabel lingkungan:
  MQTT_HOST, MQTT_PORT, MQTT_USER, MQTT_PASS
  SHEETS_WEBHOOK_URL   URL web app Apps Script (berakhiran /exec)
  SHEETS_SECRET        kata sandi bersama, sama dengan Script Property SECRET
  PENDING_FILE         lokasi antrean (default /data/pending.jsonl)
  RETRY_SECONDS        jeda ulang saat gagal (default 60)
"""
import json
import os
import sys
import threading
from datetime import datetime, timedelta, timezone
from pathlib import Path

import paho.mqtt.client as mqtt
import requests

MQTT_HOST = os.getenv("MQTT_HOST", "mosquitto")
MQTT_PORT = int(os.getenv("MQTT_PORT", "1883"))
MQTT_USER = os.getenv("MQTT_USER") or None
MQTT_PASS = os.getenv("MQTT_PASS") or None
WEBHOOK = os.getenv("SHEETS_WEBHOOK_URL", "").strip()
SECRET = os.getenv("SHEETS_SECRET", "")
PENDING = Path(os.getenv("PENDING_FILE", "/data/pending.jsonl"))
RETRY_S = int(os.getenv("RETRY_SECONDS", "60"))

WIB = timezone(timedelta(hours=7))
TOPIC = "ems/+/scheduled"
SLOTS = {"pagi", "siang", "sore"}

lock = threading.Lock()
wake = threading.Event()


def log(*a):
    print(datetime.now(WIB).strftime("%H:%M:%S"), *a, flush=True)


def build_record(payload):
    """Ubah payload MQTT menjadi rekaman untuk Sheets. None bila tidak valid."""
    try:
        slot = payload["slot"]
        temp = float(payload["temp_c"])
        rh = float(payload["rh_pct"])
        device = str(payload["device_id"])
    except (KeyError, TypeError, ValueError):
        return None
    if slot not in SLOTS or temp != temp or rh != rh:  # NaN tidak lolos
        return None
    try:
        dt = datetime.fromisoformat(str(payload.get("ts", ""))).astimezone(WIB)
    except ValueError:
        dt = datetime.now(WIB)
    return {
        "date": dt.strftime("%Y-%m-%d"),
        "time": dt.strftime("%H:%M:%S"),
        "device_id": device,
        "location": str(payload.get("location", "")),
        "slot": slot,
        "temp_c": round(temp, 2),
        "rh_pct": round(rh, 2),
    }


def enqueue(rec):
    PENDING.parent.mkdir(parents=True, exist_ok=True)
    with lock:
        with PENDING.open("a", encoding="utf-8") as f:
            f.write(json.dumps(rec, ensure_ascii=False) + "\n")
    wake.set()


def send(rec):
    if not WEBHOOK:
        log("SHEETS_WEBHOOK_URL belum diisi; data ditahan di antrean.")
        return False
    try:
        r = requests.post(WEBHOOK, json={**rec, "secret": SECRET}, timeout=30)
    except requests.RequestException as e:
        log("Gagal menghubungi Google:", type(e).__name__)
        return False
    try:
        body = r.json()
    except ValueError:
        log(f"Respons bukan JSON (HTTP {r.status_code}). Periksa deployment Apps Script: "
            "'Who has access' harus 'Anyone'.")
        return False
    if body.get("ok") is True:
        return True
    log("Webhook menolak data:", body.get("error", "tidak diketahui"))
    return False


def flush():
    """Kirim semua yang tertunda. Berhenti di kegagalan pertama agar tidak menunggu berulang."""
    with lock:
        lines = PENDING.read_text(encoding="utf-8").splitlines() if PENDING.exists() else []
    lines = [ln for ln in lines if ln.strip()]
    if not lines:
        return
    remaining = []
    sent = 0
    for i, line in enumerate(lines):
        try:
            rec = json.loads(line)
        except ValueError:
            continue  # baris rusak dibuang
        if send(rec):
            sent += 1
            log(f"Terkirim: {rec['date']} {rec['slot']} {rec['device_id']} {rec['temp_c']} C {rec['rh_pct']} %RH")
        else:
            remaining = lines[i:]
            break
    with lock:
        # tulis ulang: sisa yang gagal + data baru yang masuk selama pengiriman
        now_lines = PENDING.read_text(encoding="utf-8").splitlines() if PENDING.exists() else []
        added = now_lines[len(lines):]
        tmp = PENDING.with_suffix(".tmp")
        tmp.write_text("".join(ln + "\n" for ln in remaining + added), encoding="utf-8")
        tmp.replace(PENDING)
    if remaining:
        log(f"{len(remaining)} data masih menunggu; coba lagi dalam {RETRY_S} detik.")


def worker():
    while True:
        wake.wait(RETRY_S)
        wake.clear()
        try:
            flush()
        except Exception as e:  # pekerja tidak boleh mati
            log("Kesalahan tak terduga:", repr(e))


def on_connect(client, userdata, flags, reason_code, properties):
    log("Terhubung ke broker MQTT:", reason_code)
    client.subscribe(TOPIC, qos=1)


def on_message(client, userdata, msg):
    try:
        payload = json.loads(msg.payload)
    except ValueError:
        return
    rec = build_record(payload) if isinstance(payload, dict) else None
    if rec is None:
        log("Pesan terjadwal tidak valid diabaikan:", msg.topic)
        return
    log(f"Diterima: {rec['date']} {rec['slot']} {rec['device_id']}")
    enqueue(rec)


def main():
    log("Pencatat Google Sheets dimulai.",
        "Webhook:", "terpasang" if WEBHOOK else "BELUM DIISI")
    threading.Thread(target=worker, daemon=True).start()
    wake.set()  # kirim sisa antrean dari sesi sebelumnya
    client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id="ems-sheets-logger", clean_session=False)
    if MQTT_USER:
        client.username_pw_set(MQTT_USER, MQTT_PASS)
    client.on_connect = on_connect
    client.on_message = on_message
    client.reconnect_delay_set(1, 30)
    client.connect_async(MQTT_HOST, MQTT_PORT, keepalive=30)
    client.loop_forever(retry_first_connection=True)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        sys.exit(0)
