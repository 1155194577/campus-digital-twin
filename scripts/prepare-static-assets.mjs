import { rmSync } from "node:fs";
import { assetFiles } from "./r2-asset-files.mjs";

const target = process.argv[2];
if (target !== "vercel" && target !== "cloudflare") throw new Error("Expected vercel or cloudflare.");
if (target === "cloudflare" || process.env.VERCEL === "1") {
  const root = new URL(target === "vercel" ? "../public/" : "../out/", import.meta.url);
  for (const [path] of assetFiles(root)) {
    rmSync(new URL(path, root), { force: true });
  }
}
