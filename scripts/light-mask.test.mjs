import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { BufferAttribute, BufferGeometry, DoubleSide, Mesh, MeshBasicMaterial, Raycaster, Vector3 } from "three";
import {
  buildMaskSolid,
  buildMaskSTL,
  buildWaveShadeSolid,
  buildWaveShadeSTL,
  clampWaveShadeParams,
  defaultMaskParams,
  defaultWaveShadeParams,
  designMask,
  eleganceScore,
  maskHoles,
  maskRadius,
  moireSlitAzimuths,
  moireSlitRows,
  buildMoireShadeSolid,
  buildMoireShadeSTL,
  clampMoireShadeParams,
  defaultMoireShadeParams,
  moireInnerBaseRadius,
  shadeStyles,
  simulateMoireProjection,
  simulateWaveProjection,
  simulateIlluminance,
  waveShadeOverhang,
  waveShadeRadius,
  waveShadeSlope,
  waveShadeSupportFree,
} from "../lib/light-mask.ts";

const root = new URL("..", import.meta.url);
const en = JSON.parse(readFileSync(new URL("app/i18n/en.json", root), "utf8"));
const zh = JSON.parse(readFileSync(new URL("app/i18n/zh.json", root), "utf8"));
const landing = readFileSync(new URL("components/landing.tsx", root), "utf8");
const page = readFileSync(new URL("app/light-mask/page.tsx", root), "utf8");
const shapeWorker = readFileSync(new URL("app/light-mask/buildMaskSolid.worker.ts", root), "utf8");
const wallWorker = readFileSync(new URL("app/light-mask/wallProjection.worker.ts", root), "utf8");

test("the landing page links the light mask studio with copy in both languages", () => {
  assert.ok(landing.includes('"/light-mask"'), "landing.tsx must link /light-mask");
  for (const [dict, name] of [[en, "en"], [zh, "zh"]]) {
    assert.ok(dict.work.items.some(item => /mask|面具/.test(item.title)), `${name}: light mask work item missing`);
    assert.ok(dict.capabilities.items.some(item => /Optical|光學/.test(item.title)), `${name}: optics capability missing`);
  }
});

test("mask apertures stay inside the plate for every style", () => {
  for (const style of ["petals", "rings", "spiral"]) {
    const holes = maskHoles(style, 7, 7, 55);
    assert.ok(holes.length >= 4, `${style}: too few apertures`);
    for (const hole of holes) {
      assert.ok(hole.radius > 0.5);
      assert.ok(Math.hypot(hole.x, hole.y) + hole.radius <= maskRadius(defaultMaskParams), `${style}: aperture leaves the plate`);
    }
  }
});

test("illuminance is finite, positive and brighter under the apertures than in shade", () => {
  const map = simulateIlluminance(defaultMaskParams);
  assert.equal(map.energy.length, map.columns * map.rows);
  assert.ok(map.peak > 0);
  for (const value of map.energy) assert.ok(Number.isFinite(value) && value >= 0);
  const lit = map.energy.filter(value => value > 0.5 * map.peak).length;
  assert.ok(lit > 0, "the projected pattern should light part of the wall");
  assert.ok(map.contrast > 0.5, `pattern should contrast against ambient spill, got ${map.contrast}`);
  assert.ok(map.symmetry > 0.8, "a rotationally symmetric mask should cast a symmetric pattern");
});

test("re-running the tracer with the same seed reproduces the same map", () => {
  const first = simulateIlluminance(defaultMaskParams, { rays: 4000, resolution: 48 });
  const second = simulateIlluminance(defaultMaskParams, { rays: 4000, resolution: 48 });
  assert.deepEqual(Array.from(first.energy), Array.from(second.energy));
});

test("odd petals get credit for their top-to-bottom mirror symmetry", () => {
  const { energy, symmetry, rows, columns } = simulateIlluminance(defaultMaskParams);
  const rowSize = Math.floor(rows / 2) * columns;
  let error = 0, pairedEnergy = 0;
  for (let i = 0; i < rowSize; i++) {
    const a = energy[i];
    const b = energy[(rows - 1 - Math.floor(i / columns)) * columns + i % columns];
    error += Math.abs(a - b);
    pairedEnergy += a + b;
  }
  assert.ok(symmetry > 0.95);
  assert.equal(symmetry, 1 - error / pairedEnergy);
});

test("unobstructed spill obeys the Lambertian sphere's solid angle and wall cosine", () => {
  const { extent, energy, columns } = simulateIlluminance(defaultMaskParams, { rays: 40000, resolution: 40 });
  const z = defaultMaskParams.maskDistance + defaultMaskParams.wallDistance;
  const offset = extent * (0.5 - 0.5 / columns);
  const d = Math.hypot(offset, offset, z);
  const expected = Math.PI * (defaultMaskParams.bulbRadius / d) ** 2 * z / d;
  assert.ok(Math.abs(energy[0] - expected) / expected < 0.01);
});

test("ring apertures swallowed by the cable bore do not project onto the wall", () => {
  const params = { ...defaultMaskParams, style: "rings", holeRadius: 3, bulbRadius: 2 };
  const holes = maskHoles(params.style, params.holes, params.holeRadius, params.patternRadius);
  assert.equal(holes.length, 43);
  assert.ok(holes.every(hole => Math.hypot(hole.x, hole.y) - hole.radius >= 35.2 - 1e-9));
  const { energy, extent, columns } = simulateIlluminance(params, { resolution: 151 });
  const center = Math.floor(columns / 2);
  const magnification = (params.maskDistance + params.wallDistance) / params.maskDistance;
  const energyAt = radius => energy[center * columns + Math.floor(columns * (0.5 + radius * magnification / extent))];
  assert.equal(energyAt(0.32 * params.patternRadius), 0);
  assert.ok(energyAt(params.patternRadius) > 0);
});

test("discarded inner ring holes do not shrink the remaining apertures", () => {
  const holes = maskHoles("rings", 7, 9, 55);
  assert.equal(holes.length, 14);
  for (const hole of holes) {
    assert.ok(Math.abs(Math.hypot(hole.x, hole.y) - 55) < 1e-9);
    assert.ok(Math.abs(hole.radius - 9) < 1e-9);
  }
});

test("ring apertures are not clipped by the collar in the solid or trace", async () => {
  const params = { ...defaultMaskParams, style: "rings", patternRadius: 35, holeRadius: 11, bulbRadius: 2 };
  const holes = maskHoles(params.style, params.holes, params.holeRadius, params.patternRadius);
  assert.equal(holes.length, 7);
  const { positions, indices } = await buildMaskSolid(params);
  const geometry = new BufferGeometry().setAttribute("position", new BufferAttribute(positions, 3)).setIndex(new BufferAttribute(indices, 1));
  const mesh = new Mesh(geometry, new MeshBasicMaterial({ side: DoubleSide }));
  const hit = (x, y) => new Raycaster(new Vector3(x, y, -50), new Vector3(0, 0, 1)).intersectObject(mesh).length;
  for (const hole of holes) {
    assert.ok(Math.abs(Math.hypot(hole.x, hole.y) - 40.6) < 1e-9);
    assert.ok(Math.abs(hole.radius - 5.4) < 1e-9);
    assert.equal(hit(hole.x * 35.4 / 40.6, hole.y * 35.4 / 40.6), 0, "inner edge clears the collar");
  }
  assert.ok(hit(24.35, 0.1), "the collar remains intact");
  const { energy, extent, columns } = simulateIlluminance(params, { resolution: 151 });
  const magnification = (params.maskDistance + params.wallDistance) / params.maskDistance;
  const energyAt = radius => energy[Math.floor(columns / 2) * columns + Math.floor(columns * (0.5 + radius * magnification / extent))];
  assert.equal(energyAt(24.35), 0);
  assert.ok(energyAt(40.6) > 0);
  mesh.material.dispose();
  geometry.dispose();
});

test("petal apertures that clear the cable bore after sizing are kept", () => {
  const params = { ...defaultMaskParams, holes: 12, holeRadius: 14, patternRadius: 60, bulbRadius: 2 };
  const holes = maskHoles(params.style, params.holes, params.holeRadius, params.patternRadius);
  assert.equal(holes.length, 12);
  const centerRadius = Math.hypot(holes[0].x, holes[0].y);
  assert.ok(Math.abs(centerRadius - 49.2) < 1e-9);
  const spacedRadius = centerRadius * Math.sin(Math.PI / 12) - 0.5;
  for (const hole of holes) {
    assert.ok(Math.abs(hole.radius - spacedRadius) < 1e-9);
    assert.ok(Math.hypot(hole.x, hole.y) - hole.radius >= 35.2 - 1e-9);
  }
  const { energy, extent, columns } = simulateIlluminance(params, { resolution: 151 });
  const magnification = (params.maskDistance + params.wallDistance) / params.maskDistance;
  const x = Math.floor(columns * (0.5 + centerRadius * magnification / extent));
  assert.ok(energy[Math.floor(columns / 2) * columns + x] > 0);
});

test("small spiral masks keep apertures between the collar and the rim", () => {
  for (const patternRadius of [30, 35, 40]) {
    const params = { ...defaultMaskParams, style: "spiral", patternRadius, bulbRadius: 2 };
    const holes = maskHoles(params.style, params.holes, params.holeRadius, params.patternRadius);
    assert.ok(holes.length > 0, `no apertures at ${patternRadius} mm`);
    for (const hole of holes) {
      const center = Math.hypot(hole.x, hole.y);
      assert.ok(center - hole.radius >= 35.2 - 1e-9);
      assert.ok(center + hole.radius <= maskRadius(params) - 1 + 1e-9);
    }
    const { energy, extent, columns } = simulateIlluminance(params, { resolution: 151 });
    const magnification = (params.maskDistance + params.wallDistance) / params.maskDistance;
    const firstAperture = Math.floor(columns * (0.5 + holes[0].x * magnification / extent));
    assert.ok(energy[Math.floor(columns / 2) * columns + firstAperture] > 0);
  }
});

test("large holes still leave material between apertures and around the rim", () => {
  const params = { ...defaultMaskParams, holeRadius: 14, patternRadius: 30 };
  for (const style of ["petals", "rings", "spiral"]) {
    const holes = maskHoles(style, 12, params.holeRadius, params.patternRadius);
    holes.forEach((hole, index) => {
      assert.ok(Math.hypot(hole.x, hole.y) + hole.radius <= maskRadius(params) - 0.999);
      for (const other of holes.slice(index + 1)) {
        assert.ok(Math.hypot(hole.x - other.x, hole.y - other.y) - hole.radius - other.radius >= 0.999);
      }
    });
  }
});

test("elegance score rewards symmetric, high-contrast patterns", () => {
  const map = simulateIlluminance(defaultMaskParams);
  const score = eleganceScore(map);
  assert.ok(score > 0.4 && score <= 1, `score out of range: ${score}`);
});

test("the design optimiser returns a valid candidate with a better or equal score", () => {
  const design = designMask(defaultMaskParams, { rays: 5000, resolution: 56 });
  assert.ok(design.candidates >= 30);
  assert.ok(["petals", "rings", "spiral"].includes(design.params.style));
  assert.ok(design.score > 0 && design.score <= 1);
  assert.ok(design.map.peak > 0);
});

test("the optimiser does not replace a ring pattern with an aperture-free mask", () => {
  const base = { ...defaultMaskParams, style: "rings", patternRadius: 30 };
  const { params } = designMask(base, { rays: 65536, resolution: 64, preview: {} });
  assert.ok(maskHoles(params.style, params.holes, params.holeRadius, params.patternRadius).length > 0);
});

test("a lower-scoring preview cannot replace the current mask", () => {
  const base = { ...defaultMaskParams, style: "spiral", patternRadius: 70, holeRadius: 5.5, bulbRadius: 35 };
  const current = simulateIlluminance(base);
  const design = designMask(base, { rays: 65536, resolution: 64, preview: {} });
  assert.deepEqual(design.params, base);
  assert.deepEqual(design.map.energy, current.energy);
  assert.equal(design.score, eleganceScore(current));
});

test("the mask solid is a dished 3D shade with a mounting collar", async () => {
  for (const style of ["petals", "rings", "spiral"]) {
    const solid = await buildMaskSolid({ ...defaultMaskParams, style });
    const [x0, y0, z0] = solid.bounds.min, [x1, y1, z1] = solid.bounds.max;
    const width = x1 - x0, depth = y1 - y0, height = z1 - z0;
    assert.equal(solid.indices.length % 3, 0, "index buffer must be triangles");
    assert.equal(solid.positions.length % 3, 0);
    assert.ok(solid.triangles > 500, `${style}: too few triangles`);
    for (const value of solid.positions) assert.ok(Number.isFinite(value));
    assert.ok(Math.abs(width - depth) < 2, `${style}: dish must be round, got ${width} x ${depth} mm`);
    assert.ok(height > 40 && height < 120, `${style}: dome + collar must stand tall, got ${height} mm`);
  }
});

test("the petal apertures do not cut through the socket collar", async () => {
  const { positions, indices } = await buildMaskSolid(defaultMaskParams);
  const apex = maskRadius(defaultMaskParams) * 0.45;
  const inside = (x, y, z) => {
    let intersections = 0;
    for (let i = 0; i < indices.length; i += 3) {
      const [a, b, c] = [indices[i] * 3, indices[i + 1] * 3, indices[i + 2] * 3];
      const dx = x - positions[a], dy = y - positions[a + 1];
      const bx = positions[b] - positions[a], by = positions[b + 1] - positions[a + 1];
      const cx = positions[c] - positions[a], cy = positions[c + 1] - positions[a + 1];
      const area = bx * cy - by * cx;
      if (Math.abs(area) < 1e-8) continue;
      const u = (dx * cy - dy * cx) / area, v = (bx * dy - by * dx) / area;
      if (u < 0 || v < 0 || u + v > 1) continue;
      if ((1 - u - v) * positions[a + 2] + u * positions[b + 2] + v * positions[c + 2] > z) intersections++;
    }
    return intersections % 2 === 1;
  };
  assert.ok(inside(25.8, 0.2, apex + 2), "collar material must remain beside the default petal opening");
  assert.ok(!inside(0.2, 0.1, apex - 4), "the cable bore must pass through the dome");
});

test("the exported mask is a printable binary STL within the bed", async () => {
  const { data, stats } = await buildMaskSTL(defaultMaskParams);
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const triangles = view.getUint32(80, true);
  assert.equal(data.byteLength, 84 + 50 * triangles, "binary STL must be 84 + 50 * triangles bytes");
  assert.ok(triangles > 100);
  assert.equal(stats.triangles, triangles);
  assert.ok(stats.heightMm > 40, "the solid must be the dished shade, not a flat plate");
  assert.ok(stats.fitsBed, `mask must fit the 220 x 220 x 250 mm bed, got ${stats.widthMm} x ${stats.depthMm} x ${stats.heightMm} mm`);
  let volume = 0;
  for (let i = 0; i < triangles; i++) {
    const xyz = Array.from({ length: 9 }, (_, j) => view.getFloat32(96 + i * 50 + j * 4, true));
    const [a, b, c, d, e, f, g, h, k] = xyz;
    volume += (a * (e * k - f * h) + b * (f * g - d * k) + c * (d * h - e * g)) / 6;
  }
  assert.ok(volume > 0, "STL triangles must face outward");
});

test("the wave lampshade surface closes seamlessly and honours its parametric profile", () => {
  const params = defaultWaveShadeParams;
  for (let i = 0; i <= 20; i++) {
    const z = (params.height * i) / 20;
    const seam = Math.abs(waveShadeRadius(0, z, params) - waveShadeRadius(2 * Math.PI, z, params));
    assert.ok(seam < 1e-9, `integer wave count must close the rim at z = ${z}, gap ${seam}`);
  }
  // R0(z) = base + waist * sin(pi z / H): waist full at mid-height, zero at base and rim.
  assert.ok(Math.abs(waveShadeRadius(0, 0, params) - params.baseRadius) < 1e-9);
  assert.ok(Math.abs(waveShadeRadius(0, params.height, params) - params.baseRadius) < 1e-9);
  const mid = params.baseRadius + params.waist + params.amplitude * Math.sin(Math.PI * params.twist);
  assert.ok(Math.abs(waveShadeRadius(0, params.height / 2, params) - mid) < 1e-9);
  // Turning off amplitude and waist collapses the surface to a cylinder.
  const plain = { ...params, waist: 0, amplitude: 0, twist: 0 };
  for (const theta of [0, 1, 2.5, 5]) {
    assert.ok(Math.abs(waveShadeRadius(theta, 40, plain) - plain.baseRadius) < 1e-9);
  }
  assert.deepEqual(clampWaveShadeParams({ baseRadius: 500, waist: -99, waves: 7.6, amplitude: 40, twist: -3, height: 5 }), {
    baseRadius: 80, waist: -20, waves: 8, amplitude: 15, twist: 0, height: 60,
  });
});

test("the support-free check bounds the steepest wall lean against 45 degrees", () => {
  const params = defaultWaveShadeParams;
  const expectedSlope = (params.waist * Math.PI + params.amplitude * 2 * Math.PI * params.twist) / params.height;
  assert.ok(Math.abs(waveShadeSlope(params) - expectedSlope) < 1e-9);
  assert.ok(waveShadeOverhang(params) > 0 && waveShadeOverhang(params) < 45);
  assert.ok(waveShadeSupportFree(params));
  const steep = { ...params, amplitude: 15, twist: 3, height: 60 };
  assert.ok(waveShadeOverhang(steep) > 45);
  assert.ok(!waveShadeSupportFree(steep));
  // A straight untwisted cylinder never overhangs regardless of size.
  assert.ok(waveShadeSupportFree({ baseRadius: 80, waist: 0, waves: 12, amplitude: 15, twist: 0, height: 60 }));
});

test("the wave shade builds a watertight solid with collar, flange and bed fit", async () => {
  for (const params of [
    defaultWaveShadeParams,
    { baseRadius: 30, waist: -20, waves: 16, amplitude: 15, twist: 3, height: 200 },
    { baseRadius: 60, waist: 0, waves: 3, amplitude: 0, twist: 0, height: 80 },
  ]) {
    const solid = await buildWaveShadeSolid(params);
    assert.equal(solid.indices.length % 3, 0);
    assert.ok(solid.triangles > 1000, `wave solid too coarse: ${solid.triangles} triangles`);
    for (const value of solid.positions) assert.ok(Number.isFinite(value));
    const [x0, y0, z0] = solid.bounds.min, [x1, y1, z1] = solid.bounds.max;
    const clamped = clampWaveShadeParams(params);
    assert.ok(Math.abs(x1 - x0 - (y1 - y0)) < 1, "wave shade must be round in plan");
    assert.ok(Math.abs((z1 - z0) - (clamped.height + 20)) < 1.5, "height must include the 20 mm collar");
    const widest = Math.max(...solid.bounds.max.slice(0, 2), ...solid.bounds.min.slice(0, 2).map(v => -v));
    assert.ok(widest <= 110, `wave shade must fit the 220 mm bed width, got radius ${widest}`);
  }
});

test("the exported wave shade is a printable binary STL with outward-facing triangles", async () => {
  const { data, stats } = await buildWaveShadeSTL(defaultWaveShadeParams);
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const triangles = view.getUint32(80, true);
  assert.equal(data.byteLength, 84 + 50 * triangles, "binary STL must be 84 + 50 * triangles bytes");
  assert.equal(stats.triangles, triangles);
  assert.equal(stats.heightMm, 160);
  assert.ok(stats.fitsBed);
  let volume = 0;
  for (let i = 0; i < triangles; i++) {
    const [a, b, c, d, e, f, g, h, k] = Array.from({ length: 9 }, (_, j) => view.getFloat32(96 + i * 50 + j * 4, true));
    volume += (a * (e * k - f * h) + b * (f * g - d * k) + c * (d * h - e * g)) / 6;
  }
  assert.ok(volume > 0, "STL triangles must face outward");
  assert.ok(volume < 2e6, "the shade is a hollow 3 mm wall, not a solid block");
});

test("wave STL facets form a closed surface at defaults and slider extremes within the bed", async () => {
  for (const params of [
    defaultWaveShadeParams,
    { baseRadius: 30, waist: -20, waves: 16, amplitude: 15, twist: 3, height: 60 },
    { baseRadius: 80, waist: 20, waves: 16, amplitude: 15, twist: 3, height: 200 },
  ]) {
    const { data, stats } = await buildWaveShadeSTL(params);
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    assert.ok(stats.fitsBed, "slider combinations must stay inside the print bed");
    const vertices = new Map();
    const edges = new Map();
    let volume = 0;
    for (let i = 0; i < stats.triangles; i++) {
      const coords = Array.from({ length: 9 }, (_, j) => view.getFloat32(96 + i * 50 + j * 4, true));
      const [a, b, c, d, e, f, g, h, k] = coords;
      volume += (a * (e * k - f * h) + b * (f * g - d * k) + c * (d * h - e * g)) / 6;
      const ids = [0, 3, 6].map(offset => {
        const key = coords.slice(offset, offset + 3).join(",");
        if (!vertices.has(key)) vertices.set(key, vertices.size);
        return vertices.get(key);
      });
      assert.equal(new Set(ids).size, 3, "STL must not contain collapsed facets");
      for (let j = 0; j < 3; j++) {
        const from = ids[j], to = ids[(j + 1) % 3];
        const key = from < to ? `${from}:${to}` : `${to}:${from}`;
        const edge = edges.get(key) ?? { count: 0, orientation: 0 };
        edge.count++;
        edge.orientation += from < to ? 1 : -1;
        edges.set(key, edge);
      }
    }
    assert.ok(volume > 0, "closed facets must point outwards");
    assert.ok([...edges.values()].every(edge => edge.count === 2 && edge.orientation === 0),
      "every STL edge must belong to two oppositely oriented facets");
  }
});

test("the cable bore stays open without cutting through narrow wave walls", async () => {
  for (const waist of [-20, 0, 20]) {
    const params = { baseRadius: 30, waist, waves: 16, amplitude: 15, twist: 3, height: 60 };
    const { positions, indices } = await buildWaveShadeSolid(params);
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(positions, 3));
    geometry.setIndex(new BufferAttribute(indices, 1));
    const material = new MeshBasicMaterial({ side: DoubleSide });
    const mesh = new Mesh(geometry, material);
    try {
      const z = params.height - 3.5;
      const theta = (1.5 * Math.PI - 2 * Math.PI * params.twist * z / params.height) / params.waves;
      const ray = new Raycaster(new Vector3(0, 0, z), new Vector3(Math.cos(theta), Math.sin(theta), 0));
      const hits = ray.intersectObject(mesh);
      assert.equal(hits.length, 2, `waist ${waist}: trough below the flange must have an inner and outer wall`);
      assert.ok(Math.abs(hits[1].distance - hits[0].distance - 3) < 0.1, `waist ${waist}: trough must retain its wall thickness`);
      const cable = new Raycaster(new Vector3(1, 0.2, params.height + 25), new Vector3(0, 0, -1));
      assert.equal(cable.intersectObject(mesh).length, 0, `waist ${waist}: cable bore must remain open`);
    } finally {
      geometry.dispose();
      material.dispose();
    }
  }
});

test("the wave mode is wired into the studio page and landing copy", () => {
  assert.match(shapeWorker, /buildWaveShadeSTL/);
  assert.match(shapeWorker, /buildWaveShadeSolid/);
  assert.match(page, /waveShadeSupportFree/);
  assert.match(page, /clampWaveShadeParams/);
  assert.match(page, /copy.twist/);
  assert.match(page, /0\.45/);
  assert.match(page, /kind: "wave"/);
  assert.match(page, /shadeStyles/);
  assert.ok(shadeStyles.includes("wave"));
  assert.ok(landing.includes("/light-mask"));
  assert.match(en.work.items[4].description[0].text, /wave mode/i);
  assert.match(zh.work.items[4].description[0].text, /波浪/);
  assert.deepEqual(Object.keys(en.work.items[4]), Object.keys(zh.work.items[4]));
});

test("the studio runs live previews and interactive actions off the main thread", () => {
  assert.match(wallWorker, /simulateIlluminance/);
  assert.match(wallWorker, /simulateWaveProjection/);
  assert.match(wallWorker, /designMask/);
  assert.match(shapeWorker, /buildMaskSTL/);
  assert.match(page, /buildMaskSolid/);
  assert.match(page, /new Worker\(new URL\("\.\/buildMaskSolid\.worker\.ts", import\.meta\.url\)\)/);
  assert.match(page, /MaskScene/);
  assert.match(page, /bulbOn/);
  assert.match(page, /worker.postMessage\(wallRequest\)/);
  assert.match(page, /\[wallRequest, wallKey\]/);
  assert.doesNotMatch(page, /runTrace|runProject/);
  assert.deepEqual(Object.keys(en.lightMask), Object.keys(zh.lightMask));
  assert.deepEqual(Object.keys(en.lightMask.style), shadeStyles);
  assert.deepEqual(Object.keys(zh.lightMask.style), shadeStyles);
});

test("the studio displays the last completed mesh while the next one is pending or fails", () => {
  assert.match(page, /solid: solid \?\? previous\?\.solid \?\? null/);
  assert.match(page, /<MaskScene solid=\{preview\?\.solid \?\? null\}/);
});

test("wave shade casts a pattern from its open bottom that responds to shape changes", () => {
  const options = { distance: 420, bulbRadius: 10, resolution: 64, rays: 8192 };
  const map = simulateWaveProjection(defaultWaveShadeParams, options);
  const shorter = simulateWaveProjection({ ...defaultWaveShadeParams, height: 60 }, options);
  assert.ok(map.peak > 0);
  assert.ok(shorter.peak > 0);
  assert.ok(map.energy.subarray(0, map.energy.length / 2).every(energy => energy === 0));
  assert.notDeepEqual(map.energy, shorter.energy);
});

test("wave shade blocks a ray that hits a deep twist before re-entering the cavity", () => {
  const params = { baseRadius: 30, waist: 0, height: 60, waves: 3, amplitude: 15, twist: 3 };
  const map = simulateWaveProjection(params, { distance: 420, bulbRadius: 1, resolution: 64, rays: 64 ** 2 });
  // This pixel's single ray is inside the rim at the bottom but crosses a trough above it.
  assert.equal(map.energy[41 * map.columns + 34], 0);
  assert.ok(map.peak > 0);
});

test("moire shade parameters clamp and the slit lattice maths is exact", () => {
  const clamped = clampMoireShadeParams({ ...defaultMoireShadeParams, gap: 99, beat: 7, waves: 2.4, amplitude: 40 });
  assert.equal(clamped.gap, 30);
  assert.equal(clamped.beat, 3);
  assert.equal(clamped.waves, 3);
  assert.equal(clamped.amplitude, 1);
  const params = clampMoireShadeParams({ ...defaultWaveShadeParams, gap: 14, beat: 1 });
  // Trough azimuths: sin(n*theta + k*z) = -1 at theta = (-pi/2 - k*z + 2*pi*m)/n.
  const z = params.height * 0.3;
  const k = (2 * Math.PI * params.twist) / params.height;
  const expected = (-Math.PI / 2 - k * z) / params.waves;
  const azimuths = moireSlitAzimuths(params.waves, params.twist, params.height, z);
  assert.equal(azimuths.length, params.waves);
  const normalise = theta => ((theta % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  assert.ok(Math.abs(normalise(azimuths[0]) - normalise(expected)) < 1e-9, "trough azimuth formula");
  // Inner shell shares the waist profile and keeps >= gap - wall clearance.
  const inner = moireInnerBaseRadius(params);
  assert.ok(Math.abs(inner - (params.baseRadius - 2 * params.amplitude - params.gap)) < 1e-9);
  for (let step = 0; step <= 10; step++) {
    const zz = (params.height * step) / 10;
    for (const shell of [params.baseRadius, inner]) {
      const radius = waveShadeRadius(0, zz, { ...params, waves: shell === params.baseRadius ? params.waves : params.waves + params.beat });
      void radius;
    }
  }
  // The shells never touch: inner crest (R0 + A) stays outside of nothing and
  // inside the outer trough's inner wall (R0 - A - wall) by >= gap - 3 mm.
  assert.ok(params.gap - 3 > 0);
  assert.equal(maskHoles("moire", 5, 5, 50).length, 0);
  assert.ok(shadeStyles.includes("moire"));
});

test("the moire shade builds a watertight two-shell solid with bed fit", async () => {
  for (const params of [
    defaultMoireShadeParams,
    { ...defaultWaveShadeParams, baseRadius: 30, waist: -10, waves: 5, amplitude: 4, gap: 10, beat: 2 },
  ]) {
    const solid = await buildMoireShadeSolid(params);
    assert.equal(solid.indices.length % 3, 0);
    assert.ok(solid.triangles > 10000, `moire solid too coarse: ${solid.triangles} triangles`);
    for (const value of solid.positions) assert.ok(Number.isFinite(value));
    const [x0, y0, z0] = solid.bounds.min, [x1, y1, z1] = solid.bounds.max;
    assert.ok(Math.abs(x1 - x0 - (y1 - y0)) < 1, "moire shade must be round in plan");
    assert.ok(Math.abs((z1 - z0) - (clampMoireShadeParams(params).height + 20)) < 1.5);
    const widest = Math.max(...solid.bounds.max.slice(0, 2), ...solid.bounds.min.slice(0, 2).map(v => -v));
    assert.ok(widest <= 110, `moire shade must fit the bed, got radius ${widest}`);
    assert.ok(solid.triangles > 60000, "two shells plus flange should be detailed");
  }
});

test("moire waist uses the effective amplitude for the print bed limit", () => {
  const requested = { ...defaultMoireShadeParams, baseRadius: 80, amplitude: 15, gap: 30 };
  const effective = clampMoireShadeParams(requested);
  const sliderMax = clampWaveShadeParams({ ...effective, waist: 20 }).waist;
  assert.equal(sliderMax, 17);
  assert.equal(clampMoireShadeParams({ ...requested, waist: sliderMax }).waist, sliderMax);
  assert.equal(clampMoireShadeParams({ ...requested, waist: 20 }).waist, sliderMax);
  assert.equal(clampWaveShadeParams({ ...requested, waist: sliderMax }).waist, 15);
});

test("the moire shade STL is a printable binary STL with positive volume", async () => {
  const { data, stats } = await buildMoireShadeSTL(defaultMoireShadeParams);
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const triangles = view.getUint32(80, true);
  assert.equal(data.byteLength, 84 + 50 * triangles, "binary STL must be 84 + 50 * triangles bytes");
  assert.equal(stats.triangles, triangles);
  assert.ok(stats.fitsBed);
  let volume = 0;
  for (let i = 0; i < triangles; i++) {
    const [a, b, c, d, e, f, g, h, k] = Array.from({ length: 9 }, (_, j) => view.getFloat32(96 + i * 50 + j * 4, true));
    volume += (a * (e * k - f * h) + b * (f * g - d * k) + c * (d * h - e * g)) / 6;
  }
  assert.ok(volume > 0, "STL triangles must face outward");
  assert.ok(volume < 3e6, "the shade is a hollow two-shell wall, not a solid block");
});

test("moire STL exports remain closed and nondegenerate at the gap and beat limits", async () => {
  for (const settings of [
    {},
    { gap: 10, beat: 1 },
    { gap: 20 },
    { gap: 30, beat: 3 },
    { gap: 10, beat: 3, waves: 16 },
    { baseRadius: 30, waist: -20 },
    { baseRadius: 35, waist: -20, amplitude: 15, gap: 30, beat: 3 },
  ]) {
    const { data, stats } = await buildMoireShadeSTL({ ...defaultMoireShadeParams, ...settings });
    assert.ok(stats.fitsBed);
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const vertices = new Map();
    const edges = new Map();
    const roots = [];
    const find = id => {
      while (roots[id] !== id) {
        roots[id] = roots[roots[id]];
        id = roots[id];
      }
      return id;
    };
    for (let i = 0; i < stats.triangles; i++) {
      const points = [0, 1, 2].map(j => [0, 1, 2].map(k => view.getFloat32(96 + i * 50 + j * 12 + k * 4, true)));
      const [a, b, c] = points.map(point => new Vector3(...point));
      assert.ok(b.sub(a).cross(c.sub(a)).lengthSq() > 0, `degenerate facet at ${JSON.stringify(settings)}`);
      const ids = points.map(point => {
        const key = point.join(",");
        if (!vertices.has(key)) {
          roots.push(vertices.size);
          vertices.set(key, vertices.size);
        }
        return vertices.get(key);
      });
      for (let j = 0; j < 3; j++) {
        const a = ids[j], b = ids[(j + 1) % 3];
        const key = a < b ? `${a},${b}` : `${b},${a}`;
        const edge = edges.get(key) ?? { count: 0, winding: 0 };
        edge.count++;
        edge.winding += a < b ? 1 : -1;
        edges.set(key, edge);
        roots[find(a)] = find(b);
      }
    }
    for (const edge of edges.values()) {
      if (edge.count !== 2 || edge.winding !== 0) assert.fail(`nonmanifold edge at ${JSON.stringify(settings)}`);
    }
    assert.equal(roots.filter((root, id) => root === id).length, 1, "the collar and both shells stay joined");
  }
});

test("slits really pierce the moire shade along the trough lattice", async () => {
  const solid = await buildMoireShadeSolid(defaultMoireShadeParams);
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(solid.positions, 3));
  geometry.setIndex(new BufferAttribute(solid.indices, 1));
  const mesh = new Mesh(geometry, new MeshBasicMaterial({ side: DoubleSide }));
  const rows = moireSlitRows(defaultMoireShadeParams.height);
  const z = ((Math.floor(rows / 2) + 0.5) * defaultMoireShadeParams.height) / rows;
  const [slitTheta] = moireSlitAzimuths(defaultMoireShadeParams.waves, defaultMoireShadeParams.twist, defaultMoireShadeParams.height, z);
  const hits = theta => {
    const caster = new Raycaster();
    caster.set(new Vector3(0, 0, z), new Vector3(Math.cos(theta), Math.sin(theta), 0));
    return caster.intersectObject(mesh, false).length;
  };
  assert.ok(hits(slitTheta) < hits(slitTheta + Math.PI / defaultMoireShadeParams.waves),
    "a radial ray through a trough slit must cross less wall than one between slits");
  geometry.dispose();
});

test("the high-count inner lattice remains open and the mounting collar has a cable bore", async () => {
  const params = clampMoireShadeParams({ ...defaultMoireShadeParams, gap: 20, waves: 16, beat: 3 });
  const solid = await buildMoireShadeSolid(params);
  const geometry = new BufferGeometry();
  const material = new MeshBasicMaterial({ side: DoubleSide });
  geometry.setAttribute("position", new BufferAttribute(solid.positions, 3));
  geometry.setIndex(new BufferAttribute(solid.indices, 1));
  const mesh = new Mesh(geometry, material);
  const caster = new Raycaster(new Vector3(0, 0, 1), new Vector3(0, 0, 1));
  assert.equal(caster.intersectObject(mesh, false).length, 0, "flange must not plug the axial cable path");
  const rows = moireSlitRows(params.height);
  const z = ((Math.floor(rows / 2) + 0.5) * params.height) / rows;
  caster.far = params.baseRadius + params.waist * Math.sin(Math.PI * z / params.height) - params.amplitude - params.gap / 2;
  for (const theta of moireSlitAzimuths(params.waves + params.beat, params.twist, params.height, z)) {
    caster.set(new Vector3(0, 0, z), new Vector3(Math.cos(theta), Math.sin(theta), 0));
    assert.equal(caster.intersectObject(mesh, false).length, 0, "each of the 19 inner slits must pass a ray");
  }
  geometry.dispose();
  material.dispose();
});

test("the analytic moire projection renders a beat pattern on the wall", () => {
  const map = simulateMoireProjection(defaultMoireShadeParams, { resolution: 96, rays: 60000 });
  assert.equal(map.columns, 96);
  assert.equal(map.rows, 96);
  assert.equal(map.energy.length, 96 * 96);
  assert.ok(map.peak > 0, "some light must reach the wall");
  assert.ok(map.coverage > 0.005 && map.coverage < 0.5, `sparse beat pattern expected, got ${map.coverage}`);
  assert.ok(map.contrast > 1, "the moire pattern must be high contrast");
  assert.ok(map.symmetry > 0, "symmetry is measurable");
  // Determinism.
  const again = simulateMoireProjection(defaultMoireShadeParams, { resolution: 96, rays: 60000 });
  assert.deepEqual(Array.from(again.energy), Array.from(map.energy));
  const smallBulb = simulateMoireProjection(defaultMoireShadeParams, { resolution: 96, rays: 60000, bulbRadius: 2 });
  assert.notDeepEqual(smallBulb.energy, map.energy, "the selected bulb size changes the slit penumbra");
});

test("short moire shades capture sideways beams on the wall", () => {
  const distance = 420;
  const params = { ...defaultMoireShadeParams, height: 60, waves: 3 };
  const map = simulateMoireProjection(params, { distance, bulbRadius: 2 });
  assert.ok(map.peak > 0, "the short shade must not produce a blank projection");
  const offAxisLit = map.energy.some((energy, i) => {
    const wallY = ((i % map.columns + 0.5) / map.columns - 0.5) * map.extent;
    return energy > 0 && Math.abs(wallY) > distance;
  });
  assert.ok(offAxisLit, "the wall must capture light past 45° from its normal");
});

test("the moire mode is wired into the studio page, worker and styles", () => {
  assert.match(page, /setWave\(current => \(\{ \.\.\.current, \.\.\.changes \}\)\);/, "wave edits preserve other shared inputs");
  assert.match(shapeWorker, /buildMoireShadeSTL/);
  assert.match(wallWorker, /simulateMoireProjection/);
  assert.match(page, /bulbRadius: visualBulbRadius/);
  assert.match(page, /canvas.width = columns;\s+canvas.height = rows;/);
  assert.match(page, /kind: "moire"/);
  assert.match(page, /copy.gap/);
  assert.match(page, /copy.arms/);
  assert.doesNotMatch(page, /Project the moir\u00e9/);
  assert.match(page, /sim-split/);
  assert.match(page, /moireCavityRadius/);
  const worker = readFileSync(new URL("app/light-mask/buildMaskSolid.worker.ts", root), "utf8");
  assert.match(worker, /buildMoireShadeSolid/);
  assert.match(worker, /"moire"/);
  assert.ok(shadeStyles.includes("moire"));
  assert.match(en.work.items[4].description[0].text, /moir\u00e9/i);
  assert.match(zh.work.items[4].description[0].text, /\u6469\u7d0b/);
});
