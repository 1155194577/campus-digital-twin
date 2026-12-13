import {
  designMask,
  simulateIlluminance,
  simulateMoireProjection,
  simulateWaveProjection,
  type IlluminationMap,
  type MaskParams,
  type MoireShadeParams,
  type MoireProjectionOptions,
  type WaveShadeParams,
} from "@/lib/light-mask";

export type WallProjectionRequest =
  | { kind: "mask"; params: MaskParams }
  | { kind: "wave"; params: WaveShadeParams; options: MoireProjectionOptions }
  | { kind: "moire"; params: MoireShadeParams; options: MoireProjectionOptions };

export type WallWorkerRequest = WallProjectionRequest | { kind: "suggest"; params: MaskParams };
export type WallWorkerResponse = { map: IlluminationMap } | { suggestion: MaskParams } | null;

self.onmessage = ({ data }: MessageEvent<WallWorkerRequest>) => {
  try {
    if (data.kind === "suggest") {
      const { params } = designMask(data.params, { rays: 65536, resolution: 64, preview: {} });
      self.postMessage({ suggestion: params } satisfies WallWorkerResponse);
      return;
    }
    const map = data.kind === "moire"
      ? simulateMoireProjection(data.params, data.options)
      : data.kind === "wave"
        ? simulateWaveProjection(data.params, data.options)
        : simulateIlluminance(data.params);
    self.postMessage({ map } satisfies WallWorkerResponse, { transfer: [map.energy.buffer] });
  } catch {
    self.postMessage(null satisfies WallWorkerResponse);
  }
};
