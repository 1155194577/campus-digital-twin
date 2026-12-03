import initManifold from "manifold-3d";
import { BufferGeometry, Float32BufferAttribute, Mesh } from "three";
import { STLExporter } from "three/addons/exporters/STLExporter.js";
import { printerBed } from "./campus-stl.ts";

export type MaskStyle = "petals" | "rings" | "spiral" | "wave";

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
export const shadeStyles: MaskStyle[] = ["petals", "rings", "spiral", "wave"];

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
  return {
    baseRadius: Math.min(80, Math.max(30, params.baseRadius)),
    waist: Math.min(20, Math.max(-20, params.waist)),
    waves: Math.min(16, Math.max(3, Math.round(params.waves))),
    amplitude: Math.min(15, Math.max(0, params.amplitude)),
    twist: Math.min(3, Math.max(0, params.twist)),
    height: Math.min(200, Math.max(60, params.height)),
  };
}

export function waveShadeRadius(theta: number, z: number, params: WaveShadeParams): number {
  const { baseRadius, waist, height, waves, amplitude, twist } = params;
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

// Vase-mode printing is support-free while the wall leans no more than 45
// degrees from vertical, i.e. while |dr/dz| <= 1.
export function waveShadeSupportFree(params: WaveShadeParams): boolean {
  return waveShadeSlope(params) <= 1 + 1e-9;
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
  if (style === "wave") return [];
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

export async function buildMaskSTL(params: MaskParams): Promise<{ data: Uint8Array; stats: MaskPrintStats }> {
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
  const widthMm = Math.round(solid.bounds.max[0] - solid.bounds.min[0]);
  const depthMm = Math.round(solid.bounds.max[1] - solid.bounds.min[1]);
  const heightMm = Math.round(solid.bounds.max[2] - solid.bounds.min[2]);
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

// Builds the wavy lampshade as a watertight solid: a swept tube whose outer
// surface is the parametric wave r(theta, z), thickened inward by the wall
// thickness, closed by annular rims top and bottom, and unioned with an
// axisymmetric mounting flange + socket collar on top (mirroring the dished
// shade's collar). The tube mesh is generated by hand because the radius
// depends on theta, which Manifold's revolve cannot express.
export async function buildWaveShadeSolid(params: WaveShadeParams): Promise<MaskSolid> {
  const { Manifold, CrossSection, Mesh: ManifoldMesh } = await loadSolidKernel();
  const clamped = clampWaveShadeParams(params);
  const { height, waves } = clamped;
  const collarNeck = collarInner + wallThickness;
  const segments = Math.min(320, Math.max(180, waves * 22));
  const levels = Math.min(100, Math.max(60, Math.round(height / 2)));

  const positions: number[] = [];
  let maxBandRadius = 0;
  for (let j = 0; j <= levels; j++) {
    const z = (height * j) / levels;
    for (let i = 0; i < segments; i++) {
      const theta = (2 * Math.PI * i) / segments;
      const radius = waveShadeRadius(theta, z, clamped);
      const cosine = Math.cos(theta), sine = Math.sin(theta);
      positions.push(radius * cosine, radius * sine, z);
      const bore = Math.max(radius - wallThickness, 3);
      positions.push(bore * cosine, bore * sine, z);
      if (z >= height - wallThickness) maxBandRadius = Math.max(maxBandRadius, radius);
    }
  }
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
    // Mounting flange: a 3 mm plate spanning from the cable bore out past the
    // widest wall point in the top band, so it always welds the wave crests
    // and troughs together and carries the collar.
    const flangeBase = height - wallThickness;
    const widest = maxBandRadius + 0.5;
    // R0(H) = baseRadius exactly (sin(pi) = 0), so the smallest top inner
    // radius over all theta is baseRadius - amplitude - wall thickness.
    const minTopInner = clamped.baseRadius - clamped.amplitude - wallThickness;
    const boreRadius = minTopInner > 8 ? Math.min(cableRadius, minTopInner - 1.5) : 0;
    const flangeProfile: Array<[number, number]> = boreRadius > 0
      ? [[boreRadius, flangeBase], [widest, flangeBase], [widest, height], [boreRadius, height]]
      : [[0, flangeBase], [widest, flangeBase], [widest, height]];
    const flange = own(Manifold.revolve(own(new CrossSection(flangeProfile, "Positive")), 96));
    const collarProfile: Array<[number, number]> = [
      [collarInner, height],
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
