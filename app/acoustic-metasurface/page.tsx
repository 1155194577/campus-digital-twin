"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Download, LoaderCircle, Sparkles } from "lucide-react";
import {
  barrierTileSize,
  buildBarrierSTL,
  defaultMetasurfaceParams,
  foldedPathMm,
  maxBandCount,
  maxPanelThickness,
  minBandCount,
  minPanelThickness,
  unitCellHeight,
  type MetasurfaceParams,
  type SpectrumPoint,
  type WaveField,
} from "@/lib/acoustic-metasurface";
import type { SolverRequest, SolverResponse } from "./solver.worker";
import type { AcousticVolume } from "@/lib/acoustic-volume";
import AcousticScene from "./acoustic-scene";
import styles from "./acoustic-studio.module.css";

type View = "model" | "map" | "chart";
type WavePreview = SolverResponse & { requestedParams: MetasurfaceParams };
const previewDelay = 180;
const compression = [188, 38, 42];
const rarefaction = [32, 87, 168];
const views = { model: "3D model", map: "Sound map", chart: "Sound blocked" } as const;

function drawField(canvas: HTMLCanvasElement, field: WaveField) {
  const context = canvas.getContext("2d");
  if (!context) return;
  const { columns, rows, pressure, solid } = field;
  const image = context.createImageData(columns, rows);
  let peak = 0.0001;
  for (let i = 0; i < pressure.length; i++) peak = Math.max(peak, Math.abs(pressure[i]));
  for (let i = 0; i < columns * rows; i++) {
    const offset = i * 4;
    if (solid[i] === 1) {
      image.data[offset] = 232;
      image.data[offset + 1] = 143;
      image.data[offset + 2] = 58;
      image.data[offset + 3] = 255;
      continue;
    }
    const t = Math.max(-1, Math.min(1, pressure[i] / (peak * 0.7)));
    const color = t >= 0 ? compression : rarefaction;
    const strength = Math.abs(t);
    for (let channel = 0; channel < 3; channel++) {
      image.data[offset + channel] = Math.round(241 + (color[channel] - 241) * strength);
    }
    image.data[offset + 3] = 255;
  }
  context.putImageData(image, 0, 0);
}

function drawSpectrum(canvas: HTMLCanvasElement, spectrum: SpectrumPoint[], straight: SpectrumPoint[] | null) {
  const context = canvas.getContext("2d");
  if (!context) return;
  const width = canvas.width, height = canvas.height;
  context.clearRect(0, 0, width, height);
  context.fillStyle = "#f8fafd";
  context.fillRect(0, 0, width, height);
  if (!spectrum.length) return;
  const minFrequency = spectrum[0].frequency;
  const maxFrequency = spectrum[spectrum.length - 1].frequency;
  const losses = [...spectrum, ...(straight ?? [])].map(point => point.transmissionLoss);
  const minLoss = 10 * Math.floor(Math.min(0, ...losses) / 10);
  const maxLoss = 10 * Math.ceil(Math.max(20, ...losses) / 10);
  const px = (frequency: number) => 46 + ((frequency - minFrequency) / (maxFrequency - minFrequency)) * (width - 70);
  const py = (loss: number) => height - 30 - ((loss - minLoss) / (maxLoss - minLoss)) * (height - 70);
  context.fillStyle = "#506078";
  context.font = "13px system-ui";
  for (let loss = minLoss; loss <= maxLoss; loss += 10) {
    context.strokeStyle = "#d9e0e9";
    context.beginPath();
    context.moveTo(46, py(loss));
    context.lineTo(width - 24, py(loss));
    context.stroke();
    context.fillText(String(loss), 22, py(loss) + 4);
  }
  for (const frequency of [500, 2000, 4000, 6000]) {
    context.fillText(String(frequency), px(frequency) - 14, height - 10);
  }
  const drawCurve = (points: SpectrumPoint[], color: string) => {
    context.strokeStyle = color;
    context.lineWidth = 2;
    context.beginPath();
    points.forEach((point, index) => {
      if (index === 0) context.moveTo(px(point.frequency), py(point.transmissionLoss));
      else context.lineTo(px(point.frequency), py(point.transmissionLoss));
    });
    context.stroke();
  };
  if (straight) {
    context.setLineDash([5, 4]);
    drawCurve(straight, "#506078");
    context.setLineDash([]);
  }
  drawCurve(spectrum, "#a14c12");
  context.lineWidth = 1;
  context.fillStyle = "#506078";
  context.save();
  context.translate(12, height / 2 + 45);
  context.rotate(-Math.PI / 2);
  context.fillText("Sound blocked (dB)", 0, 0);
  context.restore();
}

function requestSolver(request: SolverRequest, finish: (data: SolverResponse | null) => void) {
  let worker: Worker | undefined;
  const stop = () => {
    if (!worker) return;
    worker.onmessage = worker.onerror = worker.onmessageerror = null;
    worker.terminate();
    worker = undefined;
  };
  const complete = (data: SolverResponse | null) => {
    stop();
    finish(data);
  };
  try {
    worker = new Worker(new URL("./solver.worker.ts", import.meta.url));
    worker.onmessage = ({ data }: MessageEvent<SolverResponse>) => complete(data);
    worker.onerror = worker.onmessageerror = () => complete(null);
    worker.postMessage(request);
  } catch {
    complete(null);
  }
  return stop;
}

function Slider({ label, display, value, min, max, step, disabled, onChange }: {
  label: string; display: string | number; value: number; min: number; max: number;
  step: number; disabled: boolean; onChange: (value: number) => void;
}) {
  return <label className="sim-slider">
    <span>{label}</span><output>{display}</output>
    <input type="range" {...{ value, min, max, step, disabled }} onChange={event => onChange(Number(event.target.value))} />
  </label>;
}

export default function AcousticMetasurfacePage() {
  const [params, setParams] = useState(defaultMetasurfaceParams);
  const [view, setView] = useState<View>("model");
  const [preview, setPreview] = useState<WavePreview | null>(null);
  const [failedParams, setFailedParams] = useState<MetasurfaceParams | null>(null);
  const [busy, setBusy] = useState<null | "design" | "stl">(null);
  const [readout, setReadout] = useState<string | null>(null);
  const [download, setDownload] = useState<{ url: string; widthMm: number; depthMm: number; heightMm: number; fitsBed: boolean } | null>(null);
  const fieldCanvas = useRef<HTMLCanvasElement>(null);
  const spectrumCanvas = useRef<HTMLCanvasElement>(null);
  const stopDesign = useRef<(() => void) | undefined>(undefined);
  const { stacks, widthRepeats, tileHeight, tileWidth } = barrierTileSize(params);
  const simulation = preview?.result;
  const current = preview?.requestedParams === params;
  const volume: AcousticVolume | null = current ? preview.volume : null;
  const designing = busy === "design";
  const failed = failedParams === params;
  const previewStatus = designing || current ? null : failed ? "Sound preview unavailable. Try different settings." : "Updating sound preview…";

  useEffect(() => {
    if (designing || current || failed) return;
    let stop: (() => void) | undefined;
    const timer = window.setTimeout(() => {
      stop = requestSolver({ kind: "wave", params }, data => {
        if (data) setPreview({ ...data, requestedParams: params });
        else setFailedParams(params);
      });
    }, previewDelay);
    return () => {
      window.clearTimeout(timer);
      stop?.();
    };
  }, [params, designing, current, failed]);

  useEffect(() => {
    const canvas = fieldCanvas.current;
    if (!canvas) return;
    if (simulation) drawField(canvas, simulation.field);
    else canvas.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
  }, [simulation]);
  useEffect(() => {
    if (spectrumCanvas.current) drawSpectrum(spectrumCanvas.current, simulation?.spectrum ?? [], simulation?.straightSpectrum ?? null);
  }, [simulation]);
  useEffect(() => () => stopDesign.current?.(), []);
  useEffect(() => () => {
    if (download) URL.revokeObjectURL(download.url);
  }, [download]);

  const changeParams = (changes: Partial<MetasurfaceParams>) => {
    setParams(current => {
      const next = { ...current, ...changes };
      return { ...next, thickness: Math.max(next.thickness, minPanelThickness(next.channelWidth)) };
    });
    setReadout(null);
    setDownload(null);
    setFailedParams(null);
  };

  const runDesign = () => {
    if (busy) return;
    setBusy("design");
    setReadout(null);
    setDownload(null);
    stopDesign.current = requestSolver({ kind: "design", params }, data => {
      setBusy(null);
      if (!data || data.startingLoss === undefined) {
        setReadout("Could not find a design. Try different settings.");
        return;
      }
      const { result, startingLoss } = data;
      setParams(result.params);
      setPreview({ ...data, requestedParams: result.params });
      setReadout(`Suggested design applied. Average sound blocked (500–2,000 Hz): ${result.bandAverageTransmissionLoss.toFixed(1)} dB, compared with ${startingLoss.toFixed(1)} dB before.`);
    });
  };

  const runExport = async () => {
    if (busy) return;
    setBusy("stl");
    setReadout(null);
    setDownload(null);
    try {
      const { data, stats } = await buildBarrierSTL(params);
      const blob = new Blob([data.slice()], { type: "model/stl" });
      const url = URL.createObjectURL(blob);
      setDownload({ url, widthMm: stats.widthMm, depthMm: stats.depthMm, heightMm: stats.heightMm, fitsBed: stats.fitsBed });
      const link = document.createElement("a");
      link.href = url;
      link.download = "acoustic-metasurface-tile.stl";
      link.click();
    } catch {
      setReadout("The current barrier could not be turned into a printable solid. Try wider channels.");
    } finally {
      setBusy(null);
    }
  };

  const locked = busy !== null;
  const slider = (label: string, value: number, display: string | number, min: number, max: number, step: number, onChange: (value: number) => void) =>
    <Slider {...{ label, value, display, min, max, step, onChange }} disabled={locked} />;
  const status = designing ? "Trying different thicknesses and turns…" : previewStatus;

  return <main className={`acoustic-studio ${styles.studio}`}>
    <header className="sim-header">
      <Link className="sim-home" href="/"><ArrowLeft size={16} aria-hidden="true" /> meshPotato</Link>
      <div className="sim-title">
        <h1>Acoustic metasurface studio</h1>
        <p>Design a 3D-printable sound barrier that lets air through. Change the settings to see how much sound it blocks.</p>
      </div>
      <div className="sim-tools">
        <button type="button" className="sim-button" onClick={runExport} disabled={locked}>
          {busy === "stl" ? <LoaderCircle className="pa-spinner" size={17} aria-hidden="true" /> : <Download size={17} aria-hidden="true" />}
          {busy === "stl" ? "Preparing download…" : "Download tile STL"}
        </button>
      </div>
    </header>
    <div className={`sim-panel sim-split ${styles.layout}`}>
      <section className={`sim-results ${styles.results}`} data-view={view} aria-label="Live preview">
        <div className="sim-view-switch" role="group" aria-label="Preview views">
          {(Object.keys(views) as View[]).map(choice => <button key={choice} type="button" aria-pressed={view === choice} onClick={() => setView(choice)}>
            {views[choice]}
          </button>)}
        </div>
        <div className={styles.status} role="status">{status}</div>
        <div className={styles.model}><AcousticScene params={params} volume={volume} /></div>
        <figure className={styles.map}>
          <h2>{views.map}</h2>
          <div className="sim-media">
            <canvas ref={fieldCanvas} width={simulation?.field.columns ?? 420} height={simulation?.field.rows ?? 210} aria-label="Sound pressure through the repeating channel" role="img" />
          </div>
          <figcaption>Red and blue show changes in air pressure. Orange shows the printed walls.</figcaption>
        </figure>
        <figure className={styles.chart}>
          <h2>{views.chart}</h2>
          <div className="sim-media">
            <canvas ref={spectrumCanvas} width={420} height={210} aria-label="Sound blocked in decibels at different frequencies, compared with straight holes" role="img" />
          </div>
          <figcaption>Solid: winding channels. Dashed: straight holes with the same open area. Frequency is shown in Hz.</figcaption>
        </figure>
      </section>
      <section className={`sim-controls ${styles.settings}`} aria-labelledby="acoustic-settings">
        <h2 id="acoustic-settings">Barrier settings</h2>
        {slider("Panel thickness", params.thickness, `${params.thickness.toFixed(1)} mm`, minPanelThickness(params.channelWidth), maxPanelThickness, 0.5, thickness => changeParams({ thickness }))}
        {slider("Channel width", params.channelWidth, `${params.channelWidth.toFixed(1)} mm`, 0.8, 2.5, 0.1, channelWidth => changeParams({ channelWidth }))}
        {slider("Channel turns", params.bandCount, params.bandCount, minBandCount, maxBandCount, 2, bandCount => changeParams({ bandCount }))}
        <button type="button" className="sim-button sim-secondary" onClick={runDesign} disabled={locked}>
          {designing ? <LoaderCircle className="pa-spinner" size={16} aria-hidden="true" /> : <Sparkles size={16} aria-hidden="true" />}
          {designing ? "Finding a design…" : "Suggest a design"}
        </button>
        {readout && <p className="sim-readout" role="status">{readout}</p>}
        {download && <div className="sim-readout" role="status">
          <a href={download.url} download="acoustic-metasurface-tile.stl">Download again · {download.widthMm.toFixed(1)} × {download.depthMm.toFixed(1)} × {download.heightMm.toFixed(1)} mm</a>
          {!download.fitsBed && <p>This tile exceeds the 220 × 220 × 250 mm print bed.</p>}
        </div>}
        <p className="sim-note">
          A {params.thickness.toFixed(1)} mm panel fits a {foldedPathMm(params).toFixed(0)} mm winding path. The tile repeats a {unitCellHeight(params).toFixed(1)} mm cell {stacks} rows × {widthRepeats} columns ({tileHeight.toFixed(1)} × {tileWidth.toFixed(1)} mm).
        </p>
        {current && simulation && <div className="sim-readout">
          <p><strong>{simulation.bandAverageTransmissionLoss.toFixed(1)} dB</strong> average sound blocked (500–2,000 Hz).</p>
          <p>Peak: {simulation.peak.transmissionLoss.toFixed(1)} dB at {simulation.peak.frequency} Hz.</p>
          <p>{(simulation.metrics.openFraction * 100).toFixed(0)}% open to air · {simulation.metrics.arealMass.toFixed(1)} kg/m² in PETG.</p>
          <p>For comparison, the same average sound reduction at 1 kHz would take {simulation.metrics.steelMm.toFixed(2)} mm of solid steel or {simulation.metrics.concreteMm.toFixed(2)} mm of concrete ({simulation.metrics.massLawArealMass.toFixed(1)} kg/m²).</p>
        </div>}
        <p className="sim-note">Real-world results can differ: the simulation does not account for sound lost inside the channels, tile edges, print tolerances or mounting.</p>
      </section>
    </div>
  </main>;
}
