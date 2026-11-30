"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Eye, Info, MapPin, Users } from "lucide-react";

type Source = { id: string; title: string; url: string };
type Note = { text: string; sourceIds: string[] };
type Org = {
  id: string;
  en: string;
  zh: string;
  category: string;
  categoryZh: string;
  address: string;
  zhAddress: string;
  marker: { lon: number; lat: number };
  sources: string[];
};
type District = {
  dc: number;
  en: string;
  zh: string;
  broadArea: string;
  broadAreaZh: string;
  population: number;
  age65Plus: number;
  age65PlusShare: number;
  publicHousingPop: number;
  publicHousingShare: number;
  estimatedVi: number;
  viRatePercent: number;
  representativePoint: { lon: number; lat: number };
  orgs: Org[];
  notes: Note[];
};
type ViData = {
  meta: { generatedAt: string; model: string; sources: Source[]; limitations: string[]; notes: Note[] };
  published: {
    totalVi: number;
    vi65Plus: number;
    viUnder65: number;
    areas: Record<string, number>;
    publicRentalHousingVi: number;
    publicRentalHousingSharePercent: number;
  };
  districts: District[];
};
type GeoFeature = { properties: { dc: number; en: string; zh: string }; geometry: { type: string; coordinates: number[][][][] } };

const COLOR_STOPS: Array<[number, number, number]> = [
  [254, 240, 217],
  [233, 150, 84],
  [127, 18, 42],
];

function colorFor(t: number) {
  const clamped = Math.max(0, Math.min(1, t));
  const scaled = clamped * (COLOR_STOPS.length - 1);
  const index = Math.min(COLOR_STOPS.length - 2, Math.floor(scaled));
  const frac = scaled - index;
  const from = COLOR_STOPS[index];
  const to = COLOR_STOPS[index + 1];
  const mix = from.map((c, i) => Math.round(c + (to[i] - c) * frac));
  return `rgb(${mix[0]} ${mix[1]} ${mix[2]})`;
}

const fmt = (value: number) => value.toLocaleString("en-US");
const pct = (share: number) => `${(share * 100).toFixed(1)}%`;

export default function ViHeatPage() {
  const [data, setData] = useState<ViData | null>(null);
  const [features, setFeatures] = useState<GeoFeature[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [metric, setMetric] = useState<"count" | "rate">("count");
  const [selectedDc, setSelectedDc] = useState<number | null>(null);
  const overviewHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const focusOverviewRef = useRef(false);

  useEffect(() => {
    if (selectedDc === null && focusOverviewRef.current) {
      focusOverviewRef.current = false;
      overviewHeadingRef.current?.focus();
    }
  }, [selectedDc]);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      fetch("/data/vi-hk.json").then(response => {
        if (!response.ok) throw new Error(`vi-hk.json ${response.status}`);
        return response.json();
      }),
      fetch("/data/hk-districts-simplified.geojson").then(response => {
        if (!response.ok) throw new Error(`hk-districts-simplified.geojson ${response.status}`);
        return response.json();
      }),
    ])
      .then(([viData, geo]) => {
        if (cancelled) return;
        setData(viData);
        setFeatures(geo.features);
      })
      .catch(cause => {
        if (!cancelled) setError(String(cause));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const projection = useMemo(() => {
    if (!features.length) return null;
    let minLon = Infinity;
    let maxLon = -Infinity;
    let minLat = Infinity;
    let maxLat = -Infinity;
    for (const feature of features) {
      for (const polygon of feature.geometry.coordinates) {
        for (const ring of polygon) {
          for (const [lon, lat] of ring) {
            minLon = Math.min(minLon, lon);
            maxLon = Math.max(maxLon, lon);
            minLat = Math.min(minLat, lat);
            maxLat = Math.max(maxLat, lat);
          }
        }
      }
    }
    const pad = 16;
    const width = 760;
    const cosLat = Math.cos(((minLat + maxLat) / 2) * (Math.PI / 180));
    const innerWidth = width - pad * 2;
    const innerHeight = ((maxLat - minLat) / ((maxLon - minLon) * cosLat)) * innerWidth;
    const height = innerHeight + pad * 2;
    const project = (lon: number, lat: number): [number, number] => [
      pad + ((lon - minLon) / (maxLon - minLon)) * innerWidth,
      pad + innerHeight - ((lat - minLat) / (maxLat - minLat)) * innerHeight,
    ];
    return { width, height, project };
  }, [features]);

  const metricRange = useMemo(() => {
    if (!data) return null;
    const values = data.districts.map(district => (metric === "count" ? district.estimatedVi : district.viRatePercent));
    return { min: Math.min(...values), max: Math.max(...values) };
  }, [data, metric]);

  const districtByDc = useMemo(() => {
    const map = new Map<number, District>();
    data?.districts.forEach(district => map.set(district.dc, district));
    return map;
  }, [data]);

  const sourceById = useMemo(() => {
    const map = new Map<string, Source>();
    data?.meta.sources.forEach(source => map.set(source.id, source));
    return map;
  }, [data]);

  const selected = selectedDc != null ? districtByDc.get(selectedDc) ?? null : null;
  const ranked = useMemo(() => {
    if (!data) return [];
    return [...data.districts].sort((a, b) => b.estimatedVi - a.estimatedVi).slice(0, 3);
  }, [data]);

  const metricValue = (district: District) => (metric === "count" ? district.estimatedVi : district.viRatePercent);
  const metricText = (district: District) =>
    metric === "count" ? `${fmt(district.estimatedVi)} est.` : `${district.viRatePercent.toFixed(2)}%`;

  return (
    <div className="vh-page">
      <header className="vh-header">
        <Link className="vh-home" href="/">← meshPotato</Link>
        <div className="vh-title">
          <h1><Eye size={20} aria-hidden="true" /> Visual impairment heat map</h1>
          <p>Hong Kong 18 districts · estimated VI population · VI organisations · accessibility findings</p>
        </div>
      </header>
      <main className="vh-main" aria-label="Visual impairment heat map of Hong Kong">
        <section className="vh-map-col" aria-label="District heat map">
          {error && <p className="vh-error" role="alert">Could not load heat-map data: {error}</p>}
          {!error && (!data || !projection) && <p className="vh-loading">Loading heat-map data…</p>}
          {data && projection && metricRange && (
            <div className="vh-map-wrap">
              <div className="vh-toggle" role="group" aria-label="Colour metric">
                <button type="button" aria-pressed={metric === "count"} onClick={() => setMetric("count")}>Estimated VI</button>
                <button type="button" aria-pressed={metric === "rate"} onClick={() => setMetric("rate")}>Rate of population</button>
                <label className="vh-picker">
                  <span className="vh-sr-only">Select district</span>
                  <select
                    aria-label="Select district"
                    value={selectedDc ?? ""}
                    onChange={event => setSelectedDc(event.target.value ? Number(event.target.value) : null)}
                  >
                    <option value="">All Hong Kong (overview)</option>
                    {data.districts.map(district => (
                      <option key={district.dc} value={district.dc}>
                        {district.en} {district.zh}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <svg
                className="vh-svg"
                viewBox={`0 0 ${projection.width} ${projection.height}`}
                role="img"
                aria-label="Choropleth map of the 18 Hong Kong districts coloured by estimated visually impaired population"
              >
                {features.map(feature => {
                  const district = districtByDc.get(feature.properties.dc);
                  if (!district) return null;
                  const t = (metricValue(district) - metricRange.min) / Math.max(metricRange.max - metricRange.min, 1e-9);
                  const paths = feature.geometry.coordinates
                    .map(polygon =>
                      polygon
                        .map(ring =>
                          `M ${ring.map(([lon, lat]) => {
                            const [x, y] = projection.project(lon, lat);
                            return `${x.toFixed(1)},${y.toFixed(1)}`;
                          }).join(" L ")} Z`,
                        )
                        .join(" "),
                    )
                    .join(" ");
                  return (
                    <path
                      key={district.dc}
                      className={`vh-district${selectedDc === district.dc ? " vh-district-selected" : ""}`}
                      d={paths}
                      fill={colorFor(t)}
                      tabIndex={0}
                      role="button"
                      aria-label={`${district.en} ${district.zh} — ${metricText(district)}`}
                      aria-pressed={selectedDc === district.dc}
                      onClick={() => setSelectedDc(prev => (prev === district.dc ? null : district.dc))}
                      onKeyDown={event => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          setSelectedDc(prev => (prev === district.dc ? null : district.dc));
                        }
                      }}
                    >
                      <title>{`${district.en} ${district.zh} — ${metricText(district)}`}</title>
                    </path>
                  );
                })}
                {data.districts.flatMap(district =>
                  district.orgs.map(org => (
                    <circle
                      key={org.id}
                      className="vh-org"
                      cx={projection.project(org.marker.lon, org.marker.lat)[0]}
                      cy={projection.project(org.marker.lon, org.marker.lat)[1]}
                      r={5}
                      onClick={() => setSelectedDc(district.dc)}
                    >
                      <title>{`${org.en} — click for district details`}</title>
                    </circle>
                  )),
                )}
              </svg>
              <div className="vh-legend" aria-hidden="true">
                <span>{metric === "count" ? `${fmt(metricRange.min)}` : `${metricRange.min.toFixed(2)}%`}</span>
                <span className="vh-legend-bar" style={{ background: "linear-gradient(90deg, rgb(254 240 217), rgb(233 150 84), rgb(127 18 42))" }} />
                <span>{metric === "count" ? `${fmt(metricRange.max)}` : `${metricRange.max.toFixed(2)}%`}</span>
                <span className="vh-legend-note">● VI organisation (district-level placement)</span>
              </div>
            </div>
          )}
        </section>
        <aside className="vh-panel" aria-label="District details, findings and sources">
          {data && (
            <div className="vh-scroll">
              {selected ? (
                <article className="vh-district-detail" aria-live="polite">
                  <button
                    type="button"
                    className="vh-back"
                    onClick={() => {
                      focusOverviewRef.current = true;
                      setSelectedDc(null);
                    }}
                  >
                    ← All Hong Kong
                  </button>
                  <h2>{selected.en} <span lang="zh">{selected.zh}</span></h2>
                  <p className="vh-sub">{selected.broadArea} {selected.broadAreaZh} · District Council district {selected.dc}</p>
                  <dl className="vh-stats">
                    <div><dt>Estimated VI</dt><dd>{fmt(selected.estimatedVi)}</dd></div>
                    <div><dt>Rate of population</dt><dd>{selected.viRatePercent.toFixed(2)}%</dd></div>
                    <div><dt>Population (2021)</dt><dd>{fmt(selected.population)}</dd></div>
                    <div><dt>65+ share</dt><dd>{pct(selected.age65PlusShare)}</dd></div>
                    <div><dt>Public housing pop.</dt><dd>{pct(selected.publicHousingShare)}</dd></div>
                  </dl>
                  <h3>VI organisations here <MapPin size={14} aria-hidden="true" /></h3>
                  {selected.orgs.length ? (
                    <ul className="vh-orgs">
                      {selected.orgs.map(org => (
                        <li key={org.id}>
                          <strong>{org.en}</strong>
                          <span lang="zh">{org.zh} · {org.categoryZh}</span>
                          <span>{org.address}</span>
                          <span lang="zh">{org.zhAddress}</span>
                          <span className="vh-links">
                            {org.sources.map(url => (
                              <a key={url} href={url} target="_blank" rel="noreferrer">source</a>
                            ))}
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="vh-none">No VI service organisation from the curated list is based in this district.</p>
                  )}
                  <p className="vh-caveat">Markers are placed at the district representative point, not the street address.</p>
                  {selected.notes.map((note, index) => (
                    <div className="vh-note" key={index}>
                      <Info size={14} aria-hidden="true" />
                      <p>{note.text}</p>
                      <span className="vh-links">
                        {note.sourceIds.map(id => sourceById.get(id)).filter(Boolean).map(source => (
                          <a key={source!.id} href={source!.url} target="_blank" rel="noreferrer">source</a>
                        ))}
                      </span>
                    </div>
                  ))}
                </article>
              ) : (
                <article>
                  <h2 ref={overviewHeadingRef} tabIndex={-1}>Where are visually impaired people?</h2>
                  <p className="vh-sub">
                    No government publishes district-level counts. District figures are model estimates
                    (age-band prevalence from C&amp;SD Report No. 63 applied to 2021 Census districts, rescaled
                    to the published broad-area totals). Click a district for details.
                  </p>
                  <dl className="vh-stats">
                    <div><dt>Persons with seeing difficulty (2020 est.)</dt><dd>{fmt(data.published.totalVi)}</dd></div>
                    <div><dt>Aged 65+</dt><dd>{fmt(data.published.vi65Plus)} ({pct(data.published.vi65Plus / data.published.totalVi)})</dd></div>
                    <div><dt>In public rental housing</dt><dd>{fmt(data.published.publicRentalHousingVi)} ({data.published.publicRentalHousingSharePercent}%)</dd></div>
                  </dl>
                  <h3>Highest estimated counts <Users size={14} aria-hidden="true" /></h3>
                  <ol className="vh-top">
                    {ranked.map(district => (
                      <li key={district.dc}>
                        <button type="button" onClick={() => setSelectedDc(district.dc)}>
                          {district.en} {district.zh} — {fmt(district.estimatedVi)} ({district.viRatePercent.toFixed(2)}%)
                        </button>
                      </li>
                    ))}
                  </ol>
                  <h3>Findings from accessibility studies</h3>
                  <ul className="vh-notes">
                    {data.meta.notes.map((note, index) => (
                      <li key={index}>
                        <p>{note.text}</p>
                        <span className="vh-links">
                          {note.sourceIds.map(id => sourceById.get(id)).filter(Boolean).map(source => (
                            <a key={source!.id} href={source!.url} target="_blank" rel="noreferrer">source</a>
                          ))}
                        </span>
                      </li>
                    ))}
                  </ul>
                  <h3>Limitations</h3>
                  <ul className="vh-limits">
                    {data.meta.limitations.map((limitation, index) => (
                      <li key={index}>{limitation}</li>
                    ))}
                  </ul>
                  <h3>Sources</h3>
                  <ul className="vh-sources">
                    {data.meta.sources.map(source => (
                      <li key={source.id}><a href={source.url} target="_blank" rel="noreferrer">{source.title}</a></li>
                    ))}
                  </ul>
                  <p className="vh-updated">Data generated {data.meta.generatedAt}.</p>
                </article>
              )}
            </div>
          )}
        </aside>
      </main>
    </div>
  );
}
