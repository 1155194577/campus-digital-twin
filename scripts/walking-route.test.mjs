import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { cswStations, cswExits, projectPlace, searchPlaces, universityExits, universityStation } from "../lib/campus-places.ts";
import { buildWalkingGraph, featureEndpoint, findWalkingRoute, formatEndpoint, parseEndpoint } from "../lib/walking-route.ts";

const road = (id, points, walkNodes, category = "footway", extra = {}) =>
  ({ id, points, walkNodes, category, kind: "road", ...extra });
const main = road("main", [[0, 0], [100, 0]], ["a", "b"]);
const steps = road("steps", [[100, 0], [100, 100]], ["b", "c"], "steps");
const crossing = road("crossing", [[100, 100], [200, 100]], ["c", "d"], "footway", { crossing: true });
const unwalkable = road("unwalkable", [[0, 0], [200, 100]], undefined, "motorway");

test("snaps to segments and counts encountered features without adding endpoint gaps", () => {
  const graph = buildWalkingGraph({ features: [main, steps, crossing, unwalkable] });
  const result = findWalkingRoute(graph, { c: { tactilePaving: "yes" } }, [20, -2], [180, 100]);
  assert.deepEqual(result, {
    points: [[20, 0], [100, 0], [100, 100], [180, 100]], length: 260, offsets: [2, 0], steps: 1, crossings: 1, tactile: 1,
  });
});

test("uses the direct portion of a shared segment and refuses unmapped connections", () => {
  const disconnected = road("disconnected", [[100, 0], [200, -100]], ["separate", "e"]);
  const graph = buildWalkingGraph({ features: [main, disconnected] });
  assert.equal(findWalkingRoute(graph, {}, [2, 0], [8, 0]).length, 6);
  assert.equal(findWalkingRoute(graph, {}, [2, 0], [200, -100]), null);
  assert.equal(findWalkingRoute(graph, {}, [2, 0], [0, 90]), null);
});

test("avoids mapped stairs during both path search and endpoint snapping", () => {
  const detour = road("detour", [[100, 0], [200, 0], [200, 100], [100, 100]], ["b", "e", "f", "c"]);
  const graph = buildWalkingGraph({ features: [main, steps, crossing, detour] });
  assert.equal(findWalkingRoute(graph, {}, [0, 0], [200, 100]).steps, 1);
  const result = findWalkingRoute(graph, {}, [0, 0], [200, 100], { avoidSteps: true });
  assert.equal(result.steps, 0);
  assert.equal(result.length, 300);
  assert.equal(findWalkingRoute(buildWalkingGraph({ features: [steps] }), {}, [100, 20], [100, 80], { avoidSteps: true }), null);
});

test("uses connected alternatives when the nearest segments are isolated", () => {
  const isolatedA = road("isolated-A", [[-5, -2], [-1, -2]], ["e", "f"]);
  const isolatedB = road("isolated-B", [[201, 102], [205, 102]], ["g", "h"]);
  const graph = buildWalkingGraph({ features: [main, steps, crossing, isolatedA, isolatedB] });
  const result = findWalkingRoute(graph, {}, [-3, -2], [203, 102]);
  assert.deepEqual(result.points, [[0, 0], [100, 0], [100, 100], [200, 100]]);
  assert.equal(result.length, 300);
  assert.ok(result.offsets.every(offset => offset > 0 && offset < 4));
});

test("prefers mapped walking to off-network shortcuts", () => {
  const isolatedA = road("isolated-A", [[-2, 0], [0, 0]], ["a", "b"]);
  const isolatedB = road("isolated-B", [[44, 0], [46, 0]], ["c", "d"]);
  const path = road("path", [[9, 0], [16.5, 8], [24, 0]], ["e", "f", "g"]);
  const graph = buildWalkingGraph({ features: [isolatedA, isolatedB, path] });
  const result = findWalkingRoute(graph, {}, [0, 0], [44, 0]);
  assert.ok(result.length > 15 && result.length < 30);
  assert.ok(result.offsets[0] + result.offsets[1] < 44);
});

test("minimizes mapped distance and weighted endpoint gaps with distinct snaps on CUHK routes", () => {
  const campus = JSON.parse(readFileSync(new URL("../public/data/cuhk.json", import.meta.url), "utf8"));
  const graph = buildWalkingGraph(campus);
  const point = id => featureEndpoint(campus.features.find(f => f.id === `way/${id}`)).point;
  for (const [startId, endId, meters, cost] of [
    ["751038710", "751038712", 12, 264],
    ["134410444", "134410449", 1, 134],
    ["421850856", "174133703", 22, 79],
  ]) {
    for (const [start, end] of [[startId, endId], [endId, startId]]) {
      const result = findWalkingRoute(graph, campus.walkDetails, point(start), point(end));
      assert.equal(Math.round(result.length), meters);
      assert.equal(Math.round(result.length + 2 * (result.offsets[0] + result.offsets[1])), cost);
      assert.notDeepEqual(result.points[0], result.points.at(-1));
    }
  }
});

test("finds distinct alternatives when the closest snaps coincide", () => {
  const short = road("short", [[0, 0], [0, -5]], ["s", "t"]);
  const result = findWalkingRoute(buildWalkingGraph({ features: [short] }), {}, [-10, 0], [10, 0]);
  assert.equal(result, null);

  const bend = road("bend", [[0, 0], [-15, -20], [15, -20]], ["s", "u", "v"]);
  const alternative = findWalkingRoute(buildWalkingGraph({ features: [short, bend] }), {}, [-10, 0], [10, 0]);
  assert.ok(alternative.length > 0);
});

test("counts mapped tactile paving variants but not no or missing tags", () => {
  const path = road("path", [[0, 0], [100, 0], [200, 0], [300, 0], [400, 0]], ["a", "b", "c", "d", "e"], "footway", { tactilePaving: "contrasted" });
  const details = { b: { tactilePaving: "primitive" }, c: { tactilePaving: "incorrect" }, d: { tactilePaving: "no" } };
  assert.equal(findWalkingRoute(buildWalkingGraph({ features: [path] }), details, [0, 0], [400, 0]).tactile, 3);
});

test("round-trips named features and bounded map points for share links", () => {
  const campus = { center: [22.419, 114.206], width: 400, depth: 400, features: [main] };
  const point = [5.126, -3];
  const key = formatEndpoint(campus, { point });
  assert.equal(key, "pt:22.419027,114.206050");
  assert.ok(Math.hypot(...parseEndpoint(campus, key).point.map((value, i) => value - point[i])) < 0.08);
  assert.deepEqual(parseEndpoint(campus, formatEndpoint(campus, { featureId: "main", point: [50, 0] })), { point: [50, 0], featureId: "main" });
  assert.equal(parseEndpoint(campus, "pt:Infinity,0"), null);
  assert.equal(parseEndpoint(campus, "pt:22,114"), null);
  assert.equal(parseEndpoint(campus, "0,100"), null);
});

test("reprojects the same shared map point when the campus center changes", () => {
  const older = { center: [22.417, 114.206], width: 1600, depth: 1600, features: [] };
  const refreshed = { ...older, center: [22.419225, 114.206575] };
  const key = formatEndpoint(older, { point: [400.88, 365.19] });
  const endpoint = parseEndpoint(refreshed, key);
  assert.ok(Math.hypot(endpoint.point[0] - 341.7, endpoint.point[1] - 612.88) < 0.08);
  assert.equal(formatEndpoint(refreshed, endpoint), key);
});

test("uses the searched CUHK station and all exits as shareable route endpoints", () => {
  const campus = JSON.parse(readFileSync(new URL("../public/data/cuhk.json", import.meta.url), "utf8"));
  const transit = [universityStation, ...universityExits];
  for (const [query, place] of [["MTR", universityStation], ...universityExits.map(exit => [`Exit ${exit.exit}`, exit])]) {
    assert.equal(searchPlaces(transit, campus.id, query)[0]?.id, place.id);
    const expected = { featureId: place.id, point: projectPlace(place, campus.center) };
    for (const key of ["start", "destination"]) {
      const params = new URLSearchParams({ campus: campus.id, [key]: formatEndpoint(campus, expected) });
      const reopened = new URLSearchParams(params.toString());
      const actual = parseEndpoint(campus, reopened.get(key), transit);
      assert.equal(actual?.featureId, place.id);
      assert.ok(Math.hypot(...actual.point.map((value, i) => value - expected.point[i])) < 1e-9);
    }
    assert.equal(parseEndpoint({ ...campus, id: "hkstp", features: [] }, place.id, [cswStations[0]]), null);
  }

  const start = parseEndpoint(campus, universityExits[0].id, transit);
  const library = parseEndpoint(campus, "way/134410449", transit);
  const result = findWalkingRoute(buildWalkingGraph(campus), campus.walkDetails, start.point, library.point);
  assert.ok(result?.length > 0);
});

test("reprojects Cheung Sha Wan stations and exits as shareable route endpoints", () => {
  const csw = JSON.parse(readFileSync(new URL("../public/data/csw.json", import.meta.url), "utf8"));
  const transit = [...cswStations, ...cswExits];
  for (const place of [...cswStations, ...cswExits]) {
    const expected = { featureId: place.id, point: projectPlace(place, csw.center) };
    for (const key of ["start", "destination"]) {
      const params = new URLSearchParams({ campus: csw.id, [key]: formatEndpoint(csw, expected) });
      const actual = parseEndpoint(csw, new URLSearchParams(params.toString()).get(key), transit);
      assert.equal(actual?.featureId, place.id);
      assert.ok(Math.hypot(...actual.point.map((value, i) => value - expected.point[i])) < 1e-9);
    }
  }
  assert.equal(searchPlaces(transit, "csw", "Mei Foo")[0]?.name, "Mei Foo Station");
  assert.equal(searchPlaces(transit, "csw", "Exit A1")[0]?.exit, "A1");
});
