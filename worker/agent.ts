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

async function handleAgentRequest(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname !== "/api/agent") return env.ASSETS.fetch(request);
  if (request.method !== "POST") return json({ error: { message: "Use POST to talk to the agent." } }, 405);
  const origin = request.headers.get("Origin");
  if (origin && origin !== url.origin) return json({ error: { message: "Cross-origin agent calls are not allowed." } }, 403);
  if (!env.MISTRAL_API_KEY) {
    return json({ error: { message: "The agent backend is not configured on this deployment; the page falls back to on-device matching." } }, 503);
  }
  const bodyText = await request.text();
  if (bodyText.length > MAX_BODY_BYTES) return json({ error: { message: "Conversation too large." } }, 413);
  let payload: { stream?: boolean; model?: string };
  try {
    payload = JSON.parse(bodyText);
  } catch {
    return json({ error: { message: "Request body must be JSON." } }, 400);
  }
  payload.stream = true;
  payload.model = MODEL;
  const upstream = await fetch(UPSTREAM, {
    method: "POST",
    headers: { "Authorization": `Bearer ${env.MISTRAL_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!upstream.ok || !upstream.body) {
    return json({ error: { message: `The agent backend returned ${upstream.status}.` } }, 502);
  }
  return new Response(upstream.body, {
    status: 200,
    headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-store" },
  });
}

const agentWorker = { fetch: handleAgentRequest };

export default agentWorker;
