import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { stopFacts } from "../lib/campus-bus.ts";

const snapshot = JSON.parse(readFileSync(new URL("../public/data/cuhk-bus.json", import.meta.url), "utf8"));
const { stops } = snapshot;

const OFFICIAL = {
  "AREA39": { name: "Area 39", localName: "39\u5340", lat: 22.42753, lon: 114.204374, routes: ["4", "8", "H", "N"] },
  "CCEE": { name: "Campus Circuit East", localName: "\u74b0\u8ff4\u6771\u7ad9", lat: 22.419124, lon: 114.212903, routes: ["4", "8"] },
  "CCEN": { name: "Campus Circuit North", localName: "\u74b0\u8ff4\u5317\u7ad9", lat: 22.425661, lon: 114.206352, routes: ["8"] },
  "CCHH": { name: "Chan Chun Ha Hostel", localName: "\u9673\u9707\u590f\u5bbf\u820d", lat: 22.42194, lon: 114.204765, routes: ["3", "4", "6A", "8", "H", "N"] },
  "CCTEA": { name: "Chung Chi Teaching Blocks", localName: "\u5d07\u57fa\u6559\u5b78\u6a13", lat: 22.415872, lon: 114.208292, routes: ["5", "6A", "6B", "7", "8"] },
  "CWCC": { name: "C.W. Chu College", localName: "\u656c\u6587\u66f8\u9662", lat: 22.425613, lon: 114.206182, routes: ["3", "4", "5", "6A", "8", "H", "N"] },
  "FKHB": { name: "Fung King Hey Bldg.", localName: "\u99ae\u666f\u79a7\u6a13", lat: 22.41988, lon: 114.203074, routes: ["2", "3", "5"] },
  "JCPH": { name: "Jockey Club Postgraduate Hall", localName: "\u8cfd\u99ac\u6703\u7814\u7a76\u751f\u5bbf\u820d", lat: 22.420465, lon: 114.212188, routes: ["1B", "H", "N"] },
  "MTR": { name: "Univ. Station", localName: "\u5730\u9435\u5927\u5b78\u7ad9", lat: 22.414523, lon: 114.210223, routes: ["1A", "1B", "2", "4", "8", "H", "N"] },
  "MTRP": { name: "Station Piazza", localName: "\u5730\u9435\u5927\u5b78\u7ad9\u5ee3\u5834", lat: 22.413901, lon: 114.20977, routes: ["2", "3", "6A", "6B", "7", "8"] },
  "NAC": { name: "New Asia College", localName: "\u65b0\u4e9e\u66f8\u9662", lat: 22.421415, lon: 114.207484, routes: ["2", "4", "5", "6A", "6B", "7", "8", "H", "N"] },
  "RESI10": { name: "Residence No. 10", localName: "\u5341\u82d1", lat: 22.424494, lon: 114.208221, routes: ["H"] },
  "RESI15": { name: "Residence No. 15", localName: "\u5341\u4e94\u82d1", lat: 22.423738, lon: 114.206562, routes: ["3", "4", "H", "N"] },
  "RESI34": { name: "Wu Yee Sun College", localName: "\u4f0d\u5b9c\u5b6b\u66f8\u9662", lat: 22.421094, lon: 114.203502, routes: ["3", "4", "5", "6A", "7", "8", "H", "N"] },
  "SCIC": { name: "Science Centre", localName: "\u79d1\u5b78\u9928", lat: 22.41987, lon: 114.207269, routes: ["3", "8"] },
  "SHAWC": { name: "Shaw College", localName: "\u9038\u592b\u66f8\u9662", lat: 22.422502, lon: 114.20128, routes: ["3", "4", "5", "7", "8", "H", "N"] },
  "SHAWHALL": { name: "Sir Run Run Shaw Hall", localName: "\u90b5\u9038\u592b\u5802", lat: 22.419883, lon: 114.206907, routes: ["1A", "1B", "2", "5", "H", "N"] },
  "SHHC": { name: "S.H. Ho College", localName: "\u5584\u8861\u66f8\u9662", lat: 22.41802, lon: 114.209896, routes: ["1A", "1B", "2", "3", "4", "6A", "6B", "7", "H", "N"] },
  "SPORTC": { name: "Univ. Sports Centre", localName: "\u5927\u5b78\u9ad4\u80b2\u4e2d\u5fc3", lat: 22.417801, lon: 114.210582, routes: ["1A", "1B", "2", "3", "5", "H", "N"] },
  "UADM": { name: "Univ. Admin. Bldg.", localName: "\u5927\u5b78\u884c\u653f\u6a13", lat: 22.418799, lon: 114.20534, routes: ["1A", "1B", "2", "3", "4", "6A", "6B", "7", "8", "H", "N"] },
  "UC": { name: "United College", localName: "\u806f\u5408\u66f8\u9662", lat: 22.420406, lon: 114.205178, routes: ["2", "4", "5", "6A", "6B", "7", "8", "H", "N"] },
  "UCSR": { name: "U.C. Staff Residence", localName: "\u806f\u5408\u82d1", lat: 22.423261, lon: 114.205133, routes: ["3", "4", "6A", "8", "H", "N"] },
  "YIAP": { name: "Yasumoto International Academic Park", localName: "\u5eb7\u672c\u570b\u969b\u5b78\u8853\u5712", lat: 22.41588, lon: 114.210859, routes: ["3", "4"] },
};

const distanceM = (a, b) => Math.hypot(
  (a.lon - b.lon) * 111320 * Math.cos(22.42 * Math.PI / 180),
  (a.lat - b.lat) * 111320,
);

const PLATFORM_ROUTES = {
  UC: {
    Upward: ["2", "5"],
    Downward: ["2", "4", "7", "8", "H", "N", "6A", "6B"],
  },
  RESI34: {
    Upward: ["3", "5", "8", "H", "N"],
    Downward: ["3", "4", "7", "8", "H", "N", "6A"],
  },
};

function matchedStop(code) {
  const official = OFFICIAL[code];
  return stops.filter(stop => stop.official === code).map(stop => ({ stop, distance: distanceM(stop, official) }));
}

test("every official shuttle station matches its snapshot stop or platforms within 30 m", () => {
  const codes = Object.keys(OFFICIAL);
  assert.equal(codes.length, 23);
  for (const code of codes) {
    const matches = matchedStop(code);
    assert.equal(matches.length, PLATFORM_ROUTES[code] ? 2 : 1, `${code}: unexpected platform count`);
    for (const { stop, distance } of matches) {
      assert.ok(distance <= 30, `${code} (${stop.id}): ${distance.toFixed(1)} m from official coordinates`);
    }
  }
  const officialTags = new Set(stops.filter(stop => stop.official).map(stop => stop.official));
  assert.deepEqual(officialTags, new Set(codes));
});

test("matched stops carry every official shuttle route", () => {
  for (const [code, official] of Object.entries(OFFICIAL)) {
    const routes = new Set(matchedStop(code).flatMap(({ stop }) => [...(stop.routes ?? []), ...(stop.stationRoutes ?? [])]));
    for (const route of official.routes) {
      assert.ok(routes.has(route), `${code}: missing route ${route}`);
    }
  }
});

test("United College and Wu Yee Sun College routes match their CUBus platform directions", () => {
  for (const [code, platforms] of Object.entries(PLATFORM_ROUTES)) {
    for (const [direction, routes] of Object.entries(platforms)) {
      const [{ stop }] = matchedStop(code).filter(({ stop }) => stop.name.endsWith(`(${direction})`));
      assert.deepEqual(stop.routes, routes, stop.name);
      assert.equal(stop.stationRoutes, undefined, stop.name);
      assert.ok(stopFacts(stop).some(([label, value]) => label === "Routes" && value === routes.join(", ")));
    }
  }
});

test("unverified platforms show station routes rather than platform routes", () => {
  const [{ stop }] = matchedStop("CCEE");
  assert.equal(stop.routes, undefined);
  assert.deepEqual(stop.stationRoutes, ["4", "8"]);
  assert.ok(stopFacts(stop).some(([label, value]) => label === "Station routes" && value === "4, 8"));
});

test("official route lists are folded, deduplicated and canonically sorted", () => {
  for (const stop of stops) {
    for (const routes of [stop.routes, stop.stationRoutes]) {
      if (!routes?.length) continue;
      assert.ok(routes.every(route => !route.includes("#")), `${stop.id}: direction variant ${routes.join(",")}`);
      assert.equal(new Set(routes).size, routes.length, `${stop.id}: duplicate routes`);
      if (!stop.official) continue;
      const sorted = [...routes].sort((a, b) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0));
      assert.deepEqual(routes, sorted, `${stop.id}: routes not in canonical order`);
    }
  }
});

test("snapshot records the official cross-check provenance", () => {
  assert.match(snapshot.officialSource, /CUBus/);
  assert.match(snapshot.officialSource, /github\.com\/AnsonCheng03\/CUBus/);
  assert.match(snapshot.officialCheckedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
});

test("spot check: New Asia College stop carries all nine official routes", () => {
  const [{ stop }] = matchedStop("NAC");
  assert.equal(stop.id, "node/1502822176");
  for (const route of OFFICIAL.NAC.routes) assert.ok(stop.routes?.includes(route) || stop.stationRoutes?.includes(route));
  assert.equal(stop.name, "New Asia College");
});
