"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { CalendarPlus, Phone, X } from "lucide-react";
import { buildIcs, timeSlots, type DemoRequest } from "@/lib/demo-booking";
import styles from "@/app/showcase.module.css";

const topics = [
  "3D design & fabrication",
  "Engineering R&D",
  "Geospatial systems / digital twins",
  "Campus Atlas walkthrough",
  "Tactile maps",
  "Something else",
];

const emptyRequest: DemoRequest = { name: "", email: "", organization: "", topic: topics[0], date: "", time: "", notes: "" };

export default function BookDemoButton({ variant = "text" }: { variant?: "primary" | "text" }) {
  const [open, setOpen] = useState(false);
  const [request, setRequest] = useState<DemoRequest>(emptyRequest);
  const [submitted, setSubmitted] = useState<DemoRequest | null>(null);
  const [error, setError] = useState("");
  const firstFieldRef = useRef<HTMLInputElement>(null);
  const today = new Date().toISOString().slice(0, 10);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    firstFieldRef.current?.focus();
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = "";
    };
  }, [open]);

  function close() {
    setOpen(false);
    setSubmitted(null);
    setError("");
  }

  function update<K extends keyof DemoRequest>(key: K, value: DemoRequest[K]) {
    setRequest(current => ({ ...current, [key]: value }));
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!request.name.trim() || !request.email.trim() || !request.date || !request.time) {
      setError("Please fill in your name, email, preferred date and time.");
      return;
    }
    if (!/^\S+@\S+\.\S+$/.test(request.email.trim())) {
      setError("Please enter a valid email address.");
      return;
    }
    setError("");
    setSubmitted(request);
  }

  function downloadIcs() {
    if (!submitted) return;
    const blob = new Blob([buildIcs(submitted)], { type: "text/calendar;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "meshpotato-demo.ics";
    anchor.click();
    URL.revokeObjectURL(url);
  }

  function reset() {
    setSubmitted(null);
    setRequest(emptyRequest);
    setError("");
  }

  return (
    <>
      <button
        type="button"
        className={variant === "primary" ? styles.primaryLink : styles.textLink}
        onClick={() => setOpen(true)}
      >
        Book a demo <CalendarPlus size={16} aria-hidden="true" />
      </button>
      {open && (
        <div className={styles.demoOverlay} onClick={close}>
          <div
            className={styles.demoModal}
            role="dialog"
            aria-modal="true"
            aria-labelledby="demo-title"
            onClick={event => event.stopPropagation()}
          >
            <button type="button" className={styles.demoClose} onClick={close} aria-label="Close dialog">
              <X size={18} aria-hidden="true" />
            </button>
            {submitted ? (
              <div>
                <p className={styles.kicker}>Request ready</p>
                <h3 id="demo-title">Almost booked</h3>
                <ul className={styles.demoSummary}>
                  <li>{submitted.date} · {submitted.time} (Hong Kong time)</li>
                  <li>{submitted.topic}</li>
                  <li>{submitted.name}{submitted.organization ? ` · ${submitted.organization}` : ""}</li>
                  <li>{submitted.email}</li>
                  {submitted.notes && <li>{submitted.notes}</li>}
                </ul>
                <p className={styles.demoIntro}>Add the slot to your calendar, then reach out so we can confirm the meeting.</p>
                <div className={styles.demoActions}>
                  <button type="button" className={styles.primaryLink} onClick={downloadIcs}>
                    Add to calendar (.ics) <CalendarPlus size={16} aria-hidden="true" />
                  </button>
                  <a className={styles.textLink} href="tel:+85295165785"><Phone size={16} aria-hidden="true" /> +852 9516 5785</a>
                </div>
                <button type="button" className={styles.demoReset} onClick={reset}>Book another slot</button>
              </div>
            ) : (
              <form className={styles.demoForm} onSubmit={submit} noValidate>
                <p className={styles.kicker}>Book a demo</p>
                <h3 id="demo-title">Schedule a meeting</h3>
                <p className={styles.demoIntro}>Tell us what you would like to see and pick a slot in Hong Kong time (HKT).</p>
                <div className={styles.demoGrid}>
                  <label>
                    Name
                    <input ref={firstFieldRef} type="text" value={request.name} onChange={event => update("name", event.target.value)} required autoComplete="name" />
                  </label>
                  <label>
                    Email
                    <input type="email" value={request.email} onChange={event => update("email", event.target.value)} required autoComplete="email" />
                  </label>
                  <label>
                    Organisation (optional)
                    <input type="text" value={request.organization} onChange={event => update("organization", event.target.value)} autoComplete="organization" />
                  </label>
                  <label>
                    Topic
                    <select value={request.topic} onChange={event => update("topic", event.target.value)}>
                      {topics.map(topic => <option key={topic}>{topic}</option>)}
                    </select>
                  </label>
                  <label>
                    Preferred date
                    <input type="date" min={today} value={request.date} onChange={event => update("date", event.target.value)} required />
                  </label>
                  <label>
                    Preferred time (HKT)
                    <select value={request.time} onChange={event => update("time", event.target.value)} required>
                      <option value="">Select a time</option>
                      {timeSlots.map(slot => <option key={slot}>{slot}</option>)}
                    </select>
                  </label>
                </div>
                <label>
                  Notes (optional)
                  <textarea rows={3} value={request.notes} onChange={event => update("notes", event.target.value)} />
                </label>
                {error && <p className={styles.demoError} role="alert">{error}</p>}
                <div className={styles.demoActions}>
                  <button type="submit" className={styles.primaryLink}>
                    Request demo <CalendarPlus size={16} aria-hidden="true" />
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
    </>
  );
}
