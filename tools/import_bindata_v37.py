#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""import_bindata_v37.py
从 pak-public-kit 数据提取的 BinData JSON 导入精灵与技能数据到 v37 schema 种子数据库。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
适用场景
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

项目执行数据库 ID 策略重构（v37）后，种子 DB 所有数据表已清空。
本脚本负责将 BinData JSON 中的精灵和技能数据首次导入到空表，
计算稳定的 form_uid / semantic_form_id / skill_uid 内容哈希，
并导出 pet_feature_map 供 T3.3 特性回填阶段使用。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
v37 schema 关键变化（相对 v36）
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

- pet_forms: 复合 PK (pokedex_no, pet_name, form_name)，新增 form_uid/semantic_form_id
- skills:   PK 改为 game_skill_id，新增 skill_uid（移除自增 id）
- traits:   本次不导入，T3.3 阶段单独处理
- 所有跨表引用改为 *_uid（TEXT 内容哈希），不再依赖自增 id

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
安全保证
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

- 单事务写入（BEGIN/COMMIT/ROLLBACK），异常整体回滚
- 导入前自动调用 backup_db 备份（dry-run 模式跳过）
- 使用 INSERT OR IGNORE 避免复合 PK / UNIQUE 冲突中断
- 红线字段（pokedex_no/pet_name/form_name）来自 BinData 原值，不做修改

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
用法
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

    # 预览模式：仅打印统计，不写入 DB，不备份
    python tools/import_bindata_v37.py --dry-run

    # 正式导入：先备份再单事务写入
    python tools/import_bindata_v37.py

    # 指定数据库与 BinData 目录
    python tools/import_bindata_v37.py --db path/to/db.sqlite --bindata path/to/BinData

依赖：仅 Python 标准库 + backup_db 模块（同目录）

文档：temp_references/docs/数据包维护发布流程_重构方案.md
"""

import argparse
import hashlib
import json
import logging
import os
import re
import sqlite3
import sys
import time
from datetime import datetime
from pathlib import Path
from typing import Any, Optional

# 复用 backup_db 模块（与 recompute_form_uid.py 等脚本风格一致）
from backup_db import backup_db, DEFAULT_DB


# ══════════════════════════════════════════════════════════════
# 路径常量
# ══════════════════════════════════════════════════════════════

_PROJECT_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_BINDATA = (
    _PROJECT_ROOT / 'temp_references' / 'github_references'
    / 'pak-public-kit' / 'output' / 'data' / 'BinData'
)
# pet_feature 映射导出路径（供 T3.3 特性回填使用）
PET_FEATURE_MAP_PATH = (
    _PROJECT_ROOT / 'tools' / 'cache' / 'pak_kit_extract' / 'pet_feature_map.json'
)

# 技能名称过滤关键词（包含任一即跳过导入）。
# 这些是数据提取数据中明确的测试/调试技能，名称含"测试"/"检测工具"/"npc"。
#
# ⚠️ 不再使用 ID 阈值过滤（原 SKILL_ID_TEST_THRESHOLD=7990000 已废弃 2026-07-24）：
#   该阈值会误杀 80 条巧变技能等真实技能（ID >= 7990000 但 can_changed=1）。
#   系统内部技能（应对！反击、首领/BOSS、内部状态反应等）改为全部导入，
#   通过 is_real_skill 字段标记区分（can_changed=1 → 真实技能，否则 → 系统内部）。
#   UI 层据此字段过滤，仅展示 is_real_skill=1 的技能给玩家。
SKILL_NAME_SKIP_KEYWORDS = ('测试', '检测工具', 'npc')


# ══════════════════════════════════════════════════════════════
# 属性数字 → ElementType 枚举名映射表
# ═══════════════════════════════════━━━━━━━━━━━━━━━━━━━━━━━━━
#
# ⚠️ 重要说明（P0 数据安全）：
#   任务规格中提供的 UNIT_TYPE_MAP / SKILL_DAM_TYPE_MAP 使用了
#   'stone'/'toxic'/'insect'/'wing'/'moe'/'demon'/'mechanic' 等枚举名，
#   但这些名称在当前项目 damage_core 包的 ElementType 枚举中并不存在。
#   实际枚举值（packages/damage_core/lib/src/element_type.dart）为：
#     normal, grass, fire, water, light, ground, ice, dragon, electric,
#     poison, bug, fighting, flying, cute, ghost, dark, machine, phantom
#
#   同时，任务规格的编号映射（6=stone/7=ice/8=dragon...）与 BinData
#   实际数据不一致。经验证：
#     - 迪莫 unit_type=[6]，游戏内为"光系" → 应映射 'light'（非 'stone'）
#     - 阿米亚特 unit_type=[8]，游戏内为"地系" → 应映射 'ground'（非 'dragon'）
#     - 蹦蹦种子 unit_type=[3,12]，游戏内为"草/毒" → 12 应映射 'poison'（非 'fighting'）
#
#   若使用任务规格的映射，会导致：
#     1) 插入不存在的枚举名（'stone' 等），Dart 端 firstWhere(orElse: normal)
#        兜底为 normal，所有受影响精灵/技能的属性信息丢失
#     2) 编号错位导致 92 条地系精灵被标为 'dragon'，44 条冰系被标为 'electric' 等
#
#   因此本脚本采用 v36 已审计验证（100% 一致性）的映射表，
#   枚举名与 ElementType 枚举完全对齐。
#   如需切换到任务规格的映射，请先同步更新 ElementType 枚举定义。
# ══════════════════════════════════════════════════════════════

# 技能属性（SKILL_CONF.skill_dam_type）映射
# 已验证：dam_type=4=火(火焰冲锋), 5=水(甩水), 6=光(闪光), 3=草(种子弹)
# 决策（2026-07-16，沿用 v36 审计结论）：
#   编号 1/7/21 不是真正的 18 属性之一，映射为 None（调用方按 'normal' 兜底，
#   因 v37 skills.type 列为 NOT NULL），与 'normal'（编号 2）在数据层区分：
#     1 = 通用/被动（无属性被动技能，非普通系）
#     7 = 愿力系（游戏特殊机制，项目不新增 ElementType.yuanli）
#     21 = 通用/状态（无属性状态技能，非普通系）
#   编号 2 = 真正的普通系，映射为 'normal'。
SKILL_DAM_TYPE_MAP = {
    1: None,        # 通用/被动（无属性被动技能，非普通系）→ 兜底 'normal'
    2: 'normal',    # 普通（真正的普通系）
    3: 'grass',     # 草
    4: 'fire',      # 火
    5: 'water',     # 水
    6: 'light',     # 光
    7: None,        # 愿力系（特殊机制，非普通系）→ 兜底 'normal'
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
    21: None,       # 通用/状态（无属性状态技能，非普通系）→ 兜底 'normal'
}

# 精灵属性（PETBASE_CONF.unit_type）映射
# 2026-07-16 审计修正（沿用 v36）：以 DB 现有值为标准，反查 BinData unit_type → DB primary_type
#   分布 100% 一致性验证，修正了 4 处映射错误（2↔3 反转、12=poison 非 fighting、15=flying 非 ice）
# 注意：unit_type 编号与 skill_dam_type 不一致（独立的两套编号体系）
#   - unit_type 7 = 愿力系占位符（仅出现在 pictorial_book_id 缺失的 NPC/测试宠物上，会被过滤）
#   - unit_type 19/20 = 机械/幻（仅出现在 BinData，与 skill_dam_type 19/20 对齐）
UNIT_TYPE_MAP = {
    0: 'normal',    # 占位符（随机精灵 id=10000），脚本会过滤 pictorial_book_id 缺失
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


# ══════════════════════════════════════════════════════════════
# 技能分类映射
# ══════════════════════════════════════════════════════════════

def map_skill_category(skill_feature, skill_dam_type, desc):
    """将 BinData 技能分类映射到 DB category + usage。

    参数:
        skill_feature: BinData SKILL_CONF.skill_feature 字段
            -1/1 = 被动, 2 = 赋予效果, 3 = 状态/应对, 4 = 主动攻击
        skill_dam_type: BinData SKILL_CONF.skill_dam_type 字段
        desc: 技能描述文本（用于区分物理/魔法/防御）

    返回:
        (category, usage) 元组
          category: physical/magical/defense/status
          usage: active/passive
    """
    # 被动技能：skill_feature in (-1, 1)
    if skill_feature in (-1, 1):
        return ('status', 'passive')
    # 状态/应对技能：skill_feature == 3
    if skill_feature == 3:
        # 防御类（描述含减伤/防御/守护关键词）
        if any(kw in desc for kw in ['减伤', '防御', '守护']):
            return ('defense', 'active')
        # 攻击类（描述含造成物伤/造成魔伤，应对状态触发的攻击技能）
        # 修复（2026-07-29）：原逻辑未检查攻击关键词，导致羽化加速/撕咬/坍缩/
        # 四维降解/多维击打等"应对状态触发的攻击技能"被误判为 status，
        # 产生脏数据（见 fix_skill_category_v2.py 删除记录 + 数据库技能category修复_规范.md）
        # 根因：skill_feature=3 在 BinData 中表示"状态/应对"，但部分技能在应对触发时
        # 会造成物理/魔法伤害（如"造成物伤，应对状态：本次攻击吸血100%"），
        # 这类应归类为 physical/magical，category 错误会导致：
        # 1. skill_uid = SHA-256(name|type|category) 生成错误 uid
        # 2. validateSkill 校验异常（physical/magical 必须有 power）
        # 3. skillFunctionTags 无法归类为 output（攻击技能）
        if '物伤' in desc or '物理伤害' in desc:
            return ('physical', 'active')
        if '魔伤' in desc or '魔法伤害' in desc:
            return ('magical', 'active')
        return ('status', 'active')
    # 主动攻击技能：skill_feature == 4
    if skill_feature == 4:
        # skill_dam_type=2（普通系）的 feature=4 是"受伤/虚弱"等负面状态，归为 status
        if skill_dam_type == 2:
            return ('status', 'active')
        # 从描述判断物理/魔法
        if '物伤' in desc or '物理伤害' in desc:
            return ('physical', 'active')
        if '魔伤' in desc or '魔法伤害' in desc:
            return ('magical', 'active')
        # 默认归 physical（需 dry-run 人工确认）
        return ('physical', 'active')
    # 其他情况（含 skill_feature 缺失/0/2 等）：默认状态主动
    return ('status', 'active')


# ══════════════════════════════════════════════════════════════
# UID 计算函数（严格对齐 Dart 端 packet_importer.dart）
# ══════════════════════════════════════════════════════════════
#
# 对齐来源：
#   - lib/services/packet_importer.dart 的 computeFormUid / computeSemanticFormId
#     / computeSkillUid
#   - tools/recompute_form_uid.py（Python 端已对齐实现，本脚本复用其空值处理逻辑）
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


def compute_skill_uid(name: str, skill_type: Optional[str], category: str) -> str:
    """计算 skill_uid（SHA-256 取前 16 位十六进制）。

    严格对齐 packet_importer.dart 的 computeSkillUid：
        hashInput = name|type|category
        skill_uid = sha256(hashInput).hexdigest()[:16]

    注意：skill_type 为 None（无属性）时按空字符串参与哈希，
    与 Dart 端 `skillJson['type'] ?? ''` 一致。
    """
    raw = f'{name or ""}|{skill_type or ""}|{category or ""}'
    return hashlib.sha256(raw.encode('utf-8')).hexdigest()[:16]


# ══════════════════════════════════════════════════════════════
# 日志配置
# ══════════════════════════════════════════════════════════════

def setup_logging(verbose: bool = False) -> logging.Logger:
    """配置日志：控制台 + 文件（import_bindata_v37.log）。"""
    log_fmt = '%(asctime)s [%(levelname)s] %(message)s'
    log_datefmt = '%Y-%m-%d %H:%M:%S'
    logging.basicConfig(
        level=logging.DEBUG if verbose else logging.INFO,
        format=log_fmt,
        datefmt=log_datefmt,
    )
    logger = logging.getLogger('import_bindata_v37')

    # 追加文件日志（失败时仅警告，不中断主流程）
    log_file = os.path.join(
        os.path.dirname(os.path.abspath(__file__)), 'import_bindata_v37.log'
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
# BinData 读取与字段映射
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


def load_bindata_pets(
    bindata_dir: Path,
    logger: logging.Logger,
    dex_bases: set[int] | None = None,
):
    """从 PETBASE_CONF.json 构建精灵数据。

    过滤规则：
      - pictorial_book_id 为 None / 0 / 缺失 → 跳过（NPC/测试宠物）
      - dex_bases 非 None → 只保留 PETBASE id 属于该集合的行。调用方传
        `PET_HANDBOOK.include_petbase_id` 展开的图鉴 base 集合，用于「只补图鉴内」
        的定向补齐（2026-11-22 补 62 个图鉴形态缺口；图鉴外的预埋精灵不进主数据）。

    字段映射（BinData → DB 列名）：
      pictorial_book_id → pokedex_no
      name             → pet_name
      form             → form_name（缺失/空 → ''）
      unit_type        → primary_type / secondary_type（经 UNIT_TYPE_MAP）
      description      → description
      hp_max_race      → hp
      phy_attack_race  → attack
      spe_attack_race  → magic_attack
      phy_defence_race → defense
      spe_defence_race → magic_defense
      speed_race       → speed
      stage            → evolution_stage
      pet_feature      → 导出至 pet_feature_map（不写入 DB，T3.3 回填）
      pet_evolution_id[0] → family_id（参考值，无则 None）
      height_low/high  → height_min/max
      weight_low/high  → weight_min/max
      egg_group        → egg_group（数组 → 逗号分隔字符串）
      proportion_male  → gender_ratio（数值 → 字符串）

    返回:
        (pets, stats)
        pets: list[dict] 已映射的精灵行（含计算字段 form_uid/semantic_form_id/stat_total）
        stats: 统计字典 {total, valid, skipped_nopbid, unmapped_unit_types}
    """
    petbase = load_bindata_table(bindata_dir, 'PETBASE_CONF.json')

    pets: list[dict] = []
    unmapped_unit_types: set[int] = set()
    seen_keys: set[tuple] = set()  # (pokedex_no, pet_name, form_name) 去重
    seen_form_uids: set[str] = set()  # form_uid 去重（内容相同的行只保留首条）
    skipped_nopbid = 0
    skipped_dup = 0
    skipped_offdex = 0

    for pid, pdata in petbase.items():
        # 图鉴过滤（仅 dex_bases 显式给出时生效）
        if dex_bases is not None and int(pid) not in dex_bases:
            skipped_offdex += 1
            continue
        # 过滤：pictorial_book_id 缺失或 0 → 跳过（NPC/测试宠物）
        pbid = pdata.get('pictorial_book_id')
        if pbid is None or pbid == 0:
            skipped_nopbid += 1
            continue

        try:
            # 属性映射（unit_type 数组 → primary/secondary）
            unit_types = pdata.get('unit_type', [])
            primary_type = 'normal'
            secondary_type = None
            for i, ut in enumerate(unit_types):
                if ut in UNIT_TYPE_MAP:
                    mapped = UNIT_TYPE_MAP[ut]
                    if i == 0:
                        primary_type = mapped
                    elif i == 1:
                        secondary_type = mapped
                else:
                    unmapped_unit_types.add(ut)

            # 种族值（缺失按 0 兜底，DB 列为 NOT NULL）
            hp = pdata.get('hp_max_race', 0) or 0
            attack = pdata.get('phy_attack_race', 0) or 0
            magic_attack = pdata.get('spe_attack_race', 0) or 0
            defense = pdata.get('phy_defence_race', 0) or 0
            magic_defense = pdata.get('spe_defence_race', 0) or 0
            speed = pdata.get('speed_race', 0) or 0

            # form_name：BinData 的 form 字段，缺失/空 → ''（默认形态）
            form_name = pdata.get('form', '') or ''

            # pet_name
            pet_name = pdata.get('name', '') or ''
            if not pet_name:
                skipped_nopbid += 1
                continue

            # family_id：使用 pet_evolution_id[0] 作为 family_id 参考值
            # BinData 无明确 family_id 字段，进化链 ID 可作家族分组参考
            evo_ids = pdata.get('pet_evolution_id', [])
            family_id = str(evo_ids[0]) if evo_ids else None

            # 复合 PK 去重：同一 (pokedex_no, pet_name, form_name) 只保留首条
            # BinData 中存在同一精灵多条记录（如不同 pet_evolution_id 的变体），
            # 但 BinData 无 form_type 区分，全部视为 default 形态，需去重
            pk_key = (pbid, pet_name, form_name)
            if pk_key in seen_keys:
                skipped_dup += 1
                continue

            # 构建行字典（字段名对齐 compute_form_uid 的输入）
            row = {
                'pokedex_no': pbid,
                'form_type': 'default',  # BinData 无 form_type，全部设 default
                'form_name': form_name,
                'pet_name': pet_name,
                'primary_type': primary_type,
                'secondary_type': secondary_type,
                'hp': hp,
                'attack': attack,
                'magic_attack': magic_attack,
                'defense': defense,
                'magic_defense': magic_defense,
                'speed': speed,
                'family_id': family_id,
            }

            # 计算 form_uid（内容哈希，对齐 Dart 端）
            form_uid = compute_form_uid(row)
            # form_uid 去重：内容完全相同的行只保留首条
            if form_uid in seen_form_uids:
                skipped_dup += 1
                continue
            seen_form_uids.add(form_uid)
            seen_keys.add(pk_key)

            row['form_uid'] = form_uid
            row['semantic_form_id'] = compute_semantic_form_id(row)

            # 描述
            row['description'] = pdata.get('description', '') or ''
            # 进化阶段
            row['evolution_stage'] = pdata.get('stage')

            # 体型数据
            row['height_min'] = pdata.get('height_low')
            row['height_max'] = pdata.get('height_high')
            row['weight_min'] = pdata.get('weight_low')
            row['weight_max'] = pdata.get('weight_high')

            # egg_group：数组 → 逗号分隔字符串（如 [6, 9] → '6,9'）
            egg_group = pdata.get('egg_group')
            if isinstance(egg_group, list) and egg_group:
                row['egg_group'] = ','.join(str(g) for g in egg_group)
            elif egg_group is not None:
                row['egg_group'] = str(egg_group)
            else:
                row['egg_group'] = None

            # gender_ratio：proportion_male 数值 → 字符串
            # 值域 2-10，表示雄性比例（如 5 = 50% 雄性）
            pm = pdata.get('proportion_male')
            row['gender_ratio'] = str(pm) if pm is not None else None

            # stat_total：自动计算六项种族值之和
            row['stat_total'] = hp + attack + magic_attack + defense + magic_defense + speed

            # 以下字段本次导入设 NULL / 默认值，后续阶段回填：
            # - packet_form_id: NULL（T3.4 数据包导入时回填）
            # - evolves_from_uid: NULL（T3.4 进化链回填）
            # - trait_uid: NULL（T3.3 特性回填）
            # - game_pet_id / game_form_id: NULL（后续 game_id 回填阶段）
            # - sprite_url / shiny_sprite_url / icon_url: NULL（Bwiki 资源导入阶段）
            # - star_value / review_price / talent_list / topic_list: NULL（Bwiki 补充）
            # - has_shiny: 0（默认无闪光，Bwiki 补充）
            # - obtainable: 1（默认可获得）

            pets.append(row)
        except (ValueError, TypeError) as e:
            logger.debug(f'跳过 PETBASE_CONF[{pid}]: {e}')
            skipped_nopbid += 1

    stats = {
        'total': len(petbase),
        'valid': len(pets),
        'skipped_nopbid': skipped_nopbid,
        'skipped_dup': skipped_dup,
        'skipped_offdex': skipped_offdex,
        'unmapped_unit_types': unmapped_unit_types,
    }
    logger.info(
        f'精灵加载完成: 总 {stats["total"]} 条, 有效 {stats["valid"]} 条, '
        f'跳过(NPC/测试) {skipped_nopbid} 条, 去重 {skipped_dup} 条'
    )
    if unmapped_unit_types:
        logger.warning(f'未映射的 unit_type 编号: {sorted(unmapped_unit_types)}')
    return pets, stats


# 先手等级正则：从技能描述中解析"先手+1"或"先手-1"。
#
# 背景：游戏二进制数据 SKILL_CONF.skill_priority 字段不是"先手等级"，
# 而是游戏内部的技能排序/执行顺序值（大多数为5，部分为0/1/10/11等）。
# 游戏实际仅有 +1 和 -1 两种先手等级，需从描述文本中解析。
_PRIORITY_PATTERN = re.compile(r'先手([+-]\d+)')


def _normalize_priority(desc: str, raw_priority: int) -> int:
    """从技能描述中解析先手等级，忽略游戏内部排序值。

    游戏二进制数据的 skill_priority 字段是内部排序值（非先手等级），
    绝大多数技能为5，部分为0/1/10/11等。游戏实际仅有 +1 和 -1 两种
    先手等级，通过描述中的"先手+1"/"先手-1"关键词识别。

    Args:
        desc: 技能描述文本
        raw_priority: 游戏原始 skill_priority 值（已废弃，仅保留参数兼容）

    Returns:
        解析出的先手等级：+1、-1 或 0（默认）
    """
    if not desc:
        return 0
    match = _PRIORITY_PATTERN.search(desc)
    if match:
        return int(match.group(1))
    return 0


def load_bindata_skills(bindata_dir: Path, logger: logging.Logger):
    """从 SKILL_CONF.json 构建技能数据。

    过滤规则：
      - name 含 '测试'/'检测工具'/'npc' → 跳过（明确的测试/调试技能）
      - 不再按 ID 阈值过滤（原 7990000 阈值已废弃 2026-07-24，误杀真实技能）

    真实技能标记（is_real_skill 字段，v41 新增）：
      - SKILL_CONF.can_changed == 1 → is_real_skill=1（真实技能，约 492 条）
      - 无 can_changed 字段 → is_real_skill=0（系统内部技能，全部导入但标记）
      - 通用技能（is_common=1）不在 SKILL_CONF 范围，由其他流程入库时标记 is_real_skill=1

    字段映射（BinData → DB 列名）：
      id              → game_skill_id（直接用作 PK）
      name            → name
      skill_dam_type  → type（经 SKILL_DAM_TYPE_MAP，None → 'normal' 兜底）
      skill_feature + skill_dam_type + desc → category + usage（经 map_skill_category）
      energy_cost[0]  → cost_base
      dam_para[0]     → power_value（0 → NULL）
      power_value 非空 → power_type = 'fixed'（固定威力攻击技能）
      power_value 为空 → power_type = NULL（无威力，防御/状态技能）
      skill_priority  → priority（经 _normalize_priority 从描述解析，非原始值）
      desc            → description

    返回:
        (skills, stats)
        skills: list[dict] 已映射的技能行（含计算字段 skill_uid）
        stats: 统计字典 {total, valid, skipped_test_name, real_skill_count, internal_skill_count, ...}
    """
    skill_conf = load_bindata_table(bindata_dir, 'SKILL_CONF.json')

    skills: list[dict] = []
    seen_uids: set[str] = set()  # skill_uid 去重
    seen_names: set[str] = set()  # name UNIQUE 去重
    unmapped_dam_types: set[int] = set()
    skipped_test_name = 0
    skipped_dup = 0
    real_skill_count = 0      # is_real_skill=1 的真实技能计数
    internal_skill_count = 0  # is_real_skill=0 的系统内部技能计数

    for sid, sdata in skill_conf.items():
        try:
            sid_int = int(sid)
        except (ValueError, TypeError):
            continue

        name = sdata.get('name', '') or ''
        # 过滤：name 含测试关键词（明确的测试/调试技能，跳过不导入）
        name_lower = name.lower()
        if (any(kw in name for kw in SKILL_NAME_SKIP_KEYWORDS[:2])  # 中文关键词
                or SKILL_NAME_SKIP_KEYWORDS[2] in name_lower):     # 'npc' 大小写不敏感
            skipped_test_name += 1
            continue

        # 真实技能判定（is_real_skill，v41 新增）：
        # - SKILL_CONF.can_changed == 1 → 真实技能（玩家可学习/可更换，约 492 条）
        # - 无 can_changed 字段 → 系统内部技能（应对！反击、首领/BOSS、内部状态反应等）
        # 通用技能（is_common=1）不在 SKILL_CONF 范围内，由其他流程入库时标记 is_real_skill=1。
        can_changed = sdata.get('can_changed')
        is_real_skill = 1 if can_changed == 1 else 0

        try:
            # 属性映射
            # 注意：SKILL_DAM_TYPE_MAP 中 1/7/21 显式映射为 None（无属性），
            #   需与"编号不在映射表中"区分开（后者记入 unmapped_dam_types）
            dam_type = sdata.get('skill_dam_type', 0)
            if dam_type in SKILL_DAM_TYPE_MAP:
                skill_type = SKILL_DAM_TYPE_MAP[dam_type]  # 可能是 None 或字符串
            else:
                unmapped_dam_types.add(dam_type)
                skill_type = 'normal'  # 兜底

            # v37 skills.type 列为 NOT NULL，None → 'normal' 兜底
            # （对齐 Dart 端 ElementType.values.firstWhere(orElse: () => ElementType.normal)）
            type_str = skill_type if skill_type is not None else 'normal'

            # 能耗（数组取首元素）
            energy_cost = sdata.get('energy_cost', [0])
            if isinstance(energy_cost, list) and energy_cost:
                cost_base = energy_cost[0]
            elif isinstance(energy_cost, int):
                cost_base = energy_cost
            else:
                cost_base = 0
            cost_base = cost_base or 0

            # 威力（数组取首元素，0 → NULL 表示无威力）
            dam_para = sdata.get('dam_para', [0])
            if isinstance(dam_para, list) and dam_para:
                power_value = dam_para[0]
            elif isinstance(dam_para, int):
                power_value = dam_para
            else:
                power_value = 0
            power_value = power_value if power_value and power_value != 0 else None

            # 分类映射
            skill_feature = sdata.get('skill_feature', 0)
            desc = sdata.get('desc', '') or ''
            category, usage = map_skill_category(skill_feature, dam_type, desc)

            # 计算 skill_uid（内容哈希）
            skill_uid = compute_skill_uid(name, type_str, category)

            # 去重：skill_uid 相同（name+type+category 完全一致）只保留首条
            if skill_uid in seen_uids:
                skipped_dup += 1
                continue
            # name UNIQUE 去重
            if name in seen_names:
                skipped_dup += 1
                continue
            seen_uids.add(skill_uid)
            seen_names.add(name)

            # 真实/系统内部技能计数（去重后统计，避免重复计数）
            if is_real_skill:
                real_skill_count += 1
            else:
                internal_skill_count += 1

            # 威力类型推导（v37 schema: null/fixed/variable）
            # - power_value 非空 → 'fixed'（固定威力攻击技能）
            # - power_value 为空 → null（无威力，防御/状态技能）
            # 注意：'variable'（可变威力）暂不区分，当前 pak 数据中
            #   dam_para[0] > 0 的技能均为固定威力。
            power_type = 'fixed' if power_value is not None else None

            skill = {
                'game_skill_id': sid_int,
                'skill_uid': skill_uid,
                'name': name,
                'type': type_str,
                'category': category,
                'usage': usage,
                'cost_base': cost_base,
                'power_type': power_type,
                'power_value': power_value,
                'priority': _normalize_priority(desc, sdata.get('skill_priority', 0) or 0),
                'description': desc,
                'is_real_skill': is_real_skill,
            }
            skills.append(skill)
        except (ValueError, TypeError) as e:
            logger.debug(f'跳过 SKILL_CONF[{sid}]: {e}')

    stats = {
        'total': len(skill_conf),
        'valid': len(skills),
        'skipped_test_name': skipped_test_name,
        'skipped_dup': skipped_dup,
        'real_skill_count': real_skill_count,
        'internal_skill_count': internal_skill_count,
        'unmapped_dam_types': unmapped_dam_types,
    }
    logger.info(
        f'技能加载完成: 总 {stats["total"]} 条, 有效 {stats["valid"]} 条, '
        f'真实技能 {real_skill_count} 条, 系统内部技能 {internal_skill_count} 条, '
        f'跳过(测试名) {skipped_test_name} 条, 去重 {skipped_dup} 条'
    )
    if unmapped_dam_types:
        logger.warning(f'未映射的 skill_dam_type 编号: {sorted(unmapped_dam_types)}')
    return skills, stats


# ══════════════════════════════════════════════════════════════
# pet_feature_map 导出（供 T3.3 特性回填使用）
# ══════════════════════════════════════════════════════════════

def export_pet_feature_map(bindata_dir: Path, logger: logging.Logger) -> dict:
    """导出 pet_feature 映射到 tools/cache/pak_kit_extract/pet_feature_map.json。

    结构: {pokedex_no(str): pet_feature_id(int)}
    仅包含 pictorial_book_id > 0 且 pet_feature 存在的精灵。

    该文件供 T3.3 阶段特性回填脚本读取，用于将 pet_forms.trait_uid
    关联到 traits 表中对应的特性记录。

    返回: pet_feature_map 字典
    """
    petbase = load_bindata_table(bindata_dir, 'PETBASE_CONF.json')
    pet_feature_map: dict[str, int] = {}

    for pid, pdata in petbase.items():
        pbid = pdata.get('pictorial_book_id')
        if pbid is None or pbid == 0:
            continue
        pet_feature = pdata.get('pet_feature')
        if pet_feature is not None:
            # 以 pokedex_no 为键（字符串），pet_feature_id 为值
            # 同一 pokedex_no 多条记录取首条（BinData 中同一精灵的 pet_feature 通常一致）
            key = str(pbid)
            if key not in pet_feature_map:
                pet_feature_map[key] = pet_feature

    # 写入文件
    PET_FEATURE_MAP_PATH.parent.mkdir(parents=True, exist_ok=True)
    with open(PET_FEATURE_MAP_PATH, 'w', encoding='utf-8') as fp:
        json.dump(pet_feature_map, fp, ensure_ascii=False, indent=2)
    logger.info(f'pet_feature_map 已导出: {PET_FEATURE_MAP_PATH} ({len(pet_feature_map)} 条)')

    return pet_feature_map


# ══════════════════════════════════════════════════════════════
# DB 写入
# ══════════════════════════════════════════════════════════════

# pet_forms INSERT 列（按 v37 schema 顺序）
# 使用 INSERT OR IGNORE 避免复合 PK (pokedex_no, pet_name, form_name) 冲突
# 及 form_uid UNIQUE 冲突（load 阶段已去重，此处为双保险）
PET_FORMS_INSERT_SQL = '''
INSERT OR IGNORE INTO pet_forms (
    packet_form_id, form_uid, semantic_form_id, obtainable,
    pokedex_no, form_type, pet_name, form_name,
    primary_type, secondary_type, family_id, description,
    evolution_stage, evolves_from_uid,
    hp, attack, magic_attack, defense, magic_defense, speed,
    trait_uid, has_shiny,
    sprite_url, shiny_sprite_url, icon_url,
    height_min, height_max, weight_min, weight_max,
    star_value, review_price, stat_total,
    gender_ratio, egg_group, talent_list, topic_list,
    game_pet_id, game_form_id
) VALUES (
    NULL, ?, ?, 1,
    ?, ?, ?, ?,
    ?, ?, ?, ?,
    ?, NULL,
    ?, ?, ?, ?, ?, ?,
    NULL, 0,
    NULL, NULL, NULL,
    ?, ?, ?, ?,
    NULL, NULL, ?,
    ?, ?, NULL, NULL,
    NULL, NULL
)
'''

# pet_forms UPDATE SQL（仅更新 pak 权威字段，保留 Bwiki 字段）
#
# 2026-07-21 新增：数据重建场景下 pet_forms 已存在（仅保留复合键），
# 需用 pak 数据回填属性/种族值等字段。按"互为补充"策略，UPDATE 仅
# 覆盖 pak 权威字段，不触碰 Bwiki 字段（description/trait_uid/sprite_url
# /icon_url/height/weight/star_value/review_price/talent_list/topic_list 等）。
#
# 保留的 Bwiki 字段：
#   description, trait_uid, has_shiny, sprite_url, shiny_sprite_url, icon_url,
#   height_min/max, weight_min/max, star_value, review_price,
#   talent_list, topic_list
#
# 保留的 backfill_fk 字段（由 backfill_fk_v37.py 回填）：
#   evolves_from_uid, game_pet_id, game_form_id
PET_FORMS_UPDATE_SQL = '''
UPDATE pet_forms SET
    semantic_form_id = ?,
    primary_type = ?,
    secondary_type = ?,
    family_id = ?,
    evolution_stage = ?,
    hp = ?,
    attack = ?,
    magic_attack = ?,
    defense = ?,
    magic_defense = ?,
    speed = ?,
    stat_total = ?,
    gender_ratio = ?,
    egg_group = ?
WHERE pokedex_no = ? AND pet_name = ? AND form_name = ?
'''

# skills INSERT 列（按 v37 schema 顺序 + v41 新增 is_real_skill）
# 使用 INSERT OR IGNORE 避免 game_skill_id PK 冲突及 skill_uid / name UNIQUE 冲突
# 注意：power_type 必须在 power_value 之前插入，与 DB schema 列顺序一致
# v41 新增 is_real_skill 列（真实技能标记），要求种子库已迁移到 v41 schema
SKILLS_INSERT_SQL = '''
INSERT OR IGNORE INTO skills (
    game_skill_id, skill_uid, name, type, category, usage,
    cost_base, power_type, power_value, priority, description, is_real_skill
) VALUES (
    ?, ?, ?, ?, ?, ?,
    ?, ?, ?, ?, ?, ?
)
'''


def write_pets(conn: sqlite3.Connection, pets: list[dict], logger: logging.Logger) -> int:
    """批量写入精灵到 pet_forms 表。

    2026-07-21 改造：INSERT OR IGNORE + UPDATE fallback。
    - 新行（复合键不存在）→ INSERT（完整字段）
    - 已存在行（复合键存在，如数据重建场景）→ UPDATE 仅 pak 权威字段，
      保留 Bwiki 字段（description/trait_uid/sprite_url/height/weight 等）

    返回: 实际插入行数（INSERT 计数，UPDATE 不计入 inserted）
    """
    inserted = 0
    updated = 0
    for row in pets:
        # 先尝试 INSERT
        params = (
            # form_uid, semantic_form_id
            row['form_uid'], row['semantic_form_id'],
            # pokedex_no, form_type, pet_name, form_name
            row['pokedex_no'], row['form_type'], row['pet_name'], row['form_name'],
            # primary_type, secondary_type, family_id, description
            row['primary_type'], row['secondary_type'], row['family_id'], row['description'],
            # evolution_stage
            row['evolution_stage'],
            # hp, attack, magic_attack, defense, magic_defense, speed
            row['hp'], row['attack'], row['magic_attack'], row['defense'],
            row['magic_defense'], row['speed'],
            # height_min, height_max, weight_min, weight_max
            row['height_min'], row['height_max'], row['weight_min'], row['weight_max'],
            # stat_total
            row['stat_total'],
            # gender_ratio, egg_group
            row['gender_ratio'], row['egg_group'],
        )
        cur = conn.execute(PET_FORMS_INSERT_SQL, params)
        if cur.rowcount > 0:
            inserted += 1
        else:
            # INSERT 被跳过（复合键已存在），执行 UPDATE 仅更新 pak 字段
            update_params = (
                # semantic_form_id
                row['semantic_form_id'],
                # primary_type, secondary_type, family_id
                row['primary_type'], row['secondary_type'], row['family_id'],
                # evolution_stage
                row['evolution_stage'],
                # hp, attack, magic_attack, defense, magic_defense, speed
                row['hp'], row['attack'], row['magic_attack'], row['defense'],
                row['magic_defense'], row['speed'],
                # stat_total, gender_ratio, egg_group
                row['stat_total'], row['gender_ratio'], row['egg_group'],
                # WHERE 条件: pokedex_no, pet_name, form_name
                row['pokedex_no'], row['pet_name'], row['form_name'],
            )
            conn.execute(PET_FORMS_UPDATE_SQL, update_params)
            updated += 1
    if updated > 0:
        logger.info(f'  INSERT: {inserted} 条, UPDATE: {updated} 条 (已存在行仅更新 pak 字段)')
    return inserted


def write_skills(conn: sqlite3.Connection, skills: list[dict], logger: logging.Logger) -> int:
    """批量写入技能到 skills 表。

    返回: 实际插入行数（INSERT OR IGNORE 可能因冲突跳过部分行）
    """
    inserted = 0
    for row in skills:
        params = (
            # game_skill_id, skill_uid, name, type, category, usage
            row['game_skill_id'], row['skill_uid'], row['name'],
            row['type'], row['category'], row['usage'],
            # cost_base, power_type, power_value, priority, description, is_real_skill
            row['cost_base'], row['power_type'], row['power_value'],
            row['priority'], row['description'], row['is_real_skill'],
        )
        cur = conn.execute(SKILLS_INSERT_SQL, params)
        inserted += cur.rowcount
    return inserted


# ══════════════════════════════════════════════════════════════
# 导入后验证统计
# ══════════════════════════════════════════════════════════════

def print_verification_stats(conn: sqlite3.Connection, logger: logging.Logger):
    """输出导入后各表行数与 UID 非空率等验证信息。"""
    logger.info('━' * 50)
    logger.info('导入后验证统计')
    logger.info('━' * 50)

    # pet_forms 统计
    cur = conn.execute('SELECT COUNT(*) FROM pet_forms')
    pet_count = cur.fetchone()[0]
    logger.info(f'pet_forms 总行数: {pet_count}')

    if pet_count > 0:
        cur = conn.execute(
            "SELECT COUNT(*) FROM pet_forms WHERE form_uid IS NOT NULL AND form_uid != ''"
        )
        uid_ok = cur.fetchone()[0]
        logger.info(f'  form_uid 非空: {uid_ok}/{pet_count} ({uid_ok / pet_count * 100:.1f}%)')

        cur = conn.execute(
            "SELECT COUNT(*) FROM pet_forms WHERE semantic_form_id IS NOT NULL AND semantic_form_id != ''"
        )
        sem_ok = cur.fetchone()[0]
        logger.info(f'  semantic_form_id 非空: {sem_ok}/{pet_count} ({sem_ok / pet_count * 100:.1f}%)')

        cur = conn.execute(
            "SELECT COUNT(*) FROM pet_forms WHERE trait_uid IS NOT NULL"
        )
        trait_ok = cur.fetchone()[0]
        logger.info(f'  trait_uid 已回填: {trait_ok}/{pet_count} (T3.3 阶段处理，应为 0)')

        cur = conn.execute(
            "SELECT COUNT(*) FROM pet_forms WHERE evolves_from_uid IS NOT NULL"
        )
        evo_ok = cur.fetchone()[0]
        logger.info(f'  evolves_from_uid 已回填: {evo_ok}/{pet_count} (T3.4 阶段处理，应为 0)')

        # 属性分布
        cur = conn.execute(
            "SELECT primary_type, COUNT(*) FROM pet_forms GROUP BY primary_type ORDER BY COUNT(*) DESC"
        )
        type_dist = cur.fetchall()
        logger.info(f'  primary_type 分布: {dict(type_dist)}')

        # form_type 分布
        cur = conn.execute(
            "SELECT form_type, COUNT(*) FROM pet_forms GROUP BY form_type"
        )
        ft_dist = cur.fetchall()
        logger.info(f'  form_type 分布: {dict(ft_dist)} (应全部为 default)')

    # skills 统计
    cur = conn.execute('SELECT COUNT(*) FROM skills')
    skill_count = cur.fetchone()[0]
    logger.info(f'skills 总行数: {skill_count}')

    if skill_count > 0:
        cur = conn.execute(
            "SELECT COUNT(*) FROM skills WHERE skill_uid IS NOT NULL AND skill_uid != ''"
        )
        uid_ok = cur.fetchone()[0]
        logger.info(f'  skill_uid 非空: {uid_ok}/{skill_count} ({uid_ok / skill_count * 100:.1f}%)')

        cur = conn.execute(
            "SELECT COUNT(*) FROM skills WHERE name IS NOT NULL AND name != ''"
        )
        name_ok = cur.fetchone()[0]
        logger.info(f'  name 非空: {name_ok}/{skill_count} ({name_ok / skill_count * 100:.1f}%)')

        # category 分布
        cur = conn.execute(
            "SELECT category, COUNT(*) FROM skills GROUP BY category ORDER BY COUNT(*) DESC"
        )
        cat_dist = cur.fetchall()
        logger.info(f'  category 分布: {dict(cat_dist)}')

        # usage 分布
        cur = conn.execute(
            "SELECT usage, COUNT(*) FROM skills GROUP BY usage ORDER BY COUNT(*) DESC"
        )
        usage_dist = cur.fetchall()
        logger.info(f'  usage 分布: {dict(usage_dist)}')

        # type 分布
        cur = conn.execute(
            "SELECT type, COUNT(*) FROM skills GROUP BY type ORDER BY COUNT(*) DESC"
        )
        type_dist = cur.fetchall()
        logger.info(f'  type 分布: {dict(type_dist)}')

    # traits 统计（本次不导入）
    cur = conn.execute('SELECT COUNT(*) FROM traits')
    trait_count = cur.fetchone()[0]
    logger.info(f'traits 总行数: {trait_count} (本次不导入，T3.3 阶段处理)')

    logger.info('━' * 50)


# ══════════════════════════════════════════════════════════════
# 主流程
# ══════════════════════════════════════════════════════════════

def run_import(
    db_path: str,
    bindata_dir: Path,
    logger: logging.Logger,
    dry_run: bool = False,
    skip_backup: bool = False,
    dex_only: bool = False,
    skip_skills: bool = False,
) -> dict:
    """执行 BinData 导入。

    Args:
        db_path: SQLite 数据库路径
        bindata_dir: BinData JSON 目录
        logger: 日志记录器
        dry_run: True 时仅打印统计不写入 DB
        skip_backup: True 时跳过自动备份（dry-run 自动跳过）
        dex_only: True 时只导入官方图鉴（PET_HANDBOOK.include_petbase_id）内的
            PETBASE 行，图鉴外的预埋/活动形态不写入（2026-11-22 补齐缺口用）
        skip_skills: True 时完全不碰 skills 表（本次 pak 技能无新增时用，避免把
            敌方/特性技能行灌进图鉴技能表）

    Returns:
        统计字典
    """
    start_time = time.time()
    stats: dict[str, Any] = {'dry_run': dry_run}

    # 1. 加载 BinData 数据
    logger.info('━' * 50)
    logger.info('阶段 1: 加载 BinData 数据')
    logger.info('━' * 50)
    dex_bases: set[int] | None = None
    if dex_only:
        # 图鉴 base 集合 = PET_HANDBOOK.include_petbase_id 展开（官方玩家可见清单）
        handbooks = load_bindata_table(bindata_dir, 'PET_HANDBOOK.json')
        dex_bases = set()
        for hb in handbooks.values():
            for grp in (hb.get('include_petbase_id') or []):
                for base_id in (grp.get('petbase_id') or []):
                    dex_bases.add(int(base_id))
        logger.info(f'dex-only: 图鉴内 PETBASE {len(dex_bases)} 个')
    pets, pet_stats = load_bindata_pets(bindata_dir, logger, dex_bases=dex_bases)
    if skip_skills:
        skills, skill_stats = [], {'total': 0, 'valid': 0, 'skipped': 0}
    else:
        skills, skill_stats = load_bindata_skills(bindata_dir, logger)
    stats.update(pet_stats)
    stats.update({f'skill_{k}': v for k, v in skill_stats.items()})

    # 2. 导出 pet_feature_map（无论 dry-run 都导出，不影响 DB）
    logger.info('━' * 50)
    logger.info('阶段 2: 导出 pet_feature_map（供 T3.3 特性回填）')
    logger.info('━' * 50)
    pet_feature_map = export_pet_feature_map(bindata_dir, logger)
    stats['pet_feature_count'] = len(pet_feature_map)

    # 3. dry-run 模式：仅打印统计，不写入 DB
    if dry_run:
        elapsed = time.time() - start_time
        logger.info('━' * 50)
        logger.info('[DRY-RUN] 预览完成，未写入数据库')
        logger.info('━' * 50)
        logger.info(f'  将导入 pet_forms: {len(pets)} 条')
        logger.info(f'  将导入 skills:    {len(skills)} 条')
        logger.info(f'  pet_feature_map:  {len(pet_feature_map)} 条')
        logger.info(f'  耗时: {elapsed:.1f}s')
        logger.info('━' * 50)
        stats['elapsed'] = elapsed
        return stats

    # 4. 自动备份（与 recompute_form_uid.py 风格一致）
    if not skip_backup:
        logger.info('━' * 50)
        logger.info('阶段 3: 自动备份数据库')
        logger.info('━' * 50)
        backup_path = backup_db(db_path, logger, max_keep=5, dry_run=False)
        if backup_path is None:
            logger.warning('自动备份失败，继续执行（建议手动备份后再运行）')
        else:
            logger.info(f'恢复方法：python tools/restore_db.py --backup {os.path.basename(backup_path)}')
    elif skip_backup:
        logger.warning('⚠️ 已启用 --skip-backup，不会自动备份数据库')

    # 5. 校验数据库存在
    if not os.path.exists(db_path):
        logger.error(f'数据库不存在: {db_path}')
        sys.exit(1)

    # 6. 单事务写入 DB
    logger.info('━' * 50)
    logger.info('阶段 4: 写入数据库（单事务）')
    logger.info('━' * 50)
    conn = sqlite3.connect(db_path)
    try:
        conn.execute('BEGIN')
        pets_inserted = write_pets(conn, pets, logger)
        skills_inserted = 0 if skip_skills else write_skills(conn, skills, logger)
        conn.commit()
        logger.info('✓ 事务已提交 (COMMIT)')
        logger.info(f'  pet_forms 插入: {pets_inserted} 条 (输入 {len(pets)} 条)')
        logger.info(f'  skills 插入:    {skills_inserted} 条 (输入 {len(skills)} 条)')
        stats['pets_inserted'] = pets_inserted
        stats['skills_inserted'] = skills_inserted
    except Exception as e:
        conn.execute('ROLLBACK')
        logger.error(f'✗ 写入失败，事务已回滚 (ROLLBACK): {e}')
        conn.close()
        sys.exit(1)

    # 7. 导入后验证统计
    print_verification_stats(conn, logger)
    conn.close()

    elapsed = time.time() - start_time
    logger.info(f'总耗时: {elapsed:.1f}s')
    logger.info('━' * 50)
    stats['elapsed'] = elapsed
    return stats


def main():
    parser = argparse.ArgumentParser(
        description='从 BinData JSON 导入精灵与技能数据到 v37 schema 种子数据库',
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.add_argument('--dry-run', action='store_true',
                        help='预览模式：仅打印统计，不写入 DB，不备份')
    parser.add_argument('--db', default=DEFAULT_DB,
                        help=f'SQLite 数据库路径（默认: {DEFAULT_DB}）')
    parser.add_argument('--bindata', default=str(DEFAULT_BINDATA),
                        help=f'BinData 目录（默认: {DEFAULT_BINDATA}）')
    parser.add_argument('--skip-backup', action='store_true',
                        help='跳过自动备份（⚠️ 危险，不建议使用）')
    parser.add_argument('--dex-only', action='store_true',
                        help='只导入官方图鉴（PET_HANDBOOK）内的 PETBASE 行；'
                             '图鉴外的预埋/活动形态不写入')
    parser.add_argument('--skip-skills', action='store_true',
                        help='不导入 skills 表（pak 技能无新增时用）')
    parser.add_argument('-v', '--verbose', action='store_true',
                        help='DEBUG 级别日志')
    args = parser.parse_args()

    logger = setup_logging(args.verbose)

    logger.info('=' * 60)
    logger.info(f'BinData v37 导入任务启动 {datetime.now().isoformat(timespec="seconds")}')
    logger.info(f'数据库: {args.db}')
    logger.info(f'BinData 目录: {args.bindata}')
    logger.info(f'dry-run: {args.dry_run}, skip-backup: {args.skip_backup}')
    logger.info(f'dex-only: {args.dex_only}, skip-skills: {args.skip_skills}')
    logger.info('=' * 60)

    if not args.dry_run:
        logger.warning('-' * 60)
        logger.warning('⚠️  本脚本会修改数据库内容')
        logger.warning('   请确保 App 已关闭（避免 SQLite 锁定）')
        if not args.skip_backup:
            logger.warning('   运行前会自动备份到 tools/backups/')
        logger.warning('-' * 60)

    # 校验 BinData 目录存在
    bindata_dir = Path(args.bindata)
    if not bindata_dir.exists():
        logger.error(f'BinData 目录不存在: {bindata_dir}')
        sys.exit(1)

    run_import(
        db_path=args.db,
        bindata_dir=bindata_dir,
        logger=logger,
        dry_run=args.dry_run,
        skip_backup=args.skip_backup,
        dex_only=args.dex_only,
        skip_skills=args.skip_skills,
    )

    logger.info('=' * 60)


if __name__ == '__main__':
    main()
