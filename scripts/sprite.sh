#!/bin/sh
set -eu
org=${FLY_ORG:-personal}
name=${SPRITE_NAME:-byo-gaming-rig}
base=/home/sprite/gaming-rig

remote() { fly sprites exec -o "$org" -s "$name" --no-port-forward -- "$@"; }
checkpoint() { fly sprites checkpoint create -o "$org" -s "$name" --comment 'Riglab before update'; }

case "$1" in
setup)
  fly auth whoami >/dev/null
  names=$(fly sprites list -o "$org" --quiet)
  if ! printf '%s\n' "$names" | grep -Fxq "$name"; then
    fly sprites create -o "$org" "$name" --skip-console
    remote sh -ec 'umask 077; mkdir -p "$1"; touch "$1/.riglab"' sh "$base"
  fi
  remote test -f "$base/.riglab" || { echo "Existing Sprite is not a Riglab instance. Set SPRITE_NAME." >&2; exit 1; }
  remote sh -ec '
    umask 077
    mkdir -p "$1/bin" "$1/data"
    test -s "$1/owner-token" || openssl rand -hex 32 > "$1/owner-token"
    command -v codex >/dev/null || npm install --prefix "$HOME/.local" @openai/codex@0.180.0
  ' sh "$base"
  fly sprites exec -o "$org" -s "$name" --tty -- sh -ec '
    export PATH="$HOME/.local/node_modules/.bin:$PATH"
    codex login status || codex login --device-auth'
  ;;
deploy)
  remote test -f "$base/.riglab"
  checkpoint
  fly sprites file push -o "$org" -s "$name" bin/rig-linux "$base/bin/rig.next"
  fly sprites file push -o "$org" -s "$name" scripts/serve.sh "$base/serve.sh"
  remote sh -ec 'cd "$1/bin"; chmod 700 rig.next; mv rig.next rig' sh "$base"
  fly sprites services register -o "$org" -s "$name" http --port 8080 --restart always --cwd "$base" -- /bin/sh "$base/serve.sh"
  remote curl -fsS --retry 8 --retry-connrefused http://127.0.0.1:8080/health
  fly sprites config update -o "$org" "$name" --url-auth public
  fly sprites url -o "$org" -s "$name"
  ;;
logs) fly sprites services logs -o "$org" -s "$name" http ;;
checkpoint) checkpoint ;;
*) exit 2 ;;
esac
