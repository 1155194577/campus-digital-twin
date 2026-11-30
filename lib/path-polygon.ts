import type { Point } from "./types";

type Platform = { points: Point[]; height: number };
type SurfaceSegment = { start: Point; end: Point; height?: number };
type Vertex = [number, number, number];

const interpolate = ([x, z]: Point, [endX, endZ]: Point, fraction: number): Point =>
  fraction === 0 ? [x, z] : fraction === 1 ? [endX, endZ] : [x + (endX - x) * fraction, z + (endZ - z) * fraction];

function contains(ring: Point[], [x, z]: Point) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, az] = ring[j], [bx, bz] = ring[i];
    if ((az > z) !== (bz > z) && x < ax + (bx - ax) * (z - az) / (bz - az)) inside = !inside;
  }
  return inside;
}

export function pathSurfaceSegments(path: Point[], platforms: readonly Platform[]): SurfaceSegment[] {
  const surfaces = platforms.map(({ points, height }) => ({
    points, height,
    minX: Math.min(...points.map(([x]) => x)), maxX: Math.max(...points.map(([x]) => x)),
    minZ: Math.min(...points.map(([, z]) => z)), maxZ: Math.max(...points.map(([, z]) => z)),
  }));
  const segments: SurfaceSegment[] = [];
  for (let i = 1; i < path.length; i++) {
    const from = path[i - 1], to = path[i];
    const [x, z] = from, [endX, endZ] = to;
    const dx = endX - x, dz = endZ - z;
    if (!dx && !dz) continue;
    const nearby = surfaces.filter(({ minX, minZ, maxX, maxZ }) =>
      Math.max(x, endX) >= minX && Math.min(x, endX) <= maxX &&
      Math.max(z, endZ) >= minZ && Math.min(z, endZ) <= maxZ);
    if (!nearby.length) {
      segments.push({ start: from, end: to });
      continue;
    }
    const cuts = [0, 1];
    for (const { points } of nearby) {
      for (let k = 0, j = points.length - 1; k < points.length; j = k++) {
        const [ax, az] = points[j], [bx, bz] = points[k];
        const ex = bx - ax, ez = bz - az;
        const cross = dx * ez - dz * ex;
        if (!cross) continue;
        const t = ((ax - x) * ez - (az - z) * ex) / cross;
        const u = ((ax - x) * dz - (az - z) * dx) / cross;
        if (t > 1e-9 && t < 1 - 1e-9 && u >= 0 && u <= 1) cuts.push(t);
      }
    }
    cuts.sort((a, b) => a - b);
    const breaks = cuts.filter((t, index) => index === 0 || t - cuts[index - 1] > 1e-9);
    for (let k = 1; k < breaks.length; k++) {
      const a = breaks[k - 1], b = breaks[k];
      const midpoint = interpolate(from, to, (a + b) / 2);
      const heights = nearby.filter(({ points }) => contains(points, midpoint)).map(({ height }) => height);
      segments.push({
        start: interpolate(from, to, a), end: interpolate(from, to, b),
        height: heights.length ? Math.max(...heights) : undefined,
      });
    }
  }
  return segments;
}

export function pathOnPlatforms(path: Point[], platforms: readonly Platform[], groundAt: (point: Point) => number,
    sample: (start: Point, end: Point) => Point[]): Vertex[] | null {
  const segments = pathSurfaceSegments(path, platforms);
  if (!segments.some(({ height }) => height !== undefined)) return null;
  const vertices: Vertex[] = [];
  const add = ([x, z]: Point, y: number) => {
    const previous = vertices.at(-1);
    if (!previous || previous[0] !== x || previous[1] !== y || previous[2] !== z) vertices.push([x, y, z]);
  };
  const addGround = (start: Point, end: Point, startY = groundAt(start), endY = groundAt(end)) => {
    add(start, startY);
    const length = Math.hypot(end[0] - start[0], end[1] - start[1]);
    if (length > 0) {
      const startLift = startY - groundAt(start), endLift = endY - groundAt(end);
      for (const point of sample(start, end).slice(1, -1)) {
        const t = Math.hypot(point[0] - start[0], point[1] - start[1]) / length;
        add(point, groundAt(point) + startLift * (1 - t) + endLift * t);
      }
    }
    add(end, endY);
  };
  segments.forEach(({ start, end, height }, i) => {
    if (height !== undefined) {
      add(start, height);
      add(end, height);
      return;
    }
    const fromRoof = segments[i - 1]?.height, toRoof = segments[i + 1]?.height;
    const length = Math.hypot(end[0] - start[0], end[1] - start[1]);
    const approach = Math.min(1.5 / length, fromRoof !== undefined && toRoof !== undefined ? .5 : 1);
    const afterStart = fromRoof === undefined ? start : interpolate(start, end, approach);
    const beforeEnd = toRoof === undefined ? end : interpolate(start, end, 1 - approach);
    if (fromRoof !== undefined) addGround(start, afterStart, fromRoof);
    if (afterStart[0] !== beforeEnd[0] || afterStart[1] !== beforeEnd[1]) addGround(afterStart, beforeEnd);
    if (toRoof !== undefined) addGround(beforeEnd, end, undefined, toRoof);
  });
  return vertices;
}
