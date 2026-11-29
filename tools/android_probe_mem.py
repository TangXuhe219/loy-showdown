#!/usr/bin/env python3
"""A4 · Android 探针内存对照（实机执行；本脚本只做采样与判定）。

用途：同一局开始前/进行中/结束后采样 `dumpsys meminfo`，验证「探针 1s 轮询」
不会让 native heap 持续增长，并给出 p95 上限判定的原始数据。

要求：adb 可用、设备已授权、助手已启动且进入对局。

用法：
  python tools/android_probe_mem.py --duration 120 --interval 10
  python tools/android_probe_mem.py --package com.loyshowdown.app --serial <id> --json

判定（退出码 1）：
- 末次 Native Heap 比首次增长 > 25% 且 > 8MB；
- 或 TOTAL PSS 连续 3 拍单调上升（疑似泄漏趋势）。

注意：这是**辅助证据**，最终以 2h 长局 + 系统 meminfo 为准；单次短局只用于冒烟。
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
import time
from dataclasses import dataclass, asdict


@dataclass
class Sample:
    t: int
    native_mb: float | None
    dalvik_mb: float | None
    pss_mb: float | None
    rss_mb: float | None


def adb(serial: str | None, *args: str) -> str:
    cmd = ["adb"]
    if serial:
        cmd += ["-s", serial]
    cmd += list(args)
    return subprocess.check_output(cmd, text=True, encoding="utf-8", errors="replace")


def parse_kb(text: str, label: str) -> float | None:
    m = re.search(rf"{re.escape(label)}\s*:\s*([\d,]+)\s*K", text)
    return round(int(m.group(1).replace(",", "")) / 1024, 1) if m else None


def sample(serial: str | None, package: str) -> Sample:
    text = adb(serial, "shell", "dumpsys", "meminfo", package)
    return Sample(
        t=int(time.time()),
        native_mb=parse_kb(text, "Native Heap"),
        dalvik_mb=parse_kb(text, "Dalvik Heap"),
        pss_mb=parse_kb(text, "TOTAL PSS"),
        rss_mb=parse_kb(text, "TOTAL RSS"),
    )


def main() -> int:
    parser = argparse.ArgumentParser(description="Android 探针内存采样")
    parser.add_argument("--package", default="com.loyshowdown.app")
    parser.add_argument("--serial", default=None)
    parser.add_argument("--duration", type=int, default=120, help="总采样秒数")
    parser.add_argument("--interval", type=int, default=10, help="采样间隔秒")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()

    try:
        adb(args.serial, "get-state")
    except Exception as exc:  # noqa: BLE001 - CLI 入口，转成可读错误
        print(f"adb 不可用：{exc}", file=sys.stderr)
        return 2

    samples: list[Sample] = []
    end = time.time() + args.duration
    while time.time() < end:
        try:
            s = sample(args.serial, args.package)
            samples.append(s)
            if not args.json:
                print(
                    f"[{len(samples):02d}] native={s.native_mb}MB dalvik={s.dalvik_mb}MB "
                    f"pss={s.pss_mb}MB rss={s.rss_mb}MB"
                )
        except subprocess.CalledProcessError as exc:
            print(f"采样失败：{exc}", file=sys.stderr)
        time.sleep(max(1, args.interval))

    if len(samples) < 2:
        print("样本不足（<2），无法判定", file=sys.stderr)
        return 2

    first, last = samples[0], samples[-1]
    native_growth = (
        (last.native_mb - first.native_mb) / first.native_mb if first.native_mb and last.native_mb else 0
    )
    pss_values = [s.pss_mb for s in samples if s.pss_mb is not None]
    monotonic = len(pss_values) >= 3 and all(b > a for a, b in zip(pss_values, pss_values[1:]))
    failed = bool(
        (native_growth > 0.25 and (last.native_mb or 0) - (first.native_mb or 0) > 8)
        or monotonic
    )

    result = {
        "package": args.package,
        "samples": [asdict(s) for s in samples],
        "native_growth_pct": round(native_growth * 100, 1),
        "pss_monotonic": monotonic,
        "failed": failed,
    }
    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
    else:
        print(
            f"\nNative 增长 {result['native_growth_pct']}% · PSS 单调上升={monotonic} · "
            f"{'FAIL' if failed else 'PASS'}"
        )
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
