//! 对局回放驱动器（**ADR-434 §13 T2b**）：`battle_session_replay/v1` → 引擎步进 → 三域对拍。
//!
//! ## 边界
//!
//! - 输入是**契约包**（`battle_record::session_replay`），不是原始帧；解析仍归 `protocol-wire`；
//! - 本模块**只驱动引擎 + 对拍**，不解析协议、不做样本导出；
//! - 引擎态从包的 `sides` 建（技能表由调用方注入），动作取包的 `turns[].actions`
//!   （`Observed` 映射失败或 `Fallback` 时按兜底动作并计数）；
//! - 观测（`turns[].observed`）只用于锚定与对照，**不回喂给引擎**（防循环论证）。
//!
//! ## 锚定模式
//!
//! - `None`：整局自由跑（历史口径，累计漂移）；
//! - `Start`：局中开始（首回合 > 1）时用首回合观测锚定一次，跳过该回合比较；
//! - `EachTurn`：每回合用**上一回合观测**重锚，只比本回合转移（步进定位）。
//!
//! 三域 = HP / 在场 / 阵亡（与 `protocol_apply` 六域中的三域同口径；状态/效果/技能面
//! 不在本版驱动器范围，显式留空）。

use std::collections::{BTreeMap, BTreeSet};

use battle_record::session_replay::{
    ActionKind, ActionRecord, Provenance, SessionReplay, TurnObserved,
};

use crate::engine::battle_engine::TypeEffectivenessResolverFn;
use crate::engine::BattleEngine;
use crate::models::battle_action::BattleAction;
use crate::models::battle_pet_spec::PetStatsSpec;
use crate::models::{
    BattlePetSpec, BattleSide, BattleSkillSpec, BattleState, BattleTeamSpec, PetBattleState,
};

/// 锚定模式。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Anchor {
    None,
    Start,
    EachTurn,
}

#[derive(Debug, Clone, Copy)]
pub struct DriveOptions {
    pub anchor: Anchor,
    /// 每回合结束后快照状态层数 + 采集本回合新增引擎日志（PF-001/PF-002 的只读观测；默认关）。
    pub watch_status: bool,
}

/// 一条状态层数快照（只读观测，不参与对拍）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StatusSnapshot {
    pub turn: i32,
    pub side: u8,
    pub slot: u8,
    pub status: String,
    pub stacks: i32,
}

/// 单回合新增引擎日志（只读观测；用于读「连击 N 段」等事实，不改引擎行为）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TurnLog {
    pub turn: i32,
    pub lines: Vec<String>,
}

/// 一条特性 buff 快照（`hitCount` / `hitCountDouble` 等；只读观测）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TraitBuffSnapshot {
    pub turn: i32,
    pub side: u8,
    pub slot: u8,
    pub key: String,
    pub stacks: i32,
}

/// 一条首分叉（引擎值与真值都保留，便于直接出报告）。
#[derive(Debug, Clone, PartialEq)]
pub struct Divergence {
    pub turn: i32,
    pub domain: &'static str,
    pub side: Option<u8>,
    pub slot: Option<u8>,
    pub engine: serde_json::Value,
    pub truth: serde_json::Value,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TurnDrive {
    pub turn: i32,
    pub compared: bool,
    pub full_match: bool,
}

#[derive(Debug, Clone, Default)]
pub struct DriveResult {
    pub turns: Vec<TurnDrive>,
    pub turns_compared: u64,
    pub full_match: u64,
    pub hp_match: u64,
    pub hp_total: u64,
    pub of_match: u64,
    pub of_total: u64,
    pub deaths_match_turns: u64,
    pub fallback_actions: u64,
    pub skill_missing: u64,
    pub initial_anchor: Option<i32>,
    pub first_overall: Option<Divergence>,
    pub first_by_domain: BTreeMap<&'static str, Divergence>,
    pub status_snapshots: Vec<StatusSnapshot>,
    pub logs: Vec<TurnLog>,
    pub trait_buffs: Vec<TraitBuffSnapshot>,
    /// 按协议施放者槽位纠正当前宠的次数（换人回合/在场位错位时）。
    pub actor_overrides: u64,
}

/// 驱动一局并做三域对拍。
pub fn drive(
    replay: &SessionReplay,
    skills: &BTreeMap<u64, BattleSkillSpec>,
    opts: DriveOptions,
    type_resolver: TypeEffectivenessResolverFn,
) -> DriveResult {
    let mut result = DriveResult::default();
    let mut state = build_state(replay, skills, &mut result.skill_missing);
    let engine = BattleEngine::new(None, None, type_resolver);
    let mut truth_dead: BTreeSet<(u8, u8)> = BTreeSet::new();
    let mut previous: Option<&battle_record::session_replay::TurnRecord> = None;

    for turn in &replay.turns {
        let prior = previous;
        previous = Some(turn);

        match opts.anchor {
            Anchor::Start if prior.is_none() && turn.turn > 1 => {
                apply_observed(&mut state, &turn.observed);
                result.initial_anchor = Some(turn.turn);
                result.turns.push(TurnDrive { turn: turn.turn, compared: false, full_match: false });
                continue;
            }
            Anchor::EachTurn => {
                if let Some(prior) = prior {
                    apply_observed(&mut state, &prior.observed);
                } else if turn.turn > 1 {
                    apply_observed(&mut state, &turn.observed);
                    result.initial_anchor = Some(turn.turn);
                    result.turns.push(TurnDrive { turn: turn.turn, compared: false, full_match: false });
                    continue;
                }
            }
            _ => {}
        }

        for _ in 0..4 {
            if !engine.execute_pre_action(&mut state) {
                break;
            }
        }
        while let Some(request) = state.pending_switch.as_mut() {
            if request.choice.is_some() {
                break;
            }
            request.choice = Some(request.alive_indices.first().copied().unwrap_or(0));
        }

        // 协议施放者槽位优先：与当前宠不一致时纠正（计数留痕，不静默按错宠施放）。
        for (side, action) in turn.actions.iter().enumerate() {
            if let Some(slot) = action.as_ref().and_then(|action| action.actor_slot) {
                if (slot as usize) < state.sides[side].pets.len()
                    && state.sides[side].current_idx != slot as usize
                {
                    state.sides[side].current_idx = slot as usize;
                    result.actor_overrides += 1;
                }
            }
        }

        let my_action = action_for(&state, 0, turn.actions[0].as_ref(), &mut result);
        let enemy_action = action_for(&state, 1, turn.actions[1].as_ref(), &mut result);
        let log_start = state.log.len();
        let _ = engine.execute_turn(&mut state, my_action, enemy_action);
        if opts.watch_status {
            snapshot_statuses(&mut result, &state, turn.turn);
            result.logs.push(TurnLog {
                turn: turn.turn,
                lines: state.log[log_start..].to_vec(),
            });
        }

        result.turns_compared += 1;
        let mut all_ok = true;
        for hp in &turn.observed.hp {
            result.hp_total += 1;
            let Some(pet) = state
                .sides
                .get(hp.side as usize)
                .and_then(|side| side.pets.get(hp.slot as usize))
            else {
                continue;
            };
            if pet.current_hp == hp.hp {
                result.hp_match += 1;
            } else {
                all_ok = false;
                record(
                    &mut result,
                    Divergence {
                        turn: turn.turn,
                        domain: "hp",
                        side: Some(hp.side),
                        slot: Some(hp.slot),
                        engine: serde_json::json!(pet.current_hp),
                        truth: serde_json::json!(hp.hp),
                    },
                );
            }
        }
        for (side, truth, label) in [
            (0usize, turn.observed.my_on_field, "on_field_my"),
            (1usize, turn.observed.enemy_on_field, "on_field_enemy"),
        ] {
            let Some(truth) = truth else { continue };
            result.of_total += 1;
            let engine = state.sides.get(side).map(|s| s.current_idx).unwrap_or(usize::MAX);
            if engine == truth as usize {
                result.of_match += 1;
            } else {
                all_ok = false;
                record(
                    &mut result,
                    Divergence {
                        turn: turn.turn,
                        domain: label,
                        side: Some(side as u8),
                        slot: None,
                        engine: serde_json::json!(engine),
                        truth: serde_json::json!(truth),
                    },
                );
            }
        }
        for death in &turn.observed.deaths {
            truth_dead.insert((death.side, death.slot));
        }
        let mut engine_dead: BTreeSet<(u8, u8)> = BTreeSet::new();
        for (side, sd) in state.sides.iter().enumerate() {
            for (slot, pet) in sd.pets.iter().enumerate() {
                if pet.fainted || pet.current_hp <= 0 {
                    engine_dead.insert((side as u8, slot as u8));
                }
            }
        }
        if engine_dead == truth_dead {
            result.deaths_match_turns += 1;
        } else {
            all_ok = false;
            record(
                &mut result,
                Divergence {
                    turn: turn.turn,
                    domain: "deaths",
                    side: None,
                    slot: None,
                    engine: serde_json::json!(fmt_slots(&engine_dead)),
                    truth: serde_json::json!(fmt_slots(&truth_dead)),
                },
            );
        }
        if all_ok {
            result.full_match += 1;
        }
        result.turns.push(TurnDrive { turn: turn.turn, compared: true, full_match: all_ok });
    }
    result
}

/// 只读状态快照（PF-001 等机制证明用；不参与三域对拍）。
fn snapshot_statuses(result: &mut DriveResult, state: &BattleState, turn: i32) {
    for (side, sd) in state.sides.iter().enumerate() {
        for (slot, pet) in sd.pets.iter().enumerate() {
            for effect in &pet.status_effects {
                if effect.stacks > 0 {
                    result.status_snapshots.push(StatusSnapshot {
                        turn,
                        side: side as u8,
                        slot: slot as u8,
                        status: format!("{:?}", effect.r#type).to_lowercase(),
                        stacks: effect.stacks,
                    });
                }
            }
            let mut buffs: Vec<_> = pet.trait_buffs.iter().collect();
            buffs.sort_by_key(|(key, _)| (*key).clone());
            for (key, stacks) in buffs {
                if *stacks != 0 {
                    result.trait_buffs.push(TraitBuffSnapshot {
                        turn,
                        side: side as u8,
                        slot: slot as u8,
                        key: key.clone(),
                        stacks: *stacks,
                    });
                }
            }
        }
    }
}

fn record(result: &mut DriveResult, divergence: Divergence) {    if result.first_overall.is_none() {
        result.first_overall = Some(divergence.clone());
    }
    result
        .first_by_domain
        .entry(divergence.domain)
        .or_insert(divergence);
}

fn fmt_slots(set: &BTreeSet<(u8, u8)>) -> Vec<String> {
    set.iter().map(|(side, slot)| format!("{side}:{slot}")).collect()
}

/// 引擎态播种：包的 `sides` → `BattleState`（未知字段按契约的 `None` 处理，不猜）。
fn build_state(
    replay: &SessionReplay,
    skills: &BTreeMap<u64, BattleSkillSpec>,
    skill_missing: &mut u64,
) -> BattleState {
    let mut sides = Vec::new();
    for (side, seed) in replay.sides.iter().enumerate() {
        let mut ordered: Vec<_> = seed.pets.iter().collect();
        ordered.sort_by_key(|pet| pet.slot);
        let mut pets_state = Vec::new();
        let mut team_pets = Vec::new();
        for (index, pet_seed) in ordered.iter().enumerate() {
            let mut pet_skills: Vec<BattleSkillSpec> = Vec::new();
            for skill in &pet_seed.skills {
                let found = skill
                    .id
                    .and_then(|id| skills.get(&id))
                    .cloned()
                    .or_else(|| {
                        skill
                            .name
                            .as_ref()
                            .and_then(|name| skills.values().find(|spec| &spec.name == name).cloned())
                    });
                match found {
                    Some(spec) => {
                        if !pet_skills.iter().any(|known| known.name == spec.name) {
                            pet_skills.push(spec);
                        }
                    }
                    None => *skill_missing += 1,
                }
            }
            if pet_skills.is_empty() {
                pet_skills.push(stub_gather());
            }
            let mut spec = BattlePetSpec {
                id: format!("s{side}p{index}"),
                name: pet_seed
                    .name
                    .clone()
                    .unwrap_or_else(|| format!("pet{side}_{index}")),
                // 契约 v1 不带属性；与既有探针同口径（中性属性），已登记为测量近似。
                types: vec!["normal".into()],
                // PF-002：特性注入（confId → form_traits 生成表；缺失 = None，不猜）。
                trait_name: pet_seed.trait_name.clone(),
                trait_uid: pet_seed.trait_uid.clone(),
                level: pet_seed.level.unwrap_or(60),
                skills: pet_skills,
                ..Default::default()
            };
            if let Some(stats) = pet_seed.stats {
                let stats = PetStatsSpec {
                    hp: stats.hp,
                    attack: stats.attack,
                    magic_attack: stats.magic_attack,
                    defense: stats.defense,
                    magic_defense: stats.magic_defense,
                    speed: stats.speed,
                };
                spec.stats = stats;
                spec.base_stats = stats;
            }
            let max_hp = pet_seed.max_hp.unwrap_or(100);
            pets_state.push(PetBattleState::new(
                spec.clone(),
                index as i32,
                max_hp,
                10,
                10,
            ));
            team_pets.push(spec);
        }
        let team = BattleTeamSpec {
            player_id: format!("side{side}"),
            player_name: format!("side{side}"),
            pets: team_pets,
            resonance_magic: None,
        };
        sides.push(BattleSide::new(team, pets_state));
    }
    let mut state = BattleState::new(sides);
    // 局初在场位：优先用契约的 `initial`（协议首帧锚）；缺失才回退首回合观测。
    let mut initial_my = replay.initial.my_on_field;
    let mut initial_enemy = replay.initial.enemy_on_field;
    if initial_my.is_none() && initial_enemy.is_none() {
        if let Some(first) = replay.turns.first() {
            initial_my = first.observed.my_on_field;
            initial_enemy = first.observed.enemy_on_field;
        }
    }
    if let Some(slot) = initial_my {
        if (slot as usize) < state.sides[0].pets.len() {
            state.sides[0].current_idx = slot as usize;
        }
    }
    if let Some(slot) = initial_enemy {
        if (slot as usize) < state.sides[1].pets.len() {
            state.sides[1].current_idx = slot as usize;
        }
    }
    state
}

/// 只写观测到的槽位；未观测的不动（不猜）。
fn apply_observed(state: &mut BattleState, observed: &TurnObserved) {
    for hp in &observed.hp {
        if let Some(pet) = state
            .sides
            .get_mut(hp.side as usize)
            .and_then(|side| side.pets.get_mut(hp.slot as usize))
        {
            pet.current_hp = hp.hp;
            if pet.current_hp > pet.max_hp {
                pet.max_hp = pet.current_hp;
            }
        }
    }
    for death in &observed.deaths {
        if let Some(pet) = state
            .sides
            .get_mut(death.side as usize)
            .and_then(|side| side.pets.get_mut(death.slot as usize))
        {
            pet.fainted = true;
            pet.current_hp = 0;
        }
    }
    if let Some(slot) = observed.my_on_field {
        state.sides[0].current_idx = slot as usize;
    }
    if let Some(slot) = observed.enemy_on_field {
        state.sides[1].current_idx = slot as usize;
    }
}

fn current_pet(state: &BattleState, side: usize) -> Option<&PetBattleState> {
    let sd = state.sides.get(side)?;
    sd.pets.get(sd.current_idx)
}

fn find_skill_index(
    pet: &PetBattleState,
    skill_id: Option<u64>,
    skill_name: Option<&str>,
) -> Option<usize> {
    if let Some(id) = skill_id {
        let target = format!("skill_{id}");
        if let Some(index) = pet.spec.skills.iter().position(|spec| spec.id == target) {
            return Some(index);
        }
        if let Some(index) = pet
            .spec
            .skills
            .iter()
            .position(|spec| spec.id == id.to_string())
        {
            return Some(index);
        }
    }
    skill_name.and_then(|name| pet.spec.skills.iter().position(|spec| spec.name == name))
}

fn action_for(
    state: &BattleState,
    side: usize,
    record: Option<&ActionRecord>,
    result: &mut DriveResult,
) -> BattleAction {
    let pet = current_pet(state, side);
    if let Some(record) = record {
        match record.kind {
            ActionKind::Cast => {
                if record.source == Provenance::Observed {
                    if let Some(index) = pet.and_then(|pet| {
                        find_skill_index(pet, record.skill_id, record.skill_name.as_deref())
                    }) {
                        return BattleAction::UseSkill {
                            skill_index: index,
                            use_resonance: false,
                            skill_choice: None,
                        };
                    }
                    result.skill_missing += 1;
                }
                // Fallback 记录：按记录的技能名再试一次，失败才用通用兜底。
                if let Some(index) = pet.and_then(|pet| {
                    find_skill_index(pet, record.skill_id, record.skill_name.as_deref())
                }) {
                    result.fallback_actions += 1;
                    return BattleAction::UseSkill {
                        skill_index: index,
                        use_resonance: false,
                        skill_choice: None,
                    };
                }
            }
            ActionKind::Switch => {
                if let Some(slot) = record.to_slot {
                    return BattleAction::SwitchPet {
                        pet_index: slot as usize,
                        use_resonance: false,
                    };
                }
            }
        }
    }
    result.fallback_actions += 1;
    fallback_action(state, side)
}

fn fallback_action(state: &BattleState, side: usize) -> BattleAction {
    let Some(pet) = current_pet(state, side) else {
        return BattleAction::Wait;
    };
    for (index, skill) in pet.spec.skills.iter().enumerate() {
        if (skill.category == "physical" || skill.category == "magical")
            && pet.energy >= skill.energy_cost
        {
            return BattleAction::UseSkill {
                skill_index: index,
                use_resonance: false,
                skill_choice: None,
            };
        }
    }
    let index = pet
        .spec
        .skills
        .iter()
        .position(|skill| skill.name == "聚能")
        .unwrap_or_else(|| pet.spec.skills.len().saturating_sub(1));
    BattleAction::UseSkill {
        skill_index: index,
        use_resonance: false,
        skill_choice: None,
    }
}

fn stub_gather() -> BattleSkillSpec {
    BattleSkillSpec {
        id: "stub_gather".into(),
        name: "聚能".into(),
        r#type: "normal".into(),
        category: "status".into(),
        power: 0,
        energy_cost: 0,
        ..Default::default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use battle_record::session_replay::{
        ActionRecord, Comparable, EnergyInit, HpObs, Measurement, Meta, PetSeed, SideSeed,
        SkillSeed, TurnRecord, TypeChart,
    };

    fn skill(id: u64) -> BattleSkillSpec {
        BattleSkillSpec {
            id: format!("skill_{id}"),
            name: format!("技能{id}"),
            r#type: "normal".into(),
            category: "physical".into(),
            power: 40,
            energy_cost: 1,
            max_hits: Some(2),
            ..Default::default()
        }
    }

    fn skills() -> BTreeMap<u64, BattleSkillSpec> {
        BTreeMap::from([(1u64, skill(1)), (2u64, skill(2))])
    }

    fn replay(turn: i32, action: Option<ActionRecord>, hp: i32) -> SessionReplay {
        let pet = PetSeed {
            slot: 0,
            name: Some("甲".into()),
            level: Some(60),
            max_hp: Some(300),
            skills: vec![SkillSeed { id: Some(1), name: None }],
            trait_name: None,
            trait_uid: None,
            stats: None,
            stats_provenance: Provenance::Absent,
            skills_provenance: Provenance::Protocol,
        };
        let enemy = PetSeed {
            slot: 0,
            name: Some("乙".into()),
            level: Some(60),
            max_hp: Some(300),
            skills: vec![SkillSeed { id: Some(2), name: None }],
            trait_name: None,
            trait_uid: None,
            stats: None,
            stats_provenance: Provenance::Absent,
            skills_provenance: Provenance::Observed,
        };
        let mut replay = SessionReplay::new(
            Meta {
                battle_id: "b1".into(),
                source: "test".into(),
                fidelity: None,
                captured_at: None,
            },
            Measurement {
                stats_injected: false,
                type_chart: TypeChart::Neutral,
                energy_init: EnergyInit::Default10,
                registered_approximations: Vec::new(),
            },
            [
                SideSeed { pets: vec![pet] },
                SideSeed { pets: vec![enemy] },
            ],
        );
        replay.turns.push(TurnRecord {
            turn,
            actions: [
                action,
                Some(ActionRecord {
                    kind: ActionKind::Cast,
                    actor_slot: Some(0),
                    skill_id: Some(2),
                    skill_name: None,
                    to_slot: None,
                    source: Provenance::Observed,
                }),
            ],
            observed: TurnObserved {
                my_on_field: Some(0),
                enemy_on_field: Some(0),
                hp: vec![HpObs { side: 0, slot: 0, hp }],
                deaths: Vec::new(),
            },
            comparable: Comparable::new(true, false, true, Vec::new()),
        });
        replay
    }

    fn action(id: u64) -> ActionRecord {
        ActionRecord {
            kind: ActionKind::Cast,
            actor_slot: Some(0),
            skill_id: Some(id),
            skill_name: None,
            to_slot: None,
            source: Provenance::Observed,
        }
    }

    #[test]
    fn observed_action_is_used_and_hp_is_compared() {
        let skills = skills();
        let replay = replay(1, Some(action(1)), 250);
        let result = drive(
            &replay,
            &skills,
            DriveOptions { anchor: Anchor::None, watch_status: false },
            |_, _| 1.0,
        );
        assert_eq!(result.turns_compared, 1);
        assert_eq!(result.fallback_actions, 0);
        assert_eq!(result.hp_total, 1);
        // HP 由引擎算，测试只断言「比较发生了」而不是猜具体数值。
        assert!(result.first_overall.is_some());
    }

    #[test]
    fn missing_skill_falls_back_and_counts() {
        let skills = skills();
        let replay = replay(1, Some(action(999)), 250);
        let result = drive(
            &replay,
            &skills,
            DriveOptions { anchor: Anchor::None, watch_status: false },
            |_, _| 1.0,
        );
        assert_eq!(result.skill_missing, 1);
        assert_eq!(result.fallback_actions, 1);
        assert_eq!(result.turns_compared, 1);
    }

    #[test]
    fn start_anchor_skips_mid_game_first_turn() {
        let skills = skills();
        let replay = replay(13, Some(action(1)), 250);
        let result = drive(
            &replay,
            &skills,
            DriveOptions { anchor: Anchor::Start, watch_status: false },
            |_, _| 1.0,
        );
        assert_eq!(result.initial_anchor, Some(13));
        assert_eq!(result.turns_compared, 0);
        assert_eq!(result.turns.len(), 1);
        assert!(!result.turns[0].compared);
    }

    #[test]
    fn none_anchor_does_not_skip_first_turn() {
        let skills = skills();
        let replay = replay(13, Some(action(1)), 250);
        let result = drive(
            &replay,
            &skills,
            DriveOptions { anchor: Anchor::None, watch_status: false },
            |_, _| 1.0,
        );
        assert_eq!(result.initial_anchor, None);
        assert_eq!(result.turns_compared, 1);
    }
}
