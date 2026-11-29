//! ADR-138 P0 端到端 smoke：混类夹具 / 台账快照确定性 / calibrate 冒烟 / 黄金行为快照。
//!
//! 黄金快照（模板序列）是执行器 v0 的结构契约：**变更即须更新本断言**（评审门，
//! 对应规划稿 §五「黄金行为快照进 CI」的 P0 形态）。

use battle_ai::perception::intent::{
    calibrate_from_samples, default_sequences, ActionBucket, BeliefEvent, BeliefLedger, Hypothesis,
    PhasePrimitive, PhaseSegment, RGateParams, StatKind, TemplateKind, TemplateVariant,
    BUCKET_COUNT,
};

fn seq_codes(t: TemplateKind) -> Vec<String> {
    default_sequences(t)
        .iter()
        .enumerate()
        .map(|(vi, seq)| {
            let codes: Vec<&str> = seq.iter().map(|p| p.code()).collect();
            format!("{}/{}:{}", t.name(), vi, codes.join(","))
        })
        .collect()
}

#[test]
fn golden_template_sequences_stable() {
    let mut actual = Vec::new();
    for t in TemplateKind::ALL {
        actual.extend(seq_codes(t));
    }
    let expected = vec![
        "T1 快攻/0:Φ9,Φ1,Φ1,Φ1",
        "T2 条件启动/0:Φ2,Φ2,Φ8,Φ2",
        "T2 条件启动/1:Φ9,Φ2,Φ8,Φ2",
        "T3 轮转/0:Φ3,Φ3,Φ8,Φ3",
        "T4 消耗/0:Φ4,Φ4,Φ8,Φ4",
        "T5 控能/0:Φ5,Φ5,Φ8,Φ5",
        "T6 强化接力/0:Φ6,Φ6,Φ8,Φ6",
        "T7 天气锁定/0:Φ7,Φ7,Φ8,Φ7",
    ];
    assert_eq!(actual, expected, "模板默认序列=执行器结构契约，变更须走评审");
}

#[test]
fn mixed_fixture_belief_snapshot_is_deterministic() {
    // 混类夹具：T1 纯 + T2a + 复合（T1×2→T2a×1→Φ8）——「快攻+残局条件启动」形态
    let t1 = Hypothesis::from_template(1, TemplateKind::T1, TemplateVariant::Default, 0.4);
    let t2 = Hypothesis::from_template(2, TemplateKind::T2, TemplateVariant::A, 0.4);
    let segs = vec![
        PhaseSegment { source: TemplateKind::T1, phase: PhasePrimitive::Pressure },
        PhaseSegment { source: TemplateKind::T1, phase: PhasePrimitive::Pressure },
        PhaseSegment { source: TemplateKind::T2, phase: PhasePrimitive::Setup },
        PhaseSegment { source: TemplateKind::T1, phase: PhasePrimitive::Harvest },
    ];
    let composite = Hypothesis::new(3, TemplateKind::T1, TemplateVariant::Default, segs, 0.2);
    let mut ledger = BeliefLedger::new(vec![t1, t2, composite], 0.95);

    let mut pressure = [0u32; BUCKET_COUNT];
    pressure[ActionBucket::HighDamage.index()] = 3;
    for _ in 0..3 {
        ledger.push(BeliefEvent::Observation { counts: pressure });
    }
    let mut setup = [0u32; BUCKET_COUNT];
    setup[ActionBucket::SetupBucket.index()] = 3;
    for _ in 0..3 {
        ledger.push(BeliefEvent::Observation { counts: setup });
    }

    let snap_a = ledger.snapshot();
    let snap_b = ledger.snapshot();
    assert_eq!(snap_a.seq, 6);
    let wa: Vec<f64> = snap_a.state.alive().map(|h| h.w).collect();
    let wb: Vec<f64> = snap_b.state.alive().map(|h| h.w).collect();
    assert_eq!(wa, wb, "快照重放必须逐位一致（重放语义）");
    assert_eq!(snap_a.state.alive().count(), 3, "无证伪时混类假设全部存活");
    assert!((wa.iter().sum::<f64>() - 1.0).abs() < 1e-12);
    let attribution = snap_a.state.template_attribution();
    assert!((attribution.iter().sum::<f64>() - 1.0).abs() < 1e-12, "模板归属分摊须归一");
    // 复合假设（T1→T2）应给 T2 归属贡献 >0——混类不被吞进单一模板
    assert!(attribution[TemplateKind::T2.index()] > 0.0);
}

#[test]
fn prune_then_replay_keeps_remaining_normalized() {
    let t1 = Hypothesis::from_template(1, TemplateKind::T1, TemplateVariant::Default, 0.5);
    let t2 = Hypothesis::from_template(2, TemplateKind::T2, TemplateVariant::B, 0.5);
    let mut ledger = BeliefLedger::new(vec![t1, t2], 0.95);
    ledger.push(BeliefEvent::Prune {
        hypothesis_id: 2,
        evidence: battle_ai::perception::intent::PruneEvidence::SkillExhausted {
            skill: "过山车".into(),
        },
    });
    let st = ledger.replay();
    assert_eq!(st.alive().count(), 1);
    assert!((st.alive().map(|h| h.w).sum::<f64>() - 1.0).abs() < 1e-12);
}

#[test]
fn calibrate_end_to_end_smoke() {
    let (mu, c, s2, k): (f64, f64, f64, f64) = (1.0, 1.5, 2.0, 3.0);
    let mut samples = Vec::new();
    for (t, n) in [(6.0, 2.0), (12.0, 5.0), (30.0, 8.0), (60.0, 21.0)] {
        let mean = mu * t + c * n;
        let sd = (s2 * t + k * n).sqrt();
        samples.push((t, n, mean + sd));
        samples.push((t, n, mean - sd));
    }
    let params = calibrate_from_samples(&samples).expect("合成网格标定应成功（P0 验收项）");
    let r = params.r(mu * 30.0 + c * 8.0, 30.0, 8.0).expect("方差>0 应可得 R");
    assert!(r.abs() < 1e-9, "零偏离点的 R 应为 0（实际 {r}）");
    // 方差 ≤0 ⇒ None（调用方 gate=0 保守档，D-3）
    let degenerate = RGateParams { mu: 0.0, c: 0.0, sigma2: 0.0, kappa: 0.0 };
    assert!(degenerate.r(1.0, 1.0, 1.0).is_none());
    // 统计量枚举齐全（S-3 可插拔）
    assert_ne!(StatKind::Marginal, StatKind::PlugInBest);
}

#[test]
fn bucket_table_embedded_contract() {
    let table = battle_ai::perception::intent::SkillBucketTable::embedded();
    assert_eq!(table.len(), 584);
    let report = table.report();
    // 交付门指标随表可用（A10 占比 + 双命中）
    assert!(report["a10_ratio"].is_number() || report["a10_ratio"].is_string());
    assert!(report["double_hit"].is_object());
}
