import type { Campus, Feature } from "./types";

export const cswBuildingSource = "https://portal.csdi.gov.hk/geoportal/?datasetId=landsd_rcd_1637223748322_25497";

type Height = Pick<Feature, "height" | "heightEstimated" | "heightSource" | "roofElevation">;
export type CswBuildingSupplement = { heights: Record<string, Height>; buildings: Feature[] };

export function enrichCswBuildings(campus: Campus, supplement: CswBuildingSupplement): Campus {
  if (campus.id !== "csw") return campus;
  const features = campus.features.map(feature => {
    const height = supplement.heights[feature.id];
    return height ? { ...feature, ...height } : feature;
  });
  return { ...campus, features: [...features, ...supplement.buildings] };
}
