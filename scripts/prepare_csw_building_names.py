"""Resolve CSW building labels from CSDI and OpenStreetMap (see DATA-LICENSE.md)."""

from collections import Counter
import csv
import json
import math
import re
import subprocess
import unicodedata
from urllib.parse import urlencode
import xml.etree.ElementTree as ET

from prepare_campuses import CAMPUSES, osm_tags
from supplement_cuhk_names import WFS

PLACEHOLDER = re.compile(r"(?:mapped building|building|unnamed|unknown|none|null|n/?a|yes|no|tower|podium|block|structure|(?:way|node|relation|landsd)[ /:#-]*[\d/]+|\d+)", re.I)
HAN = r"\u3400-\u9fff"
ACRONYMS = {"BOC", "CSW", "HK", "IVE", "KMB", "MTR", "PCCW", "SKH", "TST", "YMCA"}
TYPES = {
    "apartments": "Apartment building", "bridge": "Footbridge", "commercial": "Commercial building",
    "construction": "Building under construction", "dormitory": "Dormitory", "dressing_room": "Changing rooms",
    "garage": "Garage", "hospital": "Hospital building", "house": "House", "industrial": "Industrial building",
    "parking": "Car park", "place_of_worship": "Place of worship", "podium": "Podium", "public": "Public building",
    "residential": "Residential building", "retail": "Retail building", "roof": "Covered structure",
    "school": "School building", "service": "Service building", "shelter": "Shelter", "toilets": "Public toilets",
}
OFFICIAL_TYPES = {"Tower": "Building block", "Podium": "Podium", "Open-sided Structure": "Covered structure",
                  "Temporary Structure": "Temporary structure"}


def clean(value):
    value = unicodedata.normalize("NFKC", value or "")
    value = "".join(c for c in value if unicodedata.category(c) not in {"Cc", "Cf"} or c.isspace())
    value = " ".join(value.split()).strip(" .,:;/-–—|_")
    value = re.sub(r"(\() +| +(\))", r"\1\2", value)
    if not value or re.search(r"[\ufffdÃÂ]|â[€€™]", value) or PLACEHOLDER.fullmatch(value):
        return ""
    words = value.split()
    halfway = len(words) // 2
    if halfway and len(words) % 2 == 0 and " ".join(words[:halfway]).casefold() == " ".join(words[halfway:]).casefold():
        value = " ".join(words[:halfway])
    if re.fullmatch(r"[A-Z]{2,5}", value) and value not in ACRONYMS:
        return ""
    if value.isupper():
        value = re.sub(r"[A-Z]+(?:'[A-Z]+)?", lambda m: m[0] if m[0] in ACRONYMS or re.fullmatch(r"[IVX]{1,4}", m[0])
                       or (m.end() < len(value) and value[m.end()].isdigit()) else m[0].capitalize(), value)
    return value


def clean_names(name, local=""):
    name, local = clean(name), clean(local)
    bilingual = re.fullmatch(rf"([{HAN}]+)[\s/|·:–—-]+([A-Za-z].*)", name)
    if bilingual:
        local = local or bilingual[1]
        name = bilingual[2]
    if not name:
        name, local = local, ""
    return name, "" if local == name else local


def cached_source(cache, filename, url, timeout):
    path = cache / filename if cache else None
    if path and path.exists():
        return path.read_bytes()
    data = subprocess.check_output(["curl", "--fail", "--silent", "--show-error", "--location", "--max-time", str(timeout), url])
    if path:
        path.write_bytes(data)
    return data


def source_data(cache):
    west, south, east, north = next(spec[3] for spec in CAMPUSES if spec[0] == "csw")
    query = urlencode({"service": "wfs", "version": "2.0.0", "request": "GetFeature", "typeNames": "csdi:Building",
                       "bbox": f"{south},{west},{north},{east}", "srsName": "urn:ogc:def:crs:EPSG::4326", "outputFormat": "GEOJSON"})
    official = json.loads(cached_source(cache, "csw-names-csdi.json", f"{WFS}?{query}", 120))["features"]
    osm = ET.fromstring(cached_source(cache, "csw-names-osm.xml",
                                     f"https://api.openstreetmap.org/api/0.6/map?bbox={west},{south},{east},{north}", 90))
    return official, osm


def resolve_names(campus, buildings, official, osm):
    import numpy as np
    from shapely import make_valid
    from shapely.geometry import LineString, Point, Polygon, shape
    from shapely.ops import transform
    from shapely.strtree import STRtree

    from prepare_terrain import METRES_PER_DEGREE

    lat, lon = campus["center"]
    x_scale = METRES_PER_DEGREE * math.cos(math.radians(lat))

    def project(lng, phi):
        return ((np.asarray(lng) - lon) * x_scale, (lat - np.asarray(phi)) * METRES_PER_DEGREE)

    types, official_ids, names, polygons = {}, {}, [], []
    for feature in official:
        props = feature["properties"]
        if props["Status"] != "Active" or not feature["geometry"]:
            continue
        id = str(props["BuildingID"])
        types[id] = OFFICIAL_TYPES.get(props["BuildingBlockType"], "Building")
        name = clean_names(props["BuildingNameEN"], props["BuildingNameTC"])
        if name[0]:
            geom = make_valid(transform(project, shape(feature["geometry"])))
            if geom.area > 0:
                official_ids[id] = name
                names.append(name)
                polygons.append(geom)
    official_tree = STRtree(polygons)

    tags, addresses, address_points = {}, [], []
    for element in osm:
        data = osm_tags(element)
        if not data:
            continue
        id = f"{element.tag}/{element.attrib['id']}"
        tags[id] = data
        address = street_address(data)
        if element.tag == "node" and address:
            address_points.append(Point(*project(float(element.attrib["lon"]), float(element.attrib["lat"]))))
            addresses.append(address)
    address_tree = STRtree(address_points)

    roads = [f for f in campus["features"] if f["kind"] == "road" and clean(f["name"])
             and f["category"] not in {"motorway", "trunk"} and not f["category"].endswith("_link")]
    lines = [LineString(f["points"]) for f in roads]
    road_tree = STRtree(lines)

    output, audit = {}, []
    for building in buildings:
        id = building["id"]
        kind, osm_id, *_ = id.split("/")
        raw = tags.get(f"{kind}/{osm_id}", {})
        osm_name = clean_names(raw.get("name:en") or raw.get("name"), raw.get("name:zh-Hant") or raw.get("name:zh"))
        previous = clean_names(building["name"], building.get("localName"))
        geometry = make_valid(Polygon(building["points"], building.get("holes")))
        named = official_ids.get(osm_id) if kind == "landsd" else None
        if not named and geometry.area > 0:
            matches = []
            for i in official_tree.query(geometry, predicate="intersects"):
                area = geometry.intersection(polygons[i]).area
                overlap = area / (geometry.area + polygons[i].area - area)
                if (kind == "landsd" and area >= .65 * geometry.area) or overlap >= (.8 if osm_name[0] else .55):
                    matches.append((overlap, int(i)))
            if matches:
                named = names[max(matches)[1]]
        source = "landsd" if named else "osm"
        if named and osm_name[0]:
            # Some survey records name the whole complex; retain mapped block/exit designations.
            if re.fullmatch(r"(?:Block|Tower|Exit) [A-Z0-9]+", osm_name[0]) and not named[0].rstrip(")").endswith(osm_name[0]):
                named = (f"{named[0]} {osm_name[0]}", named[1] or osm_name[1])
            elif not re.search(rf"[{HAN}]", named[0]) and not named[1] and osm_name[1]:
                named = (named[0], osm_name[1])
            elif named[0] == osm_name[1] and not named[1]:
                named = (osm_name[0], named[0])
        if not named:
            named = osm_name
        if not named[0] and building.get("nameSource") == "landsd":
            named, source = previous, "landsd"
        if not named[0]:
            named = previous
            source = "osm"
        if not named[0]:
            address = street_address(raw)
            if not address and not geometry.is_empty:
                contained = {addresses[i] for i in address_tree.query(geometry, predicate="covers")}
                if len(contained) == 1:
                    address = contained.pop()
            if address:
                named, source = (address, ""), "OSM address"
        if not named[0]:
            label = TYPES.get(building["category"], types.get(osm_id, "Building") if kind == "landsd" else "Building")
            point = geometry.representative_point() if not geometry.is_empty else Point(*project(building["lon"], building["lat"]))
            nearby = clean(roads[road_tree.nearest(point)]["name"])
            named, source = (f"{label} near {nearby}", ""), "nearby street"
        name, local = named
        output[id] = dict(name=name, localName=local, **({"nameSource": "landsd"} if source == "landsd" else {}))
        if source == "landsd":
            seen = {name.casefold(), local.casefold(), ""}
            aliases = []
            for candidate in (*previous, *osm_name):
                key = candidate.casefold()
                if key not in seen:
                    aliases.append(candidate)
                    seen.add(key)
            if aliases:
                output[id]["nameAliases"] = aliases
        previous_name, previous_local = building["name"], building.get("localName") or ""
        if (name, local) != (previous_name, previous_local):
            issue = "unnamed" if not previous_name and not previous_local else (
                "name hygiene" if clean_names(previous_name, previous_local) != (previous_name, previous_local) else "source update")
            audit.append((id, previous_name, previous_local, name, local, source, issue))
    return output, audit


def street_address(tags):
    number = tags.get("addr:housenumber", "").strip()
    street, _ = clean_names(tags.get("addr:street:en") or tags.get("addr:street"))
    return f"{number} {street}" if number and street else ""


def write_name_audit(file, audit):
    writer = csv.writer(file)
    writer.writerow(["id", "previous name", "previous local name", "new name", "new local name", "source", "reason"])
    writer.writerows(
        ["'" + cell if cell.startswith(("=", "+", "-", "@", "\t", "\r")) else cell for cell in row]
        for row in audit
    )


def building_names(campus, buildings, cache, report):
    output, audit = resolve_names(campus, buildings, *source_data(cache))
    print(f"{len(output)} building labels; updated names: {dict(Counter(row[-1] for row in audit))}; "
          f"changed names by source: {dict(Counter(row[-2] for row in audit))}")
    if report:
        with report.open("w", encoding="utf-8", newline="") as file:
            write_name_audit(file, audit)
    return output
