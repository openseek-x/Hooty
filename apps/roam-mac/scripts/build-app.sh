#!/bin/bash
# Builds the app as it ships, unsigned (ERNDL-1375), in the variant PI_VARIANT names (scripts/variant.sh; dev by
# default): a Release build without code signing, with the payload (scripts/payload.sh, which runs first: Node and this
# commit's Pi Roam) in Contents/Resources/runtime and Hooty Computer.app in Contents/Helpers for the desktop plugin.
# This is CI's build job, which holds no key (ERNDL-1089);
# scripts/sign-app.sh signs the result. The artifact travels as an archive that keeps file modes
# (scripts/app-zip.sh), not as loose files.
#
# The update channel comes from the environment (ERNDL-1383): PI_FEED_URL, its appcast, and PI_SPARKLE_PUBLIC_KEY, its
# EdDSA public key, go into the app's Info.plist (SUFeedURL, SUPublicEDKey): both, or neither, for an app with no
# updater; one alone fails the build.
#
# The version: CFBundleVersion is the commit's committer time in UTC to the minute (`202612100214`, ERNDL-1218,
# ERNDL-1384), which Sparkle orders builds by; scripts/channel.sh makes the same version from GitHub's committer time,
# so a change here changes it there too. The short version, the one people read, is Hooty's own (apps/roam-mac/version.txt,
# three integers; it starts at 0.0.1).
#
#   ./scripts/build-app.sh   → build/<the variant's app> (build/Hooty Dev.app), unsigned; build/runtime must exist
set -euo pipefail
unset CDPATH
cd "$(dirname "$0")/.."
source scripts/variant.sh
load_variant || exit 1
case "${PI_FEED_URL:+feed}/${PI_SPARKLE_PUBLIC_KEY:+key}" in
	feed/ | /key) echo "build-app: PI_FEED_URL and PI_SPARKLE_PUBLIC_KEY go together: set both, or neither" >&2 && exit 1 ;;
esac
[ -d build/runtime ] || {
	echo "build-app: build/runtime is missing (scripts/payload.sh makes it)" >&2
	exit 1
}
short_version="$(tr -d '[:space:]' < version.txt)"
# Apple's rule for CFBundleShortVersionString: three integers, no pre-release part.
[[ "$short_version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || {
	echo "build-app: apps/roam-mac/version.txt's version $short_version is not three integers" >&2
	exit 1
}
version="$(TZ=UTC git log -1 --format=%cd --date='format-local:%Y%m%d%H%M')"

# Local test builds may share a commit but contain different uncommitted preview code.
if [[ "${HOOTY_BROWSER_QA:-}" = 1 ]]; then
	short_version="$(browser_qa_version build/runtime)"
	version="$(date -u +%Y%m%d%H%M)"
fi

# Derived data of the variant's own: in another variant's, Xcode keeps that variant's files in the app (its icon).
xcodebuild -quiet -scheme Pi -configuration Release -derivedDataPath "build/dd-$variant" CODE_SIGNING_ALLOWED=NO \
	PI_VARIANT="$variant" PI_FEED_URL="${PI_FEED_URL:-}" PI_SPARKLE_PUBLIC_KEY="${PI_SPARKLE_PUBLIC_KEY:-}" \
	CURRENT_PROJECT_VERSION="$version" MARKETING_VERSION="$short_version" build
app="build/$app_name"
rm -rf "$app"
ditto "build/dd-$variant/Build/Products/Release/$app_name" "$app"
ditto build/runtime "$app/Contents/Resources/runtime"
[[ "$(plutil -extract CFBundleShortVersionString raw -o - "$app/Contents/Info.plist")" = "$short_version" &&
	"$(plutil -extract CFBundleVersion raw -o - "$app/Contents/Info.plist")" = "$version" ]] || {
	echo "build-app: built application version differs from the requested version" >&2
	exit 1
}
if [ -d "$app/Contents/Resources/runtime/pi-roam/node_modules/@earendil-works/pi-roam/plugins/hooty-computer" ]; then
	./scripts/build-computer.sh "$app" >&2
fi
echo "$app"
