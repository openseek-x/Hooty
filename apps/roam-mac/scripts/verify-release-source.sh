#!/bin/bash
# Check before building and again immediately before creating a version tag.
set -euo pipefail
fail() { echo "verify-release-source: $*" >&2; exit 1; }
[[ "${VERIFIED_SHA:-}" =~ ^[a-f0-9]{40}$ ]] || fail "missing verified commit"
[[ "${GITHUB_REF:-}" == refs/heads/main ]] || fail "only main may publish"
[[ "${GITHUB_SHA:-}" == "$VERIFIED_SHA" ]] || fail "event differs from verified commit"
[[ "$(git rev-parse HEAD)" == "$VERIFIED_SHA" ]] || fail "checkout differs from verified commit"
tip="$(git ls-remote --exit-code origin refs/heads/main)" || fail "cannot verify main"
[[ "${tip%%[[:space:]]*}" == "$VERIFIED_SHA" ]] || fail "main has advanced; let its own run publish"
