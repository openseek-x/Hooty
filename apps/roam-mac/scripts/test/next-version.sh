# shellcheck shell=bash
# scripts/next-version.sh: the next version, carrying at z = 100 and y = 20; malformed versions fail.

next() { expect_success scripts/next-version.sh "$1"; }

test_increments_the_last_part() {
	[ "$(next 0.0.1)" = 0.0.2 ] || fail "0.0.1 did not become 0.0.2"
	[ "$(next 1.2.3)" = 1.2.4 ] || fail "1.2.3 did not become 1.2.4"
	[ "$(next 0.0.99)" = 0.0.100 ] || fail "0.0.99 did not become 0.0.100"
}

test_carries_from_the_last_part_to_the_middle() {
	[ "$(next 0.0.100)" = 0.1.0 ] || fail "0.0.100 did not carry to 0.1.0"
	[ "$(next 0.1.100)" = 0.2.0 ] || fail "0.1.100 did not carry to 0.2.0"
	[ "$(next 0.20.5)" = 0.20.6 ] || fail "0.20.5 did not become 0.20.6"
}

test_carries_from_the_middle_to_the_first() {
	[ "$(next 0.20.100)" = 1.0.0 ] || fail "0.20.100 did not carry to 1.0.0"
	[ "$(next 9.20.100)" = 10.0.0 ] || fail "9.20.100 did not carry to 10.0.0"
	[ "$(next 100.20.100)" = 101.0.0 ] || fail "100.20.100 did not carry to 101.0.0"
}

test_rejects_versions_above_the_ceilings() {
	expect_failure "middle part is 21, above 20" scripts/next-version.sh 0.21.0
	expect_failure "last part is 101, above 100" scripts/next-version.sh 0.0.101
}

test_rejects_other_forms() {
	local version
	for version in "" 1.2 1.2.3.4 0.0.01 v0.0.1 1.2.x -1.0.0; do
		expect_failure "is no x.y.z version" scripts/next-version.sh "$version"
	done
	expect_failure "usage: next-version.sh" scripts/next-version.sh
}
