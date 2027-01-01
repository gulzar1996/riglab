# Riglab

**Build your own custom game controller by asking the agent. It'll design and place it live in mixed reality.**

![Side-by-side Quest demos with a steering wheel for night driving, a helicopter flight stick and motorcycle handlebars](docs/controllers.gif)

## Quick start

From the repository root on macOS or Linux, run the following with Go 1.25+, Node 24 or 25, npm, Make and OpenSSL installed.

```sh
make dev
```

Open [localhost:8080](http://localhost:8080) and drag the wheel to steer. Drag the white bar to move it. You can try the desktop preview without a headset or Codex.

To design a controller, install the Codex CLI, run `codex login` and [unlock Build Bot](#build-bot). Hold **BUILD**, say “Make me a flight stick with an orange trigger,” then release and confirm. Watch the design update in place.

To play on Quest, follow the [Mac menu bar setup](#mac-menu-bar-app) or [terminal setup](#drive-a-chrome-game-on-macos).

## From steering wheel to flight stick

![A player asks for a helicopter game controller. Their personal agent on Fly.io shows live edits at 2× speed and saves the flight stick. Riglab maps the controls automatically, and the player flies at normal speed.](docs/agent-demo.gif)

## Controller library

On the web, swipe the controller type or use its arrows to cycle through saved types. Switching types opens the newest revision. Swipe the revision number or use its arrows to cycle through versions. On web and mobile, tap the controller name for one scrollable list of all designs. Toggle between Controllers and Versions, or tap the version number to open the revision list directly. In MR, select the controller name to browse thumbnails. The outer arrows beside the thumbnails browse more controllers. Select the gear for sensitivity and WASD, then the gamepad icon to return. In MR, touch the panel or aim and press the trigger.

Public viewers can preview controllers and revisions in their own browser. The next shared update or reload returns them to the shared selection. **Only an unlocked owner can switch controllers, change revisions or delete a controller for everyone.** Confirming the trash button hides all versions of that name and selects the newest Apex GT. Apex GT is protected. Only owners can use BUILD. Editing an older version adds a new revision and keeps later designs. A different name creates another entry.

## Mac menu bar app

Build on macOS 13+ with Xcode command line tools, Go and Node as described below. Stop any running terminal versions of Riglab, the Quest proxy and the bridge first.

```sh
make mac-app
open bin/Riglab.app
```

You can move the app to Applications and launch it from Finder. This is a locally signed build for the build Mac’s architecture. It includes a copy of the saved model from data/current.json at build time (or the starter wheel on a clean checkout). Check that model before sharing a build. On first run it seeds a separate design in `~/Library/Application Support/Riglab/data`. Updates preserve the app's design. To unlock the designer, use `pbcopy < "$HOME/Library/Application Support/Riglab/data/owner-token"` and append the copied value to the app URL as `?token=YOUR_TOKEN`. Live generation requires the signed-in Codex CLI in ~/.local/bin, /opt/homebrew/bin or /usr/local/bin.

By default the bridge accepts only the Mac’s own HTTPS origin. To use your own Sprite, quit Riglab and launch the app from the repository root with the exact origin, without a trailing slash. Replace the example hostname and headset IP with yours. Omit `RIG_SPRITE_ORIGIN` for local use.

```sh
RIG_SPRITE_ORIGIN=https://your-host.sprites.app RIG_HEADSET_IP=192.168.1.42 \
  bin/Riglab.app/Contents/MacOS/Riglab
```

1. Connect the Mac and Quest to the same trusted Wi-Fi. Allow local network access. Click the steering wheel in the Mac menu bar and open the full `/mac/` link in Quest Browser. Verify the address before accepting the self-signed certificate. Select **Open in VR**.
2. If you configured a Sprite, you can instead open your Sprite URL and select **Open in VR**. Enter the **Mac code** from the menu if prompted. Verify the IP address and port, select **Check connection** to open the Mac's health page, then return and select **Connect**. Quest Browser remembers the last working code for this site. Each site keeps its own designs, designer access and placement.
3. Once the bridge accepts the connection, Riglab opens in passthrough. **Quest input** shows **Connected** in the Mac menu. Choose **Disconnect Quest** to end that connection. The bridge accepts one headset on the local subnet at `RIG_HEADSET_IP` (default `192.168.178.252`). Reserve that address for the Quest or set the variable when launching the app. IP filtering does not authenticate a device, so use trusted Wi-Fi.
4. Expand **Install Chrome Extension**. Open `chrome://extensions`, enable Developer mode, select **Load unpacked** and choose the folder revealed by **Show Extension Folder**. Reload the extension after an app update. Allow site access and refresh any games already open. Riglab connects automatically on future visits. The menu shows a connected extension when its background socket is open.
5. **Quit Riglab** closes the app's servers and cancels any active generation. **Restart Server** starts a fresh session with the saved design.

The app uses localhost port 8080 for the design server and 8787 for the extension. The dedicated bridge handles HTTPS and game input on Wi-Fi port 8443. The bridge proxies viewer routes and owner-authenticated design actions to the local server. Anyone with network access can view the rig. The separate terminal workflow below uses a different input port.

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

Select **Open in VR** in Quest Browser, including on direct `/mac/` links. Riglab checks microphone permission and releases the mic immediately. You can decline and continue without voice. Riglab then connects to the Mac bridge described below or prompts for a Mac code. If browser activation expires, select **Open in VR** again. Use the same URL on subsequent visits. Unplugging USB breaks local forwarding. Use the deployed HTTPS address for wireless access. To remove forwarding, run `adb reverse --remove tcp:8080`.

## Drive a Chrome game on macOS

Use a trusted Wi-Fi network. The headset sends input directly to the Mac, even when the website is hosted on a Sprite. No pairing or cloud input service is involved. The static source address and Origin checks are not device authentication. Restrict the Mac firewall to your LAN and stop the bridge when finished.

1. For local hosting run `make dev` and `QUEST_IP=192.168.178.27 make quest` in separate terminals. For a deployed site use its HTTPS URL instead.
2. Run `make bridge` in a separate terminal. For a Sprite use `RIG_SPRITE_ORIGIN=https://your-host.sprites.app make bridge` with the exact origin, without a trailing slash. This command runs on the Mac. Allow incoming LAN access if prompted.
3. In Chrome 116+ on the Mac, open `chrome://extensions`, enable Developer mode, select **Load unpacked** and choose the repository's `extension` directory. Allow site access. After updating the extension click Reload there and refresh open games.
4. Open Riglab on Quest. Allow local network access. The headset needs to trust the certificate at `https://192.168.178.27:8444/health`. The bridge reuses the local Quest proxy certificate. If the certificate is rejected, provide a trusted certificate and private key for the LAN IP under `data/tls/192.168.178.27/{cert,key}.pem` and restart the helpers. An HTTPS page cannot approve certificate errors from a WebSocket. A working bridge is required to enter WebXR on Quest.
5. On Mac open [Rig controls](http://localhost:8080/#controls) to view the gamepad monitor. Use the same design server as Quest for the moving preview. Open the [driving tester](http://localhost:8080/tester.html) or a game. Riglab works across navigation, reloads and embedded games. Closing the preview does not stop the game.
6. Grip or pinch to steer. Pull the right trigger for gas and left for brake. Use A/B/X/Y or pinch or grip a button cap. Drag a generated pedal down 7 cm for full travel. Desktop users can click buttons and drag pedals to preview their movement. On the web, open [Rig controls](http://localhost:8080/#controls) and use **Sensitivity** to adjust local preview steering or set the value before entering MR. Settings are local to each browser and site. To change live game input, adjust it on Quest. In MR, touch and drag the dotted slider below the white move bar, or aim a controller and hold the trigger to drag. Sensitivity (0.25×–2.00×, default 1.00×) changes steering and stick output to games and the Mac preview while the headset rig follows your hands. Quest Browser saves one value for all designs on this site. Reload the updated extension to stop applying its old sensitivity setting. The extension's **Control mappings** panel remaps inputs and applies a dead zone after sensitivity across tabs. Open it while connected to see generated control IDs.

Chrome loads Riglab automatically on permitted HTTP and HTTPS sites. Any tab or embedded frame with access can read wheel input, including background games. Use **Pause on all sites** in the extension popup to disconnect the virtual controller everywhere, or restrict site access in Chrome. For embedded games, allow the game host as well as the surrounding site.

For keyboard games, focus the game in Chrome and turn on **WASD override** below **Sensitivity** on Quest. In MR, touch the switch or aim and press the trigger. You can also switch modes during play from the Mac web preview on localhost or the same site as Quest. When the preview is active, switch to the game tab after enabling WASD. Click inside the game to focus it. Steering left and right holds A and D, the right trigger holds W, and the left trigger holds S. Keys are digital and follow your mapped controls. The override replaces the virtual gamepad in that tab and stays on across reloads and navigation until you switch it off or close the tab. Switching modes works immediately. Losing focus, typing in a text field, pausing or losing the connection releases held keys. Games that require trusted keyboard events may ignore these inputs.

Defaults are `RIG_MAC_IP=192.168.178.27`, `RIG_HEADSET_IP=192.168.178.252`, `VITE_BRIDGE_URL=wss://192.168.178.27:8444/input`. Reserve these addresses or override them. The Vite setting must be supplied at frontend build time, including Sprite builds. For a different local web server port set `RIG_LOCAL_PORT` when running the Quest proxy. The extension listens through its own connection to `ws://127.0.0.1:8787/gamepad`. The bridge accepts one headset, drops superseded updates and clears stale state after 250 ms. In gamepad mode, games must poll the Gamepad API. Sites that block that API, wait exclusively for a connection event or require trusted events or physical devices may not work.

For an **arcade controller**, ask the designer to “Build an arcade deck with a ball-top joystick, four WASD caps and two action buttons.” The joystick drives both left-stick axes. With **WASD override** enabled, tilt forward, left, back or right for W, A, S or D. Diagonals hold two keys. The mapped D-pad buttons also drive these keys. Update the Mac bridge and reload the Chrome extension together with the web client. See the [arcade example](web/tests/arcade.json).

Ask the designer to “Add analog gas and brake pedals and bind two paddle shifters to LB and RB.” Existing designs keep their original geometry and bindings. The new starter wheel has working face buttons for fresh data directories. On Quest open the private designer URL before entering MR.

## Operating the rig

- Pinch the white bar or use a controller's grip button near it. Move and rotate your wrist to position the assembly. Release to save.
- Pinch or grip the rim with one or both hands. Release to let the wheel center. Flight sticks and handlebars use the same grab gesture.
- On desktop, drag the control, drag the bar, or drag empty space to orbit. Double-click to reset the view. Open [Rig controls](http://localhost:8080/#controls) and choose **Reset saved MR placement** to forget a misplaced rig.
- Each browser stores its own [persistent anchor](https://developers.meta.com/vr/documentation/web/webxr-mixed-reality/) locally. If unavailable, the viewer uses its last saved position and orientation relative to the viewer. An HTTP-only cookie identifies its fallback on the server. Private mode, different origins and clearing browser data can break continuity. Desktop preview adjustments do not change headset placement.

## Build Bot

Drag the purple balloon robot by its body to move it independently. Everyone sees the current build state and validated drafts on its terminal.

To edit, open the viewer with `?token=YOUR_TOKEN` before entering MR, for example `http://localhost:8080/?token=YOUR_TOKEN`. URL-encode the value if it contains special characters. On macOS, copy the local token with `pbcopy < data/owner-token` from the project directory. Riglab removes the parameter from the address bar, checks the token with POST /api/owner/check and keeps it in memory until you select **Lock** or reload. Reopen the private URL to unlock again.

Keep this URL private. Anyone with the token can launch Codex jobs. Use HTTPS or localhost. The initial request includes the token and may appear in server or proxy logs.

Hold **BUILD**, wait for **LISTENING**, speak your change and release to transcribe. Review the text on the robot’s terminal. Tap the terminal to cycle through numbered pages. Select **✓** to submit the displayed prompt to Codex or **✕** to discard it and record again. Only the recording tab sees the transcript. Discarding a prompt does not undo the transcription charge.

You can hold **BUILD** again while a design is running. Confirmed prompts run in the order received, each starting from the last successful design. A failed build restores the committed model and the queue continues.

Use a mouse, touch, or focus BUILD and hold Space or Enter. Use Tab to move between review controls and Space or Enter to activate one. In MR aim and hold the trigger, pinch or touch the key. Use HTTPS or localhost and allow microphone access. If the permission dialog interrupts recording, hold BUILD again. You can also submit through the owner API below.

On a local server, browser speech recognition may send audio to the browser provider. On a Sprite, the browser records audio in memory and uploads it on release to the owner-only POST /api/transcribe endpoint. Riglab sends the recording to Deepgram through the Fly connector and returns only `{"transcript":"…"}`. Riglab does not save recordings or send them or transcripts over the public WebSocket.

### Sprite voice setup

In the Fly dashboard, grant your Riglab Sprite access to the [Deepgram connector](https://fly.io/sprites/ecosystem/). Check access with `fly sprites connectors find deepgram -o "${FLY_ORG:-personal}" -s "${SPRITE_NAME:-byo-gaming-rig}"`. The Sprite launch script sets `RIG_SPRITE=1`, which enables gateway discovery through `sprite-env`. Fly supplies credentials. Keep the Deepgram key in the connector.

Each release sends one [prerecorded transcription request](https://developers.deepgram.com/docs/pre-recorded-audio) using English Nova-3 with smart formatting. The endpoint accepts raw WebM, Ogg or MP4 audio up to 32 MB and waits up to 120 seconds for the gateway. Short prompts work best. Empty transcripts and prompts over 4,096 UTF-8 bytes require a new recording.

## Live design API

Keep the owner token in your script or backend. Anyone who possesses it can run Codex jobs. Use the Authorization header for API requests. Keep the token out of browser bundles. The viewer, designs, drafts and task status are public.

```sh
BASE=http://127.0.0.1:8080
TOKEN=$(cat data/owner-token)
curl -fsS "$BASE/api/tasks" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  --data '{"prompt":"Replace the wheel with a compact flight stick with an orange trigger and a rubber grip."}'
```

A successful submission returns HTTP 202 and a taskId. One task runs at a time with room for 16 waiting prompts. The server returns 429 when the queue is full. Waiting tasks report `queued` and receive a `targetRevision` when their turn starts. Closing the browser does not cancel accepted tasks. Prompt text stays in memory while waiting, so a server restart marks waiting tasks as interrupted. Resubmit them after restart. Prompts are limited to 4096 bytes. Poll a task with the following command after setting TASK_ID.

```sh
curl -fsS -H "Authorization: Bearer $TOKEN" "$BASE/api/tasks/$TASK_ID"
```

The same-origin read-only WebSocket at `/ws` sends a JSON snapshot immediately and on changes. A snapshot contains `revision`, `model`, `draft`, `status` and an optional `taskId`. When prompts are waiting, `waiting` gives the count excluding the active job. Active jobs include `startedAt` in Unix milliseconds and may include a fixed `activity` code (reading, working or editing). A positive draft number indicates a temporary model for that job. States are idle, queued, running, validating, completed and failed. Slow clients receive the latest snapshot. Reconnecting picks up the active preview. GET /api/rig returns the selected committed revision and model. The stream also includes the controller list and library generation.

GET /api/controllers returns `revision`, `generation` and `controllers` with names, controller types, ordered revision IDs in `versions`, and protection flags. GET /api/controllers/{revision} returns an available committed model and its revision. POST /api/controllers requires an owner bearer token and accepts JSON with the target `revision` and current `generation`. DELETE on the same route requires an owner bearer token and the selected revision’s name in `confirm`. Changes return 204. Stale generations and active design jobs return 409. Archived revisions are excluded. GET /health reports server availability.

When you run `make dev` in an interactive terminal, `[Agent]` shows changes between validated model snapshots. Counts use consistently formatted JSON. Each diff shows up to 40 changed lines. Set `NO_COLOR=1` to disable color. Redirected logs omit these diffs. The robot terminal shows recognized input filenames and pages through a compact preview of edits every three seconds. The public snapshot can include `reading` for a known input filename and `change` with the output filename, added and removed line counts, and up to 40 shortened lines from validated model snapshots. A final edit appears for ten seconds after completion if it differs from the last preview. Commands and raw agent output stay private.

Go runs [headless Codex](https://developers.openai.com/codex/noninteractive/) in a temporary workspace with a ten-minute timeout. Each valid change to draft.json can preview immediately. Only a successful turn and valid final.json can advance the revision. The server discards failed previews. Model swaps wait for release and preserve XR placement. See [model instructions](models/AGENTS.md) and [schema](models/rig.schema.json).

Drafts, final designs and `bin/rig -validate web/tests/arcade.json` run the same physical checks. They flag duplicate solids, deep overlaps, sampled collisions with the base, obstructed or distant control faces, and grips with insufficient size or leverage. The checks approximate curved surfaces and sample joint angles. Small intersections can escape detection and deliberate overlaps can be flagged. Previously committed designs remain loadable. Verify comfort and reach on a headset.

GET /api/placement sets the browser cookie and returns its pose or null. PUT accepts position in meters and an XYZW unit quaternion in rotation. DELETE clears the server record. Pose updates never go to other viewers.

## Storage and recovery

Keep one process per data directory. Back up the directory securely. The server stores current.json, revisions, per-device placements and task summaries. Switching and deleting update `current.json` atomically. Its `revision` identifies the selection, `latest` tracks the highest committed revision and `archived` records hidden revision IDs. Older files without these fields load automatically. To recover a deleted controller, stop the server between jobs and back up the directory. Identify the desired model files under `revisions/`, remove their decimal IDs from the `archived` object, increment `generation` and restart. Leave the revision files, selection and `latest` intact. Normal library and BUILD actions never require a restart.

## Deploy later on Fly.io Sprites 2

Use a Sprites 2 organization and a current authenticated Fly CLI. The scripts default to FLY_ORG=personal and SPRITE_NAME=byo-gaming-rig. Setup creates a billable Sprite with the standard [durable disk](https://docs.fly.io/sprites/sprites-2/disks). Deploy publishes the [HTTPS service](https://docs.fly.io/sprites/quickstart). No Docker build is involved.

```sh
make sprite-setup
make sprite-deploy
```

Complete the separate [Codex device login](https://developers.openai.com/codex/auth/) when prompted during setup. If needed, enable device code login in ChatGPT security settings. The scripts never copy your local login. The deploy target builds a Linux AMD64 binary, checkpoints the Sprite, uploads the binary and launch script, registers and restarts the http service on port 8080, verifies its health and served frontend against this build and makes the URL public. Record the printed URL as BASE. The Sprite generates its own owner token, separate from the local server’s `data/owner-token`. For browser access, run `make sprite-copy-token` on your Mac in the project directory with the same `FLY_ORG` and `SPRITE_NAME` used for deployment. Append `?token=YOUR_TOKEN` to the matching Sprite URL using the copied value, then clear the clipboard with `pbcopy < /dev/null`.

For the task API, retrieve the Sprite token into a private shell variable.

```sh
TOKEN=$(fly sprites exec -o "${FLY_ORG:-personal}" -s "${SPRITE_NAME:-byo-gaming-rig}" -- cat /home/sprite/gaming-rig/owner-token)
curl -fsS "$BASE/health"
```

If a task fails with `hint="unauthorized"`, run `make sprite-login` in the project directory on your Mac. Complete the device sign-in for Codex on the Sprite, then resubmit the prompt. No deployment or restart is needed. The browser owner token only authorizes access to Riglab.

Use `make sprite-logs` and `make sprite-checkpoint` for operations. Service logs include the Codex version at startup, task IDs, elapsed time, previews, validation, and publication. On CLI failure, check the last event and diagnostic hint. Raw CLI output is omitted because it can include private data. The active WebSocket keeps the Sprite awake. Each job also requests a 12-minute hold so disconnection does not suspend generation. Limit URL distribution if you need to control resource usage. Subsequent application deployments preserve /home/sprite/gaming-rig/data. Deploy between jobs. Treat checkpoints as sensitive because they can include authentication state.

## Verification

```sh
make test browser-test linux
(cd web && ./node_modules/.bin/playwright install chromium)
make extension-test
```

The Go race tests cover authentication, task serialization, drafts, reconnects, rollback, persistence and device isolation. Node tests cover motion, hand pinches and grip release. The Playwright test starts a temporary server, uses Chrome and IWER, and swaps in a captured flight-stick design without calling a live account. The Linux target produces bin/rig-linux. On real Quest hardware, check readable indicators, steering with both input modes, save/reopen in the same room and the 72 FPS target.

The extension integration test uses a temporary Chrome for Testing profile, temporary localhost origins, simulated cross-origin frames and a temporary extension copy pointed at the test bridge. It checks manual Quest launch, Mac code entry without navigation, saved-code reconnection and manual entry from the Mac link, tab reloads, embedded games, steering, throttle, braking, remapping, pause, resume and disconnect through the Gamepad API. It also checks the web and MR WASD controls, key release, text field focus, tab isolation and switching back to analog controls.

## License

[MIT](LICENSE)
