"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { CloudRain, Droplets, Info } from "lucide-react";
import { decodeCampusTerrain } from "@/lib/campus-terrain";
import type { CampusTerrain } from "@/lib/campus-terrain";
import {
  HARVEST_EFFICIENCY,
  HKO_NORMAL_ANNUAL_RAINFALL_MM,
  annualHarvestLitres,
  collegeRoofs,
  roofHarvestRanking,
  runoffNetwork,
  spongeBreakdown,
} from "@/lib/sponge-city";
import type { Campus } from "@/lib/types";

const fmt = (value: number) => Math.round(value).toLocaleString("en-US");

function drawTerrain(canvas: HTMLCanvasElement, grid: CampusTerrain, layers: { runoff: boolean; ponds: boolean; buildings: boolean }, features: Campus["features"], network: ReturnType<typeof runoffNetwork>) {
  const scale = 2;
  canvas.width = grid.columns * scale;
  canvas.height = grid.rows * scale;
  const context = canvas.getContext("2d");
  if (!context) return;
  const image = context.createImageData(grid.columns, grid.rows);
  const cell = grid.width / (grid.columns - 1);
  for (let row = 0; row < grid.rows; row++) {
    for (let col = 0; col < grid.columns; col++) {
      const index = row * grid.columns + col;
      const height = grid.heights[index];
      const east = grid.heights[row * grid.columns + Math.min(col + 1, grid.columns - 1)];
      const south = grid.heights[Math.min(row + 1, grid.rows - 1) * grid.columns + col];
      const light = Math.max(-1, Math.min(1, ((east - height) + (south - height)) / cell * 1.2));
      const base = 96 + height * 0.55;
      const shade = base * (1 - light * 0.45);
      const offset = index * 4;
      image.data[offset] = Math.max(0, Math.min(255, shade * 0.82));
      image.data[offset + 1] = Math.max(0, Math.min(255, shade * 0.95));
      image.data[offset + 2] = Math.max(0, Math.min(255, shade * 0.82));
      image.data[offset + 3] = 255;
    }
  }
  const hillshade = document.createElement("canvas");
  hillshade.width = grid.columns;
  hillshade.height = grid.rows;
  const hillshadeContext = hillshade.getContext("2d");
  if (!hillshadeContext) return;
  hillshadeContext.putImageData(image, 0, 0);
  context.drawImage(hillshade, 0, 0, canvas.width, canvas.height);
  const project = ([x, z]: [number, number]) => [
    ((x / grid.width) + 0.5) * canvas.width,
    ((z / grid.depth) + 0.5) * canvas.height,
  ];

  if (layers.buildings) {
    context.fillStyle = "rgba(210, 218, 228, 0.30)";
    context.strokeStyle = "rgba(228, 234, 240, 0.45)";
    context.lineWidth = 0.6;
    for (const feature of features) {
      if (feature.kind !== "building") continue;
      context.beginPath();
      feature.points.forEach(([x, z], i) => {
        const [px, py] = project([x, z]);
        if (i === 0) context.moveTo(px, py); else context.lineTo(px, py);
      });
      context.closePath();
      context.fill();
      context.stroke();
    }
  }

  if (layers.runoff) {
    const maxAccumulation = network.channels[0]?.accumulation ?? 1;
    for (const channel of network.channels) {
      const strength = Math.pow(channel.accumulation / maxAccumulation, 0.4);
      context.strokeStyle = `rgba(96, 165, 250, ${0.35 + 0.6 * strength})`;
      context.lineWidth = 0.8 + 2.6 * strength;
      context.beginPath();
      channel.points.forEach(([x, z], i) => {
        const [px, py] = project([x, z]);
        if (i === 0) context.moveTo(px, py); else context.lineTo(px, py);
      });
      context.stroke();
    }
  }
  if (layers.ponds) {
    for (const pond of network.ponds) {
      const [px, py] = project(pond.point);
      context.beginPath();
      context.arc(px, py, 3 + 4 * Math.pow(pond.accumulation / (network.ponds[0]?.accumulation ?? 1), 0.5), 0, Math.PI * 2);
      context.fillStyle = "rgba(192, 132, 252, 0.55)";
      context.fill();
      context.strokeStyle = "rgba(233, 213, 255, 0.9)";
      context.lineWidth = 1;
      context.stroke();
    }
  }
}

const m3 = (litres: number) => fmt(litres / 1000);
const efficiencyPercent = HARVEST_EFFICIENCY * 100;

export default function SpongePage() {
  const [campus, setCampus] = useState<Campus | null>(null);
  const [grid, setGrid] = useState<CampusTerrain | null>(null);
  const [error, setError] = useState("");
  const [layers, setLayers] = useState({ runoff: true, ponds: true, buildings: true });
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    Promise.all([
      fetch("/data/cuhk.json", { signal: controller.signal }).then(response => {
        if (!response.ok) throw new Error("campus snapshot");
        return response.json() as Promise<Campus>;
      }),
      fetch("/data/cuhk-terrain.bin", { signal: controller.signal }).then(response => {
        if (!response.ok) throw new Error("terrain grid");
        return response.arrayBuffer();
      }),
    ])
      .then(([data, terrain]) => {
        const decoded = decodeCampusTerrain(data.width, data.depth, terrain);
        setCampus(data);
        setGrid(decoded);
      })
      .catch(cause => {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : String(cause));
      });
    return () => controller.abort();
  }, []);

  const ranking = useMemo(() => (campus ? roofHarvestRanking(campus.features, 15, campus) : []), [campus]);
  const breakdown = useMemo(() => (campus ? spongeBreakdown(campus.features, campus) : null), [campus]);
  const colleges = useMemo(() => (campus ? collegeRoofs(campus.features, campus) : []), [campus]);
  const campusHarvest = useMemo(() => annualHarvestLitres(breakdown?.roofed ?? 0), [breakdown]);
  const network = useMemo(() => (grid ? runoffNetwork(grid) : null), [grid]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !grid || !campus || !network) return;
    drawTerrain(canvas, grid, layers, campus.features, network);
  }, [grid, campus, layers, network]);

  return <div className="sp-page">
    <header className="sp-header">
      <Link className="sp-home" href="/">← meshPotato</Link>
      <div className="sp-title">
        <h1><CloudRain size={20} aria-hidden="true" /> Rain &amp; the sponge campus <span lang="zh-Hant">海綿城市</span></h1>
        <p>Where rainwater flows on the CUHK campus, and how much each roof could harvest · computed in your browser</p>
      </div>
    </header>
    <main className="sp-main" aria-label="Sponge city campus analysis">
      <section className="sp-map-col" aria-label="Runoff map">
        {error && <p className="sp-status" role="alert">Could not load the analysis: {error}</p>}
        {!error && (!campus || !grid) && <p className="sp-status">Loading terrain and buildings…</p>}
        {campus && grid && <>
          <div className="sp-toggle" role="group" aria-label="Map layers">
            <button type="button" aria-pressed={layers.runoff} onClick={() => setLayers(current => ({ ...current, runoff: !current.runoff }))}>Runoff channels</button>
            <button type="button" aria-pressed={layers.ponds} onClick={() => setLayers(current => ({ ...current, ponds: !current.ponds }))}>Ponding candidates</button>
            <button type="button" aria-pressed={layers.buildings} onClick={() => setLayers(current => ({ ...current, buildings: !current.buildings }))}>Buildings</button>
          </div>
          <canvas ref={canvasRef} className="sp-canvas" role="img" aria-label="Hillshade of the CUHK campus terrain with modelled runoff channels and ponding candidates" />
          <div className="sp-legend">
            <span><i className="sp-swatch sp-swatch-channel" />Runoff channel (wider = larger contributing area)</span>
            <span><i className="sp-swatch sp-swatch-pond" />Ponding candidate (terrain sink on campus ground)</span>
            <span><i className="sp-swatch sp-swatch-roof" />Roof</span>
          </div>
        </>}
      </section>
      <aside className="sp-side">
        {campus && breakdown && <>
          <article className="sp-card">
            <h2><Droplets size={16} aria-hidden="true" /> Campus rain, in numbers</h2>
            <p className="sp-lede">
              Of <strong>{fmt(breakdown.total / 10000)}</strong> ha of estimated mapped surface area,
              {" "}<strong>{(breakdown.permeableShare * 100).toFixed(0)}%</strong> is green or open ground (treated as permeable),
              {" "}<strong>{fmt(breakdown.roofed / 10000)}</strong> ha are roofs and <strong>{fmt(breakdown.paved / 10000)}</strong> ha are estimated paved ways.
              At the Hong Kong Observatory 1991–2020 normal of {fmt(HKO_NORMAL_ANNUAL_RAINFALL_MM)} mm per year,
              those roofs could collect roughly <strong>{m3(campusHarvest)}</strong> m³ annually —
              about <strong>{m3(campusHarvest / 365)}</strong> m³ a day at {efficiencyPercent}% collection efficiency.
            </p>
            <div className="sp-bar" role="img" aria-label={`Surface mix: ${fmt(breakdown.permeable)} square metres permeable, ${fmt(breakdown.roofed)} roofed, ${fmt(breakdown.paved)} paved, ${fmt(breakdown.water)} water`}>
              <i style={{ background: "#4d8f5d", width: `${(breakdown.permeable / breakdown.total) * 100}%` }} />
              <i style={{ background: "#8b96a5", width: `${(breakdown.roofed / breakdown.total) * 100}%` }} />
              <i style={{ background: "#5d6d80", width: `${(breakdown.paved / breakdown.total) * 100}%` }} />
              <i style={{ background: "#3b6ea5", width: `${(breakdown.water / breakdown.total) * 100}%` }} />
            </div>
            <p className="sp-bar-key">Green = permeable · grey = roofs · dark = paved · blue = water</p>
          </article>

          <article className="sp-card">
            <h2>Rainwater each big roof could harvest</h2>
            <p className="sp-note">Roof area × annual rainfall × {efficiencyPercent}% collection efficiency. Model estimate, not a hydraulic design figure.</p>
            <table className="sp-table">
              <thead><tr><th scope="col">Building</th><th scope="col">Roof</th><th scope="col">m³/yr</th><th scope="col">L/day</th></tr></thead>
              <tbody>
                {ranking.map(({ feature, roofArea, annualLitres, dailyLitres }) => (
                  <tr key={feature.id}>
                    <td>{feature.name || "Unnamed building"}{feature.localName ? <span lang="zh-Hant" className="sp-local"> {feature.localName}</span> : null}</td>
                    <td>{fmt(roofArea)} m²</td>
                    <td>{m3(annualLitres)}</td>
                    <td>{fmt(dailyLitres)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </article>

          <article className="sp-card">
            <h2>Rain each college&apos;s roofs could harvest</h2>
            <table className="sp-table">
              <thead><tr><th scope="col">College</th><th scope="col">Roofs</th><th scope="col">Area</th><th scope="col">m³/yr</th></tr></thead>
              <tbody>
                {colleges.map(college => (
                  <tr key={college.region}>
                    <td><i className="sp-dot" style={{ background: college.color }} />{college.name}</td>
                    <td>{college.buildings}</td>
                    <td>{fmt(college.roofArea)} m²</td>
                    <td>{m3(college.annualLitres)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </article>

          <article className="sp-card sp-sources">
            <h2><Info size={16} aria-hidden="true" /> How this is computed, and its limits</h2>
            <ul>
              <li>Runoff channels and ponding candidates come from a D8 flow model on the Lands Department 5 m LiDAR Digital Terrain Model — a coarse grid, not a stormwater survey.</li>
              <li>Ponding candidates are terrain sinks that collect water from at least 60 cells (≈0.15 ha); sea-level harbour cells are excluded. Real flooding depends on drains this model cannot see.</li>
              <li>Rainfall is the Hong Kong Observatory 1991–2020 climate normal measured at the Observatory Headquarters; Sha Tin receives somewhat less. It is a long-term average, not a storm simulation.</li>
              <li>Areas are clipped to the snapshot frame. Shared roof area is assigned to the larger footprint rather than counted twice. Paved area includes OpenStreetMap plazas and estimates for road and path centerlines using widths of 2, 5 or 8 m. Other mapped surfaces can still overlap.</li>
              <li>Harvest figures are roof area × rainfall × {efficiencyPercent}% efficiency (first-flush and losses). No gutter, storage or demand modelling is included. <span lang="zh-Hant">海綿城市</span> framing follows the DSD&apos;s blue-green infrastructure practice.</li>
            </ul>
            <h3>Sources</h3>
            <ul>
              <li><a href="https://www.hko.gov.hk/en/whats-new/105637/1991-2020-Climatological-Normals-for-Hong-Kong" target="_blank" rel="noreferrer">Hong Kong Observatory — 1991–2020 Climatological Normals</a></li>
              <li><a href="https://www.dsd.gov.hk/EN/Blue_Green_Infrastructure/index.html" target="_blank" rel="noreferrer">DSD — Blue-Green Infrastructure <span lang="zh-Hant">藍綠建設</span></a></li>
              <li><a href="https://data.gov.hk/en-data/dataset/hk-landsd-openmap-5m-grid-dtm" target="_blank" rel="noreferrer">Lands Department — 5 m Digital Terrain Model</a></li>
              <li><a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap contributors (ODbL)</a></li>
            </ul>
          </article>
        </>}
      </aside>
    </main>
  </div>;
}
