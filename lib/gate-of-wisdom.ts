import { Mesh, MeshStandardMaterial } from "three";
import type { Object3D } from "three";
import type { Feature } from "./types";

export const gateOfWisdomId = "way/1072300298";
export const gateOfWisdomAsset = "/data/gate-of-wisdom.glb";
const gateHeightPerWidth = .590013;

export function gateOfWisdomPlacement(feature: Feature) {
  if (feature.id !== gateOfWisdomId || feature.points.length !== 5) return;
  const corners = feature.points.slice(0, 4);
  let width = 0, heading = 0;
  for (let i = 0; i < corners.length; i++) {
    const [ax, az] = corners[i], [bx, bz] = corners[(i + 1) % corners.length];
    const dx = bx - ax, dz = bz - az;
    const length = Math.hypot(dx, dz);
    if (length > width) {
      width = length;
      heading = dz > 0 ? Math.atan2(dz, -dx) : Math.atan2(-dz, dx);
    }
  }
  if (!width) return;
  const x = corners.reduce((sum, point) => sum + point[0], 0) / corners.length;
  const z = corners.reduce((sum, point) => sum + point[1], 0) / corners.length;
  return { x, z, width, heading, height: width * gateHeightPerWidth };
}

export function fitGateOfWisdom(
  asset: Object3D, mesh: Mesh, material: MeshStandardMaterial,
  { x, z, width, heading }: NonNullable<ReturnType<typeof gateOfWisdomPlacement>>, base: number,
) {
  const source = asset.getObjectByProperty("isMesh", true);
  if (!(source instanceof Mesh) || !source.geometry.hasAttribute("color")) throw new Error("Invalid gate model");
  const geometry = source.geometry.clone();
  mesh.geometry.dispose();
  mesh.geometry = geometry;
  mesh.position.set(x, base, z);
  mesh.scale.setScalar(width);
  mesh.rotation.y = heading;
  material.color.set(0xffffff);
  material.vertexColors = true;
  material.map = null;
  material.roughness = .9;
  material.metalness = .06;
  material.emissive.set(material.emissive.getHex() ? "#391501" : 0);
  material.needsUpdate = true;
  mesh.material = material;
}
