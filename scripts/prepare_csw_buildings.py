"""Supplement campuses with iB1000 buildings and measured roof heights.

Usage: python scripts/prepare_csw_buildings.py [--campus csw|cuhk|hkstp|combined ...] [--cache /path/to/cache]
Requires NumPy, pyproj and Shapely. Run after prepare_csw_point_cloud.py.
Source: Lands Department iB1000 Building layer, via CSDI (see DATA-LICENSE.md).
"""

import argparse
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from json import JSONDecodeError
import json
import math
from pathlib import Path
from urllib.error import URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen
from time import sleep

import numpy as np
from pyproj import Transformer
from shapely import make_valid, contains_xy, set_precision, union_all
from shapely.geometry import Polygon, box, shape
from shapely.ops import transform
from shapely.strtree import STRtree

from prepare_csw_building_names import building_names
from prepare_terrain import COMBINED_BOUNDS, DATA, METRES_PER_DEGREE

PROFILE = "csdi_landsd_rcd_1637223748322_25497"
URL = "https://pgrst.open-data.hk/building"
FIELDS = "buildingid,typeofbuildingblock,baselevel,rooflevel,buildingstatus,certainty,shape"
STOREY_HEIGHT = 3.5
LOW_STRUCTURE_CATEGORIES = {"roof", "shelter", "steps"}
PRESERVED_CATEGORIES = {"plaza", "artwork", "water_tower"}
SHOPPING_CENTRE_CATEGORIES = {"mall", "shopping_centre", "shopping_center"}


def minimum_heights(feature, name):
    surveyed_minimum = 1.5 if feature["category"] in LOW_STRUCTURE_CATEGORIES else 3
    if feature["category"] in SHOPPING_CENTRE_CATEGORIES or name.endswith(("shopping centre", "shopping center", "shopping mall")):
        return surveyed_minimum, 2 * STOREY_HEIGHT
    return surveyed_minimum, 1.5 if feature["category"] in LOW_STRUCTURE_CATEGORIES else STOREY_HEIGHT


def osm_height(feature):
    if not feature["heightEstimated"]:
        return feature["height"]
    try:
        return feature["height"] if 0 < float(feature["levels"]) < math.inf else None
    except (TypeError, ValueError):
        return None


def estimated_height(sample, minimum):
    if sample is not None:
        height, roof = sample
        return dict(height=height, roofElevation=roof, heightEstimated=True, heightSource="dsm")
    return dict(height=max(STOREY_HEIGHT, minimum), heightEstimated=True, heightSource="default")


def fetch(url, parameters, headers, timeout=40, attempts=3):
    """GET with retries so a rate limit or dropped connection does not abort a long crop."""
    query = urlencode(parameters)
    last_error = None
    for attempt in range(attempts):
        try:
            request = Request(f"{url}?{query}", headers=headers)
            with urlopen(request, timeout=timeout) as response:
                return json.loads(response.read())
        except (URLError, TimeoutError, JSONDecodeError) as error:
            last_error = error
            sleep(2 ** attempt)
    raise last_error


def download(cache, query, prefix="csw"):
    def page(offset):
        path = cache / f"{prefix}-ib1000-{offset}.json" if cache else None
        if path and path.exists():
            return json.loads(path.read_bytes())
        records = fetch(URL, [("select", FIELDS), ("shape", query), ("order", "objectid"),
                              ("limit", "100"), ("offset", str(offset))],
                        {"Accept-Profile": PROFILE, "User-Agent": "campus-atlas/1.0"})
        if path:
            path.write_text(json.dumps(records))
        return records

    with ThreadPoolExecutor(6) as pool:
        for start in range(0, 10000, 600):
            for records in pool.map(page, range(start, start + 600, 100)):
                yield from records
                if len(records) < 100:
                    return
    raise ValueError("The iB1000 crop exceeded the pagination limit")


def polygons(geometry):
    if geometry.geom_type == "Polygon":
        yield geometry
    elif hasattr(geometry, "geoms"):
        for part in geometry.geoms:
            yield from polygons(part)


def rounded_polygon(poly):
    def ring(line):
        return [(round(x, 2), round(z, 2)) for x, z in line.coords]

    return Polygon(ring(poly.exterior), [ring(hole) for hole in poly.interiors])


def quantized_polygons(poly):
    rounded = rounded_polygon(poly)
    if rounded.is_valid and rounded.area > 0:
        return [rounded]
    repaired = sorted(polygons(set_precision(poly, .01)), key=lambda part: (-part.area, part.bounds))
    result = [rounded_polygon(part) for part in repaired]
    if any(not part.is_valid or part.area <= 0 for part in result):
        raise ValueError(f"Invalid quantized building polygon at {poly.bounds}")
    return [part for i, part in enumerate(result) if i == 0 or part.area >= 2]


def sample_dsm(poly, dsm, dtm, w, d, minimum):
    if poly.is_empty:
        return None
    rows, cols = dsm.shape
    x0, z0, x1, z1 = poly.bounds
    c0, c1 = max(0, math.floor((x0 / w + .5) * cols)), min(cols, math.ceil((x1 / w + .5) * cols))
    r0, r1 = max(0, math.floor((z0 / d + .5) * rows)), min(rows, math.ceil((z1 / d + .5) * rows))
    xs = (np.arange(c0, c1) + .5) / cols
    zs = (np.arange(r0, r1) + .5) / rows
    heights = dsm[r0:r1, c0:c1]
    inside = (heights != -32768) & contains_xy(poly, (xs[None, :] - .5) * w, (zs[:, None] - .5) * d)
    if inside.sum() < 4:
        return None
    gx, gz = xs * (dtm.shape[1] - 1), zs * (dtm.shape[0] - 1)
    i, j = gx.astype(int), gz.astype(int)
    u, v = gx - i, (gz - j)[:, None]
    nw, ne = dtm[np.ix_(j, i)], dtm[np.ix_(j, i + 1)]
    sw, se = dtm[np.ix_(j + 1, i)], dtm[np.ix_(j + 1, i + 1)]
    ground = np.where(u + v <= 1, nw + u * (ne - nw) + v * (sw - nw),
                      se + (1 - u) * (sw - se) + (1 - v) * (ne - se))
    roof = float(np.quantile(heights[inside], .65)) / 10
    height = roof - float(np.median(ground[inside])) / 10
    return (round(height, 1), round(roof, 1)) if minimum <= height <= 200 else None


def exposed_roof(index, footprints, names, osm_heights, tree):
    footprint = footprints[index]
    if footprint.is_empty:
        return footprint
    inside = []
    for other in tree.query(footprint, predicate="intersects"):
        nested = footprints[other]
        if (other == index or nested.area >= .95 * footprint.area
                or (names[index] and names[index] == names[other]
                    and (osm_heights is None or osm_heights[other] <= osm_heights[index]))):
            continue
        overlap = footprint.intersection(nested)
        if overlap.area >= .9 * nested.area:
            inside.append(overlap)
    return footprint.difference(union_all(inside)) if inside else footprint


def load_campus(campus_id):
    if campus_id != "combined":
        return json.loads((DATA / f"{campus_id}.json").read_text())
    west, south, east, north = COMBINED_BOUNDS
    lat, lon = (south + north) / 2, (west + east) / 2
    factor = METRES_PER_DEGREE * math.cos(math.radians(lat))
    features = {}
    for source_id in ("hkstp", "cuhk"):
        source = json.loads((DATA / f"{source_id}.json").read_text())
        source_lat, source_lon = source["center"]
        scale = factor / (METRES_PER_DEGREE * math.cos(math.radians(source_lat)))
        dx, dy = (source_lon - lon) * factor, (lat - source_lat) * METRES_PER_DEGREE

        def move(point):
            return [round(point[0] * scale + dx, 2), round(point[1] + dy, 2)]

        for feature in source["features"]:
            previous = features.get(feature["id"])
            prev_named = previous is not None and bool(previous["name"].strip() or (previous.get("localName") or "").strip())
            curr_named = bool(feature["name"].strip() or (feature.get("localName") or "").strip())
            if previous is not None and (prev_named or (not curr_named and (previous.get("area") or 0) >= (feature.get("area") or 0))):
                continue
            moved = {**feature, "points": [move(p) for p in feature["points"]]}
            if feature.get("holes"):
                moved["holes"] = [[move(p) for p in hole] for hole in feature["holes"]]
            features[feature["id"]] = moved
    return dict(id="combined", center=[lat, lon], width=round((east - west) * factor),
                depth=round((north - south) * METRES_PER_DEGREE), features=list(features.values()))


def build_campus(campus_id, cache_root=None, name_report=None):
    campus = load_campus(campus_id)
    w, d = campus["width"], campus["depth"]
    lat, lon = campus["center"]
    scale = METRES_PER_DEGREE * math.cos(math.radians(lat))
    project = Transformer.from_crs(2326, 4326, always_xy=True)
    envelope = Transformer.from_crs(4326, 2326, always_xy=True).transform_bounds(
        lon - w / (2 * scale), lat - d / (2 * METRES_PER_DEGREE),
        lon + w / (2 * scale), lat + d / (2 * METRES_PER_DEGREE))
    left, bottom, right, top = envelope
    # A stable outward-rounded cache index covers all four corners of the campus.
    left, bottom = 500 * math.floor(left / 500), 1000 * math.floor(bottom / 1000)
    right, top = 100 * math.ceil(right / 100), 1000 * math.ceil(top / 1000)
    query = f"ov.SRID=2326;POLYGON(({left} {bottom},{right} {bottom},{right} {top},{left} {top},{left} {bottom}))"
    cache = cache_root / f"{left}-{bottom}-{right}-{top}" if cache_root else None
    if cache:
        cache.mkdir(parents=True, exist_ok=True)

    def local(x, y, *_):
        lng, phi = project.transform(x, y)
        return (np.asarray(lng) - lon) * scale, (lat - np.asarray(phi)) * METRES_PER_DEGREE

    extent = box(-w / 2, -d / 2, w / 2, d / 2)
    osm = [f for f in campus["features"] if f["kind"] == "building"]
    footprints = [make_valid(Polygon(f["points"], f.get("holes"))) for f in osm]
    names = [" ".join(f["name"].casefold().split()) for f in osm]
    # In CSW, same-name nested outlines can be sections of the same tower.
    osm_heights = None if campus_id == "csw" else [f["height"] for f in osm]
    minimums = [minimum_heights(f, name) for f, name in zip(osm, names)]
    osm_tree = STRtree(footprints)
    official = []
    for record in download(cache, query, prefix=campus_id):
        if record["buildingstatus"] != "E" or record["shape"] is None:
            continue
        geometry = make_valid(transform(local, shape(record["shape"]))).intersection(extent)
        for index, poly in enumerate(sorted(polygons(geometry), key=lambda p: p.bounds)):
            if poly.area >= 2:
                official.append((record, index, poly))

    raw = (DATA / f"{campus_id}-point-cloud.bin").read_bytes()
    assert raw[:4] == b"CSP1"
    dsm = np.frombuffer(raw, dtype="<i2", offset=8)[::2].reshape(math.ceil(d), math.ceil(w))
    dtm = np.fromfile(DATA / f"{campus_id}-terrain.bin", dtype="<i2").reshape(math.ceil(d / 5) + 1, math.ceil(w / 5) + 1)

    def surveyed(record, minimum):
        base, roof = record["baselevel"], record["rooflevel"]
        return base is not None and roof is not None and minimum <= round(roof - base, 1) <= 200

    covered, surveyed_parts, extras = {}, defaultdict(list), []
    for record, index, poly in official:
        overlaps = [(i, poly.intersection(footprints[i])) for i in osm_tree.query(poly, predicate="intersects")]
        overlaps = [(i, overlap) for i, overlap in overlaps if overlap.area > 0]
        for i, overlap in overlaps:
            score = overlap.area / (poly.area + footprints[i].area - overlap.area)
            if surveyed(record, 1.5):
                priority = surveyed(record, minimums[i][0]), score
                if score >= .52 and (i not in covered or priority > covered[i][0]):
                    covered[i] = priority, record
                if overlap.area >= .25 * footprints[i].area:
                    surveyed_parts[i].append((record, overlap))
        # Do not duplicate an existing building. Keep sizable uncovered portions of
        # podiums and wings rather than either dropping them or overlaying OSM walls.
        remainder = poly.difference(union_all([overlap for _, overlap in overlaps])) if overlaps else poly
        if overlaps and remainder.area < max(8, .22 * poly.area):
            continue
        for part, footprint in enumerate(sorted(polygons(remainder), key=lambda p: p.bounds)):
            if footprint.area < (8 if overlaps else 2):
                continue
            extras.append((record, index, part, footprint))

    def measured(record, base=None):
        return dict(height=round(record["rooflevel"] - (record["baselevel"] if base is None else base), 1), heightEstimated=False,
                    heightSource="landsd", roofElevation=round(record["rooflevel"], 1))

    def sample_osm_dsm(index):
        footprint = footprints[index]
        roof = exposed_roof(index, footprints, names, osm_heights, osm_tree)
        if roof.area < .1 * footprint.area:
            return None
        return sample_dsm(roof, dsm, dtm, w, d, minimums[index][1])

    def corroborated_podium(index, tower, sample):
        if tower["typeofbuildingblock"] != "T":
            return None
        footprint = footprints[index]
        roof = exposed_roof(index, footprints, names, osm_heights, osm_tree)
        if roof.area >= footprint.area:
            return None
        matches = [
            part for part, overlap in surveyed_parts[index]
            if part["typeofbuildingblock"] == "P" and surveyed(part, minimums[index][0])
            and abs(part["rooflevel"] - tower["baselevel"]) <= 1
            and abs(part["rooflevel"] - sample[1]) <= STOREY_HEIGHT
            and overlap.intersection(roof).area >= .8 * roof.area
        ]
        return measured(min(matches, key=lambda part: abs(part["rooflevel"] - sample[1]))) if matches else None

    heights = {}
    for i, f in enumerate(osm):
        if f["category"] in PRESERVED_CATEGORIES:
            continue
        minimum, dsm_minimum = minimums[i]
        tagged_height = osm_height(f)
        sample = None
        if i in covered:
            height = measured(covered[i][1])
            parts = surveyed_parts[i]
            if (height["height"] < minimum or len(parts) > 1
                    or tagged_height is not None and abs(tagged_height - height["height"]) > 12):
                sample = sample_osm_dsm(i)
            dsm_height = sample[0] if sample is not None else None
            if dsm_height is not None and dsm_height > height["height"] + 12:
                alternatives = []
                for part, overlap in parts:
                    base = min((lower["baselevel"] for lower, lower_overlap in parts
                                if abs(lower["rooflevel"] - part["baselevel"]) <= 1
                                and lower_overlap.intersection(overlap).area >= .8 * overlap.area),
                               default=part["baselevel"])
                    candidate = measured(part, base)
                    if (minimum <= candidate["height"] <= 200 and height["height"] + 12 < candidate["height"]
                            and abs(dsm_height - candidate["height"]) <= max(12, .2 * dsm_height)):
                        alternatives.append(candidate)
                if alternatives:
                    height = min(alternatives, key=lambda candidate: abs(dsm_height - candidate["height"]))
            if tagged_height is not None and abs(tagged_height - height["height"]) > 12:
                if dsm_height is not None and abs(tagged_height - dsm_height) + 8 < abs(height["height"] - dsm_height):
                    height = corroborated_podium(i, covered[i][1], sample)
                    if height is None:
                        continue
            if height["height"] >= minimum:
                heights[f["id"]] = height
                continue
        if tagged_height is None:
            heights[f["id"]] = estimated_height(sample if i in covered else sample_osm_dsm(i), dsm_minimum)

    buildings = []
    next_part = defaultdict(int)
    for record, index, part, _ in extras:
        key = record["buildingid"], index
        next_part[key] = max(next_part[key], part + 1)
    quantized = []
    for record, index, part, poly in extras:
        key = record["buildingid"], index
        for i, fixed in enumerate(quantized_polygons(poly)):
            fixed_part = part if i == 0 else next_part[key]
            if i > 0:
                next_part[key] += 1
            quantized.append((record, index, fixed_part, fixed))

    for record, index, part, poly in quantized:
        loc = poly.representative_point()
        elevation = measured(record) if surveyed(record, 3) else estimated_height(
            sample_dsm(poly, dsm, dtm, w, d, STOREY_HEIGHT), STOREY_HEIGHT)
        feature = dict(id=f"landsd/{record['buildingid']}/{index}/{part}", kind="building", name="", points=list(poly.exterior.coords),
                       category="podium" if record["typeofbuildingblock"] == "P" else "building",
                       area=round(poly.area), lat=round(lat - loc.y / METRES_PER_DEGREE, 6),
                       lon=round(lon + loc.x / scale, 6), **elevation)
        if poly.interiors:
            feature["holes"] = [list(line.coords) for line in poly.interiors]
        buildings.append(feature)

    output = DATA / f"{campus_id}-buildings.json"
    supplement = dict(heights=heights, buildings=buildings)
    if campus_id == "csw":
        supplement["names"] = building_names(campus, [*osm, *buildings], cache_root, name_report)
    output.write_text(json.dumps(supplement, ensure_ascii=campus_id != "csw", separators=(",", ":"), sort_keys=True) + "\n")
    surveyed_count = sum(height["heightSource"] == "landsd" for height in heights.values())
    dsm_count = sum(height["heightSource"] == "dsm" for height in heights.values())
    print(f"{campus_id}: {len(official)} official footprints; {surveyed_count} surveyed OSM heights, {dsm_count} DSM OSM heights, "
          f"{len(heights) - surveyed_count - dsm_count} minimum OSM heights; "
          f"{len(buildings)} previously uncovered footprint parts ({output.stat().st_size:,} bytes)")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--campus", nargs="+", choices=("csw", "cuhk", "hkstp", "combined"), default=["csw"],
                        help="campus ID(s) to build (default: csw)")
    parser.add_argument("--cache", type=Path)
    parser.add_argument("--name-report", type=Path, help="write a CSV audit for CSW names")
    args = parser.parse_args()
    for campus_id in args.campus:
        build_campus(campus_id, cache_root=args.cache, name_report=args.name_report)


if __name__ == "__main__":
    main()
