"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { CalendarPlus, Phone, X } from "lucide-react";
import { buildIcs, hongKongDate, isUpcomingSlot, timeSlots, type DemoRequest } from "@/lib/demo-booking";
import type { LandingLanguage } from "@/lib/landing-language";
import type en from "@/app/i18n/en.json";
import styles from "@/app/showcase.module.css";

type DemoCopy = typeof en.demo;
type DemoTopic = keyof DemoCopy["topics"];
type BookingRequest = DemoRequest & { topic: DemoTopic };

const emptyRequest: BookingRequest = { name: "", email: "", organization: "", topic: "fabrication", date: "", time: "", notes: "" };

export default function BookDemoButton({ variant = "text", copy, language }: { variant?: "primary" | "text"; copy: DemoCopy; language: LandingLanguage }) {
  const [today, setToday] = useState("");
  const open = today !== "";
  const [request, setRequest] = useState<BookingRequest>(emptyRequest);
  const [submitted, setSubmitted] = useState<BookingRequest & { calendar: string } | null>(null);
  const [error, setError] = useState<keyof DemoCopy["errors"] | null>(null);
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
    setError(null);
  }

  function update<K extends keyof BookingRequest>(key: K, value: BookingRequest[K]) {
    setRequest(current => ({ ...current, [key]: value }));
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!request.name.trim() || !request.email.trim() || !request.date || !request.time) {
      setError("required");
      return;
    }
    if (emailRef.current?.validity.typeMismatch || !/^\S+@\S+\.\S+$/.test(request.email.trim())) {
      setError("invalidEmail");
      return;
    }
    const now = new Date();
    if (!isUpcomingSlot(request.date, request.time, now)) {
      setToday(hongKongDate(now));
      setError("futureSlot");
      return;
    }
    setError(null);
    setSubmitted({ ...request, calendar: buildIcs({ ...request, topic: copy.topics[request.topic] }, now, language) });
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
    setError(null);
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
        {copy.book} <CalendarPlus size={16} aria-hidden="true" />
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
          <button type="button" className={styles.demoClose} onClick={close} aria-label={copy.close}>
            <X size={18} aria-hidden="true" />
          </button>
          {submitted ? (
            <div>
              <p className={styles.kicker}>{copy.confirmation.kicker}</p>
              <h3 id={titleId} ref={confirmationRef} tabIndex={-1}>{copy.confirmation.title}</h3>
              <ul className={styles.demoSummary}>
                <li>{submitted.date} · {submitted.time} ({copy.confirmation.timeZone})</li>
                <li>{copy.topics[submitted.topic]}</li>
                <li>{submitted.name}{submitted.organization ? ` · ${submitted.organization}` : ""}</li>
                <li>{submitted.email}</li>
                {submitted.notes && <li>{submitted.notes}</li>}
              </ul>
              <p className={styles.demoIntro}>{copy.confirmation.intro}</p>
              <div className={styles.demoActions}>
                <button type="button" className={styles.primaryLink} onClick={downloadIcs}>
                  {copy.confirmation.calendar} <CalendarPlus size={16} aria-hidden="true" />
                </button>
                <a className={styles.textLink} href="tel:+85295165785"><Phone size={16} aria-hidden="true" /> +852 9516 5785</a>
              </div>
              <button type="button" className={styles.demoReset} onClick={reset}>{copy.confirmation.reset}</button>
            </div>
          ) : (
            <form className={styles.demoForm} onSubmit={submit} noValidate>
              <p className={styles.kicker}>{copy.book}</p>
              <h3 id={titleId}>{copy.title}</h3>
              <p className={styles.demoIntro}>{copy.intro}</p>
              <div className={styles.demoGrid}>
                <label>
                  {copy.name}
                  <input ref={firstFieldRef} type="text" value={request.name} onChange={event => update("name", event.target.value)} required autoComplete="name" />
                </label>
                <label>
                  {copy.email}
                  <input ref={emailRef} type="email" value={request.email} onChange={event => update("email", event.target.value)} required autoComplete="email" />
                </label>
                <label>
                  {copy.organization}
                  <input type="text" value={request.organization} onChange={event => update("organization", event.target.value)} autoComplete="organization" />
                </label>
                <label>
                  {copy.topic}
                  <select value={request.topic} onChange={event => update("topic", event.target.value as DemoTopic)}>
                    {Object.entries(copy.topics).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </select>
                </label>
                <label>
                  {copy.date}
                  <input type="date" min={today} value={request.date} onChange={event => update("date", event.target.value)} required />
                </label>
                <label>
                  {copy.time}
                  <select value={request.time} onChange={event => update("time", event.target.value)} required>
                    <option value="">{copy.selectTime}</option>
                    {timeSlots.map(slot => <option key={slot}>{slot}</option>)}
                  </select>
                </label>
              </div>
              <label>
                {copy.notes}
                <textarea rows={3} value={request.notes} onChange={event => update("notes", event.target.value)} />
              </label>
              {error && <p className={styles.demoError} role="alert">{copy.errors[error]}</p>}
              <div className={styles.demoActions}>
                <button type="submit" className={styles.primaryLink}>
                  {copy.request} <CalendarPlus size={16} aria-hidden="true" />
                </button>
              </div>
            </form>
          )}
        </dialog>
      )}
    </>
  );
}
