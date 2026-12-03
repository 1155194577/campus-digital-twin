import { Box3, BufferGeometry, DataTexture, Float32BufferAttribute, LinearFilter, LinearMipmapLinearFilter, Mesh, Path, RepeatWrapping, Shape, SRGBColorSpace, Vector2, Vector3, MeshStandardMaterial, type Intersection, type Object3D } from "three";
import type { Feature, Point } from "./types";

const coverageResolution = 48;
const plinthResolution = 96;
export const minimumBuildingCoverage = .75;
const minimumTerrainRetention = .9;
const terrainRetentionClearance = .15;

const hkstpTiles = ["hkstp", "hkstp-facades"];
const cuhkTiles = [...hkstpTiles, "cuhk-north", "cuhk-south", "cuhk-facades-a", "cuhk-facades-b"];
const landsdTiling: Record<string, readonly string[]> = {
  hkstp: hkstpTiles,
  cuhk: cuhkTiles,
  combined: cuhkTiles,
  csw: ["csw-a", "csw-b", "csw-c", "csw-d", "csw-e", "csw-f", "csw-g"],
};

export function landsdBuildingFiles(campusId: string) {
  return (landsdTiling[campusId] ?? []).map(tile => `/data/landsd-buildings-${tile}.glb` as const);
}

export function combinedLandsdFootprintResolver(footprints: readonly Feature[]) {
  const surveyRecord = (id: string) => id.match(/^(landsd\/[^/]+)\/\d+\/\d+$/)?.[1];
  const byRecord = new Map<string, Feature[]>();
  const ids = new Set<string>();
  for (const footprint of footprints) {
    ids.add(footprint.id);
    const key = surveyRecord(footprint.id);
    if (!key) continue;
    const parts = byRecord.get(key) ?? [];
    parts.push(footprint);
    byRecord.set(key, parts);
  }
  return (model: Object3D): string => {
    const id = model.userData.featureId;
    if (typeof id !== "string" || ids.has(id)) return id;
    const key = surveyRecord(id);
    if (!key) return id;
    let best = id, bestCoverage = 0;
    for (const part of byRecord.get(key) ?? []) {
      const coverage = landsdBuildingCoverage(part.points, [model], part.holes);
      if (coverage > bestCoverage) {
        best = part.id;
        bestCoverage = coverage;
      }
    }
    return best;
  };
}

export function landsdBuildingBounds(model: Object3D) {
  model.updateWorldMatrix(true, false);
  return new Box3().setFromObject(model);
}

export function buildingShape(points: readonly Point[], holes: readonly Point[][] = []) {
  const ring = (path: readonly Point[]) => path.map(([x, z]) => new Vector2(x, -z));
  const shape = new Shape(ring(points));
  shape.holes = holes.map(hole => new Path(ring(hole)));
  return shape;
}

export function buildingRoofElevation(height: number, low: number, high: number, roofElevation?: number, source?: Feature["heightSource"]) {
  if (roofElevation !== undefined && source === "dsm") return roofElevation;
  return roofElevation !== undefined && roofElevation > low + .5 ? Math.max(roofElevation, high + .5) : high + height;
}

export function landsdModelHasTextures(model: Object3D) {
  let textured = true;
  model.traverse(part => {
    if (!(part instanceof Mesh)) return;
    const materials = Array.isArray(part.material) ? part.material : [part.material];
    if (!materials.every(material => material instanceof MeshStandardMaterial && material.map)) textured = false;
  });
  return textured;
}

export function landsdModelAboveTerrain(bounds: Box3, heightAt: (x: number, z: number) => number) {
  const { min, max } = bounds;
  for (const x of [min.x, (min.x + max.x) / 2, max.x]) {
    for (const z of [min.z, (min.z + max.z) / 2, max.z]) {
      if (max.y > heightAt(x, z) + terrainRetentionClearance) return true;
    }
  }
  return false;
}

export function landsdModelClearsTerrain(model: Object3D, heightAt: (x: number, z: number) => number) {
  const bounds = landsdBuildingBounds(model), { min, max } = bounds;
  if (!landsdModelAboveTerrain(bounds, heightAt)) return false;
  if (max.y >= heightAt((min.x + max.x) / 2, (min.z + max.z) / 2) + 1) return true;
  const extent: Point[] = [[min.x, min.z], [max.x, min.z], [max.x, max.z], [min.x, max.z]];
  const visible = landsdBuildingCoverage(extent, [model], [], (x, z) => heightAt(x, z) + terrainRetentionClearance);
  const projected = landsdBuildingCoverage(extent, [model]);
  return projected > 0 && visible >= minimumTerrainRetention * projected;
}

export function landsdPartialAboveFallback(coverage: number, modelRoof: number, fallbackRoof: number) {
  return coverage >= .2 && modelRoof > fallbackRoof + 4;
}

export function landsdCoveredFootprints(
  footprints: readonly Feature[], models: readonly Object3D[], heightAt: (x: number, z: number) => number,
) {
  const bounds = models.map(landsdBuildingBounds);
  return footprints.filter(({ points, holes }) => {
    const xs = points.map(([x]) => x), zs = points.map(([, z]) => z);
    const minX = Math.min(...xs), maxX = Math.max(...xs), minZ = Math.min(...zs), maxZ = Math.max(...zs);
    const overlapping = models.filter((_, i) => {
      const { min, max } = bounds[i];
      return min.x < maxX && max.x > minX && min.z < maxZ && max.z > minZ;
    });
    return overlapping.length > 0 && landsdBuildingCoverage(points, overlapping, holes, heightAt) >= minimumBuildingCoverage;
  });
}

export function flattenLandsdBuilding(models: readonly Object3D[]) {
  const base = Math.min(...models.map(model => landsdBuildingBounds(model).min.y));
  for (const model of models) model.position.y -= base + 1;
}

export function createLandsdPlinth(model: Object3D, groundY: number, material: MeshStandardMaterial, feature: Feature) {
  const { min, max } = landsdBuildingBounds(model);
  const base = min.y, width = max.x - min.x, depth = max.z - min.z;
  if (!Number.isFinite(base) || base <= groundY + 1e-5 || width <= 0 || depth <= 0) return null;

  const size = plinthResolution;
  const cells = new Uint8Array(size * size);
  projectModel(model, size, min.x, min.z, size / width, size / depth, cell => { cells[cell] = 1; });
  const filled = (col: number, row: number) => row >= 0 && row < size && col >= 0 && col < size && cells[row * size + col];
  const x = (col: number) => min.x + col * width / size;
  const z = (row: number) => min.z + row * depth / size;
  const positions: number[] = [];
  const quad = (a: number[], b: number[], c: number[], d: number[]) => positions.push(...a, ...b, ...c, ...a, ...c, ...d);
  const wall = (ax: number, az: number, bx: number, bz: number) =>
    quad([ax, groundY, az], [bx, groundY, bz], [bx, base, bz], [ax, base, az]);

  for (let row = 0; row < size; row++) {
    const north = z(row), south = z(row + 1);
    for (let col = 0; col < size;) {
      if (!filled(col, row)) { col++; continue; }
      const start = col;
      while (filled(col, row)) {
        if (!filled(col, row - 1)) wall(x(col + 1), north, x(col), north);
        if (!filled(col, row + 1)) wall(x(col), south, x(col + 1), south);
        col++;
      }
      const west = x(start), east = x(col);
      wall(west, north, west, south);
      wall(east, south, east, north);
      quad([west, base, north], [west, base, south], [east, base, south], [east, base, north]);
      quad([west, groundY, north], [east, groundY, north], [east, groundY, south], [west, groundY, south]);
    }
  }
  if (!positions.length) return null;
  const geometry = new BufferGeometry().setAttribute("position", new Float32BufferAttribute(positions, 3));
  geometry.computeVertexNormals();
  geometry.setAttribute("uv", new Float32BufferAttribute(new Float32Array(positions.length / 3 * 2), 2));
  geometry.addGroup(0, positions.length / 3, 1);
  projectFacadeUVs(geometry);
  geometry.clearGroups();
  const plinth = new Mesh(geometry, material);
  plinth.userData = { feature, landsdPlinth: true };
  return plinth;
}

export function pickableBuildingParts(parts: Mesh[], placingRouteEndpoint: boolean) {
  return placingRouteEndpoint ? parts.filter(part => !part.userData.landsdPlinth) : parts;
}

const genericBuildingLabel = /^(?:(?:mapped building|unnamed|unknown|block|tower|structure)|(?:(?:apartment|commercial|hospital|industrial|public|residential|retail|school|service|university) )?building(?: block| under construction)?|village house|house|shelter|grandstand|warehouse|kiosk|covered structure|temporary structure|podium|footbridge|dormitory|changing rooms|garage|car park|place of worship|public toilets)(?: near .+)?$/i;

export function hasDistinctBuildingName(feature: Feature) {
  return [feature.name, feature.localName].some(label => label?.trim() && !genericBuildingLabel.test(label.trim()));
}

export function pickedBuildingFeature({ object, point: { x, z } }: Intersection): Feature {
  const primary = object.userData.feature as Feature;
  const covered = object.userData.coveredFootprints as readonly Feature[] | undefined;
  if (!covered?.length) return primary;
  const contains = (ring: readonly Point[]) => {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [ax, az] = ring[j], [bx, bz] = ring[i];
      if ((az > z) !== (bz > z) && x < ax + (bx - ax) * (z - az) / (bz - az)) inside = !inside;
    }
    return inside;
  };
  const containing = covered.filter(feature => contains(feature.points) && !feature.holes?.some(contains));
  return containing.find(hasDistinctBuildingName) ?? (hasDistinctBuildingName(primary) ? primary : containing[0] ?? primary);
}

export function landsdBuildingCoverage(
  footprint: readonly Point[],
  models: readonly Object3D[],
  holes: readonly Point[][] = [],
  heightAt?: (x: number, z: number) => number,
) {
  if (footprint.length < 3) return 0;
  const size = coverageResolution;
  const xs = footprint.map(([x]) => x), zs = footprint.map(([, z]) => z);
  const minX = Math.min(...xs), minZ = Math.min(...zs);
  const width = Math.max(...xs) - minX, depth = Math.max(...zs) - minZ;
  if (width <= 0 || depth <= 0) return 0;
  const scaleX = size / width, scaleZ = size / depth;
  const samples = new Uint8Array(size * size);
  let inside = 0, covered = 0;

  for (let row = 0; row < size; row++) {
    const z = minZ + (row + .5) / scaleZ;
    const crossings: number[] = [];
    for (const ring of [footprint, ...holes]) {
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [ax, az] = ring[j], [bx, bz] = ring[i];
        if ((az > z) !== (bz > z)) crossings.push((ax + (bx - ax) * (z - az) / (bz - az) - minX) * scaleX);
      }
    }
    crossings.sort((a, b) => a - b);
    for (let i = 1; i < crossings.length; i += 2) {
      for (let col = Math.max(0, Math.ceil(crossings[i - 1] - .5)); col < size && col + .5 < crossings[i]; col++) {
        samples[row * size + col] = 1;
        inside++;
      }
    }
  }
  if (!inside) return 0;

  const terrain = heightAt && Float32Array.from(samples, (inside, cell) => inside
    ? heightAt(minX + (cell % size + .5) / scaleX, minZ + (Math.floor(cell / size) + .5) / scaleZ) : Infinity);
  for (const model of models) {
    if (covered === inside) break;
    projectModel(model, size, minX, minZ, scaleX, scaleZ, cell => {
      if (!samples[cell]) return;
      samples[cell] = 0;
      return ++covered === inside;
    }, terrain);
  }
  return covered / inside;
}

function projectModel(model: Object3D, size: number, minX: number, minZ: number, scaleX: number, scaleZ: number, visit: (cell: number) => boolean | void, terrain?: Float32Array) {
  const point = new Vector3();
  let complete = false;
  model.updateWorldMatrix(true, true);
  model.traverse(part => {
    if (!(part instanceof Mesh) || complete) return;
    const position = part.geometry.getAttribute("position"), index = part.geometry.getIndex();
    if (!position) return;
    const x = new Float32Array(position.count), z = new Float32Array(position.count);
    const y = terrain && new Float32Array(position.count);
    for (let i = 0; i < position.count; i++) {
      point.fromBufferAttribute(position, i).applyMatrix4(part.matrixWorld);
      x[i] = (point.x - minX) * scaleX;
      z[i] = (point.z - minZ) * scaleZ;
      if (y) y[i] = point.y;
    }
    for (let i = 0, count = index?.count ?? position.count; i + 2 < count; i += 3) {
      const a = index ? index.getX(i) : i, b = index ? index.getX(i + 1) : i + 1, c = index ? index.getX(i + 2) : i + 2;
      const ax = x[a], az = z[a], bx = x[b], bz = z[b], cx = x[c], cz = z[c];
      const abx = bx - ax, abz = bz - az, acx = cx - ax, acz = cz - az;
      const area = abx * acz - abz * acx;
      if (Math.abs(area) < 1e-6) continue;
      const left = Math.max(0, Math.ceil(Math.min(ax, bx, cx) - .5));
      const right = Math.min(size - 1, Math.floor(Math.max(ax, bx, cx) - .5));
      if (left > right) continue;
      const top = Math.max(0, Math.ceil(Math.min(az, bz, cz) - .5));
      const bottom = Math.min(size - 1, Math.floor(Math.max(az, bz, cz) - .5));
      for (let row = top; row <= bottom; row++) {
        const dz = row + .5 - az;
        for (let col = left; col <= right; col++) {
          const dx = col + .5 - ax;
          const u = (dx * acz - dz * acx) / area, v = (abx * dz - abz * dx) / area;
          const cell = row * size + col;
          if (u >= 0 && v >= 0 && u + v <= 1 &&
              (!terrain || !y || y[a] + u * (y[b] - y[a]) + v * (y[c] - y[a]) > terrain[cell]) && visit(cell)) {
            complete = true;
            return;
          }
        }
      }
    }
  });
}

export function projectRoofUVs(geometry: BufferGeometry, width: number, depth: number) {
  const positions = geometry.getAttribute("position");
  const uv = geometry.getAttribute("uv");
  for (const group of geometry.groups) {
    if (group.materialIndex !== 0) continue;
    for (let i = group.start; i < group.start + group.count; i++) {
      uv.setXY(i, .5 + positions.getX(i) / width, .5 - positions.getZ(i) / depth);
    }
  }
}

export type FacadeStyle = "residential" | "commercial" | "industrial" | "solid";

export function facadeStyleFor(feature: Pick<Feature, "category" | "height">): FacadeStyle {
  if (feature.height <= 3 || ["roof", "shelter", "steps", "parking", "plaza"].includes(feature.category)) return "solid";
  if (["apartments", "residential", "house", "dormitory"].includes(feature.category)) return "residential";
  if (["industrial", "warehouse", "service"].includes(feature.category)) return "industrial";
  return "commercial";
}

export function facadeDimensions(feature: Pick<Feature, "height" | "levels">, style: FacadeStyle) {
  const floor = feature.height / Number(feature.levels);
  return { bay: style === "industrial" ? 5 : style === "residential" ? 3 : 3.8, floor: floor >= 2.5 && floor <= 5.5 ? floor : 3.5 };
}

export function sampleFacadeRoof(points: readonly Point[], width: number, depth: number, image: ImageData) {
  const ring = points.length > 1 && points[0][0] === points[points.length - 1][0] && points[0][1] === points[points.length - 1][1]
    ? points.slice(0, -1) : points;
  if (ring.length < 3) return undefined;
  let signedArea = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x, z] = ring[i], [nx, nz] = ring[(i + 1) % ring.length];
    signedArea += x * nz - z * nx;
  }
  const channels: [number[], number[], number[]] = [[], [], []];
  for (let i = 0; i < ring.length; i++) {
    const [x, z] = ring[i], [nx, nz] = ring[(i + 1) % ring.length];
    const dx = nx - x, dz = nz - z, length = Math.hypot(dx, dz);
    if (length < .1) continue;
    const inset = Math.sign(signedArea) * Math.min(1.6, length / 5) / length;
    for (const fraction of [.25, .5, .75]) {
      const col = Math.floor((.5 + (x + fraction * dx - dz * inset) / width) * image.width);
      const row = Math.floor((.5 + (z + fraction * dz + dx * inset) / depth) * image.height);
      if (col < 0 || col >= image.width || row < 0 || row >= image.height) continue;
      const start = 4 * (row * image.width + col);
      if (!image.data[start + 3]) continue;
      channels.forEach((samples, channel) => samples.push(image.data[start + channel]));
    }
  }
  if (!channels[0].length) return undefined;
  return channels.map(samples => samples.sort((a, b) => a - b)[Math.floor(samples.length / 2)] / 255);
}

export function projectFacadeUVs(geometry: BufferGeometry, bay = 3.5, floor = 3.5) {
  const positions = geometry.getAttribute("position"), normals = geometry.getAttribute("normal");
  const uv = geometry.getAttribute("uv");
  for (const group of geometry.groups) {
    if (group.materialIndex !== 1) continue;
    for (let i = group.start; i < group.start + group.count; i++) {
      const alongWall = normals.getX(i) * positions.getZ(i) - normals.getZ(i) * positions.getX(i);
      uv.setXY(i, alongWall / bay, positions.getY(i) / floor);
    }
  }
}

export function createRealFacadeTexture(style: FacadeStyle) {
  const size = 64;
  const data = new Uint8Array(size * size * 4);
  const margins = { residential: 15, commercial: 7, industrial: 9, solid: size };
  const margin = margins[style];
  const top = style === "industrial" ? 47 : 53;
  const bottom = style === "industrial" ? 31 : 23;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const grain = ((x * 197 ^ y * 113 ^ x * y * 29) & 7) - 3;
    const glazed = x >= margin && x < size - margin && y >= bottom && y < top;
    const frame = x < margin + 2 || x >= size - margin - 2 || y < bottom + 2 || y >= top - 2
      || (style !== "industrial" && Math.abs(x - size / 2) <= 1);
    let shade = (y < 3 ? 208 : y === 3 ? 170 : y >= bottom - 3 && y < bottom && x >= margin - 2 && x <= size - margin + 2
      ? 230 : 218) + grain;
    const glass = glazed && !frame;
    if (glazed) shade = frame ? 170 + grain : 116 + 30 * (y - bottom) / (top - bottom) + grain;
    data.set([shade, shade + (glass ? 12 : 0), shade + (glass ? 20 : 0), 255], (y * size + x) * 4);
  }
  return tiledFacade(data, size);
}

function tiledFacade(data: Uint8Array, size: number) {
  const texture = new DataTexture(data, size, size);
  texture.colorSpace = SRGBColorSpace;
  texture.wrapS = texture.wrapT = RepeatWrapping;
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

export function liftLandsdGrayAtlasShadows(pixels: Uint8ClampedArray) {
  for (let i = 0; i < pixels.length; i += 4) {
    const min = Math.min(pixels[i], pixels[i + 1], pixels[i + 2]);
    const max = Math.max(pixels[i], pixels[i + 1], pixels[i + 2]);
    const lift = Math.max(0, 104 - max) * Math.max(0, 1 - (max - min) / 12);
    for (let rgb = 0; rgb < 3; rgb++) pixels[i + rgb] += lift;
  }
}
