import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import test from "node:test";
import polygonClipping from "polygon-clipping";
import { ExtrudeGeometry } from "three";
import { buildingRoofElevation, buildingShape } from "../lib/campus-building-appearance.ts";
import { cswStations, cswExits, searchPlaces } from "../lib/campus-places.ts";
import { enrichCswBuildings } from "../lib/csw-buildings.ts";
import { featureLabel } from "../lib/feature-label.ts";
import { decodeCampusTerrain, terrainFootprintRange } from "../lib/campus-terrain.ts";
import { campusGeoJson } from "../lib/tactile-area.ts";

const csw = JSON.parse(readFileSync(new URL("../public/data/csw.json", import.meta.url)));

test("CSW iB1000 and LiDAR supplement gives every building a usable extrusion", () => {
  const supplement = JSON.parse(readFileSync(new URL("../public/data/csw-buildings.json", import.meta.url)));
  const buildings = enrichCswBuildings(csw, supplement).features.filter(feature => feature.kind === "building");
  assert.equal(new Set(buildings.map(feature => feature.id)).size, buildings.length);
  assert.ok(supplement.buildings.length > 600);
  assert.ok(Object.keys(supplement.heights).length > 900);
  for (const feature of buildings) {
    assert.ok(Number.isFinite(feature.height) && feature.height >= 1.5 && feature.height <= 200, feature.id);
    const solid = new ExtrudeGeometry(buildingShape(feature.points, feature.holes), { depth: feature.height, bevelEnabled: false });
    assert.ok(solid.groups.find(group => group.materialIndex === 0)?.count > 0, `${feature.id} has roof triangles`);
    solid.dispose();
  }
  for (const station of cswStations) {
    const places = [station, ...cswExits.filter(exit => exit.name.startsWith(station.name))];
    const nearStation = feature => places.some(place => Math.hypot((feature.lon - place.lon) * 103000, (feature.lat - place.lat) * 111320) <= 180);
    const added = supplement.buildings.filter(nearStation);
    assert.ok(added.length >= 15, station.name);
    assert.ok(added.some(feature => feature.category === "podium" && feature.heightSource === "landsd"), station.name);
  }
  for (const feature of supplement.buildings) {
    assert.match(feature.id, /^landsd\/\d+\/\d+\/\d+$/);
    assert.ok(feature.points.every(([x, z]) => Math.abs(x) <= csw.width / 2 + .01 && Math.abs(z) <= csw.depth / 2 + .01), feature.id);
  }
  const courtyard = supplement.buildings.find(feature => feature.holes?.length);
  assert.ok(courtyard, "at least one mapped courtyard");
  const exported = campusGeoJson(enrichCswBuildings(csw, supplement));
  assert.match(exported.attribution, /Lands Department iB1000/);
  assert.equal(exported.features.find(feature => feature.id === courtyard.id).geometry.coordinates.length, 1 + courtyard.holes.length);
});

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

test("CSW flat-map towers use the DSM-supported surveyed height of their stacked parts", () => {
  const supplement = JSON.parse(readFileSync(new URL("../public/data/csw-buildings.json", import.meta.url)));
  const buildings = new Map(enrichCswBuildings(csw, supplement).features.map(feature => [feature.id, feature]));
  for (const [id, height, roof] of [
    ["way/444415047", 86.5, 90.7], // Times Tower
    ["way/1575318901", 137, 141.1], // Saxon Tower
    ["way/1575947766", 128.2, 133.9], // CEO Tower
    ["way/384831569", 123.8, 129], // Billion Plaza II
  ]) {
    assert.equal(buildings.get(id).height, height, id);
    assert.equal(buildings.get(id).roofElevation, roof, id);
    assert.equal(buildings.get(id).heightSource, "landsd", id);
  }
  assert.equal(buildings.get("way/1082128897").height, 3, "the low KMB building keeps its surveyed height");
});

test("Cheung Sha Wan Plaza's retail podium excludes separately mapped towers from its height", () => {
  const supplement = JSON.parse(readFileSync(new URL("../public/data/csw-buildings.json", import.meta.url)));
  const buildings = new Map(enrichCswBuildings(csw, supplement).features.map(feature => [feature.id, feature]));
  const podium = buildings.get("way/354995749");
  assert.equal(podium.height, 15.4);
  assert.equal(podium.heightSource, "landsd");
  for (const id of ["way/386592634", "way/386592838"]) {
    assert.ok(buildings.get(id).height > 40, `${id} retains the separately mapped tower height`);
  }
});

test("CSW building footprints are at least 3 m tall unless tagged as low structures", () => {
  const supplement = JSON.parse(readFileSync(new URL("../public/data/csw-buildings.json", import.meta.url)));
  const buildings = enrichCswBuildings(csw, supplement).features.filter(feature => feature.kind === "building");
  const lowStructures = new Set(["roof", "shelter", "steps"]);
  for (const feature of buildings) {
    assert.ok(feature.height >= 3 || lowStructures.has(feature.category), `${feature.id}: ${feature.height} m`);
  }
  const byId = new Map(buildings.map(feature => [feature.id, feature]));
  const shoppingCentre = byId.get("way/1359637281");
  assert.equal(shoppingCentre.height, 7);
  assert.equal(shoppingCentre.heightSource, "default");
  for (const id of ["way/457375089", "way/457375090", "way/751625390"]) {
    assert.equal(byId.get(id).heightSource, "landsd", id);
  }
});

test("Lai Yuet Shopping Centre keeps its explicitly mapped single storey", () => {
  const supplement = JSON.parse(readFileSync(new URL("../public/data/csw-buildings.json", import.meta.url)));
  const building = enrichCswBuildings(csw, supplement).features.find(feature => feature.id === "way/1238002117");
  assert.equal(building.levels, "1");
  assert.equal(building.height, 3.5);
  assert.equal(building.heightSource, undefined);
});

test("The Sparkle and Manhattan Hill retain low podiums and separate tall towers", () => {
  const supplement = JSON.parse(readFileSync(new URL("../public/data/csw-buildings.json", import.meta.url)));
  const buildings = new Map(enrichCswBuildings(csw, supplement).features.map(feature => [feature.id, feature]));
  for (const [podium, height, towers] of [
    ["way/1199222247", 31.4, ["way/1199222249", "way/1199222250"]],
    ["way/235951658", 10.5, ["way/235951650", "way/235951651", "way/235951652", "way/235951653", "way/235951654"]],
  ]) {
    assert.equal(buildings.get(podium).height, height, podium);
    for (const id of towers) assert.ok(buildings.get(id).height >= 150, id);
  }
  const sparkle = buildings.get("way/1199222247");
  assert.equal(sparkle.heightSource, "landsd");
  assert.equal(sparkle.roofElevation, 35.3);
});

test("DSM-backed roofs around CSW stations do not exceed the highest LiDAR return in their footprints", () => {
  const { width, depth } = csw;
  const data = name => readFileSync(new URL(`../public/data/${name}`, import.meta.url));
  const supplement = JSON.parse(data("csw-buildings.json"));
  const terrainBytes = data("csw-terrain.bin");
  const terrain = decodeCampusTerrain(width, depth, terrainBytes.buffer.slice(terrainBytes.byteOffset, terrainBytes.byteOffset + terrainBytes.byteLength));
  const dsm = data("csw-point-cloud.bin");
  const cols = dsm.readUInt16LE(4), rows = dsm.readUInt16LE(6);
  const inRing = (x, z, points) => {
    let inside = false;
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
      const [ax, az] = points[j], [bx, bz] = points[i];
      if ((az > z) !== (bz > z) && x < ax + (bx - ax) * (z - az) / (bz - az)) inside = !inside;
    }
    return inside;
  };
  const checked = [];
  const exchange = "way/225060271";
  for (const feature of enrichCswBuildings(csw, supplement).features) {
    const { id, height, heightSource, roofElevation, points, holes = [] } = feature;
    const nearStation = [...cswStations, ...cswExits].some(place =>
      Math.hypot((feature.lon - place.lon) * 103000, (feature.lat - place.lat) * 111320) <= 180);
    if (heightSource !== "dsm" || (!nearStation && id !== exchange)) continue;
    const xs = points.map(([x]) => (x / width + .5) * cols);
    const zs = points.map(([, z]) => (z / depth + .5) * rows);
    let max = -Infinity;
    for (let row = Math.max(0, Math.floor(Math.min(...zs))); row < Math.min(rows, Math.ceil(Math.max(...zs))); row++) {
      for (let col = Math.max(0, Math.floor(Math.min(...xs))); col < Math.min(cols, Math.ceil(Math.max(...xs))); col++) {
        const x = ((col + .5) / cols - .5) * width, z = ((row + .5) / rows - .5) * depth;
        const elevation = dsm.readInt16LE(8 + (row * cols + col) * 4);
        if (elevation !== -32768 && inRing(x, z, points) && !holes.some(hole => inRing(x, z, hole))) max = Math.max(max, elevation / 10);
      }
    }
    const { low, high } = terrainFootprintRange(terrain, points, holes);
    const roof = buildingRoofElevation(height, low, high, roofElevation, heightSource);
    assert.ok(Number.isFinite(max) && roof <= max + .1, `${id}: roof at ${roof} m exceeds DSM maximum of ${max} m`);
    checked.push(id);
  }
  assert.ok(checked.includes(exchange) && checked.length > 1, "check Lai Chi Kok Exchange and station-area roofs");
});

test("every polygon in the CSW map export is closed and topology-preserving", () => {
  const supplement = JSON.parse(readFileSync(new URL("../public/data/csw-buildings.json", import.meta.url)));
  const exported = campusGeoJson(enrichCswBuildings(csw, supplement));
  const [lat, lon] = csw.center;
  const area = ring => Math.abs(ring.slice(1).reduce((sum, [x, y], i) => {
    const [px, py] = ring[i];
    return sum + px * y - py * x;
  }, 0)) / 2;
  for (const { id, geometry } of exported.features) {
    if (geometry.type !== "Polygon") continue;
    const polygon = geometry.coordinates.map(ring => ring.map(([x, y]) => [(x - lon) * 111320, (y - lat) * 111320]));
    const areas = polygon.map(ring => {
      assert.ok(ring.length >= 4, id);
      assert.deepEqual(ring[0], ring.at(-1), id);
      const ringArea = area(ring);
      assert.ok(ringArea > 0, id);
      return ringArea;
    });
    const canonical = polygonClipping.union([polygon]);
    assert.equal(canonical.length, 1, id);
    assert.equal(canonical[0].length, polygon.length, id);
    const sorted = values => values.sort((a, b) => a - b);
    sorted(canonical[0].map(area)).forEach((value, i) => {
      assert.ok(Math.abs(value - sorted(areas)[i]) < 1e-6, id);
    });
  }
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

test("all CSW buildings have clean, searchable display labels", () => {
  const supplement = JSON.parse(readFileSync(new URL("../public/data/csw-buildings.json", import.meta.url)));
  const buildings = enrichCswBuildings(csw, supplement).features.filter(feature => feature.kind === "building");
  assert.equal(Object.keys(supplement.names).length, buildings.length);
  for (const feature of buildings) {
    assert.equal(featureLabel(feature), feature.name, feature.id);
    assert.ok(feature.name, feature.id);
    assert.notEqual(feature.localName, feature.name, feature.id);
    for (const name of [feature.name, feature.localName ?? ""].filter(Boolean)) {
      assert.equal(name, name.normalize("NFKC").trim().replace(/\s+/gu, " "), feature.id);
      assert.doesNotMatch(name, /^(?:mapped building|building|unnamed|unknown|none|null|n\/?a|yes|no|tower|podium|block|structure|(?:way|node|relation|landsd)[ /:#-]*[\d/]+|\d+)$/i, feature.id);
      assert.doesNotMatch(name, /[\ufffdÃÂ]|â[€€™]|\p{Cf}|\(\s|\s\)|^\p{Script=Han}+[ /|·:–—-]+[A-Za-z]/u, feature.id);
      assert.doesNotMatch(name, /^(.+?) \1$/iu, feature.id);
    }
  }
  const byId = new Map(buildings.map(feature => [feature.id, feature]));
  assert.equal(byId.get("way/1251076595").name, "Drainage Services Tower");
  assert.equal(byId.get("way/1251076595").localName, "渠務大樓");
  assert.equal(byId.get("way/1104774299").name, "W668");
});

test("search finds each Nam Wah school wing by its distinct mapped name", () => {
  const supplement = JSON.parse(readFileSync(new URL("../public/data/csw-buildings.json", import.meta.url)));
  const buildings = enrichCswBuildings(csw, supplement).features.filter(feature => feature.kind === "building");
  for (const [alias, id] of [["新翼", "way/386755865"], ["舊翼", "way/386755866"]]) {
    const results = searchPlaces(buildings, "csw", alias).filter(feature => feature.name === "Nam Wah Catholic Secondary School");
    assert.deepEqual(results.map(feature => feature.id), [id]);
    assert.ok(results[0].nameAliases.includes(alias));
  }
});

test("CSW exact display names rank ahead of exact aliases", () => {
  const supplement = JSON.parse(readFileSync(new URL("../public/data/csw-buildings.json", import.meta.url)));
  const places = enrichCswBuildings(csw, supplement).features.filter(feature => feature.kind === "building")
    .sort((a, b) => a.name.localeCompare(b.name));
  const matches = searchPlaces(places, "csw", "The Globe");
  assert.deepEqual(matches.slice(0, 2).map(place => place.name), ["The Globe", "Dragon Centre"]);
});

test("CSW search matches queries combining a school name and a wing alias", () => {
  const supplement = JSON.parse(readFileSync(new URL("../public/data/csw-buildings.json", import.meta.url)));
  const places = enrichCswBuildings(csw, supplement).features.filter(feature => feature.kind === "building");
  for (const [query, id] of [["天主教南華中學 新翼", "way/386755865"], ["舊翼 Nam Wah Catholic Secondary School", "way/386755866"]]) {
    assert.deepEqual(searchPlaces(places, "csw", query).map(place => place.id), [id]);
  }
});

test("CSW search matches block letters and numeric identifiers as whole tokens", () => {
  const supplement = JSON.parse(readFileSync(new URL("../public/data/csw-buildings.json", import.meta.url)));
  const places = enrichCswBuildings(csw, supplement).features.filter(feature => feature.kind === "building")
    .sort((a, b) => a.name.localeCompare(b.name));
  const blocks = searchPlaces(places, "csw", "Industrial Centre Block B");
  assert.deepEqual(blocks.map(place => place.name), [
    "Hong Kong Industrial Centre Block B", "Hong Kong Industrial Centre Block B",
  ]);

  const [prototype] = blocks;
  const floors = [
    { ...prototype, id: "10", name: "Example Building Floor 10", nameAliases: ["Floor 10"] },
    { ...prototype, id: "1", name: "Example Building Floor 1", nameAliases: ["Floor 1"] },
  ];
  assert.deepEqual(searchPlaces(floors, "csw", "Example Building Floor 1").map(place => place.id), ["1"]);
});

test("CSW search finds identifiers adjacent to Chinese characters", () => {
  const supplement = JSON.parse(readFileSync(new URL("../public/data/csw-buildings.json", import.meta.url)));
  const places = enrichCswBuildings(csw, supplement).features.filter(feature => feature.kind === "building");
  const substation = "way/1021194335";
  for (const query of ["800", "道800號", "道 800 號"]) {
    assert.ok(searchPlaces(places, "csw", query).some(place => place.id === substation && place.name === "荔枝角道800號變電站"));
  }
  assert.ok(!searchPlaces(places, "csw", "80").some(place => place.id === substation));
  assert.ok(searchPlaces(places, "csw", "工業中心 B 座").some(place => place.id === "way/354995753"));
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
