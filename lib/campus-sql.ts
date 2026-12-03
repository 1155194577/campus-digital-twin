import { cuhkBuildingRegion } from "./cuhk-regions.ts";
import { deviceBuilding } from "./campus-accessibility.ts";
import { assetUrl } from "./asset-url.ts";
import type { AccessibilityDevice } from "./campus-accessibility";
import type { BusStop } from "./campus-bus";
import type { FoodPlace } from "./campus-food";
import type { PedestrianGraphSnapshot } from "./pedestrian-graph";
import type { Campus } from "./types";
import type { Database, SqlValue } from "sql.js";

export type HkstpCompany = { name: string; categories: string[]; url: string | null };

export type SqlQueryResult = {
  columns: string[];
  rows: SqlValue[][];
  rowCount: number;
  truncated: boolean;
  ms: number;
};

export const SQL_ROW_LIMIT = 500;
export const pedestrianQuery = {
  label: "Pedestrian network by path type",
  sql: "SELECT highway, COUNT(*) AS segments, ROUND(SUM(length_m)) AS length_m\nFROM pedestrian_edges\nGROUP BY highway\nORDER BY length_m DESC",
};

export const exampleQueries: { label: string; sql: string }[] = [
  { label: "Tallest mapped buildings", sql: "SELECT name, local_name, height_m, category, region\nFROM buildings\nWHERE name != ''\nORDER BY height_m DESC\nLIMIT 15" },
  { label: "Canteens and cafés", sql: "SELECT name, local_name, kind, building\nFROM food_places\nORDER BY kind, name" },
  { label: "New Asia College canteens", sql: "SELECT name, local_name, kind, building\nFROM food_places\nWHERE name LIKE '%New Asia%'\n   OR building LIKE '%New Asia%'" },
  { label: "Accessible entrances per building", sql: "SELECT building, COUNT(*) AS entrances\nFROM accessibility_devices\nWHERE kind = 'entrance'\nGROUP BY building\nHAVING building IS NOT NULL\nORDER BY entrances DESC, building" },
  { label: "Sheltered bus stops with tactile paving", sql: "SELECT name, local_name, routes\nFROM bus_stops\nWHERE shelter = 'yes' AND tactile_paving = 'yes'" },
  { label: "Unnamed footprints by college region", sql: "SELECT COALESCE(NULLIF(region, ''), 'outside college areas') AS region,\n       COUNT(*) AS unnamed_buildings\nFROM buildings\nWHERE name = ''\nGROUP BY 1\nORDER BY unnamed_buildings DESC" },
  { label: "Student hostels", sql: "SELECT name, local_name, area_m2, height_m\nFROM buildings\nWHERE category = 'dormitory'\nORDER BY area_m2 DESC" },
  { label: "Largest footprints", sql: "SELECT name, local_name, category, area_m2\nFROM buildings\nWHERE name != ''\nORDER BY area_m2 DESC\nLIMIT 15" },
  { label: "HKSTP companies per cluster", sql: "SELECT categories AS category, COUNT(*) AS companies\nFROM hkstp_companies\nGROUP BY categories\nORDER BY companies DESC, categories" },
  { label: "HKSTP biomedical companies", sql: "SELECT name, url\nFROM hkstp_companies\nWHERE categories LIKE '%Biomedical%'\nORDER BY name\nLIMIT 50" },
  { label: "HKSTP robotics and AI name search", sql: "SELECT name, categories, url\nFROM hkstp_companies\nWHERE name LIKE '%robot%' OR name LIKE '%artificial intelligence%'\n   OR (' ' || lower(name) || ' ') GLOB '*[^a-z0-9]ai[^a-z0-9]*'\nORDER BY name" },
];

function regionOf(campus: Campus, feature: Campus["features"][number]): string {
  return campus.id === "cuhk" ? cuhkBuildingRegion(feature) : "";
}

function insertRows(db: Database, sql: string, rows: SqlValue[][]) {
  const statement = db.prepare(sql);
  try {
    for (const row of rows) {
      statement.run(row);
      statement.reset();
    }
  } finally {
    statement.free();
  }
}

export async function createCampusDb(input: {
  campus: Campus;
  food?: FoodPlace[] | null;
  stops?: BusStop[] | null;
  devices?: AccessibilityDevice[] | null;
  companies?: HkstpCompany[] | null;
  pedestrianGraph?: PedestrianGraphSnapshot;
}): Promise<Database> {
  const initSqlJs = (await import("sql.js")).default;
  const SQL = await initSqlJs(typeof document === "undefined" ? {} : { locateFile: () => assetUrl("/sql-wasm.wasm") });
  const db = new SQL.Database();
  const { campus } = input;
  db.run(`
    CREATE TABLE campus (id TEXT, name TEXT, fetched_at TEXT, buildings INTEGER, attribution TEXT);
    CREATE TABLE buildings (
      id TEXT PRIMARY KEY, name TEXT, local_name TEXT, category TEXT, region TEXT,
      lat REAL, lon REAL, height_m REAL, height_estimated INTEGER, levels INTEGER, area_m2 REAL
    );
    CREATE TABLE food_places (
      id TEXT PRIMARY KEY, name TEXT, local_name TEXT, kind TEXT, cuisine TEXT,
      opening_hours TEXT, takeaway TEXT, wheelchair TEXT, building TEXT, lat REAL, lon REAL
    );
    CREATE TABLE bus_stops (
      id TEXT PRIMARY KEY, name TEXT, local_name TEXT, kind TEXT, routes TEXT,
      wheelchair TEXT, shelter TEXT, tactile_paving TEXT, lat REAL, lon REAL
    );
    CREATE TABLE accessibility_devices (
      id TEXT PRIMARY KEY, kind TEXT, name TEXT, local_name TEXT, building TEXT, lat REAL, lon REAL
    );
    CREATE TABLE hkstp_companies (
      name TEXT PRIMARY KEY, categories TEXT, url TEXT
    );
    CREATE TABLE pedestrian_nodes (
      id TEXT PRIMARY KEY, x_m REAL, z_m REAL, ground_elevation_m REAL, component INTEGER,
      crossing INTEGER, tactile_paving TEXT, lift INTEGER
    );
    CREATE TABLE pedestrian_edges (
      from_node TEXT REFERENCES pedestrian_nodes(id), to_node TEXT REFERENCES pedestrian_nodes(id),
      source_way TEXT, highway TEXT, length_m REAL, ground_grade_pct REAL,
      crossing INTEGER, tactile_paving TEXT, escalator INTEGER
    );
  `);
  const buildings = campus.features.filter(feature => feature.kind === "building");
  insertRows(db, "INSERT INTO campus VALUES (?, ?, ?, ?, ?)", [[
    campus.id, campus.name, campus.fetchedAt, buildings.length,
    "© OpenStreetMap contributors (ODbL), https://www.openstreetmap.org/copyright",
  ]]);
  insertRows(db, "INSERT INTO buildings VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    buildings.map(feature => [
      feature.id, feature.name || "", feature.localName || "", feature.category || "", regionOf(campus, feature),
      feature.lat, feature.lon, feature.height, feature.heightEstimated ? 1 : 0,
      feature.levels ? Number(feature.levels) : null, feature.area ?? null,
    ]));
  if (input.food?.length) {
    insertRows(db, "INSERT INTO food_places VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      input.food.map(place => [
        place.id, place.name || "", place.localName || "", place.kind,
        place.tags.cuisine || null, place.tags.opening_hours || null,
        place.tags.takeaway || null, place.tags.wheelchair || null,
        deviceBuilding(place, campus)?.name || null, place.lat, place.lon,
      ]));
  }
  if (input.stops?.length) {
    insertRows(db, "INSERT INTO bus_stops VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      input.stops.map(stop => [
        stop.id, stop.name || "", stop.localName || "", stop.kind,
        stop.routes?.join(", ") || null, stop.tags.wheelchair || null,
        stop.tags.shelter || null, stop.tags.tactile_paving || null, stop.lat, stop.lon,
      ]));
  }
  if (input.devices?.length) {
    insertRows(db, "INSERT INTO accessibility_devices VALUES (?, ?, ?, ?, ?, ?, ?)",
      input.devices.map(device => [
        device.id, device.kind, device.name || "", device.localName || "",
        deviceBuilding(device, campus)?.name || null, device.lat, device.lon,
      ]));
  }
  if (input.companies?.length) {
    insertRows(db, "INSERT INTO hkstp_companies VALUES (?, ?, ?)",
      input.companies.map(company => [
        company.name, company.categories.join(", "), company.url,
      ]));
  }
  if (input.pedestrianGraph) {
    insertRows(db, "INSERT INTO pedestrian_nodes VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      Object.entries(input.pedestrianGraph.nodes).map(([id, node]) => [
        id, ...node.point, node.groundElevationM, node.component, node.crossing ? 1 : null,
        node.tactilePaving ?? null, node.lift ? 1 : null,
      ]));
    insertRows(db, "INSERT INTO pedestrian_edges VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      input.pedestrianGraph.edges.map(edge => [
        edge.fromNode, edge.toNode, edge.sourceWay, edge.highway, edge.lengthM, edge.groundGradePct,
        edge.crossing ? 1 : null, edge.tactilePaving ?? null, edge.escalator ? 1 : null,
      ]));
  }
  db.run("PRAGMA query_only = ON");
  return db;
}

function scanSql(sql: string) {
  let code = "";
  let separators = 0;
  let index = 0;
  while (index < sql.length) {
    const char = sql[index];
    if (char === "-" && sql[index + 1] === "-") {
      const end = sql.indexOf("\n", index);
      index = end === -1 ? sql.length : end;
      code += " ";
    } else if (char === "/" && sql[index + 1] === "*") {
      const end = sql.indexOf("*/", index + 2);
      index = end === -1 ? sql.length : end + 2;
      code += " ";
    } else if (char === "'" || char === '"' || char === "`" || char === "[") {
      const close = char === "[" ? "]" : char;
      let end = index + 1;
      while (end < sql.length) {
        if (sql[end] === close) {
          if (close !== "]" && sql[end + 1] === close) { end += 2; continue; }
          break;
        }
        end++;
      }
      code += sql.slice(index, end + 1);
      index = end + 1;
    } else {
      if (char === ";") separators++;
      code += char;
      index++;
    }
  }
  return { code: code.trim(), separators };
}

export function runSelect(db: Database, sql: string, rowLimit = SQL_ROW_LIMIT): SqlQueryResult {
  const { code, separators } = scanSql(sql);
  if (!code) throw new Error("Enter a SQL query.");
  if (separators > (code.endsWith(";") ? 1 : 0)) throw new Error("Only a single statement is allowed.");
  if (!/^(select|with)\b/i.test(code)) throw new Error("Read-only portal: queries must start with SELECT or WITH.");
  const started = performance.now();
  const ms = () => performance.now() - started;
  const results = db.exec(code);
  if (!results.length) {
    const statement = db.prepare(code);
    try {
      return { columns: statement.getColumnNames(), rows: [], rowCount: 0, truncated: false, ms: ms() };
    } finally {
      statement.free();
    }
  }
  const [result] = results;
  return {
    columns: result.columns,
    rows: result.values.slice(0, rowLimit),
    rowCount: result.values.length,
    truncated: result.values.length > rowLimit,
    ms: ms(),
  };
}

export function resultToCsv(result: SqlQueryResult): string {
  const escape = (value: SqlValue) => {
    if (value === null || value === undefined) return "";
    const text = value instanceof Uint8Array ? "" : String(value);
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return [result.columns, ...result.rows].map(row => row.map(escape).join(",")).join("\n");
}
