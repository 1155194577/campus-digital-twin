"""Convert Johnny's Gate of Wisdom STL into the map's coloured GLB.

Install numpy, scipy, trimesh==4.11.1 and fast-simplification==0.1.13, then run:
python scripts/prepare_gate_of_wisdom.py /path/to/gate.stl
"""

import argparse
from pathlib import Path

import numpy as np
import trimesh


ASSET = Path(__file__).resolve().parents[1] / "public/data/gate-of-wisdom.glb"


def to_linear(srgb):
    return np.where(srgb <= 0.04045, srgb / 12.92, ((srgb + 0.055) / 1.055) ** 2.4)


def prepare(source):
    gate = trimesh.load(source, force="mesh")
    gate.update_faces(gate.unique_faces() & gate.nondegenerate_faces())
    gate.remove_unreferenced_vertices()
    trimesh.repair.fix_normals(gate)
    if not gate.is_volume:
        raise ValueError("Expected a closed gate mesh")

    # Keep the thin base plate planar while smoothing the scan above it.
    cutoff = gate.bounds[0, 2] + 4
    plate = np.flatnonzero(gate.vertices[:, 2] <= cutoff)
    laplacian = trimesh.smoothing.laplacian_calculation(gate, pinned_vertices=plate)
    trimesh.smoothing.filter_taubin(gate, iterations=20, laplacian_operator=laplacian)
    gate = gate.simplify_quadric_decimation(face_count=18000)
    if not gate.is_volume:
        raise ValueError("Simplified gate is not a closed volume")

    # The STL uses Y across the arch and Z up; glTF uses X across and Y up.
    gate.vertices = gate.vertices[:, [1, 2, 0]]
    low, high = gate.bounds
    gate.vertices -= [(low[0] + high[0]) / 2, low[1], (low[2] + high[2]) / 2]
    gate.vertices /= high[0] - low[0]

    y = gate.vertices[:, 1]
    upward = np.clip(gate.vertex_normals[:, 1], 0, 1)
    patina = np.clip(0.2 + 0.45 * upward + 0.25 * y / y.max(), 0, 1)[:, None]
    bronze = np.array([86, 65, 48]) * (1 - patina) + np.array([126, 119, 94]) * patina
    stone = np.array([137, 128, 114])
    srgb = np.where((y <= 3 / (high[0] - low[0]))[:, None], stone, bronze) / 255
    colors = np.column_stack((to_linear(srgb), np.ones(len(y))))
    gate.visual = trimesh.visual.ColorVisuals(mesh=gate, vertex_colors=np.round(colors * 255).astype(np.uint8))
    return trimesh.exchange.gltf.export_glb(gate.scene(), include_normals=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("stl", type=Path)
    parser.add_argument("--output", type=Path, default=ASSET)
    args = parser.parse_args()
    args.output.write_bytes(prepare(args.stl))
