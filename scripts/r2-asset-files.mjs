import { readdirSync, readFileSync } from "node:fs";

const { dataSuffixes, exactPaths } = JSON.parse(readFileSync(new URL("../lib/r2-asset-types.json", import.meta.url), "utf8"));

export function assetFiles(root) {
  const files = Object.entries(exactPaths);
  for (const entry of readdirSync(new URL("data/", root), { withFileTypes: true })) {
    const type = Object.entries(dataSuffixes).find(([suffix]) => entry.name.endsWith(suffix))?.[1];
    if (entry.isFile() && type) files.push([`data/${entry.name}`, type]);
  }
  return files;
}
