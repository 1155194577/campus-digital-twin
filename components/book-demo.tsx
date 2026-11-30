"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { CalendarPlus, Phone, X } from "lucide-react";
import { buildIcs, hongKongDate, isUpcomingSlot, timeSlots, type DemoRequest } from "@/lib/demo-booking";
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
  const [today, setToday] = useState("");
  const open = today !== "";
  const [request, setRequest] = useState<DemoRequest>(emptyRequest);
  const [submitted, setSubmitted] = useState<DemoRequest & { calendar: string } | null>(null);
  const [error, setError] = useState("");
  const titleId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const firstFieldRef = useRef<HTMLInputElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const confirmationRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog) return;
    const trigger = triggerRef.current;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    dialog.showModal();
    return () => {
      dialog.close();
      document.body.style.overflow = previousOverflow;
      trigger?.focus({ preventScroll: true });
    };
  }, [open]);

  useEffect(() => {
    if (open) (submitted ? confirmationRef.current : firstFieldRef.current)?.focus();
  }, [open, submitted]);

  function close() {
    setToday("");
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
    if (emailRef.current?.validity.typeMismatch || !/^\S+@\S+\.\S+$/.test(request.email.trim())) {
      setError("Please enter a valid email address.");
      return;
    }
    const now = new Date();
    if (!isUpcomingSlot(request.date, request.time, now)) {
      setToday(hongKongDate(now));
      setError("Please select a future date and time in Hong Kong.");
      return;
    }
    setError("");
    setSubmitted({ ...request, calendar: buildIcs(request, now) });
  }

  function downloadIcs() {
    if (!submitted) return;
    const blob = new Blob([submitted.calendar], { type: "text/calendar;charset=utf-8" });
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
        ref={triggerRef}
        type="button"
        className={variant === "primary" ? styles.primaryLink : styles.textLink}
        aria-haspopup="dialog"
        onClick={() => setToday(hongKongDate())}
      >
        Book a demo <CalendarPlus size={16} aria-hidden="true" />
      </button>
      {open && (
        <dialog
          ref={dialogRef}
          className={styles.demoModal}
          aria-labelledby={titleId}
          onCancel={event => {
            event.preventDefault();
            close();
          }}
          onClick={event => {
            if (event.target !== event.currentTarget) return;
            const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect();
            if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) close();
          }}
        >
          <button type="button" className={styles.demoClose} onClick={close} aria-label="Close dialog">
            <X size={18} aria-hidden="true" />
          </button>
          {submitted ? (
            <div>
              <p className={styles.kicker}>Request ready</p>
              <h3 id={titleId} ref={confirmationRef} tabIndex={-1}>Almost booked</h3>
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
              <h3 id={titleId}>Schedule a meeting</h3>
              <p className={styles.demoIntro}>Tell us what you would like to see and pick a slot in Hong Kong time (HKT).</p>
              <div className={styles.demoGrid}>
                <label>
                  Name
                  <input ref={firstFieldRef} type="text" value={request.name} onChange={event => update("name", event.target.value)} required autoComplete="name" />
                </label>
                <label>
                  Email
                  <input ref={emailRef} type="email" value={request.email} onChange={event => update("email", event.target.value)} required autoComplete="email" />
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
        </dialog>
      )}
    </>
  );
}
