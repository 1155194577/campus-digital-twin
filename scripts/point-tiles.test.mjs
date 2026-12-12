import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const tileDir = join(process.cwd(), "public", "tiles", "cuhk-3dtiles");

function readTileset() {
  return JSON.parse(readFileSync(join(tileDir, "tileset.json"), "utf8"));
}

function listFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...listFiles(path));
    else out.push(name);
  }
  return out;
}

test("the campus 3D Tiles tileset is a valid 3D Tiles 1.1 tileset", () => {
  const tileset = readTileset();
  assert.equal(tileset.asset?.version, "1.1");
  const root = tileset.root;
  assert.ok(root, "tileset has a root tile");
  assert.ok(Array.isArray(root.boundingVolume?.box), "root has a box bounding volume");
  assert.equal(root.transform?.length, 16, "root carries a geolocation transform");
  // The transform must place the tileset at the CUHK snapshot centre: the
  // rotation columns are the east-north-up frame and the translation column is
  // the WGS84 ECEF position.
  const [tx, ty, tz] = root.transform.slice(12, 15);
  const radius = Math.hypot(tx, ty, tz);
  const lat = Math.atan2(tz, Math.hypot(tx, ty)) * 180 / Math.PI;
  const lon = Math.atan2(ty, tx) * 180 / Math.PI;
  assert.ok(radius > 6.3e6 && radius < 6.4e6, "ECEF translation is on the WGS84 surface");
  assert.ok(Math.abs(lat - 22.4192) < 0.25, `latitude near CUHK, got ${lat}`);
  assert.ok(Math.abs(lon - 114.2066) < 0.25, `longitude near CUHK, got ${lon}`);
});

test("every tile content uri exists on disk as a glTF binary", () => {
  const tileset = readTileset();
  const files = new Set(listFiles(tileDir));
  const uris = [];
  const visit = node => {
    const uri = node.content?.uri ?? node.content?.url;
    if (uri) uris.push(uri);
    for (const child of node.children ?? []) visit(child);
  };
  visit(tileset.root);
  assert.ok(uris.length >= 20, `expected a real octree, got ${uris.length} content tiles`);
  for (const uri of uris) {
    assert.ok(files.has(uri), `referenced tile ${uri} exists`);
    const buffer = readFileSync(join(tileDir, uri));
    assert.deepEqual(
      [...buffer.slice(0, 4)],
      [0x67, 0x6c, 0x54, 0x46],
      `${uri} starts with the glTF magic`,
    );
  }
});

test("the tileset stays streamable and covers the campus extent", () => {
  const tileset = readTileset();
  const box = tileset.root.boundingVolume.box;
  // The box is centre + three half-axis vectors; the widest half extent is the
  // octree cube side in metres and should cover the ~1.7 km snapshot.
  const halfX = Math.hypot(box[3], box[4], box[5]);
  assert.ok(halfX > 400 && halfX < 4000, `cube half width ${halfX} covers the campus`);
  const rootError = tileset.root.geometricError;
  assert.ok(rootError > 0, "root geometric error allows distant visibility");
  const tileCount = listFiles(tileDir).filter(name => name.endsWith(".glb")).length;
  assert.ok(tileCount >= 20 && tileCount <= 400, `${tileCount} glb tiles is a streamable amount`);
});

test("the tile page wires the renderer to the shipped tileset", () => {
  const page = readFileSync(join(process.cwd(), "app", "point-tiles", "page.tsx"), "utf8");
  const scene = readFileSync(join(process.cwd(), "components", "point-tiles-scene.tsx"), "utf8");
  assert.match(page, /point-tiles-scene/);
  assert.match(scene, /3d-tiles-renderer/);
  assert.match(scene, /\/tiles\/cuhk-3dtiles\/tileset\.json/);
  assert.match(scene, /load-tileset/);
  // The renderer starts streaming on the first update() call in 0.5.x.
  assert.match(scene, /tiles\.update\(\)/);
});

test("the rebuild script matches the committed pipeline shape", () => {
  const script = readFileSync(join(process.cwd(), "scripts", "build_point_tiles.sh"), "utf8");
  assert.match(script, /entwine2tiles/);
  assert.match(script, /pointcloud2Tiles/);
  assert.match(script, /cuhk-point-cloud\.laz/);
  execSync("bash -n scripts/build_point_tiles.sh", { cwd: process.cwd() });
});
