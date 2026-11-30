import { Box3, Mesh, Vector3, type BufferGeometry, type Object3D } from "three";
import type { Point } from "./types";

const coverageResolution = 48;
export const minimumBuildingCoverage = .75;

export function landsdBuildingFiles(campusId: string) {
  const tiles = campusId === "hkstp" ? ["hkstp"] : ["hkstp", "cuhk-north", "cuhk-south"];
  return tiles.map(tile => `/data/landsd-buildings-${tile}.glb`);
}

export function landsdBuildingBounds(model: Object3D) {
  model.updateWorldMatrix(true, false);
  return new Box3().setFromObject(model);
}

export function flattenLandsdBuilding(models: readonly Object3D[]) {
  const base = Math.min(...models.map(model => landsdBuildingBounds(model).min.y));
  for (const model of models) model.position.y -= base + 1;
}

export function landsdBuildingCoverage(footprint: readonly Point[], models: readonly Object3D[]) {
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
    for (let i = 0, j = footprint.length - 1; i < footprint.length; j = i++) {
      const [ax, az] = footprint[j], [bx, bz] = footprint[i];
      if ((az > z) !== (bz > z)) crossings.push((ax + (bx - ax) * (z - az) / (bz - az) - minX) * scaleX);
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

  const point = new Vector3();
  for (const model of models) {
    if (covered === inside) break;
    model.updateWorldMatrix(true, true);
    model.traverse(part => {
      if (!(part instanceof Mesh) || covered === inside) return;
      const position = part.geometry.getAttribute("position"), index = part.geometry.getIndex();
      if (!position) return;
      const x = new Float32Array(position.count), z = new Float32Array(position.count);
      for (let i = 0; i < position.count; i++) {
        point.fromBufferAttribute(position, i).applyMatrix4(part.matrixWorld);
        x[i] = (point.x - minX) * scaleX;
        z[i] = (point.z - minZ) * scaleZ;
      }
      for (let i = 0, count = index?.count ?? position.count; i + 2 < count && covered < inside; i += 3) {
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
            const cell = row * size + col;
            if (!samples[cell]) continue;
            const dx = col + .5 - ax;
            const u = (dx * acz - dz * acx) / area, v = (abx * dz - abz * dx) / area;
            if (u >= 0 && v >= 0 && u + v <= 1) {
              samples[cell] = 0;
              covered++;
            }
          }
        }
      }
    });
  }
  return covered / inside;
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
