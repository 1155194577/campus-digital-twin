"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, AudioLines, Download, LoaderCircle, Sparkles } from "lucide-react";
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
  type MetasurfaceSimulation,
  type SpectrumPoint,
  type WaveField,
} from "@/lib/acoustic-metasurface";
import type { SolverRequest, SolverResponse } from "./solver.worker";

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
    if (t >= 0) {
      image.data[offset] = Math.round(246 - 118 * (1 - t));
      image.data[offset + 1] = Math.round(70 + 130 * (1 - t));
      image.data[offset + 2] = Math.round(60 + 130 * (1 - t));
    } else {
      const u = -t;
      image.data[offset] = Math.round(60 + 130 * (1 - u));
      image.data[offset + 1] = Math.round(120 + 60 * (1 - u));
      image.data[offset + 2] = Math.round(246 - 30 * (1 - u));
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
  context.fillStyle = "#141a24";
  context.fillRect(0, 0, width, height);
  if (!spectrum.length) return;
  const minFrequency = spectrum[0].frequency;
  const maxFrequency = spectrum[spectrum.length - 1].frequency;
  const losses = [...spectrum, ...(straight ?? [])].map(point => point.transmissionLoss);
  const minLoss = 10 * Math.floor(Math.min(0, ...losses) / 10);
  const maxLoss = 10 * Math.ceil(Math.max(20, ...losses) / 10);
  const px = (frequency: number) => 46 + ((frequency - minFrequency) / (maxFrequency - minFrequency)) * (width - 70);
  const py = (loss: number) => height - 30 - ((loss - minLoss) / (maxLoss - minLoss)) * (height - 70);
  context.fillStyle = "#9aa4b5";
  context.font = "13px system-ui";
  for (let loss = minLoss; loss <= maxLoss; loss += 10) {
    context.strokeStyle = "#2a3140";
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
  if (straight) drawCurve(straight, "#6b7687");
  drawCurve(spectrum, "#e8a13a");
  context.lineWidth = 1;
  context.fillStyle = "#e8a13a";
  context.fillText("labyrinth", 46, 20);
  if (straight) {
    context.fillStyle = "#6b7687";
    context.fillText("straight holes", 125, 20);
  }
  context.fillStyle = "#9aa4b5";
  context.save();
  context.translate(12, height / 2 + 20);
  context.rotate(-Math.PI / 2);
  context.fillText("TL dB", 0, 0);
  context.restore();
}

export default function AcousticMetasurfacePage() {
  const [params, setParams] = useState(defaultMetasurfaceParams);
  const [simulation, setSimulation] = useState<MetasurfaceSimulation | null>(null);
  const [busy, setBusy] = useState<null | "wave" | "design" | "stl">(null);
  const [progress, setProgress] = useState("");
  const [readout, setReadout] = useState<string | null>(null);
  const [download, setDownload] = useState<{ url: string; widthMm: number; depthMm: number; heightMm: number; fitsBed: boolean } | null>(null);
  const fieldCanvas = useRef<HTMLCanvasElement>(null);
  const spectrumCanvas = useRef<HTMLCanvasElement>(null);
  const solverWorker = useRef<Worker | null>(null);
  const { stacks, widthRepeats } = barrierTileSize(params);

  useEffect(() => {
    const canvas = fieldCanvas.current;
    if (!canvas) return;
    if (simulation) drawField(canvas, simulation.field);
    else canvas.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
  }, [simulation]);
  useEffect(() => {
    if (spectrumCanvas.current) drawSpectrum(spectrumCanvas.current, simulation?.spectrum ?? [], simulation?.straightSpectrum ?? null);
  }, [simulation]);
  useEffect(() => () => {
    solverWorker.current?.terminate();
  }, []);
  useEffect(() => () => {
    if (download) URL.revokeObjectURL(download.url);
  }, [download]);

  const changeParams = (changes: Partial<typeof defaultMetasurfaceParams>) => {
    setParams(current => {
      const next = { ...current, ...changes };
      return { ...next, thickness: Math.max(next.thickness, minPanelThickness(next.channelWidth)) };
    });
    setSimulation(null);
    setReadout(null);
    setDownload(null);
    setProgress("");
  };

  const runSolver = (kind: SolverRequest["kind"]) => {
    if (busy || solverWorker.current) return;
    setBusy(kind);
    if (kind === "design") setDownload(null);
    setProgress(kind === "design" ? "Screening coil and thickness candidates…" : "Propagating the acoustic pulse…");
    const finish = () => {
      solverWorker.current?.terminate();
      solverWorker.current = null;
      setBusy(null);
      setProgress("");
    };
    const fail = () => {
      setReadout("The acoustic calculation could not be completed.");
      finish();
    };
    try {
      const worker = new Worker(new URL("./solver.worker.ts", import.meta.url));
      solverWorker.current = worker;
      worker.onerror = fail;
      worker.onmessageerror = fail;
      worker.onmessage = ({ data }: MessageEvent<SolverResponse>) => {
        const { result, startingLoss } = data;
        setSimulation(result);
        if (startingLoss !== undefined) {
          setParams(result.params);
          setReadout(
            `Screened coil and thickness candidates and chose ${result.params.bandCount} coils at ${result.params.thickness.toFixed(1)} mm: ` +
            `average blockage 0.5–2 kHz ${result.bandAverageTransmissionLoss.toFixed(1)} dB versus ${startingLoss.toFixed(1)} dB for the starting design, ` +
            `weighing ${result.metrics.arealMass.toFixed(1)} kg/m². Select Download tile STL to export it.`,
          );
        } else {
          const straightPoint = result.straightSpectrum?.find(point => point.frequency === 1000);
          const labyrinthPoint = result.spectrum.find(point => point.frequency === 1000);
          const path = foldedPathMm(params);
          setReadout(
            `${params.thickness.toFixed(1)} mm panel with ${params.channelWidth.toFixed(1)} mm channels and ${params.bandCount} coils: ` +
            `the labyrinth folds a ${path.toFixed(0)} mm acoustic path into the panel (${(path / params.thickness).toFixed(1)}× its thickness) ` +
            `and keeps ${(result.metrics.openFraction * 100).toFixed(0)} % open to air. ` +
            `Average blockage 0.5–2 kHz: ${result.bandAverageTransmissionLoss.toFixed(1)} dB (peak ${result.peak.transmissionLoss.toFixed(1)} dB at ${result.peak.frequency} Hz). ` +
            `Straight holes with the same open area: ${straightPoint ? straightPoint.transmissionLoss.toFixed(1) : "?"} dB at 1 kHz versus ${labyrinthPoint ? labyrinthPoint.transmissionLoss.toFixed(1) : "?"} dB for the labyrinth.`,
          );
        }
        finish();
      };
      worker.postMessage({ kind, params } satisfies SolverRequest);
    } catch {
      fail();
    }
  };

  const runExport = async () => {
    if (busy) return;
    setBusy("stl");
    setProgress("Building the printable solid\u2026");
    try {
      const { data, stats } = await buildBarrierSTL(params);
      const blob = new Blob([data.slice()], { type: "model/stl" });
      setDownload({ url: URL.createObjectURL(blob), widthMm: stats.widthMm, depthMm: stats.depthMm, heightMm: stats.heightMm, fitsBed: stats.fitsBed });
    } catch {
      setReadout("The current barrier could not be turned into a printable solid. Try wider channels.");
    } finally {
      setBusy(null);
      setProgress("");
    }
  };

  return (
    <div className="pa-page sim-page">
      <header className="pa-header">
        <Link className="pa-home" href="/"><ArrowLeft size={14} aria-hidden="true" /> meshPotato</Link>
        <div className="pa-title">
          <h1><AudioLines size={18} aria-hidden="true" /> Acoustic metasurface studio</h1>
          <p>Simulate, compare and print a thin, ventilated labyrinth sound barrier.</p>
        </div>
      </header>
      <div className="pa-panel sim-panel">
        <section className="sim-controls" aria-label="Barrier parameters">
          <label>Panel thickness <output>{params.thickness.toFixed(1)} mm</output>
            <input type="range" min={minPanelThickness(params.channelWidth)} max={maxPanelThickness} step={0.5} disabled={busy !== null} value={params.thickness} onChange={event => changeParams({ thickness: Number(event.target.value) })} />
          </label>
          <label>Channel width <output>{params.channelWidth.toFixed(1)} mm</output>
            <input type="range" min={0.8} max={2.5} step={0.1} disabled={busy !== null} value={params.channelWidth} onChange={event => changeParams({ channelWidth: Number(event.target.value) })} />
          </label>
          <label>Serpentine coils <output>{params.bandCount}</output>
            <input type="range" min={minBandCount} max={maxBandCount} step={2} disabled={busy !== null} value={params.bandCount} onChange={event => changeParams({ bandCount: Number(event.target.value) })} />
          </label>
          <div className="sim-actions">
            <button type="button" className="sim-button" onClick={() => runSolver("wave")} disabled={busy !== null}>
              {busy === "wave" ? <LoaderCircle className="pa-spinner" size={15} aria-hidden="true" /> : <AudioLines size={15} aria-hidden="true" />}
              Run wave simulation
            </button>
            <button type="button" className="sim-button" onClick={() => runSolver("design")} disabled={busy !== null}>
              {busy === "design" ? <LoaderCircle className="pa-spinner" size={15} aria-hidden="true" /> : <Sparkles size={15} aria-hidden="true" />}
              Design barrier
            </button>
            <button type="button" className="sim-button" onClick={runExport} disabled={busy !== null}>
              {busy === "stl" ? <LoaderCircle className="pa-spinner" size={15} aria-hidden="true" /> : <Download size={15} aria-hidden="true" />}
              Download tile STL
            </button>
          </div>
        </section>
        {progress && <p className="sim-progress" role="status">{progress}</p>}
        <div className="sim-canvases">
          <figure className="sim-figure">
            <canvas ref={fieldCanvas} width={simulation?.field.columns ?? 420} height={simulation?.field.rows ?? 210} className="sim-canvas" aria-label="Simulated pressure field through the labyrinth barrier" role="img" />
            <figcaption>Pressure field · red = compression, blue = rarefaction, orange = printed walls</figcaption>
          </figure>
          <figure className="sim-figure">
            <canvas ref={spectrumCanvas} width={420} height={210} className="sim-canvas" aria-label="Transmission loss spectrum of the barrier" role="img" />
            <figcaption>Transmission loss · labyrinth vs straight holes of the same open area</figcaption>
          </figure>
        </div>
        <p className="sim-scene-hint">Each unit cell is {unitCellHeight(params).toFixed(1)} mm tall; the exported tile stacks {stacks} cells × {widthRepeats} columns.</p>
        {readout && <p className="sim-readout" role="status">{readout}</p>}
        {simulation && !simulation.settled && <p className="sim-scene-hint" role="status">
          A transmitted wave was still above the decay threshold when the solver reached its time limit. The loss estimates may shift with a longer run.
        </p>}
        {simulation && <p className="sim-scene-hint">
          Printed PETG: {simulation.metrics.arealMass.toFixed(1)} kg/m². Mass-law reference at 1 kHz for the same average loss:
          {" "}{simulation.metrics.massLawArealMass.toFixed(1)} kg/m² ({simulation.metrics.steelMm.toFixed(2)} mm of steel
          or {simulation.metrics.concreteMm.toFixed(2)} mm of concrete).
        </p>}
        {download && (
          <a className="pa-download" href={download.url} download="acoustic-metasurface-tile.stl">
            <Download size={15} aria-hidden="true" />
            acoustic-metasurface-tile.stl · {download.widthMm.toFixed(1)} × {download.depthMm.toFixed(1)} × {download.heightMm.toFixed(1)} mm
            {download.fitsBed ? "" : " · exceeds the 220 × 220 × 250 mm bed"}
          </a>
        )}
        <p className="sim-note">
          The solver is a finite-difference time-domain wave equation on a staggered grid with rigid wall boundaries and a
          graded absorbing sponge. It tracks the transmitted pulse as it decays, then uses a Goertzel transform to estimate the transmission
          loss spectrum. The folded channel lets air through while changing how sound is transmitted; it can also transmit
          more sound than the straight channel at a resonant frequency. This lossless 2D model does not predict real-world
          performance: channel losses, finite panel edges, print tolerances and mounting also matter.
        </p>
      </div>
    </div>
  );
}
