export type Point = { x: number; y: number; z: number };
export function delta(type: string, before: Point, after: Point) {
  const wrap = (v: number) =>
    (Math.atan2(Math.sin(v), Math.cos(v)) * 180) / Math.PI;
  const angle = (a: number, b: number, c: number, d: number) =>
    wrap(Math.atan2(d, c) - Math.atan2(b, a));
  if (type === "wheel") return [angle(before.x, before.y, after.x, after.y), 0];
  if (type === "handlebar")
    return [angle(before.x, -before.z, after.x, -after.z), 0];
  return [
    angle(before.x, before.y, after.x, after.y),
    angle(before.y, before.z, after.y, after.z),
  ];
}
export function clamp(v: number, limit: number) {
  return Math.min(limit, Math.max(-limit, v));
}
