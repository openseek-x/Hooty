# shellcheck shell=bash
# shellcheck disable=SC2154 # lib.sh's $scratch: test-scripts.sh sources it first
# scripts/app-zip.sh on a small hand-made app of the dev variant: it unpacks with the files, links and modes it was
# packed with; a zip with another hash, or with a name outside Hooty Dev.app (the other variant's app among them), is
# refused before anything is written; an app of another name is not packed.

# Makes $scratch/app/Hooty Dev.app: an executable, a plain file and a relative link to a folder, the app's own folder
# with a mode of its own; then packs it into $scratch/Hooty-Dev.zip and prints the sha256 app-zip.sh printed.
pack() {
	local app="$scratch/app/Hooty Dev.app"
	mkdir -p "$app/Contents/MacOS"
	printf '#!/bin/sh\necho Hooty\n' >"$app/Contents/MacOS/Hooty Dev"
	chmod 755 "$app/Contents/MacOS/Hooty Dev"
	echo '<plist/>' >"$app/Contents/Info.plist"
	ln -s MacOS "$app/Contents/Current"
	[ -z "${1:-}" ] || echo x >"$app/$1"
	chmod 750 "$app"
	scripts/app-zip.sh pack "$app" "$scratch/Hooty-Dev.zip"
}

# Each entry of the folder $1, itself included, with its mode; links not followed.
modes() { (cd "$1" && find . -exec stat -f '%p %N' {} + | sort); }

# Unpacking $scratch/Hooty-Dev.zip as sha256 $1 must fail, saying $2, with no folder written.
expect_refused() {
	expect_failure "$2" scripts/app-zip.sh unpack "$scratch/Hooty-Dev.zip" "$1" "$scratch/out"
	[ ! -e "$scratch/out" ] || fail "wrote its folder"
}

test_an_app_unpacks_with_the_files_links_and_modes_it_was_packed_with() {
	local sha256
	sha256="$(pack)"
	[ "$(expect_success scripts/app-zip.sh unpack "$scratch/Hooty-Dev.zip" "$sha256" "$scratch/out")" = \
		"$scratch/out/Hooty Dev.app" ] || fail "it printed no app"
	diff -r --no-dereference "$scratch/app/Hooty Dev.app" "$scratch/out/Hooty Dev.app" || fail "other files"
	[ "$(modes "$scratch/out/Hooty Dev.app")" = "$(modes "$scratch/app/Hooty Dev.app")" ] || fail "other modes"
	[ "$(ls "$scratch/out")" = "Hooty Dev.app" ] || fail "other entries: $(ls "$scratch/out")"
}

test_a_zip_with_another_hash_is_refused() {
	pack >/dev/null
	expect_refused "$(printf '0%.0s' {1..64})" "is not the zip with sha256"
}

test_a_zip_with_a_name_outside_the_app_is_refused() {
	local name file
	for name in "Hooty Dev.app/../evil" "/private/tmp/evil" "Other.app/evil-file" "Hooty.app/evil-x"; do
		rm -rf "$scratch/app" "$scratch/Hooty-Dev.zip"
		# A file beside the app's own whose path is as long as $name (16: `Hooty Dev.app/`): the zip's bytes of the one
		# are replaced by the other's (no zip tool writes such a name), in the entry's header and in the zip's directory.
		file="$(printf 'x%.0s' $(seq $((${#name} - 16))))"
		pack "$file" >/dev/null
		FROM="Hooty Dev.app/$file" TO="$name" perl -0777 -pi -e 's/\Q$ENV{FROM}\E/$ENV{TO}/g' \
			"$scratch/Hooty-Dev.zip"
		expect_refused "$(shasum -a 256 "$scratch/Hooty-Dev.zip" | cut -c1-64)" \
			"entries outside Hooty Dev.app/: $name"
	done
}

test_an_app_of_another_name_is_not_packed() {
	mkdir -p "$scratch/Hooty.app/Contents"
	expect_failure "is not a Hooty Dev.app" scripts/app-zip.sh pack "$scratch/Hooty.app" "$scratch/Hooty.zip"
	[ ! -e "$scratch/Hooty.zip" ] || fail "wrote a zip"
}
