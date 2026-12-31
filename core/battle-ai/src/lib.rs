#![allow(dead_code)]

//! Loy Showdown · 洛奕对战平台 — 对战 AI 包。
//!
//! 基于 MCTS (Monte Carlo Tree Search) 的回合制对战 AI。
//! 利用 battle_core 的战斗引擎进行 simulation。
//!
//! 核心架构：
//! - [AiAgent]：统一接口（所有 AI 决策器实现此接口）
//! - [MctsAgent]：MCTS 主循环（选择 → 展开 → 模拟 → 回传）
//! - [IsmctsAgent]：ISMCTS 扩展（多 world + PoG 融合）
//! - [RuleBasedAgent]：规则型 AI（低级，只看克制关系，不使用 MCTS）
//! - [MctsNode]：树节点（UCB1 选择 + 子节点管理）
//! - [OpponentSampler]：对手动作采样策略（默认随机）
//! - [StarterSelector]：首发选择器（多维伤害矩阵 + 混合策略概率分布）
//! - [StarterScorer]：首发评分器（双向伤害矩阵 + 覆盖率 + 速度）
//!
//! 设计说明：
//! - 树只展开己方动作，对手动作在每次 simulation 中采样
//! - 适配"双方同时提交行动"的引擎模型
//! - 时间预算控制（默认 5 秒，可配置）
//! - 支持三级算力分级（免费/标准/高级），适配付费模型
//! - 支持规则型 AI（[RuleBasedAgent]）用于动态难度调整的最低档位

pub mod rng;
pub mod ai_agent;
pub mod ai_config;
pub mod config_inference;
pub mod enemy_model;
pub mod mcts_node;
pub mod mcts_agent;
pub mod battle_advisor;
pub mod experience_db;
pub mod opponent_sampler;
pub mod rollout_policy;
// ADR-244 D4（第一步）：模拟层阵亡补位解析（MCTS/支付矩阵共用）
pub mod forced_switch;
// ADR-244 D4②（可验证第一步）：牺牲计划枚举（换 A 送掉 → 强制补位接 B）
pub mod sacrifice_plan;
pub mod ismcts_agent;
pub mod rule_based_agent;
// 预设AI剧本执行器（ADR-466 D8 · S3 批3）：authored 骨架步进 + parser 失效回退。
pub mod gamescript_agent;
// 剧本卡 v1.5 结构化条件（when）解析 / 校验 / 三值求值。
pub mod gamescript_condition;
// state_encoder 已下沉 battle-core（ADR-027：在线对局服务端编码特征需用，battle-core 为纯逻辑层）。
// 保留模块路径兼容：ffi / wasm / tract_inference 仍引用 battle_ai::state_encoder::StateEncoder。
pub mod state_encoder {
    pub use battle_core::state_encoder::StateEncoder;
}
pub mod action_pruner;
pub mod action_value_distribution;
/// 会话态 → LLM 军师上下文分块请求组装器（wasm/FFI 双端单源，ADR-071 D3 · 2026-10-04 下沉）。
pub mod advisor_context_request;
/// 军师建议呈现语义（ADR-460 D4：充分性 / 平局裁决 / 摘要同源，判定单点在 Rust）。
pub mod advisor_presentation;
/// 军师搜索作业（ADR-460 D3：绑定决策点的可续跑 anytime 搜索，装配与搜索分离）。
pub mod advisor_search;
/// 军师会话无损快照（ADR-460 P2：主窗 → 搜索 Worker 的 postcard 二进制通道）。
pub mod advisor_snapshot;
pub mod deep_advisor;
/// A 轨/B 轨共用 observed 工具层（ADR-530/531：隐藏真值不变 + 公开先验允许）。
pub mod observed_tool_layer;
/// B 轨 B0.5 反事实复盘尺子 `counterfactual_review/v1`（regret 向量 + 跨世界稳定性；ADR-530）。
pub mod counterfactual_review;
/// ADR-474 D1 决策点修订号跟踪器（同纪元内观测序修订计数；wasm/FFI 会话快照与
/// 信念快照的 `identity.revision` 同源）。
pub mod decision_revision;
pub mod game_theory_layer;
pub mod llm_context;
/// RM-LINEUP-007 B：我方队卡剧本（`team_gamescript/v1`）→ LLM 计划块解析/渲染。
pub mod team_plan;
pub mod materials;
pub mod mixed_strategy_sampler;
pub mod nash_solver;
/// 支付矩阵构建与纳什混合（ADR-087：补齐博弈层缺失的「矩阵操作层」）。
pub mod payoff_matrix;
/// RM-AI-020 Batch 0：有限期同时行动零和博弈求解器原型（多回合/能量冷却抽象 + BR 尺）。
pub mod multi_turn_solver;
/// 残局判定（残局段 / 前中段两阶段入口原型；阈值 config 化、只用公开观测字段）。
pub mod endgame;
/// 对手原型层 · 偏移预算（规划_对手原型层：安全底 + 有界偏移；三原型参数化）。
pub mod offset_policy;
/// 均衡安全底产品化展示块 `equity_floor/v1`（ADR-584 P1 后段切片；展示数据、无决策权）。
pub mod equity_floor;
/// 对手倾向识别 → 有界针对剥削 决策接线 `bounded_exploit/v1`（ADR-590；默认开，
/// 预算刹车 + 置信门控双保险，根层选择偏置通道——与 equity_floor 展示块的本批差异 = 决策权）。
pub mod bounded_exploit;
/// 目标层 `goal_layer/v1` 资源账本（RM-AI-031；契约 docs/contracts/goal_layer_v1.md §2；
/// 纯读公开观测，无决策权）。
pub mod goal_layer;
/// 习惯型对手（原型层 P-c 实验件：有习惯可读的构造对手，仅训练/评测域）。
pub mod habitual_agent;
pub mod starter_selector;
pub mod starter_heuristic;
pub mod value_network;
pub mod perception;
pub mod image_recognition;
pub mod text_normalize;

pub use ai_agent::AiAgent;
pub use ai_config::{AiConfig, AiGrade, StarterStrategy};
pub use battle_advisor::{
    decision_seed, ActionRecommendationOut, ActionRowOut, AdvisorMixingMode, AdvisorTimeConfig,
    AlternativeActionInfo, BattleAdviceOut, BattleAdvisor, EnemyPredictionOut, PredictedAction,
    SearchStatus, TendencyOut,
};
pub use advisor_presentation::{
    display_win_rate, overall_sufficiency, pick_recommended, rate_sufficiency, summary_win_pct,
    wilson_interval, OverallSufficiency, RankedAction, RateSufficiency, HIGH_CONFIDENCE_VISITS,
    MIN_VISITS_FOR_RATE, SUFFICIENT_SIMS, TIE_TOLERANCE,
};
pub use advisor_search::{
    AdvisorBeliefProgress, AdvisorBeliefSetup, AdvisorProgress, AdvisorProgressOut,
    AdvisorSearchJob, AdvisorSide, MY_ENEMY_ITERATION_RATIO, TREE_NODE_CAP_DEFAULT,
};
pub use advisor_snapshot::{decode_snapshot, encode_snapshot, AdvisorSessionSnapshot};
pub use enemy_model::{
    EnemyActionKind, EnemyActionObservation, EnemyModel, TacticalStyle, TendencyConfidence,
    TendencySummary,
};
pub use experience_db::{ExperienceDB, OpponentActionRecord};
pub use mcts_node::MctsNode;
pub use mcts_agent::{ActionStats, MctsAgent, SearchTree};
pub use opponent_sampler::{
    AggressiveOpponentSampler, ConservativeOpponentSampler, ExperienceDbOpponentSampler,
    HabitWithUsagePriorSampler, MixedOpponentSampler, OpponentSampler, RandomOpponentSampler,
    UsagePriorOpponentSampler,
};
pub use rollout_policy::{HeuristicRolloutPolicy, RandomRolloutPolicy, RolloutPolicy};
pub use ismcts_agent::{DefaultWorlds, IsmctsAgent, PossibleWorld};
pub use rule_based_agent::RuleBasedAgent;
pub use state_encoder::StateEncoder;
pub use action_pruner::ActionPruner;
pub use action_value_distribution::ActionValueDistribution;
pub use game_theory_layer::GameTheoryLayer;
pub use mixed_strategy_sampler::MixedStrategySampler;
pub use nash_solver::{GeneralPayoffMatrix, NashEquilibrium, NashSolver, PayoffMatrix, ZeroSumSolution};
pub use payoff_matrix::{CellValuation, NashMixAgent, PayoffMatrixBuilder, PayoffMatrixResult};
pub use equity_floor::{
    compute_equity_floor, EquityClassProb, EquityFloorConfig, EquityFloorCtx, EquityFloorGate,
    EquityFloorGateStatus, EquityFloorOut, EQUITY_FLOOR_SCHEMA,
};
pub use starter_selector::StarterSelector;
pub use starter_heuristic::{StarterScoreWeights, StarterScorer};
pub use value_network::ValueNetClient;
pub use perception::belief::{
    build_belief_snapshot, build_belief_snapshot_with_priors,
    build_belief_snapshot_with_stat_candidates, observed_stat_candidates_from_solutions,
    scope_solutions_by_species_prior, species_stat_variants, BeliefSnapshot, BeliefSnapshotInput,
    BeliefSource, BuildObservation, BuildPriorDB, BuildPriorEntry, DecisionKind,
    ObservedNatureDirection, ObservedSlotStatCandidates, ObservedStatCandidate, ObservedStatKind,
    ObservedVisibility, SpeciesUsagePrior, TeamBelief, VersionAnchors, BELIEF_SNAPSHOT_SCHEMA,
    OBSERVED_STAT_CANDIDATES_SCHEMA,
};
pub use perception::intent::{
    ActionBucket, BeliefEvent, BeliefLedger, BeliefState, Hypothesis, RGateParams, SkillBucketTable,
    TemplateKind, TemplateVariant,
};