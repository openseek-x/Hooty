#!/bin/bash
# A separate signing identity. Never replace the existing fixture Pilot.
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
mkdir -p .artifacts
swift build --jobs 4 --product ComputerBridge
work=$(mktemp -d .artifacts/apps.XXXXXX)
python3 Lab/build-boop.py "$work"
target="$work/Targets/Boop Offline.app"
pin=$(/usr/bin/codesign -dvvv "$target" 2>&1 | sed -n 's/^CDHash=//p')
[[ "$pin" =~ ^[a-f0-9]{40}$ ]]
app="$work/Hooty App Pilot.app"
mkdir -p "$app/Contents/MacOS"
cp "$(swift build --show-bin-path)/ComputerBridge" "$app/Contents/MacOS/ComputerBridge"
cat > "$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>ComputerBridge</string>
<key>CFBundleIdentifier</key><string>local.hooty.AppPilot</string>
<key>CFBundleName</key><string>Hooty App Pilot</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>3</string>
<key>CFBundleShortVersionString</key><string>0.3.2</string>
<key>OfflineBoopCDHash</key><string>$pin</string>
<key>LSMinimumSystemVersion</key><string>26.2</string>
<key>LSUIElement</key><true/>
</dict></plist>
PLIST
/usr/bin/plutil -lint "$app/Contents/Info.plist"
/usr/bin/codesign --force --sign - --options runtime "$app"
/usr/bin/codesign --verify --strict --deep "$app"
printf '%s\n' "$PWD/$app" > "$work/bundle.path"
cp "$work/bundle.path" .artifacts/current-apps.path
printf 'App Pilot: %s/%s\n' "$PWD" "$app"
