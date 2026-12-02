import { barrierChannelBoxes, foldedPathMm, speedOfSound, unitCellHeight, type MetasurfaceParams } from "./acoustic-metasurface.ts";

export type AcousticVolume = {
  columns: number;
  rows: number;
  leftMm: number;
  widthMm: number;
  heightMm: number;
  sliceDepthsMm: number[];
  frameIntervalMs: number;
  frameCount: number;
  peak: number;
  pressure: Float32Array;
};

export function solveAcousticVolume(params: MetasurfaceParams): AcousticVolume {
  const { channelWidth: dy, thickness } = params;
  const heightMm = unitCellHeight(params);
  const rows = Math.round(heightMm / dy);
  const thicknessCells = Math.round(thickness / dy);
  const dx = thickness / thicknessCells;
  const padding = Math.ceil(22 / dx);
  const columns = thicknessCells + 2 * padding;
  const planeSize = columns * rows;
  const size = planeSize * rows;
  const boxes = barrierChannelBoxes(params);
  const solid = new Uint8Array(size);
  for (let z = 0; z < rows; z++) {
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < thicknessCells; x++) {
        const px = (x + 0.5) * dx, py = (y + 0.5) * dy, pz = (z + 0.5) * dy;
        if (!boxes.some(b => px >= b.x && px < b.x + b.width && py >= b.y &&
          py < b.y + b.height && pz >= b.z && pz < b.z + b.depth)) {
          solid[z * planeSize + y * columns + padding + x] = 1;
        }
      }
    }
  }
  const west = new Int32Array(size), east = new Int32Array(size);
  const south = new Int32Array(size), north = new Int32Array(size);
  const back = new Int32Array(size), front = new Int32Array(size);
  const air = new Int32Array(size), damping = new Float32Array(size);
  const source: number[] = [];
  const spongeWidth = Math.ceil(10 / dx);
  const sourceX = padding - Math.ceil(8 / dx);
  let airCount = 0;
  for (let z = 0; z < rows; z++) {
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < columns; x++) {
        const i = z * planeSize + y * columns + x;
        if (solid[i]) continue;
        const w = x > 0 ? i - 1 : i, e = x + 1 < columns ? i + 1 : i;
        const s = i + (y > 0 ? -1 : rows - 1) * columns;
        const n = i + (y + 1 < rows ? 1 : 1 - rows) * columns;
        const b = i + (z > 0 ? -1 : rows - 1) * planeSize;
        const f = i + (z + 1 < rows ? 1 : 1 - rows) * planeSize;
        west[airCount] = solid[w] ? i : w;
        east[airCount] = solid[e] ? i : e;
        south[airCount] = solid[s] ? i : s;
        north[airCount] = solid[n] ? i : n;
        back[airCount] = solid[b] ? i : b;
        front[airCount] = solid[f] ? i : f;
        const edgeDistance = Math.min(x, columns - x - 1);
        damping[airCount] = edgeDistance < spongeWidth ? 1 - 0.22 * (1 - edgeDistance / spongeWidth) ** 2 : 1;
        air[airCount++] = i;
        if (x === sourceX) source.push(i);
      }
    }
  }

  const waveSpeed = speedOfSound / 1000;
  const dt = 0.92 / (waveSpeed * Math.sqrt(1 / dx ** 2 + 2 / dy ** 2));
  const cx = (waveSpeed * dt / dx) ** 2, cyz = (waveSpeed * dt / dy) ** 2;
  const durationUs = 900 + 1.25 * foldedPathMm(params) / waveSpeed;
  const stepsPerFrame = Math.max(1, Math.ceil(durationUs / (119 * dt)));
  const frameCount = 120;
  const slices = [0, 1, Math.floor(rows / 2), rows - 2, rows - 1];
  const frameSize = slices.length * planeSize;
  const pressure = new Float32Array(frameCount * frameSize);
  let previous = new Float32Array(size), current = new Float32Array(size);
  let peak = 0;
  for (let step = 0; step <= (frameCount - 1) * stepsPerFrame; step++) {
    if (step % stepsPerFrame === 0) {
      const frame = step / stepsPerFrame;
      for (const [layer, z] of slices.entries()) {
        const slice = current.subarray(z * planeSize, (z + 1) * planeSize);
        pressure.set(slice, frame * frameSize + layer * planeSize);
        for (const value of slice) peak = Math.max(peak, Math.abs(value));
      }
      if (frame === frameCount - 1) break;
    }
    // Pressure-form FDTD: zero normal gradient at rigid faces, periodic tile sides, damped x edges.
    for (let j = 0; j < airCount; j++) {
      const i = air[j], p = current[i], d = damping[j];
      const lapX = current[west[j]] + current[east[j]] - 2 * p;
      const lapYZ = current[south[j]] + current[north[j]] + current[back[j]] + current[front[j]] - 4 * p;
      previous[i] = d * ((1 + d) * p - d * previous[i] + cx * lapX + cyz * lapYZ);
    }
    const t = (step * dt - 320) / 95;
    const pulse = (1 - 2 * t * t) * Math.exp(-t * t);
    for (const i of source) previous[i] += pulse;
    [previous, current] = [current, previous];
  }
  return {
    columns, rows, leftMm: -padding * dx, widthMm: columns * dx, heightMm,
    sliceDepthsMm: slices.map(z => (z + 0.5) * dy),
    frameIntervalMs: stepsPerFrame * dt / 1000, frameCount, peak, pressure,
  };
}
