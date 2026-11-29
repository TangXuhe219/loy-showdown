#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""backfill_seed_rust_trait_icon.py
回填 traits.icon_id 列（特性图标资源路径），使新库成为图标路径的唯一权威源。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
背景（2026-09-13）
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

- v69 权威源库 `assets/seed_data/seed.db` 的 traits 表自带 icon_id 列
  （247/247 已填），值形如 `assets/images/icons/traits/trait_pianzhen.webp`。
- `tools/migrate_v69_to_rust.py` 迁移到 Rust schema（seed_rust.db）时，
  traits 的 DDL 与 INSERT 双双遗漏 icon_id ⇒ 新库无该列，Android 端只能
  退回读取「冻结 Dart 端」的名称→拼音映射表（traitPinyinMap），造成 51 条
  缺口（其中 35 条被 pet_forms.trait_name 引用 ⇒ 用户可见图标缺失）。
- 本脚本为历史产物 seed_rust.db 幂等补列 + 按特性名回填，闭合该缺口。
  符合用户 2026-09-13 裁定「补 seed_rust.db 列」（新表为唯一权威源）。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
与上游保持一致的三个 DDL（均已补齐 icon_id TEXT DEFAULT ''）
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

1. tools/migrate_v69_to_rust.py            （重跑迁移不再丢列）
2. core/data-pipeline/src/schema/mod.rs    （Rust 侧权威 schema）
3. 本脚本的 ALTER TABLE 兜底               （修复既有产物）
三者必须同步；本脚本仅用于修复「已产出」的历史库，不作为常规管线一环。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
安全要求
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

- 单事务执行（BEGIN/COMMIT/ROLLBACK），异常整体回滚
- 写入前调用 backup_db 备份（--dry-run 模式跳过）
- 支持 --dry-run（仅预览不写入，不补列不备份）
- 仅新增/更新 icon_id 一列，红线字段（name/description 等）不修改
- 幂等：可重复执行，每次按源库名称映射重新判定

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
用法
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

    # 预览（默认目标 = seed_rust.db，源 = seed.db）
    python tools/backfill_seed_rust_trait_icon.py --dry-run

    # 正式执行
    python tools/backfill_seed_rust_trait_icon.py

    # 指定目标 / 源库
    python tools/backfill_seed_rust_trait_icon.py --db <目标> --source-db <源>

依赖：仅 Python 标准库 + backup_db 模块（同目录）
"""

import argparse
import logging
import os
import sqlite3
import sys
from pathlib import Path

from backup_db import backup_db


# ══════════════════════════════════════════════════════════════
# 路径常量
# ══════════════════════════════════════════════════════════════

PROJECT_ROOT = Path(__file__).resolve().parents[1]

# 目标库：新架构权威种子库（Rust schema）
DEFAULT_DB = str(PROJECT_ROOT / 'assets' / 'seed_data' / 'seed_rust.db')
# 源库：v69 Flutter Drift schema（traits.icon_id 247/247 已填）
DEFAULT_SOURCE_DB = str(PROJECT_ROOT / 'assets' / 'seed_data' / 'seed.db')


# ══════════════════════════════════════════════════════════════
# traits 列名（按 schema 判定）
# ══════════════════════════════════════════════════════════════

TRAIT_ID_COL_FLUTTER = 'trait_id'
TRAIT_NAME_COL_FLUTTER = 'trait_name'
TRAIT_ID_COL_RUST = 'id'
TRAIT_NAME_COL_RUST = 'name'


def detect_trait_schema(cols: list) -> tuple:
    """按 traits 实际列名判定 schema，返回 (id_col, name_col)。

    - Flutter/Drift schema: ('trait_id', 'trait_name')
    - Rust schema:          ('id', 'name')
    """
    if TRAIT_NAME_COL_FLUTTER in cols:
        return TRAIT_ID_COL_FLUTTER, TRAIT_NAME_COL_FLUTTER
    if TRAIT_NAME_COL_RUST in cols:
        return TRAIT_ID_COL_RUST, TRAIT_NAME_COL_RUST
    raise ValueError(f'traits 表列名无法识别（既无 trait_name 也无 name）: {cols}')


def get_columns(conn: sqlite3.Connection, table: str) -> list:
    """返回表列名列表；表不存在时返回空列表。"""
    cur = conn.execute(f'PRAGMA table_info({table})')
    return [r[1] for r in cur.fetchall()]


# ══════════════════════════════════════════════════════════════
# 日志配置
# ══════════════════════════════════════════════════════════════

def setup_logging(verbose: bool = False) -> logging.Logger:
    """配置日志：控制台 + 文件（backfill_seed_rust_trait_icon.log）。"""
    log_fmt = '%(asctime)s [%(levelname)s] %(message)s'
    log_datefmt = '%Y-%m-%d %H:%M:%S'
    logging.basicConfig(
        level=logging.DEBUG if verbose else logging.INFO,
        format=log_fmt,
        datefmt=log_datefmt,
    )
    logger = logging.getLogger('backfill_seed_rust_trait_icon')

    log_file = os.path.join(
        os.path.dirname(os.path.abspath(__file__)),
        'backfill_seed_rust_trait_icon.log',
    )
    try:
        fh = logging.FileHandler(log_file, encoding='utf-8')
        fh.setLevel(logging.DEBUG if verbose else logging.INFO)
        fh.setFormatter(logging.Formatter(log_fmt, datefmt=log_datefmt))
        logging.getLogger().addHandler(fh)
    except OSError as e:
        logger.warning(f'无法创建日志文件 {log_file}: {e}，仅输出到控制台')

    return logger


# ══════════════════════════════════════════════════════════════
# 源库加载
# ══════════════════════════════════════════════════════════════

def load_icon_map(source_db: str, logger: logging.Logger) -> dict:
    """从源库读取「特性名 → icon_id」映射（仅取非空值）。

    - 源库必需存在 traits 表且含 icon_id 列，否则报错退出。
    - 同名重复时保留首个（与 traits 的 UNIQUE 去重口径一致）。
    """
    if not os.path.exists(source_db):
        logger.error(f'源库不存在: {source_db}')
        sys.exit(1)

    conn = sqlite3.connect(source_db)
    try:
        cols = get_columns(conn, 'traits')
        if not cols:
            logger.error(f'源库缺 traits 表: {source_db}')
            sys.exit(1)
        if 'icon_id' not in cols:
            logger.error(f'源库 traits 缺 icon_id 列，无法作为图标来源: {source_db}')
            sys.exit(1)
        _, name_col = detect_trait_schema(cols)

        rows = conn.execute(
            f"SELECT {name_col}, icon_id FROM traits "
            f"WHERE icon_id IS NOT NULL AND icon_id != '' "
            f"ORDER BY rowid"
        ).fetchall()
    finally:
        conn.close()

    icon_map = {}
    for name, icon in rows:
        icon_map.setdefault(name, icon)
    logger.info(f'源库图标映射: {len(icon_map)} 条（源 {source_db}）')
    return icon_map


# ══════════════════════════════════════════════════════════════
# 回填逻辑
# ══════════════════════════════════════════════════════════════

def backfill_trait_icon(
    conn: sqlite3.Connection,
    logger: logging.Logger,
    icon_map: dict,
    id_col: str,
    name_col: str,
    has_icon_col: bool,
    dry_run: bool = False,
) -> dict:
    """按特性名回填 traits.icon_id。

    返回统计字典:
      {total, source_hit, updated, already_ok, missing_in_source}
    """
    stats = {
        'total': 0,
        'source_hit': 0,
        'updated': 0,
        'already_ok': 0,
        'missing_in_source': 0,
    }

    cur_col = 'COALESCE(icon_id, "")' if has_icon_col else '""'
    rows = conn.execute(
        f'SELECT {id_col}, {name_col}, {cur_col} FROM traits'
    ).fetchall()
    stats['total'] = len(rows)

    updates = []       # [(icon_id, id_val)]
    missing = []       # 源库无对应图标的特性名
    for tid, tname, cur_icon in rows:
        new_icon = icon_map.get(tname)
        if not new_icon:
            missing.append(tname)
            continue
        stats['source_hit'] += 1
        if cur_icon == new_icon:
            stats['already_ok'] += 1
        else:
            updates.append((new_icon, tid))

    stats['updated'] = len(updates)
    stats['missing_in_source'] = len(missing)

    logger.info(
        f'判定结果: 总 {stats["total"]} 条特性, '
        f'源库命中 {stats["source_hit"]} 条, '
        f'已一致 {stats["already_ok"]} 条, '
        f'待更新 {stats["updated"]} 条, '
        f'源库无图标 {stats["missing_in_source"]} 条'
    )
    if missing:
        logger.warning(f'源库无图标的特性（保留空值）: {sorted(missing)}')

    if dry_run:
        logger.info('【DryRun 模式】不执行 UPDATE，仅预览判定结果')
        for new_icon, tid in updates[:10]:
            logger.info(f'  → {id_col}={tid} 设为 {new_icon}')
        if len(updates) > 10:
            logger.info(f'  ...（其余 {len(updates) - 10} 条略）')
        return stats

    update_sql = f'UPDATE traits SET icon_id = ? WHERE {id_col} = ?'
    conn.executemany(update_sql, updates)
    logger.info(f'已更新 {stats["updated"]} 行 icon_id')
    return stats


# ══════════════════════════════════════════════════════════════
# 验证统计
# ══════════════════════════════════════════════════════════════

def print_verification_stats(conn: sqlite3.Connection, logger: logging.Logger):
    """输出回填后 icon_id 填充率验证信息。"""
    logger.info('━' * 50)
    logger.info('回填后验证统计')
    logger.info('━' * 50)

    total, filled = conn.execute(
        'SELECT COUNT(*), '
        'SUM(CASE WHEN icon_id IS NOT NULL AND icon_id != "" THEN 1 ELSE 0 END) '
        'FROM traits'
    ).fetchone()
    filled = filled or 0
    logger.info(f'  traits 总数 {total}，icon_id 非空 {filled}，空 {total - filled}')

    cur = conn.execute(
        'SELECT name, icon_id FROM traits '
        'WHERE icon_id IS NOT NULL AND icon_id != "" ORDER BY id LIMIT 5'
    )
    for name, icon in cur.fetchall():
        logger.info(f'  样例: {name} → {icon}')


# ══════════════════════════════════════════════════════════════
# 入口
# ══════════════════════════════════════════════════════════════

def main():
    parser = argparse.ArgumentParser(
        description='回填 traits.icon_id（特性图标资源路径）'
    )
    parser.add_argument('--db', default=DEFAULT_DB, help='目标 SQLite 数据库路径（默认 seed_rust.db）')
    parser.add_argument('--source-db', default=DEFAULT_SOURCE_DB, help='图标来源库路径（默认 seed.db）')
    parser.add_argument('--dry-run', action='store_true', help='仅预览不写入')
    parser.add_argument('--verbose', action='store_true', help='输出 DEBUG 日志')
    args = parser.parse_args()

    logger = setup_logging(args.verbose)

    logger.info('=' * 60)
    logger.info('backfill_seed_rust_trait_icon.py 启动')
    logger.info('=' * 60)
    logger.info(f'目标库: {args.db}')
    logger.info(f'源库:   {args.source_db}')
    logger.info(f'DryRun 模式: {args.dry_run}')

    if not os.path.exists(args.db):
        logger.error(f'目标数据库文件不存在: {args.db}')
        sys.exit(1)

    # 1. 载入源库「名称 → icon_id」映射
    icon_map = load_icon_map(args.source_db, logger)

    # 2. 备份（dry-run 跳过）
    if not args.dry_run:
        backup_path = backup_db(args.db, logger)
        if backup_path:
            logger.info(f'已备份数据库到: {backup_path}')
        else:
            logger.warning('备份失败，但继续执行')

    # 3. 单事务执行
    conn = sqlite3.connect(args.db, isolation_level=None)
    try:
        cols = get_columns(conn, 'traits')
        if not cols:
            logger.error('目标库缺少 traits 表，无法回填 icon_id')
            sys.exit(1)
        try:
            id_col, name_col = detect_trait_schema(cols)
        except ValueError as e:
            logger.error(str(e))
            sys.exit(1)
        logger.info(f'traits schema 判定: id 列={id_col}, 名 列={name_col}')

        conn.execute('BEGIN')

        # 3.1 icon_id 列缺失时幂等补列
        #     （dry-run 下仅提示、不落库，保持「仅预览不写入」契约）
        if 'icon_id' not in cols:
            if args.dry_run:
                logger.info('【DryRun 模式】traits 缺 icon_id 列，正式执行时将补列（本次不写入）')
                has_icon_col = False
            else:
                conn.execute("ALTER TABLE traits ADD COLUMN icon_id TEXT DEFAULT ''")
                logger.info("traits 缺 icon_id 列，已补列（TEXT DEFAULT ''）")
                has_icon_col = True
        else:
            logger.info('traits 已有 icon_id 列，跳过补列')
            has_icon_col = True

        logger.info('── 开始回填 icon_id ──')
        stats = backfill_trait_icon(
            conn, logger, icon_map, id_col, name_col, has_icon_col, args.dry_run
        )
        conn.execute('COMMIT')
        logger.info('✅ 回填事务已提交')

        # 4. 验证统计（只读，事务已提交）
        if not args.dry_run:
            print_verification_stats(conn, logger)

        logger.info('')
        logger.info('回填完成。')
        logger.info(
            f'统计: 总 {stats["total"]} 条, 源库命中 {stats["source_hit"]} 条, '
            f'更新 {stats["updated"]} 行, 已一致 {stats["already_ok"]} 行, '
            f'源库无图标 {stats["missing_in_source"]} 条'
        )

    except Exception as e:
        conn.execute('ROLLBACK')
        logger.error(f'回填失败，事务已回滚: {e}', exc_info=True)
        sys.exit(1)
    finally:
        conn.close()


if __name__ == '__main__':
    main()
