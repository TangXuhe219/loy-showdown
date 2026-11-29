#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""purge_system_skills.py
物理删除 skills 表中 is_real_skill=0 的系统/测试技能，并同步清理悬空引用。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
设计动机（用户确认 2026-07-25）
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

数据库 skills 表共 1324 行，其中 is_real_skill=0 的系统/测试技能 760 条
（积蓄/等待/逃跑/首领BOSS技能/内部状态反应等）。这些技能：
- 不被 pet_form_skills 引用（backfill_is_real_skill.py 判定依据）
- 不在玩家可见的技能池中
- 占据数据库空间且污染分析报告

本脚本物理删除这些脏数据，从根本上解决"770 个未实现技能"的统计污染问题。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
引用关系处理（审计验证 2026-07-25）
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

删除 is_real_skill=0 的技能前，需同步处理以下引用表：

1. pet_form_skills.skill_uid → 引用 0 条（backfill 已确认）
   策略：如有引用则报错中止（不应出现，是 backfill 判定依据）

2. game_skill_id_maps.game_skill_id → 引用 311 条
   策略：同步删除悬空映射记录（game_skill_id_maps 是 BinData 导入的映射表，
         删除系统技能后这些映射无意义）

3. pet_builds.skill_slot_{1,2,3,4}_uid → 用户数据表
   策略：检查并报告引用数，不自动删除（用户配置数据需用户确认）
   预期：引用 0 条（玩家不应配置系统技能）

4. team_members.skill_slot_{1,2,3,4}_uid / game_skill_id_{1,2,3,4} → 用户数据表
   策略：同 pet_builds，检查并报告，不自动删除

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
安全要求
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

- 单事务执行（BEGIN/COMMIT/ROLLBACK），异常整体回滚
- 导入前调用 backup_db 备份（dry-run 模式跳过）
- 支持 --dry-run 参数（仅预览不写入）
- 删除前检查 pet_form_skills 引用，有引用则中止（保护 backfill 判定依据）
- 用户数据表（pet_builds/team_members）只报告不删除
- 幂等：可重复执行，每次根据当前 is_real_skill 状态删除

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
用法
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

    # 预览模式：仅打印删除计划和引用检查，不写入 DB，不备份
    python tools/purge_system_skills.py --dry-run

    # 正式执行：先备份再单事务删除
    python tools/purge_system_skills.py

    # 指定数据库
    python tools/purge_system_skills.py --db path/to/db.sqlite

依赖：仅 Python 标准库 + backup_db 模块（同目录）
"""

import argparse
import logging
import os
import sqlite3
import sys
from pathlib import Path

# 复用 backup_db 模块（与 backfill_is_real_skill.py 风格一致）
from backup_db import backup_db, DEFAULT_DB


# ══════════════════════════════════════════════════════════════
# 日志配置
# ══════════════════════════════════════════════════════════════

def setup_logging(verbose: bool = False) -> logging.Logger:
    """配置日志：控制台 + 文件（purge_system_skills.log）。"""
    log_fmt = '%(asctime)s [%(levelname)s] %(message)s'
    log_datefmt = '%Y-%m-%d %H:%M:%S'
    logging.basicConfig(
        level=logging.DEBUG if verbose else logging.INFO,
        format=log_fmt,
        datefmt=log_datefmt,
    )
    logger = logging.getLogger('purge_system_skills')

    # 追加文件日志（失败时仅警告，不中断主流程）
    log_file = os.path.join(
        os.path.dirname(os.path.abspath(__file__)), 'purge_system_skills.log'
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
# 引用检查与删除逻辑
# ══════════════════════════════════════════════════════════════

# 用户数据表中的技能引用字段（只报告不删除）
USER_DATA_SKILL_REFS = [
    ('pet_builds', 'skill_slot_1_uid'),
    ('pet_builds', 'skill_slot_2_uid'),
    ('pet_builds', 'skill_slot_3_uid'),
    ('pet_builds', 'skill_slot_4_uid'),
    ('team_members', 'skill_slot_1_uid'),
    ('team_members', 'skill_slot_2_uid'),
    ('team_members', 'skill_slot_3_uid'),
    ('team_members', 'skill_slot_4_uid'),
    ('team_members', 'game_skill_id_1'),
    ('team_members', 'game_skill_id_2'),
    ('team_members', 'game_skill_id_3'),
    ('team_members', 'game_skill_id_4'),
]


def check_references(conn: sqlite3.Connection, logger: logging.Logger) -> dict:
    """检查 is_real_skill=0 技能的引用情况，返回统计字典。

    返回:
        {
            'system_skill_count': int,           # is_real_skill=0 技能总数
            'pfs_refs': int,                     # pet_form_skills 引用数（应为 0）
            'gsim_refs': int,                    # game_skill_id_maps 引用数
            'user_data_refs': {table.col: int},  # 用户数据表引用数
        }
    """
    stats = {
        'system_skill_count': 0,
        'pfs_refs': 0,
        'gsim_refs': 0,
        'user_data_refs': {},
    }

    # is_real_skill=0 技能总数
    cur = conn.execute('SELECT COUNT(*) FROM skills WHERE is_real_skill = 0')
    stats['system_skill_count'] = cur.fetchone()[0]
    logger.info(f'待删除的 is_real_skill=0 技能总数: {stats["system_skill_count"]}')

    if stats['system_skill_count'] == 0:
        logger.info('数据库中无 is_real_skill=0 的技能，无需清理')
        return stats

    # 1. pet_form_skills 引用检查（应为 0，是 backfill 判定依据）
    cur = conn.execute('''
        SELECT COUNT(*) FROM pet_form_skills pfs
        JOIN skills s ON pfs.skill_uid = s.skill_uid
        WHERE s.is_real_skill = 0
    ''')
    stats['pfs_refs'] = cur.fetchone()[0]
    if stats['pfs_refs'] > 0:
        logger.error(
            f'⚠️ pet_form_skills 引用了 {stats["pfs_refs"]} 条 is_real_skill=0 的技能！'
            f'这与 backfill_is_real_skill.py 的判定依据冲突（被引用的技能应为 is_real_skill=1）。'
            f'请先运行 backfill_is_real_skill.py 修正 is_real_skill 标记，再执行清理。'
        )
    else:
        logger.info('✓ pet_form_skills 未引用任何 is_real_skill=0 技能（符合预期）')

    # 2. game_skill_id_maps 引用检查（将同步删除）
    cur = conn.execute('''
        SELECT COUNT(*) FROM game_skill_id_maps gsim
        JOIN skills s ON gsim.game_skill_id = s.game_skill_id
        WHERE s.is_real_skill = 0
    ''')
    stats['gsim_refs'] = cur.fetchone()[0]
    logger.info(
        f'game_skill_id_maps 引用 is_real_skill=0 技能: {stats["gsim_refs"]} 条'
        f'（将同步删除悬空映射）'
    )

    # 3. 用户数据表引用检查（只报告不删除）
    for table, col in USER_DATA_SKILL_REFS:
        # 检查表是否存在
        cur = conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name=?",
            (table,)
        )
        if not cur.fetchone():
            continue
        # 检查字段是否存在
        cur = conn.execute(f'PRAGMA table_info("{table}")')
        cols = [r[1] for r in cur.fetchall()]
        if col not in cols:
            continue
        # 统计引用（通过 skill_uid 或 game_skill_id）
        if 'skill_uid' in col or col.startswith('skill_slot'):
            # 通过 skill_uid 匹配
            cur = conn.execute(f'''
                SELECT COUNT(*) FROM "{table}" t
                JOIN skills s ON t."{col}" = s.skill_uid
                WHERE s.is_real_skill = 0 AND t."{col}" IS NOT NULL AND t."{col}" != ''
            ''')
        else:
            # 通过 game_skill_id 匹配
            cur = conn.execute(f'''
                SELECT COUNT(*) FROM "{table}" t
                JOIN skills s ON t."{col}" = s.game_skill_id
                WHERE s.is_real_skill = 0 AND t."{col}" IS NOT NULL AND t."{col}" != 0
            ''')
        ref_count = cur.fetchone()[0]
        key = f'{table}.{col}'
        stats['user_data_refs'][key] = ref_count
        if ref_count > 0:
            logger.warning(
                f'⚠️ 用户数据表 {key} 引用了 {ref_count} 条 is_real_skill=0 技能'
                f'（用户配置数据，不自动删除，请手动确认）'
            )

    return stats


def purge_system_skills(
    conn: sqlite3.Connection,
    logger: logging.Logger,
    dry_run: bool = False,
) -> dict:
    """执行物理删除：skills 表 + game_skill_id_maps 表（同步清理悬空映射）。

    删除顺序（单事务）：
    1. 检查 pet_form_skills 引用（如有则抛异常回滚）
    2. 删除 game_skill_id_maps 中引用 is_real_skill=0 的映射记录
    3. 删除 skills 中 is_real_skill=0 的记录
    4. 验证：删除后无悬空引用

    返回: 统计字典
    """
    stats = check_references(conn, logger)

    if stats['system_skill_count'] == 0:
        return stats

    # 安全检查：pet_form_skills 不应引用 is_real_skill=0 的技能
    # 这是 backfill_is_real_skill.py 的判定依据，若违反则中止
    if stats['pfs_refs'] > 0:
        raise RuntimeError(
            f'pet_form_skills 引用了 {stats["pfs_refs"]} 条 is_real_skill=0 的技能，'
            f'与 backfill 判定依据冲突。请先运行 backfill_is_real_skill.py 修正标记。'
        )

    if dry_run:
        logger.info('【DryRun 模式】不执行 DELETE，仅预览删除计划')
        logger.info(
            f'预览: 将删除 skills 表 {stats["system_skill_count"]} 行, '
            f'game_skill_id_maps 表 {stats["gsim_refs"]} 行（悬空映射）'
        )
        # 输出系统技能样本（前 20 条）
        cur = conn.execute('''
            SELECT name, category, description FROM skills
            WHERE is_real_skill = 0 LIMIT 20
        ''')
        samples = cur.fetchall()
        if samples:
            logger.info(f'待删除技能样本（前 {len(samples)} 条）:')
            for name, cat, desc in samples:
                desc_short = (desc[:50] + '...') if desc and len(desc) > 50 else (desc or '(空)')
                logger.info(f'  - {name} ({cat}): {desc_short}')
        return stats

    # 单事务执行删除
    # 1. 先删除 game_skill_id_maps 中的悬空映射
    logger.info('── 删除 game_skill_id_maps 中的悬空映射 ──')
    cur = conn.execute('''
        DELETE FROM game_skill_id_maps
        WHERE game_skill_id IN (
            SELECT game_skill_id FROM skills WHERE is_real_skill = 0
        )
    ''')
    gsim_deleted = cur.rowcount
    logger.info(f'  已删除 game_skill_id_maps: {gsim_deleted} 行')
    stats['gsim_deleted'] = gsim_deleted

    # 2. 再删除 skills 中的系统技能
    logger.info('── 删除 skills 表中的 is_real_skill=0 技能 ──')
    cur = conn.execute('DELETE FROM skills WHERE is_real_skill = 0')
    skills_deleted = cur.rowcount
    logger.info(f'  已删除 skills: {skills_deleted} 行')
    stats['skills_deleted'] = skills_deleted

    return stats


# ══════════════════════════════════════════════════════════════
# 验证统计
# ══════════════════════════════════════════════════════════════

def print_verification_stats(conn: sqlite3.Connection, logger: logging.Logger):
    """输出删除后的验证统计。"""
    logger.info('━' * 50)
    logger.info('删除后验证统计')
    logger.info('━' * 50)

    cur = conn.execute('SELECT COUNT(*) FROM skills')
    total = cur.fetchone()[0]
    logger.info(f'skills 总行数: {total}')

    cur = conn.execute(
        'SELECT is_real_skill, COUNT(*) FROM skills '
        'GROUP BY is_real_skill ORDER BY is_real_skill'
    )
    for val, cnt in cur.fetchall():
        label = '真实技能' if val == 1 else '系统内部技能'
        logger.info(f'  is_real_skill={val} ({label}): {cnt} 条')

    # 验证：pet_form_skills 不应有悬空引用
    cur = conn.execute('''
        SELECT COUNT(*) FROM pet_form_skills pfs
        LEFT JOIN skills s ON pfs.skill_uid = s.skill_uid
        WHERE s.skill_uid IS NULL
    ''')
    dangling_pfs = cur.fetchone()[0]
    if dangling_pfs > 0:
        logger.warning(
            f'  ⚠️ pet_form_skills 有 {dangling_pfs} 条悬空引用（skill_uid 在 skills 表中不存在）'
        )
    else:
        logger.info('  ✓ pet_form_skills 无悬空引用')

    # 验证：game_skill_id_maps 不应有悬空引用
    cur = conn.execute('''
        SELECT COUNT(*) FROM game_skill_id_maps gsim
        LEFT JOIN skills s ON gsim.game_skill_id = s.game_skill_id
        WHERE s.game_skill_id IS NULL
    ''')
    dangling_gsim = cur.fetchone()[0]
    if dangling_gsim > 0:
        logger.warning(
            f'  ⚠️ game_skill_id_maps 有 {dangling_gsim} 条悬空引用'
        )
    else:
        logger.info('  ✓ game_skill_id_maps 无悬空引用')


# ══════════════════════════════════════════════════════════════
# 入口
# ══════════════════════════════════════════════════════════════

def main():
    parser = argparse.ArgumentParser(
        description='物理删除 skills 表中 is_real_skill=0 的系统/测试技能'
    )
    parser.add_argument('--db', default=DEFAULT_DB, help='SQLite 数据库路径')
    parser.add_argument('--dry-run', action='store_true', help='仅预览不写入')
    parser.add_argument('--verbose', action='store_true', help='输出 DEBUG 日志')
    args = parser.parse_args()

    logger = setup_logging(args.verbose)

    logger.info('=' * 60)
    logger.info('purge_system_skills.py 启动')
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
        # 检查 is_real_skill 列是否存在
        cur = conn.execute('PRAGMA table_info(skills)')
        cols = [r[1] for r in cur.fetchall()]
        if 'is_real_skill' not in cols:
            logger.error(
                'skills 表缺少 is_real_skill 列，请先运行 v41 schema 迁移：\n'
                '  python tools/_migrate_v41_schema.py\n'
                '然后运行 backfill：\n'
                '  python tools/backfill_is_real_skill.py'
            )
            sys.exit(1)

        conn.execute('BEGIN')
        logger.info('── 开始清理 is_real_skill=0 的系统技能 ──')
        stats = purge_system_skills(conn, logger, args.dry_run)
        conn.execute('COMMIT')
        logger.info('✅ 清理事务已提交')

        # 验证统计（只读，事务已提交）
        if not args.dry_run:
            print_verification_stats(conn, logger)

        logger.info('')
        logger.info('清理完成。')
        if not args.dry_run:
            logger.info(
                f'统计: 删除 skills {stats.get("skills_deleted", 0)} 行, '
                f'删除 game_skill_id_maps {stats.get("gsim_deleted", 0)} 行'
            )
            if stats['user_data_refs']:
                user_ref_total = sum(stats['user_data_refs'].values())
                if user_ref_total > 0:
                    logger.warning(
                        f'⚠️ 用户数据表中仍有 {user_ref_total} 条对已删除技能的引用，'
                        f'请手动检查: {stats["user_data_refs"]}'
                    )

    except Exception as e:
        conn.execute('ROLLBACK')
        logger.error(f'清理失败，事务已回滚: {e}', exc_info=True)
        sys.exit(1)
    finally:
        conn.close()

    logger.info('=' * 60)


if __name__ == '__main__':
    main()
