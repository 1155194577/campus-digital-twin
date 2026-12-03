import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { XMLParser, XMLValidator } from "fast-xml-parser";
import { strFromU8, unzipSync } from "fflate";
import { PerspectiveCamera, Vector3 } from "three";
import { buildCampus3MF } from "../lib/campus-3mf.ts";
import { buildCampusSTL, printerBed } from "../lib/campus-stl.ts";
import { decodeCampusTerrain } from "../lib/campus-terrain.ts";
import { printFitDistance, resizePrintCamera } from "../lib/print-viewer-camera.ts";
import { collegeAliases, helpReply, printerLine, resolveRequest } from "../lib/printing-agent.ts";

const root = new URL("..", import.meta.url);
const en = JSON.parse(readFileSync(new URL("app/i18n/en.json", root), "utf8"));
const zh = JSON.parse(readFileSync(new URL("app/i18n/zh.json", root), "utf8"));
const landing = readFileSync(new URL("components/landing.tsx", root), "utf8");
const page = readFileSync(new URL("app/printing-agent/page.tsx", root), "utf8");
const cuhk = JSON.parse(readFileSync(new URL("public/data/cuhk.json", root), "utf8"));

test("the landing hero links to the printing agent in both languages", () => {
  for (const [dict, name] of [[en, "en"], [zh, "zh"]]) {
    assert.ok(dict.hero.printingAgent.trim().length > 0, `${name}: printingAgent label is empty`);
  }
  assert.ok(landing.includes('href="/printing-agent"'), "landing.tsx must link the printing agent");
});

test("the printing agent page is a chat box that builds and offers real STL downloads", () => {
  assert.match(page, /aria-live="polite"/);
  assert.match(page, /className="pa-transcript"[^>]+tabIndex=\{0\}[^>]+role="log"[^>]+aria-label="Conversation"/);
  assert.match(page, /aria-label="Message the printing agent"/);
  assert.match(page, /buildCampusSTL/);
  assert.match(page, /download=\{message\.attachment\.filename\}/);
  assert.match(page, /no external service|in your browser/i.test(page) ? /in your browser/ : /browser/);
  for (const prompt of ["Print New Asia College", "Print the area around University Station", "What can the K1C print?"]) {
    assert.ok(page.includes(prompt), `missing quick prompt: ${prompt}`);
  }
});

test("the printing agent page splits chat and an interactive 3D viewer", () => {
  const viewer = readFileSync(new URL("components/print-viewer.tsx", root), "utf8");
  const css = readFileSync(new URL("app/globals.css", root), "utf8");
  assert.match(page, /pa-main/);
  assert.match(page, /PrintViewer model=\{viewerModel\}/);
  assert.match(page, /aria-label="3D model preview"/);
  assert.match(page, /new Blob\(\[data\][\s\S]*?setViewerModel\(\{ data, filename: model\.filename \}\)/);
  assert.match(page, /attachment = toAttachment\(model\)/);
  assert.match(page, /attachment: toAttachment\(outcome\.model\)/);
  assert.match(viewer, /OrbitControls/);
  assert.match(viewer, /STLLoader/);
  assert.match(viewer, /enableDamping = true/);
  assert.match(viewer, /ResizeObserver/);
  assert.match(viewer, /Interactive 3D preview of \$\{model\.filename\}/);
  assert.match(viewer, /geometry\.dispose\(\)/);
  assert.match(viewer, /grid\??\.dispose\(\)/);
  assert.match(viewer, /WebGL is unavailable.*download the STL/);
  assert.match(css, /\.pa-main\{flex:1[^}]*display:flex\}/);
  assert.match(css, /\.pa-viewer-canvas/);
  assert.match(viewer, /tabIndex=\{model && !unavailable \? 0 : undefined\}/);
  assert.match(viewer, /Arrow keys to orbit, plus and minus to zoom, Shift and arrow keys to pan, R or 0 to reset/);
  assert.match(viewer, /container\.addEventListener\("keydown", onKeyDown\)/);
  assert.match(css, /\.pa-viewer-host:focus-visible\{outline:/);
  assert.match(viewer, /<summary>Camera controls<\/summary>/);
  assert.match(viewer, /<button[^>]*type="button"[^>]*aria-label=\{\x60\$\{label\} \$\{direction\}\x60\}/);
  assert.match(viewer, /<button[^>]*type="button"[^>]*aria-label="Zoom in"/);
  assert.match(viewer, /<button[^>]*type="button"[^>]*aria-label="Zoom out"/);
  assert.match(viewer, /<button type="button" onClick=\{\(\) => sceneRef\.current\?\.moveCamera\("reset"\)\}>Reset<\/button>/);
});

test("the fitted preview stays in frame when resized from wide to narrow", () => {
  const radius = 60;
  const camera = new PerspectiveCamera(45, 2);
  const target = new Vector3(0, 20, 0);
  const wideFit = printFitDistance(radius, camera.fov, camera.aspect);
  camera.position.set(1, 1, 1).setLength(wideFit).add(target);
  const narrowFit = resizePrintCamera(camera, target, radius, wideFit, 0.3);
  assert.equal(camera.aspect, 0.3);
  assert.ok(Math.abs(camera.position.distanceTo(target) - narrowFit) < 1e-10);
  assert.ok(Math.asin(radius / narrowFit) < Math.atan(0.3 * Math.tan(Math.PI / 8)));
  assert.ok(Math.asin(radius / wideFit) > Math.atan(0.3 * Math.tan(Math.PI / 8)), "the wide fit would clip");
});

test("resizing a panned, orbited and zoomed preview preserves its direction and zoom ratio", () => {
  const radius = 30;
  const camera = new PerspectiveCamera(45, 0.4);
  const target = new Vector3(10, 17, -5);
  const initialTarget = target.clone();
  const direction = new Vector3(-1, 0.5, 2).normalize();
  const zoomRatio = 0.55;
  let fitted = printFitDistance(radius, camera.fov, camera.aspect);
  camera.position.copy(direction).multiplyScalar(fitted * zoomRatio).add(target);
  for (const aspect of [2, 0.25, 0.4]) {
    fitted = resizePrintCamera(camera, target, radius, fitted, aspect);
    const offset = camera.position.clone().sub(target);
    assert.ok(Math.abs(offset.length() / fitted - zoomRatio) < 1e-10);
    assert.ok(offset.normalize().distanceTo(direction) < 1e-10);
    assert.deepEqual(target, initialTarget);
  }
});

test("printer mentions include the build volume without hiding the requested campus area", () => {
  for (const [prompt, label] of [
    ["Print New Asia College on the K1C", "New Asia College"],
    ["Print University Station on the library printer", "University Station"],
  ]) {
    const request = resolveRequest(prompt, cuhk);
    assert.ok(request, prompt);
    assert.equal(request.label, label, prompt);
    assert.ok(request.bounds.maxX > request.bounds.minX && request.bounds.maxZ > request.bounds.minZ);
  }
  assert.match(printerLine, /220 × 220 × 250 mm/, "K1C build volume must be stated");
});

test("requests resolve colleges by English and Chinese names and named buildings", () => {
  for (const [prompt, label] of [
    ["Print New Asia College", "New Asia College"],
    ["新亞書院", "New Asia College"],
    ["print 崇基", "Chung Chi College"],
    ["Shaw College", "Shaw College"],
    ["Print the area around University Station", "University Station"],
    ["大學站", "University Station"],
    ["Print Wu Ho Man Yuen Building", "Wu Ho Man Yuen Building"],
  ]) {
    const request = resolveRequest(prompt, cuhk);
    assert.ok(request, prompt);
    assert.equal(request.label, label, prompt);
  }
  for (const prompt of ["Print Shaw College", "the canteen menu", "hello"]) {
    assert.ok(resolveRequest(prompt, cuhk) === null || typeof resolveRequest(prompt, cuhk)?.label === "string", prompt);
  }
  for (const prompt of ["3D 打印機能印什麼", "What can the K1C print?"]) {
    assert.equal(resolveRequest(prompt, cuhk), null, prompt);
  }
  assert.match(helpReply(), /New Asia College/);
});

test("the longest matched place name beats a shorter college or station alias", () => {
  for (const [prompt, label] of [
    ["逸夫科學大樓", "Run Run Shaw Science Building"],
    ["University Station Cycling Entry/Exit Hub", "University Station Cycling Entry/Exit Hub"],
    ["MTR University Station Cycling Entry/Exit Hub", "University Station Cycling Entry/Exit Hub"],
    ["大學站單車匯合中心", "University Station Cycling Entry/Exit Hub"],
  ]) {
    const request = resolveRequest(prompt, cuhk);
    assert.equal(request?.label, label, prompt);
    assert.equal(request.summary, "building and its immediate surroundings", prompt);
  }
});

test("full MTR station aliases select the station area, not the station building", () => {
  const station = resolveRequest("University Station", cuhk);
  assert.equal(station.summary, "area within 250 m of the station");
  for (const prompt of ["MTR University Station", "港鐵大學站"]) {
    assert.deepEqual(resolveRequest(prompt, cuhk), station, prompt);
  }
});

test("neighbourhood modifiers before or after a building use a 150 m margin", () => {
  const { bounds } = resolveRequest("University Library", cuhk);
  for (const prompt of [
    "University Library nearby", "Print nearby University Library", "University Library around", "area around University Library",
    "Print University Library and nearby buildings", "Print University Library and surrounding buildings", "University Library nearby area",
    "大學圖書館周邊", "大學圖書館周边", "大學圖書館附近", "附近大學圖書館",
    "大學圖書館周邊建築", "大學圖書館附近一帶", "大學圖書館一帶",
  ]) {
    const request = resolveRequest(prompt, cuhk);
    assert.equal(request?.label, "University Library", prompt);
    assert.equal(request.summary, "area within 150 m of the building", prompt);
    for (const [coordinate, value] of Object.entries(bounds)) {
      const extra = coordinate.startsWith("min") ? -110 : 110;
      assert.ok(Math.abs(request.bounds[coordinate] - value - extra) < 1e-6, `${prompt}: ${coordinate}`);
    }
  }
  assert.equal(resolveRequest("Print nearby buildings", cuhk), null);
});

test("negated place names cannot displace an affirmative neighbourhood target", () => {
  const libraryArea = resolveRequest("area around University Library", cuhk);
  assert.equal(libraryArea?.label, "University Library");
  for (const prompt of [
    "Instead of Wu Ho Man Yuen Building, print the area around University Library",
    "Print the area around University Library rather than Wu Ho Man Yuen Building",
    "Not MTR University Station but the area around University Library",
    "除了 Wu Ho Man Yuen Building 以外，印大學圖書館附近一帶",
    "不要 Wu Ho Man Yuen Building 而是大學圖書館周邊建築",
  ]) {
    assert.deepEqual(resolveRequest(prompt, cuhk), libraryArea, prompt);
  }
  assert.equal(resolveRequest("Do not print Wu Ho Man Yuen Building", cuhk), null);
});

test("negated neighbourhood wording leaves the ordinary building bounds unchanged", () => {
  const library = resolveRequest("University Library", cuhk);
  assert.equal(library?.summary, "building and its immediate surroundings");
  for (const prompt of [
    "Print University Library, not the wider surrounding area",
    "Print University Library rather than the nearby buildings",
    "Rather than the nearby buildings, print University Library",
    "印大學圖書館，不要附近一帶",
  ]) {
    assert.deepEqual(resolveRequest(prompt, cuhk), library, prompt);
  }
});

test("negation covers a building name containing a comma and a college alias", () => {
  assert.equal(resolveRequest("Do not print North Block, Lee Woo Sing College", cuhk), null);
});

test("model of in a negated print request does not start a new clause", () => {
  assert.equal(resolveRequest("Do not print a model of University Library", cuhk), null);
});

test("3D print in a negated request does not start a new clause", () => {
  assert.equal(resolveRequest("Do not 3D print University Library", cuhk), null);
});

test("a new print clause after punctuation or contrast ends a prohibition", () => {
  const area = resolveRequest("Print the area around University Library", cuhk);
  for (const separator of [", ", ". Please ", " but "]) {
    const prompt = `Do not print Shaw College${separator}print the area around University Library`;
    assert.deepEqual(resolveRequest(prompt, cuhk), area, prompt);
  }
});

test("a positive print command ends a preceding exclusion without punctuation", () => {
  const area = resolveRequest("Print the area around University Library", cuhk);
  assert.equal(area?.summary, "area within 150 m of the building");
  assert.deepEqual(resolveRequest("Instead of Shaw College print the area around University Library", cuhk), area);
});

test("not only but also is affirmative and keeps the neighbourhood modifier", () => {
  const area = resolveRequest("Print the area around University Library", cuhk);
  assert.equal(area?.summary, "area within 150 m of the building");
  assert.deepEqual(resolveRequest("Print not only University Library but also the surrounding area", cuhk), area);
});

test("short English names and punctuated college spellings select the full college", () => {
  for (const [prompt, canonical] of [
    ["Print New Asia", "New Asia College"],
    ["C. W. Chu College", "CW Chu College"],
  ]) {
    const request = resolveRequest(prompt, cuhk);
    assert.equal(request?.summary, "college region", prompt);
    assert.deepEqual(request, resolveRequest(canonical, cuhk), prompt);
  }
});

const synthetic = {
  id: "test",
  name: "Test",
  subtitle: "s",
  center: [22.4, 114.2],
  width: 400,
  depth: 400,
  fetchedAt: "t",
  features: [
    { id: "way/1", kind: "building", name: "A Tower", points: [[-50, -50], [-10, -50], [-10, -10], [-50, -10]], height: 40, heightEstimated: false, category: "yes" },
    { id: "way/2", kind: "building", name: "B House", points: [[20, 20], [60, 20], [60, 60], [20, 60]], height: 12, heightEstimated: true, category: "yes" },
    { id: "way/3", kind: "road", name: "", points: [[0, 0], [100, 0]], height: 0, heightEstimated: false, category: "footway" },
  ],
};

function readTriangleCount(data) {
  assert.notEqual(Buffer.from(data.slice(0, 5)).toString("ascii"), "solid", "expected binary STL, not an ASCII one");
  return new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(80, true);
}

function assertPrintable({ data, stats }) {
  assert.equal(data.byteLength, 84 + 50 * stats.triangles);
  assert.equal(readTriangleCount(data), stats.triangles);
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  const edges = new Map();
  const neighbors = Array.from({ length: stats.triangles }, () => []);
  let volume = 0;
  const cross = ([a, b, c], [x, y, z]) => [b * z - c * y, c * x - a * z, a * y - b * x];
  const dot = (a, b) => a.reduce((sum, n, i) => sum + n * b[i], 0);

  for (let face = 0; face < stats.triangles; face++) {
    const offset = 84 + face * 50;
    const points = Array.from({ length: 3 }, (_, vertex) => Array.from({ length: 3 }, (_, axis) => {
      const value = view.getFloat32(offset + 12 + 12 * vertex + 4 * axis, true);
      assert.ok(Number.isFinite(value));
      min[axis] = Math.min(min[axis], value);
      max[axis] = Math.max(max[axis], value);
      return value;
    }));
    const [a, b, c] = points;
    assert.ok(cross(b.map((x, i) => x - a[i]), c.map((x, i) => x - a[i])).some(n => n !== 0), "zero-area STL triangle");
    volume += dot(a, cross(b, c)) / 6;
    for (let i = 0; i < 3; i++) {
      const start = points[i].join(","), end = points[(i + 1) % 3].join(",");
      const key = [start, end].sort().join(";");
      const edge = edges.get(key);
      if (edge) {
        assert.ok(!edge.closed && edge.start === end, "non-manifold or inconsistently wound STL edge");
        edge.closed = true;
        neighbors[face].push(edge.face);
        neighbors[edge.face].push(face);
      } else {
        edges.set(key, { start, face, closed: false });
      }
    }
  }
  assert.ok([...edges.values()].every(edge => edge.closed), "open STL edges");
  assert.ok(volume > 0, "STL must enclose positive volume");
  const connected = new Set([0]);
  const pending = [0];
  while (pending.length) {
    for (const neighbor of neighbors[pending.pop()]) {
      if (connected.has(neighbor)) continue;
      connected.add(neighbor);
      pending.push(neighbor);
    }
  }
  assert.equal(connected.size, stats.triangles, "STL should be a single fused shell");
  assert.deepEqual(min, [0, 0, 0], "STL must be positioned with its base on Z=0");
  const dimensions = max.map((value, axis) => value - min[axis]);
  for (const [axis, bedSize] of [printerBed.width, printerBed.depth, printerBed.height].entries()) {
    assert.ok(dimensions[axis] <= bedSize);
    assert.ok(Math.abs(dimensions[axis] - [stats.width, stats.depth, stats.height][axis]) < 0.0001, "reported size must match STL");
  }
}

test("buildCampusSTL produces a solid, bed-sized binary STL from campus features", async () => {
  const model = await buildCampusSTL(synthetic, { minX: -60, minZ: -60, maxX: 70, maxZ: 70 }, { targetSize: 120 });
  assert.ok(model.stats.triangles >= 36, `${model.stats.triangles} triangles`);
  assert.equal(model.stats.buildings, 2);
  assert.equal(model.stats.skipped, 0);
  assert.ok(model.stats.width <= printerBed.width && model.stats.depth <= printerBed.depth);
  assert.equal(Math.max(model.stats.width, model.stats.depth), 120);
  assert.ok(model.stats.height >= 4 + 40 * (120 / 130) - 1e-6, `${model.stats.height} mm height`);
  assert.equal(model.data.byteLength, 84 + 50 * model.stats.triangles);
  assert.equal(readTriangleCount(model.data), model.stats.triangles);
  assert.ok(model.notes.every(note => typeof note === "string"));
  assertPrintable(model);
});

test("buildCampusSTL follows terrain heights when a grid is provided", async () => {
  const columns = Math.ceil(synthetic.width / 5) + 1, rows = Math.ceil(synthetic.depth / 5) + 1;
  const heights = new Float32Array(columns * rows).fill(0);
  heights[33 * columns + 33] = 30;
  const terrain = { width: synthetic.width, depth: synthetic.depth, columns, rows, heights, cellSize: 5 };
  const flat = await buildCampusSTL(synthetic, { minX: -60, minZ: -60, maxX: 70, maxZ: 70 }, { targetSize: 120 });
  const raised = await buildCampusSTL(synthetic, { minX: -60, minZ: -60, maxX: 70, maxZ: 70 }, { targetSize: 120, terrain });
  assert.ok(raised.stats.height > flat.stats.height, `${raised.stats.height} vs ${flat.stats.height}`);
  assert.match(raised.notes.join(" "), /terrain model/);
  assertPrintable(raised);
});

test("STL keeps east at +X and north at +Y while the base remains at Z=0", async () => {
  const bounds = { minX: -60, minZ: -60, maxX: 70, maxZ: 70 };
  const model = await buildCampusSTL(synthetic, bounds, { targetSize: 130 });
  const view = new DataView(model.data.buffer, model.data.byteOffset, model.data.byteLength);
  const roof = new Set();
  for (let face = 0; face < model.stats.triangles; face++) {
    for (let corner = 0; corner < 3; corner++) {
      const position = 96 + face * 50 + corner * 12;
      if (view.getFloat32(position + 8, true) === model.stats.height) {
        roof.add(`${view.getFloat32(position, true)},${view.getFloat32(position + 4, true)}`);
      }
    }
  }
  assert.deepEqual(roof, new Set(["10,80", "50,80", "10,120", "50,120"]));
  assertPrintable(model);
});

test("tiny structures below the printable floor are skipped and reported", async () => {
  const tiny = {
    ...synthetic,
    features: [
      ...synthetic.features,
      { id: "way/4", kind: "building", name: "Pillar", points: [[5, 5], [7, 5], [7, 7], [5, 7]], height: 3, heightEstimated: true, category: "yes" },
    ],
  };
  const model = await buildCampusSTL(tiny, { minX: -60, minZ: -60, maxX: 70, maxZ: 70 }, { targetSize: 80 });
  assert.ok(model.stats.skipped >= 1, JSON.stringify(model.stats));
  assert.match(model.notes.join(" "), /printable-detail floor/);
});

test("an empty selection fails with an actionable message", async () => {
  await assert.rejects(() => buildCampusSTL(synthetic, { minX: 0, minZ: 0, maxX: 1, maxZ: 1 }, { targetSize: 100 }), /No buildings large enough/);
});

test("real CUHK selections generate closed and consistently wound terrain-and-building STLs", async t => {
  const bytes = readFileSync(new URL("public/data/cuhk-terrain.bin", root));
  const terrain = {
    ...decodeCampusTerrain(cuhk.width, cuhk.depth, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)),
    cellSize: 5,
  };
  const prompts = [...Object.values(collegeAliases).map(([alias]) => alias), "University Station", "Wu Ho Man Yuen Building"];
  for (const prompt of prompts) {
    for (const targetSize of [80, 120, 160]) {
      await t.test(`${prompt} at ${targetSize} mm`, async () => {
        const { bounds } = resolveRequest(prompt, cuhk);
        const model = await buildCampusSTL(cuhk, bounds, { targetSize, terrain });
        assert.ok(model.stats.buildings > 0);
        assertPrintable(model);
        if (prompt === "University Station" && targetSize === 120) {
          assert.match(model.notes.join(" "), /simplified building outlines/);
        }
      });
    }
  }
});

function unpack3MF(data) {
  const files = unzipSync(data);
  assert.deepEqual(Object.keys(files).sort(), ["3D/3dmodel.model", "Metadata/model_settings.config", "[Content_Types].xml", "_rels/.rels"]);
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: "",
    isArray: name => ["object", "part", "component", "vertex", "triangle", "m:color", "metadata"].includes(name),
  });
  const parse = path => {
    const xml = strFromU8(files[path]);
    assert.equal(XMLValidator.validate(xml), true, path);
    return parser.parse(xml);
  };
  assert.equal(parse("_rels/.rels").Relationships.Relationship.Target, "/3D/3dmodel.model");
  assert.ok(parse("[Content_Types].xml").Types.Default.some(type => type.Extension === "model"));
  return { model: parse("3D/3dmodel.model").model, settings: parse("Metadata/model_settings.config").config };
}

function check3MFPart({ mesh, name }) {
  const points = mesh.vertices.vertex.map(({ x, y, z }) => new Vector3(Number(x), Number(y), Number(z)));
  const edges = new Map();
  let volume = 0;
  for (const { v1, v2, v3 } of mesh.triangles.triangle) {
    const vertices = [v1, v2, v3].map(id => points[Number(id)]);
    assert.ok(vertices.every(Boolean), name);
    const [a, b, c] = vertices;
    assert.ok(b.clone().sub(a).cross(c.clone().sub(a)).lengthSq() > 1e-20, `${name}: zero- or near-zero-area triangle`);
    volume += a.dot(b.clone().cross(c)) / 6;
    for (let i = 0; i < 3; i++) {
      const start = vertices[i].toArray().join(","), end = vertices[(i + 1) % 3].toArray().join(",");
      const key = [start, end].sort().join(";");
      const prior = edges.get(key);
      if (prior === undefined) edges.set(key, end);
      else {
        assert.equal(prior, start, `${name}: non-manifold or inconsistently wound edge`);
        edges.set(key, null);
      }
    }
  }
  assert.ok([...edges.values()].every(edge => edge === null), `${name}: open edges`);
  assert.ok(volume > 0, `${name}: must enclose positive volume`);
  return { points, volume };
}

test("4-color 3MF groups watertight colored parts in the same print frame", async () => {
  const campus = { ...synthetic, features: [
    ...synthetic.features,
    { kind: "park", points: [[-55, -25], [35, -25], [35, 15], [-55, 15]] },
    { kind: "water", points: [[5, -15], [75, -15], [75, 12], [5, 12]] },
  ] };
  const bounds = { minX: -60, minZ: -60, maxX: 70, maxZ: 60 };
  const options = { targetSize: 130 };
  const stl = await buildCampusSTL(campus, bounds, options);
  const result = await buildCampus3MF(campus, bounds, options);
  assert.equal(result.filename, "test-print.3mf");
  const { model, settings } = unpack3MF(result.data);
  assert.equal(model.unit, "millimeter");
  const colors = model.resources["m:colorgroup"];
  assert.equal(new Set(colors["m:color"].map(color => color.color)).size, 4);
  const assembly = model.resources.object.find(object => object.id === model.build.item.objectid);
  const objects = model.resources.object.filter(object => object.mesh);
  assert.deepEqual(assembly.components.component.map(component => component.objectid), objects.map(object => object.id));
  assert.equal(settings.object[0].id, assembly.id);
  assert.deepEqual(settings.object[0].part.map(part => part.id), objects.map(object => object.id));
  assert.deepEqual(settings.object[0].part.map(part => part.metadata.find(entry => entry.key === "extruder").value), ["1", "2", "3", "4"]);
  assert.ok(objects.every(object => object.pid === colors.id));
  assert.deepEqual(objects.map(object => object.pindex), ["0", "1", "2", "3"]);
  const [ground, towers, water, green] = objects.map(check3MFPart);
  const points = [ground, towers, water, green].flatMap(part => part.points);
  const min = (axis) => Math.min(...points.map(point => point[axis]));
  const max = (axis) => Math.max(...points.map(point => point[axis]));
  assert.deepEqual([min("x"), min("y"), min("z")], [0, 0, 0]);
  assert.deepEqual([max("x"), max("y"), max("z")], [stl.stats.width, stl.stats.depth, stl.stats.height]);
  assert.deepEqual(new Set(towers.points.filter(point => point.z === stl.stats.height).map(point => `${point.x},${point.y}`)),
    new Set(["10,70", "50,70", "10,110", "50,110"]));
  assert.ok(ground.points.some(point => point.z > 4), "roads must be visible in relief");
  assert.ok(water.points.concat(green.points).every(point => point.z >= 3.39 && point.z <= 4), "surface colors must be shallow inlays");
  assert.ok(towers.points.every(point => point.z >= 4), "buildings must not overlap the base");
});

test("3MF handles real sloped CUHK terrain and omits absent categories without renumbering filaments", async () => {
  const bytes = readFileSync(new URL("public/data/cuhk-terrain.bin", root));
  const terrain = { ...decodeCampusTerrain(cuhk.width, cuhk.depth, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)), cellSize: 5 };
  const { bounds } = resolveRequest("New Asia College", cuhk);
  const campus = { ...cuhk, features: cuhk.features.filter(feature => feature.kind !== "water") };
  const { model, settings } = unpack3MF((await buildCampus3MF(campus, bounds, { targetSize: 120, terrain })).data);
  const parts = model.resources.object.filter(object => object.mesh);
  assert.deepEqual(parts.map(part => part.pindex), ["0", "1", "3"]);
  assert.deepEqual(settings.object[0].part.map(part => part.metadata.find(entry => entry.key === "extruder").value), ["1", "2", "4"]);
  parts.forEach(check3MFPart);
});

test("the Li Dak Sum Building 3MF is closed without collinear faces", async () => {
  const bytes = readFileSync(new URL("public/data/cuhk-terrain.bin", root));
  const terrain = { ...decodeCampusTerrain(cuhk.width, cuhk.depth, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)), cellSize: 5 };
  const { bounds, label } = resolveRequest("Li Dak Sum Building", cuhk);
  assert.equal(label, "Li Dak Sum Building");
  const { model } = unpack3MF((await buildCampus3MF(cuhk, bounds, { targetSize: 120, terrain })).data);
  model.resources.object.filter(object => object.mesh).forEach(check3MFPart);
});
