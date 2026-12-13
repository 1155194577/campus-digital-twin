import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";
import * as THREE from "three";
import ts from "typescript";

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

test("the globe transform places the HKPD source origin at its WGS84 ellipsoidal height", () => {
  const { asset, root } = readTileset();
  assert.equal(asset.extras.entwine2tiles.origin[2], 131);
  const transform = root.transform;
  const [x, y] = transform.slice(12, 15);
  const sinLat = transform[10];
  const cosLat = Math.sqrt(1 - sinLat ** 2);
  const flattening = 1 / 298.257223563;
  const primeVerticalRadius = 6378137 / Math.sqrt(1 - flattening * (2 - flattening) * sinLat ** 2);
  const height = Math.hypot(x, y) / cosLat - primeVerticalRadius;
  assert.ok(Math.abs(height - 128.196) < 0.001, `expected 128.196 m WGS84, got ${height} m`);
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

test("the tile viewer mounts one canvas, styles loaded points, and reports a failed root", async () => {
  const source = readFileSync(new URL("../components/point-tiles-scene.tsx", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2017, jsx: ts.JsxEmit.ReactJSX,
  } });
  const require = createRequire(import.meta.url);
  const handlers = new Map();
  const canvases = new Set();
  const statuses = [];
  const container = { appendChild: canvas => canvases.add(canvas) };
  let cleanup;
  let renderers = 0;
  let disposedRenderers = 0;
  const mocks = {
    react: {
      useRef: current => ({ current: current ?? container }),
      useState: value => [value, () => {}],
      useEffect: mount => { cleanup = mount(); },
    },
    three: { ...THREE, WebGLRenderer: class {
      domElement = { remove: () => canvases.delete(this.domElement) };
      constructor() { renderers++; }
      setPixelRatio() {}
      setSize() {}
      render() {}
      dispose() { disposedRenderers++; }
    } },
    "three/addons/controls/OrbitControls.js": { OrbitControls: class {
      update() {}
      dispose() {}
    } },
    "3d-tiles-renderer": { TilesRenderer: class {
      group = new THREE.Group();
      addEventListener(name, handler) { handlers.set(name, handler); }
      setCamera() {}
      setResolutionFromRenderer() {}
      update() {}
      dispose() {}
    } },
  };
  const exports = {};
  runInNewContext(outputText, {
    exports, require: name => mocks[name] ?? require(name), window: { devicePixelRatio: 1 },
    ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: () => 1, cancelAnimationFrame: () => {},
  });
  const mount = () => exports.default({ onStatus: status => statuses.push(status) });
  mount();
  cleanup();
  mount();
  await new Promise(setImmediate);
  assert.equal(renderers, 1);
  assert.equal(canvases.size, 1);
  assert.equal(statuses.at(-1).state, "loading");

  const points = new THREE.Points();
  const mesh = new THREE.Mesh();
  const scene = new THREE.Group().add(points, mesh);
  handlers.get("load-model")({ scene: new THREE.Group() });
  handlers.get("load-model")({ scene });
  assert.equal(points.material.size, 1.6);
  assert.equal(points.material.sizeAttenuation, false);
  assert.equal(mesh.material.version, 0);

  handlers.get("load-error")({ tile: {} });
  assert.equal(statuses.at(-1).state, "loading");
  handlers.get("load-error")({ tile: null });
  assert.equal(statuses.at(-1).state, "error");
  assert.match(statuses.at(-1).message, /tileset could not be loaded/);
  cleanup();
  assert.equal(canvases.size, 0);
  assert.equal(disposedRenderers, 1);
});
