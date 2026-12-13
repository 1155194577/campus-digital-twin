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

test("Mapped levels beat estimated supplements, not surveyed heights", () => {
  const levels = base({ height: 17.5, levels: "5" });
  const dsm = { height: 12, heightEstimated: true, heightSource: "dsm", roofElevation: 30 };
  const survey = { height: 18, heightEstimated: false, heightSource: "landsd", roofElevation: 34 };
  assert.equal(mergeSupplementHeight(levels, dsm), levels);
  assert.equal(mergeSupplementHeight(levels, survey).heightSource, "landsd");
  assert.equal(mergeSupplementHeight(base({ levels: "0" }), dsm).heightSource, "dsm");
  assert.equal(mergeSupplementHeight(base({ ...dsm, levels: "5" }), { ...dsm, height: 16 }).height, 16);

  const tagged = mergeSupplementHeight(base(dsm), { height: 17.5, heightEstimated: false });
  assert.equal(tagged.height, 17.5);
  assert.ok(!("heightSource" in tagged));
  assert.ok(!("roofElevation" in tagged));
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
assert live["way/7"][:2] == (42.0, None), live
assert live["way/8"][:2] == (None, None), live
assert live["way/9"][:2] == (None, 12.0), live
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

test("Refresh persists only real height or level changes and keeps stronger sources", () => {
  const scripts = fileURLToPath(new URL("../scripts", import.meta.url));
  const probe = `
import json, sys, tempfile
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(scripts)})
import refresh_osm_heights as tool

def feature(id, height, estimated, levels=None, kind="building", **metadata):
    return dict(id=f"way/{id}", kind=kind, height=height, heightEstimated=estimated,
                levels=levels, name=f"Building {id} " + chr(0x5efa), points=[[1, 2]], **metadata)

with tempfile.TemporaryDirectory() as root:
    tool.DATA = Path(root)
    snapshot = tool.DATA / "csw.json"
    cache = tool.DATA / "csw.osm"
    features = [feature(1, 42, False, "1"), feature(2, 14, True, heightSource="default"),
                feature(3, 7, True, "02"), feature(4, 20, True, heightSource="dsm", roofElevation=30),
                feature(5, 40, False, heightSource="landsd"), feature(6, 14, True),
                feature(7, 14, True, kind="road"), feature(8, 42, False)]
    data = dict(features=features, fetchedAt="original", walkDetails={"1": {"crossing": True}})
    snapshot.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    cache.write_text("""<osm>
      <way id="1"><tag k="building" v="yes"/><tag k="building:levels" v="2"/></way>
      <way id="2"><tag k="building" v="yes"/><tag k="height" v="41.625"/></way>
      <way id="3"><tag k="building" v="yes"/><tag k="building:levels" v="2"/></way>
      <way id="4"><tag k="building" v="yes"/><tag k="height" v="88"/></way>
      <way id="5"><tag k="building" v="yes"/><tag k="height" v="88"/></way>
      <way id="6"><tag k="building" v="yes"/><tag k="height" v="NaN"/><tag k="building:levels" v="4"/></way>
      <way id="7"><tag k="building" v="yes"/><tag k="height" v="88"/></way>
      <way id="8"><tag k="building" v="yes"/><tag k="height" v="42.01"/></way>
    </osm>""")
    run = lambda: tool.refresh(snapshot, json.loads(snapshot.read_text(encoding="utf-8")),
                               tool.load_tagged_heights("csw", root))
    assert run() == dict(taggedGained=1, levelsGained=1, levelsUpdated=1, heightsUpdated=1, skippedMeasured=2)
    actual = json.loads(snapshot.read_text(encoding="utf-8"))
    features[0]["levels"] = "2"
    features[1].update(height=41.625, heightEstimated=False)
    del features[1]["heightSource"]
    features[5]["levels"] = "4"
    features[7]["height"] = 42.01
    assert actual.pop("fetchedAt") != data.pop("fetchedAt")
    assert actual == data, actual
    before = snapshot.read_bytes()
    assert run() == dict(taggedGained=0, levelsGained=0, levelsUpdated=0, heightsUpdated=0, skippedMeasured=2)
    assert snapshot.read_bytes() == before

    cache.write_text('<osm><way id="1"><tag k="building" v="yes"/><tag k="building:levels" v="3"/></way></osm>')
    assert run() == dict(taggedGained=0, levelsGained=0, levelsUpdated=1, heightsUpdated=0, skippedMeasured=0)
    assert json.loads(snapshot.read_text(encoding="utf-8"))["features"][0] == {**features[0], "levels": "3"}
`;
  const result = spawnSync("python3", ["-B", "-c", probe], {
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C", PYTHONUTF8: "0", PYTHONCOERCECLOCALE: "0" },
  });
  assert.equal(result.status, 0, result.stderr || result.error);
});

test("Refreshing only CUHK updates the shared building in the HKSTP snapshot", () => {
  const scripts = fileURLToPath(new URL("../scripts", import.meta.url));
  const probe = `
import json, sys, tempfile
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(scripts)})
import refresh_osm_heights as tool

with tempfile.TemporaryDirectory() as root:
    tool.DATA = Path(root)
    shared = dict(id="relation/2325105/135191899", kind="building", height=14, heightEstimated=True)
    hkstp_only = dict(shared, id="way/2")
    for campus, features in [("csw", []), ("cuhk", [shared]), ("hkstp", [shared, hkstp_only])]:
        (tool.DATA / f"{campus}.json").write_text(json.dumps(dict(features=features)), encoding="utf-8")
    (tool.DATA / "cuhk.osm").write_text("""<osm>
      <relation id="2325105"><tag k="building" v="yes"/><tag k="building:levels" v="6"/></relation>
      <way id="2"><tag k="building" v="yes"/><tag k="building:levels" v="3"/></way>
    </osm>""")
    csw = tool.DATA / "csw.json"
    before = csw.read_bytes()
    sys.argv = [tool.__file__, "--campus", "cuhk", "--cache", root]
    tool.main()
    assert csw.read_bytes() == before
    for campus, tail in [("cuhk", []), ("hkstp", [hkstp_only])]:
        features = json.loads((tool.DATA / f"{campus}.json").read_text(encoding="utf-8"))["features"]
        assert features == [dict(shared, height=21, levels="6"), *tail], features
`;
  const result = spawnSync("python3", ["-B", "-c", probe], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr || result.error);
});

test("Shared buildings use the newest OSM version, falling back to timestamps", () => {
  const scripts = fileURLToPath(new URL("../scripts", import.meta.url));
  const probe = `
import json, sys, tempfile
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(scripts)})
import refresh_osm_heights as tool

with tempfile.TemporaryDirectory() as root:
    tool.DATA = Path(root)
    features = [dict(id=f"way/{id}", kind="building", height=14, heightEstimated=True) for id in range(1, 5)]
    (tool.DATA / "csw.json").write_text('{"features":[]}', encoding="utf-8")
    for campus, versions, date, levels in [
            ("cuhk", [10, None, None, 5], "02", [6, 6, 6, None]),
            ("hkstp", [9, None, 4, 4], "01", [2, 2, 2, 2])]:
        elements = []
        for id, (version, level) in enumerate(zip(versions, levels), 1):
            revision = f' version="{version}"' if version is not None else ""
            timestamp = "03" if campus == "hkstp" and id == 1 else date
            tags = f'<tag k="building:levels" v="{level}"/>' if level is not None else ""
            elements.append(f'<way id="{id}"{revision} timestamp="2026-01-{timestamp}T00:00:00Z">'
                            f'<tag k="building" v="yes"/>{tags}</way>')
        (tool.DATA / f"{campus}.osm").write_text("<osm>" + "".join(elements) + "</osm>")
    for order in [("cuhk", "hkstp"), ("hkstp", "cuhk")]:
        for campus in order:
            (tool.DATA / f"{campus}.json").write_text(json.dumps(dict(features=features)), encoding="utf-8")
        sys.argv = [tool.__file__, "--campus", *order, "--cache", root]
        tool.main()
        for campus in order:
            actual = json.loads((tool.DATA / f"{campus}.json").read_text(encoding="utf-8"))["features"]
            assert actual == [*(dict(f, height=21, levels="6") for f in features[:3]), features[3]], actual
`;
  const result = spawnSync("python3", ["-B", "-c", probe], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr || result.error);
});

test("Refresh cache bypasses an existing extract and saves the new XML", () => {
  const scripts = fileURLToPath(new URL("../scripts", import.meta.url));
  const probe = `
import sys, tempfile
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0, ${JSON.stringify(scripts)})
import refresh_osm_heights as tool

with tempfile.TemporaryDirectory() as root:
    cache = Path(root) / "cuhk.osm"
    old = b'<osm><way id="1"><tag k="building" v="yes"/><tag k="building:levels" v="2"/></way></osm>'
    latest = old.replace(b'v="2"', b'v="6"')
    cache.write_bytes(old)
    with patch.object(tool, "urlopen") as urlopen:
        urlopen.return_value.__enter__.return_value.read.return_value = latest
        assert tool.load_tagged_heights("cuhk", root)["way/1"][:2] == (None, 2)
        urlopen.assert_not_called()
        assert tool.load_tagged_heights("cuhk", root, refresh_cache=True)["way/1"][:2] == (None, 6)
        urlopen.assert_called_once()
        assert cache.read_bytes() == latest
`;
  const result = spawnSync("python3", ["-B", "-c", probe], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr || result.error);
});

test("prepare_csw_buildings downloads without shelling out to curl", () => {
  const source = readFileSync(new URL("../scripts/prepare_csw_buildings.py", import.meta.url), "utf8");
  assert.ok(!source.includes("subprocess"), "iB1000 crop must not depend on curl");
  assert.ok(source.includes("urlopen"), "iB1000 crop should use urllib");
});
