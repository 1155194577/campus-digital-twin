import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { scheduleSimulation } from "../app/wind-turbine/schedule-simulation.ts";
import { selectAirflowFrame } from "../app/wind-turbine/airflow-preview.ts";
import {
  airDensity,
  annualEnergy,
  bestOperatingPoint,
  defaultCurveRatios,
  describeWind,
  outerRadius,
  powerCurve,
  simulateSavonius,
} from "../lib/wind-turbine.ts";

const root = new URL("..", import.meta.url);
const en = JSON.parse(readFileSync(new URL("app/i18n/en.json", root), "utf8"));
const zh = JSON.parse(readFileSync(new URL("app/i18n/zh.json", root), "utf8"));
const landing = readFileSync(new URL("components/landing.tsx", root), "utf8");
const page = readFileSync(new URL("app/wind-turbine/page.tsx", root), "utf8");

const params = { windSpeed: 6, bucketRadius: 0.25, overlapRatio: 0.15, aspectRatio: 2, tipSpeedRatio: 0.3 };

test("the landing page links the wind turbine studio with copy in both languages", () => {
  assert.ok(landing.includes('"/wind-turbine"'), "landing.tsx must link /wind-turbine");
  for (const [dict, name] of [[en, "en"], [zh, "zh"]]) {
    assert.ok(dict.work.items.some(item => /turbine|葉輪/.test(item.action + item.title)), `${name}: turbine work item missing`);
    assert.ok(dict.capabilities.items.some(item => /fluid dynamics|流體力學/.test(item.specialties.join(""))), `${name}: CFD capability missing`);
  }
});

test("outer radius follows the overlap convention with swept diameter 2r + gap", () => {
  assert.ok(Math.abs(outerRadius(0.25, 0.15) - 2 * 0.25 / 1.15) < 1e-9);
  assert.ok(outerRadius(0.25, 0) > outerRadius(0.25, 0.3));
});

test("the solver is deterministic and produces a finite, plausible torque", () => {
  const first = simulateSavonius(params, { steps: 1200 });
  const second = simulateSavonius(params, { steps: 1200 });
  assert.equal(first.powerCoefficient, second.powerCoefficient);
  assert.ok(Number.isFinite(first.torquePerMeter));
  assert.ok(Number.isFinite(first.powerCoefficient));
  assert.ok(first.powerCoefficient > 0, `expected positive Cp at lambda 0.3, got ${first.powerCoefficient}`);
  assert.ok(first.powerCoefficient < 0.59, `Cp cannot exceed the Betz limit, got ${first.powerCoefficient}`);
  assert.ok(first.power > 0);
  assert.ok(first.latticeReynolds > 100 && first.latticeReynolds < 5000);
  assert.ok(first.Reynolds > 1e4, "the physical rotor should operate at high Reynolds number");
});

test("animation snapshots use the same swept radius as the torque and power model", () => {
  const frames = [];
  const { field } = simulateSavonius(params, { steps: 150, withField: true, onFrame: frame => frames.push(frame) });
  assert.ok(frames.length > 0);
  assert.notDeepEqual(frames[0].solid, field.solid, "rotor must move while the solver runs");
  for (const snapshot of [frames[0], field]) {
    const [cx, cy] = snapshot.rotorCenter;
    let furthest = 0;
    snapshot.solid.forEach((value, index) => {
      if (value === 1) furthest = Math.max(furthest, Math.hypot(index % snapshot.columns - cx, Math.floor(index / snapshot.columns) - cy));
    });
    assert.ok(Math.abs(furthest - snapshot.rotorRadiusCells) <= 1, `blade cells end at ${furthest} rather than ${snapshot.rotorRadiusCells}`);
  }
});

test("the Savonius self-starts in the simulated rotation direction", () => {
  const staticRun = simulateSavonius({ ...params, tipSpeedRatio: 0 }, { steps: 1400, startAngle: 2 });
  assert.ok(staticRun.torquePerMeter > 0, `static torque at theta = 2 rad should drive the rotor, got ${staticRun.torquePerMeter}`);
});

test("the power curve sweeps the ratio grid and finds a positive best point", () => {
  assert.deepEqual(defaultCurveRatios, [...defaultCurveRatios].sort((a, b) => a - b));
  const curve = powerCurve(params, [0.3, 0.5]);
  assert.equal(curve.length, 2);
  const best = bestOperatingPoint(curve);
  assert.ok(best.powerCoefficient > 0, `best Cp should be positive, got ${best.powerCoefficient}`);
  assert.ok(curve.every(point => Number.isFinite(point.powerCoefficient)));
});

test("annual energy uses a Rayleigh wind distribution and stays plausible", () => {
  const estimate = annualEnergy({ sweptArea: 0.87, powerCoefficient: 0.16, averageWindSpeed: 6 });
  assert.ok(estimate.meanPower > 0);
  assert.ok(Math.abs(estimate.kWhPerYear - estimate.meanPower * 8.76) < 1e-6, "kWh/year must be meanPower * 8760 h / 1000");
  assert.ok(estimate.kWhPerYear < 5000, "a small Savonius cannot produce grid-scale energy");
});

test("annual energy integrates only between the operating cutoffs", () => {
  const wind = { sweptArea: 1, powerCoefficient: 0.2, averageWindSpeed: 12 };
  assert.deepEqual(annualEnergy({ ...wind, cutIn: 20, cutOut: 20 }), { meanPower: 0, kWhPerYear: 0 });
  const cutIn = 19.9, cutOut = 20;
  const v = (cutIn + cutOut) / 2;
  const density = Math.PI * v / (2 * wind.averageWindSpeed ** 2) * Math.exp(-Math.PI * v ** 2 / (4 * wind.averageWindSpeed ** 2));
  const expected = (cutOut - cutIn) * density * 0.5 * airDensity * wind.powerCoefficient * wind.sweptArea * v ** 3;
  assert.ok(Math.abs(annualEnergy({ ...wind, cutIn, cutOut }).meanPower - expected) < 1e-6);
});

test("wind descriptions stay in the breeze range", () => {
  assert.equal(describeWind(1), "calm air");
  assert.equal(describeWind(12), "strong breeze");
});

test("the turbine page renders solver controls and honest model notes", () => {
  assert.match(page, /simulateSavonius/);
  assert.match(page, /bestOperatingPoint/);
  assert.match(page, /defaultCurveRatios/);
  assert.match(page, /annualEnergy/);
  assert.match(en.windTurbine.note, /lattice-Boltzmann/i);
  assert.match(en.windTurbine.note, /lower Reynolds number/i);
  assert.match(page, /TurbineScene/);
  assert.match(page, /tipSpeedRatio=\{params\.tipSpeedRatio\}/);
});

test("live simulations debounce, deliver the result, and stop the finished worker", async () => {
  const request = { type: "curve", params, ratios: defaultCurveRatios };
  const { promise: started, resolve: start } = Promise.withResolvers();
  const messages = [];
  const worker = {
    postMessage(value) { start(value); },
    terminate() { this.terminated = true; },
  };
  let created = false;
  const stop = scheduleSimulation(request, message => messages.push(message), assert.fail, () => {
    created = true;
    return worker;
  });
  assert.equal(created, false);
  assert.deepEqual(await started, request);
  const progress = { type: "curveProgress", count: 1 };
  const result = { type: "curve", points: [{ tipSpeedRatio: 0.3, powerCoefficient: 0.12 }] };
  worker.onmessage({ data: progress });
  worker.onmessage({ data: result });
  worker.onmessage({ data: progress });
  assert.deepEqual(messages, [progress, result]);
  assert.equal(worker.terminated, true);
  stop();
});

test("cancelling a pending update does not create a worker or publish a result", async () => {
  let created = false;
  const stop = scheduleSimulation({ type: "field", params }, assert.fail, assert.fail, () => {
    created = true;
  });
  stop();
  await delay(150);
  assert.equal(created, false);
});

test("failed workers report an error without publishing a late result", async () => {
  const { promise: started, resolve: start } = Promise.withResolvers();
  const worker = {
    postMessage() { start(); },
    terminate() { this.terminated = true; },
  };
  const messages = [];
  let failures = 0;
  scheduleSimulation({ type: "field", params }, message => messages.push(message), () => failures++, () => worker);
  await started;
  worker.onerror();
  worker.onmessage({ data: { type: "field" } });
  worker.onerror();
  assert.equal(worker.terminated, true);
  assert.equal(failures, 1);
  assert.deepEqual(messages, []);
});

test("active airflow frames replace a settled preview until the solve completes", () => {
  const previous = {};
  const current = {};
  const done = {};
  const request = { type: "field", params };
  const frame = { request, attempt: 0, field: current };
  assert.equal(selectAirflowFrame(previous, null, request, 0), previous);
  assert.equal(selectAirflowFrame(previous, frame, request, 0), current);
  assert.equal(selectAirflowFrame(done, frame, null, 0), done);
});

test("cancelled and failed airflow frames do not leak into the current preview", () => {
  const previous = {};
  const request = { type: "field", params };
  const nextRequest = { type: "field", params: { ...params, windSpeed: 12 } };
  const frame = { request, attempt: 0, field: {} };
  assert.equal(selectAirflowFrame(undefined, frame, nextRequest, 0), undefined);
  assert.equal(selectAirflowFrame(previous, frame, nextRequest, 0), previous);
  assert.equal(selectAirflowFrame(previous, frame, request, 1), previous);
  assert.equal(selectAirflowFrame(previous, frame, null, 0), previous);
});
