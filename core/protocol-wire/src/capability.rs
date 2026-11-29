//! 能力矩阵（ADR-423 D2）——**模式 × 功能可用性**的判定单源。
//!
//! ---------------------------------------------------------------------------
//! 为什么需要
//! ---------------------------------------------------------------------------
//! 2026-11-27 实机局：整局 `0x131a=0 / 0x1324=0 / 0x132c=0`，没有回合流。面板的失败模式是
//! 「功能整块消失」（技能格全 `—`、奉献不显、军师照发 87% 胜率），而不是「灰显 + 一句原因」
//! ——用户无法区分「没数据」与「坏了」。
//!
//! 本模块把「这个对局现在能不能给某个功能」变成**事实驱动的确定性判定**：
//! 输入 = 可观测计数（回合流到达 / 表演流到达 / 结算 / 密钥 / 开局时长），
//! 输出 = 模式（结算前多为 unknown）+ 逐功能状态 + **单一结论码**（文案由呈现层映射）。
//!
//! 纪律（2026-11-28 修正，L1-019）：
//! - **局中模式不可判**：`battle_conf_id` 只在 `0x132c` 结算帧下发（DBT-LADDER-016）⇒
//!   结算前只能是 `Unknown`；判定按**有没有回合流**做，不按猜测的模式做。
//! - **供给区不是模式信号**：供给 3 只来自「机幕方舟」这只宠的特性（狂欢开始，DBT/ADR-302），
//!   普通排位带它同样有供给 ⇒ 不得用供给推断模式（旧稿的 `local_sim` 启发式已删）。
//! - 判定只认**计数与显式信号**；`elapsed` 只用于区分「开局窗口内仍在等」与「已确认无流」。

use serde_json::json;

/// 回合流帧 `0x131a`（`ZoneBattleRoundStartNotify`）。
pub const TURN_MSG_TYPE: u16 = 0x131a;
/// 结算帧 `0x132c`（`ZoneBattleFinishNotify`）。
pub const SETTLE_MSG_TYPE: u16 = 0x132c;

/// 开局面板「还在等回合流」的观察窗（毫秒）。窗内不下「不支持」结论，避免误伤慢启动局。
pub const OBSERVE_WINDOW_MS: u64 = 20_000;
/// 回合流停滞判据（毫秒）：曾收到过回合流但超过该时长无新帧 ⇒ `stream_stalled`。
pub const STALL_WINDOW_MS: u64 = 90_000;

/// 对局模式（呈现层文案按本枚举映射；新增模式必须显式登记）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BattleMode {
    /// 排位/天梯。
    Ladder,
    /// 好友对战（非排位 PVP）。
    Friend,
    /// PVE（含未知 conf 的其它模式，见 `battle_mode_str` 的近似债）。
    Pve,
    /// 观战（身份的 view=spectate）。
    Spectate,
    /// 未知（**结算前常态**：mode 只在结算帧下发；不冒充任何模式）。
    Unknown,
}

impl BattleMode {
    pub fn as_str(self) -> &'static str {
        match self {
            BattleMode::Ladder => "ladder",
            BattleMode::Friend => "friend",
            BattleMode::Pve => "pve",
            BattleMode::Spectate => "spectate",
            BattleMode::Unknown => "unknown",
        }
    }
}

/// 功能项（矩阵行）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Feature {
    /// 名单（0x3bc/0x1316/0x132c）。
    Roster,
    /// 供给区（机幕方舟随机候选）。
    Supply,
    /// 实际伤害（协议 et=4 直读；ADR-423 D1）。
    ObservedDamage,
    /// 伤害预估（引擎推演，依赖回合流/出战证据）。
    Estimate,
    /// 奉献（et=37/层数流）。
    Devotion,
    /// 回合记录（0x1324 动作流）。
    RoundRecord,
    /// AI 军师（依赖真实回合流与未污染证据）。
    Advisor,
    /// 自动收束（0x132c 结算帧）。
    AutoSettle,
}

impl Feature {
    pub fn as_str(self) -> &'static str {
        match self {
            Feature::Roster => "roster",
            Feature::Supply => "supply",
            Feature::ObservedDamage => "observedDamage",
            Feature::Estimate => "estimate",
            Feature::Devotion => "devotion",
            Feature::RoundRecord => "roundRecord",
            Feature::Advisor => "advisor",
            Feature::AutoSettle => "autoSettle",
        }
    }

    fn all() -> [Feature; 8] {
        [
            Feature::Roster,
            Feature::Supply,
            Feature::ObservedDamage,
            Feature::Estimate,
            Feature::Devotion,
            Feature::RoundRecord,
            Feature::Advisor,
            Feature::AutoSettle,
        ]
    }
}

/// 功能状态（三态，不猜）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FeatureStatus {
    /// 可用。
    Available,
    /// 条件可用（有数据才有；呈现层需按事实显隐，不得恒灰）。
    Conditional,
    /// 该模式/该场景不支持（呈现层灰显 + 结论）。
    Unsupported,
}

impl FeatureStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            FeatureStatus::Available => "available",
            FeatureStatus::Conditional => "conditional",
            FeatureStatus::Unsupported => "unsupported",
        }
    }
}

/// 单一结论码（呈现层映射为一句本地化文案；不得在 Rust 拼用户可见句子）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Conclusion {
    /// 回合流正常（全部可用）。
    TurnStreamActive,
    /// 本局未收到回合流（可能为 PVE/本地演算，或采集没接上）；**不声明具体模式**。
    NoTurnStream,
    /// 开局窗口内仍在等回合流（过渡态，不下结论）。
    WaitingTurnStream,
    /// 未接会话密钥（采集侧问题，不是模式问题）。
    NoSessionKey,
    /// 曾收到回合流但已停滞（链路/掉线问题）。
    StreamStalled,
}

impl Conclusion {
    pub fn as_str(self) -> &'static str {
        match self {
            Conclusion::TurnStreamActive => "turn_stream_active",
            Conclusion::NoTurnStream => "no_turn_stream",
            Conclusion::WaitingTurnStream => "waiting_turn_stream",
            Conclusion::NoSessionKey => "no_session_key",
            Conclusion::StreamStalled => "stream_stalled",
        }
    }
}

/// 判定输入（全部是可观测事实；缺省 = 未知，不猜）。
#[derive(Debug, Clone, Default)]
pub struct CapabilityFacts {
    /// 结算块带来的模式（340005 排位 / 307001 好友 / 其它 PVE；None = 未到结算）。
    pub battle_conf_id: Option<u64>,
    /// 身份裁决的视角（true = 观战）。
    pub spectate: bool,
    /// 是否已接会话密钥（false = 采集未就绪）。
    pub key_ready: bool,
    /// 供给区证据（机幕方舟宠的特性产物；**不是模式信号**）。
    pub supply_present: bool,
    /// 野怪证据（PVE 野怪卡字段非空）——**模式的正向证据**（PVP 恒空，ADR-288 §八）。
    pub wild_present: bool,
    /// 回合流帧数（0x131a）。
    pub turn_frames: u32,
    /// 表演族帧数（0x1324/0x13f3/0x13fc）。
    pub perform_frames: u32,
    /// 结算帧是否到达。
    pub settle_seen: bool,
    /// 距开局（首个战斗帧）的毫秒数；None = 尚未开局。
    pub elapsed_ms: Option<u64>,
    /// 距最后一帧回合流的毫秒数；None = 从未到达。
    pub since_last_turn_ms: Option<u64>,
}

/// 一行判定。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FeatureRow {
    pub feature: Feature,
    pub status: FeatureStatus,
}

/// 判定结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CapabilityMatrix {
    pub mode: BattleMode,
    pub conclusion: Conclusion,
    pub rows: Vec<FeatureRow>,
}

impl CapabilityMatrix {
    pub fn status_of(&self, feature: Feature) -> FeatureStatus {
        self.rows
            .iter()
            .find(|r| r.feature == feature)
            .map(|r| r.status)
            .unwrap_or(FeatureStatus::Conditional)
    }

    /// 军师/预估是否允许输出（P0 军师证据门槛：不允许时**停发胜率与建议**）。
    pub fn advisor_allowed(&self) -> bool {
        self.status_of(Feature::Advisor) == FeatureStatus::Available
    }

    pub fn estimate_allowed(&self) -> bool {
        self.status_of(Feature::Estimate) == FeatureStatus::Available
    }

    /// 消费面 JSON（stats / 诊断面板 / 浮窗共用一个形状）。
    pub fn to_json(&self, facts: &CapabilityFacts) -> String {
        json!({
            "mode": self.mode.as_str(),
            "conclusion": self.conclusion.as_str(),
            "rows": self.rows.iter().map(|r| json!({
                "feature": r.feature.as_str(),
                "status": r.status.as_str(),
            })).collect::<Vec<_>>(),
            "facts": {
                "battleConfId": facts.battle_conf_id,
                "keyReady": facts.key_ready,
                "supplyPresent": facts.supply_present,
                "wildPresent": facts.wild_present,
                "turnFrames": facts.turn_frames,
                "performFrames": facts.perform_frames,
                "settleSeen": facts.settle_seen,
                "elapsedMs": facts.elapsed_ms,
                "sinceLastTurnMs": facts.since_last_turn_ms,
            },
        })
        .to_string()
    }
}

/// 模式判定（证据优先，不按时间猜）。
fn detect_mode(facts: &CapabilityFacts) -> BattleMode {
    if facts.spectate {
        return BattleMode::Spectate;
    }
    match facts.battle_conf_id {
        Some(340_005) => return BattleMode::Ladder,
        Some(307_001) => return BattleMode::Friend,
        Some(_) => return BattleMode::Pve,
        None => {}
    }
    // 局中**唯一**可用的模式正证：野怪（PVE 野怪卡非空；PVP 恒空，ADR-288 §八）。
    if facts.wild_present {
        return BattleMode::Pve;
    }
    // 其余结算前 = Unknown（mode 只在 0x132c 下发；见模块头「局中模式不可判」）。
    // 供给/命数/无回合流都**不是**模式证据，不在此推断。
    BattleMode::Unknown
}

/// 判定能力矩阵。
pub fn evaluate(facts: &CapabilityFacts) -> CapabilityMatrix {
    let mode = detect_mode(facts);
    let stalled = facts
        .since_last_turn_ms
        .map(|ms| ms >= STALL_WINDOW_MS)
        .unwrap_or(false);

    // 过渡态：开局后观察窗内、尚无回合流、而密钥已接 ⇒ 只报「在等」。
    let waiting = facts.key_ready
        && facts.turn_frames == 0
        && facts.elapsed_ms.map(|ms| ms < OBSERVE_WINDOW_MS).unwrap_or(false)
        && !facts.settle_seen;

    let conclusion = if !facts.key_ready {
        Conclusion::NoSessionKey
    } else if facts.turn_frames == 0 {
        if waiting {
            Conclusion::WaitingTurnStream
        } else {
            // 观察窗已过仍零回合流（含「已结算仍无流」）：只陈述「未收到回合流」，
            // 不猜是 PVE / 本地演算 / 采集没接上——三种都长这样（L1-019）。
            Conclusion::NoTurnStream
        }
    } else if stalled {
        Conclusion::StreamStalled
    } else {
        Conclusion::TurnStreamActive
    };

    let rows = Feature::all()
        .iter()
        .map(|f| FeatureRow {
            feature: *f,
            status: status_for(*f, facts, mode, conclusion),
        })
        .collect();

    CapabilityMatrix {
        mode,
        conclusion,
        rows,
    }
}

fn status_for(
    feature: Feature,
    facts: &CapabilityFacts,
    _mode: BattleMode,
    conclusion: Conclusion,
) -> FeatureStatus {
    // 采集未就绪：除名单（0x3bc 可先到）外一律条件可用（有数据才有）。
    if !facts.key_ready {
        return match feature {
            Feature::Roster => FeatureStatus::Conditional,
            _ => FeatureStatus::Unsupported,
        };
    }
    // 供给与**模式无关**（机幕方舟宠的「狂欢开始」特性产物；普通排位同样有）——只按证据。
    let supply = if facts.supply_present {
        FeatureStatus::Available
    } else {
        FeatureStatus::Unsupported
    };
    // 军师是唯一有「伤害」风险的输出面（无证据却给胜率）⇒ 只有回合流正常时才放行。
    let advisor = if conclusion == Conclusion::TurnStreamActive && facts.turn_frames > 0 {
        FeatureStatus::Available
    } else {
        FeatureStatus::Conditional
    };

    match conclusion {
        // 本局未收到回合流（PVE/本地演算/采集没接上都长这样）：不猜模式，只降证据面。
        Conclusion::NoTurnStream => match feature {
            Feature::Roster => FeatureStatus::Available,
            Feature::Supply => supply,
            // 无回合流 ⇒ 预估/奉献/回合记录/实际伤害都降为「有数据才呈现」。
            Feature::Estimate
            | Feature::Devotion
            | Feature::RoundRecord
            | Feature::ObservedDamage
            | Feature::Advisor => FeatureStatus::Conditional,
            Feature::AutoSettle => {
                if facts.settle_seen {
                    FeatureStatus::Available
                } else {
                    FeatureStatus::Conditional
                }
            }
        },
        // 曾收到回合流但已停滞：不冒充新鲜，全部降条件可用（结算若已到达则可用）。
        Conclusion::StreamStalled => match feature {
            Feature::Roster => FeatureStatus::Available,
            Feature::Supply => supply,
            Feature::AutoSettle => {
                if facts.settle_seen {
                    FeatureStatus::Available
                } else {
                    FeatureStatus::Conditional
                }
            }
            _ => FeatureStatus::Conditional,
        },
        // 正常（或过渡态）：按证据逐项。
        _ => match feature {
            Feature::Roster => FeatureStatus::Available,
            Feature::Supply => supply,
            Feature::ObservedDamage => {
                if facts.perform_frames > 0 {
                    FeatureStatus::Available
                } else {
                    FeatureStatus::Conditional
                }
            }
            Feature::Estimate | Feature::Devotion | Feature::RoundRecord => {
                if facts.turn_frames > 0 {
                    FeatureStatus::Available
                } else {
                    FeatureStatus::Conditional
                }
            }
            Feature::Advisor => advisor,
            Feature::AutoSettle => {
                if facts.settle_seen || facts.turn_frames > 0 {
                    FeatureStatus::Available
                } else {
                    FeatureStatus::Conditional
                }
            }
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 证据局形态（2026-11-27：带机幕方舟的对局，整局无回合流）——
    /// **不声明模式**（结算前不可判），只声明「未收到回合流」；军师门槛关闭。
    ///
    /// 注：供给区存在**不是**模式信号（机幕方舟宠的特性产物，普通排位同样有）——
    /// 旧稿曾据此判 `local_sim`，2026-11-28 纠正并删除（L1-019）。
    #[test]
    fn no_turn_stream_is_reported_without_claiming_a_mode() {
        let facts = CapabilityFacts {
            key_ready: true,
            supply_present: true,
            turn_frames: 0,
            perform_frames: 1,
            elapsed_ms: Some(120_000),
            ..Default::default()
        };
        let m = evaluate(&facts);
        assert_eq!(m.mode, BattleMode::Unknown, "结算前不得声明模式");
        assert_eq!(m.conclusion, Conclusion::NoTurnStream);
        assert_eq!(m.status_of(Feature::Roster), FeatureStatus::Available);
        assert_eq!(m.status_of(Feature::Supply), FeatureStatus::Available);
        assert_eq!(m.status_of(Feature::ObservedDamage), FeatureStatus::Conditional);
        assert_eq!(m.status_of(Feature::Estimate), FeatureStatus::Conditional);
        assert_eq!(m.status_of(Feature::Advisor), FeatureStatus::Conditional);
        assert!(!m.advisor_allowed(), "无回合流必须停发军师建议");
        assert!(!m.estimate_allowed());
        assert!(m.to_json(&facts).contains("\"conclusion\":\"no_turn_stream\""));
    }

    /// 野怪证据 = 局中可用的 PVE 正证（PVP 恒空）：模式判 pve，结论按有无回合流。
    #[test]
    fn wild_encounter_is_positive_pve_evidence() {
        let facts = CapabilityFacts {
            key_ready: true,
            wild_present: true,
            turn_frames: 3,
            perform_frames: 4,
            elapsed_ms: Some(60_000),
            since_last_turn_ms: Some(2_000),
            ..Default::default()
        };
        let m = evaluate(&facts);
        assert_eq!(m.mode, BattleMode::Pve);
        assert_eq!(m.conclusion, Conclusion::TurnStreamActive);
        assert!(m.advisor_allowed(), "PVE 有回合流时军师仍可用（不因模式一刀切）");
    }

    /// 正常排位：回合流到达 ⇒ 全功能可用（无供给 ⇒ Supply 不支持）。
    #[test]
    fn ladder_with_turn_stream_allows_everything_relevant() {
        let facts = CapabilityFacts {
            battle_conf_id: Some(340_005),
            key_ready: true,
            supply_present: false,
            turn_frames: 5,
            perform_frames: 9,
            elapsed_ms: Some(60_000),
            since_last_turn_ms: Some(3_000),
            ..Default::default()
        };
        let m = evaluate(&facts);
        assert_eq!(m.mode, BattleMode::Ladder);
        assert_eq!(m.conclusion, Conclusion::TurnStreamActive);
        assert!(m.advisor_allowed());
        assert!(m.estimate_allowed());
        assert_eq!(m.status_of(Feature::Supply), FeatureStatus::Unsupported);
        assert_eq!(m.status_of(Feature::ObservedDamage), FeatureStatus::Available);
    }

    /// 开局 3 秒（观察窗内）⇒ 过渡态，不下「不支持」；军师门槛仍不放行（无证据）。
    #[test]
    fn opening_window_is_transitional_not_failure() {
        let facts = CapabilityFacts {
            key_ready: true,
            supply_present: true,
            turn_frames: 0,
            perform_frames: 0,
            elapsed_ms: Some(3_000),
            ..Default::default()
        };
        let m = evaluate(&facts);
        assert_eq!(m.mode, BattleMode::Unknown);
        assert_eq!(m.conclusion, Conclusion::WaitingTurnStream);
        assert!(!m.advisor_allowed(), "过渡态同样不发军师建议");
    }

    /// 未接密钥 ⇒ 单一结论 no_session_key（不是模式问题）。
    #[test]
    fn missing_key_is_its_own_conclusion() {
        let facts = CapabilityFacts {
            key_ready: false,
            turn_frames: 0,
            ..Default::default()
        };
        let m = evaluate(&facts);
        assert_eq!(m.conclusion, Conclusion::NoSessionKey);
        assert_eq!(m.status_of(Feature::Advisor), FeatureStatus::Unsupported);
        let json = m.to_json(&facts);
        assert!(json.contains("\"conclusion\":\"no_session_key\""));
        assert!(json.contains("\"mode\":\"unknown\""));
    }
}
