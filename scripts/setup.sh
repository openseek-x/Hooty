#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/env.sh"
cd "$ROOT"
node -v
# 不运行第三方包自带的安装脚本，只跑我们自己的这一步。
npm ci --ignore-scripts --no-audit --no-fund --prefer-offline
node scripts/fix-deps.mjs
