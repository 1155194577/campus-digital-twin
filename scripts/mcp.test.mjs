import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { MCP_DATASETS } from "../lib/mcp-catalog.ts";
import worker from "../worker/agent.ts";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const publicDir = path.join(rootDir, "public");

function createAssetsBinding() {
  return {
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname.endsWith("-terrain.bin") || url.pathname === "/data/hkstp-companies.json") {
        return new Response("Not found", { status: 404 });
      }
      const filePath = path.join(publicDir, url.pathname.replace(/^\/+/, ""));
      try {
        const bytes = readFileSync(filePath);
        const contentType = filePath.endsWith(".json") || filePath.endsWith(".geojson")
          ? "application/json"
          : filePath.endsWith(".txt")
            ? "text/plain"
            : "application/octet-stream";
        return new Response(bytes, { status: 200, headers: { "Content-Type": contentType } });
      } catch {
        return new Response("Not found", { status: 404 });
      }
    },
  };
}

const env = {
  ASSETS: createAssetsBinding(),
  LARGE_ASSETS: {
    async get(key) {
      const bytes = readFileSync(path.join(publicDir, key));
      return {
        size: bytes.length,
        httpEtag: '"test-etag"',
        writeHttpMetadata() {},
        body: new Response(bytes).body,
      };
    },
  },
};

async function rpc(method, params = {}, { id = 1, pathname = "/api/mcp" } = {}) {
  const payload = id === undefined ? { jsonrpc: "2.0", method, params } : { jsonrpc: "2.0", id, method, params };
  const res = await worker.fetch(
    new Request(`https://twin.example${pathname}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify(payload),
    }),
    env,
  );
  if (res.status === 202) return { status: 202, body: null, headers: res.headers };
  return { status: res.status, body: await res.json(), headers: res.headers };
}

async function callTool(name, args = {}) {
  const { status, body } = await rpc("tools/call", { name, arguments: args });
  assert.equal(status, 200);
  assert.equal(body.error, undefined, `RPC error for ${name}: ${JSON.stringify(body.error)}`);
  assert.notEqual(body.result.isError, true, `Tool error for ${name}: ${JSON.stringify(body.result)}`);
  return body.result.structuredContent;
}

test("catalog covers every file in public/data/", () => {
  const diskFiles = readdirSync(path.join(publicDir, "data")).sort();
  const catalogFiles = MCP_DATASETS.map(d => d.filename).sort();
  assert.deepEqual(catalogFiles, diskFiles);
});

test("MCP transport supports GET discovery, CORS OPTIONS, DELETE, /mcp alias, and JSON-RPC handshake", async () => {
  const opt = await worker.fetch(new Request("https://twin.example/mcp", { method: "OPTIONS" }), env);
  assert.equal(opt.status, 204);
  assert.equal(opt.headers.get("Access-Control-Allow-Origin"), "*");

  const del = await worker.fetch(new Request("https://twin.example/api/mcp", { method: "DELETE" }), env);
  assert.equal(del.status, 204);

  const get = await worker.fetch(new Request("https://twin.example/api/mcp", { method: "GET" }), env);
  assert.equal(get.status, 200);
  const info = await get.json();
  assert.equal(info.name, "campus-digital-twin");
  assert.equal(info.datasets_count, MCP_DATASETS.length);
  assert.equal(info.tools.length, 14);

  const sseGet = await worker.fetch(
    new Request("https://twin.example/api/mcp", { method: "GET", headers: { Accept: "text/event-stream" } }),
    env,
  );
  assert.equal(sseGet.status, 405);

  const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } }, { pathname: "/mcp" });
  assert.equal(init.status, 200);
  assert.equal(init.body.result.protocolVersion, "2025-06-18");
  assert.equal(init.body.result.serverInfo.name, "campus-digital-twin");

  const notif = await rpc("notifications/initialized", {}, { id: undefined });
  assert.equal(notif.status, 202);

  const ping = await rpc("ping");
  assert.deepEqual(ping.body.result, {});

  const listed = await rpc("tools/list");
  assert.equal(listed.body.result.tools.length, 14);
  for (const tool of listed.body.result.tools) {
    assert.equal(tool.annotations.readOnlyHint, true);
  }

  const badJson = await worker.fetch(
    new Request("https://twin.example/api/mcp", { method: "POST", body: "{not json" }),
    env,
  );
  assert.equal(badJson.status, 400);
  assert.equal((await badJson.json()).error.code, -32700);

  const unknownMethod = await rpc("no/such/method");
  assert.equal(unknownMethod.body.error.code, -32601);

  const unknownTool = await rpc("tools/call", { name: "nonexistent", arguments: {} });
  assert.equal(unknownTool.body.error.code, -32602);
});

test("MCP resources list, templates, and read inline vs large/binary metadata", async () => {
  const list = await rpc("resources/list");
  assert.ok(list.body.result.resources.some(r => r.uri === "campus-twin://datasets"));

  const templates = await rpc("resources/templates/list");
  assert.equal(templates.body.result.resourceTemplates[0].uriTemplate, "campus-twin://data/{filename}");

  const catalog = await rpc("resources/read", { uri: "campus-twin://datasets" });
  const parsedCatalog = JSON.parse(catalog.body.result.contents[0].text);
  assert.equal(parsedCatalog.total, MCP_DATASETS.length);

  const small = await rpc("resources/read", { uri: "campus-twin://data/cuhk-hostels.json" });
  const parsedHostels = JSON.parse(small.body.result.contents[0].text);
  assert.equal(parsedHostels.colleges.length, 9);

  const large = await rpc("resources/read", { uri: "campus-twin://data/cuhk.json" });
  const largeMeta = JSON.parse(large.body.result.contents[0].text);
  assert.match(largeMeta.download_url, /\/data\/cuhk\.json$/);
  assert.match(largeMeta.note, /250 KB/);

  const binary = await rpc("resources/read", { uri: "campus-twin://data/cuhk-point-cloud.laz" });
  const binaryMeta = JSON.parse(binary.body.result.contents[0].text);
  assert.match(binaryMeta.download_url, /\/data\/cuhk-point-cloud\.laz$/);
});

test("campus, building, food, bus, accessibility, company, and hostel tools return live data", async () => {
  const datasets = await callTool("list_datasets", { category: "point_clouds" });
  assert.equal(datasets.total, 9);
  assert.ok(datasets.datasets.some(d => d.filename === "cuhk-lingbot-walk.glb" && d.campus === "cuhk"));
  assert.ok(datasets.datasets.every(d => d.download_url.startsWith("https://twin.example/data/")));

  const campuses = await callTool("list_campuses");
  assert.deepEqual(campuses.campuses.map(c => c.id), ["cuhk", "hkstp", "csw", "combined"]);
  assert.ok(campuses.campuses[0].feature_counts.building > 100);

  const buildings = await callTool("search_buildings", { campus: "cuhk", region: "new-asia", sort_by: "height_desc", limit: 5 });
  assert.ok(buildings.total_matches > 0);
  assert.equal(buildings.results[0].region, "new-asia");

  const withSup = await callTool("search_buildings", { campus: "csw", include_supplement: true, limit: 10 });
  assert.ok(withSup.total_matches > 1000);

  const bldg = await callTool("get_building", { campus: "cuhk", name: "Wu Ho Man Yuen Building" });
  assert.equal(bldg.found, true);
  assert.equal(bldg.building.id, "way/201907994");
  assert.ok(bldg.timetable_venue && bldg.timetable_venue.room_count > 0);

  const food = await callTool("search_food", { campus: "all", limit: 10 });
  assert.ok(food.total_matches >= 90);

  const bus = await callTool("search_bus_stops", { campus: "cuhk", official_shuttle_only: true, route: "N" });
  assert.ok(bus.total_matches > 0);

  const acc = await callTool("search_accessibility", { source: "community" });
  assert.ok(acc.total_matches > 0);
  assert.ok(acc.counts_by_kind.ramp > 0);

  const clusters = await callTool("search_hkstp_companies", { group_by_category: true });
  assert.equal(clusters.total_companies, 1290);
  assert.ok(clusters.clusters.length > 0);

  const hostels = await callTool("query_cuhk_hostels", { college: "Chung Chi" });
  assert.equal(hostels.college_count, 1);
  assert.ok(hostels.hostel_count >= 5);
});

test("timetable, indoor maps, pedestrian graph, routing, terrain elevation, and HK auxiliary tools work", async () => {
  const tt = await callTool("query_cuhk_timetable", { course: "ACCT1111", limit: 5 });
  assert.ok(tt.total_matches > 0);
  assert.equal(tt.meetings[0].code, "ACCT1111");

  const indoorVenues = await callTool("query_indoor_maps", { list_venues: true });
  assert.equal(indoorVenues.venue_count, 11);

  const indoorToilets = await callTool("query_indoor_maps", { source: "cuhk", query: "toilet", limit: 5 });
  assert.ok(indoorToilets.total_matches > 0);

  const mtrStairs = await callTool("query_indoor_maps", { source: "mtr", query: "stairs", limit: 5 });
  assert.ok(mtrStairs.total_matches > 0);

  const graphSummary = await callTool("query_pedestrian_graph", { campus: "cuhk", mode: "summary" });
  assert.equal(graphSummary.node_count, 6296);
  assert.equal(graphSummary.edge_count, 6685);

  const steepEdges = await callTool("query_pedestrian_graph", { campus: "hkstp", mode: "edges", min_grade_pct: 5, limit: 5 });
  assert.ok(steepEdges.total_matches > 0);

  const route = await callTool("query_pedestrian_graph", {
    campus: "cuhk",
    mode: "route",
    from: "Wu Ho Man Yuen Building",
    to: "Ch'ien Mu Library",
  });
  assert.equal(route.found, true);
  assert.ok(route.length_m > 100);
  assert.ok(route.waypoints_latlon.length >= 2);

  const elev = await callTool("get_terrain_elevation", {
    campus: "cuhk",
    building: "Ch'ien Mu Library",
    points: [{ lat: 22.419225, lon: 114.206575, label: "center" }],
  });
  assert.equal(elev.samples.length, 2);
  assert.ok(elev.samples.every(s => Number.isFinite(s.elevation_m) && s.in_bounds));

  const combinedElev = await callTool("get_terrain_elevation", {
    campus: "combined",
    points: [{ lat: 22.42, lon: 114.207 }],
  });
  assert.equal(combinedElev.samples[0].in_bounds, true);

  const cctv = await callTool("query_hk_datasets", { dataset: "td_cctv", district: "Sha Tin" });
  assert.ok(cctv.total_matches > 0);
  assert.match(cctv.cameras[0].url, /^https:\/\/tdcctv\.data\.one\.gov\.hk\//);

  const vi = await callTool("query_hk_datasets", { dataset: "vi_hk", district: "Sha Tin", include_geojson: true });
  assert.equal(vi.district_count, 1);
  assert.ok(vi.geojson_features.length >= 1);

  const braille = await callTool("query_hk_datasets", { dataset: "braille" });
  assert.equal(braille.entries.length, 24);

  const jyut = await callTool("query_hk_datasets", { dataset: "braille", text: "香港中文大學" });
  assert.equal(jyut.readings.length, 6);
  assert.ok(jyut.readings.every(r => typeof r.jyutping === "string" && r.jyutping.length > 0));
});

test("review regression checks: batch limits, exact routes, zero-distance sort, indoor IDs/floors/units, building enrichment, Chinese CCTV districts", async () => {
  // SEC_0001: oversized JSON-RPC batch rejected
  const oversized = Array.from({ length: 11 }, (_, i) => ({ jsonrpc: "2.0", id: i + 1, method: "ping" }));
  const batchRes = await worker.fetch(
    new Request("https://twin.example/api/mcp", { method: "POST", body: JSON.stringify(oversized) }),
    env,
  );
  assert.equal(batchRes.status, 400);
  assert.equal((await batchRes.json()).error.code, -32600);

  // BUG_0001 + BUG_0004 + BUG_0005: indoor floor codes, venue/building IDs, and unit categories
  const dir = await callTool("query_indoor_maps", { list_venues: true });
  const cuhkVenue = dir.venues.find(v => v.source === "cuhk");
  const mtrVenue = dir.venues.find(v => v.source === "mtr");
  const byCuhkVenueId = await callTool("query_indoor_maps", { source: "cuhk", venue: cuhkVenue.id, floor: "2F", kind: "unit", query: "restroom" });
  assert.ok(byCuhkVenueId.total_matches > 0);
  const byMtrVenueId = await callTool("query_indoor_maps", { source: "mtr", venue: mtrVenue.id, floor: "Concourse Level", kind: "floor" });
  assert.ok(byMtrVenueId.total_matches > 0);

  // BUG_0002: exact route match for route "2" excludes "582" / "72"
  const route2 = await callTool("search_bus_stops", { campus: "all", route: "2", limit: 50 });
  assert.ok(route2.total_matches > 0);
  assert.ok(route2.stops.every(s => s.routes.some(r => r.toLowerCase() === "2")));

  // BUG_0003 + BUG_0006: surveyed LandsD names/heights applied & get_building prefers building over road
  const towerBlock = await callTool("get_building", { campus: "cuhk", name: "Tower Block" });
  assert.equal(towerBlock.found, true);
  assert.equal(towerBlock.building.id, "landsd/1810073539/0/0");
  const hub = await callTool("get_building", { campus: "cuhk", name: "University Station Cycling Entry/Exit Hub" });
  if (hub.found) assert.equal(hub.building.kind, "building");

  // BUG_0007: zero-metre exact coordinate match sorts first in proximity queries
  const firstFood = (await callTool("search_food", { campus: "cuhk", limit: 1 })).places[0];
  const nearFood = await callTool("search_food", { campus: "cuhk", near_lat: firstFood.lat, near_lon: firstFood.lon, limit: 5 });
  assert.equal(nearFood.places[0].distance_m, 0);

  // BUG_0008: Chinese district name matches TD CCTV cameras
  const shatinZh = await callTool("query_hk_datasets", { dataset: "td_cctv", district: "沙田" });
  const shatinEn = await callTool("query_hk_datasets", { dataset: "td_cctv", district: "Sha Tin" });
  assert.equal(shatinZh.total_matches, shatinEn.total_matches);
  assert.ok(shatinZh.total_matches > 0);

  // Round-2 regression checks:
  // 1) floor: "0" must only return ground-floor (ordinal 0) CUHK features, never 2F features whose level ID contains "0"
  const floor0 = await callTool("query_indoor_maps", { source: "cuhk", floor: "0", kind: "unit", query: "restroom", limit: 50 });
  assert.ok(floor0.features.every(f => f.floor !== "2F"));

  // 2) Exact alias ("Park Building") outranks partial matches in get_building
  const parkBldg = await callTool("get_building", { campus: "csw", name: "Park Building" });
  assert.equal(parkBldg.found, true);
  assert.ok(
    parkBldg.building.name.toLowerCase() === "park building" ||
      (parkBldg.building.nameAliases ?? []).some(a => a.toLowerCase() === "park building"),
  );

  // 3) Full-width Chinese building name ("荔康街學校Ｂ變電站") matches NFKC-normalized enriched name
  const fullWidth = await callTool("get_building", { campus: "csw", name: "荔康街學校Ｂ變電站" });
  assert.equal(fullWidth.found, true);

  // 4) Surveyed building name works in walking route and terrain elevation
  const surveyedElev = await callTool("get_terrain_elevation", { campus: "csw", building: "Pacific Century Cyber Works Sports Complex" });
  assert.equal(surveyedElev.samples.length, 1);
  assert.ok(surveyedElev.samples[0].in_bounds);
  const surveyedRoute = await callTool("query_pedestrian_graph", {
    campus: "csw",
    mode: "route",
    from: "Pacific Century Cyber Works Sports Complex",
    to: "Park Building",
  });
  assert.equal(surveyedRoute.found, true);
});
