# Riglab contributor guide

Riglab presents one shared model on a passthrough Quest scene. Each browser owns its placement. Quest game input goes only to the dedicated Mac LAN bridge and user-enabled Chrome tabs. Keep it off the design server and public stream. Keep prompt submission in the owner HTTP API.

## Design requests

Treat local and Sprite design libraries as append-only. Create a new design with a distinct name or add a new version under the existing name. Never delete, archive, hide, overwrite or reuse a saved revision, even with owner access. Editing an older version must preserve every later version.

To restore a design, inspect GET /api/controllers and select the saved revision with POST /api/controllers using the current generation. Verify the selection and confirm the library still lists every previous version. Never replace the library or reseed it to restore a design.

Use the task API described in README.md for live edits. Send the owner's brief as JSON through stdin or a proper JSON encoder. Never echo the bearer token. A prompt should only change model data. For a permanent change to the starter wheel, edit models/default.json and validate it with bin/rig -validate models/default.json. The server seeds a new data directory once. Do not delete saved designs to replace the seed.

The worker copies models/AGENTS.md and models/rig.schema.json to a disposable workspace with the current design. Follow that guide for units, art direction, supported geometry and draft/final output. Keep schema, Go semantic checks, renderer and fixture tests aligned. Give new designs the existing movable origin. Never generate JS modules, shaders, remote asset references or HTML through prompts.

## Engineering

- Go owns HTTP, WebSocket, Codex subprocesses, validation and disk state. One process owns the data directory. Use atomic publication. Failed jobs must revert every preview to the committed revision.
- IWSDK owns the renderer, frame loop, reference space and session. Keep the rig root, placement, anchor, white handle and status outside the model container. Defer replacement while an input is held. Dispose replaced geometry, materials and owned textures. Preserve shared textures.
- Emit full snapshots to late subscribers. Keep prompts, credentials, command logs, cookies and placement records off the public stream. Run Codex in a fresh workspace with the restricted environment. Never bypass its sandbox.
- Build with make build before running Go tools on a clean checkout. Go embeds the Vite output. Format Go with gofmt and browser files with the local Prettier in web/node_modules/.bin.
- Run make test browser-test after implementation changes. Browser tests use an emulated Quest and a fake CLI in a temporary directory. They must never modify the live data directory. Use real hardware for comfort, hand tracking, anchor accuracy and refresh-rate verification.
- Keep local and Sprite secrets outside source control. Use native Go deployment scripts only when deployment is requested. Model updates must never restart the service or reload the page.
