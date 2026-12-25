#!/bin/bash
# Sets up the Sparkle signing key of the macOS release channel. Run it yourself in a terminal, not through an agent:
# the private key goes from Sparkle's tool through a temporary file straight into `gh secret set`, and is never printed.
# It uses its own keychain account (`hooty-mac`) so it does not touch another app's key; when there is no key for it,
# generate_keys makes one in the login keychain (allow the keychain prompt). Then it sets the repository secret
# SPARKLE_PRIVATE_KEY (the private key, base64 as generate_keys -x exports it) and the repository variable
# MAC_SPARKLE_PUBLIC_KEY (the public key the workflow puts in the app as SUPublicEDKey). Run once; run again to
# re-upload an existing key.
#
#   ./scripts/setup-mac-channel.sh [<repo>]     (default openseek-x/Hooty)
set -euo pipefail
unset CDPATH
repo="${1:-openseek-x/Hooty}"
account="hooty-mac"
cd "$(dirname "$0")/.."
fail() {
	echo "setup-mac-channel: $*" >&2
	exit 1
}
[[ "$repo" =~ ^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$ ]] || fail "$repo is no GitHub repository"
command -v gh >/dev/null || fail "gh is not installed"
# `gh auth status` fails while any stored account is invalid, even when the active one works; ask the active one.
gh api user >/dev/null 2>&1 || fail "gh is not signed in (gh auth login)"
gh repo view "$repo" >/dev/null 2>&1 || fail "the active gh account cannot see $repo"
work="$(mktemp -d "${TMPDIR:-/tmp}/hooty-sparkle-XXXXXX")"
trap 'rm -rf "$work"' EXIT
bin="$(./scripts/sparkle-tools.sh "$work/sparkle")"

# The key: the account's existing one, else a new one (generate_keys makes it in the login keychain).
if ! public="$("$bin/generate_keys" --account "$account" -p 2>/dev/null)"; then
	echo "setup-mac-channel: making the Sparkle key (account $account) in the login keychain; allow the keychain prompt"
	"$bin/generate_keys" --account "$account" >/dev/null || fail "generate_keys failed"
	public="$("$bin/generate_keys" --account "$account" -p)" || fail "cannot read the new public key"
fi
[[ "$public" =~ ^[A-Za-z0-9+/]{43}=$ ]] || fail "the public key is not a 32-byte EdDSA key: $public"

# The private key: exported to a file of this run's own, uploaded, removed; never printed.
"$bin/generate_keys" --account "$account" -x "$work/private-key" >/dev/null || fail "cannot export the private key"
[ -s "$work/private-key" ] || fail "the exported private key is empty"
gh secret set SPARKLE_PRIVATE_KEY -R "$repo" <"$work/private-key" >/dev/null || fail "cannot set SPARKLE_PRIVATE_KEY"
rm -f "$work/private-key"
gh variable set MAC_SPARKLE_PUBLIC_KEY -R "$repo" --body "$public" >/dev/null ||
	fail "cannot set MAC_SPARKLE_PUBLIC_KEY"
echo "setup-mac-channel: SPARKLE_PRIVATE_KEY and MAC_SPARKLE_PUBLIC_KEY are set on $repo"
echo "  public key: $public"
echo "  keep a backup of the private key (generate_keys -x <file>, then store it in a password manager):"
echo "  losing it means every installed Hooty stops updating."
