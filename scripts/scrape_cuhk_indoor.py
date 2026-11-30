"""Scrape CUHK indoor floor plans from the Mapxus-powered CUHK Library viewer.

Usage: python3 scripts/scrape_cuhk_indoor.py [output.json]

The CUHK Library publishes interactive indoor floor plans at
https://www.lib.cuhk.edu.hk/en/floorplan/ rendered with the Mapxus web SDK.
This script:
  1. crawls the published floor-plan pages and extracts the Mapxus app
     credentials and building/floor identifiers embedded in them;
  2. authenticates against the Mapxus API exactly as the viewer does and
     discovers every CUHK indoor venue within the campus area;
  3. downloads the indoor vector tiles covering each building at zoom 18,
     decodes them to GeoJSON and keeps only that building's features;
  4. writes a single attributed snapshot file.

The result is a static snapshot, not live data. Indoor geometry and labels
are (c) Mapxus / The Chinese University of Hong Kong; redistribution must
follow their terms. See DATA-LICENSE.md.
"""
import gzip
import json
import math
import re
import sys
import time
import urllib.error
from datetime import datetime, timezone
import urllib.parse
import urllib.request
from pathlib import Path

FLOORPLAN_INDEX = "https://www.lib.cuhk.edu.hk/en/floorplan/"
MAP_API = "https://map-api.mapxus.com"
INDOOR_TILE = MAP_API + "/bms/api/v3/tiles/indoor/{z}/{x}/{y}"
SDK_VERSION = "7.4.0"
TILE_ZOOM = 18
CAMPUS_CENTER = (114.207, 22.419)
CAMPUS_DISTANCE_M = 4000
REQUEST_PAUSE_S = 0.3

USER_AGENT = (
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/124.0 Safari/537.36"
)


class HttpError(RuntimeError):
    pass


def http(url, headers=None, data=None, method=None):
    request = urllib.request.Request(
        url,
        data=data,
        method=method,
        headers={"User-Agent": USER_AGENT, **(headers or {})},
    )
    try:
        with urllib.request.urlopen(request, timeout=45) as response:
            return response.read()
    except urllib.error.HTTPError as exc:
        raise HttpError(f"{exc.code} {url}: {exc.read()[:200]!r}") from exc


def http_json(url, headers=None, data=None, method=None):
    body = http(url, headers, data, method)
    if body[:2] == b"\x1f\x8b":
        body = gzip.decompress(body)
    return json.loads(body)


# ---------------------------------------------------------------------------
# 1. Credentials and building ids published on the CUHK Library pages
# ---------------------------------------------------------------------------

AUTH_PATTERN = re.compile(
    r"MapxusAuth\.registerWithApiKey\(\s*\"([^\"]+)\"\s*,\s*\"([^\"]+)\"\s*\)"
)
BUILDING_PATTERN = re.compile(r"buildingId:\s*'([0-9a-f]{32})'")
FLOOR_PATTERN = re.compile(r"floorId:\s*'([0-9a-f]{32})'")
PAGE_LINK_PATTERN = re.compile(r"href=\"(?:https://www\.lib\.cuhk\.edu\.hk)?(/en/floorplan/[a-z]+/)\"")


def scrape_viewer_pages():
    """Return ({buildingId: {"page": url, "floors": [floorId]}}, credentials)."""
    base = "https://www.lib.cuhk.edu.hk"
    pages = [FLOORPLAN_INDEX]
    index = http(FLOORPLAN_INDEX).decode("utf-8", "replace")
    pages += sorted({base + link for link in PAGE_LINK_PATTERN.findall(index)})
    buildings = {}
    credentials = None
    for page in pages:
        html = http(page).decode("utf-8", "replace")
        if credentials is None:
            match = AUTH_PATTERN.search(html)
            if match:
                credentials = {"appId": match.group(1), "secret": match.group(2)}
        building_match = BUILDING_PATTERN.search(html)
        floor_matches = FLOOR_PATTERN.findall(html)
        if building_match:
            entry = buildings.setdefault(building_match.group(1), {"pages": [], "floors": []})
            if page not in entry["pages"]:
                entry["pages"].append(page)
            for floor_id in floor_matches:
                if floor_id not in entry["floors"]:
                    entry["floors"].append(floor_id)
        time.sleep(REQUEST_PAUSE_S)
    if credentials is None:
        raise HttpError("Mapxus credentials not found on the CUHK Library pages")
    return buildings, credentials


# ---------------------------------------------------------------------------
# 2. Mapxus authentication and venue discovery
# ---------------------------------------------------------------------------

def authenticate(credentials):
    body = json.dumps(
        {
            "appId": credentials["appId"],
            "secret": credentials["secret"],
            "origin": "www.lib.cuhk.edu.hk",
            "keyPlatform": "WEB",
        }
    ).encode()
    data = http_json(
        MAP_API + "/sc/api/v1/apikeys/auth",
        headers={"Content-Type": "application/json", "Accept": "application/json"},
        data=body,
        method="POST",
    )
    return data["result"]["idToken"]


class Mapxus:
    def __init__(self, token):
        self.token = token
        self.headers = {
            "token": token,
            "identifier": "00000000-0000-4000-8000-000000000000",
            "sdkVersion": SDK_VERSION,
            "Accept": "application/json",
        }

    def get(self, path):
        return http_json(MAP_API + path, headers=self.headers)

    def tiles(self, z, x, y):
        url = INDOOR_TILE.format(z=z, x=x, y=y)
        body = http(url, headers=self.headers)
        if body[:2] == b"\x1f\x8b":
            body = gzip.decompress(body)
        return body


def discover_venues(api):
    """All indoor venues around the campus, by keyword and distance search."""
    queries = [
        "/bms/api/v3/venues?" + urllib.parse.urlencode(
            {"keywords": "CUHK", "offset": 100, "page": 1}
        ),
        "/bms/api/v3/venues?" + urllib.parse.urlencode(
            {"keywords": "香港中文大學", "offset": 100, "page": 1}
        ),
        "/bms/api/v3/venues?" + urllib.parse.urlencode(
            {
                "keywords": "",
                "center": f"{CAMPUS_CENTER[0]},{CAMPUS_CENTER[1]}",
                "distance": CAMPUS_DISTANCE_M,
                "offset": 100,
                "page": 1,
            }
        ),
    ]
    venues = {}
    for query in queries:
        try:
            result = api.get(query)
        except HttpError as exc:
            print(f"  venue search failed ({exc})", file=sys.stderr)
            continue
        for venue in result.get("result", {}).get("venues", []):
            venues[venue["id"]] = venue
        time.sleep(REQUEST_PAUSE_S)
    return venues


# ---------------------------------------------------------------------------
# 3. Vector tile decoding (MVT, proto3 with packed varints)
# ---------------------------------------------------------------------------

def _varint(buf, i):
    shift = val = 0
    while True:
        byte = buf[i]
        i += 1
        val |= (byte & 0x7F) << shift
        if not byte & 0x80:
            return val, i
        shift += 7


def _varints(buf):
    out = []
    i = 0
    while i < len(buf):
        val, i = _varint(buf, i)
        out.append(val)
    return out


def _zigzag(value):
    return (value >> 1) ^ -(value & 1)


def _fields(buf):
    i = 0
    while i < len(buf):
        key, i = _varint(buf, i)
        tag, wire = key >> 3, key & 7
        if wire == 0:
            value, i = _varint(buf, i)
            yield tag, value
        elif wire == 2:
            length, i = _varint(buf, i)
            yield tag, buf[i:i + length]
            i += length
        elif wire == 1:
            yield tag, buf[i:i + 8]
            i += 8
        elif wire == 5:
            yield tag, buf[i:i + 4]
            i += 4
        else:
            raise ValueError(f"unsupported wire type {wire}")


def _field_value(chunk):
    for tag, value in _fields(chunk):
        if tag == 1:
            return value.decode("utf-8", "replace")
        if tag == 2:
            import struct
            return struct.unpack("<f", value)[0]
        if tag == 3:
            import struct
            return struct.unpack("<d", value)[0]
        if tag == 4:
            return value - (1 << 64) if value >= (1 << 63) else value
        if tag == 5:
            return value
        if tag == 6:
            return _zigzag(value)
        if tag == 7:
            return bool(value)
    return None


def decode_tile(tile):
    """Return {layer: {"extent": int, "features": [{"type", "tags", "commands"}]}}."""
    layers = {}
    for tag, payload in _fields(tile):
        if tag != 3:
            continue
        name = None
        keys = []
        values = []
        features = []
        extent = 4096
        for t, v in _fields(payload):
            if t == 1:
                name = v.decode("utf-8", "replace")
            elif t == 2:
                features.append(v)
            elif t == 3:
                keys.append(v.decode("utf-8", "replace"))
            elif t == 4:
                values.append(_field_value(v))
            elif t == 5:
                extent = v
        decoded = []
        for chunk in features:
            feature_id = None
            pairs = []
            geometry_type = None
            geometry = []
            for t, v in _fields(chunk):
                if t == 1:
                    feature_id = v
                elif t == 2:
                    pairs += _varints(v) if isinstance(v, (bytes, bytearray)) else [v]
                elif t == 3:
                    geometry_type = v
                elif t == 4:
                    geometry.append(v)
            tags = {}
            for i in range(0, len(pairs) - 1, 2):
                tags[keys[pairs[i]]] = values[pairs[i + 1]]
            commands = []
            for part in geometry:
                commands += _varints(part) if isinstance(part, (bytes, bytearray)) else [part]
            decoded.append(
                {"id": feature_id, "type": geometry_type, "tags": tags, "commands": commands}
            )
        layers[name] = {"extent": extent, "features": decoded}
    return layers


LAYER_KIND = {
    "mapxus_level": "floor",
    "mapxus_unit": "unit",
    "mapxus_place": "place",
    "mapxus_gate": "gate",
    "mapxus_building": "building",
    "mapxus_venue": "venue",
}


def _tile_ring_area(ring):
    area = 0
    for i in range(len(ring) - 1):
        x0, y0 = ring[i]
        x1, y1 = ring[i + 1]
        area += x0 * y1 - x1 * y0
    return area


def tile_feature_geometry(commands, geometry_type, extent, tx, ty, zoom):
    x = y = 0
    rings = []
    ring = []
    i = 0
    while i < len(commands):
        command = commands[i]
        op = command & 7
        count = command >> 3
        i += 1
        if op == 7:
            if ring:
                if ring[-1] != ring[0]:
                    ring.append(ring[0])
                rings.append(ring)
                ring = []
            continue
        if op == 1 and ring:
            if geometry_type == 3 and ring[-1] != ring[0]:
                ring.append(ring[0])
            rings.append(ring)
            ring = []
        for _ in range(count):
            if i + 1 >= len(commands):
                break
            dx = _zigzag(commands[i])
            dy = _zigzag(commands[i + 1])
            i += 2
            x += dx
            y += dy
            ring.append((x, y))
    if ring:
        if geometry_type == 3 and ring[-1] != ring[0]:
            ring.append(ring[0])
        rings.append(ring)

    n = 2 ** zoom
    tile_origin_lon = tx / n * 360.0 - 180.0

    def to_lonlat(pt):
        u = pt[0] / extent
        v = pt[1] / extent
        lon = tile_origin_lon + u * 360.0 / n
        lat = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * (ty + v) / n))))
        return [round(lon, 7), round(lat, 7)]

    if geometry_type == 1:
        points = [to_lonlat(p) for part in rings for p in part]
        if not points:
            return None
        return {"type": "MultiPoint", "coordinates": points} if len(points) > 1 else {"type": "Point", "coordinates": points[0]}
    if geometry_type == 2:
        lines = [[to_lonlat(p) for p in part] for part in rings if len(part) >= 2]
        if not lines:
            return None
        return {"type": "MultiLineString", "coordinates": lines} if len(lines) > 1 else {"type": "LineString", "coordinates": lines[0]}
    if geometry_type == 3:
        valid_rings = [r for r in rings if len(r) >= 4]
        if not valid_rings:
            return None
        exterior_positive = _tile_ring_area(valid_rings[0]) >= 0
        polygons = []
        for r in valid_rings:
            coords = [to_lonlat(p) for p in r]
            is_exterior = (_tile_ring_area(r) >= 0) == exterior_positive
            if is_exterior or not polygons:
                polygons.append([coords])
            else:
                polygons[-1].append(coords)
        return {"type": "MultiPolygon", "coordinates": polygons} if len(polygons) > 1 else {"type": "Polygon", "coordinates": polygons[0]}
    return None


def extract_building_features(tile, building_id, tx, ty, zoom):
    layers = decode_tile(tile)
    features = []
    for layer_name, layer in layers.items():
        if layer_name == "mapxus_venue":
            continue
        kind = LAYER_KIND.get(layer_name, layer_name.replace("mapxus_", ""))
        for feature in layer["features"]:
            tags = feature["tags"]
            if building_id not in (tags.get("ref:building"), tags.get("id")):
                continue
            geometry = tile_feature_geometry(
                feature["commands"], feature["type"], layer["extent"], tx, ty, zoom
            )
            if geometry is None:
                continue
            properties = {"kind": kind, "layer": layer_name}
            properties.update(tags)
            features.append({"type": "Feature", "properties": properties, "geometry": geometry})
    return features


# ---------------------------------------------------------------------------
# 4. Per-building tile download
# ---------------------------------------------------------------------------

def tiles_for_bbox(bbox, zoom=TILE_ZOOM, max_tiles=4):
    """All tiles intersecting the bbox at the highest zoom that needs at most max_tiles."""
    west, south, east, north = bbox
    for zoom_try in (zoom, zoom - 1, zoom - 2):
        n = 2 ** zoom_try

        def xy(lon, lat):
            xt = (lon + 180.0) / 360.0 * n
            lat_rad = math.radians(lat)
            yt = (1.0 - math.log(math.tan(lat_rad) + 1.0 / math.cos(lat_rad)) / math.pi) / 2.0 * n
            return xt, yt

        x0, y0 = xy(west, north)
        x1, y1 = xy(east, south)
        tiles = [
            (zoom_try, x, y)
            for x in range(int(x0), int(x1) + 1)
            for y in range(int(y0), int(y1) + 1)
        ]
        if len(tiles) <= max_tiles:
            return tiles
    return None


def main(argv):
    output = Path(argv[1]) if len(argv) > 1 else Path(__file__).resolve().parent.parent / "public/data/cuhk-indoor.json"
    print("1/4 Reading CUHK Library floor-plan pages ...")
    page_buildings, credentials = scrape_viewer_pages()
    page_count = sum(len(v["pages"]) for v in page_buildings.values())
    print(f"   {len(page_buildings)} buildings referenced on {page_count} pages")

    print("2/4 Authenticating with Mapxus ...")
    api = Mapxus(authenticate(credentials))

    print("3/4 Discovering CUHK indoor venues ...")
    venues = discover_venues(api)
    print(f"   {len(venues)} venues")

    snapshot_venues = []
    features_out = []
    for venue_id, venue in sorted(venues.items()):
        name = venue.get("name", {}).get("en") or venue.get("name", {}).get("default")
        venue_entry = {"id": venue_id, "name": name, "buildings": []}
        for building in venue.get("buildings", []):
            building_id = building["id"]
            detail = api.get(f"/bms/api/v3/buildings/{building_id}")
            try:
                record = detail["result"]["buildings"][0]
            except (KeyError, IndexError):
                continue
            floors = [
                {"id": f["id"], "code": f["code"], "ordinal": f["ordinal"]}
                for f in record.get("floors", [])
            ]
            bbox = record.get("bbox")
            building_entry = {
                "id": building_id,
                "name": record.get("name", {}).get("en") or record.get("name", {}).get("default"),
                "names": record.get("name", {}),
                "groundFloor": record.get("groundFloor"),
                "bbox": [bbox["minLon"], bbox["minLat"], bbox["maxLon"], bbox["maxLat"]] if bbox else None,
                "floors": floors,
                "pages": page_buildings.get(building_id, {}).get("pages", []),
            }
            venue_entry["buildings"].append(building_entry)
            if not building_entry["bbox"]:
                continue
            placements = tiles_for_bbox(building_entry["bbox"])
            if placements is None:
                print(f"   ! too many tiles for {building_entry['name']}", file=sys.stderr)
                continue
            feats = []
            seen = set()
            for z, x, y in placements:
                tile = api.tiles(z, x, y)
                time.sleep(REQUEST_PAUSE_S)
                for feature in extract_building_features(tile, building_id, x, y, z):
                    key = json.dumps(feature["properties"], sort_keys=True) + json.dumps(feature["geometry"], sort_keys=True)
                    if key in seen:
                        continue
                    seen.add(key)
                    feature["properties"]["buildingId"] = building_id
                    feats.append(feature)
            features_out.extend(feats)
            print(f"   {building_entry['name']}: {len(feats)} features ({len(placements)} tiles)")
        snapshot_venues.append(venue_entry)

    snapshot = {
        "fetchedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "snapshot": "static snapshot retrieved by scripts/scrape_cuhk_indoor.py",
        "attribution": "Indoor floor plan data (c) Mapxus / The Chinese University of Hong Kong Library, https://www.lib.cuhk.edu.hk/en/floorplan/",
        "sources": [FLOORPLAN_INDEX, "https://map-api.mapxus.com/bms/"],
        "tileZoom": TILE_ZOOM,
        "venues": snapshot_venues,
        "features": features_out,
    }
    output.write_text(json.dumps(snapshot, ensure_ascii=False, separators=(",", ":")))
    size_kb = output.stat().st_size / 1024
    print(f"4/4 Wrote {output} ({size_kb:.0f} KB, {len(features_out)} features)")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
