#!/usr/bin/env python3
"""
backfill_skill_transmission.py — 按技能描述回补 skills.transmission（数据修复工具）

═══════════════════════════════════════════════════════════════════════
背景
═══════════════════════════════════════════════════════════════════════
v15 迁移新增 skills.transmission 列时用 DEFAULT 0，仅部分技能被手动回填。
种子库中实际有 14 个技能描述含「传动N」标记，但只有 5 个有传动值，
械斗/钢钻/钢铁洪流/轴承支撑/离子震荡/传感器/磁暴/齿轮切开/啮合传递
等 9 个机械系技能传动值仍为 0，导致传动模拟页面选择这些技能时提示
「当前技能均无传动值，位置不会变化」，5回合预览无变化。

本脚本与 Drift v63 迁移（lib/data/database.dart）、
tools/bwiki_common.py 使用相同的提取规则：正则 `传动([123])` 取首个匹配。

═══════════════════════════════════════════════════════════════════════
安全措施
═══════════════════════════════════════════════════════════════════════
- 单事务执行，异常自动 ROLLBACK
- 仅回补 transmission=0 的行（增量回补，不覆盖人工调校值，
  如相位移动 7070290 已由 fix_dirty_power_skills.py 置 1）
- 数据一致时跳过 UPDATE（避免无谓写入）
- 执行前自动备份数据库到 tools/backups/
- 红线字段保护：仅 UPDATE transmission 列，不涉及
  pokedex_no/pet_name/form_name/primary_type/secondary_type

═══════════════════════════════════════════════════════════════════════
用法
═══════════════════════════════════════════════════════════════════════
    python tools/backfill_skill_transmission.py [--dry-run]

    --dry-run  只打印将要修改的行，不写入数据库
"""
import argparse
import re
import shutil
import sqlite3
import sys
import time
from datetime import datetime
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
BACKUP_DIR = PROJECT_ROOT / 'tools' / 'backups'

# 目标数据库：权威开发库 .dev_data/ + assets 内置种子库（存在才处理）
TARGETS = [
    PROJECT_ROOT / '.dev_data' / 'loy_showdown.sqlite',
    PROJECT_ROOT / 'assets' / 'seed_data' / 'seed.db',
    PROJECT_ROOT / 'assets' / 'seed_data' / 'loy_showdown.db',
]

TRANSMISSION_PATTERN = re.compile(r'传动([123])')


def log(msg: str) -> None:
    print(f'[{datetime.now().strftime("%H:%M:%S")}] {msg}')


def has_transmission_column(cur: sqlite3.Cursor) -> bool:
    """检查 skills 表是否存在 transmission 列（旧库可能未迁移）。"""
    cols = cur.execute("PRAGMA table_info(skills)").fetchall()
    return any(col[1] == 'transmission' for col in cols)


def backfill_db(db_path: Path, dry_run: bool) -> int:
    """回补单个数据库，返回更新行数。"""
    log(f'── 处理数据库: {db_path}')
    if not db_path.exists():
        log(f'   跳过：文件不存在')
        return 0

    con = sqlite3.connect(db_path)
    cur = con.cursor()

    # 前置检查：skills 表与 transmission 列必须存在
    tables = {r[0] for r in cur.execute(
        "SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
    if 'skills' not in tables:
        log('   跳过：无 skills 表')
        con.close()
        return 0
    if not has_transmission_column(cur):
        log('   跳过：skills 表无 transmission 列（旧库，由 Drift 迁移处理）')
        con.close()
        return 0

    # 备份（dry-run 不备份）
    if not dry_run:
        BACKUP_DIR.mkdir(parents=True, exist_ok=True)
        stamp = datetime.now().strftime('%Y%m%d_%H%M%S')
        backup_path = BACKUP_DIR / f'{db_path.stem}_trans_{stamp}{db_path.suffix}'
        shutil.copy2(db_path, backup_path)
        log(f'   已备份: {backup_path.name}')

    # 查找候选行：描述含「传动」且当前传动值为 0
    rows = cur.execute(
        "SELECT game_skill_id, name, description, transmission "
        "FROM skills WHERE transmission = 0 AND description LIKE '%传动%'"
    ).fetchall()

    updates = []
    for game_skill_id, name, desc, current in rows:
        m = TRANSMISSION_PATTERN.search(desc or '')
        if not m:
            log(f'   注意：{name}({game_skill_id}) 描述含「传动」'
                f'但无「传动N」标记，跳过')
            continue
        expected = int(m.group(1))
        if expected == current:
            continue  # 数据一致，跳过（防御性：查询已限定 transmission=0）
        updates.append((expected, game_skill_id, name, current))

    if not updates:
        log('   无需更新（所有含「传动N」描述的技能传动值已正确）')
        con.close()
        return 0

    log(f'   待更新 {len(updates)} 个技能:')
    for expected, gid, name, current in updates:
        log(f'     {name}({gid}): {current} → {expected}'
            f'{"  [dry-run]" if dry_run else ""}')

    if dry_run:
        con.close()
        return len(updates)

    # 单事务写入，异常自动回滚
    try:
        cur.execute('BEGIN')
        for expected, gid, name, _ in updates:
            cur.execute(
                'UPDATE skills SET transmission = ? WHERE game_skill_id = ?',
                (expected, gid))
        con.commit()
        log(f'   提交成功：更新 {len(updates)} 行')
    except Exception as exc:  # noqa: BLE001
        con.rollback()
        log(f'   异常回滚: {exc}')
        con.close()
        raise
    finally:
        con.close()

    return len(updates)


def main() -> None:
    parser = argparse.ArgumentParser(description='按描述回补 skills.transmission')
    parser.add_argument('--dry-run', action='store_true',
                        help='只打印将要修改的行，不写入数据库')
    args = parser.parse_args()

    start = time.time()
    log('开始回补 skills.transmission'
        + ('（dry-run 模式，不写入）' if args.dry_run else ''))

    total = 0
    for db_path in TARGETS:
        total += backfill_db(db_path, args.dry_run)

    elapsed = time.time() - start
    log(f'完成：共更新 {total} 行，耗时 {elapsed:.2f}s')


if __name__ == '__main__':
    sys.exit(main())
