//! `ai_bench`：对手池基准 CLI（RM-AI-007）。
//!
//! ```text
//! cargo run -p self-play --bin ai_bench -- \
//!   --config docs/evals/ai-bench/pool_v1.json \
//!   --games-per-matchup 4 --seed 20261211
//!
//! cargo run -p self-play --bin ai_bench -- \
//!   --config docs/evals/ai-bench/pool_v1.json \
//!   --games-per-matchup 4 --seed 20261211 --nash-eval 8
//!
//! cargo run -p self-play --bin ai_bench -- \
//!   --selftest --config docs/evals/ai-bench/pool_v1.json \
//!   --games-per-matchup 2 --seed 20261211
//! ```
//!
//! 退出码：0 = 成功（selftest 一致）；非 0 = 配置/运行失败或 selftest 不一致。

use std::path::PathBuf;

use anyhow::{Context, Result};
use clap::Parser;

use self_play::ai_bench::{self, PoolConfig};

#[derive(Debug, Parser)]
#[command(
    name = "ai_bench",
    about = "对手池基准（RM-AI-007）：胜率矩阵 + 分档位预算 + 复现性自检",
    version
)]
struct Args {
    /// 池配置 JSON（`ai_bench::PoolConfig` v1）。
    #[arg(long)]
    config: PathBuf,

    /// 每个「受测方 × 对手」的对局数。
    #[arg(long, default_value_t = 4)]
    games_per_matchup: usize,

    /// 基准种子（每局用 `game_seed(seed, key)` 派生，与线程无关）。
    #[arg(long, default_value_t = 20261211)]
    seed: u32,

    /// 对局并行线程数（0 = 自动，上限 8）。按对位分派，种子与线程无关。
    #[arg(long, default_value_t = 0)]
    threads: usize,

    /// 报告输出目录。
    #[arg(long, default_value = "docs/evals/ai-bench")]
    out: PathBuf,

    /// 种子库路径覆写（缺省取配置 `db`，再缺省 `.dev_data/loy_showdown.sqlite`）。
    #[arg(long)]
    db: Option<PathBuf>,

    /// 复现性自检：同 seed 双跑，去时间戳报告逐字节一致才 exit 0。
    #[arg(long)]
    selftest: bool,

    /// 纳什保真度探针（ADR-087 度量①）：开则采样 N 个真实阵容中局局面，
    /// 出评估器 MAE / 均衡 TV 距离 / 延迟实测行。默认关（快速 bench 不被拖慢）。
    /// 省略 N 时取 8；`--nash-eval 4` 可显式指定采样局数。
    #[arg(long, num_args = 0..=1, default_missing_value = "8", value_name = "N")]
    nash_eval: Option<usize>,
}

fn main() -> Result<()> {
    let args = Args::parse();

    let config_path = ai_bench::resolve_input(&args.config);
    let config_bytes = std::fs::read(&config_path)
        .with_context(|| format!("读取池配置失败: {}", config_path.display()))?;
    let cfg = PoolConfig::from_slice(&config_bytes)
        .with_context(|| format!("池配置校验失败: {}", config_path.display()))?;

    let db_path = ai_bench::resolve_input(
        &args
            .db
            .clone()
            .or_else(|| cfg.db.as_ref().map(PathBuf::from))
            .unwrap_or_else(|| PathBuf::from(".dev_data/loy_showdown.sqlite")),
    );
    let out_dir = if args.out.is_absolute() {
        args.out.clone()
    } else {
        ai_bench::repo_root().join(&args.out)
    };

    if args.selftest {
        ai_bench::self_test(
            &cfg,
            &config_bytes,
            &config_path,
            &db_path,
            args.games_per_matchup,
            args.seed,
        )?;
        return Ok(());
    }

    println!(
        "[ai-bench] config={} seed={} games/matchup={} self={} opponents={} teams={} nash_eval={}",
        ai_bench::display_path(&config_path),
        args.seed,
        args.games_per_matchup,
        cfg.self_agents.len(),
        cfg.opponents.len(),
        cfg.teams.len(),
        match args.nash_eval {
            Some(n) => format!("on(N={n})"),
            None => "off".to_string(),
        },
    );
    let run = ai_bench::run_bench(
        &cfg,
        &config_bytes,
        &config_path,
        &db_path,
        args.games_per_matchup,
        args.seed,
        args.threads,
        args.nash_eval,
    )?;
    println!(
        "[ai-bench] 完成 {} 局（manifest engine_rev={}）",
        run.total_games,
        run.report["manifest"]["engine_rev"].as_str().unwrap_or("unknown"),
    );

    let sanity = &run.report["sanity"];
    if sanity["status"] == "ok" {
        println!(
            "[ai-bench] 镜像 sanity: {}/{} = {:.1}%（宽容带 {:.0}%~{:.0}%，in_band={}）",
            sanity["wins"],
            sanity["decided"],
            sanity["win_rate"].as_f64().unwrap_or(0.0) * 100.0,
            ai_bench::MIRROR_BAND.0 * 100.0,
            ai_bench::MIRROR_BAND.1 * 100.0,
            sanity["in_band"],
        );
        if sanity["in_band"] != true {
            println!("[ai-bench] 注意: {}", sanity["note"].as_str().unwrap_or(""));
        }
    }

    let written = ai_bench::write_reports(run, &out_dir, args.seed)?;
    println!("[ai-bench] JSON → {}", written.json_path.display());
    println!("[ai-bench] MD   → {}", written.markdown_path.display());
    Ok(())
}
