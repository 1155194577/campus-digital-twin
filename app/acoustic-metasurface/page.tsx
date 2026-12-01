"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, AudioLines, Download, LoaderCircle, Sparkles } from "lucide-react";
import {
  buildBarrierSTL,
  defaultMetasurfaceParams,
  designBarrier,
  foldedPathMm,
  simulateMetasurface,
  unitCellHeight,
  type MetasurfaceSimulation,
  type SpectrumPoint,
  type WaveField,
} from "@/lib/acoustic-metasurface";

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
  const maxFrequency = spectrum[spectrum.length - 1].frequency;
  const losses = spectrum.map(point => point.transmissionLoss);
  const maxLoss = Math.max(20, ...losses, ...(straight ?? []).map(point => point.transmissionLoss));
  const px = (frequency: number) => 30 + (frequency / maxFrequency) * (width - 42);
  const py = (loss: number) => height - 22 - (loss / maxLoss) * (height - 36);
  context.strokeStyle = "#2a3140";
  context.beginPath();
  context.moveTo(30, py(0));
  context.lineTo(width - 12, py(0));
  context.stroke();
  context.fillStyle = "#9aa4b5";
  context.font = "11px system-ui";
  for (const frequency of [500, 2000, 4000, 6000]) {
    context.fillText(String(frequency), px(frequency) - 10, height - 6);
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
  context.fillText("labyrinth", 34, 14);
  if (straight) {
    context.fillStyle = "#6b7687";
    context.fillText("straight holes", 34, 28);
  }
  context.fillStyle = "#9aa4b5";
  context.save();
  context.translate(8, height / 2 + 20);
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
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);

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
    if (pending.current !== null) clearTimeout(pending.current);
    if (download) URL.revokeObjectURL(download.url);
  }, [download]);

  const changeParams = (changes: Partial<typeof defaultMetasurfaceParams>) => {
    setParams(current => ({ ...current, ...changes }));
    setSimulation(null);
    setReadout(null);
    setDownload(null);
    setProgress("");
  };

  const runWave = () => {
    if (busy) return;
    setBusy("wave");
    setProgress("Propagating the acoustic pulse\u2026");
    pending.current = setTimeout(() => {
      const result = simulateMetasurface(params);
      setSimulation(result);
      const straightPoint = result.straightSpectrum?.find(point => point.frequency === 1000);
      const labyrinthPoint = result.spectrum.find(point => point.frequency === 1000);
      setReadout(
        `${params.thickness.toFixed(1)} mm panel with ${params.channelWidth.toFixed(1)} mm channels and ${params.bandCount} coils: ` +
        `the labyrinth folds a ${foldedPathMm(params).toFixed(0)} mm acoustic path into the panel (${(foldedPathMm(params) / params.thickness).toFixed(1)}\u00d7 its thickness) ` +
        `and keeps ${(result.metrics.openFraction * 100).toFixed(0)} % open to air. ` +
        `Average blockage 0.5\u20132 kHz: ${result.bandAverageTransmissionLoss.toFixed(1)} dB (peak ${result.peak.transmissionLoss.toFixed(1)} dB at ${result.peak.frequency} Hz). ` +
        `Straight holes with the same open area: ${straightPoint ? straightPoint.transmissionLoss.toFixed(1) : "?"} dB at 1 kHz versus ${labyrinthPoint ? labyrinthPoint.transmissionLoss.toFixed(1) : "?"} dB for the labyrinth.`,
      );
      setBusy(null);
      setProgress("");
    }, 30);
  };

  const runDesign = () => {
    if (busy) return;
    setBusy("design");
    setProgress("Screening coil and thickness candidates\u2026");
    pending.current = setTimeout(() => {
      const design = designBarrier(params);
      const before = simulateMetasurface(params, { withField: false, comparison: false });
      setParams(design.params);
      setSimulation(design);
      setReadout(
        `Screened coil and thickness candidates and chose ${design.params.bandCount} coils at ${design.params.thickness.toFixed(1)} mm: ` +
        `average blockage 0.5\u20132 kHz ${design.bandAverageTransmissionLoss.toFixed(1)} dB versus ${before.bandAverageTransmissionLoss.toFixed(1)} dB for the starting design, ` +
        `weighing ${design.metrics.arealMass.toFixed(1)} kg/m\u00b2. Select Download tile STL to export it.`,
      );
      setBusy(null);
      setProgress("");
    }, 30);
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
          <p>Full-wave simulation of a 3D printed labyrinth sound barrier that blocks noise while staying thin and ventilated.</p>
        </div>
      </header>
      <div className="pa-panel sim-panel">
        <section className="sim-controls" aria-label="Barrier parameters">
          <label>Panel thickness <output>{params.thickness.toFixed(1)} mm</output>
            <input type="range" min={6} max={30} step={0.5} disabled={busy !== null} value={params.thickness} onChange={event => changeParams({ thickness: Number(event.target.value) })} />
          </label>
          <label>Channel width <output>{params.channelWidth.toFixed(1)} mm</output>
            <input type="range" min={0.8} max={2.5} step={0.1} disabled={busy !== null} value={params.channelWidth} onChange={event => changeParams({ channelWidth: Number(event.target.value) })} />
          </label>
          <label>Serpentine coils <output>{params.bandCount}</output>
            <input type="range" min={4} max={14} step={2} disabled={busy !== null} value={params.bandCount} onChange={event => changeParams({ bandCount: Number(event.target.value) })} />
          </label>
          <div className="sim-actions">
            <button type="button" className="sim-button" onClick={runWave} disabled={busy !== null}>
              {busy === "wave" ? <LoaderCircle className="pa-spinner" size={15} aria-hidden="true" /> : <AudioLines size={15} aria-hidden="true" />}
              Run wave simulation
            </button>
            <button type="button" className="sim-button" onClick={runDesign} disabled={busy !== null}>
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
            <canvas ref={fieldCanvas} width={216} height={108} className="sim-canvas" aria-label="Simulated pressure field through the labyrinth barrier" role="img" />
            <figcaption>Pressure field · red = compression, blue = rarefaction, orange = printed walls</figcaption>
          </figure>
          <figure className="sim-figure">
            <canvas ref={spectrumCanvas} width={216} height={108} className="sim-canvas" aria-label="Transmission loss spectrum of the barrier" role="img" />
            <figcaption>Transmission loss · labyrinth vs straight holes of the same open area</figcaption>
          </figure>
        </div>
        <p className="sim-scene-hint">Each unit cell is {unitCellHeight(params).toFixed(1)} mm tall; the exported tile stacks 3 cells × 2 columns.</p>
        {readout && <p className="sim-readout" role="status">{readout}</p>}
        {download && (
          <a className="pa-download" href={download.url} download="acoustic-metasurface-tile.stl">
            <Download size={15} aria-hidden="true" />
            acoustic-metasurface-tile.stl · {download.widthMm} × {download.depthMm} × {download.heightMm} mm
            {download.fitsBed ? "" : " · exceeds the 220 × 220 × 250 mm bed"}
          </a>
        )}
        <p className="sim-note">
          The solver is a finite-difference time-domain wave equation on a staggered grid with rigid wall boundaries and a
          graded absorbing sponge, excited by a Gaussian-plane pulse and analysed with a Goertzel transform into a transmission
          loss spectrum. Traditional barriers stop sound with sheer mass; this barrier instead forces the wave through a
          folded {foldedPathMm(params).toFixed(0)} mm channel inside a {params.thickness.toFixed(0)} mm panel, so the same {params.thickness.toFixed(0)} mm of
          printed PETG ({simulation ? simulation.metrics.arealMass.toFixed(1) : "8"} kg/m²) blocks several times more mid-frequency
          sound than straight holes of the same open area, while air and water still pass through. This lossless 2D model is a
          lower bound: real narrow printed channels add viscous losses that absorb further energy, and very low frequencies
          always pass a ventilated barrier.
        </p>
      </div>
    </div>
  );
}
