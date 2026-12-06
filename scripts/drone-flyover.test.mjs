import assert from "node:assert/strict";
import test from "node:test";
import { Vector3 } from "three";
import { flyoverPose, flyoverShotDuration, flyoverShots } from "../lib/drone-flyover.ts";

const pose = (campus, time) => flyoverPose(campus, time, { position: new Vector3(), target: new Vector3() });

test("each campus shot moves over the model deterministically", () => {
  assert.deepEqual(Object.keys(flyoverShots), ["hkstp", "cuhk", "csw"]);
  for (const campus of Object.keys(flyoverShots)) {
    const start = pose(campus, 0), middle = pose(campus, flyoverShotDuration / 2), end = pose(campus, flyoverShotDuration);
    assert.ok(start.position.distanceTo(end.position) > 100);
    assert.ok(middle.position.y > middle.target.y);
    assert.deepEqual(pose(campus, flyoverShotDuration / 2), middle);
  }
});

test("clamps time before and after a shot", () => {
  assert.deepEqual(pose("hkstp", -1), pose("hkstp", 0));
  assert.deepEqual(pose("csw", 100), pose("csw", flyoverShotDuration));
});
