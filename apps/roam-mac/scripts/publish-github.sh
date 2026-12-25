#!/bin/bash
# Publishes what scripts/appcast-github.sh made to a GitHub release: the new DMG first, then the appcast (last), as
# assets of the rolling prerelease <tag> of <repo>, with the gh CLI (GH_TOKEN, or a signed-in gh). Creates the release
# as a prerelease when it is missing (so GitHub's `latest` is not this channel). Removes the release's other
# *.dmg and *.delta assets, which the single-item feed no longer lists; keeps appcast.xml and anything
# not of ours. Then checks that the feed at <feed URL> serves the bytes just uploaded and names the new build (the
# asset CDN can answer the old bytes for a moment, so it tries for up to 100 s).
#
# With <notes file> (markdown) it becomes the release's notes. In a git checkout it also tags the built commit
# `v<short version>` (from <folder>/version), moving the tag if the same version was built again, and pushes it.
#
#   ./scripts/publish-github.sh <folder> <tag> <repo> <feed URL> [<notes file>]
set -euo pipefail
unset CDPATH
[ $# = 4 ] || [ $# = 5 ] || {
	echo "usage: publish-github.sh <folder> <tag> <repo> <feed URL> [<notes file>]" >&2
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
[ -f "$folder/version" ] || fail "$folder has no version"
short="$(cat "$folder/version")"
[[ "$short" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "$folder/version is no x.y.z version: $short"
version_tag="v$short"
notes="${5:-}"
if [ -n "$notes" ]; then
	[ -f "$notes" ] || fail "$notes is missing"
	notes="$(cd "$(dirname "$notes")" && pwd)/$(basename "$notes")"
	[ -s "$notes" ] || fail "$notes is empty"
fi
[[ "$tag" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || fail "$tag is no release tag"
[[ "$repo" =~ ^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$ ]] || fail "$repo is no GitHub repository"
[[ "$feed" =~ ^https://[^/]+/.+/appcast\.xml$ ]] || fail "$feed is no https appcast URL"
command -v gh >/dev/null || fail "gh is not installed"

# The release exists (made now as a prerelease when missing).
if ! gh release view "$tag" -R "$repo" >/dev/null 2>&1; then
	if [ -n "$notes" ]; then
		gh release create "$tag" -R "$repo" --prerelease --title "Hooty macOS" --notes-file "$notes" >/dev/null ||
			fail "cannot create the release $tag"
	else
		gh release create "$tag" -R "$repo" --prerelease --title "Hooty macOS" \
			--notes "Hooty macOS 的自动更新文件，由 GitHub Actions 自动更新，请不要手动修改。" >/dev/null ||
			fail "cannot create the release $tag"
	fi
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
served=0
for attempt in 1 2 3 4 5 6 7 8 9 10; do
	if curl -sSL --max-time 60 -H 'Cache-Control: no-cache' -A 'hooty-release/publish' -o "$folder/served.xml" \
		"$feed" && cmp -s "$folder/served.xml" "$folder/appcast.xml"; then
		served=1
		break
	fi
	[ "$attempt" = 10 ] || sleep 10
done
rm -f "$folder/served.xml"
[ "$served" = 1 ] || fail "$feed does not serve the feed just uploaded"
echo "publish-github: $feed serves build $newest"

# The release's notes: the commits this build adds.
if [ -n "$notes" ]; then
	gh release edit "$tag" -R "$repo" --notes-file "$notes" >/dev/null || fail "cannot update the notes of $tag"
fi

# The version tag points at the built commit (moved when the same version is built again).
if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
	git tag -f "$version_tag" HEAD >/dev/null || fail "cannot make the tag $version_tag"
	git push --force origin "refs/tags/$version_tag" >/dev/null 2>&1 || fail "cannot push the tag $version_tag"
	echo "publish-github: tagged $version_tag"
else
	echo "publish-github: not a git checkout, skipping the tag $version_tag" >&2
fi
