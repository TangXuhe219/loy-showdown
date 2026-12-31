use std::collections::HashMap;
// web-time：native 映射 std::time，wasm32 映射 performance.now（wasm 平台 std 时间不可用）
use web_time::{Duration, Instant};

use battle_core::engine::legal_action_generator::LegalActionGenerator;
use battle_core::engine::battle_engine::BattleEngine;
use battle_core::EmptyAbilityHooks;
use battle_core::models::battle_action::{action_slot, BattleAction};
use battle_core::models::battle_state::BattleState;
use battle_core::state_encoder::StateEncoder;

use crate::ai_agent::AiAgent;
use crate::mcts_node::MctsNode;
use crate::opponent_sampler::OpponentSampler;
use crate::rng::SimpleRng;
use crate::rollout_policy::RolloutPolicy;
use crate::team_plan::PlanPriorHint;

/// 属性克制解析器函数签名（与 battle-core 的 TypeEffectivenessResolverFn 一致）。
pub type TypeEffectivenessResolverFn = fn(&str, &[String]) -> f64;

/// 树内模拟的属性克制解析。
///
/// 与生产口径同源（`damage_core::full_type_chart` 全类型表，防御属性取第一个、
/// 未知回退 1.0，同 boundary_common::parse::type_multiplier）。此前恒返 1.0 ⇒
/// MCTS 搜索树内无克制、与真实引擎系统性偏离（审计 P0-MCTS）。
pub fn tree_type_resolver(attack_type: &str, defend_types: &[String]) -> f64 {
    // 双属性复合口径（与 boundary_common::parse::type_multiplier 同规则：
    // 克制加法 1+weak、抵抗乘法 ×0.5^n；审计 P0-8 收敛）
    let Some(atk) = damage_core::ElementType::from_name(attack_type) else {
        return 1.0;
    };
    let defs: Vec<damage_core::ElementType> = defend_types
        .iter()
        .filter_map(|t| damage_core::ElementType::from_name(t))
        .collect();
    if defs.is_empty() {
        return 1.0;
    }
    damage_core::type_chart::full_type_chart().multiplier_against(atk, &defs)
}

/// 动作统计（用于 ISMCTS 的 PoG 融合）。
#[derive(Debug, Clone, Copy)]
pub struct ActionStats {
    pub visits: u32,
    pub total_reward: f64,
}

impl ActionStats {
    pub const fn new(visits: u32, total_reward: f64) -> Self {
        Self {
            visits,
            total_reward,
        }
    }
}

/// 可续跑搜索树（ADR-460 D3）：竞技场 + 搜索 RNG + 搜索方 + 模拟计数。
///
/// 与 [`MctsAgent`]（机体配置：对手采样 / rollout 策略 / 价值网 / 探索常数）分离——
/// agent 持有「怎么模拟」，树持有「搜到哪了」。树由调用方持有，agent 的方法逐步驱动：
/// 打开（[`MctsAgent::open_tree`]）→ 根层铺满（[`MctsAgent::expand_root_layer_tree`]）→
/// 逐次迭代（[`MctsAgent::iterate_tree`]）→ 读根层统计（[`MctsAgent::tree_root_stats`]）
/// → 节点数达内存安全阀时保留根统计重建（[`MctsAgent::rebuild_tree_keep_root_stats`]）。
///
/// **循环体内没有墙钟**：跑多少次由调用方的 step 循环决定。RNG 随树保存、重建不消耗
/// 随机数 ⇒ 同种子下「分 N 步搜索」与「一次搜完」根层统计逐值相等。
/// 根层计划先验偏置权重（RM-LINEUP-007 B"小加成"）：比 policy 先验权重（典型 1.25）
/// 小一个量级——只用于让当前计划步动作在根层多拿真实模拟预算；不写 Q 账、不限制动作。
/// 权重是产品软偏置常量（非实验调参）；与 `PolicyPrior` 的 `prior_weight` 不同通道。
pub const ROOT_PLAN_PRIOR_WEIGHT: f64 = 0.2;

/// 根层有界剥削偏置权重（ADR-590）：偏置值本身就是有界的类偏移
/// `λ·(μ(λ)_c − μ_eq_c)`（|x| ≤ λ ≤ 1，λ 已被预算刹车 + 置信门控封顶），
/// 故权重取 1.0——强度随证据与预算自然缩放，不再另设调参常量。
/// 只进根层选择公式；不写 Q 账；敌方树不偏置（与 plan_prior 同纪律）。
pub const ROOT_EXPLOIT_PRIOR_WEIGHT: f64 = 1.0;

/// 根层计划先验来源标记（S2 剧本先验首片 · 实践指标分流用）。
///
/// 只作诊断/分流标记，不改变先验语义（两个来源共用同一根层 PUCT 通道）：
/// - `Plan` = 用户队卡 `team_gamescript/v1` 计划线当前步（`plan_prior_hint`）；
/// - `Gamescript` = gamescript 骨架（`AuthoredSkeletonEntry`）派生先验。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, serde::Serialize, serde::Deserialize)]
pub enum PlanPriorSource {
    /// 队卡计划线当前步（既有产品路径，缺省）。
    #[default]
    Plan,
    /// gamescript 骨架派生先验（S2 评估臂）。
    Gamescript,
}

impl PlanPriorSource {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Plan => "plan",
            Self::Gamescript => "gamescript",
        }
    }
}

/// 根层计划先验配置（S2 首片：权重/开关/来源标记可配）。
///
/// 缺省 `weight = ROOT_PLAN_PRIOR_WEIGHT (0.2)`、`enabled = true`、`source = Plan`
/// ⇒ 不显式配置时与历史硬编码 0.2 行为逐值一致（无计划提示时完全不进入该通道）。
/// `enabled = false` 时即使有提示也不写入根层先验槽位（等价无先验，用于产品侧
/// 默认关/实验分流）；`weight` 只进根层 PUCT 选择公式，不写 visits/total_reward。
#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct PlanPriorConfig {
    /// PUCT 计划先验权重 w（缺省 0.2；0 等价无探索项贡献）。
    pub weight: f64,
    /// 是否启用根层计划先验（缺省 true）。
    pub enabled: bool,
    /// 来源标记（缺省 `Plan`）。
    pub source: PlanPriorSource,
}

impl Default for PlanPriorConfig {
    fn default() -> Self {
        Self {
            weight: ROOT_PLAN_PRIOR_WEIGHT,
            enabled: true,
            source: PlanPriorSource::Plan,
        }
    }
}

impl PlanPriorConfig {
    /// 指定权重构造（启用、来源缺省 `Plan`）。
    pub fn new(weight: f64) -> Self {
        Self {
            weight,
            ..Self::default()
        }
    }

    /// 显式关闭（权重保留缺省 0.2，不参与选择）。
    pub fn disabled() -> Self {
        Self {
            enabled: false,
            ..Self::default()
        }
    }

    pub fn with_enabled(mut self, enabled: bool) -> Self {
        self.enabled = enabled;
        self
    }

    pub fn with_source(mut self, source: PlanPriorSource) -> Self {
        self.source = source;
        self
    }
}

// The tree owns its state clones. Reuse the same immutable rule object on
// simulation, forced-switch resume and tactical probes; never select a process default.
// B2-16（#618）：仿真引擎从状态克隆携带的 parameter_source 继承同一规则对象，
// 与根对局规则保持一致（混合规则队由 consistent_rules 在开树时拒绝）。
fn inherited_engine(engine: BattleEngine, state: &BattleState) -> BattleEngine {
    match state.sides.iter().flat_map(|s| &s.pets).find_map(|p| p.parameter_source.as_ref()) {
        Some(rules) => engine.with_rules(rules.clone()),
        None => engine,
    }
}

fn consistent_rules(state: &BattleState) -> bool {
    let mut pets = state.sides.iter().flat_map(|s| &s.pets);
    let Some(first) = pets.next() else { return true; };
    pets.all(|p| match (&first.parameter_source, &p.parameter_source) {
        (None, None) => true,
        (Some(a), Some(b)) => std::sync::Arc::ptr_eq(a, b),
        _ => false,
    })
}

pub struct SearchTree {
    arena: Vec<MctsNode>,
    rng: SimpleRng,
    side_idx: usize,
    /// 树内已完成的模拟次数（根层铺满阶段每次「展开 + 估值」各计 1 次）。
    simulations: u32,
    /// 内存安全阀触发的重建次数（观测用，不参与搜索）。
    rebuilds: u32,
    /// 根层策略先验概率表（ADR-242 通道 · ADR-511 S0 改 PUCT 语义）：
    /// `open_tree` 在计时窗外算好一次，候选槽位 → softmax 概率；**只进根层选择
    /// 公式（PUCT），不写 visits/total_reward**（Q 只含真实模拟证据）。
    /// `None` = 无先验（历史行为逐字节一致）。
    root_policy_prior: Option<HashMap<u16, f64>>,
    /// 根层计划先验偏置（RM-LINEUP-007 B）：槽位 → 指示（`1.0` = 当前计划步动作）。
    /// 与 `root_policy_prior` 一样只进根层选择公式，不写 visits / total_reward。
    /// `None` = 无计划偏置（历史行为逐字节一致）。
    root_plan_prior: Option<HashMap<u16, f64>>,
    /// 本次根层计划先验生效权重（缺省 `ROOT_PLAN_PRIOR_WEIGHT`；只读诊断用）。
    root_plan_prior_weight: f64,
    /// 本次根层计划先验来源标记（`None` = 未施加）。
    root_plan_prior_source: Option<PlanPriorSource>,
    /// 根层有界剥削偏置（ADR-590）：槽位 → 类偏移（可符号）。与计划先验一样只进
    /// 根层选择公式，不写 visits / total_reward。`None` = 无偏置（历史行为逐值一致）。
    root_exploit_prior: Option<HashMap<u16, f64>>,
    /// 本次根层有界剥削偏置生效权重（缺省 `ROOT_EXPLOIT_PRIOR_WEIGHT`；只读诊断用）。
    root_exploit_prior_weight: f64,
}

impl SearchTree {
    /// Include this identity when caching results outside the tree.
    pub fn rules_pin(&self) -> Option<battle_core::rules_snapshot::RulesPin> {
        let state = &self.arena.first()?.state;
        let rules = state.sides.iter().flat_map(|s| &s.pets).find_map(|p| p.parameter_source.as_ref())?;
        battle_core::rules_snapshot::RulesPin::capture(rules).ok()
    }

    fn new(
        state: BattleState,
        side_idx: usize,
        root_actions: Vec<BattleAction>,
        rng: SimpleRng,
    ) -> Self {
        Self {
            arena: vec![MctsNode::new(state, side_idx, None, None, Some(root_actions))],
            rng,
            side_idx,
            simulations: 0,
            rebuilds: 0,
            root_policy_prior: None,
            root_plan_prior: None,
            root_plan_prior_weight: ROOT_PLAN_PRIOR_WEIGHT,
            root_plan_prior_source: None,
            root_exploit_prior: None,
            root_exploit_prior_weight: ROOT_EXPLOIT_PRIOR_WEIGHT,
        }
    }

    /// 竞技场内的节点数（每个节点持有一份状态深拷贝——内存安全阀的判定量）。
    pub fn node_count(&self) -> usize {
        self.arena.len()
    }

    /// 树内已完成的模拟次数。
    pub fn simulations(&self) -> u32 {
        self.simulations
    }

    /// 内存安全阀触发的重建次数。
    pub fn rebuilds(&self) -> u32 {
        self.rebuilds
    }

    /// 搜索方索引（己方视角）。
    pub fn side_idx(&self) -> usize {
        self.side_idx
    }

    /// 根层计划先验偏置槽位表（只读诊断/测试；`None` = 未施加）。
    pub fn root_plan_prior_slots(&self) -> Option<&HashMap<u16, f64>> {
        self.root_plan_prior.as_ref()
    }

    /// 本次根层计划先验生效权重（缺省 0.2；只读诊断/测试）。
    pub fn root_plan_prior_weight(&self) -> f64 {
        self.root_plan_prior_weight
    }

    /// 本次根层计划先验来源标记（`None` = 未施加；只读诊断/测试）。
    pub fn root_plan_prior_source(&self) -> Option<PlanPriorSource> {
        self.root_plan_prior_source
    }

    /// 根节点访问数（= 已回传的模拟次数）。
    pub fn root_visits(&self) -> u32 {
        self.arena[0].visits
    }

    /// 根节点累计回报。
    pub fn root_total_reward(&self) -> f64 {
        self.arena[0].total_reward
    }

    /// 根层是否已全部展开。
    pub fn is_root_fully_expanded(&self) -> bool {
        self.arena[0].is_fully_expanded()
    }
}

/// MCTS Agent — 蒙特卡洛树搜索主循环。
///
/// 核心算法（4 阶段循环）：
///
/// 1. **Selection（选择）**：从根节点开始，递归选择 UCB1 值最高的子节点，
///    直到到达未完全展开的节点或叶节点。
///
/// 2. **Expansion（展开）**：从当前节点的未尝试动作中取一个，创建新子节点。
///    新子节点的状态 = 当前节点状态 + 己方动作 + 对手采样动作（引擎执行一回合）。
///
/// 3. **Simulation（模拟/rollout）**：从新子节点状态开始，双方随机动作
///    交替执行，直到分出胜负或达到最大回合数。
///
/// 4. **Backpropagation（回传）**：将 rollout 结果沿路径回传到根节点，
///    更新各节点的 visits 和 totalReward。
///
/// 适配"双方同时提交行动"的引擎模型：
/// - 树只展开己方动作（己方视角的决策树）
/// - 对手动作在每次 simulation 中由 [OpponentSampler] 采样
///
/// 树结构使用竞技场（arena）模式：所有节点存储在 [Vec<MctsNode>] 中，
/// 通过索引引用父子关系，避免 Rust 所有权冲突。
/// 价值网使用方式（ADR-059 V8 前置实验）。
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum ValueMode {
    /// 树叶直接估值（AlphaZero 式;默认）。
    LeafOnly,
    /// 混合叶评估:随机 rollout 至 `max_rollout_turns` 后以价值自举截断
    /// （精确采样管近处、学习先验管远处;截断回退见 `rollout`）。
    HybridRollout,
}

/// 候选掩码语义（必须与训练侧候选口径一致，L1-019；静默换掩码 = 给未训练槽位赋先验，禁止）。
///
/// - `TeacherPrune`（默认，ADR-242）：teacher 标签同款 [crate::action_pruner::ActionPruner]
///   裁剪候选（v3 批配方 `max_actions=64, gather=8.0`）；掩码配方与训练侧 sidecar
///   `teacher_prune` 必须相等（ADR-242 §4.4 运行时单源）。
/// - `AllLegal`（ADR-505 §15）：全部合法动作按 `action_slot` 掩码；对应 `mask_policy=all_legal`
///   的风格轨迹 student，`pruner` 不参与（sidecar `teacher_prune=null`）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum PolicyMaskPolicy {
    /// teacher 标签同款 ActionPruner 裁剪候选（ADR-242 既有口径，默认）。
    #[default]
    TeacherPrune,
    /// 全部合法动作按 `action_slot` 掩码（ADR-505 风格轨迹 student `all_legal` 口径）。
    AllLegal,
}

/// 根层策略先验配置（ADR-242 方案 A；**ADR-511 S0 改 PUCT 语义**）。
///
/// 语义：每次 [MctsAgent::search] 起**计时窗口前**，对当前根局面编码 → policy 头
/// logits → **候选内** softmax 概率 p_i → 根层选择按 **PUCT** 引导：
/// `Q + w · p_a · √N_parent / (1 + N_child)`。先验**不写 visits/total_reward**
/// ——Q 只含真实模拟证据，旧「虚拟访问按中性 0.5 计入 Q」的污染
/// （ADR-505 §18.16 E：mean best_q=.762 而 77.7% 决策学生 pick Q>0.5，
/// 先验越强越把好动作拉向 0.5）按构造消除；先验的作用从「伪造证据」变为
/// 「分配真实模拟预算」（先验偏好的动作获得**更多**而非更少真实证据）。
/// 候选集由 [PolicyMaskPolicy] 决定（默认 `TeacherPrune` = ActionPruner 裁剪；
/// `AllLegal` = 全合法动作），必须与训练侧候选口径一致（L1-019）。
pub struct PolicyPrior {
    /// policy 头推理客户端（61 槽原始 logits；Arc 共享，逐 agent 复用一份）。
    pub client: std::sync::Arc<dyn crate::value_network::PolicyNetClient + Send + Sync>,
    /// 候选掩码复现配方（= teacher 批 ActionPruner 配置，含 max_actions/gather；
    /// `mask_policy == AllLegal` 时不参与）。
    pub pruner: crate::action_pruner::ActionPruner,
    /// 候选掩码语义（默认 `TeacherPrune`；`AllLegal` 时先验候选 = 全部合法动作）。
    pub mask_policy: PolicyMaskPolicy,
    /// PUCT 先验权重 w（对应 AlphaZero c_puct；旧 `prior_visits_k` 虚拟访问量语义
    /// 已废止——ADR-511 S0）。w 越大先验引导越强；w=0 等价无先验。
    pub prior_weight: f64,
    /// 特征口径（ADR-140/179 口径守卫）：默认全知（ADR-242 自对弈/teacher 口径）；
    /// 军师玩家侧必须用 `Observed` + 同一曝光快照，禁止全知 policy 网进玩家侧。
    pub features_mode: crate::value_network::ValueNetFeatureMode,
    /// 观测口径的公开曝光快照（`[侧][宠槽 0..9][前4技能槽]`）；与
    /// `StateValueEvaluator::reveal` 同构同义，由宿主在每个决策点写入。
    /// 全知口径忽略。`Arc<RwLock<...>>` = Clone 共享同一快照（同 agent 克隆场景）。
    pub reveal: std::sync::Arc<std::sync::RwLock<[[[bool; 4]; 9]; 2]>>,
}

impl PolicyPrior {
    /// 默认全知口径构造（掩码默认 `TeacherPrune`；`prior_weight` 对应 AlphaZero
    /// c_puct，首版默认由调用方显式传入）。
    pub fn new(
        client: std::sync::Arc<dyn crate::value_network::PolicyNetClient + Send + Sync>,
        pruner: crate::action_pruner::ActionPruner,
        prior_weight: f64,
    ) -> Self {
        Self {
            client,
            pruner,
            mask_policy: PolicyMaskPolicy::TeacherPrune,
            prior_weight,
            features_mode: crate::value_network::ValueNetFeatureMode::Omniscient,
            reveal: std::sync::Arc::new(std::sync::RwLock::new([[[false; 4]; 9]; 2])),
        }
    }

    /// 设置候选掩码语义（默认 `TeacherPrune`；`AllLegal` 时忽略 `pruner`）。
    pub fn with_mask_policy(mut self, mask_policy: PolicyMaskPolicy) -> Self {
        self.mask_policy = mask_policy;
        self
    }

    /// 设置特征口径（Observed 时必须由宿主写入曝光快照，否则按全未揭示编码）。
    pub fn with_features_mode(mut self, mode: crate::value_network::ValueNetFeatureMode) -> Self {
        self.features_mode = mode;
        self
    }

    /// 写入当前决策点的曝光快照（观测口径用；全知口径忽略）。
    pub fn set_reveal(&self, snapshot: [[[bool; 4]; 9]; 2]) {
        if let Ok(mut w) = self.reveal.write() {
            *w = snapshot;
        }
    }
}

pub struct MctsAgent {
    /// 对手动作采样策略。
    pub opponent_sampler: Box<dyn OpponentSampler>,
    /// Rollout 策略（None = 纯随机）。
    pub rollout_policy: Option<Box<dyn RolloutPolicy>>,
    /// 搜索时间上限（毫秒）。
    pub time_limit_ms: u64,
    /// Rollout 最大回合数（防死循环）。
    pub max_rollout_turns: u32,
    /// UCB1 探索常数。
    pub exploration_constant: f64,
    /// 是否启用 Smooth UCT（默认 false = 标准 UCB1）。
    pub use_smooth_uct: bool,
    /// Smooth UCT 初始探索率（默认 0.9）。
    pub smooth_uct_eta: f64,
    /// Smooth UCT 最低探索率（默认 0.1）。
    pub smooth_uct_gamma: f64,
    /// Smooth UCT 衰减系数（默认 0.0005）。
    pub smooth_uct_d: f64,
    /// 搜索统计（上次 search 的结果，用于调试/日志）。
    pub last_simulation_count: std::cell::Cell<u32>,
    /// 确定性种子（审计 P1-确定性）：Some = 种子态搜索——每回合 RNG 由
    /// seed+回合号+调用序派生、循环按 [Self::seeded_iteration_budget] 迭代
    /// 预算终止（墙钟不可复现）；None = 熵源 + 墙钟（默认，交互对局用）。
    pub seed: Option<u64>,
    /// 种子态搜索的迭代预算（种子态替代墙钟时限）。
    ///
    /// 标定依据（2026-09-25 实测，`self-play mcts_throughput_probe`）：3v3 满员
    /// 开局吞吐 ≈ **0.26 迭代/毫秒**（每次迭代含最长 20 回合 rollout）；中局多被
    /// 击杀优先/紧急换人启发式短路（不受 deadline 支配，不耗预算）。取开局下界
    /// 0.25 使种子态计算量 ≈ 同 `--mcts-time-ms` 的墙钟模式（跨机复现须固定迭代数，
    /// 故不做运行时自校准；要更强搜索请按比例提高 `--mcts-time-ms`）。
    pub seeded_iteration_budget: u32,
    /// 搜索调用计数（种子态每回合派生独立随机流）。
    search_call_counter: std::cell::Cell<u64>,
    /// 属性克制解析器（用于前置启发式的伤害估算）。
    pub type_resolver: TypeEffectivenessResolverFn,
    /// 状态价值评估器（ADR-058 P4:叶子节点用价值网替代随机 rollout;
    /// None = 纯随机 rollout,即「纯 MCTS」基线）。
    pub value_evaluator: Option<crate::value_network::StateValueEvaluator>,
    /// 价值网使用方式（见 [ValueMode]）。
    pub value_mode: ValueMode,
    /// 出场序剧本先验（ADR-068 P2 段二 · AD-4 渐进偏置通道）：
    /// `pet_index → 虚拟访问数`。根层展开命中 `SwitchPet{pet_index}` 时预置
    /// 虚拟访问（reward 按中性值 0.5 计），软引导换人决策；模拟证据会正常
    /// 稀释或推翻先验（引导而非覆盖）。None = 无先验（历史行为逐字节一致）。
    pub root_switch_prior: Option<std::collections::HashMap<usize, u32>>,
    /// 根层策略先验（ADR-242 方案 A）：policy 头 logits → 裁剪候选内 softmax →
    /// 根层虚拟访问（与 [Self::root_switch_prior] 同通道同语义，按动作分布加权）。
    /// None = 无先验（历史行为逐字节一致）。与 root_switch_prior **互斥**——
    /// 同为根层虚拟访问，叠加 = 换人槽双份先验，破坏单变量性（构造期二选一）。
    pub policy_prior: Option<PolicyPrior>,
    /// 前置启发式（击杀优先 / 紧急换人）开关（ADR-122 P3-1，2026-10-15）。
    ///
    /// - `true`（默认）：AI 对手 / 自博弈机体保持既有行为（Dart 同款启发式；
    ///   种子态预算标定依赖其中局短路特性，见 [Self::seeded_iteration_budget]）；
    /// - `false`：**搜索纯估值**——不短路、不向 stats 注入单动作假 reward 1.0，
    ///   动作价值表恒全量（口径⑤禁 if-else；且快杀启发式不判先后手——对方
    ///   先手可杀我方时「我先杀他」根本不成立，规则会误选）。
    pub frontier_heuristics: bool,
    /// rollout 特性盲开关（ADR-122 P3-3 A/B 实验位，2026-10-15）。
    ///
    /// - `false`（默认）：rollout 引擎走 `BattleEngine::new(None, …)` 生产默认
    ///   = **TraitAwareHooks 特性感知**（速度/条件加成进博弈仿真——「速度线×特性」
    ///   在仿真层的真实落点）；
    /// - `true`：rollout 显式 `EmptyAbilityHooks`（特性盲）——**仅对弈闸对照组**
    ///   （`mcts_blind`）用于量化特性建模的强度贡献，生产禁用。
    pub trait_blind_rollouts: bool,
    /// 根层每个合法动作的最低访问配额（oracle 稳定化选项，ADR-505 §18.10）。
    ///
    /// - `0`（默认）：关闭，根层完全按 UCB 选择——历史行为逐字节一致；
    /// - `>0`：在标准 UCB 选择前，若根层仍有子节点访问数低于该配额，则强制
    ///   选择「访问数最少」的那个根层子节点（并列按加入顺序）继续展开/模拟，
    ///   直到所有根层动作达到配额或预算耗尽；达到配额后回到正常 UCB。
    ///   只影响 `search_stats_impl`（显示/oracle 统计入口），不影响 `search`
    ///   选动作与自博弈路径（它们不读该字段）。
    pub root_min_visits: u32,
    /// 根层计划先验配置（S2 首片：权重/开关/来源标记可配）。
    /// 缺省 = 权重 0.2 + 启用 + 来源 Plan ⇒ 历史行为逐值不变。
    pub plan_prior_config: PlanPriorConfig,
    /// 根层有界剥削偏置槽位（ADR-590：决策点级，由 `BattleAdvisor` 从
    /// `BoundedExploitCtx` 解出后经 [`Self::with_exploit_prior`] 写入；`None` = 无偏置，
    /// 历史行为逐值不变）。只进我方建议树根层选择公式，不写 visits/Q、敌方树不偏置。
    pub exploit_prior_slots: Option<HashMap<u16, f64>>,
}

impl MctsAgent {
    pub fn new(
        opponent_sampler: Box<dyn OpponentSampler>,
        rollout_policy: Option<Box<dyn RolloutPolicy>>,
        time_limit_ms: u64,
        max_rollout_turns: u32,
        type_resolver: TypeEffectivenessResolverFn,
    ) -> Self {
        Self {
            opponent_sampler,
            rollout_policy,
            time_limit_ms,
            max_rollout_turns,
            exploration_constant: 1.414,
            use_smooth_uct: false,
            smooth_uct_eta: 0.9,
            smooth_uct_gamma: 0.1,
            smooth_uct_d: 0.0005,
            last_simulation_count: std::cell::Cell::new(0),
            seed: None,
            // 实测标定：0.25 迭代/毫秒（开局下界，见字段文档），至少 1 次迭代
            seeded_iteration_budget: ((time_limit_ms / 4).max(1)).min(u32::MAX as u64) as u32,
            search_call_counter: std::cell::Cell::new(0),
            type_resolver,
            value_evaluator: None,
            value_mode: ValueMode::LeafOnly,
            root_switch_prior: None,
            policy_prior: None,
            frontier_heuristics: true,
            trait_blind_rollouts: false,
            root_min_visits: 0,
            plan_prior_config: PlanPriorConfig::default(),
            exploit_prior_slots: None,
        }
    }

    /// 关闭前置启发式（军师搜索用，ADR-122 P3-1）：建议恒出估值，
    /// 动作价值表全量，不被击杀优先/紧急换人规则短路。
    pub fn without_frontier_heuristics(mut self) -> Self {
        self.frontier_heuristics = false;
        self
    }

    /// rollout 特性盲（ADR-122 P3-3 A/B 对照组专用）：模拟引擎挂
    /// `EmptyAbilityHooks`，量化特性建模的强度贡献。生产禁用。
    pub fn with_trait_blind_rollouts(mut self) -> Self {
        self.trait_blind_rollouts = true;
        self
    }

    /// 根层最低访问配额（oracle 稳定化 opt-in，ADR-505 §18.10）：0 = 关闭（默认，
    /// 历史行为逐字节一致）；>0 = 根层动作先补足配额再回到 UCB。仅 `search_stats_impl`
    /// 生效，选动作/自博弈路径不受影响。
    pub fn with_root_min_visits(mut self, min_visits: u32) -> Self {
        self.root_min_visits = min_visits;
        self
    }

    /// 根层计划先验配置（S2 首片）：权重 / 启用开关 / 来源标记。
    /// 缺省（不调用）保持 `PlanPriorConfig::default()` = 权重 0.2 + 启用 + 来源 Plan。
    pub fn with_plan_prior_config(mut self, config: PlanPriorConfig) -> Self {
        self.plan_prior_config = config;
        self
    }

    /// 根层有界剥削偏置槽位（ADR-590）：槽位 → 类偏移（可符号）。
    /// 缺省（不调用）= `None` 无偏置；空 map 等价无偏置（打开树时不写槽位）。
    pub fn with_exploit_prior(mut self, slots: HashMap<u16, f64>) -> Self {
        self.exploit_prior_slots = Some(slots);
        self
    }

    /// 根层有界剥削偏置槽位只读视图（诊断/单测用）。
    pub fn exploit_prior_hint(&self) -> Option<&HashMap<u16, f64>> {
        self.exploit_prior_slots.as_ref()
    }

    /// 确定性搜索模式（审计 P1-确定性）：同 seed + 同状态 ⇒ 同决策。
    /// 种子态下墙钟时限被 [Self::seeded_iteration_budget] 迭代预算替代。
    pub fn with_seed(mut self, seed: u64) -> Self {
        self.seed = Some(seed);
        self
    }

    /// 运行期改种子（对弈闸逐局派生独立种子用）。
    pub fn set_seed(&mut self, seed: Option<u64>) {
        self.seed = seed;
    }

    /// 按搜索上下文派生 RNG 与终止条件。
    ///
    /// - 无种子：熵源 RNG + 墙钟 deadline（交互语义，不变）。
    /// - 有种子：seed ^ 回合号 ^ 调用序 派生 RNG；deadline=None ⇒ 循环按迭代预算终止。
    fn derive_rng(&self, state: &BattleState, side_idx: usize) -> (Option<Instant>, SimpleRng) {
        match self.seed {
            None => (
                Some(Instant::now() + Duration::from_millis(self.time_limit_ms)),
                SimpleRng::from_entropy(),
            ),
            Some(seed) => {
                let call_no = self.search_call_counter.get() + 1;
                self.search_call_counter.set(call_no);
                let mix = seed
                    ^ ((state.turn as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15))
                    ^ (call_no.wrapping_mul(0xBF58_476D_1CE4_E5B9))
                    ^ ((side_idx as u64) << 1);
                let mixed = mix ^ (mix >> 32);
                (None, SimpleRng::from_seed(mixed as u32))
            }
        }
    }

    /// 种子态迭代预算是否耗尽（种子态终止条件）。
    fn budget_exhausted(&self) -> bool {
        self.last_simulation_count.get() >= self.seeded_iteration_budget
    }

    /// 挂载状态价值评估器（叶子评估替代随机 rollout,ADR-058 P4 对弈闸）。
    pub fn with_value_evaluator(
        mut self,
        ve: crate::value_network::StateValueEvaluator,
    ) -> Self {
        self.value_evaluator = Some(ve);
        self
    }

    /// 只读访问挂载的状态价值评估器（payoff_matrix ValueNet 格子估值复用，ADR-087）。
    pub(crate) fn value_evaluator(&self) -> Option<&crate::value_network::StateValueEvaluator> {
        self.value_evaluator.as_ref()
    }

    /// 设置价值网使用方式（[ValueMode::HybridRollout] = 混合叶评估）。
    pub fn with_value_mode(mut self, mode: ValueMode) -> Self {
        self.value_mode = mode;
        self
    }

    /// 挂载出场序剧本先验（ADR-068 P2/AD-4）：`pet_index → 虚拟访问数`。
    /// 根层展开命中对应 `SwitchPet` 时预置虚拟访问（软引导，模拟证据可推翻）。
    ///
    /// 与 [Self::with_policy_prior] 互斥（ADR-242 §4.3）：同为根层虚拟访问通道，
    /// 叠加 = 换人槽双份先验、破坏单变量性——后挂者让位（构造期二选一）。
    pub fn with_root_switch_prior(
        mut self,
        prior: std::collections::HashMap<usize, u32>,
    ) -> Self {
        self.policy_prior = None;
        self.root_switch_prior = Some(prior);
        self
    }

    /// 挂载根层策略先验（ADR-242 方案 A）。与 [Self::with_root_switch_prior]
    /// 互斥：后挂者让位（构造期二选一）；两者同时存在 = 断言失败（debug 构建拦）。
    pub fn with_policy_prior(mut self, prior: PolicyPrior) -> Self {
        self.root_switch_prior = None;
        self.policy_prior = Some(prior);
        debug_assert!(
            self.policy_prior.is_none() || self.root_switch_prior.is_none(),
            "policy_prior 与 root_switch_prior 互斥（ADR-242 §4.3）"
        );
        self
    }

    /// 计算根层策略先验虚拟访问表（ADR-242 §4.3）：`slot → 虚拟访问数`。
    ///
    /// 配方 = teacher 候选掩码精确复现：`pruner.prune_one_side(legal)` → 候选
    /// [action_slot]（越界 None 不赋先验）→ logits → **候选内 softmax**（max 平移
    /// 数值稳定）→ `v_i = round(k · p_i)`（0 则不注入；动作仍可被搜索正常选中，
    /// 非「限制动作」，L1-019）。
    ///
    /// 特征编码 = `value_network::encode_features_for_side` 单点：
    /// - `Omniscient`（默认，ADR-242 自对弈/teacher 口径）→ [StateEncoder::encode]；
    /// - `Observed`（军师玩家侧口径，ADR-140/179）→ 按下发曝光快照走观测滤镜
    ///   `encode_observed`（敌方未揭示技能/面板为哨兵，不读隐藏真值）。
    ///
    /// 降级语义（返回 None = 按无先验继续）：无 policy_prior / 无合法动作 / 候选
    /// 全越界 / 推理客户端异常（空 logits）。先验是软引导，缺先验不阻断对局。
    fn compute_root_policy_prior(
        &self,
        state: &BattleState,
        side_idx: usize,
    ) -> Option<HashMap<u16, f64>> {
        let cfg = self.policy_prior.as_ref()?;
        let legal = self.generate_legal_actions(state, side_idx);
        if legal.is_empty() {
            return None;
        }
        let candidates = match cfg.mask_policy {
            PolicyMaskPolicy::TeacherPrune => cfg.pruner.prune_one_side(state, side_idx, &legal),
            // all_legal：与 teacher 导出候选同源 = 合法动作全集原序（不走 ActionPruner）。
            PolicyMaskPolicy::AllLegal => legal.clone(),
        };
        if candidates.is_empty() {
            return None;
        }
        // 候选槽位（越界 None 剔除——不猜不造，L1-019）
        let slots: Vec<u16> = candidates
            .iter()
            .filter_map(|a| action_slot(a))
            .collect();
        if slots.is_empty() {
            return None;
        }
        let reveals = cfg
            .reveal
            .read()
            .map(|g| *g)
            .unwrap_or([[[false; 4]; 9]; 2]);
        let features = crate::value_network::encode_features_for_side(
            state,
            side_idx,
            cfg.features_mode,
            StateEncoder::K_TOTAL_DIMENSION,
            None,
            &reveals,
        );
        let logits = cfg.client.logits(&features);
        if logits.len() <= *slots.iter().max().unwrap() as usize {
            return None; // 输出长度不符（客户端契约异常）⇒ 无先验降级
        }
        // 候选内 softmax（重复槽位按首次出现计——pruner 输出无重复，防御式取 first）
        let mut pairs: Vec<(u16, f64)> = Vec::with_capacity(slots.len());
        let mut seen = std::collections::HashSet::new();
        for &s in &slots {
            if seen.insert(s) {
                pairs.push((s, logits[s as usize]));
            }
        }
        let max_logit = pairs.iter().map(|(_, l)| *l).fold(f64::NEG_INFINITY, f64::max);
        let exps: Vec<f64> = pairs.iter().map(|(_, l)| (l - max_logit).exp()).collect();
        let sum: f64 = exps.iter().sum();
        if !sum.is_finite() || sum <= 0.0 {
            return None; // NaN/inf logits ⇒ 无先验降级（不猜）
        }
        // ADR-511 S0：候选内概率原样返回（不做 k·p 舍入——PUCT 选择公式直接消费
        // 概率，且舍入会truncate小概率候选的引导）。
        let mut prior = HashMap::with_capacity(pairs.len());
        for ((slot, _), e) in pairs.iter().zip(exps.iter()) {
            prior.insert(*slot, e / sum);
        }
        Some(prior)
    }

    /// 搜索当前状态下的最佳己方动作。
    ///
    /// [state]：当前战斗状态（不会被修改，MCTS 内部深拷贝）。
    /// [side_idx]：己方索引（0 或 1）。
    ///
    /// 返回最佳 [BattleAction]，或 None（无合法动作时）。
    pub fn search(&self, state: &BattleState, side_idx: usize) -> Option<BattleAction> {
        let root_actions = self.generate_legal_actions(state, side_idx);
        if root_actions.is_empty() {
            return None;
        }
        if root_actions.len() == 1 {
            return Some(root_actions[0].clone());
        }

        // ── 前置启发式：击杀优先 / 紧急换人（[Self::frontier_heuristics] 门控，
        // ADR-122 P3-1：军师搜索关——纯估值不短路；AI 对手/自博弈默认开）──
        if self.frontier_heuristics {
            // 击杀优先（Dart _searchAsync 同款）：有技能能直接击杀对方 → 直接返回。
            if let Some(quick_kill) = self.find_quick_kill_action(state, side_idx, &root_actions) {
                return Some(quick_kill);
            }
            // 紧急换人（Dart _searchAsync 同款）：对方有技能能击杀我方当前精灵 → 换人。
            if let Some(emergency_switch) =
                self.find_emergency_switch_action(state, side_idx, &root_actions)
            {
                return Some(emergency_switch);
            }
        }

        // ── 根层策略先验（ADR-242 方案 A）──
        // 计时公平（§4.3）：编码 + 前向推理在 derive_rng（墙钟 deadline 起点）之前
        // 完成，先验臂的搜索预算不被推理时间系统性吃掉；种子态按迭代预算计、与墙钟
        // 无关，同点注入。先验计算不消耗 RNG（确定性：同状态同模型同先验表）。
        // search() / search_with_stats* / open_tree（军师作业）均走同一根层先验通道；
        // search_with_value（teacher 软标签蒸馏）仍维持无先验（ADR-242 §6 边界不变）。
        let root_policy_prior = self.compute_root_policy_prior(state, side_idx);

        // 创建竞技场并初始化根节点
        let mut arena: Vec<MctsNode> = Vec::new();
        arena.push(MctsNode::new(
            state.clone(),
            side_idx,
            None,
            None,
            Some(root_actions),
        ));
        let root_idx = 0;

        let (deadline, mut rng) = self.derive_rng(state, side_idx);
        self.last_simulation_count.set(0);

        while match &deadline {
            Some(d) => Instant::now() < *d,
            None => !self.budget_exhausted(),
        } {
            // 1. Selection
            let selected_idx =
                self.select(root_idx, &arena, &mut rng, root_policy_prior.as_ref(), None, ROOT_PLAN_PRIOR_WEIGHT, None, ROOT_EXPLOIT_PRIOR_WEIGHT);
            // 2. Expansion
            let expanded_idx =
                self.expand_with_root_prior(selected_idx, &mut arena, &mut rng, root_policy_prior.as_ref());
            // 3. Simulation
            let reward = self.simulate(expanded_idx, &arena, &mut rng);
            // 4. Backpropagation
            self.backpropagate(expanded_idx, reward, &mut arena);
            self.last_simulation_count.set(self.last_simulation_count.get() + 1);
        }

        // 选择访问次数最多的子节点（最稳健的选择）
        let root = &arena[root_idx];
        let best_child_idx = root
            .children_indices
            .iter()
            .max_by(|&&a, &&b| arena[a].visits.cmp(&arena[b].visits))?;
        arena[*best_child_idx].action.clone()
    }

    /// 搜索并返回（最佳动作, 根节点回传均值）——**搜索蒸馏的软标签**（ADR-059 V8 /
    /// Expert Iteration）。
    ///
    /// 与 [Self::search] 的差异：**跳过前置启发式短路**（软标签要纯粹的搜索估值,
    /// 不掺「击杀优先」等策略偏置）,并保证至少一次模拟;根均值 =
    /// `root.total_reward / root.visits`（己方视角 [0,1],即「双方按搜索策略走棋时
    /// 的期望胜率」——比单次 rollout 的终局样本低方差得多,正是打标签噪声地板的武器）。
    pub fn search_with_value(
        &self,
        state: &BattleState,
        side_idx: usize,
    ) -> (Option<BattleAction>, f64) {
        let root_actions = self.generate_legal_actions(state, side_idx);
        if root_actions.is_empty() {
            return (None, 0.5);
        }

        let mut arena: Vec<MctsNode> = Vec::new();
        arena.push(MctsNode::new(
            state.clone(),
            side_idx,
            None,
            None,
            Some(root_actions),
        ));
        let root_idx = 0;

        let (deadline, mut rng) = self.derive_rng(state, side_idx);
        self.last_simulation_count.set(0);

        loop {
            let selected_idx = self.select(root_idx, &arena, &mut rng, None, None, ROOT_PLAN_PRIOR_WEIGHT, None, ROOT_EXPLOIT_PRIOR_WEIGHT);
            let expanded_idx = self.expand(selected_idx, &mut arena, &mut rng);
            let reward = self.simulate(expanded_idx, &arena, &mut rng);
            self.backpropagate(expanded_idx, reward, &mut arena);
            self.last_simulation_count.set(self.last_simulation_count.get() + 1);
            match &deadline {
                Some(d) if Instant::now() >= *d => break,
                None if self.budget_exhausted() => break,
                _ => {}
            }
        }

        let root = &arena[root_idx];
        let value = if root.visits > 0 {
            root.total_reward / root.visits as f64
        } else {
            0.5
        };
        let best = root
            .children_indices
            .iter()
            .max_by(|&&a, &&b| arena[a].visits.cmp(&arena[b].visits))
            .and_then(|&i| arena[i].action.clone());
        (best, value.clamp(0.0, 1.0))
    }

    /// 搜索并返回根节点各子动作的统计信息。
    ///
    /// 用于 ISMCTS 的 PoG 融合：需要各动作的 visits 和 totalReward，
    /// 而不仅仅是最终选择的动作。
    ///
    /// 返回 None 如果无合法动作。
    pub fn search_with_stats(
        &self,
        state: &BattleState,
        side_idx: usize,
    ) -> Option<HashMap<BattleAction, ActionStats>> {
        self.search_with_stats_with_baseline(state, side_idx)
            .map(|(stats, _)| stats)
    }

    /// [search_with_stats] 变体（ADR-083 优势口径）：额外带出根节点基线胜率。
    ///
    /// 返回 `(动作统计表, 基线胜率 V_root)`：
    /// - V_root = 根节点回传均值 `root.total_reward / root.visits`（己方视角 [0,1]），
    ///   语义 = 「双方按搜索策略走棋时当前局面的期望胜率」——UCB1 会把访问集中在
    ///   好动作上，故它**不是**各动作均值的平均，而是局面价值的估计；
    ///   消费方以 Δ(动作) = Q(动作) − V_root 表达单动作相对基线的增益；
    /// - 短路路径（单合法动作 / 击杀优先 / 紧急换人）未跑真实 MCTS，基线返回 None
    ///   （此时 stats 里的固定值 (1, 1.0) 不是搜索证据，禁止参与 Δ 计算）；
    /// - 无合法动作返回 None（与 [search_with_stats] 口径一致）。
    pub fn search_with_stats_with_baseline(
        &self,
        state: &BattleState,
        side_idx: usize,
    ) -> Option<(HashMap<BattleAction, ActionStats>, Option<f64>)> {
        self.search_stats_impl(state, side_idx, true, None, None)
    }

    /// **显示用**变体：单合法动作不做占位短路，根层一次铺满，照常搜索并返回各动作的真实统计。
    ///
    /// 给「把统计展示给用户」的调用方（会话态动作统计导出）用——只有一个合法动作时，
    /// 用户要看的是这个动作的胜率，不是写死的 `(visits=1, Q=1.0)`（用户 2026-12-07 裁定）。
    /// 选动作的调用方（ISMCTS、[`Self::search`]）继续用 [`Self::search_with_stats`]：
    /// 单合法动作不必花搜索预算。
    ///
    /// 根层铺满**不看钟**（超出量 ≤ 合法动作数 × 单次模拟耗时）：展示给用户的动作表
    /// 必须完整（用户 2026-12-07 裁定「要完整」），与军师作业路径同口径；铺满后才按
    /// 墙钟（无种子）或迭代预算（有种子）收手。带种子时本入口与选动作入口一样会跑满
    /// 迭代预算，且每次调用都推进一次调用计数（后续调用的随机流随之顺延）——当前没有
    /// 带种子的调用方。
    ///
    /// 前置启发式短路（击杀优先 / 紧急换人）仍由 [`Self::frontier_heuristics`] 门控——
    /// 那两条短路同样返回占位值，显示用调用方应先用 [`Self::without_frontier_heuristics`]
    /// 关掉。无合法动作返回 None。
    pub fn search_with_stats_for_display(
        &self,
        state: &BattleState,
        side_idx: usize,
    ) -> Option<(HashMap<BattleAction, ActionStats>, Option<f64>)> {
        self.search_stats_impl(state, side_idx, false, None, None)
    }

    /// 显示用统计入口的「根节点暂停恢复」变体（ADR-486 冻结集评估用）：
    /// `resume_actions` 语义与 [`MctsNode::resume_actions`] 相同——当根状态停在
    /// 阵亡/脱离待补位（`pending_switch.choice == None`）时，展开根动作后必须用
    /// 被打断回合的原始动作对恢复（ADR-244 D4②），否则会按已阵亡当前宠新开一回合。
    /// `None` 与 [`Self::search_with_stats_for_display`] 完全等价。
    pub fn search_with_stats_for_display_with_resume(
        &self,
        state: &BattleState,
        side_idx: usize,
        resume_actions: Option<(BattleAction, BattleAction)>,
    ) -> Option<(HashMap<BattleAction, ActionStats>, Option<f64>)> {
        self.search_stats_impl(state, side_idx, false, resume_actions, None)
    }

    /// S2 剧本先验评估用入口：显示用统计 + 可续跑恢复 + 可选根层计划/剧本先验提示。
    ///
    /// `plan_hint = None` 时与 [`Self::search_with_stats_for_display_with_resume`] 完全等价；
    /// `Some(hint)` 时按 `self.plan_prior_config`（权重/启用/来源标记）把提示映射到根层
    /// 槽位，只进根层 PUCT 选择公式（不写 visits/Q、不限制合法动作）。
    pub fn search_with_stats_for_display_with_resume_and_plan(
        &self,
        state: &BattleState,
        side_idx: usize,
        resume_actions: Option<(BattleAction, BattleAction)>,
        plan_hint: Option<&PlanPriorHint>,
    ) -> Option<(HashMap<BattleAction, ActionStats>, Option<f64>)> {
        self.search_stats_impl(state, side_idx, false, resume_actions, plan_hint)
    }

    /// [Self::search_with_stats_with_baseline] / [Self::search_with_stats_for_display] 的
    /// 共同实现。`short_circuit_single_action` = 单合法动作是否走占位短路。
    fn search_stats_impl(
        &self,
        state: &BattleState,
        side_idx: usize,
        short_circuit_single_action: bool,
        resume_actions: Option<(BattleAction, BattleAction)>,
        plan_hint: Option<&PlanPriorHint>,
    ) -> Option<(HashMap<BattleAction, ActionStats>, Option<f64>)> {
        let root_actions = self.generate_legal_actions(state, side_idx);
        if root_actions.is_empty() {
            return None;
        }
        if short_circuit_single_action && root_actions.len() == 1 {
            let mut map = HashMap::new();
            map.insert(
                root_actions[0].clone(),
                ActionStats::new(1, 1.0),
            );
            return Some((map, None));
        }

        // ── 前置启发式：击杀优先 / 紧急换人（[Self::frontier_heuristics] 门控，
        // ADR-122 P3-1：军师搜索关——短路路径的 (1, 1.0) 不是搜索证据、基线恒
        // None，故关掉后 Δ/visits 语义反而完整；AI 对手/自博弈默认开）──
        if self.frontier_heuristics {
            if let Some(quick_kill) = self.find_quick_kill_action(state, side_idx, &root_actions) {
                let mut map = HashMap::new();
                map.insert(quick_kill, ActionStats::new(1, 1.0));
                return Some((map, None));
            }
            if let Some(emergency_switch) =
                self.find_emergency_switch_action(state, side_idx, &root_actions)
            {
                let mut map = HashMap::new();
                map.insert(emergency_switch, ActionStats::new(1, 1.0));
                return Some((map, None));
            }
        }

        // ── 根层策略先验（ADR-242 方案 A）──
        // 与 search() 同口径：在 derive_rng（墙钟 deadline 起点）之前算好，先验臂
        // 搜索预算不被推理时间吃掉；无 policy_prior 时立即返回 None（零行为变化）。
        // 本路径服务军师作业/动作价值表（ADR-460 D3），补上 ADR-242 当时未覆盖的
        // search_with_stats 入口（单变量：与同迭代 mcts 基线只差根层先验）。
        let root_policy_prior = self.compute_root_policy_prior(state, side_idx);

        // 搜索 RNG 与终止条件（无种子 = 熵源 + 墙钟 deadline；有种子 = 迭代预算）
        let (deadline, rng) = self.derive_rng(state, side_idx);
        // S2 首片：可选根层计划/剧本先验提示（在树外算好一次，不消耗 RNG）。
        // 无提示 / 配置禁用 ⇒ 不写槽位，行为与历史逐值一致。
        let root_plan_prior = if self.plan_prior_config.enabled {
            plan_hint.map(|hint| {
                crate::team_plan::plan_prior_slots(state, side_idx, &root_actions, hint)
            })
        } else {
            None
        };
        // 创建竞技场并初始化根节点（ADR-460 D3：树与 RNG 提到显式的 SearchTree，
        // 循环体经 iterate_tree 驱动；随机数消耗顺序与旧内联实现逐字节一致）
        let mut tree = SearchTree::new(state.clone(), side_idx, root_actions, rng);
        tree.arena[0].resume_actions = resume_actions;
        tree.root_policy_prior = root_policy_prior;
        tree.root_plan_prior_weight = self.plan_prior_config.weight;
        if let Some(slots) = root_plan_prior {
            if !slots.is_empty() {
                tree.root_plan_prior = Some(slots);
                tree.root_plan_prior_source = Some(self.plan_prior_config.source);
            }
        }
        // ADR-590 根层有界剥削偏置：机体持槽位，打开时写入（一次性路径同口径）。
        if let Some(slots) = self.exploit_prior_slots.as_ref() {
            if !slots.is_empty() {
                tree.root_exploit_prior = Some(slots.clone());
            }
        }
        self.last_simulation_count.set(0);

        // 根层全量展开（2026-11-06）：先铺满根层再加深。旧口径直接进 `expand`
        // （LIFO pop）在预算不足时只会展开合法动作表**尾部**的等待/共鸣/换人，
        // 技能子节点根本不进树 ⇒ 建议必然指向换人。详见 [Self::expand_root_layer_tree]。
        // 收手谓词：选动作入口保持「至少铺 1 个、墙钟一到就收手」；显示用入口恒不收手
        // ——展示给用户的动作表必须完整（用户 2026-12-07 裁定「要完整」，与军师作业
        // 路径同口径；超出量 ≤ 合法动作数 × 单次模拟耗时）。
        self.expand_root_layer_tree(&mut tree, |expanded| {
            short_circuit_single_action
                && expanded > 0
                && matches!(deadline, Some(d) if Instant::now() >= d)
        });
        // 根层铺满的模拟计入迭代计数（与旧内联实现一致：铺满期间逐次累加）。种子态的
        // 迭代预算按本计数判定——预算 ≤ 根层动作数时，下方循环一次都不跑（否则会多跑
        // 一次）；墙钟在铺满期间耗尽时，返回后的计数 = 已铺满的模拟数而不是 0。
        self.last_simulation_count.set(tree.simulations);

        while match &deadline {
            Some(d) => Instant::now() < *d,
            None => !self.budget_exhausted(),
        } {
            if self.root_min_visits > 0 {
                self.iterate_tree_with_root_floor(&mut tree);
            } else {
                self.iterate_tree(&mut tree);
            }
            self.last_simulation_count.set(tree.simulations);
        }

        // 收集根节点各子动作的统计
        let stats = self.tree_root_stats(&tree).into_iter().collect();
        // 基线 = 根节点回传均值（与 [search_with_value] 的根均值同式）；预算耗尽前
        // 至少跑完一轮循环，root.visits ≥ 子节点数 ≥ 1，无需零除兜底以外的分支。
        Some((stats, self.tree_root_baseline(&tree)))
    }

    // ── 可续跑搜索（ADR-460 D3）：树由调用方持有，下列方法逐步驱动 ──

    /// 打开一棵可续跑搜索树：根节点 = `state` 的深拷贝 + 根层合法动作。
    ///
    /// `rng` 由调用方提供（军师作业按决策点确定性播种）。无合法动作 ⇒ None。
    /// 只打开不搜索：根层铺满与加深分别由 [`Self::expand_root_layer_tree`] /
    /// [`Self::iterate_tree`] 驱动。
    pub fn open_tree(&self, state: &BattleState, side_idx: usize, rng: SimpleRng) -> Option<SearchTree> {
        self.open_tree_with_plan_prior(state, side_idx, rng, None)
    }

    /// 打开可续跑搜索树（RM-LINEUP-007 B：可附带当前计划步偏置提示）。
    ///
    /// `hint` 只用于映射当前合法根动作（槽位 → 1.0）写入 `root_plan_prior`；无
    /// 匹配动作/`None` 时行为与 [`Self::open_tree`] 完全一致（历史行为逐字节不变）。
    pub fn open_tree_with_plan_prior(
        &self,
        state: &BattleState,
        side_idx: usize,
        rng: SimpleRng,
        plan_hint: Option<&PlanPriorHint>,
    ) -> Option<SearchTree> {
        if !consistent_rules(state) { return None; }
        let root_actions = self.generate_legal_actions(state, side_idx);
        if root_actions.is_empty() {
            return None;
        }
        let mut tree = SearchTree::new(state.clone(), side_idx, root_actions.clone(), rng);
        // ADR-242 根层策略先验：open_tree 不消耗搜索 RNG，先验表在树外算好一次
        //（无 policy_prior = None，历史行为逐字节一致）。
        tree.root_policy_prior = self.compute_root_policy_prior(state, side_idx);
        tree.root_plan_prior_weight = self.plan_prior_config.weight;
        if self.plan_prior_config.enabled {
            if let Some(hint) = plan_hint {
                let slots = crate::team_plan::plan_prior_slots(state, side_idx, &root_actions, hint);
                if !slots.is_empty() {
                    tree.root_plan_prior = Some(slots);
                    tree.root_plan_prior_source = Some(self.plan_prior_config.source);
                }
            }
        }
        // ADR-590 根层有界剥削偏置：机体持槽位（决策点级，advisor 注入），打开时写入。
        if let Some(slots) = self.exploit_prior_slots.as_ref() {
            if !slots.is_empty() {
                tree.root_exploit_prior = Some(slots.clone());
            }
        }
        Some(tree)
    }

    /// 根层全量展开（2026-11-06 · 修「低预算只展开换人/等待」；ADR-460 D3 改为
    /// 在 [`SearchTree`] 上实现，墙钟判定改由调用方以谓词传入）。
    ///
    /// **问题**：[Self::expand] 用 `untried_actions.pop()`（LIFO 取尾），而
    /// `LegalActionGenerator` 的输出序是「技能 → 换人 → 仅共鸣 → 等待」
    /// （`legal_action_generator.rs` §1~§4）。预算远小于合法动作数时，被展开的
    /// 恰好是**尾部**的等待/共鸣/换人 ⇒ `stats` 里没有任何技能子节点，`best`
    /// 只能指向换人。这是展开序偏置，不是策略偏好。
    ///
    /// **修法**：进入加深循环前
    /// 1. 用搜索主 RNG 打乱根层动作序（Fisher-Yates）——消除「后半段动作优先」的
    ///    系统性偏置；种子态仍可复现（同一 seed ⇒ 同一打乱序 ⇒ 同一次搜索）；
    /// 2. 把根层铺满（每个动作各展开一次）；墙钟耗尽且已展开 ≥1 个时收手，
    ///    此时剩余的是**随机子集**而非固定尾部，偏置已消除。
    ///
    /// **影响面**：一次性路径只被 `search_with_stats_with_baseline` 调用（军师 /
    /// 动作价值表口径）；AI 对手与自博弈走 [Self::search]，不经过本函数。
    ///
    /// 展开后必须立即估值并回传：否则根层子节点带着 visits=0/奖励 0 进入统计，
    /// 预算恰好在此耗尽时全部动作 Q=0，排序会退化成 action_id 字典序（可能推荐
    /// resonance_only），比原来的偏置更糟。
    ///
    /// `should_stop(expanded)` 在「已展开 ≥ 1 个」之后每轮询问一次，返回 true 即
    /// 收手。墙钟路径传 deadline 判定；作业路径恒 false（无墙钟）。
    /// 返回本次铺满完成的模拟次数（已计入 `tree.simulations`）。
    pub fn expand_root_layer_tree(
        &self,
        tree: &mut SearchTree,
        mut should_stop: impl FnMut(usize) -> bool,
    ) -> u32 {
        let before = tree.simulations;
        let root_idx = 0;
        if let Some(actions) = tree.arena[root_idx].untried_actions.as_mut() {
            for i in (1..actions.len()).rev() {
                let j = (tree.rng.next_u32() as usize) % (i + 1);
                actions.swap(i, j);
            }
        }
        let mut expanded = 0usize;
        loop {
            let has_untried = tree.arena[root_idx]
                .untried_actions
                .as_ref()
                .map(|a| !a.is_empty())
                .unwrap_or(false);
            if !has_untried {
                break;
            }
            // 至少展开一个动作：极短预算下也要有可比较的根层子节点
            if expanded > 0 && should_stop(expanded) {
                break;
            }
            let prior = tree.root_policy_prior.as_ref();
            let child_idx =
                self.expand_with_root_prior(root_idx, &mut tree.arena, &mut tree.rng, prior);
            let reward = self.simulate(child_idx, &tree.arena, &mut tree.rng);
            self.backpropagate(child_idx, reward, &mut tree.arena);
            tree.simulations += 1;
            expanded += 1;
        }
        tree.simulations - before
    }

    /// 单次迭代：选择 → 展开 → 模拟 → 回传；`tree.simulations += 1`。
    ///
    /// 调用方在每次迭代前自行检查内存安全阀（[`Self::rebuild_tree_keep_root_stats`]）。
    /// 根层策略先验（ADR-511 S0）在 Selection 的根节点以 PUCT 生效。
    pub fn iterate_tree(&self, tree: &mut SearchTree) {
        let prior = tree.root_policy_prior.clone();
        let plan_prior = tree.root_plan_prior.clone();
        let exploit_prior = tree.root_exploit_prior.clone();
        let selected_idx = self.select(
            0,
            &tree.arena,
            &mut tree.rng,
            prior.as_ref(),
            plan_prior.as_ref(),
            tree.root_plan_prior_weight,
            exploit_prior.as_ref(),
            tree.root_exploit_prior_weight,
        );
        let expanded_idx = self.expand(selected_idx, &mut tree.arena, &mut tree.rng);
        let reward = self.simulate(expanded_idx, &tree.arena, &mut tree.rng);
        self.backpropagate(expanded_idx, reward, &mut tree.arena);
        tree.simulations += 1;
    }

    /// 根层最低访问配额版单次迭代（ADR-505 §18.10 oracle 稳定化，仅当
    /// `root_min_visits > 0` 由 `search_stats_impl` 调用）。根层有子节点访问数
    /// 低于配额时，强制选「访问数最少」的根层子节点（并列按加入顺序）作为本次
    /// 迭代起点，再从该节点按正常 UCB 向下选择；全部达到配额后等价于
    /// [`Self::iterate_tree`]（配额优先于 PUCT 引导——先证后引，口径同 §18.10）。
    fn iterate_tree_with_root_floor(&self, tree: &mut SearchTree) {
        let forced_root_child = {
            let root = &tree.arena[0];
            let mut best: Option<(u32, usize)> = None;
            for &ci in &root.children_indices {
                let visits = tree.arena[ci].visits;
                if visits < self.root_min_visits
                    && best.map_or(true, |(bv, _)| visits < bv)
                {
                    best = Some((visits, ci));
                }
            }
            best.map(|(_, ci)| ci)
        };
        let prior = tree.root_policy_prior.clone();
        let plan_prior = tree.root_plan_prior.clone();
        let exploit_prior = tree.root_exploit_prior.clone();
        let selected_idx = match forced_root_child {
            Some(ci) => self.select_from(
                ci,
                &tree.arena,
                &mut tree.rng,
                prior.as_ref(),
                plan_prior.as_ref(),
                tree.root_plan_prior_weight,
                exploit_prior.as_ref(),
                tree.root_exploit_prior_weight,
            ),
            None => self.select(
                0,
                &tree.arena,
                &mut tree.rng,
                prior.as_ref(),
                plan_prior.as_ref(),
                tree.root_plan_prior_weight,
                exploit_prior.as_ref(),
                tree.root_exploit_prior_weight,
            ),
        };
        let expanded_idx = self.expand(selected_idx, &mut tree.arena, &mut tree.rng);
        let reward = self.simulate(expanded_idx, &tree.arena, &mut tree.rng);
        self.backpropagate(expanded_idx, reward, &mut tree.arena);
        tree.simulations += 1;
    }

    /// 根层各子动作的统计（按子节点加入竞技场的顺序，稳定；只含带动作的节点）。
    pub fn tree_root_stats(&self, tree: &SearchTree) -> Vec<(BattleAction, ActionStats)> {
        tree.arena[0]
            .children_indices
            .iter()
            .filter_map(|&i| {
                let node = &tree.arena[i];
                node.action
                    .clone()
                    .map(|a| (a, ActionStats::new(node.visits, node.total_reward)))
            })
            .collect()
    }

    /// 根节点回传均值（局面基线胜率，己方视角 [0,1]）；根未访问 ⇒ None。
    pub fn tree_root_baseline(&self, tree: &SearchTree) -> Option<f64> {
        let root = &tree.arena[0];
        if root.visits > 0 {
            Some((root.total_reward / root.visits as f64).clamp(0.0, 1.0))
        } else {
            None
        }
    }

    /// 内存安全阀（ADR-460 D2.4）：树节点数达到上限时**保留根层统计、丢弃子树**，
    /// 搜索不中断。
    ///
    /// 当前实际实现效果：新竞技场 = 根节点（原样，含尚未展开的根层动作）+ 原根层
    /// 子节点。子节点的动作 / 状态 / 访问数 / 累计回报 / 补位恢复信息原样保留，
    /// 未尝试动作由子节点自身状态重新生成（倒序存放 ⇒ `pop` 先出技能，与根层
    /// 「技能优先」的铺满口径一致），更深的子树全部丢弃。根层访问数与累计回报
    /// **不减**；RNG 不重置、不消耗（重建不改变同种子下的随机序列）。
    /// 返回重建后的节点数。
    pub fn rebuild_tree_keep_root_stats(&self, tree: &mut SearchTree) -> usize {
        let old = std::mem::take(&mut tree.arena);
        let mut root = old[0].clone();
        let mut next: Vec<MctsNode> = Vec::with_capacity(root.children_indices.len() + 1);
        for &child_idx in &root.children_indices {
            let mut child = old[child_idx].clone();
            child.parent_idx = Some(0);
            let mut untried = self.generate_legal_actions(&child.state, child.side_idx);
            untried.reverse();
            child.untried_actions = Some(untried);
            child.children_indices = Vec::new();
            next.push(child);
        }
        let child_count = next.len();
        root.children_indices = (0..child_count).map(|i| i + 1).collect();
        next.insert(0, root);
        tree.arena = next;
        tree.rebuilds += 1;
        tree.arena.len()
    }

    /// Selection：从根节点递归选择 UCB1 值最高的子节点。
    ///
    /// [root_prior]：根层策略先验概率表（ADR-511 S0 PUCT）；`None` = 无先验
    /// （历史 UCB1 行为逐字节一致）。
    ///
    /// 返回选中节点在竞技场中的索引。
    fn select(
        &self,
        root_idx: usize,
        arena: &[MctsNode],
        rng: &mut SimpleRng,
        root_prior: Option<&HashMap<u16, f64>>,
        plan_prior: Option<&HashMap<u16, f64>>,
        plan_prior_weight: f64,
        exploit_prior: Option<&HashMap<u16, f64>>,
        exploit_prior_weight: f64,
    ) -> usize {
        self.select_from(
            root_idx,
            arena,
            rng,
            root_prior,
            plan_prior,
            plan_prior_weight,
            exploit_prior,
            exploit_prior_weight,
        )
    }

    /// 从指定节点（根或某根层子节点）开始按正常 UCB 向下选择；供
    /// [`Self::iterate_tree_with_root_floor`] 强制根层动作时复用同一选择逻辑。
    ///
    /// [root_prior] 仅在**根节点**的选择生效（PUCT，ADR-511 S0）：先验概率进
    /// 选择公式、不进 Q 账；根层以下与非根起点一律 UCB1（先验只在根存在一次）。
    /// smooth_uct 与根先验组合时根层以 PUCT 为准（先验是比 η 调度更明确的引导源）。
    fn select_from(
        &self,
        start_idx: usize,
        arena: &[MctsNode],
        rng: &mut SimpleRng,
        root_prior: Option<&HashMap<u16, f64>>,
        plan_prior: Option<&HashMap<u16, f64>>,
        plan_prior_weight: f64,
        exploit_prior: Option<&HashMap<u16, f64>>,
        exploit_prior_weight: f64,
    ) -> usize {
        let mut node_idx = start_idx;
        loop {
            let node = &arena[node_idx];
            if node.children_indices.is_empty() || !node.is_fully_expanded() {
                break;
            }
            let is_root = node.parent_idx.is_none();
            if is_root && (root_prior.is_some() || plan_prior.is_some() || exploit_prior.is_some()) {
                let policy_weight = self
                    .policy_prior
                    .as_ref()
                    .map(|p| p.prior_weight)
                    .unwrap_or(0.0);
                node_idx = node.select_best_child_puct_with_plan(
                    arena,
                    root_prior,
                    policy_weight,
                    plan_prior,
                    plan_prior_weight,
                    exploit_prior,
                    exploit_prior_weight,
                );
            } else if self.use_smooth_uct {
                // 从搜索主 RNG 派生（审计 P1-确定性：此前每节点 from_entropy
                // ⇒ 种子态也复现不了）
                let mut rng = SimpleRng::from_seed(rng.next_u32());
                node_idx = node.smooth_uct_select_best_child(
                    node.visits,
                    self.smooth_uct_eta,
                    self.smooth_uct_gamma,
                    self.smooth_uct_d,
                    &mut rng,
                    arena,
                );
            } else {
                node_idx = node.select_best_child(arena);
            }
        }
        node_idx
    }

    /// Expansion：从未尝试动作中取一个，创建新子节点。
    ///
    /// 新子节点的状态 = 父节点状态深拷贝 + 引擎执行一回合
    /// （己方执行 untriedAction，对手采样动作）。
    ///
    /// 返回新子节点在竞技场中的索引。
    fn expand(
        &self,
        node_idx: usize,
        arena: &mut Vec<MctsNode>,
        rng: &mut SimpleRng,
    ) -> usize {
        // 无 policy 先验的既有入口（历史行为逐字节一致；测试/其余 search 变体用）
        self.expand_with_root_prior(node_idx, arena, rng, None)
    }

    /// [expand] 变体（ADR-242 方案 A）：根层展开时额外按 `policy_prior`
    /// （`slot → 虚拟访问数`）预置虚拟访问。`None` = 与 [expand] 完全一致。
    /// 先验表由 [Self::compute_root_policy_prior] 在**计时窗口外**一次算好传入，
    /// expand 内不做推理（每次 search 一次前向，非每节点一次）。
    fn expand_with_root_prior(
        &self,
        node_idx: usize,
        arena: &mut Vec<MctsNode>,
        rng: &mut SimpleRng,
        policy_prior: Option<&HashMap<u16, f64>>,
    ) -> usize {
        // 检查是否有未尝试的动作
        let has_untried = match &arena[node_idx].untried_actions {
            Some(ref actions) => !actions.is_empty(),
            None => false,
        };

        if has_untried {
            // 取出一个未尝试的动作
            let action = arena[node_idx]
                .untried_actions
                .as_mut()
                .unwrap()
                .pop()
                .unwrap();

            // 深拷贝状态并执行一回合
            let mut new_state = arena[node_idx].state.clone();
            // ADR-244 D4②：父节点若停在**补位决策点**（我方待选），本层动作 = 补位候选，
            // transition = 「写 choice + 用父节点存的原始动作对恢复」，不是新回合。
            let mut next_resume: Option<(BattleAction, BattleAction)> = None;
            let paused_here = crate::forced_switch::pending_choice(&new_state)
                .filter(|(side, _)| *side == arena[node_idx].side_idx);
            match (paused_here, arena[node_idx].resume_actions.clone()) {
                (Some((_, alive)), Some((pair0, pair1))) => {
                    let choice = match &action {
                        BattleAction::SwitchPet { pet_index, .. } => *pet_index,
                        _ => alive.first().copied().unwrap_or(0),
                    };
                    let engine = inherited_engine(self.sim_engine(), &new_state);
                    let again = crate::forced_switch::resume_with_choice(
                        &engine,
                        &mut new_state,
                        choice,
                        pair0.clone(),
                        pair1.clone(),
                    );
                    if again {
                        next_resume = Some((pair0, pair1));
                    }
                }
                _ => {
                    next_resume =
                        self.run_turn(&mut new_state, arena[node_idx].side_idx, &action, rng, true);
                }
            }

            // 生成新子节点的合法动作（暂停态下由 D1 返回补位候选）
            let child_actions = self.generate_legal_actions(&new_state, arena[node_idx].side_idx);

            // 创建子节点并加入竞技场
            let child_idx = arena.len();
            arena.push(MctsNode::new(
                new_state,
                arena[node_idx].side_idx,
                Some(node_idx),
                Some(action.clone()),
                Some(child_actions),
            ));
            arena[child_idx].resume_actions = next_resume;

            // 出场序剧本先验（ADR-068 P2/AD-4 渐进偏置）：仅在**根层**子节点
            // 命中剧本推荐换人时预置虚拟访问（中性价值 0.5）——UCB1 探索项随
            // 虚拟访问衰减、模拟证据正常稀释或推翻先验（软引导非硬覆盖）。
            if arena[node_idx].parent_idx.is_none() {
                if let Some(prior) = self.root_switch_prior.as_ref() {
                    if let BattleAction::SwitchPet { pet_index, .. } = &action {
                        if let Some(&v) = prior.get(pet_index) {
                            if v > 0 {
                                arena[child_idx].visits =
                                    arena[child_idx].visits.saturating_add(v);
                                arena[child_idx].total_reward += f64::from(v) * 0.5;
                            }
                        }
                    }
                }
                // 根层策略先验（ADR-242 方案 A → **ADR-511 S0 改 PUCT**）：策略先验
                // **不再注入虚拟访问**——旧「中性 reward 0.5 计入 Q」的污染
                // （ADR-505 §18.16 E）按构造消除；先验概率改为在根层 Selection 以
                // PUCT 引导真实模拟预算（见 select_from / MctsNode::puct_value）。
                // `policy_prior` 参数保留占位（同签名传参），此分支为空即语义：
                // 展开阶段零先验写入。与 root_switch_prior 互斥（构造期二选一）。
                let _ = policy_prior;
            }

            // 将子节点索引加入父节点的 children_indices
            arena[node_idx].children_indices.push(child_idx);

            return child_idx;
        }

        // 没有未尝试的动作，返回当前节点
        node_idx
    }

    /// Simulation：从节点状态开始评估到终局。
    ///
    /// 返回奖励值（1.0 = 己方胜, 0.0 = 己方负, 0.5 = 平局/超时）。
    ///
    /// **Reward 设计（连续 HP 差异信号）**：
    /// - 胜利：1.0
    /// - 失败：0.0
    /// - 平局/超时：基于双方剩余 HP 比例的连续值（0.0 ~ 1.0）
    ///   `reward = 0.5 + (myHpRatio - oppHpRatio) * 0.4`
    fn simulate(&self, node_idx: usize, arena: &[MctsNode], rng: &mut SimpleRng) -> f64 {
        // 价值网叶子评估（ADR-058 P4）：非终局叶子直接以价值网胜率作回报,
        // 替代昂贵的随机 rollout;终局叶子走精确回报。
        // HybridRollout 模式不短路——走 rollout,由截断自举接管（见 rollout 尾部）。
        if let Some(ve) = &self.value_evaluator {
            if self.value_mode == ValueMode::LeafOnly {
                let node = &arena[node_idx];
                if node.state.winner.is_none() {
                    return ve.evaluate_state(&node.state, node.side_idx);
                }
            }
        }
        self.rollout(node_idx, arena, rng)
    }

    /// Rollout：从节点状态开始随机模拟到终局。
    ///
    /// 返回连续 HP 差异 reward（与 [simulate] 的 reward 设计一致）。
    fn rollout(&self, node_idx: usize, arena: &[MctsNode], rng: &mut SimpleRng) -> f64 {
        let node = &arena[node_idx];
        self.rollout_from_state(&node.state, node.side_idx, rng)
    }

    /// 从任意局面起跑 rollout（支付矩阵格子评估复用，ADR-087）。
    ///
    /// 与树内 rollout 同一实现（抽出为可复用入口，行为零变化）：
    /// 己方按 rollout 策略 / 对手按 [Self::opponent_sampler] 采样，
    /// 终局回 1/0，截断时有评估器则价值自举、无则 HP 差异连续 reward。
    pub(crate) fn rollout_from_state(
        &self,
        state: &BattleState,
        side_idx: usize,
        rng: &mut SimpleRng,
    ) -> f64 {
        let mut state = state.clone();

        let start_turn = state.turn;

        // ADR-298 D1：视界不得超出规则上限——旧口径固定 200（Free 档），
        // 比真实局长 4 倍，会让仿真评估「规则上不存在的局面」。
        let remaining =
            (battle_core::models::match_format::RULE_MAX_TURNS - state.turn).max(1) as u32;
        let horizon = self.max_rollout_turns.min(remaining);

        while state.winner.is_none() && state.turn < start_turn + horizon as i32 {
            // 己方使用 rollout 策略
            let my_action = match &self.rollout_policy {
                Some(policy) => policy.choose_action(&state, side_idx, rng),
                None => self.random_action(&state, side_idx, rng),
            };

            let turn_before = state.turn;
            self.run_turn(&mut state, side_idx, &my_action, rng, false);

            // 防死循环：turn 未递增且 winner 未设置 → 引擎无法继续推进
            if state.turn == turn_before && state.winner.is_none() {
                break;
            }
        }

        if state.winner == Some(side_idx) {
            return 1.0;
        }
        if state.winner.is_some() {
            return 0.0; // 对方胜
        }

        // 截断回退（混合叶评估,ADR-059 V8 前置实验）：有评估器 → 价值自举;
        // 无 → 胜负量优先的连续 reward（ADR-298 D2，见 truncated_reward）。
        if let Some(ve) = &self.value_evaluator {
            return ve.evaluate_state(&state, side_idx);
        }
        Self::truncated_reward(&state, side_idx)
    }

    /// 公开静态截断回报（零 rollout 的便宜叶值）：与 `rollout_from_state` 截断回退同源
    /// （命格差主导 + 同命格下 能量/永久成长/HP 势能 tie-break）。
    ///
    /// 语义是非精确的启发式叶值（不是终局真值）；用于求解器/探矿的静态叶基线，
    /// 避免每次叶子都做整回合模拟。`side_idx` 为被评估方视角（∈[0,1]）。
    pub fn static_state_value(state: &BattleState, side_idx: usize) -> f64 {
        Self::truncated_reward(state, side_idx)
    }

    /// 截断回报（ADR-298 D2）：**命格差主导，势能只做同命格下的 tie-break**。
    ///
    /// 旧口径 `0.5 + (HP总和比差) × 0.4` 用 HP 总和**代理**魔力值，系统性奖励
    /// "保 HP"、惩罚"挨打叠增益"（DBT-ML-014 ②），与 CORR-BATTLE-057 的胜负
    /// 口径冲突。新口径分两层：
    ///
    /// 1. **命格差**（唯一胜负量）：`±0.5` 占满值域，1 点命格差即产生不可被
    ///    下层翻转的优势；
    /// 2. **势能**（仅命格相同时生效）：能量 / 永久成长 / HP，总幅度 0.10
    ///    **严格小于一档命格跨度**（6v6 = 0.125），保证永远不可能跨档。
    ///
    /// 系数是首版设计值（非拟合值），语义边界由「总幅度 < 一档命格跨度」锁定；
    /// 后续标定只允许在边界内调整（DBT-ML-014 ③）。
    fn truncated_reward(state: &BattleState, side_idx: usize) -> f64 {
        use battle_core::models::battle_state::BattleSide;
        let opp_idx = if side_idx == 0 { 1 } else { 0 };
        let init = BattleSide::INITIAL_LIVES.max(1) as f64;
        let my_lives = state.sides.get(side_idx).map(|s| s.lives).unwrap_or(0);
        let opp_lives = state.sides.get(opp_idx).map(|s| s.lives).unwrap_or(0);

        // 第一层：命格差（唯一胜负量）
        let lives_adv = ((my_lives - opp_lives) as f64 / init).clamp(-1.0, 1.0);
        if lives_adv.abs() > f64::EPSILON {
            return 0.5 + 0.5 * lives_adv;
        }

        // 第二层：同命格 → 势能 tie-break（总幅度 0.10 < 一档命格 0.5/init）
        let energy_adv = Self::energy_ratio_adv(state, side_idx, opp_idx);
        let growth_adv = Self::permanent_growth_adv(state, side_idx, opp_idx);
        let hp_adv =
            Self::calculate_hp_ratio(state, side_idx) - Self::calculate_hp_ratio(state, opp_idx);
        0.5 + 0.04 * energy_adv + 0.04 * growth_adv + 0.02 * hp_adv.clamp(-1.0, 1.0)
    }

    /// 能量势能差（-1..1）：当前上场宠能量 / 能量上限。
    ///
    /// 语义 =「下回合可用资源」——能量高的一方可以少一次聚能，等价于一个
    /// 免费回合（CORR-BATTLE-057 的「免费回合」口径）。
    fn energy_ratio_adv(state: &BattleState, my: usize, opp: usize) -> f64 {
        let ratio = |idx: usize| {
            state
                .sides
                .get(idx)
                .map(|s| {
                    let pet = s.current_pet();
                    if pet.energy_cap > 0 {
                        (pet.energy as f64 / pet.energy_cap as f64).clamp(0.0, 1.0)
                    } else {
                        0.0
                    }
                })
                .unwrap_or(0.0)
        };
        (ratio(my) - ratio(opp)).clamp(-1.0, 1.0)
    }

    /// 永久成长势能差（-1..1）：permanent 三表净层数 / 参考层数。
    ///
    /// 永久增益换人不掉（`PetBattleState::permanent_buffs`），是「已经兑现但
    /// 尚未转化为胜负」的优势——旧口径完全没表达这一维（DBT-ML-014 ②）。
    fn permanent_growth_adv(state: &BattleState, my: usize, opp: usize) -> f64 {
        use battle_core::models::buff::{BuffEntry, BuffKey};
        /// 参考层数：20 层（6 能力等级 × 3 层量级）覆盖绝大多数实战区间。
        const REF_STACKS: f64 = 20.0;
        let net_stacks = |idx: usize| -> i64 {
            state
                .sides
                .get(idx)
                .map(|s| {
                    let pet = s.current_pet();
                    let sum = |m: &std::collections::HashMap<BuffKey, BuffEntry>| {
                        m.values().map(|e| e.stacks as i64).sum::<i64>()
                    };
                    sum(&pet.permanent_buffs) - sum(&pet.permanent_debuffs)
                })
                .unwrap_or(0)
        };
        let diff = (net_stacks(my) - net_stacks(opp)) as f64;
        (diff / REF_STACKS).clamp(-1.0, 1.0)
    }

    /// Backpropagation：沿路径回传奖励值。
    ///
    /// 从指定节点开始，沿 parent_idx 链向上更新 visits 和 total_reward。
    fn backpropagate(&self, node_idx: usize, reward: f64, arena: &mut Vec<MctsNode>) {
        let mut current_idx = Some(node_idx);
        while let Some(idx) = current_idx {
            let node = &mut arena[idx];
            node.visits += 1;
            node.total_reward += reward;
            current_idx = node.parent_idx;
        }
    }

    /// 运行一个回合（preAction + turn）。
    ///
    /// 己方执行 [my_action]，对手由 [opponent_sampler] 采样。
    /// 引擎直接在 [state] 上修改（调用方负责深拷贝）。
    /// ADR-244 D4②：`branch_on_pause` = 树内展开模式。
    ///
    /// - `false`（rollout）：阵亡/脱离暂停按策略解析后继续（rollout 不做决策）；
    /// - `true`（expansion）：暂停在**我方**侧时**不解析**，把「被打断的原始动作对」
    ///   返回给调用方存进子节点（`MctsNode.resume_actions`），该子节点即补位决策点。
    fn run_turn(
        &self,
        state: &mut BattleState,
        my_side_idx: usize,
        my_action: &BattleAction,
        rng: &mut SimpleRng,
        branch_on_pause: bool,
    ) -> Option<(BattleAction, BattleAction)> {
        let opp_side_idx = if my_side_idx == 0 { 1 } else { 0 };

        let engine = inherited_engine(self.sim_engine(), state);

        // 执行 preAction（传动 + 复活扫描等）
        if engine.execute_pre_action(state) {
            return None;
        }
        // ADR-244 D4①：pre-turn 暂停（1.8/1.9 回合开始特性致死）先解析补位再开打。
        // 注：pre-turn 暂停发生在动作之前，**不建决策节点**（与补位决策不同源）。
        if crate::forced_switch::resolve_pre_action_pause(
            &engine,
            state,
            crate::forced_switch::pick_highest_hp,
        ) && state.winner.is_some()
        {
            return None;
        }

        // 采样对手动作
        let opp_action = self.opponent_sampler.sample(state, opp_side_idx, rng);

        // 按 side_idx 顺序传入动作
        let (a0, a1) = if my_side_idx == 0 {
            (my_action.clone(), opp_action)
        } else {
            (opp_action, my_action.clone())
        };

        if branch_on_pause {
            engine.execute_turn(state, a0.clone(), a1.clone());
            let mut guard = 0;
            loop {
                let Some((side, alive)) = crate::forced_switch::pending_choice(state) else {
                    break;
                };
                guard += 1;
                if guard > 4 {
                    break;
                }
                if side == my_side_idx {
                    // 我方补位 = 树内决策点：保留暂停态 + 原始动作对，交调用方建节点
                    return Some((a0, a1));
                }
                // 对手补位：不在我方树里分支，但**用对手采样器择**（倾向后验），
                // 而不是「HP 最高」的固定策略——ADP-244 D4④：牺牲计划的对手侧
                // 定价必须反映对手会怎么补位（CORR：固定策略会把对手当傻子）。
                let pick = self.pick_opponent_switch(state, side, &alive, rng);
                if !crate::forced_switch::resume_with_choice(
                    &engine,
                    state,
                    pick,
                    a0.clone(),
                    a1.clone(),
                ) {
                    break;
                }
                if state.winner.is_some() {
                    break;
                }
            }
            None
        } else {
            // rollout：全部暂停按策略解析（ADR-244 D4①）；对手侧走对手采样器，
            // 我方侧（自对弈里也可能是我方被采样）沿用 HP 策略。
            let mut chooser = |st: &BattleState, side: usize, alive: &[usize]| -> usize {
                if side == my_side_idx {
                    crate::forced_switch::pick_highest_hp(st, side, alive)
                } else {
                    // 采样器要吃 &mut rng，且可能返回非换人动作（如聚能）⇒ 只取换人候选
                    let act = self.opponent_sampler.sample(st, side, rng);
                    match act {
                        BattleAction::SwitchPet { pet_index, .. } if alive.contains(&pet_index) => {
                            pet_index
                        }
                        _ => crate::forced_switch::pick_highest_hp(st, side, alive),
                    }
                }
            };
            crate::forced_switch::step_turn_resolving(&engine, state, a0, a1, &mut chooser);
            None
        }
    }


    /// ADR-244 D4④：对手侧补位选择——**用对手采样器**（倾向后验）在候选里择，
    /// 采样不出换人（如聚能）则回退 HP 最高。确定性由 rng 种子保证。
    fn pick_opponent_switch(
        &self,
        state: &BattleState,
        side: usize,
        alive: &[usize],
        rng: &mut SimpleRng,
    ) -> usize {
        let act = self.opponent_sampler.sample(state, side, rng);
        match act {
            BattleAction::SwitchPet { pet_index, .. } if alive.contains(&pet_index) => pet_index,
            _ => crate::forced_switch::pick_highest_hp(state, side, alive),
        }
    }

    /// 模拟用引擎（rollout / 树内补位恢复共用同一配置，防两套口径漂移）。
    ///
    /// ADR-244 D4②：**必须 `auto_switch=false`**（与实机会话同口径）——默认引擎
    /// `auto_switch=true` 会自己按 `alive_indices[0]` 补位、**暂停永不发生**，
    /// 树内补位决策节点就无从建立（「计划内指定接位」也就不可搜）。
    fn sim_engine(&self) -> BattleEngine {
        use battle_core::abilities::trait_aware_hooks::TraitAwareHooks;
        use battle_core::abilities::trait_registry::TraitRegistry;
        use battle_core::engine::FaintHandler;
        let make_hooks = || -> Box<dyn battle_core::abilities::ability_hooks::AbilityHooks> {
            if self.trait_blind_rollouts {
                Box::new(EmptyAbilityHooks)
            } else {
                Box::new(TraitAwareHooks::new(TraitRegistry::default_registry()))
            }
        };
        let mut handler = FaintHandler::new(make_hooks());
        handler.auto_switch = false;
        BattleEngine::new(Some(make_hooks()), Some(handler), tree_type_resolver)
    }

    /// 生成合法动作列表（payoff_matrix 复用，ADR-087）。
    pub(crate) fn generate_legal_actions(&self, state: &BattleState, side_idx: usize) -> Vec<BattleAction> {
        let generator = LegalActionGenerator;
        generator.generate_actions(state, side_idx)
    }

    // ── 前置启发式：击杀优先 ──
    //
    // 在进入 MCTS 前检查是否有技能能直接击杀对方当前精灵。
    // 与 Dart 版 MctsAgent._findQuickKillAction 完全一致。
    pub(crate) fn find_quick_kill_action(
        &self,
        state: &BattleState,
        side_idx: usize,
        actions: &[BattleAction],
    ) -> Option<BattleAction> {
        let opp_side_idx = if side_idx == 0 { 1 } else { 0 };
        let my_pet = &state.sides[side_idx].current_pet();
        let opp_pet = &state.sides[opp_side_idx].current_pet();

        let engine = inherited_engine(BattleEngine::new(
            None,  // ability_hooks: None = 引擎默认 TraitAwareHooks（特性感知）
            None,  // faint_handler: 引擎默认
            self.type_resolver,
        ), state);

        for action in actions {
            let BattleAction::UseSkill { skill_index, .. } = action else { continue };
            let skill_index = *skill_index;
            // 动作索引空间 = runtime_skills（携带+聚能+特性授予），对齐 LegalActionGenerator
            let runtime = my_pet.runtime_skills();
            if skill_index >= runtime.len() { continue; }

            let skill = &runtime[skill_index];
            if skill.name == "聚能" || skill.is_status() || skill.power <= 0 { continue; }

            let damage = engine.calculate_skill_damage(
                my_pet,
                opp_pet,
                skill,
                side_idx,
                opp_side_idx,
                &|_, _| 0.0, // 条件被动加成：启发式无 state，忽略
                0.0,  // power_percent_delta
                0.0,  // trait_power_delta
                None, // type_modifier_override
                1.0,  // incoming_damage_modifier
                0,    // trait_fixed_power_delta
                1.0,  // skill_power_multiplier
                // ADR-334：MCTS 热路径不采集推演。
                None,
            );
            if damage >= opp_pet.current_hp {
                return Some(action.clone());
            }
        }
        None
    }

    // ── 前置启发式：紧急换人 ──
    //
    // 在进入 MCTS 前检查对方是否有技能能击杀我方当前精灵，
    // 若有则查找安全的换人目标。
    // 与 Dart 版 MctsAgent._findEmergencySwitchAction 完全一致。
    pub(crate) fn find_emergency_switch_action(
        &self,
        state: &BattleState,
        side_idx: usize,
        actions: &[BattleAction],
    ) -> Option<BattleAction> {
        let opp_side_idx = if side_idx == 0 { 1 } else { 0 };
        let my_side = &state.sides[side_idx];
        let my_pet = my_side.current_pet();
        let opp_pet = &state.sides[opp_side_idx].current_pet();

        let engine = inherited_engine(BattleEngine::new(
            None,  // ability_hooks
            None,  // faint_handler
            self.type_resolver,
        ), state);

        // 检查对方是否能击杀我方当前精灵（扫描对方 runtime_skills：含聚能/特性授予技）
        let opp_runtime = opp_pet.runtime_skills();
        let mut opponent_can_kill = false;
        for skill in &opp_runtime {
            if skill.name == "聚能" || skill.is_status() || skill.power <= 0 { continue; }
            let damage = engine.calculate_skill_damage(
                opp_pet,
                my_pet,
                skill,
                opp_side_idx,
                side_idx,
                &|_, _| 0.0, // 条件被动加成：启发式无 state，忽略
                0.0, 0.0, None, 1.0, 0, 1.0,
                // ADR-334：MCTS 热路径不采集推演。
                None,
            );
            if damage >= my_pet.current_hp {
                opponent_can_kill = true;
                break;
            }
        }
        if !opponent_can_kill { return None; }

        // 查找不会被对方击杀的后备精灵
        for action in actions {
            let BattleAction::SwitchPet { pet_index, .. } = action else { continue };
            let pet_index = *pet_index;
            if pet_index >= my_side.pets.len() { continue; }

            let target_pet = &my_side.pets[pet_index];
            if target_pet.fainted || target_pet.is_placeholder { continue; }
            // 我方被禁足时换人动作本不合法（生成器已过滤），此处防御性跳过
            if my_pet.switch_lock_turns > 0 { continue; }

            // 检查对方是否能击杀这个后备精灵
            let mut opponent_can_kill_backup = false;
            for skill in &opp_runtime {
                if skill.name == "聚能" || skill.is_status() || skill.power <= 0 { continue; }
                let damage = engine.calculate_skill_damage(
                    opp_pet,
                    target_pet,
                    skill,
                    opp_side_idx,
                    side_idx,
                    &|_, _| 0.0, // 条件被动加成：启发式无 state，忽略
                    0.0, 0.0, None, 1.0, 0, 1.0,
                    // ADR-334：MCTS 热路径不采集推演。
                    None,
                );
                if damage >= target_pet.current_hp {
                    opponent_can_kill_backup = true;
                    break;
                }
            }

            if !opponent_can_kill_backup {
                return Some(action.clone());
            }
        }

        None // 所有后备都会被击杀，不换人
    }

    /// 随机选择一个合法动作（纯随机 rollout 策略的兜底）。
    fn random_action(&self, state: &BattleState, side_idx: usize, rng: &mut SimpleRng) -> BattleAction {
        let actions = self.generate_legal_actions(state, side_idx);
        if actions.is_empty() {
            return BattleAction::UseSkill {
                skill_index: 0,
                use_resonance: false,
                skill_choice: None,
            };
        }
        let idx = rng.gen_index(actions.len());
        actions[idx].clone()
    }

    /// 计算指定方的 HP 比例（存活精灵 HP 总和 / 全部精灵最大 HP 总和）。
    ///
    /// 用于平局/超时时的连续 reward 计算。
    /// 阵亡精灵的 current_hp 为 0，自然不计入分子。
    fn calculate_hp_ratio(state: &BattleState, side_idx: usize) -> f64 {
        let side = &state.sides[side_idx];
        let mut total_current = 0i32;
        let mut total_max = 0i32;
        for pet in &side.pets {
            total_current += pet.current_hp;
            total_max += pet.max_hp;
        }
        if total_max > 0 {
            total_current as f64 / total_max as f64
        } else {
            0.0
        }
    }
}

impl AiAgent for MctsAgent {
    /// 真委托到 [`MctsAgent::search`]（2026-09-25 批2c：此前是恒返 `None` 的陷阱桩，
    /// 且 `IsmctsAgent::run_single_world` 因不可变绑定恰好解析到本实现而静默失效——
    /// 测试 `test_aiagent_delegates_instead_of_none_trap` 暴露）。
    fn search(&self, state: &BattleState, side_idx: usize) -> Option<BattleAction> {
        MctsAgent::search(self, state, side_idx)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::opponent_sampler::RandomOpponentSampler;
    use battle_core::models::battle_state::{BattleSide, Weather};
    use battle_core::models::battle_pet_spec::BattlePetSpec;
    use battle_core::models::battle_team_spec::BattleTeamSpec;
    use battle_core::models::pet_battle_state::PetBattleState;
    use battle_core::models::phase_context::PhaseContext;
    use battle_core::models::battle_skill_spec::BattleSkillSpec;
    use std::collections::{HashMap, HashSet};

    /// ADR-298 D2：命格差主导截断回报；同命格才看势能。
    #[test]
    fn truncated_reward_is_lives_first() {
        let mut state = create_test_state();
        let init = BattleSide::INITIAL_LIVES;

        // 命格领先 2（3 vs 1）：0.5 + 0.5 * (2/init)
        state.sides[0].lives = 3;
        state.sides[1].lives = 1;
        let rewarded = MctsAgent::truncated_reward(&state, 0);
        assert!(
            (rewarded - (0.5 + 0.5 * (2.0 / init as f64))).abs() < 1e-12,
            "命格差必须主导：{rewarded}"
        );
        // 视角对称：双方 reward 和为 1
        let mirrored = MctsAgent::truncated_reward(&state, 1);
        assert!((rewarded + mirrored - 1.0).abs() < 1e-12, "命格差口径必须对称");

        // 落后 2：对称落到 0.5 - 0.5*(2/init)
        state.sides[0].lives = 1;
        state.sides[1].lives = 3;
        assert!(
            (MctsAgent::truncated_reward(&state, 0) - (0.5 - 0.5 * (2.0 / init as f64))).abs()
                < 1e-12
        );
    }

    /// 同命格时势能只在窄区间内移动，**永远不能跨过一档命格**。
    #[test]
    fn truncated_reward_potential_cannot_outweigh_one_life() {
        let init = BattleSide::INITIAL_LIVES;
        let one_life_span = 0.5 / init as f64; // 6v6 = 0.125

        // 极端同命格势能差：我方满能量 0 层 vs 敌方 0 能量满层 + 满血
        let mut worst = create_test_state();
        worst.sides[0].lives = init;
        worst.sides[1].lives = init;
        worst.sides[0].pets[0].energy = 10;
        worst.sides[1].pets[0].energy = 0;
        worst.sides[0].pets[0].current_hp = 1;
        worst.sides[1].pets[0].current_hp = 100;
        let same_lives_reward = MctsAgent::truncated_reward(&worst, 0);
        assert!(
            (same_lives_reward - 0.5).abs() <= 0.10 + 1e-12,
            "势能总幅度必须 ≤ 0.10：{same_lives_reward}"
        );
        assert!(
            0.10 < one_life_span,
            "势能上限 0.10 必须小于一档命格跨度 {one_life_span}（否则会跨档）"
        );

        // 命格领先 1 的下界（0.5 + one_life_span）必须严格高于任何同命格值
        let mut ahead = create_test_state();
        ahead.sides[0].lives = init;
        ahead.sides[1].lives = init - 1;
        ahead.sides[0].pets[0].current_hp = 1;
        ahead.sides[0].pets[0].energy = 0;
        ahead.sides[1].pets[0].current_hp = 100;
        ahead.sides[1].pets[0].energy = 10;
        let ahead_reward = MctsAgent::truncated_reward(&ahead, 0);
        assert!(
            ahead_reward > same_lives_reward,
            "领先 1 命必须压过任何同命格势能（{ahead_reward} vs {same_lives_reward}）"
        );
    }

    fn create_test_state() -> BattleState {
        let pet_spec = BattlePetSpec {
            id: "test_pet".to_string(),
            name: "测试精灵".to_string(),
            types: vec!["normal".to_string()],
            level: 100,
            trait_name: None,
            skills: vec![],
            nature_name: None,
            leader_trait_name: None,
            has_leader_form: false,
            has_branch_evolution: false,
            initial_evolution_index: None,
            natural_moe_cap: 0,
            weight: None,
            stats: Default::default(),
            ..Default::default()
        };

        let pet = PetBattleState {
            spec: pet_spec,
            instance_id: 1,
            max_hp: 100,
            current_hp: 100,
            energy: 10,
            energy_cap: 10,
            photosynthesis_hot_turns: 0,
            is_placeholder: false,
            status_effects: vec![],
            fainted: false,
            fainted_turn: None,
            death_round: None,
            faint_accounted: false,
            is_leader_transformed: false,
            is_evolution_transformed: false,
            is_concealed: false,
            is_disguised: false,
            teammate_types: HashSet::new(),
            trait_buffs: HashMap::new(),
            buffs: HashMap::new(),
            permanent_buffs: HashMap::new(),
            permanent_debuffs: HashMap::new(),
            // S5 战斗内等级系新增字段（恶龙的奢望/荒芜之噬）：测试夹具补默认值。
            level_override: None,
            level_down_stacks: 0,
            level_truth: None,
            // ADR-305 字段此前漏补夹具（battle-ai lib 测试在 ADR-338 批前已断）。
            cumulative_energy_spent: 0,
            delayed_gain_energy: 0,
            moe_stacks: 0,
            // B2-10 参数化：夹具不带 parameter_source（None = legacy 路径）。
            parameter_source: None,
            freeze_energy_cost_delta_this_turn: 0,
            retains_leader_traits: false,
            evolution_stage_index: None,
            max_evolution_stage_reached: None,
            trait_locked: false,
            extra_skills: vec![],
            permanent_swift_skill_names: Default::default(),
            extra_skills_granted: false,
            skill_slot_order: vec![],
            mechanical_variant_reduction: HashMap::new(),
            skill_cooldowns: HashMap::new(),
            cooldowns_applied_this_turn: HashSet::new(),
            skill_overrides: HashMap::new(),
            triggered_burst_skill_names: HashSet::new(),
            skill_use_counts: HashMap::new(),
            skill_choice_history: HashMap::new(),
            choice_skill_use_count: 0,
            charging_skill_index: None,
            charged_enemy_power_accumulated: None,
            gan_dian_leave_count: 0,
            has_initially_entered: false,
            persistent_power_bonuses: HashMap::new(),
            permanent_skill_replacements: None,
            permanent_skill_name_replacements: Default::default(),
            skill_morphs: None,
            last_morph_skill_name: None,
            released_swift_skill_names: HashSet::new(),
            skill_face_source: Default::default(),
            ji_feng_lian_xi_use_count: 0,
            wing_skill_use_count: 0,
            ever_entered_battle: false,
            transmission_consumed: 0,
            stolen_trait_names: Vec::new(),
            pending_phantom_rider: None,
            sao_gua_stacks: 0,
            qiao_bian_morphs: None,
            carried_skills_override: None,
            healed_this_turn: 0,
            burst_entry_turn: 0,
            next_attack_power_multiplier: None,
            next_attack_power_flat_bonus: None,
            next_attack_extra_burst: false,
            reduction_to_heal_this_turn: false,
            counter_damage_on_hit: None,
            next_attack_cost_delta: None,
            next_skill_cost_delta: None,
            next_turn_energy_recovery_delta: 0,
            pending_energy_recovery_delta_next_turn: 0,
            incoming_damage_multiplier_this_turn: None,
            extra_transmission_this_turn: 0,
            extra_transmission_position: -1,
            pending_switch_out: false,
            pending_an_ke_switch: false,
            pending_switch_out_is_emergency: false,
            stun_clear_eligible_this_turn: false,
            pending_force_switch_opts: None,
            retain_hp_this_turn: false,
            blood_guard_this_turn: false,
            next_skill_no_charge: false,
            pending_no_charge_next_skill: false,
            used_fire_skill_ids: HashSet::new(),
            used_ice_skill_ids: HashSet::new(),
            pending_priority_delta: 0,
            is_off_field: false,
            pending_detached_switch_out: false,
            pending_detached_switch_in: false,
            pending_return_this_turn: false,
            pending_extra_skill_next_turn: None,
            pending_extra_cast_next_turn: false,
            pending_skill_usage_bonus_next_turn: 0,
            switch_lock_turns: 0,
            used_defense_last_turn: false,
            defense_override_next_turn: false,
            resisted_since_last_reset: false,
            first_used_skill_index: None,
            skill_replacements: None,
            pending_skill_replacements: None,
            is_random_pet: false,
            random_pet_source_idx: None,
            random_pets_generated: false,
            immune_statuses: HashSet::new(),
            active_skill_marks: HashSet::new(),
            induction_stacks: Default::default(),
            vacant_morph_slots: Default::default(),
            vacant_qiao_slots: Default::default(),
            swift_guest_skills: Default::default(),
            actual_healing_total: Default::default(),
            charge_starts: Default::default(),
            inflicted_stat_drops: Default::default(),
            reboot_until: Default::default(),
            reboot_last: Default::default(),
        };

        let team_spec = BattleTeamSpec {
            player_id: "player_0".to_string(),
            player_name: "玩家0".to_string(),
            pets: vec![],
            resonance_magic: None,
        };

        let side = BattleSide {
            team_spec,
            pets: vec![pet],
            current_idx: 0,
            lives: 4,
            resonance_uses_left: 0,
            resonance_cooldown: 0,
            pos_mark: None,
            neg_mark: None,
            extra_pos_marks: vec![],
            extra_neg_marks: vec![],
            dragon_mark_applied_turn: None,
            skip_to_end: false,
            devotions: HashMap::new(),
            inherited_damage_reduction: None,
            inherited_switch_in_buff: None,
            inherited_stat_buffs: None,
            inherited_permanent_buffs: None,
            pending_switch_out_reason: None,
            ..Default::default()
        };

        BattleState {
            sides: vec![side.clone(), side],
            total_energy_spent: 0,
            turn: 1,
            natural_round: 1,
            weather: Weather::None,
            weather_turns: 0,
            winner: None,
            home_side_idx: None,
            phase_context: PhaseContext {
                last_transmission_changes: [std::collections::HashSet::new(), std::collections::HashSet::new()],
                predicted_max_incoming_damage: [0, 0],
                in_active_switch_phase: false,
                current_skill_first_idx: None,
                interrupted_skill_index: None,
                last_counter_type: None,
                counter_success_side: None,
                is_extra_burst_execution: false,
                is_extra_swift_release: false,
                is_extra_use_release: false,
                burst_count: 0,
                current_skill_choice: None,
                suppress_logs: false,
                ..Default::default()
            },
            skill_pools: HashMap::new(),
            global_skill_pool: HashMap::new(),
            log: vec![],
            events: vec![],
            event_phases: vec![],
            current_phase: String::new(),
            current_turn_phase: battle_core::models::battle_state::TurnPhase::None,
            turn_resume_step: 0,
            turn_end_loop_iteration: 0,
            turn_end_trigger_count: 0,
            pending_switch: None,
            needs_skill_reselection: false,
            pause_after_resonance: false,
            pending_evolution_direction: None,
            switched_in_this_turn: HashSet::new(),
            pets_triggered_trait_this_turn: HashSet::new(),
            used_attack_skill_this_turn: HashSet::new(),
            used_status_skill_this_turn: HashSet::new(),
            counter_success_side_this_turn: None,
            skill_first_idx_this_turn: None,
            had_priority_decision_this_turn: false,
            speed_duel_pet_ids_this_turn: None,
            speed_duel_speeds_this_turn: None,
            last_turn_counter_success_side: None,
            last_turn_used_attack_skill: HashSet::new(),
            last_turn_used_status_skill: HashSet::new(),
            last_turn_skill_first_idx: None,
            last_turn_had_priority_decision: false,
            last_turn_speed_duel_pet_ids: None,
            last_turn_speed_duel_speeds: None,
            heal_hook_side: None,
            ..Default::default()
        }
    }

    /// 测试 MctsAgent 创建。
    #[test]
    fn test_agent_creation() {
        let sampler = Box::new(RandomOpponentSampler::new());
        let mut agent = MctsAgent::new(sampler, None, 100, 20, |_a, _t| 1.0);
        assert_eq!(agent.time_limit_ms, 100);
        assert_eq!(agent.max_rollout_turns, 20);
        assert_eq!(agent.last_simulation_count.get(), 0);
    }

    /// 测试无合法动作时返回 None。
    #[test]
    fn test_search_no_actions() {
        let state = create_test_state();
        let sampler = Box::new(RandomOpponentSampler::new());
        let mut agent = MctsAgent::new(sampler, None, 100, 20, |_a, _t| 1.0);
        let result = agent.search(&state, 0);
        // 测试状态没有技能，所以合法动作为空，应返回 None
        assert!(result.is_none());
    }

    /// 测试 calculate_hp_ratio。
    #[test]
    fn test_calculate_hp_ratio() {
        let state = create_test_state();
        let ratio = MctsAgent::calculate_hp_ratio(&state, 0);
        // 测试精灵 HP 100/100
        assert!((ratio - 1.0).abs() < 1e-10);
    }

    /// 测试 generate_legal_actions。
    #[test]
    fn test_generate_legal_actions() {
        let state = create_test_state();
        let sampler = Box::new(RandomOpponentSampler::new());
        let agent = MctsAgent::new(sampler, None, 100, 20, |_a, _t| 1.0);
        let actions = agent.generate_legal_actions(&state, 0);
        // 测试状态没有技能，合法动作应为空
        assert!(actions.is_empty());
    }

    /// 多动作夹具：3 只精灵 + 每只带技能 ⇒ 多个技能动作 + 2 个换人动作。
    ///
    /// 用途：验证根层覆盖（旧口径 LIFO 在预算不足时只展开动作表**尾部**的
    /// 换人/等待，技能子节点不进树）。
    fn multi_action_state() -> BattleState {
        let skill = |name: &str, power: i32| BattleSkillSpec {
            name: name.to_string(),
            power,
            r#type: "normal".to_string(),
            category: "physical".to_string(),
            energy_cost: 1,
            ..Default::default()
        };
        let pet = |name: &str, skills: Vec<BattleSkillSpec>| {
            let spec = BattlePetSpec {
                name: name.to_string(),
                skills,
                ..Default::default()
            };
            PetBattleState {
                spec,
                current_hp: 100,
                max_hp: 100,
                energy: 10,
                energy_cap: 10,
                ..Default::default()
            }
        };
        BattleState {
            sides: vec![
                BattleSide {
                    pets: vec![
                        pet(
                            "我方A",
                            vec![skill("撞击", 40), skill("猛击", 50), skill("重压", 60)],
                        ),
                        pet("我方B", vec![skill("撞击", 40)]),
                        pet("我方C", vec![skill("撞击", 40)]),
                    ],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
                BattleSide {
                    pets: vec![pet("敌方", vec![skill("撞击", 40)])],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
            ],
            turn: 1,
            ..Default::default()
        }
    }

    /// 2026-11-06：根层必须被**铺满**（每个合法动作各展开一次）。
    ///
    /// 旧口径下 `expand` 用 LIFO 取尾，首个迭代展开的是 `Wait`/`ResonanceOnly`，
    /// 之后依次是**倒序**的换人，技能排在最后 ⇒ 低预算时 `stats` 里没有技能，
    /// 建议必然指向换人。（ADR-460 D3：断言面改到 [`SearchTree`]，口径不变。）
    #[test]
    fn test_expand_root_layer_covers_all_legal_actions() {
        let state = multi_action_state();
        let agent =
            MctsAgent::new(Box::new(RandomOpponentSampler::new()), None, 20, 10, |_a, _t| 1.0);
        let actions = agent.generate_legal_actions(&state, 0);
        assert!(
            actions.len() >= 4,
            "夹具至少要有 4 个合法动作（含换人），实际 {}",
            actions.len()
        );

        let mut tree = agent
            .open_tree(&state, 0, SimpleRng::from_seed(2026_1106))
            .expect("夹具有合法动作");
        let laid = agent.expand_root_layer_tree(&mut tree, |_| false);

        assert_eq!(laid, actions.len() as u32, "无墙钟时铺满 = 每个合法动作各一次模拟");
        assert!(
            tree.is_root_fully_expanded(),
            "根层未尝试动作必须清空（全部展开）"
        );
        let stats = agent.tree_root_stats(&tree);
        assert_eq!(
            stats.len(),
            actions.len(),
            "根层子节点数必须等于合法动作数（不得只展开尾部若干动作）"
        );
        assert_eq!(tree.simulations(), actions.len() as u32);
        // 每个根层子节点必须已估值：否则预算耗尽时全动作 Q=0，
        // 排序退化到 action_id 字典序（可能推荐 resonance_only）。
        for (_, s) in &stats {
            assert!(
                s.visits >= 1,
                "根层子节点必须带回传（visits ≥ 1），实际 {}",
                s.visits
            );
        }
    }

    /// ADR-505 §18.10：root_min_visits>0 时根层每个合法动作都被补足到配额
    /// （预算足够时），且同 seed 双跑逐字节一致；默认 0 行为与不设置一致。
    #[test]
    fn test_root_min_visits_floor_and_default_unchanged() {
        let state = multi_action_state();
        let agent = MctsAgent::new(
            Box::new(RandomOpponentSampler::new()),
            None,
            20,
            10,
            |_a, _t| 1.0,
        )
        .without_frontier_heuristics();
        let n_actions = agent.generate_legal_actions(&state, 0).len();
        let floor = 6u32;
        let budget = (n_actions as u32) * floor + 3;

        let mk = || {
            let mut a = MctsAgent::new(
                Box::new(RandomOpponentSampler::new()),
                None,
                0,
                10,
                |_a, _t| 1.0,
            )
            .with_seed(2026_1220)
            .without_frontier_heuristics()
            .with_root_min_visits(floor);
            a.seeded_iteration_budget = budget;
            a
        };
        let a1 = mk();
        let a2 = mk();
        let (s1, b1) = a1
            .search_with_stats_for_display(&state, 0)
            .expect("有合法动作");
        let (s2, b2) = a2
            .search_with_stats_for_display(&state, 0)
            .expect("有合法动作");
        let canon = |stats: &HashMap<BattleAction, ActionStats>, baseline: Option<f64>| {
            let mut rows: Vec<(String, u32, u64)> = stats
                .iter()
                .map(|(a, s)| (format!("{a:?}"), s.visits, s.total_reward.to_bits()))
                .collect();
            rows.sort();
            (rows, baseline.map(f64::to_bits))
        };
        assert_eq!(
            canon(&s1, b1),
            canon(&s2, b2),
            "root_min_visits 同 seed 必须是确定性的"
        );
        assert_eq!(s1.len(), n_actions);
        for (action, st) in &s1 {
            assert!(
                st.visits >= floor,
                "根层动作 {:?} 访问数 {} 应 ≥ 配额 {}（预算充足）",
                action,
                st.visits,
                floor
            );
        }

        // 默认 root_min_visits=0 的结果不受新字段影响（与显式设置 0 等价）
        let base = MctsAgent::new(
            Box::new(RandomOpponentSampler::new()),
            None,
            20,
            10,
            |_a, _t| 1.0,
        )
        .without_frontier_heuristics();
        let mut base_zero = MctsAgent::new(
            Box::new(RandomOpponentSampler::new()),
            None,
            20,
            10,
            |_a, _t| 1.0,
        )
        .without_frontier_heuristics()
        .with_root_min_visits(0);
        assert_eq!(base.root_min_visits, 0);
        assert_eq!(base_zero.root_min_visits, 0);
        base_zero.seeded_iteration_budget = 40;
        assert!(base_zero.search_with_stats_for_display(&state, 0).is_some());
    }

    /// 单合法动作：选动作的入口照旧短路（占位 `(1, 1.0)`，不花预算）；显示用入口照常搜索，
    /// 返回这个动作的真实统计（用户 2026-12-07 裁定：这类局面要显示真实胜率，不出写死的值）。
    #[test]
    fn single_legal_action_display_variant_searches_while_decision_variant_short_circuits() {
        let mut state = multi_action_state();
        state.sides[0].pets.truncate(1);
        state.sides[0].pets[0].spec.skills.truncate(1);
        let agent = MctsAgent::new(
            Box::new(RandomOpponentSampler::new()),
            None,
            200,
            10,
            |_a, _t| 1.0,
        )
        .without_frontier_heuristics();
        assert_eq!(
            agent.generate_legal_actions(&state, 0).len(),
            1,
            "夹具我方须只有 1 个合法动作"
        );

        // 选动作入口：占位，未搜索。
        let (stats, baseline) = agent
            .search_with_stats_with_baseline(&state, 0)
            .expect("有合法动作");
        assert_eq!(stats.len(), 1);
        assert!(stats.values().all(|s| s.visits == 1));
        assert!(baseline.is_none(), "占位路径没有基线");

        // 显示用入口：真实搜索——铺 1 次，窗口内继续加深；基线有值。
        let (stats, baseline) = agent
            .search_with_stats_for_display(&state, 0)
            .expect("有合法动作");
        assert_eq!(stats.len(), 1);
        let s = stats.values().next().expect("恰有一个动作");
        assert!(
            s.visits >= 2,
            "显示用入口对单合法动作也要继续加深，实际访问数 {}",
            s.visits
        );
        let q = s.total_reward / f64::from(s.visits);
        assert!((0.0..=1.0).contains(&q));
        assert!(baseline.is_some(), "真实搜索 ⇒ 基线有值");
    }

    /// 显示用入口的动作表必须完整（用户 2026-12-07 裁定「要完整」）：墙钟已经到期也把
    /// 根层一次铺满，每个合法动作都在表里；铺满之后照样按钟收手（窗口已过 ⇒ 不加深，
    /// 每个动作恰 1 次访问）；选动作入口保持「至少铺 1 个、到期收手」。
    #[test]
    fn display_variant_lays_the_whole_root_layer_even_after_the_deadline() {
        let state = multi_action_state();
        let agent = MctsAgent::new(
            Box::new(RandomOpponentSampler::new()),
            None,
            0,
            10,
            |_a, _t| 1.0,
        )
        .without_frontier_heuristics();
        let legal = agent.generate_legal_actions(&state, 0).len();
        assert!(legal >= 2, "夹具我方须有多个合法动作，实际 {}", legal);

        // 选动作入口：窗口为 0 ⇒ 只铺 1 个就收手。
        let (stats, _) = agent
            .search_with_stats_with_baseline(&state, 0)
            .expect("有合法动作");
        assert_eq!(stats.len(), 1, "选动作入口按钟收手");
        assert!(
            stats.values().all(|s| s.visits == 1),
            "选动作入口铺 1 次后不加深"
        );

        // 显示用入口：根层铺满，表里是全部合法动作；每个动作恰 1 次访问（铺满即到期，
        // 不加深——「不看钟」只管铺满这一步）。
        let (stats, _) = agent
            .search_with_stats_for_display(&state, 0)
            .expect("有合法动作");
        assert_eq!(stats.len(), legal, "显示用入口的动作表必须完整");
        for (action, s) in &stats {
            assert_eq!(
                s.visits, 1,
                "窗口已过时显示用入口只铺根层、不加深，动作 {action:?} 的访问数应为 1"
            );
        }
    }

    /// 同 seed ⇒ 同展开序：打乱走搜索主 RNG，种子态仍可复现。
    #[test]
    fn test_expand_root_layer_seeded_order_reproducible() {
        let state = multi_action_state();
        let agent =
            MctsAgent::new(Box::new(RandomOpponentSampler::new()), None, 20, 10, |_a, _t| 1.0);

        let run = || {
            let mut tree = agent
                .open_tree(&state, 0, SimpleRng::from_seed(7))
                .expect("夹具有合法动作");
            agent.expand_root_layer_tree(&mut tree, |_| false);
            agent
                .tree_root_stats(&tree)
                .into_iter()
                .map(|(a, _)| a)
                .collect::<Vec<_>>()
        };

        assert_eq!(run(), run(), "同一 seed 下根层展开序必须一致");
    }

    /// ADR-460 D3 验收：同种子下「分 10 步、每步 100 次」与「一次 1000 次」根层统计
    /// **逐值相等**（循环内无墙钟、RNG 随树保存、分步边界不消耗随机数）。
    #[test]
    fn tree_isolates_versioned_roots_and_rejects_mixed_teams() {
        use battle_core::balance::BattleRules;
        let make = |name, snow| std::sync::Arc::new(BattleRules::load(
            name, BattleRules::LAYOUT,
            &[(BattleRules::SNOW_KEY, snow), ("status.burn_decay_divisor", 3),
              ("status.poison_base_ticks", 2)],
            &[("status.parasite_tick_damage", 0.11), ("status.burn_tick_damage", 0.12),
              ("status.poison_tick_damage", 0.13)],
        ).unwrap());
        let agent = MctsAgent::new(Box::new(RandomOpponentSampler::new()), None, 20, 10, |_a, _t| 1.0);
        let mut state = multi_action_state();
        let first = make("first", 3);
        let second = make("second", 4);
        let mut pins = Vec::new();
        for rules in [&first, &second, &first] {
            agent.sim_engine().with_rules(rules.clone()).bind_state_parameters(&mut state);
            let mut tree = agent.open_tree(&state, 0, SimpleRng::from_seed(460)).unwrap();
            agent.iterate_tree(&mut tree);
            let pin = tree.rules_pin().unwrap();
            pin.verify(rules).unwrap();
            pins.push(pin);
        }
        assert_eq!(pins[0], pins[2]);
        assert_ne!(pins[0], pins[1]);
        state.sides[0].pets[0].parameter_source = None;
        assert!(agent.open_tree(&state, 0, SimpleRng::from_seed(460)).is_none());
    }

    #[test]
    fn test_tree_step_split_equals_single_run() {
        let state = multi_action_state();
        let agent =
            MctsAgent::new(Box::new(RandomOpponentSampler::new()), None, 20, 10, |_a, _t| 1.0);

        let mut once = agent
            .open_tree(&state, 0, SimpleRng::from_seed(460))
            .expect("夹具有合法动作");
        agent.expand_root_layer_tree(&mut once, |_| false);
        for _ in 0..1000 {
            agent.iterate_tree(&mut once);
        }

        let mut split = agent
            .open_tree(&state, 0, SimpleRng::from_seed(460))
            .expect("夹具有合法动作");
        agent.expand_root_layer_tree(&mut split, |_| false);
        for _ in 0..10 {
            for _ in 0..100 {
                agent.iterate_tree(&mut split);
            }
        }

        let a = agent.tree_root_stats(&once);
        let b = agent.tree_root_stats(&split);
        assert_eq!(a.len(), b.len());
        for ((aa, sa), (ab, sb)) in a.iter().zip(b.iter()) {
            assert_eq!(aa, ab);
            assert_eq!(sa.visits, sb.visits, "分步搜索的 visits 必须与一次搜完相等");
            assert_eq!(
                sa.total_reward.to_bits(),
                sb.total_reward.to_bits(),
                "分步搜索的累计回报必须逐位相等"
            );
        }
        assert_eq!(once.simulations(), split.simulations());
        assert_eq!(
            agent.tree_root_baseline(&once).map(f64::to_bits),
            agent.tree_root_baseline(&split).map(f64::to_bits)
        );
        // 不同种子 ⇒ 不同轨迹（夹具确有随机性，上一条断言不是因为搜索退化成常量）。
        // `SimpleRng::from_seed` 逐位保留种子（2026-12-07 起），相邻的 460 / 461 也是两条
        // 随机流；这里沿用 462，不因 RNG 修复而改动本用例的采样。
        let mut other = agent
            .open_tree(&state, 0, SimpleRng::from_seed(462))
            .expect("夹具有合法动作");
        agent.expand_root_layer_tree(&mut other, |_| false);
        for _ in 0..1000 {
            agent.iterate_tree(&mut other);
        }
        let c = agent.tree_root_stats(&other);
        assert!(
            c.iter().zip(a.iter()).any(|((_, x), (_, y))| x.visits != y.visits),
            "不同种子应产生不同的访问分布"
        );
    }

    /// ADR-460 D2.4 验收：树达内存安全阀后重建——根层访问数与累计回报**不减**，
    /// 节点数回落，之后的迭代照常推进。
    #[test]
    fn test_rebuild_tree_keeps_root_stats_and_search_continues() {
        let state = multi_action_state();
        let agent =
            MctsAgent::new(Box::new(RandomOpponentSampler::new()), None, 20, 10, |_a, _t| 1.0);
        let mut tree = agent
            .open_tree(&state, 0, SimpleRng::from_seed(460))
            .expect("夹具有合法动作");
        agent.expand_root_layer_tree(&mut tree, |_| false);

        let cap = tree.node_count() + 6; // 夹具根层已占若干节点，阀值设得很小以反复触发
        let mut last_visits = tree.root_visits();
        let mut last_reward = tree.root_total_reward();
        for _ in 0..400 {
            if tree.node_count() >= cap {
                let after = agent.rebuild_tree_keep_root_stats(&mut tree);
                assert_eq!(
                    after,
                    1 + agent.tree_root_stats(&tree).len(),
                    "重建只保留根 + 根层子节点"
                );
                assert!(after <= cap, "重建后节点数必须回落到阀值以内：{after}");
            }
            agent.iterate_tree(&mut tree);
            assert!(tree.root_visits() >= last_visits, "根层访问数不得减少");
            assert!(tree.root_total_reward() >= last_reward, "根层累计回报不得减少");
            last_visits = tree.root_visits();
            last_reward = tree.root_total_reward();
        }
        assert!(tree.rebuilds() > 0, "400 次迭代内应触发过重建");
        assert_eq!(tree.simulations(), 400 + agent.tree_root_stats(&tree).len() as u32);
        assert_eq!(
            tree.root_visits(),
            tree.simulations(),
            "每次模拟都回传到根：根访问数 = 模拟数"
        );
        // 重建后根层子节点仍是「全部合法动作、各带统计」。
        let stats = agent.tree_root_stats(&tree);
        let legal = agent.generate_legal_actions(&state, 0);
        assert_eq!(stats.len(), legal.len());
        assert!(stats.iter().all(|(_, s)| s.visits >= 1));
    }

    /// 测试 select 方法在根节点无子节点时返回根节点。
    #[test]
    fn test_select_root_only() {
        let state = create_test_state();
        let sampler = Box::new(RandomOpponentSampler::new());
        let agent = MctsAgent::new(sampler, None, 100, 20, |_a, _t| 1.0);

        let mut arena = vec![MctsNode::new(state.clone(), 0, None, None, None)];
        let mut rng = SimpleRng::from_seed(7);
        let idx = agent.select(0, &arena, &mut rng, None, None, ROOT_PLAN_PRIOR_WEIGHT, None, ROOT_EXPLOIT_PRIOR_WEIGHT);
        assert_eq!(idx, 0);
    }

    /// 测试 backpropagate 正确更新路径。
    #[test]
    fn test_backpropagate() {
        let state = create_test_state();
        let sampler = Box::new(RandomOpponentSampler::new());
        let agent = MctsAgent::new(sampler, None, 100, 20, |_a, _t| 1.0);

        let mut arena = vec![
            MctsNode::new(state.clone(), 0, None, None, None), // root (idx 0)
            MctsNode::new(state.clone(), 0, Some(0), None, None), // child (idx 1)
        ];
        arena[0].children_indices = vec![1];

        agent.backpropagate(1, 0.8, &mut arena);

        assert_eq!(arena[0].visits, 1);
        assert!((arena[0].total_reward - 0.8).abs() < 1e-10);
        assert_eq!(arena[1].visits, 1);
        assert!((arena[1].total_reward - 0.8).abs() < 1e-10);
    }

    // ── 0-4 军师止损链路核对 · 浮窗路径（MCTS 前置启发式）回归用例 ──
    //
    // 浮窗路径 = FFI search_best_action_on_session → battle_session::search_current_state
    //   → MctsAgent::search，其止损语义由前置启发式 find_emergency_switch_action 承担
    //   （mcts_agent.rs L130-133）：仅当「敌方存在可击杀当前精灵的攻击技能」且
    //   「存在不会被击杀的后备」时才换人。
    // 与对战页路径（BattleAdvisor::emergency_switch_check，三规则启发式 + 固定胜率）
    //   入口不同、实现不同；两者共用「会话态 + 止损换人」语义，但阈值/胜率口径各自独立。

    /// 攻击技能构造（威力 [power]，物理，无能量消耗）。
    fn attack_skill(power: i32) -> Vec<BattleSkillSpec> {
        vec![BattleSkillSpec {
            name: "重击".to_string(),
            power,
            r#type: "normal".to_string(),
            category: "physical".to_string(),
            energy_cost: 0,
            ..Default::default()
        }]
    }

    /// 构造止损场景：side0 当前精灵 + 一只后备；side1 一只高威力攻击手。
    ///
    /// 精灵属性留空 → 走 calculate_skill_damage 的「零属性 → maxHp 比值」兜底公式
    /// （battle_engine.rs L208-215：round(power × 攻击方 maxHp / 防守方 maxHp)），
    /// 便于不注入完整战斗属性即可确定性地制造「一击可杀」威胁。
    fn emergency_state(
        my_hp: i32,
        my_max: i32,
        backup_hp: i32,
        backup_max: i32,
        opp_power: i32,
    ) -> BattleState {
        let pet = |name: &str, hp: i32, max_hp: i32, skills: Vec<BattleSkillSpec>| {
            let spec = BattlePetSpec {
                name: name.to_string(),
                skills,
                ..Default::default()
            };
            PetBattleState {
                spec,
                current_hp: hp,
                max_hp,
                energy: 50,
                energy_cap: 50,
                ..Default::default()
            }
        };
        let side0 = BattleSide {
            pets: vec![
                pet("我方当前", my_hp, my_max, attack_skill(30)),
                pet("我方后备", backup_hp, backup_max, attack_skill(30)),
            ],
            current_idx: 0,
            lives: 4,
            ..Default::default()
        };
        let side1 = BattleSide {
            pets: vec![pet("敌方", 150, 150, attack_skill(opp_power))],
            current_idx: 0,
            lives: 4,
            ..Default::default()
        };
        BattleState {
            sides: vec![side0, side1],
            turn: 2,
            ..Default::default()
        }
    }

    fn emergency_test_agent() -> MctsAgent {
        MctsAgent::new(Box::new(RandomOpponentSampler::new()), None, 20, 10, |_a, _t| 1.0)
    }

    fn switch_actions(pet_index: usize) -> Vec<BattleAction> {
        vec![BattleAction::SwitchPet { pet_index, use_resonance: false }]
    }

    /// 浮窗路径止损用例①：敌方一击可杀当前精灵，且后备存活 → 应换人。
    ///
    /// 伤害兜底口径：round(60×150/100)=90 ≥ 当前 HP 20（可杀当前）；
    /// round(60×150/200)=45 < 后备 HP 150（后备安全）。
    #[test]
    fn test_find_emergency_switch_when_backup_safe() {
        let state = emergency_state(20, 100, 150, 200, 60);
        let agent = emergency_test_agent();
        let actions = switch_actions(1);

        let result = agent.find_emergency_switch_action(&state, 0, &actions);

        assert_eq!(
            result,
            Some(BattleAction::SwitchPet { pet_index: 1, use_resonance: false }),
            "敌方一击可杀当前精灵且后备安全时，应返回换人动作"
        );
    }

    /// 浮窗路径止损用例②：敌方无法一击击杀当前精灵 → 不应换人。
    ///
    /// round(60×150/100)=90 < 当前 HP 100（杀不死）。
    #[test]
    fn test_find_emergency_switch_none_when_current_safe() {
        let state = emergency_state(100, 100, 150, 200, 60);
        let agent = emergency_test_agent();
        let actions = switch_actions(1);

        assert!(
            agent.find_emergency_switch_action(&state, 0, &actions).is_none(),
            "当前精灵不会被一击击杀时，不应触发止损换人"
        );
    }

    /// 浮窗路径止损用例③：所有后备都会被击杀 → 不应换人（换人无意义）。
    ///
    /// 当前 round(60×150/100)=90 ≥ 20（可杀）；后备 round(60×150/100)=90 ≥ 10（亦可杀）。
    #[test]
    fn test_find_emergency_switch_none_when_all_backups_die() {
        let state = emergency_state(20, 100, 10, 100, 60);
        let agent = emergency_test_agent();
        let actions = switch_actions(1);

        assert!(
            agent.find_emergency_switch_action(&state, 0, &actions).is_none(),
            "全部后备都会被击杀时，不应返回换人动作"
        );
    }

    /// 出场序剧本先验注入（ADR-068 P2/AD-4 通道）：根层展开命中推荐换人时
    /// 预置虚拟访问（中性价值 0.5）；非根层不注入；未命中动作不注入。
    #[test]
    fn test_root_switch_prior_virtual_visits() {
        let mut prior = HashMap::new();
        prior.insert(1usize, 50u32);
        let agent = MctsAgent::new(
            Box::new(RandomOpponentSampler),
            None,
            50,
            20,
            |_a, _t| 1.0,
        )
        .with_root_switch_prior(prior);

        let state = create_test_state();
        let mut arena: Vec<MctsNode> = Vec::new();
        arena.push(MctsNode::new(
            state.clone(),
            0,
            None,
            None,
            Some(vec![
                BattleAction::SwitchPet { pet_index: 1, use_resonance: false },
                BattleAction::SwitchPet { pet_index: 2, use_resonance: false },
            ]),
        ));
        let mut rng = crate::rng::SimpleRng::from_seed(7);

        // expand 用 pop() 取 untried_actions 尾部 ⇒ 第一次展开 SwitchPet{2}（未命中）
        let c_first = agent.expand(0, &mut arena, &mut rng);
        assert_eq!(
            arena[c_first].action.as_ref().unwrap().clone(),
            BattleAction::SwitchPet { pet_index: 2, use_resonance: false }
        );
        assert_eq!(arena[c_first].visits, 0, "未命中先验不应注入");

        // 第二次展开 SwitchPet{1}（命中先验）
        let c_hit = agent.expand(0, &mut arena, &mut rng);
        assert_eq!(
            arena[c_hit].action.as_ref().unwrap().clone(),
            BattleAction::SwitchPet { pet_index: 1, use_resonance: false }
        );
        assert_eq!(arena[c_hit].visits, 50, "命中先验应预置 50 虚拟访问");
        assert!((arena[c_hit].total_reward - 25.0).abs() < 1e-9, "虚拟访问价值 = 50 × 0.5");

        // 非根层（parent 为命中节点）展开不注入：先验同样命中 pet_index=1 也应跳过
        arena[c_hit].untried_actions =
            Some(vec![BattleAction::SwitchPet { pet_index: 1, use_resonance: false }]);
        let _ = agent.expand(c_hit, &mut arena, &mut rng);
        let grandchild = *arena[c_hit].children_indices.last().unwrap();
        assert_eq!(arena[grandchild].visits, 0, "非根层不应注入先验");
    }

    /// 缺省构造（无先验）时 expand 行为与历史一致（零注入）。
    #[test]
    fn test_no_prior_by_default() {
        let agent = MctsAgent::new(
            Box::new(RandomOpponentSampler),
            None,
            50,
            20,
            |_a, _t| 1.0,
        );
        assert!(agent.root_switch_prior.is_none(), "缺省无先验");

        let state = create_test_state();
        let mut arena: Vec<MctsNode> = Vec::new();
        arena.push(MctsNode::new(
            state,
            0,
            None,
            None,
            Some(vec![BattleAction::SwitchPet { pet_index: 1, use_resonance: false }]),
        ));
        let mut rng = crate::rng::SimpleRng::from_seed(7);
        let c0 = agent.expand(0, &mut arena, &mut rng);
        assert_eq!(arena[c0].visits, 0, "无先验时零虚拟访问（历史行为一致）");
    }

    // ── ADR-242 方案 A · 根层策略先验 ──────────────────────────────

    /// 固定 logits 的假 policy 客户端（单测用；不依赖 ONNX 文件）。
    struct FixedLogitsClient(Vec<f64>);
    impl crate::value_network::PolicyNetClient for FixedLogitsClient {
        fn logits(&self, _features: &[f64]) -> Vec<f64> {
            self.0.clone()
        }
    }

    fn policy_prior_agent(w: f64, logits: Vec<f64>) -> MctsAgent {
        use crate::action_pruner::ActionPruner;
        MctsAgent::new(Box::new(RandomOpponentSampler), None, 50, 20, |_a, _t| 1.0)
            .with_policy_prior(PolicyPrior::new(
                std::sync::Arc::new(FixedLogitsClient(logits)),
                ActionPruner::new(64, 8.0), // v3 teacher 批配方（ADR-242 §2）
                w,
            ))
    }

    /// 根层先验（ADR-242 §4.3 → ADR-511 S0 PUCT 语义）：**展开零注入**——
    /// 先验命中与否都不写 visits/total_reward（Q 只含真实模拟证据，0.5-Q 污染
    /// 按构造消除）；先验引导只发生在根层 Selection（PUCT）。
    #[test]
    fn test_policy_prior_no_injection_and_puct_selection() {
        let agent = policy_prior_agent(1.25, vec![0.0; 61]);
        let mut prior = HashMap::new();
        prior.insert(0u16, 0.9f64); // slot 0 = UseSkill{skill_index:0, 无共鸣, 无抉择}

        let state = create_test_state();
        let mut arena: Vec<MctsNode> = Vec::new();
        arena.push(MctsNode::new(
            state.clone(),
            0,
            None,
            None,
            Some(vec![
                BattleAction::UseSkill { skill_index: 0, use_resonance: false, skill_choice: None },
                BattleAction::SwitchPet { pet_index: 1, use_resonance: false }, // slot 48 ≠ 0
            ]),
        ));
        let mut rng = crate::rng::SimpleRng::from_seed(7);

        // pop() 取尾 ⇒ 第一次展开 SwitchPet{1}（slot 48 未命中）
        let c_miss = agent.expand_with_root_prior(0, &mut arena, &mut rng, Some(&prior));
        assert_eq!(arena[c_miss].visits, 0, "未命中槽位零注入");
        assert_eq!(arena[c_miss].total_reward, 0.0);

        // 第二次展开 UseSkill{0}（slot 0 命中）——同样零注入（PUCT：先验不写 Q 账）
        let c_hit = agent.expand_with_root_prior(0, &mut arena, &mut rng, Some(&prior));
        assert_eq!(arena[c_hit].visits, 0, "命中槽位也零注入（ADR-511 S0）");
        assert_eq!(arena[c_hit].total_reward, 0.0, "先验不产生任何虚拟回报");

        // 非根层不注入
        arena[c_hit].untried_actions = Some(vec![
            BattleAction::UseSkill { skill_index: 0, use_resonance: false, skill_choice: None },
        ]);
        let _ = agent.expand_with_root_prior(c_hit, &mut arena, &mut rng, Some(&prior));
        let grandchild = *arena[c_hit].children_indices.last().unwrap();
        assert_eq!(arena[grandchild].visits, 0, "非根层不注入先验");

        // None 通道 = 与历史 expand 完全一致（零注入）
        let mut arena2: Vec<MctsNode> = Vec::new();
        arena2.push(MctsNode::new(
            state,
            0,
            None,
            None,
            Some(vec![BattleAction::UseSkill { skill_index: 0, use_resonance: false, skill_choice: None }]),
        ));
        let c_none = agent.expand_with_root_prior(0, &mut arena2, &mut rng, None);
        assert_eq!(arena2[c_none].visits, 0, "None 先验 = 历史行为零注入");

        // PUCT 根层选择：两子节点各 1 次真实模拟、同回报 ⇒ 先验概率高者胜出
        arena[0].visits = 2;
        arena[c_miss].visits = 1;
        arena[c_miss].total_reward = 0.5;
        arena[c_hit].visits = 1;
        arena[c_hit].total_reward = 0.5;
        let picked = arena[0].select_best_child_puct(&arena, &prior, 1.25);
        assert_eq!(picked, c_hit, "同证据下 PUCT 应选先验概率高的子节点");

        // w=0 ⇒ PUCT 退化为纯利用（并列取先遍历者，先验无引导）
        let picked0 = arena[0].select_best_child_puct(&arena, &prior, 0.0);
        assert_eq!(picked0, arena[0].children_indices[0], "w=0 等价无先验引导");

        // PUCT 值公式逐项核对：Q + w·p·√N_parent/(1+N_child)
        let v = arena[c_hit].puct_value(2, 0.9, 1.25);
        let expect = 0.5 + 1.25 * 0.9 * (2.0f64).sqrt() / (1.0 + 1.0);
        assert!((v - expect).abs() < 1e-12, "PUCT 公式 {v} vs {expect}");
        // 未访问节点优先探索（与 UCB1 同语义）
        assert_eq!(arena[grandchild].puct_value(2, 0.9, 1.25), f64::INFINITY);
    }

    /// 互斥断言（ADR-242 §4.3）：后挂者让位，两者不得同时存在。
    #[test]
    fn test_policy_prior_mutually_exclusive_with_root_switch_prior() {
        let agent = policy_prior_agent(1.25, vec![0.0; 61])
            .with_root_switch_prior(HashMap::from([(1usize, 50u32)]));
        assert!(agent.policy_prior.is_none(), "root_switch_prior 后挂 ⇒ policy_prior 让位");
        assert!(agent.root_switch_prior.is_some());

        let agent2 = MctsAgent::new(Box::new(RandomOpponentSampler), None, 50, 20, |_a, _t| 1.0)
            .with_root_switch_prior(HashMap::from([(1usize, 50u32)]));
        // 反向：policy_prior 后挂 ⇒ root_switch_prior 让位
        let agent3 = agent2
            .with_policy_prior(PolicyPrior::new(
                std::sync::Arc::new(FixedLogitsClient(vec![0.0; 61])),
                crate::action_pruner::ActionPruner::new(64, 8.0),
                1.25,
            ));
        assert!(agent3.root_switch_prior.is_none(), "policy_prior 后挂 ⇒ root_switch_prior 让位");
        assert!(agent3.policy_prior.is_some());
    }

    /// 掩码对齐 + 候选内 softmax（ADR-242 §4.3 / ADR-511 S0 概率口径）：先验键 ⊆
    /// 裁剪候选槽位；常数 logits ⇒ 候选均匀 softmax，每键 = 1/n、总和 = 1。
    /// 夹具 = emergency_state（双宠 + 攻击技 ⇒ 有技能/换人候选；create_test_state
    /// 单宠无技能 → 合法动作空 → 正确降级 None，不适用于本用例）。
    #[test]
    fn test_compute_root_policy_prior_candidate_mask_and_softmax() {
        use crate::action_pruner::ActionPruner;
        let agent = policy_prior_agent(1.25, vec![0.0; 61]); // 常数 logits ⇒ 均匀
        let state = emergency_state(100, 100, 100, 100, 30);
        let got = agent.compute_root_policy_prior(&state, 0)
            .expect("正常状态应产出先验表");

        // 候选掩码独立复算：先验键必须 ⊆ prune_one_side 候选的 action_slot 集
        let pruner = ActionPruner::new(64, 8.0);
        let legal = agent.generate_legal_actions(&state, 0);
        let cand_slots: std::collections::HashSet<u16> =
            pruner.prune_one_side(&state, 0, &legal)
                .iter()
                .filter_map(|a| action_slot(a))
                .collect();
        assert!(!cand_slots.is_empty(), "测试态应有裁剪候选");
        for key in got.keys() {
            assert!(cand_slots.contains(key), "先验槽位 {key} 不在裁剪候选内（L1-019）");
        }

        // 常数 logits ⇒ 均匀 softmax：每键 = 1/n（无舍入——PUCT 直接消费概率），
        // 无 NaN，值域 (0, 1]，总和 = 1
        let n = cand_slots.len();
        let expect_each = 1.0 / (n as f64);
        for v in got.values() {
            assert!(*v > 0.0 && *v <= 1.0, "先验概率 {v} 越界 (0, 1]");
            assert!((*v - expect_each).abs() < 1e-12, "均匀 logits ⇒ 每候选 1/n = {expect_each}");
        }
        let sum: f64 = got.values().sum();
        assert!((sum - 1.0).abs() < 1e-9, "候选内概率和 = 1（got {sum}）");
    }

    /// 高 logit 候选占先（softmax 加权）：单候选 logit +10 ⇒ 其概率逼近 1，
    /// 其余候选逼近 0（小概率候选不再被舍入清零——PUCT 消费连续概率）。
    #[test]
    fn test_compute_root_policy_prior_weights_by_logit() {
        use crate::action_pruner::ActionPruner;
        let agent_base = policy_prior_agent(1.25, vec![0.0; 61]);
        let state = emergency_state(100, 100, 100, 100, 30);
        let pruner = ActionPruner::new(64, 8.0);
        let legal = agent_base.generate_legal_actions(&state, 0);
        let cand_slots: Vec<u16> = pruner
            .prune_one_side(&state, 0, &legal)
            .iter()
            .filter_map(|a| action_slot(a))
            .collect();
        if cand_slots.len() < 2 {
            return; // 单候选态无从比较（防御性跳过，非失败）
        }
        let mut logits = vec![0.0f64; 61];
        logits[cand_slots[0] as usize] = 10.0;
        let agent = policy_prior_agent(1.25, logits);
        let got = agent.compute_root_policy_prior(&state, 0).expect("先验表");
        let top = got.get(&cand_slots[0]).copied().unwrap_or(0.0);
        assert!(top >= 0.9, "logit+10 候选应占先（got {top}）");
    }

    /// ADR-505 §15：`AllLegal` 掩码先验键 = 全部合法动作槽位（不经 ActionPruner）；
    /// 默认 `TeacherPrune` 仍按裁剪候选（既有行为不变）。
    #[test]
    fn test_compute_root_policy_prior_all_legal_mask() {
        use crate::action_pruner::ActionPruner;
        let state = emergency_state(100, 100, 100, 100, 30);
        let mk_agent = |mask: PolicyMaskPolicy, pruner: ActionPruner| -> MctsAgent {
            MctsAgent::new(Box::new(RandomOpponentSampler), None, 50, 20, |_a, _t| 1.0)
                .with_policy_prior(
                    PolicyPrior::new(
                        std::sync::Arc::new(FixedLogitsClient(vec![0.0; 61])),
                        pruner,
                        1.25,
                    )
                    .with_mask_policy(mask),
                )
        };
        let plain = mk_agent(PolicyMaskPolicy::TeacherPrune, ActionPruner::new(64, 8.0));
        let legal = plain.generate_legal_actions(&state, 0);
        let all_slots: std::collections::HashSet<u16> =
            legal.iter().filter_map(|a| action_slot(a)).collect();
        assert!(all_slots.len() >= 2, "夹具应有多合法动作槽位");
        let pruner = ActionPruner::new(1, 8.0); // 极端裁剪 ⇒ 严格少于全合法
        let pruned_slots: std::collections::HashSet<u16> = pruner
            .prune_one_side(&state, 0, &legal)
            .iter()
            .filter_map(|a| action_slot(a))
            .collect();
        assert!(pruned_slots.len() < all_slots.len(), "极端裁剪应严格少于全合法");

        let all_agent = mk_agent(PolicyMaskPolicy::AllLegal, pruner.clone());
        let got_all = all_agent
            .compute_root_policy_prior(&state, 0)
            .expect("AllLegal 应产出先验表");
        let got_all_slots: std::collections::HashSet<u16> = got_all.keys().copied().collect();
        assert_eq!(got_all_slots, all_slots, "AllLegal 先验键 = 全部合法动作槽位");

        let prune_agent = mk_agent(PolicyMaskPolicy::TeacherPrune, pruner);
        let got_prune = prune_agent
            .compute_root_policy_prior(&state, 0)
            .expect("TeacherPrune 应产出先验表");
        let got_prune_slots: std::collections::HashSet<u16> = got_prune.keys().copied().collect();
        assert_eq!(got_prune_slots, pruned_slots, "TeacherPrune 默认行为保持裁剪候选");
        assert_ne!(got_all_slots, got_prune_slots);
    }

    /// 降级语义（ADR-242 §4.3）：客户端空输出（推理异常）⇒ None（无先验继续）；
    /// logits 含 NaN ⇒ None（不猜，L1-019）。
    #[test]
    fn test_compute_root_policy_prior_degrades_on_bad_client() {
        let state = emergency_state(100, 100, 100, 100, 30);
        let empty = policy_prior_agent(1.25, vec![]);
        assert!(empty.compute_root_policy_prior(&state, 0).is_none(), "空 logits ⇒ 无先验降级");

        let mut nan_logits = vec![0.0f64; 61];
        nan_logits[0] = f64::NAN;
        let nan_agent = policy_prior_agent(1.25, nan_logits);
        // NaN 在 max/sum 传播 ⇒ None；即便 max 落在别槽，含 NaN 的 exp 仍污染 sum
        assert!(nan_agent.compute_root_policy_prior(&state, 0).is_none(), "NaN logits ⇒ 无先验降级");
    }

    /// 槽位越界不赋先验（L1-019）：skill_index ≥ 8 ⇒ action_slot None ⇒
    /// compute 剔除、expand 侧 get 不命中（双重防线）。
    #[test]
    fn test_out_of_range_slot_gets_no_prior() {
        assert!(action_slot(&BattleAction::UseSkill { skill_index: 8, use_resonance: false, skill_choice: None }).is_none());
        assert!(action_slot(&BattleAction::SwitchPet { pet_index: 6, use_resonance: false }).is_none());

        // expand 侧：越界动作（若混入 untried）不命中任何先验键
        let agent = policy_prior_agent(1.25, vec![0.0; 61]);
        let mut prior = HashMap::new();
        prior.insert(0u16, 0.9f64);
        let mut arena: Vec<MctsNode> = Vec::new();
        arena.push(MctsNode::new(
            create_test_state(),
            0,
            None,
            None,
            Some(vec![
                BattleAction::UseSkill { skill_index: 9, use_resonance: false, skill_choice: None },
            ]),
        ));
        let mut rng = crate::rng::SimpleRng::from_seed(7);
        let c = agent.expand_with_root_prior(0, &mut arena, &mut rng, Some(&prior));
        assert_eq!(arena[c].visits, 0, "越界槽位（slot=None）不注入先验");
    }

    /// 观测口径策略先验（ADR-140/179 红线）：敌方未揭示技能必须被观测滤镜遮蔽
    ///（改隐藏技能数值不改特征）；曝光后同一技能才进入特征。
    #[test]
    fn observed_policy_prior_masks_unrevealed_enemy_skills() {
        use crate::value_network::{PolicyNetClient, ValueNetFeatureMode};
        use crate::action_pruner::ActionPruner;
        use std::sync::{Arc, Mutex};

        struct SpyClient(Arc<Mutex<Vec<Vec<f64>>>>);
        impl PolicyNetClient for SpyClient {
            fn logits(&self, features: &[f64]) -> Vec<f64> {
                self.0.lock().unwrap().push(features.to_vec());
                vec![0.0; 61]
            }
        }

        let base = emergency_state(100, 100, 150, 200, 60);
        let mut hidden_a = base.clone();
        hidden_a.sides[1].pets[0].spec.skills[0].power = 60;
        let mut hidden_b = base.clone();
        hidden_b.sides[1].pets[0].spec.skills[0].power = 999;

        let captured = Arc::new(Mutex::new(Vec::new()));
        let prior = PolicyPrior::new(
            Arc::new(SpyClient(captured.clone())),
            ActionPruner::new(64, 8.0),
            1.25,
        )
        .with_features_mode(ValueNetFeatureMode::Observed);
        let agent = MctsAgent::new(Box::new(RandomOpponentSampler), None, 50, 20, |_a, _t| 1.0)
            .with_policy_prior(prior);

        // 未揭示：隐藏敌方技能差异不得进入特征
        let _ = agent.compute_root_policy_prior(&hidden_a, 0);
        let _ = agent.compute_root_policy_prior(&hidden_b, 0);
        {
            let got = captured.lock().unwrap();
            assert_eq!(got.len(), 2, "两次前向");
            assert_eq!(got[0], got[1], "未揭示敌方技能差异必须被观测滤镜遮蔽");
        }

        // 曝光敌方 0 号槽技能 0 后：同一差异可见（特征不再相同）
        let mut reveals = [[[false; 4]; 9]; 2];
        reveals[1][0][0] = true;
        agent
            .policy_prior
            .as_ref()
            .unwrap()
            .set_reveal(reveals);
        let _ = agent.compute_root_policy_prior(&hidden_a, 0);
        let _ = agent.compute_root_policy_prior(&hidden_b, 0);
        let got = captured.lock().unwrap();
        assert_eq!(got.len(), 4, "曝光后再前向两次");
        assert_ne!(got[2], got[3], "已揭示敌方技能应进入特征");
    }

    /// search_with_stats/open_tree 路径（军师作业用）也注入根层策略先验：
    /// 无先验 = 根层每个动作只拿到 1 次模拟访问；有先验时命中槽位额外带虚拟访问。
    #[test]
    fn policy_prior_applies_in_open_tree_root_layer() {
        let state = emergency_state(100, 100, 150, 200, 60);

        let plain = MctsAgent::new(Box::new(RandomOpponentSampler), None, 50, 20, |_a, _t| 1.0);
        let mut tree_plain = plain
            .open_tree(&state, 0, crate::rng::SimpleRng::from_seed(7))
            .expect("有合法动作");
        plain.expand_root_layer_tree(&mut tree_plain, |_| false);
        let stats_plain = plain.tree_root_stats(&tree_plain);
        assert!(!stats_plain.is_empty());
        assert!(
            stats_plain.iter().all(|(_, s)| s.visits == 1),
            "无先验时根层每动作恰好 1 次模拟访问"
        );

        let with_prior = policy_prior_agent(1.25, vec![0.0; 61]);
        let prior = with_prior
            .compute_root_policy_prior(&state, 0)
            .expect("应产出先验表");
        assert!(!prior.is_empty());
        let mut tree_prior = with_prior
            .open_tree(&state, 0, crate::rng::SimpleRng::from_seed(7))
            .expect("有合法动作");
        with_prior.expand_root_layer_tree(&mut tree_prior, |_| false);
        let stats_prior = with_prior.tree_root_stats(&tree_prior);
        // ADR-511 S0：先验命中槽位**零虚拟访问**——根层铺满后每动作（命中与否）
        // 恰好 1 次真实模拟访问，与无先验一致（先验引导只发生在后续 Selection）。
        assert!(
            stats_prior.iter().all(|(_, s)| s.visits == 1),
            "PUCT 先验不写 visits：命中与否都恰好 1 次真实访问"
        );
        assert!(
            stats_prior.iter().all(|(_, s)| s.total_reward <= 1.0),
            "先验不产生虚拟回报（total_reward 只来自真实模拟）"
        );
        // 概率表合法性：候选内和 = 1
        let sum: f64 = prior.values().sum();
        assert!((sum - 1.0).abs() < 1e-9, "先验概率和 = 1（got {sum}）");
    }
    // ── ADR-244 D4②：阵亡补位 = 树内决策点（不是「第一个存活」的固定策略）───────
    #[test]
    fn adr244_tree_expands_forced_switch_as_decision_node() {
        use battle_core::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
        use battle_core::models::battle_skill_spec::BattleSkillSpec;
        use battle_core::models::battle_state::{BattleSide, PendingSwitchRequest};
        use battle_core::models::pet_battle_state::PetBattleState;

        let mk = |name: &str, hp: i32, max_hp: i32| {
            let spec = BattlePetSpec {
                id: name.to_string(),
                name: name.to_string(),
                types: vec!["normal".to_string()],
                stats: PetStatsSpec {
                    hp: max_hp,
                    attack: 200,
                    magic_attack: 200,
                    defense: 60,
                    magic_defense: 60,
                    speed: 100,
                },
                skills: vec![BattleSkillSpec {
                    id: format!("{name}-s"),
                    name: "重击".to_string(),
                    power: 100,
                    r#type: "normal".to_string(),
                    category: "physical".to_string(),
                    energy_cost: 0,
                    ..Default::default()
                }],
                ..Default::default()
            };
            let mut pet = PetBattleState::new(spec, 1, max_hp, 10, 10);
            pet.current_hp = hp;
            pet
        };
        // 根节点 = **暂停态**（我方当前宠已阵亡，等补位）+ 被打断回合的原始动作对。
        let mut dead = mk("阵亡者", 0, 300);
        dead.fainted = true;
        let mut st = BattleState {
            sides: vec![
                BattleSide {
                    pets: vec![dead, mk("替补甲", 260, 300), mk("替补乙", 200, 300)],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
                BattleSide {
                    pets: vec![mk("对手", 300, 300)],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
            ],
            turn: 3,
            ..Default::default()
        };
        st.pending_switch = Some(PendingSwitchRequest {
            side_idx: 0,
            alive_indices: vec![1, 2],
            is_emergency: false,
            source: "faint".to_string(),
            trigger_full_entry: false,
            is_faint: true,
            skip_new_pet_to_end: true,
            clears_stun_eligibility: false,
            choice: None,
                    ..Default::default()
                });
        let pair = (
            BattleAction::UseSkill { skill_index: 0, use_resonance: false, skill_choice: None },
            BattleAction::UseSkill { skill_index: 0, use_resonance: false, skill_choice: None },
        );
        let agent = MctsAgent::new(
            Box::new(RandomOpponentSampler::new()),
            None,
            100,
            20,
            |_a, _t| 1.0,
        );
        let mut rng = SimpleRng::from_seed(7);
        // 决策候选 = 暂停态合法动作（ADR-244 D1 的补位候选，全为 SwitchPet）
        let acts = agent.generate_legal_actions(&st, 0);
        assert!(
            !acts.is_empty() && acts.iter().all(|a| matches!(a, BattleAction::SwitchPet { .. })),
            "暂停态合法动作必须全是补位候选: {acts:?}"
        );
        let mut arena = vec![MctsNode::new(st.clone(), 0, None, None, Some(acts.clone()))];
        arena[0].resume_actions = Some(pair.clone());
        // 展开一个子节点：transition 必须是「写 choice + 恢复被打断的回合」，
        // 而不是新开一回合（新开一回合会用已阵亡的当前宠，语义污染）。
        let child = agent.expand(0, &mut arena, &mut rng);
        let child_state = &arena[child].state;
        assert!(
            crate::forced_switch::pending_choice(child_state).is_none(),
            "展开补位决策后不应残留暂停态"
        );
        assert!(
            !child_state.sides[0].current_pet().fainted,
            "子节点当前出战必须存活（补位已完成）"
        );
        assert_ne!(
            child_state.sides[0].current_idx, 0,
            "必须换上替补（不是留在阵亡位）"
        );
        assert!(
            arena[child].resume_actions.is_none(),
            "单次阵亡后子节点不再是决策点"
        );
        // ADR-486：评估入口的同语义变体（根节点带 resume_actions）必须能给出
        // 全量补位候选的根层统计与基线（否则冻结集的 ForcedSwitch 决策点无法评估）。
        let mut eval_agent = MctsAgent::new(
            Box::new(RandomOpponentSampler::new()),
            None,
            100,
            20,
            |_a, _t| 1.0,
        )
        .without_frontier_heuristics()
        .with_seed(7);
        eval_agent.seeded_iteration_budget = 4;
        let (stats, baseline) = eval_agent
            .search_with_stats_for_display_with_resume(&st, 0, Some(pair.clone()))
            .expect("暂停态根节点应可搜索");
        assert_eq!(stats.len(), acts.len(), "根层统计应覆盖全部补位候选");
        assert!(baseline.is_some(), "根层伪访问应产出基线");
        assert!(
            stats.contains_key(&acts[0]),
            "补位候选动作必须带统计"
        );
    }

    fn plan_prior_test_state() -> BattleState {
        let mut state = multi_action_state();
        state.sides[0].pets[0].spec.skills[0].id = "7160430".to_string();
        state
    }

    fn plan_prior_test_hint() -> crate::team_plan::PlanPriorHint {
        crate::team_plan::PlanPriorHint {
            step_index: 1,
            goal: "setup_weather".to_string(),
            actions: vec![crate::team_plan::PlanPriorAction {
                kind: "skill".to_string(),
                ref_id: Some("7160430".to_string()),
                label: "技能「撞击」".to_string(),
            }],
            warnings: vec![],
            confidence: 1.0,
        }
    }

    fn canon_stats(
        stats: &HashMap<BattleAction, ActionStats>,
        baseline: Option<f64>,
    ) -> (Vec<(String, u32, u64)>, Option<u64>) {
        let mut rows: Vec<(String, u32, u64)> = stats
            .iter()
            .map(|(a, s)| (format!("{a:?}"), s.visits, s.total_reward.to_bits()))
            .collect();
        rows.sort();
        (rows, baseline.map(f64::to_bits))
    }

    /// S2 首片：PlanPriorConfig 缺省 = 权重 0.2 + 启用 + 来源 Plan；显式写默认值
    /// 与不配置（旧硬编码路径）的搜索结果逐值（含浮点位模式）一致。
    #[test]
    fn plan_prior_config_default_is_legacy_equivalent() {
        assert_eq!(PlanPriorConfig::default().weight, ROOT_PLAN_PRIOR_WEIGHT);
        assert_eq!(PlanPriorConfig::default().weight, 0.2);
        assert!(PlanPriorConfig::default().enabled);
        assert_eq!(PlanPriorConfig::default().source, PlanPriorSource::Plan);

        let state = plan_prior_test_state();
        let hint = plan_prior_test_hint();
        let mk = |config: Option<PlanPriorConfig>| {
            let mut agent = MctsAgent::new(
                Box::new(RandomOpponentSampler::new()),
                None,
                0,
                10,
                |_a, _t| 1.0,
            )
            .with_seed(2026_1230)
            .without_frontier_heuristics();
            if let Some(config) = config {
                agent = agent.with_plan_prior_config(config);
            }
            agent.seeded_iteration_budget = 60;
            agent
        };
        // legacy 臂 = 不调用 with_plan_prior_config（走旧硬编码 0.2 路径）；
        // explicit 臂 = 显式写入 PlanPriorConfig::default()。
        let legacy = mk(None);
        let explicit = mk(Some(PlanPriorConfig::default()));
        assert_eq!(legacy.plan_prior_config, PlanPriorConfig::default());
        assert_eq!(explicit.plan_prior_config, PlanPriorConfig::default());
        let (s1, b1) = legacy
            .search_with_stats_for_display_with_resume_and_plan(&state, 0, None, Some(&hint))
            .expect("有合法动作");
        let (s2, b2) = explicit
            .search_with_stats_for_display_with_resume_and_plan(&state, 0, None, Some(&hint))
            .expect("有合法动作");
        assert_eq!(
            canon_stats(&s1, b1),
            canon_stats(&s2, b2),
            "不配置路径与显式默认配置必须逐值一致（含 f64 位模式）"
        );
    }

    /// S2 首片：权重可配生效（高权重给目标动作更多真实模拟预算，不写 Q 账不强制）；
    /// 启用开关关闭时不写根层先验槽位；来源标记可区分 Plan / Gamescript。
    #[test]
    fn plan_prior_config_weight_enabled_and_source_marker() {
        let state = plan_prior_test_state();
        let hint = plan_prior_test_hint();

        // 树状态：缺省 0.2 / Plan；高权重 + Gamescript 来源。
        let mk_agent = |cfg: PlanPriorConfig| {
            MctsAgent::new(
                Box::new(RandomOpponentSampler::new()),
                None,
                0,
                10,
                |_a, _t| 1.0,
            )
            .without_frontier_heuristics()
            .with_plan_prior_config(cfg)
        };
        let default_tree = mk_agent(PlanPriorConfig::default())
            .open_tree_with_plan_prior(&state, 0, SimpleRng::from_seed(1), Some(&hint))
            .expect("有合法动作");
        assert!(default_tree.root_plan_prior_slots().is_some());
        assert_eq!(default_tree.root_plan_prior_weight(), 0.2);
        assert_eq!(
            default_tree.root_plan_prior_source(),
            Some(PlanPriorSource::Plan)
        );

        let script_tree = mk_agent(
            PlanPriorConfig::new(0.5).with_source(PlanPriorSource::Gamescript),
        )
        .open_tree_with_plan_prior(&state, 0, SimpleRng::from_seed(1), Some(&hint))
        .expect("有合法动作");
        assert_eq!(script_tree.root_plan_prior_weight(), 0.5);
        assert_eq!(
            script_tree.root_plan_prior_source(),
            Some(PlanPriorSource::Gamescript)
        );

        let off_tree = mk_agent(PlanPriorConfig::disabled())
            .open_tree_with_plan_prior(&state, 0, SimpleRng::from_seed(1), Some(&hint))
            .expect("有合法动作");
        assert!(off_tree.root_plan_prior_slots().is_none(), "禁用时不得写先验槽位");
        assert_eq!(off_tree.root_plan_prior_source(), None);

        // 权重生效：同种子、同提示，w=2.0 相对 w=0.0 让目标技能拿到更多访问
        // （只进根层 PUCT 选择公式，根层仍全部展开、访问总和 = 模拟数）。
        let target = BattleAction::UseSkill {
            skill_index: 0,
            use_resonance: false,
            skill_choice: None,
        };
        let run = |weight: f64| -> (HashMap<BattleAction, ActionStats>, u32) {
            let mut agent = mk_agent(
                PlanPriorConfig::new(weight).with_source(PlanPriorSource::Gamescript),
            )
            .with_seed(99);
            agent.seeded_iteration_budget = 200;
            let (stats, _) = agent
                .search_with_stats_for_display_with_resume_and_plan(
                    &state,
                    0,
                    None,
                    Some(&hint),
                )
                .expect("有合法动作");
            let sum: u32 = stats.values().map(|s| s.visits).sum();
            (stats, sum)
        };
        let (low, low_sum) = run(0.0);
        let (high, high_sum) = run(2.0);
        let low_visits = low.get(&target).map(|s| s.visits).unwrap_or(0);
        let high_visits = high.get(&target).map(|s| s.visits).unwrap_or(0);
        assert!(
            high_visits > low_visits,
            "w=2.0 应让目标动作拿到更多真实模拟（low={low_visits}, high={high_visits}）"
        );
        assert!(high.len() >= 3, "根层动作表必须完整（软偏置不是硬决策）");
        assert_eq!(high_sum, 200, "根层访问总和 = 模拟数（无虚拟访问写入 Q/visits）");
        assert_eq!(low_sum, 200, "根层访问总和 = 模拟数（无虚拟访问写入 Q/visits）");
    }
}
