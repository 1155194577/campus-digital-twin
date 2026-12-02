import assert from "node:assert/strict";
import test from "node:test";
import { Box3, BoxGeometry, Int16BufferAttribute, Mesh, MeshStandardMaterial, Texture } from "three";
import { buildingModelFilename, extractBuildingModel } from "../lib/building-model-download.ts";

const rectangle = (left, right) => [[left, -2], [right, -2], [right, 2], [left, 2]];
const building = (id, name, points) => ({ id, kind: "building", name, points, lat: 22, lon: 114 });
const campus = { id: "cuhk", center: [22, 114] };

test("building download uses safe filenames while preserving bilingual names", () => {
  assert.equal(buildingModelFilename(building("a", "  ../A:B/塔樓  ", []), "glb"), "-A-B-塔樓.glb");
  assert.equal(buildingModelFilename(building("b", "CON.txt", []), "stl"), "_CON.txt.stl");
  assert.equal(buildingModelFilename(building("c", "...", []), "glb"), "building.glb");
});

test("a shared textured mesh exports the selected footprint only, preserving UVs and its local datum", () => {
  const college = building("a", "College", rectangle(-4, 4));
  const tower = building("b", "Tower Block", rectangle(0, 4));
  const textured = new MeshStandardMaterial({ map: new Texture() });
  const geometry = new BoxGeometry(8, 6, 4);
  geometry.setAttribute("position", new Int16BufferAttribute(geometry.getAttribute("position").array, 3));
  const photo = new Mesh(geometry, textured);
  photo.scale.x = .625;
  photo.position.y = 12;
  photo.userData = { feature: college, coveredFootprints: [tower] };
  const proxy = new Mesh(new BoxGeometry(4, 5, 4));
  proxy.visible = false;
  for (const [feature, left, right] of [[college, -2.5, 0], [tower, 0, 2.5]]) {
    const model = extractBuildingModel(feature, campus, proxy, [photo]);
    const bounds = new Box3().setFromObject(model);
    assert.equal(bounds.min.x, left);
    assert.equal(bounds.max.x, right);
    assert.equal(bounds.min.y, 0);
    assert.equal(bounds.max.y, 6);
    assert.equal(model.children[0].material.map, textured.map);
    const uv = model.children[0].geometry.getAttribute("uv");
    assert.ok(Array.from(uv.array).includes(.5), "UVs are interpolated at the split");
    assert.equal(model.userData.origin.sceneElevationMetres, 9);
    assert.equal(model.userData.featureId, feature.id);
  }
  assert.equal(photo.position.y, 12);
});

test("an uncovered building keeps fallback roof and wall materials", () => {
  const feature = building("b", "Tower", rectangle(-2, 2));
  const materials = [new MeshStandardMaterial({ map: new Texture() }), new MeshStandardMaterial({ map: new Texture() })];
  const fallback = new Mesh(new BoxGeometry(4, 5, 4), materials);
  fallback.position.y = 3;
  const result = extractBuildingModel(feature, campus, fallback, []);
  assert.deepEqual(result.children[0].material, materials);
  assert.equal(result.userData.geometry, "Campus Atlas fallback");
  assert.equal(result.userData.origin.sceneElevationMetres, .5);
});

test("a photo overlay keeps the fallback podium only when it is visible in the scene", () => {
  const feature = building("a", "College", rectangle(-4, 4));
  const tower = building("b", "Tower Block", rectangle(0, 4));
  const photo = new Mesh(new BoxGeometry(8, 6, 4));
  photo.position.y = 8;
  photo.userData = { feature, coveredFootprints: [tower] };
  const fallback = new Mesh(new BoxGeometry(8, 5, 4));
  fallback.position.y = 2.5;
  const model = extractBuildingModel(feature, campus, fallback, [photo]);
  assert.deepEqual(model.children.map(part => part.material), [photo.material, fallback.material]);
  assert.equal(new Box3().setFromObject(model).max.y, 11);
  assert.equal(model.userData.geometry, "LandsD photo mesh + Campus Atlas fallback");
  fallback.visible = false;
  const towerModel = extractBuildingModel(tower, campus, fallback, [photo]);
  assert.deepEqual(towerModel.children.map(part => part.material), [photo.material]);
});
