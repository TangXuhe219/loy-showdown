#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""特性身份 id 化迁移（ADR-262 P0 · 2026-11-03）。

背景：`traits.name` 有 UNIQUE 约束、`pet_forms` 只存 `trait_name` ⇒ 同名不同效果的特性
无法区分（实证：滴溜豚「游戏的本质」1~6 点 vs 滴廿豚 1~20 点，种子库被合并成一份）。

本脚本（幂等，可重复运行）：
1. 重建 `traits` 表：去掉 `name` 的 UNIQUE，新增 `id_source TEXT DEFAULT 'game'`；
2. `pet_forms` 新增 `trait_uid TEXT`，并按 `trait_name` 回填；
3. 拆分「游戏的本质」：保留 300083（1~6，滴溜豚）+ 派生行（1~20，滴廿豚）。

安全：每条 SQL 均为 execute() 内联字面量，数据值一律 `?` 参数绑定。
用法：
    python tools/migrate_trait_identity.py [--dry-run]
"""
from __future__ import annotations

import argparse
import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DB = ROOT / "assets" / "seed_data" / "seed_rust.db"

# ── 同名不同效果的已知拆分行（真值 id 未知 → derived，登记数据债）──────────
SPLITS = [
    {
        "trait_name": "游戏的本质",
        "keep_id": 300083,          # 现有行：1~6（滴溜豚）
        "new_pet": "滴廿豚",
        "new_id": 300083001,        # 派生占位 id（真值未知，见数据债台账）
        "new_uid": "derived_youxidebenzhi_diniantun",
        "new_desc": "入场时随机获得1~20点，在场时双方根据点数获得不同效果。",
        "evidence": "Bwiki trait key dc5g_cde402e5e70b3f（滴廿豚）≠ dc5g_b94c4ce38083a1（滴溜豚）",
        # 二阶 1~20 点效果表（ADR-303 · 2026-11-07 用户转交社区实测表，图 2 原文；
        # 社区二手口径，收敛路径见 DBT-DATA-072。文本剔除测试者署名，溯源留台账）。
        # 随拆分行幂等写入 seed_rust.trait_effects（dev 库无派生行，FK 口径不写孤儿）。
        "effect_rows": [
            (1, "1大失败", "回合结束自己减20%血2能量，对手回10%血1能量", ["other"]),
            (2, "2普通", "技能威力+20", ["buff"]),
            (3, "3火", "行动后6灼烧", ["debuff"]),
            (4, "4水", "技能能耗-1", ["buff"]),
            (5, "5地", "连击-2", ["other"]),
            (6, "6冰", "回合结束2冻结", ["debuff"]),
            (7, "7毒", "行动后2毒", ["debuff"]),
            (8, "8翼", "连击+2", ["buff"]),
            (9, "9萌", "双攻-50%", ["other"]),
            (10, "10幽", "回合结束失去2能量", ["other"]),
            (11, "11草", "回合结束回10%血", ["buff"]),
            (12, "12武", "物攻+50%", ["buff"]),
            (13, "13光", "魔攻+50%", ["buff"]),
            (14, "14虫", "物防-80%", ["other"]),
            (15, "15龙", "魔防-80%", ["other"]),
            (16, "16电", "速度+50", ["buff"]),
            (17, "17恶", "吸血+50%", ["buff"]),
            (18, "18机械", "双防+50%", ["buff"]),
            (19, "19幻", "回合结束2层星陨", ["mark"]),
            (20, "20大成功", "回合结束回复自己20%血2能量，对手扣10%血1能量", ["buff"]),
        ],
    },
]


def get_columns(cur: sqlite3.Cursor, which: str) -> set[str]:
    """读取表列名。which 只接受两个固定值，SQL 为字面量分支。"""
    if which == "traits":
        rows = cur.execute("PRAGMA table_info(traits)").fetchall()
    elif which == "pet_forms":
        rows = cur.execute("PRAGMA table_info(pet_forms)").fetchall()
    else:
        raise ValueError(f"unsupported table: {which}")
    return {r[1] for r in rows}


def main() -> int:
    try:
        sys.stdout.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
    except Exception:
        pass
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    if not DB.exists():
        print(f"[fail] 种子库不存在：{DB}")
        return 1

    con = sqlite3.connect(DB)
    con.row_factory = sqlite3.Row
    cur = con.cursor()

    ddl_row = cur.execute(
        "SELECT sql FROM sqlite_master WHERE name = 'traits'"
    ).fetchone()
    if ddl_row is None:
        print("[fail] traits 表不存在")
        return 1
    has_unique = "UNIQUE" in (ddl_row[0] or "").upper()
    has_source = "id_source" in get_columns(cur, "traits")
    has_uid_col = "trait_uid" in get_columns(cur, "pet_forms")

    print(f"traits.name UNIQUE：{'仍存在 → 需重建' if has_unique else '已去除'}")
    print(f"traits.id_source：{'已存在' if has_source else '缺失 → 需新增'}")
    print(f"pet_forms.trait_uid：{'已存在' if has_uid_col else '缺失 → 需新增'}")

    if args.dry_run:
        print("\n[dry-run] 将执行：")
        if has_unique or not has_source:
            print("  - 重建 traits 表（去 name UNIQUE，加 id_source）")
        if not has_uid_col:
            print("  - ALTER pet_forms ADD COLUMN trait_uid")
        for s in SPLITS:
            print(f"  - 拆分「{s['trait_name']}」→ {s['new_pet']} 独立行 id={s['new_id']}")
        con.close()
        return 0

    if has_unique or not has_source:
        cur.execute("ALTER TABLE traits RENAME TO traits_old")
        cur.execute(
            "CREATE TABLE traits ("
            "id INTEGER PRIMARY KEY,"
            "name TEXT NOT NULL,"
            "description TEXT DEFAULT '',"
            "is_permanent INTEGER DEFAULT 0,"
            "is_leader_trait INTEGER DEFAULT 0,"
            "initial_energy INTEGER,"
            "energy_cap INTEGER,"
            "initial_hp_percent REAL,"
            "trait_uid TEXT,"
            "is_effect_container INTEGER DEFAULT 0,"
            "icon_id TEXT DEFAULT '',"
            "id_source TEXT DEFAULT 'game')"
        )
        cur.execute(
            "INSERT INTO traits (id, name, description, is_permanent, is_leader_trait,"
            " initial_energy, energy_cap, initial_hp_percent, trait_uid,"
            " is_effect_container, icon_id, id_source)"
            " SELECT id, name, description, is_permanent, is_leader_trait,"
            " initial_energy, energy_cap, initial_hp_percent, trait_uid,"
            " is_effect_container, icon_id, 'game' FROM traits_old"
        )
        cur.execute("DROP TABLE traits_old")
        cur.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_traits_uid ON traits(trait_uid)")
        cur.execute("CREATE INDEX IF NOT EXISTS idx_traits_name ON traits(name)")
        print("[ok] traits 表已重建（name 不再唯一，id_source 默认 game）")

    if not has_uid_col:
        cur.execute("ALTER TABLE pet_forms ADD COLUMN trait_uid TEXT")
        print("[ok] pet_forms.trait_uid 列已新增")

    # pet_forms.trait_uid 由 migrate_v69_to_rust.py 从源库真值透传（源库 660/660 已绑）；
    # 此处仅对「源库未绑 / 源库绑错」的行做兜底与修正，不再盲目按名回填（按名是近似）。
    cur.execute(
        "UPDATE pet_forms SET trait_uid = ("
        "SELECT t.trait_uid FROM traits t WHERE t.name = pet_forms.trait_name LIMIT 1"
        ") WHERE (trait_uid IS NULL OR trait_uid = '') "
        "AND trait_name IS NOT NULL AND trait_name <> ''"
    )
    print(f"[ok] pet_forms.trait_uid 空值按名兜底 {cur.rowcount} 行（源库已绑的行不覆盖）")

    # 悬空修复（2026-11-03 闸抓出）：源库 pet_forms.trait_uid 有 113 行指向 traits 表里
    # 不存在的 uid（uid 体系新旧错位，如「化茧」），按名重绑到 traits 的真 uid。
    cur.execute(
        "UPDATE pet_forms SET trait_uid = ("
        "SELECT t.trait_uid FROM traits t WHERE t.name = pet_forms.trait_name LIMIT 1"
        ") WHERE trait_uid IS NOT NULL AND trait_uid <> '' "
        "AND NOT EXISTS (SELECT 1 FROM traits t2 WHERE t2.trait_uid = pet_forms.trait_uid) "
        "AND trait_name IS NOT NULL AND trait_name <> ''"
    )
    print(f"[ok] 悬空 trait_uid 按名重绑 {cur.rowcount} 行（源库 uid 体系错位）")

    for s in SPLITS:
        keep = cur.execute("SELECT * FROM traits WHERE id = ?", (s["keep_id"],)).fetchone()
        if keep is None:
            print(f"[warn] 保留行 id={s['keep_id']} 不存在，跳过拆分")
            continue
        exists = cur.execute(
            "SELECT count(*) FROM traits WHERE trait_uid = ?", (s["new_uid"],)
        ).fetchone()[0]
        if exists:
            print(f"[skip] 派生行已存在（uid={s['new_uid']}）")
        else:
            cur.execute(
                "INSERT INTO traits (id, name, description, is_permanent, is_leader_trait,"
                " initial_energy, energy_cap, initial_hp_percent, trait_uid,"
                " is_effect_container, icon_id, id_source)"
                " VALUES (?,?,?,?,?,?,?,?,?,?,?,'derived')",
                (
                    s["new_id"], keep["name"], s["new_desc"],
                    keep["is_permanent"], keep["is_leader_trait"],
                    keep["initial_energy"], keep["energy_cap"], keep["initial_hp_percent"],
                    s["new_uid"], keep["is_effect_container"], keep["icon_id"],
                ),
            )
            print(f"[ok] 新增派生行 id={s['new_id']} uid={s['new_uid']}")
            print(f"     依据：{s['evidence']}")
        cur.execute(
            "UPDATE pet_forms SET trait_uid = ? WHERE pet_name = ? AND trait_name = ?",
            (s["new_uid"], s["new_pet"], s["trait_name"]),
        )
        print(f"[ok] {s['new_pet']} 的 trait_uid → {s['new_uid']}（{cur.rowcount} 行）")

        # 结构化效果行（ADR-303）：派生特性行的点数→效果对照表随拆分写入
        # trait_effects（表由 migrate_v69_to_rust 建）；幂等按 (uid, index) 跳过。
        effect_rows = s.get("effect_rows")
        if effect_rows:
            has_te = cur.execute(
                "SELECT count(*) FROM sqlite_master WHERE type='table' AND name='trait_effects'"
            ).fetchone()[0]
            if not has_te:
                print("[warn] trait_effects 表不存在，跳过效果行写入")
            else:
                inserted = 0
                for idx, label, text, types in effect_rows:
                    exists_row = cur.execute(
                        "SELECT count(*) FROM trait_effects WHERE trait_uid = ? AND effect_index = ?",
                        (s["new_uid"], idx),
                    ).fetchone()[0]
                    if exists_row:
                        continue
                    cur.execute(
                        "INSERT INTO trait_effects (trait_uid, effect_index, effect_label, effect_text, effect_types)"
                        " VALUES (?, ?, ?, ?, ?)",
                        (s["new_uid"], idx, label, text, str(types).replace("'", '"')),
                    )
                    inserted += 1
                print(f"[ok] 效果行写入 {inserted}/{len(effect_rows)}（uid={s['new_uid']}）")

    con.commit()

    total = cur.execute("SELECT count(*) FROM traits").fetchone()[0]
    derived = cur.execute("SELECT count(*) FROM traits WHERE id_source = 'derived'").fetchone()[0]
    linked = cur.execute("SELECT count(*) FROM pet_forms WHERE trait_uid IS NOT NULL").fetchone()[0]
    forms = cur.execute("SELECT count(*) FROM pet_forms").fetchone()[0]
    print(f"\n结果：traits {total} 行（derived {derived}）；pet_forms {forms} 行，已绑 uid {linked} 行")
    con.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
