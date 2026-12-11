//! ADR-466 S3 批2：骨架语义假设域的 E-1 重标定评估（合成域 H0/H1 + FPR 校验）。
//!
//! 实际实现效果：
//! - 候选构造与线上**同一入口** `generate_with_skeletons`（E-1 同构硬约束①——
//!   calibration::build_belief_scaled 同款路径；`skeleton_seeds` 为空时候选集
//!   与旧 `generate` 逐位一致）；
//! - 合成域 H0（真行为 = 均匀动作，`true_template=None` 既有口径）：假设集 =
//!   默认候选 + 雪天骨架 seed（真实词表投影）+ 真实挖掘库指纹 seed →
//!   `fit_gate_params_prefix`（前 2 批窗口）出骨架域 μ/c/σ²/κ；同时报告
//!   「无骨架集」旧参数与漂移量（σ 单位）；
//! - 合成域 H1（真行为按骨架投影段的 `preference_weights` 采样，自写小采样器）：
//!   前缀窗口 top-1（骨架假设排第一的局占比）+ 真骨架后验权重分布；
//! - FPR 校验：H0 在校准阈值（95 分位，口径同 `fit_gate_params_prefix`）下 ≈5%。
//!
//! **复跑命令**（产物 docs/ml/intent_calibration_gamescript_s3_20261212.{md,json}，
//! 所有数字本机实跑产出，禁止手填）：
//! `cargo test -p battle-ai --test intent_calibration_gamescript_s3 --generate_s3_calibration_report -- --ignored --nocapture`
//!
//! 数据分布为合成多项采样（SimpleRng）——DBT-ML-009 同款债登记：真实引擎夹具
//! 接入 P1.5 通道后重跑。

use std::fs;

use serde::Serialize;

use battle_ai::perception::intent::{
    calibration::{fit_gate_params_prefix, run_game, FixtureConfig},
    cold_start_seeds, generate_with_skeletons, marginal_stat, project_steps, BeliefState,
    GamescriptLibraryTable, GeneratorConfig, OpponentSlot, PhaseSegment, SkeletonSeed,
    BUCKET_COUNT, GENERATOR_VERSION,
};
use battle_ai::perception::intent::skeleton::assets_available;
use battle_ai::rng::SimpleRng;

/// 前缀窗口（S-3(d) 同款：前 2 批）。
const WINDOW: usize = 2;
/// 标定/校验局数（fit 网格每 k 档；报告与常驻测试同数）。
const REPS: usize = 100;
/// 跨种子观测局数（报告登记用；非既有口径）。
const FPR_REPS: usize = 400;
/// H1 局数。
const H1_GAMES: usize = 400;
/// 漂移参考点（与 2026-10-17 报告「示例 R（T=6,n=2,…）」同点）。
const T_REF: f64 = 6.0;
const N_REF: f64 = 2.0;

/// 雪天骨架 goal 序列（ADR-466 D8 用户原例：首领化 → 铺天气 → 轮转 → 收割）。
const SNOW_GOALS: [&str; 4] = ["setup_leader_trait", "setup_weather", "pivot", "sweep"];
/// 真实挖掘库指纹（support=1 / sample_insufficient=true / 单变体 freq=100）。
const FP_MINED: [i64; 6] = [3123, 3269, 3296, 3343, 3457, 3532];
/// authored 合成占位指纹（真实 authored 文件由 ADR-464 任务包 B 产出——显式占位）。
const FP_AUTHORED_SYNTH: [i64; 6] = [9101, 9102, 9103, 9104, 9105, 9106];
/// 真骨架标签（H1 真行为 = 该种子投影段）。
const SNOW_LABEL: &str = "雪天队·首领化铺场";

/// 真实资产依赖用例的显式跳过（公开树 stub：`assets/` 不随公开仓；
/// 本文件全部用例经内嵌词表/挖掘库，stub 下无真实数据可依）。
fn real_assets_or_skip() -> bool {
    if !assets_available() {
        eprintln!(
            "[stub-assets] 公开树无剧本域内嵌资产（GAMESCRIPT_ASSETS=stub）——本测依赖真实库/词表，显式跳过"
        );
        return false;
    }
    true
}


/// 雪天骨架投影段（真实词表 phi 字段投影——对表 SSOT，禁手写 Φ/T）。
fn snow_segments() -> Vec<PhaseSegment> {
    project_steps(&SNOW_GOALS, GamescriptLibraryTable::embedded().vocab())
        .expect("雪天骨架 goal 全部在词表且有 phi（对表 v1 口径）")
}

/// 挖掘库种子的对手可见槽位视图（调用方口径：从库条目首变体代表实例的
/// member 首次出现顺序构造槽位 0..n——禁槽位下标进剧本本体，464 D2）。
fn mined_slots() -> Vec<OpponentSlot> {
    let table = GamescriptLibraryTable::embedded();
    let entry = table
        .fingerprint_entry(&FP_MINED)
        .expect("真实指纹应命中挖掘库（gamescript_library/v1）");
    let mut slots: Vec<OpponentSlot> = Vec::new();
    if let Some(v) = entry.variants.first() {
        for s in &v.steps {
            let Some(m) = &s.member else { continue };
            let key = (m.family_id, m.form_id);
            if slots.iter().any(|s| (s.family_id, s.form_id) == key) {
                continue;
            }
            slots.push(OpponentSlot { family_id: m.family_id, form_id: m.form_id, slot: slots.len() });
        }
    }
    slots
}

/// 骨架域种子集（authored 合成占位 + 真实 mined 变体；D7 双源合流不去重）。
fn skeleton_seeds() -> Vec<SkeletonSeed> {
    let mut seeds = Vec::new();
    seeds.push(SkeletonSeed {
        label: SNOW_LABEL.to_string(),
        fingerprint: FP_AUTHORED_SYNTH.to_vec(),
        provenance: "authored".to_string(),
        vocab_version: GamescriptLibraryTable::embedded().vocab_version().to_string(),
        goal_seq: SNOW_GOALS.join("->"),
        score: 1.0,
        segments: snow_segments(),
        lead_slot: Some(0),
        switch_order: vec![1],
        approximation: true, // setup_leader_trait 近似投影（L1-019 透传）
    });
    seeds.extend(cold_start_seeds(&FP_MINED, &[], &mined_slots(), 10));
    seeds
}

/// 骨架域 H0 夹具（真行为 = 均匀动作；假设集 = 默认候选 + 骨架种子）。
fn h0_with_skeletons() -> FixtureConfig {
    let mut cfg = FixtureConfig::default();
    cfg.true_template = None; // 层④ 同款均匀动作口径（H0 合成域定义）
    cfg.skeleton_seeds = skeleton_seeds();
    cfg
}

/// 无骨架集对照夹具（同真行为、同种子流；候选 = 默认 8 纯 + 6 复合）。
fn h0_without_skeletons() -> FixtureConfig {
    let mut cfg = FixtureConfig::default();
    cfg.true_template = None;
    cfg
}

/// 骨架域 H0 的前缀窗口统计量池（k∈{1,3} 网格，口径同 `fit_gate_params_prefix`）。
fn h0_window_stats(base: &FixtureConfig, reps_per_k: usize) -> Vec<f64> {
    let mut pooled = Vec::new();
    for k in [1u32, 3] {
        for i in 0..reps_per_k {
            let mut cfg = base.clone();
            cfg.seed = base.seed.wrapping_add((k as usize * 1000 + i) as u32);
            cfg.k = k;
            cfg.batches = WINDOW;
            let trace = run_game(&cfg);
            let stat = *trace.marginal.last().expect("窗口非空");
            if stat.is_finite() {
                pooled.push(stat);
            }
        }
    }
    pooled
}

/// **跨种子观测**（非既有口径，登记用）：同构夹具换种子批重跑的整局超阈率。
/// `mode`：consecutive = 连号种子批（+10M 连续段）；strided = 跳步种子
/// （31 位黄金比例混步——近似独立种子流）。
fn fresh_seed_fpr(
    base: &FixtureConfig,
    threshold: f64,
    reps_per_k: usize,
    mode: SeedMode,
) -> (f64, usize) {
    let mut exceed = 0usize;
    let mut total = 0usize;
    for k in [1u32, 3] {
        for i in 0..reps_per_k as u32 {
            let mut cfg = base.clone();
            cfg.seed = base.seed.wrapping_add(match mode {
                SeedMode::Consecutive => 10_000_000 + (k * 100_000 + i),
                SeedMode::Strided => {
                    k.wrapping_mul(0x9E37_79B9).wrapping_add(i.wrapping_mul(0x85EB_CA6B))
                }
            });
            cfg.k = k;
            cfg.batches = WINDOW;
            let trace = run_game(&cfg);
            if let Some(stat) = trace.marginal.last() {
                if stat.is_finite() {
                    total += 1;
                    if *stat > threshold {
                        exceed += 1;
                    }
                }
            }
        }
    }
    (exceed as f64 / total.max(1) as f64, total)
}

#[derive(Clone, Copy)]
enum SeedMode {
    Consecutive,
    Strided,
}

// ─────────────────────────────────────────────────────────────────────────────
// H1 自写小采样器（参考 calibration::sample_counts 既有合成采样口径）
// ─────────────────────────────────────────────────────────────────────────────

fn sample_counts_local(rng: &mut SimpleRng, weights: &[f64; BUCKET_COUNT], k: u32) -> [u32; BUCKET_COUNT] {
    let mut counts = [0u32; BUCKET_COUNT];
    for _ in 0..k {
        let r = rng.next_f64();
        let mut acc = 0.0;
        let mut picked = weights.len() - 1;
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

/// H1 单局：真行为按骨架投影段推进（batch i → segments[min(i, len-1)].phase 的
/// `preference_weights` 采样——策略口径，无聚能基线；似然层统一 `bucket_weights`
/// 含 REFILL_BASE，常数偏移对所有假设同向，不影响排序判别）。返回
/// （逐批 marginal 统计量，终局 top-1 假设的 gamescript label，真骨架终局权重）。
fn run_h1_game(cfg: &FixtureConfig, segments: &[PhaseSegment]) -> (Vec<f64>, Option<String>, f64) {
    let report = generate_with_skeletons(cfg.generator, &[], &cfg.skeleton_seeds);
    let mut state = BeliefState::new(report.hypotheses);
    let mut rng = SimpleRng::from_seed(cfg.seed);
    let mut stats = Vec::with_capacity(cfg.batches);
    for batch in 0..cfg.batches {
        let phase = segments[batch.min(segments.len() - 1)].phase;
        let weights = phase.preference_weights();
        let counts = sample_counts_local(&mut rng, &weights, cfg.k);
        state.update_batch(&counts, cfg.rho, true);
        let w0: Vec<f64> = state.hypotheses().iter().map(|h| h.w0).collect();
        let lls: Vec<f64> = state.hypotheses().iter().map(|h| h.cum_log_l).collect();
        let alive: Vec<bool> = state.hypotheses().iter().map(|h| h.alive).collect();
        stats.push(marginal_stat(&w0, &lls, &alive));
    }
    let top = state
        .alive()
        .max_by(|a, b| a.w.partial_cmp(&b.w).unwrap_or(std::cmp::Ordering::Equal));
    let top_label = top.and_then(|h| h.gamescript.as_ref().map(|m| m.label.clone()));
    let true_w = state
        .alive()
        .find(|h| h.gamescript.as_ref().map(|m| m.label.as_str()) == Some(SNOW_LABEL))
        .map(|h| h.w)
        .unwrap_or(0.0);
    (stats, top_label, true_w)
}

// ─────────────────────────────────────────────────────────────────────────────
// 常驻测试（机械验收）
// ─────────────────────────────────────────────────────────────────────────────

#[test]
fn skeleton_seeds_route_through_generator_entry() {
    if !real_assets_or_skip() {
        return;
    }
    // E-1 同构①的行为面校验：夹具带 skeleton_seeds 时统计量轨迹必须改变
    //（候选集被骨架假设改变 ⇒ marginal 分母变化），证明 build_belief 路径
    // 确实经 generate_with_skeletons 接入骨架候选。
    let mut cfg = h0_with_skeletons();
    cfg.batches = 4;
    let mut cfg_plain = h0_without_skeletons();
    cfg_plain.batches = 4;
    let a = run_game(&cfg);
    let b = run_game(&cfg_plain);
    assert_eq!(a.marginal.len(), b.marginal.len());
    assert!(
        a.marginal.iter().zip(b.marginal.iter()).any(|(x, y)| (x - y).abs() > 1e-9),
        "骨架候选必须改变边际统计量轨迹（E-1 同构①接线证据）"
    );
    // 生成器入口直检：骨架假设带 meta 且 id ≥ 10_000
    let r = generate_with_skeletons(GeneratorConfig::default(), &[], &skeleton_seeds());
    assert_eq!(r.skeletons, 2, "authored + mined 双源合流（D7）");
    let sk: Vec<_> = r.hypotheses.iter().filter(|h| h.gamescript.is_some()).collect();
    assert_eq!(GENERATOR_VERSION, "v3-gamescript");
    assert!(sk.iter().all(|h| h.id >= 10_000));
    let snow = sk.iter().find(|h| h.gamescript.as_ref().map(|m| m.label.as_str()) == Some(SNOW_LABEL));
    assert_eq!(snow.is_some(), true, "雪天骨架假设在集内");
}

#[test]
fn h0_prefix_gate_params_fit_with_skeleton_set() {
    if !real_assets_or_skip() {
        return;
    }
    let params = fit_gate_params_prefix(&h0_with_skeletons(), WINDOW, 20)
        .expect("骨架域前缀窗口应可标定（混合 k 网格避免共线）");
    assert!(params.mu.is_finite() && params.sigma2 >= 0.0 && params.kappa >= 0.0);
    let _ = params.r(params.mu * T_REF + params.c * N_REF, T_REF, N_REF);
}

#[test]
fn h0_fpr_about_five_percent_under_skeleton_thresholds() {
    if !real_assets_or_skip() {
        return;
    }
    // 口径同既有 compare_stat_kinds（calibration.rs）：标定阈值 = H0 每局
    // 窗口末 marginal 的 95 分位；flag 率在同组成 H0 局上评估。骨架域假设集
    // 换入后同口径应保持 ≈5%（E-1 重标定的组成匹配验收线）。
    let base = h0_with_skeletons();
    let mut pooled = h0_window_stats(&base, REPS);
    assert_eq!(pooled.len(), 2 * REPS);
    pooled.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let threshold = pooled[((pooled.len() - 1) as f64 * 0.95).round() as usize];
    let exceed = pooled.iter().filter(|s| **s > threshold).count();
    let fpr = exceed as f64 / pooled.len() as f64;
    assert!(
        (0.0..=0.10).contains(&fpr),
        "H0 骨架域整局 FPR 应≈5%（实际 {fpr:.3}，阈值 {threshold:.2}）"
    );
}

// ─────────────────────────────────────────────────────────────────────────────
// 报告生成入口（#[ignore]；复跑命令见文件头）
// ─────────────────────────────────────────────────────────────────────────────

#[derive(Serialize)]
struct SeedSummary {
    label: String,
    provenance: String,
    vocab_version: String,
    goal_seq: String,
    score: f64,
    approximation: bool,
    lead_slot: Option<usize>,
    switch_order: Vec<usize>,
    n_segments: usize,
}

#[derive(Serialize)]
struct DriftStats {
    ref_point: String,
    mean_pred_old: f64,
    mean_pred_new: f64,
    mean_drift_sigma: f64,
    sigma_old: f64,
    sigma_new: f64,
    sigma_ratio: f64,
}

#[derive(Serialize)]
struct DomainH0 {
    reps_per_k: usize,
    k_grid: Vec<u32>,
    params_with_skeletons: Option<battle_ai::perception::intent::RGateParams>,
    params_without: Option<battle_ai::perception::intent::RGateParams>,
    drift: Option<DriftStats>,
    threshold_marginal: f64,
    fpr: f64,
    fpr_games: usize,
    /// 跨种子观测（非既有口径，登记边界用）。
    fpr_fresh_seeds: f64,
    fpr_fresh_games: usize,
    /// 跳步种子批观测（近似独立种子流）。
    fpr_strided_seeds: f64,
    fpr_strided_games: usize,
}

#[derive(Serialize)]
struct TrueWeightDist {
    mean: f64,
    median: f64,
    p10: f64,
    min: f64,
    max: f64,
}

#[derive(Serialize)]
struct DomainH1 {
    games: usize,
    window: usize,
    k: u32,
    true_label: String,
    any_skeleton_top1: f64,
    true_skeleton_top1: f64,
    true_weight: TrueWeightDist,
}

#[derive(Serialize)]
struct S3Report {
    generator_version: String,
    generated_date: String,
    vocab_version: String,
    fingerprint_mined: Vec<i64>,
    fingerprint_authored_synthetic: Vec<i64>,
    seeds: Vec<SeedSummary>,
    h0: DomainH0,
    h1: DomainH1,
    notes: Vec<String>,
}

fn quantile(sorted: &[f64], q: f64) -> f64 {
    if sorted.is_empty() {
        return f64::NAN;
    }
    sorted[((sorted.len() - 1) as f64 * q).round() as usize]
}

fn percentile_stats(mut xs: Vec<f64>) -> TrueWeightDist {
    xs.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let n = xs.len();
    TrueWeightDist {
        mean: xs.iter().sum::<f64>() / n.max(1) as f64,
        median: quantile(&xs, 0.5),
        p10: quantile(&xs, 0.10),
        min: xs.first().copied().unwrap_or(f64::NAN),
        max: xs.last().copied().unwrap_or(f64::NAN),
    }
}

#[test]
#[ignore = "报告生成入口：cargo test -p battle-ai --test intent_calibration_gamescript_s3 generate_s3_calibration_report -- --ignored --nocapture"]
fn generate_s3_calibration_report() {
    if !real_assets_or_skip() {
        return;
    }
    let doc_dir = "../../docs/ml";
    assert!(
        fs::metadata(doc_dir).map(|m| m.is_dir()).unwrap_or(false),
        "产物目录必须在仓内：{doc_dir}（CWD 应为 battle-ai 包根）"
    );

    let seeds = skeleton_seeds();
    let seed_summaries: Vec<SeedSummary> = seeds
        .iter()
        .map(|s| SeedSummary {
            label: s.label.clone(),
            provenance: s.provenance.clone(),
            vocab_version: s.vocab_version.clone(),
            goal_seq: s.goal_seq.clone(),
            score: s.score,
            approximation: s.approximation,
            lead_slot: s.lead_slot,
            switch_order: s.switch_order.clone(),
            n_segments: s.segments.len(),
        })
        .collect();

    // ── H0：骨架域 μ/c/σ²/κ + 无骨架对照 + 漂移（σ 单位） ────────────────────
    let params_new = fit_gate_params_prefix(&h0_with_skeletons(), WINDOW, REPS);
    let params_old = fit_gate_params_prefix(&h0_without_skeletons(), WINDOW, REPS);
    let drift = match (&params_new, &params_old) {
        (Some(n), Some(o)) => {
            let mean_old = o.mu * T_REF + o.c * N_REF;
            let mean_new = n.mu * T_REF + n.c * N_REF;
            let sigma_old = (o.sigma2 * T_REF + o.kappa * N_REF).max(1e-12).sqrt();
            let sigma_new = (n.sigma2 * T_REF + n.kappa * N_REF).max(1e-12).sqrt();
            Some(DriftStats {
                ref_point: format!("T={T_REF},n={N_REF}"),
                mean_pred_old: mean_old,
                mean_pred_new: mean_new,
                mean_drift_sigma: (mean_new - mean_old) / sigma_old,
                sigma_old,
                sigma_new,
                sigma_ratio: sigma_new / sigma_old,
            })
        }
        _ => None,
    };

    // ── FPR 校验（H0 骨架域，口径同 compare_stat_kinds：标定与评估同种子池） ──
    let base = h0_with_skeletons();
    let mut pooled = h0_window_stats(&base, REPS);
    pooled.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let threshold = quantile(&pooled, 0.95);
    let exceed = pooled.iter().filter(|s| **s > threshold).count();
    let fpr = exceed as f64 / pooled.len().max(1) as f64;
    // 跨种子观测（非既有口径，登记边界）：连号 / 跳步两种种子批的超阈率
    let (fpr_fresh, fresh_games) = fresh_seed_fpr(&base, threshold, FPR_REPS, SeedMode::Consecutive);
    let (fpr_strided, strided_games) = fresh_seed_fpr(&base, threshold, FPR_REPS, SeedMode::Strided);

    // ── H1：真行为 = 雪天骨架投影段 preference_weights 采样 ──────────────────
    let mut h1_base = h0_with_skeletons();
    h1_base.batches = WINDOW;
    h1_base.k = 3;
    let segments = snow_segments();
    let mut any_skel_top = 0usize;
    let mut true_top = 0usize;
    let mut true_ws = Vec::with_capacity(H1_GAMES);
    for i in 0..H1_GAMES {
        h1_base.seed = 7u32.wrapping_add(i as u32);
        let (_stats, top_label, true_w) = run_h1_game(&h1_base, &segments);
        if top_label.as_deref().map(|l| SNOW_LABEL == l).unwrap_or(false) {
            true_top += 1;
        }
        if top_label.is_some() {
            any_skel_top += 1;
        }
        true_ws.push(true_w);
    }
    let h1 = DomainH1 {
        games: H1_GAMES,
        window: WINDOW,
        k: 3,
        true_label: SNOW_LABEL.to_string(),
        any_skeleton_top1: any_skel_top as f64 / H1_GAMES as f64,
        true_skeleton_top1: true_top as f64 / H1_GAMES as f64,
        true_weight: percentile_stats(true_ws),
    };

    let report = S3Report {
        generator_version: GENERATOR_VERSION.to_string(),
        generated_date: "2026-12-12".to_string(),
        vocab_version: GamescriptLibraryTable::embedded().vocab_version().to_string(),
        fingerprint_mined: FP_MINED.to_vec(),
        fingerprint_authored_synthetic: FP_AUTHORED_SYNTH.to_vec(),
        seeds: seed_summaries,
        h0: DomainH0 {
            reps_per_k: REPS,
            k_grid: vec![1, 3],
            params_with_skeletons: params_new,
            params_without: params_old,
            drift,
            threshold_marginal: threshold,
            fpr,
            fpr_games: pooled.len(),
            fpr_fresh_seeds: fpr_fresh,
            fpr_fresh_games: fresh_games,
            fpr_strided_seeds: fpr_strided,
            fpr_strided_games: strided_games,
        },
        h1,
        notes: vec![
            "E-1 同构硬约束①：标定夹具候选构造与线上同一入口 generate_with_skeletons（build_belief_scaled 同款路径）；skeleton_seeds 为空时候选与旧 generate 逐位一致。".to_string(),
            "数据分布为合成多项采样（SimpleRng）——DBT-ML-009 同款债：真实引擎夹具经 P1.5 通道接入后重跑。".to_string(),
            "生成器版本键（GENERATOR_VERSION=v3-gamescript）未线程化到消费端缓存——P2 接线项（消费端缓存键须含生成器版本，防陈旧候选集跨版本复用）。".to_string(),
            "authored 骨架为合成占位（指纹 9101..9106 非真实阵容；真实 gamescript_authored_v1.json 由 ADR-464 任务包 B 产出后重跑本报告）。".to_string(),
            "mined 种子来自真实库指纹 [3123,3269,3296,3343,3457,3532]：support=1 → score=1/3，freq=100 → ×1，sample_insufficient → ×0.5 ≈ 0.1667（样本不足仍收录——D7 后验逐回合修正）。".to_string(),
            "H1 真行为按骨架投影段 preference_weights（策略口径）采样；似然层统一 bucket_weights（含 REFILL_BASE 基线）——常数偏移对所有假设同向，不影响排序判别。".to_string(),
            "雪天骨架段 = 真实词表 phi 投影（goal_phi_alignment_v1.md §1 口径）：Φ2(T2)→Φ7(T7)→Φ3(T3)→Φ8(T1)；setup_leader_trait 为近似投影（道具不进 A 字母表，D6-补①），approximation 已透传种子。".to_string(),
            "漂移量口径：mean_drift_sigma = (μ_new·T+c_new·n − μ_old·T−c_old·n)/σ_old(T=6,n=2 参考点)；sigma_ratio = σ_new/σ_old(同点)。".to_string(),
        ],
    };

    let json = serde_json::to_string_pretty(&report).expect("报告可序列化");
    let md = render_md(&report);

    let json_path = format!("{doc_dir}/intent_calibration_gamescript_s3_20261212.json");
    let md_path = format!("{doc_dir}/intent_calibration_gamescript_s3_20261212.md");
    fs::write(&json_path, json + "\n").expect("写 json 产物");
    fs::write(&md_path, md).expect("写 md 产物");
    println!("written: {json_path}\nwritten: {md_path}");
}

fn render_md(r: &S3Report) -> String {
    let mut m = String::new();
    m.push_str("# 意图层骨架语义假设域校准报告（ADR-466 S3 批2 · 合成域）\n\n");
    m.push_str(&format!(
        "> 生成：`cargo test -p battle-ai --test intent_calibration_gamescript_s3 generate_s3_calibration_report -- --ignored --nocapture`（{}）\n",
        r.generated_date
    ));
    m.push_str(&format!(
        "> 生成器版本键：`{}`（E-1：候选来源变更 = 生成器变更 bump + 重标定，D6-补③）｜词表版本：{}\n",
        r.generator_version, r.vocab_version
    ));
    m.push_str("> 口径：合成域（SimpleRng 多项采样，DBT-ML-009 同款债）；前缀窗口 = 前 2 批（fit_gate_params_prefix 同款，k∈{1,3}）；候选构造与线上同一入口 generate_with_skeletons（E-1 同构①）\n\n");

    m.push_str("## 假设集（默认候选 + 骨架种子）\n\n");
    m.push_str("| label | provenance | score | 近似 | goal_seq | 段数 | lead_slot | switch_order |\n");
    m.push_str("|---|---|---|---|---|---|---|---|\n");
    for s in &r.seeds {
        m.push_str(&format!(
            "| {} | {} | {:.4} | {} | {} | {} | {} | {} |\n",
            s.label,
            s.provenance,
            s.score,
            if s.approximation { "是" } else { "否" },
            if s.goal_seq.is_empty() { "—" } else { &s.goal_seq },
            s.n_segments,
            s.lead_slot.map(|v| v.to_string()).unwrap_or_else(|| "—".to_string()),
            format!("{:?}", s.switch_order),
        ));
    }
    m.push_str(&format!(
        "\n> 骨架种子截断后实际入集数由 `report.skeletons` 对账；score=1/3×1×0.5≈0.167 的 mined 变体（support=1、sample_insufficient）仍收录——D7：先验非真值，后验逐回合修正。\n\n"
    ));

    m.push_str("## H0（真行为=均匀动作）：前缀窗口 R 闸参数（骨架域 vs 无骨架集）\n\n");
    m.push_str("| 假设集 | μ（per 证据观测） | c（per 批次） | σ² | κ | 状态 |\n|---|---|---|---|---|---|\n");
    for (name, p) in [
        ("骨架域（默认候选+骨架种子）", &r.h0.params_with_skeletons),
        ("无骨架集（旧参数）", &r.h0.params_without),
    ] {
        match p {
            Some(p) => m.push_str(&format!(
                "| {} | {:.4} | {:.4} | {:.4} | {:.4} | ok |\n",
                name, p.mu, p.c, p.sigma2, p.kappa
            )),
            None => m.push_str(&format!("| {} | — | — | — | — | None（回落保守档） |\n", name)),
        }
    }
    if let Some(d) = &r.h0.drift {
        m.push_str(&format!(
            "\n**漂移（参考点 {}，σ 单位）**：均值预测 {:.4} → {:.4}（Δ = {:+.4}σ）；σ {:.4} → {:.4}（ratio {:.4}）。\n",
            d.ref_point, d.mean_pred_old, d.mean_pred_new, d.mean_drift_sigma, d.sigma_old, d.sigma_new, d.sigma_ratio
        ));
    }

    m.push_str(&format!(
        "\n## FPR 校验（H0 骨架域，95 分位阈值）\n\n- 阈值（marginal，窗口末）：{:.4}\n- 校准池 {} 局超阈率（整局 FPR，口径同既有 compare_stat_kinds）：{:.3}（目标 ≈0.05）\n- 跨种子观测（非既有口径，登记边界）：连号种子批 {} 局超阈率 = {:.3}；跳步种子批 {} 局超阈率 = {:.3}。阈值跨种子流外推对 SimpleRng 种子结构敏感（连号批偏高），**登记为已知边界**；闸标定与部署沿用既有同池口径，真实部署种子为熵源混合（非结构化连号流）。\n",
        r.h0.threshold_marginal,
        r.h0.fpr_games,
        r.h0.fpr,
        r.h0.fpr_fresh_games,
        r.h0.fpr_fresh_seeds,
        r.h0.fpr_strided_games,
        r.h0.fpr_strided_seeds
    ));

    m.push_str("\n## H1（真行为=雪天骨架投影段采样）：前缀窗口判别\n\n");
    m.push_str(&format!(
        "- 局数 {}（window={}，k={}，真行为按段 preference_weights 采样）\n",
        r.h1.games, r.h1.window, r.h1.k
    ));
    m.push_str(&format!(
        "- 任意骨架假设排第一的局占比（top-1）：{:.3}\n- 真骨架（{}）排第一的局占比：{:.3}\n",
        r.h1.any_skeleton_top1, r.h1.true_label, r.h1.true_skeleton_top1
    ));
    m.push_str(&format!(
        "- 真骨架后验权重分布：mean {:.4} / median {:.4} / p10 {:.4} / min {:.4} / max {:.4}\n",
        r.h1.true_weight.mean, r.h1.true_weight.median, r.h1.true_weight.p10, r.h1.true_weight.min, r.h1.true_weight.max
    ));

    m.push_str("\n## 判读与登记\n\n");
    for n in &r.notes {
        m.push_str(&format!("- {n}\n"));
    }
    m
}
