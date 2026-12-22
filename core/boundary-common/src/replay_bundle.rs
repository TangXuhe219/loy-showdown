//! 回放包构建单点（**ADR-434 §13 T1**）：`battle_session_replay/v1` 的唯一装配实现。
//!
//! ## 职责边界
//!
//! - **本模块只做装配**：输入 = 已提取的静态种子、逐回合动作（喂引擎的那条）、逐回合观测
//!   （`ReplayFacts`，由 `replay_facts_probe` / `battle_core::replay_facts` 单点产出）；
//! - **不解析协议字节、不驱动引擎**；解析仍归 `protocol-wire`，驱动归 `battle-core`（T2）；
//! - 契约类型来自 `battle-record::session_replay`（纯契约层，零内部依赖）。
//!
//! ## `comparable` 的机械定义（T1）
//!
//! - `input_complete`：本回合两侧都有动作且来源均为 `Observed`（有观测动作但映射失败时
//!   探针会喂兜底动作、`source=Fallback`，同样不算完整）；
//! - `measurement_complete`：六维已注入 ∧ 克制表非中性 ∧ 能量初值来自协议（v1 现状恒 false，
//!   如实反映测量受限；报告按 `reasons` 计数）；
//! - `observations_complete`：本回合双方在场位均观测到 ∧ 采集不是从局中开始
//!   （局中开始时，采集窗口前已发生的阵亡不可知）；
//! - 任一不满足 ⇒ `ok=false`，原因逐项写入 `reasons`（L1-019，不静默）。

use std::collections::BTreeMap;

use battle_core::models::BattleSkillSpec;
use battle_core::replay_facts::ReplayFacts;
use battle_record::session_replay::{
    ActionKind, ActionRecord, Comparable, EnergyInit, HpMaxObs, HpObs, Initial, Measurement, Meta,
    PetSeed, Provenance, SessionReplay, SideSeed, SkillSeed, SlotRef, Stats6, TurnObserved,
    TurnRecord, TypeChart,
};

/// 技能表：id → `BattleSkillSpec`（探针与 bundle 驱动器共用的单点）。
///
/// `path` 为空时按仓库相对路径取 `assets/seed_data/skills.json`，并按**三表合并**
/// 补缺（ADR-481 D1）：同目录 `skills_game_conf.json` + `skills_game_conf_143_supplement.json`
/// 只补 seed 缺失 id（seed 优先），缺文件静默跳过；显式 `path` = 单表（旧行为）。
/// 合并逻辑单点在 `protocol_wire::skill_table`（与 `battle_replay_gate` 同源）。
/// 返回 `(表, 是否成功加载)`——加载失败不 panic，由调用方在输出里如实登记。
pub fn load_skill_specs(path: Option<&str>) -> (BTreeMap<u64, BattleSkillSpec>, bool) {
    let explicit = path.is_some();
    let path = path.map(str::to_string).unwrap_or_else(|| {
        let mut p = std::env::current_exe().unwrap_or_default();
        for _ in 0..4 {
            p.pop();
        }
        p.join("assets/seed_data/skills.json").to_string_lossy().to_string()
    });
    let mut specs = BTreeMap::new();
    let mut loaded = false;
    let seed_text = std::fs::read_to_string(&path).ok();
    // 三表合并文本：缺省路径补官方表与 143 增量（补缺行透传 type/category/power/priority）。
    let merged_text: Option<String> = match &seed_text {
        Some(seed) if !explicit => {
            let parent = std::path::Path::new(&path).parent().map(|p| p.to_path_buf());
            let game = parent
                .as_ref()
                .and_then(|p| std::fs::read_to_string(p.join("skills_game_conf.json")).ok());
            match game {
                Some(game) => {
                    let supp = parent.as_ref().and_then(|p| {
                        std::fs::read_to_string(p.join("skills_game_conf_143_supplement.json")).ok()
                    });
                    match protocol_wire::skill_table::merge_skill_tables_with_supplement(
                        seed,
                        &game,
                        supp.as_deref(),
                    ) {
                        Ok(text) => Some(text),
                        // 合并失败（解析异常）回退 seed 单表 = 旧行为，不 panic。
                        Err(_) => Some(seed.clone()),
                    }
                }
                None => Some(seed.clone()),
            }
        }
        other => other.clone(),
    };
    if let Some(text) = &merged_text {
        if let Ok(value) = serde_json::from_str::<serde_json::Value>(text) {
            if let Some(rows) = value.get("skills").and_then(|s| s.as_array()) {
                loaded = true;
                for row in rows {
        let (Some(id), Some(name)) = (
            row.get("id").and_then(|x| x.as_u64()),
            row.get("name").and_then(|x| x.as_str()),
        ) else {
            continue;
        };
        specs.insert(
            id,
            BattleSkillSpec {
                id: format!("skill_{id}"),
                name: name.to_string(),
                r#type: row
                    .get("type")
                    .and_then(|x| x.as_str())
                    .unwrap_or("normal")
                    .to_string(),
                category: row
                    .get("category")
                    .and_then(|x| x.as_str())
                    .unwrap_or("physical")
                    .to_string(),
                power: row.get("power").and_then(|x| x.as_i64()).unwrap_or(0) as i32,
                priority: row.get("priority").and_then(|x| x.as_i64()).unwrap_or(0) as i32,
                energy_cost: row
                    .get("cost")
                    .and_then(|c| c.get("base"))
                    .and_then(|x| x.as_i64())
                    .unwrap_or(2) as i32,
                ..Default::default()
            },
        );
                }
            }
        }
    }
    // 通用充能技（协议技能栏 slot 0 / 13 必带，skills.json 缺；定义源 skills_game_conf.json）：
    // 7000010 聚能「获得 5 点能量」/ 7000030 聚能「恢复 5 点能量」。两者同名同义（ADR-434
    // 共鸣魔法取证 1006/1048 只首末皆此）。缺表 ⇒ 探针把每次聚能当「表外技能」兜底。
    for (id, name, energy_cost, category) in [
        (7000010u64, "聚能", 0i32, "status"),
        (7000030u64, "聚能", 0, "status"),
        // 2026-12-23 族补全：官方客户端 `SkillUtils.IsCollectEnergySkill`（1.112.0.179
        // SKILL_CONF）同认 7000040/7000050（同「恢复 5 点能量」、type 字段异）——旧表缺
        // 这两个 id 时回放侧的聚能会落「表外技能」兜底。
        (7000040u64, "聚能", 0, "status"),
        (7000050u64, "聚能", 0, "status"),
    ] {
        specs.entry(id).or_insert_with(|| BattleSkillSpec {
            id: format!("skill_{id}"),
            name: name.to_string(),
            r#type: "dark".into(),
            category: category.into(),
            power: 0,
            energy_cost,
            ..Default::default()
        });
    }
    // PF-002 输入补全：基础段数表（`skill_base_hits.json`，与 skills.json 同目录）。
    // 表缺失 = 不覆盖（保持旧行为）；表存在但条目冲突由生成器负责（`--check` 闸）。
    if let Some(parent) = std::path::Path::new(&path).parent() {
        let overlay = parent.join("skill_base_hits.json");
        if let Ok(text) = std::fs::read_to_string(&overlay) {
            if let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) {
                for row in value.get("skills").and_then(|s| s.as_array()).into_iter().flatten() {
                    let Some(id) = row.get("id").and_then(|x| x.as_u64()) else {
                        continue;
                    };
                    let base = row
                        .get("baseHits")
                        .and_then(|x| x.as_i64())
                        .map(|v| v.max(1) as i32);
                    let is_combo = row
                        .get("isCombo")
                        .and_then(|x| x.as_bool())
                        .unwrap_or_else(|| base.map(|v| v > 1).unwrap_or(false));
                    if let Some(spec) = specs.get_mut(&id) {
                        if let Some(base) = base {
                            spec.max_hits = Some(base);
                        }
                        spec.is_combo = is_combo || base.map(|v| v > 1).unwrap_or(false);
                    }
                }
            }
        }
    }
    (specs, loaded)
}

/// confId → 特性（`form_traits/v1` 生成表的投影；缺失 = 未知）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct FormTrait {
    pub trait_name: Option<String>,
    pub trait_uid: Option<String>,
}

/// 读取 confId → 精灵属性（`assets/seed_data/pets.json` 形态表的 `game_base_conf_id` 锚）。
///
/// 协议帧**不带属性**，但属性决定克制（伤害与中毒/灼烧 tick 都走 `type_resolver`）。
/// 静态游戏数据可机械取用；缺失 = 该形态未知，调用方回退中性（不猜）。
pub fn load_form_types(path: Option<&str>) -> BTreeMap<u64, Vec<String>> {
    let path = path.map(str::to_string).unwrap_or_else(|| {
        let mut p = std::env::current_exe().unwrap_or_default();
        for _ in 0..4 {
            p.pop();
        }
        p.join("assets/seed_data/pets.json").to_string_lossy().to_string()
    });
    let mut out = BTreeMap::new();
    let Ok(text) = std::fs::read_to_string(&path) else {
        return out;
    };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) else {
        return out;
    };
    let rows = value.get("pets").and_then(|x| x.as_array()).cloned().unwrap_or_default();
    for pet in rows {
        for form in pet.get("forms").and_then(|x| x.as_array()).into_iter().flatten() {
            let Some(conf) = form.get("game_base_conf_id").and_then(|x| x.as_u64()) else {
                continue;
            };
            let types: Vec<String> = ["primary_type", "secondary_type"]
                .iter()
                .filter_map(|key| form.get(*key).and_then(|x| x.as_str()))
                .filter(|t| !t.is_empty())
                .map(str::to_string)
                .collect();
            if !types.is_empty() {
                out.insert(conf, types);
            }
        }
    }
    out
}

/// 读取 confId → 特性映射（`assets/seed_data/form_traits.json`，与 skills.json 同目录）。
///
/// `path` 为空时按仓库相对路径取；加载失败返回空表（不 panic），由调用方把
/// 「特性未注入」如实反映到 `comparable`/报告，而不是猜。
pub fn load_form_traits(path: Option<&str>) -> BTreeMap<u64, FormTrait> {
    let path = path.map(str::to_string).unwrap_or_else(|| {
        let mut p = std::env::current_exe().unwrap_or_default();
        for _ in 0..4 {
            p.pop();
        }
        p.join("assets/seed_data/form_traits.json").to_string_lossy().to_string()
    });
    let mut out = BTreeMap::new();
    let Ok(text) = std::fs::read_to_string(&path) else {
        return out;
    };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) else {
        return out;
    };
    for row in value.get("forms").and_then(|rows| rows.as_array()).into_iter().flatten() {
        let Some(conf_id) = row.get("confId").and_then(|x| x.as_u64()) else {
            continue;
        };
        out.insert(
            conf_id,
            FormTrait {
                trait_name: row
                    .get("traitName")
                    .and_then(|x| x.as_str())
                    .map(str::to_string),
                trait_uid: row
                    .get("traitUid")
                    .and_then(|x| x.as_str())
                    .map(str::to_string),
            },
        );
    }
    out
}

/// 应对变体 id → 基础技能 id（`assets/seed_data/skill_id_alias.json` 的 `counterPairs`，
/// 由 SKILL_CONF 生成器 `tools/build_skill_names_from_game.py` 维护——**id 配对权威**，
/// `id-1` 只是启发式不可靠：7050421 的基础是 7050420，但 7090400 的基础是 7090350）。
///
/// 消费方：回放探针把协议观测的变体施放（如 7020781「应对！防御」）归一到基础技能再
/// 映射动作（alias policy ④：显示按游戏原名，归属按 counterPairs 归一）。
/// 加载失败返回空表（不 panic），变体施放走原有 miss 计数（不猜）。
pub fn load_counter_pairs(path: Option<&str>) -> BTreeMap<u64, u64> {
    alias_table(path).0
}

/// alias 名字表（id → 当前版本 SKILL_CONF 名，policy ①「唯一名字基线」）。
/// 变体判定要用它防陈旧回填名：`skill_names_extra_generated`（历史日志回填）可能把
/// 某 id 写成「应对！X」而 SKILL_CONF 已改名为无关基础技（实证 7090430：回填
/// 「应对！冰点」vs 基线「冷凝」——按基线它不是变体，是表外基础技）。
pub fn load_alias_names(path: Option<&str>) -> BTreeMap<u64, String> {
    alias_table(path).1
}

fn alias_table(path: Option<&str>) -> (BTreeMap<u64, u64>, BTreeMap<u64, String>) {
    let path = path.map(str::to_string).unwrap_or_else(|| {
        let mut p = std::env::current_exe().unwrap_or_default();
        for _ in 0..4 {
            p.pop();
        }
        p.join("assets/seed_data/skill_id_alias.json").to_string_lossy().to_string()
    });
    let empty = (BTreeMap::new(), BTreeMap::new());
    let Ok(text) = std::fs::read_to_string(&path) else {
        return empty;
    };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) else {
        return empty;
    };
    let mut pairs = BTreeMap::new();
    if let Some(map) = value.get("counterPairs").and_then(|x| x.as_object()) {
        for (variant, base) in map {
            if let (Some(variant), Some(base)) = (variant.parse::<u64>().ok(), base.as_u64()) {
                pairs.insert(variant, base);
            }
        }
    }
    let mut names = BTreeMap::new();
    if let Some(map) = value.get("aliases").and_then(|x| x.as_object()) {
        for (id, name) in map {
            if let (Some(id), Some(name)) = (id.parse::<u64>().ok(), name.as_str()) {
                names.insert(id, name.to_string());
            }
        }
    }
    (pairs, names)
}

/// 静态种子：一局开始前的一侧材料（与 `engine_replay_probe` 既有口径一致）。
#[derive(Default, Clone, Debug)]
pub struct SeedPet {
    pub name: String,
    /// 协议簇号（效果快照归属用）。
    pub cluster: Option<u64>,
    pub hp_max: i32,
    pub level: i32,
    /// 特性名/uid（confId → form_traits 生成表；协议不给，缺失 = 未知）。
    pub trait_name: Option<String>,
    pub trait_uid: Option<String>,
    /// 携带 ∪ 池（我方来自 0x131a 技能池；敌方来自观测施放学习）。
    pub skill_ids: Vec<u64>,
    /// 携带 4 技（`f44.f25`，可选面基准；本模块只透传，不解释）。
    pub equipped: Vec<u64>,
    /// 观测施放学到的技能（号位/变体技只在这里出现）。
    pub observed: Vec<u64>,
    /// 六维**面板终值**（0x1316 f14 `StatValue.total = calc + bonus`；**我方侧实测带、
    /// 敌侧实测不带**）。驱动器消费为 `spec.stats`；缺失 = None，引擎兜底）。
    pub stats: Option<Stats6>,
    /// 六维**种族值**（同块 `StatValue.base`）。与 `stats` 不同口径——不能互相顶替
    /// （混用会与等级/个体缩放叠加，2026-12-01 实测伤害虚高 6 倍）。
    pub base_stats: Option<Stats6>,
    /// 精灵属性（form confId → `pets.json` 形态表；空 = 未观测，驱动器回退 `normal`）。
    /// 决定属性克制：伤害、中毒/灼烧 tick 都走 `type_resolver`。
    pub types: Vec<String>,
}

/// 一回合某侧**观测到**的动作（尚未映射到引擎技能槽）。
#[derive(Clone, Debug)]
pub enum Observed {
    Cast {
        skill_id: u64,
        /// 协议施放者槽位（0..=5；None = 协议未给）。
        actor_slot: Option<u8>,
    },
    Switch {
        to_slot: u8,
        /// 换人动作的施放者 = 当前在场宠（协议不另给）。
        actor_slot: Option<u8>,
    },
}

/// 按回合聚合的动作流：`[我方, 敌方]`，每侧保留全部观测。
pub type ActionsByTurn = BTreeMap<i32, [Vec<(usize, Observed)>; 2]>;

/// 本回实际**喂给引擎**的动作（映射成功 = Observed；兜底 = Fallback）。
#[derive(Clone, Debug)]
pub struct FedAction {
    pub kind: ActionKind,
    pub actor_slot: Option<u8>,
    pub skill_id: Option<u64>,
    pub skill_name: Option<String>,
    /// 应对变体施放（协议事实，透传进 ActionRecord；见其字段注）。
    pub counter_variant: bool,
    pub to_slot: Option<u8>,
    pub source: Provenance,
}

/// 构建输入。
pub struct BundleInput<'a> {
    pub battle_id: String,
    pub source: String,
    pub fidelity: Option<String>,
    pub captured_at: Option<String>,
    pub seeds: &'a [Vec<SeedPet>; 2],
    /// 每回合实际喂给引擎的动作（下标 0=我方 / 1=敌方；无动作 = None）。
    pub fed_actions: &'a BTreeMap<i32, [Option<FedAction>; 2]>,
    pub facts: &'a ReplayFacts,
    /// 技能 id → 名称（缺失记 None，不猜）。
    pub skill_names: &'a BTreeMap<u64, String>,
    /// 局初在场位（协议首帧锚；None = 未观测，驱动器回退首回合观测）。
    pub initial_my_on_field: Option<u8>,
    pub initial_enemy_on_field: Option<u8>,
    /// 采集是否从局中开始（首回合 > 1）。
    pub capture_started_mid_game: bool,
    /// 每回合开始前各协议簇的效果快照 `turn → cluster → effect_id → stacks`
    /// （驱动器注入用；缺回合 = 该回合不注入，标 `effects_not_injected`）。
    pub effects_before_turn: &'a BTreeMap<i32, std::collections::BTreeMap<u64, std::collections::BTreeMap<u64, i32>>>,
    /// 每回合开始前各**侧**的队伍级印记（毒印族；探针按帧序跟踪「最新写入」后快照。
    /// 按簇残值是陈旧快照，不可直接取 max/last——见 `TurnObserved::marks_before_turn` 注）。
    pub marks_before_turn: &'a BTreeMap<i32, std::collections::BTreeMap<u8, std::collections::BTreeMap<u64, i32>>>,
    /// 每回合开始前各槽能量 `turn → side → [slot0..5]`（`None` = 未观测）。
    pub energy_before_turn: &'a BTreeMap<i32, [Vec<Option<i32>>; 2]>,
    /// 克制表口径：探针接上 `damage_core` 单点表 ⇒ `Table`；无注入 ⇒ `Neutral`（漂移源）。
    pub type_chart: TypeChart,
}

/// v1 测量近似（当前探针的真实状态；每项都进 `reasons`）。
pub fn default_measurement() -> Measurement {
    Measurement {
        stats_injected: false,
        type_chart: TypeChart::Neutral,
        energy_init: EnergyInit::Default10,
        registered_approximations: vec![
            "stats_not_injected".into(),
            "type_chart_neutral".into(),
            "energy_init_default_10".into(),
        ],
    }
}

fn global_reasons(measurement: &Measurement) -> Vec<String> {
    let mut out = Vec::new();
    if !measurement.stats_injected {
        out.push("stats_not_injected".into());
    }
    if measurement.type_chart == TypeChart::Neutral {
        out.push("type_chart_neutral".into());
    }
    if measurement.energy_init == EnergyInit::Default10 {
        out.push("energy_init_default_10".into());
    }
    out
}

fn side_seed(seeds: &[SeedPet], skill_names: &BTreeMap<u64, String>, side: usize) -> SideSeed {
    let mut pets = Vec::new();
    for (slot, seed) in seeds.iter().enumerate() {
        let mut seen = std::collections::BTreeSet::new();
        let skills: Vec<SkillSeed> = seed
            .skill_ids
            .iter()
            .filter(|id| seen.insert(**id))
            .map(|id| SkillSeed {
                id: Some(*id),
                name: skill_names.get(id).cloned(),
            })
            .collect();
        // 空技能面 = 未观测，不是「协议给了空面」。
        let skills_provenance = if skills.is_empty() {
            Provenance::Absent
        } else if side == 0 {
            Provenance::Protocol
        } else {
            Provenance::Observed
        };
        pets.push(PetSeed {
            slot: slot as u8,
            cluster: seed.cluster,
            name: (!seed.name.trim().is_empty()).then(|| seed.name.clone()),
            trait_name: seed.trait_name.clone(),
            trait_uid: seed.trait_uid.clone(),
            level: (seed.level > 0).then_some(seed.level),
            max_hp: (seed.hp_max > 0).then_some(seed.hp_max),
            skills,
            types: seed.types.clone(),
            stats: seed.stats,
            base_stats: seed.base_stats,
            stats_provenance: if seed.stats.is_some() {
                Provenance::Protocol
            } else {
                Provenance::Absent
            },
            // 我方技能面来自协议池；敌方技能面由观测施放学习（协议不下发）。
            skills_provenance,
        });
    }
    SideSeed { pets }
}

/// 装配一局回放包（纯函数）。
pub fn build_session_replay(input: BundleInput<'_>) -> SessionReplay {
    // 测量口径按输入事实推导（此前恒 default：六维未注入 + 中性克制——伤害数值域
    // 因此恒无资格）。六维 = **双侧每只已揭示精灵都有**才算注入完成；敌侧 0x1316
    // 结构性不带（解析层单点注释）⇒ stats_injected 恒 false 属实，近似列表登记
    // 「敌侧六维引擎兜底」。克制表由探针声明（接上 damage-core 单点表 ⇒ Table）。
    let stats_injected = input.seeds.iter().flatten().all(|seed| seed.stats.is_some());
    let enemy_stats_any = input.seeds[1].iter().any(|seed| seed.stats.is_some());
    let my_stats_any = input.seeds[0].iter().any(|seed| seed.stats.is_some());
    let mut approximations = vec!["energy_init_default_10".to_string()];
    if !stats_injected {
        approximations.push("stats_not_injected".into());
        if !enemy_stats_any {
            approximations.push("enemy_stats_engine_fallback(0x1316 敌侧结构性不带六维)".into());
        }
        // **不对称偏差必须显式登记**：六维只覆盖上过场的我方精灵（协议 f14 只在
        // 出场帧带），敌方 0.16%（1/642）。我方有真速度、敌方速度 0 ⇒ 先手判定
        // 系统性偏向我方，进而影响应对判定 → 连击段数。这是已知偏差，不是正确性。
        if my_stats_any && !enemy_stats_any {
            approximations.push("speed_order_biased_my_side(单侧六维)".into());
        }
    }
    if input.type_chart == TypeChart::Neutral {
        approximations.push("type_chart_neutral".into());
    }
    let measurement = Measurement {
        stats_injected,
        type_chart: input.type_chart,
        energy_init: EnergyInit::Default10,
        registered_approximations: approximations,
    };
    let mut replay = SessionReplay::new(
        Meta {
            battle_id: input.battle_id,
            source: input.source,
            fidelity: input.fidelity,
            captured_at: input.captured_at,
        },
        measurement.clone(),
        [side_seed(&input.seeds[0], input.skill_names, 0), side_seed(&input.seeds[1], input.skill_names, 1)],
    );
    if input.capture_started_mid_game {
        replay.notes.push("capture_started_mid_game".into());
    }
    replay.initial = Initial {
        my_on_field: input.initial_my_on_field,
        enemy_on_field: input.initial_enemy_on_field,
    };
    if input.facts.turns().is_empty() {
        replay.notes.push("empty_capture".into());
    }

    let global = global_reasons(&measurement);
    for fact in input.facts.turns() {
        let fed = input
            .fed_actions
            .get(&fact.turn)
            .cloned()
            .unwrap_or([None, None]);
        let mut reasons = global.clone();
        let mut input_complete = true;
        for (side, action) in fed.iter().enumerate() {
            match action {
                None => {
                    input_complete = false;
                    reasons.push(format!("action_missing:{}", side_label(side)));
                }
                Some(action) if action.source != Provenance::Observed => {
                    input_complete = false;
                    reasons.push(format!("action_fallback:{}", side_label(side)));
                }
                Some(_) => {}
            }
        }
        let mut observations_complete =
            fact.my_on_field.is_some() && fact.enemy_on_field.is_some();
        if fact.my_on_field.is_none() {
            reasons.push("truth_on_field_missing:my".into());
        }
        if fact.enemy_on_field.is_none() {
            reasons.push("truth_on_field_missing:enemy".into());
        }
        if input.capture_started_mid_game {
            observations_complete = false;
            reasons.push("capture_started_mid_game".into());
        }
        if fact.hp.is_empty() {
            reasons.push("truth_hp_missing".into());
        }
        // 协议效果快照缺失 ⇒ 引擎状态层（毒/印记/buff）未注入，本回合不可比。
        if !input.effects_before_turn.contains_key(&fact.turn) {
            input_complete = false;
            reasons.push("effects_not_injected".into());
        }
        if !input.energy_before_turn.contains_key(&fact.turn) {
            input_complete = false;
            reasons.push("energy_not_injected".into());
        }
        // 同槽多次出现（连击逐段/多次观测）取**帧序最后一条** = 回合末真值；
        // 逐段轨迹在原始事件流（0x1324）里，bundle 的 observed 只承载回合末对照值。
        let mut hp_last: BTreeMap<(u8, u8), i32> = BTreeMap::new();
        for (side, slot, hp) in &fact.hp {
            hp_last.insert((side.index(), *slot), *hp);
        }
        // hpMax 同口径 last-wins（0x131a 回合首帧；与 hp 分开承载——本回合 HP 未变
        // 的槽位也可能有 maxHp 变化，见 HpMaxObs 文档）。
        let mut hp_max_last: BTreeMap<(u8, u8), i32> = BTreeMap::new();
        for (side, slot, hp_max) in &fact.hp_max {
            hp_max_last.insert((side.index(), *slot), *hp_max);
        }

        replay.turns.push(TurnRecord {
            turn: fact.turn,
            actions: fed.map(|action| action.map(to_action_record)),
            observed: TurnObserved {
                my_on_field: fact.my_on_field,
                enemy_on_field: fact.enemy_on_field,
                hp: hp_last
                    .into_iter()
                    .map(|((side, slot), hp)| HpObs { side, slot, hp })
                    .collect(),
                hp_max: hp_max_last
                    .into_iter()
                    .map(|((side, slot), hp_max)| HpMaxObs { side, slot, hp_max })
                    .collect(),
                deaths: fact
                    .deaths
                    .iter()
                    .map(|(side, slot)| SlotRef {
                        side: side.index(),
                        slot: *slot,
                    })
                    .collect(),
                effects_before_turn: input.effects_before_turn.get(&fact.turn).map(|by_cluster| {
                    by_cluster
                        .iter()
                        .map(|(cluster, effects)| (cluster.to_string(), effects.clone()))
                        .collect()
                }),
                energy_before_turn: input.energy_before_turn.get(&fact.turn).map(|sides| {
                    let mut out: std::collections::BTreeMap<u8, Vec<Option<i32>>> = std::collections::BTreeMap::new();
                    for (side, slots) in sides.iter().enumerate() {
                        out.insert(side as u8, slots.clone());
                    }
                    out
                }),
                // 队伍级印记（探针按帧序跟踪的「最新写入」；缺回合 = None，驱动器回退按簇路径）。
                marks_before_turn: input.marks_before_turn.get(&fact.turn).cloned(),
            },
            // 能量已由协议逐回合覆盖（energy_before_turn）⇒ 不再是测量缺口；
            // 六维与克制表仍只阻塞伤害数值域（ok），不阻塞计数域（count_domain_ok）。
            comparable: Comparable::new(
                input_complete,
                measurement.stats_injected
                    && measurement.type_chart == TypeChart::Table,
                observations_complete,
                reasons,
            ),
        });
    }
    // 协议效果显示名（契约 additive 字段）：装配时带名，驱动器据此把「有名且命中已注册
    // 特性」的效果落到 trait_buffs（如 20450052 咔咔冲刺——此前驱动器恒传无名，这条
    // 注入路径在回放里从未生效，s081 T8/T9 飞箭/音波弹 段数偏少的根因）。
    // 只收录包内出现过的 id；查不到名的不写（缺失 = 注入按无名处理并留痕，不猜）。
    let mut effect_names = std::collections::BTreeMap::new();
    for by_cluster in input.effects_before_turn.values() {
        for effects in by_cluster.values() {
            for id in effects.keys() {
                if let Some(name) = protocol_wire::effect_names_generated::effect_name(*id as u32) {
                    effect_names.insert(*id, name.to_string());
                }
            }
        }
    }
    replay.effect_names = Some(effect_names);
    replay
}

fn side_label(side: usize) -> &'static str {
    if side == 0 {
        "my"
    } else {
        "enemy"
    }
}

fn to_action_record(action: FedAction) -> ActionRecord {
    ActionRecord {
        kind: action.kind,
        actor_slot: action.actor_slot,
        skill_id: action.skill_id,
        skill_name: action.skill_name,
        counter_variant: action.counter_variant,
        to_slot: action.to_slot,
        source: action.source,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use battle_core::replay_facts::{ReplayFacts, Side, TurnFact};

    fn facts() -> ReplayFacts {
        let mut facts = ReplayFacts::new("b1", "test", "2026-11-30");
        facts
            .ingest(TurnFact {
                turn: 13,
                my_on_field: Some(0),
                enemy_on_field: Some(2),
                hp: vec![(Side::My, 1, 18)],
                hp_max: Vec::new(),
                deaths: Vec::new(),
            })
            .unwrap();
        facts
    }

    fn empty_energy() -> BTreeMap<i32, [Vec<Option<i32>>; 2]> {
        BTreeMap::new()
    }

    fn empty_effects() -> BTreeMap<i32, std::collections::BTreeMap<u64, std::collections::BTreeMap<u64, i32>>> {
        BTreeMap::new()
    }

    /// 输入引用需要 'a 生命周期的空印记表（`&BTreeMap::new()` 是临时值不能返回借用）。
    static NO_MARKS: BTreeMap<i32, std::collections::BTreeMap<u8, std::collections::BTreeMap<u64, i32>>> =
        BTreeMap::new();

    fn seeds() -> [Vec<SeedPet>; 2] {
        [
            vec![SeedPet {
                name: "甲".into(),
                hp_max: 300,
                level: 60,
                skill_ids: vec![1, 2],
                ..Default::default()
            }],
            vec![SeedPet {
                name: String::new(),
                hp_max: 0,
                level: 0,
                skill_ids: vec![3],
                ..Default::default()
            }],
        ]
    }

    fn input<'a>(
        seeds: &'a [Vec<SeedPet>; 2],
        facts: &'a ReplayFacts,
        fed: &'a BTreeMap<i32, [Option<FedAction>; 2]>,
        names: &'a BTreeMap<u64, String>,
        mid: bool,
        effects: &'a BTreeMap<i32, std::collections::BTreeMap<u64, std::collections::BTreeMap<u64, i32>>>,
        energy: &'a BTreeMap<i32, [Vec<Option<i32>>; 2]>,
    ) -> BundleInput<'a> {
        BundleInput {
            battle_id: "b1".into(),
            source: "real_match".into(),
            fidelity: Some("A".into()),
            captured_at: None,
            seeds,
            fed_actions: fed,
            facts,
            skill_names: names,
            initial_my_on_field: None,
            initial_enemy_on_field: None,
            capture_started_mid_game: mid,
            effects_before_turn: effects,
            marks_before_turn: &NO_MARKS,
            type_chart: TypeChart::Neutral,
            energy_before_turn: energy,
        }
    }

    #[test]
    fn observed_actions_make_input_complete_but_measurement_still_false() {
        let seeds = seeds();
        let facts = facts();
        let mut names = BTreeMap::new();
        names.insert(1u64, "聚能".to_string());
        let mut fed = BTreeMap::new();
        fed.insert(
            13,
            [
                Some(FedAction {
                    kind: ActionKind::Cast,
                    actor_slot: None,
                    skill_id: Some(1),
                    skill_name: Some("聚能".into()),
                    counter_variant: false,
                    to_slot: None,
                    source: Provenance::Observed,
                }),
                Some(FedAction {
                    kind: ActionKind::Switch,
                    actor_slot: None,
                    skill_id: None,
                    skill_name: None,
                    counter_variant: false,
                    to_slot: Some(1),
                    source: Provenance::Observed,
                }),
            ],
        );
        let mut effects = empty_effects();
        effects.insert(13, BTreeMap::new()); // 回合 13 有效果快照（空 = 该回合无协议效果）
        let mut energy = empty_energy();
        energy.insert(13, [vec![None; 1], vec![None; 1]]);
        let replay = build_session_replay(input(&seeds, &facts, &fed, &names, false, &effects, &energy));
        let turn = &replay.turns[0];
        assert!(turn.comparable.input_complete);
        assert!(turn.comparable.observations_complete);
        assert!(turn.observed.effects_before_turn.is_some());
        assert!(!turn.comparable.measurement_complete);
        assert!(!turn.comparable.ok, "六维未注入 ⇒ 不可归因");
        assert!(turn.comparable.reasons.contains(&"stats_not_injected".to_string()));
    }

    /// hpMax 穿线：facts.hp_max → TurnObserved.hp_max（last-wins 去重，与 hp 同口径；
    /// 未采集 = 空表，不产生条目）。
    #[test]
    fn hp_max_entries_flow_to_turn_observed() {
        let seeds = seeds();
        let mut facts = ReplayFacts::new("b1", "test", "2026-12-19");
        facts
            .ingest(TurnFact {
                turn: 13,
                my_on_field: Some(0),
                enemy_on_field: Some(2),
                hp: vec![(Side::My, 1, 18)],
                hp_max: vec![(Side::My, 1, 300), (Side::My, 1, 280), (Side::Enemy, 2, 260)],
                deaths: Vec::new(),
            })
            .unwrap();
        let names = BTreeMap::new();
        let mut fed = BTreeMap::new();
        fed.insert(13, [None, None]);
        let mut effects = empty_effects();
        effects.insert(13, BTreeMap::new());
        let mut energy = empty_energy();
        energy.insert(13, [vec![None; 1], vec![None; 1]]);
        let replay = build_session_replay(input(&seeds, &facts, &fed, &names, false, &effects, &energy));
        let observed = &replay.turns[0].observed;
        // 同槽重复条目帧序末值胜出；跨槽保留。
        assert_eq!(
            observed.hp_max,
            vec![
                HpMaxObs { side: 0, slot: 1, hp_max: 280 },
                HpMaxObs { side: 1, slot: 2, hp_max: 260 },
            ]
        );
    }

    /// 注入批（2026-12-01）：效果快照缺失 ⇒ 引擎状态层未注入，回合不可比（闸）。
    #[test]
    fn missing_effects_snapshot_blocks_comparability() {
        let seeds = seeds();
        let facts = facts();
        let names = BTreeMap::new();
        let mut fed = BTreeMap::new();
        fed.insert(13, [None, None]);
        let replay = build_session_replay(input(&seeds, &facts, &fed, &names, false, &empty_effects(), &empty_energy()));
        let turn = &replay.turns[0];
        assert!(!turn.comparable.input_complete);
        assert!(turn.comparable.reasons.iter().any(|r| r == "effects_not_injected"));
        assert!(turn.observed.effects_before_turn.is_none());
    }

    #[test]
    fn missing_or_fallback_actions_are_not_complete() {
        let seeds = seeds();
        let facts = facts();
        let names = BTreeMap::new();
        let fed = BTreeMap::new();
        let replay = build_session_replay(input(&seeds, &facts, &fed, &names, false, &empty_effects(), &empty_energy()));
        let turn = &replay.turns[0];
        assert!(!turn.comparable.input_complete);
        assert!(turn.actions.iter().all(Option::is_none));
        assert!(turn.comparable.reasons.iter().any(|r| r == "action_missing:my"));
    }

    #[test]
    fn mid_game_capture_marks_observations_incomplete() {
        let seeds = seeds();
        let facts = facts();
        let names = BTreeMap::new();
        let mut fed = BTreeMap::new();
        fed.insert(
            13,
            [
                Some(FedAction {
                    kind: ActionKind::Cast,
                    actor_slot: None,
                    skill_id: None,
                    skill_name: Some("聚能".into()),
                    counter_variant: false,
                    to_slot: None,
                    source: Provenance::Observed,
                }),
                Some(FedAction {
                    kind: ActionKind::Cast,
                    actor_slot: None,
                    skill_id: None,
                    skill_name: Some("聚能".into()),
                    counter_variant: false,
                    to_slot: None,
                    source: Provenance::Observed,
                }),
            ],
        );
        let replay = build_session_replay(input(&seeds, &facts, &fed, &names, true, &empty_effects(), &empty_energy()));
        assert!(!replay.turns[0].comparable.observations_complete);
        assert!(replay.notes.contains(&"capture_started_mid_game".to_string()));
        assert!(replay
            .turns[0]
            .comparable
            .reasons
            .contains(&"capture_started_mid_game".to_string()));
    }

    #[test]
    fn duplicate_hp_entries_take_last_value() {
        let mut facts = ReplayFacts::new("b1", "test", "2026-11-30");
        facts
            .ingest(TurnFact {
                turn: 1,
                my_on_field: Some(0),
                enemy_on_field: Some(2),
                hp: vec![(Side::My, 1, 18), (Side::My, 1, 7)],
                hp_max: Vec::new(),
                deaths: Vec::new(),
            })
            .unwrap();
        let seeds = seeds();
        let names = BTreeMap::new();
        let fed = BTreeMap::new();
        let replay = build_session_replay(input(&seeds, &facts, &fed, &names, false, &empty_effects(), &empty_energy()));
        assert_eq!(replay.turns[0].observed.hp.len(), 1);
        assert_eq!(replay.turns[0].observed.hp[0].hp, 7, "同槽取帧序最后一条");
    }

    /// PF-002 输入补全：基础段数表覆盖到 `BattleSkillSpec`（7120080 = 2 连击）。
    #[test]
    fn base_hits_overlay_is_applied() {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../assets/seed_data/skills.json"
        );
        let (specs, loaded) = load_skill_specs(Some(path));
        assert!(loaded);
        let spec = specs.get(&7120080).expect("7120080 应在技能表");
        assert_eq!(spec.max_hits, Some(2));
        assert!(spec.is_combo);
        // 「1连击」也是连击技（C16 / PF-010）：协议实测它吃连击数加成（音波弹 + 咔咔冲刺 2 → 3，
        // s081 T9；+ 嫁祸 2 → 3，s076 T20）。此前生成器按 base>1 把它判成非连击。
        let single = specs.get(&7020890).expect("7020890 应在技能表");
        assert_eq!(single.max_hits, Some(1));
        assert!(single.is_combo, "「1连击」必须是连击技");
        // 描述无「连击」⇒ 单段非连击（PF-008：大爆炸曾被填 max_hits=3 / is_combo=true）。
        let plain = specs.get(&7190390).expect("7190390 应在技能表");
        assert_eq!(plain.max_hits, None);
        assert!(!plain.is_combo);
    }

    /// PF-002：confId → 特性生成表（厉毒修萝=侵蚀、石冠王蜥=刺肤）。
    #[test]
    fn form_traits_resolve_by_conf_id() {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../assets/seed_data/form_traits.json"
        );
        let map = load_form_traits(Some(path));
        assert_eq!(
            map.get(&3420).and_then(|info| info.trait_name.as_deref()),
            Some("侵蚀")
        );
        assert_eq!(
            map.get(&3108).and_then(|info| info.trait_name.as_deref()),
            Some("刺肤")
        );
    }

    #[test]
    fn side_seed_keeps_unknowns_as_none() {        let seeds = seeds();
        let facts = facts();
        let names = BTreeMap::new();
        let fed = BTreeMap::new();
        let replay = build_session_replay(input(&seeds, &facts, &fed, &names, false, &empty_effects(), &empty_energy()));
        let enemy = &replay.sides[1].pets[0];
        assert_eq!(enemy.name, None);
        assert_eq!(enemy.level, None);
        assert_eq!(enemy.max_hp, None);
        assert_eq!(enemy.stats, None);
        assert_eq!(enemy.stats_provenance, Provenance::Absent);
        assert_eq!(enemy.skills_provenance, Provenance::Observed);
    }
}
