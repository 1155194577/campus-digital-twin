"use client";

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Bot, CornerDownLeft, Download, LoaderCircle, Mic, MicOff, Printer, User } from "lucide-react";
import PrintViewer, { type PrintViewerModel } from "@/components/print-viewer";
import { assetUrl } from "@/lib/asset-url";
import { buildCampusSTL, printerBed } from "@/lib/campus-stl";
import type { PrintStats, PrintTerrain } from "@/lib/campus-stl";
import { decodeCampusTerrain } from "@/lib/campus-terrain";
import { helpReply, printerLine, resolveRequest } from "@/lib/printing-agent";
import { AGENT_ENDPOINT, agentRequest, createSseParser, finishToolCalls, keepRecentTurns, mergeToolCalls, readChatChunk } from "@/lib/agent-client";
import type { AgentMessage, StreamDelta } from "@/lib/agent-client";
import { executeTool, parseToolArguments } from "@/lib/agent-tools";
import type { ToolAttachment } from "@/lib/agent-tools";
import { VoiceBackendError, VoiceInput, cancelSpeech, checkVoiceAvailable, speak, transcribeSegment } from "@/lib/voice-client";
import type { VoiceSegment } from "@/lib/voice-client";
import type { Campus } from "@/lib/types";

type Attachment = { filename: string; url: string; stats: PrintStats; notes: string[]; colorExport: ToolAttachment["colorExport"] };
type Message = { id: number; from: "agent" | "user"; text: string; attachment?: Attachment };
type TerrainGrid = Awaited<ReturnType<typeof loadTerrain>>;

const GREETING_TEXT = "Hi! I am the meshPotato printing agent. Tell me which part of CUHK you want, then download a solid STL for the library’s Creality K1C or a 4-color 3MF for a multi-material printer.";

const QUICK_PROMPTS = [
  "Print New Asia College",
  "Print the area around University Station",
  "What can the K1C print?",
];
const SIZES = [80, 120, 160];
const MAX_ROUNDS = 4;
const HISTORY_LIMIT = 24;

const formatBytes = (bytes: number) => bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`;

function ColorDownload({ campus, attachment, registerUrl }: {
  campus: Campus;
  attachment: Attachment;
  registerUrl: (url: string) => boolean;
}) {
  const [working, setWorking] = useState(false);
  const [download, setDownload] = useState<{ url: string; filename: string } | null>(null);
  const [error, setError] = useState("");

  const exportColor = async () => {
    setWorking(true);
    setError("");
    try {
      const { buildCampus3MF } = await import("@/lib/campus-3mf");
      const { bounds, targetSize, terrain } = attachment.colorExport;
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      const { data, filename } = await buildCampus3MF(campus, bounds, {
        targetSize, terrain, filename: attachment.filename.replace(/\.stl$/i, "-4-color.3mf"),
      });
      const url = URL.createObjectURL(new Blob([data], { type: "model/3mf" }));
      if (!registerUrl(url)) return;
      setDownload({ url, filename });
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      link.click();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not build the 3MF.");
    } finally {
      setWorking(false);
    }
  };

  return (
    <>
      {download ? (
        <a className="pa-download pa-color-download" href={download.url} download={download.filename}>
          <Download size={14} aria-hidden="true" /> Download 4-color .3MF
        </a>
      ) : (
        <button type="button" className="pa-download pa-color-download" disabled={working} onClick={() => void exportColor()}>
          {working ? <LoaderCircle size={14} className="pa-spinner" aria-hidden="true" /> : <Download size={14} aria-hidden="true" />}
          {working ? "Building 3MF…" : "Download 4-color .3MF"}
        </button>
      )}
      {error && <p role="status">{error}</p>}
    </>
  );
}

export default function PrintingAgentPage() {
  const [messages, setMessages] = useState<Message[]>([{ id: 0, from: "agent", text: GREETING_TEXT }]);
  const [draft, setDraft] = useState("");
  const [campus, setCampus] = useState<Campus | null>(null);
  const [terrain, setTerrain] = useState<TerrainGrid | null>(null);
  const [targetSize, setTargetSize] = useState(120);
  const [busy, setBusy] = useState(false);
  const [voiceMode, setVoiceMode] = useState(false);
  const [listening, setListening] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [voiceStatus, setVoiceStatus] = useState<string | null>(null);
  const [viewerModel, setViewerModel] = useState<PrintViewerModel | null>(null);
  const transcriptRef = useRef<HTMLDivElement>(null);
  const historyRef = useRef<AgentMessage[]>([]);
  const nextId = useRef(1);
  const abortRef = useRef<AbortController | null>(null);
  const downloadUrls = useRef(new Set<string>());
  const voiceRef = useRef<VoiceInput | null>(null);
  const busyRef = useRef(false);
  const transcribingRef = useRef(false);
  const voiceStartingRef = useRef(false);
  const mountedRef = useRef(true);
  const asrAbortRef = useRef<AbortController | null>(null);
  const spokenUpToRef = useRef(1);
  const sendRef = useRef<(text: string, clearDraft?: boolean) => Promise<void>>(async () => {});

  useEffect(() => {
    const transcript = transcriptRef.current;
    if (transcript) transcript.scrollTop = transcript.scrollHeight;
  }, [messages]);

  useEffect(() => {
    mountedRef.current = true;
    const urls = downloadUrls.current;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      asrAbortRef.current?.abort();
      voiceRef.current?.stop();
      cancelSpeech();
      for (const url of urls) URL.revokeObjectURL(url);
      urls.clear();
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/data/cuhk.json", { signal: controller.signal })
      .then(response => {
        if (!response.ok) throw new Error("Campus data could not be loaded.");
        return response.json();
      })
      .then((data: Campus) => setCampus(data))
      .catch(() => {
        if (controller.signal.aborted) return;
        const id = nextId.current++;
        setMessages(current => [...current, { id, from: "agent", text: "The campus data could not be loaded. Please refresh and try again." }]);
      });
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

  const toAttachment = (model: ToolAttachment): Attachment => {
    const data = model.data.byteOffset === 0 && model.data.byteLength === model.data.buffer.byteLength
      ? model.data.buffer as ArrayBuffer
      : model.data.slice().buffer as ArrayBuffer;
    const url = URL.createObjectURL(new Blob([data], { type: "model/stl" }));
    downloadUrls.current.add(url);
    setViewerModel({ data, filename: model.filename });
    return { filename: model.filename, url, stats: model.stats, notes: model.notes, colorExport: model.colorExport };
  };

  const registerColorUrl = (url: string) => {
    if (!mountedRef.current) {
      URL.revokeObjectURL(url);
      return false;
    }
    downloadUrls.current.add(url);
    return true;
  };

  const localTurn = async (text: string, signal: AbortSignal) => {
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
      const model: ToolAttachment = {
        ...await buildCampusSTL(campus, request.bounds, { targetSize, terrain: grid, filename }),
        colorExport: { bounds: request.bounds, targetSize, terrain: grid },
      };
      if (signal.aborted) return;
      const attachment = toAttachment(model);
      appendAgentMessage(`${request.label} is ready: ${model.stats.buildings} buildings, ${model.stats.triangles.toLocaleString()} triangles, ${model.stats.width.toFixed(0)} × ${model.stats.depth.toFixed(0)} × ${model.stats.height.toFixed(0)} mm, ${formatBytes(model.stats.bytes)}. It fits the ${printerBed.width} × ${printerBed.depth} × ${printerBed.height} mm K1C plate and carries a solid 4 mm base for bed adhesion.${model.notes.length ? ` ${model.notes.join(" ")}` : ""}`, { attachment });
    } catch (error) {
      appendAgentMessage(error instanceof Error ? error.message : "Something went wrong while building the model.");
    }
  };

  const agentTurn = async (text: string, signal: AbortSignal, campus: Campus) => {
    let messageId: number | null = null;
    let streamed = "";
    let round = 0;
    let terrainRequest: Promise<PrintTerrain | null> | undefined;

    try {
      const history = keepRecentTurns(historyRef.current, HISTORY_LIMIT - 1);
      history.push({ role: "user", content: text });
      for (; round < MAX_ROUNDS; round++) {
        const response = await fetch(AGENT_ENDPOINT, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(agentRequest(history)),
          signal,
        });
        if (!response.ok || !response.body || !response.headers.get("content-type")?.startsWith("text/event-stream")) {
          await response.body?.cancel();
          throw new Error("The agent backend is unavailable.");
        }
        const decoder = new TextDecoder();
        const reader = response.body.getReader();
        const fragments: StreamDelta["toolCalls"] = [];
        let finished = false;
        const parser = createSseParser(payload => {
          const chunk = readChatChunk(payload);
          if (chunk.content) {
            streamed += chunk.content;
            if (messageId === null) messageId = appendAgentMessage(streamed);
            else patchAgentMessage(messageId, { text: streamed });
          }
          mergeToolCalls(fragments, chunk.toolCalls);
          finished ||= chunk.finished;
        }, () => {
          finished = true;
        });
        try {
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            parser(decoder.decode(value, { stream: true }));
          }
          parser(decoder.decode());
        } finally {
          await reader.cancel().catch(() => {});
        }

        if (!finished) throw new Error("The agent response ended early.");
        signal.throwIfAborted();
        const toolCalls = finishToolCalls(fragments);
        if (!toolCalls.length) {
          const reply = streamed.trim();
          if (!reply) throw new Error("The agent response was empty.");
          history.push({ role: "assistant", content: reply });
          historyRef.current = keepRecentTurns(history, HISTORY_LIMIT);
          return true;
        }

        history.push({ role: "assistant", content: streamed || null, tool_calls: toolCalls });
        streamed = "";
        messageId = null;
        for (const call of toolCalls) {
          const outcome = await executeTool(call.function.name, parseToolArguments(call.function.arguments), {
            campus, targetSize, terrain, ensureTerrain: () => terrainRequest ??= ensureTerrain(),
          }).catch(error => ({ content: JSON.stringify({ error: error instanceof Error ? error.message : "The tool failed." }), model: undefined }));
          signal.throwIfAborted();
          if (outcome.model) appendAgentMessage(`Built ${outcome.model.filename}.`, { attachment: toAttachment(outcome.model) });
          history.push({ role: "tool", tool_call_id: call.id, name: call.function.name, content: outcome.content });
        }
      }
      const reply = "I stopped after several tool rounds to stay on budget. Please ask again.";
      history.push({ role: "assistant", content: reply });
      historyRef.current = keepRecentTurns(history, HISTORY_LIMIT);
      appendAgentMessage(reply);
      return true;
    } catch {
      if (signal.aborted) return true;
      if (messageId !== null) {
        patchAgentMessage(messageId, { text: `${streamed.trim()}\n\n(The agent response may be incomplete.)` });
        return true;
      }
      if (round > 0) {
        appendAgentMessage("The agent could not finish its reply. Any models already built are still available above.");
        return true;
      }
      return false;
    }
  };

  const send = async (text: string, clearDraft = true) => {
    const trimmed = text.trim();
    if (!trimmed || abortRef.current) return;
    const id = nextId.current++;
    setMessages(current => [...current, { id, from: "user", text: trimmed }]);
    if (clearDraft) setDraft("");
    if (!campus) {
      appendAgentMessage("Give me a second — the campus data is still loading.");
      return;
    }
    setBusy(true);
    busyRef.current = true;
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const handled = await agentTurn(trimmed, controller.signal, campus);
      if (!handled) await localTurn(trimmed, controller.signal);
    } finally {
      setBusy(false);
      busyRef.current = false;
      abortRef.current = null;
    }
  };
  sendRef.current = send;

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    void send(draft);
  };

  useEffect(() => {
    voiceRef.current?.setCaptureEnabled(!busy && !speaking && !transcribing);
  }, [busy, speaking, transcribing]);

  useEffect(() => {
    if (!voiceMode) {
      cancelSpeech();
      setSpeaking(false);
      return;
    }
    if (busy) return;
    const pending = messages.filter(message => message.from === "agent" && message.id >= spokenUpToRef.current);
    if (!pending.length) return;
    spokenUpToRef.current = nextId.current;
    setSpeaking(true);
    speak(pending.map(message => message.text).join(" "), () => setSpeaking(false));
  }, [voiceMode, busy, messages]);

  const stopVoiceMode = () => {
    asrAbortRef.current?.abort();
    asrAbortRef.current = null;
    voiceRef.current?.stop();
    voiceRef.current = null;
    setVoiceMode(false);
    setListening(false);
  };

  const handleVoiceSegment = (segment: VoiceSegment) => {
    if (busyRef.current || transcribingRef.current) return;
    transcribingRef.current = true;
    setTranscribing(true);
    const controller = new AbortController();
    asrAbortRef.current = controller;
    void (async () => {
      try {
        const text = await transcribeSegment(segment, controller.signal);
        if (!mountedRef.current || controller.signal.aborted) return;
        setVoiceStatus(null);
        await sendRef.current(text, false);
      } catch (error) {
        if (controller.signal.aborted || !mountedRef.current) return;
        if (error instanceof VoiceBackendError && (error.status === 404 || error.status === 503)) {
          stopVoiceMode();
        }
        setVoiceStatus(error instanceof Error ? error.message : "Voice transcription failed.");
      } finally {
        if (asrAbortRef.current === controller) asrAbortRef.current = null;
        transcribingRef.current = false;
        if (mountedRef.current) setTranscribing(false);
      }
    })();
  };
  const onSegmentRef = useRef(handleVoiceSegment);
  onSegmentRef.current = handleVoiceSegment;

  const toggleVoice = async () => {
    if (voiceMode) {
      stopVoiceMode();
      setVoiceStatus(null);
      return;
    }
    if (voiceStartingRef.current) return;
    voiceStartingRef.current = true;
    try {
      await checkVoiceAvailable();
      if (!mountedRef.current) return;
      const input = new VoiceInput({
        onSegment: segment => onSegmentRef.current(segment),
        onSustainedSpeech: () => {
          cancelSpeech();
          setSpeaking(false);
        },
        onListeningChange: setListening,
        onError: error => setVoiceStatus(error.message),
      });
      await input.start();
      if (!mountedRef.current) {
        input.stop();
        return;
      }
      spokenUpToRef.current = nextId.current;
      voiceRef.current = input;
      setVoiceMode(true);
      setVoiceStatus(null);
    } catch (error) {
      if (mountedRef.current) {
        setVoiceStatus(error instanceof Error ? error.message : "Microphone access was denied.");
      }
    } finally {
      voiceStartingRef.current = false;
    }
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
                    <>
                      <div className="pa-downloads">
                        <a className="pa-download" href={message.attachment.url} download={message.attachment.filename}>
                          <Download size={14} aria-hidden="true" /> Download {message.attachment.filename}
                        </a>
                        {campus && <ColorDownload campus={campus} attachment={message.attachment} registerUrl={registerColorUrl} />}
                      </div>
                      <p className="pa-print-note">
                        The 3MF separates mapped buildings, roads and terrain, water, and green spaces. Some selections use fewer colors.
                        On the single-extruder K1C, pause at chosen layer heights to swap filament for horizontal color bands;
                        this cannot reproduce colors side by side on the same layer.
                        {!message.attachment.colorExport.terrain && " For a two-color flat STL, swap at the first layer above the 4 mm base."}
                      </p>
                    </>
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
            <button
              type="button"
              className={`pa-mic${voiceMode && listening ? " listening" : ""}`}
              onClick={() => void toggleVoice()}
              aria-pressed={voiceMode}
              aria-label={voiceMode ? "Stop voice input" : "Start voice input"}
              title={voiceMode ? "Stop voice input" : "Speak to the agent"}
            >
              {transcribing ? <LoaderCircle size={16} className="pa-spinner" aria-hidden="true" /> : voiceMode ? <Mic size={16} aria-hidden="true" /> : <MicOff size={16} aria-hidden="true" />}
            </button>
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
          {voiceStatus && <p className="pa-voice-status" role="status">{voiceStatus}</p>}
          <p className="pa-note">When the agent backend is configured, only the conversation text is sent to the language model through a proxy — the campus geometry and every STL file are built in your browser and never uploaded. Without the backend, the page falls back to on-device matching. With voice input on, each spoken segment is sent to the configured speech backend for transcription, and replies are read aloud in your browser.</p>
        </section>
        <section className="pa-viewer" aria-label="3D model preview">
          <PrintViewer model={viewerModel} />
        </section>
      </main>
    </div>
  );
}

async function loadTerrain(campus: Campus) {
  const response = await fetch(assetUrl(`/data/${campus.id}-terrain.bin`));
  if (!response.ok) return null;
  const grid = decodeCampusTerrain(campus.width, campus.depth, await response.arrayBuffer());
  return { ...grid, cellSize: 5 };
}
