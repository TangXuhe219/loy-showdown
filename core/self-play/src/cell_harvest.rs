//! 格子估值训练标签采样（ADR-175 P2-B：teacher 格子估值切价值网）。
//!
//! 实际实现效果：
//! - **局面来源**与 [`crate::nash_eval`] 同口径：rule-vs-rule 真实阵容局
//!   （TeamSampler 缺省 = 随机阵容，team_size=6 / skills=4），目标回合
//!   3..=20 均匀铺开（第 i 个局面目标回合 = 3 + i % 18），TurnRecorder 窗口
//!   截取该回合中局局面；早终局未达目标回合 → 该局面跳过（计入 manifest）。
//! - **标签**：每个局面按 root_side ∈ {0,1} 双侧采样（对齐 teacher
//!   `label_sides=[0,1]` 口径）；每侧对 R1~R5 裁剪后（`max_actions` 默认 64 =
//!   teacher 实配）的每个动作对 (a, o)，产出一行
//!   `{schema_version, state_idx, side, cell_idx, value, features}`：
//!   - `features` = post-action 局面 `StateEncoder::encode(next, my_side)`（v8 全知
//!     3008，类型占位）；
//!   - `value` = `mc_rollout_mean(next, …, K)`（K 次 rollout 均值 clamp [0,1]）——
//!     与 teacher 格子估值（`evaluate_cell` Rollout 分支）**逐位同源**（同一
//!     `apply_action_pair` + 同一 `mc_rollout_mean`，L2-011 估值语义单源）。
//!   动作身份（slot）不入行（cell-net 只消费特征→回报；按动作分层分析需重采）。
//! - **RNG**：局面流 = `mix_seed(seed, state_idx)`；标签流 =
//!   `mix_seed(seed ^ 0x5a5a, (state_idx << 1) | side)` 派生，逐状态确定性、
//!   与线程数无关（可复现契约同 AD-3）。
//! - **增量落盘**：每线程 `shard{t}.cell_harvest.jsonl` 逐状态 flush（P-A5 习惯），
//!   收尾按分片序拼接 `cell_harvest.jsonl` + 写 `cell_harvest_manifest.json`
//!   （参数 / 引擎指纹 / 规则表指纹）。崩溃后重跑便宜（标签确定性，删残留即可），
//!   不做 journal 锚点（teacher 批的重量级续跑机制对本批不必要）。

use std::io::Write;
use std::path::PathBuf;

use anyhow::{Context, Result};
use battle_ai::action_pruner::ActionPruner;
use battle_ai::payoff_matrix::{HarvestCell, PayoffMatrixBuilder};
use battle_ai::rng::SimpleRng;
use battle_ai::{MctsAgent, RandomOpponentSampler};
use battle_core::models::battle_skill_spec::BattleSkillSpec;
use battle_core::state_encoder::StateEncoder;

use crate::db::GameData;
use crate::manifest::{engine_source_hash, git_rev, hash_file};
use crate::recorder::TurnRecorder;
use crate::runner::{default_type_resolver, mix_seed, run_game_guarded, SelfPlayAgent};
use crate::sampler::TeamSampler;

/// 格子标签 schema 版本。
///
/// v2（2026-10-23）：新增 `engine_rule_hash`（battle-core/damage-core 源码指纹），
/// 用于隔离引擎语义变更前后的标签；旧 v1 批训练侧默认拒绝。
pub const CELL_HARVEST_SCHEMA: &str = "cell_harvest/v2";

pub struct CellHarvestArgs {
    /// 采样局面数（每局面双侧 ⇒ 行数 ≈ states × 2 × 裁剪后动作对数）。
    pub states: usize,
    /// 每标签 rollout 数 K（标签噪声 ~1/√K）。
    pub rollouts: u32,
    /// 动作裁剪上限（teacher 实配口径 = 64）。
    pub max_actions: usize,
    /// 聚能裁剪能量阈值（R2；teacher 默认口径 8.0）。
    pub gather_threshold: f64,
    /// rollout 最大回合（teacher 口径 20）。
    pub rollout_turns: u32,
    pub seed: u32,
    /// 并行线程数（= 分片数；产物逐状态确定性、与线程数无关）。
    pub threads: usize,
    pub out_dir: PathBuf,
    /// 规则表路径（manifest 指纹用）。
    pub db_path: PathBuf,
}

pub fn run_cell_harvest(
    args: &CellHarvestArgs,
    data: &GameData,
    sampler: &TeamSampler,
    pool: &std::collections::HashMap<String, BattleSkillSpec>,
) -> Result<()> {
    std::fs::create_dir_all(&args.out_dir)
        .with_context(|| format!("创建输出目录失败: {}", args.out_dir.display()))?;
    let threads = args.threads.max(1);
    let total = args.states;
    eprintln!(
        "[cell-harvest] 局面 {} · 双侧 · K={} · 裁剪 ≤{} · rollout_turns={} · 线程 {}",
        total, args.rollouts, args.max_actions, args.rollout_turns, threads
    );

    let rows_per_shard: Vec<usize> = std::thread::scope(|scope| {
        let mut handles = Vec::with_capacity(threads);
        for t in 0..threads {
            let from = total * t / threads;
            let to = total * (t + 1) / threads;
            let args_ref = args;
            let shard_path = args.out_dir.join(format!("shard{t}.cell_harvest.jsonl"));
            handles.push(scope.spawn(move || {
                run_shard(t, from, to, args_ref, data, sampler, pool, &shard_path)
            }));
        }
        handles
            .into_iter()
            .map(|h| h.join().expect("cell-harvest 分片线程 panic"))
            .collect::<Result<Vec<_>>>()
    })?;

    // 收尾：按分片序（= state_idx 升序）流式拼接 + manifest。
    let merged = args.out_dir.join("cell_harvest.jsonl");
    let mut out = std::io::BufWriter::new(std::fs::File::create(&merged)?);
    let mut total_rows = 0usize;
    for t in 0..threads {
        let shard = args.out_dir.join(format!("shard{t}.cell_harvest.jsonl"));
        let mut f = std::io::BufReader::new(std::fs::File::open(&shard)?);
        std::io::copy(&mut f, &mut out)?;
        total_rows += rows_per_shard[t];
    }
    out.flush()?;

    let manifest = serde_json::json!({
        "schema_version": CELL_HARVEST_SCHEMA,
        "created_at": chrono_lite_now(),
        "seed": args.seed,
        "states_requested": total,
        "rows": total_rows,
        "label_sides": [0, 1],
        "rollouts_per_label": args.rollouts,
        "max_actions": args.max_actions,
        "gather_threshold": args.gather_threshold,
        "rollout_turns": args.rollout_turns,
        "threads": threads,
        "encoder_version": StateEncoder::K_ENCODER_VERSION,
        "feature_dim": StateEncoder::K_TOTAL_DIMENSION,
        "embedding": "type_placeholder",
        "embedding_note": "特征恒为类型占位口径（harvest_cell_labels → StateEncoder::encode）；如需 embedding 口径须扩展 harvest_cell_labels 并同步 ADR-175 §七",
        "engine_git_sha": git_rev(),
        "engine_rule_hash": engine_source_hash().unwrap_or_else(git_rev),
        "rule_table_hash": hash_file(&args.db_path).unwrap_or_else(|_| "unreadable".into()),
        "shards": (0..threads).map(|t| format!("shard{t}.cell_harvest.jsonl")).collect::<Vec<_>>(),
        "note": "标签语义与 payoff_matrix::evaluate_cell Rollout 分支逐位同源（ADR-175 P2-B）；动作身份不入行；engine_git_sha 为运行时 HEAD（不覆盖未提交变更，见 ADR-137 v1.3 指纹注记）",
    });
    std::fs::write(
        args.out_dir.join("cell_harvest_manifest.json"),
        serde_json::to_string_pretty(&manifest)?,
    )?;
    eprintln!(
        "[cell-harvest] 完成：{} 行 → {}",
        total_rows,
        merged.display()
    );
    Ok(())
}

fn run_shard(
    shard: usize,
    from: usize,
    to: usize,
    args: &CellHarvestArgs,
    data: &GameData,
    sampler: &TeamSampler,
    pool: &std::collections::HashMap<String, BattleSkillSpec>,
    shard_path: &PathBuf,
) -> Result<usize> {
    let machine = MctsAgent::new(
        Box::new(RandomOpponentSampler),
        None,
        0,
        args.rollout_turns,
        default_type_resolver,
    );
    let builder = PayoffMatrixBuilder::new(
        ActionPruner::new(args.max_actions, args.gather_threshold),
        // 格子估值位不参与 harvest（标签走 harvest_cell_labels 的显式 K），占位即可。
        battle_ai::payoff_matrix::CellValuation::Rollout {
            rollouts_per_cell: args.rollouts,
        },
    );
    let mut w = std::io::BufWriter::new(std::fs::File::create(shard_path)?);
    let mut rows = 0usize;
    for i in from..to {
        let mut rng = SimpleRng::from_seed(mix_seed(args.seed, i as u64));
        let t0 = sampler.sample(data, &mut rng)?;
        let t1 = sampler.sample(data, &mut rng)?;
        let target_turn = 3 + (i as i32 % 18);
        let mut rec = TurnRecorder::new();
        rec.capture_window = Some((target_turn, target_turn));
        let mut a0 = SelfPlayAgent::rule(default_type_resolver);
        let mut a1 = SelfPlayAgent::rule(default_type_resolver);
        let _ = run_game_guarded(i, &t0, &t1, pool, &mut rng, &mut rec, &mut a0, &mut a1, None);
        let Some(state) = rec.captured_states.pop() else {
            continue; // 早终局未达目标回合：跳过（manifest 由 rows 差值体现）
        };
        // 与 captured_states 对齐的曝光快照（capture_window 单点 ⇒ pop 对齐；缺 = 全未观测保守）。
        let base_reveals = rec.captured_reveals.pop().unwrap_or([[[false; 4]; 9]; 2]);
        for side in [0usize, 1] {
            let opp = 1 - side;
            let mut label_rng =
                SimpleRng::from_seed(mix_seed(args.seed ^ 0x5a5a, ((i as u64) << 1) | side as u64));
            let cells: Vec<HarvestCell> = builder.harvest_cell_labels(
                &state,
                side,
                opp,
                &machine,
                &mut label_rng,
                args.rollouts,
                &base_reveals,
            );
            for (cell_idx, c) in cells.iter().enumerate() {
                let row = serde_json::json!({
                    "schema_version": CELL_HARVEST_SCHEMA,
                    "state_idx": i,
                    "side": side,
                    "cell_idx": cell_idx,
                    "value": c.value,
                    "k": args.rollouts,
                    "features": c.features,
                    "features_observed": c.features_observed,
                });
                serde_json::to_writer(&mut w, &row)?;
                w.write_all(b"\n")?;
            }
            rows += cells.len();
        }
        w.flush()?;
        if i % 25 == 0 {
            eprintln!("[cell-harvest t{shard}] 局面 {i}（分片内 {}/{}）· 行 {rows}", i - from + 1, to - from);
        }
    }
    w.flush()?;
    Ok(rows)
}

/// 时间戳（manifest 用；避免引 chrono 依赖）。
fn chrono_lite_now() -> String {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    format!("unix:{now}")
}
