#!/bin/bash
# ./scripts/build-computer.sh <unsigned staging app>  →  Contents/Helpers/Hooty Computer.app
# PI_VARIANT selects the containing app's identity. Build only the production bridge, never a Lab app or a
# previously signed installation. sign-app.sh signs this bundle on its own before signing its parent.
set -euo pipefail
unset CDPATH
umask 022
fail() {
	echo "build-computer: $*" >&2
	exit 1
}
[ $# = 1 ] || fail "usage: build-computer.sh <unsigned staging app>"
app="${1%/}"
[[ "$app" = *.app && -d "$app/Contents" && ! -L "$app" && ! -L "$app/Contents" ]] ||
	fail "expected a staging .app with a Contents directory"
app="$(cd "$app" && pwd -P)"
cd "$(dirname "$0")/.."
source scripts/variant.sh
load_variant || exit 1
helpers="$app/Contents/Helpers"
helper="$helpers/Hooty Computer.app"
[ ! -e "$app/Contents/_CodeSignature" ] && [ ! -L "$app/Contents/_CodeSignature" ] || fail "parent already signed"
[ ! -L "$helpers" ] && [ ! -e "$helper" ] && [ ! -L "$helper" ] || fail "refusing to replace or link a helper"
if [ -e "$app/Contents/Info.plist" ]; then
	[ "$(plutil -extract CFBundleIdentifier raw -o - "$app/Contents/Info.plist")" = "$bundle_id" ] ||
		fail "parent bundle id is not $bundle_id"
fi

package="$(cd ../../plugins/hooty-computer && pwd -P)"
build=(swift build -c release --product ComputerBridge --jobs 4 --arch arm64 --package-path "$package"
	--scratch-path "$package/.artifacts/packaging/build")
"${build[@]}" >&2
bridge="$("${build[@]}" --show-bin-path)/ComputerBridge"
[ -f "$bridge" ] && [ ! -L "$bridge" ] && [ -x "$bridge" ] && [ "$(lipo -archs "$bridge")" = arm64 ] ||
	fail "expected an arm64 ComputerBridge executable"

mkdir -p "$helpers"
# Exclusive creation: not even a second concurrent build can overwrite an existing helper.
mkdir "$helper"
trap 'rm -rf "$helper"' EXIT
mkdir -p "$helper/Contents/MacOS"
install -m 755 "$bridge" "$helper/Contents/MacOS/ComputerBridge"
cat >"$helper/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
	<key>CFBundleIdentifier</key><string>$bundle_id.computer</string>
	<key>CFBundleName</key><string>Hooty Computer</string>
	<key>CFBundleDisplayName</key><string>Hooty Computer</string>
	<key>CFBundleExecutable</key><string>ComputerBridge</string>
	<key>CFBundlePackageType</key><string>APPL</string>
	<key>CFBundleVersion</key><string>1</string>
	<key>CFBundleShortVersionString</key><string>0.6.0</string>
	<key>LSMinimumSystemVersion</key><string>26.2</string>
	<key>LSUIElement</key><true/>
	<key>NSAccessibilityUsageDescription</key><string>按你的请求，使用辅助功能读取和操作你允许的应用界面。</string>
</dict>
</plist>
PLIST
plutil -lint -s "$helper/Contents/Info.plist"
trap - EXIT
echo "$helper"
