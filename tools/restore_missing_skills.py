#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""回填「图鉴形态学习面引用、但 skills 表缺失」的技能。

**为什么存在**（2026-11-22 图鉴补齐时暴露）：`assets/seed_data/skills.json` 旧产物
638 条，而权威 dev 库 `skills` 只有 613 条 —— 25 个真实技能（蛋壳 / 外附传播 /
果粒 / 离岸流 / 续杯 / 间歇泉 / 碎银 / 矿物置换 / 严霜 / 热桥 …）只在导出产物里，
dev 库缺行；一旦从 dev 库重跑 `export_db_to_packet_v37.py` 就会把它们覆盖掉（数据
回退）。本工具按 **pak 真值**把这类缺口补回 dev 库（L1-018 单一真相源）。

判据（全部来自 pak 配置，不猜）：
1. `SKILL_CONF` 的 `Skill_Type ∈ (1,2,3)`（伤害 / 状态 / 防御 = 真实技能行）；
2. 该技能 id 出现在「图鉴形态」的学习面里：`pet_forms.game_pet_id` →
   `PETBASE_CONF.level_skill_conf_id` → `LEVEL_SKILL_CONF[*].machine_skill_group`；
3. dev 库 `skills` 尚无该 id。

复用 `import_bindata_v37.load_bindata_skills` 的字段映射与 `write_skills` 的
参数化 INSERT（不复制映射逻辑，L2-011）。

用法：
    python tools/restore_missing_skills.py --dry-run
    python tools/restore_missing_skills.py
"""
from __future__ import annotations

import argparse
import importlib.util
import json
import logging
import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_DB = ROOT / ".dev_data" / "loy_showdown.sqlite"
DEFAULT_BINDATA = Path(r"D:/pak_unpack_test/parsed_s5d/NRC/Content/ScriptC/Data/Bin/BinDataCompressed")


def load_importer():
    spec = importlib.util.spec_from_file_location("import_bindata_v37", ROOT / "tools" / "import_bindata_v37.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def main() -> int:
    ap = argparse.ArgumentParser(description="按 pak 学习面回填 dev 库缺失技能")
    ap.add_argument("--db", default=str(DEFAULT_DB))
    ap.add_argument("--bindata", default=str(DEFAULT_BINDATA))
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    logger = logging.getLogger("restore_missing_skills")
    logger.addHandler(logging.NullHandler())
    imp = load_importer()

    bindata = Path(args.bindata)
    petbase = json.loads((bindata / "PETBASE_CONF.json").read_text(encoding="utf-8"))["RocoDataRows"]
    level_skill = json.loads((bindata / "LEVEL_SKILL_CONF.json").read_text(encoding="utf-8"))["RocoDataRows"]

    conn = sqlite3.connect(args.db)
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()

    # 图鉴形态 → 学习面 conf → 技能 id 集合
    confs = set()
    for row in cur.execute("SELECT game_pet_id FROM pet_forms WHERE game_pet_id IS NOT NULL"):
        pdata = petbase.get(str(row["game_pet_id"])) or {}
        conf = pdata.get("level_skill_conf_id")
        if conf is not None:
            confs.add(str(conf))
    learning_ids: set[str] = set()
    for conf in confs:
        for sk in (level_skill.get(conf) or {}).get("machine_skill_group", []) or []:
            if isinstance(sk, dict) and sk.get("machine_skill_id"):
                learning_ids.add(str(sk["machine_skill_id"]))

    all_skills, _ = imp.load_bindata_skills(bindata, logger)
    have = {str(r[0]) for r in cur.execute("SELECT game_skill_id FROM skills")}
    missing = [s for s in all_skills if str(s["game_skill_id"]) in learning_ids and str(s["game_skill_id"]) not in have]
    missing.sort(key=lambda s: s["game_skill_id"])

    print(f"学习面引用技能 {len(learning_ids)} 个；dev 库现 {len(have)} 条；待补 {len(missing)} 条")
    for s in missing[:30]:
        print(f"  + {s['game_skill_id']} {s.get('name')}")
    if len(missing) > 30:
        print(f"  ... 另 {len(missing) - 30} 条")

    if args.dry_run:
        print("[dry-run] 未写入")
        return 0
    if not missing:
        print("无缺失，跳过")
        return 0

    try:
        conn.execute("BEGIN")
        inserted = imp.write_skills(conn, missing, logger)
        conn.commit()
    except Exception as exc:  # noqa: BLE001
        conn.execute("ROLLBACK")
        print(f"写入失败已回滚: {exc}", file=sys.stderr)
        return 1
    finally:
        conn.close()
    print(f"已补 {inserted} 条技能到 dev 库")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
