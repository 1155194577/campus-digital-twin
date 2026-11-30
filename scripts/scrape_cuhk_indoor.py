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
        result = api.get(query)
        for venue in result.get("result", {}).get("venues", []):
            venues[venue["id"]] = venue
        time.sleep(REQUEST_PAUSE_S)
    if not venues:
        raise HttpError("Mapxus venue discovery returned no venues")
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
    area = 0.0
    for i in range(len(ring) - 1):
        x0, y0 = ring[i]
        x1, y1 = ring[i + 1]
        area += x0 * y1 - x1 * y0
    return area


def _clip_segment(p0, p1, extent):
    """Clip a 2D segment to [0, extent] x [0, extent] via Liang-Barsky."""
    x0, y0 = p0
    x1, y1 = p1
    dx, dy = x1 - x0, y1 - y0
    t0, t1 = 0.0, 1.0
    for p, q in (
        (-dx, x0),
        (dx, extent - x0),
        (-dy, y0),
        (dy, extent - y0),
    ):
        if p == 0:
            if q < 0:
                return None
        else:
            r = q / p
            if p < 0:
                if r > t1:
                    return None
                if r > t0:
                    t0 = r
            else:
                if r < t0:
                    return None
                if r < t1:
                    t1 = r
    a = (x0 + t0 * dx, y0 + t0 * dy)
    b = (x0 + t1 * dx, y0 + t1 * dy)
    if a == b:
        return None
    return a, b


def _clip_line(part, extent):
    """Clip a polyline to [0, extent] x [0, extent], splitting if it exits and re-enters."""
    clipped_parts = []
    current = []
    for i in range(len(part) - 1):
        seg = _clip_segment(part[i], part[i + 1], extent)
        if seg is None:
            if len(current) >= 2:
                clipped_parts.append(current)
            current = []
            continue
        a, b = seg
        if not current:
            current = [a, b]
        elif current[-1] == a:
            if b != current[-1]:
                current.append(b)
        else:
            if len(current) >= 2:
                clipped_parts.append(current)
            current = [a, b]
    if len(current) >= 2:
        clipped_parts.append(current)
    return clipped_parts


def _point_in_ring(pt, ring):
    """Ray-casting point-in-ring test."""
    x, y = pt
    inside = False
    for i in range(len(ring) - 1):
        x0, y0 = ring[i]
        x1, y1 = ring[i + 1]
        if (y0 > y) != (y1 > y):
            x_int = x0 + (y - y0) * (x1 - x0) / (y1 - y0)
            if x < x_int:
                inside = not inside
    return inside


def _clean_closed_ring(pts):
    """Remove consecutive duplicates and collinear middle vertices; return closed ring or None."""
    open_pts = list(pts)
    if len(open_pts) > 1 and open_pts[0] == open_pts[-1]:
        open_pts.pop()
    dedup = []
    for p in open_pts:
        if not dedup or p != dedup[-1]:
            dedup.append(p)
    if len(dedup) > 1 and dedup[0] == dedup[-1]:
        dedup.pop()
    if len(dedup) < 3:
        return None
    # Drop zero-length spikes / collinear redundant vertices
    changed = True
    while changed and len(dedup) >= 3:
        changed = False
        nxt = []
        n = len(dedup)
        for i in range(n):
            a = dedup[i - 1]
            b = dedup[i]
            c = dedup[(i + 1) % n]
            if a == b or b == c:
                changed = True
                continue
            cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0])
            dot = (b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1])
            # Remove collinear continuation or exact 180-degree spike
            if abs(cross) < 1e-9 and dot != 0:
                changed = True
                continue
            nxt.append(b)
        dedup = nxt
    if len(dedup) < 3:
        return None
    closed = dedup + [dedup[0]]
    if abs(_tile_ring_area(closed)) < 1e-6:
        return None
    return closed


def _clip_polygon_halfplane(poly_rings, axis, bound, keep_greater):
    """Clip one polygon (exterior + holes, CCW exterior / CW holes in tile coords)
    against a single axis-aligned half-plane.

    Returns a list of valid polygons [[ext, hole1, ...], ...] with the same orientation.
    """
    def dist(p):
        return (p[axis] - bound) if keep_greater else (bound - p[axis])

    def intersect(a, b):
        t = (bound - a[axis]) / (b[axis] - a[axis])
        if axis == 0:
            return (float(bound), a[1] + t * (b[1] - a[1]))
        return (a[0] + t * (b[0] - a[0]), float(bound))

    # Sort direction along the clip line so that the kept half-plane is to the LEFT.
    if axis == 0:
        line_key = (lambda p: -p[1]) if keep_greater else (lambda p: p[1])
    else:
        line_key = (lambda p: p[0]) if keep_greater else (lambda p: -p[0])

    complete_rings = []
    chains = []

    for ring in poly_rings:
        pts = ring[:-1] if len(ring) > 1 and ring[0] == ring[-1] else list(ring)
        if len(pts) < 3:
            continue
        dists = [dist(p) for p in pts]
        if all(d > 0 for d in dists):
            complete_rings.append(ring)
            continue
        if all(d <= 0 for d in dists):
            continue
        # Rotate so pts[0] has dist <= 0
        start = next(i for i, d in enumerate(dists) if d <= 0)
        pts = pts[start:] + pts[:start]
        dists = dists[start:] + dists[:start]
        n = len(pts)
        cur = None
        for i in range(n):
            a, da = pts[i], dists[i]
            b, db = pts[(i + 1) % n], dists[(i + 1) % n]
            if da <= 0 and db > 0:
                entry = a if da == 0 else intersect(a, b)
                cur = [entry, b]
            elif da > 0 and db > 0:
                cur.append(b)
            elif da > 0 and db <= 0:
                exit_pt = b if db == 0 else intersect(a, b)
                cur.append(exit_pt)
                chains.append(cur)
                cur = None

    # Stitch chains along the clip line: exits and entries alternate when sorted by line_key
    new_rings = list(complete_rings)
    if chains:
        events_by_key = {}
        for idx, ch in enumerate(chains):
            ek = round(line_key(ch[0]), 9)
            xk = round(line_key(ch[-1]), 9)
            events_by_key.setdefault(ek, []).append(("entry", idx))
            events_by_key.setdefault(xk, []).append(("exit", idx))

        ordered = []
        expect_entry = False
        for k in sorted(events_by_key):
            group = events_by_key[k]
            exits = [e for e in group if e[0] == "exit"]
            entries = [e for e in group if e[0] == "entry"]
            while exits or entries:
                if expect_entry and entries:
                    ordered.append(entries.pop(0))
                    expect_entry = False
                elif not expect_entry and exits:
                    ordered.append(exits.pop(0))
                    expect_entry = True
                elif entries:
                    ordered.append(entries.pop(0))
                    expect_entry = False
                else:
                    ordered.append(exits.pop(0))
                    expect_entry = True

        # Pair each exit with the immediately following entry along the clip line
        next_chain = {}
        for i in range(0, len(ordered) - 1, 2):
            kind0, idx0 = ordered[i]
            kind1, idx1 = ordered[i + 1]
            if kind0 == "exit" and kind1 == "entry":
                next_chain[idx0] = idx1

        visited = set()
        for start_idx in range(len(chains)):
            if start_idx in visited or start_idx not in next_chain:
                continue
            pts = []
            idx = start_idx
            while idx not in visited:
                visited.add(idx)
                ch = chains[idx]
                for p in ch:
                    if not pts or p != pts[-1]:
                        pts.append(p)
                idx = next_chain.get(idx)
                if idx is None:
                    break
            cleaned = _clean_closed_ring(pts)
            if cleaned is not None:
                new_rings.append(cleaned)

    # Separate new exterior rings (area > 0) and remaining holes (area < 0)
    exteriors = []
    holes = []
    for r in new_rings:
        cleaned = _clean_closed_ring(r)
        if cleaned is None:
            continue
        area = _tile_ring_area(cleaned)
        if area > 0:
            exteriors.append((area, [cleaned]))
        elif area < 0:
            holes.append(cleaned)

    if not exteriors:
        return []

    exteriors.sort(key=lambda item: item[0])
    for hole in holes:
        probe = hole[0]
        for _, poly in exteriors:
            if _point_in_ring(probe, poly[0]):
                poly.append(hole)
                break
    return [poly for _, poly in exteriors]


def _clip_polygon_to_box(poly_rings, extent):
    """Clip a polygon (with optional holes) to [0, extent] x [0, extent]."""
    # Normalize to CCW exterior (area > 0), CW holes (area < 0) in tile coords
    orig_positive = _tile_ring_area(poly_rings[0]) >= 0
    normalized = [
        list(r) if orig_positive else list(reversed(r))
        for r in poly_rings
    ]
    polys = [normalized]
    for axis, bound, keep_greater in (
        (0, 0.0, True),
        (0, float(extent), False),
        (1, 0.0, True),
        (1, float(extent), False),
    ):
        next_polys = []
        for poly in polys:
            next_polys.extend(_clip_polygon_halfplane(poly, axis, bound, keep_greater))
        polys = next_polys
        if not polys:
            return []

    if orig_positive:
        return polys
    return [[list(reversed(r)) for r in poly] for poly in polys]


def tile_feature_geometry(commands, geometry_type, extent, tx, ty, zoom, clip=True):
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
        raw_points = [p for part in rings for p in part]
        if clip:
            raw_points = [p for p in raw_points if 0 <= p[0] < extent and 0 <= p[1] < extent]
        points = [to_lonlat(p) for p in raw_points]
        if not points:
            return None
        return {"type": "MultiPoint", "coordinates": points} if len(points) > 1 else {"type": "Point", "coordinates": points[0]}
    if geometry_type == 2:
        parts = []
        for part in rings:
            if len(part) < 2:
                continue
            if clip:
                parts.extend(_clip_line(part, extent))
            else:
                parts.append(part)
        lines = []
        for part in parts:
            coords = []
            for p in part:
                pt = to_lonlat(p)
                if not coords or pt != coords[-1]:
                    coords.append(pt)
            if len(coords) >= 2:
                lines.append(coords)
        if not lines:
            return None
        return {"type": "MultiLineString", "coordinates": lines} if len(lines) > 1 else {"type": "LineString", "coordinates": lines[0]}
    if geometry_type == 3:
        valid_rings = [r for r in rings if len(r) >= 4]
        if not valid_rings:
            return None
        exterior_positive = _tile_ring_area(valid_rings[0]) >= 0
        grouped = []
        for r in valid_rings:
            is_exterior = (_tile_ring_area(r) >= 0) == exterior_positive
            if is_exterior or not grouped:
                grouped.append([r])
            else:
                grouped[-1].append(r)
        polygons = []
        for poly_rings in grouped:
            clipped_polys = _clip_polygon_to_box(poly_rings, extent) if clip else [poly_rings]
            for cpoly in clipped_polys:
                out_rings = [[to_lonlat(p) for p in r] for r in cpoly]
                polygons.append(out_rings)
        if not polygons:
            return None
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

    if not features_out:
        raise HttpError("No CUHK indoor features extracted")

    snapshot = {
        "fetchedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "snapshot": "static snapshot retrieved by scripts/scrape_cuhk_indoor.py",
        "attribution": "Indoor floor plan data (c) Mapxus / The Chinese University of Hong Kong Library, https://www.lib.cuhk.edu.hk/en/floorplan/",
        "sources": [FLOORPLAN_INDEX, "https://map-api.mapxus.com/bms/"],
        "tileZoom": TILE_ZOOM,
        "venues": snapshot_venues,
        "features": features_out,
    }
    tmp = output.with_suffix(output.suffix + ".tmp")
    tmp.write_text(json.dumps(snapshot, ensure_ascii=False, separators=(",", ":")))
    tmp.replace(output)
    size_kb = output.stat().st_size / 1024
    print(f"4/4 Wrote {output} ({size_kb:.0f} KB, {len(features_out)} features)")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv))
    except HttpError as exc:
        print(f"Error: {exc}", file=sys.stderr)
        sys.exit(1)
