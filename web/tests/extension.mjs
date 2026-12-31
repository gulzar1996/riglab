import { chromium } from "playwright";
import {
  cpSync,
  readFileSync,
  writeFileSync,
  mkdtempSync,
  rmSync,
} from "node:fs";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { once } from "node:events";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
async function port() {
  const s = createServer().listen(0, "127.0.0.1");
  await once(s, "listening");
  const p = String(s.address().port);
  s.close();
  return p;
}
const dir = mkdtempSync(join(tmpdir(), "rigpad-")),
  ext = join(dir, "extension");
const input = await port(),
  output = await port(),
  addr = "127.0.0.1:" + (await port()),
  base = "http://" + addr;
const processes = [];
const managed = process.argv.includes("--managed");
function start(name, env, args = []) {
  const proc = spawn(resolve("../bin/" + name), args, {
    cwd: dir,
    env: { PATH: process.env.PATH, ...env },
    stdio: managed ? ["pipe", "pipe", "inherit"] : "inherit",
  });
  processes.push(proc);
  return proc;
}
let context;
try {
  start(
    "rig",
    { RIG_ADDR: addr, RIG_DATA: join(dir, "store") },
    managed ? ["-managed-seed", resolve("../models/default.json")] : [],
  );
  const bridge = start(
    "bridge",
    {
      RIG_LOCAL_PORT: addr.split(":")[1],
      RIG_MAC_IP: "127.0.0.1",
      RIG_HEADSET_IP: "127.0.0.1",
      RIG_SPRITE_ORIGIN: base,
      RIG_INPUT_PORT: input,
      RIG_OUTPUT_PORT: output,
    },
    managed ? ["-managed", "127.0.0.1/32"] : [],
  );
  let connected = false;
  if (managed)
    createInterface({ input: bridge.stdout }).on("line", (line) => {
      if (line === "connected") connected = true;
    });

  cpSync("../extension", ext, { recursive: true });
  const script = join(ext, "worker.js");
  writeFileSync(
    script,
    readFileSync(script, "utf8").replace(":8787/", ":" + output + "/"),
  );
  context = await chromium.launchPersistentContext(join(dir, "profile"), {
    channel: "chromium",
    ignoreHTTPSErrors: true,
    args: [
      "--enable-unsafe-swiftshader",
      "--disable-background-timer-throttling",
      "--disable-renderer-backgrounding",
      "--disable-extensions-except=" + ext,
      "--load-extension=" + ext,
    ],
  });
  context.setDefaultTimeout(15000);
  const worker =
    context.serviceWorkers()[0] ||
    (await context.waitForEvent("serviceworker"));
  console.log(worker.url());
  const game = await context.newPage();
  await game.goto(base + "/tester.html");
  await game.reload();
  const host = await context.newPage();
  const listing = "https://portal.example/";
  const wrapper = "https://embed.example/index.html";
  const race = "https://game.example/play";
  for (const [url, body] of [
    [listing, "<main>Portal</main>"],
    [wrapper, `<iframe allow="gamepad" src="${race}"></iframe>`],
    [
      race,
      "<script>window.read = navigator.getGamepads.bind(navigator)</script>",
    ],
  ])
    await host.route(url, (route) =>
      route.fulfill({ contentType: "text/html", body }),
    );
  await host.goto(listing);
  await host.evaluate(() => {
    window.received = false;
    window.addEventListener("riglab-input", () => (window.received = true));
  });
  await host.setContent(`<iframe allow="gamepad" src="${wrapper}"></iframe>`);
  const driver = host.frame({ url: race });
  const q = await context.newPage();
  q.on("console", (m) => {
    if (m.type() === "error") console.log(m.text().slice(0, 200));
  });
  q.on("pageerror", (e) => console.log(e));
  await q.addInitScript({
    content:
      readFileSync("node_modules/iwer/build/iwer.js", "utf8") +
      `
localStorage.setItem("rig-sensitivity", "2");
window.device=new IWER.XRDevice(IWER.metaQuest3)
device.installRuntime({forceInstall:true})
navigator.mediaDevices.getUserMedia = async () => ({
  getTracks: () => [{ stop: () => (window.micReleasedBeforeEntry = !device.activeSession) }],
});
window.WebSocket=class extends WebSocket {constructor(url,...args){
if(url.endsWith('/input'))window.inputURL=url;
const reject=${managed} && !url.includes('192.168.178.27:8443') && !url.includes('127.0.0.1:${input}');
super(url.endsWith('/input')?'wss://127.0.0.1:${input}/'+(reject?'unavailable':'input'):url,...args)


}
send(data){
  if(this.url.endsWith('/input')){
    window.sent=true;
    if(window.arcadeFrame) data=JSON.stringify({...JSON.parse(data), ...window.arcadeFrame});
  }
  super.send(data)
}}
`,
  });
  if (managed) {
    await q.goto(base);
    await q.waitForFunction(
      () => document.querySelector("#name").textContent !== "Loading…",
    );
    assert.ok(!(await q.evaluate(() => device.activeSession)));
    assert.ok(await q.locator("#library").isHidden());
    assert.ok(await q.locator("#pair").isHidden());
    assert.ok(await q.locator("#intro").isVisible());
    assert.ok(await q.locator(".poster").isVisible());
    assert.ok(
      !(await q.evaluate(
        () => window.inputURL || window.micReleasedBeforeEntry,
      )),
    );
    await q.getByRole("button", { name: "Open in VR" }).click();
    await q.waitForSelector("#pair[open]");
    assert.ok(
      await q.evaluate(
        () => window.micReleasedBeforeEntry && !device.activeSession,
      ),
    );
    await q.locator("#mac-code").fill("zz");
    await q.locator("#mac-connect button").click();
    assert.ok(await q.locator("#mac-code:invalid").count());
    await q.locator("#mac-code").fill("z6j");
    assert.equal(
      await q.locator("#mac-target").textContent(),
      "192.168.178.27:8443",
    );
    assert.equal(
      await q.locator("#mac-check").getAttribute("href"),
      "https://192.168.178.27:8443/health",
    );

    await q.locator("#mac-connect button").click();
  } else {
    await q.goto(base);
    await q.waitForFunction(
      () => document.querySelector("#name").textContent !== "Loading…",
    );
    await q.locator("#enter").click();
  }
  await q.waitForFunction(
    () => window.device.activeSession?.inputSources.length,
  );
  assert.ok(await q.evaluate(() => window.micReleasedBeforeEntry));
  if (managed) {
    await q.waitForFunction(() => window.sent);
    assert.ok(connected);
    assert.equal(q.url(), base + "/");
    assert.equal(
      await q.evaluate(() => window.inputURL),
      "wss://192.168.178.27:8443/input",
    );
    assert.equal(
      await q.evaluate(() => localStorage.getItem("rig-mac-code")),
      "z6j",
    );
    assert.ok(await q.locator("#pair").isHidden());
  }
  await q.waitForTimeout(500);
  await q.evaluate(() => {
    device.controllers.right.position.set(
      0.142,
      device.position.y - 0.22,
      -0.51,
    );
    device.controllers.right.updateButtonValue("trigger", 0.75);
    device.controllers.right.updateButtonValue("a-button", 1);
  });
  await game.waitForFunction(() =>
    Array.from(navigator.getGamepads()).some(
      (p) => p?.buttons[7].value === 0.75 && p.buttons[0].pressed,
    ),
  );
  await worker.evaluate(() =>
    chrome.storage.local.set({ settings: { scale: 0.25, map: { "#0": 3 } } }),
  );
  await game.waitForFunction(() =>
    Array.from(navigator.getGamepads()).some(
      (p) => p?.buttons[3].pressed && !p.buttons[0].pressed,
    ),
  );
  await q.evaluate(() =>
    device.controllers.right.updateButtonValue("squeeze", 1),
  );
  await q.waitForTimeout(500);
  await q.evaluate(() => (device.controllers.right.position.y += 0.08));
  await game.waitForFunction(() =>
    Array.from(navigator.getGamepads()).some(
      (p) => p?.axes[0] < -0.3 && p.axes[0] > -0.34,
    ),
  );
  await q.evaluate(() =>
    device.controllers.left.updateButtonValue("trigger", 0.5),
  );
  await driver.waitForFunction(() =>
    Array.from(window.read()).some(
      (p) =>
        p?.axes[0] < -0.3 &&
        p.axes[0] > -0.34 &&
        p.buttons[7].value === 0.75 &&
        p.buttons[6].value === 0.5,
    ),
  );
  assert.equal(await host.evaluate(() => window.received), false);
  await worker.evaluate(() => chrome.storage.local.set({ paused: true }));
  for (const frame of [game, driver])
    await frame.waitForFunction(
      () =>
        !Array.from(navigator.getGamepads()).some(
          (p) => p?.id === "Riglab Virtual Controller",
        ),
    );
  await worker.evaluate(() => chrome.storage.local.set({ paused: false }));
  await driver.waitForFunction(() =>
    Array.from(window.read()).some((p) => p?.buttons[7].value === 0.75),
  );
  // Toggle on Quest while the keyboard-only game has focus.
  const popup = await context.newPage();
  const keyboard = await context.newPage();
  await keyboard.route("https://keys.example/", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<input><canvas tabindex="0"></canvas>
      <script>
      window.held = new Set();
      window.downs = [];
      window.addEventListener("keydown", e => { held.add(e.code); downs.push(e.code); });
      window.addEventListener("keyup", e => held.delete(e.code));
      </script>`,
    }),
  );
  await keyboard.goto("https://keys.example/");
  await keyboard.bringToFront();
  await popup.goto(new URL("popup.html", worker.url()).href);
  assert.equal(await popup.locator("#scale").count(), 0);
  assert.equal(await popup.locator("#wasd").count(), 0);
  const override = async (enabled) => {
    await q.evaluate((enabled) => {
      const checkbox = document.querySelector("#wasd");
      if (checkbox.checked !== enabled) checkbox.click();
    }, enabled);
  };
  await game.bringToFront();
  await override(true);
  await game.waitForFunction(() =>
    document.querySelector("pre").textContent.startsWith("WASD"),
  );
  assert.deepEqual(await game.locator("kbd.active").allTextContents(), [
    "A",
    "W",
    "S",
  ]);
  await override(false);
  await game.waitForFunction(
    () =>
      document
        .querySelector("pre")
        .textContent.startsWith("Riglab Virtual Controller") &&
      !document.querySelector("kbd.active"),
  );
  await keyboard.bringToFront();
  await override(true);
  await keyboard.waitForFunction(
    () => held.has("KeyW") && held.has("KeyS") && held.has("KeyA"),
  );
  await keyboard.waitForTimeout(100);
  assert.equal(await keyboard.evaluate(() => downs.length), 3);
  assert.ok(
    await game.evaluate(() =>
      navigator
        .getGamepads()
        .some((p) => p?.id === "Riglab Virtual Controller"),
    ),
  );
  await keyboard.locator("input").focus();
  await keyboard.waitForFunction(() => held.size === 0);
  await keyboard.waitForTimeout(100);
  assert.equal(await keyboard.evaluate(() => downs.length), 3);
  await keyboard.locator("canvas").focus();
  await q.evaluate(() => (device.controllers.right.position.y -= 0.16));
  await keyboard.waitForFunction(() => held.has("KeyD") && !held.has("KeyA"));
  // Exercise the real LAN bridge and keyboard relay with arcade frames.
  await q.evaluate(() => {
    window.arcadeFrame = {
      arcade: true,
      axes: [-1, -1, 0, 0],
      controls: [],
      buttons: Array(17).fill(0),
    };
  });
  await keyboard.waitForFunction(
    () => held.size === 2 && held.has("KeyW") && held.has("KeyA"),
  );
  await q.evaluate(() => {
    window.arcadeFrame.axes.fill(0);
    window.arcadeFrame.controls = [
      { id: "down", button: 13, value: 1 },
      { id: "right", button: 15, value: 1 },
    ];
  });
  await keyboard.waitForFunction(
    () => held.size === 2 && held.has("KeyS") && held.has("KeyD"),
  );
  await q.evaluate(() => {
    window.arcadeFrame.controls = [];
  });
  await keyboard.waitForFunction(() => held.size === 0);
  await q.evaluate(() => delete window.arcadeFrame);
  await override(false);
  await keyboard.waitForFunction(() => held.size === 0);
  await keyboard.waitForFunction(() =>
    navigator.getGamepads().some((p) => p?.buttons[7].pressed),
  );
  const preview = await context.newPage();
  await preview.goto(base + "/#controls");
  await preview.waitForFunction(
    () => document.querySelector("#name").textContent !== "Loading…",
  );
  await preview.locator("#wasd").click();
  await q.waitForFunction(() => document.querySelector("#wasd").checked);
  await keyboard.bringToFront();
  await keyboard.waitForFunction(
    () =>
      held.has("KeyW") &&
      !navigator
        .getGamepads()
        .some((p) => p?.id === "Riglab Virtual Controller"),
  );
  await keyboard.reload();
  await keyboard.waitForFunction(() => held.has("KeyW"));
  await worker.evaluate(() => chrome.storage.local.set({ paused: true }));
  await keyboard.waitForFunction(() => held.size === 0);
  await worker.evaluate(() => chrome.storage.local.set({ paused: false }));
  await keyboard.waitForFunction(() => held.has("KeyW"));
  await q.evaluate(() => device.activeSession.end());
  await keyboard.waitForFunction(() => held.size === 0);
  await game.waitForFunction(
    () =>
      !Array.from(navigator.getGamepads()).some(
        (p) => p?.id === "Riglab Virtual Controller",
      ),
  );
  if (managed) {
    await q.bringToFront();
    await q.reload();
    await q.evaluate(
      () =>
        (navigator.mediaDevices.getUserMedia = async () => {
          window.denied = true;
          throw new DOMException("Denied", "NotAllowedError");
        }),
    );
    await q.locator("#enter").click();
    await q.waitForFunction(() => window.sent);
    assert.ok(
      await q.evaluate(
        () => window.denied && !document.querySelector("#pair").open,
      ),
    );
    assert.equal(
      await q.evaluate(() => window.inputURL),
      "wss://192.168.178.27:8443/input",
    );
    await q.evaluate(() => device.activeSession.end());
    await q.evaluate(() => localStorage.setItem("rig-mac-code", "001"));
    await q.reload();
    await q.locator("#enter").click();
    await q.waitForSelector("#pair[open]");
    assert.equal(await q.locator("#mac-code").inputValue(), "001");
    await q.locator("#pair [aria-label=Close]").click();
    await q.waitForSelector("#enter:enabled");
    assert.ok(!(await q.evaluate(() => device.activeSession)));
    await q.goto("https://127.0.0.1:" + input + "/mac/");
    await q.waitForSelector("#enter:enabled");
    assert.ok(
      !(await q.evaluate(
        () =>
          window.inputURL ||
          window.micReleasedBeforeEntry ||
          device.activeSession,
      )),
    );
    await q.locator("#enter").click();
    await q.waitForFunction(() => window.sent);
    assert.ok(await q.evaluate(() => window.micReleasedBeforeEntry));
    assert.equal(
      await q.evaluate(() => window.inputURL),
      "wss://127.0.0.1:" + input + "/input",
    );
    assert.ok(await q.locator("#enter").isHidden());
    await q.evaluate(() => device.activeSession.end());
    await q.waitForSelector("#enter");
  }
  assert.equal(await game.locator("pre").count(), 1);
  console.log(
    "Passed Quest entry, bridge, extension, trigger, remap and disconnect",
  );
} finally {
  await context?.close();
  for (const p of processes) p.kill();
  rmSync(dir, { recursive: true, force: true });
}
