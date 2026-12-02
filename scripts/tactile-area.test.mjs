import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { railwayEntranceSource, universityExits, universityStation } from "../lib/campus-places.ts";
import { combineCampuses } from "../lib/combined-campus.ts";
import { campusAttributions, campusGeoJson, formatBounds, tactileArea, tactileCommand, tactileGeoJson } from "../lib/tactile-area.ts";
import { parseEndpoint } from "../lib/walking-route.ts";

const center = [22.42, 114.21];
const feature = (id, kind, points) => ({ id, kind, name: id, points });
const start = { point: [0, 0] };
const destination = { point: [10, 0], featureId: "local" };
const route = { points: [[0, 0], [0, 30], [10, 0]], length: 62, steps: 1, crossings: 2 };

test("valid Touch Mapper bounds contain the route bend and use west south east north order", () => {
  const area = tactileArea(center, route.points);
  assert.deepEqual(area.local, [-35, -35, 45, 65]);
  const [west, south, east, north] = area.bbox;
  assert.ok(west < center[1] && east > center[1] && south < center[0] && north > center[0]);
  assert.equal(tactileCommand(area), `touch-mapper generate --bbox ${formatBounds(area.bbox)} --scale 1000 --hk-tactile-paving --out-dir campus-tactile-map`);
  assert.equal(tactileArea(center, []), null);
});

test("pads narrow plans so the rounded Touch Mapper print dimensions are valid", () => {
  for (const end of [[2000, 0], [0, 2000]]) {
    const area = tactileArea(center, [[0, 0], end]);
    const [west, south, east, north] = area.bbox;
    const radians = degrees => degrees * Math.PI / 180;
    const mercatorY = latitude => Math.asinh(Math.tan(radians(latitude))) / (2 * Math.PI);
    const meters = 40075016.686 * Math.cos(radians((south + north) / 2));
    for (const span of [(east - west) * meters / 360, (mercatorY(north) - mercatorY(south)) * meters]) {
      const cm = Number((span * 100 / area.scale).toFixed(2));
      assert.ok(cm >= 1 && cm <= 99.9, "print dimension: " + cm);
    }
  }
});

test("exports only bounded geography and includes endpoints and the mapped path", () => {
  const campus = { center, features: [
    feature("crosses", "road", [[-90, 0], [90, 0], [90, 10], [-90, 10]]),
    feature("outside", "road", [[-90, -90], [-70, -70]]),
    feature("local", "building", [[8, 0], [10, 0], [10, 2], [8, 0]]),
    feature("boundary", "building", [[40, 0], [50, 0], [50, 10], [40, 0]]),
  ] };
  const area = tactileArea(center, route.points);
  const data = tactileGeoJson(campus, area, [start, destination], route);
  assert.deepEqual(data.features.map(f => f.id ?? f.properties.kind), ["crosses", "local", "route_start", "route_destination", "mapped_route"]);
  assert.equal(data.features[0].geometry.type, "MultiLineString");
  assert.equal(data.features[0].geometry.coordinates.length, 2);
  for (const item of data.features) {
    const vertices = item.geometry.type === "Point" ? [item.geometry.coordinates]
      : item.geometry.type === "LineString" ? item.geometry.coordinates : item.geometry.coordinates.flat();
    for (const [lon, lat] of vertices) {
      assert.ok(lon >= data.bbox[0] && lon <= data.bbox[2] && lat >= data.bbox[1] && lat <= data.bbox[3]);
    }
  }
});

test("clips coastline ways to the area and omits those outside it", () => {
  const area = tactileArea(center, route.points);
  const data = tactileGeoJson({ center, features: [], coastline: [
    [[-90, 0], [90, 0], [90, 10], [-90, 10]],
    [[-90, -90], [-70, -70]],
  ] }, area, [null, null], null);
  assert.equal(data.features.length, 1);
  const [coast] = data.features;
  assert.equal(coast.properties.kind, "coastline");
  assert.equal(coast.geometry.type, "MultiLineString");
  assert.equal(coast.geometry.coordinates.length, 2);
  for (const line of coast.geometry.coordinates) {
    assert.equal(line.length, 2);
    for (const [lon, lat] of line) {
      assert.ok(lon >= data.bbox[0] && lon <= data.bbox[2] && lat >= data.bbox[1] && lat <= data.bbox[3]);
    }
  }
});

test("exports polygon exteriors counterclockwise without changing source rings", () => {
  const clockwise = [[0, 0], [10, 0], [10, 10], [0, 0]];
  const counterclockwise = [...clockwise].reverse();
  const campus = { center, features: [
    feature("clockwise", "building", clockwise),
    feature("counterclockwise", "building", counterclockwise),
  ] };
  const data = tactileGeoJson(campus, tactileArea(center, route.points), [null, null], null);
  assert.equal(data.features.length, 2);
  for (const { geometry } of data.features) {
    assert.equal(geometry.type, "Polygon");
    const [ring] = geometry.coordinates;
    assert.deepEqual(ring[0], ring.at(-1));
    const [a, b, c] = ring;
    assert.ok((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) > 0);
  }
  assert.deepEqual(clockwise, [[0, 0], [10, 0], [10, 10], [0, 0]]);
});

test("credits the Lands Department dataset and terms only when exporting a station exit", () => {
  const campus = { id: "cuhk", center, features: [] };
  const transit = [universityStation, ...universityExits];
  const exit = parseEndpoint(campus, "landsd/1810002251", transit);
  const station = parseEndpoint(campus, universityStation.id, transit);
  const area = tactileArea(center, [exit.point, station.point]);
  const terms = "https://portal.csdi.gov.hk/csdi-webpage/doc/TNC";
  const data = tactileGeoJson(campus, area, [station, exit], null);
  assert.match(data.attribution, /© OpenStreetMap contributors \(ODbL\)/);
  assert.match(data.attribution, /Lands Department, Government of the Hong Kong SAR/);
  assert.ok(data.attribution.includes(railwayEntranceSource));
  assert.ok(data.attribution.includes(terms));
  assert.equal(data.features[1].properties.sourceFeatureId, "landsd/1810002251");
  assert.equal(data.features[1].properties.source.url, railwayEntranceSource);
  assert.equal(data.features[1].properties.source.terms, terms);
  assert.equal(data.features[0].properties.source, undefined);

  const osmOnly = tactileGeoJson(campus, area, [station, null], null);
  assert.equal(osmOnly.attribution, "© OpenStreetMap contributors (ODbL)");
});

test("credits supplemental CUHK building names in campus and tactile exports", () => {
  const osm = "© OpenStreetMap contributors (ODbL)";
  const load = id => JSON.parse(readFileSync(new URL(`../public/data/${id}.json`, import.meta.url)));
  const hkstp = load("hkstp");
  const campus = combineCampuses([hkstp, load("cuhk")]);
  const credits = campusAttributions(campus.features);
  assert.equal(credits[0], osm);
  assert.match(credits[1], /Lands Department "Building" dataset, CSDI Portal/);
  assert.match(credits[1], /datasetId=landsd_rcd_1637211194312_35158/);
  assert.match(credits[1], /https:\/\/portal\.csdi\.gov\.hk\/csdi-webpage\/doc\/TNC/);
  assert.deepEqual(campusAttributions(hkstp.features), [osm]);

  const exportBuildingArea = buildingId => {
    const building = campus.features.find(f => f.id === buildingId);
    const data = tactileGeoJson(campus, tactileArea(campus.center, building.points), [null, null], null);
    const exported = data.features.find(f => f.id === buildingId);
    assert.equal(exported.properties.name, building.name);
    return { data, exported };
  };
  const tcl = exportBuildingArea("way/493826588");
  assert.equal(tcl.exported.properties.name, "TCL Building");
  assert.equal(tcl.exported.properties.nameSource, undefined);
  assert.equal(tcl.data.attribution, osm);

  const lakeside = exportBuildingArea("way/1345999841");
  assert.equal(lakeside.exported.properties.name, "Lakeside 2");
  assert.equal(lakeside.exported.properties.nameSource, "landsd");
  assert.equal(lakeside.data.attribution, credits.join(" "));
});

test("campus and tactile exports identify synthetic artwork footprints and approximate locations", () => {
  const campus = JSON.parse(readFileSync(new URL("../public/data/cuhk.json", import.meta.url)));
  const full = campusGeoJson(campus);
  const fixtures = [
    ["node/1716392602", true, undefined],
    ["landmark/charles-kao-statue", true, "Approximate location on the Ho Sin-Hang Engineering Building podium."],
    ["way/1072300298", undefined, undefined],
  ];
  for (const [id, syntheticFootprint, locationNote] of fixtures) {
    const feature = campus.features.find(f => f.id === id);
    const area = tactileGeoJson(campus, tactileArea(campus.center, feature.points), [null, null], null);
    for (const data of [full, area]) {
      const exported = data.features.find(f => f.id === id);
      assert.equal(exported.geometry.type, "Polygon");
      assert.equal(exported.properties.syntheticFootprint, syntheticFootprint);
      assert.equal(exported.properties.locationNote, locationNote);
    }
  }
});

test("the campus GeoJSON preserves the New Asia Concourse plaza category", () => {
  const campus = JSON.parse(readFileSync(new URL("../public/data/cuhk.json", import.meta.url)));
  const plaza = campusGeoJson(campus).features.find(feature => feature.id === "way/230182600");
  assert.ok(plaza);
  assert.equal(plaza.properties.category, "plaza");
  assert.equal(plaza.geometry.type, "Polygon");
});

test("campus and tactile GeoJSON preserve both parts of a bilingual building name", () => {
  const building = {
    ...feature("way/1251076595", "building", [[0, 0], [10, 0], [10, 10], [0, 0]]),
    name: "Drainage Services Tower", localName: "渠務大樓",
  };
  const campus = { center, features: [building] };
  const area = tactileArea(center, building.points);
  for (const data of [campusGeoJson(campus), tactileGeoJson(campus, area, [null, null], null)]) {
    const exported = JSON.parse(JSON.stringify(data)).features.find(item => item.id === building.id);
    assert.equal(exported.properties.name, building.name);
    assert.equal(exported.properties.localName, building.localName);
  }
});
