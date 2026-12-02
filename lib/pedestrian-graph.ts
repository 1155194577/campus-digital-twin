import type { Point } from "./types";

export type PedestrianGraphSnapshot = {
  campusId: string;
  fetchedAt: string;
  center: Point;
  nodes: Record<string, {
    point: Point;
    groundElevationM: number | null;
    component: number;
    crossing?: boolean;
    tactilePaving?: string;
    lift?: boolean;
  }>;
  edges: {
    fromNode: string;
    toNode: string;
    sourceWay: string;
    highway: string;
    lengthM: number;
    groundGradePct: number | null;
    crossing?: boolean;
    tactilePaving?: string;
    escalator?: boolean;
  }[];
  componentSizes: number[];
};

export const pedestrianCampusIds = new Set(["cuhk", "hkstp"]);
export const pedestrianPathColor = "#225dc0";
export const pedestrianStairColor = "#a13b07";
