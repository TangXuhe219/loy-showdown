//! `replay_gate`：逐帧精确回放闸（**RM 线 1a · ADR-467 · CORR-BATTLE-089**）。
//!
//! ```text
//! # 主闸：固定种子自生成 20 局 → 逐局重放 → 逐帧比对（+ 跨局隔离 10 局）
//! cargo run -p self-play --bin replay_gate -- \
//!   --games 20 --seed 20261211 \
//!   --config docs/evals/ai-bench/pool_v1.json \
//!   --out docs/data/replay_gate_report.json
//!
//! # 复现性自检：同种子双跑，报告逐字节一致才 exit 0
//! cargo run -p self-play --bin replay_gate -- --selftest
//! ```
//!
//! ## 判据（机械）
//!
//! - **局级**：一局内「生成轨迹」与「重放轨迹」逐帧全等（`battle_record::frame_diff`：
//!   帧数 / 回合 / 调用种类 / 前态指纹 / 后态指纹 / 事件序列逐项）；
//! - **隔离**：同进程把 ≥10 局连续重放多轮，任一轮结果与首轮不同 ⇒ 跨局泄漏计数 + 最小形态；
//! - **自检**：整条管线双跑，`serde_json` 报告逐字节相等。
//!
//! 退出码：0 = 全部严格一致且无泄漏（selftest 时要求逐字节一致）；1 = 有失配/泄漏；
//! 2 = 用法/输入失败（不产出半份报告）。

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use anyhow::{bail, Context, Result};
use battle_ai::rng::SimpleRng;
use battle_core::models::BattleSkillSpec;
use battle_record::frame_diff::compare_frames;
use clap::Parser;

use self_play::ai_bench::{build_team, display_path, resolve_input, PoolConfig};
use self_play::db::Db;
use self_play::recorder::TurnRecorder;
use self_play::replay_gate::{
    build_report, replay_game, run_corpus_isolation, GameGateResult, GateReport, IsolationReport,
    SelftestReport, TracedGame, HISTORICAL_LEAK_DEBT, SCHEMA,
};
use self_play::runner::{default_type_resolver, game_seed, run_game_traced, SelfPlayAgent};
use self_play::sampler::SourcedSide;

#[derive(Debug, Parser)]
#[command(
    name = "replay_gate",
    about = "逐帧精确回放闸（RM 线 1a）：自生成局 → 引擎重放 → 逐帧比对 + 跨局隔离",
    version
)]
struct Args {
    /// 生成的局数（N ≥ 20 为交付口径；默认 20）。
    #[arg(long, default_value_t = 20)]
    games: usize,

    /// 基准种子（每局用 `game_seed(seed, game_index)` 派生，与线程无关）。
    #[arg(long, default_value_t = 20261211)]
    seed: u32,

    /// 池配置（复用 ai-bench 固定队伍，禁止另造队伍口径）。
    #[arg(long, default_value = "docs/evals/ai-bench/pool_v1.json")]
    config: PathBuf,

    /// 种子库路径（缺省取池配置 `db`，再缺省 `.dev_data/loy_showdown.sqlite`）。
    #[arg(long)]
    db: Option<PathBuf>,

    /// 隔离检查的局数（同进程连续重放；默认 10，低于 10 会告警）。
    #[arg(long, default_value_t = 10)]
    isolation_games: usize,

    /// 隔离检查的轮数（每轮把所有选中局各重放一次；默认 2）。
    #[arg(long, default_value_t = 2)]
    isolation_rounds: usize,

    /// 语料包目录（层二产物；提供后追加「真实语料包跨局隔离」检查）。
    #[arg(long)]
    corpus_bundles: Option<PathBuf>,

    /// 语料包跨局隔离的包数上限（默认 10，与「≥10 局连续重放」口径一致）。
    #[arg(long, default_value_t = 10)]
    corpus_isolation_limit: usize,

    /// 报告输出路径（缺省 `docs/data/replay_gate_report.json`）。
    #[arg(long, default_value = "docs/data/replay_gate_report.json")]
    out: PathBuf,

    /// 不写报告文件，仅打印摘要。
    #[arg(long)]
    no_write: bool,

    /// 复现性自检：整条管线双跑，报告逐字节一致才 exit 0。
    #[arg(long)]
    selftest: bool,
}

fn main() {
    if let Err(error) = run(Args::parse()) {
        eprintln!("[replay-gate] 失败: {error:#}");
        std::process::exit(2);
    }
}

fn run(args: Args) -> Result<()> {
    if args.games < 20 {
        eprintln!(
            "[replay-gate] 注意：--games {} < 20（交付口径要求 N ≥ 20）",
            args.games
        );
    }
    if args.isolation_games < 10 {
        eprintln!(
            "[replay-gate] 注意：--isolation-games {} < 10（跨局隔离口径要求 ≥ 10）",
            args.isolation_games
        );
    }
    if args.isolation_rounds < 2 {
        bail!("--isolation-rounds 必须 ≥ 2（否则无法比较跨轮重放）");
    }

    let inputs = load_inputs(&args)?;

    if args.selftest {
        let first = run_pipeline(&args, &inputs)?;
        let second = run_pipeline(&args, &inputs)?;
        let a = first.to_json_pretty();
        let b = second.to_json_pretty();
        let byte_identical = a == b;
        let first_diff_at = if byte_identical {
            None
        } else {
            Some(
                a.bytes()
                    .zip(b.bytes())
                    .position(|(x, y)| x != y)
                    .unwrap_or_else(|| a.len().min(b.len())),
            )
        };
        let mut report = first;
        report.selftest = Some(SelftestReport {
            runs: 2,
            byte_identical,
            first_diff_at,
        });
        print_summary(&report);
        if !byte_identical {
            println!("[replay-gate] selftest: 双跑报告不一致（首处差异字节 {first_diff_at:?}）");
            std::process::exit(1);
        }
        println!("[replay-gate] selftest: 双跑报告逐字节一致");
        let ok = report.strict_games == report.games_requested
            && report.isolation.leaks == 0
            && corpus_ok(&report);
        write_report(&args, &report)?;
        if !ok {
            std::process::exit(1);
        }
        return Ok(());
    }

    let report = run_pipeline(&args, &inputs)?;
    print_summary(&report);
    let ok = report.strict_games == report.games_requested
        && report.isolation.leaks == 0
        && corpus_ok(&report);
    write_report(&args, &report)?;
    if !ok {
        std::process::exit(1);
    }
    Ok(())
}

struct Inputs {
    global_pool: HashMap<String, BattleSkillSpec>,
    teams: Vec<SourcedSide>,
    team_ids: Vec<String>,
}

fn load_inputs(args: &Args) -> Result<Inputs> {
    let config_path = resolve_input(&args.config);
    let config_bytes = std::fs::read(&config_path)
        .with_context(|| format!("读取池配置失败: {}", config_path.display()))?;
    let cfg = PoolConfig::from_slice(&config_bytes)
        .with_context(|| format!("池配置校验失败: {}", config_path.display()))?;

    let db_path = resolve_input(
        &args
            .db
            .clone()
            .or_else(|| cfg.db.as_ref().map(PathBuf::from))
            .unwrap_or_else(|| PathBuf::from(".dev_data/loy_showdown.sqlite")),
    );
    let db =
        Db::open(&db_path).with_context(|| format!("打开种子库失败: {}", db_path.display()))?;
    let global_pool: HashMap<String, BattleSkillSpec> = db
        .all_skills()?
        .iter()
        .map(|row| (row.name.clone(), self_play::convert::skill_row_to_spec(row)))
        .collect();
    if global_pool.is_empty() {
        bail!("种子库技能表为空");
    }

    let wanted: Vec<&str> = if cfg.bench_teams.is_empty() {
        cfg.teams.iter().map(|team| team.id.as_str()).collect()
    } else {
        cfg.bench_teams.iter().map(String::as_str).collect()
    };
    let mut teams = Vec::new();
    let mut team_ids = Vec::new();
    for id in &wanted {
        let Some(def) = cfg.teams.iter().find(|team| team.id == *id) else {
            bail!("bench_teams 引用未定义队伍: {id}");
        };
        let built = build_team(def, &db).with_context(|| format!("构建队伍失败: {id}"))?;
        for note in &built.degradations {
            eprintln!("[replay-gate] 队伍 {id} 降级: {note}");
        }
        teams.push(built.sourced);
        team_ids.push(built.id);
    }
    if teams.len() < 2 {
        bail!("逐帧回放闸需要 ≥ 2 支固定队伍（当前 {}）", teams.len());
    }
    Ok(Inputs {
        global_pool,
        teams,
        team_ids,
    })
}

fn run_pipeline(args: &Args, inputs: &Inputs) -> Result<GateReport> {
    eprintln!(
        "[replay-gate] 队伍轮换：{}（seed 基 {}）",
        inputs.team_ids.join(" / "),
        args.seed
    );
    let mut traced_games: Vec<TracedGame> = Vec::new();
    let mut results: Vec<GameGateResult> = Vec::new();

    for game in 0..args.games {
        let seed = game_seed(args.seed, game as u64);
        let team0 = &inputs.teams[game % inputs.teams.len()];
        let team1 = &inputs.teams[(game + 1) % inputs.teams.len()];
        let mut rng = SimpleRng::from_seed(seed);
        let mut rec = TurnRecorder::benchmark();
        let mut agent0 = SelfPlayAgent::rule(default_type_resolver);
        let mut agent1 = SelfPlayAgent::rule(default_type_resolver);
        let (outcome, traced) = run_game_traced(
            game,
            team0,
            team1,
            &inputs.global_pool,
            &mut rng,
            &mut rec,
            &mut agent0,
            &mut agent1,
        );
        if let Some(error) = outcome.error_message.as_ref() {
            bail!("第 {game} 局生成期引擎异常（不可比）：{error}");
        }

        let expected: Vec<battle_record::frame_diff::Frame> =
            traced.ops.iter().map(|op| op.frame.clone()).collect();
        let pause_frames = traced
            .ops
            .iter()
            .filter(|op| {
                op.resolutions.pending_switch.is_some()
                    || op.resolutions.pending_evolution.is_some()
            })
            .count();
        let replayed = replay_game(&traced);
        let made = |diff, replay_error: Option<String>| GameGateResult {
            game,
            seed,
            winner_idx: traced.winner_idx,
            end_reason: traced.end_reason.clone(),
            total_turns: traced.total_turns,
            diff,
            replay_error,
            pause_frames,
        };
        let result = match replayed {
            Ok(frames) => made(compare_frames(&expected, &frames), None),
            Err(error) => made(compare_frames(&expected, &[]), Some(format!("{error}"))),
        };
        println!(
            "[replay-gate] 局 {game:02} seed={seed} 回合={} 帧={} 一致帧={} {}",
            traced.total_turns,
            result.diff.frames_expected,
            result.diff.matched_frames,
            if result.strict_match() {
                "OK"
            } else {
                "MISMATCH"
            }
        );
        results.push(result);
        traced_games.push(traced);
    }

    let isolation = run_isolation(args, &traced_games);
    let corpus_isolation = match &args.corpus_bundles {
        None => None,
        Some(dir) => run_corpus_isolation_on(dir, args.corpus_isolation_limit)?,
    };
    Ok(build_report(
        args.seed,
        args.games,
        &results,
        isolation,
        corpus_isolation,
    ))
}

/// 跨局隔离：同进程连续重放 ≥ `isolation_games` 局多轮，任一轮与首轮不同 ⇒ 泄漏。
fn run_isolation(args: &Args, games: &[TracedGame]) -> IsolationReport {
    let picked: Vec<usize> = (0..games.len().min(args.isolation_games)).collect();
    let mut baselines: HashMap<usize, Vec<battle_record::frame_diff::Frame>> = HashMap::new();
    let mut leaks = 0usize;
    let mut leak_details: Vec<String> = Vec::new();
    let mut script_errors: Vec<String> = Vec::new();

    for round in 0..args.isolation_rounds {
        for &game in &picked {
            match replay_game(&games[game]) {
                Ok(frames) => {
                    if round == 0 {
                        baselines.insert(game, frames);
                    } else if let Some(baseline) = baselines.get(&game) {
                        let diff = compare_frames(baseline, &frames);
                        if !diff.is_match() {
                            leaks += 1;
                            let detail = diff
                                .mismatches
                                .first()
                                .map(|mismatch| {
                                    format!(
                                        "局 {game} 第 {round} 轮重放：帧 {} 域 {} 期望 {} 实际 {}",
                                        mismatch.frame,
                                        mismatch.domain,
                                        truncate(&mismatch.expected, 120),
                                        truncate(&mismatch.actual, 120)
                                    )
                                })
                                .unwrap_or_else(|| format!("局 {game} 第 {round} 轮：帧数不一致"));
                            if leak_details.len() < 20 {
                                leak_details.push(detail);
                            }
                        }
                    }
                }
                Err(error) => {
                    if round == 0 {
                        script_errors.push(format!("局 {game}: {error}"));
                    }
                }
            }
        }
    }
    let reproduced = leaks > 0;
    if !script_errors.is_empty() {
        leak_details.insert(
            0,
            format!(
                "脚本重放失败（非泄漏，属脚本/输入问题）: {}",
                script_errors.join("；")
            ),
        );
    }
    IsolationReport {
        historical_debt: HISTORICAL_LEAK_DEBT.to_string(),
        games_checked: picked.len(),
        replays_per_game: args.isolation_rounds,
        leaks,
        leak_details,
        reproduced,
    }
}

/// 真实语料包跨局隔离：读目录内 `battle_session_replay/v1` 包（前 N 个），
/// 同一进程连续 `drive` 两轮，签名不同即泄漏。
fn run_corpus_isolation_on(
    dir: &Path,
    limit: usize,
) -> Result<Option<self_play::replay_gate::CorpusIsolationReport>> {
    let dir = resolve_input(dir);
    if !dir.is_dir() {
        bail!("语料包目录不存在: {}", dir.display());
    }
    let mut files: Vec<PathBuf> = std::fs::read_dir(&dir)
        .with_context(|| format!("读语料包目录失败: {}", dir.display()))?
        .filter_map(|entry| entry.ok().map(|entry| entry.path()))
        .filter(|path| path.extension().and_then(|ext| ext.to_str()) == Some("json"))
        .collect();
    files.sort();
    files.truncate(limit.max(1));
    let mut bundles = Vec::new();
    for file in &files {
        let raw = std::fs::read_to_string(file)
            .with_context(|| format!("读语料包失败: {}", file.display()))?;
        let replay = battle_record::session_replay::SessionReplay::from_json(&raw)
            .map_err(|error| anyhow::anyhow!("语料包校验失败（{}）: {error}", file.display()))?;
        bundles.push(replay);
    }
    if bundles.is_empty() {
        bail!("语料包目录内无 .json: {}", dir.display());
    }
    let (skills, loaded) = boundary_common::replay_bundle::load_skill_specs(None);
    if !loaded {
        bail!("技能表加载失败（assets/seed_data/skills.json）");
    }
    println!(
        "[replay-gate] 语料跨局隔离：{} 包 × 2 轮（技能表 {} 条）",
        bundles.len(),
        skills.len()
    );
    Ok(Some(run_corpus_isolation(
        &bundles,
        &skills,
        boundary_common::parse::type_multiplier,
        2,
    )))
}

/// 语料隔离未接入（`None`）不算失败；接入后必须 0 泄漏。
fn corpus_ok(report: &GateReport) -> bool {
    report
        .corpus_isolation
        .as_ref()
        .map(|corpus| corpus.leaks == 0)
        .unwrap_or(true)
}

fn print_summary(report: &GateReport) {
    println!(
        "[replay-gate] schema={SCHEMA} seed={} 局数={} 逐帧一致 {}/{} 帧一致 {}/{} 泄漏 {} 暂停分支帧 {}",
        report.seed,
        report.games_completed,
        report.strict_games,
        report.games_requested,
        report.matched_frames,
        report.total_frames,
        report.isolation.leaks,
        report.pause_path_frames
    );
    for game in &report.per_game {
        if !game.strict_match {
            println!(
                "[replay-gate] 失配：局 {} seed={} 失配条数 {}（帧 {}/{}）",
                game.game, game.seed, game.mismatch_total, game.matched_frames, game.frames
            );
            for mismatch in game.mismatches.iter().take(10) {
                println!(
                    "  - 帧 {} 事件 {:?} 域 {} 期望={} 实际={}",
                    mismatch.frame,
                    mismatch.event_index,
                    mismatch.domain,
                    mismatch.expected,
                    mismatch.actual
                );
            }
            if let Some(error) = &game.replay_error {
                println!("  - 重放脚本错误: {error}");
            }
        }
    }
    for detail in report.isolation.leak_details.iter().take(5) {
        println!("[replay-gate] 隔离: {detail}");
    }
    if let Some(corpus) = &report.corpus_isolation {
        println!(
            "[replay-gate] 语料跨局隔离: {} 包 × {} 轮 泄漏 {}",
            corpus.bundles_checked, corpus.rounds, corpus.leaks
        );
        for detail in corpus.leak_details.iter().take(5) {
            println!("[replay-gate] 语料隔离: {detail}");
        }
    }
}

fn write_report(args: &Args, report: &GateReport) -> Result<()> {
    if args.no_write {
        return Ok(());
    }
    let path = repo_root().join(&args.out);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .with_context(|| format!("创建报告目录失败: {}", parent.display()))?;
    }
    std::fs::write(&path, report.to_json_pretty())
        .with_context(|| format!("写报告失败: {}", path.display()))?;
    println!("[replay-gate] 报告已写入: {}", display_path(&path));
    Ok(())
}

fn truncate(value: &str, max_chars: usize) -> String {
    if value.chars().count() <= max_chars {
        return value.to_string();
    }
    value.chars().take(max_chars).collect::<String>() + "…"
}

fn repo_root() -> PathBuf {
    // CARGO_MANIFEST_DIR = <repo>/core/self-play ⇒ 上两级 = 仓库根。
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .ancestors()
        .nth(2)
        .map(Path::to_path_buf)
        .unwrap_or_else(|| PathBuf::from("."))
}
