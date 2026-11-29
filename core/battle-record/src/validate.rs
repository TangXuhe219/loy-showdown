//! ADR-293 §5 硬约束的机械校验（G1 / G3 / G4 / G5）。
//!
//! 阻断项（`is_blocking() == true`）用于服务端拒收与单测闸门；
//! 非阻断项（`ChosenNotLegal` / `ChosenWithoutWindow`）只告警——它们暴露的是
//! 协议动作空间与引擎动作空间的错位，属于需要人工排查的信号，不是数据格式错误。

use std::collections::HashSet;

use serde::{Deserialize, Serialize};

use crate::DecisionSnapshot;

/// 违约类型。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ViolationKind {
    /// `schema` 不是 `decision_snapshot/v1`（版本分流错误）。
    SchemaMismatch,
    /// `battle_id` 与 `ledger_id` 同时缺失——快照无法归属到任何一局。
    MissingBattleRef,
    /// 窗口打开（`normal` / `forced_switch`）却没有合法动作。
    EmptyWindowOptions,
    /// **G3**：`issued=false` 但没给停发原因。
    MissingAdviceReason,
    /// **G1**：`issued=true` 但 `best_action_id` 缺失或不在合法集中。
    IllegalBestAction,
    /// **G1**：评估行的 `action_id` 不在合法集中（典型成因：按展示名 join 撞名）。
    RatedActionNotLegal,
    /// 合法动作集内 `action_id` 重复。
    DuplicateLegalAction,
    /// **G4**：`legal_action_total` 与实际条数不一致。
    LegalTotalMismatch,
    /// **G4**：评估行条数超过合法动作总数。
    RatingExceedsLegalTotal,
    /// **G4**：胜率 / Δ / 混合频率越界或非有限值。
    WinRateOutOfRange,
    /// **G5**：版本戳字段为空。
    MissingStamp,
    /// 实际动作不在合法集中（非阻断：协议 / 引擎动作空间错位信号）。
    ChosenNotLegal,
    /// 非决策窗口却记录了实际动作（非阻断：时间窗切分口径待查）。
    ChosenWithoutWindow,
}

impl ViolationKind {
    /// 是否阻断入库（`false` = 仅告警）。
    pub fn is_blocking(self) -> bool {
        !matches!(self, Self::ChosenNotLegal | Self::ChosenWithoutWindow)
    }
}

/// 单条违约。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Violation {
    pub kind: ViolationKind,
    /// 人类可读定位信息（动作 id / 字段名 / 实际值），用于服务端拒收原因与排查。
    pub detail: String,
}

impl Violation {
    fn new(kind: ViolationKind, detail: impl Into<String>) -> Self {
        Self {
            kind,
            detail: detail.into(),
        }
    }
}

fn in_unit_range(v: f64) -> bool {
    v.is_finite() && (0.0..=1.0).contains(&v)
}

impl DecisionSnapshot {
    /// 全量校验，返回**所有**违约（不短路：一次给全，便于批量修复）。
    pub fn validate(&self) -> Vec<Violation> {
        let mut out = Vec::new();

        // —— 版本 ——
        if self.schema != crate::DECISION_SNAPSHOT_SCHEMA {
            out.push(Violation::new(
                ViolationKind::SchemaMismatch,
                format!("schema={}，期望 {}", self.schema, crate::DECISION_SNAPSHOT_SCHEMA),
            ));
        }

        // —— 归属 ——
        if self.battle.battle_id.is_none() && self.battle.ledger_id.is_none() {
            out.push(Violation::new(
                ViolationKind::MissingBattleRef,
                "battle_id 与 ledger_id 均为空，快照无法归属对局",
            ));
        }

        // —— 合法动作集（G1） ——
        let mut seen: HashSet<&str> = HashSet::new();
        for action in &self.legal_actions {
            if !seen.insert(action.action_id.as_str()) {
                out.push(Violation::new(
                    ViolationKind::DuplicateLegalAction,
                    format!("action_id 重复：{}", action.action_id),
                ));
            }
        }
        if self.window.is_open() && self.legal_actions.is_empty() {
            out.push(Violation::new(
                ViolationKind::EmptyWindowOptions,
                format!("window={:?} 但 legal_actions 为空", self.window),
            ));
        }

        // —— 覆盖率（G4） ——
        if self.legal_action_total as usize != self.legal_actions.len() {
            out.push(Violation::new(
                ViolationKind::LegalTotalMismatch,
                format!(
                    "legal_action_total={} 与 legal_actions.len()={} 不一致",
                    self.legal_action_total,
                    self.legal_actions.len()
                ),
            ));
        }
        if self.advice.action_win_rates.len() > self.legal_action_total as usize {
            out.push(Violation::new(
                ViolationKind::RatingExceedsLegalTotal,
                format!(
                    "评估行 {} 超过合法动作总数 {}",
                    self.advice.action_win_rates.len(),
                    self.legal_action_total
                ),
            ));
        }

        // —— 建议（G1 / G3） ——
        if !self.advice.issued {
            let has_reason = self
                .advice
                .reason
                .as_deref()
                .is_some_and(|r| !r.trim().is_empty());
            if !has_reason {
                out.push(Violation::new(
                    ViolationKind::MissingAdviceReason,
                    "issued=false 但缺少停发原因（空数组不得冒充「没有建议」）",
                ));
            }
        } else {
            match self.advice.best_action_id.as_deref() {
                None => out.push(Violation::new(
                    ViolationKind::IllegalBestAction,
                    "issued=true 但缺少 best_action_id",
                )),
                Some(id) if !seen.contains(id) => out.push(Violation::new(
                    ViolationKind::IllegalBestAction,
                    format!("best_action_id={id} 不在合法动作集中"),
                )),
                Some(_) => {}
            }
            if let Some(base) = self.advice.baseline_win_rate {
                if !in_unit_range(base) {
                    out.push(Violation::new(
                        ViolationKind::WinRateOutOfRange,
                        format!("baseline_win_rate={base} 越界（应为 0..1 的胜率小数）"),
                    ));
                }
            }
        }

        // —— 评估行（G1 / G4） ——
        for row in &self.advice.action_win_rates {
            if !seen.contains(row.action_id.as_str()) {
                out.push(Violation::new(
                    ViolationKind::RatedActionNotLegal,
                    format!("评估行 action_id={} 不在合法动作集中", row.action_id),
                ));
            }
            if !in_unit_range(row.win_rate) {
                out.push(Violation::new(
                    ViolationKind::WinRateOutOfRange,
                    format!("{} 的 win_rate={} 越界", row.action_id, row.win_rate),
                ));
            }
            if let Some(delta) = row.delta {
                if !delta.is_finite() || delta.abs() > 1.0 {
                    out.push(Violation::new(
                        ViolationKind::WinRateOutOfRange,
                        format!("{} 的 delta={delta} 越界", row.action_id),
                    ));
                }
            }
            if let Some(freq) = row.mixed_freq {
                if !in_unit_range(freq) {
                    out.push(Violation::new(
                        ViolationKind::WinRateOutOfRange,
                        format!("{} 的 mixed_freq={freq} 越界", row.action_id),
                    ));
                }
            }
        }

        // —— 版本戳（G5） ——
        // `engine_rev` 是代理量且可能不可得，故只要求「若给则非空」；
        // 真正的跨时间锚点是 app_version（引擎随客户端发布）+ data_version。
        if self.stamp.parser_rev.trim().is_empty()
            || self.stamp.app_version.trim().is_empty()
            || self.stamp.data_version.trim().is_empty()
            || self
                .stamp
                .engine_rev
                .as_deref()
                .is_some_and(|v| v.trim().is_empty())
        {
            out.push(Violation::new(
                ViolationKind::MissingStamp,
                "版本戳字段为空（parser_rev / app_version / data_version 必填；engine_rev 若给则不得为空）",
            ));
        }

        // —— 实际动作（非阻断） ——
        if let Some(chosen) = self.chosen.action_id.as_deref() {
            if !seen.contains(chosen) {
                out.push(Violation::new(
                    ViolationKind::ChosenNotLegal,
                    format!("实际动作 {chosen} 不在合法动作集中（协议/引擎动作空间错位信号）"),
                ));
            }
            if !self.window.is_open() {
                out.push(Violation::new(
                    ViolationKind::ChosenWithoutWindow,
                    "window=none 却记录了实际动作",
                ));
            }
        }

        out
    }

    /// 是否可入库（只判阻断项）。
    pub fn is_valid(&self) -> bool {
        !self.validate().iter().any(|v| v.kind.is_blocking())
    }
}
