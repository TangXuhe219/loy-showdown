"""一次性脚本：手动执行 v50→v51 schema 迁移（绕过 Drift onUpgrade）。

用途：
当无法启动 Flutter 应用触发 Drift onUpgrade 时，用此脚本直接执行 v51
schema 迁移，与 lib/data/database.dart 的 onUpgrade `if (from < 51)` 分支
完全等价。与 _migrate_v50_schema.py 机制对称（v50→v51 横向扩展到技能）。

迁移内容（与 database.dart onUpgrade 分支一致）：
  v51 非破坏性：效果名词扩展 — skills 表新增 is_effect_container 列
    + 新建 skill_effects 表（存储拆分后的独立效果条目）
    + 新建 idx_skill_effects_skill_uid 索引

背景（用户确认 2026-07-26）：
与 v50 traits 容器特性机制对称扩展到技能。"折射"技能描述含 18 条
独立效果（按系别追加：光/水/电/草/火/普通/幻/恶/冰/翼/武/虫/龙/幽/机械/萌/毒/地），
反向查找时需按单条 effect_text 匹配术语，而非整条 skill.description。

迁移后已有数据兼容：
- 所有技能 is_effect_container 默认 0（false），UI 不拆分（与 v50 一致）
- skill_effects 表为空，需运行 backfill_effect_container_skills.py
  + parse_skill_effects.py 回填"折射"技能的效果条目

设计要点：
- **幂等性**：使用 ADD COLUMN（已存在则跳过）+ CREATE TABLE IF NOT EXISTS
  + CREATE INDEX IF NOT EXISTS，可重复执行
- **非破坏性**：仅新增列和表，不修改/删除已有数据
- **安全性**：单事务（BEGIN/COMMIT/ROLLBACK），迁移前 backup_db 备份
- **user_version 同步**：迁移完成后 PRAGMA user_version = 51
- **类型一致性**：is_effect_container 使用 INTEGER（与 skills 表其他布尔列
  is_real_skill/is_common/has_effects 等保持一致），而非 BOOLEAN

执行后：种子库 schema 与运行时库（App v51 迁移后）对齐，可被
sync_seed_to_runtime.py 同步。

用法：
    python tools/_migrate_v51_schema.py
    python tools/_migrate_v51_schema.py --db path/to/seed.sqlite
    python tools/_migrate_v51_schema.py --dry-run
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

def setup_logging(verbose: bool = False) -> logging.Logger:
    logging.basicConfig(
        level=logging.DEBUG if verbose else logging.INFO,
        format='%(asctime)s [%(levelname)s] %(message)s',
        datefmt='%Y-%m-%d %H:%M:%S',
    )
    return logging.getLogger('migrate_v51_schema')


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


def get_user_version(conn: sqlite3.Connection) -> int:
    return conn.execute('PRAGMA user_version').fetchone()[0]


def set_user_version(conn: sqlite3.Connection, version: int) -> None:
    conn.execute(f'PRAGMA user_version = {version}')


# ══════════════════════════════════════════════════════════════
# v51 迁移
# ══════════════════════════════════════════════════════════════

def migrate_v51(
    conn: sqlite3.Connection,
    logger: logging.Logger,
    dry_run: bool = False,
) -> None:
    """v51 非破坏性：skills.is_effect_container 列 + skill_effects 表。

    与 lib/data/database.dart 的 onUpgrade `if (from < 51)` 分支等价：
      1. 幂等添加 skills.is_effect_container 列
         （INTEGER NOT NULL DEFAULT 0，标记容器技能）
         注意：使用 INTEGER 而非 BOOLEAN，与 skills 表其他布尔列
         （is_real_skill/is_common/has_effects 等）保持一致
      2. 幂等创建 skill_effects 表（IF NOT EXISTS）
         字段：id/skill_uid(FK)/effect_index/effect_label/effect_text/effect_types
      3. 幂等创建 idx_skill_effects_skill_uid 索引
         （按 skill_uid 查询效果条目，反向查找热路径）

    dry_run=True 时仅打印将要执行的操作，不实际修改数据库。
    """
    logger.info('═══ v51: skills.is_effect_container + skill_effects 表 ═══')

    # 1. 幂等添加 skills.is_effect_container 列
    if not table_exists(conn, 'skills'):
        logger.warning('  表 skills 不存在，跳过添加列 is_effect_container')
    else:
        cols = get_columns(conn, 'skills')
        if 'is_effect_container' in cols:
            logger.info('  ✓ 列 skills.is_effect_container 已存在，跳过')
        elif dry_run:
            logger.info(
                '  [DryRun] 将添加列 skills.is_effect_container '
                '(INTEGER NOT NULL DEFAULT 0)'
            )
        else:
            conn.execute(
                'ALTER TABLE "skills" ADD COLUMN "is_effect_container" '
                'INTEGER NOT NULL DEFAULT 0'
            )
            logger.info('  ✓ 添加列 skills.is_effect_container')

    # 2. 幂等创建 skill_effects 表（IF NOT EXISTS）
    #
    # 表结构（与 lib/data/tables/skill_effects.dart 一致）：
    # - id: 自增主键
    # - skill_uid: 外键引用 skills.skill_uid，ON DELETE CASCADE
    # - effect_index: 条目序号（从 0 开始）
    # - effect_label: 条目标签（默认空字符串）
    # - effect_text: 完整条目文本
    # - effect_types: JSON 数组字符串（默认 '[]'）
    if table_exists(conn, 'skill_effects'):
        logger.info('  ✓ skill_effects 表已存在，跳过')
    elif dry_run:
        logger.info('  [DryRun] 将创建 skill_effects 表')
    else:
        conn.execute('''
            CREATE TABLE IF NOT EXISTS skill_effects (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              skill_uid TEXT NOT NULL REFERENCES skills(skill_uid) ON DELETE CASCADE,
              effect_index INTEGER NOT NULL,
              effect_label TEXT NOT NULL DEFAULT '',
              effect_text TEXT NOT NULL,
              effect_types TEXT NOT NULL DEFAULT '[]'
            )
        ''')
        logger.info('  ✓ 创建 skill_effects 表')

    # 3. 幂等创建 idx_skill_effects_skill_uid 索引
    if dry_run:
        logger.info('  [DryRun] 将确保索引 idx_skill_effects_skill_uid 存在')
    else:
        conn.execute(
            'CREATE INDEX IF NOT EXISTS idx_skill_effects_skill_uid '
            'ON skill_effects(skill_uid)'
        )
        logger.info('  ✓ 索引 idx_skill_effects_skill_uid 已确保存在')


# ══════════════════════════════════════════════════════════════
# 入口
# ══════════════════════════════════════════════════════════════

def main():
    parser = argparse.ArgumentParser(
        description='v51 schema 迁移：skills.is_effect_container + skill_effects 表'
    )
    parser.add_argument('--db', default=DEFAULT_DB, help='SQLite 数据库路径')
    parser.add_argument('--dry-run', action='store_true', help='仅预览不写入')
    parser.add_argument('--verbose', action='store_true', help='输出 DEBUG 日志')
    args = parser.parse_args()

    logger = setup_logging(args.verbose)

    logger.info('=' * 60)
    logger.info('_migrate_v51_schema.py 启动')
    logger.info('=' * 60)
    logger.info(f'数据库: {args.db}')
    logger.info(f'DryRun 模式: {args.dry_run}')

    # 校验路径
    if not os.path.exists(args.db):
        logger.error(f'数据库文件不存在: {args.db}')
        sys.exit(1)

    # 备份（dry-run 跳过）
    if not args.dry_run:
        backup_path = backup_db(args.db, logger)
        if backup_path:
            logger.info(f'已备份数据库到: {backup_path}')
        else:
            logger.warning('备份失败，但继续执行')

    # 单事务执行
    conn = sqlite3.connect(args.db, isolation_level=None)
    try:
        current_version = get_user_version(conn)
        logger.info(f'当前 user_version: {current_version}')

        if current_version >= 51:
            logger.info('user_version 已 >= 51，schema 可能已迁移。仍执行幂等检查...')

        conn.execute('BEGIN')
        logger.info('── 开始 v51 schema 迁移 ──')
        migrate_v51(conn, logger, args.dry_run)
        conn.execute('COMMIT')
        logger.info('✅ 迁移事务已提交')

        # 更新 user_version（独立事务）
        if not args.dry_run:
            if current_version < 51:
                conn.execute('BEGIN')
                set_user_version(conn, 51)
                conn.execute('COMMIT')
                logger.info(f'✓ user_version 已更新: {current_version} → 51')
            else:
                logger.info(f'  user_version 已 >= 51，不更新')
        else:
            logger.info('【DryRun 模式】不更新 user_version')

        logger.info('')
        logger.info('v51 schema 迁移完成。')
        logger.info(
            '后续步骤：运行 backfill_effect_container_skills.py + parse_skill_effects.py '
            '回填容器技能标记和效果条目'
        )

    except Exception as e:
        conn.execute('ROLLBACK')
        logger.error(f'迁移失败，事务已回滚: {e}', exc_info=True)
        sys.exit(1)
    finally:
        conn.close()


if __name__ == '__main__':
    main()
