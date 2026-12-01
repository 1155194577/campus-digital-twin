import initManifold, { type Manifold } from "manifold-3d";
import { BufferGeometry, Float32BufferAttribute, Mesh } from "three";
import { STLExporter } from "three/addons/exporters/STLExporter.js";
import { printerBed } from "./campus-stl.ts";

export type MaskStyle = "petals" | "rings" | "spiral";

export type MaskParams = {
  style: MaskStyle;
  holes: number;
  holeRadius: number;
  patternRadius: number;
  bulbRadius: number;
  maskDistance: number;
  wallDistance: number;
};

export type Hole = { x: number; y: number; radius: number };

export type IlluminationMap = {
  columns: number;
  rows: number;
  extent: number;
  energy: Float32Array;
  peak: number;
  mean: number;
  contrast: number;
  symmetry: number;
  coverage: number;
};

export type MaskDesign = {
  params: MaskParams;
  map: IlluminationMap;
  score: number;
  candidates: number;
};

export const maskStyles: MaskStyle[] = ["petals", "rings", "spiral"];

export const defaultMaskParams: MaskParams = {
  style: "petals",
  holes: 7,
  holeRadius: 7,
  patternRadius: 55,
  bulbRadius: 35,
  maskDistance: 55,
  wallDistance: 420,
};

const maskThickness = 4;
const collarHeight = 20;
const maskMargin = 12;

function mulberry32(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function maskRadius(params: Pick<MaskParams, "patternRadius">) {
  return params.patternRadius + maskMargin;
}

export function maskHoles(style: MaskStyle, holes: number, holeRadius: number, patternRadius: number): Hole[] {
  const result: Hole[] = [];
  const count = Math.max(3, Math.round(holes));
  if (style === "petals") {
    const tier = patternRadius * 0.58;
    for (let i = 0; i < count; i++) {
      const angle = (2 * Math.PI * i) / count;
      result.push({ x: tier * Math.cos(angle), y: tier * Math.sin(angle), radius: holeRadius });
    }
    result.push({ x: 0, y: 0, radius: holeRadius * 1.5 });
  } else if (style === "rings") {
    for (let ring = 0; ring < 3; ring++) {
      const ringRadius = patternRadius * (0.32 + 0.34 * ring);
      const points = Math.max(4, Math.round((2 * Math.PI * ringRadius) / (2.7 * holeRadius)));
      const offset = ring % 2 === 0 ? 0 : Math.PI / points;
      for (let i = 0; i < points; i++) {
        const angle = offset + (2 * Math.PI * i) / points;
        result.push({ x: ringRadius * Math.cos(angle), y: ringRadius * Math.sin(angle), radius: holeRadius * (ring === 1 ? 0.7 : 1) });
      }
    }
  } else {
    let angle = 0;
    let radius = 0;
    const pitch = 2.4 * holeRadius;
    while (radius <= patternRadius) {
      const step = pitch / Math.max(hypot(radius, pitch), 1);
      result.push({ x: radius * Math.cos(angle), y: radius * Math.sin(angle), radius: holeRadius * (0.6 + 0.4 * (radius / patternRadius)) });
      angle += step;
      radius += (pitch / (2 * Math.PI)) * step;
    }
  }
  return result;
}

const hypot = (x: number, y: number) => Math.sqrt(x * x + y * y);

export function simulateIlluminance(
  params: MaskParams,
  options: { rays?: number; resolution?: number; seed?: number } = {},
): IlluminationMap {
  const { bulbRadius, maskDistance, wallDistance, patternRadius } = params;
  const rays = options.rays ?? 80000;
  const resolution = options.resolution ?? 120;
  const random = mulberry32(options.seed ?? 20250601);
  const holes = maskHoles(params.style, params.holes, params.holeRadius, params.patternRadius);
  const shadeRadius = maskRadius(params);
  const magnification = (maskDistance + wallDistance) / maskDistance;
  const penumbra = (wallDistance * bulbRadius) / maskDistance;
  const extent = 2 * (patternRadius * magnification + penumbra + 0.15 * patternRadius);
  const columns = resolution, rows = resolution;
  const energy = new Float32Array(columns * rows);
  const wallZ = maskDistance + wallDistance;
  const cellSize = extent / columns;

  for (let ray = 0; ray < rays; ray++) {
    const z = 2 * random() - 1;
    const azimuth = 2 * Math.PI * random();
    const radial = Math.sqrt(1 - z * z);
    const px = bulbRadius * radial * Math.cos(azimuth);
    const py = bulbRadius * radial * Math.sin(azimuth);
    const pz = bulbRadius * z;
    const nx = px / bulbRadius, ny = py / bulbRadius, nz = pz / bulbRadius;
    const diskR = Math.sqrt(random());
    const diskA = 2 * Math.PI * random();
    const tx = ny, ty = -nz, tz = nx;
    let bx = ty * nz - tz * ny, by = tz * nx - tx * nz, bz = tx * ny - ty * nx;
    const bLen = hypot(hypot(bx, by), bz) || 1;
    bx /= bLen; by /= bLen; bz /= bLen;
    const diskX = diskR * Math.cos(diskA), diskY = diskR * Math.sin(diskA);
    let dx = nx + diskX * tx + diskY * bx;
    let dy = ny + diskX * ty + diskY * by;
    let dz = nz + diskX * tz + diskY * bz;
    const dLen = hypot(hypot(dx, dy), dz);
    dx /= dLen; dy /= dLen; dz /= dLen;
    if (dz <= 0.02) continue;
    const tMask = (maskDistance - pz) / dz;
    if (tMask <= 0) continue;
    const hx = px + tMask * dx, hy = py + tMask * dy;
    const ringDistance = hypot(hx, hy);
    let passes = ringDistance > shadeRadius;
    if (!passes) {
      for (const hole of holes) {
        if (hypot(hx - hole.x, hy - hole.y) <= hole.radius) {
          passes = true;
          break;
        }
      }
    }
    if (!passes) continue;
    const tWall = (wallZ - pz) / dz;
    const wx = px + tWall * dx, wy = py + tWall * dy;
    const distanceToWall = tWall;
    const contribution = (dz / (distanceToWall * distanceToWall)) * 1e6;
    const gx = (wx + extent / 2) / cellSize;
    const gy = (wy + extent / 2) / cellSize;
    const x0 = Math.floor(gx), y0 = Math.floor(gy);
    const fx = gx - x0, fy = gy - y0;
    for (let oy = 0; oy <= 1; oy++) {
      for (let ox = 0; ox <= 1; ox++) {
        const cx = x0 + ox, cy = y0 + oy;
        if (cx < 0 || cy < 0 || cx >= columns || cy >= rows) continue;
        const weight = (ox ? fx : 1 - fx) * (oy ? fy : 1 - fy);
        energy[cy * columns + cx] += contribution * weight;
      }
    }
  }

  let peak = 0, sum = 0;
  for (let i = 0; i < energy.length; i++) {
    if (energy[i] > peak) peak = energy[i];
    sum += energy[i];
  }
  const mean = sum / energy.length;
  let variance = 0;
  for (let i = 0; i < energy.length; i++) variance += (energy[i] - mean) ** 2;
  const contrast = peak > 0 ? Math.sqrt(variance / energy.length) / Math.max(mean, 1e-9) : 0;
  let symmetryError = 0;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < Math.floor(columns / 2); x++) {
      symmetryError += Math.abs(energy[y * columns + x] - energy[y * columns + (columns - 1 - x)]);
    }
  }
  const symmetry = peak > 0 ? 1 - symmetryError / (2 * peak * rows * Math.floor(columns / 2)) : 0;
  let lit = 0;
  for (let i = 0; i < energy.length; i++) if (energy[i] > 0.06 * peak) lit++;
  const coverage = lit / energy.length;

  return { columns, rows, extent, energy, peak, mean, contrast, symmetry, coverage };
}

export function eleganceScore(map: IlluminationMap) {
  return 0.45 * Math.max(0, map.symmetry) + 0.35 * Math.min(1, map.contrast / 1.1) + 0.2 * Math.min(1, map.coverage / 0.42);
}

export function designMask(
  base: MaskParams,
  options: { rays?: number; resolution?: number } = {},
): MaskDesign {
  let best: MaskDesign | null = null;
  let candidates = 0;
  for (const style of maskStyles) {
    for (const holes of [5, 6, 7, 8, 9]) {
      for (const holeScale of [0.7, 1, 1.3]) {
        const params: MaskParams = { ...base, style, holes, holeRadius: base.holeRadius * holeScale };
        const map = simulateIlluminance(params, options);
        const score = eleganceScore(map);
        candidates++;
        if (!best || score > best.score) best = { params, map, score, candidates: 0 };
      }
    }
  }
  if (!best) throw new Error("No mask candidates were evaluated.");
  return { ...best, candidates };
}

type SolidKernel = Awaited<ReturnType<typeof initManifold>>;
let kernel: Promise<SolidKernel> | null = null;

function loadSolidKernel() {
  return kernel ??= initManifold().then(module => {
    module.setup();
    return module;
  });
}

export type MaskPrintStats = {
  widthMm: number;
  depthMm: number;
  heightMm: number;
  triangles: number;
  fitsBed: boolean;
  bytes: number;
};

export async function buildMaskSTL(params: MaskParams): Promise<{ data: Uint8Array; stats: MaskPrintStats }> {
  const { CrossSection, Manifold } = await loadSolidKernel();
  const holes = maskHoles(params.style, params.holes, params.holeRadius, params.patternRadius);
  const shadeRadius = maskRadius(params);
  const shade = CrossSection.circle(shadeRadius, 96);
  const holeShapes = holes.map(hole => CrossSection.circle(hole.radius, 28).translate([hole.x, hole.y]));
  const plate = shade.subtract(CrossSection.union(holeShapes));
  const collarOuter = params.bulbRadius * 0.92;
  const collarInner = params.bulbRadius * 0.62;
  const collar = CrossSection.circle(collarOuter, 80).subtract(CrossSection.circle(collarInner, 80));
  const parts: Manifold[] = [];
  const plateSolid = plate.extrude(maskThickness);
  const collarSolid = collar.extrude(collarHeight).translate([0, 0, -collarHeight]);
  parts.push(plateSolid, collarSolid);
  shade.delete(); holeShapes.forEach(h => h.delete()); collar.delete();
  plate.delete();
  const model = Manifold.union(parts);
  parts.forEach(p => p.delete());
  if (model.status() !== "NoError" || model.isEmpty()) {
    model.delete();
    throw new Error("Mask solid is not printable.");
  }
  const bounds = model.boundingBox();
  const mesh = model.getMesh() as unknown as { vertProperties: Float32Array; triVerts: Uint32Array };
  model.delete();
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(mesh.vertProperties, 3));
  const indices = Array.from(mesh.triVerts);
  for (let i = 0; i < indices.length; i += 3) [indices[i + 1], indices[i + 2]] = [indices[i + 2], indices[i + 1]];
  geometry.setIndex(indices);
  const parsed = new STLExporter().parse(new Mesh(geometry), { binary: true }) as DataView;
  geometry.dispose();
  const data = new Uint8Array(parsed.buffer, parsed.byteOffset, parsed.byteLength);
  const triangles = (data.byteLength - 84) / 50;
  const widthMm = Math.round(bounds.max[0] - bounds.min[0]);
  const depthMm = Math.round(bounds.max[1] - bounds.min[1]);
  const heightMm = Math.round(bounds.max[2] - bounds.min[2]);
  return {
    data,
    stats: {
      widthMm,
      depthMm,
      heightMm,
      triangles,
      fitsBed: widthMm <= printerBed.width && depthMm <= printerBed.depth && heightMm <= printerBed.height,
      bytes: data.byteLength,
    },
  };
}
