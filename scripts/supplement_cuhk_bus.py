"""Cross-check CUHK shuttle bus stops and routes with official data.

Usage: python3 scripts/supplement_cuhk_bus.py [cuhk-bus.json]

The OpenStreetMap snapshot in public/data/cuhk-bus.json records campus shuttle
routes through route_ref tags, but the tagging is sparse: only a few shuttle
stops carry routes, and several official shuttle stops carry none at all. This
script cross-checks the snapshot against the CUHK Transport Unit campus shuttle
network as compiled by AnsonCheng03/CUBus (https://github.com/AnsonCheng03/CUBus,
src/initDatas Route.json, gps.json and translation.json; the app there reads the
university's own shuttle feed). Every official shuttle station within 30 m of a
snapshot stop confirms it, the official route set (with direction variants such
as "H#" folded into "H") is merged into the stop's routes, and the official
station code is recorded on the stop for audit. Stop names and coordinates are
not modified: they stay from OpenStreetMap under the ODbL attribution.
"""
import json
import math
import sys
import time
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

RAW = "https://raw.githubusercontent.com/AnsonCheng03/CUBus/main/src/initDatas"
USER_AGENT = (
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/124.0 Safari/537.36"
)
OFFICIAL_SOURCE = "CUHK Transport Unit campus shuttle network via AnsonCheng03/CUBus (https://github.com/AnsonCheng03/CUBus)"
MATCH_RADIUS_M = 30.0
RETRIES = 3


def fetch(url):
    last_error = None
    for attempt in range(RETRIES):
        try:
            request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(request, timeout=120) as response:
                return response.read()
        except Exception as error:
            last_error = error
            time.sleep(2 * (attempt + 1))
    raise RuntimeError(f"failed to fetch {url}: {last_error}")


def official_stations():
    routes_data = json.loads(fetch(f"{RAW}/Route.json"))
    gps = json.loads(fetch(f"{RAW}/gps.json"))
    translation = json.loads(fetch(f"{RAW}/translation.json"))
    english = translation.get("en", {})
    chinese = translation.get("zh", {})
    station_routes = {}
    for route, info in routes_data.items():
        for code in set(info["stations"]["name"]):
            station_routes.setdefault(code, set()).add(route.rstrip("#").strip())
    stations = {}
    for code, coords in gps.items():
        if code not in station_routes:
            continue
        stations[code] = {
            "name": english.get(code, code),
            "localName": chinese.get(code, ""),
            "lat": float(coords["Lat"]),
            "lon": float(coords["Lng"]),
            "routes": sorted(station_routes[code]),
        }
    return stations


def distance_m(lat1, lon1, lat2, lon2):
    metres_per_degree_lat = 111320.0
    metres_per_degree_lon = metres_per_degree_lat * math.cos(math.radians(lat1))
    return math.hypot((lon2 - lon1) * metres_per_degree_lon, (lat2 - lat1) * metres_per_degree_lat)


def main():
    path = Path(sys.argv[1] if len(sys.argv) > 1 else "public/data/cuhk-bus.json")
    snapshot = json.loads(path.read_text())
    stops = snapshot["stops"]
    stations = official_stations()
    print(f"{len(stops)} snapshot stops, {len(stations)} official shuttle stations")

    matched = 0
    added_routes = 0
    for code, station in sorted(stations.items()):
        candidates = [(distance_m(station["lat"], station["lon"], stop["lat"], stop["lon"]), stop) for stop in stops]
        best_distance, best = min(candidates, key=lambda pair: pair[0])
        if best_distance > MATCH_RADIUS_M:
            print(f"  {code}: no snapshot stop within {MATCH_RADIUS_M:.0f} m (nearest {best_distance:.0f} m: {best['id']})")
            continue
        existing = set(best.get("routes") or [])
        merged = list(best.get("routes") or [])
        for route in station["routes"]:
            if route not in existing:
                merged.append(route)
                added_routes += 1
        merged.sort(key=lambda route: (len(route), route))
        best["routes"] = merged
        best["official"] = code
        matched += 1
        print(f"  {code} -> {best['id']} ({best_distance:.0f} m) routes={merged}")

    print(f"confirmed {matched}/{len(stations)} official stations, added {added_routes} route refs")
    if matched:
        snapshot["officialSource"] = OFFICIAL_SOURCE
        snapshot["officialCheckedAt"] = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        path.write_text(json.dumps(snapshot, ensure_ascii=False, separators=(",", ":")))


if __name__ == "__main__":
    main()
