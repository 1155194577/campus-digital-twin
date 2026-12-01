import { agentTools, agentSystemPrompt } from "./agent-tools.ts";
import type { ToolCall } from "./agent-tools.ts";

export type { ToolCall };

export const AGENT_ENDPOINT = "/api/agent";

export type AgentMessage = {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  name?: string;
};

export function agentRequest(messages: AgentMessage[]) {
  return {
    model: "mistral-small-latest",
    stream: true,
    temperature: 0.3,
    messages: [{ role: "system", content: agentSystemPrompt() }, ...messages],
    tools: agentTools,
  };
}

export function createSseParser(onEvent: (payload: string) => void) {
  let buffer = "";
  return (chunk: string) => {
    buffer += chunk;
    let boundary = buffer.indexOf("\n\n");
    while (boundary !== -1) {
      const raw = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      for (const line of raw.split("\n")) {
        const trimmed = line.trim();
        if (!trimmed.startsWith("data:")) continue;
        const payload = trimmed.slice(5).trim();
        if (payload && payload !== "[DONE]") onEvent(payload);
      }
      boundary = buffer.indexOf("\n\n");
    }
  };
}

export type StreamDelta = { content: string; toolCalls: ToolCall[]; finished: boolean };

export function readChatChunk(payload: string): StreamDelta {
  const delta: StreamDelta = { content: "", toolCalls: [], finished: false };
  let parsed: { choices?: { delta?: { content?: string; tool_calls?: ToolCall[] }; finish_reason?: string | null }[] };
  try {
    parsed = JSON.parse(payload);
  } catch {
    return delta;
  }
  const choice = parsed.choices?.[0];
  if (!choice) return delta;
  if (typeof choice.delta?.content === "string") delta.content = choice.delta.content;
  for (const call of choice.delta?.tool_calls ?? []) delta.toolCalls.push(call);
  delta.finished = Boolean(choice.finish_reason);
  return delta;
}

export function mergeToolCalls(accumulated: ToolCall[], incoming: ToolCall[]): ToolCall[] {
  for (const call of incoming) {
    const index = accumulated.findIndex(item => item.id === call.id || (call.id == null && item.function.name === call.function?.name));
    if (index === -1) {
      accumulated.push({
        id: call.id ?? `call_${accumulated.length}`,
        function: { name: call.function?.name ?? "", arguments: call.function?.arguments ?? "" },
      });
    } else {
      accumulated[index].function.arguments += call.function?.arguments ?? "";
    }
  }
  return accumulated;
}
