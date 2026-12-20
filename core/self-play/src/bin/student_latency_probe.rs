//! `student_latency_probe`：ADR-505 §18.17 预登记延迟探针（零行为改动，仅测量）。
//!
//! 在冻结决策集（`advisor_frozen/v1`，默认 formal_prior_v21 的 10×300=3000 决策）上，
//! 单线程顺序执行：
//! - 纯策略学生 `StudentPolicyAgent`（observed 特征 + tracker 更新 + ONNX 推理 + argmax）；
//! - 配对基线 `MctsAgent`（与 `ai_bench` kind=mcts iterations=100 同构造：heuristic rollout、
//!   关前置启发式、seeded_iteration_budget=100）。
//!
//! 计时只包裹完整决策调用（不含模型加载/冻结重放），warmup 前 N 个决策丢弃，报 p50/p95/p99。
//! `forced_switch` 决策：学生走 `choose_forced_switch`；基线按真实 runner 语义
//! `choose_forced_switch_with_resume` 返回 None（不做搜索，记录 0ms）。
//!
//! 用法示例：
//! ```text
//! cargo run -p self-play --release --bin student_latency_probe -- \
//!   --frozen .local/.../advisor_frozen_arms_s20261401_v1.json ... \
//!   --model .local/.../policy_net.onnx --out .local/.../latency_probe.json
//! ```

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Instant;

use anyhow::{anyhow, bail, Context, Result};
use clap::Parser;
use serde_json::json;

use battle_ai::mcts_agent::MctsAgent;
use battle_ai::opponent_sampler::RandomOpponentSampler;
use battle_ai::rollout_policy::{HeuristicRolloutPolicy, RolloutPolicy};
use battle_ai::value_network::{PolicyNetClient, TractPolicyNetClient};
use battle_core::models::battle_action::ACTION_SLOT_COUNT;
use battle_core::models::battle_state::BattleState;
use battle_core::state_encoder::StateEncoder;
use self_play::advisor_eval::{replay_frozen_game, FrozenBundle};
use self_play::manifest;
use self_play::runner::default_type_resolver;
use self_play::student_policy::StudentPolicyAgent;

#[derive(Debug, Parser)]
#[command(
    name = "student_latency_probe",
    about = "ADR-505 §18.17 预登记延迟探针：冻结决策上比较 student 与 mcts_100 的完整决策耗时"
)]
struct Args {
    /// `advisor_frozen/v1` JSON 路径（可重复传多个；按传入顺序处理）。
    #[arg(long = "frozen", required = true)]
    frozen: Vec<PathBuf>,

    /// 学生 policy 头 ONNX（3008→61）。
    #[arg(long)]
    model: PathBuf,

    /// 输出 JSON。
    #[arg(long)]
    out: PathBuf,

    /// 丢弃前 N 个决策的计时（warmup）。
    #[arg(long, default_value_t = 50)]
    warmup: usize,

    /// 基线 MCTS 迭代预算（与 pool 的 self_baseline_mcts100 一致）。
    #[arg(long, default_value_t = 100)]
    iterations: u32,

    /// rollout 截断回合（与 pool rollout_turns 一致）。
    #[arg(long, default_value_t = 20)]
    rollout_turns: u32,
}

struct ProbeDecision {
    id: String,
    kind: String,
    side: usize,
    state: BattleState,
}

fn collect_selected_states(bundle: &FrozenBundle) -> Result<Vec<ProbeDecision>> {
    let mut by_game: HashMap<&str, Vec<usize>> = HashMap::new();
    for (i, d) in bundle.decisions.iter().enumerate() {
        by_game.entry(d.game_id.as_str()).or_default().push(i);
    }
    let mut slots: Vec<Option<ProbeDecision>> = (0..bundle.decisions.len()).map(|_| None).collect();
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
        replay_frozen_game(game, &bundle.global_pool, |visit| {
            let key = (visit.op_index, visit.kind.to_string(), visit.side);
            let Some(&idx) = wanted.get(&key) else {
                return Ok(());
            };
            let d = &bundle.decisions[idx];
            slots[idx] = Some(ProbeDecision {
                id: d.id.clone(),
                kind: d.kind.clone(),
                side: d.side,
                state: visit.state.clone(),
            });
            matched += 1;
            Ok(())
        })
        .map_err(|e| anyhow!("重放 {} 失败: {e}", game.game_id))?;
        if matched != indices.len() {
            bail!(
                "{} 只匹配到 {matched}/{} 个决策点",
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

fn percentile(sorted: &[f64], p: f64) -> Option<f64> {
    if sorted.is_empty() {
        return None;
    }
    let rank = p.clamp(0.0, 1.0) * (sorted.len().saturating_sub(1)) as f64;
    let lo = rank.floor() as usize;
    let hi = rank.ceil() as usize;
    if lo == hi {
        return Some(sorted[lo]);
    }
    let frac = rank - lo as f64;
    Some(sorted[lo] + (sorted[hi] - sorted[lo]) * frac)
}

fn summary(samples: &[f64]) -> serde_json::Value {
    let mut sorted = samples.to_vec();
    sorted.sort_by(|a, b| a.total_cmp(b));
    let n = sorted.len();
    let mean = if n > 0 {
        sorted.iter().sum::<f64>() / n as f64
    } else {
        0.0
    };
    json!({
        "n": n,
        "mean_ms": mean,
        "p50_ms": percentile(&sorted, 0.50),
        "p95_ms": percentile(&sorted, 0.95),
        "p99_ms": percentile(&sorted, 0.99),
        "max_ms": sorted.last().copied(),
    })
}

fn main() -> Result<()> {
    let args = Args::parse();
    let model_path = args.model.clone();
    let dim = StateEncoder::K_TOTAL_DIMENSION;
    let slots = ACTION_SLOT_COUNT as usize;

    // 冻结集载入 + 重放取状态
    let mut bundles = Vec::new();
    let mut frozen_manifest = Vec::new();
    let mut decisions: Vec<ProbeDecision> = Vec::new();
    for path in &args.frozen {
        let raw = std::fs::read(path)
            .with_context(|| format!("读取冻结集失败: {}", path.display()))?;
        let bundle: FrozenBundle = serde_json::from_slice(&raw)
            .with_context(|| format!("解析冻结集失败: {}", path.display()))?;
        let states = collect_selected_states(&bundle)?;
        frozen_manifest.push(json!({
            "path": path.to_string_lossy(),
            "fnv1a64": format!("{:016x}", manifest::fnv1a64(&raw)),
            "decisions": states.len(),
            "seed": bundle.meta.seed,
            "engine_source_hash": bundle.meta.engine_source_hash,
        }));
        decisions.extend(states);
        bundles.push(path.display().to_string());
    }
    let total_decisions = decisions.len();
    let n_action = decisions.iter().filter(|d| d.kind == "action_selection").count();
    let n_forced = total_decisions - n_action;

    // 学生（每个决策新建 agent，避免跨决策 tracker 状态污染；模型客户端共享）
    let client: Arc<dyn PolicyNetClient + Send + Sync> = Arc::new(
        TractPolicyNetClient::load_checked(&model_path.to_string_lossy(), dim, slots)
            .map_err(|e| anyhow!("student policy ONNX 加载失败: {e}"))?,
    );
    // 基线：与 ai_bench kind=mcts iterations=100 同构造
    let rollout: Option<Box<dyn RolloutPolicy>> = Some(Box::new(HeuristicRolloutPolicy::new(
        default_type_resolver,
    )));
    let mut mcts = MctsAgent::new(
        Box::new(RandomOpponentSampler::new()),
        rollout,
        0,
        args.rollout_turns,
        default_type_resolver,
    )
    .with_seed(0)
    .without_frontier_heuristics();
    mcts.seeded_iteration_budget = args.iterations;

    let mut student_action_ms: Vec<f64> = Vec::new();
    let mut student_forced_ms: Vec<f64> = Vec::new();
    let mut base_action_ms: Vec<f64> = Vec::new();
    let mut base_forced_ms: Vec<f64> = Vec::new();
    let mut student_all_ms: Vec<f64> = Vec::new();
    let mut base_all_ms: Vec<f64> = Vec::new();
    let mut student_fallbacks = 0u64;
    let mut student_none = 0u64;
    let mut base_none = 0u64;

    for (index, d) in decisions.iter().enumerate() {
        let mut student = StudentPolicyAgent::new(client.clone(), dim);
        let decision_seed = manifest::fnv1a64(
            format!("student_latency_probe:{}:{}", d.id, index).as_bytes(),
        );
        mcts.set_seed(Some(decision_seed));

        let (s_ms, b_ms) = if d.kind == "forced_switch" {
            let alive: Vec<usize> = d
                .state
                .pending_switch
                .as_ref()
                .map(|r| r.alive_indices.clone())
                .unwrap_or_default();
            let t = Instant::now();
            let sp = student.choose_forced_switch(&d.state, d.side, &alive);
            let s_ms = t.elapsed().as_secs_f64() * 1000.0;
            if sp.is_none() {
                student_none += 1;
            }
            // 基线真实 runner 语义：Mcts 的 choose_forced_switch 返回 None（不搜索）。
            let b_ms = 0.0;
            (s_ms, b_ms)
        } else {
            let t = Instant::now();
            let sp = student.search(&d.state, d.side);
            let s_ms = t.elapsed().as_secs_f64() * 1000.0;
            if sp.is_none() {
                student_none += 1;
            }
            let t = Instant::now();
            let bp = mcts.search(&d.state, d.side);
            let b_ms = t.elapsed().as_secs_f64() * 1000.0;
            if bp.is_none() {
                base_none += 1;
            }
            (s_ms, b_ms)
        };
        student_fallbacks += student.stats().fallbacks;

        if index >= args.warmup {
            student_all_ms.push(s_ms);
            base_all_ms.push(b_ms);
            if d.kind == "forced_switch" {
                student_forced_ms.push(s_ms);
                base_forced_ms.push(b_ms);
            } else {
                student_action_ms.push(s_ms);
                base_action_ms.push(b_ms);
            }
        }
    }

    let student_overall = summary(&student_all_ms);
    let base_overall = summary(&base_all_ms);
    let ratio_p95 = match (
        student_overall["p95_ms"].as_f64(),
        base_overall["p95_ms"].as_f64(),
    ) {
        (Some(s), Some(b)) if s > 0.0 => Some(b / s),
        _ => None,
    };
    let out = json!({
        "schema": "student_latency_probe/v1",
        "manifest": {
            "engine_rev": manifest::git_rev(),
            "engine_source_hash": manifest::engine_source_hash(),
            "model_path": model_path.to_string_lossy(),
            "model_file_hash": manifest::hash_file(&model_path).ok(),
            "input_dim": dim,
            "slot_count": slots,
            "iterations": args.iterations,
            "rollout_turns": args.rollout_turns,
            "warmup": args.warmup,
            "threads": 1,
            "total_decisions": total_decisions,
            "action_selection": n_action,
            "forced_switch": n_forced,
            "frozen": frozen_manifest,
        },
        "summary": {
            "student": {
                "overall": student_overall,
                "action_selection": summary(&student_action_ms),
                "forced_switch": summary(&student_forced_ms),
                "fallbacks": student_fallbacks,
                "none_results": student_none,
            },
            "baseline_mcts_100": {
                "overall": base_overall,
                "action_selection": summary(&base_action_ms),
                "forced_switch": summary(&base_forced_ms),
                "forced_switch_note": "MctsAgent::choose_forced_switch_with_resume 在真实 runner 返回 None（不搜索）；记 0ms",
                "none_results": base_none,
            },
            "ratio_baseline_over_student": {
                "p50": match (student_overall["p50_ms"].as_f64(), base_overall["p50_ms"].as_f64()) {
                    (Some(s), Some(b)) if s > 0.0 => Some(b / s),
                    _ => None,
                },
                "p95": ratio_p95,
                "p99": match (student_overall["p99_ms"].as_f64(), base_overall["p99_ms"].as_f64()) {
                    (Some(s), Some(b)) if s > 0.0 => Some(b / s),
                    _ => None,
                },
            }
        },
        "samples_ms": {
            "student": student_all_ms,
            "baseline_mcts_100": base_all_ms,
        }
    });
    if let Some(parent) = args.out.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)?;
        }
    }
    std::fs::write(&args.out, serde_json::to_string_pretty(&out)? + "\n")?;
    println!(
        "[latency-probe] decisions={total_decisions} action={n_action} forced={n_forced} warmup={}",
        args.warmup
    );
    println!(
        "[latency-probe] student p50={:?} p95={:?} p99={:?} ms; baseline p50={:?} p95={:?} p99={:?} ms; ratio_p95={:?}",
        student_overall["p50_ms"].as_f64(),
        student_overall["p95_ms"].as_f64(),
        student_overall["p99_ms"].as_f64(),
        base_overall["p50_ms"].as_f64(),
        base_overall["p95_ms"].as_f64(),
        base_overall["p99_ms"].as_f64(),
        ratio_p95
    );
    println!("[latency-probe] out={}", args.out.display());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::percentile;

    #[test]
    fn percentile_linear_interpolation() {
        let v = [1.0, 2.0, 3.0, 4.0, 5.0];
        assert_eq!(percentile(&v, 0.0), Some(1.0));
        assert_eq!(percentile(&v, 0.5), Some(3.0));
        assert_eq!(percentile(&v, 1.0), Some(5.0));
        assert_eq!(percentile(&v, 0.95), Some(4.8));
        assert_eq!(percentile(&[], 0.5), None);
    }
}
