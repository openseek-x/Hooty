#!/bin/bash
# GitHub 的 macOS 机器上选用版本最高的 Xcode，并确认 SDK 够新。检查和发布都用它，编译器才一致。
set -euo pipefail
list="$RUNNER_TEMP/xcodes.txt"
for xcode in /Applications/Xcode*.app; do
  [ -d "$xcode" ] || continue
  # 某个 Xcode 的 xcodebuild 可能异常退出（例如测试版），跳过它继续找。
  version="$("$xcode/Contents/Developer/usr/bin/xcodebuild" -version 2>/dev/null | awk '/^Xcode /{print $2; exit}' || true)"
  [ -n "$version" ] && printf '%s %s\n' "$version" "$xcode" >>"$list"
done
[ -s "$list" ] || { echo "没有找到 Xcode" >&2; exit 1; }
chosen="$(sort -t. -k1,1n -k2,2n -k3,3n "$list" | tail -1 | awk '{print $2}')"
rm -f "$list"
echo "使用 $chosen"
sudo xcode-select -s "$chosen"
xcodebuild -version
sdk="$(xcrun --show-sdk-version --sdk macosx)"
echo "macOS SDK: $sdk"
awk -v v="$sdk" 'BEGIN { split(v, a, "."); exit !(a[1] > 26 || (a[1] == 26 && a[2] >= 2)) }' ||
  { echo "需要 macOS 26.2 或更新的 SDK，这台 runner 是 $sdk" >&2; exit 1; }
