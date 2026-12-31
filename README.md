# Riglab

A mixed reality controller workbench for Quest Browser. Start with the Apex GT racing wheel in passthrough, move it with the white bar, then redesign the active control from the floating designer or an external script. The desktop preview also supports steering, orbit, zoom and repositioning. The controls animate locally. There is no PC input forwarding or virtual monitor.

## Local launch

Use Go 1.25+, Node 24 or 25, npm, Make and OpenSSL on macOS or Linux. Install the Codex CLI and sign in with `codex login` for live generation. The preview and placement work without Codex.

```sh
make dev
```

Open [Riglab](http://localhost:8080). The command installs locked dependencies, builds the frontend, embeds it into Go and starts the server. Use `make run` to start the existing binary. `RIG_ADDR` defaults to 127.0.0.1:8080 and `RIG_DATA` to ./data. The Makefile generates a private token in data/owner-token unless you supply RIG_OWNER_TOKEN. Running the binary directly without a token disables the owner API.

### Quest over Wi-Fi

Leave the local server running on its default address. In a second terminal, run `make quest` on a trusted LAN. This prints the HTTPS address for Quest Browser. Connect the headset to the same network and open that address. The Mac's private IPv4 address on port 8080 redirects to HTTPS on port 8443. The viewer, placement and WebSocket endpoints are available on the LAN. The HTTPS proxy also accepts owner checks and task submissions with a valid bearer token. Only unlock on a trusted device and connection.

The helper uses OpenSSL 1.1.1+ to create a self-signed development certificate under data/tls. Quest Browser may warn about it or restrict immersive sessions. If it blocks access, use the USB instructions below. If you have multiple network adapters, set the Wi-Fi address explicitly with `QUEST_IP=192.168.178.27 make quest`. Stop the helper with Ctrl+C and restart it if the address changes.

### Quest over USB

For local Quest testing with an authorized USB connection and Android platform tools, run these commands while the headset is awake.

```sh
adb reverse tcp:8080 tcp:8080
adb shell am start -a android.intent.action.VIEW -d http://localhost:8080/ -p com.oculus.browser
```

Select **Enter MR** in Quest Browser and allow the requested permissions. Use the same URL on subsequent visits. Unplugging USB breaks local forwarding. Use the deployed HTTPS address for wireless access. To remove forwarding, run `adb reverse --remove tcp:8080`.

## Operating the rig

- Pinch the white bar or use a controller's grip button near it. Move and rotate your wrist to position the assembly. Release to save.
- Pinch or grip the rim with one or both hands. Release to let the wheel center. Flight sticks and handlebars use the same grab gesture.
- On desktop, drag the control, drag the bar, or drag empty space to orbit. Double-click to reset the view. Choose **Controls → Reset saved MR placement** to forget a misplaced rig.
- Each browser stores its own [persistent anchor](https://developers.meta.com/vr/documentation/web/webxr-mixed-reality/) locally. If unavailable, the viewer uses its last saved position and orientation relative to the viewer. An HTTP-only cookie identifies its fallback on the server. Private mode, different origins and clearing browser data can break continuity. Desktop preview adjustments do not change headset placement.

## Floating designer

Drag the metallic panel by its background. Press the minus sign to minimize it and tap the face to reopen it. Small screens start minimized. Anyone can watch the current job and revision.

To edit, select **Unlock** in the browser before entering MR. Paste the owner token into the password field. For a default local setup on macOS, copy it with `pbcopy < data/owner-token` from the project directory. Keep this credential private. It grants the ability to launch Codex jobs. The panel checks it with POST /api/owner/check and keeps it in memory until you lock the panel or reload the page.

Use **Run** or Return to submit a design brief. Shift+Return inserts a new line. In MR, aim and pull the trigger or pinch to select the prompt field and use the floating keyboard. Hold and drag the panel background to move it independently. The panel starts to your right each session. The designer sends the prompt through POST /api/tasks and shows the shared state from /ws. It does not broadcast the input text.

## Live design API

Keep the owner token in your script or backend. Anyone who possesses it can run Codex jobs. Do not put it into a URL or browser bundle. The viewer, designs, drafts and task status are public.

```sh
BASE=http://127.0.0.1:8080
TOKEN=$(cat data/owner-token)
curl -fsS "$BASE/api/tasks" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  --data '{"prompt":"Replace the wheel with a compact flight stick with an orange trigger and a rubber grip."}'
```

A successful submission returns HTTP 202 and a taskId. A busy server returns 409. Prompts are limited to 4096 bytes. Poll a task with the following command after setting TASK_ID.

```sh
curl -fsS -H "Authorization: Bearer $TOKEN" "$BASE/api/tasks/$TASK_ID"
```

The same-origin read-only WebSocket at `/ws` sends a JSON snapshot immediately and on changes. A snapshot contains `revision`, `model`, `draft`, `status` and an optional `taskId`. A positive draft number indicates a temporary model for that job. States are idle, queued, running, validating, completed and failed. Slow clients receive the latest snapshot. Reconnecting picks up the active preview. GET /api/rig always returns the last published revision and model. GET /health reports server availability.

Go runs [headless Codex](https://developers.openai.com/codex/noninteractive/) in a temporary workspace with a ten-minute timeout. Each valid change to draft.json can preview immediately. Only a successful turn and valid final.json can advance the revision. The server discards failed previews. Model swaps wait for release and preserve XR placement. See [model instructions](models/AGENTS.md) and [schema](models/rig.schema.json).

GET /api/placement sets the browser cookie and returns its pose or null. PUT accepts position in meters and an XYZW unit quaternion in rotation. DELETE clears the server record. Pose updates never go to other viewers.

## Storage and recovery

Keep one process per data directory. Back up the directory securely. The server stores current.json, revisions, per-device placements and task summaries. Changing the bundled starter wheel only affects fresh directories. To recover an earlier model, stop the server, back up current.json, validate the desired revision's model, and copy the revision envelope to current.json with a **new** revision number greater than all saved revisions. Keep the old history. Restart the server. Normal prompt edits never require a restart.

## Deploy later on Fly.io Sprites 2

Use a Sprites 2 organization and a current authenticated Fly CLI. The scripts default to FLY_ORG=personal and SPRITE_NAME=byo-gaming-rig. Setup creates a billable Sprite with the standard [durable disk](https://docs.fly.io/sprites/sprites-2/disks). Deploy publishes the [HTTPS service](https://docs.fly.io/sprites/quickstart). No Docker build is involved.

```sh
make sprite-setup
make sprite-deploy
```

Complete the separate [Codex device login](https://developers.openai.com/codex/auth/) when prompted during setup. If needed, enable device code login in ChatGPT security settings. The scripts never copy your local login. The deploy target builds a Linux AMD64 binary, checkpoints the Sprite, uploads the binary and launch script, registers the http service on port 8080, checks local health and makes the URL public. Record the printed URL as BASE. The owner token is generated on the Sprite. Retrieve it into a private shell variable.

```sh
TOKEN=$(fly sprites exec -o "${FLY_ORG:-personal}" -s "${SPRITE_NAME:-byo-gaming-rig}" -- cat /home/sprite/gaming-rig/owner-token)
curl -fsS "$BASE/health"
```

Use `make sprite-logs` and `make sprite-checkpoint` for operations. The active WebSocket keeps the Sprite awake. Each job also requests a 12-minute hold so disconnection does not suspend generation. Limit URL distribution if you need to control resource usage. Subsequent application deployments preserve /home/sprite/gaming-rig/data. Deploy between jobs. Treat checkpoints as sensitive because they can include authentication state.

## Verification

```sh
make test browser-test linux
```

The Go race tests cover authentication, task serialization, drafts, reconnects, rollback, persistence and device isolation. Node tests cover motion, hand pinches and grip release. The Playwright test starts a temporary server, uses Chrome and IWER, and swaps in a captured flight-stick design without calling a live account. The Linux target produces bin/rig-linux. On real Quest hardware, check readable indicators, steering with both input modes, save/reopen in the same room and the 72 FPS target.
