#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""backfill_effect_container_traits.py
回填 traits.is_effect_container 字段：标记"多效果容器特性"。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
适用场景
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

v50 schema 迁移已为 traits 表新增 is_effect_container 列，
DEFAULT 0 使所有旧数据被保守标记为非容器特性。本脚本根据
[EFFECT_CONTAINER_TRAIT_NAMES] 白名单精确回填，将多效果容器特性
（描述包含十多条独立效果，按分号/换行分隔）标记为 is_effect_container=1。

两种 schema 自动适配（按 traits 实际列名判定，无需参数）：
- Flutter/Drift schema（seed.db / loy_showdown.sqlite）：id 列 trait_id，名 列 trait_name
- Rust schema（assets/seed_data/seed_rust.db）：id 列 id，名 列 name
Rust schema 若缺 is_effect_container 列，自动 ALTER TABLE ADD COLUMN（幂等），
不重建库、不触碰其他列；随后按特性名 UPDATE 白名单两行 flag，与 Flutter 端口径一致。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
多效果容器特性定义
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

此类特性的描述包含多条独立效果（按分号/换行分隔），如：
- "稀兽花宝"（18 种血脉效果）：电/光/冰/普/虫/翼/幽/草/水/萌/龙/毒/地/幻/恶/机/火/武
- "契约的形状"（16 种咕噜球效果）：普通球/高级球/国王球/美妙球/调温球/光合球/...

反向查找时按 trait_effects 表的 effect_text 单条匹配术语，
而非按 trait.description 整条匹配，让用户看到具体命中哪条效果。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
安全要求
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

- 单事务执行（BEGIN/COMMIT/ROLLBACK），异常整体回滚
- 导入前调用 backup_db 备份（dry-run 模式跳过）
- 支持 --dry-run 参数（仅预览不写入）
- 仅更新 is_effect_container 字段，红线字段（trait_name/description 等）不修改
- 幂等：可重复执行，每次根据白名单重新判定

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
用法
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

    # 预览模式：仅打印统计，不写入 DB，不备份
    python tools/backfill_effect_container_traits.py --dry-run

    # 正式执行：先备份再单事务写入
    python tools/backfill_effect_container_traits.py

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
# 多效果容器特性白名单
# ══════════════════════════════════════════════════════════════

# 用户确认（2026-07-26 v50）：
# 当前仅"稀兽花宝"和"契约的形状"两个特性属于多效果容器特性。
# 这两个特性的描述结构为"引导句 + 多条 `标签：效果；` 形式的独立效果"。
#
# 扩展点：未来若有新特性也属于多效果容器结构（如同格式描述的多分支效果），
# 只需将特性名加入此列表即可。配套需要运行 parse_trait_effects.py
# 将描述拆分为 trait_effects 表条目。
#
# 不使用程序化识别（如"含 ≥5 个分号"）的原因：
# - 部分普通特性描述也含多个分号（如多句说明），但语义上属于单一效果
# - 白名单方式更安全、可控，避免误标记导致反向查找逻辑分支错误
EFFECT_CONTAINER_TRAIT_NAMES = [
    '稀兽花宝',
    '契约的形状',
]


# ══════════════════════════════════════════════════════════════
# 日志配置
# ══════════════════════════════════════════════════════════════

def setup_logging(verbose: bool = False) -> logging.Logger:
    """配置日志：控制台 + 文件（backfill_effect_container_traits.log）。"""
    log_fmt = '%(asctime)s [%(levelname)s] %(message)s'
    log_datefmt = '%Y-%m-%d %H:%M:%S'
    logging.basicConfig(
        level=logging.DEBUG if verbose else logging.INFO,
        format=log_fmt,
        datefmt=log_datefmt,
    )
    logger = logging.getLogger('backfill_effect_container_traits')

    log_file = os.path.join(
        os.path.dirname(os.path.abspath(__file__)),
        'backfill_effect_container_traits.log',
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

# SQL 模板：仅更新 is_effect_container 字段（红线字段 name/description 不修改），
# WHERE 用特性名精确定位行；列名随 schema 变化（Flutter: trait_name / Rust: name）。
UPDATE_IS_EFFECT_CONTAINER_TEMPLATE = (
    'UPDATE traits SET is_effect_container = ? WHERE {name_col} = ?'
)

# traits 专属列名（按 schema 判定），用于拼接 SELECT / UPDATE 语句
TRAIT_ID_COL_FLUTTER = 'trait_id'
TRAIT_NAME_COL_FLUTTER = 'trait_name'
TRAIT_ID_COL_RUST = 'id'
TRAIT_NAME_COL_RUST = 'name'


def detect_trait_schema(cols: list) -> tuple:
    """按 traits 实际列名判定 schema，返回 (id_col, name_col)。

    - Flutter/Drift schema: ('trait_id', 'trait_name')
    - Rust schema:          ('id', 'name')
    """
    if TRAIT_NAME_COL_FLUTTER in cols:
        return TRAIT_ID_COL_FLUTTER, TRAIT_NAME_COL_FLUTTER
    if TRAIT_NAME_COL_RUST in cols:
        return TRAIT_ID_COL_RUST, TRAIT_NAME_COL_RUST
    raise ValueError(f'traits 表列名无法识别（既无 trait_name 也无 name）: {cols}')


def backfill_effect_container_traits(
    conn: sqlite3.Connection,
    logger: logging.Logger,
    dry_run: bool = False,
    id_col: str = TRAIT_ID_COL_FLUTTER,
    name_col: str = TRAIT_NAME_COL_FLUTTER,
) -> dict:
    """回填 traits.is_effect_container 字段。

    判定规则：
      - trait_name ∈ EFFECT_CONTAINER_TRAIT_NAMES → is_effect_container=1
      - 其他 → is_effect_container=0（重置非白名单的旧标记，保证幂等）

    返回: 统计字典 {total, container_count, updated_to_1, updated_to_0}
    """
    stats = {
        'total': 0,
        'container_count': 0,
        'updated_to_1': 0,
        'updated_to_0': 0,
    }

    # 查询所有特性并统计总数
    cur = conn.execute(f'SELECT {id_col}, trait_uid, {name_col} FROM traits')
    all_traits = cur.fetchall()
    stats['total'] = len(all_traits)

    # 找出白名单中的特性（实际存在于数据库的）
    container_traits_in_db = []
    for tid, tuid, tname in all_traits:
        if tname in EFFECT_CONTAINER_TRAIT_NAMES:
            container_traits_in_db.append((tid, tuid, tname))
    stats['container_count'] = len(container_traits_in_db)

    # 检查白名单中的特性是否都存在
    found_names = {tname for _, _, tname in container_traits_in_db}
    missing_names = set(EFFECT_CONTAINER_TRAIT_NAMES) - found_names
    if missing_names:
        logger.warning(
            f'⚠️ 白名单中以下特性在数据库中不存在: {sorted(missing_names)}'
        )

    logger.info(
        f'判定结果: 总 {stats["total"]} 条特性, '
        f'容器特性 {stats["container_count"]} 条 '
        f'(白名单 {len(EFFECT_CONTAINER_TRAIT_NAMES)} 个, '
        f'实际命中 {len(container_traits_in_db)} 个)'
    )
    for tid, tuid, tname in container_traits_in_db:
        logger.info(f'  ✓ {tname} ({id_col}={tid}, trait_uid={tuid})')

    if dry_run:
        logger.info('【DryRun 模式】不执行 UPDATE，仅预览判定结果')
        return stats

    # 单事务批量 UPDATE
    # 1. 先重置所有特性为 is_effect_container=0（保证幂等）
    cur = conn.execute('UPDATE traits SET is_effect_container = 0')
    stats['updated_to_0'] = cur.rowcount
    logger.info(f'已重置 {stats["updated_to_0"]} 行为 is_effect_container=0')

    # 2. 再将白名单中的特性标记为 1
    update_sql = UPDATE_IS_EFFECT_CONTAINER_TEMPLATE.format(name_col=name_col)
    for tname in EFFECT_CONTAINER_TRAIT_NAMES:
        cur = conn.execute(update_sql, (1, tname))
        stats['updated_to_1'] += cur.rowcount
    logger.info(f'已标记 {stats["updated_to_1"]} 行为 is_effect_container=1')

    return stats


# ══════════════════════════════════════════════════════════════
# 验证统计
# ══════════════════════════════════════════════════════════════

def print_verification_stats(
    conn: sqlite3.Connection,
    logger: logging.Logger,
    id_col: str = TRAIT_ID_COL_FLUTTER,
    name_col: str = TRAIT_NAME_COL_FLUTTER,
):
    """输出回填后 is_effect_container 分布验证信息。"""
    logger.info('━' * 50)
    logger.info('回填后验证统计')
    logger.info('━' * 50)

    cur = conn.execute(
        'SELECT is_effect_container, COUNT(*) FROM traits '
        'GROUP BY is_effect_container ORDER BY is_effect_container'
    )
    for val, cnt in cur.fetchall():
        label = '多效果容器特性' if val == 1 else '普通特性'
        logger.info(f'  is_effect_container={val} ({label}): {cnt} 条')

    # 列出所有容器特性
    cur = conn.execute(
        f'SELECT {id_col}, trait_uid, {name_col} FROM traits '
        f'WHERE is_effect_container = 1 ORDER BY {name_col}'
    )
    container_traits = cur.fetchall()
    if container_traits:
        logger.info(f'  容器特性列表:')
        for tid, tuid, tname in container_traits:
            logger.info(f'    - {tname} ({id_col}={tid}, trait_uid={tuid})')


# ══════════════════════════════════════════════════════════════
# 入口
# ══════════════════════════════════════════════════════════════

def main():
    parser = argparse.ArgumentParser(
        description='回填 traits.is_effect_container 字段（标记多效果容器特性）'
    )
    parser.add_argument('--db', default=DEFAULT_DB, help='SQLite 数据库路径')
    parser.add_argument('--dry-run', action='store_true', help='仅预览不写入')
    parser.add_argument('--verbose', action='store_true', help='输出 DEBUG 日志')
    args = parser.parse_args()

    logger = setup_logging(args.verbose)

    logger.info('=' * 60)
    logger.info('backfill_effect_container_traits.py 启动')
    logger.info('=' * 60)
    logger.info(f'数据库: {args.db}')
    logger.info(f'DryRun 模式: {args.dry_run}')
    logger.info(f'白名单 ({len(EFFECT_CONTAINER_TRAIT_NAMES)} 个): {EFFECT_CONTAINER_TRAIT_NAMES}')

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
        # 1. 读取 traits 列并判定 schema（Flutter: trait_id/trait_name；Rust: id/name）
        cur = conn.execute('PRAGMA table_info(traits)')
        cols = [r[1] for r in cur.fetchall()]
        if not cols:
            logger.error('数据库缺少 traits 表，无法回填 is_effect_container')
            sys.exit(1)
        try:
            id_col, name_col = detect_trait_schema(cols)
        except ValueError as e:
            logger.error(str(e))
            sys.exit(1)
        logger.info(f'traits schema 判定: id 列={id_col}, 名 列={name_col}')

        conn.execute('BEGIN')

        # 2. is_effect_container 列缺失时幂等补列（Rust schema 由旧迁移产出可能缺列；
        #    不重建库、不触碰其他列；DDL 在同一事务内，失败随之回滚）
        #    dry-run 下仅提示、不落库（保持「仅预览不写入」契约）
        if 'is_effect_container' not in cols:
            if args.dry_run:
                logger.info('【DryRun 模式】traits 缺 is_effect_container 列，正式执行时将补列（本次不写入）')
            else:
                conn.execute(
                    'ALTER TABLE traits ADD COLUMN is_effect_container INTEGER DEFAULT 0'
                )
                logger.info('traits 缺 is_effect_container 列，已补列（INTEGER DEFAULT 0）')
        else:
            logger.info('traits 已有 is_effect_container 列，跳过补列')

        logger.info('── 开始回填 is_effect_container ──')
        stats = backfill_effect_container_traits(
            conn, logger, args.dry_run, id_col=id_col, name_col=name_col
        )
        conn.execute('COMMIT')
        logger.info('✅ 回填事务已提交')

        # 验证统计（只读，事务已提交）
        if not args.dry_run:
            print_verification_stats(conn, logger, id_col=id_col, name_col=name_col)

        logger.info('')
        logger.info('回填完成。')
        logger.info(
            f'统计: 总 {stats["total"]} 条, '
            f'容器特性 {stats["container_count"]} 条, '
            f'UPDATE→1 {stats["updated_to_1"]} 行, '
            f'UPDATE→0 {stats["updated_to_0"]} 行'
        )
        logger.info(
            '注意：接下来需要运行 parse_trait_effects.py 拆分描述到 trait_effects 表'
        )

    except Exception as e:
        conn.execute('ROLLBACK')
        logger.error(f'回填失败，事务已回滚: {e}', exc_info=True)
        sys.exit(1)
    finally:
        conn.close()


if __name__ == '__main__':
    main()
