#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""backfill_leader_trait_name.py

回填「首领形态自身」缺失的 pet_forms.trait_name（+ trait_uid），修复
leader_trait_name 派生链断点。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
背景（2026-09-13）
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

- Android「统领特性」恒空有两层根因：
  ① `pet_forms.leader_trait_name` 物理列仅在 Rust schema 存在且无写入方
     （恒 NULL） ⇒ 已改为 FFI **查询期派生**（见 core/ffi/src/lib.rs
     L4329/L4410/L6186/L6258），不再依赖物理列；
  ② 派生 SQL 取「evolution 链上 leader 形态的 trait_name」，但部分 leader
     形态**自身 trait_name 为空** ⇒ 其基础形态派生不到值（残留空）。
- 本脚本只解决 ②：按 nrc 权威特性值，回填这些 leader 形态自身的
  trait_name（dev 库另补 trait_uid，使 pet_forms 双列同增同减口径一致）。
  回填后派生 SQL 自动自愈（dev 派生非空 46→52，部署库 52→56）。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
目标值来源（nrc 缓存页实测，2026-09-13）
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  form_uid            pet_name/form_name            trait_name   scope
  2497aa714c5ead77    圣光迪莫                        裁决         dev+rust
  716ffc897d6f91cb    烈焰狂战士                      蒸汽革命     dev+rust
  2c4c013b79bf0e22    满月砣 上弦的样子                月相         dev+rust
  3e774aa383fec3d7    满月砣 下弦的样子                月相         dev+rust
  34184cf6a9362655    霜翼领主 春天的样子              破空         dev 独有
  cfea59992c14e81d    棋契陛下 白棋棋齐垒分支           御驾亲征     dev 独有
  7f0043e8c2f2a293    棋契陛下 黑棋棋齐垒分支           御驾亲征     dev 独有
  c5af5d74a8467386    棋契陛下 白棋棋祈督分支           御驾亲征     dev 独有
  09cdc5fc70a7ec9f    棋契陛下 黑棋棋祈督分支           御驾亲征     dev 独有
  baceb025f1fc5ba7    棋契陛下 白棋棋绮后分支           御驾亲征     dev 独有
  46daec6d446bec99    棋契陛下 黑棋棋绮后分支           御驾亲征     dev 独有

  特性 uid 不硬编码，统一由目标库自身 traits 表按名反查（单一真相源）。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
用户裁定（2026-09-13）
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

- 回填范围 = **全部空行**（dev 11 + 部署库 4）
- 回填落点 = **就地补 dev + seed_rust.db**（最小 diff），
  **不重跑 generate_seed_db.py / migrate_v69_to_rust.py 迁移链**，
  不改 assets/seed_data/seed.db。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
安全要求
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

- 单事务执行（BEGIN/COMMIT/ROLLBACK），异常整体回滚
- 写入前调用 backup_db 备份（--dry-run 跳过）
- 支持 --dry-run（仅预览不写入，不备份）
- **幂等**：仅当目标行 trait_name 为空时才写入；重复执行不会二次改动
- **只改 trait_name（dev 另加 trait_uid）**，不碰任何其它列
  （trait_name 非红线字段；红线字段 pokedex_no/pet_name/form_name/
   primary_type/secondary_type 一概不动）

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
用法
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

    # 预览两库（默认目标 = dev + seed_rust.db）
    python tools/backfill_leader_trait_name.py --dry-run

    # 正式执行
    python tools/backfill_leader_trait_name.py

    # 只处理单个库
    python tools/backfill_leader_trait_name.py --db <db路径>

依赖：仅 Python 标准库 + backup_db 模块（同目录）
"""

import argparse
import logging
import os
import sqlite3
import sys
from pathlib import Path

from backup_db import backup_db


# ══════════════════════════════════════════════════════════════
# 路径常量
# ══════════════════════════════════════════════════════════════

PROJECT_ROOT = Path(__file__).resolve().parents[1]

# 目标库 1：本地开发库（Drift v69 schema，pet_forms 有 trait_name + trait_uid）
DEV_DB = str(PROJECT_ROOT / '.dev_data' / 'loy_showdown.sqlite')
# 目标库 2：部署种子库（Rust schema，pet_forms 有 trait_name、无 trait_uid）
RUST_DB = str(PROJECT_ROOT / 'assets' / 'seed_data' / 'seed_rust.db')

DEFAULT_DBS = [DEV_DB, RUST_DB]


# ══════════════════════════════════════════════════════════════
# 回填映射（form_uid → 权威特性名）
# ══════════════════════════════════════════════════════════════

FIX = {
    '2497aa714c5ead77': '裁决',       # 圣光迪莫
    '716ffc897d6f91cb': '蒸汽革命',    # 烈焰狂战士
    '2c4c013b79bf0e22': '月相',       # 满月砣 上弦的样子
    '3e774aa383fec3d7': '月相',       # 满月砣 下弦的样子
    '34184cf6a9362655': '破空',       # 霜翼领主 春天的样子（dev 独有）
    'cfea59992c14e81d': '御驾亲征',    # 棋契陛下 白棋棋齐垒分支（dev 独有）
    '7f0043e8c2f2a293': '御驾亲征',    # 棋契陛下 黑棋棋齐垒分支（dev 独有）
    'c5af5d74a8467386': '御驾亲征',    # 棋契陛下 白棋棋祈督分支（dev 独有）
    '09cdc5fc70a7ec9f': '御驾亲征',    # 棋契陛下 黑棋棋祈督分支（dev 独有）
    'baceb025f1fc5ba7': '御驾亲征',    # 棋契陛下 白棋棋绮后分支（dev 独有）
    '46daec6d446bec99': '御驾亲征',    # 棋契陛下 黑棋棋绮后分支（dev 独有）
}


# ══════════════════════════════════════════════════════════════
# 通用工具
# ══════════════════════════════════════════════════════════════

def get_columns(conn: sqlite3.Connection, table: str) -> list:
    """返回表列名列表；表不存在时返回空列表。"""
    return [r[1] for r in conn.execute(f'PRAGMA table_info({table})').fetchall()]


def load_trait_uid_map(conn: sqlite3.Connection, tcols: list) -> dict:
    """从目标库自身 traits 表构建「特性名 → trait_uid」映射。

    - Flutter/Drift schema: 名 列 = trait_name
    - Rust schema:          名 列 = name
    - 无 trait_uid 列时返回空 dict（调用方按需降级）。
    """
    if 'trait_uid' not in tcols:
        return {}
    name_col = 'trait_name' if 'trait_name' in tcols else ('name' if 'name' in tcols else None)
    if not name_col:
        return {}
    rows = conn.execute(
        f"SELECT {name_col}, trait_uid FROM traits "
        f"WHERE trait_uid IS NOT NULL AND trait_uid != '' ORDER BY rowid"
    ).fetchall()
    mapping = {}
    for name, uid in rows:
        mapping.setdefault(name, uid)  # 同名重复保留首个
    return mapping


def setup_logging(verbose: bool = False) -> logging.Logger:
    """配置日志：控制台 + 文件（backfill_leader_trait_name.log）。"""
    log_fmt = '%(asctime)s [%(levelname)s] %(message)s'
    log_datefmt = '%Y-%m-%d %H:%M:%S'
    logging.basicConfig(
        level=logging.DEBUG if verbose else logging.INFO,
        format=log_fmt,
        datefmt=log_datefmt,
    )
    logger = logging.getLogger('backfill_leader_trait_name')
    log_file = os.path.join(
        os.path.dirname(os.path.abspath(__file__)),
        'backfill_leader_trait_name.log',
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
# 单库回填
# ══════════════════════════════════════════════════════════════

def backfill_one_db(db: str, logger: logging.Logger, dry_run: bool) -> dict:
    """对单个库执行回填，返回统计字典。

    统计键：total_leader / empty_before / planned / updated / already_filled /
            missing_trait_in_traits / unknown_form_uid
    """
    stats = {
        'total_leader': 0,
        'empty_before': 0,
        'planned': 0,
        'updated': 0,
        'already_filled': 0,
        'missing_trait_in_traits': 0,
        'unknown_form_uid': 0,
    }

    if not os.path.exists(db):
        logger.error(f'目标库不存在: {db}')
        sys.exit(1)

    # 备份（dry-run 跳过）
    if not dry_run:
        backup_path = backup_db(db, logger)
        if backup_path:
            logger.info(f'已备份数据库到: {backup_path}')
        else:
            logger.warning('备份失败，但继续执行')

    conn = sqlite3.connect(db, isolation_level=None)
    try:
        tables = [r[0] for r in conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table'").fetchall()]
        if 'pet_forms' not in tables:
            logger.error('目标库缺 pet_forms 表')
            sys.exit(1)

        pcols = get_columns(conn, 'pet_forms')
        tcols = get_columns(conn, 'traits')
        has_pf_uid = 'trait_uid' in pcols
        logger.info(f'pet_forms trait_uid 列: {"有" if has_pf_uid else "无（仅写 trait_name）"}')

        trait_uid_map = load_trait_uid_map(conn, tcols)
        logger.info(f'traits「名 → trait_uid」映射: {len(trait_uid_map)} 条')

        # 当前 leader 总数 / 空行
        total_leader, empty_before = conn.execute(
            "SELECT COUNT(*), "
            "SUM(CASE WHEN trait_name IS NULL OR trait_name='' THEN 1 ELSE 0 END) "
            "FROM pet_forms WHERE form_type LIKE '%leader'"
        ).fetchone()
        stats['total_leader'] = total_leader
        stats['empty_before'] = empty_before or 0
        logger.info(f'leader 总 {total_leader} 行，其中 trait_name 空 {stats["empty_before"]} 行')

        # 取「空 trait_name 的 leader 行」，逐行比对 FIX
        rows = conn.execute(
            "SELECT form_uid, pet_name, form_name FROM pet_forms "
            "WHERE form_type LIKE '%leader' "
            "AND (trait_name IS NULL OR trait_name='') "
            "ORDER BY pet_name, form_name"
        ).fetchall()

        updates = []            # [(form_uid, trait_name, trait_uid)]
        skipped_missing = []    # traits 表无该特性（无法取 uid）
        skipped_unknown = []    # FIX 未覆盖的其它空行（不擅自回填）

        for form_uid, pet_name, form_name in rows:
            want = FIX.get(form_uid)
            if not want:
                skipped_unknown.append((form_uid, pet_name, form_name))
                continue
            t_uid = trait_uid_map.get(want)
            if has_pf_uid and not t_uid:
                skipped_missing.append((form_uid, pet_name, form_name, want))
                continue
            updates.append((form_uid, want, t_uid if has_pf_uid else None))

        stats['planned'] = len(updates)
        stats['missing_trait_in_traits'] = len(skipped_missing)
        stats['unknown_form_uid'] = len(skipped_unknown)

        logger.info(f'计划回填 {len(updates)} 行（其余空行未在 FIX 内，不擅改）')
        for form_uid, want, t_uid in updates:
            extra = f' / uid={t_uid}' if t_uid else ''
            logger.info(f'  → {form_uid}  trait_name={want}{extra}')
        if skipped_unknown:
            logger.warning(f'FIX 未覆盖的空 leader 行 {len(skipped_unknown)} 条（保留原样）:')
            for form_uid, pet_name, form_name in skipped_unknown:
                logger.warning(f'    {form_uid}  {pet_name} / {form_name}')
        if skipped_missing:
            logger.error(f'traits 表缺特性（无法取 uid，已跳过）{len(skipped_missing)} 条:')
            for form_uid, pet_name, form_name, want in skipped_missing:
                logger.error(f'    {form_uid}  {pet_name} / {form_name}  期望={want}')

        # 统计：FIX 目标中已填（幂等复核 / 已修复证据）的行数
        fix_uids = list(FIX.keys())
        ph = ','.join('?' * len(fix_uids))
        already = conn.execute(
            f"SELECT COUNT(*) FROM pet_forms WHERE form_uid IN ({ph}) "
            f"AND trait_name IS NOT NULL AND trait_name != ''", fix_uids
        ).fetchone()[0]
        stats['already_filled'] = already
        logger.info(f'FIX 目标中已填 trait_name 的 {already} 行（含本库不存在者不计）')

        if dry_run:
            logger.info('【DryRun 模式】不执行 UPDATE，仅预览')
            return stats

        # ── 单事务写入 ──
        conn.execute('BEGIN')
        if has_pf_uid:
            conn.executemany(
                'UPDATE pet_forms SET trait_name = ?, trait_uid = ? WHERE form_uid = ?',
                [(want, t_uid, form_uid) for form_uid, want, t_uid in updates],
            )
        else:
            conn.executemany(
                'UPDATE pet_forms SET trait_name = ? WHERE form_uid = ?',
                [(want, form_uid) for form_uid, want, _ in updates],
            )
        stats['updated'] = len(updates)
        conn.execute('COMMIT')
        logger.info(f'✅ 已提交，更新 {stats["updated"]} 行')

        # 回填后复核
        empty_after = conn.execute(
            "SELECT SUM(CASE WHEN trait_name IS NULL OR trait_name='' THEN 1 ELSE 0 END) "
            "FROM pet_forms WHERE form_type LIKE '%leader'"
        ).fetchone()[0] or 0
        logger.info(f'leader trait_name 空行: {stats["empty_before"]} → {empty_after}')
        return stats

    except Exception as e:
        try:
            conn.execute('ROLLBACK')
        except sqlite3.Error:
            pass
        logger.error(f'回填失败，事务已回滚: {e}', exc_info=True)
        sys.exit(1)
    finally:
        conn.close()


# ══════════════════════════════════════════════════════════════
# 入口
# ══════════════════════════════════════════════════════════════

def main():
    parser = argparse.ArgumentParser(
        description='回填 leader 形态自身缺失的 pet_forms.trait_name（+ trait_uid）'
    )
    parser.add_argument(
        '--db', nargs='*', default=DEFAULT_DBS,
        help='目标 SQLite 数据库路径列表（默认 dev + seed_rust.db；可传多个）',
    )
    parser.add_argument('--dry-run', action='store_true', help='仅预览不写入')
    parser.add_argument('--verbose', action='store_true', help='输出 DEBUG 日志')
    args = parser.parse_args()

    logger = setup_logging(args.verbose)
    logger.info('=' * 60)
    logger.info('backfill_leader_trait_name.py 启动')
    logger.info('=' * 60)
    logger.info(f'DryRun 模式: {args.dry_run}')
    logger.info(f'目标库共 {len(args.db)} 个')

    for db in args.db:
        logger.info('')
        logger.info('━' * 60)
        logger.info(f'▶ 处理库: {db}')
        logger.info('━' * 60)
        stats = backfill_one_db(db, logger, args.dry_run)
        logger.info(
            f'统计: leader 总 {stats["total_leader"]}, 回填前空 {stats["empty_before"]}, '
            f'计划 {stats["planned"]}, 更新 {stats["updated"]}, '
            f'特征缺失 {stats["missing_trait_in_traits"]}, FIX 未覆盖 {stats["unknown_form_uid"]}'
        )

    logger.info('')
    logger.info('全部完成。')


if __name__ == '__main__':
    main()
