import type { Rig } from "./model.ts";
export const quest = /OculusBrowser|\bQuest\b/i.test(navigator.userAgent);
export const empty = () => Array<number>(17).fill(0);
export type State = {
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
  private approved = false;
  private managed =
    location.pathname === "/mac/" && location.protocol === "https:";
  constructor(private notice: (s: string) => void) {}
  retry = 0;
  next = 0;
  connect() {
    if (!quest) return;
    const url = this.managed
      ? "wss://" + location.host + "/input"
      : import.meta.env.VITE_BRIDGE_URL || "wss://192.168.178.27:8444/input";
    const ws = (this.socket = new WebSocket(url));
    ws.onopen = () => {
      if (this.socket === ws && !this.managed) {
        this.approved = true;
        this.notice("");
      }
    };
    if (this.managed)
      ws.onmessage = ({ data }) => {
        if (this.socket !== ws) return;
        if (/^pending [0-9]{6}$/.test(data))
          this.notice("Mac · " + data.slice(8));
        if (data === "approved") {
          this.approved = true;
          this.notice("");
        }
      };
    ws.onclose = (event) => {
      if (this.socket !== ws) return;
      this.approved = false;
      if (this.managed && event.code === 1008) {
        this.notice("Input off");
        return;
      }
      this.notice("Mac offline");
      if (this.socket === ws)
        this.retry = window.setTimeout(() => this.connect(), 1800);
    };
  }
  stop() {
    this.approved = false;
    clearTimeout(this.retry);
    this.socket?.close();
    this.socket = undefined;
  }
  send(rig: Rig, model: string, a: number, b: number, buttons: number[]) {
    const now = performance.now(),
      ws = this.socket;
    if (
      !this.approved ||
      ws?.readyState !== WebSocket.OPEN ||
      ws.bufferedAmount > 4096 ||
      now < this.next
    )
      return;
    // Preserve the fractional deadline across XR frames (e.g. 72 Hz).
    // Never replay missed frames after suspension.
    const interval = 1000 / 60;
    this.next = (now - this.next >= interval ? now : this.next) + interval;
    const limit = rig.design.limit;
    const packet: State = {
      model,
      axes: [-a / limit, rig.design.type === "stick" ? b / limit : 0, 0, 0],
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
    bridge = detail.connected;
    latest = detail.raw;
    at = performance.now();
    if (latest) count++;
  });
  window.addEventListener("riglab-stop", () => {
    enabled = false;
    latest = null;
  });
  const read = () => (performance.now() - at < 250 ? latest : null);
  let previous = 0;
  return {
    read,
    draw(model: string) {
      const now = performance.now();
      if (now - previous < 40 || !($("monitor") as HTMLDetailsElement).open)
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
      $("link").textContent = !enabled
        ? "Enable Riglab in the extension on this tab"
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
