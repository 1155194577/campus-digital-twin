"use client";

import { useEffect, useRef, useState } from "react";
import { Database, Play, Square, X } from "lucide-react";
import { assetUrl } from "@/lib/asset-url";
import { exampleQueries, pedestrianQuery, resultToCsv, runSelect, SQL_ROW_LIMIT } from "@/lib/campus-sql";
import { queryCampusSql } from "@/lib/sql-client";
import { pedestrianCampusIds } from "@/lib/pedestrian-graph";
import type { PedestrianGraphSnapshot } from "@/lib/pedestrian-graph";
import type { HkstpCompany, SqlQueryResult } from "@/lib/campus-sql";
import type { AccessibilityDevice } from "@/lib/campus-accessibility";
import type { BusStop } from "@/lib/campus-bus";
import type { FoodPlace } from "@/lib/campus-food";
import type { Campus } from "@/lib/types";

const DEFAULT_QUERY = exampleQueries[0].sql;

export default function SqlPortal({ campus, food, stops, devices, pedestrianGraph, pedestrianLoading, pedestrianLoadFailed, onClose }: {
  campus: Campus; food: FoodPlace[] | null; stops: BusStop[] | null; devices: AccessibilityDevice[] | null; onClose: () => void;
  pedestrianGraph?: PedestrianGraphSnapshot; pedestrianLoading: boolean; pedestrianLoadFailed: boolean;
}) {
  const [companiesMissing, setCompaniesMissing] = useState(false);
  const [usingLocal, setUsingLocal] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<SqlQueryResult | null>(null);
  const [sql, setSql] = useState(DEFAULT_QUERY);
  const [running, setRunning] = useState(false);
  const closeButton = useRef<HTMLButtonElement>(null);
  const sqlInput = useRef<HTMLTextAreaElement>(null);
  const overlay = useRef<HTMLDivElement>(null);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => {
    const focused = document.activeElement;
    closeButton.current?.focus();
    const keydown = (event: KeyboardEvent) => {
      if (event.key === "Escape") { onClose(); return; }
      if (event.key !== "Tab" || !overlay.current) return;
      const focusable = Array.from(overlay.current.querySelectorAll<HTMLElement>("button:not([disabled]), textarea, [tabindex]:not([tabindex='-1'])"));
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      const inside = active instanceof Node && overlay.current.contains(active);
      if (event.shiftKey && (!inside || active === first)) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && (!inside || active === last)) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", keydown);
    return () => {
      document.removeEventListener("keydown", keydown);
      if (focused instanceof HTMLElement) focused.focus();
    };
  }, [onClose]);
  useEffect(() => () => pending.current?.abort(), []);
  const canRun = !pedestrianLoading && !running;
  const hasPedestrian = usingLocal ? !!pedestrianGraph : pedestrianCampusIds.has(campus.id);
  const run = async (query: string) => {
    if (!canRun || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setRunning(true);
    setError(null);
    try {
      let result = await queryCampusSql(campus.id, query, controller.signal);
      controller.signal.throwIfAborted();
      setUsingLocal(!result);
      setCompaniesMissing(false);
      if (!result) {
        const companies = await loadCompanies(controller.signal);
        controller.signal.throwIfAborted();
        setCompaniesMissing(!companies);
        const db = await createCampusDb({ campus, food, stops, devices, companies, pedestrianGraph });
        try {
          controller.signal.throwIfAborted();
          result = runSelect(db, query);
        } finally {
          db.close();
        }
      }
      setResult(result);
      setSql(query);
    } catch (cause) {
      if (!controller.signal.aborted) {
        setResult(null);
        setError(cause instanceof Error ? cause.message : String(cause));
      }
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setRunning(false);
    }
  };
  const downloadCsv = () => {
    if (!result) return;
    const url = URL.createObjectURL(new Blob([resultToCsv(result)], { type: "text/csv" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "campus-query.csv";
    anchor.click();
    URL.revokeObjectURL(url);
  };
  return <div ref={overlay} className="sql-overlay" role="dialog" aria-modal="true" aria-label="SQL portal">
    <button ref={closeButton} className="icon-button sql-close" aria-label="Close SQL portal" onClick={onClose}><X size={18}/></button>
    <div className="sql-portal">
      <header className="sql-header">
        <h2><Database size={18} aria-hidden/>SQL portal</h2>
        <p>Query the campus snapshots with SQLite. Read-only: one SELECT or WITH statement per run. Tables: <code>campus</code>, <code>buildings</code>, <code>food_places</code>, <code>bus_stops</code>, <code>accessibility_devices</code>, <code>hkstp_companies</code>{hasPedestrian&&<>, <code>pedestrian_nodes</code>, <code>pedestrian_edges</code></>}.</p>
        {usingLocal&&<p role="status">Using the in-browser SQLite fallback.</p>}
        {usingLocal&&pedestrianLoadFailed&&<p role="status">The pedestrian network could not be loaded. Other tables are still available.</p>}
      </header>
      <div className="sql-chips" role="list" aria-label="Example queries">
        {(hasPedestrian?[...exampleQueries,pedestrianQuery]:exampleQueries).map(query => <button key={query.label} role="listitem" type="button" className="sql-chip" disabled={!canRun} onClick={() => run(query.sql)}>{query.label}</button>)}
      </div>
      <textarea
        ref={sqlInput}
        className="sql-editor"
        value={sql}
        spellCheck={false}
        aria-label="SQL query"
        onChange={event => setSql(event.target.value)}
        onKeyDown={event => { if ((event.metaKey || event.ctrlKey) && event.key === "Enter") { event.preventDefault(); run(sql); } }}
      />
      <div className="sql-actions">
        <button className="primary-button" type="button" disabled={!canRun} onClick={() => run(sql)}>
          {running ? <Square size={14}/> : <Play size={14}/>}{running ? "Running…" : pedestrianLoading ? "Loading data…" : "Run query"}
        </button>
        <span className="sql-hint">⌘/Ctrl + Enter to run</span>
        {result && <button className="secondary-button" type="button" onClick={downloadCsv}>Download CSV</button>}
      </div>
      {companiesMissing && <p className="sql-error" role="alert">The HKSTP company directory could not be loaded. Other campus tables are still available.</p>}
      {error && <p className="sql-error" role="alert">{error}</p>}
      {result && <div className="sql-results" tabIndex={0} aria-label="Query results">
        <p className="sql-meta">{result.truncated ? `Showing first ${SQL_ROW_LIMIT} rows` : `${result.rowCount} row${result.rowCount === 1 ? "" : "s"}`} in {result.ms.toFixed(0)} ms</p>
        {result.columns.length > 0 && <table>
          <thead><tr>{result.columns.map((column, index) => <th key={index}>{column}</th>)}</tr></thead>
          <tbody>{result.rows.map((row, rowIndex) => <tr key={rowIndex}>{row.map((value, columnIndex) => <td key={columnIndex}>{value ?? ""}</td>)}</tr>)}</tbody>
        </table>}
      </div>}
    </div>
  </div>;
}

function createCampusDb(input: Parameters<typeof import("@/lib/campus-sql").createCampusDb>[0]) {
  return import("@/lib/campus-sql").then(module => module.createCampusDb(input));
}

async function loadCompanies(signal: AbortSignal) {
  try {
    const response = await fetch(assetUrl("/data/hkstp-companies.json"), { signal });
    if (!response.ok) return null;
    const snapshot: { companies?: HkstpCompany[] } = await response.json();
    return Array.isArray(snapshot.companies) ? snapshot.companies : null;
  } catch {
    return null;
  }
}
