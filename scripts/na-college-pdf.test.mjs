import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { toBraille } from "../lib/braille.ts";
import { inNaArea, loadNaMarkers, localFromLatLon, naCollegeArea, naLandmarks, placeNaBuildingLabels } from "../lib/na-college-map.ts";

const campus = JSON.parse(readFileSync(new URL("../public/data/cuhk.json", import.meta.url), "utf8"));
const food = JSON.parse(readFileSync(new URL("../public/data/cuhk-food.json", import.meta.url), "utf8"));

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
  assert.equal(area.buildings.length, 11);
  assert.equal(placeNaBuildingLabels(area, 273, 126).length, 11);
  assert.deepEqual(area.buildings.map(b => b.index), Array.from({ length: 11 }, (_, i) => i + 1));
  for (const { feature } of area.buildings) {
    assert.ok((feature.name || feature.localName || "").trim(), `${feature.id} has no name`);
  }
  assert.ok(!area.buildings.some(b => b.feature.id === "way/1021573535"));
  assert.ok(!area.buildings.some(b => b.feature.id === "way/1021573537"));
  assert.ok(!area.buildings.some(b => b.feature.id === "way/1021573538"));
  const names = new Set(area.buildings.map(b => b.feature.name));
  for (const name of ["Cheng Ming Building", "Humanities Building", "Ch'ien Mu Library",
    "Staff Student Centre - Leung Hung Kee Building", "Chih Hsing Hall", "Friendship Lodge",
    "Xuesi Hall", "Grace Tien Hall", "Daisy Li Hall", "Mei Yun Tang", "NA Water Tower"]) {
    assert.ok(names.has(name), `missing ${name}`);
  }
  const hostels = area.buildings.filter(b => b.facility === "hostel");
  assert.equal(hostels.length, 6);
  assert.ok(area.buildings.some(b => b.facility === "library" && b.feature.name === "Ch'ien Mu Library"));
  assert.ok(area.buildings.some(b => b.englishName === "NA Water Tower" && b.name === "君子塔"));
});

test("a Chinese-only New Asia building keeps its map name and braille index without an English placeholder", () => {
  const footprint = campus.features.find(feature => feature.id === "way/1021573535");
  assert.equal(naCollegeArea({ ...campus, features: [footprint] }), null);

  const area = naCollegeArea({ ...campus, features: [{ ...footprint, name: "  ", localName: " 涼亭 " }] });
  assert.ok(area);
  const [{ name, englishName, index }] = placeNaBuildingLabels(area, 273, 126);
  assert.equal(name, "涼亭");
  assert.equal(englishName, "");
  assert.equal(toBraille(englishName), "");
  assert.equal(toBraille(String(index)), "⠼⠁");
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

test("the print layout separates braille labels with coincident anchors", () => {
  const area = naCollegeArea(campus);
  assert.ok(area);
  const [first, second] = area.buildings;
  const { minX, minZ } = area.bounds;
  const centroid = [minX + area.width / 2, minZ + area.depth / 2];
  const [a, b] = placeNaBuildingLabels({ ...area, buildings: [{ ...first, centroid }, { ...second, centroid }] }, 273, 126);
  assert.deepEqual(a.anchor, b.anchor);
  assert.ok(Math.abs(a.y - b.y) >= 13);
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

test("food places load for the print sheet and include the NA canteens", async t => {
  const signal = new AbortController().signal;
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ places: food.places }));
  assert.deepEqual(await loadNaMarkers("/food.json", "places", signal), food.places);
  fetch.mock.mockImplementationOnce(async () => Response.json({ places: [{ id: "node/1", lat: 22.42, lon: 114.20 }] }));
  assert.deepEqual(await loadNaMarkers("/food.json", "places", signal), [], "kindless places are rejected");
  const area = naCollegeArea(campus);
  assert.ok(area);
  const areaFood = food.places.filter(place => inNaArea(area, ...localFromLatLon(place.lat, place.lon, campus.center)));
  const names = new Set(areaFood.map(place => place.name));
  assert.ok(names.has("New Asia College Student Canteen"), "student canteen missing from NA sheet");
  assert.ok(names.has("New Asia College Staff Canteen"), "staff canteen missing from NA sheet");
});

test("the Pavilion of Harmony (天人合一) viewpoint sits on the NA sheet with a described view", () => {
  const area = naCollegeArea(campus);
  assert.ok(area);
  assert.equal(naLandmarks.length, 1);
  const [pavilion] = naLandmarks;
  assert.equal(pavilion.id, "way/230177223");
  assert.equal(pavilion.name, "Pavilion of Harmony");
  assert.equal(pavilion.localName, "合一亭");
  assert.ok(inNaArea(area, ...localFromLatLon(pavilion.lat, pavilion.lon, campus.center)), "pavilion outside NA sheet");
  for (const note of [pavilion.note, pavilion.noteLocal]) {
    assert.ok(note.includes("吐露港") || note.includes("Tolo Harbour"), `note lacks harbour: ${note.slice(0, 30)}`);
    assert.ok(note.includes("八仙嶺") || note.includes("Pat Sin Leng"), `note lacks ridge: ${note.slice(0, 30)}`);
  }
});
