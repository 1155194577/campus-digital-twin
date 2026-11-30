"""Apply hostel findings to the CUHK campus snapshot.

Usage: python3 scripts/supplement_cuhk_hostels.py [cuhk.json]

Cross-checking the nine college websites' hostel pages (see
scripts/scrape_cuhk_hostels.py and public/data/cuhk-hostels.json) against the
OpenStreetMap snapshot shows one recategorization (C.W. Chu College's premises
are its student hostel, so it becomes a dormitory) and two college features
whose unmapped hostel blocks carry a locationNote (Morningside's Tower Block
and Wu Yee Sun's East/West Blocks). Mapped hostel buildings get a locationNote
with the official place count where one is published. The script is idempotent:
it only writes when a value changes and never touches a locationNote it did not
add.
"""
import json
import sys
from pathlib import Path

ENRICHMENTS = {
    "way/194547399": {"category": "dormitory", "locationNote": "Fully residential college: the college premises are its student hostel (official C.W. Chu College website)."},
    "way/193128663": {"locationNote": "Morningside College hostel (one of two hostels sharing 300 places; official Housing and Resident Tutors pages)."},
    "way/230185998": {"locationNote": "Fully residential college: two hostels (Maurice R. Greenberg Building and Tower Block) share 300 places; Tower Block is not separately mapped in OSM (official Housing and Resident Tutors pages)."},
    "way/194547401": {"locationNote": "The college hostels (East and West Block, 604 places in 302 twin rooms) sit on the college campus but are not separately mapped in OSM (official Hostel Introduction)."},
    "way/135021152": {"locationNote": "Chung Chi College hostel, 99 places (official Hostel Information)."},
    "way/135021155": {"locationNote": "Chung Chi College hostel, 291 places (official Hostel Information)."},
    "way/135018853": {"locationNote": "Chung Chi College hostel, 200 places (official Hostel Information)."},
    "way/135018848": {"locationNote": "Chung Chi College hostel, 108 places (official Hostel Information)."},
    "way/107139028": {"locationNote": "Chung Chi College hostel, 211 places (official Hostel Information)."},
    "way/107139029": {"locationNote": "Chung Chi College hostel, 203 places (official Hostel Information)."},
    "way/135311810": {"locationNote": "Chung Chi College hostel, 66 places (official Hostel Information)."},
    "way/135018845": {"locationNote": "Chung Chi College hostel, 111 places (official Hostel Information)."},
    "way/135313705": {"locationNote": "Chung Chi College hostel, 57 places (official Hostel Information)."},
    "way/135018852": {"locationNote": "Chung Chi College hostel, 102 places (official Hostel Information)."},
    "relation/2325105/135191899": {"locationNote": "United College hostel, 445 places (official Student Hostels page)."},
    "way/135191897": {"locationNote": "United College hostel, 228 places (official Student Hostels page)."},
    "way/135193165": {"locationNote": "United College hostel, 342 places (official Student Hostels page)."},
    "way/135193917": {"locationNote": "United College hostel, 286 places (official Student Hostels page)."},
    "way/1344748884": {"locationNote": "United College hostel, 250 places (official Student Hostels page)."},
    "way/135904508": {"locationNote": "Shaw College hostel, 576 places (official Hostel Information page)."},
    "way/135904006": {"locationNote": "Shaw College hostel (Student Hostel II Low Block); 635 places shared with Yat Sen Hall (official Hostel Information page)."},
    "way/135904004": {"locationNote": "Shaw College hostel (Student Hostel II High Block); 635 places shared with Student Hostel II Low Block (official Hostel Information page)."},
    "way/1567530041": {"locationNote": "Shaw College hostel, 300 places (official Hostel Information page)."},
    "way/174133698": {"locationNote": "S.H. Ho College hostel, 300 places (official Location and Facilities page)."},
    "way/174133703": {"locationNote": "S.H. Ho College hostel, 300 places (official Location and Facilities page)."},
    "way/194547402": {"locationNote": "Lee Woo Sing College hostel (South Block); the college provides 632 hostel places in this block and the North Block (official Residential Experience page)."},
    "way/194547400": {"locationNote": "Lee Woo Sing College hostel (North Block); the college provides 632 hostel places in this block and the Dorothy and Ti-Hua KOO Building (official Residential Experience page)."},
    "way/134408687": {"locationNote": "New Asia College hostel (male), 345 places (official Student Hostels table)."},
    "way/174133712": {"locationNote": "New Asia College hostel (female), 226 places (official Student Hostels table)."},
    "way/134409115": {"locationNote": "New Asia College hostel (co-ed), 284 places (official Student Hostels table)."},
    "way/134409111": {"locationNote": "New Asia College hostel (co-ed), 315 places (official Student Hostels table)."},
    "way/1243363293": {"locationNote": "New Asia College hostel (co-ed), 300 places (official Student Hostels table)."},
}


def main():
    path = Path(sys.argv[1] if len(sys.argv) > 1 else "public/data/cuhk.json")
    snapshot = json.loads(path.read_text())
    features = {feature["id"]: feature for feature in snapshot["features"]}

    changed = 0
    for feature_id, enrichment in ENRICHMENTS.items():
        feature = features.get(feature_id)
        if not feature:
            raise SystemExit(f"{feature_id} missing from {path}")
        updates = {}
        for key, value in enrichment.items():
            if feature.get(key) == value:
                continue
            if key == "locationNote" and feature.get("locationNote") and "official" not in feature["locationNote"]:
                print(f"  {feature_id}: keeping existing locationNote {feature['locationNote']!r}")
                continue
            updates[key] = value
        if updates:
            feature.update(updates)
            changed += 1
            print(f"  {feature_id} ({feature.get('name')}): {updates}")
        else:
            print(f"  {feature_id} ({feature.get('name')}): already up to date")

    if changed:
        path.write_text(json.dumps(snapshot, ensure_ascii=False, separators=(",", ":")))
    print(f"updated {changed} features in {path}")


if __name__ == "__main__":
    main()
