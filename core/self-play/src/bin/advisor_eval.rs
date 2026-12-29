//! `advisor_eval`：军师强度评估基准 CLI（ADR-486 Batch A）。
//!
//! ```text
//! cargo run -p self-play --bin advisor_eval -- \
//!   --pool ../docs/evals/ai-bench/pool_v1.json \
//!   --db ../.dev_data/loy_showdown.sqlite \
//!   --out ../docs/evals/advisor --games 8 --decisions 100 --seed 20261215
//!
//! cargo run -p self-play --bin advisor_eval -- --selftest --pool ... --db ... \
//!   --games 2 --decisions 4 --oracle-iters 20
//! ```
//!
//! 退出码：0 = 成功；非 0 = 配置/运行失败或 selftest 不一致。

use std::path::PathBuf;

use anyhow::{Context, Result};
use clap::Parser;

use self_play::advisor_eval::{self, AdvisorEvalConfig, ArmSpec};
use self_play::ai_bench::{self, PoolConfig};

#[derive(Debug, Parser)]
#[command(
    name = "advisor_eval",
    about = "军师强度评估基准（ADR-486 L1）：冻结决策点 + 版本化 oracle + 基线臂",
    version
)]
struct Args {
    /// 池配置 JSON（复用 ai_bench::PoolConfig，提供队伍与源对局 agent 定义）。
    #[arg(long)]
    pool: PathBuf,

    /// 种子库路径（缺省取配置 `db`，再缺省 `.dev_data/loy_showdown.sqlite`）。
    #[arg(long)]
    db: Option<PathBuf>,

    /// 输出目录（缺省仓库根 docs/evals/advisor）。
    #[arg(long, default_value = "docs/evals/advisor")]
    out: PathBuf,

    /// 源对局数。
    #[arg(long, default_value_t = 8)]
    games: usize,

    /// 目标冻结决策点数（≤ 候选数时按分层比例选取）。
    #[arg(long, default_value_t = 100)]
    decisions: usize,

    /// 基准种子（源对局 / oracle / 各基线臂均由其 + 决策点 id 派生）。
    #[arg(long, default_value_t = 20261215)]
    seed: u32,

    /// oracle 迭代预算（同引擎强搜索代理，非绝对真值）。
    #[arg(long, default_value_t = advisor_eval::DEFAULT_ORACLE_ITERS)]
    oracle_iters: u32,

    /// rollout 截断深度（oracle 与 mcts 臂共口径）。
    #[arg(long, default_value_t = advisor_eval::DEFAULT_ROLLOUT_TURNS)]
    rollout_turns: u32,

    /// 基线臂列表（逗号分隔：rule / mcts_<N> / belief_<N>_k<K> / belief_policy_<N>_k<K> / policy_<N> / script_prior_<N>[_w<W>]）。
    #[arg(long, default_value = advisor_eval::DEFAULT_ARMS)]
    arms: String,

    /// 源对局 agent0（池配置里的 agent id；缺省取首个 rule_based）。
    #[arg(long)]
    source_agent0: Option<String>,

    /// 源对局 agent1（同上；缺省取 opponents 里首个 rule_based）。
    #[arg(long)]
    source_agent1: Option<String>,

    /// 并行线程数（0 = 自动，上限 8；种子与线程无关）。
    #[arg(long, default_value_t = 0)]
    threads: usize,

    /// ADR-487 Batch B：belief 臂可选使用率/阵容先验包（`prior_bundle/v1` JSON）。
    #[arg(long)]
    belief_prior: Option<PathBuf>,

    /// 根层 student policy 先验：policy 头 ONNX（`policy_<N>` 臂必需）。
    #[arg(long)]
    policy_net: Option<PathBuf>,

    /// policy 先验 PUCT 权重 w（ADR-511 S0；旧 `--policy-prior-visits` k 语义已废止）。
    #[arg(long, default_value_t = 1.25)]
    policy_prior_weight: f64,

    /// policy 先验特征口径（observed | omniscient）。
    #[arg(long, default_value = "observed")]
    policy_features_mode: String,

    /// policy 先验候选裁剪配方（须与训练侧 teacher_prune 相等）。
    #[arg(long, default_value_t = 64)]
    policy_prune_max_actions: usize,

    /// policy 先验候选裁剪 gather 阈值（须与训练侧 teacher_prune 相等）。
    #[arg(long, default_value_t = 8.0)]
    policy_prune_gather_threshold: f64,

    /// policy 先验候选掩码语义（teacher_prune | all_legal；缺省读模型 sidecar
    /// `mask_policy`，显式传参必须与 sidecar 相等——掩码即训练分布，L1-019）。
    #[arg(long)]
    policy_mask_policy: Option<String>,

    /// ADR-511 S0-2：policy 臂己方 rollout 策略（heuristic 默认=旧行为；
    /// student = 同一学生 policy 网 observed 特征 + 合法动作 argmax）。
    #[arg(long, default_value = "heuristic")]
    policy_rollout_policy: String,

    /// 搜索 rollout 对手采样假设（random | aggressive | conservative；默认 random；
    /// 作用于 oracle / mcts / policy 臂）。
    #[arg(long, default_value = "random")]
    opponent_sampler: String,

    /// oracle 独立种子重复次数（≥1；多 replicate 按 visits 加权平均 Q 降方差；默认 1 = 旧行为）。
    #[arg(long, default_value_t = 1, value_parser = clap::value_parser!(u32).range(1..))]
    oracle_replicates: u32,

    /// oracle 种子盐（只改 oracle 种子派生，不改冻结集/基线臂种子；默认 0）。
    #[arg(long, default_value_t = 0)]
    oracle_seed_salt: u32,

    /// oracle 根层最低访问配额（0 = 关闭/旧 UCB 行为；>0 = 根层每个合法动作先补足
    /// 配额再回 UCB，ADR-505 §18.10 尺子稳定化 opt-in；默认 0）。
    #[arg(long, default_value_t = 0)]
    oracle_root_min_visits: u32,

    /// oracle 叶评估价值网（可选；单文件 ONNX 3008 维 omniscient；缺省 = 纯 rollout）。
    #[arg(long)]
    oracle_value_net: Option<PathBuf>,

    /// oracle 价值网使用方式（leaf = 叶直接估值；hybrid = rollout 截断后价值自举；默认 leaf）。
    #[arg(long, default_value = "leaf")]
    oracle_value_mode: String,

    /// ADR-487 Batch B：输出文件名标签（写 `advisor_eval_<tag>_seed<seed>.*` 与
    /// `advisor_frozen_<tag>_v1.json`，避免覆盖既有基线产物）。
    #[arg(long)]
    tag: Option<String>,

    /// S2 首片：`script_prior` 臂根层剧本先验缺省权重（arm 形如 `script_prior_<N>_w<W>`
    /// 时以 arm 声明为准；缺省 0.2，只进根层 PUCT 选择公式，不写 Q/visits）。
    #[arg(long, default_value_t = battle_ai::mcts_agent::ROOT_PLAN_PRIOR_WEIGHT)]
    script_prior_weight: f64,

    /// 复现性自检：同参数双跑（冻结集 JSON + 报告 JSON + Markdown）逐字节一致才 exit 0。
    #[arg(long)]
    selftest: bool,

    /// ADR-511 S0-1 前置：臂行导出根层逐动作统计（`arms.<id>.root_actions`：
    /// action_id + visits + q）。默认关 = 报告与旧版字节兼容。
    #[arg(long)]
    arm_root_stats: bool,
}

fn main() -> Result<()> {
    let args = Args::parse();

    let pool_path = ai_bench::resolve_input(&args.pool);
    let pool_bytes = std::fs::read(&pool_path)
        .with_context(|| format!("读取池配置失败: {}", pool_path.display()))?;
    let pool = PoolConfig::from_slice(&pool_bytes)
        .with_context(|| format!("池配置校验失败: {}", pool_path.display()))?;
    let db_path = ai_bench::resolve_input(
        &args
            .db
            .clone()
            .or_else(|| pool.db.as_ref().map(PathBuf::from))
            .unwrap_or_else(|| PathBuf::from(".dev_data/loy_showdown.sqlite")),
    );
    let arms = ArmSpec::parse_list(&args.arms)?;
    let cfg = AdvisorEvalConfig {
        pool,
        pool_bytes,
        db_path: db_path.clone(),
        games: args.games,
        decisions: args.decisions,
        seed: args.seed,
        oracle_iters: args.oracle_iters,
        rollout_turns: args.rollout_turns,
        arms,
        source_agent0: args.source_agent0.clone(),
        source_agent1: args.source_agent1.clone(),
        threads: args.threads,
        belief_prior: args.belief_prior.clone(),
        policy_net: args.policy_net.clone(),
        policy_prior_weight: args.policy_prior_weight,
        policy_features_mode: args.policy_features_mode.clone(),
        policy_prune_max_actions: args.policy_prune_max_actions,
        policy_prune_gather_threshold: args.policy_prune_gather_threshold,
        policy_mask_policy: args.policy_mask_policy.clone(),
        policy_rollout_policy: args.policy_rollout_policy.clone(),
        opponent_sampler: args.opponent_sampler.clone(),
        oracle_replicates: args.oracle_replicates,
        oracle_seed_salt: args.oracle_seed_salt,
        oracle_root_min_visits: args.oracle_root_min_visits,
        oracle_value_net: args.oracle_value_net.clone(),
        oracle_value_mode: args.oracle_value_mode.clone(),
        script_prior_weight: args.script_prior_weight,
        arm_root_stats: args.arm_root_stats,
    };

    println!(
        "[advisor-eval] pool={} db={} games={} decisions={} seed={} oracle_iters={} oracle_replicates={} oracle_seed_salt={} oracle_root_min_visits={} oracle_value_net={} oracle_value_mode={} arms={} selftest={}",
        ai_bench::display_path(&pool_path),
        ai_bench::display_path(&db_path),
        args.games,
        args.decisions,
        args.seed,
        args.oracle_iters,
        args.oracle_replicates,
        args.oracle_seed_salt,
        args.oracle_root_min_visits,
        args.oracle_value_net
            .as_ref()
            .map(|p| ai_bench::display_path(p))
            .unwrap_or_else(|| "none".to_string()),
        args.oracle_value_mode,
        args.arms,
        args.selftest
    );

    if args.selftest {
        advisor_eval::self_test(&cfg)?;
        println!("[advisor-eval] selftest 通过：同参数双跑冻结集/报告/Markdown 逐字节一致");
        return Ok(());
    }

    let out = advisor_eval::compute_advisor_eval(&cfg)?;
    let out_dir = if args.out.is_absolute() {
        args.out.clone()
    } else {
        ai_bench::repo_root().join(&args.out)
    };
    let (frozen_path, report_path, md_path) =
        advisor_eval::write_outputs_tagged(&out_dir, args.seed, args.tag.as_deref(), &out)?;
    println!(
        "[advisor-eval] 冻结集: {} 局 / {} 决策点（候选 {}）→ {}",
        out.bundle.meta.games_generated,
        out.bundle.meta.decisions_selected,
        out.bundle.meta.decisions_candidates,
        frozen_path.display()
    );
    println!(
        "[advisor-eval] 报告: {} · {} · frozen_hash={}",
        report_path.display(),
        md_path.display(),
        out.report.manifest.frozen_hash
    );
    for arm in &out.report.arms {
        println!(
            "[advisor-eval] arm={} decisions={} top1={} mean_regret={} invalid={}",
            arm.id,
            arm.overall.decisions,
            arm.overall
                .top1
                .rate
                .map(|v| format!("{v:.4}"))
                .unwrap_or_else(|| "—".into()),
            arm.overall
                .regret
                .mean
                .map(|v| format!("{v:.4}"))
                .unwrap_or_else(|| "—".into()),
            arm.overall.invalid_picks
        );
    }
    Ok(())
}
