import { cuhkBuildingRegion } from "./cuhk-regions.ts";
import { enrichCampusBuildings, type CswBuildingSupplement } from "./csw-buildings.ts";
import { decodeCampusTerrain, terrainHeight, type CampusTerrain } from "./campus-terrain.ts";
import { combinedBounds } from "./combined-campus.ts";
import { formatMinutes, type Timetable } from "./cuhk-timetable.ts";
import { DATASET_BY_FILENAME, MCP_DATASETS, type DatasetCategory, type DatasetEntry } from "./mcp-catalog.ts";
import type { AccessibilitySnapshot } from "./campus-accessibility.ts";
import type { BusSnapshot } from "./campus-bus.ts";
import type { FoodSnapshot } from "./campus-food.ts";
import type { PedestrianGraphSnapshot } from "./pedestrian-graph.ts";
import type { Campus, Feature, Point } from "./types.ts";
import { buildWalkingGraph, featureEndpoint, findWalkingRoute } from "./walking-route.ts";

export type AssetFetcher = (path: string) => Promise<Response>;

const SERVER_NAME = "campus-digital-twin";
const SERVER_VERSION = "1.0.0";
const SUPPORTED_PROTOCOL_VERSIONS = new Set(["2025-06-18", "2025-03-26", "2024-11-05"]);
const DEFAULT_PROTOCOL_VERSION = "2025-03-26";
const MAX_REQUEST_BYTES = 256 * 1024;
const MAX_BATCH_SIZE = 10;
const MAX_RESOURCE_INLINE_BYTES = 250 * 1024;
const METERS_PER_DEGREE = 111320;
const BASE_CAMPUSES = ["cuhk", "hkstp", "csw"] as const;
type BaseCampusId = (typeof BASE_CAMPUSES)[number];

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Accept, Mcp-Session-Id, Mcp-Protocol-Version, Authorization",
  "Access-Control-Expose-Headers": "Mcp-Session-Id, Mcp-Protocol-Version",
};

type JsonRpcRequest = {
  jsonrpc?: unknown;
  id?: string | number | null;
  method?: unknown;
  params?: unknown;
};

type JsonRpcResponse = {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
};

type CompaniesSnapshot = {
  id: string;
  fetchedAt: string;
  source: string;
  attribution: string;
  companies: { name: string; categories: string[]; url: string | null }[];
};

type HostelsSnapshot = {
  fetchedAt: string;
  description: string;
  colleges: {
    college: string;
    collegeZh?: string;
    source?: string;
    checkedAt?: string;
    capacityNote?: string;
    hostels: { name: string; nameZh?: string; osmId?: string; places?: number | null; note?: string }[];
  }[];
};

type CuhkIndoorSnapshot = {
  fetchedAt: string;
  attribution: string;
  venues: {
    id: string;
    name: string;
    buildings: {
      id: string;
      name: string;
      names?: Record<string, string>;
      groundFloor?: string | null;
      bbox?: number[];
      floors?: { id: string; code?: string; name?: string; ordinal?: number | string }[];
    }[];
  }[];
  features: {
    type: "Feature";
    properties: Record<string, unknown>;
    geometry?: { type: string; coordinates: unknown };
  }[];
};

type MtrIndoorSnapshot = {
  id: string;
  fetchedAt: string;
  attribution: string;
  venue: { id: string; name: string; localName?: string; bbox?: number[] };
  features: {
    type: "Feature";
    properties: Record<string, unknown>;
    geometry?: { type: string; coordinates: unknown };
  }[];
};

type CctvSnapshot = {
  id: string;
  fetchedAt: string;
  source: string;
  attribution: string;
  cameras: {
    id: string;
    name: string;
    localName?: string;
    district?: string;
    direction?: string;
    lat: number;
    lon: number;
    url: string;
  }[];
};

type ViHkSnapshot = {
  meta: Record<string, unknown>;
  published: Record<string, unknown>;
  districts: {
    dc: number;
    en: string;
    zh: string;
    broadArea: string;
    broadAreaZh?: string;
    population: number;
    age65Plus: number;
    age65PlusShare: number;
    publicHousingPop?: number;
    publicHousingShare?: number;
    estimatedVi: number;
    viRatePercent: number;
    representativePoint?: { lon: number; lat: number };
    orgs?: {
      id: string;
      en: string;
      zh?: string;
      category?: string;
      categoryZh?: string;
      address?: string;
      zhAddress?: string;
      sources?: string[];
    }[];
    notes?: string[];
  }[];
};

type BrailleDictionary = {
  id: string;
  fetchedAt: string;
  system: Record<string, unknown>;
  audit: Record<string, unknown>;
  entries: Record<string, unknown>[];
};

type JyutpingDictionary = {
  meta: Record<string, unknown>;
  readings: Record<string, string>;
};

type GeoJsonFeatureCollection = {
  type: "FeatureCollection";
  features: {
    type: "Feature";
    properties: Record<string, unknown>;
    geometry: unknown;
  }[];
};

type ToolDefinition = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: {
    readOnlyHint: boolean;
    idempotentHint: boolean;
    openWorldHint: boolean;
  };
};

class DataCache {
  private entries = new Map<string, unknown>();
  private maxEntries: number;
  private fetcher: AssetFetcher;

  constructor(fetcher: AssetFetcher, maxEntries = 8) {
    this.fetcher = fetcher;
    this.maxEntries = maxEntries;
  }

  private remember<T>(key: string, value: T): T {
    if (this.entries.has(key)) this.entries.delete(key);
    this.entries.set(key, value);
    if (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    return value;
  }

  async json<T>(filename: string): Promise<T> {
    const key = `json:${filename}`;
    if (this.entries.has(key)) {
      const hit = this.entries.get(key) as T;
      return this.remember(key, hit);
    }
    const response = await this.fetcher(`/data/${filename}`);
    if (!response.ok) throw new Error(`Dataset not available: ${filename} (HTTP ${response.status})`);
    const parsed = (await response.json()) as T;
    return this.remember(key, parsed);
  }

  async buffer(filename: string): Promise<ArrayBuffer> {
    const key = `buf:${filename}`;
    if (this.entries.has(key)) {
      const hit = this.entries.get(key) as ArrayBuffer;
      return this.remember(key, hit);
    }
    const response = await this.fetcher(`/data/${filename}`);
    if (!response.ok) throw new Error(`Dataset not available: ${filename} (HTTP ${response.status})`);
    const buf = await response.arrayBuffer();
    return this.remember(key, buf);
  }

  async text(filename: string): Promise<{ text: string; bytes: number }> {
    const response = await this.fetcher(`/data/${filename}`);
    if (!response.ok) throw new Error(`Dataset not available: ${filename} (HTTP ${response.status})`);
    const text = await response.text();
    return { text, bytes: new TextEncoder().encode(text).byteLength };
  }
}

function accBuildings(snap: AccessibilitySnapshot): Record<string, string> {
  return snap.buildings ?? {};
}

function clampLimit(value: unknown, fallback: number, max = 100): number {
  const num = typeof value === "number" && Number.isFinite(value) ? Math.floor(value) : fallback;
  return Math.max(1, Math.min(max, num));
}

function norm(value: unknown): string {
  return typeof value === "string" ? value.normalize("NFKC").trim().toLowerCase() : "";
}

function matchesText(query: string, fields: (string | null | undefined)[]): boolean {
  if (!query) return true;
  const tokens = query.normalize("NFKC").toLowerCase().split(/\s+/).filter(Boolean);
  const haystack = fields.filter(Boolean).join(" ").normalize("NFKC").toLowerCase();
  return tokens.every(token => haystack.includes(token));
}

function distanceMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function latLonToLocal(center: Point, lat: number, lon: number): Point {
  const [centerLat, centerLon] = center;
  const lonScale = METERS_PER_DEGREE * Math.cos((centerLat * Math.PI) / 180);
  return [(lon - centerLon) * lonScale, (centerLat - lat) * METERS_PER_DEGREE];
}

function localToLatLon(center: Point, x: number, z: number): [number, number] {
  const [centerLat, centerLon] = center;
  const lonScale = METERS_PER_DEGREE * Math.cos((centerLat * Math.PI) / 180);
  return [
    Math.round((centerLat - z / METERS_PER_DEGREE) * 1e6) / 1e6,
    Math.round((centerLon + x / lonScale) * 1e6) / 1e6,
  ];
}

function parseOptionalNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function parseCampusList(value: unknown, allowed: readonly BaseCampusId[] = BASE_CAMPUSES): BaseCampusId[] {
  const raw = norm(value);
  if (!raw || raw === "all") return [...allowed];
  if ((allowed as readonly string[]).includes(raw)) return [raw as BaseCampusId];
  throw new Error(`Invalid campus '${String(value)}'. Expected one of: ${allowed.join(", ")}, all.`);
}

function combinedFrame(): { center: Point; width: number; depth: number } {
  const [west, south, east, north] = combinedBounds;
  const lat = (south + north) / 2;
  const lon = (west + east) / 2;
  const factor = METERS_PER_DEGREE * Math.cos((lat * Math.PI) / 180);
  return {
    center: [lat, lon],
    width: Math.round((east - west) * factor),
    depth: Math.round((north - south) * METERS_PER_DEGREE),
  };
}

function featureSummary(campus: Campus, feature: Feature, includeGeometry: boolean, dist?: number) {
  const region = campus.id === "cuhk" && feature.kind === "building" ? cuhkBuildingRegion(feature) : undefined;
  return {
    campus: campus.id,
    id: feature.id,
    kind: feature.kind,
    name: feature.name,
    localName: feature.localName ?? null,
    nameAliases: feature.nameAliases ?? null,
    category: feature.category,
    ...(region ? { region } : {}),
    lat: feature.lat,
    lon: feature.lon,
    height_m: feature.height,
    height_estimated: feature.heightEstimated,
    ...(feature.heightSource ? { height_source: feature.heightSource } : {}),
    ...(feature.levels ? { levels: feature.levels } : {}),
    ...(feature.area !== undefined ? { area_m2: feature.area } : {}),
    ...(feature.locationNote ? { location_note: feature.locationNote } : {}),
    ...(dist !== undefined ? { distance_m: Math.round(dist * 10) / 10 } : {}),
    ...(includeGeometry ? { points: feature.points, ...(feature.holes ? { holes: feature.holes } : {}) } : {}),
  };
}

const TOOL_DEFINITIONS: readonly ToolDefinition[] = [
  {
    name: "list_datasets",
    description:
      `List all ${MCP_DATASETS.length} datasets and downloadable binary/3D assets in the Campus Digital Twin (campuses, buildings, food, transit, accessibility, HKSTP companies, CUHK hostels, timetable, indoor maps, pedestrian graphs, CCTV, visual impairment, Braille/Jyutping, DTM terrain, point clouds, 3D GLB models, aerial orthophotos) with live download URLs and licenses.`,
    inputSchema: {
      type: "object",
      properties: {
        category: {
          type: "string",
          enum: [
            "campuses", "buildings_supplement", "food", "transit", "accessibility",
            "companies", "hostels", "timetable", "indoor", "pedestrian_graph",
            "cctv", "visual_impairment", "braille", "terrain", "point_clouds",
            "3d_models", "aerial_imagery",
          ],
          description: "Optional dataset category filter.",
        },
        campus: {
          type: "string",
          enum: ["cuhk", "hkstp", "csw", "combined", "hk"],
          description: "Optional campus/region filter.",
        },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "list_campuses",
    description:
      "List all mapped campuses (CUHK, HKSTP, Cheung Sha Wan, and Combined CUHK+HKSTP) with bounding dimensions, center coordinates, feature counts by kind, and available data layers.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "search_buildings",
    description:
      "Search and filter buildings or map features (roads, parks, water) across CUHK, HKSTP, and Cheung Sha Wan. Supports English/Chinese text search, CUHK college region, height/area bounds, proximity search, and optional LandsD iB1000 supplementary footprints.",
    inputSchema: {
      type: "object",
      properties: {
        campus: { type: "string", enum: ["cuhk", "hkstp", "csw", "all"], description: "Campus to search (default 'all')." },
        query: { type: "string", description: "English or Chinese name, alias, OSM ID, or note substring." },
        kind: { type: "string", enum: ["building", "road", "park", "water", "all"], description: "Feature kind (default 'building')." },
        category: { type: "string", description: "Feature category substring (e.g. 'dormitory', 'university', 'plaza', 'steps')." },
        region: { type: "string", description: "CUHK college region slug (e.g. 'new-asia', 'chung-chi', 'united', 'shaw')." },
        min_height_m: { type: "number", description: "Minimum building height in metres." },
        max_height_m: { type: "number", description: "Maximum building height in metres." },
        min_area_m2: { type: "number", description: "Minimum footprint area in square metres." },
        near_lat: { type: "number", description: "Latitude for proximity filter/sorting." },
        near_lon: { type: "number", description: "Longitude for proximity filter/sorting." },
        radius_m: { type: "number", description: "Max distance in metres from (near_lat, near_lon)." },
        include_supplement: { type: "boolean", description: "Also search LandsD iB1000 supplementary footprints (*-buildings.json). Default false." },
        include_geometry: { type: "boolean", description: "Include local [x, z] footprint polygon points. Default false." },
        sort_by: { type: "string", enum: ["relevance", "height_desc", "area_desc", "distance", "name"], description: "Sort order (default 'relevance')." },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "Max rows to return (default 25)." },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "get_building",
    description:
      "Get full details for a single building by OSM/LandsD ID or name, enriched with CUHK college region, wheelchair rating, nearby accessibility devices (within 100m), nearby food places (within 100m), and CUHK timetable room count.",
    inputSchema: {
      type: "object",
      properties: {
        campus: { type: "string", enum: ["cuhk", "hkstp", "csw"], description: "Campus containing the building." },
        id: { type: "string", description: "Exact feature ID (e.g. 'way/201907994')." },
        name: { type: "string", description: "Building English or Chinese name (used if id is omitted)." },
        include_geometry: { type: "boolean", description: "Include polygon points (default false)." },
      },
      required: ["campus"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "search_food",
    description:
      "Search canteens, cafes, restaurants, and food amenities across CUHK and HKSTP by name, cuisine, kind, wheelchair access, or proximity.",
    inputSchema: {
      type: "object",
      properties: {
        campus: { type: "string", enum: ["cuhk", "hkstp", "all"], description: "Campus to search (default 'all')." },
        query: { type: "string", description: "Name, Chinese name, cuisine, or operator substring." },
        kind: { type: "string", description: "Amenity kind (e.g. 'restaurant', 'cafe', 'fast_food', 'canteen')." },
        wheelchair: { type: "string", description: "Wheelchair tag filter (e.g. 'yes', 'limited')." },
        near_lat: { type: "number" },
        near_lon: { type: "number" },
        radius_m: { type: "number" },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "Default 30." },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "search_bus_stops",
    description:
      "Search bus stops, interchanges, and CUHK campus shuttle stops across CUHK, HKSTP, and Cheung Sha Wan by name, route number, shelter, tactile paving, wheelchair access, or proximity.",
    inputSchema: {
      type: "object",
      properties: {
        campus: { type: "string", enum: ["cuhk", "hkstp", "csw", "all"], description: "Campus to search (default 'all')." },
        query: { type: "string", description: "Stop English or Chinese name substring." },
        route: { type: "string", description: "Bus or CUHK shuttle route filter (e.g. '1A', '2', 'N', '272K')." },
        shelter: { type: "string", description: "Shelter tag filter (e.g. 'yes')." },
        tactile_paving: { type: "string", description: "Tactile paving tag filter (e.g. 'yes')." },
        wheelchair: { type: "string", description: "Wheelchair tag filter (e.g. 'yes')." },
        official_shuttle_only: { type: "boolean", description: "Only return official CUHK campus shuttle stops." },
        near_lat: { type: "number" },
        near_lon: { type: "number" },
        radius_m: { type: "number" },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "Default 30." },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "search_accessibility",
    description:
      "Search CUHK accessibility devices (lifts, escalators, accessible toilets, entrances, tactile crossings, kerbs) and Access5yee community ramp reports (with working/broken status), plus per-building wheelchair ratings.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Name, Chinese name, or note substring." },
        kind: { type: "string", description: "Device kind (e.g. 'ramp', 'entrance', 'lift', 'toilet', 'escalator')." },
        status: { type: "string", description: "Community report status (e.g. 'working', 'broken')." },
        source: { type: "string", enum: ["osm", "community", "all"], description: "Filter by data source (default 'all')." },
        near_lat: { type: "number" },
        near_lon: { type: "number" },
        radius_m: { type: "number" },
        include_buildings: { type: "boolean", description: "Include per-building wheelchair tag map (default false)." },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "Default 40." },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "search_hkstp_companies",
    description:
      "Search the 1,290 companies in the HKSTP directory by company name or technology cluster category, or aggregate company counts per technology cluster.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Company name substring." },
        category: { type: "string", description: "Technology cluster substring (e.g. 'Biomedical', 'AI', 'Robotics', 'FinTech')." },
        group_by_category: { type: "boolean", description: "Return counts per technology cluster instead of company rows." },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "Default 30." },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "query_cuhk_hostels",
    description:
      "Query student hostels across the nine CUHK colleges with place counts, OSM building IDs, published capacity notes, and official source links.",
    inputSchema: {
      type: "object",
      properties: {
        college: { type: "string", description: "College English or Chinese name substring (e.g. 'New Asia', 'Chung Chi', '崇基')." },
        query: { type: "string", description: "Hostel English or Chinese name substring." },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "query_cuhk_timetable",
    description:
      "Query the CUHK course timetable (4,432 courses, 11,927 meetings, 63 venues, 424 rooms, 16 terms) by course code/title, venue building, room, term, date, or time of day.",
    inputSchema: {
      type: "object",
      properties: {
        course: { type: "string", description: "Course code or title substring (e.g. 'CSCI', 'ACCT1111', 'Machine Learning')." },
        venue: { type: "string", description: "Venue building name or OSM feature ID substring." },
        room: { type: "string", description: "Room label substring (e.g. 'ERB', 'YIA LT')." },
        term: { type: "string", description: "Term substring (e.g. '2026-27 Term 1')." },
        date: { type: "string", description: "Exact date YYYY-MM-DD to filter scheduled meetings." },
        time: { type: "string", description: "Time HH:MM (24-hour) to filter meetings active at that minute (requires date)." },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "Default 30." },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "query_indoor_maps",
    description:
      "Query indoor floor plans for 10 CUHK library/campus venues (4,723 features) and University MTR Station (237 features): list venues & floors, or search rooms, gates, lifts, toilets, and points of interest.",
    inputSchema: {
      type: "object",
      properties: {
        source: { type: "string", enum: ["cuhk", "mtr", "all"], description: "Indoor dataset source (default 'all')." },
        list_venues: { type: "boolean", description: "Return only the directory of venues, buildings, and floors." },
        venue: { type: "string", description: "Venue or building name/ID substring." },
        floor: { type: "string", description: "Floor name, ordinal, or levelShort (e.g. '2F', 'G', 'C', '0')." },
        kind: { type: "string", enum: ["floor", "building", "unit", "gate", "place", "all"], description: "Feature kind filter (default 'all')." },
        query: { type: "string", description: "English/Chinese name or category substring (e.g. 'toilet', 'lift', 'study', 'exit')." },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "Default 30." },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "query_pedestrian_graph",
    description:
      "Query walkable pedestrian networks (CUHK & HKSTP) for summary statistics, filtered edges (highway, grade %, crossings, tactile paving, escalators), or compute a shortest walking route between two buildings/coordinates on CUHK, HKSTP, or CSW (with optional step-free routing).",
    inputSchema: {
      type: "object",
      properties: {
        campus: { type: "string", enum: ["cuhk", "hkstp", "csw"], description: "Campus (default 'cuhk'; note pedestrian graph stats/edges exist for 'cuhk' and 'hkstp', while 'route' works for all three)." },
        mode: { type: "string", enum: ["summary", "edges", "route"], description: "Operation mode (default 'summary', or 'route' when from & to are given)." },
        from: { type: "string", description: "Route origin: building ID, building name, or 'lat,lon'." },
        to: { type: "string", description: "Route destination: building ID, building name, or 'lat,lon'." },
        avoid_steps: { type: "boolean", description: "Avoid stairways/steps when routing (default false)." },
        highway: { type: "string", description: "Filter edges by OSM highway type (e.g. 'steps', 'footway', 'pedestrian')." },
        min_grade_pct: { type: "number", description: "Minimum absolute ground grade % for edge filter." },
        crossing: { type: "boolean", description: "Filter edges to crossings only." },
        tactile_paving: { type: "boolean", description: "Filter edges with tactile paving." },
        escalator: { type: "boolean", description: "Filter edges that are escalators." },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "Max edges to return (default 30)." },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "get_terrain_elevation",
    description:
      "Sample the 5m LandsD Digital Terrain Model (*-terrain.bin) for CUHK, HKSTP, Cheung Sha Wan, or Combined at one or more WGS84 [lat, lon] points or a named building, returning ground elevation in metres above Hong Kong Principal Datum (HKPD).",
    inputSchema: {
      type: "object",
      properties: {
        campus: { type: "string", enum: ["cuhk", "hkstp", "csw", "combined"], description: "Terrain grid to sample." },
        points: {
          type: "array",
          items: {
            type: "object",
            properties: {
              lat: { type: "number" },
              lon: { type: "number" },
              label: { type: "string" },
            },
            required: ["lat", "lon"],
          },
          maxItems: 50,
          description: "List of WGS84 points to sample.",
        },
        building: { type: "string", description: "Optional building ID or name (for cuhk/hkstp/csw) to sample at its centroid." },
      },
      required: ["campus"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "query_hk_datasets",
    description:
      "Query Hong Kong auxiliary datasets bundled in the digital twin: 'td_cctv' (live Transport Department traffic cameras around CUHK/HKSTP), 'vi_hk' (Hong Kong visual impairment heat map across 18 districts, organisations, and simplified GeoJSON boundaries), and 'braille' (UEB Grade 1 Braille dictionary and 30,199-character Cantonese Jyutping lookup).",
    inputSchema: {
      type: "object",
      properties: {
        dataset: { type: "string", enum: ["td_cctv", "vi_hk", "braille"], description: "Which Hong Kong dataset to query." },
        query: { type: "string", description: "Text filter (camera name, district, organisation, or Braille entry)." },
        district: { type: "string", description: "District filter for td_cctv or vi_hk (English or Chinese)." },
        text: { type: "string", description: "For dataset='braille': Chinese text to convert character-by-character into LSHK Jyutping readings." },
        include_geojson: { type: "boolean", description: "For dataset='vi_hk': include simplified WGS84 GeoJSON polygon for matched district(s) (default false)." },
        near_lat: { type: "number", description: "Latitude for proximity filter on td_cctv." },
        near_lon: { type: "number", description: "Longitude for proximity filter on td_cctv." },
        radius_m: { type: "number", description: "Max distance in metres for td_cctv." },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "Default 30." },
      },
      required: ["dataset"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
];

async function loadEnrichedCampus(cache: DataCache, campusId: BaseCampusId): Promise<{ baseCampus: Campus; campus: Campus }> {
  const baseCampus = await cache.json<Campus>(`${campusId}.json`);
  const sup = await cache.json<CswBuildingSupplement>(`${campusId}-buildings.json`);
  return { baseCampus, campus: enrichCampusBuildings(baseCampus, sup) };
}

function hasExactFeatureName(feature: Feature, normalizedQuery: string): boolean {
  if (norm(feature.name) === normalizedQuery || norm(feature.localName) === normalizedQuery) return true;
  return (feature.nameAliases ?? []).some(alias => norm(alias) === normalizedQuery);
}

function resolveRouteEndpoint(campus: Campus, spec: string): { label: string; point: Point; featureId?: string } {
  const trimmed = spec.trim();
  const coordMatch = trimmed.match(/^(?:pt:)?(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
  if (coordMatch) {
    const lat = Number(coordMatch[1]);
    const lon = Number(coordMatch[2]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
      throw new Error(`Invalid coordinate '${spec}'.`);
    }
    const point = latLonToLocal(campus.center, lat, lon);
    return { label: `${lat.toFixed(6)},${lon.toFixed(6)}`, point };
  }
  const byId = campus.features.find(f => f.id === trimmed);
  if (byId) {
    const ep = featureEndpoint(byId);
    return { label: byId.name || byId.localName || byId.id, point: ep.point, featureId: byId.id };
  }
  const q = norm(trimmed);
  const exact = campus.features.find(f => f.kind === "building" && hasExactFeatureName(f, q));
  const partial =
    exact ??
    campus.features.find(
      f =>
        f.kind === "building" &&
        matchesText(q, [f.name, f.localName, ...(f.nameAliases ?? [])]),
    );
  if (!partial) throw new Error(`Could not resolve '${spec}' in campus '${campus.id}'. Provide a building ID, building name, or 'lat,lon'.`);
  const ep = featureEndpoint(partial);
  return { label: partial.name || partial.localName || partial.id, point: ep.point, featureId: partial.id };
}

async function callTool(
  name: string,
  args: Record<string, unknown>,
  cache: DataCache,
  origin: string,
): Promise<unknown> {
  switch (name) {
    case "list_datasets": {
      const cat = norm(args.category) as DatasetCategory | "";
      const campus = norm(args.campus);
      const filtered = MCP_DATASETS.filter(d => (!cat || d.category === cat) && (!campus || d.campus === campus));
      return {
        total: filtered.length,
        origin,
        datasets: filtered.map((d: DatasetEntry) => ({
          filename: d.filename,
          category: d.category,
          campus: d.campus,
          format: d.format,
          download_url: `${origin}/data/${d.filename}`,
          resource_uri: d.readableAsResource ? `campus-twin://data/${d.filename}` : null,
          description: d.description,
          license: d.license,
          recommended_tool: d.recommendedTool,
        })),
      };
    }

    case "list_campuses": {
      const campuses = await Promise.all(
        BASE_CAMPUSES.map(async id => {
          const campus = await cache.json<Campus>(`${id}.json`);
          const counts = { building: 0, road: 0, park: 0, water: 0 };
          for (const f of campus.features) counts[f.kind] = (counts[f.kind] ?? 0) + 1;
          const layers = MCP_DATASETS.filter(d => d.campus === id).map(d => d.category);
          return {
            id: campus.id,
            name: campus.name,
            subtitle: campus.subtitle,
            center: { lat: campus.center[0], lon: campus.center[1] },
            width_m: campus.width,
            depth_m: campus.depth,
            fetched_at: campus.fetchedAt,
            feature_counts: counts,
            available_layers: [...new Set(layers)],
          };
        }),
      );
      const comb = combinedFrame();
      return {
        campuses: [
          ...campuses,
          {
            id: "combined",
            name: "Hong Kong Science Park and CUHK",
            subtitle: "Pak Shek Kok to Ma Liu Shui · Combined view",
            center: { lat: comb.center[0], lon: comb.center[1] },
            width_m: comb.width,
            depth_m: comb.depth,
            available_layers: [...new Set(MCP_DATASETS.filter(d => d.campus === "combined").map(d => d.category))],
          },
        ],
      };
    }

    case "search_buildings": {
      const campusIds = parseCampusList(args.campus);
      const query = norm(args.query);
      const kind = norm(args.kind) || "building";
      const category = norm(args.category);
      const region = norm(args.region);
      const minHeight = parseOptionalNumber(args.min_height_m);
      const maxHeight = parseOptionalNumber(args.max_height_m);
      const minArea = parseOptionalNumber(args.min_area_m2);
      const nearLat = parseOptionalNumber(args.near_lat);
      const nearLon = parseOptionalNumber(args.near_lon);
      const radiusM = parseOptionalNumber(args.radius_m);
      const includeSupplement = Boolean(args.include_supplement);
      const includeGeometry = Boolean(args.include_geometry);
      const sortBy = norm(args.sort_by) || (nearLat !== undefined && nearLon !== undefined ? "distance" : "relevance");
      const limit = clampLimit(args.limit, 25);

      type Hit = { campus: Campus; feature: Feature; score: number; dist?: number };
      const hits: Hit[] = [];

      for (const id of campusIds) {
        const { baseCampus, campus } = await loadEnrichedCampus(cache, id);
        const list: Feature[] = includeSupplement
          ? campus.features
          : campus.features.slice(0, baseCampus.features.length);
        for (const feature of list) {
          if (kind !== "all" && feature.kind !== kind) continue;
          if (category && !feature.category.toLowerCase().includes(category)) continue;
          if (region) {
            if (id !== "cuhk" || feature.kind !== "building") continue;
            if (cuhkBuildingRegion(feature) !== region) continue;
          }
          if (minHeight !== undefined && feature.height < minHeight) continue;
          if (maxHeight !== undefined && feature.height > maxHeight) continue;
          if (minArea !== undefined && (feature.area ?? 0) < minArea) continue;
          if (
            query &&
            !matchesText(query, [feature.id, feature.name, feature.localName, feature.locationNote, ...(feature.nameAliases ?? [])])
          ) {
            continue;
          }
          let dist: number | undefined;
          if (nearLat !== undefined && nearLon !== undefined) {
            dist = distanceMeters(nearLat, nearLon, feature.lat, feature.lon);
            if (radiusM !== undefined && dist > radiusM) continue;
          }
          let score = 0;
          if (query) {
            const n = norm(feature.name);
            const ln = norm(feature.localName);
            if (hasExactFeatureName(feature, query) || norm(feature.id) === query) score = 100;
            else if (n.startsWith(query) || ln.startsWith(query)) score = 60;
            else score = 20;
          } else {
            score = feature.name ? 10 : 0;
          }
          hits.push({ campus, feature, score, dist });
        }
      }

      hits.sort((a, b) => {
        if (sortBy === "height_desc") return b.feature.height - a.feature.height;
        if (sortBy === "area_desc") return (b.feature.area ?? 0) - (a.feature.area ?? 0);
        if (sortBy === "distance") return (a.dist ?? Infinity) - (b.dist ?? Infinity);
        if (sortBy === "name") return (a.feature.name || a.feature.id).localeCompare(b.feature.name || b.feature.id);
        return b.score - a.score || (b.feature.area ?? 0) - (a.feature.area ?? 0);
      });

      return {
        total_matches: hits.length,
        returned: Math.min(limit, hits.length),
        truncated: hits.length > limit,
        results: hits.slice(0, limit).map(h => featureSummary(h.campus, h.feature, includeGeometry, h.dist)),
      };
    }

    case "get_building": {
      const [campusId] = parseCampusList(args.campus);
      const id = typeof args.id === "string" ? args.id.trim() : "";
      const nameQuery = norm(args.name);
      if (!id && !nameQuery) throw new Error("Provide either 'id' or 'name'.");
      const { campus } = await loadEnrichedCampus(cache, campusId);
      let feature: Feature | undefined;
      if (id) {
        feature = campus.features.find(f => f.id === id);
      } else {
        const buildingsOnly = campus.features.filter(f => f.kind === "building");
        feature =
          buildingsOnly.find(f => hasExactFeatureName(f, nameQuery)) ??
          buildingsOnly.find(f => matchesText(nameQuery, [f.name, f.localName, ...(f.nameAliases ?? [])])) ??
          campus.features.find(f => hasExactFeatureName(f, nameQuery)) ??
          campus.features.find(f => matchesText(nameQuery, [f.name, f.localName, ...(f.nameAliases ?? [])]));
      }
      if (!feature) return { found: false, campus: campusId, query: id || nameQuery };

      const enriched: Record<string, unknown> = {
        found: true,
        building: featureSummary(campus, feature, Boolean(args.include_geometry)),
      };

      if (campusId === "cuhk" || campusId === "hkstp") {
        const food = await cache.json<FoodSnapshot>(`${campusId}-food.json`);
        enriched.nearby_food = food.places
          .map(p => ({ ...p, distance_m: Math.round(distanceMeters(feature.lat, feature.lon, p.lat, p.lon)) }))
          .filter(p => p.distance_m <= 100)
          .sort((a, b) => a.distance_m - b.distance_m)
          .slice(0, 10);
      }

      if (campusId === "cuhk") {
        const acc = await cache.json<AccessibilitySnapshot>("cuhk-accessibility.json");
        enriched.wheelchair = acc.buildings?.[feature.id] ?? null;
        enriched.nearby_accessibility_devices = acc.devices
          .map(d => ({ ...d, distance_m: Math.round(distanceMeters(feature.lat, feature.lon, d.lat, d.lon)) }))
          .filter(d => d.distance_m <= 100)
          .sort((a, b) => a.distance_m - b.distance_m)
          .slice(0, 15);
        const tt = await cache.json<Timetable>("cuhk-timetable.json");
        const venueIdx = tt.venues.findIndex(([, fid]) => fid === feature.id);
        if (venueIdx >= 0) {
          const rooms = tt.rooms.filter(([v]) => v === venueIdx).map(([, loc]) => loc);
          enriched.timetable_venue = { name: tt.venues[venueIdx][0], room_count: rooms.length, rooms: rooms.slice(0, 20) };
        }
      }

      return enriched;
    }

    case "search_food": {
      const campusIds = parseCampusList(args.campus, ["cuhk", "hkstp"]);
      const query = norm(args.query);
      const kind = norm(args.kind);
      const wheelchair = norm(args.wheelchair);
      const nearLat = parseOptionalNumber(args.near_lat);
      const nearLon = parseOptionalNumber(args.near_lon);
      const radiusM = parseOptionalNumber(args.radius_m);
      const limit = clampLimit(args.limit, 30);

      const results: Record<string, unknown>[] = [];
      for (const id of campusIds) {
        const snap = await cache.json<FoodSnapshot>(`${id}-food.json`);
        for (const p of snap.places) {
          if (kind && p.kind.toLowerCase() !== kind) continue;
          if (wheelchair && (p.tags.wheelchair ?? "").toLowerCase() !== wheelchair) continue;
          if (query && !matchesText(query, [p.name, p.localName, p.kind, p.tags.cuisine, p.tags.operator, p.tags.brand])) continue;
          let dist: number | undefined;
          if (nearLat !== undefined && nearLon !== undefined) {
            dist = distanceMeters(nearLat, nearLon, p.lat, p.lon);
            if (radiusM !== undefined && dist > radiusM) continue;
          }
          results.push({
            campus: id,
            id: p.id,
            name: p.name,
            localName: p.localName ?? null,
            kind: p.kind,
            lat: p.lat,
            lon: p.lon,
            tags: p.tags,
            ...(dist !== undefined ? { distance_m: Math.round(dist) } : {}),
          });
        }
      }
      if (nearLat !== undefined && nearLon !== undefined) {
        results.sort(
          (a, b) =>
            (typeof a.distance_m === "number" ? a.distance_m : Infinity) -
            (typeof b.distance_m === "number" ? b.distance_m : Infinity),
        );
      }
      return { total_matches: results.length, returned: Math.min(limit, results.length), truncated: results.length > limit, places: results.slice(0, limit) };
    }

    case "search_bus_stops": {
      const campusIds = parseCampusList(args.campus);
      const query = norm(args.query);
      const route = norm(args.route);
      const shelter = norm(args.shelter);
      const tactile = norm(args.tactile_paving);
      const wheelchair = norm(args.wheelchair);
      const officialOnly = Boolean(args.official_shuttle_only);
      const nearLat = parseOptionalNumber(args.near_lat);
      const nearLon = parseOptionalNumber(args.near_lon);
      const radiusM = parseOptionalNumber(args.radius_m);
      const limit = clampLimit(args.limit, 30);

      const results: Record<string, unknown>[] = [];
      for (const id of campusIds) {
        const snap = await cache.json<BusSnapshot>(`${id}-bus.json`);
        for (const s of snap.stops) {
          const extra = s as unknown as { stationRoutes?: string[]; official?: string };
          const allRoutes = [...(s.routes ?? []), ...(extra.stationRoutes ?? [])];
          if (officialOnly && !extra.official) continue;
          if (shelter && (s.tags.shelter ?? "").toLowerCase() !== shelter) continue;
          if (tactile && (s.tags.tactile_paving ?? "").toLowerCase() !== tactile) continue;
          if (wheelchair && (s.tags.wheelchair ?? "").toLowerCase() !== wheelchair) continue;
          if (route && !allRoutes.some(r => r.toLowerCase() === route)) continue;
          if (query && !matchesText(query, [s.name, s.localName, extra.official, ...allRoutes])) continue;
          let dist: number | undefined;
          if (nearLat !== undefined && nearLon !== undefined) {
            dist = distanceMeters(nearLat, nearLon, s.lat, s.lon);
            if (radiusM !== undefined && dist > radiusM) continue;
          }
          results.push({
            campus: id,
            id: s.id,
            name: s.name,
            localName: s.localName ?? null,
            kind: s.kind,
            routes: [...new Set(allRoutes)],
            ...(extra.official ? { official_shuttle_stop: extra.official } : {}),
            lat: s.lat,
            lon: s.lon,
            tags: s.tags,
            ...(dist !== undefined ? { distance_m: Math.round(dist) } : {}),
          });
        }
      }
      if (nearLat !== undefined && nearLon !== undefined) {
        results.sort(
          (a, b) =>
            (typeof a.distance_m === "number" ? a.distance_m : Infinity) -
            (typeof b.distance_m === "number" ? b.distance_m : Infinity),
        );
      }
      return { total_matches: results.length, returned: Math.min(limit, results.length), truncated: results.length > limit, stops: results.slice(0, limit) };
    }

    case "search_accessibility": {
      const snap = await cache.json<AccessibilitySnapshot>("cuhk-accessibility.json");
      const query = norm(args.query);
      const kind = norm(args.kind);
      const status = norm(args.status);
      const source = norm(args.source) || "all";
      const nearLat = parseOptionalNumber(args.near_lat);
      const nearLon = parseOptionalNumber(args.near_lon);
      const radiusM = parseOptionalNumber(args.radius_m);
      const limit = clampLimit(args.limit, 40);

      const byKind: Record<string, number> = {};
      const byStatus: Record<string, number> = {};
      const matched: Record<string, unknown>[] = [];

      for (const d of snap.devices) {
        const extra = d as unknown as { source?: string; status?: string; note?: string; reportedAt?: string };
        const isCommunity = extra.source === "access5yee" || d.id.startsWith("access5yee/");
        if (source === "community" && !isCommunity) continue;
        if (source === "osm" && isCommunity) continue;
        if (kind && d.kind.toLowerCase() !== kind) continue;
        if (status && (extra.status ?? "").toLowerCase() !== status) continue;
        if (query && !matchesText(query, [d.name, d.localName, d.kind, extra.note, extra.status])) continue;
        let dist: number | undefined;
        if (nearLat !== undefined && nearLon !== undefined) {
          dist = distanceMeters(nearLat, nearLon, d.lat, d.lon);
          if (radiusM !== undefined && dist > radiusM) continue;
        }
        byKind[d.kind] = (byKind[d.kind] ?? 0) + 1;
        if (extra.status) byStatus[extra.status] = (byStatus[extra.status] ?? 0) + 1;
        matched.push({
          ...d,
          ...(dist !== undefined ? { distance_m: Math.round(dist) } : {}),
        });
      }
      if (nearLat !== undefined && nearLon !== undefined) {
        matched.sort(
          (a, b) =>
            (typeof a.distance_m === "number" ? a.distance_m : Infinity) -
            (typeof b.distance_m === "number" ? b.distance_m : Infinity),
        );
      }
      return {
        campus: "cuhk",
        total_matches: matched.length,
        returned: Math.min(limit, matched.length),
        truncated: matched.length > limit,
        counts_by_kind: byKind,
        counts_by_status: byStatus,
        devices: matched.slice(0, limit),
        ...(args.include_buildings ? { building_wheelchair_ratings: accBuildings(snap) } : { building_wheelchair_count: Object.keys(accBuildings(snap)).length }),
      };
    }

    case "search_hkstp_companies": {
      const snap = await cache.json<CompaniesSnapshot>("hkstp-companies.json");
      const query = norm(args.query);
      const category = norm(args.category);
      const limit = clampLimit(args.limit, 30);

      const matched = snap.companies.filter(c => {
        if (query && !matchesText(query, [c.name])) return false;
        if (category && !c.categories.some(cat => cat.toLowerCase().includes(category))) return false;
        return true;
      });

      if (args.group_by_category) {
        const counts = new Map<string, number>();
        for (const c of matched) {
          for (const cat of c.categories.length ? c.categories : ["Uncategorized"]) {
            counts.set(cat, (counts.get(cat) ?? 0) + 1);
          }
        }
        return {
          fetched_at: snap.fetchedAt,
          total_companies: matched.length,
          clusters: [...counts.entries()]
            .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
            .map(([cluster, count]) => ({ category: cluster, count })),
        };
      }

      return {
        fetched_at: snap.fetchedAt,
        total_matches: matched.length,
        returned: Math.min(limit, matched.length),
        truncated: matched.length > limit,
        companies: matched.slice(0, limit),
      };
    }

    case "query_cuhk_hostels": {
      const snap = await cache.json<HostelsSnapshot>("cuhk-hostels.json");
      const collegeFilter = norm(args.college);
      const query = norm(args.query);
      const colleges = snap.colleges
        .filter(c => !collegeFilter || matchesText(collegeFilter, [c.college, c.collegeZh]))
        .map(c => ({
          ...c,
          hostels: query ? c.hostels.filter(h => matchesText(query, [h.name, h.nameZh, h.osmId])) : c.hostels,
        }))
        .filter(c => c.hostels.length > 0 || !query);

      const totalHostels = colleges.reduce((sum, c) => sum + c.hostels.length, 0);
      const totalPlaces = colleges.reduce(
        (sum, c) => sum + c.hostels.reduce((s, h) => s + (typeof h.places === "number" ? h.places : 0), 0),
        0,
      );
      return { fetched_at: snap.fetchedAt, college_count: colleges.length, hostel_count: totalHostels, listed_places_sum: totalPlaces, colleges };
    }

    case "query_cuhk_timetable": {
      const tt = await cache.json<Timetable>("cuhk-timetable.json");
      const courseQ = norm(args.course);
      const venueQ = norm(args.venue);
      const roomQ = norm(args.room);
      const termQ = norm(args.term);
      const dateStr = typeof args.date === "string" ? args.date.trim() : "";
      const timeStr = typeof args.time === "string" ? args.time.trim() : "";
      const limit = clampLimit(args.limit, 30);

      let minuteFilter: number | null = null;
      if (timeStr) {
        const match = timeStr.match(/^(\d{1,2}):(\d{2})$/);
        if (!match) throw new Error("Invalid time format; expected HH:MM (24-hour).");
        minuteFilter = Number(match[1]) * 60 + Number(match[2]);
      }

      const matchingDateSets = dateStr ? tt.dates.map(list => list.includes(dateStr)) : null;
      const results: Record<string, unknown>[] = [];
      let total = 0;

      for (const [roomIdx, courseIdx, section, termIdx, start, end, datesIdx] of tt.meetings) {
        if (matchingDateSets && !matchingDateSets[datesIdx]) continue;
        if (minuteFilter !== null && !(start <= minuteFilter && minuteFilter < end)) continue;
        const term = tt.terms[termIdx];
        if (termQ && !term.toLowerCase().includes(termQ)) continue;
        const [code, title] = tt.courses[courseIdx];
        if (courseQ && !matchesText(courseQ, [code, title])) continue;
        const [venueIdx, roomLocation] = tt.rooms[roomIdx];
        const [venueName, featureId] = tt.venues[venueIdx];
        if (venueQ && !matchesText(venueQ, [venueName, featureId])) continue;
        if (roomQ && !roomLocation.toLowerCase().includes(roomQ)) continue;

        total++;
        if (results.length < limit) {
          results.push({
            code,
            title,
            section,
            term,
            venue: venueName,
            venue_feature_id: featureId,
            room: roomLocation,
            start_time: formatMinutes(start),
            end_time: formatMinutes(end),
            meeting_dates_count: tt.dates[datesIdx]?.length ?? 0,
            ...(dateStr ? { date: dateStr } : { sample_dates: (tt.dates[datesIdx] ?? []).slice(0, 5) }),
          });
        }
      }

      return {
        total_matches: total,
        returned: results.length,
        truncated: total > limit,
        available_terms: tt.terms,
        meetings: results,
      };
    }

    case "query_indoor_maps": {
      const source = norm(args.source) || "all";
      const listVenues = Boolean(args.list_venues);
      const venueQ = norm(args.venue);
      const floorQ = norm(args.floor);
      const kind = norm(args.kind) || "all";
      const query = norm(args.query);
      const limit = clampLimit(args.limit, 30);

      const venuesOut: Record<string, unknown>[] = [];
      const featuresOut: Record<string, unknown>[] = [];
      let totalFeatures = 0;

      if (source === "all" || source === "cuhk") {
        const snap = await cache.json<CuhkIndoorSnapshot>("cuhk-indoor.json");
        const buildingNameById = new Map<string, { venueId: string; venue: string; building: string }>();
        const floorInfoById = new Map<string, { code: string; ordinal: string }>();
        for (const v of snap.venues) {
          if (!venueQ || matchesText(venueQ, [v.id, v.name, ...v.buildings.flatMap(b => [b.id, b.name])])) {
            venuesOut.push({
              source: "cuhk",
              id: v.id,
              name: v.name,
              buildings: v.buildings.map(b => ({
                id: b.id,
                name: b.name,
                bbox: b.bbox ?? null,
                floors: (b.floors ?? []).map(f => ({ id: f.id, code: f.code ?? f.name ?? null, ordinal: f.ordinal ?? null })),
              })),
            });
          }
          for (const b of v.buildings) {
            buildingNameById.set(b.id, { venueId: v.id, venue: v.name, building: b.name });
            for (const f of b.floors ?? []) {
              floorInfoById.set(f.id, {
                code: String(f.code ?? f.name ?? ""),
                ordinal: f.ordinal !== undefined && f.ordinal !== null ? String(f.ordinal) : "",
              });
            }
          }
        }

        if (!listVenues) {
          for (const f of snap.features) {
            const p = f.properties;
            const fKind = String(p.kind ?? "");
            if (kind !== "all" && fKind !== kind) continue;
            const bId = String(p.buildingId ?? p["ref:building"] ?? "");
            const meta = buildingNameById.get(bId);
            if (venueQ && !matchesText(venueQ, [meta?.venueId, bId, meta?.venue, meta?.building])) continue;
            const levelId = String(p["ref:level"] ?? (fKind === "floor" ? p.id ?? "" : ""));
            const fInfo = floorInfoById.get(levelId);
            const floorCode = fInfo?.code || (fKind === "floor" ? String(p.name ?? "") : "");
            const floorOrd = p.ordinal !== undefined && p.ordinal !== null ? String(p.ordinal) : fInfo?.ordinal ?? "";
            const floorLabel = floorCode || floorOrd;
            if (floorQ && ![floorCode, floorOrd, levelId].some(v => v && norm(v) === floorQ)) continue;
            const category = String(p.place ?? p.unit ?? p.category ?? "");
            if (
              query &&
              !matchesText(query, [
                String(p.name ?? ""),
                String(p["name:en"] ?? ""),
                String(p["name:zh-Hant"] ?? ""),
                String(p["name:zh-Hans"] ?? ""),
                category,
              ])
            ) {
              continue;
            }
            totalFeatures++;
            if (featuresOut.length < limit) {
              featuresOut.push({
                source: "cuhk",
                venue_id: meta?.venueId ?? null,
                venue: meta?.venue ?? null,
                building_id: bId || null,
                building: meta?.building ?? null,
                floor: floorLabel || null,
                kind: fKind,
                id: p.id ?? null,
                name: p.name ?? null,
                name_zh: p["name:zh-Hant"] ?? null,
                category: category || null,
                geometry_type: f.geometry?.type ?? null,
              });
            }
          }
        }
      }

      if (source === "all" || source === "mtr") {
        const mtr = await cache.json<MtrIndoorSnapshot>("cuhk-mtr-indoor.json");
        const levels = mtr.features
          .filter(f => f.properties.kind === "floor")
          .map(f => ({
            id: f.properties.id,
            name: f.properties.name,
            localName: f.properties.localName ?? null,
            levelShort: f.properties.levelShort ?? null,
            ordinal: f.properties.ordinal ?? null,
            levelZ: f.properties.levelZ ?? null,
          }));
        if (!venueQ || matchesText(venueQ, [mtr.venue.id, mtr.venue.name, mtr.venue.localName, "mtr"])) {
          venuesOut.push({ source: "mtr", ...mtr.venue, floors: levels });
        }
        if (!listVenues) {
          for (const f of mtr.features) {
            const p = f.properties;
            const fKind = String(p.kind ?? "");
            if (kind !== "all" && fKind !== kind) continue;
            if (
              venueQ &&
              !matchesText(venueQ, [
                mtr.venue.id,
                String(p["ref:venue"] ?? ""),
                String(p["ref:building"] ?? ""),
                mtr.venue.name,
                mtr.venue.localName,
                "mtr",
                String(p.building ?? ""),
              ])
            ) {
              continue;
            }
            const floorFields = [
              String(p.levelShort ?? ""),
              String(p.level ?? ""),
              String(p.ordinal ?? ""),
              ...(fKind === "floor" ? [String(p.name ?? ""), String(p.localName ?? "")] : []),
            ];
            if (floorQ && !matchesText(floorQ, floorFields)) continue;
            if (query && !matchesText(query, [String(p.name ?? ""), String(p.localName ?? ""), String(p.category ?? "")])) continue;
            totalFeatures++;
            if (featuresOut.length < limit) {
              featuresOut.push({
                source: "mtr",
                venue: mtr.venue.name,
                floor: p.level ?? p.levelShort ?? p.ordinal ?? null,
                kind: fKind,
                id: p.id ?? null,
                name: p.name ?? null,
                localName: p.localName ?? null,
                category: p.category ?? null,
                geometry_type: f.geometry?.type ?? null,
              });
            }
          }
        }
      }

      if (listVenues) return { venue_count: venuesOut.length, venues: venuesOut };
      return {
        total_matches: totalFeatures,
        returned: featuresOut.length,
        truncated: totalFeatures > limit,
        features: featuresOut,
      };
    }

    case "query_pedestrian_graph": {
      const campusRaw = norm(args.campus) || "cuhk";
      const [campusId] = parseCampusList(campusRaw);
      const hasEndpoints = typeof args.from === "string" && typeof args.to === "string";
      const mode = norm(args.mode) || (hasEndpoints ? "route" : "summary");

      if (mode === "route") {
        if (typeof args.from !== "string" || typeof args.to !== "string") {
          throw new Error("Mode 'route' requires both 'from' and 'to' parameters.");
        }
        const { campus } = await loadEnrichedCampus(cache, campusId);
        const originEp = resolveRouteEndpoint(campus, args.from);
        const destEp = resolveRouteEndpoint(campus, args.to);
        const graph = buildWalkingGraph(campus);
        const avoidSteps = Boolean(args.avoid_steps);
        const route = findWalkingRoute(graph, campus.walkDetails, originEp.point, destEp.point, { avoidSteps });
        if (!route) {
          return {
            found: false,
            campus: campusId,
            from: originEp.label,
            to: destEp.label,
            avoid_steps: avoidSteps,
            reason: avoidSteps ? "No step-free walking path connects these endpoints." : "No walking path connects these endpoints.",
          };
        }
        return {
          found: true,
          campus: campusId,
          from: originEp.label,
          to: destEp.label,
          avoid_steps: avoidSteps,
          length_m: Math.round(route.length * 10) / 10,
          estimated_walk_minutes: Math.round((route.length / 80) * 10) / 10,
          snap_offsets_m: route.offsets.map(o => Math.round(o * 10) / 10),
          steps_segments: route.steps,
          crossings: route.crossings,
          tactile_paving_segments: route.tactile,
          waypoint_count: route.points.length,
          waypoints_latlon: route.points.map(([x, z]) => localToLatLon(campus.center, x, z)),
        };
      }

      if (campusId !== "cuhk" && campusId !== "hkstp") {
        throw new Error("Pedestrian graph snapshots exist for 'cuhk' and 'hkstp'. Use mode='route' for 'csw'.");
      }
      const graph = await cache.json<PedestrianGraphSnapshot>(`${campusId}-pedestrian-graph.json`);

      if (mode === "summary") {
        const byHighway = new Map<string, { segments: number; length_m: number }>();
        let crossingEdges = 0;
        let tactileEdges = 0;
        let escalatorEdges = 0;
        let maxAbsGrade = 0;
        for (const e of graph.edges) {
          const cur = byHighway.get(e.highway) ?? { segments: 0, length_m: 0 };
          cur.segments += 1;
          cur.length_m += e.lengthM;
          byHighway.set(e.highway, cur);
          if (e.crossing) crossingEdges++;
          if (e.tactilePaving && e.tactilePaving !== "no") tactileEdges++;
          if (e.escalator) escalatorEdges++;
          if (typeof e.groundGradePct === "number" && Number.isFinite(e.groundGradePct)) {
            maxAbsGrade = Math.max(maxAbsGrade, Math.abs(e.groundGradePct));
          }
        }
        const nodes = Object.values(graph.nodes);
        const liftNodes = nodes.filter(n => n.lift).length;
        return {
          campus: campusId,
          fetched_at: graph.fetchedAt,
          node_count: nodes.length,
          edge_count: graph.edges.length,
          connected_components: graph.componentSizes.length,
          largest_component_nodes: graph.componentSizes[0] ?? 0,
          lift_nodes: liftNodes,
          crossing_edges: crossingEdges,
          tactile_paving_edges: tactileEdges,
          escalator_edges: escalatorEdges,
          max_abs_grade_pct: Math.round(maxAbsGrade * 10) / 10,
          by_highway: [...byHighway.entries()]
            .sort((a, b) => b[1].length_m - a[1].length_m)
            .map(([hw, stat]) => ({ highway: hw, segments: stat.segments, length_m: Math.round(stat.length_m) })),
        };
      }

      const highway = norm(args.highway);
      const minGrade = parseOptionalNumber(args.min_grade_pct);
      const crossing = args.crossing === true;
      const tactile = args.tactile_paving === true;
      const escalator = args.escalator === true;
      const limit = clampLimit(args.limit, 30);

      const matched = graph.edges.filter(e => {
        if (highway && e.highway.toLowerCase() !== highway) return false;
        if (minGrade !== undefined && (typeof e.groundGradePct !== "number" || Math.abs(e.groundGradePct) < minGrade)) return false;
        if (crossing && !e.crossing) return false;
        if (tactile && (!e.tactilePaving || e.tactilePaving === "no")) return false;
        if (escalator && !e.escalator) return false;
        return true;
      });

      return {
        campus: campusId,
        total_matches: matched.length,
        returned: Math.min(limit, matched.length),
        truncated: matched.length > limit,
        edges: matched.slice(0, limit),
      };
    }

    case "get_terrain_elevation": {
      const campusRaw = norm(args.campus);
      if (!["cuhk", "hkstp", "csw", "combined"].includes(campusRaw)) {
        throw new Error("Parameter 'campus' must be one of: cuhk, hkstp, csw, combined.");
      }

      let center: Point;
      let width: number;
      let depth: number;
      let campusData: Campus | null = null;

      if (campusRaw === "combined") {
        ({ center, width, depth } = combinedFrame());
      } else {
        ({ campus: campusData } = await loadEnrichedCampus(cache, campusRaw as BaseCampusId));
        center = campusData.center;
        width = campusData.width;
        depth = campusData.depth;
      }

      const rawTerrain = await cache.buffer(`${campusRaw}-terrain.bin`);
      const grid: CampusTerrain = decodeCampusTerrain(width, depth, rawTerrain);

      const queryPoints: { lat: number; lon: number; label?: string }[] = [];
      if (Array.isArray(args.points)) {
        for (const pt of args.points.slice(0, 50)) {
          if (pt && typeof pt === "object" && typeof (pt as { lat?: unknown }).lat === "number" && typeof (pt as { lon?: unknown }).lon === "number") {
            const p = pt as { lat: number; lon: number; label?: string };
            queryPoints.push({ lat: p.lat, lon: p.lon, ...(typeof p.label === "string" ? { label: p.label } : {}) });
          }
        }
      }
      if (typeof args.building === "string" && args.building.trim()) {
        if (!campusData) throw new Error("Building lookup is supported for 'cuhk', 'hkstp', or 'csw' (not 'combined').");
        const ep = resolveRouteEndpoint(campusData, args.building);
        const [lat, lon] = localToLatLon(center, ep.point[0], ep.point[1]);
        queryPoints.push({ lat, lon, label: ep.label });
      }
      if (!queryPoints.length) throw new Error("Provide 'points' (array of {lat, lon}) or 'building'.");

      return {
        campus: campusRaw,
        datum: "Hong Kong Principal Datum (HKPD)",
        grid_resolution_m: 5,
        samples: queryPoints.map(pt => {
          const [x, z] = latLonToLocal(center, pt.lat, pt.lon);
          const inBounds = Math.abs(x) <= width / 2 && Math.abs(z) <= depth / 2;
          return {
            ...(pt.label ? { label: pt.label } : {}),
            lat: pt.lat,
            lon: pt.lon,
            local_x_m: Math.round(x * 100) / 100,
            local_z_m: Math.round(z * 100) / 100,
            in_bounds: inBounds,
            elevation_m: Math.round(terrainHeight(grid, x, z) * 100) / 100,
          };
        }),
      };
    }

    case "query_hk_datasets": {
      const dataset = norm(args.dataset);
      const query = norm(args.query);
      const district = norm(args.district);
      const limit = clampLimit(args.limit, 30);

      if (dataset === "td_cctv") {
        const snap = await cache.json<CctvSnapshot>("td-cctv.json");
        const nearLat = parseOptionalNumber(args.near_lat);
        const nearLon = parseOptionalNumber(args.near_lon);
        const radiusM = parseOptionalNumber(args.radius_m);
        let districtZhByEn: Map<string, string> | null = null;
        if (district) {
          const vi = await cache.json<ViHkSnapshot>("vi-hk.json");
          districtZhByEn = new Map(vi.districts.map(d => [d.en.toLowerCase(), d.zh]));
        }
        const matched = snap.cameras
          .map(c => {
            const dist = nearLat !== undefined && nearLon !== undefined ? distanceMeters(nearLat, nearLon, c.lat, c.lon) : undefined;
            return { ...c, ...(dist !== undefined ? { distance_m: Math.round(dist) } : {}) };
          })
          .filter(c => {
            if (district) {
              const en = c.district ?? "";
              const zh = districtZhByEn?.get(en.toLowerCase()) ?? "";
              if (!matchesText(district, [en, zh])) return false;
            }
            if (query && !matchesText(query, [c.id, c.name, c.localName, c.district, c.direction])) return false;
            if (radiusM !== undefined && c.distance_m !== undefined && c.distance_m > radiusM) return false;
            return true;
          });
        if (nearLat !== undefined && nearLon !== undefined) {
          matched.sort((a, b) => (a.distance_m ?? Infinity) - (b.distance_m ?? Infinity));
        }
        return {
          dataset: "td_cctv",
          fetched_at: snap.fetchedAt,
          total_matches: matched.length,
          returned: Math.min(limit, matched.length),
          cameras: matched.slice(0, limit),
        };
      }

      if (dataset === "vi_hk") {
        const snap = await cache.json<ViHkSnapshot>("vi-hk.json");
        const matched = snap.districts.filter(d => {
          if (district && !matchesText(district, [d.en, d.zh, d.broadArea, d.broadAreaZh, String(d.dc)])) return false;
          if (query) {
            const orgText = (d.orgs ?? []).flatMap(o => [o.en, o.zh, o.category, o.address]);
            if (!matchesText(query, [d.en, d.zh, d.broadArea, ...orgText])) return false;
          }
          return true;
        });

        let geojsonFeatures: Record<string, unknown>[] | undefined;
        if (args.include_geojson) {
          const geo = await cache.json<GeoJsonFeatureCollection>("hk-districts-simplified.geojson");
          const dcCodes = new Set(matched.map(d => String(d.dc)));
          const enNames = new Set(matched.map(d => d.en.toLowerCase()));
          geojsonFeatures = geo.features.filter(f => {
            const p = f.properties;
            return (
              dcCodes.has(String(p.dc ?? p.DC ?? p.code ?? "")) ||
              enNames.has(String(p.en ?? p.ENAME ?? p.name ?? "").toLowerCase())
            );
          });
        }

        return {
          dataset: "vi_hk",
          meta: snap.meta,
          published: snap.published,
          district_count: matched.length,
          districts: matched.slice(0, limit),
          ...(geojsonFeatures ? { geojson_features: geojsonFeatures } : {}),
        };
      }

      if (dataset === "braille") {
        if (typeof args.text === "string" && args.text.length > 0) {
          const jyut = await cache.json<JyutpingDictionary>("cantonese-jyutping.json");
          const chars = [...args.text.slice(0, 200)];
          return {
            dataset: "cantonese_jyutping",
            meta: jyut.meta,
            input: args.text.slice(0, 200),
            readings: chars.map(char => ({ char, jyutping: jyut.readings[char] ?? null })),
          };
        }
        const dict = await cache.json<BrailleDictionary>("braille-dictionary.json");
        const entries = query
          ? dict.entries.filter(e => JSON.stringify(e).toLowerCase().includes(query))
          : dict.entries;
        return {
          dataset: "braille_dictionary",
          system: dict.system,
          audit: dict.audit,
          total_matches: entries.length,
          entries: entries.slice(0, limit),
        };
      }

      throw new Error(`Unknown dataset '${String(args.dataset)}'. Expected 'td_cctv', 'vi_hk', or 'braille'.`);
    }

    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

const FEATURED_RESOURCES = [
  "cuhk-food.json",
  "hkstp-food.json",
  "cuhk-bus.json",
  "hkstp-bus.json",
  "csw-bus.json",
  "cuhk-accessibility.json",
  "cuhk-hostels.json",
  "td-cctv.json",
  "vi-hk.json",
  "braille-dictionary.json",
  "hk-districts-simplified.geojson",
];

async function handleRpc(
  req: JsonRpcRequest,
  cache: DataCache,
  origin: string,
): Promise<JsonRpcResponse | null> {
  const isNotification = req.id === undefined;
  const id = req.id ?? null;

  if (req.jsonrpc !== "2.0" || typeof req.method !== "string") {
    if (isNotification) return null;
    return { jsonrpc: "2.0", id, error: { code: -32600, message: "Invalid JSON-RPC 2.0 request." } };
  }

  if (req.method.startsWith("notifications/")) {
    return null;
  }

  const params = (req.params && typeof req.params === "object" ? req.params : {}) as Record<string, unknown>;

  try {
    switch (req.method) {
      case "initialize": {
        const requested = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
        const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.has(requested) ? requested : DEFAULT_PROTOCOL_VERSION;
        return {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion,
            capabilities: {
              tools: { listChanged: false },
              resources: { subscribe: false, listChanged: false },
            },
            serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
            instructions:
              `Campus Digital Twin MCP server exposing all ${MCP_DATASETS.length} datasets across CUHK, HKSTP, Cheung Sha Wan, and Hong Kong (3D buildings, food, bus & shuttle stops, accessibility & Access5yee ramps, HKSTP companies, CUHK hostels & course timetable, CUHK & MTR indoor maps, walkable pedestrian graphs & routing, 5m terrain elevation, live TD traffic cameras, visual impairment heat map, Braille/Jyutping, plus download URLs for point clouds, 3D GLB models, and aerial orthophotos). Start with list_campuses or list_datasets.`,
          },
        };
      }

      case "ping":
        return { jsonrpc: "2.0", id, result: {} };

      case "tools/list":
        return { jsonrpc: "2.0", id, result: { tools: TOOL_DEFINITIONS } };

      case "tools/call": {
        const toolName = typeof params.name === "string" ? params.name : "";
        const toolArgs = (params.arguments && typeof params.arguments === "object" ? params.arguments : {}) as Record<string, unknown>;
        if (!TOOL_DEFINITIONS.some(t => t.name === toolName)) {
          return { jsonrpc: "2.0", id, error: { code: -32602, message: `Unknown tool: ${toolName}` } };
        }
        try {
          const data = await callTool(toolName, toolArgs, cache, origin);
          return {
            jsonrpc: "2.0",
            id,
            result: {
              content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
              structuredContent: data,
            },
          };
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          return {
            jsonrpc: "2.0",
            id,
            result: {
              isError: true,
              content: [{ type: "text", text: JSON.stringify({ error: message }) }],
            },
          };
        }
      }

      case "resources/list":
        return {
          jsonrpc: "2.0",
          id,
          result: {
            resources: [
              {
                uri: "campus-twin://datasets",
                name: "Dataset catalog",
                description: `Complete catalog of all ${MCP_DATASETS.length} datasets and binary/3D assets with live download URLs.`,
                mimeType: "application/json",
              },
              ...FEATURED_RESOURCES.map(filename => {
                const entry = DATASET_BY_FILENAME.get(filename)!;
                return {
                  uri: `campus-twin://data/${filename}`,
                  name: filename,
                  description: entry.description,
                  mimeType: filename.endsWith(".geojson") ? "application/geo+json" : "application/json",
                };
              }),
            ],
          },
        };

      case "resources/templates/list":
        return {
          jsonrpc: "2.0",
          id,
          result: {
            resourceTemplates: [
              {
                uriTemplate: "campus-twin://data/{filename}",
                name: "Campus Digital Twin dataset file",
                description: "Read any JSON, GeoJSON, or text dataset (or metadata + download URL for large/binary assets).",
                mimeType: "application/json",
              },
            ],
          },
        };

      case "resources/read": {
        const uri = typeof params.uri === "string" ? params.uri : "";
        if (uri === "campus-twin://datasets") {
          const catalog = await callTool("list_datasets", {}, cache, origin);
          return {
            jsonrpc: "2.0",
            id,
            result: {
              contents: [{ uri, mimeType: "application/json", text: JSON.stringify(catalog, null, 2) }],
            },
          };
        }
        const match = uri.match(/^campus-twin:\/\/data\/([a-zA-Z0-9._-]+)$/);
        if (!match) {
          return { jsonrpc: "2.0", id, error: { code: -32602, message: `Unsupported resource URI: ${uri}` } };
        }
        const filename = match[1];
        const entry = DATASET_BY_FILENAME.get(filename);
        if (!entry) {
          return { jsonrpc: "2.0", id, error: { code: -32602, message: `Dataset not found: ${filename}` } };
        }
        if (!entry.readableAsResource) {
          return {
            jsonrpc: "2.0",
            id,
            result: {
              contents: [
                {
                  uri,
                  mimeType: "application/json",
                  text: JSON.stringify(
                    {
                      filename,
                      format: entry.format,
                      description: entry.description,
                      license: entry.license,
                      download_url: `${origin}/data/${filename}`,
                      recommended_tool: entry.recommendedTool,
                      note: "Binary asset; download directly via download_url or query with recommended_tool.",
                    },
                    null,
                    2,
                  ),
                },
              ],
            },
          };
        }
        const { text, bytes } = await cache.text(filename);
        if (bytes > MAX_RESOURCE_INLINE_BYTES) {
          return {
            jsonrpc: "2.0",
            id,
            result: {
              contents: [
                {
                  uri,
                  mimeType: "application/json",
                  text: JSON.stringify(
                    {
                      filename,
                      size_bytes: bytes,
                      description: entry.description,
                      license: entry.license,
                      download_url: `${origin}/data/${filename}`,
                      recommended_tool: entry.recommendedTool,
                      note: "Dataset exceeds inline resource size limit (250 KB); query via recommended_tool or download via download_url.",
                    },
                    null,
                    2,
                  ),
                },
              ],
            },
          };
        }
        const mimeType =
          entry.format === "geojson" ? "application/geo+json" : entry.format === "txt" ? "text/plain" : "application/json";
        return {
          jsonrpc: "2.0",
          id,
          result: { contents: [{ uri, mimeType, text }] },
        };
      }

      default:
        return { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${req.method}` } };
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { jsonrpc: "2.0", id, error: { code: -32603, message } };
  }
}

async function readRequestText(request: Request): Promise<string | null> {
  const reader = request.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return text + decoder.decode();
      size += value.byteLength;
      if (size > MAX_REQUEST_BYTES) return null;
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function mcpJson(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      ...CORS_HEADERS,
    },
  });
}

export function createMcpHandler(fetcher: AssetFetcher) {
  const cache = new DataCache(fetcher, 8);

  return async function handleMcpRequest(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const origin = url.origin;

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    if (request.method === "DELETE") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    if (request.method === "GET") {
      const accept = request.headers.get("Accept") ?? "";
      if (accept.includes("text/event-stream") && !accept.includes("application/json") && !accept.includes("*/*")) {
        return mcpJson({ error: "Stateless MCP server does not offer GET SSE streams. Send JSON-RPC POST requests." }, 405);
      }
      return mcpJson({
        name: SERVER_NAME,
        version: SERVER_VERSION,
        protocol: "MCP Streamable HTTP (JSON-RPC 2.0)",
        protocolVersion: DEFAULT_PROTOCOL_VERSION,
        endpoint: `${origin}${url.pathname}`,
        datasets_count: MCP_DATASETS.length,
        tools: TOOL_DEFINITIONS.map(t => ({ name: t.name, description: t.description })),
        resources: ["campus-twin://datasets", "campus-twin://data/{filename}"],
      });
    }

    if (request.method !== "POST") {
      const response = mcpJson({ error: "Use POST for MCP JSON-RPC requests or GET for server info." }, 405);
      response.headers.set("Allow", "GET, POST, DELETE, OPTIONS");
      return response;
    }

    if (Number(request.headers.get("content-length")) > MAX_REQUEST_BYTES) {
      return mcpJson({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Request body too large." } }, 413);
    }

    const bodyText = await readRequestText(request);
    if (bodyText === null) {
      return mcpJson({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Request body too large." } }, 413);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(bodyText);
    } catch {
      return mcpJson({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error: request body must be valid JSON." } }, 400);
    }

    if (Array.isArray(parsed)) {
      if (parsed.length === 0) {
        return mcpJson({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Empty JSON-RPC batch." } }, 400);
      }
      if (parsed.length > MAX_BATCH_SIZE) {
        return mcpJson(
          { jsonrpc: "2.0", id: null, error: { code: -32600, message: `JSON-RPC batch exceeds limit of ${MAX_BATCH_SIZE} requests.` } },
          400,
        );
      }
      const responses: JsonRpcResponse[] = [];
      for (const item of parsed) {
        const res = await handleRpc((item ?? {}) as JsonRpcRequest, cache, origin);
        if (res !== null) responses.push(res);
      }
      if (responses.length === 0) return new Response(null, { status: 202, headers: CORS_HEADERS });
      return mcpJson(responses, 200);
    }

    if (!parsed || typeof parsed !== "object") {
      return mcpJson({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid JSON-RPC request." } }, 400);
    }

    const response = await handleRpc(parsed as JsonRpcRequest, cache, origin);
    if (response === null) {
      return new Response(null, { status: 202, headers: CORS_HEADERS });
    }
    return mcpJson(response, 200);
  };
}
