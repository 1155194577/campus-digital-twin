import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { combineCampuses, combinedBounds } from "../lib/combined-campus.ts";
import { projectPlace } from "../lib/campus-places.ts";

const load = id => JSON.parse(readFileSync(new URL(`../public/data/${id}.json`, import.meta.url)));
const hkstp = load("hkstp"), cuhk = load("cuhk");
const combined = combineCampuses([hkstp, cuhk]);

test("combined view keeps each OSM feature once", () => {
  const ids = new Set([...hkstp.features, ...cuhk.features].map(feature => feature.id));
  assert.equal(combined.features.length, ids.size);
  assert.equal(new Set(combined.features.map(feature => feature.id)).size, ids.size);
  assert.ok(combined.features.length < hkstp.features.length + cuhk.features.length);
});

test("combined view prefers named CUHK copies of unnamed HKSTP buildings", () => {
  const unnamedHkstp = new Set(hkstp.features.filter(f => f.kind === "building" && !f.name).map(f => f.id));
  const namedCopies = cuhk.features.filter(f => unnamedHkstp.has(f.id) && f.name);
  assert.ok(namedCopies.some(f => f.name === "Lakeside 2"));
  for (const feature of namedCopies) {
    const kept = combined.features.find(f => f.id === feature.id);
    assert.equal(kept.name, feature.name, feature.id);
    assert.equal(kept.localName, feature.localName, feature.id);
    assert.equal(kept.nameSource, "landsd", feature.id);
  }
});

test("combined view places features at their own coordinates", () => {
  for (const source of [hkstp, cuhk]) {
    for (const feature of source.features.filter(f => f.kind === "building").slice(0, 50)) {
      const moved = combined.features.find(f => f.id === feature.id);
      const centroid = moved.points.reduce(([x, y], [px, py]) => [x + px / moved.points.length, y + py / moved.points.length], [0, 0]);
      const expected = projectPlace(feature, combined.center);
      assert.ok(Math.hypot(centroid[0] - expected[0], centroid[1] - expected[1]) < 1, feature.id);
    }
  }
});

test("combined ground covers both campuses", () => {
  const [west, south, east, north] = combinedBounds;
  assert.deepEqual(combined.center, [(south + north) / 2, (west + east) / 2]);
  for (const feature of combined.features) {
    const [x, y] = projectPlace(feature, combined.center);
    assert.ok(Math.abs(x) <= combined.width / 2 + 1 && Math.abs(y) <= combined.depth / 2 + 1, feature.id);
  }
  assert.equal(combined.fetchedAt, [hkstp.fetchedAt, cuhk.fetchedAt].sort()[0]);
});

test("coastline ways fetched by both snapshots appear once", () => {
  const key = line => line.map(([x, y]) => `${Math.round(x)},${Math.round(y)}`).join(" ");
  const keys = combined.coastline.map(key);
  assert.equal(new Set(keys).size, keys.length);
  assert.ok(combined.coastline.length < hkstp.coastline.length + cuhk.coastline.length);
});
