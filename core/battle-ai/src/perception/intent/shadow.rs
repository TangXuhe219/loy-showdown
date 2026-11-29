//! P1.5 影子批次（只读观测器）：真实对局动作流 → R / τ_eff / N_effective /
//! 后验集中度 / 批次 k / ρ 饱和 / Σw⁰ / 分档变更标记 + 与夹具分布的一致性闸。
//!
//! 实际实现效果：
//! - **只读**：内部自建 `BeliefState` 副本，不接触任何决策路径、不改调用方状态、
//!   不落盘（ADR-138 AD-8 / P1.5 行）；
//! - 与 P1 标定**同路径**：复用 `calibration::build_belief`、`BeliefState::update_observed`、
//!   `marginal_stat`、`RGateParams::r`；批次 = 逐动作观测的 k 批切分；
//! - 指标口径（ADR §二 P1.5 + §五 定义索引）：
//!   - `N_effective` = 实例层存活假设数（含占位，不含已淘汰/已证伪）；
//!   - `perplexity` = exp(−Σ w ln w)（存活归一权重；1=完全集中，N=均匀）；
//!   - `τ_eff = τ_max · min(1, n_batch/N_ramp) · gate`，`gate=clip((z−R)/w_soft,0,1)`，
//!     `n_batch<2` 强制 gate=1；`R` 缺失（参数未标定/方差≤0）时 gate=1（保守注入）；
//!   - `ρ 饱和占比` = 本批动作中「最优假设当前阶段 π 的平滑后概率贴地板」的比例
//!     （`ρ·π_b < floor`，floor=(1−ρ)/|A|）——监控 ρ 饱和债㉘；
//!   - `Σw⁰` = 存活集初始权重和（prune/expand 会改变；本模块记录逐批值供 Δ 审计）；
//!   - 分档变更标记 = `N_effective` 分桶 × 复合占比分桶 的键变化（G-3 观测面）。

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

use super::belief::{masked_pi_phase, ObservedAction};
use super::bucket::BUCKET_COUNT;
use super::gate::{marginal_stat, RGateParams};
use super::calibration::{build_belief, trace_observed_prefix, FixtureConfig};
use super::primitive::REFILL_BASE;

/// 影子观测配置（P1.5 参数；默认值来自规划稿 §1.5，z/w_soft 为占位待 P1 拍）。
#[derive(Debug, Clone)]
pub struct ShadowConfig {
    pub rho: f64,
    /// 单侧整局目标对应的 z（P1 标定前占位 1.645）
    pub z: f64,
    /// gate 软阈值带宽（P1 标定项；占位 0.5）
    pub w_soft: f64,
    pub tau_max: f64,
    pub n_ramp: f64,
    /// 标定 T 上限；超过即置 `t_out_of_range`（禁外推，S-4）
    pub t_max: usize,
    /// **S-3(d) 前缀窗口**：Some(m) = 只在前 m 批评估 R/gate 并冻结
    /// （不随长局共同尾漂移）；None = 逐批累积口径（旧口径）。
    pub window_batches: Option<usize>,
}

impl Default for ShadowConfig {
    fn default() -> Self {
        Self {
            rho: 0.95,
            z: 1.645,
            w_soft: 0.5,
            tau_max: 0.8,
            n_ramp: 2.0,
            t_max: 60,
            window_batches: None,
        }
    }
}

/// 单批影子指标。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BatchShadow {
    pub batch: usize,
    /// 本批动作数
    pub k: u32,
    /// 累计观测数 T = Σk（含 A11 聚能）
    pub t: usize,
    /// 累计**证据观测数**（A11 除外；R 闸口径）
    pub t_evidence: usize,
    pub marginal: f64,
    /// R 闸值（参数缺失/方差≤0 ⇒ None）
    pub r: Option<f64>,
    pub gate: f64,
    pub tau_eff: f64,
    pub n_effective: usize,
    pub perplexity: f64,
    /// 本批 ρ 饱和动作占比 [0,1]
    pub rho_saturated_share: f64,
    /// 存活集 Σw⁰（prune/expand 前后审计）
    pub sum_w0: f64,
    /// 分档键（N_effective 桶 × 复合占比桶）
    pub tier_key: String,
}

/// 影子报告（只读产物）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShadowReport {
    pub batches: Vec<BatchShadow>,
    /// 累计 T 是否超过标定上限（禁外推报警）
    pub t_out_of_range: bool,
    /// 分档键变更发生的批次下标
    pub tier_changes: Vec<usize>,
}

impl ShadowReport {
    pub fn n_batches(&self) -> usize {
        self.batches.len()
    }

    pub fn final_t(&self) -> usize {
        self.batches.last().map(|b| b.t).unwrap_or(0)
    }

    pub fn final_t_evidence(&self) -> usize {
        self.batches.last().map(|b| b.t_evidence).unwrap_or(0)
    }

    /// 指标序列（一致性闸消费）。
    pub fn metric(&self, name: &str) -> Vec<f64> {
        self.batches
            .iter()
            .filter_map(|b| match name {
                "r" => b.r,
                "tau_eff" => Some(b.tau_eff),
                "n_effective" => Some(b.n_effective as f64),
                "t_evidence" => Some(b.t_evidence as f64),
                "k" => Some(b.k as f64),
                "perplexity" => Some(b.perplexity),
                _ => None,
            })
            .collect()
    }
}

fn n_bucket(n: usize) -> &'static str {
    match n {
        0 => "0",
        1 => "1",
        2 => "2",
        3..=5 => "3-5",
        6..=10 => "6-10",
        11..=20 => "11-20",
        _ => "21+",
    }
}

/// 跑一局影子观测（只读；`fixture` 提供生成器/剔除/复合注入配置）。
pub fn run_shadow(
    batches: &[Vec<ObservedAction>],
    fixture: &FixtureConfig,
    params: Option<&RGateParams>,
    cfg: &ShadowConfig,
) -> ShadowReport {
    let mut state = build_belief(fixture);
    let mut out = ShadowReport { batches: Vec::new(), t_out_of_range: false, tier_changes: Vec::new() };
    let mut t = 0usize;
    let mut te = 0usize;
    let mut last_key: Option<String> = None;
    let floor = (1.0 - cfg.rho.clamp(0.0, 1.0)) / BUCKET_COUNT as f64;

    // S-3(d)：前缀窗口 R/gate 只评估一次并冻结（None = 逐批累积旧口径）
    let frozen: Option<(f64, usize)> = cfg.window_batches.and_then(|m| {
        let tr = trace_observed_prefix(batches, m, fixture);
        let stat = *tr.marginal.last()?;
        let n = tr.marginal.len();
        params
            .and_then(|p| p.r(stat, tr.t_evidence as f64, n as f64))
            .map(|r| (r, n))
    });

    for (bi, batch) in batches.iter().enumerate() {
        if batch.is_empty() {
            continue;
        }
        state.update_observed(batch, cfg.rho, true);
        t += batch.len();
        te += batch
            .iter()
            .filter(|a| a.bucket != super::bucket::ActionBucket::Refill)
            .count();
        let n_batch = bi + 1;
        let w0: Vec<f64> = state.hypotheses().iter().map(|h| h.w0).collect();
        let lls: Vec<f64> = state.hypotheses().iter().map(|h| h.cum_log_l).collect();
        let alive: Vec<bool> = state.hypotheses().iter().map(|h| h.alive).collect();
        let marginal = marginal_stat(&w0, &lls, &alive);
        let (r, gate) = if let Some((fr, m)) = frozen {
            if n_batch >= m {
                (Some(fr), ((cfg.z - fr) / cfg.w_soft).clamp(0.0, 1.0))
            } else {
                (None, 1.0)
            }
        } else {
            let r = params.and_then(|p| p.r(marginal, te as f64, n_batch as f64));
            let gate = if n_batch < 2 {
                1.0
            } else {
                match r {
                    Some(r) => ((cfg.z - r) / cfg.w_soft).clamp(0.0, 1.0),
                    None => 1.0,
                }
            };
            (r, gate)
        };
        let tau_eff = cfg.tau_max * (1.0f64).min(n_batch as f64 / cfg.n_ramp) * gate;

        let alive_hyps: Vec<&super::belief::Hypothesis> = state.alive().collect();
        let n_effective = alive_hyps.len();
        let mut ent = 0.0;
        for h in &alive_hyps {
            if h.w > 0.0 {
                ent -= h.w * h.w.ln();
            }
        }
        let perplexity = ent.exp();
        let sum_w0: f64 = alive_hyps.iter().map(|h| h.w0).sum();
        let composite = alive_hyps
            .iter()
            .filter(|h| h.phase_seq.len() > 4 || h.phase_seq.iter().any(|s| s.source != h.template))
            .count();
        let comp_ratio = if n_effective > 0 { composite as f64 / n_effective as f64 } else { 0.0 };
        let comp_bucket = if comp_ratio <= 0.0 {
            "pure"
        } else if comp_ratio < 0.34 {
            "low"
        } else if comp_ratio < 0.67 {
            "mid"
        } else {
            "high"
        };
        let tier_key = format!("{}|{}", n_bucket(n_effective), comp_bucket);
        if last_key.as_deref() != Some(tier_key.as_str()) {
            if last_key.is_some() {
                out.tier_changes.push(bi);
            }
            last_key = Some(tier_key.clone());
        }

        // ρ 饱和：最优假设当前阶段对每个动作的平滑概率贴地板（π 零桶）
        let best = alive_hyps
            .iter()
            .max_by(|a, b| a.w.partial_cmp(&b.w).unwrap_or(std::cmp::Ordering::Equal));
        let saturated = match best {
            Some(h) => {
                // 本批似然用的是第 bi 批相位；update 后 current_phase 已推进到下一批，
                // 故克隆后按 bi 重新定位（复合剧本同样走 advance_at）。
                let mut at_batch = (*h).clone();
                at_batch.advance_at(bi);
                let pref = at_batch.current_phase().preference_weights();
                let n = batch
                    .iter()
                    .filter(|a| {
                        let q = masked_pi_phase(&pref, &a.available, REFILL_BASE);
                        cfg.rho * q[a.bucket.index()] < floor * 1.01
                    })
                    .count();
                n as f64 / batch.len() as f64
            }
            None => 0.0,
        };

        out.batches.push(BatchShadow {
            batch: bi,
            k: batch.len() as u32,
            t,
            t_evidence: te,
            marginal,
            r,
            gate,
            tau_eff,
            n_effective,
            perplexity,
            rho_saturated_share: saturated,
            sum_w0,
            tier_key,
        });
        if te > cfg.t_max {
            out.t_out_of_range = true;
        }
    }
    out
}

/// 一致性闸结果（P1.5：线上 vs 夹具）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConsistencyRow {
    pub metric: String,
    pub ks: f64,
    pub mean_diff_sigma: f64,
    pub pass: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConsistencyReport {
    pub rows: Vec<ConsistencyRow>,
    pub pass: bool,
}

/// 两样本 KS 统计量（无外部依赖）。
pub fn ks_two_sample(a: &[f64], b: &[f64]) -> f64 {
    if a.is_empty() || b.is_empty() {
        return 1.0;
    }
    let mut xs: Vec<f64> = a.iter().chain(b.iter()).cloned().collect();
    xs.sort_by(|x, y| x.partial_cmp(y).unwrap_or(std::cmp::Ordering::Equal));
    xs.dedup();
    let mut best = 0.0f64;
    for x in xs {
        let ca = a.iter().filter(|v| **v <= x).count() as f64 / a.len() as f64;
        let cb = b.iter().filter(|v| **v <= x).count() as f64 / b.len() as f64;
        best = best.max((ca - cb).abs());
    }
    best
}

/// 线上 vs 夹具分布一致性（预注册：KS ≤0.10 且均值差 ≤0.20σ）。
///
/// 指标：`r` / `tau_eff` / `n_effective` / `k`（perplexity 同报但暂不设线）。
pub fn compare_shadow(online: &ShadowReport, fixture: &ShadowReport) -> ConsistencyReport {
    let mut rows = Vec::new();
    for metric in ["r", "tau_eff", "n_effective", "k"] {
        let a = online.metric(metric);
        let b = fixture.metric(metric);
        if a.is_empty() && b.is_empty() {
            continue; // 双侧未标定（如 R 参数缺失）→ 不参与闸
        }
        if a.is_empty() || b.is_empty() {
            rows.push(ConsistencyRow {
                metric: metric.to_string(),
                ks: 1.0,
                mean_diff_sigma: f64::INFINITY,
                pass: false,
            });
            continue;
        }
        let ks = ks_two_sample(&a, &b);
        let mean_a = a.iter().sum::<f64>() / a.len() as f64;
        let mean_b = b.iter().sum::<f64>() / b.len() as f64;
        let var_b = b.iter().map(|v| (v - mean_b).powi(2)).sum::<f64>() / b.len() as f64;
        let sd = var_b.sqrt();
        let mean_diff_sigma = if sd > 1e-12 {
            (mean_a - mean_b).abs() / sd
        } else if (mean_a - mean_b).abs() < 1e-12 {
            0.0
        } else {
            f64::INFINITY
        };
        rows.push(ConsistencyRow {
            metric: metric.to_string(),
            ks,
            mean_diff_sigma,
            pass: ks <= 0.10 && mean_diff_sigma <= 0.20,
        });
    }
    let pass = rows.iter().all(|r| r.pass);
    ConsistencyReport { rows, pass }
}

/// 指标汇总（报告用）：均值 / 分位。
pub fn summarize(values: &[f64]) -> BTreeMap<&'static str, f64> {
    let mut m = BTreeMap::new();
    if values.is_empty() {
        return m;
    }
    let mut v = values.to_vec();
    v.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let mean = v.iter().sum::<f64>() / v.len() as f64;
    let q = |p: f64| v[((v.len() - 1) as f64 * p).round() as usize];
    m.insert("mean", mean);
    m.insert("p05", q(0.05));
    m.insert("p50", q(0.50));
    m.insert("p95", q(0.95));
    m
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::perception::intent::bucket::ActionBucket;
    use crate::perception::intent::TemplateKind;

    fn batches(n: usize, b: ActionBucket) -> Vec<Vec<ObservedAction>> {
        (0..n)
            .map(|_| vec![ObservedAction::unconstrained(b); 3])
            .collect()
    }

    #[test]
    fn shadow_reports_metrics_and_is_read_only() {
        let fixture = FixtureConfig {
            true_template: Some(TemplateKind::T2),
            k: 3,
            ..FixtureConfig::default()
        };
        let bs = batches(3, ActionBucket::SetupBucket);
        let report = run_shadow(&bs, &fixture, None, &ShadowConfig::default());
        assert_eq!(report.n_batches(), 3);
        assert_eq!(report.final_t(), 9);
        for b in &report.batches {
            assert!(b.n_effective > 0);
            assert!(b.perplexity >= 1.0 && b.perplexity <= b.n_effective as f64 + 1e-9);
            assert!((0.0..=0.8).contains(&b.tau_eff));
            assert!(b.r.is_none(), "未标定参数时 R=None");
            assert_eq!(b.gate, 1.0);
            assert!(b.rho_saturated_share >= 0.0 && b.rho_saturated_share <= 1.0);
        }
        // ramp：n_batch=1 → 0.4；≥2 → 0.8
        assert!((report.batches[0].tau_eff - 0.4).abs() < 1e-12);
        assert!((report.batches[1].tau_eff - 0.8).abs() < 1e-12);
    }

    #[test]
    fn window_gate_freezes_after_window() {
        let fixture = FixtureConfig::default();
        let bs = batches(5, ActionBucket::SetupBucket);
        let p = RGateParams { mu: 0.5, c: 0.0, sigma2: 1.0, kappa: 0.0 };
        let cfg = ShadowConfig { window_batches: Some(2), ..ShadowConfig::default() };
        let rep = run_shadow(&bs, &fixture, Some(&p), &cfg);
        assert!(rep.batches[0].r.is_none(), "窗口前不评估 R");
        assert_eq!(rep.batches[0].gate, 1.0);
        let r2 = rep.batches[1].r.expect("第 2 批评估前缀 R");
        for b in &rep.batches[2..] {
            assert_eq!(b.r, Some(r2), "窗口后 R 冻结");
            assert_eq!(b.gate, rep.batches[1].gate, "窗口后 gate 冻结");
        }
    }

    #[test]
    fn ks_and_consistency_gate() {
        let a = vec![1.0, 2.0, 3.0, 4.0, 5.0];
        assert!(ks_two_sample(&a, &a) < 1e-12);
        assert!(ks_two_sample(&a, &[10.0, 11.0, 12.0, 13.0, 14.0]) > 0.9);

        let fixture = FixtureConfig::default();
        let bs = batches(3, ActionBucket::SetupBucket);
        let r1 = run_shadow(&bs, &fixture, None, &ShadowConfig::default());
        let r2 = run_shadow(&bs, &fixture, None, &ShadowConfig::default());
        let ok = compare_shadow(&r1, &r2);
        assert!(ok.pass, "同分布应过闸：{:?}", ok.rows);
        // 线上 k=1 / 夹具 k=3 → 批次 k 分布不同，闸应失败
        let k1: Vec<Vec<ObservedAction>> = (0..3)
            .map(|_| vec![ObservedAction::unconstrained(ActionBucket::SetupBucket)])
            .collect();
        let r3 = run_shadow(&k1, &fixture, None, &ShadowConfig::default());
        let bad = compare_shadow(&r3, &r1);
        assert!(!bad.pass);
    }
}
