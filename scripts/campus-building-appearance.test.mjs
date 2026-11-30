import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { BoxGeometry, ExtrudeGeometry, Group, Mesh, PlaneGeometry, Shape, Texture, Vector2 } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import { flattenLandsdBuilding, landsdBuildingBounds, landsdBuildingCoverage, landsdBuildingFiles, minimumBuildingCoverage, projectRoofUVs } from "../lib/campus-building-appearance.ts";
import { combineCampuses, combinedBounds, landsdBuildingFrame } from "../lib/combined-campus.ts";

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

test("coverage uses the union of model geometry, not its bounding box or repeated area", () => {
  const footprint = [[0, 0], [10, 0], [10, 4], [4, 4], [4, 10], [0, 10]];
  const roof = (width, depth, x, z) => {
    const mesh = new Mesh(new PlaneGeometry(width, depth).rotateX(-Math.PI / 2));
    mesh.position.set(x, 4, z);
    return mesh;
  };
  const annex = roof(4, 4, 2, 2);
  const repeatedAnnex = annex.clone();
  const corner = roof(1, 1, 3.5, 9.5);
  const farCorner = roof(1, 1, 9.5, 3.5);
  assert.ok(landsdBuildingCoverage(footprint, [annex, repeatedAnnex, corner, farCorner]) < minimumBuildingCoverage);
  assert.equal(landsdBuildingCoverage(footprint, [annex, roof(6, 4, 7, 2), roof(4, 6, 2, 7)]), 1);
});

test("LandsD terrain roof bounds use the campus frame before the first render", () => {
  const scene = new Group();
  scene.position.set(100, 0, -300);
  scene.scale.x = 1.5;
  const roof = new Mesh(new BoxGeometry(10, 20, 30));
  roof.position.set(10, 40, 60);
  scene.add(roof);
  const { min, max } = landsdBuildingBounds(roof);
  assert.deepEqual(min.toArray(), [107.5, 30, -255]);
  assert.deepEqual(max.toArray(), [122.5, 50, -225]);
});

test("overlapping section bounds do not count as support where there is no roof underneath", () => {
  const lower = new Group();
  const wing = x => {
    const mesh = new Mesh(new BoxGeometry(4, 10, 4));
    mesh.position.set(x, 5, 0);
    return mesh;
  };
  lower.add(wing(-5), wing(5));
  const upper = new Mesh(new BoxGeometry(2, 2, 2));
  upper.position.y = 11;
  flattenLandsdBuilding([upper, lower]);
  assert.equal(landsdBuildingBounds(lower).min.y, -1);
  assert.equal(landsdBuildingBounds(upper).min.y, -1);
});

test("audit every bundled LandsD match against current footprints, including the 12W annex", async t => {
  const source = id => JSON.parse(readFileSync(new URL(`../public/data/${id}.json`, import.meta.url), "utf8"));
  const hkstp = source("hkstp"), cuhk = source("cuhk");
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).register(() => ({
    name: "CoverageTestTextures",
    loadTexture: () => Promise.resolve(new Texture()),
  }));
  const tiles = new Map(await Promise.all(landsdBuildingFiles("combined").map(async path => {
    const bytes = readFileSync(new URL(`../public${path}`, import.meta.url));
    const { scene } = await loader.parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), "");
    return [path, scene.children];
  })));
  const rejectedByCampus = new Map();
  for (const campus of [hkstp, cuhk, combineCampuses([hkstp, cuhk])]) {
    const { x, z, scaleX } = landsdBuildingFrame(campus.center);
    const scene = new Group();
    scene.position.set(x, 0, z);
    scene.scale.x = scaleX;
    const models = new Map();
    for (const path of landsdBuildingFiles(campus.id)) {
      for (const original of tiles.get(path)) {
        const model = original.clone();
        scene.add(model);
        const id = model.userData.featureId;
        models.set(id, [...models.get(id) ?? [], model]);
      }
    }
    const matches = campus.features.filter(feature => feature.kind === "building" && models.has(feature.id));
    const coverages = matches.map(feature => [feature.id, landsdBuildingCoverage(feature.points, models.get(feature.id))]);
    const rejected = coverages.filter(([, coverage]) => coverage < minimumBuildingCoverage);
    rejectedByCampus.set(campus.id, new Map(rejected));
    t.diagnostic(`${campus.id}: ${matches.length - rejected.length}/${matches.length} accepted; fallback ${rejected.map(([id, coverage]) => `${id} (${(coverage * 100).toFixed(1)}%)`).join(", ")}`);
    assert.ok(matches.length > rejected.length, `${campus.id} should retain well-covered models`);
    if (campus.id === "cuhk") {
      const sections = models.get("way/194547401");
      assert.equal(sections.length, 2);
      const lowest = () => sections.map(section => landsdBuildingBounds(section).min.y);
      const before = lowest();
      assert.ok(Math.abs(before[0] - before[1]) > 25);
      flattenLandsdBuilding(sections);
      const after = lowest();
      assert.ok(Math.abs(Math.min(...after) + 1) < 1e-8);
      assert.ok(Math.abs((after[0] - after[1]) - (before[0] - before[1])) < 1e-8);

      const leeShauKee = models.get("way/188010216");
      assert.equal(leeShauKee.length, 2);
      const beforeLee = leeShauKee.map(section => landsdBuildingBounds(section).min.y);
      assert.ok(Math.abs(beforeLee[0] - beforeLee[1]) > 10);
      flattenLandsdBuilding(leeShauKee);
      for (const section of leeShauKee) assert.ok(Math.abs(landsdBuildingBounds(section).min.y + 1) < 1e-8);
    }
  }
  for (const id of ["hkstp", "combined"]) {
    const coverage = rejectedByCampus.get(id).get("way/323784937");
    assert.ok(coverage > 0 && coverage < minimumBuildingCoverage, `12W should keep its full footprint in ${id}`);
  }
});
