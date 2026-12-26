#!/usr/bin/env python3
"""Build the upstream Boop editor as a separate, offline application for N11.
Only build inputs come from the network. Never install over the owner's apps,
use their container, execute dependency build scripts or patch accessibility.
"""
import hashlib
from pathlib import Path
import plistlib
import shutil
import subprocess
import sys
import tarfile
import tempfile

# Boop 1.4.0 and the two revisions in its checked-in Package.resolved (all MIT).
SOURCES = {
    'Boop': ('2c30ad5db8a23d0e7ce5624a19d898fc8cd72305', '94ffa889ab39a0b8f8f7fa0211b05c7fd32c4a0a378587a62cbd83e54bbc33a4'),
    'fuse-swift': ('acb9a2ec2789ce1dcca4d01872a20da801e7ac55', '84738145f91d9f4d1c19a4000d34238080986f77277f9dc065107f76e221dce3'),
    'savannakit': ('bb51ee074152a7361e7085d10723f699c79fe673', '4e8b2a0b5a401432f1a3405b9d0f2faa9c8bd1447a2eaa1489c70eaf505f3308'),
}
BASE = Path(__file__).resolve().parents[1] / '.artifacts'
CACHE = BASE / 'boop-sources'


def run(*args):
    subprocess.run(args, check=True)


def sources(root, name, revision, digest):
    archive = CACHE / (name + '.tar.gz')
    if not archive.exists():
        tmp = root / (name + '.download')
        run('/usr/bin/curl', '-q', '--proto', '=https', '-fsS', '--max-time', '60', '-o', tmp,
            f'https://codeload.github.com/IvanMathy/{name}/tar.gz/{revision}')
        if hashlib.sha256(tmp.read_bytes()).hexdigest() != digest:
            raise ValueError('unexpected source archive: ' + name)
        tmp.replace(archive)
    if archive.is_symlink() or hashlib.sha256(archive.read_bytes()).hexdigest() != digest:
        raise ValueError('unexpected cached source: ' + name)
    with tarfile.open(archive, 'r:gz') as tf:
        for member in tf:
            path = Path(member.name)
            if path.is_absolute() or '..' in path.parts or len(path.parts) < 2 or not member.isfile():
                continue
            if path.name != 'LICENSE' and path.suffix not in ('.swift', '.xib', '.storyboard'):
                continue
            dest = root / name / Path(*path.parts[1:])
            dest.parent.mkdir(exist_ok=True, parents=True)
            with dest.open('xb') as out:
                shutil.copyfileobj(tf.extractfile(member), out)


def compile_app(root, bundle, *, self_check=False, surface=False):
    resources = bundle / 'Contents/Resources'
    binary = bundle / 'Contents/MacOS/Boop'
    for path in (resources, binary.parent):
        path.mkdir(parents=True)
    for name, spec in SOURCES.items():
        sources(root, name, *spec)
        shutil.copyfile(root / name / 'LICENSE', resources / (name + '-LICENSE.txt'))
    base = root / 'Boop/Boop'
    editor = base / 'Boop'
    # No third party update traffic, personal scripts, Services or bookmarked
    # files. Keep the real SavannaKit editor, layout, window and AX behaviour.
    for rel, needle in [('System/UpdateBuddy.swift', 'self.check()'),
                        ('System/ScriptManager.swift', '        loadUserScripts()'),
                        ('AppDelegate.swift', 'NSApp.servicesProvider = self')]:
        p = editor / rel
        source = p.read_text()
        if needle not in source:
            raise ValueError('unrecognized upstream source')
        p.write_text(source.replace(needle, ''))
    swift = ['/usr/bin/xcrun', 'swiftc', '-swift-version', '5', '-target', 'arm64-apple-macosx14.0', '-j', '3', '-suppress-warnings']
    for name, src in [('Fuse', root / 'fuse-swift/Fuse'), ('SavannaKit', root / 'savannakit/Sources/SavannaKit')]:
        run(*swift, '-parse-as-library', '-emit-module', '-emit-library', '-static', '-module-name', name,
            '-emit-module-path', root / (name + '.swiftmodule'), '-o', root / ('lib'+name+'.a'), *sorted(src.rglob('*.swift')))
    extra = []
    if self_check or surface:
        # Only the disposable local test gets a self-check entry point. The
        # Boop Offline target never links driver code or registers a service.
        package = BASE.parent
        products = Path(subprocess.check_output(
            ['/usr/bin/swift', 'build', '--show-bin-path'], cwd=package, text=True).strip())
        swift[swift.index('arm64-apple-macosx14.0')] = 'arm64-apple-macosx26.2'
        # SwiftPM can leave a stale product archive after a target-only build.
        # Use the just-built module object when the Xcode driver emits one.
        obj = products / 'ComputerCore.o'
        extra = ['-I', products, obj if obj.is_file() else products / 'libComputerCore.a',
                 '-Xlinker', '-dead_strip']
        if surface:
            extra.append(package / 'Lab/SurfaceBoot.swift')
        else:
            extra.extend([package / 'Sources/ComputerBridge/BoopEditor.swift', package / 'Lab/BoopLocalCheck.swift'])
    run(*swift, '-module-name', 'Boop', '-I', root, '-L', root, '-lSavannaKit', '-lFuse',
        '-o', binary, *sorted(editor.rglob('*.swift')), *extra)
    for src, dest in [('Base.lproj/MainMenu.xib', 'MainMenu.nib'), ('Preferences.storyboard', 'Preferences.storyboardc')]:
        run('/usr/bin/xcrun', 'ibtool', '--minimum-deployment-target', '14.0', '--module', 'Boop',
            '--compile', resources / dest, base / 'UI' / src)
    info = dict(CFBundleIdentifier='local.hooty.BoopOffline', CFBundleName='Boop Offline',
                CFBundleVersion='1', CFBundleShortVersionString='1.4.0', CFBundlePackageType='APPL',
                CFBundleExecutable='Boop', LSMinimumSystemVersion='14.0', LSUIElement=True,
                NSPrincipalClass='NSApplication', NSMainNibFile='MainMenu')
    if self_check:
        info.update(CFBundleIdentifier='local.hooty.BoopLocalCheck', CFBundleName='Boop Local Check')
    if surface:
        info.update(CFBundleIdentifier='local.hooty.SurfaceTest', CFBundleName='Surface Test')
    (bundle/'Contents/Info.plist').write_bytes(plistlib.dumps(info))
    ent = root / 'sandbox.plist'
    ent.write_bytes(plistlib.dumps({'com.apple.security.app-sandbox': True}))
    run('/usr/bin/codesign', '--sign', '-', '--options', 'runtime', '--entitlements', ent, bundle)
    run('/usr/bin/codesign', '--verify', '--deep', '--strict', bundle)


if __name__ == '__main__':
    CACHE.mkdir(mode=0o700, parents=True, exist_ok=True)
    if sys.argv[1:] == ['--self-check']:
        run('/usr/bin/swift', 'build', '--package-path', BASE.parent, '--jobs', '4', '--product', 'ComputerBridge')
        with tempfile.TemporaryDirectory(dir=BASE) as tmp:
            bundle = Path(tmp) / 'Boop Local Check.app'
            compile_app(Path(tmp), bundle, self_check=True)
            result = subprocess.run([bundle / 'Contents/MacOS/Boop'], stdin=subprocess.DEVNULL,
                                    capture_output=True, text=True, timeout=10)
            passed = 'Boop self AX: blank, conflict, Unicode write, replay, exact readback and changed text passed.'
            if result.returncode != 0 or passed not in result.stdout.splitlines():
                for why in ('unavailable', 'unsupported', 'stale', 'outOfScope', 'sensitiveField'):
                    if 'Boop self AX: rejected: ' + why in result.stdout.splitlines():
                        print('Boop local AX rejection:', why)
                raise SystemExit('Boop local AX check did not complete')
            print(passed)
        raise SystemExit(0)
    if len(sys.argv) == 3 and sys.argv[1] == '--surface':
        target = Path(sys.argv[2]).resolve(strict=True)
        if target.parent != BASE or not target.name.startswith('surface.'):
            raise ValueError('requires disposable test directory')
        with tempfile.TemporaryDirectory(dir=target) as tmp:
            compile_app(Path(tmp), target / 'Surface Test.app', surface=True)
        raise SystemExit(0)
    target = Path(sys.argv[1]).resolve(strict=True)
    if target.parent != BASE or not target.name.startswith('apps.'):
        raise ValueError('requires new isolated test build directory')
    with tempfile.TemporaryDirectory(dir=BASE) as tmp:
        compile_app(Path(tmp), target / 'Targets/Boop Offline.app')
