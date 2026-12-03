import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  bandAverageFrequencies,
  buildBarrierMesh,
  buildBarrierSTL,
  buildLayout,
  clampBandCount,
  defaultMetasurfaceParams,
  defaultSpectrumFrequencies,
  designBarrier,
  foldedPathMm,
  goertzelMagnitude,
  massLawArealMass,
  runWave,
  simulateMetasurface,
  unitCellHeight,
} from "../lib/acoustic-metasurface.ts";
import { solveAcousticVolume } from "../lib/acoustic-volume.ts";

const root = new URL("..", import.meta.url);
const en = JSON.parse(readFileSync(new URL("app/i18n/en.json", root), "utf8"));
const zh = JSON.parse(readFileSync(new URL("app/i18n/zh.json", root), "utf8"));
const landing = readFileSync(new URL("components/landing.tsx", root), "utf8");
const page = readFileSync(new URL("app/acoustic-metasurface/page.tsx", root), "utf8");
const solver = readFileSync(new URL("app/acoustic-metasurface/solver.worker.ts", root), "utf8");
const readme = readFileSync(new URL("README.md", root), "utf8");

test("the landing page links the metasurface studio with copy in both languages", () => {
  assert.ok(landing.includes('"/acoustic-metasurface"'), "landing.tsx must link /acoustic-metasurface");
  for (const [dict, name] of [[en, "en"], [zh, "zh"]]) {
    assert.ok(dict.work.items.some(item => /metasurface|超穎面/.test(item.title)), `${name}: metasurface work item missing`);
    assert.equal(dict.work.items.length, 6, `${name}: expected six work items`);
    const process = dict.work.items[5].process;
    assert.equal(process.steps.length, 3, `${name}: metasurface process needs three steps`);
  }
});

test("the studio page wires the solver, design sweep and STL export", () => {
  for (const needle of ["solver.worker.ts", "buildBarrierSTL", "straight holes"]) {
    assert.ok(page.includes(needle), `page.tsx must reference ${needle}`);
  }
  for (const needle of ["simulateMetasurface", "designBarrier"]) {
    assert.ok(solver.includes(needle), `solver.worker.ts must reference ${needle}`);
  }
  assert.ok(readme.includes("/acoustic-metasurface"), "README must document the metasurface studio");
});

test("the sound preview runs on load and on parameter changes, cancelling superseded work", () => {
  assert.match(page, /useEffect\(\(\) => \{\s*if \(designing \|\| current \|\| failed\) return;[^]*?requestSolver\(\{ kind: "wave", params \}[^]*?window\.clearTimeout\(timer\);\s*stop\?\.\(\);[^]*?\}, \[params, designing, current, failed\]\)/);
  assert.match(page, /const current = preview\?\.requestedParams === params;/);
  assert.match(page, /const volume: AcousticVolume \| null = current \? preview\.volume : null;/);
  assert.doesNotMatch(page, />\s*Run wave simulation\s*</);
});

test("the default barrier blocks more on average than straight holes of the same open area", () => {
  const simulation = simulateMetasurface(defaultMetasurfaceParams, { frequencies: bandAverageFrequencies });
  assert.ok(simulation.bandAverageTransmissionLoss > 15, `labyrinth average TL too low: ${simulation.bandAverageTransmissionLoss}`);
  assert.ok(simulation.straightSpectrum, "comparison baseline missing");
  const straightAverage = simulation.straightSpectrum.reduce((sum, point) => sum + point.transmissionLoss, 0) / bandAverageFrequencies.length;
  assert.ok(simulation.bandAverageTransmissionLoss > straightAverage + 3);
  for (const point of simulation.spectrum) {
    assert.ok(Number.isFinite(point.transmissionLoss) && point.transmissionLoss >= 0);
    assert.ok(Number.isFinite(point.transmission) && point.transmission >= 0 && point.transmission <= 1.0000001);
  }
});

test("the labyrinth has one inlet, one outlet and no short circuit", () => {
  const layout = buildLayout(defaultMetasurfaceParams);
  const { columns, rows, barrierStart, barrierEnd, solid, dx } = layout;
  const openingsAt = x => Array.from({ length: rows }, (_, y) => y * columns + x).filter(i => !solid[i]);
  const inlet = openingsAt(barrierStart);
  const outlet = openingsAt(barrierEnd - 1);
  assert.equal(inlet.length * dx, defaultMetasurfaceParams.channelWidth);
  assert.equal(outlet.length, inlet.length);
  assert.ok(solid.slice(barrierStart, barrierEnd).every(Boolean));
  assert.ok(solid.slice((rows - 1) * columns + barrierStart, (rows - 1) * columns + barrierEnd).every(Boolean));
  const queue = [...inlet];
  const distance = new Map(inlet.map(index => [index, 0]));
  for (const index of queue) {
    for (const neighbor of [index - 1, index + 1, index - columns, index + columns]) {
      const x = neighbor % columns;
      if (x < barrierStart || x >= barrierEnd || solid[neighbor] !== 0 || distance.has(neighbor)) continue;
      distance.set(neighbor, distance.get(index) + 1);
      queue.push(neighbor);
    }
  }
  const path = Math.min(...outlet.map(index => distance.get(index) ?? Infinity)) * dx;
  assert.ok(path >= 0.75 * foldedPathMm(defaultMetasurfaceParams) && path <= foldedPathMm(defaultMetasurfaceParams));
});

test("a fully solid wall reflects the pulse almost completely", () => {
  const layout = buildLayout(defaultMetasurfaceParams);
  for (let x = layout.barrierStart; x < layout.barrierEnd; x++) {
    for (let y = 0; y < layout.rows; y++) layout.solid[y * layout.columns + x] = 1;
  }
  const empty = new Uint8Array(layout.columns * layout.rows);
  const reference = runWave({ ...layout, solid: empty }, { record: true });
  const wall = runWave(layout, { record: true });
  for (const frequency of [500, 1000, 2000]) {
    const incident = goertzelMagnitude(reference.record, frequency, layout.dt);
    const transmitted = goertzelMagnitude(wall.record, frequency, layout.dt);
    assert.ok(transmitted < incident * 1e-3, `solid wall leaks at ${frequency} Hz: ${transmitted} of ${incident}`);
  }
});

test("blockage grows with the number of coils and the folded path length", () => {
  const shallow = simulateMetasurface({ ...defaultMetasurfaceParams, bandCount: 4 }, { withField: false, comparison: false });
  const deep = simulateMetasurface({ ...defaultMetasurfaceParams, bandCount: 10 }, { withField: false, comparison: false });
  assert.ok(deep.bandAverageTransmissionLoss > shallow.bandAverageTransmissionLoss,
    `more coils should block more: ${deep.bandAverageTransmissionLoss.toFixed(1)} vs ${shallow.bandAverageTransmissionLoss.toFixed(1)}`);
  assert.ok(foldedPathMm({ ...defaultMetasurfaceParams, bandCount: 10 }) > foldedPathMm(defaultMetasurfaceParams));
});

test("the simulation is deterministic", () => {
  const first = simulateMetasurface(defaultMetasurfaceParams, { withField: false, comparison: false });
  const second = simulateMetasurface(defaultMetasurfaceParams, { withField: false, comparison: false });
  assert.deepEqual(Array.from(first.spectrum.map(point => point.transmissionLoss)), Array.from(second.spectrum.map(point => point.transmissionLoss)));
});

test("the direct spectrum preserves the ranking from long pulse recordings", () => {
  const candidates = [9, 11].map(thickness => ({ ...defaultMetasurfaceParams, bandCount: 10, thickness }));
  const options = { withField: false, comparison: false, frequencies: bandAverageFrequencies };
  const simulations = candidates.map(params => simulateMetasurface(params, options));
  const scores = simulations.map(simulation => simulation.bandAverageTransmissionLoss);
  assert.ok(scores[1] > scores[0], `expected the 11 mm candidate to beat 9 mm, got ${scores.join(", ")} dB`);
  candidates.forEach((params, i) => {
    const layout = buildLayout(params);
    const recording = { record: true, durationUs: 60_000 };
    const reference = runWave({ ...layout, rows: 1, solid: new Uint8Array(layout.columns) }, recording).record;
    const transmitted = runWave(layout, recording).record;
    for (const point of simulations[i].spectrum) {
      const incident = goertzelMagnitude(reference, point.frequency, layout.dt);
      const outgoing = goertzelMagnitude(transmitted, point.frequency, layout.dt);
      const extendedLoss = 20 * Math.log10(incident / outgoing);
      assert.ok(Math.abs(point.transmissionLoss - extendedLoss) < 0.15,
        `${params.thickness} mm at ${point.frequency} Hz: direct ${point.transmissionLoss} vs recorded ${extendedLoss} dB`);
    }
  });
});

test("metrics report the ventilated panel against the mass law", () => {
  const simulation = simulateMetasurface(defaultMetasurfaceParams, { withField: false, comparison: false });
  const { metrics } = simulation;
  assert.equal(metrics.openFraction, defaultMetasurfaceParams.channelWidth / unitCellHeight(defaultMetasurfaceParams));
  assert.ok(metrics.arealMass > 1 && metrics.arealMass < 40, `areal mass ${metrics.arealMass}`);
  assert.ok(metrics.foldedPathMm > defaultMetasurfaceParams.thickness * 3, "the folded path must exceed the panel thickness");
  const reference = massLawArealMass(simulation.bandAverageTransmissionLoss, 1000);
  assert.ok(Math.abs(metrics.massLawArealMass - reference) < 1e-9);
  assert.ok(metrics.steelMm > 0 && metrics.concreteMm > metrics.steelMm);
});

test("the design sweep returns a candidate at least as good as the base design", () => {
  const base = simulateMetasurface(defaultMetasurfaceParams, { withField: false, comparison: false });
  const design = designBarrier(defaultMetasurfaceParams, { withField: false });
  assert.ok(design.bandAverageTransmissionLoss >= base.bandAverageTransmissionLoss - 1e-6,
    `design ${design.bandAverageTransmissionLoss.toFixed(2)} should not be worse than base ${base.bandAverageTransmissionLoss.toFixed(2)}`);
  assert.equal(clampBandCount(design.params.bandCount), design.params.bandCount);
  assert.ok(design.params.thickness >= 6 && design.params.thickness <= 30);
});

test("the exported tile is a printable manifold within the bed", async () => {
  const { data, stats } = await buildBarrierSTL(defaultMetasurfaceParams);
  const { positions, indices } = await buildBarrierMesh(defaultMetasurfaceParams);
  assert.equal(data.byteLength, 84 + 50 * stats.triangles, "binary STL size must match the triangle count");
  assert.equal(indices.length, 3 * stats.triangles);
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const edges = new Map();
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  const volume = (() => {
    let signed = 0;
    for (let i = 0; i < stats.triangles; i++) {
      const base = 84 + i * 50 + 12;
      const read = offset => view.getFloat32(base + offset, true);
      const ax = read(0), ay = read(4), az = read(8);
      const bx = read(12), by = read(16), bz = read(20);
      const cx = read(24), cy = read(28), cz = read(32);
      const vertices = [[ax, ay, az], [bx, by, bz], [cx, cy, cz]];
      for (const [j, vertex] of vertices.entries()) {
        const meshVertex = indices[i * 3 + j] * 3;
        assert.deepEqual(vertex, Array.from(positions.subarray(meshVertex, meshVertex + 3)));
        vertex.forEach((value, axis) => {
          min[axis] = Math.min(min[axis], value);
          max[axis] = Math.max(max[axis], value);
        });
      }
      const keys = vertices.map(vertex => vertex.join(","));
      for (let v = 0; v < 3; v++) {
        const from = keys[v], to = keys[(v + 1) % 3];
        assert.notEqual(from, to, "triangle edges must have non-zero length");
        const forward = from < to;
        const key = forward ? `${from};${to}` : `${to};${from}`;
        const [count, winding] = edges.get(key) ?? [0, 0];
        edges.set(key, [count + 1, winding + (forward ? 1 : -1)]);
      }
      signed += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
    }
    return signed / 6;
  })();
  assert.ok(volume > 0, `STL winding must give positive volume, got ${volume}`);
  assert.ok([...edges.values()].every(([count, winding]) => count === 2 && winding === 0), "every edge must have two opposite face incidences");
  assert.ok(max.every((value, axis) => value - min[axis] <= [220, 220, 250][axis]));
  assert.ok(stats.fitsBed, `tile ${stats.widthMm} x ${stats.depthMm} x ${stats.heightMm} mm must fit the bed`);
  assert.equal(stats.widthMm, defaultMetasurfaceParams.thickness);
  assert.equal(stats.depthMm, unitCellHeight(defaultMetasurfaceParams) * 3);
});

test("3D pressure respects the printable side walls and reaches the opposite side", () => {
  const params = defaultMetasurfaceParams;
  const volume = solveAcousticVolume(params);
  const { columns, rows, widthMm, leftMm, sliceDepthsMm, peak, frameCount, pressure } = volume;
  const pixels = columns * rows;
  const frameSize = pixels * sliceDepthsMm.length;
  const dx = widthMm / columns;
  const inlet = Math.round(-leftMm / dx);
  const outlet = Math.round((params.thickness - leftMm) / dx);
  const y = 1;
  const at = (frame, slice, row, x) => pressure[frame * frameSize + slice * pixels + row * columns + x];
  assert.ok(Number.isFinite(peak) && peak > 0);
  assert.equal(pressure.length, frameCount * frameSize);
  assert.ok(pressure.subarray(0, frameSize).every(value => value === 0));
  let insidePeak = 0, transmittedPeak = 0, depthVariation = 0;
  for (let frame = 0; frame < frameCount; frame++) {
    assert.equal(at(frame, 0, y, inlet), 0, "the STL side wall blocks the inlet at this depth");
    insidePeak = Math.max(insidePeak, Math.abs(at(frame, 2, y, inlet)));
    for (let row = 0; row < rows; row++) {
      const value = at(frame, 2, row, outlet + 1);
      transmittedPeak = Math.max(transmittedPeak, Math.abs(value));
      depthVariation = Math.max(depthVariation, Math.abs(value - at(frame, 0, row, outlet + 1)));
    }
  }
  assert.ok(insidePeak > peak * 0.1);
  assert.ok(transmittedPeak > peak * 0.01);
  assert.ok(depthVariation > peak * 0.001, "the air pressure must vary across depth, not be an extruded 2D solution");
});

test("the open ends do not send a measurable echo to the 3D inlet before transmission", () => {
  const params = defaultMetasurfaceParams;
  const short = solveAcousticVolume(params);
  // The reference boundary is too far away for a round trip before the pulse reaches the outlet.
  const reference = solveAcousticVolume(params, 125);
  const probe = (volume, y, distanceMm) => {
    const { columns, rows, widthMm, leftMm, sliceDepthsMm, frameCount, pressure } = volume;
    const x = Math.floor((distanceMm - leftMm) / (widthMm / columns));
    const pixels = columns * rows;
    const centerSlice = Math.floor(sliceDepthsMm.length / 2);
    return Array.from({ length: frameCount }, (_, frame) =>
      pressure[(frame * sliceDepthsMm.length + centerSlice) * pixels + y * columns + x]);
  };
  const expected = probe(reference, 1, -0.5);
  const actual = probe(short, 1, -0.5);
  const outlet = probe(reference, reference.rows - 2, params.thickness + 0.5);
  const incidentPeak = Math.max(...expected.map(Math.abs));
  const arrival = outlet.findIndex(value => Math.abs(value) > incidentPeak * 0.01);
  assert.equal(short.frameIntervalMs, reference.frameIntervalMs);
  assert.ok(arrival > 0 && arrival * reference.frameIntervalMs < 0.65, "reference must transmit before its open boundary can echo");
  const error = Math.max(...actual.slice(0, arrival).map((value, frame) => Math.abs(value - expected[frame])));
  assert.ok(error < incidentPeak * 0.005, `pre-arrival inlet error was ${(error / incidentPeak * 100).toFixed(2)}% of peak`);
});

test("the spectrum grid covers the ventilated design band", () => {
  assert.equal(defaultSpectrumFrequencies[0], 500);
  assert.equal(defaultSpectrumFrequencies[defaultSpectrumFrequencies.length - 1], 6000);
  assert.ok(bandAverageFrequencies.every(frequency => defaultSpectrumFrequencies.includes(frequency)));
  for (let i = 1; i < defaultSpectrumFrequencies.length; i++) {
    assert.ok(defaultSpectrumFrequencies[i] > defaultSpectrumFrequencies[i - 1], "frequencies must increase");
  }
});
