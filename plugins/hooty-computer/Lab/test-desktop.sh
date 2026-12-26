#!/bin/bash
# Real release helper, separate disposable ad-hoc signature, no user app or system prompt.
set -euo pipefail
cd "$(dirname "$0")/.."
source ../../scripts/env.sh
mkdir -p .artifacts
stage="$(mktemp -d "$PWD/.artifacts/desktop.XXXXXX")"
trap 'rm -rf -- "$stage"' EXIT
parent="$stage/Hooty Dev.app"
mkdir -p "$parent/Contents/MacOS" "$stage/runtime/plugins"
cp /usr/bin/true "$parent/Contents/MacOS/Hooty Dev"
plutil -create xml1 "$parent/Contents/Info.plist"
plutil -insert CFBundleIdentifier -string com.hooty.app.dev "$parent/Contents/Info.plist"
plutil -insert CFBundleExecutable -string 'Hooty Dev' "$parent/Contents/Info.plist"
plutil -insert CFBundlePackageType -string APPL "$parent/Contents/Info.plist"
PI_VARIANT=dev "$ROOT/apps/roam-mac/scripts/build-computer.sh" "$parent"
helper="$parent/Contents/Helpers/Hooty Computer.app"
/usr/bin/codesign --force --sign - --options runtime "$helper"
/usr/bin/codesign --force --sign - --options runtime "$parent"
/usr/bin/codesign --verify --strict --deep "$parent"
export COMPUTER_TEST_STAGE="$stage"
node --input-type=module - "$ROOT" "$stage" <<'JS'
import {bundleHootyPlugins} from '../../apps/roam-mac/scripts/hooty-plugins.ts';
import {CHROMIUM_VERSION} from '../../apps/roam-mac/scripts/pins/chromium.ts';
await bundleHootyPlugins(process.argv[2],process.argv[3]+'/runtime',CHROMIUM_VERSION);
JS
node --conditions=source --disable-warning=ExperimentalWarning --test --test-force-exit --test-timeout=45000 --import @earendil-works/pi-roam/v1/testing/register test/desktop-bundle.e2e.ts
