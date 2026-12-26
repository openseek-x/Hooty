#!/usr/bin/env bash
# 输出一个能加载 rolldown 的 Node 的路径，给 `apps/roam/test/` 里要解析源码的测试用（`dev.sh check`）。
# Pi Roam 自带的 Node 只准加载它自家签名的原生模块，rolldown 不在其中。这里复制一份，换成本机签名（没有这条限制），
# 放在 .local/test-node/，只跑测试用；应用里的那份不动，开发实例也不用它。
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/env.sh"
cd "$ROOT"
loads() { "$1" --input-type=module -e 'import "rolldown/parseAst"' >/dev/null 2>&1; }

node=$(command -v node)
if loads "$node"; then echo "$node"; exit 0; fi
# 测试清理只识别名为 node 的进程。用目录区分版本，保留进程名和清理范围。
copy="$ROOT/.local/test-node/$(node -v)/node"
if [[ -x $copy ]] && loads "$copy"; then echo "$copy"; exit 0; fi
if [[ $(uname) != Darwin ]]; then echo "这个 Node 加载不了 rolldown：$node" >&2; exit 1; fi
mkdir -p "$(dirname "$copy")"
# 先在旁边做好再换过去，中途断了或同时跑两次也不会留下半个文件。
next=$(mktemp "$copy.XXXXXX")
trap 'rm -f "$next"' EXIT
cp "$node" "$next"
chmod 755 "$next"
codesign --force --sign - "$next" 2>/dev/null
if ! loads "$next"; then echo "换签名后仍加载不了 rolldown，先运行 npm run setup 试试" >&2; exit 1; fi
mv -f "$next" "$copy"
echo "$copy"
