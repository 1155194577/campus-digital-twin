import polygonClipping from "polygon-clipping";
import type { Polygon as IndoorPolygon } from "polygon-clipping";

export type IndoorSource = "mapxus" | "mtr";

export type IndoorFloor = {
  id: string;
  label: string;
  localLabel?: string;
  ordinal: number;
  levelIds: string[];
};

export type IndoorShape = {
  floorId: string;
  kind: "unit" | "gate" | "place";
  category: string;
  name?: string;
  localName?: string;
  sourceId?: string;
  unitRef?: string;
  polygons?: IndoorPolygon[];
  line?: number[][];
  point?: [number, number];
};

export type IndoorVenue = {
  id: string;
  name: string;
  localName?: string;
  source: IndoorSource;
  attribution: string;
  floors: IndoorFloor[];
  outlines: Record<string, IndoorPolygon[]>;
  shapes: IndoorShape[];
};

export type IndoorFloorPlan = {
  floor: IndoorFloor;
  outline: IndoorPolygon[];
  units: IndoorShape[];
  gates: IndoorShape[];
  places: IndoorShape[];
  viewBox: [number, number, number, number];
  widthM: number;
  heightM: number;
  dotRadius: number;
};

type RawGeometry = { type: string; coordinates: unknown };

type RawFeature = { properties: Record<string, unknown>; geometry: RawGeometry };

type RawSnapshot = {
  fetchedAt: string;
  attribution: string;
  tileZoom?: number;
  venue?: { id: string; name: string; localName?: string; bbox?: number[] };
  venues?: { id: string; name: string; buildings: { id: string; name: string; names?: Record<string, string>; bbox?: number[] }[] }[];
  features: RawFeature[];
};

const M_PER_DEG = 111320;

function num(value: unknown, fallback = 0): number {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function localPoint(lon: number, lat: number, refLat: number, refLon: number): [number, number] {
  return [
    (lon - refLon) * M_PER_DEG * Math.cos((refLat * Math.PI) / 180),
    (refLat - lat) * M_PER_DEG,
  ];
}

function geometryPolygons(geometry: RawGeometry): IndoorPolygon[] {
  if (geometry.type === "Polygon") return [geometry.coordinates as IndoorPolygon];
  if (geometry.type === "MultiPolygon") return geometry.coordinates as IndoorPolygon[];
  return [];
}

function projectPolygons(polygons: IndoorPolygon[], refLat: number, refLon: number): IndoorPolygon[] {
  return polygons.map(polygon => polygon.map(ring => ring.map(([lon, lat]) => localPoint(lon, lat, refLat, refLon))));
}

function dissolvePolygons(polygons: IndoorPolygon[]): IndoorPolygon[] {
  return polygons.length > 1 ? polygonClipping.union(polygons) : polygons;
}

function stitchMapxusUnits(features: RawFeature[], zoom: number): RawFeature[] {
  const size = 2 ** zoom;
  const onTileLine = (tile: number) => Math.abs(tile - Math.round(tile)) < 0.0001;
  const parents = features.map((_, index) => index);
  const root = (index: number): number => {
    while (parents[index] !== index) index = parents[index];
    return index;
  };
  type Edge = { index: number; start: number; end: number };
  const edges = new Map<string, { forward: Edge[]; reverse: Edge[] }>();
  features.forEach(({ properties, geometry }, index) => {
    if (properties.kind !== "unit") return;
    const identity = JSON.stringify(Object.entries(properties).sort(([a], [b]) => a.localeCompare(b)));
    for (const [ring] of geometryPolygons(geometry)) for (let i = 1; i < ring.length; i++) {
      const [a, b] = [ring[i - 1], ring[i]];
      if (a[0] === b[0] && a[1] === b[1]) continue;
      const xBoundary = a[0] === b[0] && onTileLine((a[0] + 180) * size / 360);
      const yBoundary = a[1] === b[1] && onTileLine((1 - Math.asinh(Math.tan(a[1] * Math.PI / 180)) / Math.PI) * size / 2);
      if (!xBoundary && !yBoundary) continue;
      const axis = xBoundary ? 1 : 0;
      const forward = a[axis] < b[axis];
      const key = `${identity}:${axis}:${a[1 - axis]}`;
      const edge = edges.get(key) ?? { forward: [], reverse: [] };
      (forward ? edge.forward : edge.reverse).push({ index, start: Math.min(a[axis], b[axis]), end: Math.max(a[axis], b[axis]) });
      edges.set(key, edge);
    }
  });
  // Tile encoders can round endpoints differently. Only join reciprocal, nearly coextensive matches.
  const matches = (a: Edge, b: Edge) => a.index !== b.index
    && Math.abs(a.start - b.start) <= 0.0000015 && Math.abs(a.end - b.end) <= 0.0000015
    && Math.min(a.end, b.end) - Math.max(a.start, b.start) >= 0.95 * Math.max(a.end - a.start, b.end - b.start);
  for (const { forward, reverse } of edges.values()) {
    for (const a of forward) {
      const candidates = reverse.filter(b => matches(a, b));
      const b = candidates[0];
      if (candidates.length === 1 && forward.filter(edge => matches(edge, b)).length === 1) parents[root(a.index)] = root(b.index);
    }
  }
  const groups = new Map<number, RawFeature[]>();
  features.forEach((feature, index) => {
    const id = root(index);
    const group = groups.get(id);
    if (group) group.push(feature);
    else groups.set(id, [feature]);
  });
  return [...groups.values()].map(group => group.length === 1 ? group[0] : {
    properties: group[0].properties,
    geometry: { type: "MultiPolygon", coordinates: dissolvePolygons(group.flatMap(feature => geometryPolygons(feature.geometry))) },
  });
}

function linePoints(geometry: RawGeometry, refLat: number, refLon: number): number[][] | undefined {
  if (geometry.type === "LineString") return (geometry.coordinates as number[][]).map(([lon, lat]) => localPoint(lon, lat, refLat, refLon));
  return undefined;
}

function pointPosition(geometry: RawGeometry, refLat: number, refLon: number): [number, number] | undefined {
  if (geometry.type === "Point") {
    const [lon, lat] = geometry.coordinates as number[];
    return localPoint(lon, lat, refLat, refLon);
  }
  return undefined;
}

export function ringsToPath(rings: number[][][]): string {
  return rings.map(ring => ring.map(([x, y], index) => `${index ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join("") + "Z").join("");
}

function stripUniversityPrefix(name: string): string {
  return name.replace(/^(The Chinese University of Hong Kong\s*|香港中文大學\s*|CUHK\s*)/u, "").trim();
}

function ringsBounds(rings: number[][][]): { minX: number; minY: number; maxX: number; maxY: number } | null {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const ring of rings) for (const [x, y] of ring) {
    minX = Math.min(minX, x); minY = Math.min(minY, y);
    maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
  }
  return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null;
}

function unionBounds(a: ReturnType<typeof ringsBounds>, b: ReturnType<typeof ringsBounds>) {
  if (!a) return b;
  if (!b) return a;
  return {
    minX: Math.min(a.minX, b.minX), minY: Math.min(a.minY, b.minY),
    maxX: Math.max(a.maxX, b.maxX), maxY: Math.max(a.maxY, b.maxY),
  };
}

function normalizeSnapshot(snapshot: RawSnapshot, source: IndoorSource): IndoorVenue[] {
  const venueSpecs = source === "mapxus"
    ? (snapshot.venues ?? []).map(venue => ({
        id: `mapxus-${venue.id}`,
        name: stripUniversityPrefix(venue.buildings[0]?.names?.en || venue.name),
        localName: stripUniversityPrefix(venue.buildings[0]?.names?.["zh-Hant"] || ""),
        buildingIds: new Set(venue.buildings.map(building => building.id)),
        bbox: venue.buildings.map(building => building.bbox).filter((bbox): bbox is number[] => Array.isArray(bbox)),
      }))
    : [{
        id: `mtr-${snapshot.venue?.id ?? "station"}`,
        name: snapshot.venue?.name ?? "University Station",
        localName: snapshot.venue?.localName,
        buildingIds: null,
        bbox: Array.isArray(snapshot.venue?.bbox) ? [snapshot.venue.bbox] : [],
      }];
  return venueSpecs.map(spec => {
    const buildingFeatures = snapshot.features.filter(feature => {
      const buildingId = feature.properties["ref:building"];
      return spec.buildingIds ? typeof buildingId === "string" && spec.buildingIds.has(buildingId) : true;
    });
    const lonList = spec.bbox.flatMap(bbox => [bbox[0], bbox[2]]);
    const latList = spec.bbox.flatMap(bbox => [bbox[1], bbox[3]]);
    const refLon = lonList.length ? (Math.min(...lonList) + Math.max(...lonList)) / 2 : 114.209;
    const refLat = latList.length ? (Math.min(...latList) + Math.max(...latList)) / 2 : 22.414;
    const floorGroups = new Map<string, { floor: IndoorFloor; levelToGroup: Map<string, string> }>();
    for (const feature of buildingFeatures) {
      const props = feature.properties;
      if (props.kind !== "floor") continue;
      const ordinal = Math.trunc(num(props.ordinal));
      const id = `${props["ref:building"] ?? spec.id}:${ordinal}`;
      let group = floorGroups.get(id);
      if (!group) {
        group = {
          floor: { id, label: String(props.name ?? (ordinal >= 0 ? `${ordinal}F` : `B${-ordinal}`)), localLabel: props.localName ? String(props.localName) : undefined, ordinal, levelIds: [] },
          levelToGroup: new Map(),
        };
        floorGroups.set(id, group);
      }
      const levelId = String(props["ref:level"] ?? props.id ?? "");
      if (levelId && !group.floor.levelIds.includes(levelId)) group.floor.levelIds.push(levelId);
      if (levelId) group.levelToGroup.set(levelId, id);
    }
    const outlines: Record<string, IndoorPolygon[]> = {};
    const shapes: IndoorShape[] = [];
    const shapeFeatures = source === "mapxus" && snapshot.tileZoom !== undefined
      ? stitchMapxusUnits(buildingFeatures, snapshot.tileZoom)
      : buildingFeatures;
    for (const feature of shapeFeatures) {
      const props = feature.properties;
      const kind = props.kind;
      if (kind !== "unit" && kind !== "gate" && kind !== "place") continue;
      const floorId = props["ref:level"] ? String(props["ref:level"]) : "";
      const group = floorId ? [...floorGroups.values()].find(entry => entry.levelToGroup.has(floorId)) : undefined;
      if (!group) continue;
      const category = String(props.place ?? props.unit ?? props.category ?? "");
      const shape: IndoorShape = {
        floorId: group.floor.id,
        kind,
        category,
        name: props.name ? String(props.name) : undefined,
        localName: props.localName ? String(props.localName) : (props["name:zh-Hant"] ? String(props["name:zh-Hant"]) : undefined),
        sourceId: kind === "unit" && typeof props.id === "string" ? props.id : undefined,
        unitRef: kind === "place" && typeof props["ref:unit"] === "string" ? props["ref:unit"] : undefined,
      };
      if (kind === "unit") shape.polygons = projectPolygons(geometryPolygons(feature.geometry), refLat, refLon);
      else if (kind === "gate") shape.line = linePoints(feature.geometry, refLat, refLon);
      else shape.point = pointPosition(feature.geometry, refLat, refLon);
      if (shape.polygons?.length || shape.line?.length || shape.point) shapes.push(shape);
    }
    for (const feature of buildingFeatures) {
      const props = feature.properties;
      if (props.kind !== "floor") continue;
      const ordinal = Math.trunc(num(props.ordinal));
      const id = `${props["ref:building"] ?? spec.id}:${ordinal}`;
      const polygons = geometryPolygons(feature.geometry);
      if (polygons.length) (outlines[id] ??= []).push(...polygons);
    }
    for (const id of Object.keys(outlines)) {
      const polygons = source === "mapxus" ? dissolvePolygons(outlines[id]) : outlines[id];
      outlines[id] = projectPolygons(polygons, refLat, refLon);
    }
    return {
      id: spec.id,
      name: spec.name,
      localName: spec.localName,
      source,
      attribution: snapshot.attribution,
      floors: [...floorGroups.values()].map(entry => entry.floor).sort((a, b) => a.ordinal - b.ordinal),
      outlines,
      shapes,
    };
  });
}

export function normalizeIndoorVenues(snapshots: (RawSnapshot | null)[]): IndoorVenue[] {
  const venues: IndoorVenue[] = [];
  for (const snapshot of snapshots) {
    if (!snapshot?.features?.length) continue;
    venues.push(...normalizeSnapshot(snapshot, snapshot.venues ? "mapxus" : "mtr"));
  }
  return venues.sort((a, b) => a.name.localeCompare(b.name));
}

export async function loadIndoorVenues(campusId: string, signal?: AbortSignal): Promise<IndoorVenue[] | null> {
  if (campusId !== "cuhk") return null;
  const files = ["cuhk-indoor.json", "cuhk-mtr-indoor.json"];
  const snapshots = await Promise.all(files.map(async file => {
    try {
      const response = await fetch(`/data/${file}`, { signal });
      if (!response.ok) return null;
      return await response.json() as RawSnapshot;
    } catch {
      return null;
    }
  }));
  signal?.throwIfAborted();
  const venues = normalizeIndoorVenues(snapshots);
  return venues.length ? venues : null;
}

export function defaultFloorId(venue: IndoorVenue): string {
  return venue.floors.find(floor => floor.ordinal === 0)?.id ?? venue.floors[0]?.id ?? "";
}

export function indoorFeatureSelections(plan: IndoorFloorPlan): IndoorShape[][] {
  const units = new Map<string, IndoorShape[]>();
  const markersByUnit = new Map<string, Map<string, number>>();
  for (const { unitRef, category, name, localName } of plan.places) {
    if (!unitRef || (!name && !localName)) continue;
    const counts = markersByUnit.get(unitRef) ?? new Map<string, number>();
    counts.set(category, (counts.get(category) ?? 0) + 1);
    markersByUnit.set(unitRef, counts);
  }
  const selections: IndoorShape[][] = [];
  for (const shape of [...plan.units, ...plan.gates, ...plan.places]) {
    if (!shape.name && !shape.localName) continue;
    const linked = shape.unitRef ? units.get(shape.unitRef) : undefined;
    const unit = linked?.[0];
    // Multiple markers can identify separate features within one unit (e.g. platform signs).
    if (linked && unit?.category === shape.category && shape.unitRef &&
      markersByUnit.get(shape.unitRef)?.get(shape.category) === 1) {
      linked.push(shape);
      continue;
    }
    const selection = [shape];
    selections.push(selection);
    if (shape.sourceId) units.set(shape.sourceId, selection);
  }
  return selections;
}

export function indoorFeatureLabel(shape: IndoorShape, linked?: IndoorShape): string {
  return [shape.name ?? linked?.name, shape.localName ?? linked?.localName].filter(Boolean).join(" · ")
    || (shape.kind === "gate" ? "Gate" : indoorCategory(shape.category).label);
}

export function floorPlan(venue: IndoorVenue, floorId: string): IndoorFloorPlan | null {
  const floor = venue.floors.find(entry => entry.id === floorId);
  if (!floor) return null;
  const shapes = venue.shapes.filter(shape => shape.floorId === floorId);
  const outline = venue.outlines[floorId] ?? [];
  let bounds = ringsBounds(outline.flat());
  for (const shape of shapes) {
    if (shape.polygons) bounds = unionBounds(bounds, ringsBounds(shape.polygons.flat()));
    else if (shape.point) bounds = unionBounds(bounds, { minX: shape.point[0], minY: shape.point[1], maxX: shape.point[0], maxY: shape.point[1] });
    else if (shape.line?.length) {
      for (const [x, y] of shape.line) bounds = unionBounds(bounds, { minX: x, minY: y, maxX: x, maxY: y });
    }
  }
  if (!bounds) return null;
  const padding = 1.5;
  const widthM = bounds.maxX - bounds.minX;
  const heightM = bounds.maxY - bounds.minY;
  return {
    floor,
    outline,
    units: shapes.filter(shape => shape.kind === "unit" && shape.polygons),
    gates: shapes.filter(shape => shape.kind === "gate" && shape.line),
    places: shapes.filter(shape => shape.kind === "place" && shape.point),
    viewBox: [bounds.minX - padding, bounds.minY - padding, widthM + padding * 2, heightM + padding * 2],
    widthM,
    heightM,
    dotRadius: Math.max(Math.max(widthM, heightM) / 110, 0.25),
  };
}

const CATEGORY_STYLES: [string[], { label: string; local: string; color: string }][] = [
  [["restroom.wheelchair", "restroom.disable"], { label: "Accessible washroom", local: "無障礙洗手間", color: "#9d174d" }],
  [["restroom"], { label: "Washroom", local: "洗手間", color: "#be185d" }],
  [["escalator"], { label: "Escalator", local: "扶手電梯", color: "#6d28d9" }],
  [["stairs", "steps"], { label: "Stairs", local: "樓梯", color: "#1d4f8f" }],
  [["elevator", "lift"], { label: "Lift", local: "升降機", color: "#0f766e" }],
  [["ramp"], { label: "Ramp", local: "斜道", color: "#0e7490" }],
  [["platform"], { label: "Platform", local: "月台", color: "#1d4f8f" }],
  ["faregate|gate|entry|checkin|reception".split("|"), { label: "Entrance / service", local: "出入口／服務", color: "#15803d" }],
  [["walkway", "corridor", "lobby", "concourse"], { label: "Walkway", local: "通道", color: "#a8a29e" }],
  [["study", "reading"], { label: "Study space", local: "研讀空間", color: "#15803d" }],
  [["computer"], { label: "Computer room", local: "電腦室", color: "#0369a1" }],
  [["library", "book"], { label: "Library area", local: "圖書館設施", color: "#b45309" }],
  [["office", "meeting", "conference", "function", "huddle", "phone_room", "anteroom"], { label: "Office / meeting", local: "辦公／會議", color: "#6b7280" }],
  [["classroom", "theater", "gallery", "exhibition", "exhibit", "lab"], { label: "Teaching / venue", local: "教學／場地", color: "#7c2d12" }],
  [["emergency", "refuge", "defibrillator"], { label: "Emergency / AED", local: "緊急／AED", color: "#dc2626" }],
  [["wheelchair_assist", "lactation"], { label: "Accessibility / care", local: "無障礙／哺育", color: "#1d4f8f" }],
  [["parking"], { label: "Parking", local: "停車", color: "#57534e" }],
  [["food", "restaurant", "kitchen", "cafe"], { label: "Food", local: "餐飲", color: "#c2410c" }],
  [["vending"], { label: "Vending", local: "販賣機", color: "#a16207" }],
  [["atm"], { label: "ATM", local: "櫃員機", color: "#166534" }],
  [["charging", "power"], { label: "Charging", local: "充電", color: "#ca8a04" }],
  [["copy"], { label: "Copy / print", local: "影印／列印", color: "#0369a1" }],
  [["drinking", "water"], { label: "Drinking water", local: "飲水機", color: "#0284c7" }],
  [["non_public", "structure", "open_to_below", "obstruction"], { label: "Restricted / structure", local: "非公開／結構", color: "#d6d3d1" }],
  [["fixture", "furniture", "desk", "equipment"], { label: "Fixtures", local: "設備", color: "#a8a29e" }],
  [["information", "service"], { label: "Information / service", local: "資訊／服務", color: "#4d7c0f" }],
];

export function indoorCategory(category: string): { label: string; local: string; color: string } {
  const key = category.toLowerCase();
  for (const [parts, style] of CATEGORY_STYLES) {
    if (parts.some(part => key.includes(part))) return style;
  }
  if (!category) return { label: "Room", local: "房間", color: "#e7e5e4" };
  const label = category.split(",")[0].split(".").pop()?.replaceAll("_", " ") || "Room";
  return { label: label[0].toUpperCase() + label.slice(1), local: "房間", color: "#e7e5e4" };
}
