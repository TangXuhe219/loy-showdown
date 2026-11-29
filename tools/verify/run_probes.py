#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""RM-ARCH-007 探针统一 runner：一次跑完所有探针，聚合成一张可判定表。

## 为什么有这个东西

单条探针能跑 ≠ 有闭环（项目教训：写了自动化但没人调用 = 死代码）。本 runner 是探针的
**唯一入口**：给一批对局（桌面 ledger 目录 或 ADR-308 语料根），依次执行

| 探针 | 二进制 | 判失败条件 |
|---|---|---|
| 状态型 #1+#2 等级真值 | `level_state_probe` | 在场帧 f91 不在引擎阶梯 / 层数换算 ≠ f91 |
| 事件型 #1 换人/阵亡序 | `event_order_probe` | 换人自环 / 链断 / 换出已死 / 二次阵亡 |
| 数值型 等级→伤害响应 | `damage_level_probe` | `levelNotApplied > 0`（样本不足不判绿） |

退出码：`0` 无硬违例；`1` 有硬违例；`2` 用法/环境错误。
`--require-damage-samples` 时，数值探针「样本不足」也判 1（想让语料覆盖度成为硬指标时用）。

## 用法

```bash
# 跑本机全部对局账本
python tools/verify/run_probes.py --ledger-root "%APPDATA%/com.loyshowdown.desktop/battle_ledger"
# 跑已封存语料根（每会话一次）
python tools/verify/run_probes.py --corpus _tmp_corpus
# 只看结果、不要彩色表格
python tools/verify/run_probes.py --corpus _tmp_corpus --json
```

路径**只从命令行参数来**（不读环境拼接），子进程参数为常量 + stdin 传 JSON（防注入）。
本脚本只做编排与判读，**语义判定全部在 Rust 探针里**（L1-003 / 避免 Python 重写规则）。
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
BIN_DIR = REPO / "core" / "target" / "debug"

PROBES = [
    ("level", "level_state_probe", "状态型#1+#2 等级真值"),
    ("event", "event_order_probe", "事件型#1 换人/阵亡序"),
    ("damage", "damage_level_probe", "数值型 等级→伤害响应"),
]


def exe(name: str) -> Path:
    suffix = ".exe" if os.name == "nt" else ""
    return BIN_DIR / f"{name}{suffix}"


def run_probe(name: str, mode: str, path: Path) -> dict:
    """执行单个探针；返回 {probe, exit, report|error}。"""
    binary = exe(name)
    if not binary.is_file():
        return {"probe": name, "exit": 2, "error": f"缺少二进制 {binary}（先 cargo build -p boundary-common --bins）"}
    req = json.dumps({"mode": mode, "path": str(path)})
    proc = subprocess.run(
        [str(binary)],
        input=req,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        cwd=str(REPO),
    )
    out = (proc.stdout or "").strip()
    report = None
    if out:
        try:
            report = json.loads(out)
        except json.JSONDecodeError:
            report = None
    return {
        "probe": name,
        "exit": proc.returncode,
        "report": report,
        "stderr": (proc.stderr or "").strip()[:400] if proc.returncode not in (0, 1) else "",
    }


def ledger_dirs(root: Path) -> list[Path]:
    return sorted(p for p in root.iterdir() if p.is_dir() and (p / f"{p.name}.ndjson").is_file())


def corpus_dirs(root: Path) -> list[Path]:
    return sorted(p for p in root.iterdir() if p.is_dir() and (p / "frames.jsonl").is_file())


def summarize(targets: list[Path], mode: str) -> tuple[bool, list[dict]]:
    """对每个对局跑三个探针，返回 (是否有硬违例, 明细行)。"""
    rows: list[dict] = []
    hard_fail = False
    for target in targets:
        row = {"session": target.name, "mode": mode}
        for key, binary, _label in PROBES:
            result = run_probe(binary, mode, target)
            row[key] = result
            if key in ("level", "event") and result["exit"] == 1:
                hard_fail = True
            if key == "damage" and result["exit"] == 1:
                hard_fail = True
            if result["exit"] == 2:
                hard_fail = True
        rows.append(row)
    return hard_fail, rows


def print_table(rows: list[dict]) -> None:
    header = f"{'对局/会话':<34}{'等级(点/失配)':<18}{'事件(换人/阵亡/违例)':<24}{'伤害(比对/未生效/判定)':<30}"
    print(header)
    print("-" * len(header))
    for row in rows:
        lv = row["level"]
        ev = row["event"]
        dm = row["damage"]
        lv_s = "n/a"
        if lv.get("report"):
            s = lv["report"]["summary"]
            lv_s = f"{s['points']}/{s['engineRuleMismatch'] + s.get('layerMismatch', 0)}"
        ev_s = "n/a"
        if ev.get("report"):
            s = ev["report"]["summary"]
            ev_s = f"{s['switchEvents']}/{s['deathEvents']}/{s['violations']}"
        dm_s = "n/a"
        if dm.get("report"):
            s = dm["report"]["summary"]
            dm_s = f"{s['comparisons']}/{s['levelNotApplied']}/{dm['report'].get('verdict', '-')}"
        print(f"{row['session'][:33]:<34}{lv_s:<18}{ev_s:<24}{dm_s:<30}")
        for key in ("level", "event", "damage"):
            err = row[key].get("error")
            if err:
                print(f"    ! {key}: {err}")
            elif row[key]["exit"] not in (0, 1):
                print(f"    ! {key}: exit={row[key]['exit']} {row[key].get('stderr','')}")


def main() -> int:
    ap = argparse.ArgumentParser(description="RM-ARCH-007 探针统一 runner")
    src = ap.add_mutually_exclusive_group(required=True)
    src.add_argument("--ledger-root", type=Path, help="桌面 battle_ledger 根目录（逐局目录）")
    src.add_argument("--corpus", type=Path, help="ADR-308 语料根（含 <session>/frames.jsonl）")
    ap.add_argument("--json", action="store_true", help="输出 JSON（机器消费）")
    ap.add_argument(
        "--require-damage-samples",
        action="store_true",
        help="数值探针「样本不足」也判失败（语料覆盖度硬指标）",
    )
    args = ap.parse_args()

    if args.ledger_root:
        root = args.ledger_root
        if not root.is_dir():
            print(f"目录不存在：{root}", file=sys.stderr)
            return 2
        targets = ledger_dirs(root)
        mode = "ledger"
    else:
        root = args.corpus
        if not root.is_dir():
            print(f"目录不存在：{root}", file=sys.stderr)
            return 2
        targets = corpus_dirs(root)
        mode = "root"

    if not targets:
        print(f"没有可跑的对局：{root}", file=sys.stderr)
        return 2

    hard_fail, rows = summarize(targets, mode)

    damage_insufficient = sum(
        1
        for row in rows
        if row["damage"].get("report", {}) and row["damage"]["report"].get("verdict") == "insufficient_sample"
    )

    if args.json:
        payload = {
            "schema": "probe_runner/v1",
            "mode": mode,
            "targets": len(targets),
            "hardFail": hard_fail,
            "damageInsufficientSample": damage_insufficient,
            "requireDamageSamples": bool(args.require_damage_samples),
            "sessions": [
                {
                    "session": row["session"],
                    "level": row["level"].get("report", {}).get("summary"),
                    "event": row["event"].get("report", {}).get("summary"),
                    "damage": row["damage"].get("report", {}).get("summary"),
                    "damageVerdict": (row["damage"].get("report") or {}).get("verdict"),
                    "exits": {k: row[k]["exit"] for k in ("level", "event", "damage")},
                }
                for row in rows
            ],
        }
        print(json.dumps(payload, ensure_ascii=False, indent=2))
    else:
        print_table(rows)
        print()
        print(
            f"合计 {len(targets)} 个对局：硬违例={'有' if hard_fail else '无'}；"
            f"数值探针样本不足 {damage_insufficient}/{len(targets)}"
        )

    if hard_fail:
        return 1
    if args.require_damage_samples and damage_insufficient > 0:
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
