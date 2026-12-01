"use client";

import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { STLLoader } from "three/addons/loaders/STLLoader.js";
import { printFitDistance, resizePrintCamera } from "@/lib/print-viewer-camera";

export type PrintViewerModel = { data: ArrayBuffer; filename: string };

type CameraAction = "orbit" | "pan" | "zoom" | "reset";
const directions = [
  { label: "left", symbol: "←", x: -1, y: 0 },
  { label: "up", symbol: "↑", x: 0, y: 1 },
  { label: "down", symbol: "↓", x: 0, y: -1 },
  { label: "right", symbol: "→", x: 1, y: 0 },
];

export default function PrintViewer({ model }: { model: PrintViewerModel | null }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [unavailable, setUnavailable] = useState(false);
  const hasModel = Boolean(model);
  const sceneRef = useRef<{
    scene: THREE.Scene;
    mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial> | null;
    fit: (geometry: THREE.BufferGeometry) => void;
    invalidate: () => void;
    moveCamera: (action: CameraAction, x?: number, y?: number) => void;
  } | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || !hasModel) return;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0d1016);
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 5000);
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("webgl2", { antialias: true });
    if (!context) {
      setUnavailable(true);
      return;
    }
    const renderer = new THREE.WebGLRenderer({ canvas, context });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    container.appendChild(canvas);

    scene.add(new THREE.HemisphereLight(0xbcd3ff, 0x20262e, 1.4));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(120, 220, 80);
    scene.add(sun);
    const fill = new THREE.DirectionalLight(0x88aaff, 0.5);
    fill.position.set(-140, 90, -120);
    scene.add(fill);

    const controls = new OrbitControls(camera, canvas);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.maxPolarAngle = Math.PI / 2 - 0.02;

    let grid: THREE.GridHelper | null = null;
    const fittedCenter = new THREE.Vector3();
    let fittedRadius = 0;
    let fittedDistance = 0;
    const updateDistanceLimits = () => {
      controls.minDistance = fittedDistance * 0.1;
      controls.maxDistance = fittedDistance * 4.2;
      camera.near = fittedRadius / 50;
      camera.far = controls.maxDistance + fittedRadius * 5;
    };
    const resetCamera = () => {
      controls.enableDamping = false;
      controls.update();
      controls.target.copy(fittedCenter);
      camera.position.set(0.62, 0.55, 0.62).setLength(fittedDistance).add(fittedCenter);
      controls.update();
      controls.enableDamping = true;
    };
    const fit = (geometry: THREE.BufferGeometry) => {
      geometry.computeBoundingSphere();
      const { center, radius } = geometry.boundingSphere!;
      fittedCenter.copy(center);
      fittedRadius = radius;
      fittedDistance = printFitDistance(radius, camera.fov, camera.aspect);
      updateDistanceLimits();
      resetCamera();
      if (grid) {
        scene.remove(grid);
        grid.dispose();
      }
      grid = new THREE.GridHelper(radius * 5, 20, 0x2c3442, 0x1c222c);
      scene.add(grid);
      camera.updateProjectionMatrix();
    };

    let frame: number | null = null;
    const render = () => {
      const moved = controls.update();
      renderer.render(scene, camera);
      frame = null;
      if (moved) invalidate();
    };
    const invalidate = () => {
      if (frame === null) frame = requestAnimationFrame(render);
    };
    const moveCamera = (action: CameraAction, x = 0, y = 0) => {
      if (!fittedDistance) return;
      const offset = new THREE.Vector3().subVectors(camera.position, controls.target);
      if (action === "reset") {
        resetCamera();
      } else if (action === "zoom") {
        const distance = offset.length() * (x < 0 ? 1.15 : 1 / 1.15);
        camera.position.copy(controls.target).add(offset.setLength(THREE.MathUtils.clamp(distance, controls.minDistance, controls.maxDistance)));
      } else if (action === "pan") {
        const shift = new THREE.Vector3(x, y, 0).applyQuaternion(camera.quaternion).multiplyScalar(offset.length() * 0.08);
        controls.target.add(shift);
        camera.position.add(shift);
      } else {
        const orbit = new THREE.Spherical().setFromVector3(offset);
        const step = Math.PI / 24;
        orbit.theta += x * step;
        orbit.phi = THREE.MathUtils.clamp(orbit.phi - y * step, controls.minPolarAngle, controls.maxPolarAngle);
        camera.position.copy(controls.target).add(offset.setFromSpherical(orbit.makeSafe()));
      }
      controls.update();
      invalidate();
    };
    sceneRef.current = { scene, mesh: null, fit, invalidate, moveCamera };
    controls.addEventListener("change", invalidate);

    const onKeyDown = (event: KeyboardEvent) => {
      if (!fittedDistance || event.altKey || event.ctrlKey || event.metaKey) return;
      const key = event.key.toLowerCase();
      const direction = directions.find(({ label }) => key === `arrow${label}`);
      if (direction) {
        moveCamera(event.shiftKey ? "pan" : "orbit", direction.x, direction.y);
      } else if (key === "+" || key === "=" || key === "-") {
        moveCamera("zoom", key === "-" ? -1 : 1);
      } else if (key === "r" || key === "0") {
        moveCamera("reset");
      } else {
        return;
      }
      event.preventDefault();
    };
    container.addEventListener("keydown", onKeyDown);

    const resize = () => {
      const { clientWidth: width, clientHeight: height } = container;
      if (!width || !height) return;
      const aspect = width / height;
      if (camera.aspect !== aspect) {
        fittedDistance = resizePrintCamera(camera, controls.target, fittedRadius, fittedDistance, aspect);
        if (fittedDistance) updateDistanceLimits();
      }
      camera.updateProjectionMatrix();
      renderer.setSize(width, height);
      invalidate();
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(container);

    return () => {
      if (frame !== null) cancelAnimationFrame(frame);
      observer.disconnect();
      container.removeEventListener("keydown", onKeyDown);
      controls.removeEventListener("change", invalidate);
      controls.dispose();
      sceneRef.current?.mesh?.geometry.dispose();
      sceneRef.current?.mesh?.material.dispose();
      grid?.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
      sceneRef.current = null;
    };
  }, [hasModel]);

  useEffect(() => {
    const state = sceneRef.current;
    if (!state) return;
    if (state.mesh) {
      state.scene.remove(state.mesh);
      state.mesh.geometry.dispose();
      state.mesh.material.dispose();
      state.mesh = null;
    }
    if (!model) return;
    const geometry = new STLLoader().parse(model.data);
    geometry.rotateX(-Math.PI / 2);
    geometry.center();
    geometry.translate(0, -geometry.boundingBox!.min.y, 0);
    const material = new THREE.MeshStandardMaterial({ color: 0x7fc592, roughness: 0.75, metalness: 0.05, flatShading: true });
    const mesh = new THREE.Mesh(geometry, material);
    state.scene.add(mesh);
    state.mesh = mesh;
    state.fit(geometry);
    state.invalidate();
  }, [model]);

  return <div className="pa-viewer-canvas">
    <div ref={containerRef} className="pa-viewer-host" role={model && !unavailable ? "group" : undefined}
      tabIndex={model && !unavailable ? 0 : undefined}
      aria-label={model && !unavailable ? `Interactive 3D preview of ${model.filename}. Arrow keys to orbit, plus and minus to zoom, Shift and arrow keys to pan, R or 0 to reset.` : undefined} />
    {model && !unavailable && (
      <details className="pa-viewer-controls">
        <summary>Camera controls</summary>
        {(["Orbit", "Pan"] as const).map(label => (
          <div className="pa-viewer-control-row" key={label}>
            <span>{label}</span>
            {directions.map(({ label: direction, symbol, x, y }) => (
              <button key={direction} type="button" aria-label={`${label} ${direction}`} onClick={() => sceneRef.current?.moveCamera(label === "Orbit" ? "orbit" : "pan", x, y)}>{symbol}</button>
            ))}
          </div>
        ))}
        <div className="pa-viewer-control-row">
          <span>Zoom</span>
          <button type="button" aria-label="Zoom in" onClick={() => sceneRef.current?.moveCamera("zoom", 1)}>+</button>
          <button type="button" aria-label="Zoom out" onClick={() => sceneRef.current?.moveCamera("zoom", -1)}>−</button>
          <button type="button" onClick={() => sceneRef.current?.moveCamera("reset")}>Reset</button>
        </div>
      </details>
    )}
    {unavailable
      ? <span className="pa-viewer-empty">WebGL is unavailable. You can still download the STL from the chat.</span>
      : model
      ? <span className="pa-viewer-caption">{model.filename} · drag to rotate · scroll to zoom · right-drag to pan</span>
      : <span className="pa-viewer-empty">Ask for a part of campus — the model appears here</span>}
  </div>;
}
