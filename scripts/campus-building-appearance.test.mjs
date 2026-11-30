import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { ExtrudeGeometry, Shape, Vector2 } from "three";
import { landsdBuildingFiles, projectRoofUVs } from "../lib/campus-building-appearance.ts";
import { combinedBounds, landsdBuildingFrame } from "../lib/combined-campus.ts";

test("LandsD models in the combined frame translate to a campus's own origin", () => {
  const [west, south, east, north] = combinedBounds;
  const centre = [(south + north) / 2, (west + east) / 2];
  assert.deepEqual(landsdBuildingFrame(centre), { x: 0, z: 0, scaleX: 1 });
  const [lat, lon] = [22.426, 114.2105];
  const x = (lon - centre[1]) * 111320 * Math.cos(centre[0] * Math.PI / 180);
  const z = (centre[0] - lat) * 111320;
  const frame = landsdBuildingFrame([lat, lon]);
  assert.ok(Math.abs(x * frame.scaleX + frame.x) < 1e-8);
  assert.equal(z + frame.z, 0);
});

test("aerial roof caps use the same north-up UV coordinates as the campus ground", () => {
  const geometry = new ExtrudeGeometry(new Shape([
    new Vector2(-20, -10), new Vector2(20, -10), new Vector2(20, 10), new Vector2(-20, 10),
  ]), { depth: 5, bevelEnabled: false }).rotateX(-Math.PI / 2);
  const uv = geometry.getAttribute("uv");
  const walls = geometry.groups.find(group => group.materialIndex === 1);
  const before = Array.from(uv.array.slice(walls.start * 2));
  projectRoofUVs(geometry, 80, 40);
  const caps = geometry.groups.find(group => group.materialIndex === 0);
  const positions = geometry.getAttribute("position");
  for (let i = caps.start; i < caps.start + caps.count; i++) {
    assert.equal(uv.getX(i), positions.getX(i) < 0 ? .25 : .75);
    assert.equal(uv.getY(i), positions.getZ(i) < 0 ? .75 : .25);
  }
  assert.deepEqual(Array.from(uv.array.slice(walls.start * 2)), before);
});

test("each campus loads bundled, photo-textured building geometry within the static host file limit", () => {
  const hkstp = landsdBuildingFiles("hkstp");
  const cuhk = landsdBuildingFiles("cuhk");
  assert.ok(hkstp.length < cuhk.length);
  assert.deepEqual(landsdBuildingFiles("combined"), cuhk);
  for (const path of cuhk) {
    const bytes = readFileSync(new URL(`../public${path}`, import.meta.url));
    assert.equal(bytes.toString("ascii", 0, 4), "glTF");
    assert.ok(bytes.length < 25 * 1024 * 1024);
    const model = JSON.parse(bytes.toString("utf8", 20, 20 + bytes.readUInt32LE(12)));
    assert.ok(model.extensionsRequired.includes("EXT_meshopt_compression"));
    assert.ok(model.materials.some(material => material.pbrMetallicRoughness?.baseColorTexture));
    for (const index of model.scenes[0].nodes) {
      assert.match(model.nodes[index].extras.featureId, /^(?:way|relation)\//);
    }
  }
});
