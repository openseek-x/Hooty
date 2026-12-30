"""在汇总本次运行的文件后核对版本、身份和摘要。签名信任由 Windows 构建机检查。"""
import hashlib
import os
import re
import struct
import sys
import zipfile
from pathlib import Path
from xml.etree import ElementTree


def verify_portable(path, version, arch):
    # 文件名和摘要不能证明两份 ZIP 没有互换。核对应用和随包后台的实际 PE 架构。
    with zipfile.ZipFile(path) as archive:
        names = archive.namelist()
        if len(set(names)) != len(names) or any(
            not name.startswith("Hooty/") or ".." in name.split("/") or "\\" in name
            or name.lower().endswith((".pdb", ".pfx", ".msixbundle"))
            for name in names
        ):
            raise ValueError(f"Unexpected portable contents: {path.name}")
        if archive.read("Hooty/version.txt").decode("utf-8").strip() != version:
            raise ValueError(f"Unexpected portable version: {path.name}")
        for entry in ("Hooty/Hooty.exe", "Hooty/runtime/node.exe"):
            with archive.open(entry) as program:
                header = program.read(64)
                if not header.startswith(b"MZ"):
                    raise ValueError(f"Invalid executable: {entry}")
                program.seek(struct.unpack_from("<I", header, 60)[0])
                signature, machine = struct.unpack("<4sH", program.read(6))
                if signature != b"PE\0\0" or machine != {"arm64": 0xAA64, "x64": 0x8664}[arch]:
                    raise ValueError(f"Unexpected portable architecture: {path.name} {entry}")
        for entry in ("node_modules/@earendil-works/pi-roam/dist/pi-roam.js", "chromium/chrome-headless-shell.exe"):
            if not archive.getinfo("Hooty/runtime/" + entry).file_size:
                raise ValueError(f"Empty runtime file: {entry}")


def verify(folder, variant, version, package_version):
    if variant not in ("dev", "mac-only", "public", "dev-portable", "portable") or not re.fullmatch(r"\d+\.\d+\.\d+", version):
        raise ValueError("Invalid variant or version")
    portable = variant in ("dev-portable", "portable")
    windows_public = variant == "public"
    publisher = os.environ["WINDOWS_PUBLISHER"] if windows_public else "CN=Hooty CI"
    if not publisher or (windows_public and publisher == "CN=Hooty CI"):
        raise ValueError("Invalid Windows publisher")
    package = "Hooty.Desktop" if windows_public else "Hooty.DesktopDev"
    prefix = f"Hooty-{version}" if windows_public or portable else f"Hooty-Dev-{version}"
    dmg = f"Hooty-Dev-{version}.dmg" if variant in ("dev", "dev-portable") else f"Hooty-{version}.dmg"
    assets = {dmg: None}
    for arch in ("arm64", "x64"):
        suffix = "zip" if portable else "msixbundle"
        assets[f"{prefix}-windows-{arch}.{suffix}"] = arch
    if {p.name for p in folder.iterdir()} != set(assets) | {f"{a}.sha256" for a in assets}:
        raise ValueError("Expected exactly one DMG and two architecture-specific bundles with checksums")
    for name, arch in assets.items():
        path = folder / name
        digest = hashlib.sha256()
        with path.open("rb") as stream:
            for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                digest.update(chunk)
        if not path.stat().st_size or (folder / f"{name}.sha256").read_text().strip() != f"{digest.hexdigest()}  {name}":
            raise ValueError(f"Invalid file or checksum: {name}")
        if arch and portable:
            verify_portable(path, version, arch)
        elif arch:
            with zipfile.ZipFile(path) as bundle:
                if not bundle.getinfo("AppxSignature.p7x").file_size:
                    raise ValueError(f"Empty package signature: {name}")
                manifest = ElementTree.fromstring(bundle.read("AppxMetadata/AppxBundleManifest.xml"))
                identity = manifest.find("{*}Identity")
                entries = manifest.findall("{*}Packages/{*}Package[@Type='application']")
                if (identity is None or identity.get("Name") != package or identity.get("Publisher") != publisher
                        or identity.get("Version") != package_version or len(entries) != 1
                        or entries[0].get("Architecture") != arch or entries[0].get("Version") != package_version
                        or not bundle.getinfo(entries[0].get("FileName")).file_size):
                    raise ValueError(f"Unexpected bundle identity, version or architecture: {name}")
        print(f"Verified {name} sha256:{digest.hexdigest()}")


if __name__ == "__main__":
    verify(Path(sys.argv[1]), *sys.argv[2:])
