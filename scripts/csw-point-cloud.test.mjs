import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { decodeCampusTerrain, terrainHeight } from "../lib/campus-terrain.ts";
import { decodeCswPointCloud } from "../lib/csw-point-cloud.ts";

function readData(name) {
  const file = readFileSync(new URL(`../public/data/${name}`, import.meta.url));
  return file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength);
}

test("decodes georeferenced surface points, linear RGB, and nodata cells", () => {
  const data = Uint8Array.of(
    67, 83, 80, 49, 2, 0, 2, 0,
    25, 0, 0, 248, 0, 128, 0, 0,
    246, 255, 224, 7, 0, 0, 31, 0,
  );
  const { positions, colors } = decodeCswPointCloud(2, 2, data.buffer);
  assert.deepEqual(Array.from(positions), [-.5, 2.5, -.5, -.5, -1, .5, .5, 0, .5]);
  assert.deepEqual(Array.from(colors), [255, 0, 0, 0, 255, 0, 0, 0, 255]);
  assert.throws(() => decodeCswPointCloud(1, 2, data.buffer), /grid/);
  assert.throws(() => decodeCswPointCloud(2, 2, data.buffer.slice(0, -1)), /grid/);
  assert.throws(() => decodeCswPointCloud(2, 2, new ArrayBuffer(8)), /header/);
});

test("bundled LiDAR DSM points are within the host budget and local campus frame", () => {
  const { width, depth } = JSON.parse(readFileSync(new URL("../public/data/csw.json", import.meta.url)));
  const buffer = readData("csw-point-cloud.bin");
  assert.ok(buffer.byteLength <= 15_000_000);
  const { positions, colors } = decodeCswPointCloud(width, depth, buffer);
  assert.equal(positions.length, colors.length);
  assert.ok(positions.length / 3 > width * depth * .8, "expected most grid cells to have elevations");
  const terrain = decodeCampusTerrain(width, depth, readData("csw-terrain.bin"));
  let ground = 0, raised = 0;
  for (let i = 0; i < positions.length; i += 3 * 101) {
    const [x, y, z] = positions.subarray(i, i + 3);
    assert.ok(Math.abs(x) < width / 2 && Math.abs(z) < depth / 2);
    const difference = y - terrainHeight(terrain, x, z);
    if (Math.abs(difference) < 3) ground++;
    if (difference > 15) raised++;
  }
  assert.ok(ground > 1000, "ground returns should align with the existing terrain");
  assert.ok(raised > 1000, "the DSM should include roofs well above the terrain");
});
