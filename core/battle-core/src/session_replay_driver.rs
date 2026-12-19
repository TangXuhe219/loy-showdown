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

/// 单回合新增事件（引擎 `BattleEvent` + 阶段标签；只读观测）。
#[derive(Debug, Clone)]
pub struct TurnEvents {
    pub turn: i32,
    pub events: Vec<crate::models::BattleEvent>,
    pub phases: Vec<String>,
}

/// 一回合一侧的段数分解（只读诊断）。
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HitExplanationRow {
    pub turn: i32,
    pub side: u8,
    #[serde(flatten)]
    pub explanation: crate::engine::skill_phase_resolver::HitCountExplanation,
}

/// 一条「回合 × 侧 × 特性 × 属性」的生效贡献（ADR-434 特性生效点导出）。
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TraitEffectRow {
    pub turn: i32,
    pub side: u8,
    pub trait_name: String,
    pub stat: String,
    pub value: f64,
}

/// 一条「回合 × 侧 × 槽」的特性触发记录（ADR-434 特性触发域对拍用）。
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TraitTriggeredRow {
    pub turn: i32,
    pub side: u8,
    pub slot: u8,
}

/// 一条「回合 × 侧 × 槽」的能量前后值（ADR-434 能量域对拍用）。
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnergyDeltaRow {
    pub turn: i32,
    pub side: u8,
    pub slot: u8,
    pub before: i32,
    pub after: i32,
}

/// 一条「回合 × 侧 × 槽」的 HP 前后值（ADR-434 HP 变化域对拍用）。
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HpDeltaRow {
    pub turn: i32,
    pub side: u8,
    pub slot: u8,
    pub before: i32,
    pub after: i32,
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
    /// 观测施放补进技能面的次数（协议事实，非推断）。
    pub skill_face_learned: u64,
    /// 每回合每侧施放技能的段数逐通道分解（只读诊断，ADR-434 §5.8）。
    pub hit_explanations: Vec<HitExplanationRow>,
    /// 每回合每只精灵的 HP 前后值（只读诊断）：`after - before` = 引擎单回合净变化，
    /// 供 HP 变化域对拍（比「回合末 HP 相等」细一层：能分辨「伤害对了治疗缺了」）。
    pub hp_deltas: Vec<HpDeltaRow>,
    /// 每回合每只精灵的能量前后值（只读诊断）：能量是 A 档输入（协议覆盖），不依赖六维，
    /// 供能量域对拍（`energyChange` 行的 `energyAfter` 是协议真值）。
    pub energy_deltas: Vec<EnergyDeltaRow>,
    /// 每回合「引擎认为触发了特性」的精灵（只读诊断）：读 `last_turn_triggered_traits`
    /// （回合末转存），与协议 `et=9` 特性触发链路对拍（ADR-434 C30）。
    /// **注意**：这个信号只对应 UI 高亮，语义上与协议链路不同（C31），不要当判据。
    pub trait_triggered: Vec<TraitTriggeredRow>,
    /// 每回合每侧**特性真正生效的数值贡献**（只读诊断，ADR-434 C31 结论后的正确信号）：
    /// `(特性名, 属性, 加成值)`，只含非中性项。这才是能与协议特性链路对拍的引擎侧事实。
    pub trait_effects: Vec<TraitEffectRow>,
    pub initial_anchor: Option<i32>,
    pub first_overall: Option<Divergence>,
    pub first_by_domain: BTreeMap<&'static str, Divergence>,
    pub status_snapshots: Vec<StatusSnapshot>,
    pub logs: Vec<TurnLog>,
    pub trait_buffs: Vec<TraitBuffSnapshot>,
    pub events: Vec<TurnEvents>,
    /// 按协议施放者槽位纠正当前宠的次数（换人回合/在场位错位时）。
    pub actor_overrides: u64,
    /// 协议效果注入回执：已注入条数 / 未映射条数 / 跳过的回合数（快照缺失）。
    pub injected_effects: u64,
    pub unmapped_effects: u64,
    pub effects_turns_skipped: u64,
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

            if let Some(by_cluster) = turn.observed.effects_before_turn.as_ref() {
                inject_effects(
                    &mut state,
                    replay,
                    by_cluster,
                    turn.observed.marks_before_turn.as_ref(),
                    &mut result,
                );
            } else {
                result.effects_turns_skipped += 1;
            }
        // 能量：协议权威覆盖（A 档）。只写观测到的槽；未观测保留引擎值。
        if let Some(energy) = turn.observed.energy_before_turn.as_ref() {
            for (side, slots) in energy {
                for (slot, value) in slots.iter().enumerate() {
                    if let Some(value) = value {
                        if let Some(pet) = state.sides.get_mut(*side as usize).and_then(|sd| sd.pets.get_mut(slot)) {
                            pet.energy = (*value).clamp(0, pet.energy_cap);
                        }
                    }
                }
            }
        }
        let my_action = action_for(&mut state, 0, turn.actions[0].as_ref(), skills, &mut result);
        let enemy_action = action_for(&mut state, 1, turn.actions[1].as_ref(), skills, &mut result);
        // 协议应对事实（ADR-434）：本回合有变体施放 ⇒ 该侧按应对成功结算——引擎的
        // check_counter_success 优先消费本提示（技能对启发式推不出攻击型应对，如
        // 追打应对→3连击）；解释快照在 execute 前取，也经它回退读到该事实。
        state.protocol_counter_success_hint =
            turn.actions.iter().position(|a| a.as_ref().is_some_and(|r| r.counter_variant));
        // 段数逐通道分解（只读；在 execute_turn 前取，反映施放时刻的真实输入）。
        if opts.watch_status {
            for (side, action) in turn.actions.iter().enumerate() {
                let Some(record) = action else { continue };
                if record.kind != ActionKind::Cast { continue; }
                let pet = state.sides[side].pets.get(state.sides[side].current_idx);
                let Some(index) = pet.and_then(|pet| {
                    find_skill_index(pet, record.skill_id, record.skill_name.as_deref())
                }) else { continue };
                let Some(skill) = pet.and_then(|p| p.spec.skills.get(index)) else { continue };
                let explanation = crate::engine::skill_phase_resolver::SkillPhaseResolver::explain_hit_count(
                    &state, &engine, side, skill,
                );
                result.hit_explanations.push(HitExplanationRow { turn: turn.turn, side: side as u8, explanation });
            }
        }
        let log_start = state.log.len();
        let event_start = state.events.len();
        // HP 变化域对拍：执行前后各拍一次（只看 HP，不引入其它状态）。
        let hp_before: Vec<(u8, u8, i32)> = state
            .sides
            .iter()
            .enumerate()
            .flat_map(|(side, sd)| {
                sd.pets
                    .iter()
                    .enumerate()
                    .map(move |(slot, pet)| (side as u8, slot as u8, pet.current_hp))
            })
            .collect();
        let energy_before: Vec<(u8, u8, i32)> = state
            .sides
            .iter()
            .enumerate()
            .flat_map(|(side, sd)| {
                sd.pets
                    .iter()
                    .enumerate()
                    .map(move |(slot, pet)| (side as u8, slot as u8, pet.energy))
            })
            .collect();
        let _ = engine.execute_turn(&mut state, my_action, enemy_action);
        for (side, slot, before) in hp_before {
            let after = state
                .sides
                .get(side as usize)
                .and_then(|sd| sd.pets.get(slot as usize))
                .map(|pet| pet.current_hp)
                .unwrap_or(before);
            result.hp_deltas.push(HpDeltaRow { turn: turn.turn, side, slot, before, after });
        }
        // 特性生效点：逐特性 × 六维的非中性加成（与 UI 高亮的 trait_triggered 不同，
        // 这是「真正生效的数值贡献」，可与协议 et=9 链路对拍）。
        for side in 0..state.sides.len() {
            for (trait_name, stat, value) in engine.ability_hooks.explain_stat_bonus(&state, side) {
                result.trait_effects.push(TraitEffectRow {
                    turn: turn.turn,
                    side: side as u8,
                    trait_name,
                    stat,
                    value,
                });
            }
        }
        // 特性触发：读回合末转存的历史集合，按 instance_id 落到 (side, slot)。
        for (side, sd) in state.sides.iter().enumerate() {
            for (slot, pet) in sd.pets.iter().enumerate() {
                if state.last_turn_triggered_traits.contains(&pet.instance_id) {
                    result.trait_triggered.push(TraitTriggeredRow {
                        turn: turn.turn,
                        side: side as u8,
                        slot: slot as u8,
                    });
                }
            }
        }
        for (side, slot, before) in energy_before {
            let after = state
                .sides
                .get(side as usize)
                .and_then(|sd| sd.pets.get(slot as usize))
                .map(|pet| pet.energy)
                .unwrap_or(before);
            result.energy_deltas.push(EnergyDeltaRow { turn: turn.turn, side, slot, before, after });
        }
        if opts.watch_status {
            snapshot_statuses(&mut result, &state, turn.turn);
            result.logs.push(TurnLog {
                turn: turn.turn,
                lines: state.log[log_start..].to_vec(),
            });
            result.events.push(TurnEvents {
                turn: turn.turn,
                events: state.events[event_start..].to_vec(),
                phases: state.event_phases[event_start..].to_vec(),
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
                // 属性（边界层用种子库形态表填；空 = 未观测 ⇒ 回退中性）。
                // 属性决定克制，直接影响伤害与中毒/灼烧 tick（`type_resolver("poison", types)`）。
                types: if pet_seed.types.is_empty() {
                    vec!["normal".into()]
                } else {
                    pet_seed.types.clone()
                },
                // PF-002：特性注入（confId → form_traits 生成表；缺失 = None，不猜）。
                trait_name: pet_seed.trait_name.clone(),
                trait_uid: pet_seed.trait_uid.clone(),
                level: pet_seed.level.unwrap_or(60),
                skills: pet_skills,
                ..Default::default()
            };
            // 六维（ADR-434 伤害域）：面板终值 → `spec.stats`，种族值 → `spec.base_stats`。
            // **两个字段不同口径，不能互相顶替**——把面板值填进 base_stats 会与等级/个体
            // 缩放叠加（2026-12-01 实测伤害虚高 6 倍）。各自缺失 = 保持默认（0 = 未知），
            // 引擎按既有回退处理，缺口由 measurement.registered_approximations 登记。
            if let Some(stats) = pet_seed.stats {
                spec.stats = PetStatsSpec {
                    hp: stats.hp,
                    attack: stats.attack,
                    magic_attack: stats.magic_attack,
                    defense: stats.defense,
                    magic_defense: stats.magic_defense,
                    speed: stats.speed,
                };
            }
            if let Some(base) = pet_seed.base_stats {
                spec.base_stats = PetStatsSpec {
                    hp: base.hp,
                    attack: base.attack,
                    magic_attack: base.magic_attack,
                    defense: base.defense,
                    magic_defense: base.magic_defense,
                    speed: base.speed,
                };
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

/// 协议毒印族：**队伍级**（不随换人清除），走 side 级 `MarkType::Poison`。
///
/// 不走 `protocol_apply::status_type_of_protocol_buff`——那个单点把 `20070011/12`
/// 映射成精灵级 `StatusType::Poison`（ADR-401 批 B-2 当时按「变体 id」处理），
/// 与口径（印记队伍级、换下保留；毒减益换下消失）不符。生产单点属 E 批候选，
/// 驱动器注入路径在此先行按正确口径分流，不改生产。
fn protocol_poison_mark(id: u64) -> bool {
    crate::protocol_effects::is_poison_mark(id)
}

/// 奉献族（队伍级，`devotion_buff.rs:62` 单点同口径）→ 引擎 `DevotionType`。
/// 协议按簇下发但语义是**队伍级**（挂任意一只），取最大值。
fn protocol_devotion(id: u64) -> Option<crate::models::devotion_type::DevotionType> {
    use crate::models::devotion_type::DevotionType;
    match id {
        20640010 => Some(DevotionType::Power),
        20640020 => Some(DevotionType::Combo),
        20640030 => Some(DevotionType::Bind),
        20640040 => Some(DevotionType::Doze),
        20640050 => Some(DevotionType::Cocoon),
        _ => None,
    }
}

/// 把回合前的协议效果快照注入引擎态（只在驱动器回放路径；生产不经过这里）。
///
/// - 簇 → 精灵：按 `PetSeed.cluster` 对到 `(side, slot)`；对不上的簇整条跳过（不猜）；
/// - 毒印 → **优先走 `marks_before_turn`**（队伍级「最新写入」；契约 additive 字段，
///   探针按帧序逐侧跟踪）。按簇残值是陈旧快照共存，取 max/last 都是猜——旧路径
///   （字段缺席的旧包）才按簇聚合，且按侧取 max（曾按宠物迭代 last-wins，s060 T31
///   把 11 层印记注成最后一只 405 的 1 层）；
/// - 奉献（队伍级）→ 先按侧聚合（同侧多簇同现取**最大**——协议 13/13：虫群段数 =
///   1 + 队伍内草虫冲击层数最大值，不是求和），循环后**覆盖**为协议值、缺席即清零；
/// - 未映射条目如实计数（L1-019），调用方落报告。
fn inject_effects(
    state: &mut BattleState,
    replay: &SessionReplay,
    by_cluster: &std::collections::BTreeMap<String, std::collections::BTreeMap<u64, i32>>,
    marks_before_turn: Option<&std::collections::BTreeMap<u8, std::collections::BTreeMap<u64, i32>>>,
    result: &mut DriveResult,
) {
    use crate::models::devotion_type::DevotionType;
    use crate::protocol_effects::{apply_effects_to_pet, ProtocolEffect};
    use crate::models::team_mark::MarkType;

    // 奉献按侧聚合（DevotionType 只实现 Hash/Eq ⇒ 用 HashMap）；`side_observed` = 该侧
    // 至少有一个簇出现在协议快照里（空字典也算观测到）。
    let mut devotions_by_side: [std::collections::HashMap<DevotionType, i32>; 2] = Default::default();
    let mut side_observed = [false; 2];
    // 旧包回退：按簇提取印记，按侧聚合取 max（不用 last-wins）。
    let mut marks_by_side: [Option<i32>; 2] = [None; 2];
    let use_fresh_marks = marks_before_turn.is_some();

    for (side, seed) in replay.sides.iter().enumerate() {
        for pet_seed in &seed.pets {
            let Some(cluster) = pet_seed.cluster else { continue };
            let Some(effects) = by_cluster.get(&cluster.to_string()) else { continue };
            side_observed[side] = true;
            let slot = pet_seed.slot as usize;
            if effects.is_empty() {
                // DBT-ENGINE-054：快照明确为空 ⇒ 萌化目标 0（解除萌化沿链回升；与生产真值通道同口径）。
                if let Some(pet) = state.sides[side].pets.get_mut(slot) {
                    pet.sync_moe_stacks_from_protocol(0);
                }
                continue;
            }
            let mut rest: Vec<ProtocolEffect> = Vec::new();
            for (id, stacks) in effects {
                if protocol_poison_mark(*id) {
                    if !use_fresh_marks {
                        marks_by_side[side] = Some(marks_by_side[side].unwrap_or(0).max(*stacks));
                        result.injected_effects += 1;
                    }
                    continue;
                }
                if let Some(devotion) = protocol_devotion(*id) {
                    let entry = devotions_by_side[side].entry(devotion).or_insert(0);
                    *entry = (*entry).max(*stacks);
                    result.injected_effects += 1;
                    continue;
                }
                rest.push(ProtocolEffect {
                    id: *id,
                    stacks: *stacks,
                    // 协议显示名由包携带（契约 `effect_names`，边界层装配）；有名且命中
                    // 已注册特性的效果才能落到 trait_buffs[特性名]。旧包无此字段 ⇒ None，
                    // 该路径不生效、照旧走未映射留痕（不猜名）。
                    name: replay.effect_names.as_ref().and_then(|names| names.get(id).cloned()),
                });
            }
            if rest.is_empty() {
                // 快照只含毒印/奉献（无萌化条目）⇒ 同样视同萌化目标 0。
                if let Some(pet) = state.sides[side].pets.get_mut(slot) {
                    pet.sync_moe_stacks_from_protocol(0);
                }
                continue;
            }
            let on_field = state.sides[side].current_idx == slot;
            let Some(pet) = state.sides[side].pets.get_mut(slot) else {
                continue };
            // 驱动器回放路径**两侧都写**能力等级：ADR-170 的「敌方跳过」是防生产环境
            // 「协议注入 + 反解观测」双计；回放没有反解通道，不覆盖就缺输入
            // （authority_split.json A 档第 1 条）。
            let receipt = apply_effects_to_pet(pet, true, on_field, &rest);
            result.injected_effects += receipt.applied as u64;
            result.unmapped_effects += receipt.unmapped as u64;
        }
    }

    // 奉献**覆盖**为协议值（A 档：队伍级由协议权威；缺席即清零）。此前是 `max` 累加：
    // 引擎自己的花精灵随机奉献（类型随机、回合末触发）多出来的层永远降不回去，虫群
    // 段数只升不降（s013 T7 协议 0 层引擎 1；s004 T23 协议 3 层引擎 6）。回合内引擎自己
    // 加的奉献（同回合虫群过境 +1）仍即时生效，到下一回合初再被协议快照校正。
    // 主类型与历史别名一并重建（`devotion_stacks` = 主 + 别名，防别名残留双计）。
    for side in 0..2 {
        if !side_observed[side] {
            continue;
        }
        let sd = &mut state.sides[side];
        for devotion in DevotionType::CANONICAL {
            let value = devotions_by_side[side].get(&devotion).copied().unwrap_or(0).max(0);
            sd.devotions.remove(&devotion);
            if let Some(alias) = devotion.legacy_alias() {
                sd.devotions.remove(&alias);
            }
            if value > 0 {
                sd.devotions.insert(devotion, value);
            }
        }
    }

    // 队伍级毒印：优先「最新写入」快照；旧包回退按侧 max。覆盖语义（协议权威，0 ⇒ 清）。
    if let Some(by_side) = marks_before_turn {
        for (side, marks) in by_side {
            let Some(sd) = state.sides.get_mut(*side as usize) else { continue };
            sd.clear_mark(MarkType::Poison);
            let stacks = marks.values().copied().max().unwrap_or(0).clamp(0, 99);
            if stacks > 0 {
                sd.add_mark(MarkType::Poison, stacks);
                result.injected_effects += 1;
            }
        }
    } else {
        for side in 0..2 {
            let Some(stacks) = marks_by_side[side] else { continue };
            let sd = &mut state.sides[side];
            sd.clear_mark(MarkType::Poison);
            let stacks = stacks.clamp(0, 99);
            if stacks > 0 {
                sd.add_mark(MarkType::Poison, stacks);
            }
        }
    }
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
    // 协议 hpMax 权威写入（ADR-506 §D5 根修：此前 max_hp 无协议写者，萌化退化/回升
    // 改 spec.stats 后 max_hp 停在种子值，HP% 对照整局失真）。生产口径 = 协议 hpMax
    // 权威（sync_moe_stacks_from_protocol 不重算 maxHp 同源）；因此观测到即整写，
    // 不做 grow-only。只在 hp_max > 0 时写（0/负 = 脏值；未采集 = 空表，保持引擎自身
    // 推导，不猜——L1-019）。回合帧观测（每回合 1–2 帧、同回合取末帧）⇒ 滞后至多
    // 一回合，退化发生的当回合仍用旧 max（与 hp 的回合末口径对称），下一回合收敛。
    //
    // ★current 与 max 冲突时按「哪个事实更晚」分叉（复核修正：无条件截断会把
    // 回升+治疗场景里更新的 current 压回陈旧 max）：
    // - 本回合有该槽的 HP 行（回合内执行同步，晚于回合帧）⇒ current 比 max 观测新：
    //   抬 max 到 current 维持不变量（max 取两事实的并集下界，下一回合回合帧收敛）；
    // - 本回合无 HP 行 ⇒ current 是更早的旧值（种子/上回回末），回合帧 max 是最新
    //   事实：截断 current（真值侧 current ≤ 真实 max——萌化退化压缩的正是这种
    //   「current 停在旧 max」形态，即本修复要治的本体）。
    for m in &observed.hp_max {
        if m.hp_max <= 0 {
            continue;
        }
        if let Some(pet) = state
            .sides
            .get_mut(m.side as usize)
            .and_then(|side| side.pets.get_mut(m.slot as usize))
        {
            pet.max_hp = m.hp_max;
            if pet.current_hp > pet.max_hp {
                let hp_observed_this_turn =
                    observed.hp.iter().any(|h| h.side == m.side && h.slot == m.slot);
                if hp_observed_this_turn {
                    pet.max_hp = pet.current_hp;
                } else {
                    pet.current_hp = pet.max_hp;
                }
            }
        }
    }
    let replay_turn = state.turn;
    for death in &observed.deaths {
        if let Some(pet) = state
            .sides
            .get_mut(death.side as usize)
            .and_then(|side| side.pets.get_mut(death.slot as usize))
        {
            pet.fainted = true;
            pet.current_hp = 0;
            // 与引擎/真值注入同口径维护 death_round（回放/对拍链当前无 structural 读者，
            // 但保持字段不变量「fainted ⇒ death_round 有值」）。
            if pet.death_round.is_none() {
                pet.death_round = Some(replay_turn);
            }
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
    state: &mut BattleState,
    side: usize,
    record: Option<&ActionRecord>,
    skills: &BTreeMap<u64, BattleSkillSpec>,
    result: &mut DriveResult,
) -> BattleAction {
    if let Some(record) = record {
        match record.kind {
            ActionKind::Cast => {
                if record.source == Provenance::Observed {
                    let found = current_pet(state, side).and_then(|pet| {
                        find_skill_index(pet, record.skill_id, record.skill_name.as_deref())
                    });
                    if let Some(index) = found {
                        return BattleAction::UseSkill {
                            skill_index: index,
                            use_resonance: false,
                            skill_choice: None,
                        };
                    }
                    // 技能在表但不在该宠当前技能面（过山车/传动/形态切换/观测学习）：
                    // 协议说「它用了 X」就是技能面事实 ⇒ 补进面再映射（与探针同口径，不是猜）。
                    if let Some(spec) = record
                        .skill_id
                        .and_then(|id| skills.get(&id))
                        .or_else(|| {
                            record.skill_name.as_deref().and_then(|name| {
                                skills.values().find(|s| s.name == name)
                            })
                        })
                    {
                        if let Some(pet) = state.sides.get_mut(side).and_then(|sd| sd.pets.get_mut(sd.current_idx)) {
                            if !pet.spec.skills.iter().any(|s| s.name == spec.name) {
                                pet.spec.skills.push(spec.clone());
                                result.skill_face_learned += 1;
                            }
                            if let Some(index) = find_skill_index(pet, record.skill_id, record.skill_name.as_deref()) {
                                return BattleAction::UseSkill {
                                    skill_index: index,
                                    use_resonance: false,
                                    skill_choice: None,
                                };
                            }
                        }
                    }
                    result.skill_missing += 1;
                }
                // Fallback 记录：按记录的技能名再试一次，失败才用通用兜底。
                if let Some(index) = current_pet(state, side).and_then(|pet| {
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
        ActionRecord, Comparable, EnergyInit, HpMaxObs, HpObs, Measurement, Meta, PetSeed, SideSeed,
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
            cluster: None,
            name: Some("甲".into()),
            level: Some(60),
            max_hp: Some(300),
            skills: vec![SkillSeed { id: Some(1), name: None }],
            trait_name: None,
            trait_uid: None,
            types: Vec::new(),
            stats: None,
            base_stats: None,
            stats_provenance: Provenance::Absent,
            skills_provenance: Provenance::Protocol,
        };
        let enemy = PetSeed {
            slot: 0,
            cluster: None,
            name: Some("乙".into()),
            level: Some(60),
            max_hp: Some(300),
            skills: vec![SkillSeed { id: Some(2), name: None }],
            trait_name: None,
            trait_uid: None,
            types: Vec::new(),
            stats: None,
            base_stats: None,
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
                    counter_variant: false,
                    to_slot: None,
                    source: Provenance::Observed,
                }),
            ],
            observed: TurnObserved {
                my_on_field: Some(0),
                enemy_on_field: Some(0),
                hp: vec![HpObs { side: 0, slot: 0, hp }],
                hp_max: Vec::new(),
                deaths: Vec::new(),
                effects_before_turn: None,
                marks_before_turn: None,
                energy_before_turn: None,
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
            counter_variant: false,
            to_slot: None,
            source: Provenance::Observed,
        }
    }

    /// ADR-506 §D5 根修：协议 hpMax 权威写入（含下调；旧 grow-only 会让萌化退化后
    /// max_hp 停在种子值）。未采集（空表）= 旧语料，保持引擎自身推导不猜。
    /// current 与 max 冲突时按「哪个事实更晚」分叉（本回合有 HP 行 ⇒ 抬 max；
    /// 无 HP 行 ⇒ 截 current）。
    #[test]
    fn observed_hp_max_is_authoritative() {
        let skills = skills();
        let mut replay = replay(2, Some(action(1)), 180);
        let mut missing = 0u64;
        let mut state = build_state(&replay, &skills, &mut missing);
        assert_eq!(state.sides[0].pets[0].max_hp, 300, "种子 max");

        // 主场景①（萌化退化、本回合无 HP 变化）：仅 hpMax 行 ⇒ 权威下调 +
        // current 截到新 max（current 是种子/旧值——修复本体：max 不再停在种子值）。
        replay.turns[0].observed.hp_max = vec![HpMaxObs { side: 0, slot: 0, hp_max: 200 }];
        replay.turns[0].observed.hp = Vec::new();
        apply_observed(&mut state, &replay.turns[0].observed);
        assert_eq!(state.sides[0].pets[0].max_hp, 200);
        assert_eq!(state.sides[0].pets[0].current_hp, 200, "无 HP 行 ⇒ 截 current");

        // 主场景②（回升+治疗、本回合有更晚的 HP 观测）：hp=260 晚于回合帧
        // hpMax=200 ⇒ current 保留，max 抬到 current（并集下界，下回合回合帧收敛）。
        replay.turns[0].observed.hp = vec![HpObs { side: 0, slot: 0, hp: 260 }];
        apply_observed(&mut state, &replay.turns[0].observed);
        assert_eq!(state.sides[0].pets[0].max_hp, 260, "有 HP 行 ⇒ 抬 max");
        assert_eq!(state.sides[0].pets[0].current_hp, 260, "current 不被陈旧 max 截断");

        // 有 HP 行且 hpMax ≥ current（主写入路径，无冲突不进分叉）⇒ 权威整写。
        replay.turns[0].observed.hp = vec![HpObs { side: 0, slot: 0, hp: 240 }];
        replay.turns[0].observed.hp_max = vec![HpMaxObs { side: 0, slot: 0, hp_max: 300 }];
        apply_observed(&mut state, &replay.turns[0].observed);
        assert_eq!(state.sides[0].pets[0].max_hp, 300, "hpMax ≥ current ⇒ 权威写");
        assert_eq!(state.sides[0].pets[0].current_hp, 240);

        // 未采集（空表）⇒ hpMax 不写（current 保持本回合 HP 行值）。
        replay.turns[0].observed.hp_max = Vec::new();
        replay.turns[0].observed.hp = vec![HpObs { side: 0, slot: 0, hp: 150 }];
        apply_observed(&mut state, &replay.turns[0].observed);
        assert_eq!(state.sides[0].pets[0].max_hp, 300);
        assert_eq!(state.sides[0].pets[0].current_hp, 150);

        // 未采集（空表）+ hp 超旧 max ⇒ 原 grow-only 路径直接断言（hp 通道不变量）。
        replay.turns[0].observed.hp = vec![HpObs { side: 0, slot: 0, hp: 400 }];
        apply_observed(&mut state, &replay.turns[0].observed);
        assert_eq!(state.sides[0].pets[0].max_hp, 400, "无 hpMax ⇒ grow-only 保持");
        assert_eq!(state.sides[0].pets[0].current_hp, 400);

        // 脏值（hpMax = 0 / 负值）⇒ 跳过不写。
        for dirty in [0, -5] {
            replay.turns[0].observed.hp_max = vec![HpMaxObs { side: 0, slot: 0, hp_max: dirty }];
            replay.turns[0].observed.hp = vec![HpObs { side: 0, slot: 0, hp: 140 }];
            apply_observed(&mut state, &replay.turns[0].observed);
            assert_eq!(state.sides[0].pets[0].max_hp, 400, "hpMax={dirty} 跳过");
            assert_eq!(state.sides[0].pets[0].current_hp, 140);
        }

        // 种子 current 停在旧 max、且 hpMax 更小（退化后开局未再观测 HP）⇒ 截到新 max
        // 而不是把 max 抬回旧值（反向 wedged 场景回归闸）。
        state.sides[0].pets[0].current_hp = 300;
        replay.turns[0].observed.hp = Vec::new();
        replay.turns[0].observed.hp_max = vec![HpMaxObs { side: 0, slot: 0, hp_max: 200 }];
        apply_observed(&mut state, &replay.turns[0].observed);
        assert_eq!(state.sides[0].pets[0].max_hp, 200, "不得抬回种子 max");
        assert_eq!(state.sides[0].pets[0].current_hp, 200);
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
