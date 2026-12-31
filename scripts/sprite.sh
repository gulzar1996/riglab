#!/bin/sh
set -eu
org=${FLY_ORG:-personal}
name=${SPRITE_NAME:-byo-gaming-rig}
base=/home/sprite/gaming-rig

remote() { fly sprites exec -o "$org" -s "$name" --no-port-forward -- "$@"; }
checkpoint() { fly sprites checkpoint create -o "$org" -s "$name" --comment 'Riglab before update'; }

codex_login() {
  fly sprites exec -o "$org" -s "$name" --no-port-forward --tty -- sh -ec '
    export PATH="$HOME/.local/node_modules/.bin:$PATH"
    if ! codex login status >/dev/null 2>&1; then
      codex login --device-auth
      codex login status >/dev/null 2>&1
    fi
    echo "Codex is signed in on this Sprite."'
}

case "$1" in
login)
  remote test -f "$base/.riglab"
  codex_login
  ;;
copy-token)
  token=$(remote cat "$base/owner-token")
  test -n "$token" || { echo "Sprite owner token is empty." >&2; exit 1; }
  printf '%s' "$token" | pbcopy
  echo "Copied the owner token for $name to the clipboard."
  ;;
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
  codex_login
  ;;
deploy)
  remote test -f "$base/.riglab"
  checkpoint
  fly sprites file push -o "$org" -s "$name" bin/rig-linux "$base/bin/rig.next"
  fly sprites file push -o "$org" -s "$name" scripts/serve.sh "$base/serve.sh"
  remote sh -ec 'cd "$1/bin"; chmod 700 rig.next; mv rig.next rig' sh "$base"
  fly sprites services register -o "$org" -s "$name" http --port 8080 --restart always --cwd "$base" -- /bin/sh "$base/serve.sh"
  # Registering an unchanged service definition can leave the old binary running.
  fly sprites services restart -o "$org" -s "$name" http
  remote curl -fsS --retry 8 --retry-connrefused http://127.0.0.1:8080/health
  served=$(remote curl -fsS http://127.0.0.1:8080/)
  if [ "$served" != "$(cat web/dist/index.html)" ]; then
    echo "Sprite is not serving the frontend from this build." >&2
    exit 1
  fi
  fly sprites config update -o "$org" "$name" --url-auth public
  fly sprites url -o "$org" -s "$name"
  ;;
logs) fly sprites services logs -o "$org" -s "$name" http ;;
checkpoint) checkpoint ;;
*) exit 2 ;;
esac
