#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/env.sh"
cd "$ROOT"
umask 077
dev="$ROOT/.local/dev"
# A preview must never upgrade, stop or hot-load plugins into a different running checkout's instance.
if [[ ${2:-} == --browser-preview ]]; then
  dev="$ROOT/.local/browser-preview"
elif [[ $# -gt 1 ]]; then
  echo 'expected --browser-preview or no additional argument' >&2; exit 2
fi
cli=(node --disable-warning=ExperimentalWarning --conditions=source "$ROOT/apps/roam/src/bin.ts")
case "${1:-}" in
  check)
    export HOOTY_INSTANCE_PURPOSE=personal
    node scripts/pi-upgrade.mjs installed
    for plugin in hooty-ui hooty-browser hooty-computer; do "${cli[@]}" plugin check "$ROOT/plugins/$plugin"; done
    # 三个插件共用上游规则。浏览器沿用现有格式，电脑操作只检查插件和测试源码，不扫描本地试验和构建产物。
    node_modules/.bin/biome check --config-path=apps/roam/config/biome.plugin.json --error-on-warnings plugins/hooty-ui
    node_modules/.bin/biome lint --config-path=apps/roam/config/biome.plugin.json --error-on-warnings --diagnostic-level=warn \
      plugins/hooty-browser plugins/hooty-computer/{*.ts,*.tsx,host/*.ts,test/*.ts}
    node_modules/.bin/biome check --error-on-warnings plugins/hooty-browser extensions/hooty-chrome \
      scripts/browser-backup.test.mjs scripts/test/bundled-browser.test.mjs scripts/pi-upgrade.mjs scripts/test/pi-upgrade.test.mjs \
      apps/roam-mac/scripts/{bundle-chromium.ts,hooty-plugins.ts,pins/chromium.ts,smoke-browser.mjs} \
      apps/roam-windows/Package/runtime.ts scripts/test/windows-runtime.test.mjs \
      scripts/pi-env scripts/test/pi-env.test.mjs
    node_modules/.bin/tsc --noEmit --ignoreConfig --target esnext --module nodenext --types node --strict \
      --allowImportingTsExtensions --skipLibCheck apps/roam-mac/scripts/{bundle-chromium,hooty-plugins}.ts \
      apps/roam-windows/Package/runtime.ts
    # 核少的机器（GitHub 的 macOS 机器）同时跑会互相拖到超时：浏览器测试等别的跑完再开始，一次一个文件。
    # 时限只用来发现卡死，机器慢就放宽。
    small=$(( $(getconf _NPROCESSORS_ONLN) < 8 ))
    if ((small)); then files=1 limit=180000; else files=2 limit=60000; fi
    failed=0
    finish() { local job; for job in "$@"; do wait "$job" || failed=1; done; }
    # 类型检查和测试互不依赖，同时跑。
    node_modules/.bin/tsc -p plugins/tsconfig.json --noEmit & types=$!
    node_modules/.bin/tsc -p apps/roam/tsconfig.json --noEmit & roam=$!
    # 装依赖时打的补丁还在不在、管不管用。
    node --test --test-timeout="$limit" "$ROOT"/scripts/test/*.test.mjs & deps=$!
    # 插件能用的接口名字有没有增减，代码和测试的写法合不合上游的规则。它们要用 rolldown，见 test-node.sh。
    (parser=$("$ROOT/scripts/test-node.sh") && cd apps/roam && "$parser" --conditions=source --disable-warning=ExperimentalWarning --test --test-force-exit --import @earendil-works/pi-roam/v1/testing/register --test-timeout="$limit" \
      test/{entry-points,api-surface,assert-operands,mutation-paths,radius-boundary}.test.ts plugins/translations/test/catalogs.test.ts) & names=$!
    # 没有 Chromium 时浏览器测试会跳过并说明。
    run=(node --conditions=source --disable-warning=ExperimentalWarning --test --test-force-exit)
    "${run[@]}" --import @earendil-works/pi-roam/v1/testing/register --test-timeout="$limit" plugins/hooty-ui/test/*.test.tsx & parts=$!
    others=("$types" "$roam" "$deps" "$names" "$parts")
    if ((small)); then finish "${others[@]}"; others=(); fi
    # 同时启动太多独立的 Chrome 实例会让视频连接和扩展页面导航超时。
    PI_ROAM_BROWSER_TESTS=${CHROMIUM_BIN:+1} "${run[@]}" --import @earendil-works/pi-roam/v1/testing/register --test-concurrency="$files" --test-timeout="$limit" plugins/hooty-ui/test/*.test.ts plugins/hooty-browser/test/*.test.ts scripts/browser-backup.test.mjs & pages=$!
    finish ${others[@]+"${others[@]}"} "$pages"
    # 能不改上游就不改，必须改的在这里一眼看全，并按上游的格式规则检查。
    # 起点是最近一次合进来的上游原版；还没提交合并时用本地的 upstream 分支。
    base=$(git log -1 --format=%H --grep='^上游 Pi ' HEAD)
    [[ -n $base ]] || base=$(git rev-parse --verify --quiet upstream) || { echo '找不到上游原版的提交，没法列出改动（是不是只下载了部分历史？）' >&2; exit 1; }
    changed=()
    while IFS= read -r -d '' file; do changed+=("${file#apps/roam/}"); done < <(git diff --name-only -z --diff-filter=d "$base" -- apps/roam)
    if ((${#changed[@]})); then
      (cd apps/roam && ../../node_modules/.bin/biome check --error-on-warnings --no-errors-on-unmatched "${changed[@]}") || failed=1
    fi
    echo "相对$(git log -1 --format=%s "$base")，改过的文件："
    git diff --stat "$base" -- apps
    exit "$failed" ;;
  start|apply)
    export HOOTY_INSTANCE_PURPOSE=${HOOTY_INSTANCE_PURPOSE:-personal}
    node --conditions=source --disable-warning=ExperimentalWarning scripts/pi-upgrade.mjs "$1" "$dev"
    # 开发时连本机的云端。没开云端也不影响，不登录就不会连。
    export PI_ROAM_RADIUS_GATEWAY=${PI_ROAM_RADIUS_GATEWAY:-http://127.0.0.1:8480}
    export PI_ROAM_RADIUS_SHELL=${PI_ROAM_RADIUS_SHELL:-$PI_ROAM_RADIUS_GATEWAY}
    mkdir -p "$dev/plugins"
    # Only the generated plugin copy is synchronized. Do not touch the other plugins or stores.
    for plugin in hooty-ui hooty-browser; do
      rsync -a --delete --delete-excluded --exclude=/test --exclude=/tsconfig.json --exclude=/package.json "$ROOT/plugins/$plugin/" "$dev/plugins/$plugin/"
    done ;;
  status|stop) ;;
  *) echo 'usage: scripts/dev.sh start|apply|status|stop|check [--browser-preview]' >&2; exit 2 ;;
esac
exec "${cli[@]}" "$1" --dir "$dev"
