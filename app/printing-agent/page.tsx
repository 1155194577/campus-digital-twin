"use client";

import { FormEvent, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Bot, CornerDownLeft, Download, LoaderCircle, Printer, User } from "lucide-react";
import { buildCampusSTL, printerBed } from "@/lib/campus-stl";
import type { PrintStats } from "@/lib/campus-stl";
import { decodeCampusTerrain } from "@/lib/campus-terrain";
import { helpReply, printerLine, resolveRequest } from "@/lib/printing-agent";
import type { Campus } from "@/lib/types";

type PrintAttachment = { filename: string; url: string; stats: PrintStats; notes: string[] };
type Message = { from: "agent" | "user"; text: string; attachment?: PrintAttachment };
type TerrainGrid = Awaited<ReturnType<typeof loadTerrain>>;

const GREETING: Message = {
  from: "agent",
  text: "Hi! I am the meshPotato printing agent. Tell me which part of the CUHK campus you want and I will build a solid STL you can hand to a print shop or run on the Creality K1C in the University Library.",
};

const QUICK_PROMPTS = [
  "Print New Asia College",
  "Print the area around University Station",
  "What can the K1C print?",
];
const SIZES = [80, 120, 160];

const formatBytes = (bytes: number) => bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`;

export default function PrintingAgentPage() {
  const [messages, setMessages] = useState<Message[]>([GREETING]);
  const [draft, setDraft] = useState("");
  const [campus, setCampus] = useState<Campus | null>(null);
  const [terrain, setTerrain] = useState<TerrainGrid | null>(null);
  const [targetSize, setTargetSize] = useState(120);
  const [busy, setBusy] = useState(false);
  const transcriptRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const transcript = transcriptRef.current;
    if (transcript) transcript.scrollTop = transcript.scrollHeight;
  }, [messages]);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/data/cuhk.json", { signal: controller.signal })
      .then(response => {
        if (!response.ok) throw new Error("Campus data could not be loaded.");
        return response.json();
      })
      .then((data: Campus) => setCampus(data))
      .catch(() => setMessages(current => [...current, { from: "agent", text: "The campus data could not be loaded. Please refresh and try again." }]));
    return () => controller.abort();
  }, []);

  const send = async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || busy) return;
    setMessages(current => [...current, { from: "user", text: trimmed }]);
    setDraft("");
    if (!campus) {
      setMessages(current => [...current, { from: "agent", text: "Give me a second — the campus data is still loading." }]);
      return;
    }
    if (/\bk1c\b|printer|打印機|印表機/i.test(trimmed) && !resolveRequest(trimmed, campus)) {
      setMessages(current => [...current, { from: "agent", text: `${printerLine} ${helpReply()}` }]);
      return;
    }
    const request = resolveRequest(trimmed, campus);
    if (!request) {
      setMessages(current => [...current, { from: "agent", text: helpReply() }]);
      return;
    }
    setBusy(true);
    setMessages(current => [...current, { from: "agent", text: `Found ${request.label} (${request.summary}). Building the mesh…` }]);
    try {
      const grid = terrain ?? await loadTerrain(campus);
      if (!terrain) setTerrain(grid);
      await new Promise(resolve => setTimeout(resolve, 30));
      const filename = `cuhk-${request.label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${targetSize}mm.stl`;
      const model = await buildCampusSTL(campus, request.bounds, { targetSize, terrain: grid, filename });
      const url = URL.createObjectURL(new Blob([model.data.buffer as ArrayBuffer], { type: "model/stl" }));
      const { stats, notes } = model;
      setMessages(current => [...current, {
        from: "agent",
        text: `${request.label} is ready: ${stats.buildings} buildings, ${stats.triangles.toLocaleString()} triangles, ${stats.width.toFixed(0)} × ${stats.depth.toFixed(0)} × ${stats.height.toFixed(0)} mm, ${formatBytes(stats.bytes)}. It fits the ${printerBed.width} × ${printerBed.depth} × ${printerBed.height} mm K1C plate and carries a solid 4 mm base for bed adhesion.${notes.length ? ` ${notes.join(" ")}` : ""}`,
        attachment: { filename, url, stats, notes },
      }]);
    } catch (error) {
      setMessages(current => [...current, { from: "agent", text: error instanceof Error ? error.message : "Something went wrong while building the model." }]);
    } finally {
      setBusy(false);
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
      <main className="pa-panel" aria-label="Printing agent chat">
        <div className="pa-transcript" ref={transcriptRef} tabIndex={0} role="log" aria-live="polite" aria-label="Conversation">
          {messages.map((message, index) => (
            <div className={`pa-row pa-${message.from}`} key={index}>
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
