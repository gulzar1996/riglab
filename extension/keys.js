// Runs in Chrome's isolated world alongside relay.js.
const riglabKeys = (() => {
  const held = new Map();
  let timer;
  function emit(target, type, code) {
    const letter = code.slice(-1);
    target.dispatchEvent(
      new KeyboardEvent(type, {
        code,
        key: letter.toLowerCase(),
        keyCode: letter.charCodeAt(0),
        which: letter.charCodeAt(0),
        bubbles: true,
        cancelable: true,
        composed: true,
      }),
    );
  }
  function release(code) {
    const target = held.get(code);
    held.delete(code);
    emit(
      target.isConnected ? target : document.body || document,
      "keyup",
      code,
    );
  }
  function clear() {
    clearTimeout(timer);
    for (const code of held.keys()) release(code);
  }
  function update({ axes, buttons }, arcade) {
    const target = document.activeElement;
    if (
      !axes ||
      !document.hasFocus() ||
      document.hidden ||
      !target ||
      target.isContentEditable ||
      target.matches("input,textarea,select,iframe,frame,[role=textbox]")
    ) {
      clear();
      return;
    }
    // A lower release threshold avoids rapid key changes near center.
    const wanted = new Set();
    function map(code, value, threshold) {
      if (value >= threshold * (held.has(code) ? 0.6 : 1)) wanted.add(code);
    }
    if (arcade) {
      map("KeyW", -axes[1], 0.1);
      map("KeyS", axes[1], 0.1);
      map("KeyW", buttons[12], 0.2);
      map("KeyS", buttons[13], 0.2);
      map("KeyA", buttons[14], 0.2);
      map("KeyD", buttons[15], 0.2);
    }
    map("KeyW", buttons[7], 0.2);
    map("KeyS", buttons[6], 0.2);
    map("KeyA", -axes[0], 0.1);
    map("KeyD", axes[0], 0.1);
    for (const code of held.keys()) if (!wanted.has(code)) release(code);
    for (const code of wanted) {
      if (held.has(code)) continue;
      held.set(code, target);
      emit(target, "keydown", code);
    }
    clearTimeout(timer);
    if (held.size) timer = setTimeout(clear, 250);
  }
  window.addEventListener("blur", clear);
  window.addEventListener("pagehide", clear);
  document.addEventListener("visibilitychange", clear);
  document.addEventListener("focusin", clear, true);
  return { update, clear };
})();
