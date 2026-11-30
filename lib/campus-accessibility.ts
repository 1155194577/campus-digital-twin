import type { Campus, Feature, Point } from "./types";

export type AccessibilityKind = "lift" | "escalator" | "walkway" | "ramp" | "toilet" | "entrance" | "tactile";

export type AccessibilityDevice = {
  id: string;
  kind: AccessibilityKind;
  name: string;
  localName?: string;
  lat: number;
  lon: number;
  tags: Record<string, string>;
  status?: string;
  note?: string;
  reportedAt?: string;
  source?: string;
};

export type AccessibilitySnapshot = {
  id: string;
  fetchedAt: string;
  source: string;
  bbox: [number, number, number, number];
  attribution: string;
  devices: AccessibilityDevice[];
  buildings?: Record<string, string>;
};

export const accessibilityKinds: Record<AccessibilityKind, { label: string; color: string }> = {
  lift: { label: "Lift", color: "#1c66b8" },
  escalator: { label: "Escalator", color: "#b25f0a" },
  walkway: { label: "Moving walkway", color: "#0f766e" },
  ramp: { label: "Ramp", color: "#0e7490" },
  toilet: { label: "Accessible toilet", color: "#6d28d9" },
  entrance: { label: "Accessible entrance", color: "#2e7d32" },
  tactile: { label: "Tactile crossing", color: "#8a6d3b" },
};

export const wheelchairLabels: Record<string, string> = {
  yes: "Wheelchair accessible",
  designated: "Wheelchair designated",
  limited: "Limited wheelchair access",
  no: "Not wheelchair accessible",
};

export async function loadAccessibility(campusId: string, signal: AbortSignal): Promise<AccessibilitySnapshot | null> {
  try {
    const response = await fetch(`/data/${campusId}-accessibility.json`, { signal });
    if (!response.ok) return null;
    return await response.json();
  } catch (error) {
    if ((error as Error).name === "AbortError") throw error;
    return null;
  }
}

export function deviceLabel(device: Pick<AccessibilityDevice, "kind" | "name" | "tags">) {
  if (device.name) return device.name;
  const label = accessibilityKinds[device.kind].label;
  if (device.kind === "escalator") {
    const direction = escalatorDirection(device.tags);
    return direction ? `Escalator ${direction}` : label;
  }
  if (device.kind === "tactile") return device.tags.kerb ? "Tactile kerb" : label;
  return label;
}

export function escalatorDirection(tags: Record<string, string>) {
  const forward = tags.conveying === "forward" ? true : tags.conveying === "backward" ? false : undefined;
  const up = tags.incline === "up" ? true : tags.incline === "down" ? false : undefined;
  if (forward === undefined || up === undefined) return undefined;
  return forward === up ? "up" : "down";
}

export function deviceFacts(device: AccessibilityDevice) {
  const facts: [string, string][] = [];
  if (device.status) facts.push(["Status", device.status === "working" ? "Reported working" : device.status === "broken" ? "Reported broken" : device.status]);
  if (device.note) facts.push(["Details", device.note]);
  if (device.reportedAt) facts.push(["Reported", device.reportedAt.slice(0, 10)]);
  if (device.source === "access5yee") facts.push(["Source", "Access5yee 伍易上斜"]);
  if (device.tags.level) facts.push(["Levels", device.tags.level.replaceAll(";", ", ")]);
  const direction = device.kind === "escalator" ? escalatorDirection(device.tags) : undefined;
  if (direction) facts.push(["Direction", direction]);
  if (device.tags.wheelchair) facts.push(["Wheelchair", wheelchairLabels[device.tags.wheelchair] ?? device.tags.wheelchair]);
  if (device.tags.kerb) facts.push(["Kerb", device.tags.kerb]);
  if (device.tags.tactile_paving) facts.push(["Tactile paving", device.tags.tactile_paving]);
  return facts;
}

export function deviceAttribution(device: Pick<AccessibilityDevice, "id" | "source">) {
  if (device.source === "access5yee") {
    return { href: "https://fypwys.web.app/", note: "Unverified community report from Access5yee; verify on site before relying on it for access planning.", linkLabel: "View Access5yee" };
  }
  return { href: `https://www.openstreetmap.org/${device.id}`, note: "Mapped by OpenStreetMap contributors; verify on site before relying on it for access planning.", linkLabel: "View source feature" };
}

export function projectDevice(device: Pick<AccessibilityDevice, "lat" | "lon">, [lat, lon]: Point): Point {
  return [(device.lon - lon) * 111320 * Math.cos(lat * Math.PI / 180), (lat - device.lat) * 111320];
}

export function deviceBuilding(device: Pick<AccessibilityDevice, "lat" | "lon">, campus: Campus): Feature | null {
  const [x, z] = projectDevice(device, campus.center);
  let best: Feature | null = null;
  let bestArea = Infinity;
  for (const feature of campus.features) {
    if (feature.kind !== "building" || feature.points.length < 3) continue;
    if (!pointInPolygon(x, z, feature.points)) continue;
    const area = polygonArea(feature.points);
    if (area < bestArea) {
      best = feature;
      bestArea = area;
    }
  }
  return best;
}

function pointInPolygon(x: number, z: number, points: Point[]) {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [x1, z1] = points[i], [x2, z2] = points[j];
    if ((z1 > z) !== (z2 > z) && x < x1 + (x2 - x1) * (z - z1) / (z2 - z1)) inside = !inside;
  }
  return inside;
}

function polygonArea(points: Point[]) {
  let total = 0;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    total += points[j][0] * points[i][1] - points[i][0] * points[j][1];
  }
  return Math.abs(total / 2);
}

export function buildingWheelchair(buildings: AccessibilitySnapshot["buildings"], featureId: string) {
  if (!buildings) return undefined;
  return buildings[featureId] ?? buildings[featureId.split("/").slice(0, 2).join("/")];
}
