import { createMcpHandler } from "../lib/mcp-server.ts";
import { fetchR2Asset, type AssetBucket } from "./r2-assets.ts";

interface Assets {
  fetch(request: Request): Promise<Response>;
}

const mcpHandlers = new WeakMap<Env, (request: Request) => Promise<Response>>();

async function fetchAsset(request: Request, env: Env) {
  return await fetchR2Asset(request, env.LARGE_ASSETS) ?? env.ASSETS.fetch(request);
}

function getMcpHandler(env: Env, origin: string) {
  let handler = mcpHandlers.get(env);
  if (!handler) {
    handler = createMcpHandler(path => fetchAsset(new Request(new URL(path, origin)), env));
    mcpHandlers.set(env, handler);
  }
  return handler;
}

interface Env {
  MISTRAL_API_KEY?: string;
  ASR_ENDPOINT?: string;
  ASR_API_KEY?: string;
  ASSETS: Assets;
  LARGE_ASSETS?: AssetBucket;
}

const UPSTREAM = "https://api.mistral.ai/v1/chat/completions";
const MODEL = "mistral-small-latest";
const MAX_BODY_BYTES = 256 * 1024;

function json(payload: unknown, status: number) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

function errorResponse(message: string, status: number) {
  return json({ error: { message } }, status);
}

async function readBody(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return text + decoder.decode();
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) return null;
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

async function readBodyBytes(request: Request, limit: number) {
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array(0);
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) return null;
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

const MAX_AUDIO_BYTES = 10 * 1024 * 1024;

async function handleVoiceAsr(request: Request, env: Env): Promise<Response> {
  if (request.method === "GET") {
    if (!env.ASR_ENDPOINT) {
      return errorResponse("The voice backend is not configured on this deployment; voice input is unavailable.", 503);
    }
    return json({ available: true }, 200);
  }
  if (request.method !== "POST") {
    const response = errorResponse("Use POST to send audio to the voice backend.", 405);
    response.headers.set("Allow", "GET, POST");
    return response;
  }
  const url = new URL(request.url);
  const origin = request.headers.get("Origin");
  if (origin !== url.origin) return errorResponse("Cross-origin voice calls are not allowed.", 403);
  if (!env.ASR_ENDPOINT) {
    return errorResponse("The voice backend is not configured on this deployment; voice input is unavailable.", 503);
  }
  if (Number(request.headers.get("content-length")) > MAX_AUDIO_BYTES) return errorResponse("Audio clip too large.", 413);
  const body = await readBodyBytes(request, MAX_AUDIO_BYTES);
  if (body === null) return errorResponse("Audio clip too large.", 413);
  if (body.byteLength === 0) return errorResponse("Audio clip is empty.", 400);
  const headers: Record<string, string> = {
    "Content-Type": request.headers.get("Content-Type") ?? "application/octet-stream",
  };
  if (env.ASR_API_KEY) headers.Authorization = `Bearer ${env.ASR_API_KEY}`;
  let upstream: Response;
  try {
    upstream = await fetch(env.ASR_ENDPOINT, { method: "POST", headers, body, redirect: "manual", signal: request.signal });
  } catch {
    return errorResponse("The voice backend is unavailable.", 502);
  }
  if (!upstream.ok || !upstream.body) {
    await upstream.body?.cancel().catch(() => {});
    return errorResponse("The voice backend did not return a transcript.", 502);
  }
  return new Response(upstream.body, {
    status: 200,
    headers: { "Content-Type": upstream.headers.get("content-type") ?? "application/json", "Cache-Control": "no-store" },
  });
}

async function handleAgentRequest(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname === "/api/voice/asr") return handleVoiceAsr(request, env);
  if (url.pathname === "/api/mcp" || url.pathname === "/mcp") {
    return getMcpHandler(env, url.origin)(request);
  }
  if (url.pathname !== "/api/agent") return fetchAsset(request, env);
  if (request.method !== "POST") {
    const response = errorResponse("Use POST to talk to the agent.", 405);
    response.headers.set("Allow", "POST");
    return response;
  }
  const origin = request.headers.get("Origin");
  if (origin !== url.origin) return errorResponse("Cross-origin agent calls are not allowed.", 403);
  if (!env.MISTRAL_API_KEY) {
    return errorResponse("The agent backend is not configured on this deployment; the page falls back to on-device matching.", 503);
  }
  let payload: { messages?: unknown; tools?: unknown } | null;
  try {
    if (Number(request.headers.get("content-length")) > MAX_BODY_BYTES) return errorResponse("Conversation too large.", 413);
    const bodyText = await readBody(request);
    if (bodyText === null) return errorResponse("Conversation too large.", 413);
    payload = JSON.parse(bodyText);
  } catch {
    return errorResponse("Request body must be JSON.", 400);
  }
  if (!Array.isArray(payload?.messages) || payload.messages.length === 0) {
    return errorResponse("Conversation messages are required.", 400);
  }
  let upstream: Response;
  try {
    upstream = await fetch(UPSTREAM, {
      method: "POST",
      headers: { "Authorization": `Bearer ${env.MISTRAL_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        messages: payload.messages,
        tools: Array.isArray(payload.tools) ? payload.tools : undefined,
        stream: true,
        model: MODEL,
        temperature: 0.3,
      }),
      redirect: "manual",
      signal: request.signal,
    });
  } catch {
    return errorResponse("The agent backend is unavailable.", 502);
  }
  if (!upstream.ok || !upstream.body || !upstream.headers.get("content-type")?.startsWith("text/event-stream")) {
    await upstream.body?.cancel().catch(() => {});
    return errorResponse("The agent backend did not return a stream.", 502);
  }
  return new Response(upstream.body, {
    status: 200,
    headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-store" },
  });
}

const agentWorker = { fetch: handleAgentRequest };

export default agentWorker;
