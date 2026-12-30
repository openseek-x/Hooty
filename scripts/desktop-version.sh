#!/usr/bin/env bash
# 所有平台使用同一个提交的版本。已有标签用于恢复半途退出的发布，不能再次递增。
set -euo pipefail
cd "$(dirname "$0")/.."
latest="$(git tag --merged HEAD --list 'v[0-9]*' --sort=-version:refname | sed -n '1p')"
if [[ -z "$latest" ]]; then
  version="$(tr -d '[:space:]' < apps/roam-mac/version.txt)"
elif [[ "$(git rev-parse "$latest^{commit}")" == "$(git rev-parse HEAD)" ]]; then
  version="${latest#v}"
else
  version="$(apps/roam-mac/scripts/next-version.sh "${latest#v}")"
fi
apps/roam-mac/scripts/next-version.sh "$version" >/dev/null

# Mac 的 CFBundleVersion 和 Windows 的包版本都按提交的 UTC 分钟排序。
minute="$(TZ=UTC git log -1 --format=%cd --date='format-local:%Y%m%d%H%M')"
printf 'short=%s\n' "$version"
printf 'msix=%s.%d.%d.0\n' "${minute:0:4}" "$((10#${minute:4:4}))" "$((10#${minute:8:4}))"

# 按版本固定交付形式，重跑时不根据签名凭据是否存在改变发布范围。
case "$version" in
  0.0.8) echo 'release=mac-only' ;;
  0.0.9) echo 'release=portable' ;;
  *) echo 'release=public' ;;
esac
