import { simulateSavonius, type FlowField, type PowerCurvePoint, type SavoniusParams, type TurbineSimulation } from "@/lib/wind-turbine";

export type CurveParams = Omit<SavoniusParams, "tipSpeedRatio">;

export type TurbineRequest =
  | { type: "field"; params: SavoniusParams }
  | { type: "curve"; params: CurveParams; ratios: number[] };

export type TurbineResponse =
  | { type: "frame"; field: FlowField }
  | { type: "field"; simulation: TurbineSimulation }
  | { type: "curveProgress"; count: number }
  | { type: "curve"; points: PowerCurvePoint[] };

self.onmessage = ({ data }: MessageEvent<TurbineRequest>) => {
  const send = (response: TurbineResponse) => self.postMessage(response);
  if (data.type === "field") {
    const simulation = simulateSavonius(data.params, {
      withField: true,
      onFrame: field => send({ type: "frame", field }),
    });
    send({ type: "field", simulation });
  } else {
    const points: PowerCurvePoint[] = [];
    for (const tipSpeedRatio of data.ratios) {
      const { powerCoefficient, power, torquePerMeter } = simulateSavonius({ ...data.params, tipSpeedRatio });
      points.push({ tipSpeedRatio, powerCoefficient, power, torquePerMeter });
      send({ type: "curveProgress", count: points.length });
    }
    send({ type: "curve", points });
  }
};
