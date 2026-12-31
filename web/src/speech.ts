export interface SpeechProvider {
  available(): boolean;
  start(onError: (message: string) => void, ready: () => void): void;
  stop(): Promise<string>;
  cancel(): void;
}

type Recognition = {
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
    rec: Recognition;
    finish: (cancel?: boolean) => void;
    resolve?: (text: string) => void;
    timer?: number;
  };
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
      clearTimeout(s.timer);
      this.session = undefined;
      if (s.resolve) s.resolve(cancel ? "" : text.trim());
      else if (!cancel) onError("TRY AGAIN");
    };
    this.session = { rec, finish };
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
      ready();
    } catch {
      finish(true);
      onError("VOICE ERROR");
    }
  }
  stop() {
    return new Promise<string>((resolve) => {
      const s = this.session;
      if (!s) return resolve("");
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
  controller: AbortController;
  recorder?: MediaRecorder;
  chunks: Blob[];
  resolve?: (audio?: Blob) => void;
  error: (message: string) => void;
};

export class RecordedSpeech implements SpeechProvider {
  private session?: Recording;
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
          rec.start(500);
          ready();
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
    s.controller.abort();
    s.resolve?.();
    const rec = s.recorder;
    if (rec) {
      if (rec.state !== "inactive") rec.stop();
      rec.stream.getTracks().forEach((t) => t.stop());
    }
  }
}
