#!/usr/bin/env python3
"""从 v37 schema SQLite 数据库导出为 JSON 数据包格式（schema 7.0），支持增量导出。

将 loy_showdown.sqlite（v37 ID 策略重构后的 schema）中的
pet_forms / pet_form_manual_overrides / traits / skills / pet_form_skills
五张表导出为 Loy Pack Editor 兼容的 JSON 数据包
（manifest / pets/{pokedex_no}.json 分片 / skills / type_chart）。

## ADR-003（2026-08-08）：schema 7.0 精灵分片

宠物数据从单一聚合 pets.json（~6.2MB）拆分为每精灵一个分片文件
pets/{pokedex_no}.json（~14-100KB），使增量更新粒度精确到精灵级：

- 单只精灵数据变更只重传其分片文件，而非整个 6.2MB 聚合文件
- 删除语义：分片文件即数据存在性的唯一来源，导出时清理陈旧的
  分片文件与残留的旧聚合 pets.json（客户端 stale 清理依据）
- schema 7.0 不再输出 pets.json 聚合文件；manifest.files 数组
  由 build_file_manifest 扫描全部分片生成（含子目录）
- 客户端导入器（packet_importer.dart）合并解析所有分片

## v37 ID 策略重构变更（相比 v36）

本脚本针对 v37 schema 数据库，核心适配点：

### pet_forms 表
- 移除自增 id 主键，改为复合键 {pokedex_no, pet_name, form_name}
- 新增 form_uid（TEXT NOT NULL UNIQUE, SHA-256 前 16 位）作跨表外键引用目标
- 新增 evolves_from_uid（TEXT）替代旧 evolves_from_id（INT）
- 新增 game_pet_id（INT）—— 游戏内精灵级 ID，导出为 game_base_conf_id
- 特性字段（trait_name/trait_description/trait_id/trait_icon_id）迁出到 traits 表，
  本表仅保留 trait_uid 外键引用

### skills 表
- PK 从自增 id 改为 game_skill_id（INT）
- 新增 skill_uid（TEXT NOT NULL UNIQUE）作外键引用目标
- 导出时 id = game_skill_id，同时显式输出 game_skill_id 字段

### traits 表（新建）
- trait_id（INT PK）/ trait_uid（TEXT UNIQUE）/ trait_name / description / icon_id
- pet_forms 通过 trait_uid LEFT JOIN 获取特性完整数据

### pet_form_manual_overrides 表
- 1:1 关联 pet_forms（通过 form_uid 外键）
- 存储 pak-public-kit 不提供的手工字段：bwiki_link / evolve_level / evolve_condition / pet_type / is_used
- 导出范围：INNER JOIN 此表 WHERE is_used=1
- 注（2026-09-13）：evolve_level / evolve_condition 已不作权威源（改由 pet_evolution_chain
  表承接），本脚本不再从本表导出这两字段

### pet_form_skills 表
- pet_form_uid（TEXT FK → pet_forms.form_uid）替代旧 pet_form_id（INT）
- skill_uid（TEXT FK → skills.skill_uid）替代旧 skill_id（INT）
- 导出时通过 skill_uid → game_skill_id 映射查找，输出 skill_id = game_skill_id

### game_pet_id_maps / game_skill_id_maps 表
- local_pet_form_uid / local_skill_uid 替代旧 local_*_id（INT）
- 本脚本不导出映射表（导入器从 pets.json/skills.json 重建）

## 导出逻辑要点

1. 形态查询：pet_forms INNER JOIN pet_form_manual_overrides (is_used=1)
   LEFT JOIN traits ON trait_uid，ORDER BY pokedex_no, evolution_stage, form_uid
2. packet_form_id 分配：全局唯一递增序号(1..N)，跨所有宠物
   （DB 的 packet_form_id 列可能为 NULL，导出时统一重新分配）
3. evolves_from_id 映射：DB 的 evolves_from_uid (TEXT) → form_uid→packet_form_id
   映射表 → packet_form_id (INT)；目标不在导出范围则置空并警告
4. 技能查询：FROM skills ORDER BY game_skill_id；id = game_skill_id
5. 形态-技能关联：pet_form_skills.pet_form_uid → skill_uid → game_skill_id 映射
6. 单事务读取：纯读取，不修改数据库
7. 增量导出：SHA-256 哈希比对，仅重写变化的文件
8. 属性克制表：STANDARD_TYPE_CHART 常量（18 属性）
9. 资源清单(assets)：扫描 assets/ 目录
10. pack_version：默认 2.0.0（标志 uid 化断代）

## 安全要求
- 三字段红线（pokedex_no/pet_name/form_name）保持原值不修改
- 单事务读取，不修改数据库
- 备份机制不需要（纯读取）

## Diff 应用（数据编辑器集成，阶段 10b）

导出前自动扫描 `tools/diff_history/` 目录下所有 `status=applied` 的 diff JSON 文件，
将其中的记录级变更（INSERT/DELETE）应用到 DB：

- **op=modify**：已在 Flutter 编辑器中即时写入 DB，此处跳过（仅计数）
- **op=add**：INSERT 到对应表（pet_forms / skills / pet_form_skills）
  - 自动计算 form_uid / skill_uid（SHA-256 复合键哈希，与 Dart 端一致）
  - 幂等性：记录已存在则跳过
- **op=delete**：DELETE 对应记录
  - 幂等性：记录不存在则跳过
- 每个 diff 文件独立事务，异常自动回滚
- 应用成功后 diff 状态从 applied 更新为 archived（避免重复应用）

可通过 `--no-apply-diffs` 跳过 diff 应用（仅导出当前 DB 状态）。

用法：
  python tools/export_db_to_packet_v37.py [--db PATH] [--out DIR] [--incremental] [--force]
    [--apply-diffs | --no-apply-diffs] [--diff-dir DIR] [--sync-to-server]

  --db PATH        数据库路径（默认 .dev_data/loy_showdown.sqlite）
  --out DIR        输出目录（默认 ../loy_pack_workspace/active_pack）
  --incremental    增量导出：仅重写内容变化的文件（默认启用）
  --force          强制全量导出：忽略缓存状态，重写所有文件
  --apply-diffs    导出前应用 status=applied 的 diff 文件到 DB（默认启用）
  --no-apply-diffs 跳过 diff 应用（仅导出当前 DB 状态）
  --diff-dir DIR   diff 历史目录（默认 tools/diff_history）
  --sync-to-server 导出完成后自动调用 sync_to_server.py 上传到服务端
  --jwt TOKEN      JWT token（--sync-to-server 时必填）
  --server-url URL 服务端地址（--sync-to-server 时使用）
  --rollout N      灰度百分比 0-100（--sync-to-server 时使用，默认 100）
  --no-activate    上传后不激活新版本（--sync-to-server 时使用）

输出文件：
  - manifest.json    数据包元信息（schema_version=7.0, pack_version 默认 2.0.0）
  - pets/{pokedex_no}.json  精灵+形态分片（每精灵一个文件，按 pokedex_no 命名）
  - skills.json      全局技能池（id=game_skill_id）
  - type_chart.json  标准 18 属性克制表
  - .export_state.json  增量导出状态（记录各文件哈希、assets 哈希和 DB 修改时间）

注意：
  - 三字段红线（pokedex_no / pet_name / form_name）保持原值不修改
  - 技能 id = game_skill_id（v37 起 game_skill_id 作 PK，跨数据包版本稳定）
  - 形态 id 使用全局唯一 ID（跨所有宠物从 1 递增），便于 evolves_from_id 引用
  - evolves_from_id 重映射为 packet 全局形态 ID（DB 中为 evolves_from_uid TEXT）
  - 属性克制表使用洛克王国 18 属性（与 damage_core 的 fullTypeChart 一致）
  - learn_method 取值：base/level_up（基础）/stone/skill_stone（技能石）/bloodline（血脉）/legend（传说）
  - schema 6.0：图片资源不打包进 ZIP，留在 assets/ 目录由 COS 上传脚本处理
    manifest.json 中的 assets 数组仅记录资源清单（path/sha256/size），客户端按需从 COS 拉取
"""

import argparse
import hashlib
import json
import sqlite3
import sys
from datetime import datetime, timezone
from pathlib import Path

# ── 洛克王国 18 属性克制表（与 damage_core 的 full_type_chart 完全一致）──
# 权威来源：core/damage-core/src/type_chart.rs::full_type_chart（唯一真相源，L1-018）。
# ⚠️ 旧注释曾指向 packages/damage_core/lib/src/type_chart.dart（Flutter 参考端）——
#    参考端已冻结，且 CORR-BATTLE-070（2026-11-14 用户拍板）证实其中
#    「机械→机械」「幻→光」两格是错的，禁止再以参考端为基准。
# 漂移守卫：core/boundary-common/src/parse.rs::test_web_type_chart_json_matches_engine
#   逐格对拍 assets/seed_data/type_chart.json（本常量导出→sync→该 JSON）。
# 格式: {攻击属性: {被攻击属性: 倍率}}（仅记录非 1.0 的条目）
# 18 属性：normal/grass/fire/water/light/ground/ice/dragon/electric/poison/bug/
#          fighting/flying/cute/ghost/dark/machine/phantom
STANDARD_TYPE_CHART = {
    # 普通：被幽灵/地/机械抵抗
    "normal": {"ghost": 0.5, "ground": 0.5, "machine": 0.5},
    # 草：克制水/光/地，被火/龙/毒/虫/翼/机械抵抗
    "grass": {"water": 2.0, "light": 2.0, "ground": 2.0, "fire": 0.5, "dragon": 0.5,
              "poison": 0.5, "bug": 0.5, "flying": 0.5, "machine": 0.5},
    # 火：克制草/冰/虫/机械，被水/地/龙抵抗
    "fire": {"grass": 2.0, "ice": 2.0, "bug": 2.0, "machine": 2.0,
             "water": 0.5, "dragon": 0.5, "ground": 0.5},
    # 水：克制火/地/机械，被草/冰/龙抵抗
    "water": {"fire": 2.0, "ground": 2.0, "machine": 2.0,
              "grass": 0.5, "ice": 0.5, "dragon": 0.5},
    # 光：克制恶/幽，被草/冰抵抗（无 fire 条目 = 普通 1.0，与引擎 type_chart.rs
    # test_light_against_fire_is_normal 锚定一致，e2e14e44f 用户裁定基准）
    "light": {"dark": 2.0, "ghost": 2.0, "grass": 0.5, "ice": 0.5},
    # 地：克制火/冰/电/毒，被草/武抵抗
    "ground": {"fire": 2.0, "ice": 2.0, "electric": 2.0, "poison": 2.0,
               "grass": 0.5, "fighting": 0.5},
    # 冰：克制草/地/龙/翼，被火/冰/机械抵抗
    "ice": {"grass": 2.0, "ground": 2.0, "dragon": 2.0, "flying": 2.0,
            "fire": 0.5, "ice": 0.5, "machine": 0.5},
    # 龙：克制龙，被机械抵抗
    "dragon": {"dragon": 2.0, "machine": 0.5},
    # 电：克制水/翼，被草/地/龙/电抵抗
    "electric": {"water": 2.0, "flying": 2.0,
                 "grass": 0.5, "ground": 0.5, "dragon": 0.5, "electric": 0.5},
    # 毒：克制草/萌，被地/毒/机械/幽抵抗
    "poison": {"grass": 2.0, "cute": 2.0,
               "ground": 0.5, "poison": 0.5, "machine": 0.5, "ghost": 0.5},
    # 虫：克制草/幻/恶，被火/毒/翼/幽/机械/萌/武抵抗
    "bug": {"grass": 2.0, "phantom": 2.0, "dark": 2.0,
            "fire": 0.5, "poison": 0.5, "flying": 0.5, "ghost": 0.5,
            "machine": 0.5, "cute": 0.5, "fighting": 0.5},
    # 武：克制普通/地/冰/恶/机械，被毒/虫/翼/萌/幽/幻抵抗
    "fighting": {"normal": 2.0, "ground": 2.0, "ice": 2.0, "dark": 2.0, "machine": 2.0,
                 "poison": 0.5, "bug": 0.5, "flying": 0.5, "cute": 0.5,
                 "ghost": 0.5, "phantom": 0.5},
    # 翼：克制草/虫/武，被龙/电/机械/地抵抗
    "flying": {"grass": 2.0, "bug": 2.0, "fighting": 2.0,
               "dragon": 0.5, "electric": 0.5, "machine": 0.5, "ground": 0.5},
    # 萌：克制龙/武/恶，被火/毒/机械抵抗
    "cute": {"dragon": 2.0, "fighting": 2.0, "dark": 2.0,
             "fire": 0.5, "poison": 0.5, "machine": 0.5},
    # 幽：克制光/幻/幽，被普通/恶抵抗
    "ghost": {"light": 2.0, "phantom": 2.0, "ghost": 2.0,
              "normal": 0.5, "dark": 0.5},
    # 恶：克制毒/萌/幽，被光/武/恶抵抗
    "dark": {"poison": 2.0, "cute": 2.0, "ghost": 2.0,
             "light": 0.5, "fighting": 0.5, "dark": 0.5},
    # 机械：克制地/冰/萌，被火/水/电/机械抵抗（CORR-BATTLE-070：机械打机械 = 0.5）
    "machine": {"ground": 2.0, "ice": 2.0, "cute": 2.0,
                "fire": 0.5, "water": 0.5, "electric": 0.5, "machine": 0.5},
    # 幻：克制毒/武，被光/机械/幻抵抗（CORR-BATTLE-070：幻打光 = 0.5，不是 2.0）
    "phantom": {"poison": 2.0, "fighting": 2.0,
                "light": 0.5, "machine": 0.5, "phantom": 0.5},
}



# ── 数据规范化函数（2026-07-20 修复）──
# 以下两个函数修复导出数据与客户端代码期望值不匹配的问题。
# 根因：数据库中存储的是 pak-public-kit 原始数据值，但客户端 Dart 代码
# 期望标准化的英文枚举值。导出脚本作为"数据→JSON"的转换层，应在此处统一规范化。


def _normalize_form_type(form_type, form_name):
    """规范化 form_type 字段。

    2026-07-20 修复：发现数据库中 24 个首领形态的 form_type 被错误标记为
    'variant'，而 form_name 为'首领形态'。客户端 _buildPet 通过
    `formType.endsWith('leader')` 判断首领形态，'variant' 不会匹配，
    导致这些首领形态被错误归入 normalForms，参与速度线排行时
    calculatePetStats 因种族值=0 抛 ArgumentError('种族值必须大于 0')。

    规则：
    - form_name 含'首领'且 form_type 不是 'leader'/'variant_leader' 时，
      修正为 'leader'（从而归入 leaderForms，不参与速度线排行）
    - 其他情况保持原值（default/variant/leader/variant_leader）
    - form_type 为空时默认为 'default'
    """
    if not form_type:
        return "default"
    if form_name and "首领" in form_name:
        if form_type.endswith("leader"):
            return form_type
        return "leader"
    return form_type


def _normalize_learn_method(method):
    """规范化 learn_method 字段为客户端期望的标准值。

    2026-07-20 修复：数据库 pet_form_skills.learn_method 存储的是
    pak-public-kit 原始值（level/machine/blood），但客户端 _formRowToModel
    的 switch case 期望标准值（level_up/skill_stone/bloodline）。
    导致所有 21466 条技能关联落入 default 分支被忽略，技能池显示为空。

    映射关系（pak-public-kit 原始值 → 客户端标准值）：
    - 'level'   → 'level_up'   （升级习得的基础技能）
    - 'machine' → 'skill_stone'（学习装置/技能机，即技能石技能）
    - 'blood'   → 'bloodline'  （血脉技能）
    """
    if not method:
        return "level_up"
    mapping = {
        "level": "level_up",
        "machine": "skill_stone",
        "blood": "bloodline",
        "base": "base",
        "level_up": "level_up",
        "skill_stone": "skill_stone",
        "stone": "stone",
        "bloodline": "bloodline",
        "legend": "legend",
    }
    return mapping.get(method, method)


def export_skills(conn):
    """导出技能表（v37 schema）。

    v37 变更（相比 v36）：
    - PK 从自增 id 改为 game_skill_id（INT）
    - 新增 skill_uid（TEXT NOT NULL UNIQUE）作外键引用目标
    - 移除自增 id 列

    导出格式：
    - id = game_skill_id（作 packet skill id，导入器 skillIdMap 的 key）
    - game_skill_id = game_skill_id（v37 新增显式字段，供 game_skill_id_maps 重建）
    - 其余字段与 v36 保持一致（标志位、威力、巧变等）

    v37 schema 保证所有列存在（NOT NULL + 默认值），无需列存在检测。

    2026-07-20 修复：过滤 usage='passive' 的特性数据。
    数据库 skills 表中混入了 115 个 usage='passive' 的特性数据（如"GM被动"、
    "光之精灵"、"勇敢"等），这些不是技能而是特性，不应出现在技能图鉴中。
    导出时通过 WHERE COALESCE(usage, 'active') != 'passive' 过滤掉。
    客户端 LightweightPacketImporter 导入时，pet_form_skills 中引用这些
    被过滤技能的关联会因 skillMap 中找不到对应 skill_uid 而被自动跳过。
    """
    cur = conn.execute("""
        SELECT game_skill_id, skill_uid, name, type, category, usage,
               cost_base, cost_turn_reduction, power_type, power_value,
               power_description, defense_damage_reduction, counter_type,
               counter_damage_multiplier, counter_power_bonus,
               counter_hit_multiplier, counter_hit_override, max_hits,
               priority, description, has_effects, transmission, has_burst,
               is_combo, is_interrupt, is_charge_skill, is_swift, is_common,
               qiao_bian_scope, self_cooldown
        FROM skills
        WHERE COALESCE(usage, 'active') != 'passive'
        ORDER BY game_skill_id
    """)
    skills = []
    for row in cur.fetchall():
        skill = {
            # v37：id = game_skill_id（作 packet 内部技能 ID，导入器以此为 key）
            "id": row["game_skill_id"],
            # v37 新增：显式输出 game_skill_id，供 game_skill_id_maps 重建
            "game_skill_id": row["game_skill_id"],
            # 2026-08-25 新增：输出 skill_uid（16 位哈希外键），供 skill_effects.json
            # 跨端关联（Flutter skills.skill_uid / Web skillCatalog.skillUid 契约对齐）
            "skill_uid": row["skill_uid"],
            "name": row["name"],
            "type": row["type"],
            "category": row["category"],
            "usage": row["usage"] or "active",
            "cost": {
                "base": row["cost_base"],
                "turn_reduction": row["cost_turn_reduction"] or 0,
            },
            "power": None,
            "priority": row["priority"] or 0,
            "description": row["description"] or "",
            "max_hits": row["max_hits"],
            # 标志位（v37 schema 保证列存在，NOT NULL + 默认值）
            "counter_type": row["counter_type"],
            "counter_damage_multiplier": row["counter_damage_multiplier"],
            "counter_power_bonus": row["counter_power_bonus"],
            "counter_hit_multiplier": row["counter_hit_multiplier"],
            "counter_hit_override": row["counter_hit_override"],
            "defense_damage_reduction": row["defense_damage_reduction"],
            # has_effects 列名 → has_additional_effects 输出名（与导入器一致）
            "has_additional_effects": bool(row["has_effects"]),
            "transmission": row["transmission"],
            "has_burst": bool(row["has_burst"]),
            "is_combo": bool(row["is_combo"]),
            "is_interrupt": bool(row["is_interrupt"]),
            "is_charge_skill": bool(row["is_charge_skill"]),
            # 2026-09-21 新增：is_swift（迅捷技能；主动换人入场时自动释放首个可用迅捷技能）。
            # 语义真源 = 官方描述文本术语 desc_id=1005（见 tools/backfill_skill_mechanic_flags.py）。
            "is_swift": bool(row["is_swift"]),
            "is_common": bool(row["is_common"]),
            # 2026-09-25 新增：技能自带冷却（面板回合数；0 = 无）。
            # 数据源 = 自建列 skills.self_cooldown（官方 SKILL_CONF.cd_round 存在但大体未填，
            # 且口径为「文本 + 1」，见 tools/backfill_skill_self_cooldown.py 头注）。
            # 消费方：Web `skillCatalog` → `teamToWasm` / `teamToServerSpec` → WASM/FFI/服务端引擎。
            "self_cooldown": row["self_cooldown"] or 0,
        }
        # qiao_bian_scope：DB 存储 JSON 字符串，导出为 JSON 对象（null 不导出）
        if row["qiao_bian_scope"]:
            skill["qiao_bian_scope"] = json.loads(row["qiao_bian_scope"])
        # 威力对象：power_type 非 null 时输出（null = 防御/状态技能无威力）
        if row["power_type"] is not None:
            skill["power"] = {
                "type": row["power_type"],
                "value": row["power_value"],
                "description": row["power_description"],
            }
        skills.append(skill)
    return skills


# ── 结构化效果条目导出（2026-08-25 新增，对齐 Flutter v51 skill_effects / trait_effects）──
# 背景：Flutter SQLite 有 skill_effects（18 行）/ trait_effects（32 行）结构化效果条目
# （effect_label + effect_text + effect_types），但种子 JSON 一直未导出（JsonSkillSource
# allSkillEffects 注释 [TODO] 同源根因），Web 新架构技能/特性详情只能展示整段 description。
# 本方案输出独立 skill_effects.json / trait_effects.json（用户决策：不内嵌 skills.json/pets.json），
# 由 build_file_manifest 的 rglob 自动纳入 manifest.files，经 sync_seed_data.py 同步到
# assets/seed_data/ 后供 Web seedDataSource 直读。

# effect_types 在 DB 中为 JSON 数组字符串（如 '["counter"]'），安全解析为列表
def _parse_effect_types(raw):
    if not raw:
        return []
    try:
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, list) else []
    except (json.JSONDecodeError, TypeError):
        return []


def export_skill_effects(conn):
    """导出技能结构化效果条目（skill_effects.json）。

    查询：skill_effects LEFT JOIN skills 定位孤儿行（警告不中断）；
    过滤 usage='passive'（与 export_skills 主导出一致，115 条特性数据不进技能文件）。
    输出：[{skill_uid, index, label, text, types}]，按 skill_uid + effect_index 排序。
    """
    cur = conn.execute("""
        SELECT se.skill_uid, se.effect_index, se.effect_label,
               se.effect_text, se.effect_types,
               s.usage
        FROM skill_effects se
        LEFT JOIN skills s ON s.skill_uid = se.skill_uid
        ORDER BY se.skill_uid, se.effect_index
    """)
    rows = cur.fetchall()
    exported = []
    orphan = 0
    for r in rows:
        usage = r["usage"]
        if usage is None:
            # skill_uid 在 skills 表中不存在（孤儿行），跳过并统计
            orphan += 1
            continue
        if usage == "passive":
            # 特性数据混入 skills 表（与 export_skills 过滤一致），不导出其效果
            continue
        exported.append({
            "skill_uid": r["skill_uid"],
            "index": r["effect_index"],
            "label": r["effect_label"] or "",
            "text": r["effect_text"],
            "types": _parse_effect_types(r["effect_types"]),
        })
    if orphan:
        print(f"  警告：skill_effects 存在 {orphan} 条孤儿行（skill_uid 不在 skills 表，已跳过）",
              file=sys.stderr)
    return exported


def export_trait_effects(conn):
    """导出特性结构化效果条目（trait_effects.json）。

    查询：trait_effects LEFT JOIN traits 定位孤儿行（警告不中断）。
    输出：[{trait_uid, index, label, text, types}]，按 trait_uid + effect_index 排序。
    """
    cur = conn.execute("""
        SELECT te.trait_uid, te.effect_index, te.effect_label,
               te.effect_text, te.effect_types,
               t.trait_name
        FROM trait_effects te
        LEFT JOIN traits t ON t.trait_uid = te.trait_uid
        ORDER BY te.trait_uid, te.effect_index
    """)
    rows = cur.fetchall()
    exported = []
    orphan = 0
    for r in rows:
        if r["trait_name"] is None:
            # trait_uid 在 traits 表中不存在（孤儿行），跳过并统计
            orphan += 1
            continue
        exported.append({
            "trait_uid": r["trait_uid"],
            "index": r["effect_index"],
            "label": r["effect_label"] or "",
            "text": r["effect_text"],
            "types": _parse_effect_types(r["effect_types"]),
        })
    if orphan:
        print(f"  警告：trait_effects 存在 {orphan} 条孤儿行（trait_uid 不在 traits 表，已跳过）",
              file=sys.stderr)
    return exported


def export_pets(conn):
    """导出精灵+形态列表（v37 schema，按 pokedex_no 分组）。

    v37 核心变更（相比 v36）：
    - 形态查询：pet_forms INNER JOIN pet_form_manual_overrides (is_used=1)
      LEFT JOIN traits ON pet_forms.trait_uid = traits.trait_uid
      （v36 仅查 pet_forms WHERE is_used=1，v37 is_used 迁移到 manual_overrides 表）
    - packet_form_id 分配：全局唯一递增序号(1..N)
      （DB 的 packet_form_id 列可能为 NULL，导出时统一重新分配）
    - evolves_from_id 映射：DB evolves_from_uid (TEXT) → form_uid→packet_form_id
      映射表 → packet_form_id (INT)
    - 特性数据：LEFT JOIN traits 获取 trait_id/trait_name/description/icon_id
      （v36 直接从 pet_forms 读取 trait_name/trait_description）
    - 手工字段（bwiki_link）：来自 manual_overrides（v36 直接从 pet_forms 读取）
    - 进化链（2026-09-13）：来自 pet_evolution_chain 表（唯一权威源），按 form_uid
      输出为 `evolution_chain` 数组；原顶层 evolve_level/evolve_condition 两字段已移除
    - game_base_conf_id：来自 pet_forms.game_pet_id（v37 新增字段）
    - 技能关联：pet_form_skills.pet_form_uid → skill_uid → game_skill_id 映射
      （v36 直接用 pet_form_id → skill_id）

    查询排序：ORDER BY pokedex_no, evolution_stage, form_uid
    保证 packet_form_id 分配稳定（同一数据库多次导出结果一致）。
    """
    # ── 第一阶段：查询所有待导出形态 ──
    # INNER JOIN manual_overrides：仅导出 is_used=1 的形态（v35 起的过滤逻辑）
    # LEFT JOIN traits：获取特性完整数据（v37 特性迁出到独立表），uid 优先 + 按名去重兜底
    # 别名说明：pf.description 与 t.description 同名，需别名避免 Row 访问冲突
    cur = conn.execute("""
        SELECT
            pf.form_uid, pf.packet_form_id AS db_packet_form_id,
            pf.semantic_form_id, pf.pokedex_no, pf.pet_name, pf.form_name,
            pf.form_type, pf.primary_type, pf.secondary_type, pf.family_id,
            pf.description, pf.evolution_stage, pf.evolves_from_uid,
            pf.hp, pf.attack, pf.magic_attack, pf.defense,
            pf.magic_defense, pf.speed, pf.trait_uid,
            pf.obtainable, pf.has_shiny,
            pf.is_primary_form,
            pf.sprite_url, pf.shiny_sprite_url, pf.icon_url,
            pf.height_min, pf.height_max, pf.weight_min, pf.weight_max,
            pf.star_value, pf.review_price, pf.stat_total,
            pf.gender_ratio, pf.egg_group, pf.talent_list, pf.topic_list,
            pf.game_pet_id, pf.game_form_id,
            mo.bwiki_link,
            mo.pet_type, mo.is_used,
            COALESCE(t.trait_id, tn.trait_id) AS trait_id,
            COALESCE(t.trait_name, tn.trait_name) AS trait_name,
            COALESCE(t.description, tn.description) AS trait_description,
            COALESCE(t.icon_id, tn.icon_id) AS trait_icon_id,
            COALESCE(t.is_effect_container, tn.is_effect_container, 0) AS trait_is_effect_container,
            -- canonical trait_uid：trait_effects 表的关联键（traits.trait_uid 口径）。
            -- 别名带 _canonical 前缀，避免与上面 pf.trait_uid（形态侧 uid）在 Row 中重名冲突。
            COALESCE(t.trait_uid, tn.trait_uid) AS trait_canonical_uid
        FROM pet_forms pf
        INNER JOIN pet_form_manual_overrides mo ON pf.form_uid = mo.form_uid
        -- 特性匹配：uid 优先（t），按名去重兜底（tp/tn）。
        -- 背景：pet_forms.trait_uid 与 traits.trait_uid 为两套 uid 空间，620 个导出形态中
        -- 113 个形态的 trait_uid 在 traits 中无对应行（含全部容器特性形态，如「契约的形状」
        -- 「稀兽花宝」），仅靠 uid JOIN 会让这些形态的 trait 对象整体为 null
        -- ——特性正文与 is_effect_container 都无法下发（L1-019 数据口径债）。
        -- 兜底按 trait_name 匹配；traits.trait_name 存在 4 组重名（刺肤/安可/拉拉队长/虫群鼓舞），
        -- 故用 MIN(trait_id) 去重子查询，保证每个形态最多命中 1 行（不产生行膨胀）。
        LEFT JOIN traits t ON pf.trait_uid = t.trait_uid
        LEFT JOIN (
            SELECT trait_name, MIN(trait_id) AS picked_trait_id
            FROM traits
            WHERE trait_name IS NOT NULL AND trait_name != ''
            GROUP BY trait_name
        ) tp ON tp.trait_name = pf.trait_name
        LEFT JOIN traits tn ON tn.trait_id = tp.picked_trait_id
        ORDER BY pf.pokedex_no, pf.evolution_stage, pf.form_uid
    """)
    all_rows = cur.fetchall()

    # ── 导出面拆分（2026-11-24）──
    # is_used=0 的形态（PVE 入口，如 conf 4074/4076「首领形态」；26 个是 50xx 真形态的
    # 镜像、伊里斯为纯 PVE NPC）**不进包**，但仍参与 packet_form_id 分配：
    # 否则移除一个形态会让其后所有形态 id 平移，已保存的槽位/深链 formId 会静默指向
    # 别的形态（数据兼容红线）。下游（族系名/闸/成包）一律只按 export_rows 计算。
    all_form_rows = all_rows
    all_rows = [r for r in all_rows if r['is_used'] == 1]
    exported_uids = {r['form_uid'] for r in all_rows}

    # ── DBT-DATA-059 导出闸（2026-10-29，2026-11-22 收窄）──
    # 管道曾产生两类静默坏数据：①跨图鉴号新进化线 evolves_from 断链；
    # ②新变体 family_id 被写成无关家族。导出时硬校验，防止坏数据进包。
    # 2026-11-22：闸只拦「同图鉴号存在更低 stage 基础形态、却未挂父」的可挂未挂；
    # 4 阶强化形态（钻石蜗 5001 / 蹦蹦果 5004 / 棋契陛下 5040-5042 等）在 pak 的
    # PET_EVOLUTION_CONF 里 pet_evolution_id 为空（官方配置即无前置），不属断链，
    # 放行避免整条导出链被这批图鉴补齐永久卡死（登记 DBT-DATA-*）。
    _base_by_pno: dict[int, list] = {}
    for r in all_rows:
        if not r['form_name']:
            _base_by_pno.setdefault(r['pokedex_no'], []).append(r)
    _chain_bad = [
        (r['pet_name'], r['form_name'])
        for r in all_rows
        if r['form_type'] != 'leader' and (r['evolution_stage'] or 1) >= 2
        and not r['evolves_from_uid']
        and any(
            (b['evolution_stage'] or 1) < (r['evolution_stage'] or 1)
            for b in _base_by_pno.get(r['pokedex_no'], [])
            if b['form_uid'] != r['form_uid']
        )
    ]
    if _chain_bad:
        raise SystemExit(
            f'导出中止（DBT-DATA-059 闸）：{len(_chain_bad)} 个 stage>=2 非 leader '
            f'形态缺 evolves_from_uid（进化链断链）: {_chain_bad[:8]}'
        )
    _fam_by_species = {}
    for r in all_rows:
        _fam_by_species.setdefault(r['pokedex_no'], []).append(r)
    _fam_bad = []
    for _pno, _forms in _fam_by_species.items():
        _defaults = [f for f in _forms if not f['form_name']]
        if not _defaults:
            continue
        _ref = _defaults[0]['family_id']
        if not _ref:
            continue
        for f in _forms:
            if f['family_id'] and f['family_id'] != _ref:
                _fam_bad.append((f['pet_name'], f['form_name'], f['family_id'], _ref))
    if _fam_bad:
        raise SystemExit(
            f'导出中止（DBT-DATA-059 闸）：{len(_fam_bad)} 个形态 family_id '
            f'与同物种 default 形态分裂: {_fam_bad[:8]}'
        )
    _no_trait = [
        r['pet_name'] for r in all_rows
        if not (r['trait_name'] or '').strip()
    ]
    if _no_trait:
        print(
            f'[WARN] DBT-DATA-059 提示: {len(_no_trait)} 个形态无特性名'
            f'（新精灵 BWIKI 未收录特性或写入缺陷）: {_no_trait[:12]}'
        )

    # ── 构建 skill_uid → game_skill_id 映射表 ──
    # pet_form_skills 通过 skill_uid 关联 skills 表，
    # 但数据包 JSON 的 skill_id 字段需要 game_skill_id（int），
    # 需通过此映射查找。
    skill_cur = conn.execute("SELECT skill_uid, game_skill_id FROM skills")
    skill_uid_to_game_id = {
        r["skill_uid"]: r["game_skill_id"] for r in skill_cur.fetchall()
    }

    # ── 构建 form_uid → 进化链节点列表 映射（pet_evolution_chain，唯一权威源）──
    # 2026-09-13：进化链改由 pet_evolution_chain 表按 form_uid（该形态自身所在页）
    # 导出为 `evolution_chain` 数组，替代原顶层 evolve_level/evolve_condition 两字段。
    # 一次性全表读取后按 form_uid 分组（避免逐形态查询）。
    # 表不存在时（旧库未跑新管线）降级为空映射，evolution_chain 输出空数组，不中断导出。
    evolution_chain_map = {}
    try:
        chain_cur = conn.execute(
            "SELECT form_uid, branch, sort_order, roman, node_name, node_sub, "
            "is_current, is_lord, is_last, bwiki_link, avatar_url, "
            "shiny_avatar_url, "
            "evolve_level, evolve_condition, conn_type "
            "FROM pet_evolution_chain "
            "ORDER BY form_uid, branch, sort_order"
        )
        for r in chain_cur.fetchall():
            evolution_chain_map.setdefault(r["form_uid"], []).append({
                "branch": r["branch"],
                "sort_order": r["sort_order"],
                "roman": r["roman"] or "",
                "node_name": r["node_name"] or "",
                "node_sub": r["node_sub"] or "",
                "is_current": bool(r["is_current"]),
                "is_lord": bool(r["is_lord"]),
                "is_last": bool(r["is_last"]),
                "bwiki_link": r["bwiki_link"] or "",
                "avatar_url": r["avatar_url"] or "",
                # 节点异色小头像（2026-10-29 补抓；旧库列缺失时降级空串）
                "shiny_avatar_url": (r["shiny_avatar_url"]
                                     if "shiny_avatar_url" in r.keys() else "") or "",
                # 入向进化条件（相对上一形态）；首领化为空等级 + 「通过…首领化」文本
                "evolve_level": r["evolve_level"] or "",
                "evolve_condition": r["evolve_condition"] or "",
                "conn_type": r["conn_type"] or "",
            })
    except sqlite3.OperationalError as e:
        if "no such table" in str(e).lower():
            print("警告：pet_evolution_chain 表不存在，evolution_chain 将输出空数组"
                  "（请先跑 update_bwiki_data.py confirm 生成该表）", file=sys.stderr)
        else:
            raise

    # ── 第一遍：分配 packet_form_id（全局唯一递增序号 1..N）──
    # v37 DB 的 packet_form_id 列可能为 NULL（未导入过 v37 数据包），
    # 导出时统一重新分配，保证全局唯一性和稳定排序。
    # 关键：按 **all_form_rows（含 is_used=0）** 分配（2026-11-24），让被排除的 PVE 行
    # 仍占住自己的序号 ⇒ 隐藏/恢复某形态不会让其余形态 id 平移（槽位/深链兼容）。
    # 映射：form_uid → packet_form_id（用于 evolves_from_uid → packet_form_id 查找）
    form_uid_to_packet_id = {}
    global_form_counter = 1
    for row in all_form_rows:
        form_uid_to_packet_id[row["form_uid"]] = global_form_counter
        global_form_counter += 1

    # ── 第二遍：按 pokedex_no 分组构建 pet 列表 ──
    pets_map = {}  # pokedex_no → pet dict

    for row in all_rows:
        pokedex_no = row["pokedex_no"]

        if pokedex_no not in pets_map:
            # 族系展示名 = **主形态**的 pet_name（与客户端 petCatalog.mainForm 同口径）：
            # ①is_primary_form=1 → ②form_type='default' 且 form_name 为空 → ③首行兜底。
            # 禁止按「第一个 form_type='default' 的行」取（2026-11-24 事故）：11-22 导入把
            # 「首领形态」行写成 form_type='default'（form_name='首领形态'，如 conf 4074/4076），
            # 且 stage 早于真实默认形态，导致 24 个族系被改名成首领名（岚鸟→霜翼领主、
            # 白金独角兽→伊里斯…），并连带立绘映射键落空。DB 侧已把该批行纠正为 leader，
            # 此规则再加一道防线（form_name 非空的 default 不参与命名）。
            default_name = None
            for r in all_rows:
                if r["pokedex_no"] == pokedex_no and r["is_primary_form"]:
                    default_name = r["pet_name"]
                    break
            if default_name is None:
                for r in all_rows:
                    if (
                        r["pokedex_no"] == pokedex_no
                        and r["form_type"] == "default"
                        and not (r["form_name"] or "")
                    ):
                        default_name = r["pet_name"]
                        break
            if default_name is None:
                default_name = row["pet_name"]
            # v37：不再输出 pet_type（已迁移到 manual_overrides，导入器不读取此字段）
            pets_map[pokedex_no] = {
                "id": pokedex_no,
                "name": default_name,
                "family_id": row["family_id"],
                "forms": [],
            }

        # 全局形态 ID（跨所有宠物唯一，用于 evolves_from_id 引用）
        packet_form_id = form_uid_to_packet_id[row["form_uid"]]

        # 查询该形态的技能列表
        # v37：pet_form_skills 通过 pet_form_uid / skill_uid 关联（TEXT），
        # 需通过 skill_uid_to_game_id 映射转换为 game_skill_id 输出
        skill_cur = conn.execute(
            "SELECT skill_uid, learn_method, learn_level "
            "FROM pet_form_skills WHERE pet_form_uid = ? "
            "ORDER BY learn_method, skill_uid",
            (row["form_uid"],),
        )
        skills = []
        for r in skill_cur.fetchall():
            game_skill_id = skill_uid_to_game_id.get(r["skill_uid"])
            if game_skill_id is None:
                # skill_uid 在 skills 表中不存在（数据不一致），跳过并警告
                print(f"警告：form_uid={row['form_uid']} 的 skill_uid={r['skill_uid']} "
                      f"不在 skills 表中，已跳过该技能关联", file=sys.stderr)
                continue
            skills.append({
                "skill_id": game_skill_id,
                # 标准化 learn_method（pak-public-kit 原始值 → 客户端标准值）
                # 见 _normalize_learn_method 文档注释
                "learn_method": _normalize_learn_method(r["learn_method"]),
                "learn_level": r["learn_level"],
            })

        # 进化来源映射：DB evolves_from_uid (TEXT) → packet_form_id (INT)
        # v37：evolves_from_uid 引用 pet_forms.form_uid（自引用），
        # 需通过 form_uid_to_packet_id 映射转换为 packet 内部形态 ID
        db_evolves_from_uid = row["evolves_from_uid"]
        packet_evolves_from = None
        if db_evolves_from_uid is not None:
            # 只有「同在本包」的父形态才可引用（is_used=0 的 PVE 行虽占 id，但不在包内，
            # 引用它会得到无法解析的 id ⇒ 按断链处理置空，2026-11-24）
            packet_evolves_from = (
                form_uid_to_packet_id.get(db_evolves_from_uid)
                if db_evolves_from_uid in exported_uids
                else None
            )
            if packet_evolves_from is None:
                # 目标形态可能被 is_used=0 过滤掉，或 form_uid 不存在
                print(f"警告：pokedex_no={pokedex_no} 的 evolves_from_uid="
                      f"{db_evolves_from_uid} 指向的形态不在导出范围内"
                      f"（可能 is_used=0 或 form_uid 不存在），已置空",
                      file=sys.stderr)

        form = {
            "id": packet_form_id,
            # 2026-08-25 新增：输出 pokedex_no（图鉴编号，三字段红线之一）。
            # family 层 id 已 = pokedex_no，此处补 form 层字段，对齐 Flutter
            # PetForm.pokedexNo 契约（Web types/pet.ts 的 PetForm.pokedexNo 曾为死字段）
            "pokedex_no": row["pokedex_no"],
            # ADR-023：显式输出 form_uid，供 JSON 数据源直读（替代运行时生成）
            "form_uid": row["form_uid"],
            # 形态层保留 pet_name（leader 形态为首领化名）
            "pet_name": row["pet_name"],
            "form_name": row["form_name"],
            # 标准化 form_type（修正首领形态被错误标记为 variant 的问题）
            # 见 _normalize_form_type 文档注释
            "form_type": _normalize_form_type(row["form_type"], row["form_name"]),
            "primary_type": row["primary_type"],
            "secondary_type": row["secondary_type"],
            "base_stats": {
                "hp": row["hp"],
                "attack": row["attack"],
                "magic_attack": row["magic_attack"],
                "defense": row["defense"],
                "magic_defense": row["magic_defense"],
                "speed": row["speed"],
            },
            "trait": None,
            # ADR-023：显式输出 trait_uid，供 JSON 数据源直读
            "trait_uid": row["trait_uid"],
            # 技能列表含学习方式（schema 2.0 起）
            "skills": skills,
            "evolution_stage": row["evolution_stage"],
            "evolves_from_id": packet_evolves_from,
            # 2026-09-13：进化链改由 pet_evolution_chain 表导出为 evolution_chain 数组
            # （唯一权威源，多分支全量，含每节点入向 evolve_level/evolve_condition 与
            # 小头像 avatar_url）；原顶层 evolve_level/evolve_condition 两字段已移除。
            "evolution_chain": evolution_chain_map.get(row["form_uid"], []),
            "description": row["description"] or "",
            # 资源字段
            "has_shiny": bool(row["has_shiny"]),
            "obtainable": bool(row["obtainable"]),
            # ADR-023：显式输出 is_primary_form，供 JSON 数据源直读
            "is_primary_form": bool(row["is_primary_form"]),
            "sprite_url": row["sprite_url"],
            "shiny_sprite_url": row["shiny_sprite_url"],
            "icon_url": row["icon_url"],
            # v37：bwiki_link 来自 manual_overrides（v36 在 pet_forms）
            "bwiki_link": row["bwiki_link"],
            # v37 新增：显式传递游戏 ID（来自 pet_forms.game_pet_id）
            # 导入器据此重建 game_pet_id_maps（game_base_conf_id → form_uid）
            "game_base_conf_id": row["game_pet_id"],
            # 身高体重（单位：身高厘米，体重克，可能为 null）
            "height_min": row["height_min"],
            "height_max": row["height_max"],
            "weight_min": row["weight_min"],
            "weight_max": row["weight_max"],
            # 备用字段（Bwiki 页面抓取，暂未用于 UI 显示，可能为 null）
            # talent_list/topic_list 在 DB 中存储为 JSON 字符串，导出为原始 string
            "star_value": row["star_value"],
            "review_price": row["review_price"],
            "stat_total": row["stat_total"],
            "gender_ratio": row["gender_ratio"],
            "egg_group": row["egg_group"],
            "talent_list": row["talent_list"],
            "topic_list": row["topic_list"],
        }

        # 特性对象：LEFT JOIN traits，trait_id 非 null 时输出
        # v37：特性数据从 traits 表获取（v36 从 pet_forms 内联字段获取）
        # 输出 trait.id / name / description / icon_id（导入器据此 upsert traits 表）
        # ADR-035（2026-08-31）：附 is_effect_container，供客户端判定多效果容器特性，
        # 替代各端按特性名硬编码白名单（L1-019 口径单一真相源）。
        # 2026-09-12：附 trait_uid（canonical，来自 traits.trait_uid），作为
        # trait_effects.json 的关联键。背景：pet_forms.trait_uid 与 traits.trait_uid
        # 是两套 uid 空间（4 个容器形态两值均不同），Web 端若用形态侧 uid 查
        # trait_effects 会恒为空数组，导致容器特性效果无法展示。
        # 形态侧 uid 仍在 form 顶层 trait_uid 字段（历史字段，属孤儿 uid 债）。
        if row["trait_id"] is not None:
            form["trait"] = {
                "id": row["trait_id"],
                "name": row["trait_name"],
                "description": row["trait_description"] or "",
                "icon_id": row["trait_icon_id"],
                "is_effect_container": bool(row["trait_is_effect_container"]),
                "trait_uid": row["trait_canonical_uid"],
            }

        pets_map[pokedex_no]["forms"].append(form)

    return list(pets_map.values())


def load_pack_config():
    """从 tools/pack_config.json 加载数据包构建配置。

    集中管理可配置项（拒绝硬编码，规则 14），包含：
    - min_app_version: 数据包要求的最低 App 版本（写入 manifest，客户端/服务端据此判断兼容性）
    - default_pack_family_id: 默认数据包家族标识（反向域名格式）
    - asset_base_url: COS 对象存储基础 URL（schema 6.0 新增，图片资源独立于服务器）
      未配置时为 None，manifest 中 asset_base_url 输出 null，assets 数组为空（向后兼容）

    配置文件缺失或损坏时返回内置默认值，保证脚本在最小配置下仍可运行。
    """
    config_path = Path(__file__).resolve().parent / "pack_config.json"
    if config_path.exists():
        try:
            return json.loads(config_path.read_text(encoding="utf-8"))
        except (json.JSONDecodeError, OSError):
            pass  # 配置文件损坏，使用默认值
    # 默认值（与 pack_config.json 保持一致，兜底用）
    return {
        "min_app_version": "1.0.0",
        "default_pack_family_id": "com.loyshowdown.roco2026-7-7",
        "asset_base_url": None,
    }


def export_manifest(db_path, out_dir, build_id=None):
    """生成数据包元信息（schema 6.0，v37 pack_version 默认 2.0.0）。

    v37 变更：
    - pack_version 默认值从 "1.0.0" 改为 "2.0.0"（标志 uid 化断代版本）
    - schema_version 保持 "6.0"（数据包 JSON 格式未变，仅 DB schema 变更）

    schema 6.0 在 5.0 基础上新增：
    - asset_base_url: COS 对象存储基础 URL（从 pack_config.json 读取）
      未配置时为 null，assets 数组为空（向后兼容）
    - assets 数组由 main() 在构建资源清单后写入，本函数仅生成基础字段

    schema 5.0 在 4.0 基础上新增 files 文件级清单数组（path/sha256/size/category），
    供客户端增量热更新做文件级 diff。files 数组由 main() 在 manifest 落盘后
    二次计算写入（处理 manifest 自身哈希的自引用），本函数仅生成基础字段。

    schema 4.0 字段（与原 pack_active_pack.py 的校验对齐，阶段 1 后已删除）：
    - pack_family_id: 反向域名格式，标识数据包家族
    - pack_version: X.Y.Z 语义化版本（v37 默认 2.0.0）
    - build_id: 构建号（YYYYMMDDHHMMSS 本地时区时间戳）。D6 决策——
      仅在数据内容变化时更新，内容不变则保留现有值；与服务端
      PackVersionRecord.buildId 及客户端 app_meta.active_pack_build_id 语义一致。
    - min_app_version: 数据包要求的最低 App 版本（从 pack_config.json 读取）

    版本号 / build_id 保留策略：
    - 读取现有 manifest.json 的 pack_family_id / pack_version / build_id
    - 若现有 manifest 不存在或字段缺失，使用默认值（v37: pack_version 默认 "2.0.0"）
    - pack_version 的递增由 main() 在数据变化时处理（修订号 Z+1）
    - build_id 由 main() 传入：data_changed 或首次导出时生成新值，
      否则传入现有值（D6：内容不变则 build_id 不变）

    参数：
      db_path: 数据库路径（用于生成 description）
      out_dir: 输出目录（用于读取现有 manifest 保留 pack_family_id 等字段）
      build_id: 构建号。None 时使用现有 manifest 的 build_id（可能为 None，
        表示首次导出或旧格式 manifest 无此字段）；非 None 时使用传入值。
        最终 manifest 的 build_id 由 main() 决策后传入，确保始终有值。
    """
    # 从配置文件加载（拒绝硬编码，规则 14）
    config = load_pack_config()
    default_family_id = config.get(
        "default_pack_family_id", "com.loyshowdown.roco2026-7-7"
    )
    min_app_version = config.get("min_app_version", "1.0.0")
    # schema 6.0：COS 资源基础 URL（未配置时为 None，向后兼容）
    asset_base_url = config.get("asset_base_url")
    # v37：pack_version 默认 2.0.0（标志 uid 化断代版本）
    # 旧版 v36 脚本默认 1.0.0，v37 数据包不兼容 v36，版本号断代
    default_version = "2.0.0"

    # 尝试读取现有 manifest，保留 pack_family_id / pack_version / build_id
    existing_family_id = default_family_id
    existing_version = default_version
    existing_build_id = None
    if out_dir is not None:
        existing_manifest_path = Path(out_dir) / "manifest.json"
        if existing_manifest_path.exists():
            try:
                existing = json.loads(existing_manifest_path.read_text(encoding="utf-8"))
                existing_family_id = existing.get("pack_family_id", default_family_id)
                existing_version = existing.get("pack_version", default_version)
                existing_build_id = existing.get("build_id")
            except (json.JSONDecodeError, OSError):
                pass  # 现有 manifest 损坏，使用默认值

    # build_id：传入值优先，否则用现有值（D6：内容不变则保留）
    final_build_id = build_id if build_id is not None else existing_build_id

    return {
        "pack_id": "loy_showdown_v1",
        "name": "Loy Showdown 完整数据包",
        "author": "Loy Showdown",
        "description": f"从 {Path(db_path).name} 导出的完整精灵+技能数据包（v37 uid 化）",
        "schema_version": "7.0",
        "pack_family_id": existing_family_id,
        "pack_version": existing_version,
        "build_id": final_build_id,
        "min_app_version": min_app_version,
        # schema 6.0：COS 资源基础 URL（null 表示未配置 COS，assets 数组为空）
        "asset_base_url": asset_base_url,
        "created_at": datetime.now(timezone.utc).isoformat(),
        "type_chart": "standard",
    }


def build_file_manifest(out_dir):
    """构建文件级清单（schema 5.0 新增）。

    扫描输出目录的数据文件，计算每个文件的 SHA-256 哈希和大小。
    用于增量热更新的客户端 diff：客户端比对本地与服务端文件哈希，
    仅下载发生变更的文件。

    返回格式：[{path, sha256, size, category}, ...]
    - path: 相对于数据包根目录的路径
    - sha256: 文件内容 SHA-256（64位十六进制小写）
    - size: 文件字节数
    - category: "data"（pets/skills/type_chart）

    设计决策：files 数组排除 manifest.json 自身。
    manifest.json 含 files 数组，存在自引用（其 sha256 会因 files 写入而改变），
    数学上无法求出哈希不动点。因此 manifest 条目不纳入 files，客户端始终
    全量拉取 manifest（仅 ~1KB），3 个 data 文件精确哈希比对实现增量。
    这比"漂移一次"或"占位约定"更简单可靠。
    """
    files = []
    # ADR-003（2026-08-08）：schema 7.0 分片。
    # 精灵数据从单一 pets.json 拆分为 pets/{pokedex_no}.json 分片目录，
    # 此处遍历输出目录下所有 .json 数据文件（含子目录），排除非数据文件：
    # - manifest.json：自身自引用哈希，始终全量拉取
    # - 点号开头的隐藏文件：.export_state.json（导出状态缓存）/
    #   .r2_upload_state.json（上传状态缓存）等本地工具产物，不随数据包下发
    # - check-update.json：静态 fallback 文件（服务端降级用），非数据包数据文件
    # 分片使单只精灵变更只重传其分片（~14-100KB），而非整个 6.2MB 聚合文件。
    for json_path in sorted(out_dir.rglob("*.json")):
        rel_path = json_path.relative_to(out_dir).as_posix()
        if rel_path == "manifest.json":
            continue  # 排除 manifest 自身（自引用哈希）
        if rel_path.startswith(".") or rel_path == "check-update.json":
            continue  # 排除本地工具缓存与静态 fallback 文件
        sha = hashlib.sha256(json_path.read_bytes()).hexdigest()
        size = json_path.stat().st_size
        files.append({
            "path": rel_path,
            "sha256": sha,
            "size": size,
            "category": "data",
        })
    return files


# ── schema 6.0：COS 资源清单配置 ──

# 需要扫描的资源子目录（相对于 assets/ 根目录）。
# 采用 (源目录, 清单路径) 元组格式，支持路径重映射：
# - 源目录：文件在本地 assets/ 下的实际位置
# - 清单路径：manifest assets[].path 字段使用的路径（客户端据此下载到
#   {docs}/packets/{packId}/{清单路径}，与 copyAdditionalIconsFromDirectory
#   的目标目录一致）
#
# 2026-07-31 修订：小头像 webp 在 images/icons/pets/head*/，但客户端期望在
# {packetDir}/icons/pets/head*/（与 copyAdditionalIconsFromDirectory 目标一致）。
# 通过路径重映射，扫描 images/icons/pets/head*/ 但清单 path 用 icons/pets/head*/。
ASSET_SUBDIRS = [
    # 精灵战斗立绘（源在 images/sprites/pets/，清单路径用 sprites/pets/）
    # 2026-07-31 修复：原值 ("sprites/pets", "sprites/pets") 扫描空的 assets/sprites/pets/
    # 导致 sprites 从未进入资源清单。实际文件在 assets/images/sprites/pets/（1039 个 webp），
    # 客户端数据包目录期望在 {packetDir}/sprites/pets/（见 pet_sprite_image.dart L11）。
    ("images/sprites/pets", "sprites/pets"),
    # 技能图标（源与目标一致）
    ("icons/skills", "icons/skills"),
    # 精灵标准头像 webp（源在 images/icons/pets/head/，清单路径用 icons/pets/head/）
    ("images/icons/pets/head", "icons/pets/head"),
    # 精灵高清头像 webp（源在 images/icons/pets/head_big/，清单路径用 icons/pets/head_big/）
    ("images/icons/pets/head_big", "icons/pets/head_big"),
    # ── 2026-08-24 补全：属性图 / 特性图 / 名词图（Web 打包主源已含，服务端热更缺位）──
    # 属性图标（源==清单；Flutter TypeIcon 加载 assets/icons/type/large/{type}.webp）
    ("icons/type/large", "icons/type/large"),
    # 特性图标（源==清单；Flutter TraitIcon / Android TraitIcon 加载 images/icons/traits/trait_*.webp）
    ("images/icons/traits", "images/icons/traits"),
    # 效果名词图标（源==清单，png；Flutter BuffIcon 加载 assets/icons/buffs/{iconPath}）
    ("icons/buffs", "icons/buffs"),
]

# 支持的图片文件扩展名
IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".gif", ".webp"}


def build_asset_manifest(assets_dir: Path) -> list:
    """构建 COS/R2 资源清单（schema 6.0 新增，2026-07-31 修订路径重映射）。

    扫描 assets 目录下的图片资源子目录，为每个文件生成清单条目。
    客户端据此从 R2 拉取图片资源，实现 JSON 数据 + 图片资源的一体化热更新。

    返回格式：[{path, sha256, size, category}, ...]
    - path: 相对于 asset_base_url 的路径（不含前导 /，使用正斜杠）
      例如 "sprites/pets/JL_dimo.webp"、"icons/pets/head/headicon_abu.webp"
    - sha256: 文件内容 SHA-256（64位十六进制小写）
    - size: 文件字节数
    - category: "asset"（图片资源文件）

    路径重映射（2026-07-31 新增）：
    ASSET_SUBDIRS 采用 (源目录, 清单路径) 元组格式。扫描源目录中的文件，
    但 manifest path 使用清单路径前缀。这样小头像 webp 文件虽然物理存储在
    assets/images/icons/pets/head/，但清单 path 为 icons/pets/head/xxx.webp，
    与客户端 copyAdditionalIconsFromDirectory 的目标目录一致（{packetDir}/icons/pets/head/）。
    下载后客户端 pet_avatar_row.dart 从 {packetDir}/icons/pets/head/ 加载。

    设计决策：
    - 图片资源不打包进 ZIP（阶段 1 前由 pack_active_pack.py 打包 JSON，已删除；
      阶段 1 后仅 JSON 通过 sync_to_server.py 上传到 R2，资源独立管理）
    - 资源清单信息写在 manifest.json 的 assets 数组中
    - 图片文件留在 assets/ 目录由 R2 上传脚本（upload_assets_to_r2.py）处理
    - 目录不存在时跳过（如某些子目录尚未创建），不报错
    """
    files = []
    for src_subdir, manifest_subdir in ASSET_SUBDIRS:
        dir_path = assets_dir / src_subdir
        if not dir_path.exists():
            continue
        # 递归扫描子目录下所有图片文件（处理可能的嵌套目录）
        for file_path in sorted(dir_path.rglob("*")):
            if not file_path.is_file():
                continue
            if file_path.suffix.lower() not in IMAGE_EXTENSIONS:
                continue
            # 路径重映射：相对于源子目录的路径 → 清单路径前缀 + 相对路径
            # 例：assets/images/icons/pets/head/headicon_abu.webp
            #   → rel_to_src = "headicon_abu.webp"
            #   → manifest path = "icons/pets/head/headicon_abu.webp"
            # 统一使用正斜杠（跨平台兼容）
            rel_to_src = file_path.relative_to(dir_path)
            rel_path_str = f"{manifest_subdir}/{rel_to_src}".replace("\\", "/")
            sha = hashlib.sha256(file_path.read_bytes()).hexdigest()
            size = file_path.stat().st_size
            files.append({
                "path": rel_path_str,
                "sha256": sha,
                "size": size,
                "category": "asset",
            })
    return files


# APK 预置资源清单路径（由 tools/generate_preset_asset_manifest.py 生成）。
# 客户端 APK 内置这些资源，热更新时无需重新下载。
PRESET_ASSET_MANIFEST = (
    Path(__file__).resolve().parent.parent / "assets" / "data" / "preset_asset_manifest.json"
)


def _exclude_bundled_assets(asset_manifest: list) -> list:
    """从资源清单中排除 APK 预置资源，只下发新增/变更资源。

    背景（2026-08-08）：
    客户端热更新（schema 6.0）的资源 diff 基于「应用文档目录的 packetDir」，
    首次热更新时 packetDir 为空 → 服务端 manifest.assets 中 APK 已内置的资源
    会被判定为"缺失"而全量下载（~100MB/3966 个文件，串行卡死），
    且资源下载在 data 应用之前，导致热更新永不完成（新数据不生效）。

    本函数利用 preset_asset_manifest.json（APK 预置资源清单，构建期生成），
    从 manifest.assets 中剔除这些 path。客户端加载链 APK assets 优先，
    无需通过热更新重复下发；只下发 APK 预置清单之外的新增/变更资源。

    兼容性：
    - preset_asset_manifest.json 不存在（如开发环境未生成）→ 返回全量，向后兼容
    - 未来 APK 预置资源更新时，重新运行 generate_preset_asset_manifest.py 即可

    Args:
        asset_manifest: build_asset_manifest 返回的完整资源清单。

    Returns:
        裁剪后的资源清单（不含 APK 已内置的 path）。
    """
    if not PRESET_ASSET_MANIFEST.exists():
        return asset_manifest
    try:
        data = json.loads(PRESET_ASSET_MANIFEST.read_text(encoding="utf-8"))
        bundled_paths = {a["path"] for a in data.get("assets", [])}
    except (json.JSONDecodeError, OSError) as e:
        print(f"  警告: preset_asset_manifest.json 解析失败，返回全量清单: {e}",
              file=sys.stderr)
        return asset_manifest

    before = len(asset_manifest)
    filtered = [a for a in asset_manifest if a["path"] not in bundled_paths]
    removed = before - len(filtered)
    print(f"  资源清单裁剪: {before} → {len(filtered)}"
          f"（排除 {removed} 个 APK 预置资源，仅下发新增/变更）")
    return filtered


def _bump_patch_version(version: str) -> str:
    """递增语义化版本的修订号（Z+1）。

    输入 "2.0.2" → 输出 "2.0.3"
    输入 "2.0" → 输出 "2.0.1"
    输入 "2" → 输出 "2.0.1"
    输入无效格式 → 输出 "2.0.1"
    """
    parts = version.split(".")
    try:
        if len(parts) >= 3:
            return f"{parts[0]}.{parts[1]}.{int(parts[2]) + 1}"
        elif len(parts) == 2:
            return f"{parts[0]}.{parts[1]}.1"
        else:
            return f"{parts[0]}.0.1"
    except (ValueError, IndexError):
        return "2.0.1"


def export_type_chart():
    """生成标准属性克制表。"""
    # Tripwire（2026-10-29，2026-11-22 修正断言方向）：本常量曾停在引擎修正前旧值
    # （light→fire=0.5、phantom→light=0.5），导致 2026-10-02 e2e14e44f 手修的 seed
    # 基线在下次导出时被冲回。引擎唯一真相源 = core/damage-core/src/type_chart.rs
    # （锚定测试 test_light_against_fire_is_normal / Phantom 行 Light=Weak）。
    # CORR-BATTLE-070（2026-11-14）：光**抵抗**幻攻击 ⇒ 幻→光 = 0.5；旧断言误写成
    # 2.0（把 Weak 读成克制方向反了），会让整条导出链永久硬失败。
    # 常量再漂移时在此硬失败，禁止手修最终 JSON 了事。
    assert "fire" not in STANDARD_TYPE_CHART["light"], \
        "克制表漂移：light 行不得含 fire 条目（引擎裁定光打火=普通 1.0）"
    assert STANDARD_TYPE_CHART["phantom"]["light"] == 0.5, \
        "克制表漂移：phantom→light 必须为 0.5（CORR-BATTLE-070：光抵抗幻攻击）"
    return {"chart": STANDARD_TYPE_CHART}


# ── Diff 应用（数据编辑器集成，阶段 10b）──
#
# 实际实现效果：
# - 在导出数据包前，扫描 diff_history 目录下所有 status=applied 的 diff 文件
# - 对每个 diff 中的 RecordAddition（op=add）执行 INSERT
# - 对每个 diff 中的 RecordDeletion（op=delete）执行 DELETE
# - modify 操作已在 Flutter 编辑器中即时写入 DB，此处跳过（仅记录日志）
# - 所有操作在单事务中执行，异常自动回滚
# - 应用成功后将 diff 状态从 applied 更新为 archived（避免重复应用）
#
# 设计决策：
# - 幂等性：INSERT 前检查记录是否已存在，DELETE 前检查记录是否存在
# - SHA-256 哈希：新增记录的 form_uid/skill_uid 按规范 §5.4.4 计算
#   与 Dart 端 PacketImporter.computeFormUid / computeSkillUid 完全一致
# - 字段白名单：与 DataEditorService.petFormEditableFields / skillEditableFields 对齐
#   但 INSERT 额外允许 PK 和结构性字段（form_uid/pokedex_no/pet_name/form_name 等）
# - 级联软删除：pet_form_skills 的删除由独立的 RecordDeletion 处理（用户确认 2026-07-21）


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


def compute_skill_uid(name, skill_type, category):
    """计算技能的内容哈希 skill_uid。

    与 Dart 端 PacketImporter.computeSkillUid 完全一致：
    SHA-256(f"{name}|{type}|{category}") 前 16 位十六进制字符串。
    """
    hash_input = f"{name}|{skill_type}|{category}"
    return hashlib.sha256(hash_input.encode("utf-8")).hexdigest()[:16]


# ── INSERT 字段白名单（比 DataEditorService 的可编辑字段更宽，允许 PK 和结构字段）──
# 与 DataEditorService.petFormEditableFields / skillEditableFields 对齐，
# 但额外允许主键和必需的结构性字段（pokedex_no / pet_name / form_name / game_skill_id 等）。
# 红线字段（pokedex_no / pet_name / form_name）在 INSERT 场景下允许，
# 因为新增记录必须提供这些字段（红线约束是"不可修改"，不是"不可提供"）。

PET_FORM_INSERTABLE_FIELDS = {
    "form_uid", "pokedex_no", "pet_name", "form_name", "form_type",
    "primary_type", "secondary_type", "family_id", "description",
    "evolution_stage", "evolves_from_uid",
    "hp", "attack", "magic_attack", "defense", "magic_defense", "speed",
    "trait_uid", "obtainable", "has_shiny",
    "sprite_url", "shiny_sprite_url", "icon_url",
    "height_min", "height_max", "weight_min", "weight_max",
    "star_value", "review_price", "stat_total",
    "gender_ratio", "egg_group", "talent_list", "topic_list",
    "game_pet_id", "game_form_id",
    "packet_form_id", "semantic_form_id",
}

SKILL_INSERTABLE_FIELDS = {
    "skill_uid", "game_skill_id", "name", "type", "category", "usage",
    "cost_base", "cost_turn_reduction", "power_type", "power_value",
    "power_description", "defense_damage_reduction",
    "counter_type", "counter_damage_multiplier", "counter_power_bonus",
    "counter_hit_multiplier", "counter_hit_override",
    "max_hits", "priority", "description",
    "has_effects", "transmission", "has_burst",
    "is_combo", "is_interrupt", "is_charge_skill", "is_swift", "is_common",
    "qiao_bian_scope", "icon_path", "notes",
}

PET_FORM_SKILL_INSERTABLE_FIELDS = {
    "pet_form_uid", "skill_uid", "learn_method", "learn_level",
}


def _apply_record_addition(conn, change, diff_file_name):
    """应用单条 RecordAddition（INSERT）。

    幂等性：记录已存在则跳过，不报错。
    对于新增 pet_forms / skills 记录，如果 initialValues 未提供 form_uid / skill_uid，
    按 SHA-256 复合键哈希逻辑自动计算。
    """
    op_type = change.get("targetType", "")
    initial = change.get("initialValues", {})

    if op_type == "petForm":
        table = "pet_forms"
        pk_field = "form_uid"
        whitelist = PET_FORM_INSERTABLE_FIELDS
    elif op_type == "skill":
        table = "skills"
        pk_field = "skill_uid"
        whitelist = SKILL_INSERTABLE_FIELDS
    elif op_type == "petFormSkill":
        table = "pet_form_skills"
        pk_field = "pet_form_uid"
        whitelist = PET_FORM_SKILL_INSERTABLE_FIELDS
    else:
        print(f"  警告：未知 targetType={op_type}，跳过", file=sys.stderr)
        return

    # 字段白名单过滤（防止 SQL 注入）
    filtered = {k: v for k, v in initial.items() if k in whitelist}
    if not filtered:
        print(f"  警告：RecordAddition 无有效字段（白名单过滤后为空），跳过",
              file=sys.stderr)
        return

    # 自动计算 form_uid / skill_uid（如果 initialValues 未提供）
    if op_type == "petForm" and "form_uid" not in filtered:
        filtered["form_uid"] = compute_form_uid(
            filtered.get("pokedex_no", 0),
            filtered.get("form_type", "default"),
            filtered.get("form_name", ""),
            filtered.get("pet_name", ""),
            filtered.get("primary_type", ""),
            filtered.get("secondary_type", ""),
            filtered.get("hp", 0),
            filtered.get("attack", 0),
            filtered.get("magic_attack", 0),
            filtered.get("defense", 0),
            filtered.get("magic_defense", 0),
            filtered.get("speed", 0),
        )
    if op_type == "skill" and "skill_uid" not in filtered:
        filtered["skill_uid"] = compute_skill_uid(
            filtered.get("name", ""),
            filtered.get("type", ""),
            filtered.get("category", ""),
        )

    # 幂等性检查：记录已存在则跳过
    pk_value = filtered.get(pk_field)
    if pk_value:
        existing = conn.execute(
            f"SELECT 1 FROM {table} WHERE {pk_field} = ?",
            (pk_value,),
        ).fetchone()
        if existing:
            print(f"  跳过 INSERT {table}: {pk_field}={pk_value} 已存在（幂等）")
            return

    # 构建 INSERT（字段名已通过白名单校验，安全拼接）
    columns = list(filtered.keys())
    placeholders = ", ".join(["?"] * len(columns))
    col_str = ", ".join(columns)
    values = list(filtered.values())

    conn.execute(
        f"INSERT INTO {table} ({col_str}) VALUES ({placeholders})",
        values,
    )
    print(f"  INSERT {table}: {pk_field}={filtered.get(pk_field)}")


def _apply_record_deletion(conn, change, diff_file_name):
    """应用单条 RecordDeletion（DELETE）。

    幂等性：记录不存在则跳过，不报错。
    对于 pet_form_skills，targetId 格式为 "form_uid:skill_uid" 复合键。
    """
    op_type = change.get("targetType", "")
    target_id = change.get("targetId", "")

    if op_type == "petForm":
        table = "pet_forms"
        pk_field = "form_uid"
    elif op_type == "skill":
        table = "skills"
        pk_field = "game_skill_id"
    elif op_type == "petFormSkill":
        # 复合键：targetId 格式为 "form_uid:skill_uid"
        parts = target_id.split(":")
        if len(parts) != 2:
            print(f"  警告：petFormSkill targetId 格式错误: {target_id}，跳过",
                  file=sys.stderr)
            return
        existing = conn.execute(
            "SELECT 1 FROM pet_form_skills "
            "WHERE pet_form_uid = ? AND skill_uid = ?",
            (parts[0], parts[1]),
        ).fetchone()
        if not existing:
            print(f"  跳过 DELETE pet_form_skills: {target_id} 不存在（幂等）")
            return
        conn.execute(
            "DELETE FROM pet_form_skills "
            "WHERE pet_form_uid = ? AND skill_uid = ?",
            (parts[0], parts[1]),
        )
        print(f"  DELETE pet_form_skills: {target_id}")
        return
    else:
        print(f"  警告：未知 targetType={op_type}，跳过", file=sys.stderr)
        return

    # 幂等性检查
    existing = conn.execute(
        f"SELECT 1 FROM {table} WHERE {pk_field} = ?",
        (target_id,),
    ).fetchone()
    if not existing:
        print(f"  跳过 DELETE {table}: {pk_field}={target_id} 不存在（幂等）")
        return

    conn.execute(
        f"DELETE FROM {table} WHERE {pk_field} = ?",
        (target_id,),
    )
    print(f"  DELETE {table}: {pk_field}={target_id}")


def apply_applied_diffs(conn, diff_dir):
    """扫描 diff 目录，应用所有 status=applied 的 diff 文件。

    工作流：
    1. 扫描 diff_dir 下所有 .json 文件
    2. 过滤 status=applied 的文件（pending/archived 跳过）
    3. 按 exportedAt 排序（先导出的先应用）
    4. 对每个 diff：
       - op=modify：已在 Flutter 编辑器即时写入 DB，跳过（仅计数）
       - op=add：INSERT 到对应表（幂等：已存在则跳过）
       - op=delete：DELETE 对应记录（幂等：不存在则跳过）
    5. 单事务执行（每个 diff 独立事务），异常回滚
    6. 应用成功后将 diff 状态从 applied 更新为 archived

    返回成功应用的 diff 文件数。
    """
    if not diff_dir.exists():
        return 0

    # 收集所有 applied 状态的 diff 文件
    applied_diffs = []
    for json_file in sorted(diff_dir.glob("*.json")):
        # 跳过草稿目录
        if json_file.parent.name == "drafts":
            continue
        try:
            data = json.loads(json_file.read_text(encoding="utf-8"))
            if data.get("status") == "applied":
                applied_diffs.append((json_file, data))
        except (json.JSONDecodeError, OSError):
            continue

    if not applied_diffs:
        return 0

    # 按 exportedAt 排序
    applied_diffs.sort(key=lambda x: x[1].get("exportedAt", ""))

    print(f"\n发现 {len(applied_diffs)} 个待应用的 diff 文件（status=applied）")

    applied_count = 0
    for diff_file, diff_data in applied_diffs:
        changes = diff_data.get("changes", [])
        session_id = diff_data.get("sessionId", "unknown")

        add_count = sum(1 for c in changes if c.get("op") == "add")
        del_count = sum(1 for c in changes if c.get("op") == "delete")
        mod_count = sum(1 for c in changes if c.get("op") == "modify")

        print(f"\n  应用 diff: {diff_file.name} (session={session_id})")
        if mod_count > 0:
            print(f"    modify={mod_count} (已在编辑器写入 DB，跳过)")
        if add_count > 0:
            print(f"    add={add_count} (待 INSERT)")
        if del_count > 0:
            print(f"    delete={del_count} (待 DELETE)")

        try:
            # 单事务执行（每个 diff 独立事务，一个失败不影响其他）
            conn.execute("BEGIN")

            for change in changes:
                op = change.get("op", "")
                if op == "modify":
                    continue  # 已在 Flutter 编辑器即时写入 DB
                elif op == "add":
                    _apply_record_addition(conn, change, diff_file.name)
                elif op == "delete":
                    _apply_record_deletion(conn, change, diff_file.name)

            conn.execute("COMMIT")

            # 应用成功，更新 diff 状态为 archived
            diff_data["status"] = "archived"
            diff_data["appliedAt"] = datetime.now(timezone.utc).isoformat()
            diff_file.write_text(
                json.dumps(diff_data, ensure_ascii=False, indent=2),
                encoding="utf-8",
            )

            applied_count += 1
            print(f"    -> 应用成功，状态已更新为 archived")

        except Exception as e:
            conn.execute("ROLLBACK")
            print(f"    -> 应用失败：{e}（已回滚，diff 状态保持 applied）",
                  file=sys.stderr)
            # 继续处理下一个 diff（一个失败不影响其他）

    return applied_count


# ── 增量导出状态管理 ──

EXPORT_STATE_FILE = ".export_state.json"


def _content_hash(data: dict) -> str:
    """计算 JSON 序列化后内容的 SHA-256 哈希。

    使用 ensure_ascii=False + sort_keys=True 保证同一数据产生确定性哈希。
    manifest 中的 created_at 每次不同，但不影响增量判断——
    如果只有 created_at 变化而实际数据未变，pets/skills/type_chart 不会重写。
    """
    raw = json.dumps(data, ensure_ascii=False, sort_keys=True)
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def load_export_state(out_dir: Path) -> dict:
    """加载上次导出的状态文件。不存在则返回空字典。"""
    state_path = out_dir / EXPORT_STATE_FILE
    if state_path.exists():
        try:
            return json.loads(state_path.read_text(encoding="utf-8"))
        except (json.JSONDecodeError, OSError):
            # 状态文件损坏，视为首次导出
            return {}
    return {}


def save_export_state(out_dir: Path, state: dict) -> None:
    """保存导出状态文件。"""
    state_path = out_dir / EXPORT_STATE_FILE
    state_path.write_text(
        json.dumps(state, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )


def main():
    # 默认输出目录：与原 pack_active_pack.py 的 DEFAULT_PACK_DIR 保持一致（阶段 1 后该脚本已删除）
    # 使用 __file__ 计算绝对路径，避免 CWD 不同导致路径解析错误
    _default_out = str(Path(__file__).resolve().parent.parent / 'loy_pack_workspace' / 'active_pack')

    parser = argparse.ArgumentParser(
        description="从 v37 schema SQLite 导出为 JSON 数据包（支持增量导出 + 一键同步服务端）"
    )
    parser.add_argument("--db", default=str(Path(__file__).resolve().parent.parent / '.dev_data' / 'loy_showdown.sqlite'), help="数据库路径")
    parser.add_argument("--out", default=_default_out, help=f"输出目录（默认 {_default_out}）")
    parser.add_argument("--incremental", action="store_true", default=True,
                        help="增量导出：仅重写内容变化的文件（默认启用）")
    parser.add_argument("--force", action="store_true",
                        help="强制全量导出：忽略缓存状态，重写所有文件")
    parser.add_argument("--sync-to-server", action="store_true",
                        help="导出完成后自动调用 sync_to_server.py 上传到服务端（阶段 1 改造）")
    parser.add_argument("--jwt", default="",
                        help="JWT token（--sync-to-server 时必填，或从环境变量 LOY_RELEASE_JWT 读取）")
    parser.add_argument("--server-url", default="",
                        help="服务端地址（--sync-to-server 时使用，默认从环境变量 LOY_SERVER_URL 或 sync_to_server.py 默认值）")
    parser.add_argument("--rollout", type=int, default=100,
                        help="灰度百分比 0-100（--sync-to-server 时使用，默认 100）")
    parser.add_argument("--no-activate", action="store_true",
                        help="上传后不激活新版本（--sync-to-server 时使用）")
    # 数据编辑器集成（阶段 10b）
    parser.add_argument("--apply-diffs", action="store_true", default=True,
                        help="导出前应用 status=applied 的 diff 文件到 DB（默认启用）")
    parser.add_argument("--no-apply-diffs", action="store_true",
                        help="跳过 diff 应用（仅导出当前 DB 状态，不应用编辑器变更）")
    parser.add_argument("--diff-dir", default="",
                        help="diff 历史目录（默认 {project_root}/tools/diff_history）")
    args = parser.parse_args()

    # --no-apply-diffs 覆盖 --apply-diffs
    apply_diffs = args.apply_diffs and not args.no_apply_diffs

    db_path = Path(args.db)
    out_dir = Path(args.out)

    if not db_path.exists():
        print(f"错误：数据库不存在: {db_path}", file=sys.stderr)
        sys.exit(1)

    out_dir.mkdir(parents=True, exist_ok=True)

    # --force 强制全量导出
    use_incremental = args.incremental and not args.force
    if args.force:
        print("强制全量导出模式（--force）")

    print(f"正在从 {db_path} 导出数据（v37 schema）...")

    # 连接数据库（启用外键和行工厂）
    # v37：纯读取操作，单事务读取保证数据一致性快照
    conn = sqlite3.connect(str(db_path))
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")

    try:
        # ── 应用待应用的 diff 文件（数据编辑器集成，阶段 10b）──
        # 在导出前扫描 diff_history 目录，将 status=applied 的 diff 文件
        # 中的 RecordAddition（INSERT）和 RecordDeletion（DELETE）应用到 DB。
        # modify 操作已在 Flutter 编辑器中即时写入 DB，此处跳过。
        # 应用成功后 diff 状态自动更新为 archived（避免重复应用）。
        if apply_diffs:
            # diff 目录：优先用 --diff-dir 参数，否则从项目根推导
            if args.diff_dir:
                diff_dir = Path(args.diff_dir)
            else:
                diff_dir = Path(__file__).resolve().parent / "diff_history"

            if diff_dir.exists():
                applied = apply_applied_diffs(conn, diff_dir)
                if applied > 0:
                    print(f"\n已应用 {applied} 个 diff 文件到数据库")
            else:
                print(f"\n  diff 目录不存在: {diff_dir}（跳过 diff 应用）")

        # 导出各部分
        skills = export_skills(conn)
        print(f"  技能: {len(skills)} 条")

        pets = export_pets(conn)
        form_count = sum(len(p["forms"]) for p in pets)
        print(f"  精灵: {len(pets)} 只 ({form_count} 个形态)")

        # 2026-08-25 新增：结构化效果条目（独立文件，用户决策不内嵌主文件）
        skill_effects = export_skill_effects(conn)
        print(f"  技能效果条目: {len(skill_effects)} 条")

        trait_effects = export_trait_effects(conn)
        print(f"  特性效果条目: {len(trait_effects)} 条")

        # 读取现有 manifest 状态（用于 build_id 决策，D6：内容不变则 build_id 不变）
        # 必须在循环写入 manifest.json 之前读取，避免读到被覆盖后的内容
        existing_manifest_path = out_dir / "manifest.json"
        has_existing_manifest = existing_manifest_path.exists()
        existing_build_id = None
        if has_existing_manifest:
            try:
                _existing_manifest = json.loads(
                    existing_manifest_path.read_text(encoding="utf-8")
                )
                existing_build_id = _existing_manifest.get("build_id")
            except (json.JSONDecodeError, OSError):
                # manifest 损坏，视为首次导出
                has_existing_manifest = False

        # build_id=None：export_manifest 内部使用现有 manifest 的 build_id
        # 最终 build_id 由下方 D6 决策逻辑确定后重写 manifest
        manifest = export_manifest(args.db, out_dir)
        type_chart = export_type_chart()

        # 技能关联数
        link_count = sum(len(f["skills"]) for p in pets for f in p["forms"])
        print(f"  技能关联: {link_count} 条")

    finally:
        conn.close()

    # 构建文件数据映射（ADR-003：schema 7.0 精灵分片）
    # 每只精灵一个分片文件 pets/{pokedex_no}.json，单只精灵变更只重传其分片
    # （~14-100KB），替代原单一聚合 pets.json（~6.2MB 整文件重传）。
    pet_shard_files = {
        f"pets/{pet['id']}.json": {"pets": [pet]}
        for pet in pets
    }

    # 清理陈旧数据文件（删除语义正确性）：
    # 1. 旧聚合 pets.json（6.0 残留）——必须删除，否则 build_file_manifest
    #    会把它当数据文件下发，客户端 stale 清理失效
    # 2. pets/ 目录中不在本次导出中的分片——对应已被删除的精灵
    stale_pets_json = out_dir / "pets.json"
    if stale_pets_json.exists():
        stale_pets_json.unlink()
        print("  清理旧聚合 pets.json（schema 6.0 残留）")
    pets_dir = out_dir / "pets"
    if pets_dir.exists():
        for old in pets_dir.glob("*.json"):
            if f"pets/{old.name}" not in pet_shard_files:
                old.unlink()
                print(f"  清理陈旧分片: pets/{old.name}")

    files = {
        "manifest.json": manifest,
        "skills.json": {"skills": skills},
        "skill_effects.json": {"skill_effects": skill_effects},
        "trait_effects.json": {"trait_effects": trait_effects},
        "type_chart.json": type_chart,
        **pet_shard_files,
    }

    # 加载上次导出状态
    prev_state = load_export_state(out_dir) if use_incremental else {}
    new_state = {
        "last_export_time": datetime.now(timezone.utc).isoformat(),
        "db_path": str(db_path),
        "db_modified_time": datetime.fromtimestamp(
            db_path.stat().st_mtime, tz=timezone.utc
        ).isoformat(),
        "files": {},
    }

    # 逐文件判断是否需要写入
    written = 0
    skipped = 0
    data_changed = False  # 跟踪 pets/skills 是否被重写（用于版本号递增）

    print(f"\n正在写入到 {out_dir}（{'增量' if use_incremental else '全量'}模式）...")

    for name, data in files.items():
        current_hash = _content_hash(data)
        new_state["files"][name] = {"hash": current_hash}

        # 增量判断：哈希相同则跳过写入
        if use_incremental:
            prev_hash = prev_state.get("files", {}).get(name, {}).get("hash")
            if prev_hash == current_hash:
                path = out_dir / name
                size = path.stat().st_size if path.exists() else 0
                print(f"  {name}: 未变化，跳过 ({size:,} 字节)")
                skipped += 1
                continue

        # 写入文件（ADR-003：分片路径 pets/{id}.json 需要先创建父目录）
        path = out_dir / name
        path.parent.mkdir(parents=True, exist_ok=True)
        with open(path, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
        new_state["files"][name]["size"] = path.stat().st_size
        print(f"  {name}: 已写入 ({path.stat().st_size:,} 字节)")
        written += 1

        # 跟踪核心数据文件是否被重写（用于版本号递增）。
        # ADR-003：pets 已分片为 pets/{pokedex_no}.json，任何分片写入都算 pets 数据变化。
        # 2026-08-25：skill_effects.json / trait_effects.json 同样算核心数据（效果条目修正触发版本递增）。
        if name == "skills.json" or name.startswith("pets/") or name in (
            "skill_effects.json", "trait_effects.json",
        ):
            data_changed = True

    # ── schema 6.0：构建 COS 资源清单 + asset 变化检测 ──
    # 扫描 assets/ 目录下的图片资源，生成资源清单写入 manifest 的 assets 数组。
    # asset 变化检测：比较 assets 数组的整体哈希（与 .export_state.json 中的记录对比）。
    # 如果只有 asset 文件变化（data 文件未变），仍需递增 pack_version 修订号。
    config = load_pack_config()
    asset_base_url = config.get("asset_base_url")
    asset_manifest = []
    asset_changed = False

    if asset_base_url:
        # assets 目录位于项目根目录下（与 tools/ 同级）
        assets_dir = Path(__file__).resolve().parent.parent / "assets"
        asset_manifest = build_asset_manifest(assets_dir)
        # 2026-08-08 新增：裁剪 APK 预置资源（preset_asset_manifest.json）。
        # 客户端 APK 已内置这些资源（加载链 APK assets 优先），无需通过热更新下发。
        # 只下发「APK 预置清单之外」的新增/变更资源，避免客户端首次热更新
        # 全量下载 ~100MB 资源导致卡死（data 应用被资源下载阻塞，apply 永不完成）。
        # 无预置清单（如开发环境）时返回全量，向后兼容。
        asset_manifest = _exclude_bundled_assets(asset_manifest)

        # 计算 assets 数组哈希用于增量检测
        current_asset_hash = _content_hash({"assets": asset_manifest})
        if use_incremental:
            prev_asset_hash = prev_state.get("assets_hash")
            asset_changed = current_asset_hash != prev_asset_hash
        else:
            asset_changed = True
        new_state["assets_hash"] = current_asset_hash

        asset_status = "已变化" if asset_changed else "未变化"
        print(f"  资源清单: {len(asset_manifest)} 个文件（{asset_status}）")
    else:
        # 未配置 COS：assets 数组为空，不做变化检测（向后兼容）
        new_state["assets_hash"] = None

    # 将 assets 数组和整体哈希写入 manifest（在后续 manifest 写入之前设置）
    # assets_hash 是 assets 数组的整体 SHA-256，客户端导入时持久化到 app_meta，
    # update_check_provider 上报此值供服务端快速判断资源是否有变化。
    # 未配置 COS 时 assets_hash 为 None，客户端按旧逻辑处理（向后兼容）。
    manifest["assets"] = asset_manifest
    manifest["assets_hash"] = new_state.get("assets_hash")

    # ── build_id 与 pack_version 决策（D6：内容变化时才更新 build_id）──
    # build_id 规则（D6 决策：内容不变则 build_id 不变）：
    #   - data_changed（核心数据变化）：生成新时间戳
    #   - asset_changed（图片资源变化）：生成新时间戳（schema 6.0 扩展）
    #   - 首次导出（无现有 manifest）：生成新时间戳
    #   - 现有 manifest 无 build_id 字段（旧格式迁移）：生成新时间戳
    #   - 否则：保留现有 build_id
    # 格式 YYYYMMDDHHMMSS（本地时区），与服务端 PackVersionRecord.buildId 语义一致
    if data_changed or asset_changed or not has_existing_manifest or existing_build_id is None:
        new_build_id = datetime.now().strftime("%Y%m%d%H%M%S")
    else:
        new_build_id = existing_build_id

    # pack_version 规则：data_changed 或 asset_changed 时递增修订号（Z+1），否则保留现有版本
    old_version = manifest["pack_version"]
    if data_changed or asset_changed:
        new_version = _bump_patch_version(old_version)
    else:
        new_version = old_version

    # 判断 manifest 是否需要重写：build_id 或 pack_version 任一变化即重写
    # 注：循环中已写入 manifest（created_at 已更新）；两者均未变则无需重写
    build_id_changed = manifest.get("build_id") != new_build_id
    version_changed = old_version != new_version
    if build_id_changed or version_changed:
        manifest["build_id"] = new_build_id
        manifest["pack_version"] = new_version
        manifest["created_at"] = datetime.now(timezone.utc).isoformat()
        manifest_path = out_dir / "manifest.json"
        with open(manifest_path, "w", encoding="utf-8") as f:
            json.dump(manifest, f, ensure_ascii=False, indent=2)
        # 更新 manifest 的哈希记录
        manifest_hash = _content_hash(manifest)
        new_state["files"]["manifest.json"] = {
            "hash": manifest_hash,
            "size": manifest_path.stat().st_size,
        }
        # 构建变更描述日志
        changes = []
        if version_changed:
            changes.append(f"版本号 {old_version} → {new_version}")
        if build_id_changed:
            changes.append(f"build_id={new_build_id}")
        if data_changed and asset_changed:
            reason = "数据+资源已变化"
        elif data_changed:
            reason = "数据已变化"
        elif asset_changed:
            reason = "资源已变化"
        elif not has_existing_manifest:
            reason = "首次导出"
        else:
            reason = "补全 build_id 字段"
        print(f"  manifest.json: {'，'.join(changes)}（{reason}）")

    # ── schema 5.0/6.0：构建文件级清单（files 数组）──
    # files 数组记录每个数据文件的 sha256/size/category，供客户端增量热更新
    # 做 diff：仅下载发生变更的文件（pets/skills/type_chart 体积大，需跳过未变文件）。
    #
    # 设计决策：files 数组排除 manifest.json 自身（见 build_file_manifest 注释）。
    # manifest.json 含 files 数组存在自引用（其 sha256 会因 files 写入而改变），
    # 数学上无法求出哈希不动点。因此 files 仅含 3 个 data 文件，其哈希完全精确；
    # manifest 始终全量拉取（仅 ~1KB），不影响增量更新有效性。
    #
    # schema 6.0：manifest 同时含 assets 数组（COS 资源清单），已在上方设置。
    # assets 与 files 分离：files 是服务器 JSON 数据文件，assets 是 COS 图片资源文件。
    #
    # 此块无条件执行：无论 build_id/version 是否变化，均需写入 files 数组。
    # pets/skills/type_chart 此时已落盘（循环写入），直接计算其哈希即可。
    file_manifest = build_file_manifest(out_dir)
    manifest["files"] = file_manifest
    # manifest["assets"] 已在上方 asset 变化检测块中设置

    manifest_path = out_dir / "manifest.json"
    with open(manifest_path, "w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False, indent=2)

    # 更新导出状态中 manifest 的哈希记录（含 files + assets 版本）
    manifest_hash = _content_hash(manifest)
    new_state["files"]["manifest.json"] = {
        "hash": manifest_hash,
        "size": manifest_path.stat().st_size,
    }
    print(f"  manifest.json: schema 7.0，含 {len(file_manifest)} 个数据文件 + "
          f"{len(asset_manifest)} 个资源文件清单条目")

    # 保存导出状态
    save_export_state(out_dir, new_state)

    # 汇总
    print(f"\n完成！")
    if use_incremental:
        print(f"  写入: {written} 个文件，跳过: {skipped} 个未变化文件")
    else:
        print(f"  写入: {written} 个文件")
    print(f"  数据包目录: {out_dir}")

    # 阶段 1 改造：--sync-to-server 自动调用 sync_to_server.py 上传到服务端
    # 替代已删除的 pack_active_pack.py + upload_pack.py 两步流程
    if args.sync_to_server:
        print(f"\n--sync-to-server 启用，正在调用 sync_to_server.py 上传到服务端...")
        import subprocess

        sync_cmd = [
            sys.executable,
            str(Path(__file__).resolve().parent / "sync_to_server.py"),
            "--pack-dir", str(out_dir),
            "--rollout", str(args.rollout),
        ]
        # 透传可选参数
        if args.jwt:
            sync_cmd.extend(["--jwt", args.jwt])
        if args.server_url:
            sync_cmd.extend(["--server-url", args.server_url])
        if args.no_activate:
            sync_cmd.append("--no-activate")

        print(f"  命令: {' '.join(sync_cmd)}")
        result = subprocess.run(sync_cmd)
        if result.returncode != 0:
            print(f"\n错误：sync_to_server.py 失败（退出码 {result.returncode}）",
                  file=sys.stderr)
            print(f"  可手动执行：python tools/sync_to_server.py --pack-dir {out_dir}",
                  file=sys.stderr)
            sys.exit(result.returncode)
    else:
        # 未启用 --sync-to-server 时，输出手动上传提示
        print(f"\n下一步：上传到服务端（阶段 1 改造后替代 pack_active_pack + upload_pack）")
        print(f"  python tools/sync_to_server.py --pack-dir {out_dir}")
        print(f"  或在导出时直接启用：python tools/export_db_to_packet_v37.py --sync-to-server")


if __name__ == "__main__":
    main()
