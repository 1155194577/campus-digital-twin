import type { SqlQueryResult } from "./sql-query.ts";

export async function queryCampusSql(campus: string, sql: string, signal: AbortSignal): Promise<SqlQueryResult | null> {
  let response: Response;
  try {
    response = await fetch("/api/sql", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ campus, sql }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(6000)]),
    });
  } catch {
    signal.throwIfAborted();
    return null;
  }
  if ([404, 405, 502, 503].includes(response.status)) return null;
  const payload = await response.json().catch(() => null);
  if (!response.ok) throw new Error(payload?.error || "The SQL query could not be completed.");
  if (!Array.isArray(payload?.rows) || !Array.isArray(payload?.columns)) return null;
  return payload;
}
