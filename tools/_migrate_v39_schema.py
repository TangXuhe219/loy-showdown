"""一次性脚本：手动执行 v39 schema 迁移（绕过 Drift onUpgrade）。

用途：
当无法启动 Flutter 应用触发 Drift onUpgrade 时，用此脚本直接执行 v39 schema
迁移（ALTER TABLE ADD COLUMN + UPDATE user_version = 39），与 Drift 的
onUpgrade v39 分支完全等价。

迁移内容（与 lib/data/database.dart v39 分支一致）：
- pet_forms 新增 is_primary_form (INT NOT NULL DEFAULT 0)
- pet_form_manual_overrides 新增 is_primary_form_override (INT NULL)
- pet_form_manual_overrides 新增 pet_name (TEXT NOT NULL DEFAULT '')
- pet_form_manual_overrides 新增 form_name (TEXT NOT NULL DEFAULT '')

幂等性：每个 ADD COLUMN 前检查列是否存在，已存在则跳过。
安全性：导入前调用 backup_db 备份。

执行后立即跑 backfill_v39_form_uid_and_form_type.py 填充真实数据。

用法：
    python tools/_migrate_v39_schema.py
"""
import logging
import os
import sqlite3
import sys
from pathlib import Path

# 复用 backup_db 模块
sys.path.insert(0, str(Path(__file__).resolve().parent))
from backup_db import backup_db, DEFAULT_DB


def setup_logging() -> logging.Logger:
    logging.basicConfig(
        level=logging.INFO,
        format='%(asctime)s [%(levelname)s] %(message)s',
        datefmt='%Y-%m-%d %H:%M:%S',
    )
    return logging.getLogger('migrate_v39_schema')


def get_columns(conn: sqlite3.Connection, table: str) -> list:
    """获取表的列名列表。"""
    cur = conn.execute(f'PRAGMA table_info({table})')
    return [r[1] for r in cur.fetchall()]


def safe_add_column(
    conn: sqlite3.Connection,
    table: str,
    column: str,
    ddl: str,
    logger: logging.Logger,
) -> bool:
    """幂等添加列（已存在则跳过）。

    Args:
        conn: SQLite 连接
        table: 表名
        column: 列名
        ddl: ADD COLUMN 后的完整 DDL（如 "INTEGER NOT NULL DEFAULT 0"）
        logger: 日志记录器

    Returns:
        True 表示本次添加了列，False 表示列已存在跳过。
    """
    existing_cols = get_columns(conn, table)
    if column in existing_cols:
        logger.info(f'  {table}.{column} 已存在，跳过')
        return False
    sql = f'ALTER TABLE {table} ADD COLUMN {column} {ddl}'
    conn.execute(sql)
    logger.info(f'  已添加 {table}.{column} ({ddl})')
    return True


def main():
    logger = setup_logging()
    db_path = DEFAULT_DB

    logger.info('=' * 60)
    logger.info('v39 schema 手动迁移脚本启动')
    logger.info('=' * 60)
    logger.info(f'数据库: {db_path}')

    if not os.path.exists(db_path):
        logger.error(f'数据库文件不存在: {db_path}')
        sys.exit(1)

    # 备份
    backup_path = backup_db(db_path, logger)
    if backup_path:
        logger.info(f'已备份数据库到: {backup_path}')
    else:
        logger.warning('备份失败，但继续执行')

    conn = sqlite3.connect(db_path)
    try:
        # 检查当前 schemaVersion
        cur = conn.execute('PRAGMA user_version')
        current_version = cur.fetchone()[0]
        logger.info(f'当前 schemaVersion: {current_version}')

        if current_version >= 39:
            logger.info('schemaVersion 已 >= 39，无需迁移')
            return

        conn.execute('BEGIN')

        # v39 迁移：与 lib/data/database.dart v39 分支一致
        logger.info('── 执行 v39 schema 迁移 ──')

        # pet_forms.is_primary_form
        safe_add_column(
            conn, 'pet_forms', 'is_primary_form',
            'INTEGER NOT NULL DEFAULT 0', logger,
        )

        # pet_form_manual_overrides.is_primary_form_override
        safe_add_column(
            conn, 'pet_form_manual_overrides', 'is_primary_form_override',
            'INTEGER NULL', logger,
        )

        # pet_form_manual_overrides.pet_name
        safe_add_column(
            conn, 'pet_form_manual_overrides', 'pet_name',
            "TEXT NOT NULL DEFAULT ''", logger,
        )

        # pet_form_manual_overrides.form_name
        safe_add_column(
            conn, 'pet_form_manual_overrides', 'form_name',
            "TEXT NOT NULL DEFAULT ''", logger,
        )

        # 更新 user_version = 39
        conn.execute('PRAGMA user_version = 39')
        conn.execute('COMMIT')

        logger.info('✅ v39 schema 迁移完成（user_version=39）')
        logger.info('')
        logger.info('下一步：运行 backfill 脚本填充真实数据：')
        logger.info('  python tools/backfill_v39_form_uid_and_form_type.py')

    except Exception as e:
        conn.execute('ROLLBACK')
        logger.error(f'迁移失败，事务已回滚: {e}', exc_info=True)
        sys.exit(1)
    finally:
        conn.close()


if __name__ == '__main__':
    main()
