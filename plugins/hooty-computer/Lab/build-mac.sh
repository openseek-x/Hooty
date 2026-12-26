#!/bin/bash
# Build only. Never launch the helper or request TCC permission from a build.
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
swift build -c release --jobs 4
bin=$(swift build -c release --show-bin-path)
mkdir -p .artifacts
work=$(mktemp -d .artifacts/acceptance.XXXXXX)
host="$work/Hooty Computer Lab.app"
fixture="$host/Contents/Helpers/ComputerFixture.app"

bundle() {
  local path=$1 name=$2 id=$3
  mkdir -p "$path/Contents/MacOS"
  cp "$bin/$name" "$path/Contents/MacOS/$name"
  cat >"$path/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>$name</string>
<key>CFBundleIdentifier</key><string>$id</string>
<key>CFBundleName</key><string>$(basename "$path" .app)</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string>
<key>CFBundleShortVersionString</key><string>0.1.0</string>
<key>LSMinimumSystemVersion</key><string>26.2</string>
<key>LSUIElement</key><true/>
</dict></plist>
PLIST
  plutil -lint "$path/Contents/Info.plist"
  codesign --force --sign - --options runtime "$path"
}

bundle "$fixture" ComputerFixture local.hooty.ComputerFixture
bundle "$host" ComputerLab local.hooty.ComputerLab
codesign --verify --strict --deep --verbose=2 "$host"
printf 'Local test only (ad hoc): %s/%s\n' "$PWD" "$host"
