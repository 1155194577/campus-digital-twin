import type { SqlValue } from "sql.js";

export type SqlQueryResult = {
  columns: string[];
  rows: SqlValue[][];
  rowCount: number;
  truncated: boolean;
  ms: number;
};

export const SQL_ROW_LIMIT = 500;
export const sqlCampusIds = ["hkstp", "cuhk", "csw", "combined"] as const;
export type SqlCampusId = (typeof sqlCampusIds)[number];
export const sqlTables = [
  "campus", "buildings", "food_places", "bus_stops", "accessibility_devices",
  "hkstp_companies", "pedestrian_nodes", "pedestrian_edges",
] as const;

export function readOnlySql(sql: string) {
  if (sql.includes("\0")) throw new Error("SQL must not contain NUL characters.");
  let code = "";
  let separators = 0;
  let depth = 0;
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
      if (char === "(") depth++;
      if (char === ")" && --depth < 0) throw new Error("Unbalanced parentheses in SQL query.");
      code += char;
      index++;
    }
  }
  code = code.trim();
  if (!code) throw new Error("Enter a SQL query.");
  if (depth) throw new Error("Unbalanced parentheses in SQL query.");
  if (separators > (code.endsWith(";") ? 1 : 0)) throw new Error("Only a single statement is allowed.");
  if (!/^(select|with)\b/i.test(code)) throw new Error("Read-only portal: queries must start with SELECT or WITH.");
  return code.replace(/;$/, "");
}
