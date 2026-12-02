"""Build the CUHK and HKSTP pedestrian graphs from checked-in OSM and terrain snapshots.

Usage: python3 scripts/prepare_pedestrian_graphs.py [--check]
"""

import argparse
from collections import defaultdict
import json
import math
from pathlib import Path
import struct


DATA = Path(__file__).resolve().parents[1] / "public" / "data"


def terrain_sampler(campus):
    width, depth = campus["width"], campus["depth"]
    columns, rows = math.ceil(width / 5) + 1, math.ceil(depth / 5) + 1
    heights = struct.unpack(f"<{columns * rows}h", (DATA / f"{campus['id']}-terrain.bin").read_bytes())

    def sample(x, z):
        if abs(x) > width / 2 or abs(z) > depth / 2:
            return None
        gx, gz = (x / width + .5) * (columns - 1), (z / depth + .5) * (rows - 1)
        i, j = min(columns - 2, int(gx)), min(rows - 2, int(gz))
        dx, dz = gx - i, gz - j
        offset = j * columns + i
        nw, ne = heights[offset:offset + 2]
        sw, se = heights[offset + columns:offset + columns + 2]
        # Use the same triangle surface as the campus viewer.
        value = (nw + dx * (ne - nw) + dz * (sw - nw) if dx + dz <= 1
                 else se + (1 - dx) * (sw - se) + (1 - dz) * (ne - se))
        return round(value / 10, 2)

    return sample


def connected_components(neighbors):
    remaining = set(neighbors)
    components = []
    for seed in sorted(neighbors):
        if seed not in remaining:
            continue
        remaining.remove(seed)
        pending, component = [seed], []
        while pending:
            node = pending.pop()
            component.append(node)
            for other in neighbors[node]:
                if other in remaining:
                    remaining.remove(other)
                    pending.append(other)
        components.append(component)
    return sorted(components, key=len, reverse=True)


def build_graph(campus, devices):
    nodes, edges, neighbors = {}, [], defaultdict(set)
    sample = terrain_sampler(campus)
    details = campus.get("walkDetails", {})
    for way in campus["features"]:
        refs, points = way.get("walkNodes", []), way["points"]
        if not refs:
            continue
        if len(refs) != len(points):
            raise ValueError(f"Mismatched nodes and coordinates for {way['id']}")
        for ref, point in zip(refs, points):
            if ref not in nodes:
                nodes[ref] = dict(point=point, groundElevationM=sample(*point), **details.get(ref, {}))
                if devices.get(f"node/{ref}") == "lift":
                    nodes[ref]["lift"] = True
            elif nodes[ref]["point"] != point:
                raise ValueError(f"Conflicting coordinates for OSM node {ref}")
        for start, end in zip(refs, refs[1:]):
            if start == end:
                continue
            neighbors[start].add(end)
            neighbors[end].add(start)
            a, b = nodes[start], nodes[end]
            length = math.dist(a["point"], b["point"])
            elevations = a["groundElevationM"], b["groundElevationM"]
            grade = (round(100 * (elevations[1] - elevations[0]) / length, 2)
                     if length and None not in elevations else None)
            edge = dict(sourceWay=way["id"], fromNode=start, toNode=end, lengthM=round(length, 3),
                        highway=way["category"], groundGradePct=grade)
            for tag in ("crossing", "tactilePaving"):
                if tag in way:
                    edge[tag] = way[tag]
            if devices.get(way["id"]) == "escalator":
                edge["escalator"] = True
            edges.append(edge)
    nodes = {ref: nodes[ref] for ref in sorted(neighbors)}
    groups = connected_components(neighbors)
    for index, group in enumerate(groups, start=1):
        for ref in group:
            nodes[ref]["component"] = index
    return dict(campusId=campus["id"], fetchedAt=campus["fetchedAt"], center=campus["center"],
                nodes=nodes, edges=edges, componentSizes=[len(group) for group in groups])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="check the committed snapshots without writing")
    args = parser.parse_args()
    for campus_id in ("cuhk", "hkstp"):
        campus = json.loads((DATA / f"{campus_id}.json").read_text())
        devices = {}
        if campus_id == "cuhk":
            accessibility = json.loads((DATA / "cuhk-accessibility.json").read_text())
            devices = {device["id"]: device["kind"] for device in accessibility["devices"]}
        graph = build_graph(campus, devices)
        path = DATA / f"{campus_id}-pedestrian-graph.json"
        payload = json.dumps(graph, separators=(",", ":")) + "\n"
        if args.check:
            if path.read_text() != payload:
                raise SystemExit(f"{path.name} is out of date")
        else:
            path.write_text(payload)
        count = len(graph["nodes"])
        sizes = graph["componentSizes"]
        print(f"{campus_id}: {count:,} nodes, {len(graph['edges']):,} edges, "
              f"{len(sizes)} components; largest {sizes[0]:,} nodes ({sizes[0] / count:.1%})")


if __name__ == "__main__":
    main()
