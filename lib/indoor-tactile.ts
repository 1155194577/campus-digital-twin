import { BoxGeometry, CylinderGeometry, ExtrudeGeometry, Group, Mesh, Shape, Vector2 } from "three";
import { STLExporter } from "three/addons/exporters/STLExporter.js";
import type { Polygon as IndoorPolygon } from "polygon-clipping";
import { toBraille } from "./braille.ts";
import { floorPlan, indoorCategory, indoorFeatureLabel, indoorFeatureSelections, ringsToPath } from "./campus-indoor.ts";
import type { IndoorFloorPlan, IndoorShape, IndoorVenue } from "./campus-indoor.ts";

export const tactileBed = { width: 220, depth: 220, height: 250 };
const baseThickness = 3;
const outlineHeight = 2;
const outlineThickness = 1.2;
const unitHeight = 1;
const unitThickness = 0.7;
const gateHeight = 1.6;
const gateThickness = 1;
const dotRadius = 0.55;
const dotHeight = 0.6;
const dotSpacing = 2.4;
const cellSpacing = 3.4;
const labelBudget = 80;
const legendBudget = 44;
const minimumRingSide = 1.5;

const SHEET = { width: 297, height: 210, margin: 10, mapWidth: 196, legendX: 212 };

export type TactileSymbolKind = "lift" | "escalator" | "stairs" | "washroom" | "entrance" | "point";

export type TactileEntry = {
  index: number;
  label: string;
  braille: string;
  shapes: IndoorShape[];
  centroid: [number, number];
};

export type IndoorTactileSheet = {
  svg: string;
  title: string;
  legend: { index: number; label: string; braille: string }[];
  omitted: number;
};

export type IndoorTactileModel = {
  data: Uint8Array;
  filename: string;
  stats: {
    width: number;
    depth: number;
    height: number;
    triangles: number;
    walls: number;
    symbols: number;
    labels: number;
    bytes: number;
  };
  notes: string[];
};

export function symbolKind(category: string): TactileSymbolKind {
  const label = indoorCategory(category).label;
  if (label === "Lift") return "lift";
  if (label === "Escalator") return "escalator";
  if (label === "Stairs") return "stairs";
  if (label.includes("washroom")) return "washroom";
  if (label.startsWith("Entrance")) return "entrance";
  return "point";
}

const SYMBOL_HEIGHT: Record<TactileSymbolKind, number> = {
  lift: 2.2, escalator: 2, stairs: 1.8, washroom: 1.5, entrance: 2, point: 1.2,
};

function shapeCentroid(shapes: IndoorShape[]): [number, number] | null {
  for (const shape of shapes) {
    if (shape.point) return shape.point;
    if (shape.polygons?.length) {
      const ring = shape.polygons[0][0];
      const x = ring.reduce((sum, [x]) => sum + x, 0) / ring.length;
      const y = ring.reduce((sum, [, y]) => sum + y, 0) / ring.length;
      return [x, y];
    }
    if (shape.line?.length) {
      const x = shape.line.reduce((sum, [x]) => sum + x, 0) / shape.line.length;
      const y = shape.line.reduce((sum, [, y]) => sum + y, 0) / shape.line.length;
      return [x, y];
    }
  }
  return null;
}

export function tactileEntries(plan: IndoorFloorPlan): TactileEntry[] {
  return indoorFeatureSelections(plan).map((group, index) => ({
    index: index + 1,
    label: indoorFeatureLabel(group[0], group[1]),
    braille: toBraille(String(index + 1)),
    shapes: group,
    centroid: shapeCentroid(group) ?? [plan.viewBox[0] + plan.viewBox[2] / 2, plan.viewBox[1] + plan.viewBox[3] / 2],
  }));
}

function symbolSVG(x: number, y: number, kind: TactileSymbolKind, r: number): string {
  switch (kind) {
    case "lift":
    case "escalator":
      return `<rect x="${(x - r).toFixed(2)}" y="${(y - r).toFixed(2)}" width="${(r * 2).toFixed(2)}" height="${(r * 2).toFixed(2)}" fill="#000"/>`;
    case "stairs":
      return `<path d="M${x.toFixed(2)} ${(y - r).toFixed(2)} L${(x + r).toFixed(2)} ${(y + r).toFixed(2)} L${(x - r).toFixed(2)} ${(y + r).toFixed(2)} Z" fill="#000"/>`;
    case "washroom":
      return `<circle cx="${x.toFixed(2)}" cy="${y.toFixed(2)}" r="${r.toFixed(2)}" fill="#000"/>`;
    case "entrance":
      return `<path d="M${x.toFixed(2)} ${(y - r).toFixed(2)} L${(x + r).toFixed(2)} ${y.toFixed(2)} L${x.toFixed(2)} ${(y + r).toFixed(2)} L${(x - r).toFixed(2)} ${y.toFixed(2)} Z" fill="#000"/>`;
    default:
      return `<circle cx="${x.toFixed(2)}" cy="${y.toFixed(2)}" r="${(r * 0.65).toFixed(2)}" fill="#000"/>`;
  }
}

function escapeXml(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

export function tactileIndoorSheet(venue: IndoorVenue, plan: IndoorFloorPlan): IndoorTactileSheet {
  const entries = tactileEntries(plan);
  const [, , spanX, spanY] = plan.viewBox;
  const mapHeight = SHEET.height - SHEET.margin * 2 - 14;
  const mapTop = SHEET.margin + 14;
  const scale = Math.min(SHEET.mapWidth / Math.max(spanX, 0.01), mapHeight / Math.max(spanY, 0.01));

  const stroke = (width: number) => (width / scale).toFixed(4);
  const outline = plan.outline.map(polygon =>
    `<path fill="none" stroke="#000" stroke-width="${stroke(outlineThickness)}" stroke-linejoin="round" d="${ringsToPath(polygon)}"/>`).join("");
  const units = plan.units.map(shape => shape.polygons?.map(polygon =>
    `<path fill="none" stroke="#000" stroke-width="${stroke(unitThickness)}" stroke-linejoin="round" d="${ringsToPath(polygon)}"/>`).join("")).join("");
  const gates = plan.gates.map(shape => shape.line &&
    `<polyline fill="none" stroke="#000" stroke-width="${stroke(gateThickness)}" stroke-linecap="round" points="${shape.line.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ")}"/>`).join("");
  const symbolRadius = 1.7 / scale;
  const symbols = plan.places.map(shape => shape.point && symbolSVG(shape.point[0], shape.point[1], symbolKind(shape.category), symbolRadius)).join("");
  const badge = 3.1 / scale;
  const badges = entries.map(entry => {
    const [x, y] = entry.centroid;
    return `<g><circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${badge.toFixed(2)}" fill="#fff" stroke="#000" stroke-width="${stroke(0.5)}"/><text x="${x.toFixed(1)}" y="${(y + 1.2 / scale).toFixed(1)}" text-anchor="middle" font-size="${(3.4 / scale).toFixed(2)}" font-family="sans-serif" fill="#000">${entry.index}</text></g>`;
  }).join("");
  const mapGroup = `<g transform="translate(${SHEET.margin} ${mapTop}) scale(${scale.toFixed(6)})">${outline}${units}${gates}${symbols}${badges}</g>`;

  const legendEntries = entries.slice(0, legendBudget).map(entry =>
    `<text x="${SHEET.legendX}" y="${(SHEET.margin + 14 + (entry.index - 1) * 4.2).toFixed(1)}" font-size="3" font-family="sans-serif" fill="#000">${entry.index}. ${escapeXml(entry.label.slice(0, 46))}</text><text x="${SHEET.legendX + 4}" y="${(SHEET.margin + 14 + (entry.index - 1) * 4.2 + 3.4).toFixed(1)}" font-size="3.6" fill="#000">${entry.braille}</text>`).join("");
  const omitted = Math.max(0, entries.length - legendBudget);
  const omittedNote = omitted ? `<text x="${SHEET.legendX}" y="${SHEET.height - SHEET.margin}" font-size="2.6" font-family="sans-serif" fill="#000">+${omitted} more features — see the app for the full list</text>` : "";
  const title = `${venue.name} — ${plan.floor.label} floor`;
  const titleSVG = `<text x="${SHEET.margin}" y="${SHEET.margin + 2}" font-size="4.4" font-family="sans-serif" font-weight="bold" fill="#000">${escapeXml(title.slice(0, 60))}</text><text x="${SHEET.margin}" y="${SHEET.margin + 8.5}" font-size="3.8" fill="#000">${toBraille(venue.name.replace(/^The Chinese University of Hong Kong\s*/u, "").slice(0, 40))}</text><text x="${SHEET.margin}" y="${SHEET.height - SHEET.margin + 4}" font-size="2.6" font-family="sans-serif" fill="#000">Tactile sheet · symbols: ■ lift/escalator ▲ stairs ● washroom ◆ entrance · ${Math.round(plan.widthM)} m × ${Math.round(plan.heightM)} m · not a survey plan</text>`;

  return {
    title,
    legend: entries.slice(0, legendBudget).map(({ index, label, braille }) => ({ index, label, braille })),
    omitted,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${SHEET.width}mm" height="${SHEET.height}mm" viewBox="0 0 ${SHEET.width} ${SHEET.height}"><rect width="${SHEET.width}" height="${SHEET.height}" fill="#fff"/>${titleSVG}${mapGroup}${legendEntries}${omittedNote}</svg>`,
  };
}

function wallBox(models: Group, x1: number, z1: number, x2: number, z2: number, thickness: number, height: number) {
  const length = Math.hypot(x2 - x1, z2 - z1);
  if (length < 0.4 || height < 0.4) return false;
  const geometry = new BoxGeometry(length, height, thickness);
  geometry.rotateY(-Math.atan2(z2 - z1, x2 - x1));
  geometry.translate((x1 + x2) / 2, baseThickness + height / 2, (z1 + z2) / 2);
  models.add(new Mesh(geometry));
  return true;
}

function brailleCell(models: Group, originX: number, originZ: number, digits: string) {
  let placed = 0;
  const text = toBraille(digits);
  for (let cell = 0; cell < text.length; cell++) {
    const dots = text.charCodeAt(cell) - 0x2800;
    if (dots < 0 || dots > 0x3f) continue;
    for (let dot = 0; dot < 6; dot++) {
      if (!(dots & (1 << dot))) continue;
      const x = originX + cell * cellSpacing + Math.floor(dot / 3) * dotSpacing;
      const z = originZ + (dot % 3) * dotSpacing;
      const geometry = new CylinderGeometry(dotRadius, dotRadius, dotHeight, 10);
      geometry.translate(x, baseThickness + dotHeight / 2, z);
      models.add(new Mesh(geometry));
      placed += 1;
    }
  }
  return placed;
}

export function tactileFileStem(venue: IndoorVenue, plan: IndoorFloorPlan): string {
  const slug = (venue.name || venue.id).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "floor";
  return `${slug}-${plan.floor.label.toLowerCase().replace(/[^a-z0-9]+/g, "")}`;
}

export type IndoorTactileOptions = {
  targetSize?: number;
  labels?: boolean;
  filename?: string;
};

export function tactileIndoorSTL(venue: IndoorVenue, plan: IndoorFloorPlan, options: IndoorTactileOptions = {}): IndoorTactileModel {
  const targetSize = Math.min(options.targetSize ?? 200, tactileBed.width);
  const [minX, minY, spanX, spanY] = plan.viewBox;
  if (spanX <= 0 || spanY <= 0) throw new Error("This floor has no drawable area.");
  const scale = targetSize / Math.max(spanX, spanY);
  const toX = (x: number) => (x - minX) * scale;
  const toZ = (y: number) => (y - minY) * scale;

  const models = new Group();
  let walls = 0;
  let symbols = 0;
  let labels = 0;
  const notes: string[] = [];

  const slab = new ExtrudeGeometry(new Shape([
    new Vector2(0, 0), new Vector2(spanX * scale, 0), new Vector2(spanX * scale, spanY * scale), new Vector2(0, spanY * scale),
  ]), { depth: baseThickness, bevelEnabled: false });
  slab.rotateX(Math.PI / 2);
  slab.translate(0, baseThickness, 0);
  models.add(new Mesh(slab));

  const addRing = (polygon: IndoorPolygon, thickness: number, height: number) => {
    for (const ring of polygon) {
      let longest = 0;
      for (let i = 1; i < ring.length; i++) longest = Math.max(longest, Math.hypot(ring[i][0] - ring[i - 1][0], ring[i][1] - ring[i - 1][1]));
      if (longest * scale < minimumRingSide) continue;
      for (let i = 1; i < ring.length; i++) {
        if (wallBox(models, toX(ring[i - 1][0]), toZ(ring[i - 1][1]), toX(ring[i][0]), toZ(ring[i][1]), thickness, height)) walls += 1;
      }
    }
  };

  for (const polygon of plan.outline) addRing(polygon, outlineThickness, outlineHeight);
  for (const shape of plan.units) for (const polygon of shape.polygons ?? []) addRing(polygon, unitThickness, unitHeight);
  for (const shape of plan.gates) {
    if (!shape.line?.length) continue;
    let added = false;
    for (let i = 1; i < shape.line.length; i++) {
      added = wallBox(models, toX(shape.line[i - 1][0]), toZ(shape.line[i - 1][1]), toX(shape.line[i][0]), toZ(shape.line[i][1]), gateThickness, gateHeight) || added;
    }
    if (added) walls += 1;
  }
  for (const shape of plan.places) {
    if (!shape.point) continue;
    const height = SYMBOL_HEIGHT[symbolKind(shape.category)];
    const geometry = new CylinderGeometry(1.5, 1.5, height, 12);
    geometry.translate(toX(shape.point[0]), baseThickness + height / 2, toZ(shape.point[1]));
    models.add(new Mesh(geometry));
    symbols += 1;
  }

  const entries = tactileEntries(plan);
  const labelled = options.labels === false ? [] : entries.slice(0, labelBudget);
  for (const entry of labelled) {
    const x = Math.min(Math.max(toX(entry.centroid[0]), 12), spanX * scale - 14);
    const z = Math.min(Math.max(toZ(entry.centroid[1]) + 4, 6), spanY * scale - 8);
    labels += brailleCell(models, x, z, String(entry.index));
  }
  if (entries.length > labelBudget) notes.push(`Braille numbering is limited to the first ${labelBudget} of ${entries.length} named features; the on-screen list and the SVG sheet cover the rest.`);
  if (!walls) throw new Error("This floor has no printable lines. Try another floor.");

  const exporter = new STLExporter();
  const parsed = exporter.parse(models, { binary: true }) as DataView;
  const buffer = parsed.buffer.slice(parsed.byteOffset, parsed.byteOffset + parsed.byteLength) as ArrayBuffer;
  const data = new Uint8Array(buffer);
  const width = spanX * scale;
  const depth = spanY * scale;
  const height = baseThickness + outlineHeight;
  if (width > tactileBed.width + 1e-6 || depth > tactileBed.depth + 1e-6 || height > tactileBed.height + 1e-6) {
    throw new Error("The tactile plate exceeds the 220 × 220 × 250 mm build volume.");
  }
  return {
    data,
    filename: options.filename ?? `${tactileFileStem(venue, plan)}-tactile.stl`,
    stats: { width, depth, height, triangles: Math.floor((data.byteLength - 84) / 50), walls, symbols, labels, bytes: data.byteLength },
    notes,
  };
}

export function indoorTactileFor(venue: IndoorVenue, floorId: string) {
  const plan = floorPlan(venue, floorId);
  return plan ? { plan, sheet: tactileIndoorSheet(venue, plan), model: tactileIndoorSTL(venue, plan) } : null;
}
