# 优先用本机已安装的 Pi Roam 自带的 Node，版本和上游一致。
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
RUNTIME=${HOOTY_RUNTIME:-'/Applications/Pi Roam.app/Contents/Resources/runtime'}
if [[ -x "$RUNTIME/node/bin/node" ]]; then
  export PATH="$RUNTIME/node/bin:$PATH"
fi
# 浏览器测试用的 Chromium：没指定时用 Playwright 已下载的那个。
if [[ -z ${CHROMIUM_BIN:-} ]]; then
  for bin in "$HOME"/Library/Caches/ms-playwright/chromium-*/chrome-mac-arm64/*.app/Contents/MacOS/*; do
    if [[ -x "$bin" ]]; then export CHROMIUM_BIN="$bin"; fi
  done
fi
if ! node -e 'const [major,minor,patch] = process.versions.node.split(".").map(Number); process.exitCode = +(major < 26 || (major === 26 && (minor < 15 || (minor === 15 && patch < 1))))'; then
  echo 'Hooty needs Node >= 26.15.1 (or a compatible Pi Roam macOS runtime).' >&2
  exit 1
fi
