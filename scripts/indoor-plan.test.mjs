import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { defaultFloorId, floorPlan, indoorCategory, indoorFeatureLabel, indoorFeatureSelections, loadIndoorVenues, normalizeIndoorVenues, ringsToPath } from "../lib/campus-indoor.ts";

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
  for (const ring of plan.outline.flat()) for (const [px, py] of ring) {
    assert.ok(Math.abs(px) < 500 && Math.abs(py) < 500, `coordinate ${px},${py} outside campus frame`);
  }
  const path = ringsToPath(plan.outline[0]);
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
  assert.ok(concourse.gates.length > 0 && concourse.gates.every(shape => shape.line?.length > 1), "gate lines");
  assert.ok(concourse.units.length > 10, "concourse units");
});

test("station floors retain openings as rings of their own slab polygons", () => {
  const station = venues.find(venue => venue.source === "mtr");
  for (const floor of station.floors) {
    const { outline } = floorPlan(station, floor.id);
    const rawSlabs = mtr.features.filter(feature => feature.properties.kind === "floor" && floor.levelIds.includes(feature.properties["ref:level"] ?? feature.properties.id));
    assert.deepEqual(outline.map(polygon => polygon.length), rawSlabs.map(slab => slab.geometry.coordinates.length));
    const slabWithOpening = outline.find(polygon => polygon.length > 1);
    assert.ok(slabWithOpening);
    assert.equal(ringsToPath(slabWithOpening).match(/M/g).length, slabWithOpening.length);
  }
});

test("one-to-one station amenity markers and outlines share choices even when their labels differ", () => {
  const station = venues.find(venue => venue.source === "mtr");
  const floor = station.floors.find(entry => entry.label === "Platform Level");
  const selections = indoorFeatureSelections(floorPlan(station, floor.id));
  const lift = selections.find(([shape]) => shape.sourceId === "742ee5f1-5224-409f-9581-9fc5d90fc583");
  assert.deepEqual(lift.map(shape => shape.kind), ["unit", "place"]);
  assert.equal(lift[1].unitRef, lift[0].sourceId);
  const stairs = selections.find(([shape]) => shape.sourceId === "4b120abe-258a-417a-8d88-67cf7a26f2cc");
  assert.deepEqual(stairs.map(shape => shape.name), ["Stairs", "Stair"]);
  const concourse = station.floors.find(entry => entry.label === "Concourse Level");
  const concourseSelections = indoorFeatureSelections(floorPlan(station, concourse.id));
  const washroom = concourseSelections.find(([shape]) => shape.category === "restroom.wheelchair");
  assert.deepEqual(washroom.map(shape => shape.name), ["Accessible Toilet", "Disable Toilet"]);
  const ramps = [...selections, ...concourseSelections].filter(([shape, linked]) =>
    shape.category === "ramp" && !shape.localName && linked?.localName);
  assert.equal(ramps.length, 3);
  for (const [shape, linked] of ramps) assert.equal(indoorFeatureLabel(shape, linked), "RAMP · 斜道");
  assert.ok(selections.some(([shape]) => shape.name === "Platform 2 East Rail Line to Admiralty"));
  assert.ok(selections.some(([shape]) => shape.name === "Platform 2"));
  assert.equal(selections.find(([shape]) => shape.name === "Exit D").length, 1);
  assert.equal(selections.filter(([shape]) => shape.name === "Step").length, 2);
});

test("Graduate Law Centre tile cuts dissolve across slabs and matched room fragments", () => {
  const lawCentre = venues.find(venue => venue.name.startsWith("Graduate Law Centre"));
  const floor = lawCentre.floors.find(floor => floor.label === "2F");
  const { outline, units } = floorPlan(lawCentre, floor.id);
  const floorFeatures = libraries.features.filter(feature => floor.levelIds.includes(feature.properties["ref:level"] ?? feature.properties.id));
  assert.equal(floorFeatures.filter(feature => feature.properties.kind === "floor").length, 2);
  assert.equal(outline.length, 1);
  // The dissolved room around the longitude tile cut spans both sides without an internal edge.
  const building = libraries.venues.flatMap(venue => venue.buildings).find(entry => floor.id.startsWith(entry.id));
  const [west, south, east, north] = building.bbox;
  const refLon = (west + east) / 2, refLat = (south + north) / 2;
  const seamX = (114.1630554 - refLon) * 111320 * Math.cos(refLat * Math.PI / 180);
  const room = units.find(shape => shape.category === "room" && shape.polygons.some(([ring]) =>
    ring.some(([x]) => x < seamX - 0.01) && ring.some(([x]) => x > seamX + 0.01)));
  assert.ok(room);
  assert.ok(units.some(shape => shape.category === "conference_room"), "different room categories remain separate");
  assert.ok(units.length < floorFeatures.filter(feature => feature.properties.kind === "unit").length);
});

test("Li Ping Medical Library rejoins a room with slightly unequal tile endpoints", () => {
  const venue = venues.find(entry => entry.name.startsWith("Li Ping Medical Library"));
  const floor = venue.floors.find(entry => entry.label === "2F");
  const { units } = floorPlan(venue, floor.id);
  const building = libraries.venues.flatMap(entry => entry.buildings).find(entry => floor.id.startsWith(entry.id));
  const [west, south, east, north] = building.bbox;
  const refLon = (west + east) / 2, refLat = (south + north) / 2;
  const seamY = (refLat - 22.3792856) * 111320;
  const endX = (114.200892 - refLon) * 111320 * Math.cos(refLat * Math.PI / 180);
  assert.ok(units.some(shape => shape.category === "room" && shape.polygons.some(([ring]) =>
    ring.some(([x, y]) => Math.abs(x - endX) < 0.001 && Math.abs(y - seamY) < 0.001)
    && ring.some(([, y]) => y < seamY - 0.01) && ring.some(([, y]) => y > seamY + 0.01))));
});

test("every floor of every venue produces a plan", () => {
  for (const venue of venues) {
    assert.ok(venue.floors.length > 0, `${venue.name} has no floors`);
    for (const floor of venue.floors) {
      const plan = floorPlan(venue, floor.id);
      assert.ok(plan, `${venue.name} ${floor.label} has no plan`);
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

test("loadIndoorVenues rejects an aborted request instead of reporting no data", async t => {
  const controller = new AbortController();
  t.mock.method(globalThis, "fetch", async () => { throw controller.signal.reason; });
  controller.abort();
  await assert.rejects(loadIndoorVenues("cuhk", controller.signal), { name: "AbortError" });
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
