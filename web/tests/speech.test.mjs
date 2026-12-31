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

test("late microphone permission after cancellation releases the stream without recording", async (t) => {
  const { RecordedSpeech } = await import("../src/speech.ts");
  const original = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");
  let grant,
    stopped = false,
    started = false;
  const permission = new Promise((resolve) => {
    grant = resolve;
  });
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: t.mock.fn(() => permission) },
  });
  globalThis.window = { isSecureContext: true };
  window.MediaRecorder = globalThis.MediaRecorder = class {
    static isTypeSupported() {
      return true;
    }
    constructor() {
      started = true;
    }
  };
  t.after(() => {
    delete globalThis.window;
    delete globalThis.MediaRecorder;
    if (original) Object.defineProperty(navigator, "mediaDevices", original);
    else delete navigator.mediaDevices;
  });
  const voice = new RecordedSpeech("test-only");
  voice.start(assert.fail, assert.fail);
  assert.deepEqual(
    navigator.mediaDevices.getUserMedia.mock.calls[0].arguments[0],
    {
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
      },
    },
  );
  voice.cancel();
  grant({
    getTracks: () => [
      {
        stop() {
          stopped = true;
        },
      },
    ],
  });
  await permission;
  assert.equal(stopped, true);
  assert.equal(started, false);
  assert.equal(await voice.stop(), "");
});

test("terminal wave follows microphone levels only during capture", async (t) => {
  let recognition,
    amplitude = 0,
    ready = false;
  const stop = t.mock.fn();
  const original = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: async () => ({ getTracks: () => [{ stop }] }) },
  });
  globalThis.window = {
    isSecureContext: true,
    SpeechRecognition: class {
      start() {
        recognition = this;
      }
      abort() {}
    },
    AudioContext: class {
      state = "running";
      async resume() {}
      async close() {}
      createMediaStreamSource() {
        return { connect() {} };
      }
      createAnalyser() {
        return {
          getFloatTimeDomainData(samples) {
            samples.fill(amplitude);
          },
        };
      }
    },
  };
  t.after(() => {
    delete globalThis.window;
    if (original) Object.defineProperty(navigator, "mediaDevices", original);
    else delete navigator.mediaDevices;
  });
  const speech = new BrowserSpeech();
  speech.start(assert.fail, () => {
    ready = true;
  });
  assert.equal(ready, false);
  recognition.onaudiostart();
  await Promise.resolve();
  assert.equal(ready, true);
  assert.equal(speech.wave(0), "▁".repeat(9));
  amplitude = 0.01;
  assert.equal(speech.wave(50).at(-1), "▃");
  amplitude = 0.6;
  assert.equal(speech.wave(100).slice(-2), "▃█");
  amplitude = 0;
  assert.equal(speech.wave(150).slice(-3), "▃█▁");
  speech.cancel();
  assert.equal(stop.mock.callCount(), 1);
  assert.equal(speech.wave(200), "");
});
