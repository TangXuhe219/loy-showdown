//! 影子决策对拍（ADR-293 §3.4）：把「AI 当时的建议」与「实际动作」逐回合对照。
//!
//! 三态是本模块的核心设计——**未知必须显式**（L1-019）：
//! - [`ShadowVerdictState::Rated`]：实际动作在评估表内，`regret` 可算；
//! - [`ShadowVerdictState::Unrated`]：实际动作不在评估表内（MCTS 未展开 / 动作空间错位 /
//!   未采集到），**不得**用 0 或基线胜率顶替；
//! - [`ShadowVerdictState::AdviceAbsent`]：当回合军师停发，无可对照。
//!
//! 汇总时应分别报 `unrated` / `advice_absent` 占比，禁止只给一个平均 regret——
//! 那会把「没算过的回合」按 0 计入，让 AI 看起来比实际更接近人类。

use serde::{Deserialize, Serialize};

use crate::DecisionSnapshot;

/// 单回合对拍结论。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ShadowVerdictState {
    /// 已评价：实际动作在评估表内。
    Rated,
    /// 无法评价：实际动作不在评估表内（或未采集到实际动作）。
    Unrated,
    /// 无可对照：当回合军师停发。
    AdviceAbsent,
}

/// 逐回合对拍结果。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ShadowTurnVerdict {
    pub turn: u32,
    pub round_seq: u32,
    pub state: ShadowVerdictState,
    /// 实际动作是否等于引擎首选；`None` = 无首选可比（停发 / 未采集 / 首选缺失）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agree: Option<bool>,
    /// `max(win_rate) − chosen.win_rate`，**胜率小数**（`0.032` = 3.2pp）。
    /// 仅 `state=rated` 时有值。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub regret: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chosen_action_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub best_action_id: Option<String>,
    /// 合法动作**总数**（分母）。
    pub legal_total: usize,
    /// 已评估动作数（分子）；`rated < legal_total` 即价值表未覆盖全集。
    pub rated: usize,
}

impl ShadowTurnVerdict {
    /// 百分点视图（`3.2` = +3.2pp）。契约内一律存胜率小数，展示需要显式转换。
    pub fn regret_pp(&self) -> Option<f64> {
        self.regret.map(|r| r * 100.0)
    }

    /// 价值表对合法集的全集覆盖率（`0..=1`；`legal_total = 0` 时为 0）。
    pub fn coverage(&self) -> f64 {
        if self.legal_total == 0 {
            0.0
        } else {
            self.rated as f64 / self.legal_total as f64
        }
    }
}

impl DecisionSnapshot {
    /// 计算本决策点的影子对拍结论。
    ///
    /// 纯函数、无 IO：只读快照字段，不做任何重算（禁止赛后重跑 MCTS 再改历史评价）。
    pub fn shadow_review(&self) -> ShadowTurnVerdict {
        let base = |state: ShadowVerdictState,
                    agree: Option<bool>,
                    regret: Option<f64>| ShadowTurnVerdict {
            turn: self.turn,
            round_seq: self.round_seq,
            state,
            agree,
            regret,
            chosen_action_id: self.chosen.action_id.clone(),
            best_action_id: self.advice.best_action_id.clone(),
            legal_total: self.legal_action_total as usize,
            rated: self.advice.action_win_rates.len(),
        };

        // 停发：无可对照。
        if !self.advice.issued {
            return base(ShadowVerdictState::AdviceAbsent, None, None);
        }

        // 未采集到实际动作：不猜成「没听建议」。
        let Some(chosen) = self.chosen.action_id.as_deref() else {
            return base(ShadowVerdictState::Unrated, None, None);
        };

        // 实际动作不在评估表内：不可评价（MCTS 未展开该动作 / 动作空间错位）。
        let Some(row) = self
            .advice
            .action_win_rates
            .iter()
            .find(|r| r.action_id == chosen)
        else {
            return base(ShadowVerdictState::Unrated, None, None);
        };
        if !row.win_rate.is_finite() {
            return base(ShadowVerdictState::Unrated, None, None);
        }

        let max_rate = self
            .advice
            .action_win_rates
            .iter()
            .map(|r| r.win_rate)
            .filter(|v| v.is_finite())
            .fold(f64::NEG_INFINITY, f64::max);
        if !max_rate.is_finite() {
            return base(ShadowVerdictState::Unrated, None, None);
        }

        // 首选缺失时仍可算 regret，但无法判 agree（如实给 None）。
        let agree = self
            .advice
            .best_action_id
            .as_deref()
            .map(|best| best == chosen);

        base(
            ShadowVerdictState::Rated,
            agree,
            Some((max_rate - row.win_rate).max(0.0)),
        )
    }
}
