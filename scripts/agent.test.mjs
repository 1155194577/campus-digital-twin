import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { agentRequest, createSseParser, mergeToolCalls, readChatChunk } from "../lib/agent-client.ts";
import { agentSystemPrompt, agentTools, executeTool, parseToolArguments } from "../lib/agent-tools.ts";
import worker from "../worker/agent.ts";

const root = new URL("..", import.meta.url);
const page = readFileSync(new URL("app/printing-agent/page.tsx", root), "utf8");
const workerSource = readFileSync(new URL("worker/agent.ts", root), "utf8");
const wrangler = JSON.parse(readFileSync(new URL("wrangler.jsonc", root), "utf8"));
const cuhk = JSON.parse(readFileSync(new URL("public/data/cuhk.json", root), "utf8"));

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
  ],
};

test("the agent tool schema exposes the three campus tools", () => {
  assert.deepEqual(agentTools.map(tool => tool.function.name), ["list_colleges", "resolve_selection", "build_stl"]);
  for (const tool of agentTools) {
    assert.equal(tool.type, "function");
    assert.ok(tool.function.description.length > 20, `${tool.function.name} needs a description`);
    assert.equal(tool.function.parameters.type, "object");
  }
  assert.match(agentSystemPrompt(), /list_colleges/);
  assert.match(agentSystemPrompt(), /220 × 220 × 250 mm/, "the system prompt must state the K1C build volume");
  assert.match(agentSystemPrompt(), /browser/);
});

test("agent requests carry a system prompt, history and tools", () => {
  const request = agentRequest([{ role: "user", content: "Print New Asia College" }]);
  assert.equal(request.messages[0].role, "system");
  assert.equal(request.messages[request.messages.length - 1].content, "Print New Asia College");
  assert.equal(request.stream, true);
  assert.ok(Array.isArray(request.tools) && request.tools.length === 3);
});

test("tool executors resolve, list and build without network access", async () => {
  const context = { campus: cuhk, targetSize: 120 };
  const listed = await executeTool("list_colleges", {}, context);
  const selections = JSON.parse(listed.content).selections;
  assert.ok(selections.includes("New Asia College") && selections.includes("University Station"), JSON.stringify(selections));

  const resolved = await executeTool("resolve_selection", { query: "New Asia College" }, context);
  assert.deepEqual(JSON.parse(resolved.content), { found: true, label: "New Asia College", summary: "college region" });

  const miss = await executeTool("resolve_selection", { query: "the canteen menu" }, context);
  assert.equal(JSON.parse(miss.content).found, false);
  assert.match(JSON.parse(miss.content).guidance, /New Asia College/);

  const built = await executeTool("build_stl", { query: "A Tower", sizeMM: 80 }, { campus: synthetic, targetSize: 160 });
  const payload = JSON.parse(built.content);
  assert.equal(payload.found, true);
  assert.ok(payload.stats.buildings >= 1, `${payload.stats.buildings} buildings`);
  assert.equal(built.model.filename, "cuhk-a-tower-80mm.stl");
  assert.equal(built.model.data.byteLength, 84 + 50 * payload.stats.triangles);

  const unknown = await executeTool("web_search", {}, context);
  assert.match(JSON.parse(unknown.content).error, /Unknown tool/);
});

test("build_stl defaults to the interface size and clamps tool sizes", async () => {
  const context = { campus: synthetic, targetSize: 120 };
  const defaulted = await executeTool("build_stl", { query: "A Tower" }, context);
  assert.match(defaulted.model.filename, /-120mm\.stl$/);
  const oversized = await executeTool("build_stl", { query: "A Tower", sizeMM: 500 }, context);
  assert.match(oversized.model.filename, /-120mm\.stl$/);
  assert.deepEqual(parseToolArguments("not json"), {});
  assert.deepEqual(parseToolArguments('{"query":"Shaw College"}'), { query: "Shaw College" });
  assert.deepEqual(parseToolArguments("[1,2]"), {});
});

test("the SSE parser survives chunk boundaries and [DONE]", () => {
  const events = [];
  const parser = createSseParser(payload => events.push(JSON.parse(payload)));
  parser('data: {"a":1}\n\ndata: {"a"');
  parser(':2}\n\ndata: [DONE]\n\n');
  assert.deepEqual(events, [{ a: 1 }, { a: 2 }]);
  assert.match(readChatChunk('{"choices":[{"delta":{"content":"Hi"},"finish_reason":null}]}').content, /Hi/);
  const call = readChatChunk('{"choices":[{"delta":{"tool_calls":[{"id":"x","function":{"name":"build_stl","arguments":"{\\"qu"}}]}}]}').toolCalls[0];
  assert.equal(call.function.name, "build_stl");
  assert.match(readChatChunk("not json").content, /^$/);
});

test("tool call fragments merge across stream chunks", () => {
  const merged = mergeToolCalls([], [
    { id: "a", function: { name: "build_stl", arguments: '{"query":"New' } },
    { id: "a", function: { arguments: ' Asia College"}' } },
  ]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].function.arguments, '{"query":"New Asia College"}');
  assert.deepEqual(parseToolArguments(merged[0].function.arguments), { query: "New Asia College" });
});

test("the page streams from the worker proxy and falls back on-device", () => {
  assert.match(page, /AGENT_ENDPOINT/);
  assert.match(page, /createSseParser/);
  assert.match(page, /executeTool/);
  assert.match(page, /resolveRequest/);
  assert.match(page, /buildCampusSTL/);
  assert.match(page, /falls back to on-device matching/);
  assert.match(page, /download=\{message\.attachment\.filename\}/);
  assert.match(page, /aria-live="polite"/);
});

test("the worker rejects unconfigured, cross-origin and non-POST agent calls", async () => {
  const assets = { fetch: async () => new Response("asset", { status: 200 }) };
  const url = "https://twin.example/api/agent";
  const configured = { MISTRAL_API_KEY: undefined, ASSETS: assets };

  const passthrough = await worker.fetch(new Request("https://twin.example/missing-page"), configured);
  assert.equal(await passthrough.text(), "asset");

  const get = await worker.fetch(new Request(url), configured);
  assert.equal(get.status, 405);

  const foreign = await worker.fetch(new Request(url, { method: "POST", headers: { Origin: "https://evil.example" }, body: "{}" }), configured);
  assert.equal(foreign.status, 403);

  const unconfigured = await worker.fetch(new Request(url, { method: "POST", body: "{}" }), configured);
  assert.equal(unconfigured.status, 503);

  const malformed = await worker.fetch(new Request(url, { method: "POST", body: "not json" }), { MISTRAL_API_KEY: "set", ASSETS: assets });
  assert.equal(malformed.status, 400);
});

test("the worker proxies only same-origin POSTs to a fixed upstream model", () => {
  assert.match(workerSource, /pathname !== "\/api\/agent".*ASSETS\.fetch/s, "non-agent paths must fall through to static assets");
  assert.match(workerSource, /MISTRAL_API_KEY/);
  assert.match(workerSource, /request\.method !== "POST"/);
  assert.match(workerSource, /origin !== url\.origin/);
  assert.match(workerSource, /payload\.stream = true/);
  assert.match(workerSource, /payload\.model = MODEL/);
  assert.ok(!/sk-/.test(workerSource), "no API key material may be committed");
  assert.equal(wrangler.main, "worker/agent.ts");
  assert.equal(wrangler.assets.directory, "./out");
  assert.equal(wrangler.assets.binding, "ASSETS");
});
