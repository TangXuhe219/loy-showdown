//! 军师强度评估基准（ADR-486 · Batch A）：冻结决策点集 + 版本化 oracle + L1 基线。
//!
//! ## 当前实际实现效果（v1）
//! - **冻结集**：由确定性自对弈（`runner::run_game_traced`）产出源对局剧本（`SnapBattle` +
//!   初始技能池 + 全局池 + 逐步动作/暂停解析 + 前后状态哈希）；按 `ActionSelection` /
//!   `ForcedSwitch` 两类决策点重放采集，按「决策类型 × 回合段」跨对局轮转分层选出目标数量，
//!   落 `advisor_frozen_v1.json`。剧本可用纯引擎重放（不跑 agent），同引擎版本逐帧可复现。
//! - **oracle**：版本化强搜索代理——同引擎 `MctsAgent`，固定迭代预算、固定种子派生、
//!   关闭前置启发式、根层全量铺满（`search_with_stats_for_display[_with_resume]`），
//!   取各合法动作 Q 最高者。**不是绝对真值**；小残局精确求解器尚未接入（显式登记退化）。
//! - **L1 基线**：`rule` 与若干固定迭代预算的 `mcts_<N>` 臂在冻结集上的
//!   `top1_agree` / `mean_regret` / 分布与按类型拆分；同 seed 双跑逐字节一致。
//! - **不做**：不改引擎/搜索默认行为（仅复用现有 API）；不评估隐藏信息池/校准/LLM 指标
//!   （ADR-486 Batch B/C）；不把本报告数字当「胜率」。
//!
//! ## 口径
//! - 决策点身份坐标沿用 ADR-477 D2（`ActionSelection` / `ForcedSwitch`），不另造时点；
//! - 合法动作 = `battle_ai::deep_advisor::legal_actions`（引擎 `LegalActionGenerator` 投影），
//!   `action_id` 复用 `action_id_for` 单点编码；
//! - 自对弈源对局为全知状态（当前冻结集 v1 口径），隐藏信息/观测口径留给 Batch B。

use std::collections::{BTreeMap, HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use anyhow::{anyhow, bail, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use battle_ai::action_pruner::ActionPruner;
use battle_ai::deep_advisor::{action_id_for, legal_actions as project_legal_actions};
use battle_ai::enemy_model::EnemyModel;
use battle_ai::gamescript_agent::{self, AuthoredSkeletonEntry};
use battle_ai::mcts_agent::{
    MctsAgent, PlanPriorConfig, PlanPriorSource, PolicyMaskPolicy, PolicyPrior, ValueMode,
    ROOT_PLAN_PRIOR_WEIGHT,
};
use battle_ai::opponent_sampler::OpponentSamplerKind;
use battle_ai::team_plan::{plan_prior_slots, PlanPriorHint};
use battle_ai::value_network::{
    PolicyNetClient, StateValueEvaluator, TractPolicyNetClient, TractValueNetClient,
    ValueNetFeatureMode,
};
use battle_ai::perception::belief::prior_bundle::PriorBundle;
use battle_ai::perception::belief::snapshot::{
    build_belief_snapshot, BeliefSnapshotInput, DecisionKind, ObservedVisibility, VersionAnchors,
};
use battle_ai::perception::belief::world_sampler::{
    BeliefWorldConfig, BeliefWorldDomain, DEFAULT_MAX_LINEUP_HYPOTHESES,
};
use battle_ai::perception::belief::world_search::{
    run_belief_worlds_search, run_belief_worlds_search_with_policy_prior,
    BeliefObservationTracker, BeliefPolicyPriorConfig, BeliefSearchConfig,
    BeliefVisibilityPolicy,
};
use battle_ai::rollout_policy::{HeuristicRolloutPolicy, StudentPolicyRolloutPolicy, StudentRolloutStats};
use battle_ai::rule_based_agent::RuleBasedAgent;
use battle_ai::rng::SimpleRng;
use battle_core::abilities::TraitRegistry;
use battle_core::engine::legal_action_generator::LegalActionGenerator;
use battle_core::engine::runtime_skills_for_side;
use battle_core::engine::battle_engine::BattleEngine;
use battle_core::models::battle_action::BattleAction;
use battle_core::models::battle_skill_spec::BattleSkillSpec;
use battle_core::models::battle_state::BattleState;
use boundary_common::snapshot::{build_state_with_registry, SnapBattle};

use crate::ai_bench::{self, PoolConfig};
use crate::convert;
use crate::db::Db;
use crate::human_clone::{HumanCloneAgent, HumanCloneModel};
use crate::manifest;
use crate::recorder::TurnRecorder;
use crate::replay_gate::{state_fingerprint, TracedGame};
use crate::runner::{
    default_type_resolver, game_seed, run_game_traced_paused_faints, SelfPlayAgent,
};

/// 冻结集文件 schema（变更字段形态时升版本）。
pub const SCHEMA_FROZEN: &str = "advisor_frozen/v1";
/// 评估报告 schema。
pub const SCHEMA_EVAL: &str = "advisor_eval/v1";
/// 生成器版本（进报告/冻结集，便于溯源）。
pub const GENERATOR_VERSION: &str = "advisor-eval-v1";

/// 默认 oracle 迭代预算（可 CLI 覆盖；与基线臂同口径只差迭代数）。
pub const DEFAULT_ORACLE_ITERS: u32 = 500;
/// 默认 rollout 截断深度（与 ai_bench 默认 20 同口径）。
pub const DEFAULT_ROLLOUT_TURNS: u32 = 20;
/// 默认基线臂（oracle 之外；`mcts_<N>` 的 N = 种子态迭代预算）。
pub const DEFAULT_ARMS: &str = "rule,mcts_50,mcts_200";
/// top1 同值容差（oracle 同值动作集合判据）。
const TOP1_TIE_EPS: f64 = 1e-12;

// ─────────────────────────── 冻结集数据结构 ───────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScriptPendingSwitch {
    pub id: u64,
    pub side: usize,
    pub choice: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScriptPendingEvolution {
    pub side: usize,
    pub pet_id: String,
    pub choice: Option<usize>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ScriptResolutions {
    #[serde(default)]
    pub pending_switch: Option<ScriptPendingSwitch>,
    #[serde(default)]
    pub pending_evolution: Option<ScriptPendingEvolution>,
}

/// 一步可重放剧本操作（引擎调用 + 输入动作 + 暂停解析 + 前后状态哈希）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScriptOp {
    /// `pre_action` | `turn`
    pub op: String,
    /// `turn` 的动作对（`pre_action` = None）。
    pub actions: Option<[BattleAction; 2]>,
    #[serde(default)]
    pub resolutions: ScriptResolutions,
    /// 调用前状态指纹哈希（16 hex FNV-1a）。
    pub pre_hash: String,
    /// 调用后状态指纹哈希。
    pub post_hash: String,
}

/// 一局源对局的可重放剧本（不依赖 agent 实现；只依赖引擎版本）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FrozenGame {
    pub game_id: String,
    pub game_index: usize,
    pub team0_id: String,
    pub team1_id: String,
    pub agent0_id: String,
    pub agent1_id: String,
    pub winner_idx: usize,
    pub end_reason: String,
    pub total_turns: i32,
    /// 源对局是否用暂停阵亡引擎（auto_switch=false）生成——重放必须使用同一
    /// `FaintHandler` 模式，否则阵亡暂停语义不同（图谱失配）。
    #[serde(default)]
    pub paused_faints: bool,
    pub snap: SnapBattle,
    pub slot_pools: [Vec<Vec<BattleSkillSpec>>; 2],
    pub ops: Vec<ScriptOp>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FrozenLegalAction {
    pub action_id: String,
    pub label: String,
    pub slot: Option<u16>,
    pub is_forced_switch: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FrozenStrata {
    pub kind: String,
    pub turn_bucket: String,
    pub legal_count: usize,
    pub alive_self: usize,
    pub alive_enemy: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FrozenDecision {
    pub id: String,
    pub game_id: String,
    /// 决策点对应的 `FrozenGame.ops` 下标（状态 = 该 op 调用前、解析前）。
    pub op_index: usize,
    /// `action_selection` | `forced_switch`
    pub kind: String,
    pub side: usize,
    pub turn: i32,
    pub state_fingerprint_hash: String,
    pub legal_actions: Vec<FrozenLegalAction>,
    /// `forced_switch` 的被打断回合动作对（MCTS 根节点恢复用）；其它 = None。
    #[serde(default)]
    pub resume_actions: Option<[BattleAction; 2]>,
    pub strata: FrozenStrata,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FrozenMeta {
    pub seed: u32,
    pub source_agent0: String,
    pub source_agent1: String,
    pub games_requested: usize,
    pub games_generated: usize,
    pub games_skipped: usize,
    pub decisions_requested: usize,
    pub decisions_candidates: usize,
    pub decisions_selected: usize,
    pub engine_rev: String,
    pub engine_source_hash: String,
    pub db_hash: String,
    pub rule_hash: String,
    pub pool_config_hash: String,
    pub strata: BTreeMap<String, usize>,
    pub degradations: Vec<String>,
    pub notes: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FrozenBundle {
    pub schema: String,
    pub generator_version: String,
    pub meta: FrozenMeta,
    /// 全局技能池（全部技能按名索引；所有源对局共享，避免逐局重复存储）。
    pub global_pool: BTreeMap<String, BattleSkillSpec>,
    pub source_games: Vec<FrozenGame>,
    pub decisions: Vec<FrozenDecision>,
}

// ─────────────────────────── 评估配置与报告 ───────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ArmSpec {
    pub id: String,
    /// `rule` | `mcts` | `mcts_exploit` | `belief` | `belief_policy` | `policy` | `script_prior`
    pub kind: String,
    /// mcts / belief / belief_policy / policy / script_prior：种子态总迭代预算
    #[serde(default)]
    pub iterations: Option<u32>,
    /// ADR-487 Batch B：`belief` / `belief_policy` 臂世界数 K（1..=32；缺省 3）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub belief_k: Option<u32>,
    /// S2 首片：`script_prior` 臂根层剧本先验权重 W（缺省 = 0.2 / `ROOT_PLAN_PRIOR_WEIGHT`；
    /// 形态 `script_prior_<N>_w<W>` 可显式指定；非该臂省略字段保持旧报告字节兼容）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plan_prior_weight: Option<f64>,
    /// ADR-590：`mcts_exploit` 臂 exploitability 预算 ε（缺省 =
    /// `DEFAULT_BOUNDED_EXPLOIT_BUDGET` / Stage 2 冻结 0.03；形态
    /// `mcts_exploit_<N>[_b<B>]` 可显式指定；非该臂省略字段保持旧报告字节兼容）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exploit_budget: Option<f64>,
}

/// 解析 `script_prior_<N>[_w<W>]` 臂（S2 剧本先验评估臂）。
fn parse_script_prior_arm_token(token: &str, rest: &str) -> Result<ArmSpec> {
    let mut parts = rest.split('_');
    let iters: u32 = parts
        .next()
        .and_then(|s| s.parse().ok())
        .with_context(|| format!("臂 `{token}` 的迭代数非法（期望 script_prior_<N>[_w<W>]）"))?;
    if iters == 0 {
        bail!("臂 `{token}` 的迭代数必须 ≥1");
    }
    let mut weight = None;
    if let Some(wtok) = parts.next() {
        let w: f64 = wtok
            .strip_prefix('w')
            .and_then(|s| s.parse().ok())
            .with_context(|| format!("臂 `{token}` 的权重非法（期望 _w<W>，如 _w0.2）"))?;
        if !w.is_finite() || w < 0.0 {
            bail!("臂 `{token}` 的权重必须在 [0, +∞) 且有限");
        }
        weight = Some(w);
    }
    if parts.next().is_some() {
        bail!("臂 `{token}` 有多余段（期望 script_prior_<N>[_w<W>]）");
    }
    Ok(ArmSpec {
        id: token.to_string(),
        kind: "script_prior".to_string(),
        iterations: Some(iters),
        belief_k: None,
        plan_prior_weight: weight,
        exploit_budget: None,
    })
}

/// 解析 `mcts_exploit_<N>[_b<B>]` 臂（ADR-590 根层有界剥削偏置评估臂）。
fn parse_mcts_exploit_arm_token(token: &str, rest: &str) -> Result<ArmSpec> {
    let mut parts = rest.split('_');
    let iters: u32 = parts
        .next()
        .and_then(|s| s.parse().ok())
        .with_context(|| format!("臂 `{token}` 的迭代数非法（期望 mcts_exploit_<N>[_b<B>]）"))?;
    if iters == 0 {
        bail!("臂 `{token}` 的迭代数必须 ≥1");
    }
    let mut budget = None;
    if let Some(btok) = parts.next() {
        let b: f64 = btok
            .strip_prefix('b')
            .and_then(|s| s.parse().ok())
            .with_context(|| format!("臂 `{token}` 的预算非法（期望 _b<B>，如 _b0.03）"))?;
        if !b.is_finite() || !(0.0..=1.0).contains(&b) {
            bail!("臂 `{token}` 的预算必须在 [0, 1] 且有限");
        }
        budget = Some(b);
    }
    if parts.next().is_some() {
        bail!("臂 `{token}` 有多余段（期望 mcts_exploit_<N>[_b<B>]）");
    }
    Ok(ArmSpec {
        id: token.to_string(),
        kind: "mcts_exploit".to_string(),
        iterations: Some(iters),
        belief_k: None,
        plan_prior_weight: None,
        exploit_budget: budget,
    })
}

/// 解析 `<kind>_<iters>_k<K>` 形态臂（belief / belief_policy 共用，L2-011）。
fn parse_belief_arm_token(token: &str, rest: &str, kind: &str) -> Result<ArmSpec> {
    let mut parts = rest.split('_');
    let iters: u32 = parts
        .next()
        .and_then(|s| s.parse().ok())
        .with_context(|| format!("臂 `{token}` 的迭代数非法（期望 {kind}_<N>_k<K>）"))?;
    if iters == 0 {
        bail!("臂 `{token}` 的迭代数必须 ≥1");
    }
    let ktok = parts
        .next()
        .with_context(|| format!("臂 `{token}` 缺 k<K> 段（期望 {kind}_<N>_k<K>）"))?;
    let k: u32 = ktok
        .strip_prefix('k')
        .and_then(|s| s.parse().ok())
        .with_context(|| format!("臂 `{token}` 的 K 非法（期望 k1..k32）"))?;
    if k == 0 || k > 32 {
        bail!("臂 `{token}` 的 K 必须在 1..=32");
    }
    if parts.next().is_some() {
        bail!("臂 `{token}` 有多余段（期望 {kind}_<N>_k<K>）");
    }
    Ok(ArmSpec {
        id: token.to_string(),
        kind: kind.to_string(),
        iterations: Some(iters),
        belief_k: Some(k),
        plan_prior_weight: None,
        exploit_budget: None,
    })
}

impl ArmSpec {
    pub fn parse_list(spec: &str) -> Result<Vec<ArmSpec>> {
        let mut out = Vec::new();
        for raw in spec.split(',') {
            let token = raw.trim();
            if token.is_empty() {
                continue;
            }
            if token == "rule" {
                out.push(ArmSpec {
                    id: "rule".into(),
                    kind: "rule".into(),
                    iterations: None,
                    belief_k: None,
                    plan_prior_weight: None,
                    exploit_budget: None,
                });
                continue;
            }
            if let Some(rest) = token.strip_prefix("mcts_exploit_") {
                // 形态：mcts_exploit_<iters>[_b<B>]（ADR-590 根层有界剥削偏置臂；
                // 计数派生自冻结集观察者公开观测历史；配对种子 = 同迭代 mcts_<iters>）
                out.push(parse_mcts_exploit_arm_token(token, rest)?);
                continue;
            }
            if let Some(rest) = token.strip_prefix("mcts_") {
                let iters: u32 = rest
                    .parse()
                    .with_context(|| format!("臂 `{token}` 的迭代数非法"))?;
                if iters == 0 {
                    bail!("臂 `{token}` 的迭代数必须 ≥1");
                }
                out.push(ArmSpec {
                    id: format!("mcts_{iters}"),
                    kind: "mcts".into(),
                    iterations: Some(iters),
                    belief_k: None,
                    plan_prior_weight: None,
                    exploit_budget: None,
                });
                continue;
            }
            if let Some(rest) = token.strip_prefix("policy_") {
                // 形态：policy_<iters>（根层 student policy 先验，单变量对照同迭代 mcts_<iters>）
                let iters: u32 = rest
                    .parse()
                    .with_context(|| format!("臂 `{token}` 的迭代数非法（期望 policy_<N>）"))?;
                if iters == 0 {
                    bail!("臂 `{token}` 的迭代数必须 ≥1");
                }
                out.push(ArmSpec {
                    id: token.to_string(),
                    kind: "policy".into(),
                    iterations: Some(iters),
                    belief_k: None,
                    plan_prior_weight: None,
                    exploit_budget: None,
                });
                continue;
            }
            if let Some(rest) = token.strip_prefix("script_prior_") {
                // 形态：script_prior_<iters>[_w<W>]（S2 根层剧本先验，来源=gamescript 骨架）
                out.push(parse_script_prior_arm_token(token, rest)?);
                continue;
            }
            if let Some(rest) = token.strip_prefix("belief_policy_") {
                // 形态：belief_policy_<iters>_k<K>（observed 信念世界 + 根层 policy 先验）
                out.push(parse_belief_arm_token(token, rest, "belief_policy")?);
                continue;
            }
            if let Some(rest) = token.strip_prefix("belief_") {
                // 形态：belief_<iters>_k<K>（如 belief_100_k1 / belief_100_k3）
                out.push(parse_belief_arm_token(token, rest, "belief")?);
                continue;
            }
            bail!("未知基线臂 `{token}`（合法：rule / mcts_<N> / mcts_exploit_<N>[_b<B>] / belief_<N>_k<K> / belief_policy_<N>_k<K> / policy_<N> / script_prior_<N>[_w<W>]，逗号分隔）");
        }
        if out.is_empty() {
            bail!("基线臂列表为空");
        }
        let mut seen = std::collections::HashSet::new();
        for a in &out {
            if !seen.insert(a.id.clone()) {
                bail!("基线臂重复: {}", a.id);
            }
        }
        Ok(out)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OracleConfig {
    pub kind: String,
    pub iterations: u32,
    pub rollout_turns: u32,
    pub rollout_policy: String,
    pub opponent_sampler: String,
    pub frontier_heuristics: bool,
    pub ranking: String,
    /// 独立种子 replicate 数（>1 = 多 seed 搜索按 visits 加权平均 Q 降方差；缺省/旧报告按 1 读）。
    #[serde(default = "default_oracle_replicates")]
    pub replicates: u32,
    /// oracle 种子盐（只影响 oracle 种子派生，不改冻结集/基线臂；缺省 0）。
    #[serde(default)]
    pub seed_salt: u32,
    /// oracle 根层最低访问配额（0 = 关闭/旧 UCB 行为；>0 = 根层每个合法动作先补足
    /// 配额再回 UCB，ADR-505 §18.10 尺子稳定化；缺省/旧报告按 0 读）。
    #[serde(default)]
    pub root_min_visits: u32,
    /// oracle 叶评估价值网（缺省 None = 纯 rollout；Some = 单文件 ONNX 3008 维 omniscient）。
    #[serde(default)]
    pub value_net: Option<String>,
    /// oracle 价值网使用方式（"leaf" = 叶直接估值 | "hybrid" = rollout 截断自举；缺省 None）。
    #[serde(default)]
    pub value_mode: Option<String>,
}

fn default_oracle_replicates() -> u32 {
    1
}

/// oracle 价值网上下文（ADR-505 路线 A 试点）：只挂给 oracle 搜索机体，
/// 基线臂/默认路径不读。Clone = 共享同一评估器（StateValueEvaluator 内部 Arc）。
#[derive(Clone)]
pub struct OracleValueCtx {
    evaluator: StateValueEvaluator,
    mode: ValueMode,
    path_label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ActionValueOut {
    pub action_id: String,
    pub visits: u32,
    pub q: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OracleDecisionOut {
    pub best_action_id: Option<String>,
    pub best_q: Option<f64>,
    pub best_visits: u32,
    pub baseline: Option<f64>,
    pub missing_stats: usize,
    pub actions: Vec<ActionValueOut>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ArmDecisionOut {
    pub pick: Option<String>,
    pub valid: bool,
    pub top1_agree: bool,
    pub regret: Option<f64>,
    pub chosen_q: Option<f64>,
    /// ADR-511 S0-1 前置：根层逐动作统计（action_id + visits + q；mcts/policy 臂
    /// 在 `--arm-root-stats` 开启时 Some；其余臂/关闭时缺省不序列化，旧报告字节兼容）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub root_actions: Option<Vec<ActionValueOut>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DecisionRowOut {
    pub id: String,
    pub game_id: String,
    pub kind: String,
    pub turn: i32,
    pub side: usize,
    pub legal_count: usize,
    pub oracle: OracleDecisionOut,
    pub arms: BTreeMap<String, ArmDecisionOut>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RateOut {
    pub hits: usize,
    pub total: usize,
    pub rate: Option<f64>,
    pub wilson_lo: Option<f64>,
    pub wilson_hi: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RegretOut {
    pub n: usize,
    pub mean: Option<f64>,
    pub p50: Option<f64>,
    pub p90: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ArmMetricOut {
    pub decisions: usize,
    pub invalid_picks: usize,
    pub top1: RateOut,
    pub regret: RegretOut,
    pub regret_unavailable: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ArmReportOut {
    pub id: String,
    pub kind: String,
    pub iterations: Option<u32>,
    /// ADR-487 Batch B：belief 臂世界数 K（非 belief 臂缺省不序列化，保持旧报告字节兼容）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub belief_k: Option<u32>,
    /// S2 首片：script_prior 臂声明的根层剧本先验权重（非该臂省略，旧报告字节兼容）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plan_prior_weight: Option<f64>,
    /// ADR-590：mcts_exploit 臂声明的 exploitability 预算 ε（非该臂省略，旧报告字节兼容）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exploit_budget: Option<f64>,
    pub overall: ArmMetricOut,
    pub by_kind: BTreeMap<String, ArmMetricOut>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EvalManifestOut {
    pub seed: u32,
    pub source_games: usize,
    pub decisions: usize,
    /// ADR-511 S0-1 前置：臂行根层统计导出开关（旧报告缺省 false）。
    #[serde(default)]
    pub arm_root_stats: bool,
    pub frozen_hash: String,
    pub engine_rev: String,
    pub engine_source_hash: String,
    pub db_hash: String,
    pub rule_hash: String,
    pub pool_config_hash: String,
    pub oracle_config: OracleConfig,
    pub arms: Vec<ArmSpec>,
    pub threads: usize,
    /// ADR-487 Batch B 复验：belief 臂注入的 `prior_bundle` 版本锚
    /// （`<schema_version>@<fnv1a64>`，如 `prior_bundle/v1@…` / `prior_bundle/v2@…`）；
    /// 未注入时省略（旧报告字段向后兼容）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub belief_prior: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EvalReport {
    pub schema: String,
    pub generator_version: String,
    pub manifest: EvalManifestOut,
    pub frozen: Value,
    pub oracle: Value,
    pub arms: Vec<ArmReportOut>,
    pub degradations: Vec<String>,
    pub notes: Vec<String>,
    pub rows: Vec<DecisionRowOut>,
}

pub struct EvalRunOutput {
    pub bundle: FrozenBundle,
    pub report: EvalReport,
    pub frozen_json: String,
    pub report_json: String,
    pub markdown: String,
}

// ─────────────────────────── 小工具 ───────────────────────────

fn fnv_hex(bytes: &[u8]) -> String {
    format!("{:016x}", manifest::fnv1a64(bytes))
}

fn fp_hash(state: &BattleState) -> String {
    fnv_hex(state_fingerprint(state).as_bytes())
}

fn turn_bucket(turn: i32) -> &'static str {
    if turn <= 2 {
        "opening"
    } else if turn <= 7 {
        "mid"
    } else {
        "late"
    }
}

fn alive_count(state: &BattleState, side: usize) -> usize {
    state
        .sides
        .get(side)
        .map(|s| {
            s.pets
                .iter()
                .filter(|p| !p.fainted && !p.is_off_field)
                .count()
        })
        .unwrap_or(0)
}

/// Wilson 95% 置信区间（`(rate, lo, hi)`；total=0 全 None）。供本模块与 `hidden_pool` 共用单点实现。
pub(crate) fn wilson_ci(hits: usize, total: usize) -> (Option<f64>, Option<f64>, Option<f64>) {
    if total == 0 {
        return (None, None, None);
    }
    let n = total as f64;
    let p = hits as f64 / n;
    let z = 1.959963984540054_f64;
    let z2 = z * z;
    let denom = 1.0 + z2 / n;
    let center = (p + z2 / (2.0 * n)) / denom;
    let half = (p * (1.0 - p) / n + z2 / (4.0 * n * n)).sqrt() * z / denom;
    (
        Some(p),
        Some((center - half).max(0.0)),
        Some((center + half).min(1.0)),
    )
}

fn percentile(sorted: &[f64], p: f64) -> Option<f64> {
    if sorted.is_empty() {
        return None;
    }
    let idx = ((sorted.len() - 1) as f64 * p).round() as usize;
    sorted.get(idx).copied()
}

// ─────────────────────────── 剧本重放与决策点采集 ───────────────────────────

fn script_resolutions_from(op: &crate::replay_gate::TracedOp) -> ScriptResolutions {
    ScriptResolutions {
        pending_switch: op.resolutions.pending_switch.as_ref().map(|p| ScriptPendingSwitch {
            id: p.id,
            side: p.side_idx,
            choice: p.choice,
        }),
        pending_evolution: op
            .resolutions
            .pending_evolution
            .as_ref()
            .map(|p| ScriptPendingEvolution {
                side: p.side_idx,
                pet_id: p.pet_id.clone(),
                choice: p.choice,
            }),
    }
}

fn frozen_game_from_traced(
    game_index: usize,
    team0_id: &str,
    team1_id: &str,
    agent0_id: &str,
    agent1_id: &str,
    outcome: &crate::runner::GameOutcome,
    traced: &TracedGame,
) -> FrozenGame {
    let ops: Vec<ScriptOp> = traced
        .ops
        .iter()
        .map(|op| ScriptOp {
            op: op.frame.op.clone(),
            actions: op.actions.clone(),
            resolutions: script_resolutions_from(op),
            pre_hash: fnv_hex(op.frame.pre.as_bytes()),
            post_hash: fnv_hex(op.frame.post.as_bytes()),
        })
        .collect();
    FrozenGame {
        game_id: format!("g{game_index:03}"),
        game_index,
        team0_id: team0_id.to_string(),
        team1_id: team1_id.to_string(),
        agent0_id: agent0_id.to_string(),
        agent1_id: agent1_id.to_string(),
        winner_idx: outcome.winner_idx,
        end_reason: outcome.end_reason.clone(),
        total_turns: outcome.total_turns,
        paused_faints: true,
        snap: traced.snap.clone(),
        slot_pools: [
            traced.teams.0.slot_pools.clone(),
            traced.teams.1.slot_pools.clone(),
        ],
        ops,
    }
}

fn apply_script_resolutions(
    state: &mut BattleState,
    resolutions: &ScriptResolutions,
    frame: usize,
) -> Result<(), String> {
    if let Some(expected) = &resolutions.pending_switch {
        let request = state
            .pending_switch
            .as_mut()
            .ok_or_else(|| format!("帧 {frame}: 期望 pending_switch，实际无请求"))?;
        if request.id != expected.id || request.side_idx != expected.side {
            return Err(format!(
                "帧 {frame}: pending_switch 不匹配（期望 id={} side={}，实际 id={} side={}）",
                expected.id, expected.side, request.id, request.side_idx
            ));
        }
        request.choice = expected.choice;
    }
    if let Some(expected) = &resolutions.pending_evolution {
        let request = state
            .pending_evolution_direction
            .as_mut()
            .ok_or_else(|| format!("帧 {frame}: 期望 pending_evolution，实际无请求"))?;
        if request.side_idx != expected.side || request.pet_id != expected.pet_id {
            return Err(format!(
                "帧 {frame}: pending_evolution 不匹配（期望 side={} pet={}，实际 side={} pet={}）",
                expected.side, expected.pet_id, request.side_idx, request.pet_id
            ));
        }
        request.choice = expected.choice;
    }
    Ok(())
}

fn recipe_engine(paused_faints: bool) -> BattleEngine {
    if paused_faints {
        crate::runner::engine_with_paused_faints()
    } else {
        BattleEngine::new(None, None, default_type_resolver)
    }
}

fn build_recipe_state(
    game: &FrozenGame,
    global_pool: &BTreeMap<String, BattleSkillSpec>,
) -> BattleState {
    let registry = TraitRegistry::default_registry();
    let mut state = build_state_with_registry(&game.snap, &registry);
    for (side_idx, pools) in [(0usize, &game.slot_pools[0]), (1usize, &game.slot_pools[1])] {
        for (slot, pool) in pools.iter().enumerate() {
            if let Some(pet) = state.sides.get(side_idx).and_then(|s| s.pets.get(slot)) {
                state.skill_pools.insert(pet.spec.id.clone(), pool.clone());
            }
        }
    }
    for (name, spec) in global_pool {
        state.global_skill_pool.insert(name.clone(), spec.clone());
    }
    state
}

/// 一次重放访问到的决策点视图。
pub struct DecisionVisit<'a> {
    pub op_index: usize,
    pub kind: &'static str,
    pub side: usize,
    pub state: &'a BattleState,
    pub resume_actions: Option<[BattleAction; 2]>,
    pub turn: i32,
    /// ADR-487 Batch B：该决策点观察者（side）的观测可见性（协议名单物种 + 在场形态 +
    /// 施放史有序技能槽 + 对手动作类型；不含隐藏真值）。
    pub visibility: ObservedVisibility,
    /// ADR-487 Batch B：观察者侧的对手倾向模型（公开动作类型观测累积）。
    pub enemy_model: EnemyModel,
}

/// 纯引擎重放一局源对局剧本，按顺序访问所有可评估决策点。
///
/// 与 `replay_gate` 同一恢复语义；每步校验 `pre_hash` / `post_hash`
/// （引擎或剧本失配时返回 Err，不静默跳过）。
pub fn replay_frozen_game<F>(
    game: &FrozenGame,
    global_pool: &BTreeMap<String, BattleSkillSpec>,
    mut on_decision: F,
) -> Result<(), String>
where
    F: FnMut(&DecisionVisit<'_>) -> Result<(), String>,
{
    let mut state = build_recipe_state(game, global_pool);
    let engine = recipe_engine(game.paused_faints);
    let mut awaiting_action_selection = false;
    // ADR-487 Batch B：双观察者公开观测跟踪器（side 0 / side 1 各自视角）。
    let mut observers = [
        BeliefObservationTracker::new(BeliefVisibilityPolicy::ProtocolRoster),
        BeliefObservationTracker::new(BeliefVisibilityPolicy::ProtocolRoster),
    ];

    for (idx, op) in game.ops.iter().enumerate() {
        // 阵亡补位（action 决策点）：状态停在 pending_switch.choice == None，
        // 当前 op 的 resolutions 将写入选择并恢复被打断的回合。
        if let Some(req) = state.pending_switch.as_ref().filter(|r| r.choice.is_none()) {
            let resume_pair = op
                .resolutions
                .pending_switch
                .as_ref()
                .filter(|p| p.side == req.side_idx && p.choice.is_some())
                .and(op.actions.clone());
            if !req.alive_indices.is_empty() {
                if let Some(pair) = resume_pair {
                    let side = req.side_idx;
                    if side < 2 {
                        observers[side].observe_state(&state, side);
                    }
                    let visibility = observers[side.min(1)].visibility();
                    let enemy_model = observers[side.min(1)].enemy_model().clone();
                    let visit = DecisionVisit {
                        op_index: idx,
                        kind: "forced_switch",
                        side,
                        state: &state,
                        resume_actions: Some(pair),
                        turn: state.turn,
                        visibility,
                        enemy_model,
                    };
                    on_decision(&visit)?;
                }
            }
        }

        apply_script_resolutions(&mut state, &op.resolutions, idx)?;

        let pre = fp_hash(&state);
        if pre != op.pre_hash {
            return Err(format!(
                "{} 帧 {idx}: pre 指纹失配（存储 {} / 重放 {}）",
                game.game_id, op.pre_hash, pre
            ));
        }

        // 回合动作选择决策点：pre_action 完成后、首个 turn 调用前（尚无 pending_switch）。
        if op.op == "turn"
            && awaiting_action_selection
            && state.pending_switch.is_none()
            && state.winner.is_none()
        {
            awaiting_action_selection = false;
            for side in [0usize, 1usize] {
                observers[side].observe_state(&state, side);
                let visibility = observers[side].visibility();
                let enemy_model = observers[side].enemy_model().clone();
                let visit = DecisionVisit {
                    op_index: idx,
                    kind: "action_selection",
                    side,
                    state: &state,
                    resume_actions: None,
                    turn: state.turn,
                    visibility,
                    enemy_model,
                };
                on_decision(&visit)?;
            }
        }

        match &op.actions {
            None => {
                let ended = engine.execute_pre_action(&mut state);
                if !ended {
                    awaiting_action_selection = true;
                }
            }
            Some([a0, a1]) => {
                // ADR-487 Batch B：公开施放/动作类型观测（执行前；暂停恢复帧动作对重复，
                // 不重复记对手动作类型）。
                let resume_frame = op.resolutions.pending_switch.is_some()
                    || op.resolutions.pending_evolution.is_some();
                for (actor_side, action) in [(0usize, a0), (1usize, a1)] {
                    let observer = 1 - actor_side;
                    if !resume_frame {
                        observers[observer].observe_opponent_action(action);
                    }
                    if let BattleAction::UseSkill { skill_index, .. } = action {
                        let acting_slot = state
                            .sides
                            .get(actor_side)
                            .map(|s| s.current_idx)
                            .unwrap_or(0);
                        // 仅携带面原槽位、非变形技的施放才 pin 进携带技能面（CORR-BATTLE-093）。
                        if let Some(face) = battle_ai::perception::belief::world_sampler::
                            observed_cast_face_index(&state, actor_side, acting_slot, *skill_index)
                        {
                            if let Some(name) = runtime_skills_for_side(&state, actor_side)
                                .get(*skill_index)
                                .map(|s| s.name.clone())
                            {
                                observers[observer].observe_cast(acting_slot, face, &name);
                            }
                        }
                    }
                }
                engine.execute_turn(&mut state, a0.clone(), a1.clone());
            }
        }

        let post = fp_hash(&state);
        if post != op.post_hash {
            return Err(format!(
                "{} 帧 {idx}: post 指纹失配（存储 {} / 重放 {}）",
                game.game_id, op.post_hash, post
            ));
        }
    }
    Ok(())
}

#[derive(Debug, Clone)]
struct Candidate {
    game_id: String,
    game_index: usize,
    op_index: usize,
    kind: String,
    side: usize,
    turn: i32,
    state_fingerprint_hash: String,
    legal_actions: Vec<FrozenLegalAction>,
    resume_actions: Option<[BattleAction; 2]>,
    strata: FrozenStrata,
}

fn candidate_from_visit(game: &FrozenGame, visit: &DecisionVisit<'_>) -> Option<Candidate> {
    let projected = project_legal_actions(visit.state, visit.side);
    if projected.is_empty() {
        return None;
    }
    let legal_actions: Vec<FrozenLegalAction> = projected
        .iter()
        .map(|a| FrozenLegalAction {
            action_id: a.action_id.clone(),
            label: a.label.clone(),
            slot: a.slot,
            is_forced_switch: a.is_forced_switch,
        })
        .collect();
    let bucket = turn_bucket(visit.turn).to_string();
    let strata = FrozenStrata {
        kind: visit.kind.to_string(),
        turn_bucket: bucket,
        legal_count: legal_actions.len(),
        alive_self: alive_count(visit.state, visit.side),
        alive_enemy: alive_count(visit.state, 1 - visit.side),
    };
    Some(Candidate {
        game_id: game.game_id.clone(),
        game_index: game.game_index,
        op_index: visit.op_index,
        kind: visit.kind.to_string(),
        side: visit.side,
        turn: visit.turn,
        state_fingerprint_hash: fp_hash(visit.state),
        legal_actions,
        resume_actions: visit.resume_actions.clone(),
        strata,
    })
}

fn stratum_key(c: &Candidate) -> String {
    format!("{}/{}", c.kind, c.strata.turn_bucket)
}

/// 确定性分层选取：按「决策类型 × 回合段」占比做跨对局轮转（同层内按 game 轮转），
/// 不依赖 HashMap 迭代序。
fn select_candidates(candidates: Vec<Candidate>, target: usize) -> Vec<Candidate> {
    if target == 0 || candidates.is_empty() {
        return Vec::new();
    }
    if target >= candidates.len() {
        let mut all = candidates;
        sort_candidates(&mut all);
        return all;
    }
    let mut by_stratum: BTreeMap<String, Vec<Candidate>> = BTreeMap::new();
    for c in candidates {
        by_stratum.entry(stratum_key(&c)).or_default().push(c);
    }
    let mut queues: BTreeMap<String, VecDeque<Candidate>> = BTreeMap::new();
    let mut counts: BTreeMap<String, usize> = BTreeMap::new();
    for (key, mut list) in by_stratum {
        sort_candidates(&mut list);
        // 按 game 分组后轮转交织，避免单局占满一层。
        let mut by_game: BTreeMap<usize, VecDeque<Candidate>> = BTreeMap::new();
        for c in list {
            by_game.entry(c.game_index).or_default().push_back(c);
        }
        let mut queue = VecDeque::new();
        loop {
            let mut any = false;
            for q in by_game.values_mut() {
                if let Some(c) = q.pop_front() {
                    queue.push_back(c);
                    any = true;
                }
            }
            if !any {
                break;
            }
        }
        counts.insert(key.clone(), queue.len());
        queues.insert(key, queue);
    }

    let mut selected: Vec<Candidate> = Vec::with_capacity(target);
    let mut picked: BTreeMap<String, usize> = BTreeMap::new();
    while selected.len() < target {
        let mut best_key: Option<String> = None;
        for (key, queue) in queues.iter() {
            if queue.is_empty() {
                continue;
            }
            let count = *counts.get(key).unwrap_or(&1);
            let picked_n = *picked.get(key).unwrap_or(&0);
            match &best_key {
                None => best_key = Some(key.clone()),
                Some(bk) => {
                    let b_count = *counts.get(bk).unwrap_or(&1);
                    let b_picked = *picked.get(bk).unwrap_or(&0);
                    // 选 picked/count 最小者（交叉相乘避免浮点）；并列取 key 字典序小者。
                    let lhs = picked_n * b_count;
                    let rhs = b_picked * count;
                    if lhs < rhs || (lhs == rhs && key < bk) {
                        best_key = Some(key.clone());
                    }
                }
            }
        }
        let Some(key) = best_key else {
            break;
        };
        if let Some(c) = queues.get_mut(&key).and_then(|q| q.pop_front()) {
            selected.push(c);
            *picked.entry(key).or_insert(0) += 1;
        } else {
            break;
        }
    }
    sort_candidates(&mut selected);
    selected
}

fn sort_candidates(list: &mut [Candidate]) {
    list.sort_by(|a, b| {
        (a.game_index, a.op_index, kind_rank(&a.kind), a.side).cmp(&(
            b.game_index,
            b.op_index,
            kind_rank(&b.kind),
            b.side,
        ))
    });
}

fn kind_rank(kind: &str) -> u8 {
    match kind {
        "action_selection" => 0,
        "forced_switch" => 1,
        _ => 2,
    }
}

// ─────────────────────────── 冻结集构建 ───────────────────────────

fn lookup_agent<'a>(
    pool: &'a PoolConfig,
    requested: Option<&str>,
    prefer_self: bool,
) -> Result<&'a ai_bench::AgentDef> {
    if let Some(id) = requested {
        return pool
            .self_agents
            .iter()
            .chain(pool.opponents.iter())
            .find(|a| a.id == id)
            .ok_or_else(|| anyhow!("池配置里找不到源对局 agent: {id}"));
    }
    let first_pool = if prefer_self {
        &pool.self_agents
    } else {
        &pool.opponents
    };
    if let Some(a) = first_pool.iter().find(|a| a.kind == "rule_based") {
        return Ok(a);
    }
    if let Some(a) = pool
        .self_agents
        .iter()
        .chain(pool.opponents.iter())
        .find(|a| a.kind == "rule_based")
    {
        return Ok(a);
    }
    first_pool
        .first()
        .ok_or_else(|| anyhow!("池配置没有可用 agent（self/opponents 均为空）"))
}

/// 构建冻结集源对局 agent：`human_clone` 由本函数按 def.model 加载模型（隐藏池编排器
/// 之外的最小支持，Stage 1 探矿用）；其余 kind 仍委托 `ai_bench::build_agent`，行为不变。
fn build_source_agent(
    def: &ai_bench::AgentDef,
    cfg: &PoolConfig,
    all: &HashMap<String, ai_bench::AgentDef>,
) -> Result<SelfPlayAgent> {
    if def.kind == "human_clone" {
        let model_path = def
            .model
            .as_deref()
            .ok_or_else(|| anyhow!("human_clone 源对局 {} 缺 model", def.id))?;
        let path = ai_bench::resolve_input(Path::new(model_path));
        let model = HumanCloneModel::load_path(&path)
            .with_context(|| format!("源对局 human_clone 模型加载失败: {}", path.display()))?;
        return Ok(SelfPlayAgent::HumanClone(Box::new(HumanCloneAgent::new(
            Arc::new(model),
            None,
        ))));
    }
    ai_bench::build_agent(def, cfg, all, 0)
}

/// 生成冻结集（Batch A）：确定性自对弈 → 剧本 → 决策点候选 → 分层冻结。
#[allow(clippy::too_many_arguments)]
pub fn build_frozen_bundle(
    cfg: &PoolConfig,
    config_bytes: &[u8],
    db: &Db,
    db_path: &Path,
    games_requested: usize,
    decisions_requested: usize,
    seed: u32,
    source_agent0: Option<&str>,
    source_agent1: Option<&str>,
) -> Result<FrozenBundle> {
    if games_requested == 0 {
        bail!("games_requested 必须 ≥1");
    }
    let global_pool: HashMap<String, BattleSkillSpec> = db
        .all_skills()
        .context("读取种子库技能表失败")?
        .iter()
        .map(|r| (r.name.clone(), convert::skill_row_to_spec(r)))
        .collect();
    if global_pool.is_empty() {
        bail!("种子库技能表为空");
    }
    let built_teams: Vec<ai_bench::BuiltTeam> = cfg
        .teams
        .iter()
        .map(|t| ai_bench::build_team(t, db))
        .collect::<Result<_>>()?;
    if built_teams.is_empty() {
        bail!("池配置 teams 为空");
    }
    let all_agents: HashMap<String, ai_bench::AgentDef> = cfg
        .self_agents
        .iter()
        .chain(cfg.opponents.iter())
        .map(|a| (a.id.clone(), a.clone()))
        .collect();

    let def0 = lookup_agent(cfg, source_agent0, true)?.clone();
    let def1 = lookup_agent(cfg, source_agent1, false)?.clone();

    let mut degradations: Vec<String> = Vec::new();
    for t in &built_teams {
        for d in &t.degradations {
            degradations.push(format!("team {}: {}", t.id, d));
        }
    }
    let mut source_games: Vec<FrozenGame> = Vec::new();
    let mut all_candidates: Vec<Candidate> = Vec::new();
    let mut games_skipped = 0usize;
    let n_teams = built_teams.len();

    let global_pool_btree: BTreeMap<String, BattleSkillSpec> = global_pool
        .iter()
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();
    for gi in 0..games_requested {
        let t0_idx = gi % n_teams;
        let t1_idx = if n_teams == 1 {
            0
        } else {
            (t0_idx + 1 + (gi / n_teams) % (n_teams - 1)) % n_teams
        };
        let team0 = &built_teams[t0_idx];
        let team1 = &built_teams[t1_idx];
        let gseed = game_seed(seed, gi as u64);
        let mut agent0 = build_source_agent(&def0, cfg, &all_agents)
            .with_context(|| format!("源对局 agent0 构建失败（{}）", def0.id))?;
        let mut agent1 = build_source_agent(&def1, cfg, &all_agents)
            .with_context(|| format!("源对局 agent1 构建失败（{}）", def1.id))?;
        agent0.set_seed(gseed as u64);
        agent1.set_seed((gseed as u64) ^ 0x9E37_79B9_7F4A_7C15);
        let run = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let mut rng = SimpleRng::from_seed(gseed);
            let mut rec = TurnRecorder::benchmark();
            run_game_traced_paused_faints(
                gi,
                &team0.sourced,
                &team1.sourced,
                &global_pool,
                &mut rng,
                &mut rec,
                &mut agent0,
                &mut agent1,
            )
        }));
        let (outcome, traced) = match run {
            Ok((outcome, traced)) => (outcome, traced),
            Err(_) => {
                games_skipped += 1;
                degradations.push(format!("game {gi}: 引擎 panic，整局跳过"));
                continue;
            }
        };
        if outcome.end_reason == "engine_error" {
            games_skipped += 1;
            degradations.push(format!("game {gi}: engine_error 整局跳过"));
            continue;
        }
        let game = frozen_game_from_traced(
            gi,
            &team0.id,
            &team1.id,
            &def0.id,
            &def1.id,
            &outcome,
            &traced,
        );

        // 只在该局重放校验通过时才接收其决策点候选（避免半局污染冻结集）。
        let mut game_candidates: Vec<Candidate> = Vec::new();
        let replay_result = replay_frozen_game(&game, &global_pool_btree, |visit| {
            if let Some(c) = candidate_from_visit(&game, visit) {
                game_candidates.push(c);
            }
            Ok(())
        });
        match replay_result {
            Ok(()) => {
                all_candidates.extend(game_candidates);
                source_games.push(game);
            }
            Err(e) => {
                games_skipped += 1;
                degradations.push(format!("game {gi}: 剧本重放校验失败，整局跳过（{e}）"));
            }
        }
    }

    let candidates_total = all_candidates.len();
    let selected = select_candidates(all_candidates, decisions_requested);
    let mut decisions: Vec<FrozenDecision> = Vec::with_capacity(selected.len());
    let mut strata_counts: BTreeMap<String, usize> = BTreeMap::new();
    for (i, c) in selected.into_iter().enumerate() {
        *strata_counts.entry(stratum_key(&c)).or_insert(0) += 1;
        decisions.push(FrozenDecision {
            id: format!("d{:04}", i + 1),
            game_id: c.game_id,
            op_index: c.op_index,
            kind: c.kind,
            side: c.side,
            turn: c.turn,
            state_fingerprint_hash: c.state_fingerprint_hash,
            legal_actions: c.legal_actions,
            resume_actions: c.resume_actions,
            strata: c.strata,
        });
    }

    let mut notes = vec![
        "冻结集 v1 源对局 = 确定性自对弈（rule_based 默认），全知状态口径；隐藏信息/观测口径留给 ADR-487 与 Batch B".to_string(),
        "oracle v1 = 版本化高预算同引擎强搜索代理（非绝对真值）；小残局精确求解器尚未接入（见 degradations）".to_string(),
        "决策点坐标沿用 ADR-477 D2：ActionSelection（pre_action 后首个 turn 前）/ ForcedSwitch（pending_switch.choice=None）".to_string(),
        "forced_switch 冻结 v1 覆盖回合内阵亡暂停（turn resume）；pre_action 暂停（回合开始特性致死）与 needs_skill_reselection 重搜决策点不在 v1 决策点集合内（后续增量）".to_string(),
    ];
    let mut degradations = degradations;
    degradations.push(
        "oracle_exact_endgame_solver: not_implemented_in_v1（当前一律用版本化强搜索代理；残局精确求解列为后续增量）"
            .to_string(),
    );
    degradations.push(
        "regret_at_k: not_implemented_in_v1（当前仅 top1_agree / mean_regret / p50 / p90；regret@k 列为后续增量）"
            .to_string(),
    );
    if games_skipped > 0 {
        notes.push(format!("源对局跳过 {games_skipped} 局（见 degradations）"));
    }

    let meta = FrozenMeta {
        seed,
        source_agent0: def0.id.clone(),
        source_agent1: def1.id.clone(),
        games_requested,
        games_generated: source_games.len(),
        games_skipped,
        decisions_requested,
        decisions_candidates: candidates_total,
        decisions_selected: decisions.len(),
        engine_rev: manifest::git_rev(),
        engine_source_hash: manifest::engine_source_hash().unwrap_or_else(|| "unknown".into()),
        db_hash: manifest::hash_file(db_path).unwrap_or_else(|_| "unreadable".into()),
        rule_hash: db.rule_hash(),
        pool_config_hash: fnv_hex(config_bytes),
        strata: strata_counts,
        degradations,
        notes,
    };

    Ok(FrozenBundle {
        schema: SCHEMA_FROZEN.to_string(),
        generator_version: GENERATOR_VERSION.to_string(),
        meta,
        global_pool: global_pool_btree,
        source_games,
        decisions,
    })
}

// ─────────────────────────── oracle / 基线评估 ───────────────────────────

#[derive(Debug, Clone)]
struct SelectedState {
    decision: FrozenDecision,
    state: BattleState,
    /// 该决策点所属队伍 id（`script_prior` 臂按队伍绑定的 gamescript 骨架取先验）。
    team_id: String,
    resume_actions: Option<(BattleAction, BattleAction)>,
    /// ADR-487 Batch B：该决策点观察者的观测可见性（重放前缀累积；belief 臂输入）。
    visibility: ObservedVisibility,
    /// ADR-487 Batch B：观察者侧对手倾向模型（重放前缀公开动作类型）。
    enemy_model: EnemyModel,
}

/// 根层学生策略先验评估上下文（ADR-242 通道复用于 ADR-486 冻结集单变量实验）。
///
/// 仅进 L1 搜索根层软先验（`PolicyPrior`）；不改价值层（叶/格子 value net）与
/// 博弈层（Nash/支付矩阵）。玩家侧必须用 `Observed` 特征口径 + 重放可见性曝光快照。
pub struct PolicyEvalCtx {
    pub client: std::sync::Arc<dyn PolicyNetClient + Send + Sync>,
    pub pruner: ActionPruner,
    /// 候选掩码语义（sidecar `mask_policy` 单源；`AllLegal` 时忽略 `pruner`）。
    pub mask_policy: PolicyMaskPolicy,
    /// PUCT 先验权重 w（ADR-511 S0；旧 `prior_visits_k` 虚拟访问语义已废止）。
    pub prior_weight: f64,
    pub features_mode: ValueNetFeatureMode,
    /// ADR-511 S0-2：policy 臂己方 rollout 策略（heuristic = 旧行为；student = 同学生 policy）。
    pub rollout_mode: PolicyRolloutMode,
    /// S0-2 student rollout 显式降级统计（heuristic 时不消费）。
    pub rollout_stats: std::sync::Arc<StudentRolloutStats>,
}

/// ADR-511 S0-2：policy 臂己方 rollout 策略开关。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PolicyRolloutMode {
    Heuristic,
    Student,
}

impl PolicyRolloutMode {
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "heuristic" => Some(Self::Heuristic),
            "student" => Some(Self::Student),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Heuristic => "heuristic",
            Self::Student => "student",
        }
    }
}

/// 从重放的 `ObservedVisibility` 构造 `encode_observed` 同构曝光快照。
///
/// 实现已移至非门控单点 [`crate::observed_reveals::reveals_from_visibility`]；
/// 此处保留同路径 re-export 兼容既有调用方。
pub use crate::observed_reveals::reveals_from_visibility;

/// ADR-487 Batch B：冻结集 `belief` 臂评估上下文（合法域 + 可选先验 + 版本锚）。
pub struct BeliefEvalCtx {
    pub domain: std::sync::Arc<BeliefWorldDomain>,
    pub prior: Option<std::sync::Arc<PriorBundle>>,
    pub anchors: VersionAnchors,
}

/// S2 首片：`script_prior` 臂评估上下文（队伍绑定 gamescript 骨架 + 协议 id→技能名映射）。
///
/// 队伍未配置 `script_skeleton` 时不插入映射（该队决策点回退无先验并计数，不静默）；
/// 已配置但加载失败在构建期显式报错（配置错误不降级）。
pub struct ScriptPriorCtx {
    pub team_scripts: HashMap<String, AuthoredSkeletonEntry>,
    pub skill_names: HashMap<u64, String>,
    /// 缺省权重（arm token 未声明 `_w<W>` 时使用；CLI `--script-prior-weight`，缺省 0.2）。
    pub default_weight: f64,
    /// 加载期显式提示（队卡适配 warnings / 技能映射不可用等；进报告 notes/degradations）。
    pub warnings: Vec<String>,
}

impl ScriptPriorCtx {
    /// 从池配置构建：解析每队 `script_skeleton` 引用（authored / mined / 队卡路径）。
    pub fn from_pool(pool: &PoolConfig, default_weight: f64) -> Result<Self> {
        if !default_weight.is_finite() || default_weight < 0.0 {
            bail!("script_prior 缺省权重必须在 [0, +∞) 且有限（实际 {default_weight}）");
        }
        let mut team_scripts = HashMap::new();
        let mut warnings = Vec::new();
        let mut skill_names = HashMap::new();
        let any_script = pool.teams.iter().any(|t| t.script_skeleton.is_some());
        if !any_script {
            return Ok(Self {
                team_scripts,
                skill_names,
                default_weight,
                warnings,
            });
        }
        let skills_path = ai_bench::resolve_input(Path::new("assets/seed_data/skills.json"));
        match std::fs::read(&skills_path) {
            Ok(bytes) => match gamescript_agent::skill_name_map_from_json(&bytes) {
                Ok(map) => skill_names = map,
                Err(e) => warnings.push(format!("script_prior_skill_map_invalid: {e}")),
            },
            Err(e) => warnings.push(format!(
                "script_prior_skill_map_unavailable: {}: {e}",
                skills_path.display()
            )),
        }
        let authored_path = ai_bench::resolve_input(Path::new(
            "assets/seed_data/gamescript_authored_v1.json",
        ));
        let library_path =
            ai_bench::resolve_input(Path::new("assets/seed_data/gamescript_library.json"));
        let vocab_path =
            ai_bench::resolve_input(Path::new("assets/seed_data/gamescript_goal_vocab.json"));
        for team in &pool.teams {
            let Some(raw_ref) = team.script_skeleton.as_deref() else {
                continue;
            };
            let spec = raw_ref.trim();
            let skeleton = if let Some(path_raw) = spec.strip_prefix("card:") {
                let path = ai_bench::resolve_input(Path::new(path_raw));
                load_team_card_skeleton(&path, &vocab_path, &mut warnings)
                    .with_context(|| format!("队伍 {} 剧本队卡加载失败（{spec}）", team.id))?
            } else if spec.ends_with(".json") {
                let path = ai_bench::resolve_input(Path::new(spec));
                load_team_card_skeleton(&path, &vocab_path, &mut warnings)
                    .with_context(|| format!("队伍 {} 剧本队卡加载失败（{spec}）", team.id))?
            } else if let Some(id) = spec.strip_prefix("mined:") {
                load_mined_skeleton_for_eval(&library_path, id, &team.id, &mut warnings)?
            } else if gamescript_agent::parse_mined_skeleton_id(spec).is_some() {
                load_mined_skeleton_for_eval(&library_path, spec, &team.id, &mut warnings)?
            } else if let Some(id) = spec.strip_prefix("authored:") {
                gamescript_agent::load_authored_skeleton(&authored_path, id)
                    .map_err(anyhow::Error::msg)
                    .with_context(|| format!("队伍 {} authored 骨架加载失败（{id}）", team.id))?
            } else {
                gamescript_agent::load_authored_skeleton(&authored_path, spec)
                    .map_err(anyhow::Error::msg)
                    .with_context(|| format!("队伍 {} authored 骨架加载失败（{spec}）", team.id))?
            };
            team_scripts.insert(team.id.clone(), skeleton);
        }
        Ok(Self {
            team_scripts,
            skill_names,
            default_weight,
            warnings,
        })
    }
}

fn load_mined_skeleton_for_eval(
    library_path: &Path,
    id: &str,
    team_id: &str,
    warnings: &mut Vec<String>,
) -> Result<AuthoredSkeletonEntry> {
    let conv = gamescript_agent::load_mined_skeleton(library_path, id)
        .map_err(anyhow::Error::msg)
        .with_context(|| format!("队伍 {team_id} mined 骨架加载失败（{id}）"))?;
    for w in conv.warnings {
        warnings.push(format!("team {team_id}: {w}"));
    }
    Ok(conv.skeleton)
}

fn load_team_card_skeleton(
    card_path: &Path,
    vocab_path: &Path,
    warnings: &mut Vec<String>,
) -> Result<AuthoredSkeletonEntry> {
    let bytes = std::fs::read(card_path)
        .with_context(|| format!("读取队卡失败: {}", card_path.display()))?;
    let card: gamescript_agent::TeamCardFile = serde_json::from_slice(&bytes)
        .with_context(|| format!("队卡 JSON 解析失败: {}", card_path.display()))?;
    let vocab_bytes = std::fs::read(vocab_path)
        .with_context(|| format!("读取词表失败: {}", vocab_path.display()))?;
    let vocab: battle_core::gamescript::GoalVocabFile = serde_json::from_slice(&vocab_bytes)
        .with_context(|| format!("词表 JSON 解析失败: {}", vocab_path.display()))?;
    let conv = gamescript_agent::skeleton_from_team_card(&card, &vocab)
        .map_err(anyhow::Error::msg)?;
    for w in conv.warnings {
        warnings.push(format!("team_card:{}: {w}", card.id));
    }
    Ok(conv.skeleton)
}

/// S2 首片：`script_prior` 臂回退计数（显式，不静默）。
#[derive(Default)]
struct ScriptPriorStats {
    applied: std::sync::atomic::AtomicUsize,
    fallback_no_script: std::sync::atomic::AtomicUsize,
    fallback_empty_prior: std::sync::atomic::AtomicUsize,
    fallback_no_match: std::sync::atomic::AtomicUsize,
}

impl ScriptPriorStats {
    fn bump(counter: &std::sync::atomic::AtomicUsize) {
        counter.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    }
    fn get(counter: &std::sync::atomic::AtomicUsize) -> usize {
        counter.load(std::sync::atomic::Ordering::Relaxed)
    }
    fn applied(&self) -> usize {
        Self::get(&self.applied)
    }
    fn fallback_no_script(&self) -> usize {
        Self::get(&self.fallback_no_script)
    }
    fn fallback_empty_prior(&self) -> usize {
        Self::get(&self.fallback_empty_prior)
    }
    fn fallback_no_match(&self) -> usize {
        Self::get(&self.fallback_no_match)
    }
}

fn collect_selected_states(bundle: &FrozenBundle) -> Result<Vec<SelectedState>> {
    let mut by_game: HashMap<&str, Vec<usize>> = HashMap::new();
    for (i, d) in bundle.decisions.iter().enumerate() {
        by_game.entry(d.game_id.as_str()).or_default().push(i);
    }
    let mut slots: Vec<Option<SelectedState>> = (0..bundle.decisions.len()).map(|_| None).collect();
    for game in &bundle.source_games {
        let Some(indices) = by_game.get(game.game_id.as_str()) else {
            continue;
        };
        let mut wanted: HashMap<(usize, String, usize), usize> = HashMap::new();
        for &i in indices {
            let d = &bundle.decisions[i];
            wanted.insert((d.op_index, d.kind.clone(), d.side), i);
        }
        let mut matched = 0usize;
        let mut mismatch: Option<String> = None;
        replay_frozen_game(game, &bundle.global_pool, |visit| {
            let key = (visit.op_index, visit.kind.to_string(), visit.side);
            let Some(&idx) = wanted.get(&key) else {
                return Ok(());
            };
            let d = &bundle.decisions[idx];
            // 校验引擎合法集与冻结记录一致（引擎规则/版本变化必须显式失败，不静默）。
            let cur_ids: Vec<String> = project_legal_actions(visit.state, visit.side)
                .into_iter()
                .map(|a| a.action_id)
                .collect();
            let stored_ids: Vec<String> = d.legal_actions.iter().map(|a| a.action_id.clone()).collect();
            if cur_ids != stored_ids {
                mismatch = Some(format!(
                    "决策点 {} 合法集与冻结记录不一致（引擎版本变化？）",
                    d.id
                ));
                return Err("legal_action_mismatch".into());
            }
            if fp_hash(visit.state) != d.state_fingerprint_hash {
                mismatch = Some(format!("决策点 {} 状态指纹与冻结记录不一致", d.id));
                return Err("state_fingerprint_mismatch".into());
            }
            let resume = visit
                .resume_actions
                .as_ref()
                .map(|p| (p[0].clone(), p[1].clone()));
            let team_id = if visit.side == 0 {
                game.team0_id.clone()
            } else {
                game.team1_id.clone()
            };
            slots[idx] = Some(SelectedState {
                decision: d.clone(),
                state: visit.state.clone(),
                team_id,
                resume_actions: resume,
                visibility: visit.visibility.clone(),
                enemy_model: visit.enemy_model.clone(),
            });
            matched += 1;
            Ok(())
        })
        .map_err(|e| {
            anyhow!(
                "重放 {} 失败: {}{}",
                game.game_id,
                e,
                mismatch
                    .as_ref()
                    .map(|m| format!("（{m}）"))
                    .unwrap_or_default()
            )
        })?;
        if matched != indices.len() {
            bail!(
                "{} 只匹配到 {matched}/{} 个选中决策点（冻结剧本与决策索引不一致）",
                game.game_id,
                indices.len()
            );
        }
    }
    let mut out = Vec::with_capacity(bundle.decisions.len());
    for (i, slot) in slots.into_iter().enumerate() {
        out.push(slot.ok_or_else(|| anyhow!("决策点 {} 未被重放匹配到", bundle.decisions[i].id))?);
    }
    Ok(out)
}

#[derive(Debug, Clone)]
struct MctsEvalOutcome {
    chosen: Option<String>,
    chosen_q: Option<f64>,
    oracle_best: Option<String>,
    oracle_best_q: Option<f64>,
    oracle_best_visits: u32,
    baseline: Option<f64>,
    missing_stats: usize,
    actions: Vec<ActionValueOut>,
    legal_ids: Vec<String>,
}

fn q_of(row: &ActionValueOut) -> f64 {
    row.q
}

fn sort_for_rank(rows: &mut [ActionValueOut]) {
    rows.sort_by(|a, b| {
        b.q.total_cmp(&a.q)
            .then_with(|| b.visits.cmp(&a.visits))
            .then_with(|| a.action_id.cmp(&b.action_id))
    });
}

/// 合并多个独立种子 oracle replicate 的动作统计：
/// 按 visits 加权平均 Q（总回报 = Σ q_r·visits_r，除以总 visits），
/// best 动作在合并后的平均 Q 上取（并列排序沿用 [sort_for_rank]）。
/// 目的：多 seed oracle 平均降方差（ADR-505 §18 实验）；默认 replicates=1 走原路径。
fn merge_mcts_outcomes(outcomes: Vec<MctsEvalOutcome>) -> MctsEvalOutcome {
    if outcomes.len() == 1 {
        return outcomes.into_iter().next().unwrap();
    }
    let legal_ids = outcomes[0].legal_ids.clone();
    // 动作集合以首个 outcome 为准（同一状态合法动作一致；按 action_id 定位）。
    let mut acc: Vec<(String, u64, f64)> = outcomes[0]
        .actions
        .iter()
        .map(|a| (a.action_id.clone(), a.visits as u64, a.q * a.visits as f64))
        .collect();
    for o in outcomes.iter().skip(1) {
        for a in &o.actions {
            if let Some(slot) = acc.iter_mut().find(|x| x.0 == a.action_id) {
                slot.1 += a.visits as u64;
                slot.2 += a.q * a.visits as f64;
            }
        }
    }
    let mut missing = 0usize;
    let mut rows: Vec<ActionValueOut> = Vec::with_capacity(acc.len());
    for (action_id, visits, reward) in acc {
        if visits == 0 {
            missing += 1;
            rows.push(ActionValueOut {
                action_id,
                visits: 0,
                q: 0.0,
            });
        } else {
            rows.push(ActionValueOut {
                action_id,
                visits: visits.min(u32::MAX as u64) as u32,
                q: reward / visits as f64,
            });
        }
    }
    rows.sort_by(|a, b| a.action_id.cmp(&b.action_id));
    let mut ranked: Vec<ActionValueOut> = rows.iter().filter(|r| r.visits > 0).cloned().collect();
    sort_for_rank(&mut ranked);
    let (best_id, best_q, best_visits) = ranked
        .first()
        .map(|r| (Some(r.action_id.clone()), Some(q_of(r)), r.visits))
        .unwrap_or((None, None, 0));
    let chosen = ranked.first().map(|r| r.action_id.clone());
    let chosen_q = ranked.first().map(q_of);
    let baselines: Vec<f64> = outcomes.iter().filter_map(|o| o.baseline).collect();
    let baseline = if baselines.is_empty() {
        None
    } else {
        Some(baselines.iter().sum::<f64>() / baselines.len() as f64)
    };
    MctsEvalOutcome {
        chosen,
        chosen_q,
        oracle_best: best_id,
        oracle_best_q: best_q,
        oracle_best_visits: best_visits,
        baseline,
        missing_stats: missing,
        actions: rows,
        legal_ids,
    }
}

#[allow(clippy::too_many_arguments)]
fn run_oracle_with_replicates(
    state: &BattleState,
    side: usize,
    resume: Option<(BattleAction, BattleAction)>,
    base_seed: u32,
    decision_id: &str,
    oracle_iters: u32,
    rollout_turns: u32,
    opponent_kind: OpponentSamplerKind,
    replicates: u32,
    seed_salt: u32,
    root_min_visits: u32,
    oracle_value: Option<&OracleValueCtx>,
) -> Result<MctsEvalOutcome> {
    let r = replicates.max(1);
    if r == 1 {
        let seed = if seed_salt == 0 {
            derive_seed("oracle", base_seed, decision_id)
        } else {
            derive_seed(&format!("oracle:s{seed_salt}"), base_seed, decision_id)
        };
        return run_mcts_eval(
            state,
            side,
            resume,
            seed,
            oracle_iters,
            rollout_turns,
            opponent_kind,
            root_min_visits,
            oracle_value,
        );
    }
    let mut outcomes = Vec::with_capacity(r as usize);
    for i in 0..r {
        let seed = if seed_salt == 0 && i == 0 {
            derive_seed("oracle", base_seed, decision_id)
        } else {
            derive_seed(
                &format!("oracle:s{seed_salt}:r{i}"),
                base_seed,
                decision_id,
            )
        };
        outcomes.push(run_mcts_eval(
            state,
            side,
            resume.clone(),
            seed,
            oracle_iters,
            rollout_turns,
            opponent_kind,
            root_min_visits,
            oracle_value,
        )?);
    }
    Ok(merge_mcts_outcomes(outcomes))
}

/// 从 oracle 动作表取某动作的价值：**只认 visits>0 的已评估动作**（缺统计 = None，
/// 不得按 q=0 计入 regret/top1，L1-019 口径诚实）。
fn oracle_q_for(rows: &[ActionValueOut], action_id: &str) -> Option<f64> {
    rows.iter()
        .find(|r| r.action_id == action_id && r.visits > 0)
        .map(|r| r.q)
}

fn run_mcts_eval(
    state: &BattleState,
    side: usize,
    resume: Option<(BattleAction, BattleAction)>,
    seed: u64,
    iterations: u32,
    rollout_turns: u32,
    opponent_kind: OpponentSamplerKind,
    root_min_visits: u32,
    oracle_value: Option<&OracleValueCtx>,
) -> Result<MctsEvalOutcome> {
    run_mcts_eval_with_prior(
        state,
        side,
        resume,
        seed,
        iterations,
        rollout_turns,
        None,
        None,
        None,
        None,
        opponent_kind,
        root_min_visits,
        oracle_value,
    )
}

#[allow(clippy::too_many_arguments)]
fn run_mcts_eval_with_prior(
    state: &BattleState,
    side: usize,
    resume: Option<(BattleAction, BattleAction)>,
    seed: u64,
    iterations: u32,
    rollout_turns: u32,
    policy_prior: Option<PolicyPrior>,
    rollout_policy: Option<Box<dyn battle_ai::rollout_policy::RolloutPolicy>>,
    // S2 首片：可选根层计划/剧本先验提示 + 配置（权重/启用/来源标记）。
    plan_prior: Option<(&PlanPriorHint, PlanPriorConfig)>,
    // ADR-590：可选根层有界剥削偏置槽位（mcts_exploit 臂；None = 旧行为逐值不变）。
    exploit_slots: Option<std::collections::HashMap<u16, f64>>,
    opponent_kind: OpponentSamplerKind,
    root_min_visits: u32,
    oracle_value: Option<&OracleValueCtx>,
) -> Result<MctsEvalOutcome> {
    let rollout = rollout_policy
        .unwrap_or_else(|| Box::new(HeuristicRolloutPolicy::new(default_type_resolver)));
    let mut agent = MctsAgent::new(
        opponent_kind.build(default_type_resolver),
        Some(rollout),
        0,
        rollout_turns.max(1),
        default_type_resolver,
    )
    .with_seed(seed)
    .without_frontier_heuristics();
    if root_min_visits > 0 {
        agent = agent.with_root_min_visits(root_min_visits);
    }
    if let Some(vc) = oracle_value {
        agent = agent
            .with_value_evaluator(vc.evaluator.clone())
            .with_value_mode(vc.mode);
    }
    if let Some(prior) = policy_prior {
        agent = agent.with_policy_prior(prior);
    }
    if let Some((_, cfg)) = plan_prior {
        agent = agent.with_plan_prior_config(cfg);
    }
    // ADR-590：根层有界剥削偏置槽位（只进根层 PUCT 选择公式，不写 Q/visits）。
    if let Some(slots) = exploit_slots {
        agent = agent.with_exploit_prior(slots);
    }
    agent.seeded_iteration_budget = iterations.max(1);

    let (stats_map, baseline) = match plan_prior {
        Some((hint, _)) => agent.search_with_stats_for_display_with_resume_and_plan(
            state,
            side,
            resume,
            Some(hint),
        ),
        None => {
            if resume.is_some() {
                agent.search_with_stats_for_display_with_resume(state, side, resume)
            } else {
                agent.search_with_stats_for_display(state, side)
            }
        }
    }
    .ok_or_else(|| anyhow!("MCTS 搜索无合法动作/无法产出统计（side={side}, turn={}）", state.turn))?;

    let engine_actions = LegalActionGenerator.generate_actions(state, side);
    let mut rows: Vec<ActionValueOut> = Vec::new();
    let mut legal_ids: Vec<String> = Vec::new();
    let mut missing = 0usize;
    for action in &engine_actions {
        let id = action_id_for(action);
        legal_ids.push(id.clone());
        match stats_map.get(action) {
            Some(st) if st.visits > 0 => rows.push(ActionValueOut {
                action_id: id,
                visits: st.visits,
                q: st.total_reward / st.visits as f64,
            }),
            Some(st) => {
                missing += 1;
                rows.push(ActionValueOut {
                    action_id: id,
                    visits: st.visits,
                    q: 0.0,
                });
            }
            None => {
                missing += 1;
                rows.push(ActionValueOut {
                    action_id: id,
                    visits: 0,
                    q: 0.0,
                });
            }
        }
    }
    rows.sort_by(|a, b| a.action_id.cmp(&b.action_id));

    let mut ranked: Vec<ActionValueOut> = rows.iter().filter(|r| r.visits > 0).cloned().collect();
    sort_for_rank(&mut ranked);
    let (best_id, best_q, best_visits) = ranked
        .first()
        .map(|r| (Some(r.action_id.clone()), Some(q_of(r)), r.visits))
        .unwrap_or((None, None, 0));
    let chosen = ranked.first().map(|r| r.action_id.clone());
    let chosen_q = ranked.first().map(q_of);
    Ok(MctsEvalOutcome {
        chosen,
        chosen_q,
        oracle_best: best_id,
        oracle_best_q: best_q,
        oracle_best_visits: best_visits,
        baseline,
        missing_stats: missing,
        actions: rows,
        legal_ids,
    })
}

fn run_arm_mcts(
    state: &BattleState,
    side: usize,
    resume: Option<(BattleAction, BattleAction)>,
    seed: u64,
    iterations: u32,
    rollout_turns: u32,
    opponent_kind: OpponentSamplerKind,
) -> Result<(Option<String>, Option<f64>, Vec<String>, Vec<ActionValueOut>)> {
    let out = run_mcts_eval(
        state,
        side,
        resume,
        seed,
        iterations,
        rollout_turns,
        opponent_kind,
        0,
        None,
    )?;
    Ok((out.chosen, out.chosen_q, out.legal_ids, out.actions))
}

fn run_arm_mcts_policy(
    state: &BattleState,
    side: usize,
    resume: Option<(BattleAction, BattleAction)>,
    seed: u64,
    iterations: u32,
    rollout_turns: u32,
    priors: &PolicyEvalCtx,
    reveal: [[[bool; 4]; 9]; 2],
    opponent_kind: OpponentSamplerKind,
) -> Result<(Option<String>, Option<f64>, Vec<String>, Vec<ActionValueOut>)> {
    let prior = PolicyPrior::new(
        priors.client.clone(),
        priors.pruner.clone(),
        priors.prior_weight,
    )
    .with_mask_policy(priors.mask_policy)
    .with_features_mode(priors.features_mode);
    prior.set_reveal(reveal);
    // ADR-511 S0-2：student 时共享根层同一曝光快照（observed 口径，rollout 反事实
    // 推进不扩曝光）；heuristic 时 None = 旧行为不变。
    let rollout_override: Option<Box<dyn battle_ai::rollout_policy::RolloutPolicy>> =
        match priors.rollout_mode {
            PolicyRolloutMode::Heuristic => None,
            PolicyRolloutMode::Student => Some(Box::new(StudentPolicyRolloutPolicy::new(
                priors.client.clone(),
                priors.features_mode,
                prior.reveal.clone(),
                priors.rollout_stats.clone(),
            ))),
        };
    let out = run_mcts_eval_with_prior(
        state,
        side,
        resume,
        seed,
        iterations,
        rollout_turns,
        Some(prior),
        rollout_override,
        None,
        None,
        opponent_kind,
        0,
        None,
    )?;
    Ok((out.chosen, out.chosen_q, out.legal_ids, out.actions))
}

/// S2 首片：`script_prior` 臂（根层剧本先验，来源=gamescript，只进根层 PUCT 选择公式）。
#[allow(clippy::too_many_arguments)]
fn run_arm_mcts_script_prior(
    state: &BattleState,
    side: usize,
    resume: Option<(BattleAction, BattleAction)>,
    seed: u64,
    iterations: u32,
    rollout_turns: u32,
    opponent_kind: OpponentSamplerKind,
    plan_hint: Option<&PlanPriorHint>,
    plan_prior_weight: f64,
) -> Result<(Option<String>, Option<f64>, Vec<String>, Vec<ActionValueOut>)> {
    let cfg = PlanPriorConfig {
        weight: plan_prior_weight,
        enabled: true,
        source: PlanPriorSource::Gamescript,
    };
    let out = run_mcts_eval_with_prior(
        state,
        side,
        resume,
        seed,
        iterations,
        rollout_turns,
        None,
        None,
        plan_hint.map(|h| (h, cfg)),
        None,
        opponent_kind,
        0,
        None,
    )?;
    Ok((out.chosen, out.chosen_q, out.legal_ids, out.actions))
}

/// ADR-590：`mcts_exploit` 臂（根层有界剥削偏置，只进根层 PUCT 选择公式）。
///
/// 读源 = 冻结集观察者 `EnemyModel` 的**公开观测历史**（ADR-487 观察者单源；
/// `class_counts_from_history` 派生 5 类计数，不入隐藏真值）。与同迭代
/// `mcts_<N>` 臂共用配对种子（单变量 = 根层剥削偏置一项）；门控关闭（观测不足 /
/// 预算压死）⇒ 偏移全 0 ⇒ 行为与 `mcts_<N>` 逐值一致（显式计数，不静默）。
#[allow(clippy::too_many_arguments)]
fn run_arm_mcts_exploit(
    state: &BattleState,
    side: usize,
    resume: Option<(BattleAction, BattleAction)>,
    seed: u64,
    iterations: u32,
    rollout_turns: u32,
    opponent_kind: OpponentSamplerKind,
    counts: &[u32; battle_ai::bounded_exploit::EQUITY_CLASS_COUNT],
    budget: f64,
    stats: &ExploitEvalStats,
) -> Result<(Option<String>, Option<f64>, Vec<String>, Vec<ActionValueOut>)> {
    let opp_side = 1 - side;
    let cfg = battle_ai::bounded_exploit::BoundedExploitSessionConfig {
        budget,
        min_samples: battle_ai::bounded_exploit::DEFAULT_BOUNDED_EXPLOIT_MIN_SAMPLES,
        kappa: battle_ai::bounded_exploit::DEFAULT_BOUNDED_EXPLOIT_KAPPA,
    };
    let n_obs: u32 = counts.iter().sum();
    let offsets = battle_ai::bounded_exploit::exploit_offsets_for_counts(
        state,
        side,
        opp_side,
        counts,
        &cfg,
    );
    let slots = offsets.and_then(|offsets| {
        let root_actions = LegalActionGenerator.generate_actions(state, side);
        let slots = battle_ai::bounded_exploit::exploit_prior_slots(state, side, &root_actions, &offsets);
        if slots.is_empty() {
            None
        } else {
            Some(slots)
        }
    });
    if n_obs < cfg.min_samples {
        stats.bump_gate_closed_min_samples();
    } else if slots.is_none() {
        stats.bump_gate_closed_budget_or_degenerate();
    } else {
        stats.bump_gate_open();
    }
    let out = run_mcts_eval_with_prior(
        state,
        side,
        resume,
        seed,
        iterations,
        rollout_turns,
        None,
        None,
        None,
        slots,
        opponent_kind,
        0,
        None,
    )?;
    Ok((out.chosen, out.chosen_q, out.legal_ids, out.actions))
}

/// ADR-590：`mcts_exploit` 臂门控诊断计数（跨决策累计；与 `ScriptPriorStats` 同型，
/// 报告 notes 显式输出，不静默）。
#[derive(Default)]
struct ExploitEvalStats {
    gate_open: std::sync::atomic::AtomicUsize,
    gate_closed_min_samples: std::sync::atomic::AtomicUsize,
    gate_closed_budget_or_degenerate: std::sync::atomic::AtomicUsize,
}

impl ExploitEvalStats {
    fn bump_gate_open(&self) {
        self.gate_open
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    }
    fn bump_gate_closed_min_samples(&self) {
        self.gate_closed_min_samples
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    }
    fn bump_gate_closed_budget_or_degenerate(&self) {
        self.gate_closed_budget_or_degenerate
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    }
    fn gate_open(&self) -> usize {
        self.gate_open.load(std::sync::atomic::Ordering::Relaxed)
    }
    fn gate_closed_min_samples(&self) -> usize {
        self.gate_closed_min_samples
            .load(std::sync::atomic::Ordering::Relaxed)
    }
    fn gate_closed_budget_or_degenerate(&self) -> usize {
        self.gate_closed_budget_or_degenerate
            .load(std::sync::atomic::Ordering::Relaxed)
    }
}

fn run_arm_rule(
    state: &BattleState,
    side: usize,
    seed: u64,
) -> Result<(Option<String>, Vec<String>)> {
    let agent = RuleBasedAgent::new(default_type_resolver);
    let mut rng = SimpleRng::from_seed((seed as u32) | 1);
    let chosen = agent.search_with_rng(state, side, &mut rng).map(|a| action_id_for(&a));
    let legal_ids: Vec<String> = LegalActionGenerator
        .generate_actions(state, side)
        .iter()
        .map(action_id_for)
        .collect();
    Ok((chosen, legal_ids))
}

/// `belief` / `belief_policy` 臂共用执行器：观测口径快照 + 信念世界搜索。
///
/// `policy_prior` = None ⇒ 既有 `belief` 臂行为；Some ⇒ 每个信念世界挂根层
/// policy 先验（`belief_policy`，observed-consistent 强搜索；世界/先验均不读隐藏真值）。
#[allow(clippy::too_many_arguments)]
fn run_arm_belief(
    sel: &SelectedState,
    d: &FrozenDecision,
    iterations: u32,
    k: u32,
    rollout_turns: u32,
    belief_ctx: &BeliefEvalCtx,
    decision_seed: u64,
    policy_prior: Option<&BeliefPolicyPriorConfig>,
) -> Result<(Option<String>, Option<f64>, Vec<String>, Vec<ActionValueOut>)> {
    let cfg_b = BeliefSearchConfig {
        world: BeliefWorldConfig {
            k,
            max_lineup_hypotheses: DEFAULT_MAX_LINEUP_HYPOTHESES,
        },
        iterations,
        rollout_turns: rollout_turns.max(1),
        heuristic_rollout: true,
        frontier_heuristics: false,
        visibility_policy: BeliefVisibilityPolicy::ProtocolRoster,
    };
    let decision_kind = DecisionKind::parse(&d.kind).unwrap_or(DecisionKind::ActionSelection);
    let snapshot = build_belief_snapshot(&BeliefSnapshotInput {
        state: &sel.state,
        side: d.side,
        decision_kind,
        revision: 0,
        anchors: &belief_ctx.anchors,
        visibility: &sel.visibility,
        enemy_model: Some(&sel.enemy_model),
        team_belief: None,
        intent: None,
    });
    let out = match policy_prior {
        Some(p) => run_belief_worlds_search_with_policy_prior(
            &sel.state,
            d.side,
            &snapshot,
            decision_seed,
            &belief_ctx.domain,
            belief_ctx.prior.as_deref(),
            &cfg_b,
            sel.resume_actions.clone(),
            Some(p),
        ),
        None => run_belief_worlds_search(
            &sel.state,
            d.side,
            &snapshot,
            decision_seed,
            &belief_ctx.domain,
            belief_ctx.prior.as_deref(),
            &cfg_b,
            sel.resume_actions.clone(),
        ),
    };
    let legal: Vec<String> = LegalActionGenerator
        .generate_actions(&sel.state, d.side)
        .iter()
        .map(action_id_for)
        .collect();
    // RM-AI-021 E2-B：`--arm-root-stats` 开启时导出 belief 臂根层加权动作 Q，
    // 供 observed-consistent oracle 离线分析消费（未开启时既有报告字节不变）。
    let mut root_actions: Vec<ActionValueOut> = out
        .actions
        .iter()
        .filter(|a| a.visits > 0.0)
        .map(|a| ActionValueOut {
            action_id: a.action_id.clone(),
            visits: a.visits.round().min(u32::MAX as f64) as u32,
            q: a.q,
        })
        .collect();
    root_actions.sort_by(|a, b| a.action_id.cmp(&b.action_id));
    Ok((out.chosen_action_id, out.chosen_q, legal, root_actions))
}

fn derive_seed(tag: &str, base_seed: u32, decision_id: &str) -> u64 {
    manifest::fnv1a64(format!("{tag}:{base_seed}:{decision_id}").as_bytes())
}

struct DecisionEval {
    row: DecisionRowOut,
}

#[allow(clippy::too_many_arguments)]
fn evaluate_decision(
    sel: &SelectedState,
    oracle_iters: u32,
    rollout_turns: u32,
    arms: &[ArmSpec],
    base_seed: u32,
    belief_ctx: Option<&BeliefEvalCtx>,
    policy_ctx: Option<&PolicyEvalCtx>,
    script_ctx: Option<&ScriptPriorCtx>,
    script_stats: Option<&ScriptPriorStats>,
    exploit_stats: Option<&ExploitEvalStats>,
    opponent_kind: OpponentSamplerKind,
    oracle_replicates: u32,
    oracle_seed_salt: u32,
    oracle_root_min_visits: u32,
    oracle_value: Option<&OracleValueCtx>,
    arm_root_stats: bool,
) -> Result<DecisionEval> {
    let d = &sel.decision;
    let oracle = run_oracle_with_replicates(
        &sel.state,
        d.side,
        sel.resume_actions.clone(),
        base_seed,
        &d.id,
        oracle_iters,
        rollout_turns,
        opponent_kind,
        oracle_replicates,
        oracle_seed_salt,
        oracle_root_min_visits,
        oracle_value,
    )?;
    // 合法集以引擎为准；冻结记录的合法集已在 collect 阶段核对过。
    let legal_ids = oracle.legal_ids.clone();
    let mut arms_out: BTreeMap<String, ArmDecisionOut> = BTreeMap::new();
    for arm in arms {
        let (pick, chosen_q_own, legal_for_arm, root_stats) = match arm.kind.as_str() {
            "rule" => {
                let (pick, legal) = run_arm_rule(&sel.state, d.side, derive_seed("arm", base_seed, &format!("{}-{}", arm.id, d.id)))?;
                (pick, None, legal, Vec::new())
            }
            "mcts" => {
                let iters = arm.iterations.unwrap_or(50);
                let (pick, q, legal, root) = run_arm_mcts(
                    &sel.state,
                    d.side,
                    sel.resume_actions.clone(),
                    derive_seed("arm", base_seed, &format!("{}-{}", arm.id, d.id)),
                    iters,
                    rollout_turns,
                    opponent_kind,
                )?;
                (pick, q, legal, root)
            }
            "policy" => {
                // 根层 student policy 先验（ADR-242 通道）：观察口径特征 + 重放可见性
                // 曝光快照；与同迭代 mcts 臂只差根层虚拟访问先验一项（单变量）。
                let ctx = policy_ctx.ok_or_else(|| {
                    anyhow!("arm {} 为 policy 臂但评估缺少 PolicyEvalCtx（内部错误）", arm.id)
                })?;
                let iters = arm.iterations.unwrap_or(100).max(1);
                let reveal = reveals_from_visibility(d.side, &sel.visibility);
                // 配对种子：与同迭代 `mcts_<iters>` 臂共用同一条初始随机流
                //（`mcts_<N>` 臂 id 即 `mcts_{iters}`），只差根层先验一项。
                let paired_key = format!("mcts_{iters}-{}", d.id);
                let (pick, q, legal, root) = run_arm_mcts_policy(
                    &sel.state,
                    d.side,
                    sel.resume_actions.clone(),
                    derive_seed("arm", base_seed, &paired_key),
                    iters,
                    rollout_turns,
                    ctx,
                    reveal,
                    opponent_kind,
                )?;
                (pick, q, legal, root)
            }
            "belief" => {
                // ADR-487 Batch B：观测口径 + 信念世界采样 + 多世界加权搜索（复用 battle-ai 单点实现）。
                let ctx = belief_ctx.ok_or_else(|| {
                    anyhow!("arm {} 为 belief 臂但评估缺少 BeliefEvalCtx（内部错误）", arm.id)
                })?;
                let k = arm.belief_k.unwrap_or(3);
                let iters = arm.iterations.unwrap_or(100).max(1);
                let decision_seed =
                    derive_seed("arm", base_seed, &format!("{}-{}", arm.id, d.id));
                run_arm_belief(sel, d, iters, k, rollout_turns, ctx, decision_seed, None)?
            }
            "belief_policy" => {
                // RM-AI-021 observed-consistent 强搜索：观测信念世界 + 根层 PolicyPrior
                // （observed 特征 + 根曝光快照；世界状态由公开观测采样，不读隐藏真值）。
                let bctx = belief_ctx.ok_or_else(|| {
                    anyhow!("arm {} 为 belief_policy 臂但评估缺少 BeliefEvalCtx（内部错误）", arm.id)
                })?;
                let pctx = policy_ctx.ok_or_else(|| {
                    anyhow!("arm {} 为 belief_policy 臂但评估缺少 PolicyEvalCtx（内部错误）", arm.id)
                })?;
                if pctx.features_mode != ValueNetFeatureMode::Observed {
                    bail!(
                        "arm {} 为 belief_policy 臂但 --policy-features-mode 非 observed（observed-consistent 强搜索要求 observed 特征 + 根曝光快照；禁止全知先验特征 / 全知世界）",
                        arm.id
                    );
                }
                let k = arm.belief_k.unwrap_or(3);
                let iters = arm.iterations.unwrap_or(100).max(1);
                let reveal = reveals_from_visibility(d.side, &sel.visibility);
                let prior_cfg = BeliefPolicyPriorConfig {
                    client: pctx.client.clone(),
                    pruner: pctx.pruner.clone(),
                    mask_policy: pctx.mask_policy,
                    prior_weight: pctx.prior_weight,
                    features_mode: pctx.features_mode,
                    reveal,
                };
                // 配对种子：与同迭代同 K 的 `belief_<N>_k<K>` 臂共用世界采样种子
                //（只差根层先验一项，单变量对照）。
                let paired_key = format!("belief_{}_k{}-{}", iters, k, d.id);
                let decision_seed = derive_seed("arm", base_seed, &paired_key);
                run_arm_belief(
                    sel,
                    d,
                    iters,
                    k,
                    rollout_turns,
                    bctx,
                    decision_seed,
                    Some(&prior_cfg),
                )?
            }
            "script_prior" => {
                // S2 首片：根层剧本先验（来源=gamescript 骨架，只进根层 PUCT 选择公式）。
                // 与同迭代 mcts_<N> 臂共用种子，只差根层剧本先验一项；队伍未配置脚本
                // 或骨架无可用映射动作 ⇒ 回退无先验并显式计数（不静默）。
                let sctx = script_ctx.ok_or_else(|| {
                    anyhow!("arm {} 为 script_prior 臂但评估缺少 ScriptPriorCtx（内部错误）", arm.id)
                })?;
                let stats = script_stats.ok_or_else(|| {
                    anyhow!("arm {} 缺少 ScriptPriorStats（内部错误）", arm.id)
                })?;
                let iters = arm.iterations.unwrap_or(100).max(1);
                let weight = arm.plan_prior_weight.unwrap_or(sctx.default_weight);
                let hint = match sctx.team_scripts.get(&sel.team_id) {
                    None => {
                        ScriptPriorStats::bump(&stats.fallback_no_script);
                        None
                    }
                    Some(skeleton) => {
                        let hint =
                            gamescript_agent::skeleton_plan_prior_hint(skeleton, &sctx.skill_names);
                        if hint.actions.is_empty() {
                            ScriptPriorStats::bump(&stats.fallback_empty_prior);
                            None
                        } else {
                            let legal = LegalActionGenerator.generate_actions(&sel.state, d.side);
                            let slots = plan_prior_slots(&sel.state, d.side, &legal, &hint);
                            if slots.is_empty() {
                                ScriptPriorStats::bump(&stats.fallback_no_match);
                                None
                            } else {
                                ScriptPriorStats::bump(&stats.applied);
                                Some(hint)
                            }
                        }
                    }
                };
                // 配对种子：与同迭代 `mcts_<iters>` 臂共用同一条初始随机流（只差根层先验）。
                let paired_key = format!("mcts_{iters}-{}", d.id);
                let decision_seed = derive_seed("arm", base_seed, &paired_key);
                run_arm_mcts_script_prior(
                    &sel.state,
                    d.side,
                    sel.resume_actions.clone(),
                    decision_seed,
                    iters,
                    rollout_turns,
                    opponent_kind,
                    hint.as_ref(),
                    weight,
                )?
            }
            "mcts_exploit" => {
                // ADR-590：根层有界剥削偏置（读源 = 冻结集观察者公开观测历史派生类
                // 计数；配对种子 = 同迭代 mcts_<N>；门控关闭 ⇒ 无偏置并显式计数）。
                let stats = exploit_stats.ok_or_else(|| {
                    anyhow!("arm {} 为 mcts_exploit 臂但评估缺少 ExploitEvalStats（内部错误）", arm.id)
                })?;
                let iters = arm.iterations.unwrap_or(100).max(1);
                let budget = arm
                    .exploit_budget
                    .unwrap_or(battle_ai::bounded_exploit::DEFAULT_BOUNDED_EXPLOIT_BUDGET);
                // 计数派生单点：观察者 EnemyModel 公开观测历史（side 观察者的敌方动作）。
                let counts =
                    battle_ai::bounded_exploit::class_counts_from_history(&sel.enemy_model);
                // 配对种子：与同迭代 `mcts_<iters>` 臂共用同一条初始随机流（只差根层偏置）。
                let paired_key = format!("mcts_{iters}-{}", d.id);
                let decision_seed = derive_seed("arm", base_seed, &paired_key);
                run_arm_mcts_exploit(
                    &sel.state,
                    d.side,
                    sel.resume_actions.clone(),
                    decision_seed,
                    iters,
                    rollout_turns,
                    opponent_kind,
                    &counts,
                    budget,
                    stats,
                )?
            }
            other => bail!("未知 arm kind: {other}"),
        };
        let valid = pick
            .as_ref()
            .map(|p| legal_for_arm.iter().any(|id| id == p) && legal_ids.iter().any(|id| id == p))
            .unwrap_or(false);
        let oracle_q = pick
            .as_ref()
            .and_then(|p| oracle_q_for(&oracle.actions, p));
        let top1_agree = match (&pick, &oracle.oracle_best, oracle_q, oracle.oracle_best_q) {
            (Some(p), Some(b), Some(q), Some(bq)) => p == b || (q - bq).abs() <= TOP1_TIE_EPS,
            _ => false,
        };
        let regret = match (oracle.oracle_best_q, oracle_q) {
            (Some(bq), Some(q)) if valid => Some((bq - q).max(0.0)),
            _ => None,
        };
        arms_out.insert(
            arm.id.clone(),
            ArmDecisionOut {
                pick: pick.clone(),
                valid,
                top1_agree,
                regret,
                chosen_q: oracle_q.or(chosen_q_own),
                root_actions: if arm_root_stats && !root_stats.is_empty() {
                    Some(root_stats)
                } else {
                    None
                },
            },
        );
    }
    let row = DecisionRowOut {
        id: d.id.clone(),
        game_id: d.game_id.clone(),
        kind: d.kind.clone(),
        turn: d.turn,
        side: d.side,
        legal_count: d.legal_actions.len(),
        oracle: OracleDecisionOut {
            best_action_id: oracle.oracle_best,
            best_q: oracle.oracle_best_q,
            best_visits: oracle.oracle_best_visits,
            baseline: oracle.baseline,
            missing_stats: oracle.missing_stats,
            actions: oracle.actions,
        },
        arms: arms_out,
    };
    Ok(DecisionEval { row })
}

fn aggregate_arm(arm: &ArmSpec, rows: &[DecisionRowOut]) -> Result<ArmMetricOut> {
    let mut invalid = 0usize;
    let mut top_hits = 0usize;
    let mut total = 0usize;
    let mut regrets: Vec<f64> = Vec::new();
    let mut regret_unavailable = 0usize;
    for row in rows {
        let Some(a) = row.arms.get(&arm.id) else {
            continue;
        };
        total += 1;
        if !a.valid {
            invalid += 1;
        }
        if a.top1_agree {
            top_hits += 1;
        }
        match a.regret {
            Some(r) => regrets.push(r),
            None => regret_unavailable += 1,
        }
    }
    let (rate, lo, hi) = wilson_ci(top_hits, total);
    regrets.sort_by(f64::total_cmp);
    let mean = if regrets.is_empty() {
        None
    } else {
        Some(regrets.iter().sum::<f64>() / regrets.len() as f64)
    };
    Ok(ArmMetricOut {
        decisions: total,
        invalid_picks: invalid,
        top1: RateOut {
            hits: top_hits,
            total,
            rate,
            wilson_lo: lo,
            wilson_hi: hi,
        },
        regret: RegretOut {
            n: regrets.len(),
            mean,
            p50: percentile(&regrets, 0.5),
            p90: percentile(&regrets, 0.9),
        },
        regret_unavailable: regret_unavailable,
    })
}

/// 在给定冻结集上跑 oracle + 基线臂，产出报告。
#[allow(clippy::too_many_arguments)]
pub fn evaluate_frozen(
    bundle: &FrozenBundle,
    oracle_iters: u32,
    rollout_turns: u32,
    arms: &[ArmSpec],
    threads: usize,
    frozen_json: &str,
    belief_ctx: Option<&BeliefEvalCtx>,
    policy_ctx: Option<&PolicyEvalCtx>,
    opponent_kind: OpponentSamplerKind,
    oracle_replicates: u32,
    oracle_seed_salt: u32,
    oracle_root_min_visits: u32,
    oracle_value: Option<&OracleValueCtx>,
    arm_root_stats: bool,
) -> Result<EvalReport> {
    evaluate_frozen_with_script_prior(
        bundle,
        oracle_iters,
        rollout_turns,
        arms,
        threads,
        frozen_json,
        belief_ctx,
        policy_ctx,
        None,
        opponent_kind,
        oracle_replicates,
        oracle_seed_salt,
        oracle_root_min_visits,
        oracle_value,
        arm_root_stats,
    )
}

/// S2 首片：带可选 `ScriptPriorCtx` 的冻结集评估入口（`script_prior` 臂必需）。
#[allow(clippy::too_many_arguments)]
pub fn evaluate_frozen_with_script_prior(
    bundle: &FrozenBundle,
    oracle_iters: u32,
    rollout_turns: u32,
    arms: &[ArmSpec],
    threads: usize,
    frozen_json: &str,
    belief_ctx: Option<&BeliefEvalCtx>,
    policy_ctx: Option<&PolicyEvalCtx>,
    script_ctx: Option<&ScriptPriorCtx>,
    opponent_kind: OpponentSamplerKind,
    oracle_replicates: u32,
    oracle_seed_salt: u32,
    oracle_root_min_visits: u32,
    oracle_value: Option<&OracleValueCtx>,
    arm_root_stats: bool,
) -> Result<EvalReport> {
    if oracle_iters == 0 {
        bail!("oracle_iters 必须 ≥1");
    }
    if oracle_replicates == 0 {
        bail!("oracle_replicates 必须 ≥1");
    }
    if arms
        .iter()
        .any(|a| a.kind == "belief" || a.kind == "belief_policy")
        && belief_ctx.is_none()
    {
        bail!("包含 belief / belief_policy 臂但缺少 belief 评估上下文（合法域）");
    }
    if arms
        .iter()
        .any(|a| a.kind == "policy" || a.kind == "belief_policy")
        && policy_ctx.is_none()
    {
        bail!("包含 policy / belief_policy 臂但缺少 PolicyEvalCtx（策略先验模型未加载）");
    }
    if arms.iter().any(|a| a.kind == "belief_policy") {
        if let Some(ctx) = policy_ctx {
            if ctx.features_mode != ValueNetFeatureMode::Observed {
                bail!(
                    "包含 belief_policy 臂但 --policy-features-mode 非 observed（observed-consistent 强搜索要求 observed 特征 + 根曝光快照；禁止全知先验特征 / 全知世界）"
                );
            }
        }
    }
    if arms.iter().any(|a| a.kind == "script_prior") && script_ctx.is_none() {
        bail!("包含 script_prior 臂但缺少 ScriptPriorCtx（剧本先验上下文）");
    }
    let script_stats = ScriptPriorStats::default();
    let exploit_stats = ExploitEvalStats::default();
    let states = collect_selected_states(bundle)?;
    let threads = if threads == 0 {
        std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(1)
            .clamp(1, 8)
    } else {
        threads.max(1).min(states.len().max(1))
    };
    let seed = bundle.meta.seed;
    let mut results: Vec<Option<DecisionEval>> = (0..states.len()).map(|_| None).collect();
    if threads <= 1 {
        for (i, s) in states.iter().enumerate() {
            results[i] = Some(evaluate_decision(
                s,
                oracle_iters,
                rollout_turns,
                arms,
                seed,
                belief_ctx,
                policy_ctx,
                script_ctx,
                Some(&script_stats),
                Some(&exploit_stats),
                opponent_kind,
                oracle_replicates,
                oracle_seed_salt,
                oracle_root_min_visits,
                oracle_value,
                arm_root_stats,
            )?);
        }
    } else {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::sync::mpsc;
        let next = AtomicUsize::new(0);
        let (tx, rx) = mpsc::channel::<(usize, Result<DecisionEval>)>();
        std::thread::scope(|scope| {
            let script_stats_ref = &script_stats;
            let exploit_stats_ref = &exploit_stats;
            for _ in 0..threads {
                let tx = tx.clone();
                let next = &next;
                let states = &states;
                scope.spawn(move || loop {
                    let i = next.fetch_add(1, Ordering::Relaxed);
                    if i >= states.len() {
                        break;
                    }
                    let r = evaluate_decision(
                        &states[i],
                        oracle_iters,
                        rollout_turns,
                        arms,
                        seed,
                        belief_ctx,
                        policy_ctx,
                        script_ctx,
                        Some(script_stats_ref),
                        Some(exploit_stats_ref),
                        opponent_kind,
                        oracle_replicates,
                        oracle_seed_salt,
                        oracle_root_min_visits,
                        oracle_value,
                        arm_root_stats,
                    );
                    if tx.send((i, r)).is_err() {
                        break;
                    }
                });
            }
            drop(tx);
            for (i, r) in rx {
                match r {
                    Ok(v) => results[i] = Some(v),
                    Err(e) => {
                        // 存错误占位：主线程按索引读出后统一报错
                        eprintln!("[advisor-eval] 决策点 {} 评估失败: {e:#}", states[i].decision.id);
                    }
                }
            }
        });
    }
    let mut rows: Vec<DecisionRowOut> = Vec::with_capacity(states.len());
    for (i, slot) in results.into_iter().enumerate() {
        let Some(ev) = slot else {
            bail!("决策点 {} 评估线程失败/未产出结果", bundle.decisions[i].id);
        };
        rows.push(ev.row);
    }

    let mut arm_reports: Vec<ArmReportOut> = Vec::new();
    for arm in arms {
        let overall = aggregate_arm(arm, &rows)?;
        let mut kinds: BTreeMap<String, Vec<DecisionRowOut>> = BTreeMap::new();
        for r in &rows {
            kinds.entry(r.kind.clone()).or_default().push(r.clone());
        }
        let mut by_kind: BTreeMap<String, ArmMetricOut> = BTreeMap::new();
        for (k, subset) in kinds {
            by_kind.insert(k, aggregate_arm(arm, &subset)?);
        }
        arm_reports.push(ArmReportOut {
            id: arm.id.clone(),
            kind: arm.kind.clone(),
            iterations: arm.iterations,
            belief_k: arm.belief_k,
            plan_prior_weight: arm.plan_prior_weight,
            exploit_budget: arm.exploit_budget,
            overall,
            by_kind,
        });
    }

    let legal_counts: Vec<usize> = rows.iter().map(|r| r.legal_count).collect();
    let mean_legal = if legal_counts.is_empty() {
        0.0
    } else {
        legal_counts.iter().sum::<usize>() as f64 / legal_counts.len() as f64
    };
    let oracle_missing: usize = rows.iter().map(|r| r.oracle.missing_stats).sum();
    let oracle_mean_visits = {
        let vals: Vec<u32> = rows.iter().map(|r| r.oracle.best_visits).collect();
        if vals.is_empty() {
            0.0
        } else {
            vals.iter().map(|v| *v as f64).sum::<f64>() / vals.len() as f64
        }
    };
    let mut degradations = bundle.meta.degradations.clone();
    if oracle_missing > 0 {
        degradations.push(format!("oracle_missing_action_stats: {oracle_missing} 个动作无统计"));
    }
    let mut notes = bundle.meta.notes.clone();
    notes.push(
        "L1 指标口径：top1_agree = 所选动作等于 oracle 最高 Q 动作（同 Q 容差 1e-12 内任一）；mean_regret = oracle_best_q − oracle_chosen_q（仅 oracle 有该动作统计且选择合法时计入）".into(),
    );
    notes.push(
        "oracle 与各 MCTS 臂同搜索机体（随机对手采样 + 启发式 rollout + 关前置启发式），仅迭代预算不同；种子按 `tag:seed:decision_id` 派生，与线程/顺序无关".into(),
    );
    notes.push(
        "当前仅含 L1 决策质量基线；L2 隐藏信息池、L3 校准、L4 LLM 指标按 ADR-486 Batch B/C 增量".into(),
    );
    notes.push(
        "pool/db/frozen 哈希沿用仓库既有 `manifest::fnv1a64`（与 ai_bench 同源）；不是标准 FNV-1a64 常数".into(),
    );
    if oracle_replicates > 1 || oracle_seed_salt != 0 {
        notes.push(format!(
            "oracle 降方差：{} 个独立种子搜索按 visits 加权平均 Q（seed_salt={}）；种子按 `oracle:s<salt>:r<idx>:seed:decision_id` 派生，与线程/顺序无关",
            oracle_replicates, oracle_seed_salt
        ));
    }
    if oracle_root_min_visits > 0 {
        notes.push(format!(
            "oracle 根层最低访问配额：root_min_visits={}（根层每个合法动作先补足配额再回 UCB；ADR-505 §18.10 opt-in，仅 oracle，不影响基线臂/默认搜索）",
            oracle_root_min_visits
        ));
    }
    if let Some(vc) = oracle_value {
        notes.push(format!(
            "oracle 叶评估价值网：{}（mode={}，features_mode=omniscient/3008；ADR-505 路线 A 试点，仅 oracle，不影响基线臂/默认搜索）",
            vc.path_label,
            match vc.mode {
                ValueMode::LeafOnly => "leaf",
                ValueMode::HybridRollout => "hybrid",
            }
        ));
    }
    if let Some(ctx) = policy_ctx {
        if ctx.rollout_mode == PolicyRolloutMode::Student {
            let calls = ctx.rollout_stats.calls();
            let fallbacks = ctx.rollout_stats.fallbacks();
            let reasons = ctx.rollout_stats.fallback_reasons();
            notes.push(format!(
                "student rollout policy（ADR-511 S0-2 候选②）：calls={calls}, fallbacks={fallbacks}, fallback_reasons={reasons:?}（同学生 policy 网/同 features_mode/根曝光快照；合法动作 strict argmax；不消费 RNG）"
            ));
            if fallbacks > 0 {
                degradations.push(format!("student_rollout_fallback: {fallbacks}/{calls}"));
            }
        }
    }
    if arms.iter().any(|a| a.kind == "belief_policy") {
        let mode_desc = match policy_ctx.map(|c| c.features_mode) {
            Some(ValueNetFeatureMode::Observed) => {
                "先验特征走 observed/曝光快照、世界与先验均不读隐藏真值"
            }
            Some(ValueNetFeatureMode::Omniscient) => {
                "⚠ 先验特征为 omniscient（非 observed-consistent 口径；正式 observed 评测禁止，evaluate_decision 已拦截）"
            }
            None => "缺少 policy 上下文（不应到达）",
        };
        notes.push(format!(
            "belief_policy 臂口径：observed 信念世界（K 世界均分预算；世界状态由公开观测采样）+ 根层 PolicyPrior（只进根层 PUCT 选择公式，不写 Q/visits）；{mode_desc}；与同迭代同 K 的 belief_<N>_k<K> 臂共用世界采样种子（只差根层先验）"
        ));
    }
    if arms.iter().any(|a| a.kind == "script_prior") {
        let default_w = script_ctx
            .map(|c| c.default_weight)
            .unwrap_or(ROOT_PLAN_PRIOR_WEIGHT);
        let weights: Vec<String> = arms
            .iter()
            .filter(|a| a.kind == "script_prior")
            .map(|a| format!("{}={}", a.id, a.plan_prior_weight.unwrap_or(default_w)))
            .collect();
        notes.push(format!(
            "script_prior 臂口径：根层剧本先验来源=gamescript（队伍绑定 gamescript 骨架全步可映射动作静态词表；来源标记 PlanPriorSource::Gamescript），权重 w=[{}]（缺省 {default_w}；只进根层 PUCT 选择公式，不写 Q/visits）；与同迭代 mcts_<N> 臂共用种子，只差根层先验；applied={} fallback_no_script={} fallback_empty_prior={} fallback_no_match={}（队伍未配置脚本/无可用映射 ⇒ 回退无先验并显式计数）",
            weights.join(","),
            script_stats.applied(),
            script_stats.fallback_no_script(),
            script_stats.fallback_empty_prior(),
            script_stats.fallback_no_match(),
        ));
        if let Some(ctx) = script_ctx {
            for w in &ctx.warnings {
                degradations.push(format!("script_prior_load_warning: {w}"));
            }
        }
        if script_stats.fallback_no_script() > 0 {
            degradations.push(format!(
                "script_prior_missing_script: {} 个决策点所属队伍未配置 script_skeleton（回退无先验）",
                script_stats.fallback_no_script()
            ));
        }
        if script_stats.fallback_empty_prior() > 0 {
            degradations.push(format!(
                "script_prior_empty_prior: {} 个决策点所属队伍骨架无可映射动作（回退无先验）",
                script_stats.fallback_empty_prior()
            ));
        }
        if script_stats.fallback_no_match() > 0 {
            degradations.push(format!(
                "script_prior_no_matching_action: {} 个决策点骨架动作与当前合法根动作不匹配（回退无先验）",
                script_stats.fallback_no_match()
            ));
        }
    }
    if arms.iter().any(|a| a.kind == "mcts_exploit") {
        let budgets: Vec<String> = arms
            .iter()
            .filter(|a| a.kind == "mcts_exploit")
            .map(|a| {
                format!(
                    "{}={}",
                    a.id,
                    a.exploit_budget
                        .unwrap_or(battle_ai::bounded_exploit::DEFAULT_BOUNDED_EXPLOIT_BUDGET)
                )
            })
            .collect();
        notes.push(format!(
            "mcts_exploit 臂口径：根层有界剥削偏置（读源=冻结集观察者 EnemyModel 公开观测历史派生 5 类计数，charge 类显式为 0 不虚构；预算刹车 exploitability≤ε + 置信门控 min_samples={}，κ={}；偏移只进根层 PUCT 选择公式，不写 Q/visits，配对种子=同迭代 mcts_<N>）；budget=[{}]；gate_open={} gate_closed_min_samples={} gate_closed_budget_or_degenerate={}（RM-AI-030 实践优先：本评测为基线采集与归因，非预登记闸）",
            battle_ai::bounded_exploit::DEFAULT_BOUNDED_EXPLOIT_MIN_SAMPLES,
            battle_ai::bounded_exploit::DEFAULT_BOUNDED_EXPLOIT_KAPPA,
            budgets.join(","),
            exploit_stats.gate_open(),
            exploit_stats.gate_closed_min_samples(),
            exploit_stats.gate_closed_budget_or_degenerate(),
        ));
    }

    let oracle_config = OracleConfig {
        kind: "mcts_strong_search_proxy".into(),
        iterations: oracle_iters,
        rollout_turns,
        rollout_policy: "heuristic".into(),
        opponent_sampler: opponent_kind.as_str().into(),
        frontier_heuristics: false,
        ranking: "q_desc,visits_desc,action_id_asc".into(),
        replicates: oracle_replicates,
        seed_salt: oracle_seed_salt,
        root_min_visits: oracle_root_min_visits,
        value_net: oracle_value.map(|vc| vc.path_label.clone()),
        value_mode: oracle_value.map(|vc| match vc.mode {
            ValueMode::LeafOnly => "leaf".to_string(),
            ValueMode::HybridRollout => "hybrid".to_string(),
        }),
    };

    let frozen_summary = json!({
        "schema": bundle.schema,
        "generator_version": bundle.generator_version,
        "games_generated": bundle.meta.games_generated,
        "games_requested": bundle.meta.games_requested,
        "games_skipped": bundle.meta.games_skipped,
        "decisions_candidates": bundle.meta.decisions_candidates,
        "decisions_selected": bundle.meta.decisions_selected,
        "strata": bundle.meta.strata,
    });

    let report = EvalReport {
        schema: SCHEMA_EVAL.to_string(),
        generator_version: GENERATOR_VERSION.to_string(),
        manifest: EvalManifestOut {
            seed,
            source_games: bundle.source_games.len(),
            decisions: bundle.decisions.len(),
            frozen_hash: fnv_hex(frozen_json.as_bytes()),
            engine_rev: bundle.meta.engine_rev.clone(),
            engine_source_hash: bundle.meta.engine_source_hash.clone(),
            db_hash: bundle.meta.db_hash.clone(),
            rule_hash: bundle.meta.rule_hash.clone(),
            pool_config_hash: bundle.meta.pool_config_hash.clone(),
            oracle_config,
            arms: arms.to_vec(),
            threads,
            belief_prior: belief_ctx.and_then(|c| c.anchors.prior_version.clone()),
            arm_root_stats,
        },
        frozen: frozen_summary,
        oracle: json!({
            "decisions": rows.len(),
            "mean_legal_actions": mean_legal,
            "mean_best_action_visits": oracle_mean_visits,
            "missing_action_stats": oracle_missing,
        }),
        arms: arm_reports,
        degradations,
        notes,
        rows,
    };
    Ok(report)
}

// ─────────────────────────── Markdown 渲染 ───────────────────────────

fn fmt_opt(v: Option<f64>, digits: usize) -> String {
    match v {
        Some(x) => format!("{x:.digits$}"),
        None => "—".into(),
    }
}

fn render_markdown(report: &EvalReport) -> String {
    let mut s = String::new();
    s.push_str("# AI 军师强度评估基线（ADR-486 · L1 决策质量）\n\n");
    s.push_str(&format!(
        "- schema: `{}` · generator: `{}`\n",
        report.schema, report.generator_version
    ));
    s.push_str(&format!(
        "- seed: {} · 源对局: {} · 决策点: {} · frozen_hash: `{}`\n",
        report.manifest.seed,
        report.manifest.source_games,
        report.manifest.decisions,
        report.manifest.frozen_hash
    ));
    s.push_str(&format!(
        "- engine_rev: `{}` · engine_source_hash: `{}` · db_hash: `{}` · rule_hash: `{}` · pool_hash: `{}`\n",
        report.manifest.engine_rev,
        report.manifest.engine_source_hash,
        report.manifest.db_hash,
        report.manifest.rule_hash,
        report.manifest.pool_config_hash
    ));
    if let Some(prior) = &report.manifest.belief_prior {
        s.push_str(&format!("- belief_prior: `{prior}`\n"));
    }
    s.push_str(&format!(
        "- oracle: {} · iterations={} · rollout_turns={} · rollout={} · opponent={} · frontier_heuristics={} · replicates={} · seed_salt={}\n\n",
        report.manifest.oracle_config.kind,
        report.manifest.oracle_config.iterations,
        report.manifest.oracle_config.rollout_turns,
        report.manifest.oracle_config.rollout_policy,
        report.manifest.oracle_config.opponent_sampler,
        report.manifest.oracle_config.frontier_heuristics,
        report.manifest.oracle_config.replicates,
        report.manifest.oracle_config.seed_salt
    ));
    s.push_str("## 冻结集分层\n\n| 分层 | 数量 |\n|---|---|\n");
    if let Some(strata) = report.frozen.get("strata").and_then(|v| v.as_object()) {
        for (k, v) in strata {
            s.push_str(&format!("| `{k}` | {} |\n", v.as_u64().unwrap_or(0)));
        }
    }
    s.push_str("\n## L1 基线（受测动作选择 vs oracle）\n\n");
    s.push_str("| 臂 | 决策数 | 合法率 | top1_agree | Wilson 95% CI | mean_regret | p50 | p90 | 无 regret |\n");
    s.push_str("|---|---|---|---|---|---|---|---|---|\n");
    for arm in &report.arms {
        let o = &arm.overall;
        let valid_rate = if o.decisions == 0 {
            "—".to_string()
        } else {
            format!("{:.4}", (o.decisions - o.invalid_picks) as f64 / o.decisions as f64)
        };
        s.push_str(&format!(
            "| `{}` | {} | {} | {} | [{}, {}] | {} | {} | {} | {} |\n",
            arm.id,
            o.decisions,
            valid_rate,
            fmt_opt(o.top1.rate, 4),
            fmt_opt(o.top1.wilson_lo, 4),
            fmt_opt(o.top1.wilson_hi, 4),
            fmt_opt(o.regret.mean, 4),
            fmt_opt(o.regret.p50, 4),
            fmt_opt(o.regret.p90, 4),
            o.regret_unavailable
        ));
    }
    s.push_str("\n### 按决策类型拆分（top1_agree / mean_regret）\n\n");
    s.push_str("| 臂 | 类型 | 决策数 | top1_agree | mean_regret |\n|---|---|---|---|---|\n");
    for arm in &report.arms {
        for (kind, m) in &arm.by_kind {
            s.push_str(&format!(
                "| `{}` | `{}` | {} | {} | {} |\n",
                arm.id,
                kind,
                m.decisions,
                fmt_opt(m.top1.rate, 4),
                fmt_opt(m.regret.mean, 4)
            ));
        }
    }
    s.push_str("\n## oracle 概况\n\n");
    if let Some(o) = report.oracle.as_object() {
        s.push_str(&format!(
            "- 决策数: {} · 平均合法动作数: {} · best 平均访问数: {} · 缺统计动作数: {}\n",
            o.get("decisions").and_then(|v| v.as_u64()).unwrap_or(0),
            fmt_opt(o.get("mean_legal_actions").and_then(|v| v.as_f64()), 2),
            fmt_opt(o.get("mean_best_action_visits").and_then(|v| v.as_f64()), 1),
            o.get("missing_action_stats").and_then(|v| v.as_u64()).unwrap_or(0)
        ));
    }
    if !report.degradations.is_empty() {
        s.push_str("\n## 降级/限制登记\n\n");
        for d in &report.degradations {
            s.push_str(&format!("- {d}\n"));
        }
    }
    if !report.notes.is_empty() {
        s.push_str("\n## 口径说明\n\n");
        for n in &report.notes {
            s.push_str(&format!("- {n}\n"));
        }
    }
    let arms_joined = report
        .manifest
        .arms
        .iter()
        .map(|a| a.id.as_str())
        .collect::<Vec<_>>()
        .join(",");
    s.push_str("\n## 复现命令（仓库根；私有数据环境）\n\n```bash\n");
    s.push_str(&format!(
        "cargo run --manifest-path core/Cargo.toml --release -p self-play --bin advisor_eval -- \\\n  --pool docs/evals/ai-bench/pool_v1.json --db .dev_data/loy_showdown.sqlite \\\n  --out docs/evals/advisor --games {} --decisions {} --seed {} \\\n  --oracle-iters {} --rollout-turns {} --arms {}\n",
        report.frozen.get("games_requested").and_then(|v| v.as_u64()).unwrap_or(0),
        report.manifest.decisions,
        report.manifest.seed,
        report.manifest.oracle_config.iterations,
        report.manifest.oracle_config.rollout_turns,
        arms_joined
    ));
    s.push_str("```\n\n> 同参数加 `--selftest` 可验双跑逐字节一致。\n");
    s.push_str("\n> 注：本报告是 L1 基线，不是天梯胜率；oracle 为版本化强搜索代理，不称绝对真值（L1-019）。\n");
    s
}

// ─────────────────────────── 顶层入口（CLI 复用） ───────────────────────────

pub struct AdvisorEvalConfig {
    pub pool: PoolConfig,
    pub pool_bytes: Vec<u8>,
    pub db_path: PathBuf,
    pub games: usize,
    pub decisions: usize,
    pub seed: u32,
    pub oracle_iters: u32,
    pub rollout_turns: u32,
    pub arms: Vec<ArmSpec>,
    pub source_agent0: Option<String>,
    pub source_agent1: Option<String>,
    pub threads: usize,
    /// ADR-487 Batch B：belief 臂可选使用率/阵容先验包（`prior_bundle/v1` JSON）。
    pub belief_prior: Option<PathBuf>,
    /// 根层 student policy 先验实验：policy 头 ONNX（`policy_<N>` 臂必需）。
    pub policy_net: Option<PathBuf>,
    /// PUCT 先验权重 w（ADR-511 S0；旧 k 虚拟访问语义已废止）。
    pub policy_prior_weight: f64,
    /// policy 先验特征口径：`observed`（玩家侧，默认）| `omniscient`。
    pub policy_features_mode: String,
    /// 候选裁剪配方（必须与训练侧 teacher_prune 相等；observed_a 为 64 / 8.0）。
    pub policy_prune_max_actions: usize,
    pub policy_prune_gather_threshold: f64,
    /// 候选掩码语义（`teacher_prune` | `all_legal`；缺省 = 读 sidecar `mask_policy`，
    /// 显式传参必须与 sidecar 相等——掩码即训练分布，L1-019）。
    pub policy_mask_policy: Option<String>,
    /// ADR-511 S0-2：policy 臂己方 rollout 策略（`heuristic` 默认 = 旧行为；
    /// `student` = 同学生 policy 网 observed 特征 + 合法槽 argmax）。
    pub policy_rollout_policy: String,
    /// 搜索 rollout 对手采样假设（random | aggressive | conservative；默认 random）。
    /// 作用于 oracle / mcts / policy 臂；belief 臂沿用其内置世界搜索（未接此参数）。
    pub opponent_sampler: String,
    /// oracle 独立种子重复次数（≥1；>1 = 按 visits 加权平均 Q 降方差；默认 1 = 旧行为）。
    pub oracle_replicates: u32,
    /// oracle 种子盐（仅改 oracle 种子派生，不改冻结集/基线臂；默认 0）。
    pub oracle_seed_salt: u32,
    /// oracle 根层最低访问配额（0 = 关闭/旧 UCB；>0 = ADR-505 §18.10 稳定化 opt-in）。
    pub oracle_root_min_visits: u32,
    /// oracle 叶评估价值网（可选；单文件 ONNX 3008 维 omniscient；缺省 = 纯 rollout）。
    pub oracle_value_net: Option<PathBuf>,
    /// oracle 价值网使用方式（leaf | hybrid；缺省 leaf）。
    pub oracle_value_mode: String,
    /// S2 首片：`script_prior` 臂根层剧本先验缺省权重（arm token 未带 `_w<W>` 时使用；
    /// 默认 `ROOT_PLAN_PRIOR_WEIGHT` = 0.2）。
    pub script_prior_weight: f64,
    /// ADR-511 S0-1 前置：臂行导出根层逐动作统计（`--arm-root-stats`；默认 false
    /// = 旧报告字节兼容）。
    pub arm_root_stats: bool,
}

/// 解析 policy sidecar 的掩码语义并与显式参数/训练配方做等值校验（L1-019）。
///
/// 单源 = `policy_net.model_card.json` 的 `mask_policy`（旧卡缺字段按 `teacher_prune`）。
/// - 显式 `--policy-mask-policy` 必须与 sidecar 相等；
/// - sidecar 若声明 `features_mode` 必须与 `--policy-features-mode` 相等；
/// - `teacher_prune` 掩码下裁剪配方必须与 sidecar `teacher_prune` 相等（`all_legal`
///   时 sidecar `teacher_prune=null`，`pruner` 不参与）。
fn resolve_policy_mask_policy(
    card: &Value,
    explicit_mask: Option<&str>,
    cfg_features_mode: &str,
    cfg_prune_max_actions: usize,
    cfg_prune_gather_threshold: f64,
) -> Result<PolicyMaskPolicy> {
    let declared = card
        .get("mask_policy")
        .and_then(|v| v.as_str())
        .unwrap_or("teacher_prune");
    let declared_policy = match declared {
        "teacher_prune" => PolicyMaskPolicy::TeacherPrune,
        "all_legal" => PolicyMaskPolicy::AllLegal,
        other => bail!("policy sidecar mask_policy 非法 `{other}`（只认 teacher_prune / all_legal）"),
    };
    if let Some(explicit) = explicit_mask {
        let explicit_policy = match explicit {
            "teacher_prune" => PolicyMaskPolicy::TeacherPrune,
            "all_legal" => PolicyMaskPolicy::AllLegal,
            other => bail!("--policy-mask-policy 非法 `{other}`（只认 teacher_prune / all_legal）"),
        };
        if explicit_policy != declared_policy {
            bail!(
                "--policy-mask-policy `{explicit}` ≠ policy sidecar mask_policy `{declared}`（掩码即训练分布，运行时不静默换掩码；L1-019）"
            );
        }
    }
    if let Some(declared_features) = card.get("features_mode").and_then(|v| v.as_str()) {
        if declared_features != cfg_features_mode {
            bail!(
                "--policy-features-mode `{cfg_features_mode}` ≠ policy sidecar features_mode `{declared_features}`（特征口径即训练分布，L1-019）"
            );
        }
    }
    if declared_policy == PolicyMaskPolicy::TeacherPrune {
        let prune = card
            .get("teacher_prune")
            .and_then(|v| v.as_object())
            .ok_or_else(|| {
                anyhow!("policy sidecar 为 teacher_prune 掩码但缺 teacher_prune 配方（max_actions/gather_threshold）")
            })?;
        let card_max = prune
            .get("max_actions")
            .and_then(|v| v.as_u64())
            .ok_or_else(|| anyhow!("policy sidecar teacher_prune.max_actions 缺失/类型错"))?
            as usize;
        let card_gather = prune
            .get("gather_threshold")
            .and_then(|v| v.as_f64())
            .ok_or_else(|| anyhow!("policy sidecar teacher_prune.gather_threshold 缺失/类型错"))?;
        if cfg_prune_max_actions != card_max {
            bail!(
                "--policy-prune-max-actions {cfg_prune_max_actions} ≠ sidecar teacher_prune.max_actions {card_max}（掩码即训练分布；L1-019 / ADR-242 §4.4）"
            );
        }
        if (cfg_prune_gather_threshold - card_gather).abs() > f64::EPSILON {
            bail!(
                "--policy-prune-gather-threshold {cfg_prune_gather_threshold} ≠ sidecar teacher_prune.gather_threshold {card_gather}（掩码即训练分布；L1-019 / ADR-242 §4.4）"
            );
        }
    }
    Ok(declared_policy)
}

/// 计算冻结集 + 评估报告（不落盘；--selftest 双跑比对用）。
pub fn compute_advisor_eval(cfg: &AdvisorEvalConfig) -> Result<EvalRunOutput> {
    let opponent_kind = OpponentSamplerKind::parse(&cfg.opponent_sampler).ok_or_else(|| {
        anyhow!(
            "opponent_sampler 非法 `{}`（只认 random/aggressive/conservative）",
            cfg.opponent_sampler
        )
    })?;
    let db = Db::open(&cfg.db_path)
        .with_context(|| format!("打开种子库失败: {}", cfg.db_path.display()))?;
    let bundle = build_frozen_bundle(
        &cfg.pool,
        &cfg.pool_bytes,
        &db,
        &cfg.db_path,
        cfg.games,
        cfg.decisions,
        cfg.seed,
        cfg.source_agent0.as_deref(),
        cfg.source_agent1.as_deref(),
    )?;
    let frozen_json = serde_json::to_string(&bundle)? + "\n";
    // ADR-487 Batch B：belief 臂上下文（合法域来自种子库；先验可选，缺省显式降级）。
    let belief_ctx: Option<BeliefEvalCtx> = if cfg
        .arms
        .iter()
        .any(|a| a.kind == "belief" || a.kind == "belief_policy")
    {
        let domain = crate::world_sampler::build_belief_domain(&db, &bundle.meta.db_hash)?;
        let (prior, prior_version) = match &cfg.belief_prior {
            Some(p) => {
                let path = ai_bench::resolve_input(p);
                let raw = std::fs::read_to_string(&path)
                    .with_context(|| format!("读取 belief_prior 失败: {}", path.display()))?;
                let bundle_prior = PriorBundle::from_json(&raw).map_err(|issues| {
                    let first = issues
                        .first()
                        .map(|i| format!("{}: {}", i.code, i.message))
                        .unwrap_or_default();
                    anyhow!("belief_prior 校验失败（{} 条问题；首个: {first}）", issues.len())
                })?;
                let schema = bundle_prior.schema_version.clone();
                let hash = manifest::fnv1a64(raw.as_bytes());
                (
                    Some(std::sync::Arc::new(bundle_prior)),
                    Some(format!("{schema}@{hash:016x}")),
                )
            }
            None => (None, None),
        };
        Some(BeliefEvalCtx {
            domain: std::sync::Arc::new(domain),
            prior,
            anchors: VersionAnchors {
                engine_rev: bundle.meta.engine_rev.clone(),
                rules_hash: bundle.meta.rule_hash.clone(),
                db_hash: bundle.meta.db_hash.clone(),
                prior_version,
                calibration_version: None,
            },
        })
    } else {
        None
    };
    // policy / belief_policy 臂上下文：仅加载一份客户端（Arc 共享），每决策点按重放可见性写曝光快照。
    let has_policy_arm = cfg.arms.iter().any(|a| a.kind == "policy");
    let has_belief_policy_arm = cfg.arms.iter().any(|a| a.kind == "belief_policy");
    let mut policy_notes: Vec<String> = Vec::new();
    let mut policy_degradation: Option<String> = None;
    let policy_ctx: Option<PolicyEvalCtx> = if has_policy_arm || has_belief_policy_arm {
        let raw_path = cfg
            .policy_net
            .as_ref()
            .ok_or_else(|| anyhow!("包含 policy / belief_policy 臂但未提供 --policy-net（policy 头 ONNX）"))?;
        let path = ai_bench::resolve_input(raw_path);
        let dim = battle_core::state_encoder::StateEncoder::K_TOTAL_DIMENSION;
        let slots = battle_core::models::battle_action::ACTION_SLOT_COUNT as usize;
        let client = TractPolicyNetClient::load_checked(&path.to_string_lossy(), dim, slots)
            .map_err(|e| anyhow!("policy 网加载失败 {}: {e}", path.display()))?;
        let features_mode = match cfg.policy_features_mode.as_str() {
            "observed" => ValueNetFeatureMode::Observed,
            "omniscient" => ValueNetFeatureMode::Omniscient,
            other => bail!("policy_features_mode 非法 `{other}`（只认 observed / omniscient）"),
        };
        let rollout_mode = PolicyRolloutMode::parse(&cfg.policy_rollout_policy).ok_or_else(|| {
            anyhow!(
                "policy_rollout_policy 非法 `{}`（只认 heuristic / student）",
                cfg.policy_rollout_policy
            )
        })?;
        // sidecar 单源校验（ADR-505 §15）：mask_policy / features_mode / teacher_prune
        // 必须与运行口径一致（L1-019 不静默换掩码/分布）；engine_rule_hash 绑定如实记录。
        let sidecar = path.with_extension("model_card.json");
        let card_text = std::fs::read_to_string(&sidecar).with_context(|| {
            format!(
                "读取 policy sidecar 失败: {}（应由 export_student_policy_onnx.py 产出，含 mask_policy/teacher_prune/features_mode/engine_rule_hash）",
                sidecar.display()
            )
        })?;
        let card: Value = serde_json::from_str(&card_text)
            .with_context(|| format!("policy sidecar 解析失败: {}", sidecar.display()))?;
        let mask_policy = resolve_policy_mask_policy(
            &card,
            cfg.policy_mask_policy.as_deref(),
            &cfg.policy_features_mode,
            cfg.policy_prune_max_actions,
            cfg.policy_prune_gather_threshold,
        )?;
        let mask_label = match mask_policy {
            PolicyMaskPolicy::TeacherPrune => "teacher_prune",
            PolicyMaskPolicy::AllLegal => "all_legal",
        };
        let declared_engine_hash = card
            .get("engine_rule_hash")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let engine_hash_bound = !declared_engine_hash.is_empty()
            && declared_engine_hash == bundle.meta.engine_source_hash;
        let file_hash = manifest::hash_file(&path).unwrap_or_else(|_| "unreadable".into());
        let prune_desc = match mask_policy {
            PolicyMaskPolicy::TeacherPrune => format!(
                "prune=({}, {})",
                cfg.policy_prune_max_actions, cfg.policy_prune_gather_threshold
            ),
            PolicyMaskPolicy::AllLegal => "prune=all_legal（忽略 ActionPruner）".to_string(),
        };
        let prior_desc = format!(
            "w={}（PUCT，ADR-511 S0），features_mode={}，mask_policy={}，{}，model={}，file_hash={}，sidecar_engine_rule_hash={}，engine_hash_bound={}",
            cfg.policy_prior_weight,
            cfg.policy_features_mode,
            mask_label,
            prune_desc,
            path.file_name().and_then(|n| n.to_str()).unwrap_or("?"),
            file_hash,
            if declared_engine_hash.is_empty() { "缺失" } else { declared_engine_hash },
            engine_hash_bound,
        );
        if has_policy_arm {
            let mut note = format!(
                "policy 臂口径：根层 PolicyPrior（{prior_desc}）；只进 L1 搜索根层软先验（价值层/博弈层未改）；搜索状态仍为冻结集 v1 全知口径（与同迭代 mcts 臂相同），仅先验特征走 observed/曝光口径（重放可见性）"
            );
            match rollout_mode {
                PolicyRolloutMode::Heuristic => {
                    note.push_str("——单变量对照：mcts_<N> vs policy_<N> 只差根层先验");
                }
                PolicyRolloutMode::Student => {
                    note.push_str("；ADR-511 S0-2（候选②）：己方 rollout=student policy（同网/同 features_mode/同根曝光快照；合法动作 strict argmax；确定性不消费 RNG）——与 S0 批 policy_100（heuristic rollout）只差 rollout 一项；本轮 mcts_<N> 臂未改 rollout，不与 policy_<N> 构成单变量对照");
                }
            }
            policy_notes.push(note);
        }
        if has_belief_policy_arm {
            policy_notes.push(format!(
                "belief_policy 臂口径：observed 信念世界（K 世界均分预算；世界状态由公开观测采样）内挂根层 PolicyPrior（{prior_desc}，heuristic rollout 固定）；只进根层 PUCT 选择公式（不写 Q/visits）；先验特征走 observed/曝光快照、世界与先验均不读隐藏真值；与同迭代同 K 的 belief_<N>_k<K> 臂共用世界采样种子（只差根层先验）"
            ));
        }
        if !engine_hash_bound {
            policy_degradation = Some(format!(
                "policy_prior_rule_hash_unverified: 模型侧车 engine_rule_hash={}（当前 engine_source_hash={}；规则指纹未绑定，仅作单变量诊断，不作部署闸）",
                if declared_engine_hash.is_empty() { "缺失" } else { declared_engine_hash },
                bundle.meta.engine_source_hash,
            ));
        }
        Some(PolicyEvalCtx {
            client: std::sync::Arc::new(client),
            pruner: ActionPruner::new(
                cfg.policy_prune_max_actions,
                cfg.policy_prune_gather_threshold,
            ),
            mask_policy,
            prior_weight: cfg.policy_prior_weight,
            features_mode,
            rollout_mode,
            rollout_stats: std::sync::Arc::new(StudentRolloutStats::new()),
        })
    } else {
        None
    };
    let oracle_value_mode = match cfg.oracle_value_mode.as_str() {
        "leaf" => ValueMode::LeafOnly,
        "hybrid" => ValueMode::HybridRollout,
        other => bail!("--oracle-value-mode 非法 `{other}`（只认 leaf / hybrid）"),
    };
    let oracle_value: Option<OracleValueCtx> = if let Some(p) = &cfg.oracle_value_net {
        let path = ai_bench::resolve_input(p);
        let path_label = path.to_string_lossy().to_string();
        let dim = battle_core::state_encoder::StateEncoder::K_TOTAL_DIMENSION;
        let client = TractValueNetClient::load_checked(&path_label, dim)
            .map_err(|e| anyhow!("oracle 价值网加载失败（{path_label}）: {e}"))?;
        Some(OracleValueCtx {
            evaluator: StateValueEvaluator::new(Box::new(client), None),
            mode: oracle_value_mode,
            path_label,
        })
    } else {
        None
    };
    // S2 首片：script_prior 臂上下文（队伍绑定 gamescript 骨架；缺省权重来自 CLI/config）。
    let script_ctx: Option<ScriptPriorCtx> = if cfg
        .arms
        .iter()
        .any(|a| a.kind == "script_prior")
    {
        Some(ScriptPriorCtx::from_pool(&cfg.pool, cfg.script_prior_weight)?)
    } else {
        None
    };
    let mut report = evaluate_frozen_with_script_prior(
        &bundle,
        cfg.oracle_iters,
        cfg.rollout_turns,
        &cfg.arms,
        cfg.threads,
        &frozen_json,
        belief_ctx.as_ref(),
        policy_ctx.as_ref(),
        script_ctx.as_ref(),
        opponent_kind,
        cfg.oracle_replicates,
        cfg.oracle_seed_salt,
        cfg.oracle_root_min_visits,
        oracle_value.as_ref(),
        cfg.arm_root_stats,
    )?;
    for note in policy_notes {
        report.notes.push(note);
    }
    if let Some(deg) = policy_degradation {
        report.degradations.push(deg);
    }
    let report_json = serde_json::to_string_pretty(&report)? + "\n";
    let markdown = render_markdown(&report);
    Ok(EvalRunOutput {
        bundle,
        report,
        frozen_json,
        report_json,
        markdown,
    })
}

pub fn write_outputs(out_dir: &Path, seed: u32, out: &EvalRunOutput) -> Result<(PathBuf, PathBuf, PathBuf)> {
    write_outputs_tagged(out_dir, seed, None, out)
}

/// [write_outputs] 变体：带 `tag` 时文件名插入标签（如 `advisor_eval_belief_seed20261215.*`，
/// 冻结集写 `advisor_frozen_belief_v1.json`），避免覆盖既有 ADR-486 基线产物。
pub fn write_outputs_tagged(
    out_dir: &Path,
    seed: u32,
    tag: Option<&str>,
    out: &EvalRunOutput,
) -> Result<(PathBuf, PathBuf, PathBuf)> {
    std::fs::create_dir_all(out_dir)
        .with_context(|| format!("创建输出目录失败: {}", out_dir.display()))?;
    let infix = match tag {
        Some(t) if !t.is_empty() => format!("_{t}"),
        _ => String::new(),
    };
    let frozen_path = out_dir.join(format!("advisor_frozen{infix}_v1.json"));
    let report_path = out_dir.join(format!("advisor_eval{infix}_seed{seed}.json"));
    let md_path = out_dir.join(format!("advisor_eval{infix}_seed{seed}.md"));
    std::fs::write(&frozen_path, &out.frozen_json)?;
    std::fs::write(&report_path, &out.report_json)?;
    std::fs::write(&md_path, &out.markdown)?;
    Ok((frozen_path, report_path, md_path))
}

/// 同参数双跑逐字节一致（冻结集 JSON + 报告 JSON + Markdown）。
pub fn self_test(cfg: &AdvisorEvalConfig) -> Result<()> {
    let a = compute_advisor_eval(cfg)?;
    let b = compute_advisor_eval(cfg)?;
    for (label, x, y) in [
        ("frozen_json", &a.frozen_json, &b.frozen_json),
        ("report_json", &a.report_json, &b.report_json),
        ("markdown", &a.markdown, &b.markdown),
    ] {
        if x != y {
            let pos = x
                .bytes()
                .zip(y.bytes())
                .position(|(p, q)| p != q)
                .unwrap_or(x.len().min(y.len()));
            bail!("selftest 失败（{label}）：同参数双跑不一致（首个差异字节 {pos}）");
        }
    }
    Ok(())
}

// ─────────────── ADR-511 复盘卡：决策点局面摘要（human_audit_cards 消费） ───────────────
//
// 把重放出的引擎态压缩成人类可读摘要（人审复盘卡的「局面」区数据源）。只读导出，
// 不参与任何评估/决策；全知口径（上帝视角复盘），卡片侧显式标注。

/// 单只精灵摘要（在场宠附技能冷却）。
#[derive(Debug, Clone, Serialize)]
pub struct PetSummaryOut {
    pub name: String,
    pub current_hp: i32,
    pub max_hp: i32,
    pub energy: i32,
    pub energy_cap: i32,
    pub is_active: bool,
    pub fainted: bool,
    /// 状态效果（`类型 Debug 名 ×层数`；卡片侧按需映射中文）。
    pub status_effects: Vec<String>,
    /// 在场宠技能冷却（技能名 → 剩余回合；0 = 本回合可用，原样导出不猜不造）。
    pub cooldowns: BTreeMap<String, i32>,
}

/// 单侧摘要。
#[derive(Debug, Clone, Serialize)]
pub struct SideSummaryOut {
    pub active: Option<PetSummaryOut>,
    pub bench: Vec<PetSummaryOut>,
    pub alive: usize,
}

/// 决策点局面摘要。
#[derive(Debug, Clone, Serialize)]
pub struct StateSummaryOut {
    pub turn: i32,
    /// 天气（Debug 名；卡片侧映射中文）。
    pub weather: String,
    pub weather_turns: i32,
    pub sides: [SideSummaryOut; 2],
}

fn summarize_pet(pet: &battle_core::models::pet_battle_state::PetBattleState, is_active: bool) -> PetSummaryOut {
    let cooldowns = if is_active {
        pet.skill_cooldowns
            .iter()
            .map(|(k, v)| (k.clone(), *v))
            .collect::<BTreeMap<_, _>>()
    } else {
        BTreeMap::new()
    };
    PetSummaryOut {
        name: pet.spec.name.clone(),
        current_hp: pet.current_hp,
        max_hp: pet.max_hp,
        energy: pet.energy,
        energy_cap: pet.energy_cap,
        is_active,
        fainted: pet.current_hp <= 0,
        status_effects: pet
            .status_effects
            .iter()
            .map(|se| format!("{:?}×{}", se.r#type, se.stacks))
            .collect(),
        cooldowns,
    }
}

/// 决策点局面摘要（ADR-511 复盘卡数据源；纯读导出，零行为改动）。
pub fn summarize_state(state: &BattleState) -> StateSummaryOut {
    let summarize_side = |side: &battle_core::models::battle_state::BattleSide| -> SideSummaryOut {
        let active = side
            .pets
            .get(side.current_idx)
            .map(|p| summarize_pet(p, true));
        let bench = side
            .pets
            .iter()
            .enumerate()
            .filter(|(i, _)| *i != side.current_idx)
            .map(|(_, p)| summarize_pet(p, false))
            .collect();
        SideSummaryOut {
            active,
            bench,
            alive: side.pets.iter().filter(|p| p.current_hp > 0).count(),
        }
    };
    StateSummaryOut {
        turn: state.turn,
        weather: format!("{:?}", state.weather),
        weather_turns: state.weather_turns,
        sides: [summarize_side(&state.sides[0]), summarize_side(&state.sides[1])],
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::ai_bench::{AgentDef, PetDef, PoolConfig, TeamDef};

    fn test_pool() -> PoolConfig {
        let pets = vec![
            PetDef {
                name: "草苗".into(),
                form_uid: None,
                form_name: None,
                trait_name: None,
                skills: vec!["飞叶快刀".into(), "撞击".into(), "护盾".into()],
                leader_forms: vec![],
                leader_trait_name: None,
                nature_name: None,
                ivs: None,
            },
            PetDef {
                name: "水苗".into(),
                form_uid: None,
                form_name: None,
                trait_name: None,
                skills: vec!["水枪".into(), "撞击".into()],
                leader_forms: vec![],
                leader_trait_name: None,
                nature_name: None,
                ivs: None,
            },
            PetDef {
                name: "火苗".into(),
                form_uid: None,
                form_name: None,
                trait_name: None,
                skills: vec!["火花".into(), "撞击".into()],
                leader_forms: vec![],
                leader_trait_name: None,
                nature_name: None,
                ivs: None,
            },
        ];
        let team = TeamDef {
            id: "test_team".into(),
            label: Some("测试队".into()),
            source: Some("hand".into()),
            note: None,
            resonance_magic: None,
            script_skeleton: None,
            pets,
        };
        let mk_agent = |id: &str| AgentDef {
            id: id.into(),
            kind: "rule_based".into(),
            label: None,
            tier: None,
            epsilon: None,
            iterations: None,
            of: None,
            team: None,
            template: None,
            variant: None,
            script_turns: None,
            batch_len: None,
            rollout_turns: None,
            world_policy: None,
            category: None,
            model: None,
            skeleton: None,
            rollout_policy: None,
            frontier_heuristics: None,
            belief_k: None,
            belief_visibility: None,
            nash_rollouts_per_cell: None,
            bounded_budget: None,
            bounded_kappa: None,
            bounded_min_samples: None,
            bounded_margin: None,
            bounded_state_conditional: None,
        };
        PoolConfig {
            version: 1,
            name: Some("advisor-eval-test".into()),
            db: None,
            notes: vec![],
            corpus: None,
            teams: vec![team],
            self_agents: vec![mk_agent("self_rule")],
            opponents: vec![mk_agent("rule_based")],
            bench_teams: vec!["test_team".into()],
            rollout_turns: Some(5),
            hidden_world: None,
        }
    }

    fn write_test_db() -> (tempfile::TempDir, PathBuf, Db) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("seed.sqlite");
        crate::db::test_support::write_test_db(&path);
        let db = Db::open(&path).unwrap();
        (dir, path, db)
    }

    #[test]
    fn frozen_roundtrip_replay_and_determinism() {
        let (_dir, db_path, db) = write_test_db();
        let pool = test_pool();
        let bytes = serde_json::to_vec(&pool).unwrap();
        let a = build_frozen_bundle(
            &pool,
            &bytes,
            &db,
            &db_path,
            2,
            6,
            42,
            None,
            None,
        )
        .unwrap();
        let b = build_frozen_bundle(
            &pool,
            &bytes,
            &db,
            &db_path,
            2,
            6,
            42,
            None,
            None,
        )
        .unwrap();
        assert_eq!(a.schema, SCHEMA_FROZEN);
        assert!(!a.source_games.is_empty(), "至少应有 1 局可用源对局");
        assert!(!a.decisions.is_empty(), "应选出冻结决策点");
        assert_eq!(
            serde_json::to_string(&a).unwrap(),
            serde_json::to_string(&b).unwrap(),
            "同参数冻结集必须逐字节一致"
        );
        // 序列化往返 + 所有选中决策点可重放匹配。
        let rt: FrozenBundle = serde_json::from_str(&serde_json::to_string(&a).unwrap()).unwrap();
        let states = collect_selected_states(&rt).unwrap();
        assert_eq!(states.len(), rt.decisions.len());
        assert!(states.iter().all(|s| !s.decision.legal_actions.is_empty()));
        // 冻结文件可被写入 JSON（无不可序列化字段）。
        let s = serde_json::to_string_pretty(&a).unwrap();
        assert!(s.contains("advisor_frozen/v1"));
    }

    /// ADR-511 S0-1 前置：`arm_root_stats` 开 = mcts 臂行带根层逐动作统计（visits
    /// 覆盖全部根层动作）；关 = 报告无 `root_actions` 键（旧报告字节兼容）。
    #[test]
    fn arm_root_stats_flag_exports_and_default_off() {
        let (_dir, db_path, db) = write_test_db();
        let pool = test_pool();
        let bytes = serde_json::to_vec(&pool).unwrap();
        let bundle = build_frozen_bundle(&pool, &bytes, &db, &db_path, 2, 4, 13, None, None).unwrap();
        let frozen_json = serde_json::to_string_pretty(&bundle).unwrap();
        let arms = ArmSpec::parse_list("mcts_5").unwrap();
        let on = evaluate_frozen(
            &bundle, 20, 5, &arms, 2, &frozen_json, None, None, OpponentSamplerKind::Random, 1, 0, 0, None, true,
        )
        .unwrap();
        let off = evaluate_frozen(
            &bundle, 20, 5, &arms, 2, &frozen_json, None, None, OpponentSamplerKind::Random, 1, 0, 0, None, false,
        )
        .unwrap();
        assert!(on.manifest.arm_root_stats);
        assert!(!off.manifest.arm_root_stats);
        let row = &on.rows[0];
        let arm = &row.arms["mcts_5"];
        let stats = arm.root_actions.as_ref().expect("开 = root_actions 必须存在");
        assert!(!stats.is_empty(), "mcts 臂必须有根层统计");
        for st in stats {
            assert!(st.visits >= 1, "根层铺满后每动作 ≥1 次真实访问");
            assert!(
                row.legal_count == 0
                    || bundle.decisions.iter().any(|d| d
                        .legal_actions
                        .iter()
                        .any(|a| a.action_id == st.action_id)),
                "统计动作 {} 必须在冻结合法集内（L1-019）",
                st.action_id
            );
        }
        let total_visits: u32 = stats.iter().map(|s| s.visits).sum();
        assert!(total_visits >= stats.len() as u32, "visits 总和 ≥ 根层数");
        // 关 = 序列化产物里不出现 root_actions 键（与旧报告字节兼容）
        let off_json = serde_json::to_string(&off).unwrap();
        assert!(!off_json.contains("root_actions"), "关 = 报告无 root_actions 键");
        assert!(off.rows[0].arms["mcts_5"].root_actions.is_none());
        let on_json = serde_json::to_string(&on).unwrap();
        assert!(on_json.contains("root_actions"), "开 = 报告含 root_actions");
    }

    /// ADR-511 复盘卡数据源：summarize_state 对重放出的决策态产出双侧摘要
    /// （在场宠 HP/能量/状态/冷却，后备在场标记，天气回合）。
    #[test]
    fn summarize_state_reports_both_sides_and_active_pet() {
        let (_dir, db_path, db) = write_test_db();
        let pool = test_pool();
        let bytes = serde_json::to_vec(&pool).unwrap();
        let bundle = build_frozen_bundle(&pool, &bytes, &db, &db_path, 2, 4, 7, None, None).unwrap();
        let mut seen = 0usize;
        let game = &bundle.source_games[0];
        replay_frozen_game(game, &bundle.global_pool, |visit| {
            let s = summarize_state(visit.state);
            assert_eq!(s.turn, visit.turn);
            for side in &s.sides {
                let active = side.active.as_ref().expect("每侧必有在场宠");
                assert!(active.is_active);
                assert!(active.max_hp > 0);
                assert!(active.current_hp >= 0 && active.current_hp <= active.max_hp);
                assert!(side.alive >= 1);
                assert_eq!(
                    side.alive,
                    side.bench
                        .iter()
                        .filter(|p| !p.fainted)
                        .chain(side.active.iter().filter(|p| !p.fainted))
                        .count(),
                    "alive = 全队存活数"
                );
            }
            seen += 1;
            Ok(())
        })
        .unwrap();
        assert!(seen > 0, "测试夹具应至少访问一个决策点");
    }

    #[test]
    fn evaluate_report_reproducible_and_oracle_self_consistent() {
        let (_dir, db_path, db) = write_test_db();
        let pool = test_pool();
        let bytes = serde_json::to_vec(&pool).unwrap();
        let bundle = build_frozen_bundle(&pool, &bytes, &db, &db_path, 2, 4, 7, None, None).unwrap();
        let frozen_json = serde_json::to_string_pretty(&bundle).unwrap();
        let arms = ArmSpec::parse_list("rule,mcts_5").unwrap();
        let r1 = evaluate_frozen(
            &bundle, 20, 5, &arms, 2, &frozen_json, None, None, OpponentSamplerKind::Random, 1, 0, 0, None, false,
        )
        .unwrap();
        let r2 = evaluate_frozen(
            &bundle, 20, 5, &arms, 2, &frozen_json, None, None, OpponentSamplerKind::Random, 1, 0, 0, None, false,
        )
        .unwrap();
        assert_eq!(
            serde_json::to_string(&r1).unwrap(),
            serde_json::to_string(&r2).unwrap(),
            "同参数评估报告必须逐字节一致（与线程无关）"
        );
        assert_eq!(r1.schema, SCHEMA_EVAL);
        assert_eq!(r1.rows.len(), bundle.decisions.len());
        assert_eq!(r1.arms.len(), 2);
        for row in &r1.rows {
            assert!(row.oracle.best_action_id.is_some(), "每个合法决策点应有 oracle 最优");
            for (_, a) in &row.arms {
                assert!(a.valid, "rule/mcts 应给出合法动作");
            }
        }
        // top1 比例在 [0,1]，regret 非负。
        for arm in &r1.arms {
            if let Some(rate) = arm.overall.top1.rate {
                assert!((0.0..=1.0).contains(&rate));
            }
            if let Some(m) = arm.overall.regret.mean {
                assert!(m >= 0.0);
            }
        }
        let md = render_markdown(&r1);
        assert!(md.contains("L1 基线"));
        assert!(md.contains("mcts_5"));
    }

    #[test]
    fn oracle_q_requires_positive_visits() {
        let rows = vec![
            ActionValueOut {
                action_id: "a".into(),
                visits: 0,
                q: 0.0,
            },
            ActionValueOut {
                action_id: "b".into(),
                visits: 2,
                q: 0.75,
            },
        ];
        assert_eq!(oracle_q_for(&rows, "a"), None, "缺统计动作不得按 q=0 计 regret/top1");
        assert_eq!(oracle_q_for(&rows, "b"), Some(0.75));
        assert_eq!(oracle_q_for(&rows, "zzz"), None);
    }

    #[test]
    fn parse_arm_spec_rejects_invalid() {
        assert!(ArmSpec::parse_list("rule,mcts_50").is_ok());
        assert!(ArmSpec::parse_list("rule,mcts_0").is_err());
        assert!(ArmSpec::parse_list("mystery").is_err());
        assert!(ArmSpec::parse_list("").is_err());
        // ADR-487 Batch B：belief 臂解析
        let arms = ArmSpec::parse_list("belief_100_k1,belief_100_k3").unwrap();
        assert_eq!(arms.len(), 2);
        assert_eq!(arms[0].kind, "belief");
        assert_eq!(arms[0].iterations, Some(100));
        assert_eq!(arms[0].belief_k, Some(1));
        assert_eq!(arms[1].belief_k, Some(3));
        assert!(ArmSpec::parse_list("belief_100").is_err());
        assert!(ArmSpec::parse_list("belief_0_k2").is_err());
        assert!(ArmSpec::parse_list("belief_100_k0").is_err());
        assert!(ArmSpec::parse_list("belief_100_k99").is_err());
        // RM-AI-021 observed-consistent 强搜索：belief_policy 臂解析
        let bp = ArmSpec::parse_list("belief_policy_25_k2").unwrap();
        assert_eq!(bp[0].kind, "belief_policy");
        assert_eq!(bp[0].iterations, Some(25));
        assert_eq!(bp[0].belief_k, Some(2));
        assert!(ArmSpec::parse_list("belief_policy_25").is_err());
        assert!(ArmSpec::parse_list("belief_policy_0_k1").is_err());
        assert!(ArmSpec::parse_list("belief_policy_25_k33").is_err());
        // S2 首片：script_prior 臂解析（默认权重 / 显式 _w<W> / 非法拒绝）
        let sp = ArmSpec::parse_list("script_prior_50,script_prior_50_w0.35").unwrap();
        assert_eq!(sp.len(), 2);
        assert_eq!(sp[0].kind, "script_prior");
        assert_eq!(sp[0].iterations, Some(50));
        assert_eq!(sp[0].plan_prior_weight, None);
        assert_eq!(sp[1].plan_prior_weight, Some(0.35));
        assert!(ArmSpec::parse_list("script_prior_50_w-0.1").is_err());
        assert!(ArmSpec::parse_list("script_prior_50_wabc").is_err());
        assert!(ArmSpec::parse_list("script_prior_0").is_err());
        assert!(ArmSpec::parse_list("script_prior_50_extra").is_err());
    }

    /// S2 首片：`script_prior` 臂可用性冒烟——与同迭代 mcts 同配置、同报告可复现；
    /// 队伍有脚本时应用根层剧本先验（来源=gamescript），无脚本时回退无先验并显式计数。
    #[test]
    fn script_prior_arm_evaluates_and_counts_missing_script_fallback() {
        let (_dir, db_path, db) = write_test_db();
        let pool = test_pool();
        let bytes = serde_json::to_vec(&pool).unwrap();
        let bundle = build_frozen_bundle(&pool, &bytes, &db, &db_path, 2, 4, 11, None, None).unwrap();
        let frozen_json = serde_json::to_string_pretty(&bundle).unwrap();
        let skeleton: AuthoredSkeletonEntry = serde_json::from_value(json!({
            "id": "test_script",
            "name": "测试脚本",
            "provenance": "authored",
            "vocab_version": "v",
            "fingerprint": [],
            "steps": [{
                "goal": "attack",
                "actions": [{"type": "skill", "ref": 9001}]
            }]
        }))
        .unwrap();
        let mut team_scripts = HashMap::new();
        team_scripts.insert("test_team".to_string(), skeleton);
        let mut skill_names = HashMap::new();
        // 测试夹具里当前合法技能只有「聚能」（其余技能能量不足）；映射到聚能确保先验真实命中。
        skill_names.insert(9001u64, "聚能".to_string());
        let ctx = ScriptPriorCtx {
            team_scripts,
            skill_names,
            default_weight: ROOT_PLAN_PRIOR_WEIGHT,
            warnings: Vec::new(),
        };
        let arms = ArmSpec::parse_list("mcts_5,script_prior_5,script_prior_5_w0.5").unwrap();
        let r1 = evaluate_frozen_with_script_prior(
            &bundle,
            20,
            5,
            &arms,
            2,
            &frozen_json,
            None,
            None,
            Some(&ctx),
            OpponentSamplerKind::Random,
            1,
            0,
            0,
            None,
            false,
        )
        .unwrap();
        let r2 = evaluate_frozen_with_script_prior(
            &bundle,
            20,
            5,
            &arms,
            2,
            &frozen_json,
            None,
            None,
            Some(&ctx),
            OpponentSamplerKind::Random,
            1,
            0,
            0,
            None,
            false,
        )
        .unwrap();
        assert_eq!(
            serde_json::to_string(&r1).unwrap(),
            serde_json::to_string(&r2).unwrap(),
            "含 script_prior 臂的同参数评估报告必须逐字节一致（与线程无关）"
        );
        let sp = r1.arms.iter().find(|a| a.id == "script_prior_5").unwrap();
        assert_eq!(sp.kind, "script_prior");
        assert_eq!(sp.plan_prior_weight, None);
        let sp_w = r1.arms.iter().find(|a| a.id == "script_prior_5_w0.5").unwrap();
        assert_eq!(sp_w.plan_prior_weight, Some(0.5));
        assert!(
            r1.notes.iter().any(|n| n.contains("script_prior 臂口径")),
            "script_prior 臂口径必须在 notes 留痕"
        );
        assert!(
            r1.notes.iter().any(|n| n.contains("来源=gamescript")),
            "来源标记必须在 notes 留痕"
        );
        // 有骨架的决策必须真正命中先验槽位（applied > 0）；防止技能名映射静默全灭时
        // 臂退化成与 mcts 对照相同却不自知。
        let prior_note = r1
            .notes
            .iter()
            .find(|n| n.contains("script_prior 臂口径"))
            .expect("script_prior notes");
        let applied: usize = prior_note
            .split("applied=")
            .nth(1)
            .and_then(|s| s.split_whitespace().next())
            .and_then(|s| s.parse().ok())
            .unwrap_or(0);
        assert!(
            applied > 0,
            "队伍有骨架时 script_prior 必须先验命中（applied>0）: {prior_note}"
        );
        for row in &r1.rows {
            let a = row.arms.get("script_prior_5").unwrap();
            assert!(a.valid, "script_prior 臂应给合法动作");
            let b = row.arms.get("script_prior_5_w0.5").unwrap();
            assert!(b.valid, "script_prior 臂应给合法动作");
        }

        // 缺脚本：回退无先验并显式计数（不静默）；不得报错中断。
        let empty_ctx = ScriptPriorCtx {
            team_scripts: HashMap::new(),
            skill_names: HashMap::new(),
            default_weight: ROOT_PLAN_PRIOR_WEIGHT,
            warnings: Vec::new(),
        };
        let arms_script = ArmSpec::parse_list("script_prior_5").unwrap();
        let r_missing = evaluate_frozen_with_script_prior(
            &bundle,
            20,
            5,
            &arms_script,
            2,
            &frozen_json,
            None,
            None,
            Some(&empty_ctx),
            OpponentSamplerKind::Random,
            1,
            0,
            0,
            None,
            false,
        )
        .unwrap();
        assert!(
            r_missing
                .degradations
                .iter()
                .any(|d| d.starts_with("script_prior_missing_script:")),
            "缺脚本回退必须显式登记 degradation: {:?}",
            r_missing.degradations
        );
        assert!(
            r_missing
                .notes
                .iter()
                .any(|n| n.contains("fallback_no_script=") && !n.contains("fallback_no_script=0 ")),
            "缺脚本回退必须在 notes 计数: {:?}",
            r_missing.notes
        );

        // 缺 ScriptPriorCtx ⇒ 显式拒绝（不静默无先验）。
        let err = evaluate_frozen(
            &bundle,
            20,
            5,
            &arms_script,
            2,
            &frozen_json,
            None,
            None,
            OpponentSamplerKind::Random,
            1,
            0,
            0,
            None,
            false,
        )
        .unwrap_err();
        assert!(
            err.to_string().contains("ScriptPriorCtx"),
            "缺上下文必须拒绝: {err}"
        );
    }

    #[test]
    fn belief_arm_evaluates_with_observability_and_is_reproducible() {
        let (_dir, db_path, db) = write_test_db();
        let pool = test_pool();
        let bytes = serde_json::to_vec(&pool).unwrap();
        let bundle = build_frozen_bundle(&pool, &bytes, &db, &db_path, 2, 4, 11, None, None).unwrap();
        let frozen_json = serde_json::to_string_pretty(&bundle).unwrap();
        let domain = crate::world_sampler::build_belief_domain(&db, &bundle.meta.db_hash).unwrap();
        let ctx = BeliefEvalCtx {
            domain: std::sync::Arc::new(domain),
            prior: None,
            anchors: VersionAnchors {
                engine_rev: bundle.meta.engine_rev.clone(),
                rules_hash: bundle.meta.rule_hash.clone(),
                db_hash: bundle.meta.db_hash.clone(),
                prior_version: None,
                calibration_version: None,
            },
        };
        let arms = ArmSpec::parse_list("rule,mcts_5,belief_5_k1,belief_5_k3").unwrap();
        let r1 = evaluate_frozen(
            &bundle, 20, 5, &arms, 2, &frozen_json, Some(&ctx), None, OpponentSamplerKind::Random, 1, 0, 0, None, false,
        )
        .unwrap();
        let r2 = evaluate_frozen(
            &bundle, 20, 5, &arms, 2, &frozen_json, Some(&ctx), None, OpponentSamplerKind::Random, 1, 0, 0, None, false,
        )
        .unwrap();
        assert_eq!(
            serde_json::to_string(&r1).unwrap(),
            serde_json::to_string(&r2).unwrap(),
            "含 belief 臂的同参数评估报告必须逐字节一致（与线程无关）"
        );
        assert_eq!(r1.arms.len(), 4);
        let k3 = r1.arms.iter().find(|a| a.id == "belief_5_k3").unwrap();
        assert_eq!(k3.kind, "belief");
        assert_eq!(k3.belief_k, Some(3));
        for row in &r1.rows {
            let a = row.arms.get("belief_5_k3").unwrap();
            assert!(a.valid, "belief 臂应给出合法动作");
            let a1 = row.arms.get("belief_5_k1").unwrap();
            assert!(a1.valid);
        }
        // 非 belief 臂序列化不新增 belief_k 字段（旧报告字节兼容）
        let rule = r1.arms.iter().find(|a| a.id == "rule").unwrap();
        assert!(rule.belief_k.is_none());
        let json = serde_json::to_string(rule).unwrap();
        assert!(!json.contains("belief_k"));
        // E2-B：--arm-root-stats 开启时 belief 臂必须导出根层动作 Q（observed oracle 标签源）。
        let r3 = evaluate_frozen(
            &bundle, 20, 5, &arms, 2, &frozen_json, Some(&ctx), None, OpponentSamplerKind::Random, 1, 0, 0, None, true,
        )
        .unwrap();
        for row in &r3.rows {
            let a = row.arms.get("belief_5_k1").unwrap();
            let stats = a.root_actions.as_ref().expect("belief 臂开启 root stats 必须导出");
            assert!(!stats.is_empty(), "belief 根层动作统计非空");
            for st in stats {
                assert!(st.visits >= 1);
                let d = bundle.decisions.iter().find(|d| d.id == row.id).unwrap();
                assert!(
                    d.legal_actions.iter().any(|x| x.action_id == st.action_id),
                    "belief 根层统计动作必须在冻结合法集内"
                );
            }
        }
    }

    #[test]
    fn belief_policy_arm_evaluates_with_both_contexts_and_is_reproducible() {
        struct ZeroPolicy;
        impl PolicyNetClient for ZeroPolicy {
            fn logits(&self, _features: &[f64]) -> Vec<f64> {
                vec![0.0; 61]
            }
        }
        let (_dir, db_path, db) = write_test_db();
        let pool = test_pool();
        let bytes = serde_json::to_vec(&pool).unwrap();
        let bundle = build_frozen_bundle(&pool, &bytes, &db, &db_path, 2, 4, 11, None, None).unwrap();
        let frozen_json = serde_json::to_string_pretty(&bundle).unwrap();
        let domain = crate::world_sampler::build_belief_domain(&db, &bundle.meta.db_hash).unwrap();
        let belief_ctx = BeliefEvalCtx {
            domain: std::sync::Arc::new(domain),
            prior: None,
            anchors: VersionAnchors {
                engine_rev: bundle.meta.engine_rev.clone(),
                rules_hash: bundle.meta.rule_hash.clone(),
                db_hash: bundle.meta.db_hash.clone(),
                prior_version: None,
                calibration_version: None,
            },
        };
        let policy_ctx = PolicyEvalCtx {
            client: std::sync::Arc::new(ZeroPolicy),
            pruner: ActionPruner::new(64, 8.0),
            mask_policy: PolicyMaskPolicy::AllLegal,
            prior_weight: 1.25,
            features_mode: ValueNetFeatureMode::Observed,
            rollout_mode: PolicyRolloutMode::Heuristic,
            rollout_stats: std::sync::Arc::new(StudentRolloutStats::new()),
        };
        let arms = ArmSpec::parse_list("belief_5_k1,belief_policy_5_k1,belief_policy_5_k3").unwrap();
        assert_eq!(arms[1].kind, "belief_policy");
        let r1 = evaluate_frozen(
            &bundle, 20, 5, &arms, 2, &frozen_json, Some(&belief_ctx), Some(&policy_ctx),
            OpponentSamplerKind::Random, 1, 0, 0, None, false,
        )
        .unwrap();
        let r2 = evaluate_frozen(
            &bundle, 20, 5, &arms, 2, &frozen_json, Some(&belief_ctx), Some(&policy_ctx),
            OpponentSamplerKind::Random, 1, 0, 0, None, false,
        )
        .unwrap();
        assert_eq!(
            serde_json::to_string(&r1).unwrap(),
            serde_json::to_string(&r2).unwrap(),
            "含 belief_policy 臂的同参数评估报告必须逐字节一致（与线程无关）"
        );
        let bp = r1.arms.iter().find(|a| a.id == "belief_policy_5_k1").unwrap();
        assert_eq!(bp.kind, "belief_policy");
        assert_eq!(bp.belief_k, Some(1));
        assert!(
            r1.notes.iter().any(|n| n.contains("belief_policy 臂口径")),
            "belief_policy 臂口径必须在 notes 留痕"
        );
        assert!(
            !r1.notes.iter().any(|n| n.starts_with("policy 臂口径")),
            "仅含 belief_policy 时不得误记全知树 policy 臂说明"
        );
        for row in &r1.rows {
            assert!(row.arms.get("belief_policy_5_k1").unwrap().valid, "belief_policy k1 应给合法动作");
            assert!(row.arms.get("belief_policy_5_k3").unwrap().valid, "belief_policy k3 应给合法动作");
        }
        // 缺 PolicyEvalCtx / 缺 BeliefEvalCtx 都必须被拒（双上下文）。
        let need_policy = ArmSpec::parse_list("belief_policy_5_k1").unwrap();
        let err = evaluate_frozen(
            &bundle, 20, 5, &need_policy, 2, &frozen_json, Some(&belief_ctx), None,
            OpponentSamplerKind::Random, 1, 0, 0, None, false,
        )
        .unwrap_err();
        assert!(err.to_string().contains("PolicyEvalCtx"));
        let err = evaluate_frozen(
            &bundle, 20, 5, &need_policy, 2, &frozen_json, None, Some(&policy_ctx),
            OpponentSamplerKind::Random, 1, 0, 0, None, false,
        )
        .unwrap_err();
        assert!(err.to_string().contains("belief 评估上下文"));
        // observed-consistent 红线：belief_policy 禁止 omniscient 先验特征。
        let omni_ctx = PolicyEvalCtx {
            client: std::sync::Arc::new(ZeroPolicy),
            pruner: ActionPruner::new(64, 8.0),
            mask_policy: PolicyMaskPolicy::AllLegal,
            prior_weight: 1.25,
            features_mode: ValueNetFeatureMode::Omniscient,
            rollout_mode: PolicyRolloutMode::Heuristic,
            rollout_stats: std::sync::Arc::new(StudentRolloutStats::new()),
        };
        let err = evaluate_frozen(
            &bundle, 20, 5, &need_policy, 2, &frozen_json, Some(&belief_ctx), Some(&omni_ctx),
            OpponentSamplerKind::Random, 1, 0, 0, None, false,
        )
        .unwrap_err();
        assert!(
            err.to_string().contains("非 observed"),
            "belief_policy 必须拒绝 omniscient 特征口径: {err}"
        );
    }

    #[test]
    fn policy_mask_policy_sidecar_resolution_and_validation() {
        let legacy_card = json!({
            "features_mode": "observed",
            "teacher_prune": {"max_actions": 64, "gather_threshold": 8.0}
        });
        assert_eq!(
            resolve_policy_mask_policy(&legacy_card, None, "observed", 64, 8.0).unwrap(),
            PolicyMaskPolicy::TeacherPrune,
            "旧卡缺 mask_policy 默认 teacher_prune"
        );
        assert!(resolve_policy_mask_policy(&legacy_card, Some("all_legal"), "observed", 64, 8.0).is_err());
        assert!(resolve_policy_mask_policy(&legacy_card, None, "omniscient", 64, 8.0).is_err());
        assert!(resolve_policy_mask_policy(&legacy_card, None, "observed", 63, 8.0).is_err());
        assert!(
            resolve_policy_mask_policy(&legacy_card, None, "observed", 64, 8.5).is_err(),
            "teacher_prune 的 gather 阈值也必须与 sidecar 相等"
        );

        let all_legal_card = json!({
            "features_mode": "observed",
            "teacher_prune": null,
            "mask_policy": "all_legal"
        });
        assert_eq!(
            resolve_policy_mask_policy(&all_legal_card, None, "observed", 64, 8.0).unwrap(),
            PolicyMaskPolicy::AllLegal
        );
        assert_eq!(
            resolve_policy_mask_policy(&all_legal_card, Some("all_legal"), "observed", 1, 99.0).unwrap(),
            PolicyMaskPolicy::AllLegal,
            "all_legal 忽略 pruner 配方"
        );
        assert!(resolve_policy_mask_policy(&all_legal_card, Some("teacher_prune"), "observed", 64, 8.0).is_err());
        assert!(resolve_policy_mask_policy(&json!({"mask_policy": "bogus"}), None, "observed", 64, 8.0).is_err());
    }

    #[test]
    fn policy_arm_parses_and_maps_visibility_reveals() {
        let arms = ArmSpec::parse_list("policy_100,policy_5").unwrap();
        assert_eq!(arms[0].kind, "policy");
        assert_eq!(arms[0].iterations, Some(100));
        assert!(ArmSpec::parse_list("policy_0").is_err());
        assert!(ArmSpec::parse_list("policy_x").is_err());

        let mut vis = ObservedVisibility::default();
        vis.enemy_revealed_skill_slots.insert(
            2,
            [(1usize, "电击".to_string())].into_iter().collect(),
        );
        let r_side0 = reveals_from_visibility(0, &vis);
        assert!(r_side0[1][2][1], "side 0 视角：敌方 = 侧 1，槽 2 技能 1 已揭示");
        assert_eq!(r_side0[0], [[false; 4]; 9], "己方位图不由 visibility 写入");
        assert!(!r_side0[1][2][0], "同槽未揭示技能位保持 false");

        let r_side1 = reveals_from_visibility(1, &vis);
        assert!(r_side1[0][2][1], "side 1 视角：敌方 = 侧 0");
        assert!(!r_side1[1][2][1]);
    }

    #[test]
    fn policy_arm_evaluates_and_is_reproducible() {
        struct ZeroPolicy;
        impl PolicyNetClient for ZeroPolicy {
            fn logits(&self, _features: &[f64]) -> Vec<f64> {
                vec![0.0; 61]
            }
        }
        let (_dir, db_path, db) = write_test_db();
        let pool = test_pool();
        let bytes = serde_json::to_vec(&pool).unwrap();
        let bundle = build_frozen_bundle(&pool, &bytes, &db, &db_path, 2, 4, 13, None, None).unwrap();
        let frozen_json = serde_json::to_string_pretty(&bundle).unwrap();
        let ctx = PolicyEvalCtx {
            client: std::sync::Arc::new(ZeroPolicy),
            pruner: ActionPruner::new(64, 8.0),
            mask_policy: PolicyMaskPolicy::TeacherPrune,
            prior_weight: 1.25,
            features_mode: ValueNetFeatureMode::Observed,
            rollout_mode: PolicyRolloutMode::Heuristic,
            rollout_stats: std::sync::Arc::new(StudentRolloutStats::new()),
        };
        let arms = ArmSpec::parse_list("mcts_5,policy_5").unwrap();
        let r1 = evaluate_frozen(
            &bundle, 20, 5, &arms, 2, &frozen_json, None, Some(&ctx), OpponentSamplerKind::Random, 1, 0, 0, None, false,
        )
        .unwrap();
        let r2 = evaluate_frozen(
            &bundle, 20, 5, &arms, 2, &frozen_json, None, Some(&ctx), OpponentSamplerKind::Random, 1, 0, 0, None, false,
        )
        .unwrap();
        assert_eq!(
            serde_json::to_string(&r1).unwrap(),
            serde_json::to_string(&r2).unwrap(),
            "含 policy 臂的同参数评估报告必须逐字节一致（与线程无关）"
        );
        assert_eq!(r1.arms.len(), 2);
        let p = r1.arms.iter().find(|a| a.id == "policy_5").expect("policy 臂");
        assert_eq!(p.kind, "policy");
        assert_eq!(p.iterations, Some(5));
        for row in &r1.rows {
            assert!(row.arms.get("policy_5").unwrap().valid, "policy 臂应给出合法动作");
        }
    }

    /// ADR-511 S0-2：policy 臂 student rollout 接线 + 显式统计落 notes。
    #[test]
    fn student_rollout_policy_arm_evaluates_and_reports() {
        struct ZeroPolicy;
        impl PolicyNetClient for ZeroPolicy {
            fn logits(&self, _features: &[f64]) -> Vec<f64> {
                vec![0.0; 61]
            }
        }
        let (_dir, db_path, db) = write_test_db();
        let pool = test_pool();
        let bytes = serde_json::to_vec(&pool).unwrap();
        let bundle = build_frozen_bundle(&pool, &bytes, &db, &db_path, 2, 4, 13, None, None).unwrap();
        let frozen_json = serde_json::to_string_pretty(&bundle).unwrap();
        let stats = std::sync::Arc::new(StudentRolloutStats::new());
        let ctx = PolicyEvalCtx {
            client: std::sync::Arc::new(ZeroPolicy),
            pruner: ActionPruner::new(64, 8.0),
            mask_policy: PolicyMaskPolicy::AllLegal,
            prior_weight: 1.25,
            features_mode: ValueNetFeatureMode::Observed,
            rollout_mode: PolicyRolloutMode::Student,
            rollout_stats: stats.clone(),
        };
        let arms = ArmSpec::parse_list("policy_5").unwrap();
        let r = evaluate_frozen(
            &bundle, 20, 5, &arms, 2, &frozen_json, None, Some(&ctx), OpponentSamplerKind::Random, 1, 0, 0, None, false,
        )
        .unwrap();
        assert!(
            r.notes.iter().any(|n| n.contains("student rollout policy")),
            "student rollout 应在 notes 留痕"
        );
        assert!(stats.calls() > 0, "student rollout 应被调用");
        assert_eq!(stats.fallbacks(), 0, "零 logits 是合法 argmax 输入，不应触发 fallback");
        assert!(
            r.degradations.iter().all(|d| !d.starts_with("student_rollout_fallback")),
            "无 fallback 时不得写 degradation"
        );
        let p = r.arms.iter().find(|a| a.id == "policy_5").expect("policy 臂");
        assert_eq!(p.kind, "policy");
        for row in &r.rows {
            assert!(row.arms.get("policy_5").unwrap().valid, "student rollout policy 臂应给出合法动作");
        }
    }

    #[test]
    fn oracle_replicates_are_deterministic_and_recorded() {
        let (_dir, db_path, db) = write_test_db();
        let pool = test_pool();
        let bytes = serde_json::to_vec(&pool).unwrap();
        let bundle = build_frozen_bundle(&pool, &bytes, &db, &db_path, 2, 4, 17, None, None).unwrap();
        let frozen_json = serde_json::to_string_pretty(&bundle).unwrap();
        let arms = ArmSpec::parse_list("rule").unwrap();
        let r1 = evaluate_frozen(
            &bundle, 20, 5, &arms, 2, &frozen_json, None, None, OpponentSamplerKind::Random, 2, 3, 0, None, false,
        )
        .unwrap();
        let r2 = evaluate_frozen(
            &bundle, 20, 5, &arms, 2, &frozen_json, None, None, OpponentSamplerKind::Random, 2, 3, 0, None, false,
        )
        .unwrap();
        assert_eq!(
            serde_json::to_string(&r1).unwrap(),
            serde_json::to_string(&r2).unwrap(),
            "多 replicate oracle 报告必须与线程/顺序无关、逐字节一致"
        );
        assert_eq!(r1.manifest.oracle_config.replicates, 2);
        assert_eq!(r1.manifest.oracle_config.seed_salt, 3);
        for row in &r1.rows {
            let legal_visits: u32 = row.oracle.actions.iter().map(|a| a.visits).sum();
            assert!(legal_visits > 0, "合并后应有访问统计");
            assert!(row.oracle.best_action_id.is_some(), "合并后应有 oracle best");
        }
    }

    #[test]
    fn oracle_root_min_visits_is_recorded_and_deterministic() {
        let (_dir, db_path, db) = write_test_db();
        let pool = test_pool();
        let bytes = serde_json::to_vec(&pool).unwrap();
        let bundle = build_frozen_bundle(&pool, &bytes, &db, &db_path, 2, 4, 19, None, None).unwrap();
        let frozen_json = serde_json::to_string_pretty(&bundle).unwrap();
        let arms = ArmSpec::parse_list("rule").unwrap();
        let r1 = evaluate_frozen(
            &bundle, 30, 5, &arms, 2, &frozen_json, None, None, OpponentSamplerKind::Random, 1, 0, 6, None, false,
        )
        .unwrap();
        let r2 = evaluate_frozen(
            &bundle, 30, 5, &arms, 2, &frozen_json, None, None, OpponentSamplerKind::Random, 1, 0, 6, None, false,
        )
        .unwrap();
        assert_eq!(
            serde_json::to_string(&r1).unwrap(),
            serde_json::to_string(&r2).unwrap(),
            "root_min_visits 同参数双跑必须逐字节一致"
        );
        assert_eq!(r1.manifest.oracle_config.root_min_visits, 6);
        for row in &r1.rows {
            let n_legal = row.oracle.actions.len();
            // 预算 30、动作数 ~3-5，floor=6 时每个合法动作至少应获得 floor 次访问（若已被 engine 列为 legal）。
            if n_legal > 0 && 30 > n_legal * 6 {
                for a in &row.oracle.actions {
                    assert!(
                        a.visits >= 6,
                        "动作 {} 访问数 {} 应 ≥ root_min_visits=6",
                        a.action_id,
                        a.visits
                    );
                }
            }
        }
    }

    #[test]
    fn oracle_value_context_is_recorded_and_deterministic() {
        use battle_ai::value_network::ValueNetClient;
        struct HalfNet;
        impl ValueNetClient for HalfNet {
            fn evaluate(&self, _features: &[f64]) -> f64 {
                0.5
            }
            fn evaluate_batch(&self, features_batch: &[Vec<f64>]) -> Vec<f64> {
                vec![0.5; features_batch.len()]
            }
        }
        let ctx = OracleValueCtx {
            evaluator: StateValueEvaluator::new(Box::new(HalfNet), None),
            mode: ValueMode::LeafOnly,
            path_label: "stub-half.onnx".into(),
        };
        let (_dir, db_path, db) = write_test_db();
        let pool = test_pool();
        let bytes = serde_json::to_vec(&pool).unwrap();
        let bundle = build_frozen_bundle(&pool, &bytes, &db, &db_path, 2, 4, 23, None, None).unwrap();
        let frozen_json = serde_json::to_string_pretty(&bundle).unwrap();
        let arms = ArmSpec::parse_list("rule").unwrap();
        let r1 = evaluate_frozen(
            &bundle, 20, 5, &arms, 2, &frozen_json, None, None,
            OpponentSamplerKind::Random, 1, 0, 0, Some(&ctx), false,
        )
        .unwrap();
        let r2 = evaluate_frozen(
            &bundle, 20, 5, &arms, 2, &frozen_json, None, None,
            OpponentSamplerKind::Random, 1, 0, 0, Some(&ctx), false,
        )
        .unwrap();
        assert_eq!(
            serde_json::to_string(&r1).unwrap(),
            serde_json::to_string(&r2).unwrap(),
            "oracle value_net 上下文同参数双跑必须逐字节一致"
        );
        assert_eq!(r1.manifest.oracle_config.value_net.as_deref(), Some("stub-half.onnx"));
        assert_eq!(r1.manifest.oracle_config.value_mode.as_deref(), Some("leaf"));
        for row in &r1.rows {
            assert!(row.oracle.best_action_id.is_some());
            let visits: u32 = row.oracle.actions.iter().map(|a| a.visits).sum();
            assert!(visits > 0);
        }
    }
}
