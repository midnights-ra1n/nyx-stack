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

# (end of the file name, system, installer, also the system's default)
INSTALLERS = [
    (".app.tar.gz", "darwin", "app", True),
    ("-setup.exe", "windows", "nsis", True),
    (".AppImage", "linux", "appimage", True),
    (".deb", "linux", "deb", False),
    (".rpm", "linux", "rpm", False),
]


def archs_of(name):
    if "universal" in name:
        return ["aarch64", "x86_64"]
    if any(a in name for a in ("aarch64", "arm64")):
        return ["aarch64"]
    if any(a in name for a in ("x86_64", "amd64", "x64")):
        return ["x86_64"]
    return []


def keys_of(name):
    """Platform keys of an installer, the plain `{os}-{arch}` one last; none when unknown."""
    for end, system, kind, plain in INSTALLERS:
        if name.endswith(end):
            return [key for arch in archs_of(name) for key in [f"{system}-{arch}-{kind}"] + [f"{system}-{arch}"] * plain]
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
        "nyx-desktop_1.5.0_universal.app.tar.gz", "nyx-desktop_1.5.0_x64-setup.exe", "nyx-desktop_1.5.0_arm64-setup.exe",
        "nyx-desktop_1.5.0_amd64.AppImage", "nyx-desktop_1.5.0_aarch64.AppImage",
        "nyx-desktop_1.5.0_amd64.deb", "nyx-desktop_1.5.0_arm64.deb",
        "nyx-desktop-1.5.0-1.x86_64.rpm", "nyx-desktop-1.5.0-1.aarch64.rpm",
        "nyx-desktop_1.5.0_universal.dmg",  # Not an update file: no signature, left out.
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
    assert p["darwin-aarch64"]["url"] == "https://example.org/v1.5.0/nyx-desktop_1.5.0_universal.app.tar.gz"
    assert p["darwin-x86_64"] is p["darwin-aarch64-app"]
    assert p["windows-x86_64"] is p["windows-x86_64-nsis"]
    assert p["windows-aarch64"]["signature"] == "sig-of-nyx-desktop_1.5.0_arm64-setup.exe"
    assert p["linux-x86_64"]["url"].endswith("amd64.AppImage")
    assert p["linux-aarch64-deb"]["url"].endswith("arm64.deb")
    assert p["linux-aarch64-rpm"]["url"].endswith("aarch64.rpm")
    assert not any(e["url"].endswith(".dmg") for e in p.values())
    assert len(p) == 16, sorted(p)
    print("manifest self-test passed")


if __name__ == "__main__":
    if sys.argv[1:] == ["--self-test"]:
        self_test()
    elif len(sys.argv) == 4:
        json.dump(manifest(*sys.argv[1:]), sys.stdout, indent=2)
        print()
    else:
        sys.exit(__doc__)
