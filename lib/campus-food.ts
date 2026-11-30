export type FoodKind = "restaurant" | "fast_food" | "cafe" | "food_court" | "bar" | "pub" | "ice_cream";

export type FoodPlace = {
  id: string;
  kind: FoodKind;
  name: string;
  localName?: string;
  lat: number;
  lon: number;
  tags: Record<string, string>;
};

export type FoodSnapshot = {
  id: string;
  campusId: string;
  fetchedAt: string;
  source: string;
  bbox: [number, number, number, number];
  attribution: string;
  places: FoodPlace[];
};

export const foodKinds: Record<FoodKind, { label: string; local: string; color: string }> = {
  restaurant: { label: "Restaurant", local: "餐廳", color: "#c2410c" },
  fast_food: { label: "Fast food", local: "快餐", color: "#d97706" },
  cafe: { label: "Café", local: "咖啡店", color: "#92400e" },
  food_court: { label: "Food court", local: "美食廣場", color: "#b45309" },
  bar: { label: "Bar", local: "酒吧", color: "#86198f" },
  pub: { label: "Pub", local: "酒館", color: "#7e22ce" },
  ice_cream: { label: "Ice cream", local: "雪糕店", color: "#be185d" },
};

export function foodKind(kind: string): { label: string; local: string; color: string } {
  return foodKinds[kind as FoodKind] ?? { label: "Food place", local: "食肆", color: "#b45309" };
}

export async function loadFood(campusId: string, signal: AbortSignal): Promise<FoodSnapshot | null> {
  try {
    const response = await fetch(`/data/${campusId}-food.json`, { signal });
    if (!response.ok) return null;
    return await response.json();
  } catch (error) {
    if ((error as Error).name === "AbortError") throw error;
    return null;
  }
}

export function foodLabel(place: Pick<FoodPlace, "kind" | "name">) {
  if (place.name) return place.name;
  return foodKind(place.kind).label;
}

export function foodFacts(place: FoodPlace) {
  const facts: [string, string][] = [];
  if (place.tags.cuisine) facts.push(["Cuisine", place.tags.cuisine.split(";").map(c => c.trim().replace(/_/g, " ")).join(", ")]);
  if (place.tags.opening_hours) facts.push(["Hours", place.tags.opening_hours]);
  if (place.tags.takeaway === "yes") facts.push(["Takeaway", "Yes"]);
  else if (place.tags.takeaway === "no") facts.push(["Takeaway", "No"]);
  if (place.tags.outdoor_seating === "yes") facts.push(["Outdoor seating", "Yes"]);
  if (place.tags.operator) facts.push(["Operator", place.tags.operator]);
  if (place.tags.brand) facts.push(["Brand", place.tags.brand]);
  if (place.tags.wheelchair) facts.push(["Wheelchair", place.tags.wheelchair]);
  if (place.tags.level) facts.push(["Level", place.tags.level]);
  if (place.tags.indoor) facts.push(["Indoor", place.tags.indoor]);
  return facts;
}

export function projectFood(place: Pick<FoodPlace, "lat" | "lon">, [lat, lon]: [number, number]): [number, number] {
  return [(place.lon - lon) * 111320 * Math.cos(lat * Math.PI / 180), (lat - place.lat) * 111320];
}
