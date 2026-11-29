#!/usr/bin/env python3
"""
回填 skills.power_type 字段
==========================

用途：
  修复 P0-1 断裂点 — import_bindata_v37.py 此前从未设置 power_type 字段，
  导致 DB 中全部 1098 条技能的 power_type 为 NULL。

  本脚本通过 UPDATE 直接回填现有 DB，无需全量重新导入 BinData。

回填规则（与 import_bindata_v37.py 修复后的逻辑一致）：
  - power_value IS NOT NULL → power_type = 'fixed'（固定威力攻击技能）
  - power_value IS NULL     → power_type = NULL（无威力，防御/状态技能，保持 NULL）

安全保证：
  - 单事务执行，异常自动 ROLLBACK
  - 仅修改 power_type 字段，不触碰其他字段
  - 修改前输出统计，修改后输出验证

运行：python tools/fix_power_type.py [--dry-run]
"""

from __future__ import annotations

import argparse
import sqlite3
import sys
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DB_PATH = PROJECT_ROOT / ".dev_data" / "loy_showdown.sqlite"


def main():
    parser = argparse.ArgumentParser(description='回填 skills.power_type 字段')
    parser.add_argument('--db', type=Path, default=DB_PATH, help='SQLite DB 路径')
    parser.add_argument('--dry-run', action='store_true', help='仅预览，不实际修改')
    args = parser.parse_args()

    print(f"DB: {args.db}")
    print(f"模式: {'dry-run（预览）' if args.dry_run else '实际修改'}")

    if not args.db.exists():
        print(f"ERROR: DB 不存在: {args.db}")
        sys.exit(1)

    conn = sqlite3.connect(str(args.db))
    conn.row_factory = sqlite3.Row

    # 1. 修改前统计
    print("\n" + "=" * 60)
    print("修改前统计")
    print("=" * 60)
    cur = conn.execute("""
        SELECT
            COUNT(*) as total,
            SUM(CASE WHEN power_type IS NOT NULL THEN 1 ELSE 0 END) as has_power_type,
            SUM(CASE WHEN power_type IS NULL THEN 1 ELSE 0 END) as null_power_type,
            SUM(CASE WHEN power_value IS NOT NULL THEN 1 ELSE 0 END) as has_power_value,
            SUM(CASE WHEN power_value IS NULL THEN 1 ELSE 0 END) as null_power_value
        FROM skills
    """)
    r = cur.fetchone()
    print(f"  总技能数: {r['total']}")
    print(f"  power_type 有值: {r['has_power_type']}")
    print(f"  power_type NULL: {r['null_power_type']}")
    print(f"  power_value 有值: {r['has_power_value']}")
    print(f"  power_value NULL: {r['null_power_value']}")

    # 分类统计
    cur = conn.execute("""
        SELECT category, usage,
               COUNT(*) as cnt,
               SUM(CASE WHEN power_value IS NOT NULL THEN 1 ELSE 0 END) as has_power
        FROM skills
        GROUP BY category, usage
        ORDER BY cnt DESC
    """)
    print("\n  按分类统计:")
    for r in cur.fetchall():
        print(f"    category={r['category']}, usage={r['usage']}: "
              f"total={r['cnt']}, has_power={r['has_power']}")

    if args.dry_run:
        # 预览将要修改的记录
        print("\n" + "=" * 60)
        print("预览：将要 UPDATE 的记录（前10条）")
        print("=" * 60)
        cur = conn.execute("""
            SELECT game_skill_id, name, category, power_type, power_value
            FROM skills
            WHERE power_value IS NOT NULL AND power_type IS NULL
            LIMIT 10
        """)
        for r in cur.fetchall():
            print(f"  id={r['game_skill_id']} name={r['name']} "
                  f"cat={r['category']} power_type={r['power_type']} → 'fixed' "
                  f"power_value={r['power_value']}")

        # 统计将受影响的记录数
        cur = conn.execute("""
            SELECT COUNT(*) as cnt
            FROM skills
            WHERE power_value IS NOT NULL AND power_type IS NULL
        """)
        affected = cur.fetchone()['cnt']
        print(f"\n  将 UPDATE {affected} 条记录: power_type NULL → 'fixed'")
        print("  （dry-run 模式，不实际修改）")
        conn.close()
        return

    # 2. 执行回填
    print("\n" + "=" * 60)
    print("执行回填...")
    print("=" * 60)

    try:
        conn.execute("BEGIN")

        # 回填：power_value 非空 → power_type = 'fixed'
        cur = conn.execute("""
            UPDATE skills
            SET power_type = 'fixed'
            WHERE power_value IS NOT NULL AND power_type IS NULL
        """)
        updated_to_fixed = cur.rowcount
        print(f"  power_type NULL → 'fixed': {updated_to_fixed} 条")

        # power_value 为空 → power_type 保持 NULL（无需 UPDATE）
        # 但确保不会有 power_type 有值而 power_value 为空的情况
        cur = conn.execute("""
            UPDATE skills
            SET power_type = NULL
            WHERE power_value IS NULL AND power_type IS NOT NULL
        """)
        updated_to_null = cur.rowcount
        print(f"  power_type 有值 → NULL: {updated_to_null} 条")

        conn.commit()
        print(f"\n  ✓ 事务已提交，共修改 {updated_to_fixed + updated_to_null} 条记录")

    except Exception as e:
        conn.rollback()
        print(f"\n  ✗ 事务失败，已回滚: {e}")
        conn.close()
        sys.exit(1)

    # 3. 修改后验证
    print("\n" + "=" * 60)
    print("修改后验证")
    print("=" * 60)
    cur = conn.execute("""
        SELECT
            COUNT(*) as total,
            SUM(CASE WHEN power_type IS NOT NULL THEN 1 ELSE 0 END) as has_power_type,
            SUM(CASE WHEN power_type IS NULL THEN 1 ELSE 0 END) as null_power_type,
            SUM(CASE WHEN power_type = 'fixed' THEN 1 ELSE 0 END) as fixed_count,
            SUM(CASE WHEN power_value IS NOT NULL AND power_type = 'fixed' THEN 1 ELSE 0 END) as consistent_fixed,
            SUM(CASE WHEN power_value IS NULL AND power_type IS NULL THEN 1 ELSE 0 END) as consistent_null
        FROM skills
    """)
    r = cur.fetchone()
    print(f"  总技能数: {r['total']}")
    print(f"  power_type 有值: {r['has_power_type']}")
    print(f"  power_type NULL: {r['null_power_type']}")
    print(f"  power_type='fixed': {r['fixed_count']}")
    print(f"  一致性检查:")
    print(f"    power_value非空 & power_type='fixed': {r['consistent_fixed']}")
    print(f"    power_value为空 & power_type=NULL: {r['consistent_null']}")

    # 检查是否有不一致的记录
    cur = conn.execute("""
        SELECT COUNT(*) as cnt
        FROM skills
        WHERE (power_value IS NOT NULL AND power_type IS NULL)
           OR (power_value IS NULL AND power_type IS NOT NULL)
    """)
    inconsistent = cur.fetchone()['cnt']
    if inconsistent == 0:
        print(f"  ✓ 无不一致记录，回填成功")
    else:
        print(f"  ✗ 仍有 {inconsistent} 条不一致记录")

    conn.close()
    print("\n完成。")


if __name__ == '__main__':
    main()
