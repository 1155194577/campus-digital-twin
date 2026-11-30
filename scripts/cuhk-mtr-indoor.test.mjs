import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const snapshot = JSON.parse(readFileSync(new URL("../public/data/cuhk-mtr-indoor.json", import.meta.url), "utf8"));
const { features } = snapshot;
const byKind = kind => features.filter(feature => feature.properties.kind === kind);

test("snapshot is the University Station venue with attribution", () => {
  assert.equal(snapshot.id, "cuhk-mtr-indoor");
  assert.match(snapshot.fetchedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(snapshot.venue.name, "University Station");
  assert.equal(snapshot.venue.localName, "大學鐵路站");
  assert.match(snapshot.attribution, /Lands Department/);
  assert.ok(snapshot.sources.every(source => source.startsWith("https://")));
});

test("every indoor layer is present with expected feature counts", () => {
  const kinds = Object.groupBy(features, feature => feature.properties.kind);
  assert.deepEqual(Object.keys(kinds).sort(), ["floor", "gate", "place", "unit"]);
  assert.equal(byKind("floor").length, 4);
  assert.equal(byKind("unit").length, 64);
  assert.equal(byKind("gate").length, 83);
  assert.equal(byKind("place").length, 86);
  assert.equal(features.length, 237);
});

test("levels span concourse and platform with vertical offsets", () => {
  const levels = byKind("floor").map(feature => feature.properties.name);
  assert.ok(levels.includes("Platform Level"));
  assert.ok(levels.includes("Concourse Level"));
  assert.ok(byKind("floor").every(feature => typeof feature.properties.levelZ === "number"));
});

test("key vertical-transport and station amenities are captured", () => {
  const categories = new Set(features.map(feature => feature.properties.category));
  for (const category of ["elevator", "escalator", "stairs", "ramp", "faregate", "platform", "defibrillator", "restroom.wheelchair"]) {
    assert.ok(categories.has(category), `missing category ${category}`);
  }
  const shops = features.filter(feature => feature.properties.category === "restaurant");
  assert.ok(shops.some(feature => feature.properties.name));
  assert.ok(features.every(feature => feature.properties["ref:venue"] === snapshot.venue.id));
});
