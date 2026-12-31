import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import * as T from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";

type Triple = [number, number, number];
type Paint = {
  color: string;
  metal?: number;
  rough?: number;
  finish?: "leather" | "carbon" | "light" | "plain";
};
type Binding = { id: string; kind: "button" | "pedal"; button: number };
export type Control = Binding & {
  mesh: T.Mesh;
  rest: T.Vector3;
  value: number;
};
type Part = {
  control?: Binding;
  shape: string;
  size?: number[];
  at?: Triple;
  rot?: Triple;
  mat?: string;
  grip?: boolean;
  moving?: boolean;
  children?: Part[];
  points?: Triple[];
  label?: string;
};
export type Design = {
  name: string;
  type: "wheel" | "stick" | "handlebar" | "arcade";
  limit: number;
  spring: number;
  palette: Record<string, Paint>;
  parts: Part[];
};

export function lettering(label: string, color = "white", ratio = 4) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.min(1024, Math.max(32, Math.round(128 * ratio)));
  canvas.height = 128;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = color;
  ctx.font = "bold 92px Arial";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.scale(canvas.width / (128 * ratio), 1);
  ctx.fillText(label, 64 * ratio, 68, 124 * ratio);
  const map = new T.CanvasTexture(canvas);
  map.colorSpace = T.SRGBColorSpace;
  map.anisotropy = 4;
  return new T.MeshBasicMaterial({
    map,
    transparent: true,
    depthWrite: false,
    side: T.DoubleSide,
  });
}

const grain = new Map<string, T.DataTexture>();
function surface(type: string) {
  if (grain.has(type)) return grain.get(type)!;
  const pixels = new Uint8Array(128 * 128 * 4);
  for (let y = 0; y < 128; y++)
    for (let x = 0; x < 128; x++) {
      const weave = ((x >> 3) + (y >> 3)) % 2 === 0;
      const v =
        type === "carbon"
          ? weave
            ? 105 + 16 * (x % 8)
            : 204 + 5 * (y % 8)
          : Math.hypot((x % 16) - 8, (y % 16) - 8) < 2.6
            ? 32
            : 180 + Math.random() * 75;
      pixels.set([v, v, v, 255], (128 * y + x) * 4);
    }
  const map = new T.DataTexture(pixels, 128, 128);
  map.wrapS = map.wrapT = T.RepeatWrapping;
  if (type === "carbon") {
    map.repeat.set(0.06, 0.06);
    map.rotation = 0.7;
  } else map.repeat.set(12, 5);
  map.generateMipmaps = true;
  map.magFilter = T.LinearFilter;
  map.minFilter = T.LinearMipmapLinearFilter;
  map.anisotropy = 4;
  map.needsUpdate = true;
  grain.set(type, map);
  return map;
}

function geometry(p: Part) {
  const [x, y, z] = p.size!;
  switch (p.shape) {
    case "box":
      return new RoundedBoxGeometry(x, y, z, 2, Math.min(x, y, z, 22) * 0.21);
    case "cylinder":
      return new T.CylinderGeometry(x, x, y, x > 20 ? 64 : 24).rotateX(
        Math.PI / 2,
      );
    case "sphere":
      return new T.SphereGeometry(0.5, 32, 20).scale(x, y, z);
    case "ring":
      return new T.TorusGeometry(x, y, 28, 128);
    case "text":
      return new T.PlaneGeometry(x, y);
    case "tube": {
      const path = new T.CatmullRomCurve3(
        p.points!.map((v) => new T.Vector3(...v)),
      );
      return new T.TubeGeometry(
        path,
        Math.min(96, p.points!.length * 6),
        x,
        24,
        false,
      );
    }
    case "plate": {
      const path = new T.Shape(p.points!.map(([a, b]) => new T.Vector2(a, b)));
      const bevel = Math.min(1.7, x * 0.22);
      return new T.ExtrudeGeometry(path, {
        depth: x - 2 * bevel,
        bevelSize: bevel,
        bevelThickness: bevel,
        bevelSegments: 3,
      }).translate(0, 0, -x / 2 + bevel);
    }
    default:
      throw Error("Unknown geometry");
  }
}

// Batch static siblings, keeping the articulated joint and grip targets intact.
function batch(group: T.Object3D, grips: T.Mesh[]) {
  const sets = new Map<T.Material, T.Mesh[]>();
  for (const mesh of group.children) {
    if (
      !(mesh instanceof T.Mesh) ||
      grips.includes(mesh) ||
      mesh.userData.control ||
      mesh.material.transparent
    )
      continue;
    if (!sets.has(mesh.material)) sets.set(mesh.material, []);
    sets.get(mesh.material)!.push(mesh);
  }
  for (const [mat, meshes] of sets) {
    if (meshes.length < 2) continue;
    const geometries = meshes.map((mesh) => {
      mesh.updateMatrix();
      const g = mesh.geometry.index
        ? mesh.geometry.toNonIndexed()
        : mesh.geometry;
      return g.applyMatrix4(mesh.matrix);
    });
    const merged = mergeGeometries(geometries);
    if (merged) {
      group.remove(...meshes);
      group.add(new T.Mesh(merged, mat));
    }
  }
}

export function build(design: Design) {
  const model = new T.Group();
  const grips: T.Mesh[] = [];
  const controls: Control[] = [];
  const paints = new Map<string, T.MeshStandardMaterial>();
  let joint!: T.Object3D;
  function create(p: Part) {
    let obj: T.Object3D;
    if (p.shape === "group") {
      obj = new T.Group();
      if (p.moving) joint = obj;
      for (const child of p.children!) obj.add(create(child));
      batch(obj, grips);
    } else {
      const {
        color,
        rough = 0.52,
        metal = 0.08,
        finish,
      } = design.palette[p.mat!];
      if (!paints.has(p.mat!)) {
        const map =
          finish === "leather" || finish === "carbon" ? surface(finish) : null;
        paints.set(
          p.mat!,
          new T.MeshStandardMaterial({
            color,
            map,
            roughness: rough,
            metalness: metal,
            bumpMap: map,
            bumpScale: 0.24,
            emissive: finish === "light" ? color : 0,
            emissiveIntensity: 0.7,
          }),
        );
      }
      const mat =
        p.shape === "text"
          ? lettering(p.label || "", color, p.size![0] / p.size![1])
          : paints.get(p.mat!)!;
      const mesh = new T.Mesh(geometry(p), mat);
      if (p.grip) grips.push(mesh);
      if (p.control) {
        mesh.userData.control = true;
        controls.push({
          ...p.control,
          mesh,
          rest: mesh.position.clone(),
          value: 0,
        });
      }
      obj = mesh;
    }
    if (p.at) obj.position.fromArray(p.at);
    if (p.control) controls.at(-1)!.rest.copy(obj.position);
    if (p.rot) obj.rotation.set(...(p.rot.map(T.MathUtils.degToRad) as Triple));
    return obj;
  }
  model.scale.setScalar(0.001);
  for (const p of design.parts) model.add(create(p));
  batch(model, grips);
  const bounds = new T.Box3().setFromObject(model);
  const rest = joint.quaternion.clone();
  const axis = new T.Quaternion(),
    tilt = new T.Euler();
  const rad = T.MathUtils.degToRad;
  function steer(a: number, b: number) {
    if (design.type === "wheel") tilt.set(0, 0, rad(a));
    else if (design.type === "handlebar") tilt.set(0, rad(a), 0);
    else tilt.set(rad(b), 0, rad(a));
    joint.quaternion.copy(rest).multiply(axis.setFromEuler(tilt));
  }
  function dispose() {
    model.traverse((o) => {
      if (o instanceof T.Mesh) {
        o.geometry.dispose();
        if (o.material instanceof T.MeshBasicMaterial) {
          o.material.map?.dispose();
          o.material.dispose();
        }
      }
    });
    paints.forEach((m) => m.dispose());
  }
  function press(buttons: number[]) {
    for (const c of controls) {
      const v = Math.max(c.value, buttons[c.button] || 0);
      c.mesh.position.copy(c.rest);
      c.mesh.translateZ(-v * (c.kind === "pedal" ? 12 : 2));
    }
  }
  return {
    controls,
    press,
    model,
    joint,
    rest,
    grips,
    bounds,
    design,
    steer,
    dispose,
  };
}
export type Rig = ReturnType<typeof build>;
