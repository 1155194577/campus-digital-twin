import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { ExtrudeGeometry } from "three";
import { buildingShape } from "../lib/campus-building-appearance.ts";
import { decodeCampusTerrain, terrainHeight } from "../lib/campus-terrain.ts";
import { combineCampuses } from "../lib/combined-campus.ts";
import { enrichCampusBuildings } from "../lib/csw-buildings.ts";
import { decodeCampusPointCloud, decodeCswPointCloud } from "../lib/csw-point-cloud.ts";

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

test("each bundled LAZ is a georeferenced RGB export of the campus surface grid", () => {
  for (const id of ["csw", "cuhk", "hkstp", "combined"]) {
    const grid = new DataView(readData(`${id}-point-cloud.bin`));
    let count = 0;
    for (let i = 8; i < grid.byteLength; i += 4) {
      if (grid.getInt16(i, true) !== -32768) count++;
    }
    const file = readFileSync(new URL(`../public/data/${id}-point-cloud.laz`, import.meta.url));
    assert.ok(file.length <= 25 * 1024 * 1024, `${id} within Cloudflare's asset limit`);
    assert.equal(file.toString("ascii", 0, 4), "LASF", id);
    assert.equal(file.readUInt16BE(24), 0x0104, `${id} LAS 1.4`);
    assert.equal(file[104], 0x80 | 7, `${id} compressed point format 7 (RGB)`);
    assert.equal(file.readBigUInt64LE(247), BigInt(count), `${id} valid cell count`);
    assert.ok(file.readUInt16LE(6) & 16, `${id} WKT CRS flag`);
    assert.ok(file.readUInt16LE(6) & 8, `${id} synthetic return numbers flag`);
    const vlrs = file.toString("ascii", 375, file.readUInt32LE(96));
    assert.match(vlrs, /PROJCS\[.*AXIS\["Northing",NORTH\],AXIS\["Easting",EAST\],AUTHORITY\["EPSG","2326"\]\]/, `${id} EPSG:2326 WKT1`);
  }
});

test("CUHK, HKSTP and combined LiDAR DSM point clouds align with their terrain and host budget", () => {
  const hkstp = JSON.parse(readFileSync(new URL("../public/data/hkstp.json", import.meta.url)));
  const cuhk = JSON.parse(readFileSync(new URL("../public/data/cuhk.json", import.meta.url)));
  const combined = combineCampuses([hkstp, cuhk]);
  for (const [id, campus, minCoverage, minRaised] of [
    ["hkstp", hkstp, 0.65, 250],
    ["cuhk", cuhk, 0.85, 1000],
    ["combined", combined, 0.8, 1000],
  ]) {
    const buffer = readData(`${id}-point-cloud.bin`);
    assert.ok(buffer.byteLength <= 20_000_000, `${id} within host asset budget`);
    const { positions, colors } = decodeCampusPointCloud(campus.width, campus.depth, buffer);
    assert.equal(positions.length, colors.length, id);
    assert.ok(positions.length / 3 > campus.width * campus.depth * minCoverage, `${id} point coverage`);
    const terrain = decodeCampusTerrain(campus.width, campus.depth, readData(`${id}-terrain.bin`));
    let ground = 0, raised = 0;
    for (let i = 0; i < positions.length; i += 3 * 101) {
      const [x, y, z] = positions.subarray(i, i + 3);
      assert.ok(Math.abs(x) < campus.width / 2 && Math.abs(z) < campus.depth / 2, id);
      const difference = y - terrainHeight(terrain, x, z);
      if (Math.abs(difference) < 3) ground++;
      if (difference > 15) raised++;
    }
    assert.ok(ground > 500, `${id} ground returns align with terrain`);
    assert.ok(raised > minRaised, `${id} DSM includes roofs above terrain`);
  }
});

test("CUHK and HKSTP iB1000 + LiDAR building supplements produce valid extrusions and preserve landmarks", () => {
  const hkstpRaw = JSON.parse(readFileSync(new URL("../public/data/hkstp.json", import.meta.url)));
  const cuhkRaw = JSON.parse(readFileSync(new URL("../public/data/cuhk.json", import.meta.url)));
  const hkstpSupp = JSON.parse(readFileSync(new URL("../public/data/hkstp-buildings.json", import.meta.url)));
  const cuhkSupp = JSON.parse(readFileSync(new URL("../public/data/cuhk-buildings.json", import.meta.url)));
  const combinedSupp = JSON.parse(readFileSync(new URL("../public/data/combined-buildings.json", import.meta.url)));
  const hkstp = enrichCampusBuildings(hkstpRaw, hkstpSupp);
  const cuhk = enrichCampusBuildings(cuhkRaw, cuhkSupp);
  const combined = enrichCampusBuildings(combineCampuses([hkstpRaw, cuhkRaw]), combinedSupp);

  assert.ok(Object.keys(hkstpSupp.heights).length >= 140);
  assert.ok(hkstpSupp.buildings.length >= 100);
  assert.ok(Object.keys(cuhkSupp.heights).length >= 650);
  assert.ok(cuhkSupp.buildings.length >= 1000);
  assert.ok(Object.keys(combinedSupp.heights).length >= 750);
  assert.ok(combinedSupp.buildings.length >= 1200);

  for (const [id, campus, supp] of [["hkstp", hkstp, hkstpSupp], ["cuhk", cuhk, cuhkSupp], ["combined", combined, combinedSupp]]) {
    const buildings = campus.features.filter(feature => feature.kind === "building");
    assert.equal(new Set(buildings.map(feature => feature.id)).size, buildings.length, `${id} unique ids`);
    for (const feature of buildings) {
      assert.ok(Number.isFinite(feature.height) && feature.height >= 1.5 && feature.height <= 200, `${id} ${feature.id}`);
      const solid = new ExtrudeGeometry(buildingShape(feature.points, feature.holes), { depth: feature.height, bevelEnabled: false });
      assert.ok(solid.groups.find(group => group.materialIndex === 0)?.count > 0, `${id} ${feature.id} roof triangles`);
      solid.dispose();
    }
    for (const feature of supp.buildings) {
      assert.match(feature.id, /^landsd\/\d+\/\d+\/\d+$/);
      assert.ok(feature.points.every(([x, z]) => Math.abs(x) <= campus.width / 2 + .01 && Math.abs(z) <= campus.depth / 2 + .01), `${id} ${feature.id}`);
    }
  }

  // Curated CUHK landmarks keep their original heights, and podiums stay below their towers.
  const cuhkById = new Map(cuhk.features.map(feature => [feature.id, feature]));
  assert.equal(cuhkById.get("way/230182600").height, 2, "New Asia Concourse");
  assert.equal(cuhkById.get("way/134408692").height, 37, "NA Water Tower");
  assert.equal(cuhkById.get("way/135193162").height, 37, "UC Water Tower");
  assert.ok(cuhkById.get("way/135716438").height < 12, "Harbour View 2 podium stays at podium height");
  assert.ok(cuhkById.get("way/1345999842").height < 12, "Lakeside 1 podium stays at podium height");
  assert.ok(cuhkById.get("way/1345999841").height < 12, "Lakeside 2 podium stays at podium height");

  // Combined view enriches the joined raw snapshot directly with combined-buildings.json
  // (no duplicate Staff Student Centre footprint, accurate heights, courtyard holes preserved).
  const combinedById = new Map(combined.features.map(feature => [feature.id, feature]));
  assert.equal(combinedById.get("way/135264060").height, 29.2, "PGH 5 keeps surveyed LandsD height");
  assert.equal(combinedById.get("way/135264060").heightSource, "landsd");
  assert.equal(combinedById.get("way/493826590").height, 49.8, "20E keeps surveyed LandsD height");
  assert.equal(combinedById.get("way/493826590").heightSource, "landsd");
  const b9919 = combined.features.filter(feature => feature.id.startsWith("landsd/1102439919/"));
  assert.equal(b9919.length, 2, "1102439919 keeps only its uncovered wings beside Staff Student Centre");
  assert.ok(b9919.some(feature => feature.area > 600) && b9919.some(feature => feature.area < 100));

  // combineCampuses also preserves surveyed heights if called on already-enriched campuses.
  const mergedEnriched = combineCampuses([hkstp, cuhk]);
  const mergedById = new Map(mergedEnriched.features.map(feature => [feature.id, feature]));
  assert.equal(mergedById.get("way/135264060").height, 29.2);
  assert.equal(mergedById.get("way/493826590").height, 49.8);

  const withHoles = combined.features.find(feature => feature.holes?.length);
  assert.ok(withHoles, "combined view preserves courtyard holes");
  for (const hole of withHoles.holes) {
    assert.ok(hole.every(([x, z]) => Math.abs(x) <= combined.width / 2 + 1 && Math.abs(z) <= combined.depth / 2 + 1));
  }
});
