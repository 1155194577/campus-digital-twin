"use client";

import { useState } from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { ArrowLeft, Boxes } from "lucide-react";
import type { PointTilesStatus } from "@/components/point-tiles-scene";

const PointTilesScene = dynamic(() => import("@/components/point-tiles-scene"), { ssr: false });

export default function PointTilesPage() {
  const [status, setStatus] = useState<PointTilesStatus>({
    state: "loading",
    message: "Fetching the tileset.",
  });

  return (
    <div className="pa-page sim-page">
      <header className="pa-header">
        <Link className="pa-home" href="/"><ArrowLeft size={14} aria-hidden="true" /> meshPotato</Link>
        <div className="pa-title">
          <h1><Boxes size={18} aria-hidden="true" /> Campus point cloud tiles</h1>
          <p>The CUHK LiDAR snapshot streamed as OGC 3D Tiles 1.1 &mdash; only the tiles in view load, at the detail the camera needs.</p>
        </div>
      </header>
      <div className="pa-panel sim-panel">
        <PointTilesScene onStatus={setStatus} />
        <p className="pa-note" role="status">
          {status.state === "error" ? "⚠ " : ""}
          {status.message}
          {status.visible !== undefined && status.state !== "error" && (
            <> {status.visible} tiles visible · {status.loaded} loaded.</>
          )}
        </p>
        <p className="pa-note">
          The source is the Lands Department LiDAR snapshot behind the campus explorer
          (3.45 million points, decimated to 1.73 million for the tileset), converted with
          pointcloud2Tiles + entwine2tiles (Apache-2.0) and rendered with 3d-tiles-renderer
          (Apache-2.0). The tileset keeps its real WGS84 geolocation; the viewer re-centres it
          for orbiting. Drag to orbit, scroll to zoom, right-drag to pan.
        </p>
      </div>
    </div>
  );
}
