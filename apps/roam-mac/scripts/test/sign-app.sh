# shellcheck shell=bash
# shellcheck disable=SC2154 # lib.sh's variables ($scratch, $feed, $key, $dl): test-scripts.sh sources it first
# scripts/sign-app.sh's signing policy, on an app holding Sparkle as the Release build embeds it: a special file, a link
# leaving its folder, a folder another account cannot enter, and for a release the update policy (values and their
# types) each fail it. With a payload of the listed code, small programs of their architectures and a Node the copied
# scripts pin, it signs ad hoc and checks every signature; native code anywhere else, a listed file of another
# architecture, a changed Node, or an app of the other variant fails it.

# What sign-app.sh says of the fixture app after `$@` changed it (run in the app's folder), signed as the environment
# says.
sign() {
	sparkle_app "$scratch/Hooty Dev.app"
	(cd "$scratch/Hooty Dev.app" && "$@")
	scripts/sign-app.sh "$scratch/Hooty Dev.app"
}

test_a_special_file_fails() {
	expect_failure "the bundle holds a special file" sign mkfifo Contents/pipe
}

test_an_absolute_link_fails() {
	expect_failure "Contents/tmp points outside its folder: /tmp" sign ln -s /tmp Contents/tmp
}

test_a_link_climbing_out_of_its_folder_fails() {
	expect_failure "Contents/up points outside its folder: ../.." sign ln -s ../.. Contents/up
}

test_a_folder_another_account_cannot_enter_fails() {
	expect_failure "Contents/Frameworks is 700: another account cannot enter it" sign chmod 700 Contents/Frameworks
}

# Signs as a release of team ABCDE12345, with the channel given as `$1` and `$2`, by a stand-in identity: `security`
# first on the PATH, which shows a self-signed certificate of that team, as signing-identity.sh asks for it.
release() {
	local certificate="$scratch/certificate.pem" sha1
	/usr/bin/openssl req -x509 -newkey rsa:2048 -nodes -days 1 -keyout "$scratch/key.pem" -out "$certificate" \
		-subj "/CN=Developer ID Application: Test (ABCDE12345)/OU=ABCDE12345/O=Test/C=US" 2>/dev/null
	sha1="$(/usr/bin/openssl x509 -in "$certificate" -noout -fingerprint -sha1 | sed 's/.*=//; s/://g')"
	mkdir -p "$scratch/bin"
	cat >"$scratch/bin/security" <<-SECURITY
		#!/bin/sh
		case "\$1" in
			find-certificate) echo "SHA-1 hash: $sha1"; cat "$certificate" ;;
			find-identity) echo '  1) $sha1 "Developer ID Application: Test (ABCDE12345)"' ;;
		esac
	SECURITY
	chmod +x "$scratch/bin/security"
	PATH="$scratch/bin:$PATH" DEVELOPMENT_TEAM=ABCDE12345 CODE_SIGN_IDENTITY="Developer ID Application" \
		PI_FEED_URL="$1" PI_SPARKLE_PUBLIC_KEY="$2" sign "${@:3}"
}

test_a_release_with_the_channel_reaches_the_payload_check() {
	expect_failure "runtime is missing" release "$feed" "$key" true
}

test_a_release_without_the_channel_fails() {
	expect_failure "PI_FEED_URL is no https URL with a host" release "" "" true
}

test_a_release_of_another_channel_fails() {
	expect_failure "the app's feed is not PI_FEED_URL" \
		release https://dl.earendil.com/pi-roam-mac-dev/stable/appcast.xml "$key" true
}

test_a_release_whose_feed_is_not_https_with_a_host_fails() {
	local url
	for url in http://dl.earendil.com/pi-roam-mac-dev/nightly/appcast.xml https://:443/appcast.xml; do
		rm -rf "$scratch/Hooty Dev.app"
		expect_failure "PI_FEED_URL is no https URL with a host" release "$url" "$key" true
	done
}

test_a_release_whose_key_is_no_key_fails() {
	expect_failure "PI_SPARKLE_PUBLIC_KEY is no 32-byte key in base64" release "$feed" "$(echo short | base64)" true
}

test_a_release_whose_key_is_no_string_fails() {
	expect_failure "the app's key is not PI_SPARKLE_PUBLIC_KEY, as a string" \
		release "$feed" "$key" plutil -replace SUPublicEDKey -data "$key" Contents/Info.plist
}

test_a_release_whose_feed_ends_in_a_newline_fails() {
	expect_failure "the app's feed is not PI_FEED_URL, as a string" \
		release "$feed" "$key" plutil -replace SUFeedURL -string "$feed"$'\n' Contents/Info.plist
}

test_a_release_with_a_sparkle_setting_of_another_type_fails() {
	expect_failure "the app's SUAutomaticallyUpdate is not App/Info.plist's" \
		release "$feed" "$key" plutil -replace SUAutomaticallyUpdate -string true Contents/Info.plist
}

test_a_release_with_another_sparkle_key_fails() {
	expect_failure "the app's Sparkle keys are not App/Info.plist's" \
		release "$feed" "$key" plutil -insert SUAllowsAutomaticUpdates -bool NO Contents/Info.plist
}

test_a_release_with_a_sparkle_setting_changed_fails() {
	expect_failure "the app's SUAutomaticallyUpdate is not App/Info.plist's" \
		release "$feed" "$key" plutil -replace SUAutomaticallyUpdate -bool NO Contents/Info.plist
}

test_a_release_with_another_key_fails() {
	expect_failure "the app's key is not PI_SPARKLE_PUBLIC_KEY" \
		release "$feed" "$(head -c 32 /dev/zero | tr '\0' '\10' | base64)" true
}

# Signs the fixture app with a payload of scripts/pins/payload-code.txt's files, each a small program of its
# architecture, and a pi-env daemon of Linux, by a copy of the scripts whose pins name that Node, after `$@` changed it
# (run in the app's folder).
sign_payload() {
	local runtime="$scratch/Hooty Dev.app/Contents/Resources/runtime" tree="$scratch/tree/apps/roam-mac" path architecture
	sparkle_app "$scratch/Hooty Dev.app"
	cp /usr/bin/true "$scratch/Hooty Dev.app/Contents/MacOS/Hooty Dev"
	echo 'int main(void) { return 0; }' >"$scratch/main.c"
	while IFS=$'\t' read -r path _ architecture; do
		mkdir -p "$(dirname "$runtime/$path")"
		cc -arch "$architecture" -o "$runtime/$path" "$scratch/main.c"
	done < <(grep -v -e '^#' -e '^$' scripts/pins/payload-code.txt)
	mkdir -p "$runtime/pi-roam/node_modules/@earendil-works/pi-env/bin/pi-env-linux-x64"
	printf '\177ELF\2\1\1' >"$runtime/pi-roam/node_modules/@earendil-works/pi-env/bin/pi-env-linux-x64/pi-env"
	mkdir -p "$tree/App"
	cp -R scripts Config "$tree/"
	cp App/Info.plist App/Pi.entitlements "$tree/App/"
	local digest
	digest="$(cd "$runtime/chromium" && find . -type f -print0 | LC_ALL=C sort -z |
		xargs -0 shasum -a 256 | shasum -a 256 | cut -c1-64)"
	sed -i '' "s/^CHROMIUM_TREE_SHA256=.*/CHROMIUM_TREE_SHA256=$digest/" "$tree/scripts/pins/pins.env"
	(cd "$scratch/Hooty Dev.app" && "$@")
	sed -i '' "s/^NODE_BINARY_SHA256=.*/NODE_BINARY_SHA256=$(shasum -a 256 <"$runtime/node/bin/node" | cut -c1-64)/" \
		"$tree/scripts/pins/pins.env"
	"$tree/scripts/sign-app.sh" "$scratch/Hooty Dev.app"
}

test_a_payload_as_listed_is_signed_and_its_signatures_checked() {
	local said
	said="$(expect_success sign_payload true)"
	grep -q '^signed .*/Hooty Dev.app (-)$' <<<"$said" || fail "$said"
	grep -q '^[0-9a-f]\{64\} [0-9]* node/bin/node$' "$scratch/Hooty Dev.app/Contents/Resources/runtime/MANIFEST" ||
		fail "no MANIFEST line for Node"
	codesign -d --entitlements - --xml "$scratch/Hooty Dev.app/Contents/Resources/runtime/node/bin/node" 2>/dev/null |
		grep -q com.apple.security.cs.allow-jit || fail "Node has not its entitlements"
}

# sign_payload runs this in a temporary app before the first signature. The SwiftPM stand-in builds a tiny Mach-O.
computer_helper="Contents/Helpers/Hooty Computer.app"
computer_plugin="Contents/Resources/runtime/pi-roam/node_modules/@earendil-works/pi-roam/plugins/hooty-computer"
with_computer() {
	mkdir -p "$computer_plugin"
	echo '{"name":"hooty.computer"}' >"$computer_plugin/plugin.json"
	stand_in_computer_build "$scratch/tree"
	PATH="$scratch/bin:$PATH" "$scratch/tree/apps/roam-mac/scripts/build-computer.sh" "$PWD" >/dev/null
	"$@"
}

test_the_computer_helper_is_signed_independently_without_entitlements() {
	local app="$scratch/Hooty Dev.app" helper details manifest
	helper="$app/$computer_helper"
	manifest="$app/Contents/Resources/runtime/MANIFEST"
	expect_success sign_payload with_computer true >/dev/null
	codesign --verify --strict "$helper"
	details="$(codesign -dvv "$helper" 2>&1)"
	grep -Fxq 'Identifier=com.hooty.app.dev.computer' <<<"$details" || fail "wrong helper identity: $details"
	grep -Fxq 'Signature=adhoc' <<<"$details" || fail "not ad hoc: $details"
	[ -z "$(codesign -d --entitlements - --xml "$helper" 2>/dev/null)" ] || fail "unexpected helper entitlements"
	grep -q '/hooty-computer/plugin.json$' "$manifest" || fail "no Computer Use plugin in the runtime"
	if grep -q 'ComputerBridge' "$manifest"; then fail "helper shipped in mutable runtime"; fi
	plutil -replace CFBundleVersion -string 2 "$helper/Contents/Info.plist"
	if codesign --verify --strict "$helper" 2>/dev/null; then fail "tampered helper verified"; fi
	if codesign --verify --deep --strict "$app" 2>/dev/null; then fail "tampered nested code verified"; fi
}

test_a_computer_plugin_without_a_helper_fails() {
	expect_failure "missing or linked $computer_helper" sign_payload with_computer rm -r "$computer_helper"
}

test_a_helper_without_the_computer_plugin_fails() {
	expect_failure "$computer_helper without hooty.computer" sign_payload with_computer rm -r "$computer_plugin"
}

test_a_computer_helper_of_a_different_variant_fails() {
	expect_failure "invalid $computer_helper metadata" sign_payload with_computer \
		plutil -replace CFBundleIdentifier -string com.hooty.app.computer "$computer_helper/Contents/Info.plist"
}

test_a_computer_helper_with_string_instead_of_boolean_fails() {
	expect_failure "invalid $computer_helper metadata" sign_payload with_computer \
		plutil -replace LSUIElement -string true "$computer_helper/Contents/Info.plist"
}

test_a_computer_helper_with_a_link_fails() {
	expect_failure "unexpected file or link in $computer_helper" sign_payload with_computer \
		ln -s ComputerBridge "$computer_helper/Contents/MacOS/link"
}

test_a_computer_helper_with_a_second_binary_fails() {
	expect_failure "unexpected file or link in $computer_helper" sign_payload with_computer \
		cp /usr/bin/true "$computer_helper/Contents/MacOS/extra"
}

test_a_computer_bridge_of_another_architecture_fails() {
	expect_failure "ComputerBridge is no arm64 executable" sign_payload with_computer \
		cp Contents/Resources/runtime/pi-roam/node_modules/@earendil-works/pi-env/bin/pi-env-darwin-x64/pi-env \
		"$computer_helper/Contents/MacOS/ComputerBridge"
}

test_a_tampered_engine_is_not_signed() {
	expect_failure "Chromium does not match the pinned tree" \
		sign_payload touch Contents/Resources/runtime/chromium/extra.pak
}

test_native_code_where_none_belongs_fails() {
	expect_failure "native code where none belongs (mach-o): Contents/Resources/tool" \
		sign_payload cp /usr/bin/true Contents/Resources/tool
}

test_a_daemon_of_another_system_outside_pi_envs_bin_fails() {
	expect_failure "native code where none belongs (elf): Contents/Resources/runtime/lib.so" \
		sign_payload bash -c "printf '\177ELF\2\1\1' >Contents/Resources/runtime/lib.so"
}

test_a_listed_file_of_another_architecture_fails() {
	expect_failure "pi-roam/node_modules/@esbuild/darwin-arm64/bin/esbuild is no Mach-O file of arm64" \
		sign_payload bash -c "echo 'int main(void) { return 0; }' | cc -arch x86_64 -x c - \
			-o Contents/Resources/runtime/pi-roam/node_modules/@esbuild/darwin-arm64/bin/esbuild"
}

test_a_node_other_than_the_pinned_one_fails() {
	local runtime="$scratch/Hooty Dev.app/Contents/Resources/runtime"
	sparkle_app "$scratch/Hooty Dev.app"
	mkdir -p "$runtime/node/bin"
	cp /usr/bin/true "$runtime/node/bin/node"
	expect_failure "node/bin/node is not the pinned Node" scripts/sign-app.sh "$scratch/Hooty Dev.app"
}

test_an_app_of_the_other_variant_fails() {
	PI_VARIANT=public expect_failure "the app's bundle id is not com.hooty.app" sign_payload true
}

test_computer_profile_cannot_upgrade_adhoc_signing() {
	HOOTY_COMPUTER_PROFILE="$scratch/missing.provisionprofile" expect_failure \
		"a Computer profile requires its Developer ID helper" sign_payload with_computer true
}
