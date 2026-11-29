"""Scrape the indoor map of MTR University Station from the Lands Department 3D Indoor MTR Station Map.

Usage: python3 scripts/scrape_mtr_indoor.py [output.json]

The Lands Department publishes indoor maps for every MTR station through the
CSDI "3D Indoor MTR Station Map" WFS services, documented at
https://portal.csdi.gov.hk/csdi-webpage/apidoc/3d-indoor-mtr-station-map.
This script:
  1. resolves the venue id of University Station (Sha Tin) from the
     mtr_venue_polygon service, falling back to the recorded id;
  2. downloads the five per-venue feature services (levels, units, openings,
     amenities, occupants) limited to that venue with a cql_filter;
  3. slims each feature to the properties the campus twin renders and writes
     a single attributed snapshot file.

The result is a static snapshot, not live data. Indoor geometry and labels
are "Map from Lands Department", (c) Government of the Hong Kong SAR, and
redistribution must follow the CSDI terms (https://portal.csdi.gov.hk/
csdi-webpage/doc/TNC). See DATA-LICENSE.md.
"""
import json
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

WFS = "https://mapapi.hkmapservice.gov.hk/ogc/wfs/indoor/{feature}"
VENUE_NAME = "University Station"
FALLBACK_VENUE_ID = "915de180-af75-4fac-a3a6-b8371cf18015"
FEATURE_SERVICES = (
    "mtr_level_polygon",
    "mtr_unit_polygon",
    "mtr_opening_line",
    "mtr_amenity_point",
    "mtr_occupant_point",
)
DEFAULT_OUTPUT = Path("public/data/cuhk-mtr-indoor.json")

USER_AGENT = (
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/124.0 Safari/537.36"
)

KIND_BY_LAYER = {
    "mtr_level_polygon": "floor",
    "mtr_unit_polygon": "unit",
    "mtr_opening_line": "gate",
    "mtr_amenity_point": "place",
    "mtr_occupant_point": "place",
}

COMMON_PROPS = {
    "venue_id": "ref:venue",
    "building_id": "ref:building",
    "building_name_en": "building",
    "level_id": "ref:level",
    "level_ordinal": "ordinal",
    "level_name_en": "level",
    "level_short_name_en": "levelShort",
    "level_z_value": "levelZ",
}

PROPS_BY_LAYER = {
    "mtr_level_polygon": {
        "level_id": "id",
        "level_name_en": "name",
        "level_name_zh": "localName",
        "level_category": "category",
        "level_outdoor": "outdoor",
    },
    "mtr_unit_polygon": {
        "unit_id": "id",
        "unit_name_en": "name",
        "unit_name_zh": "localName",
        "unit_category": "category",
        "unit_accessibility": "accessibility",
        "unit_unitnumbername": "unitNumber",
    },
    "mtr_opening_line": {
        "opening_id": "id",
        "opening_name": "name",
        "opening_category": "category",
        "opening_accessibility": "accessibility",
        "opening_door_type": "doorType",
        "opening_door_automatic": "doorAutomatic",
    },
    "mtr_amenity_point": {
        "amenity_id": "id",
        "amenity_name_en": "name",
        "amenity_name_zh": "localName",
        "amenity_category": "category",
        "amenity_accessibility": "accessibility",
        "amenity_hours": "hours",
        "unit_id": "ref:unit",
    },
    "mtr_occupant_point": {
        "occupant_id": "id",
        "occupant_name_en": "name",
        "occupant_name_zh": "localName",
        "occupant_category": "category",
        "occupant_hours": "hours",
        "occupant_phone": "phone",
        "occupant_website": "website",
        "unit_id": "ref:unit",
    },
}


class HttpError(RuntimeError):
    pass


def http_json(url):
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            return json.loads(response.read())
    except urllib.error.HTTPError as exc:
        raise HttpError(f"{exc.code} {url}: {exc.read()[:200]!r}") from exc


def wfs_url(feature, venue_id=None):
    params = {
        "service": "WFS",
        "version": "1.1.0",
        "request": "GetFeature",
        "outputFormat": "application/json",
    }
    if venue_id:
        params["cql_filter"] = f"venue_id='{venue_id}'"
    return f"{WFS.format(feature=feature)}?{urllib.parse.urlencode(params)}"


def resolve_venue_id():
    payload = http_json(wfs_url("mtr_venue_polygon"))
    for feature in payload.get("features", []):
        props = feature.get("properties", {})
        if props.get("venue_name_en") == VENUE_NAME:
            return props["venue_id"], props
    return FALLBACK_VENUE_ID, {}


def slim_properties(layer, props):
    mapping = {**COMMON_PROPS, **PROPS_BY_LAYER[layer]}
    slimmed = {"kind": KIND_BY_LAYER[layer], "layer": layer}
    for source, target in mapping.items():
        value = props.get(source)
        if value in (None, ""):
            continue
        slimmed[target] = value
    return slimmed


def collect_features(layer, venue_id):
    payload = http_json(wfs_url(layer, venue_id))
    features = []
    for feature in payload.get("features", []):
        features.append({
            "type": "Feature",
            "properties": slim_properties(layer, feature.get("properties", {})),
            "geometry": feature.get("geometry"),
        })
    return features


def main():
    output = Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_OUTPUT
    venue_id, venue_props = resolve_venue_id()
    print(f"venue {VENUE_NAME}: {venue_id}")

    features = []
    for layer in FEATURE_SERVICES:
        collected = collect_features(layer, venue_id)
        print(f"  {layer}: {len(collected)} features")
        features.extend(collected)

    snapshot = {
        "id": "cuhk-mtr-indoor",
        "fetchedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "snapshot": "static snapshot retrieved by scripts/scrape_mtr_indoor.py",
        "attribution": (
            "Indoor map data from the Lands Department 3D Indoor MTR Station Map, "
            "CSDI Portal. Map from Lands Department, (c) Government of the Hong Kong "
            "SAR, https://portal.csdi.gov.hk/csdi-webpage/doc/TNC"
        ),
        "sources": [
            "https://portal.csdi.gov.hk/csdi-webpage/apidoc/3d-indoor-mtr-station-map",
            "https://mapapi.hkmapservice.gov.hk/ogc/wfs/indoor/mtr_venue_polygon",
        ],
        "venue": {
            "id": venue_id,
            "name": venue_props.get("venue_name_en", VENUE_NAME),
            "localName": venue_props.get("venue_name_zh", ""),
            "bbox": venue_props.get("bbox"),
        },
        "features": features,
    }
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(
        json.dumps(snapshot, ensure_ascii=False, separators=(",", ":")) + "\n",
        encoding="utf-8",
    )
    print(f"wrote {output} ({len(features)} features)")


if __name__ == "__main__":
    main()
