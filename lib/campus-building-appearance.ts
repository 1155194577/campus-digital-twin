import type { BufferGeometry } from "three";

export function landsdBuildingFiles(campusId: string) {
  const tiles = campusId === "hkstp" ? ["hkstp"] : ["hkstp", "cuhk-north", "cuhk-south"];
  return tiles.map(tile => `/data/landsd-buildings-${tile}.glb`);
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
