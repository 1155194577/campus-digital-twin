import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { cuhkBuildingRegion } from "../lib/cuhk-regions.ts";
import { naCollegeArea } from "../lib/na-college-map.ts";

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
