//! 契约与三态判定的单测（ADR-293 §6 验收：序列化/反序列化 + 三态 + 停发 + 覆盖率）。

use crate::*;

fn legal(id: &str) -> DecisionAction {
    DecisionAction {
        action_id: id.to_string(),
        energy_cost: 2,
        affordable: true,
        skill_face_calibrated: true,
    }
}

fn rated(id: &str, win_rate: f64) -> ActionValue {
    ActionValue {
        action_id: id.to_string(),
        win_rate,
        delta: Some(win_rate - 0.54),
        visits: Some(400),
        mixed_freq: Some(0.3),
    }
}

/// 一组合法、可入库的基准样本（4 个合法动作，其中 3 个已评估）。
fn sample() -> DecisionSnapshot {
    DecisionSnapshot {
        schema: DECISION_SNAPSHOT_SCHEMA.to_string(),
        battle: BattleRef {
            battle_id: Some("b1".into()),
            ledger_id: None,
            source: BattleSource::Capture,
        },
        turn: 7,
        round_seq: 0,
        window: DecisionWindow::Normal,
        ts_usec: 1_700_000_000_000_000,
        fact: FactLayer {
            active: ActiveFacts {
                my: Some(ActivePetFact {
                    name: Some("迪莫".into()),
                    hp: Some(240),
                    hp_max: Some(320),
                    energy: Some(6),
                    source: FactSource::Protocol,
                }),
                enemy: None,
            },
            skill_face_source: SkillFaceSource::Carried,
        },
        legal_actions: vec![
            legal("use_skill:0"),
            legal("use_skill:1"),
            legal("switch_pet:2"),
            legal("resonance_only"),
        ],
        legal_action_total: 4,
        advice: AdviceSnapshot {
            issued: true,
            reason: None,
            best_action_id: Some("use_skill:0".into()),
            baseline_win_rate: Some(0.54),
            action_win_rates: vec![
                rated("use_skill:0", 0.54),
                rated("switch_pet:2", 0.51),
                rated("use_skill:1", 0.48),
            ],
            ai_grade: Some("Elite".into()),
        },
        llm: Some(LlmDecision {
            mode: LlmMode::Deep,
            engine_pick: Some("use_skill:0".into()),
            llm_pick: Some("use_skill:1".into()),
            final_action: Some("use_skill:1".into()),
            status: LlmStatus::Accepted,
            fallback_reason: None,
            prompt_version: Some("advisor-v3".into()),
            materials_rev: Some("m1".into()),
        }),
        chosen: ChosenAction {
            action_id: Some("use_skill:1".into()),
            source: ChosenSource::Human,
            latency_ms: Some(4200),
        },
        stamp: SnapshotStamp {
            engine_rev: Some("hash-abc".into()),
            data_version: "2".into(),
            parser_rev: "p1".into(),
            app_version: "1.0.32".into(),
        },
    }
}

fn kinds(snapshot: &DecisionSnapshot) -> Vec<ViolationKind> {
    snapshot.validate().into_iter().map(|v| v.kind).collect()
}

#[test]
fn sample_passes_validation() {
    let s = sample();
    assert!(s.validate().is_empty(), "基准样本不应有违约：{:?}", s.validate());
    assert!(s.is_valid());
}

#[test]
fn schema_mismatch_is_blocking() {
    let mut s = sample();
    s.schema = "decision_snapshot/v0".into();
    assert!(kinds(&s).contains(&ViolationKind::SchemaMismatch));
    assert!(!s.is_valid());
}

#[test]
fn snapshot_must_belong_to_a_battle() {
    let mut s = sample();
    s.battle.battle_id = None;
    assert!(kinds(&s).contains(&ViolationKind::MissingBattleRef));
}

#[test]
fn ledger_id_alone_is_enough_for_attribution() {
    let mut s = sample();
    s.battle.battle_id = None;
    s.battle.ledger_id = Some("led_1".into());
    assert!(s.validate().is_empty());
}

#[test]
fn open_window_requires_options() {
    let mut s = sample();
    s.legal_actions.clear();
    s.advice.action_win_rates.clear();
    s.advice.best_action_id = None;
    s.advice.issued = false;
    s.advice.reason = Some("no_legal".into());
    s.chosen.action_id = None;
    // legal_action_total 仍是 4 —— 同时暴露一致性问题，故单独断言窗口项存在。
    assert!(kinds(&s).contains(&ViolationKind::EmptyWindowOptions));
}

#[test]
fn advice_silence_must_carry_reason() {
    let mut s = sample();
    s.advice.issued = false;
    s.advice.reason = None;
    assert!(kinds(&s).contains(&ViolationKind::MissingAdviceReason));
    assert!(!s.is_valid(), "停发无原因不得入库（G3）");

    // 空白字符串同样不算给了原因。
    s.advice.reason = Some("   ".into());
    assert!(kinds(&s).contains(&ViolationKind::MissingAdviceReason));

    s.advice.reason = Some("skill_face_stale".into());
    assert!(s.validate().is_empty());
}

#[test]
fn best_action_must_be_legal() {
    let mut s = sample();
    s.advice.best_action_id = Some("use_skill:9".into());
    assert!(kinds(&s).contains(&ViolationKind::IllegalBestAction));
    assert!(!s.is_valid(), "首选不在合法集不得入库（G1）");
}

#[test]
fn rated_rows_must_be_legal() {
    let mut s = sample();
    s.advice.action_win_rates.push(rated("use_skill:9", 0.5));
    assert!(kinds(&s).contains(&ViolationKind::RatedActionNotLegal));
    assert!(!s.is_valid());
}

#[test]
fn duplicate_legal_action_is_rejected() {
    let mut s = sample();
    s.legal_actions.push(legal("use_skill:0"));
    s.legal_action_total = 5;
    assert!(kinds(&s).contains(&ViolationKind::DuplicateLegalAction));
}

#[test]
fn legal_total_must_match_len() {
    let mut s = sample();
    s.legal_action_total = 6;
    assert!(kinds(&s).contains(&ViolationKind::LegalTotalMismatch));
}

#[test]
fn ratings_cannot_exceed_legal_total() {
    let mut s = sample();
    s.legal_action_total = 2;
    assert!(kinds(&s).contains(&ViolationKind::RatingExceedsLegalTotal));
}

#[test]
fn win_rates_are_fractions_not_percent() {
    // 契约单位 = 胜率小数：75 这种「百分点」写法必须被拒（×100 漏乘防护）。
    let mut s = sample();
    s.advice.action_win_rates[0].win_rate = 75.0;
    assert!(kinds(&s).contains(&ViolationKind::WinRateOutOfRange));
    assert!(!s.is_valid());

    let mut s2 = sample();
    s2.advice.action_win_rates[0].mixed_freq = Some(1.2);
    assert!(kinds(&s2).contains(&ViolationKind::WinRateOutOfRange));
}

#[test]
fn stamp_fields_are_mandatory() {
    let mut s = sample();
    s.stamp.parser_rev = " ".into();
    assert!(kinds(&s).contains(&ViolationKind::MissingStamp));
    assert!(!s.is_valid(), "缺版本戳不得入库（G5）");
}

#[test]
fn engine_rev_is_optional_because_only_a_proxy_exists() {
    // 引擎侧真规则指纹尚未导出（self-play 的 engine_source_hash 不在运行时导出面），
    // 当前唯一可得的 contract_hash 抓不到纯内部改动，故它只能是**可选代理量**；
    // 真正的跨时间锚点是 app_version（引擎随客户端发布）+ data_version。
    // 若把它设成必填，任何真实快照都会被自身校验拒收（G5 变成死锁）。
    let mut s = sample();
    s.stamp.engine_rev = None;
    assert!(s.validate().is_empty(), "缺 engine_rev 不得导致拒收");

    s.stamp.engine_rev = Some("   ".into());
    assert!(
        kinds(&s).contains(&ViolationKind::MissingStamp),
        "给了空白串仍属违约"
    );
}

#[test]
fn chosen_outside_legal_is_warning_only() {
    // 协议动作空间与引擎动作空间错位是**排查信号**，不该阻断整条快照入库。
    let mut s = sample();
    s.chosen.action_id = Some("use_skill:9".into());
    assert!(kinds(&s).contains(&ViolationKind::ChosenNotLegal));
    assert!(s.is_valid(), "非阻断项不得使快照被拒");
}

#[test]
fn review_rates_agreement() {
    let mut s = sample();
    s.chosen.action_id = Some("use_skill:0".into());
    let v = s.shadow_review();
    assert_eq!(v.state, ShadowVerdictState::Rated);
    assert_eq!(v.agree, Some(true));
    assert_eq!(v.regret, Some(0.0));
    assert_eq!(v.coverage(), 0.75); // 3 个已评估 / 4 个合法
}

#[test]
fn review_quantifies_regret() {
    let v = sample().shadow_review(); // 选了 0.48 的 use_skill:1，最优点 0.54
    assert_eq!(v.state, ShadowVerdictState::Rated);
    assert_eq!(v.agree, Some(false));
    assert!((v.regret.unwrap() - 0.06).abs() < 1e-9);
    assert!((v.regret_pp().unwrap() - 6.0).abs() < 1e-9);
}

#[test]
fn review_unrated_when_chosen_not_rated() {
    // resonance_only 在合法集内但未被评估 —— 不得按 0 或基线顶替。
    let mut s = sample();
    s.chosen.action_id = Some("resonance_only".into());
    let v = s.shadow_review();
    assert_eq!(v.state, ShadowVerdictState::Unrated);
    assert!(v.regret.is_none());
    assert!(v.agree.is_none());
}

#[test]
fn review_unrated_when_action_not_captured() {
    let mut s = sample();
    s.chosen.action_id = None;
    s.chosen.source = ChosenSource::Unknown;
    let v = s.shadow_review();
    assert_eq!(v.state, ShadowVerdictState::Unrated, "未采集到动作不等于没听建议");
    assert!(v.regret.is_none());
}

#[test]
fn review_absent_when_advice_not_issued() {
    let mut s = sample();
    s.advice.issued = false;
    s.advice.reason = Some("skill_face_stale".into());
    let v = s.shadow_review();
    assert_eq!(v.state, ShadowVerdictState::AdviceAbsent);
    assert!(v.regret.is_none());
    assert_eq!(v.rated, 3, "覆盖率分子仍如实保留");
}

#[test]
fn json_roundtrip_preserves_snapshot() {
    let s = sample();
    let json = serde_json::to_string(&s).expect("serialize");
    assert!(json.contains("\"schema\":\"decision_snapshot/v1\""));
    assert!(json.contains("\"window\":\"normal\""));
    let back: DecisionSnapshot = serde_json::from_str(&json).expect("deserialize");
    assert_eq!(back, s);
}

#[test]
fn closed_window_serializes_as_none() {
    let mut s = sample();
    s.window = DecisionWindow::Closed;
    let json = serde_json::to_string(&s).unwrap();
    assert!(json.contains("\"window\":\"none\""));
}
