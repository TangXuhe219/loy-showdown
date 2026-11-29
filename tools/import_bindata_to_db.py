#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
import_bindata_to_db.py
从 pak-public-kit 数据提取的 BinData JSON 导入数据到种子数据库。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
工作流（两阶段）
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

阶段 1: Dry-run 差异分析（不写入 DB）
  python tools/import_bindata_to_db.py --dry-run
  输出: reports/bindata_diff_{ts}.md + reports/confirm_checklist.yaml

阶段 2: 人工审阅后按确认清单写入 DB（单事务）
  python tools/import_bindata_to_db.py --confirm reports/confirm_checklist.yaml

字段合并策略（三类）:
  A 类（数据提取覆盖）: 种族值/技能详情/特性 ID 等核心字段
  B 类（保留 DB 现值）: 图标路径/bwiki_link 等手动修正字段
  C 类（红线字段，变更需人工确认）:
    - 三字段身份红线: pokedex_no/pet_name/form_name
    - 属性红线: primary_type/secondary_type（BinData 属性数据存疑，变更需人工复核）

安全保证:
  - 单事务写入（BEGIN/COMMIT/ROLLBACK），异常自动回滚
  - 红线字段变更仅在 confirm_checklist.yaml 中 confirmed: true 时才写入
  - 手动修正字段保留不动
  - 数据一致时跳过 UPDATE

依赖: 仅 Python 标准库 + sqlite3 + PyYAML（可选，缺失时用简单解析）

文档: temp_references/docs/数据包维护发布流程_重构方案.md 第 3.3 节
字段映射: temp_references/docs/pak-public-kit游戏数据数据提取操作流程.md 第 5·补章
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

# 文本规范化共享模块（2026-07-27 新增）：
# 数据提取数据存在零宽字符污染（pokedex_no=370 '霹雳迪迪'）和拉丁罗马数字
# （pokedex_no=146 '权杖-V' 应为 '权杖-Ⅴ'），导入时统一规范化避免
# 形成重复记录。详见 tools/text_normalizer.py 文档。
from text_normalizer import normalize_pet_name, normalize_text

# ══════════════════════════════════════════════════════════════
# 路径常量
# ══════════════════════════════════════════════════════════════

_PROJECT_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_BINDATA = _PROJECT_ROOT / 'temp_references' / 'github_references' / 'pak-public-kit' / 'output' / 'data' / 'BinData'
DEFAULT_DB = _PROJECT_ROOT / '.dev_data' / 'loy_showdown.sqlite'
DEFAULT_REPORT_DIR = _PROJECT_ROOT / 'tools' / 'reports'

# ══════════════════════════════════════════════════════════════
# 属性数字 → RocoType 映射表
# ══════════════════════════════════════════════════════════════

# 技能属性（SKILL_CONF.skill_dam_type）映射
# 已验证：dam_type=4=火(火焰冲锋), 5=水(甩水), 6=光(闪光), 3=草(种子弹)
# 决策（2026-07-16）：
#   编号 1/7/21 不是真正的 18 属性之一，映射为 None（NULL）与 'normal' 区分：
#     1 = 通用/被动（476 条，如"水系友善"/"GM被动"等无属性被动技能）
#     7 = 愿力系（3 条，游戏特殊机制，项目不新增 ElementType.yuanli）
#     21 = 通用/状态（59 条，如"聚能"/"积蓄"等无属性状态技能）
#   Flutter 端 ElementType.byName(null) 兜底为 normal，UI 不受影响，数据层面区分清晰。
#   编号 2 = 真正的普通系，映射为 'normal'。
SKILL_DAM_TYPE_MAP = {
    1: None,        # 通用/被动（无属性被动技能，非普通系）
    2: 'normal',    # 普通（真正的普通系）
    3: 'grass',     # 草
    4: 'fire',      # 火
    5: 'water',     # 水
    6: 'light',     # 光
    7: None,        # 愿力系（特殊机制，非普通系）
    8: 'ground',    # 地
    9: 'ice',       # 冰
    10: 'dragon',   # 龙
    11: 'electric', # 电
    12: 'poison',   # 毒
    13: 'bug',      # 虫
    14: 'fighting', # 武
    15: 'flying',   # 翼
    16: 'cute',     # 萌
    17: 'ghost',    # 幽
    18: 'dark',     # 恶
    19: 'machine',  # 机械
    20: 'phantom',  # 幻
    21: None,       # 通用/状态（无属性状态技能，非普通系）
}

# 精灵属性（PETBASE_CONF.unit_type）映射
# 2026-07-16 审计修正：以 DB 现有值为标准，反查 BinData unit_type → DB primary_type
#   分布 100% 一致性验证，修正了 4 处映射错误（2↔3 反转、12=poison 非 fighting、15=flying 非 ice）
# 注意：unit_type 编号与 skill_dam_type 不一致（独立的两套编号体系）
UNIT_TYPE_MAP = {
    0: 'normal',    # 占位符（随机精灵 id=10000），脚本会过滤 pokedex_no=None
    1: 'normal',    # 占位符（随机精灵 id=10001），脚本会过滤
    2: 'normal',    # 普通（鸭吉吉 44 条 100% 验证）
    3: 'grass',     # 草（喵喵/魔力猫/蹦蹦种子 56 条 100% 验证）
    4: 'fire',      # 火（火花 32 条 96% 验证）
    5: 'water',     # 水（水蓝蓝 50 条 98% 验证）
    6: 'light',     # 光（迪莫 28 条 100% 验证）
    7: 'normal',    # 愿力系占位符（随机精灵 id=10007），脚本会过滤
    8: 'ground',    # 地（阿米亚特 45 条 100% 验证）
    9: 'ice',       # 冰（34 条 100% 验证）
    10: 'dragon',   # 龙（8 条 100% 验证）
    11: 'electric', # 电（22 条 100% 验证）
    12: 'poison',   # 毒（蹦蹦种子副属性 14 条 100% 验证，原误为 fighting）
    13: 'bug',      # 虫（铠甲虫 27 条 100% 验证）
    14: 'fighting', # 武（23 条 100% 验证）
    15: 'flying',   # 翼（风铃鲨 39 条 100% 验证，原误为 ice）
    16: 'cute',     # 萌（蒲公英娃娃 13 条 100% 验证）
    17: 'ghost',    # 幽（24 条 100% 验证）
    18: 'dark',     # 恶（恶魔狼 19 条 100% 验证）
    19: 'machine',  # 机械（21 条 100% 验证）
    20: 'phantom',  # 幻（绿草精灵 11 条 100% 验证）
    21: 'normal',   # 占位符（随机精灵 id=10021），脚本会过滤
    22: 'normal',   # 占位符（随机精灵 id=10022），脚本会过滤
}

# 技能分类映射（SKILL_CONF.skill_feature + skill_dam_type → category/usage）
# skill_feature: -1/1=被动, 2=赋予效果, 3=状态/应对, 4=主动攻击
# 注意：skill_dam_type=2 时，skill_feature=4 的技能是"受伤/虚弱"等状态，不是攻击
def map_skill_category(skill_feature, skill_dam_type, desc):
    """将 BinData 技能分类映射到 DB category + usage。

    返回: (category, usage) 元组
      category: physical/magical/defense/status
      usage: active/passive
    """
    # 被动技能
    if skill_feature in (-1, 1):
        return ('status', 'passive')
    # 状态/应对技能
    if skill_feature == 3:
        # 防御类（减伤）
        if any(kw in desc for kw in ['减伤', '防御', '守护']):
            return ('defense', 'active')
        # 攻击类（描述含造成物伤/造成魔伤，应对状态触发的攻击技能）
        # 修复（2026-07-29）：原逻辑未检查攻击关键词，导致羽化加速/撕咬/坍缩/
        # 四维降解/多维击打等"应对状态触发的攻击技能"被误判为 status，
        # 产生脏数据（见 fix_skill_category_v2.py + import_bindata_v37.py 同名函数）
        if '物伤' in desc or '物理伤害' in desc:
            return ('physical', 'active')
        if '魔伤' in desc or '魔法伤害' in desc:
            return ('magical', 'active')
        return ('status', 'active')
    # 主动攻击技能
    if skill_feature == 4:
        # skill_dam_type=2 的 feature=4 是"受伤/虚弱"等负面状态，归为 status
        if skill_dam_type == 2:
            return ('status', 'active')
        # 从描述判断物理/魔法
        if '物伤' in desc or '物理伤害' in desc:
            return ('physical', 'active')
        if '魔伤' in desc or '魔法伤害' in desc:
            return ('magical', 'active')
        # 默认归 physical（需 dry-run 人工确认）
        return ('physical', 'active')
    # 其他情况
    return ('status', 'active')


# ══════════════════════════════════════════════════════════════
# 字段策略常量
# ══════════════════════════════════════════════════════════════

# pet_forms 表：A 类（数据提取覆盖）字段
# 注意：primaryType/secondaryType 不在 A 类，已提升为红线字段（见 PET_FORMS_REDLINE）
PET_FORMS_OVERWRITE = {
    'hp', 'attack', 'magicAttack', 'defense', 'magicDefense', 'speed',
    'description',
    'evolutionStage', 'traitId',
    'heightMin', 'heightMax', 'weightMin', 'weightMax',
}

# pet_forms 表：C 类（红线字段，变更需人工确认）
# 决策（2026-07-16）：
#   - 三字段身份红线：pokedexNo/petName/formName，变更意味着精灵身份改变
#   - 属性红线：primaryType/secondaryType，BinData 属性数据存疑（如绿草精灵被标为 normal），
#     一旦属性有变动则质疑数据真实性，默认不写入，需人工复核 confirm_checklist.yaml
PET_FORMS_REDLINE = {
    'pokedexNo', 'petName', 'formName',          # 三字段身份红线
    'primaryType', 'secondaryType',              # 属性红线
}

# pet_forms 表：B 类（保留 DB 现值，不覆盖）
# 除 A/C 类外的所有字段都保留
PET_FORMS_PRESERVE = {
    'id', 'packetFormId', 'formUid', 'semanticFormId', 'obtainable',
    'formType', 'familyId', 'evolvesFromId',
    'traitName', 'traitDescription', 'traitIconId',
    'hasShiny', 'spriteUrl', 'shinySpriteUrl', 'iconUrl',
}

# skills 表：A 类（数据提取覆盖）字段
SKILLS_OVERWRITE = {
    'type', 'category', 'usage', 'costBase',
    'powerValue', 'priority', 'description',
}

# skills 表：C 类（红线，名称变更需确认）
SKILLS_REDLINE = {'name'}

# skills 表：B 类（保留 DB 现值）
SKILLS_PRESERVE = {
    'id', 'powerType', 'powerDescription', 'defenseDamageReduction',
    'counterType', 'counterDamageMultiplier', 'counterPowerBonus',
    'counterHitMultiplier', 'counterHitOverride', 'maxHits',
    'costTurnReduction', 'hasEffects', 'transmission', 'hasBurst',
    'isCombo', 'isInterrupt', 'isChargeSkill', 'isCommon', 'qiaoBianScope',
}


# ══════════════════════════════════════════════════════════════
# 日志配置
# ══════════════════════════════════════════════════════════════

def setup_logging(verbose=False):
    logger = logging.getLogger('import_bindata')
    logger.setLevel(logging.DEBUG if verbose else logging.INFO)
    logger.handlers.clear()
    fmt = logging.Formatter('%(asctime)s [%(levelname)s] %(message)s', datefmt='%H:%M:%S')
    sh = logging.StreamHandler(sys.stdout)
    sh.setLevel(logging.DEBUG if verbose else logging.INFO)
    sh.setFormatter(fmt)
    logger.addHandler(sh)
    return logger


# ══════════════════════════════════════════════════════════════
# BinData 读取
# ══════════════════════════════════════════════════════════════

def load_bindata_table(bindata_dir, filename):
    """加载 BinData JSON 表，返回 {id: row} 字典。"""
    path = Path(bindata_dir) / filename
    if not path.exists():
        return {}
    with open(path, encoding='utf-8') as fp:
        data = json.load(fp)
    rows = data.get('RocoDataRows', data) if isinstance(data, dict) else data
    return rows if isinstance(rows, dict) else {}


def load_bindata_pets(bindata_dir):
    """从 PETBASE_CONF + PET_EVOLUTION_CONF 构建精灵数据。

    返回: {petbase_id: {字段映射后的 DB 数据}}
    """
    petbase = load_bindata_table(bindata_dir, 'PETBASE_CONF.json')
    evolution = load_bindata_table(bindata_dir, 'PET_EVOLUTION_CONF.json')

    pets = {}
    unmapped_types = set()

    for pid, pdata in petbase.items():
        try:
            # 属性映射
            unit_types = pdata.get('unit_type', [])
            primary_type = None
            secondary_type = None
            for i, ut in enumerate(unit_types):
                mapped = UNIT_TYPE_MAP.get(ut)
                if mapped is None:
                    unmapped_types.add(ut)
                elif i == 0:
                    primary_type = mapped
                elif i == 1:
                    secondary_type = mapped

            # 进化链查找
            evo_stage = pdata.get('stage')
            evo_chain_id = None
            evo_ids = pdata.get('pet_evolution_id', [])
            if evo_ids:
                evo_chain_id = evo_ids[0]

            pet = {
                'petbase_id': int(pid),
                'pokedexNo': pdata.get('pictorial_book_id'),
                # 精灵名称规范化（2026-07-27 新增）：
                # 数据提取数据存在字符污染（如 pokedex_no=146 '权杖-V' 含 Latin V，
                # pokedex_no=370 '霹雳迪迪' 含零宽字符），导入时规范化避免
                # 与手工核对的正确版本形成重复记录。
                # normalize_pet_name 处理：零宽字符去除 + 拉丁罗马数字 → Unicode。
                'petName': normalize_pet_name(pdata.get('name', '')),
                # 提取 form 字段（2026-07-16 修复）：
                # BinData 的 PETBASE_CONF.form 存储形态名（如"蓬松的样子"/"紧实的样子"），
                # 空 字符串表示默认形态（如"迪莫"/"喵喵"等无形态变体）。
                # 与 DB 的 pet_forms.form_name 对应：空字符串 → NULL，非空 → 形态名。
                # 形态名同样做零宽字符规范化（normalize_text），避免描述性文本污染。
                'formName': normalize_text(pdata.get('form', '')) or None,
                'primaryType': primary_type or 'normal',
                'secondaryType': secondary_type,
                # 描述字段去除零宽字符（不转罗马数字，描述文本中的 V/X 可能是正常英文）
                'description': normalize_text(pdata.get('description', '')),
                'hp': pdata.get('hp_max_race', 0),
                'attack': pdata.get('phy_attack_race', 0),
                'magicAttack': pdata.get('spe_attack_race', 0),
                'defense': pdata.get('phy_defence_race', 0),
                'magicDefense': pdata.get('spe_defence_race', 0),
                'speed': pdata.get('speed_race', 0),
                'evolutionStage': evo_stage,
                'traitId': pdata.get('pet_feature'),
                'heightMin': pdata.get('height_low'),
                'heightMax': pdata.get('height_high'),
                'weightMin': pdata.get('weight_low'),
                'weightMax': pdata.get('weight_high'),
                'evo_chain_id': evo_chain_id,
            }
            pets[int(pid)] = pet
        except (ValueError, TypeError) as e:
            logging.debug(f'跳过 PETBASE_CONF[{pid}]: {e}')

    # 从进化链补充 evolutionStage 和 evolvesFromId
    for eid, edata in evolution.items():
        chain = edata.get('evolution_chain', [])
        for i, stage in enumerate(chain):
            pbid = stage.get('petbase_id')
            if pbid in pets:
                pets[pbid]['evolutionStage'] = stage.get('stage', pets[pbid]['evolutionStage'])
                # evolvesFromId 在 DB 写入时按名称匹配前序形态

    return pets, unmapped_types


def load_bindata_skills(bindata_dir):
    """从 SKILL_CONF 构建技能数据。

    返回: {skill_id: {字段映射后的 DB 数据}}
    """
    skill_conf = load_bindata_table(bindata_dir, 'SKILL_CONF.json')
    skills = {}
    unmapped_dam_types = set()

    for sid, sdata in skill_conf.items():
        try:
            # 属性映射
            # 注意：SKILL_DAM_TYPE_MAP 中 1/7/21 显式映射为 None（无属性），
            #   需与"编号不在映射表中"区分开。
            dam_type = sdata.get('skill_dam_type', 0)
            if dam_type not in SKILL_DAM_TYPE_MAP:
                unmapped_dam_types.add(dam_type)
                skill_type = 'normal'  # 兜底
            else:
                skill_type = SKILL_DAM_TYPE_MAP[dam_type]  # 可能是 None（无属性）或字符串

            # 能耗和威力（数组取首元素）
            energy_cost = sdata.get('energy_cost', [0])
            cost_base = energy_cost[0] if isinstance(energy_cost, list) and energy_cost else (energy_cost if isinstance(energy_cost, int) else 0)

            dam_para = sdata.get('dam_para', [0])
            power_value = dam_para[0] if isinstance(dam_para, list) and dam_para else (dam_para if isinstance(dam_para, int) else 0)
            if power_value == 0:
                power_value = None  # 0 = 无威力

            # 分类映射
            skill_feature = sdata.get('skill_feature', 0)
            desc = sdata.get('desc', '')
            category, usage = map_skill_category(skill_feature, dam_type, desc)

            skill = {
                'skill_id': int(sid),
                # 技能名称规范化（2026-07-27 新增）：
                # 与精灵名称同理，避免数据提取数据中的字符污染导致重复记录。
                'name': normalize_pet_name(sdata.get('name', '')),
                'type': skill_type,
                'category': category,
                'usage': usage,
                'costBase': cost_base,
                'powerValue': power_value,
                'priority': sdata.get('skill_priority', 0),
                # 描述字段去除零宽字符（不转罗马数字，保留描述中的英文 V/X）
                'description': normalize_text(desc),
            }
            skills[int(sid)] = skill
        except (ValueError, TypeError) as e:
            logging.debug(f'跳过 SKILL_CONF[{sid}]: {e}')

    return skills, unmapped_dam_types


# ══════════════════════════════════════════════════════════════
# DB 读取
# ══════════════════════════════════════════════════════════════

def load_db_pets(conn):
    """读取 pet_forms 表，返回 {(pokedex_no, pet_name, form_name): row_dict}。

    使用 (pokedex_no, pet_name, form_name) 作为匹配键，
    因为 BinData 中的 pictorial_book_id + name 对应这三个字段。
    """
    cursor = conn.execute('''
        SELECT id, pokedex_no, pet_name, form_name, primary_type, secondary_type,
               description, hp, attack, magic_attack, defense, magic_defense, speed,
               evolution_stage, trait_id, height_min, height_max, weight_min, weight_max
        FROM pet_forms
    ''')
    pets = {}
    for row in cursor.fetchall():
        row_dict = {
            'id': row[0], 'pokedexNo': row[1], 'petName': row[2], 'formName': row[3],
            'primaryType': row[4], 'secondaryType': row[5], 'description': row[6],
            'hp': row[7], 'attack': row[8], 'magicAttack': row[9],
            'defense': row[10], 'magicDefense': row[11], 'speed': row[12],
            'evolutionStage': row[13], 'traitId': row[14],
            'heightMin': row[15], 'heightMax': row[16],
            'weightMin': row[17], 'weightMax': row[18],
        }
        # 匹配键：(pokedex_no, pet_name, form_name)，form_name 为 None 时用空串
        form_name = row_dict['formName'] or ''
        key = (row_dict['pokedexNo'], row_dict['petName'], form_name)
        pets[key] = row_dict
    return pets


def load_db_skills(conn):
    """读取 skills 表，返回 {name: row_dict} 和 {game_skill_id: row_dict}。

    返回: (skills_by_name, skills_by_gid)
      skills_by_name: {name: row_dict}（同名取最后一条，用于 name 回退匹配）
      skills_by_gid:  {game_skill_id: row_dict}（game_skill_id 非空时，用于精确匹配）
    """
    cursor = conn.execute('''
        SELECT id, name, type, category, usage, cost_base, power_value, priority, description, game_skill_id
        FROM skills
    ''')
    skills_by_name = {}
    skills_by_gid = {}
    for row in cursor.fetchall():
        d = {
            'id': row[0], 'name': row[1], 'type': row[2], 'category': row[3],
            'usage': row[4], 'costBase': row[5], 'powerValue': row[6],
            'priority': row[7], 'description': row[8], 'gameSkillId': row[9],
        }
        skills_by_name[row[1]] = d
        if row[9] is not None and row[9] != '':
            skills_by_gid[str(row[9])] = d
    return skills_by_name, skills_by_gid


# ══════════════════════════════════════════════════════════════
# 差异对比
# ══════════════════════════════════════════════════════════════

def diff_pets(bindata_pets, db_pets):
    """对比精灵数据差异。

    匹配策略：按 (pokedex_no, pet_name, form_name) 匹配。
    返回: {
        'new': [新增精灵],
        'modified': [{'key, db_row, bindata_row, changes: {field: (old, new)}}],
        'redline': [{'key, field, old_value, new_value}],
    }
    """
    result = {'new': [], 'modified': [], 'redline': []}

    # 构建 BinData 精灵的匹配键
    bindata_by_key = {}
    for pid, bpet in bindata_pets.items():
        pokedex = bpet.get('pokedexNo')
        name = bpet.get('petName', '')
        if pokedex is None or not name:
            continue
        form_name = bpet.get('formName') or ''
        key = (pokedex, name, form_name)
        bindata_by_key[key] = bpet

    # 检测新增和修改
    for key, bpet in bindata_by_key.items():
        if key not in db_pets:
            result['new'].append({'key': key, 'bindata': bpet})
            continue

        db_pet = db_pets[key]
        changes = {}
        redline_changes = {}

        # 对比 A 类（覆盖）字段
        for field in PET_FORMS_OVERWRITE:
            old_val = db_pet.get(field)
            new_val = bpet.get(field)
            if old_val != new_val and new_val is not None:
                changes[field] = (old_val, new_val)

        # 对比 C 类（红线）字段
        for field in PET_FORMS_REDLINE:
            old_val = db_pet.get(field)
            new_val = bpet.get(field)
            if old_val != new_val and new_val is not None:
                redline_changes[field] = (old_val, new_val)

        if changes:
            result['modified'].append({
                'key': key, 'db_row': db_pet, 'bindata': bpet, 'changes': changes,
            })
        if redline_changes:
            for field, (old, new) in redline_changes.items():
                result['redline'].append({
                    'key': key, 'field': field, 'old_value': old, 'new_value': new,
                    'db_row': db_pet, 'bindata': bpet,
                })

    return result


# 未匹配门槛：评分 ≥ 此值视为未匹配（usage+category 都不一致）
# 决策（2026-07-16）：DB 技能与 BinData 同名技能若评分达到此阈值，
#   说明两者在"是否主动/被动"和"攻击/状态分类"两个根本维度上都不同，
#   视为非同一技能，DB 保持不变，BinData 对应版本作为新增入库。
SKILL_MATCH_THRESHOLD = 20


def _skill_match_score(db_skill, bskill):
    """计算 DB 技能与 BinData 技能的综合匹配评分（越低越相似）。

    多条件约束逐项累加罚分（2026-07-16 二次改进，替换原 _skill_match_priority）：
      - usage 不一致（主动 active vs 被动 passive）: +10  （根本差异）
      - category 不一致（physical/magical/status/defense）: +10  （根本差异）
      - costBase 不一致: +5  （能耗一致是强匹配信号）
      - powerValue 不一致: +5  （威力一致是强匹配信号，None vs 数值也算不一致）

    评分阈值 SKILL_MATCH_THRESHOLD=20：
      评分 ≥ 20（即 usage 和 category 都不一致）视为未匹配。
        例：DB(physical,cost=4,power=95) vs BinData(passive,cost=0)
            = 10(usage) + 10(category) + 5(cost) + 5(power) = 30 ≥ 20 → 未匹配
      评分 < 20 时至少有一个根本维度一致，视为可匹配。

    同分处理：在 diff_skills 中通过 (score, skill_id) 元组排序，同分取 skill_id 较小者
    （偏向旧版本，因为小 skill_id 通常是基础版本）。

    注意：描述相似度第一版不纳入评分（文本差异大，简单字符串相似度不可靠）。
    """
    score = 0
    # usage 不一致（主动 vs 被动是根本差异）：+10
    if db_skill.get('usage') != bskill.get('usage'):
        score += 10
    # category 不一致（攻击/状态分类是根本差异）：+10
    if db_skill.get('category') != bskill.get('category'):
        score += 10
    # costBase 不一致（能耗是强信号）：+5
    if db_skill.get('costBase') != bskill.get('costBase'):
        score += 5
    # powerValue 不一致（威力是强信号，None vs 数值也算不一致）：+5
    if db_skill.get('powerValue') != bskill.get('powerValue'):
        score += 5
    return score


def diff_skills(bindata_skills, db_skills_by_name, db_skills_by_gid):
    """对比技能数据差异。

    匹配策略（2026-07-16 二次改进，多条件约束多轮检查）：
      Round 1: game_skill_id 精确匹配（DB 的 game_skill_id 非空时）
      Round 2: name 匹配 + 综合评分（_skill_match_score 逐项比较 usage/category/costBase/powerValue）
        - 评分最低的版本为最佳匹配
        - 同分时按 skill_id 升序取（偏向旧版本）
        - 评分 ≥ SKILL_MATCH_THRESHOLD(20) 视为未匹配：
            DB 保持不变（不写入修改），BinData 该版本留给 Round 3 作为新增
            并记录到 result['unmatched'] 供人工确认
      Round 3: 未匹配的 BinData 技能 → 新增

    返回: {
        'new': [新增技能],
        'modified': [{'name, db_row, bindata_row, changes}],
        'redline': [{'name, field, old_value, new_value}],
        'unmatched': [{'name, db_row, best_bindata, best_score, reason}],
    }
    """
    result = {'new': [], 'modified': [], 'redline': [], 'unmatched': []}

    # 构建 BinData 的 name → [skill1, skill2, ...] 索引（同名列表）
    bindata_by_name = {}
    for sid, bskill in bindata_skills.items():
        name = bskill.get('name', '')
        if not name:
            continue
        bindata_by_name.setdefault(name, []).append(bskill)

    # 记录已被匹配的 DB 技能 id 和 BinData skill_id（避免重复匹配）
    matched_db_ids = set()
    matched_bindata_sids = set()

    # Round 1: game_skill_id 精确匹配
    for gid, db_skill in db_skills_by_gid.items():
        bskill = bindata_skills.get(int(gid)) if gid.isdigit() else None
        if bskill and bskill['skill_id'] not in matched_bindata_sids:
            matched_db_ids.add(db_skill['id'])
            matched_bindata_sids.add(bskill['skill_id'])
            _diff_one_skill(db_skill, bskill, result)
    logging.info(f'  Round 1 game_skill_id 精确匹配: {len(matched_db_ids)} 条')

    # Round 2: name 匹配 + 综合评分
    name_matched_count = 0
    for name, db_skill in db_skills_by_name.items():
        if db_skill['id'] in matched_db_ids:
            continue  # 已被 game_skill_id 匹配
        candidates = bindata_by_name.get(name, [])
        # 过滤已被匹配的 BinData 技能
        available = [c for c in candidates if c['skill_id'] not in matched_bindata_sids]
        if not available:
            continue  # DB 中有但 BinData 中同名的都被匹配完了，跳过
        # 综合评分，选最低分；同分按 skill_id 升序取（偏向旧版本）
        best = min(available, key=lambda b: (_skill_match_score(db_skill, b), b['skill_id']))
        best_score = _skill_match_score(db_skill, best)

        # 门槛判断：评分 ≥ 阈值视为未匹配
        if best_score >= SKILL_MATCH_THRESHOLD:
            result['unmatched'].append({
                'name': name,
                'db_row': db_skill,
                'best_bindata': best,
                'best_score': best_score,
                'reason': f'最佳匹配评分 {best_score} ≥ 阈值 {SKILL_MATCH_THRESHOLD}'
                          f'（usage+category 都不一致，视为非同一技能）',
            })
            logging.debug(f'  未匹配: {name} (DB id={db_skill["id"]}, 评分={best_score})')
            continue  # DB 保持不变，BinData 该版本留给 Round 3 作为新增

        matched_db_ids.add(db_skill['id'])
        matched_bindata_sids.add(best['skill_id'])
        _diff_one_skill(db_skill, best, result)
        name_matched_count += 1
    logging.info(f'  Round 2 name 匹配: {name_matched_count} 条，'
                 f'未匹配 {len(result["unmatched"])} 条（门槛={SKILL_MATCH_THRESHOLD}）')

    # Round 3: 未匹配的 BinData 技能 → 新增
    for sid, bskill in bindata_skills.items():
        if sid not in matched_bindata_sids and bskill.get('name'):
            result['new'].append({'bindata': bskill})

    return result


def _diff_one_skill(db_skill, bskill, result):
    """对比单个已匹配的技能对，将变更写入 result。"""
    name = bskill.get('name', '')
    changes = {}

    for field in SKILLS_OVERWRITE:
        if field not in bskill:
            continue  # BinData 没有这个字段，跳过
        old_val = db_skill.get(field)
        new_val = bskill[field]
        # 注意：type=None（无属性）和 powerValue=None（无威力）都是合法值，需要写入
        if old_val != new_val:
            changes[field] = (old_val, new_val)

    # 回填 game_skill_id（DB 中为空时）
    db_gid = db_skill.get('gameSkillId')
    bd_sid = bskill.get('skill_id')
    if (db_gid is None or db_gid == '') and bd_sid is not None:
        changes['gameSkillId'] = (db_gid, bd_sid)

    # 技能名变更（红线）
    old_name = db_skill.get('name')
    new_name = bskill.get('name')
    if old_name != new_name:
        result['redline'].append({
            'name': name, 'field': 'name',
            'old_value': old_name, 'new_value': new_name,
        })

    if changes:
        result['modified'].append({
            'name': name, 'db_row': db_skill, 'bindata': bskill, 'changes': changes,
        })


# ══════════════════════════════════════════════════════════════
# 报告生成
# ══════════════════════════════════════════════════════════════

def generate_diff_report(pets_diff, skills_diff, unmapped_types, unmapped_dam_types,
                         bindata_version, db_version, report_path):
    """生成 Markdown 差异报告。"""
    lines = []
    lines.append('# 数据提取数据差异报告\n')
    lines.append(f'- 生成时间：{datetime.now().strftime("%Y-%m-%d %H:%M:%S")}')
    lines.append(f'- BinData 版本：{bindata_version}')
    lines.append(f'- 当前 DB 版本：{db_version or "未知"}')
    lines.append('')

    # 摘要
    lines.append('## 摘要\n')
    lines.append('| 类别 | 新增 | 修改 | 未匹配 | 红线变更 |')
    lines.append('|---|---|---|---|---|')
    lines.append(f'| pet_forms | {len(pets_diff["new"])} | {len(pets_diff["modified"])} | - | {len(pets_diff["redline"])} |')
    lines.append(f'| skills | {len(skills_diff["new"])} | {len(skills_diff["modified"])} | {len(skills_diff.get("unmatched", []))} | {len(skills_diff["redline"])} |')
    lines.append('')

    # 红线变更（三字段身份红线 + 属性红线）
    if pets_diff['redline']:
        lines.append('## [RED-LINE] 红线变更（需人工复核）\n')
        lines.append('> 三字段身份红线（pokedexNo/petName/formName）+ 属性红线（primaryType/secondaryType）\n')
        lines.append('> 属性红线：BinData 属性数据存疑，变更默认不写入，需人工复核 confirm_checklist.yaml\n')
        lines.append('### pet_forms 红线变更\n')
        lines.append('| pokedex_no | pet_name | form_name | 变更字段 | 旧值 | 新值 |')
        lines.append('|---|---|---|---|---|---|')
        for item in pets_diff['redline']:
            key = item['key']
            lines.append(f'| {key[0]} | {key[1]} | {key[2] or "默认"} | {item["field"]} | {item["old_value"]} | {item["new_value"]} |')
        lines.append('')

    if skills_diff['redline']:
        lines.append('### skills 红线变更（技能名变更）\n')
        lines.append('| 旧名称 | 新名称 |')
        lines.append('|---|---|')
        for item in skills_diff['redline']:
            lines.append(f'| {item["old_value"]} | {item["new_value"]} |')
        lines.append('')

    # 精灵修改详情
    if pets_diff['modified']:
        lines.append(f'## pet_forms 修改详情（{len(pets_diff["modified"])} 项）\n')
        # 按变更字段分组统计
        field_stats = {}
        for item in pets_diff['modified']:
            for field in item['changes']:
                field_stats[field] = field_stats.get(field, 0) + 1
        lines.append('### 变更字段统计\n')
        lines.append('| 字段 | 变更数量 |')
        lines.append('|---|---|')
        for field, count in sorted(field_stats.items(), key=lambda x: -x[1]):
            lines.append(f'| {field} | {count} |')
        lines.append('')

        # 前 50 条明细
        lines.append('### 变更明细（前 50 条）\n')
        lines.append('| pokedex_no | pet_name | form_name | 字段 | 旧值 | 新值 |')
        lines.append('|---|---|---|---|---|---|')
        shown = 0
        for item in pets_diff['modified']:
            if shown >= 50:
                break
            key = item['key']
            for field, (old, new) in item['changes'].items():
                lines.append(f'| {key[0]} | {key[1]} | {key[2] or "默认"} | {field} | {old} | {new} |')
                shown += 1
                if shown >= 50:
                    break
        lines.append('')

    # 新增精灵
    if pets_diff['new']:
        lines.append(f'## 新增精灵（{len(pets_diff["new"])} 项）\n')
        lines.append('| pokedex_no | pet_name | 属性 | HP | 攻击 | 防御 | 速度 |')
        lines.append('|---|---|---|---|---|---|---|')
        for item in pets_diff['new'][:100]:
            b = item['bindata']
            types = b.get('primaryType', '')
            if b.get('secondaryType'):
                types += f'/{b["secondaryType"]}'
            lines.append(f'| {b.get("pokedexNo")} | {b.get("petName")} | {types} | {b.get("hp")} | {b.get("attack")} | {b.get("defense")} | {b.get("speed")} |')
        if len(pets_diff['new']) > 100:
            lines.append(f'\n...（共 {len(pets_diff["new"])} 项，仅显示前 100 项）')
        lines.append('')

    # 技能修改详情
    if skills_diff['modified']:
        lines.append(f'## skills 修改详情（{len(skills_diff["modified"])} 项）\n')
        lines.append('| 技能名 | 字段 | 旧值 | 新值 |')
        lines.append('|---|---|---|---|')
        shown = 0
        for item in skills_diff['modified']:
            if shown >= 50:
                break
            for field, (old, new) in item['changes'].items():
                lines.append(f'| {item["name"]} | {field} | {old} | {new} |')
                shown += 1
                if shown >= 50:
                    break
        lines.append('')

    # 未匹配技能（name 相同但字段差异过大，需人工确认）
    unmatched = skills_diff.get('unmatched', [])
    if unmatched:
        lines.append(f'## [UNMATCHED] 未匹配技能（{len(unmatched)} 项）\n')
        lines.append(f'> DB 技能与 BinData 同名技能最佳评分 ≥ {SKILL_MATCH_THRESHOLD}'
                     '（usage+category 都不一致），视为非同一技能。\n')
        lines.append('> DB 保持不变，BinData 对应版本作为新增入库。需人工确认是否为同一技能'
                     '（若是，则手动设置 game_skill_id 建立精确匹配）。\n')
        lines.append('| 技能名 | DB id | DB (usage/category/cost/power) | '
                     'BinData 最佳 (usage/category/cost/power) | 评分 |')
        lines.append('|---|---|---|---|---|')
        for item in unmatched:
            db = item['db_row']
            bd = item['best_bindata']
            db_info = (f'{db.get("usage")}/{db.get("category")}/'
                       f'{db.get("costBase")}/{db.get("powerValue")}')
            bd_info = (f'{bd.get("usage")}/{bd.get("category")}/'
                       f'{bd.get("costBase")}/{bd.get("powerValue")}')
            lines.append(f'| {item["name"]} | {db["id"]} | {db_info} | {bd_info} | '
                         f'{item["best_score"]} |')
        lines.append('')

    # 新增技能
    if skills_diff['new']:
        lines.append(f'## 新增技能（{len(skills_diff["new"])} 项）\n')
        lines.append('| 技能名 | 属性 | 分类 | 能耗 | 威力 | 描述 |')
        lines.append('|---|---|---|---|---|---|')
        for item in skills_diff['new'][:50]:
            b = item['bindata']
            desc = (b.get('description') or '')[:40]
            lines.append(f'| {b.get("name")} | {b.get("type")} | {b.get("category")} | {b.get("costBase")} | {b.get("powerValue") or "-"} | {desc} |')
        if len(skills_diff['new']) > 50:
            lines.append(f'\n...（共 {len(skills_diff["new"])} 项，仅显示前 50 项）')
        lines.append('')

    # 未映射属性
    if unmapped_types:
        lines.append('## [UNMAPPED] 未识别的 unit_type 编号\n')
        lines.append(f'以下 unit_type 编号未在映射表中，需人工确认：{", ".join(str(t) for t in sorted(unmapped_types))}')
        lines.append('')
    if unmapped_dam_types:
        lines.append('## [UNMAPPED] 未识别的 skill_dam_type 编号\n')
        lines.append(f'以下 skill_dam_type 编号未在映射表中，需人工确认：{", ".join(str(t) for t in sorted(unmapped_dam_types))}')
        lines.append('')

    report_path.parent.mkdir(parents=True, exist_ok=True)
    with open(report_path, 'w', encoding='utf-8') as fp:
        fp.write('\n'.join(lines))
    return report_path


def generate_checklist(pets_diff, skills_diff, checklist_path):
    """生成确认清单 YAML（简单格式，不依赖 PyYAML）。"""
    lines = []
    lines.append('# 人工确认清单 — import_bindata_to_db.py')
    lines.append(f'# 生成时间：{datetime.now().strftime("%Y-%m-%d %H:%M:%S")}')
    lines.append('# 将需要写入的项的 confirmed 改为 true')
    lines.append('')

    # 红线变更（默认 false）
    lines.append('red_line_changes:')
    lines.append('  pet_forms:')
    for i, item in enumerate(pets_diff['redline']):
        key = item['key']
        lines.append(f'  - id: "{key[0]}:{key[1]}:{key[2] or ""}"')
        lines.append(f'    pokedex_no: {key[0]}')
        lines.append(f'    pet_name: "{key[1]}"')
        lines.append(f'    form_name: "{key[2] or ""}"')
        lines.append(f'    field: {item["field"]}')
        lines.append(f'    old_value: "{item["old_value"]}"')
        lines.append(f'    new_value: "{item["new_value"]}"')
        lines.append(f'    confirmed: false  # 需人工改为 true 才写入')
    lines.append('  skills:')
    for item in skills_diff['redline']:
        lines.append(f'  - name: "{item["old_value"]}"')
        lines.append(f'    field: name')
        lines.append(f'    old_value: "{item["old_value"]}"')
        lines.append(f'    new_value: "{item["new_value"]}"')
        lines.append(f'    confirmed: false')
    lines.append('')

    # 字段覆盖（默认 true）
    lines.append('field_overrides:')
    lines.append('  pet_forms:')
    lines.append(f'    # 共 {len(pets_diff["modified"])} 项修改，默认全部写入')
    lines.append(f'    all_confirmed: true  # 设为 false 可全部跳过')
    lines.append('    exclude: []  # 在此列出要排除的 pokedex_no，如 [3001, 3002]')
    lines.append('  skills:')
    lines.append(f'    # 共 {len(skills_diff["modified"])} 项修改，默认全部写入')
    lines.append(f'    all_confirmed: true')
    lines.append('    exclude: []  # 在此列出要排除的技能名')
    lines.append('')

    # 新增记录（默认 true）
    lines.append('new_records:')
    lines.append('  pet_forms:')
    lines.append(f'    # 共 {len(pets_diff["new"])} 项新增，默认全部写入')
    lines.append(f'    all_confirmed: true')
    lines.append('    exclude: []  # 在此列出要排除的 pokedex_no')
    lines.append('  skills:')
    lines.append(f'    # 共 {len(skills_diff["new"])} 项新增，默认全部写入')
    lines.append(f'    all_confirmed: true')
    lines.append('    exclude: []  # 在此列出要排除的技能名')

    checklist_path.parent.mkdir(parents=True, exist_ok=True)
    with open(checklist_path, 'w', encoding='utf-8') as fp:
        fp.write('\n'.join(lines))
    return checklist_path


# ══════════════════════════════════════════════════════════════
# 简易 YAML 解析（不依赖 PyYAML）
# ══════════════════════════════════════════════════════════════

def parse_checklist(checklist_path):
    """解析确认清单 YAML（简易格式）。"""
    with open(checklist_path, encoding='utf-8') as fp:
        content = fp.read()

    result = {
        'red_line_changes': {'pet_forms': [], 'skills': []},
        'field_overrides': {'pet_forms': {'all_confirmed': True, 'exclude': []},
                           'skills': {'all_confirmed': True, 'exclude': []}},
        'new_records': {'pet_forms': {'all_confirmed': True, 'exclude': []},
                       'skills': {'all_confirmed': True, 'exclude': []}},
    }

    current_section = None
    current_subsection = None
    current_item = None

    for line in content.split('\n'):
        line = line.rstrip()
        if not line or line.startswith('#'):
            continue

        # 顶层 section
        if not line.startswith(' ') and line.endswith(':'):
            current_section = line[:-1]
            current_subsection = None
            current_item = None
            continue

        # 子 section
        if line.startswith('  ') and not line.startswith('    ') and line.rstrip().endswith(':'):
            current_subsection = line.strip()[:-1]
            current_item = None
            continue

        # 列表项开始
        if line.strip().startswith('- '):
            if current_section == 'red_line_changes' and current_subsection:
                current_item = {}
                result['red_line_changes'][current_subsection].append(current_item)
            continue

        # 键值对
        if ':' in line and current_item is not None:
            key, _, val = line.strip().partition(':')
            key = key.strip()
            val = val.strip()
            # 去除注释
            if '#' in val:
                val = val.split('#')[0].strip()
            # 去除引号
            if val.startswith('"') and val.endswith('"'):
                val = val[1:-1]
            elif val.startswith("'") and val.endswith("'"):
                val = val[1:-1]
            # 解析布尔值
            if val.lower() == 'true':
                val = True
            elif val.lower() == 'false':
                val = False
            elif val == '[]':
                val = []
            current_item[key] = val
            continue

        # all_confirmed / exclude
        if 'all_confirmed' in line:
            val = 'true' in line.lower()
            if current_section and current_subsection:
                result[current_section][current_subsection]['all_confirmed'] = val
        elif 'exclude' in line and ':' in line:
            _, _, val = line.strip().partition(':')
            val = val.strip().split('#')[0].strip()
            if val.startswith('[') and val.endswith(']'):
                val = val[1:-1].strip()
                if val:
                    items = [x.strip().strip('"\'') for x in val.split(',')]
                    if current_section and current_subsection:
                        result[current_section][current_subsection]['exclude'] = items

    return result


# ══════════════════════════════════════════════════════════════
# 写入 DB
# ══════════════════════════════════════════════════════════════

def write_to_db(conn, bindata_pets, bindata_skills, pets_diff, skills_diff, checklist, logger):
    """按确认清单写入 DB（单事务）。

    返回: {'pets_updated': N, 'pets_inserted': N, 'skills_updated': N, 'skills_inserted': N, 'redline_skipped': N}
    """
    stats = {'pets_updated': 0, 'pets_inserted': 0, 'skills_updated': 0,
             'skills_inserted': 0, 'redline_skipped': 0, 'skipped': 0}

    # 解析确认清单
    redline_pet_confirmed = set()
    for item in checklist['red_line_changes']['pet_forms']:
        if item.get('confirmed') is True:
            redline_pet_confirmed.add(item.get('id'))

    field_exclude_pets = set()
    try:
        field_exclude_pets = set(int(x) for x in checklist['field_overrides']['pet_forms']['exclude'])
    except (ValueError, TypeError):
        pass

    field_exclude_skills = set(checklist['field_overrides']['skills']['exclude'])
    new_exclude_pets = set()
    try:
        new_exclude_pets = set(int(x) for x in checklist['new_records']['pet_forms']['exclude'])
    except (ValueError, TypeError):
        pass
    new_exclude_skills = set(checklist['new_records']['skills']['exclude'])

    field_pets_confirmed = checklist['field_overrides']['pet_forms']['all_confirmed']
    field_skills_confirmed = checklist['field_overrides']['skills']['all_confirmed']
    new_pets_confirmed = checklist['new_records']['pet_forms']['all_confirmed']
    new_skills_confirmed = checklist['new_records']['skills']['all_confirmed']

    # 写入 pet_forms 修改
    if field_pets_confirmed:
        for item in pets_diff['modified']:
            key = item['key']
            if key[0] in field_exclude_pets:
                stats['skipped'] += 1
                continue
            db_id = item['db_row']['id']
            changes = item['changes']
            # 构造 UPDATE
            set_clauses = []
            params = []
            field_map = {
                'hp': 'hp', 'attack': 'attack', 'magicAttack': 'magic_attack',
                'defense': 'defense', 'magicDefense': 'magic_defense', 'speed': 'speed',
                'description': 'description', 'primaryType': 'primary_type',
                'secondaryType': 'secondary_type', 'evolutionStage': 'evolution_stage',
                'traitId': 'trait_id', 'heightMin': 'height_min', 'heightMax': 'height_max',
                'weightMin': 'weight_min', 'weightMax': 'weight_max',
            }
            for field, (_, new_val) in changes.items():
                col = field_map.get(field)
                if col:
                    set_clauses.append(f'{col} = ?')
                    params.append(new_val)
            if set_clauses:
                params.append(db_id)
                sql = f'UPDATE pet_forms SET {", ".join(set_clauses)} WHERE id = ?'
                conn.execute(sql, params)
                stats['pets_updated'] += 1

    # 写入 pet_forms 红线变更（仅 confirmed）
    # 支持三字段身份红线 + 属性红线
    redline_field_map = {
        'pokedexNo': 'pokedex_no', 'petName': 'pet_name', 'formName': 'form_name',
        'primaryType': 'primary_type', 'secondaryType': 'secondary_type',
    }
    for item in pets_diff['redline']:
        redline_id = f'{item["key"][0]}:{item["key"][1]}:{item["key"][2] or ""}'
        if redline_id not in redline_pet_confirmed:
            stats['redline_skipped'] += 1
            continue
        db_id = item['db_row']['id']
        field = item['field']
        new_val = item['new_value']
        col = redline_field_map.get(field)
        if col:
            conn.execute(f'UPDATE pet_forms SET {col} = ? WHERE id = ?', (new_val, db_id))
            stats['pets_updated'] += 1

    # 写入新增 pet_forms
    if new_pets_confirmed:
        for item in pets_diff['new']:
            b = item['bindata']
            if b.get('pokedexNo') in new_exclude_pets:
                stats['skipped'] += 1
                continue
            conn.execute('''
                INSERT INTO pet_forms (pokedex_no, pet_name, form_name, primary_type, secondary_type,
                    description, hp, attack, magic_attack, defense, magic_defense, speed,
                    evolution_stage, trait_id, height_min, height_max, weight_min, weight_max, form_type)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ''', (
                b.get('pokedexNo'), b.get('petName'), b.get('formName'),
                b.get('primaryType', 'normal'), b.get('secondaryType'),
                b.get('description', ''), b.get('hp', 0), b.get('attack', 0),
                b.get('magicAttack', 0), b.get('defense', 0), b.get('magicDefense', 0),
                b.get('speed', 0), b.get('evolutionStage'), b.get('traitId'),
                b.get('heightMin'), b.get('heightMax'), b.get('weightMin'), b.get('weightMax'),
                'default',
            ))
            stats['pets_inserted'] += 1

    # 写入 skills 修改
    if field_skills_confirmed:
        for item in skills_diff['modified']:
            if item['name'] in field_exclude_skills:
                stats['skipped'] += 1
                continue
            db_id = item['db_row']['id']
            changes = item['changes']
            set_clauses = []
            params = []
            field_map = {
                'type': 'type', 'category': 'category', 'usage': 'usage',
                'costBase': 'cost_base', 'powerValue': 'power_value',
                'priority': 'priority', 'description': 'description',
                'gameSkillId': 'game_skill_id',  # 回填 game_skill_id
            }
            for field, (_, new_val) in changes.items():
                col = field_map.get(field)
                if col:
                    set_clauses.append(f'{col} = ?')
                    params.append(new_val)
            if set_clauses:
                params.append(db_id)
                sql = f'UPDATE skills SET {", ".join(set_clauses)} WHERE id = ?'
                conn.execute(sql, params)
                stats['skills_updated'] += 1

    # 写入新增 skills
    if new_skills_confirmed:
        for item in skills_diff['new']:
            b = item['bindata']
            if b.get('name') in new_exclude_skills:
                stats['skipped'] += 1
                continue
            conn.execute('''
                INSERT INTO skills (name, type, category, usage, cost_base, power_value, priority, description, game_skill_id)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ''', (
                b.get('name'), b.get('type'), b.get('category', 'status'),
                b.get('usage', 'active'), b.get('costBase', 0), b.get('powerValue'),
                b.get('priority', 0), b.get('description', ''),
                b.get('skill_id'),  # 新增技能直接写入 game_skill_id
            ))
            stats['skills_inserted'] += 1

    return stats


# ══════════════════════════════════════════════════════════════
# 主函数
# ══════════════════════════════════════════════════════════════

def get_bindata_version(bindata_dir):
    """尝试从 BinData 目录获取版本信息。"""
    # 检查文件修改时间作为版本参考
    petbase_path = Path(bindata_dir) / 'PETBASE_CONF.json'
    if petbase_path.exists():
        mtime = datetime.fromtimestamp(petbase_path.stat().st_mtime)
        return mtime.strftime('%Y-%m-%d %H:%M')
    return '未知'


def get_db_version(conn):
    """从 DB 读取版本信息（如果有 pack_meta 表）。"""
    try:
        cursor = conn.execute('SELECT game_version FROM pack_meta ORDER BY id DESC LIMIT 1')
        row = cursor.fetchone()
        return row[0] if row else None
    except sqlite3.OperationalError:
        return None


def cmd_dry_run(args, logger):
    """执行 dry-run 差异分析。"""
    start_time = time.time()
    logger.info('═══ BinData 导入 Dry-run 开始 ═══')
    logger.info(f'BinData 目录: {args.bindata}')
    logger.info(f'数据库: {args.db}')

    # 加载 BinData
    logger.info('加载 BinData 数据...')
    bindata_pets, unmapped_types = load_bindata_pets(args.bindata)
    logger.info(f'  精灵: {len(bindata_pets)} 条, 未映射 unit_type: {unmapped_types or "无"}')

    bindata_skills, unmapped_dam_types = load_bindata_skills(args.bindata)
    logger.info(f'  技能: {len(bindata_skills)} 条, 未映射 skill_dam_type: {unmapped_dam_types or "无"}')

    # 加载 DB
    logger.info('加载数据库数据...')
    conn = sqlite3.connect(str(args.db))
    db_pets = load_db_pets(conn)
    db_skills_by_name, db_skills_by_gid = load_db_skills(conn)
    logger.info(f'  DB 精灵: {len(db_pets)} 条')
    logger.info(f'  DB 技能: {len(db_skills_by_name)} 条 (game_skill_id 已填充: {len(db_skills_by_gid)})')

    bindata_version = get_bindata_version(args.bindata)
    db_version = get_db_version(conn)
    conn.close()

    # 对比差异
    logger.info('对比差异...')
    pets_diff = diff_pets(bindata_pets, db_pets)
    skills_diff = diff_skills(bindata_skills, db_skills_by_name, db_skills_by_gid)

    logger.info(f'  pet_forms: 新增 {len(pets_diff["new"])}, 修改 {len(pets_diff["modified"])}, 红线 {len(pets_diff["redline"])}')
    logger.info(f'  skills: 新增 {len(skills_diff["new"])}, 修改 {len(skills_diff["modified"])}, 红线 {len(skills_diff["redline"])}')

    # 生成报告
    report_dir = Path(args.report_dir)
    timestamp = datetime.now().strftime('%Y%m%d_%H%M%S')
    report_path = report_dir / f'bindata_diff_{timestamp}.md'
    checklist_path = report_dir / 'confirm_checklist.yaml'

    generate_diff_report(pets_diff, skills_diff, unmapped_types, unmapped_dam_types,
                         bindata_version, db_version, report_path)
    generate_checklist(pets_diff, skills_diff, checklist_path)

    elapsed = time.time() - start_time
    logger.info(f'═══ Dry-run 完成（耗时 {elapsed:.1f}s）═══')
    logger.info(f'差异报告: {report_path}')
    logger.info(f'确认清单: {checklist_path}')
    logger.info('请审阅差异报告，编辑确认清单后运行: python tools/import_bindata_to_db.py --confirm ' + str(checklist_path))


def cmd_confirm(args, logger):
    """按确认清单写入 DB。"""
    start_time = time.time()
    logger.info('═══ BinData 导入 Confirm 开始 ═══')
    logger.info(f'确认清单: {args.confirm}')
    logger.info(f'数据库: {args.db}')

    # 解析确认清单
    checklist = parse_checklist(args.confirm)
    logger.info(f'红线变更(pet_forms): {len(checklist["red_line_changes"]["pet_forms"])} 项')
    logger.info(f'红线变更(skills): {len(checklist["red_line_changes"]["skills"])} 项')

    # 加载 BinData（重新加载以获取完整数据）
    logger.info('重新加载 BinData 数据...')
    bindata_pets, _ = load_bindata_pets(args.bindata)
    bindata_skills, _ = load_bindata_skills(args.bindata)

    # 加载 DB
    conn = sqlite3.connect(str(args.db))
    db_pets = load_db_pets(conn)
    db_skills_by_name, db_skills_by_gid = load_db_skills(conn)

    # 重新计算差异（确保与 dry-run 一致）
    logger.info('重新计算差异...')
    pets_diff = diff_pets(bindata_pets, db_pets)
    skills_diff = diff_skills(bindata_skills, db_skills_by_name, db_skills_by_gid)

    # 单事务写入
    logger.info('开始写入 DB（单事务）...')
    try:
        conn.execute('BEGIN')
        stats = write_to_db(conn, bindata_pets, bindata_skills, pets_diff, skills_diff, checklist, logger)
        conn.commit()
        logger.info('事务已提交 (COMMIT)')
    except Exception as e:
        conn.rollback()
        logger.error(f'写入失败，事务已回滚 (ROLLBACK): {e}')
        conn.close()
        sys.exit(1)

    conn.close()

    elapsed = time.time() - start_time
    logger.info(f'═══ Confirm 完成（耗时 {elapsed:.1f}s）═══')
    logger.info(f'  pet_forms: 更新 {stats["pets_updated"]}, 新增 {stats["pets_inserted"]}')
    logger.info(f'  skills: 更新 {stats["skills_updated"]}, 新增 {stats["skills_inserted"]}')
    logger.info(f'  红线跳过: {stats["redline_skipped"]}, 排除跳过: {stats["skipped"]}')
    logger.info('下一步: 运行 export_db_to_packet.py 导出到 active_pack')


def main():
    parser = argparse.ArgumentParser(
        description='从 BinData JSON 导入数据到种子数据库（dry-run + confirm 两阶段）',
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.add_argument('--dry-run', action='store_true', help='生成差异报告和确认清单，不写入 DB')
    parser.add_argument('--confirm', type=str, help='按确认清单写入 DB')
    parser.add_argument('--bindata', type=str, default=str(DEFAULT_BINDATA),
                        help=f'BinData 目录（默认: {DEFAULT_BINDATA}）')
    parser.add_argument('--db', type=str, default=str(DEFAULT_DB),
                        help=f'数据库路径（默认: {DEFAULT_DB}）')
    parser.add_argument('--report-dir', type=str, default=str(DEFAULT_REPORT_DIR),
                        help=f'报告输出目录（默认: {DEFAULT_REPORT_DIR}）')
    parser.add_argument('-v', '--verbose', action='store_true', help='详细日志')
    args = parser.parse_args()

    logger = setup_logging(args.verbose)

    if args.dry_run:
        cmd_dry_run(args, logger)
    elif args.confirm:
        cmd_confirm(args, logger)
    else:
        parser.print_help()
        sys.exit(1)


if __name__ == '__main__':
    main()
