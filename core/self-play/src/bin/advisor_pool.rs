//! `advisor_pool`：ADR-486 Batch B 隐藏信息对抗池 + 校准报告 CLI。
//!
//! ```text
//! cargo run -p self-play --bin advisor_pool -- \
//!   --config docs/evals/ai-bench/pool_v2.json \
//!   --db .dev_data/loy_showdown.sqlite \
//!   --out docs/evals/advisor --games-per-matchup 4 --seed 20261215
//! ```
//!
//! 产物：`hidden_info_pool_seed<seed>.{json,md}` + `calibration_seed<seed>.{json,md}`。
//! 同参数加 `--selftest` 双跑去时间戳 JSON 与 Markdown 逐字节一致才 exit 0。

use std::path::PathBuf;

use anyhow::{Context, Result};
use clap::Parser;

use self_play::ai_bench::{self, PoolConfig};
use self_play::hidden_pool::{self, HiddenPoolConfig};

#[derive(Debug, Parser)]
#[command(
    name = "advisor_pool",
    about = "ADR-486 Batch B：隐藏信息对抗池（单/多 world 胜率矩阵）+ 校准报告",
    version
)]
struct Args {
    /// 池配置 JSON（`ai_bench::PoolConfig` v2）。
    #[arg(long, default_value = "docs/evals/ai-bench/pool_v2.json")]
    config: PathBuf,

    /// 每个「受测方 × 对手 × world」的对局数。
    #[arg(long, default_value_t = 4)]
    games_per_matchup: usize,

    /// 基准种子（`game_seed` 派生；与线程无关）。
    #[arg(long, default_value_t = 20261215)]
    seed: u32,

    /// 对局并行线程数（0 = 自动，上限 8）。
    #[arg(long, default_value_t = 0)]
    threads: usize,

    /// 报告输出目录。
    #[arg(long, default_value = "docs/evals/advisor")]
    out: PathBuf,

    /// 种子库路径覆写（缺省取配置 `db`，再缺省 `.dev_data/loy_showdown.sqlite`）。
    #[arg(long)]
    db: Option<PathBuf>,

    /// seed_data 目录（gamescript_plan 臂需要 vocab/bindings/skills/pets/authored）。
    #[arg(long, default_value = "assets/seed_data")]
    seed_data_dir: PathBuf,

    /// human_clone 先验 JSON 路径覆写（缺省取配置 `model` 字段，仓库根相对）。
    #[arg(long)]
    human_clone_prior: Option<PathBuf>,

    /// ADR-487 Batch B：使用率/阵容先验包（`prior_bundle/v1` JSON）路径；缺省 →
    /// belief_mcts 臂显式降级到学习面均匀（报告 degradation 计数可见）。
    #[arg(long)]
    belief_prior: Option<PathBuf>,

    /// ADR-487 Batch B：报告文件名标签（写 `hidden_info_pool_<tag>_seed<seed>.*`，
    /// 避免覆盖既有基线产物）。
    #[arg(long)]
    tag: Option<String>,

    /// 复现性自检：同参数双跑，去时间戳 JSON + Markdown 逐字节一致才 exit 0。
    #[arg(long)]
    selftest: bool,

    /// ADR-510 Q2 前置：每 (对手 × world) 前 N 局记录逐回合动作轨迹（0 = 关；
    /// 仅追加报告 `matrix[].game_traces`，零行为改动；与风格臂组合不支持）。
    #[arg(long, default_value_t = 0)]
    trace_games: u32,
}

fn main() -> Result<()> {
    let args = Args::parse();
    let config_path = ai_bench::resolve_input(&args.config);
    let config_bytes = std::fs::read(&config_path)
        .with_context(|| format!("读取池配置失败: {}", config_path.display()))?;
    let pool = PoolConfig::from_slice(&config_bytes)
        .with_context(|| format!("池配置校验失败: {}", config_path.display()))?;
    let db_path = ai_bench::resolve_input(
        &args
            .db
            .clone()
            .or_else(|| pool.db.as_ref().map(PathBuf::from))
            .unwrap_or_else(|| PathBuf::from(".dev_data/loy_showdown.sqlite")),
    );
    let out_dir = if args.out.is_absolute() {
        args.out.clone()
    } else {
        ai_bench::repo_root().join(&args.out)
    };
    let seed_data_dir = ai_bench::resolve_input(&args.seed_data_dir);
    let human_clone_prior = args
        .human_clone_prior
        .as_ref()
        .map(|p| ai_bench::resolve_input(p));
    let belief_prior = args
        .belief_prior
        .as_ref()
        .map(|p| ai_bench::resolve_input(p));

    let cfg = HiddenPoolConfig {
        pool,
        pool_bytes: config_bytes,
        pool_path: config_path,
        db_path,
        games_per_matchup: args.games_per_matchup,
        trace_games: args.trace_games,
        seed: args.seed,
        threads: args.threads,
        seed_data_dir,
        human_clone_prior,
        belief_prior,
    };

    if args.selftest {
        let total = hidden_pool::self_test(&cfg)?;
        println!(
            "[advisor-pool] selftest OK：{} 局 × 2 次运行，池/校准 JSON 与 Markdown 逐字节一致（seed={}）",
            total, args.seed
        );
        return Ok(());
    }

    let run = hidden_pool::run_hidden_pool(&cfg)?;
    let written =
        hidden_pool::write_outputs_tagged(&out_dir, args.seed, args.tag.as_deref(), &run)?;
    println!(
        "[advisor-pool] 完成 {} 局（schema={}, engine_rev={}）",
        run.total_games,
        run.pool_report["schema"].as_str().unwrap_or(""),
        run.pool_report["manifest"]["engine_rev"].as_str().unwrap_or("unknown"),
    );
    println!("[advisor-pool] pool JSON → {}", written.0.display());
    println!("[advisor-pool] pool MD   → {}", written.1.display());
    println!("[advisor-pool] cal  JSON → {}", written.2.display());
    println!("[advisor-pool] cal  MD   → {}", written.3.display());
    Ok(())
}
