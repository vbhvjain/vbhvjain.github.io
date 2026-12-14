#!/usr/bin/env python3
"""Fetch Swedish day-ahead prices (SE1-SE4) and the generation mix,
and write small JSON files for the Nordic power dashboard.

Sources (both free, no API key):
  * Prices:     https://www.elprisetjustnu.se/elpris-api  (Nord Pool day-ahead)
  * Generation: https://api.energy-charts.info  (Fraunhofer ISE, ENTSO-E based, CC BY 4.0)

Runs daily in GitHub Actions. Only uses the Python standard library.
"""
import json
import os
import sys
import time
import urllib.error
import urllib.request
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo

TZ = ZoneInfo("Europe/Stockholm")
ZONES = ["SE1", "SE2", "SE3", "SE4"]
PRICE_DAYS = 90          # history kept for prices
GEN_DAYS = 60            # history kept for the generation mix
OUT_DIR = os.path.join(os.path.dirname(__file__), "..", "..", "nordic-power", "data")
UA = "nordic-power-dashboard (GitHub Actions; static portfolio site)"


def get_json(url, tries=3, wait=20):
    last = None
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"})
            with urllib.request.urlopen(req, timeout=60) as r:
                return json.loads(r.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            last = e
            if e.code == 404:
                return None  # e.g. tomorrow's prices not published yet
            if e.code == 429:
                time.sleep(int(e.headers.get("Retry-After", wait)))
                continue
        except Exception as e:  # network hiccup
            last = e
        time.sleep(wait if i < tries - 1 else 0)
    print(f"WARN: giving up on {url}: {last}", file=sys.stderr)
    return None


def load(path, default):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def save(path, obj):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, separators=(",", ":"), ensure_ascii=False)
    os.replace(tmp, path)


# ---------------------------------------------------------------- prices
def parse_price_day(rows):
    """Return (hourly_ore[24], hourly_eur[24], detail[[HH:MM, ore, eur_mwh], ...])."""
    buckets_ore, buckets_eur = defaultdict(list), defaultdict(list)
    detail = []
    for row in rows:
        t = datetime.fromisoformat(row["time_start"]).astimezone(TZ)
        ore = row["SEK_per_kWh"] * 100.0
        eur = row["EUR_per_kWh"] * 1000.0
        buckets_ore[t.hour].append(ore)
        buckets_eur[t.hour].append(eur)
        detail.append([t.strftime("%H:%M"), round(ore, 2), round(eur, 2)])
    hourly_ore = [round(sum(buckets_ore[h]) / len(buckets_ore[h]), 2) if buckets_ore[h] else None for h in range(24)]
    hourly_eur = [round(sum(buckets_eur[h]) / len(buckets_eur[h]), 2) if buckets_eur[h] else None for h in range(24)]
    return hourly_ore, hourly_eur, detail


def update_prices(today):
    path = os.path.join(OUT_DIR, "prices.json")
    data = load(path, {})
    days = data.get("days", {})
    detail = {}
    first = today - timedelta(days=PRICE_DAYS - 1)
    tomorrow = today + timedelta(days=1)
    d = first
    while d <= tomorrow:
        key = d.isoformat()
        # refetch the last two days and anything missing; history never changes
        need = key not in days or d >= today - timedelta(days=1) or len(days[key]) < len(ZONES)
        if need:
            entry = {}
            for z in ZONES:
                url = f"https://www.elprisetjustnu.se/api/v1/prices/{d.year}/{d.month:02d}-{d.day:02d}_{z}.json"
                rows = get_json(url, tries=2, wait=5)
                if rows:
                    o, e, det = parse_price_day(rows)
                    entry[z] = {"ore": o, "eur": e}
                    if d >= today:
                        detail.setdefault(key, {})[z] = det
                time.sleep(0.3)
            if len(entry) == len(ZONES):
                days[key] = entry
            elif key in days and d < today:
                pass  # keep what we had
        d += timedelta(days=1)
    # keep the full-resolution curve for today/tomorrow from the previous run if this run failed
    for key, val in data.get("detail", {}).items():
        if key >= today.isoformat() and key not in detail:
            detail[key] = val
    days = {k: v for k, v in sorted(days.items()) if k >= first.isoformat()}
    out = {
        "updated": datetime.now(timezone.utc).isoformat(timespec="minutes"),
        "zones": ZONES,
        "units": {"ore": "öre/kWh (excl. VAT, fees)", "eur": "EUR/MWh"},
        "source": "elprisetjustnu.se (Nord Pool day-ahead)",
        "days": days,
        "detail": detail,
    }
    save(path, out)
    print(f"prices: {len(days)} days, detail for {sorted(detail)}")
    return out


# ---------------------------------------------------------------- generation
SKIP_WORDS = ("load", "share", "residual", "cross border", "import", "export", "consumption", "renewable", "total")


def category(name):
    n = name.lower()
    if any(w in n for w in SKIP_WORDS):
        return None
    if "hydro" in n:
        return "Hydro"
    if "nuclear" in n:
        return "Nuclear"
    if "wind" in n:
        return "Wind"
    if "solar" in n:
        return "Solar"
    return "Other"


def parse_generation(js):
    """Return {date: {category: [values...]}} from either v1 or v2 energy-charts JSON."""
    per_day = defaultdict(lambda: defaultdict(list))
    if not js:
        return per_day
    if "production_types" in js:  # v1 columnar
        ts = js.get("unix_seconds", [])
        for pt in js["production_types"]:
            cat = category(pt.get("name", ""))
            if not cat:
                continue
            for t, v in zip(ts, pt.get("data", [])):
                if v is None:
                    continue
                day = datetime.fromtimestamp(t, TZ).date().isoformat()
                per_day[day][(cat, t)].append(max(v, 0.0))
    elif "series" in js and "data" in js:  # v2 envelope
        cats = {s["id"]: category(s.get("name", s["id"])) for s in js["series"]}
        for row in js["data"]:
            t = datetime.fromisoformat(row["timestamp"]).astimezone(TZ)
            for sid, v in row.get("values", {}).items():
                cat = cats.get(sid)
                if not cat or v is None:
                    continue
                per_day[t.date().isoformat()][(cat, t.timestamp())].append(max(v, 0.0))
    # sum sub-types per timestamp, then average per day -> GWh/day
    result = {}
    for day, d in per_day.items():
        stamps = defaultdict(lambda: defaultdict(float))
        for (cat, t), vals in d.items():
            stamps[cat][t] += sum(vals)
        n = max(len(v) for v in stamps.values()) if stamps else 0
        if n == 0:
            continue
        result[day] = {cat: round(sum(v.values()) / len(v) * 24 / 1000, 2) for cat, v in stamps.items()}
        result[day]["_points"] = n
    return result


def update_generation(today):
    path = os.path.join(OUT_DIR, "generation.json")
    data = load(path, {})
    days = data.get("days", {})
    start = today - timedelta(days=GEN_DAYS)
    url = (f"https://api.energy-charts.info/public_power?country=se"
           f"&start={start.isoformat()}&end={today.isoformat()}")
    js = get_json(url, tries=3, wait=35)
    parsed = parse_generation(js)
    for day, vals in parsed.items():
        if day >= today.isoformat():
            continue  # today is incomplete
        pts = vals.pop("_points")
        if pts >= 20:  # skip days with too little data
            days[day] = vals
    days = {k: v for k, v in sorted(days.items()) if k >= start.isoformat()}
    out = {
        "updated": datetime.now(timezone.utc).isoformat(timespec="minutes") if parsed else data.get("updated"),
        "unit": "GWh per day (net public generation, Sweden)",
        "source": "Energy-Charts / Fraunhofer ISE (ENTSO-E data), CC BY 4.0",
        "days": days,
    }
    save(path, out)
    print(f"generation: {len(days)} days")
    return out


# ---------------------------------------------------------------- neighbours
# Only zones whose data energy-charts publishes under CC BY are kept (Finland/Norway are
# "private and internal use only" there, so they are skipped on a public site).
NEIGHBOURS = {"DE-LU": "Germany", "DK2": "Denmark East", "DK1": "Denmark West", "PL": "Poland"}


def parse_price_series(js):
    """energy-charts /price (v1 columnar or v2 envelope) -> (license, {date: [24 hourly EUR/MWh]})."""
    if not js:
        return None, {}
    lic = js.get("license_info") or js.get("license")
    if isinstance(lic, dict):
        lic = lic.get("name") or lic.get("text") or json.dumps(lic)
    pts = []
    if "unix_seconds" in js and "price" in js:
        pts = [(datetime.fromtimestamp(t, TZ), v) for t, v in zip(js["unix_seconds"], js["price"])]
    elif "data" in js:
        for row in js["data"]:
            vals = [v for v in row.get("values", {}).values() if v is not None]
            pts.append((datetime.fromisoformat(row["timestamp"]).astimezone(TZ), vals[0] if vals else None))
    buckets = defaultdict(lambda: defaultdict(list))
    for t, v in pts:
        if v is not None:
            buckets[t.date().isoformat()][t.hour].append(v)
    days = {}
    for d, hrs in buckets.items():
        days[d] = [round(sum(hrs[h]) / len(hrs[h]), 2) if hrs.get(h) else None for h in range(24)]
    return lic, days


def update_neighbours(today):
    path = os.path.join(OUT_DIR, "neighbours.json")
    data = load(path, {})
    zones = {k: v for k, v in data.get("zones", {}).items() if k in NEIGHBOURS}
    start = today - timedelta(days=PRICE_DAYS - 1)
    end = today + timedelta(days=1)
    for i, (bzn, name) in enumerate(NEIGHBOURS.items()):
        if i:
            time.sleep(35)  # energy-charts allows ~2 price requests per minute
        url = f"https://api.energy-charts.info/price?bzn={bzn}&start={start.isoformat()}&end={end.isoformat()}"
        lic, days = parse_price_series(get_json(url, tries=3, wait=40))
        old = zones.get(bzn, {})
        merged = dict(old.get("days", {}))
        merged.update({k: v for k, v in days.items() if sum(x is not None for x in v) >= 20})
        merged = {k: v for k, v in sorted(merged.items()) if start.isoformat() <= k <= end.isoformat()}
        lic = lic or old.get("license") or ""
        if "CC BY" not in lic:
            zones.pop(bzn, None)
            print(f"neighbour {bzn}: skipped, license not open: {lic[:60]!r}")
            continue
        zones[bzn] = {"name": name, "license": lic, "days": merged}
        print(f"neighbour {bzn}: {len(merged)} days, license={lic!r}")
    out = {
        "updated": datetime.now(timezone.utc).isoformat(timespec="minutes"),
        "unit": "EUR/MWh",
        "source": "Energy-Charts / Fraunhofer ISE (day-ahead, per-zone license as given)",
        "zones": zones,
    }
    save(path, out)


if __name__ == "__main__":
    today = datetime.now(TZ).date()
    if len(sys.argv) > 1:
        today = date.fromisoformat(sys.argv[1])
    update_prices(today)
    update_generation(today)
    try:
        update_neighbours(today)
    except Exception as e:  # neighbours are a nice-to-have; never fail the run
        print(f"WARN: neighbours failed: {e}", file=sys.stderr)
