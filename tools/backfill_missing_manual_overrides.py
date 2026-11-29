#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""backfill_missing_manual_overrides.py
检测并回填 pet_form_manual_overrides 表中缺失的行。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
问题背景
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

AppDatabase.allPetForms() 使用 INNER JOIN pet_forms ↔
pet_form_manual_overrides + is_used=1 过滤加载形态。
若某 pet_forms 行在 manual_overrides 表中无对应行，会被 INNER JOIN
排除，导致：
  - 图鉴列表缺失该形态
  - 进化链断裂（子节点的 evolves_from_uid 指向被排除的父节点，
    _EvolutionForestBuilder 无法构建从根到末端的路径）
  - 技能池查询遗漏

根因：数据导入器（import_bindata_v37.py）在插入 pet_forms 行时，
应同步插入 manual_overrides 行，但某些历史数据或边界情况导致漏插。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
修复策略
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

1. LEFT JOIN 找出 pet_forms 中 manual_overrides 缺失的行
2. 从 pet_forms 读取 pet_name / form_name，插入 manual_overrides：
   - is_used = 1（默认启用，让形态进入应用层）
   - is_primary_form_override = NULL（不覆盖，使用 pet_forms.is_primary_form）
   - bwiki_link / evolve_level / evolve_condition / pet_type = NULL（无数据）
3. 幂等：重复执行只插入缺失行，已存在的行不受影响
4. 安全：不触碰红线字段（pet_forms.pokedex_no/pet_name/form_name）

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
安全要求
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

- 单事务执行（BEGIN/COMMIT/ROLLBACK），异常整体回滚
- 导入前调用 backup_db 备份（dry-run 模式跳过）
- 支持 --dry-run 参数（仅预览不写入）
- 仅向 manual_overrides 表 INSERT，不修改 pet_forms 红线字段
- 幂等：可重复执行

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
用法
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

    # 预览模式：仅打印缺失行，不写入 DB，不备份
    python tools/backfill_missing_manual_overrides.py --dry-run

    # 正式执行：先备份再单事务写入
    python tools/backfill_missing_manual_overrides.py

    # 指定数据库
    python tools/backfill_missing_manual_overrides.py --db path/to/db.sqlite

依赖：仅 Python 标准库 + backup_db 模块（同目录）
"""

import argparse
import logging
import os
import sqlite3
import sys
from typing import List, Tuple

# 复用 backup_db 模块（与 backfill_is_real_skill.py 风格一致）
from backup_db import backup_db, DEFAULT_DB


# ══════════════════════════════════════════════════════════════
# 日志配置
# ══════════════════════════════════════════════════════════════

def setup_logging(verbose: bool = False) -> logging.Logger:
    """配置日志：控制台 + 文件。"""
    log_fmt = '%(asctime)s [%(levelname)s] %(message)s'
    log_datefmt = '%Y-%m-%d %H:%M:%S'
    logging.basicConfig(
        level=logging.DEBUG if verbose else logging.INFO,
        format=log_fmt,
        datefmt=log_datefmt,
    )
    logger = logging.getLogger('backfill_missing_manual_overrides')

    # 追加文件日志（失败时仅警告，不中断主流程）
    log_file = os.path.join(
        os.path.dirname(os.path.abspath(__file__)),
        'backfill_missing_manual_overrides.log',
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
# 检测与回填逻辑
# ══════════════════════════════════════════════════════════════

# SQL: 检测 pet_forms 中 manual_overrides 缺失的行
# LEFT JOIN 找 NULL，读取 pet_forms 的 pet_name/form_name 用于回填
DETECT_MISSING_SQL = '''
SELECT pf.form_uid, pf.pokedex_no, pf.pet_name, pf.form_name,
       pf.family_id, pf.evolution_stage, pf.evolves_from_uid, pf.form_type
FROM pet_forms pf
LEFT JOIN pet_form_manual_overrides mo ON pf.form_uid = mo.form_uid
WHERE mo.form_uid IS NULL
ORDER BY pf.pokedex_no
'''

# SQL: 插入缺失的 manual_overrides 行
# 字段说明：
#   form_uid: 从 pet_forms 读取（PK）
#   is_used: 1（默认启用，让形态进入应用层）
#   pet_name / form_name: 从 pet_forms 读取（双向校验，与 pet_forms 一致）
#   其余字段 NULL（无数据，不覆盖 pet_forms 派生值）
INSERT_MISSING_SQL = '''
INSERT INTO pet_form_manual_overrides
    (form_uid, bwiki_link, evolve_level, evolve_condition, pet_type,
     is_used, is_primary_form_override, pet_name, form_name)
VALUES (?, NULL, NULL, NULL, NULL, 1, NULL, ?, ?)
'''


def detect_missing(conn: sqlite3.Connection) -> List[Tuple]:
    """检测 pet_forms 中 manual_overrides 缺失的行。

    Returns:
        缺失行列表，每行 = (form_uid, pokedex_no, pet_name, form_name,
                          family_id, evolution_stage, evolves_from_uid, form_type)
    """
    cur = conn.execute(DETECT_MISSING_SQL)
    return cur.fetchall()


def check_breaking_evolution_chain(
    conn: sqlite3.Connection, missing_rows: List[Tuple], logger: logging.Logger
) -> None:
    """检查缺失行是否导致进化链断裂（有子节点指向缺失的父节点）。

    用于日志警告，不影响回填逻辑。
    """
    if not missing_rows:
        return
    missing_uids = [r[0] for r in missing_rows]
    placeholders = ','.join('?' * len(missing_uids))
    cur = conn.execute(
        f'SELECT pokedex_no, pet_name, form_name, form_uid, evolves_from_uid '
        f'FROM pet_forms WHERE evolves_from_uid IN ({placeholders})',
        missing_uids,
    )
    children = cur.fetchall()
    if children:
        logger.warning(
            f'⚠️  检测到 {len(children)} 个子节点的 evolves_from_uid 指向缺失形态，'
            f'进化链断裂（回填后可修复）:'
        )
        for r in children:
            logger.warning(
                f'  子节点: pokedex_no={r[0]} pet_name={r[1]!r} '
                f'form_name={r[2]!r} form_uid={r[3]} → 父 form_uid={r[4]}'
            )


def backfill(
    conn: sqlite3.Connection,
    missing_rows: List[Tuple],
    logger: logging.Logger,
    dry_run: bool = False,
) -> int:
    """回填缺失的 manual_overrides 行。

    Returns:
        插入行数（dry_run 时为 0）
    """
    if not missing_rows:
        logger.info('✅ 无缺失行，manual_overrides 表完整')
        return 0

    logger.info(f'检测到 {len(missing_rows)} 行缺失 manual_overrides 对应行:')
    for r in missing_rows:
        logger.info(
            f'  pokedex_no={r[1]} pet_name={r[2]!r} form_name={r[3]!r} '
            f'form_uid={r[0]} family_id={r[4]} stage={r[5]} '
            f'evolves_from_uid={r[6]} form_type={r[7]}'
        )

    # 检查进化链断裂
    check_breaking_evolution_chain(conn, missing_rows, logger)

    if dry_run:
        logger.info('【DryRun 模式】不执行 INSERT，仅预览')
        return 0

    inserted = 0
    for r in missing_rows:
        form_uid, _pokedex, pet_name, form_name = r[0], r[1], r[2], r[3]
        conn.execute(INSERT_MISSING_SQL, (form_uid, pet_name, form_name))
        inserted += 1
        logger.info(
            f'  ✓ 已插入: form_uid={form_uid} pet_name={pet_name!r} '
            f'form_name={form_name!r} (is_used=1)'
        )

    logger.info(f'已 INSERT {inserted} 行')
    return inserted


def verify(conn: sqlite3.Connection, logger: logging.Logger) -> None:
    """回填后验证：确认无缺失行。"""
    missing = detect_missing(conn)
    if not missing:
        cur = conn.execute(
            'SELECT COUNT(*) FROM pet_forms'
        )
        pf_count = cur.fetchone()[0]
        cur = conn.execute(
            'SELECT COUNT(*) FROM pet_form_manual_overrides'
        )
        mo_count = cur.fetchone()[0]
        logger.info(
            f'✅ 验证通过：pet_forms={pf_count} 行, '
            f'manual_overrides={mo_count} 行，无缺失'
        )
    else:
        logger.error(f'❌ 验证失败：仍有 {len(missing)} 行缺失')


# ══════════════════════════════════════════════════════════════
# 入口
# ══════════════════════════════════════════════════════════════

def main():
    parser = argparse.ArgumentParser(
        description='回填 pet_form_manual_overrides 缺失行（修复进化链断裂）'
    )
    parser.add_argument('--db', default=DEFAULT_DB, help='SQLite 数据库路径')
    parser.add_argument('--dry-run', action='store_true', help='仅预览不写入')
    parser.add_argument('--verbose', action='store_true', help='输出 DEBUG 日志')
    args = parser.parse_args()

    logger = setup_logging(args.verbose)

    logger.info('=' * 60)
    logger.info('backfill_missing_manual_overrides.py 启动')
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
        # 检查表存在
        cur = conn.execute(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='table' "
            "AND name IN ('pet_forms', 'pet_form_manual_overrides')"
        )
        if cur.fetchone()[0] < 2:
            logger.error('pet_forms 或 pet_form_manual_overrides 表不存在')
            sys.exit(1)

        conn.execute('BEGIN')
        logger.info('── 开始检测缺失行 ──')
        missing = detect_missing(conn)
        logger.info('── 开始回填 ──')
        inserted = backfill(conn, missing, logger, args.dry_run)
        conn.execute('COMMIT')
        logger.info('✅ 回填事务已提交')

        # 验证（只读，事务已提交）
        if not args.dry_run:
            verify(conn, logger)

        logger.info('')
        logger.info(f'回填完成。插入 {inserted} 行。')

    except Exception as e:
        try:
            conn.execute('ROLLBACK')
        except Exception:
            pass
        logger.error(f'回填失败，事务已回滚: {e}', exc_info=True)
        sys.exit(1)
    finally:
        conn.close()


if __name__ == '__main__':
    main()
