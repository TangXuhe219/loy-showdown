#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
check_lineup_tables_fresh.py — 阵容码协议枚举表**陈旧闸门**（ADR-064 D5）

校验链（单一真相源 → 中间快照 → TS 消费产物 三者必须逐字节一致）：
  1. 重新运行 `core/lineup-code` 的 `dump_tables`（真相源 = Rust crate 的协议表）；
  2. 与**已入库**快照 `web-app/src/core/lineupTables.generated.json` 做**键级 diff**；
  3. 由快照渲染 TS，与**已入库**产物 `lineupTables.generated.ts` 逐字节比对
     （防手改生成物 / 防两产物互相漂移）。

用法：
  python tools/check_lineup_tables_fresh.py            # 校验（默认 = --check）
  python tools/check_lineup_tables_fresh.py --check    # 同上（显式）
  python tools/check_lineup_tables_fresh.py --write    # 重新生成并写盘（= gen_lineup_tables.py）
  python tools/check_lineup_tables_fresh.py --quiet    # 只输出末行结论

退出码：0 = 一致（打印 `OK`）；1 = 过期 / 缺失（打印可直接采纳的差异摘要，最多各 10 条）；
        2 = 运行 dump 失败（环境问题，非陈旧）。

设计说明：
  - 差异摘要为**键级**（扁平化路径 `natureIdToName.1` / `bloodlineTable[0][1].name`），
    便于直接定位到 Rust 表项；
  - 生成逻辑与生成器**共用单一实现**（`gen_lineup_tables.render_ts`），本脚本不自造渲染；
  - 不修改 `scripts/git_auto_commit.ps1`（由主控接入 checkpoint，避免并行会话冲突）。
"""
from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))

import gen_lineup_tables as gen  # noqa: E402  （同目录生成器：dump / 渲染单一实现）

MAX_ITEMS = 10


def flatten(value: Any, prefix: str = "") -> dict[str, str]:
    """JSON 值扁平成 `路径 → 规范文本`（用于键级 diff；数组下标进路径）。"""
    flat: dict[str, str] = {}
    if isinstance(value, dict):
        for key, item in value.items():
            flat.update(flatten(item, f"{prefix}.{key}" if prefix else str(key)))
    elif isinstance(value, list):
        for index, item in enumerate(value):
            flat.update(flatten(item, f"{prefix}[{index}]"))
    else:
        flat[prefix] = json.dumps(value, ensure_ascii=False)
    return flat


def diff_lines(old: dict[str, str], new: dict[str, str]) -> tuple[list[str], list[str], list[str]]:
    """返回 (仅新增, 仅删除, 值变化) 三类差异行（每类最多 `MAX_ITEMS` 条 + 溢出提示）。"""
    added = [f"  + {k}: {new[k]}" for k in new.keys() - old.keys()]
    removed = [f"  - {k}: {old[k]}" for k in old.keys() - new.keys()]
    changed = [
        f"  ~ {k}: {old[k]} → {new[k]}"
        for k in old.keys() & new.keys()
        if old[k] != new[k]
    ]

    def cap(lines: list[str]) -> list[str]:
        lines = sorted(lines)
        if len(lines) <= MAX_ITEMS:
            return lines
        return lines[:MAX_ITEMS] + [f"  …（其余 {len(lines) - MAX_ITEMS} 条省略）"]

    return cap(added), cap(removed), cap(changed)


def first_line_diffs(expected: str, actual: str) -> list[str]:
    """两段文本的逐行差异摘要（最多 `MAX_ITEMS` 条 + 摘要行）。"""
    exp_lines = expected.splitlines()
    act_lines = actual.splitlines()
    out: list[str] = []
    total = 0
    for i in range(max(len(exp_lines), len(act_lines))):
        e = exp_lines[i] if i < len(exp_lines) else "<缺失>"
        a = act_lines[i] if i < len(act_lines) else "<缺失>"
        if e != a:
            total += 1
            if len(out) < MAX_ITEMS:
                out.append(f"    L{i + 1}: 期望 {e!r} / 实际 {a!r}")
    if total > len(out):
        out.append(f"    …（其余 {total - len(out)} 行差异省略）")
    return out


def check(quiet: bool = False) -> int:
    """执行校验；返回退出码。"""
    try:
        live_json = gen.run_dump()
    except SystemExit as exc:
        print(f"[FAIL] {exc}", file=sys.stderr)
        return 2
    if not live_json.endswith("\n"):
        live_json += "\n"

    problems: list[str] = []

    # ── 1. 快照（JSON）陈旧判定 ──
    if not gen.OUT_JSON.exists():
        problems.append(f"快照缺失：{gen.OUT_JSON.relative_to(gen.REPO)}（先跑 --write 生成并入库）")
    else:
        committed_json = gen.OUT_JSON.read_text(encoding="utf-8")
        if committed_json != live_json:
            try:
                added, removed, changed = diff_lines(
                    flatten(json.loads(committed_json)), flatten(json.loads(live_json))
                )
            except json.JSONDecodeError as exc:
                added, removed, changed = [], [], [f"  ! 已入库快照不是合法 JSON：{exc}"]
            problems.append(
                "快照过期："
                f"{gen.OUT_JSON.relative_to(gen.REPO)} ≠ 引擎 dump_tables"
                "\n  （键级差异 —— `+` 引擎新增 / `-` 引擎删除 / `~` 值变化）\n"
                + "\n".join(added + removed + changed)
            )

    # ── 2. TS 产物一致性（渲染自**引擎 dump**，防手改 / 防两产物漂移） ──
    expected_ts = gen.render_ts(json.loads(live_json))
    if not gen.OUT_TS.exists():
        problems.append(f"TS 产物缺失：{gen.OUT_TS.relative_to(gen.REPO)}（先跑 --write 生成并入库）")
    else:
        committed_ts = gen.OUT_TS.read_text(encoding="utf-8")
        if committed_ts != expected_ts:
            problems.append(
                f"TS 产物与引擎渲染结果不一致：{gen.OUT_TS.relative_to(gen.REPO)}"
                "\n  （逐行差异，最多 10 条；禁止手改生成物，请重跑 --write）\n"
                + "\n".join(first_line_diffs(expected_ts, committed_ts))
            )

    if problems:
        if not quiet:
            for p in problems:
                print(f"[STALE] {p}", file=sys.stderr)
        print(
            "阵容码表产物过期：请运行 `python tools/gen_lineup_tables.py`（或本脚本 --write）后提交。",
            file=sys.stderr,
        )
        return 1

    if not quiet:
        print(f"  [ok] {gen.OUT_JSON.relative_to(gen.REPO)}")
        print(f"  [ok] {gen.OUT_TS.relative_to(gen.REPO)}")
    print("OK")
    return 0


def main(argv: list[str]) -> int:
    if "--write" in argv:
        # 复用生成器（写盘 + 打印 [ok]/[written]）；不在此重复实现渲染
        return gen.main([])
    return check(quiet="--quiet" in argv)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
