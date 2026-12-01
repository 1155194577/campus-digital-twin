import { designBarrier, simulateMetasurface, type MetasurfaceParams, type MetasurfaceSimulation } from "@/lib/acoustic-metasurface";

export type SolverRequest = { kind: "wave" | "design"; params: MetasurfaceParams };
export type SolverResponse = { result: MetasurfaceSimulation; startingLoss?: number };

self.addEventListener("message", ({ data }: MessageEvent<SolverRequest>) => {
  const { kind, params } = data;
  const design = kind === "design" ? designBarrier(params) : undefined;
  const result = design ?? simulateMetasurface(params);
  const startingLoss = design?.startingLoss;
  self.postMessage({ result, startingLoss } satisfies SolverResponse, {
    transfer: [result.field.pressure.buffer, result.field.solid.buffer],
  });
});
