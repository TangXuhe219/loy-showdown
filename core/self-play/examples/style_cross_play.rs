//! 三风格真实交叉对弈探针（ADR-505 下一步实验件）。
//!
//! 用 `runner::run_game_guarded_opts_paused_faints` 跑无头对局：
//! - 受测机体：`balanced / conservative / aggressive`（StyleAgent：MCTS 根层 Q + 局面画像分项）；
//! - 对照组：同迭代/同种子的纯 MCTS（只看 Q 最高）与规则 AI。
//! 每个对位在池队伍对上打若干局并交换先后手，汇总角色胜场/超时/异常。
//!
//! 两种口径：
//! - **默认（--belief-k 0）**：全知状态单世界搜索（旧口径，StyleAgent 只读 `style_policy` 单世界路径）。
//! - **observed/belief（--belief-k K>0）**：风格与纯 Q 对照都挂 `StyleBeliefConfig`（ADR-487 同源
//!   观测跟踪器 + 信念快照 + K 世界采样）；每次决策只用公开观测（协议名单/在场/施放史）采样 K 个
//!   隐藏配置世界，总迭代预算跨 K 世界均分；画像分项按世界加权平均；Q 的 low/high 为世界加权
//!   上下尾（`--q-tail-alpha`）。K=1 = 单世界信念采样对照，K>1 = 多世界。
//!   注意：`rule` 对照仍用引擎全知状态（RuleBasedAgent 不消费观测），故 belief 模式下
//!   style/mcts vs rule 是「观测受测方 vs 全知规则」的参考读数，不用于观测口径的严格强弱结论。
//!
//! 口径/限制（如实登记）：
//! - 同 seed 同参数可复现；结果只作 pilot，不接产品默认配置；
//! - 全知口径下风格使用单世界 MCTS 的根层 Q（QStats mean/low/high 同值），画像分项按
//!   `style_policy` 默认权重（calibrated_v3）；belief 口径下风格使用多世界加权 Q 与特征聚合；
//! - 强制换人由 runner 阵亡暂停模式交给 `StyleAgent::choose_forced_switch`（belief 口径下同样
//!   按信念世界聚合画像分项；纯 Q 对照返回 None 走历史默认「首个存活」）；
//! - 每对位逐局机体重建（观测跟踪不跨局保留）；belief 统计（decisions/fallbacks/worlds_total）
//!   按 pairing 聚合写入 summary。
//! - 可选 `--export-teacher-dir`：对风格机体的每次实际决策（action_selection / forced_switch）
//!   采集 `StyleDecisionTrace`，按三风格分目录导出 `teacher_label/v3` 兼容的
//!   `teacher_labels.jsonl` + `teacher_batch_manifest.json`（与 `style_probe` 导出同格式；
//!   需 `--belief-k > 0` 以提供 `features_observed` 所需的公开可见性）。

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::io::{BufWriter, Write as _};
use std::path::PathBuf;
use std::sync::Arc;

use anyhow::{anyhow, bail, Context, Result};
use clap::Parser;
use serde_json::{json, Value};

use battle_ai::deep_advisor::action_id_for;
use battle_ai::perception::belief::prior_bundle::PriorBundle;
use battle_ai::perception::belief::snapshot::VersionAnchors;
use battle_ai::perception::belief::world_sampler::{
    BeliefWorldConfig, DEFAULT_MAX_LINEUP_HYPOTHESES, MAX_WORLDS,
};
use battle_ai::perception::belief::world_search::BeliefVisibilityPolicy;
use battle_ai::rng::SimpleRng;
use battle_ai::opponent_sampler::OpponentSamplerKind;
use battle_ai::value_network::{PolicyNetClient, TractPolicyNetClient};
use battle_core::models::battle_action::ACTION_SLOT_COUNT;
use battle_core::models::battle_skill_spec::BattleSkillSpec;
use battle_core::state_encoder::StateEncoder;

use self_play::advisor_eval::reveals_from_visibility;
use self_play::ai_bench::{self, BuiltTeam, PoolConfig};
use self_play::convert;
use self_play::db::Db;
use self_play::manifest;
use self_play::recorder::TurnRecorder;
use self_play::runner::{
    default_type_resolver, game_seed, run_game_guarded_opts_paused_faints, ScriptedOpts,
    SelfPlayAgent,
};
use self_play::style_policy::{
    style_score_with_weights, QStats, StyleAgent, StyleBeliefConfig, StyleBeliefStats,
    StyleDecisionTrace, StyleKind, StyleWeightSet,
};
use self_play::student_policy::{
    StudentPolicyAgent, StudentPolicyStats, UniformPolicyAgent, UniformPolicyStats,
};
use self_play::teacher_label::{self, QualityBlock, TeacherSample};
use self_play::world_sampler::build_belief_domain;

#[derive(Debug, Parser)]
struct Args {
    #[arg(long, default_value = "docs/evals/ai-bench/pool_v1.json")]
    pool: PathBuf,
    #[arg(long, default_value = ".dev_data/loy_showdown.sqlite")]
    db: PathBuf,
    /// 每对位每队伍对的局数（偶数时前后手各半）。
    #[arg(long, default_value_t = 2)]
    games_per_team_pair: usize,
    /// 单次搜索迭代预算（StyleAgent 与 MCTS 对照一致）。
    #[arg(long, default_value_t = 30)]
    iterations: u32,
    #[arg(long, default_value_t = 20)]
    rollout_turns: u32,
    #[arg(long, default_value_t = 20261219)]
    seed: u32,
    /// 0 = 全知单世界（旧口径）；>0 = observed/belief 多世界（K 世界，总预算均分）。
    #[arg(long, default_value_t = 0)]
    belief_k: u32,
    /// belief 观测可见性口径：`protocol_roster_v1` | `opponent_active_only_conservative`。
    #[arg(long, default_value = "protocol_roster_v1")]
    visibility: String,
    /// belief 可选使用率/阵容先验包（prior_bundle/v1 JSON；缺省 = 域均匀/学习面均匀）。
    #[arg(long)]
    prior: Option<PathBuf>,
    /// 世界间 Q 上下尾权重（保守 low / 激进 high；0<alpha<=0.5）。
    #[arg(long, default_value_t = 0.3)]
    q_tail_alpha: f64,
    /// 可选 pairing 子集（逗号分隔 `a:b`，如 `balanced:rule,conservative:rule`）；
    /// 省略 = 默认 10 个 pairing。用于定向扩局复验（高迭代/多局）。
    #[arg(long)]
    pairings: Option<String>,
    /// 可选画像权重 JSON（`StyleWeightSet`：balanced/conservative/aggressive 各 7 个系数）；
    /// 省略 = 当前默认权重（`StyleWeights::calibrated_v3`）。
    #[arg(long)]
    weights: Option<PathBuf>,
    /// 可选：导出风格轨迹 teacher 软标签目录（`<dir>/<style>/teacher_labels.jsonl` +
    /// manifest；三风格分目录；需 `--belief-k > 0` 以提供 observed 特征）。
    #[arg(long)]
    export_teacher_dir: Option<PathBuf>,
    /// 风格软标签温度（policy_target = softmax(style_score / T)；须 >0）。
    #[arg(long, default_value_t = 0.1)]
    policy_temperature: f64,
    /// ADR-505 §17 棋力标签温度（strength_policy_target = softmax(q_mean / T)；须 >0）。
    #[arg(long, default_value_t = 0.1)]
    strength_temperature: f64,
    /// 搜索 rollout 对手采样假设（random | aggressive | conservative）。
    #[arg(long, default_value = "random")]
    opponent_sampler: String,
    /// 可选：风格 student policy ONNX 根目录（期望
    /// `<dir>/<style>/observed/policy_net.onnx`，由 `export_student_policy_onnx.py
    /// --mask-policy all_legal` 产出）；提供后 pairing 可用
    /// `student_balanced / student_conservative / student_aggressive`（ADR-505 行为闸）。
    #[arg(long)]
    student_dir: Option<PathBuf>,
    /// 可选：只跑同队镜像对位（`team_i == team_j`，每队一个自对位），消除队伍强度差；
    /// 默认关闭（原池内所有 `i < j` 队对）。
    #[arg(long)]
    mirror_teams: bool,
    #[arg(
        long,
        default_value = ".local/style_probe_large/style_cross_play_v1.json"
    )]
    out: PathBuf,
}

fn style_agent(
    style: StyleKind,
    iterations: u32,
    rollout: u32,
    seed: u64,
    belief: Option<&StyleBeliefConfig>,
    weights: Option<&StyleWeightSet>,
    trace: bool,
    opponent_kind: OpponentSamplerKind,
) -> SelfPlayAgent {
    let mut a = StyleAgent::new(style, default_type_resolver, iterations, rollout, seed)
        .with_opponent_sampler(opponent_kind);
    if let Some(cfg) = belief {
        a = a.with_belief(cfg.clone());
    }
    if let Some(set) = weights {
        a = a.with_weights(set.for_style(style));
    }
    if trace {
        a = a.with_trace();
    }
    SelfPlayAgent::Style(Box::new(a))
}

fn mcts_baseline(
    iterations: u32,
    rollout: u32,
    seed: u64,
    belief: Option<&StyleBeliefConfig>,
    opponent_kind: OpponentSamplerKind,
) -> SelfPlayAgent {
    // 与 StyleAgent 同一条搜索路径/同预算，只关闭画像分项（纯 Q 对照）。
    let mut a = StyleAgent::new_q_only(default_type_resolver, iterations, rollout, seed)
        .with_opponent_sampler(opponent_kind);
    if let Some(cfg) = belief {
        a = a.with_belief(cfg.clone());
    }
    SelfPlayAgent::Style(Box::new(a))
}

fn student_agent(
    style: &'static str,
    clients: &HashMap<&'static str, Arc<dyn PolicyNetClient + Send + Sync>>,
) -> Result<SelfPlayAgent> {
    let client = clients.get(style).cloned().ok_or_else(|| {
        anyhow!("使用 student_{style} 需要 --student-dir（缺 {style}/observed/policy_net.onnx）")
    })?;
    Ok(SelfPlayAgent::Student(Box::new(StudentPolicyAgent::new(
        client,
        StateEncoder::K_TOTAL_DIMENSION,
    ))))
}

fn build_agent(
    name: &str,
    iterations: u32,
    rollout: u32,
    seed: u64,
    belief: Option<&StyleBeliefConfig>,
    weights: Option<&StyleWeightSet>,
    trace: bool,
    opponent_kind: OpponentSamplerKind,
    student_clients: &HashMap<&'static str, Arc<dyn PolicyNetClient + Send + Sync>>,
) -> Result<SelfPlayAgent> {
    Ok(match name {
        "balanced" => style_agent(
            StyleKind::Balanced,
            iterations,
            rollout,
            seed,
            belief,
            weights,
            trace,
            opponent_kind,
        ),
        "conservative" => style_agent(
            StyleKind::Conservative,
            iterations,
            rollout,
            seed,
            belief,
            weights,
            trace,
            opponent_kind,
        ),
        "aggressive" => style_agent(
            StyleKind::Aggressive,
            iterations,
            rollout,
            seed,
            belief,
            weights,
            trace,
            opponent_kind,
        ),
        "student_balanced" => student_agent("balanced", student_clients)?,
        "student_conservative" => student_agent("conservative", student_clients)?,
        "student_aggressive" => student_agent("aggressive", student_clients)?,
        "uniform" => SelfPlayAgent::Uniform(Box::new(UniformPolicyAgent::new())),
        "mcts" => mcts_baseline(iterations, rollout, seed, belief, opponent_kind),
        "rule" => SelfPlayAgent::rule(default_type_resolver),
        other => return Err(anyhow!("未知 agent: {other}")),
    })
}

fn is_style_name(name: &str) -> bool {
    matches!(name, "balanced" | "conservative" | "aggressive")
}

fn is_student_name(name: &str) -> bool {
    matches!(
        name,
        "student_balanced" | "student_conservative" | "student_aggressive"
    )
}

fn main() -> Result<()> {
    let args = Args::parse();
    if args.belief_k > MAX_WORLDS {
        bail!(
            "--belief-k 必须在 0..={MAX_WORLDS}（实际 {}）",
            args.belief_k
        );
    }
    if args.belief_k == 0 && args.prior.is_some() {
        bail!("--prior 仅在 --belief-k > 0 时生效");
    }
    if !(args.q_tail_alpha > 0.0 && args.q_tail_alpha <= 0.5) {
        bail!("--q-tail-alpha 必须在 (0, 0.5] 内");
    }
    if !(args.policy_temperature.is_finite() && args.policy_temperature > 0.0) {
        bail!("--policy-temperature 必须在 (0, +inf) 内");
    }
    if !(args.strength_temperature.is_finite() && args.strength_temperature > 0.0) {
        bail!("--strength-temperature 必须在 (0, +inf) 内");
    }
    let opponent_kind = OpponentSamplerKind::parse(&args.opponent_sampler)
        .ok_or_else(|| anyhow!("--opponent-sampler 非法 `{}`（只认 random/aggressive/conservative）", args.opponent_sampler))?;
    if args.export_teacher_dir.is_some() && args.belief_k == 0 {
        bail!("--export-teacher-dir 需配合 --belief-k > 0（observed 口径提供 features_observed 可见性）");
    }
    let visibility_policy = match args.visibility.as_str() {
        "protocol_roster_v1" => BeliefVisibilityPolicy::ProtocolRoster,
        "opponent_active_only_conservative" => BeliefVisibilityPolicy::ActiveOnlyConservative,
        other => bail!("未知 visibility: {other}"),
    };
    let style_weights: Option<StyleWeightSet> = match &args.weights {
        Some(p) => {
            let raw = std::fs::read_to_string(p)
                .with_context(|| format!("读取 weights JSON 失败: {}", p.display()))?;
            Some(
                serde_json::from_str::<StyleWeightSet>(&raw)
                    .with_context(|| format!("解析 weights JSON 失败: {}", p.display()))?,
            )
        }
        None => None,
    };
    let export_weight_set = style_weights.unwrap_or_else(StyleWeightSet::prototype);
    let student_clients: HashMap<&'static str, Arc<dyn PolicyNetClient + Send + Sync>> =
        match &args.student_dir {
            Some(dir) => {
                let mut map = HashMap::new();
                for style in ["balanced", "conservative", "aggressive"] {
                    let path = dir.join(style).join("observed").join("policy_net.onnx");
                    let path_str = path.to_string_lossy().to_string();
                    let client = TractPolicyNetClient::load_checked(
                        &path_str,
                        StateEncoder::K_TOTAL_DIMENSION,
                        ACTION_SLOT_COUNT as usize,
                    )
                    .map_err(|e| anyhow!("加载 student policy ONNX 失败（{path_str}）: {e}"))?;
                    map.insert(
                        style,
                        Arc::new(client) as Arc<dyn PolicyNetClient + Send + Sync>,
                    );
                }
                map
            }
            None => HashMap::new(),
        };
    let export_identity: Option<(String, String, String)> = if args.export_teacher_dir.is_some() {
        Some((
            manifest::git_rev(),
            self_play::teacher_label::engine_rule_hash(),
            manifest::hash_file(&args.db).unwrap_or_else(|_| "unreadable".into()),
        ))
    } else {
        None
    };
    let mut exporter = match &args.export_teacher_dir {
        Some(dir) => Some(TrajectoryExporter::new(dir)?),
        None => None,
    };
    let pool_bytes = std::fs::read(&args.pool)
        .with_context(|| format!("读取池配置失败: {}", args.pool.display()))?;
    let cfg = PoolConfig::from_slice(&pool_bytes)?;
    let db =
        Db::open(&args.db).with_context(|| format!("打开种子库失败: {}", args.db.display()))?;
    let global_pool: HashMap<String, BattleSkillSpec> = db
        .all_skills()?
        .iter()
        .map(|r| (r.name.clone(), convert::skill_row_to_spec(r)))
        .collect();
    let built: Vec<BuiltTeam> = cfg
        .teams
        .iter()
        .map(|t| ai_bench::build_team(t, &db))
        .collect::<Result<Vec<_>>>()?;
    if built.len() < 2 {
        return Err(anyhow!("池队伍不足 2 支（{}）", built.len()));
    }

    // observed/belief 配置（K>0 时构建；合法域与 ADR-487 同源单点）。
    let belief_cfg: Option<StyleBeliefConfig> = if args.belief_k > 0 {
        let db_hash = manifest::hash_file(&args.db).unwrap_or_else(|_| "unreadable".into());
        let rule_hash = db.rule_hash();
        let (prior, prior_version) = match &args.prior {
            Some(p) => {
                let raw = std::fs::read_to_string(p)
                    .with_context(|| format!("读取 prior 失败: {}", p.display()))?;
                let pb = PriorBundle::from_json(&raw).map_err(|issues| {
                    let first = issues
                        .first()
                        .map(|i| format!("{}: {}", i.code, i.message))
                        .unwrap_or_default();
                    anyhow!("prior 校验失败（{} 条问题；首个: {first}）", issues.len())
                })?;
                let hash = manifest::fnv1a64(raw.as_bytes());
                (
                    Some(Arc::new(pb)),
                    Some(format!("prior_bundle/v1@{hash:016x}")),
                )
            }
            None => (None, None),
        };
        let domain = build_belief_domain(&db, &db_hash)?;
        Some(StyleBeliefConfig {
            domain: Arc::new(domain),
            prior,
            anchors: VersionAnchors {
                engine_rev: manifest::git_rev(),
                rules_hash: rule_hash,
                db_hash,
                prior_version,
                calibration_version: None,
            },
            world: BeliefWorldConfig {
                k: args.belief_k,
                max_lineup_hypotheses: DEFAULT_MAX_LINEUP_HYPOTHESES,
            },
            visibility_policy,
            q_tail_alpha: args.q_tail_alpha,
        })
    } else {
        None
    };

    // 队伍对：默认所有 (i<j)；--mirror-teams 时改为同队自对位 (i,i)，消除队伍强度差。
    let mut team_pairs: Vec<(usize, usize)> = Vec::new();
    if args.mirror_teams {
        for i in 0..built.len() {
            team_pairs.push((i, i));
        }
    } else {
        for i in 0..built.len() {
            for j in (i + 1)..built.len() {
                team_pairs.push((i, j));
            }
        }
    }
    let default_pairing: [(&str, &str); 10] = [
        ("balanced", "conservative"),
        ("balanced", "aggressive"),
        ("conservative", "aggressive"),
        ("balanced", "mcts"),
        ("conservative", "mcts"),
        ("aggressive", "mcts"),
        ("balanced", "rule"),
        ("conservative", "rule"),
        ("aggressive", "rule"),
        ("mcts", "rule"),
    ];
    let pairing: Vec<(&str, &str)> = match &args.pairings {
        Some(spec) => {
            let mut out = Vec::new();
            for raw in spec.split(',') {
                let token = raw.trim();
                if token.is_empty() {
                    continue;
                }
                let (a, b) = token
                    .split_once(':')
                    .ok_or_else(|| anyhow!("--pairings 条目 `{token}` 格式应为 a:b"))?;
                let valid = |name: &str| {
                    matches!(
                        name,
                        "balanced"
                            | "conservative"
                            | "aggressive"
                            | "student_balanced"
                            | "student_conservative"
                            | "student_aggressive"
                            | "uniform"
                            | "mcts"
                            | "rule"
                    )
                };
                let (a, b) = (a.trim(), b.trim());
                if !valid(a) || !valid(b) {
                    bail!("--pairings 未知 agent: `{token}`（合法 balanced/conservative/aggressive/student_balanced/student_conservative/student_aggressive/uniform/mcts/rule）");
                }
                out.push((a, b));
            }
            if out.is_empty() {
                bail!("--pairings 为空");
            }
            out
        }
        None => default_pairing.to_vec(),
    };
    let pairings_list: Vec<String> = pairing
        .iter()
        .map(|(a, b)| format!("{a}:{b}"))
        .collect();

    let mut summaries = Vec::new();
    let mut games_detail = Vec::new();
    for (mi, (name0, name1)) in pairing.iter().enumerate() {
        let trace0 = args.export_teacher_dir.is_some() && is_style_name(name0);
        let trace1 = args.export_teacher_dir.is_some() && is_style_name(name1);
        let mut role0_wins = 0usize;
        let mut role1_wins = 0usize;
        let mut timeouts = 0usize;
        let mut errors = 0usize;
        let mut total_games = 0usize;
        let mut stats0 = StyleBeliefStats::default();
        let mut stats1 = StyleBeliefStats::default();
        let mut student_stats0 = StudentPolicyStats::default();
        let mut student_stats1 = StudentPolicyStats::default();
        let mut uniform_stats0 = UniformPolicyStats::default();
        let mut uniform_stats1 = UniformPolicyStats::default();
        for (pi, &(ti, tj)) in team_pairs.iter().enumerate() {
            for g in 0..args.games_per_team_pair {
                let swap = g % 2 == 1;
                let (team0, team1) = if swap {
                    (&built[tj].sourced, &built[ti].sourced)
                } else {
                    (&built[ti].sourced, &built[tj].sourced)
                };
                let key = (mi as u64)
                    .wrapping_mul(1_000_003)
                    .wrapping_add((pi as u64) * 97 + g as u64);
                let seed0 = game_seed(args.seed, key.wrapping_mul(2).wrapping_add(1));
                let seed1 = game_seed(args.seed, key.wrapping_mul(2).wrapping_add(2));
                let rng_seed = game_seed(args.seed, key.wrapping_mul(2).wrapping_add(9));
                let mut a0 = build_agent(
                    name0,
                    args.iterations,
                    args.rollout_turns,
                    seed0 as u64,
                    belief_cfg.as_ref(),
                    style_weights.as_ref(),
                    trace0,
                    opponent_kind,
                    &student_clients,
                )?;
                let mut a1 = build_agent(
                    name1,
                    args.iterations,
                    args.rollout_turns,
                    seed1 as u64,
                    belief_cfg.as_ref(),
                    style_weights.as_ref(),
                    trace1,
                    opponent_kind,
                    &student_clients,
                )?;
                a0.set_seed(seed0 as u64);
                a1.set_seed(seed1 as u64);
                let mut rng = SimpleRng::from_seed(rng_seed);
                let mut rec = TurnRecorder::benchmark();
                let outcome = run_game_guarded_opts_paused_faints(
                    (mi * 1000 + pi * 10 + g) as usize,
                    team0,
                    team1,
                    &global_pool,
                    &mut rng,
                    &mut rec,
                    &mut a0,
                    &mut a1,
                    None,
                    &ScriptedOpts::default(),
                );
                if let Some(s) = a0.style_belief_stats() {
                    stats0.merge(&s);
                }
                if let Some(s) = a1.style_belief_stats() {
                    stats1.merge(&s);
                }
                if let Some(s) = a0.student_policy_stats() {
                    student_stats0.merge(&s);
                }
                if let Some(s) = a1.student_policy_stats() {
                    student_stats1.merge(&s);
                }
                if let Some(s) = a0.uniform_policy_stats() {
                    uniform_stats0.merge(&s);
                }
                if let Some(s) = a1.uniform_policy_stats() {
                    uniform_stats1.merge(&s);
                }
                if let (Some(exp), Some(identity)) =
                    (exporter.as_mut(), export_identity.as_ref())
                {
                    let traces0 = a0.take_style_traces();
                    let traces1 = a1.take_style_traces();
                    if outcome.end_reason != "engine_error" {
                        let game_id = format!(
                            "scp:{}:{}_vs_{}:{}_vs_{}:g{}",
                            args.seed,
                            name0,
                            name1,
                            built[ti].id,
                            built[tj].id,
                            g
                        );
                        for trace in traces0.iter().chain(traces1.iter()) {
                            exp.export_trace(
                                trace,
                                &game_id,
                                &args,
                                &export_weight_set,
                                identity,
                            )?;
                        }
                    }
                }
                total_games += 1;
                match outcome.end_reason.as_str() {
                    "max_turns" => timeouts += 1,
                    "engine_error" => errors += 1,
                    _ => {}
                }
                if outcome.winner_idx == 0 {
                    role0_wins += 1;
                } else {
                    role1_wins += 1;
                }
                games_detail.push(json!({
                    "matchup": format!("{name0}_vs_{name1}"),
                    "team_i": built[ti].id,
                    "team_j": built[tj].id,
                    "swapped": swap,
                    "winner_role": outcome.winner_idx,
                    "winner_agent": if outcome.winner_idx == 0 { name0 } else { name1 },
                    "end_reason": outcome.end_reason,
                    "turns": outcome.total_turns,
                }));
            }
        }
        summaries.push(json!({
            "agent0": name0,
            "agent1": name1,
            "games": total_games,
            "agent0_wins": role0_wins,
            "agent1_wins": role1_wins,
            "agent0_win_rate": role0_wins as f64 / total_games.max(1) as f64,
            "timeouts": timeouts,
            "engine_errors": errors,
            "agent0_belief_stats": if belief_cfg.is_some() { Some(&stats0) } else { None },
            "agent1_belief_stats": if belief_cfg.is_some() { Some(&stats1) } else { None },
            "agent0_student_policy_stats": if is_student_name(name0) { Some(&student_stats0) } else { None },
            "agent1_student_policy_stats": if is_student_name(name1) { Some(&student_stats1) } else { None },
            "agent0_uniform_policy_stats": if name0 == &"uniform" { Some(&uniform_stats0) } else { None },
            "agent1_uniform_policy_stats": if name1 == &"uniform" { Some(&uniform_stats1) } else { None },
        }));
    }

    let teacher_export = match (exporter.as_mut(), export_identity.as_ref()) {
        (Some(exp), Some(identity)) => Some(exp.finish(
            &args,
            &export_weight_set,
            identity,
            &pairings_list,
            belief_cfg
                .as_ref()
                .and_then(|c| c.anchors.prior_version.clone()),
        )?),
        _ => None,
    };

    let out = json!({
        "schema": "style_cross_play/v2",
        "config": {
            "pool": args.pool.to_string_lossy(),
            "db": args.db.to_string_lossy(),
            "games_per_team_pair": args.games_per_team_pair,
            "iterations": args.iterations,
            "rollout_turns": args.rollout_turns,
            "seed": args.seed,
            "paused_faints": true,
            "team_pairs": team_pairs,
            "belief_k": args.belief_k,
            "visibility": args.visibility,
            "prior": belief_cfg.as_ref().and_then(|c| c.anchors.prior_version.clone()),
            "q_tail_alpha": args.q_tail_alpha,
            "weights": args.weights.as_ref().map(|p| p.to_string_lossy().to_string()),
            "export_teacher_dir": args.export_teacher_dir.as_ref().map(|p| p.to_string_lossy().to_string()),
            "policy_temperature": args.policy_temperature,
            "strength_temperature": args.strength_temperature,
            "opponent_sampler": args.opponent_sampler,
            "student_dir": args.student_dir.as_ref().map(|p| p.to_string_lossy().to_string()),
            "mirror_teams": args.mirror_teams,
            "pairings": pairings_list,
        },
        "summary": summaries,
        "teacher_export": teacher_export,
        "games": games_detail,
    });
    if let Some(parent) = args.out.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::write(&args.out, serde_json::to_string_pretty(&out)? + "\n")?;
    for s in &summaries {
        println!(
            "[cross] {:>12} vs {:<12} games={} wins={}:{} wr0={:.3} timeouts={} errors={}",
            s["agent0"].as_str().unwrap_or("?"),
            s["agent1"].as_str().unwrap_or("?"),
            s["games"],
            s["agent0_wins"],
            s["agent1_wins"],
            s["agent0_win_rate"].as_f64().unwrap_or(0.0),
            s["timeouts"],
            s["engine_errors"],
        );
    }
    if let Some(te) = &teacher_export {
        println!(
            "[cross] teacher_export dir={} decisions={} action_selection={} forced_switch={} skipped(fallback={} world_search_failed={} no_visibility={} empty={}) kept={} value_fallback={}",
            te["dir"].as_str().unwrap_or("?"),
            te["decision_idx"],
            te["action_selection"],
            te["forced_switch"],
            te["skipped_fallback"],
            te["skipped_world_search_failed"],
            te["skipped_no_visibility"],
            te["skipped_empty_or_mismatch"],
            te["styles"]["balanced"]["samples_kept"],
            te["value_target_fallback_0.5"],
        );
    }
    println!("[cross] out={}", args.out.display());
    Ok(())
}

/// 风格轨迹 teacher 导出计数器（一次运行内累计）。
#[derive(Debug, Default)]
struct TrajectoryExportStats {
    skip_fallback: usize,
    skip_search_failed: usize,
    skip_no_visibility: usize,
    skip_empty_actions: usize,
    value_fallback: usize,
    action_selection: usize,
    forced_switch: usize,
    null_slot_samples: usize,
    decision_idx: u32,
}

struct TrajectoryExporter {
    dir: PathBuf,
    writers: BTreeMap<&'static str, BufWriter<std::fs::File>>,
    counts: BTreeMap<&'static str, usize>,
    games: BTreeMap<&'static str, BTreeSet<String>>,
    entropy_sum: BTreeMap<&'static str, f64>,
    stats: TrajectoryExportStats,
}

impl TrajectoryExporter {
    fn new(dir: &PathBuf) -> Result<Self> {
        std::fs::create_dir_all(dir)?;
        let mut writers = BTreeMap::new();
        let mut counts = BTreeMap::new();
        let mut games = BTreeMap::new();
        let mut entropy_sum = BTreeMap::new();
        for style in ["balanced", "conservative", "aggressive"] {
            let sdir = dir.join(style);
            std::fs::create_dir_all(&sdir)?;
            let f = std::fs::File::create(sdir.join("teacher_labels.jsonl"))?;
            writers.insert(style, BufWriter::new(f));
            counts.insert(style, 0usize);
            games.insert(style, BTreeSet::new());
            entropy_sum.insert(style, 0.0f64);
        }
        Ok(Self {
            dir: dir.clone(),
            writers,
            counts,
            games,
            entropy_sum,
            stats: TrajectoryExportStats::default(),
        })
    }

    /// 单条决策轨迹 → 三风格 `teacher_label/v3` 样本（候选/特征同源，仅软标签按风格不同）。
    fn export_trace(
        &mut self,
        trace: &StyleDecisionTrace,
        game_id: &str,
        args: &Args,
        weight_set: &StyleWeightSet,
        identity: &(String, String, String),
    ) -> Result<()> {
        if trace.fallback_reason.is_some() {
            self.stats.skip_fallback += 1;
            return Ok(());
        }
        if trace.search_failed_worlds > 0 {
            self.stats.skip_search_failed += 1;
            return Ok(());
        }
        if trace.actions.is_empty()
            || trace.rows.len() != trace.actions.len()
            || trace
                .rows
                .iter()
                .enumerate()
                .any(|(i, row)| row.action_id != action_id_for(&trace.actions[i]))
        {
            self.stats.skip_empty_actions += 1;
            return Ok(());
        }
        let Some(visibility) = trace.visibility.as_ref() else {
            self.stats.skip_no_visibility += 1;
            return Ok(());
        };
        let reveals = reveals_from_visibility(trace.side, visibility);
        let features = StateEncoder.encode(&trace.state, trace.side);
        let features_observed =
            StateEncoder.encode_observed(&trace.state, trace.side, &reveals, None);
        let candidates: Vec<_> = trace
            .actions
            .iter()
            .map(|a| teacher_label::encode_action(a, &trace.state, trace.side))
            .collect();
        let null_slot = candidates.iter().any(|c| c.slot.is_none());
        let decision_idx = self.stats.decision_idx;
        self.stats.decision_idx += 1;
        let value_target = match trace.value_target {
            Some(v) => v.clamp(0.0, 1.0),
            None => {
                self.stats.value_fallback += 1;
                0.5
            }
        };
        if trace.kind == "forced_switch" {
            self.stats.forced_switch += 1;
        } else {
            self.stats.action_selection += 1;
        }
        if null_slot {
            self.stats.null_slot_samples += 1;
        }
        let state_fp = format!(
            "{:016x}",
            manifest::fnv1a64(
                self_play::replay_gate::state_fingerprint(&trace.state).as_bytes()
            )
        );
        for style_kind in [
            StyleKind::Balanced,
            StyleKind::Conservative,
            StyleKind::Aggressive,
        ] {
            let style_name = style_kind.as_str();
            let weights = weight_set.for_style(style_kind);
            let mut scores = Vec::with_capacity(trace.rows.len());
            let mut q_bases = Vec::with_capacity(trace.rows.len());
            let mut strength_scores = Vec::with_capacity(trace.rows.len());
            for row in &trace.rows {
                // 与 style_probe 导出同口径：Q 缺失按 0 兜底（低/高尾同 0）。
                let q = row.q.unwrap_or(QStats {
                    mean: 0.0,
                    low: 0.0,
                    high: 0.0,
                });
                let q_base = match style_kind {
                    StyleKind::Balanced => q.mean,
                    StyleKind::Conservative => q.low,
                    StyleKind::Aggressive => q.high,
                };
                let score = match row.features.as_ref() {
                    Some(f) => style_score_with_weights(style_kind, &weights, q, f),
                    None => q.mean,
                };
                scores.push(score);
                q_bases.push(q_base);
                // ADR-505 §17 棋力标签：world-weighted mean Q（不混风格权重/尾 Q）。
                strength_scores.push(q.mean);
            }
            let max_score = scores.iter().copied().fold(f64::NEG_INFINITY, f64::max);
            let raw_exp: Vec<f64> = scores
                .iter()
                .map(|s| ((s - max_score) / args.policy_temperature).exp())
                .collect();
            let sum_exp: f64 = raw_exp.iter().sum();
            let policy: Vec<f64> = if sum_exp.is_finite() && sum_exp > 0.0 {
                raw_exp.iter().map(|e| e / sum_exp).collect()
            } else {
                vec![1.0 / scores.len() as f64; scores.len()]
            };
            let max_strength = strength_scores
                .iter()
                .copied()
                .fold(f64::NEG_INFINITY, f64::max);
            let strength_exp: Vec<f64> = strength_scores
                .iter()
                .map(|q| ((q - max_strength) / args.strength_temperature).exp())
                .collect();
            let strength_sum: f64 = strength_exp.iter().sum();
            let strength_policy: Vec<f64> = if strength_sum.is_finite() && strength_sum > 0.0 {
                strength_exp.iter().map(|e| e / strength_sum).collect()
            } else {
                vec![1.0 / strength_scores.len() as f64; strength_scores.len()]
            };
            let entropy = policy
                .iter()
                .filter(|p| **p > 0.0)
                .map(|p| -p * p.ln())
                .sum::<f64>();
            *self.entropy_sum.get_mut(style_name).unwrap() += entropy;
            let advantage: Vec<f64> = q_bases.iter().map(|q| *q - value_target).collect();
            let top_k = teacher_label::top_k_entries(&policy, 3);
            let strength_top_k = teacher_label::top_k_entries(&strength_policy, 3);
            let sample_id =
                teacher_label::sample_id(game_id, decision_idx, &identity.0, &identity.1);
            let sample = TeacherSample {
                schema_version: teacher_label::SCHEMA_VERSION.to_string(),
                sample_id,
                source: format!("style_teacher_trajectory:{style_name}"),
                game_id: game_id.to_string(),
                decision_idx,
                turn_no: trace.turn.max(0) as u32,
                root_side: if trace.side == 0 {
                    "my".to_string()
                } else {
                    "enemy".to_string()
                },
                root_side_idx: trace.side as u8,
                state_fingerprint: state_fp.clone(),
                candidates: candidates.clone(),
                policy_target: policy,
                top_k,
                strength_policy_target: Some(strength_policy),
                strength_top_k: Some(strength_top_k),
                style_id: Some(style_name.to_string()),
                value_target,
                advantage,
                features: features.clone(),
                features_observed: Some(features_observed.clone()),
                filter_policy: Some("sentinel".to_string()),
                encoder_version: StateEncoder::K_ENCODER_VERSION.to_string(),
                action_slot_count: ACTION_SLOT_COUNT,
                engine_git_sha: identity.0.clone(),
                engine_rule_hash: identity.1.clone(),
                rule_table_hash: identity.2.clone(),
                evaluator_version: "style_teacher_trajectory/v1".to_string(),
                budget: "short".to_string(),
                calibrates_ref: None,
                seeds: vec![args.seed as u64],
                iterations: args.iterations,
                max_depth: args.rollout_turns.min(u16::MAX as u32) as u16,
                elapsed_ms: 0,
                quality: QualityBlock {
                    dual_arm_gap: None,
                    kl_stability: None,
                    budget_diff: None,
                    gates: 0b0011_1111,
                    pruned: false,
                },
                human_ref: None,
                human_verdict: "unverified".to_string(),
            };
            if let Some(w) = self.writers.get_mut(style_name) {
                writeln!(w, "{}", serde_json::to_string(&sample)?)?;
                *self.counts.get_mut(style_name).unwrap() += 1;
                self.games
                    .get_mut(style_name)
                    .unwrap()
                    .insert(game_id.to_string());
            }
        }
        Ok(())
    }

    /// flush 并写出每风格 `teacher_batch_manifest.json`；返回报告摘要。
    fn finish(
        &mut self,
        args: &Args,
        weight_set: &StyleWeightSet,
        identity: &(String, String, String),
        pairings: &[String],
        prior_version: Option<String>,
    ) -> Result<Value> {
        for w in self.writers.values_mut() {
            w.flush()?;
        }
        let mut per_style = serde_json::Map::new();
        for style_name in ["balanced", "conservative", "aggressive"] {
            let style_kind = match style_name {
                "balanced" => StyleKind::Balanced,
                "conservative" => StyleKind::Conservative,
                _ => StyleKind::Aggressive,
            };
            let weights = weight_set.for_style(style_kind);
            let kept = *self.counts.get(style_name).unwrap_or(&0);
            let games = self.games.get(style_name).map(|g| g.len()).unwrap_or(0);
            let entropy_mean = if kept > 0 {
                self.entropy_sum.get(style_name).copied().unwrap_or(0.0) / kept as f64
            } else {
                0.0
            };
            let manifest = json!({
                "batch_id": format!("style-teacher-traj-{style_name}-s{}-g{}-n{}", args.seed, games, kept),
                "schema_version": teacher_label::SCHEMA_VERSION,
                "seed": args.seed,
                "games": games,
                "threads": 1,
                "capture_stride": 0,
                "label_sides": [0, 1],
                "source": "style_teacher_trajectory",
                "style": style_name,
                "ratio_real_selfplay": "0:100",
                "engine_git_sha": identity.0.clone(),
                "engine_rule_hash": identity.1.clone(),
                "rule_table_hash": identity.2.clone(),
                "evaluator_version": "style_teacher_trajectory/v1",
                "encoder_version": StateEncoder::K_ENCODER_VERSION,
                "feature_dim": StateEncoder::K_TOTAL_DIMENSION,
                "action_slot_count": ACTION_SLOT_COUNT,
                "embedding": "type_placeholder",
                "features_mode": "both",
                "filter_policy": "sentinel",
                "policy_temperature": args.policy_temperature,
                "strength_temperature": args.strength_temperature,
                "opponent_sampler": args.opponent_sampler,
                "weights": weights,
                "config": {
                    "belief_k": args.belief_k,
                    "iterations": args.iterations,
                    "rollout_turns": args.rollout_turns,
                    "opponent_sampler": args.opponent_sampler,
                    "strength_temperature": args.strength_temperature,
                    "visibility": args.visibility,
                    "prior": prior_version,
                    "q_tail_alpha": args.q_tail_alpha,
                    "pool": args.pool.to_string_lossy(),
                    "db": args.db.to_string_lossy(),
                    "games_per_team_pair": args.games_per_team_pair,
                    "pairings": pairings,
                    "weights_file": args.weights.as_ref().map(|p| p.to_string_lossy().to_string()),
                    "seed": args.seed,
                },
                "counts": {
                    "captured_decision_points": self.stats.decision_idx,
                    "samples_kept": kept,
                    "action_selection_samples": self.stats.action_selection,
                    "forced_switch_samples": self.stats.forced_switch,
                    "skipped_fallback": self.stats.skip_fallback,
                    "skipped_world_search_failed": self.stats.skip_search_failed,
                    "skipped_no_visibility": self.stats.skip_no_visibility,
                    "skipped_empty_or_mismatch": self.stats.skip_empty_actions,
                    "value_target_fallback_0.5": self.stats.value_fallback,
                    "null_slot_candidates_samples": self.stats.null_slot_samples,
                    "policy_entropy_mean": entropy_mean,
                },
                "notes": [
                    "ADR-505 priority1：风格机体实际对局（style vs 对手，observed/belief K 世界）轨迹；每个决策点三风格软标签（state/candidates/features 同源）。",
                    "policy_target=softmax(style_score/T) 仅在合法动作候选上（Q 缺失按 0 兜底，与 style_probe 同口径）；value_target=世界加权 MCTS 根基线（forced_switch 有 resume 时带恢复搜索；缺失按 0.5 兜底并计数）；advantage=风格 Q 基准(mean/low/high)−value_target。",
                    "ADR-505 §17：strength_policy_target=softmax(q_mean/strength_temperature)（不混风格权重/尾 Q；风格仅作条件/style_id，用于棋力 student）。",
                    "features_observed 为主训练特征（观测口径）；features 为全知诊断特征（仅作消融，禁用于产品/观测口径）。"
                ],
            });
            std::fs::write(
                self.dir
                    .join(style_name)
                    .join("teacher_batch_manifest.json"),
                serde_json::to_string_pretty(&manifest)? + "\n",
            )?;
            per_style.insert(
                style_name.to_string(),
                json!({
                    "samples_kept": kept,
                    "games": games,
                    "policy_entropy_mean": entropy_mean,
                    "manifest": self
                        .dir
                        .join(style_name)
                        .join("teacher_batch_manifest.json")
                        .to_string_lossy(),
                }),
            );
        }
        Ok(json!({
            "dir": self.dir.to_string_lossy(),
            "decision_idx": self.stats.decision_idx,
            "action_selection": self.stats.action_selection,
            "forced_switch": self.stats.forced_switch,
            "skipped_fallback": self.stats.skip_fallback,
            "skipped_world_search_failed": self.stats.skip_search_failed,
            "skipped_no_visibility": self.stats.skip_no_visibility,
            "skipped_empty_or_mismatch": self.stats.skip_empty_actions,
            "value_target_fallback_0.5": self.stats.value_fallback,
            "null_slot_candidates_samples": self.stats.null_slot_samples,
            "styles": per_style,
        }))
    }
}
