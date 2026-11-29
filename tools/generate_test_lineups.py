#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
测试阵容码生成脚本

功能：
1. 读取 tools/csv_export/ 下的 CSV 映射数据
2. 实现与 lineup_code.dart 一致的自定义 Base64 编码
3. 根据设计的阵容配置生成阵容码字符串
4. 输出 Markdown 格式的测试阵容码文档

编码协议（与 lib/models/lineup_code.dart 完全一致）：
  [version:2][petNum:1][pet1:35]...[petN:35][magicID:4][teamType:1][attr1:4]...[attrN:4]

  每只宠物 35 字符：
  [baseConfId:5][bloodId:2][natureId:2][natureData:6][skill1:5][skill2:5][skill3:5][skill4:5]

  每只宠物属性 4 字符：
  [posAttr:2][negAttr:2]
"""

import csv
import os
import sys
from collections import defaultdict

# ──────────────────────────────────────────────
# 自定义 Base64 编码（与 lineup_code.dart 完全一致）
# ──────────────────────────────────────────────

BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'


def encode_filled_base64(original_num, required_bit_num):
    """
    将数字编码为指定长度的自定义 Base64 字符串。

    编码规则（与 Lua ShareModule.GetFilledBase64 一致）：
    1. 将数字转为 64 进制（低位在前，高位在后）
    2. 反转字符串（高位在前）
    3. 不足 required_bit_num 长度则用 ~ 填充
    4. + → -，/ → _
    """
    if original_num == 0:
        res = 'A'
        while len(res) < required_bit_num:
            res += '~'
        return _replace_chars(res)

    res = ''
    num = original_num
    while num > 0:
        remainder = num % 64
        res += BASE64_CHARS[remainder]
        num = num // 64

    res = res[::-1]  # 反转

    while len(res) < required_bit_num:
        res += '~'

    return _replace_chars(res)


def _replace_chars(s):
    return s.replace('+', '-').replace('/', '_')


# ──────────────────────────────────────────────
# CSV 数据加载
# ──────────────────────────────────────────────

CSV_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'tools', 'csv_export')


def load_csv(filename):
    """加载 CSV 文件，跳过以 # 开头的注释行。使用 utf-8-sig 处理 BOM。"""
    filepath = os.path.join(CSV_DIR, filename)
    rows = []
    with open(filepath, 'r', encoding='utf-8-sig') as f:
        lines = [line for line in f if line.strip() and not line.strip().startswith('#')]
        reader = csv.DictReader(lines)
        for row in reader:
            rows.append(row)
    return rows


# 全局数据缓存
_data_cache = {}


def get_data():
    """加载并缓存所有 CSV 数据，返回各种查找表。

    Schema 迁移说明（2026-07-25，v45 schema）：
    - pet_forms 主键从 INT `id` 迁移为 TEXT `form_uid`
    - skills 主键从 INT `id` 迁移为 TEXT `skill_uid`
    - pet_form_skills 外键从 `pet_form_id`/`skill_id` 迁移为 `pet_form_uid`/`skill_uid`
    - game_pet_id_map / game_skill_id_map 已废弃：`game_pet_id` / `game_skill_id`
      现直接写入 pet_forms / skills 表，无需中间映射
    - 本函数内部统一使用 UID 字符串作为主键，对外接口（find_pet_by_* 等）签名不变
    """
    if _data_cache:
        return _data_cache

    pet_forms = load_csv('pet_forms.csv')
    skills = load_csv('skills.csv')
    pet_form_skills = load_csv('pet_form_skills.csv')

    # skill_name → skill_uid
    skill_name_to_uid = {s['name']: s['skill_uid'] for s in skills}

    # skill_uid → skill info
    skill_uid_to_info = {s['skill_uid']: s for s in skills}

    # pet_form_uid → (pet_name, form_name, trait_name, pokedex_no, game_pet_id, ...)
    pet_form_info = {}
    for p in pet_forms:
        form_uid = p['form_uid']
        game_pet_id_str = p.get('game_pet_id', '') or ''
        pet_form_info[form_uid] = {
            'pet_name': p['pet_name'],
            'form_name': p.get('form_name', ''),
            'trait_name': p.get('trait_name', ''),
            'pokedex_no': int(p['pokedex_no']),
            'primary_type': p.get('primary_type', ''),
            'secondary_type': p.get('secondary_type', ''),
            # game_pet_id 直接来自 pet_forms 表（v45 schema），空串视为无映射
            'game_pet_id': int(game_pet_id_str) if game_pet_id_str else None,
        }

    # pet_form_uid → set of skill_uid（可学习技能集合）
    pet_form_to_skills = defaultdict(set)
    for pfs in pet_form_skills:
        pid = pfs['pet_form_uid']
        sid = pfs['skill_uid']
        pet_form_to_skills[pid].add(sid)

    # skill_name → set of pet_form_uids that can learn it
    skill_name_to_pets = defaultdict(set)
    for pid, sids in pet_form_to_skills.items():
        for sid in sids:
            if sid in skill_uid_to_info:
                sname = skill_uid_to_info[sid]['name']
                skill_name_to_pets[sname].add(pid)

    # trait_name → list of pet_form_uids
    trait_to_pets = defaultdict(list)
    for p in pet_forms:
        trait = p.get('trait_name', '')
        if trait:
            trait_to_pets[trait].append(p['form_uid'])

    _data_cache.update({
        'pet_forms': pet_forms,
        'skills': skills,
        # 兼容字段：保留旧键名指向新数据，避免下游引用断裂
        'skill_name_to_local': skill_name_to_uid,    # 旧名：skill_name → local_id；新义：skill_name → skill_uid
        'local_skill_to_info': skill_uid_to_info,    # 旧名：local_id → info；新义：skill_uid → info
        'local_to_game_skill': _build_uid_to_game_skill(skills),  # 旧名：local_id → game_id；新义：skill_uid → game_id
        'local_to_game_pet': _build_uid_to_game_pet(pet_forms),   # 旧名：local_id → game_id；新义：form_uid → game_id
        'pet_form_info': pet_form_info,
        'pet_form_to_skills': pet_form_to_skills,
        'skill_name_to_pets': skill_name_to_pets,
        'trait_to_pets': trait_to_pets,
    })
    return _data_cache


def _build_uid_to_game_skill(skills):
    """构建 skill_uid → game_skill_id 映射（v45 schema：game_skill_id 直接在 skills 表中）。"""
    mapping = {}
    for s in skills:
        uid = s['skill_uid']
        gid_str = s.get('game_skill_id', '') or ''
        if gid_str:
            mapping[uid] = int(gid_str)
    return mapping


def _build_uid_to_game_pet(pet_forms):
    """构建 form_uid → game_pet_id 映射（v45 schema：game_pet_id 直接在 pet_forms 表中）。"""
    mapping = {}
    for p in pet_forms:
        uid = p['form_uid']
        gid_str = p.get('game_pet_id', '') or ''
        if gid_str:
            mapping[uid] = int(gid_str)
    return mapping


# ──────────────────────────────────────────────
# 阵容码编码
# ──────────────────────────────────────────────


def encode_pet_info(base_conf_id, blood_id=1, nature_id=10, iv_attributes=None, skill_ids=None):
    """
    编码单只宠物信息（35 字符）。

    参数：
      base_conf_id: 游戏精灵基础配置 ID
      blood_id: 游戏血脉 ID（默认 1=无血脉）
      nature_id: 游戏性格 ID（默认 10=坦率，防御+/HP-）
      iv_attributes: 个体值加点属性类型列表（最多 3 项，如 [80, 82]）
      skill_ids: 游戏技能 ID 列表（4 项，0 表示空槽位）

    返回：35 字符的编码字符串
    """
    if base_conf_id == 0:
        return '0' * 35

    if iv_attributes is None:
        iv_attributes = []
    if skill_ids is None:
        skill_ids = [0, 0, 0, 0]

    sb = ''
    # baseConfId: 5 字符
    sb += encode_filled_base64(base_conf_id, 5)
    # bloodId: 2 字符
    sb += encode_filled_base64(blood_id, 2)
    # natureId: 2 字符
    sb += encode_filled_base64(nature_id, 2)
    # natureData (IV 属性): 3 项 × 2 字符 = 6 字符
    for i in range(3):
        if i < len(iv_attributes) and iv_attributes[i] != 0:
            sb += encode_filled_base64(iv_attributes[i], 2)
        else:
            sb += '00'
    # skills: 4 项 × 5 字符 = 20 字符
    for i in range(4):
        sid = skill_ids[i] if i < len(skill_ids) else 0
        if sid == 0:
            sb += '00000'
        else:
            sb += encode_filled_base64(sid, 5)

    assert len(sb) == 35, f'宠物编码长度错误: {len(sb)} != 35'
    return sb


def encode_lineup_code(pets, version=1, magic_id=None, team_type=5):
    """
    编码阵容码字符串。

    参数：
      pets: 宠物信息列表，每个元素为 dict：
        {
          'base_conf_id': int,
          'blood_id': int (默认 1),
          'nature_id': int (默认 10),
          'iv_attributes': list (默认 []),
          'skill_ids': list of int (4 项),
          'pos_attr': int (默认 4, defense),
          'neg_attr': int (默认 1, hp),
        }
      version: 版本号（默认 1）
      magic_id: 共鸣魔法道具 ID（None=不携带）
      team_type: 队伍类型（默认 5=6v6 排位）

    返回：阵容码字符串
    """
    pet_num = len(pets)
    assert 1 <= pet_num <= 6, f'宠物数量错误: {pet_num}'

    sb = ''
    # 1. 版本号（2 字符）
    sb += encode_filled_base64(version, 2)
    # 2. 宠物数量（1 字符）
    sb += encode_filled_base64(pet_num, 1)
    # 3. 宠物数据（每只 35 字符）
    for pet in pets:
        sb += encode_pet_info(
            pet['base_conf_id'],
            pet.get('blood_id', 1),
            pet.get('nature_id', 10),
            pet.get('iv_attributes', []),
            pet.get('skill_ids', [0, 0, 0, 0]),
        )
    # 4. 共鸣魔法 ID（4 字符）
    if magic_id is None:
        sb += '0000'
    else:
        sb += encode_filled_base64(magic_id, 4)
    # 5. 队伍类型（1 字符）
    sb += encode_filled_base64(team_type, 1)
    # 6. 宠物属性（每只 4 字符）
    for pet in pets:
        sb += encode_filled_base64(pet.get('pos_attr', 4), 2)
        sb += encode_filled_base64(pet.get('neg_attr', 1), 2)

    return sb


# ──────────────────────────────────────────────
# 辅助查找函数
# ──────────────────────────────────────────────


def find_game_skill_id(skill_name):
    """通过技能名查找游戏技能 ID。返回 None 表示未找到。"""
    data = get_data()
    local_id = data['skill_name_to_local'].get(skill_name)
    if local_id is None:
        return None
    return data['local_to_game_skill'].get(local_id)


def find_pet_by_name(pet_name, form_name=''):
    """
    通过精灵名查找可用的 pet_form_id 和游戏 base_conf_id。
    优先查找有游戏 ID 映射的形态。
    返回 (pet_form_id, game_base_conf_id, trait_name) 或 None。
    """
    data = get_data()
    for pid, info in data['pet_form_info'].items():
        if info['pet_name'] == pet_name:
            if form_name and info['form_name'] != form_name:
                continue
            game_id = data['local_to_game_pet'].get(pid)
            if game_id is not None:
                return (pid, game_id, info['trait_name'])
    return None


def find_pet_that_learns_skill(skill_name, exclude_pids=None):
    """
    查找能学习指定技能且有游戏 ID 映射的精灵。
    返回 (pet_form_id, game_base_conf_id, trait_name, pet_name) 或 None。
    """
    data = get_data()
    exclude = exclude_pids or set()
    candidate_pids = data['skill_name_to_pets'].get(skill_name, set())
    for pid in candidate_pids:
        if pid in exclude:
            continue
        game_id = data['local_to_game_pet'].get(pid)
        if game_id is None:
            continue
        info = data['pet_form_info'].get(pid)
        if info is None:
            continue
        return (pid, game_id, info['trait_name'], info['pet_name'])
    return None


def find_pet_with_trait(trait_name, exclude_pids=None):
    """
    查找持有指定特性的精灵且有游戏 ID 映射。
    返回 (pet_form_id, game_base_conf_id, pet_name) 或 None。
    """
    data = get_data()
    exclude = exclude_pids or set()
    for pid in data['trait_to_pets'].get(trait_name, []):
        if pid in exclude:
            continue
        game_id = data['local_to_game_pet'].get(pid)
        if game_id is None:
            continue
        info = data['pet_form_info'].get(pid)
        if info is None:
            continue
        return (pid, game_id, info['pet_name'])
    return None


def make_pet(base_conf_id, skill_names=None, blood_id=1, nature_id=10,
             pos_attr=4, neg_attr=1, iv_attributes=None):
    """
    构造宠物信息字典。

    参数：
      base_conf_id: 游戏精灵基础配置 ID
      skill_names: 技能名列表（最多 4 个），自动查找游戏技能 ID
      blood_id: 血脉 ID（默认 1=无血脉）
      nature_id: 性格 ID（默认 10=坦率）
      pos_attr: 正面属性类型（默认 4=防御）
      neg_attr: 负面属性类型（默认 1=HP）
      iv_attributes: IV 加点（默认 None=不加点）

    返回：宠物信息 dict
    """
    skill_ids = []
    warnings = []
    if skill_names:
        for sname in skill_names[:4]:
            gid = find_game_skill_id(sname)
            if gid is not None:
                skill_ids.append(gid)
            else:
                skill_ids.append(0)
                warnings.append(f'技能"{sname}"未找到游戏 ID')
    # 补齐 4 个槽位
    while len(skill_ids) < 4:
        skill_ids.append(0)

    return {
        'base_conf_id': base_conf_id,
        'blood_id': blood_id,
        'nature_id': nature_id,
        'iv_attributes': iv_attributes or [],
        'skill_ids': skill_ids,
        'pos_attr': pos_attr,
        'neg_attr': neg_attr,
        '_warnings': warnings,
    }


def make_pet_by_name(pet_name, skill_names=None, form_name='', auto_fill=True, **kwargs):
    """
    通过精灵名构造宠物信息。自动查找 base_conf_id。
    如果 auto_fill=True 且 skill_names 不足 4 个，自动补充可学习技能。
    返回 (pet_dict, trait_name) 或 (None, None)。
    """
    result = find_pet_by_name(pet_name, form_name)
    if result is None:
        return None, None
    pid, game_id, trait = result

    all_skill_names = list(skill_names or [])
    if auto_fill and pid:
        existing = set(all_skill_names)
        fill_skills = find_learnable_skills(pid, max_count=4 - len(all_skill_names), exclude_names=existing)
        all_skill_names.extend(fill_skills)

    pet = make_pet(game_id, all_skill_names, **kwargs)
    pet['_pet_name'] = pet_name
    pet['_trait_name'] = trait
    pet['_pet_form_id'] = pid
    pet['_skill_names'] = all_skill_names
    return pet, trait


def make_pet_by_skill(skill_name, exclude_pids=None, auto_fill=True, **kwargs):
    """
    通过技能名查找能学习该技能的精灵，构造宠物信息。
    如果 auto_fill=True，自动补充剩余技能槽位至 4 个。
    返回 (pet_dict, trait_name, pet_name) 或 (None, None, None)。
    """
    result = find_pet_that_learns_skill(skill_name, exclude_pids)
    if result is None:
        return None, None, None
    pid, game_id, trait, pet_name = result

    # 收集技能名：目标技能 + 自动补充
    all_skill_names = [skill_name]
    if auto_fill:
        # 查找该宠物可学习的其他技能来补充
        fill_skills = find_learnable_skills(pid, max_count=3, exclude_names=[skill_name])
        all_skill_names.extend(fill_skills)

    pet = make_pet(game_id, all_skill_names, **kwargs)
    pet['_pet_name'] = pet_name
    pet['_trait_name'] = trait
    pet['_pet_form_id'] = pid
    pet['_skill_names'] = all_skill_names
    return pet, trait, pet_name


def find_learnable_attack_skills(pet_form_id, max_count=2, exclude_names=None):
    """
    查找指定精灵可学习的攻击技能（physical/magical 类别）。
    返回技能名列表（最多 max_count 个），排除 exclude_names 中的技能。
    """
    data = get_data()
    skill_ids = data['pet_form_to_skills'].get(pet_form_id, set())
    exclude = set(exclude_names or [])
    attack_skills = []
    for sid in skill_ids:
        info = data['local_skill_to_info'].get(sid)
        if info is None:
            continue
        sname = info['name']
        if sname in exclude:
            continue
        # 只选攻击类技能（physical 或 magical），跳过 status/defense
        if info.get('category') in ('physical', 'magical'):
            # 确保有游戏 ID 映射
            if sid in data['local_to_game_skill']:
                attack_skills.append(sname)
                if len(attack_skills) >= max_count:
                    break
    return attack_skills


def find_learnable_skills(pet_form_id, max_count=4, exclude_names=None):
    """
    查找指定精灵可学习的所有技能（不限类别），优先攻击技能。
    返回技能名列表（最多 max_count 个），排除 exclude_names 中的技能。
    """
    data = get_data()
    skill_ids = data['pet_form_to_skills'].get(pet_form_id, set())
    exclude = set(exclude_names or [])

    # 优先收集攻击类技能
    attack_skills = []
    other_skills = []
    for sid in skill_ids:
        info = data['local_skill_to_info'].get(sid)
        if info is None:
            continue
        sname = info['name']
        if sname in exclude:
            continue
        # 确保有游戏 ID 映射
        if sid not in data['local_to_game_skill']:
            continue
        if info.get('category') in ('physical', 'magical'):
            attack_skills.append(sname)
        else:
            other_skills.append(sname)

    # 优先使用攻击技能，不足时用其他技能补充
    result = attack_skills[:max_count]
    remaining = max_count - len(result)
    if remaining > 0:
        result.extend(other_skills[:remaining])

    return result


def make_pet_by_trait(trait_name, skill_names=None, exclude_pids=None, auto_skills=True,
                     auto_fill=True, **kwargs):
    """
    通过特性名查找持有该特性的精灵，构造宠物信息。

    参数：
      trait_name: 特性名
      skill_names: 手动指定的技能名列表（可少于 4 个）
      exclude_pids: 排除的 pet_form_id 集合
      auto_skills: 若 True 且 skill_names 为空，则自动查找可学习技能填满 4 个槽位
      auto_fill: 若 True 且 skill_names 非空但不足 4 个，则自动补充剩余槽位
                  （用于"手动指定触发技能 + 自动填充其他技能"的场景）

    返回 (pet_dict, pet_name) 或 (None, None)。
    """
    result = find_pet_with_trait(trait_name, exclude_pids)
    if result is None:
        return None, None
    pid, game_id, pet_name = result

    all_skill_names = list(skill_names or [])

    # 如果未指定技能，自动查找可学习的技能（优先攻击技能，补满4个）
    if auto_skills and not all_skill_names:
        all_skill_names = find_learnable_skills(pid, max_count=4)
    # 部分指定时，自动补充剩余槽位
    elif auto_fill and all_skill_names and len(all_skill_names) < 4:
        existing = set(all_skill_names)
        fill_skills = find_learnable_skills(
            pid, max_count=4 - len(all_skill_names), exclude_names=existing
        )
        all_skill_names.extend(fill_skills)

    pet = make_pet(game_id, all_skill_names, **kwargs)
    pet['_pet_name'] = pet_name
    pet['_trait_name'] = trait_name
    pet['_pet_form_id'] = pid
    pet['_skill_names'] = all_skill_names
    return pet, pet_name


# ──────────────────────────────────────────────
# 阵容定义
# ──────────────────────────────────────────────


def build_lineup(lineup_id, title, description, pets, test_points=None):
    """
    构建一套阵容。

    参数：
      lineup_id: 阵容编号
      title: 阵容标题
      description: 阵容说明
      pets: 宠物列表（每个元素为 make_pet_* 返回的 pet dict）
      test_points: 测试要点列表

    返回：阵容信息 dict
    """
    # 过滤掉 None 宠物
    valid_pets = [p for p in pets if p is not None]
    if not valid_pets:
        return None

    # 收集警告
    warnings = []
    for p in valid_pets:
        warnings.extend(p.get('_warnings', []))

    code = encode_lineup_code(valid_pets)

    return {
        'id': lineup_id,
        'title': title,
        'description': description,
        'code': code,
        'pets': valid_pets,
        'warnings': warnings,
        'test_points': test_points or [],
    }


# ──────────────────────────────────────────────
# 文档生成
# ──────────────────────────────────────────────


def generate_markdown(lineups, output_path):
    """生成 Markdown 格式的测试阵容码文档。"""
    lines = []
    lines.append('# 测试阵容码与自动化测试索引')
    lines.append('')
    lines.append('> 用途：战斗引擎测试的统一索引文档，覆盖手动测试阵容码与自动化测试用例。')
    lines.append('>')
    lines.append('> 生成依据：`temp_references/docs/技能与特性测试分类.md`')
    lines.append('>')
    lines.append('> 架构：三层测试体系（基础逻辑层 + 时序交互层 + 数据契约层）')
    lines.append('')
    lines.append('---')
    lines.append('')

    # 目录
    lines.append('## 目录')
    lines.append('')
    lines.append('- [测试架构总览](#测试架构总览)')
    lines.append('- [自动化测试运行方式](#自动化测试运行方式)')
    lines.append('- [自动化测试用例索引](#自动化测试用例索引)')
    lines.append('- [手动测试阵容码（补充覆盖）](#手动测试阵容码补充覆盖)')
    lines.append('- [通用对手阵容](#通用对手阵容)')
    lines.append('')
    lines.append('---')
    lines.append('')

    # 测试架构总览（静态内容，与自动化测试文件保持同步）
    lines.append('## 测试架构总览')
    lines.append('')
    lines.append('| 层级 | 文件 | 覆盖范围 | 用例数 | 运行方式 |')
    lines.append('| --- | --- | --- | --- | --- |')
    lines.append('| **基础逻辑层** | `test/automated_coverage_test.dart` | A/B/C/D 类代表用例 + T1-T8 时序专项 | 20 | `dart test test/automated_coverage_test.dart` |')
    lines.append('| **数据契约层** | `test/data_integrity_test.dart` | 注册表 Schema 遍历 + 枚举兜底 | 28 | `dart test test/data_integrity_test.dart` |')
    lines.append('| **场景集成层** | `test/scenario_integration_test.dart` | 多回合联动场景（11 个） | 11 | `dart test test/scenario_integration_test.dart` |')
    lines.append('')
    lines.append('### 三层定位')
    lines.append('')
    lines.append('1. **基础逻辑层**：每个分类挑选 1 个代表性技能/特性，端到端验证引擎行为。')
    lines.append('   输出"左右互搏"日志（Console）+ JSON 报告（`build/test_reports/coverage.json`）。')
    lines.append('')
    lines.append('2. **数据契约层**：验证注册表与分类文档的一致性。')
    lines.append('   检查每类代表性技能/特性名在 `SkillEffectRegistry`/`TraitRegistry` 中已注册，')
    lines.append('   未知名回退到 `NoSkillEffect`/`NoTrait`，枚举转换有 `orElse` 兜底。')
    lines.append('')
    lines.append('3. **场景集成层**：多回合联动场景（刺肤反击时序、踏雷+双联脉冲联动、')
    lines.append('   流沙禁换人+阵亡换人等），验证复杂交互下的时序正确性。')
    lines.append('')
    lines.append('---')
    lines.append('')

    # 自动化测试运行方式（静态内容）
    lines.append('## 自动化测试运行方式')
    lines.append('')
    lines.append('```bash')
    lines.append('cd packages/battle_core')
    lines.append('')
    lines.append('# 运行全部自动化测试')
    lines.append('dart test')
    lines.append('')
    lines.append('# 仅运行基础逻辑层（20 个用例，输出左右互搏日志）')
    lines.append('dart test test/automated_coverage_test.dart')
    lines.append('# 查看完整日志（含每用例的详细行动回合）')
    lines.append('dart test test/automated_coverage_test.dart --reporter expanded')
    lines.append('')
    lines.append('# 仅运行数据契约层（28 个用例）')
    lines.append('dart test test/data_integrity_test.dart')
    lines.append('')
    lines.append('# 仅运行场景集成层（11 个场景）')
    lines.append('dart test test/scenario_integration_test.dart')
    lines.append('```')
    lines.append('')
    lines.append('### 输出格式')
    lines.append('')
    lines.append('- **Console（Text）**：每用例单行简报 + 末尾汇总统计（分类通过率）')
    lines.append('- **File（JSON）**：`build/test_reports/coverage.json`（含完整日志、断言、最终状态）')
    lines.append('- **日志格式**：每个测试用例输出"左右互搏"格式的对局操作和结算内容对照表，标注测试项目')
    lines.append('')
    lines.append('---')
    lines.append('')

    # 自动化测试用例索引（静态内容，与 test/ 下文件保持同步）
    lines.append('## 自动化测试用例索引')
    lines.append('')
    lines.append('### 基础逻辑层（automated_coverage_test.dart）')
    lines.append('')
    lines.append('#### A 类：主动释放即生效（7 个用例）')
    lines.append('')
    lines.append('| 用例 ID | 代表技能 | 覆盖范围 | 验证要点 |')
    lines.append('| --- | --- | --- | --- |')
    lines.append('| A1-01 | 聚能 | 聚能、氧输送、魔法增效、力量增效、怒火 | 0费状态技能释放后 +5 能量 |')
    lines.append('| A2-01 | 毒针 | 毒针、毒液渗透、腐蚀酸液、毒囊、易燃物质等 10 个 | 攻击附加 1 层中毒 + 回合末扣血 |')
    lines.append('| A3-01 | 暗突袭 | 暗突袭、龙之利爪、汲取、蝙蝠 | 攻击后按 50% 比例回复 HP |')
    lines.append('| A6-01 | 三连破 | 三连破、电离爆破、冰捆缚、星链、花炮等 20 个 | 状态类连击每段物攻+30%（3段累计+9层=+90%） |')
    lines.append('| A7-01 | 丰饶 | 丰饶、加固、润泽、石肤术、钧势等 13 个 | 物攻+14层、魔攻+14层（buffs 通道） |')
    lines.append('| A16-01 | 倾泻 | 倾泻 | 驱散双方所有印记 |')
    lines.append('| A17-01 | 冰冻光线 | 冰冻光线 | 魔伤 + 敌方全技能能耗+2 |')
    lines.append('')
    lines.append('#### B 类：应对触发（1 个用例）')
    lines.append('')
    lines.append('| 用例 ID | 代表技能 | 覆盖范围 | 验证要点 |')
    lines.append('| --- | --- | --- | --- |')
    lines.append('| B2-01 | 防御 | 防御类技能 | 应对成功 + 减伤 70% |')
    lines.append('')
    lines.append('#### C 类：特殊条件触发（3 个用例）')
    lines.append('')
    lines.append('| 用例 ID | 代表技能 | 覆盖范围 | 验证要点 |')
    lines.append('| --- | --- | --- | --- |')
    lines.append('| C1-01 | 吹火 | 光能聚集、吹火、山火、过曝、迫近攻击等 8 个 | 本技能使用后 powerDelta +20 |')
    lines.append('| C5-01 | 双联脉冲 | 双联脉冲、天旋地转、引雷、电弧、超导、雷暴 | 迸发时额外释放一次 |')
    lines.append('| C6-01 | 吞噬 | 吞噬、坍缩、感染病、流星火雨、趁火打劫、阳火增辉 | 击败敌方 +6 能量（需替补精灵） |')
    lines.append('')
    lines.append('#### D 类：引擎默认处理（1 个用例）')
    lines.append('')
    lines.append('| 用例 ID | 代表技能 | 覆盖范围 | 验证要点 |')
    lines.append('| --- | --- | --- | --- |')
    lines.append('| D-01 | 撞击 | 纯伤害 109 个、纯连击 18 个、纯优先度 3 个、字段驱动 5 个 | 纯物理伤害结算 |')
    lines.append('')
    lines.append('#### T 类：特性时序（8 个用例）')
    lines.append('')
    lines.append('| 用例 ID | 代表特性 | 覆盖范围 | 验证要点 | 触发钩子 |')
    lines.append('| --- | --- | --- | --- | --- |')
    lines.append('| T1-01 | 保守派 | 保守派、囤积、壮胆、悲悯等 31 个 | 低能耗阵容 defense 通道返回 +0.8 | getConditionalStatBonus |')
    lines.append('| T2-01 | 最好的伙伴 | 最好的伙伴、专注力、全神贯注等 29 个 | 克制伤害后 traitBuffs+1、能量净+1 | onAfterSkillDamage |')
    lines.append('| T3-01 | 毒蘑菇 | 毒蘑菇、吸积盘、散热、地脉等 20 个 | 回合末偷取敌方 1 能量 | onTurnEnd |')
    lines.append('| T4-01 | 刺肤 | 刺肤、碰瓷、石天平、做噩梦等 25 个 | 受击反击 50 威力 | onAfterTakenDamage |')
    lines.append('| T5-01 | 快锤 | 快锤、暴食、飓风、起飞加速、相争、翼轴 | 主动换人入场触发迅捷 | onSwitchIn + checkSwift |')
    lines.append('| T6-01 | 快充 | 快充、洁癖、茶多酚、吉利丁片等 16 个 | 离场时 +10 能量（上限 10） | onSwitchOut |')
    lines.append('| T7-01 | 地脉馈赠 | 地脉馈赠、夺目、抓到你了 | 首领化瞬间 +10 能量 | onLeaderTransform |')
    lines.append('| T8-01 | 对流 | 对流、乘风连击、多人宿舍、无忧无虑等 16 个 | 能耗修正倍率返回 -1.0 | getEnergyCostChangeMultiplier |')
    lines.append('')
    lines.append('### 数据契约层（data_integrity_test.dart）')
    lines.append('')
    lines.append('| 契约组 | 用例数 | 验证内容 |')
    lines.append('| --- | --- | --- |')
    lines.append('| 技能注册表契约 | 9 | A1-A7/A16/C1/C5/C6 类代表性技能名在 SkillEffectRegistry 中已注册 |')
    lines.append('| 特性注册表契约 | 8 | T1-T8 类代表性特性名在 TraitRegistry 中已注册 |')
    lines.append('| 回退契约 | 3 | 未注册技能→NoSkillEffect、未注册/null 特性→NoTrait |')
    lines.append('| 特性元数据契约 | 5 | initialEnergy/energyCap/isPermanent 返回正确值 |')
    lines.append('| 枚举兜底契约 | 3 | ElementType/StatusType 的 firstWhere + orElse 兜底 |')
    lines.append('')
    lines.append('---')
    lines.append('')

    # 手动测试阵容码（补充覆盖）段头说明
    lines.append('## 手动测试阵容码（补充覆盖）')
    lines.append('')
    lines.append('> 以下阵容码用于 `debug_battle_page.dart` 手动测试，覆盖自动化测试尚未涉及的')
    lines.append('> 边界场景和综合联动。每套阵容包含完整阵容码、阵容组成表和测试要点。')
    lines.append('>')
    lines.append('> **使用方式**：打开 `lib/pages/debug_battle_page.dart`，将阵容码粘贴到')
    lines.append('> 主队（team0）输入框，对手队（team1）可使用下方「通用对手阵容」。')
    lines.append('')
    lines.append('### 通用对手阵容')
    lines.append('')
    lines.append('> 用于触发各类需要应对的技能（B 类）。')
    lines.append('> 包含纯攻击技能，便于测试防御/应对机制。')
    lines.append('')

    # 生成通用对手阵容
    opponent = build_opponent_lineup()
    if opponent:
        lines.append(f"```\n{opponent['code']}\n```")
        lines.append('')
        lines.append('**阵容组成：**')
        for p in opponent['pets']:
            skill_str = '、'.join([s for s in p.get('_skill_names', []) if s]) or '（无技能）'
            lines.append(f"- {p.get('_pet_name', '?')}（特性：{p.get('_trait_name', '?')}）：{skill_str}")
        lines.append('')

    lines.append('---')
    lines.append('')

    # 逐个阵容（紧凑格式：### 标题 + 内联标签，与现有文档一致）
    for lp in lineups:
        if lp is None:
            continue
        lines.append(f"### {lp['id']}. {lp['title']}")
        lines.append('')
        lines.append(f"**说明：** {lp['description']}")
        lines.append('')

        # 阵容码（直接输出代码块，不使用子标题）
        lines.append(f"```\n{lp['code']}\n```")
        lines.append('')

        # 阵容组成（直接输出表格，不使用子标题）
        lines.append('| 槽位 | 精灵 | 特性 | 技能 |')
        lines.append('| --- | --- | --- | --- |')
        for i, p in enumerate(lp['pets']):
            pet_name = p.get('_pet_name', '?')
            trait = p.get('_trait_name', '?')
            skill_names = p.get('_skill_names', [])
            skill_str = '、'.join(skill_names) if skill_names else '（无技能）'
            lines.append(f"| {i+1} | {pet_name} | {trait} | {skill_str} |")
        lines.append('')

        # 测试要点（内联标签，不使用子标题）
        if lp['test_points']:
            lines.append('**测试要点：**')
            for tp in lp['test_points']:
                lines.append(f'- {tp}')
            lines.append('')

        # 警告（内联标签，不使用子标题）
        if lp['warnings']:
            lines.append('**⚠️ 警告：**')
            for w in lp['warnings']:
                lines.append(f'- {w}')
            lines.append('')

        lines.append('---')
        lines.append('')

    with open(output_path, 'w', encoding='utf-8') as f:
        f.write('\n'.join(lines))

    print(f'文档已生成: {output_path}')
    print(f'共 {sum(1 for lp in lineups if lp is not None)} 套阵容')


# ──────────────────────────────────────────────
# 通用对手阵容
# ──────────────────────────────────────────────


def build_opponent_lineup():
    """构建通用对手阵容（纯攻击技能，用于触发应对机制）。"""
    # 选择能学习基础攻击技能的精灵
    attack_skills = ['猛烈撞击', '闪光', '火焰箭', '潮涌', '光球']

    pets = []
    used_pids = set()
    for sname in attack_skills[:4]:
        pet, trait, pet_name = make_pet_by_skill(sname, exclude_pids=used_pids)
        if pet is not None:
            used_pids.add(pet['_pet_form_id'])
            pets.append(pet)

    # 补充到 6 只
    filler_skills = ['恶能量', '鹰爪', '扬沙']
    for sname in filler_skills:
        if len(pets) >= 6:
            break
        pet, trait, pet_name = make_pet_by_skill(sname, exclude_pids=used_pids)
        if pet is not None:
            used_pids.add(pet['_pet_form_id'])
            pets.append(pet)

    if not pets:
        return None

    return build_lineup(
        lineup_id=0,
        title='通用对手阵容',
        description='纯攻击技能阵容，用于触发各类应对机制（B 类技能测试对手）。',
        pets=pets,
        test_points=[
            '作为 B 类技能测试的对手队',
            '选择攻击技能 → 我方选择应对技能 → 观察应对效果',
        ],
    )


# ──────────────────────────────────────────────
# 主函数
# ──────────────────────────────────────────────


def main():
    """主函数：设计并生成所有测试阵容。"""
    # 预加载数据
    get_data()

    lineups = []

    # ============================================================
    # A 类：主动释放即生效
    # ============================================================

    # --- A1-A2: 状态技能 + 异常状态附加 ---
    pets = []
    used = set()
    # 聚能、氧输送、魔法增效、力量增效、怒火
    for sname in ['聚能', '氧输送', '魔法增效', '力量增效', '怒火']:
        pet, _, pname = make_pet_by_skill(sname, exclude_pids=used)
        if pet:
            used.add(pet['_pet_form_id'])
            pets.append(pet)
    # 补充异常状态技能
    for sname in ['毒针', '引燃', '暴风雪']:
        pet, _, pname = make_pet_by_skill(sname, exclude_pids=used)
        if pet:
            used.add(pet['_pet_form_id'])
            pets.append(pet)
    lineups.append(build_lineup(
        1, 'A1-A2 状态与异常状态',
        '测试 A1（状态/防御技能）和 A2（异常状态附加）类技能。',
        pets[:6],
        ['聚能：释放后回复 5 能量', '氧输送：回复 4 能量 + 魔攻+70%',
         '魔法增效/力量增效：释放后属性提升', '怒火：双攻+120%、双防-40%',
         '毒针/引燃/暴风雪：攻击附加中毒/灼烧/冻结'],
    ))

    # --- A3-A6: 吸血/能力变化/回复能量/连击 ---
    pets = []
    used = set()
    for sname in ['暗突袭', '龙之利爪', '汲取', '藤绞', '三连破', '电离爆破']:
        pet, _, _ = make_pet_by_skill(sname, exclude_pids=used)
        if pet:
            used.add(pet['_pet_form_id'])
            pets.append(pet)
    lineups.append(build_lineup(
        2, 'A3-A6 吸血/能力变化/连击',
        '测试 A3（吸血）、A4（能力等级变化）、A5（回复能量）、A6（连击）类技能。',
        pets[:6],
        ['暗突袭/龙之利爪/汲取：吸血效果', '藤绞：攻击后回复 5 能量',
         '三连破：3 连击 + 每段物攻+30%', '电离爆破：3 连击 + 每段敌方速度-40'],
    ))

    # --- A7-A10: 属性 buff/状态/印记/buff 回复 ---
    pets = []
    used = set()
    for sname in ['丰饶', '润泽', '化劲', '孢子', '光合作用', '龙威']:
        pet, _, _ = make_pet_by_skill(sname, exclude_pids=used)
        if pet:
            used.add(pet['_pet_form_id'])
            pets.append(pet)
    lineups.append(build_lineup(
        3, 'A7-A10 属性buff/印记/buff回复',
        '测试 A7（属性 buff/debuff）、A8（简单状态）、A9（印记附加）、A10（buff/回复）类技能。',
        pets[:6],
        ['丰饶：物攻+14、魔攻+14', '润泽：魔攻+19', '化劲：全技能威力+40',
         '孢子：敌方+1 层寄生', '光合作用：自己+1 层光合印记', '龙威：自己+龙噬印记'],
    ))

    # --- A11-A14: 条件威力/萌化/连击修正/奉献 ---
    pets = []
    used = set()
    for sname in ['垂死反击', '天体吸积', '退化', '热身运动', '虫群智慧', '虫茧']:
        pet, _, _ = make_pet_by_skill(sname, exclude_pids=used)
        if pet:
            used.add(pet['_pet_form_id'])
            pets.append(pet)
    lineups.append(build_lineup(
        4, 'A11-A14 条件威力/萌化/连击修正/奉献',
        '测试 A11（条件威力）、A12（萌化）、A13（连击修正）、A14（奉献）类技能。',
        pets[:6],
        ['垂死反击：每失去 5% 生命 +5 威力', '天体吸积：敌方每层印记 +20 威力',
         '退化：敌方+1 层萌化', '热身运动：连击+3', '虫群智慧：获得 2 次奉献'],
    ))

    # --- A15-A20: 脱离/驱散/能耗/状态/交换/天气 ---
    pets = []
    used = set()
    for sname in ['移花接木', '倾泻', '冰冻光线', '贪婪', '冬至', '沙涌']:
        pet, _, _ = make_pet_by_skill(sname, exclude_pids=used)
        if pet:
            used.add(pet['_pet_form_id'])
            pets.append(pet)
    lineups.append(build_lineup(
        5, 'A15-A20 脱离/驱散/能耗/天气',
        '测试 A15（脱离）、A16（驱散）、A17（能耗修正）、A18（状态/印记）、A19（交换）、A20（天气）类技能。',
        pets[:6],
        ['移花接木：回复 15% 生命 + 脱离', '倾泻：驱散双方所有印记',
         '冰冻光线：魔伤 + 敌方全技能能耗+2', '冬至：天气→雪天 8 回合'],
    ))

    # --- A21-A26: 返场/特殊/蓄力/独立/巧变/天气系别 ---
    pets = []
    used = set()
    for sname in ['过载回路', '充分燃烧', '魔能爆', '龙吟', '感电', '折射']:
        pet, _, _ = make_pet_by_skill(sname, exclude_pids=used)
        if pet:
            used.add(pet['_pet_form_id'])
            pets.append(pet)
    lineups.append(build_lineup(
        6, 'A21-A26 返场/特殊/蓄力/巧变',
        '测试 A21（返场）、A22（特殊机制）、A23（蓄力）、A24-A26 类技能。',
        pets[:6],
        ['过载回路：脱离 + 回合末返场', '充分燃烧：灼烧翻倍 + 立即触发',
         '魔能爆：按消耗能量加威力', '龙吟：蓄力后双攻+150%',
         '折射：按携带系别施加 18 种效果'],
    ))

    # ============================================================
    # B 类：需要应对触发
    # ============================================================

    # --- B1-B2: 应对状态 + 防御技能 ---
    pets = []
    used = set()
    for sname in ['偷袭', '吹炎', '防御', '守护咒', '有效预防', '泡沫幻影']:
        pet, _, _ = make_pet_by_skill(sname, exclude_pids=used)
        if pet:
            used.add(pet['_pet_form_id'])
            pets.append(pet)
    lineups.append(build_lineup(
        7, 'B1-B2 应对状态与防御技能',
        '测试 B1（应对状态效果）和 B2（防御/应对技能）。需配合通用对手阵容。',
        pets[:6],
        ['偷袭/吹炎：应对成功时威力翻倍', '防御：减伤 70%',
         '有效预防：减伤 50% + 应对攻击获先手+1', '使用通用对手阵容作为 team1'],
    ))

    # --- B3-B5: 应对防御/攻击类防御 ---
    pets = []
    used = set()
    for sname in ['放晴', '盛开', '麻痹', '潮汐', '集中', '掩护']:
        pet, _, _ = make_pet_by_skill(sname, exclude_pids=used)
        if pet:
            used.add(pet['_pet_form_id'])
            pets.append(pet)
    lineups.append(build_lineup(
        8, 'B3-B5 应对防御/攻击类防御',
        '测试 B3（应对防御类）、B4（应对攻击类防御）、B5（复杂新机制）。',
        pets[:6],
        ['放晴：光系威力+50%，应对防御改为+100%', '盛开：全技能威力+30，应对防御改为+60',
         '麻痹：敌方先手-1，应对防御额外双攻-70%', '使用通用对手阵容配合'],
    ))

    # ============================================================
    # C 类：需要特殊条件触发
    # ============================================================

    # --- C1-C5: 永久威力/能耗/条件威力/迸发 ---
    pets = []
    used = set()
    for sname in ['光能聚集', '吹火', '冲撞', '穿膛', '双联脉冲', '电弧']:
        pet, _, _ = make_pet_by_skill(sname, exclude_pids=used)
        if pet:
            used.add(pet['_pet_form_id'])
            pets.append(pet)
    lineups.append(build_lineup(
        9, 'C1-C5 永久威力/能耗/迸发',
        '测试 C1（永久威力提升）、C2（永久能耗变化）、C3（条件威力）、C5（迸发）。',
        pets[:6],
        ['光能聚集：使用其他草系后+60 威力', '吹火：使用后+20 威力',
         '冲撞：回合末能耗-1', '双联脉冲：迸发时额外释放一次', '电弧：迸发时+40 威力'],
    ))

    # --- C6-C11: 击败/传动/复制/体重/迅捷 ---
    pets = []
    used = set()
    for sname in ['吞噬', '坍缩', '钢铁洪流', '磁暴', '借用', '以重制重']:
        pet, _, _ = make_pet_by_skill(sname, exclude_pids=used)
        if pet:
            used.add(pet['_pet_form_id'])
            pets.append(pet)
    lineups.append(build_lineup(
        10, 'C6-C11 击败/传动/复制/体重',
        '测试 C6（击败触发）、C7（传动技能）、C8（技能复制）、C9（体重技能）。',
        pets[:6],
        ['吞噬：击败敌方后回复 6 能量', '坍缩：击败后魔攻+70%',
         '钢铁洪流：1 号位+90 威力（注意槽位）', '磁暴：1/3 号位+30 威力',
         '借用：随机变成己方其他精灵技能'],
    ))

    # ============================================================
    # D 类：引擎默认处理（随其他测试自动覆盖）
    # ============================================================

    pets = []
    used = set()
    for sname in ['猛烈撞击', '闪光', '光球', '火焰箭', '潮涌', '冰爪']:
        pet, _, _ = make_pet_by_skill(sname, exclude_pids=used)
        if pet:
            used.add(pet['_pet_form_id'])
            pets.append(pet)
    lineups.append(build_lineup(
        11, 'D 类 引擎默认处理',
        '测试 D 类（纯伤害/纯连击/纯优先度/字段驱动）技能。这些技能由引擎基础逻辑结算。',
        pets[:6],
        ['猛烈撞击/闪光/光球等：纯伤害技能，验证基础伤害结算',
         '这些技能无需特殊触发，释放即可验证'],
    ))

    # ============================================================
    # T1-T8: 特性测试
    # ============================================================

    # --- T1: 被动查询型 ---
    pets = []
    used = set()
    for trait in ['保守派', '囤积', '壮胆', '悲悯', '得寸进尺', '顺风']:
        pet, pname = make_pet_by_trait(trait, exclude_pids=used)
        if pet:
            used.add(pet['_pet_form_id'])
            pets.append(pet)
    lineups.append(build_lineup(
        12, 'T1 被动查询型特性',
        '测试 T1 类特性（被动查询型，通过 getConditionalStatBonus 等实时计算）。',
        pets[:6],
        ['保守派：总技能能耗<4 时双防+80%', '囤积：每有 1 能量双防+10%',
         '壮胆：队伍有虫系精灵时双攻+50%', '得寸进尺：雨天双攻+100%',
         '顺风：先手时威力+50%'],
    ))

    # --- T2: 入场触发型 ---
    pets = []
    used = set()
    for trait in ['最好的伙伴', '专注力', '全神贯注', '虫群鼓舞', '渴求', '电流刺激']:
        pet, pname = make_pet_by_trait(trait, exclude_pids=used)
        if pet:
            used.add(pet['_pet_form_id'])
            pets.append(pet)
    lineups.append(build_lineup(
        13, 'T2 入场触发型特性',
        '测试 T2 类特性（onSwitchIn / onFaintSwitchIn 入场触发）。',
        pets[:6],
        ['最好的伙伴：克制伤害后攻防速+20%', '专注力：入场首回合物攻+100%',
         '全神贯注：入场物攻+100%，每次行动-20%', '电流刺激：入场首次攻击+40 威力（迸发）'],
    ))

    # --- T3: 回合末触发型 ---
    pets = []
    used = set()
    for trait in ['毒蘑菇', '吸积盘', '散热', '地脉', '养分重吸收', '生长']:
        pet, pname = make_pet_by_trait(trait, exclude_pids=used)
        if pet:
            used.add(pet['_pet_form_id'])
            pets.append(pet)
    lineups.append(build_lineup(
        14, 'T3 回合末触发型特性',
        '测试 T3 类特性（onTurnEnd 回合末触发）。',
        pets[:6],
        ['毒蘑菇：回合末偷 1 能量', '吸积盘：回合末敌方+2 层星陨',
         '散热：入场前己方用火系技能+3 能量', '生长：回合末+12% 生命'],
    ))

    # --- T4: 受击/状态监听型 ---
    pets = []
    used = set()
    for trait in ['刺肤', '碰瓷', '毒牙', '耐活王', '仁心', '侵蚀']:
        pet, pname = make_pet_by_trait(trait, exclude_pids=used)
        if pet:
            used.add(pet['_pet_form_id'])
            pets.append(pet)
    lineups.append(build_lineup(
        15, 'T4 受击/状态监听型特性',
        '测试 T4 类特性（受击或状态变化时触发）。需配合通用对手阵容。',
        pets[:6],
        ['刺肤：每受 1 次攻击反击 50 威力', '碰瓷：用恶系技能后敌方-2 能量',
         '毒牙：敌方获得中毒时魔攻魔防-40%', '侵蚀：敌方每层中毒连击+1'],
    ))

    # --- T5-T6: 迅捷/换人离场型 ---
    pets = []
    used = set()
    for trait in ['快锤', '暴食', '飓风', '起飞加速', '快充', '洁癖']:
        pet, pname = make_pet_by_trait(trait, exclude_pids=used)
        if pet:
            used.add(pet['_pet_form_id'])
            pets.append(pet)
    lineups.append(build_lineup(
        16, 'T5-T6 迅捷/换人离场型特性',
        '测试 T5（迅捷型）和 T6（换人/离场型）特性。',
        pets[:6],
        ['快锤：换人入场当回合能耗<3 技能迅捷', '暴食：换人入场当回合龙系技能迅捷',
         '快充：离场+10 能量', '洁癖：离场后增益减益继承'],
    ))

    # --- T7-T8: 首领化/其他特殊型 ---
    pets = []
    used = set()
    for trait in ['乘风连击', '多人宿舍', '向心力', '正位宝剑', '盲拧', '化茧']:
        pet, pname = make_pet_by_trait(trait, exclude_pids=used)
        if pet:
            used.add(pet['_pet_form_id'])
            pets.append(pet)
    lineups.append(build_lineup(
        17, 'T7-T8 首领化/其他特殊型特性',
        '测试 T7（首领化型）和 T8（其他特殊型）特性。',
        pets[:6],
        ['乘风连击：用翼系技能后连击+1', '多人宿舍：能量可超上限',
         '向心力：1/2 号位传动 1 + 威力+30', '正位宝剑：仅可使用 1 号位',
         '化茧：致命伤害时+1 层萌化 + 免疫'],
    ))

    # ============================================================
    # 综合测试阵容
    # ============================================================

    # --- 综合测试：应对 + 传动 + 迸发 ---
    pets = []
    used = set()
    for sname in ['闪燃', '酶浓度调整', '齿轮切开', '超导', '吞噬', '钢钻']:
        pet, _, _ = make_pet_by_skill(sname, exclude_pids=used)
        if pet:
            used.add(pet['_pet_form_id'])
            pets.append(pet)
    lineups.append(build_lineup(
        18, '综合 应对+传动+迸发+击败',
        '综合测试 B 类应对、C5 迸发、C7 传动、C6 击败触发。',
        pets[:6],
        ['闪燃：应对状态时威力变 4 倍', '酶浓度调整：减伤 80% + 应对攻击回血',
         '齿轮切开：1/3 号位能耗-2（注意槽位）', '超导：迸发时能耗-1',
         '吞噬：击败后回 6 能量', '钢钻：威力=两侧技能和/3'],
    ))

    # --- 综合测试：印记 + 驱散 + 天气 ---
    pets = []
    used = set()
    for sname in ['星轨裂变', '超维投射', '焚毁', '食腐', '落雨', '假冒']:
        pet, _, _ = make_pet_by_skill(sname, exclude_pids=used)
        if pet:
            used.add(pet['_pet_form_id'])
            pets.append(pet)
    lineups.append(build_lineup(
        19, '综合 印记+驱散+天气+交换',
        '综合测试 A9 印记、A16 驱散、A20 天气、A19 交换。',
        pets[:6],
        ['星轨裂变：敌方+2 层星陨印记', '超维投射：敌方+4 层星陨印记',
         '焚毁：驱散敌方印记 + 物攻 + 层数×20%', '落雨：天气→雨天 8 回合',
         '假冒：自己 HP 比例变为敌方比例'],
    ))

    # --- 综合测试：萌化 + 奉献 + 脱离 ---
    pets = []
    used = set()
    for sname in ['退化', '甜心续航', '虫群智慧', '虫茧', '移花接木', '击鼓传花']:
        pet, _, _ = make_pet_by_skill(sname, exclude_pids=used)
        if pet:
            used.add(pet['_pet_form_id'])
            pets.append(pet)
    lineups.append(build_lineup(
        20, '综合 萌化+奉献+脱离',
        '综合测试 A12 萌化、A14 奉献、A15 脱离。',
        pets[:6],
        ['退化：敌方+1 层萌化', '甜心续航：双方+1 层萌化 + 回复 40% 生命',
         '虫群智慧：获得 2 次随机奉献', '移花接木：回复 15% 生命 + 脱离',
         '击鼓传花：脱离 + 增益继承'],
    ))

    # --- 综合测试：能耗修正 + 连击修正 ---
    pets = []
    used = set()
    for sname in ['聒噪', '操控', '蓄水', '热身运动', '暴风眼', '耀眼']:
        pet, _, _ = make_pet_by_skill(sname, exclude_pids=used)
        if pet:
            used.add(pet['_pet_form_id'])
            pets.append(pet)
    lineups.append(build_lineup(
        21, '综合 能耗修正+连击修正',
        '综合测试 A17 能耗修正、A13 连击修正。',
        pets[:6],
        ['聒噪：敌方全攻击技能能耗+2', '操控：敌方本回合技能能耗+7',
         '蓄水：下次技能能耗-6', '热身运动：连击+3',
         '暴风眼：连击+100%', '耀眼：敌方连击-4'],
    ))

    # --- 综合测试：条件威力 ---
    pets = []
    used = set()
    for sname in ['垂死反击', '碎冰冰', '牵连', '逆袭', '穿膛', '背袭']:
        pet, _, _ = make_pet_by_skill(sname, exclude_pids=used)
        if pet:
            used.add(pet['_pet_form_id'])
            pets.append(pet)
    lineups.append(build_lineup(
        22, '综合 条件威力技能',
        '综合测试 A11 和 C3 条件威力技能。',
        pets[:6],
        ['垂死反击：每失去 5% 生命 +5 威力', '碎冰冰：敌方每层冻结 +20 威力',
         '牵连：敌方每只力竭精灵 +30 威力', '逆袭：能耗每+1 +50 威力',
         '穿膛：敌方能量<=2 时 5 倍', '背袭：敌方能量=0 时 20 倍'],
    ))

    # --- 综合特性测试：T4 + T6 ---
    pets = []
    used = set()
    for trait in ['做噩梦', '下黑手', '加个雪球', '珊瑚骨', '孤傲', '防过载保护']:
        pet, pname = make_pet_by_trait(trait, exclude_pids=used)
        if pet:
            used.add(pet['_pet_form_id'])
            pets.append(pet)
    lineups.append(build_lineup(
        23, '综合 T4+T6 特性',
        '综合测试 T4 受击监听和 T6 换人/离场特性。',
        pets[:6],
        ['做噩梦：敌方换人后新精灵-3 能量', '下黑手：敌方换人后新精灵+5 层中毒',
         '加个雪球：敌方获得冻结时+2 层', '珊瑚骨：敌方离场时全技能能耗-3',
         '防过载保护：每次行动后脱离'],
    ))

    # --- 综合特性测试：T8 特殊型 ---
    pets = []
    used = set()
    for trait in ['大火球', '大雪球', '对流', '倾轧', '贪心算法', '守望星']:
        pet, pname = make_pet_by_trait(trait, exclude_pids=used)
        if pet:
            used.add(pet['_pet_form_id'])
            pets.append(pet)
    lineups.append(build_lineup(
        24, '综合 T8 特殊型特性',
        '综合测试 T8 其他特殊型特性。',
        pets[:6],
        ['大火球：用 2 次不同火系技能后免蓄力', '大雪球：用 2 次不同冰系技能后敌方+4 层冻结',
         '对流：能耗增加变降低', '倾轧：能耗变化效果影响翻倍',
         '贪心算法：1 号位传动 1 + 使用后敌方 6 层灼烧'],
    ))

    # ============================================================
    # T1 补充阵容：被动查询型特性（覆盖缺失特性）
    # ============================================================

    # --- T1 补充1: 力竭/生命/萌化/时间相关被动 ---
    pets = []
    used = set()
    for trait in ['悼亡', '嫁祸', '自由飘', '张弛有度', '绝对秩序', '惊吓']:
        pet, _ = make_pet_by_trait(trait, exclude_pids=used)
        if pet:
            used.add(pet['_pet_form_id'])
            pets.append(pet)
    lineups.append(build_lineup(
        25, 'T1 补充1 力竭/生命/萌化被动',
        '测试 T1 类被动查询型特性：力竭增益、生命损失、萌化、时间相关、抗性。',
        pets[:6],
        ['悼亡：双方每只力竭精灵双攻+30%', '嫁祸：每失去25%生命连击+2',
         '自由飘：每层萌化连击+2', '张弛有度：周末双攻+40%，其他时间双防+40%',
         '绝对秩序：受到非敌方系别攻击伤害-50%', '惊吓：攻击方能量=0时伤害归零'],
    ))

    # --- T1 补充2: 偏振/抗性/能耗相关被动 ---
    # 缩壳需防御技能；"国王"的威严/挺起胸脯需能耗为1的技能；不移需纯攻击；勇敢需能耗>3
    # 注意：CSV 中该特性名使用中文全角引号 \u201c\u201d（即 ""），不是 ASCII 引号
    pets = []
    used = set()
    for trait, triggers in [
        ('完全偏振', None),
        ('偏振', None),
        ('缩壳', ['防御']),            # 防御技能能耗-2
        ('\u201c国王\u201d的威严', None),  # 能耗为1的技能威力+50%（全角引号）
        ('不移', None),               # 无额外效果攻击技能威力+30%
        ('勇敢', None),               # 能耗>3的技能威力+40%
    ]:
        pet, _ = make_pet_by_trait(trait, skill_names=triggers, exclude_pids=used)
        if pet:
            used.add(pet['_pet_form_id'])
            pets.append(pet)
    lineups.append(build_lineup(
        26, 'T1 补充2 偏振/抗性/能耗被动',
        '测试 T1 类被动查询型特性：偏振抗性、防御能耗、威力修正。',
        pets[:6],
        ['完全偏振：抵抗携带技能系别的攻击', '偏振：受到携带系别伤害-40%',
         '缩壳：防御技能能耗-2', '\u201c国王\u201d的威严：能耗为1的技能威力+50%',
         '不移：无额外效果攻击技能威力+30%', '勇敢：能耗>3的技能威力+40%'],
    ))

    # --- T1 补充3: 系别威力/印记相关被动 ---
    # 观星需地系技能；冻土需冰系+地系技能；共鸣需虫鸣技能；涂鸦需非本系技能
    pets = []
    used = set()
    for trait, triggers in [
        ('观星', None),               # 敌方每层星陨地系威力+15%
        ('坠星', None),               # 敌方每层星陨全技能威力+15%
        ('冻土', None),               # 每携带1个冰系技能地系威力+10%
        ('目空', None),               # 非光系技能威力+25%
        ('涂鸦', None),               # 使用非本系技能威力+50%
        ('共鸣', ['虫鸣']),           # 携带的虫鸣技能威力+20
    ]:
        pet, _ = make_pet_by_trait(trait, skill_names=triggers, exclude_pids=used)
        if pet:
            used.add(pet['_pet_form_id'])
            pets.append(pet)
    lineups.append(build_lineup(
        27, 'T1 补充3 系别威力/印记被动',
        '测试 T1 类被动查询型特性：星陨印记、系别威力、非本系威力。',
        pets[:6],
        ['观星：敌方每层星陨地系威力+15%', '坠星：敌方每层星陨全技能威力+15%',
         '冻土：每携带1个冰系技能地系威力+10%', '目空：非光系技能威力+25%',
         '涂鸦：使用非本系技能威力+50%', '共鸣：携带的虫鸣技能威力+20'],
    ))

    # --- T1 补充4: 先手/能耗/血脉相关被动 ---
    pets = []
    used = set()
    for trait in ['破空', '冰钻', '月光审判', '绒粉星光']:
        pet, _ = make_pet_by_trait(trait, exclude_pids=used)
        if pet:
            used.add(pet['_pet_form_id'])
            pets.append(pet)
    lineups.append(build_lineup(
        28, 'T1 补充4 先手/能耗/血脉被动',
        '测试 T1 类被动查询型特性：先手威力、能耗威力、血脉克制。',
        pets[:6],
        ['破空：先手时威力+75%', '冰钻：敌方技能总能耗每点威力+10%',
         '月光审判：敌方首领血脉时威力+100%', '绒粉星光：敌方非本系血脉时威力+100%'],
    ))

    # ============================================================
    # T2 补充阵容：入场触发型特性（覆盖缺失特性）
    # ============================================================

    # --- T2 补充1: 偷能量/使用次数/蓄电池 ---
    pets = []
    used = set()
    for trait in ['小偷小摸', '大捞一笔', '噼啪！', '蓄电池', '守护者', '图书守卫者']:
        pet, _ = make_pet_by_trait(trait, exclude_pids=used)
        if pet:
            used.add(pet['_pet_form_id'])
            pets.append(pet)
    lineups.append(build_lineup(
        29, 'T2 补充1 偷能量/使用次数/入场增益',
        '测试 T2 类入场触发型特性：偷能量、使用次数+1、入场增益、魔力条件。',
        pets[:6],
        ['小偷小摸：入场偷所有敌方2能量', '大捞一笔：回合末偷所有敌方2能量',
         '噼啪！：入场首次行动使用次数+1', '蓄电池：每入场1次双攻+20%',
         '守护者：己方其他精灵每层萌化全技能能耗-1', '图书守卫者：魔力=1时双攻+50%'],
    ))

    # --- T2 补充2: 入场条件触发 ---
    pets = []
    used = set()
    for trait in ['构装契约者', '铃兰晚钟', '野性感官', '斗技']:
        pet, _ = make_pet_by_trait(trait, exclude_pids=used)
        if pet:
            used.add(pet['_pet_form_id'])
            pets.append(pet)
    lineups.append(build_lineup(
        30, 'T2 补充2 入场条件/应对增强',
        '测试 T2 类入场触发型特性：魔力条件、生命损失、应对后增强。',
        pets[:6],
        ['构装契约者：敌方魔力=1时双防+50%', '铃兰晚钟：首次入场失去一半生命',
         '野性感官：应对成功后下次先手+1', '斗技：应对成功后全技能威力永久+20'],
    ))

    # --- T2 补充3: 系别技能增强（需队友配合） ---
    # 水翼飞升/水翼推进需队友用水系；定向精炼需队友用防御技能；
    # 身经百练需队友应对；蒸汽膨胀需队友用火系；渗透需队友用武/地系；拨浪鼓需队友用状态技能
    pets = []
    used = set()
    for trait in ['水翼飞升', '定向精炼', '身经百练', '蒸汽膨胀', '渗透', '拨浪鼓']:
        pet, _ = make_pet_by_trait(trait, exclude_pids=used)
        if pet:
            used.add(pet['_pet_form_id'])
            pets.append(pet)
    lineups.append(build_lineup(
        31, 'T2 补充3 系别技能增强',
        '测试 T2 类入场触发型特性：队友使用特定系别技能后入场增强。需队友配合触发。',
        pets[:6],
        ['水翼飞升：队友用水系后入场能耗-1+0能耗威力+30%', '定向精炼：队友用防御技能后入场机械/地系威力+10%',
         '身经百练：队友应对后入场水/武系威力+20%', '蒸汽膨胀：队友用火系后入场威力+10',
         '渗透：队友用武/地系后入场攻防+5%', '拨浪鼓：队友用状态技能后入场毒/萌系威力+10'],
    ))

    # --- T2 补充4: 水翼推进/洄游 ---
    pets = []
    used = set()
    for trait in ['水翼推进', '洄游']:
        pet, _ = make_pet_by_trait(trait, exclude_pids=used)
        if pet:
            used.add(pet['_pet_form_id'])
            pets.append(pet)
    lineups.append(build_lineup(
        32, 'T2 补充4 水翼推进/洄游',
        '测试 T2 类入场触发型特性：水系队友触发、蓄力触发。',
        pets[:6],
        ['水翼推进：队友用水系后入场全技能能耗-1', '洄游：每次蓄力全技能能耗永久-1'],
    ))

    # ============================================================
    # T3 补充阵容：回合末触发型特性（覆盖缺失特性）
    # ============================================================

    # --- T3 补充1: 入场前系别技能/能量回复 ---
    pets = []
    used = set()
    for trait in ['慢热型', '打雪仗', '养分内循环', '警惕', '奔波命']:
        pet, _ = make_pet_by_trait(trait, exclude_pids=used)
        if pet:
            used.add(pet['_pet_form_id'])
            pets.append(pet)
    lineups.append(build_lineup(
        33, 'T3 补充1 入场前系别/能量/脱离',
        '测试 T3 类回合末触发型特性：入场前系别技能回复、能量回复、脱离。',
        pets[:6],
        ['慢热型：入场前己方应对成功+5能量', '打雪仗：入场前己方用冰系技能+3能量',
         '养分内循环：回合末+6能量', '警惕：回合末能量=0时脱离',
         '奔波命：用防御技能后回合末脱离'],
    ))

    # --- T3 补充2: 印记/奉献/偷取 ---
    pets = []
    used = set()
    for trait in ['腐植循环', '扫拖一体', '花精灵', '特殊清洁场景']:
        pet, _ = make_pet_by_trait(trait, exclude_pids=used)
        if pet:
            used.add(pet['_pet_form_id'])
            pets.append(pet)
    lineups.append(build_lineup(
        34, 'T3 补充2 印记/奉献/偷取',
        '测试 T3 类回合末触发型特性：回复联动、印记驱散、奉献、偷取印记。',
        pets[:6],
        ['腐植循环：每回复1能量+5%生命', '扫拖一体：回合末驱散敌方1层印记+1次奉献',
         '花精灵：回合末己方1次随机奉献', '特殊清洁场景：回合末偷敌方1层印记'],
    ))

    # --- T3 补充3: 对比/能耗触发 ---
    # 三鼓作气/鼓气需能耗为3的技能
    pets = []
    used = set()
    for trait in ['合拍', '三鼓作气', '鼓气']:
        pet, _ = make_pet_by_trait(trait, exclude_pids=used)
        if pet:
            used.add(pet['_pet_form_id'])
            pets.append(pet)
    lineups.append(build_lineup(
        35, 'T3 补充3 对比/能耗触发',
        '测试 T3 类回合末触发型特性：技能对比、能耗为3触发。',
        pets[:6],
        ['合拍：与敌方技能相似时物攻物防+20%', '三鼓作气：用能耗3技能时攻防永久+20%',
         '鼓气：用能耗3技能时攻防+20%'],
    ))

    # ============================================================
    # T4 补充阵容：受击/状态监听型特性（覆盖缺失特性）
    # ============================================================

    # --- T4 补充1: 能耗/冻结/灼烧监听 ---
    # 捉迷藏需施加冻结技能；煤渣草需灼烧相关
    pets = []
    used = set()
    for trait, triggers in [
        ('石天平', None),             # 技能能耗>敌方能量时敌方失去差值
        ('捉迷藏', ['暴风雪']),       # 使敌方获得冻结时全技能能耗+1
        ('煤渣草', None),             # 所有灼烧衰减变增长
        ('灰色肖像', None),           # 攻击使敌方减益+3层
        ('复方汤剂', None),           # 回合末中毒触发次数+1
        ('变形活画', None),           # 攻击时敌方每层增益+10%威力
    ]:
        pet, _ = make_pet_by_trait(trait, skill_names=triggers, exclude_pids=used)
        if pet:
            used.add(pet['_pet_form_id'])
            pets.append(pet)
    lineups.append(build_lineup(
        36, 'T4 补充1 能耗/冻结/灼烧监听',
        '测试 T4 类受击/状态监听型特性：能耗差、冻结附加、灼烧衰减、减益增幅。',
        pets[:6],
        ['石天平：技能能耗>敌方能量时敌方失去差值', '捉迷藏：使敌方获得冻结时全技能能耗+1',
         '煤渣草：所有灼烧衰减变增长', '灰色肖像：攻击使敌方减益+3层',
         '复方汤剂：回合末中毒触发次数+1', '变形活画：敌方每层增益+10%威力'],
    ))

    # --- T4 补充2: 中毒水系触发 ---
    # 扩散侵蚀/溶解扩散/溶解腐蚀需水系技能；高浓生物碱用任意技能
    pets = []
    used = set()
    for trait, triggers in [
        ('扩散侵蚀', ['水弹枪']),     # 用水系技能后敌方中毒（层数=中毒印记×2）
        ('溶解扩散', ['水弹枪']),     # 每携带1个毒系技能水系+1层中毒
        ('溶解腐蚀', ['水弹枪']),     # 每携带1个毒系技能水系+2层中毒
        ('高浓生物碱', None),         # 用技能时敌方+2层中毒
    ]:
        pet, _ = make_pet_by_trait(trait, skill_names=triggers, exclude_pids=used)
        if pet:
            used.add(pet['_pet_form_id'])
            pets.append(pet)
    lineups.append(build_lineup(
        37, 'T4 补充2 中毒水系触发',
        '测试 T4 类受击/状态监听型特性：水系技能触发中毒、技能附加中毒。',
        pets[:6],
        ['扩散侵蚀：用水系后敌方中毒（层数=中毒印记×2）', '溶解扩散：每携带1个毒系技能水系+1层中毒',
         '溶解腐蚀：每携带1个毒系技能水系+2层中毒', '高浓生物碱：用技能时敌方+2层中毒'],
    ))

    # ============================================================
    # T5 补充阵容：迅捷型特性（覆盖缺失特性）
    # ============================================================

    # --- T5 补充: 相争/翼轴 ---
    pets = []
    used = set()
    for trait in ['相争', '翼轴']:
        pet, _ = make_pet_by_trait(trait, exclude_pids=used)
        if pet:
            used.add(pet['_pet_form_id'])
            pets.append(pet)
    lineups.append(build_lineup(
        38, 'T5 补充 相争/翼轴',
        '测试 T5 类迅捷型特性：首次使用技能迅捷、1号位迅捷+传动。',
        pets[:6],
        ['相争：本场首次使用的技能获得迅捷', '翼轴：1号位技能获得迅捷和传动1'],
    ))

    # ============================================================
    # T6 补充阵容：换人/离场型特性（覆盖缺失特性）
    # ============================================================

    # --- T6 补充1: 离场后新精灵强化 ---
    pets = []
    used = set()
    for trait in ['茶多酚', '吉利丁片', '美拉德反应', '木桶戏法', '哨兵', '御驾亲征']:
        pet, _ = make_pet_by_trait(trait, exclude_pids=used)
        if pet:
            used.add(pet['_pet_form_id'])
            pets.append(pet)
    lineups.append(build_lineup(
        39, 'T6 补充1 离场强化/哨兵/御驾',
        '测试 T6 类换人/离场型特性：离场后新精灵强化、哨兵脱离、力竭扣魔力。',
        pets[:6],
        ['茶多酚：离场后新精灵+20%生命+免疫寄生', '吉利丁片：离场后新精灵双防+20%+免疫冻结',
         '美拉德反应：离场后新精灵双攻+20%+免疫灼烧', '木桶戏法：离场后新精灵木桶状态',
         '哨兵：回合开始若敌方能击败自己则速度+50+脱离', '御驾亲征：力竭时扣4魔力'],
    ))

    # --- T6 补充2: 应对回满变棋绮 ---
    pets = []
    used = set()
    for trait in ['腾挪', '保卫', '好象坏象']:
        pet, _ = make_pet_by_trait(trait, exclude_pids=used)
        if pet:
            used.add(pet['_pet_form_id'])
            pets.append(pet)
    lineups.append(build_lineup(
        40, 'T6 补充2 应对回满变棋绮',
        '测试 T6 类换人/离场型特性：应对后回满状态变为棋绮后。需配合通用对手阵容。',
        pets[:6],
        ['腾挪：攻击技能应对1次后回满+变棋绮后', '保卫：防御技能应对2次后回满+变棋绮后',
         '好象坏象：状态技能应对1次后回满+变棋绮后'],
    ))

    # ============================================================
    # T7 补充阵容：首领化型特性（覆盖缺失特性）
    # ============================================================

    # --- T7 补充: 地脉馈赠/夺目 ---
    pets = []
    used = set()
    for trait in ['地脉馈赠', '夺目']:
        pet, _ = make_pet_by_trait(trait, exclude_pids=used)
        if pet:
            used.add(pet['_pet_form_id'])
            pets.append(pet)
    lineups.append(build_lineup(
        41, 'T7 补充 地脉馈赠/夺目',
        '测试 T7 类首领化型特性：首领化+10能量、首领化+3随机技能。',
        pets[:6],
        ['地脉馈赠：首领化+10能量+地系技能累积', '夺目：首领化+3随机技能+非光系威力+25%'],
    ))

    # ============================================================
    # T8 补充阵容：其他特殊型特性（覆盖缺失特性）
    # ============================================================

    # --- T8 补充1: 连击/位置/印记/蓄力相关 ---
    pets = []
    used = set()
    for trait in ['无差别过滤', '宝剑王牌', '吟游之弦', '游弋', '稀兽花宝']:
        pet, _ = make_pet_by_trait(trait, exclude_pids=used)
        if pet:
            used.add(pet['_pet_form_id'])
            pets.append(pet)
    lineups.append(build_lineup(
        42, 'T8 补充1 连击/位置/印记/蓄力',
        '测试 T8 类其他特殊型特性：连击固定、位置限制、印记共存、蓄力扩展。',
        pets[:6],
        ['无差别过滤：所有精灵连击固定为2', '宝剑王牌：仅可使用1号和3号位技能',
         '吟游之弦：印记不替换同时生效', '游弋：蓄力时可使用任一携带技能+双防+100%',
         '稀兽花宝：根据血脉入场获得不同效果'],
    ))

    # --- T8 补充2: 系别转换/击败触发 ---
    # 灵魂灼伤需冰系+火系技能；展翅需普通系技能
    pets = []
    used = set()
    for trait in ['展翅', '灵魂灼伤', '付给恶魔的赎价', '振奋虫心']:
        pet, _ = make_pet_by_trait(trait, exclude_pids=used)
        if pet:
            used.add(pet['_pet_form_id'])
            pets.append(pet)
    lineups.append(build_lineup(
        43, 'T8 补充2 系别转换/击败触发',
        '测试 T8 类其他特殊型特性：普通系变翼系、冰火互换、击败扣魔力、击败奉献。',
        pets[:6],
        ['展翅：普通系变翼系+后手受伤+25%', '灵魂灼伤：冰系+4层灼烧，火系+2层冻结',
         '付给恶魔的赎价：击败敌方时敌方-1魔力/被击败时自己-1魔力', '振奋虫心：击败敌方后己方5次奉献'],
    ))

    # ============================================================
    # 其他独立特性补充阵容（覆盖未在 T1-T8 分类的已实现特性）
    # ============================================================

    # --- 独立特性1: 系别技能触发型（使用特定系别技能后生效） ---
    # 氧循环/深层氧循环需草系技能；爆燃/助燃需火系技能；浪潮/浸润需水系技能
    pets = []
    used = set()
    for trait, triggers in [
        ('氧循环', ['光合作用']),     # 使用草系技能后回复10%生命
        ('深层氧循环', ['光合作用']), # 使用草系技能后回复15%生命
        ('爆燃', ['火焰箭']),         # 使用火系技能后双攻+30%
        ('浪潮', ['潮涌']),           # 使用水系技能后全技能能耗-2
        ('浸润', ['潮涌']),           # 使用水系技能后全技能能耗-1
        ('助燃', ['火焰箭']),         # 使用火系技能后双攻+20%
    ]:
        pet, _ = make_pet_by_trait(trait, skill_names=triggers, exclude_pids=used)
        if pet:
            used.add(pet['_pet_form_id'])
            pets.append(pet)
    lineups.append(build_lineup(
        44, '独立特性1 系别技能触发型',
        '测试使用特定系别技能后触发的特性：草系回血、火系增攻、水系降能耗。',
        pets[:6],
        ['氧循环：使用草系技能后回复10%生命', '深层氧循环：使用草系技能后回复15%生命',
         '爆燃：使用火系技能后双攻+30%', '浪潮：使用水系技能后全技能能耗-2',
         '浸润：使用水系技能后全技能能耗-1', '助燃：使用火系技能后双攻+20%'],
    ))

    # --- 独立特性2: 入场复制/巧变/能耗型 ---
    # 盲从需复写/借用/取念技能；换碟需音波弹/音爆/金属噪音/午夜噪音
    pets = []
    used = set()
    for trait, triggers in [
        ('衡量', None),               # 入场复制敌方增益
        ('盲从', ['借用']),           # 可携带多个复写/借用/取念+非幻系能耗-2
        ('留学生', None),             # 全技能能耗+2+可学全部攻击技能石
        ('魔术帽', None),             # 双方技能获得巧变：同系别
        ('天通地明', None),           # 敌方污染血脉时威力+100%
        ('换碟', ['音爆']),           # 音波弹/音爆/金属噪音/午夜噪音威力提升+巧变
    ]:
        pet, _ = make_pet_by_trait(trait, skill_names=triggers, exclude_pids=used)
        if pet:
            used.add(pet['_pet_form_id'])
            pets.append(pet)
    lineups.append(build_lineup(
        45, '独立特性2 入场复制/巧变/能耗',
        '测试入场复制、巧变、能耗修正、血脉克制类特性。',
        pets[:6],
        ['衡量：入场复制敌方增益', '盲从：可携带多个复写/借用/取念+非幻系能耗-2',
         '留学生：全技能能耗+2+可学全部攻击技能石', '魔术帽：双方技能获得巧变：同系别',
         '天通地明：敌方污染血脉时威力+100%', '换碟：音波弹等威力提升+巧变：同系别'],
    ))

    # --- 独立特性3: 回复反转/能量分配/随机精灵 ---
    # 搜刮需聚能技能；戏耍需回复技能
    pets = []
    used = set()
    for trait, triggers in [
        ('戏耍', ['休息回复']),       # 自己回复生命变为敌方扣除等量
        ('搜刮', ['聚能']),           # 敌方用聚能或换精灵时入场魔攻+20%
        ('系统发育', None),           # 获得能量/生命时随机分配给场下
        ('星地善良', None),           # 回合末己方能量=0时替换
        ('狂欢开始', None),           # 背包变化随机精灵+克制伤害+25%
        ('拉拉队长', None),           # 萌化状态下再获得萌化会解除
    ]:
        pet, _ = make_pet_by_trait(trait, skill_names=triggers, exclude_pids=used)
        if pet:
            used.add(pet['_pet_form_id'])
            pets.append(pet)
    lineups.append(build_lineup(
        46, '独立特性3 回复反转/能量分配/随机',
        '测试回复反转、能量分配、随机精灵、萌化解除类特性。',
        pets[:6],
        ['戏耍：自己回复生命变为敌方扣除等量', '搜刮：敌方用聚能或换精灵时入场魔攻+20%',
         '系统发育：获得能量/生命时随机分配给场下', '星地善良：回合末己方能量=0时替换',
         '狂欢开始：背包变化随机精灵+克制伤害+25%', '拉拉队长：萌化状态下再获得萌化会解除'],
    ))

    # --- 独立特性4: 迸发/电系/状态技能相关 ---
    # 生物电需电系技能；泛音列需状态技能
    pets = []
    used = set()
    for trait, triggers in [
        ('泛音列', ['假寐']),         # 使用状态技能后敌方获得聒噪效果3回合
        ('生物电', ['球状闪电']),     # 携带的电系技能获得迸发：能耗-2
        ('超级电池', None),           # 每入场1次双攻永久+30%
        ('连续负荷', None),           # 迸发效果延长1回合
        ('月牙雪糕', None),           # 攻击时敌方每层冻结视为1层额外星陨印记
        ('冰封', None),               # 在场时敌方全技能能耗+1（特性版）
    ]:
        pet, _ = make_pet_by_trait(trait, skill_names=triggers, exclude_pids=used)
        if pet:
            used.add(pet['_pet_form_id'])
            pets.append(pet)
    lineups.append(build_lineup(
        47, '独立特性4 迸发/电系/状态',
        '测试状态技能触发、电系迸发、入场增益、迸发延长、冻结联动类特性。',
        pets[:6],
        ['泛音列：使用状态技能后敌方获得聒噪效果3回合', '生物电：携带的电系技能获得迸发：能耗-2',
         '超级电池：每入场1次双攻永久+30%', '连续负荷：迸发效果延长1回合',
         '月牙雪糕：攻击时敌方每层冻结视为1层额外星陨印记', '冰封：在场时敌方全技能能耗+1'],
    ))

    # --- 独立特性5: 预警/打断/先手相关 ---
    # 注意：气势一击是技能名（条件威力技能，id=314），不是特性名，需用 make_pet_by_skill
    pets = []
    used = set()
    for trait in ['威慑', '逐魂鸟', '预警', '先知', '咔咔冲刺']:
        pet, _ = make_pet_by_trait(trait, exclude_pids=used)
        if pet:
            used.add(pet['_pet_form_id'])
            pets.append(pet)
    # 气势一击是条件威力技能（非特性），单独用 make_pet_by_skill 查找能学习该技能的精灵
    pet, _, _ = make_pet_by_skill('气势一击', exclude_pids=used)
    if pet:
        used.add(pet['_pet_form_id'])
        pets.append(pet)
    lineups.append(build_lineup(
        48, '独立特性5 预警/打断/先手',
        '测试打断冷却、低能耗免疫、预警速度、先手连击类特性及条件威力技能。',
        pets[:6],
        ['威慑：打断敌方时被打断技能进入2回合冷却', '逐魂鸟：能耗<=1的攻击技能无法对自己造成伤害',
         '预警：敌方技能足够击败自己时回合开始速度+50', '先知：敌方技能足够击败自己时回合开始速度+50+双攻+50%',
         '气势一击：若上回合应对成功本次威力+180', '咔咔冲刺：若先于敌方行动行动后连击+1'],
    ))

    # --- 独立特性6: 条件威力技能（换人/生命/能量/上回合条件） ---
    # 注意：回旋踢/当头棒喝/草虫冲击/筛管奔流/触底强击/见招拆招 均为"条件威力"类技能名，
    # 不是特性名，因此使用 make_pet_by_skill 查找能学习该技能的精灵。
    pets = []
    used = set()
    for skill_name in [
        '回旋踢',             # 敌方换人时威力翻倍
        '当头棒喝',           # 敌方换人时威力+100
        '草虫冲击',           # 敌方换人时威力+50+无视抵抗
        '筛管奔流',           # 生命>80%时威力+75
        '触底强击',           # 能量耗尽时威力+120
        '见招拆招',           # 上回合用状态技能时威力+55
    ]:
        pet, _, _ = make_pet_by_skill(skill_name, exclude_pids=used)
        if pet:
            used.add(pet['_pet_form_id'])
            pets.append(pet)
    lineups.append(build_lineup(
        49, '独立特性6 条件威力技能',
        '测试条件威力类技能：换人触发、生命条件、能量耗尽、上回合技能条件。',
        pets[:6],
        ['回旋踢：敌方换人时威力翻倍', '当头棒喝：敌方换人时威力+100',
         '草虫冲击：敌方换人时威力+50+无视抵抗', '筛管奔流：生命>80%时威力+75',
         '触底强击：能量耗尽时威力+120', '见招拆招：上回合用状态技能时威力+55'],
    ))

    # --- T8 补充3: 双向光速/陨落/契约的形状（原 TODO 特性，已实现） ---
    # 双向光速：回合末效果触发次数+1；陨落：回合末效果触发次数-1（绝对优先）
    # 契约的形状：根据咕噜球类型入场获得不同效果（需在调试页面手动设置 ballType）
    # 补充毒蘑菇/吸积盘/散热作为回合末效果观察点，验证双向光速/陨落的影响
    pets = []
    used = set()
    for trait in ['双向光速', '陨落', '契约的形状', '毒蘑菇', '吸积盘', '散热']:
        pet, _ = make_pet_by_trait(trait, exclude_pids=used)
        if pet:
            used.add(pet['_pet_form_id'])
            pets.append(pet)
    lineups.append(build_lineup(
        50, 'T8 补充3 双向光速/陨落/契约的形状',
        '测试回合末触发次数修饰（双向光速+1/陨落-1绝对优先）及咕噜球入场效果。',
        pets[:6],
        ['双向光速：在场时所有回合末效果触发次数+1（灼烧/中毒/偷能量等tick额外1次）',
         '陨落：在场时双方回合末效果不触发（陨落绝对优先，与双向光速同时在场时triggerCount=0）',
         '契约的形状：根据咕噜球类型入场获得不同效果（需在调试页面手动设置ballType）',
         '毒蘑菇/吸积盘/散热：作为回合末效果观察点，验证双向光速/陨落的影响'],
    ))

    # 生成文档
    output_path = os.path.join(
        os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
        'temp_references', 'docs', '测试阵容码.md'
    )
    generate_markdown(lineups, output_path)

    # 打印统计
    print(f'\n统计:')
    print(f'  阵容总数: {sum(1 for lp in lineups if lp is not None)}')
    total_pets = sum(len(lp['pets']) for lp in lineups if lp is not None)
    print(f'  宠物总数: {total_pets}')
    total_warnings = sum(len(lp['warnings']) for lp in lineups if lp is not None)
    if total_warnings > 0:
        print(f'  警告数: {total_warnings}')
        for lp in lineups:
            if lp and lp['warnings']:
                print(f'    [{lp["id"]}] {lp["title"]}:')
                for w in lp['warnings']:
                    print(f'      - {w}')


if __name__ == '__main__':
    main()
