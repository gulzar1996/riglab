export interface SpeechProvider {
  wave(ms: number): string;
  available(): boolean;
  start(onError: (message: string) => void, ready: () => void): void;
  stop(): Promise<string>;
  cancel(): void;
}

// Keep a short history of microphone RMS levels. Never route audio to speakers.
class MicMeter {
  private context?: AudioContext;
  private analyser?: AnalyserNode;
  private samples = new Float32Array(2048);
  private history = "▁".repeat(9);
  private next = 0;
  private ownStream?: MediaStream;

  constructor() {
    if (!window.AudioContext) return;
    try {
      this.context = new window.AudioContext();
      void this.context.resume().catch(() => {});
    } catch {
      // Metering is optional even when recording is available.
    }
  }

  async connect(stream?: MediaStream) {
    const context = this.context;
    if (!context) return;
    try {
      // SpeechRecognition doesn't expose its stream.
      if (!stream) {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (!this.context) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        this.ownStream = stream;
      }
      const analyser = context.createAnalyser();
      analyser.fftSize = this.samples.length;
      context.createMediaStreamSource(stream).connect(analyser);
      this.analyser = analyser;
    } catch {
      this.close();
    }
  }

  wave(ms: number) {
    if (!this.analyser || this.context?.state !== "running") return "";
    if (ms >= this.next) {
      this.next = ms + 50;
      this.analyser.getFloatTimeDomainData(this.samples);
      let power = 0;
      for (const sample of this.samples) power += sample * sample;
      const db = 10 * Math.log10(power / this.samples.length);
      const level = Math.max(0, Math.min(7, Math.round((db + 56) / 7)));
      this.history = this.history.slice(1) + "▁▂▃▄▅▆▇█"[level];
    }
    return this.history;
  }

  close() {
    this.ownStream?.getTracks().forEach((t) => t.stop());
    this.ownStream = undefined;
    void this.context?.close().catch(() => {});
    this.context = undefined;
    this.analyser = undefined;
  }
}

type Recognition = {
  onaudiostart: () => void;
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: (event: { results: SpeechRecognitionResultList }) => void;
  onerror: (event: { error: string }) => void;
  onend: () => void;
};
type Constructor = new () => Recognition;

export class BrowserSpeech implements SpeechProvider {
  private engine: Constructor | undefined;
  private session?: {
    meter: MicMeter;
    rec: Recognition;
    finish: (cancel?: boolean) => void;
    resolve?: (text: string) => void;
    timer?: number;
  };
  wave(ms: number) {
    return this.session?.meter.wave(ms) ?? "";
  }
  constructor() {
    const api = window as Window & {
      SpeechRecognition?: Constructor;
      webkitSpeechRecognition?: Constructor;
    };
    this.engine = api.SpeechRecognition ?? api.webkitSpeechRecognition;
  }
  available() {
    return !!this.engine && window.isSecureContext;
  }
  start(onError: (message: string) => void, ready = () => {}) {
    this.cancel();
    if (!this.engine || !this.available()) return onError("VOICE UNAVAILABLE");
    const rec = new this.engine();
    let text = "";
    rec.lang = navigator.language;
    rec.continuous = true;
    rec.interimResults = false;
    const finish = (cancel = false) => {
      const s = this.session;
      if (s?.rec !== rec) return;
      s.meter.close();
      clearTimeout(s.timer);
      this.session = undefined;
      if (s.resolve) s.resolve(cancel ? "" : text.trim());
      else if (!cancel) onError("TRY AGAIN");
    };
    const meter = new MicMeter();
    this.session = { rec, finish, meter };
    rec.onaudiostart = () => {
      if (this.session?.rec !== rec || this.session.resolve) return;
      ready();
      void meter.connect();
    };
    rec.onresult = (e) => {
      text = Array.from(e.results)
        .filter((r) => r.isFinal)
        .map((r) => r[0].transcript)
        .join(" ");
    };
    rec.onerror = (e) => {
      if (this.session?.rec !== rec) return;
      finish(true);
      onError(
        e.error === "not-allowed"
          ? "MIC BLOCKED"
          : e.error === "no-speech"
            ? "NO SPEECH"
            : "VOICE ERROR",
      );
    };
    rec.onend = () => finish();
    try {
      rec.start();
    } catch {
      finish(true);
      onError("VOICE ERROR");
    }
  }
  stop() {
    return new Promise<string>((resolve) => {
      const s = this.session;
      if (!s) return resolve("");
      s.meter.close();
      s.resolve = resolve;
      s.timer = window.setTimeout(() => {
        if (this.session === s) this.cancel();
      }, 5000);
      try {
        s.rec.stop();
      } catch {
        s.finish(true);
      }
    });
  }
  cancel() {
    const s = this.session;
    if (!s) return;
    s.finish(true);
    s.rec.abort();
  }
}

const formats = [
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/ogg;codecs=opus",
  "audio/mp4",
];
const maxRecording = 32_000_000;
type Recording = {
  meter: MicMeter;
  controller: AbortController;
  recorder?: MediaRecorder;
  chunks: Blob[];
  resolve?: (audio?: Blob) => void;
  error: (message: string) => void;
};

export class RecordedSpeech implements SpeechProvider {
  private session?: Recording;
  wave(ms: number) {
    return this.session?.meter.wave(ms) ?? "";
  }
  private format =
    window.MediaRecorder &&
    formats.find((f) => MediaRecorder.isTypeSupported(f));
  constructor(private token: string) {}
  available() {
    return !!(
      window.isSecureContext &&
      this.format &&
      navigator.mediaDevices?.getUserMedia
    );
  }
  start(error: Recording["error"], ready: () => void) {
    this.cancel();
    if (!this.available()) return error("VOICE UNAVAILABLE");
    const s: Recording = {
      meter: new MicMeter(),
      controller: new AbortController(),
      chunks: [],
      error,
    };
    this.session = s;
    const fail = (message: string) => {
      if (this.session !== s) return;
      this.cancel();
      error(message);
    };
    const audio = {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      channelCount: 1,
    };
    navigator.mediaDevices.getUserMedia({ audio }).then(
      (stream) => {
        const stopTracks = () => stream.getTracks().forEach((t) => t.stop());
        if (this.session !== s) return stopTracks();
        try {
          const rec = (s.recorder = new MediaRecorder(stream, {
            mimeType: this.format,
          }));
          let size = 0;
          rec.ondataavailable = (e) => {
            if (this.session !== s) return;
            size += e.data.size;
            if (size > maxRecording) return fail("AUDIO TOO LONG");
            s.chunks.push(e.data);
          };
          rec.onerror = () => fail("VOICE ERROR");
          rec.onstop = () => {
            if (this.session !== s) return;
            if (!s.resolve) return fail("MIC STOPPED");
            s.resolve(new Blob(s.chunks, { type: this.format }));
            s.chunks = [];
          };
          rec.onstart = () => {
            if (this.session === s && !s.resolve) ready();
          };
          rec.start(500);
          void s.meter.connect(stream);
        } catch {
          stopTracks();
          fail("VOICE ERROR");
        }
      },
      (e) =>
        fail(e.name === "NotAllowedError" ? "MIC BLOCKED" : "MIC UNAVAILABLE"),
    );
  }
  async stop() {
    const s = this.session;
    if (!s) return "";
    try {
      s.meter.close();
      const rec = s.recorder;
      if (!rec) return "";
      const audio = await new Promise<Blob | undefined>((resolve) => {
        s.resolve = resolve;
        rec.stop();
        rec.stream.getTracks().forEach((t) => t.stop());
      });
      if (!audio?.size || this.session !== s) return "";
      const result = await fetch("/api/transcribe", {
        method: "POST",
        body: audio,
        redirect: "error",
        headers: { Authorization: "Bearer " + this.token },
        signal: AbortSignal.any([
          s.controller.signal,
          AbortSignal.timeout(145000),
        ]),
      });
      if (this.session !== s) return "";
      if (!result.ok) {
        s.error(
          result.status === 401
            ? "UNLOCK FIRST"
            : result.status === 413
              ? "AUDIO TOO LONG"
              : result.status === 503
                ? "VOICE UNAVAILABLE"
                : "TRANSCRIBE ERROR",
        );
        return "";
      }
      const data = await result.json();
      return this.session === s ? data.transcript : "";
    } catch {
      if (this.session === s) s.error("CHECK NETWORK");
      return "";
    } finally {
      if (this.session === s) this.cancel();
    }
  }
  cancel() {
    const s = this.session;
    if (!s) return;
    this.session = undefined;
    s.meter.close();
    s.controller.abort();
    s.resolve?.();
    const rec = s.recorder;
    if (rec) {
      if (rec.state !== "inactive") rec.stop();
      rec.stream.getTracks().forEach((t) => t.stop());
    }
  }
}
