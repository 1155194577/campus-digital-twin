import { simulateSavonius, type FlowField, type PowerCurvePoint, type SavoniusParams, type TurbineSimulation } from "@/lib/wind-turbine";

export type TurbineRequest =
  | { type: "field"; params: SavoniusParams }
  | { type: "curve"; params: SavoniusParams; ratios: number[] };

export type TurbineResponse =
  | { type: "frame"; field: FlowField }
  | { type: "field"; simulation: TurbineSimulation }
  | { type: "point"; point: PowerCurvePoint };

self.onmessage = ({ data }: MessageEvent<TurbineRequest>) => {
  const send = (response: TurbineResponse) => self.postMessage(response);
  if (data.type === "field") {
    const simulation = simulateSavonius(data.params, {
      withField: true,
      onFrame: field => send({ type: "frame", field }),
    });
    send({ type: "field", simulation });
  } else {
    for (const tipSpeedRatio of data.ratios) {
      const { powerCoefficient, power, torquePerMeter } = simulateSavonius({ ...data.params, tipSpeedRatio });
      send({ type: "point", point: { tipSpeedRatio, powerCoefficient, power, torquePerMeter } });
    }
  }
};
