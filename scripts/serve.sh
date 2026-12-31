#!/bin/sh
set -eu
umask 077
cd /home/sprite/gaming-rig
export RIG_ADDR=0.0.0.0:8080 RIG_DATA="$PWD/data" RIG_SPRITE=1
export PATH="$HOME/.local/node_modules/.bin:$PATH"
codex --version || echo "Codex version check failed" >&2
codex login status >/dev/null 2>&1 || echo "Codex login unavailable. Run make sprite-login on your Mac before submitting prompts." >&2
RIG_OWNER_TOKEN=$(cat owner-token)
test -n "$RIG_OWNER_TOKEN"
export RIG_OWNER_TOKEN
exec ./bin/rig
