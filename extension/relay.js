(() => {
  let port,
    paused = true,
    preview = false,
    started = false,
    wasd = false,
    requested = false;
  function send(detail) {
    window.dispatchEvent(new CustomEvent("riglab-input", { detail }));
  }
  function update() {
    if (paused || (!wasd && !requested)) {
      riglabKeys.clear();
      port?.disconnect();
      port = null;
      if (paused) send({ paused: true });
      return;
    }
    if (port || !chrome.runtime?.id) return;
    port = chrome.runtime.connect({ name: preview ? "preview" : "game" });
    port.onMessage.addListener(({ raw, ...state }) => {
      if (wasd) {
        riglabKeys.update(state, raw?.arcade === true);
        if (preview) send({ raw, connected: state.connected });
        return;
      }
      // The design preview also animates custom rig controls.
      if (preview) state.raw = raw;
      send(state);
    });
    port.onDisconnect.addListener(() => {
      port = null;
      riglabKeys.clear();
      send({});
      if (chrome.runtime?.id) setTimeout(update, 1000);
      else window.dispatchEvent(new Event("riglab-stop"));
    });
  }
  function subscribe(event) {
    if (event) {
      requested = true;
      if (event.type === "riglab-preview") preview = true;
    }
    if (started) return update();
    started = true;
    chrome.storage.local.get("paused").then((value) => {
      paused = !!value.paused;
      update();
    });
    chrome.storage.local.onChanged.addListener((changes) => {
      if (changes.paused) {
        paused = !!changes.paused.newValue;
        update();
      }
    });
  }
  function setMode(value) {
    if (wasd === value) return;
    wasd = value;
    riglabKeys.clear();
    if (wasd) {
      send({});
      subscribe();
    } else update();
  }
  // The worker verifies the preview origin before forwarding the click.
  if (window === top) {
    window.addEventListener(
      "click",
      (event) => {
        if (
          preview &&
          event.isTrusted &&
          event.target instanceof HTMLInputElement &&
          event.target.matches("#sensitivity-control #wasd[type=checkbox]")
        )
          port?.postMessage({ wasd: event.target.checked });
      },
      true,
    );
  }
  let changed = false;
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (message.action !== "wasd") return;
    changed = true;
    setMode(message.enabled);
    respond(true);
  });
  chrome.runtime.sendMessage({ action: "wasd" }).then((value) => {
    if (!changed && value) setMode(true);
  });
  window.addEventListener("riglab-request", subscribe, { once: true });
  window.addEventListener("riglab-preview", subscribe, { once: true });
})();
