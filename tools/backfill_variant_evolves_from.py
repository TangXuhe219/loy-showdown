#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""回填「变体形态 / 高阶形态」缺失的 evolves_from_uid（形态归属父链）。

**为什么存在**（2026-11-22 补 73 个图鉴形态）：`backfill_fk_v37.py` 的父链回填
只覆盖 `PET_EVOLUTION_CONF` 里直证的行；首领形态 / 领地试炼形态 / 4 阶强化形态
（如 4005 圣水守护、5001 钻石蜗、13000169 深渊罗隐）不在进化链配置里，导入后
`evolves_from_uid` 为空 → `export_db_to_packet_v37.py` 的 DBT-DATA-059 闸
（stage>=2 必须有父）直接中止导出。

推导口径（形态归属，非进化链直证，登记数据债 DBT-DATA-*）：
1. 变体（form_name 非空：首领形态 / 领地试炼用 / 陪伴阿布的样子 等）
   → 父 = 同 pokedex_no 中 `form_name=''` 且同名形态；无同名则取同 pno 的
   基础形态（form_name='' 且 stage 最小）；
2. 无 form_name 但 stage>=2（4 阶强化形态）
   → 父 = 同 pokedex_no 中 stage 最大的「低于自身 stage」的形态，优先 form_name=''；
3. 自指一律跳过（既有 2 行雪影冰灵/奇梦咪 首领形态自指为历史数据，不在本工具范围）；
4. 只 UPDATE `evolves_from_uid IS NULL` 的行，幂等；不触碰红线字段。

用法：
    python tools/backfill_variant_evolves_from.py --dry-run
    python tools/backfill_variant_evolves_from.py [--db PATH]
"""
from __future__ import annotations

import argparse
import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_DB = ROOT / ".dev_data" / "loy_showdown.sqlite"


def pick_parent(row: sqlite3.Row, siblings: list[sqlite3.Row]) -> sqlite3.Row | None:
    """按 tool docstring 的口径挑选父形态。"""
    same_dex = [s for s in siblings if s["pokedex_no"] == row["pokedex_no"] and s["form_uid"] != row["form_uid"]]
    if not same_dex:
        return None
    stage = row["evolution_stage"] or 1
    # 父候选只允许「基础形态」（form_name=''）：变体（首领形态/领地试炼/某样子）
    # 不是进化链节点，不能当父 —— 挂上去会形成 default ↔ 变体的互相依赖。
    base = [s for s in same_dex if not s["form_name"]]
    if row["form_name"]:
        # 变体：优先同名基础形态，其次同图鉴号最小 stage 基础形态
        same_name = [s for s in base if s["pet_name"] == row["pet_name"]]
        if same_name:
            return min(same_name, key=lambda s: (s["evolution_stage"] or 1, s["form_uid"]))
        if base:
            return min(base, key=lambda s: (s["evolution_stage"] or 1, s["form_uid"]))
        return None
    # 高阶形态：取 stage 严格低于自身的最大 stage 基础形态
    lower = [s for s in base if (s["evolution_stage"] or 1) < stage]
    if not lower:
        return None
    lower.sort(key=lambda s: (-(s["evolution_stage"] or 1), s["form_uid"]))
    return lower[0]


def main() -> int:
    ap = argparse.ArgumentParser(description="回填变体/高阶形态缺失的 evolves_from_uid")
    ap.add_argument("--db", default=str(DEFAULT_DB), help=f"SQLite 路径（默认 {DEFAULT_DB}）")
    ap.add_argument("--dry-run", action="store_true", help="只预览不写入")
    args = ap.parse_args()

    conn = sqlite3.connect(args.db)
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()

    rows = cur.execute(
        "SELECT form_uid, pokedex_no, pet_name, form_name, evolution_stage"
        " FROM pet_forms WHERE evolves_from_uid IS NULL AND evolution_stage >= 2"
        " ORDER BY pokedex_no"
    ).fetchall()
    siblings = cur.execute(
        "SELECT form_uid, pokedex_no, pet_name, form_name, evolution_stage FROM pet_forms"
    ).fetchall()

    plan = []
    unresolved = []
    for row in rows:
        parent = pick_parent(row, siblings)
        if parent is None or parent["form_uid"] == row["form_uid"]:
            unresolved.append((row["pokedex_no"], row["pet_name"], row["form_name"]))
            continue
        plan.append((parent["form_uid"], row["form_uid"], row["pokedex_no"], row["pet_name"], row["form_name"],
                     parent["pet_name"], parent["form_name"] or "(default)"))

    print(f"待回填 {len(plan)} 行，无法推导 {len(unresolved)} 行")
    for p in plan:
        print(f"  {p[2]:>4} {p[3]}({p[4] or 'default'}) → {p[5]}({p[6]})")
    for u in unresolved:
        print(f"  [跳过] {u}")

    if args.dry_run:
        print("[dry-run] 未写入")
        return 0

    try:
        conn.execute("BEGIN")
        for parent_uid, child_uid, *_ in plan:
            cur.execute(
                "UPDATE pet_forms SET evolves_from_uid = ? WHERE form_uid = ? AND evolves_from_uid IS NULL",
                (parent_uid, child_uid),
            )
        conn.commit()
    except Exception as exc:  # noqa: BLE001
        conn.execute("ROLLBACK")
        print(f"写入失败，已回滚: {exc}", file=sys.stderr)
        return 1
    finally:
        conn.close()
    print(f"已回填 {len(plan)} 行")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
