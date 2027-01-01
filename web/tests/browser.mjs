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
sleep 0.5
cp "$TMPDIR/flight.json" draft.json
sleep 4
cp draft.json final.json
echo '{"type":"turn.completed"}'
`,
  { mode: 0o700 },
);
const b = await chromium.launch({
  channel: process.env.CHROME_CHANNEL || "chrome",
  args: [
    "--enable-unsafe-swiftshader",
    "--use-fake-device-for-media-stream",
    "--use-fake-ui-for-media-stream",
  ],
});
const server = spawn("../bin/rig", [], {
  env: {
    ...process.env,
    RIG_DATA: dir,
    RIG_SPRITE: "0",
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
window.device=new IWER.XRDevice({...IWER.metaQuest3,userAgent:navigator.userAgent})
device.installRuntime({forceInstall:true})
window.SpeechRecognition=class {
 start(){window.recording=true;this.onaudiostart()}
 abort(){window.recording=false}
 stop(){
 window.recording=false
 this.onresult({results:[{isFinal:true,0:{transcript:"Change to a flight stick"}}]})
 this.onend()
 }
}
`,
  });
  await p.goto(base);
  await p.waitForSelector("#status.online");
  const entrance = await p.locator("main.ready").evaluate(async (main) => {
    const animations = main.getAnimations({ subtree: true });
    const timings = animations.map(({ effect, id, animationName }) => ({
      animationName,
      target: id || effect.target.id || effect.target.tagName,
      delay: effect.getComputedTiming().delay,
      end: effect.getComputedTiming().endTime,
    }));
    await Promise.all(animations.map((animation) => animation.finished));
    return timings;
  });
  const icons = entrance.filter((a) => a.animationName === "controller-in");
  assert.equal(icons.length, 3);
  assert.ok(icons[0].delay < icons[1].delay && icons[1].delay < icons[2].delay);
  const intro = entrance.filter((a) => a.animationName !== "controller-in");
  assert.deepEqual(
    intro.map((a) => a.target),
    ["intro", "DIV", "view", "designer-in"],
  );
  assert.ok(intro[0].delay < intro[1].delay);
  assert.ok(intro[1].end <= intro[2].delay);
  assert.equal(intro[2].end, intro[3].delay);
  const slider = p.locator("#sensitivity");
  assert.ok(await slider.isHidden());
  assert.equal(
    await p.getByRole("button", { name: "Delete controller" }).count(),
    0,
  );
  assert.ok(await p.getByRole("button", { name: "Next version" }).isDisabled());
  assert.ok(
    await p.getByRole("button", { name: "Next controller type" }).isDisabled(),
  );
  assert.equal(await p.textContent("#library-title"), "Racing wheel V1 / 1");
  const bar = p.locator("#library");
  const compact = await bar.boundingBox();
  assert.ok(compact.height < compact.width / 6);
  assert.equal(await bar.getByRole("button", { name: /browse/i }).count(), 0);
  for (const fraction of [0.25, 0.79]) {
    await p.mouse.click(
      compact.x + compact.width * fraction,
      compact.y + compact.height / 2,
    );
    assert.equal((await bar.boundingBox()).height, compact.height);
    assert.ok(await p.locator("#library-picker").isVisible());
    await p.keyboard.press("Escape");
    assert.ok(await p.locator("#library-picker").isHidden());
  }
  const heading = await p.getByRole("heading", { level: 1 }).boundingBox();
  const description = await p.locator(".description").boundingBox();
  assert.ok(heading.y + heading.height <= description.y);
  assert.ok(
    description.y + description.height <
      (await p.locator(".poster").boundingBox()).y,
  );
  const waitForGauge = (opacity) =>
    p.waitForFunction(
      (expected) =>
        getComputedStyle(document.querySelector("#gauge")).opacity === expected,
      opacity,
    );
  await waitForGauge("0");
  await p.mouse.move(715, 460);
  await p.mouse.down();
  await p.mouse.move(690, 325, { steps: 5 });
  await p.waitForFunction(
    () => parseInt(document.querySelector("#degrees").textContent) !== 0,
  );
  await waitForGauge("1");
  await p.mouse.up();
  await waitForGauge("0");
  await p.evaluate(() => {
    window.dispatchEvent(
      new CustomEvent("riglab-input", {
        detail: {
          connected: true,
          raw: { model: "1", axes: [0.5, 0], buttons: [] },
        },
      }),
    );
  });
  await waitForGauge("1");
  await p.evaluate(() => window.dispatchEvent(new Event("riglab-stop")));
  await waitForGauge("0");
  const vrPreview = p.getByRole("button", { name: "Open this in VR" });
  assert.ok(await vrPreview.isVisible());
  assert.ok(await vrPreview.isDisabled());
  assert.ok((await vrPreview.boundingBox()).x >= compact.x + compact.width);
  await p.mouse.wheel(0, -100);
  await p.mouse.dblclick(120, 400);
  assert.equal(await p.locator("#brief").count(), 0);

  assert.equal(
    await p.getByRole("button", { name: "Controls", exact: true }).count(),
    0,
  );
  assert.ok(await p.locator("#monitor").isHidden());
  assert.equal(await p.getAttribute("#owner", "title"), null);
  await p.click("#owner");
  assert.match(await p.innerText("#access"), /\?token=/);
  assert.equal(await p.locator("#access input").count(), 0);
  await p.goto(base + "/?token=invalid&keep=1#mac");
  await p.waitForSelector("#access[open] [role=alert]");
  assert.match(await p.innerText("#access [role=alert]"), /Token rejected/);
  assert.equal(p.url(), base + "/?keep=1#mac");
  async function unlock() {
    await p.goto(base + "/?token=test-only");
    await p.waitForSelector("#owner[aria-label='Lock designer']");
    await p.waitForSelector("#status.online");
    assert.equal(p.url(), base + "/");
  }
  await unlock();
  await p.locator("#view").evaluate(async (view) => {
    await Promise.all(view.getAnimations().map((a) => a.finished));
  });
  await p.mouse.move(842, 535);
  await p.mouse.down();
  await p.waitForFunction(() => window.recording);
  await p.evaluate(() => window.dispatchEvent(new Event("blur")));
  await p.mouse.up();
  assert.equal(await p.evaluate(() => window.recording), false);
  await p.locator("#run").focus();
  await p.keyboard.down("Space");
  await p.waitForFunction(() => window.recording);
  await p.evaluate(() => window.dispatchEvent(new Event("blur")));
  await p.keyboard.up("Space");
  assert.equal(await p.evaluate(() => window.recording), false);
  let tasks = 0,
    uploads = 0;
  p.on("request", (r) => {
    if (r.url() === base + "/api/tasks") tasks++;
  });
  await p.click("#owner");
  await p.route("**/api/owner/check", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      headers: { ...response.headers(), "X-Rig-Voice": "deepgram" },
    });
  });
  const longPrompt =
    "Change to a flight stick with two red triggers and a comfortable black grip.";
  await p.route("**/api/transcribe", async (route) => {
    uploads++;
    const req = route.request();
    assert.match(req.headers()["content-type"], /^audio\/webm/);
    assert.equal(req.headers().authorization, "Bearer test-only");
    assert.ok(req.postDataBuffer().length > 0);
    await route.fulfill({ json: { transcript: longPrompt } });
  });
  await unlock();
  await p.evaluate(() => {
    const proto = CanvasRenderingContext2D.prototype;
    const draw = proto.fillText;
    proto.fillText = function (text, ...args) {
      draw.call(this, text, ...args);
      if (/^[▁-█]{9}$/.test(text) && /[▂-█]/.test(text)) {
        window.sawMicLevel = true;
        proto.fillText = draw;
      }
    };
  });
  await p.locator("#run").focus();
  await p.keyboard.down("Space");
  await p.waitForFunction(() =>
    document.querySelector("#progress").textContent.includes("Listening"),
  );
  await p.waitForFunction(() => window.sawMicLevel);
  assert.equal(uploads, 0);
  await p.keyboard.up("Space");
  await p.waitForFunction(
    (text) => document.querySelector("#progress").textContent === text,
    longPrompt,
  );
  assert.equal(uploads, 1);
  await p.locator("#page").press("Enter");
  await p.locator("#discard").press("Enter");
  await p.waitForSelector("#run:not([hidden])", { state: "attached" });
  assert.equal(tasks, 0);
  await p.click("#owner");
  await p.unroute("**/api/owner/check");
  await unlock();
  assert.equal(await bar.locator('[aria-label="Settings"]').count(), 0);
  await p.goto(base + "/#controls");
  await p.waitForSelector("#dialog[open]");
  await p.locator("#wasd").check();
  await slider.press("ArrowRight");
  await p.click("#dialog [aria-label=Close]");
  assert.equal(await p.textContent("#sensitivity-value"), "1.05×");
  assert.equal(
    await p.evaluate(() => localStorage.getItem("rig-sensitivity")),
    "1.05",
  );
  assert.equal(await p.isVisible("#enter"), false);
  await p.evaluate(() => {
    const media = navigator.mediaDevices;
    const original = media.getUserMedia;
    media.getUserMedia = ({ audio }) => {
      if (!audio) throw Error("Expected microphone request");
      media.getUserMedia = original;
      return new Promise((resolve) => {
        window.allowMic = () =>
          resolve({
            getTracks: () => [{ stop: () => (window.micReleased = true) }],
          });
      });
    };
    document.querySelector("#enter").click();
  });
  assert.equal(await p.evaluate(() => !!device.activeSession), false);
  await p.evaluate(() => window.allowMic());
  assert.equal(await p.evaluate(() => window.micReleased), true);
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
  // The gear is available inside MR.
  await point(0.282, -0.49, 1);
  await point(0.282, -0.49, 0);
  assert.equal(await bar.locator('[aria-label="Controllers"]').count(), 1);
  // Drag beyond both ends of the slider on the repositioned rig.
  await point(0.13, -0.49, 1);
  await point(-0.02, -0.49, 1);
  await p.waitForFunction(
    () => localStorage.getItem("rig-sensitivity") === "0.25",
  );
  await point(0.29, -0.49, 1);
  await point(0.29, -0.49, 0);
  await p.waitForFunction(
    () => localStorage.getItem("rig-sensitivity") === "2",
  );
  await point(0.13, -0.57, 1);
  assert.equal(await p.locator("#wasd").isChecked(), false);
  await point(0.13, -0.57, 0);
  assert.equal(await slider.inputValue(), "2");
  // Grip the right edge of the newly placed rim while a draft arrives.
  await p.evaluate(() => {
    const hand = device.controllers.right;
    hand.position.set(0.13 + 0.142, device.position.y - 0.22, -0.51);
    hand.updateButtonValue("squeeze", 1);
  });
  await p.waitForTimeout(650);
  // Drag the robot left and hold BUILD to speak in MR.
  async function point(x, y, trigger) {
    await p.evaluate(
      ([x, y, trigger]) => {
        const c = device.controllers.left;
        c.position.set(x, device.position.y + y, -0.2);
        c.updateButtonValue("trigger", trigger);
      },
      [x, y, trigger],
    );
    await p.waitForTimeout(330);
  }
  await point(0.36, 0, 1);
  await point(0.29, 0, 1);
  await point(0.29, 0, 0);
  await point(0.27, -0.19, 1);
  await p.waitForFunction(() => window.recording);
  await point(0.27, -0.19, 0);
  await p.waitForFunction(
    () =>
      document.querySelector("#progress").textContent ===
      "Change to a flight stick",
  );
  assert.equal(tasks, 0);
  await point(0.31, -0.19, 1);
  await point(0.31, -0.19, 0);
  assert.equal(tasks, 0);
  assert.equal(await p.locator("#run").getAttribute("hidden"), null);
  await point(0.27, -0.19, 1);
  await point(0.27, -0.19, 0);
  await p.waitForFunction(
    () =>
      document.querySelector("#progress").textContent ===
      "Change to a flight stick",
  );
  assert.equal(tasks, 0);
  const taskResponse = p.waitForResponse(
    (r) => r.url() === base + "/api/tasks",
  );
  await point(0.235, -0.19, 1);
  await point(0.235, -0.19, 0);
  assert.equal(tasks, 1);
  const task = await taskResponse;
  assert.equal(task.status(), 202);
  assert.equal(
    task.request().postDataJSON().prompt,
    "Change to a flight stick",
  );
  await p.waitForFunction(
    () => document.querySelector("#status").textContent === "Designing…",
  );
  assert.match(await p.textContent("#progress"), /AGENT ACTIVE/);
  await p.waitForTimeout(900);
  assert.equal(await p.textContent("#name"), "Apex GT");
  await p.evaluate(() =>
    device.controllers.right.updateButtonValue("squeeze", 0),
  );

  await p.waitForFunction(
    () =>
      document.querySelector("#draft:not([hidden])")?.textContent === "Draft 1",
  );
  await p.waitForFunction(() =>
    /draft\.json\s+\d+:\d+\s+\+\d+ -\d+.* [+-] /.test(
      document.querySelector("#progress").textContent,
    ),
  );
  await p.locator("#draft").waitFor({ state: "hidden" });
  assert.ok(await p.locator("#name").isHidden());
  assert.match(
    await p.textContent("#progress"),
    /^BUILD COMPLETE\s+talk to and describe a game controller you want to build$/,
  );
  assert.equal(await p.textContent("#name"), "Apex Flight");
  assert.equal(await p.textContent("#kind"), "Flight\nstick");
  assert.ok(
    await p.evaluate(() => device.activeSession === window.sessionBefore),
  );
  // Switch back to the library in MR and select both models without exiting.
  await point(0.282, -0.37, 1);
  await point(0.282, -0.37, 0);
  assert.ok(await slider.isHidden());
  await point(0.11, -0.37, 1);
  await point(0.11, -0.37, 0);
  await point(0.078, -0.43, 1);
  await point(0.078, -0.43, 0);
  await p.waitForFunction(
    () => document.querySelector("#name").textContent === "Apex GT",
  );
  assert.equal(await p.textContent("#kind"), "Racing\nwheel");
  await point(0.11, -0.49, 1);
  await point(0.11, -0.49, 0);
  await point(0.182, -0.55, 1);
  await point(0.182, -0.55, 0);
  await p.waitForFunction(
    () => document.querySelector("#name").textContent === "Apex Flight",
  );
  assert.ok(
    await p.evaluate(() => device.activeSession === window.sessionBefore),
  );
  await p.evaluate(() => device.activeSession.end());
  await p.evaluate(() => localStorage.removeItem("rig-pose"));
  await p.reload();
  await p.waitForSelector("#status.online");
  assert.equal(await p.getAttribute("#owner", "aria-label"), "Access");
  await p
    .locator("#progress")
    .filter({
      hasText:
        /^Online\s+talk to and describe a game controller you want to build$/,
    })
    .waitFor({ state: "attached" });
  assert.equal(await p.textContent("#name"), "Apex Flight");
  assert.equal(await p.isVisible("#enter"), false);
  await p.evaluate(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      window.micDenied = true;
      throw new DOMException("Denied", "NotAllowedError");
    };
    document.querySelector("#enter").click();
  });
  assert.equal(await p.evaluate(() => window.micDenied), true);
  await p.waitForFunction(() => device.activeSession?.inputSources.length > 0);
  await p.waitForTimeout(700);
  assert.equal(
    await p.evaluate(() => localStorage.getItem("rig-sensitivity")),
    "2",
  );
  assert.equal(await slider.inputValue(), "2");
  assert.equal(await p.textContent("#sensitivity-value"), "2.00×");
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
  assert.equal(await bar.locator('[aria-label="Settings"]').count(), 0);
  assert.ok(await p.locator("#monitor").isHidden());
  await p.goto(base + "/#controls");
  await p.waitForSelector("#dialog[open]");
  assert.ok(await p.locator("#monitor").isVisible());
  await p.click("#forget");
  await p.waitForFunction(
    () => document.querySelector("#forget").textContent === "Placement reset",
  );
  assert.equal(
    await p.evaluate(async () => await (await fetch("/api/placement")).json()),
    null,
  );
  await p.click("#dialog [aria-label=Close]");

  const peer = await b.newPage();
  await peer.goto(base);
  await peer.waitForSelector("#status.online");
  const select = async (page, name) =>
    page.getByRole("button", { name, exact: true }).click();
  assert.equal(await p.textContent("#library-title"), "Flight stick V1 / 1");
  const publicWrites = [];
  p.on("request", (r) => {
    if (r.url() === base + "/api/controllers" && r.method() !== "GET")
      publicWrites.push(r.method());
  });
  const catalog = async () =>
    (await p.request.get(base + "/api/controllers")).json();
  const before = await catalog();
  await select(p, "Previous controller type");
  await p.waitForFunction(
    () => document.querySelector("#name").textContent === "Apex GT",
  );
  assert.equal(await peer.textContent("#name"), "Apex Flight");
  await select(p, "Controller library");
  assert.equal(await p.locator("#picker-list button").count(), 2);
  await select(p, "Versions");
  assert.equal(await p.locator("#picker-list button").count(), 1);
  await select(p, "Controllers");
  await select(p, "Apex Flight");
  await p.waitForFunction(
    () => document.querySelector("#name").textContent === "Apex Flight",
  );
  assert.deepEqual(await catalog(), before);
  assert.deepEqual(publicWrites, []);
  await unlock();
  await p.emulateMedia({ reducedMotion: "reduce" });
  await peer.evaluate(() => {
    const observer = new MutationObserver(() => {
      const layer = document.querySelector(".ticker");
      if (!layer) return;
      observer.disconnect();
      window.tickerSeen = layer.getAnimations({ subtree: true }).length;
    });
    observer.observe(document.querySelector(".poster"), { childList: true });
  });
  await select(p, "Previous controller type");
  await peer.waitForFunction(
    () => document.querySelector("#name").textContent === "Apex GT",
  );
  assert.ok(await peer.evaluate(() => window.tickerSeen > 1));
  assert.equal(await p.locator(".ticker").count(), 0);
  await peer.locator(".ticker").waitFor({ state: "detached" });
  assert.equal(await peer.textContent("#kind"), "Racing\nwheel");
  assert.ok(
    await peer
      .locator("#kind")
      .evaluate((el) => getComputedStyle(el).opacity === "1"),
  );
  assert.ok(
    await peer
      .getByRole("button", { name: "Next controller type" })
      .isEnabled(),
  );
  const type = await p.locator("#library").boundingBox();
  await p.mouse.move(type.x + type.width * 0.33, type.y + type.height / 2);
  await p.mouse.down();
  await p.mouse.move(type.x + type.width * 0.15, type.y + type.height / 2);
  await p.mouse.up();
  await peer.waitForFunction(
    () => document.querySelector("#name").textContent === "Apex Flight",
  );
  await p.click("#owner");
  for (const page of [p, peer]) {
    assert.ok(
      await page
        .getByRole("button", { name: "Next controller type" })
        .isEnabled(),
    );
    assert.equal(
      await page.getByRole("button", { name: "Delete controller" }).count(),
      0,
    );
  }
  await unlock();
  await select(p, "Delete controller");
  await p.click("#owner");
  assert.equal(await p.getByRole("button", { name: /^Delete/ }).count(), 0);
  await unlock();
  await select(p, "Delete controller");
  await select(p, "Cancel");
  await select(p, "Delete controller");
  await select(p, "Delete");
  await peer.waitForFunction(
    () => document.querySelector("#name").textContent === "Apex GT",
  );
  assert.ok(
    await peer
      .getByRole("button", { name: "Next controller type" })
      .isDisabled(),
  );
  await peer.close();
  // A second voice prompt can be reviewed and queued during a live build.
  await unlock();
  const first = await p.request.post(base + "/api/tasks", {
    headers: { Authorization: "Bearer test-only" },
    data: { prompt: "First change" },
  });
  assert.equal(first.status(), 202);
  const progress = p.locator("#progress");
  await p.waitForFunction(() =>
    document.querySelector("#progress").textContent.includes("AGENT ACTIVE"),
  );
  assert.doesNotMatch(await progress.textContent(), /queue/i);
  await p.locator("#run").focus();
  await p.keyboard.down("Space");
  await p.waitForFunction(() => window.recording);
  await p.keyboard.up("Space");
  await p.waitForSelector("#confirm:not([hidden])", { state: "attached" });
  await p.waitForSelector("#draft:not([hidden])", { state: "attached" });
  const queued = p.waitForResponse((r) => r.url() === base + "/api/tasks");
  await p.locator("#confirm").press("Enter");
  assert.equal((await queued).status(), 202);
  await p.waitForFunction(() =>
    document.querySelector("#status").textContent.includes("1 queued"),
  );
  await p.waitForFunction(() =>
    /\d+:\d{2}/.test(document.querySelector("#progress").textContent),
  );
  assert.doesNotMatch(await progress.textContent(), /queue/i);
  await p.waitForSelector("#status.online");
  await p.waitForFunction(() =>
    document.querySelector("#library-title").textContent.includes("V2 / 2"),
  );

  await p.setViewportSize({ width: 390, height: 844 });
  assert.ok((await p.locator("#run").boundingBox()).x < 0);
  const phone = await b.newPage({
    isMobile: true,
    hasTouch: true,
    reducedMotion: "reduce",
  });
  phone.setDefaultTimeout(10000);
  phone.on("pageerror", (e) => errors.push(e));
  await phone.addInitScript(() => {
    window.SpeechRecognition = class {
      start() {
        this.onaudiostart();
      }
      abort() {}
      stop() {
        this.onresult({
          results: [{ isFinal: true, 0: { transcript: "Mobile build" } }],
        });
        this.onend();
      }
    };
  });
  const prompts = [];
  await phone.route("**/api/tasks", (route) => {
    prompts.push(route.request().postDataJSON().prompt);
    return route.fulfill({ status: 202 });
  });
  await phone.goto(base + "/?token=test-only");
  await phone.waitForSelector("#owner.unlocked");
  await phone.waitForSelector("#status.online");
  const run = phone.locator("#run");
  for (const [width, height] of [
    [390, 844],
    [844, 390],
    [320, 568],
    [568, 320],
    [375, 667],
  ]) {
    await phone.setViewportSize({ width, height });
    const key = await run.boundingBox();
    const library = await phone.locator("#library").boundingBox();
    assert.ok(key.height >= 44 && key.y + key.height <= height);
    assert.ok(Math.abs(key.x + key.width / 2 - width / 2) < 1);
    assert.ok(library.y + library.height <= key.y);
    await phone
      .getByRole("button", { name: "Version list", exact: true })
      .tap();
    const picker = await phone.locator("#library-picker").boundingBox();
    assert.ok(
      picker &&
        picker.y >= 0 &&
        picker.x >= 0 &&
        picker.x + picker.width <= width,
    );
    assert.equal(await phone.locator("#picker-list button").count(), 2);
    await phone.locator("#close-picker").tap();
    const vr = await phone.locator("#vr-preview").boundingBox();
    assert.ok(vr.y >= key.y + key.height && vr.y + vr.height <= height);
    assert.ok(await phone.locator("#vr-preview").isDisabled());
    const github = await phone.locator("#github").boundingBox();
    const lock = await phone.locator("#owner").boundingBox();
    assert.ok(github.x >= 0 && github.x + github.width <= lock.x);
    assert.ok(lock.x + lock.width <= key.x - 4);
    for (const icon of [github, lock]) {
      assert.equal(icon.y + icon.height / 2, key.y + key.height / 2);
    }
    const gauge = await phone.locator("#gauge").boundingBox();
    assert.ok(gauge.x >= key.x + key.width);
    const copy = phone.locator(".description");
    assert.ok(await copy.locator(".examples").isVisible());
    assert.ok(await copy.locator("p").last().isVisible());
    const titleWidth = await phone.locator("h1").evaluate((title) => {
      const range = document.createRange();
      range.selectNodeContents(title);
      return range.getBoundingClientRect().width;
    });
    assert.ok(
      Math.abs((await copy.boundingBox()).width - titleWidth) < 1,
      `Subtitle should match the title width at ${width}×${height}`,
    );
    const fullyVisible = await copy.evaluate((el) => {
      const { top, bottom } = el.getBoundingClientRect();
      return (
        top >= 0 &&
        bottom <= innerHeight &&
        el.scrollWidth <= el.clientWidth &&
        el.scrollHeight <= el.clientHeight &&
        el.lastElementChild.getBoundingClientRect().bottom <= bottom + 1
      );
    });
    assert.ok(
      fullyVisible,
      `Description must fit without scrolling at ${width}×${height}`,
    );
  }
  await phone.setViewportSize({ width: 390, height: 844 });
  const cdp = await phone.context().newCDPSession(phone);
  const touch = (type, ...touchPoints) =>
    cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
  const build = await run.boundingBox();
  const center = { x: 195, y: build.y + build.height / 2 };
  await touch("touchStart", center);
  await phone.waitForSelector("#run.held");
  await touch("touchCancel");
  await phone.waitForSelector("#run:not(.held)");
  await touch("touchStart", center);
  await phone.waitForSelector("#run.held");
  await touch("touchEnd");
  await phone.waitForSelector("#confirm");
  assert.ok(await run.isHidden());
  const accept = await phone.locator("#confirm").boundingBox();
  const reject = await phone.locator("#discard").boundingBox();
  assert.ok(accept.x < reject.x);
  assert.equal(accept.width, reject.width);
  assert.equal(accept.y, build.y);
  await phone.tap("#discard");
  await run.waitFor();
  assert.deepEqual(prompts, []);
  // Hold the robot's key, then confirm from the bottom row.
  await touch("touchStart", { x: 128, y: 430 });
  await phone.waitForSelector("#run.held");
  await touch("touchEnd");
  const submitted = phone.waitForResponse("**/api/tasks");
  await phone.tap("#confirm");
  await submitted;
  await run.waitFor();
  assert.deepEqual(prompts, ["Mobile build"]);
  await phone.evaluate(() => document.body.classList.add("quest"));
  assert.ok(await run.isHidden());
  assert.ok(await phone.locator("#vr-preview").isHidden());
  await phone.close();

  assert.deepEqual(errors, []);
  console.log(
    "Passed robot drag, designer unlock, MR voice, submission, preview, XR placement, model swap, session continuity, reload and reset.",
  );
} finally {
  server.kill();
  await b.close();
  rmSync(dir, { recursive: true, force: true });
}
