"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { ArrowLeft, Download, Lightbulb, LightbulbOff, LoaderCircle, Sparkles } from "lucide-react";
import en from "../i18n/en.json";
import zh from "../i18n/zh.json";
import type { MaskExportRequest, MaskExportResponse, MaskSolidRequest, MaskSolidResponse } from "./buildMaskSolid.worker";
import type { WallProjectionRequest, WallWorkerRequest, WallWorkerResponse } from "./wallProjection.worker";
import { applyLandingLanguage, getLandingLanguage, type LandingLanguage } from "@/lib/landing-language";
import {
  clampMoireShadeParams,
  clampWaveShadeParams,
  defaultMaskParams,
  defaultMoireShadeParams,
  defaultWaveShadeParams,
  moireCavityRadius,
  moireShellClearance,
  shadeStyles,
  waveCavityRadius,
  waveShadeSupportFree,
  type IlluminationMap,
  type MaskParams,
  type MaskPrintStats,
  type MaskSolid,
  type MoireShadeParams,
  type WaveShadeParams,
} from "@/lib/light-mask";

const MaskScene = dynamic(() => import("@/components/mask-scene"), { ssr: false });
const studioCopy = { en: en.lightMask, zh: zh.lightMask };
const WARM_STOPS = [[229, 232, 235], [240, 182, 118], [215, 125, 48], [158, 65, 14]];

function drawWall(canvas: HTMLCanvasElement, map: IlluminationMap) {
  const context = canvas.getContext("2d");
  if (!context) return;
  const { columns, rows, energy, peak } = map;
  canvas.width = columns;
  canvas.height = rows;
  const image = context.createImageData(columns, rows);
  for (let i = 0; i < energy.length; i++) {
    const intensity = Math.pow(energy[i] / (peak || 1), 0.55) * (WARM_STOPS.length - 1);
    const stop = Math.min(WARM_STOPS.length - 2, Math.floor(intensity));
    for (let c = 0; c < 3; c++) {
      const from = WARM_STOPS[stop][c];
      image.data[i * 4 + c] = from + (WARM_STOPS[stop + 1][c] - from) * (intensity - stop);
    }
    image.data[i * 4 + 3] = 255;
  }
  context.putImageData(image, 0, 0);
}

function Slider({ label, display, value, min, max, step, disabled, onChange }: {
  label: string; display: string | number; value: number; min: number; max: number; step: number;
  disabled: boolean; onChange: (value: number) => void;
}) {
  return <label className="sim-slider">
    <span>{label}</span><output>{display}</output>
    <input type="range" aria-label={label} min={min} max={max} step={step} disabled={disabled} value={value}
      onChange={event => onChange(Number(event.target.value))} />
  </label>;
}

export default function LightMaskPage() {
  const [language, setLanguage] = useState<LandingLanguage | null>(null);
  const copy = studioCopy[language ?? "en"];
  const [params, setParams] = useState(defaultMaskParams);
  const [waveInput, setWave] = useState<WaveShadeParams>(defaultWaveShadeParams);
  const [moire, setMoire] = useState<Pick<MoireShadeParams, "gap" | "beat">>({
    gap: defaultMoireShadeParams.gap, beat: defaultMoireShadeParams.beat,
  });
  const [preview, setPreview] = useState<{ key: string; kind: MaskSolidRequest["kind"]; solid: MaskSolid | null; failed: boolean } | null>(null);
  const [projection, setProjection] = useState<{ key: string; map: IlluminationMap | null; failed: boolean } | null>(null);
  const [bulbOn, setBulbOn] = useState(true);
  const [view, setView] = useState<"model" | "wall">("model");
  const [busy, setBusy] = useState<"suggest" | "export" | null>(null);
  const [message, setMessage] = useState<"suggested" | "suggestError" | "exportError" | null>(null);
  const [download, setDownload] = useState<{ url: string; stats: MaskPrintStats } | null>(null);
  const actionWorker = useRef<Worker | null>(null);
  const wallCanvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => setLanguage(getLandingLanguage(window)), []);
  useEffect(() => {
    if (language) return applyLandingLanguage(document.documentElement, window, language);
  }, [language]);
  useEffect(() => () => actionWorker.current?.terminate(), []);
  useEffect(() => () => {
    if (download) URL.revokeObjectURL(download.url);
  }, [download]);

  const { style, holes, holeRadius, patternRadius, wallDistance, bulbRadius } = params;
  const isWave = style === "wave";
  const isMoire = style === "moire";
  const isShade = isWave || isMoire;
  const wave = useMemo(() => clampWaveShadeParams(waveInput), [waveInput]);
  const moireParams = useMemo(() => clampMoireShadeParams({ ...waveInput, ...moire }), [waveInput, moire]);
  const shade = isMoire ? moireParams : wave;
  const shape = useMemo(() => ({ style, holes, holeRadius, patternRadius }), [style, holes, holeRadius, patternRadius]);
  const request = useMemo<MaskSolidRequest>(() => isWave
    ? { kind: "wave", params: wave }
    : isMoire
      ? { kind: "moire", params: moireParams }
      : { kind: "mask", params: shape }, [isWave, isMoire, shape, wave, moireParams]);
  const maxBulbRadius = Math.max(1, Math.min(35, Math.floor(isWave
    ? waveCavityRadius(wave) - 2
    : isMoire ? moireCavityRadius(moireParams) - 2 : 35)));
  const visualBulbRadius = Math.min(bulbRadius, maxBulbRadius);
  const wallRequest = useMemo<WallProjectionRequest>(() => {
    const options = { distance: wallDistance, bulbRadius: visualBulbRadius };
    return isWave ? { kind: "wave", params: wave, options }
      : isMoire ? { kind: "moire", params: moireParams, options }
        : { kind: "mask", params };
  }, [isWave, isMoire, params, wave, moireParams, wallDistance, visualBulbRadius]);
  const previewKey = JSON.stringify(request);
  const wallKey = JSON.stringify(wallRequest);
  const previewPending = preview?.key !== previewKey;
  const wallPending = projection?.key !== wallKey;
  const displayedSolid = preview?.kind === request.kind ? preview.solid : null;
  const displayedWall = projection?.map;

  useEffect(() => {
    let cancelled = false;
    let worker: Worker | undefined;
    const finish = (solid: MaskSolidResponse) => {
      if (cancelled) return;
      setPreview(previous => ({
        key: previewKey, kind: request.kind, failed: !solid,
        solid: solid ?? (previous?.kind === request.kind ? previous.solid : null),
      }));
      worker?.terminate();
    };
    const timeout = setTimeout(() => {
      try {
        worker = new Worker(new URL("./buildMaskSolid.worker.ts", import.meta.url));
        worker.onmessage = ({ data }: MessageEvent<MaskSolidResponse>) => finish(data);
        worker.onerror = () => finish(null);
        worker.postMessage(request);
      } catch { finish(null); }
    }, 110);
    return () => {
      cancelled = true;
      clearTimeout(timeout);
      worker?.terminate();
    };
  }, [request, previewKey]);

  useEffect(() => {
    let cancelled = false;
    let worker: Worker | undefined;
    const finish = (map: IlluminationMap | null) => {
      if (cancelled) return;
      setProjection(previous => ({ key: wallKey, map: map ?? previous?.map ?? null, failed: !map }));
      worker?.terminate();
    };
    const timeout = setTimeout(() => {
      try {
        worker = new Worker(new URL("./wallProjection.worker.ts", import.meta.url));
        worker.onmessage = ({ data }: MessageEvent<WallWorkerResponse>) => finish(data && "map" in data ? data.map : null);
        worker.onerror = () => finish(null);
        worker.postMessage(wallRequest);
      } catch { finish(null); }
    }, 85);
    return () => {
      cancelled = true;
      clearTimeout(timeout);
      worker?.terminate();
    };
  }, [wallRequest, wallKey]);

  useEffect(() => {
    if (wallCanvas.current && displayedWall) drawWall(wallCanvas.current, displayedWall);
  }, [displayedWall]);

  const clearActionResult = () => {
    setMessage(null);
    setDownload(null);
  };
  const changeParams = (changes: Partial<MaskParams>) => {
    setParams(current => ({ ...current, ...changes }));
    clearActionResult();
  };
  const changeWave = (changes: Partial<WaveShadeParams>) => {
    setWave(current => ({ ...current, ...changes }));
    clearActionResult();
  };
  const changeMoire = (changes: Partial<Pick<MoireShadeParams, "gap" | "beat">>) => {
    setMoire(current => ({ ...current, ...changes }));
    clearActionResult();
  };

  const runDesign = () => {
    if (actionWorker.current) return;
    clearActionResult();
    setBusy("suggest");
    const finish = (result: MaskParams | null) => {
      actionWorker.current?.terminate();
      actionWorker.current = null;
      setBusy(null);
      setMessage(result ? "suggested" : "suggestError");
      if (result) setParams(result);
    };
    try {
      const worker = new Worker(new URL("./wallProjection.worker.ts", import.meta.url));
      actionWorker.current = worker;
      worker.onmessage = ({ data }: MessageEvent<WallWorkerResponse>) => finish(data && "suggestion" in data ? data.suggestion : null);
      worker.onerror = () => finish(null);
      worker.postMessage({ kind: "suggest", params } satisfies WallWorkerRequest);
    } catch { finish(null); }
  };

  const runExport = () => {
    if (actionWorker.current) return;
    clearActionResult();
    setBusy("export");
    const finish = (file: MaskExportResponse) => {
      actionWorker.current?.terminate();
      actionWorker.current = null;
      setBusy(null);
      if (!file) { setMessage("exportError"); return; }
      const url = URL.createObjectURL(new Blob([file.data.slice()], { type: "model/stl" }));
      setDownload({ url, stats: file.stats });
      const link = document.createElement("a");
      link.href = url;
      link.download = `light-mask-${style}.stl`;
      link.click();
    };
    try {
      const worker = new Worker(new URL("./buildMaskSolid.worker.ts", import.meta.url));
      actionWorker.current = worker;
      worker.onmessage = ({ data }: MessageEvent<MaskExportResponse>) => finish(data);
      worker.onerror = () => finish(null);
      worker.postMessage({ kind: "export", shape: request } satisfies MaskExportRequest);
    } catch { finish(null); }
  };

  const locked = busy !== null;
  const units = (value: number, places = 0) => `${value.toFixed(places)} mm`;
  const slider = (label: string, value: number, display: string | number, min: number, max: number, step: number, onChange: (value: number) => void) =>
    <Slider {...{ label, value, display, min, max, step, onChange }} disabled={locked} />;

  return <main className="light-mask-studio">
    <header className="sim-header">
      <Link className="sim-home" href="/"><ArrowLeft size={16} aria-hidden="true" /> meshPotato</Link>
      <button className="sim-language" type="button" lang={language === "zh" ? "en" : "zh-Hant"} onClick={() => setLanguage(language === "zh" ? "en" : "zh")}>
        {language === "zh" ? zh.langSwitch.to : en.langSwitch.to}
      </button>
      <div className="sim-title">
        <h1>{copy.title}</h1>
        <p>{copy.intro}</p>
      </div>
      <div className="sim-tools">
        <button type="button" className="sim-button sim-bulb" onClick={() => setBulbOn(on => !on)} aria-pressed={bulbOn}>
          {bulbOn ? <Lightbulb size={17} aria-hidden="true" /> : <LightbulbOff size={17} aria-hidden="true" />}
          {bulbOn ? copy.bulbOn : copy.bulbOff}
        </button>
        <button type="button" className="sim-button" onClick={runExport} disabled={locked}>
          {busy === "export" ? <LoaderCircle className="pa-spinner" size={17} aria-hidden="true" /> : <Download size={17} aria-hidden="true" />}
          {busy === "export" ? copy.building : copy.download}
        </button>
      </div>
    </header>
    <div className="sim-panel">
      <div className="sim-styles" role="group" aria-label={copy.styles}>
        {shadeStyles.map(choice => <button key={choice} type="button"
          aria-pressed={choice === style} disabled={locked} onClick={() => changeParams({ style: choice })}>
          {copy.style[choice]}
        </button>)}
      </div>
      <div className="sim-split">
        <section className="sim-controls" aria-labelledby="studio-settings">
          <h2 id="studio-settings">{copy.settings}</h2>
          {style === "petals" && slider(copy.holeCount, holes, holes, 4, 12, 1, holes => changeParams({ holes }))}
          {!isShade && slider(copy.holeSize, holeRadius, units(holeRadius, 1), 3, 14, 0.5, holeRadius => changeParams({ holeRadius }))}
          {!isShade && slider(copy.patternSize, patternRadius, units(patternRadius), 30, 80, 5, patternRadius => changeParams({ patternRadius }))}
          {isShade && slider(copy.baseRadius, shade.baseRadius, units(shade.baseRadius), 30, 80, 1, baseRadius => changeWave({ baseRadius }))}
          {isShade && slider(copy.height, shade.height, units(shade.height), 60, 200, 5, height => changeWave({ height }))}
          {isShade && slider(copy.waist, shade.waist, `${shade.waist > 0 ? "+" : ""}${units(shade.waist)}`,
            isMoire ? clampMoireShadeParams({ ...moireParams, waist: -20 }).waist : -20,
            clampWaveShadeParams({ ...shade, waist: 20 }).waist, 1, waist => changeWave({ waist }))}
          {isShade && slider(copy.waves, shade.waves, shade.waves, 3, 16, 1, waves => changeWave({ waves }))}
          {isShade && slider(copy.waveDepth, shade.amplitude, units(shade.amplitude, 1), 0,
            isMoire ? clampMoireShadeParams({ ...moireParams, amplitude: 15 }).amplitude : 15, 0.5, amplitude => changeWave({ amplitude }))}
          {isShade && slider(copy.twist, shade.twist, `${shade.twist.toFixed(1)} ${copy.turns}`, 0, 3, 0.1, twist => changeWave({ twist }))}
          {isMoire && slider(copy.gap, moireParams.gap, units(moireShellClearance(moireParams)), 10,
            clampMoireShadeParams({ ...moireParams, gap: 30 }).gap, 1, gap => changeMoire({ gap }))}
          {isMoire && slider(copy.arms, moireParams.beat, moireParams.beat, 1, 3, 1, beat => changeMoire({ beat }))}
          {slider(copy.bulbSize, visualBulbRadius, units(visualBulbRadius), Math.min(2, maxBulbRadius), maxBulbRadius, 1, bulbRadius => changeParams({ bulbRadius }))}
          {slider(copy.wallDistance, wallDistance, units(wallDistance), 200, 900, 20, wallDistance => changeParams({ wallDistance }))}
          {!isShade && <button className="sim-button sim-secondary" type="button" onClick={runDesign} disabled={locked}>
            {busy === "suggest" ? <LoaderCircle className="pa-spinner" size={16} aria-hidden="true" /> : <Sparkles size={16} aria-hidden="true" />}
            {busy === "suggest" ? copy.finding : copy.findPattern}
          </button>}
          {message && <p className="sim-readout" role="status">{copy[message]}</p>}
          {download && <div className="sim-readout" role="status">
            <a href={download.url} download={`light-mask-${style}.stl`}>{copy.download} · {download.stats.widthMm} × {download.stats.depthMm} × {download.stats.heightMm} mm</a>
            {!download.stats.fitsBed && <p>{copy.tooLarge}</p>}
          </div>}
          <p className="sim-note">{copy.printNote}{isShade && ` ${waveShadeSupportFree(shade) ? copy.flangeSupport : copy.wallSupport}`}</p>
        </section>
        <section className="sim-results" data-view={view} aria-label={copy.views}>
          <div className="sim-view-switch" role="group" aria-label={copy.views}>
            <button type="button" aria-pressed={view === "model"} onClick={() => setView("model")}>{copy.model}</button>
            <button type="button" aria-pressed={view === "wall"} onClick={() => setView("wall")}>{copy.wall}</button>
          </div>
          <figure className="sim-scene-figure">
            <h2>{copy.model}</h2>
            <div className="sim-media">
              <MaskScene solid={displayedSolid} bulbOn={bulbOn} bulbRadius={visualBulbRadius}
                bulbY={isShade ? shade.height * 0.45 : undefined} label={copy.modelLabel} unavailable={copy.noWebGL} />
              {(previewPending || preview?.failed) && <p className="sim-badge" role="status">{previewPending ? copy.updating : copy.shapeError}</p>}
            </div>
            <figcaption>{copy.orbit}</figcaption>
          </figure>
          <figure className="sim-wall-figure">
            <h2>{copy.wall}</h2>
            <div className="sim-media sim-wall-frame">
              <canvas ref={wallCanvas} className="sim-wall" data-lit={bulbOn} aria-label={copy.wallLabel} role="img" />
              {bulbOn && (wallPending || projection?.failed || displayedWall?.peak === 0) &&
                <p className="sim-badge" role="status">{wallPending ? copy.updating : projection?.failed ? copy.wallError : copy.noLight}</p>}
              {!bulbOn && <p className="sim-badge">{copy.bulbOff}</p>}
            </div>
            <figcaption>{copy.live}</figcaption>
          </figure>
        </section>
      </div>
    </div>
  </main>;
}
