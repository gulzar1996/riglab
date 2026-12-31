(() => {
  let port,
    paused = true,
    preview = false,
    started = false;
  function send(detail) {
    window.dispatchEvent(new CustomEvent("riglab-input", { detail }));
  }
  function update() {
    if (paused) {
      port?.disconnect();
      port = null;
      send({ paused: true });
      return;
    }
    if (port || !chrome.runtime?.id) return;
    port = chrome.runtime.connect();
    port.onMessage.addListener(({ raw, ...state }) => {
      // The design preview also animates custom rig controls.
      if (preview) state.raw = raw;
      send(state);
    });
    port.onDisconnect.addListener(() => {
      port = null;
      send({});
      if (chrome.runtime?.id) setTimeout(update, 1000);
      else window.dispatchEvent(new Event("riglab-stop"));
    });
  }
  function subscribe(event) {
    if (event.type === "riglab-preview") preview = true;
    if (started) return;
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
  window.addEventListener("riglab-request", subscribe, { once: true });
  window.addEventListener("riglab-preview", subscribe, { once: true });
})();
