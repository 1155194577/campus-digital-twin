import { designBarrier, simulateMetasurface, type MetasurfaceParams, type MetasurfaceSimulation } from "@/lib/acoustic-metasurface";
import { solveAcousticVolume, type AcousticVolume } from "@/lib/acoustic-volume";

export type SolverRequest = { kind: "wave" | "design"; params: MetasurfaceParams };
export type SolverResponse = { result: MetasurfaceSimulation; volume: AcousticVolume; startingLoss?: number };

self.addEventListener("message", ({ data }: MessageEvent<SolverRequest>) => {
  const { kind, params } = data;
  const design = kind === "design" ? designBarrier(params) : undefined;
  const result = design ?? simulateMetasurface(params);
  const startingLoss = design?.startingLoss;
  const volume = solveAcousticVolume(result.params);
  self.postMessage({ result, volume, startingLoss } satisfies SolverResponse, {
    transfer: [result.field.pressure.buffer, result.field.solid.buffer, volume.pressure.buffer],
  });
});
