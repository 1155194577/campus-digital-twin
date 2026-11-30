import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const snapshot = JSON.parse(readFileSync(new URL("../public/data/cuhk-bus.json", import.meta.url), "utf8"));
const { stops } = snapshot;
const campus = JSON.parse(readFileSync(new URL("../public/data/cuhk.json", import.meta.url), "utf8"));
const projectStop = (stop, [lat, lon]) => [(stop.lon - lon) * 111320 * Math.cos(lat * Math.PI / 180), (lat - stop.lat) * 111320];

test("snapshot is the CUHK bus network with attribution", () => {
  assert.equal(snapshot.id, "cuhk-bus");
  assert.equal(snapshot.campusId, "cuhk");
  assert.match(snapshot.fetchedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.match(snapshot.attribution, /OpenStreetMap/);
  assert.equal(stops.length, 119);
  assert.equal(stops.filter(stop => stop.kind === "station").length, 4);
});

test("University Station interchange and campus shuttle stops are captured", () => {
  const station = stops.find(stop => stop.id === "node/7231973811");
  assert.equal(station?.name, "University Station");
  assert.equal(station?.localName, "大學站");
  const chungChi = stops.filter(stop => stop.name === "Chung Chi College");
  assert.ok(chungChi.length >= 2);
  assert.ok(chungChi.some(stop => stop.routes?.includes("72")));
  const admin = stops.find(stop => stop.name === "University Administration Building");
  assert.ok(admin?.routes?.includes("H"));
});

test("every stop projects inside the CUHK map frame", () => {
  const halfWidth = campus.width / 2 + 5, halfDepth = campus.depth / 2 + 5;
  for (const stop of stops) {
    const [x, z] = projectStop(stop, campus.center);
    assert.ok(Math.abs(x) <= halfWidth, `${stop.id} x=${x.toFixed(1)}`);
    assert.ok(Math.abs(z) <= halfDepth, `${stop.id} z=${z.toFixed(1)}`);
  }
});

test("stops carry descriptive tags", () => {
  const shelters = stops.filter(stop => stop.tags.shelter === "yes");
  assert.ok(shelters.length >= 15);
  assert.ok(stops.some(stop => stop.tags.tactile_paving));
  assert.ok(stops.some(stop => stop.tags["ref:hkbus"]));
  assert.ok(stops.every(stop => Object.keys(stop.tags).length > 0));
});
