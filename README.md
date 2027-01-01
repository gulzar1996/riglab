# Riglab

**Build your own custom game controller by asking the agent. It'll design and place it live in VR.**

![Side-by-side Quest demos with a steering wheel for night driving, a helicopter flight stick and motorcycle handlebars](docs/controllers.gif)

![A player asks for a helicopter game controller. Their personal agent on Fly.io shows live edits at 2× speed and saves the flight stick. Riglab maps the controls automatically, and the player flies at normal speed.](docs/agent-demo.gif)

## Quick start

From the repository root on macOS or Linux, run the following with Go 1.25+, Node 24 or 25, npm, Make and OpenSSL installed.

```sh
make dev
```

Open [localhost:8080](http://localhost:8080) and drag the wheel to steer. Drag the white bar to move it. You can try the desktop preview without a headset or a coding agent.

You can use any coding agent to create [controller models](models/AGENTS.md). For live design, [set up the built-in agent integration](docs/guide.md#local-launch) and [unlock Build Bot](docs/guide.md#build-bot). Hold **BUILD**, say “Make me a flight stick with an orange trigger,” then release and confirm. Watch the design update in place.

To play on Quest, follow the [Mac menu bar setup](docs/guide.md#mac-menu-bar-app) or [terminal setup](docs/guide.md#drive-a-chrome-game-on-macos).

See the [Riglab guide](docs/guide.md) for the controller library, setup, [live design API](docs/guide.md#live-design-api), deployment and testing.

## License

[MIT](LICENSE)
