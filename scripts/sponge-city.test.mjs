import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { decodeCampusTerrain } from "../lib/campus-terrain.ts";
import {
  HARVEST_EFFICIENCY,
  HKO_NORMAL_ANNUAL_RAINFALL_MM,
  annualHarvestLitres,
  cellToWorld,
  collegeRoofs,
  flowField,
  polygonArea,
  roofAreaOf,
  roofHarvestRanking,
  runoffNetwork,
  spongeBreakdown,
} from "../lib/sponge-city.ts";

const root = new URL("..", import.meta.url);
const campus = JSON.parse(readFileSync(new URL("public/data/cuhk.json", root), "utf8"));
const terrainFile = readFileSync(new URL("public/data/cuhk-terrain.bin", root));
const terrainBuffer = terrainFile.buffer.slice(terrainFile.byteOffset, terrainFile.byteOffset + terrainFile.byteLength);
const grid = decodeCampusTerrain(campus.width, campus.depth, terrainBuffer);
const page = readFileSync(new URL("app/sponge/page.tsx", root), "utf8");
const layout = readFileSync(new URL("app/sponge/layout.tsx", root), "utf8");
const landing = readFileSync(new URL("components/landing.tsx", root), "utf8");
const en = JSON.parse(readFileSync(new URL("app/i18n/en.json", root), "utf8"));
const zh = JSON.parse(readFileSync(new URL("app/i18n/zh.json", root), "utf8"));

test("rainfall constants come from the HKO 1991-2020 normal", () => {
  assert.equal(HKO_NORMAL_ANNUAL_RAINFALL_MM, 2431.2);
  assert.ok(HARVEST_EFFICIENCY > 0.5 && HARVEST_EFFICIENCY < 1);
  // 1,000 m² of roof: 1000 m² × 2.4312 m × 0.85 = 2,066.52 m³ = 2,066,520 L
  assert.equal(annualHarvestLitres(1000), 2066520);
  assert.equal(annualHarvestLitres(0), 0);
  assert.equal(annualHarvestLitres(100, 0), 0);
});

test("polygon areas use the shoelace formula and holes", () => {
  const square = [[0, 0], [10, 0], [10, 10], [0, 10]];
  assert.equal(polygonArea(square), 100);
  assert.equal(polygonArea(square, [[[2, 2], [4, 2], [4, 4], [2, 4]]]), 96);
  assert.equal(polygonArea(square, [
    [[2, 2], [4, 2], [4, 4], [2, 4]],
    [[6, 6], [8, 6], [8, 8], [6, 8]],
  ]), 92);
});

test("roof area prefers the audited field and falls back to geometry", () => {
  const named = campus.features.find(feature => feature.kind === "building" && feature.name === "Lady Shaw Building");
  assert.ok(named, "Lady Shaw Building present");
  assert.equal(roofAreaOf(named), named.area);
  const bare = { kind: "building", points: [[0, 0], [10, 0], [10, 10], [0, 10]], area: 99999 };
  assert.ok(roofAreaOf(bare) >= 100);
});

test("roof harvest ranking returns the biggest roofs first", () => {
  const ranking = roofHarvestRanking(campus.features, 10);
  assert.equal(ranking.length, 10);
  for (let i = 1; i < ranking.length; i++) {
    assert.ok(ranking[i - 1].annualLitres >= ranking[i].annualLitres);
  }
  for (const entry of ranking) {
    assert.equal(entry.annualLitres, annualHarvestLitres(entry.roofArea));
    assert.equal(entry.dailyLitres, entry.annualLitres / 365);
    assert.ok(entry.roofArea >= 200);
  }
});

test("sponge breakdown clips mapped features to the campus frame", () => {
  const breakdown = spongeBreakdown(campus.features, { width: campus.width, depth: campus.depth });
  const frameArea = campus.width * campus.depth;
  assert.ok(breakdown.total <= frameArea, `mapped ${breakdown.total} exceeds frame ${frameArea}`);
  assert.ok(breakdown.roofed > 300000, `roofs ${breakdown.roofed}`);
  assert.ok(breakdown.permeable > 100000, `permeable ${breakdown.permeable}`);
  assert.ok(breakdown.paved > 0 && breakdown.paved < frameArea, `paved ${breakdown.paved}`);
  assert.ok(breakdown.permeableShare > 0.05 && breakdown.permeableShare < 1, `${breakdown.permeableShare}`);
});

test("D8 flow field routes every interior cell downhill or to a sink", () => {
  const field = flowField(grid);
  const { columns, rows, heights } = grid;
  let sinks = 0;
  for (let row = 1; row < rows - 1; row++) {
    for (let col = 1; col < columns - 1; col++) {
      const index = row * columns + col;
      const target = field.receiver[index];
      if (target < 0) { sinks += 1; continue; }
      assert.ok(heights[target] < heights[index], `receiver at ${col},${row} is not lower`);
    }
  }
  assert.ok(sinks > 0, "terrain must have sinks or edges");
  const total = field.accumulation.reduce((sum, value) => sum + value, 0);
  assert.ok(Number.isFinite(total));
});

test("paved area clips strips along road centerlines instead of enclosing their bends", () => {
  const road = { kind: "road", category: "cycleway", area: 99999, points: [[-10, 0], [0, 0], [0, 4]] };
  const frame = { width: 10, depth: 10 };
  assert.equal(spongeBreakdown([road], frame).paved, 18);
  assert.equal(spongeBreakdown([{ ...road, points: [[-10, 0], [10, 0]] }], frame).paved, 20);
});

test("only expressly tagged, closed OSM road areas become paved polygons", () => {
  const roads = JSON.parse(execFileSync("python3", ["-B", "-c", `
import contextlib
import io
import json
from unittest.mock import patch
from xml.etree import ElementTree as ET
from scripts.prepare_campuses import CAMPUSES, convert

root = ET.fromstring("<osm/>")
for i, (lon, lat) in enumerate([(114.20, 22.42), (114.21, 22.42), (114.21, 22.421)], 1):
    ET.SubElement(root, "node", id=str(i), lon=str(lon), lat=str(lat))
for i, (nodes, area) in enumerate([("1231", "yes"), ("1231", None), ("1231", "no"), ("123", "yes")], 1):
    way = ET.SubElement(root, "way", id=str(i))
    for ref in nodes:
        ET.SubElement(way, "nd", ref=ref)
    ET.SubElement(way, "tag", k="highway", v="pedestrian")
    if area is not None:
        ET.SubElement(way, "tag", k="area", v=area)
with patch("scripts.prepare_campuses.ET.parse", return_value=ET.ElementTree(root)), contextlib.redirect_stdout(io.StringIO()):
    campus = convert("fixture.osm", CAMPUSES[1])
print(json.dumps(campus["features"]))
`], { cwd: root, encoding: "utf8" }));
  assert.equal(roads.length, 4);
  assert.deepEqual(roads.map(road => road.roadArea), [true, undefined, undefined, undefined]);

  const boundary = [[-25, -10], [25, -10], [25, 10], [-25, 10], [-25, -10]];
  const frame = { width: 40, depth: 30 };
  assert.equal(spongeBreakdown([{ ...roads[0], points: boundary }], frame).paved, 800);
  assert.equal(spongeBreakdown([{ ...roads[1], points: boundary }], frame).paved, 160);
});

test("the CUHK snapshot counts Grand Plaza's paved interior", () => {
  const plaza = campus.features.find(feature => feature.id === "way/733045761");
  assert.equal(plaza.roadArea, true);
  const { paved } = spongeBreakdown([plaza], campus);
  assert.ok(Math.abs(paved - 897.46) < 0.01, `Grand Plaza: ${paved} m²`);
});

test("harvest ranking, college totals and campus mix count shared roofs only once", () => {
  const building = (name, x, z, size) => ({
    kind: "building", name, lat: 0, lon: 0,
    points: [[x, z], [x + size, z], [x + size, z + size], [x, z + size]],
  });
  const features = [
    building("Main", 0, 0, 30),
    building("Nested", 1, 1, 20),
    building("Annex", 10, 10, 25),
  ];
  const frame = { width: 68, depth: 68 };
  const roofed = 900 + (24 * 24 - 20 * 20);
  assert.equal(spongeBreakdown(features, frame).roofed, roofed);
  const college = collegeRoofs(features, frame)[0];
  assert.equal(college.buildings, 2);
  assert.equal(college.roofArea, roofed);
  assert.deepEqual(roofHarvestRanking(features, 15, frame).map(({ feature, roofArea }) => [feature.name, roofArea]), [["Main", 900]]);
  assert.deepEqual(roofHarvestRanking(features).map(({ feature, roofArea }) => [feature.name, roofArea]), [["Main", 900], ["Annex", 225]]);
});

test("overlapping CUHK outlines no longer duplicate named roofs or inflate totals", () => {
  const { features } = campus;
  const total = spongeBreakdown(features, campus).roofed;
  assert.ok(Math.abs(total - 347700) < 100, `expected roughly 34.77 ha of unique roof area, got ${total / 10000} ha`);
  assert.ok(Math.abs(collegeRoofs(features, campus).reduce((sum, college) => sum + college.roofArea, 0) - total) < 0.01);
  const top = roofHarvestRanking(features, 15, campus);
  assert.equal(top.filter(({ feature }) => feature.name === "Lakeside 2").length, 1);
});

test("runoff network extracts channels and interior ponding candidates", () => {
  const network = runoffNetwork(grid);
  assert.ok(network.channels.length >= 20, `only ${network.channels.length} channels`);
  assert.ok(network.ponds.length >= 1, "no ponding candidates");
  assert.ok(Math.abs(network.cellAreaM2 - 25) < 0.05, `cell area ${network.cellAreaM2}`);
  for (let i = 1; i < network.channels.length; i++) {
    assert.ok(network.channels[i - 1].accumulation >= network.channels[i].accumulation, "channels sorted by outlet accumulation");
  }
  for (const channel of network.channels) {
    assert.ok(channel.points.length >= 3, `short channel with ${channel.points.length} points`);
    assert.ok(channel.accumulation >= network.thresholdCells);
  }
  for (const pond of network.ponds) {
    assert.ok(pond.height > 0.5, "harbour cells excluded");
    assert.ok(Math.abs(pond.point[0]) < campus.width / 2 && Math.abs(pond.point[1]) < campus.depth / 2, "interior cells only");
  }
  const [x, z] = cellToWorld(grid, 0);
  assert.equal(x, -campus.width / 2);
  assert.equal(z, -campus.depth / 2);
});

test("college roof aggregation assigns buildings to the nine colleges", () => {
  const colleges = collegeRoofs(campus.features);
  const names = colleges.map(college => college.name);
  for (const college of ["Chung Chi College", "New Asia College", "United College", "Shaw College"]) {
    assert.ok(names.includes(college), `${college} missing`);
  }
  const chungChi = colleges.find(college => college.name === "Chung Chi College");
  assert.ok(chungChi.buildings >= 30, `only ${chungChi.buildings} buildings`);
  assert.equal(chungChi.annualLitres, annualHarvestLitres(chungChi.roofArea));
});

test("runoff tributaries meet at the junction without inheriting its flow", () => {
  const heights = new Float32Array(49).fill(9);
  for (const [col, row, height] of [[1, 1, 6], [2, 2, 4], [3, 3, 2], [4, 2, 4], [5, 1, 6], [3, 4, 1], [3, 5, 0]]) {
    heights[row * 7 + col] = height;
  }
  const fork = { columns: 7, rows: 7, width: 30, depth: 30, heights };
  const { channels } = runoffNetwork(fork, { thresholdCells: 2 });
  assert.equal(channels.length, 2);
  assert.deepEqual(channels[1].points.at(-1), channels[0].points[2]);
  const { accumulation } = flowField(fork);
  assert.deepEqual(channels[1].points.at(-2), cellToWorld(fork, 18));
  assert.equal(channels[1].accumulation, accumulation[18]);
  assert.ok(channels[1].accumulation < accumulation[24]);
});

test("the sponge page and landing link are wired", () => {
  assert.match(page, /runoffNetwork/);
  assert.match(page, /roofHarvestRanking/);
  assert.match(page, /spongeBreakdown/);
  assert.match(page, /decodeCampusTerrain/);
  assert.match(page, /海綿城市/);
  assert.match(page, /HKO_NORMAL_ANNUAL_RAINFALL_MM/);
  assert.match(page, /aria-pressed=\{layers\.runoff\}/);
  assert.match(page, /drawImage\(hillshade, 0, 0, canvas\.width, canvas\.height\)/);
  assert.match(page, /<td>\{fmt\(dailyLitres\)\}<\/td>/);
  assert.match(layout, /icon: "\/showcase\/potato\.svg"/);
  assert.match(landing, /href="\/sponge"/);
  assert.match(landing, /hero\.sponge/);
  assert.ok(en.hero.sponge && en.hero.sponge.length > 0);
  assert.ok(zh.hero.sponge && zh.hero.sponge.length > 0);
});
