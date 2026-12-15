//! `belief_eval`：信念快照覆盖基线 CLI（ADR-487 Batch A · 只读观测）。
//!
//! ```text
//! cargo run -p self-play --bin belief_eval -- \
//!   --frozen docs/evals/advisor/advisor_frozen_v1.json \
//!   --out docs/evals/advisor
//!
//! cargo run -p self-play --bin belief_eval -- --selftest --frozen ...
//! ```
//!
//! 退出码：0 = 成功；非 0 = 输入/运行失败或 selftest 不一致。

use std::path::PathBuf;

use anyhow::{Context, Result};
use clap::Parser;

use self_play::advisor_eval::FrozenBundle;
use self_play::ai_bench;
use self_play::belief_eval;

#[derive(Debug, Parser)]
#[command(
    name = "belief_eval",
    about = "信念快照覆盖基线（ADR-487 Batch A）：冻结集只读覆盖报告",
    version
)]
struct Args {
    /// ADR-486 冻结集 JSON（advisor_frozen_v1.json）。
    #[arg(long, default_value = "docs/evals/advisor/advisor_frozen_v1.json")]
    frozen: PathBuf,

    /// 输出目录（缺省仓库根 docs/evals/advisor）。
    #[arg(long, default_value = "docs/evals/advisor")]
    out: PathBuf,

    /// 复现性自检：同输入双跑（JSON + Markdown）逐字节一致才 exit 0。
    #[arg(long)]
    selftest: bool,
}

fn main() -> Result<()> {
    let args = Args::parse();
    let frozen_path = ai_bench::resolve_input(&args.frozen);
    let bytes = std::fs::read(&frozen_path)
        .with_context(|| format!("读取冻结集失败: {}", frozen_path.display()))?;
    let bundle: FrozenBundle = serde_json::from_slice(&bytes)
        .with_context(|| format!("解析冻结集失败: {}", frozen_path.display()))?;
    println!(
        "[belief-eval] frozen={} schema={} seed={} games={} decisions={} selftest={}",
        ai_bench::display_path(&frozen_path),
        bundle.schema,
        bundle.meta.seed,
        bundle.source_games.len(),
        bundle.decisions.len(),
        args.selftest
    );
    if args.selftest {
        belief_eval::self_test(&bundle)?;
        println!("[belief-eval] selftest 通过：同输入双跑 JSON/Markdown 逐字节一致");
        return Ok(());
    }
    let (report, markdown) = belief_eval::evaluate_frozen_belief(&bundle)?;
    let out_dir = if args.out.is_absolute() {
        args.out.clone()
    } else {
        ai_bench::repo_root().join(&args.out)
    };
    let (json_path, md_path) =
        belief_eval::write_outputs(&out_dir, bundle.meta.seed, &report, &markdown)?;
    println!(
        "[belief-eval] 报告: {} · {} · frozen_hash={}",
        json_path.display(),
        md_path.display(),
        report["manifest"]["frozen_hash"].as_str().unwrap_or("")
    );
    println!(
        "[belief-eval] decisions={} unique_hashes={} mismatches={} active_species={} interval_coverage={}",
        report["summary"]["decisions"].as_u64().unwrap_or(0),
        report["summary"]["unique_snapshot_hashes"].as_u64().unwrap_or(0),
        report["summary"]["duplicate_build_mismatches"].as_u64().unwrap_or(0),
        report["revealed"]["active_species_revealed"]["hits"].as_u64().unwrap_or(0),
        report["stats_interval"]["interval_coverage_of_revealed_slots"]["rate"].as_f64().unwrap_or(0.0)
    );
    Ok(())
}
