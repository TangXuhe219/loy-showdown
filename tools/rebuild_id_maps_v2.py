#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""rebuild_id_maps_v2.py

从 pak-public-kit 数据提取数据重建 game_pet_id_maps / game_skill_id_maps 映射表，
并生成应对技能清单 counter_skill_ids.json。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
背景（用户确认 2026-07-27）
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

旧脚本 `rebuild_id_maps.py` 的缺陷：
1. 使用已弃用的 `local_pet_form_id`（INT 主键），与 v37 重构后的
   `local_pet_form_uid`（String）字段不符。
2. 数据源是 `loy_pack_workspace/active_pack/`（已弃用目录），
   不是 `pak-public-kit/output/data/`（最新数据提取数据）。
3. 不支持 v40 新增的 `is_player_version` 字段。
4. 没有区分真实可学技能 vs 应对技能，导致应对技能（如 7160350=萌2）
   被错误地尝试映射到本地技能，触发"未在映射表中找到"警告。
5. 缺乏 dry-run、日志文件输出、备份等安全措施。

本 v2 脚本：
- 数据源：`pak-public-kit/output/data/`（与项目其他 backfill 脚本一致）
- 字段：使用 `local_pet_form_uid` / `local_skill_uid`（v37）+ `is_player_version`（v40）
- 应对技能：单独存入 `assets/seed_data/counter_skill_ids.json`，
  阵容码导入时识别并给出友好警告（不再尝试映射到本地技能）
- 安全：dry-run、单事务、自动备份

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
数据源与匹配规则（用户确认 2026-07-27）
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

【精灵映射 game_pet_id_maps】
- 数据源：Pets.json（list，每条 entry 含 id/name/localized.zh.name/form）
- 匹配键：(zh_name, form_or_empty)
  - 数据提取 form='default' 或 None → 归一化为空字符串 ''
  - 本地 pet_forms.form_name='' 即 default 形态
  - 例：加油蟹在 Pets.json 有两条
    - id=3660 form='default'     → 匹配本地 form_uid=6459c932e21f5765
    - id=3743 form='单只海葵的样子' → 匹配本地 form_uid=552e57acf2331553
- is_player_version：基于 PETBASE_CONF[game_base_conf_id].pictorial_book_id > 0
  （与 backfill_is_player_version.py 一致）
- 匹配失败时跳过写入：game_pet_id_maps.local_pet_form_uid 有 NOT NULL 约束
  （v37 重构后），且映射表语义是「已建立的双向映射」，未匹配 ID 不进入映射表。
  阵容码导入时若在映射表未命中，回退到「未在映射表中找到」警告，
  该警告已携带游戏 ID，足以让用户定位「本地缺这只精灵」的问题。

【技能映射 game_skill_id_maps】
- 数据源：moves.json（list，每条 entry 含 id/name/localized.zh.name）
  仅 moves.json 收录的技能是"真实可学技能"，会进入映射表。
- 应对技能（SkillIconIndex 有但 moves.json 无）不进入映射表，
  而是单独存入 counter_skill_ids.json。
- 匹配键：zh_name → skills.name
- is_player_version：与 v40 迁移一致
  `7020000 <= game_skill_id < 7030000` → 1，否则 0

【应对技能清单 counter_skill_ids.json】
- 数据源：SkillIconIndex.json - moves.json 的差集
- 输出：assets/seed_data/counter_skill_ids.json
- 字段：[{id, name, description}, ...]
- 用途：客户端通过 CounterSkillRegistry 识别应对技能，
  阵容码导入时给出"应对技能，已忽略"的友好警告。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
附带回填：pet_forms.game_pet_id / skills.game_skill_id
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

本地 pet_forms 表有 `game_pet_id` 字段（与 game_pet_id_maps 表的
game_base_conf_id 等价，但写入 pet_forms 行级字段便于直接查询），
本脚本顺带回填：
- 重建 game_pet_id_maps 后，对每个匹配成功的本地 form_uid，
  UPDATE pet_forms SET game_pet_id = ? WHERE form_uid = ?

skills 表的 game_skill_id 字段同理回填。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
安全要求
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

- 单事务执行（BEGIN/COMMIT/ROLLBACK），异常整体回滚
- 正式执行前调用 backup_db 备份（dry-run 模式跳过）
- 支持 --dry-run 参数（仅预览不写入）
- 不修改 pet_forms.pokedex_no / pet_name / form_name（红线字段）

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
用法
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

    # 预览模式：仅打印统计，不写入 DB，不备份
    python tools/rebuild_id_maps_v2.py --dry-run

    # 正式执行：先备份再单事务写入
    python tools/rebuild_id_maps_v2.py

    # 指定数据库路径
    python tools/rebuild_id_maps_v2.py --db path/to/db.sqlite

依赖：仅 Python 标准库 + backup_db 模块（同目录）
"""

import argparse
import json
import logging
import os
import sqlite3
import sys
import time
import unicodedata
from typing import Dict, List, Optional, Set, Tuple

# 复用 backup_db 模块（与 backfill_is_player_version.py 风格一致）
from backup_db import backup_db, DEFAULT_DB


# ══════════════════════════════════════════════════════════════
# 常量配置
# ══════════════════════════════════════════════════════════════

_PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# pak-public-kit 数据提取数据根目录（数据源）
PACK_ROOT = os.path.join(
    _PROJECT_ROOT,
    'temp_references', 'github_references', 'pak-public-kit',
    'output', 'data',
)

# 数据源文件路径
PETS_JSON = os.path.join(PACK_ROOT, 'Pets.json')
PETBASE_CONF_JSON = os.path.join(PACK_ROOT, 'BinData', 'PETBASE_CONF.json')
MOVES_JSON = os.path.join(PACK_ROOT, 'moves.json')
SKILL_ICON_INDEX_JSON = os.path.join(PACK_ROOT, 'SkillIconIndex.json')

# 输出文件：应对技能清单
COUNTER_SKILL_IDS_JSON = os.path.join(
    _PROJECT_ROOT, 'assets', 'seed_data', 'counter_skill_ids.json'
)

# 日志文件路径
LOG_PATH = os.path.join(
    os.path.dirname(os.path.abspath(__file__)),
    'rebuild_id_maps_v2.log',
)

# 技能 702 前缀规则常量（与 v40 迁移 database.dart:1398-1399 一致）
SKILL_PLAYER_PREFIX_MIN = 7020000
SKILL_PLAYER_PREFIX_MAX = 7030000  # exclusive

# 技能 ID 范围（7xxxxxx 段视为游戏技能 ID）
SKILL_ID_MIN = 7000000
SKILL_ID_MAX = 8000000  # exclusive


# ══════════════════════════════════════════════════════════════
# 日志配置
# ══════════════════════════════════════════════════════════════

def setup_logging(verbose: bool = False) -> logging.Logger:
    """配置日志：控制台 + 文件（追加模式）。

    复用 backfill_is_player_version.py 的日志风格。
    """
    logger = logging.getLogger('rebuild_id_maps_v2')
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
# 名称归一化
# ══════════════════════════════════════════════════════════════

def strip_zero_width(text: str) -> str:
    """移除零宽字符，避免同名字符串因隐藏字符导致匹配失败。

    复用 backfill_game_skill_id.py 的实现。
    """
    if not text:
        return ''
    return ''.join(ch for ch in text if unicodedata.category(ch) != 'Cf')


def normalize_name(text: str) -> str:
    """名称归一化：移除零宽字符 + 首尾空白。

    用于精灵名 / 技能名匹配，避免数据源与本地 DB 因编码差异导致漏匹配。
    """
    if not text:
        return ''
    return strip_zero_width(text).strip()


def normalize_form_name(form: Optional[str]) -> str:
    """form 字段归一化。

    数据提取数据中 form='default' 表示默认形态，
    本地 pet_forms.form_name='' 也表示默认形态，
    归一化后两者匹配。
    """
    if not form or form == 'default':
        return ''
    return normalize_name(form)


# ══════════════════════════════════════════════════════════════
# 数据加载
# ══════════════════════════════════════════════════════════════

def load_pets_json(logger: logging.Logger) -> List[dict]:
    """加载 Pets.json。

    结构：list[entry]，每个 entry 含：
    - id: 游戏精灵 ID（game_base_conf_id）
    - name: 拼音标识（如 jiayouxiedanzhi）
    - form: 形态名（如 'default' 或 '单只海葵的样子'）
    - localized.zh.name: 中文名（如 加油蟹）
    - implemented: 是否实装
    - evolves_from_id: 进化前 ID
    """
    if not os.path.exists(PETS_JSON):
        raise FileNotFoundError(f'Pets.json 不存在: {PETS_JSON}')
    logger.info(f'加载 Pets.json: {PETS_JSON}')
    with open(PETS_JSON, 'r', encoding='utf-8') as f:
        data = json.load(f)
    if not isinstance(data, list):
        raise ValueError('Pets.json 结构异常：顶层应为 list')
    logger.info(f'  Pets.json 加载完成: {len(data)} 条精灵')
    return data


def load_petbase_conf(logger: logging.Logger) -> Dict[int, dict]:
    """加载 PETBASE_CONF.json。

    结构：{RocoDataRows: {"<id_str>": {id, pictorial_book_id, legal_petbase, ...}}}
    用于判断 is_player_version（pictorial_book_id > 0 = 玩家精灵）。
    """
    if not os.path.exists(PETBASE_CONF_JSON):
        raise FileNotFoundError(f'PETBASE_CONF.json 不存在: {PETBASE_CONF_JSON}')
    logger.info(f'加载 PETBASE_CONF.json: {PETBASE_CONF_JSON}')
    with open(PETBASE_CONF_JSON, 'r', encoding='utf-8') as f:
        data = json.load(f)
    rows = data.get('RocoDataRows', data) if isinstance(data, dict) else {}
    result: Dict[int, dict] = {}
    for key, entry in rows.items():
        if not isinstance(entry, dict):
            continue
        try:
            entry_id = int(key)
        except (TypeError, ValueError):
            continue
        result[entry_id] = entry
    logger.info(f'  PETBASE_CONF 加载完成: {len(result)} 条精灵配置')
    return result


def load_moves_json(logger: logging.Logger) -> List[dict]:
    """加载 moves.json（真实可学技能）。

    结构：list[entry]，每个 entry 含：
    - id: 游戏技能 ID（game_skill_id）
    - name: 拼音标识
    - localized.zh.name: 中文名
    """
    if not os.path.exists(MOVES_JSON):
        raise FileNotFoundError(f'moves.json 不存在: {MOVES_JSON}')
    logger.info(f'加载 moves.json: {MOVES_JSON}')
    with open(MOVES_JSON, 'r', encoding='utf-8') as f:
        data = json.load(f)
    if not isinstance(data, list):
        raise ValueError('moves.json 结构异常：顶层应为 list')
    logger.info(f'  moves.json 加载完成: {len(data)} 条真实可学技能')
    return data


def load_skill_icon_index(logger: logging.Logger) -> List[dict]:
    """加载 SkillIconIndex.json（全部技能含应对技能）。

    结构：{RocoDataRows: {"<id_str>": {id, name, description, localized, ...}}}
    SkillIconIndex 收录所有技能图标条目，包括：
    - 真实可学技能（moves.json 也有）
    - 应对技能（moves.json 没有，如 7160350=萌2）
    """
    if not os.path.exists(SKILL_ICON_INDEX_JSON):
        raise FileNotFoundError(f'SkillIconIndex.json 不存在: {SKILL_ICON_INDEX_JSON}')
    logger.info(f'加载 SkillIconIndex.json: {SKILL_ICON_INDEX_JSON}')
    with open(SKILL_ICON_INDEX_JSON, 'r', encoding='utf-8') as f:
        data = json.load(f)
    rows = data.get('RocoDataRows', data) if isinstance(data, dict) else data
    if isinstance(rows, dict):
        # 转 list
        result = []
        for key, entry in rows.items():
            if not isinstance(entry, dict):
                continue
            try:
                entry_id = int(key)
            except (TypeError, ValueError):
                continue
            entry_with_id = dict(entry)
            entry_with_id.setdefault('id', entry_id)
            result.append(entry_with_id)
        logger.info(f'  SkillIconIndex 加载完成: {len(result)} 条技能')
        return result
    elif isinstance(rows, list):
        logger.info(f'  SkillIconIndex 加载完成: {len(rows)} 条技能')
        return rows
    else:
        raise ValueError('SkillIconIndex.json 结构异常')


# ══════════════════════════════════════════════════════════════
# 重建 game_pet_id_maps
# ══════════════════════════════════════════════════════════════

def build_local_pet_form_index(
    conn: sqlite3.Connection,
    logger: logging.Logger,
) -> Dict[Tuple[str, str], str]:
    """构建本地 pet_forms 索引：(pet_name, form_name) → form_uid。

    用于按 (中文名, 形态名) 快速查找本地 form_uid。
    如果存在重复 key（同名同形态多行），保留第一条并记录警告。
    """
    cur = conn.execute('SELECT form_uid, pet_name, form_name FROM pet_forms')
    index: Dict[Tuple[str, str], str] = {}
    duplicate_keys: List[Tuple[str, str]] = []
    for form_uid, pet_name, form_name in cur.fetchall():
        pet_name_norm = normalize_name(pet_name)
        form_name_norm = normalize_name(form_name or '')
        key = (pet_name_norm, form_name_norm)
        if key in index:
            duplicate_keys.append(key)
            logger.warning(
                f'  pet_forms 重复 key: ({pet_name!r}, {form_name!r}) '
                f'已存在 form_uid={index[key]}，新 form_uid={form_uid} 跳过'
            )
            continue
        index[key] = form_uid
    logger.info(f'  本地 pet_forms 索引构建完成: {len(index)} 个 (pet_name, form_name) 组合')
    if duplicate_keys:
        logger.warning(f'  pet_forms 共有 {len(duplicate_keys)} 个重复 key 已跳过')
    return index


def rebuild_game_pet_id_maps(
    conn: sqlite3.Connection,
    pets_data: List[dict],
    petbase_conf: Dict[int, dict],
    local_pet_index: Dict[Tuple[str, str], str],
    dry_run: bool,
    logger: logging.Logger,
) -> Dict[str, int]:
    """重建 game_pet_id_maps 表。

    流程：
    1. 收集 Pets.json 中所有 (id, zh_name, form) 条目
    2. 按 (zh_name, form) 匹配本地 pet_forms 得到 form_uid
    3. 用 PETBASE_CONF[id].pictorial_book_id 判定 is_player_version
    4. 清空 game_pet_id_maps 表后批量插入
    5. 回填 pet_forms.game_pet_id（仅匹配成功的行）

    匹配失败时（本地无对应 form）：
    - 仍写入 game_base_conf_id（local_pet_form_uid 为 NULL），
      让阵容码导入时能识别"游戏 ID 已知但本地无对应精灵"
    - 不回填 pet_forms.game_pet_id
    """
    logger.info('── 重建 game_pet_id_maps ──')

    # 旧分布（用于日志）
    before_count = conn.execute(
        'SELECT COUNT(*) FROM game_pet_id_maps'
    ).fetchone()[0]
    logger.info(f'  重建前行数: {before_count}')

    # 收集 Pets.json 条目：去重（同 game_base_conf_id 多次出现只保留一条）
    entries: Dict[int, dict] = {}  # game_base_conf_id → entry
    for entry in pets_data:
        gid = entry.get('id')
        if not isinstance(gid, int):
            continue
        # 跳过明显异常的 ID（如 5xxx 段，但保留以防有合法条目）
        entries[gid] = entry
    logger.info(f'  Pets.json 收集到 {len(entries)} 个唯一 game_base_conf_id')

    # 构建 (zh_name, form_norm) → game_base_conf_id 的反向索引
    # 用于检测同名同形态多 ID（如某些条目可能重复）
    matched_count = 0
    unmatched_count = 0
    unmatched_examples: List[Tuple[int, str, str]] = []
    rows_to_insert: List[Tuple[int, Optional[str], int]] = []
    pet_forms_updates: List[Tuple[Optional[int], str]] = []  # (game_pet_id, form_uid)

    for gid, entry in entries.items():
        zh_name = (entry.get('localized') or {}).get('zh', {}).get('name', '')
        zh_name_norm = normalize_name(zh_name)
        form_norm = normalize_form_name(entry.get('form'))

        # 查 PETBASE_CONF 判定 is_player_version
        pb_entry = petbase_conf.get(gid, {})
        pict = pb_entry.get('pictorial_book_id')
        is_player = 1 if isinstance(pict, int) and pict > 0 else 0

        # 按双键查本地 form_uid
        form_uid = local_pet_index.get((zh_name_norm, form_norm))
        if form_uid is None:
            # 兜底：如果 form 非空，尝试匹配同名的 default form
            # （某些特殊形态本地可能未单独建 form，复用 default）
            form_uid = local_pet_index.get((zh_name_norm, ''))
            if form_uid is not None:
                logger.debug(
                    f'  形态兜底: id={gid} zh={zh_name!r} form={form_norm!r} '
                    f'→ 匹配 default form_uid={form_uid}'
                )

        if form_uid is not None:
            matched_count += 1
            rows_to_insert.append((gid, form_uid, is_player))
            pet_forms_updates.append((gid, form_uid))
        else:
            unmatched_count += 1
            if len(unmatched_examples) < 20:
                unmatched_examples.append((gid, zh_name, form_norm))
            # 匹配失败时跳过写入：
            # game_pet_id_maps.local_pet_form_uid 有 NOT NULL 约束（v37 重构后），
            # 且映射表的语义是「已建立的双向映射」，未匹配的 ID 不应进入映射表。
            # 阵容码导入时若在映射表未命中，会回退到「未在映射表中找到」警告，
            # 该警告已经携带游戏 ID 信息，足以让用户定位「本地缺这只精灵」的问题。

    logger.info(f'  匹配成功: {matched_count} / {len(entries)}')
    logger.info(f'  匹配失败（本地无对应精灵）: {unmatched_count}')
    if unmatched_examples:
        logger.info(f'  前 {len(unmatched_examples)} 个未匹配示例:')
        for gid, zh, form in unmatched_examples:
            logger.info(f'    id={gid} zh={zh!r} form={form!r}')

    if dry_run:
        logger.info(f'  [DryRun] 将写入 {len(rows_to_insert)} 行到 game_pet_id_maps')
        logger.info(f'  [DryRun] 将回填 {len(pet_forms_updates)} 行 pet_forms.game_pet_id')
        return {
            'total': len(rows_to_insert),
            'matched': matched_count,
            'unmatched': unmatched_count,
        }

    # 清空旧数据
    conn.execute('DELETE FROM game_pet_id_maps')
    logger.info(f'  已清空 game_pet_id_maps 旧数据')

    # 批量插入
    conn.executemany(
        'INSERT INTO game_pet_id_maps '
        '(game_base_conf_id, local_pet_form_uid, is_player_version) '
        'VALUES (?, ?, ?)',
        rows_to_insert,
    )
    logger.info(f'  已写入 {len(rows_to_insert)} 行到 game_pet_id_maps')

    # 回填 pet_forms.game_pet_id（仅匹配成功的行）
    # 注意：pet_forms.game_pet_id 字段可能不存在，需先校验
    pet_forms_cols = [r[1] for r in conn.execute('PRAGMA table_info(pet_forms)').fetchall()]
    if 'game_pet_id' in pet_forms_cols:
        # 先将所有 game_pet_id 置 NULL（避免旧值干扰）
        conn.execute('UPDATE pet_forms SET game_pet_id = NULL')
        # 再批量更新
        conn.executemany(
            'UPDATE pet_forms SET game_pet_id = ? WHERE form_uid = ?',
            pet_forms_updates,
        )
        logger.info(f'  已回填 {len(pet_forms_updates)} 行 pet_forms.game_pet_id')
    else:
        logger.warning('  pet_forms 表无 game_pet_id 字段，跳过回填')

    # 验证结果
    after_count = conn.execute(
        'SELECT COUNT(*) FROM game_pet_id_maps'
    ).fetchone()[0]
    after_minmax = conn.execute(
        'SELECT MIN(game_base_conf_id), MAX(game_base_conf_id) FROM game_pet_id_maps'
    ).fetchone()
    logger.info(f'  重建后行数: {after_count} (范围 {after_minmax[0]}~{after_minmax[1]})')

    # 验证用户报告的关键 ID
    target_ids = [3743, 3760, 3660]
    logger.info(f'  关键 ID 验证:')
    for gid in target_ids:
        row = conn.execute(
            'SELECT local_pet_form_uid, is_player_version '
            'FROM game_pet_id_maps WHERE game_base_conf_id = ?',
            (gid,),
        ).fetchone()
        if row:
            logger.info(f'    {gid}: form_uid={row[0]} is_player={row[1]}')
        else:
            logger.warning(f'    {gid}: 未写入！')

    return {
        'total': after_count,
        'matched': matched_count,
        'unmatched': unmatched_count,
    }


# ══════════════════════════════════════════════════════════════
# 重建 game_skill_id_maps
# ══════════════════════════════════════════════════════════════

def build_local_skill_index(
    conn: sqlite3.Connection,
    logger: logging.Logger,
) -> Dict[str, str]:
    """构建本地 skills 索引：name（归一化）→ skill_uid。

    用于按技能名快速查找本地 skill_uid。
    如果存在重复 name（同名多技能），保留第一条并记录警告。
    """
    cur = conn.execute('SELECT skill_uid, name FROM skills')
    index: Dict[str, str] = {}
    duplicate_names: List[str] = []
    for skill_uid, name in cur.fetchall():
        name_norm = normalize_name(name)
        if name_norm in index:
            duplicate_names.append(name_norm)
            logger.warning(
                f'  skills 重复 name: {name!r} 已存在 skill_uid={index[name_norm]}，'
                f'新 skill_uid={skill_uid} 跳过'
            )
            continue
        index[name_norm] = skill_uid
    logger.info(f'  本地 skills 索引构建完成: {len(index)} 个不同技能名')
    if duplicate_names:
        logger.warning(f'  skills 共有 {len(duplicate_names)} 个重复 name 已跳过')
    return index


def rebuild_game_skill_id_maps(
    conn: sqlite3.Connection,
    moves_data: List[dict],
    local_skill_index: Dict[str, str],
    dry_run: bool,
    logger: logging.Logger,
) -> Dict[str, int]:
    """重建 game_skill_id_maps 表。

    流程：
    1. 收集 moves.json 中所有 (id, zh_name) 条目（仅真实可学技能）
    2. 按 zh_name 匹配本地 skills 得到 skill_uid
    3. 用 702 前缀规则判定 is_player_version（与 v40 迁移一致）
    4. 清空 game_skill_id_maps 表后批量插入
    5. 回填 skills.game_skill_id（仅匹配成功的行）

    匹配失败时（本地无对应技能）：
    - 跳过该 ID，不写入映射表（避免污染）
    - 不回填 skills.game_skill_id
    - 应对技能不在此处理（由 generate_counter_skill_ids 单独处理）
    """
    logger.info('── 重建 game_skill_id_maps ──')

    before_count = conn.execute(
        'SELECT COUNT(*) FROM game_skill_id_maps'
    ).fetchone()[0]
    logger.info(f'  重建前行数: {before_count}')

    # 收集 moves.json 条目：去重
    entries: Dict[int, str] = {}  # game_skill_id → zh_name
    for entry in moves_data:
        sid = entry.get('id')
        if not isinstance(sid, int):
            continue
        if not (SKILL_ID_MIN <= sid < SKILL_ID_MAX):
            continue
        zh_name = (entry.get('localized') or {}).get('zh', {}).get('name', '') or entry.get('name', '')
        entries[sid] = zh_name
    logger.info(f'  moves.json 收集到 {len(entries)} 个唯一 game_skill_id (7xxxxxx 段)')

    matched_count = 0
    unmatched_count = 0
    unmatched_examples: List[Tuple[int, str]] = []
    rows_to_insert: List[Tuple[int, Optional[str], int]] = []
    skills_updates: List[Tuple[int, str]] = []  # (game_skill_id, skill_uid)

    for sid, zh_name in entries.items():
        zh_name_norm = normalize_name(zh_name)
        is_player = 1 if SKILL_PLAYER_PREFIX_MIN <= sid < SKILL_PLAYER_PREFIX_MAX else 0

        skill_uid = local_skill_index.get(zh_name_norm)
        if skill_uid is not None:
            matched_count += 1
            rows_to_insert.append((sid, skill_uid, is_player))
            skills_updates.append((sid, skill_uid))
        else:
            unmatched_count += 1
            if len(unmatched_examples) < 20:
                unmatched_examples.append((sid, zh_name))

    logger.info(f'  匹配成功: {matched_count} / {len(entries)}')
    logger.info(f'  匹配失败（本地无对应技能，跳过）: {unmatched_count}')
    if unmatched_examples:
        logger.info(f'  前 {len(unmatched_examples)} 个未匹配示例:')
        for sid, zh in unmatched_examples:
            logger.info(f'    id={sid} zh={zh!r}')

    if dry_run:
        logger.info(f'  [DryRun] 将写入 {len(rows_to_insert)} 行到 game_skill_id_maps')
        logger.info(f'  [DryRun] 将回填 {len(skills_updates)} 行 skills.game_skill_id')
        return {
            'total': len(rows_to_insert),
            'matched': matched_count,
            'unmatched': unmatched_count,
        }

    # 清空旧数据
    conn.execute('DELETE FROM game_skill_id_maps')
    logger.info(f'  已清空 game_skill_id_maps 旧数据')

    # 批量插入
    conn.executemany(
        'INSERT INTO game_skill_id_maps '
        '(game_skill_id, local_skill_uid, is_player_version) '
        'VALUES (?, ?, ?)',
        rows_to_insert,
    )
    logger.info(f'  已写入 {len(rows_to_insert)} 行到 game_skill_id_maps')

    # 关于 skills.game_skill_id 字段回填（用户确认 2026-07-27：跳过）
    # ─────────────────────────────────────────────────
    # 该字段在 v37/v40 重构后已降为「游戏 ID 溯源」用途：
    # - 阵容码导入实际使用 game_skill_id_maps 表（findLocalSkillUidByGameId 查 maps 表）
    # - 阵容码导出也通过 game_skill_id_maps 反查（findGameSkillIdByLocal 入参 skill_uid）
    # 该字段有 UNIQUE 约束，回填会触发冲突（同名重名技能导致的 ID 重分配），
    # 且其语义与 game_skill_id_maps 表重复（冗余字段）。
    # 故本脚本不回填 skills.game_skill_id，保留旧值。
    # 如需重新对齐，应由专门脚本（如 backfill_game_skill_id.py）在迁移层处理。
    skills_cols = [r[1] for r in conn.execute('PRAGMA table_info(skills)').fetchall()]
    if 'game_skill_id' in skills_cols:
        logger.info(
            f'  跳过 skills.game_skill_id 回填（UNIQUE 约束 + 与 maps 表冗余，'
            f'共 {len(skills_updates)} 条潜在更新未应用）'
        )
    else:
        logger.warning('  skills 表无 game_skill_id 字段')

    # 验证结果
    after_count = conn.execute(
        'SELECT COUNT(*) FROM game_skill_id_maps'
    ).fetchone()[0]
    after_minmax = conn.execute(
        'SELECT MIN(game_skill_id), MAX(game_skill_id) FROM game_skill_id_maps'
    ).fetchone()
    logger.info(f'  重建后行数: {after_count} (范围 {after_minmax[0]}~{after_minmax[1]})')

    return {
        'total': after_count,
        'matched': matched_count,
        'unmatched': unmatched_count,
    }


# ══════════════════════════════════════════════════════════════
# 生成应对技能清单 counter_skill_ids.json
# ══════════════════════════════════════════════════════════════

def generate_counter_skill_ids(
    skill_icon_index: List[dict],
    moves_data: List[dict],
    output_path: str,
    dry_run: bool,
    logger: logging.Logger,
) -> int:
    """生成应对技能清单 counter_skill_ids.json。

    应对技能定义：在 SkillIconIndex.json 中存在但 moves.json 中不存在的技能。
    这些技能不是真实可学技能，是游戏内部用于"应对攻击"等机制的技能。

    输出格式：
    [
      {"id": 7160350, "name": "萌2", "description": "减伤70%，应对攻击..."},
      ...
    ]

    按 id 升序排列。
    """
    logger.info('── 生成应对技能清单 counter_skill_ids.json ──')

    # 收集 moves.json 的 ID 集合
    move_ids: Set[int] = set()
    for entry in moves_data:
        sid = entry.get('id')
        if isinstance(sid, int) and SKILL_ID_MIN <= sid < SKILL_ID_MAX:
            move_ids.add(sid)
    logger.info(f'  moves.json 收录技能数: {len(move_ids)}')

    # 收集 SkillIconIndex 中所有 7xxxxxx 段技能
    si_entries: Dict[int, dict] = {}
    for entry in skill_icon_index:
        sid = entry.get('id')
        if not isinstance(sid, int):
            continue
        if not (SKILL_ID_MIN <= sid < SKILL_ID_MAX):
            continue
        si_entries[sid] = entry
    logger.info(f'  SkillIconIndex 收录 7xxxxxx 段技能数: {len(si_entries)}')

    # 差集：SkillIconIndex - moves
    counter_ids = set(si_entries.keys()) - move_ids
    logger.info(f'  应对技能数（SkillIconIndex 有但 moves 无）: {len(counter_ids)}')

    # 构建输出
    result: List[dict] = []
    for sid in sorted(counter_ids):
        entry = si_entries[sid]
        zh_name = (entry.get('localized') or {}).get('zh', {}).get('name', '') or entry.get('name', '')
        zh_desc = (entry.get('localized') or {}).get('zh', {}).get('description', '') or entry.get('description', '')
        result.append({
            'id': sid,
            'name': zh_name,
            'description': zh_desc,
        })

    # 验证关键 ID
    for sid in [7160350, 7140350]:
        match = next((r for r in result if r['id'] == sid), None)
        if match:
            logger.info(f'  关键 ID 验证: {sid} = {match["name"]!r} ✓')
        else:
            logger.warning(f'  关键 ID 验证: {sid} 未在应对技能清单中！')

    if dry_run:
        logger.info(f'  [DryRun] 将写入 {len(result)} 条到 {output_path}')
        return len(result)

    # 确保输出目录存在
    os.makedirs(os.path.dirname(output_path), exist_ok=True)

    # 写入 JSON（按 id 升序，ensure_ascii=False 保留中文，indent=2 便于 review）
    with open(output_path, 'w', encoding='utf-8') as f:
        json.dump(result, f, ensure_ascii=False, indent=2)
    logger.info(f'  已写入 {len(result)} 条到 {output_path}')

    return len(result)


# ══════════════════════════════════════════════════════════════
# 主流程
# ══════════════════════════════════════════════════════════════

def verify_schema(conn: sqlite3.Connection, logger: logging.Logger) -> bool:
    """验证表结构和必要列存在。

    前置条件：
    - game_pet_id_maps 表存在，含 game_base_conf_id / local_pet_form_uid / is_player_version 列
    - game_skill_id_maps 表存在，含 game_skill_id / local_skill_uid / is_player_version 列
    - pet_forms 表存在，含 form_uid / pet_name / form_name 列
    - skills 表存在，含 skill_uid / name 列
    """
    tables_to_check = [
        ('game_pet_id_maps', ['game_base_conf_id', 'local_pet_form_uid', 'is_player_version']),
        ('game_skill_id_maps', ['game_skill_id', 'local_skill_uid', 'is_player_version']),
        ('pet_forms', ['form_uid', 'pet_name', 'form_name']),
        ('skills', ['skill_uid', 'name']),
    ]
    for table, required_cols in tables_to_check:
        # 表存在
        cnt = conn.execute(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name=?",
            (table,),
        ).fetchone()[0]
        if cnt == 0:
            logger.error(f'表 {table} 不存在，请先执行 v37 + v40 迁移')
            return False
        # 列存在
        cols = [r[1] for r in conn.execute(f'PRAGMA table_info({table})').fetchall()]
        for col in required_cols:
            if col not in cols:
                logger.error(f'表 {table} 缺少列 {col}（当前列: {cols}）')
                return False
    logger.info('  Schema 校验通过：4 张表 + 必要列全部存在')
    return True


def main():
    parser = argparse.ArgumentParser(
        description='从 pak-public-kit 数据提取数据重建 game_pet_id_maps / game_skill_id_maps '
                    '并生成应对技能清单 counter_skill_ids.json'
    )
    parser.add_argument(
        '--db', default=DEFAULT_DB,
        help=f'SQLite 数据库路径（默认: {DEFAULT_DB}）',
    )
    parser.add_argument(
        '--dry-run', action='store_true',
        help='预览模式：仅打印统计，不写入 DB，不备份，不生成 JSON',
    )
    parser.add_argument(
        '--verbose', action='store_true',
        help='DEBUG 级别日志',
    )
    parser.add_argument(
        '--skip-counter-skills', action='store_true',
        help='跳过生成 counter_skill_ids.json（仅重建映射表）',
    )
    args = parser.parse_args()

    logger = setup_logging(args.verbose)

    logger.info('=' * 60)
    logger.info('rebuild_id_maps_v2 启动')
    logger.info(f'  DB: {args.db}')
    logger.info(f'  数据源: {PACK_ROOT}')
    logger.info(f'  应对技能输出: {COUNTER_SKILL_IDS_JSON}')
    logger.info(f'  DryRun: {args.dry_run}')
    logger.info(f'  SkipCounterSkills: {args.skip_counter_skills}')
    logger.info('=' * 60)

    start_time = time.time()

    # 1. 加载数据源
    try:
        pets_data = load_pets_json(logger)
        petbase_conf = load_petbase_conf(logger)
        moves_data = load_moves_json(logger)
        skill_icon_index = load_skill_icon_index(logger)
    except (FileNotFoundError, ValueError) as e:
        logger.error(f'数据源加载失败: {e}')
        sys.exit(1)

    # 2. 连接数据库并校验 schema
    if not os.path.exists(args.db):
        logger.error(f'数据库不存在: {args.db}')
        sys.exit(1)

    conn = sqlite3.connect(args.db)
    try:
        if not verify_schema(conn, logger):
            sys.exit(1)

        # 3. 备份数据库（仅正式执行时）
        if not args.dry_run:
            backup_db(args.db, logger)
        else:
            logger.info('[DryRun] 跳过数据库备份')

        # 4. 单事务执行重建
        logger.info('── 开始事务 ──')
        conn.execute('BEGIN')
        try:
            # 4.1 重建 game_pet_id_maps
            local_pet_index = build_local_pet_form_index(conn, logger)
            pet_stats = rebuild_game_pet_id_maps(
                conn, pets_data, petbase_conf, local_pet_index,
                args.dry_run, logger,
            )

            # 4.2 重建 game_skill_id_maps
            local_skill_index = build_local_skill_index(conn, logger)
            skill_stats = rebuild_game_skill_id_maps(
                conn, moves_data, local_skill_index,
                args.dry_run, logger,
            )

            # 4.3 生成应对技能清单
            if not args.skip_counter_skills:
                counter_count = generate_counter_skill_ids(
                    skill_icon_index, moves_data,
                    COUNTER_SKILL_IDS_JSON,
                    args.dry_run, logger,
                )
            else:
                counter_count = 0
                logger.info('  跳过生成 counter_skill_ids.json')

            if args.dry_run:
                logger.info('[DryRun] 回滚事务（不写入）')
                conn.execute('ROLLBACK')
            else:
                conn.execute('COMMIT')
                logger.info('── 已提交事务 ──')
        except Exception as e:
            conn.execute('ROLLBACK')
            logger.error(f'事务失败，已回滚: {e}', exc_info=True)
            raise

    finally:
        conn.close()

    elapsed = time.time() - start_time
    logger.info('=' * 60)
    logger.info(f'rebuild_id_maps_v2 完成 (耗时 {elapsed:.1f}s)')
    logger.info(f'  game_pet_id_maps: {pet_stats["matched"]} 匹配 / {pet_stats["unmatched"]} 未匹配')
    logger.info(f'  game_skill_id_maps: {skill_stats["matched"]} 匹配 / {skill_stats["unmatched"]} 未匹配')
    if not args.skip_counter_skills:
        logger.info(f'  counter_skill_ids.json: {counter_count} 条应对技能')
    logger.info('=' * 60)


if __name__ == '__main__':
    main()
