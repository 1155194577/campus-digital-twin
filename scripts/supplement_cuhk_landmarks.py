"""Add CUHK landmark structures missing from the campus snapshot.

Usage: python3 scripts/supplement_cuhk_landmarks.py [cuhk.json]

prepare_campuses.py only classifies ways tagged building / natural=water /
landuse / highway, so several famous campus landmarks never entered the
snapshot and cannot be labelled or receive Lands Department photogrammetric
3D meshes in the "Real" appearance:

- way/134408692 New Asia water tower 君子塔 and way/135193162 United College
  water tower 淑女塔 (man_made=water_tower, height ~37 m measured from the
  Lands Department individualised meshes B395383126201063A0 and
  B391893127401063A0);
- way/1072300298 仲門 (Gate of Wisdom), Ju Ming's bronze sculpture on the
  Beacon 烽火台 in front of the University Library (Wikipedia zh:仲門, CUHK
  ISO "Landmarks and Places of Interest");
- node/1716392602 Shaw College sign sculpture 書院標誌「女人腳」, nicknamed
  Woman's Leg (OSM name is Chinese only; the English label translates it);
- the Sir Charles Kao statue 高錕銅像 on the podium of the Ho Sin-Hang
  Engineering Building, unveiled 27 September 2010 (CUHK CPR press release),
  which has no OSM feature; its anchor sits on the podium side of the
  building's footprint and is approximate;
- way/230182600 圓形廣場 New Asia Concourse, the fan-shaped amphitheatre
  plaza between the New Asia dormitories (place=square, operator New Asia
  College). It is paved ground, not a structure, so it has no Lands
  Department mesh; it is added as a low platform feature with category
  "plaza" so the plaza shape is rendered, labelled and pickable in 3D.

This script fetches the OSM ways/nodes from the OpenStreetMap API and appends
them as building features using the exact same schema and campus projection
as prepare_campuses.py. Existing features with the same id are replaced, so
re-running is idempotent. Names follow the dataset convention: name from
name:en, localName from name:zh; per-landmark overrides below adjust naming,
category and estimated height.

Landmarks are © OpenStreetMap contributors, ODbL; see DATA-LICENSE.md.
"""
import json
import math
import sys
import time
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path

OSM_API = "https://api.openstreetmap.org/api/0.6"
USER_AGENT = (
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/124.0 Safari/537.36"
)
METRES_PER_DEGREE = 111320
RETRIES = 3
LANDMARK_WAYS = {
    "134408692": {"height": 37},
    "135193162": {"height": 37},
    "1072300298": {"name": "Gate of Wisdom", "category": "artwork", "height": 5},
    "230182600": {"category": "plaza", "height": 2},
}
LANDMARK_NODES = {
    "1716392602": {"name": "Woman's Leg College Sign", "category": "artwork",
                   "height": 3, "radius": 1.5},
}
MANUAL_LANDMARKS = (
    {"id": "landmark/charles-kao-statue", "name": "Sir Charles Kao Statue",
     "localName": "高錕銅像", "lat": 22.417617, "lon": 114.207354,
     "category": "artwork", "height": 4, "radius": 1.5,
     "locationNote": "Approximate location on the Ho Sin-Hang Engineering Building podium."},
)


def fetch(url):
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    for attempt in range(RETRIES):
        try:
            with urllib.request.urlopen(request, timeout=45) as response:
                return response.read()
        except OSError:
            if attempt == RETRIES - 1:
                raise
            time.sleep(2 * (attempt + 1))


def osm_tags(element):
    return {tag.attrib["k"]: tag.attrib["v"] for tag in element.findall("tag")}


def build_feature(feature_id, tags, points, lat, lon, overrides, *, synthetic_footprint=False):
    area = abs(sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(points, points[1:]))) / 2
    feature = dict(
        id=feature_id,
        kind="building",
        name=overrides.get("name", tags.get("name:en") or tags.get("name") or ""),
        localName=overrides.get("localName", tags.get("name:zh", "")),
        points=points,
        height=overrides.get("height", 14),
        heightEstimated=True,
        levels=None,
        category=overrides.get("category", tags.get("man_made") or tags.get("building") or "building"),
        area=round(area),
        lat=round(lat, 6),
        lon=round(lon, 6),
    )
    if synthetic_footprint:
        feature["syntheticFootprint"] = True
    if "locationNote" in overrides:
        feature["locationNote"] = overrides["locationNote"]
    return feature


def square_points(lat, lon, center, radius):
    cy, cx = center
    factor = METRES_PER_DEGREE * math.cos(math.radians(cy))
    dx = radius / factor
    dz = radius / METRES_PER_DEGREE
    ring = [(lon - dx, lat - dz), (lon + dx, lat - dz), (lon + dx, lat + dz), (lon - dx, lat + dz),
            (lon - dx, lat - dz)]
    return [[round((x - cx) * factor, 2), round((cy - y) * METRES_PER_DEGREE, 2)] for x, y in ring]


def main():
    path = Path(sys.argv[1] if len(sys.argv) > 1 else "public/data/cuhk.json")
    campus = json.loads(path.read_text())
    center = campus["center"]
    osm_ids = {f"way/{way}" for way in LANDMARK_WAYS} | {f"node/{node}" for node in LANDMARK_NODES}
    osm_ids.update(entry["id"] for entry in MANUAL_LANDMARKS)
    features = [f for f in campus["features"] if f["id"] not in osm_ids]
    added = []
    nodes = {}
    ways = {}
    for way_id, overrides in LANDMARK_WAYS.items():
        root = ET.fromstring(fetch(f"{OSM_API}/way/{way_id}/full"))
        nodes.update({n.attrib["id"]: (float(n.attrib["lon"]), float(n.attrib["lat"]))
                      for n in root.findall("node")})
        ways.update({w.attrib["id"]: w for w in root.findall("way")})
    for way_id, overrides in LANDMARK_WAYS.items():
        way = ways[way_id]
        tags = osm_tags(way)
        coords = [nodes[nd.attrib["ref"]] for nd in way.findall("nd") if nd.attrib["ref"] in nodes]
        if len(coords) < 4 or coords[0] != coords[-1]:
            raise ValueError(f"landmark way/{way_id} is not a closed ring")
        cy, cx = center
        factor = METRES_PER_DEGREE * math.cos(math.radians(cy))
        points = [[round((lon - cx) * factor, 2), round((cy - lat) * METRES_PER_DEGREE, 2)]
                  for lon, lat in coords]
        lat = sum(p[1] for p in coords) / len(coords)
        lon = sum(p[0] for p in coords) / len(coords)
        added.append(build_feature(f"way/{way_id}", tags, points, lat, lon, overrides))
    for node_id, overrides in LANDMARK_NODES.items():
        root = ET.fromstring(fetch(f"{OSM_API}/node/{node_id}"))
        node = root.find("node")
        tags = osm_tags(node)
        lat, lon = float(node.attrib["lat"]), float(node.attrib["lon"])
        points = square_points(lat, lon, center, overrides["radius"])
        added.append(build_feature(f"node/{node_id}", tags, points, lat, lon, overrides, synthetic_footprint=True))
    for entry in MANUAL_LANDMARKS:
        points = square_points(entry["lat"], entry["lon"], center, entry["radius"])
        added.append(build_feature(entry["id"], {}, points, entry["lat"], entry["lon"], entry, synthetic_footprint=True))
    features.extend(added)
    campus["features"] = features
    path.write_text(json.dumps(campus, ensure_ascii=False, separators=(",", ":")))
    for feature in added:
        print("added", feature["id"], feature["name"], feature["localName"], feature["area"], "m2")


if __name__ == "__main__":
    main()
