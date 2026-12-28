//! `round_replay` —— 存量对局账本的离线回合重放（ADR-583）。
//!
//! ## 为什么存在
//!
//! 解释层语义修复（如 ADR-582「特性行不计行动」）只对新对局生效；存量对局记录 /
//! 回放帧回合键 / round_facts 语料的分组仍是采集时语义的产物。本地 `battle_ledger`
//! 的 ndjson 保留了重算所需的全部结构化输入：回合号观测时间线（131a 帧的
//! `turn_observation` 事件，round_no 1..N）+ et 动作子事件流（`perform` 帧内
//! `events[]`）。本模块把「按现行语义重新归轮」收敛为纯函数（L1-016 单源、L2-004
//! 可脱离平台单测），批量 CLI（服务器/NAS → 开发机）与客户端启动迁移（P3）共用。
//!
//! ## 归轮口径（D1：边界权威）
//!
//! - 只在 `TurnHint` 到达时 `boundary(hint)` 收束（协议回合号窗口，ADR-243 权威口径）；
//!   **不驱动 ⑦a 早收**——⑦a 是在线延迟优化，其「早收后同回合迟到行溢出到下回合」
//!   是已登记怪癖；离线重算取 canonical 归属。
//! - 与在线（修复后）产物的已声明偏差：⑦a 早收回合的迟到行归属可能差一行（重算更
//!   接近协议真值）；不回写在线语义。
//! - 终局 flush：残余桶 = 最后收束 + 1（镜像 TS 结算路径对未收束末回合的快照口径，
//!   `assistantAutoPoller`「末回合常尚未被回合机收束……否则漏掉制胜回合」）。
//! - counts 推导走 [`crate::round_assembly::derive_round_action_input`] 单源（ADR-582
//!   组合门自动生效）；未知 kind 字符串不计行动（不猜，L1-019）。
//!
//! 合规：✅ 符合 L1-003 / L1-016 / L1-018 / L1-019 / L2-004。

use serde::{Deserialize, Serialize};

use crate::round_assembly::{
    derive_round_action_input, Decision, FinalizeReason, RoundActionKind,
};

/// 重放输入事件（来自账本 ndjson `kind=event` 行，按 `seq` / 到达序排序后喂入）。
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum ReplayEvent {
    /// 131a 回合号观测（`event_kind = turn_observation` 的 `round_no` 字段）。
    TurnHint {
        round_no: u32,
    },
    /// et 动作子事件（`perform` 帧 `payload.events[]`：et=1 施放/特性、et=6 换人、
    /// et=7 阵亡、et=4 伤害等）。`kind` 用 [`RoundActionKind::parse`] 词汇表
    /// （cast/switch/damage/faint/magic）；未知串不计行动。
    Action {
        /// 侧别 token（`my`/`enemy`/`c2s`/`s2c`/空 = unknown）。
        side_or_direction: String,
        kind: String,
        is_trait: bool,
        describe: String,
    },
}

/// 重放产出的一个回合。
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplayRound {
    pub round: u32,
    /// 归属本回合的动作事件下标（输入 `events` 的索引，保持到达序）。
    pub action_indices: Vec<usize>,
    pub reason: FinalizeReason,
}

/// 按现行语义重放事件流，产出回合分组。
///
/// 空回合（漏 hint 跨轮）显式留痕（`action_indices` 为空，L1-019 不隐瞒）。
pub fn replay_rounds(events: &[ReplayEvent]) -> Vec<ReplayRound> {
    let mut asm = crate::round_assembly::RoundAssembler::new();
    let mut rounds: Vec<ReplayRound> = Vec::new();
    let mut pending: Vec<usize> = Vec::new();
    for (i, ev) in events.iter().enumerate() {
        match ev {
            ReplayEvent::TurnHint { round_no } => {
                for d in asm.boundary(Some(*round_no)) {
                    if let Decision::Finalize { round_no_after_increment, reason } = d {
                        rounds.push(ReplayRound {
                            round: round_no_after_increment,
                            action_indices: std::mem::take(&mut pending),
                            reason,
                        });
                    }
                }
            }
            ReplayEvent::Action { side_or_direction, kind, is_trait, describe } => {
                let kind = RoundActionKind::parse(kind);
                let (side, counts_as_action, _counter) = match kind {
                    Some(k) => {
                        derive_round_action_input(side_or_direction, k, *is_trait, describe)
                    }
                    // 未知 kind：不计行动（不猜），行本身仍归属到达时的回合窗口。
                    None => (
                        crate::round_assembly::side_of_token(side_or_direction),
                        false,
                        false,
                    ),
                };
                asm.note_action(side, counts_as_action, false);
                pending.push(i);
            }
        }
    }
    // 终局 flush：残余桶 = 最后收束 + 1（镜像 TS 结算快照口径）。
    let mut last_closed = rounds.last().map(|r| r.round).unwrap_or(0);
    if !pending.is_empty() {
        last_closed += 1;
        rounds.push(ReplayRound {
            round: last_closed,
            action_indices: pending,
            reason: FinalizeReason::BoundaryForce,
        });
    }
    // 尾部空轮留痕：最后一条 hint 晚于全部动作到达（终局空选择轮——如阵亡后无替补、
    // 下一选择帧已发即结算的局）⇒ 游戏回合计数含该轮；显式补空回合对齐 settle 口径
    // （L1-019 不隐瞒），与漏 hint 跨轮的空回合留痕同语义。
    let last_hint = events.iter().rev().find_map(|e| match e {
        ReplayEvent::TurnHint { round_no } => Some(*round_no),
        ReplayEvent::Action { .. } => None,
    });
    if let Some(last_hint) = last_hint {
        while last_closed < last_hint {
            last_closed += 1;
            rounds.push(ReplayRound {
                round: last_closed,
                action_indices: Vec::new(),
                reason: FinalizeReason::BoundaryForce,
            });
        }
    }
    rounds
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hint(n: u32) -> ReplayEvent {
        ReplayEvent::TurnHint { round_no: n }
    }

    fn act(side: &str, kind: &str, is_trait: bool) -> ReplayEvent {
        ReplayEvent::Action {
            side_or_direction: side.to_string(),
            kind: kind.to_string(),
            is_trait,
            describe: String::new(),
        }
    }

    /// 事件下标速记：`want` = 第几条 Action（0 起，按输入序）。
    fn idx(events: &[ReplayEvent], want: &[usize]) -> Vec<usize> {
        let mut out = Vec::new();
        let mut counter = 0usize;
        for (i, e) in events.iter().enumerate() {
            if matches!(e, ReplayEvent::Action { .. }) {
                if want.contains(&counter) {
                    out.push(i);
                }
                counter += 1;
            }
        }
        out
    }

    // ── ADR-583 P1 验收：幽灵回合合成 fixture（2026-12-28 实机局形态）──────────
    //
    // 事件序：hint1 → 双方入场特性（trait）→ 双方施放 → hint2 → 双方换人 →
    // 新宠入场特性 → hint3 → 双方施放 → hint4。
    // 旧语义（特性计行动）产物：回合 1 = 仅双特性（幽灵），后续全部 +1 错位；
    // 重放（现行语义）期望：回合 1 = 特性×2 + 施放×2；回合 2 = 换人×2 + 特性×2。
    #[test]
    fn adr583_ghost_round_fixture_replays_correctly() {
        let events = vec![
            hint(1),
            act("my", "cast", true),     // 0: 振奋虫心
            act("enemy", "cast", true),  // 1: 坚韧铠甲
            act("my", "cast", false),    // 2: 力量增效
            act("enemy", "cast", false), // 3: 风隐
            hint(2),
            act("my", "switch", false),    // 4: 换人
            act("enemy", "switch", false), // 5: 换人
            act("my", "cast", true),       // 6: 花精灵
            act("enemy", "cast", true),    // 7: 花精灵
            hint(3),
            act("my", "cast", false),    // 8
            act("enemy", "cast", false), // 9
            hint(4),
        ];
        let rounds = replay_rounds(&events);
        assert_eq!(rounds.len(), 4, "hint4 后无动作 ⇒ 终局空选择轮留痕，共 4 回合");
        assert_eq!(rounds[0].round, 1);
        assert_eq!(rounds[0].action_indices, idx(&events, &[0, 1, 2, 3]), "回合 1 = 双入场特性 + 双施放（无幽灵回合）");
        assert_eq!(rounds[1].round, 2);
        assert_eq!(rounds[1].action_indices, idx(&events, &[4, 5, 6, 7]), "回合 2 = 双换人 + 新宠特性");
        assert_eq!(rounds[2].round, 3);
        assert_eq!(rounds[2].action_indices, idx(&events, &[8, 9]));
        assert_eq!(rounds[3].round, 4);
        assert!(rounds[3].action_indices.is_empty(), "终局空选择轮显式留痕");
    }

    /// 末回合无后续 hint ⇒ settle flush 归「最后收束 + 1」。
    #[test]
    fn adr583_settle_flush_appends_final_round() {
        let events = vec![
            hint(1),
            act("my", "cast", false),
            act("enemy", "cast", false),
            hint(2),
            act("my", "cast", false),
            act("enemy", "cast", false),
        ];
        let rounds = replay_rounds(&events);
        assert_eq!(rounds.len(), 2);
        assert_eq!(rounds[1].round, 2, "无 hint3 ⇒ 末回合由 flush 归 2");
        assert_eq!(rounds[1].action_indices.len(), 2);
        assert_eq!(rounds[1].reason, FinalizeReason::BoundaryForce);
    }

    /// 漏 hint（1→3 跨 2）⇒ 空回合 2 显式留痕；流末 hint(3) ⇒ 终局空选择轮同留痕。
    #[test]
    fn adr583_missing_hint_leaves_empty_round() {
        let events = vec![
            hint(1),
            act("my", "cast", false),
            act("enemy", "cast", false),
            hint(3),
        ];
        let rounds = replay_rounds(&events);
        assert_eq!(rounds.len(), 3);
        assert_eq!(rounds[0].action_indices.len(), 2);
        assert!(rounds[1].action_indices.is_empty(), "漏采回合显式留痕（L1-019）");
        assert_eq!(rounds[2].round, 3);
        assert!(rounds[2].action_indices.is_empty(), "终局空选择轮留痕");
    }

    /// 只有特性、无任何施放（整局漏采极端）⇒ flush 兜底归回合 1，不丢行。
    #[test]
    fn adr583_trait_only_stream_flushes_to_round_one() {
        let events = vec![hint(1), act("my", "cast", true), act("enemy", "cast", true)];
        let rounds = replay_rounds(&events);
        assert_eq!(rounds.len(), 1);
        assert_eq!(rounds[0].round, 1);
        assert_eq!(rounds[0].action_indices.len(), 2);
    }

    /// 未知 kind 不计行动、不炸（行仍归属窗口）。
    #[test]
    fn adr583_unknown_kind_counts_nothing_but_keeps_row() {
        let events = vec![
            hint(1),
            act("my", "weird", false),
            act("my", "cast", false),
            act("enemy", "cast", false),
        ];
        let rounds = replay_rounds(&events);
        assert_eq!(rounds.len(), 1);
        assert_eq!(rounds[0].action_indices.len(), 3);
    }

    /// 空事件流 ⇒ 空产出（不发明回合）。
    #[test]
    fn adr583_empty_input_yields_empty_output() {
        assert!(replay_rounds(&[]).is_empty());
    }

    /// 终局空选择轮（2026-12-28 实机局形态：最后一条 hint 晚于全部动作——阵亡后
    /// 无替补、下一选择帧已发即结算）⇒ 尾部补空回合对齐 settle 的 rounds 口径。
    #[test]
    fn adr583_trailing_empty_selection_round_is_kept() {
        let events = vec![
            hint(1),
            act("my", "cast", false),
            act("enemy", "cast", false),
            hint(2),
            act("my", "faint", false),
            act("enemy", "cast", false),
            hint(3), // 终局空选择轮：此后无任何动作，settle
        ];
        let rounds = replay_rounds(&events);
        assert_eq!(rounds.len(), 3, "settle 口径 3 回合");
        assert_eq!(rounds[2].round, 3);
        assert!(rounds[2].action_indices.is_empty(), "终局空轮显式留痕");
    }
}
