#!/usr/bin/env python3
"""
回填权威开发库 pet_forms 特性字段（trait_uid / trait_name）。

背景（2026-09-15，S4 批次 #443-466 导出链断层修复）：
    特性回填历史脚本只落在了 assets/seed_data/seed.db 侧，权威开发库
    .dev_data/loy_showdown.sqlite 的 pet_forms.trait_uid/trait_name 存在空值，
    导致 export_db_to_packet_v37.py 导出的 active_pack（及 Web public/data）
    中新精灵 trait=None。

数据源与方向：
    以 assets/seed_data/seed.db 为源（已与 Bwiki 线上实页核验 12/12 一致，
    见会话记录），按 form_uid 精确匹配回填 dev 库，禁止按 pokedex_no 模糊匹配
    （同图鉴号多形态特性不同，如 #20 岚鸟=顺风 / 霜翼领主=破空）。

红线声明：
    仅更新 pet_forms.trait_uid / trait_name 两列，不触碰红线字段
    （pokedex_no / pet_name / form_name / primary_type / secondary_type）。
    dev 库与 seed.db 中 seed 侧缺失的行不动（只修 NULL/不一致，不删行）。

使用方法：
    python tools/backfill_dev_trait_from_seed.py             # 执行回填
    python tools/backfill_dev_trait_from_seed.py --check     # 仅报告差异不写入

安全机制：
    - 写入前自动备份 dev 库到 .dev_data/backups/（带时间戳）
    - 单事务执行，异常自动 ROLLBACK
"""

import argparse
import shutil
import sqlite3
import sys
from datetime import datetime
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DEV_DB = PROJECT_ROOT / '.dev_data' / 'loy_showdown.sqlite'
SEED_DB = PROJECT_ROOT / 'assets' / 'seed_data' / 'seed.db'
BACKUP_DIR = PROJECT_ROOT / '.dev_data' / 'backups'


def load_seed_trait_map(conn):
    """seed.db 的 form_uid -> (trait_uid, trait_name) 映射（跳过 seed 侧本身为空的行）。"""
    rows = conn.execute(
        'SELECT form_uid, trait_uid, trait_name FROM pet_forms'
    ).fetchall()
    mapping = {}
    skipped = 0
    for form_uid, trait_uid, trait_name in rows:
        if not trait_name:
            skipped += 1
            continue
        mapping[form_uid] = (trait_uid, trait_name)
    return mapping, skipped


def main():
    parser = argparse.ArgumentParser(description='回填 dev 库 pet_forms 特性字段')
    parser.add_argument('--check', action='store_true', help='仅报告差异，不写入')
    args = parser.parse_args()

    if not DEV_DB.exists():
        print(f'❌ 未找到权威开发库: {DEV_DB}')
        return 1
    if not SEED_DB.exists():
        print(f'❌ 未找到种子库: {SEED_DB}')
        return 1

    seed_con = sqlite3.connect(SEED_DB)
    trait_map, seed_skipped = load_seed_trait_map(seed_con)
    seed_con.close()
    print(f'seed.db 可用特性映射: {len(trait_map)} 条（seed 侧空值跳过 {seed_skipped} 条）')

    dev_con = sqlite3.connect(DEV_DB)
    dev_rows = dev_con.execute(
        'SELECT form_uid, trait_uid, trait_name FROM pet_forms'
    ).fetchall()
    print(f'dev 库 pet_forms: {len(dev_rows)} 条')

    to_fill, to_fix, missing_in_seed = [], [], []
    for form_uid, trait_uid, trait_name in dev_rows:
        if form_uid not in trait_map:
            missing_in_seed.append(form_uid)
            continue
        seed_uid, seed_name = trait_map[form_uid]
        if not trait_name:
            to_fill.append((form_uid, seed_uid, seed_name))
        elif trait_name != seed_name or (trait_uid or '') != (seed_uid or ''):
            to_fix.append((form_uid, trait_uid, trait_name, seed_uid, seed_name))

    print()
    print(f'待回填（trait_name 为空）: {len(to_fill)} 条')
    print(f'待修正（与 seed 不一致） : {len(to_fix)} 条')
    print(f'seed 侧也无特性，保持不动: {len(missing_in_seed)} 条')
    if to_fix:
        for form_uid, old_uid, old_name, new_uid, new_name in to_fix[:10]:
            print(f'  不一致示例: {form_uid} {old_name}({old_uid}) -> {new_name}({new_uid})')

    if args.check or (not to_fill and not to_fix):
        print()
        print('✅ check 完成' if args.check else '✅ dev 库特性字段已与 seed 一致，无需回填')
        dev_con.close()
        return 0

    # 备份
    BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    backup_path = BACKUP_DIR / (
        f'loy_showdown.pre_trait_backfill_{datetime.now().strftime("%Y%m%d_%H%M%S")}.sqlite'
    )
    shutil.copy2(DEV_DB, backup_path)
    print(f'\n已备份 dev 库 -> {backup_path.name}')

    # 单事务回填
    try:
        cur = dev_con.cursor()
        for form_uid, seed_uid, seed_name in to_fill:
            cur.execute(
                'UPDATE pet_forms SET trait_uid = ?, trait_name = ? WHERE form_uid = ?',
                (seed_uid, seed_name, form_uid),
            )
        for form_uid, _old_uid, _old_name, seed_uid, seed_name in to_fix:
            cur.execute(
                'UPDATE pet_forms SET trait_uid = ?, trait_name = ? WHERE form_uid = ?',
                (seed_uid, seed_name, form_uid),
            )
        dev_con.commit()
    except Exception as e:
        dev_con.rollback()
        print(f'❌ 回填失败已回滚: {e}')
        dev_con.close()
        return 1

    # 复核
    remain = dev_con.execute(
        "SELECT count(*) FROM pet_forms WHERE trait_name IS NULL OR trait_name = ''"
    ).fetchone()[0]
    dev_con.close()
    print()
    print(f'✅ 回填完成: 填空 {len(to_fill)} 条 + 修正 {len(to_fix)} 条；'
          f'dev 库剩余 trait_name 为空 {remain} 条（应为 seed 侧同样为空的行）')
    return 0


if __name__ == '__main__':
    sys.exit(main())
