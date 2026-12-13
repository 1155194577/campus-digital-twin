import type { Campus, Feature } from "./types";

export const cswBuildingSource = "https://portal.csdi.gov.hk/geoportal/?datasetId=landsd_rcd_1637223748322_25497";
export const cswBuildingNameSource = "https://portal.csdi.gov.hk/geoportal/?datasetId=landsd_rcd_1637211194312_35158";
export const buildingSupplementCampusIds = new Set(["hkstp", "cuhk", "csw", "combined"]);

type Height = Pick<Feature, "height" | "heightEstimated" | "heightSource" | "roofElevation">;
type Name = Pick<Feature, "name" | "localName" | "nameSource" | "nameAliases">;
export type CswBuildingSupplement = { heights: Record<string, Height>; buildings: Feature[]; names?: Record<string, Name> };

// Same provenance ranking as combined-campus.ts: a surveyed Lands Department
// height beats an OSM-tagged height, which beats a DSM sample, which beats the
// fallback storey-count guess. A weaker source must never replace a stronger one.
export function heightProvenanceRank(feature: Pick<Feature, "heightEstimated" | "heightSource">): number {
  return feature.heightSource === "landsd" ? 3 : !feature.heightEstimated ? 2 : feature.heightSource === "dsm" ? 1 : 0;
}

export function mergeSupplementHeight(base: Feature, height: Height | undefined): Feature {
  if (!height) return base;
  const baseRank = heightProvenanceRank(base), supplementRank = heightProvenanceRank(height);
  const levels = Number(base.levels);
  const mappedLevels = base.heightSource === undefined && Number.isFinite(levels) && levels > 0;
  if (supplementRank < baseRank || (supplementRank < 2 && mappedLevels)) return base;

  const merged = { ...base, ...height };
  if (height.heightSource === undefined) delete merged.heightSource;
  if (height.roofElevation === undefined) delete merged.roofElevation;
  return merged;
}

export function enrichCampusBuildings(campus: Campus, supplement: CswBuildingSupplement): Campus {
  if (!buildingSupplementCampusIds.has(campus.id)) return campus;
  const features = [...campus.features, ...supplement.buildings].map(feature => {
    const height = supplement.heights[feature.id];
    // CUHK's official hostel listing identifies this separately surveyed block.
    const towerBlock = feature.id === "landsd/1810073539/0/0" && (campus.id === "cuhk" || campus.id === "combined") &&
      !feature.name && !feature.localName ? { name: "Tower Block", localName: "晨興書院高座" } : undefined;
    const name: Name | undefined = supplement.names?.[feature.id] ?? towerBlock;
    const merged = mergeSupplementHeight(feature, height);
    return name ? { ...merged, ...name, nameSource: name.nameSource } : merged;
  });
  return { ...campus, features };
}

export function enrichCswBuildings(campus: Campus, supplement: CswBuildingSupplement): Campus {
  return campus.id === "csw" ? enrichCampusBuildings(campus, supplement) : campus;
}
