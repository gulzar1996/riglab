import * as T from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
export type Action = "build" | "confirm" | "discard" | "page";
const browserDisplay = {
  scale: 2.1,
  font: 66,
  baseline: 93,
  spacing: 80,
  columns: 13,
  rows: 4,
};
const xrDisplay = {
  scale: 2.6,
  font: 44,
  baseline: 65,
  spacing: 57,
  columns: 20,
  rows: 6,
};
export function makeBot() {
  const root = new T.Group(),
    body = new T.Group(),
    shell = new T.Group(),
    head = new T.Group(),
    rotor = new T.Group(),
    cap = new T.Group();
  root.add(body);
  body.add(head, shell, cap);
  head.add(rotor);
  head.position.set(-46, 54, 0);
  head.rotation.z = 0.095;
  rotor.position.y = 98;
  cap.position.set(-34, -136, 20);
  const paint = (color: number) =>
    new T.MeshStandardMaterial({ color, roughness: 0.58 });
  const blue = paint(0x2479ed),
    sky = paint(0x67caff),
    navy = paint(0x16418b),
    black = paint(0x28252d),
    mint = paint(0x61edbe),
    ink = paint(0x101014);
  function part(
    parent: T.Group,
    g: T.BufferGeometry,
    m: T.Material,
    x: number,
    y: number,
    z: number,
  ) {
    const mesh = new T.Mesh(g, m);
    mesh.position.set(x, y, z);
    parent.add(mesh);
    return mesh;
  }
  function box(
    p: T.Group,
    m: T.Material,
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
    r: number,
  ) {
    return part(p, new RoundedBoxGeometry(w, h, d, 4, r), m, x, y, z);
  }
  const face = new RoundedBoxGeometry(154, 137, 104, 5, 45);
  const stripe = new T.DataTexture(
    new Uint8Array([103, 202, 255, 255, 36, 121, 237, 255]),
    1,
    2,
  );
  stripe.colorSpace = T.SRGBColorSpace;
  stripe.needsUpdate = true;
  for (let i = 0; i < face.attributes.position.count; i++)
    face.attributes.uv.setXY(
      i,
      0.5,
      0.5 + (face.attributes.position.getY(i) + 5) / 160,
    );
  part(
    head,
    face,
    new T.MeshStandardMaterial({ map: stripe, roughness: 0.63 }),
    0,
    0,
    0,
  );
  box(head, navy, 0, 78, 0, 21, 35, 20, 5);
  rotor.rotation.x = 0.32;
  for (let i = 0; i < 3; i++) {
    const a = (i * 2 * Math.PI) / 3;
    part(
      rotor,
      new T.SphereGeometry(1, 20, 10).scale(64, 3, 13),
      blue,
      58 * Math.cos(a),
      0,
      -58 * Math.sin(a),
    ).rotation.y = a;
  }
  box(rotor, navy, 0, 2, 0, 22, 10, 22, 5);
  const disc = (r: number, d: number) =>
    new T.CylinderGeometry(r, r, d, 48).rotateX(Math.PI / 2);
  part(head, disc(31, 9), sky, 0, -3, 54);
  part(head, disc(26, 6), paint(0xf1fbff), 0, -3, 60);
  const eye = box(head, ink, 0, -3, 64, 24, 24, 4, 2);
  box(head, navy, 80, -3, 0, 32, 18, 18, 6);
  const terminal = new T.Group();
  head.add(terminal);

  box(terminal, blue, 0, 0, 0, 140, 111, 34, 16);
  box(terminal, ink, 0, 0, 14, 126, 97, 14, 7);
  for (const sign of [-1, 1]) {
    const pivotX = cap.position.x + sign * 106;
    const arm = box(shell, blue, pivotX - sign * 40, -48, 0, 28, 154, 28, 13);
    arm.rotation.z = sign * Math.atan2(40, 50);
    box(shell, blue, pivotX, -130, 0, 36, 98, 62, 16);
  }
  box(shell, black, -34, -136, 0, 202, 119, 53, 25);
  box(cap, mint, 0, 0, 14, 166, 88, 41, 17);
  function canvas(w: number, h: number) {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const map = new T.CanvasTexture(c);
    map.colorSpace = T.SRGBColorSpace;
    map.anisotropy = 4;
    return { ctx: c.getContext("2d")!, map };
  }
  const label = canvas(660, 200);
  label.ctx.font = "1000 185px Arial";
  label.ctx.textAlign = "center";
  label.ctx.fillStyle = "#151518";
  label.ctx.fillText("BUILD", 330, 165, 635);
  part(
    cap,
    new T.PlaneGeometry(142, 45),
    new T.MeshBasicMaterial({ map: label.map, transparent: true }),
    0,
    0,
    35,
  );
  const buildParts = [...cap.children];
  function reviewKey(x: number, color: number, check: boolean) {
    const key = new T.Group();
    key.position.x = x;
    const material = paint(color);
    box(key, material, 0, 0, 14, 78, 88, 41, 14);
    const stroke = (x: number, y: number, length: number, angle: number) => {
      box(key, ink, x, y, 35, length, 8, 4, 2).rotation.z = angle;
    };
    if (check) {
      stroke(-12, -6, 23, -Math.PI / 4);
      stroke(7, 2, 43, Math.PI / 4);
    } else {
      stroke(0, 0, 49, Math.PI / 4);
      stroke(0, 0, 49, -Math.PI / 4);
    }
    return { key, material, color };
  }
  const confirm = reviewKey(-44, 0x61edbe, true),
    discard = reviewKey(44, 0xff796b, false);
  let reviewing = false;
  function review(active: boolean) {
    if (active === reviewing) return;
    reviewing = active;
    cap.clear();
    if (active) cap.add(confirm.key, discard.key);
    else cap.add(...buildParts);
  }
  const { ctx, map } = canvas(576, 432);
  const screen = part(
    terminal,
    new T.PlaneGeometry(114, 85),
    new T.MeshBasicMaterial({ map, toneMapped: false }),
    0,
    0,
    21.2,
  );
  // Batch fixed parts per material, keeping joints and animated pieces independent.
  for (const group of [shell, rotor]) {
    const pieces = group.children.filter(
      (m): m is T.Mesh => m instanceof T.Mesh && m.material === blue,
    );
    if (pieces.length < 2) continue;
    const gs = pieces.map((m) => {
      m.updateMatrix();
      const g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry;
      return g.applyMatrix4(m.matrix);
    });
    part(group, mergeGeometries(gs), blue, 0, 0, 0);
    group.remove(...pieces);
    for (const m of pieces) m.geometry.dispose();
    for (const g of gs) g.dispose();
  }
  const cursor = part(
    root,
    new T.SphereGeometry(4, 10, 8),
    new T.MeshBasicMaterial({ color: 0xffffff }),
    0,
    0,
    0,
  );
  cursor.visible = false;
  let last = "",
    previous = 0,
    press = 0;
  let display = browserDisplay;
  function setXR(active: boolean) {
    display = active ? xrDisplay : browserDisplay;
    const { scale } = display;
    // Keep the left edge attached to the head and the bottom clear of the hand.
    terminal.position.set(
      85 + 70 * scale,
      12 + 55.5 * (scale - browserDisplay.scale),
      0,
    );
    terminal.scale.set(scale, scale, 1);
    last = "";
  }
  setXR(false);
  function animate(
    ms: number,
    lines: string[],
    hover: Action | undefined,
    pressed: Action | undefined,
    busy: boolean,
    result: string,
    age: number,
  ) {
    const held = pressed === "build";
    const dt = Math.min(0.05, (ms - previous) / 1000);
    previous = ms;
    const t = ms / 1000;
    press = T.MathUtils.damp(press, held ? 1 : 0, 26, dt);
    rotor.rotation.y += dt * (reduced ? 1 : busy ? 15 : 9);
    body.position.y = reduced
      ? 0
      : (1 - press) * 4 * Math.sin(t * 2.7) +
        (result === "completed" && age < 650
          ? 10 * Math.sin((age * Math.PI) / 650)
          : 0);
    head.rotation.z = result === "failed" ? -0.13 : 0.095;
    head.position.y = 54 - press * 5;
    cap.position.z = 20 - press * 14;
    if (reviewing) {
      for (const action of ["confirm", "discard"] as const) {
        const { key, material, color } =
          action === "confirm" ? confirm : discard;
        key.position.z = T.MathUtils.damp(
          key.position.z,
          pressed === action ? -12 : 0,
          32,
          dt,
        );
        material.color
          .setHex(color)
          .multiplyScalar(
            pressed === action ? 0.65 : hover === action ? 1.35 : 1,
          );
      }
    }
    mint.color.setHex(
      held ? 0x33c69b : hover ? 0xa2ffe3 : busy ? 0x76ad9e : 0x61edbe,
    );
    eye.scale.y = !reduced && t % 4.6 < 0.11 ? 0.09 : 1;
    eye.position.x = busy ? 9 : 0;
    eye.position.y = held || hover ? -11 : -3;
    const content =
      lines.join("\n") +
      (!reviewing && (reduced || ms % 1000 < 600) ? " ▮" : "");
    if (content === last) return;
    last = content;
    ctx.fillStyle = "#121516";
    ctx.fillRect(0, 0, 576, 432);
    ctx.fillStyle = "#78ffca";
    ctx.fillRect(12, 10, 552, 6);
    ctx.font = `bold ${display.font}px monospace`;
    content
      .split("\n")
      .forEach((line, i) =>
        ctx.fillText(line, 12, display.baseline + i * display.spacing, 552),
      );
    map.needsUpdate = true;
  }
  return {
    root,
    body,
    cap,
    screen,
    cursor,
    animate,
    review,
    setXR,
    get display() {
      return display;
    },
  };
}
