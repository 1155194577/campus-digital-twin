"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent, MouseEvent } from "react";
import { Accessibility, DoorOpen, X } from "lucide-react";
import { defaultFloorId, floorPlan, indoorCategory, indoorFeatureLabel, indoorFeatureSelections, loadIndoorVenues, ringsToPath } from "@/lib/campus-indoor";
import type { IndoorShape, IndoorVenue } from "@/lib/campus-indoor";
import { tactileFileStem, tactileIndoorSheet, tactileIndoorSTL } from "@/lib/indoor-tactile";

export default function IndoorPlan({ onClose }: { onClose: () => void }) {
  const [venues, setVenues] = useState<IndoorVenue[] | null>(null);
  const [error, setError] = useState("");
  const [venueId, setVenueId] = useState("");
  const [floorId, setFloorId] = useState("");
  const [selectedFeature, setSelectedFeature] = useState("");
  const [mapChoices, setMapChoices] = useState<string[]>([]);
  const [tactileBusy, setTactileBusy] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const featureSelect = useRef<HTMLSelectElement>(null);
  useEffect(() => {
    const modal = dialog.current;
    if (!modal) return;
    const focused = document.activeElement;
    modal.showModal();
    return () => {
      modal.close();
      if (focused instanceof HTMLElement && focused.isConnected) focused.focus();
    };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    loadIndoorVenues("cuhk", controller.signal)
      .then(loaded => {
        if (controller.signal.aborted) return;
        if (!loaded) { setError("No indoor plans are available for this campus."); return; }
        setVenues(loaded);
        setVenueId(loaded[0].id);
        setFloorId(defaultFloorId(loaded[0]));
      })
      .catch(cause => { if (!controller.signal.aborted) setError(String(cause instanceof Error ? cause.message : cause)); });
    return () => controller.abort();
  }, []);
  const venue = useMemo(() => venues?.find(entry => entry.id === venueId) ?? null, [venues, venueId]);
  const plan = useMemo(() => (venue && floorId ? floorPlan(venue, floorId) : null), [venue, floorId]);
  const features = useMemo(() => plan ? indoorFeatureSelections(plan) : [], [plan]);
  const featureIndices = useMemo(() => new Map(features.flatMap((group, index) =>
    group.map(shape => [shape, String(index)] as const))), [features]);
  const featureLabels = useMemo(() => {
    const counts = new Map<string, number>();
    const labels = features.map(([shape, linked]) => indoorFeatureLabel(shape, linked));
    for (const label of labels) counts.set(label, (counts.get(label) ?? 0) + 1);
    const seen = new Map<string, number>();
    return labels.map(label => {
      if (counts.get(label) === 1) return label;
      const index = (seen.get(label) ?? 0) + 1;
      seen.set(label, index);
      return `${label} (${index} of ${counts.get(label)})`;
    });
  }, [features]);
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

  function selectFloor(id: string) {
    setFloorId(id);
    chooseFeature("");
  }

  function navigateFloors(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const tabs = event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    if (!venue || !tabs?.length) return;
    let next: number;
    switch (event.key) {
      case "ArrowLeft": next = (index + tabs.length - 1) % tabs.length; break;
      case "ArrowRight": next = (index + 1) % tabs.length; break;
      case "Home": next = 0; break;
      case "End": next = tabs.length - 1; break;
      default: return;
    }
    event.preventDefault();
    selectFloor(venue.floors[next].id);
    tabs[next].focus();
  }

  function featureAttrs(shape: IndoorShape) {
    const id = featureIndices.get(shape);
    return {
      "data-selected": id === selectedFeature || undefined,
      "data-feature": id,
    };
  }

  function mapFeatureLabel(shape: IndoorShape) {
    const id = featureIndices.get(shape);
    return id === undefined ? indoorFeatureLabel(shape) : featureLabels[Number(id)];
  }

  function chooseFeature(id: string) {
    setSelectedFeature(id);
    setMapChoices([]);
  }

  function downloadFile(blob: Blob, filename: string) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.click();
    URL.revokeObjectURL(url);
  }

  function downloadTactileSheet() {
    if (!venue || !plan) return;
    setError("");
    setTactileBusy("svg");
    try {
      const sheet = tactileIndoorSheet(venue, plan);
      downloadFile(new Blob([sheet.svg], { type: "image/svg+xml" }), `${tactileFileStem(venue, plan)}-tactile.svg`);
    } catch (cause) {
      setError(String(cause instanceof Error ? cause.message : cause));
    } finally {
      setTactileBusy("");
    }
  }

  function downloadTactilePlate() {
    if (!venue || !plan) return;
    setError("");
    setTactileBusy("stl");
    try {
      const model = tactileIndoorSTL(venue, plan);
      downloadFile(new Blob([model.data.buffer as ArrayBuffer], { type: "model/stl" }), model.filename);
    } catch (cause) {
      setError(String(cause instanceof Error ? cause.message : cause));
    } finally {
      setTactileBusy("");
    }
  }

  function handleMapClick(event: MouseEvent<SVGSVGElement>) {
    const hits = new Set<string>();
    for (const element of document.elementsFromPoint(event.clientX, event.clientY)) {
      const feature = element.closest("[data-feature]");
      const id = feature?.getAttribute("data-feature");
      if (id != null && event.currentTarget.contains(feature)) hits.add(id);
    }
    const choices = [...hits];
    if (choices.length < 2) chooseFeature(choices[0] ?? "");
    else setMapChoices(choices);
  }

  return <dialog ref={dialog} className="indoor-panel" aria-label="Indoor plan viewer" onCancel={event => { event.preventDefault(); onClose(); }}>
      <header className="indoor-header">
        <h2><DoorOpen size={18} aria-hidden/>Indoor plan</h2>
        <button type="button" className="icon-button indoor-close" aria-label="Close indoor plan viewer" onClick={onClose}><X size={18}/></button>
        {venues && <div className="indoor-controls">
          <label htmlFor="indoor-venue">Venue</label>
          <select id="indoor-venue" value={venueId} onChange={event => {
            const nextVenue = venues.find(entry => entry.id === event.target.value);
            if (!nextVenue) return;
            setVenueId(nextVenue.id);
            selectFloor(defaultFloorId(nextVenue));
          }}>
            {venues.map(entry => <option key={entry.id} value={entry.id}>{entry.localName ? `${entry.name} ${entry.localName}` : entry.name}</option>)}
          </select>
        </div>}
      </header>
      {!venues && !error && <p className="indoor-status">Loading indoor plans…</p>}
      {error && <p className="indoor-status" role="alert">{error}</p>}
      {venue && <div className="indoor-floors" role="tablist" aria-label="Floors">
        {venue.floors.map((floor, index) => <button key={floor.id} id={`indoor-floor-${index}`} type="button" role="tab" aria-controls="indoor-floor-plan" aria-selected={floor.id === floorId} tabIndex={floor.id === floorId ? 0 : -1} className={`indoor-floor-tab ${floor.id === floorId ? "selected" : ""}`} onClick={() => selectFloor(floor.id)} onKeyDown={event => navigateFloors(event, index)}>
          {floor.label}{floor.localLabel ? <small>{floor.localLabel}</small> : null}
        </button>)}
      </div>}
      {venue && <div id="indoor-floor-plan" role="tabpanel" aria-labelledby={`indoor-floor-${venue.floors.findIndex(floor => floor.id === floorId)}`} tabIndex={features.length ? undefined : 0}>
        {features.length > 0 && <div className="indoor-controls indoor-features">
          <label htmlFor="indoor-feature">Room or amenity</label>
          <select ref={featureSelect} id="indoor-feature" value={selectedFeature} onChange={event => chooseFeature(event.target.value)}>
            <option value="">Choose a feature</option>
            {featureLabels.map((label, index) => <option key={index} value={index}>{index + 1}. {label}</option>)}
          </select>
        </div>}
        {selectedFeature !== "" && <p className="indoor-feature-label">{featureLabels[Number(selectedFeature)]}</p>}
        {mapChoices.length > 0 && <div className="indoor-map-choices" role="group" aria-label="Features at this spot">
          <span>Features at this spot:</span>
          {mapChoices.map(id => <button key={id} type="button" onClick={() => {
            chooseFeature(id);
            featureSelect.current?.focus({ preventScroll: true });
          }}>{featureLabels[Number(id)]}</button>)}
        </div>}
        {plan && <svg className="indoor-svg" viewBox={plan.viewBox.join(" ")} role="img" aria-label={`${venue.name} ${plan.floor.label} floor plan`} preserveAspectRatio="xMidYMid meet" onClick={handleMapClick}>
          {plan.outline.map((polygon, index) => <path key={index} className="indoor-floor-outline" fillRule="evenodd" d={ringsToPath(polygon)}/>)}
          {plan.units.map((shape, index) => <g key={index} className="indoor-unit" fill={indoorCategory(shape.category).color} fillOpacity={0.45} {...featureAttrs(shape)}>
            <title>{mapFeatureLabel(shape)}</title>
            {shape.polygons?.map((polygon, part) => <path key={part} fillRule="evenodd" d={ringsToPath(polygon)}/>)}
          </g>)}
          {plan.gates.map((shape, index) => shape.line && <polyline key={index} className="indoor-gate" points={shape.line.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ")} {...featureAttrs(shape)}>
            <title>{mapFeatureLabel(shape)}</title>
          </polyline>)}
          {plan.places.map((shape, index) => shape.point && <g key={index} transform={`translate(${shape.point[0].toFixed(1)} ${shape.point[1].toFixed(1)})`}>
            <circle r={plan.dotRadius} fill={indoorCategory(shape.category).color} stroke="#fff" strokeWidth={plan.dotRadius * 0.4} {...featureAttrs(shape)}>
              <title>{mapFeatureLabel(shape)}</title>
            </circle>
          </g>)}
        </svg>}
        {plan && <div className="indoor-tactile" role="group" aria-label="Tactile downloads">
          <span className="indoor-tactile-label"><Accessibility size={14} aria-hidden/>Tactile version</span>
          <button type="button" onClick={downloadTactileSheet} disabled={tactileBusy !== ""}>Tactile sheet (SVG)</button>
          <button type="button" onClick={downloadTactilePlate} disabled={tactileBusy !== ""}>Tactile plate (STL)</button>
        </div>}
        {plan && <footer className="indoor-footer">
          <div className="indoor-legend" aria-label="Legend">
            {legend.map(([label, entry]) => <span key={label} className="indoor-legend-item"><i style={{ background: entry.color }}/>{label} × {entry.count}</span>)}
            {plan.gates.length > 0 && <span className="indoor-legend-item"><i className="indoor-gate-symbol"/>Gate line × {plan.gates.length}</span>}
          </div>
          <p className="indoor-attribution">{venue.attribution} · {Math.round(plan.widthM)} m × {Math.round(plan.heightM)} m · not a live plan</p>
        </footer>}
        {!plan && <p className="indoor-status">No plan is available for this floor.</p>}
      </div>}
  </dialog>;
}
