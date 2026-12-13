"use client";

import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { outerRadius } from "@/lib/wind-turbine";

type TurbineSceneProps = {
  windSpeed: number;
  tipSpeedRatio: number;
  bucketRadius: number;
  overlapRatio: number;
  aspectRatio: number;
  spinning: boolean;
  label: string;
  unavailable: string;
};

type TurbineSceneState = {
  controls: OrbitControls;
  rotor: THREE.Group;
  target: number;
  wind: number;
  raf: number;
};

const scale = 10;
const bucketMaterial = new THREE.MeshStandardMaterial({ color: "#e8963c", metalness: 0.35, roughness: 0.42, side: THREE.DoubleSide });
const steelMaterial = new THREE.MeshStandardMaterial({ color: "#9aa4b5", metalness: 0.7, roughness: 0.35 });
const plateMaterial = new THREE.MeshStandardMaterial({ color: "#b9c2cf", metalness: 0.5, roughness: 0.5 });

export default function TurbineScene(props: TurbineSceneProps) {
  const host = useRef<HTMLDivElement>(null);
  const state = useRef<TurbineSceneState | null>(null);
  const [webglUnavailable, setWebglUnavailable] = useState(false);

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
    renderer.toneMappingExposure = 1.2;
    container.appendChild(renderer.domElement);
    renderer.domElement.tabIndex = 0;
    renderer.domElement.setAttribute("role", "group");

    const scene = new THREE.Scene();
    scene.background = new THREE.Color("#e8edf2");
    const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 600);
    camera.position.set(15, 11, 18);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, 6, 0);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.minDistance = 8;
    controls.maxDistance = 70;
    controls.listenToKeyEvents(renderer.domElement);
    controls.update();

    scene.add(new THREE.HemisphereLight("#f6faff", "#b1a79a", 1.85));
    const sun = new THREE.DirectionalLight("#ffffff", 1.5);
    sun.position.set(10, 16, 8);
    scene.add(sun);
    const fill = new THREE.DirectionalLight("#88a0c8", 0.5);
    fill.position.set(-9, 6, -10);
    scene.add(fill);

    const ground = new THREE.Mesh(
      new THREE.CircleGeometry(30, 48),
      new THREE.MeshStandardMaterial({ color: "#d4dce4", roughness: 0.95 }),
    );
    ground.rotation.x = -Math.PI / 2;
    scene.add(ground);

    const rotor = new THREE.Group();
    scene.add(rotor);

    const streakMaterial = new THREE.MeshBasicMaterial({ color: "#6f93b8", transparent: true, opacity: 0.45 });
    const streaks: THREE.Mesh[] = [];
    const streakGeometry = new THREE.BoxGeometry(2.6, 0.07, 0.07);
    for (let i = 0; i < 14; i++) {
      const streak = new THREE.Mesh(streakGeometry, streakMaterial);
      streak.position.set(-26 + Math.random() * 52, 1.5 + Math.random() * 17, -16 + Math.random() * 32);
      streaks.push(streak);
      scene.add(streak);
    }

    const resize = () => {
      const width = container.clientWidth, height = container.clientHeight;
      if (!width || !height) return;
      renderer.setSize(width, height);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(container);

    const st: TurbineSceneState = { controls, rotor, target: 0, wind: 0, raf: 0 };
    state.current = st;
    let previousTime: number | undefined;
    const loop = (time: number) => {
      st.raf = requestAnimationFrame(loop);
      const dt = (time - (previousTime ?? time)) / 1000;
      previousTime = time;
      rotor.rotation.y = (rotor.rotation.y - st.target * dt) % (2 * Math.PI);
      const drift = st.wind * scale * 0.35 * dt;
      for (const streak of streaks) {
        streak.position.x = ((streak.position.x + 28 + drift) % 56) - 28;
      }
      controls.update();
      renderer.render(scene, camera);
    };
    st.raf = requestAnimationFrame(loop);

    return () => {
      cancelAnimationFrame(st.raf);
      observer.disconnect();
      controls.dispose();
      clearRotor(st);
      streakGeometry.dispose();
      streakMaterial.dispose();
      ground.geometry.dispose();
      (ground.material as THREE.MeshStandardMaterial).dispose();
      renderer.dispose();
      renderer.domElement.remove();
      state.current = null;
    };
  }, []);

  useEffect(() => {
    host.current?.querySelector("canvas")?.setAttribute("aria-label", props.label);
  }, [props.label]);

  useEffect(() => {
    const st = state.current;
    if (!st) return;
    const physicalRadius = outerRadius(props.bucketRadius, props.overlapRatio);
    st.target = props.spinning ? (props.tipSpeedRatio * props.windSpeed) / physicalRadius : 0;
    st.wind = props.windSpeed;
  }, [props.windSpeed, props.tipSpeedRatio, props.bucketRadius, props.overlapRatio, props.spinning]);

  useEffect(() => {
    const st = state.current;
    if (!st) return;
    clearRotor(st);
    buildRotor(st.rotor, props.bucketRadius, props.overlapRatio, props.aspectRatio);
    const height = 2 * props.aspectRatio * props.bucketRadius * scale;
    st.controls.target.set(0, height / 2 + 1.5, 0);
    st.controls.update();
  }, [props.bucketRadius, props.overlapRatio, props.aspectRatio]);

  return <div className="sim-scene" ref={host}>
    {webglUnavailable && <p className="sim-scene-hint" role="status">{props.unavailable}</p>}
  </div>;
}

function clearRotor(st: TurbineSceneState) {
  for (const child of [...st.rotor.children]) {
    st.rotor.remove(child);
    const mesh = child as THREE.Mesh;
    if (mesh.geometry) mesh.geometry.dispose();
  }
}

function buildRotor(rotor: THREE.Group, bucketRadius: number, overlapRatio: number, aspectRatio: number) {
  const bucketR = bucketRadius * scale;
  const rotorRadius = outerRadius(bucketRadius, overlapRatio) * scale;
  const height = 2 * aspectRatio * bucketRadius * scale;
  const gapHalf = ((bucketRadius * (1 - overlapRatio)) / (1 + overlapRatio)) * scale;

  const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.45, height + 2, 20), steelMaterial);
  rotor.add(shaft);
  const downstream = new THREE.Mesh(new THREE.CylinderGeometry(bucketR, bucketR, height, 48, 1, true, 0, Math.PI), bucketMaterial);
  downstream.position.z = -gapHalf;
  rotor.add(downstream);
  const upstream = new THREE.Mesh(new THREE.CylinderGeometry(bucketR, bucketR, height, 48, 1, true, Math.PI, Math.PI), bucketMaterial);
  upstream.position.z = gapHalf;
  rotor.add(upstream);
  for (const y of [height / 2 + 0.15, -height / 2 - 0.15]) {
    const plate = new THREE.Mesh(new THREE.CylinderGeometry(rotorRadius * 1.05, rotorRadius * 1.05, 0.3, 48), plateMaterial);
    plate.position.y = y;
    rotor.add(plate);
  }
  rotor.position.y = height / 2 + 1.5;
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.55, height / 2 + 1.5, 16), steelMaterial);
  pole.position.y = -(height / 2 + 1.5) / 2;
  rotor.add(pole);
}
