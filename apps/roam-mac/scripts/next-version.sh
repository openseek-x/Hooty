#!/bin/bash
# Prints the next Hooty version after the version given: three integers x.y.z with no leading zeros, where z runs
# 0..100 and y runs 0..20 (x is unlimited). At a part's ceiling the increment carries to the part before:
# 0.0.100 -> 0.1.0, 0.20.100 -> 1.0.0.
#
#   ./scripts/next-version.sh <version>
set -euo pipefail
[ $# = 1 ] || {
	echo "usage: next-version.sh <version>" >&2
	exit 1
}
fail() {
	echo "next-version: $*" >&2
	exit 1
}
version="$1"
[[ "$version" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]] ||
	fail "$version is no x.y.z version (three integers, no leading zeros)"
major="${BASH_REMATCH[1]}"
minor="${BASH_REMATCH[2]}"
patch="${BASH_REMATCH[3]}"
((minor <= 20)) || fail "$version's middle part is $minor, above 20"
((patch <= 100)) || fail "$version's last part is $patch, above 100"
if ((patch < 100)); then
	patch=$((patch + 1))
elif ((minor < 20)); then
	minor=$((minor + 1))
	patch=0
else
	major=$((major + 1))
	minor=0
	patch=0
fi
echo "$major.$minor.$patch"
