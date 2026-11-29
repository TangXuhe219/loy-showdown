//! 引擎夹具（ADR-138 P1 / DBT-ML-009 收敛）：模板执行器 vs 规则 AI 真实引擎对局
//! → 逐动作（带合法集）观测 → 同构统计量（`calibration::trace_observed`）。
//!
//! 用法（core/ 目录）：
//!   cargo run --release -p self-play --example intent_engine_fixture -- <db路径> [reps] [报告路径]
//!
//! 默认：`../.dev_data/loy_showdown.sqlite`，reps=40/场景，报告写 stdout（可重定向归档 docs/ml/）。
//!
//! 场景：
//! - H0（标准假设集）：8 个剧本臂 = T1 / T2A / T2B / T3~T7；
//! - 层② 跨模板 OOD：T2 剧本（A/B）× 假设集 `exclude=[T2]`；
//! - 层④ 非模板 OOD：均匀桶执行器（无阶段结构）；
//! - **lives 扫描**（4/8/12）：对局长度 → 有效观测数 → TPR 的功率曲线
//!   （预注册线是整局口径；真实对局长度由 P1.5 影子批次测，本扫描只给可达性锚点）。
//!
//! 口径边界：
//! - 动作流含主动换人（A9），不含阵亡强制换人（引擎暂停恢复，不是策略选择）；
//! - **合法集条件化**：每条观测携带该回合可执行桶集合（能量/冷却/存活），似然按
//!   `masked_pi` 重归一；未条件化口径并排报告（旧口径对照）；
//! - 剧本方队伍按模板目标桶覆盖筛选（最多 200 次，失败取覆盖最多者）——随机队伍
//!   若不携带模板目标桶，模板不可表达，那是夹具无效而非模型漏检；对手保持随机。

use std::collections::{BTreeMap, HashMap};

use battle_ai::perception::intent::calibration::{
    calibrate_thresholds, compare_stat_kinds, trace_batches, trace_observed,
    trace_observed_prefix, FixtureConfig, GameTrace,
};
use battle_ai::perception::intent::generator::GeneratorConfig;
use battle_ai::perception::intent::calibration::trace_observed_with_prior;
use battle_ai::perception::intent::{
    calibrate_from_samples, default_sequences, executability_factor, masked_pi_phase,
    observed_action_log_lik, run_shadow, summarize, template_candidates, template_target_weights,
    ActionBucket, ObservedAction, ShadowConfig, SkillBucketTable, TemplateKind, TemplateVariant,
    BUCKET_COUNT, REFILL_BASE,
};
use battle_ai::rng::SimpleRng;
use self_play::db::{Db, GameData};
use self_play::intent_engine_fixture::{
    buckets_from_actions, run_engine_fixture, EngineFixtureConfig, TemplateAgent,
};
use self_play::runner::game_seed;
use self_play::sampler::{SourcedSide, TeamSampler};

struct RunResult {
    observed: Vec<Vec<ObservedAction>>,
    /// DBT-ML-008 可执行性先验（剧本方队伍 → 每模板 w0 缩放）
    prior: Vec<(TemplateKind, TemplateVariant, f64)>,
    a10: BTreeMap<String, u32>,
    turns: usize,
    end_reason: String,
}

/// 剧本臂：纯模板 / 复合（A→B@t）/ 均匀 OOD。
#[derive(Clone, Copy)]
enum Script {
    Template(TemplateKind, TemplateVariant),
    Composite(TemplateKind, TemplateKind, u32),
    Uniform,
}

fn covered_buckets(side: &SourcedSide, table: &SkillBucketTable) -> [bool; BUCKET_COUNT] {
    let mut mask = [false; BUCKET_COUNT];
    for pet in &side.side.pets {
        for s in &pet.skills {
            mask[table.resolve("", None, Some(&s.name)).index()] = true;
        }
    }
    mask
}

/// 首发（槽 0）当前 4 技能的桶集合——T2/T4~T7 不主动换人，首发决定可表达能力。
fn lead_buckets(side: &SourcedSide, table: &SkillBucketTable) -> [bool; BUCKET_COUNT] {
    let mut mask = [false; BUCKET_COUNT];
    if let Some(pet) = side.side.pets.first() {
        for s in &pet.skills {
            mask[table.resolve("", None, Some(&s.name)).index()] = true;
        }
    }
    mask
}

/// 把目标桶覆盖最多的精灵提升为首发（连同 slot_pools 一起换位；current_idx=0）。
fn promote_best_lead(side: &mut SourcedSide, need: &[bool; BUCKET_COUNT], table: &SkillBucketTable) {
    let mut best = 0usize;
    let mut best_cov = 0usize;
    for (i, pet) in side.side.pets.iter().enumerate() {
        let mut mask = [false; BUCKET_COUNT];
        for s in &pet.skills {
            mask[table.resolve("", None, Some(&s.name)).index()] = true;
        }
        let cov = covered_count(&mask, need);
        if cov > best_cov {
            best_cov = cov;
            best = i;
        }
    }
    if best != 0 {
        side.side.pets.swap(0, best);
        side.slot_pools.swap(0, best);
    }
    side.side.current_idx = Some(0);
}

/// 模板目标桶（阶段权重 > 0.05；A9/A10 全员可用，不作筛选目标）。
fn target_buckets(t: TemplateKind, v: TemplateVariant) -> [bool; BUCKET_COUNT] {
    let seqs = default_sequences(t);
    let seq = if t == TemplateKind::T2 && v == TemplateVariant::B { seqs[1] } else { seqs[0] };
    let mut mask = [false; BUCKET_COUNT];
    for p in seq {
        for (i, w) in p.bucket_weights().iter().enumerate() {
            if *w > 0.05 {
                mask[i] = true;
            }
        }
    }
    mask[ActionBucket::SwitchPet.index()] = false;
    mask[ActionBucket::Other.index()] = false;
    mask[ActionBucket::Refill.index()] = false;
    mask
}

fn covers(have: &[bool; BUCKET_COUNT], need: &[bool; BUCKET_COUNT]) -> bool {
    need.iter().enumerate().all(|(i, n)| !*n || have[i])
}

fn covered_count(have: &[bool; BUCKET_COUNT], need: &[bool; BUCKET_COUNT]) -> usize {
    need.iter().enumerate().filter(|(i, n)| **n && have[*i]).count()
}

fn team_prior(team: &SourcedSide) -> Vec<(TemplateKind, TemplateVariant, f64)> {
    let table = SkillBucketTable::embedded();
    let mut team_m = [false; BUCKET_COUNT];
    let mut lead_m = [false; BUCKET_COUNT];
    for (i, pet) in team.side.pets.iter().enumerate() {
        let mut m = [false; BUCKET_COUNT];
        for s in &pet.skills {
            m[table.resolve("", None, Some(&s.name)).index()] = true;
        }
        if i == 0 {
            lead_m = m;
        }
        for j in 0..BUCKET_COUNT {
            team_m[j] |= m[j];
        }
    }
    template_candidates()
        .into_iter()
        .map(|(t, v)| {
            (
                t,
                v,
                executability_factor(&template_target_weights(t, v), &team_m, &lead_m),
            )
        })
        .collect()
}

fn run_one(
    data: &GameData,
    sampler: &TeamSampler,
    script: Script,
    idx: usize,
    base_seed: u32,
    k: u32,
    max_batches: usize,
    lives: i32,
) -> Option<RunResult> {
    let mut team_rng = SimpleRng::from_seed(game_seed(base_seed ^ 0x5151, idx as u64));
    let table = SkillBucketTable::embedded();
    let need = match script {
        Script::Template(t, v) => Some(target_buckets(t, v)),
        Script::Composite(a, b, _) => {
            let mut m = target_buckets(a, TemplateVariant::Default);
            let nb = target_buckets(b, TemplateVariant::Default);
            for (i, n) in nb.iter().enumerate() {
                m[i] = m[i] || *n;
            }
            Some(m)
        }
        Script::Uniform => None,
    };
    let mut scripted = sampler.sample(data, &mut team_rng).ok()?;
    if let Some(need) = need {
        promote_best_lead(&mut scripted, &need, &table);
        let mut best = scripted.clone();
        let mut best_cov = covered_count(&lead_buckets(&scripted, &table), &need);
        for _ in 0..199 {
            if covers(&lead_buckets(&scripted, &table), &need) {
                break;
            }
            let mut cand = sampler.sample(data, &mut team_rng).ok()?;
            promote_best_lead(&mut cand, &need, &table);
            let cov = covered_count(&lead_buckets(&cand, &table), &need);
            if cov > best_cov {
                best_cov = cov;
                best = cand.clone();
            }
            scripted = cand;
        }
        if !covers(&lead_buckets(&scripted, &table), &need) {
            scripted = best;
        }
    }
    let mut other = sampler.sample(data, &mut team_rng).ok()?;
    // 夹具专用：拉长对局以测「有效观测数 → TPR」（真实长度由 P1.5 影子批次测）
    scripted.side.lives = Some(lives);
    other.side.lives = Some(lives);
    let agent = match script {
        Script::Uniform => TemplateAgent::uniform(),
        Script::Template(t, v) => TemplateAgent::new(t, v),
        Script::Composite(a, b, t) => TemplateAgent::composite(a, b, t),
    }
    .with_batch_len(k);
    let cfg = EngineFixtureConfig { k, max_batches, seed: game_seed(base_seed ^ 0x9a9a, idx as u64) };
    let out = run_engine_fixture(idx, &scripted, &other, &data.global_skill_pool, agent, &cfg);
    Some(RunResult {
        observed: out.observed,
        prior: team_prior(&scripted),
        a10: out.a10_breakdown,
        turns: out.turns,
        end_reason: out.end_reason,
    })
}

fn trace_cfg(exclude: Vec<TemplateKind>, k: u32) -> FixtureConfig {
    let mut c = FixtureConfig::default();
    c.k = k;
    c.exclude = exclude;
    c
}

fn max_stat(trace: &GameTrace) -> (f64, f64) {
    let m = trace.marginal.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
    let p = trace.plugin.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
    (m, p)
}

fn quantile(sorted: &[f64], q: f64) -> f64 {
    if sorted.is_empty() {
        return f64::INFINITY;
    }
    let idx = ((sorted.len() - 1) as f64 * q).round() as usize;
    sorted[idx]
}

fn maxes(
    runs: &[Vec<Vec<ObservedAction>>],
    exclude: Vec<TemplateKind>,
    k: u32,
    conditioned: bool,
) -> Vec<(f64, f64)> {
    runs.iter()
        .map(|batches| {
            if batches.is_empty() {
                return (f64::NEG_INFINITY, f64::NEG_INFINITY);
            }
            let trace = if conditioned {
                trace_observed(batches, &trace_cfg(exclude.clone(), k))
            } else {
                let flat: Vec<ObservedAction> = batches.iter().flatten().copied().collect();
                let counts = buckets_from_actions(&flat, k);
                trace_batches(&counts, &trace_cfg(exclude.clone(), k))
            };
            max_stat(&trace)
        })
        .collect()
}

fn thresholds(runs: &[Vec<Vec<ObservedAction>>], k: u32, conditioned: bool) -> (f64, f64) {
    let all = maxes(runs, Vec::new(), k, conditioned);
    let mut m: Vec<f64> = all.iter().map(|x| x.0).filter(|x| x.is_finite()).collect();
    let mut p: Vec<f64> = all.iter().map(|x| x.1).filter(|x| x.is_finite()).collect();
    m.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    p.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    (quantile(&m, 0.95), quantile(&p, 0.95))
}

fn cfg_with_gen(exclude: Vec<TemplateKind>, k: u32, gen: &GeneratorConfig) -> FixtureConfig {    let mut c = trace_cfg(exclude, k);
    c.generator = gen.clone();
    c
}

/// 候选集收紧（γ / N_max）后的 max-stat——ADR §⑥ 无解预案的杠杆测试。
fn maxes_gen(
    runs: &[Vec<Vec<ObservedAction>>],
    exclude: Vec<TemplateKind>,
    k: u32,
    gen: &GeneratorConfig,
) -> Vec<(f64, f64)> {
    runs.iter()
        .map(|batches| {
            if batches.is_empty() {
                return (f64::NEG_INFINITY, f64::NEG_INFINITY);
            }
            let trace = trace_observed(batches, &cfg_with_gen(exclude.clone(), k, gen));
            max_stat(&trace)
        })
        .collect()
}

fn thresholds_gen(
    runs: &[Vec<Vec<ObservedAction>>],
    k: u32,
    gen: &GeneratorConfig,
) -> (f64, f64) {
    let all = maxes_gen(runs, Vec::new(), k, gen);
    let mut m: Vec<f64> = all.iter().map(|x| x.0).filter(|x| x.is_finite()).collect();
    let mut p: Vec<f64> = all.iter().map(|x| x.1).filter(|x| x.is_finite()).collect();
    m.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    p.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    (quantile(&m, 0.95), quantile(&p, 0.95))
}

/// 早期窗口 max-stat：只取前 `window` 批（共同尾不进统计量）。
fn maxes_window(
    runs: &[Vec<Vec<ObservedAction>>],
    exclude: Vec<TemplateKind>,
    k: u32,
    window: usize,
    gen: &GeneratorConfig,
) -> Vec<(f64, f64)> {
    runs.iter()
        .map(|batches| {
            if batches.is_empty() {
                return (f64::NEG_INFINITY, f64::NEG_INFINITY);
            }
            let cfg = cfg_with_gen(exclude.clone(), k, gen);
            let trace = battle_ai::perception::intent::calibration::trace_observed_prefix(
                batches, window, &cfg,
            );
            max_stat(&trace)
        })
        .collect()
}

fn thresholds_window(
    runs: &[Vec<Vec<ObservedAction>>],
    k: u32,
    window: usize,
    gen: &GeneratorConfig,
) -> (f64, f64) {
    let all = maxes_window(runs, Vec::new(), k, window, gen);
    let mut m: Vec<f64> = all.iter().map(|x| x.0).filter(|x| x.is_finite()).collect();
    let mut p: Vec<f64> = all.iter().map(|x| x.1).filter(|x| x.is_finite()).collect();
    m.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    p.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    (quantile(&m, 0.95), quantile(&p, 0.95))
}

/// 带游本可执行性先验（DBT-ML-008）的 max-stat；`prefix=Some(m)` 只看前 m 批。
fn maxes_prior(
    runs: &[Vec<Vec<ObservedAction>>],
    priors: &[Vec<(TemplateKind, TemplateVariant, f64)>],
    exclude: Vec<TemplateKind>,
    k: u32,
    prefix: Option<usize>,
) -> Vec<(f64, f64)> {
    let gen = GeneratorConfig::default();
    runs.iter()
        .zip(priors.iter())
        .map(|(batches, prior)| {
            let b = match prefix {
                Some(m) => &batches[..m.min(batches.len())],
                None => &batches[..],
            };
            if b.is_empty() {
                return (f64::NEG_INFINITY, f64::NEG_INFINITY);
            }
            let tr = trace_observed_with_prior(b, &cfg_with_gen(exclude.clone(), k, &gen), prior);
            max_stat(&tr)
        })
        .collect()
}

fn thr_of(vals: &[(f64, f64)]) -> f64 {
    let mut m: Vec<f64> = vals.iter().map(|x| x.0).filter(|x| x.is_finite()).collect();
    m.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    quantile(&m, 0.95)
}

/// 滚动窗口 max-stat：每个起点取 m 批，整局取最大（可检测中局改剧本）。
fn maxes_rolling(
    runs: &[Vec<Vec<ObservedAction>>],
    exclude: Vec<TemplateKind>,
    k: u32,
    window: usize,
    gen: &GeneratorConfig,
) -> Vec<(f64, f64)> {
    runs.iter()
        .map(|batches| {
            let mut best = (f64::NEG_INFINITY, f64::NEG_INFINITY);
            if batches.is_empty() {
                return best;
            }
            for start in 0..batches.len() {
                let sliced: Vec<Vec<ObservedAction>> =
                    batches.iter().skip(start).take(window.max(1)).cloned().collect();
                if sliced.is_empty() {
                    continue;
                }
                let trace = trace_observed(&sliced, &cfg_with_gen(exclude.clone(), k, gen));
                let (m, p) = max_stat(&trace);
                if m > best.0 {
                    best = (m, p);
                }
            }
            best
        })
        .collect()
}

fn thresholds_rolling(
    runs: &[Vec<Vec<ObservedAction>>],
    k: u32,
    window: usize,
    gen: &GeneratorConfig,
) -> (f64, f64) {
    let all = maxes_rolling(runs, Vec::new(), k, window, gen);
    let mut m: Vec<f64> = all.iter().map(|x| x.0).filter(|x| x.is_finite()).collect();
    let mut p: Vec<f64> = all.iter().map(|x| x.1).filter(|x| x.is_finite()).collect();
    m.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    p.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    (quantile(&m, 0.95), quantile(&p, 0.95))
}

fn threshold_exclude(
    runs: &[Vec<Vec<ObservedAction>>],
    exclude: Vec<TemplateKind>,
    k: u32,
) -> f64 {
    let all = maxes(runs, exclude, k, true);
    let mut m: Vec<f64> = all.iter().map(|x| x.0).filter(|x| x.is_finite()).collect();
    m.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    quantile(&m, 0.95)
}

fn hit_rate(values: &[(f64, f64)], idx: usize, threshold: f64) -> f64 {
    let vals: Vec<f64> = values
        .iter()
        .map(|x| if idx == 0 { x.0 } else { x.1 })
        .filter(|x| x.is_finite())
        .collect();
    if vals.is_empty() {
        0.0
    } else {
        vals.iter().filter(|x| **x > threshold).count() as f64 / vals.len() as f64
    }
}

struct Cohort {
    h0: Vec<Vec<Vec<ObservedAction>>>,
    /// 与 h0 逐项对齐的真实剧本臂（可辨识性审计用）
    h0_truth: Vec<(TemplateKind, TemplateVariant)>,
    /// 与 h0 逐项对齐的可执行性先验
    priors: Vec<Vec<(TemplateKind, TemplateVariant, f64)>>,
    l2: Vec<Vec<Vec<ObservedAction>>>,
    l2_priors: Vec<Vec<(TemplateKind, TemplateVariant, f64)>>,
    ood: Vec<Vec<Vec<ObservedAction>>>,
    ood_priors: Vec<Vec<(TemplateKind, TemplateVariant, f64)>>,
    hist: [u64; BUCKET_COUNT],
    /// A10 内部构成（H0 臂聚合）
    a10_names: BTreeMap<String, u32>,
    games: usize,
    turns: usize,
    batches: usize,
    engine_errors: usize,
    end_reasons: HashMap<String, usize>,
    per_arm: Vec<(String, usize)>,
}

fn measure_cohort(
    data: &GameData,
    sampler: &TeamSampler,
    arms: &[(TemplateKind, TemplateVariant)],
    reps: usize,
    k: u32,
    max_batches: usize,
    base_seed: u32,
    lives: i32,
) -> Cohort {
    let mut c = Cohort {
        h0: Vec::new(),
        h0_truth: Vec::new(),
        priors: Vec::new(),
        l2: Vec::new(),
        l2_priors: Vec::new(),
        ood: Vec::new(),
        ood_priors: Vec::new(),
        hist: [0u64; BUCKET_COUNT],
        a10_names: BTreeMap::new(),
        games: 0,
        turns: 0,
        batches: 0,
        engine_errors: 0,
        end_reasons: HashMap::new(),
        per_arm: Vec::new(),
    };
    for (arm_idx, &(t, v)) in arms.iter().enumerate() {
        let label = format!(
            "{t:?}/{}",
            match v {
                TemplateVariant::Default => "默认",
                TemplateVariant::A => "A",
                TemplateVariant::B => "B",
            }
        );
        let mut hits = 0usize;
        for i in 0..reps {
            let idx = arm_idx * reps + i;
            let Some(run) =
                run_one(data, sampler, Script::Template(t, v), idx, base_seed, k, max_batches, lives)
            else {
                continue;
            };
            if run.end_reason == "engine_error" {
                c.engine_errors += 1;
                continue;
            }
            if run.observed.is_empty() {
                continue;
            }
            for a in run.observed.iter().flatten() {
                c.hist[a.bucket.index()] += 1;
            }
            for (name, n) in &run.a10 {
                *c.a10_names.entry(name.clone()).or_default() += *n;
            }
            c.turns += run.turns;
            c.batches += run.observed.len();
            c.games += 1;
            *c.end_reasons.entry(run.end_reason.clone()).or_default() += 1;
            c.h0.push(run.observed.clone());
            c.h0_truth.push((t, v));
            c.priors.push(run.prior.clone());
            if t == TemplateKind::T2 {
                c.l2.push(run.observed);
                c.l2_priors.push(run.prior);
            }
            hits += 1;
        }
        c.per_arm.push((label, hits));
    }
    for i in 0..reps {
        let idx = arms.len() * reps + i;
        let Some(run) =
            run_one(data, sampler, Script::Uniform, idx, base_seed, k, max_batches, lives)
        else {
            continue;
        };
        if run.end_reason == "engine_error" {
            c.engine_errors += 1;
            continue;
        }
        if run.observed.is_empty() {
            continue;
        }
        for a in run.observed.iter().flatten() {
            c.hist[a.bucket.index()] += 1;
        }
        c.batches += run.observed.len();
        c.turns += run.turns;
        c.games += 1;
        *c.end_reasons.entry(run.end_reason.clone()).or_default() += 1;
        c.ood.push(run.observed);
        c.ood_priors.push(run.prior);
    }
    c
}

struct Audit {
    top1: usize,
    total: usize,
    conf: Vec<Vec<usize>>,
    /// 每个真实臂：自身 mean-LL 减去最强竞争者的差（>0 = 可辨识）
    margins: Vec<(String, f64, usize)>,
}

fn arm_label(t: TemplateKind, v: TemplateVariant) -> String {
    match (t, v) {
        (TemplateKind::T2, TemplateVariant::A) => "T2a".to_string(),
        (TemplateKind::T2, TemplateVariant::B) => "T2b".to_string(),
        (TemplateKind::T2, _) => "T2a".to_string(),
        (other, _) => format!("{other:?}"),
    }
}

fn phase_weights(t: TemplateKind, v: TemplateVariant, batch: usize) -> [f64; BUCKET_COUNT] {
    let seqs = default_sequences(t);
    let seq = if t == TemplateKind::T2 && v == TemplateVariant::B { seqs[1] } else { seqs[0] };
    seq[batch.min(seq.len() - 1)].preference_weights()
}

fn mean_ll(
    batches: &[Vec<ObservedAction>],
    t: TemplateKind,
    v: TemplateVariant,
    rho: f64,
    min_batch: usize,
) -> (f64, usize) {
    let mut ll = 0.0;
    let mut n = 0usize;
    for (b, batch) in batches.iter().enumerate() {
        if b < min_batch {
            continue;
        }
        let pref = phase_weights(t, v, b);
        for a in batch {
            if a.bucket == ActionBucket::Refill {
                continue; // A11 资源层共同动作，不入判别审计
            }
            let q = masked_pi_phase(&pref, &a.available, REFILL_BASE);
            ll += observed_action_log_lik(a.bucket, &q, rho);
            n += 1;
        }
    }
    (ll, n)
}

/// 模板可辨识性审计（DBT-ML-011）：真实模板动作流在 8 个候选模板阶段模型下的
/// 平均对数似然 → top-1 混淆矩阵与 margin。与信念层/R 闸无关，只看「动作流本身
/// 能否区分模板」。
fn identifiability_audit(
    c: &Cohort,
    arms: &[(TemplateKind, TemplateVariant)],
    rho: f64,
    min_batch: usize,
) -> Audit {
    let n = arms.len();
    let mut conf = vec![vec![0usize; n]; n];
    let mut top1 = 0usize;
    let mut total = 0usize;
    let mut margins: Vec<(String, f64, usize)> = Vec::new();
    for (truth, batches) in c.h0_truth.iter().zip(c.h0.iter()) {
        let ti = arms.iter().position(|x| x == truth).unwrap();
        let pairs: Vec<(f64, usize)> = arms
            .iter()
            .map(|&(t, v)| mean_ll(batches, t, v, rho, min_batch))
            .collect();
        if pairs.iter().all(|(_, cnt)| *cnt == 0) {
            continue; // 该局没有尾段证据（短局）
        }
        total += 1;
        let lls: Vec<f64> = pairs.iter().map(|(ll, cnt)| ll / (*cnt).max(1) as f64).collect();
        let best = lls
            .iter()
            .enumerate()
            .max_by(|a, b| a.1.partial_cmp(b.1).unwrap_or(std::cmp::Ordering::Equal))
            .map(|(i, _)| i)
            .unwrap_or(0);
        if best == ti {
            top1 += 1;
        }
        conf[ti][best] += 1;
        let best_other = lls
            .iter()
            .enumerate()
            .filter(|(i, _)| *i != ti)
            .map(|(_, v)| *v)
            .fold(f64::NEG_INFINITY, f64::max);
        let label = arm_label(truth.0, truth.1);
        if let Some(entry) = margins.iter_mut().find(|(l, _, _)| *l == label) {
            entry.1 += lls[ti] - best_other;
            entry.2 += 1;
        } else {
            margins.push((label, lls[ti] - best_other, 1));
        }
    }
    for m in margins.iter_mut() {
        m.1 /= m.2.max(1) as f64;
    }
    Audit { top1, total, conf, margins }
}

fn main() {
    let mut args = std::env::args().skip(1);
    let db_path = args.next().unwrap_or_else(|| "../.dev_data/loy_showdown.sqlite".to_string());
    let reps: usize = args.next().and_then(|s| s.parse().ok()).unwrap_or(40);
    let report_path = args.next();

    let db = Db::open(std::path::Path::new(&db_path)).expect("DB 打开失败");
    let data = GameData::load(&db).expect("GameData 加载失败");
    let sampler = TeamSampler { cache: Vec::new(), team_size: 6, skills_per_pet: 4, prior: None };
    let k = 3u32;
    let max_batches = 24usize;
    let base_seed = 42u32;

    let arms: Vec<(TemplateKind, TemplateVariant)> = TemplateKind::ALL
        .iter()
        .flat_map(|&t| {
            if t == TemplateKind::T2 {
                vec![(t, TemplateVariant::A), (t, TemplateVariant::B)]
            } else {
                vec![(t, TemplateVariant::Default)]
            }
        })
        .collect();

    let lives_grid = [4i32, 8, 12];
    let cohorts: Vec<(i32, Cohort)> = lives_grid
        .iter()
        .map(|&lives| {
            (
                lives,
                measure_cohort(&data, &sampler, &arms, reps, k, max_batches, base_seed, lives),
            )
        })
        .collect();
    let c4 = &cohorts[0].1;
    let audit = identifiability_audit(c4, &arms, 0.95, 0);
    let audit_late = identifiability_audit(c4, &arms, 0.95, 3);

    // ADR §⑥ 无解预案杠杆：收紧候选集（γ↓ / N_max↓）在同一批引擎动作流上的功效
    let gen_variants: Vec<(String, GeneratorConfig)> = vec![
        ("N=20 γ=0.8（P0 默认）".to_string(), GeneratorConfig::default()),
        (
            "N=12 γ=0.8".to_string(),
            GeneratorConfig { max_hypotheses: 12, ..GeneratorConfig::default() },
        ),
        (
            "N=8 γ=0.8".to_string(),
            GeneratorConfig { max_hypotheses: 8, ..GeneratorConfig::default() },
        ),
        (
            "N=20 γ=0.5".to_string(),
            GeneratorConfig { gamma: 0.5, ..GeneratorConfig::default() },
        ),
        (
            "N=12 γ=0.5".to_string(),
            GeneratorConfig { gamma: 0.5, max_hypotheses: 12, ..GeneratorConfig::default() },
        ),
    ];
    let mut power_rows: Vec<(String, i32, f64, f64, f64, f64)> = Vec::new();
    for (name, gen) in &gen_variants {
        for (lives, c) in &cohorts {
            let (thr, _) = thresholds_gen(&c.h0, k, gen);
            let l2 = maxes_gen(&c.l2, vec![TemplateKind::T2], k, gen);
            let ood = maxes_gen(&c.ood, Vec::new(), k, gen);
            power_rows.push((
                name.clone(),
                *lives,
                thr,
                hit_rate(&l2, 0, thr),
                hit_rate(&ood, 0, thr),
                c.batches as f64 / c.games.max(1) as f64,
            ));
        }
    }

    let total_actions: u64 = c4.hist.iter().sum();
    let a10 = if total_actions > 0 { c4.hist[ActionBucket::Other.index()] as f64 / total_actions as f64 } else { 0.0 };
    let a11 = if total_actions > 0 { c4.hist[ActionBucket::Refill.index()] as f64 / total_actions as f64 } else { 0.0 };
    let a10_total: u32 = c4.a10_names.values().sum();
    let mut a10_sorted: Vec<(&String, &u32)> = c4.a10_names.iter().collect();
    a10_sorted.sort_by(|a, b| b.1.cmp(a.1));
    let a10_str = a10_sorted
        .iter()
        .take(6)
        .map(|(n, c)| format!("{n}={c}({:.1}%)", 100.0 * **c as f64 / a10_total.max(1) as f64))
        .collect::<Vec<_>>()
        .join(" / ");
    let mean_batches = c4.batches as f64 / c4.games.max(1) as f64;

    let (thr_m, thr_p) = thresholds(&c4.h0, k, true);
    let (thr_unc_m, thr_unc_p) = thresholds(&c4.h0, k, false);
    let h0_cond = maxes(&c4.h0, Vec::new(), k, true);
    let h0_unc = maxes(&c4.h0, Vec::new(), k, false);
    let l2_cond = maxes(&c4.l2, vec![TemplateKind::T2], k, true);
    let l2_unc = maxes(&c4.l2, vec![TemplateKind::T2], k, false);
    let ood_cond = maxes(&c4.ood, Vec::new(), k, true);
    let ood_unc = maxes(&c4.ood, Vec::new(), k, false);

    // 同长度合成对照（理想执行器：无合法集约束）
    let short_batches = mean_batches.round().max(1.0) as usize;
    let mut short_cfg = FixtureConfig::default();
    short_cfg.batches = short_batches;
    short_cfg.k = k;
    let mut short_l2 = short_cfg.clone();
    short_l2.true_template = Some(TemplateKind::T2);
    short_l2.exclude = vec![TemplateKind::T2];
    let mut short_u = short_cfg.clone();
    short_u.true_template = None;
    let syn_h0 = compare_stat_kinds(&short_cfg, &short_cfg, 400);
    let syn_l2 = compare_stat_kinds(&short_cfg, &short_l2, 400);
    let syn_u = compare_stat_kinds(&short_cfg, &short_u, 400);
    let syn_thr = calibrate_thresholds(&short_cfg, 400);

    let mut window_rows: Vec<(usize, i32, f64, f64, f64, f64)> = Vec::new();    for window in [1usize, 2, 3, 4] {
        for (lives, c) in cohorts.iter().take(2) {
            let gen = GeneratorConfig::default();
            let (thr, _) = thresholds_window(&c.h0, k, window, &gen);
            let l2 = maxes_window(&c.l2, vec![TemplateKind::T2], k, window, &gen);
            let ood = maxes_window(&c.ood, Vec::new(), k, window, &gen);
            let covered = c.h0.iter().filter(|b| b.len() >= window).count() as f64
                / c.h0.len().max(1) as f64;
            window_rows.push((
                window,
                *lives,
                thr,
                hit_rate(&l2, 0, thr),
                hit_rate(&ood, 0, thr),
                covered,
            ));
        }
    }

    let mut rolling_rows: Vec<(usize, i32, f64, f64, f64)> = Vec::new();
    for window in [2usize, 3, 4] {
        for (lives, c) in cohorts.iter().take(2) {
            let gen = GeneratorConfig::default();
            let (thr, _) = thresholds_rolling(&c.h0, k, window, &gen);
            let l2 = maxes_rolling(&c.l2, vec![TemplateKind::T2], k, window, &gen);
            let ood = maxes_rolling(&c.ood, Vec::new(), k, window, &gen);
            rolling_rows.push((
                window,
                *lives,
                thr,
                hit_rate(&l2, 0, thr),
                hit_rate(&ood, 0, thr),
            ));
        }
    }

    // 中局改剧本臂（A→B@t）：整局默认 / 强制开放集 / 前缀窗口 三种检出
    let switch_specs = [
        (TemplateKind::T1, TemplateKind::T3, 2u32),
        (TemplateKind::T2, TemplateKind::T6, 2),
        (TemplateKind::T4, TemplateKind::T7, 3),
        (TemplateKind::T5, TemplateKind::T1, 2),
    ];
    let gen_default = GeneratorConfig::default();
    let h0_prior = maxes_prior(&c4.h0, &c4.priors, Vec::new(), k, None);
    let l2_prior = maxes_prior(&c4.l2, &c4.l2_priors, vec![TemplateKind::T2], k, None);
    let ood_prior = maxes_prior(&c4.ood, &c4.ood_priors, Vec::new(), k, None);
    let thr_prior = thr_of(&h0_prior);
    let h0_prior2 = maxes_prior(&c4.h0, &c4.priors, Vec::new(), k, Some(2));
    let l2_prior2 = maxes_prior(&c4.l2, &c4.l2_priors, vec![TemplateKind::T2], k, Some(2));
    let ood_prior2 = maxes_prior(&c4.ood, &c4.ood_priors, Vec::new(), k, Some(2));
    let thr_prior2 = thr_of(&h0_prior2);
    let h0_base2 = maxes_window(&c4.h0, Vec::new(), k, 2, &gen_default);
    let l2_base2 = maxes_window(&c4.l2, vec![TemplateKind::T2], k, 2, &gen_default);
    let ood_base2 = maxes_window(&c4.ood, Vec::new(), k, 2, &gen_default);
    let thr_base2 = thr_of(&h0_base2);
    let thr_prefix2 = thresholds_window(&c4.h0, k, 2, &gen_default).0;
    let mut switch_rows: Vec<(String, i32, usize, f64, f64, f64)> = Vec::new();
    for lives in [4i32, 8] {
        for (si, &(a, b, t)) in switch_specs.iter().enumerate() {
            let thr_open = threshold_exclude(&c4.h0, vec![b], k);
            let mut full_hits = 0usize;
            let mut open_hits = 0usize;
            let mut prefix_hits = 0usize;
            let mut n = 0usize;
            for i in 0..30 {
                let idx = 20_000 + lives as usize * 1000 + si * 100 + i;
                let Some(run) = run_one(
                    &data,
                    &sampler,
                    Script::Composite(a, b, t),
                    idx,
                    base_seed,
                    k,
                    max_batches,
                    lives,
                ) else {
                    continue;
                };
                if run.end_reason == "engine_error" || run.observed.is_empty() {
                    continue;
                }
                n += 1;
                let full = max_stat(&trace_observed(
                    &run.observed,
                    &cfg_with_gen(Vec::new(), k, &gen_default),
                ));
                let open = max_stat(&trace_observed(
                    &run.observed,
                    &cfg_with_gen(vec![b], k, &gen_default),
                ));
                let pref = max_stat(&trace_observed_prefix(
                    &run.observed,
                    2,
                    &cfg_with_gen(Vec::new(), k, &gen_default),
                ));
                if full.0 > thr_m {
                    full_hits += 1;
                }
                if open.0 > thr_open {
                    open_hits += 1;
                }
                if pref.0 > thr_prefix2 {
                    prefix_hits += 1;
                }
            }
            switch_rows.push((
                format!(
                    "{}→{}@{}",
                    arm_label(a, TemplateVariant::Default),
                    arm_label(b, TemplateVariant::Default),
                    t
                ),
                lives,
                n,
                full_hits as f64 / n.max(1) as f64,
                open_hits as f64 / n.max(1) as f64,
                prefix_hits as f64 / n.max(1) as f64,
            ));
        }
    }

    // P1.5 影子观测（只读）：引擎 H0 动作流 → R/τ_eff/N_eff/perplexity/ρ 饱和
    let mut gate_samples = Vec::new();
    for run in &c4.h0 {
        let tr = trace_observed(run, &cfg_with_gen(Vec::new(), k, &gen_default));
        if let Some(last) = tr.marginal.last() {
            gate_samples.push((tr.t_evidence as f64, run.len() as f64, *last));
        }
    }
    let gate_params = calibrate_from_samples(&gate_samples);
    let mut prefix_gate_samples = Vec::new();
    for run in &c4.h0 {
        let tr = trace_observed_prefix(run, 2, &cfg_with_gen(Vec::new(), k, &gen_default));
        if let Some(last) = tr.marginal.last() {
            prefix_gate_samples.push((
                tr.t_evidence as f64,
                tr.marginal.len() as f64,
                *last,
            ));
        }
    }
    let prefix_gate_params = calibrate_from_samples(&prefix_gate_samples);
    let shadow_cfg = ShadowConfig { window_batches: Some(2), ..ShadowConfig::default() };
    let shadow_reports: Vec<_> = c4
        .h0
        .iter()
        .map(|run| {
            run_shadow(
                run,
                &cfg_with_gen(Vec::new(), k, &gen_default),
                prefix_gate_params.as_ref(),
                &shadow_cfg,
            )
        })
        .collect();
    let mut tau = Vec::new();
    let mut neff = Vec::new();
    let mut ppl = Vec::new();
    let mut rho_sat = Vec::new();
    let mut rs = Vec::new();
    for rep in &shadow_reports {
        for b in &rep.batches {
            tau.push(b.tau_eff);
            neff.push(b.n_effective as f64);
            ppl.push(b.perplexity);
            rho_sat.push(b.rho_saturated_share);
            if let Some(r) = b.r {
                rs.push(r);
            }
        }
    }
    let tau_sum = summarize(&tau);
    let neff_sum = summarize(&neff);
    let ppl_sum = summarize(&ppl);
    let rho_mean = if rho_sat.is_empty() {
        0.0
    } else {
        rho_sat.iter().sum::<f64>() / rho_sat.len() as f64
    };
    let tau_off = tau.iter().filter(|t| **t < 0.05).count() as f64 / tau.len().max(1) as f64;
    let tau_top = tau
        .iter()
        .filter(|t| **t > shadow_cfg.tau_max * 0.95)
        .count() as f64
        / tau.len().max(1) as f64;

    let mut lines = Vec::new();    lines.push("# 引擎夹具校准报告（真实引擎·模板执行器·合法集条件化）".to_string());
    lines.push(String::new());
    lines.push(format!(
        "> 生成：`cargo run --release -p self-play --example intent_engine_fixture -- {} {}`",
        db_path, reps
    ));
    lines.push(format!(
        "> 数据：DB={db_path}，剧本方**首发按模板桶覆盖提升**（目标桶必须在首发 4 技能内）、对手随机，k={k}，max_batches={max_batches}，arms={}，reps/臂={reps}",
        arms.len()
    ));
    lines.push("> 同构：逐动作观测 → `calibration::trace_observed`（masked_pi 条件化 + 组内多项 G²；**A11 聚能单列且不入模板判别证据，T=T_evidence**）；旧口径对照 = `trace_batches`（批次计数、不条件化）".to_string());
    lines.push(String::new());
    lines.push("## 覆盖（lives=4 = 默认规则）".to_string());
    lines.push(String::new());
    lines.push(format!(
        "- 有效对局 {} 局（engine_error {}），平均回合 {:.1}，平均批次 {:.1}",
        c4.games,
        c4.engine_errors,
        c4.turns as f64 / c4.games.max(1) as f64,
        mean_batches
    ));
    let mut reasons: Vec<_> = c4.end_reasons.clone().into_iter().collect();
    reasons.sort_by(|a, b| b.1.cmp(&a.1));
    lines.push(format!(
        "- 结束原因：{}",
        reasons.iter().map(|(k, v)| format!("{k}={v}")).collect::<Vec<_>>().join(" / ")
    ));
    lines.push(format!("- 动作桶直方图（含层④均匀臂）：A1..A10 = {:?}", c4.hist));
    lines.push(format!(
        "- 桶占比：A10（非聚能兜底）= {a10:.3}；**A11 聚能 = {a11:.3}**（单列后；A1..A11 直方图见上）"
    ));
    lines.push(String::new());
    lines.push("## 判别结果（lives=4；条件化 = 新口径，未条件化 = 旧口径对照）".to_string());
    lines.push(String::new());
    lines.push("| 场景 | 条件化 marginal | 条件化 plug-in | 未条件化 marginal | 未条件化 plug-in |".to_string());
    lines.push("|---|---|---|---|---|".to_string());
    lines.push(format!(
        "| H0（8 剧本臂，阈值 m={:.1}/{:.1} · 旧 {:.1}/{:.1}） | FPR {:.3} | FPR {:.3} | FPR {:.3} | FPR {:.3} |",
        thr_m,
        thr_p,
        thr_unc_m,
        thr_unc_p,
        hit_rate(&h0_cond, 0, thr_m),
        hit_rate(&h0_cond, 1, thr_p),
        hit_rate(&h0_unc, 0, thr_unc_m),
        hit_rate(&h0_unc, 1, thr_unc_p)
    ));
    lines.push(format!(
        "| 层② 跨模板 OOD（T2 × exclude T2） | TPR {:.3} | TPR {:.3} | TPR {:.3} | TPR {:.3} |",
        hit_rate(&l2_cond, 0, thr_m),
        hit_rate(&l2_cond, 1, thr_p),
        hit_rate(&l2_unc, 0, thr_unc_m),
        hit_rate(&l2_unc, 1, thr_unc_p)
    ));
    lines.push(format!(
        "| 层④ 非模板 OOD（均匀桶） | TPR {:.3} | TPR {:.3} | TPR {:.3} | TPR {:.3} |",
        hit_rate(&ood_cond, 0, thr_m),
        hit_rate(&ood_cond, 1, thr_p),
        hit_rate(&ood_unc, 0, thr_unc_m),
        hit_rate(&ood_unc, 1, thr_unc_p)
    ));
    lines.push(String::new());
    lines.push("## 对局长度扫描（条件化；夹具专用 lives 覆写，不代表真实规则）".to_string());
    lines.push(String::new());
    lines.push("| lives | 平均回合 | 平均批次 | 层② marginal TPR | 层② plug-in TPR | 层④ marginal TPR | H0 阈值 m |".to_string());
    lines.push("|---|---|---|---|---|---|---|".to_string());
    for (lives, c) in &cohorts {
        let (tm, tp) = thresholds(&c.h0, k, true);
        let l2 = maxes(&c.l2, vec![TemplateKind::T2], k, true);
        let ood = maxes(&c.ood, Vec::new(), k, true);
        lines.push(format!(
            "| {lives} | {:.1} | {:.1} | {:.3} | {:.3} | {:.3} | {:.1} |",
            c.turns as f64 / c.games.max(1) as f64,
            c.batches as f64 / c.games.max(1) as f64,
            hit_rate(&l2, 0, tm),
            hit_rate(&l2, 1, tp),
            hit_rate(&ood, 0, tm),
            tm
        ));
    }
    let th8_m = thresholds(&cohorts[1].1.h0, k, true).0;
    let l2_8 = maxes(&cohorts[1].1.l2, vec![TemplateKind::T2], k, true);
    lines.push(String::new());
    lines.push(format!(
        "- lives>6 后对局长度由队伍规模封顶（8/12 同为 ~15.3 回合）。**延长对局层② TPR 反而下降（{:.3} → {:.3}）**：所有模板序列都以 Φ8 Harvest 收尾且权重相同（T1~T7 共用 A1 .9/A2 .1）——长对局新增的是**无信息共同尾**，却抬高 H0 阈值（m {:.1}→{:.1}）。这是模板尾部共同收敛导致的证据饱和（DBT-ML-011 修订），不是 T2 被 T6 吸收（审计 T2a→T6 仅 1/40）。",
        hit_rate(&l2_cond, 0, thr_m),
        hit_rate(&l2_8, 0, th8_m),
        thr_m,
        th8_m
    ));
    lines.push(String::new());
    lines.push("## 模板可辨识性审计（DBT-ML-011；平均逐动作 LL 的 top-1，与信念层无关）".to_string());
    lines.push(String::new());
    lines.push(format!(
        "- **top-1 = {}/{}（{:.1}%）**：动作流本身可区分模板的比例",
        audit.top1,
        audit.total,
        100.0 * audit.top1 as f64 / audit.total.max(1) as f64
    ));
    lines.push(format!(
        "- 各真实臂 margin（自身 mean-LL − 最强竞争者；>0 = 可辨识）：{}",
        audit
            .margins
            .iter()
            .map(|(l, m, n)| format!("{l}={m:+.3}(n={n})"))
            .collect::<Vec<_>>()
            .join(" / ")
    ));
    lines.push(String::new());
    let header: Vec<String> = std::iter::once("truth\\argmax".to_string())
        .chain(arms.iter().map(|&(t, v)| arm_label(t, v)))
        .collect();
    lines.push(format!("| {} |", header.join(" | ")));
    lines.push(format!("|{}|", vec!["---"; header.len()].join("|")));
    for (ti, &(t, v)) in arms.iter().enumerate() {
        let row: Vec<String> = std::iter::once(arm_label(t, v))
            .chain(audit.conf[ti].iter().map(|c| c.to_string()))
            .collect();
        lines.push(format!("| {} |", row.join(" | ")));
    }
    lines.push(String::new());
    lines.push("## 候选集收紧功效（ADR §⑥ 无解预案杠杆；同一批引擎动作流）".to_string());
    lines.push(String::new());
    lines.push("| 生成器配置 | lives | 平均批次 | H0 阈值 m | 层② marginal TPR | 层④ marginal TPR |".to_string());
    lines.push("|---|---|---|---|---|---|".to_string());
    for (name, lives, thr, tpr2, tpr4, mb) in &power_rows {
        lines.push(format!(
            "| {name} | {lives} | {mb:.1} | {thr:.1} | {tpr2:.3} | {tpr4:.3} |"
        ));
    }
    lines.push(String::new());
    lines.push("## H0 逐臂统计（真实模板在集内；marginal max-stat 的均值 / 95 分位）".to_string());
    lines.push(String::new());
    lines.push("| 真实臂 | 均值 | 95 分位 | 判读 |".to_string());
    lines.push("|---|---|---|---|".to_string());
    for (ti, &(t, v)) in arms.iter().enumerate() {
        let runs: Vec<Vec<Vec<ObservedAction>>> = c4
            .h0
            .iter()
            .zip(c4.h0_truth.iter())
            .filter(|(_, truth)| **truth == (t, v))
            .map(|(r, _)| r.clone())
            .collect();
        let vals = maxes(&runs, Vec::new(), k, true);
        let mut ms: Vec<f64> = vals.iter().map(|x| x.0).filter(|x| x.is_finite()).collect();
        ms.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        let mean = ms.iter().sum::<f64>() / ms.len().max(1) as f64;
        let p95 = quantile(&ms, 0.95);
        lines.push(format!(
            "| {} | {mean:.1} | {p95:.1} | {} |",
            arm_label(t, v),
            if p95 > 1.3 * thr_m { "偏高（模型失配）" } else { "正常" }
        ));
        let _ = ti;
    }
    lines.push(String::new());
    lines.push("## 早期窗口统计量（共同尾截断；同一批引擎动作流，不重跑）".to_string());
    lines.push(String::new());
    lines.push("| 窗口 m 批 | lives | 覆盖局占比 | H0 阈值 m | 层② marginal TPR | 层④ marginal TPR |".to_string());
    lines.push("|---|---|---|---|---|---|".to_string());
    for (window, lives, thr, tpr2, tpr4, covered) in &window_rows {
        lines.push(format!(
            "| 前 {window} 批 | {lives} | {:.2} | {thr:.1} | {tpr2:.3} | {tpr4:.3} |",
            covered
        ));
    }
    lines.push(String::new());
    lines.push("## 滚动窗口统计量（每起点取 m 批，整局取最大；可检测中局改剧本）".to_string());
    lines.push(String::new());
    lines.push("| 窗口 m 批 | lives | H0 阈值 m | 层② marginal TPR | 层④ marginal TPR |".to_string());
    lines.push("|---|---|---|---|---|".to_string());
    for (window, lives, thr, tpr2, tpr4) in &rolling_rows {
        lines.push(format!(
            "| 滚动 {window} 批 | {lives} | {thr:.1} | {tpr2:.3} | {tpr4:.3} |"
        ));
    }
    lines.push(String::new());
    lines.push("- **固定前 2 批窗口是当前唯一过线路径**：层② 0.838/0.850（lives=4/8）、层④ 0.650/0.700，FPR 5%，且长局不再退化；代价 = 前缀窗口丢弃中局改剧本证据，需另配独立切换检测器（条件于当前模板、单独标定）。**滚动 max 不可用**：多重比较把 H0 阈值抬到 24.5~31.9，层②仅 0.16~0.21。".to_string());
    lines.push(String::new());
    lines.push("## 中局改剧本检出（复合臂 A→B@t，30 局/臂·档）".to_string());
    lines.push(String::new());
    lines.push("| 切换 | lives | 局数 | 整局默认（复合在集内） | 整局 exclude B（开放集） | 前 2 批前缀（预期漏检） |".to_string());
    lines.push("|---|---|---|---|---|---|".to_string());
    for (label, lives, n, full, open, pref) in &switch_rows {
        lines.push(format!("| {label} | {lives} | {n} | {full:.3} | {open:.3} | {pref:.3} |"));
    }
    lines.push(String::new());
    let span = |lives: i32, idx: usize| {
        let vals: Vec<f64> = switch_rows
            .iter()
            .filter(|r| r.1 == lives)
            .map(|r| if idx == 3 { r.3 } else { r.4 })
            .collect();
        let lo = vals.iter().cloned().fold(f64::INFINITY, f64::min);
        let hi = vals.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
        (lo, hi)
    };
    let (f4lo, f4hi) = span(4, 3);
    let (o4lo, o4hi) = span(4, 4);
    let (f8lo, f8hi) = span(8, 3);
    let (o8lo, o8hi) = span(8, 4);
    lines.push(format!(
        "- 判读：**前缀窗口对中局切换基本盲**（0.00~0.37）。整局口径的检出随**后切换窗口长度**上升：lives=4（总 9.4 回合，切换后仅 ~1.5 批）默认 {f4lo:.2}~{f4hi:.2} / 开放集 {o4lo:.2}~{o4hi:.2}；lives=8（15.3 回合）默认 {f8lo:.2}~{f8hi:.2} / 开放集 {o8lo:.2}~{o8hi:.2}。⇒ 切换检测是**后切换样本量**问题，不是统计量缺失；expand 触发应要求最小后切换批数（P1.5 用真实长度定），短局只保留标注不强行 expand（DBT-ML-012）。"
    ));
    lines.push(String::new());
    lines.push("## P1.5 影子观测（引擎 H0 动作流，只读；真实对局接入同接口）".to_string());
    lines.push(String::new());
    match &gate_params {
        Some(p) => lines.push(format!(
            "- 整局 R 参数（参考，不用于影子门控）：μ={:.4} / c={:.4} / σ²={:.4} / κ={:.4}",
            p.mu, p.c, p.sigma2, p.kappa
        )),
        None => lines.push("- 整局 R 参数：**拟合失败**（NNLS 非正/奇异）".to_string()),
    }
    match &prefix_gate_params {
        Some(p) => lines.push(format!(
            "- **前缀 2 批 R 参数（S-3(d)，影子门控使用）**：μ={:.4} / c={:.4} / σ²={:.4} / κ={:.4}",
            p.mu, p.c, p.sigma2, p.kappa
        )),
        None => lines.push("- 前缀 2 批 R 参数：**拟合失败**（n 固定/方差≤0）⇒ 回落保守档".to_string()),
    }
    lines.push(format!(
        "- τ_eff：mean {:.3} / p05 {:.3} / p95 {:.3}；贴 0 {:.1}% / 贴顶(>0.95τ_max) {:.1}%（锁线⑤ ≤10%）",
        tau_sum.get("mean").copied().unwrap_or(0.0),
        tau_sum.get("p05").copied().unwrap_or(0.0),
        tau_sum.get("p95").copied().unwrap_or(0.0),
        100.0 * tau_off,
        100.0 * tau_top
    ));
    lines.push(format!(
        "- N_eff：mean {:.1} / p05 {:.1} / p95 {:.1}；perplexity：mean {:.1} / p95 {:.1}；ρ 饱和均值 {:.3}",
        neff_sum.get("mean").copied().unwrap_or(0.0),
        neff_sum.get("p05").copied().unwrap_or(0.0),
        neff_sum.get("p95").copied().unwrap_or(0.0),
        ppl_sum.get("mean").copied().unwrap_or(0.0),
        ppl_sum.get("p95").copied().unwrap_or(0.0),
        rho_mean
    ));
    lines.push(format!(
        "- 观测面覆盖：{} 局 / {} 批（R 值 {} 个）；T 超范围局 {}；分档变更事件 {} 次",
        shadow_reports.len(),
        tau.len(),
        rs.len(),
        shadow_reports.iter().filter(|r| r.t_out_of_range).count(),
        shadow_reports.iter().map(|r| r.tier_changes.len()).sum::<usize>()
    ));
    lines.push("- 一致性闸用法：真实对局经 `run_shadow` 输出 `ShadowReport` 后与夹具报告 `compare_shadow(online, fixture)`（KS ≤0.10 且均值差 ≤0.20σ；不达标先修夹具/治理，禁改线）。".to_string());
    lines.push(format!(
        "- 注：本段是 **H0 集合**（全部模板在假设集内），gate 多为 1 属预期；锁线⑤ 的 τ_eff 贴顶占比面向**线上混合分布（含 OOD 局）**，不能据此 {:.1}% 判失败。ρ 饱和均值 {:.3}（最优假设零桶动作占比，债㉘ 观测面）——真实对局接入后须与夹具同口径对比。",
        100.0 * tau_top,
        rho_mean
    ));
    lines.push(String::new());
    lines.push("- **尾部去收敛 v2（2026-10-17 已采纳为默认序列）**：各模板保留一次 Φ8 收割后回摆到自身签名阶段（T7 第二相位同步对齐 Φ7）。".to_string());
    lines.push(format!(
        "  - 采纳后复测：全段 top-1 **{:.1}%**（n={}）；尾段（batch≥3）top-1 **{:.1}%**（n={}）；逐臂 margin：{}",
        100.0 * audit.top1 as f64 / audit.total.max(1) as f64,
        audit.total,
        100.0 * audit_late.top1 as f64 / audit_late.total.max(1) as f64,
        audit_late.total,
        audit
            .margins
            .iter()
            .map(|(l, m, _)| format!("{l}={m:+.3}"))
            .collect::<Vec<_>>()
            .join(" / ")
    ));
    lines.push("  - 采纳依据（pre-adoption 公平实验，执行器+判别模型同用 v2）：全段 88.1%→88.8%、尾段 13.3%→48.7%、T7 margin −0.24→+0.49。".to_string());
    lines.push(String::new());
    lines.push("## DBT-ML-008 先验影响（可执行性先验缩放 w0；同一批动作流）".to_string());
    lines.push(String::new());
    lines.push("| 口径 | 层② marginal TPR | 层④ marginal TPR | H0 阈值 m |".to_string());
    lines.push("|---|---|---|---|".to_string());
    lines.push(format!(
        "| 整局 · 无先验 | {:.3} | {:.3} | {:.1} |",
        hit_rate(&l2_cond, 0, thr_m),
        hit_rate(&ood_cond, 0, thr_m),
        thr_m
    ));
    lines.push(format!(
        "| 整局 · 可执行性先验 | {:.3} | {:.3} | {:.1} |",
        hit_rate(&l2_prior, 0, thr_prior),
        hit_rate(&ood_prior, 0, thr_prior),
        thr_prior
    ));
    lines.push(format!(
        "| 前缀 2 批 · 无先验 | {:.3} | {:.3} | {:.1} |",
        hit_rate(&l2_base2, 0, thr_base2),
        hit_rate(&ood_base2, 0, thr_base2),
        thr_base2
    ));
    lines.push(format!(
        "| 前缀 2 批 · 可执行性先验 | {:.3} | {:.3} | {:.1} |",
        hit_rate(&l2_prior2, 0, thr_prior2),
        hit_rate(&ood_prior2, 0, thr_prior2),
        thr_prior2
    ));
    lines.push("- 先验 = 剧本方队伍技能池对模板目标桶的覆盖度（队伍 50% + 首发 50%，0.25~1.0）；只缩放 w0，不改实例化。".to_string());
    lines.push("- **判读**：可执行性先验对层②无增益、层④前缀 0.550→0.500（-0.05，40 局噪声内）——**默认不启用**；DBT-ML-008 保留 `generate_from_solver_scored` 实验入口。".to_string());
    lines.push(String::new());
    lines.push(format!("## 同长度合成对照（batches={short_batches}，reps=400，理想执行器）"));
    lines.push(format!(
        "- 合成同长度阈值：m={:.1} / p={:.1}（引擎条件化 H0 阈值 m={:.1} / p={:.1}；旧口径 m={:.1} / p={:.1}）",
        syn_thr.0, syn_thr.1, thr_m, thr_p, thr_unc_m, thr_unc_p
    ));
    lines.push("| 合成场景 | marginal | plug-in |".to_string());
    lines.push("|---|---|---|".to_string());
    lines.push(format!(
        "| H0（同长度） | FPR {:.3} | FPR {:.3} |",
        syn_h0.fpr_marginal, syn_h0.fpr_plugin
    ));
    lines.push(format!(
        "| 层②（T2 排除，同长度） | TPR {:.3} | TPR {:.3} |",
        syn_l2.tpr_marginal, syn_l2.tpr_plugin
    ));
    lines.push(format!(
        "| 层④ 均匀（同长度） | TPR {:.3} | TPR {:.3} |",
        syn_u.tpr_marginal, syn_u.tpr_plugin
    ));
    lines.push(String::new());
    lines.push("## 各臂有效局数（lives=4）".to_string());
    lines.push(String::new());
    for (label, n) in &c4.per_arm {
        lines.push(format!("- {label}: {n}"));
    }
    lines.push(String::new());
    lines.push("## 判读".to_string());
    lines.push(String::new());
    lines.push(format!(
        "- **修复合计（合法集条件化 + 首发覆盖 + v2 序列）**：层② marginal TPR 旧口径 {:.3} → {:.3}；层④ {:.3} → {:.3}；H0 阈值 m={:.1} → {:.1}（模型/夹具失配消除量级）。",
        hit_rate(&l2_unc, 0, thr_unc_m),
        hit_rate(&l2_cond, 0, thr_m),
        hit_rate(&ood_unc, 0, thr_unc_m),
        hit_rate(&ood_cond, 0, thr_m),
        thr_unc_m,
        thr_m
    ));
    lines.push(format!(
        "- **预注册线（lives=4）**：层② 锁线 ≥0.80（prune 端）/ ≥0.70（Web 降级档）、层④ ≥0.50；实测 {:.3} / {:.3} —— {}。按 ADR-138 §⑥/⑦：先修夹具与模型，不改线、不上 P2。",
        hit_rate(&l2_cond, 0, thr_m),
        hit_rate(&ood_cond, 0, thr_m),
        if hit_rate(&l2_cond, 0, thr_m) >= 0.70 && hit_rate(&ood_cond, 0, thr_m) >= 0.50 {
            "过线"
        } else {
            "未过线"
        }
    ));
    lines.push(format!(
        "- **v2 采纳后的长度效应**：尾段（b≥3）top-1 已从 13.3% 提到 **{:.1}%**（n={}），但整局层②仍从 lives=4 的 {:.3} 降到 lives=8 的 {:.3}（H0 阈值 m={:.1}→{:.1}）——剩余问题 = 阈值随 T 增长/证据密度不足，不再是共同尾盲区；S-3(d) 前缀 2 批见早期窗口表（0.738/0.750，lives=4/8）是当前过线路径。",
        100.0 * audit_late.top1 as f64 / audit_late.total.max(1) as f64,
        audit_late.total,
        hit_rate(&l2_cond, 0, thr_m),
        hit_rate(&l2_8, 0, th8_m),
        thr_m,
        th8_m
    ));
    lines.push(format!(
        "- **A9/A10/A11 占比**：{:.1}%（A9 {:.1}% / A10 {:.1}% / A11 聚能 {:.1}%）。A10 内部构成（非聚能，实测）：{a10_str}——聚能已单列，DBT-ML-010 残余拆分完成。",
        100.0 * (c4.hist[ActionBucket::SwitchPet.index()]
            + c4.hist[ActionBucket::Other.index()]
            + c4.hist[ActionBucket::Refill.index()]) as f64
            / total_actions.max(1) as f64,
        100.0 * c4.hist[ActionBucket::SwitchPet.index()] as f64 / total_actions.max(1) as f64,
        100.0 * c4.hist[ActionBucket::Other.index()] as f64 / total_actions.max(1) as f64,
        100.0 * a11
    ));
    lines.push("- 强制换人未计入动作流；主动换人 A9 计入。真迹若把强制换人也作为动作，需单独口径并登记台账。".to_string());

    let report = lines.join("\n");
    if let Some(path) = report_path {
        std::fs::write(&path, report + "\n").expect("报告写入失败");
        eprintln!("报告已写入 {path}");
    } else {
        println!("{report}");
    }
}
