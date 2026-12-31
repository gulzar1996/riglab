(() => {
  if (!navigator.getGamepads) return;
  const original = Object.getOwnPropertyDescriptor(navigator, "getGamepads");
  const read = navigator.getGamepads.bind(navigator);
  let pad,
    timer,
    requested = false;
  function event(name) {
    const e = new Event(name);
    Object.defineProperty(e, "gamepad", { value: pad });
    window.dispatchEvent(e);
  }
  function release() {
    clearTimeout(timer);
    if (!pad) return;
    pad.connected = false;
    pad.axes.fill(0);
    pad.buttons.forEach((b) =>
      Object.assign(b, { pressed: false, touched: false, value: 0 }),
    );
    const old = pad;
    pad = null;
    const e = new Event("gamepaddisconnected");
    Object.defineProperty(e, "gamepad", { value: old });
    window.dispatchEvent(e);
  }
  function get() {
    const list = Array.from(read());
    if (!requested) {
      requested = true;
      window.dispatchEvent(new Event("riglab-request"));
    }
    if (pad && performance.now() - pad.timestamp >= 250) release();
    if (pad && !list[pad.index]) list[pad.index] = pad;
    return list;
  }
  Object.defineProperty(navigator, "getGamepads", {
    configurable: true,
    value: get,
  });
  function input({ detail }) {
    if (!detail.axes) return release();
    const native = read();
    if (pad && native[pad.index]) release();
    const fresh = !pad;
    if (fresh) {
      const slot = Array.from(native).findIndex((p) => !p);
      pad = {
        id: "Riglab Virtual Controller",
        index: slot < 0 ? native.length : slot,
        connected: true,
        mapping: "standard",
        buttons: Array.from({ length: 17 }, () => ({})),
        axes: [0, 0, 0, 0],
        vibrationActuator: null,
        hapticActuators: [],
      };
    }
    pad.timestamp = performance.now();
    detail.axes.forEach((a, i) => (pad.axes[i] = a));
    detail.buttons.forEach((value, i) =>
      Object.assign(pad.buttons[i], {
        value,
        pressed: value >= 0.5,
        touched: value > 0,
      }),
    );
    clearTimeout(timer);
    timer = setTimeout(release, 250);
    if (fresh) event("gamepadconnected");
  }
  window.addEventListener("riglab-input", input);
  window.addEventListener(
    "riglab-stop",
    () => {
      window.removeEventListener("riglab-input", input);
      release();
      if (navigator.getGamepads === get) {
        if (original) Object.defineProperty(navigator, "getGamepads", original);
        else delete navigator.getGamepads;
      }
    },
    { once: true },
  );
})();
