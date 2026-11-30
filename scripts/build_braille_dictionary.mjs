/**
 * Build the English → Chinese → braille dictionary for the campus twin.
 *
 * Usage: node scripts/build_braille_dictionary.mjs [output.json]
 *
 * Every entry maps an English term to its Traditional Chinese name and to a
 * braille transcription, so a reader can audit exactly how each cell was
 * derived:
 *
 *   - Braille is **uncontracted UEB (grade 1)** of the `en` field, produced by
 *     the `transcribe()` function below — the single implementation shared
 *     with the audit test (`scripts/braille-dictionary.test.mjs`).
 *   - Capital letters are prefixed with the capital sign (dot 6, ⠠), digits
 *     with the numeric sign (dots 3-4-5-6, ⠼) followed by letters a–j, and
 *     punctuation uses the UEB signs (apostrophe dot 3, comma dot 2, period
 *     dots 2-5-6, hyphen dots 3-6).
 *   - Chinese is **not** transcribed to braille: Chinese braille (粵語點字 or
 *     Current Mandarin braille) is syllable-based and cannot be derived
 *     character-by-character in an auditable way. The `zh` field is carried
 *     for visual reference; the `en` field and its braille carry the label.
 *   - Building entries come from the OpenStreetMap snapshot
 *     (`public/data/cuhk.json`, ODbL) filtered to the New Asia College
 *     region, matching the printed NA College sheet. Footprints that are
 *     unnamed in OSM are excluded and counted in `audit.unnamedBuildings`.
 *
 * The output is deterministic apart from `fetchedAt`; the test re-derives the
 * whole file and compares every other field.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const LETTER_DOTS = {
  a: 1, b: 3, c: 9, d: 25, e: 17, f: 11, g: 27, h: 19, i: 10, j: 26,
  k: 5, l: 7, m: 13, n: 29, o: 21, p: 15, q: 31, r: 23, s: 14, t: 30,
  u: 37, v: 39, w: 58, x: 45, y: 61, z: 53,
};
const DIGIT_DOTS = { "1": 1, "2": 3, "3": 9, "4": 25, "5": 17, "6": 11, "7": 27, "8": 19, "9": 10, "0": 26 };
const PUNCTUATION_DOTS = { "'": 4, ",": 2, ".": 50, "-": 36 };
const CAPITAL_SIGN = 32;
const NUMBER_SIGN = 60;
const GRADE_1_SIGN = 48;

const encode = dots => String.fromCharCode(0x2800 + dots);

export function transcribe(input) {
  let out = "";
  let inNumber = false;
  for (let i = 0; i < input.length; i++) {
    const raw = input[i];
    const lower = raw.toLowerCase();
    if (/^[a-z]$/.test(lower)) {
      if (inNumber && raw === lower && /[a-j]/.test(lower)) out += encode(GRADE_1_SIGN);
      inNumber = false;
      out += `${raw !== lower ? encode(CAPITAL_SIGN) : ""}${encode(LETTER_DOTS[lower])}`;
    } else if (Object.hasOwn(DIGIT_DOTS, raw) || (raw === "." && /[0-9]/.test(input[i + 1] ?? ""))) {
      if (!inNumber) {
        out += encode(NUMBER_SIGN);
        inNumber = true;
      }
      out += encode(raw === "." ? PUNCTUATION_DOTS[raw] : DIGIT_DOTS[raw]);
    } else if (Object.hasOwn(PUNCTUATION_DOTS, raw)) {
      inNumber = inNumber && (raw === "." || raw === ",");
      out += encode(PUNCTUATION_DOTS[raw]);
    } else if (raw === " ") {
      inNumber = false;
      out += raw;
    } else {
      throw new Error(`Unsupported character in braille label: ${JSON.stringify(raw)}`);
    }
  }
  return out;
}

const VOCABULARY = [
  ["place", "New Asia College", "新亞書院"],
  ["facility", "Student hostel", "宿舍"],
  ["facility", "Library", "圖書館"],
  ["facility", "Building", "建築"],
  ["device", "Lift", "升降機"],
  ["device", "Escalator", "扶手電梯"],
  ["device", "Moving walkway", "自動行人道"],
  ["device", "Accessible toilet", "暢通無阻洗手間"],
  ["device", "Accessible entrance", "無障礙入口"],
  ["device", "Tactile crossing", "觸覺過路處"],
  ["device", "Bus stop", "巴士站"],
  ["term", "North", "北"],
  ["term", "Metres", "米"],
];

const FACILITY_BY_CATEGORY = { dormitory: "Student hostel", library: "Library" };
const FRIENDSHIP_LODGE_ID = "way/134408693";
const STAFF_QUARTERS_SOURCE = "https://www.na.cuhk.edu.hk/staff/staff-quarters-and-visiting-scholar-flats/";
const OSM_SOURCE = "public/data/cuhk.json (OpenStreetMap snapshot, ODbL)";

function slug(value) {
  return value.normalize("NFKD").toLowerCase().replace(/[''.]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

export function buildDictionary(campus) {
  const buildings = campus.features
    .filter(feature => feature.kind === "building" && feature.category !== "plaza" && feature.name && feature.localName)
    .filter(feature => isNaCollege(feature))
    .sort((a, b) => a.name.localeCompare(b.name));
  const entries = [
    ...VOCABULARY.map(([category, en, zh]) => ({
      id: `${category}/${slug(en)}`,
      category,
      en,
      zh,
      braille: transcribe(en),
      source: "Campus Atlas app vocabulary",
    })),
    ...buildings.map(feature => ({
      id: `building/${slug(feature.name)}`,
      category: "building",
      en: feature.name,
      zh: feature.localName,
      braille: transcribe(feature.name),
      facility: feature.id === FRIENDSHIP_LODGE_ID ? "Staff quarters" : FACILITY_BY_CATEGORY[feature.category] ?? "Building",
      osmId: feature.id,
      source: feature.id === FRIENDSHIP_LODGE_ID ? `${OSM_SOURCE}; facility: ${STAFF_QUARTERS_SOURCE}` : OSM_SOURCE,
    })),
  ];
  return {
    id: "braille-dictionary",
    fetchedAt: new Date().toISOString(),
    system: {
      code: "UEB1",
      name: "Unified English Braille, uncontracted (grade 1)",
      rules: [
        "Letters transcribed one cell per character from the en field.",
        "Capital letters prefixed with the capital sign (dot 6).",
        "Numbers start with the numeric sign (dots 3-4-5-6), with letters a-j for 1-9,0. Commas and periods do not end numeric mode.",
        "A lowercase a-j immediately after a digit, comma or period in numeric mode requires the grade 1 sign (dots 5-6).",
        "Punctuation: apostrophe dot 3, comma dot 2, period dots 2-5-6, hyphen dots 3-6.",
        "Chinese characters are not transcribed; braille carries the English term (see audit.chinesePolicy).",
      ],
    },
    audit: {
      generator: "scripts/build_braille_dictionary.mjs",
      test: "scripts/braille-dictionary.test.mjs re-derives this file and compares every field except fetchedAt",
      chinesePolicy: "Chinese braille (粵語點字/Current Mandarin braille) is syllable-based and not derivable character-by-character, so zh is provided for visual reference only and braille transcribes en.",
      sources: ["public/data/cuhk.json (OpenStreetMap, ODbL)", "Campus Atlas app vocabulary", STAFF_QUARTERS_SOURCE],
      unnamedBuildings: campus.features.filter(f => f.kind === "building" && !f.name && isNaCollege(f)).length,
      entryCount: entries.length,
    },
    entries,
  };
}

// New Asia College membership matches the printed sheet's region: the
// hand-drawn college polygon (WGS84 longitude, latitude) from the campus
// region definitions. Features carry a representative lat/lon in the snapshot.
const NA_POLYGON = [
  [114.20772, 22.42107], [114.20833, 22.42012], [114.20867, 22.42012],
  [114.20876, 22.42065], [114.20985, 22.42078], [114.2109, 22.42102],
  [114.21094, 22.42182], [114.20905, 22.42213], [114.20779, 22.42185],
];

function isNaCollege(feature) {
  const lon = feature.lon, lat = feature.lat;
  if (typeof lon !== "number" || typeof lat !== "number") return false;
  let inside = false;
  for (let i = 0, j = NA_POLYGON.length - 1; i < NA_POLYGON.length; j = i++) {
    const [x1, y1] = NA_POLYGON[i], [x2, y2] = NA_POLYGON[j];
    if ((y1 > lat) !== (y2 > lat) && lon < x1 + (x2 - x1) * (lat - y1) / (y2 - y1)) inside = !inside;
  }
  return inside;
}

const here = dirname(fileURLToPath(import.meta.url));
const output = process.argv[2] ?? join(here, "..", "public", "data", "braille-dictionary.json");

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const campus = JSON.parse(readFileSync(join(here, "..", "public", "data", "cuhk.json"), "utf8"));
  const dictionary = buildDictionary(campus);
  writeFileSync(output, JSON.stringify(dictionary, null, 2) + "\n", "utf8");
  console.log(`wrote ${output} (${dictionary.entries.length} entries)`);
}
