import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Box3, BoxGeometry, ExtrudeGeometry, Group, Mesh, MeshStandardMaterial, Plane, PlaneGeometry, Raycaster, Shape, Texture, Vector2, Vector3 } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import { buildingRoofElevation, buildingShape, createLandsdPlinth, createRealFacadeTexture, flattenLandsdBuilding, landsdBuildingBounds, landsdBuildingCoverage, landsdBuildingFiles, landsdModelAboveTerrain, landsdModelClearsTerrain, landsdModelHasTextures, landsdPartialAboveFallback, liftLandsdGrayAtlasShadows, minimumBuildingCoverage, pickableBuildingParts, projectFacadeUVs, projectRoofUVs } from "../lib/campus-building-appearance.ts";
import { combinedLandsdFootprintResolver, facadeDimensions, facadeStyleFor, landsdCoveredFootprints, pickedBuildingFeature, sampleFacadeRoof } from "../lib/campus-building-appearance.ts";
import { decodeCampusTerrain, pickCampusSurface, terrainFootprintRange, terrainHeight } from "../lib/campus-terrain.ts";
import { combineCampuses, combinedBounds, landsdBuildingFrame } from "../lib/combined-campus.ts";
import { enrichCampusBuildings, enrichCswBuildings } from "../lib/csw-buildings.ts";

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

test("Real fallback façades tile in metres without replacing aerial roof UVs or introducing black texels", () => {
  const geometry = new ExtrudeGeometry(buildingShape([[0, 0], [7, 0], [7, 14], [0, 14]]), { depth: 7, bevelEnabled: false }).rotateX(-Math.PI / 2);
  projectRoofUVs(geometry, 50, 50);
  const caps = geometry.groups.find(group => group.materialIndex === 0);
  const walls = geometry.groups.find(group => group.materialIndex === 1);
  const uv = geometry.getAttribute("uv");
  const roof = uv.array.slice(caps.start * 2, (caps.start + caps.count) * 2);
  projectFacadeUVs(geometry);
  assert.deepEqual(uv.array.slice(caps.start * 2, (caps.start + caps.count) * 2), roof);
  assert.equal(Math.max(...Array.from({ length: walls.count }, (_, i) => uv.getY(walls.start + i))), 2);
  const texture = createRealFacadeTexture("solid");
  const shades = new Set(texture.image.data.filter((_, i) => i % 4 === 0));
  assert.ok(shades.size > 1 && Math.min(...shades) > 160);
  assert.ok(texture.generateMipmaps);
  texture.dispose();
  geometry.dispose();
});

test("Mount Sterling's dark neutral atlas patches are lifted without flattening coloured detail", () => {
  const pixels = Uint8ClampedArray.of(60, 60, 60, 255, 61, 61, 61, 128, 50, 70, 90, 255, 130, 132, 131, 255);
  liftLandsdGrayAtlasShadows(pixels);
  assert.deepEqual([...pixels], [104, 104, 104, 255, 104, 104, 104, 128, 50, 70, 90, 255, 130, 132, 131, 255]);
});

test("Real fallback façades use distinct window styles, mapped floors and an inset roof tint", () => {
  const home = { category: "apartments", height: 24, levels: "8" };
  assert.equal(facadeStyleFor(home), "residential");
  assert.equal(facadeStyleFor({ category: "industrial", height: 20 }), "industrial");
  assert.equal(facadeStyleFor({ category: "shelter", height: 4 }), "solid");
  assert.deepEqual(facadeDimensions(home, facadeStyleFor(home)), { bay: 3, floor: 3 });
  const homeTexture = createRealFacadeTexture("residential");
  const solidTexture = createRealFacadeTexture("solid");
  const at = 4 * (40 * 64 + 25);
  const homeGlass = homeTexture.image.data.slice(at, at + 4);
  assert.ok(homeGlass[0] > 100 && homeGlass[2] > homeGlass[0]);
  assert.ok(solidTexture.image.data[at] > 200);
  assert.ok(homeTexture.generateMipmaps && solidTexture.generateMipmaps);
  homeTexture.dispose();
  solidTexture.dispose();

  const width = 32, height = 32;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 8; y < 24; y++) for (let x = 8; x < 24; x++) data.set([204, 102, 51, 255], 4 * (y * width + x));
  const outline = [[-8, -8], [8, -8], [8, 8], [-8, 8]];
  const roof = { width, height, data };
  assert.deepEqual(sampleFacadeRoof(outline, width, height, roof), [.8, .4, .2]);
  assert.deepEqual(sampleFacadeRoof(outline.toReversed(), width, height, roof), [.8, .4, .2]);
});

test("CSW partial tower models preserve podium coverage and buried meshes cannot replace a fallback", () => {
  const bounds = new Box3(new Vector3(-5, 0, -5), new Vector3(5, 8, 5));
  assert.equal(landsdModelAboveTerrain(bounds, () => 9), false);
  assert.equal(landsdModelAboveTerrain(bounds, x => x >= 0 ? 9 : 5), true);
  assert.equal(landsdPartialAboveFallback(.26, 62, 39), true);
  assert.equal(landsdPartialAboveFallback(.26, 34, 39), false);
  assert.equal(landsdPartialAboveFallback(.01, 62, 39), false);
  assert.equal(buildingRoofElevation(10, 4, 13, 14), 14, "surveyed podium roofs do not rise with the highest adjacent ground");
  assert.equal(buildingRoofElevation(10, 4, 13, 3), 23, "a subterranean source elevation cannot hide a fallback");
  const shell = [[-10, -10], [10, -10], [10, 10], [-10, 10]];
  const courtyard = [[-6, -6], [6, -6], [6, 6], [-6, 6]];
  const geometry = new ExtrudeGeometry(buildingShape(shell, [courtyard]), { depth: 8, bevelEnabled: false }).rotateX(-Math.PI / 2);
  const model = new Mesh(geometry);
  assert.ok(landsdBuildingCoverage(shell, [model]) < minimumBuildingCoverage, "the courtyard is open");
  assert.ok(landsdBuildingCoverage(shell, [model], [courtyard]) > .97, "the courtyard is not an uncovered building section");
  geometry.dispose();
});

test("each campus loads every LandsD tile that holds one of its buildings", () => {
  const tileFeatureIds = tile => {
    const bytes = readFileSync(new URL(`../public/data/landsd-buildings-${tile}.glb`, import.meta.url));
    const gltf = JSON.parse(bytes.toString("utf8", 20, 20 + bytes.readUInt32LE(12)));
    return new Set(gltf.nodes.map(node => node.extras?.featureId).filter(Boolean));
  };
  const tiles = Object.fromEntries(["hkstp", "hkstp-facades", "cuhk-north", "cuhk-south", "cuhk-facades-a", "cuhk-facades-b", "csw-a", "csw-b", "csw-c", "csw-d", "csw-e", "csw-f", "csw-g"].map(tile => [tile, tileFeatureIds(tile)]));
  for (const id of ["hkstp", "cuhk", "csw"]) {
    const original = JSON.parse(readFileSync(new URL(`../public/data/${id}.json`, import.meta.url)));
    const campus = enrichCampusBuildings(original, JSON.parse(readFileSync(new URL(`../public/data/${id}-buildings.json`, import.meta.url))));
    const loaded = landsdBuildingFiles(id).map(path => path.match(/landsd-buildings-(.+)\.glb$/)[1]);
    if (id === "csw") {
      const known = new Set(campus.features.filter(feature => feature.kind === "building").map(feature => feature.id));
      for (const tile of loaded) for (const feature of tiles[tile]) assert.ok(known.has(feature), `${tile}: ${feature}`);
    }
    for (const feature of campus.features) {
      if (feature.kind !== "building") continue;
      for (const [tile, ids] of Object.entries(tiles)) {
        if (ids.has(feature.id)) assert.ok(loaded.includes(tile), `${id} ${feature.id} needs ${tile}`);
      }
    }
  }
});

test("each campus loads bundled, photo-textured building geometry within the static host file limit", () => {
  const hkstp = landsdBuildingFiles("hkstp");
  const cuhk = landsdBuildingFiles("cuhk");
  const csw = landsdBuildingFiles("csw");
  assert.ok(hkstp.length < cuhk.length);
  assert.ok(hkstp.includes("/data/landsd-buildings-hkstp-facades.glb"));
  assert.ok(cuhk.includes("/data/landsd-buildings-cuhk-facades-a.glb"));
  assert.ok(cuhk.includes("/data/landsd-buildings-cuhk-facades-b.glb"));
  assert.deepEqual(landsdBuildingFiles("combined"), cuhk);
  assert.deepEqual(csw, ["/data/landsd-buildings-csw-a.glb", "/data/landsd-buildings-csw-b.glb", "/data/landsd-buildings-csw-c.glb", "/data/landsd-buildings-csw-d.glb", "/data/landsd-buildings-csw-e.glb", "/data/landsd-buildings-csw-f.glb", "/data/landsd-buildings-csw-g.glb"]);
  for (const path of [...cuhk, ...csw]) {
    const bytes = readFileSync(new URL(`../public${path}`, import.meta.url));
    assert.equal(bytes.toString("ascii", 0, 4), "glTF");
    assert.ok(bytes.length < 25 * 1024 * 1024);
    const model = JSON.parse(bytes.toString("utf8", 20, 20 + bytes.readUInt32LE(12)));
    assert.ok(model.extensionsRequired.includes("EXT_meshopt_compression"));
    assert.ok(model.materials.some(material => material.pbrMetallicRoughness?.baseColorTexture));
    if (path.endsWith("csw-g.glb") || path.includes("-facades")) {
      assert.ok(bytes.length <= 10_000_000);
      for (const mesh of model.meshes) for (const primitive of mesh.primitives) {
        const colorTexture = model.materials[primitive.material].pbrMetallicRoughness?.baseColorTexture;
        assert.ok(colorTexture && Number.isInteger(primitive.attributes.TEXCOORD_0));
        assert.ok(Number.isInteger(model.images[model.textures[colorTexture.index].source].bufferView));
      }
    }
    for (const index of model.scenes[0].nodes) {
      assert.match(model.nodes[index].extras.featureId, /^(?:way|relation|landsd)\//);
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

test("mostly buried model coverage does not replace the fallback footprint", () => {
  const footprint = [[-5, -5], [5, -5], [5, 5], [-5, 5]];
  const model = new Group();
  model.add(new Mesh(new BoxGeometry(10, 1, 10)));
  const highSection = new Mesh(new BoxGeometry(1, 8, 10));
  highSection.position.x = -4.5;
  model.add(highSection);
  const heightAt = () => 2;
  assert.ok(landsdModelClearsTerrain(model, heightAt));
  assert.equal(landsdBuildingCoverage(footprint, [model]), 1);
  const visibleCoverage = landsdBuildingCoverage(footprint, [model], [], heightAt);
  assert.ok(visibleCoverage > .05 && visibleCoverage < .2);
  assert.ok(visibleCoverage < minimumBuildingCoverage);
  assert.equal(landsdPartialAboveFallback(visibleCoverage, 4, 2), false);
});

test("a LandsD plinth selects its building normally and lets route endpoint clicks through to the ground", () => {
  const frame = new Group();
  frame.position.set(50, 0, 70);
  frame.scale.x = 1.25;
  const section = new Group();
  const row = new Mesh(new BoxGeometry(9, 4, 3));
  row.position.set(4.5, 10, 1.5);
  const wing = new Mesh(new BoxGeometry(3, 4, 6));
  wing.position.set(1.5, 10, 6);
  section.add(row, wing);
  frame.add(section);
  const feature = { id: "way/example" };
  const facade = new MeshStandardMaterial();
  const plinth = createLandsdPlinth(section, 0, facade, feature);
  assert.equal(plinth.material, facade);
  assert.ok(plinth.geometry.getAttribute("uv").array.some(value => value !== 0));
  const bounds = landsdBuildingBounds(plinth);
  assert.deepEqual(bounds.min.toArray(), [50, 0, 70]);
  assert.deepEqual(bounds.max.toArray(), [61.25, 8, 79]);
  const parts = [row, wing, plinth];
  const click = new Raycaster(new Vector3(56, 4, 65), new Vector3(0, -1, 2).normalize());
  const normalHit = pickCampusSurface(click, pickableBuildingParts(parts, false), []);
  assert.equal(normalHit.object, plinth);
  assert.equal(normalHit.object.userData.feature, feature);
  const routeParts = pickableBuildingParts(parts, true);
  assert.equal(pickCampusSurface(click, routeParts, []), undefined);
  const groundPoint = click.ray.intersectPlane(new Plane(new Vector3(0, 1, 0)), new Vector3());
  assert.deepEqual(groundPoint.toArray(), [56, 0, 73]);
  const roofClick = new Raycaster(new Vector3(56, 15, 71), new Vector3(0, -1, 0));
  assert.equal(pickCampusSurface(roofClick, routeParts, []).object, row);
  const notchHit = pickCampusSurface(new Raycaster(new Vector3(56, 15, 76), new Vector3(0, -1, 0)), [plinth], []);
  assert.equal(notchHit, undefined);
  section.position.y = -8;
  assert.equal(createLandsdPlinth(section, 0, facade, feature), null);
});

test("CSW textured roofs survive selection and clipped models leave an aerial fallback above terrain", async () => {
  const source = name => readFileSync(new URL(`../public/data/${name}`, import.meta.url));
  const buffer = bytes => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const campus = enrichCswBuildings(JSON.parse(source("csw.json")), JSON.parse(source("csw-buildings.json")));
  const terrain = decodeCampusTerrain(campus.width, campus.depth, buffer(source("csw-terrain.bin")));
  const heightAt = (x, z) => terrainHeight(terrain, x, z);
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).register(() => ({
    name: "CswCoverageTestTextures",
    loadTexture: () => Promise.resolve(new Texture()),
  }));
  const world = new Group();
  const { x, z, scaleX } = landsdBuildingFrame(campus.center);
  world.position.set(x, 0, z);
  world.scale.x = scaleX;
  for (const path of landsdBuildingFiles("csw")) {
    const { scene } = await loader.parseAsync(buffer(source(path.split("/").pop())), "");
    world.add(...scene.children);
  }
  const roots = Map.groupBy(world.children, root => root.userData.featureId);
  const byId = new Map(campus.features.map(feature => [feature.id, feature]));
  for (const id of [
    "way/813164765", "way/605240704", "way/1082128897", "way/769363046",
    "way/1082128898", "way/456154229", "way/708016703", "landsd/1108245372/0/0",
  ]) {
    const feature = byId.get(id);
    const models = roots.get(id);
    assert.ok(landsdBuildingCoverage(feature.points, models, feature.holes) >= minimumBuildingCoverage, id);
    assert.equal(models.filter(model => landsdModelClearsTerrain(model, heightAt)).length, 0, id);
    const { low, high } = terrainFootprintRange(terrain, feature.points, feature.holes);
    assert.ok(buildingRoofElevation(feature.height, low, high, feature.roofElevation) >= high + .5, id);
  }
  for (const [id, keep] of [["relation/2862687/215642056", true], ["way/963659433", false]]) {
    const feature = byId.get(id);
    const models = roots.get(id);
    const textured = models.filter(landsdModelHasTextures);
    assert.equal(textured.length, models.length - 1, id);
    assert.equal(landsdBuildingCoverage(feature.points, textured, feature.holes) >= minimumBuildingCoverage, keep, id);
  }
});

test("HKSTP and CUHK façade supplements replace visible fallback buildings in terrain mode", async () => {
  const read = name => readFileSync(new URL(`../public/data/${name}`, import.meta.url));
  const buffer = bytes => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).register(() => ({
    name: "CampusFacadeTestTextures",
    loadTexture: () => Promise.resolve(new Texture()),
  }));
  const frameTile = async (campus, path) => {
    const { scene } = await loader.parseAsync(buffer(read(path.split("/").pop())), "");
    const { x, z, scaleX } = landsdBuildingFrame(campus.center);
    scene.position.set(x, 0, z);
    scene.scale.x = scaleX;
    return scene;
  };
  for (const id of ["hkstp", "cuhk"]) {
    const campus = enrichCampusBuildings(JSON.parse(read(`${id}.json`)), JSON.parse(read(`${id}-buildings.json`)));
    const terrain = decodeCampusTerrain(campus.width, campus.depth, buffer(read(`${id}-terrain.bin`)));
    const heightAt = (x, z) => terrainHeight(terrain, x, z);
    const features = new Map(campus.features.filter(feature => feature.kind === "building").map(feature => [feature.id, feature]));
    const files = landsdBuildingFiles(id);
    const tiles = await Promise.all(files.map(path => frameTile(campus, path)));
    const roots = paths => tiles.flatMap((scene, i) => paths(files[i]) ? scene.children : []);
    const baseline = new Set(roots(path => !path.includes("-facades")).map(child => child.userData.featureId));
    const matches = Map.groupBy(roots(path => path.includes(`-${id}-facades`)), child => child.userData.featureId);
    const visibleCoverage = (feature, models) => landsdBuildingCoverage(feature.points, models.filter(model =>
      landsdModelHasTextures(model) && landsdModelClearsTerrain(model, heightAt)), feature.holes, heightAt);
    let replacements = 0;
    for (const [featureId, models] of matches) {
      const feature = features.get(featureId);
      assert.ok(feature, featureId);
      if (baseline.has(featureId)) continue;
      if (visibleCoverage(feature, models) >= minimumBuildingCoverage) replacements++;
    }
    assert.ok(replacements > 0, `${id} must use added photo-textured meshes on previously unmatched footprints`);
    if (id === "hkstp") {
      const tower = features.get("way/600174015");
      const fragment = features.get("landsd/1810137423/0/1");
      const models = roots(() => true).filter(model => model.userData.featureId === tower.id &&
        landsdModelHasTextures(model) && landsdModelClearsTerrain(model, heightAt));
      const coveredFootprints = landsdCoveredFootprints([fragment], models, heightAt);
      assert.deepEqual(coveredFootprints, [fragment]);
      assert.equal(fragment.name, "");
      const parts = [];
      for (const model of models) model.traverse(part => {
        if (!(part instanceof Mesh)) return;
        part.userData.feature = tower;
        part.userData.coveredFootprints = coveredFootprints;
        parts.push(part);
      });
      const hit = pickCampusSurface(new Raycaster(new Vector3(-445, 180, -496), new Vector3(0, -1, 0)), parts, []);
      assert.ok(hit);
      assert.equal(pickedBuildingFeature(hit), tower);
      hit.object.userData.coveredFootprints = [{ ...fragment, name: "Building block near an adjacent road" }];
      assert.equal(pickedBuildingFeature(hit), tower);
    }
    if (id === "cuhk") {
      const all = Map.groupBy(roots(() => true), child => child.userData.featureId);
      const franklin = "way/135265606", villageOffice = "way/166475878";
      assert.ok(visibleCoverage(features.get(franklin), all.get(franklin)) >= minimumBuildingCoverage, "Benjamin Franklin Centre clears the rendered terrain");
      assert.ok(visibleCoverage(features.get(villageOffice), all.get(villageOffice)) < .2, "Cheung Shue Tan village office still needs its fallback");
      const college = features.get("way/230185998");
      const tower = features.get("landsd/1810073539/0/0");
      assert.equal(tower.name, "Tower Block");
      const models = all.get(college.id).filter(model =>
        landsdModelHasTextures(model) && landsdModelClearsTerrain(model, heightAt));
      const coverage = landsdBuildingCoverage(college.points, models, college.holes, heightAt);
      const { low, high } = terrainFootprintRange(terrain, college.points, college.holes);
      const fallbackRoof = buildingRoofElevation(college.height, low, high, college.roofElevation, college.heightSource);
      assert.ok(coverage < minimumBuildingCoverage);
      assert.ok(landsdPartialAboveFallback(coverage, Math.max(...models.map(model => landsdBuildingBounds(model).max.y)), fallbackRoof));
      assert.ok(!all.has(tower.id));
      const coveredFootprints = landsdCoveredFootprints([college, tower, features.get(villageOffice)], models, heightAt);
      assert.deepEqual(coveredFootprints, [tower]);
      const parts = [];
      for (const model of models) model.traverse(part => {
        if (!(part instanceof Mesh)) return;
        part.userData.feature = college;
        part.userData.coveredFootprints = coveredFootprints;
        parts.push(part);
      });
      const click = (x, z) => pickCampusSurface(new Raycaster(new Vector3(x, 180, z), new Vector3(0, -1, 0)), parts, []);
      const towerHit = click(390, 47);
      assert.ok(towerHit);
      assert.equal(pickedBuildingFeature(towerHit), tower);
      const collegeHit = click(364, 38);
      assert.ok(collegeHit);
      assert.equal(pickedBuildingFeature(collegeHit), college);
    }
  }
});

test("combined view matches CUHK photo models to renumbered surveyed footprint parts", async () => {
  const read = name => readFileSync(new URL(`../public/data/${name}`, import.meta.url));
  const json = name => JSON.parse(read(`${name}.json`));
  const campus = enrichCampusBuildings(combineCampuses([json("hkstp"), json("cuhk")]), json("combined-buildings"));
  const features = campus.features.filter(feature => feature.kind === "building");
  const resolve = combinedLandsdFootprintResolver(features);
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).register(() => ({
    name: "CombinedFacadeTestTextures",
    loadTexture: () => Promise.resolve(new Texture()),
  }));
  const { x, z, scaleX } = landsdBuildingFrame(campus.center);
  const roots = (await Promise.all(landsdBuildingFiles("combined").filter(path => path.includes("-facades")).map(async path => {
    const bytes = read(path.split("/").pop());
    const { scene } = await loader.parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), "");
    scene.position.set(x, 0, z);
    scene.scale.x = scaleX;
    return scene.children;
  }))).flat();
  for (const record of ["1102440685", "1810199591"]) {
    const original = `landsd/${record}/0/1`;
    const target = `landsd/${record}/0/0`;
    const model = roots.find(root => root.userData.featureId === original);
    const footprint = features.find(feature => feature.id === target);
    assert.ok(model && footprint && !features.some(feature => feature.id === original));
    assert.equal(resolve(model), target);
    assert.ok(landsdBuildingCoverage(footprint.points, [model], footprint.holes) >= minimumBuildingCoverage);
  }
  const outside = roots.find(root => root.userData.featureId === "landsd/1102439811/0/0");
  assert.ok(outside && !features.some(feature => feature.id === outside.userData.featureId));
  assert.equal(resolve(outside), outside.userData.featureId);
});

test("audit the original LandsD matches against base footprints, including the 12W annex", async t => {
  const source = id => JSON.parse(readFileSync(new URL(`../public/data/${id}.json`, import.meta.url), "utf8"));
  const hkstp = source("hkstp"), cuhk = source("cuhk");
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).register(() => ({
    name: "CoverageTestTextures",
    loadTexture: () => Promise.resolve(new Texture()),
  }));
  const originalTiles = id => landsdBuildingFiles(id).filter(path => !path.includes("-facades"));
  const tiles = new Map(await Promise.all(originalTiles("combined").map(async path => {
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
    for (const path of originalTiles(campus.id)) {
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
    if (campus.id !== "hkstp") {
      const coverageById = new Map(coverages);
      for (const [name, id] of [["君子塔", "way/134408692"], ["淑女塔", "way/135193162"]]) {
        const coverage = coverageById.get(id);
        t.diagnostic(`${campus.id}: ${name} mesh coverage ${(coverage * 100).toFixed(1)}%`);
        assert.ok(coverage >= minimumBuildingCoverage, `${name} should use its LandsD mesh in ${campus.id}`);
      }
    }
    if (campus.id === "cuhk") {
      const fixtures = [
        ["Wu Yee Sun College", "way/194547401", 2, 25],
        ["Lee Shau Kee Building", "way/188010216", 2, 10],
        ["Benjamin Franklin Centre", "way/135265606", 4, 6],
      ];
      for (const [name, id, count, minimumBaseDifference] of fixtures) {
        const sections = models.get(id);
        assert.equal(sections.length, count, name);
        const before = sections.map(landsdBuildingBounds);
        const bases = before.map(box => box.min.y);
        const base = Math.min(...bases);
        assert.ok(Math.max(...bases) - base > minimumBaseDifference, name);
        if (name === "Benjamin Franklin Centre") {
          assert.ok(before.some((one, i) => before.slice(i + 1).some(other =>
            Math.abs(one.max.y - other.max.y) < .01 && Math.abs(one.min.y - other.min.y) > 6)));
        }
        flattenLandsdBuilding(sections);
        sections.map(landsdBuildingBounds).forEach((after, i) => {
          assert.ok(Math.abs(after.min.y - (before[i].min.y - base - 1)) < 1e-8, name);
          assert.ok(Math.abs(after.max.y - (before[i].max.y - base - 1)) < 1e-8, name);
        });
        if (name === "Lee Shau Kee Building") {
          const facade = new MeshStandardMaterial();
          const feature = matches.find(feature => feature.id === id);
          const foundations = sections.map(section => createLandsdPlinth(section, -1, facade, feature)).filter(Boolean);
          assert.equal(foundations.length, 1);
          const groundToBase = landsdBuildingBounds(foundations[0]);
          assert.equal(groundToBase.min.y, -1);
          assert.ok(Math.abs(groundToBase.max.y - (Math.max(...bases) - base - 1)) < 1e-5);
        }
      }
    }
  }
  for (const id of ["hkstp", "combined"]) {
    const coverage = rejectedByCampus.get(id).get("way/323784937");
    assert.ok(coverage > 0 && coverage < minimumBuildingCoverage, `12W should keep its full footprint in ${id}`);
  }
});
