import type { Campus, Feature, Point } from "./types";
import { cuhkBuildingRegion } from "./cuhk-regions.ts";

export type NaFacility = "hostel" | "library" | "building";

export type NaMapBuilding = {
  feature: Feature;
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
  const buildings = campus.features
    .filter(feature => feature.kind === "building" && cuhkBuildingRegion(feature) === "new-asia")
    .map(feature => ({ feature, facility: facilityOf(feature), index: 0, centroid: centroidOf(feature.points) }))
    .sort((a, b) => {
      if (!a.feature.name !== !b.feature.name) return a.feature.name ? -1 : 1;
      return (a.feature.name || a.feature.id).localeCompare(b.feature.name || b.feature.id);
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
