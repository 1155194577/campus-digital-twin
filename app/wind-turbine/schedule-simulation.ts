import type { TurbineRequest, TurbineResponse } from "./simulateSavonius.worker";

export function scheduleSimulation(
  request: TurbineRequest,
  receive: (response: TurbineResponse) => void,
  fail: () => void,
  createWorker = () => new Worker(new URL("./simulateSavonius.worker.ts", import.meta.url)),
) {
  let worker: Worker | undefined;
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    clearTimeout(timeout);
    worker?.terminate();
  };
  const handleError = () => {
    if (stopped) return;
    stop();
    fail();
  };
  const timeout = setTimeout(() => {
    try {
      worker = createWorker();
      worker.onmessage = ({ data }: MessageEvent<TurbineResponse>) => {
        if (stopped) return;
        if (data.type === "field" || data.type === "curve") stop();
        receive(data);
      };
      worker.onerror = handleError;
      worker.onmessageerror = handleError;
      worker.postMessage(request);
    } catch {
      handleError();
    }
  }, 110);
  return stop;
}
