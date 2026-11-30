"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { DoorOpen, X } from "lucide-react";
import { defaultFloorId, floorPlan, indoorCategory, loadIndoorVenues, ringsToPath } from "@/lib/campus-indoor";
import type { IndoorVenue } from "@/lib/campus-indoor";

export default function IndoorPlan({ onClose }: { onClose: () => void }) {
  const [venues, setVenues] = useState<IndoorVenue[] | null>(null);
  const [error, setError] = useState("");
  const [venueId, setVenueId] = useState("");
  const [floorId, setFloorId] = useState("");
  const closeButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const focused = document.activeElement;
    closeButton.current?.focus();
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("keydown", escape);
      if (focused instanceof HTMLElement) focused.focus();
    };
  }, [onClose]);
  useEffect(() => {
    const controller = new AbortController();
    loadIndoorVenues("cuhk", controller.signal)
      .then(loaded => {
        if (!loaded) { setError("No indoor plans are available for this campus."); return; }
        setVenues(loaded);
        setVenueId(loaded[0].id);
        setFloorId(defaultFloorId(loaded[0]));
      })
      .catch(cause => { if (!controller.signal.aborted) setError(String(cause instanceof Error ? cause.message : cause)); });
    return () => controller.abort();
  }, []);
  const venue = useMemo(() => venues?.find(entry => entry.id === venueId) ?? null, [venues, venueId]);
  useEffect(() => { if (venue && !venue.floors.some(floor => floor.id === floorId)) setFloorId(defaultFloorId(venue)); }, [venue, floorId]);
  const plan = useMemo(() => (venue && floorId ? floorPlan(venue, floorId) : null), [venue, floorId]);
  const legend = useMemo(() => {
    if (!plan) return [];
    const counts = new Map<string, { count: number; color: string }>();
    for (const shape of [...plan.units, ...plan.places]) {
      const style = indoorCategory(shape.category);
      const entry = counts.get(style.label);
      counts.set(style.label, { count: (entry?.count ?? 0) + 1, color: style.color });
    }
    return [...counts.entries()].sort((a, b) => b[1].count - a[1].count);
  }, [plan]);
  return <div className="indoor-overlay" role="dialog" aria-label="Indoor plan viewer">
    <button ref={closeButton} className="icon-button indoor-close" aria-label="Close indoor plan viewer" onClick={onClose}><X size={18}/></button>
    <div className="indoor-panel">
      <header className="indoor-header">
        <h2><DoorOpen size={18} aria-hidden/>Indoor plan</h2>
        {venues && <div className="indoor-controls">
          <label htmlFor="indoor-venue">Venue</label>
          <select id="indoor-venue" value={venueId} onChange={event => setVenueId(event.target.value)}>
            {venues.map(entry => <option key={entry.id} value={entry.id}>{entry.localName ? `${entry.name} ${entry.localName}` : entry.name}</option>)}
          </select>
        </div>}
      </header>
      {!venues && !error && <p className="indoor-status">Loading indoor plans…</p>}
      {error && <p className="indoor-status" role="alert">{error}</p>}
      {venue && <div className="indoor-floors" role="tablist" aria-label="Floors">
        {venue.floors.map(floor => <button key={floor.id} role="tab" aria-selected={floor.id === floorId} className={`indoor-floor-tab ${floor.id === floorId ? "selected" : ""}`} onClick={() => setFloorId(floor.id)}>
          {floor.label}{floor.localLabel ? <small>{floor.localLabel}</small> : null}
        </button>)}
      </div>}
      {plan && <svg className="indoor-svg" viewBox={plan.viewBox.join(" ")} role="img" aria-label={`${venue?.name} ${plan.floor.label} floor plan`} preserveAspectRatio="xMidYMid meet">
        {plan.outline.map((ring, index) => <path key={index} className="indoor-floor-outline" d={ringsToPath([ring])}/>)}
        {plan.units.map((shape, index) => <path key={index} className="indoor-unit" d={ringsToPath(shape.rings ?? [])} fill={indoorCategory(shape.category).color} fillOpacity={0.45}>
          <title>{[shape.name ?? indoorCategory(shape.category).label, shape.localName].filter(Boolean).join(" · ")}</title>
        </path>)}
        {plan.gates.map((shape, index) => shape.line && <polyline key={index} className="indoor-gate" points={shape.line.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ")}>
          <title>{shape.name ?? "Gate"}</title>
        </polyline>)}
        {plan.places.map((shape, index) => shape.point && <g key={index} transform={`translate(${shape.point[0].toFixed(1)} ${shape.point[1].toFixed(1)})`}>
          <circle r={plan.dotRadius} fill={indoorCategory(shape.category).color} stroke="#fff" strokeWidth={plan.dotRadius * 0.4}>
            <title>{[shape.name ?? indoorCategory(shape.category).label, shape.localName].filter(Boolean).join(" · ")}</title>
          </circle>
        </g>)}
      </svg>}
      {plan && <footer className="indoor-footer">
        <div className="indoor-legend" aria-label="Legend">
          {legend.map(([label, entry]) => <span key={label} className="indoor-legend-item"><i style={{ background: entry.color }}/>{label} × {entry.count}</span>)}
        </div>
        <p className="indoor-attribution">{venue?.attribution} · {Math.round(plan.widthM)} m × {Math.round(plan.heightM)} m · not a live plan</p>
      </footer>}
    </div>
  </div>;
}
