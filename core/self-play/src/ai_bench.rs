//! 对手池基准（RM-AI-007）：池配置 → 无头对局 → 胜率矩阵 / 分档位预算 / 复现性自检。
//!
//! ## 定位（复用不自建）
//!
//! 本模块只做**编排 + 报告**：
//! - 无头对局：`crate::runner::run_game_guarded_opts`（ADR-058：每局独立确定性 RNG、
//!   同 seed 整批逐字节可复现、引擎异常隔离）；
//! - 种子纪律：`game_seed(seed, key)`（ADR-068：种子与执行线程无关）；
//! - 档位：`battle_ai::ai_config::AiConfig` 现有 Free/Standard/Elite（不发明档位名）；
//! - 弱配 ISMCTS：`RandomRolloutPolicy` + 低模拟数（种子态单 world 退化，见报告 note）；
//! - 剧本 archetype：`TemplateAgent`（ADR-138 模板执行器）开局 → 规则 AI 接管。
//!
//! ## 确定性口径（CORR-BATTLE-089）
//!
//! 战斗转移无骰子 ⇒ 固定种子即完全可复现。墙钟搜索（`MctsAgent` 无种子模式、
//! `IsmctsAgent`）不可复现，故档位统一走种子态**迭代预算**（`time_limit_ms / 4`，
//! 与 `MctsAgent::seeded_iteration_budget` 同一标定）；单 world PoG 退化已显式登记。
//!
//! ## 报告
//!
//! JSON + Markdown 落 `docs/evals/ai-bench/`。除顶层 `generated_at` 与探针墙钟延迟
//!（`mean_build_ms` / `max_build_ms`，见 [TIMESTAMP_KEYS]）外不含时间字段；
//! `canonical_without_timestamps` 供 `--selftest` 逐字节比对与人工 diff。
//! `nash_eval` 行：默认 `skipped_by_default`（不跑探针）；`--nash-eval [N]` 时内嵌
//! ADR-087 保真度探针实测（MAE / 均衡 TV / 延迟），探针失败登记 `status=error`。

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};

use anyhow::{anyhow, bail, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use battle_ai::ai_config::{AiConfig, AiGrade};
use battle_ai::habitual_agent::HabitualAgent;
use battle_ai::mcts_agent::MctsAgent;
use battle_ai::opponent_sampler::RandomOpponentSampler;
use battle_ai::perception::intent::{TemplateKind, TemplateVariant};
use battle_ai::rollout_policy::{HeuristicRolloutPolicy, RandomRolloutPolicy, RolloutPolicy};
use battle_ai::rng::SimpleRng;
use battle_ai::value_network::TractPolicyNetClient;
use battle_core::models::battle_skill_spec::BattleSkillSpec;
use boundary_common::snapshot::{SnapBaseStats, SnapPet, SnapSkill};
use damage_core::cultivation::{effective_ivs, Cultivation, PVP_STANDARD_STAGE, RAW_IV_VALUES};
use damage_core::{
    calculate_pet_stats_at, IndividualValues, NatureModifier, PetBaseStats, RoundingMode,
};

use crate::calib_agent::CalibMctsAgent;
use crate::convert;
use crate::db::{Db, FormRow, GameData};
use crate::intent_engine_fixture::TemplateAgent;
use crate::manifest;
use crate::nash_eval::{self, NashEvalArgs, NashEvalOutcome};
use crate::recorder::TurnRecorder;
use crate::runner::{
    default_type_resolver, game_seed, run_game_guarded_opts, ArchetypeAgent, ProbeAgent,
    ScriptedOpts, SelfPlayAgent,
};
use crate::sampler::{SourcedSide, TeamSampler, TeamSource};
use crate::student_policy::{StudentPolicyAgent, UniformPolicyAgent};
use crate::world_sampler::HiddenWorldConfig;

/// 报告 schema 版本（变更报告字段形态时递增）。
pub const SCHEMA: &str = "ai_bench/v1";

/// 比对/去时间戳时剔除的字段名（仅顶层与嵌套中同名键；报告只有顶层
/// `generated_at` 是时间字段，列表保留以兼容后续增量）。
///
/// `mean_build_ms` / `max_build_ms`：nash_eval 探针的墙钟延迟测量（实测值上报，
/// 但同 seed 双跑不可能逐位相同）⇒ 进报告展示、不进 selftest 比对。
pub const TIMESTAMP_KEYS: &[&str] = &[
    "generated_at",
    "generated_at_unix",
    "run_id",
    "started_at",
    "finished_at",
    "duration_ms",
    "wall_ms",
    "mean_build_ms",
    "max_build_ms",
];

/// 镜像 sanity 宽容带（4 局小样本，RM-AI-007 验收口径）。
pub const MIRROR_BAND: (f64, f64) = (0.35, 0.65);

/// nash_eval 探针默认参数（与 `self-play --nash-eval` 的 CLI 缺省同源）：
/// 每格 rollout 数 8、动作裁剪上限 4（探针快口径）、真值 = 8×短臂 K。
pub const NASH_EVAL_ROLLOUTS_PER_CELL: u32 = 8;
pub const NASH_EVAL_MAX_ACTIONS: usize = 4;
/// `--selftest` 探针路径的采样局数（最小值：只验路径与可复现性）。
pub const NASH_SELFTEST_POSITIONS: usize = 1;

/// 报告 `nash_eval` 行（三态）：默认跳过 / 实测 / 探针失败显式登记。
///
/// 序列化形态：`{"status":"skipped_by_default", ...}` / `{"status":"measured","outcome":{...}}`
/// / `{"status":"error","reason":...}`。探针失败不静默吞掉，也不拖垮 bench 其余结果。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum NashEvalRow {
    /// 未传 `--nash-eval`（默认快速 bench 路径，保持既有耗时）。
    SkippedByDefault { reason: String },
    /// 已实测（`nash_eval::evaluate` 的结构化结果）。
    Measured { outcome: NashEvalOutcome },
    /// 探针失败：显式登记原因。
    Error {
        reason: String,
        requested_positions: usize,
    },
}

// ─────────────────────────── 池配置（JSON） ───────────────────────────

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct PoolConfig {
    pub version: u32,
    #[serde(default)]
    pub name: Option<String>,
    /// 种子库路径（CLI `--db` 可覆盖）。
    #[serde(default)]
    pub db: Option<String>,
    /// 自由说明（不参与决策；进配置指纹）。
    #[serde(default)]
    pub notes: Vec<String>,
    /// 语料聚类溯源等元数据（不参与决策；进配置指纹，便于审计「队伍从哪来」）。
    #[serde(default)]
    pub corpus: Option<Value>,
    /// 队伍池（archetype 固定队伍 + 普通对局轮换队伍）。
    #[serde(default)]
    pub teams: Vec<TeamDef>,
    /// 受测方（矩阵行）。
    #[serde(default, rename = "self")]
    pub self_agents: Vec<AgentDef>,
    /// 对手池（矩阵列，≥6）。
    #[serde(default)]
    pub opponents: Vec<AgentDef>,
    /// 普通对局轮换用的队伍 id（空 = 全部 teams）。
    #[serde(default)]
    pub bench_teams: Vec<String>,
    /// 全局 rollout 深度覆写（缺省 20；与既有对弈闸 `--mcts-rollout-turns` 同口径）。
    #[serde(default)]
    pub rollout_turns: Option<u32>,
    /// v2（ADR-486 Batch B）：隐藏信息对抗池的世界采样配置；v1 缺省 None。
    #[serde(default)]
    pub hidden_world: Option<HiddenWorldConfig>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct TeamDef {
    pub id: String,
    #[serde(default)]
    pub label: Option<String>,
    /// 溯源标签（`corpus` / `hand` 等；仅报告展示）。
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub resonance_magic: Option<String>,
    /// S2 剧本先验（advisor_eval `script_prior` 臂）：该队伍绑定的 gamescript 骨架引用。
    /// 取值形态：authored 骨架 id（如 `authored_snow_v1`）/ `mined_e<idx>_v<var>` /
    /// `card:<队卡 JSON 路径>`（`team_gamescript/v1`，走 `skeleton_from_team_card`）/
    /// 直接以 `.json` 结尾的队卡路径。缺省 None = 该队伍无剧本（`script_prior` 臂对
    /// 属于该队伍的决策点回退无先验并显式计数）。v2 字段（v1 池拒绝）。
    #[serde(default)]
    pub script_skeleton: Option<String>,
    pub pets: Vec<PetDef>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct PetDef {
    pub name: String,
    /// 形态稳定 id（同名多形态必须显式指定；缺省 = 主形态）。
    #[serde(default)]
    pub form_uid: Option<String>,
    /// 形态名（如 `雪山附近的样子`；与 form_uid 二选一）。
    #[serde(default)]
    pub form_name: Option<String>,
    /// 特性覆写（缺省 = 种子库形态特性）。
    #[serde(default)]
    pub trait_name: Option<String>,
    /// 携带技（按序最多 4；不在学习面的技能降级补位并登记 note）。
    #[serde(default)]
    pub skills: Vec<String>,
    /// 首领形态名列表（非空 ⇒ 允许 `进化之力` 首领化）。
    #[serde(default)]
    pub leader_forms: Vec<String>,
    /// 首领化后的特性名（`transform_to_leader` 的切换目标）。
    #[serde(default)]
    pub leader_trait_name: Option<String>,
    /// 真实配置（ADR-531 A2）：性格三段式 `"中文名 属性+ 属性-"`（如 `"胆小 速度+ 物攻-"`）
    /// 或 `"无修正"`；缺省 = 中性旧行为。与 `ivs` 任一提供时按引擎 PVP 标准培养公式
    /// 重算六维面板（`calculate_pet_stats_at`，5★ / 60 级 / 成长 50），写入快照真值。
    #[serde(default)]
    pub nature_name: Option<String>,
    /// 真实配置（ADR-531 A2）：原始个体六维，顺序
    /// `[hp, attack, magic_attack, defense, magic_defense, speed]`，合法值 `{0,7,8,9,10}`、
    /// 最多 3 维非零；缺省 = 不建模个体旧行为。与 `nature_name` 任一提供时触发面板重算。
    #[serde(default)]
    pub ivs: Option<Vec<i32>>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct AgentDef {
    pub id: String,
    /// `rule_based` / `habitual` / `tier` / `weak_ismcts` / `mirror` / `archetype`
    pub kind: String,
    #[serde(default)]
    pub label: Option<String>,
    /// `tier`：`free` / `standard` / `elite`（`AiConfig` 现有档位）。
    #[serde(default)]
    pub tier: Option<String>,
    /// `habitual`：ε（缺省 0.2）。
    #[serde(default)]
    pub epsilon: Option<f64>,
    /// `weak_ismcts`：种子态迭代预算（缺省 8 = 弱配）。
    #[serde(default)]
    pub iterations: Option<u32>,
    /// `mirror`：被镜像的 agent id；`"self"` = 镜像当前矩阵行（真正的自身镜像，
    /// sanity 口径），其余 id 用于「固定镜像某条配置」的实验形态。
    #[serde(default)]
    pub of: Option<String>,
    /// `archetype`：固定队伍 id。
    #[serde(default)]
    pub team: Option<String>,
    /// `archetype`：意图模板 `T1..T7`（缺省 `T1`）。
    #[serde(default)]
    pub template: Option<String>,
    /// `archetype`：模板变体 `default` / `a` / `b`（仅 T2 有意义）。
    #[serde(default)]
    pub variant: Option<String>,
    /// `archetype`：剧本段截止回合（含；缺省 6）。
    #[serde(default)]
    pub script_turns: Option<i32>,
    /// `archetype`：模板相位批次长度（缺省 3）。
    #[serde(default)]
    pub batch_len: Option<u32>,
    /// 该条目自己的 rollout 深度覆写。
    #[serde(default)]
    pub rollout_turns: Option<u32>,
    /// v2（ADR-486 Batch B）：`fixed`（缺省，旧行为）或 `hidden`（对手队伍按隐藏世界采样）。
    #[serde(default)]
    pub world_policy: Option<String>,
    /// v2：报告分类标签（`legacy` / `hidden_variant` / `strong_search` /
    /// `human_clone` / `gamescript_plan`；缺省按 kind 推断）。
    #[serde(default)]
    pub category: Option<String>,
    /// v2：`human_clone` 的 `human_clone_prior/v1` 产物路径（仓库根相对路径）。
    #[serde(default)]
    pub model: Option<String>,
    /// v2：`gamescript_plan` 的骨架 id（缺省 `authored_snow_v1`）。
    #[serde(default)]
    pub skeleton: Option<String>,
    /// v2：`mcts` / `calib_mcts` 的 rollout 策略（`heuristic` / `random`；缺省 `heuristic`）。
    #[serde(default)]
    pub rollout_policy: Option<String>,
    /// v2：`mcts` / `calib_mcts` 是否启用前置启发式（缺省 false = 纯估值搜索）。
    #[serde(default)]
    pub frontier_heuristics: Option<bool>,
    /// v2（ADR-487 Batch B）：`belief_mcts` 的信念世界数 K（缺省 3）。
    /// 总迭代预算由 `iterations` 指定并在 K 个世界间均分（不放大预算）。
    #[serde(default)]
    pub belief_k: Option<u32>,
    /// v2（ADR-487 Batch B）：`belief_mcts` 观测可见性策略
    /// （`protocol_roster_v1` 缺省 / `opponent_active_only_conservative`）。
    #[serde(default)]
    pub belief_visibility: Option<String>,
    /// v2（RM-AI-020 抗剥削探针）：`nash_rollout` / `nash_noheuristic` / `proto_observed` /
    /// `proto_uniform` / `proto_bounded` / `exploit_strong_br` 的支付矩阵每格 rollout 数
    /// （缺省 8，与 `self-play` 闸缺省同源）。
    #[serde(default)]
    pub nash_rollouts_per_cell: Option<u32>,
    /// v2（RM-AI-020 Batch 1）：置信度门控有界剥削参数（仅 `proto_bounded` / `exploit_strong_br`）。
    #[serde(default)]
    pub bounded_budget: Option<f64>,
    #[serde(default)]
    pub bounded_kappa: Option<f64>,
    #[serde(default)]
    pub bounded_min_samples: Option<u32>,
    #[serde(default)]
    pub bounded_margin: Option<f64>,
    #[serde(default)]
    pub bounded_state_conditional: Option<bool>,
}

/// ADR-505：隐藏信息池/评估编排用的风格机体 kind（`style_balanced` / `style_conservative` /
/// `style_aggressive`）；构造需合法域/先验上下文，由 `hidden_pool::build_arm_agent` 负责。
pub(crate) fn parse_style_kind(kind: &str) -> Option<crate::style_policy::StyleKind> {
    match kind {
        "style_balanced" => Some(crate::style_policy::StyleKind::Balanced),
        "style_conservative" => Some(crate::style_policy::StyleKind::Conservative),
        "style_aggressive" => Some(crate::style_policy::StyleKind::Aggressive),
        _ => None,
    }
}

impl PoolConfig {
    pub fn from_slice(bytes: &[u8]) -> Result<Self> {
        let cfg: Self = serde_json::from_slice(bytes)
            .context("池配置 JSON 解析失败（字段名/类型见 ai_bench::PoolConfig）")?;
        cfg.validate()?;
        Ok(cfg)
    }

    /// 机械校验（缺项直接失败，不静默降级）。
    pub fn validate(&self) -> Result<()> {
        if self.version != 1 && self.version != 2 {
            bail!("池配置 version 必须为 1 或 2（实际 {}）", self.version);
        }
        if self.version == 1 && self.hidden_world.is_some() {
            bail!("池配置 version 1 不允许 hidden_world（隐藏信息池需 version 2）");
        }
        if let Some(hw) = &self.hidden_world {
            hw.validate()?;
        }
        if self.self_agents.is_empty() {
            bail!("池配置 self 为空：至少需要 1 个受测方");
        }
        for t in &self.teams {
            if self.version == 1 && t.script_skeleton.is_some() {
                bail!(
                    "队伍 {} 使用了 v2 字段 script_skeleton（剧本先验），但池配置 version=1",
                    t.id
                );
            }
            if let Some(s) = &t.script_skeleton {
                if s.trim().is_empty() {
                    bail!(
                        "队伍 {} 的 script_skeleton 不得为空串（无剧本请省略该字段）",
                        t.id
                    );
                }
            }
        }
        if self.opponents.len() < 6 {
            bail!(
                "对手池条目不足：需要 ≥6（实际 {}，RM-AI-007 验收口径）",
                self.opponents.len()
            );
        }
        let mut ids = std::collections::HashSet::new();
        for d in self.self_agents.iter().chain(self.opponents.iter()) {
            if !ids.insert(d.id.clone()) {
                bail!("agent id 重复: {}", d.id);
            }
            let known = matches!(
                d.kind.as_str(),
                "rule_based" | "habitual" | "tier" | "weak_ismcts" | "mirror" | "archetype"
            );
            let v2_known = matches!(
                d.kind.as_str(),
                "mcts"
                    | "calib_mcts"
                    | "human_clone"
                    | "gamescript_plan"
                    | "belief_mcts"
                    | "style_balanced"
                    | "style_conservative"
                    | "style_aggressive"
                    | "student"
                    | "uniform"
                    | "nash_rollout"
                    | "nash_noheuristic"
                    | "proto_observed"
                    | "proto_uniform"
                    | "proto_state_observed"
                    | "proto_bounded"
                    | "exploit_strong_br"
            );
            if !known && !(self.version >= 2 && v2_known) {
                bail!("agent {} 的 kind 未知: {}", d.id, d.kind);
            }
            if self.version == 1 {
                if d.world_policy.is_some()
                    || d.category.is_some()
                    || d.model.is_some()
                    || d.skeleton.is_some()
                    || d.rollout_policy.is_some()
                    || d.frontier_heuristics.is_some()
                    || d.belief_k.is_some()
                    || d.belief_visibility.is_some()
                    || d.nash_rollouts_per_cell.is_some()
                    || d.bounded_budget.is_some()
                    || d.bounded_kappa.is_some()
                    || d.bounded_min_samples.is_some()
                    || d.bounded_margin.is_some()
                    || d.bounded_state_conditional.is_some()
                {
                    bail!(
                        "agent {} 使用了 v2 字段（world_policy/category/model/skeleton/rollout_policy/frontier_heuristics/belief_k/belief_visibility），但池配置 version=1",
                        d.id
                    );
                }
            }
            if d.kind == "tier" {
                parse_grade(d.tier.as_deref().unwrap_or(""))?;
            }
            if d.kind == "archetype" && d.team.is_none() {
                bail!("archetype {} 缺 team", d.id);
            }
            if d.kind == "human_clone" && d.model.is_none() {
                bail!("human_clone {} 缺 model（human_clone_prior/v1 JSON 路径）", d.id);
            }
            if d.kind == "student" && d.model.is_none() {
                bail!("student {} 缺 model（policy_net.onnx 路径）", d.id);
            }
            if let Some(n) = d.nash_rollouts_per_cell {
                if n == 0 {
                    bail!("agent {} 的 nash_rollouts_per_cell 必须 ≥1", d.id);
                }
            }
            let bounded_kind = matches!(d.kind.as_str(), "proto_bounded" | "exploit_strong_br");
            if !bounded_kind
                && (d.bounded_budget.is_some()
                    || d.bounded_kappa.is_some()
                    || d.bounded_min_samples.is_some()
                    || d.bounded_margin.is_some()
                    || d.bounded_state_conditional.is_some())
            {
                bail!(
                    "agent {} 的 bounded_* 字段仅对 kind=proto_bounded / exploit_strong_br 生效",
                    d.id
                );
            }
            if let Some(b) = d.bounded_budget {
                if !b.is_finite() || !(0.0..=1.0).contains(&b) {
                    bail!("agent {} 的 bounded_budget 必须在 [0,1]（实际 {}）", d.id, b);
                }
            }
            if let Some(k) = d.bounded_kappa {
                if !k.is_finite() || k < 0.0 {
                    bail!("agent {} 的 bounded_kappa 必须 ≥0（实际 {}）", d.id, k);
                }
            }
            if let Some(m) = d.bounded_margin {
                if !m.is_finite() || m < 0.0 {
                    bail!("agent {} 的 bounded_margin 必须 ≥0（实际 {}）", d.id, m);
                }
            }
            if d.kind == "gamescript_plan" && d.team.is_none() {
                bail!("gamescript_plan {} 缺 team（剧本执行器队伍 id）", d.id);
            }
            if let Some(policy) = &d.rollout_policy {
                if !matches!(policy.as_str(), "heuristic" | "random") {
                    bail!(
                        "agent {} 的 rollout_policy 未知: {}（合法 heuristic/random）",
                        d.id,
                        policy
                    );
                }
            }
            if let Some(k) = d.belief_k {
                if d.kind != "belief_mcts" && parse_style_kind(&d.kind).is_none() {
                    bail!(
                        "agent {} 的 belief_k 仅对 kind=belief_mcts / style_* 生效",
                        d.id
                    );
                }
                if k == 0 || k > 32 {
                    bail!("agent {} 的 belief_k 必须在 1..=32（实际 {}）", d.id, k);
                }
            }
            if let Some(vis) = &d.belief_visibility {
                if d.kind != "belief_mcts" && parse_style_kind(&d.kind).is_none() {
                    bail!(
                        "agent {} 的 belief_visibility 仅对 kind=belief_mcts / style_* 生效",
                        d.id
                    );
                }
                if !matches!(
                    vis.as_str(),
                    "protocol_roster_v1" | "opponent_active_only_conservative"
                ) {
                    bail!("agent {} 的 belief_visibility 未知: {}", d.id, vis);
                }
            }
            if let Some(policy) = &d.world_policy {
                if !matches!(policy.as_str(), "fixed" | "hidden") {
                    bail!(
                        "agent {} 的 world_policy 未知: {}（合法 fixed/hidden）",
                        d.id,
                        policy
                    );
                }
                if policy == "hidden" {
                    if self.version < 2 {
                        bail!("agent {} 的 world_policy=hidden 需要池配置 version 2", d.id);
                    }
                    if self.hidden_world.is_none() {
                        bail!("agent {} 的 world_policy=hidden 但池配置缺 hidden_world", d.id);
                    }
                    if d.team.is_none() {
                        bail!("agent {} 的 world_policy=hidden 需要显式 team（世界集合按固定队伍采样）", d.id);
                    }
                    if d.kind == "mirror" {
                        bail!("agent {} 的 world_policy=hidden 不支持 mirror（镜像需同队同配）", d.id);
                    }
                }
            }
            parse_template(d.template.as_deref().unwrap_or("T1"))?;
            parse_variant(d.variant.as_deref().unwrap_or("default"))?;
        }
        for d in &self.opponents {
            if d.kind == "mirror" {
                let of = d.of.as_deref().ok_or_else(|| anyhow!("mirror {} 缺 of", d.id))?;
                if of == d.id {
                    bail!("mirror {} 不能镜像自身", d.id);
                }
                if of != "self" && !ids.contains(of) {
                    bail!("mirror {} 的 of 未定义: {}", d.id, of);
                }
            }
        }
        if self.teams.is_empty() {
            bail!("池配置 teams 为空：基准必须使用固定队伍（避免队伍方差混入 AI 对比）");
        }
        let mut team_ids = std::collections::HashSet::new();
        for t in &self.teams {
            if !team_ids.insert(t.id.clone()) {
                bail!("team id 重复: {}", t.id);
            }
            if t.pets.is_empty() || t.pets.len() > 6 {
                bail!("team {} 的精灵数必须在 1..=6（实际 {}）", t.id, t.pets.len());
            }
        }
        for d in self.self_agents.iter().chain(self.opponents.iter()) {
            if let Some(team) = &d.team {
                if !team_ids.contains(team) {
                    bail!("agent {} 引用未定义队伍: {}", d.id, team);
                }
            }
        }
        for t in &self.bench_teams {
            if !team_ids.contains(t) {
                bail!("bench_teams 引用未定义队伍: {}", t);
            }
        }
        Ok(())
    }
}

fn parse_grade(s: &str) -> Result<AiGrade> {
    match s.trim().to_ascii_lowercase().as_str() {
        "free" => Ok(AiGrade::Free),
        "standard" => Ok(AiGrade::Standard),
        "elite" => Ok(AiGrade::Elite),
        other => bail!(
            "未知档位: {}（合法: free/standard/elite，来自 battle_ai::ai_config）",
            other
        ),
    }
}

fn parse_template(s: &str) -> Result<TemplateKind> {
    match s.trim().to_ascii_uppercase().as_str() {
        "T1" => Ok(TemplateKind::T1),
        "T2" => Ok(TemplateKind::T2),
        "T3" => Ok(TemplateKind::T3),
        "T4" => Ok(TemplateKind::T4),
        "T5" => Ok(TemplateKind::T5),
        "T6" => Ok(TemplateKind::T6),
        "T7" => Ok(TemplateKind::T7),
        other => bail!("未知意图模板: {}（合法: T1..T7）", other),
    }
}

fn parse_variant(s: &str) -> Result<TemplateVariant> {
    match s.trim().to_ascii_lowercase().as_str() {
        "default" | "" => Ok(TemplateVariant::Default),
        "a" => Ok(TemplateVariant::A),
        "b" => Ok(TemplateVariant::B),
        other => bail!("未知模板变体: {}（合法: default/a/b）", other),
    }
}

// ─────────────────────────── 队伍构建 ───────────────────────────

/// 构建后的固定队伍（附降级注记）。
#[derive(Clone)]
pub struct BuiltTeam {
    pub id: String,
    pub label: String,
    pub source: String,
    pub note: Option<String>,
    pub pets: Vec<SnapPet>,
    pub sourced: SourcedSide,
    /// 构建期降级（技能不在学习面/同名多形态等），必须出现在报告里。
    pub degradations: Vec<String>,
}

fn resolve_form(base: &FormRow, family: &[FormRow], def: &PetDef) -> Result<FormRow> {
    if let Some(uid) = &def.form_uid {
        if &base.form_uid == uid {
            return Ok(base.clone());
        }
        return family
            .iter()
            .find(|f| &f.form_uid == uid)
            .cloned()
            .ok_or_else(|| {
                anyhow!(
                    "{}: form_uid `{}` 不存在（家族共 {} 形态）",
                    def.name,
                    uid,
                    family.len()
                )
            });
    }
    if let Some(name) = &def.form_name {
        if &base.form_name == name {
            return Ok(base.clone());
        }
        return family
            .iter()
            .find(|f| &f.form_name == name)
            .cloned()
            .ok_or_else(|| anyhow!("{}: form_name `{}` 不存在", def.name, name));
    }
    Ok(base.clone())
}

/// 构建固定队伍（RM 线 1a：逐帧回放闸也走同一构建路径，禁止另造队伍口径）。
/// 把 `PetDef.nature_name` / `PetDef.ivs`（真实配置）物化为引擎口径面板真值（ADR-531 A2）。
///
/// 仅 `nature_name` / `ivs` 至少一项提供时调用；无字段的旧池不受影响（旧行为逐值不变）。
/// 六维按引擎单点公式 `calculate_pet_stats_at` 计算（5★ / 60 级 / 成长 50）；写入
/// `SnapPet.hp..speed`（实际面板）、`SnapPet.ivs`（公式个体）与 `SnapPet.nature_name`，
/// 种族值继续保留在 `SnapPet.base_stats`。
fn apply_real_config(snap: &mut SnapPet, form: &FormRow, pet_def: &PetDef) -> Result<()> {
    let nature = match pet_def.nature_name.as_deref() {
        None => NatureModifier::neutral(),
        Some(name) => {
            let trimmed = name.trim();
            if trimmed.is_empty() || trimmed == "无修正" {
                NatureModifier::neutral()
            } else {
                // 兼容裸名（新引擎）与三段式（旧快照/评估 worktree）；解析失败不静默当中性。
                let modifier = damage_core::parse_nature_modifier(Some(trimmed));
                if modifier.increased_stat.is_none() && modifier.decreased_stat.is_none() {
                    bail!(
                        "{}: 性格 `{}` 无法解析（需 `中文名 属性+ 属性-` 或 `无修正`）",
                        pet_def.name,
                        name
                    );
                }
                modifier
            }
        }
    };
    let raw_ivs = match pet_def.ivs.as_deref() {
        None => [0i32; 6],
        Some(raw) => {
            if raw.len() != 6 {
                bail!(
                    "{}: ivs 必须 6 维（顺序 hp/attack/magic_attack/defense/magic_defense/speed），实际 {}",
                    pet_def.name,
                    raw.len()
                );
            }
            let mut arr = [0i32; 6];
            for (i, v) in raw.iter().enumerate() {
                if !RAW_IV_VALUES.contains(v) {
                    bail!(
                        "{}: ivs[{i}] = {v} 非法（合法原始档 {RAW_IV_VALUES:?}）",
                        pet_def.name
                    );
                }
                arr[i] = *v;
            }
            if arr.iter().filter(|v| **v != 0).count() > 3 {
                bail!(
                    "{}: ivs 非零维数 {} > 3（最多 3 项加满）",
                    pet_def.name,
                    arr.iter().filter(|v| **v != 0).count()
                );
            }
            arr
        }
    };
    let base = PetBaseStats::new(
        form.hp as i32,
        form.attack as i32,
        form.magic_attack as i32,
        form.defense as i32,
        form.magic_defense as i32,
        form.speed as i32,
    );
    if [
        base.hp,
        base.attack,
        base.magic_attack,
        base.defense,
        base.magic_defense,
        base.speed,
    ]
    .iter()
    .any(|v| *v <= 0)
    {
        bail!("{}: 种子库形态种族值缺失/非法，无法按真实配置计算面板", pet_def.name);
    }
    let raw = IndividualValues::new(
        raw_ivs[0],
        raw_ivs[1],
        raw_ivs[2],
        raw_ivs[3],
        raw_ivs[4],
        raw_ivs[5],
    );
    let effective = effective_ivs(&raw, PVP_STANDARD_STAGE);
    let stats = calculate_pet_stats_at(
        &base,
        &effective,
        &nature,
        Cultivation::pvp(),
        RoundingMode::Normal,
    );
    snap.hp = stats.hp;
    snap.attack = stats.attack;
    snap.magic_attack = stats.magic_attack;
    snap.defense = stats.defense;
    snap.magic_defense = stats.magic_defense;
    snap.speed = stats.speed;
    snap.base_stats = Some(SnapBaseStats {
        hp: base.hp,
        attack: base.attack,
        magic_attack: base.magic_attack,
        defense: base.defense,
        magic_defense: base.magic_defense,
        speed: base.speed,
    });
    snap.ivs = Some(SnapBaseStats {
        hp: effective.hp,
        attack: effective.attack,
        magic_attack: effective.magic_attack,
        defense: effective.defense,
        magic_defense: effective.magic_defense,
        speed: effective.speed,
    });
    snap.nature_name = pet_def.nature_name.clone();
    Ok(())
}

pub fn build_team(def: &TeamDef, db: &Db) -> Result<BuiltTeam> {
    let mut degradations = Vec::new();
    let mut pets = Vec::new();
    let mut slot_pools = Vec::new();
    for pet_def in &def.pets {
        let base = db
            .form_by_name(&pet_def.name)?
            .ok_or_else(|| anyhow!("{}: 种子库无此精灵（pet_forms）", pet_def.name))?;
        let family = db.family_forms(base.pokedex_no)?;
        let form = resolve_form(&base, &family, pet_def)?;
        let learnable = db.skills_all_for_form(&form.form_uid)?;

        let mut chosen: Vec<SnapSkill> = Vec::new();
        let mut chosen_names: Vec<String> = Vec::new();
        for name in &pet_def.skills {
            if chosen.len() >= 4 {
                degradations.push(format!(
                    "{}: 携带技超过 4 个，已截断（忽略 `{}` 及之后）",
                    pet_def.name, name
                ));
                break;
            }
            if chosen_names.iter().any(|n| n == name) {
                degradations.push(format!("{}: 携带技 `{}` 重复，已去重", pet_def.name, name));
                continue;
            }
            match learnable.iter().find(|r| &r.name == name) {
                Some(row) => {
                    chosen.push(convert::skill_row_to_snap(row));
                    chosen_names.push(name.clone());
                }
                None => degradations.push(format!(
                    "{}: 技能 `{}` 不在该形态学习面，按学习面顺序补位",
                    pet_def.name, name
                )),
            }
        }
        let target = if pet_def.skills.is_empty() {
            4
        } else {
            pet_def.skills.len().min(4)
        };
        for row in &learnable {
            if chosen.len() >= target {
                break;
            }
            if chosen_names.iter().any(|n| n == &row.name) {
                continue;
            }
            chosen.push(convert::skill_row_to_snap(row));
            chosen_names.push(row.name.clone());
        }
        if chosen.len() < target {
            degradations.push(format!(
                "{}: 学习面技能不足（目标 {}，实际 {}）",
                pet_def.name,
                target,
                chosen.len()
            ));
        }
        if chosen.is_empty() {
            bail!("{}: 无任何可用技能，无法构建队伍", pet_def.name);
        }

        let mut snap = convert::form_to_snap_pet(&form, chosen, &family);
        if let Some(t) = &pet_def.trait_name {
            snap.trait_name = Some(t.clone());
        }
        if !pet_def.leader_forms.is_empty() {
            snap.leader_forms = Some(pet_def.leader_forms.clone());
            snap.leader_trait_name = pet_def.leader_trait_name.clone();
            if pet_def.leader_forms.len() > 1 {
                snap.has_branch_evolution = true;
            }
        } else if pet_def.leader_trait_name.is_some() {
            snap.leader_trait_name = pet_def.leader_trait_name.clone();
        }
        if pet_def.nature_name.is_some() || pet_def.ivs.is_some() {
            apply_real_config(&mut snap, &form, pet_def)?;
        }
        pets.push(snap);

        let pool = db
            .skill_pool_for_form(&form.form_uid)?
            .iter()
            .map(convert::skill_row_to_spec)
            .collect();
        slot_pools.push(pool);
    }

    let sourced = SourcedSide {
        side: boundary_common::snapshot::SnapSide {
            pets: pets.clone(),
            resonance_magic: def.resonance_magic.clone(),
            current_idx: None,
            lives: None,
        },
        source: TeamSource::User,
        slot_pools,
        label: Some(def.label.clone().unwrap_or_else(|| def.id.clone())),
        targets: None,
    };
    Ok(BuiltTeam {
        id: def.id.clone(),
        label: def.label.clone().unwrap_or_else(|| def.id.clone()),
        source: def.source.clone().unwrap_or_else(|| "hand".into()),
        note: def.note.clone(),
        pets,
        sourced,
        degradations,
    })
}

// ─────────────────────────── agent 构建 ───────────────────────────

pub(crate) fn build_agent(
    def: &AgentDef,
    cfg: &PoolConfig,
    all: &HashMap<String, AgentDef>,
    depth: usize,
) -> Result<SelfPlayAgent> {
    if depth > 4 {
        bail!("mirror 解析深度超限（循环引用？agent={}）", def.id);
    }
    let rollout_turns = def
        .rollout_turns
        .or(cfg.rollout_turns)
        .unwrap_or(20);
    match def.kind.as_str() {
        "rule_based" => Ok(SelfPlayAgent::rule(default_type_resolver)),
        "habitual" => Ok(SelfPlayAgent::Habitual(HabitualAgent::new(
            def.epsilon.unwrap_or(0.2),
            None,
        ))),
        "tier" => {
            let grade = parse_grade(def.tier.as_deref().unwrap_or(""))?;
            let ai = AiConfig::for_grade(grade);
            let mcts = MctsAgent::new(
                Box::new(RandomOpponentSampler),
                None,
                ai.time_limit_ms,
                rollout_turns,
                default_type_resolver,
            )
            .with_seed(0);
            Ok(SelfPlayAgent::Probe(Box::new(ProbeAgent::new(mcts))))
        }
        "weak_ismcts" => {
            let iterations = def.iterations.unwrap_or(8).max(1);
            let mut mcts = MctsAgent::new(
                Box::new(RandomOpponentSampler),
                Some(Box::new(RandomRolloutPolicy::new())),
                iterations as u64 * 4,
                rollout_turns,
                default_type_resolver,
            )
            .with_seed(0);
            mcts.seeded_iteration_budget = iterations;
            Ok(SelfPlayAgent::Mcts(mcts))
        }
        "mirror" => {
            let of = def
                .of
                .as_deref()
                .ok_or_else(|| anyhow!("mirror {} 缺 of", def.id))?;
            let base = all
                .get(of)
                .ok_or_else(|| anyhow!("mirror {} 的 of 未定义: {}", def.id, of))?;
            build_agent(base, cfg, all, depth + 1)
        }
        "archetype" => {
            let template = parse_template(def.template.as_deref().unwrap_or("T1"))?;
            let variant = parse_variant(def.variant.as_deref().unwrap_or("default"))?;
            let script = TemplateAgent::new(template, variant)
                .with_batch_len(def.batch_len.unwrap_or(3));
            let mut agent = ArchetypeAgent::new(script, def.script_turns.unwrap_or(6));
            // 规则接管段固定用默认克制解析器（与 `SelfPlayAgent::rule` 同源）。
            agent.takeover = battle_ai::rule_based_agent::RuleBasedAgent::new(
                default_type_resolver,
            );
            Ok(SelfPlayAgent::Archetype(Box::new(agent)))
        }
        "mcts" => {
            let iterations = def.iterations.unwrap_or(800).max(1);
            let rollout: Option<Box<dyn RolloutPolicy>> =
                match def.rollout_policy.as_deref().unwrap_or("heuristic") {
                    "heuristic" => Some(Box::new(HeuristicRolloutPolicy::new(
                        default_type_resolver,
                    ))),
                    "random" => Some(Box::new(RandomRolloutPolicy::new())),
                    other => bail!("agent {} 的 rollout_policy 未知: {}", def.id, other),
                };
            let mut mcts = MctsAgent::new(
                Box::new(RandomOpponentSampler::new()),
                rollout,
                0,
                rollout_turns,
                default_type_resolver,
            )
            .with_seed(0);
            mcts.seeded_iteration_budget = iterations;
            if !def.frontier_heuristics.unwrap_or(false) {
                mcts = mcts.without_frontier_heuristics();
            }
            Ok(SelfPlayAgent::Mcts(mcts))
        }
        "calib_mcts" => {
            let iterations = def.iterations.unwrap_or(100).max(1);
            if let Some(p) = &def.rollout_policy {
                if p != "heuristic" {
                    bail!("calib_mcts {} 仅支持 heuristic rollout（实际 {p}）", def.id);
                }
            }
            if def.frontier_heuristics == Some(true) {
                bail!("calib_mcts {} 固定关前置启发式（根层全铺基线口径）", def.id);
            }
            Ok(SelfPlayAgent::CalibMcts(Box::new(CalibMctsAgent::new(
                iterations,
                rollout_turns,
            ))))
        }
        "student" => {
            // ADR-505 §17 DAgger 支持：风格 student 纯策略（observed + 全合法槽位 argmax）。
            // `model` = 相对仓库根/绝对路径的 `policy_net.onnx`（3008→61）。
            let model = def.model.as_deref().ok_or_else(|| {
                anyhow!(
                    "student {} 缺 model（policy_net.onnx 路径；AgentDef.model）",
                    def.id
                )
            })?;
            let path = resolve_input(Path::new(model));
            let dim = battle_core::state_encoder::StateEncoder::K_TOTAL_DIMENSION;
            let slots = battle_core::models::battle_action::ACTION_SLOT_COUNT as usize;
            let client = TractPolicyNetClient::load_checked(&path.to_string_lossy(), dim, slots)
                .map_err(|e| {
                    anyhow!(
                        "student {} policy ONNX 加载失败（{}）: {e}",
                        def.id,
                        path.display()
                    )
                })?;
            Ok(SelfPlayAgent::Student(Box::new(StudentPolicyAgent::new(
                std::sync::Arc::new(client),
                dim,
            ))))
        }
        "uniform" => Ok(SelfPlayAgent::Uniform(Box::new(UniformPolicyAgent::new()))),
        "nash_rollout" | "nash_noheuristic" | "proto_observed" | "proto_uniform"
        | "proto_state_observed" => {
            // RM-AI-020 抗剥削探针：复用既有 NashMixAgent/offset_policy 单点实现
            // （L1-016）；`nash_rollout` = 均衡混合安全底，`proto_observed` = 观测频率读
            // 有界偏移（prior_mix=0.2），`proto_uniform` = 同决策规则但不读（prior_mix=1.0），
            // `proto_state_observed` = 状态条件观测频率读（Batch 0，min_samples=4）。
            let rollouts = def.nash_rollouts_per_cell.unwrap_or(8).max(1);
            let valuation = battle_ai::payoff_matrix::CellValuation::Rollout {
                rollouts_per_cell: rollouts,
            };
            let mut agent = SelfPlayAgent::nash(valuation, rollout_turns, None);
            match def.kind.as_str() {
                "nash_rollout" => {}
                "nash_noheuristic" => {
                    agent = agent.without_frontier_heuristics();
                }
                "proto_observed" | "proto_uniform" | "proto_state_observed" => {
                    let reading = if def.kind == "proto_state_observed" {
                        battle_ai::offset_policy::ReadingSource::ObservedStateFrequencies {
                            prior_mix: 0.2,
                            min_samples: 4,
                        }
                    } else {
                        let prior_mix = if def.kind == "proto_uniform" { 1.0 } else { 0.2 };
                        battle_ai::offset_policy::ReadingSource::ObservedFrequencies { prior_mix }
                    };
                    agent = agent
                        .with_offset(
                            battle_ai::offset_policy::OffsetPolicy::aggressive(1.0)
                                .with_reading(reading),
                        )
                        .without_frontier_heuristics();
                }
                _ => unreachable!("外层 match 已限定"),
            }
            Ok(agent)
        }
        "proto_bounded" | "exploit_strong_br" => {
            // RM-AI-020 Batch 1：置信度门控有界剥削（复用 NashMixAgent 矩阵/观测入口；
            // `exploit_strong_br` = 同后验/身份键读数 + 无刹车全预算 BR，作评估对手）。
            let rollouts = def.nash_rollouts_per_cell.unwrap_or(8).max(1);
            let valuation = battle_ai::payoff_matrix::CellValuation::Rollout {
                rollouts_per_cell: rollouts,
            };
            let mut cfg = if def.kind == "exploit_strong_br" {
                battle_ai::offset_policy::BoundedExploitConfig::strong_exploiter()
            } else {
                battle_ai::offset_policy::BoundedExploitConfig::default()
            };
            if let Some(v) = def.bounded_budget {
                cfg.budget = v;
            }
            if let Some(v) = def.bounded_kappa {
                cfg.kappa = v;
            }
            if let Some(v) = def.bounded_min_samples {
                cfg.min_samples = v;
            }
            if let Some(v) = def.bounded_margin {
                cfg.margin = v;
            }
            if let Some(v) = def.bounded_state_conditional {
                cfg.state_conditional = v;
            }
            let mut agent = SelfPlayAgent::nash(valuation, rollout_turns, None)
                .with_bounded_exploit(cfg);
            // 默认关闭前置启发式（既有偏移臂口径）；显式 frontier_heuristics=true 时开启
            // （对称 sanity 诊断用；旧配置未设该字段 ⇒ 行为不变）。
            if !def.frontier_heuristics.unwrap_or(false) {
                agent = agent.without_frontier_heuristics();
            }
            Ok(agent)
        }
        "human_clone" | "gamescript_plan" => bail!(
            "agent {} 的 kind `{}` 需由隐藏信息池编排器构建（需模型/队伍上下文）",
            def.id,
            def.kind
        ),
        "belief_mcts" => bail!(
            "agent {} 的 kind `belief_mcts`（ADR-487 Batch B）需由隐藏信息池编排器构建（需合法域/先验上下文）",
            def.id
        ),
        "style_balanced" | "style_conservative" | "style_aggressive" => bail!(
            "agent {} 的 kind `{}`（ADR-505 风格机体）需由隐藏信息池编排器构建（需合法域/先验上下文）",
            def.id,
            def.kind
        ),
        other => bail!("agent {} 的 kind 未知: {}", def.id, other),
    }
}

// ─────────────────────────── 运行与报告 ───────────────────────────

#[derive(Debug, Default, Clone)]
struct MatchCounters {
    games: usize,
    wins: usize,
    losses: usize,
    timeouts: usize,
    engine_errors: usize,
    turns_sum: i64,
    end_reasons: BTreeMap<String, usize>,
}

impl MatchCounters {
    fn record(&mut self, winner_idx: usize, end_reason: &str, turns: i32) {
        self.games += 1;
        self.turns_sum += turns.max(0) as i64;
        *self.end_reasons.entry(end_reason.to_string()).or_default() += 1;
        match end_reason {
            "engine_error" => self.engine_errors += 1,
            "max_turns" => self.timeouts += 1,
            _ => {
                if winner_idx == 0 {
                    self.wins += 1;
                } else {
                    self.losses += 1;
                }
            }
        }
    }

    fn decided(&self) -> usize {
        self.wins + self.losses
    }

    fn win_rate(&self) -> Option<f64> {
        if self.decided() == 0 {
            None
        } else {
            Some(self.wins as f64 / self.decided() as f64)
        }
    }

    fn win_rate_incl_timeouts(&self) -> Option<f64> {
        if self.games == 0 {
            None
        } else {
            Some(self.wins as f64 / self.games as f64)
        }
    }

    fn avg_turns(&self) -> f64 {
        if self.games == 0 {
            0.0
        } else {
            self.turns_sum as f64 / self.games as f64
        }
    }
}

#[derive(Debug, Default, Clone)]
struct TierSample {
    opponent: String,
    total_simulations: u64,
    decisions: u64,
    last_simulation_count: u32,
    last_world_simulation_counts: BTreeMap<String, u32>,
}

/// 单次基准运行产物（报告 + 落盘所需上下文）。
pub struct BenchRun {
    pub report: Value,
    pub markdown: String,
    pub json_path: PathBuf,
    pub markdown_path: PathBuf,
    pub total_games: usize,
}

/// 仓库根（`core/self-play` 的上两级）：CLI 相对路径以此为基准，
/// 使 `cargo run` 在仓库根或在 `core/` 下运行得到同一基准输入。
pub fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .ancestors()
        .nth(2)
        .map(Path::to_path_buf)
        .unwrap_or_else(|| PathBuf::from("."))
}

/// 相对路径解析：优先仓库根（配置/种子库按仓库根书写），仓库根没有再看当前目录
///（兼容 task 里「仓库根」与「core/」两种 CWD；避免误命中 `core/.dev_data` 空库）。
pub fn resolve_input(path: &Path) -> PathBuf {
    if path.is_absolute() {
        return path.to_path_buf();
    }
    let rooted = repo_root().join(path);
    if rooted.exists() {
        return rooted;
    }
    path.to_path_buf()
}

/// 报告里的路径口径：仓库内路径显示为相对仓库根（跨 CWD 可 diff），仓外保留原样。
pub fn display_path(path: &Path) -> String {
    let root = repo_root();
    let abs = if path.is_absolute() {
        path.to_path_buf()
    } else {
        root.join(path)
    };
    abs.strip_prefix(&root)
        .unwrap_or(&abs)
        .to_string_lossy()
        .replace('\\', "/")
}

/// 单个「受测方 × 对手」的任务结果（线程完成顺序无关，最终按 linear 排序）。
struct MatchupResult {
    counters: MatchCounters,
    tier_samples: Vec<TierSample>,
    script_decisions: u64,
    takeover_decisions: u64,
    /// 超时局（`max_turns`）的局号，单列披露。
    timeout_games: Vec<usize>,
    /// 引擎异常局（`engine_error`）的局号。
    engine_error_games: Vec<usize>,
}

#[allow(clippy::too_many_arguments)]
fn run_matchup(
    self_idx: usize,
    opp_idx: usize,
    self_def: &AgentDef,
    opp_def: &AgentDef,
    cfg: &PoolConfig,
    all: &HashMap<String, AgentDef>,
    global_pool: &HashMap<String, BattleSkillSpec>,
    bench: &[SourcedSide],
    team_by_id: &HashMap<String, SourcedSide>,
    games_per_matchup: usize,
    seed: u32,
) -> Result<MatchupResult> {
    let mut counters = MatchCounters::default();
    let mut tier_samples = Vec::new();
    let mut script_decisions = 0u64;
    let mut takeover_decisions = 0u64;
    let mut timeout_games = Vec::new();
    let mut engine_error_games = Vec::new();
    let matchup_linear = self_idx * cfg.opponents.len() + opp_idx;

    for g in 0..games_per_matchup {
        let (team0, team1) = pick_teams(self_def, opp_def, g, bench, team_by_id)?;

        // 种子与执行顺序/线程无关：由 (seed, 对位序号, 局号) 派生。
        let key = (matchup_linear as u64)
            .wrapping_mul(1_000_003)
            .wrapping_add(g as u64);
        let seed0 = game_seed(seed, key.wrapping_mul(2).wrapping_add(1));
        let seed1 = game_seed(seed, key.wrapping_mul(2).wrapping_add(2));
        let rng_seed = game_seed(seed, key.wrapping_mul(2).wrapping_add(9));

        let mut a0 = build_agent(self_def, cfg, all, 0)?;
        // mirror 的 `of = "self"` = 镜像当前行（真自身镜像）；其余 of = 固定镜像。
        let mut a1 = if opp_def.kind == "mirror" && opp_def.of.as_deref() == Some("self") {
            build_agent(self_def, cfg, all, 0)?
        } else {
            build_agent(opp_def, cfg, all, 0)?
        };
        a0.set_seed(seed0 as u64);
        a1.set_seed(seed1 as u64);

        let mut rng = SimpleRng::from_seed(rng_seed);
        let mut rec = TurnRecorder::benchmark();
        let outcome = run_game_guarded_opts(
            g,
            &team0,
            &team1,
            global_pool,
            &mut rng,
            &mut rec,
            &mut a0,
            &mut a1,
            None,
            &ScriptedOpts::default(),
        );
        counters.record(outcome.winner_idx, &outcome.end_reason, outcome.total_turns);
        match outcome.end_reason.as_str() {
            "max_turns" => timeout_games.push(g),
            "engine_error" => engine_error_games.push(g),
            _ => {}
        }

        if let SelfPlayAgent::Probe(p) = &a0 {
            let mut worlds = BTreeMap::new();
            for (k, v) in &p.last_world_simulation_counts {
                worlds.insert(k.to_string(), *v);
            }
            tier_samples.push(TierSample {
                opponent: opp_def.id.clone(),
                total_simulations: p.total_simulations,
                decisions: p.decisions,
                last_simulation_count: p.last_simulation_count,
                last_world_simulation_counts: worlds,
            });
        }
        if let SelfPlayAgent::Archetype(a) = &a1 {
            script_decisions += a.script_decisions;
            takeover_decisions += a.takeover_decisions;
        }
    }

    Ok(MatchupResult {
        counters,
        tier_samples,
        script_decisions,
        takeover_decisions,
        timeout_games,
        engine_error_games,
    })
}

/// 跑纳什保真度探针（ADR-087 度量①）并对接 bench 报告。
///
/// 仅在 `--nash-eval` 开启时调用；局面来源与 `self-play --nash-eval` 同口径
///（team_size=6 / skills=4；cache = 本 bench 固定队伍池，池空时 sampler 自身降级随机）。
fn run_nash_probe(
    positions: usize,
    seed: u32,
    rollout_turns: u32,
    db: &Db,
    bench_teams: &[SourcedSide],
    pool: &HashMap<String, BattleSkillSpec>,
) -> Result<NashEvalOutcome> {
    let data = GameData::load(db).context("nash_eval 预载种子库失败")?;
    let sampler = TeamSampler {
        cache: bench_teams.to_vec(),
        team_size: 6,
        skills_per_pet: 4,
        prior: None,
    };
    nash_eval::evaluate(
        &NashEvalArgs {
            positions,
            rollouts_per_cell: NASH_EVAL_ROLLOUTS_PER_CELL,
            rollout_turns,
            max_actions: NASH_EVAL_MAX_ACTIONS,
            gt_rollouts: None,
            seed,
            value_net: None,
            provider: None,
        },
        &data,
        &sampler,
        pool,
    )
}

/// 运行一次完整基准（无落盘；落盘由 [write_reports] 做）。
///
/// `nash_eval`：`None` = 默认关探针（快速 bench，报告写 `skipped_by_default`）；
/// `Some(N)` = 采样 N 个中局局面跑保真度探针（见 [run_nash_probe]）。
#[allow(clippy::too_many_arguments)]
pub fn run_bench(
    cfg: &PoolConfig,
    config_bytes: &[u8],
    config_path: &Path,
    db_path: &Path,
    games_per_matchup: usize,
    seed: u32,
    threads: usize,
    nash_eval: Option<usize>,
) -> Result<BenchRun> {
    if cfg.version != 1 {
        bail!(
            "ai_bench 仅支持 PoolConfig v1（实际 version={}）；v2/隐藏信息对抗池请使用 advisor_pool（L1-019 不静默忽略 hidden_world/world_policy）",
            cfg.version
        );
    }
    if games_per_matchup == 0 {
        bail!("games_per_matchup 必须 ≥1");
    }
    if nash_eval == Some(0) {
        bail!("--nash-eval 的采样局数必须 ≥1（0 无意义；默认关请省略该参数）");
    }
    let effective_threads = if threads == 0 {
        std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(1)
            .clamp(1, 8)
    } else {
        threads
    };
    let db = Db::open(db_path)
        .with_context(|| format!("打开种子库失败: {}", db_path.display()))?;
    let db_hash = manifest::hash_file(db_path).unwrap_or_else(|_| "unreadable".into());
    let global_pool: HashMap<String, BattleSkillSpec> = db
        .all_skills()?
        .iter()
        .map(|r| (r.name.clone(), convert::skill_row_to_spec(r)))
        .collect();
    if global_pool.is_empty() {
        bail!("种子库技能表为空");
    }

    let teams: Vec<BuiltTeam> = cfg
        .teams
        .iter()
        .map(|t| build_team(t, &db))
        .collect::<Result<_>>()?;
    let team_by_id: HashMap<String, SourcedSide> = teams
        .iter()
        .map(|t| (t.id.clone(), t.sourced.clone()))
        .collect();

    let bench_ids: Vec<String> = if cfg.bench_teams.is_empty() {
        teams.iter().map(|t| t.id.clone()).collect()
    } else {
        cfg.bench_teams.clone()
    };
    if bench_ids.is_empty() {
        bail!("bench_teams 解析后为空");
    }
    let bench_teams: Vec<SourcedSide> = bench_ids
        .iter()
        .map(|id| {
            team_by_id
                .get(id)
                .cloned()
                .ok_or_else(|| anyhow!("bench_teams 引用未定义队伍: {}", id))
        })
        .collect::<Result<_>>()?;

    let mut all: HashMap<String, AgentDef> = HashMap::new();
    for d in cfg.self_agents.iter().chain(cfg.opponents.iter()) {
        all.insert(d.id.clone(), d.clone());
    }

    let total_matchups = cfg.self_agents.len() * cfg.opponents.len();
    let mut results: Vec<Option<MatchupResult>> = (0..total_matchups).map(|_| None).collect();
    let next = std::sync::atomic::AtomicUsize::new(0);

    let run_one = |i: usize| -> Result<MatchupResult> {
        let self_idx = i / cfg.opponents.len();
        let opp_idx = i % cfg.opponents.len();
        run_matchup(
            self_idx,
            opp_idx,
            &cfg.self_agents[self_idx],
            &cfg.opponents[opp_idx],
            cfg,
            &all,
            &global_pool,
            &bench_teams,
            &team_by_id,
            games_per_matchup,
            seed,
        )
    };

    if effective_threads <= 1 {
        for i in 0..total_matchups {
            results[i] = Some(run_one(i)?);
        }
    } else {
        use std::sync::mpsc;
        let (tx, rx) = mpsc::channel::<(usize, Result<MatchupResult>)>();
        std::thread::scope(|scope| {
            for _ in 0..effective_threads.min(total_matchups) {
                let tx = tx.clone();
                let next = &next;
                let run_one = &run_one;
                scope.spawn(move || loop {
                    let i = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                    if i >= total_matchups {
                        break;
                    }
                    if tx.send((i, run_one(i))).is_err() {
                        break;
                    }
                });
            }
            drop(tx);
            for (i, r) in rx {
                match r {
                    Ok(v) => results[i] = Some(v),
                    Err(e) => eprintln!("[ai-bench] matchup {i} 失败: {e:#}"),
                }
            }
        });
        for (i, slot) in results.iter().enumerate() {
            if slot.is_none() {
                bail!("matchup {i} 未产出结果（线程失败，见 stderr）");
            }
        }
    }

    let mut matrix: Vec<Value> = Vec::new();
    let mut tier_samples: BTreeMap<String, Vec<TierSample>> = BTreeMap::new();
    let mut archetype_usage: BTreeMap<String, (u64, u64)> = BTreeMap::new();
    let mut timeout_rows: Vec<Value> = Vec::new();
    let mut engine_error_rows: Vec<Value> = Vec::new();
    let mut total_games = 0usize;
    for i in 0..total_matchups {
        let r = results[i].take().expect("已断言非空");
        let self_idx = i / cfg.opponents.len();
        let opp_idx = i % cfg.opponents.len();
        let self_def = &cfg.self_agents[self_idx];
        let opp_def = &cfg.opponents[opp_idx];
        total_games += r.counters.games;
        if !r.tier_samples.is_empty() {
            tier_samples
                .entry(self_def.id.clone())
                .or_default()
                .extend(r.tier_samples);
        }
        if r.script_decisions > 0 || r.takeover_decisions > 0 {
            let e = archetype_usage.entry(opp_def.id.clone()).or_insert((0, 0));
            e.0 += r.script_decisions;
            e.1 += r.takeover_decisions;
        }
        if !r.timeout_games.is_empty() {
            timeout_rows.push(json!({
                "self": self_def.id,
                "opponent": opp_def.id,
                "count": r.timeout_games.len(),
                "games": r.timeout_games,
            }));
        }
        if !r.engine_error_games.is_empty() {
            engine_error_rows.push(json!({
                "self": self_def.id,
                "opponent": opp_def.id,
                "count": r.engine_error_games.len(),
                "games": r.engine_error_games,
            }));
        }
        matrix.push(json!({
            "self": self_def.id,
            "self_label": self_def.label.clone().unwrap_or_else(|| self_def.id.clone()),
            "opponent": opp_def.id,
            "opponent_label": opp_def.label.clone().unwrap_or_else(|| opp_def.id.clone()),
            "games": r.counters.games,
            "wins": r.counters.wins,
            "losses": r.counters.losses,
            "timeouts": r.counters.timeouts,
            "engine_errors": r.counters.engine_errors,
            "decided": r.counters.decided(),
            "win_rate": r.counters.win_rate().map(round4),
            "win_rate_incl_timeouts": r.counters.win_rate_incl_timeouts().map(round4),
            "avg_turns": round4(r.counters.avg_turns()),
            "end_reasons": r.counters.end_reasons,
        }));
    }

    let tier_summary = build_tier_summary(cfg, &tier_samples, &matrix);
    let sanity = build_sanity(cfg, &matrix);
    let teams_report: Vec<Value> = teams
        .iter()
        .map(|t| {
            json!({
                "id": t.id,
                "label": t.label,
                "source": t.source,
                "note": t.note,
                "degradations": t.degradations,
                "pets": t.pets.iter().map(|p| json!({
                    "name": p.name,
                    "form_uid": p.form_uid,
                    "trait": p.trait_name,
                    "skills": p.skills.iter().map(|s| s.name.clone()).collect::<Vec<_>>(),
                    "leader_forms": p.leader_forms,
                    "leader_trait": p.leader_trait_name,
                })).collect::<Vec<_>>(),
            })
        })
        .collect();

    // 纳什保真度探针（RM-AI-007 降级项收口）：默认不跑；`--nash-eval N` 时
    // 采样 N 个中局局面出实测值。失败以 status=error 显式登记，不拖垮矩阵结果。
    let nash_eval_row = match nash_eval {
        None => NashEvalRow::SkippedByDefault {
            reason: "默认不跑纳什保真度探针（ADR-087 度量①需要中局局面采样 + 长 rollout 支付矩阵）；传 `--nash-eval [N]` 开启，N = 采样局数（省略时 8）。".to_string(),
        },
        Some(positions) => match run_nash_probe(
            positions,
            seed,
            cfg.rollout_turns.unwrap_or(20),
            &db,
            &bench_teams,
            &global_pool,
        ) {
            Ok(outcome) => {
                println!(
                    "[ai-bench] nash_eval 实测: positions={}/{} cells={} rollout TV={:.4} MAE={:.4} value_net_arm={}",
                    outcome.positions_captured,
                    outcome.positions_requested,
                    outcome.rollout_arm.cells,
                    outcome.rollout_arm.mean_tv_distance,
                    outcome.rollout_arm.mae,
                    if outcome.value_net_arm.is_some() { "measured" } else { "skipped" },
                );
                NashEvalRow::Measured { outcome }
            }
            Err(e) => {
                eprintln!("[ai-bench] nash_eval 探针失败（报告登记 status=error）: {e:#}");
                NashEvalRow::Error {
                    reason: format!("{e:#}"),
                    requested_positions: positions,
                }
            }
        },
    };

    let report = json!({
        "schema": SCHEMA,
        // 唯一时间字段（selftest / diff 时剔除）。
        "generated_at": std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0),
        "manifest": {
            "engine_rev": manifest::git_rev(),
            "engine_source_hash": manifest::engine_source_hash(),
            "db_path": display_path(db_path),
            "db_hash": db_hash,
            "config_path": display_path(config_path),
            "config_fnv1a64": format!("{:016x}", manifest::fnv1a64(config_bytes)),
            "pool_version": cfg.version,
            "pool_name": cfg.name,
            "seed": seed,
            "games_per_matchup": games_per_matchup,
            "total_games": total_games,
            // 种子按 (seed, 对位, 局号) 派生，与线程数/完成顺序无关（ADR-068）。
            "threads": effective_threads,
        },
        "pool": {
            "self": cfg.self_agents,
            "opponents": cfg.opponents,
        },
        "teams": teams_report,
        // 语料溯源与已知限制（队伍「从哪来」、哪些配置不是语料真值）。
        "corpus_provenance": cfg.corpus,
        "bench_teams": cfg.bench_teams,
        "win_rate_matrix": matrix,
        // 超时局（`max_turns`）单列：不计胜场（ADR-068）。
        "timeouts": timeout_rows,
        // 引擎异常局单列：整局样本丢弃（ADR-058）。
        "engine_errors": engine_error_rows,
        "tier_summary": tier_summary,
        // 纳什保真度探针（ADR-087 度量①）：默认 skipped_by_default / 开启时 measured / 失败 error。
        "nash_eval": serde_json::to_value(&nash_eval_row).expect("nash_eval 行可序列化"),
        "sanity": sanity,
        "archetype_usage": archetype_usage.iter().map(|(k, v)| json!({
            "opponent": k,
            "script_decisions": v.0,
            "takeover_decisions": v.1,
        })).collect::<Vec<_>>(),
        "notes": cfg.notes,
        "degradations": {
            "weak_ismcts": "确定性退化：IsmctsAgent 无种子接口（内部 MctsAgent 走墙钟）⇒ 弱配臂用单 world 种子态 MCTS + RandomRolloutPolicy + 低迭代预算；多 world PoG 未接入（不可复现）。",
            "tier_world_count": "档位 world_count（Free=1/Standard=3/Elite=8）未生效：多 world ISMCTS 无种子接口；报告里的 last_world_simulation_counts 只有单 world 键 0。档位差异由 time_limit_ms 派生的种子态迭代预算体现（time/4，与 MctsAgent 标定同源）。",
            "mirror_small_sample": "镜像 sanity 为小样本（games_per_matchup 局），胜率按 35%~65% 宽容带判定；不在带内时在 sanity.note 显式标注，不隐藏。",
        },
    });

    let markdown = render_markdown(&report);
    Ok(BenchRun {
        report,
        markdown,
        json_path: PathBuf::new(),
        markdown_path: PathBuf::new(),
        total_games,
    })
}

fn pick_teams(
    self_def: &AgentDef,
    opp_def: &AgentDef,
    g: usize,
    bench: &[SourcedSide],
    team_by_id: &HashMap<String, SourcedSide>,
) -> Result<(SourcedSide, SourcedSide)> {
    let n = bench.len();
    let self_team = if self_def.kind == "archetype" {
        let id = self_def
            .team
            .as_deref()
            .ok_or_else(|| anyhow!("archetype {} 缺 team", self_def.id))?;
        team_by_id
            .get(id)
            .cloned()
            .ok_or_else(|| anyhow!("archetype 队伍未定义: {}", id))?
    } else {
        // 普通对局轮换：局号 g 决定本方队伍，相邻队伍作对手——4 局下两队各当 2 次先手。
        bench[g % n].clone()
    };
    let opp_team = if opp_def.kind == "archetype" {
        let id = opp_def
            .team
            .as_deref()
            .ok_or_else(|| anyhow!("archetype {} 缺 team", opp_def.id))?;
        team_by_id
            .get(id)
            .cloned()
            .ok_or_else(|| anyhow!("archetype 队伍未定义: {}", id))?
    } else if opp_def.kind == "mirror" {
        // 镜像 = 同队同配（换种子）判先后手/对称性，而不是换队。
        self_team.clone()
    } else {
        bench[(g + 1) % n].clone()
    };
    Ok((self_team, opp_team))
}

fn round4(v: f64) -> f64 {
    (v * 10_000.0).round() / 10_000.0
}

fn build_tier_summary(
    cfg: &PoolConfig,
    samples: &BTreeMap<String, Vec<TierSample>>,
    matrix: &[Value],
) -> Vec<Value> {
    let mut out = Vec::new();
    for self_def in &cfg.self_agents {
        if self_def.kind != "tier" {
            continue;
        }
        let grade = parse_grade(self_def.tier.as_deref().unwrap_or(""))
            .expect("validate 已校验档位");
        let ai = AiConfig::for_grade(grade);
        let list = samples.get(&self_def.id).cloned().unwrap_or_default();
        let games = list.len();
        let total_sims: u64 = list.iter().map(|s| s.total_simulations).sum();
        let decisions: u64 = list.iter().map(|s| s.decisions).sum();
        let last = list.last();
        let mut per_opp: BTreeMap<String, (usize, u64, u64)> = BTreeMap::new();
        for s in &list {
            let e = per_opp.entry(s.opponent.clone()).or_insert((0, 0, 0));
            e.0 += 1;
            e.1 += s.total_simulations;
            e.2 += s.decisions;
        }
        // 聚合胜率（排除超时/异常局），从矩阵行还原。
        let mut wins = 0usize;
        let mut decided = 0usize;
        let mut timeouts = 0usize;
        for row in matrix.iter().filter(|r| r["self"] == self_def.id.as_str()) {
            wins += row["wins"].as_u64().unwrap_or(0) as usize;
            decided += row["decided"].as_u64().unwrap_or(0) as usize;
            timeouts += row["timeouts"].as_u64().unwrap_or(0) as usize;
        }
        out.push(json!({
            "self": self_def.id,
            "label": self_def.label.clone().unwrap_or_else(|| self_def.id.clone()),
            "tier": self_def.tier,
            "time_limit_ms": ai.time_limit_ms,
            "seeded_iteration_budget": (ai.time_limit_ms / 4).max(1),
            // 配置声明的 world 数（Free=1/Standard=3/Elite=8）；当前种子态只跑 1 个 world。
            "configured_world_count": ai.world_count,
            "effective_worlds": 1,
            "rollout_turns": cfg.rollout_turns.unwrap_or(20),
            "games": games,
            "wins": wins,
            "decided": decided,
            "timeouts": timeouts,
            "win_rate": if decided == 0 { Value::Null } else { json!(round4(wins as f64 / decided as f64)) },
            "mean_simulations_per_game": if games == 0 { 0.0 } else { round4(total_sims as f64 / games as f64) },
            "mean_simulations_per_decision": if decisions == 0 { 0.0 } else { round4(total_sims as f64 / decisions as f64) },
            "total_simulations": total_sims,
            "total_decisions": decisions,
            "last_simulation_count": last.map(|s| s.last_simulation_count),
            "last_world_simulation_counts": last.map(|s| s.last_world_simulation_counts.clone()),
            "per_opponent": per_opp.iter().map(|(opp, (g, sims, dec))| json!({
                "opponent": opp,
                "games": g,
                "mean_simulations_per_game": if *g == 0 { 0.0 } else { round4(*sims as f64 / *g as f64) },
                "mean_simulations_per_decision": if *dec == 0 { 0.0 } else { round4(*sims as f64 / *dec as f64) },
            })).collect::<Vec<_>>(),
            "note": "种子态单 world（多 world ISMCTS 无种子接口，见 degradations.tier_world_count）。",
        }));
    }
    out
}

fn build_sanity(cfg: &PoolConfig, matrix: &[Value]) -> Value {
    let Some(mirror) = cfg.opponents.iter().find(|d| d.kind == "mirror") else {
        return json!({
            "status": "not_configured",
            "reason": "对手池未配置 mirror 条目",
            "band": [MIRROR_BAND.0, MIRROR_BAND.1],
        });
    };
    let rows: Vec<&Value> = matrix
        .iter()
        .filter(|r| r["opponent"] == mirror.id.as_str())
        .collect();
    let games: usize = rows.iter().map(|r| r["games"].as_u64().unwrap_or(0) as usize).sum();
    let wins: usize = rows.iter().map(|r| r["wins"].as_u64().unwrap_or(0) as usize).sum();
    let decided: usize = rows.iter().map(|r| r["decided"].as_u64().unwrap_or(0) as usize).sum();
    let timeouts: usize = rows.iter().map(|r| r["timeouts"].as_u64().unwrap_or(0) as usize).sum();
    let rate = if decided == 0 {
        None
    } else {
        Some(wins as f64 / decided as f64)
    };
    let in_band = rate
        .map(|r| r >= MIRROR_BAND.0 && r <= MIRROR_BAND.1)
        .unwrap_or(false);
    json!({
        "status": "ok",
        "opponent": mirror.id,
        "of": mirror.of,
        "games": games,
        "wins": wins,
        "decided": decided,
        "timeouts": timeouts,
        "win_rate": rate.map(round4),
        "band": [MIRROR_BAND.0, MIRROR_BAND.1],
        "in_band": in_band,
        "note": if in_band {
            "镜像胜率在 4 局小样本宽容带内。".to_string()
        } else {
            format!(
                "镜像胜率 {:.1}% 不在 {:.0}%~{:.0}% 宽容带内：小样本（{} 局，decided {}）统计波动或引擎先后手偏差；按验收口径标注，不隐藏。",
                rate.unwrap_or(0.0) * 100.0,
                MIRROR_BAND.0 * 100.0,
                MIRROR_BAND.1 * 100.0,
                games,
                decided
            )
        },
    })
}

fn fmt_rate(rate: &Value) -> String {
    match rate.as_f64() {
        Some(v) => format!("{:.1}%", v * 100.0),
        None => "—".to_string(),
    }
}

fn render_markdown(report: &Value) -> String {
    let m = &report["manifest"];
    let mut s = String::new();
    s.push_str("# AI bench 基线报告（RM-AI-007）\n\n");
    s.push_str(&format!("- schema: `{}`\n", report["schema"].as_str().unwrap_or("")));
    s.push_str(&format!(
        "- engine_rev: `{}`\n- engine_source_hash: `{}`\n- db_hash: `{}`\n- config_fnv1a64: `{}`\n- seed: `{}` · games/matchup: `{}` · total games: `{}`\n\n",
        m["engine_rev"].as_str().unwrap_or(""),
        m["engine_source_hash"].as_str().unwrap_or("null"),
        m["db_hash"].as_str().unwrap_or(""),
        m["config_fnv1a64"].as_str().unwrap_or(""),
        m["seed"],
        m["games_per_matchup"],
        m["total_games"],
    ));

    s.push_str("## 胜率矩阵（受测方 × 对手池）\n\n");
    let matrix = report["win_rate_matrix"].as_array().cloned().unwrap_or_default();
    let selfs: Vec<&str> = {
        let mut v: Vec<&str> = Vec::new();
        for r in &matrix {
            let id = r["self"].as_str().unwrap_or("");
            if !v.contains(&id) {
                v.push(id);
            }
        }
        v
    };
    let opps: Vec<&str> = {
        let mut v: Vec<&str> = Vec::new();
        for r in &matrix {
            let id = r["opponent"].as_str().unwrap_or("");
            if !v.contains(&id) {
                v.push(id);
            }
        }
        v
    };
    s.push_str("| self \\ opponent |");
    for o in &opps {
        s.push_str(&format!(" {o} |"));
    }
    s.push('\n');
    s.push_str("|---|");
    for _ in &opps {
        s.push_str("---|");
    }
    s.push('\n');
    for self_id in &selfs {
        s.push_str(&format!("| {self_id} |"));
        for o in &opps {
            let row = matrix
                .iter()
                .find(|r| r["self"] == *self_id && r["opponent"] == *o);
            match row {
                Some(r) => {
                    let mut cell = format!(
                        "{}/{} ({})",
                        r["wins"],
                        r["decided"],
                        fmt_rate(&r["win_rate"])
                    );
                    let to = r["timeouts"].as_u64().unwrap_or(0);
                    let ee = r["engine_errors"].as_u64().unwrap_or(0);
                    if to > 0 || ee > 0 {
                        cell.push_str(&format!(" · 超时 {to} · 异常 {ee}"));
                    }
                    s.push_str(&format!(" {cell} |"));
                }
                None => s.push_str(" — |"),
            }
        }
        s.push('\n');
    }
    s.push_str("\n> 单元格 = 胜/已决局（排除超时与引擎异常）；超时局单列不计胜场（ADR-068）。\n\n");

    s.push_str("## 分档位预算（ai_config 现有档位）\n\n");
    s.push_str("| self | 档位 | time_limit_ms | 种子态迭代预算 | 配置 world 数 | 实际 world 数 | games | 胜率 | 每局平均模拟 | 每决策平均模拟 | last_simulation_count |\n");
    s.push_str("|---|---|---|---|---|---|---|---|---|---|---|\n");
    for t in report["tier_summary"].as_array().cloned().unwrap_or_default() {
        s.push_str(&format!(
            "| {} | {} | {} | {} | {} | {} | {} | {} | {:.2} | {:.2} | {} |\n",
            t["self"].as_str().unwrap_or(""),
            t["tier"].as_str().unwrap_or(""),
            t["time_limit_ms"],
            t["seeded_iteration_budget"],
            t["configured_world_count"],
            t["effective_worlds"],
            t["games"],
            fmt_rate(&t["win_rate"]),
            t["mean_simulations_per_game"].as_f64().unwrap_or(0.0),
            t["mean_simulations_per_decision"].as_f64().unwrap_or(0.0),
            t["last_simulation_count"],
        ));
    }
    s.push_str("\n> `last_world_simulation_counts` 见 JSON（当前单 world 退化，仅键 `0`）。\n\n");

    s.push_str("## nash_eval（评估器健康度）\n\n");
    let nash = &report["nash_eval"];
    match nash["status"].as_str().unwrap_or("") {
        "measured" => {
            let o = &nash["outcome"];
            let arm = &o["rollout_arm"];
            s.push_str(&format!(
                "- status: `measured`\n- 采样局面: `{}/{}`（目标回合 3..=20 均匀铺开，种子确定）\n- 每格 rollout 数: `{}` · 真值: `{}` 次/格 · 动作裁剪上限: `{}`\n- rollout 臂: cells `{}` · MAE `{:.4}` · max|Δ| `{:.4}` · 均衡 TV `{:.4}` · build_ms mean/max `{:.1}/{}`\n",
                o["positions_captured"],
                o["positions_requested"],
                o["rollouts_per_cell"],
                o["gt_rollouts_per_cell"],
                o["nash_max_actions"],
                arm["cells"],
                arm["mae"].as_f64().unwrap_or(0.0),
                arm["max_abs_diff"].as_f64().unwrap_or(0.0),
                arm["mean_tv_distance"].as_f64().unwrap_or(0.0),
                arm["mean_build_ms"].as_f64().unwrap_or(0.0),
                arm["max_build_ms"],
            ));
            let vn = &o["value_net_arm"];
            if vn.is_null() {
                s.push_str("- value_net 臂: 未提供模型，跳过（本行只测 rollout 评估器）\n");
            } else {
                s.push_str(&format!(
                    "- value_net 臂: cells `{}` · MAE `{:.4}` · max|Δ| `{:.4}` · 均衡 TV `{:.4}` · build_ms mean/max `{:.1}/{}`\n",
                    vn["cells"],
                    vn["mae"].as_f64().unwrap_or(0.0),
                    vn["max_abs_diff"].as_f64().unwrap_or(0.0),
                    vn["mean_tv_distance"].as_f64().unwrap_or(0.0),
                    vn["mean_build_ms"].as_f64().unwrap_or(0.0),
                    vn["max_build_ms"],
                ));
            }
            s.push_str(&format!("- note: {}\n\n", o["note"].as_str().unwrap_or("")));
        }
        "error" => {
            s.push_str(&format!(
                "- status: `error`\n- 请求采样局数: `{}`\n- reason: {}\n\n",
                nash["requested_positions"],
                nash["reason"].as_str().unwrap_or(""),
            ));
        }
        other => {
            s.push_str(&format!(
                "- status: `{other}`\n- reason: {}\n\n",
                nash["reason"].as_str().unwrap_or(""),
            ));
        }
    }

    s.push_str("## 镜像 sanity\n\n");
    let san = &report["sanity"];
    s.push_str(&format!(
        "- opponent: `{}`（of `{}`）\n- 胜率: {} · 已决 {} / 总局 {}\n- 宽容带: {:.0}%~{:.0}% · in_band: `{}`\n- note: {}\n\n",
        san["opponent"].as_str().unwrap_or(""),
        san["of"].as_str().unwrap_or(""),
        fmt_rate(&san["win_rate"]),
        san["decided"],
        san["games"],
        MIRROR_BAND.0 * 100.0,
        MIRROR_BAND.1 * 100.0,
        san["in_band"],
        san["note"].as_str().unwrap_or(""),
    ));

    s.push_str("## 超时局（max_turns）单列\n\n");
    let timeout_rows = report["timeouts"].as_array().cloned().unwrap_or_default();
    if timeout_rows.is_empty() {
        s.push_str("- 无超时局。\n");
    } else {
        for r in &timeout_rows {
            s.push_str(&format!(
                "- {} vs {}: 超时 {} 局（局号 {:?}），不计胜场。\n",
                r["self"].as_str().unwrap_or(""),
                r["opponent"].as_str().unwrap_or(""),
                r["count"],
                r["games"],
            ));
        }
    }
    s.push('\n');
    s.push_str("## 引擎异常局单列\n\n");
    let error_rows = report["engine_errors"].as_array().cloned().unwrap_or_default();
    if error_rows.is_empty() {
        s.push_str("- 无引擎异常局。\n");
    } else {
        for r in &error_rows {
            s.push_str(&format!(
                "- {} vs {}: 异常 {} 局（局号 {:?}），整局样本丢弃。\n",
                r["self"].as_str().unwrap_or(""),
                r["opponent"].as_str().unwrap_or(""),
                r["count"],
                r["games"],
            ));
        }
    }
    s.push('\n');

    s.push_str("## 队伍（固定配置，来源 + 降级）\n\n");
    s.push_str("> 语料聚类溯源、替换项与已知限制见 JSON 的 `corpus_provenance`；构建期降级见各队伍下 `[降级]`。\n\n");
    for t in report["teams"].as_array().cloned().unwrap_or_default() {
        s.push_str(&format!(
            "- **{}** ({}) — source: `{}`{}\n",
            t["label"].as_str().unwrap_or(""),
            t["id"].as_str().unwrap_or(""),
            t["source"].as_str().unwrap_or(""),
            t["note"]
                .as_str()
                .map(|n| format!("，note: {n}"))
                .unwrap_or_default(),
        ));
        for p in t["pets"].as_array().cloned().unwrap_or_default() {
            s.push_str(&format!(
                "  - {}：{}（特性 {}）技能 [{}]{}\n",
                p["name"].as_str().unwrap_or(""),
                p["form_uid"].as_str().unwrap_or(""),
                p["trait"].as_str().unwrap_or("—"),
                p["skills"]
                    .as_array()
                    .map(|a| a
                        .iter()
                        .filter_map(|s| s.as_str())
                        .collect::<Vec<_>>()
                        .join(", "))
                    .unwrap_or_default(),
                p["leader_forms"]
                    .as_array()
                    .filter(|a| !a.is_empty())
                    .map(|a| format!(
                        " · 首领形态 [{}]",
                        a.iter()
                            .filter_map(|s| s.as_str())
                            .collect::<Vec<_>>()
                            .join(", ")
                    ))
                    .unwrap_or_default(),
            ));
        }
        if let Some(d) = t["degradations"].as_array() {
            for x in d {
                s.push_str(&format!("  - [降级] {}\n", x.as_str().unwrap_or("")));
            }
        }
    }
    s.push('\n');

    s.push_str("## 显式登记的口径退化\n\n");
    if let Some(d) = report["degradations"].as_object() {
        for (k, v) in d {
            s.push_str(&format!("- **{k}**: {}\n", v.as_str().unwrap_or("")));
        }
    }
    s.push_str("\n## 说明\n\n");
    for n in report["notes"].as_array().cloned().unwrap_or_default() {
        s.push_str(&format!("- {}\n", n.as_str().unwrap_or("")));
    }
    s.push_str("\n> 复现：同一 `--config` / `--seed` / `--games-per-matchup` 重跑，去除 `generated_at` 后报告逐字节一致（`--selftest` 机械校验）。\n");
    s
}

// ─────────────────────────── 落盘 / 自检 ───────────────────────────

/// 报告文件名（确定性：seed 决定，不含运行时刻）。
pub fn report_stem(seed: u32) -> String {
    format!("ai_bench_seed{seed}")
}

pub fn write_reports(mut run: BenchRun, out_dir: &Path, seed: u32) -> Result<BenchRun> {
    std::fs::create_dir_all(out_dir)
        .with_context(|| format!("创建报告目录失败: {}", out_dir.display()))?;
    let stem = report_stem(seed);
    let json_path = out_dir.join(format!("{stem}.json"));
    let markdown_path = out_dir.join(format!("{stem}.md"));
    std::fs::write(
        &json_path,
        serde_json::to_string_pretty(&run.report)? + "\n",
    )
    .with_context(|| format!("写 JSON 报告失败: {}", json_path.display()))?;
    std::fs::write(&markdown_path, &run.markdown)
        .with_context(|| format!("写 Markdown 报告失败: {}", markdown_path.display()))?;
    run.json_path = json_path;
    run.markdown_path = markdown_path;
    Ok(run)
}

/// 递归剔除时间字段（比较/落盘 diff 用）。
pub fn strip_timestamps(value: &mut Value) {
    match value {
        Value::Object(map) => {
            for key in TIMESTAMP_KEYS {
                map.remove(*key);
            }
            for (_, v) in map.iter_mut() {
                strip_timestamps(v);
            }
        }
        Value::Array(items) => {
            for v in items {
                strip_timestamps(v);
            }
        }
        _ => {}
    }
}

/// 去时间戳后的规范 JSON 文本（serde_json 默认对象键有序 ⇒ 逐字节可比）。
pub fn canonical_without_timestamps(value: &Value) -> String {
    let mut v = value.clone();
    strip_timestamps(&mut v);
    serde_json::to_string(&v).expect("JSON Value 可序列化")
}

/// `--selftest`：同 seed 双跑，去时间戳后逐字节一致；不一致返回 Err（CLI exit 非 0）。
///
/// 覆盖两条路径：
/// - 默认路径（探针关）双跑，验既有 matrix/tier/sanity 等全量报告；
/// - 探针路径（`--nash-eval` 开，N = [NASH_SELFTEST_POSITIONS] 最小值）双跑，
///   验实测行同样确定性可复现（探针自身耗时由最小 N 压住）。
pub fn self_test(
    cfg: &PoolConfig,
    config_bytes: &[u8],
    config_path: &Path,
    db_path: &Path,
    games_per_matchup: usize,
    seed: u32,
) -> Result<()> {
    let compare = |a: &BenchRun, b: &BenchRun, label: &str| -> Result<()> {
        let ca = canonical_without_timestamps(&a.report);
        let cb = canonical_without_timestamps(&b.report);
        if ca != cb {
            let pos = ca
                .bytes()
                .zip(cb.bytes())
                .position(|(x, y)| x != y)
                .unwrap_or(ca.len().min(cb.len()));
            let lo = pos.saturating_sub(120);
            let hi_a = (pos + 120).min(ca.len());
            let hi_b = (pos + 120).min(cb.len());
            let a_snip = String::from_utf8_lossy(&ca.as_bytes()[lo..hi_a]);
            let b_snip = String::from_utf8_lossy(&cb.as_bytes()[lo..hi_b]);
            bail!(
                "selftest 失败（{label}）：同 seed 双跑报告（去时间戳）不一致（首个差异字节 {pos}）\n--- run A ---\n{a_snip}\n--- run B ---\n{b_snip}"
            );
        }
        Ok(())
    };

    // 双跑都用自动线程数：既验同 seed 复现，也验「种子与执行线程/完成顺序无关」（ADR-068）。
    let a = run_bench(cfg, config_bytes, config_path, db_path, games_per_matchup, seed, 0, None)?;
    let b = run_bench(cfg, config_bytes, config_path, db_path, games_per_matchup, seed, 0, None)?;
    compare(&a, &b, "默认路径（探针关）")?;

    // 探针路径：最小 N，验 `--nash-eval` 报告行同样逐字节可复现。
    let c = run_bench(
        cfg,
        config_bytes,
        config_path,
        db_path,
        games_per_matchup,
        seed,
        0,
        Some(NASH_SELFTEST_POSITIONS),
    )?;
    let d = run_bench(
        cfg,
        config_bytes,
        config_path,
        db_path,
        games_per_matchup,
        seed,
        0,
        Some(NASH_SELFTEST_POSITIONS),
    )?;
    compare(&c, &d, "探针路径（--nash-eval）")?;

    println!(
        "[ai-bench] selftest OK：{} 局 × 2 次运行（默认路径）+ 探针 N={} × 2 次运行（--nash-eval），去时间戳报告逐字节一致（seed={seed}, games/matchup={games_per_matchup}）",
        a.total_games, NASH_SELFTEST_POSITIONS
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::nash_eval::ArmMetrics;

    #[test]
    fn game_seed_is_stable_and_separated() {
        let a = game_seed(20261211, 0);
        let b = game_seed(20261211, 0);
        let c = game_seed(20261211, 1);
        assert_eq!(a, b, "同 (seed,key) 必须逐位一致");
        assert_ne!(a, c, "不同 key 必须换流");
        assert_eq!(a & 1, 1, "mix_seed 末位取奇（现有数据链口径）");
    }

    #[test]
    fn canonical_ignores_timestamps_only() {
        let base = json!({
            "schema": SCHEMA,
            "generated_at": 1,
            "matrix": [{"win_rate": 0.5, "started_at": "a"}],
            "nested": {"duration_ms": 12, "mean_build_ms": 5, "x": [1, 2]},
        });
        let mut newer = base.clone();
        newer["generated_at"] = json!(999);
        newer["matrix"][0]["started_at"] = json!("b");
        newer["nested"]["duration_ms"] = json!(99);
        newer["nested"]["mean_build_ms"] = json!(77);
        assert_eq!(
            canonical_without_timestamps(&base),
            canonical_without_timestamps(&newer)
        );

        let mut changed = base.clone();
        changed["matrix"][0]["win_rate"] = json!(0.75);
        assert_ne!(
            canonical_without_timestamps(&base),
            canonical_without_timestamps(&changed)
        );
    }

    #[test]
    fn pool_config_parses_minimal_config() {
        let raw = r#"{
            "version": 1,
            "self": [{"id":"tier_free","kind":"tier","tier":"free"}],
            "opponents": [
                {"id":"rule","kind":"rule_based"},
                {"id":"habit","kind":"habitual","epsilon":0.3},
                {"id":"weak","kind":"weak_ismcts","iterations":8},
                {"id":"mirror","kind":"mirror","of":"tier_free"},
                {"id":"snow","kind":"archetype","team":"t","template":"T7","script_turns":5},
                {"id":"snow2","kind":"archetype","team":"t"}
            ],
            "teams": [{"id":"t","pets":[{"name":"雪影娃娃","skills":["冬至"]}]}]
        }"#;
        let cfg = PoolConfig::from_slice(raw.as_bytes()).expect("最小配置可解析");
        assert_eq!(cfg.self_agents.len(), 1);
        assert_eq!(cfg.opponents.len(), 6);
        assert_eq!(cfg.opponents[1].epsilon, Some(0.3));
        assert_eq!(cfg.opponents[4].template.as_deref(), Some("T7"));
        assert!(cfg.validate().is_ok());
    }

    #[test]
    fn pool_config_rejects_unknown_kind_and_short_pool() {
        let raw = r#"{
            "version": 1,
            "self": [{"id":"x","kind":"tier","tier":"free"}],
            "opponents": [{"id":"a","kind":"rule_based"}],
            "teams": [{"id":"t","pets":[{"name":"雪影娃娃"}]}]
        }"#;
        let err = PoolConfig::from_slice(raw.as_bytes()).unwrap_err().to_string();
        assert!(err.contains("对手池条目不足"), "实际: {err}");

        let raw2 = r#"{
            "version": 1,
            "self": [{"id":"x","kind":"nope"}],
            "opponents": [
                {"id":"a","kind":"rule_based"},{"id":"b","kind":"rule_based"},
                {"id":"c","kind":"rule_based"},{"id":"d","kind":"rule_based"},
                {"id":"e","kind":"rule_based"},{"id":"f","kind":"rule_based"}
            ],
            "teams": [{"id":"t","pets":[{"name":"雪影娃娃"}]}]
        }"#;
        let err = PoolConfig::from_slice(raw2.as_bytes()).unwrap_err().to_string();
        assert!(err.contains("kind 未知"), "实际: {err}");
    }

    #[test]
    fn pool_config_accepts_student_kind_and_requires_model() {
        let make = |model: Option<&str>| {
            let model_field = match model {
                Some(m) => format!(r#","model":"{m}""#),
                None => String::new(),
            };
            format!(
                r#"{{
                    "version": 2,
                    "self": [{{"id":"student_balanced","kind":"student"{model_field}}}],
                    "opponents": [
                        {{"id":"a","kind":"rule_based"}},{{"id":"b","kind":"rule_based"}},
                        {{"id":"c","kind":"rule_based"}},{{"id":"d","kind":"rule_based"}},
                        {{"id":"e","kind":"rule_based"}},{{"id":"f","kind":"rule_based"}}
                    ],
                    "teams": [{{"id":"t","pets":[{{"name":"雪影娃娃"}}]}}]
                }}"#
            )
        };
        let ok = PoolConfig::from_slice(make(Some("model.onnx")).as_bytes()).expect("解析");
        assert!(ok.validate().is_ok(), "student kind + model 应通过校验");
        let err = PoolConfig::from_slice(make(None).as_bytes())
            .unwrap_err()
            .to_string();
        assert!(err.contains("缺 model"), "实际: {err}");
    }

    #[test]
    fn pool_config_rejects_unknown_field_typos() {
        let raw = r#"{
            "version": 1,
            "self": [{"id":"x","kind":"tier","teir":"free"}],
            "opponents": [],
            "teams": []
        }"#;
        let err = PoolConfig::from_slice(raw.as_bytes()).unwrap_err().to_string();
        assert!(err.contains("解析失败"), "实际: {err}");
    }

    #[test]
    fn nash_eval_row_roundtrips_three_states() {
        let skipped = NashEvalRow::SkippedByDefault {
            reason: "默认不跑".into(),
        };
        let error = NashEvalRow::Error {
            reason: "boom".into(),
            requested_positions: 4,
        };
        let measured = NashEvalRow::Measured {
            outcome: NashEvalOutcome {
                positions_requested: 2,
                positions_captured: 2,
                rollouts_per_cell: 8,
                gt_rollouts_per_cell: 64,
                nash_max_actions: 4,
                value_net: None,
                rollout_arm: ArmMetrics {
                    positions: 2,
                    cells: 8,
                    mae: 0.125,
                    max_abs_diff: 0.5,
                    mean_tv_distance: 0.0625,
                    mean_build_ms: 12.5,
                    max_build_ms: 20,
                },
                value_net_arm: None,
                note: "真值 = 64 次 rollout/格".into(),
            },
        };

        for (row, status) in [
            (&skipped, "skipped_by_default"),
            (&measured, "measured"),
            (&error, "error"),
        ] {
            let v = serde_json::to_value(row).expect("nash_eval 行可序列化");
            assert_eq!(v["status"], json!(status), "状态标签必须显式可判");
            let back: NashEvalRow =
                serde_json::from_value(v).expect("三态报告行均可反序列化");
            assert_eq!(&back, row, "序列化 → 解析必须无损");
        }

        // 实测行必须带可判读的实测数值（TV / 格子数 / 延迟）。
        let v = serde_json::to_value(&measured).expect("measured 行可序列化");
        assert_eq!(v["outcome"]["rollout_arm"]["mean_tv_distance"], json!(0.0625));
        assert_eq!(v["outcome"]["rollout_arm"]["cells"], json!(8));
        assert_eq!(v["outcome"]["rollout_arm"]["mean_build_ms"], json!(12.5));
        assert_eq!(v["outcome"]["value_net_arm"], Value::Null);

        // 失败态显式登记原因与请求局数（不静默吞掉）。
        let v = serde_json::to_value(&error).expect("error 行可序列化");
        assert_eq!(v["reason"], json!("boom"));
        assert_eq!(v["requested_positions"], json!(4));
    }

    #[test]
    fn mirror_cycle_is_detected() {
        let raw = r#"{
            "version": 1,
            "self": [{"id":"x","kind":"tier","tier":"free"}],
            "opponents": [
                {"id":"m1","kind":"mirror","of":"m2"},
                {"id":"m2","kind":"mirror","of":"m1"},
                {"id":"a","kind":"rule_based"},{"id":"b","kind":"rule_based"},
                {"id":"c","kind":"rule_based"},{"id":"d","kind":"rule_based"}
            ],
            "teams": [{"id":"t","pets":[{"name":"雪影娃娃"}]}]
        }"#;
        let cfg = PoolConfig::from_slice(raw.as_bytes()).expect("配置本身合法（循环在构建期发现）");
        let mut all = HashMap::new();
        for d in cfg.self_agents.iter().chain(cfg.opponents.iter()) {
            all.insert(d.id.clone(), d.clone());
        }
        let err = match build_agent(&all["m1"], &cfg, &all, 0) {
            Ok(_) => panic!("镜像循环必须报错"),
            Err(e) => e.to_string(),
        };
        assert!(err.contains("解析深度超限") || err.contains("循环"), "实际: {err}");
    }

    #[test]
    fn pool_config_v2_accepts_extended_kinds_and_guards_hidden_policy() {
        let raw = r#"{
            "version": 2,
            "hidden_world": {"k": 2, "dimensions": ["nature", "iv"]},
            "self": [
                {"id":"cal","kind":"calib_mcts","iterations":4}
            ],
            "opponents": [
                {"id":"a","kind":"rule_based"},
                {"id":"b","kind":"mcts","iterations":10,"rollout_policy":"heuristic"},
                {"id":"h","kind":"human_clone","model":"docs/evals/advisor/human_clone_prior_v1.json"},
                {"id":"g","kind":"gamescript_plan","team":"t"},
                {"id":"hid","kind":"rule_based","team":"t","world_policy":"hidden","category":"hidden_variant"},
                {"id":"m","kind":"mirror","of":"cal"}
            ],
            "teams": [{"id":"t","pets":[{"name":"雪影娃娃"}]}]
        }"#;
        let cfg = PoolConfig::from_slice(raw.as_bytes()).expect("v2 扩展配置应合法");
        assert_eq!(cfg.version, 2);
        assert_eq!(cfg.hidden_world.as_ref().unwrap().k, 2);

        // v1 不允许 v2 字段/新 kind/hidden_world
        let raw_v1 = raw.replace("\"version\": 2", "\"version\": 1");
        let err = PoolConfig::from_slice(raw_v1.as_bytes())
            .err()
            .expect("v1 + hidden_world 必须被拒")
            .to_string();
        assert!(err.contains("version 1 不允许 hidden_world") || err.contains("version"), "{err}");

        // hidden 必须显式 team
        let bad = raw.replace(
            "{\"id\":\"hid\",\"kind\":\"rule_based\",\"team\":\"t\",\"world_policy\":\"hidden\",\"category\":\"hidden_variant\"}",
            "{\"id\":\"hid\",\"kind\":\"rule_based\",\"world_policy\":\"hidden\"}",
        );
        let err = PoolConfig::from_slice(bad.as_bytes())
            .err()
            .expect("hidden 缺 team 必须被拒")
            .to_string();
        assert!(err.contains("需要显式 team"), "{err}");
    }

    #[test]
    fn run_bench_rejects_v2_config_instead_of_ignoring_hidden_policy() {
        let raw = r#"{
            "version": 2,
            "hidden_world": {"k": 2},
            "self": [{"id":"s","kind":"rule_based"}],
            "opponents": [
                {"id":"a","kind":"rule_based"},{"id":"b","kind":"rule_based"},
                {"id":"c","kind":"rule_based"},{"id":"d","kind":"rule_based"},
                {"id":"e","kind":"rule_based"},
                {"id":"h","kind":"rule_based","team":"t","world_policy":"hidden"}
            ],
            "teams": [{"id":"t","pets":[{"name":"草苗"}]}]
        }"#;
        let cfg = PoolConfig::from_slice(raw.as_bytes()).expect("v2 配置合法（拒绝在 run_bench 入口）");
        let err = match run_bench(
            &cfg,
            raw.as_bytes(),
            Path::new("pool_v2.json"),
            Path::new("unused.sqlite"),
            1,
            1,
            1,
            None,
        ) {
            Ok(_) => panic!("ai_bench 不得静默接受 v2/隐藏池配置"),
            Err(e) => e.to_string(),
        };
        assert!(err.contains("仅支持 PoolConfig v1"), "实际: {err}");
    }

    fn real_config_test_db() -> (tempfile::TempDir, Db) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("seed.sqlite");
        crate::db::test_support::write_test_db(&path);
        let db = Db::open(&path).unwrap();
        (dir, db)
    }

    fn pet_def_with_config(nature_name: Option<&str>, ivs: Option<Vec<i32>>) -> PetDef {
        PetDef {
            name: "草苗".into(),
            form_uid: None,
            form_name: None,
            trait_name: None,
            skills: vec!["飞叶快刀".into(), "撞击".into(), "护盾".into()],
            leader_forms: vec![],
            leader_trait_name: None,
            nature_name: nature_name.map(str::to_string),
            ivs,
        }
    }

    fn team_with_pet(pet: PetDef) -> TeamDef {
        TeamDef {
            id: "real".into(),
            label: Some("真实配置测试队".into()),
            source: Some("corpus".into()),
            note: None,
            resonance_magic: None,
            script_skeleton: None,
            pets: vec![pet],
        }
    }

    #[test]
    fn pet_def_real_config_computes_pvp_panel_and_keeps_legacy_path() {
        let (_dir, db) = real_config_test_db();
        let form = db.form_by_name("草苗").unwrap().expect("测试库应有草苗");

        // 真实配置：性格 + 原始个体 → 引擎 PVP 标准公式面板
        let def = team_with_pet(pet_def_with_config(
            Some("固执 物攻+ 魔攻-"),
            Some(vec![10, 10, 0, 0, 0, 0]),
        ));
        let built = build_team(&def, &db).unwrap();
        assert!(built.degradations.is_empty(), "{:?}", built.degradations);
        let pet = &built.pets[0];
        let base = PetBaseStats::new(
            form.hp as i32,
            form.attack as i32,
            form.magic_attack as i32,
            form.defense as i32,
            form.magic_defense as i32,
            form.speed as i32,
        );
        let raw = IndividualValues::new(10, 10, 0, 0, 0, 0);
        let eff = effective_ivs(&raw, PVP_STANDARD_STAGE);
        let nature = damage_core::parse_nature_modifier(Some("固执 物攻+ 魔攻-"));
        let expected = calculate_pet_stats_at(
            &base,
            &eff,
            &nature,
            Cultivation::pvp(),
            RoundingMode::Normal,
        );
        assert_eq!(
            [
                pet.hp,
                pet.attack,
                pet.magic_attack,
                pet.defense,
                pet.magic_defense,
                pet.speed
            ],
            [
                expected.hp,
                expected.attack,
                expected.magic_attack,
                expected.defense,
                expected.magic_defense,
                expected.speed
            ],
            "SnapPet 面板必须等于引擎 PVP 公式值"
        );
        let loaded_ivs = pet.ivs.as_ref().expect("公式个体应写入 SnapPet.ivs");
        assert_eq!(
            [
                loaded_ivs.hp,
                loaded_ivs.attack,
                loaded_ivs.magic_attack,
                loaded_ivs.defense,
                loaded_ivs.magic_defense,
                loaded_ivs.speed
            ],
            [
                eff.hp,
                eff.attack,
                eff.magic_attack,
                eff.defense,
                eff.magic_defense,
                eff.speed
            ],
            "SnapPet.ivs 应为 5★ 公式个体（原始 × 6）"
        );
        assert_eq!(pet.nature_name.as_deref(), Some("固执 物攻+ 魔攻-"));
        assert_eq!(
            pet.base_stats.as_ref().map(|b| b.hp),
            Some(form.hp as i32),
            "种族值保留在 base_stats"
        );

        // 旧池无新字段：面板/个体/性格逐值保持旧行为
        let legacy = team_with_pet(pet_def_with_config(None, None));
        let built_old = build_team(&legacy, &db).unwrap();
        let pet_old = &built_old.pets[0];
        assert_eq!(pet_old.hp, form.hp as i32);
        assert_eq!(pet_old.attack, form.attack as i32);
        assert!(pet_old.ivs.is_none());
        assert!(pet_old.nature_name.is_none());
    }

    #[test]
    fn pet_def_real_config_rejects_invalid_inputs() {
        let (_dir, db) = real_config_test_db();
        for (nature, ivs, needle) in [
            (Some("不是性格"), None, "无法解析"),
            (None, Some(vec![10, 10, 0, 0, 0]), "必须 6 维"),
            (None, Some(vec![10, 10, 0, 0, 0, 5]), "非法"),
            (
                None,
                Some(vec![10, 10, 10, 10, 0, 0]),
                "非零维数 4 > 3",
            ),
        ] {
            let def = team_with_pet(pet_def_with_config(nature, ivs));
            let err = build_team(&def, &db)
                .err()
                .unwrap_or_else(|| panic!("非法输入必须报错: {needle}"))
                .to_string();
            assert!(err.contains(needle), "实际: {err}");
        }
    }
}
