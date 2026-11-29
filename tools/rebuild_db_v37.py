#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""rebuild_db_v37.py
清空种子 DB 中除复合键（pokedex_no + pet_name + form_name）+ form_uid 之外的所有数据。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
适用场景
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

客户端进入安全模式（孤儿节点/悬空引用），或游戏大版本更新后需全量重导入时，
先运行本脚本清空残损数据，再依次执行：
  merge_bwiki_v37.py → import_bindata_v37.py → backfill_fk_v37.py → data_validator.py

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
保留字段（红线保护）
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

pet_forms 表仅保留以下 4 个字段，其余全部清空：
  - pokedex_no（INT NOT NULL）        ← 复合键组件
  - pet_name（TEXT NOT NULL）         ← 复合键组件
  - form_name（TEXT NOT NULL DEFAULT ''） ← 复合键组件
  - form_uid（TEXT NOT NULL UNIQUE）  ← 稳定哈希，保留以维持外键引用目标

清空策略（按列约束分类）：
  - nullable 列 → SET NULL
  - NOT NULL 有默认值列 → SET 默认值
  - NOT NULL 无默认值列 → SET 占位值（primary_type='normal'，六维种族值=0）

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
安全保证
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

- 单事务写入（BEGIN/COMMIT/ROLLBACK），异常整体回滚
- 导入前自动调用 backup_db 备份（dry-run 模式跳过）
- --dry-run 预检模式：仅打印将清空的表和保留的行数，不实际执行
- 红线断言：UPDATE pet_forms 后受影响行数等于预期行数，防止误清空
- 清空顺序：先子表后父表，避免外键约束冲突

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
用法
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

    # 预检模式：仅打印统计，不写入 DB，不备份
    python tools/rebuild_db_v37.py --dry-run

    # 正式清空：先备份再单事务清空
    python tools/rebuild_db_v37.py

    # 指定数据库路径
    python tools/rebuild_db_v37.py --db path/to/db.sqlite

    # 跳过备份（已在其他地方备份过时使用）
    python tools/rebuild_db_v37.py --no-backup

依赖：仅 Python 标准库 + backup_db 模块（同目录）

关联规范：temp_references/docs/数据编辑器与重建规范_v1.md §3.4
"""

import argparse
import logging
import os
import sqlite3
import sys
from datetime import datetime
from typing import Optional

# 复用 backup_db 模块
from backup_db import backup_db, DEFAULT_DB


# ══════════════════════════════════════════════════════════════
# 常量定义
# ══════════════════════════════════════════════════════════════

# 日志格式
_LOG_FMT = '%(asctime)s [%(levelname)s] %(message)s'
_LOG_DATEFMT = '%Y-%m-%d %H:%M:%S'

# pet_forms 表清空 SQL（按列约束分类）
#
# 保留字段：pokedex_no, pet_name, form_name, form_uid
# nullable 列 → NULL
# NOT NULL 有默认值列 → 默认值
# NOT NULL 无默认值列 → 占位值
PET_FORMS_CLEAR_SQL = """
UPDATE pet_forms SET
    packet_form_id = NULL,
    semantic_form_id = NULL,
    obtainable = 1,
    form_type = 'default',
    primary_type = 'normal',
    secondary_type = NULL,
    family_id = NULL,
    description = '',
    evolution_stage = NULL,
    evolves_from_uid = NULL,
    hp = 0,
    attack = 0,
    magic_attack = 0,
    defense = 0,
    magic_defense = 0,
    speed = 0,
    trait_uid = NULL,
    has_shiny = 0,
    sprite_url = NULL,
    shiny_sprite_url = NULL,
    icon_url = NULL,
    height_min = NULL,
    height_max = NULL,
    weight_min = NULL,
    weight_max = NULL,
    star_value = NULL,
    review_price = NULL,
    stat_total = NULL,
    gender_ratio = NULL,
    egg_group = NULL,
    talent_list = NULL,
    topic_list = NULL,
    game_pet_id = NULL,
    game_form_id = NULL
"""

# 清空顺序：先子表后父表（避免外键约束冲突）
# 注意：app_meta 仅清除 seed_initialized 标记，保留表结构和其余键值
TABLES_TO_TRUNCATE = [
    # ── 精灵-技能关联表（依赖 pet_forms + skills）──
    'pet_form_skills',
    # ── 精灵手工字段表（1:1 关联 pet_forms）──
    'pet_form_manual_overrides',
    # ── 技能表（被 pet_form_skills 引用，但已先清空关联表）──
    'skills',
    # ── 特性表（被 pet_forms.trait_uid 引用，但 pet_forms 已 UPDATE 为 NULL）──
    'traits',
    # ── ID 映射表 ──
    'game_skill_id_maps',
    'game_pet_id_maps',
    # ── 属性克制表 ──
    'type_matchups',
    'types',
    # ── 术语表 ──
    'term_glossaries',
    # ── 用户数据表（安全模式下数据可能不一致，一并清空）──
    'battle_turns',
    'battles',
    'team_members',
    'teams',
    'pet_builds',
    'match_report_queues',
]


def get_row_counts(conn: sqlite3.Connection) -> dict:
    """获取所有业务表的当前行数（用于 dry-run 预检和日志记录）。

    Returns:
        {table_name: row_count, ...}
    """
    counts = {}
    # pet_forms 单独统计（不清空，只 UPDATE）
    counts['pet_forms'] = conn.execute(
        'SELECT COUNT(*) FROM pet_forms'
    ).fetchone()[0]
    # 其余表统计行数
    for table in TABLES_TO_TRUNCATE:
        try:
            counts[table] = conn.execute(
                f'SELECT COUNT(*) FROM {table}'
            ).fetchone()[0]
        except sqlite3.OperationalError as e:
            # 表不存在时记录 -1，不中断
            counts[table] = f'<error: {e}>'
    # app_meta 单独统计
    try:
        counts['app_meta (seed_initialized)'] = conn.execute(
            "SELECT COUNT(*) FROM app_meta WHERE key = 'seed_initialized'"
        ).fetchone()[0]
    except sqlite3.OperationalError:
        counts['app_meta (seed_initialized)'] = '<error: table not found>'
    return counts


def rebuild_db(
    db_path: str,
    logger: logging.Logger,
    dry_run: bool = False,
    no_backup: bool = False,
) -> bool:
    """清空种子 DB 数据，保留 pet_forms 复合键 + form_uid。

    Args:
        db_path: SQLite 数据库文件路径
        logger: 日志记录器
        dry_run: True 时仅打印预检结果，不实际写入
        no_backup: True 时跳过 backup_db 备份

    Returns:
        True 成功，False 失败
    """
    logger.info('=' * 60)
    logger.info(
        f'数据重建任务启动 {datetime.now().isoformat(timespec="seconds")}'
    )
    logger.info(f'数据库: {db_path}')
    logger.info(f'模式: {"DRY-RUN（预检）" if dry_run else "正式清空"}')
    logger.info(f'备份: {"跳过" if no_backup else "自动备份"}')
    logger.info('=' * 60)

    # ── 1. 备份 ──
    if not dry_run and not no_backup:
        backup_path = backup_db(db_path, logger)
        if backup_path is None:
            logger.error('备份失败，中止清空操作')
            return False
        logger.info(f'备份完成: {backup_path}')
    elif dry_run:
        logger.info('[DRY-RUN] 跳过备份')
    elif no_backup:
        logger.info('已指定 --no-backup，跳过备份')

    # ── 2. 连接数据库 ──
    try:
        conn = sqlite3.connect(db_path)
        conn.execute('PRAGMA foreign_keys = OFF')  # 清空时关闭外键约束检查
    except sqlite3.Error as e:
        logger.error(f'连接数据库失败: {e}')
        return False

    try:
        # ── 3. 预检：统计当前行数 ──
        before_counts = get_row_counts(conn)
        logger.info('-' * 40)
        logger.info('清空前各表行数:')
        for table, count in before_counts.items():
            logger.info(f'  {table}: {count}')

        # 验证 pet_forms 有数据（防止空库误操作）
        pet_forms_count = before_counts.get('pet_forms', 0)
        if not isinstance(pet_forms_count, int) or pet_forms_count == 0:
            logger.error(
                f'pet_forms 表为空或无法读取 ({pet_forms_count})，'
                '无法执行重建（需要至少 1 行复合键数据）'
            )
            return False

        if dry_run:
            logger.info('-' * 40)
            logger.info('[DRY-RUN] 将执行以下操作:')
            logger.info(f'  1. UPDATE pet_forms: 清空 {pet_forms_count} 行的非红线字段')
            for i, table in enumerate(TABLES_TO_TRUNCATE, start=2):
                count = before_counts.get(table, '?')
                logger.info(f'  {i}. DELETE FROM {table}: 清空 {count} 行')
            logger.info(
                f'  {len(TABLES_TO_TRUNCATE) + 2}. '
                "DELETE FROM app_meta WHERE key = 'seed_initialized'"
            )
            logger.info('-' * 40)
            logger.info('[DRY-RUN] 预检完成，未写入任何数据')
            return True

        # ── 4. 正式清空：单事务 ──
        logger.info('-' * 40)
        logger.info('开始单事务清空...')
        conn.execute('BEGIN')

        # 4.1 先清空子表（避免外键约束冲突）
        for table in TABLES_TO_TRUNCATE:
            count = before_counts.get(table, 0)
            if not isinstance(count, int):
                logger.warning(f'跳过 {table}（无法读取行数）')
                continue
            conn.execute(f'DELETE FROM {table}')
            logger.info(f'  ✓ DELETE FROM {table}: 已清空 {count} 行')

        # 4.2 UPDATE pet_forms（保留复合键 + form_uid）
        cursor = conn.execute(PET_FORMS_CLEAR_SQL)
        affected = cursor.rowcount
        if affected != pet_forms_count:
            # 红线断言：受影响行数必须等于 pet_forms 总行数
            conn.execute('ROLLBACK')
            logger.error(
                f'红线断言失败: UPDATE pet_forms 影响 {affected} 行，'
                f'但预期 {pet_forms_count} 行，已回滚'
            )
            return False
        logger.info(
            f'  ✓ UPDATE pet_forms: 已清空 {affected} 行的非红线字段'
        )

        # 4.3 清除 seed_initialized 标记（关键步骤，否则 checkAndInitialize 会跳过导入）
        conn.execute(
            "DELETE FROM app_meta WHERE key = 'seed_initialized'"
        )
        logger.info("  ✓ DELETE FROM app_meta WHERE key = 'seed_initialized'")

        # ── 5. 提交事务 ──
        conn.execute('COMMIT')
        logger.info('-' * 40)
        logger.info('事务已提交，清空完成')

        # ── 6. 验证：统计清空后行数 ──
        after_counts = get_row_counts(conn)
        logger.info('-' * 40)
        logger.info('清空后各表行数:')
        for table, count in after_counts.items():
            logger.info(f'  {table}: {count}')

        # 验证 pet_forms 仍保留所有行（仅清空字段，不删行）
        after_pet_forms = after_counts.get('pet_forms', 0)
        if after_pet_forms != pet_forms_count:
            logger.error(
                f'验证失败: pet_forms 清空后行数 {after_pet_forms}，'
                f'但清空前 {pet_forms_count}（应相等）'
            )
            return False

        logger.info('-' * 40)
        logger.info('✓ 数据重建清空阶段完成')
        logger.info('  接下来请依次执行:')
        logger.info('  1. python tools/merge_bwiki_v37.py     # 从 Bwiki 完整导入')
        logger.info('  2. python tools/import_bindata_v37.py  # 从 pak 完整抓取填充')
        logger.info('  3. python tools/backfill_fk_v37.py     # 外键回填')
        logger.info('  4. python tools/data_validator.py      # 全量交叉验证')
        logger.info('=' * 60)

        return True

    except sqlite3.Error as e:
        # 异常时回滚
        try:
            conn.execute('ROLLBACK')
            logger.error(f'事务已回滚: {e}')
        except sqlite3.Error:
            logger.error(f'事务回滚失败: {e}')
        return False
    finally:
        conn.close()


def main():
    parser = argparse.ArgumentParser(
        description='清空种子 DB 数据（保留 pet_forms 复合键 + form_uid），'
        '为全量重导入做准备'
    )
    parser.add_argument(
        '--db',
        default=DEFAULT_DB,
        help=f'SQLite 文件路径（默认 {DEFAULT_DB}）',
    )
    parser.add_argument(
        '--dry-run',
        action='store_true',
        help='仅打印预检结果，不实际写入',
    )
    parser.add_argument(
        '--no-backup',
        action='store_true',
        help='跳过 backup_db 备份（已在其他地方备份过时使用）',
    )
    parser.add_argument(
        '-v', '--verbose',
        action='store_true',
        help='DEBUG 级别日志',
    )
    args = parser.parse_args()

    # 配置日志：控制台 + 文件
    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.INFO,
        format=_LOG_FMT,
        datefmt=_LOG_DATEFMT,
    )
    logger = logging.getLogger('rebuild_db_v37')

    # 追加文件日志
    log_file = os.path.join(
        os.path.dirname(os.path.abspath(__file__)), 'rebuild_db_v37.log'
    )
    try:
        fh = logging.FileHandler(log_file, encoding='utf-8')
        fh.setLevel(logging.DEBUG if args.verbose else logging.INFO)
        fh.setFormatter(logging.Formatter(_LOG_FMT, datefmt=_LOG_DATEFMT))
        logging.getLogger().addHandler(fh)
    except OSError as e:
        logger.warning(f'无法创建日志文件 {log_file}: {e}，仅输出到控制台')

    # 校验数据库文件存在
    if not os.path.exists(args.db):
        logger.error(f'数据库文件不存在: {args.db}')
        sys.exit(1)

    # 执行清空
    success = rebuild_db(
        db_path=args.db,
        logger=logger,
        dry_run=args.dry_run,
        no_backup=args.no_backup,
    )

    if not success:
        logger.error('数据重建清空失败')
        sys.exit(1)


if __name__ == '__main__':
    main()
