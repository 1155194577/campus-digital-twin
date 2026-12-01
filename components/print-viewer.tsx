"use client";

import { useEffect, useRef } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { STLLoader } from "three/addons/loaders/STLLoader.js";

export type PrintViewerModel = { data: Uint8Array; filename: string };

export default function PrintViewer({ model, caption }: { model: PrintViewerModel | null; caption?: string }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<{
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    renderer: THREE.WebGLRenderer;
    controls: OrbitControls;
    mesh: THREE.Mesh | null;
    grid: THREE.GridHelper | null;
    fit: (geometry: THREE.BufferGeometry) => void;
  } | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0d1016);
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 5000);
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    container.appendChild(renderer.domElement);

    scene.add(new THREE.HemisphereLight(0xbcd3ff, 0x20262e, 1.4));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(120, 220, 80);
    scene.add(sun);
    const fill = new THREE.DirectionalLight(0x88aaff, 0.5);
    fill.position.set(-140, 90, -120);
    scene.add(fill);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.minDistance = 5;
    controls.maxDistance = 2000;
    controls.maxPolarAngle = Math.PI / 2 - 0.02;

    const fit = (geometry: THREE.BufferGeometry) => {
      geometry.computeBoundingBox();
      const box = geometry.boundingBox ?? new THREE.Box3();
      const size = box.getSize(new THREE.Vector3());
      const maxDim = Math.max(size.x, size.y, size.z, 1);
      const distance = ((maxDim / 2) / Math.tan((camera.fov * Math.PI) / 360)) * 1.7;
      camera.position.set(distance * 0.62, distance * 0.55, distance * 0.62);
      controls.target.set(0, size.y / 4, 0);
      controls.minDistance = maxDim * 0.15;
      controls.maxDistance = maxDim * 8;
      controls.update();
      const state = sceneRef.current;
      if (state?.grid) scene.remove(state.grid);
      const grid = new THREE.GridHelper(maxDim * 3, 20, 0x2c3442, 0x1c222c);
      scene.add(grid);
      if (state) state.grid = grid;
      camera.near = maxDim / 100;
      camera.far = maxDim * 20;
      camera.updateProjectionMatrix();
    };

    sceneRef.current = { scene, camera, renderer, controls, mesh: null, grid: null, fit };

    let frame = 0;
    const loop = () => {
      frame = requestAnimationFrame(loop);
      controls.update();
      renderer.render(scene, camera);
    };
    loop();

    const resize = () => {
      const width = container.clientWidth || 1;
      const height = container.clientHeight || 1;
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      renderer.setSize(width, height);
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(container);

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      controls.dispose();
      renderer.dispose();
      container.removeChild(renderer.domElement);
      sceneRef.current = null;
    };
  }, []);

  useEffect(() => {
    const state = sceneRef.current;
    if (!state) return;
    if (state.mesh) {
      state.scene.remove(state.mesh);
      state.mesh.geometry.dispose();
      (state.mesh.material as THREE.Material).dispose();
      state.mesh = null;
    }
    if (!model) return;
    const bytes = model.data.byteOffset === 0 && model.data.byteLength === model.data.buffer.byteLength
      ? model.data.buffer as ArrayBuffer
      : model.data.slice().buffer as ArrayBuffer;
    const geometry = new STLLoader().parse(bytes);
    geometry.rotateX(-Math.PI / 2);
    geometry.center();
    geometry.computeBoundingBox();
    const box = geometry.boundingBox ?? new THREE.Box3();
    geometry.translate(0, -(box.min.y ?? 0), 0);
    const material = new THREE.MeshStandardMaterial({ color: 0x7fc592, roughness: 0.75, metalness: 0.05, flatShading: true });
    const mesh = new THREE.Mesh(geometry, material);
    state.scene.add(mesh);
    state.mesh = mesh;
    state.fit(geometry);
  }, [model]);

  return <div className="pa-viewer-canvas" role="img" aria-label={model ? `Interactive 3D preview of ${model.filename}; drag to rotate, scroll to zoom` : "3D preview appears here when the agent builds a model"}>
    <div ref={containerRef} className="pa-viewer-host" />
    {model
      ? <span className="pa-viewer-caption">{caption ?? model.filename}</span>
      : <span className="pa-viewer-empty">Ask for a part of campus — the model appears here</span>}
  </div>;
}
