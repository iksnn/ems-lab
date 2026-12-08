#!/usr/bin/env python3
"""Bot alert EMS: berlangganan MQTT, mengevaluasi aturan, mengirim notifikasi Telegram.

Instalasi : pip install paho-mqtt requests
Jalankan  : python alert_bot.py
Tanpa TELEGRAM_TOKEN / TELEGRAM_CHAT_ID, bot berjalan mode uji (pesan hanya dicetak ke layar).

Variabel lingkungan (opsional):
  MQTT_HOST, MQTT_PORT, MQTT_USER, MQTT_PASS, TELEGRAM_TOKEN, TELEGRAM_CHAT_ID

CATATAN: ambang di bawah adalah USULAN AWAL. Sesuaikan dengan SOP laboratorium.
"""
import json
import os
import threading
import time
from collections import deque

import paho.mqtt.client as mqtt
import requests

MQTT_HOST = os.getenv("MQTT_HOST", "localhost")
MQTT_PORT = int(os.getenv("MQTT_PORT", "1883"))
MQTT_USER = os.getenv("MQTT_USER")
MQTT_PASS = os.getenv("MQTT_PASS")
TG_TOKEN = os.getenv("TELEGRAM_TOKEN")
TG_CHAT = os.getenv("TELEGRAM_CHAT_ID")

# ---- Ambang (usulan awal) ----
TEMP_TARGET = 23.0
TEMP_WARN = 2.0      # |T - target| > 2  -> WARNING
TEMP_CRIT = 3.0      # |T - target| > 3  -> CRITICAL
RH_MIN, RH_MAX = 40.0, 60.0
RATE_LIMIT_C = 1.0   # perubahan suhu > 1 C ...
RATE_WINDOW_S = 15 * 60  # ... dalam 15 menit -> WARNING
NO_DATA_AFTER_S = 180
DEBOUNCE = 3         # butuh 3 pembacaan berturut-turut sebelum alert/pulih
REMINDER_S = 30 * 60  # pengingat bila kondisi bertahan

RULES = ("temp", "rh", "rate")
lock = threading.Lock()
devices = {}


def state(dev):
    return devices.setdefault(dev, {
        "bad": {}, "ok": {}, "active": {}, "last_sent": {},
        "hist": deque(), "last_seen": time.time(),
        "no_data": False, "offline_lwt": False,
    })


def notify(sev, dev, text):
    msg = f"[{sev}] {dev} | {text}"
    print(time.strftime("%H:%M:%S"), msg, flush=True)
    if TG_TOKEN and TG_CHAT:
        try:
            requests.post(
                f"https://api.telegram.org/bot{TG_TOKEN}/sendMessage",
                json={"chat_id": TG_CHAT, "text": msg}, timeout=10,
            )
        except requests.RequestException as e:
            print("Gagal kirim Telegram:", e, flush=True)


def evaluate(dev, temp, rh, now):
    st = state(dev)
    st["hist"].append((now, temp))
    while st["hist"] and now - st["hist"][0][0] > RATE_WINDOW_S:
        st["hist"].popleft()

    v = {}
    dev_t = abs(temp - TEMP_TARGET)
    if dev_t > TEMP_CRIT:
        v["temp"] = ("CRITICAL", f"Suhu {temp:.2f} C menyimpang {dev_t:.2f} C dari {TEMP_TARGET} C (batas ±{TEMP_CRIT})")
    elif dev_t > TEMP_WARN:
        v["temp"] = ("WARNING", f"Suhu {temp:.2f} C menyimpang {dev_t:.2f} C dari {TEMP_TARGET} C (batas ±{TEMP_WARN})")
    if rh < RH_MIN or rh > RH_MAX:
        v["rh"] = ("WARNING", f"Kelembapan {rh:.1f} %RH di luar {RH_MIN:.0f}-{RH_MAX:.0f} %RH")
    t0, temp0 = st["hist"][0]
    if abs(temp - temp0) > RATE_LIMIT_C:
        v["rate"] = ("WARNING", f"Suhu berubah {temp - temp0:+.2f} C dalam {(now - t0) / 60:.1f} menit (cek AC)")
    return v


def apply_rules(dev, violations, now):
    st = state(dev)
    for rule in RULES:
        if rule in violations:
            sev, msg = violations[rule]
            st["ok"][rule] = 0
            st["bad"][rule] = st["bad"].get(rule, 0) + 1
            if st["bad"][rule] >= DEBOUNCE:
                prev = st["active"].get(rule)
                due = (prev != sev) or (now - st["last_sent"].get(rule, 0) >= REMINDER_S)
                if due:
                    notify(sev, dev, msg)
                    st["active"][rule] = sev
                    st["last_sent"][rule] = now
        else:
            st["bad"][rule] = 0
            st["ok"][rule] = st["ok"].get(rule, 0) + 1
            if rule in st["active"] and st["ok"][rule] >= DEBOUNCE:
                notify("PULIH", dev, f"Aturan '{rule}' kembali normal.")
                del st["active"][rule]


def on_connect(client, userdata, flags, reason_code, properties):
    print("Terhubung ke broker, kode:", reason_code, flush=True)
    client.subscribe([("ems/+/realtime", 1), ("ems/+/heartbeat", 1), ("ems/+/status", 1)])


def on_message(client, userdata, msg):
    parts = msg.topic.split("/")
    if len(parts) != 3:
        return
    _, dev, kind = parts
    now = time.time()
    with lock:
        st = state(dev)
        if kind == "status":
            text = msg.payload.decode(errors="ignore").strip()
            if text == "offline":
                st["offline_lwt"] = True
                notify("CRITICAL", dev, "Perangkat OFFLINE (status MQTT).")
            elif text == "online" and st["offline_lwt"]:
                st["offline_lwt"] = False
                notify("PULIH", dev, "Perangkat kembali ONLINE.")
        elif kind in ("realtime", "heartbeat"):
            st["last_seen"] = now
            if st["no_data"]:
                st["no_data"] = False
                notify("PULIH", dev, "Data diterima kembali.")
            if kind == "realtime":
                try:
                    d = json.loads(msg.payload)
                    temp, rh = float(d["temp_c"]), float(d["rh_pct"])
                except (ValueError, KeyError, TypeError):
                    return
                apply_rules(dev, evaluate(dev, temp, rh, now), now)


def main():
    mode = "Telegram AKTIF" if (TG_TOKEN and TG_CHAT) else "mode uji (hanya cetak ke layar)"
    print("Bot alert dimulai -", mode, flush=True)
    client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id="ems-alert-bot")
    if MQTT_USER:
        client.username_pw_set(MQTT_USER, MQTT_PASS)
    client.on_connect = on_connect
    client.on_message = on_message
    client.connect(MQTT_HOST, MQTT_PORT, keepalive=30)
    client.loop_start()
    try:
        while True:
            time.sleep(10)
            now = time.time()
            with lock:
                for dev, st in devices.items():
                    if (now - st["last_seen"] > NO_DATA_AFTER_S
                            and not st["no_data"] and not st["offline_lwt"]):
                        st["no_data"] = True
                        notify("CRITICAL", dev, f"Tidak ada data > {NO_DATA_AFTER_S // 60} menit.")
    except KeyboardInterrupt:
        pass
    finally:
        client.loop_stop()
        client.disconnect()


if __name__ == "__main__":
    main()
