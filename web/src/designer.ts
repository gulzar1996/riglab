import * as T from "three";
import { macLink } from "./mac-code.ts";
import {
  paint,
  keys,
  handleY,
  panelHeight,
  type PanelState,
} from "./panel-art.ts";

const $ = <E extends HTMLElement = HTMLElement>(id: string) =>
  document.getElementById(id) as E;
const secure = window.isSecureContext;
const labels: Record<string, string> = {
  idle: "Ready",
  queued: "Queued",
  running: "Designing…",
  validating: "Checking design…",
  completed: "Design published",
  failed: "Edit failed",
};
const busy = (state: string) =>
  ["queued", "running", "validating"].includes(state);
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;

export class Designer {
  private studio = $("studio");
  private brief = $<HTMLTextAreaElement>("brief");
  private access = $<HTMLDialogElement>("access");
  private ctx = this.studio.querySelector("canvas")!.getContext("2d")!;
  private token = "";
  private pending = false;
  private stage = "";
  private steps: string[] = [];
  private message = "";
  private detail = "";
  private folded = innerWidth < 960 || innerHeight < 600;
  private fold = Number(this.folded);
  private last = -Infinity;
  private keyboard = false;
  private shift = false;
  private canConnect = true;
  private macCode?: string;
  private submitAfterUnlock = false;
  private map = new T.CanvasTexture(document.createElement("canvas"));
  private mesh = new T.Mesh(
    new T.PlaneGeometry(0.32, panelHeight / 1000).translate(
      0,
      (320 - panelHeight) / 2000,
      0,
    ),
    new T.MeshBasicMaterial({
      map: this.map,
      transparent: true,
      depthWrite: false,
      toneMapped: false,
    }),
  );
  private cursor = new T.Mesh(
    new T.CircleGeometry(0.004, 16),
    new T.MeshBasicMaterial({ color: 0xff6233, depthTest: false }),
  );
  private pressed = new Set<XRInputSource>();
  private moving?: {
    source: XRInputSource;
    distance: number;
    offset: T.Vector3;
  };
  private placed = false;
  private pos?: { x: number; y: number };
  constructor(
    scene: T.Scene,
    private connectMac: (link: string) => void,
  ) {
    this.map.image.width = 640;
    this.map.image.height = panelHeight * 2;
    this.map.colorSpace = T.SRGBColorSpace;
    this.map.generateMipmaps = false;
    this.map.minFilter = T.LinearFilter;
    this.mesh.visible = false;
    this.cursor.material.transparent = true;
    this.cursor.renderOrder = 10;
    this.cursor.visible = false;
    this.mesh.add(this.cursor);
    scene.add(this.mesh);
    this.layout();
    window.addEventListener("resize", () => this.layout());
    let drag: { x: number; y: number; id: number; moved: boolean } | undefined;
    this.studio.onpointerdown = (e) => {
      if (e.target !== this.ctx.canvas && !this.folded) return;
      const r = this.studio.getBoundingClientRect();
      drag = {
        x: e.clientX - r.left - r.width / 2,
        y: e.clientY - r.top - r.height / 2,
        id: e.pointerId,
        moved: false,
      };
      this.studio.setPointerCapture(e.pointerId);
    };
    this.studio.onpointermove = (e) => {
      if (!drag || drag.id !== e.pointerId) return;
      const x = e.clientX - drag.x,
        y = e.clientY - drag.y;
      const r = this.studio.getBoundingClientRect();
      if (
        !drag.moved &&
        Math.hypot(x - r.left - r.width / 2, y - r.top - r.height / 2) < 4
      )
        return;
      drag.moved = true;
      this.pos = { x, y };
      this.layout();
    };
    this.studio.onpointerup = (e) => {
      if (drag?.id === e.pointerId && this.folded && !drag.moved) this.toggle();
      drag = undefined;
    };
    this.studio.onpointercancel = () => {
      drag = undefined;
    };
    $("fold").onclick = (e) => {
      if (!this.folded || !e.detail) this.toggle();
    };
    $("run").onclick = () => void this.run();
    $("owner").onclick = () => this.owner();
    this.brief.oninput = () => {
      this.message = "";
      this.invalidate();
    };
    this.brief.onkeydown = (e) => {
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        void this.run();
      }
    };
    const input = this.access.querySelector("input")!;
    this.access.onclose = () => {
      input.value = "";
      this.submitAfterUnlock = false;
    };
    $("unlock").onsubmit = async (e) => {
      e.preventDefault();
      const button = this.access.querySelector(
        "#unlock button",
      ) as HTMLButtonElement;
      const token = input.value.trim();
      button.disabled = true;
      try {
        const res = await this.request("/api/owner/check", token);
        if (res.status !== 204) {
          this.access.querySelector("[role=alert]")!.textContent =
            res.status === 401
              ? "Token rejected. Check that you copied the token for this server."
              : `Owner check failed (HTTP ${res.status}).`;
          return;
        }
        if (!this.access.open) return;
        input.value = "";
        this.message = "";
        this.token = token;
        const send = this.submitAfterUnlock;
        this.access.close();
        this.invalidate();
        if (send) void this.run();
      } catch {
        this.access.querySelector("[role=alert]")!.textContent =
          "Could not reach the server. Check your connection and try again.";
      } finally {
        button.disabled = false;
      }
    };
  }
  private request(path: string, token: string, body?: string) {
    return fetch(path, {
      method: "POST",
      redirect: "error",
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
      body,
      signal: AbortSignal.timeout(10000),
    });
  }
  private owner(send = false) {
    if (this.token) {
      this.token = "";
      this.message = "";
      this.invalidate();
      return;
    }
    if (!secure || this.mesh.visible) {
      this.message = !secure
        ? "Use HTTPS or localhost"
        : "Unlock before entering MR";
      this.invalidate();
      return;
    }
    this.submitAfterUnlock = send;
    this.access.querySelector("[role=alert]")!.textContent = "";
    this.access.querySelector("#unlock button")!.textContent = send
      ? "Unlock and run"
      : "Unlock designer";
    this.access.showModal();
    this.access.querySelector("input")!.focus();
  }
  private async run() {
    const prompt = this.brief.value.trim();
    if (this.pending || busy(this.stage)) return;
    if (!prompt || new TextEncoder().encode(prompt).length > 4096) {
      this.message = prompt ? "Max 4096 bytes" : "Enter a prompt";
      this.invalidate();
      return;
    }
    if (!this.token) {
      this.owner(true);
      return;
    }
    this.pending = true;
    this.message = "";
    this.invalidate();
    try {
      const res = await this.request(
        "/api/tasks",
        this.token,
        JSON.stringify({ prompt }),
      );
      if (res.status === 401) {
        this.token = "";
        this.message = "Unlock required";
      } else if (res.status === 409) this.message = "Another edit is running";
      else if (res.status !== 202) this.message = "Prompt rejected";
      else {
        if (this.macCode === undefined) this.keyboard = false;
        if (this.brief.value.trim() === prompt) this.brief.value = "";
      }
    } catch {
      this.message = "Check connection";
    } finally {
      this.pending = false;
      this.invalidate();
    }
  }
  update(status: string, revision: number, draft: number) {
    if (status === "queued" || status === "idle") this.steps = [];
    if (revision && status !== "idle") {
      const step =
        draft && status === "running"
          ? "Preview draft " + draft
          : labels[status] || status;
      if (step !== this.steps.at(-1))
        this.steps = [...this.steps.slice(-2), step];
    }
    this.stage = status;
    this.message = "";
    this.detail = !revision
      ? ""
      : draft
        ? "Based on revision " + revision
        : "Revision " + String(revision).padStart(2, "0");
    this.invalidate();
  }
  private invalidate() {
    this.last = -Infinity;
    $("progress").textContent = this.status() + " " + this.detail;
    $("owner").title = this.token ? "Lock designer" : "Unlock designer";
    $("owner").setAttribute("aria-label", $("owner").title);
    $<HTMLButtonElement>("run").disabled = this.pending || busy(this.stage);
  }
  private status() {
    return (
      this.message ||
      (this.pending
        ? "Sending…"
        : this.steps.at(-1) && this.stage === "running"
          ? this.steps.at(-1)!
          : labels[this.stage] || this.stage || "Connecting…")
    );
  }
  private toggle() {
    this.folded = !this.folded;
    this.macCode = undefined;
    this.keyboard = false;
    this.invalidate();
    this.layout();
  }
  private layout() {
    this.studio.classList.toggle("small", this.folded);
    this.studio.classList.toggle("closed", this.fold === 1 && this.folded);
    $("fold").title = this.folded ? "Open designer" : "Minimize designer";
    $("fold").setAttribute("aria-label", $("fold").title);
    const half = this.studio.offsetWidth / 2;
    const margin = this.folded ? half * 0.38 : half;
    const { x, y } = this.pos ?? {
      x: innerWidth - margin - 20,
      y: innerHeight - margin - 75,
    };
    this.studio.style.left =
      Math.max(margin, Math.min(innerWidth - margin, x)) - half + "px";
    this.studio.style.top =
      Math.max(margin, Math.min(innerHeight - margin, y)) - half + "px";
  }
  draw(time: number) {
    const target = Number(this.folded);
    const moving = this.fold !== target;
    if (
      time - this.last < (moving ? 16 : reduced ? Infinity : 50) &&
      this.last !== -Infinity
    )
      return;
    this.last = time;
    this.fold = reduced
      ? target
      : this.fold +
        Math.sign(target - this.fold) *
          Math.min(0.11, Math.abs(target - this.fold));
    if (this.fold === 1 && !this.mesh.visible)
      this.studio.classList.add("closed");
    const xr = this.mesh.visible;
    const state: PanelState = {
      status: this.status(),
      detail: this.detail,
      owner: !!this.token,
      busy: this.pending || busy(this.stage),
      prompt: this.brief.value,
      history: this.steps.slice(0, -1),
      keyboard: this.keyboard,
      canConnect: this.canConnect,
      macCode: this.macCode,
      shift: this.shift,
    };
    const c = xr ? this.map.image.getContext("2d")! : this.ctx;
    paint(c, state, reduced ? 0 : time, this.fold, xr);
    if (xr) this.map.needsUpdate = true;
  }
  session(active: boolean) {
    this.mesh.visible = active;
    this.placed = false;
    this.macCode = undefined;
    this.keyboard = false;
    this.moving = undefined;
    this.pressed.clear();
    this.invalidate();
  }
  setCanConnectMac(available: boolean) {
    this.canConnect = available;
    if (!available && this.macCode !== undefined) {
      this.macCode = undefined;
      this.keyboard = false;
    }
    this.invalidate();
  }
  private tap(x: number, y: number) {
    const code = this.macCode;
    const mac = code !== undefined;
    if (this.folded || (y < 55 && x > 265)) this.toggle();
    else if (this.canConnect && y < 55 && x >= 10 && x <= 165) {
      this.macCode = mac ? undefined : "";
      this.keyboard = !mac;
      this.shift = false;
      this.invalidate();
    } else if (y < 55 && x > 165 && !mac) this.owner();
    else if (y > 320 && this.keyboard) {
      const key = keys(this.shift, mac).find(
        (k) => x >= k.x && x < k.x + k.w && y >= k.y && y < k.y + 34,
      )?.key;
      if (!key) return;
      if (mac) {
        if (key === "Cancel") {
          this.macCode = undefined;
          this.keyboard = false;
        } else if (key === "Clear") this.macCode = "";
        else if (key === "⌫") this.macCode = code.slice(0, -1);
        else if (/^[a-z0-9]$/.test(key) && code.length < 5)
          this.macCode = code + key;
        this.invalidate();
        return true;
      }
      if (key === "Done") this.keyboard = false;
      else if (key === "Shift") this.shift = !this.shift;
      else if (key === "⌫")
        this.brief.value = Array.from(this.brief.value).slice(0, -1).join("");
      else this.brief.value += key === "Space" ? " " : key;
      this.message = "";
      this.invalidate();
    } else if (mac) {
      const link = macLink(code);
      if (link && y >= 240 && y <= 286 && x >= 32 && x <= 288) {
        this.macCode = undefined;
        this.keyboard = false;
        this.invalidate();
        this.connectMac(link);
      }
    } else if (y >= 235 && x > 228) void this.run();
    else if (y >= 235) {
      this.keyboard = !this.keyboard;
      this.invalidate();
    } else return false;
    return true;
  }
  frame(
    f: XRFrame,
    space: XRReferenceSpace,
    view: XRViewerPose,
    excluded?: XRInputSource,
  ) {
    const m = this.mesh;
    if (!this.placed) {
      const { position: p, orientation: q } = view.transform;
      const yaw = new T.Euler().setFromQuaternion(
        new T.Quaternion(q.x, q.y, q.z, q.w),
        "YXZ",
      ).y;
      m.position
        .set(0.35, -0.065, -0.54)
        .applyAxisAngle(new T.Vector3(0, 1, 0), yaw)
        .add(new T.Vector3(p.x, p.y, p.z));
      m.rotation.set(-0.08, yaw - 0.56, 0, "YXZ");
      this.placed = true;
    }
    this.cursor.visible = false;
    const consumed = new Set<XRInputSource>();
    for (const source of f.session.inputSources) {
      if (source === excluded) continue;
      const pose = f.getPose(source.targetRaySpace, space);
      if (!pose) continue;
      const joint = (name: XRHandJoint) => {
        const j = source.hand?.get(name);
        const p = j && f.getJointPose?.(j, space)?.transform.position;
        return p && new T.Vector3(p.x, p.y, p.z);
      };
      const thumb = joint("thumb-tip"),
        index = joint("index-finger-tip");
      const held = this.pressed.has(source);
      const down =
        thumb && index
          ? thumb.distanceTo(index) < (held ? 0.037 : 0.023)
          : !!source.gamepad?.buttons[0]?.pressed;
      if (!down) {
        this.pressed.delete(source);
        if (this.moving?.source === source) this.moving = undefined;
      } else this.pressed.add(source);
      const { position: p, orientation: q } = pose.transform;
      const ray = new T.Ray(
        new T.Vector3(p.x, p.y, p.z),
        new T.Vector3(0, 0, -1).applyQuaternion(
          new T.Quaternion(q.x, q.y, q.z, q.w),
        ),
      );
      if (this.moving?.source === source) {
        const { distance, offset } = this.moving;
        ray.at(distance, m.position).add(offset);
        consumed.add(source);
        continue;
      }
      const normal = new T.Vector3(0, 0, 1).applyQuaternion(m.quaternion);
      const hit = ray.intersectPlane(
        new T.Plane().setFromNormalAndCoplanarPoint(normal, m.position),
        new T.Vector3(),
      );
      if (!hit) continue;
      const local = m.worldToLocal(hit.clone());
      const x = 160 + 1000 * local.x,
        y = 160 - 1000 * local.y;
      const handle =
        !this.folded &&
        Math.abs(x - 160) <= 82 &&
        Math.abs(y - handleY(this.keyboard)) <= 17;
      if (
        !handle &&
        (this.folded
          ? Math.hypot(x - 160, y - 160) > 59
          : x < 0 || x > 320 || y < 0 || y > (this.keyboard ? 500 : 320))
      )
        continue;
      this.cursor.visible = true;
      this.cursor.position.copy(local);
      this.cursor.position.z = 0.002;
      if (!down) continue;
      consumed.add(source);
      if (!held && !this.moving && (handle || !this.tap(x, y))) {
        this.moving = {
          source,
          distance: ray.origin.distanceTo(hit),
          offset: m.position.clone().sub(hit),
        };
      }
    }
    for (const source of this.pressed)
      if (!Array.from(f.session.inputSources).includes(source)) {
        this.pressed.delete(source);
        if (this.moving?.source === source) this.moving = undefined;
      }
    return consumed;
  }
}
