import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  bandAverageFrequencies,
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

const root = new URL("..", import.meta.url);
const en = JSON.parse(readFileSync(new URL("app/i18n/en.json", root), "utf8"));
const zh = JSON.parse(readFileSync(new URL("app/i18n/zh.json", root), "utf8"));
const landing = readFileSync(new URL("components/landing.tsx", root), "utf8");
const page = readFileSync(new URL("app/acoustic-metasurface/page.tsx", root), "utf8");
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
  for (const needle of ["simulateMetasurface", "designBarrier", "buildBarrierSTL", "Run wave simulation", "straight holes"]) {
    assert.ok(page.includes(needle), `page.tsx must reference ${needle}`);
  }
  assert.ok(readme.includes("/acoustic-metasurface"), "README must document the metasurface studio");
});

test("the default barrier blocks far more than straight holes of the same open area", () => {
  const simulation = simulateMetasurface(defaultMetasurfaceParams, { frequencies: bandAverageFrequencies });
  assert.ok(simulation.bandAverageTransmissionLoss > 5, `labyrinth average TL too low: ${simulation.bandAverageTransmissionLoss}`);
  assert.ok(simulation.straightSpectrum, "comparison baseline missing");
  const at = frequency => simulation.spectrum.find(point => point.frequency === frequency);
  const straightAt = frequency => simulation.straightSpectrum.find(point => point.frequency === frequency);
  for (const frequency of bandAverageFrequencies) {
    const labyrinth = at(frequency)?.transmissionLoss ?? 0;
    const straight = straightAt(frequency)?.transmissionLoss ?? 0;
    assert.ok(labyrinth > straight + 3, `at ${frequency} Hz the labyrinth (${labyrinth.toFixed(1)} dB) must beat straight holes (${straight.toFixed(1)} dB)`);
  }
  for (const point of simulation.spectrum) {
    assert.ok(Number.isFinite(point.transmissionLoss) && point.transmissionLoss >= 0);
    assert.ok(Number.isFinite(point.transmission) && point.transmission >= 0 && point.transmission <= 1.0000001);
  }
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

test("metrics report the ventilated panel against the mass law", () => {
  const simulation = simulateMetasurface(defaultMetasurfaceParams, { withField: false, comparison: false });
  const { metrics } = simulation;
  assert.ok(metrics.openFraction > 0.15 && metrics.openFraction < 0.45, `open fraction ${metrics.openFraction}`);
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
  assert.equal(data.byteLength, 84 + 50 * stats.triangles, "binary STL size must match the triangle count");
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const volume = (() => {
    let signed = 0;
    for (let i = 0; i < stats.triangles; i++) {
      const base = 84 + i * 50 + 12;
      const read = offset => view.getFloat32(base + offset, true);
      const ax = read(0), ay = read(4), az = read(8);
      const bx = read(12), by = read(16), bz = read(20);
      const cx = read(24), cy = read(28), cz = read(32);
      signed += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
    }
    return signed / 6;
  })();
  assert.ok(volume > 0, `STL winding must give positive volume, got ${volume}`);
  assert.ok(stats.fitsBed, `tile ${stats.widthMm} x ${stats.depthMm} x ${stats.heightMm} mm must fit the bed`);
  assert.equal(stats.widthMm, Math.round(defaultMetasurfaceParams.thickness));
  assert.equal(stats.depthMm, Math.round(unitCellHeight(defaultMetasurfaceParams) * 3));
});

test("the spectrum grid covers the ventilated design band", () => {
  assert.equal(defaultSpectrumFrequencies[0], 500);
  assert.equal(defaultSpectrumFrequencies[defaultSpectrumFrequencies.length - 1], 6000);
  for (let i = 1; i < defaultSpectrumFrequencies.length; i++) {
    assert.ok(defaultSpectrumFrequencies[i] > defaultSpectrumFrequencies[i - 1], "frequencies must increase");
  }
});
