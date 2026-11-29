#!/usr/bin/env python3
"""B41 · 排位局 roster 缺席取证（日志事实对拍，不猜）。

背景：2026-11-04 实机局全程 `roster=0/0`，直到结算帧 `0x132c` 才 `6/6`。
需要区分三种成因：
  A. 战斗中协议本就不下发名单（官方语义）；
  B. `0x1316 f20 others` 到了但没被采集/解析；
  C. 采集通道根本没收到相关帧。

本工具只输出**日志里有什么**：
- 每次 `roster=x/y` 变化的时间线；
- `0x132c` / settle / `rule=roster` 出现点；
- `0x1316` / `f20` / `others` 计数（若日志有）；
- 末次非零 roster 与结算的时间差。

用法：
  python tools/b41_roster_report.py path/to/assistant.log
  python tools/b41_roster_report.py --json logs/*.log
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from dataclasses import dataclass, asdict
from pathlib import Path

ROSTER = re.compile(r"roster=(\d+)/(\d+)")
TIME = re.compile(r"^\[?(\d{2}:\d{2}:\d{2}(?:\.\d+)?)\]?")
FRAME_132C = re.compile(r"0x132c|battle_settle|settle", re.I)
FRAME_1316 = re.compile(r"0x1316")
FRAME_F20 = re.compile(r"\bf20\b|others", re.I)


@dataclass
class Event:
    line: int
    time: str
    kind: str
    detail: str


def parse(path: Path) -> dict:
    events: list[Event] = []
    counts = {"lines": 0, "roster_lines": 0, "f132c": 0, "f1316": 0, "f20": 0}
    roster_values: list[tuple[int, int, str, int]] = []
    for lineno, raw in enumerate(path.read_text(encoding="utf-8", errors="replace").splitlines(), 1):
        counts["lines"] += 1
        mtime = TIME.search(raw)
        ts = mtime.group(1) if mtime else ""
        m = ROSTER.search(raw)
        if m:
            counts["roster_lines"] += 1
            mine, enemy = int(m.group(1)), int(m.group(2))
            roster_values.append((mine, enemy, ts, lineno))
            events.append(Event(lineno, ts, "roster", f"{mine}/{enemy}"))
        if FRAME_132C.search(raw):
            counts["f132c"] += 1
            events.append(Event(lineno, ts, "132c", raw.strip()[:160]))
        if FRAME_1316.search(raw):
            counts["f1316"] += 1
        if FRAME_F20.search(raw):
            counts["f20"] += 1

    first_nonzero = next(((m, e, t, l) for m, e, t, l in roster_values if m or e), None)
    last_nonzero = next(((m, e, t, l) for m, e, t, l in reversed(roster_values) if m or e), None)
    settle = next((ev for ev in events if ev.kind == "132c"), None)

    if not roster_values:
        verdict = "日志无 roster 行：先确认日志级别/采集是否含协议探针"
    elif first_nonzero and settle and first_nonzero[3] >= settle.line:
        verdict = "roster 首次非零在结算帧之后/同段 ⇒ 支持『战斗中不下发、结算才到齐』（成因 A）"
    elif first_nonzero and first_nonzero[3] < (settle.line if settle else 10**9):
        verdict = "战斗中有 roster ⇒ 本局不构成 B41；检查缺口是否另有字段"
    elif counts["f1316"] or counts["f20"]:
        verdict = "有 0x1316/f20 线索但 roster 恒 0 ⇒ 优先查解析/采集覆盖（成因 B）"
    else:
        verdict = "无 0x1316/f20 线索且 roster 恒 0 ⇒ 优先查帧是否到达（成因 C）"

    return {
        "file": str(path),
        "counts": counts,
        "first_nonzero": first_nonzero,
        "last_nonzero": last_nonzero,
        "settle": asdict(settle) if settle else None,
        "events": [asdict(e) for e in events[-80:]],
        "verdict": verdict,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="B41 roster 日志取证")
    parser.add_argument("logs", nargs="+", help="assistant.log / 采集日志路径")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()

    reports = [parse(Path(p)) for p in args.logs if Path(p).is_file()]
    if not reports:
        print("没有可读日志", file=sys.stderr)
        return 2
    if args.json:
        print(json.dumps(reports, ensure_ascii=False, indent=2))
        return 0
    for r in reports:
        c = r["counts"]
        print(f"\n== {r['file']} ==")
        print(f"行 {c['lines']} · roster 行 {c['roster_lines']} · 0x132c {c['f132c']} · 0x1316 {c['f1316']} · f20/others {c['f20']}")
        print(f"首次非零 roster: {r['first_nonzero']}")
        print(f"末次非零 roster: {r['last_nonzero']}")
        print(f"结算帧: {r['settle']}")
        print(f"结论提示: {r['verdict']}")
        for ev in r["events"][-12:]:
            print(f"  {ev['time']:>12}  L{ev['line']:<6} {ev['kind']:<6} {ev['detail']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
