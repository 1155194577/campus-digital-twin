import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { foodFacts, foodKind, foodLabel, projectFood } from "../lib/campus-food.ts";

const cuhk = JSON.parse(readFileSync(new URL("../public/data/cuhk-food.json", import.meta.url), "utf8"));
const hkstp = JSON.parse(readFileSync(new URL("../public/data/hkstp-food.json", import.meta.url), "utf8"));

test("food snapshots carry OSM provenance and valid places", () => {
  for (const [campusId, snapshot] of [["cuhk", cuhk], ["hkstp", hkstp]]) {
    assert.equal(snapshot.id, `${campusId}-food`);
    assert.equal(snapshot.campusId, campusId);
    assert.ok(!Number.isNaN(Date.parse(snapshot.fetchedAt)), "fetchedAt");
    assert.match(snapshot.source, /api\.openstreetmap\.org\/api\/0\.6\/map/);
    assert.equal(snapshot.bbox.length, 4);
    assert.match(snapshot.attribution, /OpenStreetMap contributors \(ODbL\)/);
    for (const place of snapshot.places) {
      assert.match(place.id, /^(node|way)\/\d+$/);
      assert.ok(["restaurant", "fast_food", "cafe", "food_court", "bar", "pub", "ice_cream"].includes(place.kind), place.kind);
      assert.ok(Math.abs(place.lat) > 22 && Math.abs(place.lat) < 23, `lat ${place.lat}`);
      assert.ok(Math.abs(place.lon) > 113 && Math.abs(place.lon) < 115, `lon ${place.lon}`);
      assert.equal(typeof place.tags, "object");
    }
  }
});

test("the CUHK snapshot covers the college canteens", () => {
  assert.ok(cuhk.places.length >= 60, `only ${cuhk.places.length} places`);
  const names = new Set(cuhk.places.map(place => place.name));
  for (const name of ["Benjamin Franklin Centre Student Canteen", "Chung Chi College Student Canteen",
    "New Asia College Student Canteen", "United College Student Canteen", "Shaw College Student Canteen",
    "Canteen of S.H. Ho College", "Morningside College Dining Hall"]) {
    assert.ok(names.has(name), `missing ${name}`);
  }
  const student = cuhk.places.find(place => place.name === "New Asia College Student Canteen");
  assert.equal(student.localName, "新亞書院學生餐廳");
});

test("the HKSTP snapshot covers Science Park dining", () => {
  assert.ok(hkstp.places.length >= 30, `only ${hkstp.places.length} places`);
  const names = new Set(hkstp.places.map(place => place.name));
  assert.ok(names.has("McDonald's"));
  assert.ok(names.has("sensory ZERO") || names.has("Food Lab"));
});

test("labels, facts and projection behave predictably", () => {
  assert.equal(foodLabel({ kind: "restaurant", name: "Shaw Kitchen" }), "Shaw Kitchen");
  assert.equal(foodLabel({ kind: "cafe", name: "" }), "Café");
  assert.equal(foodLabel({ kind: "unknown", name: "" }), "Food place");
  assert.equal(foodKind("cafe").color, "#92400e");
  assert.equal(foodKind("mystery").label, "Food place");
  const place = {
    id: "node/1", kind: "restaurant", name: "X", lat: 22.42, lon: 114.21,
    tags: { cuisine: "chinese;noodles", opening_hours: "Mo-Fr 07:30-20:00", takeaway: "yes",
      outdoor_seating: "yes", operator: "OP", brand: "B", wheelchair: "limited", level: "2", indoor: "room" },
  };
  assert.deepEqual(foodFacts(place), [
    ["Cuisine", "chinese, noodles"], ["Hours", "Mo-Fr 07:30-20:00"], ["Takeaway", "Yes"],
    ["Outdoor seating", "Yes"], ["Operator", "OP"], ["Brand", "B"], ["Wheelchair", "limited"],
    ["Level", "2"], ["Indoor", "room"],
  ]);
  assert.deepEqual(foodFacts({ ...place, tags: {} }), []);
  const center = [22.419225, 114.206575];
  const [x, z] = projectFood(place, center);
  assert.ok(x > 300 && x < 400, `x ${x}`);
  assert.ok(z < -60 && z > -130, `z ${z}`);
  assert.deepEqual(projectFood({ lat: center[0], lon: center[1] }, center), [0, 0]);
});
