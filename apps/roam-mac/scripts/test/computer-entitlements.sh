# shellcheck shell=bash
# shellcheck disable=SC2154 # scripts/test/lib.sh supplies scratch
# Offline negative tests only: no installed profiles, signing identities or login
# keychain. The CMS fixture signs arbitrary text, not a provisioning profile.

computer_reject() {
	local message="$1" profile="$2" team="$3" bundle="$4" output="$scratch/helper.plist"
	shift 4
	expect_failure "computer-entitlements: $message" scripts/computer-entitlements.sh \
		"$profile" "$team" "$bundle" "$output" "$@"
	[ ! -e "$output" ] && [ ! -L "$output" ] || fail "failed validation wrote entitlements"
}

test_computer_profile_input_is_an_exact_regular_file() {
	local dir profile bundle=com.hooty.app.dev.computer
	dir="$(cd "$scratch" && pwd -P)"
	profile="$dir/untrusted.mobileprovision"
	printf '<plist version="1.0"><dict/></plist>' >"$profile"
	computer_reject 'invalid CMS envelope' "$profile" ABCDE12345 "$bundle"
	computer_reject 'expected a single regular' "$dir/missing.provisionprofile" ABCDE12345 "$bundle"
	ln -s "$profile" "$dir/link.provisionprofile"
	computer_reject 'expected a single regular' "$dir/link.provisionprofile" ABCDE12345 "$bundle"
	ln -s "$dir" "$dir/linked"
	computer_reject 'expected a single regular' "$dir/linked/untrusted.mobileprovision" ABCDE12345 "$bundle"
	mkfifo "$dir/pipe.mobileprovision"
	computer_reject 'expected a single regular' "$dir/pipe.mobileprovision" ABCDE12345 "$bundle"
	ln "$profile" "$dir/alias.provisionprofile"
	computer_reject 'expected a single regular' "$profile" ABCDE12345 "$bundle"
}

test_computer_profile_never_selects_a_wildcard_or_partial_identity() {
	local bundle=com.hooty.app.computer
	computer_reject 'invalid team' /no-file 'ABCDE*' "$bundle"
	computer_reject 'invalid team' /no-file ABCDE12345 'com.hooty.*.computer'
	computer_reject 'invalid team' /no-file ABCDE12345 'com.hooty.app'
	computer_reject 'invalid team' /no-file ABCDE12345 "$bundle" 01234567
	computer_reject 'invalid team' /no-file ABCDE12345 "$bundle" '0123456789abcdef0123456789abcdef0123456Z'
}

# Exercise just the pure field predicate in memory. The production entry has no
# unsigned-input mode; these dictionaries are never signed or written to disk.
test_computer_profile_requires_an_exact_non_debug_mac_distribution() {
	{
		cat <<'SWIFT'
import Foundation
let now = Date(), team = "ABCDE12345", app = "ABCDE12345.com.hooty.app.computer"
let teamKey = "com.apple.developer.team-identifier", appKey = "com.apple.application-identifier"
SWIFT
		sed -n '/^func flag(/,/^func checkedEntitlements(/p' scripts/computer-entitlements.sh | sed '$d'
		cat <<'SWIFT'
func accepts(_ changes: [String: Any] = [:], ent: [String: Any] = [:]) -> Bool {
    let base: [String: Any] = [
        "Platform": ["OSX"], "TeamIdentifier": [team], "ApplicationIdentifierPrefix": [team],
        "CreationDate": now.addingTimeInterval(-1), "ExpirationDate": now.addingTimeInterval(1),
        "ProvisionsAllDevices": true,
        "Entitlements": ([teamKey: team, appKey: app] as [String: Any]).merging(ent) { _, new in new },
    ]
    return distribution(base.merging(changes) { _, new in new })
}
precondition(accepts())
precondition(accepts(ent: ["keychain-access-groups": [team + ".*"], "com.apple.security.get-task-allow": false]))
precondition(accepts(ent: ["keychain-access-groups": [app]]))
precondition(!accepts(["Platform": ["iOS"]]))
precondition(!accepts(["ProvisionedDevices": ["test"]]))
precondition(!accepts(["ProvisionsAllDevices": 1]))
precondition(!accepts(["ExpirationDate": now]))
precondition(!accepts(["CreationDate": now.addingTimeInterval(1)]))
precondition(!accepts(["TeamIdentifier": ["OTHER12345"]]))
precondition(!accepts(["ApplicationIdentifierPrefix": ["OTHER12345"]]))
precondition(!accepts(ent: [teamKey: "OTHER12345"]))
precondition(!accepts(ent: [appKey: team + ".*"]))
precondition(!accepts(ent: [appKey: app + ".other"]))
precondition(!accepts(ent: ["get-task-allow": true]))
precondition(!accepts(ent: ["com.apple.security.get-task-allow": true]))
precondition(!accepts(ent: ["get-task-allow": 0]))
precondition(!accepts(ent: ["keychain-access-groups": ["OTHER12345.*"]]))
precondition(!accepts(ent: ["keychain-access-groups": [app, team + ".other"]]))
precondition(!accepts(ent: ["other": ["*"]]))
SWIFT
	} | /usr/bin/xcrun swift -
}

test_computer_profile_checks_both_the_cms_signature_and_apple_trust() {
	local dir profile bundle=com.hooty.app.computer
	dir="$(cd "$scratch" && pwd -P)"
	profile="$dir/arbitrary.provisionprofile"
	# A real signature made locally, with a made-up signer and the extension:
	# neither a successful CMS decode nor the right marker is Apple trust.
	cat >"$dir/test.cnf" <<'CONF'
[req]
distinguished_name = dn
prompt = no
x509_extensions = purpose
[dn]
CN = Untrusted offline test
[purpose]
1.2.840.113635.100.4.11 = ASN1:NULL
CONF
	/usr/bin/openssl req -new -x509 -newkey rsa:2048 -nodes -days 1 -config "$dir/test.cnf" \
		-keyout "$dir/key.pem" -out "$dir/certificate.pem" 2>/dev/null
	printf 'offline-opaque-content' >"$dir/content"
	/usr/bin/openssl cms -sign -binary -nodetach -in "$dir/content" -signer "$dir/certificate.pem" \
		-inkey "$dir/key.pem" -outform DER -out "$profile"
	computer_reject 'untrusted macOS provisioning profile signer' "$profile" ABCDE12345 "$bundle" \
		0123456789ABCDEF0123456789abcdef01234567
	/usr/bin/python3 -I - "$profile" <<'PYTHON'
from pathlib import Path
import sys
file = Path(sys.argv[1])
original = file.read_bytes()
assert original.count(b'offline-opaque-content') == 1
file.write_bytes(original.replace(b'offline-opaque-content', b'changed-opaque-content'))
PYTHON
	computer_reject 'invalid CMS signature' "$profile" ABCDE12345 "$bundle"
	printf x >>"$profile"
	computer_reject 'expected SignedData' "$profile" ABCDE12345 "$bundle"
}
