"""Build aerial-coloured campus surface point clouds from the CEDD 2020 LiDAR DSM.

Usage: python scripts/prepare_csw_point_cloud.py [--campus csw|cuhk|hkstp|combined ...] [--cache /path/to/tile-cache]
       python scripts/prepare_csw_point_cloud.py [--campus csw] --las /path/to/*.la[sz]
       python scripts/prepare_csw_point_cloud.py --campus csw cuhk hkstp combined --export-existing [--las-output /path/to/exports]
Requires NumPy, pyproj, Pillow and laspy[lazrs]; rebuilding from the DSM also requires rasterio.
Source: CEDD 2020 airborne LiDAR DSM, https://portal.csdi.gov.hk/csdi-webpage/dataset/cedd_rcd_1629267205233_87895
© Government of the Hong Kong SAR and relevant organisations. CSDI Terms of Use:
https://portal.csdi.gov.hk/csdi-webpage/doc/TNC. See DATA-LICENSE.md for both sources.
"""

import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
import math
from pathlib import Path
import shutil
import struct
from tempfile import TemporaryDirectory
from urllib.request import Request, urlopen
from zipfile import ZipFile

import numpy as np
from PIL import Image
from pyproj import CRS, Transformer

from prepare_terrain import DATA, METRES_PER_DEGREE, campus_frame

DSM_URL = "https://bulkdata.csdi.gov.hk/cedd/lidar/2020dsm/"
CAMPUS_TILES = {
    "csw": (
        "11NW7A(e831n822,e832n822)", "11NW7B(e832n822,e833n822)",
        "11NW7C(e831n821,e832n822)", "11NW7D(e832n821,e833n822)",
        "11NW8A(e833n822,e833n822)", "11NW8B(e833n822,e834n822)",
        "11NW8C(e833n821,e833n822)", "11NW8D(e833n821,e834n822)",
        "11NW12A(e831n821,e832n821)", "11NW12B(e832n821,e833n821)",
        "11NW13A(e833n821,e833n821)", "11NW13B(e833n821,e834n821)",
    ),
    "hkstp": (
        "7NE12C(e839n832,e839n833)",
        "7NE17A(e839n831,e839n832)", "7NE17B(e839n831,e840n832)",
        "7NE17C(e839n831,e839n831)", "7NE17D(e839n831,e840n831)",
    ),
    "cuhk": (
        "7NE16B(e838n831,e839n832)", "7NE16D(e838n831,e839n831)",
        "7NE17A(e839n831,e839n832)", "7NE17B(e839n831,e840n832)",
        "7NE17C(e839n831,e839n831)", "7NE17D(e839n831,e840n831)",
        "7NE21B(e838n830,e839n831)", "7NE21D(e838n830,e839n830)",
        "7NE22A(e839n830,e839n831)", "7NE22B(e839n830,e840n831)",
        "7NE22C(e839n830,e839n830)", "7NE22D(e839n830,e840n830)",
    ),
    "combined": (
        "7NE11D(e838n832,e839n833)", "7NE12C(e839n832,e839n833)",
        "7NE16B(e838n831,e839n832)", "7NE16D(e838n831,e839n831)",
        "7NE17A(e839n831,e839n832)", "7NE17B(e839n831,e840n832)",
        "7NE17C(e839n831,e839n831)", "7NE17D(e839n831,e840n831)",
        "7NE21B(e838n830,e839n831)", "7NE21D(e838n830,e839n830)",
        "7NE22A(e839n830,e839n831)", "7NE22B(e839n830,e840n831)",
        "7NE22C(e839n830,e839n830)", "7NE22D(e839n830,e840n830)",
    ),
}
DSM_TILES = CAMPUS_TILES["csw"]
CELL_SIZE = 1
NODATA = -32768
CSP_HEADER = struct.Struct("<4sHH")
CSP_CELL = np.dtype([("height", "<i2"), ("rgb", "<u2")])


def download_tile(cache, tile):
    path = cache / f"{tile}.zip"
    if not path.exists():
        partial = path.with_suffix(".part")
        offset = partial.stat().st_size if partial.exists() else 0
        headers = {"Range": f"bytes={offset}-"} if offset else {}
        with urlopen(Request(DSM_URL + path.name, headers=headers), timeout=90) as response:
            resumed = response.status == 206 and response.headers.get("Content-Range", "").startswith(f"bytes {offset}-")
            if response.status == 206 and not resumed:
                raise ValueError(f"Unexpected download range for {path.name}")
            with partial.open("ab" if resumed else "wb") as output:
                shutil.copyfileobj(response, output)
                content_length = response.headers.get("Content-Length")
                if content_length and output.tell() != int(content_length) + (offset if resumed else 0):
                    raise EOFError(f"Incomplete download for {path.name}")
        partial.replace(path)
    return path


def cell_center_lon_lat(width, depth, lat, lon, cols, rows):
    x = ((np.arange(cols) + .5) / cols - .5) * width
    z = ((np.arange(rows) + .5) / rows - .5) * depth
    return lon + x / (METRES_PER_DEGREE * math.cos(math.radians(lat))), lat - z / METRES_PER_DEGREE


def raster_heights(cache, width, depth, lat, lon, cols, rows, dsm_tiles=DSM_TILES):
    import rasterio
    from rasterio.io import MemoryFile
    from rasterio.transform import rowcol

    lons, lats = np.meshgrid(*cell_center_lon_lat(width, depth, lat, lon, cols, rows))
    heights = np.full((rows, cols), np.nan, dtype=np.float32)
    with ThreadPoolExecutor(len(dsm_tiles)) as pool:
        tiles = list(pool.map(lambda tile: download_tile(cache, tile), dsm_tiles))
    for tile in tiles:
        with ZipFile(tile) as archive:
            name, = (name for name in archive.namelist() if name.lower().endswith((".tiff", ".tif")))
            with MemoryFile(archive.read(name)) as memory, memory.open() as raster:
                crs = raster.crs or "EPSG:2326"
                east, north = Transformer.from_crs(4326, crs, always_xy=True).transform(lons, lats)
                left, bottom, right, top = raster.bounds
                inside = (left <= east) & (east < right) & (bottom < north) & (north <= top)
                rr, cc = rowcol(raster.transform, east[inside], north[inside])
                values = raster.read(1, masked=True).astype("float32")[rr, cc].filled(np.nan)
                heights[inside] = np.fmax(heights[inside], values)
                print(f"{tile.name}: {raster.res[0]:g} m DSM", flush=True)
    return heights


def las_heights(paths, width, depth, lat, lon, cols, rows):
    import laspy

    heights = np.full(rows * cols, -np.inf, dtype=np.float32)
    lon_scale = METRES_PER_DEGREE * math.cos(math.radians(lat))
    for path in paths:
        with laspy.open(path) as source:
            project = Transformer.from_crs(source.header.parse_crs() or 2326, 4326, always_xy=True)
            for points in source.chunk_iterator(500_000):
                lons, lats = project.transform(np.asarray(points.x), np.asarray(points.y))
                col = np.floor(((lons - lon) * lon_scale / width + .5) * cols).astype(np.intp)
                row = np.floor(((lat - lats) * METRES_PER_DEGREE / depth + .5) * rows).astype(np.intp)
                inside = (col >= 0) & (col < cols) & (row >= 0) & (row < rows)
                inside &= ~np.isin(np.asarray(points.classification), (7, 18))
                np.maximum.at(heights, row[inside] * cols + col[inside], np.asarray(points.z)[inside])
    return heights.reshape(rows, cols)


def write_cloud(heights, image_path, output):
    rows, cols = heights.shape
    with Image.open(image_path) as image:
        rgb = np.array(image.convert("RGB").resize((cols, rows), Image.Resampling.BILINEAR), dtype=np.uint16)
    r, g, b = rgb.transpose(2, 0, 1)
    valid = np.isfinite(heights)
    values = np.rint(10 * heights[valid])
    if not values.size or values.min() <= NODATA or values.max() > 32767:
        raise ValueError("Missing or out-of-range surface elevations")
    packed = np.empty((rows, cols), dtype=CSP_CELL)
    packed["height"] = NODATA
    packed["height"][valid] = values
    packed["rgb"] = ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3)
    with output.open("wb") as stream:
        stream.write(CSP_HEADER.pack(b"CSP1", cols, rows))
        packed.tofile(stream)
    print(f"{output.name}: {values.size:,} points on a {cols} × {rows} grid, "
          f"{output.stat().st_size:,} bytes, {values.min()/10:g}–{values.max()/10:g} m")


def export_cloud(source, width, depth, lat, lon, las_output=None):
    import laspy

    with source.open("rb") as stream:
        raw_header = stream.read(CSP_HEADER.size)
    if len(raw_header) != CSP_HEADER.size:
        raise ValueError(f"Invalid CSP1 header: {source}")
    magic, cols, rows = CSP_HEADER.unpack(raw_header)
    if (magic != b"CSP1" or not cols or not rows
            or (cols, rows) != (math.ceil(width / CELL_SIZE), math.ceil(depth / CELL_SIZE))
            or source.stat().st_size != CSP_HEADER.size + rows * cols * CSP_CELL.itemsize):
        raise ValueError(f"Invalid CSP1 grid: {source}")

    cells = np.memmap(source, dtype=CSP_CELL, mode="r", offset=CSP_HEADER.size, shape=(rows, cols))
    lons, lats = cell_center_lon_lat(width, depth, lat, lon, cols, rows)
    crs = CRS.from_epsg(2326)
    project = Transformer.from_crs(4326, crs, always_xy=True)
    east, north = project.transform(lon, lat)
    header = laspy.LasHeader(point_format=7, version="1.4")
    wkt = crs.to_wkt(version="WKT1_GDAL", output_axis_rule=True)
    header.vlrs.append(laspy.vlrs.known.WktCoordinateSystemVlr(wkt))
    header.global_encoding.wkt = True
    header.global_encoding.synthetic_return_numbers = True
    header.system_identifier = "Campus surface grid"
    header.scales = np.array([.01, .01, .1])
    header.offsets = np.array([round(east), round(north), 0])
    outputs = [source.with_suffix(".laz")]
    if las_output is not None:
        las_output.mkdir(parents=True, exist_ok=True)
        outputs.append(las_output / source.with_suffix(".las").name)

    with ExitStack() as stack:
        writers = [stack.enter_context(laspy.open(output, mode="w", header=header)) for output in outputs]
        for start in range(0, rows, 128):
            block = cells[start:start + 128]
            row, col = np.nonzero(block["height"] != NODATA)
            if not row.size:
                continue
            points = laspy.ScaleAwarePointRecord.zeros(row.size, header=header)
            points.x, points.y = project.transform(lons[col], lats[row + start])
            points.Z = block["height"][row, col]
            rgb = block["rgb"][row, col].astype(np.uint32)
            points.red = np.rint((rgb >> 11) * (65535 / 31))
            points.green = np.rint(((rgb >> 5) & 63) * (65535 / 63))
            points.blue = np.rint((rgb & 31) * (65535 / 31))
            points.synthetic[:] = 1
            points.return_number[:] = 1
            points.number_of_returns[:] = 1
            for writer in writers:
                writer.write_points(points)
    for output in outputs:
        print(f"{output.name}: {output.stat().st_size:,} bytes")


def build_campus(campus_id, cache=None, las_paths=None, export_existing=False, las_output=None):
    width, depth, lat, lon = campus_frame(campus_id)
    output = DATA / f"{campus_id}-point-cloud.bin"
    if export_existing:
        export_cloud(output, width, depth, lat, lon, las_output)
        return
    cols, rows = math.ceil(width / CELL_SIZE), math.ceil(depth / CELL_SIZE)
    frame = width, depth, lat, lon, cols, rows
    if las_paths:
        heights = las_heights(las_paths, *frame)
    elif cache:
        cache.mkdir(parents=True, exist_ok=True)
        heights = raster_heights(cache, *frame, dsm_tiles=CAMPUS_TILES[campus_id])
    else:
        with TemporaryDirectory() as temp_cache:
            heights = raster_heights(Path(temp_cache), *frame, dsm_tiles=CAMPUS_TILES[campus_id])
    write_cloud(heights, DATA / f"{campus_id}-aerial.webp", output)
    export_cloud(output, width, depth, lat, lon, las_output)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--campus", nargs="+", choices=tuple(CAMPUS_TILES), default=["csw"],
                        help="campus ID(s) to build (default: csw)")
    source = parser.add_mutually_exclusive_group()
    source.add_argument("--cache", type=Path, help="keep and reuse the official DSM download archives")
    source.add_argument("--las", nargs="+", type=Path, help="LAS/LAZ tiles with elevations in metres above HKPD")
    source.add_argument("--export-existing", action="store_true", help="export from existing CSP1 grids without downloading or rebuilding them")
    parser.add_argument("--las-output", type=Path, metavar="DIR", help="also write uncompressed LAS files to DIR")
    args = parser.parse_args()
    for campus_id in args.campus:
        build_campus(campus_id, cache=args.cache, las_paths=args.las,
                     export_existing=args.export_existing, las_output=args.las_output)


if __name__ == "__main__":
    main()
