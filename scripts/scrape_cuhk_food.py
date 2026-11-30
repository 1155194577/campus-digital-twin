"""Scrape canteens, restaurants, cafés and other food places for a campus
from the OpenStreetMap map API.

Usage: python3 scripts/scrape_cuhk_food.py <campus> [output.json]

Campuses: cuhk, hkstp. Each campus uses the same WGS84 bbox as
scripts/prepare_campuses.py (documented in README.md) and fetches the
OpenStreetMap map API for that area. The script extracts mapped food and
drink amenities: restaurants, fast food, cafés, food courts, bars, pubs
and ice cream parlours.

Most CUHK canteens are mapped with a single combined name tag in the
"中文 English" form (for example "新亞書院學生餐廳 New Asia College Student
Canteen"). The script prefers the name:en/name:zh tags when present and
otherwise splits the combined name at the Chinese/Latin boundary.
A small set of descriptive tags (cuisine, takeaway, outdoor_seating,
operator, brand, wheelchair, opening_hours, ...) is kept so the app can
describe each place. Ways resolve to their member-node average.

The result is a static snapshot, not live data. (c) OpenStreetMap
contributors, ODbL; see DATA-LICENSE.md.
"""
import json
import re
import sys
import time
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
import xml.etree.ElementTree as ET

CAMPUSES = {
    "cuhk": (114.198, 22.410, 114.21515, 22.42845),
    "hkstp": (114.205, 22.421, 114.216, 22.431),
}
MAP_API = "https://api.openstreetmap.org/api/0.6/map?bbox={bbox}"
USER_AGENT = "campus-digital-twin/1.0 (github.com/1155194577/campus-digital-twin)"
RETRIES = 3

FOOD_AMENITIES = ("restaurant", "fast_food", "cafe", "food_court", "bar", "pub", "ice_cream")
KEPT_TAGS = (
    "cuisine", "takeaway", "outdoor_seating", "indoor", "level", "operator", "brand",
    "wheelchair", "opening_hours", "internet_access", "smoking", "capacity",
)

COMBINED_NAME = re.compile(r"^([^\x00-\x7f]+)\s*(.*)$")


class HttpError(RuntimeError):
    pass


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


def center_of(element, nodes):
    latitudes, longitudes = [], []
    if element.tag == "node":
        latitudes.append(float(element.attrib["lat"]))
        longitudes.append(float(element.attrib["lon"]))
    else:
        for node_ref in element.findall("nd"):
            node = nodes.get(node_ref.attrib["ref"])
            if node is None:
                continue
            latitudes.append(float(node.attrib["lat"]))
            longitudes.append(float(node.attrib["lon"]))
    if not latitudes:
        return None
    return sum(latitudes) / len(latitudes), sum(longitudes) / len(longitudes)


def split_name(tags):
    combined = tags.get("name", "")
    if tags.get("name:en"):
        return tags["name:en"], tags.get("name:zh", "")
    if tags.get("name:zh"):
        return tags["name:zh"], ""
    match = COMBINED_NAME.match(combined)
    if not match:
        return combined, ""
    chinese, rest = match.group(1).strip(), match.group(2).strip()
    if not rest:
        return combined, ""
    return rest, chinese


def place_record(element, tags, center):
    lat, lon = center
    name, local_name = split_name(tags)
    return {
        "id": f"{element.tag}/{element.attrib['id']}",
        "kind": tags["amenity"],
        "name": name,
        **({"localName": local_name} if local_name else {}),
        "lat": round(lat, 7),
        "lon": round(lon, 7),
        "tags": {key: tags[key] for key in KEPT_TAGS if key in tags},
    }


def main():
    if len(sys.argv) < 2 or sys.argv[1] not in CAMPUSES:
        raise SystemExit(f"usage: scrape_cuhk_food.py <{'|'.join(CAMPUSES)}> [output.json]")
    campus_id = sys.argv[1]
    bbox = CAMPUSES[campus_id]
    output = Path(sys.argv[2]) if len(sys.argv) > 2 else Path(f"public/data/{campus_id}-food.json")
    source = MAP_API.format(bbox=",".join(str(value) for value in bbox))

    root = ET.fromstring(fetch(source))
    nodes = {node.attrib["id"]: node for node in root.findall("node")}
    places = []
    for element in list(root.findall("node")) + list(root.findall("way")):
        tags = osm_tags(element)
        if tags.get("amenity") not in FOOD_AMENITIES:
            continue
        center = center_of(element, nodes)
        if center is None:
            continue
        places.append(place_record(element, tags, center))
    places.sort(key=lambda place: (place["name"], place["id"]))

    snapshot = {
        "id": f"{campus_id}-food",
        "campusId": campus_id,
        "fetchedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "source": source,
        "bbox": list(bbox),
        "attribution": "© OpenStreetMap contributors (ODbL), https://www.openstreetmap.org/copyright",
        "places": places,
    }
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(
        json.dumps(snapshot, ensure_ascii=False, separators=(",", ":")) + "\n",
        encoding="utf-8",
    )
    kinds = {}
    for place in places:
        kinds[place["kind"]] = kinds.get(place["kind"], 0) + 1
    summary = ", ".join(f"{kind}: {count}" for kind, count in sorted(kinds.items(), key=lambda item: -item[1]))
    print(f"wrote {output}: {len(places)} places ({summary})")


if __name__ == "__main__":
    main()
