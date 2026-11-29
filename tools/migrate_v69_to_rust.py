#!/usr/bin/env python3
"""v69 seed.db → Rust schema seed_rust.db 迁移脚本。

背景（ADR-003 Phase 1 子任务 TODO-Data-Pipeline 的收敛落地）：
- 权威种子库 `assets/seed_data/seed.db` 为 Flutter Drift v69 schema（uid 字符串键，
  `game_skill_id`/`power_value`/`cost_base` 等列名，无技能学习表）。
- Rust Core（rusqlite）统一使用 `assets/seed_data/seed_rust.db`：整数主键 +
  `form_uid` 业务键（保留） + `pet_form_skills` 学习表（新增）。
- 本脚本将 v69 全量数据迁移为 Rust schema 产物，可重复执行（输出文件先删除）。

数据安全（codereview 4.2）：
- 写库在单事务中执行，异常自动 ROLLBACK（不变更源库，只产出新库）。
- 红线字段（pokedex_no / pet_name / form_name / primary_type / secondary_type）
  原样复制，不修改。
- 特性/词条表按 UNIQUE 约束做首条去重（保留最小 id）。

用法：
    python tools/migrate_v69_to_rust.py
"""
import os
import sqlite3
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "assets", "seed_data", "seed.db")
DST = os.path.join(ROOT, "assets", "seed_data", "seed_rust.db")

# 与 core/data-pipeline/src/schema/mod.rs::run_migrations 保持一致
# 2026-08-24 补列（处理 Android 数据契约缺口）：
# - pet_forms 补：form_type / packet_form_id / game_pet_id / semantic_form_id /
#   obtainable / has_shiny / is_primary_form / sprite_url / icon_url（对齐 Flutter v69 schema）
# - skills 补：skill_uid / power_type / power_description（defense/counter 系列列原本已存在，
#   但迁移 INSERT 未写入 → 52 条应对技能效果数据丢失，本次修复）
#
# 2026-09-13 修复「DDL 建了列、INSERT 未写」的漏列（源库 dev/seed 本身无这些列）：
# - pet_forms.is_leader_form：**本次补写**，由 form_type 派生
#   （`form_type LIKE '%leader'` → 1，否则 0）。口径同 battle-server
#   `FormRow::form_type()`（core/battle-server/src/routes/pokedex.rs）与 Android
#   `PetRepository.kt`。不补则全部首领形态被误判 default/variant（FFI 4 处、
#   battle-server 多处 `COALESCE(is_leader_form,0)` 消费）。
# - pet_forms.leader_trait_name：**保持 NULL（by-design）**。FFI / battle-server 均以
#   查询期子查询派生（`evolves_from_uid → form_type LIKE '%leader'` 的唯一 trait_name），
#   物理列无权威源；台账 DBT-DATA-004 已登记。
# - pet_forms.is_boss_form / form_index / base_form_id：**保持 DDL 默认（0/0/NULL）**。
#   dev/seed 源库与 packet JSON（assets/seed_data/pets.json）均无这三个字段，
#   无权威来源；form_index 亦不可用 pet_evolution_chain.sort_order 派生
#   （lord 分支 sort_order=1，非阶段位次语义）。登记为数据债（见 docs/数据债台账.md）。
# - traits.is_permanent / is_leader_trait / initial_energy / energy_cap / initial_hp_percent：
#   **保持 DDL 默认（0/0/NULL）**。dev/seed traits 表仅 6 列，无这 5 列来源；
#   领袖特性的规则数值真相源是 Rust 引擎 `TraitRegistry::default_registry()`（L1-018），
#   不在 DB。admin_data.rs traits 列表 API 会读 is_permanent / is_leader_trait
#   （当前恒 0）；登记为数据债。
#
# 2026-09-14 补列（术语按官方编号反查，修复「所有名词点不出解释」）：
# - term_glossaries.official_desc_id：官方术语编号（= 正文标记 `<desc_id=N>` 的 N）。
#   原 DDL / INSERT 双遗漏 → 产物库无该列 → 客户端按 desc_id 反查术语全部落空
#   （技能 / 精灵正文标记 **100% 是 `<desc_id=N>` 形态**，按 term_uid 匹配不到），
#   表现为所有名词（含既有「选择」「应对攻击」）点击都弹不出解释。
#   源库 seed.db 221/221 已填充；源库缺列时降级为 NULL（不中断迁移）。
DDL = """
CREATE TABLE IF NOT EXISTS pet_forms (
    id INTEGER PRIMARY KEY,
    form_uid TEXT,
    pokedex_no INTEGER NOT NULL,
    pet_name TEXT NOT NULL,
    form_name TEXT NOT NULL,
    primary_type TEXT NOT NULL,
    secondary_type TEXT,
    hp INTEGER NOT NULL,
    attack INTEGER NOT NULL,
    magic_attack INTEGER NOT NULL,
    defense INTEGER NOT NULL,
    magic_defense INTEGER NOT NULL,
    speed INTEGER NOT NULL,
    trait_name TEXT,
    leader_trait_name TEXT,
    is_leader_form INTEGER DEFAULT 0,
    is_boss_form INTEGER DEFAULT 0,
    form_index INTEGER DEFAULT 0,
    base_form_id INTEGER,
    description TEXT DEFAULT '',
    evolves_from_uid TEXT,
    family_id TEXT DEFAULT '',
    evolution_stage INTEGER DEFAULT 0,
    height_min REAL,
    height_max REAL,
    weight_min REAL,
    weight_max REAL,
    form_type TEXT DEFAULT 'default',
    packet_form_id INTEGER,
    game_pet_id INTEGER,
    semantic_form_id TEXT DEFAULT '',
    obtainable INTEGER DEFAULT 1,
    has_shiny INTEGER DEFAULT 0,
    is_primary_form INTEGER DEFAULT 0,
    sprite_url TEXT,
    icon_url TEXT,
    -- ADR-035（2026-08-31）契约补齐：图鉴扩展字段（旧 seed.db 实拷，distribution 保持原值）
    distribution TEXT,
    star_value INTEGER DEFAULT 0,
    review_price INTEGER DEFAULT 0,
    stat_total INTEGER DEFAULT 0,
    gender_ratio TEXT DEFAULT '',
    egg_group TEXT DEFAULT '',
    talent_list TEXT DEFAULT '[]',
    topic_list TEXT DEFAULT '[]',
    -- 2026-09-01 契约补齐：进化条件（旧 seed.db pet_form_manual_overrides 实拷，
    -- 手工/Bwiki 维护；空 = 无进化条件/未知）
    evolve_level TEXT DEFAULT '',
    evolve_condition TEXT DEFAULT '',
    -- ADR-262（2026-11-03）：精灵↔特性的唯一关联键（源库 pet_forms.trait_uid 真值透传）。
    -- 同名不同效果的特性（「游戏的本质」1~6 / 1~20）靠本列区分；trait_name 仅兜底。
    trait_uid TEXT
);
CREATE TABLE IF NOT EXISTS skills (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    power INTEGER NOT NULL DEFAULT 0,
    type TEXT NOT NULL,
    category TEXT NOT NULL,
    priority INTEGER DEFAULT 0,
    cost INTEGER DEFAULT 0,
    max_hits INTEGER,
    has_additional_effects INTEGER DEFAULT 0,
    transmission INTEGER DEFAULT 0,
    has_burst INTEGER DEFAULT 0,
    counter_type TEXT DEFAULT 'none',
    defense_damage_reduction REAL DEFAULT 0.0,
    counter_damage_multiplier REAL DEFAULT 1.0,
    counter_power_bonus INTEGER DEFAULT 0,
    counter_hit_multiplier REAL DEFAULT 1.0,
    counter_hit_override INTEGER,
    is_combo INTEGER DEFAULT 0,
    is_interrupt INTEGER DEFAULT 0,
    is_charge_skill INTEGER DEFAULT 0,
    is_swift INTEGER DEFAULT 0,
    is_common INTEGER DEFAULT 0,
    description TEXT DEFAULT '',
    skill_uid TEXT,
    power_type TEXT,
    power_description TEXT DEFAULT '',
    -- ADR-035（2026-08-31）契约补齐：技能判定字段（旧 seed.db 实拷）
    usage TEXT DEFAULT 'active',
    cost_turn_reduction INTEGER DEFAULT 0,
    icon_path TEXT DEFAULT '',
    notes TEXT DEFAULT '',
    is_real_skill INTEGER DEFAULT 1,
    is_effect_container INTEGER DEFAULT 0,
    -- 2026-09-21 新增：巧变范围（JSON 字符串，形状 {type, category, special}；
    -- 空串 = 非巧变技能）。消费方：core/ffi SkillRow → Android，
    -- 快照 DTO boundary-common::SnapSkill → 本地对战引擎。
    qiao_bian_scope TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS traits (
    id INTEGER PRIMARY KEY,
    -- ADR-262（2026-11-03）：name 不再 UNIQUE —— 特性身份 = id，同名可对应多个不同
    -- 效果的独立实体（实证「游戏的本质」滴溜豚 1~6 / 滴廿豚 1~20）。拆分由生成链尾部
    -- 的 tools/migrate_trait_identity.py 负责（同批调用，见本文件 main）。
    name TEXT NOT NULL,
    description TEXT DEFAULT '',
    is_permanent INTEGER DEFAULT 0,
    is_leader_trait INTEGER DEFAULT 0,
    initial_energy INTEGER,
    energy_cap INTEGER,
    initial_hp_percent REAL,
    trait_uid TEXT,
    -- ADR-035（2026-08-31）契约补齐：特性判定字段（旧 seed.db 实拷）
    is_effect_container INTEGER DEFAULT 0,
    -- 2026-09-13 契约补齐：特性图标资源路径（旧 seed.db 实拷，格式
    -- assets/images/icons/traits/trait_<拼音>.webp；Web 去 assets/ 前缀直用）
    icon_id TEXT DEFAULT '',
    -- ADR-262：身份来源。game = 游戏真值 id；derived = 真值未知的占位派生行（须登记数据债）
    id_source TEXT DEFAULT 'game'
);
CREATE TABLE IF NOT EXISTS type_chart (
    attack_type TEXT NOT NULL,
    defend_type TEXT NOT NULL,
    multiplier REAL NOT NULL,
    PRIMARY KEY (attack_type, defend_type)
);
CREATE TABLE IF NOT EXISTS resonance_magics (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT DEFAULT '',
    magic_type TEXT NOT NULL,
    max_uses INTEGER DEFAULT 1,
    cooldown INTEGER DEFAULT 0,
    player_magic_id INTEGER,
    skill_id INTEGER,
    is_released INTEGER DEFAULT 0,
    sort_order INTEGER,
    target_blood_limit TEXT,
    icon_local_path TEXT,
    notes TEXT
);
CREATE TABLE IF NOT EXISTS skill_effects (
    id INTEGER PRIMARY KEY,
    skill_uid TEXT NOT NULL,
    effect_index INTEGER NOT NULL,
    effect_label TEXT DEFAULT '',
    effect_text TEXT NOT NULL,
    effect_types TEXT DEFAULT '[]'
);
CREATE TABLE IF NOT EXISTS trait_effects (
    id INTEGER PRIMARY KEY,
    trait_uid TEXT NOT NULL,
    effect_index INTEGER NOT NULL,
    effect_label TEXT DEFAULT '',
    effect_text TEXT NOT NULL,
    effect_types TEXT DEFAULT '[]'
);
CREATE TABLE IF NOT EXISTS term_glossaries (
    id INTEGER PRIMARY KEY,
    term TEXT NOT NULL UNIQUE,
    definition TEXT NOT NULL,
    category TEXT DEFAULT '',
    uid TEXT DEFAULT '',
    display_group TEXT DEFAULT '',
    is_real_term INTEGER DEFAULT 1,
    alias TEXT DEFAULT '',
    related_uids TEXT DEFAULT '',
    icon_path TEXT DEFAULT '',
    -- 官方术语编号（= 正文标记 <desc_id=N> 的 N），源库 221/221 已填充
    official_desc_id INTEGER
);
CREATE TABLE IF NOT EXISTS pet_form_skills (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    form_id INTEGER NOT NULL,
    skill_id INTEGER NOT NULL,
    learn_method TEXT DEFAULT 'level_up',
    learn_level INTEGER DEFAULT 1,
    FOREIGN KEY (form_id) REFERENCES pet_forms(id),
    FOREIGN KEY (skill_id) REFERENCES skills(id)
);
CREATE INDEX IF NOT EXISTS idx_pet_forms_pokedex ON pet_forms(pokedex_no);
CREATE INDEX IF NOT EXISTS idx_skills_by_form ON pet_form_skills(form_id);
"""


def p(msg):
    print(f"[migrate] {msg}", flush=True)


def migrate():
    t0 = time.time()
    src = sqlite3.connect(SRC)
    if os.path.exists(DST):
        os.remove(DST)
    dst = sqlite3.connect(DST)
    dst.execute("PRAGMA journal_mode=WAL")
    try:
        dst.executescript(DDL)

        # ── 入向进化条件映射（pet_evolution_chain，2026-09-13 起为唯一权威源） ──
        # pet_forms.evolve_level/evolve_condition 表示「进化到本形态」的入向条件，
        # 由 pet_evolution_chain 中 is_current=1（标记本页自身形态）那一行派生；
        # 同一形态若在多个分支出现，优先取条件非空者（基形态条件为空属正常）。
        # 旧 seed.db 缺该表时降级为空映射（两列留空），不中断迁移。
        evo_map = {}
        try:
            chain_rows = src.execute(
                "SELECT form_uid, branch, sort_order, evolve_level, evolve_condition "
                "FROM pet_evolution_chain WHERE is_current = 1 "
                "ORDER BY form_uid, branch, sort_order"
            ).fetchall()
            for cu, _branch, _so, lvl, cond in chain_rows:
                lvl = lvl or ''
                cond = cond or ''
                prev = evo_map.get(cu)
                if prev is None or (not prev[0] and not prev[1] and (lvl or cond)):
                    evo_map[cu] = (lvl, cond)
        except sqlite3.OperationalError as e:
            if 'no such table' in str(e).lower():
                p('警告：seed.db 缺 pet_evolution_chain 表，evolve_level/evolve_condition 留空')
            else:
                raise

        # ── pet_forms（id 按 pokedex_no + 排序生成稳定自增；form_uid 业务键保留） ──
        # 扩展字段（2026-08-21，批次 6 收敛）：description / evolves_from_uid / family_id /
        # evolution_stage / height_min~max / weight_min~max——解锁 pet_list 特征筛选、
        # pet_detail 基本信息与进化链（数据源：Flutter v69 seed.db 同名字段）。
        # 2026-08-24 补列：form_type / packet_form_id / game_pet_id / semantic_form_id /
        # obtainable / has_shiny / is_primary_form / sprite_url / icon_url（数据契约缺口）。
        # ADR-035（2026-08-31）补列：distribution / star_value / review_price / stat_total /
        # gender_ratio / egg_group / talent_list / topic_list（图鉴扩展字段，旧库实拷）。
        # 2026-09-01 补列：evolve_level / evolve_condition。
        # 2026-09-13 起改由 pet_evolution_chain（唯一权威源）的 is_current 行派生回填
        # （原 pet_form_manual_overrides 不再作为权威；本库保留两列仅为兼容 Android FFI）。
        rows = src.execute(
            """SELECT p.form_uid, p.pokedex_no, p.pet_name, p.form_name, p.primary_type, p.secondary_type,
                      p.hp, p.attack, p.magic_attack, p.defense, p.magic_defense, p.speed, p.trait_name,
                      COALESCE(p.description,''), p.evolves_from_uid, COALESCE(p.family_id,''),
                      COALESCE(p.evolution_stage,0), p.height_min, p.height_max, p.weight_min, p.weight_max,
                      COALESCE(p.form_type,'default'),
                      -- 2026-09-13：is_leader_form 由 form_type 派生（源库无该列；
                      -- 口径同 battle-server FormRow::form_type / Android PetRepository.kt）
                      CASE WHEN COALESCE(p.form_type,'default') LIKE '%leader' THEN 1 ELSE 0 END,
                      p.packet_form_id, p.game_pet_id,
                      COALESCE(p.semantic_form_id,''), COALESCE(p.obtainable,1), COALESCE(p.has_shiny,0),
                      COALESCE(p.is_primary_form,0), p.sprite_url, p.icon_url,
                      p.distribution, COALESCE(p.star_value,0), COALESCE(p.review_price,0),
                      COALESCE(p.stat_total,0), COALESCE(p.gender_ratio,''), COALESCE(p.egg_group,''),
                      COALESCE(p.talent_list,'[]'), COALESCE(p.topic_list,'[]'),
                      -- ADR-262（2026-11-03）：特性身份键直接透传源库真值
                      -- （源库 660/660 已绑 trait_uid；此处丢失会让端上退回按名猜）
                      COALESCE(p.trait_uid,'')
               FROM pet_forms p
               ORDER BY p.pokedex_no, p.form_name"""
        ).fetchall()
        form_uid_to_id = {}
        cur = dst.execute("SELECT COALESCE(MAX(id),0)+1 FROM pet_forms")
        nid = cur.fetchone()[0]
        records = []
        for r in rows:
            # 40 个源列（末位是 ADR-262 的 trait_uid）+ evolve_level/evolve_condition 2 列
            # + id 前缀 = 43 个插入值；trait_uid 在 INSERT 列序中位于最后，故需重排。
            r_vals = tuple(r)
            records.append(
                (nid,) + r_vals[:-1] + evo_map.get(r[0], ('', '')) + (r_vals[-1],)
            )
            form_uid_to_id[r[0]] = nid
            nid += 1
        dst.executemany(
            "INSERT INTO pet_forms (id, form_uid, pokedex_no, pet_name, form_name, primary_type, "
            "secondary_type, hp, attack, magic_attack, defense, magic_defense, speed, trait_name, "
            "description, evolves_from_uid, family_id, evolution_stage, height_min, height_max, "
            "weight_min, weight_max, form_type, is_leader_form, packet_form_id, game_pet_id, "
            "semantic_form_id, obtainable, has_shiny, is_primary_form, sprite_url, icon_url, "
            "distribution, star_value, review_price, stat_total, gender_ratio, egg_group, "
            "talent_list, topic_list, evolve_level, evolve_condition, trait_uid) "
            "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            records,
        )
        p(f"pet_forms: {len(records)}")

        # ── skills（id=game_skill_id，可空字段统一置 0） ──
        # 2026-08-24 补列修复：
        # - 补 skill_uid / power_type / power_description（动态威力技能契约）
        # - 修复 defense/counter 系列未写入 bug（原 INSERT 遗漏 → 52 条应对技能效果数据丢失）
        skill_uid_to_id = {}
        skills = src.execute(
            """SELECT game_skill_id, skill_uid, name, COALESCE(power_value,0), type, category,
                      COALESCE(priority,0), COALESCE(cost_base,0), COALESCE(max_hits,0),
                      COALESCE(has_effects,0), COALESCE(transmission,0), COALESCE(has_burst,0),
                      COALESCE(counter_type,'none'), COALESCE(defense_damage_reduction,0.0),
                      COALESCE(counter_damage_multiplier,1.0), COALESCE(counter_power_bonus,0),
                      COALESCE(counter_hit_multiplier,1.0), counter_hit_override,
                      COALESCE(is_combo,0), COALESCE(is_interrupt,0), COALESCE(is_charge_skill,0),
                      -- 2026-09-21 修复：此处原为字面量 0 —— is_swift 从未被任何环节写入，
                      -- 迅捷技能在引擎侧恒为非迅捷（主动换人入场不自动释放）。
                      -- 源库 seed.db 的 is_swift 列由 tools/backfill_skill_mechanic_flags.py
                      -- 按官方描述文本（术语 desc_id=1005「并带有迅捷的技能」）回填。
                      COALESCE(is_swift,0), COALESCE(is_common,0), COALESCE(description,''), power_type,
                      COALESCE(power_description,''),
                      -- ADR-035（2026-08-31）技能判定字段（旧库实拷）
                      COALESCE(usage,'active'), COALESCE(cost_turn_reduction,0),
                      COALESCE(icon_path,''), COALESCE(notes,''),
                      COALESCE(is_real_skill,1), COALESCE(is_effect_container,0),
                      -- 2026-09-21 新增：巧变范围（JSON 字符串，源库由
                      -- tools/backfill_skill_mechanic_flags.py 按官方描述文本解析回填）
                      COALESCE(qiao_bian_scope,'')
               FROM skills ORDER BY game_skill_id"""
        ).fetchall()
        skill_records = []
        for s in skills:
            sid = s[0]
            assert sid not in skill_uid_to_id, f"game_skill_id 重复: {sid}"
            skill_uid_to_id[s[1]] = sid
            # 注意列序：s[1]=skill_uid 仅用于映射表，INSERT 时移到末尾（skill_uid 列），
            # s[2..23] 与 INSERT 列 name..description 一一对应，s[24]=power_type, s[25]=power_description，
            # s[26..31] = ADR-035 技能判定字段（usage/cost_turn_reduction/icon_path/notes/is_real_skill/is_effect_container），
            # s[32] = qiao_bian_scope（巧变范围 JSON 字符串，2026-09-21 新增）。
            skill_records.append((
                sid, s[2], s[3], s[4], s[5], s[6], s[7], s[8], s[9], s[10], s[11], s[12],
                s[13], s[14], s[15], s[16], s[17], s[18], s[19], s[20], s[21], s[22], s[23],
                s[1], s[24], s[25],
                s[26], s[27], s[28], s[29], s[30], s[31], s[32],
            ))
        dst.executemany(
            "INSERT INTO skills (id, name, power, type, category, priority, cost, max_hits, "
            "has_additional_effects, transmission, has_burst, counter_type, "
            "defense_damage_reduction, counter_damage_multiplier, counter_power_bonus, "
            "counter_hit_multiplier, counter_hit_override, is_combo, is_interrupt, "
            "is_charge_skill, is_swift, is_common, description, skill_uid, power_type, "
            "power_description, usage, cost_turn_reduction, icon_path, notes, "
            "is_real_skill, is_effect_container, qiao_bian_scope) "
            "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            skill_records,
        )
        p(f"skills: {len(skill_records)}")

        # ── traits（ADR-262：name 不再唯一，同名不同效果按 id 各保留一行；
        #    trait_uid 供 trait_effects 关联。冲突仅按 id，不再按 name 丢弃） ──
        # ADR-035（2026-08-31）补列：is_effect_container（旧库实拷，源库缺列时兜底 0）
        # 2026-09-13 补列：icon_id（特性图标资源路径，旧库实拷）——原 DDL/INSERT 双遗漏，
        #   导致新库无该列、Android 端退回冻结 Dart 映射表（51 条缺口），本次修复。
        # 2026-09-13 说明：is_permanent / is_leader_trait / initial_energy / energy_cap /
        #   initial_hp_percent 这 5 列**不写入**（保持 DDL 默认 0/0/NULL）。dev/seed 的
        #   traits 表仅 6 列，无这 5 列来源；领袖特性规则数值真相源为 Rust 引擎
        #   TraitRegistry::default_registry()（L1-018），不在 DB。admin_data.rs traits 列表
        #   API 读 is_permanent / is_leader_trait（恒 0），已登记为数据债。
        dst.executemany(
            "INSERT OR IGNORE INTO traits (id, name, description, trait_uid, is_effect_container, icon_id) "
            "VALUES (?,?,?,?,?,?)",
            src.execute(
                "SELECT trait_id, trait_name, COALESCE(description,''), trait_uid, "
                "COALESCE(is_effect_container,0), COALESCE(icon_id,'') FROM traits "
                "ORDER BY trait_id"
            ).fetchall(),
        )
        n_traits = dst.execute("SELECT COUNT(*) FROM traits").fetchone()[0]
        p(f"traits: {n_traits}（源 {src.execute('SELECT COUNT(*) FROM traits').fetchone()[0]}，UNIQUE 去重后）")

        # ── type_chart ──
        dst.executemany(
            "INSERT OR REPLACE INTO type_chart (attack_type, defend_type, multiplier) VALUES (?,?,?)",
            src.execute("SELECT attacking_type, defending_type, multiplier FROM type_matchups").fetchall(),
        )
        p(f"type_chart: {dst.execute('SELECT COUNT(*) FROM type_chart').fetchone()[0]}")

        # ── resonance_magics（id 即 item_id；补列对齐 Flutter v69 schema：
        #   player_magic_id / skill_id / is_released / sort_order / target_blood_limit /
        #   icon_local_path / notes；magic_type 无对应源列，填 'default' 占位） ──
        dst.executemany(
            "INSERT OR REPLACE INTO resonance_magics "
            "(id, name, description, magic_type, max_uses, cooldown, player_magic_id, skill_id, "
            "is_released, sort_order, target_blood_limit, icon_local_path, notes) "
            "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
            src.execute(
                """SELECT item_id, name, COALESCE(description,''), 'default', COALESCE(max_uses,1),
                          COALESCE(cooldown,0), player_magic_id, skill_id, COALESCE(is_released,0),
                          sort_order, target_blood_limit, icon_local_path, notes
                   FROM resonance_magics"""
            ).fetchall(),
        )
        p(f"resonance_magics: {dst.execute('SELECT COUNT(*) FROM resonance_magics').fetchone()[0]}")

        # ── skill_effects / trait_effects（Flutter v51 结构化效果；skill_uid/trait_uid 已全量迁移可关联） ──
        dst.executemany(
            "INSERT OR REPLACE INTO skill_effects "
            "(id, skill_uid, effect_index, effect_label, effect_text, effect_types) "
            "VALUES (?,?,?,?,?,?)",
            src.execute(
                """SELECT id, skill_uid, effect_index, COALESCE(effect_label,''), effect_text,
                          COALESCE(effect_types,'[]') FROM skill_effects"""
            ).fetchall(),
        )
        p(f"skill_effects: {dst.execute('SELECT COUNT(*) FROM skill_effects').fetchone()[0]}（源 {src.execute('SELECT COUNT(*) FROM skill_effects').fetchone()[0]}）")
        dst.executemany(
            "INSERT OR REPLACE INTO trait_effects "
            "(id, trait_uid, effect_index, effect_label, effect_text, effect_types) "
            "VALUES (?,?,?,?,?,?)",
            src.execute(
                """SELECT id, trait_uid, effect_index, COALESCE(effect_label,''), effect_text,
                          COALESCE(effect_types,'[]') FROM trait_effects"""
            ).fetchall(),
        )
        p(f"trait_effects: {dst.execute('SELECT COUNT(*) FROM trait_effects').fetchone()[0]}（源 {src.execute('SELECT COUNT(*) FROM trait_effects').fetchone()[0]}）")

        # ── term_glossaries（term 唯一，重复保留首个） ──
        # 新增列：uid, display_group, is_real_term, alias, related_uids, icon_path
        # 2026-09-14 补列：official_desc_id（官方术语编号 = 正文标记 `<desc_id=N>` 的 N）。
        #   原 DDL/INSERT 双遗漏 → 产物库无该列 → Android 端按 desc_id 反查术语全部落空
        #   （正文标记 100% 为 <desc_id=N> 形态，按 term_uid 匹配不到），
        #   表现为所有名词点击弹不出解释。源库 seed.db 221/221 已填充。
        #   源库缺列时降级为 NULL（不中断迁移）。
        src_term_cols = {r[1] for r in
                         src.execute("PRAGMA table_info(term_glossaries)").fetchall()}
        official_expr = ('official_desc_id' if 'official_desc_id' in src_term_cols else 'NULL')
        dst.executemany(
            "INSERT OR IGNORE INTO term_glossaries "
            "(term, definition, category, uid, display_group, is_real_term, alias, "
            "related_uids, icon_path, official_desc_id) "
            "VALUES (?,?,?,?,?,?,?,?,?,?)",
            src.execute(
                f"""SELECT term, COALESCE(description,''), COALESCE(category,''),
                          uid, COALESCE(display_group,''), COALESCE(is_real_term,1),
                          COALESCE(alias,''), COALESCE(related_uids,''), COALESCE(icon_path,''),
                          {official_expr}
                   FROM term_glossaries ORDER BY uid"""
            ).fetchall(),
        )
        n_terms = dst.execute("SELECT COUNT(*) FROM term_glossaries").fetchone()[0]
        n_terms_desc = dst.execute(
            "SELECT COUNT(*) FROM term_glossaries WHERE official_desc_id IS NOT NULL"
        ).fetchone()[0]
        p(f"term_glossaries: {n_terms}（源 {src.execute('SELECT COUNT(*) FROM term_glossaries').fetchone()[0]}，"
          f"official_desc_id 非空 {n_terms_desc}）")

        # ── pet_form_skills（uid 关联 → 新库整数 id） ──
        pfs = src.execute(
            """SELECT pfs.pet_form_uid, pfs.skill_uid, COALESCE(pfs.learn_method,'level_up'),
                      COALESCE(pfs.learn_level,1)
               FROM pet_form_skills pfs ORDER BY pfs.pet_form_uid, pfs.learn_level"""
        ).fetchall()
        pfs_records = []
        skipped = 0
        for fu, su, method, level in pfs:
            fid = form_uid_to_id.get(fu)
            sid = skill_uid_to_id.get(su)
            if fid is None or sid is None:
                skipped += 1
                continue
            pfs_records.append((fid, sid, method, level))
        dst.executemany(
            "INSERT INTO pet_form_skills (form_id, skill_id, learn_method, learn_level) VALUES (?,?,?,?)",
            pfs_records,
        )
        p(f"pet_form_skills: {len(pfs_records)}（跳过无法关联 {skipped}）")

        # 2026-11-02 补（历史迁移遗漏）：pet_forms / skills 的 season 列。
        # 客户端（Android ensureSeedDb / Windows resolve_seed_db_path / WASM）读的是
        # seed_rust.db，缺列 ⇒ 全端拿不到赛季（S5 图鉴按赛季标注/筛选直接失效）。
        # 用 ALTER + 按业务键回填，不改既有建表与 INSERT 语句（改动面最小）。
        pf_cols = [r[1] for r in dst.execute("PRAGMA table_info(pet_forms)")]
        if "season" not in pf_cols:
            dst.execute("ALTER TABLE pet_forms ADD COLUMN season TEXT")
            season_rows = src.execute("SELECT form_uid, season FROM pet_forms").fetchall()
            dst.executemany(
                "UPDATE pet_forms SET season=? WHERE form_uid=?",
                [(s, k) for k, s in season_rows],
            )
            p(f"pet_forms.season 补列 + 回填 {len(season_rows)}")

        sk_cols = [r[1] for r in dst.execute("PRAGMA table_info(skills)")]
        if "season" not in sk_cols:
            dst.execute("ALTER TABLE skills ADD COLUMN season TEXT")
            sk_season = src.execute("SELECT name, season FROM skills").fetchall()
            dst.executemany(
                "UPDATE skills SET season=? WHERE name=?",
                [(s, k) for k, s in sk_season],
            )
            p(f"skills.season 补列 + 回填 {len(sk_season)}")

        dst.commit()
    except Exception:
        dst.rollback()
        raise
    finally:
        src.close()
        dst.close()

    # 幂等检验
    check = sqlite3.connect(DST)
    counts = {t: check.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0] for t in
              ["pet_forms", "skills", "traits", "type_chart", "resonance_magics",
               "term_glossaries", "pet_form_skills", "skill_effects", "trait_effects"]}
    check.close()
    p(f"完成：{counts}，耗时 {time.time()-t0:.1f}s → {DST}")

    # ── ADR-262（2026-11-03）生成链尾：特性身份 id 化 ──
    # 源库 seed.db 的 traits.name 仍是唯一口径（同名不同效果会互相覆盖），本步在目标库上
    # 补 pet_forms.trait_uid 关联 + 拆同名不同效果的行（派生行标 id_source='derived'）。
    # 幂等：已拆过则跳过；不改源库。
    try:
        import os as _os
        import sys as _sys

        # tools/ 不在默认 sys.path（脚本按路径直跑），显式加入后再导入同目录模块
        _tools_dir = _os.path.dirname(_os.path.abspath(__file__))
        if _tools_dir not in _sys.path:
            _sys.path.insert(0, _tools_dir)

        import migrate_trait_identity as _tti

        # 该模块用 argparse 读 sys.argv；此处清空参数以免吞入本脚本的参数
        _saved_argv, _sys.argv = _sys.argv, [_sys.argv[0]]
        try:
            rc = _tti.main()
        finally:
            _sys.argv = _saved_argv
        p(f"ADR-262 特性身份迁移：rc={rc}")
    except SystemExit:
        pass
    except Exception as exc:  # noqa: BLE001 —— 生成链不因后置步骤中断
        p(f"[warn] ADR-262 特性身份迁移民失败（可单独重跑 tools/migrate_trait_identity.py）：{exc}")


if __name__ == "__main__":
    migrate()