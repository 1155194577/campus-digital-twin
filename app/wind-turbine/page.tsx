"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { ArrowLeft, Gauge, LoaderCircle, Wind } from "lucide-react";
import {
  annualEnergy,
  bestOperatingPoint,
  defaultCurveRatios,
  describeWind,
  outerRadius,
  type FlowField,
  type PowerCurvePoint,
} from "@/lib/wind-turbine";
import type { TurbineRequest, TurbineResponse } from "./simulateSavonius.worker";

const TurbineScene = dynamic(() => import("@/components/turbine-scene"), { ssr: false });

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
    image.data[offset] = Math.round(8 + 90 * t);
    image.data[offset + 1] = Math.round(16 + 170 * t);
    image.data[offset + 2] = Math.round(36 + 200 * t);
    image.data[offset + 3] = 255;
  }
  context.putImageData(image, 0, 0);
}

function drawCurve(canvas: HTMLCanvasElement, points: PowerCurvePoint[]) {
  const context = canvas.getContext("2d");
  if (!context) return;
  const width = canvas.width, height = canvas.height;
  context.clearRect(0, 0, width, height);
  context.fillStyle = "#141a24";
  context.fillRect(0, 0, width, height);
  if (!points.length) return;
  const ratios = points.map(p => p.tipSpeedRatio);
  const minLambda = Math.min(...ratios), maxLambda = Math.max(...ratios);
  const cps = points.map(p => p.powerCoefficient);
  const minCp = Math.min(0, ...cps), maxCp = Math.max(0.1, ...cps);
  const px = (lam: number) => 34 + ((lam - minLambda) / (maxLambda - minLambda || 1)) * (width - 46);
  const py = (cp: number) => height - 24 - ((cp - minCp) / (maxCp - minCp || 1)) * (height - 40);
  context.strokeStyle = "#2a3140";
  context.beginPath();
  context.moveTo(34, py(0));
  context.lineTo(width - 12, py(0));
  context.stroke();
  context.strokeStyle = "#e8a13a";
  context.lineWidth = 2;
  context.beginPath();
  points.forEach((point, index) => {
    if (index === 0) context.moveTo(px(point.tipSpeedRatio), py(point.powerCoefficient));
    else context.lineTo(px(point.tipSpeedRatio), py(point.powerCoefficient));
  });
  context.stroke();
  context.lineWidth = 1;
  context.fillStyle = "#e8ebf0";
  context.font = "11px system-ui";
  points.forEach(point => {
    context.beginPath();
    context.arc(px(point.tipSpeedRatio), py(point.powerCoefficient), 3, 0, Math.PI * 2);
    context.fill();
  });
  context.fillStyle = "#9aa4b5";
  context.fillText("Cp", 6, 14);
  context.fillText("λ", width - 14, height - 8);
}

export default function WindTurbinePage() {
  const [params, setParams] = useState(defaultParams);
  const [busy, setBusy] = useState<null | "field" | "curve">(null);
  const [field, setField] = useState<FlowField | null>(null);
  const [curve, setCurve] = useState<PowerCurvePoint[]>([]);
  const [readout, setReadout] = useState<string | null>(null);
  const [progress, setProgress] = useState("");
  const fieldCanvas = useRef<HTMLCanvasElement>(null);
  const curveCanvas = useRef<HTMLCanvasElement>(null);
  const worker = useRef<Worker | null>(null);

  useEffect(() => {
    const canvas = fieldCanvas.current;
    if (!canvas) return;
    if (field) drawField(canvas, field);
    else canvas.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
  }, [field]);
  useEffect(() => {
    if (curveCanvas.current) drawCurve(curveCanvas.current, curve);
  }, [curve]);
  useEffect(() => () => worker.current?.terminate(), []);

  const startSimulation = (request: TurbineRequest, handleResponse: (response: TurbineResponse) => void) => {
    const finish = () => {
      worker.current?.terminate();
      worker.current = null;
      setBusy(null);
    };
    const fail = () => {
      finish();
      setProgress("The simulation could not run. Please try again.");
    };
    try {
      worker.current = new Worker(new URL("./simulateSavonius.worker.ts", import.meta.url));
      worker.current.onmessage = ({ data }: MessageEvent<TurbineResponse>) => handleResponse(data);
      worker.current.onerror = fail;
      worker.current.postMessage(request);
    } catch {
      fail();
    }
    return finish;
  };

  const runField = () => {
    if (busy) return;
    setBusy("field");
    setReadout(null);
    setProgress("Tracing the flow field…");
    const finish = startSimulation({ type: "field", params }, response => {
      if (response.type === "frame") {
        setField(response.field);
        return;
      }
      if (response.type !== "field") return;
      const { simulation } = response;
      setField(simulation.field ?? null);
      const energy = annualEnergy({
        sweptArea: 2 * outerRadius(params.bucketRadius, params.overlapRatio) * (2 * params.aspectRatio * params.bucketRadius),
        powerCoefficient: Math.max(0, simulation.powerCoefficient),
        averageWindSpeed: params.windSpeed,
      });
      setReadout(
        `At ${params.windSpeed.toFixed(1)} m/s (${describeWind(params.windSpeed)}) and tip-speed ratio λ = ${params.tipSpeedRatio.toFixed(2)}: ` +
        `${simulation.torquePerMeter.toFixed(2)} N·m per metre of shaft, ${simulation.power.toFixed(1)} W for a ` +
        `${(2 * params.aspectRatio * params.bucketRadius).toFixed(2)} m tall rotor, Cp = ${simulation.powerCoefficient.toFixed(3)}, ` +
        `${energy.kWhPerYear.toFixed(0)} kWh/year at this operating point. ` +
        `Lattice Reynolds ${Math.round(simulation.latticeReynolds)} (field scale ≈ ${Math.round(simulation.Reynolds / 1000)}k) — the reduced-Re 2D model shifts the best λ below field values.`,
      );
      finish();
      setProgress("");
    });
  };

  const runCurve = () => {
    if (busy) return;
    setBusy("curve");
    setCurve([]);
    setProgress("Sweeping tip-speed ratios…");
    const points: PowerCurvePoint[] = [];
    const finish = startSimulation({ type: "curve", params, ratios: defaultCurveRatios }, response => {
      if (response.type !== "point") return;
      points.push(response.point);
      setCurve([...points]);
      if (points.length === defaultCurveRatios.length) {
        const best = bestOperatingPoint(points);
        setProgress(`Best operating point: λ = ${best.tipSpeedRatio.toFixed(1)}, Cp = ${best.powerCoefficient.toFixed(3)}.`);
        finish();
      } else {
        setProgress(`Sweeping tip-speed ratios… (${points.length}/${defaultCurveRatios.length})`);
      }
    });
  };

  const changeParams = (changes: Partial<typeof defaultParams>) => {
    setParams(current => ({ ...current, ...changes }));
    setField(null);
    setCurve([]);
    setReadout(null);
    setProgress("");
  };

  return (
    <div className="pa-page sim-page">
      <header className="pa-header">
        <Link className="pa-home" href="/"><ArrowLeft size={14} aria-hidden="true" /> meshPotato</Link>
        <div className="pa-title">
          <h1><Wind size={18} aria-hidden="true" /> Vertical-axis wind turbine studio</h1>
          <p>Computational fluid dynamics (lattice-Boltzmann) of a Savonius rotor, running entirely in your browser.</p>
        </div>
      </header>
      <div className="pa-panel sim-panel">
        <section className="sim-controls" aria-label="Turbine parameters">
          <label>Wind speed <output>{params.windSpeed.toFixed(1)} m/s</output>
            <input type="range" min={3} max={12} step={0.5} disabled={busy !== null} value={params.windSpeed} onChange={event => changeParams({ windSpeed: Number(event.target.value) })} />
          </label>
          <label>Bucket radius <output>{(params.bucketRadius * 100).toFixed(0)} cm</output>
            <input type="range" min={0.15} max={0.4} step={0.05} disabled={busy !== null} value={params.bucketRadius} onChange={event => changeParams({ bucketRadius: Number(event.target.value) })} />
          </label>
          <label>Blade overlap <output>{(params.overlapRatio * 100).toFixed(0)} %</output>
            <input type="range" min={0.05} max={0.3} step={0.05} disabled={busy !== null} value={params.overlapRatio} onChange={event => changeParams({ overlapRatio: Number(event.target.value) })} />
          </label>
          <label>Tip-speed ratio λ <output>{params.tipSpeedRatio.toFixed(2)}</output>
            <input type="range" min={0.2} max={0.9} step={0.05} disabled={busy !== null} value={params.tipSpeedRatio} onChange={event => changeParams({ tipSpeedRatio: Number(event.target.value) })} />
          </label>
          <div className="sim-actions">
            <button type="button" className="sim-button" onClick={runField} disabled={busy !== null}>
              {busy === "field" ? <LoaderCircle className="pa-spinner" size={15} aria-hidden="true" /> : <Gauge size={15} aria-hidden="true" />}
              Simulate rotor
            </button>
            <button type="button" className="sim-button" onClick={runCurve} disabled={busy !== null}>
              {busy === "curve" ? <LoaderCircle className="pa-spinner" size={15} aria-hidden="true" /> : <Wind size={15} aria-hidden="true" />}
              Sweep power curve
            </button>
          </div>
        </section>
        {progress && <p className="sim-progress" role="status">{progress}</p>}
        <TurbineScene
          windSpeed={params.windSpeed}
          tipSpeedRatio={params.tipSpeedRatio}
          bucketRadius={params.bucketRadius}
          overlapRatio={params.overlapRatio}
          aspectRatio={params.aspectRatio}
        />
        <p className="sim-scene-hint">3D rotor spins at the physical tip speed λ·U/R of your settings — drag to orbit, raise the wind to spin faster.</p>
        <div className="sim-canvases">
          <figure className="sim-figure">
            <canvas ref={fieldCanvas} width={224} height={154} className="sim-canvas" aria-label="Simulated flow speed around the Savonius rotor" role="img" />
            <figcaption>Flow speed · orange = solid blades</figcaption>
          </figure>
          <figure className="sim-figure">
            <canvas ref={curveCanvas} width={224} height={154} className="sim-canvas" aria-label="Power coefficient against tip-speed ratio" role="img" />
            <figcaption>Power curve Cp(λ)</figcaption>
          </figure>
        </div>
        {readout && <p className="sim-readout" role="status">{readout}</p>}
        <p className="sim-note">
          The solver is a D2Q9 lattice-Boltzmann flow with moving bounce-back blades and momentum-exchange torque sampling.
          It is a 2D reduced-Reynolds model: it reproduces the wake, self-starting direction and torque ripple of a Savonius,
          but absolute Cp is not field-accurate. The 3D rotor above is kinematic — it spins at λ·U/R — while the CFD panel
          computes the actual torque and power from the flow field.
        </p>
      </div>
    </div>
  );
}
