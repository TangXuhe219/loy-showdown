# -*- coding: utf-8 -*-
"""从设备拉取 Android USS 快照到 snapshots/android/（原始字节，避免 BOM）。"""
import os
import subprocess

DST = r"d:\VScodeWorkspace\loy_showdown\snapshots\android"
REMOTE_DIR = "files/ui_snapshots"
PKG = "com.loyshowdown.app"


def sh(*args):
    return subprocess.run(args, capture_output=True).stdout.decode("utf-8", "ignore")


def main():
    os.makedirs(DST, exist_ok=True)
    listing = sh("adb", "shell", f"run-as {PKG} ls {REMOTE_DIR}")
    names = [ln.strip() for ln in listing.splitlines() if ln.strip().endswith(".uss.json")]
    for name in names:
        raw = subprocess.run(
            ["adb", "exec-out", f"run-as {PKG} cat {REMOTE_DIR}/{name}"],
            capture_output=True,
        ).stdout
        path = os.path.join(DST, name)
        with open(path, "wb") as f:
            f.write(raw)
        print(f"{name:30s} {len(raw)} bytes")
    print(f"total: {len(names)} files")


if __name__ == "__main__":
    main()
