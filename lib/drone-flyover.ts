import { Vector3 } from "three";
import { interpolatePose, type CameraPose } from "./camera-flight.ts";

const shot = (fromPosition: number[], fromTarget: number[], toPosition: number[], toTarget: number[]) => ({
  from: { position: new Vector3(...fromPosition), target: new Vector3(...fromTarget) },
  to: { position: new Vector3(...toPosition), target: new Vector3(...toTarget) },
});

// Coordinates are in each twin's local metres: east, elevation, south.
export const flyoverShots = {
  hkstp: shot([422, 378, -26], [31, 20, 72], [172, 289, -396], [26, 20, -57]),
  cuhk: shot([388, 455, -505], [28, 133, -139], [-268, 420, -506], [24, 143, -140]),
  csw: shot([-323, 518, 474], [54, 43, 8], [446, 435, 338], [126, 43, -25]),
};

export type FlyoverCampus = keyof typeof flyoverShots;
export const flyoverShotDuration = 8;

export function flyoverPose(campus: FlyoverCampus, seconds: number, out: CameraPose) {
  const { from, to } = flyoverShots[campus];
  return interpolatePose(from, to, .22 + .56 * Math.min(1, Math.max(0, seconds / flyoverShotDuration)), out);
}
