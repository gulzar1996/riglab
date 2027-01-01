import { quest } from "./pad.ts";
import type { ControllerAction } from "./library.ts";
import * as T from "three";
import { connectionLabels, makeBot, type Action } from "./panel-art.ts";
import {
  BrowserSpeech,
  RecordedSpeech,
  type SpeechProvider,
} from "./speech.ts";
const $ = <E extends HTMLElement = HTMLElement>(id: string) =>
  document.getElementById(id) as E;
const secure = window.isSecureContext;
const talkHint = [
  "talk to and describe",
  "a game controller",
  "you want to build",
];
const labels: Record<string, string> = {
  ...connectionLabels,
  queued: "AGENT ACTIVE",
  running: "AGENT ACTIVE",
  reading: "READING DESIGN",
  editing: "UPDATING RIG",
  working: "WORKING",
  validating: "VALIDATING",
  completed: "BUILD COMPLETE",
  failed: "BUILD FAILED",
};
type Snapshot = {
  status: string;
  revision: number;
  draft: number;
  activity?: string;
  reading?: string;
  change?: { file: string; added: number; removed: number; lines: string[] };
  startedAt?: number;
  taskId?: string;
};
type Source = XRInputSource | number | "keyboard";
const focusActions = new Map<string, Action>([
  ["run", "build"],
  ["confirm", "confirm"],
  ["discard", "discard"],
  ["page", "page"],
]);
const V = T.Vector3;
export class Designer {
  private bot = makeBot();
  private access = $<HTMLDialogElement>("access");
  private token = "";
  private message = "";
  private listening = 0;
  private pending = false;
  private snapshot: Snapshot = { status: "offline", revision: 0, draft: 0 };
  private history: string[] = [];
  private changed = 0;
  private diffStarted = 0;
  private xr = false;
  private placed = false;
  private hover?: Action;
  private pressed?: Action;
  private prompt = "";
  private pages: string[][] = [];
  private page = 0;
  private generation = 0;
  private transcribing = false;
  private browserSpeech = new BrowserSpeech();
  private speech: SpeechProvider = this.browserSpeech;
  private held?: Source;
  private drag?: { source: Source; distance: number; offset: T.Vector3 };
  private captured = new Set<XRInputSource>();
  private down = new Set<XRInputSource>();
  private touching?: XRInputSource;
  private pos?: T.Vector2;
  private pixel = 1;
  private get busy() {
    return ["queued", "running", "validating"].includes(this.snapshot.status);
  }
  constructor(
    scene: T.Scene,
    private camera: T.PerspectiveCamera,
    private accessChanged: (submit?: ControllerAction) => void,
  ) {
    this.bot.root.visible = !quest;
    scene.add(this.bot.root);
    const intro = $("intro");
    new ResizeObserver(() => {
      this.introBottom = intro.offsetTop + intro.offsetHeight;
    }).observe(intro);
    this.layout();
    const canvas = $("view").querySelector("canvas")!;
    const ray = new T.Raycaster();
    const aim = (e: PointerEvent) => {
      ray.setFromCamera(
        new T.Vector2(
          (e.clientX / innerWidth) * 2 - 1,
          1 - (e.clientY / innerHeight) * 2,
        ),
        camera,
      );
      return this.hit(ray.ray);
    };
    canvas.addEventListener(
      "pointerdown",
      (e) => {
        if (this.xr || e.button !== 0) return;
        const hit = aim(e);
        if (!hit) return;
        e.stopImmediatePropagation();
        canvas.setPointerCapture(e.pointerId);
        if (this.held !== undefined || this.drag) return;
        if (hit.action) this.press(e.pointerId, hit.action);
        else
          this.drag = {
            source: e.pointerId,
            distance: 0,
            offset: new V(
              this.center.x - e.clientX,
              this.center.y - e.clientY,
              0,
            ),
          };
      },
      true,
    );
    canvas.addEventListener(
      "pointermove",
      (e) => {
        if (this.xr) return;
        if (this.drag?.source === e.pointerId) {
          this.pos = new T.Vector2(
            e.clientX + this.drag.offset.x,
            e.clientY + this.drag.offset.y,
          );
          this.layout();
        }
        this.hover = aim(e)?.action;
        canvas.style.cursor = this.hover ? "pointer" : "";
      },
      true,
    );
    canvas.addEventListener("pointerleave", () => (this.hover = undefined));
    const run = $("run");
    run.onpointerdown = (e) => {
      if (this.xr || e.button !== 0 || !e.isPrimary) return;
      run.setPointerCapture(e.pointerId);
      this.press(e.pointerId);
    };
    run.oncontextmenu = (e) => e.preventDefault();
    for (const target of [canvas, run]) {
      target.addEventListener("pointerup", (e) =>
        this.release((e as PointerEvent).pointerId),
      );
      for (const event of ["pointercancel", "lostpointercapture"])
        target.addEventListener(event, (e) => {
          const id = (e as PointerEvent).pointerId;
          if (this.held === id || this.drag?.source === id) this.cancel();
        });
    }
    canvas.addEventListener(
      "dblclick",
      (e) => {
        if (aim(e as PointerEvent)) e.stopImmediatePropagation();
      },
      true,
    );
    for (const action of ["confirm", "discard", "page"] as const) {
      $(action).onclick = () => {
        this.press("keyboard", action);
        this.release("keyboard");
      };
    }
    run.onkeydown = (e) => {
      if ([" ", "Enter"].includes(e.key)) {
        e.preventDefault();
        if (!e.repeat) this.press("keyboard");
      }
    };
    run.onkeyup = (e) => {
      if ([" ", "Enter"].includes(e.key)) this.release("keyboard");
    };
    run.onblur = () => {
      if (this.held === "keyboard") this.cancel();
    };
    window.addEventListener("blur", () => this.cancel());
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) this.cancel();
    });
    $("owner").onclick = () => this.owner();
  }
  async unlock(token: string) {
    if (!secure) {
      this.showAccess("Use HTTPS or localhost.");
      return;
    }
    try {
      const res = await this.request("/api/owner/check", token);
      if (res.status !== 204) {
        this.showAccess(
          res.status === 401
            ? "Token rejected. Check the token for this server."
            : `Owner check failed (HTTP ${res.status}).`,
        );
        return;
      }
      this.message = "";
      this.token = token;
      this.speech =
        res.headers.get("X-Rig-Voice") === "deepgram"
          ? new RecordedSpeech(token)
          : this.browserSpeech;
      this.access.close();
      this.invalidate();
    } catch {
      this.showAccess("Could not reach the server. Check your connection.");
    }
  }
  private showAccess(error = "") {
    this.access.querySelector("[role=alert]")!.textContent = error;
    if (!this.access.open) this.access.showModal();
  }
  private request(path: string, token: string, body?: string, method = "POST") {
    return fetch(path, {
      method,
      redirect: "error",
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
      body,
      signal: AbortSignal.timeout(10000),
    });
  }
  private owner() {
    if (this.token) {
      this.cancel();
      this.token = "";
      this.message = "";
      this.invalidate();
      return;
    }
    if (!secure || this.xr) {
      this.message = !secure
        ? "Use HTTPS or localhost"
        : "Unlock before entering MR";
      this.invalidate();
      return;
    }

    this.showAccess();
  }
  private async changeController(method: "POST" | "DELETE", body: string) {
    const token = this.token;
    if (!token) throw new Error("Owner access required");
    const response = await this.request(
      "/api/controllers",
      token,
      body,
      method,
    );
    if (response.status === 401 && this.token === token) {
      this.token = "";
      this.invalidate();
    }
    return response;
  }
  private invalidate() {
    this.accessChanged(
      this.token
        ? (method, body) => this.changeController(method, body)
        : undefined,
    );
    if (!this.token) this.speech = this.browserSpeech;
    $("owner").setAttribute(
      "aria-label",
      this.token ? "Lock designer" : "Access",
    );
    $("owner").classList.toggle("unlocked", !!this.token);
    $("quest-owner").textContent = this.token
      ? "Lock designer"
      : "Designer access";
  }
  private review(prompt: string) {
    this.prompt = prompt;
    this.hover = undefined;
    $("progress").textContent = prompt;
    this.page = 0;
    this.pages = [];
    if (prompt) {
      const { columns, rows } = this.bot.display;
      let line = "";
      const lines: string[] = [];
      for (const word of prompt.split(/\s+/)) {
        if (line && line.length + word.length + 1 > columns) {
          lines.push(line);
          line = "";
        }
        if (line) line += " ";
        for (const letter of word) {
          if (line.length + letter.length > columns) {
            lines.push(line);
            line = "";
          }
          line += letter;
        }
      }
      lines.push(line);
      for (let i = 0; i < lines.length; i += rows)
        this.pages.push(lines.slice(i, i + rows));
    }
    const focused = document.activeElement?.id;
    this.bot.review(!!prompt);
    $("run").hidden = !!prompt;
    $("confirm").hidden = $("discard").hidden = !prompt;
    $("page").hidden = this.pages.length < 2;
    if (focused === "run" && prompt) $("confirm").focus();
    if (!prompt && ["confirm", "discard", "page"].includes(focused || ""))
      $("run").focus();
  }
  private press(source: Source, action: Action = "build") {
    if (
      this.held !== undefined ||
      this.drag ||
      this.pending ||
      this.transcribing ||
      this.snapshot.status === "offline"
    )
      return;
    if (this.prompt ? action === "build" : action !== "build") return;
    this.message = "";
    if (!this.token) {
      this.owner();
      return;
    }
    if (action === "build" && !this.speech.available()) {
      this.message = "VOICE UNAVAILABLE";
      return;
    }
    this.held = source;
    this.pressed = action;
    if (action !== "build") return;
    this.speech.start(
      (error) => {
        this.message = error;
        this.listening = 0;
        this.held = undefined;
        this.pressed = undefined;
        if (error === "UNLOCK FIRST") {
          this.token = "";
          this.invalidate();
        }
      },
      () => {
        this.listening = performance.now();
      },
    );
  }
  cancel() {
    this.generation++;
    this.drag = undefined;
    this.held = undefined;
    this.pressed = undefined;
    this.touching = undefined;
    this.listening = 0;
    this.transcribing = false;
    this.speech.cancel();
    if (this.prompt) this.review("");
  }
  private release(source: Source) {
    if (this.drag?.source === source) this.drag = undefined;
    if (this.held !== source) return;
    const action = this.pressed;
    this.held = undefined;
    this.pressed = undefined;
    if (action === "page") {
      this.page = (this.page + 1) % this.pages.length;
      return;
    }
    if (action === "confirm" || action === "discard") {
      const prompt = this.prompt;
      this.review("");
      if (action === "confirm" && prompt) void this.submit(prompt);
      return;
    }
    if (!this.listening) {
      this.speech.cancel();
      this.message = "HOLD AGAIN";
      return;
    }
    this.listening = 0;
    void this.transcribe();
  }
  private async transcribe() {
    const generation = ++this.generation;
    this.transcribing = true;
    try {
      const prompt = (await this.speech.stop()).trim();
      if (generation !== this.generation) return;
      if (!prompt) this.message ||= "NO SPEECH";
      else if (new TextEncoder().encode(prompt).length > 4096)
        this.message = "BRIEF TOO LONG";
      else this.review(prompt);
    } catch {
      if (generation === this.generation) this.message = "VOICE ERROR";
    } finally {
      if (generation === this.generation) this.transcribing = false;
    }
  }
  private async submit(prompt: string) {
    this.pending = true;
    try {
      const res = await this.request(
        "/api/tasks",
        this.token,
        JSON.stringify({ prompt }),
      );
      if (res.status === 401) {
        this.token = "";
        this.invalidate();
        this.message = "UNLOCK FIRST";
      } else if (res.status !== 202) {
        if (
          res.status === 429 &&
          this.token &&
          this.snapshot.status !== "offline"
        ) {
          this.review(prompt);
          this.message = "TRY AGAIN LATER";
        } else this.message = "SEND FAILED";
      }
    } catch {
      this.message = "CHECK NETWORK";
    } finally {
      this.pending = false;
    }
  }
  update(s: Snapshot) {
    if (s.taskId !== this.snapshot.taskId) this.history = [];
    if (s.status !== this.snapshot.status) this.changed = performance.now();
    if (
      s.change &&
      (s.taskId !== this.snapshot.taskId ||
        s.draft !== this.snapshot.draft ||
        s.status !== this.snapshot.status)
    )
      this.diffStarted = performance.now();
    const previousRevision = this.snapshot.revision;
    this.snapshot = s;
    this.message = "";
    if (
      s.status === "offline" ||
      (s.status === "idle" &&
        (this.prompt || this.transcribing || this.pressed === "build") &&
        s.revision !== previousRevision)
    )
      this.cancel();
    const step =
      s.status === "running"
        ? labels[s.activity || ""] ||
          (s.draft ? "DRAFT " + s.draft : labels.running)
        : labels[s.status];
    if (step && this.history.at(-1) !== step)
      this.history = [...this.history.slice(-2), step];
  }
  private flight?: Animation;
  enterAfter(preview: Animation) {
    // Use the preview's animation timeline as a clock for the 3D transform.
    this.flight = $("view").animate([], {
      id: "designer-in",
      delay: Number(preview.effect!.getComputedTiming().endTime),
      duration: 1100,
      fill: "backwards",
    });
    this.layout();
  }
  private introBottom = 0;
  private center = new T.Vector2();
  private layout() {
    const root = this.bot.root;
    const portrait = innerWidth < 751 && innerHeight > innerWidth;
    const shortLandscape = innerHeight < 600 && innerWidth > innerHeight;
    const height = portrait
      ? Math.min(innerHeight * 0.29, innerWidth * 0.61)
      : shortLandscape
        ? Math.min(innerHeight * 0.64, innerWidth * 0.33)
        : Math.min(
            Math.max(235, innerWidth * 0.23),
            440,
            innerHeight * 0.47,
            innerWidth * 0.48,
          );
    // Keep the text readable and let the larger robot extend over the model.
    const defaultY = portrait
      ? this.introBottom + 8 + height / 2
      : innerHeight * (shortLandscape ? 0.66 : 0.56);
    // The terminal extends farther right than the balloon and rotor extend left.
    const right = height * 0.925;
    let x = T.MathUtils.clamp(
      this.pos?.x ?? innerWidth - right - 12,
      height * 0.41,
      innerWidth - right,
    );
    let y = T.MathUtils.clamp(
      this.pos?.y ?? defaultY,
      height * 0.55,
      innerHeight - height * 0.54,
    );
    const progress = this.flight?.effect?.getComputedTiming().progress ?? 1;
    if (progress === 1) this.flight = undefined;
    // Sweep in from beyond the right edge, dip, then climb and brake.
    const remaining = (1 - progress) ** 1.6;
    x += (innerWidth + height * 0.43 - x) * remaining ** 1.4;
    y += height * remaining * (0.23 + 1.25 * (1 - remaining));
    this.center.set(x, y);
    const z = 0.09;
    this.pixel =
      (2 * z * Math.tan((this.camera.fov * Math.PI) / 360)) / innerHeight;
    root.position
      .copy(this.camera.position)
      .add(
        new V(
          (x - innerWidth / 2) * this.pixel,
          (innerHeight / 2 - y) * this.pixel,
          -z,
        ),
      );
    root.scale.setScalar((this.pixel * height) / 400);
    // Tilt toward the camera above center so the rotor stays visible in portrait.
    const pitch = Math.atan2((innerHeight / 2 - y) * this.pixel, z);
    root.rotation.set(
      Math.max(-0.06, pitch),
      -0.12,
      -0.1 * Math.sin(progress * Math.PI),
    );
  }
  private buildLines(time: string) {
    const { change, reading, status } = this.snapshot;
    const complete = status === "completed";
    const age = performance.now() - this.diffStarted;
    if (reading && !this.message) return ["READING", reading, time];
    if (change && !this.message && (!complete || age < 10000)) {
      const size = this.bot.display.rows - 2;
      const pages = Math.ceil(change.lines.length / size);
      const page = Math.floor(age / 3000) % pages;
      const header = complete ? labels.completed : time;
      const counts = `+${change.added} -${change.removed}`;
      return [
        `${change.file}  ${header}`,
        pages > 1 ? `${counts}  ${page + 1}/${pages}` : counts,
        ...change.lines.slice(page * size, (page + 1) * size),
      ];
    }
    if (this.busy) return [...this.history.slice(-2), time, this.message];
    const action =
      this.message ||
      (this.token && !this.speech.available() ? "VOICE UNAVAILABLE" : "");
    return [
      labels[status],
      ...(status === "failed" ? ["RIG RESTORED"] : []),
      ...(action ? ["", "", action] : talkHint),
    ];
  }
  draw(ms: number) {
    if (!this.xr && quest) return;
    if (!this.xr) this.layout();
    const s = this.snapshot;
    const seconds = Math.max(
      0,
      Math.floor(
        (this.listening
          ? ms - this.listening
          : Date.now() - (s.startedAt || Date.now())) / 1000,
      ),
    );
    const time = [Math.floor(seconds / 60), seconds % 60]
      .map((n) => String(n).padStart(2, "0"))
      .join(":");
    const lines = this.prompt
      ? [
          this.message === "TRY AGAIN LATER"
            ? this.message
            : this.pages.length > 1
              ? `TAP ${this.page + 1}/${this.pages.length}`
              : "REVIEW",
          ...this.pages[this.page],
        ]
      : this.transcribing
        ? ["TRANSCRIBING…"]
        : this.pressed === "build" && !this.listening
          ? ["OPENING MIC…"]
          : this.listening
            ? ["> LISTENING", this.speech.wave(ms), time, "RELEASE TO REVIEW"]
            : this.pending
              ? ["SENDING…"]
              : s.status === "offline"
                ? [labels.offline]
                : this.buildLines(time);
    const progress =
      this.prompt ||
      (this.listening ? "Listening. Release to review." : lines.join(" "));
    if ($("progress").textContent !== progress)
      $("progress").textContent = progress;
    $("run").classList.toggle("held", this.pressed === "build");
    this.bot.animate(
      ms,
      lines,
      this.hover || focusActions.get(document.activeElement?.id ?? ""),
      this.pressed,
      this.busy || this.transcribing || this.pending,
      s.status,
      ms - this.changed,
    );
  }
  session(active: boolean) {
    this.flight?.cancel();
    this.flight = undefined;
    this.cancel();
    this.xr = active;
    this.bot.setXR(active);
    this.placed = false;
    this.hover = undefined;
    this.down.clear();
    this.captured.clear();
    this.bot.cursor.visible = false;
    this.bot.root.visible = !active && !quest;
  }
  private key(x: number): Action | undefined {
    if (!this.prompt) return "build";
    if (Math.abs(x) < 5) return;
    return x < 0 ? "confirm" : "discard";
  }
  private hit(ray: T.Ray) {
    if (!this.bot.root.visible || this.flight) return;
    this.bot.root.updateWorldMatrix(true, true);
    const rc = new T.Raycaster(ray.origin, ray.direction);
    const h = rc.intersectObject(this.bot.body)[0];
    if (!h) return;
    const { cap, screen } = this.bot;
    const action =
      h.object === screen && this.pages.length > 1
        ? ("page" as const)
        : h.object.parent === cap || h.object.parent?.parent === cap
          ? this.key(cap.worldToLocal(h.point.clone()).x)
          : undefined;
    return { point: h.point, action };
  }
  frame(
    f: XRFrame,
    space: XRReferenceSpace,
    view: XRViewerPose,
    excluded: XRInputSource | undefined,
    grips: Set<XRInputSource>,
  ) {
    const { root, cap, cursor } = this.bot;
    if (!this.placed) {
      const { position: p, orientation: q } = view.transform;
      const yaw = new T.Euler().setFromQuaternion(
        new T.Quaternion(q.x, q.y, q.z, q.w),
        "YXZ",
      ).y;
      root.position
        .set(0.4, -0.055, -0.72)
        .applyAxisAngle(new V(0, 1, 0), yaw)
        .add(new V(p.x, p.y, p.z));
      root.rotation.set(-0.08, yaw - 0.51, 0, "YXZ");
      root.scale.setScalar(0.001);
      root.visible = true;
      this.placed = true;
    }
    cursor.visible = false;
    this.hover = undefined;
    const used = new Set<XRInputSource>(),
      sources = Array.from(f.session.inputSources);
    for (const s of this.down)
      if (!sources.includes(s)) {
        this.down.delete(s);
        this.captured.delete(s);
        if (this.held === s || this.drag?.source === s) this.cancel();
      }
    for (const s of sources) {
      if (s === excluded || grips.has(s)) continue;
      const pose = f.getPose(s.targetRaySpace, space)?.transform;
      const joint = (key: XRHandJoint) => {
        const j = s.hand?.get(key),
          p = j && f.getJointPose?.(j, space)?.transform.position;
        return p && new V(p.x, p.y, p.z);
      };
      const thumb = joint("thumb-tip"),
        index = joint("index-finger-tip");
      if (!pose || (s.hand && (!thumb || !index))) {
        if (this.held === s || this.drag?.source === s) {
          used.add(s);
          this.cancel();
        }
        continue;
      }
      const { position: p, orientation: q } = pose;
      const ray = new T.Ray(
        new V(p.x, p.y, p.z),
        new V(0, 0, -1).applyQuaternion(new T.Quaternion(q.x, q.y, q.z, q.w)),
      );
      const was = this.down.has(s);
      const tip = index && cap.worldToLocal(index.clone());
      const screenTip =
        index &&
        this.pages.length > 1 &&
        this.bot.screen.worldToLocal(index.clone());
      const pageTouch =
        screenTip &&
        Math.abs(screenTip.x) < 57 &&
        Math.abs(screenTip.y) < 43 &&
        screenTip.z > -20 &&
        screenTip.z < (this.touching === s ? 35 : 8);
      const touch =
        pageTouch ||
        (tip &&
          Math.abs(tip.x) < 86 &&
          Math.abs(tip.y) < 48 &&
          tip.z > (this.touching === s ? -60 : 15) &&
          tip.z < (this.touching === s ? 70 : 40));
      const pressed =
        this.touching === s
          ? touch
          : touch ||
            (thumb && index
              ? thumb.distanceTo(index) < (was ? 0.037 : 0.023)
              : s.gamepad?.buttons[0]?.pressed);
      if (!pressed) {
        this.down.delete(s);
        this.captured.delete(s);
        if (this.touching === s) this.touching = undefined;
        this.release(s);
      } else {
        this.down.add(s);
        if (this.drag?.source === s) {
          ray.at(this.drag.distance, root.position).add(this.drag.offset);
          used.add(s);
          continue;
        }
        if (this.captured.has(s)) {
          used.add(s);
          continue;
        }
      }
      const hit = touch
        ? {
            action: pageTouch ? ("page" as const) : this.key(tip!.x),
            point: index!,
          }
        : this.hit(ray);
      if (!hit) continue;
      cursor.visible = true;
      cursor.position.copy(root.worldToLocal(hit.point.clone()));
      this.hover ||= hit.action;
      if (!pressed) continue;
      used.add(s);
      if (was || this.drag || this.held !== undefined) continue;
      this.captured.add(s);
      if (hit.action) {
        this.press(s, hit.action);
        if (touch && this.held === s) this.touching = s;
      } else
        this.drag = {
          source: s,
          distance: ray.origin.distanceTo(hit.point),
          offset: root.position.clone().sub(hit.point),
        };
    }
    return used;
  }
}
