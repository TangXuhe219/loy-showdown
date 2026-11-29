#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把历史双 id 空间的技能行归位到 pak id（9000xxx → 70xxxxx）。

**为什么存在**（2026-11-22 图鉴补齐时暴露）：dev 库有 15 行技能用 `90000xx` 段 id
（蛋壳 / 果粒 / 离岸流 / 间歇泉 / 碎银 / 冷冻 / 龙之爪牙 / 过充电 / 重启 / 投毒 /
筑梦 / 背袭 / 灵扰 / 蓝移 / 混合态），而 pak `SKILL_CONF` 与实机帧用的是 `70xxxxx`。
后果：`skills.json` 导出时这些 pak id 因 `UNIQUE(name)` 冲突被 INSERT OR IGNORE 静默
跳过 ⇒ 产物比 pak 少行，协议/引擎按 pak id 查不到技能。

安全前提（已核实 2026-11-22）：
- `pet_form_skills` 用 `skill_uid` 关联（不是 game_skill_id）⇒ 换 id 不断学习面；
- `skill_uid = sha256(name|type|category)[:16]` 与 id 无关 ⇒ 换 id 后 uid 不变；
- 代码库无 `90000xx` 硬编码（grep 空）。

规则：只对「pak 里是真实技能（`Skill_Type ∈ 1/2/3`）、且 pak id 在 DB 不存在、
旧 id 属于 `90000xx` 段」的行换 id；其余同名冲突只报告不动。幂等。

用法：
    python tools/migrate_legacy_skill_ids.py --dry-run
    python tools/migrate_legacy_skill_ids.py
"""
from __future__ import annotations

import argparse
import json
import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_DB = ROOT / ".dev_data" / "loy_showdown.sqlite"
DEFAULT_BINDATA = Path(r"D:/pak_unpack_test/parsed_s5d/NRC/Content/ScriptC/Data/Bin/BinDataCompressed")


def main() -> int:
    ap = argparse.ArgumentParser(description="历史 90000xx 技能 id 归位到 pak id")
    ap.add_argument("--db", default=str(DEFAULT_DB))
    ap.add_argument("--bindata", default=str(DEFAULT_BINDATA))
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    sk = json.loads((Path(args.bindata) / "SKILL_CONF.json").read_text(encoding="utf-8"))["RocoDataRows"]
    pak_by_name: dict[str, list[int]] = {}
    for k, v in sk.items():
        name = v.get("name")
        if not name or v.get("Skill_Type") not in (1, 2, 3):
            continue
        pak_by_name.setdefault(name, []).append(int(k))

    conn = sqlite3.connect(args.db)
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()
    have = {int(r[0]) for r in cur.execute("SELECT game_skill_id FROM skills")}

    plan, skipped = [], []
    for row in cur.execute("SELECT game_skill_id, name FROM skills WHERE name IS NOT NULL"):
        gid = int(row["game_skill_id"])
        name = row["name"]
        if not (9_000_000 <= gid < 9_100_000):
            continue  # 只处理历史 90000xx 段；pak 段（700xxxx/788xxxx 等）不动
        cands = [c for c in pak_by_name.get(name, []) if c not in have]
        if len(cands) != 1:
            skipped.append((gid, name, pak_by_name.get(name)))
            continue
        plan.append((gid, cands[0], name))

    print(f"可归位 {len(plan)} 行，跳过/需人工 {len(skipped)} 行")
    for old, new, name in plan:
        print(f"  {old} → {new}  {name}")
    for s in skipped[:10]:
        print(f"  [跳过] {s}")

    if args.dry_run:
        print("[dry-run] 未写入")
        return 0
    if not plan:
        print("无需处理")
        return 0

    try:
        conn.execute("BEGIN")
        for old, new, _name in plan:
            cur.execute("UPDATE skills SET game_skill_id = ? WHERE game_skill_id = ?", (new, old))
        conn.commit()
    except Exception as exc:  # noqa: BLE001
        conn.execute("ROLLBACK")
        print(f"写入失败已回滚: {exc}", file=sys.stderr)
        return 1
    finally:
        conn.close()
    print(f"已归位 {len(plan)} 行")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
