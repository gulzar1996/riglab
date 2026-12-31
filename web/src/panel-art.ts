import { macLink } from "./mac-code.ts";

export const handleY = (keyboard: boolean) => (keyboard ? 520 : 338);
export const panelHeight = 540;

export type PanelState = {
  status: string;
  detail: string;
  owner: boolean;
  busy: boolean;
  prompt: string;
  history: string[];
  keyboard: boolean;
  shift: boolean;
  canConnect: boolean;
  macCode?: string;
};
export function keys(shift: boolean, mac = false) {
  const rows = ["1234567890", "qwertyuiop", "asdfghjkl", "zxcvbnm,."].map(
    (row) => Array.from(shift ? row.toUpperCase() : row),
  );
  rows.push(mac ? ["Clear", "⌫", "Cancel"] : ["Shift", "Space", "⌫", "Done"]);
  return rows.flatMap((row, i) =>
    row.map((key, j) => {
      const w = i === 4 ? 304 / row.length : 30;
      return { key, x: 160 + (j - row.length / 2) * w, y: 326 + i * 34, w };
    }),
  );
}

function box(
  c: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  color: string,
) {
  c.fillStyle = color;
  c.beginPath();
  c.roundRect(x, y, w, h, r);
  c.fill();
}

// A moving band of spectral highlights around each dark reflection.
function chrome(c: CanvasRenderingContext2D, t: number) {
  const base = c.createLinearGradient(0, 0, 320, 280);
  ["#fcfdff", "#858997", "#e5e9f4", "#9296a9", "#fbfcff"].forEach((v, i) =>
    base.addColorStop(i / 4, v),
  );
  c.fillStyle = base;
  c.fillRect(0, 0, 320, 320);
  for (const side of [-1, 1]) {
    c.save();
    c.translate(
      160 + side * (120 + 50 * Math.cos(t)),
      160 - side * (135 + 70 * Math.sin(t)),
    );
    c.rotate(0.42 + 0.47 * Math.sin(t + 0.5));
    c.scale(1.65, 0.85);
    const g = c.createRadialGradient(0, 0, 0, 0, 0, 208);
    const stops: [number, string][] = [
      [0, "#707782"],
      [0.4, "#252939"],
      [0.57, "#101426"],
      [0.61, "#795042"],
      [0.65, "#fff9ed"],
      [0.69, "#93b7ed"],
      [0.72, "#434472"],
      [0.735, "#f35c41"],
      [0.755, "#ffca57"],
      [0.79, "#ffffffdc"],
      [1, "#e1e9ff00"],
    ];
    for (const [k, v] of stops) g.addColorStop(k, v);
    c.fillStyle = g;
    c.fillRect(-210, -210, 420, 420);
    c.restore();
  }
}
export function paint(
  c: CanvasRenderingContext2D,
  s: PanelState,
  time: number,
  fold: number,
  xr: boolean,
) {
  const t = time * 0.00068;
  c.setTransform(2, 0, 0, 2, 0, 0);
  c.clearRect(0, 0, 320, panelHeight);
  c.save();
  const size = 1 - 0.65 * fold;
  c.translate(160, 160);
  c.scale(
    size * (1 + 0.013 * Math.sin(t * 3)),
    size * (1 - 0.016 * Math.sin(t * 3)),
  );
  c.rotate(0.019 * Math.sin(t * 2));
  c.translate(-160, -160);
  c.beginPath();
  c.roundRect(5, 5, 310, 310, 30 + 125 * fold);
  c.clip();
  chrome(c, t);
  if (fold > 0.5) {
    const blink = Math.abs(Math.sin(t * 1.7 + 1)) < 0.08;
    for (const x of [105, 215]) {
      c.fillStyle = "black";
      c.beginPath();
      c.ellipse(x, 162, 28, blink ? 5 : 46, 0, 0, 7);
      c.fill();
      if (!blink) box(c, x - 14, 132, 17, 22, 10, "white");
    }
    box(c, 146, 193, 28, 24 + 9 * Math.sin(t * 4), 14, "black");
    box(c, 153, 206, 14, 7, 5, "#f89583");
    c.restore();
    return;
  }
  if (fold > 0) {
    c.restore();
    return;
  }
  const shade = c.createLinearGradient(0, 0, 0, 246);
  shade.addColorStop(0, "#0a0e20b0");
  shade.addColorStop(0.72, "#0c102698");
  shade.addColorStop(1, "#10153000");
  c.fillStyle = shade;
  c.fillRect(0, 0, 320, 246);
  c.restore();
  const label = (
    text: string,
    x: number,
    y: number,
    font = 14,
    color = "white",
    center = false,
  ) => {
    c.font = font + "px monospace";
    c.textAlign = center ? "center" : "left";
    c.fillStyle = color;
    c.fillText(text, x, y, 270);
  };
  const code = s.macCode;
  const mac = code !== undefined;
  if (xr && s.canConnect) {
    box(c, 18, 14, 140, 36, 18, "#fffffff2");
    label(mac ? "Cancel" : "Connect Mac", 88, 37, 14, "#161721", true);
  } else
    for (let i = 0; i < 3; i++) box(c, 26 + i * 10, 29, 5, 5, 3, "#ffffffbb");
  if (!mac) label(s.owner ? "Lock" : "Unlock", 218, 37, 14, "white", true);
  box(c, 277, 31, 15, 2, 1, "white");
  c.shadowColor = "#121422";
  c.shadowBlur = 6;
  if (mac) {
    c.shadowBlur = 0;
    const link = macLink(code);
    box(c, 18, 62, 284, 239, 15, "#101320ed");
    label("Mac code", 32, 93, 18);
    label("From the Riglab menu on Mac", 32, 118);
    box(c, 32, 132, 256, 46, 8, "#fff");
    label(code || "3–5 characters", 160, 162, 18, "#161721", true);
    label(
      link
        ? "Check the address before opening"
        : code.length >= 3
          ? "Check the code"
          : "Letters and numbers only",
      160,
      201,
      13,
      "white",
      true,
    );
    if (link) label(link, 160, 224, 13, "white", true);
    box(c, 32, 240, 256, 46, 9, link ? "#fff" : "#9597a2");
    label("Connect ↗", 160, 269, 16, "#161721", true);
    c.shadowBlur = 0;
  } else {
    label("riglab ~ designer", 26, 76, 15);
    s.history.forEach((v, i) => label("✓ " + v, 26, 103 + i * 21, 14));
    const baseline = 103 + s.history.length * 21;
    label("> " + s.status, 26, baseline, 15);
    label(s.detail, 26, baseline + 24, 14);
    c.shadowBlur = 0;
    box(c, 19, 241, 282, 60, 11, "#fffffff2");
    box(c, 232, 248, 62, 46, 8, s.busy ? "#ccc" : "#161721");
    label(s.busy ? "…" : "Run ↵", 263, 276, 15, "white", true);
    if (xr) {
      const lines = s.prompt.match(/.{1,21}/gu)?.slice(-2) ?? [
        "Describe a change…",
      ];
      lines.forEach((v, i) =>
        label(v, 27, lines.length === 1 ? 276 : 265 + i * 18, 15, "#242637"),
      );
    }
  }
  if (xr) {
    const y = handleY(s.keyboard);
    box(c, 86, y - 10, 148, 21, 11, "#16172155");
    box(c, 88, y - 9, 144, 18, 9, "#ccc");
  }
  if (xr && s.keyboard) {
    box(c, 3, 320, 314, 178, 14, "#161724f5");
    for (const { key, x, y, w } of keys(s.shift, mac)) {
      box(c, x + 1, y + 1, w - 2, 31, 5, "#fff");
      label(key, x + w / 2, y + 22, 16, "#111", true);
    }
  }
}
