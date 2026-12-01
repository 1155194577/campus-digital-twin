"use client";

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Bot, CornerDownLeft, Download, LoaderCircle, Printer, User } from "lucide-react";
import { buildCampusSTL, printerBed } from "@/lib/campus-stl";
import type { PrintStats, PrintTerrain } from "@/lib/campus-stl";
import { decodeCampusTerrain } from "@/lib/campus-terrain";
import { helpReply, printerLine, resolveRequest } from "@/lib/printing-agent";
import { AGENT_ENDPOINT, agentRequest, createSseParser, mergeToolCalls, readChatChunk } from "@/lib/agent-client";
import type { AgentMessage, ToolCall } from "@/lib/agent-client";
import { executeTool, parseToolArguments } from "@/lib/agent-tools";
import type { ToolAttachment } from "@/lib/agent-tools";
import PrintViewer from "@/components/print-viewer";
import type { PrintViewerModel } from "@/components/print-viewer";
import type { Campus } from "@/lib/types";

type Attachment = { filename: string; url: string; stats: PrintStats; notes: string[] };
type Message = { id: number; from: "agent" | "user"; text: string; attachment?: Attachment; streaming?: boolean };
type TerrainGrid = Awaited<ReturnType<typeof loadTerrain>>;

const GREETING_TEXT = "Hi! I am the meshPotato printing agent. Tell me which part of the CUHK campus you want and I will build a solid STL you can hand to a print shop or run on the Creality K1C in the University Library.";

const QUICK_PROMPTS = [
  "Print New Asia College",
  "Print the area around University Station",
  "What can the K1C print?",
];
const SIZES = [80, 120, 160];
const MAX_ROUNDS = 4;
const HISTORY_LIMIT = 24;

const formatBytes = (bytes: number) => bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`;

export default function PrintingAgentPage() {
  const [messages, setMessages] = useState<Message[]>([{ id: 0, from: "agent", text: GREETING_TEXT }]);
  const [draft, setDraft] = useState("");
  const [campus, setCampus] = useState<Campus | null>(null);
  const [terrain, setTerrain] = useState<TerrainGrid | null>(null);
  const [targetSize, setTargetSize] = useState(120);
  const [busy, setBusy] = useState(false);
  const [viewerModel, setViewerModel] = useState<PrintViewerModel | null>(null);
  const transcriptRef = useRef<HTMLDivElement>(null);
  const historyRef = useRef<AgentMessage[]>([]);
  const nextId = useRef(1);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const transcript = transcriptRef.current;
    if (transcript) transcript.scrollTop = transcript.scrollHeight;
  }, [messages]);

  useEffect(() => () => abortRef.current?.abort(), []);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/data/cuhk.json", { signal: controller.signal })
      .then(response => {
        if (!response.ok) throw new Error("Campus data could not be loaded.");
        return response.json();
      })
      .then((data: Campus) => setCampus(data))
      .catch(() => setMessages(current => [...current, { id: nextId.current++, from: "agent", text: "The campus data could not be loaded. Please refresh and try again." }]));
    return () => controller.abort();
  }, []);

  const ensureTerrain = useCallback(async (): Promise<PrintTerrain | null> => {
    if (!campus) return null;
    if (terrain) return terrain;
    const grid = await loadTerrain(campus);
    setTerrain(grid);
    return grid;
  }, [campus, terrain]);

  const appendAgentMessage = (text: string, extra: Partial<Message> = {}) => {
    const id = nextId.current++;
    setMessages(current => [...current, { id, from: "agent", text, ...extra }]);
    return id;
  };
  const patchAgentMessage = (id: number, patch: Partial<Message>) => {
    setMessages(current => current.map(message => message.id === id ? { ...message, ...patch } : message));
  };

  const toAttachment = (built: ToolAttachment): Attachment => {
    setViewerModel({ data: built.data, filename: built.filename });
    return {
      filename: built.filename,
      url: URL.createObjectURL(new Blob([built.data.buffer as ArrayBuffer], { type: "model/stl" })),
      stats: built.stats,
      notes: built.notes,
    };
  };

  const localTurn = async (text: string) => {
    if (!campus) return;
    if (/\bk1c\b|printer|打印機|印表機/i.test(text) && !resolveRequest(text, campus)) {
      appendAgentMessage(`${printerLine} ${helpReply()}`);
      return;
    }
    const request = resolveRequest(text, campus);
    if (!request) {
      appendAgentMessage(helpReply());
      return;
    }
    appendAgentMessage(`Found ${request.label} (${request.summary}). Building the mesh…`);
    try {
      const grid = terrain ?? await ensureTerrain();
      await new Promise(resolve => setTimeout(resolve, 30));
      const filename = `cuhk-${request.label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${targetSize}mm.stl`;
      const model = buildCampusSTL(campus, request.bounds, { targetSize, terrain: grid, filename });
      const attachment: Attachment = {
        filename,
        url: URL.createObjectURL(new Blob([model.data.buffer as ArrayBuffer], { type: "model/stl" })),
        stats: model.stats,
        notes: model.notes,
      };
      setViewerModel({ data: model.data, filename });
      appendAgentMessage(`${request.label} is ready: ${model.stats.buildings} buildings, ${model.stats.triangles.toLocaleString()} triangles, ${model.stats.width.toFixed(0)} × ${model.stats.depth.toFixed(0)} × ${model.stats.height.toFixed(0)} mm, ${formatBytes(model.stats.bytes)}. It fits the ${printerBed.width} × ${printerBed.depth} × ${printerBed.height} mm K1C plate and carries a solid 4 mm base for bed adhesion.${model.notes.length ? ` ${model.notes.join(" ")}` : ""}`, { attachment });
    } catch (error) {
      appendAgentMessage(error instanceof Error ? error.message : "Something went wrong while building the model.");
    }
  };

  const agentTurn = async (text: string, controller: AbortController) => {
    const history = historyRef.current;
    history.push({ role: "user", content: text });
    while (history.length > HISTORY_LIMIT && history[0].role !== "user") history.shift();
    if (history.length > HISTORY_LIMIT) history.splice(0, 2);

    let messageId: number | null = null;
    let streamed = "";
    let attachment: Attachment | undefined;
    const note = (suffix: string) => streamed ? `${streamed.trim()}${suffix}` : null;

    try {
      for (let round = 0; round < MAX_ROUNDS; round++) {
        const response = await fetch(AGENT_ENDPOINT, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(agentRequest(history)),
          signal: controller.signal,
        });
        if (!response.ok || !response.body) {
          if (round > 0 && streamed) {
            appendAgentMessage(note("\n\n(The agent backend became unavailable; the answer above may be incomplete.)") ?? "The agent backend became unavailable.", { attachment });
            history.push({ role: "assistant", content: streamed });
            return true;
          }
          return false;
        }
        const decoder = new TextDecoder();
        const reader = response.body.getReader();
        const toolCalls: ToolCall[] = [];
        const parser = createSseParser(payload => {
          const chunk = readChatChunk(payload);
          if (chunk.content) {
            streamed += chunk.content;
            if (messageId === null) messageId = appendAgentMessage(streamed, { streaming: true });
            else patchAgentMessage(messageId, { text: streamed });
          }
          if (chunk.toolCalls.length) mergeToolCalls(toolCalls, chunk.toolCalls);
        });
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          parser(decoder.decode(value, { stream: true }));
        }
        parser(decoder.decode());

        if (!toolCalls.length) {
          const reply = streamed.trim() || "I could not produce a reply — try rephrasing the request.";
          if (messageId === null) messageId = appendAgentMessage(reply, { attachment });
          else patchAgentMessage(messageId, { text: reply, streaming: false, attachment });
          history.push({ role: "assistant", content: streamed });
          return true;
        }

        history.push({ role: "assistant", content: streamed || null, tool_calls: toolCalls });
        streamed = "";
        messageId = null;
        for (const call of toolCalls) {
          const outcome = await executeTool(call.function.name, parseToolArguments(call.function.arguments), { campus: campus!, targetSize, terrain, ensureTerrain });
          if (outcome.model) {
            attachment = toAttachment(outcome.model);
            messageId = appendAgentMessage(`Built ${outcome.model.filename}.`, { attachment });
          }
          history.push({ role: "tool", tool_call_id: call.id, name: call.function.name, content: outcome.content });
        }
      }
      appendAgentMessage("I stopped after several tool rounds to stay on budget. Please ask again.", { attachment });
      return true;
    } catch (error) {
      if ((error as Error).name === "AbortError") return true;
      if (streamed) {
        appendAgentMessage(note("\n\n(The connection dropped; the answer above may be incomplete.)") ?? "The connection dropped.", { attachment });
        return true;
      }
      return false;
    }
  };

  const send = async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || busy) return;
    setMessages(current => [...current, { id: nextId.current++, from: "user", text: trimmed }]);
    setDraft("");
    if (!campus) {
      appendAgentMessage("Give me a second — the campus data is still loading.");
      return;
    }
    setBusy(true);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const handled = await agentTurn(trimmed, controller);
      if (!handled) await localTurn(trimmed);
    } finally {
      setBusy(false);
      abortRef.current = null;
    }
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    void send(draft);
  };

  return (
    <div className="pa-page">
      <header className="pa-header">
        <Link className="pa-home" href="/">← meshPotato</Link>
        <div className="pa-title">
          <h1><Printer size={20} aria-hidden="true" /> Printing agent</h1>
          <p>Campus 3D printing concierge · Creality K1C · CUHK Library · builds real STL files in your browser</p>
        </div>
      </header>
      <main className="pa-main">
        <section className="pa-panel" aria-label="Printing agent chat">
        <div className="pa-transcript" ref={transcriptRef} tabIndex={0} role="log" aria-live="polite" aria-label="Conversation">
          {messages.map(message => (
            <div className={`pa-row pa-${message.from}`} key={message.id}>
              <span className="pa-avatar" aria-hidden="true">{message.from === "agent" ? <Bot size={16} /> : <User size={16} />}</span>
              <div className="pa-bubble">
                <p>{message.text}</p>
                {message.attachment && (
                  <a className="pa-download" href={message.attachment.url} download={message.attachment.filename}>
                    <Download size={14} aria-hidden="true" /> Download {message.attachment.filename}
                  </a>
                )}
              </div>
            </div>
          ))}
        </div>
        <div className="pa-chips" role="group" aria-label="Quick prompts">
          {QUICK_PROMPTS.map(prompt => (
            <button key={prompt} type="button" onClick={() => void send(prompt)}>{prompt}</button>
          ))}
          <span className="pa-sizes" role="group" aria-label="Model size">
            {SIZES.map(size => (
              <button key={size} type="button" className={size === targetSize ? "selected" : ""} aria-pressed={size === targetSize} onClick={() => setTargetSize(size)}>{size} mm</button>
            ))}
          </span>
        </div>
        <form className="pa-composer" onSubmit={onSubmit}>
          <input
            value={draft}
            onChange={event => setDraft(event.target.value)}
            placeholder="Which part of campus do you want to print?"
            aria-label="Message the printing agent"
          />
          <button type="submit" disabled={busy || !campus} aria-label="Send">
            {busy ? <LoaderCircle size={16} className="pa-spinner" aria-hidden="true" /> : <CornerDownLeft size={16} aria-hidden="true" />} Send
          </button>
        </form>
        <p className="pa-note">When the agent backend is configured, only the conversation text is sent to the language model through a proxy — the campus geometry and every STL file are built in your browser and never uploaded. Without the backend, the page falls back to on-device matching.</p>
        </section>
        <section className="pa-viewer" aria-label="3D model preview">
          <PrintViewer model={viewerModel} caption={viewerModel ? `${viewerModel.filename} · drag to rotate · scroll to zoom · right-drag to pan` : undefined} />
        </section>
      </main>
    </div>
  );
}

async function loadTerrain(campus: Campus) {
  const response = await fetch(`/data/${campus.id}-terrain.bin`);
  if (!response.ok) return null;
  const grid = decodeCampusTerrain(campus.width, campus.depth, await response.arrayBuffer());
  return { ...grid, cellSize: 5 };
}
