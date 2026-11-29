#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""backfill_is_real_skill.py
回填 skills.is_real_skill 字段：根据 SKILL_CONF.can_changed 精确标记真实技能
与系统内部技能。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
适用场景
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

v41 schema 迁移（_migrate_v41_schema.py）已为 skills 表新增 is_real_skill 列，
DEFAULT 1 使所有旧数据被保守标记为真实技能。本脚本根据 SKILL_CONF.can_changed
字段精确回填，将系统内部技能（无 can_changed）标记为 is_real_skill=0。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
真实技能判定规则
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

is_real_skill=1（真实技能，满足任一）：
  - skills.is_common == 1（通用技能，如"聚能"，所有精灵共享的状态技能）
  - SKILL_CONF[game_skill_id].can_changed == 1（玩家可学习/可更换技能，约 492 条）

is_real_skill=0（系统内部技能）：
  - 无 can_changed 字段且非通用技能
    （应对！反击、首领/BOSS、内部状态反应等，约 1018 条）

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
数据源
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

SKILL_CONF.json: temp_references/github_references/pak-public-kit/output/data/BinData/
  - 顶层结构: {"RocoDataRows": {id: {字段}}}
  - 关键字段: can_changed（1 = 玩家可学习/可更换技能；缺失 = 系统内部技能）

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
安全要求
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

- 单事务执行（BEGIN/COMMIT/ROLLBACK），异常整体回滚
- 导入前调用 backup_db 备份（dry-run 模式跳过）
- 支持 --dry-run 参数（仅预览不写入）
- 仅更新 is_real_skill 字段，红线字段（name/type/category 等）不修改
- 幂等：可重复执行，每次根据最新 SKILL_CONF 重新判定

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
用法
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

    # 预览模式：仅打印统计，不写入 DB，不备份
    python tools/backfill_is_real_skill.py --dry-run

    # 正式执行：先备份再单事务写入
    python tools/backfill_is_real_skill.py

    # 指定数据库与 BinData 目录
    python tools/backfill_is_real_skill.py --db path/to/db.sqlite --bindata path/to/BinData

依赖：仅 Python 标准库 + backup_db 模块（同目录）

文档：temp_references/docs/数据包维护发布流程_重构方案.md
"""

import argparse
import json
import logging
import os
import sqlite3
import sys
from pathlib import Path
from typing import Any, Optional

# 复用 backup_db 模块（与 import_bindata_v37.py 风格一致）
from backup_db import backup_db, DEFAULT_DB


# ══════════════════════════════════════════════════════════════
# 路径常量
# ══════════════════════════════════════════════════════════════

_PROJECT_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_BINDATA = (
    _PROJECT_ROOT / 'temp_references' / 'github_references'
    / 'pak-public-kit' / 'output' / 'data' / 'BinData'
)


# ══════════════════════════════════════════════════════════════
# 日志配置（复用 backfill_fk_v37.py 风格）
# ══════════════════════════════════════════════════════════════

def setup_logging(verbose: bool = False) -> logging.Logger:
    """配置日志：控制台 + 文件（backfill_is_real_skill.log）。"""
    log_fmt = '%(asctime)s [%(levelname)s] %(message)s'
    log_datefmt = '%Y-%m-%d %H:%M:%S'
    logging.basicConfig(
        level=logging.DEBUG if verbose else logging.INFO,
        format=log_fmt,
        datefmt=log_datefmt,
    )
    logger = logging.getLogger('backfill_is_real_skill')

    # 追加文件日志（失败时仅警告，不中断主流程）
    log_file = os.path.join(
        os.path.dirname(os.path.abspath(__file__)), 'backfill_is_real_skill.log'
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
# BinData 读取（复用 import_bindata_v37.py 的 load_bindata_table 函数风格）
# ══════════════════════════════════════════════════════════════

def load_bindata_table(bindata_dir: Path, filename: str) -> dict:
    """加载 BinData JSON 表，返回 {id: row} 字典。

    BinData 顶层结构为 {"RocoDataRows": {id: {字段}}}，
    本函数数据提取 RocoDataRows 并以原 id（字符串）为键返回。
    """
    path = Path(bindata_dir) / filename
    if not path.exists():
        return {}
    with open(path, encoding='utf-8') as fp:
        data = json.load(fp)
    rows = data.get('RocoDataRows', data) if isinstance(data, dict) else data
    return rows if isinstance(rows, dict) else {}


# ══════════════════════════════════════════════════════════════
# 回填逻辑
# ══════════════════════════════════════════════════════════════

# SQL: 仅更新 is_real_skill 字段（红线字段 name/type/category 等不修改）
# WHERE 条件使用 game_skill_id（UNIQUE）精确定位行
UPDATE_IS_REAL_SKILL_SQL = '''
UPDATE skills SET is_real_skill = ? WHERE game_skill_id = ?
'''


def backfill_is_real_skill(
    conn: sqlite3.Connection,
    bindata_dir: Path,
    logger: logging.Logger,
    dry_run: bool = False,
) -> dict:
    """回填 skills.is_real_skill 字段。

    判定规则：
      - skills.is_common == 1 → is_real_skill=1（通用技能，优先判定）
      - SKILL_CONF[game_skill_id].can_changed == 1 → is_real_skill=1（真实技能）
      - 否则 → is_real_skill=0（系统内部技能）

    返回: 统计字典 {total, real_skill, internal_skill, common_skill,
                   referenced_skill, unreferenced_can_changed, updated}
    """
    # 加载 SKILL_CONF（保留作为交叉分析参考，不再作为判定依据）
    # 判定依据已改为 pet_form_skills 关联性（用户确认 2026-07-24）：
    # "正确的技能应当都在精灵的技能池中，理论上没有和精灵关联的技能都是错误的技能"
    skill_conf = load_bindata_table(bindata_dir, 'SKILL_CONF.json')
    logger.info(f'SKILL_CONF 加载完成: {len(skill_conf)} 条技能配置（交叉分析参考用）')

    # 查询所有被 pet_form_skills 引用的 skill_uid（新判定依据）
    # 与精灵关联 = 至少一个精灵形态通过 pet_form_skills 学习该技能
    cur = conn.execute('SELECT DISTINCT skill_uid FROM pet_form_skills')
    referenced_skill_uids = {row[0] for row in cur.fetchall()}
    logger.info(f'pet_form_skills 引用 {len(referenced_skill_uids)} 个不同 skill_uid')

    # 读取 skills 表所有 (game_skill_id, skill_uid, is_common)
    cur = conn.execute('SELECT game_skill_id, skill_uid, is_common FROM skills')
    db_skills = cur.fetchall()

    stats = {
        'total': len(db_skills),
        'real_skill': 0,          # is_real_skill=1（真实技能 = common + referenced）
        'internal_skill': 0,      # is_real_skill=0（未关联技能）
        'common_skill': 0,        # is_common=1 的通用技能（subset of real_skill）
        'referenced_skill': 0,    # 被 pet_form_skills 引用的非通用技能（subset of real_skill）
        'unreferenced_can_changed': 0,  # can_changed=1 但未被引用（疑似 S3 系列错误技能）
        'updated': 0,             # 实际 UPDATE 行数
    }

    # 收集待更新的 (is_real_skill, game_skill_id) 列表
    pending_updates: list[tuple[int, int]] = []

    for game_skill_id, skill_uid, is_common in db_skills:
        # 判定规则（用户确认 2026-07-24）：与精灵关联才是真实技能
        # 1. 通用技能（is_common=1）：所有精灵共享，不通过 pet_form_skills 关联，
        #    直接标记为真实（如"聚能"等状态技能，由 battle_session 运行时注入）
        # 2. 被 pet_form_skills 引用：至少一个精灵学习该技能，标记为真实
        # 3. 否则：未关联技能（含 S3 系列错误技能、系统内部技能），标记为非真实
        #    —— 这修复了原 can_changed 判定的两个缺陷：
        #       a) B 象限（can_changed=1 但未学习，如 S3火巨人B）被误展示 → 现标记为 0
        #       b) C 象限（被学习但无 can_changed）被误隐藏 → 现标记为 1
        if is_common == 1:
            is_real_skill = 1
            stats['common_skill'] += 1
            stats['real_skill'] += 1
        elif skill_uid in referenced_skill_uids:
            is_real_skill = 1
            stats['referenced_skill'] += 1
            stats['real_skill'] += 1
        else:
            is_real_skill = 0
            stats['internal_skill'] += 1
            # 交叉分析：记录 can_changed=1 但未被引用的技能（疑似 S3 系列错误技能）
            conf = skill_conf.get(str(game_skill_id))
            if isinstance(conf, dict) and conf.get('can_changed') == 1:
                stats['unreferenced_can_changed'] += 1
                logger.debug(
                    f'  game_skill_id={game_skill_id} skill_uid={skill_uid} '
                    f'can_changed=1 但未被 pet_form_skills 引用 → is_real_skill=0'
                )

        pending_updates.append((is_real_skill, game_skill_id))

    # 输出判定结果统计
    logger.info(
        f'判定结果: 总 {stats["total"]} 条, '
        f'真实技能 {stats["real_skill"]} 条 '
        f'(通用 {stats["common_skill"]} + 被引用 {stats["referenced_skill"]}), '
        f'未关联技能 {stats["internal_skill"]} 条 '
        f'(其中 can_changed=1 但未引用 {stats["unreferenced_can_changed"]} 条, '
        f'疑似 S3 系列错误技能)'
    )

    if dry_run:
        logger.info('【DryRun 模式】不执行 UPDATE，仅预览判定结果')
        # 输出未关联但 can_changed=1 的技能样本（疑似 S3 系列错误技能，前 20 条）
        # 这是用户最关心的"错误技能"——原 can_changed 判定会标记为真实，
        # 但实际未被任何精灵学习（如 S3火巨人B/S3流明坎德拉B/S3珀尔鼬A）
        unreferenced_samples = [
            (gid, skill_uid) for gid, skill_uid, is_common in db_skills
            if is_common != 1
            and skill_uid not in referenced_skill_uids
            and isinstance(skill_conf.get(str(gid)), dict)
            and skill_conf.get(str(gid), {}).get('can_changed') == 1
        ][:20]
        if unreferenced_samples:
            logger.info(
                f'未关联但 can_changed=1 的技能样本（前 {len(unreferenced_samples)} 条, '
                f'疑似 S3 系列错误技能）:'
            )
            for gid, skill_uid in unreferenced_samples:
                conf = skill_conf.get(str(gid), {})
                name = conf.get('name', '?') if isinstance(conf, dict) else '?'
                logger.info(f'  game_skill_id={gid} | skill_uid={skill_uid} | name={name}')
        return stats

    # 单事务批量 UPDATE
    for is_real_skill, game_skill_id in pending_updates:
        cur = conn.execute(UPDATE_IS_REAL_SKILL_SQL, (is_real_skill, game_skill_id))
        stats['updated'] += cur.rowcount

    logger.info(f'已 UPDATE {stats["updated"]} 行')

    return stats


# ══════════════════════════════════════════════════════════════
# 验证统计
# ══════════════════════════════════════════════════════════════

def print_verification_stats(conn: sqlite3.Connection, logger: logging.Logger):
    """输出回填后 is_real_skill 分布验证信息。"""
    logger.info('━' * 50)
    logger.info('回填后验证统计')
    logger.info('━' * 50)

    cur = conn.execute('SELECT COUNT(*) FROM skills')
    total = cur.fetchone()[0]
    logger.info(f'skills 总行数: {total}')

    if total > 0:
        cur = conn.execute(
            'SELECT is_real_skill, COUNT(*) FROM skills '
            'GROUP BY is_real_skill ORDER BY is_real_skill'
        )
        for val, cnt in cur.fetchall():
            label = '真实技能' if val == 1 else '系统内部技能'
            logger.info(f'  is_real_skill={val} ({label}): {cnt} 条 ({cnt / total * 100:.1f}%)')

        # 通用技能交叉验证
        cur = conn.execute(
            'SELECT COUNT(*) FROM skills WHERE is_common = 1 AND is_real_skill = 0'
        )
        common_misflagged = cur.fetchone()[0]
        if common_misflagged > 0:
            logger.warning(
                f'  ⚠️ {common_misflagged} 条 is_common=1 的通用技能被标记为 '
                f'is_real_skill=0（应为 1），请检查回填逻辑'
            )
        else:
            logger.info('  通用技能（is_common=1）全部正确标记为 is_real_skill=1 ✓')


# ══════════════════════════════════════════════════════════════
# 入口
# ══════════════════════════════════════════════════════════════

def main():
    parser = argparse.ArgumentParser(
        description='回填 skills.is_real_skill 字段（基于 SKILL_CONF.can_changed）'
    )
    parser.add_argument('--db', default=DEFAULT_DB, help='SQLite 数据库路径')
    parser.add_argument(
        '--bindata', default=str(DEFAULT_BINDATA),
        help='BinData 目录路径（含 SKILL_CONF.json）',
    )
    parser.add_argument('--dry-run', action='store_true', help='仅预览不写入')
    parser.add_argument('--verbose', action='store_true', help='输出 DEBUG 日志')
    args = parser.parse_args()

    logger = setup_logging(args.verbose)

    logger.info('=' * 60)
    logger.info('backfill_is_real_skill.py 启动')
    logger.info('=' * 60)
    logger.info(f'数据库: {args.db}')
    logger.info(f'BinData 目录: {args.bindata}')
    logger.info(f'DryRun 模式: {args.dry_run}')

    # 校验路径
    if not os.path.exists(args.db):
        logger.error(f'数据库文件不存在: {args.db}')
        sys.exit(1)
    bindata_path = Path(args.bindata)
    skill_conf_path = bindata_path / 'SKILL_CONF.json'
    if not skill_conf_path.exists():
        logger.error(f'SKILL_CONF.json 不存在: {skill_conf_path}')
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
        # 检查 is_real_skill 列是否存在（v41 迁移后应有）
        cur = conn.execute('PRAGMA table_info(skills)')
        cols = [r[1] for r in cur.fetchall()]
        if 'is_real_skill' not in cols:
            logger.error(
                'skills 表缺少 is_real_skill 列，请先运行 v41 schema 迁移：\n'
                '  python tools/_migrate_v41_schema.py'
            )
            sys.exit(1)

        conn.execute('BEGIN')
        logger.info('── 开始回填 is_real_skill ──')
        stats = backfill_is_real_skill(conn, bindata_path, logger, args.dry_run)
        conn.execute('COMMIT')
        logger.info('✅ 回填事务已提交')

        # 验证统计（只读，事务已提交）
        if not args.dry_run:
            print_verification_stats(conn, logger)

        logger.info('')
        logger.info('回填完成。')
        logger.info(
            f'统计: 总 {stats["total"]} 条, '
            f'真实技能 {stats["real_skill"]} 条, '
            f'系统内部技能 {stats["internal_skill"]} 条, '
            f'UPDATE {stats["updated"]} 行'
        )

    except Exception as e:
        conn.execute('ROLLBACK')
        logger.error(f'回填失败，事务已回滚: {e}', exc_info=True)
        sys.exit(1)
    finally:
        conn.close()


if __name__ == '__main__':
    main()
