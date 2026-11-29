#!/usr/bin/env python3
"""
回填 pet_forms.sprite_url 和 shiny_sprite_url
=============================================

用途：
  本地 assets/sprites/pets/ 目录已有 752 个精灵立绘文件（JL_{拼音}.png 格式），
  但 DB 中 sprite_url 全部为 NULL。本脚本通过中文→拼音映射，将本地文件路径回填到 DB。

  同时处理 _yise 后缀的异色立绘文件 → shiny_sprite_url。

映射规则（与 bwiki_common.normalize_pinyin 一致）：
  - pet_name + form_name → 拼音 → JL_{拼音}.png
  - form_name 非空时：pet_name + form_name 拼接后转拼音
  - _yise 后缀 → shiny_sprite_url

  示例：
    迪莫 → JL_dimo.png
    暗夜绿珠 → JL_anyeluzhu.png
    暗夜绿珠（异色）→ JL_anyeluzhu_yise.png → shiny_sprite_url
    暗影灵面_闭眼的样子 → JL_anyinglingmian_biyandeyangzi.png

安全保证：
  - 单事务执行，异常自动 ROLLBACK
  - 仅修改 sprite_url 和 shiny_sprite_url，不触碰其他字段
  - 使用相对路径（assets/sprites/pets/xxx.png）便于客户端加载

运行：python tools/fix_sprite_url.py [--dry-run]
"""

from __future__ import annotations

import argparse
import os
import sqlite3
import sys
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DB_PATH = PROJECT_ROOT / ".dev_data" / "loy_showdown.sqlite"
SPRITES_DIR = PROJECT_ROOT / "assets" / "sprites" / "pets"

# 将 bwiki_common.py 加入 sys.path
sys.path.insert(0, str(PROJECT_ROOT / "tools"))
try:
    from bwiki_common import normalize_pinyin
except ImportError:
    print("ERROR: 无法导入 bwiki_common.normalize_pinyin")
    print("       请确保 pypinyin 已安装: pip install pypinyin")
    sys.exit(1)


def main():
    parser = argparse.ArgumentParser(description='回填 pet_forms.sprite_url')
    parser.add_argument('--db', type=Path, default=DB_PATH, help='SQLite DB 路径')
    parser.add_argument('--dry-run', action='store_true', help='仅预览，不实际修改')
    args = parser.parse_args()

    print(f"DB: {args.db}")
    print(f"立绘目录: {SPRITES_DIR}")
    print(f"模式: {'dry-run（预览）' if args.dry_run else '实际修改'}")

    if not args.db.exists():
        print(f"ERROR: DB 不存在: {args.db}")
        sys.exit(1)
    if not SPRITES_DIR.exists():
        print(f"ERROR: 立绘目录不存在: {SPRITES_DIR}")
        sys.exit(1)

    # 1. 扫描本地立绘文件，构建拼音→文件名映射
    print("\n" + "=" * 60)
    print("1. 扫描本地立绘文件")
    print("=" * 60)

    sprite_files: dict[str, str] = {}  # pinyin → filename
    shiny_files: dict[str, str] = {}   # pinyin → filename
    for f in os.listdir(SPRITES_DIR):
        if not f.startswith('JL_') or not f.endswith('.png'):
            continue
        # 去除 JL_ 前缀和 .png 后缀
        name = f[3:-4]
        if name.endswith('_yise'):
            base_name = name[:-5]
            shiny_files[base_name] = f
        else:
            sprite_files[name] = f

    print(f"  普通立绘: {len(sprite_files)} 个")
    print(f"  异色立绘: {len(shiny_files)} 个")

    # 2. 查询 DB 中的精灵形态
    conn = sqlite3.connect(str(args.db))
    conn.row_factory = sqlite3.Row

    cur = conn.execute("""
        SELECT pf.form_uid, pf.pokedex_no, pf.pet_name, pf.form_name,
               pf.sprite_url, pf.shiny_sprite_url, pf.has_shiny, mo.is_used
        FROM pet_forms pf
        LEFT JOIN pet_form_manual_overrides mo ON pf.form_uid = mo.form_uid
        WHERE COALESCE(mo.is_used, 1) = 1
        ORDER BY pf.pokedex_no
    """)
    forms = cur.fetchall()
    print(f"\n  DB 形态数: {len(forms)}")

    # 3. 匹配并回填
    print("\n" + "=" * 60)
    print("2. 匹配立绘文件")
    print("=" * 60)

    sprite_matched = 0
    shiny_matched = 0
    no_match = 0
    no_match_samples = []

    updates: list[tuple[str, str, str]] = []  # (form_uid, sprite_url, shiny_sprite_url)

    for form in forms:
        pet_name = form['pet_name']
        form_name = form['form_name'] or ''
        form_uid = form['form_uid']

        # 拼接精灵名 + 形态名，转拼音
        full_name = pet_name + form_name if form_name else pet_name
        pinyin = normalize_pinyin(full_name)

        # 匹配普通立绘
        sprite_url = None
        if pinyin in sprite_files:
            sprite_url = f"assets/sprites/pets/{sprite_files[pinyin]}"
            sprite_matched += 1
        else:
            # 回退：仅用 pet_name 匹配（忽略 form_name）
            pet_pinyin = normalize_pinyin(pet_name)
            if pet_pinyin in sprite_files:
                sprite_url = f"assets/sprites/pets/{sprite_files[pet_pinyin]}"
                sprite_matched += 1
            else:
                no_match += 1
                if len(no_match_samples) < 10:
                    no_match_samples.append(f"#{form['pokedex_no']} {pet_name} [{form_name}] pinyin={pinyin}")

        # 匹配异色立绘
        shiny_url = None
        if form['has_shiny']:
            if pinyin in shiny_files:
                shiny_url = f"assets/sprites/pets/{shiny_files[pinyin]}"
                shiny_matched += 1
            else:
                # 回退：仅用 pet_name 匹配
                pet_pinyin = normalize_pinyin(pet_name)
                if pet_pinyin in shiny_files:
                    shiny_url = f"assets/sprites/pets/{shiny_files[pet_pinyin]}"
                    shiny_matched += 1

        updates.append((form_uid, sprite_url or form['sprite_url'], shiny_url or form['shiny_sprite_url']))

    print(f"  普通立绘匹配: {sprite_matched}/{len(forms)}")
    print(f"  异色立绘匹配: {shiny_matched}/{len(forms)}")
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
            updated_count = 0
            for form_uid, sprite_url, shiny_url in updates:
                if sprite_url is not None or shiny_url is not None:
                    conn.execute("""
                        UPDATE pet_forms
                        SET sprite_url = ?, shiny_sprite_url = ?
                        WHERE form_uid = ?
                    """, (sprite_url, shiny_url, form_uid))
                    updated_count += 1
            conn.commit()
            print(f"  ✓ 已更新 {updated_count} 条记录")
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
            SUM(CASE WHEN sprite_url IS NOT NULL AND sprite_url != '' THEN 1 ELSE 0 END) as has_sprite,
            SUM(CASE WHEN shiny_sprite_url IS NOT NULL AND shiny_sprite_url != '' THEN 1 ELSE 0 END) as has_shiny
        FROM pet_forms pf
        INNER JOIN pet_form_manual_overrides mo ON pf.form_uid = mo.form_uid
        WHERE mo.is_used = 1
    """)
    r = cur.fetchone()
    print(f"  总形态: {r['total']}")
    print(f"  sprite_url 有值: {r['has_sprite']}")
    print(f"  shiny_sprite_url 有值: {r['has_shiny']}")

    conn.close()
    print("\n完成。")


if __name__ == '__main__':
    main()
