import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { accessibilityKinds, buildingWheelchair, deviceBuilding, deviceFacts, deviceLabel, projectDevice } from "../lib/campus-accessibility.ts";

const { features, center, width, depth } = JSON.parse(readFileSync(new URL("../public/data/cuhk.json", import.meta.url), "utf8"));
const snapshot = JSON.parse(readFileSync(new URL("../public/data/cuhk-accessibility.json", import.meta.url), "utf8"));
const campus = { id: "cuhk", center, width, depth, features };

test("accessibility snapshot carries lifts, escalators, toilets, entrances and tactile points", () => {
  assert.equal(snapshot.id, "cuhk");
  assert.ok(snapshot.fetchedAt);
  const kinds = new Set(snapshot.devices.map(device => device.kind));
  for (const kind of ["lift", "escalator", "toilet", "entrance", "tactile"]) assert.ok(kinds.has(kind), `missing ${kind}`);
  const byKind = Object.groupBy(snapshot.devices, device => device.kind);
  assert.ok(byKind.lift.length >= 10);
  assert.ok(byKind.escalator.length >= 10);
  for (const device of snapshot.devices) {
    assert.ok(accessibilityKinds[device.kind], `unknown kind ${device.kind}`);
    assert.ok(typeof device.lat === "number" && typeof device.lon === "number");
    assert.equal(deviceLabel(device).length > 0, true);
  }
});

test("devices project inside the campus frame and land in mapped building footprints", () => {
  for (const device of snapshot.devices) {
    const [x, z] = projectDevice(device, campus.center);
    assert.ok(Math.abs(x) <= width / 2 + 5 && Math.abs(z) <= depth / 2 + 5, `${device.id} outside campus frame`);
  }
  const located = snapshot.devices.filter(device => deviceBuilding(device, campus));
  assert.ok(located.length >= 25, `only ${located.length} devices inside building footprints`);
  const lift = snapshot.devices.find(device => device.id === "node/13674323072");
  assert.ok(deviceBuilding(lift, campus)?.name);
});

test("building wheelchair tags join mapped buildings by OSM id", () => {
  assert.equal(buildingWheelchair(snapshot.buildings, "way/134410449/xxx"), "yes"); // University Library
  const joined = features.filter(feature => feature.kind === "building" && buildingWheelchair(snapshot.buildings, feature.id));
  assert.ok(joined.length >= 5, `only ${joined.length} buildings joined`);
  assert.equal(buildingWheelchair(snapshot.buildings, "way/999999999"), undefined);
});

test("escalator direction comes from conveying and incline together", () => {
  const escalator = tags => ({ id: "way/1", kind: "escalator", name: "", lat: 0, lon: 0, tags });
  assert.equal(deviceLabel(escalator({ incline: "up", conveying: "forward" })), "Escalator up");
  assert.equal(deviceLabel(escalator({ incline: "up", conveying: "backward" })), "Escalator down");
  assert.equal(deviceLabel(escalator({ incline: "down", conveying: "backward" })), "Escalator up");
  assert.equal(deviceLabel(escalator({ incline: "down", conveying: "yes" })), "Escalator");
  assert.deepEqual(deviceFacts(escalator({ incline: "down", conveying: "yes" })), []);
  assert.deepEqual(deviceFacts(escalator({ incline: "up", conveying: "forward" })), [["Direction", "up"]]);
});
