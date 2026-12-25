#!/bin/bash
# Publishes what scripts/appcast-github.sh made to GitHub releases: the new DMG (with the release notes) as a normal
# release of the version's tag `v<short version>` (from <folder>/version), and the appcast alone to the rolling
# prerelease <feed tag> (`mac`), whose feed URL installed apps follow. The version release keeps its own DMG; the feed
# release keeps only appcast.xml (old *.dmg and *.delta assets there are removed). Creates each release when missing: the
# version release at the built commit (in a git checkout), the feed release as a prerelease so GitHub's `latest` is the
# version release. Then checks that the feed at <feed URL> serves the bytes just uploaded and names the new build (the
# asset CDN can answer the old bytes for a moment, so it tries for up to 100 s).
#
# With <notes file> (markdown) it becomes the version release's notes. In a git checkout it also tags the built commit
# `v<short version>` (from <folder>/version), moving the tag if the same version was built again, and pushes it.
#
#   ./scripts/publish-github.sh <folder> <feed tag> <repo> <feed URL> [<notes file>]
set -euo pipefail
unset CDPATH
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

# The built commit, when in a git checkout: the version release's tag is made there.
head=""
if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
	head="$(git rev-parse HEAD)" || fail "cannot read HEAD"
fi

upload=()
while IFS= read -r name; do
	[ -n "$name" ] || continue
	[[ "$name" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || fail "odd file name in upload: $name"
	[ -f "$folder/$name" ] || fail "$folder/$name is missing"
	upload+=("$name")
done <"$folder/upload"
[ "${#upload[@]}" -gt 0 ] || fail "upload is empty"
# The appcast is uploaded last, after the DMG is there.
case " ${upload[*]} " in
	*" appcast.xml "*) ;;
	*) fail "upload does not name appcast.xml" ;;
esac

# The version's release: a normal release, so GitHub's latest release is this version.
if ! gh release view "$version_tag" -R "$repo" >/dev/null 2>&1; then
	args=(release create "$version_tag" -R "$repo" --title "Hooty $short")
	[ -z "$head" ] || args+=(--target "$head")
	if [ -n "$notes" ]; then
		args+=(--notes-file "$notes")
	else
		args+=(--notes "Hooty macOS $short")
	fi
	gh "${args[@]}" >/dev/null || fail "cannot create the release $version_tag"
fi

# The version release gets the DMG (the appcast lives in the feed release).
for name in "${upload[@]}"; do
	[ "$name" != "appcast.xml" ] || continue
	gh release upload "$version_tag" "$folder/$name" -R "$repo" --clobber >/dev/null ||
		fail "cannot upload $name to $version_tag"
done

# The feed release: the rolling prerelease whose appcast installed apps follow.
if ! gh release view "$feed_tag" -R "$repo" >/dev/null 2>&1; then
	gh release create "$feed_tag" -R "$repo" --prerelease --title "Hooty macOS 更新源" \
		--notes "Hooty macOS 的自动更新源，由 GitHub Actions 自动更新，请不要手动修改。" >/dev/null ||
		fail "cannot create the feed release $feed_tag"
fi
gh release upload "$feed_tag" "$folder/appcast.xml" -R "$repo" --clobber >/dev/null ||
	fail "cannot upload appcast.xml to $feed_tag"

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

# The version release's notes: the commits this build adds.
if [ -n "$notes" ]; then
	gh release edit "$version_tag" -R "$repo" --notes-file "$notes" >/dev/null ||
		fail "cannot update the notes of $version_tag"
fi

# The version tag points at the built commit (moved when the same version is built again).
if [ -n "$head" ]; then
	git tag -f "$version_tag" HEAD >/dev/null || fail "cannot make the tag $version_tag"
	git push --force origin "refs/tags/$version_tag" >/dev/null 2>&1 || fail "cannot push the tag $version_tag"
	echo "publish-github: tagged $version_tag"
else
	echo "publish-github: not a git checkout, skipping the tag $version_tag" >&2
fi
