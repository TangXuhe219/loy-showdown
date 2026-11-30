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
    ActionKind, ActionRecord, Comparable, EnergyInit, HpObs, Initial, Measurement, Meta, PetSeed,
    Provenance, SessionReplay, SideSeed, SkillSeed, SlotRef, TurnObserved, TurnRecord, TypeChart,
};

/// 技能表：id → `BattleSkillSpec`（探针与 bundle 驱动器共用的单点）。
///
/// `path` 为空时按仓库相对路径取 `assets/seed_data/skills.json`；返回
/// `(表, 是否成功加载)`——加载失败不 panic，由调用方在输出里如实登记。
pub fn load_skill_specs(path: Option<&str>) -> (BTreeMap<u64, BattleSkillSpec>, bool) {
    let path = path.map(str::to_string).unwrap_or_else(|| {
        let mut p = std::env::current_exe().unwrap_or_default();
        for _ in 0..4 {
            p.pop();
        }
        p.join("assets/seed_data/skills.json").to_string_lossy().to_string()
    });
    let mut specs = BTreeMap::new();
    let Ok(text) = std::fs::read_to_string(&path) else {
        return (specs, false);
    };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) else {
        return (specs, false);
    };
    let Some(rows) = value.get("skills").and_then(|s| s.as_array()) else {
        return (specs, false);
    };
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
                energy_cost: row
                    .get("cost")
                    .and_then(|c| c.get("base"))
                    .and_then(|x| x.as_i64())
                    .unwrap_or(2) as i32,
                ..Default::default()
            },
        );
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
    (specs, true)
}

/// confId → 特性（`form_traits/v1` 生成表的投影；缺失 = 未知）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct FormTrait {
    pub trait_name: Option<String>,
    pub trait_uid: Option<String>,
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

/// 静态种子：一局开始前的一侧材料（与 `engine_replay_probe` 既有口径一致）。
#[derive(Default, Clone, Debug)]
pub struct SeedPet {
    pub name: String,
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
            name: (!seed.name.trim().is_empty()).then(|| seed.name.clone()),
            trait_name: seed.trait_name.clone(),
            trait_uid: seed.trait_uid.clone(),
            level: (seed.level > 0).then_some(seed.level),
            max_hp: (seed.hp_max > 0).then_some(seed.hp_max),
            skills,
            stats: None,
            stats_provenance: Provenance::Absent,
            // 我方技能面来自协议池；敌方技能面由观测施放学习（协议不下发）。
            skills_provenance,
        });
    }
    SideSeed { pets }
}

/// 装配一局回放包（纯函数）。
pub fn build_session_replay(input: BundleInput<'_>) -> SessionReplay {
    let measurement = default_measurement();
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
        // 同槽多次出现（连击逐段/多次观测）取**帧序最后一条** = 回合末真值；
        // 逐段轨迹在原始事件流（0x1324）里，bundle 的 observed 只承载回合末对照值。
        let mut hp_last: BTreeMap<(u8, u8), i32> = BTreeMap::new();
        for (side, slot, hp) in &fact.hp {
            hp_last.insert((side.index(), *slot), *hp);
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
                deaths: fact
                    .deaths
                    .iter()
                    .map(|(side, slot)| SlotRef {
                        side: side.index(),
                        slot: *slot,
                    })
                    .collect(),
            },
            comparable: Comparable::new(
                input_complete,
                measurement.stats_injected
                    && measurement.type_chart == TypeChart::Table
                    && measurement.energy_init == EnergyInit::Protocol,
                observations_complete,
                reasons,
            ),
        });
    }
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
                deaths: Vec::new(),
            })
            .unwrap();
        facts
    }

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
                    to_slot: None,
                    source: Provenance::Observed,
                }),
                Some(FedAction {
                    kind: ActionKind::Switch,
                    actor_slot: None,
                    skill_id: None,
                    skill_name: None,
                    to_slot: Some(1),
                    source: Provenance::Observed,
                }),
            ],
        );
        let replay = build_session_replay(input(&seeds, &facts, &fed, &names, false));
        let turn = &replay.turns[0];
        assert!(turn.comparable.input_complete);
        assert!(turn.comparable.observations_complete);
        assert!(!turn.comparable.measurement_complete);
        assert!(!turn.comparable.ok, "六维未注入 ⇒ 不可归因");
        assert!(turn.comparable.reasons.contains(&"stats_not_injected".to_string()));
    }

    #[test]
    fn missing_or_fallback_actions_are_not_complete() {
        let seeds = seeds();
        let facts = facts();
        let names = BTreeMap::new();
        let fed = BTreeMap::new();
        let replay = build_session_replay(input(&seeds, &facts, &fed, &names, false));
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
                    to_slot: None,
                    source: Provenance::Observed,
                }),
                Some(FedAction {
                    kind: ActionKind::Cast,
                    actor_slot: None,
                    skill_id: None,
                    skill_name: Some("聚能".into()),
                    to_slot: None,
                    source: Provenance::Observed,
                }),
            ],
        );
        let replay = build_session_replay(input(&seeds, &facts, &fed, &names, true));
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
                deaths: Vec::new(),
            })
            .unwrap();
        let seeds = seeds();
        let names = BTreeMap::new();
        let fed = BTreeMap::new();
        let replay = build_session_replay(input(&seeds, &facts, &fed, &names, false));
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
        let single = specs.get(&7020890).expect("7020890 应在技能表");
        assert_eq!(single.max_hits, Some(1));
        assert!(!single.is_combo);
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
        let replay = build_session_replay(input(&seeds, &facts, &fed, &names, false));
        let enemy = &replay.sides[1].pets[0];
        assert_eq!(enemy.name, None);
        assert_eq!(enemy.level, None);
        assert_eq!(enemy.max_hp, None);
        assert_eq!(enemy.stats, None);
        assert_eq!(enemy.stats_provenance, Provenance::Absent);
        assert_eq!(enemy.skills_provenance, Provenance::Observed);
    }
}
