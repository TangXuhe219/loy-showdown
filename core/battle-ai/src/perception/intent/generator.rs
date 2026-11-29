//! 假设生成器 v0（规划稿 v1.5 §2.2）：模板目录 → 实例假设集（含复合候选）。
//!
//! 实际实现效果（P0 结构件）：
//! - 纯模板：七类 ×（T2 两子型）入候选，先验 = γ^{#transitions}（纯模板 = γ^0 = 1）；
//! - 复合候选：跨模板 2 段序列（A→B），先验 = γ^1 × base；**配额 ≤1/3**（砍定值）；
//! - 截断：实例数上限 N（默认 20），按先验降序；`max_hypotheses` 触发时报告 `degraded`；
//! - **求解器接线为下一增量**（反向跑 kill_graph 产 instantiation/评分；本 v0 只固化
//!   结构：候选集 / 复合构造 / γ 先验 / 配额 / 截断——结构不变，仅换评分源）。
//!
//! 配置项：`gamma`（砍定 0.8 占位）、`max_hypotheses`（20）、`composite_quota`（1/3）。

use super::belief::{Hypothesis, HypothesisInstantiation};
use super::bucket::{ActionBucket, BUCKET_COUNT};
use super::primitive::{
    default_sequences, PhasePrimitive, PhaseSegment, TemplateKind, TemplateVariant,
};

/// 模板目标桶权重（DBT-ML-008 可执行性先验）：默认序列各阶段 `preference_weights`
/// 累加，剔除动作级/兜底桶（A9 换人 / A10 其他 / A11 聚能）后归一。
pub fn template_target_weights(t: TemplateKind, v: TemplateVariant) -> [f64; BUCKET_COUNT] {
    let seqs = default_sequences(t);
    let seq = if t == TemplateKind::T2 && v == TemplateVariant::B { seqs[1] } else { seqs[0] };
    let mut w = [0.0f64; BUCKET_COUNT];
    for p in seq {
        let pw = p.preference_weights();
        for i in 0..BUCKET_COUNT {
            w[i] += pw[i];
        }
    }
    w[ActionBucket::SwitchPet.index()] = 0.0;
    w[ActionBucket::Other.index()] = 0.0;
    w[ActionBucket::Refill.index()] = 0.0;
    let sum: f64 = w.iter().sum();
    if sum > 0.0 {
        for x in w.iter_mut() {
            *x /= sum;
        }
    }
    w
}

/// 可执行性因子 ∈ [0.25, 1.0]：目标桶被队伍覆盖 50% + 首发覆盖 50%。
///
/// 这是“这套阵容能不能跑该剧本”的确定性先验（不是强度评估）；调用方负责构造
/// team/lead 的桶掩码（技能名→桶），本函数保持纯逻辑、可单测。
pub fn executability_factor(
    target: &[f64; BUCKET_COUNT],
    team: &[bool; BUCKET_COUNT],
    lead: &[bool; BUCKET_COUNT],
) -> f64 {
    let coverage: f64 = (0..BUCKET_COUNT)
        .map(|i| target[i] * if team[i] { 1.0 } else { 0.0 })
        .sum();
    let lead_cov: f64 = (0..BUCKET_COUNT)
        .map(|i| target[i] * if lead[i] { 1.0 } else { 0.0 })
        .sum();
    0.25 + 0.75 * (0.5 * coverage + 0.5 * lead_cov)
}

/// 求解器计划种子（self-play 适配器产物：模板受限剧本的实例化 + 评分）。
#[derive(Debug, Clone, PartialEq)]
pub struct PlanSeed {
    pub template: TemplateKind,
    pub variant: TemplateVariant,
    pub lead_slot: Option<usize>,
    pub switch_order: Vec<usize>,
    /// 评分因子（>0；生成器 w0 = γ^{#transitions} × score）。
    pub score: f64,
}

/// 生成结果（含降级标记——超预算时 `degraded=true`）。
#[derive(Debug, Clone)]
pub struct GenerationReport {
    pub hypotheses: Vec<Hypothesis>,
    pub composites: usize,
    pub degraded: bool,
    pub gamma: f64,
}

/// 生成器配置（砍定默认：γ=0.8 / 20 实例 / 复合配额 1/3）。
#[derive(Debug, Clone, Copy)]
pub struct GeneratorConfig {
    pub gamma: f64,
    pub max_hypotheses: usize,
    pub composite_quota_ratio: f64,
}

impl Default for GeneratorConfig {
    fn default() -> Self {
        Self { gamma: 0.8, max_hypotheses: 20, composite_quota_ratio: 1.0 / 3.0 }
    }
}

/// 纯模板候选：T1~T7（T2 两子型 A/B）。公开供 self-play 适配器构造计划种子。
pub fn template_candidates() -> Vec<(TemplateKind, TemplateVariant)> {
    let mut out = Vec::new();
    for t in TemplateKind::ALL {
        if t == TemplateKind::T2 {
            out.push((t, TemplateVariant::A));
            out.push((t, TemplateVariant::B));
        } else {
            out.push((t, TemplateVariant::Default));
        }
    }
    out
}

/// 复合候选构造（**A 全序列 + B 全序列**，返回第二段起点下标）。
///
/// 顺序 = **轮转偏移抽样**（offset d=1..7，每轮取 (T_k → T_{k+d})）——配额内
/// 优先覆盖**不同模板**的切换，而非集中在 T1 出发的对（旧顺序的覆盖缺陷）。
/// 切换前走 A 的阶段序列、切换后走 B——`switch_at_segment` 供相位推进使用。
fn composite_candidates() -> Vec<(TemplateKind, TemplateKind, Vec<PhaseSegment>, usize)> {
    let mut out = Vec::new();
    for d in 1..TemplateKind::ALL.len() {
        for a in TemplateKind::ALL {
            let b = TemplateKind::ALL[(a.index() + d) % TemplateKind::ALL.len()];
            let mut segs = Vec::new();
            for p in default_sequences(a)[0] {
                segs.push(PhaseSegment { source: a, phase: *p });
            }
            let boundary = segs.len();
            for p in default_sequences(b)[0] {
                segs.push(PhaseSegment { source: b, phase: *p });
            }
            out.push((a, b, segs, boundary));
        }
    }
    out
}

/// 生成假设集（无求解器种子 = 纯先验；等价 `generate_with_plans(config, &[])`）。
pub fn generate(config: GeneratorConfig) -> GenerationReport {
    generate_with_plans(config, &[])
}

/// 生成假设集（纯模板 + 复合，γ 先验 + 配额 + 截断；**注入求解器计划种子**）。
///
/// 种子按 (template, variant) 匹配：w0 = γ^{#transitions} × score；实例化字段
/// （首发/换人序/评分）随假设携带。无种子的模板保持纯先验。
pub fn generate_with_plans(config: GeneratorConfig, seeds: &[PlanSeed]) -> GenerationReport {
    let gamma = config.gamma.clamp(0.0, 1.0);
    let mut items: Vec<(f64, Hypothesis)> = Vec::new();
    let mut next_id = 1u32;

    for (t, v) in template_candidates() {
        let mut w0 = 1.0; // γ^0
        let mut inst = HypothesisInstantiation::default();
        if let Some(seed) = seeds.iter().find(|s| s.template == t && s.variant == v) {
            if seed.score > 0.0 && seed.score.is_finite() {
                w0 *= seed.score;
            }
            inst = HypothesisInstantiation {
                lead_slot: seed.lead_slot,
                switch_order: seed.switch_order.clone(),
                solver_score: Some(seed.score),
                switch_after: None,
                switch_at_segment: None,
            };
        }
        items.push((w0, Hypothesis::from_template(next_id, t, v, w0).with_instantiation(inst)));
        next_id += 1;
    }

    // 复合候选：配额内枚举「模板对 × 切换点 t」多档候选（W-6-②：t 覆盖多个切换点）
    let quota = (config.max_hypotheses as f64 * config.composite_quota_ratio).floor() as usize;
    const SWITCH_POINTS: [u32; 2] = [2, 4];
    let mut emitted = 0usize;
    'outer: for (a, b, segs, boundary) in composite_candidates() {
        for t in SWITCH_POINTS {
            if emitted >= quota.max(1) {
                break 'outer;
            }
            let w0 = gamma; // γ^1（1 次切换）
            let inst = HypothesisInstantiation {
                switch_after: Some(t),
                switch_at_segment: Some(boundary),
                ..Default::default()
            };
            items.push((
                w0,
                Hypothesis::new(next_id, a, TemplateVariant::Default, segs.clone(), w0)
                    .with_instantiation(inst),
            ));
            next_id += 1;
            emitted += 1;
        }
    }

    // 归一化先验后按权重降序截断（γ 越小复合越先被截）
    items.sort_by(|x, y| y.0.partial_cmp(&x.0).unwrap_or(std::cmp::Ordering::Equal));
    let degraded = items.len() > config.max_hypotheses;
    items.truncate(config.max_hypotheses);
    let total: f64 = items.iter().map(|(w, _)| w).sum();
    if total > 0.0 {
        for (w, h) in items.iter_mut() {
            h.w0 = *w / total;
            h.w = h.w0;
        }
    }
    let composites = items.iter().filter(|(_, h)| {
        h.phase_seq.first().map(|s| s.source) != h.phase_seq.last().map(|s| s.source)
    }).count();

    GenerationReport {
        hypotheses: items.into_iter().map(|(_, h)| h).collect(),
        composites,
        degraded,
        gamma,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_generation_respects_budget_and_quota() {
        let r = generate(GeneratorConfig::default());
        assert!(r.hypotheses.len() <= 20);
        assert!(!r.degraded, "默认配置应容纳全部候选（8 纯 + 6 复合）");
        assert!(r.composites >= 1);
        let sum: f64 = r.hypotheses.iter().map(|h| h.w0).sum();
        assert!((sum - 1.0).abs() < 1e-12, "先验必须归一");
        assert!(r.hypotheses.iter().all(|h| h.w > 0.0));
    }

    #[test]
    fn small_gamma_downweights_composites_and_marks_degraded() {
        let cfg = GeneratorConfig { gamma: 0.5, max_hypotheses: 8, composite_quota_ratio: 1.0 / 3.0 };
        let r = generate(cfg);
        assert!(r.degraded, "8 实例上限 < 候选总数 ⇒ degraded");
        assert_eq!(r.hypotheses.len(), 8);
        // γ=0.5 时复合（w0=0.5）应全部被纯模板（w0=1）挤出
        assert_eq!(r.composites, 0, "γ 小 ⇒ 复合候选先被截断");
    }

    #[test]
    fn plan_seeds_attach_instantiation_and_reweight() {
        let seeds = vec![PlanSeed {
            template: TemplateKind::T1,
            variant: TemplateVariant::Default,
            lead_slot: Some(4),
            switch_order: vec![0, 2],
            score: 2.0,
        }];
        let r = generate_with_plans(GeneratorConfig::default(), &seeds);
        let t1 = r
            .hypotheses
            .iter()
            .find(|h| h.template == TemplateKind::T1 && h.variant == TemplateVariant::Default)
            .expect("T1 假设存在");
        assert_eq!(t1.instantiation.lead_slot, Some(4));
        assert_eq!(t1.instantiation.switch_order, vec![0, 2]);
        assert_eq!(t1.instantiation.solver_score, Some(2.0));
        // 评分因子 2× ⇒ T1 先验为同类无种子模板（1×）的 2 倍（归一前）
        let t3 = r
            .hypotheses
            .iter()
            .find(|h| h.template == TemplateKind::T3)
            .expect("T3 假设存在");
        assert!((t1.w0 / t3.w0 - 2.0).abs() < 1e-9, "score 应线性加权先验");
        assert_eq!(t3.instantiation, HypothesisInstantiation::default(), "无种子=纯先验");
    }

    #[test]
    fn composites_carry_multiple_switch_points() {
        let r = generate(GeneratorConfig::default());
        let ts: Vec<u32> = r
            .hypotheses
            .iter()
            .filter_map(|h| h.instantiation.switch_after)
            .collect();
        assert!(!ts.is_empty(), "复合候选须带切换点 t");
        assert!(ts.contains(&2) && ts.contains(&4), "至少覆盖两档切换点（W-6-②）");
        assert_eq!(r.composites, ts.len(), "带 t 的均为复合假设");
    }

    #[test]
    fn every_hypothesis_contains_harvest_except_pure_t1() {
        let r = generate(GeneratorConfig::default());
        for h in &r.hypotheses {
            assert!(!h.phase_seq.is_empty());
            let has_harvest = h.phase_seq.iter().any(|s| s.phase == PhasePrimitive::Harvest);
            let pure_t1 = h.phase_seq.iter().all(|s| s.source == TemplateKind::T1);
            assert!(
                has_harvest || pure_t1,
                "v2：除纯 T1 假设外，每条假设须包含一次 Φ8 收割"
            );
        }
    }
}
