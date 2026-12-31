const ports = new Set();
let raw = null,
  settings = {},
  timer,
  connected = false;
chrome.storage.local.get("settings").then((x) => (settings = x.settings || {}));
chrome.storage.onChanged.addListener((ch) => {
  if (ch.settings) settings = ch.settings.newValue || {};
});
function publish() {
  const buttons = Array(17).fill(0);
  const map = settings.map || {};
  function add(k, b, v) {
    const target = Object.hasOwn(map, k) ? map[k] : b;
    buttons[target] = Math.max(buttons[target], v);
  }
  raw?.buttons.forEach((v, i) => add("#" + i, i, v));
  raw?.controls.forEach((c) => add(c.id, c.button, c.value));
  const axes = raw?.axes.map((a) => {
    const dead = settings.dead || 0;
    return (
      Math.sign(a) * Math.min(1, Math.max(0, Math.abs(a) - dead) / (1 - dead))
    );
  });
  for (const port of ports.values())
    port.postMessage({ raw, buttons, axes, connected });
}
// Pin the override to one game across focus changes and reloads.
let questOrigin,
  target,
  enabled = false,
  socket;
function selectTab(id) {
  if (!enabled || target != null || id == null) return;
  for (const port of ports)
    if (port.sender.tab.id === id && port.name === "preview") return;
  target = id;
  chrome.tabs
    .sendMessage(id, { action: "wasd", enabled: true })
    .catch(() => {});
}
function selectActiveTab() {
  if (!enabled || target != null) return;
  chrome.tabs
    .query({ active: true, lastFocusedWindow: true })
    .then(([tab]) => selectTab(tab?.id));
}
function mode(on) {
  if (enabled === on) return;
  enabled = on;
  if (on) {
    selectActiveTab();
  } else if (target != null) {
    chrome.tabs
      .sendMessage(target, { action: "wasd", enabled: false })
      .catch(() => {});
    target = undefined;
  }
}
chrome.tabs.onActivated.addListener(selectActiveTab);
chrome.windows.onFocusChanged.addListener(selectActiveTab);
chrome.tabs.onRemoved.addListener((id) => {
  // Keep the closed ID until Quest acknowledges, so the next tab can't inherit the keys.
  if (id === target && connected) socket.send("false");
});
function connect() {
  const ws = (socket = new WebSocket("ws://127.0.0.1:8787/gamepad"));
  ws.onopen = () => {
    connected = true;
    publish();
  };
  ws.onmessage = (e) => {
    clearTimeout(timer);
    raw = JSON.parse(e.data);
    if (raw) {
      questOrigin = raw.origin;
      delete raw.origin;
      mode(raw.wasd === true);
    }
    publish();
    timer = setTimeout(() => {
      raw = null;
      publish();
    }, 250);
  };
  ws.onclose = () => {
    connected = false;
    mode(false);
    raw = null;
    publish();
    setTimeout(connect, 1800);
  };
}
connect();
chrome.runtime.onConnect.addListener((port) => {
  if (!port.sender.tab) return;
  if (port.name === "preview" && port.sender.frameId === 0) {
    const page = new URL(port.sender.url);
    const local = ["localhost", "127.0.0.1"].includes(page.hostname);
    port.onMessage.addListener(({ wasd }) => {
      if (
        (local || page.origin === questOrigin) &&
        connected &&
        raw &&
        typeof wasd === "boolean"
      )
        socket.send(String(wasd));
    });
  }
  ports.add(port);
  port.onDisconnect.addListener(() => ports.delete(port));
  publish();
});
chrome.runtime.onMessage.addListener(({ action }, sender, respond) => {
  if (sender.tab && action === "wasd") {
    respond(sender.tab.id === target);
    return;
  }
  if (sender.url === chrome.runtime.getURL("popup.html") && action === "status")
    respond({ raw, connected });
});
