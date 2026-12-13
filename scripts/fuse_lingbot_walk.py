"""Level, georeference and fuse LingBot-Map depth and poses into a colored GLB."""

import argparse
import json
import struct
from pathlib import Path

import numpy as np
from scipy.optimize import differential_evolution
from scipy.spatial import cKDTree


def unit(vector):
    return vector / np.linalg.norm(vector, axis=-1, keepdims=True)


def unproject(depth, pose, intrinsic, stride=2):
    y, x = np.mgrid[0:depth.shape[0]:stride, 0:depth.shape[1]:stride]
    rays = np.stack([x, y, np.ones_like(x)], axis=-1) @ np.linalg.inv(intrinsic).T
    return (rays * depth[::stride, ::stride, None]) @ pose[:, :3].T + pose[:, 3]


def ground_estimate(frames):
    rng = np.random.default_rng(3)
    loose_up = unit(np.median(-frames["poses"][:, :, 1], axis=0))
    normals, ground = [], []
    for index in range(0, len(frames["poses"]), 3):
        pose, depth = frames["poses"][index], frames["depth"][index]
        points = unproject(depth, pose, frames["intrinsics"][index], stride=4)
        h, w = points.shape[:2]
        region = np.s_[int(.68 * h):, int(.24 * w):int(.76 * w)]
        quality = frames["confidence"][index, ::4, ::4][region] > 1.5
        points = points[region][quality]
        points = points[np.isfinite(points).all(axis=1)]
        if len(points) < 80:
            continue
        relative = points - pose[:, 3]
        radius = np.linalg.norm(relative, axis=1)
        points = relative[(relative @ loose_up < -.08 * radius) & (radius < np.quantile(radius, .85))]
        if len(points) < 80:
            continue
        triples = points[rng.integers(len(points), size=(100, 3))]
        normal = np.cross(triples[:, 1] - triples[:, 0], triples[:, 2] - triples[:, 0])
        normal /= np.maximum(np.linalg.norm(normal, axis=1, keepdims=True), 1e-8)
        normal *= np.where(normal @ loose_up > 0, 1, -1)[:, None]
        offset = -(normal * triples[:, 0]).sum(axis=1)
        error = np.abs(points @ normal.T + offset)
        inliers = error < .018 * np.median(np.linalg.norm(points, axis=1))
        eligible = (normal @ loose_up > .85) & (offset > 0)
        best = np.argmax(inliers.sum(axis=0) * eligible)
        if eligible[best] and inliers[:, best].mean() >= .38:
            normals.append(normal[best])
            ground.append((index, offset[best]))
    if len(ground) < 5:
        raise ValueError("Not enough confident ground planes to estimate gravity and scale")
    up = unit(np.median(normals, axis=0))
    forward = np.median(frames["poses"][:8, :, 2], axis=0)
    forward = unit(forward - up * (forward @ up))
    basis = np.stack([np.cross(up, forward), up, forward], axis=1)
    return basis, np.array(ground)


def terrain_sampler(campus, path):
    width, depth = campus["width"], campus["depth"]
    cols, rows = (int(np.ceil(size / 5)) + 1 for size in (width, depth))
    grid = np.fromfile(path, dtype="<i2").reshape(rows, cols) / 10

    def sample(points):
        x, z = points.T
        u = np.clip((x / width + .5) * (cols - 1), 0, cols - 1)
        v = np.clip((z / depth + .5) * (rows - 1), 0, rows - 1)
        i, j = np.minimum(u.astype(int), cols - 2), np.minimum(v.astype(int), rows - 2)
        dx, dz = u - i, v - j
        nw, ne, sw, se = grid[j, i], grid[j, i + 1], grid[j + 1, i], grid[j + 1, i + 1]
        return np.where(dx + dz <= 1, nw + dx * (ne - nw) + dz * (sw - nw),
                        se + (1 - dx) * (sw - se) + (1 - dz) * (ne - se))

    return sample


def fit_trajectory(trajectory, ground, graph, fix, gps_accuracy, camera_height, terrain):
    nodes = graph["nodes"]
    nt = trajectory[:, [0, 2]]
    ground_index = ground[:, 0].astype(int)
    units_to_metres = camera_height / np.median(ground[:, 1])
    near = []
    for edge in graph["edges"]:
        a, b = (np.array(nodes[edge[k]]["point"]) for k in ("fromNode", "toNode"))
        if min(np.linalg.norm(a - fix), np.linalg.norm(b - fix)) < 160:
            near.append((a, b))
    if not near:
        raise ValueError("No mapped paths within 160 m of the GPS fix")
    ways = np.concatenate([np.linspace(a, b, max(2, int(np.linalg.norm(b - a) * 2))) for a, b in near])
    tree = cKDTree(ways)
    samples = nt[::max(1, len(nt) // 36)]
    ground_y = trajectory[ground_index, 1] - ground[:, 1]

    def project(points, params):
        dx, dz, yaw, scale = params
        c, s = np.cos(yaw), np.sin(yaw)
        rotation = np.array([[c, s], [-s, c]])
        return points @ rotation * scale + fix + [dx, dz]

    def loss(params):
        distances, _ = tree.query(project(samples, params))
        gps_distance = np.linalg.norm(params[:2])
        ground_difference = terrain(project(nt[ground_index], params)) - ground_y * params[3]
        vertical_error = ground_difference - np.median(ground_difference)
        return (np.mean(np.hypot(distances, 1) - 1) + (gps_distance / gps_accuracy) ** 2
                + .25 * np.median(np.abs(vertical_error))
                + 6 * np.log(params[3] / units_to_metres) ** 2)

    clip = 2.4 * gps_accuracy
    fit = differential_evolution(
        loss, [(-clip, clip), (-clip, clip), (-np.pi, np.pi), (.55 * units_to_metres, 1.65 * units_to_metres)],
        seed=4, maxiter=220, popsize=20, tol=.001,
    )
    path = project(nt, fit.x)
    elevation = np.median(terrain(path[ground_index]) - ground_y * fit.x[3])
    distances, _ = tree.query(path)
    print(f"Fit: median {np.median(distances):.1f} m from mapped ways; start {np.linalg.norm(path[0]-fix):.1f} m "
          f"from GPS; scale {fit.x[3]:.3f} m/unit; yaw {np.degrees(fit.x[2]):.1f}°; vertical offset {elevation:.1f} m")
    return lambda points: project(points, fit.x), fit.x[3], elevation, path


def fuse(frames, basis, project, scale, elevation, mapped_path, terrain, voxel):
    poses = frames["poses"]
    depth, confidence, rgb = (frames[k] for k in ("depth", "confidence", "rgb"))
    points, colors, weights = [], [], []
    for i, pose in enumerate(poses):
        xyz = unproject(depth[i], pose, frames["intrinsics"][i])
        conf = confidence[i, ::2, ::2]
        color = rgb[i, ::2, ::2]
        distance = np.linalg.norm(xyz - pose[:, 3], axis=-1) * scale
        valid = (conf > 1.6) & (distance < 24) & (depth[i, ::2, ::2] > 0) & np.isfinite(xyz).all(axis=2)
        local = (xyz[valid] - poses[0, :, 3]) @ basis
        xz = project(local[:, [0, 2]])
        y = local[:, 1] * scale + elevation
        ground = terrain(xz)
        keep = (y > ground - 1.5) & (y < ground + 16) & (np.linalg.norm(xz - mapped_path[i], axis=1) < 22)
        points.append(np.column_stack([xz[:, 0], y, xz[:, 1]])[keep])
        colors.append(color[valid][keep])
        weights.append(conf[valid][keep])
    points, colors, weights = map(np.concatenate, (points, colors, weights))
    if not len(points):
        raise ValueError("No points survived fusion filters")
    order = np.argsort(-weights)
    _, index = np.unique(np.floor(points[order] / voxel).astype(np.int32), axis=0, return_index=True)
    best = order[index]
    return points[best], colors[best]


def write_glb(output, points, rgb):
    xyz = points.astype("<f4").tobytes()
    srgb = rgb / 255
    linear_rgb = np.where(srgb <= .04045, srgb / 12.92, ((srgb + .055) / 1.055) ** 2.4)
    rgba = np.empty((len(rgb), 4), dtype=np.uint8)
    rgba[:, :3] = np.round(linear_rgb * 255)
    rgba[:, 3] = 255
    colors = rgba.tobytes()
    binary = xyz + colors
    document = {
        "asset": {"version": "2.0", "generator": "Campus Digital Twin / LingBot-Map v1"},
        "scene": 0, "scenes": [{"nodes": [0]}], "nodes": [{"mesh": 0}],
        "meshes": [{"primitives": [{"attributes": {"POSITION": 0, "COLOR_0": 1}, "mode": 0}]}],
        "buffers": [{"byteLength": len(binary)}],
        "bufferViews": [{"buffer": 0, "byteOffset": 0, "byteLength": len(xyz)},
                        {"buffer": 0, "byteOffset": len(xyz), "byteLength": len(colors)}],
        "accessors": [{"bufferView": 0, "componentType": 5126, "count": len(points), "type": "VEC3",
                       "min": points.min(axis=0).tolist(), "max": points.max(axis=0).tolist()},
                      {"bufferView": 1, "componentType": 5121, "normalized": True, "count": len(points), "type": "VEC4"}],
    }
    metadata = json.dumps(document, separators=(",", ":")).encode()
    metadata += b" " * (-len(metadata) % 4)
    binary += b"\0" * (-len(binary) % 4)
    with output.open("wb") as handle:
        handle.write(struct.pack("<4sII", b"glTF", 2, 28 + len(metadata) + len(binary)))
        for kind, data in ((b"JSON", metadata), (b"BIN\0", binary)):
            handle.write(struct.pack("<I4s", len(data), kind))
            handle.write(data)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("predictions", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--gps", nargs=2, type=float, required=True, metavar=("LAT", "LON"))
    parser.add_argument("--gps-accuracy", type=float, required=True, help="Reported horizontal GPS accuracy in metres")
    parser.add_argument("--camera-height", type=float, default=1.6)
    parser.add_argument("--voxel", type=float, default=.075)
    args = parser.parse_args()
    if min(args.gps_accuracy, args.camera_height, args.voxel) <= 0:
        parser.error("GPS accuracy, camera height and voxel size must be positive")

    data = Path(__file__).resolve().parents[1] / "public" / "data"
    graph = json.loads((data / "cuhk-pedestrian-graph.json").read_text())
    campus = json.loads((data / "cuhk.json").read_text())
    lat, lon = graph["center"]
    fix = np.array([(args.gps[1] - lon) * 111320 * np.cos(np.radians(lat)), (lat - args.gps[0]) * 111320])
    terrain = terrain_sampler(campus, data / "cuhk-terrain.bin")
    with np.load(args.predictions) as archive:
        frames = dict(archive)
    basis, ground = ground_estimate(frames)
    cameras = frames["poses"][:, :, 3]
    trajectory = (cameras - cameras[0]) @ basis
    project, scale, elevation, path = fit_trajectory(
        trajectory, ground, graph, fix, args.gps_accuracy, args.camera_height, terrain,
    )
    points, colors = fuse(frames, basis, project, scale, elevation, path, terrain, args.voxel)
    write_glb(args.output, points, colors)
    print(f"Saved {len(points):,} colored points to {args.output}")


if __name__ == "__main__":
    main()
