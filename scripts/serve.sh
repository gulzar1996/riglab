#!/bin/sh
set -eu
umask 077
cd /home/sprite/gaming-rig
export RIG_ADDR=0.0.0.0:8080 RIG_DATA="$PWD/data" RIG_SPRITE=1
export PATH="$HOME/.local/node_modules/.bin:$PATH"
RIG_OWNER_TOKEN=$(cat owner-token)
test -n "$RIG_OWNER_TOKEN"
export RIG_OWNER_TOKEN
exec ./bin/rig
