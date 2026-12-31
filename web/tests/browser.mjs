import { chromium } from "playwright";
import assert from "node:assert/strict";
import {
  readFileSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  copyFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { createServer } from "node:net";
const dir = mkdtempSync(join(tmpdir(), "riglab-"));
const portProbe = createServer().listen(0, "127.0.0.1");
await once(portProbe, "listening");
const addr = "127.0.0.1:" + portProbe.address().port;
portProbe.close();
const base = "http://" + addr;
copyFileSync("tests/flight.json", join(dir, "flight.json"));
writeFileSync(
  join(dir, "codex"),
  `#!/bin/sh
set -eu
cp "$TMPDIR/flight.json" draft.json
sleep 4
cp draft.json final.json
echo '{"type":"turn.completed"}'
`,
  { mode: 0o700 },
);
const b = await chromium.launch({
  channel: process.env.CHROME_CHANNEL || "chrome",
  args: ["--enable-unsafe-swiftshader"],
});
const server = spawn("../bin/rig", [], {
  env: {
    ...process.env,
    RIG_DATA: dir,
    RIG_ADDR: addr,
    RIG_OWNER_TOKEN: "test-only",
    TMPDIR: dir,
    PATH: dir + ":" + process.env.PATH,
  },
});
try {
  await once(server.stderr, "data");
  const p = await b.newPage({ viewport: { width: 1100, height: 800 } });
  p.setDefaultTimeout(15000);
  const errors = [];
  p.on("pageerror", (e) => {
    errors.push(e);
    console.error(e);
  });
  p.on("console", (m) => {
    if (m.type() !== "log") console.log(m.text().slice(0, 200));
  });
  await p.addInitScript({
    content:
      readFileSync("node_modules/iwer/build/iwer.js", "utf8") +
      `
window.device=new IWER.XRDevice(IWER.metaQuest3)
device.installRuntime({forceInstall:true})
`,
  });
  await p.goto(base);
  await p.waitForSelector("#status.online");
  await p.mouse.move(746, 400);
  await p.mouse.down();
  await p.mouse.move(722, 296, { steps: 5 });
  await p.waitForFunction(
    () => parseInt(document.querySelector("#degrees").textContent) !== 0,
  );
  await p.mouse.up();
  await p.click("#plus");
  assert.equal(await p.textContent("#zoom"), "110%");
  await p.click("#reset");
  await p.click("#enter");
  await p.waitForFunction(
    () => window.device.activeSession?.inputSources.length > 0,
  );
  console.log(
    await p.evaluate(() => [
      device.position.y,
      device.activeSession.enabledFeatures,
      device.controllers.right.inputSource.profiles,
    ]),
  );
  await p.evaluate(() => {
    window.sessionBefore = device.activeSession;
  });
  await p.waitForTimeout(900);
  await p.evaluate(() => {
    const c = device.controllers.right;
    c.position.set(0, device.position.y - 0.408, -0.455);
    c.updateButtonValue("squeeze", 1);
  });
  await p.waitForTimeout(700);
  await p.evaluate(() => (device.controllers.right.position.x = 0.13));
  await p.waitForTimeout(700);
  await p.evaluate(() =>
    device.controllers.right.updateButtonValue("squeeze", 0),
  );

  await p.waitForFunction(() => localStorage.getItem("rig-anchor"));
  const pose = await p.evaluate(() =>
    JSON.parse(localStorage.getItem("rig-pose")),
  );
  assert.ok(Math.abs(pose.position[0] - 0.13) < 0.005);
  await p.waitForFunction(
    async () => !!(await (await fetch("/api/placement")).json()),
  );
  // Grip the right edge of the newly placed rim while a draft arrives.
  await p.evaluate(() => {
    const hand = device.controllers.right;
    hand.position.set(0.13 + 0.142, device.position.y - 0.22, -0.51);
    hand.updateButtonValue("squeeze", 1);
  });
  await p.waitForTimeout(650);
  const task = await fetch(base + "/api/tasks", {
    method: "POST",
    headers: {
      Authorization: "Bearer test-only",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ prompt: "Change to a flight stick" }),
  });
  assert.equal(task.status, 202);
  await p.waitForFunction(
    () => document.querySelector("#status").textContent === "Designing…",
  );
  await p.waitForTimeout(900);
  assert.equal(await p.textContent("#name"), "Apex GT");
  await p.evaluate(() =>
    device.controllers.right.updateButtonValue("squeeze", 0),
  );

  await p.waitForFunction(
    () => document.querySelector("#version").textContent === "Draft 1",
  );
  await p.waitForFunction(
    () => document.querySelector("#version").textContent === "Revision 02",
  );
  assert.equal(await p.textContent("#name"), "Apex Flight");
  assert.ok(
    await p.evaluate(() => device.activeSession === window.sessionBefore),
  );
  await p.evaluate(() => device.activeSession.end());
  await p.evaluate(() => localStorage.removeItem("rig-pose"));
  await p.reload();
  await p.waitForSelector("#status.online");
  assert.equal(await p.textContent("#name"), "Apex Flight");
  await p.click("#enter");
  await p.waitForFunction(() => device.activeSession?.inputSources.length > 0);
  await p.waitForTimeout(700);
  // Re-grab the stick's movement handle at the saved horizontal offset.
  await p.evaluate(() => {
    const c = device.controllers.right;
    c.position.set(0.13, device.position.y - 0.282, -0.486);
    c.updateButtonValue("squeeze", 1);
  });
  await p.waitForTimeout(500);
  await p.evaluate(() => (device.controllers.right.position.x = 0.17));
  await p.waitForTimeout(500);
  await p.evaluate(() =>
    device.controllers.right.updateButtonValue("squeeze", 0),
  );
  await p.waitForFunction(() => localStorage.getItem("rig-pose"));
  const savedAgain = await p.evaluate(() =>
    JSON.parse(localStorage.getItem("rig-pose")),
  );
  assert.ok(Math.abs(savedAgain.position[0] - 0.17) < 0.005);
  await p.evaluate(() => device.activeSession.end());
  await p.click("#help");
  await p.click("#forget");
  await p.waitForFunction(
    () => document.querySelector("#forget").textContent === "Placement reset",
  );
  assert.equal(
    await p.evaluate(async () => await (await fetch("/api/placement")).json()),
    null,
  );
  assert.deepEqual(errors, []);
  console.log(
    "Passed preview, XR placement, model swap, session continuity, reload and reset.",
  );
} finally {
  server.kill();
  await b.close();
  rmSync(dir, { recursive: true, force: true });
}
