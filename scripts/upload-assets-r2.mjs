import { spawnSync } from "node:child_process";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { assetFiles } from "./r2-asset-files.mjs";

const [mode, ...paths] = process.argv.slice(2);
if (!["--local", "--remote", "--dry-run"].includes(mode)) {
  console.error("Usage: node scripts/upload-assets-r2.mjs --local | --remote | --dry-run [asset paths...]");
  process.exit(1);
}

const root = new URL("../", import.meta.url);
const publicDir = new URL("public/", root);
const assets = new Map(assetFiles(publicDir));
for (const path of paths) {
  if (!assets.has(path)) throw new Error(`Not an R2 asset: ${path}`);
}
for (const [path, type] of assets) {
  if (paths.length && !paths.includes(path)) continue;
  const key = `campus-digital-twin-assets/${path}`;
  if (mode === "--dry-run") {
    console.log(`${key}\t${type}`);
    continue;
  }
  const disposition = path.endsWith(".laz") ? ["--content-disposition", `attachment; filename="${basename(path)}"`] : [];
  const { error, status } = spawnSync("npx", [
    "--yes", "wrangler@4.167.0", "r2", "object", "put", key, mode,
    "--file", fileURLToPath(new URL(path, publicDir)), "--content-type", type,
    "--cache-control", "public, max-age=3600", ...disposition,
  ], { cwd: root, stdio: "inherit" });
  if (error) throw error;
  if (status !== 0) process.exit(status ?? 1);
}
