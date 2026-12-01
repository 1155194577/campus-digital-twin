export const VOICE_ASR_ENDPOINT = "/api/voice/asr";

export type VoiceSegment = { audio: Blob; mimeType: string };

export type VoiceInputOptions = {
  onSegment: (segment: VoiceSegment) => void;
  onSustainedSpeech?: () => void;
  onListeningChange?: (listening: boolean) => void;
  onError?: (error: Error) => void;
  silenceMs?: number;
  maxSegmentMs?: number;
  minSegmentMs?: number;
  bargeInMs?: number;
};

const FRAME_MS = 40;
const SPEECH_FRAMES = 2;
const MIN_THRESHOLD = 0.012;

const pickMimeType = () => {
  if (typeof MediaRecorder === "undefined") return "";
  const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];
  return candidates.find(type => MediaRecorder.isTypeSupported(type)) ?? "";
};

export class VoiceInput {
  private readonly onSegment: (segment: VoiceSegment) => void;
  private readonly onSustainedSpeech?: () => void;
  private readonly onListeningChange?: (listening: boolean) => void;
  private readonly onError?: (error: Error) => void;
  private readonly silenceMs: number;
  private readonly maxSegmentMs: number;
  private readonly minSegmentMs: number;
  private readonly bargeInMs: number;

  private stream: MediaStream | null = null;
  private context: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private samples: Float32Array<ArrayBuffer> | null = null;
  private timer: number | null = null;
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private mimeType = "";
  private speechFrames = 0;
  private silenceFrames = 0;
  private bargeInFired = false;
  private segmentStart = 0;
  private noiseFloor = 0.01;
  private captureEnabled = true;
  private stopped = false;

  constructor(options: VoiceInputOptions) {
    this.onSegment = options.onSegment;
    this.onSustainedSpeech = options.onSustainedSpeech;
    this.onListeningChange = options.onListeningChange;
    this.onError = options.onError;
    this.silenceMs = options.silenceMs ?? 700;
    this.maxSegmentMs = options.maxSegmentMs ?? 15000;
    this.minSegmentMs = options.minSegmentMs ?? 400;
    this.bargeInMs = options.bargeInMs ?? 500;
  }

  async start() {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      throw new Error("This browser does not support microphone capture.");
    }
    if (typeof MediaRecorder === "undefined") throw new Error("This browser does not support audio recording.");
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch {
      throw new Error("Microphone access was denied or unavailable.");
    }
    if (this.stopped) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
    this.stream = stream;
    const context = new AudioContext();
    if (context.state === "suspended") await context.resume().catch(() => {});
    if (this.stopped) {
      void context.close().catch(() => {});
      stream.getTracks().forEach(track => track.stop());
      this.stream = null;
      return;
    }
    const source = context.createMediaStreamSource(stream);
    const analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    source.connect(analyser);
    this.context = context;
    this.analyser = analyser;
    this.samples = new Float32Array(analyser.fftSize);
    this.mimeType = pickMimeType();
    this.onListeningChange?.(true);
    this.timer = window.setInterval(() => this.tick(), FRAME_MS);
  }

  stop() {
    if (this.stopped) return;
    this.stopped = true;
    if (this.timer !== null) window.clearInterval(this.timer);
    this.timer = null;
    this.stopRecording(false);
    this.stream?.getTracks().forEach(track => track.stop());
    this.stream = null;
    void this.context?.close().catch(() => {});
    this.context = null;
    this.analyser = null;
    this.samples = null;
    this.onListeningChange?.(false);
  }

  setCaptureEnabled(enabled: boolean) {
    this.captureEnabled = enabled;
    if (!enabled) this.stopRecording(false);
  }

  private tick() {
    if (!this.analyser || !this.samples) return;
    this.analyser.getFloatTimeDomainData(this.samples);
    let sum = 0;
    for (let index = 0; index < this.samples.length; index++) sum += this.samples[index] * this.samples[index];
    const rms = Math.sqrt(sum / this.samples.length);
    const threshold = Math.max(MIN_THRESHOLD, this.noiseFloor * 3);
    const speaking = rms >= threshold;
    if (!speaking) this.noiseFloor += (Math.min(rms, 0.05) - this.noiseFloor) * 0.1;
    this.speechFrames = speaking ? this.speechFrames + 1 : 0;
    if (!speaking) this.bargeInFired = false;
    if (speaking && !this.bargeInFired && this.speechFrames * FRAME_MS >= this.bargeInMs) {
      this.bargeInFired = true;
      this.onSustainedSpeech?.();
    }
    if (this.recorder) {
      this.silenceFrames = speaking ? 0 : this.silenceFrames + 1;
      const elapsed = performance.now() - this.segmentStart;
      if ((this.silenceFrames * FRAME_MS >= this.silenceMs && elapsed >= this.minSegmentMs) || elapsed >= this.maxSegmentMs) {
        this.stopRecording(true);
      }
      return;
    }
    if (speaking && this.speechFrames >= SPEECH_FRAMES && this.captureEnabled) this.startRecording();
  }

  private startRecording() {
    if (!this.stream) return;
    try {
      const recorder = new MediaRecorder(this.stream, this.mimeType ? { mimeType: this.mimeType } : undefined);
      this.chunks = [];
      recorder.ondataavailable = event => {
        if (event.data.size > 0) this.chunks.push(event.data);
      };
      recorder.onstop = () => {
        const elapsed = performance.now() - this.segmentStart;
        const blob = new Blob(this.chunks, { type: recorder.mimeType || this.mimeType || "audio/webm" });
        this.recorder = null;
        this.chunks = [];
        if (blob.size === 0 || elapsed < this.minSegmentMs) return;
        this.onSegment({ audio: blob, mimeType: blob.type });
      };
      this.segmentStart = performance.now();
      this.silenceFrames = 0;
      recorder.start();
      this.recorder = recorder;
    } catch {
      this.recorder = null;
      this.onError?.(new Error("Audio recording could not start."));
    }
  }

  private stopRecording(deliver: boolean) {
    const recorder = this.recorder;
    if (!recorder) return;
    if (recorder.state === "inactive") {
      this.recorder = null;
      return;
    }
    if (!deliver) recorder.onstop = null;
    recorder.stop();
    if (!deliver) this.recorder = null;
  }
}

export class VoiceBackendError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "VoiceBackendError";
    this.status = status;
  }
}

const UNAVAILABLE_MESSAGE = "The voice backend is not configured on this deployment; voice input is unavailable.";

let speechToken = 0;

export function speechSupported() {
  return typeof window !== "undefined" && "speechSynthesis" in window;
}

export function cancelSpeech() {
  speechToken += 1;
  if (speechSupported()) window.speechSynthesis.cancel();
}

const CJK = /[\u3400-\u9fff\uf900-\ufaff]/;

export function speak(text: string, onEnd?: () => void) {
  if (!speechSupported() || !text.trim()) {
    onEnd?.();
    return;
  }
  cancelSpeech();
  const token = speechToken;
  const finish = () => {
    if (token === speechToken) onEnd?.();
  };
  const utterance = new SpeechSynthesisUtterance(text);
  const voices = window.speechSynthesis.getVoices();
  const wanted = CJK.test(text) ? /^(zh|yue|cmn)/i : /^en/i;
  const voice = voices.find(candidate => wanted.test(candidate.lang));
  if (voice) utterance.voice = voice;
  utterance.lang = voice?.lang ?? (CJK.test(text) ? "zh-HK" : "en-US");
  utterance.rate = 1.05;
  utterance.onend = finish;
  utterance.onerror = finish;
  window.speechSynthesis.speak(utterance);
}

export async function checkVoiceAvailable(signal?: AbortSignal): Promise<void> {
  let response: Response;
  try {
    response = await fetch(VOICE_ASR_ENDPOINT, { method: "GET", signal });
  } catch {
    throw new VoiceBackendError("The voice backend is unavailable.", 502);
  }
  const payload = (await response.json().catch(() => null)) as { available?: unknown; error?: { message?: unknown } } | null;
  if (!response.ok || payload?.available !== true) {
    const fallback = response.status === 404 || response.status === 503 ? UNAVAILABLE_MESSAGE : "The voice backend is unavailable.";
    const message = typeof payload?.error?.message === "string" ? payload.error.message : fallback;
    throw new VoiceBackendError(message, response.status);
  }
}

export async function transcribeSegment(segment: VoiceSegment, signal?: AbortSignal): Promise<string> {
  const response = await fetch(VOICE_ASR_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": segment.mimeType || "application/octet-stream" },
    body: segment.audio,
    signal,
  });
  const payload = (await response.json().catch(() => null)) as { text?: unknown; error?: { message?: unknown } } | null;
  if (!response.ok) {
    const fallback = response.status === 404 || response.status === 503 ? UNAVAILABLE_MESSAGE : "The voice backend is unavailable.";
    const message = typeof payload?.error?.message === "string" ? payload.error.message : fallback;
    throw new VoiceBackendError(message, response.status);
  }
  const text = typeof payload?.text === "string" ? payload.text.trim() : "";
  if (!text) throw new Error("The voice backend returned no words for that clip.");
  return text;
}
