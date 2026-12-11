// 纳什保真度探针（ADR-087 度量①：格子保真度）。
//
// 目的：直接量「评估器准不准」，不掺下游噪声——采样真实阵容中局局面，
// 对同一局面分别用双评估器（rollout / value_net）与长 rollout 真值建
// 支付矩阵，逐格对比 + 均衡混合 TV 距离 + 延迟。
//
// 口径：
// - 局面来源 = rule-vs-rule 真实阵容局，目标回合 3..=20 均匀铺开（种子确定）；
// - 三臂矩阵均用 [PayoffMatrixBuilder::build_raw]（跳过 R4——裁剪只依赖
//   状态 ⇒ 各臂动作集恒同，格子逐一可比）；
// - 真值 = Rollout{gt}（gt = 探针 rollout 数 × 8，默认 64）——仍是估计量
//   但方差收缩 8 倍；两臂与之差含真值自身噪声，报告解读须注意；
// - 均衡 TV 距离：同种子求解两臂均衡，TV = 0.5 Σ|p_i − q_i|（同动作集）。
//
// 消费：每次价值网重训后重跑（ADR-087 §一.1 接口即实验位）。

use std::collections::HashMap;
use std::sync::Arc;

use anyhow::Result;
use serde::{Deserialize, Serialize};

use battle_ai::action_pruner::ActionPruner;
use battle_ai::payoff_matrix::{
    solve_equilibrium, CellValuation, PayoffMatrixBuilder, PayoffMatrixResult,
};
use battle_ai::rng::SimpleRng;
use battle_ai::value_network::{StateValueEvaluator, TractValueNetClient};
use battle_ai::{MctsAgent, RandomOpponentSampler};
use battle_core::models::battle_skill_spec::BattleSkillSpec;
use battle_core::state_encoder::EmbeddingProvider;

use crate::recorder::TurnRecorder;
use crate::runner::{default_type_resolver, mix_seed, run_game_guarded, SelfPlayAgent};
use crate::sampler::TeamSampler;
use crate::db::GameData;

/// 探针配置（CLI `--nash-eval N --nash-rollouts-per-cell K`）。
pub struct NashEvalArgs {
    pub positions: usize,
    pub rollouts_per_cell: u32,
    pub rollout_turns: u32,
    /// 动作裁剪上限（`--nash-max-actions`：探针默认 4；正式闸传 64 对齐 teacher 实配）。
    pub max_actions: usize,
    /// 真值臂每格 rollout 数（None = 8×短臂 K，ADR-087 缺省；正式闸传 256 深真值，
    /// 与短臂 K 解耦——`--nash-gt-rollouts`）。
    pub gt_rollouts: Option<u32>,
    pub seed: u32,
    pub value_net: Option<String>,
    pub provider: Option<Arc<EmbeddingProvider>>,
}

/// 单臂聚合指标。
#[derive(Default)]
struct ArmStats {
    positions: usize,
    cells: usize,
    abs_diff_sum: f64,
    max_abs_diff: f64,
    tv_sum: f64,
    build_ms_sum: u128,
    build_ms_max: u128,
}

impl ArmStats {
    fn mae(&self) -> f64 {
        if self.cells == 0 { 0.0 } else { self.abs_diff_sum / self.cells as f64 }
    }
    fn mean_tv(&self) -> f64 {
        if self.positions == 0 { 0.0 } else { self.tv_sum / self.positions as f64 }
    }
    fn mean_build_ms(&self) -> f64 {
        if self.positions == 0 { 0.0 } else { self.build_ms_sum as f64 / self.positions as f64 }
    }
    fn metrics(&self) -> ArmMetrics {
        ArmMetrics {
            positions: self.positions,
            cells: self.cells,
            mae: self.mae(),
            max_abs_diff: self.max_abs_diff,
            mean_tv_distance: self.mean_tv(),
            mean_build_ms: self.mean_build_ms(),
            max_build_ms: self.build_ms_max as u64,
        }
    }
}

impl ArmMetrics {
    fn print(&self, label: &str) {
        println!(
            "[nash-eval] {label}: positions={} cells={} MAE={:.4} max|Δ|={:.4} TV={:.4} build_ms(mean/max)={:.1}/{}",
            self.positions,
            self.cells,
            self.mae,
            self.max_abs_diff,
            self.mean_tv_distance,
            self.mean_build_ms,
            self.max_build_ms,
        );
    }
}

/// 单臂聚合指标（报告口径；字段即 JSON 键）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ArmMetrics {
    pub positions: usize,
    pub cells: usize,
    pub mae: f64,
    pub max_abs_diff: f64,
    pub mean_tv_distance: f64,
    pub mean_build_ms: f64,
    pub max_build_ms: u64,
}

/// 一次探针运行的完整结果（CLI 落盘 + `ai_bench` 报告内嵌共用同一结构）。
///
/// 全部字段确定性可复现（种子固定；MS 为墙钟测量但只进 JSON，不进
/// `ai_bench` 的 selftest 比对字段——见 `ai_bench::TIMESTAMP_KEYS`）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct NashEvalOutcome {
    pub positions_requested: usize,
    pub positions_captured: usize,
    pub rollouts_per_cell: u32,
    pub gt_rollouts_per_cell: u32,
    pub nash_max_actions: usize,
    pub value_net: Option<String>,
    pub rollout_arm: ArmMetrics,
    pub value_net_arm: Option<ArmMetrics>,
    /// 口径说明（真值自身噪声 / value_net 缺省跳过），固定文本保证可复现。
    pub note: String,
}

/// 运行保真度探针（main.rs `--nash-eval N` 分支；跑完打印报告并落盘 JSON）。
pub fn run_nash_eval(
    args: &NashEvalArgs,
    data: &GameData,
    sampler: &TeamSampler,
    pool: &HashMap<String, BattleSkillSpec>,
    out_json: &std::path::Path,
) -> Result<()> {
    let outcome = evaluate(args, data, sampler, pool)?;
    println!(
        "[nash-eval] 局面采集 {}/{}（目标回合 3..=20；真值 = {} 次 rollout/格，两臂与真值之差含真值自身噪声）",
        outcome.positions_captured, outcome.positions_requested, outcome.gt_rollouts_per_cell
    );
    outcome.rollout_arm.print("rollout 臂");
    match &outcome.value_net_arm {
        Some(vn) => vn.print("value_net 臂"),
        None => println!("[nash-eval] value_net 臂：未提供 --value-net，跳过"),
    }
    std::fs::write(out_json, serde_json::to_string_pretty(&outcome)?)?;
    println!("[nash-eval] 报告已写入 {}", out_json.display());
    Ok(())
}

/// 探针主体（纯计算 → 结构化结果；不打印终稿、不落盘）。
///
/// 拆分目的：`ai_bench` 报告内嵌实测值时复用同一实现，避免两套口径。
pub fn evaluate(
    args: &NashEvalArgs,
    data: &GameData,
    sampler: &TeamSampler,
    pool: &HashMap<String, BattleSkillSpec>,
) -> Result<NashEvalOutcome> {
    // 价值网臂（--value-net 缺省则只测 rollout 臂）。
    let value_evaluator = match &args.value_net {
        Some(path) => Some(StateValueEvaluator::new(
            Box::new(
                TractValueNetClient::load_checked(
                    path,
                    battle_core::state_encoder::StateEncoder::K_TOTAL_DIMENSION,
                )
                .map_err(|e| anyhow::anyhow!("{e}"))?,
            ),
            args.provider.clone(),
        )),
        None => None,
    };

    // 机体：rollout / 真值臂用纯机体（无评估器，截断回退 = HP 启发式，
    // 两臂共享同一截断约定）；ValueNet 臂用挂评估器机体。
    let machine_pure = MctsAgent::new(
        Box::new(RandomOpponentSampler),
        None,
        0,
        args.rollout_turns,
        default_type_resolver,
    );
    let machine_ve = match &value_evaluator {
        Some(ve) => Some(machine_with(ve.clone(), args.rollout_turns)),
        None => None,
    };

    let gt_k = args
        .gt_rollouts
        .unwrap_or_else(|| args.rollouts_per_cell.saturating_mul(8).max(8))
        .max(args.rollouts_per_cell);
    // 裁剪参数由 CLI 显式给（正式闸须与 teacher 实配同源，ADR-175 §七）。
    let pruner_roll = ActionPruner::new(args.max_actions, PayoffMatrixBuilder::DEFAULT_GATHER_THRESHOLD);
    let builder_roll = PayoffMatrixBuilder::new(
        pruner_roll,
        CellValuation::Rollout {
            rollouts_per_cell: args.rollouts_per_cell,
        },
    );
    let builder_gt = PayoffMatrixBuilder::new(
        ActionPruner::new(args.max_actions, PayoffMatrixBuilder::DEFAULT_GATHER_THRESHOLD),
        CellValuation::Rollout {
            rollouts_per_cell: gt_k,
        },
    );
    let builder_vn = PayoffMatrixBuilder::new(
        ActionPruner::new(args.max_actions, PayoffMatrixBuilder::DEFAULT_GATHER_THRESHOLD),
        CellValuation::ValueNet,
    );

    let mut stats_roll = ArmStats::default();
    let mut stats_vn = ArmStats::default();
    let mut captured = 0usize;

    for i in 0..args.positions {
        let mut rng = SimpleRng::from_seed(mix_seed(args.seed, i as u64));
        let t0 = sampler.sample(data, &mut rng)?;
        let t1 = sampler.sample(data, &mut rng)?;

        // 目标回合 3..=20 均匀铺开（确定性；早终局未达回合 → 该位置跳过）。
        let target_turn = 3 + (i as i32 % 18);
        let mut rec = TurnRecorder::new();
        rec.capture_window = Some((target_turn, target_turn));
        let mut a0 = SelfPlayAgent::rule(default_type_resolver);
        let mut a1 = SelfPlayAgent::rule(default_type_resolver);
        let _ = run_game_guarded(i, &t0, &t1, pool, &mut rng, &mut rec, &mut a0, &mut a1, None);
        let Some(state) = rec.captured_states.pop() else {
            continue;
        };
        captured += 1;

        // 三臂同动作集（build_raw 跳 R4；裁剪只依赖状态）。
        // RNG 流独立：真值与 rollout 臂必须用不同派生种子——同流会使真值的
        // 前 K 次抽样 = 臂的全部抽样（相关性人为压低 MAE）。
        let gt = builder_gt
            .build_raw(&state, 0, 1, &machine_pure, &[], &mut SimpleRng::from_seed(mix_seed(args.seed ^ 3, i as u64)))
            .expect("中局局面必有合法动作");
        let roll = builder_roll
            .build_raw(&state, 0, 1, &machine_pure, &[], &mut SimpleRng::from_seed(mix_seed(args.seed ^ 1, i as u64)))
            .expect("同状态同裁剪");
        debug_assert_eq!(roll.my_actions, gt.my_actions);
        debug_assert_eq!(roll.opp_actions, gt.opp_actions);

        // 求解真值均衡（TV 距离基准；同种子派生）。
        let (gt_mix, _) = solve_equilibrium(&gt, &mut SimpleRng::from_seed(mix_seed(args.seed ^ 2, i as u64)));

        accumulate(&mut stats_roll, &roll, &gt, &gt_mix, args, i, 2);
        if let Some(ve_machine) = &machine_ve {
            let vn = builder_vn
                .build_raw(&state, 0, 1, ve_machine, &[], &mut SimpleRng::from_seed(mix_seed(args.seed ^ 1, i as u64)))
                .expect("同状态同裁剪");
            debug_assert_eq!(vn.my_actions, gt.my_actions);
            accumulate(&mut stats_vn, &vn, &gt, &gt_mix, args, i, 2);
        }

        if captured % 20 == 0 {
            eprintln!("[nash-eval] 进度 {captured}/{}", args.positions);
        }
    }

    let note = format!(
        "真值 = {} 次 rollout/格——仍是估计量但方差收缩 8 倍；两臂与真值之差含真值自身噪声。{}",
        gt_k,
        if value_evaluator.is_some() {
            ""
        } else {
            "未提供 value-net，value_net 臂跳过。"
        }
    );
    Ok(NashEvalOutcome {
        positions_requested: args.positions,
        positions_captured: captured,
        rollouts_per_cell: args.rollouts_per_cell,
        gt_rollouts_per_cell: gt_k,
        nash_max_actions: args.max_actions,
        value_net: args.value_net.clone(),
        rollout_arm: stats_roll.metrics(),
        value_net_arm: if value_evaluator.is_some() {
            Some(stats_vn.metrics())
        } else {
            None
        },
        note,
    })
}

fn machine_with(ve: StateValueEvaluator, rollout_turns: u32) -> MctsAgent {
    MctsAgent::new(
        Box::new(RandomOpponentSampler),
        None,
        0,
        rollout_turns,
        default_type_resolver,
    )
    .with_value_evaluator(ve)
}

/// 累计单臂单局面指标：逐格 |arm − gt|、均衡 TV、建矩阵耗时。
fn accumulate(
    stats: &mut ArmStats,
    arm: &PayoffMatrixResult,
    gt: &PayoffMatrixResult,
    gt_mix: &[f64],
    args: &NashEvalArgs,
    i: usize,
    solve_seed_xor: u32,
) {
    stats.positions += 1;
    stats.cells += arm.values.len() * arm.values.first().map(|r| r.len()).unwrap_or(0);
    for (row_a, row_g) in arm.values.iter().zip(gt.values.iter()) {
        for (a, g) in row_a.iter().zip(row_g.iter()) {
            let d = (a - g).abs();
            stats.abs_diff_sum += d;
            if d > stats.max_abs_diff {
                stats.max_abs_diff = d;
            }
        }
    }
    stats.build_ms_sum += arm.build_ms;
    stats.build_ms_max = stats.build_ms_max.max(arm.build_ms);

    // 均衡 TV 距离（同动作集 ⇒ 同长度混合向量可直接逐位比）。
    let (arm_mix, _) = solve_equilibrium(
        arm,
        &mut SimpleRng::from_seed(mix_seed(args.seed ^ solve_seed_xor, i as u64)),
    );
    let mut tv = 0.0;
    for (p, q) in arm_mix.iter().zip(gt_mix.iter()) {
        tv += (p - q).abs();
    }
    stats.tv_sum += 0.5 * tv;
}
