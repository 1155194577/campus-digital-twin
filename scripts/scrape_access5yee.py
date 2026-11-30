"""Merge Access5yee community accessibility reports into the CUHK snapshot.

Usage: python3 scripts/scrape_access5yee.py [accessibility.json]

Access5yee (伍易上斜, https://fypwys.web.app/) is a CUHK Wu Yee Sun College
student project that collects barrier-free facility reports (ramps, lifts,
escalators) with working/broken status from the public. This script reads its
publicly readable Firestore `facilities` collection (the web API key is
extracted from the site itself at runtime, never stored here), keeps entries
inside the CUHK snapshot bbox, normalises swapped coordinate pairs, folds
duplicate re-reports to the latest one, and appends them to
public/data/cuhk-accessibility.json as community devices.

Community devices carry `source: "access5yee"` plus `status`, `note` and
`reportedAt` audit fields; OSM-derived devices are never modified. Factual
facility reports; see DATA-LICENSE.md.
"""
import json
import re
import sys
import time
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import quote, urlsplit

SITE = "https://fypwys.web.app/"
FIRESTORE = "https://firestore.googleapis.com/v1/projects/fypwys/databases/(default)/documents/facilities?pageSize=200&key="
BBOX = (114.198, 22.410, 114.21515, 22.42845)
KIND_MAP = {"ramp": "ramp", "elevator": "lift", "lift": "lift", "escalator": "escalator", "moving_walkway": "walkway"}
STATUS_MAP = {"working": "working", "broken": "broken"}


def fetch(url: str, retries: int = 3) -> bytes:
    last_error = None
    for attempt in range(retries):
        try:
            request = urllib.request.Request(url, headers={"User-Agent": "campus-digital-twin/1.0"})
            with urllib.request.urlopen(request, timeout=30) as response:
                return response.read()
        except Exception as error:  # noqa: BLE001 - retry any transport failure
            last_error = error
            time.sleep(2 * (attempt + 1))
    raise RuntimeError(f"failed to fetch {urlsplit(url)._replace(query='', fragment='').geturl()}: {type(last_error).__name__}")


def firestore_key() -> str:
    html = fetch(SITE).decode("utf-8", "replace")
    match = re.search(r'apiKey:\s*"([^"]+)"', html)
    if not match:
        raise RuntimeError("could not find the public Firebase web API key on the Access5yee site")
    return match.group(1)


def field_value(field: dict):
    for key in ("stringValue", "doubleValue", "integerValue", "booleanValue"):
        if key in field:
            return field[key]
    return None


def parse_number(value):
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if abs(number) < 1000 else None


def in_bbox(lat: float, lon: float) -> bool:
    west, south, east, north = BBOX
    return south <= lat <= north and west <= lon <= east


def firestore_documents():
    base_url = FIRESTORE + firestore_key()
    url = base_url
    while True:
        page = json.loads(fetch(url))
        yield from page.get("documents", [])
        token = page.get("nextPageToken")
        if not token:
            return
        url = base_url + "&pageToken=" + quote(token, safe="")


def community_devices() -> list:
    merged: dict = {}
    for document in firestore_documents():
        fields = document.get("fields", {})
        name = (field_value(fields.get("name", {})) or "").strip()
        kind = KIND_MAP.get((field_value(fields.get("type", {})) or "").strip().lower())
        status = STATUS_MAP.get((field_value(fields.get("status", {})) or "").strip().lower())
        lat = parse_number(field_value(fields.get("latitude", {})))
        lon = parse_number(field_value(fields.get("longitude", {})))
        if lat is None or lon is None:
            continue
        if abs(lat) > 90:
            lat, lon = lon, lat
        if not kind or not status or not in_bbox(lat, lon):
            continue
        reported_at = (field_value(fields.get("date", {})) or "").strip()
        device = {
            "id": "access5yee/" + document.get("name", "").split("/")[-1],
            "kind": kind,
            "name": name,
            "lat": round(lat, 7),
            "lon": round(lon, 7),
            "tags": {},
            "status": status,
            "note": (field_value(fields.get("description", {})) or "").strip(),
            "reportedAt": reported_at,
            "source": "access5yee",
        }
        key = (name, device["lat"], device["lon"], kind)
        previous = merged.get(key)
        if previous is None or reported_at > previous["reportedAt"]:
            merged[key] = device
    return sorted(merged.values(), key=lambda device: device["id"])


def main() -> None:
    path = Path(sys.argv[1] if len(sys.argv) > 1 else "public/data/cuhk-accessibility.json")
    snapshot = json.loads(path.read_text(encoding="utf-8"))
    devices = [device for device in snapshot["devices"] if device.get("source") != "access5yee"]
    additions = community_devices()
    devices.extend(additions)
    devices.sort(key=lambda device: (device["kind"], device["id"]))
    snapshot["devices"] = devices
    snapshot["communitySource"] = "Access5yee 伍易上斜 community facility reports (https://fypwys.web.app/)"
    snapshot["communityCheckedAt"] = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    path.write_text(json.dumps(snapshot, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"merged {len(additions)} Access5yee community devices into {len(devices)} total")


if __name__ == "__main__":
    main()
