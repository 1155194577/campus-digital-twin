import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { defaultFloorId, floorPlan, indoorCategory, loadIndoorVenues, normalizeIndoorVenues, ringsToPath } from "../lib/campus-indoor.ts";

const libraries = JSON.parse(readFileSync(new URL("../public/data/cuhk-indoor.json", import.meta.url), "utf8"));
const mtr = JSON.parse(readFileSync(new URL("../public/data/cuhk-mtr-indoor.json", import.meta.url), "utf8"));
const venues = normalizeIndoorVenues([libraries, mtr]);

test("both indoor snapshots normalize into venues with floors", () => {
  assert.equal(venues.length, 11, `got ${venues.length} venues`);
  const library = venues.find(venue => venue.name === "University Library");
  assert.ok(library, "University Library venue");
  assert.equal(library.source, "mapxus");
  assert.match(library.attribution, /Mapxus/);
  assert.deepEqual(library.floors.map(floor => floor.label), ["LG", "GF", "1F", "2F", "3F", "4F", "8F", "9F"]);
  const station = venues.find(venue => venue.name === "University Station");
  assert.ok(station, "University Station venue");
  assert.equal(station.source, "mtr");
  assert.equal(station.localName, "大學鐵路站");
  assert.match(station.attribution, /Lands Department/);
  assert.deepEqual(station.floors.map(floor => floor.label), ["Concourse Level", "Platform Level"]);
  assert.deepEqual(station.floors.map(floor => floor.localLabel), ["大堂", "月台"]);
  assert.ok(library.floors.every(floor => floor.levelIds.length > 0), "level ids per floor");
});

test("floorPlan projects geometry into local metres with a valid viewBox", () => {
  const library = venues.find(venue => venue.name === "University Library");
  const gf = library.floors.find(floor => floor.label === "GF");
  assert.equal(defaultFloorId(library), gf.id);
  const plan = floorPlan(library, gf.id);
  assert.ok(plan, "GF plan");
  assert.ok(plan.outline.length > 0, "floor outline");
  assert.ok(plan.units.length > 50, `only ${plan.units.length} units on GF`);
  assert.ok(plan.gates.length > 0, "gates on GF");
  assert.ok(plan.places.length > 0, "places on GF");
  const [x, y, w, h] = plan.viewBox;
  assert.ok(w > 10 && w < 200, `width ${w}`);
  assert.ok(h > 10 && h < 200, `height ${h}`);
  assert.ok(Number.isFinite(x) && Number.isFinite(y));
  assert.ok(plan.dotRadius > 0);
  for (const ring of plan.outline) for (const [px, py] of ring) {
    assert.ok(Math.abs(px) < 500 && Math.abs(py) < 500, `coordinate ${px},${py} outside campus frame`);
  }
  const path = ringsToPath([plan.outline[0]]);
  assert.match(path, /^M-?[\d.]+ -?[\d.]+/);
  assert.ok(path.endsWith("Z"));
});

test("MTR platform floor exposes platforms, faregates and vertical connectors", () => {
  const station = venues.find(venue => venue.name === "University Station");
  const platform = station.floors.find(floor => floor.label === "Platform Level");
  const plan = floorPlan(station, platform.id);
  assert.ok(plan, "platform plan");
  const platformUnits = plan.units.filter(shape => shape.category === "platform");
  assert.ok(platformUnits.length >= 1, "platform unit polygons");
  const platformPlaces = plan.places.filter(shape => shape.category === "platform");
  assert.ok(platformPlaces.length >= 2, `only ${platformPlaces.length} platform points`);
  assert.ok(plan.units.some(shape => shape.category === "elevator"), "lift on platform");
  assert.ok(plan.units.some(shape => shape.category === "stairs" || shape.category === "escalator"), "vertical connector");
  const concourse = floorPlan(station, station.floors[0].id);
  assert.ok(concourse.places.some(shape => shape.category === "faregate"), "faregates on concourse");
  assert.ok(concourse.units.length > 10, "concourse units");
});

test("every floor of every venue produces a plan", () => {
  for (const venue of venues) {
    assert.ok(venue.floors.length > 0, `${venue.name} has no floors`);
    for (const floor of venue.floors) {
      const plan = floorPlan(venue, floor.id);
      if (!plan) continue;
      assert.ok(plan.viewBox[2] > 0 && plan.viewBox[3] > 0, `${venue.name} ${floor.label} viewBox`);
      const total = plan.outline.length + plan.units.length + plan.gates.length + plan.places.length;
      assert.ok(total > 0, `${venue.name} ${floor.label} is empty`);
    }
  }
  assert.ok(!floorPlan(venues[0], "missing-floor"), "unknown floor id");
});

test("loadIndoorVenues only serves CUHK", async () => {
  assert.equal(await loadIndoorVenues("hkstp"), null);
});

test("indoor categories resolve with sensible fallbacks", () => {
  assert.equal(indoorCategory("facility.restroom.male").label, "Washroom");
  assert.equal(indoorCategory("restroom.wheelchair").label, "Accessible washroom");
  assert.equal(indoorCategory("facility.connector.elevator").label, "Lift");
  assert.equal(indoorCategory("escalator").label, "Escalator");
  assert.equal(indoorCategory("facility.connector.stairs").label, "Stairs");
  assert.equal(indoorCategory("workplace.study_room").label, "Study space");
  assert.equal(indoorCategory("facility.library_facility").label, "Library area");
  assert.equal(indoorCategory("faregate").label, "Entrance / service");
  assert.equal(indoorCategory("walkway").label, "Walkway");
  assert.equal(indoorCategory("platform").label, "Platform");
  assert.equal(indoorCategory("mystery_object").label, "Mystery object");
  assert.equal(indoorCategory("").label, "Room");
  for (const category of ["room", "office", "conference_room", "fixture.desk", "non_public", "parking"]) {
    assert.match(indoorCategory(category).color, /^#[0-9a-f]{6}$/);
  }
});
