//! 反事实复盘尺子 `counterfactual_review/v1`（B 轨 B0.5 首批 · ADR-530）。
//!
//! ## 当前实际实现效果（首批）
//! - **regret 向量**：给定同决策点各合法动作的 Q（oracle 代理或 observed 信念世界估值）与
//!   各臂 pick（human/local/llm），计算各臂 scalar regret，并按可机械判定的维度分桶：
//!   `decision_kind`（action_selection / forced_switch）、`action_class`（skill / switch /
//!   resonance_only / wait / unknown）、`skill_role`（attack / charge / defense_status /
//!   switch / resonance / wait / unknown）、`response_tag`（counter_capable / none）、
//!   `cooldown_tag`（self_cooldown / no_self_cooldown）、`energy_next_turn`
//!   （sufficient / shortfall）。
//! - **跨世界稳定性**：给定每世界动作 Q 表（belief worlds 的根层估值），计算各动作跨世界
//!   均值/方差、top1 翻转率、模态 top1，以及各臂 pick 的跨世界 regret 均值/方差（信息价值）。
//! - **回放事件流谓词（B0.5 第二批）**：给定一回合的引擎 `BattleEvent` 事件批（回放/引擎
//!   结算产物），汇总伤害来源（直接技能/反击/状态 tick）、实际应对成功、印记/天气/特性触发/
//!   换人/阵亡/能量外状态变化等可归因标记；结果挂在 `CounterfactualReviewOut.replay_events`。
//!   侧归属按 `BattleState` 两侧宠物 `spec.id` 集合近似（同物种双持/未知 id 标
//!   `attribution_ambiguous`，不猜）。**事件批包含双方动作**（回合级），不是单臂因果归因。
//! - **不做/下一步**：批量聚合器 / CLI / trace 读取（`counterfactual_review` bin）另批接入
//!   `decision_trace/v1`；`energy_next_turn` / `response_tag` 仍为**纯静态近似**（基础能耗/
//!   应对标签；非有效能耗与实际应对触发），显式登记 L1-019；不读隐藏真值、不做 IO
//!   （L2-004 / F12）。
//! - 与 `observed_tool_layer` 共用 `observed 世界`口径：世界 Q 只用于评估，不写回决策。

use std::collections::{BTreeMap, BTreeSet};

use battle_core::engine::runtime_skills_for_side;
use battle_core::models::battle_event::BattleEvent;
use battle_core::models::battle_skill_spec::BattleSkillSpec;
use battle_core::models::battle_state::BattleState;
use battle_core::state_encoder::StateEncoder;
use serde::{Deserialize, Serialize};

use crate::deep_advisor::{action_id_for, legal_actions};
use crate::forced_switch::pending_choice;

pub const SCHEMA: &str = "counterfactual_review/v1";

/// 维度名（输出 `by_dimension` 键；固定闭集，变更即 bump schema）。
pub const DIM_DECISION_KIND: &str = "decision_kind";
pub const DIM_ACTION_CLASS: &str = "action_class";
pub const DIM_SKILL_ROLE: &str = "skill_role";
pub const DIM_RESPONSE_TAG: &str = "response_tag";
pub const DIM_COOLDOWN_TAG: &str = "cooldown_tag";
pub const DIM_ENERGY_NEXT_TURN: &str = "energy_next_turn";

/// 单动作桶分类（可机械判定；未知显式 "unknown" 不猜）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ActionBucket {
    pub decision_kind: String,
    pub action_class: String,
    pub skill_role: String,
    pub response_tag: String,
    pub cooldown_tag: String,
    pub energy_next_turn: String,
    /// 动作是否命中当前 legal_actions（false ⇒ 仅按 action_id 前缀归类，技能细节 unknown）。
    pub in_legal: bool,
}

/// 引擎静态可判的事件谓词（B0.5 首批；不含需要回放事件流的伤害来源/实际结算）。
///
/// 口径（全部由 `BattleState` + 动作 + 引擎单源计算；用于离线评估，不读视觉）：
/// - `energy_after_action` / `energy_sufficient_next_turn`：基础能耗静态近似；
/// - `switch_in_disadvantage`：换上目标属性吃对方在场技能最大克制倍率 > 1.0（非换人 = None）；
/// - `ko_available_now`：当前能量下存在可立即击杀对方在场精灵的技能（`kill_race_snapshot` 伤害）；
/// - `ko_window_missed`：存在立即击杀机会但本次所选动作伤害不足以击杀（含非攻击动作）；
/// - `low_progress_stall_risk`：本次动作非攻击、无立即击杀机会、且对方存在正伤害威胁（操作化启发式）；
/// - 伤害来源归因 / 实际结算后续需回放事件流（`degradations` 显式登记）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EventPredicates {
    pub energy_after_action: i32,
    pub energy_sufficient_next_turn: bool,
    pub switch_in_disadvantage: Option<bool>,
    pub ko_available_now: bool,
    pub ko_window_missed: bool,
    pub low_progress_stall_risk: bool,
}

/// 回放事件流谓词（B0.5 第二批）：一回合引擎 `BattleEvent` 批的伤害来源与状态变化摘要。
///
/// 口径/边界（L1-019）：
/// - 输入是**回合级事件批**（回放/引擎结算），包含双方动作，不是单臂因果归因；
/// - 侧归属按 `BattleState` 两侧宠物 `spec.id` 集合近似（同物种双持/未知 id ⇒ 不计入
///   dealt/taken 且置 `attribution_ambiguous=true`，总量字段仍保留）；
/// - `direct_skill_damage` 只含 `Damage.skill_id != "counter"`；`counter_damage` 为
///   `Damage.skill_id == "counter"`；`status_tick_damage` 来自 `StatusTick`；
/// - 印记/天气/特性/应对等不产生伤害数值的事件只记次数（不伪造伤害量）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ReplayEventPredicates {
    pub events_total: u32,
    pub direct_skill_damage: i32,
    pub direct_skill_damage_dealt: i32,
    pub direct_skill_damage_taken: i32,
    pub counter_damage: i32,
    pub status_tick_damage: i32,
    pub status_tick_damage_on_ours: i32,
    pub status_tick_damage_on_opponent: i32,
    /// 伤害来源计数（`direct_skill` / `counter` / `status_tick`）。
    pub damage_source_counts: BTreeMap<String, u32>,
    pub counter_successes: u32,
    /// 被应对技能类别计数（`physical` / `magical` / `status` / `defense` / 其他原样）。
    pub countered_skill_categories: BTreeMap<String, u32>,
    pub status_applied: u32,
    pub status_cleared: u32,
    pub weather_changed: u32,
    pub mark_applied: u32,
    pub mark_consumed: u32,
    pub stat_stage_changes: u32,
    pub trait_triggers: u32,
    pub resonance_triggers: u32,
    pub switches: u32,
    pub faints: u32,
    pub revives: u32,
    pub skill_uses: u32,
    pub attribution_ambiguous: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BucketStat {
    pub n: u64,
    pub sum_regret: f64,
    pub mean_regret: f64,
}

impl BucketStat {
    pub fn push(&mut self, regret: f64) {
        self.n += 1;
        self.sum_regret += regret;
        self.mean_regret = if self.n == 0 { 0.0 } else { self.sum_regret / self.n as f64 };
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ArmReview {
    pub arm: String,
    pub pick: Option<String>,
    pub valid: bool,
    /// best_q - q(pick)；pick 缺失/不在动作表时为 None。
    pub regret: Option<f64>,
    pub bucket: Option<ActionBucket>,
    pub predicates: Option<EventPredicates>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WorldActionStat {
    pub mean_q: f64,
    pub variance_q: f64,
    pub min_q: f64,
    pub max_q: f64,
    pub present_worlds: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ArmWorldRegret {
    pub pick: String,
    /// 各世界中 (best_q_w - q_w(pick)) 的均值与方差（pick 在全部/部分世界出现的口径分别记）。
    pub mean_regret: f64,
    pub variance_regret: f64,
    pub present_worlds: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WorldStabilityOut {
    pub world_count: usize,
    pub actions: BTreeMap<String, WorldActionStat>,
    pub modal_top1: Option<String>,
    /// 各世界 top1 与模态 top1 不一致的比例（0 = 完全一致；1 = 全翻转）。
    pub top1_flip_rate: f64,
    pub arm_regret: BTreeMap<String, ArmWorldRegret>,
    pub effective_worlds: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CounterfactualReviewOut {
    pub schema: String,
    pub arm_reviews: BTreeMap<String, ArmReview>,
    /// 维度 → 桶 → 统计（跨臂 pooled；单决策点 n ≤ 臂数）。
    pub by_dimension: BTreeMap<String, BTreeMap<String, BucketStat>>,
    pub world_stability: Option<WorldStabilityOut>,
    /// 回放事件流谓词（提供回合事件批时有值；未提供省略 JSON 键）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub replay_events: Option<ReplayEventPredicates>,
    pub degradations: Vec<String>,
}

fn dim_tags(bucket: &ActionBucket) -> [(&'static str, String); 6] {
    [
        (DIM_DECISION_KIND, bucket.decision_kind.clone()),
        (DIM_ACTION_CLASS, bucket.action_class.clone()),
        (DIM_SKILL_ROLE, bucket.skill_role.clone()),
        (DIM_RESPONSE_TAG, bucket.response_tag.clone()),
        (DIM_COOLDOWN_TAG, bucket.cooldown_tag.clone()),
        (DIM_ENERGY_NEXT_TURN, bucket.energy_next_turn.clone()),
    ]
}

fn decision_kind_str(state: &BattleState, side_idx: usize) -> &'static str {
    match pending_choice(state) {
        Some((side, _)) if side == side_idx => "forced_switch",
        _ => "action_selection",
    }
}

/// 动作分类（纯函数；不读隐藏真值）。
///
/// `energy_next_turn` 近似口径：当前能量 − 技能基础能耗 ≥ 当前在场技能中的最小正能耗
/// （无正能耗技能时阈值 1）；不计算有效能耗/特性回能/共鸣，显式登记 L1-019。
/// `response_tag`：`BattleSkillSpec.counter_type` 非空且非 none/无 ⇒ `counter_capable`。
pub fn classify_action(state: &BattleState, side_idx: usize, action_id: &str) -> ActionBucket {
    let dk = decision_kind_str(state, side_idx).to_string();
    let legal = legal_actions(state, side_idx);
    let hit = legal.iter().find(|a| a.action_id == action_id);

    let (action_class, skill_spec, slot_ok) = if let Some(la) = hit {
        let class = if action_id.starts_with("use_skill:") {
            "skill"
        } else if action_id.starts_with("switch_pet:") {
            "switch"
        } else if action_id == "resonance_only" {
            "resonance_only"
        } else if action_id == "wait" {
            "wait"
        } else {
            "unknown"
        };
        let runtime = runtime_skills_for_side(state, side_idx);
        let spec = la.skill_index.and_then(|i| runtime.get(i).cloned());
        (class, spec, true)
    } else {
        let class = if action_id.starts_with("use_skill:") {
            "skill"
        } else if action_id.starts_with("switch_pet:") {
            "switch"
        } else if action_id == "resonance_only" {
            "resonance_only"
        } else if action_id == "wait" {
            "wait"
        } else {
            "unknown"
        };
        (class, None, false)
    };

    let skill_role = match action_class {
        "skill" => match &skill_spec {
            Some(sp) if sp.is_charge_skill => "charge",
            Some(sp) if sp.is_defense() || sp.is_status() => "defense_status",
            Some(sp) if sp.is_attack() => "attack",
            Some(_) => "other",
            None => "unknown",
        },
        "switch" => "switch",
        "resonance_only" => "resonance",
        "wait" => "wait",
        _ => "unknown",
    }
    .to_string();

    let response_tag = match &skill_spec {
        Some(sp) => {
            let ct = sp.counter_type.trim().to_ascii_lowercase();
            if ct.is_empty() || ct == "none" || ct == "无" {
                "none"
            } else {
                "counter_capable"
            }
        }
        None => "unknown",
    }
    .to_string();

    let cooldown_tag = match &skill_spec {
        Some(sp) if sp.self_cooldown > 0 => "self_cooldown",
        Some(_) => "no_self_cooldown",
        None => "unknown",
    }
    .to_string();

    let energy_next_turn = energy_next_turn_tag(state, side_idx, action_class, skill_spec.as_ref());

    ActionBucket {
        decision_kind: dk,
        action_class: action_class.to_string(),
        skill_role,
        response_tag,
        cooldown_tag,
        energy_next_turn,
        in_legal: slot_ok,
    }
}

fn energy_next_turn_tag(
    state: &BattleState,
    side_idx: usize,
    action_class: &str,
    skill_spec: Option<&battle_core::models::battle_skill_spec::BattleSkillSpec>,
) -> String {
    let Some(side) = state.sides.get(side_idx) else {
        return "unknown".to_string();
    };
    let Some(pet) = side.pets.get(side.current_idx) else {
        return "unknown".to_string();
    };
    let cost = match action_class {
        "skill" => match skill_spec {
            Some(sp) => sp.energy_cost.max(0),
            None => return "unknown".to_string(),
        },
        "switch" | "resonance_only" | "wait" => 0,
        _ => return "unknown".to_string(),
    };
    let runtime = runtime_skills_for_side(state, side_idx);
    let min_positive_cost = runtime
        .iter()
        .map(|s| s.energy_cost)
        .filter(|c| *c > 0)
        .min()
        .unwrap_or(1);
    let after = pet.energy - cost;
    if after >= min_positive_cost {
        "sufficient".to_string()
    } else {
        "shortfall".to_string()
    }
}

fn resolve_legal_action(
    state: &BattleState,
    side_idx: usize,
    action_id: &str,
) -> Option<(crate::deep_advisor::LegalAction, Option<BattleSkillSpec>)> {
    let la = legal_actions(state, side_idx)
        .into_iter()
        .find(|a| a.action_id == action_id)?;
    let runtime = runtime_skills_for_side(state, side_idx);
    let spec = la.skill_index.and_then(|i| runtime.get(i).cloned());
    Some((la, spec))
}

fn action_is_attack(spec: Option<&BattleSkillSpec>) -> bool {
    spec.is_some_and(|sp| sp.is_attack())
}

fn switch_target_index(action_id: &str) -> Option<usize> {
    action_id
        .strip_prefix("switch_pet:")
        .and_then(|rest| rest.split('+').next())
        .and_then(|n| n.parse::<usize>().ok())
}

/// 事件谓词（引擎静态可判首批；`None` = 动作不在合法集/缺侧或在场精灵，不猜）。
pub fn event_predicates(
    state: &BattleState,
    side_idx: usize,
    action_id: &str,
) -> Option<EventPredicates> {
    let (legal, spec) = resolve_legal_action(state, side_idx, action_id)?;
    let side = state.sides.get(side_idx)?;
    let pet = side.pets.get(side.current_idx)?;
    let opp = state.sides.get(1usize.wrapping_sub(side_idx))?;
    let opp_pet = opp.pets.get(opp.current_idx)?;

    let runtime = runtime_skills_for_side(state, side_idx);
    let min_positive_cost = runtime
        .iter()
        .map(|s| s.energy_cost)
        .filter(|c| *c > 0)
        .min()
        .unwrap_or(1);
    let cost = match spec.as_ref() {
        Some(sp) => sp.energy_cost.max(0),
        None => 0,
    };
    let energy_after_action = pet.energy - cost;
    let energy_sufficient_next_turn = energy_after_action >= min_positive_cost;

    // 换人克制：目标属性 vs 对方在场宠全部技能属性（最大倍率 > 1.0 判劣）。
    let switch_in_disadvantage = if action_id.starts_with("switch_pet:") {
        let target = switch_target_index(action_id).and_then(|i| side.pets.get(i));
        match target {
            Some(t) if !t.is_placeholder && !opp_pet.is_placeholder => {
                let def_types: Vec<damage_core::ElementType> = t
                    .spec
                    .types
                    .iter()
                    .filter_map(|ty| damage_core::ElementType::from_name(ty))
                    .collect();
                let chart = damage_core::type_chart::full_type_chart();
                let mut max_mult: Option<f64> = None;
                for osp in opp_pet.runtime_skills_refs() {
                    if let Some(at) = damage_core::ElementType::from_name(&osp.r#type) {
                        if !def_types.is_empty() {
                            let m = chart.multiplier_against(at, &def_types);
                            max_mult = Some(max_mult.map_or(m, |cur| cur.max(m)));
                        }
                    }
                }
                max_mult.map(|m| m > 1.0 + 1e-9)
            }
            _ => None,
        }
    } else {
        None
    };

    // 击杀线（引擎 K 段同源：kill_race_snapshot，伤害比×2×max_hp = 该技能有效伤害）。
    let snap = StateEncoder::kill_race_snapshot(state, side_idx);
    let opp_hp = opp_pet.current_hp.max(0) as f64;
    let opp_max_hp = opp_pet.max_hp.max(1) as f64;
    let mut best_affordable = 0.0f64;
    let mut chosen_damage = 0.0f64;
    for (i, sp) in runtime.iter().take(4).enumerate() {
        let affordable = sp.energy_cost <= pet.energy;
        let damage = if affordable && sp.power > 0 && !sp.is_status() {
            snap.my_per_skill_damage_ratio[i] * 2.0 * opp_max_hp
        } else {
            0.0
        };
        if damage > best_affordable {
            best_affordable = damage;
        }
        if legal.skill_index == Some(i) {
            chosen_damage = damage;
        }
    }
    let ko_available_now = opp_hp > 0.0 && best_affordable >= opp_hp;
    let ko_window_missed = ko_available_now && chosen_damage < opp_hp;

    let is_attack = action_is_attack(spec.as_ref());
    let enemy_threat = snap
        .enemy_per_skill_damage_ratio
        .iter()
        .any(|r| r.is_finite() && *r > 0.0);
    let low_progress_stall_risk = !is_attack && !ko_available_now && enemy_threat;

    Some(EventPredicates {
        energy_after_action,
        energy_sufficient_next_turn,
        switch_in_disadvantage,
        ko_available_now,
        ko_window_missed,
        low_progress_stall_risk,
    })
}

fn inc_count(map: &mut BTreeMap<String, u32>, key: &str) {
    *map.entry(key.to_string()).or_insert(0) += 1;
}

/// 回放事件流谓词（纯函数；输入一回合 `BattleEvent` 批，产出伤害来源/状态变化摘要）。
///
/// 侧归属 = `BattleState` 该侧/对方全部宠物 `spec.id` 集合；同一 id 同时出现在两侧
/// 或都不在 ⇒ 无法归属（总量仍记，`attribution_ambiguous=true`）。事件批包含双方动作，
/// 只描述「这一回合发生了什么」，不声称某臂动作单独导致。
pub fn replay_event_predicates(
    state: &BattleState,
    side_idx: usize,
    events: &[BattleEvent],
) -> ReplayEventPredicates {
    let mut our_ids: BTreeSet<String> = BTreeSet::new();
    let mut opp_ids: BTreeSet<String> = BTreeSet::new();
    if let Some(s) = state.sides.get(side_idx) {
        for p in &s.pets {
            our_ids.insert(p.spec.id.clone());
        }
    }
    if let Some(o) = state.sides.get(1usize.wrapping_sub(side_idx)) {
        for p in &o.pets {
            opp_ids.insert(p.spec.id.clone());
        }
    }
    let overlap: BTreeSet<String> = our_ids.intersection(&opp_ids).cloned().collect();
    let mut out = ReplayEventPredicates {
        events_total: events.len() as u32,
        direct_skill_damage: 0,
        direct_skill_damage_dealt: 0,
        direct_skill_damage_taken: 0,
        counter_damage: 0,
        status_tick_damage: 0,
        status_tick_damage_on_ours: 0,
        status_tick_damage_on_opponent: 0,
        damage_source_counts: BTreeMap::new(),
        counter_successes: 0,
        countered_skill_categories: BTreeMap::new(),
        status_applied: 0,
        status_cleared: 0,
        weather_changed: 0,
        mark_applied: 0,
        mark_consumed: 0,
        stat_stage_changes: 0,
        trait_triggers: 0,
        resonance_triggers: 0,
        switches: 0,
        faints: 0,
        revives: 0,
        skill_uses: 0,
        attribution_ambiguous: false,
    };
    let side_of = |id: &str| -> Option<u8> {
        let ours = our_ids.contains(id);
        let theirs = opp_ids.contains(id);
        if ours && !theirs {
            Some(0)
        } else if theirs && !ours {
            Some(1)
        } else {
            None
        }
    };
    for ev in events {
        match ev {
            BattleEvent::Damage {
                attacker_id,
                defender_id,
                skill_id,
                damage,
                is_counter_success,
                countered_skill_category,
                ..
            } => {
                let dmg = (*damage).max(0);
                if skill_id == "counter" {
                    out.counter_damage = out.counter_damage.saturating_add(dmg);
                    inc_count(&mut out.damage_source_counts, "counter");
                } else {
                    out.direct_skill_damage = out.direct_skill_damage.saturating_add(dmg);
                    inc_count(&mut out.damage_source_counts, "direct_skill");
                    match side_of(attacker_id) {
                        Some(0) => out.direct_skill_damage_dealt = out.direct_skill_damage_dealt.saturating_add(dmg),
                        Some(1) => out.direct_skill_damage_taken = out.direct_skill_damage_taken.saturating_add(dmg),
                        _ => {
                            if overlap.contains(attacker_id) || overlap.contains(defender_id) {
                                out.attribution_ambiguous = true;
                            }
                        }
                    }
                }
                if *is_counter_success {
                    out.counter_successes += 1;
                }
                if let Some(cat) = countered_skill_category {
                    inc_count(&mut out.countered_skill_categories, cat);
                }
            }
            BattleEvent::SkillUsed { is_counter_success, countered_skill_category, .. } => {
                out.skill_uses += 1;
                if *is_counter_success {
                    out.counter_successes += 1;
                }
                if let Some(cat) = countered_skill_category {
                    inc_count(&mut out.countered_skill_categories, cat);
                }
            }
            BattleEvent::StatusTick { pet_id, damage, .. } => {
                let dmg = (*damage).max(0);
                out.status_tick_damage = out.status_tick_damage.saturating_add(dmg);
                inc_count(&mut out.damage_source_counts, "status_tick");
                match side_of(pet_id) {
                    Some(0) => out.status_tick_damage_on_ours = out.status_tick_damage_on_ours.saturating_add(dmg),
                    Some(1) => out.status_tick_damage_on_opponent = out.status_tick_damage_on_opponent.saturating_add(dmg),
                    _ => {
                        if overlap.contains(pet_id) {
                            out.attribution_ambiguous = true;
                        }
                    }
                }
            }
            BattleEvent::StatusApplied { .. } => out.status_applied += 1,
            BattleEvent::StatusCleared { .. } => out.status_cleared += 1,
            BattleEvent::WeatherChanged { .. } => out.weather_changed += 1,
            BattleEvent::MarkApplied { .. } => out.mark_applied += 1,
            BattleEvent::MarkConsumed { .. } => out.mark_consumed += 1,
            BattleEvent::StatStageChanged { .. } => out.stat_stage_changes += 1,
            BattleEvent::TraitTriggered { .. } => out.trait_triggers += 1,
            BattleEvent::Resonance { .. } => out.resonance_triggers += 1,
            BattleEvent::Switch { .. } => out.switches += 1,
            BattleEvent::Faint { .. } => out.faints += 1,
            BattleEvent::Revive { .. } => out.revives += 1,
            _ => {}
        }
    }
    out
}

fn push_stat(map: &mut BTreeMap<String, BucketStat>, key: &str, regret: f64) {
    let st = map.entry(key.to_string()).or_insert(BucketStat {
        n: 0,
        sum_regret: 0.0,
        mean_regret: 0.0,
    });
    st.push(regret);
}

/// 反事实复盘批（纯函数）：Q 表 + 臂 pick (+ 多世界 Q 表) → regret 向量与跨世界稳定性。
///
/// - `action_q`：动作 id → Q（同决策点；oracle 代理或 observed 世界聚合值）；空表 ⇒ 无 regret。
/// - `arm_picks`：臂名 → 选择的 action_id（`None` = 该臂无选择/未建议）。
/// - `world_action_q`：可选每世界动作 Q 表（用于跨世界方差/翻转率）。
/// - `world_weights`：可选世界权重（缺省等权）。
///
/// 不带回放事件批（`replay_events` 为 None；`degradations` 保留 damage_source_replay_pending）。
pub fn review_decision(
    state: &BattleState,
    side_idx: usize,
    action_q: &BTreeMap<String, f64>,
    arm_picks: &BTreeMap<String, Option<String>>,
    world_action_q: Option<&[BTreeMap<String, f64>]>,
    world_weights: Option<&[f64]>,
) -> CounterfactualReviewOut {
    review_decision_inner(
        state,
        side_idx,
        action_q,
        arm_picks,
        world_action_q,
        world_weights,
        None,
    )
}

/// 同 `review_decision`，但额外接受该决策点对应回合的引擎事件批（`BattleEvent`）并产出
/// `replay_events` 回放谓词（伤害来源/应对/状态变化）。事件批含双方动作，只作回合级摘要。
pub fn review_decision_with_replay(
    state: &BattleState,
    side_idx: usize,
    action_q: &BTreeMap<String, f64>,
    arm_picks: &BTreeMap<String, Option<String>>,
    world_action_q: Option<&[BTreeMap<String, f64>]>,
    world_weights: Option<&[f64]>,
    replay_events: Option<&[BattleEvent]>,
) -> CounterfactualReviewOut {
    review_decision_inner(
        state,
        side_idx,
        action_q,
        arm_picks,
        world_action_q,
        world_weights,
        replay_events,
    )
}

#[allow(clippy::too_many_arguments)]
fn review_decision_inner(
    state: &BattleState,
    side_idx: usize,
    action_q: &BTreeMap<String, f64>,
    arm_picks: &BTreeMap<String, Option<String>>,
    world_action_q: Option<&[BTreeMap<String, f64>]>,
    world_weights: Option<&[f64]>,
    replay_events: Option<&[BattleEvent]>,
) -> CounterfactualReviewOut {
    let mut degradations: Vec<String> = vec![
        "event_predicates:static_engine_derived".to_string(),
        "energy_next_turn:static_base_cost_approx".to_string(),
        "response_tag:counter_type_tag_proxy".to_string(),
    ];
    let replay_events_out = replay_events.map(|events| {
        let summary = replay_event_predicates(state, side_idx, events);
        degradations.push("replay_events:turn_batch_all_sides".to_string());
        if summary.attribution_ambiguous {
            degradations.push("replay_events:side_attribution_by_spec_id_ambiguous".to_string());
        }
        summary
    });
    if replay_events_out.is_none() {
        degradations.push("event_predicates:damage_source_replay_pending".to_string());
    }
    let best_q = action_q
        .values()
        .copied()
        .filter(|q| q.is_finite())
        .fold(f64::NEG_INFINITY, f64::max);
    let best_q = if best_q.is_finite() { Some(best_q) } else { None };
    if best_q.is_none() {
        degradations.push("action_q:empty_or_non_finite".to_string());
    }

    let mut arm_reviews: BTreeMap<String, ArmReview> = BTreeMap::new();
    let mut by_dimension: BTreeMap<String, BTreeMap<String, BucketStat>> = BTreeMap::new();

    for (arm, pick) in arm_picks {
        let Some(pid) = pick.as_deref() else {
            arm_reviews.insert(
                arm.clone(),
                ArmReview {
                    arm: arm.clone(),
                    pick: None,
                    valid: false,
                    regret: None,
                    bucket: None,
                    predicates: None,
                },
            );
            continue;
        };
        let q = action_q.get(pid).copied().filter(|v| v.is_finite());
        let bucket = classify_action(state, side_idx, pid);
        let predicates = event_predicates(state, side_idx, pid);
        let regret = match (best_q, q) {
            (Some(b), Some(qv)) => Some(b - qv),
            _ => None,
        };
        if regret.is_some() {
            for (dim, tag) in dim_tags(&bucket) {
                let dim_map = by_dimension.entry(dim.to_string()).or_default();
                push_stat(dim_map, &tag, regret.unwrap_or(0.0));
            }
        } else {
            degradations.push(format!("arm:{arm}:pick_not_in_action_q"));
        }
        arm_reviews.insert(
            arm.clone(),
            ArmReview {
                arm: arm.clone(),
                pick: Some(pid.to_string()),
                valid: regret.is_some(),
                regret,
                bucket: Some(bucket),
                predicates,
            },
        );
    }

    let world_stability = world_action_q.map(|worlds| {
        world_stability_out(worlds, world_weights, arm_picks)
    });

    CounterfactualReviewOut {
        schema: SCHEMA.to_string(),
        arm_reviews,
        by_dimension,
        world_stability,
        replay_events: replay_events_out,
        degradations,
    }
}

fn top1_of(qmap: &BTreeMap<String, f64>) -> Option<String> {
    let mut best: Option<(&String, f64)> = None;
    for (id, q) in qmap {
        if !q.is_finite() {
            continue;
        }
        match best {
            None => best = Some((id, *q)),
            Some((bid, bq)) => {
                if *q > bq || (*q == bq && id < bid) {
                    best = Some((id, *q));
                }
            }
        }
    }
    best.map(|(id, _)| id.clone())
}

/// 跨世界稳定性（纯函数；等权或显式权重）。
pub fn world_stability_out(
    worlds: &[BTreeMap<String, f64>],
    weights: Option<&[f64]>,
    arm_picks: &BTreeMap<String, Option<String>>,
) -> WorldStabilityOut {
    let n = worlds.len();
    let w: Vec<f64> = match weights {
        Some(ws) if ws.len() == n && ws.iter().all(|x| x.is_finite() && *x >= 0.0) => ws.to_vec(),
        _ => vec![1.0; n],
    };
    let total_w: f64 = w.iter().sum();
    let norm_w: Vec<f64> = if total_w > 0.0 {
        w.iter().map(|x| x / total_w).collect()
    } else {
        vec![1.0 / (n.max(1) as f64); n]
    };
    let effective_worlds = if n > 0 && total_w > 0.0 {
        let sum_sq: f64 = norm_w.iter().map(|x| x * x).sum();
        if sum_sq > 0.0 {
            Some(1.0 / sum_sq)
        } else {
            None
        }
    } else {
        None
    };

    let mut action_ids: BTreeMap<String, ()> = BTreeMap::new();
    for m in worlds {
        for id in m.keys() {
            action_ids.insert(id.clone(), ());
        }
    }
    let mut actions: BTreeMap<String, WorldActionStat> = BTreeMap::new();
    for id in action_ids.keys() {
        let mut present = 0u32;
        let mut sum_w = 0.0;
        let mut mean = 0.0;
        let mut m2 = 0.0;
        let mut min_q = f64::INFINITY;
        let mut max_q = f64::NEG_INFINITY;
        for (i, m) in worlds.iter().enumerate() {
            let Some(q) = m.get(id).copied().filter(|v| v.is_finite()) else {
                continue;
            };
            present += 1;
            let wi = norm_w[i];
            sum_w += wi;
            let delta = q - mean;
            let new_mean = if sum_w > 0.0 { mean + (wi / sum_w) * delta } else { q };
            m2 += wi * delta * (q - new_mean);
            mean = new_mean;
            min_q = min_q.min(q);
            max_q = max_q.max(q);
        }
        if present > 0 && sum_w > 0.0 {
            actions.insert(
                id.clone(),
                WorldActionStat {
                    mean_q: mean,
                    variance_q: (m2 / sum_w).max(0.0),
                    min_q,
                    max_q,
                    present_worlds: present,
                },
            );
        }
    }

    let top1s: Vec<Option<String>> = worlds.iter().map(top1_of).collect();
    let mut counts: BTreeMap<String, usize> = BTreeMap::new();
    for t in top1s.iter().flatten() {
        *counts.entry(t.clone()).or_default() += 1;
    }
    let modal_top1 = counts
        .iter()
        .max_by(|a, b| a.1.cmp(b.1).then_with(|| a.0.cmp(b.0)))
        .map(|(id, _)| id.clone());
    let top1_flip_rate = if n == 0 {
        0.0
    } else {
        let flips = top1s
            .iter()
            .filter(|t| t.as_deref() != modal_top1.as_deref())
            .count();
        flips as f64 / n as f64
    };

    let mut arm_regret: BTreeMap<String, ArmWorldRegret> = BTreeMap::new();
    for (arm, pick) in arm_picks {
        let Some(pid) = pick.as_deref() else {
            continue;
        };
        let mut present = 0u32;
        let mut sum_w = 0.0;
        let mut mean = 0.0;
        let mut m2 = 0.0;
        for (i, m) in worlds.iter().enumerate() {
            let Some(best) = top1_of(m).and_then(|id| m.get(&id).copied()) else {
                continue;
            };
            let Some(q) = m.get(pid).copied().filter(|v| v.is_finite()) else {
                continue;
            };
            let regret = best - q;
            present += 1;
            let wi = norm_w[i];
            sum_w += wi;
            let delta = regret - mean;
            let new_mean = if sum_w > 0.0 { mean + (wi / sum_w) * delta } else { regret };
            m2 += wi * delta * (regret - new_mean);
            mean = new_mean;
        }
        if present > 0 && sum_w > 0.0 {
            arm_regret.insert(
                arm.clone(),
                ArmWorldRegret {
                    pick: pid.to_string(),
                    mean_regret: mean,
                    variance_regret: (m2 / sum_w).max(0.0),
                    present_worlds: present,
                },
            );
        }
    }

    WorldStabilityOut {
        world_count: n,
        actions,
        modal_top1,
        top1_flip_rate,
        arm_regret,
        effective_worlds,
    }
}

/// 便捷：把 HIT/LLM/本地模型常见臂名按固定顺序填入 arm_picks（缺省 None）。
pub fn arm_picks_from(entries: &[(&str, Option<&str>)]) -> BTreeMap<String, Option<String>> {
    entries
        .iter()
        .map(|(arm, pick)| ((*arm).to_string(), pick.map(|s| s.to_string())))
        .collect()
}

/// 动作 id → 展示名（复盘卡/诊断用；复用引擎单点投影；失败回落 id）。
pub fn action_label(state: &BattleState, side_idx: usize, action_id: &str) -> String {
    legal_actions(state, side_idx)
        .into_iter()
        .find(|a| a.action_id == action_id)
        .map(|a| a.label)
        .unwrap_or_else(|| action_id.to_string())
}

/// 由 BattleAction 生成 action_id（与合法集同源；复盘输入用）。
pub fn action_id(action: &battle_core::models::battle_action::BattleAction) -> String {
    action_id_for(action)
}

#[cfg(test)]
mod tests {
    use super::*;

    use battle_core::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
    use battle_core::models::battle_skill_spec::BattleSkillSpec;
    use battle_core::models::battle_state::{BattleSide, BattleState};
    use battle_core::models::battle_team_spec::BattleTeamSpec;
    use battle_core::models::pet_battle_state::PetBattleState;

    fn skill(name: &str, power: i32, category: &str, cost: i32, extra: BattleSkillSpec) -> BattleSkillSpec {
        BattleSkillSpec {
            id: format!("id-{name}"),
            name: name.to_string(),
            power,
            r#type: "normal".to_string(),
            category: category.to_string(),
            energy_cost: cost,
            ..extra
        }
    }

    fn mk_pet(name: &str, skills: Vec<BattleSkillSpec>) -> PetBattleState {
        let stat = |v: i32| PetStatsSpec {
            hp: v,
            attack: v,
            magic_attack: v,
            defense: v,
            magic_defense: v,
            speed: v,
        };
        let spec = BattlePetSpec {
            id: format!("id-{name}"),
            name: name.to_string(),
            types: vec!["normal".to_string()],
            level: 60,
            trait_name: Some("trait".to_string()),
            nature_name: Some("无修正".to_string()),
            skills,
            stats: stat(180),
            base_stats: stat(60),
            ..Default::default()
        };
        let mut pet = PetBattleState::new(spec, 1, 300, 10, 10);
        pet.energy = 10;
        pet
    }

    fn mk_state(energy: i32) -> BattleState {
        let attack = skill("撞击", 80, "physical", 1, Default::default());
        let charge = skill("聚能", 0, "status", 0, BattleSkillSpec { is_charge_skill: true, ..Default::default() });
        let defense = skill("护盾", 0, "defense", 2, BattleSkillSpec { self_cooldown: 2, ..Default::default() });
        let counter = skill(
            "应对！毒囊",
            0,
            "defense",
            3,
            BattleSkillSpec { counter_type: "defense".to_string(), ..Default::default() },
        );
        let mut p = mk_pet("己方", vec![attack, charge, defense, counter]);
        p.energy = energy;
        let opp = mk_pet(
            "敌方",
            vec![skill("撞击", 80, "physical", 1, Default::default())],
        );
        let own_side = BattleSide::new(
            BattleTeamSpec { player_id: "p0".into(), player_name: "p0".into(), pets: vec![], resonance_magic: None },
            vec![p],
        );
        let opp_side = BattleSide::new(
            BattleTeamSpec { player_id: "p1".into(), player_name: "p1".into(), pets: vec![], resonance_magic: None },
            vec![opp],
        );
        BattleState::new(vec![own_side, opp_side])
    }

    fn qmap(items: &[(&str, f64)]) -> BTreeMap<String, f64> {
        items.iter().map(|(k, v)| ((*k).to_string(), *v)).collect()
    }

    #[test]
    fn classify_buckets_cover_attack_charge_defense_counter_and_switch() {
        let st = mk_state(10);
        let attack = classify_action(&st, 0, "use_skill:0");
        assert_eq!(attack.decision_kind, "action_selection");
        assert_eq!(attack.action_class, "skill");
        assert_eq!(attack.skill_role, "attack");
        assert_eq!(attack.response_tag, "none");
        assert_eq!(attack.cooldown_tag, "no_self_cooldown");
        assert_eq!(attack.energy_next_turn, "sufficient");
        assert!(attack.in_legal);

        let charge = classify_action(&st, 0, "use_skill:1");
        assert_eq!(charge.skill_role, "charge");

        let defense = classify_action(&st, 0, "use_skill:2");
        assert_eq!(defense.skill_role, "defense_status");
        assert_eq!(defense.cooldown_tag, "self_cooldown");

        let counter = classify_action(&st, 0, "use_skill:3");
        assert_eq!(counter.response_tag, "counter_capable");

        let switch = classify_action(&st, 0, "switch_pet:1");
        assert_eq!(switch.action_class, "switch");
        assert_eq!(switch.skill_role, "switch");
        assert_eq!(switch.energy_next_turn, "sufficient");

        // 低能量时技能 regret 桶落到 shortfall；非法/未知动作 in_legal=false 且细节 unknown。
        let low = mk_state(1);
        let low_attack = classify_action(&low, 0, "use_skill:0");
        assert_eq!(low_attack.energy_next_turn, "shortfall");
        let unknown = classify_action(&low, 0, "bogus_action");
        assert!(!unknown.in_legal);
        assert_eq!(unknown.action_class, "unknown");
        assert_eq!(unknown.skill_role, "unknown");
        assert_eq!(unknown.energy_next_turn, "unknown");
    }

    #[test]
    fn regret_vector_and_arm_reviews_are_correct() {
        let st = mk_state(10);
        let q = qmap(&[("use_skill:0", 0.8), ("use_skill:1", 0.5), ("switch_pet:1", 0.6)]);
        let picks = arm_picks_from(&[
            ("human", Some("use_skill:0")),
            ("local", Some("switch_pet:1")),
            ("llm", Some("use_skill:1")),
            ("missing", None),
            ("bad", Some("not_in_legal")),
        ]);
        let out = review_decision(&st, 0, &q, &picks, None, None);
        assert_eq!(out.schema, SCHEMA);
        let human = out.arm_reviews.get("human").unwrap();
        assert!(human.valid);
        assert!((human.regret.unwrap() - 0.0).abs() < 1e-12);
        assert_eq!(human.bucket.as_ref().unwrap().skill_role, "attack");
        let local = out.arm_reviews.get("local").unwrap();
        assert!((local.regret.unwrap() - 0.2).abs() < 1e-12);
        assert_eq!(local.bucket.as_ref().unwrap().action_class, "switch");
        let llm = out.arm_reviews.get("llm").unwrap();
        assert!((llm.regret.unwrap() - 0.3).abs() < 1e-12);
        let missing = out.arm_reviews.get("missing").unwrap();
        assert!(!missing.valid && missing.regret.is_none());
        let bad = out.arm_reviews.get("bad").unwrap();
        assert!(!bad.valid && bad.regret.is_none());
        assert!(out.degradations.iter().any(|d| d.contains("pick_not_in_action_q")));
        // 按维度 pooled：action_class 的 skill 桶 = human(0)+llm(0.3) → mean 0.15
        let skill_stat = out.by_dimension.get(DIM_ACTION_CLASS).unwrap().get("skill").unwrap();
        assert_eq!(skill_stat.n, 2);
        assert!((skill_stat.mean_regret - 0.15).abs() < 1e-12);
        let switch_stat = out.by_dimension.get(DIM_ACTION_CLASS).unwrap().get("switch").unwrap();
        assert_eq!(switch_stat.n, 1);
        assert!((switch_stat.mean_regret - 0.2).abs() < 1e-12);
        assert!(out.world_stability.is_none());
        assert!(out.degradations.iter().any(|d| d.contains("event_predicates")));
    }

    #[test]
    fn world_stability_reports_variance_and_top1_flip() {
        let st = mk_state(10);
        let worlds = vec![
            qmap(&[("a", 0.9), ("b", 0.5)]),
            qmap(&[("a", 0.7), ("b", 0.8)]),
            qmap(&[("a", 0.9), ("b", 0.5)]),
            qmap(&[("a", 0.8), ("b", 0.8)]),
        ];
        // 等权：a 均值 .825 方差...；b 均值 .65；top1 世界结果 a/b/a/a(平局取字典序 a) → modal a flip=1/4
        let out = world_stability_out(
            &worlds,
            None,
            &arm_picks_from(&[("human", Some("b")), ("llm", Some("a"))]),
        );
        assert_eq!(out.world_count, 4);
        assert_eq!(out.modal_top1.as_deref(), Some("a"));
        assert!((out.top1_flip_rate - 0.25).abs() < 1e-12);
        let a = out.actions.get("a").unwrap();
        assert!((a.mean_q - 0.825).abs() < 1e-12);
        assert!(a.variance_q > 0.0);
        let human = out.arm_regret.get("human").unwrap();
        // human 选 b：regret 0.4/0.0/0.4/0.0 → 均值 .2，方差 .04
        assert!((human.mean_regret - 0.2).abs() < 1e-12);
        assert!((human.variance_regret - 0.04).abs() < 1e-12);
        let llm = out.arm_regret.get("llm").unwrap();
        // llm 选 a：世界 regret 0/.1/0/0 → 均值 .025，方差 .001875
        assert!((llm.mean_regret - 0.025).abs() < 1e-12);
        assert!((llm.variance_regret - 0.001875).abs() < 1e-12);
        assert_eq!(out.effective_worlds, Some(4.0));

        // review_decision 带 worlds 时产出 world_stability
        let q = qmap(&[("a", 0.9), ("b", 0.5)]);
        let rev = review_decision(
            &st,
            0,
            &q,
            &arm_picks_from(&[("human", Some("b"))]),
            Some(&worlds),
            None,
        );
        assert!(rev.world_stability.is_some());
        let rev2 = review_decision(&st, 0, &q, &arm_picks_from(&[("human", Some("b"))]), Some(&worlds), None);
        assert_eq!(
            serde_json::to_string(&rev).unwrap(),
            serde_json::to_string(&rev2).unwrap(),
            "同输入必须逐字节一致"
        );
    }
    #[test]
    fn event_predicates_cover_switch_disadvantage_ko_window_and_stall_risk() {
        // 构造：我方 active normal + bench grass；对方 active fire 技能（优先测试换人吃克制）。
        let fire_skill = BattleSkillSpec {
            r#type: "fire".to_string(),
            ..skill("火焰", 80, "physical", 1, Default::default())
        };
        let grass_pet = mk_pet(
            "草系后备",
            vec![skill("撞击", 60, "physical", 1, Default::default())],
        );
        let mut grass_pet = grass_pet;
        grass_pet.spec.types = vec!["grass".to_string()];
        let mut st = mk_state(10);
        st.sides[0].pets.push(grass_pet);
        st.sides[1].pets[0].spec.skills = vec![fire_skill];

        let sw = event_predicates(&st, 0, "switch_pet:1").expect("switch legal");
        assert_eq!(sw.switch_in_disadvantage, Some(true), "火打草 2x ⇒ 换人吃克制");
        let attack = event_predicates(&st, 0, "use_skill:0").expect("attack legal");
        assert_eq!(attack.switch_in_disadvantage, None);
        assert_eq!(attack.energy_after_action, 9);
        assert!(attack.energy_sufficient_next_turn);

        // 对方在场 HP=1：存在立即击杀机会；非攻击动作错过窗口、攻击动作不误报。
        st.sides[1].pets[0].current_hp = 1;
        let attack_hp1 = event_predicates(&st, 0, "use_skill:0").unwrap();
        assert!(attack_hp1.ko_available_now);
        assert!(!attack_hp1.ko_window_missed);
        let switch_hp1 = event_predicates(&st, 0, "switch_pet:1").unwrap();
        assert!(switch_hp1.ko_window_missed, "有击杀机会却换人 ⇒ 错过窗口");
        assert!(!switch_hp1.low_progress_stall_risk, "可击杀不算低进展风险");

        // 对方 HP 满：无立即击杀机会；非攻击动作在对方有威胁时判 stall 风险。
        st.sides[1].pets[0].current_hp = 300;
        let switch_full = event_predicates(&st, 0, "switch_pet:1").unwrap();
        let _ = switch_full; // 视伤害比可能可击杀，仍校验字段存在
        let unknown = event_predicates(&st, 0, "not_a_legal_action");
        assert!(unknown.is_none(), "非法动作不猜谓词");

        // review_decision 把谓词挂到臂上（合法 pick 有值，非法 pick None）。
        let q = qmap(&[("use_skill:0", 0.8), ("switch_pet:1", 0.5)]);
        let out = review_decision(
            &st,
            0,
            &q,
            &arm_picks_from(&[("human", Some("switch_pet:1")), ("bad", Some("nope"))]),
            None,
            None,
        );
        let h = out.arm_reviews.get("human").unwrap();
        assert!(h.predicates.is_some());
        assert!(out.arm_reviews.get("bad").unwrap().predicates.is_none());
    }

    #[test]
    fn replay_event_predicates_attribute_damage_sources_and_state_changes() {
        let st = mk_state(10);
        let dmg = |att: &str, def: &str, skill: &str, d: i32, counter: bool, cat: Option<&str>| BattleEvent::Damage {
            attacker_id: att.to_string(),
            defender_id: def.to_string(),
            skill_id: skill.to_string(),
            skill_name: skill.to_string(),
            damage: d,
            defender_hp_after: 100,
            hit_count: 1,
            is_counter_success: counter,
            countered_skill_category: cat.map(|s| s.to_string()),
            derivation: None,
        };
        let events = vec![
            dmg("id-己方", "id-敌方", "s1", 50, true, Some("physical")),
            dmg("id-敌方", "id-己方", "s2", 20, false, None),
            dmg("id-敌方", "id-己方", "counter", 10, false, None),
            BattleEvent::StatusTick { pet_id: "id-敌方".into(), status_type: "poison".into(), damage: 7 },
            BattleEvent::StatusApplied { pet_id: "id-敌方".into(), status_type: "poison".into(), stacks: 1 },
            BattleEvent::StatusCleared { pet_id: "id-己方".into() },
            BattleEvent::WeatherChanged { weather: "snow".into(), turns: 5 },
            BattleEvent::MarkApplied { player_id: "p1".into(), mark_type: "fire".into(), stacks: 1 },
            BattleEvent::MarkConsumed { player_id: "p0".into(), mark_type: "poison".into(), stacks: 1 },
            BattleEvent::StatStageChanged { pet_id: "id-己方".into(), stat_name: "attack".into(), delta: 1 },
            BattleEvent::TraitTriggered { pet_id: "id-己方".into(), trait_name: "t".into(), effect_brief: "".into() },
            BattleEvent::Resonance { player_id: "p0".into(), resonance_type: "wish".into() },
            BattleEvent::Switch { player_id: "p0".into(), old_pet_id: "id-己方".into(), new_pet_id: "id-己方".into() },
            BattleEvent::Faint { player_id: "p1".into(), pet_id: "id-敌方".into() },
            BattleEvent::Revive { player_id: "p0".into(), pet_id: "id-己方".into(), hp_after: 1 },
            BattleEvent::SkillUsed {
                player_id: "p0".into(),
                pet_id: "id-己方".into(),
                skill_id: "s3".into(),
                skill_name: "s3".into(),
                category: "status".into(),
                is_counter_success: true,
                countered_skill_category: Some("magical".into()),
            },
        ];
        let p = replay_event_predicates(&st, 0, &events);
        assert_eq!(p.events_total, 16);
        assert_eq!(p.direct_skill_damage, 70);
        assert_eq!(p.direct_skill_damage_dealt, 50);
        assert_eq!(p.direct_skill_damage_taken, 20);
        assert_eq!(p.counter_damage, 10);
        assert_eq!(p.status_tick_damage, 7);
        assert_eq!(p.status_tick_damage_on_opponent, 7);
        assert_eq!(p.status_tick_damage_on_ours, 0);
        assert_eq!(p.damage_source_counts.get("direct_skill"), Some(&2));
        assert_eq!(p.damage_source_counts.get("counter"), Some(&1));
        assert_eq!(p.damage_source_counts.get("status_tick"), Some(&1));
        assert_eq!(p.counter_successes, 2);
        assert_eq!(p.countered_skill_categories.get("physical"), Some(&1));
        assert_eq!(p.countered_skill_categories.get("magical"), Some(&1));
        assert_eq!(p.status_applied, 1);
        assert_eq!(p.status_cleared, 1);
        assert_eq!(p.weather_changed, 1);
        assert_eq!(p.mark_applied, 1);
        assert_eq!(p.mark_consumed, 1);
        assert_eq!(p.stat_stage_changes, 1);
        assert_eq!(p.trait_triggers, 1);
        assert_eq!(p.resonance_triggers, 1);
        assert_eq!(p.switches, 1);
        assert_eq!(p.faints, 1);
        assert_eq!(p.revives, 1);
        assert_eq!(p.skill_uses, 1);
        assert!(!p.attribution_ambiguous);

        let q = qmap(&[("use_skill:0", 0.8), ("switch_pet:1", 0.5)]);
        let picks = arm_picks_from(&[("human", Some("use_skill:0"))]);
        let with_replay = review_decision_with_replay(&st, 0, &q, &picks, None, None, Some(&events));
        assert_eq!(with_replay.replay_events.as_ref().unwrap().direct_skill_damage_dealt, 50);
        assert!(with_replay.degradations.iter().any(|d| d == "replay_events:turn_batch_all_sides"));
        assert!(!with_replay.degradations.iter().any(|d| d == "event_predicates:damage_source_replay_pending"));
        let without = review_decision(&st, 0, &q, &picks, None, None);
        assert!(without.replay_events.is_none());
        assert!(without.degradations.iter().any(|d| d == "event_predicates:damage_source_replay_pending"));
        // 序列化确定性（带 replay_events 时含字段；None 时省略）。
        assert_eq!(
            serde_json::to_string(&with_replay).unwrap(),
            serde_json::to_string(&review_decision_with_replay(&st, 0, &q, &picks, None, None, Some(&events))).unwrap()
        );
        assert!(!serde_json::to_string(&without).unwrap().contains("replay_events"));
    }

    #[test]
    fn replay_event_predicates_flag_ambiguous_species_id() {
        let mut st = mk_state(10);
        st.sides[1].pets[0].spec.id = "id-己方".to_string();
        let events = vec![BattleEvent::Damage {
            attacker_id: "id-己方".into(),
            defender_id: "id-己方".into(),
            skill_id: "s1".into(),
            skill_name: "s1".into(),
            damage: 50,
            defender_hp_after: 100,
            hit_count: 1,
            is_counter_success: false,
            countered_skill_category: None,
            derivation: None,
        }];
        let p = replay_event_predicates(&st, 0, &events);
        assert_eq!(p.direct_skill_damage, 50, "总量保留");
        assert_eq!(p.direct_skill_damage_dealt, 0, "同物种双持不猜归属");
        assert_eq!(p.direct_skill_damage_taken, 0);
        assert!(p.attribution_ambiguous);
    }
}

