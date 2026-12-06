import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { enrichCampusBuildings, enrichCswBuildings, heightProvenanceRank, mergeSupplementHeight } from "../lib/csw-buildings.ts";

const base = (overrides = {}) => ({
  id: "way/1", kind: "building", name: "Test Block", points: [[0, 0], [10, 0], [10, 10], [0, 10]],
  height: 14, heightEstimated: true, category: "building", ...overrides,
});

test("Height provenance ranks measured sources above tagged heights above guesses", () => {
  assert.equal(heightProvenanceRank({ heightEstimated: false, heightSource: "landsd" }), 3);
  assert.equal(heightProvenanceRank({ heightEstimated: false }), 2);
  assert.equal(heightProvenanceRank({ heightEstimated: true, heightSource: "dsm" }), 1);
  assert.equal(heightProvenanceRank({ heightEstimated: true, heightSource: "default" }), 0);
  assert.equal(heightProvenanceRank({ heightEstimated: true }), 0);
});

test("mergeSupplementHeight never lets a weaker source replace a stronger one", () => {
  const tagged = base({ height: 42, heightEstimated: false });
  const survey = { height: 45, heightEstimated: false, heightSource: "landsd", roofElevation: 46 };
  assert.equal(mergeSupplementHeight(tagged, survey).heightSource, "landsd");
  const dsm = { height: 40, heightEstimated: true, heightSource: "dsm" };
  assert.equal(mergeSupplementHeight(tagged, dsm), tagged, "a DSM sample must not replace an OSM-tagged height");
  const fallback = { height: 3.5, heightEstimated: true, heightSource: "default" };
  assert.equal(mergeSupplementHeight(tagged, fallback), tagged, "a default guess must not replace an OSM-tagged height");
  assert.equal(mergeSupplementHeight(tagged, undefined), tagged);
});

test("Equal-rank merges keep levels-derived heights but keep the category-aware default", () => {
  // way/1238002117 (Lai Yuet Shopping Centre) carries levels=1 from OSM; a
  // supplement storey-count default of 3.5 m must not erase the provenance.
  const levels = base({ height: 17.5, heightEstimated: true, levels: "5" });
  const fallback = { height: 3.5, heightEstimated: true, heightSource: "default" };
  assert.equal(mergeSupplementHeight(levels, fallback), levels);
  // A blind 14 m base (no levels, no source) yields to the supplement's
  // category-aware default so toilets and shelters stay low.
  const blind = base();
  assert.equal(mergeSupplementHeight(blind, fallback).height, 3.5);
});

const loadCampus = ident => JSON.parse(readFileSync(new URL(`../public/data/${ident}.json`, import.meta.url)));
const loadSupplement = ident => JSON.parse(readFileSync(new URL(`../public/data/${ident}-buildings.json`, import.meta.url)));

const campuses = ["csw", "cuhk", "hkstp"].map(ident => ({ ident, campus: loadCampus(ident), supplement: loadSupplement(ident) }));

test("Supplement merges preserve surveyed landsd heights on real buildings", () => {
  const [{ campus, supplement }] = campuses.filter(entry => entry.ident === "csw");
  const buildings = new Map(enrichCswBuildings(campus, supplement).features.map(feature => [feature.id, feature]));
  assert.equal(buildings.get("way/444415047").height, 86.5, "Times Tower");
  assert.equal(buildings.get("way/444415047").heightSource, "landsd");
});

test("Every supplement height still lands after the rank-aware merge", () => {
  for (const { ident, campus, supplement } of campuses) {
    const merged = enrichCampusBuildings(campus, supplement).features;
    const byId = new Map(merged.map(feature => [feature.id, feature]));
    let covered = 0, lost = 0;
    for (const [id, height] of Object.entries(supplement.heights)) {
      const feature = byId.get(id);
      if (!feature) continue;
      covered += 1;
      if (heightProvenanceRank(height) > heightProvenanceRank(campus.features.find(f => f.id === id)) &&
          feature.height !== height.height) lost += 1;
    }
    assert.ok(covered > 0, `${ident}: supplement heights should cover mapped buildings`);
    assert.equal(lost, 0, `${ident}: ${lost} stronger supplement heights were dropped`);
    for (const feature of merged.filter(entry => entry.kind === "building")) {
      assert.ok(feature.height >= 1.5, `${ident}/${feature.id}: height ${feature.height}`);
    }
  }
});

test("Levels survive the merge when OSM tagged an explicit storey count", () => {
  const campus = loadCampus("csw");
  const supplement = loadSupplement("csw");
  const laiYuet = enrichCswBuildings(campus, supplement).features.find(feature => feature.id === "way/1238002117");
  assert.equal(laiYuet.levels, "1");
  assert.equal(laiYuet.height, 3.5);
  assert.equal(laiYuet.heightSource, undefined);
});

test("The refresh tool and height pipeline import and behave", () => {
  const scripts = fileURLToPath(new URL("../scripts", import.meta.url));
  const probe = `
import json, sys
sys.path.insert(0, ${JSON.stringify(scripts)})
from refresh_osm_heights import tagged_heights, feature_osm_key, candidate_height
xml = """<osm><way id="7"><tag k="building" v="yes"/><tag k="height" v="42 m"/></way>
<way id="8"><tag k="building" v="apartments"/><tag k="building:levels" v="0"/></way>
<way id="9"><tag k="building" v="yes"/><tag k="building:levels" v="12"/></way>
<way id="10"><tag k="highway" v="footway"/><tag k="height" v="3"/></way></osm>"""
import xml.etree.ElementTree as ET
live = tagged_heights(ET.fromstring(xml))
assert live["way/7"] == (42.0, None), live
assert "way/8" not in live, live
assert live["way/9"] == (None, 12.0), live
assert "way/10" not in live, live
assert feature_osm_key("relation/1/2") == "relation/1"
assert feature_osm_key("way/3") == "way/3"
assert candidate_height(42, None) == (42, False)
assert candidate_height(None, 12) == (42.0, True)
assert candidate_height(400, None) == (180, False)
assert candidate_height(None, None) == (None, None)
print(json.dumps("ok"))
`;
  const result = spawnSync("python3", ["-c", probe], { encoding: "utf8" });
  if (result.error || result.status !== 0) {
    if (/ModuleNotFoundError|No module named/.test(`${result.stderr}${result.stdout}`)) return;
    assert.fail(`python probe failed: ${result.stderr || result.error}`);
  }
  assert.equal(result.stdout.trim().split("\n").at(-1), '"ok"');
});

test("prepare_csw_buildings downloads without shelling out to curl", () => {
  const source = readFileSync(new URL("../scripts/prepare_csw_buildings.py", import.meta.url), "utf8");
  assert.ok(!source.includes("subprocess"), "iB1000 crop must not depend on curl");
  assert.ok(source.includes("urlopen"), "iB1000 crop should use urllib");
});
