import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { agentRequest, createSseParser, finishToolCalls, keepRecentTurns, mergeToolCalls, readChatChunk } from "../lib/agent-client.ts";
import { agentSystemPrompt, agentTools, executeTool, parseToolArguments } from "../lib/agent-tools.ts";
import { VoiceBackendError, checkVoiceAvailable, transcribeSegment } from "../lib/voice-client.ts";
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

test("SSE handles split CRLF, comments, and multiline event data", () => {
  const events = [];
  let finished = false;
  const parser = createSseParser(payload => events.push(payload), () => { finished = true; });
  parser(':keep-alive\r');
  parser('\ndata: {"a":\r\ndata: 1}\r\n\r');
  parser('\ndata: [DONE]\r\n\r\n');
  assert.deepEqual(events, ['{"a":\n1}']);
  assert.equal(finished, true);
  assert.deepEqual(readChatChunk("null"), { content: "", toolCalls: [], finished: false });
});

test("parallel tool calls collect index-only fragments without changing their IDs", () => {
  const merged = mergeToolCalls([], [
    { index: 1, function: { arguments: '{"query":' } },
    { id: "stl", index: 0, function: { name: "build_stl", arguments: '{"query":' } },
    { index: 0, function: { arguments: '"Shaw College"}' } },
    { index: 1, id: "lookup", function: { name: "resolve_selection", arguments: '"New Asia College"}' } },
  ]);
  assert.deepEqual(finishToolCalls(merged), [
    { id: "lookup", type: "function", function: { name: "resolve_selection", arguments: '{"query":"New Asia College"}' } },
    { id: "stl", type: "function", function: { name: "build_stl", arguments: '{"query":"Shaw College"}' } },
  ]);
  assert.deepEqual(finishToolCalls([]), []);
  assert.throws(() => finishToolCalls([{ index: 0 }]), /incomplete tool call/);
});

test("history eviction drops complete turns including all tool results", () => {
  const prior = [{ role: "user" }, { role: "assistant" }, { role: "tool" }, { role: "tool" }, { role: "assistant" }];
  const current = [{ role: "user" }, { role: "assistant" }];
  assert.deepEqual(keepRecentTurns([...prior, ...current], 5), current);
  assert.deepEqual(keepRecentTurns([...prior, ...current], 7), [...prior, ...current]);
  assert.deepEqual(keepRecentTurns([], 24), []);
  assert.deepEqual(keepRecentTurns(prior, 4), prior, "a single oversized turn must retain all tool results");
});

test("history retains the newest oversized turn without Array.prototype.findLastIndex", () => {
  const newest = [{ role: "user" }, { role: "assistant" }, { role: "tool" }, { role: "assistant" }];
  const history = [{ role: "user" }, { role: "assistant" }, ...newest];
  history.findLastIndex = undefined;
  assert.deepEqual(keepRecentTurns(history, 3), newest);
  assert.deepEqual(keepRecentTurns([{ role: "assistant" }], 3), []);
});

test("the page saves the tool results and final assistant message when the round budget is exhausted", () => {
  assert.match(page, /history\.push\(\{ role: "tool", tool_call_id: call\.id, name: call\.function\.name, content: outcome\.content \}\);\s*\}\s*\}\s*const reply = "I stopped after several tool rounds[^"]*";\s*history\.push\(\{ role: "assistant", content: reply \}\);\s*historyRef\.current = keepRecentTurns\(history, HISTORY_LIMIT\);/);
});

test("the page streams from the worker proxy and falls back on-device", () => {
  assert.match(page, /const agentTurn = [\s\S]*?try \{\s*const history = keepRecentTurns/);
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

  const missingOrigin = await worker.fetch(new Request(url, { method: "POST", body: "{}" }), configured);
  assert.equal(missingOrigin.status, 403);

  const headers = { Origin: new URL(url).origin };
  const unconfigured = await worker.fetch(new Request(url, { method: "POST", headers, body: "{}" }), configured);
  assert.equal(unconfigured.status, 503);

  const malformed = await worker.fetch(new Request(url, { method: "POST", headers, body: "not json" }), { MISTRAL_API_KEY: "set", ASSETS: assets });
  assert.equal(malformed.status, 400);
});

test("the worker proxies only same-origin POSTs to a fixed upstream model", async t => {
  assert.match(workerSource, /pathname !== "\/api\/agent".*fetchAsset/s, "non-agent paths must fall through to the asset handler");
  assert.match(workerSource, /MISTRAL_API_KEY/);
  assert.match(workerSource, /request\.method !== "POST"/);
  assert.match(workerSource, /origin !== url\.origin/);
  assert.ok(!/sk-/.test(workerSource), "no API key material may be committed");
  assert.equal(wrangler.main, "worker/agent.ts");
  assert.equal(wrangler.assets.directory, "./out");
  assert.equal(wrangler.assets.binding, "ASSETS");
  assert.deepEqual(wrangler.assets.run_worker_first, [
    "/api/agent", "/api/voice/asr", "/api/sql", "/api/mcp", "/mcp", "/data/*", "/sql-wasm.wasm",
    "/showcase/drone-flyover.mp4", "/showcase/drone-flyover.webm",
  ]);

  const emissions = ["data: first\n\n", "data: [DONE]\n\n"];
  const send = body => worker.fetch(new Request("https://twin.example/api/agent", {
    method: "POST",
    headers: { Origin: "https://twin.example" },
    body,
  }), { MISTRAL_API_KEY: "mock", ASSETS: {} });
  const upstream = t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "https://api.mistral.ai/v1/chat/completions");
    assert.equal(options.headers.Authorization, "Bearer mock");
    assert.equal(options.redirect, "manual");
    assert.deepEqual(JSON.parse(options.body), {
      messages: [{ role: "user", content: "hello" }],
      stream: true,
      model: "mistral-small-latest",
      temperature: 0.3,
    });
    return new Response(emissions.join(""), { headers: { "Content-Type": "text/event-stream" } });
  });
  for (const invalid of ["", "null", "[]", '{"messages":[]}']) {
    assert.equal((await send(invalid)).status, 400);
  }
  assert.equal((await send("漢".repeat(90_000))).status, 413);
  assert.equal(upstream.mock.callCount(), 0);
  const body = JSON.stringify({ model: "other-model", stream: false, n: 20, messages: [{ role: "user", content: "hello" }] });
  const response = await send(body);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "text/event-stream");
  assert.equal(await response.text(), emissions.join(""));
  assert.equal(upstream.mock.callCount(), 1);

  upstream.mock.mockImplementation(async () => { throw new Error("unavailable"); });
  assert.equal((await send(body)).status, 502);
  upstream.mock.mockImplementation(async () => new Response("{}"));
  assert.equal((await send(body)).status, 502);
  upstream.mock.mockImplementation(async () => Response.redirect("https://other.example/"));
  assert.equal((await send(body)).status, 502);
});

test("the worker handles voice ASR availability, origin checks, limits and proxying", async t => {
  const assets = { fetch: async () => new Response("asset", { status: 200 }) };
  const url = "https://twin.example/api/voice/asr";
  const unconfigured = { ASSETS: assets };
  const configured = { ASR_ENDPOINT: "https://asr.example/transcribe", ASR_API_KEY: "asr-secret", ASSETS: assets };

  const getUnconfigured = await worker.fetch(new Request(url, { method: "GET" }), unconfigured);
  assert.equal(getUnconfigured.status, 503);

  const getConfigured = await worker.fetch(new Request(url, { method: "GET" }), configured);
  assert.equal(getConfigured.status, 200);
  assert.deepEqual(await getConfigured.json(), { available: true });

  const put = await worker.fetch(new Request(url, { method: "PUT" }), configured);
  assert.equal(put.status, 405);
  assert.equal(put.headers.get("allow"), "GET, POST");

  const foreign = await worker.fetch(new Request(url, { method: "POST", headers: { Origin: "https://evil.example" }, body: new Uint8Array([1, 2, 3]) }), configured);
  assert.equal(foreign.status, 403);

  const missingOrigin = await worker.fetch(new Request(url, { method: "POST", body: new Uint8Array([1, 2, 3]) }), configured);
  assert.equal(missingOrigin.status, 403);

  const headers = { Origin: "https://twin.example", "Content-Type": "audio/webm;codecs=opus" };
  assert.equal((await worker.fetch(new Request(url, { method: "POST", headers, body: new Uint8Array([1, 2, 3]) }), unconfigured)).status, 503);
  assert.equal((await worker.fetch(new Request(url, { method: "POST", headers, body: new Uint8Array(0) }), configured)).status, 400);
  assert.equal((await worker.fetch(new Request(url, { method: "POST", headers: { ...headers, "Content-Length": String(11 * 1024 * 1024) }, body: new Uint8Array([1]) }), configured)).status, 413);

  const upstream = t.mock.method(globalThis, "fetch", async (target, options) => {
    assert.equal(target, "https://asr.example/transcribe");
    assert.equal(options.method, "POST");
    assert.equal(options.redirect, "manual");
    assert.equal(options.headers["Content-Type"], "audio/webm;codecs=opus");
    assert.equal(options.headers.Authorization, "Bearer asr-secret");
    assert.deepEqual(Array.from(options.body), [1, 2, 3, 4]);
    return new Response(JSON.stringify({ text: "Print New Asia College" }), { headers: { "Content-Type": "application/json" } });
  });

  const ok = await worker.fetch(new Request(url, { method: "POST", headers, body: new Uint8Array([1, 2, 3, 4]) }), configured);
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { text: "Print New Asia College" });
  assert.equal(upstream.mock.callCount(), 1);

  upstream.mock.mockImplementation(async () => Response.redirect("https://other.example/"));
  assert.equal((await worker.fetch(new Request(url, { method: "POST", headers, body: new Uint8Array([1]) }), configured)).status, 502);

  upstream.mock.mockImplementation(async () => { throw new Error("down"); });
  assert.equal((await worker.fetch(new Request(url, { method: "POST", headers, body: new Uint8Array([1]) }), configured)).status, 502);
});

test("voice client reports backend availability and transcribes segments", async t => {
  const mockFetch = t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify({ available: true }), { status: 200 }));
  await checkVoiceAvailable();
  assert.equal(mockFetch.mock.callCount(), 1);

  mockFetch.mock.mockImplementation(async () => new Response("Not Found", { status: 404 }));
  await assert.rejects(() => checkVoiceAvailable(), error => error instanceof VoiceBackendError && error.status === 404 && /not configured/.test(error.message));

  mockFetch.mock.mockImplementation(async () => new Response(JSON.stringify({ text: "  Print Shaw College  " }), { status: 200 }));
  const text = await transcribeSegment({ audio: new Blob([new Uint8Array([1, 2])]), mimeType: "audio/webm" });
  assert.equal(text, "Print Shaw College");

  mockFetch.mock.mockImplementation(async () => new Response(JSON.stringify({ text: "   " }), { status: 200 }));
  await assert.rejects(() => transcribeSegment({ audio: new Blob([new Uint8Array([1])]), mimeType: "audio/webm" }), /no words/);
});
