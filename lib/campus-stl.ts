import initManifold, { type CrossSection, type Manifold } from "manifold-3d";
import polygonClipping, { type Polygon } from "polygon-clipping";
import { BufferGeometry, Float32BufferAttribute, Mesh } from "three";
import { STLExporter } from "three/addons/exporters/STLExporter.js";
import { terrainHeight, type CampusTerrain } from "./campus-terrain.ts";
import type { Campus, Feature, Point } from "./types";

export const printerBed = { width: 220, depth: 220, height: 250 };
const baseThickness = 4;
const minimumPrintedSide = 1.5;
const terrainBudget = 150;
const rasterPitch = 0.75;

export type PrintBounds = { minX: number; minZ: number; maxX: number; maxZ: number };
export type PrintTerrain = CampusTerrain & { cellSize: number };

export type PrintStats = {
  width: number;
  depth: number;
  height: number;
  triangles: number;
  buildings: number;
  skipped: number;
  bytes: number;
};

export type PrintModel = {
  data: Uint8Array;
  filename: string;
  stats: PrintStats;
  notes: string[];
};

export type PrintOptions = {
  targetSize?: number;
  terrain?: PrintTerrain | null;
  filename?: string;
};

type SolidKernel = Awaited<ReturnType<typeof initManifold>>;
type HeightGrid = { columns: number; rows: number; heights: Float64Array };
type Building = { rings: Polygon; left: number; right: number; top: number; bottom: number; roof: number };
type SolidMesh = { vertProperties: Float32Array; triVerts: Uint32Array };
let kernel: Promise<SolidKernel> | undefined;

function loadSolidKernel() {
  return kernel ??= initManifold().then(module => {
    module.setup();
    return module;
  }).catch((error: unknown) => {
    kernel = undefined;
    throw error;
  });
}

function signedArea(ring: Point[]) {
  return ring.reduce((sum, [x, z], i) => {
    const [u, v] = ring[(i + 1) % ring.length];
    return sum + x * v - u * z;
  }, 0) / 2;
}

function makeTerrainGrid(terrain: PrintTerrain, bounds: PrintBounds, scale: number) {
  const spanX = bounds.maxX - bounds.minX, spanZ = bounds.maxZ - bounds.minZ;
  const columns = Math.min(terrainBudget, Math.max(2, Math.ceil(spanX / terrain.cellSize) + 1));
  const rows = Math.min(terrainBudget, Math.max(2, Math.ceil(spanZ / terrain.cellSize) + 1));
  const heights = new Float64Array(columns * rows);
  let minHeight = Infinity;
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < columns; col++) {
      const height = terrainHeight(terrain, bounds.minX + col * spanX / (columns - 1), bounds.minZ + row * spanZ / (rows - 1));
      heights[row * columns + col] = height;
      minHeight = Math.min(minHeight, height);
    }
  }
  return { columns, rows, heights: heights.map(height => baseThickness + (height - minHeight) * scale) };
}

function closedHeightfield(grid: HeightGrid, width: number, depth: number): SolidMesh {
  const { columns, rows, heights } = grid;
  const positions: number[] = [];
  const triangles: number[] = [];
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < columns; col++) {
      positions.push(col * width / (columns - 1), row * depth / (rows - 1), heights[row * columns + col]);
      if (row + 1 < rows && col + 1 < columns) {
        const a = row * columns + col;
        triangles.push(a, a + 1, a + columns, a + 1, a + columns + 1, a + columns);
      }
    }
  }
  const rim: number[] = [];
  for (let col = 0; col < columns - 1; col++) rim.push(col);
  for (let row = 0; row < rows - 1; row++) rim.push(row * columns + columns - 1);
  for (let col = columns - 1; col > 0; col--) rim.push((rows - 1) * columns + col);
  for (let row = rows - 1; row > 0; row--) rim.push(row * columns);
  const bottom = positions.length / 3;
  for (const a of rim) positions.push(positions[3 * a], positions[3 * a + 1], 0);
  const center = positions.length / 3;
  positions.push(width / 2, depth / 2, 0);
  for (let i = 0; i < rim.length; i++) {
    const next = (i + 1) % rim.length;
    triangles.push(rim[i], bottom + i, bottom + next, rim[i], bottom + next, rim[next], center, bottom + next, bottom + i);
  }
  return {
    vertProperties: new Float32Array(positions),
    triVerts: new Uint32Array(triangles),
  };
}

function roofGround(grid: HeightGrid | null, width: number, depth: number, left: number, right: number, top: number, bottom: number) {
  if (!grid) return baseThickness;
  const { heights, columns, rows } = grid;
  const x = (columns - 1) / width, y = (rows - 1) / depth;
  let highest = baseThickness;
  for (let row = Math.max(0, Math.floor(top * y)); row <= Math.min(rows - 1, Math.ceil(bottom * y)); row++) {
    for (let col = Math.max(0, Math.floor(left * x)); col <= Math.min(columns - 1, Math.ceil(right * x)); col++) {
      highest = Math.max(highest, heights[row * columns + col]);
    }
  }
  return highest;
}

function insideFootprint(rings: Polygon, x: number, y: number) {
  let inside = false;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [a, b] = ring[i], [c, d] = ring[j];
      if ((b > y) !== (d > y) && x < a + (c - a) * (y - b) / (d - b)) inside = !inside;
    }
  }
  return inside;
}

function rasterSolid(terrain: HeightGrid | null, buildings: Building[], width: number, depth: number) {
  const columns = Math.ceil(width / rasterPitch) + 1, rows = Math.ceil(depth / rasterPitch) + 1;
  const stepX = width / (columns - 1), stepY = depth / (rows - 1);
  const heights = new Float64Array(columns * rows).fill(baseThickness);
  if (terrain) {
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < columns; col++) {
        const x = col * (terrain.columns - 1) / (columns - 1), y = row * (terrain.rows - 1) / (rows - 1);
        const i = Math.min(Math.floor(x), terrain.columns - 2), j = Math.min(Math.floor(y), terrain.rows - 2);
        const u = x - i, v = y - j, a = j * terrain.columns + i;
        const nw = terrain.heights[a], ne = terrain.heights[a + 1];
        const sw = terrain.heights[a + terrain.columns], se = terrain.heights[a + terrain.columns + 1];
        heights[row * columns + col] = u + v <= 1 ? nw + u * (ne - nw) + v * (sw - nw)
          : se + (1 - u) * (sw - se) + (1 - v) * (ne - se);
      }
    }
  }
  let included = 0;
  for (const { rings, left, right, top, bottom, roof } of buildings) {
    let sampled = false;
    for (let row = Math.ceil(top / stepY); row <= Math.min(rows - 1, Math.floor(bottom / stepY)); row++) {
      for (let col = Math.ceil(left / stepX); col <= Math.min(columns - 1, Math.floor(right / stepX)); col++) {
        if (!insideFootprint(rings, col * stepX, row * stepY)) continue;
        const i = row * columns + col;
        heights[i] = Math.max(heights[i], roof);
        sampled = true;
      }
    }
    if (sampled) included++;
  }
  return { mesh: closedHeightfield({ columns, rows, heights }, width, depth), included };
}

async function exactSTL(terrain: HeightGrid | null, buildings: Building[], width: number, depth: number) {
  const { CrossSection, Manifold, Mesh } = await loadSolidKernel();
  const parts: Manifold[] = [];
  try {
    parts.push(terrain ? new Manifold(new Mesh({ numProp: 3, ...closedHeightfield(terrain, width, depth) }))
      : Manifold.cube([width, depth, baseThickness]));
    for (const { rings, roof } of buildings) {
      const footprint = new CrossSection(rings, "EvenOdd");
      try {
        parts.push(footprint.extrude(roof));
      } finally {
        footprint.delete();
      }
    }
    const model = Manifold.union(parts);
    try {
      if (model.status() !== "NoError" || model.isEmpty()) return null;
      return exportSTL(model.getMesh(), depth);
    } finally {
      model.delete();
    }
  } finally {
    for (const part of parts) part.delete();
  }
}

function exportSTL({ vertProperties, triVerts }: SolidMesh, depth: number) {
  const geometry = new BufferGeometry();
  const positions = new Float32BufferAttribute(vertProperties, 3);
  const southEdge = Math.fround(depth);
  for (let i = 0; i < positions.count; i++) positions.setY(i, southEdge - positions.getY(i));
  geometry.setAttribute("position", positions);
  const indices = Array.from(triVerts);
  for (let i = 0; i < indices.length; i += 3) [indices[i + 1], indices[i + 2]] = [indices[i + 2], indices[i + 1]];
  geometry.setIndex(indices);
  try {
    const parsed = new STLExporter().parse(new Mesh(geometry), { binary: true }) as DataView;
    return new Uint8Array(parsed.buffer, parsed.byteOffset, parsed.byteLength);
  } finally {
    geometry.dispose();
  }
}

function inspectSTL(data: Uint8Array) {
  if (data.byteLength < 84) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const triangles = view.getUint32(80, true);
  if (triangles < 4 || 84 + 50 * triangles !== data.byteLength) return null;
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  const vertices = new Map<string, number>();
  const edges = new Map<number, number>();
  const stride = triangles * 3;
  let volume = 0;
  for (let face = 0; face < triangles; face++) {
    const position = 96 + 50 * face;
    const points: number[][] = [];
    const ids: number[] = [];
    for (let corner = 0; corner < 3; corner++) {
      const point: number[] = [];
      for (let axis = 0; axis < 3; axis++) {
        const coordinate = view.getFloat32(position + 12 * corner + 4 * axis, true);
        if (!Number.isFinite(coordinate)) return null;
        point.push(coordinate);
        min[axis] = Math.min(min[axis], coordinate);
        max[axis] = Math.max(max[axis], coordinate);
      }
      const key = point.join(",");
      let id = vertices.get(key);
      if (id === undefined) {
        id = vertices.size;
        vertices.set(key, id);
      }
      ids.push(id);
      points.push(point);
    }
    const [[ax, ay, az], [bx, by, bz], [cx, cy, cz]] = points;
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    if (nx === 0 && ny === 0 && nz === 0) return null;
    volume += (ax * nx + ay * ny + az * nz) / 6;
    for (let corner = 0; corner < 3; corner++) {
      const a = ids[corner], b = ids[(corner + 1) % 3], direction = a < b ? 1 : -1;
      const key = Math.min(a, b) * stride + Math.max(a, b);
      const previous = edges.get(key);
      if (previous === undefined) edges.set(key, direction);
      else if (previous === -direction) edges.set(key, 0);
      else return null;
    }
  }
  if (!(volume > 0) || min.some(coordinate => coordinate !== 0)) return null;
  for (const edge of edges.values()) if (edge !== 0) return null;
  const [width, depth, height] = max;
  if (width > printerBed.width || depth > printerBed.depth || height > printerBed.height) return null;
  return { width, depth, height, triangles, bytes: data.byteLength };
}

function prepareCampusPrint(campus: Campus, bounds: PrintBounds, options: PrintOptions) {
  const targetSize = Math.min(options.targetSize ?? 120, printerBed.width);
  const spanX = bounds.maxX - bounds.minX, spanZ = bounds.maxZ - bounds.minZ;
  if (!Number.isFinite(spanX) || !Number.isFinite(spanZ) || spanX <= 0 || spanZ <= 0) throw new Error("The selected area is empty.");
  if (!Number.isFinite(targetSize) || targetSize <= 0) throw new Error("Choose a positive model size.");
  const scale = targetSize / Math.max(spanX, spanZ);
  const width = spanX * scale, depth = spanZ * scale;
  const terrain = options.terrain ? makeTerrainGrid(options.terrain, bounds, scale) : null;
  const clipRect: Polygon = [[[bounds.minX, bounds.minZ], [bounds.maxX, bounds.minZ], [bounds.maxX, bounds.maxZ], [bounds.minX, bounds.maxZ]]];
  const buildings: Building[] = [];
  let skipped = 0;

  for (const feature of campus.features) {
    if (feature.kind !== "building") continue;
    const xs = feature.points.map(([x]) => x), zs = feature.points.map(([, z]) => z);
    if (Math.max(...xs) <= bounds.minX || Math.min(...xs) >= bounds.maxX ||
        Math.max(...zs) <= bounds.minZ || Math.min(...zs) >= bounds.maxZ) continue;
    if (feature.points.length < 3 || Math.abs(signedArea(feature.points)) < 0.05) continue;

    let clipped;
    try {
      clipped = polygonClipping.intersection([feature.points, ...feature.holes ?? []], clipRect);
    } catch {
      continue;
    }
    for (const polygon of clipped) {
      const rings = polygon.map(ring => ring.slice(0, -1).map(([x, z]): Point => [
        Math.min(width, Math.max(0, (x - bounds.minX) * scale)),
        Math.min(depth, Math.max(0, (z - bounds.minZ) * scale)),
      ]));
      const px = rings[0].map(([x]) => x), py = rings[0].map(([, y]) => y);
      const left = Math.min(...px), right = Math.max(...px), top = Math.min(...py), bottom = Math.max(...py);
      if (Math.min(right - left, bottom - top) < minimumPrintedSide) {
        skipped += 1;
        continue;
      }
      const roof = roofGround(terrain, width, depth, left, right, top, bottom) + Math.max(feature.height * scale, 1.2);
      buildings.push({ rings, left, right, top, bottom, roof });
    }
  }
  if (!buildings.length) throw new Error("No buildings large enough to print were found in that area. Try a bigger selection.");
  if (buildings.some(({ roof }) => roof > printerBed.height) || terrain?.heights.some(height => height > printerBed.height)) {
    throw new Error("The model exceeds the 220 × 220 × 250 mm build volume even at the requested size. Try a smaller model size.");
  }

  const notes: string[] = [];
  if (skipped) notes.push(`${skipped} structure${skipped === 1 ? " was" : "s were"} below the 1.5 mm printable-detail floor and left out.`);
  if (terrain) notes.push("Heights follow the Lands Department 5 m terrain model; survey-grade accuracy is not implied.");
  return { width, depth, scale, terrain, buildings, skipped, notes };
}

export async function buildCampusSTL(campus: Campus, bounds: PrintBounds, options: PrintOptions = {}): Promise<PrintModel> {
  const print = prepareCampusPrint(campus, bounds, options);
  const { width, depth, terrain, buildings, notes } = print;
  let { skipped } = print;
  let included = buildings.length;
  let data = await exactSTL(terrain, buildings, width, depth).catch(() => null);
  let stats = data && inspectSTL(data);
  if (!stats) {
    const raster = rasterSolid(terrain, buildings, width, depth);
    included = raster.included;
    if (!included) throw new Error("No buildings were wide enough for the simplified mesh. Try a larger model size.");
    notes.push("Used simplified building outlines to produce a closed printable solid.");
    const omitted = buildings.length - included;
    if (omitted) {
      skipped += omitted;
      notes.push(`${omitted} structure${omitted === 1 ? " was" : "s were"} too narrow to capture in the simplified mesh.`);
    }
    data = exportSTL(raster.mesh, depth);
    stats = inspectSTL(data);
  }
  if (!data || !stats) throw new Error("Could not build a solid model. Try a different area or model size.");
  return {
    data,
    filename: options.filename ?? `${campus.id}-print.stl`,
    stats: { ...stats, buildings: included, skipped },
    notes,
  };
}

function roadPolygons(points: Point[], halfWidth: number): Polygon[] {
  const polygons: Polygon[] = [];
  for (let i = 1; i < points.length; i++) {
    const [x, y] = points[i - 1], [u, v] = points[i];
    const length = Math.hypot(u - x, v - y);
    if (length === 0) continue;
    const dx = (u - x) * halfWidth / length, dy = (v - y) * halfWidth / length;
    polygons.push([[
      [x - dx + dy, y - dy - dx], [u + dx + dy, v + dy - dx],
      [u + dx - dy, v + dy + dx], [x - dx - dy, y - dy + dx],
    ]]);
  }
  return polygons;
}

function roadWidth(category: string) {
  if (/^(motorway|secondary|tertiary)/.test(category)) return 8;
  if (/^(residential|service|unclassified)$/.test(category)) return 5;
  return 2;
}

function hasDegenerateFace({ vertProperties: points, triVerts: faces }: SolidMesh) {
  for (let i = 0; i < faces.length; i += 3) {
    const a = 3 * faces[i], b = 3 * faces[i + 1], c = 3 * faces[i + 2];
    const x = points[b] - points[a], y = points[b + 1] - points[a + 1], z = points[b + 2] - points[a + 2];
    const u = points[c] - points[a], v = points[c + 1] - points[a + 1], w = points[c + 2] - points[a + 2];
    if ((y * w - z * v) ** 2 + (z * u - x * w) ** 2 + (x * v - y * u) ** 2 <= 1e-20) return true;
  }
  return false;
}

export async function buildCampusColorMeshes(campus: Campus, bounds: PrintBounds, options: PrintOptions) {
  const { width, depth, scale, terrain, buildings } = prepareCampusPrint(campus, bounds, options);
  const { CrossSection, Manifold, Mesh } = await loadSolidKernel();
  const resources: (CrossSection | Manifold)[] = [];
  const own = <T extends CrossSection | Manifold>(value: T): T => {
    resources.push(value);
    return value;
  };
  const relief = 0.6;
  const ceiling = printerBed.height + relief;
  const surfaceZ = terrain?.heights.reduce((highest, value) => Math.max(highest, value), baseThickness) ?? baseThickness;
  const rect: Polygon = [[[0, 0], [width, 0], [width, depth], [0, depth]]];
  const project = (ring: Point[]): Point[] => ring.map(([x, z]) => [(x - bounds.minX) * scale, (z - bounds.minZ) * scale]);

  try {
    const plate = own(new CrossSection(rect, "EvenOdd"));
    const footprint = (kind: Exclude<Feature["kind"], "building">) => {
      const sections: CrossSection[] = [];
      for (const feature of campus.features) {
        if (feature.kind !== kind || !feature.points.length) continue;
        const points = project(feature.points);
        const pad = kind === "road" ? Math.max(0.45, roadWidth(feature.category) * scale / 2) : 0;
        if (points.every(([x]) => x < -pad) || points.every(([x]) => x > width + pad) ||
            points.every(([, y]) => y < -pad) || points.every(([, y]) => y > depth + pad)) continue;
        const polygons = kind === "road" ? roadPolygons(points, pad) : [[points, ...(feature.holes ?? []).map(project)]];
        for (const rings of polygons) {
          if (rings[0].length >= 3) sections.push(own(new CrossSection(rings, "EvenOdd")));
        }
      }
      if (!sections.length) return own(plate.subtract(plate));
      return own(own(own(CrossSection.union(sections)).intersect(plate)).simplify(0.02));
    };
    const solidTolerance = 0.0001;
    const ground = own(own(terrain ? new Manifold(new Mesh({ numProp: 3, ...closedHeightfield(terrain, width, depth) }))
      : Manifold.cube([width, depth, baseThickness])).setTolerance(solidTolerance));
    const extrude = (area: CrossSection, height: number) => own(own(area.extrude(height)).setTolerance(solidTolerance));
    const towers = own(Manifold.union(buildings.map(({ rings, roof }) => extrude(own(new CrossSection(rings, "EvenOdd")), roof))));
    const buildingsAboveGround = own(towers.subtract(ground));
    const roadArea = footprint("road");
    const waterArea = own(footprint("water").subtract(roadArea));
    const greenArea = own(footprint("park").subtract(own(roadArea.add(waterArea))));
    const separatePointContacts = (area: CrossSection) => area.isEmpty() ? area : own(area.offset(-0.02, "Square"));
    const roads = separatePointContacts(roadArea), water = separatePointContacts(waterArea), green = separatePointContacts(greenArea);
    const belowSurface = own(ground.translate([0, 0, -relief]));
    const cutInlay = (solid: Manifold, area: CrossSection) => {
      if (area.isEmpty()) return [null, solid] as const;
      const cutter = own(Manifold.difference([extrude(area, ceiling), belowSurface, towers]));
      const [inlay, rest] = solid.split(cutter);
      return [own(inlay), own(rest)] as const;
    };
    const [waterSolid, groundWithoutWater] = cutInlay(ground, water);
    const [greenSolid, groundWithoutInlays] = cutInlay(groundWithoutWater, green);
    const roadRelief = Math.min(relief, printerBed.height - surfaceZ);
    const groundWithRoads = roads.isEmpty() || roadRelief <= 0 ? groundWithoutInlays : (() => {
      const raised = own(ground.translate([0, 0, roadRelief]));
      const roadSolid = own(own(raised.intersect(extrude(roads, ceiling))).subtract(towers));
      return own(groundWithoutInlays.add(roadSolid));
    })();
    const invalidSolid = "Could not separate this area into solid color parts. Try a different area or model size.";
    const meshes = [groundWithRoads, buildingsAboveGround, waterSolid, greenSolid].map(solid => {
      if (solid && solid.status() !== "NoError") throw new Error(invalidSolid);
      if (!solid || solid.isEmpty()) return null;
      // Revalidate the float32 mesh so subprecision edges collapse before export.
      let closed = own(Manifold.ofMesh(solid.getMesh()));
      let mesh = closed.getMesh();
      if (closed.status() !== "NoError" || closed.isEmpty()) throw new Error(invalidSolid);
      if (hasDegenerateFace(mesh)) {
        const { vertProperties, triVerts, mergeFromVert, mergeToVert } = mesh;
        const geometry = new Mesh({ numProp: 3, vertProperties, triVerts, mergeFromVert, mergeToVert });
        closed = own(own(Manifold.ofMesh(geometry)).simplify(solidTolerance));
        mesh = closed.getMesh();
        if (closed.status() !== "NoError" || closed.isEmpty() || hasDegenerateFace(mesh)) throw new Error(invalidSolid);
      }
      return mesh;
    });
    if (!meshes[0] || !meshes[1]) throw new Error(invalidSolid);
    return { depth, meshes };
  } finally {
    for (const resource of resources.reverse()) resource.delete();
  }
}
