import { existsSync, readFileSync } from "node:fs";
import { createCampusDb } from "../lib/campus-sql.ts";
import { combinedCampusId, combinedSourceIds, combineCampuses } from "../lib/combined-campus.ts";
import { enrichCampusBuildings } from "../lib/csw-buildings.ts";
import { sqlCampusIds, sqlTables } from "../lib/sql-query.ts";

function snapshot(name) {
  return JSON.parse(readFileSync(new URL(`../public/data/${name}.json`, import.meta.url), "utf8"));
}

function optionalSnapshot(name) {
  return existsSync(new URL(`../public/data/${name}.json`, import.meta.url)) ? snapshot(name) : null;
}

function literal(value) {
  if (value === null) return "NULL";
  if (typeof value === "number") return String(value);
  if (typeof value === "string") return `'${value.replaceAll("'", "''")}'`;
  return `X'${Buffer.from(value).toString("hex")}'`;
}

const { companies } = snapshot("hkstp-companies");

for (const id of sqlCampusIds) {
  const campus = id === combinedCampusId ? combineCampuses(combinedSourceIds.map(snapshot)) : snapshot(id);
  const db = await createCampusDb({
    campus: enrichCampusBuildings(campus, snapshot(`${id}-buildings`)),
    food: optionalSnapshot(`${id}-food`)?.places,
    stops: optionalSnapshot(`${id}-bus`)?.stops,
    devices: optionalSnapshot(`${id}-accessibility`)?.devices,
    pedestrianGraph: optionalSnapshot(`${id}-pedestrian-graph`),
    companies,
  });
  try {
    for (const table of sqlTables) {
      const [[schema]] = db.exec("SELECT sql FROM sqlite_schema WHERE name = ?", [table])[0].values;
      console.log(`${schema
        .replace(`CREATE TABLE ${table}`, `CREATE TABLE IF NOT EXISTS ${id}_${table}`)
        .replace(/REFERENCES (\w+)/g, (_, parent) => `REFERENCES ${id}_${parent}`)};`);
    }
    for (const table of [...sqlTables].reverse()) console.log(`DELETE FROM ${id}_${table};`);
    for (const table of sqlTables) {
      const rows = db.exec(`SELECT * FROM ${table}`)[0]?.values ?? [];
      for (let i = 0; i < rows.length; i += 100) {
        const values = rows.slice(i, i + 100).map(row => `(${row.map(literal).join(",")})`);
        console.log(`INSERT INTO ${id}_${table} VALUES ${values.join(",")};`);
      }
    }
  } finally {
    db.close();
  }
}
