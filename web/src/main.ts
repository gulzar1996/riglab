import { macLink, isMacPage } from "./mac-code.ts";
import { Sender, quest, monitor, empty, samplePad } from "./pad.ts";
import { World, ReferenceSpaceType, SessionMode } from "@iwsdk/core";
import * as T from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { build, lettering, type Design, type Rig } from "./model.ts";
import { clamp } from "./motion.ts";
import { Designer } from "./designer.ts";
import { createTicker } from "./ticker.ts";
import { Library, labels, type Catalog } from "./library.ts";
import { createSensitivity } from "./sensitivity.ts";
import { Controls } from "./xr.ts";

const el = (id: string) => document.getElementById(id)!;
const hint = el("hint");
type Snapshot = {
  revision: number;
  model: Design;
  status: string;
  draft: number;
  taskId?: string;
  waiting?: number;
  activity?: string;
  startedAt?: number;
};

async function requestMicrophone() {
  if (!navigator.mediaDevices?.getUserMedia) return;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((track) => track.stop());
  } catch {
    // Voice is optional. BUILD reports blocked access if used later.
  }
}

async function start() {
  const form = el("mac-connect") as HTMLFormElement;
  const code = el("mac-code") as HTMLInputElement;
  const page = new URL(location.href);
  const token = page.searchParams.get("token")?.trim();
  if (page.searchParams.has("token")) {
    page.searchParams.delete("token");
    history.replaceState(history.state, "", page);
  }
  const supported = await navigator.xr
    ?.isSessionSupported("immersive-ar")
    .catch(() => false);
  let micChecked = false;
  let inputNotice = "Mac offline";
  const sender = new Sender((label) => {
      inputNotice = label;
      refreshNotice();
    }),
    live = monitor();
  let buttons = empty();
  let message = "";
  const world = await World.create(el("view"), {
    xr: {
      sessionMode: SessionMode.ImmersiveAR,
      referenceSpace: ReferenceSpaceType.LocalFloor,
      offer: "none",
      features: { handTracking: true, anchors: true },
    },
    features: { spatialUI: false },
    input: { canvasPointerEvents: false },
    render: { fov: 36, near: 0.02, far: 25, camera: { position: [0, 0, 0.8] } },
  });
  const { scene, renderer, camera } = world;
  scene.background = null;
  renderer.setClearColor(0, 0);
  const studio = new RoomEnvironment();
  const pmrem = new T.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(studio, 0.04).texture;
  scene.environmentIntensity = 0.31;
  studio.dispose();
  pmrem.dispose();
  function light(
    x: number,
    y: number,
    z: number,
    color: number,
    intensity: number,
  ) {
    const l = new T.DirectionalLight(color, intensity);
    l.position.set(x, y, z);
    scene.add(l);
  }
  light(-4, 6, 2, 0xfff7f0, 2.5);
  light(4, 1, -2, 0xd4e6ff, 3.8);
  light(-3, 2, -3, 0xe3f0ff, 4.1);
  const root = new T.Group();
  // Animate in screen axes without changing the rig's placement or the designer.
  const entrance = new T.Group();
  scene.add(entrance);
  entrance.add(root);
  let previewIn: Animation | undefined;
  function updateEntrance() {
    if (!previewIn) return;
    const progress = desktop()
      ? previewIn.effect?.getComputedTiming().progress
      : null;
    // Cubic ease-out, synchronized with the canvas fade.
    const remaining = (1 - (progress ?? 1)) ** 3;
    entrance.scale.x = 1 - 0.05 * remaining;
    entrance.position.y = -span * 0.24 * remaining;
    if (!remaining) previewIn = undefined;
  }
  const handle = new T.Mesh(
    new T.CapsuleGeometry(0.006, 0.078, 8, 24).rotateZ(Math.PI / 2),
    new T.MeshBasicMaterial({ color: 0xcccccc }),
  );
  const notice = new T.Mesh(
    new T.PlaneGeometry(0.21, 0.036),
    lettering("Mac offline", "#ffb080", 6),
  );
  notice.visible = false;
  const library = new Library(renderer, scene, (revision, model) =>
    apply({ revision, model, status: "idle", draft: 0 }),
  );
  const sensitivity = createSensitivity(library);
  root.add(handle, notice, sensitivity.mesh);
  if (!quest)
    window.addEventListener("riglab-input", (event) => {
      const mode = (event as CustomEvent).detail.raw?.wasd;
      if (typeof mode === "boolean") sensitivity.setWASD(mode);
    });
  let rig: Rig,
    applied = "",
    pending: Snapshot | undefined,
    angle = 0,
    tilt = 0,
    zoom = 1,
    span = 0.32;
  let drag: "move" | "steer" | "orbit" | undefined;
  const designer = new Designer(scene, camera, (submit) =>
    library.setControllerAction(submit),
  );
  if (token) void designer.unlock(token);
  const xr = new Controls(root, handle, xrRotate, sensitivity);
  const placementReady = xr.placement.load();
  const desktop = () => !renderer.xr.isPresenting;
  function fit() {
    if (!desktop()) return;
    const narrow = innerWidth < 751,
      short = innerHeight < 600;
    const portrait = narrow && innerHeight > innerWidth;
    // Leave room for the bottom panel and the handle beneath the model.
    const fill = portrait
      ? 0.27
      : short
        ? 0.38
        : innerWidth <= 900
          ? 0.41
          : 0.46;
    camera.position.set(
      0,
      span * (portrait ? 0.42 : 0.16),
      span /
        (2 *
          Math.tan(Math.PI / 10) *
          Math.min(fill, camera.aspect * (narrow ? 0.74 : 0.46)) *
          zoom),
    );
    camera.quaternion.identity();
    camera.updateProjectionMatrix();
  }
  function reset() {
    if (!desktop()) return;
    root.userData.moved = false;
    root.position.set(0, rig ? -rig.bounds.getCenter(new T.Vector3()).y : 0, 0);
    root.rotation.set(-0.132, -0.28, 0.012);
    zoom = 1;
    angle = tilt = 0;
    fit();
  }
  reset();
  window.addEventListener("resize", () => requestAnimationFrame(fit));
  renderer.xr.addEventListener("sessionend", () => {
    resetEntry();
    el("entry").hidden = false;
    inputNotice = "Mac offline";
    buttons = empty();
    designer.session(false);
    sensitivity.mesh.visible = false;
    notice.visible = false;
    handle.material.color.setHex(0xcccccc);
    xr.reset();
    requestAnimationFrame(reset);
  });
  el("quest-owner").onclick = () => el("owner").click();
  function entered() {
    updateEntrance();
    el("entry").hidden = true;
    drag = undefined;
    designer.session(true);
    sensitivity.mesh.visible = true;
    refreshNotice();
    handle.material.color.setHex(0xffffff);
    xr.reset();
    angle = tilt = 0;
  }
  renderer.xr.addEventListener("sessionstart", entered);

  world.onXRFrame((frame, dt) => {
    const space = renderer.xr.getReferenceSpace();
    if (!space) designer.cancel();
    if (space && rig) {
      const view = frame.getViewerPose(space);
      if (view && frame.session.visibilityState === "visible") {
        const used = designer.frame(
          frame,
          space,
          view,
          sensitivity.active,
          xr.down,
        );
        xr.frame(frame, space, rig, used);
        if (xr.trackingLost && !xr.grips.size) angle = tilt = 0;
        buttons = xr.move ? empty() : samplePad(frame, space, used);
      } else {
        designer.cancel();
        xr.clearInput();
        buttons = empty();
        angle = tilt = 0;
      }
      designer.draw(performance.now());
    }
    tick(dt);
  });
  const updateTitle = createTicker(el("kind"));
  function apply(s: Snapshot) {
    const key = s.draft ? s.taskId + "-" + s.draft : String(s.revision);
    if (key === applied) {
      pending = undefined;
      return;
    }
    if (drag || xr.busy || buttons.some((v) => v > 0.02)) {
      pending = s;
      return;
    }
    let next: Rig;
    try {
      next = build(s.model);
    } catch (e) {
      status("Preview failed");
      console.error(e);
      return;
    }
    if (rig?.design.type !== s.model.type) angle = tilt = 0;
    if (rig) {
      root.remove(rig.model);
      rig.dispose();
    }
    rig = next;
    root.add(rig.model);
    applied = key;
    const size = rig.bounds.getSize(new T.Vector3());
    span = Math.max(size.x, size.y, 0.24);
    const middle = rig.bounds.getCenter(new T.Vector3());
    if (desktop() && !root.userData.moved) root.position.y = -middle.y;
    handle.position.set(0, rig.bounds.min.y - 0.029, 0.009);
    notice.position.copy(handle.position);
    notice.position.y -= 0.034;
    sensitivity.mesh.position.copy(handle.position);
    sensitivity.mesh.position.y -= 0.09;
    el("name").textContent = s.model.name;
    updateTitle(
      labels[s.model.type],
      s.model.type === "arcade" || s.model.type === "handlebar",
      desktop(),
    );
    el("metric").textContent =
      s.model.type === "arcade"
        ? "Joystick X"
        : s.model.type === "stick"
          ? "Roll"
          : "Steering";
    el("draft").hidden = !s.draft;
    el("draft").textContent = s.draft ? "Draft " + s.draft : "";
    hint.textContent =
      s.model.type === "wheel"
        ? "Drag the rim to steer"
        : s.model.type === "arcade"
          ? "Drag the joystick or press a button"
          : "Drag the control to move";
    fit();
  }
  function status(text: string, online = false) {
    el("status").textContent = text;
    el("status").classList.toggle("online", online);
    const label = online ? "" : text;
    if (label === message) return;
    message = label;
    refreshNotice();
  }
  function refreshNotice() {
    const label = message || inputNotice;
    notice.visible = !desktop() && !!label;
    if (!label) return;
    notice.material.map?.dispose();
    notice.material.dispose();
    notice.material = lettering(label, "#ffb080", 6);
  }
  let delay = 500;
  function connect() {
    const ws = new WebSocket(
      (location.protocol === "https:" ? "wss://" : "ws://") +
        location.host +
        "/ws",
    );
    ws.onmessage = (e) => {
      delay = 500;
      const s: Snapshot & Catalog = JSON.parse(e.data);
      if (s.controllers) library.update(s);
      const text = (
        {
          queued: "Queued",
          running: "Designing…",
          failed: "Edit failed",
          validating: "Checking…",
        } as Record<string, string>
      )[s.status];
      status(
        text && s.waiting
          ? text + " · " + s.waiting + " queued"
          : text || "Connected",
        !text,
      );
      designer.update(s);
      apply(s);
    };
    ws.onclose = () => {
      library.offline();
      status("Reconnecting");
      designer.update({ status: "offline", revision: 0, draft: 0 });
      setTimeout(connect, delay);
      delay = Math.min(8000, delay * 2);
    };
  }
  const gauge = el("gauge"),
    dial = el("degrees"),
    needle = document.querySelector<HTMLElement>(".scale i")!;
  let gaugeUntil = 0;
  function tick(dt: number) {
    if (!rig) return;
    if (pending && !xr.busy && !drag && !buttons.some((v) => v > 0.02)) {
      const latest = pending;
      pending = undefined;
      apply(latest);
    }
    const remote = desktop() ? live.read() : null;
    const mirror = remote?.model === applied ? remote : null;
    if (mirror) {
      angle = -mirror.axes[0] * rig.design.limit;
      tilt = mirror.axes[1] * rig.design.limit;
    } else if (drag !== "steer" && !xr.grips.size) {
      const ease = Math.exp(-rig.design.spring * dt);
      angle *= ease;
      tilt *= ease;
    }
    angle = clamp(angle, rig.design.limit);
    tilt = clamp(tilt, rig.design.limit);
    rig.steer(angle, tilt);
    const pressed = (mirror?.buttons || buttons).slice();
    for (const c of mirror?.controls || [])
      pressed[c.button] = Math.max(pressed[c.button], c.value);
    rig.press(pressed);
    if (!desktop()) {
      if (sender.ready)
        sender.send(
          rig,
          applied,
          angle,
          tilt,
          buttons,
          sensitivity.value,
          sensitivity.wasd,
        );
    } else live.draw(applied);
    if (desktop()) {
      const value = Math.round(-angle) + "°";
      const changed = dial.textContent !== value;
      const now = performance.now();
      if (changed || (drag === "steer" && !pressedControl && !mirror))
        gaugeUntil = now + 600;
      gauge.classList.toggle("active", now < gaugeUntil);
      if (changed) {
        dial.textContent = value;
        needle.style.left = 50 - (48 * angle) / rig.design.limit + "%";
      }
    }
  }
  let last = 0;
  function animate(t: number) {
    if (desktop()) {
      updateEntrance();
      designer.draw(t);
      tick(Math.min(0.05, (t - last) / 1000));
    }
    last = t;
    requestAnimationFrame(animate);
  }
  requestAnimationFrame(animate);
  const canvas = renderer.domElement,
    ray = new T.Raycaster();
  const pointer = new T.Vector2();
  let x = 0,
    y = 0,
    theta = 0;
  function aim(e: PointerEvent) {
    pointer.set(
      (e.clientX / innerWidth) * 2 - 1,
      1 - (e.clientY / innerHeight) * 2,
    );
    ray.setFromCamera(pointer, camera);
    const pivot = rig.joint.getWorldPosition(new T.Vector3()).project(camera);
    return Math.atan2(
      pointer.y - pivot.y,
      (pointer.x - pivot.x) * camera.aspect,
    );
  }
  let pressedControl: Rig["controls"][number] | undefined,
    pressY = 0;
  canvas.onpointerdown = (e) => {
    if (!rig || drag || !desktop()) return;
    theta = aim(e);
    x = e.clientX;
    y = e.clientY;
    if (!live.read()) {
      const target = ray.intersectObjects(rig.controls.map((c) => c.mesh))[0]
        ?.object;
      pressedControl = rig.controls.find((c) => c.mesh === target);
      if (pressedControl) {
        pressedControl.value = pressedControl.kind === "button" ? 1 : 0;
        pressY = y;
        drag = "steer";
        canvas.setPointerCapture(e.pointerId);
        return;
      }
    }
    const hit = ray.intersectObject(handle).length;
    drag = hit
      ? "move"
      : ray.intersectObject(rig.model).length
        ? "steer"
        : "orbit";
    canvas.setPointerCapture(e.pointerId);
  };
  canvas.onpointermove = (e) => {
    if (!rig || !desktop()) return;
    if (drag && !canvas.hasPointerCapture(e.pointerId)) return;
    const a = aim(e);
    if (!drag) {
      handle.scale.setScalar(ray.intersectObject(handle).length ? 1.18 : 1);
      return;
    }
    if (pressedControl) {
      if (pressedControl.kind === "pedal")
        pressedControl.value = Math.max(
          0,
          Math.min(1, (e.clientY - pressY) / 100),
        );
      return;
    }
    const dx = e.clientX - x,
      dy = e.clientY - y;
    if (drag === "move") {
      const k = (2 * camera.position.z * Math.tan(Math.PI / 10)) / innerHeight;
      root.position.x = clamp(root.position.x + dx * k, k * innerWidth * 0.42);
      root.position.y = clamp(root.position.y - dy * k, k * innerHeight * 0.42);
      root.userData.moved = true;
    } else if (drag === "orbit") {
      root.rotation.y += dx * 0.008;
      root.rotation.x = clamp(root.rotation.x + dy * 0.008, 1.4);
    } else if (rig.design.type === "wheel")
      xrRotate(
        (Math.atan2(Math.sin(a - theta), Math.cos(a - theta)) * 180) / Math.PI,
        0,
      );
    else xrRotate(-dx * 0.35, dy * 0.35);
    theta = a;
    x = e.clientX;
    y = e.clientY;
  };
  function xrRotate(a: number, b: number) {
    const gain = desktop() ? sensitivity.value : 1;
    angle = clamp(angle + a * gain, rig.design.limit);
    tilt = clamp(tilt + b * gain, rig.design.limit);
  }
  canvas.onlostpointercapture = () => {
    if (pressedControl) pressedControl.value = 0;
    pressedControl = undefined;
    drag = undefined;
  };
  canvas.ondblclick = reset;
  canvas.onwheel = (e) => {
    zoom = Math.min(2, Math.max(0.5, zoom * Math.exp(-e.deltaY * 0.001)));
    fit();
  };
  const dialog = el("dialog") as HTMLDialogElement;
  if (!quest) {
    const openControls = () => {
      if (location.hash !== "#controls") return;
      history.replaceState(
        history.state,
        "",
        location.pathname + location.search,
      );
      dialog.showModal();
    };
    window.addEventListener("hashchange", openControls);
    openControls();
  }
  el("forget").onclick = async () => {
    if (!desktop()) return;
    await xr.placement.forget();
    el("forget").textContent = "Placement reset";
  };
  if (!supported)
    el("support").textContent =
      "Open this site in Meta Quest Browser over HTTPS or localhost to enter mixed reality.";
  const enter = el("enter") as HTMLButtonElement;
  const entryStatus = el("entry-status");
  const pair = el("pair") as HTMLDialogElement;
  const pairStatus = el("pair-status");
  const submit = form.querySelector("button")!;
  const target = el("mac-target");
  const check = el("mac-check") as HTMLAnchorElement;
  const storageKey = "rig-mac-code";
  let saved = "";
  if (quest)
    try {
      saved = localStorage.getItem(storageKey) || "";
    } catch {}
  function previewCode() {
    code.setCustomValidity("");
    const link = macLink(code.value);
    target.textContent = link ? new URL(link).host : "";
    check.hidden = !link;
    if (link) check.href = new URL("/health", link).href;
    pairStatus.textContent = "";
  }
  code.oninput = previewCode;
  function resetEntry(message = "") {
    sender.streaming = false;
    sender.stop();
    enter.disabled = false;
    entryStatus.textContent = message;
  }
  let attempt = 0;
  pair.onclose = () => {
    if (pair.returnValue === "connected") return;
    attempt++;
    submit.disabled = code.disabled = false;
    resetEntry();
  };
  form.onsubmit = (event) => {
    event.preventDefault();
    if (!pair.open || submit.disabled) return;
    const value = code.value.trim().toLowerCase();
    if (!macLink(value)) {
      code.setCustomValidity("Check the Mac code in the Riglab menu.");
      code.reportValidity();
      return;
    }
    void connectMac(value);
  };
  enter.onclick = async () => {
    if (!supported || !rig) {
      dialog.showModal();
      return;
    }
    enter.disabled = true;
    if (!micChecked) {
      entryStatus.textContent = "Checking microphone…";
      await requestMicrophone();
      micChecked = true;
    }
    if (quest && !sender.ready) await connectMac();
    else launch();
  };
  async function connectMac(value?: string) {
    const id = ++attempt;
    const link = macLink(value ?? saved);
    const host = link
      ? new URL(link).host
      : isMacPage(page)
        ? page.host
        : undefined;
    submit.disabled = code.disabled = true;
    (value ? pairStatus : entryStatus).textContent = "Connecting to Mac…";
    const connected = await sender
      .connect((enabled) => sensitivity.setWASD(enabled), host)
      .catch(() => false);
    if (id !== attempt || (value && !pair.open)) return;
    submit.disabled = code.disabled = false;
    entryStatus.textContent = "";
    if (!connected || !sender.ready) {
      sender.stop();
      if (!pair.open) {
        code.value = link ? saved : "";
        previewCode();
        pair.returnValue = "";
        pair.showModal();
      }
      pairStatus.textContent =
        "Couldn’t connect. Check the Mac code and try again.";
      code.focus();
      code.select();
      return;
    }
    if (value) {
      saved = value;
      try {
        localStorage.setItem(storageKey, value);
      } catch {}
      pair.close("connected");
    }
    launch();
  }
  function launch() {
    if (quest && navigator.userActivation?.isActive === false) {
      enter.disabled = false;
      entryStatus.textContent = "Select Open in VR again to continue.";
      return;
    }
    sender.streaming = quest;
    entryStatus.textContent = "Opening VR…";
    world.launchXR();
    const watch = setInterval(() => {
      if (world.sessionRequestPending) return;
      clearInterval(watch);
      if (!world.session && enter.disabled)
        resetEntry(
          "Couldn’t open VR. Check browser permissions and try again.",
        );
    }, 250);
  }
  const response = await fetch("/api/rig");
  if (!response.ok) throw Error("Failed to load design");
  const initial = await response.json();
  await placementReady;
  apply({ ...initial, draft: 0 });
  document.querySelector("main")!.classList.add("ready");
  previewIn = el("view")
    .getAnimations()
    .find(
      (animation) =>
        animation instanceof CSSAnimation &&
        animation.animationName === "preview-in",
    );
  if (previewIn && !quest) designer.enterAfter(previewIn);
  updateEntrance();
  connect();
  enter.disabled = false;
}
start().catch((e) => {
  el("entry-status").textContent = "Unable to load rig. Reload to try again.";
  console.error(e);
  hint.textContent = "Unable to load rig. Check WebGL and reconnect.";
  el("status").textContent = "Offline";
});
