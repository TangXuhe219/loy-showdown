#!/usr/bin/env python3
"""A5 · 单局证据包采集（实机执行；脚本本身不判定通过/失败）。

每局结束后跑一次，产出可归档的 zip：
  logcat.txt       仅助手相关 TAG，避免整机日志泄隐私
  meminfo.txt      dumpsys meminfo（native/PSS）
  services.txt     助手前台服务/悬浮窗是否仍在
  screen.png       当前屏幕（可选，--no-screen 关闭）
  meta.json        设备、时间、包名、采集命令

用法：
  python tools/panel_evidence_collect.py --out evidence/2026-11-05_game01.zip
  python tools/panel_evidence_collect.py --serial <id> --no-screen

之后可把 logcat.txt 直接喂给 `tools/b41_roster_report.py`。
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

TAGS = ("LoyProtocolCapture", "LoyBelief", "LoyOverlay", "LoyFloating", "PvpRecordUpload", "LoyPanel")
PACKAGE = "com.loyshowdown.app"


def adb(serial: str | None, *args: str, binary: bool = False) -> bytes | str:
    cmd = ["adb"]
    if serial:
        cmd += ["-s", serial]
    cmd += list(args)
    out = subprocess.check_output(cmd, text=not binary)
    return out


def main() -> int:
    parser = argparse.ArgumentParser(description="A5 单局证据包")
    parser.add_argument("--serial", default=None)
    parser.add_argument("--package", default=PACKAGE)
    parser.add_argument("--out", required=True, help="输出 zip 路径")
    parser.add_argument("--no-screen", action="store_true")
    args = parser.parse_args()

    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    stamp = dt.datetime.now().astimezone().isoformat(timespec="seconds")

    with tempfile.TemporaryDirectory() as tmp:
        tmpdir = Path(tmp)
        (tmpdir / "meta.json").write_text(
            json.dumps(
                {
                    "collected_at": stamp,
                    "package": args.package,
                    "serial": args.serial,
                    "tags": TAGS,
                    "note": "logcat 已按 TAG 过滤；不上传，仅本地归档",
                },
                ensure_ascii=False,
                indent=2,
            ),
            encoding="utf-8",
        )
        try:
            logcat = adb(args.serial, "logcat", "-d", "-v", "time", "-s", *TAGS)
            (tmpdir / "logcat.txt").write_text(str(logcat), encoding="utf-8", errors="replace")
            # A5：证据包内直接附 B41 取证结论，避免事后另跑一次忘带上下文。
            b41 = subprocess.run(
                [sys.executable, str(Path(__file__).with_name("b41_roster_report.py")), "--json", str(tmpdir / "logcat.txt")],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
            )
            (tmpdir / "b41_report.json").write_text(b41.stdout or "{}", encoding="utf-8")
            mem = adb(args.serial, "shell", "dumpsys", "meminfo", args.package)
            (tmpdir / "meminfo.txt").write_text(str(mem), encoding="utf-8", errors="replace")
            services = adb(args.serial, "shell", "dumpsys", "activity", "services", args.package)
            (tmpdir / "services.txt").write_text(str(services), encoding="utf-8", errors="replace")
            if not args.no_screen:
                png = adb(args.serial, "exec-out", "screencap", "-p", binary=True)
                (tmpdir / "screen.png").write_bytes(png if isinstance(png, bytes) else png.encode())
        except subprocess.CalledProcessError as exc:
            print(f"adb 采集失败：{exc}", file=sys.stderr)
            return 2

        with zipfile.ZipFile(out, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            for path in sorted(tmpdir.iterdir()):
                zf.write(path, arcname=path.name)

    print(f"证据包：{out}（{out.stat().st_size // 1024}KB）")
    print("下一步：python tools/b41_roster_report.py <解压后的 logcat.txt>")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
