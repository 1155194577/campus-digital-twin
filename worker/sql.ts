import { readOnlySql, SQL_ROW_LIMIT, sqlCampusIds, sqlTables } from "../lib/sql-query.ts";
import { readBodyBytes } from "./request-body.ts";

export interface CampusDatabase {
  prepare(sql: string): { raw(options: { columnNames: true }): Promise<unknown[][]> };
}

const MAX_BODY = 8192;
const MAX_RESPONSE = 512 * 1024;
const TIMEOUT_MS = 4000;

function json(payload: unknown, status: number) {
  return Response.json(payload, { status, headers: { "Cache-Control": "no-store" } });
}

export async function handleSqlRequest(request: Request, db?: CampusDatabase) {
  if (request.method !== "POST") {
    return new Response(null, { status: 405, headers: { Allow: "POST" } });
  }
  if (!db) return json({ error: "The campus SQL database is unavailable." }, 503);
  if (request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return json({ error: "Use an application/json request." }, 415);
  }
  if (Number(request.headers.get("Content-Length")) > MAX_BODY) {
    return json({ error: "SQL request is too large." }, 413);
  }
  let payload: { campus?: unknown; sql?: unknown } | null;
  try {
    const body = await readBodyBytes(request, MAX_BODY);
    if (!body) return json({ error: "SQL request is too large." }, 413);
    payload = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return json({ error: "Malformed JSON request." }, 400);
  }
  const campus = sqlCampusIds.find(id => id === payload?.campus);
  if (!campus || typeof payload?.sql !== "string") return json({ error: "Choose a campus and enter a SQL query." }, 400);

  let sql: string;
  try {
    sql = readOnlySql(payload.sql);
  } catch (cause) {
    return json({ error: (cause as Error).message }, 400);
  }
  const aliases = sqlTables.map(table => `${table} AS (SELECT * FROM ${campus}_${table})`).join(", ");
  const statement = `WITH ${aliases} SELECT * FROM (\n${sql}\n) LIMIT ${SQL_ROW_LIMIT + 1}`;
  const started = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const raw = await Promise.race([
      db.prepare(statement).raw({ columnNames: true }),
      new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), TIMEOUT_MS); }),
    ]);
    if (!raw) return json({ error: "The query timed out. Try a more specific query." }, 504);
    const [columns = [], ...rows] = raw;
    const body = JSON.stringify({
      columns,
      rows: rows.slice(0, SQL_ROW_LIMIT),
      rowCount: rows.length,
      truncated: rows.length > SQL_ROW_LIMIT,
      ms: Date.now() - started,
    });
    if (new TextEncoder().encode(body).length > MAX_RESPONSE) return json({ error: "Query result is too large." }, 413);
    return new Response(body, { headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : "";
    const missingTable = /\bno such table:\s*([^\r\n]+?)(?=:\s*SQLITE_ERROR\b|$)/i.exec(message)?.[1].trim().toLowerCase();
    if (sqlTables.some(table => missingTable === `${campus}_${table}`)) {
      return json({ error: "The campus SQL database is unavailable." }, 503);
    }
    if (/SQLITE_ERROR|syntax error|no such (column|function|table)|ambiguous column/i.test(message)) {
      return json({ error: "SQLite could not run the query. Check the statement and table names." }, 400);
    }
    return json({ error: "The campus SQL database is unavailable." }, 503);
  } finally {
    clearTimeout(timer);
  }
}
