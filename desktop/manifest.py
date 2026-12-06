#!/usr/bin/env python3
"""Writes the desktop app's update manifest, `latest.json`, from the signed installers.

    manifest.py DIR VERSION BASE_URL > latest.json
    manifest.py --self-test

DIR holds the installers and their `.sig` files, as `cargo tauri build` signs them. Each one
is listed under `{os}-{arch}-{installer}`, the key the updater looks for first, and the
preferred one of each system also under `{os}-{arch}`.
"""
import json
import os
import sys
import tempfile
from datetime import datetime, timezone


def arch_of(name):
    if any(a in name for a in ("aarch64", "arm64")):
        return "aarch64"
    if any(a in name for a in ("x86_64", "amd64", "x64")):
        return "x86_64"
    return None


def keys_of(name):
    """Platform keys of an installer, the plain `{os}-{arch}` one last; none when unknown."""
    arch = arch_of(name)
    if arch is None:
        return []
    if name.endswith(".app.tar.gz"):
        return [f"darwin-{arch}-app", f"darwin-{arch}"]
    if name.endswith("-setup.exe"):
        return [f"windows-{arch}-nsis", f"windows-{arch}"]
    if name.endswith(".msi"):
        return [f"windows-{arch}-msi"]
    if name.endswith(".AppImage"):
        return [f"linux-{arch}-appimage", f"linux-{arch}"]
    if name.endswith(".deb"):
        return [f"linux-{arch}-deb"]
    if name.endswith(".rpm"):
        return [f"linux-{arch}-rpm"]
    return []


def manifest(folder, version, base_url):
    platforms = {}
    for name in sorted(os.listdir(folder)):
        sig = os.path.join(folder, name + ".sig")
        if not os.path.exists(sig):
            continue
        with open(sig) as f:
            entry = {"signature": f.read().strip(), "url": f"{base_url.rstrip('/')}/{name}"}
        for key in keys_of(name):
            platforms.setdefault(key, entry)
    if not platforms:
        raise SystemExit(f"no signed installer in {folder}")
    return {
        "version": version,
        "notes": f"Nyx {version}",
        "pub_date": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "platforms": platforms,
    }


def self_test():
    files = [
        "Nyx_1.5.0_aarch64-apple-darwin.app.tar.gz", "Nyx_1.5.0_x86_64-apple-darwin.app.tar.gz",
        "Nyx_1.5.0_x64-setup.exe", "Nyx_1.5.0_x64_en-US.msi",
        "Nyx_1.5.0_amd64.AppImage", "Nyx_1.5.0_aarch64.AppImage",
        "Nyx_1.5.0_amd64.deb", "Nyx_1.5.0_arm64.deb", "Nyx-1.5.0-1.x86_64.rpm", "Nyx-1.5.0-1.aarch64.rpm",
        "Nyx_1.5.0_aarch64.dmg",  # Not an update file: no signature, left out.
    ]
    with tempfile.TemporaryDirectory() as d:
        for name in files:
            open(os.path.join(d, name), "w").close()
            if not name.endswith(".dmg"):
                with open(os.path.join(d, name + ".sig"), "w") as f:
                    f.write(f"sig-of-{name}\n")
        m = manifest(d, "1.5.0", "https://example.org/v1.5.0/")
    p = m["platforms"]
    assert m["version"] == "1.5.0"
    assert p["darwin-aarch64"]["url"] == "https://example.org/v1.5.0/Nyx_1.5.0_aarch64-apple-darwin.app.tar.gz"
    assert p["darwin-x86_64"]["signature"] == "sig-of-Nyx_1.5.0_x86_64-apple-darwin.app.tar.gz"
    assert p["windows-x86_64"] is p["windows-x86_64-nsis"]
    assert p["windows-x86_64-msi"]["url"].endswith(".msi")
    assert p["linux-x86_64"]["url"].endswith("amd64.AppImage")
    assert p["linux-aarch64-deb"]["url"].endswith("arm64.deb")
    assert p["linux-aarch64-rpm"]["url"].endswith("aarch64.rpm")
    assert not any(e["url"].endswith(".dmg") for e in p.values())
    assert len(p) == 15, sorted(p)
    print("manifest self-test passed")


if __name__ == "__main__":
    if sys.argv[1:] == ["--self-test"]:
        self_test()
    elif len(sys.argv) == 4:
        json.dump(manifest(*sys.argv[1:]), sys.stdout, indent=2)
        print()
    else:
        sys.exit(__doc__)
