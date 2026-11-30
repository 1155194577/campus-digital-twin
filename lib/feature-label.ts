const fallbackByCategory: Record<string, string> = {
  house: "Village house",
  residential: "Residential building",
  shelter: "Shelter",
  grandstand: "Grandstand",
  warehouse: "Warehouse",
  booth: "Kiosk",
  commercial: "Commercial building",
  university: "University building",
  roof: "Covered structure",
};

type LabelledFeature = { name?: string; localName?: string; kind?: string; category?: string };

export function featureLabel(feature: LabelledFeature | null | undefined): string {
  const name = (feature?.name || "").trim() || (feature?.localName || "").trim();
  if (name) return name;
  if (feature?.kind === "building") return fallbackByCategory[feature.category || ""] ?? "Mapped building";
  return "Map point";
}
