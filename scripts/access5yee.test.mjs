import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { accessibilityKinds, deviceFacts, deviceLabel, projectDevice } from "../lib/campus-accessibility.ts";

const snapshot = JSON.parse(readFileSync(new URL("../public/data/cuhk-accessibility.json", import.meta.url), "utf8"));
const campus = JSON.parse(readFileSync(new URL("../public/data/cuhk.json", import.meta.url), "utf8"));
const community = snapshot.devices.filter(device => device.source === "access5yee");

test("snapshot carries the Access5yee community provenance", () => {
  assert.match(snapshot.communitySource, /Access5yee/);
  assert.match(snapshot.communitySource, /fypwys\.web\.app/);
  assert.match(snapshot.communityCheckedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
});

test("five CUHK-area community ramps are merged with audit fields", () => {
  assert.equal(community.length, 5);
  for (const device of community) {
    assert.equal(device.kind, "ramp");
    assert.equal(device.status, "working");
    assert.ok(device.note, `${device.id} missing note`);
    assert.match(device.reportedAt, /^\d{4}-\d{2}-\d{2}T/);
    assert.ok(accessibilityKinds[device.kind]);
    assert.match(device.id, /^access5yee\//);
    assert.ok(device.lat > 21 && device.lat < 23 && device.lon > 113 && device.lon < 115, `${device.id} not Hong Kong`);
  }
  const names = community.map(device => device.name);
  assert.ok(names.some(name => name.includes("圖書館")), "library ramp missing");
  assert.ok(names.some(name => name.includes("大學站")), "University Station ramp missing");
});

test("community devices sit inside the campus frame and are not duplicated", () => {
  const halfWidth = campus.width / 2 + 5, halfDepth = campus.depth / 2 + 5;
  for (const device of community) {
    const [x, z] = projectDevice(device, campus.center);
    assert.ok(Math.abs(x) <= halfWidth && Math.abs(z) <= halfDepth, `${device.id} outside campus frame`);
  }
  const keys = community.map(device => `${device.name}|${device.kind}|${device.status}`);
  assert.equal(new Set(keys).size, keys.length);
});

test("OSM devices are untouched by the community merge", () => {
  const osm = snapshot.devices.filter(device => device.source !== "access5yee");
  assert.ok(osm.length >= 56);
  assert.ok(osm.every(device => device.id.startsWith("node/") || device.id.startsWith("way/")));
  assert.ok(osm.every(device => !device.status && !device.note && !device.reportedAt));
});

test("ramp devices render with the shared kind system", () => {
  assert.equal(accessibilityKinds.ramp.label, "Ramp");
  const ramp = { id: "access5yee/x", kind: "ramp", name: "", lat: 0, lon: 0, tags: {}, status: "broken", note: "n", reportedAt: "2025-11-28T05:56:48.738Z", source: "access5yee" };
  assert.equal(deviceLabel(ramp), "Ramp");
  assert.deepEqual(deviceFacts({ ...ramp, status: undefined, note: undefined, reportedAt: undefined, source: undefined }), []);
  const facts = deviceFacts(ramp);
  assert.deepEqual(facts[0], ["Status", "Reported broken"]);
  assert.ok(facts.some(([label, value]) => label === "Details" && value === "n"));
  assert.ok(facts.some(([label, value]) => label === "Reported" && value === "2025-11-28"));
  assert.ok(facts.some(([label, value]) => label === "Source" && value.includes("Access5yee")));
  const working = deviceFacts({ ...ramp, status: "working" });
  assert.deepEqual(working[0], ["Status", "Reported working"]);
});
