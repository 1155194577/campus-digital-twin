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
  assert.equal(assetUrl("/showcase/drone-flyover.mp4"), "https://johnny-co.tech/showcase/drone-flyover.mp4");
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

test("the Worker serves video byte ranges for inline playback", async () => {
  const key = "showcase/drone-flyover.mp4";
  const bytes = "0123456789";
  const metadata = { size: bytes.length, httpEtag: '"film"', writeHttpMetadata() {} };
  const env = {
    ASSETS: { fetch: async () => new Response("static") },
    LARGE_ASSETS: {
      async head(path) { return path === key ? metadata : null; },
      async get(path, options) {
        if (path !== key) return null;
        const range = options?.range;
        return { ...metadata, body: new Response(range ? bytes.slice(range.offset, range.offset + range.length) : bytes).body };
      },
    },
  };
  const fetchFilm = (headers, method) => worker.fetch(new Request(`https://johnny-co.tech/${key}`, { headers, method }), env);
  const full = await fetchFilm();
  assert.equal(full.status, 200);
  assert.equal(full.headers.get("Content-Type"), "video/mp4");
  assert.equal(full.headers.get("Accept-Ranges"), "bytes");
  assert.equal(await full.text(), bytes);
  const head = await fetchFilm({}, "HEAD");
  assert.equal(head.headers.get("Content-Length"), "10");
  assert.equal(head.body, null);

  for (const [range, expected, data] of [["0-1", "0-1", "01"], ["8-", "8-9", "89"], ["-3", "7-9", "789"], ["8-100", "8-9", "89"]]) {
    const result = await fetchFilm({ Range: `bytes=${range}` });
    assert.equal(result.status, 206);
    assert.equal(result.headers.get("Content-Range"), `bytes ${expected}/10`);
    assert.equal(result.headers.get("Content-Length"), String(data.length));
    assert.equal(await result.text(), data);
  }

  for (const range of ["10-", "2-1", "-0"]) {
    const result = await fetchFilm({ Range: `bytes=${range}` });
    assert.equal(result.status, 416);
    assert.equal(result.headers.get("Content-Range"), "bytes */10");
  }
  assert.equal((await fetchFilm({ Range: "bytes=0-1", "If-Range": '"old"' })).status, 200);
  assert.equal((await fetchFilm({ Range: "bytes=0-1", "If-Range": '"film"' })).status, 206);
  assert.equal((await fetchFilm({ Range: "bytes=0-1,5-9" })).status, 200);
  const missing = await worker.fetch(new Request("https://johnny-co.tech/showcase/drone-flyover.webm", { headers: { Range: "bytes=0-1" } }), env);
  assert.equal(missing.status, 404);
  assert.equal(await (await worker.fetch(new Request("https://johnny-co.tech/showcase/drone-flyover-poster.webp"), env)).text(), "static");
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
    ["showcase/drone-flyover.mp4", "video/mp4"],
    ["showcase/drone-flyover.webm", "video/webm"],
  ]) assert.ok(plan.split("\n").includes(`${config.r2_buckets[0].bucket_name}/${file}\t${mime}`));
  assert.ok(!plan.includes("/data/cuhk.json"));
  assert.ok(!plan.includes("/data/cuhk-print.webp"));
  const selected = execFileSync(process.execPath, ["scripts/upload-assets-r2.mjs", "--dry-run", "showcase/drone-flyover.mp4"], {
    cwd: new URL("../", import.meta.url), encoding: "utf8",
  });
  assert.equal(selected.trim(), `${config.r2_buckets[0].bucket_name}/showcase/drone-flyover.mp4\tvideo/mp4`);
});
