#!/bin/bash
# Build the ordinary unsigned payload from the committed sources only. Work in
# an isolated archive, not in apps/roam-mac/build, the login profile or a Pi.
set -eo pipefail
cd "$(dirname "$0")/../.."
source ../../scripts/env.sh
set -u
[ "$#" = 0 ] || exit 2
umask 022
[[ ! -L .artifacts ]] || exit 2
mkdir -p .artifacts
[[ ! -e .artifacts/current-preview.path && ! -L .artifacts/current-preview.path ]] || { echo 'Existing preview protected.' >&2; exit 2; }
work=$(mktemp -d "$PWD/.artifacts/preview-build.XXXXXX")
parts=$(mktemp -d /private/tmp/hooty-cu-preview.XXXXXX)
trap 'rm -rf -- "$parts"' EXIT
mkdir "$parts/home" "$parts/tmp"
cd "$ROOT"
commit=$(git rev-parse HEAD)
# Payload sources must agree with HEAD. Don't label a workspace edit as a clean release.
git diff --quiet HEAD -- apps/roam apps/roam-mac plugins/hooty-{computer,browser,ui} || {
  echo 'Build from committed sources; uncommitted application or plugin changes present.' >&2
  exit 2
}
printf 'Staging %s from %s\n' "$work" "$commit"
git archive "$commit" apps/roam apps/roam-mac plugins/hooty-{browser,computer,ui} scripts/fix-deps.mjs package.json package-lock.json tsconfig.base.json | tar -xf - -C "$work"
ln -s "$ROOT/node_modules" "$work/node_modules"
ln -s "$ROOT/apps/roam/node_modules" "$work/apps/roam/node_modules"
if [ -d apps/roam-mac/build/dd-dev/SourcePackages ]; then
 mkdir -p "$work/apps/roam-mac/build/dd-dev"
 cp -cR apps/roam-mac/build/dd-dev/SourcePackages "$work/apps/roam-mac/build/dd-dev/SourcePackages"
fi
if [ ! -f "$work/apps/roam-mac/PiKit/Package.resolved" ];then cp apps/roam-mac/PiKit/Package.resolved "$work/apps/roam-mac/PiKit/";fi
export PI_VARIANT=dev DEVELOPMENT_TEAM='' CODE_SIGN_IDENTITY='' HOOTY_COMPUTER_PROFILE='' PI_FEED_URL='' PI_SPARKLE_PUBLIC_KEY=''
unset HOOTY_BROWSER_QA HOOTY_BUILD_CHROMIUM_ZIP
cd "$work/apps/roam-mac"
for n in 1 2;do
 if env -i PATH="$(dirname "$(command -v node)"):$(dirname "$(command -v npm)"):/usr/bin:/bin:/usr/sbin:/sbin" HOME="$parts/home" TMPDIR="$parts/tmp/" LANG=en_US.UTF-8 NODE_DISABLE_COMPILE_CACHE=1 node scripts/pieces-hooty.ts --out "$parts/pack-$n";then break;fi
 [ "$n" = 1 ] || exit 1
done
[[ $(jq -r .sha "$parts/pack-$n/manifest.json") == "$commit"* && $(git rev-parse HEAD) == "$commit" ]] || exit 2
./scripts/payload.sh "$parts/pack-$n"
unlink "$work/node_modules"; unlink "$work/apps/roam/node_modules"
printf '%s\n' "$commit" > "$work/preview-source"
cd "$ROOT/plugins/hooty-computer"
python3 -B Lab/Preview/build.py "$work"
