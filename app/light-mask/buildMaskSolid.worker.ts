import { buildMaskSolid, type MaskSolid } from "@/lib/light-mask";

export type MaskSolidRequest = Parameters<typeof buildMaskSolid>[0];
export type MaskSolidResponse = MaskSolid | null;

self.onmessage = async ({ data }: MessageEvent<MaskSolidRequest>) => {
  try {
    const solid = await buildMaskSolid(data);
    self.postMessage(solid satisfies MaskSolidResponse, { transfer: [solid.positions.buffer, solid.indices.buffer] });
  } catch {
    self.postMessage(null satisfies MaskSolidResponse);
  }
};
