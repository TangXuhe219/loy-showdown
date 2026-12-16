//! `belief_samples`：ADR-487 Batch D 决策样本信念摘要 CLI。
//!
//! 两种模式：
//! ```text
//! # ① 逐视角真实语料（battle_decision_cli decision_sample/v2）→ 附加 belief_summary
//! cargo run -p self-play --bin belief_samples -- enrich \
//!   --in decision_v2_all.jsonl --out decision_v2_all_belief.jsonl \
//!   --report belief_enrich_report.json --engine-rev protocol-corpus:v2
//!
//! # ② 冻结集自对弈样本导出（student observed + belief_summary + teacher_truth）
//! cargo run -p self-play --bin belief_samples -- selfplay \
//!   --frozen docs/evals/advisor/advisor_frozen_v1.json \
//!   --out docs/evals/advisor/belief_samples_selfplay.jsonl \
//!   --report docs/evals/advisor/belief_samples_selfplay_report.json
//! ```
//!
//! 退出码：0 成功且校验错误为 0；1 运行失败/校验错误 > 0。

use std::fs::File;
use std::io::{BufReader, BufWriter, Write};
use std::path::PathBuf;

use anyhow::{Context, Result};
use clap::{Parser, Subcommand};

use battle_ai::perception::belief::snapshot::VersionAnchors;
use self_play::advisor_eval::FrozenBundle;
use self_play::ai_bench;
use self_play::belief_samples::{enrich_view_samples, export_frozen_samples, EnrichOptions};

#[derive(Debug, Parser)]
#[command(
    name = "belief_samples",
    about = "ADR-487 Batch D：decision_sample/v2 的 belief_summary/v1 附加与自对弈样本导出",
    version
)]
struct Args {
    #[command(subcommand)]
    cmd: Cmd,
}

#[derive(Debug, Subcommand)]
enum Cmd {
    /// 读取逐视角 decision_sample/v2 JSONL，附加 belief_summary/v1 并写回。
    Enrich(EnrichArgs),
    /// 重放缓存的冻结集自对弈剧本，导出带 teacher_truth 的决策样本。
    Selfplay(SelfplayArgs),
    /// 打印 feature catalog 契约 JSON（供数据闸/训练侧对齐键集与来源）。
    Catalog,
}

#[derive(Debug, Parser)]
struct EnrichArgs {
    /// 输入逐视角 JSONL（battle_decision_cli 产出）。
    #[arg(long)]
    r#in: PathBuf,
    /// 输出 JSONL（输入字段保留 + additive belief_summary）。
    #[arg(long)]
    out: PathBuf,
    /// 可选报告 JSON 路径。
    #[arg(long)]
    report: Option<PathBuf>,
    /// 版本锚（缺失时由总结显式记 `anchors:*_missing` 降级码）。
    #[arg(long, default_value = "")]
    engine_rev: String,
    #[arg(long, default_value = "")]
    rules_hash: String,
    #[arg(long, default_value = "")]
    db_hash: String,
    #[arg(long)]
    prior_version: Option<String>,
    #[arg(long)]
    calibration_version: Option<String>,
}

#[derive(Debug, Parser)]
struct SelfplayArgs {
    /// 冻结集 JSON（advisor_frozen_v1.json）。
    #[arg(long, default_value = "docs/evals/advisor/advisor_frozen_v1.json")]
    frozen: PathBuf,
    /// 输出 JSONL。
    #[arg(long)]
    out: PathBuf,
    /// 可选报告 JSON 路径。
    #[arg(long)]
    report: Option<PathBuf>,
    /// 最多重放前 N 局源对局（缺省全部）。
    #[arg(long)]
    max_games: Option<usize>,
}

fn resolve_out(path: &PathBuf) -> PathBuf {
    if path.is_absolute() {
        path.clone()
    } else {
        ai_bench::repo_root().join(path)
    }
}

fn write_report(path: &Option<PathBuf>, value: &impl serde::Serialize) -> Result<()> {
    let Some(path) = path else {
        return Ok(());
    };
    let path = resolve_out(path);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .with_context(|| format!("创建报告目录失败: {}", parent.display()))?;
    }
    let text = serde_json::to_string_pretty(value).context("报告序列化失败")?;
    std::fs::write(&path, text).with_context(|| format!("写报告失败: {}", path.display()))?;
    println!("[belief-samples] report: {}", path.display());
    Ok(())
}

fn run_enrich(args: EnrichArgs) -> Result<i32> {
    let input_path = ai_bench::resolve_input(&args.r#in);
    let reader = BufReader::new(
        File::open(&input_path)
            .with_context(|| format!("打开输入失败: {}", input_path.display()))?,
    );
    let out_path = resolve_out(&args.out);
    if let Some(parent) = out_path.parent() {
        std::fs::create_dir_all(parent)
            .with_context(|| format!("创建输出目录失败: {}", parent.display()))?;
    }
    let mut writer = BufWriter::new(
        File::create(&out_path).with_context(|| format!("创建输出失败: {}", out_path.display()))?,
    );
    let options = EnrichOptions {
        anchors: VersionAnchors {
            engine_rev: args.engine_rev,
            rules_hash: args.rules_hash,
            db_hash: args.db_hash,
            prior_version: args.prior_version,
            calibration_version: args.calibration_version,
        },
    };
    let report = enrich_view_samples(reader, &mut writer, &options)?;
    writer.flush().context("flush 输出失败")?;
    println!(
        "[belief-samples] enrich in={} out={} views={} validation_errors={} degraded={} unique_hashes={}",
        report.input_samples,
        report.output_samples,
        report.views,
        report.validation_errors,
        report.degraded_samples,
        report.unique_summary_hashes
    );
    println!(
        "[belief-samples] out={} · active_without_species={} · unattributed_enemy_casts={}",
        out_path.display(),
        report.active_without_species,
        report.unattributed_enemy_casts
    );
    write_report(&args.report, &report)?;
    Ok(if report.validation_errors == 0 { 0 } else { 1 })
}

fn run_selfplay(args: SelfplayArgs) -> Result<i32> {
    let frozen_path = ai_bench::resolve_input(&args.frozen);
    let bytes = std::fs::read(&frozen_path)
        .with_context(|| format!("读取冻结集失败: {}", frozen_path.display()))?;
    let bundle: FrozenBundle = serde_json::from_slice(&bytes)
        .with_context(|| format!("解析冻结集失败: {}", frozen_path.display()))?;
    let (samples, report) = export_frozen_samples(&bundle, args.max_games)?;
    let out_path = resolve_out(&args.out);
    if let Some(parent) = out_path.parent() {
        std::fs::create_dir_all(parent)
            .with_context(|| format!("创建输出目录失败: {}", parent.display()))?;
    }
    let mut writer = BufWriter::new(
        File::create(&out_path).with_context(|| format!("创建输出失败: {}", out_path.display()))?,
    );
    for sample in &samples {
        let line = serde_json::to_string(sample).context("样本序列化失败")?;
        writeln!(writer, "{line}")?;
    }
    writer.flush().context("flush 输出失败")?;
    println!(
        "[belief-samples] selfplay games={} decisions={} validation_errors={} degraded={} unique_hashes={}",
        report.games,
        report.decisions,
        report.validation_errors,
        report.degraded_samples,
        report.unique_summary_hashes
    );
    println!("[belief-samples] out={}", out_path.display());
    write_report(&args.report, &report)?;
    Ok(if report.validation_errors == 0 { 0 } else { 1 })
}

fn main() {
    let args = Args::parse();
    if let Cmd::Catalog = args.cmd {
        let catalog = battle_ai::perception::belief::feature_catalog();
        let features: serde_json::Map<String, serde_json::Value> = catalog
            .into_iter()
            .map(|(k, src)| (k, serde_json::Value::String(src.as_str().to_string())))
            .collect();
        let doc = serde_json::json!({
            "schema_version": battle_ai::perception::belief::BELIEF_SUMMARY_SCHEMA,
            "snapshot_schema": battle_ai::perception::belief::BELIEF_SNAPSHOT_SCHEMA,
            "features": features,
        });
        println!(
            "{}",
            serde_json::to_string_pretty(&doc).expect("catalog 序列化失败")
        );
        return;
    }
    let result = match args.cmd {
        Cmd::Enrich(a) => run_enrich(a),
        Cmd::Selfplay(a) => run_selfplay(a),
        Cmd::Catalog => unreachable!(),
    };
    match result {
        Ok(0) => {}
        Ok(code) => std::process::exit(code),
        Err(e) => {
            eprintln!("[belief-samples] 失败: {e:#}");
            std::process::exit(2);
        }
    }
}
