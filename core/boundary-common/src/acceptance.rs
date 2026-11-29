//! `acceptance` —— 对局验收指标 v1（A1~A10）的**计算单点**。
//!
//! ## 为什么需要这一层（这是用户 2026-11-07 的原话问题）
//!
//! > 「现在 Windows 其实也缺很多验证的指标，导致我其实对每次发的版本都没有一个
//! >  非常清晰的现状的认知」
//!
//! 面板每个字段的对错此前只能靠人肉看播：协议真值在 Rust、UI 渲染在两端，
//! 中间没有一条「显示 vs 真值」的度量。于是「这版比上版好还是坏」只能凭感觉，
//! 发版结论无法复核。本模块把这种度量固化成纯函数：输入 = 一局的证据
//! （协议真值 + UI 实际渲染值 + 建议/伤害样本），输出 = 可机读 scorecard。
//!
//! ## 三条铁律（决定了本模块的形状）
//!
//! 1. **每个指标必须带 coverage**。`denominator == 0` 时状态只能是
//!    [`IndicatorStatus::Unknown`]，**禁止显示「达标」**——「没有样本」与
//!    「样本全对」在发布结论里是两件事（L1-019；同 ADR-264「diff=0 无覆盖
//!    不构成证据」口径）。
//! 2. **不猜**。协议没给真值的回合不进分母（不把「两边都空」算成一致）。
//! 3. **不产文案**。`reason` 是机读码，展示层本地化（L1-007）。
//!
//! ## 指标定义与门槛（与 `docs/契约_对局验收指标_v1.md` 同步）
//!
//! | ID | 含义 | 门槛 |
//! |---|---|---|
//! | A1 | 出战身份一致率（面板显示 == 协议 onField） | ≥99% |
//! | A1b | **假确证**：协议未判定时面板不得给出确定槽 | 0 |
//! | A2 | 场上精灵技能面 == 协议携带面 | 100% |
//! | A3 | 回合动态完整率（协议回合有没有对应行） | 100% |
//! | A4 | 伤害推断一致率（\|预估−实测\| ≤ max(1,2%)）+ 覆盖率 | ≥90% 且覆盖 ≥80% |
//! | A5 | 敌方配置推断（性格命中 ≥90%、区间必须含真值 100%） | 见左 |
//! | A6 | 假值上屏率（`visual/assumed/placeholder` 被当真值） | 0 |
//! | A7 | 非法建议动作 0；停发必须带原因 | 0 |
//! | A8 | 通道与延迟（零帧 / p95） | 见输入阈值 |
//! | A9 | 终局一致（引擎 finished == 协议 finished） | 100% |
//! | A10 | 崩溃 / ANR / 静默关闭 / 看门狗重启 | 0 |
//!
//! ✅ 符合 L1-003（度量下沉）、L1-016（单点）、L1-019（未知显式）、L2-004（可单测）。

use serde::{Deserialize, Serialize};

/// scorecard schema（改字段/语义必须升版本，两端同批）。
pub const ACCEPTANCE_SCHEMA_V1: &str = "acceptance_score/v1";

// ── 门槛（改门槛 = 改验收口径，必须同批改契约文档）──────────────────────────

pub const A1_IDENTITY_MIN: f64 = 0.99;
pub const A2_SKILL_FACE_MIN: f64 = 1.0;
pub const A3_TURN_COMPLETENESS_MIN: f64 = 1.0;
pub const A4_DAMAGE_RATIO_MIN: f64 = 0.90;
pub const A4_DAMAGE_COVERAGE_MIN: f64 = 0.80;
pub const A5_NATURE_MIN: f64 = 0.90;
pub const A5_RANGE_CONTAINMENT_MIN: f64 = 1.0;
pub const A9_FINISH_MIN: f64 = 1.0;

/// 指标状态。`Unknown` 与 `NotApplicable` 都是**一等状态**，都不等于「通过」。
///
/// - `Unknown`：本该有样本却没有（观测通道缺数据）⇒ 必须进发布结论；
/// - `NotApplicable`：该指标在本局**不成立**（例：全程没停发过 ⇒「停发必须带原因」
///   无样本可查）。这是空集上的真，`coverage=0` 但不是观测缺陷。
///
/// 两者必须分开：把「没发生」报成「不知道」会让完美对局永远无法达标；
/// 把「没发生」报成「通过」又会让缺通道的对局蒙混过关。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum IndicatorStatus {
    Pass,
    Fail,
    Unknown,
    NotApplicable,
}

/// 单指标结果。
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Indicator {
    /// 稳定 ID（`A1_identity` 等；改 ID = 破坏报告可追溯性）。
    pub id: String,
    pub status: IndicatorStatus,
    /// 比率 0~1（`None` = 不适用 / 无样本）。
    pub value: Option<f64>,
    /// 分子（命中的样本数 / 违规计数）。
    pub numerator: i64,
    /// 分母（可比样本数；**0 表示无覆盖**）。
    pub denominator: i64,
    /// 门槛（比率型指标才有）。
    pub threshold: Option<f64>,
    /// 机读原因码（`no_comparable_samples` / `illegal_advice` 等）。
    pub reason: Option<String>,
}

impl Indicator {
    fn unknown(id: &str, reason: &str, threshold: Option<f64>) -> Self {
        Self {
            id: id.to_string(),
            status: IndicatorStatus::Unknown,
            value: None,
            numerator: 0,
            denominator: 0,
            threshold,
            reason: Some(reason.to_string()),
        }
    }

    /// 比率型指标：`denominator == 0` ⇒ Unknown（不是 Pass）。
    fn ratio(
        id: &str,
        numerator: i64,
        denominator: i64,
        threshold: f64,
        no_sample_reason: &str,
        fail_reason: &str,
    ) -> Self {
        if denominator <= 0 {
            return Self::unknown(id, no_sample_reason, Some(threshold));
        }
        let value = numerator as f64 / denominator as f64;
        let pass = value + f64::EPSILON >= threshold;
        Self {
            id: id.to_string(),
            status: if pass { IndicatorStatus::Pass } else { IndicatorStatus::Fail },
            value: Some(value),
            numerator,
            denominator,
            threshold: Some(threshold),
            reason: if pass { None } else { Some(fail_reason.to_string()) },
        }
    }

    /// 计数型指标：`count == 0` 达标；`denominator` 是「检查了多少条」。
    fn zero_violation(
        id: &str,
        violations: i64,
        checked: i64,
        no_sample_reason: &str,
        fail_reason: &str,
    ) -> Self {
        if checked <= 0 {
            return Self::unknown(id, no_sample_reason, Some(0.0));
        }
        Self {
            id: id.to_string(),
            status: if violations == 0 {
                IndicatorStatus::Pass
            } else {
                IndicatorStatus::Fail
            },
            value: Some(if violations == 0 { 1.0 } else { 0.0 }),
            numerator: checked - violations,
            denominator: checked,
            threshold: Some(0.0),
            reason: if violations == 0 { None } else { Some(fail_reason.to_string()) },
        }
    }
}

/// 协议侧单回合真值（采集层填；缺项填 `None`/空，**不得猜**）。
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TurnTruth {
    pub my_active: Option<u8>,
    pub enemy_active: Option<u8>,
    /// 我方出战宠本回合携带面（协议 `f12`）。
    pub my_skill_face: Vec<String>,
}

/// UI 侧单回合实际渲染值（面板证据记录器填）。
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TurnRendered {
    pub my_active: Option<u8>,
    pub enemy_active: Option<u8>,
    pub my_skill_face: Vec<String>,
    /// 本回合渲染的字段总数（A6 分母）。
    pub fields_total: u32,
    /// 其中「来源为视觉/推测/占位却按真值样式渲染」的字段数（A6 分子）。
    pub fake_values: u32,
    /// 本回合在「回合动态」里是否产出了行（A3）。
    pub round_row_present: bool,
}

/// 单条伤害样本（引擎预估 vs 协议实测）。
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DamageSample {
    pub estimated: i32,
    pub observed: i32,
}

/// 单条建议样本（A7）。
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdviceSample {
    /// 有建议时：建议动作是否在合法动作集内。
    #[serde(default)]
    pub action_legal: Option<bool>,
    /// 停发时：是否带机读原因。
    #[serde(default)]
    pub stop_reason_present: Option<bool>,
}

/// 单回合证据。
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TurnEvidence {
    pub turn: u32,
    pub truth: TurnTruth,
    pub shown: TurnRendered,
    pub damage_samples: Vec<DamageSample>,
    /// 本回合协议伤害事件数（A4 覆盖率分母）。
    pub damage_events: u32,
    pub advice_samples: Vec<AdviceSample>,
}

/// 敌方配置真值样本（A5）：有真值才填（结算帧/下一局已知配置）。
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BeliefSample {
    /// 性格是否命中（`None` = 该样本没有性格真值）。
    #[serde(default)]
    pub nature_hit: Option<bool>,
    /// 解集区间是否包含真值（`None` = 没有区间或没有真值）。
    #[serde(default)]
    pub range_contains: Option<bool>,
}

/// 通道健康（A8）。
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChannelHealth {
    pub frames_received: u64,
    /// 面板延迟 p95（毫秒）；`None` = 未测。
    pub panel_p95_ms: Option<u32>,
    /// 本端门槛（Android 500 / Windows 300）。
    pub panel_p95_limit_ms: u32,
}

/// 稳定性事实（A10）。
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct StabilityFacts {
    pub crashes: u32,
    pub anr: u32,
    pub silent_closes: u32,
    pub watchdog_restarts: u32,
}

/// 一局验收输入（平台侧证据包组装）。
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AcceptanceInput {
    pub session_id: String,
    /// **UI 是否已插桩**（能报告「面板实际画出的值」而不是「喂给面板的值」）。
    ///
    /// 为什么必须显式：A1/A1b/A6 的「shown」必须来自**渲染决策**；若平台只能拿到
    /// 状态层输入（面板就是照着 `PanelSnapshot` 画的），那三项会结构性恒真/恒零，
    /// 得出假绿。未插桩时这三项一律 `unknown`，不许报告达标（L1-019）。
    #[serde(default)]
    pub ui_instrumented: bool,
    pub turns: Vec<TurnEvidence>,
    /// 引擎判定终局（会话快照）。
    pub engine_finished: Option<bool>,
    /// 协议判定终局。
    pub protocol_finished: Option<bool>,
    pub belief_samples: Vec<BeliefSample>,
    pub channel: Option<ChannelHealth>,
    pub stability: Option<StabilityFacts>,
}

/// 报告总状态：任一 Fail ⇒ Fail；否则任一 Unknown ⇒ Unknown；否则 Pass。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ReportStatus {
    Pass,
    Fail,
    Unknown,
}

/// 一局 scorecard。
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AcceptanceReport {
    pub schema: String,
    pub session_id: String,
    pub overall: ReportStatus,
    pub indicators: Vec<Indicator>,
    /// 无覆盖 / 降级的说明（进发布结论，禁止静默）。
    pub notes: Vec<String>,
}

/// 计算一局 scorecard（纯函数）。
pub fn evaluate(input: &AcceptanceInput) -> AcceptanceReport {
    let mut indicators = Vec::new();
    let mut notes = Vec::new();

    // A1 出战身份：只对「协议给了真值」的侧-回合计分母。
    let mut a1_ok = 0i64;
    let mut a1_total = 0i64;
    for t in &input.turns {
        for (truth, shown) in [
            (t.truth.my_active, t.shown.my_active),
            (t.truth.enemy_active, t.shown.enemy_active),
        ] {
            let Some(truth_slot) = truth else { continue };
            a1_total += 1;
            if shown == Some(truth_slot) {
                a1_ok += 1;
            }
        }
    }
    let mut a1 = Indicator::ratio(
        "A1_identity",
        a1_ok,
        a1_total,
        A1_IDENTITY_MIN,
        "no_comparable_samples",
        "identity_mismatch",
    );
    if !input.ui_instrumented {
        // 没插桩时「shown」只是喂进去的值，比较没有判别力 ⇒ 不许给结论。
        a1 = Indicator::unknown("A1_identity", "ui_not_instrumented", Some(A1_IDENTITY_MIN));
    }
    indicators.push(a1);

    // A1b **假确证**：协议说「未判定」，面板却给了一个确定槽。
    //
    // 为什么必须有这条：面板是**直接渲染** `PanelSnapshot.activeSlot` 的，所以
    // 「有真值时显示对不对」结构上恒等（判别力≈0）；真正会出事的形态是反过来——
    // 协议没给证据时 UI 用引擎当前位/首位兜底（ADR-258 原始错因：把首发位当场上）。
    // 分母 = 协议未判定的「侧-回合」数；分子 = 其中面板仍显示确定槽的数量。
    let mut a1b_invented = 0i64;
    let mut a1b_unknown = 0i64;
    for t in &input.turns {
        for (truth, shown) in [
            (t.truth.my_active, t.shown.my_active),
            (t.truth.enemy_active, t.shown.enemy_active),
        ] {
            if truth.is_some() {
                continue;
            }
            a1b_unknown += 1;
            if shown.is_some() {
                a1b_invented += 1;
            }
        }
    }
    // 空局（一回合都没观测到）必须是 Unknown——「没数据」不能算「该情形没发生」。
    let mut a1b = if input.turns.is_empty() {
        Indicator::unknown("A1_identity_false_known", "no_turns", Some(0.0))
    } else if a1b_unknown == 0 {
        Indicator {
            id: "A1_identity_false_known".to_string(),
            status: IndicatorStatus::NotApplicable,
            value: None,
            numerator: 0,
            denominator: 0,
            threshold: Some(0.0),
            reason: Some("no_unknown_turns".to_string()),
        }
    } else {
        Indicator::zero_violation(
            "A1_identity_false_known",
            a1b_invented,
            a1b_unknown,
            "no_unknown_turns",
            "active_slot_invented",
        )
    };
    if !input.ui_instrumented {
        a1b = Indicator::unknown(
            "A1_identity_false_known",
            "ui_not_instrumented",
            Some(0.0),
        );
    }
    indicators.push(a1b);

    // A2 技能面：只对「协议携带面非空」的回合比较（集合相等，与顺序无关）。
    let mut a2_ok = 0i64;
    let mut a2_total = 0i64;
    for t in &input.turns {
        if t.truth.my_skill_face.is_empty() {
            continue;
        }
        a2_total += 1;
        if sorted_eq(&t.truth.my_skill_face, &t.shown.my_skill_face) {
            a2_ok += 1;
        }
    }
    indicators.push(Indicator::ratio(
        "A2_skill_face",
        a2_ok,
        a2_total,
        A2_SKILL_FACE_MIN,
        "no_comparable_samples",
        "skill_face_mismatch",
    ));

    // A3 回合完整率：分母 = 协议回合数；分子 = 有行的回合数。
    let a3_total = input.turns.len() as i64;
    let a3_ok = input.turns.iter().filter(|t| t.shown.round_row_present).count() as i64;
    indicators.push(Indicator::ratio(
        "A3_turn_completeness",
        a3_ok,
        a3_total,
        A3_TURN_COMPLETENESS_MIN,
        "no_turns",
        "turn_row_missing",
    ));

    // A4 伤害：容差 max(1, 2%)；覆盖率 = 样本数 / 协议伤害事件数。
    let mut a4_ok = 0i64;
    let mut a4_samples = 0i64;
    let mut a4_events = 0i64;
    for t in &input.turns {
        a4_events += i64::from(t.damage_events);
        for s in &t.damage_samples {
            a4_samples += 1;
            let tolerance = ((s.observed.abs() as f64) * 0.02).round() as i32;
            let tolerance = tolerance.max(1);
            if (s.estimated - s.observed).abs() <= tolerance {
                a4_ok += 1;
            }
        }
    }
    let a4 = if a4_samples == 0 {
        Indicator::unknown("A4_damage", "no_damage_samples", Some(A4_DAMAGE_RATIO_MIN))
    } else {
        let ratio = Indicator::ratio(
            "A4_damage",
            a4_ok,
            a4_samples,
            A4_DAMAGE_RATIO_MIN,
            "no_damage_samples",
            "damage_out_of_tolerance",
        );
        let coverage = if a4_events > 0 {
            a4_samples as f64 / a4_events as f64
        } else {
            0.0
        };
        if coverage + f64::EPSILON < A4_DAMAGE_COVERAGE_MIN {
            // 样本对但覆盖不足 ⇒ Unknown（不能拿少量样本冒充整体一致）。
            notes.push(format!(
                "A4 覆盖率不足：{a4_samples}/{a4_events}（要求 ≥{}%）",
                (A4_DAMAGE_COVERAGE_MIN * 100.0) as i32
            ));
            Indicator::unknown("A4_damage", "insufficient_coverage", Some(A4_DAMAGE_RATIO_MIN))
        } else {
            ratio
        }
    };
    indicators.push(a4);

    // A5 敌方配置：性格命中率 + 区间必须包含真值（两条分开算，取更严的结论）。
    let nature: Vec<bool> = input
        .belief_samples
        .iter()
        .filter_map(|s| s.nature_hit)
        .collect();
    let ranges: Vec<bool> = input
        .belief_samples
        .iter()
        .filter_map(|s| s.range_contains)
        .collect();
    let a5 = if nature.is_empty() && ranges.is_empty() {
        Indicator::unknown("A5_enemy_inference", "no_truth_samples", Some(A5_NATURE_MIN))
    } else {
        let mut ok = true;
        let mut reasons = Vec::new();
        if !nature.is_empty() {
            let hits = nature.iter().filter(|v| **v).count() as i64;
            let ratio = hits as f64 / nature.len() as f64;
            if ratio + f64::EPSILON < A5_NATURE_MIN {
                ok = false;
                reasons.push("nature_below_threshold");
            }
        }
        if !ranges.is_empty() {
            let contained = ranges.iter().filter(|v| **v).count() as i64;
            let ratio = contained as f64 / ranges.len() as f64;
            if ratio + f64::EPSILON < A5_RANGE_CONTAINMENT_MIN {
                ok = false;
                reasons.push("range_excludes_truth");
            }
        }
        let denom = (nature.len() + ranges.len()) as i64;
        let num = (nature.iter().filter(|v| **v).count() + ranges.iter().filter(|v| **v).count())
            as i64;
        Indicator {
            id: "A5_enemy_inference".to_string(),
            status: if ok { IndicatorStatus::Pass } else { IndicatorStatus::Fail },
            value: if denom > 0 { Some(num as f64 / denom as f64) } else { None },
            numerator: num,
            denominator: denom,
            threshold: Some(A5_NATURE_MIN),
            reason: if ok { None } else { Some(reasons.join("+")) },
        }
    };
    indicators.push(a5);

    // A6 假值上屏：分母 = 渲染字段总数，分子 = 假值数；违规数必须 0。
    let a6_fields: i64 = input.turns.iter().map(|t| i64::from(t.shown.fields_total)).sum();
    let a6_fake: i64 = input.turns.iter().map(|t| i64::from(t.shown.fake_values)).sum();
    let mut a6 = Indicator::zero_violation(
        "A6_fake_value",
        a6_fake,
        a6_fields,
        "no_rendered_fields",
        "fake_value_rendered",
    );
    if !input.ui_instrumented {
        // 假值判定需要「该字段是否带来源角标」这个渲染事实；没有它只能是 unknown。
        a6 = Indicator::unknown("A6_fake_value", "ui_not_instrumented", Some(0.0));
    }
    indicators.push(a6);

    // A7 军师：非法动作 + 停发无原因。
    let mut a7_advice = 0i64;
    let mut a7_illegal = 0i64;
    let mut a7_stops = 0i64;
    let mut a7_stops_without_reason = 0i64;
    for t in &input.turns {
        for a in &t.advice_samples {
            if let Some(legal) = a.action_legal {
                a7_advice += 1;
                if !legal {
                    a7_illegal += 1;
                }
            }
            if let Some(has_reason) = a.stop_reason_present {
                a7_stops += 1;
                if !has_reason {
                    a7_stops_without_reason += 1;
                }
            }
        }
    }
    indicators.push(Indicator::zero_violation(
        "A7_advice_illegal",
        a7_illegal,
        a7_advice,
        "no_advice_samples",
        "illegal_advice_action",
    ));
    // 全胜局从未停发 ⇒ 该指标不适用（不是「不知道」）：只有「一条建议都没采到」
    // 才是观测缺口，两者不能混为一谈。
    indicators.push(if a7_stops == 0 && a7_advice > 0 {
        Indicator {
            id: "A7_advice_stop_reason".to_string(),
            status: IndicatorStatus::NotApplicable,
            value: None,
            numerator: 0,
            denominator: 0,
            threshold: Some(0.0),
            reason: Some("no_stop_occurred".to_string()),
        }
    } else {
        Indicator::zero_violation(
            "A7_advice_stop_reason",
            a7_stops_without_reason,
            a7_stops,
            "no_advice_samples",
            "stop_without_reason",
        )
    });

    // A8 通道：零帧直接 Fail；p95 未测 ⇒ Unknown（不拿「没测」当通过）。
    let a8 = match &input.channel {
        None => Indicator::unknown("A8_channel", "no_channel_facts", None),
        Some(c) if c.frames_received == 0 => Indicator {
            id: "A8_channel".to_string(),
            status: IndicatorStatus::Fail,
            value: Some(0.0),
            numerator: 0,
            denominator: 1,
            threshold: None,
            reason: Some("no_frames".to_string()),
        },
        Some(c) => match c.panel_p95_ms {
            None => Indicator::unknown("A8_channel", "p95_not_measured", None),
            Some(p95) if p95 <= c.panel_p95_limit_ms => Indicator {
                id: "A8_channel".to_string(),
                status: IndicatorStatus::Pass,
                value: Some(1.0),
                numerator: 1,
                denominator: 1,
                threshold: Some(f64::from(c.panel_p95_limit_ms)),
                reason: None,
            },
            Some(_) => Indicator {
                id: "A8_channel".to_string(),
                status: IndicatorStatus::Fail,
                value: Some(0.0),
                numerator: 0,
                denominator: 1,
                threshold: Some(f64::from(c.panel_p95_limit_ms)),
                reason: Some("panel_p95_over_limit".to_string()),
            },
        },
    };
    indicators.push(a8);

    // A9 终局一致：任一侧未观测 ⇒ Unknown（不把「不知道」算一致）。
    let a9 = match (input.engine_finished, input.protocol_finished) {
        (Some(e), Some(p)) => Indicator {
            id: "A9_finish".to_string(),
            status: if e == p { IndicatorStatus::Pass } else { IndicatorStatus::Fail },
            value: Some(if e == p { 1.0 } else { 0.0 }),
            numerator: i64::from(e == p),
            denominator: 1,
            threshold: Some(A9_FINISH_MIN),
            reason: if e == p { None } else { Some("finish_mismatch".to_string()) },
        },
        _ => Indicator::unknown("A9_finish", "finish_unobserved", Some(A9_FINISH_MIN)),
    };
    indicators.push(a9);

    // A10 稳定性：四项都必须是 0。
    let a10 = match &input.stability {
        None => Indicator::unknown("A10_stability", "no_stability_facts", Some(0.0)),
        Some(s) => {
            let violations = i64::from(s.crashes)
                + i64::from(s.anr)
                + i64::from(s.silent_closes)
                + i64::from(s.watchdog_restarts);
            Indicator {
                id: "A10_stability".to_string(),
                status: if violations == 0 {
                    IndicatorStatus::Pass
                } else {
                    IndicatorStatus::Fail
                },
                value: Some(if violations == 0 { 1.0 } else { 0.0 }),
                numerator: 4 - violations.min(4),
                denominator: 4,
                threshold: Some(0.0),
                reason: if violations == 0 { None } else { Some("instability".to_string()) },
            }
        }
    };
    indicators.push(a10);

    // 汇总：Fail > Unknown > Pass；NotApplicable 不阻断（也不计入达标数）。
    let overall = if indicators.iter().any(|i| i.status == IndicatorStatus::Fail) {
        ReportStatus::Fail
    } else if indicators.iter().any(|i| i.status == IndicatorStatus::Unknown) {
        ReportStatus::Unknown
    } else {
        ReportStatus::Pass
    };
    if overall == ReportStatus::Unknown {
        let unknown_ids: Vec<&str> = indicators
            .iter()
            .filter(|i| i.status == IndicatorStatus::Unknown)
            .map(|i| i.id.as_str())
            .collect();
        notes.push(format!("无覆盖指标（不可当作达标）：{}", unknown_ids.join(",")));
    }

    AcceptanceReport {
        schema: ACCEPTANCE_SCHEMA_V1.to_string(),
        session_id: input.session_id.clone(),
        overall,
        indicators,
        notes,
    }
}

fn sorted_eq(a: &[String], b: &[String]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut a: Vec<&str> = a.iter().map(String::as_str).collect();
    let mut b: Vec<&str> = b.iter().map(String::as_str).collect();
    a.sort_unstable();
    b.sort_unstable();
    a == b
}

#[cfg(test)]
mod tests {
    use super::*;

    fn turn(turn_no: u32) -> TurnEvidence {
        TurnEvidence {
            turn: turn_no,
            truth: TurnTruth {
                my_active: Some(1),
                enemy_active: Some(3),
                my_skill_face: vec!["撞击".into(), "硬化".into()],
            },
            shown: TurnRendered {
                my_active: Some(1),
                enemy_active: Some(3),
                my_skill_face: vec!["硬化".into(), "撞击".into()],
                fields_total: 20,
                fake_values: 0,
                round_row_present: true,
            },
            damage_samples: vec![DamageSample { estimated: 100, observed: 100 }],
            damage_events: 1,
            advice_samples: vec![AdviceSample { action_legal: Some(true), stop_reason_present: None }],
        }
    }

    fn perfect_input() -> AcceptanceInput {
        AcceptanceInput {
            session_id: "s1".into(),
            // 满分样本默认带 UI 插桩：A1/A1b/A6 只有在「知道面板实际画了什么」时才评分。
            ui_instrumented: true,
            turns: vec![turn(1), turn(2)],
            engine_finished: Some(true),
            protocol_finished: Some(true),
            belief_samples: vec![BeliefSample {
                nature_hit: Some(true),
                range_contains: Some(true),
            }],
            channel: Some(ChannelHealth {
                frames_received: 1000,
                panel_p95_ms: Some(120),
                panel_p95_limit_ms: 500,
            }),
            stability: Some(StabilityFacts::default()),
        }
    }

    fn status(report: &AcceptanceReport, id: &str) -> IndicatorStatus {
        report
            .indicators
            .iter()
            .find(|i| i.id == id)
            .unwrap_or_else(|| panic!("缺少指标 {id}"))
            .status
    }

    #[test]
    fn perfect_game_passes_everything() {
        let r = evaluate(&perfect_input());
        assert_eq!(r.schema, ACCEPTANCE_SCHEMA_V1);
        assert_eq!(r.overall, ReportStatus::Pass, "{:?}", r.indicators);
        assert!(r.notes.is_empty(), "{:?}", r.notes);
        // 全程没停发 ⇒ 「停发必须带原因」不适用（不是未知，也不是通过）。
        assert_eq!(
            status(&r, "A7_advice_stop_reason"),
            IndicatorStatus::NotApplicable
        );
    }

    /// 「没发生」与「不知道」必须分开：前者不阻断达标，后者阻断。
    #[test]
    fn no_stop_is_not_applicable_but_missing_advice_is_unknown() {
        let no_stop = evaluate(&perfect_input());
        assert_eq!(
            status(&no_stop, "A7_advice_stop_reason"),
            IndicatorStatus::NotApplicable
        );
        assert_eq!(no_stop.overall, ReportStatus::Pass);

        // 建议采样通道本身是空的（一条建议/停发都没采到）⇒ 观测缺口 ⇒ Unknown。
        let mut blind = perfect_input();
        for t in &mut blind.turns {
            t.advice_samples.clear();
        }
        let r = evaluate(&blind);
        assert_eq!(status(&r, "A7_advice_stop_reason"), IndicatorStatus::Unknown);
        assert_eq!(status(&r, "A7_advice_illegal"), IndicatorStatus::Unknown);
        assert_eq!(r.overall, ReportStatus::Unknown);
    }

    // ── 变异用例：每个指标都要能被「一条真实缺陷」打红 ──

    /// 未插桩 ⇒ A1/A1b/A6 一律 unknown：不许拿「喂给面板的值」冒充「面板画出的值」。
    #[test]
    fn ui_not_instrumented_blocks_identity_and_honesty() {
        let mut input = perfect_input();
        input.ui_instrumented = false;
        let r = evaluate(&input);
        for id in ["A1_identity", "A1_identity_false_known", "A6_fake_value"] {
            assert_eq!(status(&r, id), IndicatorStatus::Unknown, "{id}");
        }
        // 其余指标照常评（A2/A3/A4/A5/A7/A8/A9/A10 只依赖状态层事实）。
        assert_eq!(status(&r, "A2_skill_face"), IndicatorStatus::Pass);
        assert_eq!(status(&r, "A3_turn_completeness"), IndicatorStatus::Pass);
        assert_eq!(r.overall, ReportStatus::Unknown, "未插桩不得给出 pass");
    }

    /// 协议未判定时面板给确定槽 = 假确证（ADR-258 原始错因），必须打红。
    #[test]
    fn invented_active_slot_fails_identity_false_known() {
        let mut input = perfect_input();
        input.turns[0].truth.my_active = None;
        input.turns[0].shown.my_active = Some(2);
        let r = evaluate(&input);
        assert_eq!(status(&r, "A1_identity_false_known"), IndicatorStatus::Fail);
        let ind = r
            .indicators
            .iter()
            .find(|i| i.id == "A1_identity_false_known")
            .unwrap();
        assert_eq!(ind.reason.as_deref(), Some("active_slot_invented"));
        assert_eq!(r.overall, ReportStatus::Fail);
    }

    /// 协议未判定、面板如实显示「未判定」⇒ 检查执行过且没违规 ⇒ Pass。
    #[test]
    fn unknown_truth_shown_as_unknown_passes() {
        let mut input = perfect_input();
        for t in &mut input.turns {
            t.truth.my_active = None;
            t.shown.my_active = None;
        }
        let r = evaluate(&input);
        assert_eq!(status(&r, "A1_identity_false_known"), IndicatorStatus::Pass);
    }

    /// 全程两侧都有协议真值 ⇒ 「协议未判定的回合」不存在 ⇒ 不适用。
    #[test]
    fn all_truth_known_makes_false_known_not_applicable() {
        let r = evaluate(&perfect_input());
        assert_eq!(
            status(&r, "A1_identity_false_known"),
            IndicatorStatus::NotApplicable
        );
    }

    #[test]
    fn wrong_active_slot_fails_identity() {
        let mut input = perfect_input();
        input.turns[1].shown.my_active = Some(4);
        let r = evaluate(&input);
        assert_eq!(status(&r, "A1_identity"), IndicatorStatus::Fail);
        assert_eq!(r.overall, ReportStatus::Fail);
    }

    #[test]
    fn extra_skill_in_shown_face_fails_skill_face() {
        let mut input = perfect_input();
        input.turns[0]
            .shown
            .my_skill_face
            .push("未携带技".into());
        let r = evaluate(&input);
        assert_eq!(status(&r, "A2_skill_face"), IndicatorStatus::Fail);
    }

    #[test]
    fn missing_round_row_fails_turn_completeness() {
        let mut input = perfect_input();
        input.turns[0].shown.round_row_present = false;
        let r = evaluate(&input);
        assert_eq!(status(&r, "A3_turn_completeness"), IndicatorStatus::Fail);
    }

    #[test]
    fn damage_out_of_tolerance_fails() {
        let mut input = perfect_input();
        // 实测 100，预估 110：容差 max(1, 2)=2 ⇒ 超差
        input.turns[0].damage_samples = vec![DamageSample { estimated: 110, observed: 100 }];
        let r = evaluate(&input);
        assert_eq!(status(&r, "A4_damage"), IndicatorStatus::Fail);
    }

    #[test]
    fn damage_with_low_coverage_is_unknown_not_pass() {
        let mut input = perfect_input();
        // 10 个协议伤害事件，只测到 1 条 ⇒ 覆盖 10% ⇒ Unknown
        input.turns[0].damage_events = 10;
        let r = evaluate(&input);
        assert_eq!(status(&r, "A4_damage"), IndicatorStatus::Unknown);
        assert!(r.notes.iter().any(|n| n.contains("覆盖率不足")));
        assert_eq!(r.overall, ReportStatus::Unknown, "未知不能被算作通过");
    }

    #[test]
    fn belief_range_excluding_truth_fails() {
        let mut input = perfect_input();
        input.belief_samples = vec![BeliefSample {
            nature_hit: Some(true),
            range_contains: Some(false),
        }];
        let r = evaluate(&input);
        assert_eq!(status(&r, "A5_enemy_inference"), IndicatorStatus::Fail);
        let ind = r
            .indicators
            .iter()
            .find(|i| i.id == "A5_enemy_inference")
            .unwrap();
        assert_eq!(ind.reason.as_deref(), Some("range_excludes_truth"));
    }

    #[test]
    fn one_fake_value_fails_honesty() {
        let mut input = perfect_input();
        input.turns[1].shown.fake_values = 1;
        let r = evaluate(&input);
        assert_eq!(status(&r, "A6_fake_value"), IndicatorStatus::Fail);
    }

    #[test]
    fn illegal_advice_fails() {
        let mut input = perfect_input();
        input.turns[0].advice_samples = vec![AdviceSample {
            action_legal: Some(false),
            stop_reason_present: None,
        }];
        let r = evaluate(&input);
        assert_eq!(status(&r, "A7_advice_illegal"), IndicatorStatus::Fail);
    }

    #[test]
    fn stop_without_reason_fails() {
        let mut input = perfect_input();
        input.turns[0].advice_samples = vec![AdviceSample {
            action_legal: None,
            stop_reason_present: Some(false),
        }];
        let r = evaluate(&input);
        assert_eq!(status(&r, "A7_advice_stop_reason"), IndicatorStatus::Fail);
    }

    #[test]
    fn zero_frames_fails_channel() {
        let mut input = perfect_input();
        input.channel = Some(ChannelHealth {
            frames_received: 0,
            panel_p95_ms: Some(100),
            panel_p95_limit_ms: 500,
        });
        let r = evaluate(&input);
        assert_eq!(status(&r, "A8_channel"), IndicatorStatus::Fail);
        let ind = r.indicators.iter().find(|i| i.id == "A8_channel").unwrap();
        assert_eq!(ind.reason.as_deref(), Some("no_frames"));
    }

    #[test]
    fn unmeasured_p95_is_unknown() {
        let mut input = perfect_input();
        input.channel = Some(ChannelHealth {
            frames_received: 100,
            panel_p95_ms: None,
            panel_p95_limit_ms: 500,
        });
        let r = evaluate(&input);
        assert_eq!(status(&r, "A8_channel"), IndicatorStatus::Unknown);
    }

    #[test]
    fn finish_mismatch_fails() {
        let mut input = perfect_input();
        input.engine_finished = Some(true);
        input.protocol_finished = Some(false);
        let r = evaluate(&input);
        assert_eq!(status(&r, "A9_finish"), IndicatorStatus::Fail);
    }

    #[test]
    fn unobserved_finish_is_unknown() {
        let mut input = perfect_input();
        input.protocol_finished = None;
        let r = evaluate(&input);
        assert_eq!(status(&r, "A9_finish"), IndicatorStatus::Unknown);
    }

    #[test]
    fn crash_fails_stability() {
        let mut input = perfect_input();
        input.stability = Some(StabilityFacts { crashes: 1, ..Default::default() });
        let r = evaluate(&input);
        assert_eq!(status(&r, "A10_stability"), IndicatorStatus::Fail);
    }

    /// 空局（什么都没观测到）⇒ 全部 Unknown，绝不允许「无样本 = 达标」。
    #[test]
    fn empty_game_is_unknown_never_pass() {
        let r = evaluate(&AcceptanceInput {
            session_id: "empty".into(),
            ..Default::default()
        });
        assert_eq!(r.overall, ReportStatus::Unknown);
        for id in [
            "A1_identity",
            "A1_identity_false_known",
            "A2_skill_face",
            "A3_turn_completeness",
            "A4_damage",
            "A5_enemy_inference",
            "A6_fake_value",
            "A7_advice_illegal",
            "A8_channel",
            "A9_finish",
            "A10_stability",
        ] {
            assert_eq!(status(&r, id), IndicatorStatus::Unknown, "{id} 不许在空局变绿");
        }
    }
}
