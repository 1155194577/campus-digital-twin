import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const root = new URL("..", import.meta.url);
const en = JSON.parse(readFileSync(new URL("app/i18n/en.json", root), "utf8"));
const zh = JSON.parse(readFileSync(new URL("app/i18n/zh.json", root), "utf8"));
const landing = readFileSync(new URL("components/landing.tsx", root), "utf8");
const page = readFileSync(new URL("app/vi-heat/page.tsx", root), "utf8");
const data = JSON.parse(readFileSync(new URL("public/data/vi-hk.json", root), "utf8"));
const geo = JSON.parse(readFileSync(new URL("public/data/hk-districts-simplified.geojson", root), "utf8"));

const PUBLISHED_AREAS = {
  "Hong Kong Island": 32700,
  "Kowloon East": 43300,
  "Kowloon West": 19000,
  "New Territories East": 45400,
  "New Territories West": 59100,
};

const OFFICIAL_AREA_DCS = {
  "Hong Kong Island": [11, 12, 13, 14],
  "Kowloon East": [24, 25, 26],
  "Kowloon West": [23, 27],
  "New Territories East": [35, 36, 37, 38],
  "New Territories West": [31, 32, 33, 34, 39],
};

test("the district estimate model reproduces the published broad-area totals exactly", () => {
  assert.equal(data.districts.length, 18);
  const byDc = new Map(data.districts.map(district => [district.dc, district]));
  for (const [area, total] of Object.entries(PUBLISHED_AREAS)) {
    const expectedDcs = OFFICIAL_AREA_DCS[area];
    const actualDcs = data.districts.filter(district => district.broadArea === area).map(d => d.dc).sort((a, b) => a - b);
    assert.deepEqual(actualDcs, expectedDcs, `${area} district membership mismatch`);
    const sum = expectedDcs.reduce((acc, dc) => acc + byDc.get(dc).estimatedVi, 0);
    assert.equal(sum, total, `${area}: ${sum} != published ${total}`);
  }
  const total = data.districts.reduce((acc, d) => acc + d.estimatedVi, 0);
  assert.equal(total, Object.values(PUBLISHED_AREAS).reduce((a, b) => a + b, 0));
  assert.equal(data.published.totalVi, 199600);
  assert.equal(data.published.vi65Plus, 146700);
  assert.equal(data.published.viUnder65, 52900);
});

test("districts carry the audited census and estimate fields and sane rates", () => {
  for (const district of data.districts) {
    assert.ok(district.population > 100000, `${district.en} population implausible`);
    assert.ok(district.age65Plus > 0 && district.age65Plus < district.population);
    assert.ok(district.estimatedVi > 0);
    assert.ok(district.viRatePercent > 0 && district.viRatePercent < 10, `${district.en} rate implausible`);
    assert.equal(Math.round(district.population * district.viRatePercent / 100), district.estimatedVi);
    assert.equal(district.age65PlusShare, Math.round(district.age65Plus / district.population * 10000) / 10000);
    assert.equal(district.publicHousingShare, Math.round(district.publicHousingPop / district.population * 10000) / 10000);
    assert.ok(district.representativePoint.lon > 113.8 && district.representativePoint.lon < 114.5);
    assert.ok(district.representativePoint.lat > 22.1 && district.representativePoint.lat < 22.6);
  }
});

test("every organisation is verified with an official source and a district-level marker", () => {
  const orgs = data.districts.flatMap(district => district.orgs);
  assert.equal(orgs.length, 10);
  for (const org of orgs) {
    assert.ok(org.sources.length >= 1 && org.sources.every(url => url.startsWith("http")));
    assert.ok(org.en.length > 0 && org.zh.length > 0 && org.address.length > 0);
    assert.equal(org.markerPlacement, "district representative point");
    assert.ok(org.marker.lon > 113.8 && org.marker.lon < 114.5);
    assert.ok(org.marker.lat > 22.1 && org.marker.lat < 22.6);
  }
  const swdCentres = orgs.filter(org => org.sources.includes("https://www.swd.gov.hk/storage/asset/section/177/tc/List_of_Service_Unit_S_RC_bilingual_202412.pdf"));
  assert.equal(swdCentres.length, 3);
});

test("the boundaries geojson covers the same 18 districts as the estimate data", () => {
  const geoDc = new Set(geo.features.map(feature => feature.properties.dc));
  const dataDc = new Set(data.districts.map(district => district.dc));
  assert.deepEqual([...geoDc].sort((a, b) => a - b), [...dataDc].sort((a, b) => a - b));
  assert.equal(geo.features.length, 18);
  for (const feature of geo.features) {
    assert.equal(feature.geometry.type, "MultiPolygon");
    assert.ok(feature.geometry.coordinates.length >= 1);
  }
});

test("the study notes and limitations ship with source links", () => {
  const sourceIds = new Set(data.meta.sources.map(source => source.id));
  assert.ok(sourceIds.size >= 10);
  for (const note of [...data.meta.notes, ...data.districts.flatMap(district => district.notes)]) {
    assert.ok(note.sourceIds.length >= 1);
    for (const id of note.sourceIds) assert.ok(sourceIds.has(id), `unknown source id ${id}`);
  }
  assert.ok(data.meta.limitations.length >= 5);
  assert.ok(data.meta.limitations.some(text => text.includes("model estimates")));
  assert.ok(data.meta.limitations.some(text => text.includes("Retina Hong Kong")));
});

test("the landing page links the heat map in both languages", () => {
  assert.ok(en.hero.viHeat.trim().length > 0);
  assert.ok(zh.hero.viHeat.trim().length > 0);
  assert.ok(landing.includes('href="/vi-heat"'));
});

test("the heat-map page is an accessible choropleth with a district panel", () => {
  assert.match(page, /role="img"/);
  assert.match(page, /aria-pressed=\{metric === "count"\}/);
  assert.match(page, /aria-pressed=\{metric === "rate"\}/);
  assert.match(page, /aria-live="polite"/);
  assert.match(page, /tabIndex=\{0\}/);
  assert.match(page, /onKeyDown=/);
  assert.match(page, /<select/);
  assert.match(page, /All Hong Kong/);
  assert.match(page, /\(maxLon - minLon\) \* cosLat/);
  assert.doesNotMatch(page, /<article className="vh-district"/);
  assert.match(page, /vi-hk\.json/);
  assert.match(page, /hk-districts-simplified\.geojson/);
  assert.match(page, /Markers are placed at the district representative point, not the street address\./);
});
