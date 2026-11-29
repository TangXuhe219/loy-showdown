#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""backfill_skill_id_maps_from_skills.py

从 skills 表补充 game_skill_id_maps 表中缺失的映射记录。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
背景（2026-07-28 发现）
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

rebuild_id_maps_v2.py 从 moves.json 按中文名匹配建立 game_skill_id_maps，
但 moves.json 中部分 game_skill_id 的 zh_name 是描述文本而非正式技能名
（如 7130150 的 zh_name="减伤70%，巧变：毒系状态技能，应对攻击。"），
导致这些 ID 无法通过名字匹配到本地 skills 表。

同时，本地 skills 表的 game_skill_id 字段通过其他 backfill 脚本填充，
存的是 NPC 版本/旧版 ID（如 7000320=防御），而 game_skill_id_maps 表
只存了玩家版本 ID（如 7020780=防御）。阵容码中可能使用 NPC 版本 ID，
导致导入时 findLocalSkillUidByGameId 返回 null。

本脚本：
- 从 skills 表提取所有有 game_skill_id 但 game_skill_id_maps 表无对应记录的技能
- 直接补充映射记录（game_skill_id → skill_uid）
- 仅处理 is_real_skill=1 且 is_effect_container=0 的真实技能
- is_player_version 按 702 前缀规则判断（与 rebuild_id_maps_v2.py 一致）

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
安全要求
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

- 单事务执行（BEGIN/COMMIT/ROLLBACK），异常整体回滚
- 正式执行前调用 backup_db 备份（dry-run 模式跳过）
- 支持 --dry-run 参数（仅预览不写入）
- 不修改 skills 表（只读取 game_skill_id / skill_uid）
- 不修改已有的 game_skill_id_maps 记录（只 INSERT 新记录）

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
用法
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

    # 预览模式
    python tools/backfill_skill_id_maps_from_skills.py --dry-run

    # 正式执行
    python tools/backfill_skill_id_maps_from_skills.py

依赖：仅 Python 标准库 + backup_db 模块（同目录）
"""

import argparse
import logging
import os
import sqlite3
import sys
import time

from backup_db import backup_db, DEFAULT_DB


# ══════════════════════════════════════════════════════════════
# 常量配置
# ══════════════════════════════════════════════════════════════

# 技能 702 前缀规则常量（与 rebuild_id_maps_v2.py 一致）
SKILL_PLAYER_PREFIX_MIN = 7020000
SKILL_PLAYER_PREFIX_MAX = 7030000  # exclusive

# 日志文件路径
LOG_PATH = os.path.join(
    os.path.dirname(os.path.abspath(__file__)),
    'backfill_skill_id_maps_from_skills.log',
)


# ══════════════════════════════════════════════════════════════
# 日志配置
# ══════════════════════════════════════════════════════════════

def setup_logging(verbose: bool = False) -> logging.Logger:
    """配置日志：控制台 + 文件（追加模式）。"""
    logger = logging.getLogger('backfill_skill_id_maps')
    logger.setLevel(logging.DEBUG if verbose else logging.INFO)
    logger.handlers.clear()

    fmt = logging.Formatter(
        '%(asctime)s [%(levelname)s] %(message)s',
        datefmt='%Y-%m-%d %H:%M:%S',
    )

    console_handler = logging.StreamHandler(sys.stdout)
    console_handler.setLevel(logging.DEBUG if verbose else logging.INFO)
    console_handler.setFormatter(fmt)
    logger.addHandler(console_handler)

    try:
        file_handler = logging.FileHandler(LOG_PATH, encoding='utf-8')
        file_handler.setLevel(logging.DEBUG)
        file_handler.setFormatter(fmt)
        logger.addHandler(file_handler)
    except OSError as e:
        logger.warning(f'无法创建日志文件 {LOG_PATH}: {e}，仅输出到控制台')

    return logger


# ══════════════════════════════════════════════════════════════
# 主流程
# ══════════════════════════════════════════════════════════════

def verify_schema(conn: sqlite3.Connection, logger: logging.Logger) -> bool:
    """验证表结构和必要列存在。"""
    tables_to_check = [
        ('game_skill_id_maps', ['game_skill_id', 'local_skill_uid', 'is_player_version']),
        ('skills', ['skill_uid', 'name', 'game_skill_id', 'is_real_skill', 'is_effect_container']),
    ]
    for table, required_cols in tables_to_check:
        cnt = conn.execute(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name=?",
            (table,),
        ).fetchone()[0]
        if cnt == 0:
            logger.error(f'表 {table} 不存在')
            return False
        cols = [r[1] for r in conn.execute(f'PRAGMA table_info({table})').fetchall()]
        for col in required_cols:
            if col not in cols:
                logger.error(f'表 {table} 缺少列 {col}（当前列: {cols}）')
                return False
    logger.info('  Schema 校验通过')
    return True


def collect_missing_mappings(
    conn: sqlite3.Connection,
    logger: logging.Logger,
) -> list[tuple[int, str, int, str]]:
    """收集 skills 表中有 game_skill_id 但 game_skill_id_maps 无对应记录的技能。

    返回：[(game_skill_id, skill_uid, is_player_version, skill_name), ...]

    筛选条件：
    - skills.game_skill_id IS NOT NULL AND > 0
    - skills.is_real_skill = 1（仅真实技能）
    - skills.is_effect_container = 0（排除效果容器）
    - game_skill_id_maps 表中无该 game_skill_id 的记录
    """
    cur = conn.execute("""
        SELECT s.game_skill_id, s.skill_uid, s.name
        FROM skills s
        WHERE s.game_skill_id IS NOT NULL
          AND s.game_skill_id > 0
          AND s.is_real_skill = 1
          AND s.is_effect_container = 0
          AND NOT EXISTS (
            SELECT 1 FROM game_skill_id_maps g
            WHERE g.game_skill_id = s.game_skill_id
          )
        ORDER BY s.game_skill_id
    """)

    rows: list[tuple[int, str, int, str]] = []
    for game_skill_id, skill_uid, name in cur.fetchall():
        is_player = 1 if SKILL_PLAYER_PREFIX_MIN <= game_skill_id < SKILL_PLAYER_PREFIX_MAX else 0
        rows.append((game_skill_id, skill_uid, is_player, name))

    return rows


def main():
    parser = argparse.ArgumentParser(
        description='从 skills 表补充 game_skill_id_maps 表中缺失的映射记录'
    )
    parser.add_argument(
        '--db', default=DEFAULT_DB,
        help=f'SQLite 数据库路径（默认: {DEFAULT_DB}）',
    )
    parser.add_argument(
        '--dry-run', action='store_true',
        help='预览模式：仅打印统计，不写入 DB，不备份',
    )
    parser.add_argument(
        '--verbose', action='store_true',
        help='DEBUG 级别日志',
    )
    args = parser.parse_args()

    logger = setup_logging(args.verbose)

    logger.info('=' * 60)
    logger.info('backfill_skill_id_maps_from_skills 启动')
    logger.info(f'  DB: {args.db}')
    logger.info(f'  DryRun: {args.dry_run}')
    logger.info('=' * 60)

    start_time = time.time()

    if not os.path.exists(args.db):
        logger.error(f'数据库不存在: {args.db}')
        sys.exit(1)

    conn = sqlite3.connect(args.db)
    try:
        if not verify_schema(conn, logger):
            sys.exit(1)

        # 1. 收集缺失的映射
        missing = collect_missing_mappings(conn, logger)
        before_count = conn.execute(
            'SELECT COUNT(*) FROM game_skill_id_maps'
        ).fetchone()[0]

        logger.info(f'  映射表当前记录数: {before_count}')
        logger.info(f'  待补充映射数: {len(missing)}')

        # 2. 分类统计
        player_count = sum(1 for _, _, p, _ in missing if p == 1)
        npc_count = sum(1 for _, _, p, _ in missing if p == 0)
        logger.info(f'    玩家版本 (702 前缀): {player_count}')
        logger.info(f'    NPC/其他版本: {npc_count}')

        # 3. 打印前20个样例
        if missing:
            logger.info(f'  前 {min(20, len(missing))} 个待补充映射:')
            for gid, uid, is_p, name in missing[:20]:
                logger.info(f'    game_skill_id={gid} -> skill_uid={uid[:12]}... '
                           f'(is_player={is_p}, name={name})')

        if not missing:
            logger.info('  无需补充，映射表已完整')
            return

        if args.dry_run:
            logger.info(f'  [DryRun] 将写入 {len(missing)} 行到 game_skill_id_maps')
            return

        # 4. 备份数据库
        backup_db(args.db, logger)

        # 5. 单事务执行补充
        logger.info('── 开始事务 ──')
        conn.execute('BEGIN')
        try:
            conn.executemany(
                'INSERT INTO game_skill_id_maps '
                '(game_skill_id, local_skill_uid, is_player_version) '
                'VALUES (?, ?, ?)',
                [(gid, uid, is_p) for gid, uid, is_p, _ in missing],
            )
            conn.execute('COMMIT')
            logger.info('── 已提交事务 ──')
        except Exception as e:
            conn.execute('ROLLBACK')
            logger.error(f'事务失败，已回滚: {e}', exc_info=True)
            raise

        # 6. 验证结果
        after_count = conn.execute(
            'SELECT COUNT(*) FROM game_skill_id_maps'
        ).fetchone()[0]
        logger.info(f'  补充后记录数: {after_count} (新增 {after_count - before_count})')

        # 7. 验证用户报告的关键 ID
        target_ids = [7050160, 7050210, 7130150, 7120090]
        logger.info(f'  关键 ID 验证:')
        for gid in target_ids:
            row = conn.execute(
                'SELECT local_skill_uid, is_player_version '
                'FROM game_skill_id_maps WHERE game_skill_id = ?',
                (gid,),
            ).fetchone()
            if row:
                logger.info(f'    {gid}: skill_uid={row[0][:12]}... is_player={row[1]}')
            else:
                logger.warning(f'    {gid}: 仍未写入！')

    finally:
        conn.close()

    elapsed = time.time() - start_time
    logger.info('=' * 60)
    logger.info(f'backfill_skill_id_maps_from_skills 完成 (耗时 {elapsed:.1f}s)')
    logger.info('=' * 60)


if __name__ == '__main__':
    main()
