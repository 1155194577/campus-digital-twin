export type BusStopKind = "station" | "stop";

export type BusStop = {
  id: string;
  kind: BusStopKind;
  name: string;
  localName?: string;
  lat: number;
  lon: number;
  routes?: string[];
  stationRoutes?: string[];
  official?: string;
  tags: Record<string, string>;
};

export type BusSnapshot = {
  id: string;
  campusId: string;
  fetchedAt: string;
  source: string;
  bbox: [number, number, number, number];
  attribution: string;
  stops: BusStop[];
};

export async function loadBusStops(campusId: string, signal: AbortSignal): Promise<BusSnapshot | null> {
  try {
    const response = await fetch(`/data/${campusId}-bus.json`, { signal });
    if (!response.ok) return null;
    return await response.json();
  } catch (error) {
    if ((error as Error).name === "AbortError") throw error;
    return null;
  }
}

export function stopLabel(stop: Pick<BusStop, "kind" | "name">) {
  if (stop.name) return stop.name;
  return stop.kind === "station" ? "Bus interchange" : "Bus stop";
}

export function stopFacts(stop: BusStop) {
  const facts: [string, string][] = [];
  if (stop.routes?.length) facts.push(["Routes", stop.routes.join(", ")]);
  if (stop.stationRoutes?.length) facts.push(["Station routes", stop.stationRoutes.join(", ")]);
  if (stop.official) facts.push(["Campus shuttle", "CUHK Transport Unit shuttle stop"]);
  if (stop.tags.operator) facts.push(["Operator", stop.tags.operator]);
  if (stop.tags.network) facts.push(["Network", stop.tags.network]);
  if (stop.tags["ref:hkbus"]) facts.push(["HKBus stop", stop.tags["ref:hkbus"]]);
  if (stop.tags.local_ref) facts.push(["Stop number", stop.tags.local_ref]);
  if (stop.tags.shelter === "yes") facts.push(["Shelter", "Sheltered"]);
  else if (stop.tags.shelter === "no") facts.push(["Shelter", "Unsheltered"]);
  if (stop.tags.bench === "yes") facts.push(["Seating", "Bench"]);
  if (stop.tags.tactile_paving === "yes") facts.push(["Tactile paving", "Yes"]);
  if (stop.tags.wheelchair) facts.push(["Wheelchair", stop.tags.wheelchair]);
  return facts;
}

export function projectStop(stop: Pick<BusStop, "lat" | "lon">, [lat, lon]: [number, number]): [number, number] {
  return [(stop.lon - lon) * 111320 * Math.cos(lat * Math.PI / 180), (lat - stop.lat) * 111320];
}
