# shellcheck shell=bash
# shellcheck disable=SC2154 # lib.sh's variables ($scratch, $feed, $key, $dl): test-scripts.sh sources it first
# scripts/build-app.sh: the feed and the key go together; either alone fails before anything is built (a copy of the
# script in a tree of its own, so nothing would build into this checkout). It makes the variant's app at build/<its
# name> with the committer time in UTC to the minute as its version, whatever the commit's own time zone or the build
# machine's, and Hooty's version as its short version (a repository of its own, with one commit at the time given, and
# a stand-in xcodebuild).

# A copy of the build scripts with Hooty's version $1 (1.10.0 by default).
tree() {
	mkdir -p "$scratch/repo/apps/roam-mac/scripts" "$scratch/repo/apps/roam-mac/Config"
	cp scripts/build-app.sh scripts/build-computer.sh scripts/variant.sh "$scratch/repo/apps/roam-mac/scripts/"
	cp Config/App.xcconfig "$scratch/repo/apps/roam-mac/Config/"
	echo "${1:-1.10.0}" >"$scratch/repo/apps/roam-mac/version.txt"
}

# What a copy of build-app.sh says with the environment given.
build() {
	tree
	env "$@" "$scratch/repo/apps/roam-mac/scripts/build-app.sh"
}

test_the_feed_or_the_key_alone_fails() {
	local alone
	for alone in PI_FEED_URL="$feed" PI_SPARKLE_PUBLIC_KEY="$key"; do
		expect_failure "PI_FEED_URL and PI_SPARKLE_PUBLIC_KEY go together" \
			build PI_FEED_URL= PI_SPARKLE_PUBLIC_KEY= "$alone"
	done
}

test_another_variant_fails() {
	expect_failure "PI_VARIANT is stable, not dev or public" build PI_VARIANT=stable
}

# What a copy of build-app.sh in a repository of its own, committed at $1, with Hooty's version $2 and the variant $3
# (none: the default), passes xcodebuild as the variant and the versions, on a machine in Los Angeles; the stand-in
# xcodebuild makes the build's app of that variant, which must be at build/$4 with its payload.
built() {
	local repo="$scratch/repo" app="$scratch/repo/apps/roam-mac"
	tree "$2"
	mkdir -p "$app/build/runtime" "$scratch/bin"
	git -C "$repo" init -q
	git -C "$repo" add apps
	GIT_COMMITTER_DATE="$1" git -C "$repo" -c user.name=Test -c user.email=test@example.com commit -q -m build
	cat >"$scratch/bin/xcodebuild" <<-'XCODEBUILD'
		#!/bin/bash
		printf '%s\n' "$@" | grep -E '^(PI_VARIANT|CURRENT_PROJECT_VERSION|MARKETING_VERSION)=' >said
		variant="$(sed -n 's/^PI_VARIANT=//p' said)"
		name="$(sed -n "s/^PI_PRODUCT_NAME_$variant = //p" Config/App.xcconfig)"
		contents="build/dd-$variant/Build/Products/Release/$name.app/Contents"
		mkdir -p "$contents/MacOS"
		plutil -create xml1 "$contents/Info.plist"
		identifier="$(sed -n "s/^PI_BUNDLE_ID_$variant = //p" Config/App.xcconfig)"
		plutil -insert CFBundleIdentifier -string "$identifier" "$contents/Info.plist"
		plutil -insert CFBundleShortVersionString -string "$(sed -n 's/^MARKETING_VERSION=//p' said)" "$contents/Info.plist"
		plutil -insert CFBundleVersion -string "$(sed -n 's/^CURRENT_PROJECT_VERSION=//p' said)" "$contents/Info.plist"
	XCODEBUILD
	chmod +x "$scratch/bin/xcodebuild"
	expect_success env TZ=America/Los_Angeles PATH="$scratch/bin:$PATH" PI_FEED_URL= PI_SPARKLE_PUBLIC_KEY= \
		${3:+PI_VARIANT="$3"} "$app/scripts/build-app.sh" >/dev/null
	[ -d "$app/build/$4/Contents/Resources/runtime" ] || fail "no app with its payload at build/$4"
	tr '\n' ' ' <"$app/said"
}

test_the_app_has_the_commits_utc_minute_and_pi_roams_version() {
	local said
	said="$(built 2026-12-10T03:14:59+01:00 1.10.0 "" "Hooty Dev.app")"
	[ "$said" = "PI_VARIANT=dev CURRENT_PROJECT_VERSION=202612100214 MARKETING_VERSION=1.10.0 " ] || fail "$said"
}

test_the_minute_is_the_utc_minute() {
	# Before midnight in UTC, after it in the commit's zone.
	local said
	said="$(built 2026-12-10T00:30:00+02:00 1.10.0 "" "Hooty Dev.app")"
	[ "$said" = "PI_VARIANT=dev CURRENT_PROJECT_VERSION=202612092230 MARKETING_VERSION=1.10.0 " ] || fail "$said"
}

test_the_public_variant_is_pi_roam_app() {
	local said
	said="$(built 2026-12-10T03:14:59Z 1.11.2 public "Hooty.app")"
	[ "$said" = "PI_VARIANT=public CURRENT_PROJECT_VERSION=202612100314 MARKETING_VERSION=1.11.2 " ] || fail "$said"
}

test_the_computer_plugin_builds_a_separate_background_app_for_the_right_variant() {
	local mac="$scratch/repo/apps/roam-mac" parent helper info
	stand_in_computer_build "$scratch/repo"
	mkdir -p "$mac/build/runtime/pi-roam/node_modules/@earendil-works/pi-roam/plugins/hooty-computer"
	built 2026-12-10T03:14:59Z 1.11.2 public "Hooty.app" >/dev/null
	parent="$mac/build/Hooty.app"
	helper="$parent/Contents/Helpers/Hooty Computer.app"
	info="$helper/Contents/Info.plist"
	[ -x "$helper/Contents/MacOS/ComputerBridge" ] || fail "missing helper executable"
	[ ! -e "$helper/Contents/_CodeSignature" ] || fail "build step signed the app"
	plutil -convert json -o - "$info" | jq -e '
		.CFBundleIdentifier == "com.hooty.app.computer" and .CFBundleExecutable == "ComputerBridge" and
		.CFBundlePackageType == "APPL" and .CFBundleShortVersionString == "0.6.0" and
		.LSUIElement == true and .LSMinimumSystemVersion == "26.2" and
		(.NSAccessibilityUsageDescription | length > 0)
	' >/dev/null || fail "unexpected Computer Use metadata"
	expect_failure "refusing to replace" env PI_VARIANT=public PATH="$scratch/bin:$PATH" \
		"$mac/scripts/build-computer.sh" "$parent"
	[ -x "$helper/Contents/MacOS/ComputerBridge" ] || fail "overwrote helper"
}

test_a_pi_roam_version_of_another_form_fails() {
	local version
	for version in 1.10 1.10.0-beta.1; do
		rm -rf "$scratch/repo"
		tree "$version"
		mkdir -p "$scratch/repo/apps/roam-mac/build/runtime"
		expect_failure "version $version is not three integers" \
			env PI_FEED_URL= PI_SPARKLE_PUBLIC_KEY= "$scratch/repo/apps/roam-mac/scripts/build-app.sh"
	done
}
