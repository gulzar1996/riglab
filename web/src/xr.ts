import * as T from "three";
import type { Sensitivity } from "./sensitivity.ts";
import { delta } from "./motion.ts";
import type { Rig, Control } from "./model.ts";

const V = T.Vector3,
  Q = T.Quaternion;
type Saved = { position: number[]; rotation: number[] };
type Sample = { p: T.Vector3; q: T.Quaternion; down: boolean };
type Move = Sample & {
  source: XRInputSource;
  start: T.Vector3;
  rotation: T.Quaternion;
};
function vec(v: DOMPointReadOnly) {
  return new V(v.x, v.y, v.z);
}
function quat(v: DOMPointReadOnly) {
  return new Q(v.x, v.y, v.z, v.w);
}
const key = "rig-anchor";
function local(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function saveLocal(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export class Placement {
  saved?: Saved;
  anchor?: XRAnchor;
  generation = 0;
  initialized = false;
  saving = Promise.resolve();
  constructor(private root: T.Group) {}
  async load() {
    try {
      this.saved = await (
        await fetch("/api/placement", { signal: AbortSignal.timeout(3500) })
      ).json();
    } catch {}
    const cached = local("rig-pose");
    if (cached)
      try {
        this.saved = JSON.parse(cached);
      } catch {}
  }
  async forget() {
    this.saved = undefined;
    saveLocal("rig-pose", "");
    const old = local(key);
    if (old) saveLocal("rig-forgotten", old);
    saveLocal(key, "");
    await this.saving;
    await fetch("/api/placement", { method: "DELETE" }).catch(console.warn);
  }
  reset() {
    this.initialized = false;
    this.generation++;
    this.anchor = undefined;
  }
  private origin(view: XRViewerPose) {
    const { position, orientation } = view.transform;
    const e = new T.Euler().setFromQuaternion(quat(orientation), "YXZ");
    return {
      p: vec(position),
      q: new Q().setFromAxisAngle(new V(0, 1, 0), e.y),
    };
  }
  update(frame: XRFrame, space: XRReferenceSpace, view: XRViewerPose) {
    if (!this.initialized) {
      this.initialized = true;
      const { p, q } = this.origin(view);
      const saved = this.saved;
      const pos = saved
        ? new V().fromArray(saved.position)
        : new V(0, -0.22, -0.51);
      const rot = saved
        ? new Q().fromArray(saved.rotation)
        : new Q().setFromAxisAngle(new V(1, 0, 0), -0.22);
      this.root.position.copy(pos.applyQuaternion(q).add(p));
      this.root.quaternion.copy(rot.premultiply(q));
      const forgotten = local("rig-forgotten");
      if (forgotten)
        frame.session
          .deletePersistentAnchor?.(forgotten)
          .then(() => saveLocal("rig-forgotten", ""))
          .catch(() => {});
      const handle = local(key),
        generation = this.generation;
      if (handle)
        frame.session
          .restorePersistentAnchor?.(handle)
          .then((a) => {
            if (generation === this.generation) this.anchor = a;
            else a.delete();
          })
          .catch(() => {});
    }
    if (this.anchor) {
      const pose = frame.getPose(this.anchor.anchorSpace, space);
      if (pose) {
        this.root.position.copy(vec(pose.transform.position));
        this.root.quaternion.copy(quat(pose.transform.orientation));
      }
    }
  }
  detach() {
    this.generation++;
    this.anchor?.delete();
    this.anchor = undefined;
  }
  save(frame: XRFrame, space: XRReferenceSpace, view: XRViewerPose) {
    const { p, q } = this.origin(view);
    const root = this.root;
    q.invert();
    this.saved = {
      position: root.position.clone().sub(p).applyQuaternion(q).toArray(),
      rotation: root.quaternion.clone().premultiply(q).toArray(),
    };
    const body = JSON.stringify(this.saved);
    saveLocal("rig-pose", body);
    this.saving = this.saving
      .then(async () => {
        const resp = await fetch("/api/placement", {
          method: "PUT",
          body,
          headers: { "Content-Type": "application/json" },
          keepalive: true,
          signal: AbortSignal.timeout(5000),
        });
        if (!resp.ok) throw Error("Pose saved locally only");
      })
      .catch(console.warn);
    const generation = ++this.generation;
    const old = local(key);
    saveLocal(key, "");
    const session = frame.session;
    const remove = (id: string) =>
      session.deletePersistentAnchor?.(id).catch(() => {});
    if (old) remove(old);
    if (!frame.createAnchor) return;
    const { x, y, z } = root.position;
    frame
      .createAnchor(new XRRigidTransform({ x, y, z }, root.quaternion), space)
      .then(async (a) => {
        if (this.generation !== generation) {
          a.delete();
          return;
        }
        this.anchor = a;
        const handle = await a.requestPersistentHandle?.();
        if (
          handle &&
          (this.generation !== generation || !saveLocal(key, handle))
        )
          remove(handle);
      })
      .catch(() => {});
  }
}

function sample(
  f: XRFrame,
  space: XRReferenceSpace,
  source: XRInputSource,
  held: boolean,
): Sample | undefined {
  if (source.hand) {
    const joint = (name: XRHandJoint) => {
      const j = source.hand!.get(name);
      return j && f.getJointPose?.(j, space)?.transform;
    };
    const thumb = joint("thumb-tip"),
      index = joint("index-finger-tip"),
      wrist = joint("wrist");
    if (!thumb || !index || !wrist) return;
    const p = vec(index.position),
      b = vec(thumb.position);
    const down = p.distanceTo(b) < (held ? 0.037 : 0.023);
    return { p: p.lerp(b, 0.5), q: quat(wrist.orientation), down };
  }
  const grip = source.gripSpace && f.getPose(source.gripSpace, space);
  if (!grip) return;
  return {
    p: vec(grip.transform.position),
    q: quat(grip.transform.orientation),
    down: !!source.gamepad?.buttons[1]?.pressed,
  };
}

export class Controls {
  trackingLost = false;
  presses = new Map<XRInputSource, { c: Control; y: number }>();
  release(source: XRInputSource) {
    const press = this.presses.get(source);
    if (press) press.c.value = 0;
    this.presses.delete(source);
    this.down.delete(source);
    this.grips.delete(source);
  }
  clearInput() {
    this.sensitivity?.clear();
    for (const source of this.down) this.release(source);
    this.move = undefined;
  }
  grips = new Map<XRInputSource, T.Vector3>();
  down = new Set<XRInputSource>();
  move?: Move;
  get busy() {
    return (
      !!this.sensitivity?.active ||
      !!this.move ||
      !!this.grips.size ||
      !!this.presses.size
    );
  }
  placement: Placement;
  constructor(
    private root: T.Group,
    private handle: T.Mesh,
    private rotate: (a: number, b: number) => void,
    private sensitivity?: Sensitivity,
  ) {
    this.placement = new Placement(root);
  }
  reset() {
    this.placement.reset();
    this.clearInput();
    this.down.clear();
    this.move = undefined;
  }
  frame(
    frame: XRFrame,
    space: XRReferenceSpace,
    rig: Rig,
    consumed = new Set<XRInputSource>(),
  ) {
    const view = frame.getViewerPose(space);
    if (!view) return;
    const { root, handle, placement } = this;
    if (!this.busy) placement.update(frame, space, view);
    this.sensitivity?.frame(frame, space, consumed, this.down, !!this.move);
    this.trackingLost = false;
    const seen = new Set<XRInputSource>();
    let dx = 0,
      dy = 0,
      n = 0,
      hover = false;
    for (const source of frame.session.inputSources) {
      if (consumed.has(source)) continue;
      const s = sample(frame, space, source, this.down.has(source));
      if (!s && this.grips.has(source)) this.trackingLost = true;
      if (!s?.down) {
        this.release(source);
      }
      if (!s) continue;
      seen.add(source);
      const hand = root.worldToLocal(s.p.clone());
      const near = hand.distanceTo(handle.position) < 0.062;
      hover ||= near;
      if (!s.down) continue;
      const fresh = !this.down.has(source);
      this.down.add(source);
      if (fresh && !this.busy && near) {
        placement.detach();
        this.move = {
          source,
          ...s,
          start: root.position.clone(),
          rotation: root.quaternion.clone(),
        };
      }
      if (this.move) {
        const m = this.move;
        if (m.source === source) {
          const rotation = s.q.clone().multiply(m.q.clone().invert());
          root.quaternion.copy(rotation).multiply(m.rotation);
          root.position
            .copy(m.start)
            .sub(m.p)
            .applyQuaternion(rotation)
            .add(s.p);
        }
        continue;
      }
      if (fresh) {
        let distance = 0.024,
          selected: Control | undefined;
        for (const c of rig.controls) {
          if (Array.from(this.presses.values()).some((p) => p.c === c))
            continue;
          const p = c.mesh.worldToLocal(s.p.clone());
          if (!c.mesh.geometry.boundingBox)
            c.mesh.geometry.computeBoundingBox();
          const d = c.mesh.geometry.boundingBox!.distanceToPoint(p) / 1000;
          if (d < distance) {
            distance = d;
            selected = c;
          }
        }
        if (selected) this.presses.set(source, { c: selected, y: hand.y });
      }
      const press = this.presses.get(source);
      if (press) {
        press.c.value =
          press.c.kind === "button"
            ? 1
            : Math.min(1, Math.max(0, (press.y - hand.y) / 0.07));
        continue;
      }
      const offset = rig.joint.position.clone().multiplyScalar(0.001);
      const point = hand.sub(offset).applyQuaternion(rig.rest.clone().invert());
      const old = this.grips.get(source);
      if (old) {
        const [a, b] = delta(rig.design.type, old, point);
        dx += a;
        dy += b;
        n++;
        this.grips.set(source, point);
      } else if (
        fresh &&
        rig.grips.some((mesh) => {
          const p = mesh.worldToLocal(s.p.clone());
          if (mesh.geometry instanceof T.TorusGeometry) {
            const { radius, tube } = mesh.geometry.parameters;
            return Math.hypot(Math.hypot(p.x, p.y) - radius, p.z) < tube + 55;
          }
          if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
          return mesh.geometry.boundingBox!.distanceToPoint(p) < 50;
        })
      )
        this.grips.set(source, point);
    }
    for (const source of this.down)
      if (!seen.has(source)) {
        if (this.grips.has(source)) this.trackingLost = true;
        this.release(source);
      }
    if (this.move && !this.down.has(this.move.source)) {
      placement.save(frame, space, view);
      this.move = undefined;
    }
    if (n) this.rotate(dx / n, dy / n);
    handle.scale.setScalar(this.move ? 1.25 : hover ? 1.16 : 1);
  }
}
