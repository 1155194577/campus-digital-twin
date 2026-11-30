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

test("building names are enriched from Lands Department open data", () => {
  const buildings = csw.features.filter(feature => feature.kind === "building");
  const named = buildings.filter(feature => feature.name);
  const supplemented = named.filter(feature => feature.nameSource === "landsd");
  assert.ok(supplemented.length >= 170, `${supplemented.length} supplemented names`);
  for (const feature of supplemented) {
    assert.ok(!/^Mapped building$/i.test(feature.name), feature.id);
    assert.ok(!/^(unnamed|unknown|none)$/i.test(feature.name), feature.id);
  }
  for (const feature of buildings) {
    assert.ok(!/^Mapped building$/i.test(feature.name ?? ""), feature.id);
  }
});

test("aerial, terrain, and LandsD 3D artifacts exist within the host budget", () => {
  const aerial = statSync(new URL("../public/data/csw-aerial.webp", import.meta.url));
  assert.ok(aerial.size > 500 * 1024 && aerial.size < 5 * 1024 * 1024, `${aerial.size} bytes`);
  const terrain = statSync(new URL("../public/data/csw-terrain.bin", import.meta.url));
  assert.ok(terrain.size > 100 * 1024, `${terrain.size} bytes`);
  let total = 0;
  for (const tile of ["a", "b", "c", "d"]) {
    const glb = statSync(new URL(`../public/data/landsd-buildings-csw-${tile}.glb`, import.meta.url));
    assert.ok(glb.size > 1024 * 1024 && glb.size < 25 * 1024 * 1024, `csw-${tile}: ${glb.size} bytes`);
    total += glb.size;
  }
  assert.ok(total < 40 * 1024 * 1024, `${total} bytes total`);
});

test("Cheung Sha Wan transit places cover the three Tsuen Wan line stations and 20 exits", async () => {
  const { cswStations, cswExits, transitPlacesFor, stationFor } = await import("../lib/campus-places.ts");
  assert.equal(cswStations.length, 3);
  assert.equal(cswExits.length, 20);
  assert.deepEqual(cswStations.map(station => station.name).sort(), ["Cheung Sha Wan Station", "Lai Chi Kok Station", "Mei Foo Station"]);
  for (const station of cswStations) {
    assert.equal(station.line, "Tsuen Wan line");
    assert.match(station.map ?? "", /^https:\/\/www\.mtr\.com\.hk\/archive\/en\/services\/maps\/\w+\.pdf$/);
  }
  const places = transitPlacesFor("csw");
  assert.equal(places.length, 23);
  for (const place of places) {
    assert.ok(Math.abs(place.lat - csw.center[0]) < 0.01, place.id);
    assert.ok(Math.abs(place.lon - csw.center[1]) < 0.02, place.id);
  }
  for (const station of cswStations) {
    const exits = cswExits.filter(exit => exit.name.startsWith(station.name));
    assert.ok(exits.length >= 6, station.name);
    for (const exit of exits) assert.equal(exit.source && typeof exit.source === "object", true, exit.id);
  }
  assert.equal(stationFor("csw") && stationFor("csw").id, "node/2544686378");
  assert.equal(transitPlacesFor("hkstp").length, 0);
  assert.equal(stationFor("hkstp"), undefined);
});

test("Cheung Sha Wan bus stops are bundled for the transit layer", () => {
  const bus = JSON.parse(readFileSync(new URL("../public/data/csw-bus.json", import.meta.url)));
  assert.equal(bus.campusId, "csw");
  assert.ok(bus.stops.length > 100, `${bus.stops.length} stops`);
  assert.ok(bus.stops.some(stop => /Mei Foo|Lai Chi Kok|Cheung Sha Wan/i.test(stop.name)));
});

test("snapshot fits the static-host asset budget", () => {
  const bytes = statSync(new URL("../public/data/csw.json", import.meta.url)).size;
  assert.ok(bytes < 25 * 1024 * 1024, `${bytes} bytes`);
});
