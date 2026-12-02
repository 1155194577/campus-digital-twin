import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { inflateSync } from "node:zlib";
import { Box3, BoxGeometry, Mesh, MeshStandardMaterial, Raycaster, Vector3 } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { cuhkBuildingRegion } from "../lib/cuhk-regions.ts";
import { fitGateOfWisdom, gateOfWisdomAsset, gateOfWisdomId, gateOfWisdomPlacement } from "../lib/gate-of-wisdom.ts";
import { naCollegeArea } from "../lib/na-college-map.ts";
import { pathOnPlatforms, pathSurfaceSegments } from "../lib/path-polygon.ts";
import { decodeCampusTerrain, terrainHeight, terrainSegment } from "../lib/campus-terrain.ts";

const campus = JSON.parse(readFileSync(new URL("../public/data/cuhk.json", import.meta.url), "utf8"));
const byId = new Map(campus.features.map(feature => [feature.id, feature]));

function glbFeatureIds(path) {
  const buffer = readFileSync(new URL(path, import.meta.url));
  const length = buffer.readUInt32LE(12);
  const meta = JSON.parse(buffer.toString("utf8", 20, 20 + length));
  return meta.nodes.filter(node => node.extras?.featureId).map(node => node.extras.featureId);
}

test("the water-tower landmarks are mapped campus buildings", () => {
  for (const [id, name, localName] of [["way/134408692", "NA Water Tower", "君子塔"],
    ["way/135193162", "UC Water Tower", "淑女塔"]]) {
    const feature = byId.get(id);
    assert.ok(feature, `${id} missing`);
    assert.equal(feature.kind, "building");
    assert.equal(feature.name, name);
    assert.equal(feature.localName, localName);
    assert.equal(feature.category, "water_tower");
    assert.ok(feature.points.length >= 4);
  }
});

test("the water towers sit in their college regions", () => {
  assert.equal(cuhkBuildingRegion(byId.get("way/134408692")), "new-asia");
  assert.equal(cuhkBuildingRegion(byId.get("way/135193162")), "united");
});

test("the packed LandsD meshes include both water towers", () => {
  const packed = new Set(glbFeatureIds("../public/data/landsd-buildings-cuhk-north.glb"));
  assert.ok(packed.has("way/134408692"), "君子塔 mesh not packed");
  assert.ok(packed.has("way/135193162"), "淑女塔 mesh not packed");
});

test("named artwork landmarks are mapped and labelled", () => {
  for (const [id, name, localName, category] of [["way/1072300298", "Gate of Wisdom", "仲門", "artwork"],
    ["node/1716392602", "Woman's Leg College Sign", "書院標記「女人腳」", "artwork"],
    ["landmark/charles-kao-statue", "Sir Charles Kao Statue", "高錕銅像", "artwork"]]) {
    const feature = byId.get(id);
    assert.ok(feature, `${id} missing`);
    assert.equal(feature.kind, "building");
    assert.equal(feature.name, name);
    assert.equal(feature.localName, localName);
    assert.equal(feature.category, category);
    assert.ok(feature.points.length >= 4);
    assert.ok(feature.height > 0 && feature.heightEstimated);
  }
});

test("Johnny's coloured Gate of Wisdom replaces the solid placeholder at its mapped footprint", async () => {
  const feature = byId.get(gateOfWisdomId);
  const placement = gateOfWisdomPlacement(feature);
  const data = readFileSync(new URL(`../public${gateOfWisdomAsset}`, import.meta.url));
  const { scene } = await new GLTFLoader().parseAsync(Uint8Array.from(data).buffer, "");
  const material = new MeshStandardMaterial();
  const mesh = new Mesh(new BoxGeometry(), material);
  mesh.userData.feature = feature;
  fitGateOfWisdom(scene, mesh, material, placement, 100);

  const bounds = new Box3().setFromObject(mesh, true);
  const size = bounds.getSize(new Vector3());
  assert.equal(mesh.userData.feature, feature);
  assert.equal(bounds.min.y, 100);
  assert.ok(Math.abs(bounds.getCenter(new Vector3()).z - -29.16) < .03);
  assert.ok(size.x > 2.3 && size.x < 2.7 && size.z > 5 && size.z < 5.2);
  assert.ok(size.y > 2.8 && size.y < 3.1);
  assert.ok(Math.abs(size.y - placement.height) < .001);
  assert.ok(material.vertexColors);
  const colors = mesh.geometry.getAttribute("color");
  assert.equal(colors.count, mesh.geometry.getAttribute("normal").count);
  assert.ok(new Set(colors.array).size > 10);
  let bronze = 0, patina = 0;
  for (let i = 0; i < colors.count; i++) {
    if (colors.getX(i) > .45 && colors.getX(i) > 2 * colors.getY(i)) bronze++;
    if (colors.getY(i) > .25 && colors.getY(i) > 1.5 * colors.getX(i)) patina++;
  }
  assert.ok(bronze > 100 && patina > 100, "both bronze and patina should be visible");
  assert.ok(mesh.geometry.index.count / 3 < 20000);

  const seeThrough = (x, y) => {
    const from = mesh.localToWorld(new Vector3(x, y, 1));
    const to = mesh.localToWorld(new Vector3(x, y, 0));
    return new Raycaster(from, to.sub(from).normalize()).intersectObject(mesh).length === 0;
  };
  assert.ok(seeThrough(0, .2), "the arch opening should be clear");
  assert.ok(!seeThrough(0, .49), "the beam should be pickable");
});

test("the artwork landmarks sit in their campus regions", () => {
  assert.equal(cuhkBuildingRegion(byId.get("way/1072300298")), "non-college");
  assert.equal(cuhkBuildingRegion(byId.get("node/1716392602")), "shaw");
  assert.equal(cuhkBuildingRegion(byId.get("landmark/charles-kao-statue")), "non-college");
});

test("the New Asia Concourse 圓形廣場 is mapped as a low plaza platform", () => {
  const plaza = byId.get("way/230182600");
  assert.ok(plaza, "plaza missing");
  assert.equal(plaza.kind, "building");
  assert.equal(plaza.name, "New Asia Concourse");
  assert.equal(plaza.localName, "圓形廣場");
  assert.equal(plaza.category, "plaza");
  assert.equal(plaza.height, 2);
  assert.ok(plaza.points.length >= 20, `only ${plaza.points.length} ring points`);
  assert.equal(cuhkBuildingRegion(plaza), "new-asia");
});

test("the plaza stays out of the NA tactile sheet building list", () => {
  const area = naCollegeArea(campus);
  assert.ok(area);
  assert.equal(area.buildings.length, 11, "named New Asia buildings only");
  assert.ok(!area.buildings.some(b => b.feature.id === "way/230182600"));
  assert.ok(!area.buildings.some(b => b.name.includes("廣場")), "plaza must not appear under any name");
});

test("the pedestrian snapshot's New Asia stair and footway use the plaza road projection", () => {
  const graph = JSON.parse(readFileSync(new URL("../public/data/cuhk-pedestrian-graph.json", import.meta.url), "utf8"));
  const plaza = byId.get("way/230182600");
  const roof = 1 + plaza.height;
  for (const id of ["way/230286886", "way/1021573536"]) {
    const edges = graph.edges.filter(edge => edge.sourceWay === id);
    assert.ok(edges.length > 0, id);
    const path = [graph.nodes[edges[0].fromNode].point, ...edges.map(edge => graph.nodes[edge.toNode].point)];
    assert.deepEqual(path, byId.get(id).points);
    const vertices = pathOnPlatforms(path, [{ points: plaza.points, height: roof + .1 }], () => .9, (a, b) => [a, b]);
    assert.ok(vertices.some(([, y]) => y > roof), id);
  }
});

const liftedSegments = (path, points) =>
  pathSurfaceSegments(path, [{ points, height: 3.1 }]).filter(({ height }) => height !== undefined).map(({ start, end }) => [start, end]);

test("both mapped ways have segments that can be drawn on top of the New Asia plaza", () => {
  const plaza = byId.get("way/230182600").points;
  for (const [id, category, start, end] of [
    ["way/230286886", "steps", [175.53, -223.02], [175.47, -216.97]],
    ["way/1021573536", "footway", [195.7, -204.75], [195.72, -203.37]],
  ]) {
    const road = byId.get(id);
    assert.equal(road.category, category);
    const segments = liftedSegments(road.points, plaza);
    assert.ok(segments.some(segment => JSON.stringify(segment) === JSON.stringify([start, end])), id);
  }
});

test("only the interior parts of a path crossing a concave plaza are lifted", () => {
  const plaza = [[0, 0], [3, 0], [3, 3], [2, 3], [2, 1], [1, 1], [1, 3], [0, 3], [0, 0]];
  assert.deepEqual(liftedSegments([[-1, 2], [4, 2]], plaza), [
    [[0, 2], [1, 2]], [[2, 2], [3, 2]],
  ]);
});

test("New Asia stairs connect to the platform at the same vertex in flat and terrain modes", () => {
  const plaza = byId.get("way/230182600");
  const stairs = byId.get("way/230286886");
  const bin = readFileSync(new URL("../public/data/cuhk-terrain.bin", import.meta.url));
  const terrain = decodeCampusTerrain(campus.width, campus.depth, bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength));
  const [start, crossing, end] = stairs.points;
  for (const grid of [undefined, terrain]) {
    const sample = (a, b) => grid ? terrainSegment(grid, a, b) : [a, b];
    const ground = ([x, z]) => (grid ? terrainHeight(grid, x, z) : 0) + .9;
    const roof = (grid ? Math.max(...plaza.points.slice(1).flatMap((point, i) =>
      sample(plaza.points[i], point).map(([x, z]) => terrainHeight(grid, x, z)))) : 1) + plaza.height + .1;
    const vertices = pathOnPlatforms(stairs.points, [{ points: plaza.points, height: roof }], ground, sample);
    assert.deepEqual(vertices[0], [start[0], ground(start), start[1]]);
    assert.deepEqual(vertices.filter(([x, , z]) => x === crossing[0] && z === crossing[1]), [[crossing[0], roof, crossing[1]]]);
    assert.deepEqual(vertices.slice(-2), [[crossing[0], roof, crossing[1]], [end[0], roof, end[1]]]);
    assert.ok(vertices.at(-3)[2] < crossing[1] && vertices.at(-3)[1] < roof);
  }
});

test("the bundled Chinese webfont covers the plaza's local name", () => {
  const font = readFileSync(new URL("../public/fonts/na-print-chinese.woff", import.meta.url));
  assert.equal(font.toString("ascii", 0, 4), "wOFF");
  const tables = Array.from({ length: font.readUInt16BE(12) }, (_, i) => 44 + i * 20);
  const cmapEntry = tables.find(entry => font.toString("ascii", entry, entry + 4) === "cmap");
  assert.notEqual(cmapEntry, undefined);
  const offset = font.readUInt32BE(cmapEntry + 4);
  const length = font.readUInt32BE(cmapEntry + 8);
  const table = font.subarray(offset, offset + length);
  const cmap = length < font.readUInt32BE(cmapEntry + 12) ? inflateSync(table) : table;
  const records = Array.from({ length: cmap.readUInt16BE(2) }, (_, i) => cmap.readUInt32BE(8 + i * 8));
  const unicode = records.find(record => cmap.readUInt16BE(record) === 4);
  assert.notEqual(unicode, undefined);
  const segments = cmap.readUInt16BE(unicode + 6) / 2;
  const ends = unicode + 14;
  const starts = ends + segments * 2 + 2;
  const deltas = starts + segments * 2;
  const ranges = deltas + segments * 2;
  for (const char of byId.get("way/230182600").localName) {
    const code = char.codePointAt(0);
    let glyph = 0;
    for (let i = 0; i < segments; i++) {
      const start = cmap.readUInt16BE(starts + i * 2);
      if (code < start || code > cmap.readUInt16BE(ends + i * 2)) continue;
      const range = ranges + i * 2;
      const shift = cmap.readUInt16BE(range);
      glyph = shift ? cmap.readUInt16BE(range + shift + (code - start) * 2) : code;
      if (glyph) glyph = (glyph + cmap.readInt16BE(deltas + i * 2)) & 0xffff;
      break;
    }
    assert.notEqual(glyph, 0, `missing webfont glyph for ${char}`);
  }
});
