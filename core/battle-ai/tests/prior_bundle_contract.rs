//! 跨语言契约回归（ADR-141 / ADR-531 P1）：Python 导出器 v2 产物必须被 Rust 运行时原样消费。
//!
//! fixture（文件名沿用历史 `prior_bundle_export_v1.json`，内容为 `prior_bundle/v2`）由
//! `tools/export_prior_bundle.py --records tools/tests/prior_bundle_records_sample.json
//! --min-samples 2 --min-composition-samples 1 --exclude-fold 0
//! --generated-at 2026-10-18T00:00:00+00:00` 生成；导出器改动后需重生成。
//! 本测试同时锁住「新物种无自身样本时按同族/属性/全局回退」与「v2 性格/个体/
//! 阵容条件先验可被运行时读取」的行为。

use std::path::Path;

use battle_ai::perception::belief::{PriorBundle, PriorLevel, PRIOR_BUNDLE_SCHEMA_VERSION};

// 缺夹具显式跳过（公开仓导出策略剥除 tests/fixtures，见 tools/test_support/fixture_gate.rs）。
#[path = "../../../tools/test_support/fixture_gate.rs"]
mod fixture_gate;

fn bundle() -> Option<PriorBundle> {
    // 夹具改运行期读取：公开仓 clone 无此文件时显式跳过（原 include_str! 会编译期断掉整包测试）。
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/prior_bundle_export_v1.json");
    let text = fixture_gate::read_text_or_skip(&path)?;
    Some(PriorBundle::from_json(&text).expect("导出器产物必须可被 Rust 消费"))
}

#[test]
fn exported_bundle_is_contract_compatible() {
    let Some(b) = bundle() else { return; }; // 缺夹具显式跳过（已打 [fixture-skip] 标记）
    assert_eq!(b.schema_version, PRIOR_BUNDLE_SCHEMA_VERSION);
    assert_eq!(b.segment, "rank:top1000");
    assert_eq!(b.season.id, Some(3));
    assert_eq!(b.season.name, "S3");
    assert_eq!(b.source.kind, "records");
    assert_eq!(b.source.rows, 5);
    assert_eq!(b.shrinkage_k, 20.0);
    assert_eq!(b.min_species_samples, 2);
    assert_eq!(b.source.split, "exclude_fold=0");

    // 导出器写入的覆盖度必须与运行时重算一致（两端口径同源）
    assert_eq!(b.coverage, b.coverage_counts(), "{:?}", b.coverage);
    assert_eq!(b.coverage.species_total, 4);
    assert_eq!(b.coverage.species_direct, 1);
    assert_eq!(b.coverage.species_backoff_family, 1);
    assert_eq!(b.coverage.species_global_only, 2);
    assert_eq!(b.coverage.natures_covered, 4);
    assert_eq!(b.coverage.ivs_covered, 4);
    assert_eq!(b.coverage.resonance_covered, 3);
    assert_eq!(b.coverage.team_templates, 2);
    assert_eq!(b.coverage.compositions_covered, 2);
    assert_eq!(b.coverage.leads_covered, 1);
    assert_eq!(b.coverage.teams_resonance_covered, 2);
}

#[test]
fn exported_v2_prior_distributions_are_consumable() {
    let Some(b) = bundle() else { return; }; // 缺夹具显式跳过
    assert_eq!(b.nature_prior_for("甲").and_then(|m| m.get("固执")), Some(&1.0));
    assert!(b.nature_prior_for("丁").is_some());
    let patterns = b.iv_patterns_for("甲").expect("甲应有个体组合先验");
    assert_eq!(patterns.len(), 2);
    assert!(patterns.iter().all(|p| p.ivs.len() == 6));
    assert!(b.iv_stat_share_for("甲").is_some());
    assert!(b.species_resonance("甲").is_some());

    let tpl = b
        .template_for_composition("u1-u2-u3")
        .expect("阵容组成键查询");
    assert_eq!(tpl.species, vec!["丙", "乙", "甲"]);
    assert!((tpl.lead_share("甲") - 1.0).abs() < 1e-9);
    assert!((tpl.resonance_share("愿力强化") - 1.0).abs() < 1e-9);
    let member = tpl.member("甲").expect("阵容内单宠条件先验");
    assert_eq!(member.natures.get("固执"), Some(&1.0));
    assert!(member.skill_share.contains_key("A"));
    assert_eq!(member.resonance.get("愿力强化"), Some(&1.0));
    assert!(tpl.member("乙").is_some());
    assert!(tpl.member("丙").is_some());
}

#[test]
fn exported_bundle_backoff_matches_runtime_expectation() {
    let Some(b) = bundle() else { return; }; // 缺夹具显式跳过（已打 [fixture-skip] 标记）
    assert_eq!(b.level_of("甲"), PriorLevel::Species);
    assert_eq!(b.level_of("乙"), PriorLevel::Family);
    assert_eq!(b.level_of("丙"), PriorLevel::Global);
    assert_eq!(b.level_of("丁"), PriorLevel::Global);

    // 甲自身 2 条样本都带 A，但 k=20 ⇒ 粗层权重大（冷启动期先验主导）：
    // type (2*1+20*0.75)/22 = 0.772727
    // family (3*1+20*0.772727)/23 = 0.802372
    // species (2*1+20*0.802372)/22 = 0.820338
    let est = b.skill_share("甲", "A").expect("甲.A");
    assert_eq!(est.level, PriorLevel::Species);
    assert!((est.value - 0.820_337_8).abs() < 1e-6, "{est:?}");

    // 丙无自身样本 → 全局层 3/4（甲×2 + 乙×1，共 4 条有效技能观测）
    let est = b.skill_share("丙", "A").expect("丙.A 走全局");
    assert_eq!(est.level, PriorLevel::Global);
    assert!((est.value - 0.75).abs() < 1e-9, "{est:?}");

    // 乙自身 1 条 → 仍是先验主导，但已进入物种层（层级 = 最细参与层，不按阈值）
    let est = b.skill_share("乙", "A").expect("乙.A");
    assert_eq!(est.level, PriorLevel::Species);
    assert!((est.value - 0.802_82).abs() < 1e-4, "{est:?}");

    // 组建：乙自身 1 条 < 2 → 与同族混合，至少保留自身与家族两条
    let builds = b.builds_for("乙");
    assert!(builds.len() >= 2, "{builds:?}");
    assert!(builds.iter().any(|b| b.skills.contains(&"E".to_string())));

    // 使用率回退：丙无使用 → 1/物种数
    assert!((b.usage_weight("丙") - 0.25).abs() < 1e-9);
}

#[test]
fn exported_bundle_materializes_legacy_consumer() {
    let Some(db) = bundle().map(|b| b.to_build_prior_db()) else { return; }; // 缺夹具显式跳过
    assert!((db.skill_share_for("丙", "A").unwrap() - 0.75).abs() < 1e-9);
    assert!(db.skill_prior_for("乙").is_some());
    assert!(db.skill_prior_for("丙").is_some(), "丙应继承全局组建");
}
