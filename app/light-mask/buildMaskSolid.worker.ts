import {
  buildMaskSolid,
  buildMaskSTL,
  buildMoireShadeSolid,
  buildMoireShadeSTL,
  buildWaveShadeSolid,
  buildWaveShadeSTL,
  type MaskPrintStats,
  type MaskSolid,
  type MoireShadeParams,
  type WaveShadeParams,
} from "@/lib/light-mask";

export type MaskSolidRequest =
  | { kind: "mask"; params: Parameters<typeof buildMaskSolid>[0] }
  | { kind: "wave"; params: WaveShadeParams }
  | { kind: "moire"; params: MoireShadeParams };

export type MaskSolidResponse = MaskSolid | null;
export type MaskExportRequest = { kind: "export"; shape: MaskSolidRequest };
export type MaskExportResponse = { data: Uint8Array; stats: MaskPrintStats } | null;

self.onmessage = async ({ data }: MessageEvent<MaskSolidRequest | MaskExportRequest>) => {
  try {
    if (data.kind === "export") {
      const { shape } = data;
      const file = shape.kind === "moire"
        ? await buildMoireShadeSTL(shape.params)
        : shape.kind === "wave"
          ? await buildWaveShadeSTL(shape.params)
          : await buildMaskSTL(shape.params);
      self.postMessage(file satisfies MaskExportResponse, { transfer: [file.data.buffer] });
      return;
    }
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
