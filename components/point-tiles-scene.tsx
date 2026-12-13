"use client";

import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";

export type PointTilesStatus = {
  state: "loading" | "streaming" | "error";
  message: string;
  visible?: number;
  loaded?: number;
  failed?: number;
};

const TILESET_URL = "/tiles/cuhk-3dtiles/tileset.json";

// `stats` is public at runtime but missing from the 0.5 type declarations.
type TilesStats = { visible: number; loaded: number; failed: number };
const statsOf = (tiles: unknown): TilesStats => (tiles as { stats: TilesStats }).stats;

export default function PointTilesScene({ onStatus }: { onStatus: (status: PointTilesStatus) => void }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const statusRef = useRef(onStatus);
  statusRef.current = onStatus;
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let disposed = false;
    let cleanup: (() => void) | null = null;

    (async () => {
      const { TilesRenderer } = await import("3d-tiles-renderer");
      if (disposed) return;

      const scene = new THREE.Scene();
      scene.background = new THREE.Color(0x0d1016);
      const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 20000);
      let renderer: THREE.WebGLRenderer;
      try {
        renderer = new THREE.WebGLRenderer({ antialias: true });
      } catch {
        setUnavailable(true);
        statusRef.current({ state: "error", message: "WebGL is unavailable in this browser." });
        return;
      }
      renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
      container.appendChild(renderer.domElement);

      const controls = new OrbitControls(camera, renderer.domElement);
      controls.enableDamping = true;
      controls.dampingFactor = 0.08;

      // The tileset root carries a WGS84 east-north-up transform that places
      // the cloud at its real position on the globe (ECEF). The tileset is
      // centred on its own data, so once the first tileset lands we reorient
      // the group into three.js y-up and shift it so the cloud sits around the
      // origin: world = T(pos) · Q · (Rroot · p + t) with Q = Rx(-90°)·Rroot⁻¹
      // puts the centre at pos + Q·centre, so pos = -Q·centre, and the local
      // up axis lands on scene +y for a natural orbit.
      const tiles = new TilesRenderer(TILESET_URL);
      scene.add(tiles.group);

      const sphere = new THREE.Sphere();
      tiles.addEventListener("load-tileset", () => {
        const rootTransform = tiles.root?.transform;
        const qRoot = rootTransform
          ? new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().fromArray(rootTransform))
          : new THREE.Quaternion();
        const qGroup = new THREE.Quaternion()
          .setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0)) // source z-up into y-up
          .multiply(qRoot.clone().invert());
        if (tiles.getBoundingSphere(sphere)) {
          tiles.group.setRotationFromQuaternion(qGroup);
          tiles.group.position.copy(sphere.center).applyQuaternion(qGroup).negate();
          camera.up.set(0, 1, 0);
          const radius = Math.max(sphere.radius, 200);
          camera.position.set(radius * 0.45, radius * 1.05, radius * 0.95);
          camera.lookAt(0, 0, 0);
          controls.target.set(0, 0, 0);
          controls.update();
          statusRef.current({
            state: "streaming",
            message: "Streaming the campus point cloud.",
            visible: 0,
            loaded: 0,
            failed: 0,
          });
        }
      });

      // The tile glbs carry no material entry; give the point clouds a steady
      // screen-space size so the cloud reads at every zoom level.
      tiles.addEventListener("load-model", ({ scene: model }) => {
        if (!model) return;
        model.traverse(object => {
          if ((object as THREE.Points).isPoints) {
            const material = (object as THREE.Points).material as THREE.PointsMaterial;
            material.size = 1.6;
            material.sizeAttenuation = false;
            material.needsUpdate = true;
          }
        });
      });

      tiles.addEventListener("load-error", ({ tile }) => {
        if (!disposed && tile == null) {
          statusRef.current({ state: "error", message: "The campus tileset could not be loaded." });
        }
      });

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

      let frame = 0;
      let raf = 0;
      const tick = () => {
        if (disposed) return;
        frame++;
        controls.update();
        tiles.setCamera(camera);
        tiles.setResolutionFromRenderer(camera, renderer);
        tiles.update();
        renderer.render(scene, camera);
        if (frame % 45 === 0 && tiles.root) {
          const stats = statsOf(tiles);
          statusRef.current({
            state: stats.failed > 0 ? "error" : "streaming",
            message: stats.failed > 0
              ? `${stats.failed} tiles failed to load.`
              : "Streaming the campus point cloud.",
            visible: stats.visible,
            loaded: stats.loaded,
            failed: stats.failed,
          });
        }
        raf = requestAnimationFrame(tick);
      };
      cleanup = () => {
        cancelAnimationFrame(raf);
        observer.disconnect();
        controls.dispose();
        renderer.dispose();
        renderer.domElement.remove();
        tiles.dispose();
      };

      statusRef.current({ state: "loading", message: "Fetching the tileset." });
      tick();
    })().catch(() => {
      if (!disposed) {
        setUnavailable(true);
        statusRef.current({ state: "error", message: "The 3D Tiles renderer could not start." });
      }
    });

    return () => {
      disposed = true;
      cleanup?.();
    };
  }, []);

  return (
    <div ref={containerRef} className="sim-scene">
      {unavailable && <p className="sim-scene-hint" role="status">This preview needs WebGL, which is not available here.</p>}
    </div>
  );
}
