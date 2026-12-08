"""Dashboard web EMS Lab Waktu dan Frekuensi.

Membaca data dari PostgreSQL (tabel `environment`) dan menyajikannya sebagai halaman web.
Mode demo (DEMO=1) memakai data simulasi tanpa database, untuk uji tampilan.

Variabel lingkungan:
  PG_HOST, PG_PORT, PG_DB, PG_USER, PG_PASSWORD   (sebaiknya akun baca-saja)
  TEMP_TARGET, TEMP_WARN, TEMP_CRIT, RH_MIN, RH_MAX   (ambang acuan, usulan awal)
  OFFLINE_AFTER_S   detik tanpa data sebelum perangkat dianggap offline (180)
  SLOT_GRACE_MIN    menit toleransi sebelum slot terjadwal dianggap tidak tercatat (15)
  DASH_USER, DASH_PASS   login dasar opsional (kosong = tanpa login)
  SHEET_URL         tautan Google Sheet untuk tombol di halaman (opsional)
  DEMO, DEMO_TEMP_OFFSET
"""
import base64
import calendar
import json
import math
import os
import re
import secrets
import statistics
from datetime import datetime, timedelta, timezone
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

BASE = Path(__file__).resolve().parent
WIB = timezone(timedelta(hours=7))
UTC = timezone.utc


def _f(name, default):
    return float(os.getenv(name, str(default)))


DEMO = os.getenv("DEMO", "").lower() in ("1", "true", "yes")
PG_HOST = os.getenv("PG_HOST", "postgres")
PG_PORT = int(os.getenv("PG_PORT", "5432"))
PG_DB = os.getenv("PG_DB", "ems")
PG_USER = os.getenv("PG_USER", "ems_ro")
PG_PASSWORD = os.getenv("PG_PASSWORD", "")

T_TARGET = _f("TEMP_TARGET", 23)
T_WARN = _f("TEMP_WARN", 2)
T_CRIT = _f("TEMP_CRIT", 3)
RH_MIN = _f("RH_MIN", 40)
RH_MAX = _f("RH_MAX", 60)
OFFLINE_AFTER_S = int(_f("OFFLINE_AFTER_S", 180))
GRACE_MIN = int(_f("SLOT_GRACE_MIN", 15))
AUTH_USER = os.getenv("DASH_USER", "")
AUTH_PASS = os.getenv("DASH_PASS", "")
SHEET_URL = os.getenv("SHEET_URL", "").strip()

SLOTS = [("pagi", "Pagi", 8), ("siang", "Siang", 12), ("sore", "Sore", 16)]
SLOT_KEYS = {s[0] for s in SLOTS}
# rentang -> (lama, lebar jendela rata-rata dalam detik)
RANGES = {
    "1h": (timedelta(hours=1), 60),
    "6h": (timedelta(hours=6), 300),
    "24h": (timedelta(hours=24), 900),
    "7d": (timedelta(days=7), 3600),
}
DEVICE_RE = re.compile(r"^[A-Za-z0-9_.-]{1,64}$")
MONTH_RE = re.compile(r"^(\d{4})-(0[1-9]|1[0-2])$")
MONTHS_ID = ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus",
             "September", "Oktober", "November", "Desember"]

# Data induk ruang dan alat acuan. Berkas dibaca ulang otomatis bila diubah.
POINTS_FILE = Path(os.getenv("POINTS_FILE", str(BASE / "points.json")))
DEFAULT_FORM = {
    "judul": "Catatan Kondisi Lingkungan", "judul_en": "Records of Environmental Condition",
    "organisasi": "", "no_dok": "", "edisi": "", "tgl_terbit": "",
    "status_dokumen": "Draf dari sistem monitoring (prototipe). Belum disahkan sebagai rekaman resmi.",
}
_points_cache = {"mtime": None, "data": None}


def load_points():
    try:
        mt = POINTS_FILE.stat().st_mtime
        if _points_cache["mtime"] != mt:
            raw = json.loads(POINTS_FILE.read_text(encoding="utf-8"))
            pts = {}
            for p in raw.get("points", []):
                dev = str(p.get("device_id", ""))
                if not DEVICE_RE.match(dev):
                    continue
                res = p.get("resolusi") or {}
                pts[dev] = {
                    "device_id": dev,
                    "ruang": str(p.get("ruang", "")),
                    "termohigrometer": str(p.get("termohigrometer", "")),
                    "nama_singkat": str(p.get("nama_singkat") or p.get("termohigrometer") or dev),
                    "resolusi": {"suhu": max(0, min(3, int(res.get("suhu", 1)))),
                                 "rh": max(0, min(3, int(res.get("rh", 0))))},
                }
            _points_cache.update(mtime=mt, data={"form": {**DEFAULT_FORM, **(raw.get("form") or {})}, "points": pts})
    except (OSError, ValueError, TypeError) as e:
        if _points_cache["data"] is None:
            print("Data induk tidak terbaca:", repr(e), flush=True)
            _points_cache["data"] = {"form": DEFAULT_FORM, "points": {}}
    return _points_cache["data"]


def rnd(v, nd):
    """Pembulatan ke atas pada 5 (seperti pembulatan manual), sesuai resolusi alat."""
    if v is None or v != v:
        return None
    return float(Decimal(str(v)).quantize(Decimal(1).scaleb(-nd), rounding=ROUND_HALF_UP))


def iso(dt):
    return dt.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def rd(v):
    return None if v is None else round(float(v), 2)


def temp_status(t):
    dev = abs(t - T_TARGET)
    return "crit" if dev > T_CRIT else "warn" if dev > T_WARN else "ok"


def rh_status(h):
    return "warn" if (h < RH_MIN or h > RH_MAX) else "ok"


# ---------------------------------------------------------------- sumber data
def fold_scheduled(rows):
    """Satu nilai per (tanggal WIB, slot); data terbaru menimpa yang lama."""
    out = {}
    for t, slot, temp, rh in rows:
        t = t.astimezone(WIB)
        out[(t.date().isoformat(), slot)] = {"temp": temp, "rh": rh, "time": t.strftime("%H:%M")}
    return out


class PgSource:
    """Membaca tabel `environment` di PostgreSQL. Akun yang dipakai cukup baca-saja."""

    def __init__(self):
        self.dsn = {"host": PG_HOST, "port": PG_PORT, "dbname": PG_DB, "user": PG_USER,
                    "password": PG_PASSWORD, "connect_timeout": 5}

    def _rows(self, sql, params):
        import psycopg

        with psycopg.connect(**self.dsn, autocommit=True) as conn, conn.cursor() as cur:
            cur.execute(sql, params)
            return cur.fetchall()

    def latest(self):
        rows = self._rows(
            """SELECT DISTINCT ON (device_id) device_id, location, time, temp_c, rh_pct
               FROM environment
               WHERE type = 'realtime' AND device_id IS NOT NULL
                 AND temp_c IS NOT NULL AND rh_pct IS NOT NULL
                 AND time > now() - interval '7 days'
               ORDER BY device_id, time DESC""", ())
        return {dev: {"device_id": dev, "location": loc or "", "time": t, "temp": tc, "rh": rh}
                for dev, loc, t, tc, rh in rows}

    def series(self, device, range_key):
        span, step_s = RANGES[range_key]
        rows = self._rows(
            """SELECT to_timestamp(floor(extract(epoch FROM time) / %(step)s::int) * %(step)s::int) AS bucket,
                      avg(temp_c), avg(rh_pct)
               FROM environment
               WHERE type = 'realtime' AND device_id = %(dev)s
                 AND time >= now() - make_interval(secs => %(span)s::int)
               GROUP BY bucket ORDER BY bucket""",
            {"step": step_s, "dev": device, "span": int(span.total_seconds())})
        end = datetime.now(UTC)
        return [(t, a, b) for t, a, b in rows], step_s, end - span, end

    def scheduled(self, device, days):
        rows = self._rows(
            """SELECT time, slot, temp_c, rh_pct FROM environment
               WHERE type = 'scheduled' AND device_id = %s AND slot = ANY(%s)
                 AND temp_c IS NOT NULL AND rh_pct IS NOT NULL
                 AND time >= now() - make_interval(days => %s::int)
               ORDER BY time""", (device, sorted(SLOT_KEYS), days + 1))
        return fold_scheduled(rows)

    def scheduled_month(self, device, start, end):
        rows = self._rows(
            """SELECT time, slot, temp_c, rh_pct FROM environment
               WHERE type = 'scheduled' AND device_id = %s AND slot = ANY(%s)
                 AND temp_c IS NOT NULL AND rh_pct IS NOT NULL
                 AND time >= %s AND time < %s
               ORDER BY time""", (device, sorted(SLOT_KEYS), start, end))
        return fold_scheduled(rows)


class DemoSource:
    """Data simulasi untuk uji tampilan. Tidak dipakai di pemasangan nyata."""

    # (selisih suhu, dasar RH, geseran fase, umur data terakhir dalam detik)
    PROFILES = [(0.0, 49.0, 0.0, 7), (0.25, 52.0, 0.9, 11), (-0.35, 47.0, 1.7, 4),
                (2.6, 55.0, 2.4, 9), (0.1, 50.0, 3.1, 1500)]

    def __init__(self):
        self.offset = _f("DEMO_TEMP_OFFSET", 0)
        self.devices = list(load_points()["points"]) or ["ems-wf-01"]

    def _idx(self, device):
        return self.devices.index(device) if device in self.devices else 0

    def _prof(self, device):
        return self.PROFILES[self._idx(device) % len(self.PROFILES)]

    def _val(self, ts, device):
        dt, rh0, ph, _age = self._prof(device)
        temp = (T_TARGET - 0.4 + self.offset + dt + 0.7 * math.sin(ts / 10800 * 2 * math.pi + ph)
                + 0.15 * math.sin(ts / 700 + ph))
        rh = rh0 + 4.0 * math.sin(ts / 18000 * 2 * math.pi + 1 + ph) + 0.5 * math.sin(ts / 410 + ph)
        return temp, rh

    def latest(self):
        now = datetime.now(UTC)
        pts = load_points()["points"]
        out = {}
        for dev in self.devices:
            at = now - timedelta(seconds=self._prof(dev)[3])
            t, h = self._val(at.timestamp(), dev)
            out[dev] = {"device_id": dev, "location": "Ruang " + (pts.get(dev, {}).get("ruang") or "demo"),
                        "time": at, "temp": t, "rh": h}
        return out

    def series(self, device, range_key):
        span, step_s = RANGES[range_key]
        end = datetime.now(UTC)
        end_ts = math.floor(end.timestamp() / step_s) * step_s
        n = int(span.total_seconds() // step_s)
        rows = []
        for i in range(n + 1):
            ts = end_ts - (n - i) * step_s
            t, h = self._val(ts, device)
            rows.append((datetime.fromtimestamp(ts, UTC), t, h))
        return rows, step_s, end - span, end

    def _scheduled(self, device, first, last):
        now = datetime.now(WIB)
        idx = self._idx(device)
        out = {}
        d = first
        while d <= last:
            for si, (key, _label, hour) in enumerate(SLOTS):
                at = datetime(d.year, d.month, d.day, hour, 0, 12, tzinfo=WIB)
                # beberapa slot sengaja kosong agar tampilan "tidak tercatat" bisa dilihat
                if at > now or (idx * 7 + d.toordinal() * 3 + si * 5) % 17 == 0:
                    continue
                t, h = self._val(at.timestamp(), device)
                out[(d.isoformat(), key)] = {"temp": t, "rh": h, "time": at.strftime("%H:%M")}
            d += timedelta(days=1)
        return out

    def scheduled(self, device, days):
        today = datetime.now(WIB).date()
        return self._scheduled(device, today - timedelta(days=days - 1), today)

    def scheduled_month(self, device, start, end):
        return self._scheduled(device, start.date(), (end - timedelta(days=1)).date())


src = DemoSource() if DEMO else PgSource()

# --------------------------------------------------------------------- aplikasi
app = FastAPI(title="EMS Dashboard", docs_url=None, redoc_url=None, openapi_url=None)


@app.middleware("http")
async def guard(request: Request, call_next):
    if AUTH_USER and AUTH_PASS and request.url.path != "/healthz":
        ok = False
        hdr = request.headers.get("authorization", "")
        if hdr.startswith("Basic "):
            try:
                user, _, pw = base64.b64decode(hdr[6:]).decode("utf-8").partition(":")
                ok = secrets.compare_digest(user.encode(), AUTH_USER.encode()) and \
                    secrets.compare_digest(pw.encode(), AUTH_PASS.encode())
            except Exception:
                ok = False
        if not ok:
            return Response(status_code=401, headers={"WWW-Authenticate": 'Basic realm="EMS Lab"'})
    resp = await call_next(request)
    resp.headers["Cache-Control"] = "no-store"
    resp.headers["X-Content-Type-Options"] = "nosniff"
    resp.headers["Content-Security-Policy"] = "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'"
    return resp


def check_device(device):
    if not DEVICE_RE.match(device or ""):
        raise HTTPException(400, "nama perangkat tidak valid")


def run(fn, *args):
    try:
        return fn(*args)
    except HTTPException:
        raise
    except Exception as e:  # kegagalan database tidak boleh membocorkan detail
        print("Kesalahan sumber data:", repr(e), flush=True)
        raise HTTPException(503, "Database tidak dapat dihubungi")


@app.get("/healthz")
def healthz():
    return {"ok": True, "demo": DEMO}


@app.get("/api/config")
def api_config():
    return {
        "demo": DEMO,
        "temp": {"target": T_TARGET, "warn": T_WARN, "crit": T_CRIT},
        "rh": {"min": RH_MIN, "max": RH_MAX},
        "offline_after_s": OFFLINE_AFTER_S,
        "sheet_url": SHEET_URL,
        "slots": [{"key": k, "label": lbl, "time": f"{h:02d}:00"} for k, lbl, h in SLOTS],
    }


def device_state(dev, d, now):
    age = max(0, int((now - d["time"]).total_seconds()))
    online = age <= OFFLINE_AFTER_S
    ts, rs = temp_status(d["temp"]), rh_status(d["rh"])
    worst = "crit" if "crit" in (ts, rs) else "warn" if "warn" in (ts, rs) else "ok"
    return {
        "device_id": dev, "location": d.get("location", ""), "time": iso(d["time"]), "age_s": age,
        "online": online, "temp": rd(d["temp"]), "rh": rd(d["rh"]),
        "temp_status": ts, "rh_status": rs, "status": worst if online else "offline",
    }


@app.get("/api/devices")
def api_devices():
    now = datetime.now(UTC)
    devices = [device_state(dev, d, now) for dev, d in sorted(run(src.latest).items())]
    return {"devices": devices, "server_time": iso(now)}


@app.get("/api/points")
def api_points():
    """Semua ruang/alat terdaftar (urutan sesuai points.json) beserta kondisi terkini."""
    now = datetime.now(UTC)
    cfg = load_points()
    latest = run(src.latest)
    order = list(cfg["points"]) + sorted(d for d in latest if d not in cfg["points"])
    points, attention, offline = [], 0, 0
    for dev in order:
        meta = cfg["points"].get(dev) or {}
        item = device_state(dev, latest[dev], now) if dev in latest else {
            "device_id": dev, "location": "", "time": None, "age_s": None, "online": False,
            "temp": None, "rh": None, "temp_status": None, "rh_status": None, "status": "nodata"}
        item.update(registered=bool(meta), ruang=meta.get("ruang", ""), nama_singkat=meta.get("nama_singkat", dev),
                    termohigrometer=meta.get("termohigrometer", ""))
        if item["status"] in ("warn", "crit"):
            attention += 1
        elif item["status"] in ("offline", "nodata"):
            offline += 1
        points.append(item)
    return {"points": points, "server_time": iso(now),
            "summary": {"total": len(points), "attention": attention, "offline": offline,
                        "normal": len(points) - attention - offline}}


@app.get("/api/series")
def api_series(device: str, range: str = "6h"):
    check_device(device)
    if range not in RANGES:
        raise HTTPException(400, "rentang tidak dikenal")
    rows, step_s, start, end = run(src.series, device, range)
    return {
        "range": range, "step_s": step_s, "from": iso(start), "to": iso(end),
        "points": [{"t": iso(t), "temp": rd(a), "rh": rd(b)} for t, a, b in rows],
    }


@app.get("/api/scheduled")
def api_scheduled(device: str, days: int = 7):
    check_device(device)
    days = max(1, min(days, 31))
    got = run(src.scheduled, device, days)
    now = datetime.now(WIB)
    first = min((d for d, _ in got), default=None)
    rows = []
    for i in range(days):
        d = (now - timedelta(days=i)).date()
        ds = d.isoformat()
        row = {"date": ds, "today": i == 0}
        for key, _label, hour in SLOTS:
            cell = got.get((ds, key))
            if cell:
                row[key] = {"state": "ok", "temp": rd(cell["temp"]), "rh": rd(cell["rh"]), "time": cell["time"]}
            elif first is None or ds < first:
                row[key] = {"state": "none"}
            else:
                due = datetime(d.year, d.month, d.day, hour, 0, tzinfo=WIB) + timedelta(minutes=GRACE_MIN)
                row[key] = {"state": "missing" if now >= due else "pending"}
        rows.append(row)
    return {"rows": rows}


@app.get("/api/report")
def api_report(device: str, month: str = ""):
    """Rekap bulanan rekaman terjadwal (08/12/16), bentuknya mengikuti lembar pencatatan manual."""
    check_device(device)
    now = datetime.now(WIB)
    month = month or now.strftime("%Y-%m")
    m = MONTH_RE.match(month)
    if not m:
        raise HTTPException(400, "bulan tidak valid (format TTTT-BB)")
    year, mon = int(m.group(1)), int(m.group(2))
    if year < 2020 or (year, mon) > (now.year, now.month):
        raise HTTPException(400, "bulan di luar rentang")
    ndays = calendar.monthrange(year, mon)[1]
    start = datetime(year, mon, 1, tzinfo=WIB)
    end = start + timedelta(days=ndays)

    cfg = load_points()
    meta = cfg["points"].get(device)
    res = meta["resolusi"] if meta else {"suhu": 1, "rh": 0}
    got = run(src.scheduled_month, device, start, end)

    days, expected, filled = [], 0, 0
    cols = {(q, k): [] for q in ("suhu", "rh") for k in SLOT_KEYS}
    for i in range(ndays):
        d = (start + timedelta(days=i)).date()
        row = {"day": i + 1, "date": d.isoformat()}
        for key, _label, hour in SLOTS:
            cell = got.get((d.isoformat(), key))
            due = datetime(d.year, d.month, d.day, hour, 0, tzinfo=WIB) + timedelta(minutes=GRACE_MIN)
            if cell:
                t, h = rnd(cell["temp"], res["suhu"]), rnd(cell["rh"], res["rh"])
                row[key] = {"state": "ok", "temp": t, "rh": h, "time": cell["time"]}
                cols[("suhu", key)].append(t)
                cols[("rh", key)].append(h)
                expected += 1
                filled += 1
            elif now >= due:
                row[key] = {"state": "missing"}
                expected += 1
            else:
                row[key] = {"state": "future"}
        days.append(row)

    def stat(vals, nd):
        if not vals:
            return {"n": 0, "min": None, "max": None, "mean": None}
        return {"n": len(vals), "min": min(vals), "max": max(vals), "mean": rnd(statistics.mean(vals), nd)}

    summary = {q: {k: stat(cols[(q, k)], res[q]) for k, _l, _h in SLOTS} for q in ("suhu", "rh")}
    return {
        "form": cfg["form"], "device_id": device, "registered": meta is not None,
        "ruang": meta["ruang"] if meta else "", "termohigrometer": meta["termohigrometer"] if meta else "",
        "resolusi": res, "month": month, "month_label": f"{MONTHS_ID[mon - 1]} {year}",
        "days": days, "summary": summary,
        "completeness": {"filled": filled, "expected": expected},
        "generated": iso(datetime.now(UTC)),
    }


@app.get("/report")
def report_page():
    return FileResponse(BASE / "static" / "report.html")


@app.get("/")
def index():
    return FileResponse(BASE / "static" / "index.html")


app.mount("/static", StaticFiles(directory=BASE / "static"), name="static")
