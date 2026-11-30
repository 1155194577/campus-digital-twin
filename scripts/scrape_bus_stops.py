"""Scrape bus stops and bus stations for a campus from the OpenStreetMap map API.

Usage: python3 scripts/scrape_bus_stops.py <campus> [output.json]

Campuses: cuhk, hkstp. Each campus uses the same WGS84 bbox as
scripts/prepare_campuses.py (documented in README.md) and fetches the
OpenStreetMap map API for that area. The script extracts:
  - bus stations and interchanges (amenity=bus_station, or
    public_transport=station with bus=yes/designated),
  - bus stop platforms (public_transport=platform or highway=bus_stop
    serving buses).
Route references are split into lists, English and Chinese names use the
name:en/name:zh tags when mapped, and a small set of descriptive tags
(shelter, bench, tactile_paving, operator, network, ...) is kept so the app
can describe each stop. Way platforms resolve to their member-node average.

The result is a static snapshot, not live data. (c) OpenStreetMap
contributors, ODbL; see DATA-LICENSE.md.
"""
import json
import sys
import time
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
import xml.etree.ElementTree as ET

CAMPUSES = {
    "cuhk": (114.198, 22.410, 114.21515, 22.42845),
    "hkstp": (114.205, 22.421, 114.216, 22.431),
    "csw": (114.136, 22.331, 114.158, 22.344),
}
MAP_API = "https://api.openstreetmap.org/api/0.6/map?bbox={bbox}"
USER_AGENT = "campus-digital-twin/1.0 (github.com/1155194577/campus-digital-twin)"
RETRIES = 3

KEPT_TAGS = (
    "highway", "public_transport", "bus", "network", "operator", "shelter", "bench",
    "bin", "covered", "lit", "tactile_paving", "wheelchair", "local_ref", "minibus", "taxi",
    "ref:hkbus", "ref:kmb", "ref:ctb", "ref:nlb", "ref:lwb",
)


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


def element_kind(tags):
    if tags.get("amenity") == "bus_station":
        return "station"
    if tags.get("public_transport") == "station" and tags.get("bus") in ("yes", "designated"):
        return "station"
    if tags.get("public_transport") == "platform" and tags.get("bus") in ("yes", "designated"):
        return "stop"
    if tags.get("highway") == "bus_stop" and tags.get("bus") in (None, "yes", "designated"):
        return "stop"
    return None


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


def stop_record(element, tags, kind, center):
    lat, lon = center
    routes = tags.get("route_ref")
    return {
        "id": f"{element.tag}/{element.attrib['id']}",
        "kind": kind,
        "name": tags.get("name:en") or tags.get("name") or "",
        "localName": tags.get("name:zh") or "",
        "lat": round(lat, 7),
        "lon": round(lon, 7),
        **({"routes": routes.split(";")} if routes else {}),
        "tags": {key: tags[key] for key in KEPT_TAGS if key in tags},
    }


def main():
    if len(sys.argv) < 2 or sys.argv[1] not in CAMPUSES:
        raise SystemExit(f"usage: scrape_bus_stops.py <{'|'.join(CAMPUSES)}> [output.json]")
    campus_id = sys.argv[1]
    bbox = CAMPUSES[campus_id]
    output = Path(sys.argv[2]) if len(sys.argv) > 2 else Path(f"public/data/{campus_id}-bus.json")
    source = MAP_API.format(bbox=",".join(str(value) for value in bbox))

    root = ET.fromstring(fetch(source))
    nodes = {node.attrib["id"]: node for node in root.findall("node")}
    stops = []
    for element in list(root.findall("node")) + list(root.findall("way")):
        tags = osm_tags(element)
        kind = element_kind(tags)
        if not kind:
            continue
        center = center_of(element, nodes)
        if center is None:
            continue
        stops.append(stop_record(element, tags, kind, center))
    stops.sort(key=lambda stop: (stop["kind"] != "station", stop["name"], stop["id"]))

    snapshot = {
        "id": f"{campus_id}-bus",
        "campusId": campus_id,
        "fetchedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "source": source,
        "bbox": list(bbox),
        "attribution": "© OpenStreetMap contributors (ODbL), https://www.openstreetmap.org/copyright",
        "stops": stops,
    }
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(
        json.dumps(snapshot, ensure_ascii=False, separators=(",", ":")) + "\n",
        encoding="utf-8",
    )
    stations = sum(1 for stop in stops if stop["kind"] == "station")
    print(f"wrote {output}: {len(stops)} stops ({stations} stations, {len(stops) - stations} platforms)")


if __name__ == "__main__":
    main()
