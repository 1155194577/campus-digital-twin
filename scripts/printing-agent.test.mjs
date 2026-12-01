import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { buildCampusSTL, printerBed } from "../lib/campus-stl.ts";
import { helpReply, printerLine, resolveRequest } from "../lib/printing-agent.ts";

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

test("buildCampusSTL produces a solid, bed-sized binary STL from campus features", () => {
  const model = buildCampusSTL(synthetic, { minX: -60, minZ: -60, maxX: 70, maxZ: 70 }, { targetSize: 120 });
  assert.ok(model.stats.triangles >= 36, `${model.stats.triangles} triangles`);
  assert.equal(model.stats.buildings, 2);
  assert.equal(model.stats.skipped, 0);
  assert.ok(model.stats.width <= printerBed.width && model.stats.depth <= printerBed.depth);
  assert.equal(Math.max(model.stats.width, model.stats.depth), 120);
  assert.ok(model.stats.height >= 4 + 40 * (120 / 130) - 1e-6, `${model.stats.height} mm height`);
  assert.equal(model.data.byteLength, 84 + 50 * model.stats.triangles);
  assert.equal(readTriangleCount(model.data), model.stats.triangles);
  assert.ok(model.notes.every(note => typeof note === "string"));
});

test("buildCampusSTL follows terrain heights when a grid is provided", () => {
  const columns = Math.ceil(synthetic.width / 5) + 1, rows = Math.ceil(synthetic.depth / 5) + 1;
  const heights = new Float32Array(columns * rows).fill(0);
  heights[33 * columns + 33] = 30;
  const terrain = { width: synthetic.width, depth: synthetic.depth, columns, rows, heights, cellSize: 5 };
  const flat = buildCampusSTL(synthetic, { minX: -60, minZ: -60, maxX: 70, maxZ: 70 }, { targetSize: 120 });
  const raised = buildCampusSTL(synthetic, { minX: -60, minZ: -60, maxX: 70, maxZ: 70 }, { targetSize: 120, terrain });
  assert.ok(raised.stats.height > flat.stats.height, `${raised.stats.height} vs ${flat.stats.height}`);
  assert.match(raised.notes.join(" "), /terrain model/);
});

test("tiny structures below the printable floor are skipped and reported", () => {
  const tiny = {
    ...synthetic,
    features: [
      ...synthetic.features,
      { id: "way/4", kind: "building", name: "Pillar", points: [[5, 5], [7, 5], [7, 7], [5, 7]], height: 3, heightEstimated: true, category: "yes" },
    ],
  };
  const model = buildCampusSTL(tiny, { minX: -60, minZ: -60, maxX: 70, maxZ: 70 }, { targetSize: 80 });
  assert.ok(model.stats.skipped >= 1, JSON.stringify(model.stats));
  assert.match(model.notes.join(" "), /printable-detail floor/);
});

test("an empty selection fails with an actionable message", () => {
  assert.throws(() => buildCampusSTL(synthetic, { minX: 0, minZ: 0, maxX: 1, maxZ: 1 }, { targetSize: 100 }), /No buildings large enough/);
});

test("the printing agent page splits chat and an interactive 3D viewer", () => {
  const viewer = readFileSync(new URL("components/print-viewer.tsx", root), "utf8");
  const css = readFileSync(new URL("app/globals.css", root), "utf8");
  assert.match(page, /pa-main/);
  assert.match(page, /PrintViewer model=\{viewerModel\}/);
  assert.match(page, /aria-label="3D model preview"/);
  assert.match(viewer, /OrbitControls/);
  assert.match(viewer, /STLLoader/);
  assert.match(viewer, /enableDamping = true/);
  assert.match(viewer, /ResizeObserver/);
  assert.match(viewer, /Interactive 3D preview of \$\{model\.filename\}/);
  assert.match(viewer, /geometry\.dispose\(\)/);
  assert.match(css, /\.pa-main\{flex:1[^}]*display:flex\}/);
  assert.match(css, /\.pa-viewer-canvas/);
});
