import argparse
import json
import math
import random
import time
from datetime import datetime, timedelta, timezone

import paho.mqtt.client as mqtt

WIB = timezone(timedelta(hours=7))
SLOTS = {8: "pagi", 12: "siang", 16: "sore"}

def iso_now():
    return datetime.now(WIB).isoformat(timespec="seconds")

def make_payload(args, kind, temp, rh, slot=None):
    d = {
        "device_id": args.device,
        "location": args.location,
        "ts": iso_now(),
        "temp_c": round(temp, 2),
        "rh_pct": round(rh, 2),
        "type": kind,
        "rssi": random.randint(-70, -55),
        "fw": "sim-0.1",
    }
    if slot:
        d["slot"] = slot
    return json.dumps(d)

def main():
    p = argparse.ArgumentParser(description="Simulator perangkat EMS")
    p.add.argument("--host", default="localhost")
    p.add.argument("--port", type=int, default=1883)
    p.add.argument("--user", default=None)
    p.add.argument("--password", default=None)
    p.add.argument("--device", default="ems-wf-01")
    p.add.argument("--location", default="Lab-Waktu-Frekuensi-R1")
    p.add.argument("--interval", type=float, default=5.0, help="detik antar data real-time")
    p.add.argument("--anomaly-after", type=float, default=0,
                   help="detik sebelum suhu dinaikkan bertahap (0 = nonaktif)")
    p.add.argument("--scheduled-every", type=float, default=0,
                   help="kirim data terjadwal tiap N detik untuk uji (0 = jadwal asli 08/12/16 WIB)")

    args = p.parse_args()

    base = f"ems/{args.device}"
    client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id=f"sim-{args.device}")
    if args.user:
        client.username_pw_set(args.user, args.password)
    client.will_set(f"{base}/status", "offline", qos=1, retain=True)
    client.connect(args.host, args.port, keepalive=30)
    client.loop_start()
    client.publish(f"{base}/status", "online", qos=1, retain=True)
    print(f"Terhubung ke {args.host}:{args.port}, perangkat '{args.device}'. Ctrl+C untuk berhenti.")

