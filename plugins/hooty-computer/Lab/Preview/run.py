"""Local, opt-in preview only. Checks never invoke the inspection command."""

import json
import os
import re
import subprocess
import sys
import tempfile
import uuid
from pathlib import Path

from build import ART, FILL, LAB, PIN, check, code, document_pin


def environment(home):
    return {
        "HOME": str(home),
        "CFFIXED_USER_HOME": str(home),
        "TMPDIR": str(home) + "/",
        "PATH": "/usr/bin:/bin:/usr/sbin:/sbin",
        "LANG": "en_US.UTF-8",
        "PI_ROAM_MODEL_CATALOG": "offline",
        "NODE_DISABLE_COMPILE_CACHE": "1",
    }


def validate(app, fill=False):
    stage = app.parent
    check(
        stage.parent == ART
        and re.fullmatch(r"preview\.[a-z0-9_]{8}", stage.name)
        and app.name == ("Hooty Preview 3.app" if fill else "Hooty Preview 2.app")
        and app.resolve() == app
        and stage.stat().st_uid == os.geteuid()
        and stage.stat().st_mode & 0o077 == 0,
        "not an isolated preview",
    )
    profile = json.loads((stage / "profile.json").read_text())
    helper = app / "Contents/Helpers/Hooty Computer.app"
    node = app / "Contents/Resources/runtime/node/bin/node"
    hashes = [code(path) for path in (app, node, helper)]
    check(hashes == profile["hashes"], "preview changed")
    for path, suffix, digest in zip((app, node, helper), ("", ".node", ".computer"), hashes):
        identifier = "local.hooty.preview3" if fill else "local.hooty.preview2"
        spec = f'identifier "{identifier}{suffix}" and cdhash H"{digest}"'
        subprocess.run(["/usr/bin/codesign", "--verify", "--strict", f"-R={spec}", path], check=True)
    rights = subprocess.check_output(
        ["/usr/bin/codesign", "-d", "--entitlements", "-", "--xml", helper], stderr=subprocess.DEVNULL
    )
    check(
        not rights and not (helper / "Contents/embedded.provisionprofile").exists(),
        "preview must not have a protected group, signing profile or debug entitlements",
    )
    return profile, helper, node


def unlocked():
    # Never wake the display, unlock the session or automate a permission prompt.
    query = """import CoreGraphics
let s = CGSessionCopyCurrentDictionary() as? [String:Any]
guard s?[kCGSessionOnConsoleKey as String] as? Bool == true,
      s?["CGSSessionScreenIsLocked"] as? Bool != true else { exit(1) }"""
    check(
        subprocess.run(["/usr/bin/swift", "-e", query], check=False).returncode == 0,
        "Mac locked or no console",
    )


def verify(app, fill=False):
    profile, helper, node = validate(app, fill)
    bridge = helper / "Contents/MacOS/ComputerBridge"
    main = app / "Contents/MacOS" / app.stem
    print("Strict nested signature check: preview, node and unentitled host OK.", flush=True)
    with tempfile.TemporaryDirectory(prefix="hp-lab.", dir="/private/tmp") as scratch:
        home = Path(scratch)
        opts = {"cwd": home, "env": environment(home), "stdin": subprocess.DEVNULL}
        subprocess.run(
            [node, LAB / "test-pins.mjs", app, profile["hashes"][2]], **opts, check=True, timeout=30
        )

        def denied(binary, *args):
            result = subprocess.run(
                [binary, *args], **opts, capture_output=True, check=False, timeout=20
            )
            check(result.returncode == 77 and not result.stdout, "unexpected authorization path")

        for flag in ("--witness", "--surface-smoke", "--relay"):
            denied(bridge, flag)
        for flag in ("--desktop", "--desktop-relay", "--pilot"):
            denied(bridge, flag, str(uuid.uuid4()).upper(), str(os.getpid()))
        if fill:
            denied(main, "--preview-fill", "another")
            denied(main, "--preview-inspect")
        denied(main, "--preview-workbench")  # unpinned HOME
        denied(main, "--preview-check", "TextEdit")  # callers cannot add a target
        clone = home / app.name
        subprocess.run(["/bin/cp", "-cR", app, clone], check=True)
        subprocess.run(["/bin/cp", app.parent / "Hooty Preview.binding", home], check=True)
        check(code(clone) == profile["hashes"][0], "clone must actually have the same signature")
        denied(clone / "Contents/MacOS" / app.stem, "--preview-check")
        print(
            "Refused: six direct helper entry points, wrong HOME, extra target and relocated signed bundle.",
            flush=True,
        )
        for command, expected in [
            ("--preview-cli", [b"preview: first_server_verified", b"preview: external_isolated"]),
            ("--preview-check", [b"preview: listed"]),
        ]:
            if command == "--preview-check":
                unlocked()
            result = subprocess.run(
                [main, command], **opts, capture_output=True, check=False, timeout=250
            )
            for line in result.stdout.splitlines():
                if re.fullmatch(rb"preview: [a-zA-Z_]{1,42}", line):
                    print(line.decode(), flush=True)
            check(result.returncode == 0 and result.stdout.splitlines() == expected, f"{command} failed")


def main():
    os.umask(0o077)
    check(os.geteuid() == os.getuid() != 0, "run as local user")
    args = sys.argv[1:]
    fill = bool(args and args[0] in ("fill-select", "fill-check", "fill"))
    pointer = FILL if fill else PIN
    if len(args) == 2 and args[0] in ("select", "fill-select"):
        app = Path(args[1]).absolute()
        check(not os.path.lexists(pointer), "existing preview protected")
        verify(app, fill)
        with pointer.open("x") as target:
            target.write(str(app) + "\n")
        print("Verified preview selected. No application authorization requested.")
        return
    check(
        args in (["check"], ["inspect"], ["workbench"], ["fill"], ["fill-check"]), "invalid preview mode"
    )
    check(pointer.is_file() and not pointer.is_symlink(), "no verified preview")
    app = Path(pointer.read_text().strip())
    if args in (["check"], ["fill-check"]):
        verify(app, fill)
        return
    profile, _, _ = validate(app, fill)
    unlocked()
    binary = app / "Contents/MacOS" / app.stem
    if fill:
        check(
            not os.path.lexists(app.parent / "turn") and not os.path.lexists(app.parent / "review-used"),
            "fill session already consumed",
        )
        document_pin()
    if args == ["inspect"] or fill:
        with tempfile.TemporaryDirectory(prefix="hp-read.", dir="/private/tmp") as home:
            result = subprocess.run(
                [binary, "--preview-fill" if fill else "--preview-inspect"],
                cwd=home,
                env=environment(home),
                stdin=subprocess.DEVNULL,
                timeout=300 if fill else 240,
                check=False,
            )
            raise SystemExit(result.returncode)
    home = Path(profile["home"])
    check(re.fullmatch(r"/private/tmp/hpv-[a-f0-9]{12}", str(home)), "bad isolated home")
    home.mkdir(mode=0o700)  # refuse accidental reattachment, even to a previous preview
    os.chdir(home)
    os.execve(binary, [str(binary), "--preview-workbench"], environment(home))


if __name__ == "__main__":
    main()
