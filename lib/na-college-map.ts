import type { Campus, Feature, Point } from "./types";
import { cuhkBuildingRegion } from "./cuhk-regions.ts";

export type NaFacility = "hostel" | "library" | "building";

export type NaMapBuilding = {
  feature: Feature;
  name: string;
  englishName: string;
  facility: NaFacility;
  index: number;
  centroid: Point;
};

export type NaMapArea = {
  buildings: NaMapBuilding[];
  bounds: { minX: number; minZ: number; maxX: number; maxZ: number };
  width: number;
  depth: number;
};

export const NA_PADDING_M = 30;

export type NaMapMarker = { id: string; kind?: string; lat: number; lon: number };

export type NaLandmark = {
  id: string;
  name: string;
  localName: string;
  lat: number;
  lon: number;
  note: string;
  noteLocal: string;
};

export const naLandmarks: NaLandmark[] = [{
  id: "way/230177223",
  name: "Pavilion of Harmony",
  localName: "合一亭",
  lat: 22.4215927,
  lon: 114.2099112,
  note: "Lookout between the Xuesi and Chih Hsing hostels. A glass pavilion stands beside a crescent-shaped pool with a tree at its centre; the still water merges with Tolo Harbour below, and the green ridge of Pat Sin Leng runs along the horizon across the water. On clear days the skyline of Shenzhen is visible in the haze.",
  noteLocal: "學思樓與知行樓之間的觀景點。玻璃亭旁是一彎新月形水池，池中植樹；靜水與吐露港連成一線，對岸八仙嶺山脊沿水平線伸展，天晴時更可遠眺深圳一帶的摩天樓。",
}];

export async function loadNaMarkers(url: string, key: "devices" | "stops" | "places", signal: AbortSignal): Promise<NaMapMarker[]> {
  try {
    const response = await fetch(url, { signal });
    if (!response.ok) return [];
    const markers = (await response.json())?.[key];
    if (!Array.isArray(markers)) return [];
    return markers.filter(marker => marker && typeof marker.id === "string" &&
      (key === "stops" || typeof marker.kind === "string") && Number.isFinite(marker.lat) && Number.isFinite(marker.lon));
  } catch {
    return [];
  }
}

export function facilityOf(feature: Feature): NaFacility {
  if (feature.category === "dormitory") return "hostel";
  if (feature.category === "library") return "library";
  return "building";
}

function centroidOf(points: Point[]): Point {
  return [
    points.reduce((sum, [x]) => sum + x, 0) / points.length,
    points.reduce((sum, [, z]) => sum + z, 0) / points.length,
  ];
}

export function naCollegeArea(campus: Campus): NaMapArea | null {
  const buildings: NaMapBuilding[] = campus.features
    .flatMap(feature => {
      if (feature.kind !== "building" || feature.category === "plaza" || cuhkBuildingRegion(feature) !== "new-asia") return [];
      const englishName = feature.name?.trim() || "";
      const name = feature.localName?.trim() || englishName;
      return name ? [{ feature, name, englishName, facility: facilityOf(feature), index: 0, centroid: centroidOf(feature.points) }] : [];
    })
    .sort((a, b) => {
      if (!a.englishName !== !b.englishName) return a.englishName ? -1 : 1;
      return (a.englishName || a.name).localeCompare(b.englishName || b.name);
    });
  buildings.forEach((building, position) => { building.index = position + 1; });
  if (!buildings.length) return null;
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (const { feature } of buildings) {
    for (const [x, z] of feature.points) {
      minX = Math.min(minX, x); minZ = Math.min(minZ, z);
      maxX = Math.max(maxX, x); maxZ = Math.max(maxZ, z);
    }
  }
  minX -= NA_PADDING_M; minZ -= NA_PADDING_M; maxX += NA_PADDING_M; maxZ += NA_PADDING_M;
  return {
    buildings,
    bounds: { minX, minZ, maxX, maxZ },
    width: maxX - minX,
    depth: maxZ - minZ,
  };
}

export function inNaArea(area: NaMapArea, x: number, z: number) {
  return x >= area.bounds.minX && x <= area.bounds.maxX && z >= area.bounds.minZ && z <= area.bounds.maxZ;
}

export function localFromLatLon(lat: number, lon: number, center: Point): Point {
  return [(lon - center[1]) * 111320 * Math.cos(center[0] * Math.PI / 180), (center[0] - lat) * 111320];
}

export function projectToArea(x: number, z: number, area: NaMapArea, width: number, height: number): Point {
  const scale = Math.min(width / area.width, height / area.depth);
  const offsetX = (width - area.width * scale) / 2;
  const offsetY = (height - area.depth * scale) / 2;
  return [(x - area.bounds.minX) * scale + offsetX, (z - area.bounds.minZ) * scale + offsetY];
}

export function placeNaBuildingLabels(area: NaMapArea, width: number, height: number) {
  const anchors = area.buildings.map(({ centroid }) => projectToArea(...centroid, area, width, height));
  const boxes: { x: number; y: number; halfWidth: number }[] = [];
  const offsets: Point[] = [[0, 0], [0, -13], [0, 13], [-15, 0], [15, 0], [-15, -13], [15, -13], [-15, 13], [15, 13]];
  return area.buildings.map((building, i) => {
    const { index, name } = building;
    const anchor = anchors[i];
    const halfWidth = Math.max((String(index).length + 1) * 2, name.length * 1.9) + 1;
    const candidates = offsets.map(([dx, dy]) => ({ x: anchor[0] + dx, y: anchor[1] + dy, halfWidth }));
    const label = candidates.find(({ x, y }) => (
      x - halfWidth >= 0 && x + halfWidth <= width && y >= 6 && y <= height - 8 &&
      boxes.every(box => Math.abs(box.x - x) >= box.halfWidth + halfWidth || Math.abs(box.y - y) >= 13) &&
      anchors.every(([ax, ay], j) => i === j || Math.abs(ax - x) > halfWidth || Math.abs(ay - y) > 5)
    )) ?? candidates[0];
    boxes.push(label);
    return { ...building, anchor, x: label.x, y: label.y };
  });
}
