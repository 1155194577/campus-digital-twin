"use client";

import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import en from "@/app/i18n/en.json";
import zh from "@/app/i18n/zh.json";
import { getLandingLanguage } from "@/lib/landing-language";
import { barrierTileSize, buildBarrierMesh, type MetasurfaceParams } from "@/lib/acoustic-metasurface";
import type { AcousticVolume } from "@/lib/acoustic-volume";
import styles from "./acoustic-scene.module.css";

const playbackHz = 30;

function disposeMesh(mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>) {
  mesh.removeFromParent();
  mesh.geometry.dispose();
  mesh.material.dispose();
  const edges = mesh.children[0] as THREE.LineSegments<THREE.EdgesGeometry, THREE.LineBasicMaterial>;
  edges.geometry.dispose();
  edges.material.dispose();
}

function pressureSlices(volume: AcousticVolume, yOffset: number, zOffset: number) {
  const group = new THREE.Group();
  const { columns, rows, widthMm, heightMm, leftMm, sliceDepthsMm, pressure, peak } = volume;
  const pixels = columns * rows;
  const geometry = new THREE.PlaneGeometry(widthMm, heightMm);
  const layers = sliceDepthsMm.map(depth => {
    const rgba = new Uint8Array(pixels * 4);
    const texture = new THREE.DataTexture(rgba, columns, rows);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.magFilter = THREE.LinearFilter;
    const material = new THREE.MeshBasicMaterial({
      map: texture, transparent: true, side: THREE.DoubleSide, depthWrite: false,
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(leftMm + widthMm / 2, yOffset + heightMm / 2, zOffset + depth);
    group.add(mesh);
    return { rgba, texture, material };
  });
  const draw = (frame: number) => {
    layers.forEach(({ rgba, texture }, layer) => {
      const offset = (frame * layers.length + layer) * pixels;
      for (let i = 0; i < pixels; i++) {
        const p = pressure[offset + i];
        const positive = p >= 0;
        rgba[4 * i] = positive ? 255 : 58;
        rgba[4 * i + 1] = positive ? 92 : 166;
        rgba[4 * i + 2] = positive ? 82 : 255;
        rgba[4 * i + 3] = Math.round(Math.min(0.72, 1.05 * Math.sqrt(Math.abs(p) / Math.max(peak, 1e-9))) * 255);
      }
      texture.needsUpdate = true;
    });
  };
  return {
    group, draw, dispose: () => {
      geometry.dispose();
      layers.forEach(({ texture, material }) => { texture.dispose(); material.dispose(); });
    },
  };
}

export default function AcousticScene({ params, volume }: { params: MetasurfaceParams; volume: AcousticVolume | null }) {
  const viewport = useRef<HTMLDivElement>(null);
  const context = useRef<{ scene: THREE.Scene; invalidate: () => void; fit: (params: MetasurfaceParams) => void } | null>(null);
  const meshRef = useRef<THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial> | null>(null);
  const slicesRef = useRef<ReturnType<typeof pressureSlices> | null>(null);
  const [lang, setLang] = useState<"en" | "zh">("en");
  const [viewportStatus, setViewportStatus] = useState<"loading" | "ready" | "unavailable" | "meshError">("loading");
  const [frame, setFrame] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [showPressure, setShowPressure] = useState(false);
  const t = (lang === "zh" ? zh : en).acousticScene;
  const frameCount = volume?.frameCount ?? 1;

  useEffect(() => { setLang(getLandingLanguage(window)); }, []);

  useEffect(() => {
    const container = viewport.current!;
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2", { antialias: true });
    if (!gl) { setViewportStatus("unavailable"); return; }
    const renderer = new THREE.WebGLRenderer({ canvas, context: gl });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    container.appendChild(canvas);
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0xe8edf2);
    const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 2000);
    const target = new THREE.Vector3(5, 58, 46);
    camera.position.copy(target).add(new THREE.Vector3(170, 115, 320));
    const controls = new OrbitControls(camera, canvas);
    controls.target.copy(target);
    controls.enableDamping = true;
    controls.minDistance = 25;
    controls.maxDistance = 1000;
    controls.listenToKeyEvents(container);
    controls.update();
    const grid = new THREE.GridHelper(320, 16, 0x95a4b7, 0xc7d0dc);
    grid.position.set(0, -0.65, 55);
    scene.add(grid, new THREE.HemisphereLight(0xcadfff, 0x776656, 1.6));
    const light = new THREE.DirectionalLight(0xffebd3, 2.1);
    light.position.set(160, 220, 120);
    scene.add(light);
    let animation: number | null = null;
    function draw() {
      const moved = controls.update();
      renderer.render(scene, camera);
      animation = null;
      if (moved) invalidate();
    }
    function invalidate() {
      if (animation === null) animation = requestAnimationFrame(draw);
    }
    controls.addEventListener("change", invalidate);
    const resize = () => {
      const { clientWidth, clientHeight } = container;
      if (!clientWidth || !clientHeight) return;
      camera.aspect = clientWidth / clientHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(clientWidth, clientHeight, false);
      invalidate();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(container);
    resize();
    let previousFit = 0;
    const fit = (params: MetasurfaceParams) => {
      const { tileHeight, tileWidth } = barrierTileSize(params);
      const offset = camera.position.clone().sub(controls.target);
      const distance = Math.max(300, 1.7 * Math.hypot(tileHeight, tileWidth));
      if (previousFit) offset.multiplyScalar(distance / previousFit);
      else offset.setLength(distance);
      previousFit = distance;
      controls.target.set(params.thickness / 2, tileHeight / 2, tileWidth / 2);
      camera.position.copy(controls.target).add(offset);
      controls.update();
    };
    context.current = { scene, invalidate, fit };
    return () => {
      if (animation !== null) cancelAnimationFrame(animation);
      observer.disconnect();
      if (meshRef.current) disposeMesh(meshRef.current);
      meshRef.current = null;
      controls.dispose();
      grid.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
      context.current = null;
    };
  }, []);

  useEffect(() => {
    const state = context.current;
    if (!state) return;
    let active = true;
    setViewportStatus("loading");
    const timer = window.setTimeout(() => {
      void buildBarrierMesh(params).then(({ positions, indices }) => {
        if (!active) return;
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
        geometry.setIndex(new THREE.BufferAttribute(indices, 1));
        const faces = geometry.toNonIndexed();
        geometry.dispose();
        faces.computeVertexNormals();
        const material = new THREE.MeshStandardMaterial({ color: 0xf2a257, roughness: 0.77, transparent: true });
        const mesh = new THREE.Mesh(faces, material);
        const edges = new THREE.LineSegments(new THREE.EdgesGeometry(faces),
          new THREE.LineBasicMaterial({ color: 0xffb473, transparent: true, opacity: 0.34, depthWrite: false }));
        mesh.add(edges);
        if (meshRef.current) disposeMesh(meshRef.current);
        meshRef.current = mesh;
        state.scene.add(mesh);
        state.fit(params);
        setViewportStatus("ready");
        state.invalidate();
      }, () => { if (active) setViewportStatus("meshError"); });
    }, 180);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [params]);

  useEffect(() => {
    const state = context.current;
    if (!state || !volume) return;
    const { stacks, widthRepeats } = barrierTileSize(params);
    const slices = pressureSlices(volume, Math.floor(stacks / 2) * volume.heightMm, (widthRepeats - 1) * volume.heightMm);
    slicesRef.current = slices;
    state.scene.add(slices.group);
    return () => {
      state.scene.remove(slices.group);
      slices.dispose();
      slicesRef.current = null;
      if (context.current) state.invalidate();
    };
  }, [params, volume]);

  useEffect(() => {
    setFrame(0);
    setPlaying(false);
    setShowPressure(false);
  }, [volume]);

  useEffect(() => {
    const slices = slicesRef.current;
    const visible = Boolean(slices && showPressure);
    if (slices) {
      slices.group.visible = visible;
      if (visible) slices.draw(frame);
    }
    if (meshRef.current) {
      meshRef.current.material.opacity = visible ? 0.21 : 1;
      meshRef.current.material.depthWrite = !visible;
    }
    context.current?.invalidate();
  }, [frame, showPressure, viewportStatus, volume]);

  const playback = useRef({ frame: 0, start: 0 });
  useEffect(() => {
    if (!playing) return;
    const tick = (now: number) => {
      const { frame: initialFrame, start } = playback.current;
      const next = Math.min(frameCount - 1, initialFrame + Math.floor((now - start) * playbackHz / 1000));
      setFrame(next);
      if (next < frameCount - 1) id = requestAnimationFrame(tick);
      else setPlaying(false);
    };
    let id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
  }, [frameCount, playing]);

  const togglePlayback = () => {
    if (playing) { setPlaying(false); return; }
    const initialFrame = frame === frameCount - 1 ? 0 : frame;
    setFrame(initialFrame);
    setShowPressure(true);
    playback.current = { frame: initialFrame, start: performance.now() };
    setPlaying(true);
  };
  const usable = viewportStatus === "ready";
  return (
    <section className={styles.section} lang={lang === "zh" ? "zh-Hant" : "en"} aria-labelledby="acoustic-scene-title">
      <h2 id="acoustic-scene-title">{t.title}</h2>
      <div ref={viewport} className={`sim-scene ${styles.viewport}`} tabIndex={0} role="region" aria-label={t.viewport}>
        {viewportStatus !== "ready" && <p className="sim-badge" role="status">{t[viewportStatus]}</p>}
      </div>
      <p className="sim-scene-hint">{t.navigation}</p>
      <div className={styles.controls}>
        <button type="button" className="sim-button" disabled={!volume || !usable} onClick={togglePlayback}>{playing ? t.pause : t.play}</button>
        <label className={styles.scrubber}>
          {t.time}
          <input type="range" min={0} max={frameCount - 1} value={frame} disabled={!volume || !usable}
            onChange={event => { setPlaying(false); setFrame(Number(event.target.value)); setShowPressure(true); }} />
          <output>{(frame * (volume?.frameIntervalMs ?? 0)).toFixed(2)} ms</output>
        </label>
        <label><input type="checkbox" checked={showPressure} disabled={!volume || !usable}
          onChange={event => { setPlaying(false); setShowPressure(event.target.checked); }} />{t.pressure}</label>
      </div>
      <p className={`sim-scene-hint ${styles.legend}`}><span className={styles.compression}>{t.compression}</span><span className={styles.rarefaction}>{t.rarefaction}</span></p>
      <p className="sim-note">{t.model}</p>
    </section>
  );
}
