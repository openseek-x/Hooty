#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/env.sh"
cd "$ROOT"
if [[ ! -f pi/apps/roam/src/bin.ts ]]; then
  git submodule update --init --filter=blob:none pi
fi
if [[ ! -e node_modules && ! -L node_modules ]]; then
  ln -s pi/node_modules node_modules
fi
node -v
cd pi
npm ci --ignore-scripts --no-audit --no-fund --prefer-offline
npm run hydrate:model-data
npm run build:offline
if [[ -z ${PI_ROAM_PI_ENV_DAEMONS:-} ]]; then
  npm --prefix packages/env run build:daemon
fi
