import { readdirSync, readFileSync, rmSync } from "node:fs";

const assetTypes = JSON.parse(readFileSync(new URL("../lib/r2-asset-types.json", import.meta.url), "utf8"));

const target = process.argv[2];
if (target !== "vercel" && target !== "cloudflare") throw new Error("Expected vercel or cloudflare.");
if (target === "cloudflare" || process.env.VERCEL === "1") {
  const data = new URL(target === "vercel" ? "../public/data/" : "../out/data/", import.meta.url);
  for (const entry of readdirSync(data, { withFileTypes: true })) {
    if (entry.isFile() && Object.keys(assetTypes).some(suffix => entry.name.endsWith(suffix))) {
      rmSync(new URL(entry.name, data));
    }
  }
}
