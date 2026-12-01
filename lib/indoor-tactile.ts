import { BufferGeometry, Float32BufferAttribute, Mesh } from "three";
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
const edgeMargin = 2;
const reliefPitch = 0.25;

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
  if (label.toLowerCase().includes("washroom")) return "washroom";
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

function sheetBadges(numbered: TactileEntry[], points: [number, number][], mapTop: number, mapBottom: number) {
  const radius = 3.1;
  const placed: [number, number][] = [];
  return numbered.map(entry => {
    const [cx, cy] = entry.centroid;
    let center: [number, number] | undefined;
    for (let distance = 5.4; distance <= 65 && !center; distance += 3.5) {
      const steps = Math.ceil(2 * Math.PI * distance / 3.5);
      for (let i = 0; i < steps; i++) {
        const angle = i * 2 * Math.PI / steps;
        const x = cx + Math.sin(angle) * distance, y = cy + Math.cos(angle) * distance;
        if (x < SHEET.margin + radius || x > SHEET.margin + SHEET.mapWidth - radius ||
          y < mapTop + radius || y > mapBottom - radius ||
          placed.some(([bx, by]) => Math.hypot(bx - x, by - y) < 2 * radius + 0.7) ||
          points.some(([px, py]) => Math.hypot(px - x, py - y) < radius + 2.1)) continue;
        center = [x, y];
        break;
      }
    }
    const [x, y] = center ?? [cx, cy];
    placed.push([x, y]);
    return `<g><line x1="${cx.toFixed(2)}" y1="${cy.toFixed(2)}" x2="${x.toFixed(2)}" y2="${y.toFixed(2)}" stroke="#000" stroke-width=".3"/><circle cx="${x.toFixed(2)}" cy="${y.toFixed(2)}" r="${radius}" fill="#fff" stroke="#000" stroke-width=".5"/><text x="${x.toFixed(2)}" y="${(y + 1.2).toFixed(2)}" text-anchor="middle" font-size="3.4" font-family="sans-serif" fill="#000">${entry.index}</text></g>`;
  }).join("");
}

export function tactileIndoorSheet(venue: IndoorVenue, plan: IndoorFloorPlan): IndoorTactileSheet {
  const entries = tactileEntries(plan);
  const [minX, minY, spanX, spanY] = plan.viewBox;
  const mapHeight = SHEET.height - SHEET.margin * 2 - 14;
  const mapTop = SHEET.margin + 14;
  const scale = Math.min(SHEET.mapWidth / Math.max(spanX, 0.01), mapHeight / Math.max(spanY, 0.01));
  const mapLeft = SHEET.margin + (SHEET.mapWidth - spanX * scale) / 2;
  const sheetPoint = ([x, y]: [number, number]): [number, number] => [mapLeft + (x - minX) * scale, mapTop + (y - minY) * scale];

  const stroke = (width: number) => (width / scale).toFixed(4);
  const outline = plan.outline.map(polygon =>
    `<path fill="none" stroke="#000" stroke-width="${stroke(outlineThickness)}" stroke-linejoin="round" d="${ringsToPath(polygon)}"/>`).join("");
  const units = plan.units.map(shape => shape.polygons?.map(polygon =>
    `<path fill="none" stroke="#000" stroke-width="${stroke(unitThickness)}" stroke-linejoin="round" d="${ringsToPath(polygon)}"/>`).join("")).join("");
  const gates = plan.gates.map(shape => shape.line &&
    `<polyline fill="none" stroke="#000" stroke-width="${stroke(gateThickness)}" stroke-linecap="round" points="${shape.line.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ")}"/>`).join("");
  const symbolRadius = 1.7 / scale;
  const symbols = plan.places.map(shape => shape.point && symbolSVG(shape.point[0], shape.point[1], symbolKind(shape.category), symbolRadius)).join("");
  const numbered = entries.slice(0, legendBudget);
  const badges = sheetBadges(numbered.map(entry => ({ ...entry, centroid: sheetPoint(entry.centroid) })),
    plan.places.flatMap(shape => shape.point ? [sheetPoint(shape.point)] : []), mapTop, mapTop + mapHeight);
  const mapGroup = `<g transform="translate(${mapLeft} ${mapTop}) scale(${scale}) translate(${-minX} ${-minY})">${outline}${units}${gates}${symbols}</g>${badges}`;

  const legendEntries = numbered.map(entry => {
    const y = (mapTop + (entry.index - 1) * 4).toFixed(1);
    const label = entry.shapes.find(shape => shape.name)?.name ?? entry.label;
    const shortLabel = label.length > 40 ? `${label.slice(0, 39)}…` : label;
    return `<text x="${SHEET.legendX}" y="${y}" font-size="2.8" font-family="sans-serif" fill="#000">${entry.index}. <tspan x="${SHEET.legendX + 6}">${entry.braille}</tspan><tspan x="${SHEET.legendX + 14}">${escapeXml(shortLabel)}</tspan></text>`;
  }).join("");
  const omitted = Math.max(0, entries.length - legendBudget);
  const omittedNote = omitted ? `<text x="${SHEET.legendX}" y="${SHEET.height - SHEET.margin}" font-size="2.6" font-family="sans-serif" fill="#000">+${omitted} more features — see the app for the full list</text>` : "";
  const title = `${venue.name} — ${plan.floor.label} floor`;
  const titleSVG = `<text x="${SHEET.margin}" y="${SHEET.margin + 2}" font-size="4.4" font-family="sans-serif" font-weight="bold" fill="#000">${escapeXml(title)}</text><text x="${SHEET.margin}" y="${SHEET.margin + 8.5}" font-size="3.8" font-family="sans-serif" fill="#000">${toBraille(title)}</text><text x="${SHEET.margin}" y="${SHEET.height - SHEET.margin + 4}" font-size="2.6" font-family="sans-serif" fill="#000">Tactile sheet · symbols: ■ lift/escalator ▲ stairs ● washroom ◆ entrance · ${Math.round(plan.widthM)} m × ${Math.round(plan.heightM)} m · not a survey plan</text>`;

  return {
    title,
    legend: numbered.map(({ index, label, braille }) => ({ index, label, braille })),
    omitted,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${SHEET.width}mm" height="${SHEET.height}mm" viewBox="0 0 ${SHEET.width} ${SHEET.height}"><rect width="${SHEET.width}" height="${SHEET.height}" fill="#fff"/>${titleSVG}${mapGroup}${legendEntries}${omittedNote}</svg>`,
  };
}

function brailleCell(addDot: (x: number, y: number) => void, originX: number, originY: number, digits: string) {
  let placed = 0;
  const text = toBraille(digits);
  for (let cell = 0; cell < text.length; cell++) {
    const dots = text.charCodeAt(cell) - 0x2800;
    if (dots < 0 || dots > 0x3f) continue;
    for (let dot = 0; dot < 6; dot++) {
      if (!(dots & (1 << dot))) continue;
      const x = originX + cell * cellSpacing + Math.floor(dot / 3) * dotSpacing;
      const y = originY - (dot % 3) * dotSpacing;
      addDot(x, y);
      placed += 1;
    }
  }
  return placed;
}

type Footprint = { points: [number, number][]; height: number };

function solidRelief(width: number, depth: number, footprints: Footprint[]) {
  const columns = Math.ceil(width / reliefPitch), rows = Math.ceil(depth / reliefPitch);
  const xAt = (column: number) => column * width / columns;
  const yAt = (row: number) => row * depth / rows;
  const stride = columns + 1;
  const surface = new Float32Array((rows + 1) * stride).fill(baseThickness);
  let height = baseThickness;
  for (const { points, height: rise } of footprints) {
    const xs = points.map(([x]) => x), ys = points.map(([, y]) => y);
    const left = Math.max(0, Math.ceil(Math.min(...xs) * columns / width));
    const right = Math.min(columns, Math.floor(Math.max(...xs) * columns / width));
    const front = Math.max(0, Math.ceil(Math.min(...ys) * rows / depth));
    const back = Math.min(rows, Math.floor(Math.max(...ys) * rows / depth));
    for (let row = front; row <= back; row++) {
      const y = yAt(row);
      for (let column = left; column <= right; column++) {
        const x = xAt(column);
        if (!points.every(([ax, ay], i) => {
          const [bx, by] = points[(i + 1) % points.length];
          return (bx - ax) * (y - ay) >= (by - ay) * (x - ax);
        })) continue;
        const index = row * stride + column;
        surface[index] = Math.max(surface[index], baseThickness + rise);
        height = Math.max(height, surface[index]);
      }
    }
  }
  const zAt = (column: number, row: number) => surface[row * stride + column];

  // Keep the grid at every relief transition; coalesce flat runs on both sides of each shared row.
  const transitions = Array.from({ length: rows + 1 }, (_, row) => {
    const cuts: number[] = [];
    for (let column = 1; column <= columns; column++) {
      if (zAt(column - 1, row) !== zAt(column, row)) cuts.push(column - 1, column);
    }
    return cuts;
  });
  const cuts = transitions.map((_, row) => [...new Set([
    0, columns, ...(transitions[row - 1] ?? []), ...transitions[row], ...(transitions[row + 1] ?? [])
  ])].sort((a, b) => a - b));
  const positions: number[] = [];
  const topVertex = (column: number, row: number) => positions.push(xAt(column), yAt(row), zAt(column, row));
  for (let row = 0; row < rows; row++) {
    const lower = cuts[row], upper = cuts[row + 1];
    let a = 0, b = 0;
    while (a + 1 < lower.length || b + 1 < upper.length) {
      topVertex(lower[a], row);
      if (b + 1 === upper.length || (a + 1 < lower.length && lower[a + 1] <= upper[b + 1])) {
        topVertex(lower[++a], row);
        topVertex(upper[b], row + 1);
      } else {
        topVertex(upper[++b], row + 1);
        topVertex(upper[b - 1], row + 1);
      }
    }
  }

  const perimeter = [
    ...cuts[0].map(column => [column, 0]),
    ...Array.from({ length: rows - 1 }, (_, i) => [columns, i + 1]),
    ...cuts[rows].slice().reverse().map(column => [column, rows]),
    ...Array.from({ length: rows - 1 }, (_, i) => [0, rows - i - 1]),
  ];
  for (let i = 0; i < perimeter.length; i++) {
    const [a, b] = perimeter[i], [c, d] = perimeter[(i + 1) % perimeter.length];
    const ax = xAt(a), ay = yAt(b), bx = xAt(c), by = yAt(d);
    positions.push(ax, ay, 0, bx, by, 0, bx, by, zAt(c, d));
    positions.push(ax, ay, 0, bx, by, zAt(c, d), ax, ay, zAt(a, b));
    positions.push(width / 2, depth / 2, 0, bx, by, 0, ax, ay, 0);
  }

  const geometry = new BufferGeometry();
  try {
    geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
    const parsed = new STLExporter().parse(new Mesh(geometry), { binary: true }) as DataView;
    return { data: new Uint8Array(parsed.buffer, parsed.byteOffset, parsed.byteLength), height };
  } finally {
    geometry.dispose();
  }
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
  if (!plan.viewBox.every(Number.isFinite) || spanX <= 0 || spanY <= 0) throw new Error("This floor has no drawable area.");
  if (!Number.isFinite(targetSize) || targetSize <= edgeMargin * 2) throw new Error("Choose a larger plate size.");
  const scale = (targetSize - edgeMargin * 2) / Math.max(spanX, spanY);
  const width = spanX * scale + edgeMargin * 2;
  const depth = spanY * scale + edgeMargin * 2;
  const toX = (x: number) => edgeMargin + (x - minX) * scale;
  const toY = (y: number) => depth - edgeMargin - (y - minY) * scale;

  const footprints: Footprint[] = [];
  const addFootprint = (height: number, points: [number, number][]) => footprints.push({ points, height });
  let walls = 0;
  let symbols = 0;
  let labels = 0;
  const notes: string[] = [];

  const addWall = (a: readonly number[], b: readonly number[], thickness: number, height: number) => {
    const x1 = toX(a[0]), y1 = toY(a[1]), x2 = toX(b[0]), y2 = toY(b[1]);
    const length = Math.hypot(x2 - x1, y2 - y1);
    if (length < 0.4) return false;
    const dx = (y1 - y2) * thickness / (2 * length), dy = (x2 - x1) * thickness / (2 * length);
    addFootprint(height, [[x1 - dx, y1 - dy], [x2 - dx, y2 - dy], [x2 + dx, y2 + dy], [x1 + dx, y1 + dy]]);
    return true;
  };
  const addPost = (x: number, y: number, radius: number, height: number, segments: number) => {
    addFootprint(height, Array.from({ length: segments }, (_, i) => {
      const angle = i * 2 * Math.PI / segments;
      return [x + radius * Math.cos(angle), y + radius * Math.sin(angle)];
    }));
  };

  const addRing = (polygon: IndoorPolygon, thickness: number, height: number) => {
    for (const ring of polygon) {
      let longest = 0;
      for (let i = 1; i < ring.length; i++) longest = Math.max(longest, Math.hypot(ring[i][0] - ring[i - 1][0], ring[i][1] - ring[i - 1][1]));
      if (longest * scale < minimumRingSide) continue;
      for (let i = 1; i < ring.length; i++) {
        if (addWall(ring[i - 1], ring[i], thickness, height)) walls += 1;
      }
    }
  };

  for (const polygon of plan.outline) addRing(polygon, outlineThickness, outlineHeight);
  for (const shape of plan.units) for (const polygon of shape.polygons ?? []) addRing(polygon, unitThickness, unitHeight);
  for (const shape of plan.gates) {
    if (!shape.line?.length) continue;
    let added = false;
    for (let i = 1; i < shape.line.length; i++) {
      added = addWall(shape.line[i - 1], shape.line[i], gateThickness, gateHeight) || added;
    }
    if (added) walls += 1;
  }
  for (const shape of plan.places) {
    if (!shape.point) continue;
    const height = SYMBOL_HEIGHT[symbolKind(shape.category)];
    addPost(toX(shape.point[0]), toY(shape.point[1]), 1.5, height, 12);
    symbols += 1;
  }

  const entries = tactileEntries(plan);
  const labelsFit = width >= 26 && depth >= 14;
  const labelled = options.labels === false || !labelsFit ? [] : entries.slice(0, labelBudget);
  for (const entry of labelled) {
    const x = Math.min(Math.max(toX(entry.centroid[0]), 12), width - 14);
    const y = Math.min(Math.max(toY(entry.centroid[1]) - 4, 8), depth - 6);
    labels += brailleCell((x, y) => addPost(x, y, dotRadius, dotHeight, 10), x, y, String(entry.index));
  }
  if (options.labels !== false && entries.length > labelled.length) {
    notes.push(labelsFit ? `Braille numbering is limited to the first ${labelBudget} of ${entries.length} named features. See the on-screen list for the rest.` : "The plate is too small for braille numbering.");
  }
  if (!footprints.length) throw new Error("This floor has no printable features. Try another floor.");
  const { data, height } = solidRelief(width, depth, footprints);
  if (height === baseThickness) throw new Error("This floor has no printable features. Try a larger plate.");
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
