"""Scrape Transport Department traffic CCTV camera locations for the CUHK/HKSTP region.

Usage: python3 scripts/scrape_td_cctv.py [--verify] [output.json]

Downloads the "Traffic snapshot images" camera-location lists published by the
Hong Kong Transport Department on DATA.GOV.HK. The lists are UTF-16 encoded,
tab-separated CSV files in English and Traditional Chinese; rows are joined on
the camera key. Cameras within a 0.005 degree (~500 m) buffer of the union of
the CUHK and HKSTP campus bounding boxes (the same boxes as
scripts/scrape_bus_stops.py) are kept, so the layer covers the approach roads
of both campuses: Tolo Highway, the Ma Liu Shui interchange, Tai Po Road and
Tate's Cairn Highway near Hyatt Regency.

The snapshot only stores camera locations and metadata. The live 320x240 JPEG
snapshots are fetched by the browser directly from
https://tdcctv.data.one.gov.hk/<KEY>.JPG and refresh roughly every two
minutes. With --verify each camera image URL is fetched once to confirm the
camera is currently disseminating images.

Data source: Transport Department, DATA.GOV.HK. See DATA-LICENSE.md.
"""
import csv
import io
import json
import re
import sys
import time
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

CAMPUSES = {
    "cuhk": (114.198, 22.410, 114.21515, 22.42845),
    "hkstp": (114.205, 22.421, 114.216, 22.431),
}
MARGIN = 0.005
LOCATIONS_EN = "https://static.data.gov.hk/td/traffic-snapshot-images/code/Traffic_Camera_Locations_En.csv"
LOCATIONS_TC = "https://static.data.gov.hk/td/traffic-snapshot-images/code/Traffic_Camera_Locations_Tc.csv"
IMAGE_URL = "https://tdcctv.data.one.gov.hk/{key}.JPG"
USER_AGENT = "campus-digital-twin/1.0 (github.com/1155194577/campus-digital-twin)"
RETRIES = 3
DIRECTION = re.compile(r"\s*-\s*(North|South|East|West)bound(\s*\(\d+\))?\s*$")
DIRECTION_ZH = re.compile(r"\s*-\s*[東南西北]行(\s*\(\d+\))?\s*$")
KEY_SUFFIX = re.compile(r"\s*\[[A-Z0-9]+\]\s*$")


class HttpError(RuntimeError):
    pass


def fetch(url):
    last_error = None
    for attempt in range(RETRIES):
        try:
            request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(request, timeout=120) as response:
                return response.read()
        except Exception as error:
            last_error = error
            time.sleep(2 * (attempt + 1))
    raise RuntimeError(f"failed to fetch {url}: {last_error}")


def parse_locations(url):
    text = fetch(url).decode("utf-16")
    reader = csv.reader(io.StringIO(text), delimiter="\t")
    rows = list(reader)
    header = [name.lstrip("\ufeff") for name in rows[0]]
    cameras = {}
    for row in rows[1:]:
        if len(row) != len(header):
            continue
        record = dict(zip(header, row))
        cameras[record["key"].strip()] = record
    return cameras


def clean_name(description, key):
    name = KEY_SUFFIX.sub("", fix_typos(description))
    name = DIRECTION.sub("", name)
    name = DIRECTION_ZH.sub("", name)
    return name.strip() or key


def direction_of(description):
    match = DIRECTION.search(KEY_SUFFIX.sub("", fix_typos(description)))
    return f"{match.group(1)}bound" if match else None


def fix_typos(description):
    "Two upstream descriptions misspell 'Southbound' as 'Souhtbound'."
    return description.replace("Souhtbound", "Southbound")


def main():
    args = [arg for arg in sys.argv[1:] if arg != "--verify"]
    verify = "--verify" in sys.argv[1:]
    output = Path(args[0]) if args else Path(__file__).resolve().parent.parent / "public/data/td-cctv.json"

    english = parse_locations(LOCATIONS_EN)
    chinese = parse_locations(LOCATIONS_TC)
    west = min(bbox[0] for bbox in CAMPUSES.values()) - MARGIN
    south = min(bbox[1] for bbox in CAMPUSES.values()) - MARGIN
    east = max(bbox[2] for bbox in CAMPUSES.values()) + MARGIN
    north = max(bbox[3] for bbox in CAMPUSES.values()) + MARGIN

    cameras = []
    for key, record in sorted(english.items()):
        try:
            lat = float(record["latitude"])
            lon = float(record["longitude"])
        except (KeyError, ValueError):
            continue
        if not (south <= lat <= north and west <= lon <= east):
            continue
        description = record["description"].strip()
        local = chinese.get(key, {}).get("description", "").strip()
        cameras.append({
            "id": key,
            "name": clean_name(description, key),
            "localName": clean_name(local, key) if local else None,
            "district": record["district"].strip(),
            "direction": direction_of(description),
            "lat": lat,
            "lon": lon,
            "url": IMAGE_URL.format(key=key),
        })

    if not cameras:
        raise SystemExit("no cameras matched the campus region")

    if verify:
        for camera in cameras:
            try:
                with urllib.request.urlopen(urllib.request.Request(camera["url"], headers={"User-Agent": USER_AGENT}), timeout=30) as response:
                    status = response.status
            except Exception as error:
                status = f"unreachable ({error})"
            print(f"{camera['id']}: {status}")

    snapshot = {
        "id": "td-cctv",
        "campusIds": sorted(CAMPUSES),
        "fetchedAt": datetime.now(timezone.utc).isoformat(),
        "source": LOCATIONS_EN.rsplit("/", 1)[0] + "/",
        "bbox": [round(west, 6), round(south, 6), round(east, 6), round(north, 6)],
        "attribution": "Transport Department, DATA.GOV.HK",
        "cameras": cameras,
    }
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(snapshot, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"wrote {len(cameras)} cameras to {output}")


if __name__ == "__main__":
    main()
