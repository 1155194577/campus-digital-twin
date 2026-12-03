"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { ArrowLeft } from "lucide-react";
import en from "../i18n/en.json";
import zh from "../i18n/zh.json";
import { applyLandingLanguage, getLandingLanguage, type LandingLanguage } from "@/lib/landing-language";
import {
  annualEnergy,
  bestOperatingPoint,
  defaultCurveRatios,
  describeWind,
  outerRadius,
  type FlowField,
  type PowerCurvePoint,
  type SavoniusParams,
  type TurbineSimulation,
} from "@/lib/wind-turbine";
import { scheduleSimulation } from "./schedule-simulation";
import { selectAirflowFrame, type AirflowFrame } from "./airflow-preview";
import type { TurbineRequest } from "./simulateSavonius.worker";

const TurbineScene = dynamic(() => import("@/components/turbine-scene"), { ssr: false });
const studioCopy = { en: en.windTurbine, zh: zh.windTurbine };
const views = ["model", "flow", "curve"] as const;

const defaultParams = {
  windSpeed: 6,
  bucketRadius: 0.25,
  overlapRatio: 0.15,
  aspectRatio: 2,
  tipSpeedRatio: 0.3,
};

function drawField(canvas: HTMLCanvasElement, field: FlowField) {
  const context = canvas.getContext("2d");
  if (!context) return;
  const { columns, rows, speed, solid } = field;
  canvas.width = columns;
  canvas.height = rows;
  const image = context.createImageData(columns, rows);
  let peak = 0.0001;
  for (let i = 0; i < speed.length; i++) if (speed[i] > peak) peak = speed[i];
  for (let i = 0; i < columns * rows; i++) {
    const offset = i * 4;
    if (solid[i] === 1) {
      image.data[offset] = 232;
      image.data[offset + 1] = 143;
      image.data[offset + 2] = 58;
      image.data[offset + 3] = 255;
      continue;
    }
    const t = Math.min(1, speed[i] / (peak * 0.75));
    image.data[offset] = Math.round(232 - 196 * t);
    image.data[offset + 1] = Math.round(240 - 157 * t);
    image.data[offset + 2] = Math.round(250 - 104 * t);
    image.data[offset + 3] = 255;
  }
  context.putImageData(image, 0, 0);
}

function drawCurve(canvas: HTMLCanvasElement, points: PowerCurvePoint[]) {
  const { clientWidth: width, clientHeight: height } = canvas;
  if (!width || !height) return;
  const context = canvas.getContext("2d");
  if (!context) return;
  const pixelRatio = Math.min(window.devicePixelRatio, 2);
  canvas.width = width * pixelRatio;
  canvas.height = height * pixelRatio;
  context.scale(pixelRatio, pixelRatio);
  context.fillStyle = "#f4f6fa";
  context.fillRect(0, 0, width, height);
  if (!points.length) return;
  const ratios = points.map(p => p.tipSpeedRatio);
  const minLambda = Math.min(...ratios), maxLambda = Math.max(...ratios);
  const cps = points.map(p => p.powerCoefficient);
  const minCp = Math.min(0, ...cps), maxCp = Math.max(0.1, ...cps);
  const px = (lam: number) => 44 + ((lam - minLambda) / (maxLambda - minLambda || 1)) * (width - 78);
  const py = (cp: number) => height - 24 - ((cp - minCp) / (maxCp - minCp || 1)) * (height - 54);
  context.strokeStyle = "#9aa9bd";
  context.beginPath();
  context.moveTo(44, py(0));
  context.lineTo(width - 34, py(0));
  context.stroke();
  context.strokeStyle = "#244b83";
  context.lineWidth = 2;
  context.beginPath();
  points.forEach((point, index) => {
    if (index === 0) context.moveTo(px(point.tipSpeedRatio), py(point.powerCoefficient));
    else context.lineTo(px(point.tipSpeedRatio), py(point.powerCoefficient));
  });
  context.stroke();
  context.lineWidth = 1;
  context.fillStyle = "#244b83";
  context.font = "12px system-ui";
  points.forEach(point => {
    context.beginPath();
    context.arc(px(point.tipSpeedRatio), py(point.powerCoefficient), 3, 0, Math.PI * 2);
    context.fill();
  });
  context.fillStyle = "#506078";
  context.fillText("Cp", 6, 12);
  const ticks = minCp < 0 ? [minCp, 0, maxCp] : [0, maxCp];
  ticks.forEach(cp => context.fillText(cp.toFixed(2), 6, py(cp) + 4));
  context.fillText("λ", width - 14, height - 8);
  context.textAlign = "center";
  points.forEach(point => context.fillText(point.tipSpeedRatio.toFixed(1), px(point.tipSpeedRatio), height - 8));
  context.textAlign = "start";
}

type WorkerResult<T> = {
  request: TurbineRequest;
  attempt: number;
  failed: boolean;
  value: T | null;
};

function interpolate(template: string, values: Record<string, string | number>) {
  return template.replace(/\{(\w+)\}/g, (token, key: string) => String(values[key] ?? token));
}

function Slider({ label, display, value, min, max, step, onChange }: {
  label: string; display: string; value: number; min: number; max: number; step: number;
  onChange: (value: number) => void;
}) {
  return <label className="sim-slider">
    <span>{label}</span><output>{display}</output>
    <input type="range" aria-label={label} min={min} max={max} step={step} value={value}
      onChange={event => onChange(Number(event.target.value))} />
  </label>;
}

function Readout({ copy, params, simulation }: { copy: typeof en.windTurbine; params: SavoniusParams; simulation: TurbineSimulation }) {
  const height = 2 * params.aspectRatio * params.bucketRadius;
  const energy = annualEnergy({
    sweptArea: 2 * outerRadius(params.bucketRadius, params.overlapRatio) * height,
    powerCoefficient: Math.max(0, simulation.powerCoefficient),
    averageWindSpeed: params.windSpeed,
  });
  return <>
    <p>{interpolate(copy.at, {
      wind: params.windSpeed.toFixed(1), breeze: copy.wind[describeWind(params.windSpeed)], ratio: params.tipSpeedRatio.toFixed(2),
    })}</p>
    <dl>
      <dt>{copy.power}</dt><dd>{simulation.power.toFixed(1)} W</dd>
      <dt>{copy.torque}</dt><dd>{simulation.torquePerMeter.toFixed(2)} N·m/m</dd>
      <dt>{copy.height}</dt><dd>{height.toFixed(2)} m</dd>
      <dt>{copy.efficiency}</dt><dd>{simulation.powerCoefficient.toFixed(3)}</dd>
      <dt>{copy.energy}</dt><dd>{energy.kWhPerYear.toFixed(0)} kWh/yr</dd>
      <dt>{copy.reynolds}</dt><dd>{interpolate(copy.reynoldsValues, {
        model: Math.round(simulation.latticeReynolds), physical: Math.round(simulation.Reynolds / 1000),
      })}</dd>
    </dl>
  </>;
}

export default function WindTurbinePage() {
  const [language, setLanguage] = useState<LandingLanguage | null>(null);
  const copy = studioCopy[language ?? "en"];
  const [params, setParams] = useState(defaultParams);
  const [view, setView] = useState<(typeof views)[number]>("model");
  const [spinning, setSpinning] = useState(true);
  const [fieldAttempt, retryField] = useState(0);
  const [curveAttempt, retryCurve] = useState(0);
  const [frame, setFrame] = useState<AirflowFrame | null>(null);
  const [field, setField] = useState<WorkerResult<{ params: SavoniusParams; simulation: TurbineSimulation }> | null>(null);
  const [curve, setCurve] = useState<WorkerResult<PowerCurvePoint[]> | null>(null);
  const [progress, setProgress] = useState<{ request: TurbineRequest; attempt: number; count: number } | null>(null);
  const fieldCanvas = useRef<HTMLCanvasElement>(null);
  const curveCanvas = useRef<HTMLCanvasElement>(null);
  const { windSpeed, bucketRadius, overlapRatio, aspectRatio } = params;
  const fieldRequest = useMemo<TurbineRequest>(() => ({ type: "field", params }), [params]);
  const curveRequest = useMemo<TurbineRequest>(() => ({
    type: "curve", params: { windSpeed, bucketRadius, overlapRatio, aspectRatio }, ratios: defaultCurveRatios,
  }), [windSpeed, bucketRadius, overlapRatio, aspectRatio]);
  const fieldPending = field?.request !== fieldRequest || field.attempt !== fieldAttempt;
  const curvePending = curve?.request !== curveRequest || curve.attempt !== curveAttempt;
  const displayedField = selectAirflowFrame(field?.value?.simulation.field, frame, fieldPending ? fieldRequest : null, fieldAttempt);
  const points = curve?.value;
  const best = points?.length ? bestOperatingPoint(points) : null;
  const curveProgress = progress?.request === curveRequest && progress.attempt === curveAttempt ? progress.count : 0;

  useEffect(() => setLanguage(getLandingLanguage(window)), []);
  useEffect(() => {
    if (language) return applyLandingLanguage(document.documentElement, window, language);
  }, [language]);

  useEffect(() => scheduleSimulation(fieldRequest, response => {
    if (response.type === "frame") setFrame({ request: fieldRequest, attempt: fieldAttempt, field: response.field });
    else if (response.type === "field") {
      setField({ request: fieldRequest, attempt: fieldAttempt, failed: false, value: { params, simulation: response.simulation } });
    }
  }, () => {
    setField(previous => ({ request: fieldRequest, attempt: fieldAttempt, failed: true, value: previous?.value ?? null }));
  }), [fieldRequest, fieldAttempt, params]);

  useEffect(() => scheduleSimulation(curveRequest, response => {
    if (response.type === "curveProgress") {
      setProgress({ request: curveRequest, attempt: curveAttempt, count: response.count });
    } else if (response.type === "curve") {
      setCurve({ request: curveRequest, attempt: curveAttempt, failed: false, value: response.points });
    }
  }, () => {
    setCurve(previous => ({ request: curveRequest, attempt: curveAttempt, failed: true, value: previous?.value ?? null }));
  }), [curveRequest, curveAttempt]);

  useEffect(() => {
    const canvas = fieldCanvas.current;
    if (!canvas) return;
    if (displayedField) drawField(canvas, displayedField);
    else canvas.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
  }, [displayedField]);
  useEffect(() => {
    const canvas = curveCanvas.current;
    if (!canvas) return;
    const draw = () => drawCurve(canvas, points ?? []);
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    draw();
    return () => observer.disconnect();
  }, [points]);

  const changeParam = (key: keyof SavoniusParams, value: number) => {
    setParams(current => current[key] === value ? current : { ...current, [key]: value });
  };

  return <main className="wind-turbine-studio">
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
        <button type="button" className="sim-secondary sim-animation" aria-pressed={spinning} onClick={() => setSpinning(on => !on)}>
          {copy.spin}
        </button>
      </div>
    </header>
    <div className="sim-panel sim-split">
      <section className="sim-controls" aria-label={copy.settings}>
        <h2>{copy.settings}</h2>
        <Slider label={copy.windSpeed} display={`${windSpeed.toFixed(1)} m/s`} value={windSpeed} min={3} max={12} step={0.5} onChange={value => changeParam("windSpeed", value)} />
        <Slider label={copy.bucketRadius} display={`${(bucketRadius * 100).toFixed(0)} cm`} value={bucketRadius} min={0.15} max={0.4} step={0.05} onChange={value => changeParam("bucketRadius", value)} />
        <Slider label={copy.overlap} display={`${(overlapRatio * 100).toFixed(0)}%`} value={overlapRatio} min={0.05} max={0.3} step={0.05} onChange={value => changeParam("overlapRatio", value)} />
        <Slider label={copy.ratio} display={params.tipSpeedRatio.toFixed(2)} value={params.tipSpeedRatio} min={0.2} max={0.9} step={0.05} onChange={value => changeParam("tipSpeedRatio", value)} />
        <div className="sim-readout">
          <h2>{copy.results}</h2>
          <div aria-live="polite">
            {fieldPending && <p>{copy.updating}</p>}
            {!fieldPending && field?.failed && <p>{copy.failed}</p>}
            {field?.value && <Readout copy={copy} {...field.value} />}
          </div>
          {!fieldPending && field?.failed && <button type="button" className="sim-secondary" onClick={() => retryField(value => value + 1)}>{copy.retry}</button>}
        </div>
        <p className="sim-note">{copy.note}</p>
      </section>
      <section className="sim-results" data-view={view} aria-label={copy.views}>
        <div className="sim-view-switch" role="group" aria-label={copy.views}>
          {views.map(choice => <button key={choice} type="button" aria-pressed={view === choice} onClick={() => setView(choice)}>{copy[choice]}</button>)}
        </div>
        <figure className="sim-scene-figure">
          <h2>{copy.model}</h2>
          <div className="sim-media">
            <TurbineScene
              windSpeed={windSpeed}
              tipSpeedRatio={params.tipSpeedRatio}
              bucketRadius={bucketRadius}
              overlapRatio={overlapRatio}
              aspectRatio={aspectRatio}
              spinning={spinning}
              label={copy.modelLabel}
              unavailable={copy.noWebGL}
            />
          </div>
          <figcaption>{copy.orbit}</figcaption>
        </figure>
        <figure className="sim-flow-figure">
          <h2>{copy.flow}</h2>
          <div className="sim-media">
            <canvas ref={fieldCanvas} className="sim-plot" role="img" aria-label={copy.flowLabel} />
            {(fieldPending || field?.failed) && <p className="sim-badge">{fieldPending ? copy.updating : copy.failed}</p>}
          </div>
          <figcaption>{copy.flowKey}</figcaption>
        </figure>
        <figure className="sim-curve-figure">
          <h2>{copy.curve}</h2>
          <div className="sim-media">
            <canvas ref={curveCanvas} width={640} height={208} className="sim-plot" role="img" aria-label={copy.curveLabel} />
            {curvePending && <p className="sim-badge">{copy.sweeping} {curveProgress}/{defaultCurveRatios.length}</p>}
          </div>
          <figcaption>
            {copy.curveKey}
            <div className="sim-curve-action">
              {!curvePending && curve?.failed && <>
                <span role="status">{copy.failed}</span>
                <button type="button" className="sim-secondary" onClick={() => retryCurve(value => value + 1)}>{copy.retry}</button>
              </>}
              {best && <span>{interpolate(copy.best, { ratio: best.tipSpeedRatio.toFixed(1), cp: best.powerCoefficient.toFixed(3) })}</span>}
              {best && !curvePending && !curve?.failed &&
                <button type="button" className="sim-secondary" onClick={() => changeParam("tipSpeedRatio", best.tipSpeedRatio)}>{copy.useBest}</button>}
            </div>
          </figcaption>
        </figure>
      </section>
    </div>
  </main>;
}
