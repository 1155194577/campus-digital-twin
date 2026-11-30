import polygonClipping from "polygon-clipping";
import { BufferGeometry, ExtrudeGeometry, Float32BufferAttribute, Group, Mesh, Shape, Vector2 } from "three";
import { STLExporter } from "three/addons/exporters/STLExporter.js";
import type { Campus, Point } from "./types";

export const printerBed = { width: 220, depth: 220, height: 250 };
const baseThickness = 4;
const minimumPrintedSide = 1.5;
const terrainBudget = 150;

export type PrintBounds = { minX: number; minZ: number; maxX: number; maxZ: number };
export type PrintTerrain = { width: number; depth: number; columns: number; rows: number; heights: Float32Array; cellSize: number };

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

function signedArea(ring: Point[]) {
  return ring.reduce((sum, [x, z], i) => {
    const [u, v] = ring[(i + 1) % ring.length];
    return sum + x * v - u * z;
  }, 0) / 2;
}

function sampleTerrain(terrain: PrintTerrain, x: number, z: number, offset: number) {
  const col = Math.min(terrain.columns - 1, Math.max(0, Math.round((x + terrain.width / 2) / terrain.cellSize)));
  const row = Math.min(terrain.rows - 1, Math.max(0, Math.round((z + terrain.depth / 2) / terrain.cellSize)));
  return terrain.heights[row * terrain.columns + col] - offset;
}

export function buildCampusSTL(campus: Campus, bounds: PrintBounds, options: PrintOptions = {}): PrintModel {
  const targetSize = Math.min(options.targetSize ?? 120, printerBed.width);
  const spanX = bounds.maxX - bounds.minX;
  const spanZ = bounds.maxZ - bounds.minZ;
  if (spanX <= 0 || spanZ <= 0) throw new Error("The selected area is empty.");
  const scale = targetSize / Math.max(spanX, spanZ);
  const terrain = options.terrain ?? null;

  let minHeight = Infinity;
  if (terrain) {
    for (const [x, z] of [[bounds.minX, bounds.minZ], [bounds.maxX, bounds.minZ], [bounds.minX, bounds.maxZ], [bounds.maxX, bounds.maxZ]] as Point[]) {
      minHeight = Math.min(minHeight, sampleTerrain(terrain, x, z, 0));
    }
  }

  const notes: string[] = [];
  const clipRect = [[[bounds.minX, bounds.minZ], [bounds.maxX, bounds.minZ], [bounds.maxX, bounds.maxZ], [bounds.minX, bounds.maxZ], [bounds.minX, bounds.minZ]]];
  const models = new Group();
  let included = 0;
  let skipped = 0;
  let topY = baseThickness;

  for (const feature of campus.features) {
    if (feature.kind !== "building") continue;
    const xs = feature.points.map(([x]) => x);
    const zs = feature.points.map(([, z]) => z);
    const left = Math.min(...xs), right = Math.max(...xs), top = Math.min(...zs), bottom = Math.max(...zs);
    if (right <= bounds.minX || left >= bounds.maxX || bottom <= bounds.minZ || top >= bounds.maxZ) continue;
    const closed = feature.points.length > 3 && feature.points[0].every((value, i) => value === feature.points[feature.points.length - 1][i]);
    const ring = closed ? feature.points.slice(0, -1) : [...feature.points];
    if (ring.length < 3 || Math.abs(signedArea(ring)) < 0.05) continue;
    let clipped: number[][][][] | null = null;
    try {
      clipped = polygonClipping.intersection([ring] as never, clipRect as never) as number[][][][];
    } catch {
      clipped = null;
    }
    if (!clipped?.length) continue;
    for (const polygon of clipped) {
      for (const outline of polygon) {
        const ox = outline.map(([x]) => x);
        const oz = outline.map(([, z]) => z);
        const sideX = (Math.max(...ox) - Math.min(...ox)) * scale;
        const sideZ = (Math.max(...oz) - Math.min(...oz)) * scale;
        if (Math.min(sideX, sideZ) < minimumPrintedSide) {
          skipped += 1;
          continue;
        }
        const centroidX = ox.reduce((sum, value) => sum + value, 0) / outline.length;
        const centroidZ = oz.reduce((sum, value) => sum + value, 0) / outline.length;
        const ground = terrain ? sampleTerrain(terrain, centroidX, centroidZ, minHeight) : 0;
        const height = Math.max(feature.height * scale, 1.2);
        const depth = baseThickness + ground * scale + height;
        const geometry = new ExtrudeGeometry(new Shape(outline.map(([x, z]) => new Vector2(x, z))), { depth, bevelEnabled: false });
        geometry.rotateX(Math.PI / 2);
        geometry.translate(0, depth, 0);
        models.add(new Mesh(geometry));
        topY = Math.max(topY, depth);
        included += 1;
      }
    }
  }
  if (!included) throw new Error("No buildings large enough to print were found in that area. Try a bigger selection.");
  if (skipped) notes.push(`${skipped} structure${skipped === 1 ? " was" : "s were"} below the 1.5 mm printable-detail floor and left out.`);
  if (terrain) notes.push("Heights follow the Lands Department 5 m terrain model; survey-grade accuracy is not implied.");

  const slab = new ExtrudeGeometry(new Shape([
    new Vector2(0, 0), new Vector2(spanX * scale, 0), new Vector2(spanX * scale, spanZ * scale), new Vector2(0, spanZ * scale),
  ]), { depth: baseThickness, bevelEnabled: false });
  slab.rotateX(Math.PI / 2);
  slab.translate(0, baseThickness, 0);
  models.add(new Mesh(slab));

  if (terrain) {
    const columns = Math.min(terrainBudget, Math.max(2, Math.ceil(spanX / 5) + 1));
    const rows = Math.min(terrainBudget, Math.max(2, Math.ceil(spanZ / 5) + 1));
    const positions: number[] = [];
    const indices: number[] = [];
    let reliefTop = baseThickness;
    const at = (col: number, row: number) => {
      const x = bounds.minX + (col / (columns - 1)) * spanX;
      const z = bounds.minZ + (row / (rows - 1)) * spanZ;
      const y = baseThickness + Math.max(0, sampleTerrain(terrain, x, z, minHeight)) * scale;
      reliefTop = Math.max(reliefTop, y);
      return [x * scale, y, z * scale];
    };
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < columns; col++) {
        const [x, y, z] = at(col, row);
        positions.push(x, y, z);
      }
    }
    for (let row = 0; row < rows - 1; row++) {
      for (let col = 0; col < columns - 1; col++) {
        const a = row * columns + col;
        indices.push(a, a + columns, a + 1, a + 1, a + columns, a + columns + 1);
      }
    }
    const skirt = (first: number, second: number) => {
      const x1 = positions[first * 3], y1 = positions[first * 3 + 1], z1 = positions[first * 3 + 2];
      const x2 = positions[second * 3], y2 = positions[second * 3 + 1], z2 = positions[second * 3 + 2];
      const start = positions.length / 3;
      positions.push(x1, y1, z1, x1, 0, z1, x2, y2, z2, x2, 0, z2);
      indices.push(start, start + 1, start + 2, start + 2, start + 1, start + 3);
    };
    for (let col = 0; col < columns - 1; col++) skirt(col, col + 1);
    for (let col = columns - 1; col > 0; col--) skirt((rows - 1) * columns + col, (rows - 1) * columns + col - 1);
    for (let row = rows - 1; row > 0; row--) skirt(row * columns + columns - 1, (row - 1) * columns + columns - 1);
    for (let row = 0; row < rows - 1; row++) skirt(row * columns, (row + 1) * columns);
    const relief = new BufferGeometry();
    relief.setAttribute("position", new Float32BufferAttribute(positions, 3));
    relief.setIndex(indices);
    models.add(new Mesh(relief));
    topY = Math.max(topY, reliefTop);
  }

  const exporter = new STLExporter();
  const parsed = exporter.parse(models, { binary: true }) as DataView;
  const buffer = parsed.buffer.slice(parsed.byteOffset, parsed.byteOffset + parsed.byteLength) as ArrayBuffer;
  const data = new Uint8Array(buffer);
  const width = spanX * scale, depth = spanZ * scale, height = topY;
  if (width > printerBed.width + 1e-6 || depth > printerBed.depth + 1e-6 || height > printerBed.height + 1e-6) {
    throw new Error("The model exceeds the 220 × 220 × 250 mm build volume even at the requested size.");
  }
  return {
    data,
    filename: options.filename ?? `${campus.id}-print.stl`,
    stats: {
      width,
      depth,
      height,
      triangles: Math.floor((data.byteLength - 84) / 50),
      buildings: included,
      skipped,
      bytes: data.byteLength,
    },
    notes,
  };
}
