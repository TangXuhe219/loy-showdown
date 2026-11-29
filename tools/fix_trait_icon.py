#!/usr/bin/env python3
"""
回填 traits.icon_id
==================

用途：
  本地 assets/images/icons/traits/ 目录已有 190 个特性图标文件（trait_{拼音}.webp），
  但 DB 中 traits.icon_id 全部为 NULL。本脚本通过中文→拼音映射回填。

  根因：merge_bwiki_v37.py 第923行硬编码 icon_id = NULL，
  且后续无回填步骤将本地文件路径写入 DB。

映射规则（与 bwiki_common.normalize_pinyin 一致）：
  trait_name → 拼音 → trait_{拼音}.webp

  示例：
    安可 → trait_anke.webp
    暗流 → trait_anliu.webp
    半修米果铃 → trait_banxiumiguoling.webp

安全保证：
  - 单事务执行，异常自动 ROLLBACK
  - 仅修改 icon_id 字段，不触碰其他字段

运行：python tools/fix_trait_icon.py [--dry-run]
"""

from __future__ import annotations

import argparse
import os
import sqlite3
import sys
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DB_PATH = PROJECT_ROOT / ".dev_data" / "loy_showdown.sqlite"
TRAITS_ICON_DIR = PROJECT_ROOT / "assets" / "images" / "icons" / "traits"

sys.path.insert(0, str(PROJECT_ROOT / "tools"))
try:
    from bwiki_common import normalize_pinyin
except ImportError:
    print("ERROR: 无法导入 bwiki_common.normalize_pinyin")
    sys.exit(1)


def main():
    parser = argparse.ArgumentParser(description='回填 traits.icon_id')
    parser.add_argument('--db', type=Path, default=DB_PATH, help='SQLite DB 路径')
    parser.add_argument('--dry-run', action='store_true', help='仅预览，不实际修改')
    args = parser.parse_args()

    print(f"DB: {args.db}")
    print(f"特性图标目录: {TRAITS_ICON_DIR}")
    print(f"模式: {'dry-run（预览）' if args.dry_run else '实际修改'}")

    if not args.db.exists():
        print(f"ERROR: DB 不存在: {args.db}")
        sys.exit(1)
    if not TRAITS_ICON_DIR.exists():
        print(f"ERROR: 特性图标目录不存在: {TRAITS_ICON_DIR}")
        sys.exit(1)

    # 1. 扫描本地特性图标文件
    print("\n" + "=" * 60)
    print("1. 扫描本地特性图标文件")
    print("=" * 60)

    icon_files: dict[str, str] = {}  # pinyin → filename
    for f in os.listdir(TRAITS_ICON_DIR):
        if f.startswith('trait_') and (f.endswith('.webp') or f.endswith('.png')):
            # 去除 trait_ 前缀和扩展名
            name = f[6:]  # 去除 "trait_"
            name = os.path.splitext(name)[0]  # 去除扩展名
            icon_files[name] = f

    print(f"  特性图标文件: {len(icon_files)} 个")

    # 2. 查询 DB 中的特性
    conn = sqlite3.connect(str(args.db))
    conn.row_factory = sqlite3.Row

    cur = conn.execute("SELECT trait_id, trait_uid, trait_name, icon_id FROM traits ORDER BY trait_id")
    traits = cur.fetchall()
    print(f"  DB 特性数: {len(traits)}")

    # 3. 匹配并回填
    print("\n" + "=" * 60)
    print("2. 匹配特性图标")
    print("=" * 60)

    matched = 0
    no_match = 0
    no_match_samples = []
    updates: list[tuple[str, int]] = []  # (icon_id_path, trait_id)

    for trait in traits:
        trait_name = trait['trait_name']
        trait_id = trait['trait_id']

        # 转拼音
        pinyin = normalize_pinyin(trait_name)

        if pinyin in icon_files:
            icon_path = f"assets/images/icons/traits/{icon_files[pinyin]}"
            updates.append((icon_path, trait_id))
            matched += 1
        else:
            no_match += 1
            if len(no_match_samples) < 15:
                no_match_samples.append(f"trait_id={trait_id} name={trait_name} pinyin={pinyin}")

    print(f"  匹配: {matched}/{len(traits)}")
    print(f"  未匹配: {no_match}")
    if no_match_samples:
        print(f"  未匹配样本:")
        for s in no_match_samples:
            print(f"    {s}")

    # 4. 执行更新
    if not args.dry_run:
        print("\n" + "=" * 60)
        print("3. 执行回填")
        print("=" * 60)
        try:
            conn.execute("BEGIN")
            updated = 0
            for icon_path, trait_id in updates:
                conn.execute("""
                    UPDATE traits SET icon_id = ? WHERE trait_id = ?
                """, (icon_path, trait_id))
                updated += 1
            conn.commit()
            print(f"  ✓ 已更新 {updated} 条记录")
        except Exception as e:
            conn.rollback()
            print(f"  ✗ 事务失败，已回滚: {e}")
            conn.close()
            sys.exit(1)
    else:
        print("\n  （dry-run 模式，不实际修改）")

    # 5. 验证
    print("\n" + "=" * 60)
    print("4. 修改后验证")
    print("=" * 60)
    cur = conn.execute("""
        SELECT
            COUNT(*) as total,
            SUM(CASE WHEN icon_id IS NOT NULL AND icon_id != '' THEN 1 ELSE 0 END) as has_icon
        FROM traits
    """)
    r = cur.fetchone()
    print(f"  总特性数: {r['total']}")
    print(f"  icon_id 有值: {r['has_icon']}")
    print(f"  icon_id NULL: {r['total'] - r['has_icon']}")

    conn.close()
    print("\n完成。")


if __name__ == '__main__':
    main()
