"use client";

import { FormEvent, useRef, useState } from "react";
import Link from "next/link";
import { Bot, CornerDownLeft, Printer, User } from "lucide-react";

type Message = { from: "agent" | "user"; text: string };

const GREETING: Message = {
  from: "agent",
  text: "Hi! I am the meshPotato printing agent. Tell me which part of the CUHK campus you would like to 3D print and I will prepare a printable file for the Creality K1C in the University Library. This preview answers with scripted replies only.",
};

const QUICK_PROMPTS = [
  "Print New Asia College",
  "Print the area around University Station",
  "What can the K1C print?",
];

const PRINTER_LINE = "The Creality K1C in the CUHK Library has a 220 × 220 × 250 mm build plate, so campus models are resized and checked for printable detail before printing.";

const replyFor = (text: string): string => {
  const prompt = text.toLowerCase();
  if (prompt.includes("k1c") || prompt.includes("printer")) {
    return PRINTER_LINE;
  }
  if (prompt.includes("station") || prompt.includes("mtr")) {
    return "University Station area noted. The full agent will draw the bounds around the station, resize them to the K1C plate and hand you a ready-to-slice STL.";
  }
  if (prompt.includes("new asia") || prompt.includes("college") || prompt.includes("書院") || prompt.includes("新亞")) {
    return "New Asia College noted. The full agent will outline the college, keep hostels and landmarks recognizable, resize the model for the K1C and hand you a ready-to-slice STL.";
  }
  return `Got it: "${text}". ${PRINTER_LINE} The full agent is on its way — this preview only logs your request.`;
};

export default function PrintingAgentPage() {
  const [messages, setMessages] = useState<Message[]>([GREETING]);
  const [draft, setDraft] = useState("");
  const transcriptRef = useRef<HTMLDivElement>(null);

  const send = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    setMessages(current => [...current, { from: "user", text: trimmed }, { from: "agent", text: replyFor(trimmed) }]);
    setDraft("");
    requestAnimationFrame(() => transcriptRef.current?.scrollTo({ top: transcriptRef.current.scrollHeight, behavior: "smooth" }));
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    send(draft);
  };

  return (
    <div className="pa-page">
      <header className="pa-header">
        <Link className="pa-home" href="/">← meshPotato</Link>
        <div className="pa-title">
          <h1><Printer size={20} aria-hidden="true" /> Printing agent</h1>
          <p>Campus 3D printing concierge · Creality K1C · CUHK Library · preview</p>
        </div>
      </header>
      <main className="pa-panel" aria-label="Printing agent chat">
        <div className="pa-transcript" ref={transcriptRef} aria-live="polite" aria-label="Conversation">
          {messages.map((message, index) => (
            <div className={`pa-row pa-${message.from}`} key={index}>
              <span className="pa-avatar" aria-hidden="true">{message.from === "agent" ? <Bot size={16} /> : <User size={16} />}</span>
              <p>{message.text}</p>
            </div>
          ))}
        </div>
        <div className="pa-chips" role="group" aria-label="Quick prompts">
          {QUICK_PROMPTS.map(prompt => (
            <button key={prompt} type="button" onClick={() => send(prompt)}>{prompt}</button>
          ))}
        </div>
        <form className="pa-composer" onSubmit={onSubmit}>
          <input
            value={draft}
            onChange={event => setDraft(event.target.value)}
            placeholder="Which part of campus do you want to print?"
            aria-label="Message the printing agent"
          />
          <button type="submit" aria-label="Send">
            <CornerDownLeft size={16} aria-hidden="true" /> Send
          </button>
        </form>
      </main>
    </div>
  );
}
