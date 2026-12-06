"use client";

import { useEffect, useRef } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { assetUrl } from "@/lib/asset-url";
import { BusFront, Cctv, ChevronsUp, Coffee, DoorOpen, Footprints, IceCreamCone, MoveHorizontal, MoveVertical, Toilet, TrainFront, TrendingUp, Utensils, UtensilsCrossed, Wine } from "lucide-react";
import { accessibilityKinds, deviceLabel, projectDevice } from "@/lib/campus-accessibility";
import type { AccessibilityDevice, AccessibilityKind } from "@/lib/campus-accessibility";
import { isTransitPlace, projectPlace, stationFor } from "@/lib/campus-places";
import type { CampusPlace, TransitPlace } from "@/lib/campus-places";
import { projectStop, stopLabel } from "@/lib/campus-bus";
import type { BusStop } from "@/lib/campus-bus";
import { cameraLabel, projectCamera } from "@/lib/campus-cctv";
import type { TrafficCamera } from "@/lib/campus-cctv";
import { foodKind, foodLabel, projectFood } from "@/lib/campus-food";
import type { FoodKind, FoodPlace } from "@/lib/campus-food";
import { partColors } from "@/lib/types";
import type { Campus, Feature, Layers, ModelInfo, Point, UpAxis, ViewMode, ViewerAction } from "@/lib/types";
import { campusFramePlanes, projectCampusFramePlane } from "@/lib/campus-frame";
import { pathOnPlatforms } from "@/lib/path-polygon";
import { pickCampusSurface, terrainCameraHeight, terrainFootprintRange, terrainHeight, terrainSegment, terrainTopLevels, terrainTopStep, type CampusTerrain, type TerrainRoof } from "@/lib/campus-terrain";
import { createDoubleTapDetector, createMapClickGesture } from "@/lib/map-click-gesture";
import { fitDistance, interpolatePose, viewDirection, type CameraPose } from "@/lib/camera-flight";
import { flyoverPose, flyoverShotDuration, type FlyoverCampus } from "@/lib/drone-flyover";
import { cuhkBuildingRegion, cuhkRegions, type CuhkRegion } from "@/lib/cuhk-regions";
import { buildingRoofElevation, buildingShape, combinedLandsdFootprintResolver, createLandsdPlinth, createRealFacadeTexture, facadeDimensions, facadeStyleFor, flattenLandsdBuilding, landsdBuildingBounds, landsdBuildingCoverage, landsdBuildingFiles, landsdCoveredFootprints, landsdModelClearsTerrain, landsdModelHasTextures, landsdPartialAboveFallback, liftLandsdGrayAtlasShadows, minimumBuildingCoverage, pickableBuildingParts, pickedBuildingFeature, projectFacadeUVs, projectRoofUVs, sampleFacadeRoof, type FacadeStyle } from "@/lib/campus-building-appearance";
import { landsdBuildingFrame } from "@/lib/combined-campus";
import { decodeCampusPointCloud } from "@/lib/csw-point-cloud";
import { fitGateOfWisdom, gateOfWisdomAsset, gateOfWisdomId, gateOfWisdomPlacement } from "@/lib/gate-of-wisdom";
import type { BuildingModelRequest } from "@/lib/building-model-download";
import { pedestrianPathColor, pedestrianStairColor, type PedestrianGraphSnapshot } from "@/lib/pedestrian-graph";

type Flight = { from: CameraPose; to: CameraPose; start: number; duration: number };

declare global {
  interface Window {
    __film?: { ready: boolean; duration: number; renderAt: (seconds: number) => void };
  }
}
type BuildingMesh = THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial | THREE.MeshStandardMaterial[]>;

type SceneState = {
  scene: THREE.Scene; camera: THREE.PerspectiveCamera; renderer: THREE.WebGLRenderer;
  controls: OrbitControls; groups: Record<keyof Layers, THREE.Group>; buildings: BuildingMesh[];
  roadVariants: { ground: THREE.Group; plaza: THREE.Group };
  plazaRoadPaths: Map<string, NonNullable<ReturnType<typeof pathOnPlatforms>>>;
  model: THREE.Group; span: number; flight?: Flight; maxDistance: number; initial: THREE.Vector3; invalidate: () => void;
  route: THREE.Group; pedestrianNetwork: THREE.Group;
  setActive: (active: boolean) => void;
  view: ViewMode; perspectivePose?: CameraPose; topFrame?: CameraPose; campusBounds: THREE.Box3; modelBounds?: THREE.Box3;
  topSelectionTarget?: THREE.Vector3;
  topTerrainLevels?: (x: number, z: number) => ReturnType<typeof terrainTopLevels>;
  updateTransitMarker?: () => void;
  updateDeviceMarkers?: () => void;
  updateStopMarkers?: () => void;
  updateFoodMarkers?: () => void;
  updateCctvMarkers?: () => void;
  heightAt: (x: number, z: number) => number;
  groundMaterial: THREE.MeshStandardMaterial;
  roofMaterial: THREE.MeshStandardMaterial;
  facadeMaps?: Map<FacadeStyle, THREE.Texture>;
  buildingOutlines?: THREE.LineSegments;
  buildingClippingPlanes: THREE.Plane[];
  clipBuildingMaterial: (material: THREE.Material) => void;
  unclipBuildingMaterial: (material: THREE.Material) => void;
  realisticBuildings: Map<string, THREE.Mesh[]>;
  realisticReady?: Promise<void>;
  gateReady?: Promise<void>;
  realisticRoofs: TerrainRoof[];
};

const groundColor = "#dce8dc";
const groundTop = -1;
const aerialTint = "#c4c4c4";
const roadColor = ({ category }: Feature) => category === "footway" || category === "path" ? "#fefcf4" : "#bdc8c7";

function getCameraPose(s: SceneState): CameraPose {
  return { position: s.camera.position.clone(), target: s.controls.target.clone() };
}

function isAtTopFrame(s: SceneState) {
  const frame = s.topFrame;
  return frame && frame.position.distanceToSquared(s.camera.position) < 1e-6 && frame.target.distanceToSquared(s.controls.target) < 1e-6;
}

const flightDuration = 650;
const minFramePolar = THREE.MathUtils.degToRad(30), maxFramePolar = THREE.MathUtils.degToRad(65);
const topOffset = (distance: number) => new THREE.Vector3(0, distance, .01);

function setMaxDistance(s: SceneState, distance: number) {
  s.maxDistance = distance;
  if (!s.flight) s.controls.maxDistance = distance;
}

function stopFlight(s: SceneState) {
  if (!s.flight) return;
  s.flight = undefined;
  s.controls.maxDistance = s.maxDistance;
}

function flyTo(s: SceneState, to: CameraPose, duration = flightDuration) {
  if (duration <= 0 || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    stopFlight(s);
    s.controls.target.copy(to.target); s.camera.position.copy(to.position);
    s.controls.update(); s.invalidate();
    return;
  }
  // Interpolated poses may leave the zoom range between two valid end poses.
  s.controls.maxDistance = Infinity;
  s.flight = { from: getCameraPose(s), to: { position: to.position.clone(), target: to.target.clone() }, start: performance.now(), duration };
  s.invalidate();
}

function frame(s: SceneState, center: THREE.Vector3, radius: number, zoom: "fit" | "closer") {
  const fit = THREE.MathUtils.clamp(fitDistance(radius, s.camera.fov, s.camera.aspect), s.controls.minDistance, s.maxDistance);
  const base = s.flight?.to ?? getCameraPose(s);
  const offset = base.position.clone().sub(base.target);
  const distance = zoom === "fit" || offset.length() > fit * 2.5 ? fit : offset.length();
  const position = s.view === "top" ? topOffset(distance)
    : distance === fit ? viewDirection(offset, minFramePolar, maxFramePolar).multiplyScalar(distance) : offset;
  const target = center.clone();
  if (s.view === "top") target.y = s.topTerrainLevels?.(target.x, target.z).target ?? target.y;
  flyTo(s, { target, position: position.add(target) });
}

function fitTopView(s: SceneState, animate = true) {
  const bounds = s.modelBounds ?? s.campusBounds;
  const size = bounds.getSize(new THREE.Vector3());
  const halfFov = THREE.MathUtils.degToRad(s.camera.getEffectiveFOV() / 2);
  const distance = size.y / 2 + Math.max(size.x / s.camera.aspect, size.z) * 1.15 / (2 * Math.tan(halfFov));
  setMaxDistance(s, Math.max(s.span * 3.2, distance * 1.3));
  s.camera.far = Math.max(s.span * 14, s.maxDistance + size.y);
  s.camera.updateProjectionMatrix();
  const target = bounds.getCenter(new THREE.Vector3());
  target.y = s.topTerrainLevels?.(target.x, target.z).target ?? target.y;
  s.topFrame = { target, position: target.clone().add(topOffset(Math.max(s.controls.minDistance, distance))) };
  flyTo(s, s.topFrame, animate ? flightDuration : 0);
}

function transitPosition(place: TransitPlace, campus: Campus, heightAt: SceneState["heightAt"]) {
  const [x, z] = projectPlace(place, campus.center);
  return new THREE.Vector3(x, heightAt(x, z) + 2, z);
}

function terrainGeometry(grid: CampusTerrain) {
  const geometry = new THREE.PlaneGeometry(grid.width, grid.depth, grid.columns - 1, grid.rows - 1);
  geometry.rotateX(-Math.PI / 2);
  const positions = geometry.getAttribute("position");
  grid.heights.forEach((height, i) => positions.setY(i, height));
  geometry.computeVertexNormals();
  return geometry;
}

function terrainSides(geometry: THREE.PlaneGeometry, grid: CampusTerrain, bottom: number) {
  const { columns, rows } = grid;
  const positions = geometry.getAttribute("position");
  const sides: number[] = [];
  const add = (a: number, b: number) => {
    const ax = positions.getX(a), az = positions.getZ(a), bx = positions.getX(b), bz = positions.getZ(b);
    const ay = positions.getY(a), by = positions.getY(b);
    sides.push(ax, ay, az, bx, by, bz, ax, bottom, az, ax, bottom, az, bx, by, bz, bx, bottom, bz);
  };
  const south = (rows - 1) * columns;
  for (let x = 0; x < columns - 1; x++) {
    add(x, x + 1);
    add(south + x + 1, south + x);
  }
  for (let z = 0; z < rows - 1; z++) {
    const west = z * columns, east = west + columns - 1;
    add(west + columns, west);
    add(east, east + columns);
  }
  const result = new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(sides, 3));
  result.computeVertexNormals();
  return result;
}

function terrainSurface(features: Feature[], grid: CampusTerrain, geometry: THREE.PlaneGeometry, kind: "park" | "water") {
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(grid.width); canvas.height = Math.ceil(grid.depth);
  const context = canvas.getContext("2d")!;
  context.fillStyle = kind === "water" ? "#9dcbd1" : "#a6c7ae";
  for (const { points } of features) {
    context.beginPath();
    points.forEach(([x, z], i) => {
      const a = (x / grid.width + .5) * canvas.width, b = (z / grid.depth + .5) * canvas.height;
      if (i === 0) context.moveTo(a, b);
      else context.lineTo(a, b);
    });
    context.fill();
  }
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  return new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({
    map, alphaTest: .5, roughness: .85,
    polygonOffset: true, polygonOffsetFactor: kind === "water" ? -2 : -1, polygonOffsetUnits: -1,
  }));
}
function placeFrame(s: SceneState, place: CampusPlace, campus: Campus) {
  if (isTransitPlace(place)) return { center: transitPosition(place, campus, s.heightAt), radius: 45 };
  const mesh = s.buildings.find(m => m.userData.feature.id === place.id);
  if (!mesh) return null;
  const models = s.realisticBuildings.get(place.id);
  const box = mesh.visible || !models?.length ? new THREE.Box3().setFromObject(mesh) : new THREE.Box3();
  for (const model of models ?? []) box.expandByObject(model);
  return { center: box.getCenter(new THREE.Vector3()), radius: Math.max(25, box.getSize(new THREE.Vector3()).length() / 2) };
}

function buildingMaterial(mesh: BuildingMesh) {
  return Array.isArray(mesh.material) ? mesh.material[1] : mesh.material;
}

function facadeTints(aerial: HTMLImageElement, campus: Campus, buildings: BuildingMesh[]) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1024;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return;
  context.drawImage(aerial, 0, 0, canvas.width, canvas.height);
  const image = context.getImageData(0, 0, canvas.width, canvas.height);
  for (const mesh of buildings) {
    const { points } = mesh.userData.feature as Feature;
    const rgb = sampleFacadeRoof(points, campus.width, campus.depth, image);
    const color = new THREE.Color("#e3dfd8");
    if (rgb) color.lerp(new THREE.Color().setRGB(rgb[0], rgb[1], rgb[2], THREE.SRGBColorSpace), .55);
    mesh.userData.realFacadeColor = color;
  }
}

function repairMountSterlingAtlas(material: THREE.MeshStandardMaterial, originals: Map<THREE.Texture, THREE.Texture>) {
  const original = material.map;
  if (material.name !== "B323432208201063A0_001" || !original?.image) return;
  let repaired = originals.get(original);
  if (!repaired) {
    const canvas = document.createElement("canvas");
    const image = original.image;
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return;
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
    liftLandsdGrayAtlasShadows(pixels.data);
    context.putImageData(pixels, 0, 0);
    repaired = original.clone();
    repaired.source = new THREE.Source(canvas);
    repaired.needsUpdate = true;
    originals.set(original, repaired);
  }
  material.map = repaired;
}

function tintRealisticBuilding(mesh: BuildingMesh, realistic: THREE.Mesh[], highlighted: boolean) {
  const facade = buildingMaterial(mesh);
  const { color, emissive } = facade;
  for (const part of realistic) {
    const material = part.material as THREE.MeshStandardMaterial;
    if (material === facade) continue;
    material.color.set(highlighted ? color : 0xffffff);
    material.emissive.copy(emissive);
  }
}

function stopFrame(s: SceneState, stop: BusStop, campus: Campus) {
  const [x, z] = projectStop(stop, campus.center);
  return { center: new THREE.Vector3(x, s.heightAt(x, z), z), radius: 45 };
}
function foodFrame(s: SceneState, place: FoodPlace, campus: Campus) {
  const [x, z] = projectFood(place, campus.center);
  return { center: new THREE.Vector3(x, s.heightAt(x, z), z), radius: 45 };
}
function cameraFrame(s: SceneState, camera: TrafficCamera, campus: Campus) {
  const [x, z] = projectCamera(camera, campus.center);
  return { center: new THREE.Vector3(x, s.heightAt(x, z), z), radius: 45 };
}
const foodIcons: Record<FoodKind, typeof Utensils> = {
  restaurant: UtensilsCrossed, fast_food: Utensils, cafe: Coffee, food_court: Utensils, bar: Wine, pub: Wine, ice_cream: IceCreamCone,
};
function disposeObject(object: THREE.Object3D) {
  object.traverse(child => {
    if (child instanceof THREE.Mesh || child instanceof THREE.Line || child instanceof THREE.Sprite || child instanceof THREE.Points) {
      if (!(child instanceof THREE.Sprite)) child.geometry?.dispose();
      const materials = Array.isArray(child.material) ? child.material : [child.material];
      materials.forEach((m: THREE.Material) => {
        for (const value of Object.values(m)) if (value instanceof THREE.Texture) value.dispose();
        m.dispose();
      });
    }
  });
}

function endpointMarker(point: Point, label: string, color: string, size: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 64;
  const context = canvas.getContext("2d")!;
  context.beginPath();
  context.arc(32, 32, 28, 0, 2 * Math.PI);
  context.fillStyle = color;
  context.fill();
  context.lineWidth = 4;
  context.strokeStyle = "white";
  context.stroke();
  context.fillStyle = "white";
  context.font = "bold 32px sans-serif";
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.fillText(label, 32, 33);
  const marker = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(canvas), depthTest: false, depthWrite: false, toneMapped: false }));
  marker.position.set(point[0], height + 4, point[1]);
  marker.scale.setScalar(size);
  marker.renderOrder = 2;
  return marker;
}

// STL files are Z-up by convention (slicers, 3d-print, py-touch-mapper); glTF is Y-up.
function fitModel(s: SceneState, upAxis: UpAxis): ModelInfo | null {
  const pivot = s.model.children[0];
  if (!pivot) return null;
  pivot.position.set(0, 0, 0); pivot.scale.setScalar(1);
  pivot.rotation.set(upAxis === "z" ? -Math.PI / 2 : 0, 0, 0);
  pivot.updateMatrixWorld(true);
  pivot.traverse(child => { if (child instanceof THREE.SkinnedMesh) child.skeleton.update(); });
  let box = new THREE.Box3().setFromObject(pivot, true);
  const size = box.getSize(new THREE.Vector3());
  const maxSize = Math.max(size.x, size.y, size.z);
  if (!Number.isFinite(maxSize) || maxSize <= 0) return null;
  pivot.scale.setScalar(s.span * .55 / maxSize);
  box = new THREE.Box3().setFromObject(pivot);
  const center = box.getCenter(new THREE.Vector3());
  const offset = new THREE.Vector3(-center.x, -box.min.y, -center.z);
  pivot.position.add(offset);
  s.modelBounds = box.translate(offset);
  stopFlight(s);
  s.controls.target.set(0, (box.max.y - box.min.y) / 2, 0); s.camera.position.copy(s.initial);
  if (s.view === "top") {
    s.perspectivePose = getCameraPose(s);
    fitTopView(s, false);
  } else { s.controls.update(); s.invalidate(); }
  let triangles = 0;
  pivot.traverse(child => { if (child instanceof THREE.Mesh) { const g = child.geometry as THREE.BufferGeometry; triangles += (g.index?.count ?? g.getAttribute("position")?.count ?? 0) / 3 * (child instanceof THREE.InstancedMesh ? child.count : 1); } });
  return { parts: pivot.children.length, triangles: Math.round(triangles), size: [size.x, size.z, size.y].map(v => v < maxSize * 1e-9 ? 0 : v) as ModelInfo["size"] };
}

const deviceIcons: Record<AccessibilityKind, typeof MoveVertical> = {
  lift: MoveVertical, escalator: ChevronsUp, walkway: MoveHorizontal, ramp: TrendingUp, toilet: Toilet, entrance: DoorOpen, tactile: Footprints,
};

export default function CampusScene({ campus, terrain, groundImage, showPointCloud, showWalkScan, layers, selected, scheduledBuildings, colorRegions, highlightedRegion, showTransit, devices, selectedDevice, onSelectDevice, stops, selectedStop, onSelectStop, food, selectedFood, onSelectFood, cameras, selectedCamera, onSelectCamera, onSelect, onMapPoint, routeStart, routeDestination, routePath, pedestrianGraph, view, action, modelFiles, upAxis, active, onError, onModelError, onReady, onModelInfo, onHeadingChange, buildingDownload, film }: {
  campus: Campus; layers: Layers; selected: CampusPlace | null; showTransit: boolean; onSelect: (f: CampusPlace | null) => void;
  devices?: AccessibilityDevice[]; selectedDevice?: AccessibilityDevice | null; onSelectDevice?: (device: AccessibilityDevice | null) => void;
  stops?: BusStop[]; selectedStop?: BusStop | null; onSelectStop?: (stop: BusStop) => void;
  food?: FoodPlace[]; selectedFood?: FoodPlace | null; onSelectFood?: (place: FoodPlace) => void;
  cameras?: TrafficCamera[]; selectedCamera?: TrafficCamera | null; onSelectCamera?: (camera: TrafficCamera) => void;
  terrain?: CampusTerrain;
  groundImage?: HTMLImageElement;
  film?: FlyoverCampus;
  showPointCloud: boolean;
  showWalkScan: boolean;
  scheduledBuildings?: ReadonlySet<string>;
  colorRegions: boolean; highlightedRegion: CuhkRegion | null;
  onMapPoint?: (point: Point) => void; routeStart?: Point; routeDestination?: Point; routePath?: Point[];
  pedestrianGraph?: PedestrianGraphSnapshot;
  view: ViewMode; action: ViewerAction | null; modelFiles: File[]; upAxis: UpAxis; active: boolean;
  buildingDownload?: { request: BuildingModelRequest; scenePending: boolean; complete: (request: BuildingModelRequest, error?: string) => void };
  onError: (error: string) => void; onModelError: () => void; onReady: () => void; onModelInfo: (info: ModelInfo | null) => void; onHeadingChange: (degrees: number) => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const transitMarker = useRef<HTMLButtonElement>(null);
  const deviceButtons = useRef(new globalThis.Map<string, HTMLButtonElement>());
  const stopButtons = useRef(new globalThis.Map<string, HTMLButtonElement>());
  const foodButtons = useRef(new globalThis.Map<string, HTMLButtonElement>());
  const cctvButtons = useRef(new globalThis.Map<string, HTMLButtonElement>());
  const state = useRef<SceneState | null>(null);
  const lastAction = useRef<ViewerAction | null>(null);
  const callbacks = useRef({ onSelect, onMapPoint, onError, onModelError, onReady, onModelInfo, onHeadingChange });
  const upAxisRef = useRef(upAxis);
  const showTransitMarker = showTransit && !modelFiles.length;
  const marker = showTransitMarker ? (selected && isTransitPlace(selected) ? selected : stationFor(campus.id)) : null;
  useEffect(() => { callbacks.current = { onSelect, onMapPoint, onError, onModelError, onReady, onModelInfo, onHeadingChange }; }, [onSelect, onMapPoint, onError, onModelError, onReady, onModelInfo, onHeadingChange]);

  useEffect(() => {
    if (!container.current) return;
    const host = container.current;
    let renderer: THREE.WebGLRenderer;
    try { renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, stencil: Boolean(terrain), preserveDrawingBuffer: Boolean(film) }); }
    catch { callbacks.current.onError("3D rendering is unavailable. Enable WebGL or try another browser; the building directory is still available."); return; }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setClearColor("#e9f0f0");
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.3;
    renderer.localClippingEnabled = true;
    host.appendChild(renderer.domElement);
    if (!film) {
      renderer.domElement.tabIndex = 0;
      renderer.domElement.setAttribute("role", "group");
      renderer.domElement.setAttribute("aria-label", "Interactive 3D view");
      renderer.domElement.setAttribute("aria-describedby", "scene-keyboard-help");
    }
    const scene = new THREE.Scene();
    const span = Math.max(campus.width, campus.depth);
    const heightAt = terrain ? (x: number, z: number) => terrainHeight(terrain, x, z) : () => 0;
    const camera = new THREE.PerspectiveCamera(38, 1, 1, span * 14);
    const initial = new THREE.Vector3(span * .58, span * .9 + heightAt(0, 0), span * .82);
    camera.position.copy(initial);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.y = heightAt(0, 0);
    if (film) controls.enabled = false;
    else controls.listenToKeyEvents(renderer.domElement);
    controls.keyRotateSpeed = 12;
    const projectedTarget = new THREE.Vector3();
    const projectedNorth = new THREE.Vector3();
    const updateNorthHeading = () => {
      projectedTarget.copy(controls.target).project(camera);
      projectedNorth.set(controls.target.x, controls.target.y, controls.target.z - 1).project(camera);
      const dx = (projectedNorth.x - projectedTarget.x) * camera.aspect;
      const dy = projectedNorth.y - projectedTarget.y;
      const length = Math.hypot(dx, dy);
      const heading = Number.isFinite(length) && length > 1e-6 ? Math.atan2(dx, dy) : controls.getAzimuthalAngle();
      callbacks.current.onHeadingChange(THREE.MathUtils.radToDeg(heading));
    };
    controls.enableDamping = true; controls.dampingFactor = .08;
    controls.maxPolarAngle = Math.PI / 2.15;
    controls.minDistance = 40; controls.maxDistance = span * 3.2;
    controls.zoomToCursor = true;
    // OrbitControls measures pinch centres in page coordinates but the canvas in viewport coordinates.
    type ZoomInternals = { _handleTouchMoveDolly(event: PointerEvent): void; _updateZoomParameters(x: number, y: number): void };
    const zoomInternals = controls as unknown as ZoomInternals;
    const pinchDolly = zoomInternals._handleTouchMoveDolly;
    const updateZoom = zoomInternals._updateZoomParameters;
    zoomInternals._handleTouchMoveDolly = function (this: ZoomInternals, event) {
      this._updateZoomParameters = (x, y) => updateZoom.call(this, x - window.scrollX, y - window.scrollY);
      try { pinchDolly.call(this, event); } finally { this._updateZoomParameters = updateZoom; }
    };
    scene.add(new THREE.HemisphereLight(0xffffff, 0x849c9a, 2.2));
    const sun = new THREE.DirectionalLight(0xfff6e8, 3.2);
    sun.position.set(-600,1000,300); scene.add(sun);
    const fill = new THREE.DirectionalLight(0xb7dbec, 1); fill.position.set(500,400,-400); scene.add(fill);
    const groups = { building: new THREE.Group(), road: new THREE.Group(), park: new THREE.Group(), water: new THREE.Group() };
    Object.values(groups).forEach(group => scene.add(group));
    const framePlanes = campusFramePlanes(campus.width, campus.depth);
    const projectedPlanes = framePlanes.map(() => new THREE.Plane());
    const clippingPlanes = [...framePlanes];
    const groundThickness = 8;
    const relief = terrain && terrainGeometry(terrain);
    const groundMaterial = new THREE.MeshStandardMaterial({ color: groundColor, roughness: 1 });
    const groundSide = new THREE.MeshStandardMaterial({ color: groundColor, roughness: 1 });
    const ground = relief ? new THREE.Mesh(relief, groundMaterial)
      // Only the box's top face (+y, material index 2) carries the aerial photo.
      : new THREE.Mesh(new THREE.BoxGeometry(campus.width, groundThickness, campus.depth), [groundSide, groundSide, groundMaterial, groundSide, groundSide, groundSide]);
    if (terrain) {
      ground.renderOrder = -1;
      groundMaterial.stencilRef = 1;
      groundMaterial.stencilZPass = THREE.ReplaceStencilOp;
    } else ground.position.y = groundTop - groundThickness / 2;
    scene.add(ground);
    const terrainClippedMaterials: THREE.Material[] = [];
    const clipToTerrain = (material: THREE.Material) => {
      if (!terrain) return;
      material.stencilFunc = THREE.EqualStencilFunc;
      material.stencilRef = 1;
      material.stencilWriteMask = 0;
      terrainClippedMaterials.push(material);
    };
    const roofMaterial = new THREE.MeshStandardMaterial({ color: aerialTint, roughness: .85, clippingPlanes });
    clipToTerrain(roofMaterial);
    const campusBounds = new THREE.Box3().setFromObject(ground);
    if (terrain && relief) {
      const skirt = terrainSides(relief, terrain, campusBounds.min.y - groundThickness);
      scene.add(new THREE.Mesh(skirt, new THREE.MeshStandardMaterial({ color: "#bfd0c5", roughness: 1 })));
    } else {
      const groundEdge = new THREE.LineSegments(new THREE.EdgesGeometry(ground.geometry), new THREE.LineBasicMaterial({ color: "#bed0c7", transparent: true, opacity: .6 }));
      groundEdge.position.copy(ground.position); scene.add(groundEdge);
    }
    const buildings: BuildingMesh[] = [];
    const terrainRoofs: TerrainRoof[] = [];
    const gateRequest = new AbortController();
    let gate: { mesh: BuildingMesh; placement: NonNullable<ReturnType<typeof gateOfWisdomPlacement>>; base: number; roof?: TerrainRoof } | undefined;
    const plazaSurfaces: { points: Point[]; height: number }[] = [];
    const outlines: THREE.BufferGeometry[] = [];
    const surfaces = { park: [] as THREE.BufferGeometry[], water: [] as THREE.BufferGeometry[] };
    const terrainSurfaces = { park: [] as Feature[], water: [] as Feature[] };
    for (const feature of campus.features) {
      const points = feature.points;
      if (points.length < 2) continue;
      for (const [x, z] of points) {
        campusBounds.min.x = Math.min(campusBounds.min.x, x);
        campusBounds.max.x = Math.max(campusBounds.max.x, x);
        campusBounds.min.z = Math.min(campusBounds.min.z, z);
        campusBounds.max.z = Math.max(campusBounds.max.z, z);
      }
      if (feature.kind === "road") continue;
      if (terrain && feature.kind !== "building") {
        terrainSurfaces[feature.kind].push(feature);
        continue;
      }
      const shape = buildingShape(points, feature.holes);
      const height = feature.kind === "building" ? feature.height : .4;
      const gatePlacement = gateOfWisdomPlacement(feature);
      let gateBase = groundTop;
      let base = 1, roof = base + height;
      if (terrain) {
        const { low, high } = terrainFootprintRange(terrain, points, feature.holes);
        // Seat the sculpture in the plaza rather than showing its STL print plate through sloped terrain.
        if (gatePlacement) gateBase = low - gatePlacement.width * .015 - .01;
        base = low - 1;
        roof = buildingRoofElevation(height, low, high, feature.roofElevation, feature.heightSource);
      }
      const geometry = new THREE.ExtrudeGeometry(shape, { depth: roof - base, bevelEnabled: false });
      geometry.rotateX(-Math.PI / 2);
      if (feature.kind !== "building") {
        surfaces[feature.kind].push(geometry.translate(0, feature.kind === "water" ? -.3 : .15, 0));
        continue;
      }
      const color = feature.name ? "#d3dce0" : "#e1e6e4";
      const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color, roughness: .85, metalness: .02, clippingPlanes }));
      projectRoofUVs(geometry, campus.width, campus.depth);
      const facadeStyle = facadeStyleFor(feature);
      const { bay, floor } = facadeDimensions(feature, facadeStyle);
      projectFacadeUVs(geometry, bay, floor);
      clipToTerrain(mesh.material);
      mesh.position.y = base;
      if (feature.category === "plaza") plazaSurfaces.push({ points, height: roof + .1 });
      campusBounds.max.y = Math.max(campusBounds.max.y, roof);
      let roofBounds: TerrainRoof | undefined;
      if (terrain) {
        geometry.computeBoundingBox();
        if (geometry.boundingBox) {
          const { min, max } = geometry.boundingBox;
          roofBounds = { minX: min.x, maxX: max.x, minZ: min.z, maxZ: max.z, height: roof };
          terrainRoofs.push(roofBounds);
        }
      }
      mesh.userData = { feature, baseColor: color, facadeStyle, region: campus.id === "cuhk" ? cuhkBuildingRegion(feature) : null };
      groups[feature.kind].add(mesh);
      buildings.push(mesh);
      if (gatePlacement) gate = { mesh, placement: gatePlacement, base: gateBase, roof: roofBounds };
      else outlines.push(new THREE.EdgesGeometry(geometry, 30).translate(0, mesh.position.y, 0));
    }
    const roadVariants = { ground: new THREE.Group(), plaza: new THREE.Group() };
    const plazaRoadPaths: SceneState["plazaRoadPaths"] = new Map();
    groups.road.add(roadVariants.ground, roadVariants.plaza);
    const batchRoads = { common: new Map<string, number[]>(), ground: new Map<string, number[]>(), plaza: new Map<string, number[]>() };
    const sampleRoad = (start: Point, end: Point) => terrain ? terrainSegment(terrain, start, end) : [start, end];
    const roadHeight = ([x, z]: Point) => heightAt(x, z) + .9;
    const batch = (roads: Map<string, number[]>, color: string) => {
      const positions = roads.get(color);
      if (positions) return positions;
      const created: number[] = [];
      roads.set(color, created);
      return created;
    };
    for (const road of campus.features) {
      if (road.kind !== "road" || road.points.length < 2) continue;
      const color = roadColor(road);
      const connected = plazaSurfaces.length ? pathOnPlatforms(road.points, plazaSurfaces, roadHeight, sampleRoad) : null;
      const groundPositions = batch(connected ? batchRoads.ground : batchRoads.common, color);
      for (let i = 1; i < road.points.length; i++) {
        const edge = sampleRoad(road.points[i - 1], road.points[i]);
        for (let j = 1; j < edge.length; j++) {
          const [x, z] = edge[j - 1], [endX, endZ] = edge[j];
          groundPositions.push(x, roadHeight(edge[j - 1]), z, endX, roadHeight(edge[j]), endZ);
        }
      }
      if (connected) {
        plazaRoadPaths.set(road.id, connected);
        const positions = batch(batchRoads.plaza, color);
        for (let i = 1; i < connected.length; i++) positions.push(...connected[i - 1], ...connected[i]);
      }
    }
    const roadGroups = { common: groups.road, ...roadVariants };
    for (const key of ["common", "ground", "plaza"] as const) {
      for (const [color, positions] of batchRoads[key]) {
        const geometry = new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
        const material = new THREE.LineBasicMaterial({ color, clippingPlanes });
        if (key === "plaza") clipToTerrain(material);
        roadGroups[key].add(new THREE.LineSegments(geometry, material));
      }
    }
    let buildingOutlines: THREE.LineSegments | undefined;
    if (outlines.length) {
      const material = new THREE.LineBasicMaterial({ color: "#819a9e", transparent: true, opacity: .35, clippingPlanes });
      clipToTerrain(material);
      buildingOutlines = new THREE.LineSegments(mergeGeometries(outlines), material);
      groups.building.add(buildingOutlines);
      outlines.forEach(geometry => geometry.dispose());
    }
    for (const kind of ["park", "water"] as const) {
      if (terrain && relief && terrainSurfaces[kind].length) {
        groups[kind].add(terrainSurface(terrainSurfaces[kind], terrain, relief, kind));
      }
      const geometries = surfaces[kind];
      if (!geometries.length) continue;
      const color = kind === "water" ? "#9dcbd1" : "#a6c7ae";
      groups[kind].add(new THREE.Mesh(mergeGeometries(geometries), new THREE.MeshStandardMaterial({ color, roughness: .85, metalness: .02, clippingPlanes })));
      geometries.forEach(geometry => geometry.dispose());
    }
    const model = new THREE.Group();
    const route = new THREE.Group();
    const pedestrianNetwork = new THREE.Group();
    scene.add(model, route, pedestrianNetwork);
    let frame: number | undefined;
    let visible = true;
    let ready = false;
    let dirty = false;
    let terrainOutlineClipped = false;
    let framesToSettle = 0;
    const dampingFrames = Math.ceil(Math.log(.001) / Math.log(1 - controls.dampingFactor));
    const schedule = () => { if (visible && !film) frame ??= requestAnimationFrame(render); };
    const invalidate = () => { dirty = true; schedule(); };
    const setActive = (active: boolean) => {
      visible = active;
      if (visible) invalidate();
      else if (frame !== undefined) {
        cancelAnimationFrame(frame);
        frame = undefined;
      }
    };
    const topTerrainLevelsAt = terrain && ((x: number, z: number) => terrainTopLevels(terrain, terrainRoofs.concat(sceneState.realisticRoofs), x, z, controls.minDistance));
    const sceneState: SceneState = { scene, camera, renderer, controls, groups, buildings, roadVariants, plazaRoadPaths, model, route, pedestrianNetwork, span, initial, invalidate, setActive, view: "perspective", campusBounds, maxDistance: controls.maxDistance, heightAt, topTerrainLevels: topTerrainLevelsAt, groundMaterial, roofMaterial, buildingOutlines, buildingClippingPlanes: clippingPlanes,
      clipBuildingMaterial: material => {
        clipToTerrain(material);
        material.stencilWrite = terrainOutlineClipped;
      },
      unclipBuildingMaterial: material => {
        const index = terrainClippedMaterials.indexOf(material);
        if (index !== -1) terrainClippedMaterials.splice(index, 1);
      },
      realisticBuildings: new Map(), realisticRoofs: [],
    };
    if (gate) {
      const { mesh, placement, base, roof } = gate;
      const signal = gateRequest.signal;
      const loadGate = async () => {
        const [{ GLTFLoader }, response] = await Promise.all([
          import("three/addons/loaders/GLTFLoader.js"),
          fetch(assetUrl(gateOfWisdomAsset), { signal }),
        ]);
        if (!response.ok) throw new Error("Gate model request failed");
        const { scene: asset } = await new GLTFLoader().parseAsync(await response.arrayBuffer(), "");
        try {
          if (signal.aborted) return;
          fitGateOfWisdom(asset, mesh, buildingMaterial(mesh), placement, base);
          if (roof) roof.height = new THREE.Box3().setFromObject(mesh).max.y;
          invalidate();
        } finally {
          disposeObject(asset);
        }
      };
      sceneState.gateReady = loadGate().catch(() => {
        if (!signal.aborted) callbacks.current.onError("The Gate of Wisdom model could not load. Its map footprint is still shown.");
      });
    }
    const flightPose: CameraPose = { position: new THREE.Vector3(), target: new THREE.Vector3() };
    function render() {
      const flight = sceneState.flight;
      if (flight) {
        const t = (performance.now() - flight.start) / flight.duration;
        const pose = t >= 1 ? flight.to : interpolatePose(flight.from, flight.to, t, flightPose);
        controls.target.copy(pose.target); camera.position.copy(pose.position);
        if (t >= 1) stopFlight(sceneState);
        dirty = true;
      }
      const moved = controls.update();
      const { x, y, z } = camera.position;
      let heightAdjusted = false;
      if (sceneState.view === "top" && topTerrainLevelsAt) {
        const levels = topTerrainLevelsAt(controls.target.x, controls.target.z);
        const delta = terrainTopStep(levels, controls.target.y, y);
        if (Math.abs(delta) > 1e-6) {
          controls.target.y += delta;
          camera.position.y += delta;
          heightAdjusted = true;
        }
      } else if (terrain) {
        const floor = terrainCameraHeight(terrain, x, y, z);
        if (y < floor) {
          camera.position.y = floor;
          camera.lookAt(controls.target);
          heightAdjusted = true;
        }
      }
      if (dirty || moved || heightAdjusted) {
        if (sceneState.view === "top" && !terrain) {
          framePlanes.forEach((plane, i) => projectCampusFramePlane(plane, groundTop, camera.position, projectedPlanes[i]));
          if (clippingPlanes.length === framePlanes.length) clippingPlanes.push(...projectedPlanes);
        } else {
          clippingPlanes.length = framePlanes.length;
        }
        const clipTerrainOutline = Boolean(terrain && sceneState.view === "top");
        if (clipTerrainOutline !== terrainOutlineClipped) {
          groundMaterial.stencilWrite = clipTerrainOutline;
          terrainClippedMaterials.forEach(material => { material.stencilWrite = clipTerrainOutline; });
          terrainOutlineClipped = clipTerrainOutline;
        }
        renderer.render(scene,camera);
        updateNorthHeading();
        sceneState.updateTransitMarker?.();
        sceneState.updateDeviceMarkers?.();
        sceneState.updateStopMarkers?.();
        sceneState.updateFoodMarkers?.();
        sceneState.updateCctvMarkers?.();
        if (!ready) { ready = true; callbacks.current.onReady(); }
        dirty = false;
      }
      frame = undefined;
      if (framesToSettle > 0) framesToSettle--;
      if (moved || heightAdjusted || sceneState.flight || framesToSettle > 0) schedule();
    }
    state.current = sceneState;
    controls.addEventListener("change", invalidate);
    const interrupt = () => stopFlight(sceneState);
    controls.addEventListener("start", interrupt);
    const resize = () => {
      const { width, height } = host.getBoundingClientRect();
      if (!width || !height) return;
      renderer.setSize(width,height);
      const aspectChanged = camera.aspect !== width / height;
      camera.aspect = width / height;
      if (sceneState.view === "top" && aspectChanged && isAtTopFrame(sceneState)) fitTopView(sceneState, false);
      else { camera.updateProjectionMatrix(); invalidate(); }
    };
    const observer = new ResizeObserver(resize); observer.observe(host); resize();
    const raycaster = new THREE.Raycaster();
    const gesture = createMapClickGesture();
    const doubleTap = createDoubleTapDetector();
    let tapPoint: THREE.Vector3 | null = null;
    const pickableBuildings = (placingRouteEndpoint = false) => groups.building.visible
      ? buildings.flatMap(mesh => {
        const real = sceneState.realisticBuildings.get(mesh.userData.feature.id) ?? [];
        return pickableBuildingParts(mesh.visible ? [mesh, ...real] : real, placingRouteEndpoint);
      })
      : [];
    const zoomPoint = (pointer: THREE.Vector2) => {
      raycaster.setFromCamera(pointer, camera);
      const hit = model.children.length ? raycaster.intersectObject(model, true)[0]
        : pickCampusSurface(raycaster, pickableBuildings(), clippingPlanes, terrain ? ground : undefined, terrainOutlineClipped);
      return hit?.point ?? raycaster.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Vector3());
    };
    const zoomAt = (hit: THREE.Vector3) => {
      const base = sceneState.flight?.to ?? getCameraPose(sceneState);
      const offset = base.position.clone().sub(base.target).multiplyScalar(.5).clampLength(controls.minDistance, sceneState.maxDistance);
      flyTo(sceneState, { target: hit, position: hit.clone().add(offset) }, 400);
    };
    const move = (event: PointerEvent) => {
      gesture.move(event);
      if (!event.buttons && event.pointerType !== "touch") return;
      framesToSettle = dampingFrames;
      schedule();
    };
    const up = (event: PointerEvent) => {
      if (!gesture.up(event)) return;
      const rect = renderer.domElement.getBoundingClientRect();
      const pointer = new THREE.Vector2((event.clientX-rect.left)/rect.width*2-1,-(event.clientY-rect.top)/rect.height*2+1);
      if (!callbacks.current.onMapPoint) {
        // Resolve the zoom point on the first tap; a selection flight may move the camera before the second.
        if (doubleTap.tap(event)) { const point = tapPoint ?? zoomPoint(pointer); if (point) zoomAt(point); tapPoint = null; return; }
        tapPoint = zoomPoint(pointer);
      }
      if (model.children.length) return;
      raycaster.setFromCamera(pointer,camera);
      const hit = pickCampusSurface(raycaster, pickableBuildings(Boolean(callbacks.current.onMapPoint)), clippingPlanes, terrain ? ground : undefined, terrainOutlineClipped);
      if (hit && hit.object !== ground) callbacks.current.onSelect(pickedBuildingFeature(hit));
      else if (callbacks.current.onMapPoint) {
        const point = terrain ? hit?.point
          : raycaster.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Vector3());
        if (point && framePlanes.every(plane => plane.distanceToPoint(point) >= 0)) callbacks.current.onMapPoint([point.x, point.z]);
      } else callbacks.current.onSelect(null);
    };
    renderer.domElement.addEventListener("pointerdown", gesture.down);
    renderer.domElement.addEventListener("pointermove", move);
    renderer.domElement.addEventListener("pointerup", up);
    renderer.domElement.addEventListener("pointercancel", gesture.cancel);
    renderer.domElement.addEventListener("keydown", interrupt);
    const lost = (event: Event) => { event.preventDefault(); callbacks.current.onError("The 3D graphics connection was interrupted. Reload the page to reconnect."); };
    renderer.domElement.addEventListener("webglcontextlost",lost);
    invalidate();
    return () => {
      gateRequest.abort();
      if (frame !== undefined) cancelAnimationFrame(frame);
      observer.disconnect(); controls.removeEventListener("change", invalidate); controls.removeEventListener("start", interrupt); controls.dispose();
      renderer.domElement.removeEventListener("keydown", interrupt);
      renderer.domElement.removeEventListener("pointerdown",gesture.down); renderer.domElement.removeEventListener("pointerup",up);
      renderer.domElement.removeEventListener("pointercancel",gesture.cancel);
      renderer.domElement.removeEventListener("pointermove",move);
      renderer.domElement.removeEventListener("webglcontextlost",lost);
      disposeObject(scene); roofMaterial.dispose(); renderer.dispose(); renderer.forceContextLoss(); host.removeChild(renderer.domElement); state.current=null;
    };
  }, [campus, terrain, film]);

  useEffect(() => { state.current?.setActive(active); }, [active, campus, terrain]);
  useEffect(() => {
    const s = state.current;
    if (!s || !showPointCloud) return;
    const controller = new AbortController();
    let cloud: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial> | undefined;
    const load = async () => {
      const response = await fetch(assetUrl(`/data/${campus.id}-point-cloud.bin`), { signal: controller.signal });
      if (!response.ok) throw new Error("Point cloud request failed");
      const buffer = await response.arrayBuffer();
      if (controller.signal.aborted) return;
      const { positions, colors } = decodeCampusPointCloud(campus.width, campus.depth, buffer);
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
      geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3, true));
      cloud = new THREE.Points(geometry, new THREE.PointsMaterial({ size: 1.4, vertexColors: true, toneMapped: false }));
      s.scene.add(cloud);
      s.invalidate();
    };
    load().catch(() => {
      if (!controller.signal.aborted) callbacks.current.onError("The LiDAR surface points could not load. The aerial map is still available.");
    });
    return () => {
      controller.abort();
      if (!cloud) return;
      cloud.removeFromParent();
      cloud.geometry.dispose();
      cloud.material.dispose();
      s.invalidate();
    };
  }, [campus, showPointCloud, terrain]);
  useEffect(() => {
    const s = state.current;
    if (!s || !showWalkScan) return;
    const controller = new AbortController();
    let cloud: THREE.Group | undefined;
    const load = async () => {
      const [{ GLTFLoader }, response] = await Promise.all([
        import("three/addons/loaders/GLTFLoader.js"),
        fetch(assetUrl("/data/cuhk-lingbot-walk.glb"), { signal: controller.signal }),
      ]);
      if (!response.ok) throw new Error("Walk scan request failed");
      const { scene: asset } = await new GLTFLoader().parseAsync(await response.arrayBuffer(), "");
      if (controller.signal.aborted) {
        disposeObject(asset);
        return;
      }
      cloud = asset;
      cloud.traverse(object => {
        if (!(object instanceof THREE.Points) || !(object.material instanceof THREE.PointsMaterial)) return;
        object.material.size = .18;
        object.material.sizeAttenuation = true;
        object.material.toneMapped = false;
      });
      s.scene.add(cloud);
      const bounds = new THREE.Box3().setFromObject(cloud).getBoundingSphere(new THREE.Sphere());
      frame(s, bounds.center, bounds.radius, "fit");
      s.invalidate();
    };
    load().catch(() => {
      if (!controller.signal.aborted) callbacks.current.onError("The LingBot walk scan could not load. The campus map is still available.");
    });
    return () => {
      controller.abort();
      if (!cloud) return;
      cloud.removeFromParent();
      disposeObject(cloud);
      s.invalidate();
    };
  }, [campus, showWalkScan, terrain]);
  useEffect(() => {
    const s = state.current;
    if (!s || !campus || !groundImage) return;
    const material = s.groundMaterial;
    const map = new THREE.Texture(groundImage);
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = s.renderer.capabilities.getMaxAnisotropy();
    map.needsUpdate = true;
    material.map = map;
    material.color.set(aerialTint);
    material.needsUpdate = true;
    s.roofMaterial.map = map;
    s.roofMaterial.needsUpdate = true;
    const styles: FacadeStyle[] = ["residential", "commercial", "industrial", "solid"];
    s.facadeMaps = new Map(styles.map(style => [style, createRealFacadeTexture(style)]));
    facadeTints(groundImage, campus, s.buildings);
    for (const mesh of s.buildings) {
      const facade = buildingMaterial(mesh);
      if (!facade.vertexColors) mesh.material = [s.roofMaterial, facade];
    }
    if (s.buildingOutlines) s.buildingOutlines.visible = false;
    s.invalidate();
    const controller = new AbortController();
    const clippingMaterials = new Set<THREE.Material>();
    const repairedAtlases = new Map<THREE.Texture, THREE.Texture>();
    const plinths: THREE.Mesh[] = [];
    let loaded: THREE.Group | undefined;
    const loadBuildings = async () => {
      const [{ GLTFLoader }, { MeshoptDecoder }] = await Promise.all([
        import("three/addons/loaders/GLTFLoader.js"),
        import("three/addons/libs/meshopt_decoder.module.js"),
      ]);
      const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
      const tiles = await Promise.allSettled(landsdBuildingFiles(campus.id).map(async url => {
        const response = await fetch(assetUrl(url), { signal: controller.signal });
        if (!response.ok) throw new Error("LandsD model request failed");
        return loader.parseAsync(await response.arrayBuffer(), "");
      }));
      const scene = new THREE.Group();
      for (const tile of tiles) if (tile.status === "fulfilled") scene.add(...tile.value.scene.children);
      if (controller.signal.aborted) { disposeObject(scene); return; }
      if (tiles.some(tile => tile.status === "rejected")) {
        callbacks.current.onError("Some Lands Department building models could not load. Aerial rooftops are still shown for those buildings.");
      }
      loaded = scene;
      const { x, z, scaleX } = landsdBuildingFrame(campus.center);
      scene.position.set(x, 0, z);
      scene.scale.x = scaleX;
      const byId = new Map(s.buildings
        .filter(mesh => mesh.userData.feature.id !== gateOfWisdomId)
        .map(mesh => [mesh.userData.feature.id, mesh]));
      const modelsById = new Map<string, THREE.Object3D[]>();
      const partialOverlays: { models: THREE.Object3D[]; parts: THREE.Mesh[] }[] = [];
      const terrainHeightAt = terrain ? s.heightAt : undefined;
      const resolveFootprint = campus.id === "combined"
        ? combinedLandsdFootprintResolver([...byId.values()].map(mesh => mesh.userData.feature)) : undefined;
      for (const model of scene.children) {
        const id = resolveFootprint ? resolveFootprint(model) : model.userData.featureId;
        const models = modelsById.get(id) ?? [];
        models.push(model);
        modelsById.set(id, models);
      }
      for (const [id, candidates] of modelsById) {
        const proxy = byId.get(id);
        const models = candidates.filter(model => {
          model.visible = landsdModelHasTextures(model) &&
            (!terrainHeightAt || landsdModelClearsTerrain(model, terrainHeightAt));
          return model.visible;
        });
        const coverage = proxy ? landsdBuildingCoverage(proxy.userData.feature.points, models, proxy.userData.feature.holes, terrainHeightAt) : 0;
        const replaces = coverage >= minimumBuildingCoverage;
        const partial = !replaces && proxy && terrain && coverage > 0 &&
          landsdPartialAboveFallback(coverage, Math.max(...models.map(model => landsdBuildingBounds(model).max.y)),
                                    landsdBuildingBounds(proxy).max.y);
        if (!proxy || (!replaces && !partial)) {
          models.forEach(model => { model.visible = false; });
          continue;
        }
        if (!terrain) flattenLandsdBuilding(models);
        const parts: THREE.Mesh[] = [];
        for (const model of models) {
          if (terrain) {
            const box = landsdBuildingBounds(model);
            s.realisticRoofs.push({ minX: box.min.x, maxX: box.max.x, minZ: box.min.z, maxZ: box.max.z, height: box.max.y });
          } else {
            const plinth = createLandsdPlinth(model, groundTop, buildingMaterial(proxy), proxy.userData.feature);
            if (plinth) {
              plinths.push(plinth);
              parts.push(plinth);
            }
          }
          model.traverse(child => {
            if (!(child instanceof THREE.Mesh)) return;
            child.userData.feature = proxy.userData.feature;
            child.material.clippingPlanes = s.buildingClippingPlanes;
            if (!clippingMaterials.has(child.material)) {
              if (campus.id === "csw" && child.material instanceof THREE.MeshStandardMaterial) repairMountSterlingAtlas(child.material, repairedAtlases);
              s.clipBuildingMaterial(child.material);
              clippingMaterials.add(child.material);
            }
            parts.push(child);
          });
        }
        s.realisticBuildings.set(id, parts);
        tintRealisticBuilding(proxy, parts, proxy.userData.highlighted);
        proxy.visible = !replaces;
        if (partial) partialOverlays.push({ models, parts });
      }
      if (terrainHeightAt && partialOverlays.length) {
        const fallbacks: Feature[] = s.buildings.filter(mesh => mesh.visible && byId.has(mesh.userData.feature.id) && !s.realisticBuildings.has(mesh.userData.feature.id))
          .map(mesh => mesh.userData.feature);
        for (const { models, parts } of partialOverlays) {
          const coveredFootprints = landsdCoveredFootprints(fallbacks, models, terrainHeightAt);
          for (const feature of coveredFootprints) byId.get(feature.id)!.visible = false;
          if (coveredFootprints.length) {
            for (const part of parts) part.userData.coveredFootprints = coveredFootprints;
          }
        }
      }
      s.groups.building.add(scene, ...plinths);
      scene.updateMatrixWorld(true);
      s.invalidate();
    };
    s.realisticReady = loadBuildings().catch(() => {
      if (!controller.signal.aborted) callbacks.current.onError("The Lands Department building models could not load. Aerial rooftops are still shown.");
    });
    return () => {
      controller.abort();
      clippingMaterials.forEach(s.unclipBuildingMaterial);
      if (loaded) { s.groups.building.remove(loaded); disposeObject(loaded); }
      for (const original of repairedAtlases.keys()) original.dispose();
      for (const plinth of plinths) {
        plinth.removeFromParent();
        plinth.geometry.dispose();
      }
      s.realisticBuildings.clear();
      s.realisticReady = undefined;
      s.realisticRoofs.length = 0;
      for (const mesh of s.buildings) {
        const facade = buildingMaterial(mesh);
        if (facade.vertexColors) continue;
        mesh.visible = true;
        mesh.material = facade;
        if (facade.map) { facade.map = null; facade.needsUpdate = true; }
        delete mesh.userData.realFacadeColor;
      }
      s.facadeMaps?.forEach(texture => texture.dispose());
      s.facadeMaps = undefined;
      if (s.buildingOutlines) s.buildingOutlines.visible = true;
      s.roofMaterial.map = null;
      map.dispose();
      if (material.map !== map) return;
      material.map = null;
      material.color.set(groundColor);
      material.needsUpdate = true;
      s.invalidate();
    };
  }, [groundImage, campus, terrain]);
  useEffect(() => {
    const s = state.current;
    if (!film || !s) return;
    const pose = { position: new THREE.Vector3(), target: new THREE.Vector3() };
    const capture = {
      ready: false,
      duration: flyoverShotDuration,
      renderAt(seconds: number) {
        flyoverPose(film, seconds, pose);
        s.camera.position.copy(pose.position);
        s.camera.lookAt(pose.target);
        s.camera.rotateZ(.025 * Math.sin(Math.PI * seconds / flyoverShotDuration));
        s.renderer.render(s.scene, s.camera);
      },
    };
    window.__film = capture;
    Promise.all([s.realisticReady, s.gateReady]).then(() => {
      if (window.__film !== capture) return;
      capture.renderAt(0);
      capture.ready = true;
    }).catch(() => callbacks.current.onError("The flyover could not be rendered."));
    return () => { delete window.__film; };
  }, [campus, film, groundImage, terrain]);
  const downloadRequest = buildingDownload?.request;
  const downloadScenePending = buildingDownload?.scenePending;
  const downloadComplete = buildingDownload?.complete;
  useEffect(() => {
    const s = state.current;
    if (!s || !campus || !downloadRequest || !downloadComplete || downloadScenePending) return;
    let cancelled = false;
    const { feature, format } = downloadRequest;
    const run = async () => {
      const [{ cropBuildingRoof, downloadBuildingModel, extractBuildingModel }] = await Promise.all([
        import("@/lib/building-model-download"), s.realisticReady,
        feature.id === gateOfWisdomId ? s.gateReady : undefined,
      ]);
      if (cancelled) return;
      const mesh = s.buildings.find(building => building.userData.feature.id === feature.id);
      if (!mesh) throw new Error("The building is not in this scene");
      const photos = [...s.realisticBuildings.values()].flat().filter(part => !part.userData.landsdPlinth &&
        (part.userData.feature.id === feature.id || (part.userData.coveredFootprints as Feature[] | undefined)?.some(record => record.id === feature.id)));
      const wall = buildingMaterial(mesh).clone();
      wall.emissive.set(0);
      if (!wall.vertexColors) {
        wall.color.set(mesh.userData.realFacadeColor ?? mesh.userData.baseColor);
        wall.map = s.facadeMaps?.get(mesh.userData.facadeStyle) ?? null;
      }
      const fallback = new THREE.Mesh(mesh.geometry, groundImage && !wall.vertexColors ? [s.roofMaterial, wall] : wall);
      fallback.visible = mesh.visible;
      mesh.updateWorldMatrix(true, false);
      fallback.matrixAutoUpdate = false;
      fallback.matrix.copy(mesh.matrixWorld);
      let model: THREE.Group | undefined;
      const materials = new Set<THREE.Material>();
      const textures: THREE.Texture[] = [];
      try {
        model = extractBuildingModel(feature, campus, fallback, photos);
        if (wall.vertexColors) {
          model.userData.geometry = "Gate of Wisdom model supplied by Johnny";
          model.userData.attribution = "Gate model supplied by Johnny; © OpenStreetMap contributors";
          model.userData.sources = ["https://www.openstreetmap.org/copyright"];
        }
        if (format === "glb") {
          for (const child of model.children as BuildingMesh[]) {
            if (child.material !== fallback.material && !Array.isArray(child.material)) {
              const material = child.material.clone();
              material.color.set(0xffffff);
              material.emissive.set(0);
              child.material = material;
              materials.add(material);
            } else if (groundImage && child.material === fallback.material && Array.isArray(child.material)) {
              const roof = cropBuildingRoof(child.geometry, s.roofMaterial, groundImage);
              if (roof) {
                child.material = [roof, wall];
                materials.add(roof);
                if (roof.map) textures.push(roof.map);
              }
            }
          }
        }
        await downloadBuildingModel(model, feature, format, () => !cancelled);
      } finally {
        for (const material of materials) material.dispose();
        for (const texture of textures) texture.dispose();
        wall.dispose();
        if (model) for (const child of model.children as THREE.Mesh[]) child.geometry.dispose();
      }
      if (!cancelled) downloadComplete(downloadRequest);
    };
    void run().catch(() => { if (!cancelled) downloadComplete(downloadRequest, "The building model could not be downloaded."); });
    return () => { cancelled = true; };
  }, [campus, terrain, groundImage, downloadRequest, downloadScenePending, downloadComplete]);
  useEffect(() => {
    const s=state.current; if(!s)return;
    for(const key of Object.keys(layers) as (keyof Layers)[]) s.groups[key].visible=layers[key] && !modelFiles.length;
    s.roadVariants.ground.visible=!layers.building;
    s.roadVariants.plaza.visible=layers.building;
    s.invalidate();
  }, [layers, campus, modelFiles, terrain]);
  useEffect(() => {
    const s = state.current;
    const node = transitMarker.current;
    if (!s || !node || !marker) return;
    const point = transitPosition(marker, campus, s.heightAt);
    const screen = new THREE.Vector3();
    s.updateTransitMarker = () => {
      screen.copy(point).project(s.camera);
      const visible = screen.z >= -1 && screen.z <= 1 && Math.abs(screen.x) < .94 && Math.abs(screen.y) < .92;
      node.hidden = !visible;
      if (!visible) return;
      node.style.left = `${((screen.x + 1) * 50).toFixed(2)}%`;
      node.style.top = `${((1 - screen.y) * 50).toFixed(2)}%`;
    };
    s.invalidate();
    return () => { s.updateTransitMarker = undefined; };
  }, [campus, marker, terrain]);
  useEffect(() => {
    const s = state.current;
    if (!s || !devices?.length) return;
    const points = devices.map(device => {
      const [x, z] = projectDevice(device, campus.center);
      return new THREE.Vector3(x, s.heightAt(x, z) + 2, z);
    });
    const screen = new THREE.Vector3();
    s.updateDeviceMarkers = () => {
      devices.forEach((device, index) => {
        const node = deviceButtons.current.get(device.id);
        if (!node) return;
        screen.copy(points[index]).project(s.camera);
        const visible = screen.z >= -1 && screen.z <= 1 && Math.abs(screen.x) < .96 && Math.abs(screen.y) < .94;
        node.hidden = !visible;
        if (!visible) return;
        node.style.left = `${((screen.x + 1) * 50).toFixed(2)}%`;
        node.style.top = `${((1 - screen.y) * 50).toFixed(2)}%`;
      });
    };
    s.invalidate();
    return () => { s.updateDeviceMarkers = undefined; };
  }, [campus, devices, terrain]);
  useEffect(() => {
    const s = state.current;
    if (!s || !stops?.length) return;
    const projected = stops.map(stop => {
      const [x, z] = projectStop(stop, campus.center);
      return { id: stop.id, x, y: s.heightAt(x, z) + 2, z };
    });
    const screen = new THREE.Vector3();
    s.updateStopMarkers = () => {
      for (const { id, x, y, z } of projected) {
        const node = stopButtons.current.get(id);
        if (!node) continue;
        screen.set(x, y, z).project(s.camera);
        const visible = screen.z >= -1 && screen.z <= 1 && Math.abs(screen.x) < .96 && Math.abs(screen.y) < .94;
        node.hidden = !visible;
        if (!visible) continue;
        node.style.left = `${((screen.x + 1) * 50).toFixed(2)}%`;
        node.style.top = `${((1 - screen.y) * 50).toFixed(2)}%`;
      }
    };
    s.invalidate();
    return () => { s.updateStopMarkers = undefined; };
  }, [campus, stops, terrain]);
  useEffect(() => {
    const s = state.current;
    if (!s || !food?.length) return;
    const projected = food.map(place => {
      const [x, z] = projectFood(place, campus.center);
      return { id: place.id, x, y: s.heightAt(x, z) + 2, z };
    });
    const screen = new THREE.Vector3();
    s.updateFoodMarkers = () => {
      for (const { id, x, y, z } of projected) {
        const node = foodButtons.current.get(id);
        if (!node) continue;
        screen.set(x, y, z).project(s.camera);
        const visible = screen.z >= -1 && screen.z <= 1 && Math.abs(screen.x) < .96 && Math.abs(screen.y) < .94;
        node.hidden = !visible;
        if (!visible) continue;
        node.style.left = `${((screen.x + 1) * 50).toFixed(2)}%`;
        node.style.top = `${((1 - screen.y) * 50).toFixed(2)}%`;
      }
    };
    s.invalidate();
    return () => { s.updateFoodMarkers = undefined; };
  }, [campus, food, terrain]);
  useEffect(() => {
    const s = state.current;
    if (!s || !cameras?.length) return;
    const projected = cameras.map(camera => {
      const [x, z] = projectCamera(camera, campus.center);
      return { id: camera.id, x, y: s.heightAt(x, z) + 2, z };
    });
    const screen = new THREE.Vector3();
    s.updateCctvMarkers = () => {
      for (const { id, x, y, z } of projected) {
        const node = cctvButtons.current.get(id);
        if (!node) continue;
        screen.set(x, y, z).project(s.camera);
        const visible = screen.z >= -1 && screen.z <= 1 && Math.abs(screen.x) < .96 && Math.abs(screen.y) < .94;
        node.hidden = !visible;
        if (!visible) continue;
        node.style.left = `${((screen.x + 1) * 50).toFixed(2)}%`;
        node.style.top = `${((1 - screen.y) * 50).toFixed(2)}%`;
      }
    };
    s.invalidate();
    return () => { s.updateCctvMarkers = undefined; };
  }, [campus, cameras, terrain]);
  useEffect(() => {
    const s = state.current; if(!s)return;
    for(const mesh of s.buildings) {
      const isSelected = mesh.userData.feature.id === selected?.id;
      const material=buildingMaterial(mesh);
      if (material.vertexColors) {
        material.emissive.set(isSelected ? "#391501" : 0);
        continue;
      }
      const region = mesh.userData.region as CuhkRegion | null;
      const baseColor = colorRegions && region
        ? highlightedRegion && region !== highlightedRegion ? "#e1e6e4" : cuhkRegions[region].color
        : mesh.userData.baseColor;
      const scheduled = scheduledBuildings?.has(mesh.userData.feature.id);
      const highlighted = Boolean(isSelected || scheduled || highlightedRegion && region);
      const facadeTint = colorRegions && region ? undefined : mesh.userData.realFacadeColor;
      material.color.set(isSelected ? "#317cff" : scheduled ? "#087e70" : groundImage && !highlighted ? facadeTint ?? baseColor : baseColor);
      const style = mesh.userData.facadeStyle as FacadeStyle;
      const facadeMap = groundImage && !highlighted ? s.facadeMaps?.get(style) ?? null : null;
      if (material.map !== facadeMap) { material.map = facadeMap; material.needsUpdate = true; }
      material.emissive.set(isSelected ? "#092649" : "#000000");
      mesh.userData.highlighted = highlighted;
      if (groundImage) {
        mesh.material = highlighted ? material : [s.roofMaterial, material];
        const realistic = s.realisticBuildings.get(mesh.userData.feature.id);
        if (realistic) tintRealisticBuilding(mesh, realistic, highlighted);
      }
    }
    s.invalidate();
  }, [selected,campus,scheduledBuildings,colorRegions,highlightedRegion,terrain,groundImage]);
  useEffect(() => {
    const s = state.current; if(!s)return;
    const place = selected && placeFrame(s, selected, campus);
    if (s.view === "top") s.topSelectionTarget = place?.center;
    if (place) frame(s, place.center, place.radius, "closer");
  }, [selected,campus,terrain]);
  useEffect(() => {
    const s=state.current; if(!s || film)return;
    const distance=s.camera.position.distanceTo(s.controls.target);
    s.view = view;
    if (view === "top") {
      s.perspectivePose = s.flight?.to ?? getCameraPose(s);
      s.topSelectionTarget = undefined;
      fitTopView(s);
      return;
    }
    setMaxDistance(s, s.span * 3.2);
    s.camera.far = s.span * 14;
    s.camera.updateProjectionMatrix();
    if (s.perspectivePose) {
      const { position, target } = s.perspectivePose;
      const center = s.topSelectionTarget ?? target;
      flyTo(s, { target: center.clone(), position: position.clone().sub(target).add(center) });
      s.topSelectionTarget = undefined;
      s.perspectivePose = undefined;
    } else if (!s.flight) flyTo(s, { target: s.controls.target.clone(), position: s.controls.target.clone().add(new THREE.Vector3(.5,.72,.65).normalize().multiplyScalar(distance)) });
  },[view,campus,terrain,film]);
  useEffect(() => {
    const s = state.current; if (!s) return;
    // Campus maps pan like a map; uploaded models keep orbit-first inspection.
    const orbit = modelFiles.length > 0 && view !== "top";
    s.controls.enableRotate = view !== "top";
    s.controls.screenSpacePanning = orbit;
    s.controls.mouseButtons.LEFT = orbit ? THREE.MOUSE.ROTATE : THREE.MOUSE.PAN;
    s.controls.mouseButtons.RIGHT = orbit ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE;
    s.controls.touches.ONE = orbit ? THREE.TOUCH.ROTATE : THREE.TOUCH.PAN;
    s.controls.touches.TWO = view === "top" || orbit ? THREE.TOUCH.DOLLY_PAN : THREE.TOUCH.DOLLY_ROTATE;
  }, [view, campus, modelFiles, terrain]);
  useEffect(() => {
    const s = state.current;
    if (!s) return;
    disposeObject(s.pedestrianNetwork);
    s.pedestrianNetwork.clear();
    s.invalidate();
    if (!pedestrianGraph || modelFiles.length) return;
    const paths: number[] = [], stairs: number[] = [];
    const drawnPlazaWays = new Set<string>();
    const vertex = ([x, z]: Point) => [x, s.heightAt(x, z) + 1.5, z];
    for (const { fromNode, toNode, highway, sourceWay } of pedestrianGraph.edges) {
      const positions = highway === "steps" ? stairs : paths;
      const plazaPath = layers.building ? s.plazaRoadPaths.get(sourceWay) : undefined;
      if (plazaPath) {
        if (drawnPlazaWays.has(sourceWay)) continue;
        drawnPlazaWays.add(sourceWay);
        const elevated = plazaPath.map(([x, y, z]) => [x, y + .6, z]);
        for (let i = 1; i < elevated.length; i++) positions.push(...elevated[i - 1], ...elevated[i]);
        continue;
      }
      const a = pedestrianGraph.nodes[fromNode].point, b = pedestrianGraph.nodes[toNode].point;
      const points = terrain ? terrainSegment(terrain, a, b) : [a, b];
      for (let i = 1; i < points.length; i++) positions.push(...vertex(points[i - 1]), ...vertex(points[i]));
    }
    for (const [color, positions] of [[pedestrianPathColor, paths], [pedestrianStairColor, stairs]] as const) {
      if (!positions.length) continue;
      const geometry = new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
      const material = new THREE.LineBasicMaterial({ color, toneMapped: false, clippingPlanes: s.buildingClippingPlanes });
      s.pedestrianNetwork.add(new THREE.LineSegments(geometry, material));
    }
  }, [campus, layers.building, modelFiles, pedestrianGraph, terrain]);
  useEffect(() => {
    const s = state.current;
    if (!s) return;
    disposeObject(s.route);
    s.route.clear();
    s.invalidate();
    if (modelFiles.length) return;
    const size = s.span * .032;
    if (routeStart) s.route.add(endpointMarker(routeStart, "A", "#073f75", size, s.heightAt(...routeStart)));
    if (routeDestination) s.route.add(endpointMarker(routeDestination, "B", "#841d51", size, s.heightAt(...routeDestination)));
    if (routePath && routePath.length > 1) {
      const positions: number[] = [];
      const halfWidth = s.span * .0022;
      const addVertex = (x: number, z: number) => positions.push(x, s.heightAt(x, z) + 3, z);
      const addStrip = ([x, z]: Point, [endX, endZ]: Point) => {
        const length = Math.hypot(endX - x, endZ - z);
        if (!length) return;
        const dx = (endZ - z) / length * halfWidth, dz = (x - endX) / length * halfWidth;
        addVertex(x + dx, z + dz); addVertex(endX + dx, endZ + dz); addVertex(endX - dx, endZ - dz);
        addVertex(x + dx, z + dz); addVertex(endX - dx, endZ - dz); addVertex(x - dx, z - dz);
      };
      for (let i = 1; i < routePath.length; i++) {
        const edge = terrain ? terrainSegment(terrain, routePath[i - 1], routePath[i]) : [routePath[i - 1], routePath[i]];
        for (let j = 1; j < edge.length; j++) addStrip(edge[j - 1], edge[j]);
      }
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
      const path = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ color: "#007570", side: THREE.DoubleSide, depthTest: false, depthWrite: false, toneMapped: false }));
      path.renderOrder = 1;
      s.route.add(path);
    }
  }, [campus, modelFiles, routeStart, routeDestination, routePath, terrain]);
  useEffect(() => {
    const s = state.current;
    if (!s || !routeStart || !routeDestination || modelFiles.length) return;
    const points = [routeStart, routeDestination, ...(routePath ?? [])];
    const box = new THREE.Box3().setFromPoints(points.map(([x, z]) => new THREE.Vector3(x, s.heightAt(x, z), z)));
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const radius = Math.max(110, Math.hypot(size.x, size.z) * .6) / (Math.tan(THREE.MathUtils.degToRad(s.camera.fov / 2)) * Math.min(1, s.camera.aspect));
    if (view === "top") center.y = s.topTerrainLevels?.(center.x, center.z).target ?? center.y;
    const offset = view === "top" ? topOffset(radius) : new THREE.Vector3(.5, .72, .65).normalize().multiplyScalar(radius);
    flyTo(s, { target: center, position: center.clone().add(offset) });
  }, [campus, modelFiles, routeStart, routeDestination, routePath, view, terrain]);
  useEffect(()=>{
    const s=state.current; if(!s||!action||lastAction.current===action)return;
    lastAction.current=action;
    if(action.type==="reset") flyTo(s,{target:new THREE.Vector3(0,s.heightAt(0,0),0),position:s.initial.clone()});
    if(action.type==="zoomIn"||action.type==="zoomOut") {
      const base=s.flight?.to??getCameraPose(s);
      const offset=base.position.clone().sub(base.target).multiplyScalar(action.type==="zoomIn"?.6:1.6).clampLength(s.controls.minDistance,s.maxDistance);
      flyTo(s,{target:base.target,position:base.target.clone().add(offset)},300);
    }
    const place=action.type==="focus"?(selectedCamera?cameraFrame(s,selectedCamera,campus):selectedFood?foodFrame(s,selectedFood,campus):selectedStop?stopFrame(s,selectedStop,campus):selected?placeFrame(s,selected,campus):null):null;
    if(place) frame(s,place.center,place.radius,"fit");
  },[action,selected,selectedStop,selectedFood,selectedCamera,campus]);
  useEffect(()=>{
    const s=state.current; if(!s)return;
    let cancelled=false;
    s.model.clear();
    const hadModel = Boolean(s.modelBounds);
    s.modelBounds = undefined;
    if (hadModel && s.view === "top") fitTopView(s);
    s.invalidate();
    if(!modelFiles.length){callbacks.current.onReady();return;}
    const load=async()=>{
      try {
        const pivot=new THREE.Group();
        // Parts keep their shared origin (e.g. py-touch-mapper's map-ways.stl + map-rest.stl).
        for(const [index,file] of modelFiles.entries()) {
          const extension=file.name.split(".").pop()?.toLowerCase();
          let object: THREE.Object3D;
          if(extension==="stl") {
            const {STLLoader}=await import("three/addons/loaders/STLLoader.js");
            const geometry=new STLLoader().parse(await file.arrayBuffer());
            if(!geometry.getAttribute("position")?.count){geometry.dispose();continue;}
            geometry.computeVertexNormals();
            object=new THREE.Mesh(geometry,new THREE.MeshStandardMaterial({color:partColors[index%partColors.length],roughness:.5,metalness:.12,side:THREE.DoubleSide}));
          } else if(extension==="glb") {
            const {GLTFLoader}=await import("three/addons/loaders/GLTFLoader.js");
            // Self-contained binary glTF only; external model resources are blocked.
            const manager=new THREE.LoadingManager(); manager.setURLModifier(url=>{if(!url.startsWith("blob:")&&!url.startsWith("data:"))throw new Error("Use a self-contained GLB without external resources.");return url;});
            object=(await new GLTFLoader(manager).parseAsync(await file.arrayBuffer(),"")).scene;
          } else throw new Error("Choose a binary .glb or .stl file.");
          object.name=file.name; pivot.add(object);
          if(cancelled)break;
        }
        if(cancelled){disposeObject(pivot);return;}
        s.model.add(pivot);
        const info=fitModel(s,upAxisRef.current);
        if(!info) {disposeObject(s.model);s.model.clear();throw new Error("The model contains no usable geometry.");}
        callbacks.current.onModelInfo(info); callbacks.current.onReady();
      }catch{if(!cancelled){callbacks.current.onModelError();callbacks.current.onError("Could not open this model. Choose a valid STL or self-contained GLB file.");}}
    };
    void load();
    return ()=>{cancelled=true;disposeObject(s.model);s.model.clear();};
  },[modelFiles,campus,terrain]);
  useEffect(()=>{ upAxisRef.current=upAxis; const s=state.current; if(s?.model.children.length) callbacks.current.onModelInfo(fitModel(s,upAxis)); },[upAxis]);
  return <>
    <div className="scene-canvas" ref={container}/>
    {marker&&<button key={marker.id} ref={transitMarker} hidden className="map-place-marker" aria-pressed={selected?.id===marker.id} onClick={()=>onSelect(marker)}><TrainFront size={12}/>{marker.kind==="exit"?`Exit ${marker.exit}`:marker.name}</button>}
    {stops?.map(stop=><button key={stop.id} ref={node=>{if(node)stopButtons.current.set(stop.id,node);else stopButtons.current.delete(stop.id);}} hidden className="bus-stop-marker" style={stop.kind==="station"?{background:"#1d4f8f"}:undefined} aria-pressed={selectedStop?.id===stop.id} title={stopLabel(stop)} aria-label={stopLabel(stop)} onClick={()=>onSelectStop?.(stop)}><BusFront size={11}/></button>)}
    {food?.map(place=>{ const Icon=foodIcons[place.kind]??Utensils; return <button key={place.id} ref={node=>{if(node)foodButtons.current.set(place.id,node);else foodButtons.current.delete(place.id);}} hidden className="food-marker" style={{background:foodKind(place.kind).color}} aria-pressed={selectedFood?.id===place.id} title={foodLabel(place)} aria-label={foodLabel(place)} onClick={()=>onSelectFood?.(place)}><Icon size={11} aria-hidden/></button>; })}
    {cameras?.map(camera=><button key={camera.id} ref={node=>{if(node)cctvButtons.current.set(camera.id,node);else cctvButtons.current.delete(camera.id);}} hidden className="cctv-marker" aria-pressed={selectedCamera?.id===camera.id} title={cameraLabel(camera)} aria-label={cameraLabel(camera)} onClick={()=>onSelectCamera?.(camera)}><Cctv size={11}/></button>)}
    {devices&&devices.length>0&&devices.map(device=>{
      const Icon=deviceIcons[device.kind];
      return <button key={device.id} ref={node=>{ if(node)deviceButtons.current.set(device.id,node); else deviceButtons.current.delete(device.id); }} hidden className="accessibility-marker" style={{background:accessibilityKinds[device.kind].color}} aria-pressed={selectedDevice?.id===device.id} aria-label={deviceLabel(device)} title={deviceLabel(device)} onClick={()=>onSelectDevice?.(device)}><Icon size={12} aria-hidden/></button>;
    })}
  </>;
}
