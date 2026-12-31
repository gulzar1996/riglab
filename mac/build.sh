#!/bin/sh
set -eu
app=bin/Riglab.app
contents="$app/Contents"
mkdir -p "$contents/MacOS" "$contents/Resources"
cp mac/Info.plist "$contents/"
cp bin/rig "$contents/MacOS/rig.new"
mv -f "$contents/MacOS/rig.new" "$contents/MacOS/rig"
go build -trimpath -o "$contents/MacOS/bridge" ./cmd/bridge
seed="$contents/Resources/seed.json"
if test -f data/current.json; then
    plutil -extract model json -o "$seed" data/current.json
else
    cp models/default.json "$seed"
fi
bin/rig -validate "$seed"
rm -rf "$contents/Resources/extension"
mkdir "$contents/Resources/extension"
cp extension/*.js extension/*.html extension/manifest.json "$contents/Resources/extension/"
swiftc -parse-as-library -target "$(uname -m)-apple-macosx13.0" mac/Riglab.swift -o "$contents/MacOS/Riglab"
for helper in rig bridge; do
    codesign --force --sign - --identifier "local.riglab.$helper" "$contents/MacOS/$helper"
done
codesign --force --sign - "$app"
codesign --verify --deep --strict "$app"
