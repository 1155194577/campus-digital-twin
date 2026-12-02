import initManifold, { type Manifold } from "manifold-3d";
import { BufferGeometry, Float32BufferAttribute, Mesh } from "three";
import { STLExporter } from "three/addons/exporters/STLExporter.js";
import { createPressureTransfer, spongeDamping } from "./acoustic-frequency.ts";
import { printerBed } from "./campus-stl.ts";

export const speedOfSound = 343;
const speedOfSoundMmPerMicrosecond = speedOfSound * 1e-3;
export const petgDensity = 1270;
export const concreteDensity = 2400;
export const steelDensity = 7850;

export const wallToChannelRatio = 3;
export const minBandCount = 4;
export const maxBandCount = 14;
export const maxPanelThickness = 30;

export type MetasurfaceParams = {
  thickness: number;
  channelWidth: number;
  bandCount: number;
};

export const defaultMetasurfaceParams: MetasurfaceParams = {
  thickness: 9,
  channelWidth: 1.2,
  bandCount: 8,
};

export function clampBandCount(bandCount: number) {
  return Math.max(minBandCount, Math.min(maxBandCount, 2 * Math.round(bandCount / 2)));
}

export function minPanelThickness(channelWidth: number) {
  return Math.max(6, Math.ceil(8 * channelWidth) / 2);
}

export function unitCellHeight(params: Pick<MetasurfaceParams, "channelWidth" | "bandCount">) {
  return (params.bandCount * (1 + wallToChannelRatio) + 3) * params.channelWidth;
}

export function foldedPathMm(params: Pick<MetasurfaceParams, "thickness" | "channelWidth" | "bandCount">) {
  const { bandCount, thickness, channelWidth } = params;
  return thickness + bandCount * (thickness + (wallToChannelRatio - 2) * channelWidth);
}

function channelRuns(thickness: number, channel: number, coilCount: number) {
  const runs: { x: number; y: number; width: number; height: number }[] = [];
  for (let band = 0; band <= coilCount; band++) {
    const y = channel + band * (1 + wallToChannelRatio) * channel;
    const x = band === 0 ? 0 : channel;
    const end = band === coilCount ? thickness : thickness - channel;
    runs.push({ x, y, width: end - x, height: channel });
    if (band < coilCount) {
      runs.push({
        x: band % 2 === 0 ? thickness - 2 * channel : channel,
        y: y + channel,
        width: channel,
        height: wallToChannelRatio * channel,
      });
    }
  }
  return runs;
}

export type SpectrumPoint = { frequency: number; transmissionLoss: number; transmission: number };

export type WaveField = {
  columns: number;
  rows: number;
  pressure: Float32Array;
  solid: Uint8Array;
  extentX: number;
  extentY: number;
};

export type BarrierMetrics = {
  arealMass: number;
  openFraction: number;
  foldedPathMm: number;
  massLawArealMass: number;
  concreteMm: number;
  steelMm: number;
};

export type MetasurfaceSimulation = {
  params: MetasurfaceParams;
  unitCellHeight: number;
  spectrum: SpectrumPoint[];
  straightSpectrum: SpectrumPoint[] | null;
  peak: SpectrumPoint;
  bandAverageTransmissionLoss: number;
  field: WaveField;
  metrics: BarrierMetrics;
  cellsPerWavelength: number;
};

export function massLawArealMass(transmissionLoss: number, frequency: number) {
  return Math.pow(10, (transmissionLoss + 47.4) / 20) / frequency;
}

export const bandAverageFrequencies = [500, 750, 1000, 1500, 2000];

export const defaultSpectrumFrequencies = [...new Set([
  ...bandAverageFrequencies,
  ...Array.from({ length: 20 }, (_, index) => Math.round(500 * Math.pow(6000 / 500, index / 19))),
])].sort((a, b) => a - b);

export type BarrierLayout = {
  columns: number;
  rows: number;
  dx: number;
  dt: number;
  courantNumber: number;
  solid: Uint8Array;
  barrierStart: number;
  barrierEnd: number;
  sourceColumn: number;
  receiverColumn: number;
  spongeWidth: number;
  pathMm: number;
};

const channelCellsPerChannel = 2;
const spongeMm = 10;
const airPaddingMm = 20;

export function buildLayout(params: MetasurfaceParams): BarrierLayout {
  const channelCells = channelCellsPerChannel;
  const dx = params.channelWidth / channelCells;
  const thicknessCells = Math.round(params.thickness / dx);
  const rows = unitCellHeight({ ...params, channelWidth: channelCells });
  const spongeCells = Math.max(16, Math.round(spongeMm / dx));
  const paddingCells = Math.round(airPaddingMm / dx);
  const columns = spongeCells + paddingCells + thicknessCells + paddingCells + spongeCells;
  const barrierStart = spongeCells + paddingCells;
  const barrierEnd = barrierStart + thicknessCells;
  const solid = new Uint8Array(columns * rows);
  for (let x = barrierStart; x < barrierEnd; x++) {
    for (let y = 0; y < rows; y++) solid[y * columns + x] = 1;
  }
  for (const run of channelRuns(thicknessCells, channelCells, params.bandCount)) {
    for (let y = run.y; y < run.y + run.height; y++) {
      for (let x = run.x; x < run.x + run.width; x++) solid[y * columns + barrierStart + x] = 0;
    }
  }
  const courantNumber = 0.66;
  const dt = (courantNumber * dx) / speedOfSoundMmPerMicrosecond;
  return {
    columns,
    rows,
    dx,
    dt,
    courantNumber,
    solid,
    barrierStart,
    barrierEnd,
    sourceColumn: spongeCells + Math.round(2 / dx),
    receiverColumn: Math.min(columns - spongeCells - 2, barrierEnd + Math.round(6 / dx)),
    spongeWidth: spongeCells,
    pathMm: foldedPathMm(params) + airPaddingMm,
  };
}

const pulseWidthUs = 150;
const pulseDelayUs = 4 * pulseWidthUs;

export function runWave(
  layout: BarrierLayout,
  options: { record?: boolean; snapshot?: boolean; durationUs?: number } = {},
) {
  const { columns, rows, dt, courantNumber, solid, spongeWidth } = layout;
  const size = columns * rows;
  const pressure = new Float32Array(size);
  const velocityX = new Float32Array(size);
  const velocityY = new Float32Array(size);
  const pulseCenter = 1500;
  const sourceColumn = layout.sourceColumn;
  const receiverColumn = layout.receiverColumn;
  const duration = options.durationUs ?? pulseDelayUs + 1400 + 3 * layout.pathMm / speedOfSoundMmPerMicrosecond;
  const steps = Math.ceil(duration / dt);
  const record = options.record ? new Float32Array(steps) : null;
  const damping = Float64Array.from({ length: columns }, (_, x) => spongeDamping(x, columns, spongeWidth));
  const air = new Int32Array(size);
  const left = new Int32Array(size);
  const down = new Int32Array(size);
  const right = new Int32Array(size);
  const up = new Int32Array(size);
  const attenuation = new Float64Array(size);
  let airCount = 0;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < columns; x++) {
      const index = y * columns + x;
      if (solid[index]) continue;
      const west = x > 0 ? index - 1 : index + columns - 1;
      const south = y > 0 ? index - columns : index + (rows - 1) * columns;
      air[airCount] = index;
      left[airCount] = solid[west] ? index : west;
      down[airCount] = solid[south] ? index : south;
      right[airCount] = x + 1 < columns ? index + 1 : index - columns + 1;
      up[airCount] = y + 1 < rows ? index + columns : x;
      attenuation[airCount] = damping[x];
      airCount++;
    }
  }

  let snapshot: Float32Array | null = null;
  let receiverPeak = 0;
  for (let step = 0; step < steps; step++) {
    const time = step * dt;
    const pulse = Math.sin(2 * Math.PI * (pulseCenter * 1e-6) * time) *
      Math.exp(-Math.pow((time - pulseDelayUs) / pulseWidthUs, 2));
    for (let y = 0; y < rows; y++) {
      pressure[y * columns + sourceColumn] += pulse;
    }
    for (let i = 0; i < airCount; i++) {
      const index = air[i];
      velocityX[index] = Math.fround(velocityX[index] + (pressure[left[i]] - pressure[index]) * courantNumber) * attenuation[i];
      velocityY[index] = Math.fround(velocityY[index] + (pressure[down[i]] - pressure[index]) * courantNumber) * attenuation[i];
    }
    for (let i = 0; i < airCount; i++) {
      const index = air[i];
      const divergence = velocityX[right[i]] - velocityX[index] + velocityY[up[i]] - velocityY[index];
      pressure[index] = (pressure[index] - courantNumber * divergence) * attenuation[i];
    }
    let sum = 0;
    for (let y = 0; y < rows; y++) sum += pressure[y * columns + receiverColumn];
    const value = sum / rows;
    if (record) record[step] = value;
    const magnitude = Math.abs(value);
    if (magnitude > receiverPeak) {
      receiverPeak = magnitude;
      if (options.snapshot) snapshot = pressure.slice();
    }
  }
  return { record, snapshot };
}

export function goertzelMagnitude(signal: Float32Array, frequency: number, dt: number) {
  const omega = 2 * Math.PI * frequency * 1e-6 * dt;
  const coefficient = 2 * Math.cos(omega);
  let s1 = 0, s2 = 0;
  for (let i = 0; i < signal.length; i++) {
    const s = signal[i] + coefficient * s1 - s2;
    s2 = s1;
    s1 = s;
  }
  return Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - coefficient * s1 * s2));
}

function spectrumPoint(frequency: number, transmission: number): SpectrumPoint {
  return {
    frequency,
    transmission,
    transmissionLoss: Math.max(-10, Math.min(80, -20 * Math.log10(transmission))),
  };
}

function bandAverage(points: SpectrumPoint[]) {
  return points.reduce((sum, point) => sum + point.transmissionLoss, 0) / points.length;
}

function scoreLayout(layout: BarrierLayout) {
  const transfer = createPressureTransfer(layout);
  return bandAverage(bandAverageFrequencies.map(frequency => spectrumPoint(frequency, transfer(frequency))));
}

function straightSolid(layout: BarrierLayout) {
  const { columns, rows, solid, barrierStart, barrierEnd } = layout;
  const straight = new Uint8Array(columns * rows);
  for (let y = 0; y < rows; y++) {
    if (solid[y * columns + barrierStart]) straight.fill(1, y * columns + barrierStart, y * columns + barrierEnd);
  }
  return straight;
}

export function simulateMetasurface(
  params: MetasurfaceParams,
  options: { frequencies?: number[]; withField?: boolean; comparison?: boolean } = {},
): MetasurfaceSimulation {
  const frequencies = options.frequencies ?? defaultSpectrumFrequencies;
  const layout = buildLayout(params);
  const barrier = createPressureTransfer(layout);
  const points = new Map([...new Set([...frequencies, ...bandAverageFrequencies])].map(frequency =>
    [frequency, spectrumPoint(frequency, barrier(frequency))]));
  const spectrum = frequencies.map(frequency => points.get(frequency)!);
  const straight = options.comparison !== false ? createPressureTransfer({ ...layout, solid: straightSolid(layout) }) : null;
  const straightSpectrum = straight ? frequencies.map(frequency => spectrumPoint(frequency, straight(frequency))) : null;
  const peak = spectrum.reduce((best, point) => (point.transmissionLoss > best.transmissionLoss ? point : best), spectrum[0]);
  const bandAverageTransmissionLoss = bandAverage(bandAverageFrequencies.map(frequency => points.get(frequency)!));
  const cellHeight = unitCellHeight(params);
  const openFraction = params.channelWidth / cellHeight;
  const voidArea = channelRuns(params.thickness, params.channelWidth, params.bandCount)
    .reduce((area, run) => area + run.width * run.height, 0);
  const path = foldedPathMm(params);
  const arealMass = (params.thickness - (voidArea / cellHeight) * (1 - 2 * openFraction)) * 1e-3 * petgDensity;
  const massLawArealMassValue = massLawArealMass(bandAverageTransmissionLoss, 1000);
  const metrics: BarrierMetrics = {
    arealMass,
    openFraction,
    foldedPathMm: path,
    massLawArealMass: massLawArealMassValue,
    concreteMm: massLawArealMassValue / concreteDensity * 1000,
    steelMm: massLawArealMassValue / steelDensity * 1000,
  };
  const snapshot = options.withField !== false
    ? runWave(layout, { snapshot: true }).snapshot
    : null;
  return {
    params,
    unitCellHeight: cellHeight,
    spectrum,
    straightSpectrum,
    peak,
    bandAverageTransmissionLoss,
    field: {
      columns: layout.columns,
      rows: layout.rows,
      pressure: snapshot ?? new Float32Array(layout.columns * layout.rows),
      solid: layout.solid,
      extentX: layout.columns * layout.dx,
      extentY: layout.rows * layout.dx,
    },
    metrics,
    cellsPerWavelength: speedOfSound / (1500 * layout.dx * 1e-3),
  };
}

export function designBarrier(
  base: MetasurfaceParams,
  options: { frequencies?: number[]; withField?: boolean } = {},
): MetasurfaceSimulation & { startingLoss: number } {
  let bestParams: MetasurfaceParams | null = null;
  let bestScore = -Infinity;
  const bandCounts = [...new Set([
    clampBandCount(base.bandCount - 2),
    clampBandCount(base.bandCount),
    clampBandCount(base.bandCount + 2),
  ])];
  const thicknesses = [...new Set([0.8, 1, 1.2].map(factor =>
    Math.max(minPanelThickness(base.channelWidth), Math.min(maxPanelThickness, Math.round(base.thickness * factor * 2) / 2)),
  ))];
  let startingLoss: number | undefined;
  for (const bandCount of bandCounts) {
    for (const thickness of thicknesses) {
      const candidate = { ...base, bandCount, thickness };
      const score = scoreLayout(buildLayout(candidate));
      if (bandCount === base.bandCount && thickness === base.thickness) startingLoss = score;
      if (score > bestScore) {
        bestScore = score;
        bestParams = candidate;
      }
    }
  }
  if (!bestParams) throw new Error("No barrier candidates were evaluated.");
  return {
    ...simulateMetasurface(bestParams, options),
    startingLoss: startingLoss ?? scoreLayout(buildLayout(base)),
  };
}

export type BarrierPrintStats = {
  widthMm: number;
  depthMm: number;
  heightMm: number;
  triangles: number;
  fitsBed: boolean;
  bytes: number;
};

type SolidKernel = Awaited<ReturnType<typeof initManifold>>;
let kernel: Promise<SolidKernel> | null = null;

function loadSolidKernel() {
  return kernel ??= initManifold().then(module => {
    module.setup();
    return module;
  });
}

export function barrierTileSize(params: MetasurfaceParams) {
  const cellHeight = unitCellHeight(params);
  const stacks = Math.min(3, Math.floor(printerBed.depth / cellHeight));
  const widthRepeats = Math.min(2, Math.floor(printerBed.height / cellHeight));
  return { stacks, widthRepeats, tileHeight: stacks * cellHeight, tileWidth: widthRepeats * cellHeight };
}

export function barrierChannelBoxes(params: MetasurfaceParams) {
  const { channelWidth: channel, thickness, bandCount } = params;
  const cellHeight = unitCellHeight(params);
  const runs = channelRuns(thickness, channel, bandCount);
  return runs.map((run, index) => {
    const overlap = run.height > channel ? channel / 2 : 0;
    const inlet = index === 0 ? channel : 0;
    const outlet = index === runs.length - 1 ? channel : 0;
    return {
      x: run.x - inlet, y: run.y - overlap, z: channel,
      width: run.width + inlet + outlet, height: run.height + 2 * overlap, depth: cellHeight - 2 * channel,
    };
  });
}

export async function buildBarrierMesh(params: MetasurfaceParams) {
  const { Manifold } = await loadSolidKernel();
  const { stacks, widthRepeats, tileHeight, tileWidth } = barrierTileSize(params);
  const cellHeight = unitCellHeight(params);
  const voids: Manifold[] = [];
  const addBox = (sx: number, sy: number, sz: number, ox: number, oy: number, oz: number) => {
    const box = Manifold.cube([sx, sy, sz]);
    try {
      voids.push(box.translate([ox, oy, oz]));
    } finally {
      box.delete();
    }
  };
  const boxes = barrierChannelBoxes(params);
  for (let stack = 0; stack < stacks; stack++) {
    const stackBase = stack * cellHeight;
    for (let column = 0; column < widthRepeats; column++) {
      for (const box of boxes) {
        addBox(box.width, box.height, box.depth, box.x, stackBase + box.y, column * cellHeight + box.z);
      }
    }
  }
  const openings = Manifold.union(voids);
  voids.forEach(v => v.delete());
  const block = Manifold.cube([params.thickness, tileHeight, tileWidth]);
  const tile = block.subtract(openings);
  block.delete();
  openings.delete();
  if (tile.status() !== "NoError" || tile.isEmpty()) {
    tile.delete();
    throw new Error("Barrier solid is not printable.");
  }
  const mesh = tile.getMesh() as unknown as { vertProperties: Float32Array; triVerts: Uint32Array };
  const bounds = tile.boundingBox();
  tile.delete();
  return { positions: mesh.vertProperties, indices: mesh.triVerts, bounds };
}

export async function buildBarrierSTL(params: MetasurfaceParams): Promise<{ data: Uint8Array; stats: BarrierPrintStats }> {
  const { positions, indices, bounds } = await buildBarrierMesh(params);
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
  geometry.setIndex(Array.from(indices));
  const parsed = new STLExporter().parse(new Mesh(geometry), { binary: true }) as DataView;
  geometry.dispose();
  const data = new Uint8Array(parsed.buffer, parsed.byteOffset, parsed.byteLength);
  const triangles = (data.byteLength - 84) / 50;
  const widthMm = bounds.max[0] - bounds.min[0];
  const depthMm = bounds.max[1] - bounds.min[1];
  const heightMm = bounds.max[2] - bounds.min[2];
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
