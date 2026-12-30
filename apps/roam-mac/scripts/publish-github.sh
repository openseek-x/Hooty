#!/bin/bash
# 按计划只上传正式安装包和签名过的 appcast。先核对草稿，再公开版本并更新 Mac 更新源。
# 重跑已经公开的版本只允许修复更新源，不能用重新构建的文件覆盖原件。
# The checked commit must still be main. Resuming a public release needs SPARKLE_BIN and SPARKLE_PRIVATE_KEY
# for sign_update --verify, just as in appcast-github.sh. Never move an existing tag.
#
#   ./scripts/publish-github.sh <folder> <feed tag> <repo> <feed URL> [<notes file>]
set -euo pipefail
unset CDPATH
sparkle_key="${SPARKLE_PRIVATE_KEY:-}"
unset SPARKLE_PRIVATE_KEY
export -n sparkle_key
sparkle_key="${sparkle_key%$'\n'}"
[ $# = 4 ] || [ $# = 5 ] || {
	echo "usage: publish-github.sh <folder> <feed tag> <repo> <feed URL> [<notes file>]" >&2
	exit 1
}
fail() {
	echo "publish-github: $*" >&2
	exit 1
}
folder="$(cd "$1" && pwd)"
feed_tag="$2"
repo="$3"
feed="$4"
[ -f "$folder/upload" ] || fail "$folder has no upload list"
[ -f "$folder/version" ] || fail "$folder has no version"
[ -f "$folder/appcast.xml" ] || fail "$folder has no appcast.xml"
short="$(cat "$folder/version")"
[[ "$short" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "$folder/version is no x.y.z version: $short"
version_tag="v$short"
notes="${5:-}"
if [ -n "$notes" ]; then
	[ -f "$notes" ] || fail "$notes is missing"
	notes="$(cd "$(dirname "$notes")" && pwd)/$(basename "$notes")"
	[ -s "$notes" ] || fail "$notes is empty"
fi
[[ "$feed_tag" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || fail "$feed_tag is no release tag"
[[ "$version_tag" != "$feed_tag" ]] || fail "the version tag $version_tag is the feed tag"
[[ "$repo" =~ ^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$ ]] || fail "$repo is no GitHub repository"
[[ "$feed" =~ ^https://[^/]+/.+/appcast\.xml$ ]] || fail "$feed is no https appcast URL"
command -v gh >/dev/null || fail "gh is not installed"

upload=()
while IFS= read -r name; do
	[ -n "$name" ] || continue
	[[ "$name" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || fail "odd file name in upload: $name"
	[ -f "$folder/$name" ] || fail "$folder/$name is missing"
	upload+=("$name")
done <"$folder/upload"
[ "${#upload[@]}" = 2 ] && [ "${upload[1]}" = appcast.xml ] || fail "expected one DMG and appcast.xml"
dmg="${upload[0]}"
[[ "$dmg" == "Hooty-$short.dmg" ]] || fail "unexpected DMG $dmg"
case "${DESKTOP_RELEASE-public}" in
	public) upload+=("Hooty-$short-windows-x64.msixbundle" "Hooty-$short-windows-arm64.msixbundle") ;;
	portable) upload+=("Hooty-$short-windows-x64.zip" "Hooty-$short-windows-arm64.zip") ;;
	mac-only) ;;
	*) fail "unknown desktop release scope" ;;
esac
files=()
for name in "${upload[@]}"; do
	[ -s "$folder/$name" ] || fail "missing release asset: $name"
	files+=("$folder/$name")
done

# 仅检查服务器上已完成上传的文件。草稿必须和本次构建逐项相同，公开版本在重跑时保留原件。
check_assets() {
	local state="$1" assets name digest
	assets="$(gh release view "$version_tag" -R "$repo" --json assets -q '.assets[] | select(.state == "uploaded") | [.name, .digest] | @tsv')" ||
		fail "cannot inspect assets for $version_tag"
	for name in "${upload[@]}"; do
		digest="$(awk -F '\t' -v name="$name" '$1 == name {print $2}' <<<"$assets")"
		[[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]] || fail "missing uploaded asset: $name"
		if [[ "$state" == draft ]]; then
			local actual
			actual="$(shasum -a 256 "$folder/$name")"
			[[ "$digest" == "sha256:${actual%% *}" ]] || fail "wrong draft digest: $name"
		fi
	done
	[[ "$(wc -l <<<"$assets")" -eq ${#upload[@]} ]] || fail "unexpected assets for $version_tag"
}
appcast="$folder/appcast.xml"
read_item() {
	local row
	row="$(/usr/bin/python3 -I "$(dirname "$0")/appcast-feed.py" "$1")" || fail "invalid appcast"
	[[ "$row" != *$'\n'* ]] || fail "expected a single appcast item"
	IFS=$'\t' read -r kind build url length signature _ <<<"$row"
	[[ "$kind" = item && "$build" =~ ^[0-9]{12}$ ]] || fail "invalid appcast build"
	[[ "$url" = "https://github.com/$repo/releases/download/$version_tag/$dmg" ]] || fail "unexpected DMG URL"
}
read_item "$appcast"
newest="$build"

# No side effects before the checks. A competing tag at another commit rejects the push.
bash "$(dirname "$0")/verify-release-source.sh"
git push origin "$VERIFIED_SHA:refs/tags/$version_tag" || fail "cannot reserve $version_tag for $VERIFIED_SHA"

# Keep a new version in draft until all its assets are present.
if ! draft="$(gh release view "$version_tag" -R "$repo" --json isDraft -q .isDraft)"; then
	args=(release create "$version_tag" -R "$repo" --verify-tag --draft --title "Hooty $short")
	if [ -n "$notes" ]; then
		args+=(--notes-file "$notes")
	else
		args+=(--notes "Hooty $short")
	fi
	gh "${args[@]}" >/dev/null || fail "cannot create the release $version_tag"
	draft="$(gh release view "$version_tag" -R "$repo" --json isDraft -q .isDraft)" || fail "cannot check $version_tag"
fi

if [ "$draft" = true ]; then
	gh release upload "$version_tag" "${files[@]}" -R "$repo" --clobber >/dev/null ||
		fail "cannot upload the draft assets to $version_tag"
	check_assets draft
	bash "$(dirname "$0")/verify-release-source.sh"
	args=(release edit "$version_tag" -R "$repo" --draft=false)
	if [ -n "$notes" ]; then args+=(--notes-file "$notes"); fi
	gh "${args[@]}" >/dev/null || fail "cannot publish $version_tag"
elif [ "$draft" = false ]; then
	check_assets public
	# Rebuilding the same commit need not reproduce the DMG byte for byte. Only the original
	# signed pair may repair the rolling channel. Verify before parsing or publishing anything.
	[ -n "$sparkle_key" ] && [ -x "${SPARKLE_BIN:-}/sign_update" ] || fail "missing Sparkle verifier"
	recovery="$(mktemp -d "$folder/recovery.XXXXXX")"
	trap 'rm -rf "$recovery"' EXIT
	gh release download "$version_tag" -R "$repo" --dir "$recovery" --pattern "$dmg" --pattern appcast.xml ||
		fail "cannot recover the signed assets from $version_tag"
	verify() {
		printf '%s' "$sparkle_key" | "$SPARKLE_BIN/sign_update" --ed-key-file - --verify -- "$@" >/dev/null ||
			fail "invalid signature on $(basename "$1")"
	}
	appcast="$recovery/appcast.xml"
	verify "$appcast"
	read_item "$appcast"
	[ "$build" = "$newest" ] || fail "public build differs from the tested build"
	[[ "$length" =~ ^[0-9]+$ ]] && [ "$length" -eq "$(wc -c <"$recovery/$dmg")" ] || fail "public DMG length mismatch"
	verify "$recovery/$dmg" "$signature"
else
	fail "unknown release state for $version_tag"
fi

# The feed release: the rolling prerelease whose appcast installed apps follow.
if ! gh release view "$feed_tag" -R "$repo" >/dev/null 2>&1; then
	gh release create "$feed_tag" -R "$repo" --prerelease --title "Hooty macOS 更新源" \
		--notes "Hooty macOS 的自动更新源，由 GitHub Actions 自动更新，请不要手动修改。" >/dev/null ||
		fail "cannot create the feed release $feed_tag"
fi
gh release upload "$feed_tag" "$appcast" -R "$repo" --clobber >/dev/null ||
	fail "cannot upload appcast.xml to $feed_tag"

# The feed GitHub serves is the one just made.
served=0
for attempt in 1 2 3 4 5 6 7 8 9 10; do
	if curl -sSL --max-time 60 -H 'Cache-Control: no-cache' -A 'hooty-release/publish' -o "$folder/served.xml" \
		"$feed" && cmp -s "$folder/served.xml" "$appcast"; then
		served=1
		break
	fi
	[ "$attempt" = 10 ] || sleep 10
done
rm -f "$folder/served.xml"
[ "$served" = 1 ] || fail "$feed does not serve the feed just uploaded"
echo "publish-github: $feed serves build $newest"

# The feed release keeps only appcast.xml: old DMGs and deltas live in their version releases now.
while IFS= read -r name; do
	[ -n "$name" ] || continue
	case "$name" in
		*.dmg | *.delta) ;;
		*) continue ;;
	esac
	gh release delete-asset "$feed_tag" "$name" -R "$repo" -y >/dev/null ||
		fail "cannot remove the old asset $name from $feed_tag"
done < <(gh release view "$feed_tag" -R "$repo" --json assets -q '.assets[].name')
