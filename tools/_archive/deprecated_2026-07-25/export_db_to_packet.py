#!/usr/bin/env python3
"""从 SQLite 数据库导出为 JSON 数据包格式（schema 6.0），支持增量导出。

将 loy_showdown.sqlite 中的 pet_forms / skills / pet_form_skills 三张表
导出为 Loy Pack Editor 兼容的 JSON 数据包（manifest/pets/skills/type_chart）。

schema 6.0 变更（相比 5.0）：
  - manifest 新增 asset_base_url 字段：指向 COS 对象存储基础 URL（图片资源独立于服务器）
  - manifest 新增 assets 数组：COS 资源文件清单（path/sha256/size/category="asset"）
    扫描 assets/sprites/pets/、assets/icons/skills/、assets/icons/pets/head/ 目录
    客户端一次检查更新即可同时获取 JSON 数据和图片资源的变更
  - manifest 新增 assets_hash 字段：assets 数组的整体 SHA-256（对 {"assets": [...]} 计算）
    客户端导入时持久化到 app_meta，update_check_provider 上报此值供服务端快速判断资源是否有变化
  - 形态新增身高体重字段：height_min/height_max/weight_min/weight_max（float，可能为 null）
  - 形态新增备用字段：star_value/review_price/stat_total（int）
                       gender_ratio/egg_group/talent_list/topic_list（string）
  - 增量导出扩展：asset 文件变化也触发 pack_version 修订号递增
  - 向后兼容：asset_base_url 未配置时 assets 为空数组，assets_hash 为 null，客户端按旧逻辑处理

schema 5.0 变更（相比 4.0）：
  - manifest 新增 files 数组：数据文件级清单（path/sha256/size/category="data"）
  - 供客户端增量热更新做文件级 diff

schema 2.0 变更（相比 1.0）：
  - skills 字段由 List<int> 升级为 List<{skill_id, learn_method, learn_level}>
  - 形态新增 pet_name 字段（leader 形态的首领化名）
  - 形态新增资源字段：has_shiny/obtainable/sprite_url/shiny_sprite_url/icon_url/bwiki_link

增量导出机制（--incremental，默认启用）：
  - 导出前先在内存中构建 JSON 并计算 SHA-256 哈希
  - 与上次导出的 .export_state.json 中的哈希对比
  - 仅重写内容发生变化的文件，跳过未变化的文件
  - schema 6.0：同时跟踪 assets 数组哈希，asset 变化也触发版本递增
  - 优势：避免无谓 I/O，减少下游构建系统的误触发

用途：
  - 一次性数据迁移：把 Python 脚本抓取的数据库转为数据包格式
  - 为 Loy Pack Editor 提供完整的真实数据包（含技能）
  - 数据管线中增量更新：仅当 DB 数据或图片资源变化时重写输出文件

用法：
  python tools/export_db_to_packet.py [--db PATH] [--out DIR] [--incremental] [--force]

  --db PATH        数据库路径（默认 loy_showdown.sqlite）
  --out DIR        输出目录（默认 ../loy_pack_workspace/active_pack）
  --incremental    增量导出：仅重写内容变化的文件（默认启用）
  --force          强制全量导出：忽略缓存状态，重写所有文件

输出文件：
  - manifest.json    数据包元信息（schema_version=6.0）
  - pets.json        精灵+形态列表（按 pokedex_no 分组）
  - skills.json      全局技能池
  - type_chart.json  标准 18 属性克制表
  - .export_state.json  增量导出状态（记录各文件哈希、assets 哈希和 DB 修改时间）

注意：
  - 三字段红线（pokedex_no / pet_name / form_name）保持原值不修改
  - 技能 id 保持与数据库一致（导入时由 skillIdMap 重映射）
  - 形态 id 使用全局唯一 ID（跨所有宠物从 1 递增），便于 evolves_from_id 引用
  - evolves_from_id 重映射为 packet 全局形态 ID（导入时由 formIdMap 重映射为本地 DB ID）
  - 属性克制表使用洛克王国 18 属性（与 damage_core 的 fullTypeChart 一致）
  - learn_method 取值：level_up（基础）/skill_stone（技能石）/bloodline（血脉）/legend（传说）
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

# ── 洛克王国 18 属性克制表（与 damage_core 的 fullTypeChart 完全一致）──
# 权威来源：loy_showdown/packages/damage_core/lib/src/type_chart.dart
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
    # 光：克制恶/幽，被火/草/冰抵抗
    "light": {"dark": 2.0, "ghost": 2.0, "fire": 0.5, "grass": 0.5, "ice": 0.5},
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
    # 机械：克制地/冰/萌，被火/水/电抵抗
    "machine": {"ground": 2.0, "ice": 2.0, "cute": 2.0,
                "fire": 0.5, "water": 0.5, "electric": 0.5},
    # 幻：克制毒/武，被光/机械/幻抵抗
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
    # 首领形态识别：form_name 含"首领"即视为首领形态
    if form_name and "首领" in form_name:
        # 已经是 leader 系列的保持原值（支持 'leader' / 'variant_leader'）
        if form_type.endswith("leader"):
            return form_type
        # variant/default 但 form_name 是首领形态 → 修正为 leader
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

    标准值原样返回（base/level_up/skill_stone/stone/bloodline/legend），
    未知值原样返回（不丢弃，便于后续排查）。
    """
    if not method:
        return "level_up"
    mapping = {
        # pak-public-kit 原始值 → 标准值
        "level": "level_up",
        "machine": "skill_stone",
        "blood": "bloodline",
        # 标准值原样返回
        "base": "base",
        "level_up": "level_up",
        "skill_stone": "skill_stone",
        "stone": "stone",
        "bloodline": "bloodline",
        "legend": "legend",
    }
    return mapping.get(method, method)


def export_skills(conn):
    """导出技能表。

    自动检测列是否存在（兼容未运行 migrate_skills_flags.py 的旧数据库）。
    缺失的标志位列使用默认值填充。

    2026-07-20 修复：过滤 usage='passive' 的特性数据。
    数据库 skills 表中混入了 115 个 usage='passive' 的特性数据（如"GM被动"、
    "光之精灵"、"勇敢"等），这些不是技能而是特性，不应出现在技能图鉴中。
    导出时通过 WHERE COALESCE(usage, 'active') != 'passive' 过滤掉。
    客户端 LightweightPacketImporter 导入时，pet_form_skills 中引用这些
    被过滤技能的关联会因 skillMap 中找不到对应 skill_uid 而被自动跳过
    （_formRowToModel 中的 `if (skillRow == null) continue;` 兜底）。
    """
    # 检测实际存在的列
    cur = conn.execute("PRAGMA table_info(skills)")
    existing_cols = {row["name"] for row in cur.fetchall()}

    # 标志位列（migrate_skills_flags.py 添加，旧数据库可能缺失）
    flag_cols = {
        "counter_type": "counter_type",
        "has_effects": "has_effects",
        "transmission": "transmission",
        "has_burst": "has_burst",
        "is_combo": "is_combo",
        "is_interrupt": "is_interrupt",
        "is_charge_skill": "is_charge_skill",
        "is_common": "is_common",
        # v41 新增：真实技能标记（can_changed=1 或 is_common=1 → True）
        "is_real_skill": "is_real_skill",
    }
    present_flags = {k for k, v in flag_cols.items() if v in existing_cols}

    # qiao_bian_scope 列（v33 新增，旧数据库可能缺失）
    has_qiao_bian_scope = "qiao_bian_scope" in existing_cols

    # 构建查询列列表（只查询存在的列）
    base_cols = [
        "id", "name", "type", "category", "usage", "cost_base",
        "cost_turn_reduction", "power_type", "power_value", "power_description",
        "defense_damage_reduction", "counter_damage_multiplier",
        "counter_power_bonus", "counter_hit_multiplier", "counter_hit_override",
        "max_hits", "priority", "description",
    ]
    query_cols = base_cols + [f for f in flag_cols if f in present_flags]
    if has_qiao_bian_scope:
        query_cols.append("qiao_bian_scope")
    col_str = ", ".join(query_cols)

    cur = conn.execute(
        f"SELECT {col_str} FROM skills "
        "WHERE COALESCE(usage, 'active') != 'passive' "
        "ORDER BY id"
    )
    skills = []
    for row in cur.fetchall():
        skill = {
            "id": row["id"],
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
            # 标志位：缺失列用默认值
            "counter_type": row["counter_type"] if "counter_type" in present_flags else "none",
            "counter_damage_multiplier": row["counter_damage_multiplier"] or 1.0,
            "counter_power_bonus": row["counter_power_bonus"] or 0,
            "counter_hit_multiplier": row["counter_hit_multiplier"] or 1.0,
            "counter_hit_override": row["counter_hit_override"],
            "defense_damage_reduction": row["defense_damage_reduction"] or 0.0,
            "has_additional_effects": bool(row["has_effects"]) if "has_effects" in present_flags else False,
            "transmission": row["transmission"] if "transmission" in present_flags else 0,
            "has_burst": bool(row["has_burst"]) if "has_burst" in present_flags else False,
            "is_combo": bool(row["is_combo"]) if "is_combo" in present_flags else False,
            "is_interrupt": bool(row["is_interrupt"]) if "is_interrupt" in present_flags else False,
            "is_charge_skill": bool(row["is_charge_skill"]) if "is_charge_skill" in present_flags else False,
            "is_common": bool(row["is_common"]) if "is_common" in present_flags else False,
            # v41 新增：真实技能标记（默认 True，与 DB DEFAULT 1 一致；
            # 客户端导入后用此字段过滤技能图鉴，仅展示真实技能）
            "is_real_skill": bool(row["is_real_skill"]) if "is_real_skill" in present_flags else True,
        }
        # qiao_bian_scope：DB 存储 JSON 字符串，导出为 JSON 对象（null 不导出）
        if has_qiao_bian_scope and row["qiao_bian_scope"]:
            import json as _json
            skill["qiao_bian_scope"] = _json.loads(row["qiao_bian_scope"])
        if row["power_type"] is not None:
            skill["power"] = {
                "type": row["power_type"],
                "value": row["power_value"],
                "description": row["power_description"],
            }
        skills.append(skill)
    return skills


def export_pets(conn):
    """导出精灵+形态列表（按 pokedex_no 分组，schema 6.0）。

    形态 ID 策略：使用全局唯一 ID（从 1 开始递增，跨所有宠物）。
    这样 evolves_from_id 可以明确引用任意形态，避免 per-pet ID 的歧义。
    导入时由 packet_importer 通过 formIdMap 重映射为本地 DB ID。

    schema 2.0 新增：
      - 每个形态包含 pet_name（leader 形态为首领化名）
      - skills 为 List<{skill_id, learn_method, learn_level}>，保留学习方式
      - 资源字段：has_shiny/obtainable/sprite_url/shiny_sprite_url/icon_url/bwiki_link

    schema 6.0 新增：
      - 身高体重字段：height_min/height_max/weight_min/weight_max（float，可能为 null）
      - 备用字段：star_value/review_price/stat_total（int，可能为 null）
                  gender_ratio/egg_group/talent_list/topic_list（string，可能为 null）
      - null 值在 JSON 中输出为 null（不转为 0 或空字符串）

    列存在检测：新字段通过 ALTER TABLE 添加，旧数据库可能缺失。
    缺失列使用 None 填充，保证脚本兼容性（与 export_skills 一致）。
    """
    # 检测 pet_forms 实际存在的列（兼容未运行 migrate_schema 的旧数据库）
    cur = conn.execute("PRAGMA table_info(pet_forms)")
    existing_cols = {row["name"] for row in cur.fetchall()}

    # 基础列（建表时即存在，始终可用）
    base_cols = [
        "id", "pokedex_no", "pet_name", "form_name", "form_type",
        "primary_type", "secondary_type", "family_id", "pet_type", "description",
        "evolution_stage", "evolves_from_id", "evolve_level", "evolve_condition",
        "hp", "attack", "magic_attack", "defense", "magic_defense", "speed",
        "trait_name", "trait_description",
        "has_shiny", "obtainable", "sprite_url", "shiny_sprite_url",
        "icon_url", "bwiki_link",
    ]

    # schema 6.0 新增列（通过 ALTER TABLE 添加，旧数据库可能缺失）
    # 身高体重（REAL）+ 备用字段（INTEGER/TEXT）
    new_cols = [
        "height_min", "height_max", "weight_min", "weight_max",
        "star_value", "review_price", "stat_total",
        "gender_ratio", "egg_group", "talent_list", "topic_list",
    ]
    present_new_cols = {c for c in new_cols if c in existing_cols}

    # 构建查询列列表（只查询存在的列）
    query_cols = base_cols + [c for c in new_cols if c in present_new_cols]
    col_str = ", ".join(query_cols)

    # 查询所有形态，按 pokedex_no 和 evolution_stage 排序
    cur = conn.execute(f"""
        SELECT {col_str}
        FROM pet_forms
        WHERE is_used = 1
        ORDER BY pokedex_no, evolution_stage, id
    """)

    all_rows = cur.fetchall()

    # 第一遍：为每个 DB 形态分配全局唯一 ID（packet 内的形态 ID）
    # 映射：DB pet_forms.id → packet 全局形态 ID
    db_id_to_packet_id = {}
    global_form_counter = 1
    for row in all_rows:
        db_id_to_packet_id[row["id"]] = global_form_counter
        global_form_counter += 1

    # 第二遍：按 pokedex_no 分组构建 pet 列表
    pets_map = {}  # pokedex_no → pet dict

    for row in all_rows:
        pokedex_no = row["pokedex_no"]

        if pokedex_no not in pets_map:
            # 取 default 形态的 pet_name 作为物种名（更可靠）
            # 若 default 形态不存在，则取第一次出现的 pet_name
            default_name = row["pet_name"]
            for r in all_rows:
                if r["pokedex_no"] == pokedex_no and r["form_type"] == "default":
                    default_name = r["pet_name"]
                    break
            pets_map[pokedex_no] = {
                "id": pokedex_no,
                "name": default_name,
                "family_id": row["family_id"],
                "pet_type": row["pet_type"],
                "forms": [],
            }

        # 全局形态 ID（跨所有宠物唯一）
        packet_form_id = db_id_to_packet_id[row["id"]]

        # 查询该形态的技能列表（含学习方式，schema 2.0）
        # 2026-07-20 修复：learn_method 通过 _normalize_learn_method 规范化为
        # 客户端期望的标准值（level_up/skill_stone/bloodline），避免数据库
        # 原始值（level/machine/blood）导致客户端技能池显示为空。
        skill_cur = conn.execute(
            "SELECT skill_id, learn_method, learn_level "
            "FROM pet_form_skills WHERE pet_form_id = ? "
            "ORDER BY learn_method, skill_id",
            (row["id"],),
        )
        skills = [
            {
                "skill_id": r["skill_id"],
                "learn_method": _normalize_learn_method(r["learn_method"]),
                "learn_level": r["learn_level"],
            }
            for r in skill_cur.fetchall()
        ]

        # 进化来源：将 DB 全局 ID 重映射为 packet 全局形态 ID
        db_evolves_from = row["evolves_from_id"]
        packet_evolves_from = None
        if db_evolves_from is not None:
            packet_evolves_from = db_id_to_packet_id.get(db_evolves_from)
            if packet_evolves_from is None:
                # 目标形态可能被 is_used=0 过滤掉，记录警告
                print(f"警告：pokedex_no={pokedex_no} 的 evolves_from_id={db_evolves_from} "
                      f"指向的形态不在导出范围内（可能 is_used=0），已置空",
                      file=sys.stderr)

        form = {
            "id": packet_form_id,
            # schema 2.0：形态层保留 pet_name（leader 形态为首领化名）
            "pet_name": row["pet_name"],
            "form_name": row["form_name"],
            # 2026-07-20 修复：通过 _normalize_form_type 规范化 form_type。
            # 数据库中 24 个首领形态的 form_type 被错误标记为 'variant'，
            # 此处根据 form_name 含"首领"修正为 'leader'，确保客户端
            # _buildPet 正确将其归入 leaderForms（不参与速度线排行）。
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
            # schema 2.0：技能列表含学习方式
            "skills": skills,
            "evolution_stage": row["evolution_stage"],
            "evolves_from_id": packet_evolves_from,
            "evolve_level": row["evolve_level"],
            "evolve_condition": row["evolve_condition"],
            "description": row["description"] or "",
            # schema 2.0：资源字段
            "has_shiny": bool(row["has_shiny"]),
            "obtainable": bool(row["obtainable"]),
            "sprite_url": row["sprite_url"],
            "shiny_sprite_url": row["shiny_sprite_url"],
            "icon_url": row["icon_url"],
            "bwiki_link": row["bwiki_link"],
            # schema 6.0：身高体重（单位：身高 M，体重 KG，可能为 null）
            "height_min": row["height_min"] if "height_min" in present_new_cols else None,
            "height_max": row["height_max"] if "height_max" in present_new_cols else None,
            "weight_min": row["weight_min"] if "weight_min" in present_new_cols else None,
            "weight_max": row["weight_max"] if "weight_max" in present_new_cols else None,
            # schema 6.0：备用字段（Bwiki 页面抓取，暂未用于 UI 显示，可能为 null）
            # talent_list/topic_list 在 DB 中存储为 JSON 字符串，导出为原始 string
            "star_value": row["star_value"] if "star_value" in present_new_cols else None,
            "review_price": row["review_price"] if "review_price" in present_new_cols else None,
            "stat_total": row["stat_total"] if "stat_total" in present_new_cols else None,
            "gender_ratio": row["gender_ratio"] if "gender_ratio" in present_new_cols else None,
            "egg_group": row["egg_group"] if "egg_group" in present_new_cols else None,
            "talent_list": row["talent_list"] if "talent_list" in present_new_cols else None,
            "topic_list": row["topic_list"] if "topic_list" in present_new_cols else None,
        }
        if row["trait_name"]:
            form["trait"] = {
                "name": row["trait_name"],
                "description": row["trait_description"] or "",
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
    """生成数据包元信息（schema 6.0）。

    schema 6.0 在 5.0 基础上新增：
    - asset_base_url: COS 对象存储基础 URL（从 pack_config.json 读取）
      未配置时为 null，assets 数组为空（向后兼容）
    - assets 数组由 main() 在构建资源清单后写入，本函数仅生成基础字段

    schema 5.0 在 4.0 基础上新增 files 文件级清单数组（path/sha256/size/category），
    供客户端增量热更新做文件级 diff。files 数组由 main() 在 manifest 落盘后
    二次计算写入（处理 manifest 自身哈希的自引用），本函数仅生成基础字段。

    schema 4.0 字段（与 pack_active_pack.py 的校验对齐）：
    - pack_family_id: 反向域名格式，标识数据包家族
    - pack_version: X.Y.Z 语义化版本
    - build_id: 构建号（YYYYMMDDHHMMSS 本地时区时间戳）。D6 决策——
      仅在数据内容变化时更新，内容不变则保留现有值；与服务端
      PackVersionRecord.buildId 及客户端 app_meta.active_pack_build_id 语义一致。
    - min_app_version: 数据包要求的最低 App 版本（从 pack_config.json 读取）

    版本号 / build_id 保留策略：
    - 读取现有 manifest.json 的 pack_family_id / pack_version / build_id
    - 若现有 manifest 不存在或字段缺失，使用默认值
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
    default_version = "1.0.0"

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
        "description": f"从 {Path(db_path).name} 导出的完整精灵+技能数据包",
        "schema_version": "6.0",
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
    for name in ("pets.json", "skills.json", "type_chart.json"):
        path = out_dir / name
        if not path.exists():
            continue
        sha = hashlib.sha256(path.read_bytes()).hexdigest()
        size = path.stat().st_size
        files.append({"path": name, "sha256": sha, "size": size, "category": "data"})
    return files


# ── schema 6.0：COS 资源清单配置 ──

# 需要扫描的资源子目录（相对于 assets/ 根目录）
# path 字段为相对于 asset_base_url 的路径（不含前导 /）
ASSET_SUBDIRS = [
    "sprites/pets",       # 精灵战斗立绘
    "icons/skills",       # 技能图标
    "icons/pets/head",    # 精灵头像图标
]

# 支持的图片文件扩展名
IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".gif", ".webp"}


def build_asset_manifest(assets_dir: Path) -> list:
    """构建 COS 资源清单（schema 6.0 新增）。

    扫描 assets 目录下的图片资源子目录，为每个文件生成清单条目。
    客户端据此从 COS 拉取图片资源，实现 JSON 数据 + 图片资源的一体化热更新。

    返回格式：[{path, sha256, size, category}, ...]
    - path: 相对于 asset_base_url 的路径（不含前导 /，使用正斜杠）
      例如 "sprites/pets/九尾狐.png"、"icons/skills/JN_huaxiang.png"
    - sha256: 文件内容 SHA-256（64位十六进制小写）
    - size: 文件字节数
    - category: "asset"（图片资源文件）

    设计决策：
    - 图片资源不打包进 ZIP（pack_active_pack.py 只打包 active_pack 目录下的 JSON 文件）
    - 资源清单信息写在 manifest.json 的 assets 数组中
    - 图片文件留在 assets/ 目录由 COS 上传脚本处理
    - 目录不存在时跳过（如 icons/pets/head 尚未创建），不报错
    """
    files = []
    for subdir in ASSET_SUBDIRS:
        dir_path = assets_dir / subdir
        if not dir_path.exists():
            continue
        # 递归扫描子目录下所有图片文件（处理可能的嵌套目录）
        for file_path in sorted(dir_path.rglob("*")):
            if not file_path.is_file():
                continue
            if file_path.suffix.lower() not in IMAGE_EXTENSIONS:
                continue
            # 计算相对于 assets 根目录的路径，统一使用正斜杠（跨平台兼容）
            rel_path = file_path.relative_to(assets_dir)
            rel_path_str = str(rel_path).replace("\\", "/")
            sha = hashlib.sha256(file_path.read_bytes()).hexdigest()
            size = file_path.stat().st_size
            files.append({
                "path": rel_path_str,
                "sha256": sha,
                "size": size,
                "category": "asset",
            })
    return files


def _bump_patch_version(version: str) -> str:
    """递增语义化版本的修订号（Z+1）。

    输入 "1.0.2" → 输出 "1.0.3"
    输入 "1.0" → 输出 "1.0.1"
    输入 "1" → 输出 "1.0.1"
    输入无效格式 → 输出 "1.0.1"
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
        return "1.0.1"


def export_type_chart():
    """生成标准属性克制表。"""
    return {"chart": STANDARD_TYPE_CHART}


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
    # 默认输出目录：与 pack_active_pack.py 的 DEFAULT_PACK_DIR 保持一致
    # 使用 __file__ 计算绝对路径，避免 CWD 不同导致路径解析错误
    _default_out = str(Path(__file__).resolve().parent.parent / 'loy_pack_workspace' / 'active_pack')

    parser = argparse.ArgumentParser(description="从 SQLite 导出为 JSON 数据包（支持增量导出）")
    parser.add_argument("--db", default="loy_showdown.sqlite", help="数据库路径")
    parser.add_argument("--out", default=_default_out, help=f"输出目录（默认 {_default_out}）")
    parser.add_argument("--incremental", action="store_true", default=True,
                        help="增量导出：仅重写内容变化的文件（默认启用）")
    parser.add_argument("--force", action="store_true",
                        help="强制全量导出：忽略缓存状态，重写所有文件")
    args = parser.parse_args()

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

    print(f"正在从 {db_path} 导出数据...")

    # 连接数据库（启用外键和行工厂）
    conn = sqlite3.connect(str(db_path))
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")

    try:
        # 导出各部分
        skills = export_skills(conn)
        print(f"  技能: {len(skills)} 条")

        pets = export_pets(conn)
        form_count = sum(len(p["forms"]) for p in pets)
        print(f"  精灵: {len(pets)} 只 ({form_count} 个形态)")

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

    # 构建文件数据映射
    files = {
        "manifest.json": manifest,
        "pets.json": {"pets": pets},
        "skills.json": {"skills": skills},
        "type_chart.json": type_chart,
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

        # 写入文件
        path = out_dir / name
        with open(path, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
        new_state["files"][name]["size"] = path.stat().st_size
        print(f"  {name}: 已写入 ({path.stat().st_size:,} 字节)")
        written += 1

        # 跟踪核心数据文件是否被重写（用于版本号递增）
        if name in ("pets.json", "skills.json"):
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
    print(f"  manifest.json: schema 6.0，含 {len(file_manifest)} 个数据文件 + "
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
    print(f"  可用 Loy Pack Editor 打开此目录进行编辑")
    print(f"  或用 Loy Showdown App 导入此目录")


if __name__ == "__main__":
    main()
