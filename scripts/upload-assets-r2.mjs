import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const assetTypes = JSON.parse(readFileSync(new URL("../lib/r2-asset-types.json", import.meta.url), "utf8"));

const [mode, ...extra] = process.argv.slice(2);
if (!["--local", "--remote", "--dry-run"].includes(mode) || extra.length) {
  console.error("Usage: node scripts/upload-assets-r2.mjs --local | --remote | --dry-run");
  process.exit(1);
}

const root = new URL("../", import.meta.url);
const data = new URL("public/data/", root);
for (const entry of readdirSync(data, { withFileTypes: true })) {
  const name = entry.name;
  const type = Object.entries(assetTypes).find(([suffix]) => name.endsWith(suffix))?.[1];
  if (!entry.isFile() || !type) continue;
  const key = `campus-digital-twin-assets/data/${name}`;
  if (mode === "--dry-run") {
    console.log(`${key}\t${type}`);
    continue;
  }
  const disposition = name.endsWith(".laz") ? ["--content-disposition", `attachment; filename="${name}"`] : [];
  const { error, status } = spawnSync("npx", [
    "--yes", "wrangler@4.167.0", "r2", "object", "put", key, mode,
    "--file", fileURLToPath(new URL(name, data)), "--content-type", type,
    "--cache-control", "public, max-age=3600", ...disposition,
  ], { cwd: root, stdio: "inherit" });
  if (error) throw error;
  if (status !== 0) process.exit(status ?? 1);
}
