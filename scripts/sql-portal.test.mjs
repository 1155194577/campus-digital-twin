import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createCampusDb, exampleQueries, resultToCsv, runSelect, SQL_ROW_LIMIT } from "../lib/campus-sql.ts";

const campus = JSON.parse(readFileSync(new URL("../public/data/cuhk.json", import.meta.url), "utf8"));
const food = JSON.parse(readFileSync(new URL("../public/data/cuhk-food.json", import.meta.url), "utf8")).places;
const stops = JSON.parse(readFileSync(new URL("../public/data/cuhk-bus.json", import.meta.url), "utf8")).stops;
const devices = JSON.parse(readFileSync(new URL("../public/data/cuhk-accessibility.json", import.meta.url), "utf8")).devices;

const companies = JSON.parse(readFileSync(new URL("../public/data/hkstp-companies.json", import.meta.url), "utf8")).companies;

test("createCampusDb loads the campus snapshot into SQLite", async () => {
  const db = await createCampusDb({ campus, food, stops, devices });
  try {
    const [meta] = runSelect(db, "SELECT id, name, buildings, attribution FROM campus").rows;
    assert.equal(meta[0], campus.id);
    assert.equal(meta[1], campus.name);
    const expected = campus.features.filter(feature => feature.kind === "building").length;
    assert.equal(meta[2], expected);
    assert.match(String(meta[3]), /OpenStreetMap contributors \(ODbL\)/);
    const [counts] = runSelect(db, "SELECT (SELECT COUNT(*) FROM buildings), (SELECT COUNT(*) FROM food_places), (SELECT COUNT(*) FROM bus_stops), (SELECT COUNT(*) FROM accessibility_devices)").rows;
    assert.equal(counts[0], expected);
    assert.equal(counts[1], food.length);
    assert.equal(counts[2], stops.length);
    assert.equal(counts[3], devices.length);
    const [tallest] = runSelect(db, "SELECT name, height_m, region FROM buildings WHERE name != '' ORDER BY height_m DESC LIMIT 1").rows;
    assert.ok(tallest[0].length > 0, "named tallest building");
    assert.ok(tallest[1] > 0, `height ${tallest[1]}`);
  } finally {
    db.close();
  }
});

test("hkstp_companies rows are loaded and queryable", async () => {
  const db = await createCampusDb({ campus, companies });
  try {
    const [count] = runSelect(db, "SELECT COUNT(*) FROM hkstp_companies").rows;
    assert.equal(count[0], companies.length);
    const [cluster] = runSelect(db, "SELECT categories, COUNT(*) AS companies FROM hkstp_companies GROUP BY categories ORDER BY companies DESC LIMIT 1").rows;
    assert.ok(cluster[0].length > 0, "cluster label");
    assert.ok(cluster[1] > 10, `cluster count ${cluster[1]}`);
    const [match] = runSelect(db, "SELECT name, url FROM hkstp_companies WHERE categories LIKE '%InnoHK%' ORDER BY name LIMIT 1").rows;
    assert.ok(match[0].length > 0);
    assert.match(String(match[1]), /hkstp\.org\/en\/directory\//);
    const [river] = runSelect(db, "SELECT name, building, address FROM hkstp_companies WHERE name LIKE '%01River%'").rows;
    assert.equal(river[0], "01River Limited");
    assert.equal(river[1], "Building 19W");
    assert.match(String(river[2]), /Building 19W/);
  } finally {
    db.close();
  }
});

test("HKSTP robotics and AI name search matches keywords rather than suffixes", async () => {
  const db = await createCampusDb({ campus, companies });
  try {
    const query = exampleQueries.find(query => query.label === "HKSTP robotics and AI name search");
    const names = runSelect(db, query.sql).rows.map(([name]) => name);
    assert.ok(names.includes("AI Guided Limited"));
    assert.ok(names.includes("Longevity Artificial Intelligence Technology Group Limited"));
    assert.ok(names.some(name => name.includes("Robotics")));
    assert.ok(!names.includes("The Hongkong and Shanghai Banking Corporation Limited"));
  } finally {
    db.close();
  }
});

test("food rows resolve their host building", async () => {
  const db = await createCampusDb({ campus, food, stops: null, devices: null });
  try {
    const rows = runSelect(db, "SELECT name, local_name, kind, building FROM food_places WHERE name = 'New Asia College Student Canteen'").rows;
    assert.equal(rows.length, 1);
    assert.equal(rows[0][1], "新亞書院學生餐廳");
    assert.equal(rows[0][2], "restaurant");
    assert.ok(rows[0][3], "host building missing");
  } finally {
    db.close();
  }
});

test("every example query runs against the populated database", async () => {
  const db = await createCampusDb({ campus, food, stops, devices });
  try {
    assert.ok(exampleQueries.length >= 8);
    for (const query of exampleQueries) {
      const result = runSelect(db, query.sql);
      assert.ok(result.rowCount >= 0, query.label);
      assert.ok(result.columns.length > 0, query.label);
    }
    const [canteens] = runSelect(db, exampleQueries[1].sql.replace("ORDER BY kind, name", "ORDER BY kind, name LIMIT 1")).rows;
    assert.ok(canteens.length > 0);
  } finally {
    db.close();
  }
});

test("runSelect rejects non-read-only and multi-statement input", async () => {
  const db = await createCampusDb({ campus, food: null, stops: null, devices: null });
  try {
    for (const sql of [
      "",
      "   ",
      "INSERT INTO buildings VALUES ('x')",
      "UPDATE buildings SET name = 'x'",
      "DELETE FROM buildings",
      "DROP TABLE buildings",
      "PRAGMA table_info(buildings)",
      "ATTACH DATABASE 'x' AS y",
      "SELECT 1; DROP TABLE buildings",
      "SELECT 1;SELECT 2",
    ]) {
      assert.throws(() => runSelect(db, sql), undefined, `should reject: ${sql}`);
    }
    assert.equal(runSelect(db, "SELECT 1 AS one").rows[0][0], 1);
    assert.throws(() => runSelect(db, "-- just a comment"));
    const [before] = runSelect(db, "SELECT COUNT(*), MAX(name) FROM buildings").rows;
    for (const sql of [
      "WITH x AS (SELECT 1) DELETE FROM buildings",
      "WITH x AS (SELECT 1) UPDATE buildings SET name = 'x'",
      "WITH x AS (SELECT 1) INSERT INTO campus (id) VALUES ('x')",
    ]) {
      assert.throws(() => runSelect(db, sql), undefined, `should reject: ${sql}`);
    }
    assert.deepEqual(runSelect(db, "SELECT COUNT(*), MAX(name) FROM buildings").rows[0], before);
  } finally {
    db.close();
  }
});

test("runSelect keeps quoted semicolons and comment markers intact", async () => {
  const db = await createCampusDb({ campus, food: null, stops: null, devices: null });
  try {
    assert.deepEqual(
      runSelect(db, "SELECT 'cantonese;western' AS a, '--x' AS b, '/*y*/' AS c, \"a;b\" FROM (SELECT 1 AS \"a;b\");").rows[0],
      ["cantonese;western", "--x", "/*y*/", 1],
    );
    assert.equal(runSelect(db, "SELECT 'it''s;' AS v -- trailing ; comment").rows[0][0], "it's;");
    assert.equal(runSelect(db, "/* lead; */ SELECT 2").rows[0][0], 2);
    assert.equal(runSelect(db, "\u00a0SELECT 3\u00a0").rows[0][0], 3);
    assert.throws(() => runSelect(db, "SELECT 'a;b'; DELETE FROM buildings"));
  } finally {
    db.close();
  }
});

test("self-hosted sql-wasm.wasm matches the installed sql.js build", () => {
  assert.deepEqual(
    readFileSync(new URL("../public/sql-wasm.wasm", import.meta.url)),
    readFileSync(new URL("../node_modules/sql.js/dist/sql-wasm.wasm", import.meta.url)),
  );
});

test("runSelect truncates large results at the row limit", async () => {
  const db = await createCampusDb({ campus, food: null, stops: null, devices: null });
  try {
    const result = runSelect(db, "SELECT id FROM buildings");
    assert.ok(result.rowCount > SQL_ROW_LIMIT, `only ${result.rowCount} rows`);
    assert.equal(result.rows.length, SQL_ROW_LIMIT);
    assert.equal(result.truncated, true);
    assert.equal(result.ms >= 0, true);
    const limited = runSelect(db, `SELECT id FROM buildings LIMIT ${SQL_ROW_LIMIT}`);
    assert.equal(limited.truncated, false);
    assert.equal(limited.rows.length, SQL_ROW_LIMIT);
  } finally {
    db.close();
  }
});

test("resultToCsv escapes separators, quotes and newlines", () => {
  const csv = resultToCsv({
    columns: ["name", "note"],
    rows: [["是餐廳, not a cafe", "say \"hi\""], ["line1\nline2", null]],
    rowCount: 2, truncated: false, ms: 1,
  });
  assert.equal(csv, "name,note\n\"是餐廳, not a cafe\",\"say \"\"hi\"\"\"\n\"line1\nline2\",");
});
