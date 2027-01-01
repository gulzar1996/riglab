import * as T from "three";
import { quest } from "./pad.ts";
import { build, type Design } from "./model.ts";

export type ControllerAction = (
  method: "POST" | "DELETE",
  body: string,
) => Promise<Response>;
export const labels = {
  stick: "Flight stick",
  arcade: "Arcade controller",
  wheel: "Racing wheel",
  handlebar: "Handlebars",
};
type Entry = {
  type: Design["type"];
  name: string;
  versions: number[];
  protected: boolean;
};
export type Catalog = {
  controllers: Entry[];
  generation: number;
  revision: number;
  status: string;
};
type Action = {
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
  run: () => void;
  disabled: boolean;
  selected: boolean;
};
const icons: Record<string, string> = {
  Settings:
    "M10 2h4l.6 3 2 .9 2.6-1.6 2 3.5-2.2 2v4.4l2.2 2-2 3.5-2.6-1.6-2 .9-.6 3h-4l-.6-3-2-.9-2.6 1.6-2-3.5 2.2-2V9.8l-2.2-2 2-3.5 2.6 1.6 2-.9Z M15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0",
  Controllers:
    "M7 6H17Q21 6 22 17Q22 21 16 16H8Q2 21 2 17Q3 6 7 6Z M6 11h4m-2 -2v4M15 12h.6M17 10h.6",
  "Delete controller": "M4 6H20M9 6V3H15V6M6 6L7 21H17L18 6M10 10V17M14 10V17",
  "Previous version": "M15 5L8 12L15 19",
  "Next version": "M9 5L16 12L9 19",
};
// Render each visible revision once, never a miniature scene per XR frame.
function thumbnail(
  renderer: T.WebGLRenderer,
  environment: T.Texture | null,
  design: Design,
) {
  const rig = build(design),
    scene = new T.Scene(),
    camera = new T.PerspectiveCamera(32, 1, 0.001, 10);
  const target = new T.WebGLRenderTarget(192, 192, {
    colorSpace: T.SRGBColorSpace,
    samples: 4,
  });
  const previous = renderer.getRenderTarget(),
    xr = renderer.xr.enabled;
  try {
    scene.environment = environment;
    scene.environmentIntensity = 0.55;
    const light = new T.DirectionalLight(0xfffaf0, 3);
    light.position.set(-2, 4, 3);
    scene.add(light, new T.HemisphereLight(0xffffff, 0x8995ac, 1.3), rig.model);
    const { center, radius } = rig.bounds.getBoundingSphere(new T.Sphere());
    camera.position
      .set(0.4, 0.42, 1)
      .normalize()
      .multiplyScalar(radius * 3.85)
      .add(center);
    camera.lookAt(center);
    renderer.xr.enabled = false;
    renderer.setRenderTarget(target);
    renderer.render(scene, camera);
    const pixels = new Uint8Array(192 * 192 * 4);
    renderer.readRenderTargetPixels(target, 0, 0, 192, 192, pixels);
    const image = document.createElement("canvas");
    // Crop the transparent padding so long handles and wide wheels both fit.
    let left = 192,
      top = 192,
      right = 0,
      bottom = 0;
    for (let i = 0; i < 192 * 192; i++) {
      if (pixels[4 * i + 3] < 32) continue;
      const x = i % 192,
        y = Math.floor(i / 192);
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
    if (right < left) throw Error("Empty thumbnail");
    image.width = right - left + 1;
    image.height = bottom - top + 1;
    image
      .getContext("2d")!
      .putImageData(
        new ImageData(new Uint8ClampedArray(pixels.buffer), 192, 192),
        -left,
        -top,
      );
    return image;
  } finally {
    renderer.setRenderTarget(previous);
    renderer.xr.enabled = xr;
    target.dispose();
    rig.dispose();
  }
}

export class Library {
  settings = false;
  private browsing = false;
  private picker = document.getElementById("library-picker")!;
  private list = document.getElementById("picker-list")!;
  private mode?: "controllers" | "versions";
  private container = document.getElementById("library")!;
  private confirm = false;
  private sending = false;
  private page = 0;
  private error = "";
  private state?: Catalog;
  private actions: Action[] = [];
  private images = new Map<number, HTMLCanvasElement | null>();
  private wanted: number[] = [];
  private loading = false;
  private buttons = document.getElementById("library-buttons")!;
  private panel = document.getElementById("sensitivity-control")!;
  redraw = () => {};
  constructor(
    private renderer: T.WebGLRenderer,
    private scene: T.Scene,
    private preview: (revision: number, model: Design) => void,
  ) {
    if (!quest) document.getElementById("monitor")!.before(this.panel);
    document.getElementById("pick-controllers")!.onclick = () =>
      this.openList("controllers");
    document.getElementById("pick-versions")!.onclick = () =>
      this.openList("versions");
    document.getElementById("close-picker")!.onclick = () => this.openList();
    document.addEventListener("pointerdown", (e) => {
      if (this.mode && !this.container.contains(e.target as Node))
        this.openList();
    });
    document.addEventListener("keydown", (e) => {
      if (this.mode && e.key === "Escape") this.openList();
    });
    const close = () => {
      this.mode = undefined;
      if (!quest) this.settings = false;
      this.browsing = false;
      this.redraw();
    };
    renderer.xr.addEventListener("sessionstart", close);
    renderer.xr.addEventListener("sessionend", close);
    let swiped = false;
    this.buttons.addEventListener(
      "click",
      (event) => {
        if (swiped && event.detail) event.stopPropagation();
      },
      true,
    );
    this.buttons.onpointerdown = (event) => {
      swiped = false;
      const label = (event.target as HTMLElement).getAttribute("aria-label");
      if (
        (event.target !== this.buttons &&
          label !== "Controller library" &&
          label !== "Version list") ||
        !event.isPrimary ||
        event.button !== 0
      )
        return;
      const bounds = this.buttons.getBoundingClientRect();
      const x = ((event.clientX - bounds.left) * 360) / bounds.width;
      const previous = this.actions.find((a) => a.label === "Previous version");
      if (!previous || renderer.xr.isPresenting) return;
      const target = x < previous.x ? " controller type" : " version";
      (event.target as HTMLElement).setPointerCapture(event.pointerId);
      this.buttons.onpointerup = (end) => {
        if (end.pointerId !== event.pointerId) return;
        this.buttons.onpointerup = null;
        const delta = end.clientX - event.clientX;
        if (Math.abs(delta) < 24) return;
        swiped = true;
        const direction = delta < 0 ? "Next" : "Previous";
        const step = this.actions.find((a) => a.label === direction + target);
        if (step && !step.disabled) step.run();
      };
    };
  }
  private openList(mode?: "controllers" | "versions") {
    const previous = this.mode;
    this.mode = mode;
    this.redraw();
    if (mode) {
      this.list
        .querySelector<HTMLButtonElement>('[aria-current="true"]')
        ?.focus({ preventScroll: true });
    } else if (previous) {
      const label =
        previous === "versions" ? "Version list" : "Controller library";
      this.buttons
        .querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)
        ?.focus({ preventScroll: true });
    }
  }
  private drawList(state: Catalog, active: Entry) {
    const versions = this.mode === "versions";
    const rows = versions
      ? active.versions
          .map((id, i) => ({
            id,
            name: "Version " + (i + 1),
            detail:
              i === active.versions.length - 1
                ? "Latest"
                : i === 0
                  ? "Original"
                  : "",
          }))
          .reverse()
      : state.controllers.map((c) => ({
          id: c === active ? state.revision : c.versions.at(-1)!,
          name: c.name,
          detail:
            c.versions.length +
            " version" +
            (c.versions.length === 1 ? "" : "s"),
        }));
    this.wanted = rows.map((r) => r.id);
    const key = JSON.stringify([
      this.mode,
      state.generation,
      state.revision,
      this.busy,
    ]);
    if (this.list.dataset.key !== key) {
      this.list.dataset.key = key;
      document
        .getElementById("pick-controllers")!
        .setAttribute("aria-pressed", String(!versions));
      document
        .getElementById("pick-versions")!
        .setAttribute("aria-pressed", String(versions));
      this.list.setAttribute(
        "aria-label",
        versions ? active.name + " versions" : "All controllers",
      );
      this.list.replaceChildren(
        ...rows.map(({ id, name, detail }) => {
          const button = document.createElement("button");
          button.type = "button";
          button.disabled = this.busy;
          button.setAttribute("aria-label", name);
          button.setAttribute("aria-current", String(id === state.revision));
          const image = document.createElement("span"),
            title = document.createElement("strong"),
            meta = document.createElement("small");
          title.textContent = name;
          meta.textContent = detail;
          button.append(image, title, meta);
          button.onclick = () => {
            this.openList();
            if (id !== state.revision) void this.change(id);
          };
          return button;
        }),
      );
      const current = this.list.querySelector<HTMLElement>(
        '[aria-current="true"]',
      );
      if (current)
        this.list.scrollTop =
          current.offsetTop -
          (this.list.clientHeight - current.offsetHeight) / 2;
    }
    rows.forEach(({ id }, i) => {
      const image = this.images.get(id);
      const slot = this.list.children[i].firstElementChild!;
      if (image && image.parentElement !== slot) slot.replaceChildren(image);
    });
    void this.load();
  }
  private submit?: ControllerAction;
  setControllerAction(submit?: ControllerAction) {
    this.submit = submit;
    this.confirm = false;
    this.redraw();
  }
  update(s: Catalog) {
    const changed = this.state?.generation !== s.generation;
    if (this.state?.status === "offline")
      for (const [id, image] of this.images) if (!image) this.images.delete(id);
    this.state = s;
    if (changed) {
      this.page = Math.floor(
        Math.max(
          0,
          s.controllers.findIndex((c) => c.versions.includes(s.revision)),
        ) / 4,
      );
      this.error = "";
    }
    if (changed || this.busy) this.confirm = false;
    this.redraw();
  }
  private get busy() {
    return (
      this.sending ||
      !this.state ||
      ["queued", "running", "validating", "offline"].includes(this.state.status)
    );
  }
  offline() {
    if (this.state) this.update({ ...this.state, status: "offline" });
  }
  private async change(revision: number, confirm?: string) {
    if (this.busy || !this.state || (confirm && !this.submit)) return;
    this.mode = undefined;
    this.sending = true;
    this.confirm = false;
    this.error = "";
    this.redraw();
    try {
      if (!this.submit) {
        const state = this.state;
        const response = await fetch("/api/controllers/" + revision, {
          signal: AbortSignal.timeout(10000),
        });
        if (!response.ok) throw Error();
        const { model } = await response.json();
        // An incoming shared selection takes precedence over a delayed preview.
        if (this.state === state && !this.submit) {
          this.update({ ...state, revision });
          this.preview(revision, model);
        }
        return;
      }
      const body = JSON.stringify({
        revision,
        generation: this.state!.generation,
        confirm,
      });
      const response = await this.submit(confirm ? "DELETE" : "POST", body);
      if (!response.ok)
        this.error =
          response.status === 409
            ? "Library changed · retry"
            : "Controller unavailable";
    } catch {
      this.error = "Connection lost";
    } finally {
      this.sending = false;
      this.redraw();
    }
  }
  private async load() {
    if (this.loading) return;
    this.loading = true;
    try {
      while (true) {
        const id = this.wanted.find((n) => !this.images.has(n));
        if (!id) break;
        try {
          const r = await fetch("/api/controllers/" + id);
          if (!r.ok) throw Error();
          const { model } = await r.json();
          if (this.wanted.includes(id))
            this.images.set(
              id,
              thumbnail(this.renderer, this.scene.environment, model),
            );
        } catch {
          this.images.set(id, null);
        }
        this.redraw();
      }
    } finally {
      this.loading = false;
    }
  }
  hit(x: number, y: number) {
    return this.actions.find(
      (a) => x >= a.x && x < a.x + a.w && y >= a.y && y < a.y + a.h,
    );
  }
  private syncButtons() {
    const focused = document.activeElement;
    const names = this.actions.map((a) => [
      a.label,
      a.x,
      a.y,
      a.w,
      a.h,
      a.disabled,
      a.selected,
    ]);
    const key = JSON.stringify(names);
    if (this.buttons.dataset.key === key) return;
    this.buttons.dataset.key = key;
    const index = Array.from(this.buttons.children).findIndex(
      (b) => b === focused,
    );
    this.buttons.replaceChildren(
      ...this.actions.map((a, i) => {
        const b = document.createElement("button");
        b.title = a.label;
        b.setAttribute("aria-label", a.label);
        b.setAttribute("aria-pressed", String(a.selected));
        b.disabled = a.disabled;
        Object.assign(b.style, {
          left: a.x / 3.6 + "%",
          top: a.y / 1.4 + "%",
          width: a.w / 3.6 + "%",
          height: a.h / 1.4 + "%",
        });
        b.onclick = () => this.actions[i].run();
        return b;
      }),
    );
    if (index >= 0) (this.buttons.children[index] as HTMLElement)?.focus();
  }
  draw(ctx: CanvasRenderingContext2D, hover?: string) {
    this.actions = [];
    const xr = this.renderer.xr.isPresenting;
    const showSettings = quest || xr;
    this.panel.hidden = quest && !this.settings;
    const state = this.state,
      active = state?.controllers.find((c) =>
        c.versions.includes(state.revision),
      );
    const toolbar = !this.settings && !this.confirm;
    if (!toolbar || xr || !active) this.mode = undefined;
    this.picker.hidden = !this.mode;
    this.container.classList.toggle("compact", toolbar && !this.browsing);
    this.wanted = [];
    if (this.mode && state && active) this.drawList(state, active);
    else if (this.list.childElementCount) {
      this.list.replaceChildren();
      delete this.list.dataset.key;
      this.images.clear();
    }
    const text = (
      label: string,
      x: number,
      y: number,
      size: number,
      width: number,
      color = "white",
    ) => {
      ctx.fillStyle = color;
      ctx.font = "600 " + size + "px system-ui";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(label, x, y, width);
    };
    const action = (
      label: string,
      x: number,
      y: number,
      w: number,
      h: number,
      run: () => void,
      disabled = false,
      selected = false,
      icon = icons[label],
    ) => {
      this.actions.push({ label, x, y, w, h, run, disabled, selected });
      ctx.save();
      ctx.globalAlpha = disabled ? 0.38 : 1;
      const inline = toolbar && y < 50;
      if (!inline || hover === label) {
        ctx.beginPath();
        ctx.roundRect(x + 2, y + 2, w - 4, h - 4, 5);
        ctx.fillStyle = inline
          ? "#eee"
          : hover === label
            ? "#515761"
            : selected
              ? "#363b43"
              : "#191c22";
        ctx.fill();
        if (!inline) {
          ctx.strokeStyle = selected ? "white" : "#555962";
          ctx.lineWidth = selected ? 1.8 : 0.8;
          ctx.stroke();
        }
      }
      if (icon) {
        ctx.translate(x + w / 2 - 10, y + h / 2 - 10);
        ctx.scale(0.84, 0.84);
        ctx.lineWidth = inline ? 1.6 : 1.8;
        ctx.lineJoin = "round";
        ctx.lineCap = "round";
        ctx.strokeStyle = inline ? "#111" : "white";
        ctx.stroke(new Path2D(icon));
      }
      ctx.restore();
    };
    ctx.save();
    if (toolbar) {
      ctx.fillStyle = "white";
      ctx.beginPath();
      ctx.roundRect(0, 0, 360, 52, 10);
      ctx.fill();
    }
    if (!toolbar || this.browsing) {
      ctx.fillStyle = "#101216f5";
      ctx.beginPath();
      const top = toolbar ? 52 : 0;
      ctx.roundRect(0, top, 360, 140 - top, 12);
      ctx.fill();
    }
    if (this.confirm && this.submit && active) {
      const question = "Delete " + active.name + "?";
      const detail =
        active.versions.length === 1
          ? "Remove this controller for everyone?"
          : "Remove all " + active.versions.length + " versions for everyone?";
      document.getElementById("library-title")!.textContent =
        question + " " + detail;
      text(question, 180, 25, 17, 332);
      text(detail, 180, 54, 13, 328, "#c7cbd4");
      action("Cancel", 15, 79, 158, 49, () => {
        this.confirm = false;
        this.redraw();
      });
      action("Delete", 187, 79, 158, 49, () =>
        this.change(state!.revision, active.name),
      );
      text("Cancel", 94, 104, 15, 140);
      text("Delete", 266, 104, 15, 140, "#ff986e");
    } else {
      if (showSettings)
        action(
          this.settings ? "Controllers" : "Settings",
          310,
          5,
          45,
          43,
          () => {
            this.browsing = false;
            this.settings = !this.settings;
            this.redraw();
          },
        );
      if (this.settings) {
        document.getElementById("library-title")!.textContent = "Settings";
      } else {
        const versions = active?.versions ?? [],
          i = versions.indexOf(state?.revision ?? 0);
        const step = (d: number) =>
          this.change(versions[(i + d + versions.length) % versions.length]);
        const canDelete = !!this.submit && active && !active.protected;
        const arrow = !xr && (showSettings || canDelete) ? 32 : 42;
        const right = showSettings ? 306 : 358;
        const nextX = right - (canDelete ? 44 : 0) - arrow;
        const prevX = xr ? 2 : nextX - 64 - arrow;
        const nameX = xr ? 44 : arrow;
        const nameEnd = xr ? nextX - 64 : prevX - arrow;
        const types = new Map<Entry["type"], number>();
        for (const c of state?.controllers ?? []) {
          const latest = c.versions.at(-1)!;
          types.set(c.type, Math.max(types.get(c.type) ?? 0, latest));
        }
        const keys = [...types.keys()];
        const stepType = (d: number) => {
          if (!active || keys.length < 2) return;
          const index =
            (keys.indexOf(active.type) + d + keys.length) % keys.length;
          void this.change(types.get(keys[index])!);
        };
        for (const d of [-1, 1]) {
          const direction = d < 0 ? "Previous" : "Next";
          const version = direction + " version";
          if (!xr)
            action(
              direction + " controller type",
              d < 0 ? 0 : nameEnd,
              5,
              arrow,
              43,
              () => stepType(d),
              this.busy || keys.length < 2,
              false,
              icons[version],
            );
          action(
            version,
            d < 0 ? prevX : nextX,
            5,
            arrow,
            43,
            () => step(d),
            this.busy || versions.length < 2,
          );
        }
        if (canDelete)
          action(
            "Delete controller",
            right - 42,
            5,
            43,
            43,
            () => {
              this.browsing = false;
              this.confirm = true;
              this.redraw();
            },
            this.busy,
          );
        const title = this.error || active?.name || "Controllers";

        const subtitle =
          state?.status === "offline"
            ? "Offline"
            : this.busy
              ? "Updating…"
              : "V" + (i + 1) + " / " + versions.length;
        if (xr || active)
          action(
            "Controller library",
            nameX,
            5,
            xr ? nextX - nameX : nameEnd - nameX,
            43,
            () => {
              if (!xr)
                return this.openList(
                  this.mode === "controllers" ? undefined : "controllers",
                );
              this.browsing = !this.browsing;
              this.redraw();
            },
            !active,
            xr ? this.browsing : this.mode === "controllers",
            "",
          );
        if (!xr && active)
          action(
            "Version list",
            nextX - 64,
            5,
            64,
            43,
            () =>
              this.openList(this.mode === "versions" ? undefined : "versions"),
            false,
            this.mode === "versions",
            "",
          );
        ctx.save();
        ctx.font = '16px "Helvetica Neue", Arial, sans-serif';
        ctx.letterSpacing = "-0.55px";
        ctx.textBaseline = "middle";
        ctx.fillStyle = "#111";
        ctx.textAlign = "center";
        // Canvas maxWidth squeezes glyphs horizontally. Fit the title uniformly.
        const fit = Math.min(
          1,
          (nameEnd - nameX - (xr ? 4 : 20)) / ctx.measureText(title).width,
        );
        ctx.save();
        ctx.translate((nameX + nameEnd) / 2 - (xr ? 0 : 7), 27);
        ctx.scale(fit, fit);
        ctx.fillText(title, 0, 0);
        ctx.restore();
        ctx.fillText(subtitle, nextX - (xr ? 32 : 39), 27, xr ? 62 : 48);
        if (!xr && active) {
          ctx.strokeStyle = "#555";
          ctx.lineWidth = 1.5;
          for (const [x, open] of [
            [nameEnd - 10, this.mode === "controllers"],
            [nextX - 8, this.mode === "versions"],
          ] as const) {
            const dy = open ? 2 : -2;
            ctx.beginPath();
            ctx.moveTo(x - 4, 27 + dy);
            ctx.lineTo(x, 27 - dy);
            ctx.lineTo(x + 4, 27 + dy);
            ctx.stroke();
          }
        }
        ctx.fillStyle = "#dedede";
        ctx.fillRect(xr ? nameEnd : prevX, 17, 0.8, 18);
        if (showSettings || canDelete)
          ctx.fillRect(nextX + arrow + 1, 17, 0.8, 18);
        ctx.restore();
        document.getElementById("library-title")!.textContent =
          (active ? labels[active.type] : title) + " " + subtitle;
        if (this.browsing) {
          const all = state?.controllers ?? [],
            pages = Math.ceil(all.length / 4);
          const entries = all.slice(4 * this.page, 4 * this.page + 4);
          const edge = pages > 1 ? 42 : 6,
            w = Math.min(105, (360 - 2 * edge) / entries.length);
          if (pages > 1) {
            for (const d of [-1, 1])
              action(
                d < 0 ? "Previous page" : "Next page",
                d < 0 ? 3 : 317,
                51,
                40,
                82,
                () => {
                  this.page = (this.page + d + pages) % pages;
                  this.redraw();
                },
                false,
                false,
                icons[d < 0 ? "Previous version" : "Next version"],
              );
          }
          entries.forEach((c, j) => {
            const selected = c === active,
              latest = c.versions.at(-1)!,
              id = selected ? state!.revision : latest;
            const x = 180 + (j - entries.length / 2) * w;
            action(
              c.name,
              x,
              51,
              w,
              82,
              () => {
                this.browsing = false;
                if (latest !== state!.revision) void this.change(latest);
                else this.redraw();
              },
              this.busy,
              selected,
              "",
            );
            this.wanted.push(id);
            const image = this.images.get(id);
            if (image) {
              ctx.save();
              ctx.translate(x + w / 2, 84);
              ctx.scale(1, -1);
              const scale = Math.min((w - 16) / image.width, 51 / image.height);
              ctx.scale(scale, scale);
              ctx.drawImage(image, -image.width / 2, -image.height / 2);
              ctx.restore();
            } else
              text(
                this.images.has(id) ? "—" : "···",
                x + w / 2,
                83,
                15,
                w - 10,
              );
            text(
              c.name,
              x + w / 2,
              121,
              10,
              w - 10,
              selected ? "white" : "#c3c6cd",
            );
          });
          for (const id of this.images.keys())
            if (this.images.size > 12 && !this.wanted.includes(id))
              this.images.delete(id);
          void this.load();
        }
      }
    }
    ctx.restore();
    this.syncButtons();
  }
}
