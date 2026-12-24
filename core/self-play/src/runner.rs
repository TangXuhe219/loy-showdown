//! 无头对局运行器（Dart `self_play_runner.dart::_runInner` 逐语义移植）。
//!
//! 暂停恢复口径（对齐 Dart 无头自动选择）：
//! - 分支进化方向 → 自动选第一个方向（`choice = 0`）
//! - 技能重选（夺目等授予额外技能）→ 双方 agent 重搜动作
//! - 强制换人（阵亡/脱离）→ `defaultPetChooser` 语义：选 `alive_indices` 第一只，
//!   空列表回退当前槽位
//! - 引擎异常 → `catch_unwind` 隔离为 engine_error 局（整局样本丢弃、单局不中断批）

use std::collections::HashMap;
use std::panic::{catch_unwind, AssertUnwindSafe};

use battle_ai::mcts_agent::MctsAgent;
use battle_ai::opponent_sampler::RandomOpponentSampler;
use battle_ai::rng::SimpleRng;
use battle_ai::rule_based_agent::RuleBasedAgent;
use battle_ai::value_network::StateValueEvaluator;
use battle_core::abilities::TraitRegistry;
use battle_core::engine::battle_engine::BattleEngine;
use battle_core::models::battle_action::BattleAction;
use battle_core::models::battle_event::BattleEvent;
use battle_core::models::battle_skill_spec::BattleSkillSpec;
use battle_core::models::battle_state::BattleState;
use boundary_common::snapshot::{build_state_with_registry, SnapBattle};

use crate::calib_agent::CalibMctsAgent;
use crate::human_clone::HumanCloneAgent;
use crate::intent_engine_fixture::TemplateAgent;
use crate::style_policy::{StyleAgent, StyleBeliefStats, StyleDecisionTrace};
use crate::student_policy::{
    StudentPolicyAgent, StudentPolicyStats, UniformPolicyAgent, UniformPolicyStats,
};
use crate::recorder::{CSV_META_COLUMNS, TurnRecorder};
use crate::sampler::SourcedSide;

/// 基准受测机体（RM-AI-007）：内部种子态 [MctsAgent]，逐决策累计模拟次数
///（ADR-460 口径：`last_simulation_count` / `last_world_simulation_counts`）。
///
/// 只做**编排侧计量**：决策语义完全由内部机体决定（不改 AI 行为）。
/// 当前档位统一走单 world 种子态搜索（跨机可复现优先）；`last_world_simulation_counts`
/// 因此只有一个 world 键（0），多 world PoG 的确定性版本登记为后续批次。
pub struct ProbeAgent {
    pub inner: MctsAgent,
    /// 累计模拟次数（本局所有搜索之和）。
    pub total_simulations: u64,
    /// 搜索决策次数。
    pub decisions: u64,
    /// 最近一次搜索的模拟次数（`MctsAgent::last_simulation_count`）。
    pub last_simulation_count: u32,
    /// 最近一次搜索的分 world 模拟次数（单 world 退化：仅键 0）。
    pub last_world_simulation_counts: HashMap<usize, u32>,
}

impl ProbeAgent {
    pub fn new(inner: MctsAgent) -> Self {
        Self {
            inner,
            total_simulations: 0,
            decisions: 0,
            last_simulation_count: 0,
            last_world_simulation_counts: HashMap::new(),
        }
    }

    fn search(&mut self, state: &BattleState, side_idx: usize) -> Option<BattleAction> {
        let action = self.inner.search(state, side_idx);
        let n = self.inner.last_simulation_count.get();
        self.last_simulation_count = n;
        self.total_simulations = self.total_simulations.saturating_add(n as u64);
        self.decisions += 1;
        self.last_world_simulation_counts.clear();
        self.last_world_simulation_counts.insert(0, n);
        action
    }
}

/// 剧本 archetype 机体（RM-AI-007）：开局段由 intent 模板执行器（ADR-138）驱动，
/// 跑满 `script_turns` 回合后交规则 AI 接管。
///
/// 只做编排：模板/规则两侧均复用既有实现，不新增决策规则。
pub struct ArchetypeAgent {
    pub script: TemplateAgent,
    pub takeover: RuleBasedAgent,
    /// 剧本段截止回合（含；`state.turn <= script_turns` 走模板执行器）。
    pub script_turns: i32,
    /// 剧本段实际决策次数（报告佐证）。
    pub script_decisions: u64,
    /// 接管后规则 AI 决策次数（报告佐证）。
    pub takeover_decisions: u64,
}

impl ArchetypeAgent {
    pub fn new(script: TemplateAgent, script_turns: i32) -> Self {
        Self {
            script,
            takeover: RuleBasedAgent::new(default_type_resolver),
            script_turns,
            script_decisions: 0,
            takeover_decisions: 0,
        }
    }

    fn search(
        &mut self,
        state: &BattleState,
        side_idx: usize,
        rng: &mut SimpleRng,
    ) -> Option<BattleAction> {
        if state.turn <= self.script_turns.max(0) {
            self.script_decisions += 1;
            self.script.search(state, side_idx, rng)
        } else {
            self.takeover_decisions += 1;
            self.takeover.search_with_rng(state, side_idx, rng)
        }
    }
}

/// 自对弈/对弈闸的统一 agent 适配（ADR-058 P4）。
///
/// - [SelfPlayAgent::Rule]：规则 AI（数据生成默认,确定性）
/// - [SelfPlayAgent::Mcts]：纯 MCTS（随机 rollout）——对弈闸基线
/// - [SelfPlayAgent::mcts_value(...)]：MCTS + 价值网叶评估——对弈闸受审方
/// - [SelfPlayAgent::nash(...)]：纳什混合玩家（ADR-087 受审方：建矩阵→
///   虚构博弈→均衡采样执行；nash_rollout / nash_value 两形态）
/// - [SelfPlayAgent::Probe]：基准受测机体（模拟次数计量，RM-AI-007）
/// - [SelfPlayAgent::Archetype]：剧本 archetype（模板开局 + 规则接管，RM-AI-007）
pub enum SelfPlayAgent {
    Rule(RuleBasedAgent),
    Mcts(MctsAgent),
    Nash(battle_ai::payoff_matrix::NashMixAgent),
    /// 习惯型对手（原型层 P-c 实验件：故意偏置、有习惯可读）。
    Habitual(battle_ai::habitual_agent::HabitualAgent),
    /// 模板执行器（ADR-138 引擎夹具：剧本方按阶段桶权重采样，单实现+参数集）。
    Template(Box<TemplateAgent>),
    /// 基准受测机体（种子态 MCTS + 模拟次数计量；RM-AI-007）。
    Probe(Box<ProbeAgent>),
    /// 剧本 archetype（模板执行器开局 → 规则 AI 接管；RM-AI-007）。
    Archetype(Box<ArchetypeAgent>),
    /// 预设AI剧本执行器（ADR-466 D8 · S3 批3）：authored 骨架步进 +
    /// `GamescriptParser::eval_fail` 失效永久回退；事件源在构造时注入
    /// （self-play 侧 `gamescript_event_adapter`，依赖方向 self-play → battle-ai）。
    Gamescript(Box<battle_ai::gamescript_agent::GamescriptAgent>),
    /// 校准专用 MCTS（ADR-486 Batch B）：根层全铺并在每次决策记录根基线「局势分」。
    CalibMcts(Box<CalibMctsAgent>),
    /// 人类行为克隆臂 v1（ADR-486 Batch B · 仅内部评测）：频率型行为先验。
    HumanClone(Box<HumanCloneAgent>),
    /// 信念多世界军师（ADR-487 Batch B）：观测可见性 + 每决策点重建信念 + K 世界加权搜索。
    Belief(Box<battle_ai::perception::belief::world_search::BeliefWorldsAgent>),
    /// 风格策略（ADR-505 实验）：MCTS 根层 Q + 局面画像分项按风格选动作。
    Style(Box<StyleAgent>),
    /// 风格 student 纯策略（ADR-505 行为闸）：observed 可见性 + policy 头合法槽位 argmax。
    Student(Box<StudentPolicyAgent>),
    /// 同候选均匀 policy（ADR-505 行为闸干净对照）：全合法动作/存活槽位均匀抽取。
    Uniform(Box<UniformPolicyAgent>),
    /// 整局 LLM harness 代理（A1 P-G2 可行性）：侧 0 每个决策交外部 Python worker。
    Harness(Box<crate::llm_harness_agent::LlmHarnessAgent>),
}

impl SelfPlayAgent {
    /// 运行期设置出场序剧本先验（ADR-068 β④ 消融用；None = 清除）。
    pub fn set_root_switch_prior(
        &mut self,
        prior: Option<std::collections::HashMap<usize, u32>>,
    ) {
        match self {
            SelfPlayAgent::Mcts(a) => a.root_switch_prior = prior,
            SelfPlayAgent::Probe(a) => a.inner.root_switch_prior = prior,
            _ => {}
        }
    }

    /// 下发当前决策点的公开曝光快照（ADR-140 观测口径价值网叶评估用；
    /// 全知口径下为无操作）。
    pub fn set_reveal(&self, snapshot: [[[bool; 4]; 9]; 2]) {
        match self {
            SelfPlayAgent::Mcts(a) => {
                if let Some(ve) = &a.value_evaluator {
                    ve.set_reveal(snapshot);
                }
            }
            SelfPlayAgent::Probe(a) => {
                if let Some(ve) = &a.inner.value_evaluator {
                    ve.set_reveal(snapshot);
                }
            }
            _ => {}
        }
    }

    pub fn rule(
        type_resolver: fn(&str, &[String]) -> f64,
    ) -> Self {
        SelfPlayAgent::Rule(RuleBasedAgent::new(type_resolver))
    }

    /// 纳什混合玩家（ADR-087 对弈闸消费方；种子逐局经 [Self::set_seed] 注入）。
    pub fn nash(
        valuation: battle_ai::payoff_matrix::CellValuation,
        rollout_turns: u32,
        value: Option<StateValueEvaluator>,
    ) -> Self {
        SelfPlayAgent::Nash(battle_ai::payoff_matrix::NashMixAgent::new(
            valuation, rollout_turns, value, None,
        ))
    }

    /// 对手原型层（规划_对手原型层 §2）：挂偏移策略（**复用 Nash 机体**——矩阵机械全共享，
    /// 仅决策改走「安全底 + 有界偏移」；保守原型 = 不挂，走既有 mcts/nash 本体）。
    pub fn with_offset(mut self, policy: battle_ai::offset_policy::OffsetPolicy) -> Self {
        if let SelfPlayAgent::Nash(a) = &mut self {
            a.set_offset(Some(policy));
        }
        self
    }

    /// RM-AI-020 Batch 1：挂置信度门控有界剥削（复用 Nash 机体 + 同一矩阵/观测入口）。
    pub fn with_bounded_exploit(
        mut self,
        config: battle_ai::offset_policy::BoundedExploitConfig,
    ) -> Self {
        if let SelfPlayAgent::Nash(a) = &mut self {
            a.set_bounded_exploit(Some(config));
        }
        self
    }

    /// RM-AI-020 Batch 1 定因：bounded 累计诊断（非 Nash/未启用返回 None）。
    pub fn bounded_exploit_stats(
        &self,
    ) -> Option<battle_ai::offset_policy::BoundedExploitStats> {
        match self {
            SelfPlayAgent::Nash(a) => {
                let stats = a.bounded_exploit_stats();
                if stats.is_empty() {
                    None
                } else {
                    Some(stats)
                }
            }
            _ => None,
        }
    }

    /// 对手原型层：关 Nash 机体的**前置启发式短路**——让有界偏移真正上场
    /// （实测短路主导速杀局、偏移无从触发；见 `battle_ai::payoff_matrix` 字段文档）。
    pub fn without_frontier_heuristics(mut self) -> Self {
        if let SelfPlayAgent::Nash(a) = &mut self {
            a.set_frontier_heuristics(false);
        }
        self
    }

    /// P-c 真读源：把「对手本回合动作」喂给读源机体（Nash 变体消费动作本体；
    /// 信念军师 Belief 变体只消费公开动作类型进 EnemyModel；其余变体忽略）。
    pub fn observe_opponent_action(&mut self, action: &BattleAction) {
        match self {
            SelfPlayAgent::Nash(a) => a.observe_opponent_action(action),
            SelfPlayAgent::Belief(a) => a.observe_opponent_action(action),
            SelfPlayAgent::Style(a) => a.observe_opponent_action(action),
            SelfPlayAgent::Student(a) => a.observe_opponent_action(action),
            SelfPlayAgent::Harness(a) => a.observe_opponent_action(action),
            _ => {}
        }
    }

    /// RM-AI-020 强 exploiter 读源：带当前状态观测对手动作（Nash 变体按
    /// `EnemyModel::action_identity` 技能名身份键计数，修跨物种/形态混键；
    /// 其余机体转发旧的无状态观测，行为不变）。
    pub fn observe_opponent_action_with_state(
        &mut self,
        state: &BattleState,
        opp_side: usize,
        action: &BattleAction,
    ) {
        match self {
            SelfPlayAgent::Nash(a) => {
                a.observe_opponent_action_with_state(state, opp_side, action)
            }
            SelfPlayAgent::Belief(a) => a.observe_opponent_action(action),
            SelfPlayAgent::Style(a) => a.observe_opponent_action(action),
            SelfPlayAgent::Student(a) => a.observe_opponent_action(action),
            SelfPlayAgent::Harness(a) => a.observe_opponent_action(action),
            _ => {}
        }
    }

    /// ADR-487 Batch B：公开施放观测（对手在 `slot` 的 `face_index` 号位施放了 `skill_name`）。
    /// 信念军师与 observed/belief 模式风格机体消费；其余变体为空操作。
    pub fn observe_opponent_cast(&mut self, slot: usize, face_index: usize, skill_name: &str) {
        match self {
            SelfPlayAgent::Belief(a) => a.observe_opponent_cast(slot, face_index, skill_name),
            SelfPlayAgent::Style(a) => a.observe_opponent_cast(slot, face_index, skill_name),
            SelfPlayAgent::Student(a) => a.observe_opponent_cast(slot, face_index, skill_name),
            SelfPlayAgent::Harness(a) => a.observe_opponent_cast(slot, face_index, skill_name),
            _ => {}
        }
    }

    /// 风格机体 observed/belief 模式跨决策累计统计（未挂信念配置或非风格机体 → None）。
    pub fn style_belief_stats(&self) -> Option<StyleBeliefStats> {
        match self {
            SelfPlayAgent::Style(a) => a.belief_stats().cloned(),
            _ => None,
        }
    }

    /// 取走风格机体已采集的决策轨迹（需先用 `StyleAgent::with_trace()` 开启；
    /// 非风格机体或未开启 → 空 Vec）。
    pub fn take_style_traces(&mut self) -> Vec<StyleDecisionTrace> {
        match self {
            SelfPlayAgent::Style(a) => a.take_traces(),
            _ => Vec::new(),
        }
    }

    /// 风格 student 纯策略统计（非 Student 机体 → None）。
    pub fn student_policy_stats(&self) -> Option<StudentPolicyStats> {
        match self {
            SelfPlayAgent::Student(a) => Some(a.stats().clone()),
            _ => None,
        }
    }

    /// 同候选均匀 policy 对照统计（非 Uniform 机体 → None）。
    pub fn uniform_policy_stats(&self) -> Option<UniformPolicyStats> {
        match self {
            SelfPlayAgent::Uniform(a) => Some(a.stats().clone()),
            _ => None,
        }
    }

    /// ADR-487 Batch B：读取信念军师跨决策累计统计（非 belief 臂 → None）。
    pub fn belief_accumulator(
        &self,
    ) -> Option<&battle_ai::perception::belief::world_search::BeliefSearchAccumulator> {
        match self {
            SelfPlayAgent::Belief(a) => Some(a.accumulator()),
            _ => None,
        }
    }

    /// MCTS（[value] = None 即「纯 MCTS」基线;Some 即 MCTS+价值网）。
    /// [mode] 仅对带 [value] 的形态生效（LeafOnly=树叶估值 / HybridRollout=混合自举）。
    pub fn mcts(
        type_resolver: fn(&str, &[String]) -> f64,
        time_limit_ms: u64,
        max_rollout_turns: u32,
        value: Option<StateValueEvaluator>,
        mode: battle_ai::mcts_agent::ValueMode,
        seed: Option<u64>,
    ) -> Self {
        Self::mcts_with_opponent(
            type_resolver,
            time_limit_ms,
            max_rollout_turns,
            value,
            mode,
            seed,
            Box::new(RandomOpponentSampler),
        )
    }

    /// MCTS + 自定义对手动作采样器（ADR-093 五批：wiki 培养参考对手建模走此入口；
    /// 其余与 [Self::mcts] 完全同构——对弈闸可比性只差对手模型一项）。
    pub fn mcts_with_opponent(
        type_resolver: fn(&str, &[String]) -> f64,
        time_limit_ms: u64,
        max_rollout_turns: u32,
        value: Option<StateValueEvaluator>,
        mode: battle_ai::mcts_agent::ValueMode,
        seed: Option<u64>,
        opponent_sampler: Box<dyn battle_ai::opponent_sampler::OpponentSampler>,
    ) -> Self {
        let agent = MctsAgent::new(
            opponent_sampler,
            None,
            time_limit_ms,
            max_rollout_turns,
            type_resolver,
        );
        // 确定性种子（审计 P1-确定性）：种子态搜索按回合派生 RNG、迭代预算
        // 替代墙钟 ⇒ 对弈闸/stress 的 mcts 路径同 seed 可复现
        let agent = match seed {
            Some(s) => agent.with_seed(s),
            None => agent,
        };
        let agent = agent.with_value_mode(mode);
        let agent = match value {
            Some(v) => agent.with_value_evaluator(v),
            None => agent,
        };
        SelfPlayAgent::Mcts(agent)
    }

    /// rollout 特性盲（ADR-122 P3-3 A/B 对照组）：仅 Mcts 变体生效。
    pub fn with_trait_blind_rollouts(mut self) -> Self {
        if let SelfPlayAgent::Mcts(a) = &mut self {
            a.trait_blind_rollouts = true;
        }
        self
    }

    /// 挂载根层策略先验（ADR-242 方案 A）：仅 Mcts 变体生效（mcts_policy 臂）。
    /// 经 [MctsAgent::with_policy_prior] 语义等价（互斥断言在 MctsAgent 侧）。
    pub fn with_policy_prior(
        mut self,
        prior: battle_ai::mcts_agent::PolicyPrior,
    ) -> Self {
        if let SelfPlayAgent::Mcts(a) = &mut self {
            a.policy_prior = Some(prior);
        }
        self
    }

    /// 统一搜索入口（MCTS 内部熵源为 web-time,闸实验为统计口径;
    /// Rule 分支保持注入 RNG 的确定性）。
    pub fn search(
        &mut self,
        state: &BattleState,
        side_idx: usize,
        rng: &mut SimpleRng,
    ) -> Option<BattleAction> {
        match self {
            SelfPlayAgent::Rule(a) => a.search_with_rng(state, side_idx, rng),
            // 种子态 MCTS：RNG 由 agent 内部 seed+回合号派生（不消费局 RNG）
            SelfPlayAgent::Mcts(a) => a.search(state, side_idx),
            // Nash：RNG 由 agent 内部 seed+回合号派生（同 MCTS 口径）
            SelfPlayAgent::Nash(a) => a.search(state, side_idx),
            // 习惯型对手：确定性偏置（ε 内随机），RNG 同款内部派生
            SelfPlayAgent::Habitual(a) => a.search(state, side_idx),
            // 模板执行器：消费注入 RNG（夹具种子可复现）
            SelfPlayAgent::Template(a) => a.search(state, side_idx, rng),
            // 基准受测机体：内部种子态 MCTS（RNG 由 seed+回合派生），并累计模拟次数
            SelfPlayAgent::Probe(a) => a.search(state, side_idx),
            // 剧本 archetype：开局段模板执行器（消费注入 RNG），之后规则 AI 接管
            SelfPlayAgent::Archetype(a) => a.search(state, side_idx, rng),
            // 预设AI剧本执行器（ADR-466 D8）：喂事件 → eval_fail → 步内建议 → takeover 兜底
            SelfPlayAgent::Gamescript(a) => a.search(state, side_idx, rng),
            // 校准臂：种子态 MCTS + 记录根节点基线（RNG 同款内部派生）
            SelfPlayAgent::CalibMcts(a) => a.search(state, side_idx),
            // 人类行为克隆臂 v1：频率型行为先验（种子态内部派生）
            SelfPlayAgent::HumanClone(a) => a.search(state, side_idx),
            // 信念多世界军师（ADR-487 Batch B）：观测重建信念 → K 世界加权搜索
            SelfPlayAgent::Belief(a) => a.search(state, side_idx),
            // 风格策略（ADR-505 实验）：MCTS 根层 Q + 局面画像分项按风格选动作
            SelfPlayAgent::Style(a) => a.search(state, side_idx),
            // 风格 student 纯策略（ADR-505 行为闸）：policy 头合法槽位 argmax（无随机流）
            SelfPlayAgent::Student(a) => a.search(state, side_idx),
            // 同候选均匀 policy（ADR-505 行为闸对照）：消费注入 RNG
            SelfPlayAgent::Uniform(a) => a.search(state, side_idx, rng),
            // 整局 LLM harness 代理（A1 P-G2）：外部 worker 决策
            SelfPlayAgent::Harness(a) => a.search(state, side_idx),
        }
    }

    /// 强制换人（阵亡补位）选择：返回 `Some(slot)` 时 runner 采用该槽位；
    /// 返回 `None` 沿用历史默认「首个存活」。目前只有风格机体（且启用画像）会覆盖。
    pub fn choose_forced_switch(
        &mut self,
        state: &BattleState,
        side_idx: usize,
        alive_indices: &[usize],
        _rng: &mut SimpleRng,
    ) -> Option<usize> {
        self.choose_forced_switch_with_resume(state, side_idx, alive_indices, _rng, None)
    }

    /// 同 [`Self::choose_forced_switch`]，并携带被打断回合的原始动作对（暂停恢复语义）：
    /// 风格机体开启决策轨迹时用它补做候选 Q/基线搜索（选人不变）；其余机体忽略。
    pub fn choose_forced_switch_with_resume(
        &mut self,
        state: &BattleState,
        side_idx: usize,
        alive_indices: &[usize],
        _rng: &mut SimpleRng,
        resume: Option<&(BattleAction, BattleAction)>,
    ) -> Option<usize> {
        match self {
            SelfPlayAgent::Style(a) => {
                a.choose_forced_switch_with_resume(state, side_idx, alive_indices, resume)
            }
            SelfPlayAgent::Student(a) => a.choose_forced_switch(state, side_idx, alive_indices),
            SelfPlayAgent::Uniform(a) => {
                a.choose_forced_switch(state, side_idx, alive_indices, _rng)
            }
            SelfPlayAgent::Harness(a) => {
                a.choose_forced_switch_with_resume(state, side_idx, alive_indices, resume)
            }
            _ => None,
        }
    }

    /// 运行期改种子（对弈闸逐局派生独立可复现种子；Rule 分支无种子语义）。
    pub fn set_seed(&mut self, seed: u64) {
        match self {
            SelfPlayAgent::Mcts(a) => a.set_seed(Some(seed)),
            SelfPlayAgent::Nash(a) => a.set_seed(Some(seed)),
            SelfPlayAgent::Habitual(a) => a.set_seed(Some(seed)),
            SelfPlayAgent::Probe(a) => a.inner.set_seed(Some(seed)),
            SelfPlayAgent::CalibMcts(a) => a.set_seed(Some(seed)),
            SelfPlayAgent::HumanClone(a) => a.set_seed(Some(seed)),
            SelfPlayAgent::Belief(a) => a.set_seed(seed),
            SelfPlayAgent::Style(a) => a.set_seed(seed),
            SelfPlayAgent::Student(a) => a.set_seed(seed),
            SelfPlayAgent::Uniform(a) => a.set_seed(seed),
            SelfPlayAgent::Harness(a) => a.set_seed(seed),
            SelfPlayAgent::Rule(_)
            | SelfPlayAgent::Template(_)
            | SelfPlayAgent::Archetype(_)
            // 剧本执行器无种子语义（ takeover 规则 AI 也无；ADR-466 D8）
            | SelfPlayAgent::Gamescript(_) => {}
        }
    }

    /// 教师估值（搜索蒸馏软标签,ADR-059 V8/Expert Iteration）:
    /// 返回根节点回传均值(己方视角 [0,1]);Rule 体无估值能力返回 0.5。
    /// Nash 体 = 最近一次决策的博弈值（均衡期望胜率）。
    pub fn evaluate(&mut self, state: &BattleState, side_idx: usize) -> f64 {
        match self {
            SelfPlayAgent::Mcts(a) => a.search_with_value(state, side_idx).1,
            SelfPlayAgent::Nash(a) => a.last_game_value(),
            SelfPlayAgent::Probe(a) => a.inner.search_with_value(state, side_idx).1,
            // 习惯型对手/模板执行器/剧本 archetype/预设AI执行器/人类克隆臂无估值能力
            // （教师标签链不消费该臂）；校准臂的根值走自身记录，不重复调用搜索。
            SelfPlayAgent::Habitual(_)
            | SelfPlayAgent::Rule(_)
            | SelfPlayAgent::Template(_)
            | SelfPlayAgent::Archetype(_)
            | SelfPlayAgent::Gamescript(_)
            | SelfPlayAgent::CalibMcts(_)
            | SelfPlayAgent::HumanClone(_)
            | SelfPlayAgent::Belief(_)
            | SelfPlayAgent::Style(_)
            | SelfPlayAgent::Student(_)
            | SelfPlayAgent::Uniform(_)
            | SelfPlayAgent::Harness(_) => 0.5,
        }
    }
}

/// 单局结果（含本局 CSV 行——流式语义：调用方立即落盘丢弃）。
pub struct GameOutcome {
    /// 胜者侧（engine_error 局默认 0，对齐 Dart `winnerIdx: 0 // 异常时默认`）。
    pub winner_idx: usize,
    /// `lives_depleted` / `all_pets_fainted` / `max_turns` / `engine_error`。
    pub end_reason: String,
    pub total_turns: i32,
    pub rows: Vec<String>,
    pub error_message: Option<String>,
    /// 引擎战斗日志（诊断用：确定性问题的逐机制差分）。
    pub log: Vec<String>,
    /// 结构化事件流（败因归因数据源，ADR-060 M2；局末转移所有权，零拷贝）。
    pub events: Vec<BattleEvent>,
}

/// 默认属性克制解析器（Dart `defaultTypeResolver` 移植）：
/// 字符串 → `damage_core::ElementType` 查 `full_type_chart`，非法名容错 1.0。
pub fn default_type_resolver(attack_type: &str, defender_types: &[String]) -> f64 {
    use damage_core::type_chart::full_type_chart;
    use damage_core::ElementType;

    let Some(attack) = ElementType::from_name(attack_type) else {
        return 1.0;
    };
    let defenders: Vec<ElementType> = defender_types
        .iter()
        .filter_map(|t| ElementType::from_name(t))
        .collect();
    if defenders.is_empty() {
        return 1.0;
    }
    full_type_chart().multiplier_against(attack, &defenders)
}

/// 每局独立确定性种子（splitmix64 终混；ADR-058 AD-3 复现契约的基础）。
///
/// 末尾的 `| 1` 必须保留：`SimpleRng::from_seed` 自 2026-12-07 起逐位保留种子，这里显式
/// 取奇，是为了让**直接用它播种的路径**（组队采样、格子采集、纳什评估、教师标签等
/// `from_seed(mix_seed(..))`）与修复前是同一条随机流——它们产出的数据因此仍可按原种子
/// 复现。经 `MctsAgent::with_seed` 再派生的搜索流不在此列（派生值为偶数的已换流）。
/// 去掉 `| 1` 会让上面这些直接路径的偶数种子换流，而换来的只是哈希后最低位的信息，
/// 实际没有收益。
pub fn mix_seed(base: u32, game_index: u64) -> u32 {
    let mut z = (base as u64) ^ game_index.wrapping_mul(0x9E37_79B9_7F4A_7C15);
    z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    ((z ^ (z >> 31)) as u32) | 1
}

/// **对局专用**种子（与组队采样种子分离;黄金回放只需本种子即可
/// 逐字节复现对局,T2′/CORR-BATTLE-010）。
pub fn game_seed(base: u32, game_index: u64) -> u32 {
    mix_seed(base.wrapping_add(0x9E37), game_index)
}

/// 剧本化对局选项（ADR-068 P2 段二 v2 引擎接地规划）。
///
/// 缺省（Default）与历史行为逐字节一致：槽 0 首发、阵亡换人取首个存活。
#[derive(Default)]
pub struct ScriptedOpts<'a> {
    /// 我方首发槽位覆写（None = 槽 0）。
    pub lead0: Option<usize>,
    /// 我方阵亡强制换人的出场序（按序取下一个存活槽；耗尽回退首个存活）。
    /// 仅约束**强制换人**；我方规则 agent 的主动换人（克制/止损）保持不变。
    pub switch_order0: Option<&'a [usize]>,
    /// 剧本先验（ADR-068 β④ 消融）：仅用于**每回合推导** MCTS 根层换人
    /// 虚拟访问先验（软引导主动换人），不约束强制换人路径。
    pub prior_order0: Option<&'a [usize]>,
    /// 先验虚拟访问量（默认 32；β④ 消融消融档位之一）。
    pub prior_visits: u32,
    /// v2 语义（默认 false 保持 α 行为）：true = 先验仅在「我方阵亡强制换人
    /// 后」挂一次——剧本序是**阵亡出场序**，主动换人时机不该被引导
    /// （v1 每回合误挂实测 Δ=-0.0754）。
    pub prior_on_forced_switch_only: bool,
}

/// 运行单局自对弈（无异常保护，由 [run_game_guarded] 包裹）。
pub fn run_game(
    game_index: usize,
    team0: &SourcedSide,
    team1: &SourcedSide,
    global_skill_pool: &HashMap<String, BattleSkillSpec>,
    rng: &mut SimpleRng,
    rec: &mut TurnRecorder,
    agent0: &mut SelfPlayAgent,
    agent1: &mut SelfPlayAgent,
    teacher: Option<&mut SelfPlayAgent>,
) -> GameOutcome {
    run_game_opts(
        game_index, team0, team1, global_skill_pool, rng, rec, agent0, agent1, teacher,
        &ScriptedOpts::default(),
    )
}

/// 剧本化单局（[run_game] 的全参形态；缺省选项 = 历史行为）。
pub fn run_game_opts(
    game_index: usize,
    team0: &SourcedSide,
    team1: &SourcedSide,
    global_skill_pool: &HashMap<String, BattleSkillSpec>,
    rng: &mut SimpleRng,
    rec: &mut TurnRecorder,
    agent0: &mut SelfPlayAgent,
    agent1: &mut SelfPlayAgent,
    teacher: Option<&mut SelfPlayAgent>,
    opts: &ScriptedOpts<'_>,
) -> GameOutcome {
    run_game_inner(
        game_index, team0, team1, global_skill_pool, rng, rec, agent0, agent1, teacher, opts,
        None, false,
    )
}

/// 逐帧回放闸（RM 线 1a）：生成侧带轨迹的单局。
///
/// 与 [run_game] **同一条执行路径**（[run_game_inner]），只多一个轨迹收集器——
/// 因此轨迹记录不会改变对局本身；返回的 [crate::replay_gate::TracedGame] 含
/// 局初快照与逐引擎调用记录，供 [crate::replay_gate::replay_game] 精确重放。
pub fn run_game_traced(
    game_index: usize,
    team0: &SourcedSide,
    team1: &SourcedSide,
    global_skill_pool: &HashMap<String, BattleSkillSpec>,
    rng: &mut SimpleRng,
    rec: &mut TurnRecorder,
    agent0: &mut SelfPlayAgent,
    agent1: &mut SelfPlayAgent,
) -> (GameOutcome, crate::replay_gate::TracedGame) {
    run_game_traced_with_faint_mode(
        game_index,
        team0,
        team1,
        global_skill_pool,
        rng,
        rec,
        agent0,
        agent1,
        false,
    )
}

/// 逐帧回放闸 · 暂停阵亡模式（ADR-486）：与 [run_game_traced] 唯一差异 =
/// 引擎 `FaintHandler.auto_switch = false`——阵亡后按交互协议暂停并等待换人选择，
/// 从而产出真实的 `ForcedSwitch` 决策点。其余执行路径、轨迹记录与确定性与默认一致。
pub fn run_game_traced_paused_faints(
    game_index: usize,
    team0: &SourcedSide,
    team1: &SourcedSide,
    global_skill_pool: &HashMap<String, BattleSkillSpec>,
    rng: &mut SimpleRng,
    rec: &mut TurnRecorder,
    agent0: &mut SelfPlayAgent,
    agent1: &mut SelfPlayAgent,
) -> (GameOutcome, crate::replay_gate::TracedGame) {
    run_game_traced_with_faint_mode(
        game_index,
        team0,
        team1,
        global_skill_pool,
        rng,
        rec,
        agent0,
        agent1,
        true,
    )
}

/// 暂停阵亡模式引擎（`FaintHandler.auto_switch=false`，ADR-486）：阵亡后按交互
/// 协议暂停等待换人选择。供源对局生成与冻结剧本重放共用（构造单点，避免漂移）。
pub(crate) fn engine_with_paused_faints() -> BattleEngine {
    let handler = battle_core::engine::faint_handler::FaintHandler {
        ability_hooks: Box::new(battle_core::abilities::TraitAwareHooks::new(
            TraitRegistry::default_registry(),
        )),
        skill_effect_registry: battle_core::abilities::SkillEffectRegistry::default_registry(),
        auto_switch: false,
    };
    BattleEngine::new(None, Some(handler), default_type_resolver)
}

#[allow(clippy::too_many_arguments)]
fn run_game_traced_with_faint_mode(
    game_index: usize,
    team0: &SourcedSide,
    team1: &SourcedSide,
    global_skill_pool: &HashMap<String, BattleSkillSpec>,
    rng: &mut SimpleRng,
    rec: &mut TurnRecorder,
    agent0: &mut SelfPlayAgent,
    agent1: &mut SelfPlayAgent,
    paused_faints: bool,
) -> (GameOutcome, crate::replay_gate::TracedGame) {
    let mut sink = crate::replay_gate::TraceSink::default();
    let outcome = run_game_inner(
        game_index,
        team0,
        team1,
        global_skill_pool,
        rng,
        rec,
        agent0,
        agent1,
        None,
        &ScriptedOpts::default(),
        Some(&mut sink),
        paused_faints,
    );
    let snap = sink
        .snap
        .take()
        .expect("traced run must capture initial snapshot");
    let traced = crate::replay_gate::TracedGame {
        snap,
        teams: (team0.clone(), team1.clone()),
        global_pool: global_skill_pool.clone(),
        ops: sink.ops,
        winner_idx: outcome.winner_idx,
        end_reason: outcome.end_reason.clone(),
        total_turns: outcome.total_turns,
    };
    (outcome, traced)
}

/// [run_game_opts] 的内核（ADR-467 RM 线 1a：`trace = Some` 时逐引擎调用记录轨迹）。
#[allow(clippy::too_many_arguments)]
fn run_game_inner(
    game_index: usize,
    team0: &SourcedSide,
    team1: &SourcedSide,
    global_skill_pool: &HashMap<String, BattleSkillSpec>,
    rng: &mut SimpleRng,
    rec: &mut TurnRecorder,
    agent0: &mut SelfPlayAgent,
    agent1: &mut SelfPlayAgent,
    mut teacher: Option<&mut SelfPlayAgent>,
    opts: &ScriptedOpts<'_>,
    mut trace: Option<&mut crate::replay_gate::TraceSink>,
    paused_faints: bool,
) -> GameOutcome {
    let registry = TraitRegistry::default_registry();
    let snap = SnapBattle {
        my: team0.side.clone(),
        enemy: team1.side.clone(),
        random_pet_pool: Vec::new(),
        my_current_idx: opts.lead0.map(|v| v as i32),
        enemy_current_idx: None,
        home_side_idx: None,
        my_resonance_magic: None,
        enemy_resonance_magic: None,
        // 对局随机种子（2026-10-05 真随机改造）：自对弈走复现通道——从采样 rng
        // 派生（同 base seed 跨进程逐位一致，ADR-058 数据链保持；引擎实战局则为
        // 真实随机播种，两形态经 SnapBattle.rng_seed 统一）。
        rng_seed: Some(((rng.next_u32() as u64) << 32) | rng.next_u32() as u64),
    };
    let mut state = build_state_with_registry(&snap, &registry);
    if let Some(sink) = trace.as_deref_mut() {
        sink.snap = Some(snap.clone());
    }
    // 「夺目」技能池注入（Dart skill_pool_loader：base+stone 学习面，按 spec.id 键）
    for (side_idx, slot_pools) in [(0usize, &team0.slot_pools), (1usize, &team1.slot_pools)] {
        for (slot, pool) in slot_pools.iter().enumerate() {
            if let Some(pet) = state.sides[side_idx].pets.get(slot) {
                state.skill_pools.insert(pet.spec.id.clone(), pool.clone());
            }
        }
    }
    // 「巧变」全局技能池（全部技能按名索引；缺省时巧变安全降级）
    for (name, spec) in global_skill_pool {
        state.global_skill_pool.insert(name.clone(), spec.clone());
    }

    let engine = if paused_faints {
        engine_with_paused_faints()
    } else {
        BattleEngine::new(None, None, default_type_resolver)
    };
    // 我方剧本换人游标（跨回合持久；仅 switch_order0 = Some 时生效）
    let mut order0_cursor = 0usize;
    // β④ v2：我方强制换人（阵亡）信号——剧本先验仅在此信号后挂一次
    let mut forced_switch0 = false;

    loop {
        // 4a. 回合前准备（传动 + 复活 + 首回合入场）；true = 已分胜负或超回合
        if crate::replay_gate::traced_pre_action(&engine, &mut state, &mut trace) {
            break;
        }
        // 4a.1 preTurn 特性致死暂停：自动换人后重跑 executePreAction
        if handle_paused_switch_with_agents(
            &mut state,
            opts,
            &mut order0_cursor,
            &mut forced_switch0,
            agent0,
            agent1,
            rng,
            None,
        ) {
            continue;
        }

        // 4b.0 剧本先验（ADR-068 β④）：按出场序推导本回合推荐出场槽，挂 MCTS
        // 根层换人虚拟访问先验（软引导主动换人；不触碰强制换人路径与局 RNG）。
        // v2 语义修正：prior_on_forced_switch_only = true 时仅在「我方阵亡强制
        // 换人后」挂一次（剧本序的语义是阵亡出场序；v1 每回合误挂 = 怂恿 MCTS
        // 换下健康首发，实测 Δ=-0.0754）。
        if let Some(order) = opts.prior_order0 {
            let arm = if opts.prior_on_forced_switch_only {
                let pending = forced_switch0;
                forced_switch0 = false;
                pending
            } else {
                true
            };
            if arm {
                let my = &state.sides[0];
                let current = my.current_idx;
                let recommended = order.iter().copied().find(|&slot| {
                    slot < my.pets.len()
                        && slot != current
                        && !my.pets[slot].fainted
                        && !my.pets[slot].is_off_field
                });
                match recommended {
                    Some(slot) => {
                        let mut m = std::collections::HashMap::new();
                        m.insert(slot, opts.prior_visits);
                        agent0.set_root_switch_prior(Some(m));
                    }
                    None => agent0.set_root_switch_prior(None),
                }
            } else {
                agent0.set_root_switch_prior(None);
            }
        }

        // 4b. 双 AI 搜索（无合法动作兜底聚能，Dart `UseSkillAction(0)` 同位语义）
        // ADR-140：观测口径价值网的决策点信息集 = 本回合决策时已公开曝光的技能
        // （搜索期叶评估沿用同一快照；无新曝光假设——债）。
        let reveals = rec.revealed_snapshot();
        agent0.set_reveal(reveals);
        agent1.set_reveal(reveals);
        let mut cur0 = agent0
            .search(&state, 0, rng)
            .unwrap_or_else(|| fallback_action(&state, 0));
        let mut cur1 = agent1
            .search(&state, 1, rng)
            .unwrap_or_else(|| fallback_action(&state, 1));
        // 决策时刻快照（训练记录用；暂停恢复中的重选不回写）
        let (chosen0, chosen1) = (cur0.clone(), cur1.clone());
        // 观测口径（ADR-140）：本回合行动者槽位快照（换人/阵亡后 current_idx 会变；
        // MVP 以回合起始槽位归属施放，暂停重选换人后的归属登记债）。
        let acting_slot0 = state.sides[0].current_idx;
        let acting_slot1 = state.sides[1].current_idx;
        // P-c 真读源原料：双方互相观测对方本回合动作（执行前观测，语义 =「他选择了什么」；
        // 仅 `proto_observed` / 信念军师一类机体消费——其余机体该调用为空操作）。
        agent0.observe_opponent_action_with_state(&state, 1, &chosen1);
        agent1.observe_opponent_action_with_state(&state, 0, &chosen0);
        // ADR-487 Batch B：公开施放观测（技能名由运行时技能面解析；号位下标保留）。
        // 仅信念军师（Belief）消费，其余机体为空操作。
        for (actor_side, action, slot) in
            [(0usize, &chosen0, acting_slot0), (1usize, &chosen1, acting_slot1)]
        {
            if let BattleAction::UseSkill { skill_index, .. } = action {
                // 只有携带技能面原槽位（下标 0..携带面长，≤4）的施放才是携带槽观测：
                // 变形技（skill_morphs 等）不 pin 进携带槽；追加的聚能/授予技能不算携带槽。
                if let Some(face) =
                    battle_ai::perception::belief::world_sampler::observed_cast_face_index(
                        &state, actor_side, slot, *skill_index,
                    )
                {
                    if let Some(name) =
                        battle_core::engine::runtime_skills_for_side(&state, actor_side)
                            .get(*skill_index)
                            .map(|s| s.name.clone())
                    {
                        if actor_side == 0 {
                            agent1.observe_opponent_cast(slot, face, &name);
                        } else {
                            agent0.observe_opponent_cast(slot, face, &name);
                        }
                    }
                }
            }
        }

        // 4c. 执行回合
        let mut winner = crate::replay_gate::traced_execute_turn(
            &engine,
            &mut state,
            cur0.clone(),
            cur1.clone(),
            &mut trace,
        );

        // 4d. 暂停恢复循环（一回合内可多次暂停）
        while winner.is_none() {
            if state.winner.is_some() {
                winner = state.winner;
                break;
            }
            // 分支进化方向（时序最早）：自动选第一个方向
            if let Some(req) = state.pending_evolution_direction.as_mut() {
                if req.choice.is_none() {
                    req.choice = Some(0);
                    winner = crate::replay_gate::traced_execute_turn(
                        &engine,
                        &mut state,
                        cur0.clone(),
                        cur1.clone(),
                        &mut trace,
                    );
                    continue;
                }
            }
            // 技能重选（夺目等授予额外技能）：AI 重搜
            if state.needs_skill_reselection {
                cur0 = agent0
                    .search(&state, 0, rng)
                    .unwrap_or_else(|| fallback_action(&state, 0));
                cur1 = agent1
                    .search(&state, 1, rng)
                    .unwrap_or_else(|| fallback_action(&state, 1));
                winner = crate::replay_gate::traced_execute_turn(
                    &engine,
                    &mut state,
                    cur0.clone(),
                    cur1.clone(),
                    &mut trace,
                );
                continue;
            }
            // 强制换人（阵亡/脱离）
            let resume_pair = (cur0.clone(), cur1.clone());
            if handle_paused_switch_with_agents(
                &mut state,
                opts,
                &mut order0_cursor,
                &mut forced_switch0,
                agent0,
                agent1,
                rng,
                Some(&resume_pair),
            ) {
                winner = crate::replay_gate::traced_execute_turn(
                    &engine,
                    &mut state,
                    cur0.clone(),
                    cur1.clone(),
                    &mut trace,
                );
                continue;
            }
            // 无暂停：回合正常结束
            break;
        }

        // 7c. 回合完成即收集（无论是否分胜负）;专家迭代模式下以教师搜索均值
        // 作软标签(对记录时刻的双视角状态各评一次,ADR-059 V8 搜索蒸馏)
        let teacher_labels = teacher.as_deref_mut().map(|t| {
            let v0 = t.evaluate(&state, 0);
            let v1 = t.evaluate(&state, 1);
            [v0, v1]
        });
        // 观测口径：本回合实际施放（公开事件）先入曝光记录，再生成决策点特征
        // （下一决策点的信息集包含本回合已看见的技能）。
        for (side, action, acting_slot) in
            [(0usize, &cur0, acting_slot0), (1usize, &cur1, acting_slot1)]
        {
            if let BattleAction::UseSkill { skill_index, .. } = action {
                rec.mark_revealed(side, acting_slot, *skill_index);
            }
        }
        rec.record_turn(
            &state,
            game_index,
            state.turn,
            Some(&chosen0),
            Some(&chosen1),
            // CSV v2：实际执行动作（重选后 = cur0/cur1；无重选时与决策快照相同）
            Some(&cur0),
            Some(&cur1),
            teacher_labels,
        );

        if winner.is_some() {
            break;
        }
    }

    let winner_idx = state.winner.unwrap_or(0);
    let end_reason = determine_end_reason(&state).to_string();
    let total_turns = state.turn;
    let rows = rec.finish_game(game_index, winner_idx, &end_reason, &state);
    GameOutcome {
        winner_idx,
        end_reason,
        total_turns,
        rows,
        error_message: None,
        log: state.log.clone(),
        events: std::mem::take(&mut state.events),
    }
}

/// 单局异常隔离：引擎 panic → engine_error 局（整局样本丢弃、错误详情前 5 行）。
///
/// 对齐 Dart `SelfPlayRunner.run` 的 catch 语义（错误信号不入训练集，ADR-058 AD-3）。
pub fn run_game_guarded(
    game_index: usize,
    team0: &SourcedSide,
    team1: &SourcedSide,
    global_skill_pool: &HashMap<String, BattleSkillSpec>,
    rng: &mut SimpleRng,
    rec: &mut TurnRecorder,
    agent0: &mut SelfPlayAgent,
    agent1: &mut SelfPlayAgent,
    teacher: Option<&mut SelfPlayAgent>,
) -> GameOutcome {
    run_game_guarded_opts(
        game_index, team0, team1, global_skill_pool, rng, rec, agent0, agent1, teacher,
        &ScriptedOpts::default(),
    )
}

/// [run_game_guarded] 的剧本化形态（ADR-068 P2 段二 v2）。
#[allow(clippy::too_many_arguments)]
pub fn run_game_guarded_opts(
    game_index: usize,
    team0: &SourcedSide,
    team1: &SourcedSide,
    global_skill_pool: &HashMap<String, BattleSkillSpec>,
    rng: &mut SimpleRng,
    rec: &mut TurnRecorder,
    agent0: &mut SelfPlayAgent,
    agent1: &mut SelfPlayAgent,
    teacher: Option<&mut SelfPlayAgent>,
    opts: &ScriptedOpts<'_>,
) -> GameOutcome {
    run_game_guarded_opts_mode(
        game_index, team0, team1, global_skill_pool, rng, rec, agent0, agent1, teacher, opts,
        false,
    )
}

/// 同 [run_game_guarded_opts]，但启用「阵亡暂停」引擎（`FaintHandler.auto_switch=false`）：
/// 阵亡补位走 `SelfPlayAgent::choose_forced_switch`（风格机体可按画像选；其余回退首个存活）。
/// 缺省自动换人路径仍走 [run_game_guarded_opts]（行为不变）。
#[allow(clippy::too_many_arguments)]
pub fn run_game_guarded_opts_paused_faints(
    game_index: usize,
    team0: &SourcedSide,
    team1: &SourcedSide,
    global_skill_pool: &HashMap<String, BattleSkillSpec>,
    rng: &mut SimpleRng,
    rec: &mut TurnRecorder,
    agent0: &mut SelfPlayAgent,
    agent1: &mut SelfPlayAgent,
    teacher: Option<&mut SelfPlayAgent>,
    opts: &ScriptedOpts<'_>,
) -> GameOutcome {
    run_game_guarded_opts_mode(
        game_index, team0, team1, global_skill_pool, rng, rec, agent0, agent1, teacher, opts,
        true,
    )
}

/// [run_game_guarded_opts] 的轨迹形态（ADR-510 Q2 前置）：与缺省路径同一内核
/// `run_game_inner`（`trace = Some` 只记录、不参与任何决策），外加同款 panic guard。
/// 返回 (outcome, sink)：sink 由调用方提取逐回合动作后丢弃；panic 局 outcome 照常
/// 为 `engine_error`，sink 停留在 panic 前的最后状态（轨迹如实截断）。
#[allow(clippy::too_many_arguments)]
pub fn run_game_guarded_opts_sink(
    game_index: usize,
    team0: &SourcedSide,
    team1: &SourcedSide,
    global_skill_pool: &HashMap<String, BattleSkillSpec>,
    rng: &mut SimpleRng,
    rec: &mut TurnRecorder,
    agent0: &mut SelfPlayAgent,
    agent1: &mut SelfPlayAgent,
    teacher: Option<&mut SelfPlayAgent>,
    opts: &ScriptedOpts<'_>,
) -> (GameOutcome, crate::replay_gate::TraceSink) {
    let mut sink = crate::replay_gate::TraceSink::default();
    rec.set_game_source(format!("{}_{}", team0.source, team1.source));
    let outcome = match catch_unwind(AssertUnwindSafe(|| {
        run_game_inner(
            game_index,
            team0,
            team1,
            global_skill_pool,
            rng,
            rec,
            agent0,
            agent1,
            teacher,
            opts,
            Some(&mut sink),
            false,
        )
    })) {
        Ok(o) => o,
        Err(payload) => {
            rec.discard_pending();
            let msg = payload
                .downcast_ref::<&str>()
                .map(|s| (*s).to_string())
                .or_else(|| payload.downcast_ref::<String>().cloned())
                .unwrap_or_else(|| "unknown panic".to_string());
            let detail = msg.lines().take(5).collect::<Vec<_>>().join("\n");
            GameOutcome {
                winner_idx: 0,
                end_reason: "engine_error".to_string(),
                total_turns: 0,
                rows: Vec::new(),
                error_message: Some(detail),
                log: Vec::new(),
                events: Vec::new(),
            }
        }
    };
    (outcome, sink)
}

#[allow(clippy::too_many_arguments)]
fn run_game_guarded_opts_mode(
    game_index: usize,
    team0: &SourcedSide,
    team1: &SourcedSide,
    global_skill_pool: &HashMap<String, BattleSkillSpec>,
    rng: &mut SimpleRng,
    rec: &mut TurnRecorder,
    agent0: &mut SelfPlayAgent,
    agent1: &mut SelfPlayAgent,
    teacher: Option<&mut SelfPlayAgent>,
    opts: &ScriptedOpts<'_>,
    paused_faints: bool,
) -> GameOutcome {
    // CSV v3：逐局队伍来源（闸 2 用它判别退化局归属，见 recorder 注释）。
    rec.set_game_source(format!("{}_{}", team0.source, team1.source));
    match catch_unwind(AssertUnwindSafe(|| {
        run_game_inner(
            game_index,
            team0,
            team1,
            global_skill_pool,
            rng,
            rec,
            agent0,
            agent1,
            teacher,
            opts,
            None,
            paused_faints,
        )
    })) {
        Ok(o) => o,
        Err(payload) => {
            rec.discard_pending();
            let msg = payload
                .downcast_ref::<&str>()
                .map(|s| (*s).to_string())
                .or_else(|| payload.downcast_ref::<String>().cloned())
                .unwrap_or_else(|| "unknown panic".to_string());
            let detail = msg.lines().take(5).collect::<Vec<_>>().join("\n");
            GameOutcome {
                winner_idx: 0,
                end_reason: "engine_error".to_string(),
                total_turns: 0,
                rows: Vec::new(),
                error_message: Some(detail),
                log: Vec::new(),
                events: Vec::new(),
            }
        }
    }
}

/// 剧本化暂停换人：我方（side 0）按 [ScriptedOpts.switch_order0] 取下一个存活槽，
/// 敌方与缺省路径 = 首个存活（历史行为逐字节一致）。
pub fn paused_switch_restore(state: &mut BattleState) -> bool {
    let mut unused_forced0 = false;
    handle_paused_switch_opts(state, &ScriptedOpts::default(), &mut 0, &mut unused_forced0)
}
fn handle_paused_switch_opts(
    state: &mut BattleState,
    opts: &ScriptedOpts<'_>,
    cursor: &mut usize,
    forced_switch0: &mut bool,
) -> bool {
    let Some(req) = state.pending_switch.as_ref() else {
        return false;
    };
    if req.choice.is_some() {
        return false;
    }
    let side_idx = req.side_idx;
    let first_alive = req.alive_indices.first().copied();
    let scripted = if side_idx == 0 {
        opts.switch_order0.and_then(|order| {
            let alive = &req.alive_indices;
            while *cursor < order.len() {
                let slot = order[*cursor];
                *cursor += 1;
                if alive.contains(&slot) {
                    return Some(slot);
                }
            }
            None
        })
    } else {
        None
    };
    let fallback = state.sides.get(side_idx).map(|s| s.current_idx).unwrap_or(0);
    let choice = scripted.or(first_alive).unwrap_or(fallback);
    if let Some(req) = state.pending_switch.as_mut() {
        req.choice = Some(choice);
    }
    // β④ v2 修正：记录「我方发生了强制换人」——剧本先验只应在此信号后挂
    // （阵亡换人语义），主动换人时机不引导（v1 误挂导致 Δ=-0.0754 的根因）。
    if side_idx == 0 {
        *forced_switch0 = true;
    }
    true
}

/// 与 [`handle_paused_switch_opts`] 同语义，但允许 agent 覆盖强制换人槽位：
/// 剧本序（side 0 + `switch_order0`）优先 → `agent.choose_forced_switch` →
/// 历史默认「首个存活」。非风格机体 `choose_forced_switch` 返回 None，行为不变。
#[allow(clippy::too_many_arguments)]
fn handle_paused_switch_with_agents(
    state: &mut BattleState,
    opts: &ScriptedOpts<'_>,
    cursor: &mut usize,
    forced_switch0: &mut bool,
    agent0: &mut SelfPlayAgent,
    agent1: &mut SelfPlayAgent,
    rng: &mut SimpleRng,
    resume: Option<&(BattleAction, BattleAction)>,
) -> bool {
    let Some(req) = state.pending_switch.as_ref() else {
        return false;
    };
    if req.choice.is_some() {
        return false;
    }
    let side_idx = req.side_idx;
    let alive = req.alive_indices.clone();
    let scripted = if side_idx == 0 {
        opts.switch_order0.and_then(|order| {
            while *cursor < order.len() {
                let slot = order[*cursor];
                *cursor += 1;
                if alive.contains(&slot) {
                    return Some(slot);
                }
            }
            None
        })
    } else {
        None
    };
    let agent_choice = if scripted.is_none() && !alive.is_empty() {
        let chosen = if side_idx == 0 {
            agent0.choose_forced_switch_with_resume(state, side_idx, &alive, rng, resume)
        } else {
            agent1.choose_forced_switch_with_resume(state, side_idx, &alive, rng, resume)
        };
        chosen.filter(|slot| alive.contains(slot))
    } else {
        None
    };
    let fallback = state.sides.get(side_idx).map(|s| s.current_idx).unwrap_or(0);
    let choice = scripted
        .or(agent_choice)
        .or_else(|| alive.first().copied())
        .unwrap_or(fallback);
    if let Some(req) = state.pending_switch.as_mut() {
        req.choice = Some(choice);
    }
    if side_idx == 0 {
        *forced_switch0 = true;
    }
    true
}

/// 无合法动作兜底：使用「聚能」（runtime_skills 索引空间内按名查找）。
fn fallback_action(state: &BattleState, side_idx: usize) -> BattleAction {
    let idx = state
        .sides
        .get(side_idx)
        .and_then(|s| s.pets.get(s.current_idx))
        .and_then(|pet| {
            pet.runtime_skills()
                .iter()
                .position(|s| s.name == "聚能")
        })
        .unwrap_or(0);
    BattleAction::UseSkill {
        skill_index: idx,
        use_resonance: false,
        skill_choice: None,
    }
}

/// 结束原因判定（Dart `_determineEndReason`）：超回合 > 败方生命格归零 > 全队阵亡。
///
/// 超回合口径 = 规则上限 [`battle_core::models::match_format::RULE_MAX_TURNS`]（100，
/// 2026-12-23 新赛季：排位 40 / 好友 100；自对弈没有「游戏内模式」概念，
/// 取未知模式的安全上界 = 100），不是引擎死锁兜底 200——否则自对弈会产生规则外局面
/// 并污染 teacher 标签。
fn determine_end_reason(state: &BattleState) -> &'static str {
    if state.turn > battle_core::models::match_format::RULE_MAX_TURNS {
        return "max_turns";
    }
    let winner_idx = state.winner.unwrap_or(0);
    let loser_idx = if winner_idx == 0 { 1 } else { 0 };
    match state.sides.get(loser_idx) {
        Some(loser) if loser.lives <= 0 => "lives_depleted",
        _ => "all_pets_fainted",
    }
}

// ───────────────────────────────────────────────────────────────
// 对弈 agent 计划（原 main.rs 下沉：压力测试模式复用同一构建路径，L2-011）
// ───────────────────────────────────────────────────────────────

/// agent 类型（CLI `--agent0/--agent1`）。
#[derive(Clone, Copy, PartialEq)]
pub enum AgentKind {
    Rule,
    Mcts,
    MctsValue,
    /// MCTS + policy 头根层先验（ADR-242 方案 A：policy 头 logits → 裁剪候选内
    /// softmax → 根层虚拟访问；与 mcts 基线只差「根层先验」一项，对弈闸可比）。
    MctsPolicy,
    /// MCTS + wiki 培养参考对手建模（ADR-093 五批：对手动作按携带率加权采样）。
    MctsPrior,
    /// MCTS · rollout 特性盲（ADR-122 P3-3 A/B 对照组：EmptyAbilityHooks 模拟，
    /// 与 mcts 基线只差「特性是否进仿真」一项，用于量化特性建模强度贡献）。
    MctsBlind,
    /// 对手原型层 ·「激进」（规划_对手原型层 §2：安全底 + **有界偏移**，常开大预算；
    /// 读模型 = 朴素软最优响应，见 `battle_ai::offset_policy`）。
    ProtoAggressive,
    /// 对手原型层 ·「均衡」（小预算、确认有读收益才偏移）。
    ProtoBalanced,
    /// 干净对照臂（原型层报告 §2-3）：**纳什语义 + 仅关前置启发式**——用于分离
    /// 「关启发式的强度损耗」与「偏移本身的贡献」（原型臂 = 该臂 + 偏移）。
    NashNoHeuristic,
    /// 习惯型对手（原型层 P-c）：90% 打第一个技能类动作、10% 随机——**有习惯可读**的构造对手。
    Habitual,
    /// 原型层 · oracle 读臂（P-c 实验）：激进偏移 + **oracle 习惯读**（P̂ 完美已知 = 上界实验）。
    ProtoOracle,
    /// 原型层 · 局内观测频率读臂（P-c **真读源**）：激进偏移 + 按已观测动作频率构造 P̂。
    ProtoObserved,
    /// 原型层 · **分解控制臂**：激进偏移 + **全先验（均匀 P̂ = 不读）**——与 `proto_observed`
    /// 只差"是否用观测"，二者之差 = **读的净贡献**（分离"确定性 argmax vs 均衡混合"的选择规则效应）。
    ProtoUniform,
    /// 纳什混合玩家 · rollout 格子估值（ADR-087 对弈闸受审方）。
    NashRollout,
    /// 纳什混合玩家 · 价值网格子估值（需 --value-net；ADR-087）。
    NashValue,
}

impl AgentKind {
    pub fn label(self) -> &'static str {
        match self {
            AgentKind::Rule => "rule",
            AgentKind::Mcts => "mcts",
            AgentKind::MctsValue => "mcts_value",
            AgentKind::MctsPolicy => "mcts_policy",
            AgentKind::MctsPrior => "mcts_prior",
            AgentKind::MctsBlind => "mcts_blind",
            AgentKind::NashRollout => "nash_rollout",
            AgentKind::NashValue => "nash_value",
            AgentKind::ProtoAggressive => "proto_aggressive",
            AgentKind::ProtoBalanced => "proto_balanced",
            AgentKind::NashNoHeuristic => "nash_noheuristic",
            AgentKind::Habitual => "habitual",
            AgentKind::ProtoOracle => "proto_oracle",
            AgentKind::ProtoObserved => "proto_observed",
            AgentKind::ProtoUniform => "proto_uniform",
        }
    }
}

pub fn parse_agent_kind(s: &str) -> Result<AgentKind, String> {
    Ok(match s {
        "rule" => AgentKind::Rule,
        "mcts" => AgentKind::Mcts,
        "mcts_value" => AgentKind::MctsValue,
        "mcts_policy" => AgentKind::MctsPolicy,
        "mcts_prior" => AgentKind::MctsPrior,
        "mcts_blind" => AgentKind::MctsBlind,
        "nash_rollout" => AgentKind::NashRollout,
        "nash_value" => AgentKind::NashValue,
        "proto_aggressive" => AgentKind::ProtoAggressive,
        "proto_balanced" => AgentKind::ProtoBalanced,
        "nash_noheuristic" => AgentKind::NashNoHeuristic,
        "habitual" => AgentKind::Habitual,
        "proto_oracle" => AgentKind::ProtoOracle,
        "proto_observed" => AgentKind::ProtoObserved,
        "proto_uniform" => AgentKind::ProtoUniform,
        other => return Err(format!(
            "未知 agent 类型: {other}（rule|mcts|mcts_value|mcts_policy|mcts_prior|mcts_blind|nash_rollout|nash_value|proto_aggressive|proto_balanced|nash_noheuristic|habitual|proto_oracle|proto_observed|proto_uniform）"
        )),
    })
}

/// 对局 agent 配置（自对弈批处理与压力测试共用）。
pub struct GatePlan {
    pub kind0: AgentKind,
    pub kind1: AgentKind,
    pub mcts_time_ms: u64,
    pub mcts_rollout_turns: u32,
    pub rollout_turns1: Option<u32>,
    pub value_mode: battle_ai::mcts_agent::ValueMode,
    pub value_net: Option<String>,
    /// ADR-224 跨分片共享批量推理网关：None（缺省）= 逐 agent 独立 tract
    /// 客户端（与既有基线行为一致）；Some = 全进程分片共享一个
    /// [`battle_ai::value_network::BatchGateway`]（GPU-ready 架构位）。
    /// ⚠️ 启用 = 新数值基线（批前向与逐条前向存在浮点微差），对弈闸/
    /// 指纹门禁批须按纪律重跑（ADR-224 §指纹纪律）。
    pub value_net_gateway: Option<ValueNetGatewayPlan>,
    /// 价值网后端（ADR-224 P1）：tract（缺省，既有行为）/ ort-cuda / ort-cpu。
    /// ort 后端数值与 tract 在浮点容差内一致（对拍测试），但非逐字节同
    /// ⇒ **非 tract 后端同样 = 新数值基线**，门禁批须重跑。
    pub value_net_backend: ValueNetBackend,
    pub expert_labels: bool,
    pub teacher_time_ms: u64,
    pub dump_logs: Option<String>,
    /// 纳什玩家 rollout 格子每格 rollout 数（ADR-087；nash_rollout 形态用）。
    pub nash_rollouts_per_cell: u32,
    /// 价值网特征口径（ADR-140 口径守卫）：与模型卡 `features_mode` 一致，
    /// 由 main 解析并校验后注入；观测口径下叶评估使用回合曝光快照。
    pub value_net_features_mode: battle_ai::value_network::ValueNetFeatureMode,
    /// ADR-242 方案 A · policy 头根层先验：单文件 ONNX（trunk+policy_head 61 槽
    /// logits）。None = 未启用（历史行为逐字节一致）。
    pub policy_net: Option<String>,
    /// PUCT 先验权重 w（ADR-511 S0：先验概率进根层选择公式，不写 visits/reward；
    /// 对应 AlphaZero c_puct）。
    pub policy_prior_weight: f64,
    /// 候选掩码复现配方（= teacher 批 ActionPruner；main 已对 sidecar `teacher_prune`
    /// 做等值断言——掩码即训练分布，静默改参 = 静默换分布，L1-019 / ADR-242 §4.4）。
    pub policy_prune_max_actions: usize,
    pub policy_prune_gather_threshold: f64,
}

/// ADR-224 批量网关参数（CLI → GatePlan 的可序列化形态）。
#[derive(Debug, Clone, Copy)]
pub struct ValueNetGatewayPlan {
    /// 单次前向最大条数。
    pub max_batch: usize,
    /// 聚合微窗（µs）；0 = 纯负载驱动聚合（零延迟代价，推荐起步值）。
    pub gather_window_us: u64,
}

/// 价值网推理后端选择（ADR-224 P1 · CUDA 正解路线）。
///
/// - `Tract`（缺省）：纯 Rust CPU，既有基线行为；
/// - `OrtCuda`：ONNX Runtime CUDA EP——运行时按 `ORT_DYLIB_PATH` 载入 GPU 版
///   onnxruntime.dll，CUDA/cuDNN DLL 须在 PATH（50 系须 CUDA 12.8+ 栈）；
/// - `OrtCpu`：同一 ort dylib 的 CPU EP（同机对照组，量化 GPU 增益）。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum ValueNetBackend {
    #[default]
    Tract,
    OrtCuda,
    OrtCpu,
}

/// 按 plan 构建(boxed)价值网客户端（tract / ort-cuda / ort-cpu 单点分派，
/// ADR-224 P1）。
///
/// 平台隔离（L1-016 / L1-012）：ort 后端只在**原生**目标可用——ort crate 在 wasm32
/// 上是浏览器 API 子集（无 commit_from_file / run）。本模块被 wasm 侧经 `kill_graph`
/// 间接编译，故此处用 cfg 隔离而不是让整个 crate 依赖 wasm 无法编译的 ort 符号。
fn plan_value_client(plan: &GatePlan) -> Box<dyn battle_ai::value_network::ValueNetClient + Send + Sync> {
    #[cfg(not(target_arch = "wasm32"))]
    use battle_ai::value_network::{OrtValueNetClient, TractValueNetClient, ValueNetClient};
    #[cfg(target_arch = "wasm32")]
    use battle_ai::value_network::{TractValueNetClient, ValueNetClient};

    let path = plan.value_net.as_deref().expect("价值网路径缺失");
    let dim = battle_core::state_encoder::StateEncoder::K_TOTAL_DIMENSION;
    match plan.value_net_backend {
        ValueNetBackend::Tract => Box::new(
            TractValueNetClient::load_checked(path, dim)
                .unwrap_or_else(|e| panic!("价值网模型加载失败(tract): {e}")),
        ),
        #[cfg(not(target_arch = "wasm32"))]
        ValueNetBackend::OrtCuda | ValueNetBackend::OrtCpu => {
            let cuda = plan.value_net_backend == ValueNetBackend::OrtCuda;
            Box::new(
                OrtValueNetClient::load_checked(path, dim, cuda)
                    .unwrap_or_else(|e| panic!("价值网模型加载失败(ort cuda={cuda}): {e}")),
            )
        }
        #[cfg(target_arch = "wasm32")]
        ValueNetBackend::OrtCuda | ValueNetBackend::OrtCpu => {
            panic!("ort 后端在 wasm32 不可用（训练侧专用；桌面/浏览器走 tract）")
        }
    }
}

/// 按 [GatePlan] 构建价值评估器：
/// - 网关关闭（缺省）：逐 agent 独立客户端（既有基线行为，逐字节一致）；
/// - 网关开启：全进程共享一个 [`battle_ai::value_network::BatchGateway`]
///   （ADR-224；所有分片/agent 的叶评估经同一聚合线程成批前向）。
fn plan_value_evaluator(
    plan: &GatePlan,
    provider: Option<std::sync::Arc<battle_core::state_encoder::EmbeddingProvider>>,
) -> battle_ai::value_network::StateValueEvaluator {
    match plan.value_net_gateway {
        None => {
            // 调用方已对 plan.value_net 做 expect 校验（分支内显式报错文案）
            battle_ai::value_network::StateValueEvaluator::new(plan_value_client(plan), provider)
                .with_features_mode(plan.value_net_features_mode)
        }
        Some(gw) => shared_gateway_evaluator(plan, gw, provider),
    }
}

/// 进程级共享网关评估器：首个请求按 plan 构建一次，之后所有分片 Clone 共享
/// （[`StateValueEvaluator`] 内部 Arc，叶评估线程安全）。
/// ⚠️ provider 以首次调用为准——self-play 进程内 provider 由 main 一次加载、
/// 全程不变；跨进程不共享（本静态仅 CLI 批处理形态使用，battle-ai 库面零全局态）。
static SHARED_GATEWAY_EVALUATOR: std::sync::OnceLock<
    Option<battle_ai::value_network::StateValueEvaluator>,
> = std::sync::OnceLock::new();

fn shared_gateway_evaluator(
    plan: &GatePlan,
    gw: ValueNetGatewayPlan,
    provider: Option<std::sync::Arc<battle_core::state_encoder::EmbeddingProvider>>,
) -> battle_ai::value_network::StateValueEvaluator {
    use battle_ai::value_network::{BatchGateway, BatchGatewayConfig, StateValueEvaluator};

    SHARED_GATEWAY_EVALUATOR
        .get_or_init(|| {
            let gateway = BatchGateway::new(
                std::sync::Arc::from(plan_value_client(plan)),
                BatchGatewayConfig {
                    max_batch: gw.max_batch,
                    gather_window: std::time::Duration::from_micros(gw.gather_window_us),
                },
            );
            Some(
                StateValueEvaluator::new(Box::new(gateway), provider)
                    .with_features_mode(plan.value_net_features_mode),
            )
        })
        .clone()
        .expect("网关评估器初始化失败（--value-net 路径不可用）")
}

/// 按计划构建单侧 agent（MCTS 含非 Send 的 Box<dyn OpponentSampler>，须线程内构造）。
pub fn build_agent(
    kind: AgentKind,
    plan: &GatePlan,
    rollout_turns: u32,
    provider: Option<std::sync::Arc<battle_core::state_encoder::EmbeddingProvider>>,
) -> SelfPlayAgent {
    match kind {
        AgentKind::Rule => SelfPlayAgent::rule(default_type_resolver),
        AgentKind::NashRollout | AgentKind::NashValue => {
            let value = if kind == AgentKind::NashValue {
                plan.value_net
                    .as_deref()
                    .expect("nash_value 需要 --value-net");
                Some(plan_value_evaluator(plan, provider))
            } else {
                None
            };
            let valuation = if kind == AgentKind::NashValue {
                battle_ai::payoff_matrix::CellValuation::ValueNet
            } else {
                battle_ai::payoff_matrix::CellValuation::Rollout {
                    rollouts_per_cell: plan.nash_rollouts_per_cell,
                }
            };
            // 前置启发式/裁剪与 mcts 基线同款（闸可比性：短路差异不混入对比）。
            SelfPlayAgent::nash(valuation, rollout_turns, value)
        }
        // 习惯型对手（P-c 实验件）：有习惯可读的构造对手（90% 第一个技能类动作 / 10% 随机）。
        AgentKind::Habitual => SelfPlayAgent::Habitual(
            battle_ai::habitual_agent::HabitualAgent::new(0.1, None),
        ),
        // P-c：oracle 读臂——激进偏移 + 把 P̂ 压在对手习惯列上（上界实验）。
        AgentKind::ProtoOracle => SelfPlayAgent::nash(
            battle_ai::payoff_matrix::CellValuation::Rollout {
                rollouts_per_cell: plan.nash_rollouts_per_cell,
            },
            rollout_turns,
            None,
        )
        .with_offset(
            battle_ai::offset_policy::OffsetPolicy::aggressive(1.0)
                .with_reading(battle_ai::offset_policy::ReadingSource::OracleHabitual { mass: 0.9 }),
        )
        .without_frontier_heuristics(),
        // P-c 真读源臂：激进偏移 + **局内观测频率读**（先验混合 0.2——样本少回退均匀，不猜）。
        AgentKind::ProtoObserved => SelfPlayAgent::nash(
            battle_ai::payoff_matrix::CellValuation::Rollout {
                rollouts_per_cell: plan.nash_rollouts_per_cell,
            },
            rollout_turns,
            None,
        )
        .with_offset(
            battle_ai::offset_policy::OffsetPolicy::aggressive(1.0).with_reading(
                battle_ai::offset_policy::ReadingSource::ObservedFrequencies { prior_mix: 0.2 },
            ),
        )
        .without_frontier_heuristics(),
        // 分解控制臂：与 proto_observed 只差"是否用观测"（prior_mix=1.0 ⇒ P̂ 恒均匀 = 不读），
        // 二者之差即为**读的净贡献**（另一项 = 确定性 argmax vs 均衡混合的选择规则效应）。
        AgentKind::ProtoUniform => SelfPlayAgent::nash(
            battle_ai::payoff_matrix::CellValuation::Rollout {
                rollouts_per_cell: plan.nash_rollouts_per_cell,
            },
            rollout_turns,
            None,
        )
        .with_offset(
            battle_ai::offset_policy::OffsetPolicy::aggressive(1.0).with_reading(
                battle_ai::offset_policy::ReadingSource::ObservedFrequencies { prior_mix: 1.0 },
            ),
        )
        .without_frontier_heuristics(),
        // 干净对照臂（原型层报告 §2-3）：纳什语义 + 仅关前置启发式——原型臂 = 该臂 + 偏移，
        // 二者之差即「偏移本身的贡献」（关启发式的损耗由该臂自身承担）。
        AgentKind::NashNoHeuristic => SelfPlayAgent::nash(
            battle_ai::payoff_matrix::CellValuation::Rollout {
                rollouts_per_cell: plan.nash_rollouts_per_cell,
            },
            rollout_turns,
            None,
        )
        .without_frontier_heuristics(),
        // 对手原型层（规划_对手原型层 §2）：安全底 + 有界偏移——复用 Nash 机体的矩阵机械，
        // 仅决策换偏移规则；**保守原型 = 既有 mcts/nash 本体**（不另立，白送）。
        AgentKind::ProtoAggressive | AgentKind::ProtoBalanced => {
            let policy = if kind == AgentKind::ProtoAggressive {
                battle_ai::offset_policy::OffsetPolicy::aggressive(1.0)
            } else {
                battle_ai::offset_policy::OffsetPolicy::balanced(1.0)
            };
            SelfPlayAgent::nash(
                battle_ai::payoff_matrix::CellValuation::Rollout {
                    rollouts_per_cell: plan.nash_rollouts_per_cell,
                },
                rollout_turns,
                None,
            )
            .with_offset(policy)
            .without_frontier_heuristics()
        }
        // ADR-093 五批：wiki 培养参考对手建模（对手动作按携带率加权；价值网不混入，
        // 与 mcts 基线只差对手模型一项，保证对弈闸可比）。
        AgentKind::MctsPrior => SelfPlayAgent::mcts_with_opponent(
            default_type_resolver,
            plan.mcts_time_ms,
            rollout_turns,
            None,
            plan.value_mode,
            None,
            Box::new(
                // ADR-141：优先当前热更新先验包；未安装时回退内嵌 wiki。
                battle_ai::opponent_sampler::WikiPriorOpponentSampler::cached()
                    .expect("先验表缺失/解析失败（内嵌 wiki 与热更新包都不可用）"),
            ),
        ),
        // ADR-242 方案 A：mcts + policy 头根层先验——与 mcts 基线只差
        // 「根层虚拟访问先验」一项（单变量，对弈闸可比）；先验注入在计时窗口外
        // （MctsAgent::search 内），搜索预算两臂等价。
        AgentKind::MctsPolicy => {
            let a = SelfPlayAgent::mcts(
                default_type_resolver,
                plan.mcts_time_ms,
                rollout_turns,
                None,
                plan.value_mode,
                None,
            );
            let path = plan
                .policy_net
                .as_deref()
                .expect("mcts_policy 需要 --policy-net（main 已前置校验）");
            let dim = battle_core::state_encoder::StateEncoder::K_TOTAL_DIMENSION;
            let slots = battle_core::models::battle_action::ACTION_SLOT_COUNT as usize;
            let client = battle_ai::value_network::TractPolicyNetClient::load_checked(path, dim, slots)
                .unwrap_or_else(|e| panic!("policy 网模型加载失败(tract): {e}"));
            a.with_policy_prior(battle_ai::mcts_agent::PolicyPrior::new(
                std::sync::Arc::new(client),
                battle_ai::action_pruner::ActionPruner::new(
                    plan.policy_prune_max_actions,
                    plan.policy_prune_gather_threshold,
                ),
                plan.policy_prior_weight,
            ))
        }
        // ADR-122 P3-3 A/B 对照组：rollout 特性盲（与 mcts 基线只差
        // 「特性是否进仿真」一项，对弈闸可比）。
        AgentKind::MctsBlind => {
            let a = SelfPlayAgent::mcts(
                default_type_resolver,
                plan.mcts_time_ms,
                rollout_turns,
                None,
                plan.value_mode,
                None,
            );
            a.with_trait_blind_rollouts()
        }
        k => {
            let value = if k == AgentKind::MctsValue {
                plan.value_net
                    .as_deref()
                    .expect("mcts_value 需要 --value-net");
                Some(plan_value_evaluator(plan, provider))
            } else {
                None
            };
            SelfPlayAgent::mcts(
                default_type_resolver,
                plan.mcts_time_ms,
                rollout_turns,
                value,
                plan.value_mode,
                None,
            )
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::recorder::FEATURE_DIM;
    use crate::db::test_support::test_db;
    use crate::db::{Db, GameData};
    use crate::sampler::{TeamSampler, TeamSource};

    fn fixture() -> (GameData, TeamSampler) {
        let db: Db = test_db();
        let data = GameData::load(&db).unwrap();
        let sampler = TeamSampler {
            cache: vec![],
            team_size: 3,
            skills_per_pet: 4,
            prior: None,
        };
        (data, sampler)
    }

    #[test]
    fn full_game_runs_and_labels_backfilled() {
        let (data, sampler) = fixture();
        let mut rng = SimpleRng::from_seed(11);
        let t0 = sampler.sample_random_team(&data, &mut rng).unwrap();
        let t1 = sampler.sample_random_team(&data, &mut rng).unwrap();
        let mut rec = TurnRecorder::new();
        let out = run_game_guarded(
            0,
            &t0,
            &t1,
            &data.global_skill_pool,
            &mut rng,
            &mut rec,
            &mut SelfPlayAgent::rule(default_type_resolver),
            &mut SelfPlayAgent::rule(default_type_resolver),
            None,
        );
        assert!(out.error_message.is_none(), "panic: {:?}", out.error_message);
        // 测试库技能能耗 20 vs 初始能量 10 → 对局常打满规则上限（50，ADR-298 D1）截断；
        // 三种合法结束原因均接受（截断分支即规则上限验收项的真实覆盖）
        assert!(
            ["all_pets_fainted", "lives_depleted", "max_turns"].contains(&out.end_reason.as_str()),
            "意外结束原因: {}",
            out.end_reason
        );
        if out.total_turns > battle_core::models::match_format::RULE_MAX_TURNS {
            assert_eq!(out.end_reason, "max_turns");
        }
        // 双视角：行数 = 2 × 记录回合数；标签已回填且落在 [0,1]
        assert!(!out.rows.is_empty());
        assert_eq!(out.rows.len() % 2, 0);
        for row in &out.rows {
            assert_eq!(row.split(',').count(), CSV_META_COLUMNS + FEATURE_DIM);
            let label: f64 = row.split(',').nth(5).unwrap().parse().unwrap();
            assert!((0.0..=1.0).contains(&label), "标签越界: {}", label);
        }
    }

    /// MCTS 吞吐探针：种子态迭代预算系数（`time_limit_ms × 系数`）的实测校准依据。
    ///
    /// 计时类不参与常规回归（CI 抖动误报），`#[ignore]` 按需运行：
    /// `cargo test -p self-play --release mcts_throughput_probe -- --ignored --nocapture`
    ///
    /// 口径说明：种子态预算必须是**固定迭代数**（跨机可复现的前提），本探针只回答
    /// 「参考机上 time_limit_ms 毫秒内典型能跑多少迭代」，据此设定系数使种子态
    /// 计算量与墙钟模式相当。
    #[test]
    #[ignore = "计时探针：按需运行校准种子态迭代预算系数"]
    fn mcts_throughput_probe() {
        let (data, sampler) = fixture();
        let mut rng = SimpleRng::from_seed(11);
        let t0 = sampler.sample_random_team(&data, &mut rng).unwrap();
        let t1 = sampler.sample_random_team(&data, &mut rng).unwrap();
        let registry = TraitRegistry::default_registry();
        let snap = SnapBattle {
            my: t0.side.clone(),
            enemy: t1.side.clone(),
            random_pet_pool: Vec::new(),
            my_current_idx: None,
            enemy_current_idx: None,
            home_side_idx: None,
            my_resonance_magic: None,
            enemy_resonance_magic: None,
            // rng_seed 字段补齐（2026-10-05 真随机改造遗漏本夹具；确定性种子保测试可复现）
            rng_seed: Some(42),
        };
        let mut state = build_state_with_registry(&snap, &registry);
        for (side_idx, slot_pools) in [(0usize, &t0.slot_pools), (1usize, &t1.slot_pools)] {
            for (slot, pool) in slot_pools.iter().enumerate() {
                if let Some(pet) = state.sides[side_idx].pets.get(slot) {
                    state.skill_pools.insert(pet.spec.id.clone(), pool.clone());
                }
            }
        }
        for (name, spec) in &data.global_skill_pool {
            state.global_skill_pool.insert(name.clone(), spec.clone());
        }

        const TIME_LIMIT_MS: u64 = 200;
        const ROUNDS: u32 = 8;
        let mut agent = MctsAgent::new(
            Box::new(RandomOpponentSampler),
            None,
            TIME_LIMIT_MS,
            20,
            default_type_resolver,
        );
        let engine = BattleEngine::new(None, None, default_type_resolver);

        // 只统计**真正受 deadline 支配**的搜索：启发式（击杀优先/紧急换人）会
        // 提前 return 且不改 last_simulation_count（探针曾误把旧值累加，得出
        // “中局 57 迭代/ms”的假象）。
        let measure = |agent: &mut MctsAgent, state: &BattleState| -> (f64, u32) {
            let mut total_iters: u64 = 0;
            let mut total_ms: u128 = 0;
            let mut full_rounds: u32 = 0;
            for _ in 0..ROUNDS {
                let before = agent.last_simulation_count.get();
                let t = std::time::Instant::now();
                let _ = agent.search(state, 0);
                let elapsed = t.elapsed().as_millis();
                if elapsed * 2 < u128::from(TIME_LIMIT_MS)
                    && agent.last_simulation_count.get() == before
                {
                    continue; // 启发式短路：非 deadline 支配，跳过
                }
                total_ms += u128::from(elapsed.max(1));
                total_iters += u64::from(agent.last_simulation_count.get());
                full_rounds += 1;
            }
            if full_rounds == 0 {
                return (0.0, 0);
            }
            (total_iters as f64 / total_ms as f64, full_rounds)
        };

        // 阶段一：初始局面（3v3 满员，rollout 最长 ⇒ 吞吐下界，校准取此值最保守）
        let opening = measure(&mut agent, &state);
        // 阶段二：中局（规则代理推进 6 回合；多为启发式短路，仅作参考）
        let mut mid = state.clone();
        let mut rule = SelfPlayAgent::rule(default_type_resolver);
        let mut rng = SimpleRng::from_seed(99);
        for _ in 0..6 {
            if engine.execute_pre_action(&mut mid) {
                break;
            }
            let a0 = rule.search(&mid, 0, &mut rng).unwrap_or_else(|| fallback_action(&mid, 0));
            let a1 = rule.search(&mid, 1, &mut rng).unwrap_or_else(|| fallback_action(&mid, 1));
            if engine.execute_turn(&mut mid, a0, a1).is_some() {
                break;
            }
        }
        let midgame = measure(&mut agent, &mid);

        println!(
            "[probe] 开局吞吐 {:.2} 迭代/毫秒（{} 轮受 deadline 支配）",
            opening.0, opening.1
        );
        println!(
            "[probe] 中局吞吐 {:.2} 迭代/毫秒（{} 轮受 deadline 支配；其余为启发式短路）",
            midgame.0, midgame.1
        );
        println!(
            "[probe] 建议 seeded_iteration_budget 系数（取开局下界，保守）≈ {:.2}",
            opening.0
        );
        assert!(opening.0 > 0.0, "开局探针应至少有受 deadline 支配的轮次");
    }

    #[test]
    fn same_seed_same_game_byte_identical() {
        let (data, sampler) = fixture();
        let run_once = |seed: u32| -> Vec<String> {
            let mut rng = SimpleRng::from_seed(seed);
            let t0 = sampler.sample_random_team(&data, &mut rng).unwrap();
            let t1 = sampler.sample_random_team(&data, &mut rng).unwrap();
            let mut rec = TurnRecorder::new();
            let out = run_game_guarded(
                5,
                &t0,
                &t1,
                &data.global_skill_pool,
                &mut rng,
                &mut rec,
                &mut SelfPlayAgent::rule(default_type_resolver),
                &mut SelfPlayAgent::rule(default_type_resolver),
                None,
            );
            assert!(out.error_message.is_none());
            out.rows
        };
        let a = run_once(999);
        let b = run_once(999);
        assert_eq!(a, b, "同 seed 两次运行产物必须逐行一致");
    }

    #[test]
    fn engine_error_is_isolated_and_dropped() {
        // 空队伍 → 引擎在 current_pet 等处 panic → 被隔离为 engine_error
        let (data, _sampler) = fixture();
        let empty = SourcedSide {
            side: boundary_common::snapshot::SnapSide {
                pets: vec![],
                resonance_magic: None,
                current_idx: None,
                // ADR-113：命格覆写缺省 None = PVP 默认 4（自对弈域无 2 命格模式）
                lives: None,
            },
            source: TeamSource::Random,
            slot_pools: vec![],
            label: None,
            targets: None,
        };
        let mut rng = SimpleRng::from_seed(1);
        let mut rec = TurnRecorder::new();
        let out = run_game_guarded(
            0,
            &empty,
            &empty,
            &data.global_skill_pool,
            &mut rng,
            &mut rec,
            &mut SelfPlayAgent::rule(default_type_resolver),
            &mut SelfPlayAgent::rule(default_type_resolver),
            None,
        );
        if out.error_message.is_some() {
            assert_eq!(out.end_reason, "engine_error");
            assert!(out.rows.is_empty());
            assert_eq!(rec.pending_len(), 0, "异常局挂起样本必须整局丢弃");
        } else {
            // 引擎对空队未 panic 时至少保证无脏样本残留
            assert_eq!(rec.pending_len(), 0);
        }
    }

    /// `mix_seed` 恒为奇数（理由见其文档）：`SimpleRng::from_seed` 逐位保留种子之后，
    /// 奇数种子仍与修复前同流，所以直接 `from_seed(mix_seed(..))` 播种的路径产出的数据
    /// 不因那次修复而换流。去掉末尾的 `| 1` 会让本用例失败——先确认要不要让这些数据换流。
    #[test]
    fn mix_seed_stays_odd_so_directly_seeded_paths_keep_their_stream() {
        for base in [0u32, 1, 42, 0x9E37, 0xD0A1, u32::MAX] {
            for index in [0u64, 1, 2, 977, 1_000_000, u64::MAX] {
                assert_eq!(mix_seed(base, index) & 1, 1, "mix_seed({base}, {index}) 必须为奇数");
            }
        }
    }

    #[test]
    #[ignore = "诊断探针：需真实种子库（SELF_PLAY_DB 或 ../../.dev_data/loy_showdown.sqlite）；SELF_PLAY_PROBE_OUT 指定产物目录用于跨进程差分"]
    fn diverge_probe_same_game_in_process() {
        let db_path = std::env::var("SELF_PLAY_DB")
            .unwrap_or_else(|_| "../../.dev_data/loy_showdown.sqlite".to_string());
        let out_dir = std::env::var("SELF_PLAY_PROBE_OUT")
            .unwrap_or_else(|_| "target/probe_out".to_string());
        std::fs::create_dir_all(&out_dir).unwrap();
        let db = Db::open(std::path::Path::new(&db_path)).unwrap();
        let data = GameData::load(&db).unwrap();
        let sampler = TeamSampler {
            cache: vec![],
            team_size: 6,
            skills_per_pet: 4,
            prior: None,
        };
        // 与 CLI 完全一致：0..=44 全序列（暖机进程状态），只落盘 game 44 的产物
        let mut last = None;
        for g in 0..=44usize {
            let mut rng = SimpleRng::from_seed(mix_seed(20260923, g as u64));
            // 与 CLI 完全一致：走 sample()（含来源掷点的 RNG 消耗），不是 sample_random_team
            let t0 = sampler.sample(&data, &mut rng).unwrap();
            let t1 = sampler.sample(&data, &mut rng).unwrap();
            let mut rec = TurnRecorder::new();
            let out = run_game(
                g,
                &t0,
                &t1,
                &data.global_skill_pool,
                &mut rng,
                &mut rec,
                &mut SelfPlayAgent::rule(default_type_resolver),
                &mut SelfPlayAgent::rule(default_type_resolver),
                None,
            );
            if g == 44 {
                last = Some((out, t0));
            }
        }
        let (out, t0) = last.unwrap();
        let teams_desc: Vec<String> = t0
            .side
            .pets
            .iter()
            .map(|p| {
                format!(
                    "{}[{}]@{}/{}",
                    p.name,
                    p.trait_name.as_deref().unwrap_or("-"),
                    p.hp,
                    p.speed
                )
            })
            .collect();
        std::fs::write(format!("{}/rows.csv", out_dir), out.rows.join("\n")).unwrap();
        std::fs::write(format!("{}/log.txt", out_dir), out.log.join("\n")).unwrap();
        std::fs::write(format!("{}/teams.txt", out_dir), teams_desc.join("\n")).unwrap();
        std::fs::write(
            format!("{}/meta.txt", out_dir),
            format!("{}|{}|{}", out.end_reason, out.winner_idx, out.total_turns),
        )
        .unwrap();
    }

    #[test]
    fn end_reason_and_type_resolver_sanity() {
        let mut state = BattleState::default();
        state.turn = battle_core::models::match_format::RULE_MAX_TURNS + 1;
        assert_eq!(determine_end_reason(&state), "max_turns");
        // 克制表抽样：水攻火 ≥ 1.5（以引擎克制表实际值为准，仅断言方向）
        let mult = default_type_resolver("water", &["fire".to_string()]);
        assert!(mult > 1.0, "water → fire 应为克制，实际 {}", mult);
        // 非法名容错
        assert_eq!(default_type_resolver("nope", &["fire".to_string()]), 1.0);
        assert_eq!(default_type_resolver("fire", &[]), 1.0);
    }
}
