import test from "node:test";
import assert from "node:assert/strict";
import { BrowserSpeech } from "../src/speech.ts";

test("voice checks support and ignores stale callbacks after cancellation", async () => {
  globalThis.window = { isSecureContext: true, setTimeout };
  const unsupported = new BrowserSpeech();
  assert.equal(unsupported.available(), false);
  let rec, error;
  window.webkitSpeechRecognition = class {
    start() {
      rec = this;
    }
    stop() {}
    abort() {
      this.onend();
    }
  };
  const speech = new BrowserSpeech();
  const start = () => speech.start((e) => (error = e));
  start();
  rec.onerror({ error: "not-allowed" });
  assert.equal(error, "MIC BLOCKED");
  start();
  const old = rec;
  const cancelled = speech.stop();
  speech.cancel();
  assert.equal(await cancelled, "");
  start();
  old.onend();
  old.onerror({ error: "no-speech" });
  const final = speech.stop();
  rec.onresult({
    results: [
      { isFinal: false, 0: { transcript: "ignored" } },
      { isFinal: true, 0: { transcript: "Make it" } },
      { isFinal: true, 0: { transcript: "red" } },
    ],
  });
  rec.onend();
  assert.equal(await final, "Make it red");
  assert.equal(error, "MIC BLOCKED");
  delete globalThis.window;
});
