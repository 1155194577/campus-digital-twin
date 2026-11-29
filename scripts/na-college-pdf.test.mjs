import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { toBraille } from "../lib/braille.ts";
import { inNaArea, localFromLatLon, naCollegeArea } from "../lib/na-college-map.ts";

const campus = JSON.parse(readFileSync(new URL("../public/data/cuhk.json", import.meta.url), "utf8"));

test("braille transcription covers letters, capitals, digits and punctuation", () => {
  assert.equal(toBraille("New Asia College"), "⠠⠝⠑⠺ ⠠⠁⠎⠊⠁ ⠠⠉⠕⠇⠇⠑⠛⠑");
  assert.equal(toBraille("Exit 2"), "⠠⠑⠭⠊⠞ ⠼⠃");
  assert.equal(toBraille("50 m"), "⠼⠑⠚ ⠍");
  assert.equal(toBraille("Ch'ien Mu Library"), "⠠⠉⠓⠈⠊⠑⠝ ⠠⠍⠥ ⠠⠇⠊⠃⠗⠁⠗⠽");
});

test("the NA College selection captures every mapped New Asia building", () => {
  const area = naCollegeArea(campus);
  assert.ok(area);
  assert.equal(area.buildings.length, 13);
  assert.deepEqual(area.buildings.map(b => b.index), Array.from({ length: 13 }, (_, i) => i + 1));
  const names = new Set(area.buildings.map(b => b.feature.name));
  for (const name of ["Cheng Ming Building", "Humanities Building", "Ch'ien Mu Library",
    "Staff Student Centre - Leung Hung Kee Building", "Chih Hsing Hall", "Friendship Lodge",
    "Xuesi Hall", "Grace Tien Hall", "Daisy Li Hall", "Mei Yun Tang"]) {
    assert.ok(names.has(name), `missing ${name}`);
  }
  const hostels = area.buildings.filter(b => b.facility === "hostel");
  assert.equal(hostels.length, 6);
  assert.ok(area.buildings.some(b => b.facility === "library" && b.feature.name === "Ch'ien Mu Library"));
});

test("the padded NA area contains every selected building footprint", () => {
  const area = naCollegeArea(campus);
  assert.ok(area);
  assert.ok(area.width > 300 && area.width < 480, `width ${area.width}`);
  assert.ok(area.depth > 200 && area.depth < 380, `depth ${area.depth}`);
  for (const { feature } of area.buildings) {
    for (const [x, z] of feature.points) assert.ok(inNaArea(area, x, z), `${feature.id} outside`);
  }
});

test("lat/lon conversion lands inside the same area", () => {
  const area = naCollegeArea(campus);
  assert.ok(area);
  const [lat, lon] = campus.center;
  const [x, z] = localFromLatLon(lat, lon, campus.center);
  assert.equal(x, 0);
  assert.equal(z, 0);
  const chienMu = area.buildings.find(b => b.feature.name === "Ch'ien Mu Library").feature;
  assert.ok(inNaArea(area, ...localFromLatLon(chienMu.lat, chienMu.lon, campus.center)));
});
