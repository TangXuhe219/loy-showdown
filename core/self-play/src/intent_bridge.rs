//! 假设生成器 × 胜路求解器接线（ADR-138 P0 最后一件）。
//!
//! 实际实现效果（P0）：
//! - **反向跑求解器**：`kill_graph::suggest_lead` 视角对调（敌方 = team0 剧本方，
//!   我方 = team1）→ `LeadSuggestion`（首发槽 + 阵亡换人序 + 评估胜率/Δ）；
//! - 结果转为每模板 `PlanSeed`（实例化字段注入 `Hypothesis.instantiation`）；
//! - **P0 评分口径**：`score = 1 + max(Δ, 0)`（剧本净贡献；各模板共享同一 order，
//!   模板间差异仍由 γ 先验承担）；**P1 增量（DBT-ML-008，已落地）** = 模板可执行性
//!   先验：按敌方队伍/首发技能池对模板目标桶的覆盖度给每模板不同的 `w0` 因子
//!   （确定性、无额外对局模拟；不是强度闸）；
//! - 本模块不碰 IO：team/pool 由调用方构造（DB/快照）。

use battle_ai::perception::intent::{
    default_sequences, executability_factor, generate_with_plans, template_candidates,
    template_target_weights, ActionBucket, GenerationReport, GeneratorConfig, PlanSeed,
    SkillBucketTable, TemplateKind, TemplateVariant, BUCKET_COUNT,
};
use battle_core::models::battle_skill_spec::BattleSkillSpec;
use std::collections::HashMap;

use crate::kill_graph::{suggest_lead, EnginePlanConfig, LeadSuggestion};
use crate::sampler::SourcedSide;

fn pet_bucket_mask(pet: &boundary_common::snapshot::SnapPet, table: &SkillBucketTable) -> [bool; BUCKET_COUNT] {
    let mut m = [false; BUCKET_COUNT];
    for s in &pet.skills {
        m[table.resolve("", None, Some(&s.name)).index()] = true;
    }
    m
}

/// 模板可执行性因子 ∈ [0.25, 1.0]：目标桶被**队伍**覆盖（50%）+ 被**首发**覆盖（50%）。
///
/// 这是“对手这套阵容能不能跑该剧本”的确定性先验，不是强度评估；不改变 `LeadSuggestion`
/// 的首发/换人序（实例化仍共享 solver order）。DBT-ML-008 的 P1 形态。
pub fn template_executability(
    enemy: &SourcedSide,
    lead_slot: usize,
    t: TemplateKind,
    v: TemplateVariant,
) -> f64 {
    let target = template_target_weights(t, v);
    let table = SkillBucketTable::embedded();
    let mut team = [false; BUCKET_COUNT];
    for pet in &enemy.side.pets {
        let m = pet_bucket_mask(pet, &table);
        for i in 0..BUCKET_COUNT {
            team[i] |= m[i];
        }
    }
    let lead = enemy
        .side
        .pets
        .get(lead_slot)
        .map(|p| pet_bucket_mask(p, &table))
        .unwrap_or([false; BUCKET_COUNT]);
    executability_factor(&target, &team, &lead)
}

/// 求解器计划 → 每模板种子（**P1 评分**：可执行性因子 × 求解器净贡献）。
pub fn seeds_from_lead_suggestion_scored(
    ls: &LeadSuggestion,
    enemy: &SourcedSide,
) -> Vec<PlanSeed> {
    let base = 1.0 + ls.delta.max(0.0);
    let switch_order: Vec<usize> = ls.best_order.iter().skip(1).copied().collect();
    template_candidates()
        .into_iter()
        .map(|(template, variant)| PlanSeed {
            template,
            variant,
            lead_slot: Some(ls.lead_slot),
            switch_order: switch_order.clone(),
            score: base * template_executability(enemy, ls.lead_slot, template, variant),
        })
        .collect()
}

/// 求解器计划 → 每模板种子（实例化共享同一 order；评分因子统一——P0 基线，保留对照）。
pub fn seeds_from_lead_suggestion(ls: &LeadSuggestion) -> Vec<PlanSeed> {
    let score = 1.0 + ls.delta.max(0.0);
    let switch_order: Vec<usize> = ls.best_order.iter().skip(1).copied().collect();
    template_candidates()
        .into_iter()
        .map(|(template, variant)| PlanSeed {
            template,
            variant,
            lead_slot: Some(ls.lead_slot),
            switch_order: switch_order.clone(),
            score,
        })
        .collect()
}

/// 反向跑求解器并生成假设集（默认 = **均分先验基线**；scored 变体见下）。
///
/// DBT-ML-008 引擎实测（2026-10-17）：可执行性先验对层② TPR 近中性（0.362→0.362、
/// 前缀 2 批 0.738→0.738），层④前缀略降（0.550→0.500）——**未证明收益，默认不启用**；
/// 保留 [generate_from_solver_scored] 作实验入口，待更大样本/更优评分再评估。
pub fn generate_from_solver(
    enemy: &SourcedSide,
    own: &SourcedSide,
    global_skill_pool: &HashMap<String, BattleSkillSpec>,
    plan_cfg: &EnginePlanConfig,
    gen_cfg: GeneratorConfig,
) -> (GenerationReport, LeadSuggestion) {
    let ls = suggest_lead(enemy, own, global_skill_pool, plan_cfg);
    let seeds = seeds_from_lead_suggestion(&ls);
    (generate_with_plans(gen_cfg, &seeds), ls)
}

/// 同上，但用**模板可执行性先验**评分（DBT-ML-008 实验入口，默认不启用）。
pub fn generate_from_solver_scored(
    enemy: &SourcedSide,
    own: &SourcedSide,
    global_skill_pool: &HashMap<String, BattleSkillSpec>,
    plan_cfg: &EnginePlanConfig,
    gen_cfg: GeneratorConfig,
) -> (GenerationReport, LeadSuggestion) {
    let ls = suggest_lead(enemy, own, global_skill_pool, plan_cfg);
    let seeds = seeds_from_lead_suggestion_scored(&ls, enemy);
    (generate_with_plans(gen_cfg, &seeds), ls)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn suggestion(delta: f64) -> LeadSuggestion {
        LeadSuggestion {
            best_order: vec![4, 0, 2, 1, 3, 5],
            lead_slot: 4,
            best_win_rate: 0.62,
            slot_win_rate: 0.40,
            delta,
            sweep_turns: 12,
            elapsed_ms: 516,
        }
    }

    fn enemy_with(skills: &[&str]) -> SourcedSide {
        let skills_json: Vec<String> = skills
            .iter()
            .map(|n| format!(r#"{{"name":"{n}","power":0,"type":"","category":""}}"#))
            .collect();
        let raw = format!(
            r#"{{"pets":[{{"name":"lead","skills":[{}]}}]}}"#,
            skills_json.join(",")
        );
        let side: boundary_common::snapshot::SnapSide =
            serde_json::from_str(&raw).expect("合成 SnapSide 非法");
        SourcedSide {
            side,
            source: crate::sampler::TeamSource::Random,
            slot_pools: Vec::new(),
            label: None,
            targets: None,
        }
    }

    #[test]
    fn target_weights_exclude_action_level_buckets() {
        let w = template_target_weights(TemplateKind::T3, TemplateVariant::Default);
        assert_eq!(w[ActionBucket::SwitchPet.index()], 0.0, "A9 不入目标桶");
        assert_eq!(w[ActionBucket::Refill.index()], 0.0, "A11 不入目标桶");
        assert!((w.iter().sum::<f64>() - 1.0).abs() < 1e-12);
    }

    #[test]
    fn executability_prefers_templates_covered_by_team() {
        // 首发只有 A4 展开技能：T2（Φ2 目标 A4/A5/A1）应高于 T7（A8/A3）
        let enemy = enemy_with(&["过山车"]);
        let t2 = template_executability(&enemy, 0, TemplateKind::T2, TemplateVariant::A);
        let t7 = template_executability(&enemy, 0, TemplateKind::T7, TemplateVariant::Default);
        assert!(t2 > t7, "T2={t2} 应高于 T7={t7}");

        let seeds = seeds_from_lead_suggestion_scored(&suggestion(0.2), &enemy);
        assert_eq!(seeds.len(), 8);
        let s2 = seeds
            .iter()
            .find(|s| s.template == TemplateKind::T2 && s.variant == TemplateVariant::A)
            .unwrap()
            .score;
        let s7 = seeds
            .iter()
            .find(|s| s.template == TemplateKind::T7)
            .unwrap()
            .score;
        assert!(s2 > s7, "逐模板评分应分化：T2={s2} T7={s7}");
        for s in &seeds {
            assert_eq!(s.lead_slot, Some(4), "实例化仍共享 solver 首发");
        }
    }

    #[test]
    fn scored_seeds_differentiate_generator_prior() {
        let enemy = enemy_with(&["过山车"]);
        let seeds = seeds_from_lead_suggestion_scored(&suggestion(0.2), &enemy);
        let report = generate_with_plans(GeneratorConfig::default(), &seeds);
        let w = |t, v| {
            report
                .hypotheses
                .iter()
                .find(|h| h.template == t && h.variant == v)
                .map(|h| h.w0)
        };
        let t2a = w(TemplateKind::T2, TemplateVariant::A).expect("T2a 在候选集");
        let t7 = w(TemplateKind::T7, TemplateVariant::Default).expect("T7 在候选集");
        assert!(t2a > t7, "可执行性先验应使 T2a w0({t2a}) > T7 w0({t7})");
    }

    #[test]
    fn seeds_cover_all_templates_with_shared_instantiation() {
        let seeds = seeds_from_lead_suggestion(&suggestion(0.2));
        assert_eq!(seeds.len(), 8, "七类 + T2 两子型 = 8 个纯模板候选");
        for s in &seeds {
            assert_eq!(s.lead_slot, Some(4));
            assert_eq!(s.switch_order, vec![0, 2, 1, 3, 5], "best_order[1..] 为换人序");
            assert!((s.score - 1.2).abs() < 1e-12, "score = 1 + max(Δ,0)");
        }
    }

    #[test]
    fn negative_delta_does_not_discount_below_prior() {
        let seeds = seeds_from_lead_suggestion(&suggestion(-0.3));
        assert!((seeds[0].score - 1.0).abs() < 1e-12);
    }

    #[test]
    fn generator_receives_seeds_end_to_end() {
        let seeds = seeds_from_lead_suggestion(&suggestion(0.5));
        let report = generate_with_plans(GeneratorConfig::default(), &seeds);
        let t1 = report
            .hypotheses
            .iter()
            .find(|h| h.template == battle_ai::perception::intent::TemplateKind::T1)
            .expect("T1 假设");
        assert_eq!(t1.instantiation.lead_slot, Some(4));
        assert!(t1.instantiation.solver_score.unwrap() > 1.0);
        assert!(report.hypotheses.len() <= 20);
    }
}
