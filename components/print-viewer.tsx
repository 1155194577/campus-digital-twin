"use client";

import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { STLLoader } from "three/addons/loaders/STLLoader.js";

export type PrintViewerModel = { data: ArrayBuffer; filename: string };

export default function PrintViewer({ model }: { model: PrintViewerModel | null }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [unavailable, setUnavailable] = useState(false);
  const hasModel = Boolean(model);
  const sceneRef = useRef<{
    scene: THREE.Scene;
    mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial> | null;
    fit: (geometry: THREE.BufferGeometry) => void;
    invalidate: () => void;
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
    const fit = (geometry: THREE.BufferGeometry) => {
      geometry.computeBoundingSphere();
      const { center, radius } = geometry.boundingSphere!;
      const halfFov = THREE.MathUtils.degToRad(camera.fov / 2);
      const limitingHalfFov = Math.atan(Math.tan(halfFov) * Math.min(camera.aspect, 1));
      const distance = radius / Math.sin(limitingHalfFov) * 1.1;
      controls.target.copy(center);
      camera.position.set(0.62, 0.55, 0.62).setLength(distance).add(center);
      controls.minDistance = radius * 0.3;
      controls.maxDistance = Math.max(radius * 12, distance * 2);
      controls.update();
      if (grid) {
        scene.remove(grid);
        grid.dispose();
      }
      grid = new THREE.GridHelper(radius * 5, 20, 0x2c3442, 0x1c222c);
      scene.add(grid);
      camera.near = radius / 50;
      camera.far = controls.maxDistance + radius * 5;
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
    sceneRef.current = { scene, mesh: null, fit, invalidate };
    controls.addEventListener("change", invalidate);

    const resize = () => {
      const { clientWidth: width, clientHeight: height } = container;
      if (!width || !height) return;
      camera.aspect = width / height;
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

  return <div className="pa-viewer-canvas" role="img" aria-label={unavailable ? "3D preview unavailable" : model ? `Interactive 3D preview of ${model.filename}; drag to rotate, scroll to zoom` : "3D preview appears here when the agent builds a model"}>
    <div ref={containerRef} className="pa-viewer-host" />
    {unavailable
      ? <span className="pa-viewer-empty">WebGL is unavailable. You can still download the STL from the chat.</span>
      : model
      ? <span className="pa-viewer-caption">{model.filename} · drag to rotate · scroll to zoom · right-drag to pan</span>
      : <span className="pa-viewer-empty">Ask for a part of campus — the model appears here</span>}
  </div>;
}
