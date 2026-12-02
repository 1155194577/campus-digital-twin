import type { Feature, Point } from "./types";

type TransitPoint = Pick<Feature, "id" | "name" | "localName" | "lat" | "lon">;
type StationExit = TransitPoint & { kind: "exit"; exit: string; localName: string; source: typeof railwayEntranceAttribution };
export type TransitPlace = (TransitPoint & { kind: "station"; line?: string; map?: string }) | StationExit;

export type CampusPlace = Feature | TransitPlace;

export const cuhkCampusMap = "https://www.cuhk.edu.hk/english/campus/cuhk-campus-map.html";
export const universityStationMap = "https://www.mtr.com.hk/archive/en/services/maps/uni.pdf";
export const railwayEntranceSource = "https://portal.csdi.gov.hk/geoportal/?datasetId=landsd_rcd_1637223748322_25497";
const railwayEntranceAttribution = {
  attribution: "iB1000 Digital Topographic Map (RailwayEntrance), CSDI Portal, Lands Department, Government of the Hong Kong SAR. © Government of the Hong Kong SAR and the relevant organisations.",
  url: railwayEntranceSource,
  terms: "https://portal.csdi.gov.hk/csdi-webpage/doc/TNC",
};
export const universityStation: TransitPlace = {
  id: "node/5098496689",
  kind: "station",
  name: "University Station",
  localName: "大學站",
  line: "East Rail line",
  map: universityStationMap,
  lat: 22.4135688,
  lon: 114.2101033,
};

export const universityExits = ([
  ["A", "1810002251", 22.4137252, 114.2099297],
  ["B", "1810000968", 22.4133626, 114.2103080],
  ["C", "1810002271", 22.4140864, 114.2100451],
  ["D", "1810002250", 22.4150981, 114.2107300],
] as const).map(([exit, id, lat, lon]): StationExit => ({
  id: `landsd/${id}`,
  kind: "exit",
  exit,
  name: `University Station Exit ${exit}`,
  localName: `大學站 ${exit} 出口`,
  lat,
  lon,
  source: railwayEntranceAttribution,
}));

export const cswStations: TransitPlace[] = ([
  ["Cheung Sha Wan", "長沙灣", "node/2544686378", 22.3355066, 114.1561596, "csw"],
  ["Lai Chi Kok", "荔枝角", "node/12596366142", 22.3373962, 114.1484136, "lck"],
  ["Mei Foo", "美孚", "node/13050511451", 22.3379273, 114.1391803, "mef"],
] as const).map(([name, local, id, lat, lon, code]): TransitPlace => ({
  id,
  kind: "station",
  name: `${name} Station`,
  localName: `${local}站`,
  line: "Tsuen Wan line",
  map: `https://www.mtr.com.hk/archive/en/services/maps/${code}.pdf`,
  lat,
  lon,
}));

export const cswExits: StationExit[] = ([
  ["Mei Foo", "美孚", "A", "1100806245", 22.3366754, 114.1402562],
  ["Mei Foo", "美孚", "B", "1100806244", 22.3376820, 114.1398524],
  ["Mei Foo", "美孚", "C1", "1100806242", 22.3383813, 114.1383482],
  ["Mei Foo", "美孚", "C2", "1100806243", 22.3382066, 114.1387099],
  ["Mei Foo", "美孚", "D", "1100484785", 22.3379415, 114.1377216],
  ["Mei Foo", "美孚", "F", "1100484786", 22.3385444, 114.1368212],
  ["Mei Foo", "美孚", "G", "1100484784", 22.3396752, 114.1364566],
  ["Lai Chi Kok", "荔枝角", "A", "1810000468", 22.3373261, 114.1489147],
  ["Lai Chi Kok", "荔枝角", "B1", "1100806246", 22.3377804, 114.1490637],
  ["Lai Chi Kok", "荔枝角", "B2", "1100806247", 22.3375446, 114.1483756],
  ["Lai Chi Kok", "荔枝角", "C", "1100806248", 22.3370051, 114.1468065],
  ["Lai Chi Kok", "荔枝角", "D1", "1810001669", 22.3363989, 114.1481491],
  ["Lai Chi Kok", "荔枝角", "D2", "1810001670", 22.3362323, 114.1482104],
  ["Lai Chi Kok", "荔枝角", "D4", "1810001649", 22.3354941, 114.1493176],
  ["Cheung Sha Wan", "長沙灣", "A1", "1101637191", 22.3343127, 114.1572223],
  ["Cheung Sha Wan", "長沙灣", "A2", "1100806252", 22.3349060, 114.1577764],
  ["Cheung Sha Wan", "長沙灣", "A3", "1100806253", 22.3348967, 114.1571748],
  ["Cheung Sha Wan", "長沙灣", "B", "1100806250", 22.3357607, 114.1553911],
  ["Cheung Sha Wan", "長沙灣", "C1", "1100806251", 22.3356034, 114.1564845],
  ["Cheung Sha Wan", "長沙灣", "C2", "1100806249", 22.3364864, 114.1551189],
] as const).map(([station, local, exit, id, lat, lon]): StationExit => ({
  id: `landsd/${id}`,
  kind: "exit",
  exit,
  name: `${station} Station Exit ${exit}`,
  localName: `${local}站 ${exit} 出口`,
  lat,
  lon,
  source: railwayEntranceAttribution,
}));

const transitPlacesByCampus: Record<string, TransitPlace[]> = {
  cuhk: [universityStation, ...universityExits],
  csw: [...cswStations, ...cswExits],
};

export function transitPlacesFor(campusId: string): TransitPlace[] {
  return transitPlacesByCampus[campusId] ?? [];
}

export function stationFor(campusId: string): TransitPlace | undefined {
  return transitPlacesFor(campusId).find(place => place.kind === "station");
}

// Teaching abbreviations and grid references from the official CUHK Campus Map.
const cuhkAliases: Record<string, string[]> = {
  "relation/1806438/134409112": ["LSB", "H24"],
  "way/107139030": ["RRS", "H9"],
  "way/134410449": ["H3"],
  "way/134410450": ["SC", "H10"],
  "way/135156233": ["ELB", "C1"],
  "way/188010216": ["LSK", "H23a"],
  "way/201907981": ["YIA", "C39a"],
};

export function placeAliases(campusId: string, place: CampusPlace) {
  if (place.kind === "station") {
    if (campusId === "cuhk") return ["MTR", "MTR University Station", "University MTR", "港鐵大學站", "UNI"];
    const short = place.name.replace(/ Station$/, "");
    return ["MTR", `MTR ${short} Station`, `MTR ${short}`, short];
  }
  if (place.kind === "exit") return [
    `Exit ${place.exit}`,
    `Entrance ${place.exit}`,
    `MTR Exit ${place.exit}`,
    `MTR ${place.name}`,
    `${place.exit}出口`,
    `${place.exit} 出口`,
    place.localName.replaceAll(" ", ""),
  ];
  if (campusId === "csw" && place.kind === "building") return place.nameAliases ?? [];
  if (campusId !== "cuhk") return [];
  return cuhkAliases[place.id] ?? [];
}

function normalize(value: string) {
  return value.normalize("NFKD").toLowerCase().replace(/[\p{M}'‘’ʼ.]/gu, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function isIdentifier(token: string) {
  return /^(?:[a-z]|\p{N}+)$/u.test(token);
}

const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}]/u.source;
const latinOrNumber = /[\p{Script=Latin}\p{N}]/u.source;
const cjkToLatinOrNumber = new RegExp(`(${cjk})(${latinOrNumber})`, "gu");
const latinOrNumberToCjk = new RegExp(`(${latinOrNumber})(${cjk})`, "gu");

function separateCjkIdentifiers(value: string) {
  return value.replace(cjkToLatinOrNumber, "$1 $2").replace(latinOrNumberToCjk, "$1 $2");
}

export function searchPlaces(places: CampusPlace[], campusId: string, query: string) {
  const term = normalize(query);
  if (!term) return places;
  const buildingTerm = campusId === "csw" ? separateCjkIdentifiers(term) : term;
  const tokens = buildingTerm.split(" ");
  const buildingPhrase = `${isIdentifier(tokens[0]) ? " " : ""}${buildingTerm}${isIdentifier(tokens[tokens.length - 1]) ? " " : ""}`;
  return places.flatMap(place => {
    const cswBuilding = campusId === "csw" && place.kind === "building";
    const normalizeLabel = cswBuilding ? (value: string) => separateCjkIdentifiers(normalize(value)) : normalize;
    const names = [place.name, place.localName ?? ""].map(normalizeLabel);
    const aliases = placeAliases(campusId, place).map(normalizeLabel);
    const labels = [...names, ...aliases];
    const exactTerm = cswBuilding ? buildingTerm : term;
    const exact = names.includes(exactTerm) ? 3 : aliases.includes(exactTerm) ? 2 : 0;
    const nameMatch = ` ${names.join(" ")} `.includes(cswBuilding ? buildingPhrase : term);
    const aliasMatch = cswBuilding && aliases.length > 0
      && tokens.every(token => labels.some(label => isIdentifier(token) ? label.split(" ").includes(token) : label.includes(token)));
    const rank = exact || (cswBuilding && nameMatch ? 1 : 0);
    return rank || nameMatch || aliasMatch ? [{ place, rank }] : [];
  }).sort((a, b) => b.rank - a.rank).map(({ place }) => place);
}

export function isTransitPlace(place: CampusPlace): place is TransitPlace {
  return place.kind === "station" || place.kind === "exit";
}

export function projectPlace(place: Pick<CampusPlace, "lat" | "lon">, [lat, lon]: Point): Point {
  return [(place.lon - lon) * 111320 * Math.cos(lat * Math.PI / 180), (lat - place.lat) * 111320];
}
