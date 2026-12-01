interface Assets {
  fetch(request: Request): Promise<Response>;
}

interface Env {
  MISTRAL_API_KEY?: string;
  ASSETS: Assets;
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

async function handleAgentRequest(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname !== "/api/agent") return env.ASSETS.fetch(request);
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
