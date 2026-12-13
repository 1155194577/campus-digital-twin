import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import initSqlJs from "sql.js";
import { exampleQueries, pedestrianQuery } from "../lib/campus-sql.ts";
import { queryCampusSql } from "../lib/sql-client.ts";
import worker from "../worker/agent.ts";

const SQL = await initSqlJs();
const db = new SQL.Database();
const seed = execFileSync(process.execPath, [
  "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "scripts/export-campus-sql.mjs",
], { cwd: new URL("../", import.meta.url), encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
db.run("PRAGMA foreign_keys = ON");
db.run(seed);
db.run(seed);

const env = {
  CAMPUS_SQL: {
    prepare(sql) {
      return {
        async raw({ columnNames }) {
          assert.ok(columnNames);
          const statement = db.prepare(sql);
          try {
            const rows = [statement.getColumnNames()];
            while (statement.step()) rows.push(statement.get());
            return rows;
          } finally {
            statement.free();
          }
        },
      };
    },
  },
};
const request = (sql, campus = "cuhk", options = {}) => new Request("https://johnny-co.tech/api/sql", {
  method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ campus, sql }), ...options,
});

test("the repeated seed preserves portal schema, per-campus data, and example queries", async () => {
  for (const id of ["cuhk", "hkstp", "csw", "combined"]) {
    const response = await worker.fetch(request("SELECT id, buildings FROM campus", id), env);
    assert.equal(response.status, 200);
    const { columns, rows } = await response.json();
    assert.deepEqual(columns, ["id", "buildings"]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0][0], id);
    assert.ok(rows[0][1] > 100);
    for (const { sql } of exampleQueries) assert.equal((await worker.fetch(request(sql, id), env)).status, 200, sql);
  }
  const pedestrian = await worker.fetch(request(pedestrianQuery.sql), env);
  assert.equal(pedestrian.status, 200);
  assert.ok((await pedestrian.json()).rows.length > 0);
});

test("the SQL endpoint accepts one bounded SELECT, including CTEs, and cannot write", async () => {
  const oversized = await worker.fetch(request("SELECT '" + "x".repeat(8192) + "'"), env);
  assert.equal(oversized.status, 413);
  for (const sql of [
    "DELETE FROM buildings", "SELECT 1; SELECT 2", "WITH x AS (SELECT 1) DELETE FROM cuhk_buildings",
    "SELECT 1) -- escape the wrapper", "SELECT 1\0", "PRAGMA query_only",
  ]) assert.equal((await worker.fetch(request(sql), env)).status, 400, sql);
  assert.equal((await worker.fetch(request("SELECT 1", "cuhk)"), env)).status, 400);
  const valid = await worker.fetch(request("WITH x AS (SELECT ';' AS value) SELECT value FROM x; -- valid"), env);
  assert.deepEqual((await valid.json()).rows, [[";"]]);
  const capped = await worker.fetch(request("SELECT id FROM buildings ORDER BY id"), env);
  const { rows, rowCount, truncated } = await capped.json();
  assert.equal(rows.length, 500);
  assert.equal(rowCount, 501);
  assert.equal(truncated, true);
  const empty = await worker.fetch(request("SELECT id FROM buildings WHERE 0"), env);
  assert.deepEqual((await empty.json()).columns, ["id"]);
});

test("the client falls back on an unavailable endpoint but not a rejected SQL query", async t => {
  const mocked = t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "/api/sql");
    assert.deepEqual(JSON.parse(options.body), { campus: "cuhk", sql: "SELECT 1" });
    return Response.json({ error: "Unavailable" }, { status: 503 });
  });
  const signal = new AbortController().signal;
  assert.equal(await queryCampusSql("cuhk", "SELECT 1", signal), null);
  mocked.mock.mockImplementation(async () => Response.json({ error: "Read only" }, { status: 400 }));
  await assert.rejects(queryCampusSql("cuhk", "SELECT 1", signal), /Read only/);
  mocked.mock.mockImplementation(async () => Response.json({ error: "Timed out" }, { status: 504 }));
  await assert.rejects(queryCampusSql("cuhk", "SELECT 1", signal), /Timed out/);
  mocked.mock.mockImplementation(async () => Response.json({ columns: ["id"], rows: [["cuhk"]], rowCount: 1 }));
  assert.deepEqual((await queryCampusSql("cuhk", "SELECT 1", signal)).rows, [["cuhk"]]);
});

test("a missing campus snapshot triggers fallback but misspelled table names remain SQL errors", async t => {
  const unseeded = {
    CAMPUS_SQL: {
      prepare: () => ({
        async raw() {
          throw new Error("D1_ERROR: no such table: cuhk_buildings: SQLITE_ERROR");
        },
      }),
    },
  };
  const fromWorker = t.mock.method(globalThis, "fetch", (_, options) =>
    worker.fetch(new Request("https://johnny-co.tech/api/sql", options), unseeded));
  const signal = new AbortController().signal;
  assert.equal(await queryCampusSql("cuhk", "SELECT id FROM buildings", signal), null);

  fromWorker.mock.mockImplementation((_, options) =>
    worker.fetch(new Request("https://johnny-co.tech/api/sql", options), env));
  for (const table of ["cuhk_buildings_typo", '"cuhk_buildings typo"']) {
    await assert.rejects(queryCampusSql("cuhk", `SELECT id FROM ${table}`, signal), /SQLite could not run the query/);
  }
});
