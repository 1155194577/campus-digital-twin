import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { flyoverShots } from "../lib/drone-flyover.ts";

const cdp = process.env.CHROME_CDP ?? "http://localhost:29229";
const origin = process.env.FLYOVER_ORIGIN ?? "http://localhost:3000";
const showcase = fileURLToPath(new URL("../public/showcase/", import.meta.url));
const review = process.env.FLYOVER_STILLS && resolve(process.env.FLYOVER_STILLS);
const fps = 30;
const width = 1280;
const height = 720;

function ffmpeg(args) {
  const run = spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args], { stdio: "inherit" });
  if (run.error) throw run.error;
  if (run.status !== 0) throw new Error(`ffmpeg exited with ${run.status ?? run.signal}`);
}

async function openPage() {
  const response = await fetch(`${cdp}/json/new?about:blank`, { method: "PUT" });
  if (!response.ok) throw new Error(`Could not open a Chrome tab: ${response.status}`);
  const { id, webSocketDebuggerUrl } = await response.json();
  const ws = new WebSocket(webSocketDebuggerUrl);
  let next = 0;
  const pending = new Map();
  ws.addEventListener("message", ({ data }) => {
    const { id, result, error } = JSON.parse(data);
    const call = pending.get(id);
    if (!call) return;
    pending.delete(id);
    if (error) call.reject(new Error(error.message));
    else call.resolve(result);
  });
  ws.addEventListener("close", () => {
    for (const { reject } of pending.values()) reject(new Error("Chrome closed the capture tab."));
    pending.clear();
  });
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });
  function send(method, params) {
    return new Promise((resolve, reject) => {
      const id = ++next;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }
  return {
    send,
    async evaluate(expression) {
      const { result, exceptionDetails } = await send("Runtime.evaluate", { expression, returnByValue: true });
      if (exceptionDetails) throw new Error(result.description ?? exceptionDetails.text);
      return result.value;
    },
    async close() {
      ws.close();
      await fetch(`${cdp}/json/close/${id}`);
    },
  };
}

async function waitForShot(page, campus) {
  const url = new URL(`/explore?film=1&campus=${campus}`, origin).href;
  const { errorText } = await page.send("Page.navigate", { url });
  if (errorText) throw new Error(errorText);
  for (let tries = 0; tries < 240; ++tries) {
    const state = await page.evaluate(`location.href === ${JSON.stringify(url)} && {
      duration: window.__film?.ready ? window.__film.duration : null,
      error: document.querySelector('[role="alert"]')?.textContent
    }`);
    if (state?.error) throw new Error(`${campus}: ${state.error}`);
    if (state?.duration) return state.duration;
    await delay(500);
  }
  throw new Error(`Timed out loading the ${campus} flyover.`);
}

async function capture(page, seconds, type = "jpeg") {
  const data = await page.evaluate(`(() => {
    window.__film.renderAt(${seconds});
    return document.querySelector(".scene-canvas canvas").toDataURL("image/${type}", .93).split(",")[1];
  })()`);
  return Buffer.from(data, "base64");
}

const frames = review ?? await mkdtemp(join(tmpdir(), "drone-flyover-"));
await mkdir(frames, { recursive: true });
try {
  const page = await openPage();
  let index = 0;
  try {
    await page.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    for (const campus of Object.keys(flyoverShots)) {
      const duration = await waitForShot(page, campus);
      console.log(`Capturing ${campus} (${duration}s)`);
      if (review) {
        for (const fraction of [0, .5, 1]) {
          await writeFile(join(frames, `${campus}-${fraction * duration}s.png`), await capture(page, fraction * duration, "png"));
        }
      } else {
        for (let frame = 0; frame < duration * fps; ++frame) {
          await writeFile(join(frames, `${String(index++).padStart(4, "0")}.jpg`), await capture(page, frame / fps));
        }
      }
    }
  } finally {
    await page.close();
  }
  if (!review) {
    const input = ["-framerate", String(fps), "-i", join(frames, "%04d.jpg"), "-vf", "scale=out_color_matrix=bt709", "-colorspace", "bt709", "-an", "-pix_fmt", "yuv420p"];
    ffmpeg([...input, "-c:v", "libx264", "-crf", "22", "-maxrate", "4200k", "-bufsize", "4200k", "-movflags", "+faststart", join(showcase, "drone-flyover.mp4")]);
    ffmpeg([...input, "-c:v", "libvpx-vp9", "-crf", "33", "-b:v", "3600k", "-maxrate", "4200k", "-bufsize", "4200k", "-deadline", "good", "-cpu-used", "4", "-row-mt", "1", join(showcase, "drone-flyover.webm")]);
    ffmpeg(["-i", join(frames, "0024.jpg"), "-frames:v", "1", "-quality", "88", join(showcase, "drone-flyover-poster.webp")]);
  }
} finally {
  if (!review) await rm(frames, { recursive: true, force: true });
}
