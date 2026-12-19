//! 风格 teacher 最小证伪探针（2026-12-19，实验件，不改产品链路）。
//!
//! ## 当前实际实现效果
//! - 输入：`advisor_frozen/v1` 冻结决策点集（当前引擎生成）；可选 `advisor_eval/v1` 报告提供 oracle。
//! - 解题：重放冻结剧本，按 ADR-487 Batch B 同口径构建观测可见性 + 信念快照，采样 K 个
//!   对手隐藏配置世界；每个世界独立跑同预算 `MctsAgent`，得到每个候选动作的 K 个 Q 值。
//! - 三种风格（同一组 Q 分布上的不同取法；不是规则硬编码）：
//!   - 均衡 `balanced` = 世界加权均值；
//!   - 保守 `conservative` = 下侧尾部均值（最坏 `tail_alpha` 权重的加权平均，CVaR 下侧）；
//!   - 激进 `aggressive` = 上侧尾部均值（最好 `tail_alpha` 权重的加权平均，CVaR 上侧）。
//! - 输出：逐决策点动作表（K 世界 Q / 均值 / 方差 / 上下尾 / 三风格选择）+ 汇总
//!   （风格分歧、对 oracle 的 top1/regret、换人率、所选动作 Q 方差等）。
//! - 口径：冻结源状态为全知状态；信念世界输入只走观测可见性（不读隐藏真值）；世界预算按
//!   ADR-487 Batch B 口径跨 K 世界均分（不放大总预算）；无 `--oracle-report` 时不做 oracle 对照。
//! - 可选 teacher 导出（`--export-teacher-dir`）：按三风格分目录写 `teacher_label/v3` 兼容的
//!   `teacher_labels.jsonl` + `teacher_batch_manifest.json`：`policy_target` = 合法动作上
//!   `softmax(style_score / T)`（`--weights` 可注入校准权重）、`value_target` = 世界加权 MCTS
//!   根基线、`advantage` = 风格 Q 基准(mean/low/high) − value_target、`features` 全知 +
//!   `features_observed` 观测可见性特征；可直接喂 `tools/ml/train_teacher_student.py`。
//! - 不做：不改引擎/价值层/博弈层；不落产品默认配置；结果只作证伪/立项判断。

use std::collections::{BTreeMap, HashMap};
use std::io::{BufWriter, Write as _};
use std::path::PathBuf;

use anyhow::{anyhow, bail, Context, Result};
use clap::Parser;
use serde::Serialize;
use serde_json::{json, Value};

use battle_ai::deep_advisor::{action_id_for, legal_actions as project_legal_actions};
use battle_ai::enemy_model::EnemyModel;
use battle_ai::mcts_agent::MctsAgent;
use battle_ai::opponent_sampler::OpponentSamplerKind;
use battle_ai::perception::belief::prior_bundle::PriorBundle;
use battle_ai::perception::belief::snapshot::{
    build_belief_snapshot, BeliefSnapshotInput, DecisionKind, ObservedVisibility, VersionAnchors,
};
use battle_ai::perception::belief::world_sampler::{
    materialize_world_state, sample_belief_worlds, BeliefWorldConfig,
    DEFAULT_MAX_LINEUP_HYPOTHESES,
};
use battle_ai::rollout_policy::HeuristicRolloutPolicy;
use battle_core::engine::battle_engine::BattleEngine;
use battle_core::engine::legal_action_generator::LegalActionGenerator;
use battle_core::models::battle_action::{BattleAction, ACTION_SLOT_COUNT};
use battle_core::models::battle_state::BattleState;
use battle_core::state_encoder::StateEncoder;
use boundary_common::matchup_profile::{build_position_profile, PositionProfile};

use self_play::advisor_eval::{
    replay_frozen_game, reveals_from_visibility, FrozenBundle, FrozenDecision,
};
use self_play::db::Db;
use self_play::manifest;
use self_play::runner::default_type_resolver;
use self_play::style_policy::{
    aggregate_action_features, style_score_with_weights, QStats, StyleActionFeatures, StyleKind,
    StyleWeightSet, StyleWeights,
};
use self_play::teacher_label::{self, QualityBlock, TeacherSample};
use self_play::world_sampler::build_belief_domain;

#[derive(Debug, Parser)]
struct Args {
    /// `advisor_frozen/v1` JSON 路径。
    #[arg(long)]
    frozen: PathBuf,
    /// 种子库路径（构建信念世界合法域）。
    #[arg(long, default_value = ".dev_data/loy_showdown.sqlite")]
    db: PathBuf,
    /// 可选：`advisor_eval/v1` 报告（取 rows[].oracle 作对照）。
    #[arg(long)]
    oracle_report: Option<PathBuf>,
    /// 可选：使用率/阵容先验包（`prior_bundle/v1` JSON）；缺省 = 域均匀采样。
    #[arg(long)]
    prior: Option<PathBuf>,
    /// 可选：风格画像权重 JSON（`StyleWeightSet`）；缺省 = 当前默认权重（calibrated_v3）。
    #[arg(long)]
    weights: Option<PathBuf>,
    /// 可选：导出风格 teacher 标签目录（<dir>/<style>/teacher_labels.jsonl + manifest）。
    #[arg(long)]
    export_teacher_dir: Option<PathBuf>,
    /// 风格软标签温度（policy_target = softmax(style_score / T)；须 >0）。
    #[arg(long, default_value_t = 0.1)]
    policy_temperature: f64,
    /// ADR-505 §17 棋力标签温度（strength_policy_target = softmax(q_mean / T)；须 >0）。
    #[arg(long, default_value_t = 0.1)]
    strength_temperature: f64,
    /// 搜索 rollout 对手采样假设（random | aggressive | conservative）。
    #[arg(long, default_value = "random")]
    opponent_sampler: String,
    /// 信念世界数 K。
    #[arg(long, default_value_t = 5)]
    k: u32,
    /// 每决策点总迭代预算（跨 K 世界均分，不放大）。
    #[arg(long, default_value_t = 200)]
    iterations: u32,
    /// rollout 截断深度。
    #[arg(long, default_value_t = 20)]
    rollout_turns: u32,
    /// 尾部权重 alpha（保守=下侧 alpha，激进=上侧 alpha；0<(alpha)<=0.5）。
    #[arg(long, default_value_t = 0.3)]
    tail_alpha: f64,
    /// 探针基础种子（决策点/世界种子由它和决策 id/world_index 派生）。
    #[arg(long, default_value_t = 20261219)]
    seed: u32,
    /// 最多评估前 N 个决策点（0 = 全部）。
    #[arg(long, default_value_t = 0)]
    limit: usize,
    /// 输出 JSON 路径。
    #[arg(long)]
    out: PathBuf,
}

#[derive(Debug, Clone)]
struct SelectedState {
    decision: FrozenDecision,
    state: BattleState,
    resume_actions: Option<(BattleAction, BattleAction)>,
    visibility: ObservedVisibility,
    enemy_model: EnemyModel,
}

#[derive(Debug, Clone)]
struct OracleInfo {
    best_action_id: Option<String>,
    best_q: Option<f64>,
    action_q: HashMap<String, f64>,
}

#[derive(Debug, Clone, Serialize)]
struct ActionRowOut {
    action_id: String,
    label: String,
    is_switch: bool,
    /// 每个世界的 Q 值（世界无统计 = null）。
    q_worlds: Vec<Option<f64>>,
    /// 有统计的世界数。
    worlds_with_stats: usize,
    mean: Option<f64>,
    std: Option<f64>,
    cvar_low: Option<f64>,
    cvar_high: Option<f64>,
    worst: Option<f64>,
    best: Option<f64>,
    score_balanced: Option<f64>,
    score_conservative: Option<f64>,
    score_aggressive: Option<f64>,
    /// 该动作的 world 加权画像特征（与 StyleAgent 同口径；画像不可算 = null）。
    profile_features: Option<StyleActionFeatures>,
    /// oracle 报告中该动作的 Q（无 oracle / 动作缺失 = null）。
    oracle_q: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
struct StylePickOut {
    action_id: String,
    label: String,
    score: Option<f64>,
    mean: Option<f64>,
    std: Option<f64>,
    cvar_low: Option<f64>,
    cvar_high: Option<f64>,
    oracle_q: Option<f64>,
    oracle_regret: Option<f64>,
    oracle_top1: Option<bool>,
}

fn main() -> Result<()> {
    let args = Args::parse();
    if args.k == 0 {
        bail!("--k 必须 >= 1");
    }
    if args.iterations == 0 {
        bail!("--iterations 必须 >= 1");
    }
    if !(args.tail_alpha > 0.0 && args.tail_alpha <= 0.5) {
        bail!("--tail-alpha 必须在 (0, 0.5] 内");
    }
    if !(args.policy_temperature.is_finite() && args.policy_temperature > 0.0) {
        bail!("--policy-temperature 必须在 (0, +inf) 内");
    }
    if !(args.strength_temperature.is_finite() && args.strength_temperature > 0.0) {
        bail!("--strength-temperature 必须在 (0, +inf) 内");
    }
    let opponent_kind = OpponentSamplerKind::parse(&args.opponent_sampler)
        .ok_or_else(|| anyhow!("--opponent-sampler 非法 `{}`（只认 random/aggressive/conservative）", args.opponent_sampler))?;
    let weight_set: StyleWeightSet = match &args.weights {
        Some(p) => {
            let raw = std::fs::read_to_string(p)
                .with_context(|| format!("读取 weights JSON 失败: {}", p.display()))?;
            serde_json::from_str::<StyleWeightSet>(&raw)
                .with_context(|| format!("解析 weights JSON 失败: {}", p.display()))?
        }
        None => StyleWeightSet::prototype(),
    };

    let frozen_raw = std::fs::read_to_string(&args.frozen)
        .with_context(|| format!("读取冻结集失败: {}", args.frozen.display()))?;
    let bundle: FrozenBundle = serde_json::from_str(&frozen_raw)
        .with_context(|| format!("解析冻结集失败: {}", args.frozen.display()))?;
    let frozen_hash = manifest::fnv1a64(frozen_raw.as_bytes());

    let db = Db::open(&args.db)
        .with_context(|| format!("打开种子库失败: {}", args.db.display()))?;
    let domain = build_belief_domain(&db, &bundle.meta.db_hash)?;
    if domain.is_empty() {
        bail!("信念合法域为空（db_hash={}）", bundle.meta.db_hash);
    }

    let oracle_map = match &args.oracle_report {
        Some(p) => load_oracle_report(p)?,
        None => HashMap::new(),
    };

    let mut selected = collect_selected_states(&bundle)?;
    if args.limit > 0 && selected.len() > args.limit {
        selected.truncate(args.limit);
    }

    let (prior, prior_version) = match &args.prior {
        Some(p) => {
            let raw = std::fs::read_to_string(p)
                .with_context(|| format!("读取 prior 失败: {}", p.display()))?;
            let bundle_prior = PriorBundle::from_json(&raw).map_err(|issues| {
                let first = issues
                    .first()
                    .map(|i| format!("{}: {}", i.code, i.message))
                    .unwrap_or_default();
                anyhow!("prior 校验失败（{} 条问题；首个: {first}）", issues.len())
            })?;
            let hash = manifest::fnv1a64(raw.as_bytes());
            (
                Some(bundle_prior),
                Some(format!("prior_bundle/v1@{hash:016x}")),
            )
        }
        None => (None, None),
    };
    let anchors = VersionAnchors {
        engine_rev: bundle.meta.engine_rev.clone(),
        rules_hash: bundle.meta.rule_hash.clone(),
        db_hash: bundle.meta.db_hash.clone(),
        prior_version: prior_version.clone(),
        calibration_version: None,
    };

    let mut rows: Vec<Value> = Vec::new();
    let mut skipped: Vec<Value> = Vec::new();
    let mut style_oracle: BTreeMap<&'static str, Vec<(bool, f64)>> = BTreeMap::new();
    let mut style_chosen: BTreeMap<&'static str, Vec<(f64, f64, f64, bool)>> = BTreeMap::new();
    let mut pairwise_diff: BTreeMap<&'static str, usize> = BTreeMap::new();
    let mut distinct_hist: BTreeMap<usize, usize> = BTreeMap::new();
    let mut all_same = 0usize;
    let mut evaluated = 0usize;
    let mut fallback_count = 0usize;
    let mut worlds_used_vals: Vec<usize> = Vec::new();

    // 风格 teacher 导出：teacher_label/v3 兼容（独立目录 per style；追加软策略目标）。
    let export_styles = ["balanced", "conservative", "aggressive"];
    let export_identity: Option<(String, String, String)> = if args.export_teacher_dir.is_some() {
        Some((
            manifest::git_rev(),
            self_play::teacher_label::engine_rule_hash(),
            manifest::hash_file(&args.db).unwrap_or_else(|_| "unreadable".into()),
        ))
    } else {
        None
    };
    let mut export_writers: BTreeMap<&'static str, BufWriter<std::fs::File>> = BTreeMap::new();
    let mut export_counts: BTreeMap<&'static str, usize> = BTreeMap::new();
    let mut export_games: BTreeMap<&'static str, std::collections::BTreeSet<String>> =
        BTreeMap::new();
    if let Some(dir) = &args.export_teacher_dir {
        std::fs::create_dir_all(dir)?;
        for style_name in export_styles {
            let sdir = dir.join(style_name);
            std::fs::create_dir_all(&sdir)?;
            let f = std::fs::File::create(sdir.join("teacher_labels.jsonl"))?;
            export_writers.insert(style_name, BufWriter::new(f));
            export_counts.insert(style_name, 0);
            export_games.insert(style_name, std::collections::BTreeSet::new());
        }
    }

    for sel in &selected {
        let d = &sel.decision;
        let decision_seed = manifest::fnv1a64(
            format!("style_probe:{}:{}", args.seed, d.id).as_bytes(),
        );
        let decision_kind = DecisionKind::parse(&d.kind).unwrap_or(DecisionKind::ActionSelection);
        let snapshot = build_belief_snapshot(&BeliefSnapshotInput {
            state: &sel.state,
            side: d.side,
            decision_kind,
            revision: 0,
            anchors: &anchors,
            visibility: &sel.visibility,
            enemy_model: Some(&sel.enemy_model),
            team_belief: None,
            intent: None,
        });
        let world_cfg = BeliefWorldConfig {
            k: args.k,
            max_lineup_hypotheses: DEFAULT_MAX_LINEUP_HYPOTHESES,
        };
        let world_set = sample_belief_worlds(
            &snapshot,
            decision_seed,
            Some(&domain),
            prior.as_ref(),
            &world_cfg,
        );
        if world_set.fallback_reason.is_some() {
            fallback_count += 1;
            skipped.push(json!({
                "id": d.id,
                "reason": world_set.fallback_reason,
            }));
            continue;
        }

        let legal_ids: Vec<String> = project_legal_actions(&sel.state, d.side)
            .into_iter()
            .map(|a| a.action_id)
            .collect();
        let label_by_id: HashMap<String, String> = d
            .legal_actions
            .iter()
            .map(|a| (a.action_id.clone(), a.label.clone()))
            .collect();
        if legal_ids.is_empty() {
            skipped.push(json!({"id": d.id, "reason": "no_legal_actions"}));
            continue;
        }

        let k = world_set.worlds.len().max(1);
        let world_iters = split_budget(args.iterations, k);
        let weights_raw: Vec<f64> = world_set.worlds.iter().map(|w| w.weight).collect();
        let w_sum_all: f64 = weights_raw.iter().filter(|w| w.is_finite() && **w > 0.0).sum();
        if w_sum_all <= 0.0 {
            skipped.push(json!({"id": d.id, "reason": "zero_world_weight"}));
            continue;
        }
        let weights: Vec<f64> = weights_raw.iter().map(|w| w / w_sum_all).collect();

        // 每个世界独立搜索 → action_id → Q（仅 visits>0）；同时保留掩码状态与画像用于动作特征。
        let mut per_world: Vec<HashMap<String, f64>> = Vec::with_capacity(k);
        let mut world_detail: Vec<Value> = Vec::new();
        let mut world_search_failed = false;
        let engine = BattleEngine::new(None, None, default_type_resolver);
        let mut masked_states: Vec<BattleState> = Vec::with_capacity(k);
        let mut profiles: Vec<Option<PositionProfile>> = Vec::with_capacity(k);
        let mut baselines: Vec<Option<f64>> = Vec::with_capacity(k);
        for (i, world) in world_set.worlds.iter().enumerate() {
            let masked = materialize_world_state(&sel.state, d.side, world, &domain);
            let world_seed = manifest::fnv1a64(
                format!("style_probe:world:{:x}:{}", decision_seed, world.world_index).as_bytes(),
            );
            let mut agent = MctsAgent::new(
                opponent_kind.build(default_type_resolver),
                Some(Box::new(HeuristicRolloutPolicy::new(default_type_resolver))),
                0,
                args.rollout_turns.max(1),
                default_type_resolver,
            )
            .with_seed(world_seed)
            .without_frontier_heuristics();
            agent.seeded_iteration_budget = world_iters[i].max(1);
            let res = match &sel.resume_actions {
                Some((a0, a1)) => agent.search_with_stats_for_display_with_resume(
                    &masked,
                    d.side,
                    Some((a0.clone(), a1.clone())),
                ),
                None => agent.search_with_stats_for_display(&masked, d.side),
            };
            let Some((stats, baseline)) = res else {
                world_search_failed = true;
                break;
            };
            baselines.push(baseline);
            let mut q_map: HashMap<String, f64> = HashMap::new();
            let mut action_stats_json: BTreeMap<String, Value> = BTreeMap::new();
            for (action, st) in &stats {
                if st.visits == 0 {
                    continue;
                }
                let id = action_id_for(action);
                let q = st.total_reward / f64::from(st.visits);
                q_map.insert(id.clone(), q);
                action_stats_json.insert(
                    id,
                    json!({"visits": st.visits, "q": q}),
                );
            }
            // 画像/特征按掩码世界状态构建（与 StyleAgent 同口径）；如画像不可算则 None。
            profiles.push(build_position_profile(&masked, d.side, &engine));
            masked_states.push(masked);
            per_world.push(q_map);
            world_detail.push(json!({
                "world_index": world.world_index,
                "weight_raw": world.weight,
                "weight_norm": weights[i],
                "hash": world.hash,
                "hypothesis": world.hypothesis,
                "iterations": world_iters[i].max(1),
                "baseline": baseline,
                "actions": action_stats_json,
            }));
        }
        if world_search_failed {
            skipped.push(json!({"id": d.id, "reason": "world_search_no_stats"}));
            continue;
        }

        let oracle = oracle_map.get(&d.id);

        // 动作行（按合法集序；世界 Q 缺失 = null）。
        let mut action_rows: Vec<ActionRowOut> = Vec::with_capacity(legal_ids.len());
        for id in &legal_ids {
            let q_worlds: Vec<Option<f64>> = per_world
                .iter()
                .map(|m| m.get(id).copied())
                .collect();
            let pairs: Vec<(f64, f64)> = q_worlds
                .iter()
                .enumerate()
                .filter_map(|(i, q)| q.map(|v| (v, weights[i])))
                .collect();
            let stats = summarize_action(&pairs, args.tail_alpha);
            let profile_features = aggregate_action_features(
                &masked_states,
                d.side,
                &engine,
                &profiles,
                &weights,
                id,
            );
            action_rows.push(ActionRowOut {
                action_id: id.clone(),
                label: label_by_id.get(id).cloned().unwrap_or_else(|| id.clone()),
                // 只认换人动作；`resonance_only`（仅共鸣）不是换人。
                is_switch: id.starts_with("switch_pet"),
                q_worlds,
                worlds_with_stats: pairs.len(),
                mean: stats.mean,
                std: stats.std,
                cvar_low: stats.cvar_low,
                cvar_high: stats.cvar_high,
                worst: stats.worst,
                best: stats.best,
                score_balanced: stats.mean,
                score_conservative: stats.cvar_low,
                score_aggressive: stats.cvar_high,
                profile_features,
                oracle_q: oracle.and_then(|o| o.action_q.get(id).copied()),
            });
        }

        // 风格 teacher 导出（teacher_label/v3 兼容；三个风格各一份软标签）。
        if let Some(identity) = export_identity.as_ref() {
            let raw_actions = LegalActionGenerator.generate_actions(&sel.state, d.side);
            let raw_ids: Vec<String> = raw_actions.iter().map(action_id_for).collect();
            if raw_ids == legal_ids {
                let reveals = reveals_from_visibility(d.side, &sel.visibility);
                let features = StateEncoder.encode(&sel.state, d.side);
                let features_observed =
                    StateEncoder.encode_observed(&sel.state, d.side, &reveals, None);
                for style_kind in [
                    StyleKind::Balanced,
                    StyleKind::Conservative,
                    StyleKind::Aggressive,
                ] {
                    let style_name = style_kind.as_str();
                    let weights_for_style = weight_set.for_style(style_kind);
                    if let Some(sample) = build_style_teacher_sample(
                        style_kind,
                        &weights_for_style,
                        args.policy_temperature,
                        d,
                        &sel.state,
                        &raw_actions,
                        &action_rows,
                        &baselines,
                        &weights,
                        &features,
                        &features_observed,
                        evaluated as u32,
                        &args,
                        identity,
                    )? {
                        if let Some(w) = export_writers.get_mut(style_name) {
                            writeln!(w, "{}", serde_json::to_string(&sample)?)?;
                            *export_counts.get_mut(style_name).unwrap() += 1;
                            export_games
                                .get_mut(style_name)
                                .unwrap()
                                .insert(d.game_id.clone());
                        }
                    }
                }
            } else {
                eprintln!(
                    "[style-probe] 决策点 {} 合法动作投影不一致，跳过 teacher 导出",
                    d.id
                );
            }
        }

        let mut style_picks: BTreeMap<&'static str, StylePickOut> = BTreeMap::new();
        for style in ["balanced", "conservative", "aggressive"] {
            let pick = pick_action(&action_rows, style);
            let Some(row) = pick else {
                continue;
            };
            let oracle_q = oracle.and_then(|o| o.action_q.get(&row.action_id).copied());
            let oracle_regret = match (oracle.and_then(|o| o.best_q), oracle_q) {
                (Some(bq), Some(q)) => Some((bq - q).max(0.0)),
                _ => None,
            };
            let oracle_top1 = match (oracle.and_then(|o| o.best_action_id.as_deref()), oracle.and_then(|o| o.best_q), oracle_q) {
                (Some(best), Some(bq), Some(q)) => {
                    Some(row.action_id == best || (q - bq).abs() <= 1e-12)
                }
                _ => None,
            };
            style_chosen.entry(style).or_default().push((
                row.mean.unwrap_or(0.0),
                row.std.unwrap_or(0.0),
                row.cvar_low.unwrap_or(0.0),
                row.is_switch,
            ));
            if let (Some(top1), Some(reg)) = (oracle_top1, oracle_regret) {
                style_oracle.entry(style).or_default().push((top1, reg));
            }
            style_picks.insert(
                style,
                StylePickOut {
                    action_id: row.action_id.clone(),
                    label: row.label.clone(),
                    score: match style {
                        "balanced" => row.score_balanced,
                        "conservative" => row.score_conservative,
                        _ => row.score_aggressive,
                    },
                    mean: row.mean,
                    std: row.std,
                    cvar_low: row.cvar_low,
                    cvar_high: row.cvar_high,
                    oracle_q,
                    oracle_regret,
                    oracle_top1,
                },
            );
        }

        // 分歧统计。
        let b = style_picks.get("balanced").map(|x| x.action_id.as_str());
        let c = style_picks.get("conservative").map(|x| x.action_id.as_str());
        let a = style_picks.get("aggressive").map(|x| x.action_id.as_str());
        let mut distinct: Vec<&str> = [b, c, a].into_iter().flatten().collect();
        distinct.sort_unstable();
        distinct.dedup();
        *distinct_hist.entry(distinct.len()).or_default() += 1;
        if distinct.len() == 1 {
            all_same += 1;
        }
        for (name, pair) in [
            ("balanced_vs_conservative", (b, c)),
            ("balanced_vs_aggressive", (b, a)),
            ("conservative_vs_aggressive", (c, a)),
        ] {
            if pair.0 != pair.1 {
                *pairwise_diff.entry(name).or_default() += 1;
            }
        }

        evaluated += 1;
        worlds_used_vals.push(k);
        rows.push(json!({
            "id": d.id,
            "game_id": d.game_id,
            "kind": d.kind,
            "turn": d.turn,
            "side": d.side,
            "legal_count": legal_ids.len(),
            "snapshot_hash": snapshot.snapshot_hash,
            "effective_worlds": world_set.effective_worlds,
            "world_weights": weights,
            "worlds": world_detail,
            "actions": action_rows,
            "picks": style_picks,
            "oracle": oracle.map(|o| json!({
                "best_action_id": o.best_action_id,
                "best_q": o.best_q,
            })),
        }));
    }

    let summary = json!({
        "schema": "style_probe/v1",
        "frozen": args.frozen.to_string_lossy(),
        "frozen_hash": format!("{:016x}", frozen_hash),
        "config": {
            "k": args.k,
            "iterations": args.iterations,
            "rollout_turns": args.rollout_turns,
            "tail_alpha": args.tail_alpha,
            "seed": args.seed,
            "limit": args.limit,
            "prior": prior_version,
            "opponent_sampler": args.opponent_sampler,
            "strength_temperature": args.strength_temperature,
        },
        "summary": {
            "selected": selected.len(),
            "evaluated": evaluated,
            "skipped": skipped.len(),
            "fallback_world_decisions": fallback_count,
            "mean_worlds_used": mean_or_zero(&worlds_used_vals.iter().map(|&v| v as f64).collect::<Vec<_>>()),
            "distinct_picks_histogram": distinct_hist,
            "all_three_same": all_same,
            "pairwise_disagree": pairwise_diff,
            "style_oracle": summarize_oracle(&style_oracle),
            "style_chosen": summarize_chosen(&style_chosen),
        },
        "skipped": skipped,
        "rows": rows,
    });

    if let Some(parent) = args.out.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::write(&args.out, serde_json::to_string_pretty(&summary)? + "\n")?;

    let s = &summary["summary"];
    println!("[style-probe] evaluated={} skipped={} worlds={}×{}",
        s["evaluated"], s["skipped"], args.k, args.iterations);
    println!("[style-probe] distinct picks histogram: {}", s["distinct_picks_histogram"]);
    println!("[style-probe] all_same={} pairwise_disagree={}",
        s["all_three_same"], s["pairwise_disagree"]);
    println!("[style-probe] style_oracle: {}", s["style_oracle"]);
    println!("[style-probe] style_chosen: {}", s["style_chosen"]);
    println!("[style-probe] out={}", args.out.display());

    if let Some(dir) = &args.export_teacher_dir {
        for w in export_writers.values_mut() {
            w.flush()?;
        }
        let identity = export_identity.as_ref().expect("export identity");
        for style_name in export_styles {
            let style = match style_name {
                "balanced" => StyleKind::Balanced,
                "conservative" => StyleKind::Conservative,
                _ => StyleKind::Aggressive,
            };
            let weights = weight_set.for_style(style);
            let kept = *export_counts.get(style_name).unwrap_or(&0);
            let games = export_games
                .get(style_name)
                .map(|g| g.len())
                .unwrap_or(0);
            let manifest = json!({
                "batch_id": format!("style-teacher-{style_name}-s{}-g{}", args.seed, kept),
                "schema_version": teacher_label::SCHEMA_VERSION,
                "seed": args.seed,
                "games": games,
                "threads": 1,
                "capture_stride": 0,
                "label_sides": [0, 1],
                "source": "style_teacher",
                "style": style_name,
                "ratio_real_selfplay": "0:100",
                "engine_git_sha": identity.0.clone(),
                "engine_rule_hash": identity.1.clone(),
                "rule_table_hash": identity.2.clone(),
                "evaluator_version": "style_teacher/v1",
                "encoder_version": StateEncoder::K_ENCODER_VERSION,
                "feature_dim": StateEncoder::K_TOTAL_DIMENSION,
                "action_slot_count": ACTION_SLOT_COUNT,
                "embedding": "type_placeholder",
                "features_mode": "both",
                "filter_policy": "sentinel",
                "policy_temperature": args.policy_temperature,
                "strength_temperature": args.strength_temperature,
                "opponent_sampler": args.opponent_sampler,
                "weights": weights,
                "frozen_hash": format!("{frozen_hash:016x}"),
                "counts": {
                    "captured_decision_points": evaluated,
                    "samples_kept": kept,
                    "filter_rows": 0,
                },
                "notes": [
                    "ADR-505 priority4 pilot：冻结决策点状态 + 风格多世界 Q/画像特征 → 软策略目标；features_observed 为观测可见性特征；非产品默认。",
                    "value_target=世界加权 MCTS 根基线；advantage=风格 Q 基准(mean/low/high)−value_target；policy_target=softmax(style_score/T) 仅在合法动作候选上。",
                    "ADR-505 §17：strength_policy_target=softmax(q_mean/strength_temperature)（不混风格权重/尾 Q，风格仅作条件/style_id；用于棋力 student）。"
                ],
            });
            let sdir = dir.join(style_name);
            std::fs::write(
                sdir.join("teacher_batch_manifest.json"),
                serde_json::to_string_pretty(&manifest)? + "\n",
            )?;
        }
        println!(
            "[style-probe] export teacher dir={} (samples balanced={} conservative={} aggressive={})",
            dir.display(),
            export_counts.get("balanced").copied().unwrap_or(0),
            export_counts.get("conservative").copied().unwrap_or(0),
            export_counts.get("aggressive").copied().unwrap_or(0),
        );
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn build_style_teacher_sample(
    style: StyleKind,
    weights: &StyleWeights,
    temperature: f64,
    decision: &FrozenDecision,
    state: &BattleState,
    raw_actions: &[BattleAction],
    action_rows: &[ActionRowOut],
    baselines: &[Option<f64>],
    world_weights: &[f64],
    features: &[f64],
    features_observed: &[f64],
    export_idx: u32,
    args: &Args,
    identity: &(String, String, String),
) -> Result<Option<TeacherSample>> {
    if raw_actions.is_empty() {
        return Ok(None);
    }
    let row_by_id: HashMap<&str, &ActionRowOut> = action_rows
        .iter()
        .map(|r| (r.action_id.as_str(), r))
        .collect();
    let mut candidates = Vec::with_capacity(raw_actions.len());
    let mut ids = Vec::with_capacity(raw_actions.len());
    for action in raw_actions {
        let id = action_id_for(action);
        if !row_by_id.contains_key(id.as_str()) {
            return Ok(None);
        }
        candidates.push(teacher_label::encode_action(action, state, decision.side));
        ids.push(id);
    }
    let mut scores = Vec::with_capacity(ids.len());
    let mut q_bases = Vec::with_capacity(ids.len());
    let mut strength_scores = Vec::with_capacity(ids.len());
    for id in &ids {
        let row = row_by_id[id.as_str()];
        let mean = row.mean.unwrap_or(0.0);
        // ADR-505 §17 棋力标签：只认世界加权 mean Q（不混风格权重/尾 Q、不随风格变化）。
        strength_scores.push(mean);
        let q = QStats {
            mean,
            low: row.cvar_low.unwrap_or(mean),
            high: row.cvar_high.unwrap_or(mean),
        };
        let q_base = match style {
            StyleKind::Balanced => q.mean,
            StyleKind::Conservative => q.low,
            StyleKind::Aggressive => q.high,
        };
        let score = match row.profile_features.as_ref() {
            Some(f) => style_score_with_weights(style, weights, q, f),
            None => mean,
        };
        scores.push(score);
        q_bases.push(q_base);
    }
    let max_score = scores.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    let raw_exp: Vec<f64> = scores
        .iter()
        .map(|s| ((s - max_score) / temperature).exp())
        .collect();
    let sum_exp: f64 = raw_exp.iter().sum();
    let policy: Vec<f64> = if sum_exp.is_finite() && sum_exp > 0.0 {
        raw_exp.iter().map(|e| e / sum_exp).collect()
    } else {
        vec![1.0 / scores.len() as f64; scores.len()]
    };
    // 棋力 softmax（与风格软标签同候选顺序；风格只作条件，不混入 strength 目标）。
    let max_strength = strength_scores
        .iter()
        .copied()
        .fold(f64::NEG_INFINITY, f64::max);
    let strength_exp: Vec<f64> = strength_scores
        .iter()
        .map(|q| ((q - max_strength) / args.strength_temperature).exp())
        .collect();
    let strength_sum: f64 = strength_exp.iter().sum();
    let strength_policy: Vec<f64> = if strength_sum.is_finite() && strength_sum > 0.0 {
        strength_exp.iter().map(|e| e / strength_sum).collect()
    } else {
        vec![1.0 / strength_scores.len() as f64; strength_scores.len()]
    };
    let mut b_w = 0.0;
    let mut b_v = 0.0;
    for (i, b) in baselines.iter().enumerate() {
        if let Some(v) = b {
            let w = world_weights.get(i).copied().unwrap_or(0.0);
            if w.is_finite() && w > 0.0 {
                b_w += w;
                b_v += w * v;
            }
        }
    }
    let value_target = if b_w > 0.0 {
        (b_v / b_w).clamp(0.0, 1.0)
    } else {
        0.5
    };
    let advantage: Vec<f64> = q_bases.iter().map(|q| *q - value_target).collect();
    let top_k = teacher_label::top_k_entries(&policy, 3);
    let strength_top_k = teacher_label::top_k_entries(&strength_policy, 3);
    let sample_id = teacher_label::sample_id(
        &decision.game_id,
        export_idx,
        &identity.0,
        &identity.1,
    );
    Ok(Some(TeacherSample {
        schema_version: teacher_label::SCHEMA_VERSION.to_string(),
        sample_id,
        source: format!("style_teacher:{}", style.as_str()),
        game_id: decision.game_id.clone(),
        decision_idx: export_idx,
        turn_no: decision.turn.max(0) as u32,
        root_side: if decision.side == 0 {
            "my".to_string()
        } else {
            "enemy".to_string()
        },
        root_side_idx: decision.side as u8,
        state_fingerprint: decision.state_fingerprint_hash.clone(),
        candidates,
        policy_target: policy,
        top_k,
        strength_policy_target: Some(strength_policy),
        strength_top_k: Some(strength_top_k),
        style_id: Some(style.as_str().to_string()),
        value_target,
        advantage,
        features: features.to_vec(),
        features_observed: Some(features_observed.to_vec()),
        filter_policy: Some("sentinel".to_string()),
        encoder_version: StateEncoder::K_ENCODER_VERSION.to_string(),
        action_slot_count: ACTION_SLOT_COUNT,
        engine_git_sha: identity.0.clone(),
        engine_rule_hash: identity.1.clone(),
        rule_table_hash: identity.2.clone(),
        evaluator_version: "style_teacher/v1".to_string(),
        budget: "short".to_string(),
        calibrates_ref: None,
        seeds: vec![args.seed as u64],
        iterations: args.iterations,
        max_depth: args.rollout_turns.min(u16::MAX as u32) as u16,
        elapsed_ms: 0,
        quality: QualityBlock {
            dual_arm_gap: None,
            kl_stability: None,
            budget_diff: None,
            gates: 0b0011_1111,
            pruned: false,
        },
        human_ref: None,
        human_verdict: "unverified".to_string(),
    }))
}

fn collect_selected_states(bundle: &FrozenBundle) -> Result<Vec<SelectedState>> {
    let mut by_game: HashMap<&str, Vec<usize>> = HashMap::new();
    for (i, d) in bundle.decisions.iter().enumerate() {
        by_game.entry(d.game_id.as_str()).or_default().push(i);
    }
    let mut slots: Vec<Option<SelectedState>> = (0..bundle.decisions.len()).map(|_| None).collect();
    for game in &bundle.source_games {
        let Some(indices) = by_game.get(game.game_id.as_str()) else {
            continue;
        };
        let mut wanted: HashMap<(usize, String, usize), usize> = HashMap::new();
        for &i in indices {
            let d = &bundle.decisions[i];
            wanted.insert((d.op_index, d.kind.clone(), d.side), i);
        }
        let mut matched = 0usize;
        let mut mismatch: Option<String> = None;
        replay_frozen_game(game, &bundle.global_pool, |visit| {
            let key = (visit.op_index, visit.kind.to_string(), visit.side);
            let Some(&idx) = wanted.get(&key) else {
                return Ok(());
            };
            let d = &bundle.decisions[idx];
            let cur_ids: Vec<String> = project_legal_actions(visit.state, visit.side)
                .into_iter()
                .map(|a| a.action_id)
                .collect();
            let stored_ids: Vec<String> = d.legal_actions.iter().map(|a| a.action_id.clone()).collect();
            if cur_ids != stored_ids {
                mismatch = Some(format!("决策点 {} 合法集与冻结记录不一致", d.id));
                return Err("legal_action_mismatch".into());
            }
            let resume = visit
                .resume_actions
                .as_ref()
                .map(|p| (p[0].clone(), p[1].clone()));
            slots[idx] = Some(SelectedState {
                decision: d.clone(),
                state: visit.state.clone(),
                resume_actions: resume,
                visibility: visit.visibility.clone(),
                enemy_model: visit.enemy_model.clone(),
            });
            matched += 1;
            Ok(())
        })
        .map_err(|e| {
            anyhow!(
                "重放 {} 失败: {}{}",
                game.game_id,
                e,
                mismatch
                    .as_ref()
                    .map(|m| format!("（{m}）"))
                    .unwrap_or_default()
            )
        })?;
        if matched != indices.len() {
            bail!(
                "{} 只匹配到 {matched}/{} 个选中决策点",
                game.game_id,
                indices.len()
            );
        }
    }
    let mut out = Vec::with_capacity(bundle.decisions.len());
    for (i, slot) in slots.into_iter().enumerate() {
        out.push(slot.ok_or_else(|| anyhow!("决策点 {} 未被重放匹配到", bundle.decisions[i].id))?);
    }
    Ok(out)
}

fn load_oracle_report(path: &PathBuf) -> Result<HashMap<String, OracleInfo>> {
    let raw = std::fs::read_to_string(path)
        .with_context(|| format!("读取 oracle 报告失败: {}", path.display()))?;
    let v: Value = serde_json::from_str(&raw)?;
    let rows = v
        .get("rows")
        .and_then(|r| r.as_array())
        .ok_or_else(|| anyhow!("oracle 报告缺 rows 数组"))?;
    let mut out = HashMap::new();
    for row in rows {
        let Some(id) = row.get("id").and_then(|x| x.as_str()) else {
            continue;
        };
        let oracle = row.get("oracle");
        let best_action_id = oracle
            .and_then(|o| o.get("best_action_id"))
            .and_then(|x| x.as_str())
            .map(|s| s.to_string());
        let best_q = oracle.and_then(|o| o.get("best_q")).and_then(|x| x.as_f64());
        let mut action_q = HashMap::new();
        if let Some(arr) = oracle.and_then(|o| o.get("actions")).and_then(|x| x.as_array()) {
            for a in arr {
                let id_a = a.get("action_id").and_then(|x| x.as_str());
                let visits = a.get("visits").and_then(|x| x.as_u64()).unwrap_or(0);
                let q = a.get("q").and_then(|x| x.as_f64());
                if let (Some(id_a), Some(q)) = (id_a, q) {
                    if visits > 0 {
                        action_q.insert(id_a.to_string(), q);
                    }
                }
            }
        }
        out.insert(
            id.to_string(),
            OracleInfo {
                best_action_id,
                best_q,
                action_q,
            },
        );
    }
    Ok(out)
}

fn split_budget(total: u32, k: usize) -> Vec<u32> {
    let k = k.max(1);
    let base = total / k as u32;
    let rem = total % k as u32;
    (0..k)
        .map(|i| base + if (i as u32) < rem { 1 } else { 0 })
        .collect()
}

#[derive(Debug, Default)]
struct ActionSummary {
    mean: Option<f64>,
    std: Option<f64>,
    cvar_low: Option<f64>,
    cvar_high: Option<f64>,
    worst: Option<f64>,
    best: Option<f64>,
}

/// 对单个动作的（Q, 权重）对做统计；权重在「该动作有统计的世界」内重新归一。
fn summarize_action(pairs: &[(f64, f64)], tail_alpha: f64) -> ActionSummary {
    if pairs.is_empty() {
        return ActionSummary::default();
    }
    let w_sum: f64 = pairs.iter().map(|(_, w)| *w).filter(|w| w.is_finite() && *w > 0.0).sum();
    if w_sum <= 0.0 {
        return ActionSummary::default();
    }
    let mut norm: Vec<(f64, f64)> = pairs
        .iter()
        .filter(|(_, w)| w.is_finite() && *w > 0.0)
        .map(|(q, w)| (*q, *w / w_sum))
        .collect();
    let mean = norm.iter().map(|(q, p)| q * p).sum::<f64>();
    let var = norm.iter().map(|(q, p)| p * (q - mean).powi(2)).sum::<f64>();
    let std = var.max(0.0).sqrt();
    let worst = norm.iter().map(|(q, _)| *q).fold(f64::INFINITY, f64::min);
    let best = norm.iter().map(|(q, _)| *q).fold(f64::NEG_INFINITY, f64::max);

    norm.sort_by(|a, b| a.0.total_cmp(&b.0));
    let cvar_low = weighted_tail(&norm, tail_alpha, true);
    let cvar_high = weighted_tail(&norm, tail_alpha, false);
    ActionSummary {
        mean: Some(mean),
        std: Some(std),
        cvar_low,
        cvar_high,
        worst: Some(worst),
        best: Some(best),
    }
}

/// 加权尾部均值：lower=true 取最小 alpha 权重部分；否则取最大 alpha 权重部分（输入已按 Q 升序）。
fn weighted_tail(sorted_asc: &[(f64, f64)], alpha: f64, lower: bool) -> Option<f64> {
    let total_w: f64 = sorted_asc.iter().map(|(_, p)| *p).sum();
    if total_w <= 0.0 {
        return None;
    }
    let target = total_w * alpha.clamp(1e-9, 0.5);
    let iter: Vec<(f64, f64)> = if lower {
        sorted_asc.to_vec()
    } else {
        sorted_asc.iter().rev().copied().collect()
    };
    let mut acc_w = 0.0;
    let mut acc_q = 0.0;
    for (q, p) in iter {
        if p <= 0.0 {
            continue;
        }
        let take = p.min(target - acc_w);
        if take <= 0.0 {
            break;
        }
        acc_q += q * take;
        acc_w += take;
        if acc_w >= target - 1e-12 {
            break;
        }
    }
    if acc_w <= 0.0 {
        None
    } else {
        Some(acc_q / acc_w)
    }
}

fn pick_action<'a>(rows: &'a [ActionRowOut], style: &str) -> Option<&'a ActionRowOut> {
    let score_of = |r: &ActionRowOut| -> Option<f64> {
        match style {
            "balanced" => r.score_balanced,
            "conservative" => r.score_conservative,
            _ => r.score_aggressive,
        }
    };
    rows.iter()
        .filter(|r| score_of(r).is_some())
        .max_by(|x, y| {
            let sx = score_of(x).unwrap();
            let sy = score_of(y).unwrap();
            sx.total_cmp(&sy)
                .then_with(|| {
                    x.mean
                        .unwrap_or(f64::NEG_INFINITY)
                        .total_cmp(&y.mean.unwrap_or(f64::NEG_INFINITY))
                })
                .then_with(|| y.action_id.cmp(&x.action_id))
        })
}

fn mean_or_zero(vals: &[f64]) -> f64 {
    if vals.is_empty() {
        0.0
    } else {
        vals.iter().sum::<f64>() / vals.len() as f64
    }
}

fn summarize_oracle(
    map: &BTreeMap<&'static str, Vec<(bool, f64)>>,
) -> Value {
    let mut out = serde_json::Map::new();
    for (style, vals) in map {
        let n = vals.len();
        let hits = vals.iter().filter(|(t, _)| *t).count();
        let mean_regret = if n == 0 {
            None
        } else {
            Some(vals.iter().map(|(_, r)| *r).sum::<f64>() / n as f64)
        };
        out.insert(
            (*style).to_string(),
            json!({
                "n": n,
                "top1": if n == 0 { None } else { Some(hits as f64 / n as f64) },
                "mean_regret": mean_regret,
            }),
        );
    }
    Value::Object(out)
}

fn summarize_chosen(
    map: &BTreeMap<&'static str, Vec<(f64, f64, f64, bool)>>,
) -> Value {
    let mut out = serde_json::Map::new();
    for (style, vals) in map {
        let n = vals.len();
        let mean_q = mean_or_zero(&vals.iter().map(|(m, _, _, _)| *m).collect::<Vec<_>>());
        let mean_std = mean_or_zero(&vals.iter().map(|(_, s, _, _)| *s).collect::<Vec<_>>());
        let mean_low = mean_or_zero(&vals.iter().map(|(_, _, l, _)| *l).collect::<Vec<_>>());
        let switch_rate = if n == 0 {
            0.0
        } else {
            vals.iter().filter(|(_, _, _, sw)| *sw).count() as f64 / n as f64
        };
        out.insert(
            (*style).to_string(),
            json!({
                "n": n,
                "chosen_mean_q": mean_q,
                "chosen_std": mean_std,
                "chosen_cvar_low": mean_low,
                "switch_rate": switch_rate,
            }),
        );
    }
    Value::Object(out)
}
