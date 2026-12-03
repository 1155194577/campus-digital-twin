"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { ArrowLeft, Download, Lightbulb, LightbulbOff, LoaderCircle, Sparkles } from "lucide-react";
import type { MaskSolidRequest, MaskSolidResponse } from "./buildMaskSolid.worker";
import {
  buildMaskSTL,
  buildMoireShadeSTL,
  buildWaveShadeSTL,
  clampMoireShadeParams,
  clampWaveShadeParams,
  defaultMaskParams,
  defaultMoireShadeParams,
  defaultTraceRays,
  defaultWaveShadeParams,
  designMask,
  eleganceScore,
  maskHoles,
  maskRadius,
  moireCavityRadius,
  moireOpenFraction,
  moireSlitRows,
  moireShellClearance,
  simulateIlluminance,
  simulateMoireProjection,
  waveCavityRadius,
  waveShadeOverhang,
  waveShadeSupportFree,
  shadeStyles,
  type IlluminationMap,
  type MaskParams,
  type MaskPrintStats,
  type MaskSolid,
  type MaskStyle,
  type MoireShadeParams,
  type WaveShadeParams,
} from "@/lib/light-mask";

const MaskScene = dynamic(() => import("@/components/mask-scene"), { ssr: false });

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
  canvas.width = columns;
  canvas.height = rows;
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
  const [busy, setBusy] = useState<null | "trace" | "design" | "project" | "stl">(null);
  const [progress, setProgress] = useState("");
  const [readout, setReadout] = useState<string | null>(null);
  const [download, setDownload] = useState<{ url: string; stats: MaskPrintStats } | null>(null);
  const [waveInput, setWave] = useState<WaveShadeParams>(defaultWaveShadeParams);
  const [moire, setMoire] = useState<Pick<MoireShadeParams, "gap" | "beat">>({
    gap: defaultMoireShadeParams.gap,
    beat: defaultMoireShadeParams.beat,
  });
  const [preview, setPreview] = useState<{ key: string; solid: MaskSolid | null } | null>(null);
  const [bulbOn, setBulbOn] = useState(true);
  const wallCanvas = useRef<HTMLCanvasElement>(null);
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { style, holes, holeRadius, patternRadius } = params;
  const isWave = style === "wave";
  const isMoire = style === "moire";
  const isWaveOrMoire = isWave || isMoire;
  const wave = useMemo(() => clampWaveShadeParams(waveInput), [waveInput]);
  const moireParams = useMemo<MoireShadeParams>(
    () => clampMoireShadeParams({ ...waveInput, ...moire }),
    [waveInput, moire],
  );
  const shade = isMoire ? moireParams : wave;
  const shape = useMemo(() => ({ style, holes, holeRadius, patternRadius }), [style, holes, holeRadius, patternRadius]);
  const request = useMemo<MaskSolidRequest>(
    () => (isWave
      ? { kind: "wave", params: wave }
      : isMoire
        ? { kind: "moire", params: moireParams }
        : { kind: "mask", params: shape }),
    [isWave, isMoire, shape, wave, moireParams],
  );
  // The bulb must fit inside the shade's cavity; keep the visual size honest.
  const visualBulbRadius = Math.max(1, isWave
    ? Math.min(params.bulbRadius, waveCavityRadius(wave) - 2)
    : isMoire
      ? Math.min(params.bulbRadius, moireCavityRadius(moireParams) - 2)
      : params.bulbRadius);
  const previewKey = useMemo(() => `${request.kind}:${JSON.stringify(request.params)}`, [request]);
  const currentPreview = preview?.key === previewKey ? preview : null;

  useEffect(() => {
    let cancelled = false;
    let worker: Worker | null = null;
    const finish = (solid: MaskSolid | null) => {
      if (!cancelled) setPreview({ key: previewKey, solid });
      worker?.terminate();
      worker = null;
    };
    const timer = setTimeout(() => {
      try {
        worker = new Worker(new URL("./buildMaskSolid.worker.ts", import.meta.url));
        worker.onmessage = ({ data }: MessageEvent<MaskSolidResponse>) => finish(data);
        worker.onerror = () => finish(null);
        worker.postMessage(request);
      } catch {
        finish(null);
      }
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      worker?.terminate();
    };
  }, [request, previewKey]);

  useEffect(() => {
    const canvas = wallCanvas.current;
    if (!canvas) return;
    if (map) drawWall(canvas, map, params);
    else canvas.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
  }, [map, params]);
  useEffect(() => () => {
    if (download) URL.revokeObjectURL(download.url);
  }, [download]);
  useEffect(() => () => {
    if (pending.current !== null) clearTimeout(pending.current);
  }, []);

  const changeParams = (changes: Partial<MaskParams>) => {
    setParams(current => ({ ...current, ...changes }));
    setMap(null);
    setReadout(null);
    setDownload(null);
  };

  const changeWave = (changes: Partial<WaveShadeParams>) => {
    setWave(current => {
      const next = { ...current, ...changes };
      return isMoire ? next : clampWaveShadeParams(next);
    });
    setMap(null);
    setReadout(null);
    setDownload(null);
  };

  const changeMoire = (changes: Partial<Pick<MoireShadeParams, "gap" | "beat">>) => {
    setMoire(current => ({ ...current, ...changes }));
    setMap(null);
    setReadout(null);
    setDownload(null);
  };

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
    setProgress(`Tracing ${defaultTraceRays.toLocaleString("en")} rays…`);
    pending.current = setTimeout(() => {
      trace();
      setBusy(null);
      setProgress("");
    }, 30);
  };

  const runProject = () => {
    if (busy) return;
    setBusy("project");
    setProgress("Projecting the moiré lattices onto the wall…");
    pending.current = setTimeout(() => {
      const projection = simulateMoireProjection(moireParams, { distance: params.wallDistance, bulbRadius: visualBulbRadius });
      setMap(projection);
      setReadout(
        `Two slit lattices (${moireParams.waves} outer + ${moireParams.waves + moireParams.beat} inner waves) beat into ` +
        `${moireParams.beat} moiré arm${moireParams.beat > 1 ? "s" : ""}: pattern contrast ${projection.contrast.toFixed(2)}, ` +
        `${(projection.coverage * 100).toFixed(0)} % of the wall lit through aligned slits, ` +
        `${(moireOpenFraction(moireParams) * 100).toFixed(0)} % of each shell cut away.`,
      );
      setBusy(null);
      setProgress("");
    }, 30);
  };

  const runDesign = () => {
    if (busy) return;
    setBusy("design");
    setProgress("Scoring mask candidates…");
    pending.current = setTimeout(() => {
      const design = designMask(params, { rays: 65536, resolution: 64, preview: {} });
      setParams(design.params);
      setDownload(null);
      setMap(design.map);
      const apertures = maskHoles(design.params.style, design.params.holes, design.params.holeRadius, design.params.patternRadius).length;
      const choice = design.params === params ? "Kept the current mask" : "Selected a new mask";
      setReadout(
        `${choice} after screening ${design.candidates} candidates: ${design.params.style} with ${apertures} apertures — ` +
        `elegance ${(design.score * 100).toFixed(0)} / 100 at preview resolution. Select Download mask STL to export it.`,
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
      const { data, stats } = isWave
        ? await buildWaveShadeSTL(wave)
        : isMoire
          ? await buildMoireShadeSTL(moireParams)
          : await buildMaskSTL(params);
      const blob = new Blob([data.slice()], { type: "model/stl" });
      setDownload({ url: URL.createObjectURL(blob), stats });
    } catch {
      setReadout(isWaveOrMoire
        ? "The current shade could not be turned into a printable solid. Try gentler parameters."
        : "The current mask could not be turned into a printable solid. Try different hole sizes.");
    } finally {
      setBusy(null);
      setProgress("");
    }
  };

  const setStyle = (style: MaskStyle) => {
    const next = { ...params, style };
    changeParams({ style });
    if (style !== "wave" && style !== "moire") trace(next);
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
      <div className="pa-panel sim-panel sim-wide">
        {progress && <p className="sim-progress" role="status">{progress}</p>}
        <div className="sim-split">
        <section className="sim-controls" aria-label="Mask parameters">
          <div className="sim-styles" role="group" aria-label="Mask style">
            {shadeStyles.map(style => (
              <button key={style} type="button" className={style === params.style ? "selected" : ""} aria-pressed={style === params.style} disabled={busy !== null} onClick={() => setStyle(style)}>{style}</button>
            ))}
          </div>
          {params.style === "petals" && <label>Outer hole count <output>{params.holes}</output>
            <input type="range" min={4} max={12} step={1} disabled={busy !== null} value={params.holes} onChange={event => changeParams({ holes: Number(event.target.value) })} />
          </label>}
          {!isWaveOrMoire && <label>Target hole radius <output>{params.holeRadius.toFixed(1)} mm</output>
            <input type="range" min={3} max={14} step={0.5} disabled={busy !== null} value={params.holeRadius} onChange={event => changeParams({ holeRadius: Number(event.target.value) })} />
          </label>}
          {!isWaveOrMoire && <label>Pattern radius <output>{params.patternRadius.toFixed(0)} mm</output>
            <input type="range" min={30} max={80} step={5} disabled={busy !== null} value={params.patternRadius} onChange={event => changeParams({ patternRadius: Number(event.target.value) })} />
          </label>}
          <label>Emitting bulb radius <output>{params.bulbRadius.toFixed(0)} mm</output>
            <input type="range" min={2} max={35} step={1} disabled={busy !== null} value={params.bulbRadius} onChange={event => changeParams({ bulbRadius: Number(event.target.value) })} />
          </label>
          {!isWave && <label>Mask-to-wall distance <output>{params.wallDistance.toFixed(0)} mm</output>
            <input type="range" min={200} max={900} step={20} disabled={busy !== null} value={params.wallDistance} onChange={event => changeParams({ wallDistance: Number(event.target.value) })} />
          </label>}
          {isWaveOrMoire && <label>Base radius <output>{wave.baseRadius.toFixed(0)} mm</output>
            <input type="range" min={30} max={80} step={1} disabled={busy !== null} value={wave.baseRadius} onChange={event => changeWave({ baseRadius: Number(event.target.value) })} />
          </label>}
          {isWaveOrMoire && <label>Waist curvature B <output>{shade.waist > 0 ? `+${shade.waist.toFixed(0)}` : shade.waist.toFixed(0)} mm</output>
            <input type="range" min={isMoire ? clampMoireShadeParams({ ...moireParams, waist: -20 }).waist : -20} max={clampWaveShadeParams({ ...shade, waist: 20 }).waist} step={1} disabled={busy !== null} value={shade.waist} onChange={event => changeWave({ waist: Number(event.target.value) })} />
          </label>}
          {isWaveOrMoire && <label>Wave count n <output>{wave.waves}</output>
            <input type="range" min={3} max={16} step={1} disabled={busy !== null} value={wave.waves} onChange={event => changeWave({ waves: Number(event.target.value) })} />
          </label>}
          {isWaveOrMoire && <label>Wave amplitude A <output>{shade.amplitude.toFixed(1)} mm</output>
            <input type="range" min={0} max={isMoire ? clampMoireShadeParams({ ...moireParams, amplitude: 15 }).amplitude : 15} step={0.5} disabled={busy !== null} value={shade.amplitude} onChange={event => changeWave({ amplitude: Number(event.target.value) })} />
          </label>}
          {isWaveOrMoire && <label>Helical twist k <output>{wave.twist.toFixed(1)} turns</output>
            <input type="range" min={0} max={3} step={0.1} disabled={busy !== null} value={wave.twist} onChange={event => changeWave({ twist: Number(event.target.value) })} />
          </label>}
          {isWaveOrMoire && <label>Height H <output>{wave.height.toFixed(0)} mm</output>
            <input type="range" min={60} max={200} step={5} disabled={busy !== null} value={wave.height} onChange={event => changeWave({ height: Number(event.target.value) })} />
          </label>}
          {isMoire && <label>Shell clearance gap <output>{moireShellClearance(moireParams).toFixed(0)} mm minimum</output>
            <input type="range" min={10} max={clampMoireShadeParams({ ...moireParams, gap: 30 }).gap} step={1} disabled={busy !== null} value={moireParams.gap} onChange={event => changeMoire({ gap: Number(event.target.value) })} />
          </label>}
          {isMoire && <label>Moiré beat <output>{moire.beat} arm{moire.beat > 1 ? "s" : ""}</output>
            <input type="range" min={1} max={3} step={1} disabled={busy !== null} value={moire.beat} onChange={event => changeMoire({ beat: Number(event.target.value) })} />
          </label>}
          <div className="sim-actions">
            {!isWaveOrMoire && <button type="button" className="sim-button" onClick={runTrace} disabled={busy !== null}>
              {busy === "trace" ? <LoaderCircle className="pa-spinner" size={15} aria-hidden="true" /> : <Lightbulb size={15} aria-hidden="true" />}
              Trace illumination
            </button>}
            {isMoire && <button type="button" className="sim-button" onClick={runProject} disabled={busy !== null}>
              {busy === "project" ? <LoaderCircle className="pa-spinner" size={15} aria-hidden="true" /> : <Sparkles size={15} aria-hidden="true" />}
              Project the moiré
            </button>}
            {!isWaveOrMoire && <button type="button" className="sim-button" onClick={runDesign} disabled={busy !== null}>
              {busy === "design" ? <LoaderCircle className="pa-spinner" size={15} aria-hidden="true" /> : <Sparkles size={15} aria-hidden="true" />}
              Design an elegant mask
            </button>}
            <button type="button" className="sim-button" onClick={runExport} disabled={busy !== null}>
              {busy === "stl" ? <LoaderCircle className="pa-spinner" size={15} aria-hidden="true" /> : <Download size={15} aria-hidden="true" />}
              Download mask STL
            </button>
            <button type="button" className="sim-button sim-bulb" onClick={() => setBulbOn(on => !on)} aria-pressed={bulbOn}>
              {bulbOn ? <Lightbulb size={15} aria-hidden="true" /> : <LightbulbOff size={15} aria-hidden="true" />}
              {bulbOn ? "Bulb on" : "Bulb off"}
            </button>
          </div>
        </section>
        <figure className="sim-scene-figure">
          <MaskScene solid={currentPreview?.solid ?? null} bulbOn={bulbOn} bulbRadius={visualBulbRadius} bulbY={isWaveOrMoire ? wave.height * 0.45 : undefined} />
          {!currentPreview?.solid && <p className="sim-progress" role="status">
            {currentPreview ? "The 3D shade could not be built. Try different settings." : "Building the 3D shade…"}
          </p>}
          <figcaption>3D shade preview · drag to orbit, scroll to zoom · a point light shows the shade’s shadows on the backdrop</figcaption>
        </figure>
        </div>
        {!isWave && <figure className="sim-figure sim-wall-figure">
          <canvas ref={wallCanvas} width={120} height={120} className="sim-canvas sim-wall" aria-label="Simulated wall illumination behind the light mask" role="img" />
          <figcaption>Wall illuminance · soft shadows from the extended bulb source</figcaption>
        </figure>}
        {isWave && <p className="sim-readout" role="status">
          {`r(θ, z) = R₀(z) + A·sin(nθ + kz) with R₀(z) = Rbase + B·sin(πz/H) · ` +
          `n = ${wave.waves} waves close seamlessly around the rim · ` +
          (waveShadeSupportFree(wave)
            ? `wall lean bound ${waveShadeOverhang(wave).toFixed(1)}° from vertical — passes the 45° support-free wall check`
            : `wall lean bound ${waveShadeOverhang(wave).toFixed(1)}° from vertical — exceeds the 45° support-free wall check`)}
        </p>}
        {isMoire && <p className="sim-readout" role="status">
          {`Two coaxial wavy shells share the waist profile: ${moireSlitRows(moireParams.height)} slit rows per shell, with ` +
          `${moireParams.waves} outer and ${moireParams.waves + moireParams.beat} inner windows per row, so the lattices beat into ${moireParams.beat} rotating moiré arm${moireParams.beat > 1 ? "s" : ""} · ` +
          `${moireShellClearance(moireParams)} mm minimum radial shell clearance · ` +
          `${(moireOpenFraction(moireParams) * 100).toFixed(0)} % of each shell cut away · ` +
          (waveShadeSupportFree(moireParams)
            ? `wall lean bound ${waveShadeOverhang(moireParams).toFixed(1)}° — passes the 45° support-free wall check`
            : `wall lean bound ${waveShadeOverhang(moireParams).toFixed(1)}° — exceeds the 45° support-free wall check`)}
        </p>}
        {readout && <p className="sim-readout" role="status">{readout}</p>}
        {download && (
          <a className="pa-download" href={download.url} download={`light-mask-${params.style}.stl`}>
            <Download size={15} aria-hidden="true" />
            light-mask-{params.style}.stl · {download.stats.widthMm} × {download.stats.depthMm} × {download.stats.heightMm} mm
            {download.stats.fitsBed ? "" : " · exceeds the 220 × 220 × 250 mm bed"}
          </a>
        )}
        {isWave ? <p className="sim-note">
          The wave lampshade is a cylindrical-coordinate parametric surface: the radius r(θ, z) = R₀(z) + A·sin(nθ + kz) rides on a
          sinusoidal waist profile R₀(z) = Rbase + B·sin(πz/H), so B shapes the vase from pinched to bulbous, the integer wave count n
          makes the surface close seamlessly at θ = 0 and 2π, A sets the flute depth, and the twist k helically rotates the pattern as it
          rises (k = 0 gives vertical flutes). The studio bounds the wall lean against the 45° support-free limit. This check is for the wall only;
          the circular mounting flange can still need support, so check the complete model in your slicer rather than using spiral vase mode.
          The STL is the wavy 3 mm-wall tube shown above, joined to a fixed-size socket collar and a flange whose cable bore is sized to clear the flutes.
          Check the fit and use only with a suitable low-temperature light source.
        </p> : isMoire ? <p className="sim-note">
          The moiré shade nests two coaxial wavy shells that share the waist profile and twist but carry different wave counts (n and
          n + beat), held apart by a guaranteed clearance gap so they never touch. Rows of slit windows are punched through each shell at
          its wave troughs, and light from the bulb must leave through a window in BOTH lattices: the misaligned lattices beat into rotating
          moiré arms on the wall. The “Project the moiré” button marches rays from the bulb’s apparent disk through both shells analytically
          and renders the true beat pattern with its penumbrae, magnified by the mask-to-wall distance. The exported STL contains both
          shells spliced into one printable solid, welded to the flange, socket collar and cable bore.
          Check the fit and use only with a suitable low-temperature light source.
        </p> : <p className="sim-note">
          Rays sample the apparent disk of the spherical Lambertian bulb from the wall. The bulb’s solid angle and each ray’s
          incidence angle determine the relative illuminance, including penumbrae and spill around the thin-mask approximation.
          The exported STL is the same dished solid shown above: a shade of radius {maskRadius(params).toFixed(0)} mm with the aperture
          pattern cut through its curved wall, a fixed-size socket collar and cable hole on top, 3 mm walls.
          Check the fit and use only with a suitable low-temperature light source.
        </p>}
      </div>
    </div>
  );
}
