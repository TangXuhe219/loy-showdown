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

// ── 账本 ndjson 解析（ADR-583 D2；bin / 桌面迁移共用，v1 已声明近似）──────────

/// et → kind 词汇（[`RoundActionKind::parse`] 输入）；其余 et（2/3/5…效果/印记 tick）
/// 在在线链不生成行动行（走状态栏/效果处理），重放同样跳过。
fn kind_of_et(et: u64) -> Option<&'static str> {
    match et {
        1 => Some("cast"),
        4 => Some("damage"),
        6 => Some("switch"),
        7 => Some("faint"),
        _ => None,
    }
}

/// v1 近似：is_trait = skill_id ∈ 200000..=299999（id 段近似；在线链另有 traits 表
/// 与 300xxx 段扩展——残差登记为 P4 对拍项）。
fn is_trait_id(skill_id: i64) -> bool {
    (200_000..=299_999).contains(&skill_id)
}

/// v1 近似：侧别 = actorSlot 阈值（实测 3=我方 / 402=敌方；空或异常 = unknown 不猜；
/// 换人 et6 帧 actorSlot 常为空——边界权威口径下 acted 标志不参与收束，无碍归轮）。
fn side_of_actor_slot(slot: Option<i64>) -> &'static str {
    match slot {
        Some(s) if (1..=6).contains(&s) => "my",
        Some(s) if s >= 100 => "enemy",
        _ => "",
    }
}

/// 账本 ndjson 整体解析产物：事件流（按行序 = 到达序）+ 元信息。
pub struct ParsedLedger {
    pub events: Vec<ReplayEvent>,
    pub ledger_id: Option<String>,
    pub battle_id: Option<String>,
}

/// 解析账本 ndjson 行集（`kind=event` 的 `turn_observation` / `perform` 参与归轮；
/// `battle_action`（选操作指令同步帧）、阵容/快照通道不参与；header/settle 取元信息）。
pub fn parse_ledger_ndjson(lines: impl IntoIterator<Item = impl AsRef<str>>) -> ParsedLedger {
    let mut out = ParsedLedger { events: Vec::new(), ledger_id: None, battle_id: None };
    for line in lines {
        let Ok(o) = serde_json::from_str::<serde_json::Value>(line.as_ref()) else {
            continue; // 坏行跳过（不炸批量）
        };
        match o.get("kind").and_then(|v| v.as_str()) {
            Some("header") => {
                out.ledger_id =
                    o.get("ledger_id").and_then(|v| v.as_str()).map(str::to_string);
            }
            Some("settle") => {
                out.battle_id = o.get("battle_id").and_then(|v| v.as_str()).map(str::to_string);
            }
            Some("event") => match o.get("event_kind").and_then(|v| v.as_str()).unwrap_or("") {
                "turn_observation" => {
                    // 回合号回退链（ADR-583 P4 对拍实测定因）：现代行 `round_no` 为真值；
                    // app-1.1.0 早期（ADR-433 D5 前）`round_no` 恒 0（历史假值），真实回合在
                    // 顶层 `turn_hint`（有值才写）或 `payload.turn`（turn_observation 帧的
                    // 原始回合观测量）。
                    // 0 = 无观测（boundary 单调语义下无推进作用），不作废该行。
                    let round_no = ["round_no", "turn_hint"]
                        .iter()
                        .find_map(|k| {
                            o.get(*k).and_then(|v| v.as_u64()).filter(|v| *v > 0)
                        })
                        .or_else(|| o.pointer("/payload/turn").and_then(|v| v.as_u64()))
                        .unwrap_or(0) as u32;
                    out.events.push(ReplayEvent::TurnHint { round_no });
                }
                "perform" => {
                    // payload.events 可能是 JSON 字符串或数组（双形态兼容）。
                    let raw_events = o
                        .pointer("/payload/events")
                        .map(|v| {
                            if let Some(s) = v.as_str() {
                                serde_json::from_str::<serde_json::Value>(s)
                                    .unwrap_or(serde_json::Value::Null)
                            } else {
                                v.clone()
                            }
                        })
                        .unwrap_or(serde_json::Value::Null);
                    if let Some(arr) = raw_events.as_array() {
                        for ev in arr {
                            let et = ev.get("et").and_then(|v| v.as_u64()).unwrap_or(0);
                            let Some(kind) = kind_of_et(et) else {
                                continue; // 效果/印记 tick 不生成行动行（与在线链同口径）
                            };
                            let skill_id = ev
                                .get("skillId")
                                .and_then(|v| v.as_i64())
                                .or_else(|| ev.get("skill_id").and_then(|v| v.as_i64()))
                                .unwrap_or(-1);
                            let slot = ev
                                .get("actorSlot")
                                .and_then(|v| v.as_i64())
                                .or_else(|| ev.get("actor_slot").and_then(|v| v.as_i64()));
                            let describe =
                                ev.get("describe").and_then(|v| v.as_str()).unwrap_or("");
                            out.events.push(ReplayEvent::Action {
                                side_or_direction: side_of_actor_slot(slot).to_string(),
                                kind: kind.to_string(),
                                is_trait: et == 1 && is_trait_id(skill_id),
                                describe: describe.to_string(),
                            });
                        }
                    }
                }
                _ => {}
            },
            _ => {}
        }
    }
    out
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

    /// 账本 ndjson 解析：双形态 payload.events、et 过滤、is_trait/侧别近似、
    /// 选操作指令同步帧不参与、坏行跳过、header/settle 元信息。
    #[test]
    fn adr583_parse_ledger_ndjson_forms() {
        let lines = vec![
            r#"{"kind":"header","ledger_id":"L1"}"#,
            r#"{"kind":"event","event_kind":"turn_observation","round_no":1}"#,
            // app-1.1.0 早期形态：`round_no` 恒 0（历史假值）⇒ 回退链取顶层 `turn_hint`
            //（ADR-583 P4 对拍实测定因：11 月账本 387 局因此整批不可重算）。
            r#"{"kind":"event","event_kind":"turn_observation","round_no":0,"turn_hint":2,"payload":{"turn":2}}"#,
            // 更裸的早期形态：顶层无 turn_hint ⇒ 回退 payload.turn（原始回合观测量）。
            r#"{"kind":"event","event_kind":"turn_observation","round_no":0,"payload":{"turn":3}}"#,
            // 字符串形态 payload.events：我方技能 + 敌方特性（id 段近似）。
            r#"{"kind":"event","event_kind":"perform","payload":{"events":"[{\"et\":1,\"actorSlot\":3,\"skillId\":7020620,\"describe\":\"力量增效\"},{\"et\":1,\"actorSlot\":402,\"skillId\":200138}]"}}"#,
            // 数组形态 payload.events：et=2 效果 tick 跳过；换人（actorSlot 空 ⇒ unknown）；伤害。
            r#"{"kind":"event","event_kind":"perform","payload":{"events":[{"et":2,"actorSlot":3},{"et":6},{"et":4,"actorSlot":402,"skillId":9}]}}"#,
            // 选操作指令同步帧：不参与归轮。
            r#"{"kind":"event","event_kind":"battle_action","payload":{"action":"{}"}}"#,
            r#"{"kind":"settle","battle_id":"123"}"#,
            "not json",
        ];
        let p = parse_ledger_ndjson(lines);
        assert_eq!(p.ledger_id.as_deref(), Some("L1"));
        assert_eq!(p.battle_id.as_deref(), Some("123"));
        assert_eq!(p.events.len(), 7, "3 hint（含两种早期形态回退链）+ 4 条动作（et2 跳过、指令同步不参与）");
        assert_eq!(p.events[0], ReplayEvent::TurnHint { round_no: 1 });
        assert_eq!(p.events[1], ReplayEvent::TurnHint { round_no: 2 }, "round_no 恒 0 ⇒ 回退 turn_hint");
        assert_eq!(p.events[2], ReplayEvent::TurnHint { round_no: 3 }, "无 turn_hint ⇒ 回退 payload.turn");
        assert_eq!(
            p.events[3],
            ReplayEvent::Action {
                side_or_direction: "my".into(),
                kind: "cast".into(),
                is_trait: false,
                describe: "力量增效".into(),
            }
        );
        assert_eq!(
            p.events[4],
            ReplayEvent::Action {
                side_or_direction: "enemy".into(),
                kind: "cast".into(),
                is_trait: true,
                describe: String::new(),
            }
        );
        assert_eq!(
            p.events[5],
            ReplayEvent::Action {
                side_or_direction: String::new(),
                kind: "switch".into(),
                is_trait: false,
                describe: String::new(),
            }
        );
        assert_eq!(
            p.events[6],
            ReplayEvent::Action {
                side_or_direction: "enemy".into(),
                kind: "damage".into(),
                is_trait: false,
                describe: String::new(),
            }
        );
    }
}
