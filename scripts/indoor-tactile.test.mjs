import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { floorPlan, normalizeIndoorVenues } from "../lib/campus-indoor.ts";
import { indoorTactileFor, symbolKind, tactileEntries, tactileFileStem, tactileIndoorSheet, tactileIndoorSTL } from "../lib/indoor-tactile.ts";

const root = new URL("..", import.meta.url);
const libraries = JSON.parse(readFileSync(new URL("public/data/cuhk-indoor.json", root), "utf8"));
const mtr = JSON.parse(readFileSync(new URL("public/data/cuhk-mtr-indoor.json", root), "utf8"));
const venues = normalizeIndoorVenues([libraries, mtr]);
const component = readFileSync(new URL("components/indoor-plan.tsx", root), "utf8");

const everyPlan = () => {
  const plans = [];
  for (const venue of venues) {
    for (const floor of venue.floors) {
      const plan = floorPlan(venue, floor.id);
      assert.ok(plan, `no drawable plan for ${venue.name} ${floor.label}`);
      plans.push({ venue, plan });
    }
  }
  return plans;
};

test("every indoor venue floor produces a tactile sheet with braille and a legend", () => {
  const plans = everyPlan();
  assert.ok(plans.length >= 40, `only ${plans.length} drawable floors`);
  for (const { venue, plan } of plans) {
    const sheet = tactileIndoorSheet(venue, plan);
    assert.ok(sheet.title.startsWith(venue.name), `title for ${venue.id} ${plan.floor.label}`);
    assert.ok(sheet.svg.includes(sheet.title.slice(0, 40)), `title text in svg for ${venue.id} ${plan.floor.label}`);
    assert.ok(/[\u2800-\u28ff]/.test(sheet.svg), `braille in svg for ${venue.id} ${plan.floor.label}`);
    assert.ok(sheet.legend.length > 0, `legend for ${venue.id} ${plan.floor.label}`);
    const badgeCenters = [...sheet.svg.matchAll(/<circle cx="([^"]+)" cy="([^"]+)" r="3\.1" fill="#fff"/g)]
      .map(([, x, y]) => [+x, +y]);
    assert.equal(badgeCenters.length, sheet.legend.length);
    for (const [i, [x, y]] of badgeCenters.entries()) {
      assert.ok(x >= 13 && x <= 203 && y >= 27 && y <= 197, "badge fits the map");
      for (const [otherX, otherY] of badgeCenters.slice(0, i)) {
        assert.ok(Math.hypot(otherX - x, otherY - y) >= 6.7, "badges cannot overlap");
      }
    }
    for (const entry of sheet.legend) {
      assert.match(entry.braille, /^[\u2800-\u28ff ]+$/, `braille cell for ${venue.id} ${plan.floor.label} entry ${entry.index}`);
    }
    if (sheet.omitted > 0) {
      assert.ok(sheet.svg.includes(`+${sheet.omitted} more features`), `omitted note for ${venue.id} ${plan.floor.label}`);
    } else {
      assert.ok(!sheet.svg.includes("more features"), `stray omitted note for ${venue.id} ${plan.floor.label}`);
    }
  }
});

test("a floor with just a symbol still exports a solid plate", () => {
  const { venue, plan } = everyPlan()[0];
  const model = tactileIndoorSTL(venue, { ...plan, outline: [], units: [], gates: [], places: plan.places.slice(0, 1) });
  assert.equal(model.stats.symbols, 1);
  assert.equal(model.stats.walls, 0);
  assertSolidPlate(model);
});

function assertSolidPlate({ data, stats }) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const triangles = view.getUint32(80, true);
  assert.equal(data.byteLength, 84 + 50 * triangles);
  assert.equal(stats.triangles, triangles);
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  const edges = new Map();
  const neighbors = Array.from({ length: triangles }, () => []);
  const vertices = new Map();
  let volume = 0;
  for (let face = 0; face < triangles; face++) {
    const points = Array.from({ length: 3 }, (_, corner) => min.map((_, axis) => {
      const value = view.getFloat32(96 + 50 * face + 12 * corner + 4 * axis, true);
      assert.ok(Number.isFinite(value));
      min[axis] = Math.min(value, min[axis]);
      max[axis] = Math.max(value, max[axis]);
      return value;
    }));
    const ids = points.map(point => {
      const key = point.join(",");
      if (!vertices.has(key)) vertices.set(key, vertices.size);
      return vertices.get(key);
    });
    const [a, b, c] = points;
    const [ux, uy, uz] = b.map((value, i) => value - a[i]);
    const [vx, vy, vz] = c.map((value, i) => value - a[i]);
    const normal = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    assert.ok(normal.some(value => value !== 0), "zero-area triangle");
    volume += normal.reduce((sum, value, i) => sum + value * a[i], 0) / 6;
    for (let i = 0; i < 3; i++) {
      const from = ids[i], to = ids[(i + 1) % 3];
      const key = Math.min(from, to) * triangles * 3 + Math.max(from, to);
      const previous = edges.get(key);
      if (!previous) edges.set(key, { from, face });
      else {
        assert.ok(previous.from !== from && !previous.paired, "edge must have exactly two opposite faces");
        previous.paired = true;
        neighbors[face].push(previous.face);
        neighbors[previous.face].push(face);
      }
    }
  }
  assert.ok([...edges.values()].every(edge => edge.paired), "open edge");
  const connected = new Set([0]);
  for (const face of connected) for (const next of neighbors[face]) connected.add(next);
  assert.equal(connected.size, triangles, "base and relief must form one connected shell");
  assert.deepEqual(min, [0, 0, 0]);
  assert.ok(max[0] <= 220 && max[1] <= 220 && max[2] <= 250);
  for (const [i, dimension] of ["width", "depth", "height"].entries()) {
    assert.ok(Math.abs(max[i] - stats[dimension]) < 0.00002, dimension);
  }
  assert.ok(max[2] > 3 && max[2] < 6, "relief stands above a 3 mm base in Z");
  assert.ok(volume > 3 * max[0] * max[1], "outward winding and positive relief volume");
}

test("every indoor venue floor produces a binary STL that fits the build plate", () => {
  const plans = everyPlan();
  let checked = 0;
  for (const { venue, plan } of plans) {
    const model = tactileIndoorSTL(venue, plan);
    assert.doesNotThrow(() => assertSolidPlate(model), `${venue.name} ${plan.floor.label}`);
    checked += 1;
    assert.ok(model.stats.width <= 220.000001 && model.stats.depth <= 220.000001, `bed fit for ${venue.id} ${plan.floor.label}: ${model.stats.width} x ${model.stats.depth}`);
    assert.ok(model.stats.height <= 250.000001, `height fit for ${venue.id} ${plan.floor.label}`);
    assert.ok(model.stats.walls > 0, `walls for ${venue.id} ${plan.floor.label}`);
    assert.ok(model.stats.symbols > 0, `symbols for ${venue.id} ${plan.floor.label}`);
    assert.equal(model.stats.triangles, Math.floor((model.stats.bytes - 84) / 50), `triangle count for ${venue.id} ${plan.floor.label}`);
    assert.equal(model.data.byteLength, model.stats.bytes);
    assert.notEqual(String.fromCharCode(...model.data.slice(0, 5)), "solid", `binary STL for ${venue.id} ${plan.floor.label}`);
    assert.match(model.filename, /-tactile\.stl$/, `filename for ${venue.id} ${plan.floor.label}`);
    assert.equal(model.filename, `${tactileFileStem(venue, plan)}-tactile.stl`);
  }
  assert.ok(checked >= 40, `only ${checked} STLs built`);
});

test("braille labels add dots and can be turned off", () => {
  const library = venues.find(venue => venue.name === "University Library");
  const gf = library.floors.find(floor => floor.label === "GF");
  const plan = floorPlan(library, gf.id);
  const withLabels = tactileIndoorSTL(library, plan);
  const withoutLabels = tactileIndoorSTL(library, plan, { labels: false });
  assertSolidPlate(withoutLabels);
  assert.ok(withLabels.stats.labels > 100, `only ${withLabels.stats.labels} braille dots`);
  assert.ok(withLabels.stats.triangles > withoutLabels.stats.triangles, "labels should add triangles");
  assert.ok(withoutLabels.stats.labels === 0);
  const entries = tactileEntries(plan);
  assert.ok(entries.length > 40, `only ${entries.length} entries`);
  assert.equal(entries[0].braille.length >= 2, true, "digit braille has number sign plus digit");
});

test("missing floors and unprintable inputs are handled without exporting a plate", () => {
  const { venue, plan } = everyPlan()[0];
  assert.equal(indoorTactileFor(venue, "missing floor"), null);
  assert.throws(() => tactileIndoorSTL(venue, { ...plan, viewBox: [0, 0, 0, 0] }), /no drawable area/);
  assert.throws(() => tactileIndoorSTL(venue, plan, { targetSize: 0 }), /larger plate/);
  const blank = { ...plan, outline: [], units: [], gates: [], places: [] };
  assert.deepEqual(tactileIndoorSheet(venue, blank).legend, []);
  assert.throws(() => tactileIndoorSTL(venue, blank), /no printable features/);
});

test("oversized requests are clamped to the build plate", () => {
  const { venue, plan } = everyPlan()[0];
  const model = tactileIndoorSTL(venue, plan, { targetSize: 300 });
  assert.equal(Math.round(Math.max(model.stats.width, model.stats.depth)), 220);
  assertSolidPlate(model);
});

test("symbols map to tactile shapes by category", () => {
  assert.equal(symbolKind("facility.connector.elevator"), "lift");
  assert.equal(symbolKind("escalator"), "escalator");
  assert.equal(symbolKind("facility.connector.stairs"), "stairs");
  assert.equal(symbolKind("restroom.wheelchair"), "washroom");
  assert.equal(symbolKind("restroom"), "washroom");
  assert.equal(symbolKind("faregate"), "entrance");
  assert.equal(symbolKind("room"), "point");
});

test("the indoor plan viewer offers tactile SVG and STL downloads", () => {
  assert.match(component, /Tactile sheet \(SVG\)/);
  assert.match(component, /Tactile plate \(STL\)/);
  assert.match(component, /tactileIndoorSheet/);
  assert.match(component, /tactileIndoorSTL/);
  assert.match(component, /image\/svg\+xml/);
  assert.match(component, /model\/stl/);
});
