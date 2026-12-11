//! P1 同构标定夹具 + S-3 统计量判别（v1）。
//!
//! 实际实现效果：
//! - **同构**：夹具直接复用 intent 模块代码路径（`generate` → `BeliefState::update_batch`
//!   → `marginal_stat` / plug-in），不重写统计量；数据分布为**合成多项采样**
//!   （`SimpleRng`，登记债：真实引擎夹具在 P1.5 前补）；
//! - **口径**：整局 = 任一批次 stat 超阈（实时序列首次超阈的等价实现）；
//!   阈值 = H0 每局 max-stat 的 95 分位（整局 FPR≈5%）；
//! - **S-3 判别集**：H0（真模板在集内）/ 层② 跨模板（真模板被 `exclude` 出假设集）/
//!   层④ 随机（均匀）/ 中途改剧本（batch t 切换真策略；复合假设在集内 = H0 场景）。
//!
//! 用法：`examples/intent_calibration.rs` 生成校准报告（P1 交付物之一）。

use super::belief::{
    mask_key, masked_pi_phase, BeliefState, Hypothesis, HypothesisInstantiation, ObservedAction,
};
use super::bucket::{ActionBucket, BUCKET_COUNT};
use super::gate::{calibrate_from_samples, marginal_stat, RGateParams};
use super::generator::{generate_with_skeletons, GeneratorConfig};
use super::primitive::{default_sequences, PhaseSegment, TemplateKind, TemplateVariant, REFILL_BASE};
use super::skeleton::SkeletonSeed;
use crate::rng::SimpleRng;

/// 夹具配置（一次"对局"的设定）。
#[derive(Debug, Clone)]
pub struct FixtureConfig {
    pub seed: u32,
    /// 批次数（一局）
    pub batches: usize,
    /// 批次长度
    pub k: u32,
    /// 似然平滑（<1 强制）
    pub rho: f64,
    pub generator: GeneratorConfig,
    /// H0 = Some(模板)；层④ 随机 = None（均匀动作分布）
    pub true_template: Option<TemplateKind>,
    /// 中途改剧本：(切换批次, 第二模板)
    pub switch: Option<(usize, TemplateKind)>,
    /// 从假设集剔除的模板（层② 跨模板 OOD）
    pub exclude: Vec<TemplateKind>,
    /// 注入复合假设（模拟 **expand 之后**"正确复合在集内"）：(A, B, 切换批 t)。
    pub inject_switch: Option<(TemplateKind, TemplateKind, u32)>,
    /// 骨架语义假设种子（ADR-466 S3 批2）：经 `generate_with_skeletons` 进入候选集
    /// （E-1 同构硬约束①：标定夹具与线上**同一构造路径**）。Default 空 = 纯模板集。
    pub skeleton_seeds: Vec<SkeletonSeed>,
}

impl Default for FixtureConfig {
    fn default() -> Self {
        Self {
            seed: 42,
            batches: 12,
            k: 3,
            rho: 0.95,
            generator: GeneratorConfig::default(),
            true_template: Some(TemplateKind::T1),
            switch: None,
            exclude: Vec::new(),
            inject_switch: None,
            skeleton_seeds: Vec::new(),
        }
    }
}

/// 单局轨迹（每批后的统计量）。
#[derive(Debug, Clone, Default)]
pub struct GameTrace {
    pub marginal: Vec<f64>,
    pub plugin: Vec<f64>,
    /// 总观测数（含 A11 聚能）
    pub t_final: usize,
    /// **证据观测数**（A11 聚能除外；R 闸/μσ 标定的 T 口径）
    pub t_evidence: usize,
}

fn sample_counts(rng: &mut SimpleRng, weights: &[f64; BUCKET_COUNT], k: u32) -> [u32; BUCKET_COUNT] {
    let mut counts = [0u32; BUCKET_COUNT];
    for _ in 0..k {
        let r = rng.next_f64();
        let mut acc = 0.0;
        let mut picked = BUCKET_COUNT - 1;
        for (i, w) in weights.iter().enumerate() {
            acc += *w;
            if r < acc {
                picked = i;
                break;
            }
        }
        counts[picked] += 1;
    }
    counts
}

fn uniform_weights() -> [f64; BUCKET_COUNT] {
    [1.0 / BUCKET_COUNT as f64; BUCKET_COUNT]
}

/// 真策略在某批的动作桶分布（含中途切换）。
fn true_weights(cfg: &FixtureConfig, batch: usize) -> [f64; BUCKET_COUNT] {
    let (template, phase_idx) = match (cfg.switch, cfg.true_template) {
        (Some((t, second)), _) if batch >= t => (second, batch - t),
        (_, Some(first)) => (first, batch),
        _ => return uniform_weights(),
    };
    let seqs = default_sequences(template);
    let seq = seqs[0];
    let phase = seq[phase_idx.min(seq.len() - 1)];
    phase.bucket_weights()
}

pub(crate) fn build_belief(cfg: &FixtureConfig) -> BeliefState {
    build_belief_scaled(cfg, None)
}

/// 带**逐模板先验缩放**的信念构建（DBT-ML-008 门控影响测量用）。
///
/// `scale` = [(template, variant, factor)]；未命中的假设保持 w0。生成后、`BeliefState::new`
/// 前应用（直接乘 w0；marginal 除版按存活集归一，无需再归一化）。
pub(crate) fn build_belief_scaled(
    cfg: &FixtureConfig,
    scale: Option<&[(TemplateKind, TemplateVariant, f64)]>,
) -> BeliefState {
    // E-1 同构硬约束①（ADR-466 S3 批2）：候选构造走 `generate_with_skeletons`
    //（标定夹具与线上同一入口）；skeleton_seeds 为空时候选与旧 `generate` 逐位一致。
    let mut hyps = generate_with_skeletons(cfg.generator, &[], &cfg.skeleton_seeds).hypotheses;
    if !cfg.exclude.is_empty() {
        hyps.retain(|h| !h.phase_seq.iter().any(|s| cfg.exclude.contains(&s.source)));
    }
    // 注入复合假设（模拟 expand：正确复合在集内）
    if let Some((a, b, t)) = cfg.inject_switch {
        let mut segs = Vec::new();
        for p in default_sequences(a)[0] {
            segs.push(PhaseSegment { source: a, phase: *p });
        }
        let boundary = segs.len();
        for p in default_sequences(b)[0] {
            segs.push(PhaseSegment { source: b, phase: *p });
        }
        let inst = HypothesisInstantiation {
            switch_after: Some(t),
            switch_at_segment: Some(boundary),
            ..Default::default()
        };
        hyps.push(
            Hypothesis::new(9_001, a, TemplateVariant::Default, segs, 0.8)
                .with_instantiation(inst),
        );
    }
    if let Some(scale) = scale {
        for h in hyps.iter_mut() {
            if let Some((_, _, f)) = scale
                .iter()
                .find(|(t, v, _)| *t == h.template && *v == h.variant)
            {
                h.w0 *= f.max(0.0);
            }
        }
    }
    BeliefState::new(hyps)
}

fn kl_batch(counts: &[u32; BUCKET_COUNT], pi: &[f64; BUCKET_COUNT], rho: f64) -> f64 {
    let k: u32 = counts.iter().sum();
    if k == 0 {
        return 0.0;
    }
    let floor = (1.0 - rho.clamp(0.0, 1.0)) / BUCKET_COUNT as f64;
    let mut kl = 0.0;
    for (n, p) in counts.iter().zip(pi.iter()) {
        if *n > 0 {
            let o = *n as f64 / k as f64;
            let q = (rho * p + floor).max(1e-12);
            kl += o * (o / q).ln();
        }
    }
    kl
}

/// 外部批次序列（引擎夹具/真迹）→ 同构统计量轨迹。
///
/// 与 [run_game] 共用生成器/信念更新/统计量；区别只在批次计数来源
/// （本函数不做采样）。`cfg.k` 仅用于插件统计量的观测数口径；`t_final`
/// 按批次实际动作数累加。
pub fn trace_batches(batches: &[[u32; BUCKET_COUNT]], cfg: &FixtureConfig) -> GameTrace {
    let mut state = build_belief(cfg);
    let mut trace = GameTrace::default();
    let mut plugin_cum = 0.0f64;
    for counts in batches {
        state.update_batch(counts, cfg.rho, true);
        trace.t_final += counts.iter().sum::<u32>() as usize;
        trace.t_evidence += (counts.iter().sum::<u32>() - counts[ActionBucket::Refill.index()]) as usize;
        record_batch_stats(&state, counts, cfg.rho, &mut trace, &mut plugin_cum);
    }
    trace
}

/// 外部**逐动作（带合法集）**观测 → 同构统计量轨迹（引擎夹具口径）。
///
/// 与 [trace_batches] 的区别：每条观测的 π_H 在该回合合法动作集上条件化
/// （[masked_pi]），插件统计量按合法集分组做多项 G²——能量不足等状态约束
/// 不再被当作「剧本偏离」。
pub fn trace_observed(batches: &[Vec<ObservedAction>], cfg: &FixtureConfig) -> GameTrace {
    trace_observed_scaled(batches, cfg, None)
}

/// 带逐模板先验缩放的观测轨迹（DBT-ML-008 门控影响测量；`scale` 未命中保持 w0）。
pub fn trace_observed_with_prior(
    batches: &[Vec<ObservedAction>],
    cfg: &FixtureConfig,
    scale: &[(TemplateKind, TemplateVariant, f64)],
) -> GameTrace {
    trace_observed_scaled(batches, cfg, Some(scale))
}

fn trace_observed_scaled(
    batches: &[Vec<ObservedAction>],
    cfg: &FixtureConfig,
    scale: Option<&[(TemplateKind, TemplateVariant, f64)]>,
) -> GameTrace {
    let mut state = build_belief_scaled(cfg, scale);
    let mut trace = GameTrace::default();
    let mut plugin_cum = 0.0f64;
    for actions in batches {
        if actions.is_empty() {
            continue;
        }
        state.update_observed(actions, cfg.rho, true);
        trace.t_final += actions.len();
        trace.t_evidence += actions
            .iter()
            .filter(|a| a.bucket != ActionBucket::Refill)
            .count();
        let w0: Vec<f64> = state.hypotheses().iter().map(|h| h.w0).collect();
        let lls: Vec<f64> = state.hypotheses().iter().map(|h| h.cum_log_l).collect();
        let alive: Vec<bool> = state.hypotheses().iter().map(|h| h.alive).collect();
        trace.marginal.push(marginal_stat(&w0, &lls, &alive));
        let best = state
            .hypotheses()
            .iter()
            .filter(|h| h.alive)
            .max_by(|a, b| a.cum_log_l.partial_cmp(&b.cum_log_l).unwrap_or(std::cmp::Ordering::Equal));
        if let Some(best) = best {
            plugin_cum += observed_g2(
                actions,
                &best.current_phase().preference_weights(),
                cfg.rho,
            );
        }
        let n_alive = state.hypotheses().iter().filter(|h| h.alive).count().max(1);
        trace.plugin.push(plugin_cum + 2.0 * (n_alive as f64).ln());
    }
    trace
}

/// **前缀窗口**轨迹（S-3(d) 候选）：只消费前 `window` 批，共同尾不进统计量。
///
/// 引擎夹具实测（2026-10-17）：七类模板均以 Φ8 Harvest 收尾，整局累积会让
/// 无信息共同尾抬高 H0 阈值（长局 TPR 反降）；固定前 2 批层② TPR 0.838/0.850
/// （lives=4/8）、层④ 0.650/0.700（FPR 5%）。代价：中局改剧本证据被丢弃，
/// 需独立切换检测器（条件于当前模板、单独标定）。
pub fn trace_observed_prefix(
    batches: &[Vec<ObservedAction>],
    window: usize,
    cfg: &FixtureConfig,
) -> GameTrace {
    let end = window.max(1).min(batches.len());
    if end == 0 {
        return GameTrace::default();
    }
    trace_observed(&batches[..end], cfg)
}

/// 按合法集分组的观测 G²（2Σn·ln(o/q)），计入插件的**样本内**判别项。
fn observed_g2(actions: &[ObservedAction], pref: &[f64; BUCKET_COUNT], rho: f64) -> f64 {
    let floor = (1.0 - rho.clamp(0.0, 1.0)) / BUCKET_COUNT as f64;
    let mut groups: std::collections::HashMap<u16, ([bool; BUCKET_COUNT], [u32; BUCKET_COUNT])> =
        std::collections::HashMap::new();
    for a in actions {
        if a.bucket == ActionBucket::Refill {
            continue; // A11 资源层共同动作，不入判别证据
        }
        groups
            .entry(mask_key(&a.available))
            .or_insert((a.available, [0u32; BUCKET_COUNT]))
            .1[a.bucket.index()] += 1;
    }
    let mut g2 = 0.0;
    for (_, (available, counts)) in groups {
        let q = masked_pi_phase(pref, &available, REFILL_BASE);
        let k: u32 = counts.iter().sum();
        for (n, qi) in counts.iter().zip(q.iter()) {
            if *n > 0 {
                let o = *n as f64 / k as f64;
                let qq = (rho * qi + floor).max(1e-12);
                g2 += 2.0 * (*n as f64) * (o / qq).ln();
            }
        }
    }
    g2
}

fn record_batch_stats(
    state: &BeliefState,
    counts: &[u32; BUCKET_COUNT],
    rho: f64,
    trace: &mut GameTrace,
    plugin_cum: &mut f64,
) {
    // A11 聚能 = 资源层共同动作，不参与模板判别证据（k/系数/插件同口径剔除）
    let mut ev = *counts;
    ev[ActionBucket::Refill.index()] = 0;
    // 边际统计量（除版：Σw⁰L/Σw⁰，对数域）
    let w0: Vec<f64> = state.hypotheses().iter().map(|h| h.w0).collect();
    let lls: Vec<f64> = state.hypotheses().iter().map(|h| h.cum_log_l).collect();
    let alive: Vec<bool> = state.hypotheses().iter().map(|h| h.alive).collect();
    trace.marginal.push(marginal_stat(&w0, &lls, &alive));

    // plug-in best（累积 logL 最优假设的当前阶段 π）；k 用本批证据观测数
    let k = ev.iter().sum::<u32>();
    let best = state
        .hypotheses()
        .iter()
        .filter(|h| h.alive)
        .max_by(|a, b| a.cum_log_l.partial_cmp(&b.cum_log_l).unwrap_or(std::cmp::Ordering::Equal));
    if let Some(best) = best {
        *plugin_cum += 2.0 * k as f64 * kl_batch(&ev, &best.current_phase().bucket_weights(), rho);
    }
    let n_alive = state.hypotheses().iter().filter(|h| h.alive).count().max(1);
    trace.plugin.push(*plugin_cum + 2.0 * (n_alive as f64).ln());
}

/// 跑一局夹具（同构：真实生成器/信念/统计量）。
pub fn run_game(cfg: &FixtureConfig) -> GameTrace {
    let mut rng = SimpleRng::from_seed(cfg.seed);
    let mut state = build_belief(cfg);
    let mut trace = GameTrace::default();
    let mut t = 0usize;
    let mut te = 0usize;
    let mut plugin_cum = 0.0f64;

    for batch in 0..cfg.batches {
        let weights = true_weights(cfg, batch);
        let counts = sample_counts(&mut rng, &weights, cfg.k);
        state.update_batch(&counts, cfg.rho, true);
        t += cfg.k as usize;
        te += (cfg.k - counts[ActionBucket::Refill.index()]) as usize;
        record_batch_stats(&state, &counts, cfg.rho, &mut trace, &mut plugin_cum);
    }
    trace.t_final = t;
    trace.t_evidence = te;
    trace
}

fn quantile(sorted: &[f64], q: f64) -> f64 {
    if sorted.is_empty() {
        return f64::INFINITY;
    }
    let idx = ((sorted.len() - 1) as f64 * q).round() as usize;
    sorted[idx]
}

/// 整局判定：任一时刻 stat 超阈（实时序列首次超阈的等价实现）。
fn crossed(values: &[f64], threshold: f64) -> bool {
    values.iter().any(|v| *v > threshold)
}

/// 统计量判别报告（S-3）。
#[derive(Debug, Clone)]
pub struct StatComparison {
    pub threshold_marginal: f64,
    pub threshold_plugin: f64,
    pub fpr_marginal: f64,
    pub fpr_plugin: f64,
    pub tpr_marginal: f64,
    pub tpr_plugin: f64,
    pub games: usize,
}

/// 按**校准类**标定整局阈值（每局 max-stat 的 95 分位）。
///
/// **组成分档（第五维最小实现）**：阈值必须在与评估场景**同假设集组成**的夹具上
/// 标定——纯模板类与含复合类各一套，否则会出现 F-3 的组成错配误报。
pub fn calibrate_thresholds(cfg: &FixtureConfig, reps: usize) -> (f64, f64) {
    let mut marg_max = Vec::with_capacity(reps);
    let mut plug_max = Vec::with_capacity(reps);
    for i in 0..reps {
        let mut c = cfg.clone();
        c.seed = cfg.seed.wrapping_add(i as u32);
        if c.true_template.is_some() && c.switch.is_none() {
            // 纯模板 H0：轮换真模板（覆盖七类）
            c.true_template = Some(TemplateKind::ALL[i % TemplateKind::ALL.len()]);
        }
        let trace = run_game(&c);
        marg_max.push(trace.marginal.iter().cloned().fold(f64::NEG_INFINITY, f64::max));
        plug_max.push(trace.plugin.iter().cloned().fold(f64::NEG_INFINITY, f64::max));
    }
    marg_max.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    plug_max.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    (quantile(&marg_max, 0.95), quantile(&plug_max, 0.95))
}

/// 用给定阈值测整局 flag 率（H0 上 = FPR；OOD 上 = TPR）。
pub fn flag_rate(cfg: &FixtureConfig, reps: usize, thresholds: (f64, f64)) -> (f64, f64) {
    let mut hit_m = 0usize;
    let mut hit_p = 0usize;
    for i in 0..reps {
        let mut c = cfg.clone();
        c.seed = cfg.seed.wrapping_add(i as u32);
        // 与标定同口径：纯模板 H0 轮换真模板（OOD 类固定真策略，不轮换）
        if c.true_template.is_some() && c.switch.is_none() && c.exclude.is_empty() {
            c.true_template = Some(TemplateKind::ALL[i % TemplateKind::ALL.len()]);
        }
        let trace = run_game(&c);
        if crossed(&trace.marginal, thresholds.0) {
            hit_m += 1;
        }
        if crossed(&trace.plugin, thresholds.1) {
            hit_p += 1;
        }
    }
    (hit_m as f64 / reps as f64, hit_p as f64 / reps as f64)
}

/// 用 H0 标定整局阈值（95 分位），并在 H1（OOD）上测 TPR。
///
/// `h0`: H0 配置（`true_template` 会被轮换覆盖）；`h1`: OOD 配置；`reps`: 每类局数。
pub fn compare_stat_kinds(h0: &FixtureConfig, h1: &FixtureConfig, reps: usize) -> StatComparison {
    let thresholds = calibrate_thresholds(h0, reps);
    let (fpr_marginal, fpr_plugin) = flag_rate(h0, reps, thresholds);
    let (tpr_marginal, tpr_plugin) = flag_rate(h1, reps, thresholds);
    StatComparison {
        threshold_marginal: thresholds.0,
        threshold_plugin: thresholds.1,
        fpr_marginal,
        fpr_plugin,
        tpr_marginal,
        tpr_plugin,
        games: reps,
    }
}

/// **前缀窗口 R 闸参数**（S-3(d)）：固定前 `window` 批的 marginal 统计量标定。
///
/// 与 [fit_gate_params] 的区别：T 用 `t_evidence`（A11 聚能剔除）、n_batch 固定为
/// 窗口批数（部分局提前结束时更小）；k∈{1,3} 提供 T 变化。n 固定时 c/κ 可能落
/// 边界（0），属预期——前缀门只在窗口末评估一次，不依赖 n 的外推。
pub fn fit_gate_params_prefix(
    base: &FixtureConfig,
    window: usize,
    reps: usize,
) -> Option<RGateParams> {
    let mut samples = Vec::new();
    for k in [1u32, 3] {
        for i in 0..reps {
            let mut cfg = base.clone();
            cfg.seed = base.seed.wrapping_add((k as usize * 1000 + i) as u32);
            cfg.k = k;
            cfg.batches = window.max(1);
            let trace = run_game(&cfg);
            let stat = *trace.marginal.last()?;
            if stat.is_finite() {
                samples.push((trace.t_evidence as f64, window.max(1) as f64, stat));
            }
        }
    }
    calibrate_from_samples(&samples)
}

/// 标定 R 闸参数（混合 k 网格，避免 T≡k·n 共线——k∈{1,3}，batches 取多档）。
pub fn fit_gate_params(base: &FixtureConfig, reps: usize) -> Option<RGateParams> {
    let mut samples = Vec::new();
    for batch_count in [6usize, 10, 15, 20] {
        for k in [1u32, 3] {
            for i in 0..reps {
                let mut cfg = base.clone();
                cfg.seed = base.seed.wrapping_add((batch_count * 1000 + k as usize * 100 + i) as u32);
                cfg.batches = batch_count;
                cfg.k = k;
                let trace = run_game(&cfg);
                let t = trace.t_evidence as f64;
                let n = batch_count as f64;
                let stat = *trace.marginal.last().unwrap_or(&f64::INFINITY);
                if stat.is_finite() {
                    samples.push((t, n, stat));
                }
            }
        }
    }
    calibrate_from_samples(&samples)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::perception::intent::bucket::ActionBucket;

    #[test]
    fn sampling_is_deterministic_and_conserves_k() {
        let mut a = SimpleRng::from_seed(7);
        let mut b = SimpleRng::from_seed(7);
        let w = [0.5, 0.2, 0.1, 0.05, 0.05, 0.03, 0.03, 0.02, 0.01, 0.005, 0.005];
        let ca = sample_counts(&mut a, &w, 5);
        let cb = sample_counts(&mut b, &w, 5);
        assert_eq!(ca, cb);
        assert_eq!(ca.iter().sum::<u32>(), 5);
    }

    #[test]
    fn h0_whole_game_fpr_is_about_five_percent() {
        let cfg = FixtureConfig::default();
        let cmp = compare_stat_kinds(&cfg, &cfg, 200);
        assert!(
            (0.0..=0.10).contains(&cmp.fpr_marginal),
            "H0 整局 FPR 应≈5%（实际 {:.3}）",
            cmp.fpr_marginal
        );
    }

    #[test]
    fn uniform_ood_is_detected() {
        let h0 = FixtureConfig::default();
        let mut ood = FixtureConfig::default();
        ood.true_template = None; // 层④ 随机
        let cmp = compare_stat_kinds(&h0, &ood, 200);
        assert!(
            cmp.tpr_marginal > 0.2,
            "均匀 OOD 应显著被检出（实际 TPR={:.3}）",
            cmp.tpr_marginal
        );
        assert!(cmp.tpr_marginal > cmp.fpr_marginal);
    }

    #[test]
    fn excluded_template_ood_is_detected() {
        let mut h0 = FixtureConfig::default();
        h0.exclude.clear();
        let mut ood = FixtureConfig::default();
        ood.true_template = Some(TemplateKind::T4);
        ood.exclude = vec![TemplateKind::T4]; // 层② 跨模板：真模板不在假设集
        let cmp = compare_stat_kinds(&h0, &ood, 200);
        assert!(
            cmp.tpr_marginal >= cmp.fpr_marginal,
            "层② OOD 的 TPR 不应低于 H0 FPR（TPR={:.3} FPR={:.3}）",
            cmp.tpr_marginal,
            cmp.fpr_marginal
        );
    }

    #[test]
    fn composition_matched_threshold_restores_target_fpr() {
        // F-3 修复验证：改剧本场景用「同组成」阈值 ⇒ flag 率回到 ≈5%
        let mut switch = FixtureConfig::default();
        switch.true_template = Some(TemplateKind::T1);
        switch.switch = Some((4, TemplateKind::T3));
        let thr_switch = calibrate_thresholds(&switch, 200);
        let (matched, _) = flag_rate(&switch, 200, thr_switch);
        assert!(matched <= 0.10, "组成匹配阈值下 flag 率应≈5%（实际 {matched:.3}）");
        let pure = FixtureConfig::default();
        let thr_pure = calibrate_thresholds(&pure, 200);
        let (mismatch, _) = flag_rate(&switch, 200, thr_pure);
        assert!(mismatch >= matched, "错配阈值 flag 率应不低于匹配阈值（{mismatch:.3} vs {matched:.3}）");
    }

    #[test]
    fn gate_params_fit_on_same_code_path() {
        let cfg = FixtureConfig::default();
        let params = fit_gate_params(&cfg, 5).expect("合成夹具应可标定（混合 k 网格避免共线）");
        assert!(params.mu.is_finite() && params.sigma2 >= 0.0 && params.kappa >= 0.0);
        // 方差>0 时 R 可用；否则 None（保守档）
        let _ = params.r(0.0, 30.0, 10.0);
    }

    #[test]
    fn prefix_gate_params_fit_or_conservative_none() {
        let cfg = FixtureConfig::default();
        if let Some(p) = fit_gate_params_prefix(&cfg, 2, 10) {
            assert!(p.mu.is_finite() && p.sigma2 >= 0.0 && p.kappa >= 0.0);
            let _ = p.r(0.0, 6.0, 2.0);
        }
    }

    #[test]
    fn prefix_window_equals_manual_prefix_and_ignores_tail() {        let cfg = FixtureConfig {
            true_template: Some(crate::perception::intent::TemplateKind::T2),
            k: 3,
            ..FixtureConfig::default()
        };
        let batch = |b: ActionBucket| {
            vec![
                ObservedAction::unconstrained(b),
                ObservedAction::unconstrained(b),
                ObservedAction::unconstrained(b),
            ]
        };
        // 前两批 Setup（T2 真），第三批改为高伤（尾部）
        let batches = vec![
            batch(ActionBucket::SetupBucket),
            batch(ActionBucket::SetupBucket),
            batch(ActionBucket::HighDamage),
        ];
        let prefix = trace_observed_prefix(&batches, 2, &cfg);
        let manual = trace_observed(&batches[..2], &cfg);
        assert_eq!(prefix.t_final, 6);
        assert_eq!(prefix.marginal.len(), 2);
        assert!((prefix.marginal[1] - manual.marginal[1]).abs() < 1e-12);
        // 尾部高伤不进入前缀统计量
        let full = trace_observed(&batches, &cfg);
        assert_eq!(full.t_final, 9);
        assert_eq!(full.marginal.len(), 3);
        // window 超长 = 全序列
        let all = trace_observed_prefix(&batches, 99, &cfg);
        assert_eq!(all.t_final, 9);
        assert_eq!(all.marginal.len(), 3);
    }
}
