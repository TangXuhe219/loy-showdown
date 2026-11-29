"""一次性脚本：手动执行 v42→v45 schema 迁移（绕过 Drift onUpgrade）。

用途：
当无法启动 Flutter 应用触发 Drift onUpgrade 时，用此脚本直接执行 v42-v45
schema 迁移，与 lib/data/database.dart 的 onUpgrade 分支完全等价。

迁移内容（与 database.dart onUpgrade 分支一致）：
  v42（已应用，幂等跳过）：新增 custom_term_glossaries 表
  v43：pet_builds 新增 pet_build_uid 列（TEXT NOT NULL DEFAULT ''）+ 回填 UID
  v44：pet_builds + teams 新增 is_dirty 列（INTEGER NOT NULL DEFAULT 0）
  v45 @destructive：term_glossaries + custom_term_glossaries 合并为统一表
       - term_glossaries 表结构重建：主键从自增 id 改为 uid（TEXT）
       - 移除 desc_id/related_desc_ids 列
       - 新增 uid/source/official_desc_id/related_uids/created_at/updated_at 列
       - custom_term_glossaries 表删除，数据迁移到统一表

设计要点：
- **幂等性**：v42-v44 使用 CREATE IF NOT EXISTS / ADD COLUMN（已存在则跳过）；
  v45 通过检查 term_glossaries 是否已有 uid 列判断是否已迁移。
- **v45 破坏性**：DROP + CREATE + RENAME 三步重建，迁移前 backup_db 备份。
- **安全性**：单事务（BEGIN/COMMIT/ROLLBACK），迁移前 backup_db 备份。
- **user_version 同步**：迁移完成后 PRAGMA user_version = 45，避免 App 启动时
  Drift 重复执行 v45 迁移（v45 迁移非幂等，重复执行会因 desc_id 列已不存在
  而崩溃）。

执行后：种子库 schema 与运行时库（App v45 迁移后）对齐，可被
sync_seed_to_runtime.py 同步。

用法：
    python tools/_migrate_v45_schema.py
    python tools/_migrate_v45_schema.py --db path/to/seed.sqlite
    python tools/_migrate_v45_schema.py --dry-run
"""
import argparse
import logging
import os
import random
import sqlite3
import sys
import time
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
    return logging.getLogger('migrate_v45_schema')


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
        logger.warning(f'  表 {table} 不存在，跳过添加列 {column}')
        return False
    cols = get_columns(conn, table)
    if column in cols:
        logger.debug(f'  列 {table}.{column} 已存在，跳过')
        return False
    conn.execute(f'ALTER TABLE "{table}" ADD COLUMN "{column}" {ddl}')
    logger.info(f'  ✓ 添加列 {table}.{column} ({ddl})')
    return True


def generate_pet_build_uid() -> str:
    """生成 8 位十六进制唯一标识。

    复刻 Dart generatePetBuildUid() 逻辑：
      hash = microsecondsSinceEpoch ^ random(0xFFFFFFFF)
      uid = (hash & 0xFFFFFFFF).toRadixString(16).padLeft(8, '0')[:8]
    """
    ts = int(time.time() * 1_000_000)  # 微秒时间戳
    rand = random.randint(0, 0xFFFFFFFF)
    hash_val = (ts ^ rand) & 0xFFFFFFFF
    return f'{hash_val:08x}'[:8]


def get_user_version(conn: sqlite3.Connection) -> int:
    return conn.execute('PRAGMA user_version').fetchone()[0]


def set_user_version(conn: sqlite3.Connection, version: int) -> None:
    conn.execute(f'PRAGMA user_version = {version}')


# ══════════════════════════════════════════════════════════════
# 阶段迁移
# ══════════════════════════════════════════════════════════════

def migrate_v42(
    conn: sqlite3.Connection,
    logger: logging.Logger,
) -> None:
    """v42 非破坏性：新增 custom_term_glossaries 表。

    种子库已应用（user_version=41 但表已存在），此处幂等保证。
    """
    logger.info('═══ v42: custom_term_glossaries 表 ═══')
    if table_exists(conn, 'custom_term_glossaries'):
        logger.info('  ✓ custom_term_glossaries 已存在，跳过')
        return
    conn.execute('''
        CREATE TABLE IF NOT EXISTS "custom_term_glossaries" (
          "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
          "uid" TEXT NOT NULL UNIQUE,
          "term" TEXT NOT NULL,
          "description" TEXT NOT NULL DEFAULT '',
          "category" TEXT NOT NULL DEFAULT 'mechanic',
          "official_desc_id" INTEGER NULL,
          "alias" TEXT NULL,
          "icon_path" TEXT NULL,
          "related_uids" TEXT NULL,
          "created_at" INTEGER NOT NULL,
          "updated_at" INTEGER NOT NULL
        )
    ''')
    logger.info('  ✓ 创建 custom_term_glossaries 表')


def migrate_v43(
    conn: sqlite3.Connection,
    logger: logging.Logger,
) -> None:
    """v43 非破坏性：pet_builds 新增 pet_build_uid 列 + 回填。"""
    logger.info('═══ v43: pet_builds.pet_build_uid 列 + 回填 ═══')
    if not table_exists(conn, 'pet_builds'):
        logger.warning('  pet_builds 表不存在，跳过 v43')
        return

    added = safe_add_column(
        conn, 'pet_builds', 'pet_build_uid', "TEXT NOT NULL DEFAULT ''", logger,
    )

    # 回填：为 pet_build_uid 为空的记录生成 UID
    cur = conn.execute(
        'SELECT id FROM pet_builds WHERE pet_build_uid = "" OR pet_build_uid IS NULL',
    )
    rows = cur.fetchall()
    if rows:
        for (row_id,) in rows:
            uid = generate_pet_build_uid()
            conn.execute(
                'UPDATE pet_builds SET pet_build_uid = ? WHERE id = ?',
                (uid, row_id),
            )
        logger.info(f'  ✓ 回填 {len(rows)} 条 pet_build_uid')
    elif added:
        logger.info('  ✓ 无需回填（表中无数据）')
    else:
        logger.info('  ✓ pet_build_uid 已存在且已回填，跳过')


def migrate_v44(
    conn: sqlite3.Connection,
    logger: logging.Logger,
) -> None:
    """v44 非破坏性：pet_builds + teams 新增 is_dirty 列。"""
    logger.info('═══ v44: pet_builds/teams.is_dirty 列 ═══')
    safe_add_column(
        conn, 'pet_builds', 'is_dirty', 'INTEGER NOT NULL DEFAULT 0', logger,
    )
    safe_add_column(
        conn, 'teams', 'is_dirty', 'INTEGER NOT NULL DEFAULT 0', logger,
    )


def migrate_v45(
    conn: sqlite3.Connection,
    logger: logging.Logger,
) -> None:
    """v45 @destructive：term_glossaries + custom_term_glossaries 合并。

    策略（与 database.dart v45 onUpgrade 完全等价）：
    1. 创建临时表 term_glossaries_new（新结构）
    2. 从旧 term_glossaries 导入官方数据（uid='desc_'+desc_id, source='official'）
    3. 从 custom_term_glossaries 导入自定义数据（source='custom'）
    4. DROP 旧 term_glossaries 和 custom_term_glossaries
    5. RENAME term_glossaries_new → term_glossaries

    幂等性：检查 term_glossaries 是否已有 uid 列。
    """
    logger.info('═══ v45 @destructive: term_glossaries 合并 ═══')

    if not table_exists(conn, 'term_glossaries'):
        logger.warning('  term_glossaries 表不存在，跳过 v45')
        return

    cols = get_columns(conn, 'term_glossaries')
    if 'uid' in cols:
        logger.info('  ✓ term_glossaries 已迁移到 v45 结构（含 uid 列），跳过')
        return

    if 'desc_id' not in cols:
        logger.error(
            '  ✗ term_glossaries 既无 uid 列也无 desc_id 列，'
            'schema 异常，需人工排查'
        )
        raise RuntimeError('term_glossaries schema 异常')

    logger.info('  检测到旧 schema（含 desc_id 列），开始迁移...')

    # 步骤 1：创建新结构临时表
    logger.info('  步骤 1/5：创建临时表 term_glossaries_new')
    conn.execute('''
        CREATE TABLE IF NOT EXISTS "term_glossaries_new" (
          "uid" TEXT NOT NULL PRIMARY KEY,
          "term" TEXT NOT NULL,
          "description" TEXT NOT NULL DEFAULT '',
          "category" TEXT NOT NULL DEFAULT 'mechanic',
          "source" TEXT NOT NULL,
          "official_desc_id" INTEGER NULL,
          "alias" TEXT NULL,
          "icon_path" TEXT NULL,
          "related_uids" TEXT NULL,
          "created_at" INTEGER NOT NULL,
          "updated_at" INTEGER NOT NULL
        )
    ''')

    # 步骤 2：从旧 term_glossaries 导入官方数据
    # uid = 'desc_' || cast(desc_id as text)
    # official_desc_id = desc_id（原表的 desc_id 列）
    # source = 'official'
    # related_uids = NULL（int→String 转换在 Python 端处理，需重新运行
    # import_term_glossary.py 恢复 related_uids 关联）
    logger.info('  步骤 2/5：导入官方数据（source=official）')
    cur = conn.execute(
        'SELECT COUNT(*) FROM "term_glossaries" WHERE desc_id IS NOT NULL'
    )
    official_count = cur.fetchone()[0]
    conn.execute('''
        INSERT OR IGNORE INTO "term_glossaries_new"
          (uid, term, description, category, source, official_desc_id,
           alias, icon_path, related_uids, created_at, updated_at)
        SELECT
          'desc_' || CAST(desc_id AS TEXT),
          term,
          description,
          category,
          'official',
          desc_id,
          alias,
          icon_path,
          NULL,
          CAST(strftime('%s', 'now') AS INTEGER),
          CAST(strftime('%s', 'now') AS INTEGER)
        FROM "term_glossaries"
        WHERE desc_id IS NOT NULL
    ''')
    logger.info(f'  ✓ 导入 {official_count} 条官方数据')

    # 步骤 3：从 custom_term_glossaries 导入自定义数据
    # source='custom'，related_uids 直接复制（格式相同）
    logger.info('  步骤 3/5：导入自定义数据（source=custom）')
    custom_count = 0
    if table_exists(conn, 'custom_term_glossaries'):
        cur = conn.execute(
            'SELECT COUNT(*) FROM "custom_term_glossaries" WHERE uid IS NOT NULL'
        )
        custom_count = cur.fetchone()[0]
        conn.execute('''
            INSERT OR IGNORE INTO "term_glossaries_new"
              (uid, term, description, category, source, official_desc_id,
               alias, icon_path, related_uids, created_at, updated_at)
            SELECT
              uid,
              term,
              description,
              category,
              'custom',
              official_desc_id,
              alias,
              icon_path,
              related_uids,
              created_at,
              updated_at
            FROM "custom_term_glossaries"
            WHERE uid IS NOT NULL
        ''')
        logger.info(f'  ✓ 导入 {custom_count} 条自定义数据')
    else:
        logger.info('  custom_term_glossaries 表不存在，跳过')

    # 步骤 4：DROP 旧表
    logger.info('  步骤 4/5：DROP 旧表 term_glossaries + custom_term_glossaries')
    conn.execute('DROP TABLE IF EXISTS "term_glossaries"')
    conn.execute('DROP TABLE IF EXISTS "custom_term_glossaries"')

    # 步骤 5：RENAME 临时表为正式表名
    logger.info('  步骤 5/5：RENAME term_glossaries_new → term_glossaries')
    conn.execute(
        'ALTER TABLE "term_glossaries_new" RENAME TO "term_glossaries"'
    )

    logger.info(
        f'  ✓ v45 迁移完成：共导入 {official_count} 官方 + '
        f'{custom_count} 自定义 = {official_count + custom_count} 条'
    )


# ══════════════════════════════════════════════════════════════
# 主流程
# ══════════════════════════════════════════════════════════════

def run_migration(db_path: str, dry_run: bool, logger: logging.Logger) -> None:
    start_time = time.time()
    logger.info('═══ v45 schema 迁移工具启动 ═══')
    logger.info(f'数据库: {db_path}')
    logger.info(f'模式: {"DRY-RUN（只打印）" if dry_run else "写入数据库"}')

    if not os.path.exists(db_path):
        logger.error(f'数据库不存在: {db_path}')
        sys.exit(1)

    # 迁移前备份（非 dry-run）
    if not dry_run:
        logger.info('备份数据库...')
        backup_path = backup_db(db_path, logger=logger)
        logger.info(f'  ✓ 备份至: {backup_path}')

    conn = sqlite3.connect(db_path)
    try:
        # 关闭外键约束（迁移期间，与 Drift onUpgrade 一致）
        conn.execute('PRAGMA foreign_keys = OFF')

        before_version = get_user_version(conn)
        logger.info(f'迁移前 user_version = {before_version}')

        if dry_run:
            # dry-run：仅打印计划，不执行
            logger.info('[DRY-RUN] 计划执行 v42/v43/v44/v45 迁移')
            cols = get_columns(conn, 'term_glossaries')
            logger.info(f'  term_glossaries 列: {cols}')
            logger.info(f'  user_version 将更新为 45')
            return

        # 单事务执行所有迁移
        logger.info('开始执行迁移（单事务）...')
        try:
            with conn:  # 单事务，异常自动 ROLLBACK
                migrate_v42(conn, logger)
                migrate_v43(conn, logger)
                migrate_v44(conn, logger)
                migrate_v45(conn, logger)

                # 更新 user_version 到 45
                # 重要：必须更新，否则 App 启动时 Drift 会重新执行 v45 迁移
                # （v45 非幂等，重复执行会因 desc_id 列已不存在而崩溃）
                set_user_version(conn, 45)
                logger.info('  ✓ user_version 更新为 45')
        except Exception:
            # with conn 上下文管理器已自动 ROLLBACK
            logger.error('迁移失败，事务已回滚')
            raise

        after_version = get_user_version(conn)
        logger.info(f'迁移后 user_version = {after_version}')

        # 验证：检查新表结构
        logger.info('═══ 迁移后验证 ═══')
        cols = get_columns(conn, 'term_glossaries')
        logger.info(f'  term_glossaries 列: {cols}')
        cur = conn.execute('SELECT COUNT(*) FROM term_glossaries')
        total = cur.fetchone()[0]
        logger.info(f'  term_glossaries 数据条数: {total}')
        cur = conn.execute(
            "SELECT COUNT(*) FROM term_glossaries WHERE source = 'official'"
        )
        official = cur.fetchone()[0]
        cur = conn.execute(
            "SELECT COUNT(*) FROM term_glossaries WHERE source = 'custom'"
        )
        custom = cur.fetchone()[0]
        logger.info(f'    - official: {official}')
        logger.info(f'    - custom: {custom}')

        # 验证：custom_term_glossaries 应已删除
        if table_exists(conn, 'custom_term_glossaries'):
            logger.error('  ✗ custom_term_glossaries 表仍存在，迁移异常')
        else:
            logger.info('  ✓ custom_term_glossaries 已删除')

        elapsed = time.time() - start_time
        logger.info(f'═══ 完成，总耗时 {elapsed:.2f}s ═══')
    finally:
        conn.close()


def main():
    parser = argparse.ArgumentParser(
        description='v42→v45 schema 迁移（与 Dart onUpgrade 等价）',
    )
    parser.add_argument(
        '--db', default=DEFAULT_DB,
        help=f'SQLite 数据库路径（默认：{DEFAULT_DB}）',
    )
    parser.add_argument(
        '--dry-run', action='store_true',
        help='只打印不写入数据库',
    )
    parser.add_argument(
        '-v', '--verbose', action='store_true',
        help='详细日志模式',
    )
    args = parser.parse_args()

    if args.verbose:
        logging.getLogger().setLevel(logging.DEBUG)

    logger = setup_logging()
    run_migration(args.db, args.dry_run, logger)


if __name__ == '__main__':
    main()
