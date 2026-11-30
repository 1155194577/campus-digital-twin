"""Cross-check CUHK shuttle bus stops and routes with official data.

Usage: python3 scripts/supplement_cuhk_bus.py <OSM-only cuhk-bus.json>

The OpenStreetMap snapshot in public/data/cuhk-bus.json records campus shuttle
routes through route_ref tags, but the tagging is sparse: only a few shuttle
stops carry routes, and several official shuttle stops carry none at all. This
script cross-checks the snapshot against the CUHK Transport Unit campus shuttle
network as compiled by AnsonCheng03/CUBus (https://github.com/AnsonCheng03/CUBus,
src/initDatas Route.json, gps.json and translation.json; the app there reads the
university's own shuttle feed). Direction variants such as "H#" are folded
into "H", but route occurrences retain their platform direction for matching
within 30 m. Routes without a verifiable platform are shown at station level.
Stop names and coordinates stay from OpenStreetMap under the ODbL attribution.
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
DIRECTION_SUFFIXES = {
    "UPPERST": (" (upward)", "（上行）"),
    "DOWNST": (" (downward)", "（下行）"),
}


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
        route_ref = route.rstrip("#").strip()
        platforms = info["stations"]
        for code, direction in zip(platforms["name"], platforms["attr"], strict=True):
            station_routes.setdefault(code, {}).setdefault(direction, set()).add(route_ref)
    stations = {}
    for code, coords in gps.items():
        if code not in station_routes:
            continue
        stations[code] = {
            "name": english.get(code, code),
            "localName": chinese.get(code, ""),
            "lat": float(coords["Lat"]),
            "lon": float(coords["Lng"]),
            "routes": station_routes[code],
        }
    return stations


def distance_m(lat1, lon1, lat2, lon2):
    metres_per_degree_lat = 111320.0
    metres_per_degree_lon = metres_per_degree_lat * math.cos(math.radians(lat1))
    return math.hypot((lon2 - lon1) * metres_per_degree_lon, (lat2 - lat1) * metres_per_degree_lat)


def stop_direction(stop):
    name = stop["name"].strip().lower()
    local_name = stop.get("localName", "").strip()
    for direction, (english_suffix, chinese_suffix) in DIRECTION_SUFFIXES.items():
        if name.endswith(english_suffix) or local_name.endswith(chinese_suffix):
            return direction
    return None


def main():
    if len(sys.argv) != 2:
        raise SystemExit("usage: supplement_cuhk_bus.py <OSM-only cuhk-bus.json>")
    path = Path(sys.argv[1])
    snapshot = json.loads(path.read_text())
    if "officialSource" in snapshot:
        raise SystemExit("Start from an OSM-only CUHK snapshot from scrape_bus_stops.py to avoid retaining stale shuttle routes.")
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
        for direction, routes in sorted(station["routes"].items()):
            platform = min(
                (pair for pair in candidates if pair[0] <= MATCH_RADIUS_M
                 and direction in DIRECTION_SUFFIXES and stop_direction(pair[1]) == direction),
                key=lambda pair: pair[0],
                default=None,
            )
            distance, stop = platform or (best_distance, best)
            field = "routes" if platform or (direction == "NULL" and stop_direction(stop) is None) else "stationRoutes"
            existing = set(stop.get(field, []))
            added_routes += len(routes - existing)
            stop[field] = sorted(existing | routes, key=lambda route: (len(route), route))
            stop["official"] = code
            print(f"  {code} {direction} -> {stop['id']} ({distance:.0f} m) {field}={stop[field]}")
        matched += 1

    print(f"confirmed {matched}/{len(stations)} official stations, added {added_routes} route refs")
    if matched:
        snapshot["officialSource"] = OFFICIAL_SOURCE
        snapshot["officialCheckedAt"] = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        path.write_text(json.dumps(snapshot, ensure_ascii=False, separators=(",", ":")))


if __name__ == "__main__":
    main()
