import polygonClipping from "polygon-clipping";
import type { CampusTerrain } from "./campus-terrain";
import { cuhkBuildingRegion, cuhkRegions } from "./cuhk-regions.ts";
import type { CuhkRegion } from "./cuhk-regions.ts";
import type { Feature, Point } from "./types";

type Frame = { width: number; depth: number };

// Hong Kong Observatory 1991-2020 climatological normal, Hong Kong Observatory Headquarters.
// https://www.hko.gov.hk/en/whats-new/105637/1991-2020-Climatological-Normals-for-Hong-Kong
export const HKO_NORMAL_ANNUAL_RAINFALL_MM = 2431.2;
// First-flush diversion, splash and storage losses between roof and usable tank water.
export const HARVEST_EFFICIENCY = 0.85;

function ringArea(ring: Point[]): number {
  let twice = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    twice += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
  }
  return Math.abs(twice) / 2;
}

export function polygonArea(ring: Point[], holes: Point[][] = []): number {
  return Math.max(0, holes.reduce((area, hole) => area - ringArea(hole), ringArea(ring)));
}

export function roofAreaOf(feature: Feature): number {
  if (feature.kind !== "building") return 0;
  const fromPoints = polygonArea(feature.points, feature.holes ?? []);
  return Math.max(feature.area ?? 0, fromPoints);
}

export function annualHarvestLitres(areaM2: number, rainfallMm = HKO_NORMAL_ANNUAL_RAINFALL_MM, efficiency = HARVEST_EFFICIENCY): number {
  if (areaM2 <= 0 || rainfallMm <= 0) return 0;
  return areaM2 * (rainfallMm / 1000) * efficiency * 1000;
}

export type RoofHarvest = {
  feature: Feature;
  roofArea: number;
  annualLitres: number;
  dailyLitres: number;
};

export function roofHarvestRanking(features: Feature[], limit = 15, frame?: Frame): RoofHarvest[] {
  const ranking: RoofHarvest[] = [];
  for (const { feature, roofArea } of uniqueRoofAreas(features, frame)) {
    if (roofArea < 200) continue;
    const annualLitres = annualHarvestLitres(roofArea);
    ranking.push({ feature, roofArea, annualLitres, dailyLitres: annualLitres / 365 });
  }
  ranking.sort((a, b) => b.annualLitres - a.annualLitres);
  return ranking.slice(0, limit);
}

export type SpongeBreakdown = {
  permeable: number;
  roofed: number;
  paved: number;
  water: number;
  total: number;
  permeableShare: number;
};

function* roadStrips({ points, category }: Feature): Generator<Point[]> {
  const halfWidth = /^(motorway|trunk|primary|secondary|tertiary)/.test(category) ? 4
    : /^(residential|service|unclassified)$/.test(category) ? 2.5 : 1;
  for (let i = 1; i < points.length; i++) {
    const [x, z] = points[i - 1];
    const [u, v] = points[i];
    const length = Math.hypot(u - x, v - z);
    if (!length) continue;
    const dx = (v - z) * halfWidth / length;
    const dz = (x - u) * halfWidth / length;
    yield [[x + dx, z + dz], [u + dx, v + dz], [u - dx, v - dz], [x - dx, z - dz]];
  }
}

function clipToFrame(rings: Point[][], frame?: Frame): polygonClipping.MultiPolygon {
  if (!frame) return [rings];
  const x = frame.width / 2, z = frame.depth / 2;
  if (rings.every(ring => ring.every(([u, v]) => Math.abs(u) <= x && Math.abs(v) <= z))) return [rings];
  return polygonClipping.intersection(rings, [[[-x, -z], [x, -z], [x, z], [-x, z]]]);
}

function multiPolygonArea(polygons: polygonClipping.MultiPolygon) {
  return polygons.reduce((area, [outer, ...holes]) => area + polygonArea(outer, holes), 0);
}

function bounds(polygons: polygonClipping.MultiPolygon) {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const polygon of polygons) {
    for (const [x, z] of polygon[0]) {
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
    }
  }
  return { minX, maxX, minZ, maxZ };
}

function uniqueRoofAreas(features: Feature[], frame?: Frame) {
  const roofs = features.flatMap(feature => {
    if (feature.kind !== "building" || feature.points.length < 3) return [];
    const footprint = clipToFrame([feature.points, ...(feature.holes ?? [])], frame);
    const area = multiPolygonArea(footprint);
    return area > 0 ? [{ feature, footprint, area, ...bounds(footprint) }] : [];
  }).sort((a, b) => b.area - a.area || roofAreaOf(b.feature) - roofAreaOf(a.feature));

  return roofs.flatMap((roof, index) => {
    const overlaps: polygonClipping.MultiPolygon[] = [];
    for (let i = 0; i < index; i++) {
      const other = roofs[i];
      if (other.minX < roof.maxX && other.maxX > roof.minX && other.minZ < roof.maxZ && other.maxZ > roof.minZ) {
        overlaps.push(other.footprint);
      }
    }
    const roofArea = overlaps.length ? multiPolygonArea(polygonClipping.difference(roof.footprint, ...overlaps)) : roof.area;
    return roofArea > 0.01 ? [{ feature: roof.feature, roofArea }] : [];
  });
}

export function spongeBreakdown(features: Feature[], frame?: Frame): SpongeBreakdown {
  const roofed = uniqueRoofAreas(features, frame).reduce((sum, roof) => sum + roof.roofArea, 0);
  const totals = { permeable: 0, roofed, paved: 0, water: 0 };
  for (const feature of features) {
    if (feature.kind === "road" && !feature.roadArea) {
      for (const strip of roadStrips(feature)) totals.paved += multiPolygonArea(clipToFrame([strip], frame));
      continue;
    }
    if (feature.kind === "building" || feature.points.length < 3) continue;
    const area = multiPolygonArea(clipToFrame([feature.points, ...(feature.holes ?? [])], frame));
    if (!Number.isFinite(area) || area <= 0) continue;
    if (feature.kind === "park") totals.permeable += area;
    else if (feature.kind === "water") totals.water += area;
    else if (feature.kind === "road") totals.paved += area;
  }
  const total = totals.permeable + totals.roofed + totals.paved + totals.water;
  return { ...totals, total, permeableShare: total ? totals.permeable / total : 0 };
}

export function cellToWorld(grid: CampusTerrain, index: number): Point {
  const col = index % grid.columns;
  const row = Math.floor(index / grid.columns);
  return [
    ((col / (grid.columns - 1)) - 0.5) * grid.width,
    ((row / (grid.rows - 1)) - 0.5) * grid.depth,
  ];
}

const NEIGHBORS: Array<[number, number, number]> = [
  [-1, -1, Math.SQRT2], [0, -1, 1], [1, -1, Math.SQRT2],
  [-1, 0, 1], [1, 0, 1],
  [-1, 1, Math.SQRT2], [0, 1, 1], [1, 1, Math.SQRT2],
];

export type FlowField = {
  receiver: Int32Array;
  accumulation: Float32Array;
};

export function flowField(grid: CampusTerrain): FlowField {
  const { columns, rows, heights } = grid;
  const count = columns * rows;
  const receiver = new Int32Array(count).fill(-1);
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < columns; col++) {
      const index = row * columns + col;
      const height = heights[index];
      let best = -1;
      let bestSlope = 0;
      for (const [dx, dz, distance] of NEIGHBORS) {
        const nx = col + dx, nz = row + dz;
        if (nx < 0 || nx >= columns || nz < 0 || nz >= rows) continue;
        const drop = height - heights[nz * columns + nx];
        const slope = drop / distance;
        if (drop > 0 && slope > bestSlope) {
          bestSlope = slope;
          best = nz * columns + nx;
        }
      }
      receiver[index] = best;
    }
  }
  const order = Int32Array.from({ length: count }, (_, i) => i).sort((a, b) => heights[b] - heights[a]);
  const accumulation = new Float32Array(count).fill(1);
  for (let o = 0; o < order.length; o++) {
    const index = order[o];
    const target = receiver[index];
    if (target >= 0) accumulation[target] += accumulation[index];
  }
  return { receiver, accumulation };
}

export type CollegeRoofs = {
  region: CuhkRegion;
  name: string;
  color: string;
  buildings: number;
  roofArea: number;
  annualLitres: number;
};

export function collegeRoofs(features: Feature[], frame?: Frame): CollegeRoofs[] {
  const perRegion = new Map<CuhkRegion, CollegeRoofs>();
  for (const { feature, roofArea } of uniqueRoofAreas(features, frame)) {
    const region = cuhkBuildingRegion(feature);
    const entry = perRegion.get(region) ?? {
      region,
      name: cuhkRegions[region].name,
      color: cuhkRegions[region].color,
      buildings: 0,
      roofArea: 0,
      annualLitres: 0,
    };
    entry.buildings += 1;
    entry.roofArea += roofArea;
    entry.annualLitres = annualHarvestLitres(entry.roofArea);
    perRegion.set(region, entry);
  }
  return [...perRegion.values()].sort((a, b) => b.roofArea - a.roofArea);
}

export type RunoffChannel = { points: Point[]; accumulation: number };
export type PondingSpot = { point: Point; height: number; accumulation: number };
export type RunoffNetwork = {
  channels: RunoffChannel[];
  ponds: PondingSpot[];
  cellAreaM2: number;
  thresholdCells: number;
};

export function runoffNetwork(grid: CampusTerrain, options: { thresholdCells?: number } = {}): RunoffNetwork {
  const { columns, rows, heights } = grid;
  const thresholdCells = options.thresholdCells ?? 60;
  const { receiver, accumulation } = flowField(grid);
  const cellAreaM2 = (grid.width / (columns - 1)) * (grid.depth / (rows - 1));

  const wet = new Uint8Array(columns * rows);
  for (let i = 0; i < wet.length; i++) wet[i] = accumulation[i] >= thresholdCells ? 1 : 0;
  // Channel heads are threshold crossings: wet cells none of whose contributors are wet,
  // i.e. the first cell where contributing area crosses the threshold.
  const isChannelHead = (col: number, row: number) => {
    for (const [dx, dz] of NEIGHBORS) {
      const nx = col + dx, nz = row + dz;
      if (nx < 0 || nx >= columns || nz < 0 || nz >= rows) continue;
      const upstream = nz * columns + nx;
      if (receiver[upstream] === row * columns + col && wet[upstream]) return false;
    }
    return true;
  };

  const claimed = new Uint8Array(columns * rows);
  const channels: RunoffChannel[] = [];
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < columns; col++) {
      const index = row * columns + col;
      if (!wet[index] || claimed[index] || !isChannelHead(col, row)) continue;
      const points: Point[] = [];
      let cursor = index;
      for (;;) {
        claimed[cursor] = 1;
        points.push(cellToWorld(grid, cursor));
        const next = receiver[cursor];
        if (next < 0 || !wet[next]) break;
        if (claimed[next]) {
          points.push(cellToWorld(grid, next));
          break;
        }
        cursor = next;
      }
      if (points.length >= 3) channels.push({ points, accumulation: accumulation[cursor] });
    }
  }
  channels.sort((a, b) => b.accumulation - a.accumulation);

  const ponds: PondingSpot[] = [];
  for (let row = 1; row < rows - 1; row++) {
    for (let col = 1; col < columns - 1; col++) {
      const index = row * columns + col;
      if (receiver[index] >= 0 || !wet[index] || heights[index] <= 0.5) continue;
      ponds.push({ point: cellToWorld(grid, index), height: heights[index], accumulation: accumulation[index] });
    }
  }
  ponds.sort((a, b) => b.accumulation - a.accumulation);

  return { channels: channels.slice(0, 80), ponds: ponds.slice(0, 24), cellAreaM2, thresholdCells };
}
