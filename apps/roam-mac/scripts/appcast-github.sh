#!/bin/bash
# Makes the macOS release channel's appcast for a new DMG, for a GitHub release as the channel (Hooty): the
# channel holds `appcast.xml` and each build's `<file_name>-<short version>.dmg` (Hooty-<short version>.dmg for the
# public variant, Hooty-Dev-<short version>.dmg for the dev variant; the short version is CFBundleShortVersionString,
# e.g. Hooty-0.0.1.dmg) as assets of one rolling prerelease
# (`mac`), and the feed lists one item, the newest build, with no deltas (the app downloads the whole DMG).
#
# It reads the channel's feed at <feed URL> (404: the first build) and checks its signature; refuses a build that is
# not newer than the feed's newest (a re-run of the same commit: prints so and exits 0, leaving no <folder>); reads the
# new app out of the DMG for its build version (CFBundleVersion, the commit's UTC minute) and short version
# (CFBundleShortVersionString), its SUFeedURL (must be <feed URL>)
# and its minimum macOS; runs Sparkle's generate_appcast on the new DMG with <download prefix> as the enclosures' URL
# prefix (the app's Info.plist names the same feed, so a build only ever follows the channel it was built for); and
# checks what it made: the feed's signature, its one item being the new build version with the DMG's URL, length and an
# EdDSA signature that verifies. If <release notes file> (markdown) is given, it is copied beside the DMG as
# `<file_name>-<short version>.md` and embedded into the item's description, so the app shows it as the update's notes.
#
# The key is read from SPARKLE_PRIVATE_KEY (base64 of a 32-byte seed, or of 96 bytes in Sparkle's older format, as
# generate_keys -x exports it), which is taken out of the environment at once, so no program this runs inherits it.
# It reaches Sparkle's tools on their standard input only, never a file or an argument. Nothing of the DMGs runs here:
# Sparkle's tools and hdiutil read them. generate_appcast unpacks into a home of this run's own (CFFIXED_USER_HOME).
#
# Writes <folder> (which must not exist) only once all of it succeeded: <DMG>, <feed name>, version (the short
# version), upload (the files to upload, in order: the DMG, then the feed) and summary.md.
#
#   SPARKLE_PRIVATE_KEY=<base64> ./scripts/appcast-github.sh <Sparkle's bin> <dmg> <feed URL> <download prefix> <folder> [<release notes file>]
set -euo pipefail
unset CDPATH
usage="usage: SPARKLE_PRIVATE_KEY=<base64> appcast-github.sh <Sparkle's bin> <dmg> <feed URL> <download prefix> <folder> [<release notes file>]"
[ $# = 5 ] || [ $# = 6 ] || {
	echo "$usage" >&2
	exit 1
}
fail() {
	echo "appcast-github: $*" >&2
	exit 1
}
took() { echo "appcast-github: $1 after $SECONDS s"; }
sparkle_key="${SPARKLE_PRIVATE_KEY:-}"
unset SPARKLE_PRIVATE_KEY
# An environment that had a variable of this name would hand the key to every program run here.
export -n sparkle_key
sparkle_key="${sparkle_key%$'\n'}"
bad_key="SPARKLE_PRIVATE_KEY is no Sparkle key (base64 of 32 or 96 bytes)"
[[ "$sparkle_key" =~ ^([A-Za-z0-9+/]{43}=|[A-Za-z0-9+/]{128})$ ]] || fail "$bad_key"
bin="$(cd "$1" && pwd)"
dmg="$(cd "$(dirname "$2")" && pwd)/$(basename "$2")"
feed="$3"
prefix="$4"
[ -f "$dmg" ] || fail "$2 is missing"
[[ "$feed" =~ ^https://[^/]+/.+/appcast\.xml$ ]] || fail "$feed is no https appcast URL"
[[ "$prefix" =~ ^https://[^/]+/.+/$ ]] || fail "$prefix is no https folder URL ending in /"
[ ! -e "$5" ] || fail "$5 exists"
notes="${6:-}"
if [ -n "$notes" ]; then
	[ -f "$notes" ] || fail "$notes is missing"
	notes="$(cd "$(dirname "$notes")" && pwd)/$(basename "$notes")"
	[ -s "$notes" ] || fail "$notes is empty"
fi
parent="$(cd "$(dirname "$5")" && pwd)" || fail "$(dirname "$5") is no folder"
target="$parent/$(basename "$5")"
cd "$(dirname "$0")/.."
source scripts/variant.sh
load_variant || exit 1
feed_name="${feed##*/}"
[ "$feed_name" = "appcast.xml" ] || fail "the feed's file name is $feed_name, not appcast.xml (generate_appcast writes appcast.xml)"
dmg_bytes=150000000
feed_bytes=1048576

# All of this run's files, beside <folder> (on its volume, so the last step is a rename of out/).
work="$(mktemp -d "$target.XXXXXX")"
# 失败退出时如果镜像还挂着，先卸载再删目录，免得留下挂载点。
mount_point=""
cleanup() {
	if [ -n "$mount_point" ]; then
		hdiutil detach -quiet "$mount_point" 2>/dev/null || hdiutil detach -quiet -force "$mount_point" 2>/dev/null || true
	fi
	rm -rf "$work"
}
trap cleanup EXIT
out="$work/out"
archives="$work/archives"
mkdir -p "$out" "$archives"

# Sparkle's tool $1 with the key on its standard input (`--ed-key-file -`), then the other arguments.
keyed() {
	local tool="$1"
	shift
	printf '%s' "$sparkle_key" | "$bin/$tool" --ed-key-file - "$@"
}

printf 'probe' >"$work/probe"
keyed sign_update -p -- "$work/probe" >/dev/null 2>&1 || fail "$bad_key"

# Fails unless file $1 has length $2 and Sparkle's EdDSA signature $3 under the key.
check_signed() {
	[ "$(stat -f %z "$1")" = "$2" ] || fail "$(basename "$1") is $(stat -f %z "$1") bytes, its feed says $2"
	keyed sign_update --verify -- "$1" "$3" >/dev/null || fail "$(basename "$1")'s signature does not verify"
}

# The lines of feed $1 as scripts/appcast-feed.py reads them, into file $2.
read_feed() { /usr/bin/python3 -I scripts/appcast-feed.py "$1" >"$2" || fail "$1 cannot be read"; }

# Waits until no disk image of this run's files is attached (an unmount goes on after hdiutil reported it done).
settle() {
	local deadline=$((SECONDS + 120)) found
	plain() { sed -e 's|//*|/|g' -e 's|^/private/|/|'; }
	while true; do
		found="$(hdiutil info | sed -n 's/^image-path *: //p' | plain |
			{ grep -F "$(cd "$work" && pwd -P | plain)/" || true; })" || fail "hdiutil info failed"
		[ -n "$found" ] || return 0
		[ "$SECONDS" -lt "$deadline" ] || fail "still attached after 120 s: $found"
		sleep 0.5
	done
}

# Copies the variant's app out of DMG $1 to $2.
copy_app() {
	settle
	mount_point="$(mktemp -d "$work/mount-XXXXXX")"
	hdiutil attach -quiet -nobrowse -readonly -noautoopen -mountpoint "$mount_point" "$1" || fail "cannot mount $1"
	ditto "$mount_point/$app_name" "$2" || fail "cannot copy the app out of $1"
	hdiutil detach -quiet "$mount_point" || hdiutil detach -quiet -force "$mount_point"
	mount_point=""
}

# 1. The new app: its version, feed and minimum macOS.
bytes="$(stat -f %z "$dmg")"
[ "$bytes" -le "$dmg_bytes" ] || fail "$dmg is $bytes bytes, above the $dmg_bytes limit"
cp "$dmg" "$work/new.dmg"
new_app="$work/new/$app_name"
copy_app "$work/new.dmg" "$new_app"
info="$new_app/Contents/Info.plist"
version="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$info")" || fail "$dmg holds no app with a version"
[[ "$version" =~ ^[0-9]{12}$ ]] || fail "the app's version $version is no commit minute (scripts/build-app.sh)"
short="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$info")" || fail "$dmg holds no app with a short version"
[[ "$short" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "the app's short version $short is not x.y.z"
app_feed="$(/usr/libexec/PlistBuddy -c 'Print :SUFeedURL' "$info" 2>/dev/null || true)"
[ "$app_feed" = "$feed" ] || fail "the app follows ${app_feed:-no feed}, not $feed"
macos="$(/usr/libexec/PlistBuddy -c 'Print :LSMinimumSystemVersion' "$info")" || fail "the app names no minimum macOS"
name="$file_name-$short.dmg"
took "the new app read"

# 2. The channel's feed as it is now (GitHub redirects the asset URL; -L follows it). A feed that is no build's
# (404) is the first build; one that already has this version is a re-run and publishes nothing.
status="$(curl -sS -L --retry 3 --max-time 120 --max-filesize "$feed_bytes" -A 'hooty-release/appcast' \
	-H 'Cache-Control: no-cache' -o "$work/feed.xml" -w '%{http_code}' "$feed")" || fail "cannot read $feed"
case "$status" in
	404) echo "appcast-github: $feed has no feed yet: the channel's first build" ;;
	200)
		keyed sign_update --verify -- "$work/feed.xml" || fail "the channel's feed $feed does not verify"
		read_feed "$work/feed.xml" "$work/listed"
		newest="$(grep '^item' "$work/listed" | cut -f2 | sort -r | head -1)"
		[[ "$newest" =~ ^[0-9]{12}$ ]] || fail "the channel's feed lists no build"
		if [ "$newest" = "$version" ]; then
			echo "appcast-github: $version is already the channel's newest build; nothing to publish"
			exit 0
		fi
		[[ "$newest" < "$version" ]] || fail "the channel already has $newest, not older than $version"
		;;
	*) fail "$feed answers $status" ;;
esac

# 3. The feed: generate_appcast on the one new DMG, its enclosures at <download prefix><name>, signed with the key.
# It writes the feed into the archives folder as appcast.xml.
cp "$dmg" "$archives/$name"
# 更新说明和 DMG 同名（扩展名 .md），generate_appcast 会把它作为这一条更新的说明。
[ -z "$notes" ] || cp "$notes" "$archives/$file_name-$short.md"
mkdir "$work/home"
args=(--download-url-prefix "$prefix" --maximum-versions 1)
[ -z "$notes" ] || args+=(--embed-release-notes)
CFFIXED_USER_HOME="$work/home" keyed generate_appcast "${args[@]}" "$archives" || fail "generate_appcast failed"
took "generate_appcast done"

# 4. What it made: the feed's signature, its one item the new version, the DMG's URL, length and signature.
made="$archives/$feed_name"
[ -f "$made" ] || fail "generate_appcast wrote no $feed_name"
if [ -n "$notes" ]; then
	grep -q '<description>' "$made" || fail "the new feed has no release notes"
fi
keyed sign_update --verify -- "$made" || fail "the new feed does not verify"
read_feed "$made" "$work/made"
IFS=$'\t' read -r kind top url length signature found_macos _ <"$work/made"
[ "$kind $top" = "item $version" ] || fail "the new feed's item is $kind $top, not item $version"
[ "$url" = "$prefix$name" ] || fail "the new feed's URL is $url, not $prefix$name"
[ "$length" = "$(stat -f %z "$archives/$name")" ] || fail "the new feed's length $length is not the DMG's"
check_signed "$archives/$name" "$length" "$signature"
[ "$(grep -c '^item' "$work/made")" = 1 ] || fail "the new feed lists more than the new build"
[ "$found_macos" = "$macos" ] || fail "the new feed's minimum macOS is $found_macos, not $macos"

echo "$name" >"$out/upload"
echo "$feed_name" >>"$out/upload"
echo "$short" >"$out/version"
{
	echo "| $feed | bytes |"
	echo "| -- | -- |"
	echo "| $name | $(stat -f %z "$archives/$name") |"
	echo "| $feed_name | $(stat -f %z "$archives/$feed_name") |"
} >"$out/summary.md"
cp "$archives/$feed_name" "$out/$feed_name"
cp "$archives/$name" "$out/$name"
mv "$out" "$target"
cat "$target/summary.md"
rm -rf "$work"
took "done"
