import initManifold, { type Manifold } from "manifold-3d";
import { BufferGeometry, Float32BufferAttribute, Mesh } from "three";
import { STLExporter } from "three/addons/exporters/STLExporter.js";
import { printerBed } from "./campus-stl.ts";

export const speedOfSound = 343;
const speedOfSoundMmPerMicrosecond = speedOfSound * 1e-3;
export const petgDensity = 1270;
export const concreteDensity = 2400;
export const steelDensity = 7850;

export const wallToChannelRatio = 3;
export const minBandCount = 4;
export const maxBandCount = 14;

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
  return Math.max(minBandCount, Math.min(maxBandCount, Math.round(bandCount)));
}

export function unitCellHeight(params: Pick<MetasurfaceParams, "channelWidth" | "bandCount">) {
  return params.bandCount * (1 + wallToChannelRatio) * params.channelWidth + params.channelWidth;
}

export function foldedPathMm(params: Pick<MetasurfaceParams, "thickness" | "channelWidth" | "bandCount">) {
  return params.bandCount * params.thickness + (params.bandCount - 1) * params.channelWidth;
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
  steps: number;
  cellsPerWavelength: number;
};

export function massLawArealMass(transmissionLoss: number, frequency: number) {
  return Math.pow(10, (transmissionLoss + 47.4) / 20) / frequency;
}

export const bandAverageFrequencies = [500, 750, 1000, 1500, 2000];

export const defaultSpectrumFrequencies = Array.from({ length: 20 }, (_, index) =>
  Math.round(500 * Math.pow(6000 / 500, index / 19)));

type BarrierLayout = {
  columns: number;
  rows: number;
  dx: number;
  dt: number;
  solid: Uint8Array;
  barrierStart: number;
  barrierEnd: number;
  sourceColumn: number;
  receiverColumn: number;
  spongeWidth: number;
};

const channelCellsPerChannel = 2;
const spongeMm = 10;
const airPaddingMm = 20;

export function buildLayout(params: MetasurfaceParams): BarrierLayout {
  const channelCells = channelCellsPerChannel;
  const dx = params.channelWidth / channelCells;
  const wallCells = wallToChannelRatio * channelCells;
  const thicknessCells = Math.max(6, Math.round(params.thickness / dx));
  const rows = params.bandCount * (1 + wallToChannelRatio) * channelCells + channelCells;
  const spongeCells = Math.max(16, Math.round(spongeMm / dx));
  const paddingCells = Math.round(airPaddingMm / dx);
  const columns = spongeCells + paddingCells + thicknessCells + paddingCells + spongeCells;
  const barrierStart = spongeCells + paddingCells;
  const barrierEnd = barrierStart + thicknessCells;
  const solid = new Uint8Array(columns * rows);
  for (let x = barrierStart; x < barrierEnd; x++) {
    for (let y = 0; y < rows; y++) solid[y * columns + x] = 1;
  }
  const bandStride = (1 + wallToChannelRatio) * channelCells;
  const last = params.bandCount - 1;
  for (let band = 0; band < params.bandCount; band++) {
    const bandBase = band * bandStride;
    const even = band % 2 === 0;
    let airStart: number;
    let airEnd: number;
    if (band === 0) {
      airStart = barrierStart;
      airEnd = barrierEnd - channelCells;
    } else if (band === last) {
      airStart = barrierStart + channelCells;
      airEnd = barrierEnd;
    } else if (even) {
      airStart = barrierStart;
      airEnd = barrierEnd - channelCells;
    } else {
      airStart = barrierStart + channelCells;
      airEnd = barrierEnd - channelCells;
    }
    for (let y = bandBase; y < bandBase + channelCells; y++) {
      for (let x = airStart; x < airEnd; x++) solid[y * columns + x] = 0;
    }
    if (band < last) {
      const connectorStart = even ? barrierEnd - 2 * channelCells : barrierStart + channelCells;
      for (let y = bandBase + channelCells; y < bandBase + channelCells + wallCells; y++) {
        for (let x = connectorStart; x < connectorStart + channelCells; x++) {
          solid[y * columns + x] = 0;
        }
      }
    }
  }
  const dt = (0.66 * dx) / speedOfSoundMmPerMicrosecond;
  return {
    columns,
    rows,
    dx,
    dt,
    solid,
    barrierStart,
    barrierEnd,
    sourceColumn: spongeCells + Math.round(2 / dx),
    receiverColumn: Math.min(columns - spongeCells - 2, barrierEnd + Math.round(6 / dx)),
    spongeWidth: spongeCells,
  };
}

export function runWave(
  layout: BarrierLayout,
  options: { record?: boolean; snapshot?: boolean } = {},
) {
  const { columns, rows, dx, dt, solid, spongeWidth } = layout;
  const courantNumber = (speedOfSoundMmPerMicrosecond * dt) / dx;
  const size = columns * rows;
  const pressure = new Float32Array(size);
  const velocityX = new Float32Array(size);
  const velocityY = new Float32Array(size);
  const pulseCenter = 1500;
  const pulseWidth = 150;
  const pulseDelay = 4 * pulseWidth;
  const sourceColumn = layout.sourceColumn;
  const receiverColumn = layout.receiverColumn;
  const runTime = pulseDelay + 3.2 * ((columns - 2 * spongeWidth) * dx) / speedOfSoundMmPerMicrosecond + 1400;
  const steps = Math.ceil(runTime / dt);
  const record = options.record === false ? null : new Float32Array(steps);
  const sponge = new Float32Array(columns);
  for (let x = 0; x < spongeWidth; x++) {
    const t = 1 - x / spongeWidth;
    sponge[x] = sponge[columns - 1 - x] = 0.5 * t * t;
  }
  let snapshot: Float32Array | null = null;
  let receiverPeak = -1;
  let receiverPeakStep = 0;

  for (let step = 0; step < steps; step++) {
    const time = step * dt;
    for (let y = 0; y < rows; y++) {
      pressure[y * columns + sourceColumn] += Math.sin(2 * Math.PI * (pulseCenter * 1e-6) * time) *
        Math.exp(-Math.pow((time - pulseDelay) / pulseWidth, 2));
    }
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < columns; x++) {
        const index = y * columns + x;
        if (solid[index]) {
          velocityX[index] = 0;
          velocityY[index] = 0;
          continue;
        }
        const leftSolid = x > 0 ? solid[index - 1] !== 0 : false;
        const downSolid = y > 0
          ? solid[index - columns] !== 0
          : solid[(rows - 1) * columns + x] !== 0;
        const left = leftSolid
          ? pressure[index]
          : x > 0 ? pressure[index - 1] : pressure[y * columns + columns - 1];
        const down = downSolid
          ? pressure[index]
          : y > 0 ? pressure[index - columns] : pressure[(rows - 1) * columns + x];
        velocityX[index] += (left - pressure[index]) * courantNumber;
        velocityY[index] += (down - pressure[index]) * courantNumber;
        if (sponge[x]) {
          velocityX[index] *= 1 - sponge[x];
          velocityY[index] *= 1 - sponge[x];
        }
      }
    }
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < columns; x++) {
        const index = y * columns + x;
        if (solid[index]) continue;
        const rightX = x + 1 < columns ? x + 1 : 0;
        const divergence = velocityX[y * columns + rightX] - velocityX[index] + velocityY[(y + 1 < rows ? y + 1 : 0) * columns + x] - velocityY[index];
        pressure[index] = (pressure[index] - courantNumber * divergence) * (sponge[x] ? 1 - sponge[x] : 1);
      }
    }
    if (record) {
      let sum = 0;
      for (let y = 0; y < rows; y++) sum += pressure[y * columns + receiverColumn];
      const value = sum / rows;
      record[step] = value;
      if (Math.abs(value) > receiverPeak) {
        receiverPeak = Math.abs(value);
        receiverPeakStep = step;
        if (options.snapshot) snapshot = pressure.slice();
      }
    }
  }
  void receiverPeakStep;
  return { record, snapshot, steps };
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

function spectrumFromRecords(
  incidentRecord: Float32Array,
  transmittedRecord: Float32Array,
  frequencies: number[],
  dt: number,
): SpectrumPoint[] {
  return frequencies.map(frequency => {
    const incident = goertzelMagnitude(incidentRecord, frequency, dt);
    const transmitted = goertzelMagnitude(transmittedRecord, frequency, dt);
    const transmission = transmitted / Math.max(incident, 1e-12);
    const transmissionLoss = incident > 0
      ? Math.max(-10, Math.min(80, 20 * Math.log10(incident / Math.max(transmitted, 1e-12 * incident))))
      : 80;
    return { frequency, transmissionLoss, transmission };
  });
}

function averageLoss(spectrum: SpectrumPoint[], frequencies: number[]) {
  const relevant = spectrum.filter(point => point.frequency >= frequencies[0] && point.frequency <= frequencies[frequencies.length - 1]);
  const pool = relevant.length > 0 ? relevant : spectrum;
  return pool.reduce((sum, point) => sum + point.transmissionLoss, 0) / pool.length;
}

function straightSolid(layout: BarrierLayout) {
  const { columns, rows, solid, barrierStart, barrierEnd } = layout;
  const straight = new Uint8Array(columns * rows);
  for (let x = barrierStart; x < barrierEnd; x++) {
    for (let y = 0; y < rows; y++) straight[y * columns + x] = 1;
  }
  const channelCells = channelCellsPerChannel;
  const bandStride = (1 + wallToChannelRatio) * channelCells;
  for (let y = 0; y < rows; y++) {
    const band = Math.floor(y / bandStride);
    const within = y - band * bandStride;
    if (within < channelCells) {
      for (let x = barrierStart; x < barrierEnd; x++) straight[y * columns + x] = 0;
    }
  }
  return straight;
}

export function simulateMetasurface(
  params: MetasurfaceParams,
  options: { frequencies?: number[]; withField?: boolean; comparison?: boolean } = {},
): MetasurfaceSimulation {
  const frequencies = options.frequencies ?? defaultSpectrumFrequencies;
  const layout = buildLayout(params);
  const emptySolid = new Uint8Array(layout.columns * layout.rows);
  const reference = runWave({ ...layout, solid: emptySolid }, { record: true });
  const barrier = runWave(layout, { record: true, snapshot: options.withField !== false });
  const spectrum = spectrumFromRecords(reference.record!, barrier.record!, frequencies, layout.dt);
  let straightSpectrum: SpectrumPoint[] | null = null;
  if (options.comparison !== false) {
    const straight = runWave({ ...layout, solid: straightSolid(layout) }, { record: true });
    straightSpectrum = spectrumFromRecords(reference.record!, straight.record!, frequencies, layout.dt);
  }
  const peak = spectrum.reduce((best, point) => (point.transmissionLoss > best.transmissionLoss ? point : best), spectrum[0]);
  const bandAverageTransmissionLoss = averageLoss(spectrum, bandAverageFrequencies);
  let openCells = 0;
  let barrierCells = 0;
  for (let x = layout.barrierStart; x < layout.barrierEnd; x++) {
    for (let y = 0; y < layout.rows; y++) {
      barrierCells++;
      if (!layout.solid[y * layout.columns + x]) openCells++;
    }
  }
  const openFraction = openCells / barrierCells;
  const path = foldedPathMm(params);
  const arealMass = (params.thickness * 1e-3) * (1 - openFraction) * petgDensity;
  const massLawArealMassValue = massLawArealMass(bandAverageTransmissionLoss, 1000);
  const metrics: BarrierMetrics = {
    arealMass,
    openFraction,
    foldedPathMm: path,
    massLawArealMass: massLawArealMassValue,
    concreteMm: massLawArealMassValue / concreteDensity * 1000,
    steelMm: massLawArealMassValue / steelDensity * 1000,
  };
  const snapshot = barrier.snapshot ?? new Float32Array(layout.columns * layout.rows);
  return {
    params,
    unitCellHeight: unitCellHeight(params),
    spectrum,
    straightSpectrum,
    peak,
    bandAverageTransmissionLoss,
    field: {
      columns: layout.columns,
      rows: layout.rows,
      pressure: snapshot,
      solid: layout.solid,
      extentX: layout.columns * layout.dx,
      extentY: layout.rows * layout.dx,
    },
    metrics,
    steps: barrier.steps,
    cellsPerWavelength: speedOfSound / (1500 * layout.dx * 1e-3),
  };
}

export function designBarrier(
  base: MetasurfaceParams,
  options: { frequencies?: number[] } = {},
): MetasurfaceSimulation {
  const score = (simulation: MetasurfaceSimulation) => simulation.bandAverageTransmissionLoss;
  let bestParams: MetasurfaceParams | null = null;
  let bestScore = -Infinity;
  const bandCounts = [...new Set([
    clampBandCount(base.bandCount - 2),
    clampBandCount(base.bandCount),
    clampBandCount(base.bandCount + 2),
  ])];
  const thicknesses = [...new Set([
    Math.round(base.thickness * 0.8 * 10) / 10,
    Math.round(base.thickness * 10) / 10,
    Math.round(base.thickness * 1.2 * 10) / 10,
  ])];
  for (const bandCount of bandCounts) {
    for (const thickness of thicknesses) {
      const candidate = { ...base, bandCount, thickness };
      const simulation = simulateMetasurface(candidate, { ...options, withField: false, comparison: false });
      if (score(simulation) > bestScore) {
        bestScore = score(simulation);
        bestParams = candidate;
      }
    }
  }
  if (!bestParams) throw new Error("No barrier candidates were evaluated.");
  return simulateMetasurface(bestParams, options);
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

export async function buildBarrierSTL(params: MetasurfaceParams): Promise<{ data: Uint8Array; stats: BarrierPrintStats }> {
  const { Manifold } = await loadSolidKernel();
  const stacks = 3;
  const widthRepeats = 2;
  const channel = params.channelWidth;
  const bandStride = (1 + wallToChannelRatio) * channel;
  const cellHeight = unitCellHeight(params);
  const tileHeight = stacks * cellHeight;
  const tileWidth = widthRepeats * cellHeight;
  const voids: Manifold[] = [];
  const addBox = (sx: number, sy: number, sz: number, ox: number, oy: number, oz: number) => {
    const box = Manifold.cube([sx, sy, sz]);
    try {
      voids.push(box.translate([ox, oy, oz]));
    } finally {
      box.delete();
    }
  };
  for (let stack = 0; stack < stacks; stack++) {
    const stackBase = stack * cellHeight;
    for (let band = 0; band < params.bandCount; band++) {
      const bandBase = stackBase + band * bandStride;
      const even = band % 2 === 0;
      const airStart = band === params.bandCount - 1 ? channel : even ? 0 : channel;
      const airEnd = even || band === params.bandCount - 1
        ? params.thickness - (even ? channel : 0)
        : params.thickness - channel;
      addBox(airEnd - airStart, channel, tileWidth, airStart, bandBase, 0);
      if (band < params.bandCount - 1) {
        const connectorStart = even ? params.thickness - 2 * channel : channel;
        addBox(channel, wallToChannelRatio * channel, tileWidth, connectorStart, bandBase + channel, 0);
      }
    }
  }
  const openings = Manifold.union(voids);
  voids.forEach(v => v.delete());
  const tile = Manifold.cube([params.thickness, tileHeight, tileWidth]).subtract(openings);
  openings.delete();
  if (tile.status() !== "NoError" || tile.isEmpty()) {
    tile.delete();
    throw new Error("Barrier solid is not printable.");
  }
  const bounds = tile.boundingBox();
  const mesh = tile.getMesh() as unknown as { vertProperties: Float32Array; triVerts: Uint32Array };
  tile.delete();
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(mesh.vertProperties, 3));
  geometry.setIndex(Array.from(mesh.triVerts));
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
