#!/bin/bash
# Independent from npm run dev/apply. No permission prompts or external apps.
set -euo pipefail
cd "$(dirname "$0")"
case "${1:-test}" in
  env)
    uname -ms
    xcrun swift --version
    xcrun --sdk macosx --show-sdk-version
    swift package dump-package >/dev/null
    ;;
  test)
    swift build --jobs 4
    swift test --jobs 4
    swift run --skip-build ComputerLab local-smoke
    ;;
  status) swift run ComputerLab status ;;
  image)
    result=$(swift run --jobs 4 ComputerLab image-smoke) || { printf '%s\n' "$result" >&2; exit 1; }
    printf '%s\n' "$result"
    # An early AppKit exit can return zero before the async suite ends.
    grep -Fxq 'ScreenCaptureKit: overlapping local swatches isolated, secure field blocked; no image files.' <<<"$result" ;;
  cua)
    cd Lab/cua
    npm ci --ignore-scripts --no-audit --no-fund
    node probe.mjs
    ;;
  *) echo 'usage: ./check.sh [env|test|status|image|cua]' >&2; exit 2 ;;
esac
