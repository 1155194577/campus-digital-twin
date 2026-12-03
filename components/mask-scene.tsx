"use client";

import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import type { MaskSolid } from "@/lib/light-mask";

type MaskSceneState = {
  invalidate: () => void;
  setWaveView: (isWave: boolean) => void;
  shade: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  bulb: THREE.Mesh<THREE.SphereGeometry, THREE.MeshStandardMaterial>;
  bulbLight: THREE.PointLight;
};

export default function MaskScene({ solid, bulbOn, bulbRadius, bulbY }: { solid: MaskSolid | null; bulbOn: boolean; bulbRadius: number; bulbY?: number }) {
  const host = useRef<HTMLDivElement>(null);
  const state = useRef<MaskSceneState | null>(null);
  const [webglUnavailable, setWebglUnavailable] = useState(false);
  const isWave = bulbY !== undefined;

  useEffect(() => {
    const container = host.current;
    if (!container) return;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true });
    } catch {
      setWebglUnavailable(true);
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    renderer.shadowMap.enabled = true;
    // Soft PCF filtering approximates the penumbra of the extended bulb
    // source instead of an idealised point light.
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.shadowMap.autoUpdate = false;
    container.appendChild(renderer.domElement);
    renderer.domElement.tabIndex = 0;
    renderer.domElement.setAttribute("role", "group");
    renderer.domElement.setAttribute("aria-label", "Orbitable 3D preview of the light mask shade with the bulb inside");

    const scene = new THREE.Scene();
    scene.background = new THREE.Color("#0b0d12");
    const camera = new THREE.PerspectiveCamera(40, 1, 1, 4000);
    camera.position.set(145, 110, 250);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, 11, 0);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.minDistance = 110;
    controls.maxDistance = 800;
    controls.listenToKeyEvents(renderer.domElement);
    controls.update();

    const ambient = new THREE.HemisphereLight("#8fa3c0", "#1a140e", 0.4);
    const key = new THREE.DirectionalLight("#cfd8ea", 0.7);
    key.position.set(180, 260, 140);
    scene.add(ambient, key);

    const floor = new THREE.Mesh(
      new THREE.CircleGeometry(450, 64),
      new THREE.MeshStandardMaterial({ color: "#3c3630", roughness: 0.92 }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -135;
    floor.receiveShadow = true;
    scene.add(floor);

    const wall = new THREE.Mesh(
      new THREE.PlaneGeometry(410, 330),
      new THREE.MeshStandardMaterial({ color: "#383431", roughness: 1 }),
    );
    wall.position.set(0, 30, -105);
    wall.receiveShadow = true;
    scene.add(wall);

    const bulb = new THREE.Mesh(
      new THREE.SphereGeometry(1, 48, 32),
      new THREE.MeshStandardMaterial({
        color: "#2f343f",
        roughness: 0.35,
        metalness: 0.1,
        emissive: new THREE.Color("#ffca7a"),
        emissiveIntensity: 0,
      }),
    );
    scene.add(bulb);

    const bulbLight = new THREE.PointLight("#ffd9a3", 0, 2000, 2);
    bulbLight.castShadow = true;
    bulbLight.shadow.mapSize.set(2048, 2048);
    bulbLight.shadow.camera.near = 0.5;
    bulbLight.shadow.camera.far = 600;
    bulbLight.shadow.bias = -0.0008;
    // Blur radius for the shadow edges (an extended-source penumbra hint).
    bulbLight.shadow.radius = 5;
    scene.add(bulbLight);

    const shadeMaterial = new THREE.MeshStandardMaterial({
      color: "#d8b56a",
      metalness: 0.55,
      roughness: 0.38,
      side: THREE.DoubleSide,
    });
    const shade = new THREE.Mesh(new THREE.BufferGeometry(), shadeMaterial);
    shade.rotation.x = -Math.PI / 2;
    shade.castShadow = true;
    scene.add(shade);

    let frame: number | null = null;
    const invalidate = () => {
      frame ??= requestAnimationFrame(() => {
        frame = null;
        controls.update();
        renderer.render(scene, camera);
      });
    };
    controls.addEventListener("change", invalidate);
    let waveView = false;
    const updateProjection = () => {
      camera.zoom = waveView ? Math.min(1, camera.aspect) : 1;
      camera.updateProjectionMatrix();
    };
    const resize = () => {
      const width = container.clientWidth, height = container.clientHeight;
      if (!width || !height) return;
      renderer.setSize(width, height);
      camera.aspect = width / height;
      updateProjection();
      invalidate();
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(container);

    state.current = {
      shade, bulb, bulbLight,
      setWaveView: enabled => {
        if (waveView === enabled) return;
        waveView = enabled;
        if (enabled) {
          camera.position.set(215, 240, 425);
          controls.target.set(0, 105, 0);
        } else {
          camera.position.set(145, 110, 250);
          controls.target.set(0, 11, 0);
        }
        wall.position.z = enabled ? -130 : -105;
        controls.update();
        updateProjection();
      },
      invalidate: () => {
        renderer.shadowMap.needsUpdate = true;
        invalidate();
      },
    };

    return () => {
      if (frame !== null) cancelAnimationFrame(frame);
      observer.disconnect();
      controls.removeEventListener("change", invalidate);
      controls.dispose();
      shade.geometry.dispose();
      shadeMaterial.dispose();
      bulb.geometry.dispose();
      bulb.material.dispose();
      floor.geometry.dispose();
      floor.material.dispose();
      wall.geometry.dispose();
      wall.material.dispose();
      bulbLight.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      state.current = null;
    };
  }, []);

  useEffect(() => {
    const st = state.current;
    if (!st) return;
    st.setWaveView(isWave);
    st.invalidate();
  }, [isWave]);

  useEffect(() => {
    const st = state.current;
    if (!st) return;
    const geometry = new THREE.BufferGeometry();
    if (solid) {
      geometry.setAttribute("position", new THREE.BufferAttribute(solid.positions, 3));
      geometry.setIndex(new THREE.BufferAttribute(solid.indices, 1));
      geometry.computeVertexNormals();
    }
    st.shade.geometry.dispose();
    st.shade.geometry = geometry;
    st.invalidate();
  }, [solid]);

  useEffect(() => {
    const st = state.current;
    if (!st) return;
    st.bulb.scale.setScalar(bulbRadius);
    st.bulb.position.y = bulbY ?? -bulbRadius * 0.7;
    st.bulbLight.position.copy(st.bulb.position);
    st.invalidate();
  }, [bulbRadius, bulbY]);

  useEffect(() => {
    const st = state.current;
    if (!st) return;
    st.bulb.material.emissiveIntensity = bulbOn ? 2.4 : 0;
    st.bulb.material.color.set(bulbOn ? "#fff6e8" : "#2f343f");
    st.bulbLight.intensity = bulbOn ? 110000 : 0;
    st.invalidate();
  }, [bulbOn]);

  return <div className="sim-scene" ref={host}>
    {webglUnavailable && <p className="sim-scene-hint" role="status">WebGL is unavailable. You can still trace illumination or download the STL.</p>}
  </div>;
}
