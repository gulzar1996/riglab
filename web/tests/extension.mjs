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
  let pending;
  if (managed)
    createInterface({ input: bridge.stdout }).on("line", (line) => {
      if (line.startsWith("pending ")) pending = line.slice(8);
    });

  cpSync("../extension", ext, { recursive: true });
  const manifest = JSON.parse(readFileSync(join(ext, "manifest.json")));
  manifest.host_permissions = ["http://127.0.0.1/*"];
  writeFileSync(join(ext, "manifest.json"), JSON.stringify(manifest));
  const script = join(ext, "worker.js");
  writeFileSync(
    script,
    readFileSync(script, "utf8").replace(":8787/", ":" + output + "/") +
      "\nglobalThis.enable=toggle;",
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
  async function enable(url) {
    await worker.evaluate(async (url) => {
      const tab = (await chrome.tabs.query({})).find((t) => t.url === url);
      await globalThis.enable(tab.id);
    }, url);
  }
  const game = await context.newPage();
  await game.goto(base + "/tester.html");
  await enable(game.url());
  const q = await context.newPage();
  q.on("console", (m) => {
    if (m.type() === "error") console.log(m.text().slice(0, 200));
  });
  q.on("pageerror", (e) => console.log(e));
  await q.addInitScript({
    content:
      readFileSync("node_modules/iwer/build/iwer.js", "utf8") +
      `
window.device=new IWER.XRDevice(IWER.metaQuest3)
device.installRuntime({forceInstall:true})
window.WebSocket=class extends WebSocket {constructor(url,...args){
super(!${managed} && url.endsWith('/input')?'wss://127.0.0.1:${input}/input':url,...args)

if(url.endsWith('/input'))this.addEventListener("message",e=>window.pair=e.data)
}
send(data){if(this.url.endsWith('/input'))window.sent=true;super.send(data)}}
`,
  });
  if (managed) {
    await q.goto(base + "/#mac");
    await q.locator("#mac-code").fill("z6j");
    const link = "https://192.168.178.27:8443/mac/";
    assert.equal(await q.locator("#mac-target").textContent(), link);
    await q.route(link, (route) =>
      route.fulfill({ contentType: "text/html", body: "Mac bridge" }),
    );
    await q.locator("#mac-connect button").click();
    await q.waitForURL(link);
  }
  await q.goto(managed ? "https://127.0.0.1:" + input + "/mac/" : base);
  await q.waitForFunction(
    () => window.device.activeSession?.inputSources.length,
  );
  if (managed) {
    await q.waitForFunction(() => window.pair?.startsWith("pending "));
    assert.match(pending, /^\d{6}$/);
    assert.equal(await q.evaluate(() => window.pair), "pending " + pending);
    assert.equal(await q.evaluate(() => !!window.sent), false);
    bridge.stdin.write("approve " + pending + "\n");
    await q.waitForFunction(() => window.pair === "approved");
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
    chrome.storage.local.set({ settings: { map: { "#0": 3 } } }),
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
    Array.from(navigator.getGamepads()).some((p) => p?.axes[0] < -0.05),
  );
  await q.evaluate(() => device.activeSession.end());
  await game.waitForFunction(
    () =>
      !Array.from(navigator.getGamepads()).some(
        (p) => p?.id === "Riglab Virtual Controller",
      ),
  );
  assert.equal(await game.locator("pre").count(), 1);
  console.log(
    "Passed Quest auto-entry, bridge, extension, trigger, remap and disconnect",
  );
} finally {
  await context?.close();
  for (const p of processes) p.kill();
  rmSync(dir, { recursive: true, force: true });
}
