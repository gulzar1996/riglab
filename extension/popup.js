const $ = (s) => document.getElementById(s);
const [{ id }] = await chrome.tabs.query({ currentWindow: true, active: true });
const status = () => chrome.runtime.sendMessage({ id, action: "status" });
const { active, raw } = await status();
async function update() {
  const s = await status();
  $("state").textContent = s.raw
    ? "Quest connected"
    : s.connected
      ? "Waiting for Quest"
      : "Mac bridge offline";
}
update();
setInterval(update, 1000);
$("toggle").textContent = active ? "Disconnect this tab" : "Enable on this tab";
$("toggle").onclick = async () => {
  const result = await chrome.runtime.sendMessage({ action: "toggle", id });
  if (result.error) {
    $("toggle").textContent = "Open a regular game or Riglab tab";
  } else window.close();
};
const { settings = { map: {} } } = await chrome.storage.local.get("settings");
const save = () => chrome.storage.local.set({ settings });
for (const key of ["scale", "dead"]) {
  $(key).value = settings[key] ?? (key === "scale" ? 1 : 0);
  $(key).oninput = () => {
    settings[key] = Number($(key).value);
    save();
  };
}
const names =
  "A B X Y LB RB LT RT Select Start L3 R3 Up Down Left Right Home".split(" ");
function row(k, title, initial) {
  const label = document.createElement("label"),
    select = document.createElement("select");
  label.textContent = title;
  names.forEach((name, i) => select.add(new Option(name, String(i))));
  select.value = String(
    Object.hasOwn(settings.map, k) ? settings.map[k] : initial,
  );
  select.onchange = () => {
    settings.map[k] = Number(select.value);
    save();
  };
  label.append(select);
  $("bindings").append(label);
}
raw?.controls.forEach((c) => row(c.id, "Rig · " + c.id, c.button));
names.forEach((name, i) => row("#" + i, "Quest · " + name, i));
$("reset").onclick = async () => {
  await chrome.storage.local.remove("settings");
  location.reload();
};
