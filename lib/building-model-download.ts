import polygonClipping, { type MultiPolygon, type Polygon } from "polygon-clipping";
import { Box3, BufferGeometry, Float32BufferAttribute, Group, Mesh, ShapeUtils, Source, Vector2, Vector3, type MeshStandardMaterial } from "three";
import { featureLabel } from "./feature-label.ts";
import { projectPlace } from "./campus-places.ts";
import { hasDistinctBuildingName } from "./campus-building-appearance.ts";
import type { Campus, Feature } from "./types";

export type BuildingModelFormat = "glb" | "stl";
export type BuildingModelRequest = { feature: Feature; format: BuildingModelFormat };

export const buildingModelCredit = "© Lands Department, HKSAR Government and relevant organisations; © OpenStreetMap contributors";

export function buildingModelFilename(feature: Feature, format: BuildingModelFormat) {
  const stem = featureLabel(feature).normalize("NFKC").replace(/[<>:"/\\|?*\p{Cc}\p{Cf}]/gu, "-")
    .replace(/^[.\s]+|[.\s]+$/g, "");
  const safe = Array.from(stem).slice(0, 62).join("").replace(/[.\s]+$/g, "") || "building";
  return (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(safe) ? "_" : "") + safe + "." + format;
}

type Vertex = { attributes: Record<string, number[]> };
type FootprintTriangle = [Vector2, Vector2, Vector2];

function footprintTriangles(polygons: MultiPolygon): FootprintTriangle[] {
  return polygons.flatMap(polygon => {
    const rings = polygon.map(ring => ring.slice(0, -1).map(([x, z]) => new Vector2(x, z)));
    const indices = ShapeUtils.triangulateShape(rings[0], rings.slice(1));
    const points = rings.flat();
    return indices.map(([a, b, c]): FootprintTriangle => [points[a], points[b], points[c]]);
  });
}

function clip(vertices: Vertex[], a: Vector2, b: Vector2, sign: number) {
  const distance = ({ attributes: { position: [x, , z] } }: Vertex) =>
    sign * ((b.x - a.x) * (z - a.y) - (b.y - a.y) * (x - a.x));
  const result: Vertex[] = [];
  for (let i = 0, j = vertices.length - 1; i < vertices.length; j = i++) {
    const previous = vertices[j], next = vertices[i];
    const pd = distance(previous), nd = distance(next);
    if ((pd < 0) !== (nd < 0)) {
      const t = pd / (pd - nd);
      result.push({ attributes: Object.fromEntries(Object.entries(previous.attributes).map(([name, values]) =>
        [name, values.map((value, k) => value + t * (next.attributes[name][k] - value))])) });
    }
    if (nd >= 0) result.push(next);
  }
  return result;
}

function extractGeometry(source: Mesh, region?: FootprintTriangle[]) {
  source.updateWorldMatrix(true, false);
  const world = source.geometry.clone();
  for (const [name, attribute] of Object.entries(world.attributes)) {
    if (attribute.array instanceof Float32Array) continue;
    const values = new Float32Array(attribute.count * attribute.itemSize);
    for (let i = 0; i < attribute.count; i++) for (let c = 0; c < attribute.itemSize; c++) {
      values[i * attribute.itemSize + c] = attribute.getComponent(i, c);
    }
    world.setAttribute(name, new Float32BufferAttribute(values, attribute.itemSize));
  }
  world.applyMatrix4(source.matrixWorld);
  if (!region) return world;
  const result = new BufferGeometry();
  const attributes = Object.entries(world.attributes);
  const output = Object.fromEntries(attributes.map(([name]) => [name, [] as number[]]));
  const count = world.index?.count ?? world.getAttribute("position").count;
  const groups = world.groups.length ? world.groups : [{ start: 0, count, materialIndex: 0 }];
  for (const { start, count, materialIndex } of groups) {
    const first = output.position.length / 3;
    for (let i = start; i + 2 < start + count; i += 3) {
      const corners = [i, i + 1, i + 2].map(offset => {
        const index = world.index?.getX(offset) ?? offset;
        return { attributes: Object.fromEntries(attributes.map(([name, attribute]) =>
          [name, Array.from({ length: attribute.itemSize }, (_, k) => attribute.getComponent(index, k))])) };
      });
      for (const [a, b, c] of region) {
        const sign = Math.sign((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
        const face = clip(clip(clip(corners, a, b, sign), b, c, sign), c, a, sign);
        for (let j = 1; j + 1 < face.length; j++) {
          const triangle = [face[0], face[j], face[j + 1]];
          const [p, q, r] = triangle.map(v => new Vector3().fromArray(v.attributes.position));
          if (q.sub(p).cross(r.sub(p)).lengthSq() <= 1e-12) continue;
          for (const { attributes } of triangle) for (const [name, values] of Object.entries(attributes)) {
            output[name].push(...(name === "normal" ? new Vector3().fromArray(values).normalize().toArray() : values));
          }
        }
      }
    }
    if (output.position.length / 3 > first) result.addGroup(first, output.position.length / 3 - first, materialIndex);
  }
  for (const [name, attribute] of attributes) result.setAttribute(name, new Float32BufferAttribute(output[name], attribute.itemSize));
  world.dispose();
  return result;
}

export function extractBuildingModel(feature: Feature, campus: Pick<Campus, "id" | "center">, fallback: Mesh, photos: readonly Mesh[]) {
  const model = new Group();
  model.name = featureLabel(feature);
  const footprint = (record: Feature): Polygon => [record.points, ...(record.holes ?? [])];
  for (const part of photos) {
    const owner = part.userData.feature as Feature;
    const covered = part.userData.coveredFootprints as Feature[] | undefined;
    const otherRecords = covered?.filter(record => hasDistinctBuildingName(record)) ?? [];
    const region = owner.id !== feature.id ? footprintTriangles(polygonClipping.union(footprint(feature)))
      : otherRecords.length ? footprintTriangles(polygonClipping.difference(footprint(feature), ...otherRecords.map(footprint))) : undefined;
    const geometry = extractGeometry(part, region);
    if (geometry.getAttribute("position").count) model.add(new Mesh(geometry, part.material));
    else geometry.dispose();
  }
  const textured = model.children.length > 0;
  const includeFallback = fallback.visible || !textured;
  if (includeFallback) model.add(new Mesh(extractGeometry(fallback), fallback.material));
  const [x, z] = projectPlace(feature, campus.center);
  const y = new Box3().setFromObject(model).min.y;
  for (const child of model.children as Mesh[]) child.geometry.translate(-x, -y, -z);
  model.userData = {
    attribution: buildingModelCredit,
    sources: ["https://data.gov.hk/en-data/dataset/hk-landsd-openmap-3d-visualisation-map-individualised-models", "https://www.openstreetmap.org/copyright"],
    featureId: feature.id,
    campus: campus.id,
    origin: { crs: "EPSG:4326", latitude: feature.lat, longitude: feature.lon, sceneElevationMetres: y },
    units: "metres",
    axes: { x: "east", y: "up", z: "south" },
    geometry: textured ? includeFallback ? "LandsD photo mesh + Campus Atlas fallback" : "LandsD photo mesh" : "Campus Atlas fallback",
  };
  return model;
}

export function cropBuildingRoof(geometry: BufferGeometry, material: MeshStandardMaterial, image: HTMLImageElement) {
  const map = material.map;
  const uv = geometry.getAttribute("uv");
  const roofGroups = geometry.groups.filter(group => group.materialIndex === 0);
  if (!map || !uv || !roofGroups.length || geometry.index) return;
  const width = image.naturalWidth, height = image.naturalHeight;
  let minU = Infinity, minV = Infinity, maxU = -Infinity, maxV = -Infinity;
  for (const { start, count } of roofGroups) for (let i = start; i < start + count; i++) {
    const u = uv.getX(i), v = uv.getY(i);
    minU = Math.min(minU, u); maxU = Math.max(maxU, u);
    minV = Math.min(minV, v); maxV = Math.max(maxV, v);
  }
  const left = Math.max(0, Math.floor(minU * width) - 1);
  const right = Math.min(width, Math.ceil(maxU * width) + 1);
  const top = Math.max(0, Math.floor((1 - maxV) * height) - 1);
  const bottom = Math.min(height, Math.ceil((1 - minV) * height) + 1);
  if (right <= left || bottom <= top) return;
  const canvas = document.createElement("canvas");
  canvas.width = right - left;
  canvas.height = bottom - top;
  const context = canvas.getContext("2d");
  if (!context) return;
  context.drawImage(image, left, top, canvas.width, canvas.height, 0, 0, canvas.width, canvas.height);
  for (const { start, count } of roofGroups) for (let i = start; i < start + count; i++) {
    uv.setXY(i, (uv.getX(i) * width - left) / canvas.width, (uv.getY(i) * height - (height - bottom)) / canvas.height);
  }
  const roof = material.clone();
  roof.map = map.clone();
  roof.map.source = new Source(canvas);
  return roof;
}

export async function downloadBuildingModel(model: Group, feature: Feature, format: BuildingModelFormat, shouldSave: () => boolean) {
  let file: Blob;
  if (format === "glb") {
    const { GLTFExporter } = await import("three/addons/exporters/GLTFExporter.js");
    const exporter = new GLTFExporter();
    exporter.register(writer => ({
      afterParse() {
        const { json } = writer as typeof writer & { json: { asset: { extras?: unknown } } };
        json.asset.extras = model.userData;
      },
    }));
    const glb = await exporter.parseAsync(model, { binary: true });
    if (!(glb instanceof ArrayBuffer)) throw new Error("Expected a binary glTF asset");
    file = new Blob([glb], { type: "model/gltf-binary" });
  } else {
    const { STLExporter } = await import("three/addons/exporters/STLExporter.js");
    const printable = new Group();
    for (const part of model.children) printable.add(part.clone());
    printable.rotation.x = Math.PI / 2;
    printable.updateMatrixWorld(true);
    file = new Blob([new STLExporter().parse(printable, { binary: true })], { type: "model/stl" });
  }
  if (!shouldSave()) return;
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = buildingModelFilename(feature, format);
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
