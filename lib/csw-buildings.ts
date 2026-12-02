import type { Campus, Feature } from "./types";

export const cswBuildingSource = "https://portal.csdi.gov.hk/geoportal/?datasetId=landsd_rcd_1637223748322_25497";
export const cswBuildingNameSource = "https://portal.csdi.gov.hk/geoportal/?datasetId=landsd_rcd_1637211194312_35158";

type Height = Pick<Feature, "height" | "heightEstimated" | "heightSource" | "roofElevation">;
type Name = Pick<Feature, "name" | "localName" | "nameSource" | "nameAliases">;
export type CswBuildingSupplement = { heights: Record<string, Height>; buildings: Feature[]; names?: Record<string, Name> };

export function enrichCswBuildings(campus: Campus, supplement: CswBuildingSupplement): Campus {
  if (campus.id !== "csw") return campus;
  const features = [...campus.features, ...supplement.buildings].map(feature => {
    const height = supplement.heights[feature.id];
    const name = supplement.names?.[feature.id];
    return height || name ? { ...feature, ...height, ...name, nameSource: name ? name.nameSource : feature.nameSource } : feature;
  });
  return { ...campus, features };
}
