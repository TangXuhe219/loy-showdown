"""一次性脚本：手动执行 v41 schema 迁移（绕过 Drift onUpgrade）。

用途：
当无法启动 Flutter 应用触发 Drift onUpgrade 时，用此脚本直接执行 v41 schema
迁移，与 lib/data/database.dart 的 v41 onUpgrade 分支完全等价。

迁移内容（与 database.dart v41 onUpgrade 分支一致）：
  skills 新增 is_real_skill INTEGER NOT NULL DEFAULT 1（真实技能标记列）

字段语义：
  - 1 = 真实技能（SKILL_CONF.can_changed=1 或 is_common=1，约 492 条）
  - 0 = 系统内部技能（无 can_changed 且非通用技能：应对！反击、首领/BOSS、
    内部状态反应等）

设计要点：
- **幂等性**：检查 skills.is_real_skill 列是否已存在，已存在则跳过。
- **非破坏性**：ALTER TABLE ADD COLUMN 带默认值，不触发数据重写，不重建表，
  不丢失任何数据。不加入 destructiveVersions。
- **安全性**：单事务（BEGIN/COMMIT/ROLLBACK），迁移前 backup_db 备份。
- **保守默认**：DEFAULT 1 使旧数据全部置为真实技能，与当前行为（无此字段时
  所有技能均视为可用）一致。真实值由 tools/backfill_is_real_skill.py 根据
  SKILL_CONF.can_changed 精确回填（系统内部技能置 0）。

执行后：种子库 schema 与运行时库（App v41 迁移后）对齐，可被
sync_seed_to_runtime.py 同步。

用法：
    python tools/_migrate_v41_schema.py
    python tools/_migrate_v41_schema.py --db path/to/seed.sqlite
    python tools/_migrate_v41_schema.py --dry-run
"""
import argparse
import logging
import os
import sqlite3
import sys
from pathlib import Path
from typing import List

# 复用 backup_db 模块
sys.path.insert(0, str(Path(__file__).resolve().parent))
from backup_db import backup_db, DEFAULT_DB


# ══════════════════════════════════════════════════════════════
# 辅助函数
# ══════════════════════════════════════════════════════════════

def setup_logging() -> logging.Logger:
    logging.basicConfig(
        level=logging.INFO,
        format='%(asctime)s [%(levelname)s] %(message)s',
        datefmt='%Y-%m-%d %H:%M:%S',
    )
    return logging.getLogger('migrate_v41_schema')


def get_columns(conn: sqlite3.Connection, table: str) -> List[str]:
    """获取表的列名列表。"""
    cur = conn.execute(f'PRAGMA table_info("{table}")')
    return [r[1] for r in cur.fetchall()]


def table_exists(conn: sqlite3.Connection, table: str) -> bool:
    cur = conn.execute(
        "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name=?",
        (table,),
    )
    return cur.fetchone()[0] > 0


def safe_add_column(
    conn: sqlite3.Connection,
    table: str,
    column: str,
    ddl: str,
    logger: logging.Logger,
) -> bool:
    """幂等添加列（已存在则跳过）。返回是否实际添加。"""
    if not table_exists(conn, table):
        logger.warning(f'  表 {table} 不存在，跳过 {column} 列添加')
        return False
    existing = get_columns(conn, table)
    if column in existing:
        logger.info(f'  {table}.{column} 已存在，跳过')
        return False
    conn.execute(f'ALTER TABLE "{table}" ADD COLUMN {column} {ddl}')
    logger.info(f'  已添加 {table}.{column} ({ddl})')
    return True


# ══════════════════════════════════════════════════════════════
# 主迁移逻辑
# ══════════════════════════════════════════════════════════════

def migrate(conn: sqlite3.Connection, logger: logging.Logger) -> None:
    """执行 v41 schema 迁移（与 database.dart v41 onUpgrade 等价）。

    仅一步：幂等为 skills 表添加 is_real_skill 列。
    DEFAULT 1（保守默认为真实技能），真实值由 backfill_is_real_skill.py 回填。
    """
    logger.info('── 步骤 1: 新增 skills.is_real_skill 列（幂等）──')
    safe_add_column(
        conn, 'skills', 'is_real_skill',
        'INTEGER NOT NULL DEFAULT 1', logger,
    )

    # 统计当前 is_real_skill 分布（迁移后应全部为 1，待 backfill 脚本修正）
    if 'is_real_skill' in get_columns(conn, 'skills'):
        cur = conn.execute(
            'SELECT is_real_skill, COUNT(*) FROM skills GROUP BY is_real_skill '
            'ORDER BY is_real_skill'
        )
        for val, cnt in cur.fetchall():
            logger.info(f'  skills.is_real_skill={val}: {cnt} 条')

    # ── 更新 user_version = 41 ──
    conn.execute('PRAGMA user_version = 41')
    logger.info('── 步骤 2: PRAGMA user_version = 41 ──')


# ══════════════════════════════════════════════════════════════
# 入口
# ══════════════════════════════════════════════════════════════

def main():
    parser = argparse.ArgumentParser(description='v41 schema 手动迁移脚本')
    parser.add_argument('--db', default=DEFAULT_DB, help='数据库路径')
    parser.add_argument('--dry-run', action='store_true', help='仅打印计划，不执行')
    parser.add_argument('--no-backup', action='store_true', help='跳过备份')
    args = parser.parse_args()

    logger = setup_logging()
    db_path = args.db

    logger.info('=' * 60)
    logger.info('v41 schema 手动迁移脚本启动')
    logger.info('=' * 60)
    logger.info(f'数据库: {db_path}')

    if not os.path.exists(db_path):
        logger.error(f'数据库文件不存在: {db_path}')
        sys.exit(1)

    # DryRun 模式：只打印计划
    if args.dry_run:
        logger.info('【DryRun 模式】将执行以下迁移（不实际写入）：')
        logger.info('  1. skills 新增 is_real_skill INTEGER NOT NULL DEFAULT 1（幂等）')
        logger.info('  2. user_version = 41')
        conn = sqlite3.connect(db_path)
        try:
            cur = conn.execute('PRAGMA user_version')
            logger.info(f'当前 user_version: {cur.fetchone()[0]}')
            if table_exists(conn, 'skills'):
                cols = get_columns(conn, 'skills')
                logger.info(f'  skills.is_real_skill 已存在: {"is_real_skill" in cols}')
        finally:
            conn.close()
        return

    # 备份
    if not args.no_backup:
        backup_path = backup_db(db_path, logger)
        if backup_path:
            logger.info(f'已备份数据库到: {backup_path}')
        else:
            logger.warning('备份失败，但继续执行')

    # isolation_level=None：手动事务模式，DDL 也纳入单事务，异常整体 ROLLBACK。
    conn = sqlite3.connect(db_path, isolation_level=None)
    try:
        cur = conn.execute('PRAGMA user_version')
        current_version = cur.fetchone()[0]
        logger.info(f'当前 schemaVersion: {current_version}')

        if current_version >= 41:
            logger.info('schemaVersion 已 >= 41，无需迁移')
            # 仍校验列是否存在（防止 user_version 已设但列缺失的异常状态）
            cols = get_columns(conn, 'skills') if table_exists(conn, 'skills') else []
            if 'is_real_skill' not in cols:
                logger.warning('user_version>=41 但 skills.is_real_skill 列缺失，补齐...')
                conn.execute('BEGIN')
                safe_add_column(
                    conn, 'skills', 'is_real_skill',
                    'INTEGER NOT NULL DEFAULT 1', logger,
                )
                conn.execute('COMMIT')
            return

        # 关闭 FK 约束（迁移期间，同 Drift onUpgrade）
        conn.execute('PRAGMA foreign_keys = OFF')

        conn.execute('BEGIN')
        logger.info('── 开始 v41 schema 迁移 ──')
        migrate(conn, logger)
        conn.execute('COMMIT')

        logger.info('✅ v41 schema 迁移完成（user_version=41）')
        logger.info('')
        logger.info('下一步：运行回填脚本标记系统内部技能（is_real_skill=0）：')
        logger.info('  python tools/backfill_is_real_skill.py')

    except Exception as e:
        conn.execute('ROLLBACK')
        logger.error(f'迁移失败，事务已回滚: {e}', exc_info=True)
        sys.exit(1)
    finally:
        conn.close()


if __name__ == '__main__':
    main()
