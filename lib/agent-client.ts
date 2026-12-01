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

export function createSseParser(onEvent: (payload: string) => void, onDone?: () => void) {
  let buffer = "";
  let data: string[] = [];
  let skipLF = false;
  return (chunk: string) => {
    if (!chunk) return;
    if (skipLF && chunk.startsWith("\n")) chunk = chunk.slice(1);
    skipLF = false;
    buffer += chunk;
    const newline = /\r\n?|\n/g;
    let start = 0;
    for (let match = newline.exec(buffer); match; match = newline.exec(buffer)) {
      const line = buffer.slice(start, match.index);
      start = newline.lastIndex;
      if (!line) {
        const payload = data.join("\n");
        data = [];
        if (payload === "[DONE]") onDone?.();
        else if (payload) onEvent(payload);
      } else if (line === "data" || line.startsWith("data:")) {
        const value = line.slice(5);
        data.push(value.startsWith(" ") ? value.slice(1) : value);
      }
      skipLF = match[0] === "\r" && start === buffer.length;
    }
    buffer = buffer.slice(start);
  };
}

type ToolCallDelta = { id?: string; index?: number; function?: Partial<ToolCall["function"]> };

export type StreamDelta = { content: string; toolCalls: ToolCallDelta[]; finished: boolean };

export function readChatChunk(payload: string): StreamDelta {
  const delta: StreamDelta = { content: "", toolCalls: [], finished: false };
  let parsed: { choices?: { delta?: { content?: string; tool_calls?: ToolCallDelta[] }; finish_reason?: string | null }[] } | null;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return delta;
  }
  const choice = parsed?.choices?.[0];
  if (!choice) return delta;
  if (typeof choice.delta?.content === "string") delta.content = choice.delta.content;
  for (const call of choice.delta?.tool_calls ?? []) delta.toolCalls.push(call);
  delta.finished = Boolean(choice.finish_reason);
  return delta;
}

export function mergeToolCalls(accumulated: ToolCallDelta[], incoming: ToolCallDelta[]): ToolCallDelta[] {
  for (const call of incoming) {
    const previous = accumulated.find(item =>
      (call.id != null && item.id === call.id) || (call.index != null && item.index === call.index)
    ) ?? (call.id == null && call.index == null && accumulated.length === 1 ? accumulated[0] : undefined);
    if (!previous) {
      accumulated.push({ ...call, function: { ...call.function } });
      continue;
    }
    previous.id ??= call.id;
    previous.index ??= call.index;
    previous.function = {
      name: previous.function?.name || call.function?.name,
      arguments: (previous.function?.arguments ?? "") + (call.function?.arguments ?? ""),
    };
  }
  return accumulated;
}

export function finishToolCalls(calls: ToolCallDelta[]): ToolCall[] {
  return calls.map(call => {
    if (!call.id || !call.function?.name) throw new Error("The agent sent an incomplete tool call.");
    return { id: call.id, type: "function", function: { name: call.function.name, arguments: call.function.arguments ?? "" } };
  });
}

export function keepRecentTurns(history: AgentMessage[], limit: number): AgentMessage[] {
  const firstInBudget = history.findIndex((message, index) => message.role === "user" && index >= history.length - limit);
  if (firstInBudget >= 0) return history.slice(firstInBudget);
  for (let index = history.length - 1; index >= 0; index--) {
    if (history[index].role === "user") return history.slice(index);
  }
  return [];
}
