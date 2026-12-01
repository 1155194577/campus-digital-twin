import { projectPlace, stationFor, transitPlacesFor } from "./campus-places.ts";
import { cuhkBuildingRegion, cuhkRegions, type CuhkRegion } from "./cuhk-regions.ts";
import type { Campus, Feature, Point } from "./types";
import type { PrintBounds } from "./campus-stl.ts";

export const printerLine = "The Creality K1C in the CUHK Library has a 220 × 220 × 250 mm build volume, so campus models are resized to fit and checked for printable detail before download.";

export const collegeAliases: Record<Exclude<CuhkRegion, "non-college">, string[]> = {
  "chung-chi": ["Chung Chi College", "崇基學院", "崇基"],
  "new-asia": ["New Asia College", "New Asia", "新亞書院", "新亞"],
  united: ["United College", "聯合書院", "聯合"],
  shaw: ["Shaw College", "逸夫書院", "逸夫"],
  morningside: ["Morningside College", "晨興書院", "晨興"],
  "sh-ho": ["S.H. Ho College", "善衡書院", "善衡"],
  "cw-chu": ["CW Chu College", "C. W. Chu College", "敬文書院", "敬文"],
  "wu-yee-sun": ["Wu Yee Sun College", "伍宜孫書院", "伍宜孫"],
  "lee-woo-sing": ["Lee Woo Sing College", "和聲書院", "和聲"],
};

export type PrintRequest = {
  label: string;
  summary: string;
  bounds: PrintBounds;
};

const margin = (bounds: PrintBounds, amount: number): PrintBounds => ({
  minX: bounds.minX - amount,
  minZ: bounds.minZ - amount,
  maxX: bounds.maxX + amount,
  maxZ: bounds.maxZ + amount,
});

const boundsOf = (points: Point[]): PrintBounds => {
  const xs = points.map(([x]) => x);
  const zs = points.map(([, z]) => z);
  return { minX: Math.min(...xs), minZ: Math.min(...zs), maxX: Math.max(...xs), maxZ: Math.max(...zs) };
};

function regionBounds(campus: Campus, region: Exclude<CuhkRegion, "non-college">): PrintBounds | null {
  const buildings = campus.features.filter(feature =>
    feature.kind === "building" && cuhkBuildingRegion(feature) === region);
  if (!buildings.length) return null;
  return margin(boundsOf(buildings.flatMap(feature => feature.points)), 15);
}

function normalize(value: string) {
  return value.normalize("NFKC").toLowerCase().replace(/[·，。！？,!.?'"'""()（）]/g, " ").replace(/\s+/g, " ").trim();
}

function affirmativeClauses(text: string) {
  const prompt = text.normalize("NFKC");
  const clauses: string[] = [];
  let start = 0;
  let excludedFrom: number | undefined;
  let excludesObject = false;
  const markers = /(\b(?:instead\s+of|rather\s+than)\b|除了)|(\b(?:do\s+)?not\b(?!\s+only\b)|不要)|(\bbut\b|而是|而要|但是?|以外|之外)|\b(?:(?:3d\s+)?print|make|model(?!\s+of\b))\b|打印|列印/gi;
  for (const match of prompt.matchAll(markers)) {
    const [marker, objectExclusion, prohibition, contrast] = match;
    const end = match.index + marker.length;
    if (objectExclusion || prohibition) {
      if (excludedFrom === undefined) clauses.push(prompt.slice(start, match.index));
      excludedFrom = end;
      excludesObject = Boolean(objectExclusion);
    } else if (excludedFrom !== undefined) {
      const beforeRequest = prompt.slice(excludedFrom, match.index);
      if (contrast || /[,.。]\s*(?:please\s+)?$/i.test(beforeRequest) || (excludesObject && beforeRequest.trim())) {
        start = end;
        excludedFrom = undefined;
      }
      excludesObject = false;
    }
  }
  if (excludedFrom === undefined) clauses.push(prompt.slice(start));
  return clauses.map(normalize).filter(Boolean);
}

function matchLength(clauses: string[], names: string[]) {
  return names.reduce((longest, name) => {
    const normalized = normalize(name);
    return clauses.some(clause => clause.includes(normalized)) ? Math.max(longest, normalized.length) : longest;
  }, 0);
}

function matchingBuilding(campus: Campus, clauses: string[]) {
  let best: { feature: Feature; length: number } | undefined;
  for (const feature of campus.features) {
    if (feature.kind !== "building" || !feature.name) continue;
    const length = matchLength(clauses, [feature.name, feature.localName ?? ""]);
    if (length > (best?.length ?? 0)) best = { feature, length };
  }
  return best;
}

export function resolveRequest(text: string, campus: Campus): PrintRequest | null {
  const clauses = affirmativeClauses(text);
  if (!clauses.length) return null;
  let best: PrintRequest | null = null;
  let bestLength = 0;
  const station = stationFor("cuhk");
  for (const [region, aliases] of Object.entries(collegeAliases) as [Exclude<CuhkRegion, "non-college">, string[]][]) {
    const length = matchLength(clauses, aliases);
    if (length <= bestLength) continue;
    const bounds = regionBounds(campus, region);
    if (!bounds) continue;
    best = { label: cuhkRegions[region].name, summary: "college region", bounds };
    bestLength = length;
  }
  const stationLength = matchLength(clauses, ["University Station", "MTR University Station", "大學站", "港鐵大學站", "大學附近"]);
  if (station && stationLength > bestLength) {
    const [x, z] = projectPlace(station, campus.center);
    best = {
      label: "University Station",
      summary: "area within 250 m of the station",
      bounds: margin({ minX: x, minZ: z, maxX: x, maxZ: z }, 250),
    };
    bestLength = stationLength;
  }
  const match = matchingBuilding(campus, clauses);
  if (match && match.length > bestLength) {
    const building = match.feature;
    const nearby = clauses.some(clause => /\b(?:nearby|around|near|surrounding)\b|附近|周邊|周边|一帶|一带/.test(clause));
    return {
      label: building.name,
      summary: nearby ? "area within 150 m of the building" : "building and its immediate surroundings",
      bounds: margin(boundsOf(building.points), nearby ? 150 : 40),
    };
  }
  return best;
}

export function suggestions() {
  return [
    ...Object.values(cuhkRegions).filter(region => region.name !== "Non-college").map(region => region.name),
    stationFor("cuhk")?.name ?? "",
    transitPlacesFor("cuhk").length ? "the area around any named building" : "",
  ].filter(Boolean);
}

export function helpReply() {
  return `I can turn a part of the CUHK campus into a printable STL. Ask for a college (${suggestions().slice(0, 9).join(", ")}), University Station, or any named building — "around" widens the selection to its neighbourhood. ${printerLine}`;
}
