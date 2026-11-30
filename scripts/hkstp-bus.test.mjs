import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const snapshot = JSON.parse(readFileSync(new URL("../public/data/hkstp-bus.json", import.meta.url), "utf8"));
const { stops } = snapshot;
const campus = JSON.parse(readFileSync(new URL("../public/data/hkstp.json", import.meta.url), "utf8"));
const projectStop = (stop, [lat, lon]) => [(stop.lon - lon) * 111320 * Math.cos(lat * Math.PI / 180), (lat - stop.lat) * 111320];

test("snapshot is the HKSTP bus network with attribution", () => {
  assert.equal(snapshot.id, "hkstp-bus");
  assert.equal(snapshot.campusId, "hkstp");
  assert.match(snapshot.fetchedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.match(snapshot.attribution, /OpenStreetMap/);
  assert.equal(stops.length, 54);
  assert.equal(stops.filter(stop => stop.kind === "station").length, 2);
});

test("Science Park interchanges and KMB stops are captured", () => {
  const pti = stops.find(stop => stop.id === "node/13121363609");
  assert.equal(pti?.name, "Hong Kong Science Park PTI");
  assert.equal(pti?.localName, "香港科學園公共交通交匯處");
  const phase3 = stops.find(stop => stop.id === "node/3305611187");
  assert.equal(phase3?.kind, "station");
  assert.ok(phase3?.tags["ref:hkbus"]);
  const foYinRoad = stops.filter(stop => stop.name === "Fo Yin Road");
  assert.ok(foYinRoad.length >= 5);
  assert.ok(foYinRoad.some(stop => stop.routes?.includes("272X")));
});

test("every stop projects inside the HKSTP map frame", () => {
  const halfWidth = campus.width / 2 + 5, halfDepth = campus.depth / 2 + 5;
  for (const stop of stops) {
    const [x, z] = projectStop(stop, campus.center);
    assert.ok(Math.abs(x) <= halfWidth, `${stop.id} x=${x.toFixed(1)}`);
    assert.ok(Math.abs(z) <= halfDepth, `${stop.id} z=${z.toFixed(1)}`);
  }
});

test("stops carry descriptive tags", () => {
  assert.ok(stops.some(stop => stop.tags.shelter === "yes"));
  assert.ok(stops.filter(stop => stop.tags.network === "KMB").length >= 10);
  assert.ok(stops.every(stop => Object.keys(stop.tags).length > 0));
});
