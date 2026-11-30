import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { toBraille } from "../lib/braille.ts";
import { inNaArea, loadNaMarkers, localFromLatLon, naCollegeArea, placeNaBuildingLabels } from "../lib/na-college-map.ts";

const campus = JSON.parse(readFileSync(new URL("../public/data/cuhk.json", import.meta.url), "utf8"));

test("braille transcription covers letters, capitals, digits and punctuation", () => {
  assert.equal(toBraille("New Asia College"), "⠠⠝⠑⠺ ⠠⠁⠎⠊⠁ ⠠⠉⠕⠇⠇⠑⠛⠑");
  assert.equal(toBraille("Exit 2"), "⠠⠑⠭⠊⠞ ⠼⠃");
  assert.equal(toBraille("50 m"), "⠼⠑⠚ ⠍");
  assert.equal(toBraille("Ch'ien Mu Library"), "⠠⠉⠓⠄⠊⠑⠝ ⠠⠍⠥ ⠠⠇⠊⠃⠗⠁⠗⠽");
  assert.equal(toBraille("Xuesi Hall"), "⠠⠭⠥⠑⠎⠊ ⠠⠓⠁⠇⠇");
  assert.equal(toBraille("13"), "⠼⠁⠉");
  assert.equal(toBraille("2a"), "⠼⠃⠰⠁");
  assert.equal(toBraille("3.5"), "⠼⠉⠲⠑");
});

test("optional print markers accept valid records and tolerate empty and failed snapshots", async t => {
  const marker = { id: "stop", lat: 22.42, lon: 114.20 };
  const signal = new AbortController().signal;
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ stops: [marker, null, { ...marker, lon: "" }] }));
  assert.deepEqual(await loadNaMarkers("/bus.json", "stops", signal), [marker]);
  assert.deepEqual(fetch.mock.calls[0].arguments, ["/bus.json", { signal }]);
  fetch.mock.mockImplementationOnce(async () => Response.json({ stops: [] }));
  assert.deepEqual(await loadNaMarkers("/bus.json", "stops", signal), []);
  fetch.mock.mockImplementationOnce(async () => Response.json({ devices: {} }));
  assert.deepEqual(await loadNaMarkers("/accessibility.json", "devices", signal), []);
  fetch.mock.mockImplementationOnce(async () => new Response(null, { status: 404 }));
  assert.deepEqual(await loadNaMarkers("/bus.json", "stops", signal), []);
  fetch.mock.mockImplementationOnce(async () => { throw new Error("offline"); });
  assert.deepEqual(await loadNaMarkers("/bus.json", "stops", signal), []);
});

test("the NA College selection captures every named New Asia building and skips unnamed footprints", () => {
  const area = naCollegeArea(campus);
  assert.ok(area);
  assert.equal(area.buildings.length, 10);
  assert.deepEqual(area.buildings.map(b => b.index), Array.from({ length: 10 }, (_, i) => i + 1));
  for (const { feature } of area.buildings) {
    assert.ok((feature.name || feature.localName || "").trim(), `${feature.id} has no name`);
  }
  assert.ok(!area.buildings.some(b => b.feature.id === "way/1021573535"));
  assert.ok(!area.buildings.some(b => b.feature.id === "way/1021573537"));
  assert.ok(!area.buildings.some(b => b.feature.id === "way/1021573538"));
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

test("the print layout separates the braille labels for the closest New Asia footprints", () => {
  const area = naCollegeArea(campus);
  assert.ok(area);
  const labels = placeNaBuildingLabels(area, 273, 126);
  assert.equal(labels.length, area.buildings.length);
  let pair = null;
  let closest = Infinity;
  for (let i = 0; i < labels.length; i++) {
    for (let j = i + 1; j < labels.length; j++) {
      const distance = Math.hypot(labels[i].anchor[0] - labels[j].anchor[0], labels[i].anchor[1] - labels[j].anchor[1]);
      if (distance < closest) {
        closest = distance;
        pair = [labels[i], labels[j]];
      }
    }
  }
  assert.ok(pair && closest < 60, `closest anchors ${closest}`);
  const [a, b] = pair;
  assert.ok(Math.hypot(a.x - b.x, a.y - b.y) >= 13);
  assert.equal(naCollegeArea({ ...campus, features: [] }), null);
});

test("no building in the snapshot carries a placeholder or non-name label", () => {
  const placeholders = new Set(["", "none", "null", "unnamed", "unnamed building", "mapped building",
    "unknown", "n/a", "na", "building", "未命名", "未命名建築", "未命名建築物"]);
  for (const feature of campus.features) {
    if (feature.kind !== "building") continue;
    for (const label of [feature.name, feature.localName]) {
      if (label === undefined) continue;
      assert.equal(typeof label, "string", `${feature.id} has a non-string name`);
      if (!label.trim()) continue;
      assert.ok(!placeholders.has(label.trim().toLowerCase()), `${feature.id} has placeholder name ${JSON.stringify(label)}`);
    }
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
