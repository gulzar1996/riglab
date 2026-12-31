export interface SpeechProvider {
  available(): boolean;
  start(onError: (message: string) => void): void;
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
  start(onError: (message: string) => void) {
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
