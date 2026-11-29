#!/usr/bin/env python3
"""
回填种族值（pak 权威覆盖 DB）
============================

用途：
  P1-5 修复 — 非 лидер 形态的种族值与 pak PETBASE_CONF 不一致时，
  以 pak 为权威覆盖 DB。leader 形态种族值按设计全 0，不处理。

  根因：import_bindata_v37.py 导入时部分形态使用了基础形态的数值，
  或后续 CSV 修改导致数值偏差。pak 为权威数据源（用户确认）。

回填规则：
  - form_type='leader' → 跳过（设计上种族值全 0）
  - form_type IN ('default', 'variant') → 用 pak PETBASE_CONF 值覆盖
  - 仅覆盖 6 个种族值字段，不触碰其他字段

安全保证：
  - 单事务执行，异常自动 ROLLBACK
  - 仅修改 hp/attack/magic_attack/defense/magic_defense/speed
  - 修改前输出差异统计

运行：python tools/fix_stats_from_pak.py [--dry-run]
"""

from __future__ import annotations

import argparse
import json
import sqlite3
import sys
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DB_PATH = PROJECT_ROOT / ".dev_data" / "loy_showdown.sqlite"
PAK_PETBASE = PROJECT_ROOT / "temp_references" / "github_references" / "pak-public-kit" / "output" / "data" / "BinData" / "PETBASE_CONF.json"

# 种族值字段映射（DB列名 → pak字段名）
STAT_FIELDS = [
    ('hp', 'hp_max_race'),
    ('attack', 'phy_attack_race'),
    ('magic_attack', 'spe_attack_race'),
    ('defense', 'phy_defence_race'),
    ('magic_defense', 'spe_defence_race'),
    ('speed', 'speed_race'),
]


def main():
    parser = argparse.ArgumentParser(description='回填种族值（pak 权威覆盖 DB）')
    parser.add_argument('--db', type=Path, default=DB_PATH, help='SQLite DB 路径')
    parser.add_argument('--dry-run', action='store_true', help='仅预览，不实际修改')
    args = parser.parse_args()

    print(f"DB: {args.db}")
    print(f"PAK: {PAK_PETBASE}")
    print(f"模式: {'dry-run（预览）' if args.dry_run else '实际修改'}")

    # 1. 加载 pak PETBASE_CONF
    with open(PAK_PETBASE, 'r', encoding='utf-8') as f:
        data = json.load(f)
    pak_rows = data.get("RocoDataRows", data) if isinstance(data, dict) else data
    pak_idx: dict[int, dict] = {}
    for pid, pdata in pak_rows.items():
        try:
            pno = int(pdata.get('pictorial_book_id', 0))
            if pno > 0:
                pak_idx[pno] = pdata
        except (ValueError, TypeError):
            continue
    print(f"  pak PETBASE_CONF: {len(pak_idx)} 条")

    # 2. 查询 DB
    conn = sqlite3.connect(str(args.db))
    conn.row_factory = sqlite3.Row
    cur = conn.execute("""
        SELECT pf.form_uid, pf.pokedex_no, pf.pet_name, pf.form_name, pf.form_type,
               pf.hp, pf.attack, pf.magic_attack, pf.defense, pf.magic_defense, pf.speed
        FROM pet_forms pf
        INNER JOIN pet_form_manual_overrides mo ON pf.form_uid = mo.form_uid
        WHERE mo.is_used = 1
        ORDER BY pf.pokedex_no
    """)
    forms = cur.fetchall()
    print(f"  DB 形态数: {len(forms)}")

    # 3. 比对并收集更新
    updates: list[tuple] = []  # (hp, attack, magic_attack, defense, magic_defense, speed, form_uid)
    diff_count = 0
    skipped_leader = 0
    skipped_no_pak = 0

    for form in forms:
        form_type = form['form_type']
        pokedex_no = form['pokedex_no']

        # 跳过 leader 形态（设计上种族值全 0）
        if form_type == 'leader':
            skipped_leader += 1
            continue

        pak_pet = pak_idx.get(pokedex_no)
        if not pak_pet:
            skipped_no_pak += 1
            continue

        # 检查是否有差异
        has_diff = False
        new_values = {}
        for db_field, pak_field in STAT_FIELDS:
            db_val = form[db_field]
            pak_val = pak_pet.get(pak_field)
            if db_val is not None and pak_val is not None:
                try:
                    if int(db_val) != int(pak_val):
                        has_diff = True
                    new_values[db_field] = int(pak_val)
                except (ValueError, TypeError):
                    new_values[db_field] = db_val
            else:
                new_values[db_field] = db_val

        if has_diff:
            updates.append((
                new_values['hp'], new_values['attack'], new_values['magic_attack'],
                new_values['defense'], new_values['magic_defense'], new_values['speed'],
                form['form_uid']
            ))
            diff_count += 1

    print(f"\n  跳过 leader 形态: {skipped_leader}")
    print(f"  跳过无 pak 数据: {skipped_no_pak}")
    print(f"  有差异需更新: {diff_count}")

    # 4. 执行更新
    if not args.dry_run and updates:
        print("\n" + "=" * 60)
        print("执行回填...")
        print("=" * 60)
        try:
            conn.execute("BEGIN")
            for u in updates:
                conn.execute("""
                    UPDATE pet_forms
                    SET hp = ?, attack = ?, magic_attack = ?,
                        defense = ?, magic_defense = ?, speed = ?
                    WHERE form_uid = ?
                """, u)
            conn.commit()
            print(f"  ✓ 已更新 {len(updates)} 条记录")
        except Exception as e:
            conn.rollback()
            print(f"  ✗ 事务失败，已回滚: {e}")
            conn.close()
            sys.exit(1)
    elif args.dry_run:
        print("\n  （dry-run 模式，不实际修改）")

    # 5. 验证
    print("\n" + "=" * 60)
    print("修改后验证")
    print("=" * 60)
    # 重新查询统计
    cur = conn.execute("""
        SELECT
            COUNT(*) as total,
            SUM(CASE WHEN form_type = 'leader' THEN 1 ELSE 0 END) as leader_count,
            SUM(CASE WHEN form_type != 'leader' AND hp = 0 AND attack = 0 THEN 1 ELSE 0 END) as zero_stats
        FROM pet_forms pf
        INNER JOIN pet_form_manual_overrides mo ON pf.form_uid = mo.form_uid
        WHERE mo.is_used = 1
    """)
    r = cur.fetchone()
    print(f"  总形态: {r['total']}")
    print(f"  leader 形态: {r['leader_count']}")
    print(f"  非 leader 但种族值全0: {r['zero_stats']}")

    conn.close()
    print("\n完成。")


if __name__ == '__main__':
    main()
