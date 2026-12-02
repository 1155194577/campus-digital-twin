import type { Campus, Feature, Point } from "./types";

export const combinedCampusId = "combined";
export const combinedSourceIds = ["hkstp", "cuhk"] as const;
// Union of the HKSTP and CUHK snapshot bounds (west, south, east, north).
export const combinedBounds = [114.198, 22.410, 114.216, 22.431] as const;

const metresPerDegree = 111320;
const round = (value: number) => Math.round(value * 100) / 100;
const hasName = (feature: Feature) => Boolean(feature.name.trim() || feature.localName?.trim());
const heightRank = (feature: Feature) =>
  feature.heightSource === "landsd" ? 3 : !feature.heightEstimated ? 2 : feature.heightSource === "dsm" ? 1 : 0;

function mergeFeatureHeight(base: Feature, other: Feature): Feature {
  if (heightRank(other) <= heightRank(base)) return base;
  const merged: Feature = { ...base, height: other.height, heightEstimated: other.heightEstimated };
  if (other.heightSource !== undefined) merged.heightSource = other.heightSource;
  else delete merged.heightSource;
  if (other.roofElevation !== undefined) merged.roofElevation = other.roofElevation;
  else delete merged.roofElevation;
  return merged;
}
const [west, south, east, north] = combinedBounds;
const combinedLat = (south + north) / 2, combinedLon = (west + east) / 2;

export function landsdBuildingFrame([lat, lon]: Campus["center"]) {
  const metresPerLon = metresPerDegree * Math.cos(lat * Math.PI / 180);
  return {
    scaleX: metresPerLon / (metresPerDegree * Math.cos(combinedLat * Math.PI / 180)),
    x: (combinedLon - lon) * metresPerLon,
    z: (lat - combinedLat) * metresPerDegree,
  };
}

// Both snapshots fetch whole OSM coastline ways, so the overlap strip repeats some ways.
const sameLine = (a: Point[], b: Point[]) =>
  a.length === b.length && a.every(([x, y], i) => Math.abs(x - b[i][0]) < 0.1 && Math.abs(y - b[i][1]) < 0.1);

type Bounds = [number, number, number, number];

function pointBounds(points: Point[]): Bounds {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of points) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return [minX, minY, maxX, maxY];
}

function sameLandsdPart(a: Bounds, b: Bounds) {
  const overlapX = Math.min(a[2], b[2]) - Math.max(a[0], b[0]);
  const overlapY = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  if (overlapX <= 0 || overlapY <= 0) return false;
  const areaA = (a[2] - a[0]) * (a[3] - a[1]);
  const areaB = (b[2] - b[0]) * (b[3] - b[1]);
  const minArea = Math.min(areaA, areaB);
  return minArea > 0 && overlapX * overlapY >= 0.5 * minArea;
}

const landsdBuildingId = (id: string) => (id.startsWith("landsd/") ? id.split("/")[1] : null);

export function combineCampuses(sources: readonly Campus[]): Campus {
  const lat = combinedLat, lon = combinedLon;
  const factor = metresPerDegree * Math.cos(lat * Math.PI / 180);
  const features = new Map<string, Feature>();
  const landsdParts = new Map<string, Array<{ sourceId: string; id: string; bounds: Bounds }>>();
  const coastline: Point[][] = [];
  const walkDetails: NonNullable<Campus["walkDetails"]> = {};
  for (const source of sources) {
    const [sourceLat, sourceLon] = source.center;
    const scale = factor / (metresPerDegree * Math.cos(sourceLat * Math.PI / 180));
    const dx = (sourceLon - lon) * factor, dy = (lat - sourceLat) * metresPerDegree;
    const move = ([x, y]: Point): Point => [round(x * scale + dx), round(y + dy)];
    for (const feature of source.features) {
      const moved: Feature = { ...feature, points: feature.points.map(move) };
      if (feature.holes) moved.holes = feature.holes.map(hole => hole.map(move));
      const buildingId = landsdBuildingId(feature.id);
      if (buildingId) {
        const bounds = pointBounds(moved.points);
        const existing = landsdParts.get(buildingId) ?? [];
        const match = existing.find(entry => entry.sourceId !== source.id && sameLandsdPart(entry.bounds, bounds));
        if (match) {
          const previous = features.get(match.id)!;
          const keepPrevious = (previous.area ?? 0) >= (moved.area ?? 0);
          const merged = keepPrevious ? mergeFeatureHeight(previous, moved) : mergeFeatureHeight({ ...moved, id: match.id }, previous);
          features.set(match.id, merged);
          if (!keepPrevious) match.bounds = bounds;
          continue;
        }
        if (features.has(moved.id)) moved.id = `${moved.id}@${source.id}`;
        features.set(moved.id, moved);
        existing.push({ sourceId: source.id, id: moved.id, bounds });
        landsdParts.set(buildingId, existing);
        continue;
      }
      const previous = features.get(feature.id);
      if (previous) {
        const keepPrevious = hasName(previous) || (!hasName(moved) && (previous.area ?? 0) >= (moved.area ?? 0));
        features.set(feature.id, keepPrevious ? mergeFeatureHeight(previous, moved) : mergeFeatureHeight(moved, previous));
        continue;
      }
      features.set(feature.id, moved);
    }
    for (const line of source.coastline ?? []) {
      const moved = line.map(move);
      if (!coastline.some(other => sameLine(other, moved))) coastline.push(moved);
    }
    Object.assign(walkDetails, source.walkDetails);
  }
  return {
    id: combinedCampusId,
    name: "Hong Kong Science Park and CUHK",
    subtitle: "Pak Shek Kok to Ma Liu Shui · One joined view",
    center: [lat, lon],
    width: Math.round((east - west) * factor),
    depth: Math.round((north - south) * metresPerDegree),
    fetchedAt: sources.map(source => source.fetchedAt).sort()[0],
    coastline,
    features: [...features.values()],
    walkDetails,
  };
}
