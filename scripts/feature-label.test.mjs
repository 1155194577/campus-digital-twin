import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { featureLabel } from "../lib/feature-label.ts";

const campus = JSON.parse(readFileSync(new URL("../public/data/cuhk.json", import.meta.url), "utf8"));

test("named and locally named features keep their names", () => {
  assert.equal(featureLabel({ name: "Ch'ien Mu Library", localName: "錢穆圖書館", kind: "building" }), "Ch'ien Mu Library");
  assert.equal(featureLabel({ name: "", localName: "大學站", kind: "place" }), "大學站");
  assert.equal(featureLabel({ name: "  ", localName: "", kind: "building", category: "yes" }), "Mapped building");
});

test("unnamed buildings fall back to an honest category label", () => {
  assert.equal(featureLabel({ kind: "building", category: "house" }), "Village house");
  assert.equal(featureLabel({ kind: "building", category: "residential" }), "Residential building");
  assert.equal(featureLabel({ kind: "building", category: "shelter" }), "Shelter");
  assert.equal(featureLabel({ kind: "building", category: "grandstand" }), "Grandstand");
  assert.equal(featureLabel({ kind: "building", category: "warehouse" }), "Warehouse");
  assert.equal(featureLabel({ kind: "building", category: "booth" }), "Kiosk");
  assert.equal(featureLabel({ kind: "building", category: "commercial" }), "Commercial building");
  assert.equal(featureLabel({ kind: "building", category: "university" }), "University building");
  assert.equal(featureLabel({ kind: "building", category: "roof" }), "Covered structure");
  assert.equal(featureLabel({ kind: "building", category: "yes" }), "Mapped building");
  assert.equal(featureLabel({ kind: "building" }), "Mapped building");
});

test("non-building features fall back to the map point label", () => {
  assert.equal(featureLabel({ kind: "place" }), "Map point");
  assert.equal(featureLabel(null), "Map point");
  assert.equal(featureLabel(undefined), "Map point");
});

test("every unnamed snapshot building resolves to a non-empty label", () => {
  const unnamed = campus.features.filter(f => f.kind === "building" && !(f.name || "").trim() && !(f.localName || "").trim());
  assert.ok(unnamed.length > 0);
  const labels = new Set();
  for (const feature of unnamed) {
    const label = featureLabel(feature);
    assert.ok(label.trim().length > 0, feature.id);
    labels.add(label);
  }
  assert.ok(labels.has("Village house"));
  assert.ok(labels.has("Mapped building"));
});
