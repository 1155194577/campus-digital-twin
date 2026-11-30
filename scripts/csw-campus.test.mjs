import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import test from "node:test";

const csw = JSON.parse(readFileSync(new URL("../public/data/csw.json", import.meta.url)));

test("Cheung Sha Wan snapshot follows the shared campus schema", () => {
  assert.equal(csw.id, "csw");
  assert.equal(csw.name, "Cheung Sha Wan");
  assert.ok(csw.subtitle.length > 0);
  assert.ok(Array.isArray(csw.center) && csw.center.length === 2);
  assert.ok(csw.width > 0 && csw.depth > 0);
  assert.ok(csw.fetchedAt);
  assert.ok(Array.isArray(csw.coastline));
  assert.ok(Array.isArray(csw.features) && csw.features.length > 1000);
  assert.ok(csw.walkDetails && typeof csw.walkDetails === "object");
});

test("snapshot carries the same feature kinds as the other campuses", () => {
  const kinds = new Set(csw.features.map(feature => feature.kind));
  for (const kind of ["building", "road", "park", "water"]) assert.ok(kinds.has(kind), kind);
  for (const feature of csw.features) {
    assert.ok(Array.isArray(feature.points) && feature.points.length >= 2, feature.id);
    for (const [x, z] of feature.points) {
      assert.ok(Math.abs(x) <= csw.width, `${feature.id} x=${x}`);
      assert.ok(Math.abs(z) <= csw.depth, `${feature.id} z=${z}`);
    }
  }
});

test("snapshot covers real Cheung Sha Wan landmarks from OSM", () => {
  const named = csw.features.filter(feature => feature.kind === "building" && feature.name);
  assert.ok(named.length > 300);
  const names = new Set(named.map(feature => feature.name));
  for (const landmark of ["Cheung Sha Wan Plaza", "Cheung Sha Wan Estate Ancillary Facilities Block", "Un Chau Shopping Centre", "Fortune Shopping Centre"]) {
    assert.ok(names.has(landmark), landmark);
  }
  assert.ok(named.some(feature => /Cheung Sha Wan|Lai Chi Kok|Un Chau|Sham Shui Po/i.test(feature.name)));
  assert.ok(named.some(feature => /Estate|House|Court/i.test(feature.name)), "public housing blocks present");
  const stations = csw.features.filter(feature => /Cheung Sha Wan|Lai Chi Kok/i.test(feature.name) && feature.kind === "building");
  assert.ok(stations.length >= 2);
});

test("underground MTR station footprints are not drawn as buildings", () => {
  const ids = new Set(csw.features.map(feature => feature.id));
  for (const id of ["way/354979579", "way/355013183", "way/387293149", "way/1052430675", "way/1420098826"]) {
    assert.ok(!ids.has(id), id);
  }
});

test("snapshot fits the static-host asset budget", () => {
  const bytes = statSync(new URL("../public/data/csw.json", import.meta.url)).size;
  assert.ok(bytes < 25 * 1024 * 1024, `${bytes} bytes`);
});
