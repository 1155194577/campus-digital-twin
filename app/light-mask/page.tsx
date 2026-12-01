"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Download, Lightbulb, LoaderCircle, Sparkles } from "lucide-react";
import {
  buildMaskSTL,
  defaultMaskParams,
  designMask,
  eleganceScore,
  maskHoles,
  maskRadius,
  simulateIlluminance,
  type IlluminationMap,
  type MaskParams,
  type MaskPrintStats,
  type MaskStyle,
} from "@/lib/light-mask";

const WARM_STOPS: Array<[number, number, number]> = [
  [12, 10, 24],
  [96, 40, 80],
  [222, 120, 60],
  [255, 214, 140],
];

function warmColor(t: number) {
  const clamped = Math.max(0, Math.min(1, t));
  const scaled = clamped * (WARM_STOPS.length - 1);
  const index = Math.min(WARM_STOPS.length - 2, Math.floor(scaled));
  const frac = scaled - index;
  const from = WARM_STOPS[index];
  const to = WARM_STOPS[index + 1];
  return [0, 1, 2].map(channel => Math.round(from[channel] + (to[channel] - from[channel]) * frac));
}

function drawWall(canvas: HTMLCanvasElement, map: IlluminationMap, params: MaskParams) {
  const context = canvas.getContext("2d");
  if (!context) return;
  const { columns, rows, energy, peak } = map;
  const image = context.createImageData(columns, rows);
  for (let i = 0; i < columns * rows; i++) {
    const [r, g, b] = warmColor(Math.pow(energy[i] / (peak || 1), 0.7));
    image.data[i * 4] = r;
    image.data[i * 4 + 1] = g;
    image.data[i * 4 + 2] = b;
    image.data[i * 4 + 3] = 255;
  }
  context.putImageData(image, 0, 0);
  const scale = canvas.width / map.extent;
  const magnification = (params.maskDistance + params.wallDistance) / params.maskDistance;
  context.strokeStyle = "rgba(255,255,255,0.28)";
  for (const hole of maskHoles(params.style, params.holes, params.holeRadius, params.patternRadius)) {
    const projected = Math.max(2, hole.radius * magnification * scale);
    context.beginPath();
    context.arc(canvas.width / 2 + hole.x * magnification * scale, canvas.height / 2 + hole.y * magnification * scale, projected, 0, Math.PI * 2);
    context.stroke();
  }
}

export default function LightMaskPage() {
  const [params, setParams] = useState(defaultMaskParams);
  const [map, setMap] = useState<IlluminationMap | null>(null);
  const [busy, setBusy] = useState<null | "trace" | "design" | "stl">(null);
  const [progress, setProgress] = useState("");
  const [readout, setReadout] = useState<string | null>(null);
  const [download, setDownload] = useState<{ url: string; stats: MaskPrintStats } | null>(null);
  const wallCanvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (wallCanvas.current && map) drawWall(wallCanvas.current, map, params);
  }, [map, params]);

  const trace = (nextParams: MaskParams = params) => {
    const result = simulateIlluminance(nextParams);
    setMap(result);
    setReadout(
      `${nextParams.style} mask, ${maskHoles(nextParams.style, nextParams.holes, nextParams.holeRadius, nextParams.patternRadius).length} apertures: ` +
      `pattern contrast ${result.contrast.toFixed(2)}, symmetry ${(result.symmetry * 100).toFixed(0)} %, ` +
      `lit coverage ${(result.coverage * 100).toFixed(0)} % of the wall, elegance ${(eleganceScore(result) * 100).toFixed(0)} / 100.`,
    );
  };

  const runTrace = () => {
    if (busy) return;
    setBusy("trace");
    setProgress("Tracing 45,000 rays…");
    setTimeout(() => {
      trace();
      setBusy(null);
      setProgress("");
    }, 30);
  };

  const runDesign = () => {
    if (busy) return;
    setBusy("design");
    setProgress("Scoring mask candidates…");
    setTimeout(() => {
      const design = designMask(params, { rays: 15000, resolution: 64 });
      setParams(design.params);
      setMap(simulateIlluminance(design.params));
      setReadout(
        `Best of ${design.candidates} candidates: ${design.params.style} with ${design.params.holes} holes of ${(design.params.holeRadius).toFixed(1)} mm — ` +
        `elegance ${(design.score * 100).toFixed(0)} / 100. Download the printable mask below.`,
      );
      setBusy(null);
      setProgress("");
    }, 30);
  };

  const runExport = async () => {
    if (busy) return;
    setBusy("stl");
    setProgress("Building the printable solid…");
    try {
      const { data, stats } = await buildMaskSTL(params);
      const blob = new Blob([data.slice()], { type: "model/stl" });
      setDownload({ url: URL.createObjectURL(blob), stats });
    } catch {
      setReadout("The current mask could not be turned into a printable solid. Try different hole sizes.");
    } finally {
      setBusy(null);
      setProgress("");
    }
  };

  const setStyle = (style: MaskStyle) => {
    const next = { ...params, style };
    setParams(next);
    trace(next);
  };

  return (
    <div className="pa-page sim-page">
      <header className="pa-header">
        <Link className="pa-home" href="/"><ArrowLeft size={14} aria-hidden="true" /> meshPotato</Link>
        <div className="pa-title">
          <h1><Lightbulb size={18} aria-hidden="true" /> Light mask studio</h1>
          <p>Physically based illumination design: trace rays from a Lambertian bulb through a pierced mask onto the wall.</p>
        </div>
      </header>
      <div className="pa-panel sim-panel">
        <section className="sim-controls" aria-label="Mask parameters">
          <div className="sim-styles" role="group" aria-label="Mask style">
            {(["petals", "rings", "spiral"] as MaskStyle[]).map(style => (
              <button key={style} type="button" className={style === params.style ? "selected" : ""} onClick={() => setStyle(style)}>{style}</button>
            ))}
          </div>
          <label>Hole count <output>{params.holes}</output>
            <input type="range" min={4} max={12} step={1} value={params.holes} onChange={event => setParams(current => ({ ...current, holes: Number(event.target.value) }))} />
          </label>
          <label>Hole radius <output>{params.holeRadius.toFixed(1)} mm</output>
            <input type="range" min={3} max={14} step={0.5} value={params.holeRadius} onChange={event => setParams(current => ({ ...current, holeRadius: Number(event.target.value) }))} />
          </label>
          <label>Pattern radius <output>{params.patternRadius.toFixed(0)} mm</output>
            <input type="range" min={30} max={80} step={5} value={params.patternRadius} onChange={event => setParams(current => ({ ...current, patternRadius: Number(event.target.value) }))} />
          </label>
          <label>Mask-to-wall distance <output>{params.wallDistance.toFixed(0)} mm</output>
            <input type="range" min={200} max={900} step={20} value={params.wallDistance} onChange={event => setParams(current => ({ ...current, wallDistance: Number(event.target.value) }))} />
          </label>
          <div className="sim-actions">
            <button type="button" className="sim-button" onClick={runTrace} disabled={busy !== null}>
              {busy === "trace" ? <LoaderCircle className="pa-spinner" size={15} aria-hidden="true" /> : <Lightbulb size={15} aria-hidden="true" />}
              Trace illumination
            </button>
            <button type="button" className="sim-button" onClick={runDesign} disabled={busy !== null}>
              {busy === "design" ? <LoaderCircle className="pa-spinner" size={15} aria-hidden="true" /> : <Sparkles size={15} aria-hidden="true" />}
              Design an elegant mask
            </button>
            <button type="button" className="sim-button" onClick={runExport} disabled={busy !== null}>
              {busy === "stl" ? <LoaderCircle className="pa-spinner" size={15} aria-hidden="true" /> : <Download size={15} aria-hidden="true" />}
              Download mask STL
            </button>
          </div>
        </section>
        {progress && <p className="sim-progress" role="status">{progress}</p>}
        <figure className="sim-figure sim-wall-figure">
          <canvas ref={wallCanvas} width={120} height={120} className="sim-canvas sim-wall" aria-label="Simulated wall illumination behind the light mask" role="img" />
          <figcaption>Wall illuminance · soft shadows from the extended bulb source</figcaption>
        </figure>
        {readout && <p className="sim-readout" role="status">{readout}</p>}
        {download && (
          <a className="pa-download" href={download.url} download={`light-mask-${params.style}.stl`}>
            <Download size={15} aria-hidden="true" />
            light-mask-{params.style}.stl · {download.stats.widthMm} × {download.stats.depthMm} × {download.stats.heightMm} mm
            {download.stats.fitsBed ? "" : " · exceeds the 220 × 220 × 250 mm bed"}
          </a>
        )}
        <p className="sim-note">
          Rays are sampled on the spherical bulb with Lambertian emission; each ray is blocked by the mask plate, passes through
          an aperture, and deposits energy with the inverse-square and cosine laws — so penumbrae and the ambient spill around
          the plate emerge from the geometry. The exported STL is a {maskRadius(params).toFixed(0)} mm shade plate with a collar that clips over the bulb socket.
        </p>
      </div>
    </div>
  );
}
