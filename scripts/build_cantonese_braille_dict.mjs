import { createRequire } from "node:module";
import { gunzipSync } from "node:zlib";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseJyutping } from "../lib/cantonese-braille.ts";

// Build the Chinese character -> Jyutping dictionary used by the Cantonese
// braille translator (app/braille). Readings come from to-jyutping
// (BSD-2-Clause, Cantonese Computational Linguistics Infrastructure
// Development Workgroup), fetched at generation time and reduced to one
// first-choice reading per character, so the committed file is a compact,
// auditable snapshot rather than a vendored package.

const TO_JYUTPING_VERSION = "3.1.1";
const TO_JYUTPING_URL = `https://registry.npmjs.org/to-jyutping/-/to-jyutping-${TO_JYUTPING_VERSION}.tgz`;

const CHAR_RANGES = [
  [0x3007, 0x3007],
  [0x3400, 0x4dbf],
  [0x4e00, 0x9fff],
  [0xf900, 0xfaff],
  [0x20000, 0x323af],
];

function extractTarballEntry(tgzBuffer, entryPath) {
  const tar = gunzipSync(tgzBuffer);
  let offset = 0;
  while (offset + 512 <= tar.length) {
    const name = tar.toString("utf8", offset, offset + 100).replace(/\0.*$/, "");
    const size = parseInt(tar.toString("utf8", offset + 124, offset + 136).replace(/\0.*$/, "").trim() || "0", 8);
    const type = tar.toString("utf8", offset + 156, offset + 157);
    const dataStart = offset + 512;
    if (name === entryPath && type === "0") {
      return tar.subarray(dataStart, dataStart + size);
    }
    offset = dataStart + Math.ceil(size / 512) * 512;
  }
  throw new Error(`Entry ${entryPath} not found in tarball`);
}

async function loadToJyutping() {
  const response = await fetch(TO_JYUTPING_URL);
  if (!response.ok) throw new Error(`Failed to download ${TO_JYUTPING_URL}: ${response.status}`);
  const tgz = Buffer.from(await response.arrayBuffer());
  const entry = extractTarballEntry(tgz, `package/dist/index.cjs`);
  const dir = mkdtempSync(join(tmpdir(), "to-jyutping-"));
  writeFileSync(join(dir, "index.cjs"), entry);
  const require = createRequire(import.meta.url);
  try {
    return require(join(dir, "index.cjs")).default;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const toJyutping = await loadToJyutping();
const readings = {};
let skipped = 0;
for (const [start, end] of CHAR_RANGES) {
  for (let code = start; code <= end; code++) {
    const char = String.fromCodePoint(code);
    const entry = toJyutping.getJyutpingList(char);
    const reading = entry?.[0]?.[1];
    if (!reading) continue;
    const first = reading.split(" ")[0];
    if (!parseJyutping(first)) {
      skipped++;
      continue;
    }
    readings[char] = first;
  }
}

const chars = Object.keys(readings).sort((a, b) => a.codePointAt(0) - b.codePointAt(0));
const output = {
  meta: {
    id: "cantonese-jyutping",
    name: "Chinese character -> Jyutping readings for the Cantonese braille translator",
    source: `to-jyutping@${TO_JYUTPING_VERSION}`,
    sourceUrl: "https://www.npmjs.com/package/to-jyutping",
    sourceLicense: "BSD-2-Clause, (c) 2024 Cantonese Computational Linguistics Infrastructure Development Workgroup",
    generator: "scripts/build_cantonese_braille_dict.mjs",
    policy: "First-choice reading per character from the to-jyutping trie; readings that do not parse as LSHK Jyutping are dropped.",
    count: chars.length,
    skippedUnparseable: skipped,
  },
  readings: Object.fromEntries(chars.map(char => [char, readings[char]])),
};

const outputArg = process.argv[2];
const outputPath = outputArg
  ? (outputArg.startsWith("/") ? outputArg : join(process.cwd(), outputArg))
  : new URL("../public/data/cantonese-jyutping.json", import.meta.url).pathname;
if (outputArg) mkdirSync(join(outputPath, ".."), { recursive: true });
writeFileSync(outputPath, JSON.stringify(output, null, 1) + "\n");
console.log(`Wrote ${chars.length} readings (${skipped} skipped) to ${outputPath}`);
