#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""backfill_is_player_version.py

精确回填 game_pet_id_maps / game_skill_id_maps 的 is_player_version 字段。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
背景
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

v40 schema 为 game_pet_id_maps / game_skill_id_maps 新增 is_player_version
字段，用于 findGameBaseConfIdByLocal / findGameSkillIdByLocal 优先返回玩家
版本 ID（替代 v37 的 ORDER BY DESC 启发式）。

v40 迁移（database.dart 步骤7 + _migrate_v40_schema.py 步骤5）仅对**技能**
用了简单前缀规则（702xxxx → 1，其余 → 0），**精灵**全部留默认 0。

本脚本完成精确回填：
- 精灵：基于 PETBASE_CONF.json 的 pictorial_book_id 字段判定
  （pictorial_book_id > 0 = 图鉴精灵 = 玩家版本）
- 技能：幂等重应用 702 前缀规则（与 v40 迁移一致，不改变当前值）

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
判定规则（用户确认 2026-07-24）
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

精灵（game_pet_id_maps）：
  is_player_version = 1  当 PETBASE_CONF[game_base_conf_id].pictorial_book_id > 0
  is_player_version = 0  否则（NPC/测试精灵，或 PETBASE_CONF 未覆盖）

  选择 pictorial_book_id 而非 legal_petbase 的理由：
  - pictorial_book_id > 0 覆盖全部图鉴精灵（554 只），与 ThreeWayDiffService
    现有 NPC 过滤逻辑一致
  - legal_petbase == 1 仅覆盖 426 只，漏 128 只真实图鉴精灵（帕尔萨斯/里奥/
    凡雀等 legal_petbase 为 null 但在图鉴中）

技能（game_skill_id_maps）：
  is_player_version = 1  当 7020000 <= game_skill_id < 7030000
  is_player_version = 0  否则

  与 v40 迁移完全一致（database.dart:1398-1399 / _migrate_v40_schema.py:236-237）。
  702 前缀是唯一经 spec 样本确认的玩家信号（防御：7020780 玩家 / 7000320 NPC）。
  重应用的目的是幂等保证，不改变当前值。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
实际数据状态（探测于 2026-07-24）
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

- game_pet_id_maps：453 行，全部 is_player_version=0，全部 baseConfId 在
  PETBASE_CONF 中且 pictorial_book_id > 0 → 回填后全部=1
- game_skill_id_maps：784 行，95 行=1（702前缀），689 行=0 → 幂等，无变化
- 两表均无多映射（每个 local_uid 唯一对应一个 game ID），因此字段当前无
  实际区分作用，属数据准确性 + 未来防备（NPC 映射并入时才产生区分作用）

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
安全要求
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

- 单事务执行（BEGIN/COMMIT/ROLLBACK），异常整体回滚
- 正式执行前调用 backup_db 备份（dry-run 模式跳过）
- 支持 --dry-run 参数（仅预览不写入）
- 仅修改 is_player_version 字段，不动其他列

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
用法
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

    # 预览模式：仅打印统计，不写入 DB，不备份
    python tools/backfill_is_player_version.py --dry-run

    # 正式执行：先备份再单事务写入
    python tools/backfill_is_player_version.py

    # 指定数据库路径
    python tools/backfill_is_player_version.py --db path/to/db.sqlite

    # 指定 PETBASE_CONF.json 路径
    python tools/backfill_is_player_version.py --petbase-conf path/to/PETBASE_CONF.json

依赖：仅 Python 标准库 + backup_db 模块（同目录）
"""

import argparse
import json
import logging
import os
import sqlite3
import sys
import time
from typing import Dict, Optional

# 复用 backup_db 模块（与 backfill_v39_form_uid_and_form_type.py 风格一致）
from backup_db import backup_db, DEFAULT_DB


# ══════════════════════════════════════════════════════════════
# 常量配置
# ══════════════════════════════════════════════════════════════

# PETBASE_CONF.json 默认路径（pak-public-kit 数据提取数据）
DEFAULT_PETBASE_CONF = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    'temp_references', 'github_references', 'pak-public-kit',
    'output', 'data', 'BinData', 'PETBASE_CONF.json',
)

LOG_PATH = os.path.join(
    os.path.dirname(os.path.abspath(__file__)),
    'backfill_is_player_version.log',
)

# 技能 702 前缀规则常量（与 v40 迁移 database.dart:1398-1399 一致）
SKILL_PLAYER_PREFIX_MIN = 7020000
SKILL_PLAYER_PREFIX_MAX = 7030000  # exclusive


# ══════════════════════════════════════════════════════════════
# 日志配置
# ══════════════════════════════════════════════════════════════

def setup_logging(verbose: bool = False) -> logging.Logger:
    """配置日志：控制台 + 文件（追加模式）。

    复用 backfill_game_skill_id.py 的日志风格。
    """
    logger = logging.getLogger('backfill_is_player_version')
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
# 数据加载
# ══════════════════════════════════════════════════════════════

def load_petbase_pictorial_map(
    petbase_conf_path: str,
    logger: logging.Logger,
) -> Dict[int, int]:
    """加载 PETBASE_CONF.json，构建 baseConfId → pictorial_book_id 映射。

    PETBASE_CONF.json 结构：
        {
          "RocoDataRows": {
            "<id_str>": { "id": <int>, "pictorial_book_id": <int|null>, ... },
            ...
          }
        }

    Args:
        petbase_conf_path: PETBASE_CONF.json 文件路径
        logger: 日志记录器

    Returns:
        {baseConfId: pictorial_book_id} 映射。
        pictorial_book_id 为 null/缺失时存 0。

    Raises:
        FileNotFoundError: 文件不存在
        ValueError: JSON 解析失败或结构异常
    """
    if not os.path.exists(petbase_conf_path):
        raise FileNotFoundError(
            f'PETBASE_CONF.json 不存在: {petbase_conf_path}'
        )

    logger.info(f'加载 PETBASE_CONF.json: {petbase_conf_path}')
    with open(petbase_conf_path, 'r', encoding='utf-8') as f:
        raw = f.read()

    try:
        data = json.loads(raw)
    except json.JSONDecodeError as e:
        raise ValueError(f'PETBASE_CONF.json 解析失败: {e}')

    rows = data.get('RocoDataRows')
    if not isinstance(rows, dict):
        raise ValueError(
            'PETBASE_CONF.json 结构异常：缺少 RocoDataRows 对象'
        )

    pictorial_map: Dict[int, int] = {}
    for entry in rows.values():
        if not isinstance(entry, dict):
            continue
        base_conf_id = entry.get('id')
        if not isinstance(base_conf_id, int):
            continue
        pict = entry.get('pictorial_book_id')
        # null/缺失/非 int 统一归一化为 0
        pictorial_map[base_conf_id] = pict if isinstance(pict, int) else 0

    logger.info(f'  PETBASE_CONF 加载完成: {len(pictorial_map)} 条精灵配置')
    player_count = sum(1 for v in pictorial_map.values() if v > 0)
    logger.info(f'  其中 pictorial_book_id > 0（玩家精灵）: {player_count} 条')

    return pictorial_map


# ══════════════════════════════════════════════════════════════
# 回填逻辑
# ══════════════════════════════════════════════════════════════

def backfill_pets(
    conn: sqlite3.Connection,
    pictorial_map: Dict[int, int],
    logger: logging.Logger,
) -> Dict[str, int]:
    """回填 game_pet_id_maps.is_player_version。

    使用临时表（_player_pets）承载 baseConfId → is_player 映射，
    通过 UPDATE ... FROM 子查询一次性更新全部行。
    PETBASE_CONF 未覆盖的 baseConfId 默认置 0（COALESCE 兜底）。

    Args:
        conn: SQLite 连接（已在事务中）
        pictorial_map: {baseConfId: pictorial_book_id} 映射
        logger: 日志记录器

    Returns:
        统计字典：
        {
            'total': 总行数,
            'set_to_1': 设为 1 的行数,
            'set_to_0': 设为 0 的行数,
            'changed': 实际变更行数,
            'not_in_conf': PETBASE_CONF 未覆盖的 baseConfId 数量,
        }
    """
    logger.info('── 回填 game_pet_id_maps.is_player_version ──')

    # 回填前的分布（用于计算 changed）
    before = conn.execute(
        'SELECT is_player_version, COUNT(*) FROM game_pet_id_maps '
        'GROUP BY is_player_version'
    ).fetchall()
    before_dist = {row[0]: row[1] for row in before}
    logger.info(f'  回填前分布: {dict(before_dist)}')

    total = conn.execute(
        'SELECT COUNT(*) FROM game_pet_id_maps'
    ).fetchone()[0]

    # 读取所有 baseConfId，统计 PETBASE_CONF 未覆盖数量
    db_ids = [row[0] for row in conn.execute(
        'SELECT game_base_conf_id FROM game_pet_id_maps'
    ).fetchall()]
    not_in_conf = [bid for bid in db_ids if bid not in pictorial_map]
    if not_in_conf:
        logger.warning(
            f'  {len(not_in_conf)} 个 baseConfId 未在 PETBASE_CONF 中找到，'
            f'将置 is_player_version=0: {not_in_conf[:10]}'
        )

    # 创建临时表（事务内，自动随事务结束清理）
    conn.execute('DROP TABLE IF EXISTS _player_pets')
    conn.execute(
        'CREATE TABLE _player_pets '
        '(base_conf_id INTEGER PRIMARY KEY, is_player INTEGER NOT NULL)'
    )
    # 批量插入：仅插入 pictorial_map 中 is_player=1 的条目即可
    # （COALESCE 会把未匹配的置 0）。但为日志可读性，插入全量映射。
    batch = [
        (bid, 1 if pict > 0 else 0)
        for bid, pict in pictorial_map.items()
    ]
    conn.executemany(
        'INSERT INTO _player_pets (base_conf_id, is_player) VALUES (?, ?)',
        batch,
    )
    logger.info(f'  临时表 _player_pets 写入 {len(batch)} 行映射')

    # 一次性 UPDATE：用子查询查表，COALESCE 兜底未覆盖的为 0
    conn.execute(
        'UPDATE game_pet_id_maps '
        'SET is_player_version = COALESCE('
        '  (SELECT is_player FROM _player_pets '
        '   WHERE base_conf_id = game_pet_id_maps.game_base_conf_id), '
        '  0)'
    )

    # 回填后的分布
    after = conn.execute(
        'SELECT is_player_version, COUNT(*) FROM game_pet_id_maps '
        'GROUP BY is_player_version'
    ).fetchall()
    after_dist = {row[0]: row[1] for row in after}
    set_to_1 = after_dist.get(1, 0)
    set_to_0 = after_dist.get(0, 0)
    logger.info(f'  回填后分布: {dict(after_dist)}')

    # 实际变更行数 = 回填后 1 的数量 - 回填前 1 的数量 的绝对变化
    # （更准确：直接统计 is_player_version 变化的行数，但 SQLite 难以直接
    #  拿到 affected rows with changes。用分布差值近似。）
    before_1 = before_dist.get(1, 0)
    changed = abs(set_to_1 - before_1)
    logger.info(
        f'  统计: total={total}, set_to_1={set_to_1}, set_to_0={set_to_0}, '
        f'changed≈{changed}, not_in_conf={len(not_in_conf)}'
    )

    # 清理临时表
    conn.execute('DROP TABLE IF EXISTS _player_pets')

    return {
        'total': total,
        'set_to_1': set_to_1,
        'set_to_0': set_to_0,
        'changed': changed,
        'not_in_conf': len(not_in_conf),
    }


def backfill_skills(
    conn: sqlite3.Connection,
    logger: logging.Logger,
) -> Dict[str, int]:
    """幂等回填 game_skill_id_maps.is_player_version（702 前缀规则）。

    与 v40 迁移（database.dart:1398-1399 / _migrate_v40_schema.py:236-237）
    完全一致。重应用的目的是幂等保证：即使脚本重复执行或迁移未跑，结果一致。

    Args:
        conn: SQLite 连接（已在事务中）
        logger: 日志记录器

    Returns:
        统计字典：{'total', 'set_to_1', 'set_to_0', 'changed'}
    """
    logger.info('── 回填 game_skill_id_maps.is_player_version（702 前缀，幂等）──')

    before = conn.execute(
        'SELECT is_player_version, COUNT(*) FROM game_skill_id_maps '
        'GROUP BY is_player_version'
    ).fetchall()
    before_dist = {row[0]: row[1] for row in before}
    logger.info(f'  回填前分布: {dict(before_dist)}')

    total = conn.execute(
        'SELECT COUNT(*) FROM game_skill_id_maps'
    ).fetchone()[0]

    # 与 v40 迁移完全一致的 CASE 表达式
    conn.execute(
        f'UPDATE game_skill_id_maps '
        f'SET is_player_version = CASE '
        f'  WHEN game_skill_id >= {SKILL_PLAYER_PREFIX_MIN} '
        f'       AND game_skill_id < {SKILL_PLAYER_PREFIX_MAX} THEN 1 '
        f'  ELSE 0 END'
    )

    after = conn.execute(
        'SELECT is_player_version, COUNT(*) FROM game_skill_id_maps '
        'GROUP BY is_player_version'
    ).fetchall()
    after_dist = {row[0]: row[1] for row in after}
    set_to_1 = after_dist.get(1, 0)
    set_to_0 = after_dist.get(0, 0)
    logger.info(f'  回填后分布: {dict(after_dist)}')

    before_1 = before_dist.get(1, 0)
    changed = abs(set_to_1 - before_1)
    logger.info(
        f'  统计: total={total}, set_to_1={set_to_1}, set_to_0={set_to_0}, '
        f'changed≈{changed}（幂等时应为 0）'
    )

    return {
        'total': total,
        'set_to_1': set_to_1,
        'set_to_0': set_to_0,
        'changed': changed,
    }


# ══════════════════════════════════════════════════════════════
# 验证
# ══════════════════════════════════════════════════════════════

def verify_columns_exist(
    conn: sqlite3.Connection,
    logger: logging.Logger,
) -> bool:
    """验证 is_player_version 列在两表中存在（v40 迁移已跑的前置条件）。"""
    for table in ('game_pet_id_maps', 'game_skill_id_maps'):
        cols = [row[1] for row in conn.execute(f'PRAGMA table_info({table})')]
        if 'is_player_version' not in cols:
            logger.error(
                f'{table} 缺少 is_player_version 列，请先执行 v40 迁移'
                f'（schemaVersion >= 40）。当前列: {cols}'
            )
            return False
    logger.info('  列存在性校验通过：两表均有 is_player_version 列')
    return True


# ══════════════════════════════════════════════════════════════
# 主流程
# ══════════════════════════════════════════════════════════════

def main():
    parser = argparse.ArgumentParser(
        description='精确回填 game_pet_id_maps / game_skill_id_maps 的 is_player_version'
    )
    parser.add_argument(
        '--db', default=DEFAULT_DB,
        help=f'SQLite 数据库路径（默认: {DEFAULT_DB}）',
    )
    parser.add_argument(
        '--petbase-conf', default=DEFAULT_PETBASE_CONF,
        help=f'PETBASE_CONF.json 路径（默认: {DEFAULT_PETBASE_CONF}）',
    )
    parser.add_argument(
        '--dry-run', action='store_true',
        help='预览模式：仅打印统计，不写入 DB，不备份',
    )
    parser.add_argument(
        '--verbose', action='store_true',
        help='详细日志（DEBUG 级别）',
    )
    args = parser.parse_args()

    logger = setup_logging(args.verbose)
    start_time = time.time()

    logger.info('=' * 70)
    logger.info('is_player_version 精确回填脚本启动')
    logger.info('=' * 70)
    logger.info(f'数据库: {args.db}')
    logger.info(f'PETBASE_CONF: {args.petbase_conf}')
    logger.info(f'模式: {"dry-run（预览）" if args.dry_run else "正式执行"}')

    # ── 前置校验 ──
    if not os.path.exists(args.db):
        logger.error(f'#SYS_ERROR 数据库文件不存在: {args.db}')
        sys.exit(1)
    if not os.path.exists(args.petbase_conf):
        logger.error(f'#BIZ_EXCEPTION PETBASE_CONF.json 不存在: {args.petbase_conf}')
        sys.exit(1)

    # ── 加载 PETBASE_CONF（事务前，失败不污染 DB）──
    try:
        pictorial_map = load_petbase_pictorial_map(args.petbase_conf, logger)
    except (FileNotFoundError, ValueError) as e:
        logger.error(f'#BIZ_EXCEPTION 加载 PETBASE_CONF 失败: {e}')
        sys.exit(1)

    # ── 备份（dry-run 跳过）──
    if not args.dry_run:
        backup_path = backup_db(args.db, logger)
        if backup_path:
            logger.info(f'已备份数据库到: {backup_path}')
        else:
            logger.warning('备份失败，但继续执行（dry-run 模式可用 --dry-run 预览）')

    # ── 连接数据库 + 单事务执行 ──
    # busy_timeout：遇锁时等待最多 10s（应对杀毒/索引器瞬时占用备份后文件）
    conn = sqlite3.connect(args.db, timeout=10.0)
    conn.row_factory = sqlite3.Row
    conn.execute('PRAGMA busy_timeout = 10000')

    try:
        conn.execute('BEGIN')

        # 前置校验：列存在性
        if not verify_columns_exist(conn, logger):
            logger.error('#BIZ_EXCEPTION 列存在性校验失败，回滚事务')
            conn.execute('ROLLBACK')
            sys.exit(1)

        # 回填精灵
        pet_stats = backfill_pets(conn, pictorial_map, logger)

        # 回填技能（幂等）
        skill_stats = backfill_skills(conn, logger)

        if args.dry_run:
            # dry-run：回滚，不写入
            conn.execute('ROLLBACK')
            logger.info('dry-run 模式：事务已回滚（#ROLLBACK），未写入 DB')
            logger.info('=' * 70)
            logger.info('is_player_version 回填 dry-run 完成')
            logger.info('=' * 70)
            logger.info(f'  精灵: {pet_stats}')
            logger.info(f'  技能: {skill_stats}（幂等，应为 changed=0）')
            logger.info(f'  总耗时: {time.time() - start_time:.2f}s')
            logger.info('正式执行请去掉 --dry-run 参数')
        else:
            # 正式：提交
            conn.execute('COMMIT')
            logger.info('事务已提交（COMMIT） #MAIN_SUCCESS')
            logger.info('=' * 70)
            logger.info('is_player_version 回填完成')
            logger.info('=' * 70)
            logger.info(f'  精灵: {pet_stats}')
            logger.info(f'  技能: {skill_stats}（幂等，应为 changed=0）')
            logger.info(f'  总耗时: {time.time() - start_time:.2f}s')

    except Exception as e:
        conn.execute('ROLLBACK')
        logger.error(
            f'#SYS_ERROR 回填失败，事务已回滚（#ROLLBACK）: {e}',
            exc_info=True,
        )
        sys.exit(1)
    finally:
        conn.close()


if __name__ == '__main__':
    main()
