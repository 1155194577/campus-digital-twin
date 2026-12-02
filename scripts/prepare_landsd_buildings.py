"""Pack LandsD Individualised glTF buildings for all Campus Atlas views.

Usage: python scripts/prepare_landsd_buildings.py [combined|csw|csw-stations|csw-facades|campus-facades] (default: combined csw)

Sheets (1:1000 map sheets of the LandsD 3D Visualisation Map, Individualised
models, https://download.map.gov.hk/api/3d-zip/GLTF/<sheet>.zip): 7-NE-* for the
HKSTP/CUHK combined view and 11-NW-7A..13B for Cheung Sha Wan. Requires Pillow
and pyproj. Uses byte ranges to read only BUILDING/<id> from the original
map-sheet archives, not their terrain or vegetation. Kowloon tower clusters are
much heavier than the campus buildings, so Cheung Sha Wan keeps clusters whose
decompressed geometry is at most 200 KB and downsamples their photo textures
harder (128 px, or 256 px for the lightest clusters); clusters above the cap
fall back to the OpenStreetMap blocks with aerial rooftops. See DATA-LICENSE.md.
"""
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from http.client import RemoteDisconnected
from io import BytesIO
import json
import math
import os
from pathlib import Path
import struct
import subprocess
from tempfile import TemporaryDirectory
from time import sleep
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from zipfile import ZipFile
import zlib

from PIL import Image
from pyproj import Transformer

from prepare_terrain import DATA, METRES_PER_DEGREE, campus_frame

DOWNLOAD = "https://download.map.gov.hk/api/3d-zip/GLTF"
PROJECT = Transformer.from_crs(2326, 4326, always_xy=True).transform
WIDTH, DEPTH, LAT, LON = campus_frame("combined")
X_SCALE = METRES_PER_DEGREE * math.cos(math.radians(LAT))
LANDMARK_IDS = {"way/134408692", "way/135193162"}
SHEETS = {
    "combined": [f"7-NE-{name}" for name in "12C 12D 16B 16D 17A 17B 17C 17D 21B 21D 22A 22B 22C 22D".split()],
    "csw": [f"11-NW-{name}" for name in "7A 7B 7C 7D 8A 8B 8C 8D 12A 12B 13A 13B".split()],
}
CSW_TILES = ("csw-a", "csw-b", "csw-c", "csw-d")
CSW_TILE_BUDGET = 650_000_000
CSW_GEOMETRY_CAP = 200_000
CSW_STATION_TILES = ("csw-e", "csw-f")
CSW_STATION_DOWNLOAD_BUDGET = 96_000_000
CSW_FACADE_TILE = "csw-g"
CSW_FACADE_DOWNLOAD_BUDGET = 80_000_000
CAMPUS_FACADE_DOWNLOAD_BUDGET = 60_000_000
CAMPUS_TILES = ("hkstp", "cuhk-north", "cuhk-south")
CSW_STATIONS = ((22.3355066, 114.1561596), (22.3373962, 114.1484136), (22.3379273, 114.1391803),
                (22.3366754, 114.1402562), (22.3396752, 114.1364566), (22.3354941, 114.1493176))
CACHE = Path(os.environ.get("LANDSD_CACHE", "")) if os.environ.get("LANDSD_CACHE") else None


def range_bytes(url, interval):
    with urlopen(Request(url, headers={"Range": f"bytes={interval}"}), timeout=45) as response:
        if response.status != 206:
            raise ValueError(f"{url} did not honor the range request")
        return response.read()


def building_index(sheet):
    url = f"{DOWNLOAD}/{sheet}.zip"
    try:
        end = range_bytes(url, "-22")
    except HTTPError as error:
        if error.code != 404:
            raise
        print(f"No archive for {sheet}")
        return []
    length, offset = struct.unpack_from("<II", end, 12)
    central = range_bytes(url, f"{offset}-{offset + length - 1}")
    archive = ZipFile(BytesIO(central + end[:16] + struct.pack("<I", 0) + end[20:]))
    groups = defaultdict(list)
    for entry in archive.infolist():
        if entry.filename.startswith("BUILDING/") and not entry.is_dir():
            groups[entry.filename.split("/")[1]].append(entry)
    return [(url, name, entries) for name, entries in groups.items()]


def campus_point(easting, northing):
    lon, lat = PROJECT(easting, northing)
    return (lon - LON) * X_SCALE, (LAT - lat) * METRES_PER_DEGREE


def campus_buildings(ident):
    campus = json.loads((DATA / f"{ident}.json").read_text())
    return campus["center"], [feature for feature in campus["features"] if feature["kind"] == "building"]


def supplemental_buildings(ident):
    return json.loads((DATA / f"{ident}-buildings.json").read_text())["buildings"]


def footprints(supplement=(), campuses=("hkstp", "cuhk", "csw")):
    seen = set()
    for ident in campuses:
        (lat, lon), buildings = campus_buildings(ident)
        if ident in supplement:
            buildings += supplemental_buildings(ident)
        dx, dz = (lon - LON) * X_SCALE, (LAT - lat) * METRES_PER_DEGREE
        scale = X_SCALE / (METRES_PER_DEGREE * math.cos(math.radians(lat)))
        for feature in buildings:
            name = feature["id"]
            if name in seen:
                continue
            seen.add(name)
            ring = [(x * scale + dx, z + dz) for x, z in feature["points"]]
            xs, zs = zip(*ring)
            area = abs(sum(x * v - u * z for (x, z), (u, v) in zip(ring, ring[1:] + ring[:1]))) / 2
            yield name, area, (min(xs), min(zs), max(xs), max(zs)), ring


def contains(ring, x, z):
    return sum((v > z) != (w > z) and x < u + (t - u) * (z - v) / (w - v)
               for (u, v), (t, w) in zip(ring, ring[1:] + ring[:1])) % 2


def candidates(archives, footprints):
    records = sorted(footprints, key=lambda item: item[1])
    seen = set()
    for group in archives:
        for url, name, entries in group:
            if not name[1:11].isdigit() or name in seen:
                continue
            x, z = campus_point(800000 + int(name[1:6]), 800000 + int(name[6:11]))
            for feature, area, (left, top, right, bottom), ring in records:
                if left <= x <= right and top <= z <= bottom and contains(ring, x, z):
                    seen.add(name)
                    yield url, name, entries, feature, area
                    break


def cluster_geometry(entries):
    return sum(entry.file_size for entry in entries if entry.filename.endswith(".bin"))


def bundled_model_roots(tiles):
    roots = {}
    for tile in tiles:
        with (DATA / f"landsd-buildings-{tile}.glb").open("rb") as file:
            file.seek(12)
            length = struct.unpack("<I", file.read(4))[0]
            file.seek(20)
            gltf = json.loads(file.read(length))
        for index in gltf["scenes"][gltf["scene"]]["nodes"]:
            root = gltf["nodes"][index]
            roots[root["name"]] = root["extras"]["featureId"]
    return roots


def textured_model(model):
    _, _, gltf, files, _ = model
    for mesh in gltf["meshes"]:
        for primitive in mesh["primitives"]:
            if "material" not in primitive or "TEXCOORD_0" not in primitive["attributes"]:
                return False
            material = gltf["materials"][primitive["material"]]
            color = material.get("pbrMetallicRoughness", {}).get("baseColorTexture")
            if not color:
                return False
            texture = gltf["textures"][color["index"]]
            if gltf["images"][texture["source"]].get("uri") not in files:
                return False
    return bool(gltf["meshes"])


def csw_texture(cluster):
    return (256, 74) if cluster <= 60_000 else (128, 60)


def extract_building(candidate, data, start):
    url, name, entries, feature, area, limits = candidate
    cached = CACHE / name if CACHE else None
    files = {}
    if cached and cached.is_dir():
        for path in cached.iterdir():
            files[path.name] = path.read_bytes()
    else:
        for entry in entries:
            index = entry.header_offset - start
            header = struct.unpack_from("<IHHHHHIIIHH", data, index)
            if header[0] != 0x04034B50:
                raise ValueError(f"ZIP local header not found for {entry.filename}")
            offset = index + 30 + header[-2] + header[-1]
            compressed = data[offset:offset + entry.compress_size]
            if entry.compress_type == 8:
                compressed = zlib.decompress(compressed, -15)
            elif entry.compress_type != 0:
                raise ValueError(f"Unsupported ZIP compression for {entry.filename}")
            files[entry.filename.rsplit("/", 1)[1]] = compressed
        if cached:
            cached.mkdir(parents=True, exist_ok=True)
            for filename, payload in files.items():
                (cached / filename).write_bytes(payload)
    gltf = json.loads(files[f"{name}.gltf"])
    return feature, area, gltf, files, limits


def batches(matches):
    by_archive = defaultdict(list)
    for candidate in matches:
        url, _, entries, _, _, _ = candidate
        start = min(entry.header_offset for entry in entries)
        last = max(entries, key=lambda entry: entry.header_offset)
        end = last.header_offset + last.compress_size + len(last.filename.encode()) + 256
        by_archive[url].append((start, end, candidate))
    for url, entries in by_archive.items():
        batch = []
        for first, last, candidate in sorted(entries):
            if batch and (first > end + 256_000 or last > start + 8_000_000):
                yield url, start, end, batch
                batch = []
            if not batch:
                start = first
            end = last
            batch.append(candidate)
        if batch:
            yield url, start, end, batch


def extract_batch(batch, ranges=None):
    url, start, end, candidates = batch
    if CACHE and all((CACHE / candidate[1]).is_dir() for candidate in candidates):
        return [extract_building(candidate, b"", 0) for candidate in candidates]
    if ranges is None:
        data = range_bytes(url, f"{start}-{end}")
    else:
        chunks = [(first, min(first + 499_999, end)) for first in range(start, end + 1, 500_000)]
        def fetch_chunk(pair):
            first, last = pair
            interval = f"{first}-{last}"
            cache = CACHE / f"{url.rsplit('/', 1)[-1]}-{interval}.range" if CACHE else None
            if cache and cache.exists() and cache.stat().st_size == last - first + 1:
                return cache.read_bytes()
            for attempt in range(3):
                try:
                    payload = range_bytes(url, interval)
                    if len(payload) != last - first + 1:
                        raise EOFError(f"Incomplete range for {url}: {interval}")
                    if cache:
                        cache.write_bytes(payload)
                    return payload
                except (EOFError, HTTPError, RemoteDisconnected, TimeoutError) as error:
                    if attempt == 2 or isinstance(error, HTTPError) and error.code not in (429, 502, 503, 504):
                        raise
                    sleep(2 ** attempt)
        data = b"".join(ranges.map(fetch_chunk, chunks))
    return [extract_building(candidate, data, start) for candidate in candidates]


def pack(path, buildings):
    output = {"asset": {"version": "2.0", "generator": "Campus Atlas / LandsD",
                        "copyright": "© Government of the Hong Kong SAR and the relevant organisations. Lands Department 3D Visualisation Map via DATA.GOV.HK."},
              "scene": 0, "scenes": [{"nodes": []}], "nodes": [],
              "meshes": [], "accessors": [], "bufferViews": [], "buffers": [],
              "materials": [], "textures": [], "images": [], "samplers": []}
    binary = bytearray()

    def append(data):
        start = len(binary)
        binary.extend(data)
        binary.extend(b"\0" * (-len(binary) % 4))
        return start

    for feature, area, gltf, files, (thumb, quality) in buildings:
        offsets = {key: len(value) for key, value in output.items() if isinstance(value, list)}
        buffer_start = append(files[gltf["buffers"][0]["uri"]])
        for view in gltf["bufferViews"]:
            view["byteOffset"] = buffer_start + view.get("byteOffset", 0)
        for image in gltf.get("images", []):
            source = files.get(image.pop("uri"))
            with Image.open(BytesIO(source)) if source else Image.new("RGB", (1, 1), "#c4c4c4") as original:
                original.thumbnail((512, 512) if feature in LANDMARK_IDS else (thumb, thumb))
                data = BytesIO()
                original.convert("RGB").save(data, "JPEG", quality=quality, optimize=True)
            payload = data.getvalue()
            image["bufferView"] = len(gltf["bufferViews"])
            image["mimeType"] = "image/jpeg"
            gltf["bufferViews"].append({"buffer": 0, "byteOffset": append(payload), "byteLength": len(payload)})
        for accessor in gltf["accessors"]:
            accessor["bufferView"] += offsets["bufferViews"]
        for image in gltf.get("images", []):
            image["bufferView"] += offsets["bufferViews"]
        for texture in gltf.get("textures", []):
            texture["source"] += offsets["images"]
            texture["sampler"] += offsets["samplers"]
        for material in gltf.get("materials", []):
            pbr = material["pbrMetallicRoughness"]
            pbr["metallicFactor"] = 0
            if "baseColorTexture" in pbr:
                pbr["baseColorTexture"]["index"] += offsets["textures"]
        for mesh in gltf["meshes"]:
            for primitive in mesh["primitives"]:
                primitive["indices"] += offsets["accessors"]
                primitive["attributes"] = {key: index + offsets["accessors"] for key, index in primitive["attributes"].items()}
                primitive["material"] += offsets["materials"]
        for node in gltf["nodes"]:
            if "mesh" in node:
                node["mesh"] += offsets["meshes"]
            if "children" in node:
                node["children"] = [child + offsets["nodes"] for child in node["children"]]
        for index in gltf["scenes"][gltf["scene"]]["nodes"]:
            root = gltf["nodes"][index]
            matrix = root["matrix"]
            x, z = campus_point(matrix[12], -matrix[14])
            matrix[12], matrix[14] = x, z
            root["extras"] = {"featureId": feature}
            output["scenes"][0]["nodes"].append(index + offsets["nodes"])
        for key in ("nodes", "meshes", "accessors", "bufferViews", "materials", "textures", "images", "samplers"):
            output[key].extend(gltf.get(key, []))
    output["buffers"].append({"byteLength": len(binary)})
    meta = json.dumps(output, separators=(",", ":")).encode()
    meta += b" " * (-len(meta) % 4)
    with path.open("wb") as file:
        file.write(struct.pack("<4sII", b"glTF", 2, 28 + len(meta) + len(binary)))
        file.write(struct.pack("<I4s", len(meta), b"JSON"))
        file.write(meta)
        file.write(struct.pack("<I4s", len(binary), b"BIN\0"))
        file.write(binary)


def build_view(view):
    _, hkstp = campus_buildings("hkstp")
    hkstp_ids = {feature["id"] for feature in hkstp}
    _, cuhk = campus_buildings("cuhk")
    cuhk_ids = {feature["id"] for feature in cuhk}
    selected = defaultdict(list)
    bytes_used = defaultdict(int)
    station_supplement = view == "csw-stations"
    facade_supplement = view == "csw-facades"
    campus_facades = view == "campus-facades"
    bundled_roots = bundled_model_roots((*CSW_TILES, *CSW_STATION_TILES)) if facade_supplement else (
        bundled_model_roots(CAMPUS_TILES) if campus_facades else {})
    bundled_features = set(bundled_roots.values())
    if campus_facades:
        hkstp_ids.update(feature["id"] for feature in supplemental_buildings("hkstp"))
        cuhk_ids.update(feature["id"] for feature in supplemental_buildings("cuhk"))
        records = footprints(("hkstp", "cuhk"), ("hkstp", "cuhk"))
    else:
        records = footprints(("csw",) if station_supplement or facade_supplement else ())
    sheets = "csw" if station_supplement or facade_supplement else "combined" if campus_facades else view
    with ThreadPoolExecutor(8) as pool:
        matches = list(candidates(pool.map(building_index, SHEETS[sheets]), records))
        print(f"{view}: found {len(matches)} candidate buildings", flush=True)
        def station_distance(match):
            name = match[1]
            x, z = campus_point(800000 + int(name[1:6]), 800000 + int(name[6:11]))
            return min(math.hypot(x - (lon - LON) * X_SCALE, z - (LAT - lat) * METRES_PER_DEGREE)
                       for lat, lon in CSW_STATIONS)
        priority = station_distance if station_supplement else lambda match: (match[3] not in LANDMARK_IDS, -match[-1])
        if facade_supplement:
            priority = lambda match: (match[3] in bundled_features, station_distance(match) > 300,
                                      sum(entry.compress_size for entry in match[2]), station_distance(match))
        elif campus_facades:
            priority = lambda match: (match[3] in bundled_features, sum(entry.compress_size for entry in match[2]))
        for candidate in sorted(matches, key=priority):
            url, name, entries, feature, area = candidate
            cluster = cluster_geometry(entries)
            if campus_facades:
                if name in bundled_roots:
                    continue
                tile = "hkstp-facades" if feature in hkstp_ids else "cuhk-facades"
                size = sum(entry.compress_size for entry in entries)
                if size > 8_000_000 or bytes_used[tile] + size > CAMPUS_FACADE_DOWNLOAD_BUDGET:
                    continue
                limits = csw_texture(cluster)
            elif facade_supplement:
                if name in bundled_roots or feature in hkstp_ids or feature in cuhk_ids:
                    continue
                size = sum(entry.compress_size for entry in entries)
                tile = CSW_FACADE_TILE
                if size > 8_000_000 or bytes_used[tile] + size > CSW_FACADE_DOWNLOAD_BUDGET:
                    continue
                limits = csw_texture(cluster)
            elif station_supplement:
                if station_distance(candidate) > 300:
                    break
                size = sum(entry.compress_size for entry in entries)
                if ((cluster <= CSW_GEOMETRY_CAP and not feature.startswith("landsd/"))
                        or size > 16_000_000 or sum(bytes_used.values()) + size > CSW_STATION_DOWNLOAD_BUDGET):
                    continue
                tile = min(CSW_STATION_TILES, key=lambda name: bytes_used[name])
                limits = csw_texture(cluster)
            elif view == "csw":
                if feature in hkstp_ids or feature in cuhk_ids or cluster > CSW_GEOMETRY_CAP:
                    continue
                tile = min(CSW_TILES, key=lambda name: bytes_used[name])
                size = sum(entry.compress_size for entry in entries)
                if bytes_used[tile] + size > CSW_TILE_BUDGET:
                    continue
                limits = csw_texture(cluster)
            else:
                _, z = campus_point(800000 + int(name[1:6]), 800000 + int(name[6:11]))
                if feature in hkstp_ids:
                    tile = "hkstp"
                elif feature in cuhk_ids:
                    tile = "cuhk-south" if z > 0 else "cuhk-north"
                else:
                    continue
                size = sum(entry.compress_size for entry in entries)
                if feature not in LANDMARK_IDS and (bytes_used[tile] + size > 6_500_000 or size > 900_000):
                    continue
                limits = (512, 74) if area > 700 or feature in LANDMARK_IDS else (256, 74)
            selected[tile].append((*candidate, limits))
            bytes_used[tile] += size
        if campus_facades and "cuhk-facades" in selected:
            cuhk = selected.pop("cuhk-facades")
            parts = ("cuhk-facades-a", "cuhk-facades-b")
            for candidate in sorted(cuhk, key=lambda match: -sum(entry.compress_size for entry in match[2])):
                tile = min(parts, key=bytes_used.__getitem__)
                selected[tile].append(candidate)
                bytes_used[tile] += sum(entry.compress_size for entry in candidate[2])
        print("Selected buildings:", {tile: len(entries) for tile, entries in selected.items()}, flush=True)
    if CACHE:
        CACHE.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory() as temp, ThreadPoolExecutor(16) as ranges:
        cli = ["npx", "--yes", "@gltf-transform/cli@4.3.0"]
        for tile in sorted(selected):
            with ThreadPoolExecutor(6) as pool:
                buildings = [model for task in pool.map(
                    lambda batch: extract_batch(batch, ranges if station_supplement or facade_supplement or campus_facades else None),
                    batches(selected[tile])
                ) for model in task]
            if facade_supplement or campus_facades:
                downloaded = len(buildings)
                buildings = [building for building in buildings if textured_model(building)]
                print(f"Skipped {downloaded - len(buildings)} models without complete photo textures", flush=True)
            target = DATA / f"landsd-buildings-{tile}.glb"
            raw = Path(temp) / "raw.glb"
            welded = Path(temp) / "welded.glb"
            pack(raw, buildings)
            subprocess.run([*cli, "weld", raw, welded], check=True)
            subprocess.run([*cli, "meshopt", welded, target], check=True)
            if (facade_supplement or campus_facades) and target.stat().st_size > 10_000_000:
                raise ValueError(f"{target.name} exceeds the 10 MB façade tile budget")
            print(f"{target.name}: {len(buildings)} buildings, {target.stat().st_size:,} bytes", flush=True)


if __name__ == "__main__":
    import sys
    views = sys.argv[1:] or ["combined", "csw"]
    for view in views:
        build_view(view)
