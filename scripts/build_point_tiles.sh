#!/usr/bin/env bash
# Rebuild public/tiles/cuhk-3dtiles from public/data/cuhk-point-cloud.laz.
#
# Pipeline: pointcloud2Tiles (https://github.com/ArkounM/pointcloud2Tiles,
# Apache-2.0) drives entwine2tiles, which writes an octree and converts it to
# 3D Tiles 1.1 with glTF point content. Both run from a user-space micromamba
# environment, so no root is needed.
#
# Usage: scripts/build_point_tiles.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LAZ="${LAZ:-$ROOT/public/data/cuhk-point-cloud.laz}"
OUT="${OUT:-$ROOT/public/tiles/cuhk-3dtiles}"
WORK="${WORK:-$(mktemp -d)}"

# Longitude/latitude of the snapshot centre. At the CUHK source origin,
# LandsD's HKGEOID2016_SMO transform gives 128.196 m WGS84 for 131 m HKPD.
LON="${LON:-114.2066}"
LAT="${LAT:-22.4192}"
HKPD_TO_WGS84_OFFSET="${HKPD_TO_WGS84_OFFSET:--2.804}"
DECIMATE="${DECIMATE:-2}"   # keep every Nth point; 2 -> ~1.73M points

if ! command -v micromamba >/dev/null 2>&1; then
  echo "micromamba is required: https://mamba.readthedocs.io (user-space, no root)." >&2
  exit 1
fi
export MAMBA_ROOT_PREFIX="${MAMBA_ROOT_PREFIX:-$WORK/mamba}"

micromamba create -y -n e2t -c amerchant -c conda-forge entwine2tiles
ENV_BIN="$(micromamba run -n e2t which entwine2tiles | xargs dirname)"
export PATH="$ENV_BIN:$PATH"
export ENTWINE2TILES_EXE="$ENV_BIN/entwine2tiles"

if [ "$DECIMATE" -gt 1 ]; then
  pdal pipeline -i /dev/stdin <<EOF
{
  "pipeline": [
    { "type": "readers.las", "filename": "$LAZ" },
    { "type": "filters.decimation", "step": $DECIMATE },
    { "type": "writers.las", "filename": "$WORK/input.laz", "compression": "laszip" }
  ]
}
EOF
  LAZ="$WORK/input.laz"
fi

git clone --depth 1 https://github.com/ArkounM/pointcloud2Tiles.git "$WORK/pointcloud2Tiles"
cd "$WORK/pointcloud2Tiles"
rm -rf "$OUT"
python3 main.py -i "$LAZ" -o "$WORK/tiles" \
  --longitude "$LON" --latitude "$LAT" --height 0 --no-gzip

# The GLBs are relative to the origin emitted by entwine2tiles. Place that
# origin at its ellipsoidal height by translating along the ENU up column.
python3 - "$HKPD_TO_WGS84_OFFSET" "$WORK"/tiles/*/tileset.json <<'PY'
import json
import sys
from pathlib import Path

for filename in sys.argv[2:]:
    path = Path(filename)
    tileset = json.loads(path.read_text())
    height = tileset["asset"]["extras"]["entwine2tiles"]["origin"][2] + float(sys.argv[1])
    transform = tileset["root"]["transform"]
    for axis in range(3):
        transform[12 + axis] += height * transform[8 + axis]
    path.write_text(json.dumps(tileset, indent=2))
PY

mkdir -p "$OUT"
cp -r "$WORK/tiles"/*/*.json "$WORK/tiles"/*/*.glb "$OUT"/
echo "Tileset written to $OUT"
