//! 对位/局面画像（ADR-505）· 纯引擎派生的结构化判断。
//!
//! ## 当前实际实现效果（v1 MVP）
//! - **输入**：一个 `BattleState` + 观察方 `side`（0/1）+ `BattleEngine`（调用方注入克制解析器/特性钩子）。
//! - **两层输出**：
//!   - [`PositionProfile`]（精灵对位/局面层，快变）：当前在场精灵的正面交换卡
//!     [`PairExchange`]、当前在场各运行时技能 × 敌方最佳回应的完整动作对
//!     [`SkillActionPair`]（含出手序/击杀打断/纯状态技显式 None）、退路/后备 [`RetreatProfile`]、
//!     节奏 [`TempoProfile`]、预判对方换人时的双换构造 [`EnemySwitchPlan`]；
//!   - [`LineupProfile`]（阵容对位层，慢变）：所有存活宠物对的交换卡 + 敌方威胁答案数/我方克星数。
//! - **单宠交换卡口径**（[`PairExchange`]）：
//!   - 伤害走 `preview::one_skill`（与面板预览/实战同公式、同连击/应对通道），不另写公式；
//!   - 速度走 `BattleEngine::effective_speed`（含能力等级 buff / 减速印记 / 条件被动）；
//!   - 以「各自当前可用的最高伤害技能」做静态击杀赛跑：
//!     `hits_to_ko = ceil(目标当前 HP / 单次总伤害)`，先手按 `priority → 有效速度` 判；
//!     `ko_now` = 可用技能单次伤害 ≥ 目标当前 HP；
//!     `verdict` 为静态交换判据（优/均/劣），**不是 MCTS 胜率**；
//!   - `energy_cost` 取 `preview_effective_energy_cost`（与合法性/结算同源）；
//!   - 技能不可用（能量不足）时回退展示最高潜在伤害，但 `usable_now=false`，
//!     且不参与 `hits_to_ko/ko_now`。
//! - **退路/双换**：换入候选在状态副本上经 `preview::scratch_state_with` 触发入场特性后演算
//!   （与 `bench_entry_preview` 同口径）；`enemy_switch_plans` 列出「对方换到某只 → 我方可换入的每只」
//!   的结果对位卡，用于识别预判换人/双换构造优势对位。
//! - **不做**：不改引擎/数值；不读隐藏真值（调用方传入的 `BattleState` 是什么口径就是什么口径，
//!   信念区间/世界采样由上层传入多个状态）；不产出胜率/概率；不包含风格偏好。
//!
//! 合规：✅ L1-016（单点派生，伤害复用 `preview::one_skill`）/ L1-018（数值真源=引擎）/
//! L1-019（不可算返回 None，不猜）/ L2-004（纯逻辑可单测）。

use serde::{Deserialize, Serialize};

use battle_core::engine::battle_engine::BattleEngine;
use battle_core::engine::runtime_skills_for_side;
use battle_core::engine::skill_phase_resolver::SkillPhaseResolver;
use battle_core::models::battle_skill_spec::BattleSkillSpec;
use battle_core::models::battle_state::BattleState;
use battle_core::models::pet_battle_state::PetBattleState;

use crate::preview;

pub const POSITION_PROFILE_SCHEMA: &str = "position_profile/v1";
pub const LINEUP_PROFILE_SCHEMA: &str = "lineup_profile/v1";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SpeedOrder {
    MyFirst,
    EnemyFirst,
    Tie,
}

/// 静态交换判据（从观察方 `side` 视角）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ExchangeVerdict {
    Favorable,
    Even,
    Unfavorable,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Initiative {
    MyThreat,
    EnemyThreat,
    MutualThreat,
    Neutral,
}

/// 宠物简要身份 + 当前资源。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PetRef {
    pub slot: usize,
    pub name: String,
    pub types: Vec<String>,
    pub level: i32,
    pub hp: i32,
    pub max_hp: i32,
    pub hp_percent: f64,
    pub energy: i32,
    pub energy_cap: i32,
}

/// 单方向最佳攻击技摘要（当前可用优先；无可用则回退最高潜在伤害并标 `usable_now=false`）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StrikeSummary {
    pub skill_name: String,
    pub skill_type: String,
    pub category: String,
    pub power: i32,
    pub effective_power: i32,
    pub type_multiplier: f64,
    /// 单次施放总伤害（连击已乘算；引擎口径）。
    pub damage: i32,
    /// 占受击方最大 HP 百分比。
    pub target_max_hp_percent: f64,
    /// 占受击方当前 HP 百分比。
    pub target_current_hp_percent: f64,
    pub hit_count: i32,
    pub energy_cost: i32,
    pub usable_now: bool,
    pub priority: i32,
    pub counter_capable: bool,
    pub counter_damage: i32,
}

/// 单对宠物交换卡：双方都留场时的静态对位摘要。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PairExchange {
    pub my: PetRef,
    pub enemy: PetRef,
    pub my_speed: i32,
    pub enemy_speed: i32,
    pub speed_order: SpeedOrder,
    /// 双方各用自己的最佳可用技能时的行动先后（先比 priority，再比速度）。
    pub action_order: SpeedOrder,
    pub my_best: Option<StrikeSummary>,
    pub enemy_best: Option<StrikeSummary>,
    pub my_ko_now: bool,
    pub enemy_ko_now: bool,
    pub my_hits_to_ko: Option<i32>,
    pub enemy_hits_to_ko: Option<i32>,
    /// 静态交换判据（从 `my` 侧视角）；不是 MCTS 胜率。
    pub verdict: ExchangeVerdict,
}

/// 我方单个运行时技能 × 敌方最佳回应的完整动作对摘要（静态赛跑；不是 MCTS 胜率）。
///
/// - `my_strike` = 该技能对敌方当前在场宠的即时伤害摘要（纯状态/防御技/伤害 0 → None，
///   不猜状态效果，显式留空）；`usable_now` 取技能有效能耗（与合法性同源）。
/// - `enemy_best` = 敌方对当前我方在场宠的最佳可用攻击回应（与 `PairExchange.enemy_best` 同口径）。
/// - 行动序按 `技能 priority → 有效速度`；`kills_before_enemy` 表示我方先手且该技能可击杀敌方
///   （此时敌方不会出手：`incoming_pct_of_current_hp=0`、`enemy_ko_now=false`）。
/// - `my_ko_now` 在「敌方先手且可击杀我方」时为 false（我方技能来不及执行）；`verdict` 用与
///   `PairExchange` 相同的静态交换判据 `race_verdict`。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SkillActionPair {
    pub skill_index: usize,
    pub skill_name: String,
    pub skill_type: String,
    pub category: String,
    pub power: i32,
    pub priority: i32,
    pub energy_cost: i32,
    /// 能量是否足够施放该技能（与合法性/结算同源）。
    pub usable_now: bool,
    /// 该技能伤害摘要（无伤害/状态技 = None）。
    pub my_strike: Option<StrikeSummary>,
    /// 敌方当前在场宠的最佳可用攻击回应。
    pub enemy_best: Option<StrikeSummary>,
    /// 我方该技能（priority/速度）对敌方最佳回应的行动先后。
    pub action_order: SpeedOrder,
    /// 我方先手且该技能可击杀敌方（敌方不出手）。
    pub kills_before_enemy: bool,
    /// 我方能否完成击杀（考虑敌方先手击杀会打断我方技能）。
    pub my_ko_now: bool,
    /// 敌方能否击杀我方（我方先手击杀时敌方不出手 → false）。
    pub enemy_ko_now: bool,
    pub my_hits_to_ko: Option<i32>,
    pub enemy_hits_to_ko: Option<i32>,
    /// 若敌方出手，其最佳回应伤害占我方当前 HP 百分比；敌方不出手为 0。
    pub incoming_pct_of_current_hp: f64,
    /// 该技能动作对下我方能否吃下敌方回应（敌方不出手为 true）。
    pub survives_response: bool,
    /// 静态动作对判据（我方该技能 × 敌方最佳回应）；不是 MCTS 胜率。
    pub verdict: ExchangeVerdict,
}

/// 后备换入某项：若把该后备换上、对位敌方当前在场。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SwitchInOption {
    pub slot: usize,
    pub name: String,
    pub hp_percent: f64,
    /// 敌方当前在场最佳可用技能打在该后备身上的伤害占其当前 HP 百分比。
    pub incoming_damage_pct_of_current_hp: f64,
    /// 换入后能否吃下敌方当前在场最佳一击（伤害 < 当前 HP；敌方无可用攻击也为 true）。
    pub survives_best_hit: bool,
    /// 该后备对敌方当前在场的静态交换判据（从观察方视角）。
    pub answer_verdict: ExchangeVerdict,
    pub pair: PairExchange,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RetreatProfile {
    pub my_alive_bench_slots: Vec<usize>,
    pub enemy_alive_bench_slots: Vec<usize>,
    pub my_switch_ins: Vec<SwitchInOption>,
    pub safe_switch_in_count: usize,
    pub bench_answer_count: usize,
    pub enemy_safe_switch_in_count: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TempoProfile {
    pub my_threatens_ko: bool,
    pub enemy_threatens_ko: bool,
    pub initiative: Initiative,
    pub my_free_switch: bool,
    pub enemy_free_switch: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DoubleSwitchOption {
    pub my_in_slot: usize,
    pub my_in_name: String,
    pub my_hp_percent: f64,
    pub verdict: ExchangeVerdict,
    pub my_best: Option<StrikeSummary>,
    pub enemy_best: Option<StrikeSummary>,
    pub my_ko_now: bool,
    pub enemy_ko_now: bool,
    pub my_hits_to_ko: Option<i32>,
    pub enemy_hits_to_ko: Option<i32>,
    pub speed_order: SpeedOrder,
}

/// 预判「敌方换上某只」时：我方留场结果 + 我方各后备换入（双换）结果。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EnemySwitchPlan {
    pub enemy_in_slot: usize,
    pub enemy_in_name: String,
    /// 对方换入该只、我方留在场上时的结果卡；我方当前无可用出战宠（如强制换人）→ None。
    pub my_active_stay: Option<PairExchange>,
    /// 我方同时换入各后备（双换）的结果；顺序 = 我方后备槽位升序。
    pub my_bench_answers: Vec<DoubleSwitchOption>,
    pub favorable_answer_count: usize,
}

/// 精灵对位/局面层画像（快变）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PositionProfile {
    pub schema: String,
    pub side: usize,
    /// 当前在场精灵的正面交换卡；我方当前宠不可战（强制换人暂停）→ None，
    /// 此时退路/后备换入仍会照常计算并在 `degradations` 留痕。
    pub active: Option<PairExchange>,
    /// 当前在场我方各运行时技能 × 敌方最佳回应的完整动作对（按技能索引升序；
    /// 强制换人暂停无当前在场时为空）。
    pub skill_action_pairs: Vec<SkillActionPair>,
    pub retreat: RetreatProfile,
    pub tempo: TempoProfile,
    pub enemy_switch_plans: Vec<EnemySwitchPlan>,
    pub degradations: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EnemyAnswerCount {
    pub enemy_slot: usize,
    pub enemy_name: String,
    /// 我方存活宠中对这只敌方宠交换判据为 Favorable 的槽位。
    pub answer_slots: Vec<usize>,
    /// 我方存活宠中判据为 Even 的槽位。
    pub even_slots: Vec<usize>,
    pub answer_count: usize,
    pub even_count: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MyPredatorCount {
    pub my_slot: usize,
    pub my_name: String,
    /// 敌方存活宠中对该我方宠判据为 Unfavorable（即对方占优）的槽位。
    pub predator_slots: Vec<usize>,
    pub predator_count: usize,
}

/// 阵容对位层画像（慢变的结构摘要）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LineupProfile {
    pub schema: String,
    pub side: usize,
    pub alive_my: usize,
    pub alive_enemy: usize,
    pub pair_cards: Vec<PairExchange>,
    pub favorable_pairs: usize,
    pub even_pairs: usize,
    pub unfavorable_pairs: usize,
    pub enemy_answer_counts: Vec<EnemyAnswerCount>,
    pub my_predator_counts: Vec<MyPredatorCount>,
    pub degradations: Vec<String>,
}

/// 用默认引擎（克制表 = `crate::parse::type_multiplier`，默认特性注册表）构建局面画像。
pub fn build_position_profile_default(state: &BattleState, side: usize) -> Option<PositionProfile> {
    let engine = BattleEngine::new(None, None, crate::parse::type_multiplier);
    build_position_profile(state, side, &engine)
}

/// 用调用方注入的引擎构建局面画像。
pub fn build_position_profile(
    state: &BattleState,
    side: usize,
    engine: &BattleEngine,
) -> Option<PositionProfile> {
    if state.sides.len() < 2 || side > 1 {
        return None;
    }
    let my_side = side;
    let enemy_side = state.opponent_index(my_side);
    let my_side_state = state.sides.get(my_side)?;
    let enemy_state = state.sides.get(enemy_side)?;
    let my_active_slot = my_side_state.current_idx;
    let enemy_active_slot = enemy_state.current_idx;
    let my_active = my_side_state.pets.get(my_active_slot)?;
    let enemy_active = enemy_state.pets.get(enemy_active_slot)?;
    if !enemy_active.is_active_combatant() {
        return None;
    }
    let mut degradations: Vec<String> = Vec::new();
    let active = if my_active.is_active_combatant() {
        pair_exchange(state, engine, my_side, my_active_slot, enemy_active_slot)
    } else {
        // 强制换人暂停：我方当前宠已阵亡，无正面交换卡；退路/后备答案仍可算。
        degradations.push("my_active_not_combatant".to_string());
        None
    };
    let active_slot_ok = my_active.is_active_combatant();
    let skill_action_pairs = if active_slot_ok {
        build_skill_action_pairs(state, engine, my_side, my_active_slot, enemy_active_slot)
    } else {
        Vec::new()
    };
    let my_alive_bench_slots: Vec<usize> = my_side_state
        .pets
        .iter()
        .enumerate()
        .filter(|(i, p)| *i != my_active_slot && p.is_active_combatant())
        .map(|(i, _)| i)
        .collect();
    let enemy_alive_bench_slots: Vec<usize> = enemy_state
        .pets
        .iter()
        .enumerate()
        .filter(|(i, p)| *i != enemy_active_slot && p.is_active_combatant())
        .map(|(i, _)| i)
        .collect();

    // ── 退路：我方后备对敌方当前在场 ──
    let mut my_switch_ins: Vec<SwitchInOption> = Vec::new();
    for &slot in &my_alive_bench_slots {
        let Some(pair) = pair_exchange(state, engine, my_side, slot, enemy_active_slot) else {
            degradations.push(format!("pair_unavailable:my_slot_{slot}:enemy_slot_{enemy_active_slot}"));
            continue;
        };
        let incoming = pair
            .enemy_best
            .as_ref()
            .filter(|s| s.usable_now)
            .map(|s| s.damage)
            .unwrap_or(0);
        let hp = pair.my.hp.max(1);
        let survives = incoming < hp;
        let incoming_pct = round1(incoming as f64 / hp as f64 * 100.0);
        my_switch_ins.push(SwitchInOption {
            slot,
            name: pair.my.name.clone(),
            hp_percent: pair.my.hp_percent,
            incoming_damage_pct_of_current_hp: incoming_pct,
            survives_best_hit: survives,
            answer_verdict: pair.verdict,
            pair,
        });
    }
    let safe_switch_in_count = my_switch_ins.iter().filter(|o| o.survives_best_hit).count();
    let bench_answer_count = my_switch_ins
        .iter()
        .filter(|o| o.answer_verdict == ExchangeVerdict::Favorable)
        .count();

    // ── 对敌方后备的安全换入数（从观察方视角看：敌方换上该后备能否吃住我方在场一击）──
    let mut enemy_safe_switch_in_count = 0usize;
    if active_slot_ok {
        for &slot in &enemy_alive_bench_slots {
            let Some(pair) = pair_exchange(state, engine, my_side, my_active_slot, slot) else {
                degradations.push(format!("pair_unavailable:my_slot_{my_active_slot}:enemy_slot_{slot}"));
                continue;
            };
            let incoming = pair
                .my_best
                .as_ref()
                .filter(|s| s.usable_now)
                .map(|s| s.damage)
                .unwrap_or(0);
            if incoming < pair.enemy.hp.max(1) {
                enemy_safe_switch_in_count += 1;
            }
        }
    }

    // ── 预判对方换人 + 我方双换构造 ──
    let mut enemy_switch_plans: Vec<EnemySwitchPlan> = Vec::new();
    for &enemy_in_slot in &enemy_alive_bench_slots {
        let stay_pair = if active_slot_ok {
            match pair_exchange(state, engine, my_side, my_active_slot, enemy_in_slot) {
                Some(p) => Some(p),
                None => {
                    degradations.push(format!(
                        "pair_unavailable:my_slot_{my_active_slot}:enemy_slot_{enemy_in_slot}"
                    ));
                    None
                }
            }
        } else {
            None
        };
        let enemy_in_name = stay_pair
            .as_ref()
            .map(|p| p.enemy.name.clone())
            .unwrap_or_else(|| enemy_state.pets[enemy_in_slot].spec.name.clone());
        let mut answers: Vec<DoubleSwitchOption> = Vec::new();
        for &my_in_slot in &my_alive_bench_slots {
            let Some(pair) = pair_exchange(state, engine, my_side, my_in_slot, enemy_in_slot) else {
                degradations.push(format!("pair_unavailable:my_slot_{my_in_slot}:enemy_slot_{enemy_in_slot}"));
                continue;
            };
            answers.push(DoubleSwitchOption {
                my_in_slot,
                my_in_name: pair.my.name.clone(),
                my_hp_percent: pair.my.hp_percent,
                verdict: pair.verdict,
                my_best: pair.my_best.clone(),
                enemy_best: pair.enemy_best.clone(),
                my_ko_now: pair.my_ko_now,
                enemy_ko_now: pair.enemy_ko_now,
                my_hits_to_ko: pair.my_hits_to_ko,
                enemy_hits_to_ko: pair.enemy_hits_to_ko,
                speed_order: pair.speed_order,
            });
        }
        let favorable_answer_count = answers
            .iter()
            .filter(|o| o.verdict == ExchangeVerdict::Favorable)
            .count();
        enemy_switch_plans.push(EnemySwitchPlan {
            enemy_in_slot,
            enemy_in_name,
            my_active_stay: stay_pair,
            my_bench_answers: answers,
            favorable_answer_count,
        });
    }

    let (my_threatens_ko, enemy_threatens_ko) = match &active {
        Some(a) => (a.my_ko_now, a.enemy_ko_now),
        None => (false, false),
    };
    let initiative = match (my_threatens_ko, enemy_threatens_ko) {
        (true, true) => Initiative::MutualThreat,
        (true, false) => Initiative::MyThreat,
        (false, true) => Initiative::EnemyThreat,
        (false, false) => Initiative::Neutral,
    };
    let tempo = TempoProfile {
        my_threatens_ko,
        enemy_threatens_ko,
        initiative,
        my_free_switch: safe_switch_in_count > 0,
        enemy_free_switch: enemy_safe_switch_in_count > 0,
    };

    degradations.sort();
    degradations.dedup();
    Some(PositionProfile {
        schema: POSITION_PROFILE_SCHEMA.to_string(),
        side: my_side,
        active,
        skill_action_pairs,
        retreat: RetreatProfile {
            my_alive_bench_slots,
            enemy_alive_bench_slots,
            my_switch_ins,
            safe_switch_in_count,
            bench_answer_count,
            enemy_safe_switch_in_count,
        },
        tempo,
        enemy_switch_plans,
        degradations,
    })
}

/// 阵容结构画像（慢变）：全部存活宠物对的交换卡 + 答案数/克星数。
pub fn build_lineup_profile(
    state: &BattleState,
    side: usize,
    engine: &BattleEngine,
) -> Option<LineupProfile> {
    if state.sides.len() < 2 || side > 1 {
        return None;
    }
    let my_side = side;
    let enemy_side = state.opponent_index(my_side);
    let my_state = state.sides.get(my_side)?;
    let enemy_state = state.sides.get(enemy_side)?;
    let my_slots: Vec<usize> = my_state
        .pets
        .iter()
        .enumerate()
        .filter(|(_, p)| p.is_active_combatant())
        .map(|(i, _)| i)
        .collect();
    let enemy_slots: Vec<usize> = enemy_state
        .pets
        .iter()
        .enumerate()
        .filter(|(_, p)| p.is_active_combatant())
        .map(|(i, _)| i)
        .collect();
    if my_slots.is_empty() || enemy_slots.is_empty() {
        return None;
    }

    let mut pair_cards: Vec<PairExchange> = Vec::new();
    let mut degradations: Vec<String> = Vec::new();
    let mut favorable_pairs = 0usize;
    let mut even_pairs = 0usize;
    let mut unfavorable_pairs = 0usize;
    // 以 (my_slot, enemy_slot) 为键缓存判据，供答案数/克星数聚合。
    let mut verdicts: Vec<Vec<Option<ExchangeVerdict>>> = vec![vec![None; enemy_state.pets.len()]; my_state.pets.len()];
    for &mi in &my_slots {
        for &ej in &enemy_slots {
            let Some(card) = pair_exchange(state, engine, my_side, mi, ej) else {
                degradations.push(format!("pair_unavailable:my_slot_{mi}:enemy_slot_{ej}"));
                continue;
            };
            match card.verdict {
                ExchangeVerdict::Favorable => favorable_pairs += 1,
                ExchangeVerdict::Even => even_pairs += 1,
                ExchangeVerdict::Unfavorable => unfavorable_pairs += 1,
            }
            if let Some(row) = verdicts.get_mut(mi) {
                if let Some(cell) = row.get_mut(ej) {
                    *cell = Some(card.verdict);
                }
            }
            pair_cards.push(card);
        }
    }

    let mut enemy_answer_counts: Vec<EnemyAnswerCount> = Vec::new();
    for &ej in &enemy_slots {
        let enemy_name = enemy_state.pets[ej].spec.name.clone();
        let mut answer_slots = Vec::new();
        let mut even_slots = Vec::new();
        for &mi in &my_slots {
            match verdicts.get(mi).and_then(|row| row.get(ej)).copied().flatten() {
                Some(ExchangeVerdict::Favorable) => answer_slots.push(mi),
                Some(ExchangeVerdict::Even) => even_slots.push(mi),
                _ => {}
            }
        }
        enemy_answer_counts.push(EnemyAnswerCount {
            enemy_slot: ej,
            enemy_name,
            answer_count: answer_slots.len(),
            even_count: even_slots.len(),
            answer_slots,
            even_slots,
        });
    }

    let mut my_predator_counts: Vec<MyPredatorCount> = Vec::new();
    for &mi in &my_slots {
        let my_name = my_state.pets[mi].spec.name.clone();
        let mut predator_slots = Vec::new();
        for &ej in &enemy_slots {
            if verdicts.get(mi).and_then(|row| row.get(ej)).copied().flatten()
                == Some(ExchangeVerdict::Unfavorable)
            {
                predator_slots.push(ej);
            }
        }
        my_predator_counts.push(MyPredatorCount {
            my_slot: mi,
            my_name,
            predator_count: predator_slots.len(),
            predator_slots,
        });
    }

    degradations.sort();
    degradations.dedup();
    Some(LineupProfile {
        schema: LINEUP_PROFILE_SCHEMA.to_string(),
        side: my_side,
        alive_my: my_slots.len(),
        alive_enemy: enemy_slots.len(),
        pair_cards,
        favorable_pairs,
        even_pairs,
        unfavorable_pairs,
        enemy_answer_counts,
        my_predator_counts,
        degradations,
    })
}

/// 用默认引擎构建阵容结构画像。
pub fn build_lineup_profile_default(state: &BattleState, side: usize) -> Option<LineupProfile> {
    let engine = BattleEngine::new(None, None, crate::parse::type_multiplier);
    build_lineup_profile(state, side, &engine)
}

/// 单对宠物交换卡。`my_slot`/`enemy_slot` 均为各自 side 的 pets 下标。
///
/// 注意：`scratch_state_with` 会对不在出战位的目标触发入场特性（与
/// `bench_entry_preview` 同口径），因此后备对位卡已经包含「换上时」的入场效果。
fn pair_exchange(
    state: &BattleState,
    engine: &BattleEngine,
    side: usize,
    my_slot: usize,
    enemy_slot: usize,
) -> Option<PairExchange> {
    if state.sides.len() < 2 || side > 1 {
        return None;
    }
    let my_side = side;
    let enemy_side = state.opponent_index(my_side);
    let scratch = preview::scratch_state_with(state, engine, my_side, my_slot, enemy_slot)?;
    let my_raw = scratch.sides.get(my_side)?.pets.get(my_slot)?;
    let enemy_raw = scratch.sides.get(enemy_side)?.pets.get(enemy_slot)?;
    if !my_raw.is_active_combatant() || !enemy_raw.is_active_combatant() {
        return None;
    }
    let my_pet = my_raw.clone();
    let enemy_pet = enemy_raw.clone();
    let my_skills = runtime_skills_for_side(&scratch, my_side);
    let enemy_skills = runtime_skills_for_side(&scratch, enemy_side);
    let my_best = best_strike(&scratch, engine, my_side, &my_pet, &enemy_pet, &my_skills);
    let enemy_best = best_strike(&scratch, engine, enemy_side, &enemy_pet, &my_pet, &enemy_skills);

    let my_speed = engine.effective_speed(&scratch, my_side);
    let enemy_speed = engine.effective_speed(&scratch, enemy_side);
    let speed_order = compare_first(my_speed, enemy_speed);
    let my_priority = my_best
        .as_ref()
        .filter(|s| s.usable_now)
        .map(|s| s.priority)
        .unwrap_or(0);
    let enemy_priority = enemy_best
        .as_ref()
        .filter(|s| s.usable_now)
        .map(|s| s.priority)
        .unwrap_or(0);
    let action_order = if my_priority != enemy_priority {
        if my_priority > enemy_priority {
            SpeedOrder::MyFirst
        } else {
            SpeedOrder::EnemyFirst
        }
    } else {
        speed_order
    };

    let my_ko_now = my_best
        .as_ref()
        .is_some_and(|s| s.usable_now && s.damage >= enemy_pet.current_hp);
    let enemy_ko_now = enemy_best
        .as_ref()
        .is_some_and(|s| s.usable_now && s.damage >= my_pet.current_hp);
    let my_hits_to_ko = my_best
        .as_ref()
        .filter(|s| s.usable_now && s.damage > 0)
        .map(|s| ceil_div(enemy_pet.current_hp, s.damage));
    let enemy_hits_to_ko = enemy_best
        .as_ref()
        .filter(|s| s.usable_now && s.damage > 0)
        .map(|s| ceil_div(my_pet.current_hp, s.damage));
    let verdict = race_verdict(my_ko_now, enemy_ko_now, my_hits_to_ko, enemy_hits_to_ko, action_order);

    Some(PairExchange {
        my: pet_ref(my_slot, &my_pet),
        enemy: pet_ref(enemy_slot, &enemy_pet),
        my_speed,
        enemy_speed,
        speed_order,
        action_order,
        my_best,
        enemy_best,
        my_ko_now,
        enemy_ko_now,
        my_hits_to_ko,
        enemy_hits_to_ko,
        verdict,
    })
}

/// 当前在场宠物指定运行时技能索引（与 `runtime_skills_for_side` 同索引空间）的即时演算摘要。
///
/// 用途：动作级局面画像——让「使用哪个技能」也有可解释的分项（伤害/KO 线/能耗/优先度），
/// 而不只靠搜索 Q。仅评估**技能本身**对当前对手的效果；不模拟技能附带状态/后续回合。
/// 任一侧当前宠不可战、索引越界或技能伤害为 0（纯状态/防御技）→ None。
pub fn preview_runtime_skill(
    state: &BattleState,
    engine: &BattleEngine,
    side: usize,
    skill_index: usize,
) -> Option<StrikeSummary> {
    if state.sides.len() < 2 || side > 1 {
        return None;
    }
    let my_side = side;
    let enemy_side = state.opponent_index(my_side);
    let attacker = state.sides.get(my_side)?.pets.get(state.sides.get(my_side)?.current_idx)?;
    let defender = state.sides.get(enemy_side)?.pets.get(state.sides.get(enemy_side)?.current_idx)?;
    if !attacker.is_active_combatant() || !defender.is_active_combatant() {
        return None;
    }
    let skills = runtime_skills_for_side(state, my_side);
    let skill = skills.get(skill_index)?;
    let summary = strike_summary(state, engine, my_side, attacker, defender, skill, skill_index);
    summary.filter(|s| s.damage > 0)
}

/// 当前在场单个运行时技能 × 敌方最佳回应的完整动作对（静态赛跑，含出手序与击杀打断）。
///
/// 索引空间与 `runtime_skills_for_side` 相同；任一侧当前宠不可战或索引越界 → None。
/// 无伤害/状态/防御技也返回 Some（`my_strike=None`，不猜状态效果，显式留空）。
pub fn preview_skill_action_pair(
    state: &BattleState,
    engine: &BattleEngine,
    side: usize,
    skill_index: usize,
) -> Option<SkillActionPair> {
    if state.sides.len() < 2 || side > 1 {
        return None;
    }
    let enemy_side = state.opponent_index(side);
    let my_side_state = state.sides.get(side)?;
    let enemy_state = state.sides.get(enemy_side)?;
    let attacker = my_side_state.pets.get(my_side_state.current_idx)?;
    let defender = enemy_state.pets.get(enemy_state.current_idx)?;
    if !attacker.is_active_combatant() || !defender.is_active_combatant() {
        return None;
    }
    let my_skills = runtime_skills_for_side(state, side);
    let skill = my_skills.get(skill_index)?;
    let enemy_skills = runtime_skills_for_side(state, enemy_side);
    let enemy_best = best_strike(state, engine, enemy_side, defender, attacker, &enemy_skills);
    let my_speed = engine.effective_speed(state, side);
    let enemy_speed = engine.effective_speed(state, enemy_side);
    Some(build_skill_action_pair(
        state,
        engine,
        side,
        attacker,
        defender,
        skill,
        skill_index,
        &enemy_best,
        my_speed,
        enemy_speed,
    ))
}

fn build_skill_action_pairs(
    state: &BattleState,
    engine: &BattleEngine,
    side: usize,
    my_slot: usize,
    enemy_slot: usize,
) -> Vec<SkillActionPair> {
    let enemy_side = state.opponent_index(side);
    let Some(attacker) = state.sides.get(side).and_then(|s| s.pets.get(my_slot)) else {
        return Vec::new();
    };
    let Some(defender) = state
        .sides
        .get(enemy_side)
        .and_then(|s| s.pets.get(enemy_slot))
    else {
        return Vec::new();
    };
    if !attacker.is_active_combatant() || !defender.is_active_combatant() {
        return Vec::new();
    }
    let my_skills = runtime_skills_for_side(state, side);
    let enemy_skills = runtime_skills_for_side(state, enemy_side);
    let enemy_best = best_strike(state, engine, enemy_side, defender, attacker, &enemy_skills);
    let my_speed = engine.effective_speed(state, side);
    let enemy_speed = engine.effective_speed(state, enemy_side);
    my_skills
        .iter()
        .enumerate()
        .map(|(idx, skill)| {
            build_skill_action_pair(
                state,
                engine,
                side,
                attacker,
                defender,
                skill,
                idx,
                &enemy_best,
                my_speed,
                enemy_speed,
            )
        })
        .collect()
}

#[allow(clippy::too_many_arguments)]
fn build_skill_action_pair(
    state: &BattleState,
    engine: &BattleEngine,
    side: usize,
    attacker: &PetBattleState,
    defender: &PetBattleState,
    skill: &BattleSkillSpec,
    skill_index: usize,
    enemy_best: &Option<StrikeSummary>,
    my_speed: i32,
    enemy_speed: i32,
) -> SkillActionPair {
    let my_strike = strike_summary(state, engine, side, attacker, defender, skill, skill_index);
    let energy_cost =
        SkillPhaseResolver::preview_effective_energy_cost(state, engine, side, skill_index);
    let usable_now = attacker.energy >= energy_cost;
    let my_priority = skill.priority;
    let enemy_priority = enemy_best
        .as_ref()
        .filter(|s| s.usable_now)
        .map(|s| s.priority)
        .unwrap_or(0);
    let action_order = if my_priority != enemy_priority {
        if my_priority > enemy_priority {
            SpeedOrder::MyFirst
        } else {
            SpeedOrder::EnemyFirst
        }
    } else {
        compare_first(my_speed, enemy_speed)
    };
    let enemy_damage = enemy_best
        .as_ref()
        .filter(|s| s.usable_now)
        .map(|s| s.damage)
        .unwrap_or(0);
    let hp = attacker.current_hp.max(1);
    let enemy_lethal = enemy_damage >= hp;
    let my_lethal = my_strike
        .as_ref()
        .is_some_and(|s| s.usable_now && s.damage >= defender.current_hp);
    let kills_before_enemy = my_lethal && action_order == SpeedOrder::MyFirst;
    let my_ko_now = my_lethal && !(action_order == SpeedOrder::EnemyFirst && enemy_lethal);
    let enemy_ko_now = enemy_lethal && !kills_before_enemy;
    let my_hits_to_ko = my_strike
        .as_ref()
        .filter(|s| s.usable_now && s.damage > 0)
        .map(|s| ceil_div(defender.current_hp, s.damage));
    let enemy_hits_to_ko = enemy_best
        .as_ref()
        .filter(|s| s.usable_now && s.damage > 0)
        .map(|s| ceil_div(attacker.current_hp, s.damage));
    let incoming_damage = if kills_before_enemy { 0 } else { enemy_damage };
    let incoming_pct = round1(incoming_damage as f64 / hp as f64 * 100.0);
    let survives_response = incoming_damage < hp;
    let verdict = race_verdict(
        my_ko_now,
        enemy_ko_now,
        my_hits_to_ko,
        enemy_hits_to_ko,
        action_order,
    );
    SkillActionPair {
        skill_index,
        skill_name: skill.name.clone(),
        skill_type: skill.r#type.clone(),
        category: skill.category.clone(),
        power: skill.power,
        priority: skill.priority,
        energy_cost,
        usable_now,
        my_strike,
        enemy_best: enemy_best.clone(),
        action_order,
        kills_before_enemy,
        my_ko_now,
        enemy_ko_now,
        my_hits_to_ko,
        enemy_hits_to_ko,
        incoming_pct_of_current_hp: incoming_pct,
        survives_response,
        verdict,
    }
}

fn strike_summary(
    state: &BattleState,
    engine: &BattleEngine,
    side: usize,
    attacker: &PetBattleState,
    defender: &PetBattleState,
    skill: &BattleSkillSpec,
    skill_index: usize,
) -> Option<StrikeSummary> {
    let outcome = preview::one_skill(state, engine, side, attacker, defender, skill, None);
    if outcome.damage <= 0 {
        return None;
    }
    let energy_cost = SkillPhaseResolver::preview_effective_energy_cost(state, engine, side, skill_index);
    let usable_now = attacker.energy >= energy_cost;
    let type_multiplier = crate::parse::type_multiplier(&skill.r#type, &defender.spec.types);
    let current_hp = defender.current_hp.max(1) as f64;
    Some(StrikeSummary {
        skill_name: skill.name.clone(),
        skill_type: skill.r#type.clone(),
        category: skill.category.clone(),
        power: skill.power,
        effective_power: outcome.effective_power,
        type_multiplier,
        damage: outcome.damage,
        target_max_hp_percent: outcome.hp_percent,
        target_current_hp_percent: round1(outcome.damage as f64 / current_hp * 100.0),
        hit_count: outcome.hit_count,
        energy_cost,
        usable_now,
        priority: skill.priority,
        counter_capable: outcome.counter_capable,
        counter_damage: outcome.counter_damage,
    })
}

fn best_strike(
    state: &BattleState,
    engine: &BattleEngine,
    side: usize,
    attacker: &PetBattleState,
    defender: &PetBattleState,
    skills: &[BattleSkillSpec],
) -> Option<StrikeSummary> {
    let mut candidates: Vec<StrikeSummary> = skills
        .iter()
        .enumerate()
        .filter_map(|(idx, skill)| strike_summary(state, engine, side, attacker, defender, skill, idx))
        .collect();
    // 当前可用的技能优先；无可用攻击技时才回退到最高潜在伤害（usable_now=false）。
    candidates.sort_by(|a, b| {
        b.usable_now
            .cmp(&a.usable_now)
            .then_with(|| b.damage.cmp(&a.damage))
            .then_with(|| b.priority.cmp(&a.priority))
            .then_with(|| a.energy_cost.cmp(&b.energy_cost))
            .then_with(|| a.skill_name.cmp(&b.skill_name))
    });
    candidates.into_iter().next()
}

fn race_verdict(
    my_ko_now: bool,
    enemy_ko_now: bool,
    my_hits: Option<i32>,
    enemy_hits: Option<i32>,
    action_order: SpeedOrder,
) -> ExchangeVerdict {
    if my_ko_now && enemy_ko_now {
        return match action_order {
            SpeedOrder::MyFirst => ExchangeVerdict::Favorable,
            SpeedOrder::EnemyFirst => ExchangeVerdict::Unfavorable,
            SpeedOrder::Tie => ExchangeVerdict::Even,
        };
    }
    if my_ko_now {
        return ExchangeVerdict::Favorable;
    }
    if enemy_ko_now {
        return ExchangeVerdict::Unfavorable;
    }
    match (my_hits, enemy_hits) {
        (Some(a), Some(b)) if a != b => {
            if a < b {
                ExchangeVerdict::Favorable
            } else {
                ExchangeVerdict::Unfavorable
            }
        }
        (Some(_), Some(_)) => match action_order {
            SpeedOrder::MyFirst => ExchangeVerdict::Favorable,
            SpeedOrder::EnemyFirst => ExchangeVerdict::Unfavorable,
            SpeedOrder::Tie => ExchangeVerdict::Even,
        },
        (Some(_), None) => ExchangeVerdict::Favorable,
        (None, Some(_)) => ExchangeVerdict::Unfavorable,
        (None, None) => ExchangeVerdict::Even,
    }
}

fn compare_first(my_speed: i32, enemy_speed: i32) -> SpeedOrder {
    if my_speed > enemy_speed {
        SpeedOrder::MyFirst
    } else if my_speed < enemy_speed {
        SpeedOrder::EnemyFirst
    } else {
        SpeedOrder::Tie
    }
}

fn pet_ref(slot: usize, pet: &PetBattleState) -> PetRef {
    let max_hp = pet.max_hp.max(1);
    PetRef {
        slot,
        name: pet.spec.name.clone(),
        types: pet.spec.types.clone(),
        level: pet.battle_level(),
        hp: pet.current_hp.max(0),
        max_hp,
        hp_percent: round1(pet.current_hp.max(0) as f64 / max_hp as f64 * 100.0),
        energy: pet.energy,
        energy_cap: pet.energy_cap,
    }
}

fn ceil_div(numerator: i32, denominator: i32) -> i32 {
    if numerator <= 0 {
        return 0;
    }
    let d = denominator.max(1);
    ((numerator - 1) / d) + 1
}

fn round1(x: f64) -> f64 {
    (x * 10.0).round() / 10.0
}

#[cfg(test)]
mod tests {
    // 本模块测试全部使用合成夹具（fixture_*，非图鉴精灵）；只验证类型/技能/速度/引擎链路，
    // 不承载任何游戏精灵数据/属性结论。真实数据验证见 profile_probe 冻结集输出。
    use super::*;
    use battle_core::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
    use battle_core::models::battle_state::BattleSide;

    fn skill(name: &str, type_: &str, power: i32, category: &str) -> BattleSkillSpec {
        BattleSkillSpec {
            id: name.to_string(),
            name: name.to_string(),
            power,
            r#type: type_.to_string(),
            category: category.to_string(),
            energy_cost: 1,
            ..Default::default()
        }
    }

    fn pet(name: &str, types: &[&str], speed: i32, skill_list: Vec<BattleSkillSpec>, id: i32) -> PetBattleState {
        let stats = PetStatsSpec {
            hp: 300,
            attack: 100,
            magic_attack: 100,
            defense: 100,
            magic_defense: 100,
            speed,
        };
        let spec = BattlePetSpec {
            id: format!("pet_{id}"),
            name: name.to_string(),
            types: types.iter().map(|s| s.to_string()).collect(),
            level: 60,
            stats,
            base_stats: stats,
            skills: skill_list,
            ..Default::default()
        };
        PetBattleState::new(spec, id, 300, 10, 10)
    }

    fn side(pets: Vec<PetBattleState>) -> BattleSide {
        BattleSide {
            pets,
            current_idx: 0,
            lives: 4,
            ..Default::default()
        }
    }

    fn engine() -> BattleEngine {
        BattleEngine::new(None, None, crate::parse::type_multiplier)
    }

    fn fire_vs_water_state() -> BattleState {
        let my_active = pet(
            "fixture_fire_active",
            &["fire"],
            100,
            vec![skill("火花", "fire", 80, "physical")],
            0,
        );
        let my_bench_grass = pet(
            "fixture_grass_bench",
            &["grass"],
            120,
            vec![skill("藤鞭", "grass", 80, "physical")],
            1,
        );
        let enemy_active = pet(
            "fixture_water_active",
            &["water"],
            90,
            vec![skill("水炮", "water", 80, "magical")],
            2,
        );
        let enemy_bench_ground = pet(
            "fixture_ground_bench",
            &["ground"],
            80,
            vec![skill("落石", "ground", 80, "physical")],
            3,
        );
        BattleState::new(vec![
            side(vec![my_active, my_bench_grass]),
            side(vec![enemy_active, enemy_bench_ground]),
        ])
    }

    #[test]
    fn active_pair_exchange_is_type_driven_and_perspective_flipped() {
        let state = fire_vs_water_state();
        let eng = engine();
        let p0 = build_position_profile(&state, 0, &eng).expect("side 0 profile");
        let a0 = p0.active.as_ref().expect("active pair");
        assert_eq!(a0.my.name, "fixture_fire_active");
        assert_eq!(a0.enemy.name, "fixture_water_active");
        assert_eq!(a0.verdict, ExchangeVerdict::Unfavorable);
        // 水打火 2x，火打水 0.5x：敌方最佳伤害应高于我方。
        assert!(
            a0.enemy_best.as_ref().unwrap().damage > a0.my_best.as_ref().unwrap().damage
        );
        let p1 = build_position_profile(&state, 1, &eng).expect("side 1 profile");
        assert_eq!(
            p1.active.as_ref().expect("active pair").verdict,
            ExchangeVerdict::Favorable
        );
    }

    #[test]
    fn retreat_and_double_switch_identify_grass_answers() {
        let state = fire_vs_water_state();
        let eng = engine();
        let p0 = build_position_profile(&state, 0, &eng).expect("profile");
        assert_eq!(p0.retreat.my_alive_bench_slots, vec![1]);
        assert_eq!(p0.retreat.my_switch_ins.len(), 1);
        let opt = &p0.retreat.my_switch_ins[0];
        assert_eq!(opt.name, "fixture_grass_bench");
        // 草打水 2x；水打草 0.5x（合成夹具）：fixture_grass_bench对fixture_water_active应为优势答案并能吃下一击。
        assert_eq!(opt.answer_verdict, ExchangeVerdict::Favorable);
        assert!(opt.survives_best_hit);
        assert_eq!(p0.retreat.bench_answer_count, 1);
        assert!(p0.retreat.safe_switch_in_count >= 1);

        // 敌方后备fixture_ground_bench：我方fixture_grass_bench对fixture_ground_bench 2x（草克地），构成预判换人后的双换答案。
        assert_eq!(p0.enemy_switch_plans.len(), 1);
        let plan = &p0.enemy_switch_plans[0];
        assert_eq!(plan.enemy_in_name, "fixture_ground_bench");
        assert_eq!(plan.my_bench_answers.len(), 1);
        assert_eq!(plan.my_bench_answers[0].my_in_name, "fixture_grass_bench");
        assert_eq!(plan.my_bench_answers[0].verdict, ExchangeVerdict::Favorable);
        assert_eq!(plan.favorable_answer_count, 1);
    }

    #[test]
    fn tempo_flags_follow_active_ko_threats() {
        let mut state = fire_vs_water_state();
        let eng = engine();
        // 把敌我当前 HP 拉到一击线内，检查 ko_now/initiative 方向（水克火 → 敌方威胁更强）。
        state.sides[0].pets[0].current_hp = 50;
        state.sides[1].pets[0].current_hp = 50;
        let p0 = build_position_profile(&state, 0, &eng).expect("profile");
        assert!(p0.tempo.enemy_threatens_ko, "水炮打fixture_fire_active应可一击击杀");
        assert_eq!(p0.tempo.initiative, Initiative::EnemyThreat);
    }

    #[test]
    fn lineup_profile_counts_answers_and_predators() {
        let state = fire_vs_water_state();
        let eng = engine();
        let lineup = build_lineup_profile(&state, 0, &eng).expect("lineup");
        assert_eq!(lineup.alive_my, 2);
        assert_eq!(lineup.alive_enemy, 2);
        assert_eq!(lineup.pair_cards.len(), 4);
        assert_eq!(lineup.favorable_pairs + lineup.even_pairs + lineup.unfavorable_pairs, 4);

        // fixture_water_active：fixture_fire_active劣、fixture_grass_bench优 → 答案数 1（fixture_grass_bench）。
        let water = lineup
            .enemy_answer_counts
            .iter()
            .find(|c| c.enemy_name == "fixture_water_active")
            .unwrap();
        assert_eq!(water.answer_count, 1);
        assert_eq!(water.answer_slots, vec![1]);

        // fixture_fire_active：fixture_water_active克它 → 克星数至少 1。
        let fire = lineup
            .my_predator_counts
            .iter()
            .find(|c| c.my_name == "fixture_fire_active")
            .unwrap();
        assert!(fire.predator_count >= 1);
        assert!(fire.predator_slots.contains(&0));
    }

    #[test]
    fn six_bug_vs_fire_lineup_is_structural_disadvantage() {
        let bugs: Vec<PetBattleState> = (0..6)
            .map(|i| {
                pet(
                    &format!("fixture_bug_{i}"),
                    &["bug"],
                    100,
                    vec![skill("虫咬", "bug", 60, "physical")],
                    i as i32,
                )
            })
            .collect();
        let fires: Vec<PetBattleState> = (0..6)
            .map(|i| {
                pet(
                    &format!("fixture_fire_{i}"),
                    &["fire"],
                    100,
                    vec![skill("火焰", "fire", 80, "physical")],
                    100 + i as i32,
                )
            })
            .collect();
        let state = BattleState::new(vec![side(bugs), side(fires)]);
        let eng = engine();
        let lineup = build_lineup_profile(&state, 0, &eng).expect("lineup");
        assert_eq!(lineup.pair_cards.len(), 36);
        assert_eq!(lineup.unfavorable_pairs, 36, "火克虫且虫被火抵抗：全部单宠对位应判劣");
        assert_eq!(lineup.favorable_pairs, 0);
        // 每个火系威胁，我方 6 只虫都没有优势答案（答案数全 0）。
        for c in &lineup.enemy_answer_counts {
            assert_eq!(c.answer_count, 0, "{} 不应有优势答案: {c:?}", c.enemy_name);
        }
        // 每只虫都有 6 个火系克星。
        for p in &lineup.my_predator_counts {
            assert_eq!(p.predator_count, 6, "{} 应被全部火系克制", p.my_name);
        }
    }

    #[test]
    fn profiles_are_deterministic_and_serializable() {
        let state = fire_vs_water_state();
        let eng = engine();
        let a = build_position_profile(&state, 0, &eng).unwrap();
        let b = build_position_profile(&state, 0, &eng).unwrap();
        assert_eq!(a, b);
        let ja = serde_json::to_string(&a).unwrap();
        let jb = serde_json::to_string(&b).unwrap();
        assert_eq!(ja, jb);
        assert!(ja.contains("position_profile/v1"));
        let l1 = build_lineup_profile(&state, 0, &eng).unwrap();
        let l2 = build_lineup_profile(&state, 0, &eng).unwrap();
        assert_eq!(l1, l2);
    }

    #[test]
    fn invalid_side_or_missing_active_returns_none() {
        let state = fire_vs_water_state();
        let eng = engine();
        assert!(build_position_profile(&state, 2, &eng).is_none());
        // 强制换人暂停（我方当前宠已阵亡）：active=None 但退路/后备答案仍可算，并显式留痕。
        let mut dead = fire_vs_water_state();
        dead.sides[0].pets[0].fainted = true;
        let p = build_position_profile(&dead, 0, &eng).expect("forced switch 仍应可算");
        assert!(p.active.is_none());
        assert!(p.degradations.iter().any(|d| d == "my_active_not_combatant"));
        assert_eq!(p.retreat.my_switch_ins.len(), 1);
        assert_eq!(p.retreat.bench_answer_count, 1);
        assert!(p.skill_action_pairs.is_empty(), "强制换人暂停无当前在场技能动作对");
    }

    #[test]
    fn skill_action_pairs_cover_lethal_order_and_status_skill() {
        let eng = engine();

        // 我方先手击杀：敌方不出手（incoming=0、enemy_ko_now=false）。
        let mut first = fire_vs_water_state();
        first.sides[1].pets[0].current_hp = 1;
        let pair = preview_skill_action_pair(&first, &eng, 0, 0).expect("pair");
        assert_eq!(pair.skill_index, 0);
        assert_eq!(pair.action_order, SpeedOrder::MyFirst);
        assert!(pair.usable_now);
        assert!(pair.my_ko_now);
        assert!(pair.kills_before_enemy);
        assert!(!pair.enemy_ko_now);
        assert_eq!(pair.incoming_pct_of_current_hp, 0.0);
        assert!(pair.survives_response);
        assert_eq!(pair.verdict, ExchangeVerdict::Favorable);
        let pos = build_position_profile(&first, 0, &eng).unwrap();
        assert!(pos.skill_action_pairs.iter().any(|p| p.skill_index == 0));
        assert_eq!(
            pos.skill_action_pairs
                .iter()
                .find(|p| p.skill_index == 0)
                .unwrap(),
            &pair
        );

        // 敌方先手击杀：我方技能来不及执行（my_ko_now=false、verdict=Unfavorable）。
        let mut second = fire_vs_water_state();
        second.sides[1].pets[0].spec.stats.speed = 200;
        second.sides[0].pets[0].current_hp = 1;
        second.sides[1].pets[0].current_hp = 1;
        let pair = preview_skill_action_pair(&second, &eng, 0, 0).expect("pair");
        assert_eq!(pair.action_order, SpeedOrder::EnemyFirst);
        assert!(!pair.my_ko_now, "敌方先手击杀时我方技能不会执行");
        assert!(pair.enemy_ko_now);
        assert!(!pair.kills_before_enemy);
        assert!(pair.incoming_pct_of_current_hp >= 100.0);
        assert!(!pair.survives_response);
        assert_eq!(pair.verdict, ExchangeVerdict::Unfavorable);

        // 纯状态/防御技：my_strike=None（不猜状态效果），但动作对仍可给出。
        let my = pet(
            "fixture_status_user",
            &["normal"],
            100,
            vec![skill("状态", "normal", 0, "status")],
            10,
        );
        let enemy = pet(
            "fixture_status_enemy",
            &["normal"],
            90,
            vec![skill("撞击", "normal", 60, "physical")],
            11,
        );
        let state = BattleState::new(vec![side(vec![my]), side(vec![enemy])]);
        let pair = preview_skill_action_pair(&state, &eng, 0, 0).expect("status pair");
        assert!(pair.my_strike.is_none());
        assert!(!pair.my_ko_now);
        assert!(pair.usable_now);
        assert!(preview_skill_action_pair(&state, &eng, 0, 99).is_none());
    }
}
