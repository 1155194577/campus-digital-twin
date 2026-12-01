import { designBarrier, simulateMetasurface, type MetasurfaceParams, type MetasurfaceSimulation } from "@/lib/acoustic-metasurface";

export type SolverRequest = { kind: "wave" | "design"; params: MetasurfaceParams };
export type SolverResponse = { result: MetasurfaceSimulation; startingLoss?: number };

self.addEventListener("message", ({ data }: MessageEvent<SolverRequest>) => {
  const { kind, params } = data;
  const result = kind === "design" ? designBarrier(params) : simulateMetasurface(params);
  const startingLoss = kind === "design"
    ? simulateMetasurface(params, { withField: false, comparison: false }).bandAverageTransmissionLoss
    : undefined;
  self.postMessage({ result, startingLoss } satisfies SolverResponse, {
    transfer: [result.field.pressure.buffer, result.field.solid.buffer],
  });
});
