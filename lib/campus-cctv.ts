export type TrafficCamera = {
  id: string;
  name: string;
  localName?: string | null;
  district: string;
  direction?: string | null;
  lat: number;
  lon: number;
  url: string;
};

export type CctvSnapshot = {
  id: string;
  campusIds: string[];
  fetchedAt: string;
  source: string;
  bbox: [number, number, number, number];
  attribution: string;
  cameras: TrafficCamera[];
};

export const CCTV_SNAPSHOT_URL = "/data/td-cctv.json";
export const cctvCampusIds = new Set(["cuhk", "hkstp", "combined"]);
export const CCTV_REFRESH_MS = 120_000;

export async function loadCctvCameras(campusId: string, signal: AbortSignal): Promise<TrafficCamera[] | null> {
  if (!cctvCampusIds.has(campusId)) return null;
  try {
    const response = await fetch(CCTV_SNAPSHOT_URL, { signal });
    if (!response.ok) return null;
    const snapshot: CctvSnapshot = await response.json();
    return snapshot.cameras;
  } catch (error) {
    if ((error as Error).name === "AbortError") throw error;
    return null;
  }
}

export function cameraLabel(camera: Pick<TrafficCamera, "name" | "direction">) {
  return camera.direction ? `${camera.name} · ${camera.direction}` : camera.name;
}

export function cameraFacts(camera: TrafficCamera): [string, string][] {
  const facts: [string, string][] = [["Camera", camera.id]];
  if (camera.direction) facts.push(["Direction", camera.direction]);
  if (camera.district) facts.push(["District", camera.district]);
  facts.push(["Snapshot", "Live · updates ~2 min"]);
  return facts;
}

export function cameraImageUrl(camera: Pick<TrafficCamera, "url">) {
  const cacheKey = crypto.getRandomValues(new Uint32Array(4)).join("-");
  return `${camera.url}?v=${cacheKey}`;
}

export function projectCamera(camera: Pick<TrafficCamera, "lat" | "lon">, [lat, lon]: [number, number]): [number, number] {
  return [(camera.lon - lon) * 111320 * Math.cos(lat * Math.PI / 180), (lat - camera.lat) * 111320];
}
