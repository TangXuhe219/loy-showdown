//! A 轨整局 LLM harness 可行性 runner（A1 P-G2；离线、独立脚本形态）。
//!
//! ## 当前实际实现效果
//! - 从既有代表池 v3 配置取队伍（`pool_v3_meta_student.json`），按 `bench_teams`
//!   逐局轮转；`--opponent-plan` 指定对手序列（默认 rule_based×10 + human_clone_v2×10）。
//! - 两个臂（`--arm llm_harness` / `mcts_100`）共用同一队伍对、同一派生 seed 与同一
//!   阵亡暂停引擎；`llm_harness` 侧 0 逐决策交 Python `game_worker.py`（observed 工具桥），
//!   侧 1 为对手；`mcts_100` 侧 0 为全知 MCTS 100 配对基线。
//! - 预算/节奏由 `--threads` 控制（每局独立 worker 进程）；每局输出一条结果，汇总写
//!   `--out` JSON；harness 轨迹逐局落 `--log-dir`。
//! - 不改引擎规则/产品路径；仅用于 A1 整局可行性，不接产品默认路径。
//!
//! 合规：✅ L1-003 / L1-016 / L1-018 / L1-019 / L1-020；ADR-530 / ADR-531。

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use anyhow::{anyhow, bail, Context, Result};
use clap::Parser;
use serde_json::json;

use battle_ai::mcts_agent::MctsAgent;
use battle_ai::opponent_sampler::RandomOpponentSampler;
use battle_ai::perception::belief::snapshot::VersionAnchors;
use battle_ai::rollout_policy::HeuristicRolloutPolicy;
use battle_ai::rng::SimpleRng;
use battle_core::models::battle_skill_spec::BattleSkillSpec;
use self_play::ai_bench::{self, build_team, AgentDef, BuiltTeam, PoolConfig};
use self_play::db::Db;
use self_play::human_clone::{HumanCloneAgent, HumanCloneModel};
use self_play::llm_harness_agent::{LlmHarnessAgent, LlmHarnessAgentConfig};
use self_play::manifest;
use self_play::recorder::TurnRecorder;
use self_play::runner::{
    default_type_resolver, game_seed, run_game_guarded_opts_paused_faints, ScriptedOpts,
    SelfPlayAgent,
};
use self_play::world_sampler::build_belief_domain;

#[derive(Debug, Parser)]
#[command(name = "llm_harness_game", about = "A1 P-G2 whole-game LLM harness feasibility runner")]
struct Args {
    /// 代表池 v3 配置（绝对路径；含 teams/bench_teams/opponents）
    #[arg(long)]
    pool: PathBuf,
    /// 种子库 sqlite
    #[arg(long)]
    db: PathBuf,
    /// 臂：llm_harness | mcts_100
    #[arg(long, default_value = "llm_harness")]
    arm: String,
    /// 对局数（须等于 opponent-plan 计数之和）
    #[arg(long, default_value_t = 20)]
    games: usize,
    /// 对手序列（按序循环；例 `rule_based:10,human_clone_v2:10`）
    #[arg(long, default_value = "rule_based:10,human_clone_v2:10")]
    opponent_plan: String,
    /// 基准 seed（逐局 game_seed 派生；两臂同 seed 配对）
    #[arg(long, default_value_t = 20262501)]
    seed: u32,
    /// 并行局数（每局独立 worker 进程）
    #[arg(long, default_value_t = 1)]
    threads: usize,
    /// harness worker 脚本（tools/llm_harness/game_worker.py 绝对路径）
    #[arg(long, default_value = "tools/llm_harness/game_worker.py")]
    worker: PathBuf,
    /// 提示词（teacher_v2.md 绝对路径）
    #[arg(long, default_value = "tools/llm_harness/prompts/teacher_v2.md")]
    prompt: PathBuf,
    /// harness 逐局轨迹/日志输出目录
    #[arg(long, default_value = ".local/llm_harness_pilot/whole_game")]
    log_dir: PathBuf,
    /// BYOK API key 环境变量名（key 只从环境变量读取）
    #[arg(long, default_value = "MIMO_API_KEY")]
    api_key_env: String,
    /// human_clone 先验 JSON（缺省读 pool opponent.model）
    #[arg(long)]
    human_clone_model: Option<PathBuf>,
    /// 汇总输出 JSON
    #[arg(long)]
    out: PathBuf,
}

#[derive(Debug, Clone, serde::Serialize)]
struct GameResult {
    game_index: usize,
    arm: String,
    opponent: String,
    self_team: String,
    opp_team: String,
    seed0: u32,
    seed1: u32,
    rng_seed: u32,
    winner_idx: usize,
    end_reason: String,
    total_turns: i32,
    engine_error: bool,
    error_message: Option<String>,
    harness_log: Option<String>,
}

fn parse_plan(plan: &str, games: usize) -> Result<Vec<String>> {
    let mut seq = Vec::new();
    for part in plan.split(',') {
        let part = part.trim();
        if part.is_empty() {
            continue;
        }
        let (kind, count) = part
            .split_once(':')
            .ok_or_else(|| anyhow!("opponent-plan 片段缺 ':': {part}"))?;
        let n: usize = count.parse().context("opponent-plan 计数非法")?;
        for _ in 0..n {
            seq.push(kind.to_string());
        }
    }
    if seq.len() != games {
        bail!("games={games} 与 opponent-plan 计数 {} 不一致", seq.len());
    }
    Ok(seq)
}

fn find_opponent<'a>(cfg: &'a PoolConfig, key: &str) -> Result<&'a AgentDef> {
    cfg.opponents
        .iter()
        .find(|d| d.id == key || d.kind == key)
        .ok_or_else(|| anyhow!("pool 中找不到对手 `{key}`（id/kind）"))
}

fn build_mcts100() -> SelfPlayAgent {
    let mut mcts = MctsAgent::new(
        Box::new(RandomOpponentSampler::new()),
        Some(Box::new(HeuristicRolloutPolicy::new(default_type_resolver))),
        0,
        20,
        default_type_resolver,
    )
    .with_seed(0);
    mcts.seeded_iteration_budget = 100;
    mcts = mcts.without_frontier_heuristics();
    SelfPlayAgent::Mcts(mcts)
}

fn build_opponent(
    def: &AgentDef,
    human_model: Option<Arc<HumanCloneModel>>,
) -> Result<SelfPlayAgent> {
    match def.kind.as_str() {
        "rule_based" => Ok(SelfPlayAgent::rule(default_type_resolver)),
        "human_clone" => {
            let model = human_model
                .ok_or_else(|| anyhow!("human_clone 对手 `{}` 缺模型", def.id))?;
            Ok(SelfPlayAgent::HumanClone(Box::new(HumanCloneAgent::new(
                model, None,
            ))))
        }
        "mcts" => {
            let iterations = def.iterations.unwrap_or(800).max(1);
            let mut mcts = MctsAgent::new(
                Box::new(RandomOpponentSampler::new()),
                Some(Box::new(HeuristicRolloutPolicy::new(default_type_resolver))),
                0,
                20,
                default_type_resolver,
            )
            .with_seed(0);
            mcts.seeded_iteration_budget = iterations;
            if !def.frontier_heuristics.unwrap_or(false) {
                mcts = mcts.without_frontier_heuristics();
            }
            Ok(SelfPlayAgent::Mcts(mcts))
        }
        other => bail!("llm_harness_game 未支持的对手 kind: {other}"),
    }
}

fn main() -> Result<()> {
    let args = Args::parse();
    if args.arm != "llm_harness" && args.arm != "mcts_100" {
        bail!("--arm 只支持 llm_harness | mcts_100（实际 {}）", args.arm);
    }
    let pool_bytes = std::fs::read(&args.pool)
        .with_context(|| format!("读取池配置失败: {}", args.pool.display()))?;
    let cfg = PoolConfig::from_slice(&pool_bytes)
        .with_context(|| format!("池配置校验失败: {}", args.pool.display()))?;
    let db = Db::open(&args.db)
        .with_context(|| format!("打开种子库失败: {}", args.db.display()))?;
    let db_hash = manifest::hash_file(&args.db).unwrap_or_else(|_| "unreadable".into());
    let rule_hash = db.rule_hash();
    let global_pool: HashMap<String, BattleSkillSpec> = db
        .all_skills()?
        .iter()
        .map(|r| (r.name.clone(), self_play::convert::skill_row_to_spec(r)))
        .collect();
    if global_pool.is_empty() {
        bail!("种子库技能表为空");
    }
    let teams: Vec<BuiltTeam> = cfg
        .teams
        .iter()
        .map(|t| build_team(t, &db))
        .collect::<Result<_>>()?;
    let team_by_id: HashMap<String, BuiltTeam> = teams
        .iter()
        .map(|t| (t.id.clone(), t.clone()))
        .collect();
    let bench_ids: Vec<String> = if cfg.bench_teams.is_empty() {
        cfg.teams.iter().map(|t| t.id.clone()).collect()
    } else {
        cfg.bench_teams.clone()
    };
    if bench_ids.is_empty() {
        bail!("bench_teams 为空");
    }
    let opponents = parse_plan(&args.opponent_plan, args.games)?;

    let needs_domain = args.arm == "llm_harness";
    let domain = if needs_domain {
        Some(Arc::new(build_belief_domain(&db, &db_hash)?))
    } else {
        None
    };
    let anchors = VersionAnchors {
        engine_rev: manifest::git_rev(),
        rules_hash: rule_hash.clone(),
        db_hash: db_hash.clone(),
        prior_version: None,
        calibration_version: None,
    };
    let human_model = if opponents.iter().any(|k| {
        find_opponent(&cfg, k)
            .map(|d| d.kind == "human_clone")
            .unwrap_or(false)
    }) {
        let path = if let Some(p) = &args.human_clone_model {
            p.clone()
        } else {
            let d = find_opponent(&cfg, "human_clone_v2")?;
            ai_bench::resolve_input(Path::new(
                d.model.as_deref().ok_or_else(|| anyhow!("human_clone_v2 缺 model"))?,
            ))
        };
        Some(Arc::new(HumanCloneModel::load_path(&path)?))
    } else {
        None
    };

    let log_dir = if args.log_dir.is_absolute() {
        args.log_dir.clone()
    } else {
        std::env::current_dir()?.join(&args.log_dir)
    };
    std::fs::create_dir_all(&log_dir)?;

    let run_one = |g: usize| -> Result<GameResult> {
        let opp_key = &opponents[g];
        let opp_def = find_opponent(&cfg, opp_key)?;
        let n = bench_ids.len();
        let self_id = &bench_ids[g % n];
        let opp_id = &bench_ids[(g + 1) % n];
        let self_team = team_by_id
            .get(self_id)
            .ok_or_else(|| anyhow!("bench team 未定义: {self_id}"))?;
        let opp_team = team_by_id
            .get(opp_id)
            .ok_or_else(|| anyhow!("bench team 未定义: {opp_id}"))?;
        let key = g as u64;
        let seed0 = game_seed(args.seed, key * 2 + 1);
        let seed1 = game_seed(args.seed, key * 2 + 2);
        let rng_seed = game_seed(args.seed, key * 2 + 9);
        let mut a0 = if args.arm == "llm_harness" {
            let game_id = format!("{}_g{:03}_{}", args.arm, g, opp_def.id);
            let log_path = log_dir.join(format!("{game_id}.jsonl"));
            let agent = LlmHarnessAgent::new(LlmHarnessAgentConfig {
                worker_path: args.worker.clone(),
                prompt_path: args.prompt.clone(),
                log_path: log_path.clone(),
                api_key_env: args.api_key_env.clone(),
                domain: domain
                    .clone()
                    .ok_or_else(|| anyhow!("llm_harness 臂缺 belief domain"))?,
                prior: None,
                prior_version: None,
                anchors: anchors.clone(),
                game_id,
            })?;
            SelfPlayAgent::Harness(Box::new(agent))
        } else {
            build_mcts100()
        };
        let mut a1 = build_opponent(opp_def, human_model.clone())?;
        a0.set_seed(seed0 as u64);
        a1.set_seed(seed1 as u64);
        let mut rng = SimpleRng::from_seed(rng_seed);
        let mut rec = TurnRecorder::benchmark();
        let outcome = run_game_guarded_opts_paused_faints(
            g,
            &self_team.sourced,
            &opp_team.sourced,
            &global_pool,
            &mut rng,
            &mut rec,
            &mut a0,
            &mut a1,
            None,
            &ScriptedOpts::default(),
        );
        let engine_error = outcome.end_reason == "engine_error";
        Ok(GameResult {
            game_index: g,
            arm: args.arm.clone(),
            opponent: opp_def.id.clone(),
            self_team: self_id.clone(),
            opp_team: opp_id.clone(),
            seed0,
            seed1,
            rng_seed,
            winner_idx: outcome.winner_idx,
            end_reason: outcome.end_reason.clone(),
            total_turns: outcome.total_turns,
            engine_error,
            error_message: outcome.error_message.clone(),
            harness_log: if args.arm == "llm_harness" {
                Some(log_dir.join(format!("{}_g{:03}_{}.jsonl", args.arm, g, opp_def.id)).to_string_lossy().to_string())
            } else {
                None
            },
        })
    };

    let threads = args.threads.max(1).min(args.games.max(1));
    let results: Vec<Result<GameResult>> = if threads == 1 {
        (0..args.games).map(run_one).collect()
    } else {
        let next = std::sync::atomic::AtomicUsize::new(0);
        std::thread::scope(|scope| {
            let handles: Vec<_> = (0..threads)
                .map(|_| {
                    scope.spawn(|| {
                        let mut local = Vec::new();
                        loop {
                            let g = next.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                            if g >= args.games {
                                break;
                            }
                            local.push(run_one(g));
                        }
                        local
                    })
                })
                .collect();
            let mut all = Vec::new();
            for h in handles {
                match h.join() {
                    Ok(mut v) => all.append(&mut v),
                    Err(_) => all.push(Err(anyhow!("game worker thread panicked"))),
                }
            }
            all
        })
    };
    let mut games: Vec<GameResult> = Vec::new();
    for r in results {
        games.push(r?);
    }
    games.sort_by_key(|g| g.game_index);
    let wins = games
        .iter()
        .filter(|g| !g.engine_error && g.end_reason != "max_turns" && g.winner_idx == 0)
        .count();
    let timeouts = games.iter().filter(|g| g.end_reason == "max_turns").count();
    let engine_errors = games.iter().filter(|g| g.engine_error).count();
    let decided = games
        .iter()
        .filter(|g| !g.engine_error && g.end_reason != "max_turns")
        .count();
    let summary = json!({
        "schema": "llm_harness_whole_game/v1",
        "arm": args.arm,
        "seed": args.seed,
        "pool": args.pool.to_string_lossy(),
        "db": args.db.to_string_lossy(),
        "db_hash": db_hash,
        "rule_hash": rule_hash,
        "engine_rev": manifest::git_rev(),
        "games": games,
        "summary": {
            "games": games.len(),
            "wins": wins,
            "losses": decided.saturating_sub(wins),
            "decided": decided,
            "win_rate_games": if games.is_empty() { None } else { Some(wins as f64 / games.len() as f64) },
            "win_rate_decided": if decided == 0 { None } else { Some(wins as f64 / decided as f64) },
            "timeouts": timeouts,
            "engine_errors": engine_errors,
        },
        "notes": [
            "A1 P-G2 整局可行性：两臂共用队伍对/种子/阵亡暂停引擎；仅描述性对比，不作资格结论",
            "bench 轮转：self=bench[g%n], opp=bench[(g+1)%n]；opponent_plan 按序分配",
            "mcts_100 为全知参照臂；llm_harness 为 observed 工具桥教师"
        ]
    });
    if let Some(parent) = args.out.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)?;
        }
    }
    std::fs::write(&args.out, serde_json::to_string_pretty(&summary)? + "\n")?;
    println!(
        "{}",
        serde_json::to_string(&serde_json::json!({
            "out": args.out.to_string_lossy(),
            "games": games.len(),
            "wins": wins,
            "decided": decided,
            "timeouts": timeouts,
            "engine_errors": engine_errors,
        }))?
    );
    Ok(())
}
