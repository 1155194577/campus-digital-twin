import type { Point } from "./types";

function contains(ring: Point[], [x, z]: Point) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, az] = ring[j], [bx, bz] = ring[i];
    if ((az > z) !== (bz > z) && x < ax + (bx - ax) * (z - az) / (bz - az)) inside = !inside;
  }
  return inside;
}

export function pathSegmentsInRing(path: Point[], ring: Point[]): [Point, Point][] {
  const minX = Math.min(...ring.map(([x]) => x)), maxX = Math.max(...ring.map(([x]) => x));
  const minZ = Math.min(...ring.map(([, z]) => z)), maxZ = Math.max(...ring.map(([, z]) => z));
  const segments: [Point, Point][] = [];
  for (let i = 1; i < path.length; i++) {
    const [x, z] = path[i - 1], [endX, endZ] = path[i];
    if (Math.max(x, endX) < minX || Math.min(x, endX) > maxX ||
        Math.max(z, endZ) < minZ || Math.min(z, endZ) > maxZ) continue;
    const dx = endX - x, dz = endZ - z;
    if (!dx && !dz) continue;
    const cuts = [0, 1];
    for (let k = 0, j = ring.length - 1; k < ring.length; j = k++) {
      const [ax, az] = ring[j], [bx, bz] = ring[k];
      const ex = bx - ax, ez = bz - az;
      const cross = dx * ez - dz * ex;
      if (!cross) continue;
      const t = ((ax - x) * ez - (az - z) * ex) / cross;
      const u = ((ax - x) * dz - (az - z) * dx) / cross;
      if (t > 0 && t < 1 && u >= 0 && u <= 1) cuts.push(t);
    }
    cuts.sort((a, b) => a - b);
    const pointAt = (t: number): Point => [x + t * dx, z + t * dz];
    for (let k = 1; k < cuts.length; k++) {
      const start = cuts[k - 1], end = cuts[k];
      if (end - start > 1e-9 && contains(ring, pointAt((start + end) / 2))) {
        segments.push([pointAt(start), pointAt(end)]);
      }
    }
  }
  return segments;
}
