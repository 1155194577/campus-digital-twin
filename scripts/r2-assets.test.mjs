import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Points } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { assetUrl } from "../lib/asset-url.ts";
import assetTypes from "../lib/r2-asset-types.json" with { type: "json" };
import worker from "../worker/agent.ts";

test("asset URLs default to local paths and accept a remote asset origin", t => {
  const path = "/data/cuhk-terrain.bin";
  const previous = process.env.NEXT_PUBLIC_ASSET_BASE_URL;
  t.after(() => {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_ASSET_BASE_URL;
    else process.env.NEXT_PUBLIC_ASSET_BASE_URL = previous;
  });
  delete process.env.NEXT_PUBLIC_ASSET_BASE_URL;
  assert.equal(assetUrl(path), path);
  assert.equal(assetUrl("/sql-wasm.wasm"), "/sql-wasm.wasm");
  process.env.NEXT_PUBLIC_ASSET_BASE_URL = "https://johnny-co.tech/";
  assert.equal(assetUrl(path), `https://johnny-co.tech${path}`);
  assert.equal(assetUrl("/sql-wasm.wasm"), "https://johnny-co.tech/sql-wasm.wasm");
});

test("the Worker streams migrated assets from R2 and leaves other files in static assets", async () => {
  const name = "cuhk-point-cloud.laz";
  const object = {
    size: 3,
    httpEtag: '"test-etag"',
    writeHttpMetadata(headers) {
      headers.set("Cache-Control", "public, max-age=3600");
      headers.set("Content-Disposition", `attachment; filename="${name}"`);
    },
  };
  const calls = [];
  const env = {
    ASSETS: { fetch: async () => new Response("static") },
    LARGE_ASSETS: {
      async get(key) {
        calls.push(["get", key]);
        return key === `data/${name}` ? { ...object, body: new Response("LAZ").body } : null;
      },
      async head(key) {
        calls.push(["head", key]);
        return object;
      },
    },
  };
  const fetchPath = (file, method) => worker.fetch(new Request(`https://johnny-co.tech/data/${file}`, { method }), env);
  const get = await fetchPath(name);
  assert.equal(get.status, 200);
  assert.equal(get.headers.get("Access-Control-Allow-Origin"), "*");
  assert.equal(get.headers.get("Content-Type"), "application/octet-stream");
  assert.equal(get.headers.get("Content-Length"), "3");
  assert.equal(get.headers.get("ETag"), '"test-etag"');
  assert.equal(get.headers.get("Cache-Control"), "public, max-age=3600");
  assert.match(get.headers.get("Content-Disposition"), /^attachment;/);
  assert.equal(await get.text(), "LAZ");

  const head = await fetchPath(name, "HEAD");
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("Content-Length"), "3");
  assert.equal(head.body, null);

  assert.equal((await fetchPath(name, "POST")).status, 405);
  assert.equal((await fetchPath("missing.glb")).status, 404);
  assert.equal(await (await fetchPath("cuhk.json")).text(), "static");
  assert.equal(await (await fetchPath("nested/cuhk-terrain.bin")).text(), "static");
  assert.deepEqual(calls, [["get", `data/${name}`], ["head", `data/${name}`], ["get", "data/missing.glb"]]);
});

test("the CUHK walk scan is served from R2 as a colored point cloud GLB", async () => {
  const key = "data/cuhk-lingbot-walk.glb";
  const bytes = readFileSync(new URL(`../public/${key}`, import.meta.url));
  const env = {
    ASSETS: { fetch: async () => new Response("not in the static deploy", { status: 404 }) },
    LARGE_ASSETS: {
      async get(path) {
        assert.equal(path, key);
        return {
          size: bytes.length, httpEtag: '"scan"', writeHttpMetadata() {},
          body: new Response(bytes).body,
        };
      },
    },
  };
  const scan = await worker.fetch(new Request(`https://johnny-co.tech/${key}`), env);
  assert.equal(scan.status, 200);
  assert.equal(scan.headers.get("Content-Type"), "model/gltf-binary");
  const { scene } = await new GLTFLoader().parseAsync(await scan.arrayBuffer(), "");
  let renderedPoints = 0;
  scene.traverse(object => {
    if (!(object instanceof Points)) return;
    const { position, color } = object.geometry.attributes;
    assert.ok(object.material.vertexColors);
    assert.ok(color.normalized);
    assert.equal(position.count, color.count);
    renderedPoints += position.count;
  });
  assert.ok(renderedPoints > 0);
});

test("the Worker serves the SQL portal assets with their correct MIME types", async () => {
  const calls = [];
  const env = {
    ASSETS: { fetch: async () => new Response(null, { status: 404 }) },
    LARGE_ASSETS: {
      async get(key) {
        calls.push(key);
        const bytes = readFileSync(new URL(`../public/${key}`, import.meta.url));
        return { size: bytes.length, httpEtag: '"test-etag"', writeHttpMetadata() {}, body: new Response(bytes).body };
      },
    },
  };
  const wasm = await worker.fetch(new Request("https://johnny-co.tech/sql-wasm.wasm"), env);
  assert.equal(wasm.status, 200);
  assert.equal(wasm.headers.get("Content-Type"), "application/wasm");
  assert.ok(await WebAssembly.compileStreaming(Promise.resolve(wasm)) instanceof WebAssembly.Module);
  const companies = await worker.fetch(new Request("https://johnny-co.tech/data/hkstp-companies.json"), env);
  assert.equal(companies.headers.get("Content-Type"), "application/json");
  assert.ok((await companies.json()).companies.length > 0);
  assert.deepEqual(calls, ["sql-wasm.wasm", "data/hkstp-companies.json"]);
});

test("Vercel exclusions and uploader use the deployed R2 asset types and bucket", () => {
  const ignore = readFileSync(new URL("../.vercelignore", import.meta.url), "utf8").trim().split("\n");
  assert.deepEqual(ignore, [
    ...Object.keys(assetTypes.dataSuffixes).map(suffix => `/public/data/*${suffix}`),
    ...Object.keys(assetTypes.exactPaths).map(path => `/public/${path}`),
  ]);
  const config = JSON.parse(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"));
  assert.equal(config.r2_buckets[0].binding, "LARGE_ASSETS");
  const plan = execFileSync(process.execPath, ["scripts/upload-assets-r2.mjs", "--dry-run"], {
    cwd: new URL("../", import.meta.url), encoding: "utf8",
  });
  for (const [file, mime] of [
    ["data/gate-of-wisdom.glb", "model/gltf-binary"],
    ["data/cuhk-terrain.bin", "application/octet-stream"],
    ["data/cuhk-point-cloud.laz", "application/octet-stream"],
    ["data/cuhk-aerial.webp", "image/webp"],
    ["sql-wasm.wasm", "application/wasm"],
    ["data/hkstp-companies.json", "application/json"],
  ]) assert.ok(plan.split("\n").includes(`${config.r2_buckets[0].bucket_name}/${file}\t${mime}`));
  assert.ok(!plan.includes("/data/cuhk.json"));
  assert.ok(!plan.includes("/data/cuhk-print.webp"));
});
