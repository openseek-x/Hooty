#!/usr/bin/env bash
# Run the Pi suites affected by Hooty's backports and the Computer Use session tests.
# scripts/dev.sh check already covers Hooty's browser and message actions.
set -euo pipefail
source "$(dirname "$0")/env.sh"
cd "$ROOT"
[[ -x "${CHROMIUM_BIN:-}" ]] || { echo "CHROMIUM_BIN must point to Chrome for Testing" >&2; exit 1; }
export PI_ROAM_BROWSER_TESTS=1
(
  cd apps/roam
  node --conditions=source --disable-warning=ExperimentalWarning \
    --import @earendil-works/pi-roam/v1/testing/register \
    --test --test-concurrency=2 --test-timeout=120000 --test-force-exit \
    test/things/{archive,archived-lists,removal,workspace-changes}.test.ts \
    plugins/sessions/test/{agent-conversation,image-references}.test.ts \
    plugins/transcript/test/{conversation-figures.test.ts,message-foot.test.tsx,message-reveal.test.tsx,transcript-view.component.test.tsx} \
    plugins/html-widgets/test/*.test.{ts,tsx} plugins/translations/test/catalogs.test.ts
)
plugins/hooty-computer/plugin.sh test test/{access,admission,desk,surface}.test.ts
