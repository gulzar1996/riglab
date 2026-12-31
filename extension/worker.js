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
      Math.sign(a) *
      Math.min(
        1,
        (Math.max(0, Math.abs(a) - dead) / (1 - dead)) * (settings.scale ?? 1),
      )
    );
  });
  for (const port of ports.values())
    port.postMessage({ raw, buttons, axes, connected });
}
function connect() {
  const ws = new WebSocket("ws://127.0.0.1:8787/gamepad");
  ws.onopen = () => {
    connected = true;
    publish();
  };
  ws.onmessage = (e) => {
    clearTimeout(timer);
    raw = JSON.parse(e.data);
    publish();
    timer = setTimeout(() => {
      raw = null;
      publish();
    }, 250);
  };
  ws.onclose = () => {
    connected = false;
    raw = null;
    publish();
    setTimeout(connect, 1800);
  };
}
connect();
chrome.runtime.onConnect.addListener((port) => {
  if (!port.sender.tab) return;
  ports.add(port);
  port.onDisconnect.addListener(() => ports.delete(port));
  publish();
});
chrome.runtime.onMessage.addListener(({ action }, sender, respond) => {
  if (sender.tab && action === "wasd") {
    const key = "wasd:" + sender.tab.id;
    chrome.storage.session.get(key).then((values) => respond(!!values[key]));
    return true;
  }
  if (sender.url === chrome.runtime.getURL("popup.html") && action === "status")
    respond({ raw, connected });
});
chrome.tabs.onRemoved.addListener((id) =>
  chrome.storage.session.remove("wasd:" + id),
);
