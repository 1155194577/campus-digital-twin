import assert from "node:assert/strict";
import test from "node:test";

test("only an explicit Cloudflare build enables static export", async () => {
  const previous = process.env.CLOUDFLARE_BUILD;
  try {
    delete process.env.CLOUDFLARE_BUILD;
    const { default: standardConfig } = await import("../next.config.ts");
    assert.equal(standardConfig.output, undefined);

    process.env.CLOUDFLARE_BUILD = "1";
    const { default: cloudflareConfig } = await import("../next.config.ts?cloudflare");
    assert.equal(cloudflareConfig.output, "export");
  } finally {
    if (previous === undefined) delete process.env.CLOUDFLARE_BUILD;
    else process.env.CLOUDFLARE_BUILD = previous;
  }
});

test("Vercel proxies migrated assets on the same origin", async t => {
  const previous = process.env.VERCEL;
  t.after(() => {
    if (previous === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = previous;
  });
  process.env.VERCEL = "1";
  const { default: config } = await import("../next.config.ts?vercel");
  const [rewrite, ...exact] = (await config.rewrites()).beforeFiles;
  const pattern = new RegExp(`^${rewrite.source.replace(":asset", "")}$`);
  assert.equal(rewrite.destination, "https://johnny-co.tech/data/:asset");
  for (const file of ["cuhk-terrain.bin", "csw-point-cloud.laz", "gate-of-wisdom.glb", "combined-aerial.webp"]) {
    assert.match(`/data/${file}`, pattern);
  }
  for (const file of ["cuhk.json", "cuhk-print.webp", "nested/model.glb"]) {
    assert.doesNotMatch(`/data/${file}`, pattern);
  }
  for (const path of ["/sql-wasm.wasm", "/data/hkstp-companies.json", "/api/sql", "/showcase/drone-flyover.mp4", "/showcase/drone-flyover.webm"]) {
    assert.ok(exact.some(rule => rule.source === path && rule.destination === `https://johnny-co.tech${path}`));
  }
});
