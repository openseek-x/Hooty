#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/env.sh"
cd "$ROOT"
umask 077
dev="$ROOT/.local/dev"
cli=(node --disable-warning=ExperimentalWarning --conditions=source "$ROOT/pi/apps/roam/src/bin.ts")
case "${1:-}" in
  check)
    "${cli[@]}" plugin check "$ROOT/plugins/hooty-ui"
    pi/node_modules/.bin/tsc -p tsconfig.json --noEmit
    # 组件测试和浏览器测试互不依赖，同时跑。没有 Chromium 时浏览器测试会跳过并说明。
    run=(node --conditions=source --disable-warning=ExperimentalWarning --test --test-force-exit)
    "${run[@]}" --import @earendil-works/pi-roam/v1/testing/page --test-timeout=25000 plugins/hooty-ui/test/*.test.tsx & parts=$!
    # 上游默认跳过浏览器测试，要显式打开。
    PI_ROAM_BROWSER_TESTS=${CHROMIUM_BIN:+1} "${run[@]}" --import @earendil-works/pi-roam/v1/testing/register --test-timeout=60000 plugins/hooty-ui/test/*.test.ts & pages=$!
    failed=0
    wait "$parts" || failed=1
    wait "$pages" || failed=1
    # 能不改上游就不改，必须改的在这里一眼看全。
    # fork 上没有上游的版本标签，所以从和 main 分开的那个提交算起。
    base=$(git -C pi merge-base HEAD origin/main)
    echo "相对上游 $(git -C pi describe --tags "$base" 2>/dev/null || git -C pi rev-parse --short "$base") 改过的文件："
    git -C pi diff --stat "$base"
    exit "$failed" ;;
  start|apply)
    mkdir -p "$dev/plugins"
    # Only the generated plugin copy is synchronized. Do not touch the other plugins or stores.
    rsync -a --delete --delete-excluded --exclude=/test --exclude=/tsconfig.json --exclude=/package.json "$ROOT/plugins/hooty-ui/" "$dev/plugins/hooty-ui/" ;;
  status|stop) ;;
  *) echo 'usage: scripts/dev.sh start|apply|status|stop|check' >&2; exit 2 ;;
esac
exec "${cli[@]}" "$1" --dir "$dev"
