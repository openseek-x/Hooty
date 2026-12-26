# shellcheck shell=bash
# The app's variant and its names (README, "Variants"), sourced by the scripts that build, sign, pack, check or publish
# the app. PI_VARIANT names it: dev (unset: dev) or public. Its names are Config/App.xcconfig's, which defines each
# variant once and which the build reads too:
#
#   variant       dev or public
#   product_name  `Hooty Dev`: the app's name, its executable's and its disk image's volume
#   app_name      `Hooty Dev.app`: the bundle's
#   bundle_id     `com.hooty.app.dev`
#   file_name     `Hooty-Dev`: the product name with `-` for each space, which names the app's files in CI and on
#                 dl.earendil.com (dl takes no space in a name, earendil-pkg's src/dl/names.ts)

# Sets the variables above from PI_VARIANT; fails, saying why, for any other variant.
# shellcheck disable=SC2034 # the variables are the sourcing script's
load_variant() {
	local config
	config="$(dirname "${BASH_SOURCE[0]}")/../Config/App.xcconfig"
	# One whole-app download, including the pinned Chromium runtime (~105 MB compressed).
	# Keep DMG creation, verification and both Sparkle feeds on the same bounded size.
	dmg_bytes=270000000
	variant="${PI_VARIANT:-dev}"
	case "$variant" in
		dev | public) ;;
		*) echo "variant: PI_VARIANT is $variant, not dev or public" >&2 && return 1 ;;
	esac
	product_name="$(sed -n "s/^PI_PRODUCT_NAME_$variant = //p" "$config")"
	bundle_id="$(sed -n "s/^PI_BUNDLE_ID_$variant = //p" "$config")"
	[ -n "$product_name" ] && [ -n "$bundle_id" ] || {
		echo "variant: $config names no product name and bundle id of $variant" >&2
		return 1
	}
	app_name="$product_name.app"
	file_name="${product_name// /-}"
}

# For a local, updater-free QA image only. Read the packaged plugin, never a developer's source or file name.
# Release builds continue to get their independent app version from version.txt and their ordering from git.
browser_qa_version() {
	local source="$1/pi-roam/node_modules/@earendil-works/pi-roam/plugins/hooty-browser/plugin.json" short
	if [[ "$variant" != dev || -n "${PI_FEED_URL:-}${PI_SPARKLE_PUBLIC_KEY:-}" ]]; then
		echo "browser QA: use the dev variant without an update feed" >&2
		return 1
	fi
	short="$(plutil -extract version raw -o - "$source")" || return 1
	[[ "$short" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || return 1
	echo "$short"
}
