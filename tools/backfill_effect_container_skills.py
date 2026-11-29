#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""backfill_effect_container_skills.py
回填 skills.is_effect_container 字段：标记"多效果容器技能"。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
适用场景
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

v51 schema 迁移已为 skills 表新增 is_effect_container 列，
DEFAULT 0 使所有旧数据被保守标记为非容器技能。本脚本根据
[EFFECT_CONTAINER_SKILL_NAMES] 白名单精确回填，将多效果容器技能
（描述包含十多条独立效果，按分号/换行分隔）标记为 is_effect_container=1。

与 backfill_effect_container_traits.py 机制对称（v50→v51 横向扩展到技能）。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
多效果容器技能定义
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

此类技能的描述包含多条独立效果（按分号/换行分隔），如：
- "折射"（18 种系别追加效果）：
  光系：30%魔攻；水系：全技能减少1点能耗；电系：+20速度；...
  地系：速度-40，连击-2（对手）。

反向查找时按 skill_effects 表的 effect_text 单条匹配术语，
而非按 skill.description 整条匹配，让用户看到具体命中哪条效果。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
安全要求
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

- 单事务执行（BEGIN/COMMIT/ROLLBACK），异常整体回滚
- 导入前调用 backup_db 备份（dry-run 模式跳过）
- 支持 --dry-run 参数（仅预览不写入）
- 仅更新 is_effect_container 字段，红线字段（name/description 等）不修改
- 幂等：可重复执行，每次根据白名单重新判定

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
用法
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

    # 预览模式：仅打印统计，不写入 DB，不备份
    python tools/backfill_effect_container_skills.py --dry-run

    # 正式执行：先备份再单事务写入
    python tools/backfill_effect_container_skills.py

依赖：仅 Python 标准库 + backup_db 模块（同目录）
"""

import argparse
import logging
import os
import sqlite3
import sys
from pathlib import Path

from backup_db import backup_db, DEFAULT_DB


# ══════════════════════════════════════════════════════════════
# 多效果容器技能白名单
# ══════════════════════════════════════════════════════════════

# 用户确认（2026-07-26 v51）：
# 当前仅"折射"一个技能属于多效果容器技能。
# 该技能描述结构为"引导句 + 多条 `X系：效果；` 形式的独立效果"，
# 共 18 条系别追加效果（光/水/电/草/火/普通/幻/恶/冰/翼/武/虫/龙/幽/机械/萌/毒/地）。
#
# 扩展点：未来若有新技能也属于多效果容器结构（如同格式描述的多分支效果），
# 只需将技能名加入此列表即可。配套需要运行 parse_skill_effects.py
# 将描述拆分为 skill_effects 表条目。
#
# 不使用程序化识别（如"含 ≥5 个分号"）的原因：
# - 部分普通技能描述也含多个分号（如多句说明），但语义上属于单一效果
# - 白名单方式更安全、可控，避免误标记导致反向查找逻辑分支错误
EFFECT_CONTAINER_SKILL_NAMES = [
    '折射',
]


# ══════════════════════════════════════════════════════════════
# 日志配置
# ══════════════════════════════════════════════════════════════

def setup_logging(verbose: bool = False) -> logging.Logger:
    """配置日志：控制台 + 文件（backfill_effect_container_skills.log）。"""
    log_fmt = '%(asctime)s [%(levelname)s] %(message)s'
    log_datefmt = '%Y-%m-%d %H:%M:%S'
    logging.basicConfig(
        level=logging.DEBUG if verbose else logging.INFO,
        format=log_fmt,
        datefmt=log_datefmt,
    )
    logger = logging.getLogger('backfill_effect_container_skills')

    log_file = os.path.join(
        os.path.dirname(os.path.abspath(__file__)),
        'backfill_effect_container_skills.log',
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
# 回填逻辑
# ══════════════════════════════════════════════════════════════

# SQL: 仅更新 is_effect_container 字段（红线字段 name/description 不修改）
# WHERE 条件使用 name 精确定位行
UPDATE_IS_EFFECT_CONTAINER_SQL = '''
UPDATE skills SET is_effect_container = ? WHERE name = ?
'''


def backfill_effect_container_skills(
    conn: sqlite3.Connection,
    logger: logging.Logger,
    dry_run: bool = False,
) -> dict:
    """回填 skills.is_effect_container 字段。

    判定规则：
      - name ∈ EFFECT_CONTAINER_SKILL_NAMES → is_effect_container=1
      - 其他 → is_effect_container=0（重置非白名单的旧标记，保证幂等）

    返回: 统计字典 {total, container_count, updated_to_1, updated_to_0}
    """
    stats = {
        'total': 0,
        'container_count': 0,
        'updated_to_1': 0,
        'updated_to_0': 0,
    }

    # 查询所有技能并统计总数
    # 注意：skills 表可能有同名技能（不同 game_skill_id），
    # 但白名单匹配按 name，所有同名行都会被更新
    cur = conn.execute('SELECT skill_uid, name FROM skills')
    all_skills = cur.fetchall()
    stats['total'] = len(all_skills)

    # 找出白名单中的技能（实际存在于数据库的）
    container_skills_in_db = []
    for suid, sname in all_skills:
        if sname in EFFECT_CONTAINER_SKILL_NAMES:
            container_skills_in_db.append((suid, sname))
    stats['container_count'] = len(container_skills_in_db)

    # 检查白名单中的技能是否都存在
    found_names = {sname for _, sname in container_skills_in_db}
    missing_names = set(EFFECT_CONTAINER_SKILL_NAMES) - found_names
    if missing_names:
        logger.warning(
            f'⚠️ 白名单中以下技能在数据库中不存在: {sorted(missing_names)}'
        )

    logger.info(
        f'判定结果: 总 {stats["total"]} 条技能, '
        f'容器技能 {stats["container_count"]} 条 '
        f'(白名单 {len(EFFECT_CONTAINER_SKILL_NAMES)} 个, '
        f'实际命中 {len(container_skills_in_db)} 个)'
    )
    for suid, sname in container_skills_in_db:
        logger.info(f'  ✓ {sname} (skill_uid={suid})')

    if dry_run:
        logger.info('【DryRun 模式】不执行 UPDATE，仅预览判定结果')
        return stats

    # 单事务批量 UPDATE
    # 1. 先重置所有技能为 is_effect_container=0（保证幂等）
    cur = conn.execute('UPDATE skills SET is_effect_container = 0')
    stats['updated_to_0'] = cur.rowcount
    logger.info(f'已重置 {stats["updated_to_0"]} 行为 is_effect_container=0')

    # 2. 再将白名单中的技能标记为 1
    for sname in EFFECT_CONTAINER_SKILL_NAMES:
        cur = conn.execute(UPDATE_IS_EFFECT_CONTAINER_SQL, (1, sname))
        stats['updated_to_1'] += cur.rowcount
    logger.info(f'已标记 {stats["updated_to_1"]} 行为 is_effect_container=1')

    return stats


# ══════════════════════════════════════════════════════════════
# 验证统计
# ══════════════════════════════════════════════════════════════

def print_verification_stats(conn: sqlite3.Connection, logger: logging.Logger):
    """输出回填后 is_effect_container 分布验证信息。"""
    logger.info('━' * 50)
    logger.info('回填后验证统计')
    logger.info('━' * 50)

    cur = conn.execute(
        'SELECT is_effect_container, COUNT(*) FROM skills '
        'GROUP BY is_effect_container ORDER BY is_effect_container'
    )
    for val, cnt in cur.fetchall():
        label = '多效果容器技能' if val == 1 else '普通技能'
        logger.info(f'  is_effect_container={val} ({label}): {cnt} 条')

    # 列出所有容器技能
    cur = conn.execute(
        'SELECT skill_uid, name FROM skills '
        'WHERE is_effect_container = 1 ORDER BY name'
    )
    container_skills = cur.fetchall()
    if container_skills:
        logger.info(f'  容器技能列表:')
        for suid, sname in container_skills:
            logger.info(f'    - {sname} (skill_uid={suid})')


# ══════════════════════════════════════════════════════════════
# 入口
# ══════════════════════════════════════════════════════════════

def main():
    parser = argparse.ArgumentParser(
        description='回填 skills.is_effect_container 字段（标记多效果容器技能）'
    )
    parser.add_argument('--db', default=DEFAULT_DB, help='SQLite 数据库路径')
    parser.add_argument('--dry-run', action='store_true', help='仅预览不写入')
    parser.add_argument('--verbose', action='store_true', help='输出 DEBUG 日志')
    args = parser.parse_args()

    logger = setup_logging(args.verbose)

    logger.info('=' * 60)
    logger.info('backfill_effect_container_skills.py 启动')
    logger.info('=' * 60)
    logger.info(f'数据库: {args.db}')
    logger.info(f'DryRun 模式: {args.dry_run}')
    logger.info(
        f'白名单 ({len(EFFECT_CONTAINER_SKILL_NAMES)} 个): '
        f'{EFFECT_CONTAINER_SKILL_NAMES}'
    )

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
        # 检查 is_effect_container 列是否存在（v51 迁移后应有）
        cur = conn.execute('PRAGMA table_info(skills)')
        cols = [r[1] for r in cur.fetchall()]
        if 'is_effect_container' not in cols:
            logger.error(
                'skills 表缺少 is_effect_container 列，请先运行 v51 schema 迁移'
            )
            sys.exit(1)

        conn.execute('BEGIN')
        logger.info('── 开始回填 is_effect_container ──')
        stats = backfill_effect_container_skills(conn, logger, args.dry_run)
        conn.execute('COMMIT')
        logger.info('✅ 回填事务已提交')

        # 验证统计（只读，事务已提交）
        if not args.dry_run:
            print_verification_stats(conn, logger)

        logger.info('')
        logger.info('回填完成。')
        logger.info(
            f'统计: 总 {stats["total"]} 条, '
            f'容器技能 {stats["container_count"]} 条, '
            f'UPDATE→1 {stats["updated_to_1"]} 行, '
            f'UPDATE→0 {stats["updated_to_0"]} 行'
        )
        logger.info(
            '注意：接下来需要运行 parse_skill_effects.py 拆分描述到 skill_effects 表'
        )

    except Exception as e:
        conn.execute('ROLLBACK')
        logger.error(f'回填失败，事务已回滚: {e}', exc_info=True)
        sys.exit(1)
    finally:
        conn.close()


if __name__ == '__main__':
    main()
