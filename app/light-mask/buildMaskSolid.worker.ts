import {
  buildMaskSolid,
  buildMoireShadeSolid,
  buildWaveShadeSolid,
  type MaskSolid,
  type MoireShadeParams,
  type WaveShadeParams,
} from "@/lib/light-mask";

export type MaskSolidRequest =
  | { kind: "mask"; params: Parameters<typeof buildMaskSolid>[0] }
  | { kind: "wave"; params: WaveShadeParams }
  | { kind: "moire"; params: MoireShadeParams };

export type MaskSolidResponse = MaskSolid | null;

self.onmessage = async ({ data }: MessageEvent<MaskSolidRequest>) => {
  try {
    const solid = data.kind === "wave"
      ? await buildWaveShadeSolid(data.params)
      : data.kind === "moire"
        ? await buildMoireShadeSolid(data.params)
        : await buildMaskSolid(data.params);
    self.postMessage(solid satisfies MaskSolidResponse, { transfer: [solid.positions.buffer, solid.indices.buffer] });
  } catch {
    self.postMessage(null satisfies MaskSolidResponse);
  }
};
