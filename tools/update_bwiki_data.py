#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
update_bwiki_data.py
从 Bwiki 抓取核心数据（精灵/技能/关联） — 两阶段写入。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
工作流（两阶段）
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

阶段 0: 快速预检（可选，不抓详情页/不下载资源/不写 DB）
  python tools/update_bwiki_data.py --check-missing
  输出: reports/missing_pets_{ts}.md（缺失精灵/形态对比报告，1 个请求秒级完成）

阶段 1: Dry-run 差异分析（不写入 DB）
  python tools/update_bwiki_data.py --dry-run
  python tools/update_bwiki_data.py --dry-run --pokedex-no 1   # 只处理指定编号
  python tools/update_bwiki_data.py --dry-run --skip-assets    # 跳过图片下载
  输出: reports/bwiki_diff_{ts}.md + reports/bwiki_checklist.yaml
  默认同时下载图片资源到缓存（阶段 3），使 confirm/assets 阶段无需访问网络

阶段 2: 人工审阅后按确认清单写入 DB（单事务）
  python tools/update_bwiki_data.py --confirm reports/bwiki_checklist.yaml

缓存机制（默认启用，--no-cache 禁用）：
  dry-run 时抓取的页面 + 解析后数据缓存到 tools/cache/bwiki/，
  confirm 阶段从缓存加载（秒级），避免重复抓取 Bwiki。
  缓存在阶段 2.5（进化链）+ 2.6（身高体重）完成后保存，确保数据完整。
  缓存失效时（版本不匹配/文件缺失）自动回退到重新抓取。

与 import_bindata_to_db.py 形成对称结构：
  - import_bindata_to_db.py：BinData 主源（pak-public-kit 数据提取 JSON）
  - update_bwiki_data.py   ：Bwiki 备源（wiki.biligame.com 抓取 HTML）

字段合并策略（三类，与 import_bindata_to_db.py 一致）:
  A 类（Bwiki 覆盖）: 种族值/描述/进化阶段/身高体重/icon_url/星光值/种族资质总和/
                      性别比例/蛋组/特长概率表/课题任务等核心+备用字段
  B 类（保留 DB 现值）: 立绘路径/形态UID/资源URL等手动修正字段
  C 类（红线字段，变更需人工确认）:
    - 三字段身份红线: pokedex_no/pet_name/form_name
    - 属性红线: primary_type/secondary_type（Bwiki 属性变更视为假数据，默认不写入）

数据抓取流程:
  阶段 1.5: 从「精灵筛选」页面检测新增精灵（按 pokedex_no 识别）
  阶段 2  : 逐精灵抓取 bwiki_link + ?action=raw 模板，解析数据
            （含 find_pet_head_icon() 提取头像 URL）
  阶段 2.5: 构建进化链（设置 evolution_stage）
  阶段 2.6: 身高/体重双源填充（PETBASE_CONF.json > Bwiki HTML > 跳过）
  阶段 3  : 下载图片资源到缓存（立绘/头像/技能图标/属性图标，
            命名与 update_bwiki_assets 一致；--skip-assets 可跳过）
            复用 bwiki_common 底层函数 + update_bwiki_assets.download_type_icons

安全保证:
  - 单事务写入（BEGIN/COMMIT/ROLLBACK），异常自动回滚
  - 红线字段变更仅在 bwiki_checklist.yaml 中 confirmed: true 时才写入
  - 手动修正字段保留不动（B 类）
  - 数据一致时跳过 UPDATE
  - dry-run 不写 DB；阶段 3 仅下载图片到 assets/缓存，资产路径回写由
    update_bwiki_assets.py 在 assets 阶段负责

依赖: bwiki_common.py（同目录共享模块）+ requests + beautifulsoup4

文档: temp_references/docs/数据包维护发布流程_重构方案.md
"""

import argparse
import hashlib
import json
import logging
import os
import random
import re
import sqlite3
import sys
import time
from datetime import datetime
from pathlib import Path

# ══════════════════════════════════════════════════════════════
# 模块导入：确保能导入同目录下的 bwiki_common
# ══════════════════════════════════════════════════════════════
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from bwiki_common import (
    setup_logging, sanitize_filename, create_session, fetch_page,
    parse_raw_template, parse_basic_info_from_html, parse_pet_filter_page,
    parse_skills_from_html, migrate_schema, _norm, ErrorStats,
    find_pet_head_icon,
    # ★ nrc 新站解析器（2026-09-11）：精灵图鉴自适应入口 + 详情页解析 + 图标提取。
    # parse_pet_catalog_page 内部优先走 nrc（parse_nrc_pet_catalog），
    # 仅在 nrc 解析为空时回退旧站 parse_pet_filter_page —— 承接
    # PET_FILTER_URL 已切换为 nrc 精灵图鉴的现状。
    parse_pet_catalog_page, parse_nrc_pet_detail,
    # ★ nrc S5 新模板详情页解析器（2026-11-01）：S5 精灵页整体换模板
    # （div.sd-page.roco-dex / sd-p-* 类名），旧解析器对其返回 {}。
    # 输出与 parse_nrc_pet_detail 同构，调用点按「旧空 → 试新」串接。
    parse_sd_pet_detail,
    nrc_find_pet_head_icon, nrc_find_skill_icons, nrc_find_pet_sprites,
    # nrc 技能卡 → 旧站技能口径归一化（复用 derive_skill_flags，判定口径唯一）
    normalize_nrc_skill,
    # nrc 技能图鉴（579 卡，提供技能赛季）→ 用于回填 skills.season
    parse_nrc_skill_catalog,
    # 身高/体重文本范围解析（nrc 胶囊文本为纯数值 "0.54~0.78" / "5.5~7"）
    parse_range_value,
    # 身高/体重数据源决策与单位转换工具函数
    is_petbase_hw_placeholder, convert_bwiki_hw_to_db, is_valid_hw,
    extract_hw_from_petdata, normalize_pet_name_for_hw,
    # 资源下载底层构建块（dry-run 阶段 3 复用，确保与 update_bwiki_assets
    # 的 URL 提取 / 文件下载 / 拼音命名完全一致）
    find_pet_sprites, download_file, normalize_pinyin,
    TYPE_CN_TO_EN, TYPE_EN_TO_CN, LEARN_METHOD_MAP, PET_FILTER_URL,
    NRC_URL_SKILLS,
    DEFAULT_DB, PROJECT_ROOT, REQUEST_DELAY_MIN, REQUEST_DELAY_MAX,
    ROMAN_NUMERALS,
    # 资源目录常量（与 update_bwiki_assets 共用同一来源，避免路径硬编码漂移）
    SPRITES_DIR, ICONS_SKILL_DIR, ICONS_TYPE_LARGE_DIR, ICONS_TYPE_SMALL_DIR,
)
from bwiki_cache import BwikiCache, serialize_tuple_dict, deserialize_tuple_dict


# ══════════════════════════════════════════════════════════════
# 路径常量
# ══════════════════════════════════════════════════════════════

_SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
DEFAULT_REPORT_DIR = os.path.join(_SCRIPT_DIR, 'reports')


# ══════════════════════════════════════════════════════════════
# v37 内容哈希 UID 生成
# ══════════════════════════════════════════════════════════════
# 与 export_db_to_packet_v37.py / import_bindata_v37.py /
# Dart 端 PacketImporter.computeSkillUid / computeFormUid 完全一致。
# 用于 Bwiki 新增记录（无游戏内部 ID）时生成确定性 UID。
# 幂等性：相同核心字段 → 相同 UID，重复写入不会产生冲突。

def compute_skill_uid(name, skill_type, category):
    """计算技能的内容哈希 skill_uid。

    与 Dart 端 PacketImporter.computeSkillUid 完全一致：
    SHA-256(f"{name}|{type}|{category}") 前 16 位十六进制字符串。

    仅使用语义不变的核心字段（名称/属性/分类），
    保证同一技能跨数据包版本稳定。
    """
    hash_input = f"{name}|{skill_type}|{category}"
    return hashlib.sha256(hash_input.encode("utf-8")).hexdigest()[:16]


def compute_form_uid(pokedex_no, form_type, form_name, pet_name,
                     primary_type, secondary_type,
                     hp, attack, magic_attack, defense, magic_defense, speed):
    """计算形态的内容哈希 form_uid。

    与 Dart 端 PacketImporter.computeFormUid 完全一致：
    SHA-256(f"{pokedex_no}|{form_type}|{form_name}|{pet_name}|"
            f"{primary_type}|{secondary_type}|"
            f"{hp}|{attack}|{magic_attack}|{defense}|{magic_defense}|{speed}")
    前 16 位十六进制字符串。

    仅使用语义不变的核心字段（排除资源 URL / 描述 / 运营标记等可变字段），
    保证同一形态跨数据包版本稳定。
    """
    hash_input = (
        f"{pokedex_no}|{form_type}|{form_name}|{pet_name}|"
        f"{primary_type}|{secondary_type}|"
        f"{hp}|{attack}|{magic_attack}|{defense}|{magic_defense}|{speed}"
    )
    return hashlib.sha256(hash_input.encode("utf-8")).hexdigest()[:16]


# ══════════════════════════════════════════════════════════════
# 字段策略常量（snake_case，与 DB 列名一致）
# ══════════════════════════════════════════════════════════════
# 决策说明：
#   字段策略常量采用 snake_case（与 DB 列名一致），而非 import_bindata_to_db.py
#   的 camelCase。原因：Bwiki 解析结果（parse_raw_template /
#   parse_basic_info_from_html）返回的字段已是 snake_case，直接使用更直观。
#   字段策略逻辑与 import_bindata_to_db.py 完全一致，仅命名风格不同。

# pet_forms 表：A 类（Bwiki 覆盖）字段
# 注意：primary_type/secondary_type 不在 A 类，已提升为红线字段（见下）
# 注意：trait_id 在 A 类，但 Bwiki 抓取的是 trait_name（无法映射为 trait_id），
#       实际 diff 时 Bwiki 数据中 trait_id 不存在，会自动跳过。
# icon_url 从 B类改为 A类：Bwiki 现可通过 find_pet_head_icon() 抓取头像 URL
# 新增备用字段（Bwiki HTML 解析）：star_value/review_price/stat_total/
#   gender_ratio/egg_group/talent_list/topic_list，作为 A类由 Bwiki 覆盖
PET_FORMS_OVERWRITE = {
    'hp', 'attack', 'magic_attack', 'defense', 'magic_defense', 'speed',
    'description',
    'trait_id',
    'height_min', 'height_max', 'weight_min', 'weight_max',
    'icon_url',
    'star_value', 'review_price', 'stat_total',
    'gender_ratio', 'egg_group', 'talent_list', 'topic_list',
    # 赛季（2026-09-11 新增）：nrc 精灵图鉴 div.npc-card[data-season] 官方值
    'season',
}

# pet_forms 表：C 类（红线字段，变更需人工确认）
# - 三字段身份红线：pokedex_no/pet_name/form_name，变更意味着精灵身份改变
# - 属性红线：primary_type/secondary_type，Bwiki 属性变更视为假数据，默认不写入
PET_FORMS_REDLINE = {
    'pokedex_no', 'pet_name', 'form_name',
    'primary_type', 'secondary_type',
}

# pet_forms 表：B 类（保留 DB 现值，不覆盖）
# 注意：icon_url 已从 B类移至 A类（Bwiki 现可抓取头像 URL）
# 注意：evolution_stage 从 A类移至 B类（用户确认 2026-07-23）：
#   首领化 = +1 阶是项目硬规则，Bwiki 进化链构建器无法完全覆盖所有边界情况，
#   evolution_stage 以 DB 现值为准，Bwiki 不覆盖。build_evolution_chains 仍会
#   计算该值用于内部继承逻辑，但不生成 diff。
PET_FORMS_PRESERVE = {
    'id', 'packet_form_id', 'form_uid', 'semantic_form_id', 'obtainable',
    'form_type', 'family_id', 'evolves_from_id',
    'evolution_stage',
    'trait_name', 'trait_description', 'trait_icon_id',
    'has_shiny', 'sprite_url', 'shiny_sprite_url',
}

# skills 表：A 类（Bwiki 覆盖）字段
# 注意：Bwiki 不提供 usage/priority，diff 时会自动跳过这两个字段
SKILLS_OVERWRITE = {
    'type', 'category', 'usage', 'cost_base',
    'power_value', 'priority', 'description',
    # 赛季（2026-09-11 新增）：nrc 技能图鉴 data-skill-catalog-season 官方值
    'season',
}

# skills 表：C 类（红线，名称变更需确认）
SKILLS_REDLINE = {'name'}

# skills 表：B 类（保留 DB 现值）
SKILLS_PRESERVE = {
    'id', 'power_type', 'power_description', 'defense_damage_reduction',
    'counter_type', 'counter_damage_multiplier', 'counter_power_bonus',
    'counter_hit_multiplier', 'counter_hit_override', 'max_hits',
    'cost_turn_reduction', 'has_effects', 'transmission', 'has_burst',
    'is_combo', 'is_interrupt', 'is_charge_skill', 'is_common', 'qiao_bian_scope',
}

# 未匹配门槛：评分 ≥ 此值时在报告中标记为"参数差异较大"
# 但同名技能始终视为同一技能（游戏中技能名是唯一标识），
# 不再阻断匹配，仅作为警告标记供人工审阅。
# Bwiki 不提供 usage，最高罚分为 10(category) + 5(cost_base) + 5(power_value) = 20
SKILL_MATCH_THRESHOLD = 20

# ── skills 表：Bwiki 独有技能的合成 game_skill_id 保留段 ──
# 背景（2026-09-12）：skills.game_skill_id 为 NOT NULL UNIQUE，真实值源自
# 游戏数据（当前区间 7000090–7999187）。nrc 技能图鉴中存在游戏数据尚未收录
# 的新技能，而 Bwiki 不提供 game_skill_id → 此前新增技能 INSERT 因缺该列而
# 触发 NOT NULL 约束失败（潜伏缺陷，本次首次真正执行新增分支才暴露）。
# 处置（用户拍板 2026-09-12）：为这类技能分配独立保留段，与真实游戏 ID 明确
# 区分，避免未来游戏数据新增真实 ID 时撞号。
# 语义：该值仅用于满足 skills 主键/唯一约束，不写入 game_skill_id_maps
# （无真实游戏 ID → 不可能被阵容码/游戏 ID 反查命中）。
BWIKI_SYNTHETIC_SKILL_ID_BASE = 9_000_000


def next_synthetic_skill_id(conn):
    """返回合成保留段中下一个可用的 game_skill_id。

    取保留段 [BWIKI_SYNTHETIC_SKILL_ID_BASE, ∞) 内当前最大值 +1；
    段内无行时从 BWIKI_SYNTHETIC_SKILL_ID_BASE 起。保证重复运行/增量新增
    时 ID 稳定递增、不与真实游戏 ID（7 位）及既有合成 ID 冲突。
    """
    row = conn.execute(
        'SELECT MAX(game_skill_id) FROM skills WHERE game_skill_id >= ?',
        (BWIKI_SYNTHETIC_SKILL_ID_BASE,),
    ).fetchone()
    if row and row[0] is not None:
        return row[0] + 1
    return BWIKI_SYNTHETIC_SKILL_ID_BASE


# ══════════════════════════════════════════════════════════════
# DB 读取函数
# ══════════════════════════════════════════════════════════════

def load_db_pets(conn):
    """读取 pet_forms 表，返回 {(pokedex_no, pet_name, form_name): row_dict}。

    使用 (pokedex_no, pet_name, form_name) 作为匹配键，与 import_bindata_to_db.py 一致。
    form_name 为 None 时归一化为空字符串。

    加载所有 A类（OVERWRITE）字段 + 红线字段 + bwiki_link，
    供 diff_pets() 进行字段级对比。

    v37 schema 迁移说明（2026-07-21）：
      - pet_forms.id（旧自增主键）已移除 → 改用 packet_form_id AS id（保持字典 key 兼容）
      - pet_forms.trait_id 已迁移至 Traits 表 → 改用 pet_forms.trait_uid AS trait_id
      - pet_forms.bwiki_link 已迁移至 pet_form_manual_overrides 表 → LEFT JOIN 获取
        （ON pet_forms.form_uid = pet_form_manual_overrides.form_uid）
      - pet_forms.form_uid（v37 新增 NOT NULL UNIQUE）需加载，供 pet_form_skills
        关联表使用（v37 关联表列名从 pet_form_id 改为 pet_form_uid）
    """
    # v37: bwiki_link 从 pet_form_manual_overrides 表 LEFT JOIN 获取；
    # packet_form_id / trait_uid 用 AS 别名保持下游字典 key（'id'/'trait_id'）不变；
    # form_uid 单独加载，供 write_to_db() 中 pet_form_skills 关联使用
    cursor = conn.execute('''
        SELECT packet_form_id AS id, pet_forms.form_uid, pokedex_no,
               pet_forms.pet_name, pet_forms.form_name,
               primary_type, secondary_type,
               description, hp, attack, magic_attack, defense, magic_defense, speed,
               evolution_stage, trait_uid AS trait_id,
               height_min, height_max, weight_min, weight_max,
               icon_url, star_value, review_price, stat_total,
               gender_ratio, egg_group, talent_list, topic_list,
               pet_form_manual_overrides.bwiki_link AS bwiki_link,
               pet_forms.season
        FROM pet_forms
        LEFT JOIN pet_form_manual_overrides
            ON pet_forms.form_uid = pet_form_manual_overrides.form_uid
    ''')
    pets = {}
    for row in cursor.fetchall():
        row_dict = {
            'id': row[0], 'form_uid': row[1],
            'pokedex_no': row[2], 'pet_name': row[3], 'form_name': row[4],
            'primary_type': row[5], 'secondary_type': row[6], 'description': row[7],
            'hp': row[8], 'attack': row[9], 'magic_attack': row[10],
            'defense': row[11], 'magic_defense': row[12], 'speed': row[13],
            'evolution_stage': row[14], 'trait_id': row[15],
            'height_min': row[16], 'height_max': row[17],
            'weight_min': row[18], 'weight_max': row[19],
            'icon_url': row[20],
            'star_value': row[21], 'review_price': row[22], 'stat_total': row[23],
            'gender_ratio': row[24], 'egg_group': row[25],
            'talent_list': row[26], 'topic_list': row[27],
            'bwiki_link': row[28],
            # 赛季（2026-09-11 新增）：nrc 图鉴官方值，A 类覆盖
            'season': row[29],
        }
        form_name = row_dict['form_name'] or ''
        key = (row_dict['pokedex_no'], row_dict['pet_name'], form_name)
        pets[key] = row_dict
    return pets


def load_db_skills(conn):
    """读取 skills 表，返回 {name: row_dict}。

    Bwiki 不提供 game_skill_id，仅按 name 匹配。

    v37 schema 迁移说明（2026-07-21）：
      - skills.id（旧自增主键）已移除 → 改用 game_skill_id AS id（保持字典 key 兼容）
      - skills.skill_uid（v37 新增 NOT NULL UNIQUE）需加载，供 pet_form_skills
        关联表使用（v37 关联表列名从 skill_id 改为 skill_uid）
    """
    # v37: game_skill_id 用 AS id 别名保持下游字典 key 不变；
    # skill_uid 单独加载，供 write_to_db() 中 pet_form_skills 关联使用
    cursor = conn.execute('''
        SELECT game_skill_id AS id, skill_uid, name, type, category, usage, cost_base,
               power_value, priority, description, season
        FROM skills
    ''')
    skills_by_name = {}
    for row in cursor.fetchall():
        d = {
            'id': row[0], 'skill_uid': row[1], 'name': row[2], 'type': row[3],
            'category': row[4], 'usage': row[5], 'cost_base': row[6],
            'power_value': row[7], 'priority': row[8], 'description': row[9],
            # 赛季（2026-09-11 新增）：nrc 技能图鉴官方值，A 类覆盖
            'season': row[10],
        }
        skills_by_name[row[2]] = d
    return skills_by_name


# ══════════════════════════════════════════════════════════════
# 阶段 1.5：从「精灵筛选」页面检测新增精灵
# ══════════════════════════════════════════════════════════════

def _load_db_pet_index(conn):
    """查询 DB 现有精灵/形态，构建归一化索引（供新增检测与缺失检查复用）。

    归一化规则（与历史 detect_new_pets_from_filter 逻辑保持一致）：
      - form_name: NULL → ''，"本来的样子" → ''（视为默认形态）
        原因：DB 中部分 variant/leader 形态的 form_name 被设为 "本来的样子"，
        而筛选页将这些形态标记为 "原始形态"（默认形态），form_name 为空。
        归一化为空字符串后两者能正确匹配，避免误判为新增。
      - pet_name: 罗马数字归一化（Ⅴ → V，通过 sanitize_filename 处理）
        原因：DB 中部分精灵名使用 Unicode 罗马数字（如 "权杖-Ⅴ"），
        筛选页使用 ASCII（如 "权杖-V"），归一化后才能正确匹配。

    Returns:
        (key_set, key_to_row)
        key_set: set of (pokedex_no, pet_name_norm, form_name)
        key_to_row: {key: {'pokedex_no','pet_name','form_name','bwiki_link'}}
                    保留原始（未归一化）pet_name/form_name，供报告展示使用。

    v37 schema 迁移说明（2026-07-21）：
      - pet_forms.bwiki_link 已迁移至 pet_form_manual_overrides 表 → LEFT JOIN 获取
    """
    # v37: bwiki_link 从 pet_form_manual_overrides 表 LEFT JOIN 获取
    cur = conn.execute(
        'SELECT pokedex_no, pet_forms.pet_name, COALESCE(pet_forms.form_name, ""), '
        'pet_form_manual_overrides.bwiki_link '
        'FROM pet_forms '
        'LEFT JOIN pet_form_manual_overrides '
        'ON pet_forms.form_uid = pet_form_manual_overrides.form_uid'
    )
    key_set = set()
    key_to_row = {}
    for r in cur.fetchall():
        pno, pname, fname, bwiki_link = r[0], r[1], r[2], r[3]
        if fname == '本来的样子':
            fname = ''
        pname_norm = sanitize_filename(pname)
        key = (pno, pname_norm, fname)
        key_set.add(key)
        key_to_row[key] = {
            'pokedex_no': pno,
            'pet_name': pname,
            'form_name': fname,
            'bwiki_link': bwiki_link,
        }
    return key_set, key_to_row


def _parse_filter_entry(pet):
    """将精灵图鉴（nrc 图鉴 / 旧站筛选页）的单条目解析为 (归一化 key, 详情 entry)。

    从 page_name 拆分「精灵名（形态名）」，推断 form_type，映射主属性为英文枚举。
    被 detect_new_pets_from_filter 与 compare_bwiki_filter_with_db 共用，
    确保「图鉴页 → 形态三元组」的解析口径唯一，避免两处实现漂移。

    ★ nrc 适配口径（2026-09-11 实测定稿）：
      形态名仍从 page_name 正则提取，**不使用** `.npc-form`。原因：
        - nrc 对「generic 形态」（首领/主形态）page_name 为纯精灵名、无括号；
        - 少数卡 `.npc-form` 为「本来的样子」，而 DB 将 form_name='本来的样子'
          归一化为 ''（见 _load_db_pet_index）。若改用 .npc-form 会得到
          '本来的样子' 而错过 DB 归一化后的键，产生 18 条假「新增」。
        - 实测 621 卡中 603 张两种口径完全一致，仅上述 18 张有差异。

    Returns:
        (key, entry) 或 None（无 pokedex_no 时）
        key = (pokedex_no, base_name_norm, form_name_key)
        entry = {pokedex_no, pet_name, form_name, form_type, bwiki_link,
                 primary_type, stats, page_name,
                 season, stage, head_icon_url, data_id}   ← nrc 追加
    """
    pno = pet['pokedex_no']
    if pno is None:
        return None

    page_name = pet['page_name']
    # 从 page_name 拆分 "精灵名（形态名）"
    m = re.match(r'^(.+?)（(.+?)）$', page_name)
    if m:
        base_name = m.group(1)
        form_name = m.group(2)
    else:
        base_name = page_name
        form_name = None

    # 归一化用于比较
    form_name_key = form_name or ''
    base_name_norm = sanitize_filename(base_name)
    key = (pno, base_name_norm, form_name_key)

    # 判断 form_type（优先使用图鉴页的 form_mark）
    if pet['form_mark'] == '原始形态':
        ftype = 'default'
    elif pet['form_mark'] == '首领形态':
        ftype = 'leader'
    elif pet['form_mark'] == '地区形态':
        ftype = 'variant'
    elif form_name and '首领' in form_name:
        ftype = 'leader'
    elif form_name:
        ftype = 'variant'
    else:
        ftype = 'default'

    primary_type_en = TYPE_CN_TO_EN.get(pet['primary_type_cn'], '') or 'normal'

    entry = {
        'pokedex_no': pno,
        'pet_name': base_name,
        'form_name': form_name,
        'form_type': ftype,
        'bwiki_link': pet['bwiki_link'],
        'primary_type': primary_type_en,
        'secondary_type': TYPE_CN_TO_EN.get(pet.get('secondary_type_cn', ''), '') or None,
        'stats': pet['stats'],
        'page_name': page_name,
        # ── nrc 追加（旧站无值时为 None / ''）──
        'season': pet.get('season') or None,
        'stage': pet.get('stage') or '',
        'head_icon_url': pet.get('head_icon_url') or None,
        'has_shiny': 1 if pet.get('has_shiny') else 0,
        'data_id': pet.get('data_id') or '',
    }
    return key, entry


def build_catalog_index(session, logger, cache=None):
    """抓取精灵图鉴页，构建 {归一化 key: 图鉴卡 entry} 索引。

    nrc 详情页不提供 season / stage / has_shiny / data_id 等**图鉴卡独有字段**，
    这些字段只能由 detail 抓取循环从图鉴卡索引回填（见 scrape_pet_page 的
    catalog_entry 参数）。key 口径与 _load_db_pet_index 完全一致，保证
    DB 行 → 图鉴卡能一一命中：

      key = (pokedex_no, sanitize_filename(pet_name), form_name)
      其中 form_name: NULL / "本来的样子" → ''（默认形态归一化，理由见
      _load_db_pet_index docstring）。

    Args:
        cache: BwikiCache 实例。detect_new_pets_from_filter 也抓同一页面，
               缓存命中时不产生额外网络请求。

    Returns:
        {key: entry}；图鉴页抓取/解析失败时返回空 dict（不阻断主流程）。
    """
    html = fetch_page(session, PET_FILTER_URL, logger, cache=cache)
    if not html:
        logger.warning('无法抓取精灵图鉴页，season/小头像等图鉴卡字段将缺失')
        return {}
    pets = parse_pet_catalog_page(html)
    index = {}
    for pet in pets:
        result = _parse_filter_entry(pet)
        if result is None:
            continue
        key, entry = result
        index[key] = entry
    logger.info(f'精灵图鉴索引: {len(index)} 条（用于回填 season/stage/has_shiny/小头像）')
    return index


def _catalog_key(pno, pname, fname):
    """按 build_catalog_index / _load_db_pet_index 口径生成图鉴卡查询 key。

    归一化：pet_name 走 sanitize_filename（罗马数字 Ⅴ→V）；form_name 的
    NULL / "本来的样子" 一律视为默认形态 ''。
    """
    norm_fname = '' if (not fname or fname == '本来的样子') else fname
    return (pno, sanitize_filename(pname or ''), norm_fname)


def backfill_skill_seasons(session, logger, bwiki_skills, cache=None):
    """抓取 nrc 技能图鉴，按技能名回填 bwiki_skills[*]['season']。

    技能赛季（S1~S4）只在 nrc 技能图鉴卡 `data-skill-catalog-season` 上，
    精灵详情页的技能卡不携带该字段，故需独立抓一次图鉴页回填。
    按**技能名**连接（与 nrc 技能卡口径一致）；同名多条取首个非空赛季。

    Args:
        bwiki_skills: {skill_name: skill_data}（原地写入 'season'）。
        cache: BwikiCache 实例。

    Returns:
        实际回填条数（int）。
    """
    html = fetch_page(session, NRC_URL_SKILLS, logger, cache=cache)
    if not html:
        logger.warning('无法抓取技能图鉴页，skills.season 无法回填')
        return 0
    cards = parse_nrc_skill_catalog(html)
    season_by_name = {}
    for c in cards:
        season = (c.get('season') or '').strip()
        if not season:
            continue
        season_by_name.setdefault(c.get('name', ''), season)

    filled = 0
    for name, sk in bwiki_skills.items():
        if sk.get('season'):
            continue
        season = season_by_name.get(name)
        if season:
            sk['season'] = season
            filled += 1
    logger.info(f'技能赛季回填: {filled}/{len(bwiki_skills)} 条（技能图鉴 {len(cards)} 卡）')
    return filled


def detect_new_pets_from_filter(conn, session, logger, cache=None):
    """阶段 1.5：从筛选页检测新增精灵/形态（不写入 DB，仅返回列表）。

    按 (pokedex_no, pet_name, form_name) 三元组检测新增形态，
    而非仅按 pokedex_no 检测新增编号。这样可以识别：
    - 全新编号的新精灵（如 NO.376 烈钻鸟）
    - 已有编号的新形态（如 NO.1 圣光迪莫、NO.44 丢丢火山附近的样子）

    命名差异归一化说明详见 _load_db_pet_index；筛选页条目解析口径详见
    _parse_filter_entry（两个助手为本函数与 compare_bwiki_filter_with_db 共用）。

    Args:
        cache: BwikiCache 实例，非 None 时启用页面缓存（筛选页 HTML 缓存）。

    Returns:
        list of dict: 新增精灵/形态列表，每个 dict 包含:
        pokedex_no, pet_name, form_name, form_type, bwiki_link, primary_type, stats
    """
    logger.info('抓取精灵筛选页面…')
    html = fetch_page(session, PET_FILTER_URL, logger, cache=cache)
    if not html:
        logger.error('无法抓取精灵筛选页面，跳过新增检测')
        return []

    # 自适应：nrc 图鉴优先，旧站筛选页回退（见 bwiki_common.parse_pet_catalog_page）
    pets = parse_pet_catalog_page(html)
    logger.info(f'精灵筛选页面解析到 {len(pets)} 个条目')

    if not pets:
        logger.warning('精灵筛选页面未解析到任何条目')
        return []

    existing_keys, _ = _load_db_pet_index(conn)
    logger.info(f'数据库现有形态: {len(existing_keys)} 条（归一化后）')

    # 检测新增形态（按三元组匹配，不再按编号分组）
    new_pets = []
    for pet in pets:
        result = _parse_filter_entry(pet)
        if result is None:
            continue
        key, entry = result
        if key in existing_keys:
            continue
        new_pets.append(entry)
        logger.info(
            f'  新增: NO.{entry["pokedex_no"]} {entry["pet_name"]} '
            f'({entry["form_name"] or "默认"}) [{entry["form_type"]}] '
            f'<- {entry["page_name"]}'
        )

    logger.info(f'检测到新增精灵/形态: {len(new_pets)} 条（现有形态 {len(existing_keys)} 个）')
    return new_pets


def compare_bwiki_filter_with_db(conn, session, logger, cache=None):
    """对比 Bwiki 精灵筛选页与本地 DB，返回缺失与已删除的精灵/形态。

    用于 --check-missing 快速检查：仅抓取筛选页（1 个请求），不抓取详情页，
    不下载资源，不写 DB。与 detect_new_pets_from_filter 共用 _load_db_pet_index
    与 _parse_filter_entry，保证「筛选页解析 + DB 归一化」口径一致。

    Args:
        cache: BwikiCache 实例；check-missing 场景传 None（不持久化缓存）。

    Returns:
        dict:
          'parsed_count'  : 筛选页解析到的原始条目数
          'bwiki_count'   : 归一化去重后的 Bwiki 形态数
          'db_count'      : DB 现有形态数（归一化后）
          'missing'       : list of entry（Bwiki 有，DB 无）
          'deleted'       : list of row（DB 有，Bwiki 无，含原始 pet_name/form_name）
        解析失败返回 None。
    """
    logger.info('抓取精灵筛选页面…')
    html = fetch_page(session, PET_FILTER_URL, logger, cache=cache)
    if not html:
        logger.error('无法抓取精灵筛选页面')
        return None

    pets = parse_pet_catalog_page(html)
    logger.info(f'精灵筛选页面解析到 {len(pets)} 个条目')

    db_keys, db_key_to_row = _load_db_pet_index(conn)
    logger.info(f'数据库现有形态: {len(db_keys)} 条（归一化后）')

    # Bwiki 侧：归一化 key → entry（同 key 后者覆盖，极少见）
    bwiki_key_to_entry = {}
    for pet in pets:
        result = _parse_filter_entry(pet)
        if result is None:
            continue
        key, entry = result
        bwiki_key_to_entry[key] = entry

    missing = [entry for key, entry in bwiki_key_to_entry.items()
               if key not in db_keys]
    deleted = [row for key, row in db_key_to_row.items()
               if key not in bwiki_key_to_entry]

    return {
        'parsed_count': len(pets),
        'bwiki_count': len(bwiki_key_to_entry),
        'db_count': len(db_keys),
        'missing': missing,
        'deleted': deleted,
    }


def fill_missing_bwiki_links(conn, session, logger, write_db=False, cache=None):
    """从精灵筛选页为 DB 中缺失 bwiki_link 的形态补充链接。

    匹配口径与 detect_new_pets_from_filter 完全一致（归一化 pet_name + form_name），
    确保不会误配。仅补充缺失链接，不会覆盖已有非空链接。

    Args:
        conn: DB 连接。
        session: HTTP session。
        logger: 日志。
        write_db: False=仅返回建议清单（dry-run 报告用）；
                  True=实际写入 pet_form_manual_overrides（--fix-links）。
        cache: BwikiCache 实例，非 None 时启用页面缓存。

    Returns:
        list of dict: 建议补充清单，每项包含 form_uid, pokedex_no, pet_name,
                      form_name, bwiki_link, page_name。
    """
    logger.info('从精灵筛选页检测可补充的 bwiki_link...')
    html = fetch_page(session, PET_FILTER_URL, logger, cache=cache)
    if not html:
        logger.error('无法抓取精灵筛选页面，跳过链接补充')
        return []

    pets = parse_pet_catalog_page(html)
    logger.info(f'精灵筛选页面解析到 {len(pets)} 个条目')

    # 筛选页索引：归一化 key → entry
    filter_index = {}
    for pet in pets:
        result = _parse_filter_entry(pet)
        if result is None:
            continue
        key, entry = result
        filter_index[key] = entry

    # 查询 DB 中缺失 bwiki_link 的形态（含无 override 记录）
    cur = conn.execute(
        'SELECT p.form_uid, p.pokedex_no, p.pet_name, COALESCE(p.form_name, "") '
        'FROM pet_forms p '
        'LEFT JOIN pet_form_manual_overrides m ON p.form_uid=m.form_uid '
        'WHERE m.form_uid IS NULL OR m.bwiki_link IS NULL OR m.bwiki_link = "" '
        'ORDER BY p.pokedex_no, p.form_name'
    )
    missing_rows = cur.fetchall()
    logger.info(f'DB 中缺失 bwiki_link 的形态: {len(missing_rows)} 条')

    suggestions = []
    filled_count = 0
    for form_uid, pno, pname, fname in missing_rows:
        fname = fname or ''
        if fname == '本来的样子':
            fname = ''
        pname_norm = sanitize_filename(pname)
        key = (pno, pname_norm, fname)
        entry = filter_index.get(key)
        if not entry:
            continue

        suggestions.append({
            'form_uid': form_uid,
            'pokedex_no': pno,
            'pet_name': pname,
            'form_name': fname,
            'bwiki_link': entry['bwiki_link'],
            'page_name': entry['page_name'],
        })

        if write_db:
            try:
                conn.execute(
                    'INSERT OR REPLACE INTO pet_form_manual_overrides '
                    '(form_uid, bwiki_link, is_used) VALUES (?, ?, 1)',
                    (form_uid, entry['bwiki_link'])
                )
                filled_count += 1
            except sqlite3.Error as e:
                logger.warning(f'写入 bwiki_link 失败 ({form_uid}): {e}')

    if write_db and filled_count > 0:
        conn.commit()
        logger.info(f'已写入 {filled_count} 条 bwiki_link 到 pet_form_manual_overrides')

    logger.info(f'可从筛选页补充的 bwiki_link: {len(suggestions)} 条')
    return suggestions


# ══════════════════════════════════════════════════════════════
# 阶段 2：逐精灵抓取 + 解析
# ══════════════════════════════════════════════════════════════

# nrc 新站站点标识（详情页 URL 分派用）。命中该子串 → 走 nrc 详情页解析；
# 否则视为旧站（rocom）走 raw 模板 + 渲染 HTML 的既有回退路径。
NRC_SITE_MARK = 'wiki.biligame.com/nrc/'

# nrc 精灵图鉴 data-stage → 旧站 pet_stage 口径（供阶段 2.5 进化链排序使用）。
# nrc 实测取值：一阶 / 二阶 / 三阶 / 首领；首领形态 pet_stage 留空，
# 排序时 STAGE_ORDER.get('', 50) 自动排最后（见 build_evolution_chains）。
NRC_STAGE_TO_PET_STAGE = {
    '一阶': '一阶形态',
    '二阶': '二阶形态',
    '三阶': '三阶形态',
    '首领': '',
}


def _nrc_stage_to_pet_stage(stage):
    """nrc 图鉴卡 data-stage（一阶/二阶/三阶/首领）→ 旧站 pet_stage 口径。"""
    return NRC_STAGE_TO_PET_STAGE.get(stage or '', '')


def _build_nrc_pet_data(detail, catalog_entry=None):
    """把 nrc 详情页解析结果（parse_nrc_pet_detail）映射为 pet_data + skills。

    nrc → DB 列（旧站口径）映射：
      types[0/1].type_en → primary_type / secondary_type
      stats → hp/attack/magic_attack/defense/magic_defense/speed
      stats_total → stat_total（缺失时按 6 项求和兜底）
      height_text/weight_text（单位 m / kg）→ cm / g（convert_bwiki_hw_to_db）
      star_value / review_price / egg_group → 同名 DB 列
      feature.name/description → trait_name / trait_description
      talents → talent_list JSON（[{"name","probability"}]，与旧站同构）
      quests  → topic_list JSON（[{"index","text","rewards":[{"name","count"}]}]）
      head_icon_url → icon_url；description → description

    catalog_entry（nrc 精灵图鉴 div.npc-card，_parse_filter_entry 输出）提供
    详情页没有的字段：season（赛季）/ has_shiny / stage（映射为 pet_stage）/
    data_id，以及 head_icon_url 兜底。

    说明：nrc 详情页无「性别比例」「分布」字段，对应列保持 None（diff_pets 跳过
    None，不覆盖 DB 现值）；gender_ratio 由阶段 2.5b 生态继承补齐。

    Returns:
        (pet_data, skills)
    """
    entry = catalog_entry or {}
    fs = {}

    # ── 属性（data-type 中文 → 英文枚举）──
    types = detail.get('types') or []
    primary_type = types[0].get('type_en', 'normal') if types else 'normal'
    secondary_type = types[1].get('type_en') if len(types) > 1 else None

    # ── 种族值（顺序已由 parse_nrc_pet_detail 归一化为 DB 列名）──
    stats = detail.get('stats') or {}
    stat_keys = ('hp', 'attack', 'magic_attack', 'defense', 'magic_defense', 'speed')
    stat_vals = {k: (stats.get(k, 0) or 0) for k in stat_keys}
    for k in stat_keys:
        fs[k] = 'bwiki_nrc'

    # ── 身高/体重（胶囊文本形如 "0.54~0.78" / "5.5~7"，单位 m / kg）──
    h_raw = parse_range_value(detail.get('height_text', ''), 'M')
    w_raw = parse_range_value(detail.get('weight_text', ''), 'KG')
    hw_db = {}
    if h_raw and w_raw:
        hw_db = convert_bwiki_hw_to_db({
            'height_min': h_raw[0], 'height_max': h_raw[1],
            'weight_min': w_raw[0], 'weight_max': w_raw[1],
        })
        if not is_valid_hw(hw_db):
            hw_db = {}
    hw_keys = ('height_min', 'height_max', 'weight_min', 'weight_max')
    if hw_db:
        for k in hw_keys:
            fs[k] = 'bwiki_nrc'
    else:
        hw_db = {k: None for k in hw_keys}
        for k in hw_keys:
            fs[k] = 'unavailable'

    # ── 特性（名称 + 描述；图标由资源下载阶段单独处理）──
    feature = detail.get('feature') or {}
    trait_name = feature.get('name', '') or ''
    trait_description = feature.get('description', '') or ''

    # ── 天分 → talent_list（旧站口径 [{"name","probability"}]）──
    talents = detail.get('talents') or []
    talent_list = None
    if talents:
        talent_list = json.dumps(
            [{'name': t.get('name', ''), 'probability': t.get('pct', '')} for t in talents],
            ensure_ascii=False,
        )
        fs['talent_list'] = 'bwiki_nrc'

    # ── 课题 → topic_list（旧站口径 [{"index","text","rewards":[{"name","count"}]}]）──
    quests = detail.get('quests') or []
    topic_list = None
    if quests:
        items = []
        for q in quests:
            rewards = []
            for r in (q.get('rewards') or []):
                amt = r.get('amount')
                rewards.append({
                    'name': r.get('name', ''),
                    'count': f'x{amt}' if amt is not None else '',
                })
            items.append({
                'index': q.get('roman', ''),
                'text': q.get('text', ''),
                'rewards': rewards,
            })
        topic_list = json.dumps(items, ensure_ascii=False)
        fs['topic_list'] = 'bwiki_nrc'

    # ── 头像（本页形态 = 详情页进化链 is-cur 节点头像；兜底用图鉴卡小头像）──
    icon_url = detail.get('head_icon_url') or entry.get('head_icon_url') or None
    fs['icon_url'] = 'bwiki_nrc' if icon_url else 'unavailable'

    # ── 立绘/异色立绘（2026-10-29 补映射）──
    # parse_nrc_pet_detail 一直在提取 sprite_url，但本函数从未接入，
    # 新增精灵 sprite_url 恒 NULL（旧数据为旧站时代存量，掩盖了缺口）。
    # 存页面原始 src：老页面为 wiki 相对路径（images/sprites/pets/JL_*.webp），
    # 新页面为 patchwiki 绝对 URL——消费方（Web PetSpriteImage）按 JL_拼音
    # 自建本地/CDN 链，不直读本列；本列作下载源与溯源。
    sprite_url = detail.get('sprite_url') or None
    shiny_sprite_url = detail.get('shiny_sprite_url') or None
    fs['sprite_url'] = 'bwiki_nrc' if sprite_url else 'unavailable'
    fs['shiny_sprite_url'] = 'bwiki_nrc' if shiny_sprite_url else 'unavailable'

    # ── 赛季（详情页无，取 nrc 图鉴卡 data-season；旧站回退时为空）──
    season = entry.get('season') or None
    if season:
        fs['season'] = 'bwiki_nrc_catalog'

    # ── 种族值总和（缺失时下方按 6 项求和兜底）──
    stat_total = detail.get('stats_total') or None
    if stat_total:
        fs['stat_total'] = 'bwiki_nrc'

    # ── 描述 ──
    description = detail.get('description', '') or ''

    # ── 其余字段来源登记（2026-09-12 修复）──
    # 本函数赋值的每个字段都必须登记 _field_sources：inherit_default_forms
    # 以「来源 == unavailable」判断字段是否缺失，未登记的字段会被误判为缺失，
    # 进而被同编号其它形态的值覆盖。实测事故：NO.1 迪莫 / 圣水迪莫 / 圣火迪莫 /
    # 圣草迪莫 的 description 被统一覆盖成同一条水系描述（取自评分最高的变体）。
    # 旧站路径 parse_basic_info_from_html 本就登记 description（bwiki_html），
    # 此登记为 nrc 路径补齐，保持两条路径口径一致。
    fs['description'] = 'bwiki_nrc' if description else 'unavailable'
    fs['primary_type'] = 'bwiki_nrc'
    fs['secondary_type'] = 'bwiki_nrc' if secondary_type else 'unavailable'
    fs['trait_name'] = 'bwiki_nrc' if trait_name else 'unavailable'
    fs['trait_description'] = 'bwiki_nrc' if trait_description else 'unavailable'
    # has_shiny 来自图鉴卡；未命中图鉴卡时值为兜底 0，标记为不可用（不当作真实数据）
    fs['has_shiny'] = 'bwiki_nrc_catalog' if entry else 'unavailable'
    # nrc 详情页无性别比例列：保持 None，由阶段 2.5b 生态继承补齐
    fs['gender_ratio'] = 'unavailable'
    for _k in ('star_value', 'review_price'):
        fs[_k] = 'bwiki_nrc' if detail.get(_k) is not None else 'unavailable'
    fs['egg_group'] = 'bwiki_nrc' if (detail.get('egg_group') or None) else 'unavailable'
    # 进化链（多分支全量，含入向条件文本）来自 nrc 详情页；空则视为不可用。
    # 注意：evolution_chain 不在 INHERIT_FIELDS 中，不会被阶段 2.5b 生态继承覆盖。
    fs['evolution_chain'] = 'bwiki_nrc' if (detail.get('evo_chain') or []) else 'unavailable'

    pet_data = {
        'description': description,
        'hp': stat_vals['hp'],
        'attack': stat_vals['attack'],
        'magic_attack': stat_vals['magic_attack'],
        'defense': stat_vals['defense'],
        'magic_defense': stat_vals['magic_defense'],
        'speed': stat_vals['speed'],
        'primary_type': primary_type,
        'secondary_type': secondary_type,
        'trait_name': trait_name,
        'trait_description': trait_description,
        'has_shiny': entry.get('has_shiny', 0),
        # nrc 详情页无「首阶段名 / 分布」字段，留空；
        # pet_stage 由 nrc 图鉴卡 data-stage 映射（供阶段 2.5 进化链排序）。
        'first_stage_name': '',
        'pet_stage': _nrc_stage_to_pet_stage(entry.get('stage', '')),
        'evolution_condition': '',
        'evolve_level': '',
        'distribution': '',
        # ── 身高/体重（已转换为 cm/g）──
        'height_min': hw_db['height_min'],
        'height_max': hw_db['height_max'],
        'weight_min': hw_db['weight_min'],
        'weight_max': hw_db['weight_max'],
        # ── 备用字段（A 类覆盖）──
        'star_value': detail.get('star_value'),
        'review_price': detail.get('review_price'),
        'stat_total': stat_total,
        # nrc 详情页无性别比例列：保持 None（不覆盖 DB 现值，后续由生态继承补齐）
        'gender_ratio': None,
        'egg_group': detail.get('egg_group') or None,
        'talent_list': talent_list,
        'topic_list': topic_list,
        'icon_url': icon_url,
        'sprite_url': sprite_url,
        'shiny_sprite_url': shiny_sprite_url,
        # 特性图标 BWIKI URL（下划线前缀 = 非 DB 字段）：dry-run 阶段 3 下载
        # 落盘 assets/images/icons/traits/trait_{py}.png 后，confirm 的 traits
        # 补建步按约定路径探测并回填 traits.icon_id
        '_trait_icon_url': feature.get('icon_url'),
        # ── nrc 图鉴卡独有字段（详情页不提供）──
        'season': season,
        'stage': entry.get('stage', ''),
        'data_id': detail.get('data_id') or entry.get('data_id', ''),
        # ── 进化链（#rocodex-pEvo 多分支全量：节点 + 入向进化条件）──
        # 随 bwiki_pets 进入 parsed 缓存，落库到 pet_evolution_chain 表（新表为唯一权威源）。
        'evolution_chain': detail.get('evo_chain') or [],
        # ── 字段来源追踪（用于 diff 报告，不写入 DB）──
        '_field_sources': fs,
    }

    # stat_total 兜底：nrc 未给总和时按 6 项种族值求和
    if pet_data['stat_total'] is None:
        stat_sum = sum(pet_data[k] or 0 for k in stat_keys)
        if stat_sum > 0:
            pet_data['stat_total'] = stat_sum
            fs['stat_total'] = 'computed_from_stats'

    # ── 技能（nrc 卡 → 旧站技能口径）──
    skills = [normalize_nrc_skill(sk) for sk in (detail.get('skills') or [])]
    return pet_data, skills


def scrape_pet_page(bwiki_link, pet_name, session, logger, cache=None,
                    expected_gid=None, catalog_entry=None):
    """抓取单个精灵页面，解析数据（不下载资源）。

    Args:
        bwiki_link: 精灵页面 URL。
        pet_name: 精灵名（用于推断精灵阶段）。
        session: HTTP session。
        logger: 日志。
        cache: BwikiCache 实例，非 None 时启用页面缓存（HTML + raw 模板缓存）。
        expected_gid: 精灵 game_pet_id。非 None 时校验页面头图 alt 数字与之一致
            （头图错配检测，2026-08-08 根因修复：睡铃雪影娃娃页面误放壳栗丝鼠
            头图导致 icon_url 长期错配）。
        catalog_entry: nrc 精灵图鉴卡条目（_parse_filter_entry 输出）。nrc 详情页
            不提供 season / has_shiny / stage / data_id，需由调用方（scrape_bwiki_data）
            从图鉴索引传入；旧站回退路径不使用该参数。

    Returns:
        (pet_data, skills): 精灵数据字典 + 技能列表。
        pet_data 为 None 表示抓取失败。
    """
    html = fetch_page(session, bwiki_link, logger, cache=cache)
    if not html:
        return None, []

    # ── nrc 站点分支（新站详情页；旧站 rocom 走下方回退路径）──
    # nrc 详情页为静态 DOM（服务端已渲染），一次解析即可取全种族值/技能/小头像/
    # 特性/天分/课题/进化链等，无需 ?action=raw 模板，也不走旧站
    # parse_basic_info_from_html / parse_skills_from_html。解析失败（站点改版等）
    # 时回退旧站路径，保证链路不中断。
    if NRC_SITE_MARK in (bwiki_link or ''):
        detail = None
        try:
            detail = parse_nrc_pet_detail(html)
        except Exception as e:
            logger.warning(f'  nrc 详情页解析异常: {e}')
        if not detail:
            # S5 起 nrc 精灵详情页换新模板（div.sd-page.roco-dex / sd-p-*），
            # 旧解析器对其返回 {}；新解析器输出同构，直接交同一映射函数。
            try:
                detail = parse_sd_pet_detail(html)
            except Exception as e:
                logger.warning(f'  nrc S5 模板解析异常: {e}')
        if detail:
            if not detail.get('pokedex_no') and not detail.get('pet_name'):
                logger.warning(f'  nrc 详情页解析字段为空: {bwiki_link}')
            return _build_nrc_pet_data(detail, catalog_entry)
        logger.warning(f'  nrc 详情页解析为空，回退旧站解析路径: {bwiki_link}')

    raw_text = fetch_page(session, bwiki_link + '?action=raw', logger, cache=cache)

    # 解析 raw 模板
    raw_parsed = {}
    if raw_text:
        try:
            raw_parsed = parse_raw_template(raw_text)
        except Exception as e:
            logger.warning(f'  模板解析异常: {e}')

    # raw 模板缺失的字段，从渲染 HTML 逐字段补充
    html_parsed = {}
    try:
        html_parsed = parse_basic_info_from_html(html, pet_name)
    except Exception as e:
        logger.warning(f'  HTML 备用解析异常: {e}')

    # 合并 parsed：raw 优先，raw 无值时回退 HTML
    parsed = {}
    field_sources = {}
    # 从 HTML 解析器携带的字段级来源映射（含 bwiki_html / bwiki_html_fallback）
    html_sources = (html_parsed or {}).pop('_field_sources', {}) if html_parsed else {}
    if raw_parsed and not html_parsed:
        parsed = raw_parsed
        for k in raw_parsed:
            field_sources[k] = 'bwiki_raw'
    elif html_parsed and not raw_parsed:
        parsed = html_parsed
        for k in html_parsed:
            field_sources[k] = html_sources.get(k, 'bwiki_html')
    else:
        # 两者都有：raw 优先，HTML 补充
        parsed = dict(raw_parsed)
        for k in raw_parsed:
            field_sources[k] = 'bwiki_raw'
        # 身高/体重 + 种族值六项特殊处理：HTML 优先（渲染页面更实时/可信），raw 模板作为 fallback
        # - 身高/体重：raw 模板覆盖 466/594，HTML .imgtext-row 覆盖 591/594，HTML 更全
        # - 种族值六项（生命/物攻/魔攻/物防/魔防/速度）：Bwiki 渲染 HTML 通过 SMW/Lua 动态注入
        #   正确值，比 raw 模板手填值更可信。raw 模板可能填占位值（如 5）或旧数据，
        #   导致六项之和与 stat_total（来自 HTML .sprite-info-attrsum）不一致。
        #   修复方案（用户确认 2026-07-24）：种族值六项改为 HTML 优先，保证六项与 stat_total 自洽。
        #   注：parse_basic_info_from_html 对缺失项返回 0，`v` 为 0 时不会覆盖 raw（避免误伤）。
        hw_keys = {'height_min', 'height_max', 'weight_min', 'weight_max'}
        stat_cn_keys = {'生命', '物攻', '魔攻', '物防', '魔防', '速度'}
        for k, v in html_parsed.items():
            if k == '_field_sources':
                continue
            raw_val = raw_parsed.get(k)
            # 对身高/体重/种族值字段：HTML 有值时优先使用 HTML
            if (k in hw_keys or k in stat_cn_keys) and v:
                parsed[k] = v
                field_sources[k] = html_sources.get(k, 'bwiki_html')
            elif not raw_val and v:
                parsed[k] = v
                field_sources[k] = html_sources.get(k, 'bwiki_html')

    # 身高/体重单位转换：Bwiki 数据为 m/kg，需转换为 DB 约定的 cm/g
    # 数据源优先级：HTML .imgtext-row > raw 模板 体型/重量 字段
    # （raw 模板覆盖 466/594 页面，HTML 覆盖 591/594 页面，两者互补后几乎全覆盖）
    bwiki_hw_raw = extract_hw_from_petdata(parsed)
    bwiki_hw_db = convert_bwiki_hw_to_db(bwiki_hw_raw)
    if is_valid_hw(bwiki_hw_db):
        parsed['height_min'] = bwiki_hw_db['height_min']
        parsed['height_max'] = bwiki_hw_db['height_max']
        parsed['weight_min'] = bwiki_hw_db['weight_min']
        parsed['weight_max'] = bwiki_hw_db['weight_max']
        # 记录实际数据源：若 raw 模板有值但 HTML 无值，则来源为 raw
        hw_source = 'bwiki_html'
        if field_sources.get('height_min') == 'bwiki_raw':
            hw_source = 'bwiki_raw'
        for k in ('height_min', 'height_max', 'weight_min', 'weight_max'):
            field_sources[k] = hw_source
    else:
        for k in ('height_min', 'height_max', 'weight_min', 'weight_max'):
            parsed[k] = None
            field_sources[k] = 'unavailable'

    # 头像 URL 单独从 HTML 提取（expected_gid 校验头图错配，2026-08-08 根因修复）
    icon_url = find_pet_head_icon(html, expected_id=expected_gid) if html else None
    if icon_url:
        field_sources['icon_url'] = 'bwiki_html'
    else:
        field_sources['icon_url'] = 'unavailable'

    # 构建 pet_data（snake_case，与 DB 列名一致）
    pet_data = {
        'description':       parsed.get('description', ''),
        'hp':                parsed.get('生命', 0),
        'attack':            parsed.get('物攻', 0),
        'magic_attack':      parsed.get('魔攻', 0),
        'defense':           parsed.get('物防', 0),
        'magic_defense':     parsed.get('魔防', 0),
        'speed':             parsed.get('速度', 0),
        'primary_type':      parsed.get('primary_type', ''),
        'secondary_type':    parsed.get('secondary_type', '') or None,
        'trait_name':        parsed.get('trait_name', ''),
        'trait_description': parsed.get('trait_description', ''),
        'has_shiny':         1 if parsed.get('has_shiny') else 0,
        # 进化链数据（内部使用，evolution_stage 在阶段 2.5 设置）
        'first_stage_name':  parsed.get('first_stage_name', ''),
        'pet_stage':         parsed.get('pet_stage', ''),
        'evolution_condition': parsed.get('evolution_condition', ''),
        'evolve_level':      parsed.get('evolve_level', ''),
        'distribution':      parsed.get('distribution', ''),
        # ── 身高/体重（已转换为 cm/g）──
        'height_min':        parsed.get('height_min'),
        'height_max':        parsed.get('height_max'),
        'weight_min':        parsed.get('weight_min'),
        'weight_max':        parsed.get('weight_max'),
        # ── 新增备用字段（Bwiki HTML 解析，A类覆盖）──
        # 这些字段即使为 None 也不阻断流程（diff_pets 会跳过 None 值）
        'star_value':        parsed.get('star_value'),      # 星光值（int）
        'review_price':      parsed.get('review_price'),    # 洛克贝回顾价格（int）
        'stat_total':        parsed.get('stat_total'),      # 种族资质总和（int）
        'gender_ratio':      parsed.get('gender_ratio'),    # 性别比例文本
        'egg_group':         parsed.get('egg_group'),       # 蛋组
        'talent_list':       parsed.get('talent_list'),     # 特长概率表 JSON
        'topic_list':        parsed.get('topic_list'),      # 课题任务列表 JSON
        # ── 头像 URL（A类字段，从 Bwiki HTML 提取）──
        'icon_url':          icon_url,
        # ── 字段来源追踪（用于 diff 报告，不写入 DB）──
        '_field_sources':    field_sources,
    }

    # 兜底：stat_total 缺失时从 6 项种族值求和（部分精简页面无 .sprite-info-attrsum）
    if pet_data['stat_total'] is None:
        stat_sum = sum(pet_data.get(k, 0) or 0 for k in
                        ('hp', 'attack', 'magic_attack', 'defense', 'magic_defense', 'speed'))
        if stat_sum > 0:
            pet_data['stat_total'] = stat_sum
            field_sources['stat_total'] = 'computed_from_stats'

    # 解析技能
    skills = parse_skills_from_html(html) if html else []

    return pet_data, skills


def scrape_bwiki_data(conn, session, logger, pokedex_filter=None, cache=None):
    """抓取所有 Bwiki 数据（阶段 1.5 + 2）。

    流程:
      1. 从筛选页检测新增精灵（pokedex_no 不在 DB 中的）
      2. 逐精灵抓取 bwiki_link + ?action=raw，解析数据
      3. 收集技能数据（按 name 去重）
      4. 收集精灵-技能关联（按 pet key 索引）

    Args:
        conn: DB 连接（只读，不写入）。
        session: HTTP session。
        logger: 日志。
        pokedex_filter: 仅处理指定 pokedex_no 集合，None 表示全量。
        cache: BwikiCache 实例，非 None 时启用页面缓存（dry-run 抓取的页面
               会缓存，后续 confirm/assets 阶段可直接读取，避免重复抓取）。

    Returns:
        bwiki_pets: {(pokedex_no, pet_name, form_name): pet_data}
        bwiki_skills: {skill_name: skill_data}
        bwiki_pet_skills: {(pokedex_no, pet_name, form_name): [(skill_name, learn_method, learn_level)]}
    """
    bwiki_pets = {}
    bwiki_skills = {}
    bwiki_pet_skills = {}

    # 阶段 1.5: 检测新增精灵
    new_pets = detect_new_pets_from_filter(conn, session, logger, cache=cache)

    # 精灵图鉴索引：为每个精灵回填 season / stage / has_shiny / 小头像 /
    # data_id 等「图鉴卡独有字段」（nrc 详情页不提供；旧站回退路径下为空）。
    catalog_index = build_catalog_index(session, logger, cache=cache)

    # 读取 DB 中所有精灵（用于阶段 2 抓取）
    # v37 schema 迁移（2026-07-21）：
    #   - id → packet_form_id AS id（保持下游变量名 pet_form_id 不变）
    #   - bwiki_link 从 pet_form_manual_overrides 表 LEFT JOIN 获取
    cur = conn.execute(
        'SELECT packet_form_id AS id, pokedex_no, pet_forms.pet_name, pet_forms.form_name, form_type, '
        'pet_forms.game_pet_id, '
        'pet_form_manual_overrides.bwiki_link AS bwiki_link '
        'FROM pet_forms '
        'LEFT JOIN pet_form_manual_overrides '
        'ON pet_forms.form_uid = pet_form_manual_overrides.form_uid '
        'ORDER BY pokedex_no, form_type, pet_forms.pet_name'
    )
    db_pet_rows = cur.fetchall()

    # 应用 pokedex_no 过滤
    if pokedex_filter:
        db_pet_rows = [r for r in db_pet_rows if r[1] in pokedex_filter]
        new_pets = [p for p in new_pets if p['pokedex_no'] in pokedex_filter]

    total = len(db_pet_rows) + len(new_pets)
    logger.info(f'待抓取: {total} 条 (DB现有 {len(db_pet_rows)} + 新增 {len(new_pets)})')

    errors = ErrorStats()
    processed = 0

    # ── 抓取 DB 现有精灵 ──
    for row in db_pet_rows:
        pet_form_id, pno, pname, fname, ftype, game_pet_id, bwiki_link = row
        processed += 1
        logger.info(f'[{processed}/{total}] NO.{pno} {pname} ({fname or "默认"})')

        # 图鉴卡条目：nrc 回填 season/stage/has_shiny/小头像；旧站链接查不到则为 None
        catalog_entry = catalog_index.get(_catalog_key(pno, pname, fname))

        # 数据源优先 nrc（2026-09-12 用户决策「全面切换 nrc」）：
        # DB 现存 bwiki_link 在 pet_form_manual_overrides 里多为旧站 rocom 链接，
        # 且旧站数据已过期（新增精灵/赛季字段/特性名均滞后）。只要该形态命中 nrc
        # 图鉴索引，就改用图鉴卡上的 nrc 链接抓详情；未命中（nrc 无此形态等）时
        # 回退 DB 链接，保证链路不中断。
        link = bwiki_link
        if catalog_entry and NRC_SITE_MARK in (catalog_entry.get('bwiki_link') or ''):
            link = catalog_entry['bwiki_link']

        if not link:
            errors.skipped += 1
            logger.warning(f'  bwiki_link 为空，跳过')
            continue

        pet_data, skills = scrape_pet_page(
            link, pname, session, logger, cache=cache,
            # 头图错配校验仅对 default 形态生效（首领/变体页面头图非自身 gid）；
            # 仅旧站回退路径使用，nrc 详情页不走该校验
            expected_gid=game_pet_id if ftype == 'default' else None,
            catalog_entry=catalog_entry,
        )
        if pet_data is None:
            errors.fetch_failed += 1
            continue

        key = (pno, pname, fname or '')
        pet_data['pokedex_no'] = pno
        pet_data['pet_name'] = pname
        pet_data['form_name'] = fname
        pet_data['form_type'] = ftype
        pet_data['bwiki_link'] = bwiki_link
        bwiki_pets[key] = pet_data

        # 收集技能（按 name 去重）
        for sk in skills:
            if sk['name'] not in bwiki_skills:
                bwiki_skills[sk['name']] = sk
            bwiki_pet_skills.setdefault(key, []).append(
                (sk['name'], sk.get('learn_method', 'level_up'), sk.get('learn_level'))
            )

        # 请求间延迟（反爬）— 缓存命中时跳过延迟
        if cache is None or cache.network_used:
            delay = random.uniform(REQUEST_DELAY_MIN, REQUEST_DELAY_MAX)
            logger.debug(f'  等待 {delay:.1f}s ...')
            time.sleep(delay)
            # 重置标记，下轮由 fetch_page 重新设置
            if cache is not None:
                cache.network_used = False

    # ── 抓取新增精灵 ──
    for new_pet in new_pets:
        processed += 1
        pno = new_pet['pokedex_no']
        pname = new_pet['pet_name']
        fname = new_pet.get('form_name')
        logger.info(f'[{processed}/{total}] NO.{pno} {pname} ({fname or "默认"}) [新增]')

        pet_data, skills = scrape_pet_page(
            new_pet['bwiki_link'], pname, session, logger, cache=cache,
            # 新增项本身即图鉴卡 entry（_parse_filter_entry 输出），直接复用
            catalog_entry=new_pet,
        )
        if pet_data is None:
            errors.fetch_failed += 1
            continue

        key = (pno, pname, fname or '')
        pet_data['pokedex_no'] = pno
        pet_data['pet_name'] = pname
        pet_data['form_name'] = fname
        pet_data['form_type'] = new_pet.get('form_type', 'default')
        pet_data['bwiki_link'] = new_pet['bwiki_link']

        # 补充筛选页数据（Bwiki 页面解析不到时的兜底）
        if not pet_data.get('primary_type'):
            pet_data['primary_type'] = new_pet.get('primary_type', 'normal')
        stats = new_pet.get('stats', {})
        if not pet_data.get('hp'):
            pet_data['hp'] = stats.get('hp', 0)
            pet_data['attack'] = stats.get('attack', 0)
            pet_data['magic_attack'] = stats.get('magic_attack', 0)
            pet_data['defense'] = stats.get('defense', 0)
            pet_data['magic_defense'] = stats.get('magic_defense', 0)
            pet_data['speed'] = stats.get('speed', 0)

        bwiki_pets[key] = pet_data

        for sk in skills:
            if sk['name'] not in bwiki_skills:
                bwiki_skills[sk['name']] = sk
            bwiki_pet_skills.setdefault(key, []).append(
                (sk['name'], sk.get('learn_method', 'level_up'), sk.get('learn_level'))
            )

        delay = random.uniform(REQUEST_DELAY_MIN, REQUEST_DELAY_MAX)
        logger.debug(f'  等待 {delay:.1f}s ...')
        time.sleep(delay)

    # 技能赛季回填：赛季只在 nrc 技能图鉴卡上，精灵详情页技能卡不含该字段
    backfill_skill_seasons(session, logger, bwiki_skills, cache=cache)

    logger.info(
        f'抓取完成: {len(bwiki_pets)} 精灵, {len(bwiki_skills)} 技能 | '
        f'错误: 抓取失败={errors.fetch_failed}, 跳过={errors.skipped}'
    )
    return bwiki_pets, bwiki_skills, bwiki_pet_skills


# ══════════════════════════════════════════════════════════════
# 阶段 2.5：构建进化链
# ══════════════════════════════════════════════════════════════

def build_evolution_chains(bwiki_pets, logger):
    """阶段 2.5：构建进化链，设置 evolution_stage。

    按 first_stage_name 分组，组内按罗马数字 stage 排序得到进化顺序，
    然后为每个 pokedex_no 设置 evolution_stage（1, 2, 3, ...）。

    注意: evolves_from_id 和 family_id 在 PET_FORMS_PRESERVE 中，
    不通过标准 diff/write 流程覆盖。它们在 write_to_db 后通过
    rebuild_evolution_chains_in_db() 单独重建（仅填充空值或强制重建）。

    Args:
        bwiki_pets: 抓取的精灵数据字典（会被原地修改，添加 evolution_stage）。
        logger: 日志。
    """
    # 精灵阶段排序权重
    # leader 形态的 pet_stage 为空，排序时 STAGE_ORDER.get('', 50) = 50，自动排在最后
    STAGE_ORDER = {
        'Ⅰ阶': 1, 'Ⅱ阶': 2, 'Ⅲ阶': 3, 'Ⅳ阶': 4, 'Ⅴ阶': 5, 'Ⅵ阶': 6,
        '一阶形态': 1, '二阶形态': 2, '三阶形态': 3,
        '基础形态': 0, '最终形态': 99,  # 向后兼容旧数据
    }

    # 构建所有精灵的进化数据（按 pokedex_no 去重，default 优先）
    all_evo_data = {}
    for key, pet_data in bwiki_pets.items():
        pno = pet_data['pokedex_no']
        new_data = {
            'first_stage_name': pet_data.get('first_stage_name', ''),
            'pet_stage': pet_data.get('pet_stage', ''),
            'evolution_condition': pet_data.get('evolution_condition', ''),
            'pet_name': pet_data['pet_name'],
        }
        if pno not in all_evo_data:
            all_evo_data[pno] = new_data
        elif pet_data.get('form_type') == 'default':
            # default 优先级最高：覆盖非空字段
            for k, v in new_data.items():
                if v:
                    all_evo_data[pno][k] = v
        else:
            # variant/leader 作为补充：仅填充空字段
            for k, v in new_data.items():
                if not all_evo_data[pno].get(k) and v:
                    all_evo_data[pno][k] = v

    # 按 first_stage_name 分组
    families_by_first = {}
    for pno, data in all_evo_data.items():
        fsn = data['first_stage_name'] or data['pet_name']
        families_by_first.setdefault(fsn, []).append(
            (pno, data['pet_stage'], data['pet_name'])
        )

    # 为每个 pokedex_no 设置 evolution_stage
    for first_name, members in families_by_first.items():
        sorted_members = sorted(members, key=lambda m: STAGE_ORDER.get(m[1], 50))
        evo_order = [m[0] for m in sorted_members]
        for i, pno in enumerate(evo_order):
            evolution_stage = i + 1
            # 更新 bwiki_pets 中所有该 pokedex_no 的精灵
            for key, pet_data in bwiki_pets.items():
                if pet_data['pokedex_no'] == pno:
                    pet_data['evolution_stage'] = evolution_stage

    # 首领形态 evolution_stage 修正（用户确认规则）：
    # 首领化算一个独立进化阶级，evolution_stage = 同编号基础形态 + 1。
    # 因为首领形态与基础形态共享同一 pokedex_no，上面的循环会给它们赋相同的值，
    # 这里需要为 form_type=='leader' 的形态单独 +1。
    for key, pet_data in bwiki_pets.items():
        if pet_data.get('form_type') != 'leader':
            continue
        # 查找同 pokedex_no 的 default 形态的 evolution_stage
        base_stage = None
        for k2, pd2 in bwiki_pets.items():
            if (pd2['pokedex_no'] == pet_data['pokedex_no']
                    and pd2.get('form_type') == 'default'
                    and pd2.get('evolution_stage') is not None):
                base_stage = pd2['evolution_stage']
                break
        if base_stage is not None:
            pet_data['evolution_stage'] = base_stage + 1

    logger.info(f'进化链构建完成: {len(families_by_first)} 个家族')


# ══════════════════════════════════════════════════════════════
# 阶段 2.5b：形态变体生态数据继承
# ══════════════════════════════════════════════════════════════

# 生态字段集合：Bwiki 页面中"全有或全无"的字段组
# 这些字段在部分页面（首领形态、形态变体页面）上整体缺失，
# 但同进化链的其他形态通常拥有完整数据
ECO_INHERIT_FIELDS = {
    'star_value', 'review_price', 'gender_ratio', 'egg_group',
    'talent_list', 'topic_list', 'distribution',
}


def inherit_eco_data_from_family(bwiki_pets, logger):
    """为生态字段缺失的形态，从同进化链的其他形态继承生态数据。

    背景：
        Bwiki 上约 63 个页面缺少生态信息（star_value/gender_ratio/egg_group 等）。
        这些页面主要是首领形态（20 个）和形态变体（43 个），它们的 Bwiki 页面
        只有 3 个 imgtext-row（种族资质/身高/体重），缺少星光值/洛克贝/性别/蛋组。

    继承策略（两级回退）：
        1. 名称前缀匹配：形态名去掉 （...） 后缀后，匹配同编号或同进化链的基础形态
        2. 进化链家族匹配：通过 first_stage_name 找到同家族中拥有生态数据的成员

    字段级继承规则：
        - 仅当当前形态的某生态字段为 None 时，才从来源继承
        - 已有值的字段不覆盖
        - 继承来源记录在 _field_sources 中，便于审计追踪

    Args:
        bwiki_pets: 抓取的精灵数据字典（会被原地修改）。
        logger: 日志。

    Returns:
        继承统计 dict。
    """
    stats = {'inherited': 0, 'fields_inherited': 0, 'skipped': 0}

    # 按 first_stage_name 分组构建家族索引
    families = {}
    for key, pet_data in bwiki_pets.items():
        fsn = pet_data.get('first_stage_name', '') or pet_data.get('first_stage', '')
        if fsn:
            families.setdefault(fsn, []).append((key, pet_data))

    # 也按 pokedex_no 分组（用于名称前缀匹配）
    pno_groups = {}
    for key, pet_data in bwiki_pets.items():
        pno = pet_data.get('pokedex_no') or key[0]
        pno_groups.setdefault(pno, []).append((key, pet_data))

    for key, pet_data in bwiki_pets.items():
        # 判断是否需要继承（至少一个生态字段为 None 或空字符串）
        needs_inherit = any(
            not pet_data.get(f) for f in ECO_INHERIT_FIELDS
        )
        if not needs_inherit:
            continue

        pno = pet_data.get('pokedex_no') or key[0]
        pname = pet_data.get('pet_name') or key[1]
        fsn = pet_data.get('first_stage_name', '') or pet_data.get('first_stage', '')

        # 候选来源池：同家族成员 + 同编号成员
        candidates = []
        if fsn and fsn in families:
            candidates.extend(families[fsn])
        if pno in pno_groups:
            for ckey, cpet in pno_groups[pno]:
                if ckey != key and (ckey, cpet) not in candidates:
                    candidates.append((ckey, cpet))

        # 策略 1：名称前缀匹配（形态变体去掉 （...） 后缀）
        base_name = re.sub(r'（.*）$', '', pname)

        def _has_eco_data(cpet):
            """检查候选是否至少有一个目标缺失的生态字段有值"""
            for f in ECO_INHERIT_FIELDS:
                if not pet_data.get(f) and cpet.get(f):
                    return True
            return False

        if base_name != pname:
            for ckey, cpet in candidates:
                cname = cpet.get('pet_name') or ckey[1]
                if cname == base_name and _has_eco_data(cpet):
                    _apply_eco_inheritance(pet_data, cpet, ckey[1], stats, logger)
                    break
            else:
                # 策略 2：同家族中第一个有生态数据的成员
                for ckey, cpet in candidates:
                    if _has_eco_data(cpet):
                        _apply_eco_inheritance(pet_data, cpet, ckey[1], stats, logger)
                        break
        else:
            # 非变体名称，直接用家族成员
            for ckey, cpet in candidates:
                if _has_eco_data(cpet):
                    _apply_eco_inheritance(pet_data, cpet, ckey[1], stats, logger)
                    break

    logger.info(
        f'生态数据继承完成: {stats["inherited"]} 个精灵继承, '
        f'{stats["fields_inherited"]} 个字段, 跳过 {stats["skipped"]} 个'
    )
    return stats


def _apply_eco_inheritance(target, source, source_name, stats, logger):
    """将 source 的生态字段继承到 target（仅填充 None 字段）。

    Args:
        target: 待填充的 pet_data dict（会被原地修改）。
        source: 数据来源 pet_data dict。
        source_name: 来源精灵名（用于日志和来源追踪）。
        stats: 统计 dict。
        logger: 日志。
    """
    sources = target.setdefault('_field_sources', {})
    inherited_count = 0
    for field in ECO_INHERIT_FIELDS:
        cur_val = target.get(field)
        # 跳过已有有效值的字段（None 和空字符串视为缺失）
        if cur_val is not None and cur_val != '':
            continue
        src_val = source.get(field)
        if src_val is None or src_val == '':
            continue  # 来源也没有
        target[field] = src_val
        original_src = source.get('_field_sources', {}).get(field, 'bwiki_html')
        sources[field] = f'inherited_from_family:{source_name}:{original_src}'
        inherited_count += 1

    if inherited_count > 0:
        stats['inherited'] += 1
        stats['fields_inherited'] += inherited_count
        logger.debug(
            f'  生态继承: {target.get("pet_name", "")} <- {source_name} '
            f'({inherited_count} 个字段)'
        )
    else:
        stats['skipped'] += 1


# ══════════════════════════════════════════════════════════════
# 阶段 2.6：身高/体重数据源决策 + 默认形态数据继承
# ══════════════════════════════════════════════════════════════

def _load_petbase_hw_map(logger):
    """加载 PETBASE_CONF.json 中的身高/体重映射（过滤占位值）。

    Returns:
        (name_to_hw, petbase_path) 元组。
        name_to_hw: {pet_name_norm: {'height_min', 'height_max', 'weight_min', 'weight_max'}}
        petbase_path: 实际加载的文件路径或 None。
    """
    petbase_paths = [
        os.path.join(PROJECT_ROOT, 'temp_references', 'github_references',
                     'pak-public-kit', 'output', 'data', 'tables', 'PETBASE_CONF.json'),
        os.path.join(PROJECT_ROOT, 'temp_references', 'github_references',
                     'rocom.aoe.top', 'public', 'data', 'tables', 'PETBASE_CONF.json'),
    ]

    petbase_path = None
    for p in petbase_paths:
        if os.path.exists(p):
            petbase_path = p
            break

    if not petbase_path:
        logger.warning('未找到 PETBASE_CONF.json，身高/体重仅依赖 Bwiki HTML 解析值')
        logger.info(f'  已搜索路径: {petbase_paths}')
        return {}, None

    with open(petbase_path, 'r', encoding='utf-8') as f:
        petbase_data = json.load(f)

    rows_data = petbase_data.get('RocoDataRows', petbase_data)

    name_to_hw = {}
    placeholder_count = 0
    for _base_conf_id, entry in rows_data.items():
        name = entry.get('name', '')
        if not name:
            continue
        # 跳过占位值：H=10~100, W=10~100 视为缺失
        if is_petbase_hw_placeholder(entry):
            placeholder_count += 1
            continue
        height_low = entry.get('height_low')
        height_high = entry.get('height_high')
        weight_low = entry.get('weight_low')
        weight_high = entry.get('weight_high')
        if height_low is None or height_high is None or weight_low is None or weight_high is None:
            continue
        hw = {
            'height_min': float(height_low),
            'height_max': float(height_high),
            'weight_min': float(weight_low),
            'weight_max': float(weight_high),
        }
        if not is_valid_hw(hw):
            continue
        norm_name = normalize_pet_name_for_hw(name)
        # 同一名字只保留第一条有效数据（PETBASE 按精灵物种提供数据）
        if norm_name not in name_to_hw:
            name_to_hw[norm_name] = hw

    logger.info(
        f'从 PETBASE_CONF.json 加载身高/体重: 有效 {len(name_to_hw)} 条, '
        f'跳过占位值 {placeholder_count} 条, 路径: {petbase_path}'
    )
    return name_to_hw, petbase_path


def resolve_height_weight(bwiki_pets, db_pets, logger):
    """按决策矩阵为每个精灵确定身高/体重来源。

    决策优先级：
      1. Bwiki HTML（形态级精确值）：scrape_pet_page 已转换为 cm/g。
      2. PETBASE_CONF.json（按精灵物种提供数据）：仅使用非占位且校验通过的值。
      3. DB 现值：两源均无且 DB 有有效值时，保留 DB 现值（不生成 diff）。
      4. 缺失：全部无效，标记为 unavailable。

    副作用：
      - 原地修改 bwiki_pets 中各 pet_data 的 height_min/max、weight_min/max。
      - 更新 _field_sources 中 H/W 字段的来源标记。

    Args:
        bwiki_pets: {(pokedex_no, pet_name, form_name): pet_data}
        db_pets: 同键结构的 DB 现有数据。
        logger: 日志。

    Returns:
        统计字典 {'bwiki': N, 'petbase': N, 'db_current': N, 'unavailable': N,
                 'placeholder_skipped': N}。
    """
    petbase_map, _ = _load_petbase_hw_map(logger)
    stats = {
        'bwiki': 0,
        'petbase': 0,
        'db_current': 0,
        'unavailable': 0,
        'placeholder_skipped': 0,
    }

    for key, pet_data in bwiki_pets.items():
        pno, pname, fname = key
        sources = pet_data.setdefault('_field_sources', {})

        # 优先级 1：Bwiki HTML（已转换为 cm/g）
        bwiki_hw = extract_hw_from_petdata(pet_data)
        if is_valid_hw(bwiki_hw):
            pet_data['height_min'] = bwiki_hw['height_min']
            pet_data['height_max'] = bwiki_hw['height_max']
            pet_data['weight_min'] = bwiki_hw['weight_min']
            pet_data['weight_max'] = bwiki_hw['weight_max']
            for k in ('height_min', 'height_max', 'weight_min', 'weight_max'):
                sources[k] = 'bwiki_html'
            stats['bwiki'] += 1
            continue

        # 优先级 2：PETBASE_CONF.json（非占位）
        norm_name = normalize_pet_name_for_hw(pname)
        pb_hw = petbase_map.get(norm_name)
        if pb_hw and is_valid_hw(pb_hw):
            pet_data['height_min'] = pb_hw['height_min']
            pet_data['height_max'] = pb_hw['height_max']
            pet_data['weight_min'] = pb_hw['weight_min']
            pet_data['weight_max'] = pb_hw['weight_max']
            for k in ('height_min', 'height_max', 'weight_min', 'weight_max'):
                sources[k] = 'petbase_conf'
            stats['petbase'] += 1
            continue

        # 优先级 3：DB 现值（保留，不生成覆盖 diff）
        db_pet = db_pets.get(key)
        if db_pet:
            db_hw = extract_hw_from_petdata(db_pet)
            if is_valid_hw(db_hw):
                pet_data['height_min'] = db_hw['height_min']
                pet_data['height_max'] = db_hw['height_max']
                pet_data['weight_min'] = db_hw['weight_min']
                pet_data['weight_max'] = db_hw['weight_max']
                for k in ('height_min', 'height_max', 'weight_min', 'weight_max'):
                    sources[k] = 'db_current'
                stats['db_current'] += 1
                continue

        # 优先级 4：缺失
        for k in ('height_min', 'height_max', 'weight_min', 'weight_max'):
            pet_data[k] = None
            sources[k] = 'unavailable'
        stats['unavailable'] += 1

    logger.info(
        f'身高/体重决策完成: '
        f'Bwiki HTML={stats["bwiki"]}, PETBASE={stats["petbase"]}, '
        f'DB 现值={stats["db_current"]}, 缺失={stats["unavailable"]} '
        f'(总计 {len(bwiki_pets)} 个精灵)'
    )
    return stats


def _is_default_form(form_name):
    """判断 form_name 是否为默认形态。"""
    return not form_name or form_name == '本来的样子'


def inherit_default_form_data(bwiki_pets, db_pets, logger):
    """为无 Bwiki 数据或关键字段缺失的默认形态，从同编号 variant 形态继承展示/生态字段。

    触发条件（需同时满足）：
      - DB 中该形态为默认形态（form_name 为空或 '本来的样子'）。
      - 该形态自身无 Bwiki 页面数据，或核心字段（description、H/W）来源为 unavailable。

    来源选择（同一 pokedex_no 下）：
      按数据完整度打分，取最高者：
        - description 非空：+3
        - H/W 来源非 unavailable：+2
        - icon_url 非空：+1
      平局时选 description 最长者；仍平局选第一个候选。
      废弃原策略中不现实的 '本来的样子' 优先条件（DB 中 variant 形态名通常为具体形态名）。

    继承规则（字段级回退）：
      - 仅当默认形态的某个字段为空/缺失时，才从来源 variant 继承该字段。
      - 已有有效值的字段保持不动，避免覆盖。
      - 继承字段范围：description, height_min/max, weight_min/max, star_value,
        review_price, stat_total, gender_ratio, egg_group, talent_list, topic_list,
        icon_url, has_shiny。

    Args:
        bwiki_pets: 抓取到的精灵数据（会被原地补充/修改）。
        db_pets: DB 现有精灵数据。
        logger: 日志。

    Returns:
        继承统计 {'inherited': N, 'skipped': N, 'fields_inherited': dict}。
    """
    NEED_INHERIT = {'description', 'height_min', 'height_max', 'weight_min', 'weight_max'}
    INHERIT_FIELDS = {
        'description', 'height_min', 'height_max', 'weight_min', 'weight_max',
        'star_value', 'review_price', 'stat_total',
        'gender_ratio', 'egg_group', 'talent_list', 'topic_list',
        'icon_url', 'has_shiny',
    }

    def _score_variant(vpet):
        """评估 variant 形态作为继承来源的完整度。"""
        score = 0
        sources = vpet.get('_field_sources', {})
        desc = (vpet.get('description') or '').strip()
        if desc:
            score += 3
        if sources.get('height_min', 'unavailable') != 'unavailable':
            score += 2
        if vpet.get('icon_url'):
            score += 1
        return score

    def _has_missing_core_fields(pet_data):
        """判断 pet_data 是否缺少 description 或 H/W 等核心字段。"""
        sources = pet_data.get('_field_sources', {})
        desc_src = sources.get('description', 'unavailable')
        hw_src = sources.get('height_min', 'unavailable')
        return desc_src == 'unavailable' or hw_src == 'unavailable'

    stats = {'inherited': 0, 'skipped': 0, 'fields_inherited': {}}

    # 按 pokedex_no 分组已抓取的形态
    pno_to_bwiki_forms = {}
    for key, pet_data in bwiki_pets.items():
        pno = key[0]
        pno_to_bwiki_forms.setdefault(pno, []).append((key, pet_data))

    for key, db_pet in db_pets.items():
        pno, pname, fname = key
        if not _is_default_form(fname):
            continue

        bpet = bwiki_pets.get(key)
        if bpet is not None and not _has_missing_core_fields(bpet):
            # 默认形态已有完整 Bwiki 数据，无需继承
            stats['skipped'] += 1
            continue

        variants = pno_to_bwiki_forms.get(pno, [])
        if not variants:
            stats['skipped'] += 1
            continue

        # 选择最佳来源：按完整度打分，平局按 description 长度
        best_pet = None
        best_key = None
        best_score = -1
        best_desc_len = -1
        for vkey, vpet in variants:
            score = _score_variant(vpet)
            desc_len = len((vpet.get('description') or '').strip())
            if (score > best_score or
                (score == best_score and desc_len > best_desc_len)):
                best_pet = vpet
                best_key = vkey
                best_score = score
                best_desc_len = desc_len

        if best_pet is None:
            stats['skipped'] += 1
            continue

        source_name = best_key[2] or '默认'

        # 创建或复用继承条目
        if bpet is None:
            inherited = {
                'pokedex_no': pno,
                'pet_name': pname,
                'form_name': fname,
                '_field_sources': {'_origin': f'inherited_from_variant:{source_name}'},
            }
            # 补全身份字段（来自 DB，仅用于 compute_form_uid / diff 等场景，不写入）
            inherited['form_type'] = db_pet.get('form_type', 'default')
            inherited['primary_type'] = db_pet.get('primary_type', 'normal')
            inherited['secondary_type'] = db_pet.get('secondary_type') or ''
            inherited['hp'] = db_pet.get('hp', 0)
            inherited['attack'] = db_pet.get('attack', 0)
            inherited['magic_attack'] = db_pet.get('magic_attack', 0)
            inherited['defense'] = db_pet.get('defense', 0)
            inherited['magic_defense'] = db_pet.get('magic_defense', 0)
            inherited['speed'] = db_pet.get('speed', 0)
            inherited['evolution_stage'] = db_pet.get('evolution_stage')
            inherited['bwiki_link'] = db_pet.get('bwiki_link')
            created = True
        else:
            inherited = bpet
            created = False

        # 字段级继承：只填充缺失字段
        sources = inherited.setdefault('_field_sources', {})
        fields_inherited_this = 0
        for field in INHERIT_FIELDS:
            # 当前值是否为空/缺失
            cur_val = inherited.get(field)
            cur_src = sources.get(field, 'unavailable')
            if cur_val is not None and cur_val != '' and cur_src != 'unavailable':
                continue  # 已有有效值，不覆盖
            src_val = best_pet.get(field)
            if src_val is None or src_val == '':
                continue  # 来源也没有，不填充
            inherited[field] = src_val
            original_src = best_pet.get('_field_sources', {}).get(field, 'bwiki_html')
            sources[field] = f'inherited_from_variant:{source_name}:{original_src}'
            stats['fields_inherited'][field] = stats['fields_inherited'].get(field, 0) + 1
            fields_inherited_this += 1

        if created or fields_inherited_this > 0:
            bwiki_pets[key] = inherited
            stats['inherited'] += 1
            logger.debug(
                f'  默认形态继承: NO.{pno} {pname} ({fname or "默认"}) <- {source_name}'
            )
        else:
            stats['skipped'] += 1

    logger.info(
        f'默认形态继承完成: 继承 {stats["inherited"]} 条, '
        f'跳过 {stats["skipped"]} 条, 字段级继承 {sum(stats["fields_inherited"].values())} 个'
    )
    return stats


def collect_unavailable_forms(db_pets, bwiki_pets, logger):
    """收集 DB 中有但 Bwiki 无可用数据的形态清单。

    判定条件（满足其一即可）：
      - DB 中无 bwiki_link。
      - bwiki_pets 中不存在该形态（抓取失败或未继承）。
      - description 与 H/W 全部缺失（来源为 unavailable）。

    Args:
        db_pets: DB 现有精灵数据。
        bwiki_pets: 抓取/继承后的精灵数据。
        logger: 日志。

    Returns:
        list of {'key': (pno, pname, fname), 'reason': str, 'detail': str}。
    """
    unavailable = []
    for key, db_pet in db_pets.items():
        pno, pname, fname = key
        reason = None
        detail = ''

        if not db_pet.get('bwiki_link'):
            reason = '无 bwiki_link'
            detail = 'pet_form_manual_overrides 中未配置链接'
        elif key not in bwiki_pets:
            reason = '抓取失败'
            detail = '页面抓取失败且无同编号 variant 可继承'
        else:
            bpet = bwiki_pets[key]
            sources = bpet.get('_field_sources', {})
            desc_src = sources.get('description', 'unavailable')
            hw_src = sources.get('height_min', 'unavailable')
            if desc_src == 'unavailable' and hw_src == 'unavailable':
                reason = '字段全部缺失'
                detail = 'description 与 H/W 均无可用来源'

        if reason:
            unavailable.append({
                'key': key,
                'reason': reason,
                'detail': detail,
            })

    logger.info(f'Bwiki 不可用形态统计: {len(unavailable)} 条')
    return unavailable


# ══════════════════════════════════════════════════════════════
# 差异对比
# ══════════════════════════════════════════════════════════════

def _is_hw_placeholder_row(db_pet):
    """判断 DB 中的 H/W 四字段是否为占位值（H=10~100, W=10~100）。"""
    if not db_pet:
        return False
    try:
        return (
            float(db_pet.get('height_min', 0)) == 10 and
            float(db_pet.get('height_max', 0)) == 100 and
            float(db_pet.get('weight_min', 0)) == 10 and
            float(db_pet.get('weight_max', 0)) == 100
        )
    except (TypeError, ValueError):
        return False


def diff_pets(bwiki_pets, db_pets):
    """对比精灵数据差异。

    匹配策略: 按 (pokedex_no, pet_name, form_name) 匹配。
    字段策略:
      - A 类（OVERWRITE）字段变更 → modified
      - C 类（REDLINE）字段变更 → redline
      - B 类（PRESERVE）字段不对比
      - H/W 占位值（10~100/10~100）可被清空为 NULL

    Args:
        bwiki_pets: Bwiki 抓取的精灵数据。
        db_pets: DB 现有精灵数据。

    Returns:
        {'new': [...], 'modified': [...], 'redline': [...]}
    """
    result = {'new': [], 'modified': [], 'redline': []}
    hw_fields = {'height_min', 'height_max', 'weight_min', 'weight_max'}

    for key, bpet in bwiki_pets.items():
        if key not in db_pets:
            result['new'].append({'key': key, 'bwiki': bpet})
            continue

        db_pet = db_pets[key]
        changes = {}
        redline_changes = {}
        db_hw_placeholder = _is_hw_placeholder_row(db_pet)

        # 对比 A 类（覆盖）字段
        for field in PET_FORMS_OVERWRITE:
            if field not in bpet:
                continue  # Bwiki 没有这个字段，跳过
            old_val = db_pet.get(field)
            new_val = bpet[field]
            # 通用规则：新值非空且与旧值不同 → 生成 diff
            if _norm(old_val) != _norm(new_val) and new_val is not None:
                changes[field] = (old_val, new_val)
                continue
            # 特殊规则：H/W 占位值允许被清空为 NULL
            if (
                field in hw_fields
                and db_hw_placeholder
                and new_val is None
                and old_val is not None
            ):
                changes[field] = (old_val, new_val)

        # 对比 C 类（红线）字段
        # 2026-07-22 修正：primary_type/secondary_type 从空 → 有值视为缺失补全（A 类），
        # 因为样本分析确认解析器可正常提取这些属性；仅当 DB 已有值且 Bwiki 提议变更时
        # 才视为红线（属性变更=假数据，需人工确认）。
        for field in PET_FORMS_REDLINE:
            if field not in bpet:
                continue
            old_val = db_pet.get(field)
            new_val = bpet[field]
            if _norm(old_val) != _norm(new_val) and new_val is not None:
                if field in ('primary_type', 'secondary_type') and not old_val:
                    changes[field] = (old_val, new_val)
                else:
                    redline_changes[field] = (old_val, new_val)

        # 属性对整体处置（2026-09-12）：nrc 主/副属性取自同一处（.roco-ident-types），
        # 是不可拆的配对。若主属性被判为红线（DB 已有值且 nrc 提议变更），则副属性的
        # 「空 → 有值」补全也必须一并转红线——否则只落副属性会产出非法组合。
        # 实测事故：圣水迪莫 DB=water/-，nrc=light/water → 只补副属性得 water/water；
        # 圣火迪莫 DB=fire/-，nrc=light/fire → 得 fire/fire（主副同属性）。
        # 整对延后人工复核（bwiki_checklist.yaml），不自动写入。
        if 'primary_type' in redline_changes and 'secondary_type' in changes:
            redline_changes['secondary_type'] = changes.pop('secondary_type')

        if changes:
            result['modified'].append({
                'key': key, 'db_row': db_pet, 'bwiki': bpet, 'changes': changes,
                'field_sources': bpet.get('_field_sources', {}),
            })
        if redline_changes:
            for field, (old, new) in redline_changes.items():
                result['redline'].append({
                    'key': key, 'field': field, 'old_value': old, 'new_value': new,
                    'db_row': db_pet, 'bwiki': bpet,
                })

    return result


def _skill_match_score(db_skill, bskill):
    """计算 DB 技能与 Bwiki 技能的综合匹配评分（越低越相似）。

    多条件约束逐项累加罚分:
      - usage 不一致（Bwiki 不提供，跳过）: +10
      - category 不一致: +10
      - cost_base 不一致: +5
      - power_value 不一致: +5

    Bwiki 不提供 usage，最高罚分为 10+5+5=20。
    阈值 SKILL_MATCH_THRESHOLD=20 意味着三个字段都不一致才视为未匹配。
    """
    score = 0
    # usage 不一致（Bwiki 不提供 usage，有值时才比较）
    if 'usage' in bskill and db_skill.get('usage') != bskill.get('usage'):
        score += 10
    # category 不一致
    if 'category' in bskill and db_skill.get('category') != bskill.get('category'):
        score += 10
    # cost_base 不一致
    if 'cost_base' in bskill and db_skill.get('cost_base') != bskill.get('cost_base'):
        score += 5
    # power_value 不一致（None vs 数值也算不一致）
    if 'power_value' in bskill and db_skill.get('power_value') != bskill.get('power_value'):
        score += 5
    return score


def diff_skills(bwiki_skills, db_skills_by_name):
    """对比技能数据差异。

    匹配策略（用户确认 2026-07-23 修订）:
      Round 1: name 匹配（同名技能始终视为同一技能，游戏技能名是唯一标识）
        - 同名 → 匹配，写入 modified（无论评分高低）
        - 评分 >= SKILL_MATCH_THRESHOLD → 在报告中标记"参数差异较大"警告，
          但仍执行更新（Bwiki 数据视为最新版本）
      Round 2: DB 中没有的 Bwiki 技能 → 新增

    Returns:
        {'new': [...], 'modified': [...], 'redline': [...], 'unmatched': [...]}
    """
    result = {'new': [], 'modified': [], 'redline': [], 'unmatched': []}

    matched_bwiki_names = set()

    # Round 1: name 匹配（同名 = 同一技能，评分仅作警告）
    name_matched_count = 0
    warn_count = 0
    for name, db_skill in db_skills_by_name.items():
        bskill = bwiki_skills.get(name)
        if not bskill:
            continue  # DB 中有但 Bwiki 中没有，跳过

        best_score = _skill_match_score(db_skill, bskill)

        # 评分 >= 阈值：参数差异较大，记录警告但仍执行更新
        if best_score >= SKILL_MATCH_THRESHOLD:
            result['unmatched'].append({
                'name': name,
                'db_row': db_skill,
                'best_bwiki': bskill,
                'best_score': best_score,
                'reason': f'参数差异较大（评分 {best_score} >= 阈值 {SKILL_MATCH_THRESHOLD}），'
                          f'但仍执行同步更新',
            })
            logging.info(
                f'  参数差异警告: {name} (DB id={db_skill["id"]}, 评分={best_score}) '
                f'— 同名技能仍执行更新'
            )
            warn_count += 1
            # 不再 continue，继续走 _diff_one_skill 执行更新

        matched_bwiki_names.add(name)
        _diff_one_skill(db_skill, bskill, result)
        name_matched_count += 1

    logging.info(f'  Round 1 name 匹配: {name_matched_count} 条，'
                 f'参数差异警告 {warn_count} 条（仍执行更新）')

    # Round 2: 未匹配的 Bwiki 技能 → 新增
    for name, bskill in bwiki_skills.items():
        if name not in matched_bwiki_names:
            result['new'].append({'bwiki': bskill})

    return result


# 名词标记（前端术语弹窗 / 交叉链接依赖）：<desc_id=1016>应对攻击</>、<term_uid=…>名词</>
# 由 tools/apply_term_markers.py 写入 DB，flatten 后保留名词原文。
_TERM_MARKER_RE = re.compile(r'<(?:desc_id=\d+|term_uid=[^>]+)>([^<]*)</>')


def _strip_term_markers(value):
    """剥离名词标记标签、保留名词文本（仅用于比较，不写库）。

    nrc 站原文为纯文本、不含标记；DB 技能描述被 apply_term_markers.py 写入过标记。
    因此比较前需剥离，否则「纯标记差异」会被误判为描述变更并清空 DB 标记。
    """
    if not isinstance(value, str):
        return value
    return _TERM_MARKER_RE.sub(r'\1', value)


def _diff_one_skill(db_skill, bskill, result):
    """对比单个已匹配的技能对，将变更写入 result。"""
    name = bskill.get('name', '')
    changes = {}

    for field in SKILLS_OVERWRITE:
        if field not in bskill:
            continue  # Bwiki 没有这个字段，跳过
        old_val = db_skill.get(field)
        new_val = bskill[field]
        # description 需剥离名词标记后比较（2026-09-12）：
        # 纯标记差异不算变更，保留 DB 原值（含标记），避免清空前端依赖的名词标记。
        if field == 'description':
            cmp_old = _strip_term_markers(old_val)
            cmp_new = _strip_term_markers(new_val)
            # 剥离标记后可能残留空格（如 <desc_id=1031>龙噬印记</> 后的「 。」），
            # 空白差异同样不构成描述变更（否则会清空 DB 名词标记）。
            if isinstance(cmp_old, str) and isinstance(cmp_new, str):
                cmp_old = re.sub(r'\s+', '', cmp_old)
                cmp_new = re.sub(r'\s+', '', cmp_new)
        else:
            cmp_old, cmp_new = old_val, new_val
        if _norm(cmp_old) != _norm(cmp_new):
            changes[field] = (old_val, new_val)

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
            'name': name, 'db_row': db_skill, 'bwiki': bskill, 'changes': changes,
        })


# ══════════════════════════════════════════════════════════════
# 报告生成
# ══════════════════════════════════════════════════════════════

def generate_diff_report(pets_diff, skills_diff, db_version, report_path,
                        unavailable_forms=None, link_suggestions=None):
    """生成 Markdown 差异报告。

    包含: 摘要表 / 红线变更 / 修改详情 / 新增列表 / 未匹配技能 /
          Bwiki 不可用形态清单 / 可补充 bwiki_link 清单
    """
    unavailable_forms = unavailable_forms or []
    link_suggestions = link_suggestions or []
    lines = []
    lines.append('# Bwiki 数据差异报告\n')
    lines.append(f'- 生成时间: {datetime.now().strftime("%Y-%m-%d %H:%M:%S")}')
    # 2026-09-12: 主流程已切换为 nrc 优先（未命中图鉴 key 时回退旧站 rocom 链接），
    # 原硬编码 rocom 文案已过时，改为引用站点标记常量。
    lines.append(f'- 数据源: Bwiki ({NRC_SITE_MARK}，主流程 nrc 优先，未命中回退旧站 rocom)')
    lines.append(f'- 当前 DB 版本: {db_version or "未知"}')
    lines.append('')

    # 关键字段补全统计
    def _count_filled(field):
        return sum(
            1 for item in pets_diff['modified']
            for f, (old, new) in item['changes'].items()
            if f == field and not old
        )

    primary_fill = _count_filled('primary_type')
    secondary_fill = _count_filled('secondary_type')
    description_fill = _count_filled('description')

    # 摘要
    lines.append('## 摘要\n')
    lines.append('| 类别 | 新增 | 修改 | 未匹配 | 红线变更 |')
    lines.append('|---|---|---|---|---|')
    lines.append(f'| pet_forms | {len(pets_diff["new"])} | {len(pets_diff["modified"])} | - | {len(pets_diff["redline"])} |')
    lines.append(f'| skills | {len(skills_diff["new"])} | {len(skills_diff["modified"])} | {len(skills_diff.get("unmatched", []))} | {len(skills_diff["redline"])} |')
    lines.append('')
    lines.append(f'- Bwiki 不可用形态数: **{len(unavailable_forms)}**')
    lines.append(f'- `primary_type` 补全数量: **{primary_fill}**')
    lines.append(f'- `secondary_type` 补全数量: **{secondary_fill}**')
    lines.append(f'- `description` 补全数量: **{description_fill}**')
    lines.append(f'- 可补充 bwiki_link 数量: **{len(link_suggestions)}**')
    lines.append('')

    # Bwiki 不可用形态清单
    if unavailable_forms:
        lines.append('## Bwiki 不可用形态清单\n')
        lines.append('> 以下形态在 DB 中存在，但 Bwiki 无可用数据（无链接 / 抓取失败 / 关键字段全部缺失）。\n')
        lines.append('| pokedex_no | pet_name | form_name | 原因 | 说明 |')
        lines.append('|---|---|---|---|---|')
        for item in unavailable_forms[:200]:
            key = item['key']
            lines.append(
                f'| {key[0]} | {key[1]} | {key[2] or "默认"} | {item["reason"]} | {item["detail"]} |'
            )
        if len(unavailable_forms) > 200:
            lines.append(f'\n...（共 {len(unavailable_forms)} 项，仅显示前 200 项）')
        lines.append('')

    # 红线变更（三字段身份红线 + 属性红线）
    if pets_diff['redline']:
        lines.append('## [RED-LINE] 红线变更（需人工复核）\n')
        lines.append('> 三字段身份红线（pokedex_no/pet_name/form_name）+ 属性红线（primary_type/secondary_type）\n')
        lines.append('> 属性红线: Bwiki 属性变更视为假数据，默认不写入，需人工复核 bwiki_checklist.yaml\n')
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

        # 按数据来源分组统计（从 field_sources 提取）
        source_stats = {}
        for item in pets_diff['modified']:
            field_sources = item.get('field_sources', {})
            for field in item['changes']:
                src = field_sources.get(field, 'unknown')
                # 继承来源携带 variant 形态名，统一归类为 inherited_from_variant
                if isinstance(src, str) and src.startswith('inherited_from_variant'):
                    src = 'inherited_from_variant'
                source_stats[src] = source_stats.get(src, 0) + 1
        if source_stats:
            lines.append('### 数据来源统计\n')
            lines.append('| 来源 | 变更字段数 |')
            lines.append('|---|---|')
            for src, count in sorted(source_stats.items(), key=lambda x: -x[1]):
                lines.append(f'| {src} | {count} |')
            lines.append('')

        # 前 50 条明细（增加来源列）
        lines.append('### 变更明细（前 50 条）\n')
        lines.append('| pokedex_no | pet_name | form_name | 字段 | 旧值 | 新值 | 来源 |')
        lines.append('|---|---|---|---|---|---|---|')
        shown = 0
        for item in pets_diff['modified']:
            if shown >= 50:
                break
            key = item['key']
            field_sources = item.get('field_sources', {})
            for field, (old, new) in item['changes'].items():
                src = field_sources.get(field, 'unknown')
                if isinstance(src, str) and src.startswith('inherited_from_variant'):
                    src = 'inherited_from_variant'
                lines.append(
                    f'| {key[0]} | {key[1]} | {key[2] or "默认"} | {field} | {old} | {new} | {src} |'
                )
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
            b = item['bwiki']
            types = b.get('primary_type', '')
            if b.get('secondary_type'):
                types += f'/{b["secondary_type"]}'
            lines.append(f'| {b.get("pokedex_no")} | {b.get("pet_name")} | {types} | {b.get("hp")} | {b.get("attack")} | {b.get("defense")} | {b.get("speed")} |')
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

    # 参数差异警告（同名技能但参数差异较大，已执行更新）
    unmatched = skills_diff.get('unmatched', [])
    if unmatched:
        lines.append(f'## [WARN] 参数差异警告（{len(unmatched)} 项，已同步更新）\n')
        lines.append(f'> 同名技能但 category/cost_base/power_value 差异较大'
                     f'（评分 >= {SKILL_MATCH_THRESHOLD}）。\n')
        lines.append('> 已执行同步更新（Bwiki 数据视为最新版本），请人工复核以下变更是否合理。\n')
        lines.append('| 技能名 | DB id | DB (usage/category/cost/power) | '
                     'Bwiki (usage/category/cost/power) | 评分 |')
        lines.append('|---|---|---|---|---|')
        for item in unmatched:
            db = item['db_row']
            bd = item['best_bwiki']
            db_info = (f'{db.get("usage")}/{db.get("category")}/'
                       f'{db.get("cost_base")}/{db.get("power_value")}')
            bd_info = (f'{bd.get("usage", "-")}/{bd.get("category")}/'
                       f'{bd.get("cost_base")}/{bd.get("power_value")}')
            lines.append(f'| {item["name"]} | {db["id"]} | {db_info} | {bd_info} | '
                         f'{item["best_score"]} |')
        lines.append('')

    # 新增技能
    if skills_diff['new']:
        lines.append(f'## 新增技能（{len(skills_diff["new"])} 项）\n')
        lines.append('| 技能名 | 属性 | 分类 | 能耗 | 威力 | 描述 |')
        lines.append('|---|---|---|---|---|---|')
        for item in skills_diff['new'][:50]:
            b = item['bwiki']
            desc = (b.get('description') or '')[:40]
            lines.append(f'| {b.get("name")} | {b.get("type")} | {b.get("category")} | {b.get("cost_base")} | {b.get("power_value") or "-"} | {desc} |')
        if len(skills_diff['new']) > 50:
            lines.append(f'\n...（共 {len(skills_diff["new"])} 项，仅显示前 50 项）')
        lines.append('')

    os.makedirs(os.path.dirname(report_path), exist_ok=True)
    with open(report_path, 'w', encoding='utf-8') as fp:
        fp.write('\n'.join(lines))
    return report_path


def generate_checklist(pets_diff, skills_diff, checklist_path):
    """生成确认清单 YAML（简单格式，不依赖 PyYAML）。

    包含:
      - red_line_changes: 红线变更（默认 false）
      - field_overrides: 字段覆盖（默认 true）
      - new_records: 新增记录（默认 true）
    """
    lines = []
    lines.append('# 人工确认清单 — update_bwiki_data.py')
    lines.append(f'# 生成时间: {datetime.now().strftime("%Y-%m-%d %H:%M:%S")}')
    lines.append('# 将需要写入的项的 confirmed 改为 true')
    lines.append('')

    # 红线变更（默认 false）
    lines.append('red_line_changes:')
    lines.append('  pet_forms:')
    for item in pets_diff['redline']:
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

    os.makedirs(os.path.dirname(checklist_path), exist_ok=True)
    with open(checklist_path, 'w', encoding='utf-8') as fp:
        fp.write('\n'.join(lines))
    return checklist_path


# ══════════════════════════════════════════════════════════════
# 简易 YAML 解析（不依赖 PyYAML）
# ══════════════════════════════════════════════════════════════

def parse_checklist(checklist_path):
    """解析确认清单 YAML（简易格式，与 import_bindata_to_db.py 一致）。"""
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

        # 列表项开始（可能带内联键值对，如 "- id: xxx"）
        if line.strip().startswith('- '):
            if current_section == 'red_line_changes' and current_subsection:
                current_item = {}
                result['red_line_changes'][current_subsection].append(current_item)
            # 解析列表项行内的键值对（如 "- id: 1:圣水迪莫:"）
            # 去除 "- " 前缀后，若仍包含 "key: value" 格式则按普通键值对处理
            inline = line.strip()[2:].strip()
            if ':' in inline and current_item is not None:
                key, _, val = inline.partition(':')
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
                if val.lower() == 'true':
                    val = True
                elif val.lower() == 'false':
                    val = False
                elif val == '[]':
                    val = []
                current_item[key] = val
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

def write_to_db(conn, bwiki_pets, bwiki_skills, bwiki_pet_skills,
                pets_diff, skills_diff, db_pets, db_skills, checklist, logger):
    """按确认清单写入 DB（单事务）。

    写入顺序:
      1. 插入新技能（获取新 ID，供后续 pet_form_skills 关联使用）
      2. 更新现有技能（A 类覆盖字段）
      3. 插入新精灵
      4. 更新现有精灵（A 类覆盖字段）
      5. 更新红线字段（仅 confirmed: true 的项）
      6. 重建 pet_form_skills 关联

    Returns:
        stats: dict with write statistics
    """
    stats = {
        'pets_updated': 0, 'pets_inserted': 0,
        'skills_updated': 0, 'skills_inserted': 0,
        'redline_skipped': 0, 'skipped': 0,
        'pet_skills_rebuilt': 0,
    }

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

    # v37: pet_form_skills 关联表列名从 pet_form_id/skill_id 改为
    # pet_form_uid/skill_uid，因此跟踪字典需映射到 *_uid 而非整数 ID。
    # v37 修复（2026-07-22）：UPDATE WHERE 子句改用 form_uid 定位行
    # （packet_form_id 全为 NULL，无法用于 WHERE）。
    key_to_pet_form_uid = {key: db_pet['form_uid'] for key, db_pet in db_pets.items()}
    name_to_skill_uid = {name: db_skill['skill_uid'] for name, db_skill in db_skills.items()}

    # ── 1. 写入新增 skills（获取新 ID）──
    # v37: skills 表新增 skill_uid（TEXT NOT NULL UNIQUE），Bwiki 不提供该字段，
    # 需通过 compute_skill_uid() 生成内容哈希 UID（与 Dart 端一致）。
    # game_skill_id 仍为 INTEGER PRIMARY KEY，由 SQLite 自动分配。
    # 注意：skills.name 有 UNIQUE 约束。diff_skills 已修订（2026-07-23）：
    # 同名技能始终视为同一技能（Round 1 name 匹配），即使参数差异较大（评分 >= 20）
    # 也走 _diff_one_skill 生成 modified 而非加入 new。因此 new 列表仅包含
    # DB 中完全没有的全新技能。此处保留同名检查作为安全兜底，防止意外冲突。
    if new_skills_confirmed:
        # 合成段分配起点：Bwiki 独有技能无真实游戏 ID，从保留段递增分配
        # （用户拍板 2026-09-12，详见 next_synthetic_skill_id）。
        synthetic_skill_id = next_synthetic_skill_id(conn)
        for item in skills_diff['new']:
            b = item['bwiki']
            if b.get('name') in new_exclude_skills:
                stats['skipped'] += 1
                continue
            skill_name = b.get('name')
            # 安全兜底：跳过 DB 已有的同名技能（正常不会触发，diff_skills 已将
            # 同名技能归入 modified；此检查仅防止极端情况下的 name UNIQUE 冲突）
            if skill_name in name_to_skill_uid:
                logger.warning(
                    f'  跳过新增技能（DB 已有同名）: {skill_name} '
                    f'— 请人工确认是否为同一技能'
                )
                stats['skipped'] += 1
                continue
            skill_type = b.get('type', 'normal')
            skill_category = b.get('category', 'status')
            # v37: 生成确定性 skill_uid（SHA-256 哈希前 16 位）
            skill_uid = compute_skill_uid(skill_name, skill_type, skill_category)
            conn.execute('''
                INSERT INTO skills (game_skill_id, skill_uid, name, type, category, usage, cost_base,
                    power_type, power_value, description, icon_url,
                    has_effects, transmission, has_burst, season)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ''', (
                # 合成保留段 ID（skills.game_skill_id NOT NULL UNIQUE）
                synthetic_skill_id,
                skill_uid,
                skill_name, skill_type, skill_category,
                b.get('usage', 'active'), b.get('cost_base', 0),
                b.get('power_type'), b.get('power_value'),
                b.get('description', ''), b.get('icon_url'),
                b.get('has_effects', 0), b.get('transmission', 0),
                b.get('has_burst', 0),
                # 赛季（2026-09-11 新增）：nrc 技能图鉴官方值
                b.get('season'),
            ))
            logger.info(
                f'  新增技能分配合成 game_skill_id={synthetic_skill_id}: {skill_name}'
            )
            synthetic_skill_id += 1
            new_id = conn.execute('SELECT last_insert_rowid()').fetchone()[0]
            # v37: 关联表使用 skill_uid 而非 game_skill_id
            name_to_skill_uid[skill_name] = skill_uid
            stats['skills_inserted'] += 1

    # ── 2. 写入 skills 修改（A 类覆盖字段）──
    if field_skills_confirmed:
        for item in skills_diff['modified']:
            if item['name'] in field_exclude_skills:
                stats['skipped'] += 1
                continue
            db_id = item['db_row']['id']
            changes = item['changes']
            set_clauses = []
            params = []
            for field, (_, new_val) in changes.items():
                set_clauses.append(f'{field} = ?')
                params.append(new_val)
            if set_clauses:
                params.append(db_id)
                # v37: skills 表主键由自增 id 改为 game_skill_id
                sql = f'UPDATE skills SET {", ".join(set_clauses)} WHERE game_skill_id = ?'
                conn.execute(sql, params)
                stats['skills_updated'] += 1

    # ── 3. 写入新增 pet_forms ──
    # v37: pet_forms 表新增 form_uid（TEXT NOT NULL UNIQUE），Bwiki 不提供该字段，
    # 需通过 compute_form_uid() 生成内容哈希 UID（与 Dart 端一致）。
    # v37 迁移注意：trait_name/trait_description 已移至 Traits 表（通过 trait_uid 关联），
    # bwiki_link 已移至 pet_form_manual_overrides 表，不再直接 INSERT 到 pet_forms。
    if new_pets_confirmed:
        for item in pets_diff['new']:
            b = item['bwiki']
            pno = b.get('pokedex_no')
            if pno in new_exclude_pets:
                stats['skipped'] += 1
                continue
            pet_name = b.get('pet_name')
            form_name = b.get('form_name') or ''
            form_type = b.get('form_type', 'default')
            primary_type = b.get('primary_type', 'normal')
            secondary_type = b.get('secondary_type') or ''
            hp = b.get('hp', 0)
            attack = b.get('attack', 0)
            magic_attack = b.get('magic_attack', 0)
            defense = b.get('defense', 0)
            magic_defense = b.get('magic_defense', 0)
            speed = b.get('speed', 0)
            # v37: 生成确定性 form_uid（SHA-256 哈希前 16 位）
            form_uid = compute_form_uid(
                pno, form_type, form_name, pet_name,
                primary_type, secondary_type,
                hp, attack, magic_attack, defense, magic_defense, speed
            )
            conn.execute('''
                INSERT INTO pet_forms (form_uid, pokedex_no, pet_name, form_name, form_type,
                    primary_type, secondary_type, description,
                    hp, attack, magic_attack, defense, magic_defense, speed,
                    evolution_stage,
                    has_shiny, distribution,
                    height_min, height_max, weight_min, weight_max,
                    icon_url, sprite_url, shiny_sprite_url,
                    trait_name,
                    star_value, review_price, stat_total,
                    gender_ratio, egg_group, talent_list, topic_list, season)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ''', (
                form_uid,
                pno, pet_name, form_name, form_type,
                primary_type, secondary_type,
                b.get('description', ''),
                hp, attack, magic_attack, defense, magic_defense, speed,
                b.get('evolution_stage'),
                b.get('has_shiny', 0),
                b.get('distribution'),
                b.get('height_min'), b.get('height_max'),
                b.get('weight_min'), b.get('weight_max'),
                b.get('icon_url'),
                # 立绘/异色（2026-10-29 补列：此前 INSERT 漏列导致新精灵恒 NULL）
                b.get('sprite_url'), b.get('shiny_sprite_url'),
                # 特性名（2026-10-29 补列：v37 注释称「已移至 Traits 表不再直插」，
                # 但 traits 写入路径从未实现、pet_forms.trait_name 仍是实际消费列，
                # 造成 12 行新精灵特性全空——两处口径必须一致。
                # 描述不入 pet_forms（该库无此列），随 traits 行落库）
                b.get('trait_name'),
                b.get('star_value'), b.get('review_price'), b.get('stat_total'),
                b.get('gender_ratio'), b.get('egg_group'),
                b.get('talent_list'), b.get('topic_list'),
                # 赛季（2026-09-11 新增）：nrc 图鉴官方值，A 类覆盖
                b.get('season'),
            ))
            # 特性落 traits 表 + trait_uid 回写（2026-10-29）
            # traits 行缺失时按内容哈希（SHA-256(name|desc)[:16]，与
            # packet_importer.computeTraitUid 一致）补建；已存在则复用现值。
            # icon_id：dry-run 阶段 3 已按约定路径下载 trait_{py}.png，
            # 此处探测落盘文件回填（webp 为既有约定、png 为本管道新下载，
            # 消费方按 icon_id 全路径加载、不硬编码扩展名）。
            _trait_name = b.get('trait_name')
            if _trait_name:
                _trait_desc = b.get('trait_description') or ''
                _icon_base = os.path.join(
                    PROJECT_ROOT, 'assets', 'images', 'icons', 'traits',
                    f'trait_{normalize_pinyin(_trait_name)}'
                )
                _icon_rel = next(
                    (f'assets/images/icons/traits/{os.path.basename(_icon_base)}.{ext}'
                     for ext in ('webp', 'png')
                     if os.path.exists(f'{_icon_base}.{ext}')),
                    None
                )
                _row = conn.execute(
                    'SELECT trait_uid, icon_id FROM traits WHERE trait_name = ?',
                    (_trait_name,)
                ).fetchone()
                if _row:
                    _trait_uid = _row[0]
                    # 既有行 icon_id 为空且文件已落盘 → 补填
                    if _icon_rel and not (_row[1] or '').strip():
                        conn.execute(
                            'UPDATE traits SET icon_id = ? WHERE trait_name = ?',
                            (_icon_rel, _trait_name)
                        )
                else:
                    _trait_uid = hashlib.sha256(
                        f'{_trait_name}|{_trait_desc}'.encode('utf-8')
                    ).hexdigest()[:16]
                    conn.execute(
                        'INSERT INTO traits (trait_uid, trait_name, description, icon_id) '
                        'VALUES (?, ?, ?, ?)',
                        (_trait_uid, _trait_name, _trait_desc, _icon_rel)
                    )
                conn.execute(
                    'UPDATE pet_forms SET trait_uid = ? WHERE form_uid = ?',
                    (_trait_uid, form_uid)
                )
            # v37: bwiki_link 单独写入 pet_form_manual_overrides 表
            bwiki_link = b.get('bwiki_link')
            if bwiki_link:
                conn.execute(
                    'INSERT OR IGNORE INTO pet_form_manual_overrides '
                    '(form_uid, bwiki_link) VALUES (?, ?)',
                    (form_uid, bwiki_link)
                )
            key = item['key']
            # v37: 关联表使用 form_uid 而非 packet_form_id
            key_to_pet_form_uid[key] = form_uid
            stats['pets_inserted'] += 1

    # ── 4. 写入 pet_forms 修改（A 类覆盖字段）──
    # v37 修复（2026-07-22）：packet_form_id 在当前 DB 中全为 NULL，
    # UPDATE ... WHERE packet_form_id = ? 会匹配 0 行（静默失败）。
    # 改用 form_uid（TEXT NOT NULL UNIQUE，全有值）定位行，确保数据实际写入。
    if field_pets_confirmed:
        for item in pets_diff['modified']:
            key = item['key']
            if key[0] in field_exclude_pets:
                stats['skipped'] += 1
                continue
            form_uid = item['db_row']['form_uid']
            changes = item['changes']
            set_clauses = []
            params = []
            for field, (_, new_val) in changes.items():
                set_clauses.append(f'{field} = ?')
                params.append(new_val)
            if set_clauses:
                params.append(form_uid)
                # v37: 使用 form_uid 定位行（packet_form_id 全为 NULL，无法用于 WHERE）
                sql = f'UPDATE pet_forms SET {", ".join(set_clauses)} WHERE form_uid = ?'
                conn.execute(sql, params)
                stats['pets_updated'] += 1

    # ── 5. 写入 pet_forms 红线变更（仅 confirmed: true）──
    # v37 修复（2026-07-22）：同 Section 4，改用 form_uid 定位行。
    for item in pets_diff['redline']:
        redline_id = f'{item["key"][0]}:{item["key"][1]}:{item["key"][2] or ""}'
        if redline_id not in redline_pet_confirmed:
            stats['redline_skipped'] += 1
            continue
        form_uid = item['db_row']['form_uid']
        field = item['field']
        new_val = item['new_value']
        # v37: 使用 form_uid 定位行（packet_form_id 全为 NULL）
        conn.execute(f'UPDATE pet_forms SET {field} = ? WHERE form_uid = ?', (new_val, form_uid))
        stats['pets_updated'] += 1

    # ── 6. 重建 pet_form_skills 关联 ──
    # v37: pet_form_skills 表列名从 pet_form_id/skill_id 改为
    # pet_form_uid/skill_uid（TEXT 外键，指向 pet_forms.form_uid / skills.skill_uid）
    # 复合主键为 (pet_form_uid, skill_uid, learn_method)，learn_level 不在主键中。
    # Bwiki 数据中同一精灵可能通过同一方式在不同等级学习同一技能（多条记录），
    # 使用 INSERT OR IGNORE 跳过重复项（仅保留首次出现的等级）。
    for key, associations in bwiki_pet_skills.items():
        pet_form_uid = key_to_pet_form_uid.get(key)
        if pet_form_uid is None:
            continue
        # 删除旧关联
        conn.execute('DELETE FROM pet_form_skills WHERE pet_form_uid = ?', (pet_form_uid,))
        # 插入新关联（去重：同一 (skill_uid, learn_method) 仅保留首条）
        seen_pairs = set()
        for skill_name, learn_method, learn_level in associations:
            skill_uid = name_to_skill_uid.get(skill_name)
            if skill_uid is None:
                logger.warning(f'  技能未找到，跳过关联: {skill_name} (pet_form_uid={pet_form_uid})')
                continue
            pair = (skill_uid, learn_method)
            if pair in seen_pairs:
                # 同一精灵 + 同一技能 + 同一学习方式的重复记录，跳过
                continue
            seen_pairs.add(pair)
            conn.execute(
                'INSERT OR IGNORE INTO pet_form_skills '
                '(pet_form_uid, skill_uid, learn_method, learn_level) '
                'VALUES (?, ?, ?, ?)',
                (pet_form_uid, skill_uid, learn_method, learn_level)
            )
        stats['pet_skills_rebuilt'] += 1

    return stats


# ══════════════════════════════════════════════════════════════
# 进化链重建（post-write，单独事务）
# ══════════════════════════════════════════════════════════════

def rebuild_evolution_chains_in_db(conn, logger, force=False):
    """在 DB 中重建进化链的 evolves_from_uid 和 family_id。

    v37 修复（2026-07-22）：
      原 impl 使用 packet_form_id AS id（当前 DB 全为 NULL）+ evolves_from_id
      （INTEGER，全为 NULL），导致所有 UPDATE 匹配 0 行 + min() 比较 NoneType 崩溃。
      全面改用 form_uid（TEXT NOT NULL UNIQUE，全有值）+ evolves_from_uid（TEXT）。

    在 write_to_db 之后单独运行，因为:
      1. evolves_from_uid/family_id 在 PET_FORMS_PRESERVE 中，不通过标准 diff/write 覆盖
      2. 新增精灵的 form_uid 在 write_to_db 后才存在
      3. evolve_condition/evolve_level 不在字段策略中，需要单独填充

    逻辑与 update_and_download.py 阶段 2.5 一致:
      - 按 evolution_stage 排序推导 evolves_from_uid
      - 修正 leader 形态的 evolution_stage
      - 用并查集整理 family_id
      - 填充 evolve_condition/evolve_level 空值

    Args:
        conn: DB 连接。
        logger: 日志。
        force: True=强制覆盖已有数据，False=只填充空值（COALESCE 模式）。
    """
    STAGE_ORDER_LABEL = {
        'Ⅰ阶': 1, 'Ⅱ阶': 2, 'Ⅲ阶': 3, 'Ⅳ阶': 4, 'Ⅴ阶': 5, 'Ⅵ阶': 6,
    }

    # 读取所有 pet_forms
    # v37 修复（2026-07-22）：使用 form_uid AS id（NOT NULL UNIQUE）替代
    # packet_form_id AS id（全为 NULL），使用 evolves_from_uid（TEXT）替代
    # evolves_from_id（INTEGER，全为 NULL）。
    # bwiki_link 从 pet_form_manual_overrides 表 LEFT JOIN 获取。
    cur = conn.execute(
        'SELECT pet_forms.form_uid AS id, pokedex_no, pet_forms.pet_name, pet_forms.form_name, form_type, '
        'evolution_stage, evolves_from_uid, family_id, '
        'pet_form_manual_overrides.bwiki_link AS bwiki_link '
        'FROM pet_forms '
        'LEFT JOIN pet_form_manual_overrides '
        'ON pet_forms.form_uid = pet_form_manual_overrides.form_uid '
        'ORDER BY pokedex_no'
    )
    all_rows = cur.fetchall()

    # 按 pokedex_no 分组
    pno_to_forms = {}
    for row in all_rows:
        fid, pno, pname, fname, ftype, evo_stage, from_id, fam_id, bwiki_link = row
        pno_to_forms.setdefault(pno, []).append({
            'id': fid, 'pokedex_no': pno, 'pet_name': pname,
            'form_name': fname, 'form_type': ftype,
            'evolution_stage': evo_stage, 'evolves_from_uid': from_id,
            'family_id': fam_id, 'bwiki_link': bwiki_link,
        })

    # 推导 evolves_from_uid（按 evolution_stage 排序，前一阶的同形态为来源）
    # v37 修复：evolves_from_id(INT,全NULL) → evolves_from_uid(TEXT)
    # 注意: leader 形态跳过（保留其现有 evolves_from_uid）
    for pno, forms in pno_to_forms.items():
        # 按 evolution_stage 排序
        sorted_forms = sorted(
            forms,
            key=lambda f: f['evolution_stage'] if f['evolution_stage'] is not None else 99
        )
        if len(sorted_forms) < 2:
            # 单成员家族: 无进化来源
            if force:
                for f in sorted_forms:
                    conn.execute(
                        'UPDATE pet_forms SET evolves_from_uid=NULL WHERE form_uid=?',
                        (f['id'],)
                    )
            continue

        # 构建前一阶的 form_name → id 映射
        for i, cur_form in enumerate(sorted_forms):
            if cur_form['form_type'] == 'leader':
                # leader 跳过：其 evolves_from_uid 推导规则不同（同 pno 最高级 variant），
                # 由下方专门的 leader 推导逻辑处理
                continue
            # 平行外观变体守卫（2026-09-19）：
            # 仅「严格低阶」的形态可作为进化来源。同一 pokedex_no 下同阶并行的
            # 外观变体（如 171 波波螺「被污染的样子」与默认形态同为 Ⅰ阶）没有
            # 上一阶，必须保持 evolves_from_uid = NULL。
            # 历史缺陷：此前无此守卫且不过滤阶序，同阶的后一个变体经 form_name
            # 回退逻辑被挂到同阶的前一个变体上（同阶互指），污染各端进化森林渲染。
            cur_stage = cur_form['evolution_stage']
            if cur_stage is None:
                lower_forms = list(sorted_forms[:i])
            else:
                lower_forms = [
                    pf for pf in sorted_forms[:i]
                    if pf['evolution_stage'] is not None
                    and pf['evolution_stage'] < cur_stage
                ]
            if not lower_forms:
                if force and cur_form['evolves_from_uid'] is not None:
                    conn.execute(
                        'UPDATE pet_forms SET evolves_from_uid=NULL WHERE form_uid=?',
                        (cur_form['id'],)
                    )
                continue
            # 匹配同 form_name，或都为 default/null
            prev_id = None
            cur_fname = cur_form['form_name']
            for pf in lower_forms:
                pf_fname = pf['form_name']
                if cur_fname == pf_fname or (not cur_fname and not pf_fname):
                    prev_id = pf['id']
                    break
            # 未匹配时回退到低阶的 default 形态
            if prev_id is None:
                for pf in lower_forms:
                    if not pf['form_name']:
                        prev_id = pf['id']
                        break

            if force:
                conn.execute(
                    'UPDATE pet_forms SET evolves_from_uid=? WHERE form_uid=?',
                    (prev_id, cur_form['id'])
                )
            else:
                if cur_form['evolves_from_uid'] is None:
                    conn.execute(
                        'UPDATE pet_forms SET evolves_from_uid=? WHERE form_uid=?',
                        (prev_id, cur_form['id'])
                    )

    # 推导 leader 的 evolves_from_uid（用户确认规则 2026-07-16）
    # leader 指向同 pokedex_no 的最高级 default/variant 形态
    # 多形态首领参照 form_name 匹配（含"白"/"黑"关键字，如棋契陛下白棋 → 白子）
    # 注意：此前 leader 在主循环中被 continue 跳过，from_id 从未被设置
    # v37 修复：evolves_from_id → evolves_from_uid，WHERE packet_form_id → WHERE form_uid
    leader_from_id_count = 0
    for pno, forms in pno_to_forms.items():
        normal_forms = [f for f in forms if f['form_type'] != 'leader']
        if not normal_forms:
            continue
        # 找 stage 最大的（最高级）
        stages = [f['evolution_stage'] for f in normal_forms if f['evolution_stage'] is not None]
        if not stages:
            continue
        max_stage = max(stages)
        max_stage_forms = [f for f in normal_forms if f['evolution_stage'] == max_stage]

        leaders = [f for f in forms if f['form_type'] == 'leader']
        for leader in leaders:
            # 优先级 1：form_name 完全匹配
            new_from_id = None
            if leader['form_name']:
                for f in max_stage_forms:
                    if f['form_name'] == leader['form_name']:
                        new_from_id = f['id']
                        break
            # 优先级 2：form_name 含"白"/"黑"关键字匹配
            if new_from_id is None and leader['form_name']:
                leader_fn = leader['form_name']
                for f in max_stage_forms:
                    if f['form_name']:
                        if '白' in leader_fn and '白' in f['form_name']:
                            new_from_id = f['id']
                            break
                        if '黑' in leader_fn and '黑' in f['form_name']:
                            new_from_id = f['id']
                            break
            # 优先级 3：form_type='default'
            if new_from_id is None:
                for f in max_stage_forms:
                    if f['form_type'] == 'default':
                        new_from_id = f['id']
                        break
            # 优先级 4：form_uid 字典序最小（v37：form_uid 是 TEXT，不再有整数 id 最小值概念）
            if new_from_id is None and max_stage_forms:
                new_from_id = min(max_stage_forms, key=lambda x: x['id'])['id']

            if new_from_id is not None:
                if force or leader['evolves_from_uid'] is None:
                    conn.execute(
                        'UPDATE pet_forms SET evolves_from_uid=? WHERE form_uid=?',
                        (new_from_id, leader['id'])
                    )
                    leader_from_id_count += 1
    logger.info(f'leader evolves_from_uid 推导: {leader_from_id_count} 个')

    # 修正 leader 形态的 evolution_stage
    # 规则（用户确认 2026-07-16）：首领化也算一个进化阶级
    # leader stage = 来源形态的 stage + 1（而非等于来源形态的 stage）
    # v37 修复：packet_form_id → form_uid，evolves_from_id → evolves_from_uid
    cur.execute("SELECT form_uid AS id, evolves_from_uid FROM pet_forms WHERE form_type='leader'")
    leader_rows = cur.fetchall()
    for leader_id, from_id in leader_rows:
        if from_id is None:
            continue
        cur.execute('SELECT evolution_stage FROM pet_forms WHERE form_uid=?', (from_id,))
        result = cur.fetchone()
        if result and result[0] is not None:
            expected_stage = result[0] + 1  # 首领化算一个进化阶级
            if force:
                conn.execute(
                    'UPDATE pet_forms SET evolution_stage=? WHERE form_uid=?',
                    (expected_stage, leader_id)
                )
            else:
                cur.execute('SELECT evolution_stage FROM pet_forms WHERE form_uid=?', (leader_id,))
                cur_stage = cur.fetchone()
                # 仅在当前 stage 缺失或 <= 来源 stage 时修正（即未应用 +1 规则）
                if cur_stage[0] is None or cur_stage[0] <= result[0]:
                    conn.execute(
                        'UPDATE pet_forms SET evolution_stage=? WHERE form_uid=?',
                        (expected_stage, leader_id)
                    )

    # 用并查集整理 family_id
    # 条件1: 同一 pokedex_no 的所有形态 → 同族
    # 条件2: evolves_from_uid 相关联的两条记录 → 同族
    # v37 修复：packet_form_id → form_uid，evolves_from_id → evolves_from_uid
    cur.execute('SELECT form_uid AS id, pokedex_no, evolves_from_uid FROM pet_forms')
    all_rows_evo = cur.fetchall()
    parent = {row[0]: row[0] for row in all_rows_evo}

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(x, y):
        parent[find(x)] = find(y)

    # 条件1: 同一 pokedex_no
    pno_to_ids = {}
    for fid, pno, _ in all_rows_evo:
        pno_to_ids.setdefault(pno, []).append(fid)
    for pno, ids in pno_to_ids.items():
        for i in range(1, len(ids)):
            union(ids[0], ids[i])

    # 条件2: evolves_from_uid
    for fid, _, from_id in all_rows_evo:
        if from_id is not None and from_id in parent:
            union(fid, from_id)

    # 分配 family_id
    comp_to_family = {}
    family_counter = 0
    for fid in parent:
        root = find(fid)
        if root not in comp_to_family:
            family_counter += 1
            comp_to_family[root] = f'family_{family_counter}'
        family_id = comp_to_family[root]
        if force:
            conn.execute('UPDATE pet_forms SET family_id=? WHERE form_uid=?', (family_id, fid))
        else:
            cur.execute('SELECT family_id FROM pet_forms WHERE form_uid=?', (fid,))
            cur_fam = cur.fetchone()
            if not cur_fam[0]:
                conn.execute('UPDATE pet_forms SET family_id=? WHERE form_uid=?', (family_id, fid))

    # 2026-11-02 修正：上面仅在 force 或 family_id 为空时写入并查集结果，而新增形态
    # 在抓取阶段已带初始 family_id（非空）→ 并查集跳过，可能与 evolves_from 目标不在
    # 同一家族（实测 245 琉璃君主 → family_44 风铃鲨系、254 圣冠布鲁斯 → family_81
    # 伊雷龙系），触发 export_db_to_packet_v37 的 DBT-DATA-059 闸中止导出。
    # 此处分配后强制把 leader 归到其 evolves_from 目标所属家族（幂等）。
    aligned = conn.execute(
        'UPDATE pet_forms SET family_id = (SELECT q.family_id FROM pet_forms q '
        'WHERE q.form_uid = pet_forms.evolves_from_uid) '
        "WHERE form_type = 'leader' AND evolves_from_uid IS NOT NULL "
        'AND family_id <> (SELECT q.family_id FROM pet_forms q '
        'WHERE q.form_uid = pet_forms.evolves_from_uid)'
    ).rowcount
    if aligned:
        logger.info(f'leader family 对齐修正: {aligned} 个')

    logger.info(f'family_id 整理完成: {family_counter} 个家族')


def write_evolution_chain_to_db(conn, bwiki_pets, logger):
    """把 nrc 详情页解析出的多分支进化链写入 pet_evolution_chain（唯一权威源）。

    数据源：bwiki_pets[*]['evolution_chain']（由 parse_nrc_pet_detail 的
    #rocodex-pEvo 分支感知解析产生），每节点含
    branch/sort_order/roman/name/sub/is_current/is_lord/is_last/
    bwiki_link/avatar_url/evolve_level/evolve_condition/conn_type。

    form_uid 取「该页面自身形态」的 form_uid —— bwiki_pets 的 key =
    (pokedex_no, pet_name, form_name)，与 pet_forms 一一对应。故每个形态页面
    都落一份其页面展示的完整多分支进化链；消费端按
    `WHERE form_uid=? ORDER BY branch, sort_order` 即可还原该形态的进化链。

    写入策略：先按 form_uid 全量 DELETE 旧行，再整体 INSERT。之所以不用
    upsert，是因为 nrc 页面分支/节点可能减少，仅靠 PK 覆盖会残留已消失的
    (branch, sort_order) 脏行。

    在 write_to_db 之后单独事务运行（新增形态的 form_uid 此时才存在）。

    Args:
        conn: DB 连接。
        bwiki_pets: {key: pet_data} 抓取结果字典。
        logger: 日志。

    Returns:
        dict: {'forms': 写入的形态数, 'rows': 写入的节点行数, 'skipped': 无链/未匹配数}
    """
    now = int(time.time())

    # (pokedex_no, pet_name, form_name) → form_uid（与 bwiki_pets 的 key 口径一致）
    key_to_uid = {}
    for form_uid, pno, pname, fname in conn.execute(
        'SELECT form_uid, pokedex_no, pet_name, form_name FROM pet_forms'
    ).fetchall():
        key_to_uid[(pno, pname, fname or '')] = form_uid

    stats = {'forms': 0, 'rows': 0, 'skipped': 0}
    for key, pet_data in bwiki_pets.items():
        chain = pet_data.get('evolution_chain') or []
        if not chain:
            stats['skipped'] += 1
            continue
        form_uid = key_to_uid.get(key)
        if not form_uid:
            logger.warning(f'  进化链写入跳过：pet_forms 未找到 {key}')
            stats['skipped'] += 1
            continue

        conn.execute('DELETE FROM pet_evolution_chain WHERE form_uid=?', (form_uid,))
        for node in chain:
            conn.execute(
                'INSERT INTO pet_evolution_chain ('
                'form_uid, branch, sort_order, roman, node_name, node_sub, '
                'is_current, is_lord, is_last, bwiki_link, avatar_url, '
                'shiny_avatar_url, '
                'evolve_level, evolve_condition, conn_type, source, '
                'created_at, updated_at) '
                'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
                (
                    form_uid,
                    int(node.get('branch') or 0),
                    int(node.get('sort_order') or 0),
                    node.get('roman') or '',
                    node.get('name') or '',
                    node.get('sub') or '',
                    1 if node.get('is_current') else 0,
                    1 if node.get('is_lord') else 0,
                    1 if node.get('is_last') else 0,
                    node.get('bwiki_link') or '',
                    node.get('avatar_url') or '',
                    # 节点异色小头像（2026-10-29 补抓，2 阶家族页面共 4 张）
                    node.get('shiny_avatar_url') or '',
                    node.get('evolve_level') or '',
                    node.get('evolve_condition') or '',
                    node.get('conn_type') or '',
                    'nrc',
                    now, now,
                )
            )
            stats['rows'] += 1
        stats['forms'] += 1

    logger.info(
        f'进化链落库完成: {stats["forms"]} 个形态 / {stats["rows"]} 行'
        f'（跳过 {stats["skipped"]} 个无链或被排除形态）'
    )
    return stats


# ══════════════════════════════════════════════════════════════
# 辅助函数
# ══════════════════════════════════════════════════════════════

def get_db_version(conn):
    """从 DB 读取版本信息（如果有 pack_meta 表）。"""
    try:
        cursor = conn.execute('SELECT game_version FROM pack_meta ORDER BY id DESC LIMIT 1')
        row = cursor.fetchone()
        return row[0] if row else None
    except sqlite3.OperationalError:
        return None


# ══════════════════════════════════════════════════════════════
# 命令实现
# ══════════════════════════════════════════════════════════════

def _write_missing_report(result, report_path, db_path):
    """生成缺失精灵检查报告 Markdown（check-missing 输出）。

    报告包含：摘要、缺失精灵明细表格、DB 中有但 Bwiki 已删除的精灵表格。
    """
    missing = result['missing']
    deleted = result['deleted']
    bwiki_count = result['bwiki_count']
    db_count = result['db_count']
    missing_pokedex = sorted({e['pokedex_no'] for e in missing})
    deleted_pokedex = sorted({r['pokedex_no'] for r in deleted})

    def _sort_key(e):
        return (e['pokedex_no'], e.get('form_name') or '')

    lines = []
    lines.append('# Bwiki 缺失精灵检查报告')
    lines.append('')
    lines.append(f'- 检查时间: {datetime.now().strftime("%Y-%m-%d %H:%M:%S")}')
    lines.append(f'- 数据库: `{db_path}`')
    lines.append(f'- Bwiki 筛选页形态数（归一化去重后）: {bwiki_count}')
    lines.append(f'- DB 现有形态数: {db_count}')
    lines.append('')
    lines.append('## 摘要')
    lines.append('')
    lines.append(f'- 缺失形态总数: **{len(missing)}**'
                f'（涉及 {len(missing_pokedex)} 个图鉴编号）')
    lines.append(f'- DB 中有但 Bwiki 已删除: **{len(deleted)}**'
                f'（涉及 {len(deleted_pokedex)} 个图鉴编号）')
    lines.append('')
    lines.append('> 说明：本检查仅抓取 Bwiki 精灵筛选页面（1 个请求），未抓取详情页，')
    lines.append('> 未下载资源，未写 DB。请审阅后决定是否执行 `--dry-run` 抓取详情。')
    lines.append('')

    # 缺失明细（Bwiki 有，DB 无）
    lines.append('## 缺失精灵明细（Bwiki 有，DB 无）')
    lines.append('')
    if missing:
        lines.append('| 图鉴号 | 精灵名 | 形态名 | 主属性 | Bwiki 链接 |')
        lines.append('|---|---|---|---|---|')
        for e in sorted(missing, key=_sort_key):
            form_disp = e.get('form_name') or '（默认）'
            type_disp = e.get('primary_type') or '-'
            link = e.get('bwiki_link') or ''
            lines.append(f'| {e["pokedex_no"]} | {e["pet_name"]} | '
                         f'{form_disp} | {type_disp} | {link} |')
    else:
        lines.append('（无缺失，DB 与 Bwiki 筛选页一致）')
    lines.append('')

    # 已删除（DB 有，Bwiki 无）
    lines.append('## DB 中有但 Bwiki 已删除的精灵')
    lines.append('')
    if deleted:
        lines.append('| 图鉴号 | 精灵名 | 形态名 | DB bwiki_link |')
        lines.append('|---|---|---|---|')
        for r in sorted(deleted, key=_sort_key):
            form_disp = r.get('form_name') or '（默认）'
            link = r.get('bwiki_link') or ''
            lines.append(f'| {r["pokedex_no"]} | {r["pet_name"]} | '
                         f'{form_disp} | {link} |')
    else:
        lines.append('（无）')
    lines.append('')

    os.makedirs(os.path.dirname(report_path), exist_ok=True)
    with open(report_path, 'w', encoding='utf-8') as f:
        f.write('\n'.join(lines))


def cmd_check_missing(args, logger):
    """检查 Bwiki 精灵筛选页面，对比本地 DB，输出缺失精灵/形态报告。

    只抓取筛选页面（1 个请求，几秒钟完成），不抓取精灵详情页，不下载资源，
    不写 DB。输出 reports/missing_pets_{timestamp}.md 报告，并在终端输出摘要。

    用途：dry-run 前的快速预检——判断本地 DB 与 Bwiki 的差异规模，
    再由用户决定是否继续执行 `--dry-run` 抓取详情。
    """
    start_time = time.time()
    logger.info('═══ Bwiki 缺失精灵检查（check-missing）开始 ═══')
    logger.info(f'数据库: {args.db}')

    if not os.path.exists(args.db):
        logger.error(f'数据库不存在: {args.db}')
        sys.exit(1)

    conn = sqlite3.connect(args.db, timeout=30)
    try:
        session = create_session()
        # check-missing 不使用缓存（快速检查，不持久化）
        result = compare_bwiki_filter_with_db(conn, session, logger, cache=None)
    finally:
        conn.close()

    if result is None:
        logger.error('抓取筛选页面失败，终止')
        sys.exit(1)

    missing = result['missing']
    deleted = result['deleted']
    missing_pokedex = {e['pokedex_no'] for e in missing}
    deleted_pokedex = {r['pokedex_no'] for r in deleted}

    # 生成报告
    report_dir = args.report_dir
    timestamp = datetime.now().strftime('%Y%m%d_%H%M%S')
    report_path = os.path.join(report_dir, f'missing_pets_{timestamp}.md')
    _write_missing_report(result, report_path, args.db)

    # 终端摘要
    elapsed = time.time() - start_time
    logger.info('-' * 40)
    logger.info('检查结果摘要')
    logger.info(f'  Bwiki 筛选页形态数: {result["bwiki_count"]} 条'
                f'（解析 {result["parsed_count"]} 条）')
    logger.info(f'  DB 现有形态数:     {result["db_count"]} 条')
    logger.info(f'  缺失形态总数:      {len(missing)} 条'
                f'（涉及 {len(missing_pokedex)} 个图鉴编号）')
    logger.info(f'  DB 有但 Bwiki 已删除: {len(deleted)} 条'
                f'（涉及 {len(deleted_pokedex)} 个图鉴编号）')
    logger.info(f'  报告: {report_path}')
    logger.info(f'═══ check-missing 完成（耗时 {elapsed:.1f}s）═══')

    if missing:
        logger.info('缺失精灵明细（前 20 条）：')
        for e in sorted(missing, key=lambda x: (x['pokedex_no'],
                                                x.get('form_name') or ''))[:20]:
            logger.info(f'  NO.{e["pokedex_no"]} {e["pet_name"]} '
                        f'({e["form_name"] or "默认"})')
        if len(missing) > 20:
            logger.info(f'  ... 共 {len(missing)} 条，详见报告')


def _count_png_files(directory):
    """统计目录下 .png 文件数量（用于属性图标就绪计数）。"""
    if not os.path.isdir(directory):
        return 0
    return sum(1 for f in os.listdir(directory)
               if f.lower().endswith('.png'))


def _download_assets_in_dry_run(bwiki_pets, bwiki_skills, db_path,
                                session, logger, cache):
    """dry-run 阶段 3：下载图片资源到 assets 目录 + 缓存（全程不写 DB）。

    设计说明（为何不直接调用 update_bwiki_assets.download_pet_sprites 等）：
      download_pet_sprites / download_pet_head_icons / download_skill_icons 面向
      「confirm 写入 DB 后」的资产补全场景：它们从 DB 读取清单并回写
      sprite_local_path / icon_url / icon_local_path 等字段。dry-run 阶段：
        1) 业务数据尚未写 DB（dry-run 不写 DB），新增精灵/技能尚不在 DB 中，
           DB 中心式的清单查询会漏掉这些新增条目；
        2) 不应回写任何资产路径字段到 DB。
      因此这三者无法在 dry-run 中直接复用。这里改为遍历内存中的
      bwiki_pets / bwiki_skills（天然包含新增条目），复用 bwiki_common 的底层
      构建块完成下载，且全程不触碰 DB。命名规则与 update_bwiki_assets 完全
      一致（JL_{py}[_{form_py}].png / headicon_{py}.png / JN_{py}.png），
      保证后续 assets 阶段（download_file 命中已存在文件即跳过）无需重新下载。

    复用关系：
      - bwiki_common.find_pet_sprites / find_pet_head_icon：URL 提取
        （与 update_bwiki_assets 共用同一实现）
      - bwiki_common.download_file：文件下载 + 缓存写入
      - bwiki_common.normalize_pinyin：拼音命名
      - update_bwiki_assets.download_type_icons：属性图标（不写 DB，可直接复用）

    Args:
        bwiki_pets: {(pokedex_no, pet_name, form_name): pet_data}
        bwiki_skills: {skill_name: skill_data}
        db_path: DB 路径（仅 download_type_icons 读取一个来源页面用）
        session: HTTP session
        logger: 日志
        cache: BwikiCache 实例（页面 HTML 从缓存读取，图片下载后写入缓存）

    Returns:
        dict: 各类下载统计 {'sprites','shiny','heads','skills','types',
              'failed','skipped'}
    """
    stats = {'sprites': 0, 'shiny': 0, 'heads': 0, 'skills': 0,
             'types': 0, 'failed': 0, 'skipped': 0}

    # 延迟导入：避免 update_bwiki_assets ↔ update_bwiki_data 潜在的循环依赖
    # （当前 update_bwiki_assets 未反向 import 本模块；延迟导入以策未来安全）
    from update_bwiki_assets import download_type_icons, ICONS_PET_HEAD_DIR

    # 确保资源目录存在
    for d in (SPRITES_DIR, ICONS_PET_HEAD_DIR, ICONS_SKILL_DIR,
              ICONS_TYPE_LARGE_DIR, ICONS_TYPE_SMALL_DIR):
        os.makedirs(d, exist_ok=True)

    # ── 3.1 + 3.2 精灵立绘 + 头像（合并遍历，每只精灵仅读一次缓存 HTML）──
    total_pets = len(bwiki_pets)
    logger.info(f'待处理精灵: {total_pets} 条（立绘 + 头像）')
    for i, (key, pet) in enumerate(bwiki_pets.items(), 1):
        pname = pet.get('pet_name') or ''
        fname = pet.get('form_name') or ''
        bwiki_link = pet.get('bwiki_link') or ''
        logger.info(f'[{i}/{total_pets}] {pname}({fname or "默认"})...')

        if not bwiki_link:
            logger.warning('  无 bwiki_link，跳过')
            stats['skipped'] += 1
            continue

        try:
            if cache is not None:
                cache.reset_network_tracker()

            # 立绘：需读取页面 HTML（缓存命中则不抓网络）
            html = fetch_page(session, bwiki_link, logger, cache=cache)
            pet_py = normalize_pinyin(pname)
            form_py = normalize_pinyin(fname) if fname else ''

            if html:
                # 立绘优先取解析结果：S5 新模板（sd-p-*）下 find_pet_sprites 的
                # roco-* 选择器不再命中，会静默返回空导致「立绘 0」。
                sprites = {
                    'url': pet.get('sprite_url'),
                    'shiny_url': pet.get('shiny_sprite_url'),
                }
                if not sprites['url']:
                    legacy = find_pet_sprites(html)
                    sprites['url'] = legacy.get('url')
                    sprites['shiny_url'] = sprites['shiny_url'] or legacy.get('shiny_url')
                # 立绘文件名：JL_{py}[_{form_py}].png（与 assets 阶段一致）
                sprite_fn = (f'JL_{pet_py}_{form_py}.png' if form_py
                             else f'JL_{pet_py}.png')
                if sprites.get('url'):
                    dest = os.path.join(SPRITES_DIR, sprite_fn)
                    if download_file(sprites['url'], dest, False, logger, cache=cache):
                        stats['sprites'] += 1
                else:
                    logger.debug('  未找到精灵立绘')
                # 异色立绘：JL_{py}[_{form_py}]_yise.png（与 assets 阶段一致）
                shiny_fn = (f'JL_{pet_py}_{form_py}_yise.png' if form_py
                            else f'JL_{pet_py}_yise.png')
                if sprites.get('shiny_url'):
                    dest = os.path.join(SPRITES_DIR, shiny_fn)
                    if download_file(sprites['shiny_url'], dest, False,
                                     logger, cache=cache):
                        stats['shiny'] += 1
            else:
                logger.warning('  抓取页面失败，跳过立绘/头像')

            # 头像：icon_url 已在阶段 2 由 find_pet_head_icon 提取并缓存于 pet_data
            # 文件名：headicon_{py}.png（与 assets 阶段一致，不含形态后缀）
            head_url = pet.get('icon_url')
            if head_url:
                head_fn = f'headicon_{pet_py}.png'
                dest = os.path.join(ICONS_PET_HEAD_DIR, head_fn)
                if download_file(head_url, dest, False, logger, cache=cache):
                    stats['heads'] += 1
        except Exception as e:
            stats['failed'] += 1
            logger.warning(f'  处理失败（继续）: {e}')
            continue

        # 反爬延迟（仅在实际发起网络请求时；cache 为 None 时保守延迟）
        if cache is None or cache.was_network_used():
            delay = random.uniform(REQUEST_DELAY_MIN, REQUEST_DELAY_MAX)
            logger.debug(f'  等待 {delay:.1f}s (反爬)')
            time.sleep(delay)

    # ── 3.3 技能图标（icon_url 已在 bwiki_skills 中）──
    total_skills = len(bwiki_skills)
    logger.info(f'待处理技能: {total_skills} 条（仅下载有 icon_url 的）')
    for i, (sname, skill) in enumerate(bwiki_skills.items(), 1):
        icon_url = skill.get('icon_url')
        if not icon_url:
            continue
        try:
            if cache is not None:
                cache.reset_network_tracker()
            skill_py = normalize_pinyin(sname)
            dest = os.path.join(ICONS_SKILL_DIR, f'JN_{skill_py}.png')
            if download_file(icon_url, dest, False, logger, cache=cache):
                stats['skills'] += 1
        except Exception as e:
            stats['failed'] += 1
            logger.warning(f'  技能图标下载失败 {sname}: {e}')
            continue
        if cache is None or cache.was_network_used():
            delay = random.uniform(REQUEST_DELAY_MIN, REQUEST_DELAY_MAX)
            time.sleep(delay)

    # ── 3.3b 特性图标（2026-10-29 新增）──
    # 来自页面 .roco-feature-icon img（用户口径：图标就在特性名字旁边）。
    # 只补本地缺失的 trait_{py}.png；已存在的（247 个既有特性）直接跳过。
    # confirm 的 traits 补建步按约定路径探测并回填 traits.icon_id。
    ICONS_TRAIT_DIR = os.path.join(PROJECT_ROOT, 'assets', 'images', 'icons', 'traits')
    os.makedirs(ICONS_TRAIT_DIR, exist_ok=True)
    seen_traits = {}
    for pet in bwiki_pets.values():
        tname = (pet.get('trait_name') or '').strip()
        ticon = pet.get('_trait_icon_url')
        if tname and ticon:
            seen_traits.setdefault(tname, ticon)
    if seen_traits:
        logger.info(f'待处理特性图标: {len(seen_traits)} 个（仅补本地缺失）')
    for tname, ticon in seen_traits.items():
        dest = os.path.join(ICONS_TRAIT_DIR, f'trait_{normalize_pinyin(tname)}.png')
        if os.path.exists(dest) and os.path.getsize(dest) > 0:
            continue
        try:
            if cache is not None:
                cache.reset_network_tracker()
            if download_file(ticon, dest, False, logger, cache=cache):
                stats.setdefault('trait_icons', 0)
                stats['trait_icons'] += 1
        except Exception as e:
            stats['failed'] += 1
            logger.warning(f'  特性图标下载失败 {tname}: {e}')
            continue
        if cache is None or cache.was_network_used():
            time.sleep(random.uniform(REQUEST_DELAY_MIN, REQUEST_DELAY_MAX))

    # ── 3.4 属性图标（复用 update_bwiki_assets.download_type_icons，不写 DB）──
    logger.info('下载属性图标...')
    try:
        download_type_icons(session, logger, force=False,
                            db_path=db_path, cache=cache)
        # download_type_icons 不返回计数，统计已就绪的属性图标文件数
        stats['types'] = (_count_png_files(ICONS_TYPE_LARGE_DIR) +
                          _count_png_files(ICONS_TYPE_SMALL_DIR))
    except Exception as e:
        stats['failed'] += 1
        logger.warning(f'属性图标下载失败（继续）: {e}')

    logger.info(
        f'资产下载统计: 立绘 {stats["sprites"]}, 异色 {stats["shiny"]}, '
        f'头像 {stats["heads"]}, 技能图标 {stats["skills"]}, '
        f'属性图标 {stats["types"]} 就绪, 失败 {stats["failed"]}, '
        f'跳过 {stats["skipped"]}'
    )
    return stats


def cmd_fix_links(args, logger):
    """从精灵筛选页补全 DB 中缺失的 bwiki_link（直接写入元数据表）。"""
    logger.info('═══ 补全缺失的 bwiki_link ═══')
    logger.info(f'数据库: {args.db}')

    conn = sqlite3.connect(args.db, timeout=30)
    session = create_session()
    try:
        suggestions = fill_missing_bwiki_links(
            conn, session, logger, write_db=True, cache=None
        )
        if not suggestions:
            logger.info('没有需要从筛选页补充的 bwiki_link')
        else:
            logger.info(f'已补充 {len(suggestions)} 条 bwiki_link:')
            for s in suggestions:
                logger.info(
                    f'  NO.{s["pokedex_no"]} {s["pet_name"]} '
                    f'({s["form_name"] or "默认"}) -> {s["bwiki_link"]}'
                )
    finally:
        conn.close()
    logger.info('═══ bwiki_link 补全完成 ═══')


def cmd_dry_run(args, logger):
    """执行 dry-run 差异分析（不写入 DB）。

    缓存策略：
    - 默认启用缓存（--no-cache 禁用）：抓取的页面和解析后数据保存到
      tools/cache/bwiki/，供后续 --confirm / --assets 阶段复用，避免重复抓取。
    - 缓存在阶段 2.5（进化链）+ 2.6（身高体重）完成后保存，确保
      confirm 阶段加载的是完整数据（含 evolution_stage / height / weight）。
    """
    start_time = time.time()
    logger.info('═══ Bwiki 数据抓取 Dry-run 开始 ═══')
    logger.info(f'数据库: {args.db}')

    # 初始化缓存（--no-cache 时禁用）
    cache = None if args.no_cache else BwikiCache(logger=logger)
    if cache is not None:
        logger.info(f'缓存目录: {cache.cache_dir}')
        if args.use_cache:
            logger.info('复用已有缓存页面（--use-cache），跳过重新抓取')
        else:
            # dry-run 覆盖刷新缓存：清空旧缓存后重新抓取
            # 避免旧缓存中的页面与当前 DB 状态不一致
            cache.invalidate()
        cache.ensure_dirs()

    # 解析 pokedex_no 过滤
    pokedex_filter = None
    if args.pokedex_no:
        try:
            pokedex_filter = set(
                int(x.strip()) for x in args.pokedex_no.split(',') if x.strip()
            )
            logger.info(f'已启用过滤: 只处理 pokedex_no in {sorted(pokedex_filter)}')
        except ValueError as e:
            logger.error(f'--pokedex-no 参数格式错误: {e}')
            sys.exit(1)

    # Schema 迁移（确保新字段存在，不影响 dry-run）
    conn_migrate = sqlite3.connect(args.db, timeout=30)
    try:
        migrate_schema(conn_migrate.cursor(), logger)
        conn_migrate.commit()
    except Exception as e:
        logger.warning(f'Schema 迁移失败（不阻断 dry-run）: {e}')
    finally:
        conn_migrate.close()

    # 加载 DB 数据
    logger.info('加载数据库数据...')
    conn = sqlite3.connect(args.db, timeout=30)
    db_pets = load_db_pets(conn)
    db_skills = load_db_skills(conn)
    db_version = get_db_version(conn)
    logger.info(f'  DB 精灵: {len(db_pets)} 条')
    logger.info(f'  DB 技能: {len(db_skills)} 条')

    # 抓取 Bwiki 数据（启用缓存时，页面会自动缓存）
    logger.info('开始抓取 Bwiki 数据...')
    session = create_session()
    bwiki_pets, bwiki_skills, bwiki_pet_skills = scrape_bwiki_data(
        conn, session, logger, pokedex_filter, cache=cache
    )

    logger.info(f'  Bwiki 精灵: {len(bwiki_pets)} 条')
    logger.info(f'  Bwiki 技能: {len(bwiki_skills)} 条')

    # 阶段 2.4: 从筛选页检测可补充的 bwiki_link（仅生成建议，不写 DB）
    logger.info('阶段 2.4: 检测可补充的 bwiki_link...')
    link_session = create_session()
    link_suggestions = fill_missing_bwiki_links(
        conn, link_session, logger, write_db=False, cache=cache
    )
    logger.info(f'  可从筛选页补充的 bwiki_link: {len(link_suggestions)} 条')

    # DB 连接至此可安全关闭（后续资产下载使用独立连接）
    conn.close()

    # 阶段 2.5: 构建进化链
    logger.info('阶段 2.5: 构建进化链...')
    build_evolution_chains(bwiki_pets, logger)

    # 阶段 2.5b: 生态数据继承（首领形态/形态变体从同进化链继承生态字段）
    logger.info('阶段 2.5b: 形态变体生态数据继承...')
    inherit_eco_data_from_family(bwiki_pets, logger)

    # 阶段 2.6: 默认形态从同编号 variant 继承展示/生态字段
    logger.info('阶段 2.6: 默认形态数据继承...')
    inherit_default_form_data(bwiki_pets, db_pets, logger)

    # 阶段 2.7: 填充身高/体重（Bwiki HTML > PETBASE_CONF > DB 现值）
    logger.info('阶段 2.7: 填充身高/体重...')
    resolve_height_weight(bwiki_pets, db_pets, logger)

    # 保存解析后数据到缓存（在进化链 + 继承 + 身高体重完成后，确保数据完整）
    # confirm 阶段从缓存加载时，直接获得含 evolution_stage / height / weight 的完整数据
    if cache is not None:
        logger.info('保存解析后数据到缓存...')
        cache.save_parsed('bwiki_pets', serialize_tuple_dict(bwiki_pets))
        cache.save_parsed('bwiki_skills', bwiki_skills)
        cache.save_parsed('bwiki_pet_skills', serialize_tuple_dict(bwiki_pet_skills))
        cache.save_meta(
            pet_count=len(bwiki_pets),
            skill_count=len(bwiki_skills),
            pokedex_filter=sorted(pokedex_filter) if pokedex_filter else None,
        )
        logger.info('缓存已保存（confirm/assets 阶段可直接复用）')

    # ── 阶段 3：下载图片资源到缓存（可选，--skip-assets 跳过）──
    # 目的：dry-run 完成后缓存包含 HTML + 解析数据 + 图片，
    #       后续 confirm / assets 阶段无需再访问网络。
    # 注：本阶段不写 DB（资产路径由 update_bwiki_assets.py 在 assets 阶段回写）；
    #     失败不阻断差异分析（差异报告仍会生成）。
    asset_stats = None
    if not args.skip_assets:
        logger.info('=' * 60)
        logger.info('阶段 3：下载图片资源')
        logger.info('=' * 60)
        try:
            asset_stats = _download_assets_in_dry_run(
                bwiki_pets, bwiki_skills, args.db, session, logger, cache
            )
        except Exception as e:
            logger.error(f'阶段 3 资产下载异常（不影响差异分析）: {e}')
            asset_stats = None
    else:
        logger.info('已跳过资产下载阶段（--skip-assets）')

    # 收集无 Bwiki 数据来源的形态清单
    logger.info('收集 Bwiki 不可用形态清单...')
    unavailable_forms = collect_unavailable_forms(db_pets, bwiki_pets, logger)

    # 对比差异
    logger.info('对比差异...')
    pets_diff = diff_pets(bwiki_pets, db_pets)
    skills_diff = diff_skills(bwiki_skills, db_skills)

    logger.info(f'  pet_forms: 新增 {len(pets_diff["new"])}, '
                f'修改 {len(pets_diff["modified"])}, '
                f'红线 {len(pets_diff["redline"])}')
    logger.info(f'  skills: 新增 {len(skills_diff["new"])}, '
                f'修改 {len(skills_diff["modified"])}, '
                f'红线 {len(skills_diff["redline"])}, '
                f'未匹配 {len(skills_diff.get("unmatched", []))}')

    # 生成报告
    report_dir = args.report_dir
    timestamp = datetime.now().strftime('%Y%m%d_%H%M%S')
    report_path = os.path.join(report_dir, f'bwiki_diff_{timestamp}.md')
    checklist_path = os.path.join(report_dir, 'bwiki_checklist.yaml')

    generate_diff_report(pets_diff, skills_diff, db_version, report_path,
                         unavailable_forms=unavailable_forms,
                         link_suggestions=link_suggestions)
    generate_checklist(pets_diff, skills_diff, checklist_path)

    elapsed = time.time() - start_time
    logger.info(f'═══ Dry-run 完成（耗时 {elapsed:.1f}s）═══')
    logger.info(f'差异报告: {report_path}')
    logger.info(f'确认清单: {checklist_path}')
    if asset_stats:
        logger.info(
            f'资产下载: 立绘 {asset_stats["sprites"]}, 异色 {asset_stats["shiny"]}, '
            f'头像 {asset_stats["heads"]}, 技能图标 {asset_stats["skills"]}, '
            f'属性图标 {asset_stats["types"]} 就绪'
        )
        logger.info('缓存已包含 HTML + 解析数据 + 图片，confirm/assets 阶段无需访问网络')
    logger.info(f'请审阅差异报告，编辑确认清单后运行: '
                f'python tools/update_bwiki_data.py --confirm {checklist_path}')


def cmd_confirm(args, logger):
    """按确认清单写入 DB。

    缓存策略：
    - 默认从 dry-run 缓存加载 Bwiki 数据（秒级），避免重复抓取
    - --no-cache 或缓存失效时回退到重新抓取
    - 缓存中已包含进化链 + 身高体重数据（dry-run 阶段 2.5/2.6 已计算），
      从缓存加载时无需重新计算
    """
    start_time = time.time()
    logger.info('═══ Bwiki 数据抓取 Confirm 开始 ═══')
    logger.info(f'确认清单: {args.confirm}')
    logger.info(f'数据库: {args.db}')

    # 解析确认清单
    checklist = parse_checklist(args.confirm)
    logger.info(f'红线变更(pet_forms): {len(checklist["red_line_changes"]["pet_forms"])} 项')
    logger.info(f'红线变更(skills): {len(checklist["red_line_changes"]["skills"])} 项')

    # 解析 pokedex_no 过滤
    pokedex_filter = None
    if args.pokedex_no:
        try:
            pokedex_filter = set(
                int(x.strip()) for x in args.pokedex_no.split(',') if x.strip()
            )
            logger.info(f'已启用过滤: 只处理 pokedex_no in {sorted(pokedex_filter)}')
        except ValueError as e:
            logger.error(f'--pokedex-no 参数格式错误: {e}')
            sys.exit(1)

    # Schema 迁移
    conn_migrate = sqlite3.connect(args.db, timeout=30)
    try:
        migrate_schema(conn_migrate.cursor(), logger)
        conn_migrate.commit()
    except Exception as e:
        logger.error(f'Schema 迁移失败: {e}')
        conn_migrate.close()
        sys.exit(1)
    finally:
        conn_migrate.close()

    # 初始化缓存（--no-cache 时禁用）
    cache = None if args.no_cache else BwikiCache(logger=logger)
    if cache is not None:
        logger.info(f'缓存目录: {cache.cache_dir}')

    # 加载 DB 数据 + Bwiki 数据
    conn = sqlite3.connect(args.db, timeout=30)
    db_pets = load_db_pets(conn)
    db_skills = load_db_skills(conn)

    # Bwiki 数据加载策略：优先从缓存读取（秒级），缓存无效时回退到重新抓取
    if cache is not None and cache.is_valid():
        # 缓存命中：从本地 JSON 加载（秒级，避免重复抓取）
        logger.info('从缓存加载 Bwiki 数据...')
        bwiki_pets = deserialize_tuple_dict(cache.load_parsed('bwiki_pets'))
        bwiki_skills = cache.load_parsed('bwiki_skills')
        bwiki_pet_skills = deserialize_tuple_dict(cache.load_parsed('bwiki_pet_skills'))
        logger.info(f'  缓存命中: 精灵 {len(bwiki_pets)} 条, 技能 {len(bwiki_skills)} 条')
        # 缓存中已包含进化链 + 继承 + 身高体重数据（dry-run 阶段 2.5/2.6/2.7 已计算）
        # 无需重新调用 build_evolution_chains / inherit_default_form_data / resolve_height_weight
    else:
        # 缓存未命中：重新抓取（回退到原有流程）
        if cache is not None:
            logger.warning('缓存无效或不存在，回退到重新抓取...')
        else:
            logger.info('已禁用缓存（--no-cache），重新抓取 Bwiki 数据...')

        session = create_session()
        bwiki_pets, bwiki_skills, bwiki_pet_skills = scrape_bwiki_data(
            conn, session, logger, pokedex_filter, cache=cache
        )

        # 阶段 2.5 + 2.5b + 2.6 + 2.7（仅在重新抓取时需要计算，缓存路径已在 dry-run 计算）
        logger.info('阶段 2.5: 构建进化链...')
        build_evolution_chains(bwiki_pets, logger)
        logger.info('阶段 2.5b: 形态变体生态数据继承...')
        inherit_eco_data_from_family(bwiki_pets, logger)
        logger.info('阶段 2.6: 默认形态数据继承...')
        inherit_default_form_data(bwiki_pets, db_pets, logger)
        logger.info('阶段 2.7: 填充身高/体重...')
        resolve_height_weight(bwiki_pets, db_pets, logger)

    # 重新计算差异（确保与 dry-run 一致）
    logger.info('重新计算差异...')
    pets_diff = diff_pets(bwiki_pets, db_pets)
    skills_diff = diff_skills(bwiki_skills, db_skills)

    # 单事务写入
    logger.info('开始写入 DB（单事务）...')
    try:
        conn.execute('BEGIN')
        stats = write_to_db(
            conn, bwiki_pets, bwiki_skills, bwiki_pet_skills,
            pets_diff, skills_diff, db_pets, db_skills, checklist, logger
        )
        conn.commit()
        logger.info('事务已提交 (COMMIT)')
    except Exception as e:
        conn.rollback()
        logger.error(f'写入失败，事务已回滚 (ROLLBACK): {e}')
        conn.close()
        sys.exit(1)

    # 进化链重建（post-write，单独事务）
    logger.info('重建进化链（evolves_from_uid / family_id）...')
    try:
        conn.execute('BEGIN')
        rebuild_evolution_chains_in_db(conn, logger, force=args.force_evo_chain)
        # 进化链全量落库（pet_evolution_chain，唯一权威源；同一事务内保证原子）
        logger.info('写入进化链全量表（pet_evolution_chain）...')
        write_evolution_chain_to_db(conn, bwiki_pets, logger)
        conn.commit()
        logger.info('进化链重建已提交')
    except Exception as e:
        conn.rollback()
        logger.error(f'进化链重建失败，已回滚: {e}')

    conn.close()

    elapsed = time.time() - start_time
    logger.info(f'═══ Confirm 完成（耗时 {elapsed:.1f}s）═══')
    logger.info(f'  pet_forms: 更新 {stats["pets_updated"]}, 新增 {stats["pets_inserted"]}')
    logger.info(f'  skills: 更新 {stats["skills_updated"]}, 新增 {stats["skills_inserted"]}')
    logger.info(f'  红线跳过: {stats["redline_skipped"]}, 排除跳过: {stats["skipped"]}')
    logger.info(f'  pet_form_skills 关联重建: {stats["pet_skills_rebuilt"]}')

    # 智能提示下一步：检查缓存中是否已有资产
    if cache is not None:
        cache_assets_dir = os.path.join(cache.cache_dir, 'assets')
        asset_count = 0
        for root, dirs, files in os.walk(cache_assets_dir):
            asset_count += sum(1 for f in files if f.lower().endswith(('.png', '.jpg', '.jpeg', '.gif', '.webp')))
        if asset_count > 0:
            logger.info(f'下一步: 运行 export_db_to_packet.py --force 生成数据包（缓存中已有 {asset_count} 个资源文件，无需再下载）')
        else:
            logger.info('下一步: 运行 update_bwiki_assets.py 下载资源（立绘/图标），或重新 dry-run 下载资源')
    else:
        logger.info('下一步: 运行 update_bwiki_assets.py 下载资源（立绘/图标）')


# ══════════════════════════════════════════════════════════════
# 主入口
# ══════════════════════════════════════════════════════════════

def main():
    parser = argparse.ArgumentParser(
        description='从 Bwiki 抓取核心数据（精灵/技能/关联） — 两阶段写入',
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.add_argument('--db', default=DEFAULT_DB,
                        help=f'SQLite 数据库路径（默认: {DEFAULT_DB}）')
    # 四种运行模式互斥：dry-run / confirm / check-missing / fix-links
    mode_group = parser.add_mutually_exclusive_group()
    mode_group.add_argument('--dry-run', action='store_true',
                            help='试运行: 抓取并生成差异报告 + 确认清单，不写入 DB。'
                                 '默认同时下载图片资源到缓存（可用 --skip-assets 跳过）。')
    mode_group.add_argument('--confirm', metavar='CHECKLIST',
                            help='按确认清单写入 DB')
    mode_group.add_argument('--check-missing', action='store_true',
                            help='快速检查: 只抓取精灵筛选页（1 个请求），对比 DB '
                                 '输出缺失精灵/形态报告，不抓详情页、不下载资源、不写 DB。'
                                 '用于 dry-run 前的快速预检。')
    mode_group.add_argument('--fix-links', action='store_true',
                            help='从精灵筛选页为 DB 中缺失 bwiki_link 的形态补充链接，'
                                 '直接写入 pet_form_manual_overrides（元数据修正）。')
    parser.add_argument('--pokedex-no', default=None,
                        help='只处理指定图鉴编号（逗号分隔，如 1,108）。'
                             '不指定则处理全量。')
    parser.add_argument('--force-evo-chain', action='store_true',
                        help='强制重建进化链（覆盖已有 evolves_from_uid/family_id）。'
                             '默认只填充空值，不覆盖已有数据。')
    parser.add_argument('--no-cache', action='store_true',
                        help='绕过缓存，直接从 Bwiki 抓取（兼容旧流程）。'
                             '默认 dry-run 时缓存页面+数据，confirm 从缓存读取。')
    parser.add_argument('--use-cache', action='store_true',
                        help='复用已有缓存页面，不重新抓取（跳过 invalidate）。'
                             '适用于代码逻辑修复后重跑 diff，无需等待 30 分钟抓取。')
    parser.add_argument('--skip-assets', action='store_true',
                        help='（仅 --dry-run）跳过资产下载阶段（阶段 3），'
                             '只抓取页面数据。默认 dry-run 会同时下载图片资源到缓存，'
                             '使 confirm/assets 阶段无需再访问网络。')
    parser.add_argument('--report-dir', default=DEFAULT_REPORT_DIR,
                        help=f'报告输出目录（默认: {DEFAULT_REPORT_DIR}）')
    parser.add_argument('-v', '--verbose', action='store_true',
                        help='DEBUG 级别日志')
    args = parser.parse_args()

    logger = setup_logging(verbose=args.verbose, logger_name='update_bwiki_data')

    # --skip-assets 仅在 --dry-run 模式下有意义，其余模式忽略并提示
    if args.skip_assets and not args.dry_run:
        logger.warning('--skip-assets 仅在 --dry-run 模式下有效，已忽略')
        args.skip_assets = False

    if args.dry_run:
        cmd_dry_run(args, logger)
    elif args.confirm:
        cmd_confirm(args, logger)
    elif args.check_missing:
        cmd_check_missing(args, logger)
    elif args.fix_links:
        cmd_fix_links(args, logger)
    else:
        parser.print_help()
        sys.exit(1)


if __name__ == '__main__':
    main()
