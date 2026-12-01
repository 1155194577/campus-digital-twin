import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { floorPlan, normalizeIndoorVenues } from "../lib/campus-indoor.ts";
import { symbolKind, tactileEntries, tactileFileStem, tactileIndoorSheet, tactileIndoorSTL } from "../lib/indoor-tactile.ts";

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
      if (plan) plans.push({ venue, plan });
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

test("every indoor venue floor produces a binary STL that fits the build plate", () => {
  const plans = everyPlan();
  let checked = 0;
  for (const { venue, plan } of plans) {
    const model = tactileIndoorSTL(venue, plan);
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
  assert.ok(withLabels.stats.labels > 100, `only ${withLabels.stats.labels} braille dots`);
  assert.ok(withLabels.stats.triangles > withoutLabels.stats.triangles, "labels should add triangles");
  assert.ok(withoutLabels.stats.labels === 0);
  const entries = tactileEntries(plan);
  assert.ok(entries.length > 40, `only ${entries.length} entries`);
  assert.equal(entries[0].braille.length >= 2, true, "digit braille has number sign plus digit");
});

test("symbols map to tactile shapes by category", () => {
  assert.equal(symbolKind("facility.connector.elevator"), "lift");
  assert.equal(symbolKind("escalator"), "escalator");
  assert.equal(symbolKind("facility.connector.stairs"), "stairs");
  assert.equal(symbolKind("restroom.wheelchair"), "washroom");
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
