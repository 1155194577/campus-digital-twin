"""Refresh campus building heights from live OpenStreetMap tags.

Usage: python3 scripts/refresh_osm_heights.py [--campus csw|cuhk|hkstp ...] [--cache DIR] [--refresh-cache]

The prep pipelines snapshot OSM once (prepare_campuses.py) and the iB1000/DSM
supplement (prepare_csw_buildings.py) inherits those heights, so buildings
tagged with `height` or `building:levels` after the snapshot keep a storey-count
guess or the 14 m default. This script re-fetches the live OSM map for each
campus bounding box and surgically updates ONLY height provenance on existing
building features — names, geometry, roads and walk networks are untouched so
downstream supplements and audits stay valid.

Height rules mirror prepare_campuses.py: a `height` tag wins (heightEstimated
false, "Height supplied by OpenStreetMap contributors" in the UI); otherwise
`building:levels` * 3.5 m stays estimated. Features the supplement already
measured (heightSource landsd or dsm) are never downgraded. Requires no
third-party packages.
"""
import argparse
import json
import math
import sys
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from pathlib import Path
from typing import NamedTuple
from urllib.request import Request, urlopen

DATA = Path(__file__).resolve().parents[1] / "public" / "data"
API = "https://api.openstreetmap.org/api/0.6/map?bbox={west},{south},{east},{north}"
USER_AGENT = "campus-atlas/1.0 (building heights refresh; https://github.com/1155194577/campus-digital-twin)"
STOREY_HEIGHT = 3.5
MEASURED_SOURCES = {"landsd", "dsm"}
CAMPUSES = {
    "csw": (114.136, 22.331, 114.158, 22.344),
    "cuhk": (114.198, 22.410, 114.21515, 22.42845),
    "hkstp": (114.205, 22.421, 114.216, 22.431),
}


def osm_tags(element):
    return {tag.attrib["k"]: tag.attrib["v"] for tag in element.findall("tag")}


def positive_number(value):
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) and number > 0 else None


class HeightTags(NamedTuple):
    height: float | None
    levels: float | None
    version: int
    timestamp: str

    def is_newer_than(self, other):
        if self.version and other.version and self.version != other.version:
            return self.version > other.version
        return self.timestamp > other.timestamp


def tagged_heights(root):
    """Map OSM element ids ("way/123", "relation/123") to height tags and revisions."""
    heights = {}
    for kind in ("way", "relation"):
        for element in root.findall(kind):
            tags = osm_tags(element)
            if tags.get("building") in (None, "no"):
                continue
            height = positive_number(tags.get("height", "").replace(" m", ""))
            levels = positive_number(tags.get("building:levels"))
            heights[f"{kind}/{element.attrib['id']}"] = HeightTags(
                height, levels, int(element.get("version", "0")), element.get("timestamp", ""))
    return heights


def feature_osm_key(feature_id):
    """Feature ids look like "way/123" or "relation/123/456" (outer way)."""
    parts = feature_id.split("/")
    if parts[0] == "relation":
        return "relation/" + parts[1]
    return feature_id if len(parts) == 2 else None


def candidate_height(height, levels):
    """Same derivation as prepare_campuses.py add()."""
    if height is not None:
        return max(2.0, min(height, 180.0)), False
    if levels is not None:
        return max(2.0, min(float(levels) * STOREY_HEIGHT, 180.0)), True
    return None, None


def load_tagged_heights(campus_id, cache_dir=None, refresh_cache=False):
    west, south, east, north = CAMPUSES[campus_id]
    cache = Path(cache_dir) / f"{campus_id}.osm" if cache_dir else None
    if cache and cache.exists() and not refresh_cache:
        return tagged_heights(ET.fromstring(cache.read_bytes()))
    request = Request(API.format(west=west, south=south, east=east, north=north), headers={"User-Agent": USER_AGENT})
    with urlopen(request, timeout=120) as response:
        xml = response.read()
    tags = tagged_heights(ET.fromstring(xml))
    if cache:
        cache.parent.mkdir(parents=True, exist_ok=True)
        cache.write_bytes(xml)
    return tags


def refresh(path, campus, live):
    report = {"taggedGained": 0, "levelsGained": 0, "levelsUpdated": 0, "heightsUpdated": 0, "skippedMeasured": 0}
    for feature in campus["features"]:
        if feature["kind"] != "building":
            continue
        tags = live.get(feature_osm_key(feature["id"]))
        if tags is None or (tags.height is None and tags.levels is None):
            continue
        if feature.get("heightSource") in MEASURED_SOURCES:
            report["skippedMeasured"] += 1
            continue
        levels = tags.levels
        new_height, estimated = candidate_height(tags.height, levels)
        was_estimated = feature["heightEstimated"]
        if new_height is not None and (was_estimated or not estimated):
            if was_estimated and not estimated or new_height != feature["height"] or feature.get("heightSource") == "default":
                feature["height"] = new_height
                feature["heightEstimated"] = estimated
                feature.pop("heightSource", None)
                report["taggedGained" if was_estimated and not estimated else "heightsUpdated"] += 1
        old_levels = positive_number(feature.get("levels"))
        if levels is not None and old_levels != levels:
            feature["levels"] = str(int(levels)) if levels.is_integer() else str(levels)
            report["levelsGained" if old_levels is None else "levelsUpdated"] += 1
    if not any(count for key, count in report.items() if key != "skippedMeasured"):
        return report
    campus["fetchedAt"] = datetime.now(timezone.utc).isoformat()
    path.write_text(json.dumps(campus, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--campus", nargs="+", choices=sorted(CAMPUSES), default=list(CAMPUSES),
                        help="campus extracts to fetch; shared buildings are also updated in other snapshots")
    parser.add_argument("--cache", help="reuse existing OSM XML in this directory, or save it if missing")
    parser.add_argument("--refresh-cache", action="store_true", help="re-fetch OSM XML instead of reusing cached files")
    args = parser.parse_args()
    paths = {campus_id: DATA / f"{campus_id}.json" for campus_id in CAMPUSES}
    campuses = {campus_id: json.loads(path.read_text(encoding="utf-8")) for campus_id, path in paths.items()}
    live = {}
    for campus_id in args.campus:
        tags = load_tagged_heights(campus_id, cache_dir=args.cache, refresh_cache=args.refresh_cache)
        for feature in campuses[campus_id]["features"]:
            if feature["kind"] == "building":
                key = feature_osm_key(feature["id"])
                if key in tags and (key not in live or tags[key].is_newer_than(live[key])):
                    live[key] = tags[key]
    for campus_id, campus in campuses.items():
        report = refresh(paths[campus_id], campus, live)
        if campus_id in args.campus or any(report.values()):
            print(campus_id, json.dumps(report))


if __name__ == "__main__":
    sys.exit(main())
