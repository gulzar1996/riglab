import { clamp } from "./motion.ts";
import type { Rig } from "./model.ts";
export const quest =
  globalThis.document?.body?.classList.contains("quest") ?? false;
export const empty = () => Array<number>(17).fill(0);
export type State = {
  wasd: boolean;
  arcade?: boolean;
  model: string;
  axes: number[];
  buttons: number[];
  controls: { id: string; value: number; button: number }[];
};
export function samplePad(
  frame: XRFrame,
  space: XRReferenceSpace,
  used?: Set<XRInputSource>,
) {
  const buttons = empty();
  for (const s of frame.session.inputSources) {
    if (
      used?.has(s) ||
      s.hand ||
      !s.gamepad ||
      !s.gripSpace ||
      !frame.getPose(s.gripSpace, space) ||
      s.handedness === "none"
    )
      continue;
    const right = s.handedness === "right",
      b = s.gamepad.buttons;
    buttons[right ? 7 : 6] = b[0]?.value || 0;
    buttons[right ? 0 : 2] = b[4]?.value || 0;
    buttons[right ? 1 : 3] = b[5]?.value || 0;
  }
  return buttons;
}
export class Sender {
  socket?: WebSocket;
  constructor(private notice: (s: string) => void) {}
  retry = 0;
  next = 0;
  private approved = false;
  streaming = false;
  get ready() {
    return this.approved && this.socket?.readyState === WebSocket.OPEN;
  }
  connect(
    setMode: (enabled: boolean) => void,
    macHost?: string,
  ): Promise<boolean> {
    this.stop();
    if (!quest) return Promise.resolve(false);
    const url = macHost
      ? "wss://" + macHost + "/input"
      : import.meta.env.VITE_BRIDGE_URL || "wss://192.168.178.27:8444/input";
    return new Promise((resolve) => {
      const ws = (this.socket = new WebSocket(url));
      const timeout = window.setTimeout(() => {
        ws.close();
        resolve(false);
      }, 5000);
      const ready = () => {
        if (this.socket !== ws || ws.readyState !== WebSocket.OPEN) return;
        clearTimeout(timeout);
        this.approved = true;
        this.notice("");
        resolve(true);
      };
      // The menu app can reject a busy headset after the upgrade.
      if (!macHost) ws.onopen = ready;
      ws.onmessage = ({ data }) => {
        if (this.socket !== ws) return;
        if (data === "approved") ready();
        if (this.approved && (data === "true" || data === "false"))
          setMode(data === "true");
      };
      ws.onclose = (event) => {
        clearTimeout(timeout);
        resolve(false);
        if (this.socket !== ws) return;
        this.approved = false;
        if (macHost && event.code === 1008) {
          this.notice("Input off");
          return;
        }
        this.notice("Mac offline");
        if (this.streaming)
          this.retry = window.setTimeout(
            () => this.connect(setMode, macHost),
            1800,
          );
      };
    });
  }
  stop() {
    this.approved = false;
    clearTimeout(this.retry);
    this.socket?.close();
    this.socket = undefined;
  }
  send(
    rig: Rig,
    model: string,
    a: number,
    b: number,
    buttons: number[],
    sensitivity: number,
    wasd: boolean,
  ) {
    const now = performance.now(),
      ws = this.socket;
    if (
      ws?.readyState !== WebSocket.OPEN ||
      ws.bufferedAmount > 4096 ||
      now < this.next
    )
      return;
    // Preserve the fractional deadline across XR frames (e.g. 72 Hz).
    // Never replay missed frames after suspension.
    const interval = 1000 / 60;
    this.next = (now - this.next >= interval ? now : this.next) + interval;
    const axis = (degrees: number) =>
      clamp((degrees / rig.design.limit) * sensitivity, 1);
    const packet: State = {
      wasd,
      model,
      arcade: rig.design.type === "arcade" || undefined,
      axes: [
        axis(-a),
        rig.design.type === "stick" || rig.design.type === "arcade"
          ? axis(b)
          : 0,
        0,
        0,
      ],
      buttons,
      controls: rig.controls.map(({ id, value, button }) => ({
        id,
        value,
        button,
      })),
    };
    ws.send(JSON.stringify(packet));
  }
}

export function monitor() {
  let latest: State | null = null,
    at = 0,
    count = 0,
    last = 0,
    rate = 0,
    paused = false,
    bridge = false,
    enabled = false;
  const $ = (key: string) => document.getElementById(key)!;
  const labels = "A B X Y LB RB LT RT Select Start L3 R3 ↑ ↓ ← → Home".split(
    " ",
  );
  const keys = labels.map((name) => {
    const key = document.createElement("span");
    key.textContent = name;
    $("padkeys").append(key);
    return key;
  });
  window.addEventListener("riglab-input", (e) => {
    const detail = (e as CustomEvent).detail;
    enabled = true;
    paused = !!detail.paused;
    bridge = detail.connected;
    latest = detail.raw;
    at = performance.now();
    if (latest) count++;
  });
  window.addEventListener("riglab-stop", () => {
    enabled = false;
    latest = null;
  });
  // Subscribe to the moving preview even with the controls dialog closed.
  window.dispatchEvent(new Event("riglab-preview"));
  const read = () => (performance.now() - at < 250 ? latest : null);
  let previous = 0;
  return {
    read,
    draw(model: string) {
      const now = performance.now();
      if (now - previous < 40 || !($("dialog") as HTMLDialogElement).open)
        return;
      previous = now;
      if (now - last > 1000) {
        rate = Math.round((count * 1000) / (now - last));
        count = 0;
        last = now;
      }
      const incoming = read();
      const pad = Array.from(navigator.getGamepads?.() || []).find(
        (p) => p?.id === "Riglab Virtual Controller",
      );
      $("link").textContent = paused
        ? "Riglab Gamepad paused"
        : !enabled
          ? "Waiting for Riglab Gamepad"
          : !bridge
            ? "Mac bridge offline"
            : !incoming
              ? "Bridge online · Waiting for Quest"
              : incoming.model !== model
                ? "Waiting for matching design"
                : pad
                  ? "Quest → Mac → Chrome · " + rate + " Hz"
                  : "Waiting for virtual controller";
      $("raw").textContent = incoming
        ? "Quest X " +
          incoming.axes[0].toFixed(2) +
          "   Y " +
          incoming.axes[1].toFixed(2)
        : "";
      const values = [
        pad?.axes[0],
        pad?.axes[1],
        pad?.buttons[7]?.value,
        pad?.buttons[6]?.value,
      ];
      values.forEach((v, i) => {
        const meter = $("meter" + i) as HTMLMeterElement;
        meter.value = v || 0;
        meter.nextElementSibling!.textContent =
          Math.round((v || 0) * 100) + "%";
      });
      keys.forEach((k, i) =>
        k.classList.toggle("on", !!pad?.buttons[i]?.pressed),
      );
    },
  };
}
