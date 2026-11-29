#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""merge_bwiki_v37.py
T3.2+T3.3 阶段 Bwiki 数据合并脚本：将 Bwiki 缓存数据合并到 v37 schema 种子数据库。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
适用场景
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

T3.1 阶段（import_bindata_v37.py）已完成 BinData 基础数据导入，
T3.4 阶段（backfill_fk_v37.py）已完成外键回填。当前 DB 状态：
  - pet_forms: 487 行（331 default + 156 variant），form_uid 100% 非空
  - skills:    1098 行，skill_uid + game_skill_id 100% 非空
  - pet_form_skills: 21466 行（外键已回填）
  - game_pet_id_maps: 512 行, game_skill_id_maps: 1098 行
  - evolves_from_uid: 269 行已回填
  - traits: 空表（待填充）
  - trait_uid: 全部 NULL（待回填）

本脚本执行 6 个步骤按顺序合并 Bwiki 缓存数据（bwiki_pets.json），
完成 form_type 修正、缺失形态补充、特性表生成与 trait_uid 回填。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
Bwiki 缓存数据
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

路径: tools/cache/bwiki/parsed/bwiki_pets.json
格式: [{key: [pokedex_no, pet_name, form_name], value: {字段...}}, ...]
内容: 594 条（390 default + 61 leader + 143 variant）
  - 所有 594 条都有 trait_name 和 trait_description
  - 231 个去重后的 (trait_name, trait_description) 组合

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
回填逻辑（6 个步骤, 按顺序执行, 单事务）
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

步骤 1: 修正 form_type（22 条 default → leader）
  - DB 中 form_type='default' 但 Bwiki 中 form_type='leader' 的 22 条
  - 修正 form_type, 重算 form_uid 和 semantic_form_id
  - 记录 旧 uid → 新 uid 映射, 供步骤 2 级联更新

步骤 2: 级联更新 form_uid
  - 使用步骤 1 的映射更新 pet_form_skills / game_pet_id_maps / pet_forms.evolves_from_uid

步骤 3: 补充缺失形态（Bwiki 有但 DB 没有的 143 条）
  - INSERT 新行到 pet_forms, 使用 Bwiki 的完整数据
  - game_pet_id = NULL, evolves_from_uid = NULL, trait_uid = NULL

步骤 4: 生成 traits 表
  - 从 Bwiki 提取所有 (trait_name, trait_description) 去重
  - trait_id: 优先使用 PETBASE_CONF 的 pet_feature_id, 冲突时用序号 300000+
  - trait_uid = SHA-256(trait_name|description)[:16]

步骤 5: 回填 pet_forms.trait_uid
  - 通过 (trait_name, description) → trait_uid 映射回填所有 Bwiki 匹配的形态

步骤 6: 补充 Bwiki 独有字段（对已有形态）
  - bwiki_link, star_value, review_price, evolution_condition, evolve_level
  - talent_list, topic_list, icon_url, has_shiny, distribution
  - description, height/weight, egg_group, gender_ratio（仅 DB 为空时补充）

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
安全要求
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

- 单事务执行（BEGIN/COMMIT/ROLLBACK），异常整体回滚
- 导入前调用 backup_db 备份（dry-run 模式跳过）
- 支持 --dry-run 参数（仅预览不写入）
- 红线字段（pokedex_no/pet_name/form_name/primary_type/secondary_type）绝对不可修改
- 种族值（hp/attack/magic_attack/defense/magic_defense/speed）不修改（BinData 为准）
- distribution 字段仅在 DB 为空时补充（遵循数据安全规则）

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
用法
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

    # 预览模式：仅打印统计，不写入 DB，不备份
    python tools/merge_bwiki_v37.py --dry-run

    # 正式执行：先备份再单事务写入
    python tools/merge_bwiki_v37.py

    # 指定数据库与 BinData 目录
    python tools/merge_bwiki_v37.py --db path/to/db.sqlite --bindata path/to/BinData

依赖：仅 Python 标准库 + backup_db 模块（同目录）

文档：temp_references/docs/数据包维护发布流程_重构方案.md
"""

import argparse
import hashlib
import json
import logging
import os
import sqlite3
import sys
import time
from datetime import datetime
from pathlib import Path
from typing import Any, Optional

# 复用 backup_db 模块（与 import_bindata_v37.py / backfill_fk_v37.py 风格一致）
from backup_db import backup_db, DEFAULT_DB


# ══════════════════════════════════════════════════════════════
# 路径常量
# ══════════════════════════════════════════════════════════════

_PROJECT_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_BINDATA = (
    _PROJECT_ROOT / 'temp_references' / 'github_references'
    / 'pak-public-kit' / 'output' / 'data' / 'BinData'
)
DEFAULT_BWIKI_CACHE = (
    _PROJECT_ROOT / 'tools' / 'cache' / 'bwiki' / 'parsed' / 'bwiki_pets.json'
)

# trait_id 序号起点：用于无 pet_feature_id 或 pet_feature_id 冲突的特性
# 起始值 300000 避免与 PETBASE_CONF 的 pet_feature_id（200074-280028）冲突
TRAIT_ID_SEQUENTIAL_START = 300_000


# ══════════════════════════════════════════════════════════════
# UID 计算函数（严格对齐 Dart 端 packet_importer.dart）
# ══════════════════════════════════════════════════════════════
#
# 对齐来源：
#   - lib/services/packet_importer.dart 的 computeFormUid / computeSemanticFormId
#     / computeTraitUid
#   - tools/import_bindata_v37.py（Python 端已对齐实现）
#
# 任何字段拼接顺序、默认值、空值处理必须与 Dart 端一字不差，
# 否则跨版本在线匹配会失败。
# ══════════════════════════════════════════════════════════════

def _str_or_empty(v) -> str:
    """统一处理 None / 空值为空字符串（对齐 Dart 的 `?? ''`）。"""
    if v is None:
        return ''
    return str(v)


def _str_or_default(v, default: str) -> str:
    """对齐 Dart 的 `?? 'default'` / `?? 0`。

    - form_type 为 null/空字符串 时默认 'default'
    - 数值字段为 null 时默认 0
    """
    if v is None:
        return default
    if isinstance(v, str) and v == '':
        return default
    return str(v)


def _num(v) -> str:
    """数值字段空值兜底为 '0'（对齐 Dart 的 `?? 0`）。"""
    if v is None or v == '':
        return '0'
    return str(v)


def compute_form_uid(row: dict) -> str:
    """计算 form_uid（SHA-256 取前 16 位十六进制）。

    严格对齐 packet_importer.dart 的 computeFormUid：
        hashInput = pokedex_no|form_type|form_name|pet_name|
                    primary_type|secondary_type|
                    hp|attack|magic_attack|defense|magic_defense|speed
        form_uid  = sha256(hashInput).hexdigest()[:16]

    空值处理：
      - 字符串字段（pokedex_no/form_name/pet_name/primary_type/secondary_type）
        null/空 → ''
      - form_type null/空 → 'default'
      - 数值字段（hp/attack/magic_attack/defense/magic_defense/speed）
        null/空 → '0'
    """
    hash_input = '|'.join([
        _str_or_empty(row.get('pokedex_no')),
        _str_or_default(row.get('form_type'), 'default'),
        _str_or_empty(row.get('form_name')),
        _str_or_empty(row.get('pet_name')),
        _str_or_empty(row.get('primary_type')),
        _str_or_empty(row.get('secondary_type')),
        _num(row.get('hp')),
        _num(row.get('attack')),
        _num(row.get('magic_attack')),
        _num(row.get('defense')),
        _num(row.get('magic_defense')),
        _num(row.get('speed')),
    ])
    return hashlib.sha256(hash_input.encode('utf-8')).hexdigest()[:16]


def compute_semantic_form_id(row: dict) -> str:
    """计算 semantic_form_id。

    严格对齐 packet_importer.dart 的 computeSemanticFormId：
        semantic_form_id = f"{family_id or 'unknown'}_{pokedex_no}_{form_type or 'default'}"

    family_id 为 null/空 时取 'unknown'，form_type 同理取 'default'。
    """
    family_id = _str_or_default(row.get('family_id'), 'unknown')
    pokedex_no = _str_or_empty(row.get('pokedex_no'))
    form_type = _str_or_default(row.get('form_type'), 'default')
    return f'{family_id}_{pokedex_no}_{form_type}'


def compute_trait_uid(trait_name: str, description: str) -> str:
    """计算 trait_uid（SHA-256 取前 16 位十六进制）。

    严格对齐 packet_importer.dart 的 computeTraitUid：
        hashInput = traitName|description
        trait_uid = sha256(hashInput).hexdigest()[:16]
    """
    raw = f'{trait_name or ""}|{description or ""}'
    return hashlib.sha256(raw.encode('utf-8')).hexdigest()[:16]


# ══════════════════════════════════════════════════════════════
# 日志配置（复用 import_bindata_v37.py 风格）
# ══════════════════════════════════════════════════════════════

def setup_logging(verbose: bool = False) -> logging.Logger:
    """配置日志：控制台 + 文件（merge_bwiki_v37.log）。"""
    log_fmt = '%(asctime)s [%(levelname)s] %(message)s'
    log_datefmt = '%Y-%m-%d %H:%M:%S'
    logging.basicConfig(
        level=logging.DEBUG if verbose else logging.INFO,
        format=log_fmt,
        datefmt=log_datefmt,
    )
    logger = logging.getLogger('merge_bwiki_v37')

    # 追加文件日志（失败时仅警告，不中断主流程）
    log_file = os.path.join(
        os.path.dirname(os.path.abspath(__file__)), 'merge_bwiki_v37.log'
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


def load_bwiki_pets(bwiki_path: Path, logger: logging.Logger) -> list:
    """加载 Bwiki 缓存的精灵数据。

    返回: list[dict]，每个 dict 为 Bwiki 条目的 value 部分（已规范化 form_name）
          额外添加 _key 字段 (pokedex_no, pet_name, form_name) 便于查找
    """
    if not bwiki_path.exists():
        logger.error(f'Bwiki 缓存文件不存在: {bwiki_path}')
        sys.exit(1)

    with open(bwiki_path, encoding='utf-8') as fp:
        raw = json.load(fp)

    pets = []
    for entry in raw:
        key = entry.get('key', [])
        val = entry.get('value', {})
        # 规范化 form_name: null → ''（与 DB 的 NOT NULL DEFAULT '' 对齐）
        form_name = val.get('form_name') or ''
        val['form_name'] = form_name
        # 构建 _key 元组，便于按 (pokedex_no, pet_name, form_name) 查找
        pokedex_no = val.get('pokedex_no', key[0] if len(key) > 0 else None)
        pet_name = val.get('pet_name', key[1] if len(key) > 1 else '')
        val['_key'] = (pokedex_no, pet_name, form_name)
        pets.append(val)

    logger.info(f'Bwiki 缓存加载完成: {len(pets)} 条')
    return pets


def load_petbase_feature_map(bindata_dir: Path, logger: logging.Logger) -> dict:
    """从 PETBASE_CONF.json 构建 (pokedex_no, pet_name, form_name) → pet_feature_id 映射。

    用于步骤 4 的 trait_id 分配：
      - 通过 (pokedex_no, pet_name, form_name) 定位 petbase_id
      - 获取 pet_feature_id 作为 trait_id 候选

    返回: {(pokedex_no, pet_name, form_name): pet_feature_id}
    """
    petbase = load_bindata_table(bindata_dir, 'PETBASE_CONF.json')
    pk_to_feature: dict[tuple, int] = {}

    for pid, pdata in petbase.items():
        if not isinstance(pdata, dict):
            continue
        pbid = pdata.get('pictorial_book_id')
        if not pbid:
            continue
        name = pdata.get('name', '') or ''
        if not name:
            continue
        form = pdata.get('form', '') or ''
        pf = pdata.get('pet_feature')
        pk_key = (pbid, name, form)
        # 同一 (pokedex_no, pet_name, form_name) 取首条
        if pk_key not in pk_to_feature:
            pk_to_feature[pk_key] = pf

    logger.info(f'PETBASE pet_feature 映射构建完成: {len(pk_to_feature)} 条')
    return pk_to_feature


# ══════════════════════════════════════════════════════════════
# DB 读取辅助
# ══════════════════════════════════════════════════════════════

# pet_forms 表的所有期望列（v37 schema + Bwiki 扩展字段）
# 用于动态检测列是否存在，避免 SELECT 不存在的列导致错误
# pet_forms 表的完整列清单（v37 schema 定义）
# 注意: bwiki_link/evolve_level/evolve_condition/pet_type 属于 pet_form_manual_overrides 表
#       trait_icon_id 属于 traits 表
#       distribution 在 v37 schema 中不存在
PET_FORMS_ALL_COLUMNS = [
    'form_uid', 'semantic_form_id', 'pokedex_no', 'pet_name', 'form_name',
    'form_type', 'primary_type', 'secondary_type', 'family_id', 'description',
    'evolution_stage', 'evolves_from_uid', 'trait_uid', 'game_pet_id',
    'game_form_id', 'packet_form_id', 'obtainable',
    'hp', 'attack', 'magic_attack', 'defense', 'magic_defense', 'speed',
    'stat_total', 'has_shiny',
    'sprite_url', 'shiny_sprite_url', 'icon_url',
    'height_min', 'height_max', 'weight_min', 'weight_max',
    'star_value', 'review_price',
    'gender_ratio', 'egg_group', 'talent_list', 'topic_list',
]

# pet_form_manual_overrides 表的列（Bwiki 手工维护字段，1:1 关联 pet_forms）
MANUAL_OVERRIDES_COLUMNS = [
    'form_uid',  # PK, FK → pet_forms.form_uid
    'bwiki_link',
    'evolve_level',
    'evolve_condition',
    'pet_type',
    'is_used',
]


def get_existing_columns(conn: sqlite3.Connection, table_name: str) -> set:
    """获取表的现有列名集合。"""
    cur = conn.execute(f'PRAGMA table_info({table_name})')
    return {row[1] for row in cur.fetchall()}


def load_db_pet_forms(conn: sqlite3.Connection) -> dict:
    """从 pet_forms 表读取所有行的完整数据。

    动态检测可用列，仅 SELECT 存在的列。对于不存在的列（Bwiki 扩展字段
    尚未通过 ALTER TABLE 添加），在结果中设为 None。

    返回: {(pokedex_no, pet_name, form_name): row_dict}
    """
    existing_cols = get_existing_columns(conn, 'pet_forms')
    # 仅 SELECT 实际存在的列
    select_cols = [c for c in PET_FORMS_ALL_COLUMNS if c in existing_cols]
    select_sql = f"SELECT {', '.join(select_cols)} FROM pet_forms"

    cur = conn.execute(select_sql)
    columns = [desc[0] for desc in cur.description]
    mapping: dict[tuple, dict] = {}
    for row in cur.fetchall():
        row_dict = dict(zip(columns, row))
        # 对于不存在的列，补充 None（保持后续代码字段访问一致性）
        for col in PET_FORMS_ALL_COLUMNS:
            if col not in row_dict:
                row_dict[col] = None
        pk_key = (
            row_dict['pokedex_no'],
            row_dict['pet_name'],
            row_dict['form_name'],
        )
        mapping[pk_key] = row_dict
    return mapping


# ══════════════════════════════════════════════════════════════
# 步骤 0: Schema 检查（验证 v37 表结构完整性）
# ══════════════════════════════════════════════════════════════

def step0_check_schema(
    conn: sqlite3.Connection,
    logger: logging.Logger,
    dry_run: bool = False,
) -> dict:
    """步骤 0: 检查 v37 schema 表结构完整性。

    v37 schema 中 Bwiki 手工维护字段（bwiki_link/evolve_level/
    evolve_condition/pet_type）存储在 pet_form_manual_overrides 表（1:1
    关联 pet_forms），而非直接添加到 pet_forms 表。
    trait_icon_id 存储在 traits 表中。
    distribution 在 v37 schema 中不存在，跳过。

    本步骤验证:
      1. pet_form_manual_overrides 表存在且包含所需列
      2. traits 表存在且包含所需列
      3. pet_forms 表包含 Bwiki 扩展字段（star_value 等）

    返回: 统计字典 {tables_ok, tables_missing}
    """
    logger.info('=' * 50)
    logger.info('步骤 0: Schema 检查（验证 v37 表结构完整性）')
    logger.info('=' * 50)

    tables_ok = 0
    tables_missing = 0

    # 检查 pet_form_manual_overrides 表
    existing_cols = get_existing_columns(conn, 'pet_form_manual_overrides')
    required_cols = {'form_uid', 'bwiki_link', 'evolve_level',
                     'evolve_condition', 'pet_type', 'is_used'}
    if required_cols.issubset(existing_cols):
        tables_ok += 1
        logger.info(f'  pet_form_manual_overrides 表完整 ✅')
    else:
        missing = required_cols - existing_cols
        tables_missing += 1
        logger.error(f'  pet_form_manual_overrides 缺少列: {missing}')

    # 检查 traits 表
    existing_cols = get_existing_columns(conn, 'traits')
    required_cols = {'trait_id', 'trait_uid', 'trait_name', 'description'}
    if required_cols.issubset(existing_cols):
        tables_ok += 1
        logger.info(f'  traits 表完整 ✅')
    else:
        missing = required_cols - existing_cols
        tables_missing += 1
        logger.error(f'  traits 缺少列: {missing}')

    # 检查 pet_forms 表的 Bwiki 扩展字段
    existing_cols = get_existing_columns(conn, 'pet_forms')
    required_cols = {'star_value', 'review_price', 'gender_ratio',
                     'egg_group', 'talent_list', 'topic_list',
                     'icon_url', 'has_shiny', 'description',
                     'height_min', 'height_max', 'weight_min', 'weight_max'}
    if required_cols.issubset(existing_cols):
        tables_ok += 1
        logger.info(f'  pet_forms Bwiki 扩展字段完整 ✅')
    else:
        missing = required_cols - existing_cols
        tables_missing += 1
        logger.error(f'  pet_forms 缺少 Bwiki 扩展列: {missing}')

    logger.info(f'  完整: {tables_ok}, 缺失: {tables_missing}')
    return {
        'tables_ok': tables_ok,
        'tables_missing': tables_missing,
    }


# ══════════════════════════════════════════════════════════════
# 步骤 1: 修正 form_type（22 条 default → leader）
# ══════════════════════════════════════════════════════════════

# SQL: 仅更新 form_type / form_uid / semantic_form_id（红线字段不修改）
# 通过旧 form_uid 精确定位行（form_uid UNIQUE）
UPDATE_FORM_TYPE_SQL = '''
UPDATE pet_forms SET form_type = ?, form_uid = ?, semantic_form_id = ?
WHERE form_uid = ?
'''


def step1_fix_form_type(
    conn: sqlite3.Connection,
    db_forms: dict,
    bwiki_pets: list,
    logger: logging.Logger,
    dry_run: bool = False,
) -> dict:
    """步骤 1: 修正 form_type（22 条 default → leader）。

    逻辑:
      - 找出 DB 中 form_type='default' 但 Bwiki 中 form_type='leader' 的条目
      - 对每条:
        1. 记录旧 form_uid
        2. 修正 form_type = 'leader'
        3. 重算 form_uid（使用 DB 现有种族值，BinData 为准）
        4. 重算 semantic_form_id（family_id 保持原值，NULL → 'unknown'）
        5. UPDATE pet_forms
        6. 记录 旧uid → 新uid 映射

    返回: 统计字典 {total_fixed, uid_mapping}
          uid_mapping: {old_uid: new_uid} 供步骤 2 使用
    """
    logger.info('-' * 50)
    logger.info('步骤 1: 修正 form_type（default → leader）')
    logger.info('-' * 50)

    uid_mapping: dict[str, str] = {}
    total_fixed = 0

    for bwiki_entry in bwiki_pets:
        bwiki_ft = bwiki_entry.get('form_type')
        if bwiki_ft != 'leader':
            continue

        pk_key = bwiki_entry['_key']
        db_row = db_forms.get(pk_key)
        if db_row is None:
            continue  # DB 中无此条目（步骤 3 处理）

        if db_row['form_type'] != 'default':
            continue  # DB 已非 default，无需修正

        # 记录旧 uid
        old_uid = db_row['form_uid']

        # 构建重算 row（使用 DB 现有的种族值和属性，仅改 form_type）
        # 红线字段（pokedex_no/pet_name/form_name/primary_type/secondary_type）保持 DB 原值
        # 种族值保持 DB 原值（BinData 为准，不使用 Bwiki 的种族值）
        recompute_row = {
            'pokedex_no': db_row['pokedex_no'],
            'form_type': 'leader',
            'form_name': db_row['form_name'],
            'pet_name': db_row['pet_name'],
            'primary_type': db_row['primary_type'],
            'secondary_type': db_row['secondary_type'],
            'hp': db_row['hp'],
            'attack': db_row['attack'],
            'magic_attack': db_row['magic_attack'],
            'defense': db_row['defense'],
            'magic_defense': db_row['magic_defense'],
            'speed': db_row['speed'],
            'family_id': db_row['family_id'],
        }

        new_uid = compute_form_uid(recompute_row)
        new_semantic = compute_semantic_form_id(recompute_row)

        # 校验新 uid 不与现有 uid 冲突（排除自身旧 uid）
        existing_uids = {r['form_uid'] for r in db_forms.values()}
        if new_uid != old_uid and new_uid in existing_uids:
            logger.error(
                f'  新 form_uid 冲突! ({pk_key}) '
                f'old={old_uid} new={new_uid} 已存在于 DB'
            )
            continue

        if not dry_run:
            conn.execute(
                UPDATE_FORM_TYPE_SQL,
                ('leader', new_uid, new_semantic, old_uid),
            )

        # 更新内存中的 db_forms 映射（供后续步骤使用）
        db_row['form_type'] = 'leader'
        db_row['form_uid'] = new_uid
        db_row['semantic_form_id'] = new_semantic

        uid_mapping[old_uid] = new_uid
        total_fixed += 1
        logger.debug(
            f'  修正: ({pk_key[0]}, {pk_key[1]!r}, {pk_key[2]!r}) '
            f'{old_uid} → {new_uid}'
        )

    logger.info(f'  修正条数: {total_fixed}')
    logger.info(f'  uid 映射数: {len(uid_mapping)}')
    return {
        'total_fixed': total_fixed,
        'uid_mapping': uid_mapping,
    }


# ══════════════════════════════════════════════════════════════
# 步骤 2: 级联更新 form_uid
# ══════════════════════════════════════════════════════════════

UPDATE_PET_FORM_SKILLS_UID_SQL = '''
UPDATE pet_form_skills SET pet_form_uid = ? WHERE pet_form_uid = ?
'''

UPDATE_GAME_PET_ID_MAP_UID_SQL = '''
UPDATE game_pet_id_maps SET local_pet_form_uid = ? WHERE local_pet_form_uid = ?
'''

UPDATE_EVOLVES_FROM_UID_SQL = '''
UPDATE pet_forms SET evolves_from_uid = ? WHERE evolves_from_uid = ?
'''


def step2_cascade_update_uid(
    conn: sqlite3.Connection,
    uid_mapping: dict,
    logger: logging.Logger,
    dry_run: bool = False,
) -> dict:
    """步骤 2: 级联更新 form_uid。

    使用步骤 1 的 旧uid → 新uid 映射，更新以下表的外键引用：
      - pet_form_skills.pet_form_uid
      - game_pet_id_maps.local_pet_form_uid
      - pet_forms.evolves_from_uid

    返回: 统计字典 {pet_form_skills_updated, game_pet_id_maps_updated, evolves_from_updated}
    """
    logger.info('-' * 50)
    logger.info('步骤 2: 级联更新 form_uid')
    logger.info('-' * 50)

    if not uid_mapping:
        logger.info('  无 uid 映射，跳过级联更新')
        return {
            'pet_form_skills_updated': 0,
            'game_pet_id_maps_updated': 0,
            'evolves_from_updated': 0,
        }

    pfs_updated = 0
    gpid_updated = 0
    evo_updated = 0

    for old_uid, new_uid in uid_mapping.items():
        if not dry_run:
            # pet_form_skills
            cur = conn.execute(UPDATE_PET_FORM_SKILLS_UID_SQL, (new_uid, old_uid))
            pfs_updated += cur.rowcount

            # game_pet_id_maps
            cur = conn.execute(UPDATE_GAME_PET_ID_MAP_UID_SQL, (new_uid, old_uid))
            gpid_updated += cur.rowcount

            # pet_forms.evolves_from_uid
            cur = conn.execute(UPDATE_EVOLVES_FROM_UID_SQL, (new_uid, old_uid))
            evo_updated += cur.rowcount
        else:
            # dry-run: 预估影响行数
            cur = conn.execute(
                'SELECT COUNT(*) FROM pet_form_skills WHERE pet_form_uid = ?',
                (old_uid,),
            )
            pfs_updated += cur.fetchone()[0]
            cur = conn.execute(
                'SELECT COUNT(*) FROM game_pet_id_maps WHERE local_pet_form_uid = ?',
                (old_uid,),
            )
            gpid_updated += cur.fetchone()[0]
            cur = conn.execute(
                'SELECT COUNT(*) FROM pet_forms WHERE evolves_from_uid = ?',
                (old_uid,),
            )
            evo_updated += cur.fetchone()[0]

    logger.info(f'  pet_form_skills 更新: {pfs_updated} 条')
    logger.info(f'  game_pet_id_maps 更新: {gpid_updated} 条')
    logger.info(f'  pet_forms.evolves_from_uid 更新: {evo_updated} 条')
    return {
        'pet_form_skills_updated': pfs_updated,
        'game_pet_id_maps_updated': gpid_updated,
        'evolves_from_updated': evo_updated,
    }


# ══════════════════════════════════════════════════════════════
# 步骤 3: 补充缺失形态（Bwiki 有但 DB 没有的 143 条）
# ══════════════════════════════════════════════════════════════

# INSERT SQL: 使用 INSERT OR IGNORE 避免复合 PK 冲突
# 注意: 红线字段来自 Bwiki 原值，种族值来自 Bwiki（这些形态不在 BinData 中）
# 注意: bwiki_link/evolve_level/evolve_condition/pet_type 写入 pet_form_manual_overrides 表
#       distribution 在 v37 schema 中不存在，跳过
INSERT_MISSING_FORM_SQL = '''
INSERT OR IGNORE INTO pet_forms (
    packet_form_id, form_uid, semantic_form_id, obtainable,
    pokedex_no, form_type, pet_name, form_name,
    primary_type, secondary_type, family_id, description,
    evolution_stage, evolves_from_uid,
    hp, attack, magic_attack, defense, magic_defense, speed,
    stat_total, trait_uid, has_shiny,
    sprite_url, shiny_sprite_url, icon_url,
    height_min, height_max, weight_min, weight_max,
    star_value, review_price,
    gender_ratio, egg_group, talent_list, topic_list,
    game_pet_id, game_form_id
) VALUES (
    NULL, ?, ?, 1,
    ?, ?, ?, ?,
    ?, ?, ?, ?,
    ?, NULL,
    ?, ?, ?, ?, ?, ?,
    ?, NULL, ?,
    NULL, NULL, ?,
    ?, ?, ?, ?,
    ?, ?,
    ?, ?, ?, ?,
    NULL, NULL
)
'''

# INSERT SQL: pet_form_manual_overrides 表（1:1 关联 pet_forms）
# 存储手工/Bwiki 维护字段（bwiki_link/evolve_level/evolve_condition/pet_type）
INSERT_MANUAL_OVERRIDES_SQL = '''
INSERT OR IGNORE INTO pet_form_manual_overrides (
    form_uid, bwiki_link, evolve_level, evolve_condition, pet_type, is_used
) VALUES (
    ?, ?, ?, ?, ?, 1
)
'''


def step3_insert_missing_forms(
    conn: sqlite3.Connection,
    db_forms: dict,
    bwiki_pets: list,
    logger: logging.Logger,
    dry_run: bool = False,
) -> dict:
    """步骤 3: 补充缺失形态（Bwiki 有但 DB 没有的条目）。

    逻辑:
      - 找出 Bwiki 中有但 DB 中没有的条目（按 (pokedex_no, pet_name, form_name) 匹配）
      - 对每条:
        1. 计算 form_uid（使用 Bwiki 的 form_type 和种族值）
        2. 计算 semantic_form_id（family_id 从 first_stage_name 推断）
        3. 计算 stat_total
        4. INSERT INTO pet_forms
      - game_pet_id = NULL（不在 BinData PETBASE_CONF 中）
      - evolves_from_uid = NULL（leader 形态的进化链后续单独处理）
      - trait_uid = NULL（步骤 5 回填）

    返回: 统计字典 {total_missing, inserted, skipped_dup, form_type_dist}
    """
    logger.info('-' * 50)
    logger.info('步骤 3: 补充缺失形态（Bwiki 独有）')
    logger.info('-' * 50)

    inserted = 0
    skipped_dup = 0
    form_type_dist: dict[str, int] = {}
    new_form_uids: set[str] = set()  # 本次新增的 form_uid（去重）

    # 收集 DB 中已有的 form_uid 集合（避免与现有行冲突）
    existing_uids = {r['form_uid'] for r in db_forms.values()}

    for bwiki_entry in bwiki_pets:
        pk_key = bwiki_entry['_key']
        if pk_key in db_forms:
            continue  # DB 已有此条目

        form_type = bwiki_entry.get('form_type', 'default') or 'default'
        form_type_dist[form_type] = form_type_dist.get(form_type, 0) + 1

        # family_id: 从 first_stage_name 推断，无则 'unknown'
        # first_stage_name 是 Bwiki 解析的进化链首阶名称，作家族分组参考
        first_stage = bwiki_entry.get('first_stage_name')
        family_id = first_stage if first_stage else 'unknown'

        # 种族值
        hp = bwiki_entry.get('hp', 0) or 0
        attack = bwiki_entry.get('attack', 0) or 0
        magic_attack = bwiki_entry.get('magic_attack', 0) or 0
        defense = bwiki_entry.get('defense', 0) or 0
        magic_defense = bwiki_entry.get('magic_defense', 0) or 0
        speed = bwiki_entry.get('speed', 0) or 0
        stat_total = hp + attack + magic_attack + defense + magic_defense + speed

        # 构建 form_uid 计算行
        uid_row = {
            'pokedex_no': bwiki_entry.get('pokedex_no'),
            'form_type': form_type,
            'form_name': bwiki_entry.get('form_name', '') or '',
            'pet_name': bwiki_entry.get('pet_name', '') or '',
            'primary_type': bwiki_entry.get('primary_type', 'normal') or 'normal',
            'secondary_type': bwiki_entry.get('secondary_type'),
            'hp': hp,
            'attack': attack,
            'magic_attack': magic_attack,
            'defense': defense,
            'magic_defense': magic_defense,
            'speed': speed,
            'family_id': family_id,
        }
        form_uid = compute_form_uid(uid_row)
        semantic_form_id = compute_semantic_form_id(uid_row)

        # 去重: 同一 form_uid 只插入一次
        if form_uid in existing_uids or form_uid in new_form_uids:
            skipped_dup += 1
            logger.debug(f'  跳过重复 form_uid: {form_uid} ({pk_key})')
            continue

        # 构建新行的内存映射（dry-run 和实际执行共用）
        # 供步骤 5/6 在内存中查找 form_uid 和已有字段
        # _is_new 标记用于步骤 6 跳过新插入的行（它们已包含完整 Bwiki 数据）
        new_row = {
            'form_uid': form_uid,
            'semantic_form_id': semantic_form_id,
            'pokedex_no': bwiki_entry.get('pokedex_no'),
            'pet_name': bwiki_entry.get('pet_name', '') or '',
            'form_name': bwiki_entry.get('form_name', '') or '',
            'form_type': form_type,
            'family_id': family_id,
            'trait_uid': None,
            'description': bwiki_entry.get('description', '') or '',
            'icon_url': bwiki_entry.get('icon_url'),
            'has_shiny': bwiki_entry.get('has_shiny', 0) or 0,
            'star_value': bwiki_entry.get('star_value'),
            'review_price': bwiki_entry.get('review_price'),
            'talent_list': bwiki_entry.get('talent_list'),
            'topic_list': bwiki_entry.get('topic_list'),
            'height_min': bwiki_entry.get('height_min'),
            'height_max': bwiki_entry.get('height_max'),
            'weight_min': bwiki_entry.get('weight_min'),
            'weight_max': bwiki_entry.get('weight_max'),
            'gender_ratio': bwiki_entry.get('gender_ratio'),
            'egg_group': bwiki_entry.get('egg_group'),
            '_is_new': True,  # 标记为步骤 3 新增，步骤 6 跳过
        }

        if not dry_run:
            cur = conn.execute(
                INSERT_MISSING_FORM_SQL,
                (
                    # form_uid, semantic_form_id
                    form_uid, semantic_form_id,
                    # pokedex_no, form_type, pet_name, form_name
                    bwiki_entry.get('pokedex_no'),
                    form_type,
                    bwiki_entry.get('pet_name', '') or '',
                    bwiki_entry.get('form_name', '') or '',
                    # primary_type, secondary_type, family_id, description
                    bwiki_entry.get('primary_type', 'normal') or 'normal',
                    bwiki_entry.get('secondary_type'),
                    family_id,
                    bwiki_entry.get('description', '') or '',
                    # evolution_stage
                    bwiki_entry.get('evolution_stage'),
                    # hp, attack, magic_attack, defense, magic_defense, speed
                    hp, attack, magic_attack, defense, magic_defense, speed,
                    # stat_total
                    stat_total,
                    # has_shiny
                    bwiki_entry.get('has_shiny', 0) or 0,
                    # icon_url
                    bwiki_entry.get('icon_url'),
                    # height_min, height_max, weight_min, weight_max
                    bwiki_entry.get('height_min'),
                    bwiki_entry.get('height_max'),
                    bwiki_entry.get('weight_min'),
                    bwiki_entry.get('weight_max'),
                    # star_value, review_price
                    bwiki_entry.get('star_value'),
                    bwiki_entry.get('review_price'),
                    # gender_ratio, egg_group
                    bwiki_entry.get('gender_ratio'),
                    bwiki_entry.get('egg_group'),
                    # talent_list, topic_list
                    bwiki_entry.get('talent_list'),
                    bwiki_entry.get('topic_list'),
                ),
            )
            if cur.rowcount > 0:
                inserted += 1
                new_form_uids.add(form_uid)
                db_forms[pk_key] = new_row
                # 同步创建 pet_form_manual_overrides 记录（1:1 关联）
                # 存储 Bwiki 手工维护字段（bwiki_link/evolve_level/evolve_condition/pet_type）
                conn.execute(
                    INSERT_MANUAL_OVERRIDES_SQL,
                    (
                        form_uid,
                        bwiki_entry.get('bwiki_link'),
                        bwiki_entry.get('evolve_level'),
                        bwiki_entry.get('evolution_condition'),
                        None,  # pet_type 暂无 Bwiki 数据
                    ),
                )
            else:
                skipped_dup += 1
        else:
            # dry-run: 仅更新内存映射，不实际 INSERT
            inserted += 1
            new_form_uids.add(form_uid)
            db_forms[pk_key] = new_row

    logger.info(f'  缺失形态总数: {inserted + skipped_dup}')
    logger.info(f'  已插入: {inserted}')
    logger.info(f'  跳过重复: {skipped_dup}')
    logger.info(f'  form_type 分布: {form_type_dist}')
    return {
        'total_missing': inserted + skipped_dup,
        'inserted': inserted,
        'skipped_dup': skipped_dup,
        'form_type_dist': form_type_dist,
    }


# ══════════════════════════════════════════════════════════════
# 步骤 4: 生成 traits 表
# ══════════════════════════════════════════════════════════════

INSERT_TRAIT_SQL = '''
INSERT OR IGNORE INTO traits (trait_id, trait_uid, trait_name, description, icon_id)
VALUES (?, ?, ?, ?, NULL)
'''


def step4_generate_traits(
    conn: sqlite3.Connection,
    bwiki_pets: list,
    pk_to_feature: dict,
    logger: logging.Logger,
    dry_run: bool = False,
) -> dict:
    """步骤 4: 生成 traits 表。

    逻辑:
      1. 从 Bwiki 提取所有 (trait_name, trait_description) 去重
      2. 对每个 (trait_name, description):
         a. 计算 trait_uid = SHA-256(trait_name|description)[:16]
         b. 查找 pet_feature_id:
            - 通过 Bwiki 条目的 (pokedex_no, pet_name, form_name) → PETBASE → pet_feature_id
            - 同一 (trait_name, description) 对应多个 pet_feature_id 时取首个
         c. 分配 trait_id:
            - 有 pet_feature_id 且未被占用 → trait_id = pet_feature_id
            - 无 pet_feature_id 或已被占用 → trait_id = 序号(300000+)
      3. INSERT OR IGNORE INTO traits

    trait_id 冲突处理:
      - 同一 pet_feature_id 可能对应多个不同 trait（不同形态有不同特性）
      - 仅首个 trait 使用 pet_feature_id 作为 trait_id
      - 后续 trait 使用序号 300000+ 避免 PK 冲突

    返回: 统计字典 {total_traits, with_feature_id, sequential, inserted, conflicts}
          以及 trait_lookup: {(trait_name, description): trait_uid}
    """
    logger.info('-' * 50)
    logger.info('步骤 4: 生成 traits 表')
    logger.info('-' * 50)

    # 1. 收集所有唯一 (trait_name, description)
    all_traits: set[tuple[str, str]] = set()
    for entry in bwiki_pets:
        tn = entry.get('trait_name')
        td = entry.get('trait_description') or ''
        if tn:
            all_traits.add((tn, td))

    logger.info(f'  去重后 trait 总数: {len(all_traits)}')

    # 2. 构建 (trait_name, description) → pet_feature_id 映射
    # 遍历 Bwiki 条目，通过 (pokedex_no, pet_name, form_name) 查找 pet_feature_id
    trait_to_feature: dict[tuple, int] = {}
    trait_feature_conflicts = 0

    for entry in bwiki_pets:
        tn = entry.get('trait_name')
        td = entry.get('trait_description') or ''
        if not tn:
            continue
        trait_key = (tn, td)

        # 查找 pet_feature_id
        pk_key = entry['_key']
        pf = pk_to_feature.get(pk_key)
        if pf is None:
            # 回退: 尝试默认形态 (pokedex_no, pet_name, '')
            default_key = (pk_key[0], pk_key[1], '')
            pf = pk_to_feature.get(default_key)

        if pf is not None:
            if trait_key not in trait_to_feature:
                trait_to_feature[trait_key] = pf
            elif trait_to_feature[trait_key] != pf:
                # 同一 trait 对应多个 pet_feature_id，保留首个
                trait_feature_conflicts += 1

    logger.info(f'  有 pet_feature_id 的 trait: {len(trait_to_feature)}')
    logger.info(f'  无 pet_feature_id 的 trait: {len(all_traits) - len(trait_to_feature)}')
    if trait_feature_conflicts:
        logger.info(f'  trait_name 多 pet_feature_id 冲突 (取首个): {trait_feature_conflicts}')

    # 3. 分配 trait_id（处理 pet_feature_id 冲突）
    used_trait_ids: set[int] = set()
    sequential_id = TRAIT_ID_SEQUENTIAL_START
    trait_id_assignments: list[tuple[int, str, str, str]] = []  # (trait_id, trait_uid, name, desc)
    with_feature_count = 0
    sequential_count = 0

    for trait_key in sorted(all_traits):
        tn, td = trait_key
        trait_uid = compute_trait_uid(tn, td)
        pf = trait_to_feature.get(trait_key)

        assigned_id = None
        if pf is not None and pf not in used_trait_ids:
            assigned_id = pf
            used_trait_ids.add(pf)
            with_feature_count += 1
        else:
            # 无 pet_feature_id 或已被占用 → 使用序号
            while sequential_id in used_trait_ids:
                sequential_id += 1
            assigned_id = sequential_id
            used_trait_ids.add(sequential_id)
            sequential_count += 1

        trait_id_assignments.append((assigned_id, trait_uid, tn, td))

    logger.info(f'  使用 pet_feature_id: {with_feature_count}')
    logger.info(f'  使用序号 (300000+): {sequential_count}')

    # 4. 写入 traits 表
    inserted = 0
    trait_lookup: dict[tuple, str] = {}  # (trait_name, description) → trait_uid

    for trait_id, trait_uid, tn, td in trait_id_assignments:
        trait_lookup[(tn, td)] = trait_uid
        if not dry_run:
            cur = conn.execute(
                INSERT_TRAIT_SQL,
                (trait_id, trait_uid, tn, td),
            )
            if cur.rowcount > 0:
                inserted += 1
        else:
            inserted += 1

    logger.info(f'  已插入: {inserted}')
    return {
        'total_traits': len(all_traits),
        'with_feature_id': with_feature_count,
        'sequential': sequential_count,
        'inserted': inserted,
        'conflicts': trait_feature_conflicts,
        'trait_lookup': trait_lookup,
    }


# ══════════════════════════════════════════════════════════════
# 步骤 5: 回填 pet_forms.trait_uid
# ══════════════════════════════════════════════════════════════

UPDATE_TRAIT_UID_SQL = '''
UPDATE pet_forms SET trait_uid = ? WHERE form_uid = ?
'''


def step5_backfill_trait_uid(
    conn: sqlite3.Connection,
    db_forms: dict,
    bwiki_pets: list,
    trait_lookup: dict,
    logger: logging.Logger,
    dry_run: bool = False,
) -> dict:
    """步骤 5: 回填 pet_forms.trait_uid。

    逻辑:
      - 对每个 Bwiki 条目:
        1. 通过 (pokedex_no, pet_name, form_name) 查找 DB 中的 form_uid
        2. 通过 (trait_name, description) 查找 trait_uid
        3. UPDATE pet_forms SET trait_uid = ? WHERE form_uid = ?
      - 覆盖所有 Bwiki 匹配的形态（包括步骤 3 新增的）

    返回: 统计字典 {total_entries, updated, no_form_uid, no_trait_uid}
    """
    logger.info('-' * 50)
    logger.info('步骤 5: 回填 pet_forms.trait_uid')
    logger.info('-' * 50)

    total = 0
    updated = 0
    no_form_uid = 0
    no_trait_uid = 0

    for entry in bwiki_pets:
        tn = entry.get('trait_name')
        td = entry.get('trait_description') or ''
        if not tn:
            continue

        total += 1

        # 查找 form_uid
        pk_key = entry['_key']
        db_row = db_forms.get(pk_key)
        if db_row is None:
            no_form_uid += 1
            continue

        form_uid = db_row['form_uid']

        # 查找 trait_uid
        trait_uid = trait_lookup.get((tn, td))
        if trait_uid is None:
            no_trait_uid += 1
            logger.warning(
                f'  未找到 trait_uid: trait_name={tn!r}, '
                f'form={pk_key}'
            )
            continue

        if not dry_run:
            conn.execute(UPDATE_TRAIT_UID_SQL, (trait_uid, form_uid))
            # 同步更新内存映射
            db_row['trait_uid'] = trait_uid
        updated += 1

    logger.info(f'  Bwiki 条目总数: {total}')
    logger.info(f'  已回填: {updated}')
    logger.info(f'  无 form_uid (DB 中无此形态): {no_form_uid}')
    logger.info(f'  无 trait_uid (traits 表中无此特性): {no_trait_uid}')
    return {
        'total_entries': total,
        'updated': updated,
        'no_form_uid': no_form_uid,
        'no_trait_uid': no_trait_uid,
    }


# ══════════════════════════════════════════════════════════════
# 步骤 6: 补充 Bwiki 独有字段（对已有形态）
# ══════════════════════════════════════════════════════════════

# SQL: 动态构建 SET 子句，仅更新非红线字段
# 红线字段（pokedex_no/pet_name/form_name/primary_type/secondary_type）绝对不修改
# 种族值（hp/attack/magic_attack/defense/magic_defense/speed/stat_total）不修改
def _build_update_sql(set_fields: list[str]) -> str:
    """构建 UPDATE SQL，SET 子句由 set_fields 列表动态生成。

    Args:
        set_fields: 需要更新的字段名列表

    Returns:
        UPDATE pet_forms SET field1=?, field2=? ... WHERE form_uid = ?
    """
    set_clause = ', '.join(f'{f} = ?' for f in set_fields)
    return f'UPDATE pet_forms SET {set_clause} WHERE form_uid = ?'


# SQL: pet_form_manual_overrides 表的 INSERT OR REPLACE
# 1:1 关联 pet_forms，存储 Bwiki 手工维护字段
UPSERT_MANUAL_OVERRIDES_SQL = '''
INSERT OR REPLACE INTO pet_form_manual_overrides (
    form_uid, bwiki_link, evolve_level, evolve_condition, pet_type, is_used
) VALUES (
    ?, ?, ?, ?, ?, 1
)
'''


def step6_supplement_bwiki_fields(
    conn: sqlite3.Connection,
    db_forms: dict,
    bwiki_pets: list,
    logger: logging.Logger,
    dry_run: bool = False,
) -> dict:
    """步骤 6: 补充 Bwiki 独有字段（对已有形态）。

    逻辑:
      - 对 DB 中已有且 Bwiki 匹配的形态，分两路补充:
      
        A) pet_forms 表（Bwiki 为权威源的扩展字段）:
           始终更新（仅当 Bwiki 值非 null 时）:
             - star_value, review_price
             - talent_list, topic_list
             - icon_url, has_shiny
           仅 DB 为空时补充:
             - description, height_min/max, weight_min/max
             - egg_group, gender_ratio

        B) pet_form_manual_overrides 表（1:1 关联 pet_forms）:
           始终更新（仅当 Bwiki 值非 null 时）:
             - bwiki_link, evolve_level, evolve_condition, pet_type

    红线字段（绝对不修改）:
      - pokedex_no, pet_name, form_name, primary_type, secondary_type

    种族值（不修改，BinData 为准）:
      - hp, attack, magic_attack, defense, magic_defense, speed, stat_total

    返回: 统计字典 {total_matched, updated, manual_updated, field_update_counts}
    """
    logger.info('-' * 50)
    logger.info('步骤 6: 补充 Bwiki 独有字段')
    logger.info('-' * 50)

    # A) pet_forms 表的 Bwiki 扩展字段（始终更新）
    always_update_fields = [
        'star_value', 'review_price',
        'talent_list', 'topic_list',
        'icon_url', 'has_shiny',
    ]

    # A) pet_forms 表的共享字段（仅 DB 为空时补充）
    fill_if_empty_fields = [
        'description', 'height_min', 'height_max',
        'weight_min', 'weight_max',
        'egg_group', 'gender_ratio',
    ]

    # B) pet_form_manual_overrides 表字段（始终更新，仅当 Bwiki 值非 null 时）
    # 映射: (Bwiki缓存字段名, DB列名)
    # 注意: Bwiki缓存中是 evolution_condition，DB列名是 evolve_condition
    #       pet_type 在 Bwiki 缓存中不存在，暂时设为 NULL
    manual_field_mapping = [
        ('bwiki_link', 'bwiki_link'),
        ('evolve_level', 'evolve_level'),
        ('evolution_condition', 'evolve_condition'),
    ]

    total_matched = 0
    total_updated = 0
    manual_updated = 0
    field_update_counts: dict[str, int] = {}

    for entry in bwiki_pets:
        pk_key = entry['_key']
        db_row = db_forms.get(pk_key)
        if db_row is None:
            continue  # DB 中无此形态

        # 跳过步骤 3 新增的行（它们已包含完整 Bwiki 数据，无需补充）
        if db_row.get('_is_new'):
            continue

        total_matched += 1
        form_uid = db_row['form_uid']

        # A) pet_forms 表更新
        set_fields: list[str] = []
        set_values: list[Any] = []

        # Bwiki 独有字段: 始终更新（仅当 Bwiki 值非 null 时）
        for field in always_update_fields:
            bwiki_val = entry.get(field)
            if bwiki_val is not None:
                set_fields.append(field)
                set_values.append(bwiki_val)

        # 共享字段: 仅 DB 为 NULL/空时补充
        for field in fill_if_empty_fields:
            bwiki_val = entry.get(field)
            if bwiki_val is None:
                continue
            db_val = db_row.get(field)
            if db_val is None or db_val == '':
                set_fields.append(field)
                set_values.append(bwiki_val)

        if set_fields and not dry_run:
            sql = _build_update_sql(set_fields)
            params = set_values + [form_uid]
            conn.execute(sql, params)

            # 同步更新内存映射
            for field, val in zip(set_fields, set_values):
                db_row[field] = val

        if set_fields:
            total_updated += 1
            for field in set_fields:
                field_update_counts[field] = field_update_counts.get(field, 0) + 1

        # B) pet_form_manual_overrides 表更新
        manual_values = []
        has_manual_data = False
        for bwiki_field, db_field in manual_field_mapping:
            val = entry.get(bwiki_field)
            manual_values.append(val)
            if val is not None and val != '':
                has_manual_data = True

        if has_manual_data:
            if not dry_run:
                conn.execute(
                    UPSERT_MANUAL_OVERRIDES_SQL,
                    (form_uid, manual_values[0], manual_values[1],
                     manual_values[2], None),  # pet_type 暂无数据
                )
            manual_updated += 1

    logger.info(f'  匹配的已有形态: {total_matched}')
    logger.info(f'  pet_forms 已更新: {total_updated}')
    logger.info(f'  pet_form_manual_overrides 已更新: {manual_updated}')
    logger.info(f'  字段更新次数:')
    for field, count in sorted(field_update_counts.items(), key=lambda x: -x[1]):
        logger.info(f'    {field}: {count}')
    return {
        'total_matched': total_matched,
        'updated': total_updated,
        'manual_updated': manual_updated,
        'field_update_counts': field_update_counts,
    }


# ══════════════════════════════════════════════════════════════
# 合并后验证统计
# ══════════════════════════════════════════════════════════════

def print_verification_stats(conn: sqlite3.Connection, logger: logging.Logger):
    """输出合并后各表行数与字段非空率等验证信息。"""
    logger.info('=' * 50)
    logger.info('合并后验证统计')
    logger.info('=' * 50)

    # pet_forms 统计
    cur = conn.execute('SELECT COUNT(*) FROM pet_forms')
    pet_count = cur.fetchone()[0]
    logger.info(f'pet_forms 总行数: {pet_count}')

    if pet_count > 0:
        # form_type 分布
        cur = conn.execute(
            'SELECT form_type, COUNT(*) FROM pet_forms GROUP BY form_type'
        )
        ft_dist = dict(cur.fetchall())
        logger.info(f'  form_type 分布: {ft_dist}')

        # trait_uid 非空率
        cur = conn.execute(
            "SELECT COUNT(*) FROM pet_forms WHERE trait_uid IS NOT NULL"
        )
        trait_ok = cur.fetchone()[0]
        logger.info(
            f'  trait_uid 非空: {trait_ok}/{pet_count} '
            f'({trait_ok / pet_count * 100:.1f}%)'
        )

        # evolves_from_uid 非空率
        cur = conn.execute(
            "SELECT COUNT(*) FROM pet_forms WHERE evolves_from_uid IS NOT NULL"
        )
        evo_ok = cur.fetchone()[0]
        logger.info(
            f'  evolves_from_uid 非空: {evo_ok}/{pet_count} '
            f'({evo_ok / pet_count * 100:.1f}%)'
        )

        # game_pet_id 非空率
        cur = conn.execute(
            "SELECT COUNT(*) FROM pet_forms WHERE game_pet_id IS NOT NULL"
        )
        gpid_ok = cur.fetchone()[0]
        logger.info(
            f'  game_pet_id 非空: {gpid_ok}/{pet_count} '
            f'({gpid_ok / pet_count * 100:.1f}%)'
        )

        # pet_form_manual_overrides 统计（Bwiki 手动字段存放表，1:1 关联 pet_forms）
        cur = conn.execute('SELECT COUNT(*) FROM pet_form_manual_overrides')
        mo_count = cur.fetchone()[0]
        logger.info(f'  pet_form_manual_overrides 总行数: {mo_count}')

        if mo_count > 0:
            # bwiki_link 非空率（在 manual_overrides 表中查询）
            cur = conn.execute(
                "SELECT COUNT(*) FROM pet_form_manual_overrides "
                "WHERE bwiki_link IS NOT NULL AND bwiki_link != ''"
            )
            bw_ok = cur.fetchone()[0]
            logger.info(
                f'    bwiki_link 非空: {bw_ok}/{mo_count} '
                f'({bw_ok / mo_count * 100:.1f}%)'
            )

            # evolve_level 非空率
            cur = conn.execute(
                "SELECT COUNT(*) FROM pet_form_manual_overrides "
                "WHERE evolve_level IS NOT NULL AND evolve_level != ''"
            )
            el_ok = cur.fetchone()[0]
            logger.info(
                f'    evolve_level 非空: {el_ok}/{mo_count} '
                f'({el_ok / mo_count * 100:.1f}%)'
            )

            # evolve_condition 非空率
            cur = conn.execute(
                "SELECT COUNT(*) FROM pet_form_manual_overrides "
                "WHERE evolve_condition IS NOT NULL AND evolve_condition != ''"
            )
            ec_ok = cur.fetchone()[0]
            logger.info(
                f'    evolve_condition 非空: {ec_ok}/{mo_count} '
                f'({ec_ok / mo_count * 100:.1f}%)'
            )

    # traits 统计
    cur = conn.execute('SELECT COUNT(*) FROM traits')
    trait_count = cur.fetchone()[0]
    logger.info(f'traits 总行数: {trait_count}')

    if trait_count > 0:
        cur = conn.execute(
            "SELECT COUNT(*) FROM traits WHERE trait_uid IS NOT NULL "
            "AND trait_uid != ''"
        )
        uid_ok = cur.fetchone()[0]
        logger.info(
            f'  trait_uid 非空: {uid_ok}/{trait_count} '
            f'({uid_ok / trait_count * 100:.1f}%)'
        )

        # trait_id 范围
        cur = conn.execute('SELECT MIN(trait_id), MAX(trait_id) FROM traits')
        min_id, max_id = cur.fetchone()
        logger.info(f'  trait_id 范围: {min_id} - {max_id}')

    # pet_form_skills 统计
    cur = conn.execute('SELECT COUNT(*) FROM pet_form_skills')
    pfs_count = cur.fetchone()[0]
    logger.info(f'pet_form_skills 总行数: {pfs_count}')

    # game_pet_id_maps 统计
    cur = conn.execute('SELECT COUNT(*) FROM game_pet_id_maps')
    gpid_map_count = cur.fetchone()[0]
    logger.info(f'game_pet_id_maps 总行数: {gpid_map_count}')

    logger.info('=' * 50)


# ══════════════════════════════════════════════════════════════
# 主流程
# ══════════════════════════════════════════════════════════════

def run_merge(
    db_path: str,
    bindata_dir: Path,
    bwiki_path: Path,
    logger: logging.Logger,
    dry_run: bool = False,
    skip_backup: bool = False,
) -> dict:
    """执行 Bwiki 数据合并。

    Args:
        db_path: SQLite 数据库路径
        bindata_dir: BinData JSON 目录（用于读取 PETBASE_CONF.json）
        bwiki_path: Bwiki 缓存 JSON 路径
        logger: 日志记录器
        dry_run: True 时仅打印统计不写入 DB
        skip_backup: True 时跳过自动备份（dry-run 自动跳过）

    Returns:
        统计字典
    """
    start_time = time.time()
    stats: dict[str, Any] = {'dry_run': dry_run}

    # === 阶段 1: 加载数据源 ===
    logger.info('=' * 50)
    logger.info('阶段 1: 加载数据源')
    logger.info('=' * 50)
    bwiki_pets = load_bwiki_pets(bwiki_path, logger)
    pk_to_feature = load_petbase_feature_map(bindata_dir, logger)

    # === 阶段 2: 校验数据库存在 ===
    if not os.path.exists(db_path):
        logger.error(f'数据库不存在: {db_path}')
        sys.exit(1)

    # === 阶段 3: 读取 DB 现有数据 ===
    logger.info('=' * 50)
    logger.info('阶段 2: 读取 DB 现有数据')
    logger.info('=' * 50)
    conn = sqlite3.connect(db_path)
    db_forms = load_db_pet_forms(conn)
    logger.info(f'  pet_forms 现有行数: {len(db_forms)}')

    # === dry-run 模式: 仅预览, 不备份不写入 ===
    if dry_run:
        logger.info('=' * 50)
        logger.info('[DRY-RUN] 预览模式: 仅统计, 不写入 DB, 不备份')
        logger.info('=' * 50)

        # 步骤 0: Schema 检查（dry-run 仅检测）
        stats['step0'] = step0_check_schema(conn, logger, dry_run=True)

        stats['step1'] = step1_fix_form_type(
            conn, db_forms, bwiki_pets, logger, dry_run=True
        )
        stats['step2'] = step2_cascade_update_uid(
            conn, stats['step1']['uid_mapping'], logger, dry_run=True
        )
        stats['step3'] = step3_insert_missing_forms(
            conn, db_forms, bwiki_pets, logger, dry_run=True
        )
        stats['step4'] = step4_generate_traits(
            conn, bwiki_pets, pk_to_feature, logger, dry_run=True
        )
        stats['step5'] = step5_backfill_trait_uid(
            conn, db_forms, bwiki_pets,
            stats['step4']['trait_lookup'], logger, dry_run=True
        )
        stats['step6'] = step6_supplement_bwiki_fields(
            conn, db_forms, bwiki_pets, logger, dry_run=True
        )

        elapsed = time.time() - start_time
        logger.info('=' * 50)
        logger.info(f'[DRY-RUN] 预览完成, 耗时 {elapsed:.1f}s')
        logger.info('=' * 50)
        stats['elapsed'] = elapsed
        conn.close()
        return stats

    # === 阶段 4: 自动备份 ===
    if not skip_backup:
        logger.info('=' * 50)
        logger.info('阶段 3: 自动备份数据库')
        logger.info('=' * 50)
        backup_path = backup_db(db_path, logger, max_keep=5, dry_run=False)
        if backup_path is None:
            logger.warning('自动备份失败, 继续执行 (建议手动备份后再运行)')
        else:
            logger.info(
                f'恢复方法: python tools/restore_db.py --backup {os.path.basename(backup_path)}'
            )
    else:
        logger.warning('已启用 --skip-backup, 不会自动备份数据库')

    # === 阶段 5: 单事务执行 6 个合并步骤 ===
    logger.info('=' * 50)
    logger.info('阶段 4: 执行 Bwiki 数据合并 (单事务)')
    logger.info('=' * 50)
    try:
        conn.execute('BEGIN')

        # 步骤 0: Schema 检查（验证 v37 表结构完整性）
        stats['step0'] = step0_check_schema(conn, logger, dry_run=False)

        # 步骤 1: 修正 form_type（default → leader）
        stats['step1'] = step1_fix_form_type(
            conn, db_forms, bwiki_pets, logger, dry_run=False
        )

        # 步骤 2: 级联更新 form_uid
        stats['step2'] = step2_cascade_update_uid(
            conn, stats['step1']['uid_mapping'], logger, dry_run=False
        )

        # 步骤 3: 补充缺失形态
        stats['step3'] = step3_insert_missing_forms(
            conn, db_forms, bwiki_pets, logger, dry_run=False
        )

        # 步骤 4: 生成 traits 表
        stats['step4'] = step4_generate_traits(
            conn, bwiki_pets, pk_to_feature, logger, dry_run=False
        )

        # 步骤 5: 回填 pet_forms.trait_uid
        stats['step5'] = step5_backfill_trait_uid(
            conn, db_forms, bwiki_pets,
            stats['step4']['trait_lookup'], logger, dry_run=False
        )

        # 步骤 6: 补充 Bwiki 独有字段
        stats['step6'] = step6_supplement_bwiki_fields(
            conn, db_forms, bwiki_pets, logger, dry_run=False
        )

        conn.commit()
        logger.info('事务已提交 (COMMIT)')
    except Exception as e:
        conn.execute('ROLLBACK')
        logger.error(f'合并失败, 事务已回滚 (ROLLBACK): {e}')
        logger.exception('异常详情:')
        conn.close()
        sys.exit(1)

    # === 阶段 6: 合并后验证统计 ===
    print_verification_stats(conn, logger)
    conn.close()

    elapsed = time.time() - start_time
    logger.info(f'总耗时: {elapsed:.1f}s')
    logger.info('=' * 50)
    stats['elapsed'] = elapsed
    return stats


def main():
    parser = argparse.ArgumentParser(
        description='T3.2+T3.3 阶段 Bwiki 数据合并: 修正 form_type, 补充缺失形态, '
                    '生成 traits 表, 回填 trait_uid, 补充 Bwiki 独有字段',
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.add_argument('--dry-run', action='store_true',
                        help='预览模式: 仅打印统计, 不写入 DB, 不备份')
    parser.add_argument('--db', default=DEFAULT_DB,
                        help=f'SQLite 数据库路径 (默认: {DEFAULT_DB})')
    parser.add_argument('--bindata', default=str(DEFAULT_BINDATA),
                        help=f'BinData 目录 (默认: {DEFAULT_BINDATA})')
    parser.add_argument('--bwiki-cache', default=str(DEFAULT_BWIKI_CACHE),
                        help=f'Bwiki 缓存 JSON 路径 (默认: {DEFAULT_BWIKI_CACHE})')
    parser.add_argument('--skip-backup', action='store_true',
                        help='跳过自动备份 (危险, 不建议使用)')
    parser.add_argument('-v', '--verbose', action='store_true',
                        help='DEBUG 级别日志')
    args = parser.parse_args()

    logger = setup_logging(args.verbose)

    logger.info('=' * 60)
    logger.info(f'Bwiki 数据合并任务启动 {datetime.now().isoformat(timespec="seconds")}')
    logger.info(f'数据库: {args.db}')
    logger.info(f'BinData 目录: {args.bindata}')
    logger.info(f'Bwiki 缓存: {args.bwiki_cache}')
    logger.info(f'dry-run: {args.dry_run}, skip-backup: {args.skip_backup}')
    logger.info('=' * 60)

    if not args.dry_run:
        logger.warning('-' * 60)
        logger.warning('  本脚本会修改数据库内容')
        logger.warning('   请确保 App 已关闭 (避免 SQLite 锁定)')
        if not args.skip_backup:
            logger.warning('   运行前会自动备份到 tools/backups/')
        logger.warning('-' * 60)

    # 校验 BinData 目录存在
    bindata_dir = Path(args.bindata)
    if not bindata_dir.exists():
        logger.error(f'BinData 目录不存在: {bindata_dir}')
        sys.exit(1)

    # 校验关键 BinData 文件存在
    petbase_file = bindata_dir / 'PETBASE_CONF.json'
    if not petbase_file.exists():
        logger.error(f'BinData 文件不存在: {petbase_file}')
        sys.exit(1)

    # 校验 Bwiki 缓存文件存在
    bwiki_path = Path(args.bwiki_cache)
    if not bwiki_path.exists():
        logger.error(f'Bwiki 缓存文件不存在: {bwiki_path}')
        sys.exit(1)

    run_merge(
        db_path=args.db,
        bindata_dir=bindata_dir,
        bwiki_path=bwiki_path,
        logger=logger,
        dry_run=args.dry_run,
        skip_backup=args.skip_backup,
    )

    logger.info('=' * 60)


if __name__ == '__main__':
    main()
