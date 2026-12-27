#!/usr/bin/env bash
# 把 Pi 正式版里用到的部分记到本地 upstream，排除上游自己的 OAuth 凭据。
# 用法：scripts/upstream.sh v1.11.0
# 只更新 upstream 分支，不碰当前分支和工作区。之后自己合并：git merge upstream
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/env.sh"
REPO=${PI_REPO:-https://github.com/earendil-works/pi.git}
tag=${1:?用法：scripts/upstream.sh <版本标签，例如 v1.11.0>}
node --conditions=source --disable-warning=ExperimentalWarning "$ROOT/scripts/pi-upgrade.mjs" upgrade
apps=(roam roam-mac roam-windows)

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
git clone --quiet --depth 1 --branch "$tag" --filter=blob:none --no-checkout "$REPO" "$work/pi"
pi() { git -C "$work/pi" "$@"; }
# 先检出一次，让需要的文件一批下载完。
pi sparse-checkout set --no-cone "${apps[@]/#//apps/}" /LICENSE /.gitattributes /tsconfig.base.json
pi checkout --quiet --detach "$tag"

# 直接用上游的文件对象拼出目录，内容和换行都和上游一模一样。
export GIT_INDEX_FILE="$work/index"
pi read-tree --empty
for app in "${apps[@]}"; do pi read-tree --prefix="apps/$app/" "$tag:apps/$app"; done
put() { pi update-index --add --cacheinfo "100644,$(pi rev-parse "$tag:$1"),$2"; }
put LICENSE apps/LICENSE
put .gitattributes apps/.gitattributes
put tsconfig.base.json tsconfig.base.json
# 分支项目使用各自的 Google 客户端。导入时就清空上游的固定值，避免凭据进入提交历史。
providers=apps/roam/src/api/v1/shared/providers.ts
if pi cat-file -e "$tag:$providers" 2>/dev/null; then
  clean=$(pi show "$tag:$providers" |
    sed -E '/^const GOOGLE_AI_ULTRA_CLIENT: /,/^};/s/^([[:space:]]+client(Id|Secret): )"[^"]+"/\1""/' |
    pi hash-object -w --stdin)
  pi update-index --cacheinfo "100644,$clean,$providers"
fi
tree=$(pi write-tree)
unset GIT_INDEX_FILE

parent=()
# 新下载的仓库里没有 upstream 分支，就从已经合进来的那次接着往下记。
old=$(git -C "$ROOT" rev-parse --verify --quiet refs/heads/upstream || git -C "$ROOT" log -1 --format=%H --grep='^上游 Pi ' HEAD)
if [[ -n $old ]]; then
  if [[ $(git -C "$ROOT" rev-parse "$old^{tree}") == "$tree" ]]; then
    echo "upstream 分支已经是 $tag 的内容"
    exit 0
  fi
  pi fetch --quiet "$ROOT" "$old"
  parent=(-p "$old")
fi
# 临时仓库里没有本仓库的署名设置，要带过去。
name=$(git -C "$ROOT" config user.name)
email=$(git -C "$ROOT" config user.email)
export GIT_AUTHOR_NAME="$name" GIT_AUTHOR_EMAIL="$email" GIT_COMMITTER_NAME="$name" GIT_COMMITTER_EMAIL="$email"
commit=$(pi commit-tree "$tree" ${parent[@]+"${parent[@]}"} -m "上游 Pi $tag（$(pi rev-parse --short=12 "$tag^{commit}")）")
pi update-ref refs/heads/hooty-import "$commit"
git -C "$ROOT" fetch --quiet --no-tags "$work/pi" refs/heads/hooty-import:refs/heads/upstream
echo "upstream 分支已更新到 $tag：$(git -C "$ROOT" rev-parse --short upstream)"
