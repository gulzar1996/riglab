import test from "node:test";
import assert from "node:assert/strict";
import { delta, clamp } from "../src/motion.ts";
import { build } from "../src/model.ts";
import { Controls } from "../src/xr.ts";
import { Group, Mesh, Vector3, Quaternion } from "three";
import { readFileSync } from "node:fs";

test("steering crosses the angle seam without jumping", () => {
  const [v] = delta("wheel", { x: -1, y: 0.01 }, { x: -1, y: -0.01 });
  assert.ok(v > 1 && v < 2);
  assert.equal(clamp(210, 180), 180);
  assert.equal(clamp(-40, 25), -25);
  assert.deepEqual(
    delta("handlebar", { x: 1, z: 0 }, { x: 0, z: -1 }),
    [90, 0],
  );
  assert.deepEqual(
    delta("stick", { x: 0, y: 1, z: 0 }, { x: -1, y: 1, z: 1 }),
    [45, 45],
  );
});

test("flight stick rotates about its pivot, leaving base stationary", () => {
  const rig = build(JSON.parse(readFileSync("tests/flight.json")));
  const grip = rig.grips.find((g) => g.position.y > 130);
  const pos = () => grip.getWorldPosition(new Vector3());
  const start = pos();
  rig.steer(22, -12);
  assert.ok(pos().distanceTo(start) > 0.01);
  assert.ok(rig.model.quaternion.equals(new Quaternion()));
  rig.steer(0, 0);
  assert.ok(pos().distanceTo(start) < 1e-6);
  rig.dispose();
});

test("two pinches average steering, tracking loss releases both", () => {
  const model = JSON.parse(readFileSync("../models/default.json"));
  model.parts.at(-1).children = model.parts
    .at(-1)
    .children.filter((p) => p.shape !== "text");
  const rig = build(model);
  const root = new Group();
  const handle = new Mesh();
  handle.position.set(0, -0.2, 0);
  root.add(handle, rig.model);
  let turn = 0;
  const controls = new Controls(root, handle, (a) => (turn += a));
  controls.placement.initialized = true;
  const hands = [1, -1].map((side) => ({
    hand: { get: (name) => ({ name, side }) },
  }));
  let angle = 0;
  const frame = {
    session: { inputSources: hands },
    getViewerPose: () => ({}),
    getJointPose: ({ side, name }) => ({
      transform: {
        position: {
          x: side * 0.142 * Math.cos(angle),
          y: side * 0.142 * Math.sin(angle),
          z: name === "thumb-tip" ? 0.005 : 0,
        },
        orientation: new Quaternion(),
      },
    }),
  };
  controls.frame(frame, {}, rig);
  assert.equal(controls.grips.size, 2);
  angle = Math.PI / 4;
  controls.frame(frame, {}, rig);
  assert.ok(Math.abs(turn - 45) < 0.01);
  frame.session.inputSources = [];
  controls.frame(frame, {}, rig);
  assert.equal(controls.busy, false);
  rig.dispose();
});

test("pinch and drag a pedal while steering, then release on tracking loss", () => {
  const model = JSON.parse(readFileSync("../models/default.json"));
  model.parts.at(-1).children = model.parts
    .at(-1)
    .children.filter((p) => p.shape !== "text");
  model.parts.push({
    shape: "box",
    mat: "steel",
    at: [-150, -110, 0],
    size: [40, 50, 12],
    control: { kind: "pedal", button: 6, id: "brake" },
  });
  const rig = build(model),
    root = new Group(),
    handle = new Mesh();
  root.add(handle, rig.model);
  const xr = new Controls(root, handle, () => {});
  xr.placement.initialized = true;
  const source = (x) => ({ hand: { get: (name) => ({ x, name }) } });
  const frame = {
    session: { inputSources: [source(-0.15), source(0.142)] },
    getViewerPose: () => ({}),
    getJointPose: ({ x, name }) => ({
      transform: {
        position: { x, y: x < 0 ? y : 0, z: name === "thumb-tip" ? 0.005 : 0 },
        orientation: new Quaternion(),
      },
    }),
  };
  let y = -0.11;
  xr.frame(frame, {}, rig);
  y -= 0.035;
  xr.frame(frame, {}, rig);
  assert.equal(xr.grips.size, 1);
  const pedal = rig.controls.at(-1);
  assert.ok(Math.abs(pedal.value - 0.5) < 0.001);
  rig.press([]);
  assert.ok(Math.abs(pedal.mesh.position.z + 6) < 0.01);
  frame.session.inputSources = [];
  xr.frame(frame, {}, rig);
  assert.equal(pedal.value, 0);
  assert.equal(xr.busy, false);
  rig.dispose();
});
