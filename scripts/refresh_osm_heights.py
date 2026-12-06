"""Refresh campus building heights from live OpenStreetMap tags.

Usage: python3 scripts/refresh_osm_heights.py [--campus csw|cuhk|hkstp ...] [--cache DIR]

Prep prep pipelines snapshot OSM once (prepare_campuses.py) and the iB1000/DSM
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
import sys
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from pathlib import Path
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


def tagged_heights(root):
    """Map OSM element ids ("way/123", "relation/123") to height tags."""
    heights = {}
    for kind in ("way", "relation"):
        for element in root.findall(kind):
            tags = osm_tags(element)
            if tags.get("building") in (None, "no"):
                continue
            try:
                height = float(tags.get("height", "").replace(" m", ""))
            except ValueError:
                height = None
            levels = tags.get("building:levels")
            try:
                levels = float(levels) if levels and 0 < float(levels) < 200 else None
            except ValueError:
                levels = None
            if height is not None or levels is not None:
                heights[f"{kind}/{element.attrib['id']}"] = (height, levels)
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


def refresh(campus_id, bounds, cache_dir=None):
    west, south, east, north = bounds
    cache = Path(cache_dir) / f"{campus_id}.osm" if cache_dir else None
    if cache and cache.exists():
        xml = cache.read_bytes()
    else:
        request = Request(API.format(west=west, south=south, east=east, north=north), headers={"User-Agent": USER_AGENT})
        with urlopen(request, timeout=120) as response:
            xml = response.read()
        if cache:
            cache.parent.mkdir(parents=True, exist_ok=True)
            cache.write_bytes(xml)
    live = tagged_heights(ET.fromstring(xml))

    path = DATA / f"{campus_id}.json"
    campus = json.loads(path.read_text())
    report = {"taggedGained": 0, "levelsGained": 0, "heightsUpdated": 0, "skippedMeasured": 0}
    for feature in campus["features"]:
        if feature["kind"] != "building":
            continue
        tags = live.get(feature_osm_key(feature["id"]))
        if tags is None:
            continue
        if feature.get("heightSource") in MEASURED_SOURCES:
            report["skippedMeasured"] += 1
            continue
        height, levels = tags
        new_height, estimated = candidate_height(height, levels)
        if new_height is None:
            continue
        old_height = feature["height"]
        if not feature["heightEstimated"]:
            if abs(new_height - old_height) > .1:
                feature["height"] = round(new_height, 2)
                report["heightsUpdated"] += 1
        elif not estimated:
            feature["height"] = round(new_height, 2)
            feature["heightEstimated"] = False
            report["taggedGained"] += 1
        elif abs(new_height - old_height) > .1:
            feature["height"] = round(new_height, 2)
            report["heightsUpdated"] += 1
        new_levels = None if levels is None else str(int(levels)) if levels.is_integer() else str(levels)
        if new_levels and feature.get("levels") != new_levels:
            if not feature.get("levels"):
                report["levelsGained"] += 1
            feature["levels"] = new_levels
    if not any(report.values()):
        return report
    campus["fetchedAt"] = datetime.now(timezone.utc).isoformat()
    path.write_text(json.dumps(campus, ensure_ascii=False, separators=(",", ":")))
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--campus", nargs="+", choices=sorted(CAMPUSES), default=["csw", "cuhk", "hkstp"])
    parser.add_argument("--cache", help="directory to cache the fetched OSM XML")
    args = parser.parse_args()
    for campus_id in args.campus:
        report = refresh(campus_id, CAMPUSES[campus_id], cache_dir=args.cache)
        print(campus_id, json.dumps(report))


if __name__ == "__main__":
    sys.exit(main())
