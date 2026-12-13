import type { FlowField } from "@/lib/wind-turbine";
import type { TurbineRequest } from "./simulateSavonius.worker";

export type AirflowFrame = {
  request: TurbineRequest;
  attempt: number;
  field: FlowField;
};

export function selectAirflowFrame(
  settled: FlowField | undefined,
  frame: AirflowFrame | null,
  pendingRequest: TurbineRequest | null,
  attempt: number,
) {
  return frame && frame.request === pendingRequest && frame.attempt === attempt ? frame.field : settled;
}
