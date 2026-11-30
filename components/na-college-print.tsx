"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import { toBraille } from "@/lib/braille";
import { inNaArea, loadNaMarkers, localFromLatLon, naCollegeArea, naLandmarks, placeNaBuildingLabels, projectToArea, type NaMapMarker } from "@/lib/na-college-map";
import type { Campus, Point } from "@/lib/types";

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

const foodMeta = { letter: "C", color: "#b45309", label: "Canteen", local: "飯堂" };
const landmarkMeta = { letter: "P", color: "#0f766e", label: "Pavilion of Harmony", local: "合一亭" };

export default function NaCollegePrint({ campus, onClose }: {
  campus: Campus; onClose: () => void;
}) {
  const area = useMemo(() => naCollegeArea(campus), [campus]);
  const [markers, setMarkers] = useState<[NaMapMarker[], NaMapMarker[], NaMapMarker[]]>();
  const closeButton = useRef<HTMLButtonElement>(null);
  const didPrint = useRef(false);
  useEffect(() => {
    const focused = document.activeElement;
    closeButton.current?.focus();
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("keydown", escape);
      if (focused instanceof HTMLElement) focused.focus();
    };
  }, [onClose]);
  useEffect(() => {
    if (!area) return;
    const controller = new AbortController();
    let active = true;
    const timer = window.setTimeout(() => controller.abort(), 2500);
    void Promise.all([
      loadNaMarkers("/data/cuhk-accessibility.json", "devices", controller.signal),
      loadNaMarkers("/data/cuhk-bus.json", "stops", controller.signal),
      loadNaMarkers("/data/cuhk-food.json", "places", controller.signal),
    ]).then(data => {
      window.clearTimeout(timer);
      if (active) setMarkers(data);
    });
    return () => {
      active = false;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [area]);
  useEffect(() => {
    if (!markers) return;
    let active = true;
    document.body.classList.add("na-printing");
    window.addEventListener("afterprint", onClose);
    void Promise.allSettled([
      document.fonts.load('14px "NA Print Chinese"'),
      document.fonts.load('14px "NA Print Braille"'),
    ]).then(() => {
      if (!active || didPrint.current) return;
      didPrint.current = true;
      window.print();
    });
    return () => {
      active = false;
      window.removeEventListener("afterprint", onClose);
      document.body.classList.remove("na-printing");
    };
  }, [markers, onClose]);

  const [devices, stops, foodPlaces] = markers ?? [[], [], []];
  if (!area) return <div className="na-print-overlay" role="dialog" aria-label="New Asia College printable map">
    <button ref={closeButton} className="icon-button na-print-close" aria-label="Close printable map" onClick={onClose}><X size={18}/></button>
    <p className="na-print-sheet">No New Asia College buildings are available in this campus snapshot.</p>
  </div>;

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
  const areaFood = foodPlaces.filter(place => contains(place.lat, place.lon));
  const areaLandmarks = naLandmarks.filter(landmark => contains(landmark.lat, landmark.lon));
  const usedDeviceKinds = [...new Set(areaDevices.flatMap(({ kind }) => kind && Object.hasOwn(deviceMeta, kind) ? [kind] : []))];
  const labels = placeNaBuildingLabels(area, MAP_WIDTH, MAP_HEIGHT);
  const scale = Math.min(MAP_WIDTH / area.width, MAP_HEIGHT / area.depth);
  const scaleBarMeters = area.width * scale > 60 ? 50 : 25;
  const scaleBarMm = scaleBarMeters * scale;

  return <>
    <div className="na-print-overlay" role="dialog" aria-label="New Asia College printable map">
      <button ref={closeButton} className="icon-button na-print-close" aria-label="Close printable map" onClick={onClose}><X size={18}/></button>
      <div className="na-print-sheet" id="na-print-sheet">
        <header className="na-print-header">
          <div>
            <h1 lang="zh-Hant">新亞書院 <span>New Asia College</span></h1>
            <p className="na-braille" lang="en">{toBraille("New Asia College")}</p>
            <p className="na-print-subtitle">觸摸地圖 · Tactile campus map — 中文樓名 + 點字 Chinese building names with braille</p>
          </div>
          <div className="na-print-north" aria-hidden="true">
            <svg width="34" height="34" viewBox="0 0 34 34"><path d="M17 4L23 26L17 21L11 26Z" fill="none" stroke="#111" strokeWidth="1.5"/></svg>
            <span>N<br/><span className="na-braille">{toBraille("N")}</span></span>
          </div>
        </header>
        <svg className="na-print-map" viewBox={`0 0 ${MAP_WIDTH} ${MAP_HEIGHT}`} role="img" aria-label="New Asia College map">
          {campus.coastline?.length ? campus.coastline.map((points, i) => <polyline key={i} className="na-coastline" points={points.filter(([x, z]) => inNaArea(area, x, z)).map(([x, z]) => project(x, z).join(",")).join(" ")}/>) : null}
          {areaFeatures.filter(f => f.kind === "park").map(f => <polygon key={f.id} className="na-park" points={f.points.map(([x, z]) => project(x, z).join(",")).join(" ")}/>)}
          {areaFeatures.filter(f => f.kind === "water").map(f => <polygon key={f.id} className="na-water" points={f.points.map(([x, z]) => project(x, z).join(",")).join(" ")}/>)}
          {areaFeatures.filter(f => f.kind === "road").map(f => <polyline key={f.id} className="na-road" points={f.points.map(([x, z]) => project(x, z).join(",")).join(" ")}/>)}
          {nearbyBuildings.map(f => <polygon key={f.id} className="na-building" points={f.points.map(([x, z]) => project(x, z).join(",")).join(" ")}/>)}
          {labels.map(({ feature, index, name, anchor: [ax, ay], x, y }) => <g key={feature.id}>
            {(x !== ax || y !== ay) && <line className="na-label-leader" x1={ax} y1={ay} x2={x} y2={y + (y < ay ? 7 : -5)}/>}
            <text className="na-building-name" x={x} y={y - 1} textAnchor="middle" lang="zh-Hant">{name}</text>
            <text className="na-building-braille na-braille" x={x} y={y + 6.5} textAnchor="middle">{toBraille(String(index))}</text>
          </g>)}
          {areaFood.map(place => {
            const [px, py] = projectLatLon(place.lat, place.lon);
            return <g key={place.id}>
              <circle cx={px} cy={py} r={1.9} fill={foodMeta.color}/>
              <text className="na-marker-letter" x={px} y={py + 0.9} textAnchor="middle">{foodMeta.letter}</text>
            </g>;
          })}
          {areaLandmarks.map(landmark => {
            const [px, py] = projectLatLon(landmark.lat, landmark.lon);
            return <g key={landmark.id}>
              <rect x={px - 1.9} y={py - 1.9} width={3.8} height={3.8} transform={`rotate(45 ${px} ${py})`} fill={landmarkMeta.color}/>
              <text className="na-marker-letter" x={px} y={py + 0.9} textAnchor="middle">{landmarkMeta.letter}</text>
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
            if (!device.kind || !Object.hasOwn(deviceMeta, device.kind)) return null;
            const meta = deviceMeta[device.kind];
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
            <text x={scaleBarMm / 2} y={4.5} textAnchor="middle" className="na-scale-braille na-braille">{toBraille(`${scaleBarMeters} m`)}</text>
          </g>
        </svg>
        <section className="na-legend">
          <h2>樓宇 Buildings</h2>
          <ol className="na-legend-buildings">
            {area.buildings.map(({ feature, index, facility }) => {
              const english = feature.name || "Unnamed building";
              return <li key={feature.id}>
                <span className="na-legend-index">{index}<small className="na-braille-inline na-braille">{toBraille(String(index))}</small></span>
                <span className="na-legend-local" lang="zh-Hant">{feature.localName || feature.name || "未命名建築"}</span>
                <span className="na-legend-name">{english}</span>
                <span className="na-legend-facility" lang="zh-Hant">{facilityLabels[facility]}</span>
                <span className="na-legend-braille na-braille">{toBraille(english)}</span>
              </li>;
            })}
          </ol>
          {(usedDeviceKinds.length > 0 || areaStops.length > 0 || areaFood.length > 0 || areaLandmarks.length > 0) && <div className="na-legend-markers">
            {areaStops.length > 0 && <span><i className="na-marker-dot" style={{ background: "#1d4f8f", borderRadius: 1 }}/>B 巴士站 Bus stop <b className="na-braille">{toBraille("Bus stop")}</b></span>}
            {areaFood.length > 0 && <span><i className="na-marker-dot" style={{ background: foodMeta.color }}/>{foodMeta.letter} {foodMeta.local} {foodMeta.label} <b className="na-braille">{toBraille(foodMeta.label)}</b></span>}
            {areaLandmarks.length > 0 && <span><i className="na-marker-dot" style={{ background: landmarkMeta.color, borderRadius: 1, transform: "rotate(45deg)" }}/>{landmarkMeta.letter} {landmarkMeta.local} {landmarkMeta.label} <b className="na-braille">{toBraille(landmarkMeta.label)}</b></span>}
            {usedDeviceKinds.map(kind => <span key={kind}><i className="na-marker-dot" style={{ background: deviceMeta[kind].color }}/>{deviceMeta[kind].letter} {deviceMeta[kind].local} {deviceMeta[kind].label} <b className="na-braille">{toBraille(deviceMeta[kind].label)}</b></span>)}
          </div>}
          {areaLandmarks.length > 0 && <div className="na-landmark-notes">
            {areaLandmarks.map(landmark => <div key={landmark.id}>
              <strong lang="zh-Hant">天人合一 · {landmark.localName} {landmark.name}</strong>
              <p lang="zh-Hant">{landmark.noteLocal}</p>
              <p>{landmark.note}</p>
            </div>)}
            <small>{`View described from photos: Wikimedia Commons, “Pavilion of Harmony 201607.jpg” (CC BY 4.0, Wpcpey) and “天人合一 Infinity edge pool” (CC BY-SA 4.0, Zhim woods Tian).`}</small>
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
