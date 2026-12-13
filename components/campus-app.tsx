"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import { preload } from "react-dom";
import { assetUrl } from "@/lib/asset-url";
import { Accessibility, ArrowDownToLine, ArrowUpRight, Box, Building2, BusFront, Cctv, Check, ChevronDown, ChevronRight, Crosshair, Database, DoorOpen, Expand, FileBox, Footprints, Info, Layers3, Leaf, LoaderCircle, Map, MapPin, Minus, MousePointer2, Move3D, Plus, RotateCcw, Search, SlidersHorizontal, TrainFront, Upload, UtensilsCrossed, Waves, X } from "lucide-react";
import { accessibilityKinds, buildingWheelchair, deviceAttribution, deviceBuilding, deviceFacts, deviceLabel, loadAccessibility, wheelchairLabels } from "@/lib/campus-accessibility";
import type { AccessibilityDevice, AccessibilityKind, AccessibilitySnapshot } from "@/lib/campus-accessibility";
import { loadBusStops, stopFacts, stopLabel } from "@/lib/campus-bus";
import { CCTV_REFRESH_MS, cameraFacts, cameraImageUrl, cameraLabel, loadCctvCameras } from "@/lib/campus-cctv";
import type { TrafficCamera } from "@/lib/campus-cctv";
import type { BusStop } from "@/lib/campus-bus";
import { foodFacts, foodKind, foodLabel, loadFood } from "@/lib/campus-food";
import type { FoodPlace } from "@/lib/campus-food";
import { cuhkCampusMap, isTransitPlace, placeAliases, projectPlace, railwayEntranceSource, searchPlaces, transitPlacesFor } from "@/lib/campus-places";
import type { CampusPlace, TransitPlace } from "@/lib/campus-places";
import type { BuildingModelFormat, BuildingModelRequest } from "@/lib/building-model-download";
import { cuhkBuildingRegion, cuhkRegions, type CuhkRegion } from "@/lib/cuhk-regions";
import { decodeCampusTerrain, type CampusTerrain } from "@/lib/campus-terrain";
import { flyoverShots, type FlyoverCampus } from "@/lib/drone-flyover";
import { featureLabel } from "@/lib/feature-label";
import { gateOfWisdomPlacement } from "@/lib/gate-of-wisdom";
import { combineCampuses, combinedCampusId, combinedSourceIds } from "@/lib/combined-campus";
import { partColors } from "@/lib/types";
import { buildingSupplementCampusIds, cswBuildingNameSource, cswBuildingSource, enrichCampusBuildings, type CswBuildingSupplement } from "@/lib/csw-buildings";
import type { Campus, Feature, Layers, ModelInfo, Point, UpAxis, ViewMode, ViewerAction } from "@/lib/types";
import { buildWalkingGraph, distance, findWalkingRoute, formatEndpoint, parseEndpoint } from "@/lib/walking-route";
import { pedestrianCampusIds, pedestrianPathColor, pedestrianStairColor, type PedestrianGraphSnapshot } from "@/lib/pedestrian-graph";
import { campusGeoJson, formatBounds, tactileArea, tactileCommand, tactileGeoJson } from "@/lib/tactile-area";
import RoutePlanner, { type EndpointSlot } from "./route-planner";
import NaCollegePrint from "./na-college-print";
import CourseTimetable from "./course-timetable";
import PrintComparison, { hasPrintReference } from "./print-comparison";
import TactileHandoff from "./tactile-handoff";
import SqlPortal from "./sql-portal";
import IndoorPlan from "./indoor-plan";

type SceneProps = ComponentProps<typeof import("./campus-scene").default>;
const CampusScene = dynamic(async () => {
  const { default: Scene } = await import("./campus-scene");
  return function SceneWhenReady({ campus, ...props }: Omit<SceneProps, "campus"> & { campus: Campus | null }) {
    return campus ? <Scene campus={campus} {...props}/> : null;
  };
}, { ssr: false });
const formatSize = (value: number) => value.toLocaleString("en-GB", value < 100 ? { maximumSignificantDigits: 3 } : { maximumFractionDigits: 0 });
const initialCampusId = "hkstp";
const campuses = [{id:"hkstp",short:"HKSTP",label:"HKSTP campus",name:"Hong Kong Science Park",tag:"Science & innovation"},{id:"cuhk",short:"CUHK",label:"CUHK campus",name:"The Chinese University of Hong Kong",tag:"Education & research"},{id:"csw",short:"CSW",label:"Cheung Sha Wan campus",name:"Cheung Sha Wan",tag:"Urban Kowloon"},{id:combinedCampusId,short:"HKSTP + CUHK",label:"HKSTP + CUHK combined",name:"Hong Kong Science Park and CUHK",tag:"Joined view"}];
const groundDataCampusIds = new Set(["hkstp","cuhk","csw",combinedCampusId]);
const pointCloudCampusIds = groundDataCampusIds;
async function loadCampusSnapshot(id: string, signal: AbortSignal): Promise<Campus> {
  const response = await fetch(`/data/${id}.json`, { signal });
  if (!response.ok) throw new Error("Campus data could not be loaded. Please try again.");
  return await response.json() as Campus;
}
async function loadCampus(id: string, signal: AbortSignal): Promise<Campus> {
  const snapshot = id === combinedCampusId
    ? Promise.all(combinedSourceIds.map(sourceId => loadCampusSnapshot(sourceId, signal))).then(combineCampuses)
    : loadCampusSnapshot(id, signal);
  if (!buildingSupplementCampusIds.has(id)) return snapshot;
  const buildings = fetch(`/data/${id}-buildings.json`, { signal }).then(async response =>
    response.ok ? await response.json() as CswBuildingSupplement : null
  ).catch(error => {
    if (signal.aborted) throw error;
    return null;
  });
  const [campus, supplement] = await Promise.all([snapshot, buildings]);
  return supplement ? enrichCampusBuildings(campus, supplement) : campus;
}
const layerOptions = [{key:"building",name:"Buildings",icon:Building2,color:"#b7c7cd"},{key:"road",name:"Roads & pathways",icon:Map,color:"#c2c9c3"},{key:"park",name:"Green spaces",icon:Leaf,color:"#92b79d"},{key:"water",name:"Water bodies",icon:Waves,color:"#8abcc6"}] as const;
const photoCovered = new Set<string>(["park","water"]);
const regionKeys = Object.keys(cuhkRegions) as CuhkRegion[];
const accessibilityKindKeys = Object.keys(accessibilityKinds) as AccessibilityKind[];
const charlesKaoStatueSource = "https://www.cpr.cuhk.edu.hk/en/press/the-chinese-university-unveils-statue-of-professor-sir-charles-kao/";

function normalizeBuildingName(name: string) {
  return name.normalize("NFKC").toLowerCase().replace(/['‘’ʼ.]/g,"").replace(/[\p{P}\s]+/gu," ").trim();
}

function TrafficCameraCard({camera,onClose,onFocus}:{camera:TrafficCamera;onClose:()=>void;onFocus:()=>void}) {
  const [imageUrl,setImageUrl]=useState(()=>cameraImageUrl(camera));
  const refresh=useCallback(()=>setImageUrl(cameraImageUrl(camera)),[camera]);
  useEffect(()=>{
    const timer=setInterval(refresh,CCTV_REFRESH_MS);
    return ()=>clearInterval(timer);
  },[refresh]);
  const facts=cameraFacts(camera);
  return <article className="feature-card cctv-card">
    <div className="feature-card-top"><span><Cctv size={15}/>TRAFFIC · CCTV</span><button className="icon-button" aria-label="Close traffic camera details" onClick={onClose}><X size={16}/></button></div>
    <h3>{cameraLabel(camera)}</h3>
    {camera.localName&&camera.localName!==camera.name&&<p className="local-name">{camera.localName}</p>}
    {/* eslint-disable-next-line @next/next/no-img-element */}
    <img className="cctv-snapshot" src={imageUrl} alt={`Live traffic snapshot from camera ${camera.id}`} width={320} height={240}/>
    {facts.length>0&&<div className="feature-facts">{facts.map(([term,definition])=><div key={term}><span>{term}</span><strong>{definition}</strong></div>)}</div>}
    <p className="height-note">Live traffic snapshot from the Transport Department. Images refresh about every two minutes.</p>
    <button className="primary-button" onClick={onFocus}><Crosshair size={15}/>Focus camera</button>
    <button className="osm-link" onClick={refresh}><RotateCcw size={12}/>Refresh snapshot</button>
    <a className="osm-link" href="https://data.gov.hk/en-data/dataset/hk-td-tis_2-traffic-snapshot-images" target="_blank" rel="noreferrer">Transport Department on DATA.GOV.HK<ArrowUpRight size={12}/></a>
  </article>;
}

function CampusFilm({ id }: { id: FlyoverCampus }) {
  const [data, setData] = useState<{ campus: Campus; terrain: CampusTerrain; image: HTMLImageElement }>();
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.src = assetUrl(`/data/${id}-aerial.webp`);
    Promise.all([
      loadCampus(id, signal),
      fetch(assetUrl(`/data/${id}-terrain.bin`), { signal }).then(response => {
        if (!response.ok) throw new Error("Could not load terrain.");
        return response.arrayBuffer();
      }),
      image.decode(),
    ]).then(([campus, grid]) => {
      if (!signal.aborted) setData({ campus, terrain: decodeCampusTerrain(campus.width, campus.depth, grid), image });
    }).catch(cause => {
      if (!signal.aborted) setError(cause.message);
    });
    return () => controller.abort();
  }, [id]);
  return (
    <div style={{ position: "fixed", inset: 0, pointerEvents: "none" }}>
      {error ? <p role="alert">{error}</p> : data && (
        <CampusScene campus={data.campus} terrain={data.terrain} groundImage={data.image} film={id}
          layers={{ building: true, road: false, park: false, water: false }} selected={null} showTransit={false}
          showPointCloud={false} showWalkScan={false} colorRegions={false} highlightedRegion={null}
          view="perspective" action={null} modelFiles={[]} upAxis="y" active={false}
          onError={setError} onSelect={noop} onModelError={noop} onReady={noop} onModelInfo={noop} onHeadingChange={noop} />
      )}
    </div>
  );
}

const noop = () => {};

export default function CampusApp() {
  const [film, setFilm] = useState<FlyoverCampus | false>(false);
  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    const id = query.get("campus") ?? initialCampusId;
    setFilm(query.get("film") === "1" ? (Object.hasOwn(flyoverShots, id) ? id as FlyoverCampus : initialCampusId) : false);
  }, []);
  return film ? <CampusFilm id={film} /> : <CampusExplorer />;
}

function CampusExplorer() {
  preload(`/data/${initialCampusId}.json`, { as: "fetch", crossOrigin: "anonymous" });
  const [campusId,setCampusId]=useState(initialCampusId);
  const [campus,setCampus]=useState<Campus|null>(null);
  const [loading,setLoading]=useState(true);
  const [sceneReady,setSceneReady]=useState(false);
  const [error,setError]=useState("");
  const [query,setQuery]=useState("");
  const [selectedId,setSelectedId]=useState<string|null>(null);
  const [locationReady,setLocationReady]=useState(false);
  const [planning,setPlanning]=useState(false);
  const [avoidSteps,setAvoidSteps]=useState(false);
  const [showPedestrianGraph,setShowPedestrianGraph]=useState(false);
  const [pedestrianData,setPedestrianData]=useState<{campusId:string; graph:PedestrianGraphSnapshot|null}>();
  const [tactileOpen,setTactileOpen]=useState(false);
  const [naPdfOpen,setNaPdfOpen]=useState(false);
  const closeNaPdf=useCallback(()=>setNaPdfOpen(false),[]);
  const [sqlOpen,setSqlOpen]=useState(false);
  const [indoorOpen,setIndoorOpen]=useState(false);
  const [timetableOpen,setTimetableOpen]=useState(false);
  const [scheduledBuildings,setScheduledBuildings]=useState<ReadonlySet<string>>();
  const [choosing,setChoosing]=useState<EndpointSlot>("start");
  const [startKey,setStartKey]=useState<string|null>(null);
  const [destinationKey,setDestinationKey]=useState<string|null>(null);
  const [layers,setLayers]=useState<Layers>({building:true,road:true,park:true,water:true});
  const [highlightedRegion,setHighlightedRegion]=useState<CuhkRegion|null>(null);
  const [view,setView]=useState<ViewMode>("perspective");
  const [terrainEnabled,setTerrainEnabled]=useState(false);
  const [terrainData,setTerrainData]=useState<{campus:Campus; grid:CampusTerrain}>();
  const [aerialEnabled,setAerialEnabled]=useState(false);
  const [buildingDownload,setBuildingDownload]=useState<(BuildingModelRequest & { campusId: string }) | null>(null);
  const finishBuildingDownload=useCallback((request:BuildingModelRequest,error?:string)=>{
    setBuildingDownload(current=>current===request?null:current);
    if(error)setError(error);
  },[]);
  const [aerialData,setAerialData]=useState<{campus:Campus; image:HTMLImageElement}>();
  const [pointCloudEnabled,setPointCloudEnabled]=useState(false);
  const [walkScanEnabled,setWalkScanEnabled]=useState(false);
  const [comparePrint,setComparePrint]=useState(false);
  useEffect(()=>{ if(!hasPrintReference(campusId)) setComparePrint(false); },[campusId]);
  const [accessibility,setAccessibility]=useState<AccessibilitySnapshot|null>(null);
  const [deviceKinds,setDeviceKinds]=useState<ReadonlySet<AccessibilityKind>>(new Set(accessibilityKindKeys));
  const [deviceId,setDeviceId]=useState<string|null>(null);
  const [action,setAction]=useState<ViewerAction|null>(null);
  const [tab,setTab]=useState<"explore"|"models">("explore");
  const [modelFiles,setModelFiles]=useState<File[]>([]);
  const [dragging,setDragging]=useState(false);
  const [modelInfo,setModelInfo]=useState<ModelInfo|null>(null);
  const [upAxis,setUpAxis]=useState<UpAxis>("z");
  const [mobileDirectory,setMobileDirectory]=useState(false);
  const [bus,setBus]=useState<BusStop[] | null>(null);
  const [showBus,setShowBus]=useState(true);
  const [selectedStop,setSelectedStop]=useState<BusStop|null>(null);
  const [food,setFood]=useState<FoodPlace[] | null>(null);
  const [showFood,setShowFood]=useState(true);
  const [selectedFoodPlace,setSelectedFoodPlace]=useState<FoodPlace|null>(null);
  const [cameras,setCameras]=useState<TrafficCamera[] | null>(null);
  const [showCctv,setShowCctv]=useState(true);
  const [selectedCamera,setSelectedCamera]=useState<TrafficCamera|null>(null);
  const upload=useRef<HTMLInputElement>(null);
  const viewer=useRef<HTMLDivElement>(null);
  const mapSurface=useRef<HTMLDivElement>(null);
  const directoryToggle=useRef<HTMLButtonElement>(null);
  const aboutDialog=useRef<HTMLDialogElement>(null);
  const search=useRef<HTMLInputElement>(null);
  const detailsHeading=useRef<HTMLHeadingElement>(null);
  const detailsTrigger=useRef<HTMLButtonElement|null>(null);
  const northNeedle=useRef<SVGPathElement>(null);
  const focusDetailsOnOpen=useRef(false);
  useEffect(()=>{
    const params = new URLSearchParams(window.location.search);
    const requestedCampus = campuses.find(item => item.id === params.get("campus"));
    const start = params.get("start"), destination = params.get("destination");
    const plan = params.get("plan") === "1" || !!start || !!destination;
    if (requestedCampus) setCampusId(requestedCampus.id);
    setSelectedId(params.get("selected"));
    setStartKey(start); setDestinationKey(destination);
    setPlanning(plan);
    setAvoidSteps(params.get("avoidSteps") === "1");
    if (plan) setView("top");
    if (start && !destination) setChoosing("destination");
    setLocationReady(true);
  },[]);
  useEffect(()=>{
    if (!locationReady) return;
    const url = new URL(window.location.href);
    for (const [key, value] of [["campus", campusId === "hkstp" && !planning && !selectedId ? null : campusId], ["selected", selectedId], ["plan", planning ? "1" : null], ["start", startKey], ["destination", destinationKey], ["avoidSteps", planning && avoidSteps ? "1" : null]] as const) {
      if (value) url.searchParams.set(key, value);
      else url.searchParams.delete(key);
    }
    if (url.href !== window.location.href) window.history.replaceState(window.history.state, "", url);
  },[campusId, selectedId, planning, startKey, destinationKey, avoidSteps, locationReady]);
  useEffect(()=>{
    if (!locationReady) return;
    const controller=new AbortController();
    setCampus(null);setLoading(true);setSceneReady(false);setError("");setQuery("");setModelFiles([]);setAction(null);setDeviceId(null);setAccessibility(null);
    loadCampus(campusId,controller.signal).then(data=>{setCampus(data);setLoading(false);}).catch(e=>{if(e.name!=="AbortError"){setError(e.message);setLoading(false);}});
    return ()=>controller.abort();
  },[campusId, locationReady]);
  useEffect(()=>{
    if (!locationReady || campusId !== "cuhk") return;
    const controller=new AbortController();
    loadAccessibility(campusId,controller.signal).then(data=>setAccessibility(data)).catch(()=>{});
    return ()=>controller.abort();
  },[campusId, locationReady]);
  useEffect(()=>{
    const controller=new AbortController();
    setBus(null);setSelectedStop(null);setFood(null);setSelectedFoodPlace(null);setCameras(null);setSelectedCamera(null);
    loadBusStops(campusId,controller.signal).then(snapshot=>setBus(snapshot?.stops??null)).catch(()=>{});
    loadFood(campusId,controller.signal).then(snapshot=>setFood(snapshot?.places??null)).catch(()=>{});
    loadCctvCameras(campusId,controller.signal).then(list=>setCameras(list)).catch(()=>{});
    return ()=>controller.abort();
  },[campusId]);
  const activeCampus = campus?.id === campusId ? campus : null;
  const pedestrianAvailable=pedestrianCampusIds.has(campusId);
  const pedestrianGraph=pedestrianData?.campusId===campusId?pedestrianData.graph??undefined:undefined;
  const pedestrianLoadFailed=pedestrianData?.campusId===campusId&&pedestrianData.graph===null;
  const needsPedestrianGraph=showPedestrianGraph||sqlOpen;
  useEffect(()=>{
    if(!pedestrianAvailable||!needsPedestrianGraph||pedestrianGraph)return;
    const controller=new AbortController();
    fetch(`/data/${campusId}-pedestrian-graph.json`,{signal:controller.signal})
      .then(response=>{
        if(!response.ok)throw new Error("Could not load pedestrian network.");
        return response.json() as Promise<PedestrianGraphSnapshot>;
      })
      .then(graph=>{if(!controller.signal.aborted)setPedestrianData({campusId,graph});})
      .catch(()=>{if(!controller.signal.aborted)setPedestrianData({campusId,graph:null});});
    return ()=>controller.abort();
  },[campusId,needsPedestrianGraph,pedestrianAvailable,pedestrianGraph]);
  const terrainAvailable=tab==="explore"&&!modelFiles.length&&groundDataCampusIds.has(campusId);
  const terrain=terrainAvailable&&terrainEnabled&&terrainData&&terrainData.campus===activeCampus?terrainData.grid:undefined;
  useEffect(()=>{
    if (!terrainAvailable || comparePrint || !terrainEnabled || !activeCampus || terrain) return;
    const controller=new AbortController();
    fetch(assetUrl(`/data/${activeCampus.id}-terrain.bin`),{signal:controller.signal}).then(response=>{
      if(!response.ok)throw new Error("Could not load terrain");
      return response.arrayBuffer();
    }).then(data=>{
      if(!controller.signal.aborted)setTerrainData({campus:activeCampus,grid:decodeCampusTerrain(activeCampus.width,activeCampus.depth,data)});
    }).catch(()=>{
      if(controller.signal.aborted)return;
      setTerrainEnabled(false);
      if(pointCloudCampusIds.has(activeCampus.id))setPointCloudEnabled(false);
      if(activeCampus.id==="cuhk")setWalkScanEnabled(false);
      setError("Terrain elevation could not be loaded. The flat map is still available.");
    });
    return ()=>controller.abort();
  },[activeCampus,comparePrint,terrain,terrainAvailable,terrainEnabled]);
  const groundImage=terrainAvailable&&aerialEnabled&&aerialData&&aerialData.campus===activeCampus?aerialData.image:undefined;
  const sceneLayers=useMemo(()=>groundImage?{...layers,park:false,water:false}:layers,[groundImage,layers]);

  useEffect(()=>{
    if (!terrainAvailable || comparePrint || !aerialEnabled || !activeCampus || groundImage) return;
    let cancelled=false,decoded=false;
    const image=new Image();
    image.decoding="async";
    image.crossOrigin="anonymous";
    image.src=assetUrl(`/data/${activeCampus.id}-aerial.webp`);
    image.decode().then(()=>{
      decoded=true;
      if(!cancelled)setAerialData({campus:activeCampus,image});
    }).catch(()=>{
      if(cancelled)return;
      setAerialEnabled(false);
      if(pointCloudCampusIds.has(activeCampus.id))setPointCloudEnabled(false);
      setError("The aerial photo could not be loaded. The grey ground is still available.");
    });
    return ()=>{cancelled=true;if(!decoded)image.src="";};
  },[activeCampus,comparePrint,groundImage,terrainAvailable,aerialEnabled]);
  const chooseGround=(aerial:boolean)=>{
    if(aerial===aerialEnabled)return;
    if(!aerial&&pointCloudCampusIds.has(campusId))setPointCloudEnabled(false);
    setAerialEnabled(aerial);
  };
  const requestBuildingDownload=(feature:Feature,format:BuildingModelFormat)=>{
    if(terrainAvailable){chooseGround(true);setTerrainEnabled(true);}
    setBuildingDownload({feature,format,campusId});
  };
  const pendingBuildingDownload=buildingDownload?.campusId===campusId&&!comparePrint?buildingDownload:null;
  const toggleTerrain=()=>{
    if(terrainEnabled&&pointCloudCampusIds.has(campusId))setPointCloudEnabled(false);
    if(terrainEnabled&&campusId==="cuhk")setWalkScanEnabled(false);
    setTerrainEnabled(!terrainEnabled);
  };
  const showPointCloud=pointCloudCampusIds.has(campusId)&&pointCloudEnabled&&Boolean(terrain&&groundImage);
  const togglePointCloud=()=>{
    if(!pointCloudEnabled){setTerrainEnabled(true);chooseGround(true);}
    setPointCloudEnabled(!pointCloudEnabled);
  };
  const isCuhk=activeCampus?.id==="cuhk";
  const toggleWalkScan=()=>{
    if(!walkScanEnabled){setTerrainEnabled(true);setView("perspective");}
    setWalkScanEnabled(!walkScanEnabled);
  };
  const transitPlaces=useMemo(()=>transitPlacesFor(campusId),[campusId]);
  const hasTransit=transitPlaces.length>0;
  const showTransit=hasTransit&&!planning;
  const selected=(showTransit?transitPlaces.find(f=>f.id===selectedId):null)??activeCampus?.features.find(f=>f.id===selectedId)??null;
  const gateHeight=selected&&!isTransitPlace(selected)?gateOfWisdomPlacement(selected)?.height:undefined;
  const selectedStation=selected&&isTransitPlace(selected)?transitPlaces.find(place=>place.kind==="station"&&(selected.kind==="station"?place.id===selected.id:selected.name.startsWith(place.name))):null;
  const selectedStationExits=selectedStation?transitPlaces.filter((place): place is Extract<TransitPlace,{kind:"exit"}>=>place.kind==="exit"&&place.name.startsWith(selectedStation.name)):[];
  const selectedStationMap=selectedStation&&selectedStation.kind==="station"?selectedStation.map:null;
  const start=useMemo(()=>activeCampus?parseEndpoint(activeCampus,startKey,transitPlaces):null,[activeCampus,startKey,transitPlaces]);
  const destination=useMemo(()=>activeCampus?parseEndpoint(activeCampus,destinationKey,transitPlaces):null,[activeCampus,destinationKey,transitPlaces]);
  const graph=useMemo(()=>activeCampus?buildWalkingGraph(activeCampus):null,[activeCampus]);
  const route=useMemo(()=>graph&&start&&destination?findWalkingRoute(graph,activeCampus?.walkDetails,start.point,destination.point,{avoidSteps}):null,[graph,activeCampus,start,destination,avoidSteps]);
  const area=activeCampus&&tactileArea(activeCampus.center,planning
    ? [...(start?[start.point]:[]), ...(destination?[destination.point]:[]), ...(route?.points??[])]
    : selected?(isTransitPlace(selected)?[projectPlace(selected,activeCampus.center)]:selected.points):[]);
  const endpointLabel=(endpoint:typeof start)=>{
    if (!endpoint) return null;
    const feature = transitPlaces.find(f=>f.id===endpoint.featureId)??activeCampus?.features.find(f => f.id === endpoint.featureId);
    return featureLabel(feature);
  };
  const accessibilityDevices=useMemo(()=>accessibility?.devices??[],[accessibility]);
  const visibleDevices=useMemo(()=>accessibilityDevices.filter(device=>deviceKinds.has(device.kind)),[accessibilityDevices,deviceKinds]);
  const deviceCounts=useMemo(()=>{
    const counts: Partial<Record<AccessibilityKind, number>> = {};
    for (const device of accessibilityDevices) counts[device.kind]=(counts[device.kind]??0)+1;
    return counts;
  },[accessibilityDevices]);
  const selectedDevice=useMemo(()=>deviceId?accessibilityDevices.find(device=>device.id===deviceId)??null:null,[accessibilityDevices,deviceId]);
  const selectedDeviceBuilding=selectedDevice&&activeCampus?deviceBuilding(selectedDevice,activeCampus):null;
  const selectedFoodBuilding=selectedFoodPlace&&activeCampus?deviceBuilding(selectedFoodPlace,activeCampus):null;
  const selectedDeviceAttribution=selectedDevice?deviceAttribution(selectedDevice):null;
  const buildings=useMemo(()=>campus?.features.filter(f=>f.kind==="building")??[],[campus]);
  const named=useMemo(()=>buildings.filter(f=>f.name).sort((a,b)=>a.name.localeCompare(b.name)),[buildings]);
  const footprintsByName=useMemo(()=>{
    const groups=new globalThis.Map<string,Feature[]>();
    for(const feature of named) {
      const group=groups.get(feature.name);
      if(group)group.push(feature);
      else groups.set(feature.name,[feature]);
    }
    return groups;
  },[named]);
  const places=useMemo(()=>hasTransit?[...transitPlaces,...named]:named,[hasTransit,transitPlaces,named]);
  const filtered=useMemo(()=>{
    if(hasTransit)return searchPlaces(planning||query.trim()?places:places.filter(p=>p.kind!=="exit"),campusId,query);
    const search=normalizeBuildingName(query);
    return named.filter(f=>normalizeBuildingName(`${f.name} ${f.localName??""}`).includes(search));
  },[hasTransit,places,campusId,named,planning,query]);
  const ready=useCallback(()=>setSceneReady(true),[]);
  const showError=useCallback((message:string)=>{setError(message);setSceneReady(true);},[]);
  const clearFailedModel=useCallback(()=>setModelFiles([]),[]);
  const showNorthHeading=useCallback((degrees:number)=>{
    northNeedle.current?.setAttribute("transform",`rotate(${degrees} 17 17)`);
  },[]);
  const putEndpoint=useCallback((key:string)=>{
    if (choosing === "start") {
      setStartKey(key);
      if (!destination) setChoosing("destination");
    } else {
      setDestinationKey(key);
      if (!start) setChoosing("start");
    }
  },[choosing,destination,start]);
  const onMapPoint=useCallback((point:Point)=>{
    const key=activeCampus&&formatEndpoint(activeCampus,{point});
    if(key) putEndpoint(key);
  },[activeCampus,putEndpoint]);
  const selectStop=useCallback((stop:BusStop|null)=>{
    setSelectedStop(stop);
    setSelectedId(null);
    setDeviceId(null);
    setSelectedFoodPlace(null);
    setSelectedCamera(null);
  },[]);
  const select=useCallback((feature:CampusPlace|null)=>{
    detailsTrigger.current=null;
    focusDetailsOnOpen.current=false;
    setDeviceId(null);
    setSelectedStop(null);
    setSelectedFoodPlace(null);
    setSelectedCamera(null);
    const transit = feature && isTransitPlace(feature);
    if (transit) setComparePrint(false);
    if (planning && tab === "explore" && (!comparePrint || transit) && feature) putEndpoint(feature.id);
    else setSelectedId(feature?.id??null);
    setMobileDirectory(false);
  },[comparePrint,planning,putEndpoint,tab]);
  const selectDevice=useCallback((device:AccessibilityDevice|null)=>{
    setSelectedId(null);
    setSelectedStop(null);
    setSelectedFoodPlace(null);
    setSelectedCamera(null);
    setDeviceId(device?.id??null);
    setMobileDirectory(false);
  },[]);
  const selectFood=useCallback((place:FoodPlace|null)=>{
    setSelectedId(null);
    setSelectedStop(null);
    setDeviceId(null);
    setSelectedFoodPlace(place);
    setSelectedCamera(null);
    setMobileDirectory(false);
  },[]);
  const selectCamera=useCallback((camera:TrafficCamera|null)=>{
    setSelectedId(null);
    setSelectedStop(null);
    setDeviceId(null);
    setSelectedFoodPlace(null);
    setSelectedCamera(camera);
    setMobileDirectory(false);
  },[]);
  const toggleDeviceKind=useCallback((kind:AccessibilityKind)=>{
    setDeviceKinds(previous=>{
      const next=new Set(previous);
      if (next.has(kind)) next.delete(kind);
      else next.add(kind);
      return next;
    });
  },[]);
  const clearRoute=()=>{setStartKey(null);setDestinationKey(null);setChoosing("start");};
  const togglePlanner=()=>{
    setTactileOpen(false);
    if (planning) clearRoute();
    else {
      setView("top");
      if (selected) {
        setStartKey(selected.id);setChoosing("destination");
        if (isTransitPlace(selected)) setSelectedId(null);
      }
    }
    setPlanning(!planning);
  };
  const showInfo=()=>aboutDialog.current?.showModal();
  const closeInfo=()=>aboutDialog.current?.close();
  const closeDetails=()=>{
    setSelectedId(null);
    const trigger=detailsTrigger.current;
    if (trigger) (trigger.getClientRects().length ? trigger : directoryToggle.current)?.focus();
    detailsTrigger.current=null;
  };
  useEffect(()=>{
    if (selected && focusDetailsOnOpen.current) detailsHeading.current?.focus();
    focusDetailsOnOpen.current=false;
  },[selected]);
  const command=(type:ViewerAction["type"])=>{
    if(type==="focus"&&selected){
      if(isTransitPlace(selected)&&mapSurface.current){
        const {top,height}=mapSurface.current.getBoundingClientRect();
        const center=top+height/2;
        if(center<30||center>window.innerHeight)mapSurface.current.scrollIntoView({block:"center"});
      }else if(!isTransitPlace(selected))setView("perspective");
    }
    setAction({type,at:Date.now()});
  };
  const chooseModels=(list?:FileList|null)=>{
    const files=Array.from(list??[]);
    if(!files.length)return;
    if(files.some(file=>!/\.(stl|glb)$/i.test(file.name))){setError("Please choose STL or self-contained GLB models.");return;}
    if(files.length>1&&files.some(file=>/\.glb$/i.test(file.name))){setError("Open one GLB at a time; several STL parts can be opened together.");return;}
    if(files.reduce((total,file)=>total+file.size,0)>50*1024*1024){setError("This model is too large. Please choose files smaller than 50 MB in total.");return;}
    setError("");setSelectedId(null);setUpAxis(/\.stl$/i.test(files[0].name)?"z":"y");setModelFiles(files);setModelInfo(null);setSceneReady(false);setTab("models");
  };
  const removeModel=(file:File)=>{setModelFiles(files=>files.filter(item=>item!==file));setError("");};
  const modelName=modelFiles.length>1?`${modelFiles.length} parts`:modelFiles[0]?.name;
  const exportData=()=>{
    if(!campus)return;
    const file=new Blob([JSON.stringify(campusGeoJson(campus))],{type:"application/geo+json"});
    const url=URL.createObjectURL(file);const link=document.createElement("a");link.href=url;link.download=`${campus.id}-campus.geojson`;link.click();URL.revokeObjectURL(url);
  };
  const exportTactileArea=()=>{
    if (!activeCampus || !area) return;
    const data=tactileGeoJson(activeCampus,area,planning?[start,destination]:[null,null],planning?route:null);
    const file=new Blob([JSON.stringify(data)],{type:"application/geo+json"});
    const url=URL.createObjectURL(file);
    const link=document.createElement("a");
    link.href=url;link.download=`${activeCampus.id}-tactile-area.geojson`;link.click();URL.revokeObjectURL(url);
  };
  const showTactile=tab==="explore"&&tactileOpen&&!!area;
  const showTimetable=tab==="explore"&&isCuhk&&timetableOpen&&!planning;
  const current=campuses.find(c=>c.id===campusId)!;
  const printAvailable=hasPrintReference(campusId);
  const printMode=comparePrint&&tab==="explore"&&printAvailable;
  const showPrint=printMode&&campus&&!loading;
  const showRegions=isCuhk&&tab==="explore"&&!printMode&&!modelFiles.length;
  const busStops=showBus&&bus?.length&&tab==="explore"&&!planning&&!printMode&&!modelFiles.length?bus:undefined;
  const toggleBusStops=(checked:boolean)=>{
    setShowBus(checked);
    if(!checked)setSelectedStop(null);
  };
  const foodPlaces=showFood&&food?.length&&tab==="explore"&&!planning&&!printMode&&!modelFiles.length?food:undefined;
  const toggleFood=(checked:boolean)=>{
    setShowFood(checked);
    if(!checked)setSelectedFoodPlace(null);
  };
  const cameraPlaces=showCctv&&cameras?.length&&tab==="explore"&&!planning&&!printMode&&!modelFiles.length?cameras:undefined;
  const toggleCctv=(checked:boolean)=>{
    setShowCctv(checked);
    if(!checked)setSelectedCamera(null);
  };
  const highlightRegion=(region:CuhkRegion|null)=>{
    setHighlightedRegion(current=>current===region?null:region);
    setLayers(previous=>({...previous,building:true}));
  };
  const searchLabel=hasTransit?"Find a place or code":"Find a building";
  return <div className="app-shell">
    <a className="skip-to-map" href="#map-view">Skip to map controls</a>
    <aside className="rail" aria-label="Main navigation">
      <Link className="brand-mark" href="/" aria-label="meshPotato home"><Layers3 size={25}/></Link>
      <div className="rail-divider"/>
      <button className={tab==="explore"?"rail-button active":"rail-button"} title="Campus explorer" aria-label="Campus explorer" aria-pressed={tab==="explore"} onClick={()=>{setTab("explore");setModelFiles([]);}}><Map size={21}/></button>
      <button className={tab==="models"?"rail-button active":"rail-button"} title="3D model viewer" aria-label="3D model viewer" aria-pressed={tab==="models"} onClick={()=>setTab("models")}><Box size={21}/></button>
      <button className="rail-button rail-bottom" title="About this twin" aria-label="About this twin" onClick={showInfo}><Info size={20}/></button>
      <div className="avatar">CA</div>
    </aside>
    <div className="workspace">
      <header className="topbar">
        <div className="identity"><strong>Campus Atlas<span className="beta">BETA</span></strong><span className="topbar-divider"/><span className="product-label">Digital twin workspace</span></div>
        <div className="topbar-actions"><span className="snapshot-pill"><span/>Geographic snapshot</span><button className="icon-button" aria-label="About data sources" onClick={showInfo}><Info size={18}/></button><a className="github-link" href="https://github.com/1155194577/py-touch-mapper-hk" target="_blank" rel="noreferrer">Project sources<ArrowUpRight size={14}/></a></div>
      </header>
      <main>
      <div className="page-heading"><div><div className="eyebrow">YOUR CAMPUS, IN CONTEXT</div><h1>{tab==="explore"?"A new perspective on campus.":"Bring your models into view."}</h1><p>{tab==="explore"?"Explore the places, buildings and spaces that connect us.":"Inspect a scan or printable model, right in your browser."}</p></div><button className="secondary-button export-button" onClick={exportData} disabled={!campus||loading}><ArrowDownToLine size={16}/>Export map data</button></div>
      <div className={`main-workspace ${(planning&&tab==="explore")||showTactile||showTimetable?"planning-workspace":""}`}>
        <section id="campus-directory" className={`directory ${mobileDirectory?"mobile-open":""}`} aria-label="Campus directory">
          <div className="directory-heading"><span className="section-label">WORKSPACE</span><button className="icon-button mobile-close" onClick={()=>setMobileDirectory(false)} aria-label="Close directory"><X size={17}/></button></div>
          <div className="campus-select"><span className="campus-icon"><Building2 size={21}/></span><div><label htmlFor="campus">Campus location</label><div className="select-wrap"><select id="campus" value={campusId} onChange={e=>{setCampusId(e.target.value);setSelectedId(null);setHighlightedRegion(null);clearRoute();}} aria-label="Campus location">{campuses.map(c=><option key={c.id} value={c.id}>{c.label}</option>)}</select><ChevronDown size={14}/></div></div></div>
          <div className="directory-tabs"><button className={tab==="explore"?"selected":""} aria-pressed={tab==="explore"} onClick={()=>{setTab("explore");setModelFiles([]);}}>Explore campus</button><button className={tab==="models"?"selected":""} aria-pressed={tab==="models"} onClick={()=>setTab("models")}>My models</button></div>
          {tab==="explore"?<>
            <div className="layer-heading"><h2>Map layers</h2><SlidersHorizontal size={15}/></div>
            <div className="layers">{layerOptions.map(({key,name,icon:Icon,color})=><label className="layer-row" key={key}><span className="layer-symbol" style={{color}}><Icon size={17}/></span><span>{name}</span><input type="checkbox" checked={layers[key]} disabled={Boolean(groundImage)&&photoCovered.has(key)} title={groundImage&&photoCovered.has(key)?"Shown by the aerial photo":undefined} onChange={e=>setLayers({...layers,[key]:e.target.checked})}/><span className="custom-check">{layers[key]&&<Check size={12}/>}</span></label>)}{bus&&bus.length>0&&<label className="layer-row"><span className="layer-symbol" style={{color:"#1d4f8f"}}><BusFront size={17}/></span><span>Bus stops</span><input type="checkbox" checked={showBus} onChange={e=>toggleBusStops(e.target.checked)}/><span className="custom-check">{showBus&&<Check size={12}/>}</span></label>}{food&&food.length>0&&<label className="layer-row"><span className="layer-symbol" style={{color:"#b45309"}}><UtensilsCrossed size={17}/></span><span>Canteens</span><input type="checkbox" checked={showFood} onChange={e=>toggleFood(e.target.checked)}/><span className="custom-check">{showFood&&<Check size={12}/>}</span></label>}{cameras&&cameras.length>0&&<label className="layer-row"><span className="layer-symbol" style={{color:"#a03030"}}><Cctv size={17}/></span><span>Traffic cameras</span><input type="checkbox" checked={showCctv} onChange={e=>toggleCctv(e.target.checked)}/><span className="custom-check">{showCctv&&<Check size={12}/>}</span></label>}</div>
            {pedestrianAvailable&&<div className="layers">
              <label className="layer-row"><span className="layer-symbol" style={{color:pedestrianPathColor}}><Footprints size={17}/></span><span>Pedestrian network</span><input type="checkbox" checked={showPedestrianGraph} onChange={e=>setShowPedestrianGraph(e.target.checked)}/><span className="custom-check">{showPedestrianGraph&&<Check size={12}/>}</span></label>
              {showPedestrianGraph&&<div className="pedestrian-legend" role="status">{pedestrianGraph?<><span><i style={{background:pedestrianPathColor}}/>Mapped connections</span><span><i style={{background:pedestrianStairColor}}/>Mapped stairs</span></>:pedestrianLoadFailed?"Pedestrian network unavailable.":"Loading pedestrian network…"}</div>}
            </div>}
            <div className="directory-rule"/>
            <div className="layer-heading"><h2>{hasTransit?"Places directory":"Building directory"}</h2><span className="count">{places.length}</span></div>
            <div className="search-field"><Search size={15}/><input ref={search} value={query} onChange={e=>setQuery(e.target.value)} placeholder={`${searchLabel}…`} aria-label={searchLabel}/>{query&&<button onClick={()=>{setQuery("");search.current?.focus();}} aria-label="Clear search"><X size={13}/></button>}</div>
            <div className="visually-hidden" role="status">{loading?"Loading campus":`${filtered.length} ${hasTransit?"places":"buildings"} found`}</div>
            <div className="building-list">{loading?<div className="list-message">Loading campus…</div>:filtered.length?filtered.map(f=>{
              const transit=isTransitPlace(f);
              const footprints=transit?[]:footprintsByName.get(f.name)??[];
              const sameArea=transit?[]:footprints.filter(other=>other.area===f.area);
              const footprintLabel=!transit&&footprints.length>1&&(f.area!=null&&sameArea.length===1?`${f.area.toLocaleString()} m²`:`Footprint ${footprints.indexOf(f)+1}`);
              const aliases=isCuhk&&!transit?placeAliases(campusId,f):[];
              const label=transit?(f.kind==="station"?`MTR · ${f.line??"East Rail line"}`:"MTR exit"):(f.category==="yes"?"Campus building":f.category.replaceAll("_"," "));
              return <button className={`building-row ${selected?.id===f.id?"selected":""}`} key={f.id} aria-expanded={planning?undefined:selected?.id===f.id} onClick={e=>{if(!transit)setLayers(l=>({...l,building:true}));select(f);if(!planning&&e.detail===0){detailsTrigger.current=e.currentTarget;if(selected?.id===f.id)detailsHeading.current?.focus();else focusDetailsOnOpen.current=true;}}}><span className="building-icon">{transit?<TrainFront size={16}/>:<Building2 size={16}/>}</span><span><strong>{f.name}</strong><small>{aliases.length?aliases.join(" · "):label}{footprintLabel&&<span style={{textTransform:"none"}}> · {footprintLabel}</span>}</small></span><ChevronRight size={13}/></button>;
            }):<div className="list-message">{hasTransit?"No places found. Try a name, code, or station exit.":"No buildings found. Try another name."}</div>}</div>
            {isCuhk&&showTransit&&<a className="campus-map-source" href={cuhkCampusMap} target="_blank" rel="noreferrer">Official CUHK campus map<ArrowUpRight size={12}/></a>}
          </>:<div className="model-panel"><div className="model-art"><FileBox size={40} strokeWidth={1.2}/></div><h2>Your models, a closer look.</h2><p>Open a scanned object or printable model to orbit, zoom and inspect it in 3D.</p><button className="primary-button" onClick={()=>upload.current?.click()}><Upload size={15}/>Open 3D model</button><small>STL or self-contained GLB · up to 50 MB · or drop files on the viewer</small><small>Select several STL parts (e.g. map-ways + map-rest) to view them together.</small>{modelFiles.map(file=><div className="loaded-model" key={file.name+file.lastModified}><FileBox size={17}/><span>{file.name}<small>{(file.size/1024/1024).toFixed(2)} MB · Local file</small></span><button className="icon-button" onClick={()=>removeModel(file)} aria-label={`Remove ${file.name}`}><X size={15}/></button></div>)}{modelFiles.length>0&&<div className="axis-setting"><div className="axis-heading"><span>Up axis</span><div className="view-switch" role="group" aria-label="Model up axis"><button className={upAxis==="z"?"selected":""} aria-pressed={upAxis==="z"} onClick={()=>setUpAxis("z")}>Z up</button><button className={upAxis==="y"?"selected":""} aria-pressed={upAxis==="y"} onClick={()=>setUpAxis("y")}>Y up</button></div></div><p>STL opens Z-up, as slicers expect; GLB opens Y-up, per glTF. Switch if the model lies on its side.</p></div>}<div className="privacy-note"><Check size={14}/>Your model stays on this device.</div></div>}
          <button className="secondary-button mobile-export" onClick={exportData} disabled={!campus||loading}><ArrowDownToLine size={15}/>Export map data</button>
          <div className="directory-footer"><span className="small-dot"/>Built on open geographic data<button onClick={showInfo} aria-label="Read map attribution"><ArrowUpRight size={13}/></button></div>
        </section>
        <section className="map-section" id="map-view" aria-labelledby={showPrint?"print-heading":"map-title"} tabIndex={-1}>
          {tab==="explore"&&<div className="route-toolbar"><button className="secondary-button" type="button" aria-expanded={planning} onClick={()=>{setComparePrint(false);setTimetableOpen(false);togglePlanner();}}>{planning?"Close route planner":"Plan route"}</button><button className="secondary-button" type="button" aria-expanded={showTactile} onClick={()=>setTactileOpen(!tactileOpen)} disabled={!area} title={area?undefined:"Select a place or a route point first"}>Prepare tactile map</button>{isCuhk&&!planning&&<button className="secondary-button" type="button" onClick={()=>{setComparePrint(false);setTactileOpen(false);setNaPdfOpen(true);}}>Download NA College as PDF</button>}{isCuhk&&!planning&&<button className="secondary-button" type="button" onClick={()=>{setComparePrint(false);setTactileOpen(false);setTimetableOpen(false);setIndoorOpen(true);}}><DoorOpen size={15}/>Indoor plan</button>}{isCuhk&&!planning&&<button className="secondary-button timetable-toggle" type="button" aria-expanded={showTimetable} onClick={()=>{setComparePrint(false);setTimetableOpen(!timetableOpen);}}>Course timetable</button>}{!planning&&<button className="secondary-button" type="button" onClick={()=>{setComparePrint(false);setTactileOpen(false);setTimetableOpen(false);setSqlOpen(true);}}><Database size={15}/>SQL portal</button>}</div>}
          {tab==="explore"&&planning&&!showPrint&&<RoutePlanner start={endpointLabel(start)} destination={endpointLabel(destination)} choosing={choosing} onChoose={setChoosing} onClear={clearRoute} estimate={start&&destination?distance(start.point,destination.point):null} route={route} avoidSteps={avoidSteps} onAvoidSteps={setAvoidSteps}/>}
          {showTimetable&&<CourseTimetable selected={selected?.kind==="building"?selected:null} onHighlights={setScheduledBuildings} onSelect={featureId=>{
            const feature=activeCampus.features.find(f=>f.id===featureId);
            if(feature){setComparePrint(false);setLayers(previous=>({...previous,building:true}));}
            select(feature??null);
          }}/>}
          {showTactile&&area&&<TactileHandoff key={formatBounds(area.bbox)} bounds={formatBounds(area.bbox)} command={tactileCommand(area)} onExport={exportTactileArea}/>}
          <div className="map-toolbar">
            <div className="map-breadcrumb"><span className="toolbar-icon"><MapPin size={16}/></span><strong>{modelName??current.short}</strong><ChevronRight size={13}/><span>{modelFiles.length?"Model viewer":printMode?"Print comparison":"Campus overview"}</span></div>
            <div className="view-switch" role="group" aria-label="Map view">
              <button className={!printMode&&view==="perspective"?"selected":""} aria-pressed={!printMode&&view==="perspective"} onClick={()=>{setComparePrint(false);setView("perspective");}}><Box size={14}/>3D</button>
              <button className={!printMode&&view==="top"?"selected":""} aria-pressed={!printMode&&view==="top"} onClick={()=>{setComparePrint(false);setView("top");}}><Map size={14}/>Top</button>
              {tab==="explore"&&printAvailable&&<button className={printMode?"selected":""} aria-pressed={printMode} disabled={!campus||loading} onClick={()=>setComparePrint(true)}>Compare print</button>}
            </div>
            <button ref={directoryToggle} className="icon-button mobile-directory-toggle" aria-label="Open campus directory" aria-controls="campus-directory" aria-expanded={mobileDirectory} onClick={()=>setMobileDirectory(true)}><Layers3 size={18}/></button>
          </div>
          {terrainAvailable&&!printMode&&<div className="terrain-controls">
            <button type="button" className="secondary-button" aria-pressed={terrainEnabled} disabled={!activeCampus||loading} onClick={toggleTerrain}>Terrain elevation</button>
            {terrainEnabled&&!terrain&&<span role="status">Loading terrain…</span>}
            <div className="ground-switch" role="group" aria-label="Map appearance">
              <span>Appearance</span>
              <button type="button" className="secondary-button" aria-pressed={!aerialEnabled} disabled={!activeCampus||loading} onClick={()=>chooseGround(false)}>Flat grey</button>
              <button type="button" className="secondary-button" aria-pressed={aerialEnabled} disabled={!activeCampus||loading} onClick={()=>chooseGround(true)}>Real</button>
            </div>
            {aerialEnabled&&!groundImage&&<span role="status">Loading aerial photo…</span>}
            {pointCloudCampusIds.has(campusId)&&<button type="button" className="secondary-button" aria-pressed={pointCloudEnabled} disabled={!activeCampus||loading} onClick={togglePointCloud}>LiDAR surface points</button>}
            {showPointCloud&&<a href={assetUrl(`/data/${campusId}-point-cloud.laz`)} download>Download point cloud (LAZ)</a>}
            {showPointCloud&&<a href="https://portal.csdi.gov.hk/csdi-webpage/dataset/cedd_rcd_1629267205233_87895" target="_blank" rel="noreferrer">Surface points: CEDD 2020 LiDAR-derived DSM, via CSDI Portal. © HKSAR Government and relevant organisations.</a>}
            {campusId==="cuhk"&&<button type="button" className="secondary-button" aria-pressed={walkScanEnabled} disabled={!activeCampus||loading} onClick={toggleWalkScan}>LingBot walk scan</button>}
            {isCuhk&&walkScanEnabled&&<span>Reconstructed from walk video. Alignment to campus paths is approximate.</span>}
            {groundDataCampusIds.has(campusId)&&<a href={cswBuildingSource} target="_blank" rel="noreferrer">Building footprints and heights: iB1000, Lands Department, via CSDI Portal. © HKSAR Government and relevant organisations.</a>}
            {campusId==="csw"&&<a href={cswBuildingNameSource} target="_blank" rel="noreferrer">Building names: Lands Department Building dataset, via CSDI Portal. © HKSAR Government and relevant organisations.</a>}
            {terrain&&<a href="https://data.gov.hk/en-data/dataset/hk-landsd-openmap-5m-grid-dtm" target="_blank" rel="noreferrer">5 m DTM: Lands Department, HKSAR Government, via DATA.GOV.HK. © HKSAR Government and relevant organisations.</a>}
            {groundImage&&<><a href="https://portal.csdi.gov.hk/geoportal/?datasetId=landsd_rcd_1701762716904_4826" target="_blank" rel="noreferrer">Aerial photo: True Digital Orthophoto 2025, Lands Department, via CSDI Portal. © HKSAR Government and relevant organisations.</a>
              <a href="https://data.gov.hk/en-data/dataset/hk-landsd-openmap-3d-visualisation-map-individualised-models" target="_blank" rel="noreferrer">3D buildings: 3D Visualisation Map, Lands Department, via DATA.GOV.HK. © HKSAR Government and relevant organisations.</a></>}
          </div>}
          {showRegions&&<div className="college-regions" role="group" aria-label="CUHK building regions">
            <strong>Building regions</strong>
            <button type="button" aria-pressed={highlightedRegion===null} onClick={()=>highlightRegion(null)}>All regions</button>
            {regionKeys.map(region=><button type="button" key={region} aria-pressed={highlightedRegion===region} onClick={()=>highlightRegion(region)}>
              <i aria-hidden="true" style={{background:cuhkRegions[region].color}}/>{cuhkRegions[region].name}
            </button>)}
          </div>}
          {showRegions&&accessibilityDevices.length>0&&!planning&&<div className="accessibility-controls" role="group" aria-label="Accessibility devices">
            <strong><Accessibility size={12}/>Accessibility</strong>
            {accessibilityKindKeys.map(kind=><button type="button" key={kind} aria-pressed={deviceKinds.has(kind)} onClick={()=>toggleDeviceKind(kind)}>
              <i aria-hidden="true" style={{background:accessibilityKinds[kind].color}}/>{accessibilityKinds[kind].label} {deviceCounts[kind]?<small>{deviceCounts[kind]}</small>:null}
            </button>)}
          </div>}
          <div className={`viewer ${dragging?"dragging":""} ${planning&&start&&destination&&tab==="explore"?"route-shown":""}`} ref={viewer} onDragOver={e=>{if(!e.dataTransfer.types.includes("Files"))return;e.preventDefault();setDragging(true);}} onDragLeave={e=>{if(!e.currentTarget.contains(e.relatedTarget as Node|null))setDragging(false);}} onDrop={e=>{e.preventDefault();setDragging(false);chooseModels(e.dataTransfer.files);}}>
            {showPrint&&<PrintComparison campus={campus} layers={layers} selected={selected&&!isTransitPlace(selected)?selected:null}/>}
            <div className="campus-map-view" hidden={Boolean(showPrint)}>
              <div className="map-surface" ref={mapSurface}>
                <CampusScene campus={loading?null:activeCampus} terrain={terrain} groundImage={groundImage} showPointCloud={showPointCloud} showWalkScan={isCuhk&&walkScanEnabled&&Boolean(terrain)} layers={sceneLayers} selected={planning?null:selected} scheduledBuildings={showTimetable?scheduledBuildings:undefined} colorRegions={showRegions} highlightedRegion={highlightedRegion} showTransit={showTransit&&tab==="explore"} devices={showRegions&&!planning?visibleDevices:undefined} selectedDevice={selectedDevice} onSelectDevice={selectDevice} onSelect={select} onMapPoint={!showPrint&&planning&&tab==="explore"?onMapPoint:undefined} stops={busStops} selectedStop={selectedStop} onSelectStop={selectStop} food={foodPlaces} selectedFood={selectedFoodPlace} onSelectFood={selectFood} cameras={cameraPlaces} selectedCamera={selectedCamera} onSelectCamera={selectCamera} routeStart={planning&&tab==="explore"?start?.point:undefined} routeDestination={planning&&tab==="explore"?destination?.point:undefined} routePath={planning&&tab==="explore"?route?.points:undefined} pedestrianGraph={showPedestrianGraph&&tab==="explore"?pedestrianGraph:undefined} view={view} action={action} modelFiles={modelFiles} upAxis={upAxis} active={!showPrint} onError={showError} onModelError={clearFailedModel} onReady={ready} onModelInfo={setModelInfo} onHeadingChange={showNorthHeading}
                  buildingDownload={pendingBuildingDownload?{request:pendingBuildingDownload,scenePending:terrainAvailable&&((aerialEnabled&&!groundImage)||(terrainEnabled&&!terrain)),complete:finishBuildingDownload}:undefined}/>
                {(loading||!sceneReady)&&!error&&<div className="loading-overlay" role="status"><LoaderCircle className="spin" size={28}/><strong>{modelFiles.length?"Opening your model":"Bringing campus into focus"}</strong><span>Preparing your 3D view…</span></div>}
                {error&&<div className="error-banner" role="alert"><Info size={17}/><span>{error}</span><button aria-label="Dismiss error" onClick={()=>setError("")}><X size={16}/></button></div>}
                <div className="map-title"><span className="map-kicker">{modelFiles.length?"LOCAL MODEL":"CAMPUS DIGITAL TWIN"}</span><h2 id="map-title">{modelName??current.name}</h2><p className="map-subtitle">{modelFiles.length?"Your geometry. A different perspective.":campus?.subtitle}</p><p className="touch-hint">{view==="top"?"Drag to pan · Pinch to zoom · Double-tap to zoom in":modelFiles.length?"Drag to orbit · Pinch to zoom · Two fingers to pan":"Drag to pan · Pinch to zoom · Two fingers to rotate"}</p></div>
                <div className="compass" role="img" aria-label="North indicator" style={modelFiles.length?{visibility:"hidden"}:undefined}><span>N</span><svg width="34" height="34" viewBox="0 0 34 34" aria-hidden="true"><circle cx="17" cy="17" r="15" fill="none" stroke="currentColor" strokeWidth="1.5"/><path ref={northNeedle} d="M17 6L22 25L17 21L12 25Z" fill="currentColor"/></svg></div>
                <div className="map-controls"><button title="Zoom in" aria-label="Zoom in" onClick={()=>command("zoomIn")}><Plus size={19}/></button><button title="Zoom out" aria-label="Zoom out" onClick={()=>command("zoomOut")}><Minus size={19}/></button><span/><button title="Reset view" aria-label="Reset view" onClick={()=>{setView("perspective");command("reset");}}><RotateCcw size={17}/></button><button title="Fullscreen" aria-label="Toggle fullscreen" onClick={()=>{if(document.fullscreenElement)void document.exitFullscreen();else void viewer.current?.requestFullscreen().catch(()=>setError("Fullscreen is unavailable in this browser."));}}><Expand size={17}/></button></div>
                <p className="scene-keyboard-help" id="scene-keyboard-help">Arrow keys pan. {view==="perspective"&&"Shift + arrow keys orbit. "}Tab to the zoom and reset controls.</p>
                <div className="map-bottom">{modelFiles.length?(modelFiles.length>1?<div className="map-legend">{modelFiles.map((file,index)=><span key={file.name+file.lastModified}><i style={{background:partColors[index%partColors.length]}}/>{file.name}</span>)}</div>:<span/>):<div className="map-legend">{!showRegions&&<span><i style={{background:"#b7c7cd"}}/>Built environment</span>}<span><i style={{background:"#92b79d"}}/>Landscape</span><span><i style={{background:"#8abcc6"}}/>Water</span></div>}<div className="interaction-hint"><MousePointer2 size={13}/>Drag to {modelFiles.length&&view!=="top"?"orbit":"pan"}{!modelFiles.length&&view!=="top"&&<><span>·</span>Right-drag to rotate</>}<span>·</span>Scroll to zoom{!modelFiles.length&&<><span>·</span>Click to inspect</>}</div></div>
                <a className="attribution" href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap contributors</a>
              </div>
              {selected&&!planning&&!modelFiles.length&&<article className={isTransitPlace(selected)?"feature-card transit-card":"feature-card"}>
              <div className="feature-card-top"><span>{isTransitPlace(selected)?<><TrainFront size={15}/>MTR · {((selectedStation&&selectedStation.kind==="station"?selectedStation.line:null)??"East Rail line").toUpperCase()}</>:<><Building2 size={15}/>BUILDING DETAILS</>}</span><button className="icon-button" aria-label={isTransitPlace(selected)?"Close place details":"Close building details"} onClick={closeDetails}><X size={16}/></button></div>
              <h3 ref={detailsHeading} tabIndex={-1}>{featureLabel(selected)}</h3>
              {selected.localName&&selected.localName!==selected.name&&<p className="local-name">{selected.localName}</p>}
              {selected.kind==="building"&&<div className="building-model-download">
                <button className="secondary-button" type="button" disabled={!sceneReady||Boolean(pendingBuildingDownload)||comparePrint} onClick={()=>requestBuildingDownload(selected,"glb")}><ArrowDownToLine size={13}/>Download GLB</button>
                <button className="secondary-button" type="button" disabled={!sceneReady||Boolean(pendingBuildingDownload)||comparePrint} onClick={()=>requestBuildingDownload(selected,"stl")}><ArrowDownToLine size={13}/>Download STL</button>
                {pendingBuildingDownload&&<p className="height-note" role="status">Preparing {pendingBuildingDownload.format.toUpperCase()}…</p>}
                <p className="height-note">GLB preserves available textures. STL is geometry only (1:1,000 when read as mm); check it in your slicer. © <a href="https://data.gov.hk/en-data/dataset/hk-landsd-openmap-3d-visualisation-map-individualised-models">Lands Department</a> and <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>.</p>
              </div>}
              {isTransitPlace(selected)?<>
                {selectedStationExits.length>0&&<div className="station-exits" aria-label="Station exits">
                  {selectedStationExits.map(exit=><button key={exit.id} className="secondary-button" aria-pressed={exit.id===selected.id} onClick={()=>setSelectedId(exit.id)}>Exit {exit.exit}</button>)}
                </div>}
                <button className="primary-button" onClick={()=>command("focus")}><Crosshair size={15}/>Focus {selected.kind}</button>
                {selectedStationMap&&<a className="osm-link" href={selectedStationMap} target="_blank" rel="noreferrer">MTR station map<ArrowUpRight size={12}/></a>}
                {selected.kind==="exit"&&<a className="osm-link" href={railwayEntranceSource} target="_blank" rel="noreferrer">Exit data: Lands Department via CSDI<ArrowUpRight size={12}/></a>}
              </>:<>
                {showRegions&&selected.kind==="building"&&<p className="building-region-label">{cuhkRegions[cuhkBuildingRegion(selected)].name}</p>}
                {selected.kind==="building"&&buildingWheelchair(accessibility?.buildings,selected.id)&&<p className="height-note">{wheelchairLabels[buildingWheelchair(accessibility?.buildings,selected.id) as keyof typeof wheelchairLabels]??`Wheelchair: ${buildingWheelchair(accessibility?.buildings,selected.id)}`}</p>}
                <div className="feature-facts"><div><span>Height {gateHeight!==undefined?"(rendered)":selected.heightEstimated?"(estimated)":"(mapped)"}</span><strong>{(gateHeight??selected.height).toFixed(1)}<small> m</small></strong></div><div><span>Footprint</span><strong>{selected.area?.toLocaleString()}<small> m²</small></strong></div></div>
                <p className="height-note">{gateHeight!==undefined?"Height of the model at its mapped footprint. Not a surveyed height.":selected.heightSource==="landsd"?"Height from the Lands Department iB1000 building map.":selected.heightSource==="dsm"?"Height estimated from the LiDAR surface and terrain. Not survey-grade.":selected.heightSource==="default"?"Approximate height; no source height was available.":selected.category==="water_tower"?"Height estimated from the Lands Department 3D mesh. Not survey-grade.":selected.category==="plaza"?"Platform height is for visualization only.":selected.category==="artwork"?"Approximate height. Not survey-grade.":selected.heightEstimated?"Height inferred from levels, or a 14 m default. Not survey-grade.":"Height supplied by OpenStreetMap contributors."}</p>
                <button className="primary-button" onClick={()=>command("focus")}><Crosshair size={15}/>Focus building</button>
                {isCuhk&&!showTimetable&&<button className="osm-link" type="button" onClick={()=>{setTimetableOpen(true);requestAnimationFrame(()=>document.querySelector<HTMLInputElement>("#cuhk-timetable input")?.focus());}}>View building courses<ChevronRight size={12}/></button>}
                {selected.locationNote&&<p className="height-note">{selected.locationNote}</p>}
                {selected.id==="landmark/charles-kao-statue"?<a className="osm-link" href={charlesKaoStatueSource} target="_blank" rel="noreferrer">About the statue (CUHK)<ArrowUpRight size={12}/></a>:<a className="osm-link" href={selected.id.startsWith("landsd/")?cswBuildingSource:`https://www.openstreetmap.org/${selected.id.split("/").slice(0,2).join("/")}`} target="_blank" rel="noreferrer">View source feature<ArrowUpRight size={12}/></a>}
              </>}
            </article>}
            {selectedDevice&&selectedDeviceAttribution&&showRegions&&!planning&&<article className="feature-card accessibility-card">
              <div className="feature-card-top"><span><Accessibility size={15}/>ACCESSIBILITY · {accessibilityKinds[selectedDevice.kind].label.toUpperCase()}</span><button className="icon-button" aria-label="Close accessibility details" onClick={()=>setDeviceId(null)}><X size={16}/></button></div>
              <h3>{deviceLabel(selectedDevice)}</h3>
              {selectedDevice.localName&&selectedDevice.localName!==selectedDevice.name&&<p className="local-name">{selectedDevice.localName}</p>}
              {selectedDeviceBuilding&&<p className="building-region-label">In {selectedDeviceBuilding.name||"Mapped building"}</p>}
              {deviceFacts(selectedDevice).length>0&&<div className="feature-facts">{deviceFacts(selectedDevice).map(([label,value])=><div key={label}><span>{label}</span><strong>{value}</strong></div>)}</div>}
              <p className="height-note">{selectedDeviceAttribution.note}</p>
              <a className="osm-link" href={selectedDeviceAttribution.href} target="_blank" rel="noreferrer">{selectedDeviceAttribution.linkLabel}<ArrowUpRight size={12}/></a>
            </article>}
            {selectedStop&&busStops&&<article className="feature-card bus-card">
              <div className="feature-card-top"><span><BusFront size={15}/>BUS · {selectedStop.kind==="station"?"INTERCHANGE":"STOP"}</span><button className="icon-button" aria-label="Close bus stop details" onClick={()=>selectStop(null)}><X size={16}/></button></div>
              <h3>{stopLabel(selectedStop)}</h3>
              {selectedStop.localName&&selectedStop.localName!==selectedStop.name&&<p className="local-name">{selectedStop.localName}</p>}
              {stopFacts(selectedStop).length>0&&<div className="feature-facts">{stopFacts(selectedStop).map(([term,definition])=><div key={term}><span>{term}</span><strong>{definition}</strong></div>)}</div>}
              <button className="primary-button" onClick={()=>command("focus")}><Crosshair size={15}/>Focus stop</button>
              {/^(node|way|relation)\//.test(selectedStop.id)&&<a className="osm-link" href={`https://www.openstreetmap.org/${selectedStop.id}`} target="_blank" rel="noreferrer">View source feature<ArrowUpRight size={12}/></a>}
            </article>}
            {selectedFoodPlace&&foodPlaces&&<article className="feature-card food-card">
              <div className="feature-card-top"><span><UtensilsCrossed size={15}/>FOOD · {foodKind(selectedFoodPlace.kind).label.toUpperCase()}</span><button className="icon-button" aria-label="Close food place details" onClick={()=>selectFood(null)}><X size={16}/></button></div>
              <h3>{foodLabel(selectedFoodPlace)}</h3>
              {selectedFoodPlace.localName&&selectedFoodPlace.localName!==selectedFoodPlace.name&&<p className="local-name">{selectedFoodPlace.localName}</p>}
              {selectedFoodBuilding&&<p className="building-region-label">In {selectedFoodBuilding.name||"Mapped building"}</p>}
              {foodFacts(selectedFoodPlace).length>0&&<div className="feature-facts">{foodFacts(selectedFoodPlace).map(([label,value])=><div key={label}><span>{label}</span><strong>{value}</strong></div>)}</div>}
              <p className="height-note">Mapped by OpenStreetMap contributors; opening hours may change — check with the canteen.</p>
              <button className="primary-button" onClick={()=>command("focus")}><Crosshair size={15}/>Focus place</button>
              <a className="osm-link" href={`https://www.openstreetmap.org/${selectedFoodPlace.id}`} target="_blank" rel="noreferrer">View source feature<ArrowUpRight size={12}/></a>
            </article>}
            {selectedCamera&&cameraPlaces&&<TrafficCameraCard key={selectedCamera.id} camera={selectedCamera} onClose={()=>selectCamera(null)} onFocus={()=>command("focus")}/>}
            </div>
          </div>
          <div className="stats-strip">{modelFiles.length?(modelInfo?<><div className="stat"><span className="stat-icon"><Box size={20}/></span><div><span>Model parts</span><strong>{modelInfo.parts}<small>{modelInfo.parts===1?"single mesh":"shared origin"}</small></strong></div></div><div className="stat"><span className="stat-icon green"><Layers3 size={20}/></span><div><span>Triangles</span><strong>{modelInfo.triangles.toLocaleString("en-GB")}<small>surface faces</small></strong></div></div><div className="stat"><span className="stat-icon blue"><Move3D size={20}/></span><div><span>Size · width × depth × height</span><strong className="text-stat">{modelInfo.size.map(formatSize).join(" × ")}<small>{/\.stl$/i.test(modelFiles[0].name)?"File units · usually mm":"File units · metres in glTF"}</small></strong></div></div><div className="stat snapshot-stat"><span className="stat-icon"><FileBox size={20}/></span><div><span>Up axis</span><strong className="text-stat">{upAxis.toUpperCase()} up<small>{upAxis==="z"?"Print-bed convention":"glTF convention"}</small></strong></div></div></>:<div className="stat"><div><span>Model</span><strong className="text-stat">Measuring…</strong></div></div>):<><div className="stat"><span className="stat-icon"><Building2 size={20}/></span><div><span>Mapped buildings</span><strong>{loading?"—":buildings.length}<small>across this area</small></strong></div></div><div className="stat"><span className="stat-icon green"><Leaf size={20}/></span><div><span>Landscape features</span><strong>{loading?"—":campus?.features.filter(f=>f.kind==="park").length}<small>green spaces</small></strong></div></div><div className="stat"><span className="stat-icon blue"><Move3D size={20}/></span><div><span>Spatial reference</span><strong className="text-stat">WGS 84<small>Real-world coordinates</small></strong></div></div><div className="stat snapshot-stat"><span className="stat-icon"><Layers3 size={20}/></span><div><span>Data snapshot</span><strong className="text-stat">{campus?new Date(campus.fetchedAt).toLocaleDateString("en-GB",{day:"2-digit",month:"short",year:"numeric"}):"—"}<small>Not live sensor data</small></strong></div></div></>}</div>
        </section>
      </div>
      </main>
      <footer className="page-footer"><span>Connected places. New possibilities.</span><span>Next.js <i/> Three.js <button onClick={showInfo}>About the data<ArrowUpRight size={12}/></button></span></footer>
    </div>
    {naPdfOpen&&isCuhk&&<NaCollegePrint campus={activeCampus} onClose={closeNaPdf}/>}
    {sqlOpen&&activeCampus&&<SqlPortal campus={activeCampus} food={food} stops={bus} devices={accessibilityDevices} pedestrianGraph={pedestrianGraph} pedestrianLoading={pedestrianAvailable&&!pedestrianGraph&&!pedestrianLoadFailed} pedestrianLoadFailed={pedestrianLoadFailed} onClose={()=>setSqlOpen(false)}/>}
    {indoorOpen&&isCuhk&&<IndoorPlan onClose={()=>setIndoorOpen(false)}/>}
    <input ref={upload} className="hidden-input" type="file" accept=".stl,.glb" multiple aria-label="Upload 3D model" onChange={e=>{chooseModels(e.target.files);e.target.value="";}}/>
    <dialog ref={aboutDialog} className="modal-backdrop" aria-labelledby="about-title" onClick={e=>{if(e.target===e.currentTarget)closeInfo();}}><section className="info-modal"><div className="modal-heading"><Layers3 size={23}/><button className="icon-button" aria-label="Close about dialog" onClick={closeInfo}><X size={20}/></button></div><div className="eyebrow">A SHARED VIEW OF PLACE</div><h2 id="about-title">Welcome to Campus Atlas.</h2><p>A geographic digital twin of Hong Kong Science Park and the CUHK campus, built with Next.js and Three.js.</p><h3>Real geography. Honest detail.</h3><p>Buildings, roads, green spaces and water are snapshots from <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap contributors</a>, licensed under ODbL. Heights use mapped values where available, otherwise building levels × 3.5 m or a 14 m default. The snapshot does not model complex multipolygon holes or unclosed rings. Optional terrain and aerial ground use the Lands Department 5 m DTM and True Digital Orthophoto.</p><h3>Your own models</h3><p>Open local STL or self-contained GLB files from My models. Files are processed on your device, never uploaded. There is no live telemetry, scan backend or print dispatch connected.</p><div className="modal-links"><a href="https://github.com/1155194577/py-touch-mapper-hk" target="_blank" rel="noreferrer">Map project<ArrowUpRight size={14}/></a><a href="https://github.com/1155194577/3d-print" target="_blank" rel="noreferrer">3D print project<ArrowUpRight size={14}/></a></div><button className="primary-button" onClick={closeInfo}>Explore the campus<ChevronRight size={15}/></button></section></dialog>
  </div>;
}
