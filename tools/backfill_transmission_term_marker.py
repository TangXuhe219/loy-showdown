#!/usr/bin/env python3
"""
backfill_transmission_term_marker.py — 为技能描述中的「传动N」补术语标记（数据修复工具）

═══════════════════════════════════════════════════════════════════
背景 / 当前实际实现效果
═══════════════════════════════════════════════════════════════════
「传动」在术语表（term_glossaries）中已存在：
    uid = desc_1033, term = 传动, official_desc_id = 1033,
    description = 回合开始时，带有“传动X”的技能会向下移动X个位置，该效果可叠加。

但技能描述正文里「传动」是**裸文本**，没有 `<desc_id=1033>传动</>` 标记，
因此各端富文本渲染（TermRichText / Android 术语组件）无法识别，点击不可弹解释。

本脚本为含「传动N」的技能描述补上该标记，使「传动」成为可点击术语，
从而支持「点传动 → 弹解释 → 跳传动模拟」的链路。

实测数据（2026-09-14）：
- .dev_data/loy_showdown.sqlite 有 15 条技能描述含「传动N」
- assets/seed_data/seed.db      有 15 条技能描述含「传动N」
- 两库 `<desc_id=1033>` 标记数均为 0（即标记尚未写入）

═══════════════════════════════════════════════════════════════════
改写规则
═══════════════════════════════════════════════════════════════════
    传动1  →  <desc_id=1033>传动</>1
    传动2  →  <desc_id=1033>传动</>2

- 仅匹配「传动」后紧跟 1/2/3 的形态（正则 `传动(?=[123])`），避免误伤
  「额外传动1」这类复合语境——它同样是传动机制，一并标记。
- 一行内出现多次「传动N」时**全部标记**（如 7999171 轮班：
  「传动1，……或本回合额外传动1」→ 该行产生 2 个标记）。
  因此最终**标记数可能大于行数**，属预期行为。
- **幂等**：描述中已含 `<desc_id=1033>` 的行整体跳过，重复执行不会二次包裹，也不会
  产生 `<desc_id=1033><desc_id=1033>传动</></>` 这类嵌套损坏。

═══════════════════════════════════════════════════════════════════
安全措施
═══════════════════════════════════════════════════════════════════
- 执行前自动备份数据库到 tools/backups/（命名含 _termmark_ 与时间戳）
- 单事务执行，异常自动 ROLLBACK
- 仅 UPDATE skills.description 列，不触碰红线字段
  （pokedex_no / pet_name / form_name / primary_type / secondary_type 及 skills 其他列）
- 数据无需变更时跳过写入（不产生空提交）
- 写入前校验术语表中确实存在 official_desc_id=1033（防止产出一个点不出解释的死标记）

═══════════════════════════════════════════════════════════════════
用法
═══════════════════════════════════════════════════════════════════
    python tools/backfill_transmission_term_marker.py [--dry-run]

    --dry-run  只打印将要修改的行，不写入数据库（也不备份）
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

# 目标数据库：开发库 + 内置种子库（与 tools/data_pipeline.ps1 的 $DbPath 口径一致）
# 注意：仓库根的 loy_showdown.sqlite 实测为 0 字节空文件，故不作目标；
#       assets/seed_data/seed_rust.db 由 tools/data_pipeline.ps1 从 seed.db 重建，
#       本脚本不直接改它，改完本脚本后需重跑 data_pipeline.ps1。
TARGETS = [
    PROJECT_ROOT / '.dev_data' / 'loy_showdown.sqlite',
    PROJECT_ROOT / 'assets' / 'seed_data' / 'seed.db',
]

TERM_UID = 'desc_1033'
TERM_TEXT = '传动'
TERM_DESC_ID = 1033
MARKER = f'<desc_id={TERM_DESC_ID}>{TERM_TEXT}</>'

# 只匹配「传动」后紧跟档位数字的形态（1/2/3），不动其他含「传动」的语境
# 用 lookahead 使数字本身留在原位，替换结果 = 标记 + 数字
TRANSMISSION_PATTERN = re.compile(rf'{TERM_TEXT}(?=[123])')


def log(msg: str) -> None:
    print(f'[{datetime.now().strftime("%H:%M:%S")}] {msg}')


def has_term(cur: sqlite3.Cursor) -> bool:
    """校验术语表中存在 official_desc_id=1033，保证标记能真的点到解释。"""
    tables = {r[0] for r in cur.execute(
        "SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
    if 'term_glossaries' not in tables:
        return False
    cols = [c[1] for c in cur.execute(
        "PRAGMA table_info(term_glossaries)").fetchall()]
    if 'official_desc_id' not in cols:
        # 旧库尚未补 official_desc_id 列（见 Rust Core 贯通任务），无法校验
        return True
    row = cur.execute(
        'SELECT 1 FROM term_glossaries WHERE official_desc_id = ? LIMIT 1',
        (TERM_DESC_ID,)).fetchone()
    return row is not None


def backfill_db(db_path: Path, dry_run: bool) -> tuple[int, int]:
    """回补单个数据库。

    Returns:
        (修改行数, 插入标记数)
    """
    log(f'── 处理数据库: {db_path}')
    if not db_path.exists():
        log('   跳过：文件不存在')
        return 0, 0

    con = sqlite3.connect(db_path)
    cur = con.cursor()

    # 前置检查：skills 表与 description 列必须存在
    tables = {r[0] for r in cur.execute(
        "SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
    if 'skills' not in tables:
        log('   跳过：无 skills 表')
        con.close()
        return 0, 0
    skill_cols = [c[1] for c in cur.execute("PRAGMA table_info(skills)").fetchall()]
    if 'description' not in skill_cols:
        log('   跳过：skills 表无 description 列')
        con.close()
        return 0, 0

    if not has_term(cur):
        log(f'   跳过：术语表无 official_desc_id={TERM_DESC_ID}，'
            f'写入标记会产出点不出解释的死标记')
        con.close()
        return 0, 0

    # 候选行：描述含「传动」
    rows = cur.execute(
        "SELECT game_skill_id, name, description FROM skills "
        "WHERE description LIKE ?", (f'%{TERM_TEXT}%',)).fetchall()

    updates = []   # (gid, name, new_desc, marker_delta)
    skipped_marked = 0
    skipped_nomatch = 0
    for gid, name, desc in rows:
        desc = desc or ''
        if MARKER in desc:
            skipped_marked += 1
            continue  # 幂等：已标记，整体跳过
        new_desc, n = TRANSMISSION_PATTERN.subn(MARKER, desc)
        if n == 0:
            skipped_nomatch += 1
            log(f'   注意：{name}({gid}) 描述含「{TERM_TEXT}」但无「{TERM_TEXT}N」'
                f'形态，跳过')
            continue
        updates.append((gid, name, new_desc, n))

    log(f'   候选 {len(rows)} 行：已标记 {skipped_marked} 行跳过、'
        f'无「{TERM_TEXT}N」{skipped_nomatch} 行跳过、待修改 {len(updates)} 行')

    if not updates:
        log('   无需更新')
        con.close()
        return 0, 0

    total_markers = sum(u[3] for u in updates)
    for gid, name, new_desc, n in updates:
        log(f'     {name}({gid}) +{n} 标记'
            f'{"  [dry-run]" if dry_run else ""}')
        log(f'       改后: {new_desc}')

    if dry_run:
        con.close()
        return len(updates), total_markers

    # 备份（仅在确实要写入时）
    BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().strftime('%Y%m%d_%H%M%S')
    backup_path = BACKUP_DIR / f'{db_path.stem}_termmark_{stamp}{db_path.suffix}'
    shutil.copy2(db_path, backup_path)
    log(f'   已备份: {backup_path.name}')

    # 单事务写入，异常自动回滚
    try:
        cur.execute('BEGIN')
        for gid, name, new_desc, _ in updates:
            cur.execute(
                'UPDATE skills SET description = ? WHERE game_skill_id = ?',
                (new_desc, gid))
        con.commit()
        log(f'   提交成功：更新 {len(updates)} 行 / 插入 {total_markers} 个标记')
    except Exception as exc:  # noqa: BLE001
        con.rollback()
        log(f'   异常回滚: {exc}')
        con.close()
        raise
    finally:
        con.close()

    return len(updates), total_markers


def main() -> None:
    parser = argparse.ArgumentParser(
        description=f'为技能描述补 <desc_id={TERM_DESC_ID}>{TERM_TEXT}</> 术语标记')
    parser.add_argument('--dry-run', action='store_true',
                        help='只打印将要修改的行，不写入数据库')
    args = parser.parse_args()

    start = time.time()
    log(f'开始补「{TERM_TEXT}」术语标记（标记={MARKER}）'
        + ('（dry-run 模式，不写入）' if args.dry_run else ''))

    total_rows = 0
    total_markers = 0
    for db_path in TARGETS:
        rows, markers = backfill_db(db_path, args.dry_run)
        total_rows += rows
        total_markers += markers

    elapsed = time.time() - start
    log(f'完成：共修改 {total_rows} 行 / 插入 {total_markers} 个标记，'
        f'耗时 {elapsed:.2f}s')
    if not args.dry_run and total_rows:
        log('提示：assets/seed_data/seed_rust.db 由 tools/data_pipeline.ps1 从 '
            'seed.db 重建，如需同步请重跑该脚本。')


if __name__ == '__main__':
    sys.exit(main())
