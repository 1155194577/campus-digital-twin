import * as THREE from "three";

export function printFitDistance(radius: number, fov: number, aspect: number) {
  const halfFov = THREE.MathUtils.degToRad(fov / 2);
  const limitingHalfFov = Math.atan(Math.tan(halfFov) * Math.min(aspect, 1));
  return radius / Math.sin(limitingHalfFov) * 1.1;
}

export function resizePrintCamera(camera: THREE.PerspectiveCamera, target: THREE.Vector3, radius: number, fittedDistance: number, aspect: number) {
  camera.aspect = aspect;
  if (!fittedDistance) return 0;
  const nextDistance = printFitDistance(radius, camera.fov, aspect);
  camera.position.sub(target).multiplyScalar(nextDistance / fittedDistance).add(target);
  return nextDistance;
}
