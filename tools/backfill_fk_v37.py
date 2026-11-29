#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""backfill_fk_v37.py
T3.4 阶段外键回填脚本：基于 BinData JSON 回填 pet_forms / pet_form_skills /
game_pet_id_maps / game_skill_id_maps 四张表的外键关联字段。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
适用场景
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

T3.1 阶段（import_bindata_v37.py）已完成精灵/技能基础数据导入：
  - pet_forms: 487 行（331 default + 156 variant），form_uid 100% 非空
  - skills:    1098 行，skill_uid + game_skill_id 100% 非空

但以下外键字段/关联表尚未回填：
  - pet_forms.game_pet_id       ← 来自 BinData PETBASE_CONF.id
  - pet_forms.evolves_from_uid  ← 来自 BinData PET_EVOLUTION_CONF
  - pet_form_skills (空表)      ← 来自 BinData LEVEL_SKILL_CONF
  - game_pet_id_maps (空表)      ← petbase_id ↔ form_uid 映射
  - game_skill_id_maps (空表)    ← game_skill_id ↔ skill_uid 映射

本脚本执行 5 个步骤按顺序回填上述字段/表。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
BinData 数据源
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

目录: temp_references/github_references/pak-public-kit/output/data/BinData

1. PETBASE_CONF.json
   - 顶层: {"RocoDataRows": {"3001": {...}, ...}}
   - 关键字段:
     - id (int): petbase_id, 即 game_pet_id 来源
     - name (string): 精灵名称
     - pictorial_book_id (int): 图鉴号 = pokedex_no
     - form (string): 形态名, 缺失/空 = 默认形态
     - level_skill_conf_id (int): 指向 LEVEL_SKILL_CONF 的 key
     - pet_evolution_id (int[]): 指向 PET_EVOLUTION_CONF 的 id
     - stage (int): 进化阶段(1/2/3)
   - 过滤: pictorial_book_id 为 None/0 跳过

2. PET_EVOLUTION_CONF.json
   - 关键字段:
     - id (int): 进化链编号
     - evolution_chain (array): 进化链节点, 按 stage 升序
       - 每个节点: {petbase_id, pet_name, stage, level(可选), unit_type}
       - stage 1 无 level, stage 2/3 的 level = 进化所需等级
   - 进化关系: stage N 的 evolves_from = 同链中 stage N-1 的 petbase_id

3. LEVEL_SKILL_CONF.json
   - 顶层 key = level_skill_conf_id (通常 = petbase_id, 但变体形态可能共享基础形态的配置)
   - 关键字段:
     - level (array): 升级学习技能
       - 每个节点: {level_point, stage, level_gain_skill, param}
       - param = 技能 ID (7位数, 对应 skills.game_skill_id)
     - machine_skill_group (array): 机器技能
       - 每个节点: {machine_skill_id, machine_skill_name}
     - blood_skill_level_point (int): 血脉技能学习等级
       (注意: BinData 实际字段名为小写 blood_skill_level_point,
        非任务描述的 blood_skill_LEVEL_POINT, 本脚本大小写不敏感处理)
     - blood_skill_<TYPE> (int): 各属性血脉技能 ID (18 种属性)

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
回填逻辑（5 个步骤, 按顺序执行）
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

步骤 1: 回填 pet_forms.game_pet_id
  - 建立 petbase_id → (pokedex_no, pet_name, form_name) 映射
  - 建立 (pokedex_no, pet_name, form_name) → [petbase_id] 反向映射 (保留 JSON 顺序)
  - 对每个 pet_forms 行, 通过复合 PK 查找 petbase_id 列表, 取第一个填充 game_pet_id

步骤 2: 回填 game_pet_id_maps
  - 对每个有效 petbase_id, 通过 (pokedex_no, pet_name, form_name) 查找 form_uid
  - 因 game_pet_id_maps PK = game_base_conf_id, 每个 petbase_id 只一条记录
  - 优先匹配 default 形态的 form_uid (form_name 为空), 否则取第一个 form_uid
  - BinData 中有但 pet_forms 表中没有的 petbase_id (因去重被跳过), 通过
    (pokedex_no, pet_name, form_name) 仍能找到存活行的 form_uid

步骤 3: 回填 game_skill_id_maps
  - 直接从 skills 表读取 (game_skill_id, skill_uid) 全量插入

步骤 4: 回填 pet_forms.evolves_from_uid
  - 加载 PET_EVOLUTION_CONF, 对每条进化链按 stage 排序
  - 对 stage >= 2 的节点:
    - 当前节点 petbase_id → (pokedex_no, pet_name, form_name) → form_uid
    - 前一阶段 petbase_id → (pokedex_no, pet_name, form_name) → form_uid
    - UPDATE pet_forms SET evolves_from_uid = prev_form_uid WHERE form_uid = current_form_uid
  - leader 形态(Bwiki 补充, 不在 BinData 中)不在本次回填范围

步骤 5: 回填 pet_form_skills
  - 建立 level_skill_conf_id → [petbase_id] 反向映射 (一个配置可被多个 petbase_id 引用)
  - 对每个 LEVEL_SKILL_CONF 条目:
    - 找到所有引用此 level_skill_conf_id 的 petbase_id
    - 对每个 petbase_id, 通过 (pokedex_no, pet_name, form_name) 找到 form_uid
    - level 数组:       learn_method='level',   learn_level=level_point,  skill via param
    - machine_skill_group: learn_method='machine', learn_level=NULL,         skill via machine_skill_id
    - blood_skill_*:     learn_method='blood',   learn_level=level_point,  skill via blood_skill_<TYPE> 值
  - 使用 INSERT OR IGNORE 避免复合 PK 冲突
  - 跳过技能 ID 在 skills 表中不存在的记录 (记入统计)

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
安全要求
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

- 单事务执行 (BEGIN/COMMIT/ROLLBACK), 异常整体回滚
- 导入前调用 backup_db 备份 (dry-run 模式跳过)
- 支持 --dry-run 参数 (仅预览不写入)
- 红线字段 (pokedex_no/pet_name/form_name) 绝对不可修改

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
用法
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

    # 预览模式：仅打印统计，不写入 DB，不备份
    python tools/backfill_fk_v37.py --dry-run

    # 正式执行：先备份再单事务写入
    python tools/backfill_fk_v37.py

    # 指定数据库与 BinData 目录
    python tools/backfill_fk_v37.py --db path/to/db.sqlite --bindata path/to/BinData

依赖：仅 Python 标准库 + backup_db 模块（同目录）

文档：temp_references/docs/数据包维护发布流程_重构方案.md
"""

import argparse
import json
import logging
import os
import sqlite3
import sys
import time
from datetime import datetime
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

# blood_skill_<TYPE> 的 18 种属性后缀（不含 level_point）
# 用于步骤 5 遍历所有血脉技能字段
BLOOD_SKILL_TYPE_SUFFIXES = [
    'COMMON', 'GRASS', 'FIRE', 'WATER', 'LIGHT', 'STONE', 'ICE',
    'DRAGON', 'ELECTRIC', 'TOXIC', 'INSECT', 'FIGHT', 'WING',
    'MOE', 'GHOST', 'DEMON', 'MECHANIC', 'PHANTOM',
]


# ══════════════════════════════════════════════════════════════
# 日志配置（复用 import_bindata_v37.py 风格）
# ══════════════════════════════════════════════════════════════

def setup_logging(verbose: bool = False) -> logging.Logger:
    """配置日志：控制台 + 文件（backfill_fk_v37.log）。"""
    log_fmt = '%(asctime)s [%(levelname)s] %(message)s'
    log_datefmt = '%Y-%m-%d %H:%M:%S'
    logging.basicConfig(
        level=logging.DEBUG if verbose else logging.INFO,
        format=log_fmt,
        datefmt=log_datefmt,
    )
    logger = logging.getLogger('backfill_fk_v37')

    # 追加文件日志（失败时仅警告，不中断主流程）
    log_file = os.path.join(
        os.path.dirname(os.path.abspath(__file__)), 'backfill_fk_v37.log'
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
# 数据加载与映射构建
# ══════════════════════════════════════════════════════════════

def load_petbase_mapping(bindata_dir: Path, logger: logging.Logger) -> dict:
    """从 PETBASE_CONF.json 构建精灵映射数据。

    返回字典包含:
        petbase_to_pk:   {petbase_id(int): (pokedex_no, pet_name, form_name)}
        pk_to_petbases:  {(pokedex_no, pet_name, form_name): [petbase_id, ...]}
                         (列表保留 JSON 文件顺序, 首个为 T3.1 导入时存活的那条)
        lsk_to_petbases: {level_skill_conf_id(int): [petbase_id, ...]}
                         (反向映射: 一个 skill 配置可被多个 petbase_id 引用)
        valid_petbase_count: 有效 petbase_id 总数

    过滤规则:
        - pictorial_book_id 为 None / 0 → 跳过 (NPC/测试宠物)
        - name 为空 → 跳过
    """
    petbase = load_bindata_table(bindata_dir, 'PETBASE_CONF.json')

    petbase_to_pk: dict[int, tuple] = {}
    pk_to_petbases: dict[tuple, list[int]] = {}
    lsk_to_petbases: dict[int, list[int]] = {}
    skipped_nopbid = 0
    skipped_noname = 0

    # Python 3.7+ 保留 dict 插入顺序 = JSON 文件顺序
    # 这确保 pk_to_petbases 列表的首个元素 = T3.1 导入时存活的那条
    for pid, pdata in petbase.items():
        if not isinstance(pdata, dict):
            continue
        pbid = pdata.get('pictorial_book_id')
        if pbid is None or pbid == 0:
            skipped_nopbid += 1
            continue

        petbase_id = pdata.get('id')
        if petbase_id is None:
            skipped_nopbid += 1
            continue

        pet_name = pdata.get('name', '') or ''
        if not pet_name:
            skipped_noname += 1
            continue

        # form_name: BinData 的 form 字段, 缺失/空 → '' (默认形态)
        form_name = pdata.get('form', '') or ''

        pk_key = (pbid, pet_name, form_name)
        petbase_to_pk[petbase_id] = pk_key

        # 反向映射: (pokedex_no, pet_name, form_name) → [petbase_id, ...]
        if pk_key not in pk_to_petbases:
            pk_to_petbases[pk_key] = []
        pk_to_petbases[pk_key].append(petbase_id)

        # level_skill_conf_id → [petbase_id, ...] 反向映射
        lsk_id = pdata.get('level_skill_conf_id')
        if lsk_id is not None:
            if lsk_id not in lsk_to_petbases:
                lsk_to_petbases[lsk_id] = []
            lsk_to_petbases[lsk_id].append(petbase_id)

    logger.info(
        f'PETBASE 映射构建完成: '
        f'有效 petbase_id {len(petbase_to_pk)} 个, '
        f'唯一 (pokedex_no, pet_name, form_name) {len(pk_to_petbases)} 组, '
        f'level_skill_conf_id 反向映射 {len(lsk_to_petbases)} 组, '
        f'跳过(NPC/测试) {skipped_nopbid} 条, 跳过(无名) {skipped_noname} 条'
    )

    # 统计: 一个 (pokedex_no, pet_name, form_name) 对应多个 petbase_id 的情况
    # (T3.1 导入时去重导致只有首个 petbase_id 存活, 其余需要通过 (pk) 反查 form_uid)
    multi_petbase_keys = {
        k: v for k, v in pk_to_petbases.items() if len(v) > 1
    }
    if multi_petbase_keys:
        logger.info(
            f'  去重组 (多 petbase_id 共享同一 (pokedex_no, pet_name, form_name)): '
            f'{len(multi_petbase_keys)} 组'
        )
        for k, v in list(multi_petbase_keys.items())[:3]:
            logger.debug(f'    {k} -> petbase_ids={v}')

    return {
        'petbase_to_pk': petbase_to_pk,
        'pk_to_petbases': pk_to_petbases,
        'lsk_to_petbases': lsk_to_petbases,
        'valid_petbase_count': len(petbase_to_pk),
    }


def load_db_form_uid_map(conn: sqlite3.Connection) -> dict:
    """从 pet_forms 表读取 (pokedex_no, pet_name, form_name) → form_uid 映射。

    返回: {(pokedex_no, pet_name, form_name): form_uid}
    """
    cur = conn.execute(
        'SELECT pokedex_no, pet_name, form_name, form_uid FROM pet_forms'
    )
    mapping: dict[tuple, str] = {}
    for pokedex_no, pet_name, form_name, form_uid in cur.fetchall():
        mapping[(pokedex_no, pet_name, form_name)] = form_uid
    return mapping


def load_db_skill_id_map(conn: sqlite3.Connection) -> dict:
    """从 skills 表读取 game_skill_id → skill_uid 映射。

    返回: {game_skill_id(int): skill_uid(str)}
    """
    cur = conn.execute('SELECT game_skill_id, skill_uid FROM skills')
    return {row[0]: row[1] for row in cur.fetchall()}


def resolve_form_uid(
    petbase_id: int,
    petbase_to_pk: dict,
    db_form_uid_map: dict,
    logger: logging.Logger,
) -> Optional[str]:
    """通过 petbase_id 查找对应的 form_uid。

    查找顺序:
      1. petbase_id → (pokedex_no, pet_name, form_name) → form_uid (精确匹配)
      2. 若精确匹配失败, 尝试 (pokedex_no, pet_name, '') 默认形态
      3. 若仍失败, 返回 None

    注意: 因 T3.1 导入时去重, 一个 petbase_id 可能不在 DB 中直接存活,
    但其 (pokedex_no, pet_name, form_name) 仍对应 DB 中某个存活行的 form_uid。
    """
    pk_key = petbase_to_pk.get(petbase_id)
    if pk_key is None:
        logger.debug(f'  petbase_id {petbase_id} 不在 PETBASE 有效列表中')
        return None

    # 精确匹配
    form_uid = db_form_uid_map.get(pk_key)
    if form_uid is not None:
        return form_uid

    # 回退: 尝试默认形态 (form_name='')
    pokedex_no, pet_name, _ = pk_key
    default_key = (pokedex_no, pet_name, '')
    form_uid = db_form_uid_map.get(default_key)
    if form_uid is not None:
        logger.debug(
            f'  petbase_id {petbase_id} ({pet_name}) 精确匹配失败, '
            f'回退到默认形态 form_uid={form_uid}'
        )
        return form_uid

    logger.warning(
        f'  petbase_id {petbase_id} ({pet_name}) 无法找到 form_uid '
        f'(pk={pk_key} 不在 pet_forms 表中)'
    )
    return None


# ══════════════════════════════════════════════════════════════
# 步骤 1: 回填 pet_forms.game_pet_id
# ══════════════════════════════════════════════════════════════

# SQL: 仅更新 game_pet_id 字段 (红线字段 pokedex_no/pet_name/form_name 不修改)
# WHERE 条件使用复合 PK 精确定位行
UPDATE_PET_FORMS_GAME_PET_ID_SQL = '''
UPDATE pet_forms SET game_pet_id = ?
WHERE pokedex_no = ? AND pet_name = ? AND form_name = ?
'''


def backfill_pet_forms_game_pet_id(
    conn: sqlite3.Connection,
    petbase_mapping: dict,
    db_form_uid_map: dict,
    logger: logging.Logger,
    dry_run: bool = False,
) -> dict:
    """步骤 1: 回填 pet_forms.game_pet_id。

    逻辑:
      - 对每个 pet_forms 行 (通过复合 PK), 查找对应的 petbase_id 列表
      - 取列表首个 petbase_id (JSON 文件顺序, 即 T3.1 导入时存活的那条) 填充 game_pet_id
      - 若无匹配 petbase_id, game_pet_id 保持 NULL

    返回: 统计字典 {total_rows, updated, no_match, multi_match}
    """
    logger.info('━' * 50)
    logger.info('步骤 1: 回填 pet_forms.game_pet_id')
    logger.info('━' * 50)

    pk_to_petbases = petbase_mapping['pk_to_petbases']
    total_rows = 0
    updated = 0
    no_match = 0
    multi_match = 0

    # 遍历所有 pet_forms 行 (通过复合 PK)
    cur = conn.execute(
        'SELECT pokedex_no, pet_name, form_name FROM pet_forms'
    )
    rows = cur.fetchall()

    for pokedex_no, pet_name, form_name in rows:
        total_rows += 1
        pk_key = (pokedex_no, pet_name, form_name)
        petbase_ids = pk_to_petbases.get(pk_key)

        if not petbase_ids:
            no_match += 1
            if no_match <= 5:
                logger.warning(
                    f'  无匹配 petbase_id: pokedex_no={pokedex_no}, '
                    f'pet_name={pet_name}, form_name={form_name!r}'
                )
            continue

        # 取首个 petbase_id (JSON 顺序)
        game_pet_id = petbase_ids[0]
        if len(petbase_ids) > 1:
            multi_match += 1

        if not dry_run:
            cur2 = conn.execute(
                UPDATE_PET_FORMS_GAME_PET_ID_SQL,
                (game_pet_id, pokedex_no, pet_name, form_name),
            )
            if cur2.rowcount > 0:
                updated += 1
        else:
            updated += 1

    logger.info(f'  总行数: {total_rows}')
    logger.info(f'  已回填: {updated}')
    logger.info(f'  无匹配: {no_match}')
    logger.info(f'  多 petbase_id 匹配 (取首个): {multi_match}')

    return {
        'total_rows': total_rows,
        'updated': updated,
        'no_match': no_match,
        'multi_match': multi_match,
    }


# ══════════════════════════════════════════════════════════════
# 步骤 2: 回填 game_pet_id_maps
# ══════════════════════════════════════════════════════════════

INSERT_GAME_PET_ID_MAP_SQL = '''
INSERT OR IGNORE INTO game_pet_id_maps (game_base_conf_id, local_pet_form_uid)
VALUES (?, ?)
'''


def backfill_game_pet_id_maps(
    conn: sqlite3.Connection,
    petbase_mapping: dict,
    db_form_uid_map: dict,
    logger: logging.Logger,
    dry_run: bool = False,
) -> dict:
    """步骤 2: 回填 game_pet_id_maps 表。

    逻辑:
      - 对每个有效 petbase_id (PETBASE 中 pictorial_book_id 非 0 的):
        - 通过 (pokedex_no, pet_name, form_name) 查找 form_uid
        - 若精确匹配失败, 回退到 (pokedex_no, pet_name, '') 默认形态
        - 插入 (petbase_id, form_uid) 到 game_pet_id_maps
      - 因 T3.1 去重被跳过的 petbase_id 也能通过 (pk) 找到存活行的 form_uid

    返回: 统计字典 {total_petbase, inserted, no_form_uid, fallback_default}
    """
    logger.info('━' * 50)
    logger.info('步骤 2: 回填 game_pet_id_maps')
    logger.info('━' * 50)

    petbase_to_pk = petbase_mapping['petbase_to_pk']
    total_petbase = 0
    inserted = 0
    no_form_uid = 0
    fallback_default = 0

    for petbase_id, pk_key in petbase_to_pk.items():
        total_petbase += 1

        # 精确匹配 form_uid
        form_uid = db_form_uid_map.get(pk_key)

        # 回退: 默认形态
        if form_uid is None:
            pokedex_no, pet_name, _ = pk_key
            default_key = (pokedex_no, pet_name, '')
            form_uid = db_form_uid_map.get(default_key)
            if form_uid is not None:
                fallback_default += 1

        if form_uid is None:
            no_form_uid += 1
            if no_form_uid <= 5:
                logger.warning(
                    f'  petbase_id {petbase_id} ({pk_key}) 无法找到 form_uid, 跳过'
                )
            continue

        if not dry_run:
            cur = conn.execute(
                INSERT_GAME_PET_ID_MAP_SQL,
                (petbase_id, form_uid),
            )
            if cur.rowcount > 0:
                inserted += 1
        else:
            inserted += 1

    logger.info(f'  有效 petbase_id 总数: {total_petbase}')
    logger.info(f'  已插入: {inserted}')
    logger.info(f'  回退到默认形态: {fallback_default}')
    logger.info(f'  无法找到 form_uid: {no_form_uid}')

    return {
        'total_petbase': total_petbase,
        'inserted': inserted,
        'no_form_uid': no_form_uid,
        'fallback_default': fallback_default,
    }


# ══════════════════════════════════════════════════════════════
# 步骤 3: 回填 game_skill_id_maps
# ══════════════════════════════════════════════════════════════

INSERT_GAME_SKILL_ID_MAP_SQL = '''
INSERT OR IGNORE INTO game_skill_id_maps (game_skill_id, local_skill_uid)
SELECT game_skill_id, skill_uid FROM skills
'''


def backfill_game_skill_id_maps(
    conn: sqlite3.Connection,
    logger: logging.Logger,
    dry_run: bool = False,
) -> dict:
    """步骤 3: 回填 game_skill_id_maps 表。

    逻辑:
      - 直接从 skills 表全量复制 (game_skill_id, skill_uid) 到 game_skill_id_maps
      - 使用 INSERT ... SELECT 一次完成

    返回: 统计字典 {skills_count, inserted}
    """
    logger.info('━' * 50)
    logger.info('步骤 3: 回填 game_skill_id_maps')
    logger.info('━' * 50)

    # 读取 skills 表行数
    cur = conn.execute('SELECT COUNT(*) FROM skills')
    skills_count = cur.fetchone()[0]

    inserted = 0
    if not dry_run:
        cur = conn.execute(INSERT_GAME_SKILL_ID_MAP_SQL)
        inserted = cur.rowcount
    else:
        inserted = skills_count  # dry-run 预估

    logger.info(f'  skills 表行数: {skills_count}')
    logger.info(f'  已插入: {inserted}')

    return {
        'skills_count': skills_count,
        'inserted': inserted,
    }


# ══════════════════════════════════════════════════════════════
# 步骤 4: 回填 pet_forms.evolves_from_uid
# ══════════════════════════════════════════════════════════════

# SQL: 仅更新 evolves_from_uid 字段 (红线字段不修改)
# 通过 form_uid 精确定位行 (比 game_pet_id 更可靠, 因 form_uid 唯一)
UPDATE_PET_FORMS_EVOLVES_FROM_SQL = '''
UPDATE pet_forms SET evolves_from_uid = ?
WHERE form_uid = ?
'''


def backfill_pet_forms_evolves_from_uid(
    conn: sqlite3.Connection,
    bindata_dir: Path,
    petbase_mapping: dict,
    db_form_uid_map: dict,
    logger: logging.Logger,
    dry_run: bool = False,
) -> dict:
    """步骤 4: 回填 pet_forms.evolves_from_uid。

    逻辑:
      - 加载 PET_EVOLUTION_CONF.json
      - 对每条进化链, 按 stage 升序排序
      - 对 stage >= 2 的节点:
        - 当前节点 petbase_id → form_uid (通过 petbase_mapping + db_form_uid_map)
        - 前一节点 (stage-1) petbase_id → form_uid
        - UPDATE pet_forms SET evolves_from_uid = prev_form_uid WHERE form_uid = current_form_uid
      - leader 形态 (Bwiki 补充, 不在 BinData 中) 不在本次回填范围

    返回: 统计字典 {total_chains, stage_ge2_nodes, updated, no_current_uid, no_prev_uid}
    """
    logger.info('━' * 50)
    logger.info('步骤 4: 回填 pet_forms.evolves_from_uid')
    logger.info('━' * 50)

    evo_conf = load_bindata_table(bindata_dir, 'PET_EVOLUTION_CONF.json')

    total_chains = 0
    stage_ge2_nodes = 0
    updated = 0
    no_current_uid = 0
    no_prev_uid = 0

    for chain_id, chain_data in evo_conf.items():
        if not isinstance(chain_data, dict):
            continue
        chain = chain_data.get('evolution_chain', [])
        if not chain or len(chain) < 2:
            continue

        total_chains += 1

        # 按 stage 升序排序
        chain_sorted = sorted(chain, key=lambda n: n.get('stage', 0))

        # 遍历 stage >= 2 的节点
        for i in range(1, len(chain_sorted)):
            stage_ge2_nodes += 1
            current_node = chain_sorted[i]
            prev_node = chain_sorted[i - 1]

            current_petbase_id = current_node.get('petbase_id')
            prev_petbase_id = prev_node.get('petbase_id')

            if current_petbase_id is None or prev_petbase_id is None:
                no_current_uid += 1
                continue

            # 查找当前节点的 form_uid
            current_form_uid = resolve_form_uid(
                current_petbase_id, petbase_mapping['petbase_to_pk'],
                db_form_uid_map, logger,
            )
            if current_form_uid is None:
                no_current_uid += 1
                continue

            # 查找前一节点的 form_uid
            prev_form_uid = resolve_form_uid(
                prev_petbase_id, petbase_mapping['petbase_to_pk'],
                db_form_uid_map, logger,
            )
            if prev_form_uid is None:
                no_prev_uid += 1
                logger.warning(
                    f'  进化链 {chain_id}: stage {prev_node.get("stage")} '
                    f'petbase_id {prev_petbase_id} ({prev_node.get("pet_name")}) '
                    f'无法找到 form_uid, 跳过'
                )
                continue

            if not dry_run:
                cur = conn.execute(
                    UPDATE_PET_FORMS_EVOLVES_FROM_SQL,
                    (prev_form_uid, current_form_uid),
                )
                if cur.rowcount > 0:
                    updated += 1
                else:
                    logger.debug(
                        f'  进化链 {chain_id}: form_uid={current_form_uid} '
                        f'不在 pet_forms 表中 (可能被去重)'
                    )
            else:
                updated += 1

    logger.info(f'  进化链总数: {total_chains}')
    logger.info(f'  stage>=2 节点数: {stage_ge2_nodes}')
    logger.info(f'  已回填: {updated}')
    logger.info(f'  当前节点无 form_uid: {no_current_uid}')
    logger.info(f'  前一节点无 form_uid: {no_prev_uid}')

    return {
        'total_chains': total_chains,
        'stage_ge2_nodes': stage_ge2_nodes,
        'updated': updated,
        'no_current_uid': no_current_uid,
        'no_prev_uid': no_prev_uid,
    }


# ══════════════════════════════════════════════════════════════
# 步骤 5: 回填 pet_form_skills
# ══════════════════════════════════════════════════════════════

INSERT_PET_FORM_SKILLS_SQL = '''
INSERT OR IGNORE INTO pet_form_skills
    (pet_form_uid, skill_uid, learn_method, learn_level)
VALUES (?, ?, ?, ?)
'''


def backfill_pet_form_skills(
    conn: sqlite3.Connection,
    bindata_dir: Path,
    petbase_mapping: dict,
    db_form_uid_map: dict,
    db_skill_id_map: dict,
    logger: logging.Logger,
    dry_run: bool = False,
) -> dict:
    """步骤 5: 回填 pet_form_skills 表。

    逻辑:
      - 加载 LEVEL_SKILL_CONF.json
      - 对每个 LEVEL_SKILL_CONF 条目 (key = level_skill_conf_id):
        a. 通过 lsk_to_petbases 反向映射找到所有引用此配置的 petbase_id
        b. 对每个 petbase_id, 通过 (pokedex_no, pet_name, form_name) 找到 form_uid
        c. level 数组:           learn_method='level',   learn_level=level_point
        d. machine_skill_group:   learn_method='machine', learn_level=NULL
        e. blood_skill_<TYPE>:    learn_method='blood',   learn_level=blood_skill_level_point
      - 使用 INSERT OR IGNORE 避免复合 PK 冲突
      - 跳过技能 ID 在 skills 表中不存在的记录 (记入统计)

      补充分析（不建立关联）:
        f. PETBASE_CONF 的 pet_idle_skill / pet_lackenergy_skill / mimic_skill
           字段分析：这些字段引用系统行为技能（聚能=通用技能运行时注入,
           引力/念头涌现/裂石偷袭=系统内部技能 is_real_skill=0）, 不建立
           pet_form_skills 关联, 仅统计引用情况。

    注意:
      - 一个 level_skill_conf_id 可被多个 petbase_id 引用 (如变体形态共享基础形态配置)
      - 这些 petbase_id 对应的所有 form_uid 都会获得相同的技能集
      - blood_skill_level_point 实际字段名为小写 (非 LEVEL_POINT), 大小写不敏感处理
      - pet_idle_skill 等系统行为字段不建立关联（职责边界: pet_form_skills
        仅记录玩家可学习技能, 通用技能由运行时注入, 系统内部技能由 is_real_skill=0 标记）

    返回: 统计字典
    """
    logger.info('━' * 50)
    logger.info('步骤 5: 回填 pet_form_skills')
    logger.info('━' * 50)

    lsk_conf = load_bindata_table(bindata_dir, 'LEVEL_SKILL_CONF.json')
    lsk_to_petbases = petbase_mapping['lsk_to_petbases']

    total_lsk = 0
    total_petbase_resolved = 0
    total_form_uids = 0  # 去重后的 form_uid 数量
    level_count = 0
    machine_count = 0
    blood_count = 0
    inserted = 0
    skipped_no_petbase = 0
    skipped_no_form_uid = 0
    skipped_skill_not_found = 0
    skipped_dup = 0  # INSERT OR IGNORE 跳过的重复

    # 用于去重统计的集合 (dry-run 时统计唯一 form_uid)
    all_form_uids = set()

    for lsk_id_str, lsk_data in lsk_conf.items():
        if not isinstance(lsk_data, dict):
            continue

        try:
            lsk_id = int(lsk_id_str)
        except (ValueError, TypeError):
            continue

        total_lsk += 1

        # 通过反向映射找到所有引用此 level_skill_conf_id 的 petbase_id
        petbase_ids = lsk_to_petbases.get(lsk_id, [])
        if not petbase_ids:
            skipped_no_petbase += 1
            continue

        # 对每个 petbase_id, 解析出 form_uid (去重)
        form_uids_for_this_lsk: set[str] = set()
        for pbid in petbase_ids:
            total_petbase_resolved += 1
            form_uid = resolve_form_uid(
                pbid, petbase_mapping['petbase_to_pk'],
                db_form_uid_map, logger,
            )
            if form_uid is None:
                skipped_no_form_uid += 1
                continue
            form_uids_for_this_lsk.add(form_uid)

        if not form_uids_for_this_lsk:
            continue

        all_form_uids.update(form_uids_for_this_lsk)

        # === 处理 level 数组 (升级学习技能) ===
        level_array = lsk_data.get('level', []) or []
        for node in level_array:
            if not isinstance(node, dict):
                continue
            learn_level = node.get('level_point')
            skill_id = node.get('param')
            if skill_id is None:
                continue

            skill_uid = db_skill_id_map.get(skill_id)
            if skill_uid is None:
                skipped_skill_not_found += 1
                continue

            level_count += 1
            for form_uid in form_uids_for_this_lsk:
                if not dry_run:
                    cur = conn.execute(
                        INSERT_PET_FORM_SKILLS_SQL,
                        (form_uid, skill_uid, 'level', learn_level),
                    )
                    if cur.rowcount > 0:
                        inserted += 1
                    else:
                        skipped_dup += 1
                else:
                    inserted += 1

        # === 处理 machine_skill_group 数组 (机器技能) ===
        machine_array = lsk_data.get('machine_skill_group', []) or []
        for node in machine_array:
            if not isinstance(node, dict):
                continue
            skill_id = node.get('machine_skill_id')
            if skill_id is None:
                continue

            skill_uid = db_skill_id_map.get(skill_id)
            if skill_uid is None:
                skipped_skill_not_found += 1
                continue

            machine_count += 1
            for form_uid in form_uids_for_this_lsk:
                if not dry_run:
                    cur = conn.execute(
                        INSERT_PET_FORM_SKILLS_SQL,
                        (form_uid, skill_uid, 'machine', None),
                    )
                    if cur.rowcount > 0:
                        inserted += 1
                    else:
                        skipped_dup += 1
                else:
                    inserted += 1

        # === 处理 blood_skill_* 字段 (血脉技能) ===
        # blood_skill_level_point: 血脉技能学习等级 (大小写不敏感查找)
        blood_level_point = None
        for key in lsk_data:
            if key.lower() == 'blood_skill_level_point':
                blood_level_point = lsk_data[key]
                break

        # 遍历 18 种属性的 blood_skill_<TYPE>
        for type_suffix in BLOOD_SKILL_TYPE_SUFFIXES:
            field_name = f'blood_skill_{type_suffix}'
            # 大小写不敏感查找 (BinData 中 TYPE 部分全大写, 但以防万一)
            skill_id = None
            for key in lsk_data:
                if key.lower() == field_name.lower():
                    skill_id = lsk_data[key]
                    break

            if skill_id is None or skill_id == 0:
                continue

            skill_uid = db_skill_id_map.get(skill_id)
            if skill_uid is None:
                skipped_skill_not_found += 1
                continue

            blood_count += 1
            for form_uid in form_uids_for_this_lsk:
                if not dry_run:
                    cur = conn.execute(
                        INSERT_PET_FORM_SKILLS_SQL,
                        (form_uid, skill_uid, 'blood', blood_level_point),
                    )
                    if cur.rowcount > 0:
                        inserted += 1
                    else:
                        skipped_dup += 1
                else:
                    inserted += 1

    total_form_uids = len(all_form_uids)

    # === 步骤5补充：PETBASE_CONF 系统行为技能字段分析（不建立关联）===
    # pet_idle_skill / pet_lackenergy_skill / mimic_skill 是 PETBASE_CONF 中记录
    # 精灵"闲置/缺能量/模仿"行为的系统技能字段。经分析（2026-07-24）：
    #
    # - pet_idle_skill (1065 只精灵): 99% 引用"聚能"(7000030, 通用技能 is_common=1,
    #   由 battle_session 运行时注入, 不需要 pet_form_skills 关联), 少量"引力"
    #   (7000013, 系统内部状态技能 is_real_skill=0)
    # - pet_lackenergy_skill (1065 只精灵): 引用"聚能"(7000010, name UNIQUE 冲突
    #   未入库) / "引力" / "念头涌现"(7800599, 系统内部)
    # - mimic_skill (3 只精灵): 引用"裂石偷袭"(7000170, can_changed=None, 系统内部)
    #
    # 决策：不建立 pet_form_skills 关联。原因：
    # 1. 聚能是通用技能, 由运行时注入, 不通过 pet_form_skills 关联（职责边界）
    # 2. 引力/念头涌现/裂石偷袭是系统内部技能 (is_real_skill=0), 不展示给玩家
    # 3. 建立关联会导致 pet_form_skills 充斥无意义的系统技能关联, 违反
    #    "pet_form_skills 记录玩家可学习技能"的职责边界
    # 4. 这些字段的数据已通过 skills.is_real_skill=0 标记, UI 层据此过滤
    #
    # 此处仅统计引用情况, 便于数据分析和审计。
    petbase_conf = load_bindata_table(bindata_dir, 'PETBASE_CONF.json')
    idle_field_stats: dict[str, dict[int, int]] = {
        'pet_idle_skill': {},
        'pet_lackenergy_skill': {},
        'mimic_skill': {},
    }
    idle_skill_in_db = 0      # 引用的技能在 skills 表中的次数
    idle_skill_not_in_db = 0  # 引用的技能不在 skills 表中的次数

    for pid, pdata in petbase_conf.items():
        if not isinstance(pdata, dict):
            continue
        for field_name in idle_field_stats:
            skill_id = pdata.get(field_name)
            if not skill_id or skill_id == 0:
                continue
            idle_field_stats[field_name][skill_id] = \
                idle_field_stats[field_name].get(skill_id, 0) + 1
            if skill_id in db_skill_id_map:
                idle_skill_in_db += 1
            else:
                idle_skill_not_in_db += 1

    logger.info('  ── 步骤5补充：PETBASE 系统行为技能字段分析（不建立关联）──')
    for field_name, id_counts in idle_field_stats.items():
        if id_counts:
            top_ids = sorted(id_counts.items(), key=lambda x: -x[1])[:3]
            id_str = ', '.join(f'{gid}({cnt})' for gid, cnt in top_ids)
            logger.info(
                f'    {field_name}: {sum(id_counts.values())} 次引用, top: {id_str}'
            )
    logger.info(
        f'    引用技能在 skills 表中: {idle_skill_in_db}, 不在: {idle_skill_not_in_db}'
    )
    logger.info(
        '    决策: 不建立 pet_form_skills 关联'
        '（聚能=通用技能运行时注入, 其余=系统内部技能 is_real_skill=0）'
    )

    logger.info(f'  LEVEL_SKILL_CONF 条目数: {total_lsk}')
    logger.info(f'  无 petbase 引用 (跳过): {skipped_no_petbase}')
    logger.info(f'  petbase_id 解析次数: {total_petbase_resolved}')
    logger.info(f'  去重后 form_uid 数: {total_form_uids}')
    logger.info(f'  petbase 无 form_uid (跳过): {skipped_no_form_uid}')
    logger.info(f'  level 技能记录: {level_count}')
    logger.info(f'  machine 技能记录: {machine_count}')
    logger.info(f'  blood 技能记录: {blood_count}')
    logger.info(f'  技能不在 skills 表 (跳过): {skipped_skill_not_found}')
    logger.info(f'  已插入: {inserted}')
    if not dry_run:
        logger.info(f'  复合 PK 冲突 (INSERT OR IGNORE 跳过): {skipped_dup}')

    return {
        'total_lsk': total_lsk,
        'skipped_no_petbase': skipped_no_petbase,
        'total_petbase_resolved': total_petbase_resolved,
        'total_form_uids': total_form_uids,
        'skipped_no_form_uid': skipped_no_form_uid,
        'level_count': level_count,
        'machine_count': machine_count,
        'blood_count': blood_count,
        'skipped_skill_not_found': skipped_skill_not_found,
        'inserted': inserted,
        'skipped_dup': skipped_dup if not dry_run else 0,
        'idle_skill_in_db': idle_skill_in_db,
        'idle_skill_not_in_db': idle_skill_not_in_db,
    }


# ══════════════════════════════════════════════════════════════
# 回填后验证统计
# ══════════════════════════════════════════════════════════════

def print_verification_stats(conn: sqlite3.Connection, logger: logging.Logger):
    """输出回填后各表行数与字段非空率等验证信息。"""
    logger.info('━' * 50)
    logger.info('回填后验证统计')
    logger.info('━' * 50)

    # pet_forms 统计
    cur = conn.execute('SELECT COUNT(*) FROM pet_forms')
    pet_count = cur.fetchone()[0]
    logger.info(f'pet_forms 总行数: {pet_count}')

    if pet_count > 0:
        cur = conn.execute(
            "SELECT COUNT(*) FROM pet_forms WHERE game_pet_id IS NOT NULL"
        )
        gpid_ok = cur.fetchone()[0]
        logger.info(
            f'  game_pet_id 非空: {gpid_ok}/{pet_count} '
            f'({gpid_ok / pet_count * 100:.1f}%)'
        )

        cur = conn.execute(
            "SELECT COUNT(*) FROM pet_forms WHERE evolves_from_uid IS NOT NULL"
        )
        evo_ok = cur.fetchone()[0]
        logger.info(
            f'  evolves_from_uid 非空: {evo_ok}/{pet_count} '
            f'({evo_ok / pet_count * 100:.1f}%)'
        )

    # skills 统计
    cur = conn.execute('SELECT COUNT(*) FROM skills')
    skill_count = cur.fetchone()[0]
    logger.info(f'skills 总行数: {skill_count}')

    # game_pet_id_maps 统计
    cur = conn.execute('SELECT COUNT(*) FROM game_pet_id_maps')
    gpid_map_count = cur.fetchone()[0]
    logger.info(f'game_pet_id_maps 总行数: {gpid_map_count}')

    # game_skill_id_maps 统计
    cur = conn.execute('SELECT COUNT(*) FROM game_skill_id_maps')
    gsid_map_count = cur.fetchone()[0]
    logger.info(f'game_skill_id_maps 总行数: {gsid_map_count}')

    # pet_form_skills 统计
    cur = conn.execute('SELECT COUNT(*) FROM pet_form_skills')
    pfs_count = cur.fetchone()[0]
    logger.info(f'pet_form_skills 总行数: {pfs_count}')

    if pfs_count > 0:
        # 按 learn_method 分布
        cur = conn.execute(
            'SELECT learn_method, COUNT(*) FROM pet_form_skills '
            'GROUP BY learn_method ORDER BY COUNT(*) DESC'
        )
        method_dist = cur.fetchall()
        logger.info(f'  learn_method 分布: {dict(method_dist)}')

        # 有 learn_level 的记录数
        cur = conn.execute(
            'SELECT COUNT(*) FROM pet_form_skills WHERE learn_level IS NOT NULL'
        )
        has_level = cur.fetchone()[0]
        logger.info(
            f'  learn_level 非空: {has_level}/{pfs_count} '
            f'({has_level / pfs_count * 100:.1f}%)'
        )

        # 涉及的 form_uid 数
        cur = conn.execute(
            'SELECT COUNT(DISTINCT pet_form_uid) FROM pet_form_skills'
        )
        forms_with_skills = cur.fetchone()[0]
        logger.info(f'  涉及 form_uid 数: {forms_with_skills}')

        # 涉及的 skill_uid 数
        cur = conn.execute(
            'SELECT COUNT(DISTINCT skill_uid) FROM pet_form_skills'
        )
        skills_used = cur.fetchone()[0]
        logger.info(f'  涉及 skill_uid 数: {skills_used}')

    logger.info('━' * 50)


# ══════════════════════════════════════════════════════════════
# 主流程
# ══════════════════════════════════════════════════════════════

def run_backfill(
    db_path: str,
    bindata_dir: Path,
    logger: logging.Logger,
    dry_run: bool = False,
    skip_backup: bool = False,
) -> dict:
    """执行外键回填。

    Args:
        db_path: SQLite 数据库路径
        bindata_dir: BinData JSON 目录
        logger: 日志记录器
        dry_run: True 时仅打印统计不写入 DB
        skip_backup: True 时跳过自动备份 (dry-run 自动跳过)

    Returns:
        统计字典
    """
    start_time = time.time()
    stats: dict[str, Any] = {'dry_run': dry_run}

    # === 阶段 1: 加载 BinData 数据与构建映射 ===
    logger.info('━' * 50)
    logger.info('阶段 1: 加载 BinData 数据与构建映射')
    logger.info('━' * 50)
    petbase_mapping = load_petbase_mapping(bindata_dir, logger)
    stats['petbase_count'] = petbase_mapping['valid_petbase_count']

    # === 阶段 2: 校验数据库存在 ===
    if not os.path.exists(db_path):
        logger.error(f'数据库不存在: {db_path}')
        sys.exit(1)

    # === 阶段 3: 读取 DB 现有映射 (dry-run 也需要) ===
    logger.info('━' * 50)
    logger.info('阶段 2: 读取 DB 现有映射数据')
    logger.info('━' * 50)
    conn = sqlite3.connect(db_path)
    db_form_uid_map = load_db_form_uid_map(conn)
    db_skill_id_map = load_db_skill_id_map(conn)
    logger.info(f'  pet_forms → form_uid 映射: {len(db_form_uid_map)} 条')
    logger.info(f'  skills → skill_uid 映射: {len(db_skill_id_map)} 条')

    # === dry-run 模式: 仅预览, 不备份不写入 ===
    if dry_run:
        logger.info('━' * 50)
        logger.info('[DRY-RUN] 预览模式: 仅统计, 不写入 DB, 不备份')
        logger.info('━' * 50)

        # 执行所有步骤但不写入 (dry_run=True)
        stats['step1'] = backfill_pet_forms_game_pet_id(
            conn, petbase_mapping, db_form_uid_map, logger, dry_run=True
        )
        stats['step2'] = backfill_game_pet_id_maps(
            conn, petbase_mapping, db_form_uid_map, logger, dry_run=True
        )
        stats['step3'] = backfill_game_skill_id_maps(
            conn, logger, dry_run=True
        )
        stats['step4'] = backfill_pet_forms_evolves_from_uid(
            conn, bindata_dir, petbase_mapping, db_form_uid_map, logger, dry_run=True
        )
        stats['step5'] = backfill_pet_form_skills(
            conn, bindata_dir, petbase_mapping, db_form_uid_map,
            db_skill_id_map, logger, dry_run=True
        )

        elapsed = time.time() - start_time
        logger.info('━' * 50)
        logger.info(f'[DRY-RUN] 预览完成, 耗时 {elapsed:.1f}s')
        logger.info('━' * 50)
        stats['elapsed'] = elapsed
        conn.close()
        return stats

    # === 阶段 4: 自动备份 ===
    if not skip_backup:
        logger.info('━' * 50)
        logger.info('阶段 3: 自动备份数据库')
        logger.info('━' * 50)
        backup_path = backup_db(db_path, logger, max_keep=5, dry_run=False)
        if backup_path is None:
            logger.warning('自动备份失败, 继续执行 (建议手动备份后再运行)')
        else:
            logger.info(
                f'恢复方法: python tools/restore_db.py --backup {os.path.basename(backup_path)}'
            )
    else:
        logger.warning('已启用 --skip-backup, 不会自动备份数据库')

    # === 阶段 5: 单事务执行 5 个回填步骤 ===
    logger.info('━' * 50)
    logger.info('阶段 4: 执行外键回填 (单事务)')
    logger.info('━' * 50)
    try:
        conn.execute('BEGIN')

        # 步骤 1: 回填 pet_forms.game_pet_id
        stats['step1'] = backfill_pet_forms_game_pet_id(
            conn, petbase_mapping, db_form_uid_map, logger, dry_run=False
        )

        # 步骤 2: 回填 game_pet_id_maps
        stats['step2'] = backfill_game_pet_id_maps(
            conn, petbase_mapping, db_form_uid_map, logger, dry_run=False
        )

        # 步骤 3: 回填 game_skill_id_maps
        stats['step3'] = backfill_game_skill_id_maps(
            conn, logger, dry_run=False
        )

        # 步骤 4: 回填 pet_forms.evolves_from_uid
        stats['step4'] = backfill_pet_forms_evolves_from_uid(
            conn, bindata_dir, petbase_mapping, db_form_uid_map, logger, dry_run=False
        )

        # 步骤 5: 回填 pet_form_skills
        stats['step5'] = backfill_pet_form_skills(
            conn, bindata_dir, petbase_mapping, db_form_uid_map,
            db_skill_id_map, logger, dry_run=False
        )

        conn.commit()
        logger.info('事务已提交 (COMMIT)')
    except Exception as e:
        conn.execute('ROLLBACK')
        logger.error(f'回填失败, 事务已回滚 (ROLLBACK): {e}')
        logger.exception('异常详情:')
        conn.close()
        sys.exit(1)

    # === 阶段 6: 回填后验证统计 ===
    print_verification_stats(conn, logger)
    conn.close()

    elapsed = time.time() - start_time
    logger.info(f'总耗时: {elapsed:.1f}s')
    logger.info('━' * 50)
    stats['elapsed'] = elapsed
    return stats


def main():
    parser = argparse.ArgumentParser(
        description='T3.4 阶段外键回填: 基于 BinData 回填 pet_forms/pet_form_skills/'
                    'game_pet_id_maps/game_skill_id_maps 的外键字段',
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.add_argument('--dry-run', action='store_true',
                        help='预览模式: 仅打印统计, 不写入 DB, 不备份')
    parser.add_argument('--db', default=DEFAULT_DB,
                        help=f'SQLite 数据库路径 (默认: {DEFAULT_DB})')
    parser.add_argument('--bindata', default=str(DEFAULT_BINDATA),
                        help=f'BinData 目录 (默认: {DEFAULT_BINDATA})')
    parser.add_argument('--skip-backup', action='store_true',
                        help='跳过自动备份 (危险, 不建议使用)')
    parser.add_argument('-v', '--verbose', action='store_true',
                        help='DEBUG 级别日志')
    args = parser.parse_args()

    logger = setup_logging(args.verbose)

    logger.info('=' * 60)
    logger.info(f'外键回填任务启动 {datetime.now().isoformat(timespec="seconds")}')
    logger.info(f'数据库: {args.db}')
    logger.info(f'BinData 目录: {args.bindata}')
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
    required_files = [
        'PETBASE_CONF.json',
        'PET_EVOLUTION_CONF.json',
        'LEVEL_SKILL_CONF.json',
    ]
    for fname in required_files:
        if not (bindata_dir / fname).exists():
            logger.error(f'BinData 文件不存在: {bindata_dir / fname}')
            sys.exit(1)

    run_backfill(
        db_path=args.db,
        bindata_dir=bindata_dir,
        logger=logger,
        dry_run=args.dry_run,
        skip_backup=args.skip_backup,
    )

    logger.info('=' * 60)


if __name__ == '__main__':
    main()
