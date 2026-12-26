#!/usr/bin/env python3
"""Build an independent native broker and seal disposable apps, not workflows.
Never replace the previously authorized pilots or install a system app.
"""
from pathlib import Path
import os
import sys
import plistlib
import re
import runpy
import subprocess
import tempfile
import uuid

ROOT = Path(__file__).resolve().parents[1]
ARTIFACTS = ROOT / '.artifacts'


def run(*cmd):
    subprocess.run(cmd, cwd=ROOT, check=True)


def bundle(path, name, identifier, executable, **extra):
    info = dict(CFBundleIdentifier=identifier, CFBundleName=name, CFBundlePackageType='APPL',
                CFBundleExecutable=executable, LSMinimumSystemVersion='26.2', LSUIElement=True,
                CFBundleVersion='1', CFBundleShortVersionString='0.5.1' if identifier == 'local.hooty.ConsentPilot' else '0.4.0', **extra)
    (path / 'Contents/MacOS').mkdir(parents=True)
    (path / 'Contents/Info.plist').write_bytes(plistlib.dumps(info))
    return path / 'Contents/MacOS' / executable


def seal(path):
    run('/usr/bin/codesign', '--verify', '--strict', '--deep', path)
    report = subprocess.check_output(['/usr/bin/codesign', '-dvvv', path], text=True, stderr=subprocess.STDOUT)
    return re.search(r'^CDHash=([a-f0-9]{40})$', report, re.MULTILINE).group(1)


def form(work, path):
    app = bundle(path, 'Surface Form', 'local.hooty.SurfaceForm', 'SurfaceForm')
    run('/usr/bin/xcrun', 'swiftc', '-swift-version', '6', '-target', 'arm64-apple-macosx26.2',
        'Lab/FormMain.swift', 'Sources/ComputerLab/SurfaceForm.swift', '-o', app)
    ent = work / 'sandbox.plist'
    ent.write_bytes(plistlib.dumps({'com.apple.security.app-sandbox': True}))
    run('/usr/bin/codesign', '--sign', '-', '--options', 'runtime', '--entitlements', ent, path)


def main():
    os.umask(0o077)
    ARTIFACTS.mkdir(exist_ok=True)
    if sys.argv[1:] not in ([], ['--consent']): raise SystemExit('unexpected build option')
    access = bool(sys.argv[1:])
    channel = 'consent' if access else 'native'
    pointer = ARTIFACTS / f'current-{channel}.path'
    if os.path.lexists(pointer):
        raise SystemExit(f'{channel} already provisioned; refusing to replace an enrolled host')
    run('/usr/bin/swift', 'build', '--jobs', '4', '--product', 'ComputerBridge')
    products = Path(subprocess.check_output(['/usr/bin/swift', 'build', '--show-bin-path'], cwd=ROOT, text=True).strip())
    stage = Path(tempfile.mkdtemp(prefix=channel+'.', dir=ARTIFACTS))
    source = runpy.run_path(str(ROOT / 'Lab/build-boop.py'))
    source['CACHE'].mkdir(exist_ok=True)
    entries = []
    # This is the safety boundary of the test build, not an adapter registry.
    # Both targets are original UI programs without the self-test endpoint.
    for label, make in [('随机表单', form), ('离线编辑器', source['compile_app'])]:
        key = str(uuid.uuid4()).upper()
        path = stage / 'Targets' / (key + '.app')
        with tempfile.TemporaryDirectory(dir=stage) as temp:
            make(Path(temp), path)
        entries.append(dict(slot=key, name=label, hash=seal(path)))
    label = 'Hooty Consent Pilot' if access else 'Hooty Native Pilot'
    pilot = stage / (label + '.app')
    binary = bundle(pilot, label, 'local.hooty.ConsentPilot' if access else 'local.hooty.NativePilot',
                    'ComputerBridge', NativeTargets=entries,
                    **({'NSAccessibilityUsageDescription':'仅在你要求操作时，访问已经核验的离线测试界面。'} if access else {}))
    binary.write_bytes((products / 'ComputerBridge').read_bytes())
    binary.chmod(0o700)
    run('/usr/bin/codesign', '--force', '--sign', '-', '--options', 'runtime', pilot)
    print(label, pilot, seal(pilot))
    (stage / 'bundle.path').write_text(str(pilot) + '\n')
    # Publish once. Even two concurrent builds may not replace each other.
    os.link(stage / 'bundle.path', pointer)


if __name__ == '__main__':
    main()
