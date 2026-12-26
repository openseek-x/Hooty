#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/env.sh"
cd "$ROOT"
umask 077
dev="$ROOT/.local/dev"
cli=(node --disable-warning=ExperimentalWarning --conditions=source "$ROOT/apps/roam/src/bin.ts")
case "${1:-}" in
  check)
    "${cli[@]}" plugin check "$ROOT/plugins/hooty-ui"
    # 类型检查和测试互不依赖，同时跑。
    node_modules/.bin/tsc -p plugins/tsconfig.json --noEmit & types=$!
    node_modules/.bin/tsc -p apps/roam/tsconfig.json --noEmit & roam=$!
    # 装依赖时打的补丁还在不在、管不管用。
    node --test --test-timeout=30000 "$ROOT"/scripts/test/*.test.mjs & deps=$!
    # 插件能用的接口名字有没有增减，代码和测试的写法合不合上游的规则。它们要用 rolldown，见 test-node.sh。
    (parser=$("$ROOT/scripts/test-node.sh") && cd apps/roam && "$parser" --conditions=source --disable-warning=ExperimentalWarning --test --test-force-exit --import @earendil-works/pi-roam/v1/testing/register --test-timeout=30000 test/entry-points.test.ts test/api-surface.test.ts test/assert-operands.test.ts) & names=$!
    # 没有 Chromium 时浏览器测试会跳过并说明。
    run=(node --conditions=source --disable-warning=ExperimentalWarning --test --test-force-exit)
    "${run[@]}" --import @earendil-works/pi-roam/v1/testing/register --test-timeout=60000 plugins/hooty-ui/test/*.test.tsx & parts=$!
    # 上游默认跳过浏览器测试，要显式打开。
    PI_ROAM_BROWSER_TESTS=${CHROMIUM_BIN:+1} "${run[@]}" --import @earendil-works/pi-roam/v1/testing/register --test-timeout=60000 plugins/hooty-ui/test/*.test.ts & pages=$!
    failed=0
    for job in "$types" "$roam" "$deps" "$names" "$parts" "$pages"; do wait "$job" || failed=1; done
    # 能不改上游就不改，必须改的在这里一眼看全，并按上游的格式规则检查。
    # 起点是最近一次合进来的上游原版；还没提交合并时用本地的 upstream 分支。
    base=$(git log -1 --format=%H --grep='^上游 Pi ' HEAD)
    [[ -n $base ]] || base=$(git rev-parse --verify --quiet upstream) || { echo '找不到上游原版的提交，没法列出改动（是不是只下载了部分历史？）' >&2; exit 1; }
    changed=()
    while IFS= read -r file; do changed+=("${file#apps/roam/}"); done < <(git diff --name-only --diff-filter=d "$base" -- apps/roam)
    if ((${#changed[@]})); then
      (cd apps/roam && ../../node_modules/.bin/biome check --error-on-warnings --no-errors-on-unmatched "${changed[@]}") || failed=1
    fi
    echo "相对$(git log -1 --format=%s "$base")，改过的文件："
    git diff --stat "$base" -- apps
    exit "$failed" ;;
  start|apply)
    # 开发时连本机的云端。没开云端也不影响，不登录就不会连。
    export PI_ROAM_RADIUS_GATEWAY=${PI_ROAM_RADIUS_GATEWAY:-http://127.0.0.1:8480}
    export PI_ROAM_RADIUS_SHELL=${PI_ROAM_RADIUS_SHELL:-$PI_ROAM_RADIUS_GATEWAY}
    mkdir -p "$dev/plugins"
    # Only the generated plugin copy is synchronized. Do not touch the other plugins or stores.
    rsync -a --delete --delete-excluded --exclude=/test --exclude=/tsconfig.json --exclude=/package.json "$ROOT/plugins/hooty-ui/" "$dev/plugins/hooty-ui/" ;;
  status|stop) ;;
  *) echo 'usage: scripts/dev.sh start|apply|status|stop|check' >&2; exit 2 ;;
esac
exec "${cli[@]}" "$1" --dir "$dev"
