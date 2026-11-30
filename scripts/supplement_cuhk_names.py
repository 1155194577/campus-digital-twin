"""Fill unnamed CUHK building names from Lands Department open data.

Usage: python3 scripts/supplement_cuhk_names.py [cuhk.json]

The OpenStreetMap snapshot in public/data/cuhk.json contains buildings without
a mapped name; the app falls back to a generic "Mapped building" label for
them. This script queries the Lands Department "Building" dataset on the CSDI
Portal (dataset landsd_rcd_1637211194312_35158, served as a WFS feature type
csdi:Building) for the campus bounds and copies the official BuildingNameEN /
BuildingNameTC values into buildings that are still unnamed. The OSM footprint's
area centroid is matched against named CSDI building polygons, falling back to
the stored point if the centroid is unavailable or has no match. A candidate's
outer ring must have at least half the OSM outer ring's area; the eligible
polygon with the smallest net area wins. Unmatched buildings are kept as they are.

The dataset is published in EPSG:2326 but the WFS endpoint accepts a WGS 84
bounding box in latitude, longitude order and returns EPSG:4326 GeoJSON, so no
coordinate conversion is needed. Names are (c) Government of the Hong Kong
SAR; see DATA-LICENSE.md.
"""
import json
import math
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

WFS = "https://portal.csdi.gov.hk/server/services/common/landsd_rcd_1637211194312_35158/MapServer/WFSServer"
USER_AGENT = (
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/124.0 Safari/537.36"
)
BBOX_PAD_DEG = 0.002
METRES_PER_DEGREE = 111320
MIN_AREA_RATIO = 0.5
RETRIES = 3


def fetch(url):
    last_error = None
    for attempt in range(RETRIES):
        try:
            request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(request, timeout=300) as response:
                return response.read()
        except Exception as error:
            last_error = error
            time.sleep(2 * (attempt + 1))
    raise RuntimeError(f"failed to fetch {url}: {last_error}")


def ring_area_centroid(ring):
    area = cx = cy = 0.0
    for i in range(len(ring)):
        x1, y1 = ring[i]
        x2, y2 = ring[(i + 1) % len(ring)]
        cross = x1 * y2 - x2 * y1
        area += cross
        cx += (x1 + x2) * cross
        cy += (y1 + y2) * cross
    area *= 0.5
    if abs(area) < 1e-12:
        return 0.0, 0.0, 0.0
    return abs(area), cx / (6 * area), cy / (6 * area)


def point_in_ring(lon, lat, ring):
    inside = False
    for i in range(len(ring)):
        x1, y1 = ring[i]
        x2, y2 = ring[(i + 1) % len(ring)]
        if (y1 > lat) != (y2 > lat):
            crossing = (x2 - x1) * (lat - y1) / (y2 - y1) + x1
            if lon < crossing:
                inside = not inside
    return inside


def point_in_polygon(lon, lat, rings):
    return point_in_ring(lon, lat, rings[0]) and not any(point_in_ring(lon, lat, ring) for ring in rings[1:])


def named_candidates(features):
    candidates = []
    for feature in features:
        properties = feature.get("properties") or {}
        name = (properties.get("BuildingNameEN") or "").strip()
        geometry = feature.get("geometry")
        if not name or not geometry:
            continue
        polygons = geometry["coordinates"] if geometry["type"] == "MultiPolygon" else [geometry["coordinates"]]
        for rings in polygons:
            if not rings:
                continue
            outer_area, *_ = ring_area_centroid(rings[0])
            net_area = outer_area - sum(ring_area_centroid(hole)[0] for hole in rings[1:])
            if net_area > 0:
                candidates.append({
                    "outer_area": outer_area,
                    "net_area": net_area,
                    "name": name,
                    "localName": (properties.get("BuildingNameTC") or "").strip(),
                    "rings": rings,
                })
    return candidates


def csdi_bounding_box(buildings):
    lats = [building["lat"] for building in buildings]
    lons = [building["lon"] for building in buildings]
    return (min(lats) - BBOX_PAD_DEG, min(lons) - BBOX_PAD_DEG,
            max(lats) + BBOX_PAD_DEG, max(lons) + BBOX_PAD_DEG)


def match_name(lon, lat, candidates, min_area):
    hits = (candidate for candidate in candidates
            if candidate["outer_area"] >= min_area and point_in_polygon(lon, lat, candidate["rings"]))
    return min(hits, key=lambda candidate: candidate["net_area"], default=None)


def match_building_name(building, center, candidates):
    footprint_area, x, z = ring_area_centroid(building.get("points") or [])
    area = footprint_area or building.get("area") or 0
    if area <= 0:
        return None
    lat, lon = center
    lon_factor = METRES_PER_DEGREE * math.cos(math.radians(lat))
    min_area = MIN_AREA_RATIO * area / (lon_factor * METRES_PER_DEGREE)
    if footprint_area:
        match = match_name(lon + x / lon_factor, lat - z / METRES_PER_DEGREE, candidates, min_area)
        if match:
            return match
    return match_name(building["lon"], building["lat"], candidates, min_area)


def main():
    path = Path(sys.argv[1] if len(sys.argv) > 1 else "public/data/cuhk.json")
    snapshot = json.loads(path.read_text())
    buildings = [feature for feature in snapshot["features"] if feature.get("kind") == "building"]
    unnamed = [building for building in buildings
               if not any((building.get(key) or "").strip() for key in ("name", "localName"))]
    print(f"{len(buildings)} buildings, {len(unnamed)} unnamed")

    min_lat, min_lon, max_lat, max_lon = csdi_bounding_box(buildings)
    query = urllib.parse.urlencode({
        "service": "wfs",
        "version": "2.0.0",
        "request": "GetFeature",
        "typeNames": "csdi:Building",
        "bbox": f"{min_lat},{min_lon},{max_lat},{max_lon}",
        "srsName": "urn:ogc:def:crs:EPSG::4326",
        "outputFormat": "GEOJSON",
    })
    print("querying Lands Department CSDI WFS ...")
    dataset = json.loads(fetch(f"{WFS}?{query}"))
    print(f"received {len(dataset.get('features', []))} CSDI buildings")
    candidates = named_candidates(dataset.get("features", []))
    print(f"{len(candidates)} carry a name")

    updated = 0
    for building in unnamed:
        match = match_building_name(building, snapshot["center"], candidates)
        if not match:
            continue
        building["name"] = match["name"]
        building["nameSource"] = "landsd"
        if match["localName"] and match["localName"] != match["name"]:
            building["localName"] = match["localName"]
        updated += 1
        print(f"  {building['id']} -> {match['name']}")

    remaining = len(unnamed) - updated
    print(f"renamed {updated} buildings; {remaining} had no named CSDI match")
    if updated:
        path.write_text(json.dumps(snapshot, ensure_ascii=False, separators=(",", ":")))


if __name__ == "__main__":
    main()
