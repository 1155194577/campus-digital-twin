"use client";

import { useEffect, useRef } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import type { MaskSolid } from "@/lib/light-mask";

type MaskSceneState = {
  renderer: THREE.WebGLRenderer;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  shade: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  bulb: THREE.Mesh<THREE.SphereGeometry, THREE.MeshStandardMaterial>;
  bulbLight: THREE.PointLight;
  raf: number;
};

export default function MaskScene({ solid, bulbOn, bulbRadius }: { solid: MaskSolid | null; bulbOn: boolean; bulbRadius: number }) {
  const host = useRef<HTMLDivElement>(null);
  const state = useRef<MaskSceneState | null>(null);

  useEffect(() => {
    const container = host.current;
    if (!container) return;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true });
    } catch {
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(renderer.domElement);
    renderer.domElement.tabIndex = 0;
    renderer.domElement.setAttribute("role", "group");
    renderer.domElement.setAttribute("aria-label", "Orbitable 3D preview of the light mask shade with the bulb inside");

    const scene = new THREE.Scene();
    scene.background = new THREE.Color("#0b0d12");
    const camera = new THREE.PerspectiveCamera(40, 1, 1, 4000);
    camera.position.set(185, 95, 225);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, 5, 0);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.autoRotate = true;
    controls.autoRotateSpeed = 1.1;
    controls.minDistance = 110;
    controls.maxDistance = 800;
    controls.listenToKeyEvents(window);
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

    const bulb = new THREE.Mesh(
      new THREE.SphereGeometry(bulbRadius, 48, 32),
      new THREE.MeshStandardMaterial({
        color: "#2f343f",
        roughness: 0.35,
        metalness: 0.1,
        emissive: new THREE.Color("#ffca7a"),
        emissiveIntensity: 0,
      }),
    );
    bulb.position.y = -bulbRadius * 0.3;
    scene.add(bulb);

    const bulbLight = new THREE.PointLight("#ffd9a3", 0, 2000, 2);
    bulbLight.position.copy(bulb.position);
    bulbLight.castShadow = true;
    bulbLight.shadow.mapSize.set(1024, 1024);
    bulbLight.shadow.camera.far = 2000;
    bulbLight.shadow.bias = -0.0008;
    scene.add(bulbLight);

    const shadeMaterial = new THREE.MeshStandardMaterial({
      color: "#d8b56a",
      metalness: 0.55,
      roughness: 0.38,
      side: THREE.DoubleSide,
    });
    const shade = new THREE.Mesh(new THREE.BufferGeometry(), shadeMaterial);
    shade.castShadow = true;
    scene.add(shade);

    const resize = () => {
      const width = container.clientWidth, height = container.clientHeight;
      if (!width || !height) return;
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(container);

    const st: MaskSceneState = { renderer, camera, controls, shade, bulb, bulbLight, raf: 0 };
    state.current = st;
    const loop = () => {
      st.raf = requestAnimationFrame(loop);
      controls.update();
      renderer.render(scene, camera);
    };
    loop();

    return () => {
      cancelAnimationFrame(st.raf);
      observer.disconnect();
      controls.dispose();
      shade.geometry.dispose();
      shadeMaterial.dispose();
      bulb.geometry.dispose();
      bulb.material.dispose();
      floor.geometry.dispose();
      (floor.material as THREE.MeshStandardMaterial).dispose();
      renderer.dispose();
      renderer.domElement.remove();
      state.current = null;
    };
  }, [bulbRadius]);

  useEffect(() => {
    const st = state.current;
    if (!st || !solid) return;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(solid.positions, 3));
    geometry.setIndex(new THREE.BufferAttribute(solid.indices, 1));
    geometry.rotateX(-Math.PI / 2);
    geometry.computeVertexNormals();
    st.shade.geometry.dispose();
    st.shade.geometry = geometry;
  }, [solid]);

  useEffect(() => {
    const st = state.current;
    if (!st) return;
    st.bulb.material.emissiveIntensity = bulbOn ? 2.4 : 0;
    st.bulb.material.color.set(bulbOn ? "#fff6e8" : "#2f343f");
    st.bulbLight.intensity = bulbOn ? 110000 : 0;
  }, [bulbOn]);

  return <div className="sim-scene" ref={host} />;
}
