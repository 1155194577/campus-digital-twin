"""Simplify the 18 Hong Kong district council boundaries for the VI heat map.

Usage:
  python3 scripts/simplify_hk_districts.py [raw.geojson] [output.geojson]

Fetches the official 2021 Census district council district polygons from the
CSDI portal (censtatd FeatureServer, WGS84), simplifies each ring with
Douglas-Peucker and writes public/data/hk-districts-simplified.geojson.

Simplification parameters (chosen so all 18 districts survive, including the
small dense Yau Tsim Mong / Sham Shui Po / Kowloon City cluster):
  TOL      = 0.0004 deg   (~44 m; keeps urban boundaries recognizable)
  MIN_AREA = 0.00002 deg^2 (~0.25 km2; drops only tiny islet slivers)

Coordinates are rounded to 4 decimal places (~11 m). Pass an already-downloaded
raw GeoJSON as the first argument to regenerate offline.
"""
import json
import math
import sys
import urllib.request
from pathlib import Path

CSDI_URL = (
    "https://portal.csdi.gov.hk/server/rest/services/common/"
    "censtatd_rcd_1635933617052_68946/FeatureServer/0/query"
    "?where=1%3D1&outFields=*&outSR=4326&f=geojson"
)
TOL = 0.0004
MIN_AREA = 0.00002
DEFAULT_OUTPUT = Path("public/data/hk-districts-simplified.geojson")


def fetch_raw() -> dict:
    request = urllib.request.Request(
        CSDI_URL,
        headers={
            "User-Agent": "campus-digital-twin/1.0 (open-data snapshot script)",
            "Accept": "application/json",
        },
    )
    with urllib.request.urlopen(request, timeout=120) as response:
        return json.load(response)


def ring_area(ring) -> float:
    total = 0.0
    for index in range(len(ring) - 1):
        x1, y1 = ring[index]
        x2, y2 = ring[index + 1]
        total += x1 * y2 - x2 * y1
    return abs(total) / 2.0


def perp_distance(point, start, end) -> float:
    dx, dy = end[0] - start[0], end[1] - start[1]
    length = math.hypot(dx, dy)
    if length == 0.0:
        return math.hypot(point[0] - start[0], point[1] - start[1])
    return abs(dx * (start[1] - point[1]) - (start[0] - point[0]) * dy) / length


def simplify_ring(ring, tol):
    if len(ring) < 3:
        return ring
    stack = [(0, len(ring) - 1)]
    keep = [False] * len(ring)
    keep[0] = keep[-1] = True
    while stack:
        first, last = stack.pop()
        worst, index = -1.0, -1
        for i in range(first + 1, last):
            distance = perp_distance(ring[i], ring[first], ring[last])
            if distance > worst:
                worst, index = distance, i
        if worst > tol and index > 0:
            keep[index] = True
            stack.append((first, index))
            stack.append((index, last))
    return [ring[i] for i in range(len(ring)) if keep[i]]


def simplify_geometry(geometry):
    if geometry["type"] == "Polygon":
        polygons = [geometry["coordinates"]]
    else:
        polygons = geometry["coordinates"]
    simplified = []
    for polygon in polygons:
        outer = simplify_ring(polygon[0], TOL)
        if len(outer) < 4 or ring_area(outer) < MIN_AREA:
            continue
        holes = []
        for hole in polygon[1:]:
            hole = simplify_ring(hole, TOL)
            if len(hole) >= 4 and ring_area(hole) >= MIN_AREA:
                holes.append(hole)
        simplified.append([outer] + holes)
    if not simplified:
        return None
    return {"type": "MultiPolygon", "coordinates": simplified}


def round_geometry(geometry):
    for polygon in geometry["coordinates"]:
        for ring in polygon:
            for index, (lon, lat) in enumerate(ring):
                ring[index] = [round(lon, 4), round(lat, 4)]
    return geometry


def main() -> None:
    raw_path = sys.argv[1] if len(sys.argv) > 1 else None
    output = Path(sys.argv[2]) if len(sys.argv) > 2 else DEFAULT_OUTPUT
    raw = json.loads(Path(raw_path).read_text()) if raw_path else fetch_raw()
    features = []
    for feature in raw["features"]:
        props = feature["properties"]
        simplified = simplify_geometry(feature["geometry"])
        if simplified is None:
            continue
        features.append(
            {
                "type": "Feature",
                "properties": {
                    "dc": int(props["dc"]),
                    "en": props["dc_eng"],
                    "zh": props["dc_chi"],
                },
                "geometry": round_geometry(simplified),
            }
        )
    features.sort(key=lambda f: f["properties"]["dc"])
    if len(features) != 18:
        raise SystemExit(f"expected 18 districts, got {len(features)}")
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(
        json.dumps({"type": "FeatureCollection", "features": features}, ensure_ascii=False, separators=(",", ":"))
    )
    points = sum(len(ring) for f in features for poly in f["geometry"]["coordinates"] for ring in poly)
    print(f"wrote {output} with {len(features)} districts, {points} points, {output.stat().st_size} bytes")


if __name__ == "__main__":
    main()
