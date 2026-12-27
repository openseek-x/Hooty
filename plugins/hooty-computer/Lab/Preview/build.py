"""Seal a *fresh* preview, never the installed Hooty or a previous pilot.

The source tree passed by prepare.sh is disposable. No Apple signing settings,
profiles or credentials are accepted. The only key is ephemeral, in sign.swift.
"""

import json
import os
import re
import secrets
import shlex
import shutil
import stat
import subprocess
import sys
import tempfile
from pathlib import Path

LAB = Path(__file__).resolve().parent
ROOT = LAB.parents[1]
REPO = ROOT.parents[1]
ART = ROOT / ".artifacts"
PIN = ART / "current-preview2.path"
FILL = ART / "current-preview3.path"
AUDIT = ART / "current-preview4.path"


def document_pin():
    # Only the fixture created for the earlier one-window inspection. No
    # caller-supplied name, argument, symlink, inode or document contents.
    source = ART / "preview2/empty-fixture.path"
    check(
        source.resolve() == source
        and source.is_file()
        and source.stat().st_uid == os.getuid()
        and source.stat().st_mode & 0o077 == 0
        and source.stat().st_size <= 256,
        "missing private fixture",
    )
    path = source.read_text().removesuffix("\n")
    check(
        re.fullmatch(
            r"/private/tmp/hooty-blank-[0-9A-F]{8}-(?:[0-9A-F]{4}-){3}[0-9A-F]{12}/Hooty 窗口测试\.txt",
            path,
        ),
        "unexpected fixture",
    )
    file = Path(path)
    info = file.lstat()
    folder = file.parent.lstat()
    check(
        file.resolve() == file
        and stat.S_ISREG(info.st_mode)
        and info.st_uid == folder.st_uid == os.getuid()
        and stat.S_IMODE(info.st_mode) == 0o600
        and stat.S_IMODE(folder.st_mode) == 0o700
        and info.st_nlink == 1
        and info.st_size == 0
        and abs(info.st_mtime - info.st_birthtime) < 0.000001,
        "fixture changed",
    )
    return (
        "import Darwin\nenum FillPin { "
        f"static let file = {json.dumps(path, ensure_ascii=False)}; "
        f"static let device:dev_t = {info.st_dev}; static let inode:ino_t = {info.st_ino}; "
        f"static let modified:Int64 = {info.st_mtime_ns} "
        "}\n"
    )


def check(cond, reason):
    if not cond:
        raise SystemExit(reason)


def replace(path, original, new):
    check(path.is_file() and not path.is_symlink() and path.stat().st_nlink == 1, "unsafe staging file")
    data = path.read_text()
    check(data.count(original) == 1, f"changed build input {path.name}")
    path.write_text(data.replace(original, new))


def code(path):
    subprocess.run(["/usr/bin/codesign", "--verify", "--strict", "--deep", path], check=True)
    text = subprocess.check_output(
        ["/usr/bin/codesign", "-dvvv", path], stderr=subprocess.STDOUT, text=True
    )
    check(
        "Signature=adhoc\n" in text
        and re.search(r"^CodeDirectory .*flags=.*\bruntime\b", text, re.MULTILINE),
        "not ad-hoc with hardened runtime",
    )
    return re.search(r"^CDHash=([a-f0-9]{40})$", text, re.MULTILINE).group(1)


def main():
    check(
        sys.argv[2:] in ([], ["fill"], ["audit"])
        and len(sys.argv) >= 2
        and os.getuid() == os.geteuid() != 0,
        "preview-build only",
    )
    fill = sys.argv[2:] == ["fill"]
    audit = sys.argv[2:] == ["audit"]
    version = 4 if audit else 3 if fill else 2
    pinfile = {2: PIN, 3: FILL, 4: AUDIT}[version]
    product = f"Hooty Preview {version}"
    display = f"Hooty Computer Preview {version}"
    identifier = f"local.hooty.preview{version}"
    fixture = document_pin() if fill or audit else None
    if audit:
        # This investigation must reuse the original pin, not enroll a replacement.
        check(FILL.is_file() and not FILL.is_symlink(), "original trial is missing")
        previous = Path(FILL.read_text().strip())
        check(
            previous.parent.parent == ART
            and previous.resolve() == previous
            and previous.name == "Hooty Preview 3.app",
            "invalid original trial",
        )
        origin = previous.parent / "source/plugins/hooty-computer/Sources/ComputerBridge/FillPin.swift"
        check(
            origin.resolve() == origin and origin.is_file() and origin.read_text() == fixture,
            "not the same fixture as the fill trial",
        )
    source = Path(sys.argv[1]).absolute()
    check(
        source.parent == ART
        and re.fullmatch(r"preview-build\.[a-zA-Z0-9]{6}", source.name)
        and source.resolve() == source
        and source.stat().st_uid == os.getuid()
        and source.stat().st_mode & 0o077 == 0,
        "unexpected archive",
    )
    check(not os.path.lexists(pinfile), "Existing preview protected")
    commit = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=REPO, text=True).strip()
    check((source / "preview-source").read_text().strip() == commit, "changed payload commit")
    base = source / "apps/roam-mac"
    check(not os.path.lexists(base / ".env") and base.resolve() == base, "no signing settings allowed")
    # Use a separate build tree, even for retries. No substitution in a signed app.
    stage = Path(tempfile.mkdtemp(prefix="preview.", dir=ART))
    temp = stage / "source"
    mac = temp / "apps/roam-mac"
    plugin = temp / "plugins/hooty-computer"
    kit = mac / "PiKit"
    app = stage / (product + ".app")
    print("Preview staging:", stage, flush=True)
    os.umask(0o022)
    (temp / "apps").mkdir(parents=True)
    (temp / "plugins").mkdir()
    subprocess.run(["/bin/cp", "-cR", base, mac], check=True)
    subprocess.run(["/bin/cp", "-cR", source / "plugins/hooty-computer", plugin], check=True)
    # Only use the archived inputs, including all Swift and TS templates.
    # Building while someone edits the checkout must not fold in those edits.
    templates = plugin / "Lab/Preview"
    for name in (
        "PreviewTrust.swift",
        "sign.swift",
        "NoUpdater.swift",
        "PreviewSession.swift",
        "PreviewCLI.swift",
        "identity.ts",
        "probe.mjs",
        "fill.mjs",
        "FillGuard.swift",
        "AuditGuard.swift",
        "build.py",
    ):
        path = templates / name
        check(
            path.is_file() and not path.is_symlink() and path.read_bytes() == (LAB / name).read_bytes(),
            "changed preview input",
        )
    runtime = mac / "build/runtime"
    pi = runtime / "pi-roam/node_modules/@earendil-works/pi-roam"
    policy = pi / "plugins/hooty-computer/host/identity.ts"
    check(
        json.loads((runtime / "build.json").read_text())["commit"].removesuffix("-dirty") == commit
        and policy.read_bytes() == (plugin / "host/identity.ts").read_bytes(),
        "unexpected input payload",
    )
    check(not os.path.lexists(pi / "preview.mjs"), "preview already staged")
    config = mac / "Config/App.xcconfig"
    replace(config, "PI_PRODUCT_NAME_dev = Hooty Dev", f"PI_PRODUCT_NAME_dev = {product}")
    replace(config, "PI_BUNDLE_ID_dev = com.hooty.app.dev", f"PI_BUNDLE_ID_dev = {identifier}")
    with config.open("a") as f:
        f.write("\nSWIFT_ACTIVE_COMPILATION_CONDITIONS = $(inherited) HOOTY_LOCAL_PREVIEW\n")
    replace(
        kit / "Package.swift",
        "let swiftSettings: [SwiftSetting] = [",
        'let swiftSettings: [SwiftSetting] = [.define("HOOTY_LOCAL_PREVIEW"),',
    )
    replace(
        plugin / "Package.swift",
        '.executableTarget(name: "ComputerBridge", dependencies: ["ComputerCore"])',
        '.executableTarget(name: "ComputerBridge", dependencies: ["ComputerCore"], swiftSettings: [.define("HOOTY_LOCAL_PREVIEW")])',
    )
    if fill or audit:
        condition = "HOOTY_DOCUMENT_AUDIT" if audit else "HOOTY_DOCUMENT_TRIAL"
        guard = "AuditGuard.swift" if audit else "FillGuard.swift"
        replace(
            plugin / "Package.swift",
            '.define("HOOTY_LOCAL_PREVIEW")',
            f'.define("HOOTY_LOCAL_PREVIEW"),.define("{condition}")',
        )
        bridge = plugin / "Sources/ComputerBridge"
        shutil.copyfile(templates / guard, bridge / guard)
        (bridge / "FillPin.swift").write_text(fixture)
    # 旧试用只会发逐项请求；正式插件不再提供这个接口。
    replace(
        pi / "plugins/hooty-computer/verbs.ts",
        '["native", "status", "request_user"]',
        '["pilot", "status", "request_user"]',
    )
    # No updater or third-party framework is linked by this ad-hoc build.
    # Do not grant an exception to hardened library validation.
    replace(
        kit / "Package.swift",
        'dependencies: [.product(name: "Sparkle", package: "Sparkle")],',
        "dependencies: [],",
    )
    shutil.copyfile(templates / "NoUpdater.swift", kit / "Sources/Installation/Updater.swift")
    replace(
        mac / "scripts/sign-app.sh",
        '''grep -v -e '^#' -e '^$' scripts/pins/sparkle-code.txt >"$work/sparkle"''',
        '[[ ! -e "$sparkle" && ! -L "$sparkle" ]] || exit 1\n: >"$work/sparkle"',
    )
    # The shipping script's file, code and entitlement checks stay in force.
    # No certificate selection or timestamp lookup for this one local build.
    replace(
        mac / "scripts/sign-app.sh",
        'sign=(scripts/bounded 300 codesign --force --sign "$identity")',
        f'[[ "$identity" == - && "$bundle_id" == {identifier} ]] || exit 1\nsign=(scripts/bounded 300 codesign --force --sign - --options runtime --timestamp=none)',
    )
    replace(
        mac / "scripts/build-computer.sh",
        "<key>CFBundleDisplayName</key><string>Hooty Computer</string>",
        f"<key>CFBundleDisplayName</key><string>{display}</string>",
    )
    replace(
        mac / "scripts/build-computer.sh",
        "<key>CFBundleName</key><string>Hooty Computer</string>",
        f"<key>CFBundleName</key><string>{display}</string>",
    )
    # Preview GUI gets a named Pi, dynamic port, a pinned HOME and no login shell.
    replace(
        kit / "Sources/Pi/Pi.swift",
        'static let defaultName = "default"',
        'static let defaultName = "cu-preview"',
    )
    replace(
        kit / "Sources/Pi/LocalPi.swift",
        'let pi = name == Pi.defaultName ? [] : ["--pi", name]',
        'let pi = ["--pi", name]',
    )
    replace(
        kit / "Sources/Pi/LocalPi.swift",
        "{ await LoginEnvironment.read() }",
        '{ ["HOME":PreviewPin.home, "CFFIXED_USER_HOME":PreviewPin.home, "TMPDIR":PreviewPin.home+"/", "LANG":"en_US.UTF-8", "PATH":"/usr/bin:/bin:/usr/sbin:/sbin", "PI_ROAM_MODEL_CATALOG":"offline"] }',
    )
    home = "/private/tmp/hpv-" + secrets.token_hex(6)
    check(not os.path.lexists(home), "home already exists")
    # This is a throwaway public key generated by a new process. No private key
    # is exported to Python, a file, environment or a command line.
    signer = stage / "seal"
    subprocess.run(
        ["/usr/bin/xcrun", "swiftc", "-swift-version", "6", templates / "sign.swift", "-o", signer],
        check=True,
    )
    env = {
        **{
            k: os.environ[k]
            for k in ("PATH", "HOME", "LANG", "USER", "TMPDIR", "DEVELOPER_DIR")
            if k in os.environ
        },
        "PI_VARIANT": "dev",
        "DEVELOPMENT_TEAM": "",
        "CODE_SIGN_IDENTITY": "",
        "HOOTY_COMPUTER_PROFILE": "",
        "PI_FEED_URL": "",
        "PI_SPARKLE_PUBLIC_KEY": "",
        "HOOTY_BROWSER_QA": "0",
    }
    with subprocess.Popen([signer], stdin=subprocess.PIPE, stdout=subprocess.PIPE) as once:
        key = once.stdout.readline().decode().strip()
        check(re.fullmatch(r"[a-zA-Z0-9+/]{43}=", key), "missing verification key")
        for folder in [kit / "Sources/Pi", plugin / "Sources/ComputerBridge"]:
            shutil.copyfile(templates / "PreviewTrust.swift", folder / "PreviewTrust.swift")
            literal = json.dumps(str(app), ensure_ascii=False)
            pin = (
                f"enum PreviewPin {{ static let uid:UInt32 = {os.getuid()}; "
                f'static let identifier = "{identifier}"; '
                f'static let app = {literal}, key = "{key}", home = "{home}" }}\n'
            )
            (folder / "PreviewPin.swift").write_text(pin)
        shutil.copyfile(templates / "PreviewSession.swift", kit / "Sources/Pi/PreviewSession.swift")
        shutil.copyfile(templates / "PreviewCLI.swift", kit / "Sources/Pi/PreviewCLI.swift")
        check(
            policy.is_file()
            and not policy.is_symlink()
            and policy.stat().st_nlink == 1
            and policy.resolve() == policy,
            "unsafe staged policy",
        )
        shutil.copyfile(templates / "identity.ts", policy)
        replace(policy, '"@PREVIEW_APP@"', json.dumps(str(app)))
        replace(policy, "@PREVIEW_KEY@", key)
        shutil.copyfile(templates / "probe.mjs", pi / "preview.mjs")
        if fill or audit:
            check(document_pin() == fixture, "fixture changed")
            replace(policy, 'const id = "local.hooty.preview2";', f'const id = "{identifier}";')
        if audit:
            replace(policy, "const auditTrial = false;", "const auditTrial = true;")
            check(not os.path.lexists(pi / "preview-fill.mjs"), "unexpected fill program")
        if fill:
            replace(policy, "const fillTrial = false;", "const fillTrial = true;")
            choice = pi / "preview-fill.mjs"
            check(not os.path.lexists(choice) and document_pin() == fixture, "changed fill inputs")
            shutil.copyfile(templates / "fill.mjs", choice)
            replace(choice, '"@PREVIEW_TURN@"', json.dumps(str(stage / "turn")))
        subprocess.run(["./scripts/build-app.sh"], cwd=mac, env=env, check=True)
        (mac / f"build/{product}.app/Contents/Frameworks").mkdir(exist_ok=True)
        subprocess.run(["./scripts/sign-app.sh", f"build/{product}.app"], cwd=mac, env=env, check=True)
        (mac / f"build/{product}.app").rename(app)
        helper = app / "Contents/Helpers/Hooty Computer.app"
        hashes = [code(x) for x in (app, app / "Contents/Resources/runtime/node/bin/node", helper)]
        signature, _ = once.communicate(("HootyPreview-v1:" + ":".join(hashes) + "\n").encode())
        check(once.returncode == 0 and len(signature) == 64, "no local proof")
    signer.unlink()
    os.umask(0o077)
    with (stage / "Hooty Preview.binding").open("xb") as f:
        f.write(signature)
    (stage / "profile.json").write_text(
        json.dumps({"build": commit, "hashes": hashes, "home": home}) + "\n"
    )
    print("Ad-hoc identities verified. No credentials or permissions used.", flush=True)
    print("Preview candidate:", app, flush=True)
    command = "preview-audit-select" if audit else "preview-fill-select" if fill else "preview-select"
    print("Validate and select with: ./plugin.sh", command, shlex.quote(str(app)))


if __name__ == "__main__":
    main()
