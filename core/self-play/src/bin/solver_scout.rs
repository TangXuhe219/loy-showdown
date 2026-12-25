//! `solver_scout`：RM-AI-020/021 Stage 1 探矿 CLI（离线原型，不接产品）。
//!
//! 四种模式：
//! - `exploitability`：在冻结决策状态上跑 `multi_turn_solver::EngineDuelGame`
//!   （horizon 2/3、粗/细两档动作抽象），输出 `value_nash` / `br_gap` /
//!   `value_br_hc_v2`（对 `human_clone_v2` 状态条件策略的 row BR）/ `real_gap`
//!   = BR − Nash；并输出叶值 K=1/4/8 校准样本与抽象覆盖/偏差校准。
//! - `hc_search_check`：一步强度上界对照——对冻结状态（side0=我方）计算全合法动作
//!   矩阵 `H[a0][a1]`（引擎转移 + rollout 叶值），比较「喂真值（实际对手动作）」
//!   与「喂 human_clone_v2 预测分布」两种一步搜索动作的强度差 Δ=V_truth−V_v2。
//! - `endgame_scan`：只读扫描冻结集全部决策点的残局判定分布（`battle_ai::endgame`，
//!   v1 阈值默认：6v6 双方命格≤2 为残局段；GTO 候选另需我方合法动作≤8、非强制换人；
//!   敌方在场未知技能槽默认上限 4 = 不按信息完整度挡，可经 `--endgame-gto-max-unknown-skills`
//!   显式收紧）。不加载 human_clone prior、不跑搜索、不写产品路径。
//! - `endgame_gto_eval`：重放冻结集，只捕获 `assess_endgame` 判为 GTO 候选的
//!   action_selection 状态并跑现有 `multi_turn_solver`（输出 value_nash / br_gap /
//!   real_gap / states_solved / leaf_evaluations / solve_elapsed_ms + 残局 metrics）。
//!   默认 `rollout_samples=1` 时叶值方差大，GTO 值仅作粗探矿；正式比较请对齐 Stage 1
//!   的 K=8（或明确报告 K）。同 op 双侧默认只解 side0 一档（`--endgame-gto-both-sides` 可关）；
//!   `--limit` 抽样按局轮转均匀覆盖（避免只落在前几局）；`--endgame-leaf-mode static`
//!   用零 rollout 静态叶（命格差 + 能量/成长/HP 势能 tie-break；非精确终局值）做便宜基线；
//!   `--endgame-leaf-mode value --endgame-value-net <onnx> [--endgame-value-features observed|omniscient]
//!   [--endgame-value-dim 3008|3011]` 用 `StateValueEvaluator` 价值网叶（口径/维度按模型卡显式指定）；
//!   `--max-states/--max-leaf-evals/--max-transitions` 求解预算（0=不限）：超预算显式降级叶值、
//!   标 `budget_exceeded` 并跳过 BR/exploitability 计算（避免继续放大耗时）。
//!
//! 边界（L1-019）：原型/探矿用；真值动作仅作离线 oracle 评估，不进入 observed 特征；
//! 不改引擎/规则/产品默认路径。`human_clone_v2` 分布只用公开状态特征。

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use anyhow::{anyhow, bail, Context, Result};
use clap::Parser;
use serde_json::{json, Value};

use battle_ai::deep_advisor::legal_actions as project_legal_actions;
use battle_ai::endgame::{
    assess_endgame, EndgameAssessment, EndgameConfig, EndgameDecisionKind,
    ENDGAME_ASSESSMENT_SCHEMA,
};
use battle_ai::multi_turn_solver::{
    best_response_against_policy, engine_action_class, exploitability,
    solve_finite_horizon_with_budget, ActionAbstraction, EngineDuelGame, LeafEvalMode,
    SimultaneousMoveGame, SolverBudget,
};
use battle_ai::value_network::{
    StateValueEvaluator, TractValueNetClient, ValueNetClient, ValueNetFeatureMode,
};
use battle_core::engine::legal_action_generator::LegalActionGenerator;
use battle_core::models::battle_action::BattleAction;
use battle_core::models::battle_state::BattleState;

use self_play::advisor_eval::{
    replay_frozen_game, FrozenBundle, FrozenDecision, FrozenLegalAction, FrozenStrata,
    SCHEMA_FROZEN,
};
use self_play::human_clone::HumanCloneModel;
use self_play::manifest;
use self_play::observed_reveals::reveals_from_visibility;
use self_play::replay_gate::state_fingerprint;

#[derive(Debug, Parser)]
#[command(
    name = "solver_scout",
    about = "RM-AI-020/021 Stage 1 探矿：真实冻结状态 exploitability / hc_v2 一步上界",
    version
)]
struct Args {
    /// 冻结集 JSON（advisor_frozen/v1）。
    #[arg(long)]
    frozen: PathBuf,

    /// `exploitability` | `hc_search_check` | `endgame_scan`。
    #[arg(long, default_value = "exploitability")]
    mode: String,

    /// human_clone_prior JSON（v2 含 state_model；缺省仓库根路径）。
    #[arg(long, default_value = "docs/evals/advisor/human_clone_prior_v2.json")]
    human_clone_prior: PathBuf,

    /// 报告输出 JSON 路径。
    #[arg(long)]
    out: PathBuf,

    /// exploitability 模式：每个 (turn_bucket, side) 层取前 k 个 action_selection 决策。
    #[arg(long, default_value_t = 1)]
    per_stratum: usize,

    /// hc_search_check 模式：取前 N 个 side0 action_selection 决策（0 = 全部）；
    /// endgame_gto_eval 模式：最多评估前 N 个 GTO 候选（0 = 全部）。
    #[arg(long, default_value_t = 0)]
    limit: usize,

    /// 显式决策 id 列表（逗号分隔；提供时覆盖分层/limit 选择，仅保留 action_selection）。
    #[arg(long)]
    ids: Option<String>,

    /// `coarse` | `fine` | `balanced`（balanced=类别保序：每类取最优代表，按优先级保留 max 类）。
    #[arg(long, default_value = "coarse")]
    abstraction: String,

    /// 细抽象/类别保序最大动作数（fine / balanced 生效）。
    #[arg(long, default_value_t = 4)]
    fine_max_actions: usize,

    /// 展开层数（horizon）。
    #[arg(long, default_value_t = 2)]
    horizon: usize,

    /// 叶值 rollout 样本数 K。
    #[arg(long, default_value_t = 1)]
    rollout_samples: u32,

    /// 叶值 rollout 策略：`random`（默认=旧随机）| `heuristic`（引擎启发式）。
    #[arg(long, default_value = "random")]
    leaf_rollout: String,

    /// rollout 截断深度。
    #[arg(long, default_value_t = 20)]
    rollout_turns: u32,

    /// 矩阵 regret matching+ 迭代数。
    #[arg(long, default_value_t = 200)]
    matrix_iterations: usize,

    /// 叶值校准样本数（取前 N 个已捕获状态；0 = 关闭）。
    #[arg(long, default_value_t = 0)]
    leaf_calib_states: usize,

    /// 并行线程数（0 = 自动，上限 8）。
    #[arg(long, default_value_t = 0)]
    threads: usize,

    /// endgame_scan 模式：初始命格（6v6=4 / 3v3=2）。
    #[arg(long, default_value_t = 4)]
    endgame_initial_lives: i32,

    /// endgame_scan 模式：残局段命格比例（0.5 → 6v6 命格≤2 / 3v3 命格≤1）。
    #[arg(long, default_value_t = 0.5)]
    endgame_lives_ratio: f64,

    /// endgame_scan 模式：可选残局段存活上限（0 = 不额外限制，仅按命格线）。
    #[arg(long, default_value_t = 0)]
    endgame_max_alive_per_side: usize,

    /// endgame_scan 模式：GTO 可解候选的我方合法动作数上限。
    #[arg(long, default_value_t = 8)]
    endgame_gto_max_legal: usize,

    /// endgame_scan 模式：GTO 可解候选的敌方在场未揭示技能槽上限（默认 4 = 不按信息完整度挡；
    /// 冻结集残局段实测未知槽 3–4；要精确单世界求解可调到 2）。
    #[arg(long, default_value_t = 4)]
    endgame_gto_max_unknown_skills: usize,

    /// endgame_scan 模式：决胜残局命格阈值（双方命格均 ≤ 此值）。
    #[arg(long, default_value_t = 1)]
    endgame_final_life: i32,

    /// endgame_gto_eval：同一 action_selection 双侧都单独求解（默认只保留 side0 一档；
    /// 零和博弈下侧 1 值 = 1 - side0 值，先解一档可省约一半算力）。
    #[arg(long, default_value_t = false)]
    endgame_gto_both_sides: bool,

    /// endgame_gto_eval：叶值模式 `rollout`（默认，既有确定性 rollout）| `static`
    /// （零 rollout 便宜静态叶：命格差 + 能量/成长/HP 势能 tie-break；非精确终局值）。
    #[arg(long, default_value = "rollout")]
    endgame_leaf_mode: String,

    /// 求解预算：最大矩阵节点展开数（0 = 不限制；超预算显式降级叶值并标记）。
    #[arg(long, default_value_t = 0)]
    max_states: usize,

    /// 求解预算：最大叶值评估次数（含预算降级叶；0 = 不限制）。
    #[arg(long, default_value_t = 0)]
    max_leaf_evals: usize,

    /// 求解预算：最大状态转移 `step` 调用次数（0 = 不限制）。
    #[arg(long, default_value_t = 0)]
    max_transitions: usize,

    /// endgame_gto_eval：价值网叶模型 ONNX 路径（`--endgame-leaf-mode value` 时必填）。
    #[arg(long)]
    endgame_value_net: Option<PathBuf>,

    /// endgame_gto_eval：价值网叶特征口径 `observed` | `omniscient`（按模型卡 features_mode）。
    #[arg(long, default_value = "observed")]
    endgame_value_features: String,

    /// endgame_gto_eval：价值网叶特征维度 3008 | 3011（按模型卡 input_dim）。
    #[arg(long, default_value_t = 3008)]
    endgame_value_dim: usize,
}

#[derive(Clone)]
struct ValueNetSpec {
    net: Arc<dyn ValueNetClient + Send + Sync>,
    features_mode: ValueNetFeatureMode,
    feature_dim: usize,
}

fn solver_budget_from_args(args: &Args) -> SolverBudget {
    SolverBudget {
        max_states: args.max_states,
        max_leaf_evaluations: args.max_leaf_evals,
        max_transitions: args.max_transitions,
    }
}

fn endgame_config_from_args(args: &Args) -> EndgameConfig {
    EndgameConfig {
        initial_lives: args.endgame_initial_lives,
        endgame_lives_ratio: args.endgame_lives_ratio,
        endgame_max_alive_per_side: if args.endgame_max_alive_per_side == 0 {
            None
        } else {
            Some(args.endgame_max_alive_per_side)
        },
        gto_max_legal_actions: args.endgame_gto_max_legal,
        gto_max_unknown_active_skills: args.endgame_gto_max_unknown_skills,
        final_life_at_most: args.endgame_final_life,
        ..EndgameConfig::default()
    }
}

fn turn_bucket_of(turn: i32) -> &'static str {
    if turn <= 2 {
        "opening"
    } else if turn <= 7 {
        "mid"
    } else {
        "late"
    }
}

fn fp_hash(state: &BattleState) -> String {
    format!(
        "{:016x}",
        manifest::fnv1a64(state_fingerprint(state).as_bytes())
    )
}

fn parse_abstraction(name: &str, fine_max: usize) -> Result<ActionAbstraction> {
    match name {
        "coarse" => Ok(ActionAbstraction::Coarse),
        "fine" => Ok(ActionAbstraction::Fine {
            max_actions: fine_max.max(1),
        }),
        "balanced" => Ok(ActionAbstraction::CategoryBalanced {
            max_actions: fine_max.max(1),
        }),
        other => bail!("未知 abstraction: {other}（期望 coarse | fine | balanced）"),
    }
}

fn parse_leaf_mode(name: &str) -> Result<LeafEvalMode> {
    match name {
        "rollout" => Ok(LeafEvalMode::Rollout),
        "static" => Ok(LeafEvalMode::StaticHeuristic),
        "value" => Ok(LeafEvalMode::ValueNet),
        other => bail!("未知 endgame-leaf-mode: {other}（期望 rollout | static | value）"),
    }
}

fn leaf_mode_label(mode: LeafEvalMode) -> &'static str {
    match mode {
        LeafEvalMode::Rollout => "rollout",
        LeafEvalMode::StaticHeuristic => "static",
        LeafEvalMode::ValueNet => "value",
    }
}

fn parse_value_features_mode(name: &str) -> Result<ValueNetFeatureMode> {
    match name {
        "observed" => Ok(ValueNetFeatureMode::Observed),
        "omniscient" => Ok(ValueNetFeatureMode::Omniscient),
        other => bail!("未知 endgame-value-features: {other}（期望 observed | omniscient）"),
    }
}

fn abstraction_label(a: ActionAbstraction) -> String {
    match a {
        ActionAbstraction::Coarse => "coarse".into(),
        ActionAbstraction::Fine { max_actions } => format!("fine_max{max_actions}"),
        ActionAbstraction::CategoryBalanced { max_actions } => {
            format!("balanced_max{max_actions}")
        }
    }
}

fn load_bundle(path: &Path) -> Result<FrozenBundle> {
    let raw = std::fs::read_to_string(path)
        .with_context(|| format!("读取冻结集失败: {}", path.display()))?;
    let bundle: FrozenBundle = serde_json::from_str(&raw)
        .with_context(|| format!("解析冻结集 JSON 失败: {}", path.display()))?;
    if bundle.schema != SCHEMA_FROZEN {
        bail!(
            "冻结集 schema 必须为 `{SCHEMA_FROZEN}`（实际 `{}`）",
            bundle.schema
        );
    }
    Ok(bundle)
}

#[derive(Debug, Clone)]
struct CapturedState {
    decision: FrozenDecision,
    state: BattleState,
    /// `FrozenGame.ops[op_index].actions`（side0/side1 顺序）；缺失 = None。
    actual_actions: Option<[BattleAction; 2]>,
    /// `endgame_gto_eval` 模式下附带残局判定结果；既有模式为 None。
    endgame: Option<EndgameAssessment>,
    /// 观察者视角公开曝光快照（`[side][槽][前4技能槽]`；价值网 observed 叶用）。
    reveal: [[[bool; 4]; 9]; 2],
}

fn select_exploitability_decisions(
    bundle: &FrozenBundle,
    per_stratum: usize,
) -> Vec<FrozenDecision> {
    let mut groups: BTreeMap<(String, usize), Vec<&FrozenDecision>> = BTreeMap::new();
    for d in &bundle.decisions {
        if d.kind != "action_selection" {
            continue;
        }
        groups
            .entry((d.strata.turn_bucket.clone(), d.side))
            .or_default()
            .push(d);
    }
    let mut out = Vec::new();
    for (_, mut ds) in groups {
        ds.sort_by(|a, b| a.id.cmp(&b.id));
        out.extend(ds.into_iter().take(per_stratum).cloned());
    }
    out.sort_by(|a, b| a.id.cmp(&b.id));
    out
}

fn select_hc_decisions(bundle: &FrozenBundle, limit: usize) -> Vec<FrozenDecision> {
    let mut v: Vec<FrozenDecision> = bundle
        .decisions
        .iter()
        .filter(|d| d.kind == "action_selection" && d.side == 0)
        .cloned()
        .collect();
    v.sort_by(|a, b| a.id.cmp(&b.id));
    if limit > 0 {
        v.truncate(limit);
    }
    v
}

fn apply_ids_filter(mut v: Vec<FrozenDecision>, ids: Option<&str>) -> Vec<FrozenDecision> {
    if let Some(spec) = ids {
        let wanted: Vec<&str> = spec
            .split(',')
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .collect();
        v.retain(|d| wanted.contains(&d.id.as_str()));
    }
    v
}

fn capture_states(
    bundle: &FrozenBundle,
    selected: &[FrozenDecision],
) -> (Vec<CapturedState>, Vec<String>) {
    let mut by_game: HashMap<&str, Vec<usize>> = HashMap::new();
    for (i, d) in selected.iter().enumerate() {
        by_game.entry(d.game_id.as_str()).or_default().push(i);
    }
    let mut slots: Vec<Option<CapturedState>> = (0..selected.len()).map(|_| None).collect();
    let mut errors: Vec<String> = Vec::new();
    for game in &bundle.source_games {
        let Some(indices) = by_game.get(game.game_id.as_str()) else {
            continue;
        };
        let mut wanted: HashMap<(usize, String, usize), usize> = HashMap::new();
        for &i in indices {
            let d = &selected[i];
            wanted.insert((d.op_index, d.kind.clone(), d.side), i);
        }
        let mut game_err: Option<String> = None;
        let mut captured: Vec<(usize, CapturedState)> = Vec::new();
        let res = replay_frozen_game(game, &bundle.global_pool, |visit| {
            let key = (visit.op_index, visit.kind.to_string(), visit.side);
            let Some(&idx) = wanted.get(&key) else {
                return Ok(());
            };
            let d = &selected[idx];
            if fp_hash(visit.state) != d.state_fingerprint_hash {
                game_err = Some(format!("{}: 状态指纹失配", d.id));
                return Err("state_fingerprint_mismatch".into());
            }
            let cur: Vec<String> = project_legal_actions(visit.state, visit.side)
                .into_iter()
                .map(|a| a.action_id)
                .collect();
            let stored: Vec<String> = d
                .legal_actions
                .iter()
                .map(|a| a.action_id.clone())
                .collect();
            if cur != stored {
                game_err = Some(format!("{}: 合法动作集与冻结记录不一致", d.id));
                return Err("legal_action_mismatch".into());
            }
            let actual = game.ops.get(d.op_index).and_then(|op| op.actions.clone());
            captured.push((
                idx,
                CapturedState {
                    decision: d.clone(),
                    state: visit.state.clone(),
                    actual_actions: actual,
                    endgame: None,
                    reveal: reveals_from_visibility(visit.side, &visit.visibility),
                },
            ));
            Ok(())
        });
        match res {
            Ok(()) => {
                for (idx, cap) in captured {
                    slots[idx] = Some(cap);
                }
            }
            Err(e) => {
                errors.push(format!(
                    "game {}: {} {}",
                    game.game_id,
                    e,
                    game_err.unwrap_or_default()
                ));
            }
        }
    }
    let mut out = Vec::new();
    for (i, slot) in slots.into_iter().enumerate() {
        match slot {
            Some(c) => out.push(c),
            None => errors.push(format!("决策 {} 未被捕获（重放/索引缺失）", selected[i].id)),
        }
    }
    (out, errors)
}

/// `endgame_gto_eval`：重放冻结集，只捕获 `assess_endgame` 判为 GTO 候选的
/// `action_selection` 决策（含判定结果）；不依赖冻结抽样集里恰好有多少残局。
fn capture_endgame_gto_states(
    bundle: &FrozenBundle,
    config: &EndgameConfig,
    limit: usize,
    both_sides: bool,
) -> (Vec<CapturedState>, Vec<String>, usize) {
    let mut captured: Vec<CapturedState> = Vec::new();
    let mut errors: Vec<String> = Vec::new();
    let mut candidates_found = 0usize;
    for game in &bundle.source_games {
        let res = replay_frozen_game(game, &bundle.global_pool, |visit| {
            if visit.kind != "action_selection" {
                return Ok(());
            }
            let a = assess_endgame(
                visit.state,
                visit.side,
                &visit.visibility,
                EndgameDecisionKind::ActionSelection,
                config,
                None,
            );
            if !a.gto_candidate {
                return Ok(());
            }
            candidates_found += 1;
            let legal = project_legal_actions(visit.state, visit.side);
            let legal_actions: Vec<FrozenLegalAction> = legal
                .iter()
                .map(|x| FrozenLegalAction {
                    action_id: x.action_id.clone(),
                    label: x.label.clone(),
                    slot: x.slot,
                    is_forced_switch: x.is_forced_switch,
                })
                .collect();
            let decision = FrozenDecision {
                id: format!("{}_op{}_s{}", game.game_id, visit.op_index, visit.side),
                game_id: game.game_id.clone(),
                op_index: visit.op_index,
                kind: "action_selection".to_string(),
                side: visit.side,
                turn: visit.turn,
                state_fingerprint_hash: fp_hash(visit.state),
                strata: FrozenStrata {
                    kind: "action_selection".to_string(),
                    turn_bucket: turn_bucket_of(visit.turn).to_string(),
                    legal_count: legal_actions.len(),
                    alive_self: a.metrics.alive_self,
                    alive_enemy: a.metrics.alive_opp,
                },
                legal_actions,
                resume_actions: None,
            };
            let actual = game
                .ops
                .get(visit.op_index)
                .and_then(|op| op.actions.clone());
            captured.push(CapturedState {
                decision,
                state: visit.state.clone(),
                actual_actions: actual,
                endgame: Some(a),
                reveal: reveals_from_visibility(visit.side, &visit.visibility),
            });
            Ok(())
        });
        if let Err(e) = res {
            errors.push(format!("game {}: {}", game.game_id, e));
        }
    }
    captured.sort_by(|a, b| a.decision.id.cmp(&b.decision.id));
    if !both_sides {
        // 同一 action_selection op 双侧共用同一状态（零和：侧1 值 = 1 - 侧0 值）；
        // 默认只解 side0 一档，避免近似两倍算力。
        let mut seen = BTreeSet::new();
        captured.retain(|c| seen.insert((c.decision.game_id.clone(), c.decision.op_index)));
    }
    if limit > 0 && captured.len() > limit {
        // 按局轮转抽样：避免按 id 排序后只落在前几局，保证 pilot 覆盖多局。
        let mut groups: BTreeMap<String, Vec<CapturedState>> = BTreeMap::new();
        for c in captured.drain(..) {
            groups
                .entry(c.decision.game_id.clone())
                .or_default()
                .push(c);
        }
        let mut picked = Vec::with_capacity(limit);
        let mut rank = 0usize;
        while picked.len() < limit {
            let mut progressed = false;
            for v in groups.values() {
                if let Some(c) = v.get(rank) {
                    picked.push(c.clone());
                    progressed = true;
                    if picked.len() >= limit {
                        break;
                    }
                }
            }
            if !progressed {
                break;
            }
            rank += 1;
        }
        picked.sort_by(|a, b| a.decision.id.cmp(&b.decision.id));
        captured = picked;
    }
    (captured, errors, candidates_found)
}

fn result_f64(results: &[Value], key: &str) -> Vec<f64> {
    results
        .iter()
        .filter_map(|v| v.get(key).and_then(Value::as_f64))
        .collect()
}

fn mean_or_null(vals: &[f64]) -> Value {
    if vals.is_empty() {
        Value::Null
    } else {
        json!(vals.iter().sum::<f64>() / vals.len() as f64)
    }
}

fn max_or_null(vals: &[f64]) -> Value {
    vals.iter()
        .copied()
        .fold(None, |acc: Option<f64>, x| match acc {
            Some(m) => Some(m.max(x)),
            None => Some(x),
        })
        .map(|v| json!(v))
        .unwrap_or(Value::Null)
}

/// human_clone 动作分布映射到当前抽象动作集（coarse 按动作类聚合质量；fine 取精确保留
/// 动作权重并交给 `best_response_against_policy` 重归一）。全零/缺失 → None（显式回退均匀）。
fn hc_policy_weights(
    model: &HumanCloneModel,
    state: &BattleState,
    opp_side: usize,
    abstract_actions: &[BattleAction],
    abstraction: ActionAbstraction,
) -> Option<Vec<f64>> {
    if abstract_actions.is_empty() {
        return None;
    }
    let (legal, weights) = model.action_distribution(state, opp_side)?;
    let mut out = vec![0.0f64; abstract_actions.len()];
    match abstraction {
        ActionAbstraction::Coarse | ActionAbstraction::CategoryBalanced { .. } => {
            let mut class_w = [0.0f64; 6];
            for (a, w) in legal.iter().zip(weights.iter()) {
                let c = engine_action_class(state, opp_side, a);
                if c < class_w.len() {
                    class_w[c] += *w;
                }
            }
            for (i, a) in abstract_actions.iter().enumerate() {
                let c = engine_action_class(state, opp_side, a);
                if c < class_w.len() {
                    out[i] = class_w[c];
                }
            }
        }
        ActionAbstraction::Fine { .. } => {
            for (i, a) in abstract_actions.iter().enumerate() {
                if let Some(pos) = legal.iter().position(|x| x == a) {
                    out[i] = weights[pos];
                }
            }
        }
    }
    let sum: f64 = out.iter().sum();
    if out.iter().all(|x| x.is_finite() && *x >= 0.0) && sum > 0.0 {
        Some(out)
    } else {
        None
    }
}

fn abstraction_calibration(
    cap: &CapturedState,
    game: &EngineDuelGame,
    row_side: usize,
    abstraction: ActionAbstraction,
) -> Option<Value> {
    let act = cap.actual_actions.as_ref()?;
    let state = &cap.state;
    let actual_row = if row_side == 0 {
        act[0].clone()
    } else {
        act[1].clone()
    };
    let actual_col = if row_side == 0 {
        act[1].clone()
    } else {
        act[0].clone()
    };
    let abs_row = game.actions(state, 0);
    let abs_col = game.actions(state, 1);
    if abs_row.is_empty() || abs_col.is_empty() {
        return None;
    }
    let row_covered = match abstraction {
        ActionAbstraction::Coarse | ActionAbstraction::CategoryBalanced { .. } => {
            let c = engine_action_class(state, row_side, &actual_row);
            abs_row
                .iter()
                .any(|a| engine_action_class(state, row_side, a) == c)
        }
        ActionAbstraction::Fine { .. } => abs_row.iter().any(|a| a == &actual_row),
    };
    let col_side = 1 - row_side;
    let col_covered = match abstraction {
        ActionAbstraction::Coarse | ActionAbstraction::CategoryBalanced { .. } => {
            let c = engine_action_class(state, col_side, &actual_col);
            abs_col
                .iter()
                .any(|a| engine_action_class(state, col_side, a) == c)
        }
        ActionAbstraction::Fine { .. } => abs_col.iter().any(|a| a == &actual_col),
    };
    let rep_row = abs_row
        .iter()
        .find(|a| match abstraction {
            ActionAbstraction::Coarse | ActionAbstraction::CategoryBalanced { .. } => {
                engine_action_class(state, row_side, a)
                    == engine_action_class(state, row_side, &actual_row)
            }
            ActionAbstraction::Fine { .. } => *a == &actual_row,
        })
        .or_else(|| abs_row.first())?
        .clone();
    let rep_col = abs_col
        .iter()
        .find(|a| match abstraction {
            ActionAbstraction::Coarse | ActionAbstraction::CategoryBalanced { .. } => {
                engine_action_class(state, col_side, a)
                    == engine_action_class(state, col_side, &actual_col)
            }
            ActionAbstraction::Fine { .. } => *a == &actual_col,
        })
        .or_else(|| abs_col.first())?
        .clone();
    let actual_exact_row = abs_row.iter().any(|a| a == &actual_row);
    let actual_exact_col = abs_col.iter().any(|a| a == &actual_col);
    let next_actual = game.step(state, &actual_row, &actual_col);
    let next_rep = game.step(state, &rep_row, &rep_col);
    let v_actual = game
        .terminal_value(&next_actual)
        .unwrap_or_else(|| game.leaf_value(&next_actual));
    let v_rep = game
        .terminal_value(&next_rep)
        .unwrap_or_else(|| game.leaf_value(&next_rep));
    Some(json!({
        "actual_coverage_row": row_covered,
        "actual_coverage_col": col_covered,
        "actual_exact_row": actual_exact_row,
        "actual_exact_col": actual_exact_col,
        "rep_exact_row": rep_row == actual_row,
        "rep_exact_col": rep_col == actual_col,
        "leaf_actual": v_actual,
        "leaf_rep": v_rep,
        "leaf_abs_deviation": (v_actual - v_rep).abs(),
    }))
}

fn leaf_calibration_sample(
    cap: &CapturedState,
    game: &EngineDuelGame,
    row_side: usize,
    abstraction: ActionAbstraction,
    rollout_turns: u32,
    heuristic_leaf: bool,
) -> Option<Value> {
    let state = &cap.state;
    let (a_row, a_col) = if let Some(act) = &cap.actual_actions {
        let r = if row_side == 0 {
            act[0].clone()
        } else {
            act[1].clone()
        };
        let c = if row_side == 0 {
            act[1].clone()
        } else {
            act[0].clone()
        };
        (r, c)
    } else {
        let abs_r = game.actions(state, 0);
        let abs_c = game.actions(state, 1);
        (abs_r.first()?.clone(), abs_c.first()?.clone())
    };
    let next = game.step(state, &a_row, &a_col);
    let leaf_k = |k: u32| -> f64 {
        let g = EngineDuelGame::new(state.clone(), 1, rollout_turns)
            .with_row_side(row_side)
            .with_abstraction(abstraction)
            .with_heuristic_leaf(heuristic_leaf)
            .with_rollout_samples(k);
        g.terminal_value(&next)
            .unwrap_or_else(|| g.leaf_value(&next))
    };
    Some(json!({
        "id": cap.decision.id,
        "k1": leaf_k(1),
        "k4": leaf_k(4),
        "k8": leaf_k(8),
    }))
}

fn eval_exploitability_state(
    cap: &CapturedState,
    model: &HumanCloneModel,
    abstraction: ActionAbstraction,
    horizon: usize,
    rollout_turns: u32,
    rollout_samples: u32,
    heuristic_leaf: bool,
    matrix_iterations: usize,
    with_leaf_calib: bool,
    leaf_mode: LeafEvalMode,
    budget: SolverBudget,
    value_net: Option<&ValueNetSpec>,
) -> Value {
    let d = &cap.decision;
    let state = &cap.state;
    let row_side = if d.side == 0 { 0 } else { 1 };
    let col_side = 1 - row_side;
    let mut game = EngineDuelGame::new(state.clone(), horizon, rollout_turns)
        .with_row_side(row_side)
        .with_abstraction(abstraction)
        .with_heuristic_leaf(heuristic_leaf)
        .with_rollout_samples(rollout_samples)
        .with_leaf_mode(leaf_mode);
    if leaf_mode == LeafEvalMode::ValueNet {
        if let Some(spec) = value_net {
            let ve = StateValueEvaluator::from_shared(spec.net.clone(), None)
                .with_feature_dim(spec.feature_dim)
                .with_features_mode(spec.features_mode);
            ve.set_reveal(cap.reveal);
            game = game.with_value_evaluator(ve);
        }
    }
    let row_actions = game.actions(state, 0);
    let col_actions = game.actions(state, 1);
    let budgeted = solve_finite_horizon_with_budget(&game, matrix_iterations, budget);
    let sol = &budgeted.solution;
    let budget_fields = (
        budgeted.budget_exceeded,
        budgeted.transitions,
        budgeted.states_expanded,
        budgeted.budget_fallbacks,
    );
    let base = json!({
        "id": d.id,
        "game_id": d.game_id,
        "side": d.side,
        "turn": d.turn,
        "turn_bucket": d.strata.turn_bucket,
        "row_side": row_side,
        "row_actions": row_actions.len(),
        "col_actions": col_actions.len(),
        "value_nash": sol.value,
        "states_solved": sol.states_solved,
        "leaf_evaluations": sol.leaf_evaluations,
        "budget_exceeded": budget_fields.0,
        "transitions": budget_fields.1,
        "states_expanded": budget_fields.2,
        "budget_fallbacks": budget_fields.3,
    });
    if budgeted.budget_exceeded {
        // 预算触顶：显式降级（不再跑 BR/exploitability/calibration，避免继续放大耗时）。
        let mut v = base;
        if let Some(obj) = v.as_object_mut() {
            for key in [
                "br_gap",
                "row_best_response",
                "col_best_response",
                "value_br_hc_v2",
                "real_gap",
                "policy_nodes",
                "policy_fallback_nodes",
                "abstraction_calibration",
                "leaf_calibration",
            ] {
                obj.insert(key.into(), Value::Null);
            }
        }
        return v;
    }
    let rep = exploitability(&game, sol);
    let mut policy = |st: &BattleState, acts: &[BattleAction]| -> Option<Vec<f64>> {
        hc_policy_weights(model, st, col_side, acts, abstraction)
    };
    let br = best_response_against_policy(&game, &mut policy);
    let real_gap = br.value - sol.value;
    let calib = abstraction_calibration(cap, &game, row_side, abstraction);
    let leaf_calib = if with_leaf_calib {
        leaf_calibration_sample(
            cap,
            &game,
            row_side,
            abstraction,
            rollout_turns,
            heuristic_leaf,
        )
    } else {
        None
    };
    let mut v = base;
    if let Some(obj) = v.as_object_mut() {
        obj.insert("br_gap".into(), json!(rep.exploitability));
        obj.insert("row_best_response".into(), json!(rep.row_best_response));
        obj.insert("col_best_response".into(), json!(rep.col_best_response));
        obj.insert("value_br_hc_v2".into(), json!(br.value));
        obj.insert("real_gap".into(), json!(real_gap));
        obj.insert("policy_nodes".into(), json!(br.nodes));
        obj.insert("policy_fallback_nodes".into(), json!(br.fallback_nodes));
        obj.insert(
            "abstraction_calibration".into(),
            calib.unwrap_or(Value::Null),
        );
        obj.insert("leaf_calibration".into(), leaf_calib.unwrap_or(Value::Null));
    }
    v
}

fn argmax_index(vals: &[f64]) -> usize {
    let mut best = 0usize;
    let mut best_v = f64::NEG_INFINITY;
    for (i, v) in vals.iter().enumerate() {
        if *v > best_v {
            best_v = *v;
            best = i;
        }
    }
    best
}

fn hc_distribution_over_legal(
    model: &HumanCloneModel,
    state: &BattleState,
    opp_side: usize,
    legal_actions: &[BattleAction],
) -> (Vec<f64>, bool) {
    let n = legal_actions.len();
    if n == 0 {
        return (Vec::new(), true);
    }
    let Some((dist_actions, weights)) = model.action_distribution(state, opp_side) else {
        return (vec![1.0 / n as f64; n], true);
    };
    let mut out = vec![0.0f64; n];
    for (i, a) in legal_actions.iter().enumerate() {
        if let Some(pos) = dist_actions.iter().position(|x| x == a) {
            out[i] = weights[pos];
        }
    }
    let sum: f64 = out.iter().sum();
    if out.iter().all(|x| x.is_finite() && *x >= 0.0) && sum > 0.0 {
        for x in out.iter_mut() {
            *x /= sum;
        }
        (out, false)
    } else {
        (vec![1.0 / n as f64; n], true)
    }
}

fn eval_hc_decision(
    cap: &CapturedState,
    model: &HumanCloneModel,
    rollout_turns: u32,
    rollout_samples: u32,
    heuristic_leaf: bool,
) -> (Option<Value>, &'static str) {
    let d = &cap.decision;
    let state = &cap.state;
    let Some(act) = &cap.actual_actions else {
        return (None, "missing_actual_actions");
    };
    let actual_self = &act[0];
    let actual_opp = &act[1];
    let legal_self = LegalActionGenerator.generate_actions(state, 0);
    let legal_opp = LegalActionGenerator.generate_actions(state, 1);
    let Some(a1_idx) = legal_opp.iter().position(|a| a == actual_opp) else {
        return (None, "illegal_actual_opp");
    };
    if !legal_self.iter().any(|a| a == actual_self) {
        return (None, "illegal_actual_self");
    }
    let game = EngineDuelGame::new(state.clone(), 1, rollout_turns)
        .with_row_side(0)
        .with_heuristic_leaf(heuristic_leaf)
        .with_rollout_samples(rollout_samples);
    let mut h = vec![vec![0.0f64; legal_opp.len()]; legal_self.len()];
    for (i, a0) in legal_self.iter().enumerate() {
        for (j, a1) in legal_opp.iter().enumerate() {
            let next = game.step(state, a0, a1);
            h[i][j] = game
                .terminal_value(&next)
                .unwrap_or_else(|| game.leaf_value(&next));
        }
    }
    let (pi, pi_fallback) = hc_distribution_over_legal(model, state, 1, &legal_opp);
    let truth_val_by_a0: Vec<f64> = h.iter().map(|row| row[a1_idx]).collect();
    let truth_idx = argmax_index(&truth_val_by_a0);
    let v_truth = truth_val_by_a0[truth_idx];
    let expected_by_a0: Vec<f64> = h
        .iter()
        .map(|row| row.iter().zip(pi.iter()).map(|(v, p)| v * p).sum())
        .collect();
    let v2_idx = argmax_index(&expected_by_a0);
    let v_v2 = h[v2_idx][a1_idx];
    let uniform_by_a0: Vec<f64> = h
        .iter()
        .map(|row| row.iter().sum::<f64>() / legal_opp.len() as f64)
        .collect();
    let unif_idx = argmax_index(&uniform_by_a0);
    let v_uniform = h[unif_idx][a1_idx];
    let top1_idx = argmax_index(&pi);
    let top1_exact = top1_idx == a1_idx;
    let top1_class = engine_action_class(state, 1, &legal_opp[top1_idx])
        == engine_action_class(state, 1, &legal_opp[a1_idx]);
    let actual_class = engine_action_class(state, 1, &legal_opp[a1_idx]);
    let p_actual = pi[a1_idx];
    let nll = -p_actual.max(1e-12).ln();
    let rank = 1 + pi.iter().filter(|p| **p > p_actual + 1e-15).count();
    let result = json!({
        "id": d.id,
        "game_id": d.game_id,
        "side": d.side,
        "turn": d.turn,
        "legal_self": legal_self.len(),
        "legal_opp": legal_opp.len(),
        "v_truth": v_truth,
        "v_v2": v_v2,
        "v_uniform": v_uniform,
        "delta": v_truth - v_v2,
        "delta_uniform": v_truth - v_uniform,
        "same_truth_v2": truth_idx == v2_idx,
        "same_truth_uniform": truth_idx == unif_idx,
        "top1_exact": top1_exact,
        "top1_class": top1_class,
        "actual_class": actual_class,
        "p_actual": p_actual,
        "nll": nll,
        "rank": rank,
        "pi_fallback": pi_fallback,
    });
    (Some(result), "ok")
}

fn run_endgame_scan(
    bundle: &FrozenBundle,
    config: &EndgameConfig,
    frozen_path: &Path,
    out_path: &Path,
    started: &Instant,
) -> Result<()> {
    let mut decisions_total = 0usize;
    let mut action_selection_total = 0usize;
    let mut forced_switch_total = 0usize;
    let mut phase_counts: BTreeMap<String, usize> = BTreeMap::new();
    let mut by_kind_phase: BTreeMap<String, BTreeMap<String, usize>> = BTreeMap::new();
    let mut action_alive_pair_hist: BTreeMap<String, usize> = BTreeMap::new();
    let mut action_lives_pair_hist: BTreeMap<String, usize> = BTreeMap::new();
    let mut action_legal_hist: BTreeMap<String, usize> = BTreeMap::new();
    let mut action_endgame_unknown_hist: BTreeMap<String, usize> = BTreeMap::new();
    let mut action_reason_counts: BTreeMap<String, usize> = BTreeMap::new();
    let mut action_final_life = 0usize;
    let mut endgame_games: BTreeSet<String> = BTreeSet::new();
    let mut gto_games: BTreeSet<String> = BTreeSet::new();
    let mut replay_errors: Vec<String> = Vec::new();
    let mut per_game: Vec<Value> = Vec::new();

    for game in &bundle.source_games {
        let mut game_phase: BTreeMap<String, usize> = BTreeMap::new();
        let mut game_action_decisions = 0usize;
        let res = replay_frozen_game(game, &bundle.global_pool, |visit| {
            let kind = match visit.kind {
                "action_selection" => EndgameDecisionKind::ActionSelection,
                "forced_switch" => EndgameDecisionKind::ForcedSwitch,
                _ => EndgameDecisionKind::Other,
            };
            let a = assess_endgame(
                visit.state,
                visit.side,
                &visit.visibility,
                kind,
                config,
                None,
            );
            let phase = a.phase.as_str().to_string();
            decisions_total += 1;
            *phase_counts.entry(phase.clone()).or_insert(0) += 1;
            *by_kind_phase
                .entry(visit.kind.to_string())
                .or_default()
                .entry(phase.clone())
                .or_insert(0) += 1;
            *game_phase.entry(phase).or_insert(0) += 1;
            match kind {
                EndgameDecisionKind::ActionSelection => {
                    action_selection_total += 1;
                    game_action_decisions += 1;
                    *action_alive_pair_hist
                        .entry(format!("{}x{}", a.metrics.alive_self, a.metrics.alive_opp))
                        .or_insert(0) += 1;
                    *action_lives_pair_hist
                        .entry(format!("{}x{}", a.metrics.lives_self, a.metrics.lives_opp))
                        .or_insert(0) += 1;
                    *action_legal_hist
                        .entry(a.metrics.legal_actions_self.to_string())
                        .or_insert(0) += 1;
                    if a.is_endgame {
                        *action_endgame_unknown_hist
                            .entry(a.metrics.opp_active_unknown_skills.to_string())
                            .or_insert(0) += 1;
                    }
                    if a.final_life {
                        action_final_life += 1;
                    }
                    for r in &a.reasons {
                        *action_reason_counts
                            .entry(r.as_str().to_string())
                            .or_insert(0) += 1;
                    }
                    if a.is_endgame {
                        endgame_games.insert(game.game_id.clone());
                    }
                    if a.gto_candidate {
                        gto_games.insert(game.game_id.clone());
                    }
                }
                EndgameDecisionKind::ForcedSwitch => {
                    forced_switch_total += 1;
                }
                EndgameDecisionKind::Other => {}
            }
            Ok(())
        });
        if let Err(e) = res {
            replay_errors.push(format!("{}: {}", game.game_id, e));
        }
        per_game.push(json!({
            "game_id": game.game_id,
            "action_selection": game_action_decisions,
            "phase_counts": game_phase,
        }));
    }

    let report = json!({
        "schema": "solver_scout_endgame_scan/v1",
        "mode": "endgame_scan",
        "endgame_schema": ENDGAME_ASSESSMENT_SCHEMA,
        "frozen": frozen_path.file_name().and_then(|s| s.to_str()).unwrap_or(""),
        "frozen_seed": bundle.meta.seed,
        "engine_source_hash": manifest::engine_source_hash().unwrap_or_else(|| "unknown".into()),
        "config": {
            "initial_lives": config.initial_lives,
            "endgame_lives_ratio": config.endgame_lives_ratio,
            "lives_cap": config.lives_cap(),
            "endgame_max_alive_per_side": config.endgame_max_alive_per_side,
            "gto_max_legal_actions": config.gto_max_legal_actions,
            "gto_max_unknown_active_skills": config.gto_max_unknown_active_skills,
            "final_life_at_most": config.final_life_at_most,
            "require_action_selection_for_gto": config.require_action_selection_for_gto,
        },
        "validity": {
            "games": bundle.source_games.len(),
            "decisions_total": decisions_total,
            "replay_errors": replay_errors,
        },
        "summary": {
            "phase_counts": phase_counts,
            "by_kind_phase": by_kind_phase,
            "action_selection": {
                "n": action_selection_total,
                "alive_pair_hist": action_alive_pair_hist,
                "lives_pair_hist": action_lives_pair_hist,
                "legal_hist": action_legal_hist,
                "endgame_unknown_hist": action_endgame_unknown_hist,
                "reason_counts": action_reason_counts,
                "final_life": action_final_life,
                "games_with_endgame": endgame_games.len(),
                "games_with_gto_candidate": gto_games.len(),
            },
            "forced_switch": {
                "n": forced_switch_total,
            },
        },
        "per_game": per_game,
    });
    if let Some(parent) = out_path.parent() {
        std::fs::create_dir_all(parent).ok();
    }
    std::fs::write(out_path, serde_json::to_string_pretty(&report)?)?;
    eprintln!(
        "[solver-scout] endgame_scan done: decisions={} action_selection={} forced_switch={} phase_counts={:?} elapsed_ms={} out={}",
        decisions_total,
        action_selection_total,
        forced_switch_total,
        phase_counts,
        started.elapsed().as_millis(),
        out_path.display()
    );
    Ok(())
}

fn main() -> Result<()> {
    let args = Args::parse();
    let started = Instant::now();
    let frozen_path = if args.frozen.is_absolute() {
        args.frozen.clone()
    } else {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../..")
            .join(&args.frozen)
    };
    let out_path = if args.out.is_absolute() {
        args.out.clone()
    } else {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../..")
            .join(&args.out)
    };
    let prior_path = if args.human_clone_prior.is_absolute() {
        args.human_clone_prior.clone()
    } else {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../..")
            .join(&args.human_clone_prior)
    };
    let bundle = load_bundle(&frozen_path)?;
    if args.mode == "endgame_scan" {
        let config = endgame_config_from_args(&args);
        run_endgame_scan(&bundle, &config, &frozen_path, &out_path, &started)?;
        return Ok(());
    }
    let model = Arc::new(
        HumanCloneModel::load_path(&prior_path)
            .with_context(|| format!("加载 human_clone prior 失败: {}", prior_path.display()))?,
    );
    let abstraction = parse_abstraction(&args.abstraction, args.fine_max_actions)?;
    let heuristic_leaf = match args.leaf_rollout.as_str() {
        "random" => false,
        "heuristic" => true,
        other => bail!("未知 leaf-rollout: {other}（期望 random | heuristic）"),
    };
    let leaf_mode = parse_leaf_mode(&args.endgame_leaf_mode)?;
    let value_net_spec: Option<ValueNetSpec> =
        if args.mode == "endgame_gto_eval" && leaf_mode == LeafEvalMode::ValueNet {
        let path = args.endgame_value_net.as_ref().ok_or_else(|| {
            anyhow!("--endgame-leaf-mode value 需要 --endgame-value-net <onnx>")
        })?;
        let features_mode = parse_value_features_mode(&args.endgame_value_features)?;
        let dim = args.endgame_value_dim;
        if dim != 3008 && dim != 3011 {
            bail!("--endgame-value-dim 只支持 3008 | 3011（实际 {dim}）");
        }
        let client = TractValueNetClient::load_checked(&path.to_string_lossy(), dim)
            .map_err(|e| anyhow!("加载价值网失败 {}: {e}", path.display()))?;
        Some(ValueNetSpec {
            net: Arc::new(client),
            features_mode,
            feature_dim: dim,
        })
    } else {
        None
    };
    let threads = if args.threads == 0 {
        std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(1)
            .clamp(1, 8)
    } else {
        args.threads.clamp(1, 32)
    };

    match args.mode.as_str() {
        "endgame_gto_eval" => {
            let config = endgame_config_from_args(&args);
            let budget = solver_budget_from_args(&args);
            let (captured, errors, candidates_found) = capture_endgame_gto_states(
                &bundle,
                &config,
                args.limit,
                args.endgame_gto_both_sides,
            );
            eprintln!(
                "[solver-scout] endgame_gto_eval: candidates_found={} selected={} errors={}",
                candidates_found,
                captured.len(),
                errors.len()
            );
            let results: Mutex<Vec<Option<Value>>> =
                Mutex::new((0..captured.len()).map(|_| None).collect());
            let next = AtomicUsize::new(0);
            let horizon = args.horizon.max(1);
            let rollout_turns = args.rollout_turns.max(1);
            let rollout_samples = args.rollout_samples.max(1);
            let matrix_iterations = args.matrix_iterations.max(1);
            let value_net_ref = value_net_spec.as_ref();
            std::thread::scope(|scope| {
                for _ in 0..threads.min(captured.len().max(1)) {
                    let next = &next;
                    let results = &results;
                    let captured = &captured;
                    let model = &model;
                    let value_net_ref = value_net_ref;
                    scope.spawn(move || loop {
                        let i = next.fetch_add(1, Ordering::Relaxed);
                        if i >= captured.len() {
                            break;
                        }
                        let t0 = Instant::now();
                        let mut v = eval_exploitability_state(
                            &captured[i],
                            model,
                            abstraction,
                            horizon,
                            rollout_turns,
                            rollout_samples,
                            heuristic_leaf,
                            matrix_iterations,
                            false,
                            leaf_mode,
                            budget,
                            value_net_ref,
                        );
                        let elapsed_ms = t0.elapsed().as_millis() as f64;
                        if let Some(obj) = v.as_object_mut() {
                            obj.insert("solve_elapsed_ms".into(), json!(elapsed_ms));
                            if let Some(e) = &captured[i].endgame {
                                obj.insert(
                                    "endgame".into(),
                                    serde_json::to_value(e).unwrap_or(Value::Null),
                                );
                            }
                        }
                        let mut guard = results.lock().unwrap();
                        guard[i] = Some(v);
                    });
                }
            });
            let mut state_results: Vec<Value> = results
                .into_inner()
                .unwrap()
                .into_iter()
                .flatten()
                .collect();
            state_results.sort_by(|a, b| {
                a["id"]
                    .as_str()
                    .unwrap_or("")
                    .cmp(b["id"].as_str().unwrap_or(""))
            });
            let value_nash = result_f64(&state_results, "value_nash");
            let br_gap = result_f64(&state_results, "br_gap");
            let real_gap = result_f64(&state_results, "real_gap");
            let states_solved = result_f64(&state_results, "states_solved");
            let leaf_evaluations = result_f64(&state_results, "leaf_evaluations");
            let solve_elapsed = result_f64(&state_results, "solve_elapsed_ms");
            let budget_exceeded_count = state_results
                .iter()
                .filter(|v| v.get("budget_exceeded").and_then(Value::as_bool) == Some(true))
                .count();
            let transitions = result_f64(&state_results, "transitions");
            let states_expanded = result_f64(&state_results, "states_expanded");
            let budget_fallbacks = result_f64(&state_results, "budget_fallbacks");
            let mut elapsed_sorted = solve_elapsed.clone();
            elapsed_sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
            let elapsed_p90 = if elapsed_sorted.is_empty() {
                Value::Null
            } else {
                let idx = ((elapsed_sorted.len() - 1) as f64 * 0.9).floor() as usize;
                json!(elapsed_sorted[idx])
            };
            let report = json!({
                "schema": "solver_scout_endgame_gto_eval/v1",
                "mode": "endgame_gto_eval",
                "endgame_schema": ENDGAME_ASSESSMENT_SCHEMA,
                "frozen": frozen_path.file_name().and_then(|s| s.to_str()).unwrap_or(""),
                "frozen_seed": bundle.meta.seed,
                "engine_source_hash": manifest::engine_source_hash().unwrap_or_else(|| "unknown".into()),
                "config": {
                    "endgame": serde_json::to_value(&config).unwrap_or(Value::Null),
                    "abstraction": abstraction_label(abstraction),
                    "horizon": horizon,
                    "rollout_samples": rollout_samples,
                    "leaf_rollout": args.leaf_rollout.as_str(),
                    "leaf_mode": leaf_mode_label(leaf_mode),
                    "value_net_loaded": value_net_spec.is_some(),
                    "value_features_mode": args.endgame_value_features.as_str(),
                    "value_dim": args.endgame_value_dim,
                    "rollout_turns": rollout_turns,
                    "matrix_iterations": matrix_iterations,
                    "limit": args.limit,
                    "threads": threads,
                    "endgame_gto_both_sides": args.endgame_gto_both_sides,
                    "budget": {
                        "max_states": budget.max_states,
                        "max_leaf_evaluations": budget.max_leaf_evaluations,
                        "max_transitions": budget.max_transitions,
                        "unlimited": budget.is_unlimited(),
                    },
                },
                "validity": {
                    "games": bundle.source_games.len(),
                    "gto_candidates_found": candidates_found,
                    "states_selected": captured.len(),
                    "replay_errors": errors,
                },
                "summary": {
                    "n": state_results.len(),
                    "value_nash_mean": mean_or_null(&value_nash),
                    "br_gap_mean": mean_or_null(&br_gap),
                    "br_gap_max": max_or_null(&br_gap),
                    "real_gap_mean": mean_or_null(&real_gap),
                    "states_solved_mean": mean_or_null(&states_solved),
                    "states_solved_max": max_or_null(&states_solved),
                    "leaf_evaluations_mean": mean_or_null(&leaf_evaluations),
                    "leaf_evaluations_max": max_or_null(&leaf_evaluations),
                    "solve_elapsed_ms_mean": mean_or_null(&solve_elapsed),
                    "solve_elapsed_ms_p90": elapsed_p90,
                    "solve_elapsed_ms_max": max_or_null(&solve_elapsed),
                    "solve_elapsed_ms_total": json!(solve_elapsed.iter().sum::<f64>()),
                    "budget_exceeded_count": budget_exceeded_count,
                    "transitions_mean": mean_or_null(&transitions),
                    "transitions_max": max_or_null(&transitions),
                    "states_expanded_mean": mean_or_null(&states_expanded),
                    "states_expanded_max": max_or_null(&states_expanded),
                    "budget_fallbacks_mean": mean_or_null(&budget_fallbacks),
                    "budget_fallbacks_max": max_or_null(&budget_fallbacks),
                },
                "state_results": state_results,
            });
            if let Some(parent) = out_path.parent() {
                std::fs::create_dir_all(parent).ok();
            }
            std::fs::write(&out_path, serde_json::to_string_pretty(&report)?)?;
            eprintln!(
                "[solver-scout] endgame_gto_eval done: states={} elapsed_ms={} out={}",
                state_results.len(),
                started.elapsed().as_millis(),
                out_path.display()
            );
        }
        "exploitability" => {
            let selected = apply_ids_filter(
                select_exploitability_decisions(&bundle, args.per_stratum.max(1)),
                args.ids.as_deref(),
            );
            let (captured, errors) = capture_states(&bundle, &selected);
            eprintln!(
                "[solver-scout] exploitability: selected={} captured={} errors={}",
                selected.len(),
                captured.len(),
                errors.len()
            );
            let results: Mutex<Vec<Option<Value>>> =
                Mutex::new((0..captured.len()).map(|_| None).collect());
            let next = AtomicUsize::new(0);
            let horizon = args.horizon.max(1);
            let rollout_turns = args.rollout_turns.max(1);
            let rollout_samples = args.rollout_samples.max(1);
            let matrix_iterations = args.matrix_iterations.max(1);
            let leaf_calib_states = args.leaf_calib_states;
            std::thread::scope(|scope| {
                for _ in 0..threads.min(captured.len().max(1)) {
                    let next = &next;
                    let results = &results;
                    let captured = &captured;
                    let model = &model;
                    scope.spawn(move || loop {
                        let i = next.fetch_add(1, Ordering::Relaxed);
                        if i >= captured.len() {
                            break;
                        }
                        let with_leaf_calib = leaf_calib_states > 0 && i < leaf_calib_states;
                        let v = eval_exploitability_state(
                            &captured[i],
                            model,
                            abstraction,
                            horizon,
                            rollout_turns,
                            rollout_samples,
                            heuristic_leaf,
                            matrix_iterations,
                            with_leaf_calib,
                            LeafEvalMode::Rollout,
                            SolverBudget::unlimited(),
                            None,
                        );
                        let mut guard = results.lock().unwrap();
                        guard[i] = Some(v);
                    });
                }
            });
            let mut state_results: Vec<Value> = results
                .into_inner()
                .unwrap()
                .into_iter()
                .flatten()
                .collect();
            state_results.sort_by(|a, b| {
                a["id"]
                    .as_str()
                    .unwrap_or("")
                    .cmp(b["id"].as_str().unwrap_or(""))
            });
            let report = json!({
                "schema": "solver_scout_exploitability/v1",
                "mode": "exploitability",
                "frozen": frozen_path.file_name().and_then(|s| s.to_str()).unwrap_or(""),
                "frozen_seed": bundle.meta.seed,
                "engine_source_hash": manifest::engine_source_hash().unwrap_or_else(|| "unknown".into()),
                "config": {
                    "abstraction": abstraction_label(abstraction),
                    "horizon": args.horizon.max(1),
                    "rollout_samples": args.rollout_samples.max(1),
                    "leaf_rollout": args.leaf_rollout.as_str(),
                    "rollout_turns": args.rollout_turns.max(1),
                    "matrix_iterations": args.matrix_iterations.max(1),
                    "per_stratum": args.per_stratum.max(1),
                    "leaf_calib_states": args.leaf_calib_states,
                    "threads": threads,
                },
                "validity": {
                    "states_selected": selected.len(),
                    "states_captured": captured.len(),
                    "capture_errors": errors,
                },
                "state_results": state_results,
            });
            if let Some(parent) = out_path.parent() {
                std::fs::create_dir_all(parent).ok();
            }
            std::fs::write(&out_path, serde_json::to_string_pretty(&report)?)?;
            eprintln!(
                "[solver-scout] exploitability done: states={} elapsed_ms={} out={}",
                state_results.len(),
                started.elapsed().as_millis(),
                out_path.display()
            );
        }
        "hc_search_check" => {
            let selected = apply_ids_filter(
                select_hc_decisions(&bundle, args.limit),
                args.ids.as_deref(),
            );
            let (captured, errors) = capture_states(&bundle, &selected);
            eprintln!(
                "[solver-scout] hc_search_check: selected={} captured={} errors={}",
                selected.len(),
                captured.len(),
                errors.len()
            );
            let results: Mutex<Vec<Option<Value>>> =
                Mutex::new((0..captured.len()).map(|_| None).collect());
            let skipped: Mutex<Vec<(String, &'static str)>> = Mutex::new(Vec::new());
            let next = AtomicUsize::new(0);
            let rollout_turns = args.rollout_turns.max(1);
            let rollout_samples = args.rollout_samples.max(1);
            std::thread::scope(|scope| {
                for _ in 0..threads.min(captured.len().max(1)) {
                    let next = &next;
                    let results = &results;
                    let skipped = &skipped;
                    let captured = &captured;
                    let model = &model;
                    scope.spawn(move || loop {
                        let i = next.fetch_add(1, Ordering::Relaxed);
                        if i >= captured.len() {
                            break;
                        }
                        let (v, status) = eval_hc_decision(
                            &captured[i],
                            model,
                            rollout_turns,
                            rollout_samples,
                            heuristic_leaf,
                        );
                        if let Some(val) = v {
                            let mut guard = results.lock().unwrap();
                            guard[i] = Some(val);
                        } else {
                            skipped
                                .lock()
                                .unwrap()
                                .push((captured[i].decision.id.clone(), status));
                        }
                    });
                }
            });
            let mut decision_results: Vec<Value> = results
                .into_inner()
                .unwrap()
                .into_iter()
                .flatten()
                .collect();
            decision_results.sort_by(|a, b| {
                a["id"]
                    .as_str()
                    .unwrap_or("")
                    .cmp(b["id"].as_str().unwrap_or(""))
            });
            let skipped_sorted = skipped.into_inner().unwrap();
            let mut skip_counts: BTreeMap<String, usize> = BTreeMap::new();
            for (_, reason) in &skipped_sorted {
                *skip_counts.entry((*reason).to_string()).or_insert(0) += 1;
            }
            let skipped_total: usize = skip_counts.values().sum();
            let report = json!({
                "schema": "solver_scout_hc_search/v1",
                "mode": "hc_search_check",
                "frozen": frozen_path.file_name().and_then(|s| s.to_str()).unwrap_or(""),
                "frozen_seed": bundle.meta.seed,
                "engine_source_hash": manifest::engine_source_hash().unwrap_or_else(|| "unknown".into()),
                "config": {
                    "rollout_samples": args.rollout_samples.max(1),
                    "leaf_rollout": args.leaf_rollout.as_str(),
                    "rollout_turns": args.rollout_turns.max(1),
                    "limit": args.limit,
                    "threads": threads,
                },
                "validity": {
                    "decisions_selected": selected.len(),
                    "decisions_captured": captured.len(),
                    "capture_errors": errors,
                    "skipped": skipped_sorted,
                    "skip_counts": skip_counts,
                },
                "decision_results": decision_results,
            });
            if let Some(parent) = out_path.parent() {
                std::fs::create_dir_all(parent).ok();
            }
            std::fs::write(&out_path, serde_json::to_string_pretty(&report)?)?;
            eprintln!(
                "[solver-scout] hc_search_check done: results={} skipped={} elapsed_ms={} out={}",
                decision_results.len(),
                skipped_total,
                started.elapsed().as_millis(),
                out_path.display()
            );
        }
        other => {
            bail!("未知 mode: {other}（期望 exploitability | hc_search_check | endgame_scan | endgame_gto_eval）")
        }
    }
    Ok(())
}
