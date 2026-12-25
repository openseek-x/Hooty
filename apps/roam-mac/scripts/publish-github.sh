#!/bin/bash
# Publishes what scripts/appcast-github.sh made to a GitHub release: the new DMG first, then the appcast (last), as
# assets of the rolling prerelease <tag> of <repo>, with the gh CLI (GH_TOKEN, or a signed-in gh). Creates the release
# as a prerelease when it is missing (so GitHub's `latest` is not this channel). Removes the release's other
# *.dmg and *.delta assets, which the single-item feed no longer lists; keeps appcast.xml and anything
# not of ours. Then checks that the feed at <feed URL> serves the bytes just uploaded and names the new build (the
# asset CDN can answer the old bytes for a moment, so it tries for up to 100 s).
#
#   ./scripts/publish-github.sh <folder> <tag> <repo> <feed URL>
set -euo pipefail
unset CDPATH
[ $# = 4 ] || {
	echo "usage: publish-github.sh <folder> <tag> <repo> <feed URL>" >&2
	exit 1
}
fail() {
	echo "publish-github: $*" >&2
	exit 1
}
folder="$(cd "$1" && pwd)"
tag="$2"
repo="$3"
feed="$4"
[ -f "$folder/upload" ] || fail "$folder has no upload list"
[[ "$tag" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || fail "$tag is no release tag"
[[ "$repo" =~ ^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$ ]] || fail "$repo is no GitHub repository"
[[ "$feed" =~ ^https://[^/]+/.+/appcast\.xml$ ]] || fail "$feed is no https appcast URL"
command -v gh >/dev/null || fail "gh is not installed"

# The release exists (made now as a prerelease when missing).
if ! gh release view "$tag" -R "$repo" >/dev/null 2>&1; then
	gh release create "$tag" -R "$repo" --prerelease --title "Hooty macOS" \
		--notes "Hooty macOS 的自动更新文件，由 GitHub Actions 自动更新，请不要手动修改。" >/dev/null ||
		fail "cannot create the release $tag"
fi

upload=()
while IFS= read -r name; do
	[ -n "$name" ] || continue
	[[ "$name" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || fail "odd file name in upload: $name"
	[ -f "$folder/$name" ] || fail "$folder/$name is missing"
	upload+=("$name")
done <"$folder/upload"
[ "${#upload[@]}" -gt 0 ] || fail "upload is empty"
# In the list's order: the DMG first, the feed last, so a feed never lists a file that is not there yet.
for name in "${upload[@]}"; do
	gh release upload "$tag" "$folder/$name" -R "$repo" --clobber >/dev/null || fail "cannot upload $name"
done

# Remove what the feed no longer lists (older DMGs and deltas).
keep=" $(printf '%s ' "${upload[@]}")"
while IFS= read -r name; do
	[ -n "$name" ] || continue
	case "$name" in
		*.dmg | *.delta) ;;
		*) continue ;;
	esac
	case "$keep" in
		*" $name "*) continue ;;
	esac
	gh release delete-asset "$tag" "$name" -R "$repo" -y >/dev/null || fail "cannot remove the old asset $name"
done < <(gh release view "$tag" -R "$repo" --json assets -q '.assets[].name')

# The feed GitHub serves is the one just made.
newest="$(/usr/bin/python3 -I "$(dirname "$0")/appcast-feed.py" "$folder/appcast.xml" | awk -F '\t' 'NR == 1 { print $2 }')"
[[ "$newest" =~ ^[0-9]{12}$ ]] || fail "$folder/appcast.xml names no build"
for attempt in 1 2 3 4 5 6 7 8 9 10; do
	if curl -sSL --max-time 60 -H 'Cache-Control: no-cache' -A 'hooty-release/publish' -o "$folder/served.xml" \
		"$feed" && cmp -s "$folder/served.xml" "$folder/appcast.xml"; then
		rm -f "$folder/served.xml"
		echo "publish-github: $feed serves build $newest"
		exit 0
	fi
	[ "$attempt" = 10 ] || sleep 10
done
rm -f "$folder/served.xml"
fail "$feed does not serve the feed just uploaded"
