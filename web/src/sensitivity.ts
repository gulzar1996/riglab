import * as T from "three";
import type { Library } from "./library.ts";
import { clamp } from "./motion.ts";

const key = "rig-sensitivity";
const halfTrack = 0.105;
const switchY = -0.078;
type Hover = number | string;

export function loadSensitivity() {
  try {
    const value = Number(localStorage.getItem(key));
    if (value >= 0.25 && value <= 2) return Math.round(value * 20) / 20;
  } catch {}
  return 1;
}

// Local coordinates are in metres, with the origin at the track centre.
export class Sensitivity {
  value = loadSensitivity();
  wasd = false;
  private pressingSwitch = false;
  private pressingButton = false;
  active?: XRInputSource;
  private triggers = new Set<XRInputSource>();
  private hover?: Hover;
  constructor(
    readonly mesh: T.Object3D,
    private draw: (
      value: number,
      active: boolean,
      wasd: boolean,
      hover?: Hover,
    ) => void,
    private library?: Library,
  ) {
    if (library)
      library.redraw = () =>
        this.draw(this.value, false, this.wasd, this.hover);
    draw(this.value, false, this.wasd);
  }
  private save(value: number) {
    this.value = value;
    try {
      localStorage.setItem(key, String(value));
    } catch {}
  }
  setFromPage(value: number) {
    this.save(value);
    this.draw(value, false, this.wasd);
  }
  setWASD(enabled: boolean) {
    if (this.wasd === enabled) return;
    this.wasd = enabled;
    this.draw(this.value, false, this.wasd);
  }
  clear() {
    this.active = undefined;
    this.pressingSwitch = false;
    this.triggers.clear();
    this.hover = undefined;
    this.draw(this.value, false, this.wasd);
  }
  frame(
    frame: XRFrame,
    space: XRReferenceSpace,
    used: Set<XRInputSource>,
    held: Set<XRInputSource>,
    moving: boolean,
  ) {
    const previous = this.active,
      before = this.value;
    let hover: Hover | undefined;
    const sources = frame.session.inputSources;
    if (previous && !Array.from(sources).includes(previous))
      this.active = undefined;
    const triggers = new Set<XRInputSource>();
    for (const source of sources) {
      const down =
        !source.hand && (source.gamepad?.buttons[0]?.value ?? 0) > 0.02;
      if (down) triggers.add(source);
      const dragging = this.active === source;
      if (
        !dragging &&
        (this.active || moving || used.has(source) || held.has(source))
      )
        continue;
      let hit: T.Vector3 | undefined;
      if (source.hand) {
        const joint = source.hand.get("index-finger-tip");
        const tip =
          joint && frame.getJointPose?.(joint, space)?.transform.position;
        if (tip) {
          const p = this.mesh.worldToLocal(new T.Vector3(tip.x, tip.y, tip.z));
          if (Math.abs(p.z) <= (dragging ? 0.04 : 0.012)) hit = p;
        }
      } else {
        const pose = frame.getPose(source.targetRaySpace, space)?.transform;
        if (pose) {
          const p = pose.position,
            q = pose.orientation;
          this.mesh.updateWorldMatrix(true, false);
          const ray = new T.Ray(
            new T.Vector3(p.x, p.y, p.z),
            new T.Vector3(0, 0, -1).applyQuaternion(
              new T.Quaternion(q.x, q.y, q.z, q.w),
            ),
          ).applyMatrix4(this.mesh.matrixWorld.clone().invert());
          if (ray.direction.z < -0.001 && ray.origin.z >= 0)
            hit = ray.at(-ray.origin.z / ray.direction.z, new T.Vector3());
        }
      }
      if (dragging) {
        used.add(source);
        if (this.pressingButton) {
          if (
            source.hand
              ? !hit || Math.abs(hit.x) > 0.19 || hit.y < -0.12 || hit.y > 0.04
              : !down
          )
            this.active = undefined;
          continue;
        }
        if (this.pressingSwitch) {
          if (
            source.hand
              ? !hit ||
                Math.abs(hit.y - switchY) > 0.04 ||
                Math.abs(hit.x) > 0.15
              : !down
          )
            this.active = undefined;
          continue;
        }
        if (source.hand ? !hit || Math.abs(hit.y) > 0.05 : !down) {
          this.active = undefined;
          continue;
        }
      } else {
        if (!hit) continue;
        const button = this.library?.hit(180 + 1000 * hit.x, 30 - 1000 * hit.y);
        if (button) {
          if (!source.hand && (!down || this.triggers.has(source))) {
            if (!down) hover = button.label;
            continue;
          }
          this.active = source;
          used.add(source);
          this.pressingButton = true;
          if (!button.disabled) button.run();
          continue;
        }
        if ((this.library && !this.library.settings) || Math.abs(hit.x) > 0.125)
          continue;
        this.pressingButton = false;
        const toggle = Math.abs(hit.y - switchY) <= 0.022;
        if (!toggle && Math.abs(hit.y) > 0.022) continue;
        if (!source.hand && (!down || this.triggers.has(source))) {
          if (!down) hover = toggle ? "switch" : Math.round(hit.x * 1000);
          continue;
        }
        this.active = source;
        used.add(source);
        this.pressingSwitch = toggle;
        if (toggle) {
          this.wasd = !this.wasd;
          continue;
        }
      }
      if (hit) {
        const step = Math.round((clamp(hit.x / halfTrack, 1) + 1) * 17.5);
        const next = (5 + step) / 20;
        if (next !== this.value) this.save(next);
      }
    }
    this.triggers = triggers;
    if (this.active) hover = undefined;
    if (
      before !== this.value ||
      previous !== this.active ||
      hover !== this.hover
    ) {
      this.hover = hover;
      this.draw(
        this.value,
        !!this.active && !this.pressingSwitch && !this.pressingButton,
        this.wasd,
        hover,
      );
    }
  }
}

export function createSensitivity(library: Library) {
  const input = document.querySelector<HTMLInputElement>("#sensitivity")!;
  const output =
    document.querySelector<HTMLOutputElement>("#sensitivity-value")!;
  const checkbox = document.querySelector<HTMLInputElement>("#wasd")!;
  const canvas = document.querySelector<HTMLCanvasElement>("#library-canvas")!;
  canvas.width = 1440;
  canvas.height = 560;
  const ctx = canvas.getContext("2d")!;
  ctx.scale(4, 4);
  const map = new T.CanvasTexture(canvas);
  map.colorSpace = T.SRGBColorSpace;
  map.generateMipmaps = false;
  map.minFilter = T.LinearFilter;
  const mesh = new T.Mesh(
    new T.PlaneGeometry(0.36, 0.14).translate(0, -0.04, 0),
    new T.MeshBasicMaterial({
      map,
      transparent: true,
      depthWrite: false,
      toneMapped: false,
    }),
  );
  mesh.visible = false;
  const control = new Sensitivity(
    mesh,
    (value, active, wasd, hover) => {
      checkbox.checked = wasd;
      if (input.valueAsNumber !== value) input.valueAsNumber = value;
      const label = value.toFixed(2) + "×";
      if (output.value !== label) output.value = label;
      ctx.clearRect(0, 0, 360, 140);
      library.draw(ctx, typeof hover === "string" ? hover : undefined);
      map.needsUpdate = true;
      if (!library.settings) return;
      ctx.save();
      ctx.translate(50, 0);
      ctx.beginPath();
      ctx.roundRect(5, 5, 250, 50, 25);
      ctx.fillStyle = active ? "rgba(110,116,124,.8)" : "rgba(80,85,92,.72)";
      ctx.fill();
      function dot(x: number, radius: number, color: string) {
        ctx.beginPath();
        ctx.arc(x, 30, radius, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
      }
      for (let i = 0; i <= 35; i++)
        dot(25 + 6 * i, i === 15 ? 2.3 : 1.35, "#ffffffde");
      dot(25 + 6 * (Math.round(value * 20) - 5), active ? 19 : 16, "white");
      if (typeof hover === "number") dot(130 + hover, 3.5, "#ff7030");
      ctx.fillStyle = "white";
      ctx.font = "600 12px sans-serif";
      ctx.textAlign = "center";
      ctx.shadowColor = "#000";
      ctx.shadowBlur = 10;
      ctx.fillText("Sensitivity   " + label, 130, 71);
      ctx.shadowBlur = 0;
      ctx.beginPath();
      ctx.roundRect(5, 84, 250, 48, 24);
      ctx.fillStyle = hover === "switch" ? "#666b73" : "rgba(80,85,92,.85)";
      ctx.fill();
      ctx.fillStyle = "white";
      ctx.font = "600 15px sans-serif";
      ctx.fillText("WASD override", 97, 113);
      ctx.beginPath();
      ctx.roundRect(184, 94, 54, 28, 14);
      ctx.fillStyle = wasd ? "#fa6028" : "#303238";
      ctx.fill();
      ctx.beginPath();
      ctx.arc(wasd ? 224 : 198, 108, 11, 0, Math.PI * 2);
      ctx.fillStyle = "white";
      ctx.fill();
      ctx.restore();
    },
    library,
  );
  checkbox.onchange = () => control.setWASD(checkbox.checked);
  input.oninput = () => control.setFromPage(input.valueAsNumber);
  return control;
}
