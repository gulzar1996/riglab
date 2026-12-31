import * as T from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
export type Action = "build" | "confirm" | "discard" | "page";
export const connectionLabels = { idle: "Online", offline: "Offline" };
const browserDisplay = {
  scale: 2.1,
  font: 40,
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
  body.add(head, shell);
  head.add(rotor);
  head.position.set(-46, 54, 0);
  rotor.position.y = 122;
  shell.position.set(head.position.x, -154, 0);
  shell.scale.setScalar(0.75);
  shell.add(cap);
  cap.position.z = 20;
  const paint = (color: number) =>
    new T.MeshStandardMaterial({ color, roughness: 0.53 });
  const violet = paint(0x793ae1),
    black = paint(0x242126),
    lavender = paint(0xcba6ff),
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
  // Revolve the balloon from its narrow neck up to the crown.
  const profile = new T.CurvePath<T.Vector2>();
  profile.add(
    new T.CubicBezierCurve(
      new T.Vector2(22, -96),
      new T.Vector2(39, -69),
      new T.Vector2(87, -39),
      new T.Vector2(87, 14),
    ),
  );
  profile.add(
    new T.CubicBezierCurve(
      new T.Vector2(87, 14),
      new T.Vector2(87, 62),
      new T.Vector2(48, 102),
      new T.Vector2(0, 102),
    ),
  );
  const panels = canvas(512, 4);
  panels.ctx.fillStyle = "#9566e6";
  panels.ctx.fillRect(0, 0, 512, 4);
  panels.ctx.fillStyle = "#fff6f1";
  panels.ctx.fillRect(140, 0, 232, 4);
  panels.map.wrapS = T.RepeatWrapping;
  panels.map.repeat.x = 3;
  panels.map.offset.x = 0.59;
  part(
    head,
    new T.LatheGeometry(profile.getPoints(20), 64),
    new T.MeshStandardMaterial({
      map: panels.map,
      color: 0xd6d6d6,
      emissiveMap: panels.map,
      emissive: 0xa0a0a0,
      roughness: 0.68,
    }),
    0,
    0,
    0,
  );
  const collar = new T.LatheGeometry(
    [
      [0, -9],
      [21, -9],
      [25, -8],
      [27, -5],
      [27, 5],
      [25, 8],
      [21, 9],
      [0, 9],
    ].map(([x, y]) => new T.Vector2(x, y)),
    40,
  );
  part(head, collar, violet, 0, -100, 0);
  part(head, new T.CylinderGeometry(2.4, 2.4, 80, 12), violet, 0, -145, 0);
  part(head, new T.CylinderGeometry(13, 13, 23, 32), violet, 0, 110, 0);
  rotor.rotation.x = 0.32;
  for (let i = 0; i < 3; i++) {
    const a = (i * 2 * Math.PI) / 3;
    part(
      rotor,
      new T.SphereGeometry(1, 20, 10).scale(51, 4, 12),
      violet,
      51 * Math.cos(a),
      0,
      -51 * Math.sin(a),
    ).rotation.y = a;
  }
  part(
    rotor,
    new T.SphereGeometry(1, 24, 12).scale(14, 7, 14),
    violet,
    0,
    2,
    0,
  );
  part(
    head,
    new T.CylinderGeometry(9, 9, 38, 24).rotateZ(Math.PI / 2),
    violet,
    94,
    0,
    0,
  );
  const terminal = new T.Group();
  head.add(terminal);
  box(terminal, violet, 0, 0, 0, 140, 105, 34, 15);
  box(terminal, black, 0, 0, 14, 126, 94, 14, 7);
  box(shell, black, 0, 0, 0, 202, 119, 53, 25);
  box(cap, lavender, 0, 0, 14, 174, 88, 41, 17);
  function canvas(w: number, h: number) {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const map = new T.CanvasTexture(c);
    map.colorSpace = T.SRGBColorSpace;
    map.anisotropy = 4;
    return { ctx: c.getContext("2d")!, map };
  }
  const label = canvas(780, 240);
  const print = label.ctx;
  print.fillStyle = print.strokeStyle = "#151518";
  print.beginPath();
  print.roundRect(65, 40, 56, 100, 28);
  print.fill();
  print.lineWidth = 16;
  print.lineCap = "round";
  print.beginPath();
  print.moveTo(40, 102);
  print.lineTo(40, 112);
  print.arc(93, 112, 53, Math.PI, 0, true);
  print.lineTo(146, 102);
  print.moveTo(93, 165);
  print.lineTo(93, 196);
  print.moveTo(65, 196);
  print.lineTo(121, 196);
  print.stroke();
  print.font = "1000 185px Arial";
  print.textAlign = "center";
  print.fillText("BUILD", 467, 185, 570);
  part(
    cap,
    new T.PlaneGeometry(146, 45),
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
  for (const group of [head, rotor]) {
    const pieces = group.children.filter(
      (m): m is T.Mesh => m instanceof T.Mesh && m.material === violet,
    );
    if (pieces.length < 2) continue;
    const gs = pieces.map((m) => {
      m.updateMatrix();
      const g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry;
      return g.applyMatrix4(m.matrix);
    });
    part(group, mergeGeometries(gs), violet, 0, 0, 0);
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
      97 + 70 * scale,
      18 + 52.5 * (scale - browserDisplay.scale),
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
    terminal.rotation.z = result === "failed" ? -0.13 : 0.095;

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
    lavender.color.setHex(
      held
        ? 0x9b70df
        : hover === "build"
          ? 0xe7d5ff
          : busy
            ? 0xa38dbd
            : 0xcba6ff,
    );
    const content =
      lines.join("\n") +
      (!reviewing && (reduced || ms % 1000 < 600) ? " ▮" : "");
    if (content === last) return;
    last = content;
    ctx.fillStyle = "#100f11";
    ctx.fillRect(0, 0, 576, 432);
    ctx.fillStyle = "#d8baff";
    ctx.fillRect(12, 10, 552, 6);
    ctx.font = `bold ${display.font}px Menlo, Consolas, monospace`;
    const online = lines[0] === connectionLabels.idle;
    const showDot = online || lines[0] === connectionLabels.offline;
    if (showDot) {
      ctx.fillStyle = online ? "#4ade80" : "#ff6060";
      ctx.beginPath();
      ctx.arc(28, display.baseline - display.font * 0.36, 14, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#d8baff";
    }
    content.split("\n").forEach((line, i) => {
      const x = i === 0 && showDot ? 56 : 12;
      ctx.fillStyle =
        !reviewing && line.startsWith("+ ")
          ? "#81e6a8"
          : !reviewing && line.startsWith("- ")
            ? "#ff9696"
            : "#d8baff";
      ctx.fillText(line, x, display.baseline + i * display.spacing, 564 - x);
    });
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
