"""Scrape CUHK campus accessibility devices from the OpenStreetMap snapshot.

Usage: python3 scripts/scrape_cuhk_accessibility.py [output.json]

Fetches the same OpenStreetMap bbox snapshot as scripts/prepare_campuses.py
and extracts mapped accessibility devices:
  - lifts (highway=elevator),
  - escalators (highway=steps with a conveying tag),
  - moving walkways (highway=moving_walkway),
  - accessible toilets (amenity=toilets with wheelchair=yes/designated),
  - accessible entrances (entrance nodes with a wheelchair tag),
  - tactile crossings and kerbs (tactile_paving on crossings or kerbs).

It also records the wheelchair=* tag of mapped buildings so building details
can show accessibility status. Devices carry the raw OSM tags that describe
them (level, incline, kerb); names fall back to the device kind in the app.

Existing Access5yee reports and provenance are preserved on refresh. The result
is a static snapshot, not live data. © OpenStreetMap contributors, ODbL; see
DATA-LICENSE.md.
"""
import json
import sys
import time
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
import xml.etree.ElementTree as ET

BBOX = (114.198, 22.410, 114.21515, 22.42845)
MAP_API = "https://api.openstreetmap.org/api/0.6/map?bbox=" + ",".join(str(v) for v in BBOX)
USER_AGENT = "campus-digital-twin/1.0 (github.com/1155194577/campus-digital-twin)"
RETRIES = 3

CONVEYING = ("yes", "forward", "backward", "reversible")
WHEELCHAIR_OK = ("yes", "designated", "limited")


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


def osm_tags(element):
    return {tag.attrib["k"]: tag.attrib["v"] for tag in element.findall("tag")}


def element_kind(tags):
    if tags.get("highway") == "elevator":
        return "lift"
    if tags.get("highway") == "steps" and tags.get("conveying") in CONVEYING:
        return "escalator"
    if tags.get("highway") == "moving_walkway":
        return "walkway"
    if tags.get("amenity") == "toilets" and tags.get("wheelchair") in ("yes", "designated"):
        return "toilet"
    if tags.get("entrance") and tags.get("wheelchair") in WHEELCHAIR_OK:
        return "entrance"
    if tags.get("tactile_paving") in ("yes", "contrasted", "separate") and (tags.get("highway") == "crossing" or tags.get("kerb")):
        return "tactile"
    return None


def kept_tags(tags):
    return {key: tags[key] for key in ("wheelchair", "level", "incline", "conveying", "kerb", "tactile_paving") if key in tags}


def way_center(way, nodes):
    points = [nodes[nd.attrib["ref"]] for nd in way.findall("nd") if nd.attrib["ref"] in nodes]
    if not points:
        return None
    return sum(lon for lon, _ in points) / len(points), sum(lat for _, lat in points) / len(points)


def main():
    output = Path(sys.argv[1] if len(sys.argv) > 1 else "public/data/cuhk-accessibility.json")
    print("fetching OpenStreetMap snapshot ...")
    root = ET.fromstring(fetch(MAP_API))
    nodes = {n.attrib["id"]: (float(n.attrib["lon"]), float(n.attrib["lat"])) for n in root.findall("node")}

    devices = []
    buildings = {}
    for element in root:
        if element.tag not in ("node", "way", "relation"):
            continue
        tags = osm_tags(element)
        ident = f"{element.tag}/{element.attrib['id']}"
        if element.tag != "node" and tags.get("wheelchair"):
            buildings[ident] = tags["wheelchair"]
        kind = element_kind(tags)
        if not kind:
            continue
        if element.tag == "node":
            lon, lat = nodes[element.attrib["id"]]
        else:
            center = way_center(element, nodes)
            if not center:
                continue
            lon, lat = center
        devices.append({
            "id": ident,
            "kind": kind,
            "name": tags.get("name:en") or tags.get("name") or "",
            "localName": tags.get("name:zh"),
            "lat": round(lat, 7),
            "lon": round(lon, 7),
            "tags": kept_tags(tags),
        })

    kinds = {}
    for device in devices:
        kinds[device["kind"]] = kinds.get(device["kind"], 0) + 1
    print(f"{len(devices)} devices: {kinds}; {len(buildings)} wheelchair-tagged ways")

    snapshot = {
        "id": "cuhk",
        "fetchedAt": datetime.now(timezone.utc).isoformat(),
        "source": MAP_API,
        "bbox": list(BBOX),
        "attribution": "© OpenStreetMap contributors (ODbL)",
        "devices": devices,
        "buildings": buildings,
    }
    try:
        previous = json.loads(output.read_text(encoding="utf-8-sig"))
    except FileNotFoundError:
        previous = {}
    except (json.JSONDecodeError, UnicodeDecodeError) as error:
        print(f"warning: invalid JSON in {output}: {error}; rebuilding without preserved community data", file=sys.stderr)
        previous = {}
    devices.extend(device for device in previous.get("devices", []) if device.get("source") == "access5yee")
    for key in ("communitySource", "communityCheckedAt"):
        if key in previous:
            snapshot[key] = previous[key]
    output.write_text(json.dumps(snapshot, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")


if __name__ == "__main__":
    main()
