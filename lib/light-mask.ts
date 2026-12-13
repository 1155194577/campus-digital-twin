import initManifold from "manifold-3d";
import { BufferGeometry, Float32BufferAttribute, Mesh } from "three";
import { STLExporter } from "three/addons/exporters/STLExporter.js";
import { printerBed } from "./campus-stl.ts";

export type MaskStyle = "petals" | "rings" | "spiral" | "wave" | "moire";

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

type TraceOptions = { rays?: number; resolution?: number; seed?: number };

export const maskStyles: MaskStyle[] = ["petals", "rings", "spiral"];
export const shadeStyles: MaskStyle[] = ["petals", "rings", "spiral", "wave", "moire"];

// Wave lampshade: a cylindrical-coordinate parametric surface. The radius is a
// sinusoid of the azimuth theta and the height z, riding on a sinusoidal waist
// profile:
//   R0(z) = R_base + B * sin(pi * z / H)
//   r(theta, z) = R0(z) + A * sin(n * theta + k * z),  k = 2 * pi * twist / H
// n must be an integer so the surface closes seamlessly at theta = 0 and 2 pi;
// twist rotates the wave pattern helically as z rises (0 = vertical flutes).
export type WaveShadeParams = {
  baseRadius: number;
  waist: number;
  waves: number;
  amplitude: number;
  twist: number;
  height: number;
};

export const defaultWaveShadeParams: WaveShadeParams = {
  baseRadius: 45,
  waist: 10,
  waves: 8,
  amplitude: 6,
  twist: 0.5,
  height: 140,
};

export function clampWaveShadeParams(params: WaveShadeParams): WaveShadeParams {
  const baseRadius = Math.min(80, Math.max(30, params.baseRadius));
  const amplitude = Math.min(15, Math.max(0, params.amplitude));
  const maxWaist = Math.min(20, Math.floor(Math.min(printerBed.width, printerBed.depth) / 2 - baseRadius - amplitude));
  return {
    baseRadius,
    waist: Math.min(maxWaist, Math.max(-20, params.waist)),
    waves: Math.min(16, Math.max(3, Math.round(params.waves))),
    amplitude,
    twist: Math.min(3, Math.max(0, params.twist)),
    height: Math.min(200, Math.max(60, params.height)),
  };
}

export function waveShadeRadius(theta: number, z: number, params: WaveShadeParams): number {
  return waveShadeRadiusOn(params.baseRadius, theta, z, params);
}

// Same surface but with an explicit profile base radius, so the moire inner
// shell can share the waist profile while riding on a smaller base.
function waveShadeRadiusOn(baseRadius: number, theta: number, z: number, params: WaveShadeParams): number {
  const { waist, height, waves, amplitude, twist } = params;
  const profile = baseRadius + waist * Math.sin((Math.PI * z) / height);
  const phase = waves * theta + ((2 * Math.PI * twist) / height) * z;
  return Math.max(profile + amplitude * Math.sin(phase), 6);
}

// Max |dr/dz| of the outer surface: the waist term and the helical wave term
// are bounded by their amplitudes times their per-height angular rates.
export function waveShadeSlope(params: WaveShadeParams): number {
  const { waist, amplitude, twist, height } = params;
  return (Math.abs(waist) * Math.PI + amplitude * 2 * Math.PI * twist) / height;
}

export function waveShadeOverhang(params: WaveShadeParams): number {
  return (Math.atan(waveShadeSlope(params)) * 180) / Math.PI;
}

// The wall passes the 45-degree support-free check while |dr/dz| <= 1.
export function waveShadeSupportFree(params: WaveShadeParams): boolean {
  return waveShadeSlope(params) <= 1 + 1e-9;
}

// Radial clearance between the shade wall and the axis at its tightest point:
// the bulb must fit inside this cavity.
export function waveCavityRadius(params: WaveShadeParams): number {
  const clamped = clampWaveShadeParams(params);
  return Math.max(clamped.baseRadius - Math.abs(clamped.waist) - clamped.amplitude - wallThickness, 4);
}

export const defaultMaskParams: MaskParams = {
  style: "petals",
  holes: 7,
  holeRadius: 7,
  patternRadius: 55,
  bulbRadius: 10,
  maskDistance: 55,
  wallDistance: 420,
};

const wallThickness = 3;
const collarHeight = 20;
const collarOuter = 32.2;
const collarInner = 21.7;
const collarKeepout = collarOuter + wallThickness;
const cableRadius = collarInner - 0.8;
const maskMargin = 12;
const minWeb = 1;
export const defaultTraceRays = 360000;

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
  if (style === "wave" || style === "moire") return [];
  const result: Hole[] = [];
  const count = Math.max(3, Math.round(holes));
  const plateRadius = maskRadius({ patternRadius });
  const targetCenter = collarKeepout + Math.min(holeRadius, (plateRadius - minWeb - collarKeepout) / 2);
  if (style === "petals") {
    const tier = Math.max(patternRadius * 0.58, targetCenter);
    for (let i = 0; i < count; i++) {
      const angle = (2 * Math.PI * i) / count;
      result.push({ x: tier * Math.cos(angle), y: tier * Math.sin(angle), radius: holeRadius });
    }
  } else if (style === "rings") {
    for (let ring = 0; ring < 3; ring++) {
      const nominalRadius = patternRadius * (0.32 + 0.34 * ring);
      const points = Math.max(4, Math.round((2 * Math.PI * nominalRadius) / (2.7 * holeRadius)));
      const ringRadius = ring === 2 ? Math.max(nominalRadius, targetCenter) : nominalRadius;
      const offset = ring % 2 === 0 ? 0 : Math.PI / points;
      for (let i = 0; i < points; i++) {
        const angle = offset + (2 * Math.PI * i) / points;
        result.push({ x: ringRadius * Math.cos(angle), y: ringRadius * Math.sin(angle), radius: holeRadius * (ring === 1 ? 0.7 : 1) });
      }
    }
  } else {
    let angle = 0;
    let radius = collarKeepout + Math.min(holeRadius * 0.6, (plateRadius - minWeb - collarKeepout) / 2);
    const endRadius = Math.max(radius, patternRadius);
    const pitch = 2.4 * holeRadius;
    while (radius <= endRadius) {
      const step = pitch / Math.max(Math.hypot(radius, pitch), 1);
      const targetRadius = holeRadius * (0.6 + 0.4 * radius / endRadius);
      result.push({ x: radius * Math.cos(angle), y: radius * Math.sin(angle), radius: Math.min(targetRadius, radius - collarKeepout) });
      angle += step;
      radius += (pitch / (2 * Math.PI)) * step;
    }
  }
  const collarClearance = (hole: Hole) => Math.hypot(hole.x, hole.y) - collarKeepout;
  const candidates = result.filter(hole => collarClearance(hole) > 0);
  const spacedRadius = (hole: Hole, neighbors: Hole[]) => {
    let radius = Math.min(hole.radius, plateRadius - Math.hypot(hole.x, hole.y) - minWeb);
    for (const other of neighbors) {
      if (other === hole) continue;
      radius = Math.min(radius, (Math.hypot(hole.x - other.x, hole.y - other.y) - minWeb) / 2);
    }
    return radius;
  };
  const kept = candidates.filter(hole => {
    const radius = spacedRadius(hole, candidates);
    return radius > 0 && radius <= collarClearance(hole) + 1e-9;
  });
  return kept.map(hole => ({ ...hole, radius: Math.min(spacedRadius(hole, kept), collarClearance(hole)) }));
}

export function simulateIlluminance(
  params: MaskParams,
  options: TraceOptions = {},
): IlluminationMap {
  const { bulbRadius, maskDistance, wallDistance, patternRadius } = params;
  const rays = options.rays ?? defaultTraceRays;
  const resolution = options.resolution ?? 120;
  const random = mulberry32(options.seed ?? 20250601);
  const holes = maskHoles(params.style, params.holes, params.holeRadius, params.patternRadius);
  const shadeRadius = maskRadius(params);
  const tangentSlope = (shadeRadius * maskDistance + bulbRadius * Math.sqrt(maskDistance ** 2 + shadeRadius ** 2 - bulbRadius ** 2)) /
    (maskDistance ** 2 - bulbRadius ** 2);
  const extent = 2 * (shadeRadius + wallDistance * tangentSlope + 0.15 * patternRadius);
  const columns = resolution, rows = resolution;
  const energy = new Float32Array(columns * rows);
  const wallZ = maskDistance + wallDistance;
  const cellSize = extent / columns;
  const samplesPerCell = Math.max(1, Math.ceil(rays / energy.length));
  const holeRadiusSquared = holes.map(hole => hole.radius ** 2);
  const shadeRadiusSquared = shadeRadius ** 2;
  const azimuthStep = Math.PI * (3 - Math.sqrt(5));

  for (let y = 0; y < rows; y++) {
    const wy = (y + 0.5) * cellSize - extent / 2;
    for (let x = 0; x < columns; x++) {
      const wx = (x + 0.5) * cellSize - extent / 2;
      const distance = Math.hypot(wx, wy, wallZ);
      const nx = wx / distance, ny = wy / distance, nz = wallZ / distance;
      const tangentLength = Math.hypot(nz, nx);
      const tx = nz / tangentLength, tz = -nx / tangentLength;
      const bx = ny * tz, by = nz * tx - nx * tz, bz = -ny * tx;
      const cone = 1 - Math.sqrt(1 - (bulbRadius / distance) ** 2);
      const rotation = 2 * Math.PI * random();
      const offset = random();
      let sum = 0;
      // A Lambertian sphere has uniform radiance across its apparent disk.
      for (let sample = 0; sample < samplesPerCell; sample++) {
        const cos = 1 - cone * (sample + offset) / samplesPerCell;
        const sin = Math.sqrt(1 - cos * cos);
        const angle = rotation + azimuthStep * sample;
        const u = sin * Math.cos(angle), v = sin * Math.sin(angle);
        const dz = nz * cos + tz * u + bz * v;
        const tMask = wallDistance / dz;
        const hx = wx - tMask * (nx * cos + tx * u + bx * v);
        const hy = wy - tMask * (ny * cos + by * v);
        if (hx * hx + hy * hy > shadeRadiusSquared) {
          sum += dz;
          continue;
        }
        for (let i = 0; i < holes.length; i++) {
          if ((hx - holes[i].x) ** 2 + (hy - holes[i].y) ** 2 <= holeRadiusSquared[i]) {
            sum += dz;
            break;
          }
        }
      }
      energy[y * columns + x] = (2 * Math.PI * cone * sum) / samplesPerCell;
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
  const mirrorSymmetry = (flipX: boolean) => {
    let error = 0, pairedEnergy = 0;
    const width = flipX ? Math.floor(columns / 2) : columns;
    const height = flipX ? rows : Math.floor(rows / 2);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const a = energy[y * columns + x];
        const b = energy[flipX ? y * columns + columns - 1 - x : (rows - 1 - y) * columns + x];
        error += Math.abs(a - b);
        pairedEnergy += a + b;
      }
    }
    return pairedEnergy > 0 ? 1 - error / pairedEnergy : 0;
  };
  const symmetry = Math.max(mirrorSymmetry(true), mirrorSymmetry(false));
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
  options: TraceOptions & { preview?: TraceOptions } = {},
): MaskDesign {
  let best: MaskDesign | null = null;
  let candidates = 0;
  for (const style of maskStyles) {
    for (const holes of style === "petals" ? [4, 5, 6, 7, 8, 9, 10, 11, 12] : [base.holes]) {
      for (const holeScale of [0.7, 1, 1.3]) {
        const holeRadius = Math.max(3, Math.min(14, Math.round(base.holeRadius * holeScale * 2) / 2));
        const params: MaskParams = { ...base, style, holes, holeRadius };
        candidates++;
        if (!maskHoles(style, holes, holeRadius, params.patternRadius).length) continue;
        const map = simulateIlluminance(params, options);
        const score = eleganceScore(map);
        if (!best || score > best.score) best = { params, map, score, candidates: 0 };
      }
    }
  }
  const preview = options.preview ?? options;
  const baseMap = simulateIlluminance(base, preview);
  const baseScore = eleganceScore(baseMap);
  if (!best) return { params: base, map: baseMap, score: baseScore, candidates };
  const map = options.preview ? simulateIlluminance(best.params, preview) : best.map;
  const score = eleganceScore(map);
  return score > baseScore || !maskHoles(base.style, base.holes, base.holeRadius, base.patternRadius).length
    ? { params: best.params, map, score, candidates }
    : { params: base, map: baseMap, score: baseScore, candidates };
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

export type MaskSolid = {
  positions: Float32Array;
  indices: Uint32Array;
  bounds: { min: [number, number, number]; max: [number, number, number] };
  triangles: number;
};

export async function buildMaskSolid(params: Pick<MaskParams, "style" | "holes" | "holeRadius" | "patternRadius">): Promise<MaskSolid> {
  const { CrossSection, Manifold } = await loadSolidKernel();
  const holes = maskHoles(params.style, params.holes, params.holeRadius, params.patternRadius);
  const shadeRadius = maskRadius(params);
  const rise = shadeRadius * 0.45;
  const capRadius = (shadeRadius * shadeRadius + rise * rise) / (2 * rise);
  const innerRadius = capRadius - wallThickness;
  const yOuter = (r: number) => rise - capRadius + Math.sqrt(Math.max(capRadius * capRadius - r * r, 0));
  const yInner = (r: number) => rise - capRadius + Math.sqrt(Math.max(innerRadius * innerRadius - r * r, 0));
  const samples = 28;
  const profile: Array<[number, number]> = [];
  for (let i = 0; i <= samples; i++) {
    const r = (i / samples) * shadeRadius;
    profile.push([r, yInner(r)]);
  }
  for (let i = samples; i >= 0; i--) {
    const r = (i / samples) * shadeRadius;
    profile.push([r, yOuter(r)]);
  }
  const collarTop = rise + collarHeight;
  const collarJoin = yInner(collarInner) - 1;
  const collarNeck = collarInner + wallThickness;
  const collarProfile: Array<[number, number]> = [
    [collarInner, collarJoin],
    [collarNeck, collarJoin],
    [collarNeck, rise],
    [collarOuter, rise + collarOuter - collarNeck],
    [collarOuter, collarTop],
    [collarInner, collarTop],
  ];
  const allocated: Array<{ delete(): void }> = [];
  const own = <T extends { delete(): void }>(object: T) => {
    allocated.push(object);
    return object;
  };
  try {
    const dome = own(Manifold.revolve(own(new CrossSection(profile, "Positive")), 96));
    const collar = own(Manifold.revolve(own(new CrossSection(collarProfile, "Positive")), 80));
    const cableCylinder = own(Manifold.cylinder(collarTop + 10 - collarJoin, cableRadius, cableRadius, 64));
    const cable = own(cableCylinder.translate([0, 0, collarJoin - 6]));
    const cutters = holes.map(hole => {
      const cylinder = own(Manifold.cylinder(rise + wallThickness + 7, hole.radius, hole.radius, 32));
      return own(cylinder.translate([hole.x, hole.y, -5]));
    });
    const pierced = cutters.length ? own(dome.subtract(own(Manifold.union(cutters)))) : dome;
    const joined = own(Manifold.union([pierced, collar]));
    const model = own(joined.subtract(cable));
    if (model.status() !== "NoError" || model.isEmpty()) {
      throw new Error("Mask solid is not printable.");
    }
    const bounds = model.boundingBox();
    const mesh = model.getMesh();
    return {
      positions: mesh.vertProperties.slice(),
      indices: mesh.triVerts.slice(),
      bounds,
      triangles: mesh.triVerts.length / 3,
    };
  } finally {
    for (const object of allocated.reverse()) object.delete();
  }
}

export async function buildMaskSTL(params: Parameters<typeof buildMaskSolid>[0]): Promise<{ data: Uint8Array; stats: MaskPrintStats }> {
  return solidToSTL(await buildMaskSolid(params));
}

async function solidToSTL(solid: MaskSolid): Promise<{ data: Uint8Array; stats: MaskPrintStats }> {
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(solid.positions, 3));
  geometry.setIndex(Array.from(solid.indices));
  const parsed = new STLExporter().parse(new Mesh(geometry), { binary: true }) as DataView;
  geometry.dispose();
  const data = new Uint8Array(parsed.buffer, parsed.byteOffset, parsed.byteLength);
  const triangles = (data.byteLength - 84) / 50;
  const [width, depth, height] = solid.bounds.max.map((max, i) => max - solid.bounds.min[i]);
  return {
    data,
    stats: {
      widthMm: Math.round(width),
      depthMm: Math.round(depth),
      heightMm: Math.round(height),
      triangles,
      fitsBed: width <= printerBed.width && depth <= printerBed.depth && height <= printerBed.height,
      bytes: data.byteLength,
    },
  };
}

// Builds the wavy lampshade as a watertight solid: a swept tube whose outer
// surface is the parametric wave r(theta, z), thickened inward by the wall
// thickness, closed by annular rims top and bottom, and unioned with an
// axisymmetric mounting flange + socket collar on top (mirroring the dished
// shade's collar). The tube mesh is generated by hand because the radius
// depends on theta, which Manifold's revolve cannot express.
function wavyTubeMesh(baseRadius: number, params: WaveShadeParams): {
  positions: Float32Array;
  triVerts: Uint32Array;
  maxBandRadius: number;
  minBandBore: number;
} {
  const { height, waves } = params;
  const segments = Math.min(320, Math.max(180, waves * 22));
  const levels = Math.min(100, Math.max(60, Math.round(height / 2)));
  const flangeBase = height - wallThickness;
  const tubeTop = height - wallThickness / 2;
  const levelHeight = tubeTop / levels;

  // Vertices MUST be stored blocked (all outer-wall vertices first, then all
  // bore vertices) to match the outerAt/innerAt index math below; an
  // interleaved layout silently tangles every triangle.
  const outerPositions: number[] = [];
  const innerPositions: number[] = [];
  let maxBandRadius = 0;
  let minBandBore = Infinity;
  for (let j = 0; j <= levels; j++) {
    const z = j * levelHeight;
    for (let i = 0; i < segments; i++) {
      const theta = (2 * Math.PI * i) / segments;
      const radius = waveShadeRadiusOn(baseRadius, theta, z, params);
      const cosine = Math.cos(theta), sine = Math.sin(theta);
      outerPositions.push(radius * cosine, radius * sine, z);
      const bore = Math.max(radius - wallThickness, 3);
      innerPositions.push(bore * cosine, bore * sine, z);
      if (z + levelHeight >= flangeBase) {
        maxBandRadius = Math.max(maxBandRadius, radius);
        minBandBore = Math.min(minBandBore, bore);
      }
    }
  }
  const positions = outerPositions.concat(innerPositions);
  const rings = (levels + 1) * segments;
  const outerAt = (j: number, i: number) => j * segments + (i % segments);
  const innerAt = (j: number, i: number) => rings + j * segments + (i % segments);

  const triangles: number[] = [];
  for (let j = 0; j < levels; j++) {
    for (let i = 0; i < segments; i++) {
      const o00 = outerAt(j, i), o01 = outerAt(j, i + 1), o11 = outerAt(j + 1, i + 1), o10 = outerAt(j + 1, i);
      const i00 = innerAt(j, i), i01 = innerAt(j, i + 1), i11 = innerAt(j + 1, i + 1), i10 = innerAt(j + 1, i);
      // Outer wall, normals pointing away from the axis.
      triangles.push(o00, o01, o11, o00, o11, o10);
      // Inner wall, normals pointing back toward the axis.
      triangles.push(i00, i11, i01, i00, i10, i11);
    }
  }
  for (let i = 0; i < segments; i++) {
    // Bottom rim, normal -z.
    triangles.push(outerAt(0, i), innerAt(0, i + 1), outerAt(0, i + 1));
    triangles.push(outerAt(0, i), innerAt(0, i), innerAt(0, i + 1));
    // Top rim, normal +z.
    triangles.push(outerAt(levels, i), outerAt(levels, i + 1), innerAt(levels, i + 1));
    triangles.push(outerAt(levels, i), innerAt(levels, i + 1), innerAt(levels, i));
  }
  return { positions: new Float32Array(positions), triVerts: new Uint32Array(triangles), maxBandRadius, minBandBore };
}

// Appends an axis-aligned-ish box (optionally rotated about z) to a growing
// triangle mesh. Used for moire slit cutters so hundreds of windows subtract
// in a single Manifold operation.
function pushBox(
  out: { positions: number[]; triVerts: number[] },
  centre: number, span: number, width: number, zCentre: number, height: number, azimuth: number,
) {
  const cosine = Math.cos(azimuth), sine = Math.sin(azimuth);
  const base = out.positions.length / 3;
  const corners: Array<[number, number, number]> = [];
  for (const dx of [-span, span]) {
    for (const dy of [-width / 2, width / 2]) {
      for (const dz of [-height / 2, height / 2]) {
        const x = centre + dx, y = dy;
        corners.push([x * cosine - y * sine, x * sine + y * cosine, zCentre + dz]);
      }
    }
  }
  // Corner order: (dx, dy) outer loop, dz inner -> index = 2*(dxIdx*2 + dyIdx) + dzIdx.
  const at = (dxIdx: number, dyIdx: number, dzIdx: number) => base + 2 * (dxIdx * 2 + dyIdx) + dzIdx;
  out.positions.push(...corners.flat());
  const quad = (a: number, b: number, c: number, d: number) => {
    out.triVerts.push(a, b, c, a, c, d);
  };
  // Outward-facing faces: dxIdx 0 = inner radial face, 1 = outer radial face.
  quad(at(0, 0, 0), at(0, 0, 1), at(0, 1, 1), at(0, 1, 0)); // -radial
  quad(at(1, 0, 0), at(1, 1, 0), at(1, 1, 1), at(1, 0, 1)); // +radial
  quad(at(0, 0, 0), at(1, 0, 0), at(1, 0, 1), at(0, 0, 1)); // -tangential
  quad(at(0, 1, 0), at(0, 1, 1), at(1, 1, 1), at(1, 1, 0)); // +tangential
  quad(at(0, 0, 0), at(0, 1, 0), at(1, 1, 0), at(1, 0, 0)); // bottom
  quad(at(0, 0, 1), at(1, 0, 1), at(1, 1, 1), at(0, 1, 1)); // top
}

export async function buildWaveShadeSolid(params: WaveShadeParams): Promise<MaskSolid> {
  const { Manifold, CrossSection, Mesh: ManifoldMesh } = await loadSolidKernel();
  const clamped = clampWaveShadeParams(params);
  const { height, waves } = clamped;
  const collarNeck = collarInner + wallThickness;
  const segments = Math.min(320, Math.max(180, waves * 22));
  const levels = Math.min(100, Math.max(60, Math.round(height / 2)));
  const flangeBase = height - wallThickness;
  const tubeTop = height - wallThickness / 2;
  const levelHeight = tubeTop / levels;

  const positions: number[] = [];
  let maxBandRadius = 0;
  let minBandInnerRadius = Infinity;
  const firstBandLevel = Math.floor(flangeBase / levelHeight);
  for (let j = 0; j <= levels; j++) {
    const z = j * levelHeight;
    for (let i = 0; i < segments; i++) {
      const theta = (2 * Math.PI * i) / segments;
      const radius = waveShadeRadius(theta, z, clamped);
      const cosine = Math.cos(theta), sine = Math.sin(theta);
      positions.push(radius * cosine, radius * sine, z);
      const bore = Math.max(radius - wallThickness, 3);
      positions.push(bore * cosine, bore * sine, z);
      if (z >= flangeBase) maxBandRadius = Math.max(maxBandRadius, radius);
      if (j >= firstBandLevel) minBandInnerRadius = Math.min(minBandInnerRadius, bore);
    }
  }
  const outerAt = (j: number, i: number) => 2 * (j * segments + (i % segments));
  const innerAt = (j: number, i: number) => outerAt(j, i) + 1;

  const triangles: number[] = [];
  for (let j = 0; j < levels; j++) {
    for (let i = 0; i < segments; i++) {
      const o00 = outerAt(j, i), o01 = outerAt(j, i + 1), o11 = outerAt(j + 1, i + 1), o10 = outerAt(j + 1, i);
      const i00 = innerAt(j, i), i01 = innerAt(j, i + 1), i11 = innerAt(j + 1, i + 1), i10 = innerAt(j + 1, i);
      // Outer wall, normals pointing away from the axis.
      triangles.push(o00, o01, o11, o00, o11, o10);
      // Inner wall, normals pointing back toward the axis.
      triangles.push(i00, i11, i01, i00, i10, i11);
    }
  }
  for (let i = 0; i < segments; i++) {
    // Bottom rim, normal -z.
    triangles.push(outerAt(0, i), innerAt(0, i + 1), outerAt(0, i + 1));
    triangles.push(outerAt(0, i), innerAt(0, i), innerAt(0, i + 1));
    // Top rim, normal +z.
    triangles.push(outerAt(levels, i), outerAt(levels, i + 1), innerAt(levels, i + 1));
    triangles.push(outerAt(levels, i), innerAt(levels, i + 1), innerAt(levels, i));
  }

  const allocated: Array<{ delete(): void }> = [];
  const own = <T extends { delete(): void }>(object: T) => {
    allocated.push(object);
    return object;
  };
  try {
    // The Mesh wrapper itself needs no explicit disposal.
    const tube = own(Manifold.ofMesh(new ManifoldMesh({
      numProp: 3,
      vertProperties: new Float32Array(positions),
      triVerts: new Uint32Array(triangles),
    })));
    const widest = maxBandRadius + 0.5;
    // Keep the flange bore inside even the narrowest flute, including clearance for the faceted wall.
    const boreRadius = Math.min(cableRadius, minBandInnerRadius - 0.5);
    const flangeProfile: Array<[number, number]> = [
      [boreRadius, flangeBase], [widest, flangeBase], [widest, height], [boreRadius, height],
    ];
    const flange = own(Manifold.revolve(own(new CrossSection(flangeProfile, "Positive")), 96));
    const collarProfile: Array<[number, number]> = [
      [collarInner, tubeTop],
      [collarNeck, tubeTop],
      [collarNeck, height],
      [collarOuter, height + collarOuter - collarNeck],
      [collarOuter, height + collarHeight],
      [collarInner, height + collarHeight],
    ];
    const collar = own(Manifold.revolve(own(new CrossSection(collarProfile, "Positive")), 80));
    const model = own(Manifold.union([tube, flange, collar]));
    if (model.status() !== "NoError" || model.isEmpty()) {
      throw new Error("Wave shade solid is not printable.");
    }
    const bounds = model.boundingBox();
    const mesh = model.getMesh();
    return {
      positions: mesh.vertProperties.slice(),
      indices: mesh.triVerts.slice(),
      bounds,
      triangles: mesh.triVerts.length / 3,
    };
  } finally {
    for (const object of allocated.reverse()) object.delete();
  }
}

export async function buildWaveShadeSTL(params: WaveShadeParams): Promise<{ data: Uint8Array; stats: MaskPrintStats }> {
  return solidToSTL(await buildWaveShadeSolid(params));
}

// Moire lampshade: two coaxial wavy shells sharing the waist profile and
// twist. The outer shell carries n slits per row, the inner n + beat, so the
// two slit lattices beat through each other with `beat` moire arms. The gap
// parameter is the minimum radial clearance between the inner shell's crests
// and the outer shell's troughs, so the shells never touch:
//   innerBase = baseRadius - 2 * amplitude - gap.
// Slit rows are punched at the wave troughs of each shell; looking (or
// projecting light) through both lattices produces the moire interference.
export type MoireShadeParams = WaveShadeParams & { gap: number; beat: number };

export const defaultMoireShadeParams: MoireShadeParams = {
  ...defaultWaveShadeParams,
  gap: 14,
  beat: 1,
};

export function clampMoireShadeParams(params: MoireShadeParams): MoireShadeParams {
  const wave = clampWaveShadeParams(params);
  const minInnerTrough = 12;
  const gap = Math.min(30, wave.baseRadius - minInnerTrough, Math.max(10, params.gap));
  const radialBudget = wave.baseRadius - gap - minInnerTrough;
  const amplitude = Math.min(wave.amplitude, Math.floor(radialBudget * 2 / 3) / 2);
  const { waist } = clampWaveShadeParams({ ...wave, amplitude, waist: params.waist });
  return {
    ...wave,
    gap,
    amplitude,
    waist: Math.max(waist, Math.ceil(3 * amplitude - radialBudget)),
    beat: Math.min(3, Math.max(1, Math.round(params.beat))),
  };
}

export const moireSlitHeight = 8;

export function moireSlitRows(height: number): number {
  return Math.max(3, Math.round(height / 22));
}

// Trough azimuths of a wavy shell at height z: sin(n*theta + k*z) = -1.
export function moireSlitAzimuths(waves: number, twist: number, height: number, z: number): number[] {
  const azimuths: number[] = [];
  for (let m = 0; m < waves; m++) {
    let theta = (-Math.PI / 2 - ((2 * Math.PI * twist * z) / height) + (2 * Math.PI * m)) / waves;
    theta %= 2 * Math.PI;
    if (theta < 0) theta += 2 * Math.PI;
    azimuths.push(theta);
  }
  return azimuths;
}

export function moireInnerBaseRadius(params: MoireShadeParams): number {
  const clamped = clampMoireShadeParams(params);
  return clamped.baseRadius - 2 * clamped.amplitude - clamped.gap;
}

// The bulb and cable live inside the inner shell.
export function moireCavityRadius(params: MoireShadeParams): number {
  const clamped = clampMoireShadeParams(params);
  return moireInnerBaseRadius(clamped) + Math.min(0, clamped.waist) - clamped.amplitude - wallThickness;
}

export function moireShellClearance(params: MoireShadeParams): number {
  return clampMoireShadeParams(params).gap - wallThickness;
}

// Approximate fraction of each shell that is cut away (slit area / shell area).
export function moireOpenFraction(params: MoireShadeParams): number {
  const clamped = clampMoireShadeParams(params);
  const rows = moireSlitRows(clamped.height);
  let openArea = 0;
  let shellArea = 0;
  for (const shell of [
    { base: clamped.baseRadius, waves: clamped.waves },
    { base: moireInnerBaseRadius(clamped), waves: clamped.waves + clamped.beat },
  ]) {
    for (let row = 0; row < rows; row++) {
      const z = (row + 0.5) * clamped.height / rows;
      const centre = shell.base + clamped.waist * Math.sin(Math.PI * z / clamped.height) - clamped.amplitude;
      openArea += shell.waves * moireSlitWidth(centre, shell.waves) * moireSlitHeight;
    }
    shellArea += 2 * Math.PI * shell.base * clamped.height;
  }
  return openArea / shellArea;
}

export type MoireProjectionOptions = {
  resolution?: number;
  rays?: number;
  distance?: number;
  bulbRadius?: number;
};

function moireSlitWidth(centre: number, waves: number): number {
  return Math.min(9, (0.35 * 2 * Math.PI * centre) / waves);
}

function moireSlitSpan(centre: number, gap: number): number {
  return Math.min(8, gap - wallThickness - 0.5, centre * 0.6);
}

function moireSlitOpen(
  shell: WaveShadeParams,
  gap: number,
  theta: number,
  z: number,
  rho: number,
): boolean {
  const { height, waves, twist } = shell;
  if (z < 0 || z > height - wallThickness) return false;
  const rows = moireSlitRows(height);
  const rowZ = ((Math.floor(z / height * rows) + 0.5) * height) / rows;
  if (Math.abs(z - rowZ) > moireSlitHeight / 2) return false;
  const phase = waves * theta + 2 * Math.PI * twist * rowZ / height + Math.PI / 2;
  const delta = (phase - 2 * Math.PI * Math.round(phase / (2 * Math.PI))) / waves;
  const centre = waveShadeRadius(theta - delta, rowZ, shell);
  return Math.abs(rho * Math.cos(delta) - centre) <= moireSlitSpan(centre, gap) &&
    Math.abs(rho * Math.sin(delta)) <= moireSlitWidth(centre, waves) / 2;
}

// Analytic moire wall projection. The wall is a vertical plane parallel to
// the shade axis at `distance` from it. For every wall pixel we sample the
// bulb's apparent disk (a Lambertian sphere has uniform radiance across it)
// and march each ray through both wavy shells, solving r(t) = |xy(t)| against
// the parametric surface by fixed-point iteration. A sample is transmitted
// only when it leaves through a slit window in BOTH lattices, which reproduces
// the true moire beat pattern with penumbrae from the extended source - no
// rasterization involved.
export function simulateMoireProjection(
  params: MoireShadeParams,
  options: MoireProjectionOptions = {},
): IlluminationMap {
  const clamped = clampMoireShadeParams(params);
  return simulateShadeWall(clamped, options, moireCavityRadius(clamped), clamped);
}

export function simulateWaveProjection(
  params: WaveShadeParams,
  options: MoireProjectionOptions = {},
): IlluminationMap {
  const clamped = clampWaveShadeParams(params);
  return simulateShadeWall(clamped, options, waveCavityRadius(clamped));
}

function simulateShadeWall(
  clamped: WaveShadeParams,
  options: MoireProjectionOptions,
  cavityRadius: number,
  moire?: MoireShadeParams,
): IlluminationMap {
  const { height, waves, amplitude } = clamped;
  const resolution = Math.min(220, Math.max(64, Math.round(options.resolution ?? 160)));
  const columns = resolution, rows = resolution;
  const rays = options.rays ?? 160000;
  const bulbRadius = Math.max(1, Math.min(options.bulbRadius ?? 12, cavityRadius - 1));
  const distance = Math.max(options.distance ?? 220, 80);
  const bulbY = height * 0.45;
  const centre = Math.max(clamped.baseRadius - amplitude, 6);
  const minWallHalfAngle = Math.PI / 3;
  const extent = Math.max(height * distance / centre * 1.3, 2 * distance * Math.tan(minWallHalfAngle));
  const cellSize = extent / columns;
  const shells = moire ? [{ ...clamped, baseRadius: moireInnerBaseRadius(moire), waves: waves + moire.beat }, clamped] : [];
  const minInnerRadius = Math.max(6, clamped.baseRadius + Math.min(0, clamped.waist) - amplitude) - wallThickness;
  const wallSlope = waveShadeSlope(clamped);

  const reachesBottom = (ox: number, oy: number, oz: number, dx: number, dy: number, dz: number) => {
    if (dz >= 0) return false;
    const bottom = -oz / dz;
    const radialSpeed = Math.hypot(dx, dy);
    if (radialSpeed === 0 || Math.hypot(ox + bottom * dx, oy + bottom * dy) < minInnerRadius) return true;

    // Start where the ray leaves the guaranteed clear cylinder. After that,
    // bound how fast the radial clearance can shrink, including the changing azimuth.
    const along = (ox * dx + oy * dy) / radialSpeed;
    const across = (ox * dy - oy * dx) / radialSpeed;
    let t = (Math.sqrt(Math.max(0, minInnerRadius ** 2 - across ** 2)) - along) / radialSpeed;
    const maxClosingSpeed = radialSpeed + wallSlope * -dz
      + amplitude * waves * Math.abs(across) * radialSpeed / minInnerRadius ** 2;
    while (t <= bottom) {
      const x = ox + t * dx, y = oy + t * dy;
      const clearance = waveShadeRadius(Math.atan2(y, x), oz + t * dz, clamped) - wallThickness - Math.hypot(x, y);
      if (clearance <= 0.02) return false;
      t += clearance / maxClosingSpeed;
    }
    return true;
  };

  // Fixed-point solve of the first crossing of the wavy shell along a ray.
  const crossing = (
    ox: number, oy: number, oz: number, dx: number, dy: number, dz: number,
    shell: WaveShadeParams, inset: number,
  ): { theta: number; z: number; rho: number } | null => {
    const radialSpeedSquared = dx * dx + dy * dy;
    if (radialSpeedSquared < 1e-12) return null;
    let rho = waveShadeRadius(Math.atan2(dy, dx), oz, shell) - inset;
    const quadraticB = 2 * (ox * dx + oy * dy);
    for (let iter = 0; iter < 12; iter++) {
      const quadraticC = ox * ox + oy * oy - rho * rho;
      const discriminant = quadraticB * quadraticB - 4 * radialSpeedSquared * quadraticC;
      if (discriminant < 0) return null;
      const t = (-quadraticB + Math.sqrt(discriminant)) / (2 * radialSpeedSquared);
      if (t <= 0) return null;
      const z = oz + t * dz;
      const x = ox + t * dx, y = oy + t * dy;
      const theta = Math.atan2(y, x);
      const target = waveShadeRadius(theta, Math.min(height, Math.max(0, z)), shell) - inset;
      if (Math.abs(target - rho) < 0.02) return { theta, z, rho };
      rho = target;
    }
    const end = dz > 0 ? (height - oz) / dz : dz < 0 ? -oz / dz : Infinity;
    const limit = Math.min(end, (shell.baseRadius + Math.max(0, shell.waist) + shell.amplitude + Math.hypot(ox, oy) + 1) / Math.sqrt(radialSpeedSquared));
    let lo = 0, hi = limit;
    for (let i = 0; i < 16; i++) {
      const t = i === 0 ? hi : (lo + hi) / 2;
      const x = ox + t * dx, y = oy + t * dy, z = oz + t * dz;
      const rho = Math.hypot(x, y), theta = Math.atan2(y, x);
      if (rho > waveShadeRadius(theta, z, shell) - inset) {
        hi = t;
      } else {
        if (i === 0) return null;
        lo = t;
      }
    }
    const t = (lo + hi) / 2;
    const x = ox + t * dx, y = oy + t * dy;
    return { theta: Math.atan2(y, x), z: oz + t * dz, rho: Math.hypot(x, y) };
  };

  const energy = new Float32Array(columns * rows);
  const samplesPerCell = Math.max(1, Math.ceil(rays / energy.length));
  const random = mulberry32(20251031);
  const azimuthStep = Math.PI * (3 - Math.sqrt(5));
  for (let py = 0; py < rows; py++) {
    const wallZ = bulbY + extent / 2 - (py + 0.5) * cellSize;
    for (let px = 0; px < columns; px++) {
      const wallY = (px + 0.5) * cellSize - extent / 2;
      const wx = distance, wy = wallY, wz = wallZ;
      const span = Math.hypot(wx, wy, wz - bulbY);
      const nx = wx / span, ny = wy / span, nz = (wz - bulbY) / span;
      // Orthonormal frame across the line of sight, for disk sampling.
      const frameLength = Math.hypot(nx, ny) || 1;
      const tx = -ny / frameLength, ty = nx / frameLength, tz = 0;
      const bx = ny * tz - nz * ty, by = nz * tx - nx * tz, bz = nx * ty - ny * tx;
      const cone = 1 - Math.sqrt(1 - (bulbRadius / span) ** 2);
      const rotation = 2 * Math.PI * random();
      const offset = random();
      let sum = 0;
      for (let sample = 0; sample < samplesPerCell; sample++) {
        const cosine = 1 - cone * (sample + offset) / samplesPerCell;
        const sine = Math.sqrt(1 - cosine * cosine);
        const angle = rotation + azimuthStep * sample;
        const u = sine * Math.cos(angle), v = sine * Math.sin(angle);
        // Direction from the bulb across the apparent disk:
        // n * cosine + tangent * u + binormal * v.
        const ddx = nx * cosine + tx * u + bx * v;
        const ddy = ny * cosine + ty * u + by * v;
        const ddz = nz * cosine + tz * u + bz * v;
        const length = Math.hypot(ddx, ddy, ddz);
        const dirX = ddx / length, dirY = ddy / length, dirZ = ddz / length;
        const rayLength = span / cosine;
        const ox = wx - rayLength * dirX, oy = wy - rayLength * dirY, oz = wz - rayLength * dirZ;
        if (moire) {
          let blocked = false;
          for (const shell of shells) {
            for (const inset of [wallThickness, 0]) {
              const hit = crossing(ox, oy, oz, dirX, dirY, dirZ, shell, inset);
              if (!hit || !moireSlitOpen(shell, moire.gap, hit.theta, hit.z, hit.rho)) {
                blocked = true;
                break;
              }
            }
            if (blocked) break;
          }
          if (blocked) continue;
        } else if (!reachesBottom(ox, oy, oz, dirX, dirY, dirZ)) continue;
        // Radiance weighted by the cosine of incidence on the wall.
        sum += Math.abs(dirX);
      }
      energy[py * columns + px] = (2 * Math.PI * cone * sum) / samplesPerCell;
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
  let lit = 0;
  for (let i = 0; i < energy.length; i++) if (energy[i] > 0.06 * peak) lit++;
  const coverage = lit / energy.length;
  let mirroredError = 0, mirroredEnergy = 0;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < columns; x++) {
      mirroredError += Math.abs(energy[y * columns + x] - energy[y * columns + (columns - 1 - x)]);
      mirroredEnergy += energy[y * columns + x] + energy[y * columns + (columns - 1 - x)];
    }
  }
  const symmetry = mirroredEnergy > 0 ? 1 - mirroredError / mirroredEnergy : 0;
  return { columns, rows, extent, energy, peak, mean, contrast, symmetry, coverage };
}

export async function buildMoireShadeSolid(params: MoireShadeParams): Promise<MaskSolid> {
  const { Manifold, CrossSection, Mesh: ManifoldMesh } = await loadSolidKernel();
  const clamped = clampMoireShadeParams(params);
  const { height, waves, twist, gap, beat } = clamped;
  const collarNeck = collarInner + wallThickness;
  const innerBase = moireInnerBaseRadius(clamped);

  const allocated: Array<{ delete(): void }> = [];
  const own = <T extends { delete(): void }>(object: T) => {
    allocated.push(object);
    return object;
  };
  try {
    const outerMesh = wavyTubeMesh(clamped.baseRadius, clamped);
    const innerMesh = wavyTubeMesh(innerBase, { ...clamped, waves: waves + beat });
    // The two shells never touch (>= gap - 3 mm of radial clearance), and
    // Manifold-3d's boolean engine stalls indefinitely on a union between
    // two high-resolution wavy tubes. A mesh with two disconnected
    // components is itself a valid manifold, so splice the shells into one
    // mesh with no boolean at all; only the flange and collar are welded on
    // with real unions below.
    const shellVerts = outerMesh.positions.length / 3;
    const shellPositions = new Float32Array(outerMesh.positions.length + innerMesh.positions.length);
    shellPositions.set(outerMesh.positions);
    shellPositions.set(innerMesh.positions, outerMesh.positions.length);
    const shellTriVerts = new Uint32Array(outerMesh.triVerts.length + innerMesh.triVerts.length);
    shellTriVerts.set(outerMesh.triVerts);
    for (let i = 0; i < innerMesh.triVerts.length; i++) {
      shellTriVerts[outerMesh.triVerts.length + i] = innerMesh.triVerts[i] + shellVerts;
    }
    const shells = own(Manifold.ofMesh(new ManifoldMesh({
      numProp: 3, vertProperties: shellPositions, triVerts: shellTriVerts,
    })));
    if (shells.status() !== "NoError") {
      throw new Error("Moire shade shells are not printable.");
    }
    const widest = outerMesh.maxBandRadius + 0.5;

    // Slit windows: rows of radial slots at each shell's trough azimuths,
    // batched into one cutter mesh so a single subtraction punches them all.
    const rows = moireSlitRows(height);
    const cutterMesh = { positions: [] as number[], triVerts: [] as number[] };
    for (const shell of [
      { base: clamped.baseRadius, waves },
      { base: innerBase, waves: waves + beat },
    ]) {
      for (let r = 0; r < rows; r++) {
        const z = ((r + 0.5) * height) / rows;
        for (const theta of moireSlitAzimuths(shell.waves, twist, height, z)) {
          // The radius at this shell's trough must use the shell's own wave
          // count, otherwise a cutter lands off-surface and shaves slivers
          // into the boolean result.
          const centre = waveShadeRadiusOn(shell.base, theta, z, { ...clamped, waves: shell.waves });
          const width = moireSlitWidth(centre, shell.waves);
          pushBox(cutterMesh, centre, moireSlitSpan(centre, gap), width, z, moireSlitHeight, theta);
        }
      }
    }
    const cutters = own(Manifold.ofMesh(new ManifoldMesh({
      numProp: 3,
      vertProperties: new Float32Array(cutterMesh.positions),
      triVerts: new Uint32Array(cutterMesh.triVerts),
    })));

    // Mounting flange welding both shells to the collar; the cable bore is
    // sized to clear the inner shell's wall.
    const flangeBase = height - wallThickness;
    const boreRadius = Math.min(cableRadius, innerMesh.minBandBore - 0.5);
    const flangeProfile: Array<[number, number]> = [
      [boreRadius, flangeBase], [widest, flangeBase], [widest, height], [boreRadius, height],
    ];
    const flange = own(Manifold.revolve(own(new CrossSection(flangeProfile, "Positive")), 96));
    const collarProfile: Array<[number, number]> = [
      [collarInner, height - wallThickness / 2],
      [collarNeck, height - wallThickness / 2],
      [collarNeck, height],
      [collarOuter, height + collarOuter - collarNeck],
      [collarOuter, height + collarHeight],
      [collarInner, height + collarHeight],
    ];
    const collar = own(Manifold.revolve(own(new CrossSection(collarProfile, "Positive")), 80));
    const joined = own(Manifold.union([shells, flange, collar]));
    const model = own(joined.subtract(cutters));
    if (model.status() !== "NoError" || model.isEmpty()) {
      throw new Error("Moire shade solid is not printable.");
    }
    const bounds = model.boundingBox();
    const mesh = model.getMesh();
    return {
      positions: mesh.vertProperties.slice(),
      indices: mesh.triVerts.slice(),
      bounds,
      triangles: mesh.triVerts.length / 3,
    };
  } finally {
    for (const object of allocated.reverse()) object.delete();
  }
}

export async function buildMoireShadeSTL(params: MoireShadeParams): Promise<{ data: Uint8Array; stats: MaskPrintStats }> {
  return solidToSTL(await buildMoireShadeSolid(params));
}
