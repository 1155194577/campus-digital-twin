"use client";

import { useEffect, useMemo, useState } from "react";
import { X } from "lucide-react";
import { toBraille } from "@/lib/braille";
import { inNaArea, localFromLatLon, naCollegeArea, projectToArea } from "@/lib/na-college-map";
import type { Campus, Point } from "@/lib/types";

type Device = { id: string; kind: string; name?: string; localName?: string; lat: number; lon: number };
type Stop = { id: string; kind: string; name?: string; localName?: string; lat: number; lon: number; routes?: string[] };

const MAP_WIDTH = 273;
const MAP_HEIGHT = 126;

const deviceMeta: Record<string, { letter: string; color: string; label: string; local: string }> = {
  lift: { letter: "L", color: "#1c66b8", label: "Lift", local: "升降機" },
  escalator: { letter: "E", color: "#b25f0a", label: "Escalator", local: "扶手電梯" },
  walkway: { letter: "W", color: "#0f766e", label: "Moving walkway", local: "自動行人道" },
  toilet: { letter: "T", color: "#6d28d9", label: "Accessible toilet", local: "暢通無阻洗手間" },
  entrance: { letter: "A", color: "#2e7d32", label: "Accessible entrance", local: "無障礙入口" },
  tactile: { letter: "X", color: "#8a6d3b", label: "Tactile crossing", local: "觸覺過路處" },
};

const facilityLabels: Record<string, string> = { hostel: "宿舍", library: "圖書館", building: "建築" };

export default function NaCollegePrint({ open, campus, onClose }: {
  open: boolean; campus: Campus | null; onClose: () => void;
}) {
  const [devices, setDevices] = useState<Device[]>([]);
  const [stops, setStops] = useState<Stop[]>([]);
  useEffect(() => {
    if (!open || campus?.id !== "cuhk") return;
    setDevices([]); setStops([]);
    fetch("/data/cuhk-accessibility.json").then(r => r.ok ? r.json() : null).then(s => setDevices(s?.devices ?? [])).catch(() => {});
    fetch("/data/cuhk-bus.json").then(r => r.ok ? r.json() : null).then(s => setStops(s?.stops ?? [])).catch(() => {});
  }, [open, campus]);

  useEffect(() => {
    if (!open) return;
    document.body.classList.add("na-printing");
    const timer = window.setTimeout(() => window.print(), 400);
    const after = () => { document.body.classList.remove("na-printing"); onClose(); };
    window.addEventListener("afterprint", after);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("afterprint", after);
      document.body.classList.remove("na-printing");
    };
  }, [open, onClose]);

  const area = useMemo(() => (campus?.id === "cuhk" ? naCollegeArea(campus) : null), [campus]);
  if (!open || !campus || !area) return null;

  const project = (x: number, z: number): Point => projectToArea(x, z, area, MAP_WIDTH, MAP_HEIGHT);
  const projectLatLon = (lat: number, lon: number): Point => {
    const [x, z] = localFromLatLon(lat, lon, campus.center);
    return project(x, z);
  };
  const contains = (lat: number, lon: number) => {
    const [x, z] = localFromLatLon(lat, lon, campus.center);
    return inNaArea(area, x, z);
  };

  const areaFeatures = campus.features.filter(feature =>
    feature.kind !== "building" && feature.points.some(([x, z]) => inNaArea(area, x, z)));
  const nearbyBuildings = campus.features.filter(feature =>
    feature.kind === "building" && feature.points.some(([x, z]) => inNaArea(area, x, z)));
  const areaDevices = devices.filter(device => contains(device.lat, device.lon));
  const areaStops = stops.filter(stop => contains(stop.lat, stop.lon));
  const usedDeviceKinds = [...new Set(areaDevices.map(device => device.kind))].filter(kind => deviceMeta[kind]);
  const scale = Math.min(MAP_WIDTH / area.width, MAP_HEIGHT / area.depth);
  const scaleBarMeters = area.width * scale > 60 ? 50 : 25;
  const scaleBarMm = scaleBarMeters * scale;

  return <>
    <div className="na-print-overlay" role="dialog" aria-label="New Asia College printable map">
      <button className="icon-button na-print-close" aria-label="Close printable map" onClick={onClose}><X size={18}/></button>
      <div className="na-print-sheet" id="na-print-sheet">
        <header className="na-print-header">
          <div>
            <h1 lang="zh-Hant">新亞書院 <span>New Asia College</span></h1>
            <p className="na-braille" lang="en">{toBraille("NEW ASIA COLLEGE")}</p>
            <p className="na-print-subtitle">觸摸地圖 · Tactile campus map — 中文樓名 + 點字 Chinese building names with braille</p>
          </div>
          <div className="na-print-north" aria-hidden="true">
            <svg width="34" height="34" viewBox="0 0 34 34"><path d="M17 4L23 26L17 21L11 26Z" fill="none" stroke="#111" strokeWidth="1.5"/></svg>
            <span>N<br/>{toBraille("N")}</span>
          </div>
        </header>
        <svg className="na-print-map" viewBox={`0 0 ${MAP_WIDTH} ${MAP_HEIGHT}`} role="img" aria-label="New Asia College map">
          {campus.coastline?.length ? campus.coastline.map((points, i) => <polyline key={i} className="na-coastline" points={points.filter(([x, z]) => inNaArea(area, x, z)).map(([x, z]) => project(x, z).join(",")).join(" ")}/>) : null}
          {areaFeatures.filter(f => f.kind === "park").map(f => <polygon key={f.id} className="na-park" points={f.points.map(([x, z]) => project(x, z).join(",")).join(" ")}/>)}
          {areaFeatures.filter(f => f.kind === "water").map(f => <polygon key={f.id} className="na-water" points={f.points.map(([x, z]) => project(x, z).join(",")).join(" ")}/>)}
          {areaFeatures.filter(f => f.kind === "road").map(f => <polyline key={f.id} className="na-road" points={f.points.map(([x, z]) => project(x, z).join(",")).join(" ")}/>)}
          {nearbyBuildings.map(f => <polygon key={f.id} className="na-building" points={f.points.map(([x, z]) => project(x, z).join(",")).join(" ")}/>)}
          {area.buildings.map(({ feature, index, centroid }) => {
            const [px, py] = project(...centroid);
            return <g key={feature.id}>
              <text className="na-building-name" x={px} y={py - 1} textAnchor="middle">{feature.localName || feature.name}</text>
              <text className="na-building-braille" x={px} y={py + 6.5} textAnchor="middle">{toBraille(String(index))}</text>
            </g>;
          })}
          {areaStops.map(stop => {
            const [px, py] = projectLatLon(stop.lat, stop.lon);
            return <g key={stop.id}>
              <rect x={px - 1.8} y={py - 1.8} width={3.6} height={3.6} rx={0.7} className="na-stop-shape"/>
              <text className="na-marker-letter" x={px} y={py + 0.9} textAnchor="middle">B</text>
            </g>;
          })}
          {areaDevices.map(device => {
            const meta = deviceMeta[device.kind];
            if (!meta) return null;
            const [px, py] = projectLatLon(device.lat, device.lon);
            return <g key={device.id}>
              <circle cx={px} cy={py} r={1.9} fill={meta.color}/>
              <text className="na-marker-letter" x={px} y={py + 0.9} textAnchor="middle">{meta.letter}</text>
            </g>;
          })}
          <g className="na-scale-bar" transform={`translate(4 ${MAP_HEIGHT - 6})`}>
            <line x1={0} x2={scaleBarMm} y1={0} y2={0}/>
            <line x1={0} x2={0} y1={-2} y2={0}/>
            <line x1={scaleBarMm} x2={scaleBarMm} y1={-2} y2={0}/>
            <text x={scaleBarMm / 2} y={-2.5} textAnchor="middle" className="na-scale-text">{scaleBarMeters} m</text>
            <text x={scaleBarMm / 2} y={5.5} textAnchor="middle" className="na-scale-braille">{toBraille(`${scaleBarMeters} m`)}</text>
          </g>
        </svg>
        <section className="na-legend">
          <h2>樓宇 Buildings</h2>
          <ol className="na-legend-buildings">
            {area.buildings.map(({ feature, index, facility }) => {
              const english = feature.name || feature.id;
              return <li key={feature.id}>
                <span className="na-legend-index">{index}<small className="na-braille-inline">{toBraille(String(index))}</small></span>
                <span className="na-legend-local" lang="zh-Hant">{feature.localName || feature.name}</span>
                <span className="na-legend-name">{english}</span>
                <span className="na-legend-facility" lang="zh-Hant">{facilityLabels[facility]}</span>
                <span className="na-legend-braille na-braille">{toBraille(english)}</span>
              </li>;
            })}
          </ol>
          {(usedDeviceKinds.length > 0 || areaStops.length > 0) && <div className="na-legend-markers">
            {areaStops.length > 0 && <span><i className="na-marker-dot" style={{ background: "#1d4f8f", borderRadius: 1 }}/>B 巴士站 Bus stop <b className="na-braille">{toBraille("Bus stop")}</b></span>}
            {usedDeviceKinds.map(kind => <span key={kind}><i className="na-marker-dot" style={{ background: deviceMeta[kind].color }}/>{deviceMeta[kind].letter} {deviceMeta[kind].local} {deviceMeta[kind].label} <b className="na-braille">{toBraille(deviceMeta[kind].label)}</b></span>)}
          </div>}
          <footer className="na-print-footer">
            <span>Map data © OpenStreetMap contributors (ODbL). Not a survey-grade or navigation product; printed paths are not accessibility-verified. Slopes are not shown.</span>
            <span>地圖資料 © OpenStreetMap 貢獻者，ODbL 授權。等高線及斜坡並未顯示。Generated by Campus Atlas.</span>
          </footer>
        </section>
      </div>
    </div>
  </>;
}
