#!/usr/bin/env bash
# Never invoke the workspace's start/apply script or load the other development plugins.
set -euo pipefail
cd "$(dirname "$0")"
plugin=$PWD
source ../../scripts/env.sh
umask 077
cli=(node --conditions=source --disable-warning=ExperimentalWarning "$ROOT/apps/roam/src/bin.ts")
export HOOTY_COMPUTER_TREE=0 HOOTY_COMPUTER_INTERACTION=0 HOOTY_COMPUTER_VISION=0
case "${1:-check}" in
 local-build) shift; exec ./Lab/Local/build.sh "$@" ;;
 local-accept)
    [[ $# = 2 ]] || { echo 'usage: ./plugin.sh local-accept check|textedit|notes' >&2; exit 2; }
    exec "$PWD/.artifacts/local/Hooty Local.app/Contents/MacOS/Hooty Local" --computer-accept "$2" ;;
 preview-build) [[ $# = 1 ]] || exit 2; exec ./Lab/Preview/prepare.sh ;;
 preview-fill-build|preview-audit-build) [[ $# = 1 ]] || exit 2; cmd=${1#preview-}; exec ./Lab/Preview/prepare.sh "${cmd%-build}" ;;
 preview-select|preview-check|preview-inspect|preview-workbench|preview-fill|preview-fill-check|preview-fill-select|preview-audit|preview-audit-check|preview-audit-select)
    cmd=${1#preview-}; shift
    exec python3 -B Lab/Preview/run.py "$cmd" "$@" ;;
 workbench-test) exec node Lab/workbench.mjs ;;
 desktop-test) exec ./Lab/test-desktop.sh ;;
 native-build) exec python3 Lab/build-native.py ;;
 consent-build) exec python3 Lab/build-native.py --consent ;;
 consent-visible)
    swift build --jobs 4 --product ComputerLab
    result=$("$(swift build --show-bin-path)/ComputerLab" consent-visible) || { printf '%s\n' "$result"; exit 1; }
    printf '%s\n' "$result"
    grep -q '^Consent display: panel closed and asynchronous continuation alive' <<<"$result" ;;
 access-test|consent-test) export HOOTY_PERMISSION_PROFILE="${1%-test}"; exec node --conditions=source --disable-warning=ExperimentalWarning --test --test-force-exit --test-timeout=35000 --import @earendil-works/pi-roam/v1/testing/register test/permission.e2e.ts ;;
 access-trial|consent-trial) export HOOTY_PERMISSION_PROFILE="${1%-trial}"; exec node --conditions=source --disable-warning=ExperimentalWarning --import @earendil-works/pi-roam/v1/testing/register test/local-trial.ts "${@:2}" ;;
 *preview) echo "Chat previews have been retired; use the isolated native authorization trial instead." >&2; exit 2 ;;
 native-test|native-ax-test)
    if [[ ! -f .artifacts/current-native.path ]]; then echo "Run ./plugin.sh native-build first" >&2; exit 2; fi
    export HOOTY_COMPUTER_NATIVE_TEST="$1"
    suites=(test/native-broker.e2e.ts test/surface.test.ts)
    if [[ "$1" == native-ax-test ]]; then suites+=(test/surface.e2e.ts); fi
    exec node --conditions=source --disable-warning=ExperimentalWarning --test --test-concurrency=1 --test-force-exit --test-timeout=55000 --import @earendil-works/pi-roam/v1/testing/register "${suites[@]}" ;;
 surface-test)
    # Per-process AX smoke tests only. No system-wide accessibility grant,
    # no private app attachment, and no change to the signed pilot pointers.
    swift build --jobs 4 --product ComputerLab
    result=$("$(swift build --show-bin-path)/ComputerLab" surface-smoke)
    printf '%s\n' "$result"
    grep -Eq '^Surface AX: .* passed\.$' <<<"$result"
    mkdir -p .artifacts
    scratch=$(mktemp -d "$PWD/.artifacts/surface.XXXXXX")
    trap 'rm -rf -- "$scratch"' EXIT
    python3 Lab/build-boop.py --surface "$scratch"
    export HOOTY_LOCAL_SURFACE="$scratch"
    node --conditions=source --disable-warning=ExperimentalWarning --test --test-force-exit --test-timeout=55000 --import @earendil-works/pi-roam/v1/testing/register test/surface.test.ts test/surface.e2e.ts
    exit 0 ;;
 apps-local-test) exec python3 Lab/build-boop.py --self-check ;;
 apps-build) exec ./Lab/build-apps.sh ;;
 apps-test|apps-ax-test)
    if [ ! -f .artifacts/current-apps.path ]; then echo "Run ./plugin.sh apps-build first (pinned source downloads on first build)" >&2; exit 2; fi
    export HOOTY_COMPUTER_APPS_TEST="$1"
    exec node --conditions=source --disable-warning=ExperimentalWarning --test --test-force-exit --test-timeout=55000 --import @earendil-works/pi-roam/v1/testing/register test/apps.e2e.ts ;;
 vision-*|interaction-*|tree-*)
    stage=${1%%-*}
    task=${1#*-}
    case "$task" in
       build) exec ./Lab/build-pilot.sh "$stage" ;;
       test|ax-test) ;;
       *) echo "Unknown pilot command" >&2; exit 2 ;;
    esac
    export HOOTY_COMPUTER_TREE=1
    if [[ "$stage" != tree ]]; then export HOOTY_COMPUTER_INTERACTION=1; fi
    if [[ "$stage" == vision ]]; then export HOOTY_COMPUTER_VISION=1; fi
    if [ ! -f ".artifacts/current-$stage.path" ]; then ./Lab/build-pilot.sh "$stage"; fi
    set -- "pilot-$task" ;;
esac
case "${1:-check}" in
 verify)
    ./plugin.sh check
    xcrun swift-format lint --strict -r Sources Tests
    ./check.sh
    ./check.sh image
    result=$("$(swift build --show-bin-path)/ComputerLab" document-smoke)
    printf '%s\n' "$result"
    grep -q '^Bound document: .* passed\.$' <<<"$result"
    result=$("$(swift build --show-bin-path)/ComputerLab" consent-smoke)
    printf '%s\n' "$result"
    grep -q '^AppKit: native dialog built off-screen' <<<"$result"
    ./plugin.sh test ;;
 check)
    "${cli[@]}" plugin check "$plugin"
    "$ROOT/node_modules/.bin/tsc" --noEmit -p "$plugin/tsconfig.json" ;;
 pilot-build) exec ./Lab/build-pilot.sh ;;
 pilot-test|pilot-ax-test)
    if [[ "$HOOTY_COMPUTER_TREE" == 0 && ! -f .artifacts/current-pilot.path ]]; then ./Lab/build-pilot.sh; fi
    export HOOTY_COMPUTER_PILOT_TEST=rehearsal
    if [ "$1" = pilot-ax-test ]; then export HOOTY_COMPUTER_PILOT_TEST=ax; fi
    exec node --conditions=source --disable-warning=ExperimentalWarning --test --test-force-exit --test-timeout=55000 --import @earendil-works/pi-roam/v1/testing/register test/pilot.e2e.ts ;;
 test)
    swift build --product ComputerBridge --jobs 4
    shift
    if [ "$#" -eq 0 ]; then set -- test/*.test.ts; fi
    node --conditions=source --disable-warning=ExperimentalWarning --test --test-concurrency=2 --test-force-exit --test-timeout=60000 --import @earendil-works/pi-roam/v1/testing/register "$@" ;;
 *) echo 'usage: ./plugin.sh local-build|local-accept|preview-build|preview-audit-build|preview-fill-build|preview-select|preview-check|preview-inspect|preview-workbench|preview-fill|preview-fill-check|preview-fill-select|preview-audit|preview-audit-check|preview-audit-select|workbench-test|desktop-test|consent-visible|consent-build|consent-test|consent-trial|access-test|access-trial|check|test|verify|pilot-build|pilot-test|pilot-ax-test|tree-build|tree-test|tree-ax-test|interaction-build|interaction-test|interaction-ax-test|vision-build|vision-test|vision-ax-test|surface-test|native-build|native-test|native-ax-test|apps-local-test|apps-build|apps-test|apps-ax-test' >&2; exit 2 ;;
esac
