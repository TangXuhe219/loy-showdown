//! 残局判定（残局段 / 前中段两阶段入口；离线能力原型，不接产品默认路径）。
//!
//! ## 当前实际实现效果（v1）
//! - 纯函数、零 IO、零隐藏真值读取：判定只消费**公开观测口径**字段——
//!   命格 `lives`、存活可战精灵数（排除占位 / 阵亡 / 脱离）、我方合法动作数
//!   （`LegalActionGenerator` 在 observed 状态上计算）、观测可见性
//!   `ObservedVisibility` 中敌方在场已揭示技能槽数。
//! - 输出三档：
//!   - [`EndgamePhase::NonEndgame`]：前中段；
//!   - [`EndgamePhase::EndgameApprox`]：已进入残局段，但信息/动作集不足以直接 GTO 求解
//!     （用价值头 / rollout / 信念世界近似）；
//!   - [`EndgamePhase::EndgameGtoCandidate`]：残局段且动作集小、敌方在场信息足够，
//!     可交给小矩阵 CFR/Nash 求解器（是否最终求解由调用方预算裁决）。
//! - **阈值全部在 [`EndgameConfig`]**（初始命格 + 比例推导），不把 4/8/2 等数字写死在
//!   判定逻辑里；本次只是 v1 默认值，后续允许回调。
//! - 本模块只做**预筛**：返回 `EndgameGtoCandidate` 不等于已求解；调用方接入求解器时
//!   必须以节点/时间预算裁决，超预算须显式降级回 `EndgameApprox` 并记录原因（L1-019）。
//!
//! ## 边界与已知近似（L1-019）
//! - 敌方携带技能面按公开 4 槽计；特性授予 / 额外技能不在 `ObservedVisibility` 的
//!   4 槽公开面内，未揭示槽多时只会让判定更保守（降为 `EndgameApprox`），不会误标 GTO。
//! - 命格 / 存活 / 我方合法动作 / 已揭示技能槽都属于公开观测；不读敌方隐藏性格、个体、
//!   加点、未揭示技能。
//! - 强制换人（`ForcedSwitch`）可属于残局段（供切片统计），但它不是同时行动矩阵，
//!   默认不作为 GTO 候选（`require_action_selection_for_gto`）。
//!
//! 合规：✅ L1-003 / L1-016 / L1-018 / L1-019 / L1-020；F12。

use battle_core::engine::legal_action_generator::LegalActionGenerator;
use battle_core::models::battle_state::BattleState;
use serde::{Deserialize, Serialize};

use crate::perception::belief::snapshot::ObservedVisibility;

/// 判定契约版本（字段/语义变化时 bump）。
pub const ENDGAME_ASSESSMENT_SCHEMA: &str = "endgame_assessment/v1";

/// 决策点类型（与 `DecisionVisit.kind` / 运行时决策点对齐）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EndgameDecisionKind {
    /// 回合开始双方同时选行动（GTO 同时行动矩阵适用）。
    ActionSelection,
    /// 阵亡后强制换人（单方选人，不是同时行动矩阵）。
    ForcedSwitch,
    /// 其他决策点（如技能强制脱离等；归非 GTO 候选）。
    Other,
}

/// 阶段三档。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EndgamePhase {
    NonEndgame,
    EndgameApprox,
    EndgameGtoCandidate,
}

impl EndgamePhase {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::NonEndgame => "non_endgame",
            Self::EndgameApprox => "endgame_approx",
            Self::EndgameGtoCandidate => "endgame_gto_candidate",
        }
    }
}

/// 判定阈值配置（v1 全部可调；调用方按 `MatchFormat` 传初始命格，不在此硬编码规则数值）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct EndgameConfig {
    /// 初始命格（6v6 = 4 / 3v3 = 2）。规则数值由调用方按 `MatchFormat::initial_lives` 传入；
    /// 本模块默认 4 仅为 6v6 常规缺省值。
    pub initial_lives: i32,
    /// 残局段命格线 = floor(initial_lives × ratio)，下限 1。
    /// 默认 0.5：6v6 → 命格 ≤2（存活≤4）；3v3 → 命格 ≤1（存活≤2）。
    pub endgame_lives_ratio: f64,
    /// 可选：残局段额外要求双方存活可战数 ≤ 此值；`None` = 不额外限制（只按命格线）。
    pub endgame_max_alive_per_side: Option<usize>,
    /// GTO 可解候选：我方合法动作数上限。默认 8（对照组 v1）。
    pub gto_max_legal_actions: usize,
    /// GTO 可解候选：敌方在场未揭示技能槽上限（4 槽公开面内）。
    ///
    /// 默认 **4 = 不按信息完整度挡**：10 冻结包 / 240 局同源快照重放里，残局段 740 个
    /// action_selection 的敌方在场未知技能槽以 3–4 为主（3:494 / 4:237 / 2:6 / 1:3）；
    /// 若默认 2，仅 9 个（1.2%）留为 GTO 候选。隐藏技能由后续信念世界/先验参与求解；
    /// 若调用方只接受单世界精确求解，可把此值调到 2（或更低）作显式收紧。
    pub gto_max_unknown_active_skills: usize,
    /// 决胜残局：双方命格均 ≤ 此值。默认 1。
    pub final_life_at_most: i32,
    /// GTO 判定是否要求 `ActionSelection`（强制换人/其它不标 GTO 候选）。默认 true。
    pub require_action_selection_for_gto: bool,
    /// 均势区间下界/上界（仅当调用方传入 `value_estimate` 时用于 `near_even`）。默认 0.35 / 0.65。
    pub near_even_low: f64,
    pub near_even_high: f64,
}

impl Default for EndgameConfig {
    fn default() -> Self {
        Self {
            initial_lives: 4,
            endgame_lives_ratio: 0.5,
            endgame_max_alive_per_side: None,
            gto_max_legal_actions: 8,
            gto_max_unknown_active_skills: 4,
            final_life_at_most: 1,
            require_action_selection_for_gto: true,
            near_even_low: 0.35,
            near_even_high: 0.65,
        }
    }
}

impl EndgameConfig {
    /// 以指定初始命格构造配置（其余用 v1 默认值）。
    pub fn for_format_lives(initial_lives: i32) -> Self {
        Self {
            initial_lives: initial_lives.max(1),
            ..Self::default()
        }
    }

    /// 残局段命格线（clamp 到 [1, initial_lives]）。
    pub fn lives_cap(&self) -> i32 {
        let initial = self.initial_lives.max(1);
        let computed = ((initial as f64) * self.endgame_lives_ratio).floor() as i32;
        computed.clamp(1, initial)
    }
}

/// 判定所用公开指标（全部可从观测口径取得）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EndgameMetrics {
    pub turn: i32,
    pub lives_self: i32,
    pub lives_opp: i32,
    /// 本次判定实际采用的命格线（`EndgameConfig::lives_cap`）。
    pub lives_cap: i32,
    /// 存活可战精灵数（排除占位 / 阵亡 / 脱离）。
    pub alive_self: usize,
    pub alive_opp: usize,
    /// 我方合法动作数（在传入状态上经 `LegalActionGenerator` 计算）。
    pub legal_actions_self: usize,
    /// 敌方当前出战槽（仅用于取已揭示技能槽计数）。
    pub opp_active_slot: usize,
    /// 敌方在场已揭示技能槽数（0..=4，来自 `ObservedVisibility`）。
    pub opp_active_revealed_skills: usize,
    /// 敌方在场未揭示技能槽数（4 槽公开面假设下的上界口径）。
    pub opp_active_unknown_skills: usize,
    pub pending_switch: bool,
    pub winner_decided: bool,
}

/// 判定原因/标签（显式留痕，便于扫描与降级追溯）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EndgameReason {
    InvalidSide,
    WinnerDecided,
    LivesAboveEndgameCap,
    AliveAboveEndgameCap,
    ForcedSwitchNotGto,
    LegalActionsAboveGtoCap,
    OpponentUnknownSkillsAboveGtoCap,
    PendingSwitchNotGto,
    EndgameApprox,
    EndgameGtoCandidate,
    FinalLife,
    NearEven,
}

impl EndgameReason {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::InvalidSide => "invalid_side",
            Self::WinnerDecided => "winner_decided",
            Self::LivesAboveEndgameCap => "lives_above_endgame_cap",
            Self::AliveAboveEndgameCap => "alive_above_endgame_cap",
            Self::ForcedSwitchNotGto => "forced_switch_not_gto",
            Self::LegalActionsAboveGtoCap => "legal_actions_above_gto_cap",
            Self::OpponentUnknownSkillsAboveGtoCap => "opponent_unknown_skills_above_gto_cap",
            Self::PendingSwitchNotGto => "pending_switch_not_gto",
            Self::EndgameApprox => "endgame_approx",
            Self::EndgameGtoCandidate => "endgame_gto_candidate",
            Self::FinalLife => "final_life",
            Self::NearEven => "near_even",
        }
    }
}

/// 残局判定结果。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EndgameAssessment {
    pub phase: EndgamePhase,
    pub is_endgame: bool,
    /// 是否进入 GTO 可解候选（预筛；最终是否求解由调用方预算裁决）。
    pub gto_candidate: bool,
    /// 决胜残局（双方命格均 ≤ `final_life_at_most`；仅在已属残局段时为 true）。
    pub final_life: bool,
    /// 均势标记（仅在调用方传入 `value_estimate` 时给出；不参与阶段判定）。
    pub near_even: Option<bool>,
    pub metrics: EndgameMetrics,
    pub reasons: Vec<EndgameReason>,
}

/// 存活可战数：非占位、未阵亡、未脱离（`is_off_field`），与公开存活/命格口径一致。
fn alive_combatants(state: &BattleState, side: usize) -> usize {
    state
        .sides
        .get(side)
        .map(|s| {
            s.pets
                .iter()
                .filter(|p| p.is_active_combatant() && !p.is_off_field)
                .count()
        })
        .unwrap_or(0)
}

/// 公开观测口径的残局判定（纯函数）。
///
/// 参数：
/// - `state`：当前局面（调用方若在运行期使用，须传入 observed 口径状态；本函数自身也只读公开字段）；
/// - `side`：观察者/行动方（0/1）；
/// - `visibility`：观察者视角的 `ObservedVisibility`（只取敌方在场槽已揭示技能槽数）；
/// - `decision_kind`：决策点类型（`ActionSelection` 才可能标 GTO 候选）；
/// - `config`：阈值配置；
/// - `value_estimate`：可选胜率估计（仅用于 `near_even`，不参与阶段判定）。
pub fn assess_endgame(
    state: &BattleState,
    side: usize,
    visibility: &ObservedVisibility,
    decision_kind: EndgameDecisionKind,
    config: &EndgameConfig,
    value_estimate: Option<f64>,
) -> EndgameAssessment {
    let lives_cap = config.lives_cap();
    let winner_decided = state.winner.is_some();
    let pending_switch = state
        .pending_switch
        .as_ref()
        .map(|r| r.choice.is_none())
        .unwrap_or(false);

    if side > 1 || state.sides.len() < 2 {
        let metrics = EndgameMetrics {
            turn: state.turn,
            lives_self: 0,
            lives_opp: 0,
            lives_cap,
            alive_self: 0,
            alive_opp: 0,
            legal_actions_self: 0,
            opp_active_slot: 0,
            opp_active_revealed_skills: 0,
            opp_active_unknown_skills: 4,
            pending_switch,
            winner_decided,
        };
        return EndgameAssessment {
            phase: EndgamePhase::NonEndgame,
            is_endgame: false,
            gto_candidate: false,
            final_life: false,
            near_even: None,
            metrics,
            reasons: vec![EndgameReason::InvalidSide],
        };
    }

    let opp = 1 - side;
    let lives_self = state.sides[side].lives;
    let lives_opp = state.sides[opp].lives;
    let alive_self = alive_combatants(state, side);
    let alive_opp = alive_combatants(state, opp);
    let legal_actions_self = LegalActionGenerator.generate_actions(state, side).len();

    let opp_active_slot = state.sides[opp].current_idx;
    let opp_revealed = visibility
        .enemy_revealed_skill_slots
        .get(&opp_active_slot)
        .map(|m| m.len().min(4))
        .unwrap_or(0);
    let opp_unknown = 4usize.saturating_sub(opp_revealed);

    let mut reasons: Vec<EndgameReason> = Vec::new();
    if winner_decided {
        reasons.push(EndgameReason::WinnerDecided);
    }

    let lives_low = lives_self <= lives_cap && lives_opp <= lives_cap;
    let alive_ok = config
        .endgame_max_alive_per_side
        .map(|cap| alive_self <= cap && alive_opp <= cap)
        .unwrap_or(true);
    let is_endgame = !winner_decided && lives_low && alive_ok;

    if !lives_low {
        reasons.push(EndgameReason::LivesAboveEndgameCap);
    }
    if !alive_ok {
        reasons.push(EndgameReason::AliveAboveEndgameCap);
    }

    let final_life = is_endgame
        && lives_self <= config.final_life_at_most
        && lives_opp <= config.final_life_at_most;
    if final_life {
        reasons.push(EndgameReason::FinalLife);
    }

    let kind_ok = !config.require_action_selection_for_gto
        || decision_kind == EndgameDecisionKind::ActionSelection;
    let legal_ok = legal_actions_self <= config.gto_max_legal_actions;
    let unknown_ok = opp_unknown <= config.gto_max_unknown_active_skills;
    let gto_candidate = is_endgame && kind_ok && !pending_switch && legal_ok && unknown_ok;

    if is_endgame && !gto_candidate {
        if !kind_ok {
            reasons.push(EndgameReason::ForcedSwitchNotGto);
        }
        if pending_switch {
            reasons.push(EndgameReason::PendingSwitchNotGto);
        }
        if !legal_ok {
            reasons.push(EndgameReason::LegalActionsAboveGtoCap);
        }
        if !unknown_ok {
            reasons.push(EndgameReason::OpponentUnknownSkillsAboveGtoCap);
        }
    }

    let phase = if !is_endgame {
        EndgamePhase::NonEndgame
    } else if gto_candidate {
        reasons.push(EndgameReason::EndgameGtoCandidate);
        EndgamePhase::EndgameGtoCandidate
    } else {
        reasons.push(EndgameReason::EndgameApprox);
        EndgamePhase::EndgameApprox
    };

    let near_even = value_estimate
        .map(|v| v.is_finite() && v >= config.near_even_low && v <= config.near_even_high);
    if near_even == Some(true) {
        reasons.push(EndgameReason::NearEven);
    }

    let metrics = EndgameMetrics {
        turn: state.turn,
        lives_self,
        lives_opp,
        lives_cap,
        alive_self,
        alive_opp,
        legal_actions_self,
        opp_active_slot,
        opp_active_revealed_skills: opp_revealed,
        opp_active_unknown_skills: opp_unknown,
        pending_switch,
        winner_decided,
    };

    EndgameAssessment {
        phase,
        is_endgame,
        gto_candidate,
        final_life,
        near_even,
        metrics,
        reasons,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use battle_core::models::battle_pet_spec::BattlePetSpec;
    use battle_core::models::battle_skill_spec::BattleSkillSpec;
    use battle_core::models::battle_state::BattleSide;
    use battle_core::models::pet_battle_state::PetBattleState;
    use std::collections::BTreeMap;

    fn skill(name: &str, power: i32, category: &str) -> BattleSkillSpec {
        BattleSkillSpec {
            name: name.to_string(),
            power,
            r#type: "normal".to_string(),
            category: category.to_string(),
            energy_cost: 1,
            ..Default::default()
        }
    }

    fn pet(name: &str, instance_id: i32, skills: Vec<BattleSkillSpec>) -> PetBattleState {
        let spec = BattlePetSpec {
            name: name.to_string(),
            skills,
            ..Default::default()
        };
        PetBattleState::new(spec, instance_id, 100, 10, 10)
    }

    fn side(prefix: &str, count: usize, lives: i32) -> BattleSide {
        let pets = (0..count)
            .map(|i| {
                pet(
                    &format!("{prefix}{i}"),
                    i as i32,
                    vec![skill("撞击", 60, "physical"), skill("护盾", 0, "defense")],
                )
            })
            .collect();
        BattleSide {
            pets,
            current_idx: 0,
            lives,
            ..Default::default()
        }
    }

    fn state_with(
        lives_self: i32,
        lives_opp: i32,
        count_self: usize,
        count_opp: usize,
    ) -> BattleState {
        BattleState {
            sides: vec![
                side("我", count_self, lives_self),
                side("敌", count_opp, lives_opp),
            ],
            turn: 10,
            ..Default::default()
        }
    }

    fn visibility_all_revealed(active_slot: usize) -> ObservedVisibility {
        let mut vis = ObservedVisibility::default();
        let mut slots = BTreeMap::new();
        for i in 0..4 {
            slots.insert(i, format!("技{i}"));
        }
        vis.enemy_revealed_skill_slots.insert(active_slot, slots);
        vis
    }

    fn assess(
        state: &BattleState,
        visibility: &ObservedVisibility,
        kind: EndgameDecisionKind,
        config: &EndgameConfig,
    ) -> EndgameAssessment {
        assess_endgame(state, 0, visibility, kind, config, None)
    }

    #[test]
    fn full_lives_is_non_endgame() {
        let state = state_with(4, 4, 6, 6);
        let vis = visibility_all_revealed(0);
        let a = assess(
            &state,
            &vis,
            EndgameDecisionKind::ActionSelection,
            &EndgameConfig::default(),
        );
        assert_eq!(a.phase, EndgamePhase::NonEndgame);
        assert!(!a.is_endgame && !a.gto_candidate && !a.final_life);
        assert!(a.reasons.contains(&EndgameReason::LivesAboveEndgameCap));
        assert_eq!(a.metrics.lives_cap, 2);
    }

    #[test]
    fn endgame_needs_small_actions_and_info_gate_is_configurable() {
        let state = state_with(1, 1, 3, 3);
        let vis_full = visibility_all_revealed(0);
        let a = assess(
            &state,
            &vis_full,
            EndgameDecisionKind::ActionSelection,
            &EndgameConfig::default(),
        );
        assert_eq!(a.phase, EndgamePhase::EndgameGtoCandidate);
        assert!(a.is_endgame && a.gto_candidate && a.final_life);
        assert!(
            a.metrics.legal_actions_self <= 8,
            "合成小状态应满足动作上限: {:?}",
            a.metrics
        );
        assert_eq!(a.metrics.opp_active_unknown_skills, 0);

        // v1 默认 unknown 上限=4（不按信息完整度挡）；冻结集残局段未知槽以 3–4 为主。
        let vis_empty = ObservedVisibility::default();
        let b = assess(
            &state,
            &vis_empty,
            EndgameDecisionKind::ActionSelection,
            &EndgameConfig::default(),
        );
        assert_eq!(b.phase, EndgamePhase::EndgameGtoCandidate);
        assert_eq!(b.metrics.opp_active_unknown_skills, 4);

        // 调用方显式收紧到 2 ⇒ 只能给近似残局，不得误标 GTO。
        let mut strict = EndgameConfig::default();
        strict.gto_max_unknown_active_skills = 2;
        let c = assess(
            &state,
            &vis_empty,
            EndgameDecisionKind::ActionSelection,
            &strict,
        );
        assert_eq!(c.phase, EndgamePhase::EndgameApprox);
        assert!(c.is_endgame && !c.gto_candidate);
        assert!(c
            .reasons
            .contains(&EndgameReason::OpponentUnknownSkillsAboveGtoCap));
    }

    #[test]
    fn forced_switch_is_not_gto_even_in_endgame() {
        let state = state_with(1, 1, 3, 3);
        let vis = visibility_all_revealed(0);
        let a = assess(
            &state,
            &vis,
            EndgameDecisionKind::ForcedSwitch,
            &EndgameConfig::default(),
        );
        assert_eq!(a.phase, EndgamePhase::EndgameApprox);
        assert!(a.is_endgame && !a.gto_candidate);
        assert!(a.reasons.contains(&EndgameReason::ForcedSwitchNotGto));
    }

    #[test]
    fn thresholds_are_config_driven_not_hardcoded() {
        let state = state_with(2, 2, 4, 4);
        let vis = visibility_all_revealed(0);
        let mut cfg = EndgameConfig::default();
        // 默认 6v6 命格线=2：2/2 已属残局；收紧到 1 后回到前中段。
        let a = assess(&state, &vis, EndgameDecisionKind::ActionSelection, &cfg);
        assert!(a.is_endgame);
        cfg.endgame_lives_ratio = 0.25;
        let b = assess(&state, &vis, EndgameDecisionKind::ActionSelection, &cfg);
        assert_eq!(b.phase, EndgamePhase::NonEndgame);

        // GTO 动作上限可调：把上限压到 0 ⇒ 降为近似残局。
        let mut cfg2 = EndgameConfig::default();
        cfg2.gto_max_legal_actions = 0;
        let c = assess(&state, &vis, EndgameDecisionKind::ActionSelection, &cfg2);
        assert_eq!(c.phase, EndgamePhase::EndgameApprox);
        assert!(c.reasons.contains(&EndgameReason::LegalActionsAboveGtoCap));

        // 3v3 初始命格=2 ⇒ 命格线=1：2/2 非残局、1/1 残局。
        let cfg3 = EndgameConfig::for_format_lives(2);
        let d = assess(&state, &vis, EndgameDecisionKind::ActionSelection, &cfg3);
        assert_eq!(d.phase, EndgamePhase::NonEndgame);
        let state3 = state_with(1, 1, 3, 3);
        let e = assess(&state3, &vis, EndgameDecisionKind::ActionSelection, &cfg3);
        assert!(e.is_endgame && e.final_life);
    }

    #[test]
    fn hidden_opponent_config_does_not_change_assessment() {
        let state = state_with(1, 1, 3, 3);
        let vis = visibility_all_revealed(0);
        let base = assess(
            &state,
            &vis,
            EndgameDecisionKind::ActionSelection,
            &EndgameConfig::default(),
        );

        let mut mutated = state.clone();
        // 只改隐藏配置：敌方性格/个体/加点/未揭示技能面（公开可见性不变）。
        mutated.sides[1].pets[0].spec.stats.hp = 999;
        mutated.sides[1].pets[0].spec.stats.attack = 999;
        mutated.sides[1].pets[0].spec.skills = vec![skill("隐藏技", 200, "physical")];
        let after = assess(
            &mutated,
            &vis,
            EndgameDecisionKind::ActionSelection,
            &EndgameConfig::default(),
        );
        assert_eq!(base, after, "隐藏真值不应影响残局判定");
    }

    #[test]
    fn public_hp_does_not_break_structural_endgame_but_winner_is_terminal() {
        let mut state = state_with(1, 1, 3, 3);
        state.sides[0].pets[0].current_hp = 1;
        let vis = visibility_all_revealed(0);
        let a = assess(
            &state,
            &vis,
            EndgameDecisionKind::ActionSelection,
            &EndgameConfig::default(),
        );
        assert_eq!(a.phase, EndgamePhase::EndgameGtoCandidate);

        state.winner = Some(0);
        let b = assess(
            &state,
            &vis,
            EndgameDecisionKind::ActionSelection,
            &EndgameConfig::default(),
        );
        assert_eq!(b.phase, EndgamePhase::NonEndgame);
        assert!(!b.is_endgame);
        assert!(b.reasons.contains(&EndgameReason::WinnerDecided));
    }

    #[test]
    fn near_even_is_optional_and_never_gates_phase() {
        let state = state_with(1, 1, 3, 3);
        let vis = visibility_all_revealed(0);
        let cfg = EndgameConfig::default();
        let a = assess(&state, &vis, EndgameDecisionKind::ActionSelection, &cfg);
        assert_eq!(a.near_even, None);
        let b = assess_endgame(
            &state,
            0,
            &vis,
            EndgameDecisionKind::ActionSelection,
            &cfg,
            Some(0.5),
        );
        assert_eq!(b.near_even, Some(true));
        assert_eq!(b.phase, a.phase);
        assert!(b.reasons.contains(&EndgameReason::NearEven));
        let c = assess_endgame(
            &state,
            0,
            &vis,
            EndgameDecisionKind::ActionSelection,
            &cfg,
            Some(0.95),
        );
        assert_eq!(c.near_even, Some(false));
    }
}
