//! 军师搜索作业（ADR-460 D3）：绑定一个决策点的 anytime 搜索进程。
//!
//! 当前实际实现效果：
//! - **输入不可变**：根局面深拷贝进树、对手采样器持敌方倾向快照、机体配置在 `MctsAgent`
//!   里；作业不引用会话、不回写任何状态。
//! - **两棵可续跑树**：我方建议搜索与敌方预测搜索，按固定迭代配比
//!   [`MY_ENEMY_ITERATION_RATIO`] 在同一作业内轮转（每 5 次迭代：我方 4 次、敌方 1 次）。
//! - **打开不搜索**：[`AdvisorSearchJob::open`] 只打开两棵树（不消耗随机数、不铺根层）。
//!   根层在该侧第一次推进时一次铺满——无钟路径（`step`）与墙钟路径
//!   （[`AdvisorSearchJob::run_side_until`]）相同；根层只有 1 个合法动作的一侧也一样
//!   加深，不短路。
//! - **`step(max_iters)`**：跑至多 N 次迭代后返回实际迭代数。**循环内没有墙钟**，也没有
//!   时间 / 迭代预算——跑多久由宿主决定。需要墙钟的宿主（同步导出）用
//!   [`AdvisorSearchJob::run_side_until`]，钟只在宿主侧循环里看。
//! - **`progress()`** 是轻量快照（根层统计 + 计数）；五区块由 `BattleAdvisor::assemble`
//!   从快照装配，装配与搜索分离。
//! - **停止令牌**：[`AdvisorSearchJob::stop`] 置位后 `step` / `run_side_until` 直接返回，计数
//!   不再增加；已搜到的根层统计仍可读、可装配。
//! - **内存安全阀（不是预算）**：任一棵树的节点数达到 `tree_node_cap` 时保留根层统计、
//!   丢弃子树后继续搜索，根层访问数与累计回报不减。
//! - **确定性**：两棵树按决策点种子派生独立随机流；同种子下分步搜索与一次性搜索的根层
//!   统计逐值相等，不同宿主之间可对账。
//! - **ADR-487 信念多世界（可选，`open_with_belief`）**：宿主传入合法域/先验/观测可见性后，
//!   每个决策点在打开时重建 `belief_snapshot/v1` 并采样 K 个信念世界（`belief_world/v1`）；
//!   **我方建议树与敌方预测树各按同一批 K 个世界展开**（双树多世界，CORR-BATTLE-094）；
//!   世界由 `materialize_world_state` 物化（只替换对手隐藏配置、清空未建模真值通道）。
//!   总迭代预算在 K 个世界间轮转均分（不放大预算口径）；根层动作统计按世界权重融合
//!   `Q(a)=Σw_k·q_k(a)` 并计算世界间方差；打开/推进/进度与单世界同构。
//!   公开决策点种子只由公开观测/公开状态字段派生（`public_job_decision_seed`，observed
//!   红线）；快照损坏/缺域/K 非法等 ⇒ `fallback_single_world` + 原因码（不阻塞建议）。
//!   未提供 `AdvisorBeliefSetup` 时行为与旧单世界完全一致（`belief: None`）。

use std::collections::BTreeMap;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use web_time::Instant;

use battle_core::models::battle_action::BattleAction;
use battle_core::models::battle_state::BattleState;

use crate::enemy_model::EnemyModel;
use crate::mcts_agent::{ActionStats, MctsAgent, SearchTree};
use crate::perception::belief::prior_bundle::PriorBundle;
use crate::perception::belief::snapshot::{
    build_belief_snapshot_with_stat_candidates, BeliefSnapshotInput, DecisionKind,
    ObservedVisibility, VersionAnchors,
};
use crate::perception::belief::stat_candidates::ObservedSlotStatCandidates;
use crate::perception::belief::team_belief::TeamBelief;
use crate::perception::belief::world_sampler::{
    materialize_world_state, sample_belief_worlds, BeliefWorldConfig, BeliefWorldDomain,
    LineupHypothesisOut, BELIEF_WORLD_SCHEMA,
};
use crate::perception::belief::world_search::{
    build_team_belief_from_prior, public_job_decision_seed,
};
use crate::rng::SimpleRng;
use crate::team_plan::PlanPriorHint;

/// 我方 : 敌方 的迭代配比。初值沿用旧时间预算的比例（敌方预算 = 我方的 1/4）。
/// P2-0 标定（2026-12-08，`core/wasm/bench_advisor_job.mjs`，6v6×4 技真实快照）：4:1 下
/// 我方树生长速度约为敌方 4 倍，页复用段稳态步时 ~120-140ms/200 迭代（≈1300 模拟/秒），
/// 配比本身对吞吐不敏感，维持 4:1。
pub const MY_ENEMY_ITERATION_RATIO: (u32, u32) = (4, 1);

/// 单棵搜索树的节点数上限——**内存安全阀，不是预算**：达上限只丢弃子树，搜索不中断，
/// 根层统计（访问数与累计回报）跨重建永久累积，样本总量不设限。
///
/// 每个节点持有一份状态深拷贝。P2-0 标定（2026-12-08，`core/wasm/bench_advisor_job.mjs`，
/// 6v6×4 技真实快照 + 两岗价值网）：**单节点 ≈ 90-100KB**（wasm 线性内存按节点数线性增长，
/// 阀触发后分配器不还页，稳态内存 ≈ 高水位）。据此按「两棵树合计 ≈ 285MB 封顶」取
/// 1500/树：8000/树实测会冲到 ~850MB-1GB，不可接受；1500 下页复用段步时仍为
/// ~120-140ms/200 迭代，重建每 ~1900 迭代（≈1.5-2.5 秒）一次，展示口径（根层统计）不受影响。
///
/// 多世界模式（ADR-487）树数 = 2K；打开时单棵 cap 按 K 等比缩小（`1500 / K`），
/// 总节点上限仍 ≈ 2×1500，内存高水位不随 K 放大。
pub const TREE_NODE_CAP_DEFAULT: usize = 1_500;

/// 决策点种子的派生标签（我方 / 敌方各一条独立随机流）。
const SEED_TAG_MY: u64 = 0x4D59_0000_0000_0001; // "MY"
const SEED_TAG_ENEMY: u64 = 0x454E_0000_0000_0002; // "EN"

/// 决策点种子 → 某一侧树的 32 位 RNG 种子：高 32 位折进低 32 位后取低 32 位。
///
/// [`SimpleRng::from_seed`] 逐位保留种子（2026-12-07 起），所以只差一位的两个决策点种子
/// 得到两条不同的随机流。在此之前 `from_seed` 丢弃最低位，这里要把最低位折叠进第 16 位
/// 来规避（实测决策点种子 460 与 461 曾因此搜索结果逐值相同）。
fn derive_seed(seed: u64, tag: u64) -> u32 {
    let mix = seed ^ tag.wrapping_mul(0x9E37_79B9_7F4A_7C15);
    (mix ^ (mix >> 32)) as u32
}

/// 多世界模式下「世界种子 × 侧」的树随机流种子（与单世界 `derive_seed` 同混合，但先把
/// 世界下标折进种子；legacy 单世界路径不使用本函数，保证旧行为逐位不变）。
fn derive_world_seed(seed: u64, tag: u64, world_index: u32) -> u32 {
    let mixed = seed ^ (u64::from(world_index).wrapping_mul(0x9E37_79B9_7F4A_7C15));
    derive_seed(mixed, tag)
}

/// 打开单世界两棵树（旧行为；也用于信念采样回退 `fallback_single_world`）。
fn open_single_world(
    my_agent: MctsAgent,
    enemy_agent: MctsAgent,
    state: &BattleState,
    my_side: usize,
    enemy_side: usize,
    seed: u64,
    plan_prior: Option<&PlanPriorHint>,
) -> (SideSearch, SideSearch) {
    let my = SideSearch {
        worlds: vec![WorldTree {
            world_index: 0,
            weight: 1.0,
            tree: my_agent.open_tree_with_plan_prior(
                state,
                my_side,
                SimpleRng::from_seed(derive_seed(seed, SEED_TAG_MY)),
                plan_prior,
            ),
        }],
        agent: my_agent,
        cursor: 0,
    };
    let enemy = SideSearch {
        worlds: vec![WorldTree {
            world_index: 0,
            weight: 1.0,
            tree: enemy_agent.open_tree(
                state,
                enemy_side,
                SimpleRng::from_seed(derive_seed(seed, SEED_TAG_ENEMY)),
            ),
        }],
        agent: enemy_agent,
        cursor: 0,
    };
    (my, enemy)
}

/// ADR-487 · 信念多世界作业输入（宿主提供；`None` = 关闭，走旧单世界行为）。
///
/// 宿主持有合法域 / 先验包 / 观测可见性等只读数据（`Arc` 共享，打开作业时只借用/克隆
/// 引用；作业内不持有可变全局状态）。`domain: None` 或 `world.k` 非法时仍会打开为
/// 单世界回退并带显式 `fallback_reason`（不阻塞建议，L1-019 / ADR-487 D2.7）。
#[derive(Debug, Clone)]
pub struct AdvisorBeliefSetup {
    /// 世界采样配置（K / 阵容假设候选上限；默认 K=3，CORR-BATTLE-094）。
    pub world: BeliefWorldConfig,
    /// 宿主注入的合法域（None = 显式回退 `domain_missing`）。
    pub domain: Option<Arc<BeliefWorldDomain>>,
    /// 宿主注入的使用率/阵容先验包（None = 采样器显式降级 uniform）。
    pub prior: Option<Arc<PriorBundle>>,
    /// 决策点观测可见性（宿主只由公开观测构建，不得含隐藏真值；ADR-140/179）。
    pub visibility: ObservedVisibility,
    /// 版本锚（审计 / 过期判定）。
    pub anchors: VersionAnchors,
    /// 决策点类型（与 ADR-477 D2 同源）。
    pub decision_kind: DecisionKind,
    /// 同纪元内修订号（ADR-474 D1）。
    pub revision: u32,
    /// 敌方倾向模型（进入快照 `policy` 块；None = no_evidence 显式）。
    pub enemy_model: Option<EnemyModel>,
    /// 可选队伍信念（None 时若 `prior` 存在则经单点 `build_team_belief_from_prior` 构建）。
    pub team_belief: Option<TeamBelief>,
    /// ADR-478 I2 / ADR-504：宿主会话已观测到的敌方六维候选约束（按槽；来自伤害/六维/
    /// 先手观测通道的整只解集）。空 = 无观测证据（旧行为不变）；非空时在信念快照里
    /// 收窄对应槽的面板合法区间（只收窄不扩域，边界显式降级）。
    pub observed_stat_candidates: Vec<ObservedSlotStatCandidates>,
}

/// 军师作业的信念多世界可观测进度（ADR-487 D2.4；序列化 additive 字段）。
///
/// 单世界（未启用或回退）时 `effective_worlds = 1.0`、`worlds_used = 0`（回退）或 1；
/// 多世界时 `effective_worlds = 1/Σw²` 随 K 与权重集中度变化。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AdvisorBeliefProgress {
    /// `belief_world/v1`（多世界生效）| `fallback_single_world`（显式回退）
    pub belief_source: String,
    pub snapshot_hash: String,
    pub fallback_reason: Option<String>,
    pub effective_worlds: f64,
    pub k_requested: u32,
    pub worlds_used: usize,
    pub world_weights: Vec<f64>,
    pub max_world_weight: f64,
    pub world_hashes: Vec<String>,
    pub world_hypotheses: Vec<String>,
    pub lineup_hypotheses: Vec<LineupHypothesisOut>,
    pub degradations: Vec<String>,
    pub unknown_dimensions: Vec<String>,
    pub policy_observed_turns: usize,
    /// 公开观测派生的决策点种子（十六进制 16 位，审计/对账用；不含隐藏真值）。
    pub public_decision_seed: String,
    /// ADR-474 D1 同纪元修订号（由 `AdvisorBeliefSetup.revision` 透传到建议/进度输出；
    /// 与 `belief_snapshot.identity.revision` 同值）。
    #[serde(default)]
    pub decision_revision: u32,
    /// ADR-487 审计版本锚（与 `belief_snapshot.identity` / `AdvisorBeliefSetup.anchors`
    /// 同源；rules_hash / db_hash / engine_rev / prior_version）。
    #[serde(default)]
    pub anchors: VersionAnchors,
    /// 我方根层动作的世界间加权 Q 方差（action_id → variance；单世界为空）。
    #[serde(default)]
    pub my_action_q_variance: BTreeMap<String, f64>,
}

/// 作业进度快照（轻量：根层统计 + 计数；装配与审计都从它取）。
#[derive(Debug, Clone)]
pub struct AdvisorProgress {
    /// 我方根层各动作统计（按子节点加入顺序）；空 = 我方无合法动作，或尚未开始模拟
    /// （打开不铺根层）。
    pub my_stats: Vec<(BattleAction, ActionStats)>,
    /// 我方局面基线（根节点回传均值；根未访问为 None）。
    pub my_baseline: Option<f64>,
    /// 我方树的模拟次数（含根层铺满；多世界为各世界树之和）。
    pub my_simulations: u32,
    /// 我方树根节点访问数（= 已回传的模拟次数；多世界为各世界根访问数之和）。
    pub my_root_visits: u32,
    /// 敌方根层各动作统计；空 = 敌方无合法动作，或该侧尚未开始模拟（打开不铺根层）。
    pub enemy_stats: Vec<(BattleAction, ActionStats)>,
    /// 敌方树的模拟次数。
    pub enemy_simulations: u32,
    /// 停止令牌是否已置位。
    pub stopped: bool,
    /// 所有搜索树的内存安全阀重建次数之和。
    pub rebuilds: u32,
    /// ADR-487：信念多世界可观测块；None = 未启用（旧单世界行为）。
    pub belief: Option<AdvisorBeliefProgress>,
}

/// 进度里单个根层动作的可序列化视图。
#[derive(Debug, Clone, Serialize)]
pub struct ProgressActionOut {
    pub action_id: String,
    pub visits: u32,
    /// 平均回报 Q（原始值；样本不足时不可当作胜率展示）。
    pub win_rate: f64,
}

/// 作业进度的可序列化视图（宿主传输用）：只含计数与根层统计，**不含战斗状态**。
#[derive(Debug, Clone, Serialize)]
pub struct AdvisorProgressOut {
    /// 已完成的迭代次数（不含根层铺满）。
    pub iterations: u64,
    pub my_simulations: u32,
    pub my_root_visits: u32,
    pub my_baseline: Option<f64>,
    pub enemy_simulations: u32,
    pub stopped: bool,
    pub rebuilds: u32,
    /// 两棵树当前的节点数（含根）。P2-0 标定内存安全阀（`tree_node_cap`）的读数来源：
    /// 宿主按「节点数 ↔ wasm 线性内存字节数」采样算出单节点成本；也是「保留根层、丢子树」
    /// 重建（rebuilds）发生时节点数回落的可观察证据。
    pub my_node_count: usize,
    pub enemy_node_count: usize,
    /// 我方根层各动作（按子节点加入顺序）。
    pub my_actions: Vec<ProgressActionOut>,
    /// ADR-487：信念多世界可观测块（additive；未启用时省略以保持旧 JSON 形状）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub belief: Option<AdvisorBeliefProgress>,
}

/// 作业里的一侧搜索（我方建议 / 敌方预测）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AdvisorSide {
    My,
    Enemy,
}

/// 单侧一个信念世界的搜索树（单世界模式恒 1 个、权重 1.0）。
struct WorldTree {
    world_index: u32,
    weight: f64,
    /// None = 该世界下该侧无合法动作。
    tree: Option<SearchTree>,
}

/// 单侧搜索：机体（怎么模拟）+ 世界树列表（搜到哪了）。
struct SideSearch {
    agent: MctsAgent,
    worlds: Vec<WorldTree>,
    /// 世界轮转游标（多世界均分迭代；单世界恒 0）。
    cursor: usize,
}

impl SideSearch {
    fn has_tree(&self) -> bool {
        self.worlds.iter().any(|w| w.tree.is_some())
    }

    fn simulations(&self) -> u32 {
        self.worlds
            .iter()
            .filter_map(|w| w.tree.as_ref())
            .map(|t| t.simulations())
            .sum()
    }

    fn root_visits(&self) -> u32 {
        self.worlds
            .iter()
            .filter_map(|w| w.tree.as_ref())
            .map(|t| t.root_visits())
            .sum()
    }

    fn rebuilds(&self) -> u32 {
        self.worlds
            .iter()
            .filter_map(|w| w.tree.as_ref())
            .map(|t| t.rebuilds())
            .sum()
    }

    fn node_count(&self) -> usize {
        self.worlds
            .iter()
            .filter_map(|w| w.tree.as_ref())
            .map(|t| t.node_count())
            .sum()
    }
}

/// 绑定一个决策点的军师搜索作业。
pub struct AdvisorSearchJob {
    my: SideSearch,
    enemy: SideSearch,
    /// 全局迭代轮次（决定下一次轮到哪一侧）。
    tick: u64,
    stopped: bool,
    tree_node_cap: usize,
    /// 已完成的迭代次数（不含根层铺满）。
    iterations: u64,
    /// ADR-487：信念多世界可观测块（打开时计算一次；None = 未启用）。
    belief: Option<AdvisorBeliefProgress>,
}

impl AdvisorSearchJob {
    /// 打开决策点搜索：两棵树按 `seed` 派生独立随机流。
    ///
    /// **只打开、不搜索**：不消耗随机数、不铺根层，所以打开后的第一个进度快照是空的。
    /// 根层在该侧第一次推进时一次铺满（无钟路径 [`Self::step`] 与墙钟路径
    /// [`Self::run_side_until`] 相同；根层只有 1 个合法动作的一侧也一样加深，不短路）。
    ///
    /// 要可比的动作表，先 `step`（或跑墙钟窗口）再读 [`Self::progress`]。
    ///
    /// `my_agent` / `enemy_agent` 是两台搜索机体（各自持对手采样器与 rollout 策略）。
    pub fn open(
        my_agent: MctsAgent,
        enemy_agent: MctsAgent,
        state: &BattleState,
        my_side: usize,
        enemy_side: usize,
        seed: u64,
    ) -> Self {
        Self::open_with_belief(my_agent, enemy_agent, state, my_side, enemy_side, seed, None)
    }

    /// 打开决策点搜索（ADR-487 信念多世界可选版）。
    ///
    /// - `belief = None`：与 [`Self::open`] 完全一致（单世界、旧种子派生、`belief: None`）。
    /// - `belief = Some(setup)`：每个决策点（即每次打开）重建 `belief_snapshot/v1` 并采样
    ///   K 个世界；**我方建议树与敌方预测树各建 K 棵世界树**（同一批世界/权重，双树多世界），
    ///   世界由 `materialize_world_state(state, my_side, world, domain)` 物化后分别以
    ///   `my_side` / `enemy_side` 开树；随机流种子由公开决策点种子（`public_job_decision_seed`）
    ///   × 世界下标 × 侧派生。
    /// - 回退：`sample_belief_worlds` 给出 `fallback_reason`（缺域/快照无效/K 非法等）时按
    ///   旧单世界行为（`seed` 派生）打开两棵树，并记录 `belief_source=fallback_single_world`
    ///   与原因码，不阻塞建议。
    pub fn open_with_belief(
        my_agent: MctsAgent,
        enemy_agent: MctsAgent,
        state: &BattleState,
        my_side: usize,
        enemy_side: usize,
        seed: u64,
        belief: Option<AdvisorBeliefSetup>,
    ) -> Self {
        Self::open_with_belief_and_plan(
            my_agent,
            enemy_agent,
            state,
            my_side,
            enemy_side,
            seed,
            belief,
            None,
        )
    }

    /// 打开决策点搜索（RM-LINEUP-007 B：附带当前计划步软偏置提示）。
    ///
    /// `plan_prior` 只写到我方建议树的根层偏置槽位（`SearchTree.root_plan_prior`），
    /// **不写 Q 账、不限制合法集、敌方预测树不偏置**；`None` 时与
    /// [`Self::open_with_belief`] 完全一致（历史行为逐字节不变）。
    pub fn open_with_belief_and_plan(
        my_agent: MctsAgent,
        enemy_agent: MctsAgent,
        state: &BattleState,
        my_side: usize,
        enemy_side: usize,
        seed: u64,
        belief: Option<AdvisorBeliefSetup>,
        plan_prior: Option<&PlanPriorHint>,
    ) -> Self {
        let Some(setup) = belief else {
            let (my, enemy) = open_single_world(
                my_agent,
                enemy_agent,
                state,
                my_side,
                enemy_side,
                seed,
                plan_prior,
            );
            return Self {
                my,
                enemy,
                tick: 0,
                stopped: false,
                tree_node_cap: TREE_NODE_CAP_DEFAULT,
                iterations: 0,
                belief: None,
            };
        };

        let decision_seed = public_job_decision_seed(
            state,
            my_side,
            &setup.visibility,
            setup.decision_kind,
            setup.revision,
        );
        let team_belief = if setup.team_belief.is_some() {
            setup.team_belief.clone()
        } else {
            build_team_belief_from_prior(state, my_side, &setup.visibility, setup.prior.as_deref())
        };
        let snapshot = build_belief_snapshot_with_stat_candidates(
            &BeliefSnapshotInput {
                state,
                side: my_side,
                decision_kind: setup.decision_kind,
                revision: setup.revision,
                anchors: &setup.anchors,
                visibility: &setup.visibility,
                enemy_model: setup.enemy_model.as_ref(),
                team_belief: team_belief.as_ref(),
                intent: None,
            },
            &setup.observed_stat_candidates,
        );
        let world_set = sample_belief_worlds(
            &snapshot,
            decision_seed,
            setup.domain.as_deref(),
            setup.prior.as_deref(),
            &setup.world,
        );
        if let Some(reason) = world_set.fallback_reason.clone() {
            let (my, enemy) = open_single_world(
                my_agent,
                enemy_agent,
                state,
                my_side,
                enemy_side,
                seed,
                plan_prior,
            );
            let progress = AdvisorBeliefProgress {
                belief_source: "fallback_single_world".to_string(),
                snapshot_hash: snapshot.snapshot_hash.clone(),
                fallback_reason: Some(reason),
                effective_worlds: 1.0,
                k_requested: setup.world.k,
                worlds_used: 0,
                world_weights: Vec::new(),
                max_world_weight: 1.0,
                world_hashes: Vec::new(),
                world_hypotheses: Vec::new(),
                lineup_hypotheses: world_set.lineup_hypotheses.clone(),
                degradations: world_set.degradations.clone(),
                unknown_dimensions: snapshot.uncertainty.unknown_dimensions.clone(),
                policy_observed_turns: snapshot.policy.observed_turns,
                public_decision_seed: format!("{decision_seed:016x}"),
                decision_revision: setup.revision,
                anchors: setup.anchors.clone(),
                my_action_q_variance: BTreeMap::new(),
            };
            return Self {
                my,
                enemy,
                tick: 0,
                stopped: false,
                tree_node_cap: TREE_NODE_CAP_DEFAULT,
                iterations: 0,
                belief: Some(progress),
            };
        }
        let Some(domain) = setup.domain.as_deref() else {
            // 理论上不可达：domain=None 时 sample_belief_worlds 已返回 domain_missing 回退；
            // 仍按显式回退处理（不 panic，L1-019）。
            let (my, enemy) = open_single_world(
                my_agent,
                enemy_agent,
                state,
                my_side,
                enemy_side,
                seed,
                plan_prior,
            );
            let progress = AdvisorBeliefProgress {
                belief_source: "fallback_single_world".to_string(),
                snapshot_hash: snapshot.snapshot_hash.clone(),
                fallback_reason: Some("domain_missing".to_string()),
                effective_worlds: 1.0,
                k_requested: setup.world.k,
                worlds_used: 0,
                world_weights: Vec::new(),
                max_world_weight: 1.0,
                world_hashes: Vec::new(),
                world_hypotheses: Vec::new(),
                lineup_hypotheses: world_set.lineup_hypotheses.clone(),
                degradations: world_set.degradations.clone(),
                unknown_dimensions: snapshot.uncertainty.unknown_dimensions.clone(),
                policy_observed_turns: snapshot.policy.observed_turns,
                public_decision_seed: format!("{decision_seed:016x}"),
                decision_revision: setup.revision,
                anchors: setup.anchors.clone(),
                my_action_q_variance: BTreeMap::new(),
            };
            return Self {
                my,
                enemy,
                tick: 0,
                stopped: false,
                tree_node_cap: TREE_NODE_CAP_DEFAULT,
                iterations: 0,
                belief: Some(progress),
            };
        };

        let mut my_worlds = Vec::with_capacity(world_set.worlds.len());
        let mut enemy_worlds = Vec::with_capacity(world_set.worlds.len());
        for world in &world_set.worlds {
            let masked = materialize_world_state(state, my_side, world, domain);
            let my_rng = SimpleRng::from_seed(derive_world_seed(
                decision_seed,
                SEED_TAG_MY,
                world.world_index,
            ));
            let enemy_rng = SimpleRng::from_seed(derive_world_seed(
                decision_seed,
                SEED_TAG_ENEMY,
                world.world_index,
            ));
            my_worlds.push(WorldTree {
                world_index: world.world_index,
                weight: world.weight,
                tree: my_agent.open_tree_with_plan_prior(&masked, my_side, my_rng, plan_prior),
            });
            enemy_worlds.push(WorldTree {
                world_index: world.world_index,
                weight: world.weight,
                tree: enemy_agent.open_tree(&masked, enemy_side, enemy_rng),
            });
        }
        let world_weights: Vec<f64> = world_set.worlds.iter().map(|w| w.weight).collect();
        let max_world_weight = world_weights.iter().copied().fold(0.0f64, f64::max);
        let progress = AdvisorBeliefProgress {
            belief_source: BELIEF_WORLD_SCHEMA.to_string(),
            snapshot_hash: snapshot.snapshot_hash.clone(),
            fallback_reason: None,
            effective_worlds: world_set.effective_worlds,
            k_requested: setup.world.k,
            worlds_used: world_set.worlds.len(),
            world_weights,
            max_world_weight,
            world_hashes: world_set.worlds.iter().map(|w| w.hash.clone()).collect(),
            world_hypotheses: world_set.worlds.iter().map(|w| w.hypothesis.clone()).collect(),
            lineup_hypotheses: world_set.lineup_hypotheses.clone(),
            degradations: world_set.degradations.clone(),
            unknown_dimensions: snapshot.uncertainty.unknown_dimensions.clone(),
            policy_observed_turns: snapshot.policy.observed_turns,
            public_decision_seed: format!("{decision_seed:016x}"),
            decision_revision: setup.revision,
            anchors: setup.anchors.clone(),
            my_action_q_variance: BTreeMap::new(),
        };
        // 内存安全阀不是预算：默认 1500/树是按「两棵树合计 ≈ 285MB」标定的单世界口径；
        // 多世界下树数 = 2K（我方/敌方各 K 棵），单棵 cap 按 K 等比缩小 → 总节点上限
        // 仍维持 ≈ 2×1500（内存高水位不随 K 放大；阀只丢子树，根层统计永久累积）。
        let tree_node_cap = (TREE_NODE_CAP_DEFAULT / my_worlds.len().max(1)).max(1);
        Self {
            my: SideSearch {
                agent: my_agent,
                worlds: my_worlds,
                cursor: 0,
            },
            enemy: SideSearch {
                agent: enemy_agent,
                worlds: enemy_worlds,
                cursor: 0,
            },
            tick: 0,
            stopped: false,
            tree_node_cap,
            iterations: 0,
            belief: Some(progress),
        }
    }

    /// 覆盖内存安全阀（测试用小值触发重建；生产用 [`TREE_NODE_CAP_DEFAULT`]）。
    pub fn with_tree_node_cap(mut self, cap: usize) -> Self {
        self.tree_node_cap = cap.max(1);
        self
    }

    pub fn tree_node_cap(&self) -> usize {
        self.tree_node_cap
    }

    /// 已完成的迭代次数（不含根层铺满）。
    pub fn iterations(&self) -> u64 {
        self.iterations
    }

    pub fn is_stopped(&self) -> bool {
        self.stopped
    }

    /// 停止令牌：置位后 `step` / `run_side_until` 直接返回，计数不再增加。
    /// 已搜到的根层统计仍可读、可装配。
    pub fn stop(&mut self) {
        self.stopped = true;
    }

    fn side_at(tick: u64) -> AdvisorSide {
        let (my_n, enemy_n) = MY_ENEMY_ITERATION_RATIO;
        let period = u64::from(my_n) + u64::from(enemy_n);
        if period == 0 || tick % period < u64::from(my_n) {
            AdvisorSide::My
        } else {
            AdvisorSide::Enemy
        }
    }

    fn side_mut(&mut self, side: AdvisorSide) -> &mut SideSearch {
        match side {
            AdvisorSide::My => &mut self.my,
            AdvisorSide::Enemy => &mut self.enemy,
        }
    }

    /// 无钟路径的一次迭代（[`Self::step`] 用）：根层未铺满先一次铺满；再过内存安全阀；
    /// 最后加深一次。多世界模式下按游标轮转世界（每个世界均分迭代，不放大预算）。
    /// 该侧所有世界都无树 ⇒ 返回 false。
    fn iterate(&mut self, side: AdvisorSide) -> bool {
        let cap = self.tree_node_cap;
        let s = self.side_mut(side);
        let n = s.worlds.len();
        if n == 0 {
            return false;
        }
        let mut chosen = None;
        for step in 0..n {
            let idx = (s.cursor + step) % n;
            if s.worlds[idx].tree.is_some() {
                chosen = Some(idx);
                break;
            }
        }
        let Some(idx) = chosen else {
            return false;
        };
        s.cursor = (idx + 1) % n;
        let SideSearch { agent, worlds, .. } = s;
        let Some(tree) = worlds[idx].tree.as_mut() else {
            return false;
        };
        // 打开时不铺根层（见 [`Self::open`]）：这里补铺，整层一次铺完。
        if !tree.is_root_fully_expanded() {
            agent.expand_root_layer_tree(tree, |_| false);
        }
        if tree.node_count() >= cap {
            agent.rebuild_tree_keep_root_stats(tree);
        }
        agent.iterate_tree(tree);
        true
    }

    fn count_iteration(&mut self) {
        self.tick += 1;
        self.iterations += 1;
    }

    /// 跑至多 `max_iters` 次迭代，返回实际迭代数。
    ///
    /// 循环内无墙钟、无预算。轮到无树的一侧时改推另一侧；两侧都无树或已停止 ⇒ 返回。
    pub fn step(&mut self, max_iters: u32) -> u32 {
        let mut ran = 0u32;
        while ran < max_iters && !self.stopped {
            let side = Self::side_at(self.tick);
            let other = match side {
                AdvisorSide::My => AdvisorSide::Enemy,
                AdvisorSide::Enemy => AdvisorSide::My,
            };
            let side_open = self.side_mut(side).has_tree();
            let other_open = self.side_mut(other).has_tree();
            if !side_open && !other_open {
                break;
            }
            let chosen = if side_open { side } else { other };
            self.iterate(chosen);
            self.count_iteration();
            ran += 1;
        }
        ran
    }

    /// 墙钟路径：只推进 `side` 到 `deadline`，返回本次完成的模拟数（含根层铺满）。
    ///
    /// 同步导出用（先跑我方窗口、再跑敌方窗口，两段各自满速）。钟只在这个循环里看；
    /// 作业与树本身不知道时间。当前实际实现效果：
    /// - 该侧无合法动作，或已停止 ⇒ 0；
    /// - **先把根层一次铺满**（每个合法动作至少 1 次真实模拟），随后到期前逐次加深。
    ///   铺满**不看钟**：动作价值表必须全量（2026-10-15 回归防线 + 2026-11-06「先铺满再
    ///   加深」），按钟收手会铺出只含部分动作的表——推荐只能在这部分动作里挑。代价是慢
    ///   局面下该侧超出窗口，超出量 ≤ 根层动作数 × 单次模拟耗时；多世界（ADR-487）下
    ///   每个世界树都要铺满（加权动作表需要全量），超出量 ≤ K × 根层动作数 × 单次模拟耗时。
    /// - **根层只有 1 个合法动作的一侧同样加深到到期**，全部模拟落在这一个动作上。
    ///   这类决策点要显示的是真实胜率（用户 2026-12-07 裁定），不是「唯一可用动作」一类
    ///   文案；胜率能不能显示由呈现语义按访问数判定
    ///   （[`crate::advisor_presentation::display_win_rate`]），这里不特殊处理。
    pub fn run_side_until(&mut self, side: AdvisorSide, deadline: Instant) -> u64 {
        if self.stopped {
            return 0;
        }
        let mut ran = {
            let s = self.side_mut(side);
            let SideSearch { agent, worlds, .. } = s;
            let mut total = 0u64;
            for w in worlds.iter_mut() {
                if let Some(tree) = w.tree.as_mut() {
                    let before = tree.simulations();
                    if !tree.is_root_fully_expanded() {
                        agent.expand_root_layer_tree(tree, |_| false);
                    }
                    total += u64::from(tree.simulations() - before);
                }
            }
            total
        };
        if !self.side_mut(side).has_tree() {
            return 0;
        }
        while !self.stopped {
            if ran > 0 && Instant::now() >= deadline {
                break;
            }
            if !self.iterate(side) {
                break;
            }
            self.count_iteration();
            ran += 1;
        }
        ran
    }

    /// 信念多世界可观测块（None = 未启用；宿主/测试读取，装配也经 `progress()` 的同一块）。
    pub fn belief_progress(&self) -> Option<&AdvisorBeliefProgress> {
        self.belief.as_ref()
    }

    /// 当前进度快照（轻量：只读根层统计与计数，不消耗随机数）。
    ///
    /// 单世界（未启用/回退/K=1 权重 1.0）：逐位返回树原始根层统计（旧行为不变）。
    /// 多世界：按世界权重融合根层统计（`Q(a)=Σw_k·q_k(a)`，缺该动作的世界不参与并
    /// 重归一；`visits(a)=round(Σw_k·visits_k(a))` 至少 1；`total_reward=Q·visits`），
    /// 基线按有基线世界加权；世界间 Q 方差写入 `belief.my_action_q_variance`。
    pub fn progress(&self) -> AdvisorProgress {
        let my = weighted_side_progress(&self.my);
        let enemy = weighted_side_progress(&self.enemy);
        let mut belief = self.belief.clone();
        if let Some(b) = belief.as_mut() {
            b.my_action_q_variance = my.q_variance;
        }
        AdvisorProgress {
            my_stats: my.stats,
            my_baseline: my.baseline,
            my_simulations: self.my.simulations(),
            my_root_visits: self.my.root_visits(),
            enemy_stats: enemy.stats,
            enemy_simulations: self.enemy.simulations(),
            stopped: self.stopped,
            rebuilds: self.my.rebuilds() + self.enemy.rebuilds(),
            belief,
        }
    }

    /// 进度的可序列化视图（宿主经 FFI / wasm 边界传输用）。
    pub fn progress_out(&self) -> AdvisorProgressOut {
        let p = self.progress();
        AdvisorProgressOut {
            iterations: self.iterations,
            my_simulations: p.my_simulations,
            my_root_visits: p.my_root_visits,
            my_baseline: p.my_baseline,
            enemy_simulations: p.enemy_simulations,
            stopped: p.stopped,
            rebuilds: p.rebuilds,
            my_node_count: self.my.node_count(),
            enemy_node_count: self.enemy.node_count(),
            my_actions: p
                .my_stats
                .iter()
                .map(|(a, s)| ProgressActionOut {
                    action_id: crate::deep_advisor::action_id_for(a),
                    visits: s.visits,
                    win_rate: if s.visits > 0 {
                        s.total_reward / f64::from(s.visits)
                    } else {
                        0.0
                    },
                })
                .collect(),
            belief: p.belief,
        }
    }
}

/// 一侧搜索的多世界根层进度（加权融合结果 + 方差）。
struct WeightedSideProgress {
    stats: Vec<(BattleAction, ActionStats)>,
    baseline: Option<f64>,
    q_variance: BTreeMap<String, f64>,
}

/// 把一侧世界树列表的根层统计融合成一份根层统计。
///
/// - 单世界（权重 1.0）：走直通分支，返回与旧单树实现逐位相同的结果；
/// - 多世界：按 action_id 字典序输出（确定性，不依赖树/哈希迭代序）；某动作只在部分
///   世界有统计时按这些世界的权重重归一（与 `world_search` 同口径）。
fn weighted_side_progress(s: &SideSearch) -> WeightedSideProgress {
    if s.worlds.len() == 1 && (s.worlds[0].weight - 1.0).abs() <= f64::EPSILON {
        let w = &s.worlds[0];
        let stats = w
            .tree
            .as_ref()
            .map(|t| s.agent.tree_root_stats(t))
            .unwrap_or_default();
        let baseline = w
            .tree
            .as_ref()
            .and_then(|t| s.agent.tree_root_baseline(t));
        return WeightedSideProgress {
            stats,
            baseline,
            q_variance: BTreeMap::new(),
        };
    }
    struct Acc {
        action: BattleAction,
        w_sum: f64,
        wq_sum: f64,
        wv_sum: f64,
        terms: Vec<(f64, f64)>,
    }
    let mut acc: BTreeMap<String, Acc> = BTreeMap::new();
    let mut bw_sum = 0.0f64;
    let mut b_sum = 0.0f64;
    for w in &s.worlds {
        let weight = if w.weight.is_finite() && w.weight > 0.0 {
            w.weight
        } else {
            0.0
        };
        let Some(tree) = w.tree.as_ref() else {
            continue;
        };
        if weight <= 0.0 {
            continue;
        }
        if let Some(b) = s.agent.tree_root_baseline(tree) {
            bw_sum += weight;
            b_sum += weight * b;
        }
        for (action, st) in s.agent.tree_root_stats(tree) {
            if st.visits == 0 {
                continue;
            }
            let q = st.total_reward / f64::from(st.visits);
            let id = crate::deep_advisor::action_id_for(&action);
            let e = acc.entry(id).or_insert_with(|| Acc {
                action: action.clone(),
                w_sum: 0.0,
                wq_sum: 0.0,
                wv_sum: 0.0,
                terms: Vec::new(),
            });
            e.w_sum += weight;
            e.wq_sum += weight * q;
            e.wv_sum += weight * f64::from(st.visits);
            e.terms.push((weight, q));
        }
    }
    let mut stats = Vec::with_capacity(acc.len());
    let mut q_variance = BTreeMap::new();
    for (id, e) in acc {
        if e.w_sum <= 0.0 {
            continue;
        }
        let q = e.wq_sum / e.w_sum;
        let visits = (e.wv_sum.round() as u32).max(1);
        let mut var = 0.0f64;
        for (weight, qk) in &e.terms {
            let p = weight / e.w_sum;
            let d = qk - q;
            var += p * d * d;
        }
        if e.terms.len() > 1 {
            q_variance.insert(id, var);
        }
        stats.push((e.action, ActionStats::new(visits, q * f64::from(visits))));
    }
    let baseline = if bw_sum > 0.0 {
        Some((b_sum / bw_sum).clamp(0.0, 1.0))
    } else {
        None
    };
    WeightedSideProgress {
        stats,
        baseline,
        q_variance,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use battle_core::models::battle_pet_spec::BattlePetSpec;
    use battle_core::models::battle_skill_spec::BattleSkillSpec;
    use battle_core::models::battle_state::BattleSide;
    use battle_core::models::pet_battle_state::PetBattleState;
    use crate::opponent_sampler::RandomOpponentSampler;
    use web_time::Duration;

    /// 多动作夹具：双方各 3 只精灵、首只带 3 个技能 ⇒ 我方 3 技 + 2 换人，敌方同理。
    fn job_state() -> BattleState {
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
                        pet("我方A", vec![skill("撞击", 40), skill("猛击", 50), skill("重压", 60)]),
                        pet("我方B", vec![skill("撞击", 40)]),
                        pet("我方C", vec![skill("撞击", 40)]),
                    ],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
                BattleSide {
                    pets: vec![
                        pet("敌方A", vec![skill("水枪", 40), skill("水炮", 50)]),
                        pet("敌方B", vec![skill("撞击", 40)]),
                        pet("敌方C", vec![skill("撞击", 40)]),
                    ],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
            ],
            turn: 1,
            ..Default::default()
        }
    }

    fn machine() -> MctsAgent {
        MctsAgent::new(
            Box::new(RandomOpponentSampler::new()),
            None,
            0,
            10,
            |_a, _t| 1.0,
        )
        .without_frontier_heuristics()
    }

    fn open_job(state: &BattleState, seed: u64) -> AdvisorSearchJob {
        AdvisorSearchJob::open(machine(), machine(), state, 0, 1, seed)
    }

    /// 两棵树的根层大小。打开不铺根层——要先跑满一个配比周期（两侧各完成首次迭代）
    /// 才会出现。
    fn root_layer_sizes(state: &BattleState) -> (usize, usize) {
        let mut probe = open_job(state, 11);
        probe.step(MY_ENEMY_ITERATION_RATIO.0 + MY_ENEMY_ITERATION_RATIO.1);
        let p = probe.progress();
        (p.my_stats.len(), p.enemy_stats.len())
    }

    /// 单动作夹具：双方各只有 1 只精灵、首只只带 1 个技能 ⇒ 两侧都只有 1 个合法动作。
    fn single_action_state() -> BattleState {
        let mut state = job_state();
        state.sides[0].pets.truncate(1);
        state.sides[0].pets[0].spec.skills.truncate(1);
        state.sides[1].pets.truncate(1);
        state.sides[1].pets[0].spec.skills.truncate(1);
        state
    }

    fn same_stats(
        a: &[(BattleAction, ActionStats)],
        b: &[(BattleAction, ActionStats)],
    ) -> bool {
        a.len() == b.len()
            && a.iter().zip(b.iter()).all(|((aa, sa), (ab, sb))| {
                aa == ab && sa.visits == sb.visits && sa.total_reward.to_bits() == sb.total_reward.to_bits()
            })
    }

    #[test]
    fn open_with_plan_bias_sets_my_root_prior_only() {
        let mut state = job_state();
        state.sides[0].pets[0].spec.skills[0].id = "7160430".to_string();
        let hint = PlanPriorHint {
            step_index: 1,
            goal: "setup_weather".to_string(),
            actions: vec![crate::team_plan::PlanPriorAction {
                kind: "skill".to_string(),
                ref_id: Some("7160430".to_string()),
                label: "技能「撞击」".to_string(),
            }],
            warnings: vec![],
            confidence: 1.0,
        };
        let job = AdvisorSearchJob::open_with_belief_and_plan(
            machine(),
            machine(),
            &state,
            0,
            1,
            7,
            None,
            Some(&hint),
        );
        let my_slots = job.my.worlds[0]
            .tree
            .as_ref()
            .and_then(|t| t.root_plan_prior_slots())
            .expect("我方树应有计划先验槽位");
        assert_eq!(my_slots.get(&0), Some(&1.0), "技能 0 槽位应被偏置");
        let enemy_slots = job.enemy.worlds[0]
            .tree
            .as_ref()
            .and_then(|t| t.root_plan_prior_slots());
        assert!(enemy_slots.is_none(), "敌方预测树不施加我方计划偏置");

        // 无提示 = 旧行为（两树均无计划先验）
        let plain = open_job(&state, 7);
        assert!(plain.my.worlds[0]
            .tree
            .as_ref()
            .and_then(|t| t.root_plan_prior_slots())
            .is_none());
    }

    #[test]
    fn plan_bias_increases_target_visits_and_does_not_force() {
        let mut state = job_state();
        state.sides[0].pets[0].spec.skills[0].id = "7160430".to_string();
        let hint = PlanPriorHint {
            step_index: 1,
            goal: "setup_weather".to_string(),
            actions: vec![crate::team_plan::PlanPriorAction {
                kind: "skill".to_string(),
                ref_id: Some("7160430".to_string()),
                label: "技能「撞击」".to_string(),
            }],
            warnings: vec![],
            confidence: 1.0,
        };
        let mut base = open_job(&state, 77);
        base.step(200);
        let mut biased = AdvisorSearchJob::open_with_belief_and_plan(
            machine(),
            machine(),
            &state,
            0,
            1,
            77,
            None,
            Some(&hint),
        );
        biased.step(200);
        let target = BattleAction::UseSkill {
            skill_index: 0,
            use_resonance: false,
            skill_choice: None,
        };
        let target_visits = |job: &AdvisorSearchJob| -> u32 {
            job.progress()
                .my_stats
                .iter()
                .filter(|(a, _)| *a == target)
                .map(|(_, s)| s.visits)
                .sum()
        };
        let base_v = target_visits(&base);
        let biased_v = target_visits(&biased);
        assert!(
            biased_v > base_v,
            "计划先验应让目标动作拿到更多真实模拟（base={base_v}, biased={biased_v}）"
        );
        // 软偏置不是硬决策：根层仍完整展开并访问全部动作，Q 账只来自真实模拟。
        let p = biased.progress();
        assert!(p.my_stats.len() >= 3, "根层动作表必须完整: {:?}", p.my_stats.len());
        assert!(
            p.my_stats.iter().all(|(_, s)| s.visits > 0),
            "不得因计划偏置跳过其它合法动作: {:?}",
            p.my_stats
        );
        let stats_sum: u32 = p.my_stats.iter().map(|(_, s)| s.visits).sum();
        assert_eq!(stats_sum, p.my_simulations, "根层访问总和=模拟数（无虚拟访问注入）");
    }

    /// ADR-460 P1 验收：同种子分 10 次 `step(100)` 与一次 `step(1000)`，根层统计逐值相等。
    #[test]
    fn step_split_equals_single_run() {
        let state = job_state();
        let mut once = open_job(&state, 460);
        assert_eq!(once.step(1000), 1000);
        let mut split = open_job(&state, 460);
        for _ in 0..10 {
            assert_eq!(split.step(100), 100);
        }
        let a = once.progress();
        let b = split.progress();
        assert!(same_stats(&a.my_stats, &b.my_stats), "我方根层统计必须逐值相等");
        assert!(same_stats(&a.enemy_stats, &b.enemy_stats), "敌方根层统计必须逐值相等");
        assert_eq!(a.my_baseline.map(f64::to_bits), b.my_baseline.map(f64::to_bits));
        assert_eq!(a.my_simulations, b.my_simulations);
        assert_eq!(a.enemy_simulations, b.enemy_simulations);
        assert_eq!(once.iterations(), split.iterations());

        // 不同种子 ⇒ 不同轨迹（夹具确有随机性）。特意取相邻种子 460 / 461：`from_seed`
        // 逐位保留种子，只差一位的决策点也不共享随机流。
        let mut other = open_job(&state, 461);
        other.step(1000);
        let c = other.progress();
        assert!(
            c.my_stats.iter().zip(a.my_stats.iter()).any(|((_, x), (_, y))| x.visits != y.visits),
            "不同种子（含相邻种子）应产生不同的访问分布"
        );
        assert!(
            c.enemy_stats.iter().zip(a.enemy_stats.iter()).any(|((_, x), (_, y))| x.visits != y.visits),
            "敌方树的随机流同样随决策点种子变化"
        );
    }

    /// 派生种子：只差最低位的两个决策点种子不得落到同一个 RNG 状态；同侧同种子稳定；
    /// 我方 / 敌方两条随机流互不相同。
    #[test]
    fn derived_seeds_do_not_collide_on_low_bit() {
        for base in [0u64, 1, 460, 461, u64::MAX - 1] {
            let s0 = derive_seed(base, SEED_TAG_MY);
            let s1 = derive_seed(base ^ 1, SEED_TAG_MY);
            assert_ne!(s0, s1, "决策点种子 {base} 与 {} 的派生种子必须不同", base ^ 1);
            assert_ne!(
                SimpleRng::from_seed(s0),
                SimpleRng::from_seed(s1),
                "决策点种子 {base} 与 {} 的随机流不得相同",
                base ^ 1
            );
            assert_eq!(derive_seed(base, SEED_TAG_MY), s0, "派生必须稳定");
        }
        assert_ne!(
            SimpleRng::from_seed(derive_seed(460, SEED_TAG_MY)),
            SimpleRng::from_seed(derive_seed(460, SEED_TAG_ENEMY)),
            "我方 / 敌方随机流必须独立"
        );
    }

    /// ADR-460 P1 验收：停止令牌置位后 `step` 不再增加计数；已搜到的统计仍可读。
    #[test]
    fn stop_token_freezes_counters() {
        let state = job_state();
        let mut job = open_job(&state, 7);
        assert_eq!(job.step(50), 50);
        let before = job.progress();
        job.stop();
        assert!(job.is_stopped());
        assert_eq!(job.step(50), 0);
        assert_eq!(job.iterations(), 50);
        let after = job.progress();
        assert!(after.stopped);
        assert!(same_stats(&before.my_stats, &after.my_stats));
        assert_eq!(after.my_simulations, before.my_simulations);
        assert_eq!(after.enemy_simulations, before.enemy_simulations);
    }

    /// ADR-460 P1 验收：树重建后根层访问数与累计回报不减，之后的 `step` 正常。
    #[test]
    fn tree_valve_keeps_root_stats_and_search_continues() {
        let state = job_state();
        let mut job = open_job(&state, 460);
        // 首次迭代：一次铺满我方根层，再加深 1 次。
        job.step(1);
        let laid = job.progress();
        assert!(laid.my_stats.len() >= 3, "根层已铺满：每个合法动作至少 1 次模拟");
        assert!(laid.my_stats.iter().all(|(_, s)| s.visits >= 1));
        // 阀值设得只比「根 + 根层子节点」略大，迫使反复重建。
        let (my_root, enemy_root) = root_layer_sizes(&state);
        job = job.with_tree_node_cap(my_root + enemy_root + 12);

        let mut last_visits = laid.my_root_visits;
        let mut last_reward = laid
            .my_stats
            .iter()
            .map(|(_, s)| s.total_reward)
            .sum::<f64>();
        for _ in 0..20 {
            job.step(20);
            let p = job.progress();
            assert!(p.my_root_visits >= last_visits, "根层访问数不得减少");
            let reward = p.my_stats.iter().map(|(_, s)| s.total_reward).sum::<f64>();
            assert!(reward >= last_reward, "根层累计回报不得减少");
            last_visits = p.my_root_visits;
            last_reward = reward;
        }
        let p = job.progress();
        assert!(p.rebuilds > 0, "应触发过内存安全阀");
        assert_eq!(p.my_root_visits, p.my_simulations, "每次模拟都回传到根");
        // 重建后根层仍是「全部合法动作、各带统计」。
        assert_eq!(p.my_stats.len(), laid.my_stats.len());
        assert!(p.my_stats.iter().all(|(_, s)| s.visits >= 1));
    }

    /// 进度快照（`progress_out`）带两棵树的节点数：阀前随搜索单调增长；阀后保持在
    /// 「根 + 根层 + 一次模拟的加深」量级内，同时根层访问数继续涨——P2-0 标定按
    /// 「节点数 ↔ wasm 线性内存字节数」采样，靠的就是这两个读数。
    #[test]
    fn progress_out_reports_node_counts_and_valve_bounds_them() {
        let state = job_state();
        let mut job = open_job(&state, 460);
        job.step(1);
        let laid = job.progress_out();
        // step(1) = 铺满根层后再加深 1 个节点（见 open 的文档），所以是 ≥ 而不是 ==。
        assert!(laid.my_node_count >= 1 + laid.my_actions.len(), "铺满根层后 ≥ 根 + 根层子节点");
        assert!(laid.enemy_node_count >= 1, "敌方树同样有根");

        let mut last = laid.my_node_count + laid.enemy_node_count;
        for _ in 0..3 {
            job.step(10);
            let p = job.progress_out();
            assert!(p.my_node_count + p.enemy_node_count > last, "阀前节点数单调增长");
            last = p.my_node_count + p.enemy_node_count;
        }

        let (my_root, enemy_root) = root_layer_sizes(&state);
        let cap = my_root + enemy_root + 4;
        job = job.with_tree_node_cap(cap);
        let visits_before = job.progress_out().my_root_visits;
        for _ in 0..10 {
            job.step(20);
        }
        let p = job.progress_out();
        assert!(p.rebuilds > 0, "应触发过内存安全阀");
        // 每棵树独立受同一个 cap 约束；一次模拟最多加深若干节点，故放宽到 cap + 64。
        assert!(p.my_node_count <= cap + 64, "我方树节点数被阀压住（{} > {cap}+64）", p.my_node_count);
        assert!(p.enemy_node_count <= cap + 64, "敌方树节点数被阀压住（{} > {cap}+64）", p.enemy_node_count);
        assert!(p.my_root_visits >= visits_before, "阀后根层访问数仍持续累积");
    }

    /// 内存安全阀对「根层只有 1 个合法动作」同样成立：节点到上限被反复重建后，那 1 个动作
    /// 的访问数与累计回报不减、每次模拟仍回传到根，搜索不中断。
    #[test]
    fn tree_valve_keeps_single_action_root_stats() {
        let state = single_action_state();
        let (my_root, enemy_root) = root_layer_sizes(&state);
        assert_eq!((my_root, enemy_root), (1, 1), "夹具两侧各只有 1 个合法动作");
        // 1v1、各 1 个技能的对局很短，单动作夹具的树本来就长不深：阀值压到「根 + 根层子节点
        // 再多 1 个」，逼它每次加深前都重建。
        let mut job = open_job(&state, 9).with_tree_node_cap(my_root + enemy_root + 1);

        let mut last_visits = 0;
        let mut last_reward = 0.0f64;
        for _ in 0..20 {
            job.step(20);
            let p = job.progress();
            assert_eq!(p.my_stats.len(), 1);
            let (_, s) = &p.my_stats[0];
            assert!(s.visits >= last_visits, "访问数不得减少");
            assert!(s.total_reward + 1e-9 >= last_reward, "累计回报不得减少");
            assert_eq!(p.my_root_visits, s.visits, "每次模拟都回传到根");
            last_visits = s.visits;
            last_reward = s.total_reward;
        }
        let p = job.progress();
        assert!(p.rebuilds > 0, "阀值应小到途中反复重建，否则本用例没覆盖到重建路径");
        assert!(p.my_root_visits > 1, "重建后搜索继续");
    }

    /// 迭代按配比在我方 / 敌方之间轮转（4 : 1）。两侧的首次迭代各要先铺满自己的根层，
    /// 所以配比在第二个周期上断言。
    #[test]
    fn iterations_rotate_by_ratio() {
        let state = job_state();
        let mut job = open_job(&state, 1);
        let period = MY_ENEMY_ITERATION_RATIO.0 + MY_ENEMY_ITERATION_RATIO.1;
        job.step(period);
        let first = job.progress();
        assert!(
            !first.enemy_stats.is_empty() && first.enemy_stats.iter().all(|(_, s)| s.visits >= 1),
            "敌方根层在该侧首次迭代前铺满"
        );
        job.step(period);
        let second = job.progress();
        assert_eq!(
            second.my_simulations - first.my_simulations,
            MY_ENEMY_ITERATION_RATIO.0,
            "一个周期内我方拿到的迭代数"
        );
        assert_eq!(
            second.enemy_simulations - first.enemy_simulations,
            MY_ENEMY_ITERATION_RATIO.1,
            "一个周期内敌方拿到的迭代数"
        );
    }

    /// 敌方无合法动作（被标记跳过的一侧）⇒ 敌方无树，迭代全部给我方，不空转。
    /// 我方根层在首次迭代里一次铺满：模拟数 = 根层动作数 + 迭代数。
    #[test]
    fn enemy_without_legal_actions_falls_back_to_my_side() {
        let mut state = job_state();
        state.sides[1].skip_to_end = true;
        let (my_root, _) = root_layer_sizes(&state);
        let mut job = open_job(&state, 3);
        assert!(job.progress().enemy_stats.is_empty());
        assert_eq!(job.step(10), 10);
        let p = job.progress();
        assert_eq!(p.my_simulations, my_root as u32 + 10, "首次迭代铺满我方根层，其后每次迭代 1 次模拟");
        assert_eq!(p.enemy_simulations, 0);
    }

    /// 打开不搜索：`open` 之后两棵树都没有模拟（不消耗随机数、不铺根层）——打开是 O(合法
    /// 动作数) 的操作，首个快照为空；根层留给该侧第一次推进。
    #[test]
    fn open_does_not_search() {
        let state = job_state();
        let job = open_job(&state, 460);
        let p = job.progress();
        assert!(p.my_stats.is_empty() && p.enemy_stats.is_empty(), "打开不铺根层");
        assert_eq!((p.my_simulations, p.enemy_simulations), (0, 0));
        assert!(p.my_baseline.is_none());
        assert_eq!(job.iterations(), 0);
    }

    /// 只有一个合法动作的一侧照常搜索（用户 2026-12-07 裁定：这类决策点显示真实胜率，不出
    /// 「唯一可用动作」文案）：`run_side_until` 铺完那 1 个动作后继续加深到到期，全部模拟落在
    /// 这一个动作上。截止时刻已过时与多动作局面相同——只铺不加深，恰好 1 次真实模拟
    /// （重构前这里直接返回占位值 `(visits=1, Q=1.0)`；现在基线有值而不是 None）。
    #[test]
    fn single_legal_action_side_keeps_searching_until_deadline() {
        let state = single_action_state();
        for side in [AdvisorSide::My, AdvisorSide::Enemy] {
            // 截止已过：只铺那 1 个动作，不加深。
            let mut job = open_job(&state, 460);
            assert_eq!(job.run_side_until(side, Instant::now()), 1, "{side:?} 截止已过：只铺不加深");
            let p = job.progress();
            let (stats, sims) = match side {
                AdvisorSide::My => (&p.my_stats, p.my_simulations),
                AdvisorSide::Enemy => (&p.enemy_stats, p.enemy_simulations),
            };
            assert_eq!(stats.len(), 1);
            assert_eq!(stats[0].1.visits, 1);
            assert_eq!(sims, 1);
            if side == AdvisorSide::My {
                assert!(p.my_baseline.is_some(), "真实模拟 ⇒ 基线有值（旧占位路径的基线是 None）");
            }

            // 窗口内：铺 1 次 + 继续加深，模拟数随窗口增长，且全部落在唯一的动作上。
            // 只断言下界（≥ 2 次模拟 = 至少加深过一次），不断言「跑满窗口」——重载下单次
            // 模拟变慢时窗口内能完成的模拟数本来就会变少。
            let mut job = open_job(&state, 460);
            let ran = job.run_side_until(side, Instant::now() + Duration::from_millis(1000));
            assert!(ran >= 2, "{side:?} 只有一个合法动作也应继续加深，实际模拟数 {ran}");
            let p = job.progress();
            let (stats, sims) = match side {
                AdvisorSide::My => (&p.my_stats, p.my_simulations),
                AdvisorSide::Enemy => (&p.enemy_stats, p.enemy_simulations),
            };
            assert_eq!(stats.len(), 1, "合法动作仍然只有 1 个");
            assert_eq!(stats[0].1.visits, sims, "全部模拟落在唯一的动作上");
            assert_eq!(u64::from(sims), ran);
        }
    }

    /// 同步导出的预算划分（与重构前一致）：`run_side_until` 只推进指定的一侧。我方窗口内
    /// 敌方树一次模拟都不消耗——连根层都还没铺；敌方窗口一开始就铺敌方根层。
    #[test]
    fn run_side_until_advances_only_its_side_and_lays_enemy_root_lazily() {
        let state = job_state();
        let mut job = open_job(&state, 5);
        let until = Instant::now() + Duration::from_millis(30);
        assert!(job.run_side_until(AdvisorSide::My, until) > 0);
        let p = job.progress();
        assert!(p.my_simulations > 0);
        assert_eq!(p.enemy_simulations, 0, "我方窗口内敌方树不得消耗模拟");
        assert!(p.enemy_stats.is_empty(), "敌方根层到敌方窗口才铺");
        let my_sims = p.my_simulations;

        let until = Instant::now() + Duration::from_millis(30);
        assert!(job.run_side_until(AdvisorSide::Enemy, until) > 0);
        let p = job.progress();
        assert!(!p.enemy_stats.is_empty());
        assert!(p.enemy_stats.iter().all(|(_, s)| s.visits >= 1), "已铺的敌方根层动作各至少 1 次访问");
        assert!(p.enemy_simulations > 0);
        assert_eq!(p.my_simulations, my_sims, "敌方窗口内我方树不得消耗模拟");
    }

    /// 分步不变性与切分方式无关：步长不是配比周期（5）的整数倍、且途中反复触发内存安全阀时，
    /// 「一次 1000 次」与「按 3 / 7 / 1 / 2 循环切分共 1000 次」的进度快照仍逐值相等
    /// （轮转计数跨 `step` 保存，安全阀在每次迭代前检查而不是在步边界检查）。
    #[test]
    fn step_split_invariance_holds_for_arbitrary_step_sizes_and_rebuilds() {
        let state = job_state();
        let (my_root, enemy_root) = root_layer_sizes(&state);
        let cap = my_root + enemy_root + 12;

        let mut once = open_job(&state, 11).with_tree_node_cap(cap);
        assert_eq!(once.step(1000), 1000);

        let mut split = open_job(&state, 11).with_tree_node_cap(cap);
        let pattern = [3u32, 7, 1, 2];
        let (mut total, mut i) = (0u32, 0usize);
        while total < 1000 {
            let want = pattern[i % pattern.len()].min(1000 - total);
            assert_eq!(split.step(want), want);
            total += want;
            i += 1;
        }

        let a = once.progress();
        let b = split.progress();
        assert!(same_stats(&a.my_stats, &b.my_stats), "我方根层统计必须与切分方式无关");
        assert!(same_stats(&a.enemy_stats, &b.enemy_stats), "敌方根层统计必须与切分方式无关");
        assert_eq!(a.my_baseline.map(f64::to_bits), b.my_baseline.map(f64::to_bits));
        assert_eq!(
            (a.my_simulations, a.enemy_simulations, a.rebuilds),
            (b.my_simulations, b.enemy_simulations, b.rebuilds),
            "模拟数与重建次数必须与切分方式无关"
        );
        assert!(a.rebuilds > 0, "阀值应小到途中反复重建，否则本用例没覆盖到重建路径");
    }

    /// 墙钟到期不是停止令牌：`run_side_until` 返回后作业仍未停止，`step` 可以继续推进
    /// （「搜索已结束」由调用方在装配时显式声明，作业自身不知道时间）。
    ///
    /// 铺根层不看钟（动作价值表必须全量）：截止时刻已过时仍然把根层铺满，只是不再加深。
    /// 已停止 / 该侧无树 ⇒ 0。
    #[test]
    fn run_side_until_expiry_does_not_set_stop_token() {
        let state = job_state();
        let (my_root, _) = root_layer_sizes(&state);
        assert!(my_root >= 2, "夹具我方根层须为多动作，否则本用例测不到「铺满不加深」");
        let mut job = open_job(&state, 9);
        let past = Instant::now();
        assert_eq!(
            job.run_side_until(AdvisorSide::My, past),
            my_root as u64,
            "截止时刻已过：根层仍铺满，且只铺不加深"
        );
        let p = job.progress();
        assert_eq!(p.my_stats.len(), my_root, "动作价值表必须全量");
        assert!(p.my_stats.iter().all(|(_, s)| s.visits == 1), "每个动作恰好 1 次模拟（未加深）");
        assert_eq!(p.my_simulations, my_root as u32);
        assert_eq!(p.enemy_simulations, 0, "只推进指定的一侧");
        assert!(!job.is_stopped());
        assert!(!p.stopped);
        // 之后无钟路径继续加深。
        let (my_n, enemy_n) = MY_ENEMY_ITERATION_RATIO;
        let steps = 2 * (my_n + enemy_n);
        assert_eq!(job.step(steps), steps, "墙钟到期后仍可继续搜索");
        let p = job.progress();
        assert_eq!(p.my_stats.len(), my_root);
        assert_eq!(p.my_simulations, my_root as u32 + 2 * my_n, "两个周期内我方拿到的迭代数");
        assert!(!job.is_stopped());

        let until = Instant::now() + Duration::from_millis(10);
        job.stop();
        assert_eq!(job.run_side_until(AdvisorSide::My, until), 0, "停止令牌置位后不再推进");

        let mut state = job_state();
        state.sides[1].skip_to_end = true;
        let mut job = open_job(&state, 9);
        assert_eq!(job.run_side_until(AdvisorSide::Enemy, until), 0, "无树的一侧返回 0");
    }

    // ─────────────────────── ADR-487 信念多世界作业用例 ───────────────────────

    use crate::perception::belief::world_domain::{
        BeliefDomainFormInput, BeliefDomainInput, BELIEF_DOMAIN_SCHEMA,
    };
    use crate::perception::belief::world_search::{
        AdvisorBeliefHostConfig, BeliefObservationTracker, BeliefVisibilityPolicy,
    };
    use battle_core::models::battle_pet_spec::PetStatsSpec;

    /// 信念夹具：双方各 3 只、完整形态/技能域；对手 3 槽在协议名单口径下全揭示。
    fn belief_fixture() -> (BattleState, Arc<BeliefWorldDomain>) {
        let skill = |name: &str, power: i32| BattleSkillSpec {
            id: name.to_string(),
            name: name.to_string(),
            power,
            r#type: "normal".to_string(),
            category: "physical".to_string(),
            energy_cost: 1,
            counter_type: "none".to_string(),
            ..Default::default()
        };
        let stats = PetStatsSpec {
            hp: 100,
            attack: 100,
            magic_attack: 100,
            defense: 100,
            magic_defense: 100,
            speed: 100,
        };
        let base_stats = PetStatsSpec {
            hp: 60,
            attack: 60,
            magic_attack: 60,
            defense: 60,
            magic_defense: 60,
            speed: 60,
        };
        let pet = |name: &str, form_uid: &str, skill_names: &[&str]| {
            let spec = BattlePetSpec {
                id: format!("id-{name}"),
                name: name.to_string(),
                form_uid: Some(form_uid.to_string()),
                types: vec!["normal".to_string()],
                level: 60,
                skills: skill_names.iter().map(|n| skill(n, 50)).collect(),
                stats,
                base_stats,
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
        let state = BattleState {
            sides: vec![
                BattleSide {
                    pets: vec![
                        pet("我方A", "uid-my-a", &["撞击", "猛击", "重压"]),
                        pet("我方B", "uid-my-b", &["撞击"]),
                        pet("我方C", "uid-my-c", &["撞击"]),
                    ],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
                BattleSide {
                    pets: vec![
                        pet("敌方A", "uid-en-a", &["水枪", "水炮"]),
                        pet("敌方B", "uid-en-b", &["撞击"]),
                        pet("敌方C", "uid-en-c", &["撞击"]),
                    ],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
            ],
            turn: 2,
            natural_round: 2,
            ..Default::default()
        };
        let forms = vec![
            ("我方A", "uid-my-a", vec!["撞击", "猛击", "重压"]),
            ("我方B", "uid-my-b", vec!["撞击"]),
            ("我方C", "uid-my-c", vec!["撞击"]),
            ("敌方A", "uid-en-a", vec!["水枪", "水炮", "咬碎", "护盾"]),
            ("敌方B", "uid-en-b", vec!["撞击", "咬碎"]),
            ("敌方C", "uid-en-c", vec!["撞击", "护盾"]),
        ]
        .into_iter()
        .map(|(species, uid, learn)| BeliefDomainFormInput {
            form_uid: uid.to_string(),
            species: species.to_string(),
            base_stats: [60, 60, 60, 60, 60, 60],
            types: vec!["normal".to_string()],
            trait_name: None,
            trait_candidates: Vec::new(),
            learnable_skills: learn.iter().map(|s| s.to_string()).collect(),
        })
        .collect();
        let skills = ["撞击", "猛击", "重压", "水枪", "水炮", "咬碎", "护盾"]
            .iter()
            .map(|n| skill(n, 50))
            .collect();
        let input = BeliefDomainInput {
            schema: BELIEF_DOMAIN_SCHEMA.to_string(),
            version: "job-test-domain-v1".to_string(),
            forms,
            skills,
        };
        let domain = Arc::new(BeliefWorldDomain::from_input(&input).expect("夹具域合法"));
        (state, domain)
    }

    fn protocol_visibility(state: &BattleState) -> ObservedVisibility {
        let mut tracker = BeliefObservationTracker::new(BeliefVisibilityPolicy::ProtocolRoster);
        tracker.observe_state(state, 0);
        tracker.visibility()
    }

    fn belief_setup(
        domain: Option<Arc<BeliefWorldDomain>>,
        k: u32,
        visibility: ObservedVisibility,
    ) -> AdvisorBeliefSetup {
        AdvisorBeliefSetup {
            world: BeliefWorldConfig {
                k,
                max_lineup_hypotheses: 8,
            },
            domain,
            prior: None,
            visibility,
            anchors: VersionAnchors::default(),
            decision_kind: DecisionKind::ActionSelection,
            revision: 0,
            enemy_model: None,
            team_belief: None,
            observed_stat_candidates: Vec::new(),
        }
    }

    fn open_belief_job(
        state: &BattleState,
        seed: u64,
        setup: AdvisorBeliefSetup,
    ) -> AdvisorSearchJob {
        AdvisorSearchJob::open_with_belief(
            machine(),
            machine(),
            state,
            0,
            1,
            seed,
            Some(setup),
        )
    }

    /// ADR-487 / DBT-AI-003 ② / DBT-AI-004 ④：`AdvisorBeliefSetup.revision` 与
    /// `anchors` 必须进入 `belief_snapshot.identity`、公开决策种子与进度输出（建议 /
    /// 作业进度 JSON 透出）；revision 变化 ⇒ 种子与快照哈希变化；同输入确定性不变。
    #[test]
    fn belief_progress_exposes_revision_and_anchors_and_seed_tracks_revision() {
        let (state, domain) = belief_fixture();
        let vis = protocol_visibility(&state);
        let anchors = VersionAnchors {
            engine_rev: "loy-test".into(),
            rules_hash: "0123456789abcdef".into(),
            db_hash: "domain-test-v1".into(),
            prior_version: Some("prior_bundle/v1:gen".into()),
            calibration_version: None,
        };
        let setup = |revision: u32| {
            let mut s = belief_setup(Some(domain.clone()), 3, vis.clone());
            s.anchors = anchors.clone();
            s.revision = revision;
            s
        };
        let job0 = open_belief_job(&state, 460, setup(0));
        let job2 = open_belief_job(&state, 460, setup(2));
        let job2b = open_belief_job(&state, 460, setup(2));
        let p0 = job0.belief_progress().expect("K=3 有信念进度").clone();
        let p2 = job2.belief_progress().expect("K=3 有信念进度").clone();
        let p2b = job2b.belief_progress().expect("K=3 有信念进度").clone();
        assert_eq!(p0.decision_revision, 0);
        assert_eq!(p2.decision_revision, 2);
        assert_eq!(p0.anchors, anchors);
        assert_eq!(p2.anchors, anchors);
        assert_eq!(p0.snapshot_hash.len(), 16);
        assert_ne!(
            p0.snapshot_hash, p2.snapshot_hash,
            "revision 变化必须改变 belief snapshot 哈希（identity.revision 入哈希）"
        );
        assert_ne!(
            p0.public_decision_seed, p2.public_decision_seed,
            "revision 必须参与公开决策种子派生（修订点重采样）"
        );
        assert_eq!(p2.snapshot_hash, p2b.snapshot_hash, "同 input 确定性不变");

        let v = serde_json::to_value(job2.progress_out()).expect("进度可序列化");
        assert_eq!(v["belief"]["decision_revision"], 2);
        assert_eq!(v["belief"]["anchors"]["rules_hash"], "0123456789abcdef");
        assert_eq!(v["belief"]["anchors"]["db_hash"], "domain-test-v1");
        assert_eq!(v["belief"]["anchors"]["engine_rev"], "loy-test");
        assert_eq!(
            v["belief"]["anchors"]["prior_version"],
            "prior_bundle/v1:gen"
        );
    }

    /// ADR-478 I2 / ADR-504：`AdvisorBeliefSetup.observed_stat_candidates` 进入信念快照并
    /// 约束世界采样（快照哈希与世界哈希变化；无回退；同输入确定性）。
    #[test]
    fn belief_job_applies_observed_stat_candidates_to_snapshot_and_worlds() {
        use crate::perception::belief::stat_candidates::{
            ObservedNatureDirection, ObservedSlotStatCandidates, ObservedStatCandidate,
            ObservedStatKind,
        };
        let (state, domain) = belief_fixture();
        let vis = protocol_visibility(&state);
        let base_job = open_belief_job(
            &state,
            460,
            belief_setup(Some(domain.clone()), 3, vis.clone()),
        );
        let base_progress = base_job.belief_progress().expect("K=3 信念进度").clone();

        let cand = ObservedSlotStatCandidates {
            slot: 0,
            by_stat: vec![(
                ObservedStatKind::Attack,
                vec![ObservedStatCandidate {
                    iv: 0,
                    direction: ObservedNatureDirection::Neutral,
                }],
            )],
        };
        let mut setup = belief_setup(Some(domain.clone()), 3, vis.clone());
        setup.observed_stat_candidates = vec![cand.clone()];
        let job = open_belief_job(&state, 460, setup);
        let progress = job.belief_progress().expect("K=3 信念进度").clone();
        assert_eq!(progress.fallback_reason, None);
        assert_eq!(progress.worlds_used, 3);
        assert_ne!(
            base_progress.snapshot_hash, progress.snapshot_hash,
            "观测候选收窄区间必须进入快照内容哈希"
        );
        assert_ne!(
            base_progress.world_hashes, progress.world_hashes,
            "收窄区间必须约束世界采样（世界哈希应变化）"
        );

        let mut setup2 = belief_setup(Some(domain), 3, vis);
        setup2.observed_stat_candidates = vec![cand];
        let job2 = open_belief_job(&state, 460, setup2);
        let progress2 = job2.belief_progress().expect("K=3 信念进度").clone();
        assert_eq!(progress.snapshot_hash, progress2.snapshot_hash);
        assert_eq!(progress.world_hashes, progress2.world_hashes);
    }

    #[test]
    fn belief_job_expands_dual_trees_k_worlds_and_reports_observability() {
        let (state, domain) = belief_fixture();
        let vis = protocol_visibility(&state);
        // 未启用（旧单世界）时进度 JSON 形状不变（不含 belief 键）。
        let disabled_json =
            serde_json::to_string(&open_job(&state, 460).progress_out()).expect("进度可序列化");
        assert!(
            !disabled_json.contains("\"belief\""),
            "未启用时 progress JSON 不得出现 belief 键: {disabled_json}"
        );
        let job1 = open_belief_job(&state, 460, belief_setup(Some(domain.clone()), 1, vis.clone()));
        let mut job3 = open_belief_job(&state, 460, belief_setup(Some(domain.clone()), 3, vis));

        // K=3：我方建议树与敌方预测树各 3 棵世界树（双树同一批世界）；K=1：单世界 1 棵。
        assert_eq!(job1.my.worlds.len(), 1);
        assert_eq!(job1.enemy.worlds.len(), 1);
        assert_eq!(job3.my.worlds.len(), 3, "我方建议树应展开 K 个世界");
        assert_eq!(job3.enemy.worlds.len(), 3, "敌方预测树必须同样多世界");
        assert!(job3.my.worlds.iter().all(|w| w.tree.is_some()));
        assert!(job3.enemy.worlds.iter().all(|w| w.tree.is_some()));
        assert_eq!(
            job3.tree_node_cap(),
            (TREE_NODE_CAP_DEFAULT / 3).max(1),
            "多世界树数 2K：单棵内存阀按 K 等比缩小（总内存高水位不放大）"
        );
        assert_eq!(job1.tree_node_cap(), TREE_NODE_CAP_DEFAULT);
        let w = job3.my.worlds[0].weight;
        assert!(job3.my.worlds.iter().all(|x| (x.weight - w).abs() < 1e-9));
        assert!((job3.my.worlds.iter().map(|x| x.weight).sum::<f64>() - 1.0).abs() < 1e-9);

        let p1 = job1.belief_progress().expect("K=1 有信念进度").clone();
        let p3 = job3.belief_progress().expect("K=3 有信念进度").clone();
        assert_eq!(p3.belief_source, BELIEF_WORLD_SCHEMA);
        assert_eq!(p3.fallback_reason, None);
        assert_eq!(p3.k_requested, 3);
        assert_eq!(p3.worlds_used, 3);
        assert_eq!(p3.world_hashes.len(), 3);
        assert_eq!(p3.world_weights.len(), 3);
        assert!((p3.effective_worlds - 3.0).abs() < 1e-9, "无先验/无阵容假设时权重均匀");
        assert!((p3.max_world_weight - 1.0 / 3.0).abs() < 1e-9);
        assert_eq!(p1.effective_worlds, 1.0);
        assert_eq!(p1.k_requested, 1);
        assert_eq!(p1.worlds_used, 1);
        assert_ne!(p1.effective_worlds, p3.effective_worlds, "effective_worlds 随 K 变化");

        // 推进后两侧根层均有统计；每个世界树都分到过迭代（预算轮转均分，不放大）。
        assert_eq!(job3.step(240), 240);
        let prog = job3.progress();
        assert!(!prog.my_stats.is_empty(), "我方加权根层统计非空");
        assert!(!prog.enemy_stats.is_empty(), "敌方预测树加权根层统计非空");
        assert!(
            job3.my.worlds.iter().all(|x| x.tree.as_ref().unwrap().simulations() > 0),
            "每个我方世界树都被推进"
        );
        assert!(
            job3.enemy.worlds.iter().all(|x| x.tree.as_ref().unwrap().simulations() > 0),
            "每个敌方世界树都被推进"
        );
        let bp = prog.belief.clone().expect("progress 带 belief 块");
        assert!(!bp.my_action_q_variance.is_empty(), "多世界应报世界间 Q 方差");
        assert!(bp.my_action_q_variance.values().all(|v| v.is_finite() && *v >= 0.0));
        let out = job3.progress_out();
        assert!(out.belief.is_some(), "progress_out 透出 belief（宿主 JSON 消费）");
        assert_eq!(out.iterations, 240);
        assert!(out.my_actions.iter().all(|a| a.visits >= 1));
        assert!(out.my_baseline.is_some() && out.my_baseline.unwrap() >= 0.0);
        // 单世界（K=1）走直通统计：不产生世界间方差条目。
        let mut job1 = job1;
        job1.step(40);
        let p = job1.progress();
        assert!(p.belief.unwrap().my_action_q_variance.is_empty());
        assert!(!p.my_stats.is_empty());
    }

    /// 多世界 + 内存安全阀重建组合：每棵世界树各自受 cap 约束，重建后根层统计仍可融合、
    /// belief 块仍完整；停止令牌冻结多世界作业。
    #[test]
    fn belief_job_memory_valve_rebuilds_across_worlds() {
        let (state, domain) = belief_fixture();
        let vis = protocol_visibility(&state);
        let mut job = open_belief_job(&state, 460, belief_setup(Some(domain), 3, vis))
            .with_tree_node_cap(6);
        assert_eq!(job.step(120), 120);
        let p = job.progress();
        assert!(p.rebuilds > 0, "小阀值应触发多世界重建");
        assert!(!p.my_stats.is_empty() && !p.enemy_stats.is_empty());
        assert_eq!(p.belief.as_ref().unwrap().worlds_used, 3);
        assert!(p.my_stats.iter().all(|(_, s)| s.visits >= 1));
        let out = job.progress_out();
        assert!(out.belief.is_some());
        // 三棵世界树各自受 cap + 一次模拟加深余量约束（截断上界放宽到 64）。
        assert!(out.my_node_count <= 3 * (6 + 64), "my nodes={}", out.my_node_count);
        assert!(out.enemy_node_count <= 3 * (6 + 64), "enemy nodes={}", out.enemy_node_count);
        job.stop();
        assert_eq!(job.step(10), 0);
    }

    #[test]
    fn belief_job_same_seed_replays_identically() {
        let (state, domain) = belief_fixture();
        let vis = protocol_visibility(&state);
        let run = || {
            let mut job = open_belief_job(
                &state,
                777,
                belief_setup(Some(domain.clone()), 3, vis.clone()),
            );
            job.step(137);
            let out = job.progress_out();
            serde_json::to_string(&out).expect("序列化进度")
        };
        let a = run();
        let b = run();
        assert_eq!(a, b, "同种子同输入的分步搜索进度必须逐字段一致");
    }

    #[test]
    fn belief_job_fallback_is_explicit_and_does_not_block_advice() {
        let (state, domain) = belief_fixture();
        let vis = protocol_visibility(&state);

        // 缺域 ⇒ fallback_single_world + domain_missing，但仍可推进出根层统计。
        let mut job = open_belief_job(&state, 11, belief_setup(None, 3, vis.clone()));
        let bp = job.belief_progress().expect("回退也有显式信念进度").clone();
        assert_eq!(bp.belief_source, "fallback_single_world");
        assert_eq!(bp.fallback_reason.as_deref(), Some("domain_missing"));
        assert_eq!(bp.effective_worlds, 1.0);
        assert_eq!(bp.worlds_used, 0);
        assert_eq!(bp.k_requested, 3);
        assert_eq!(job.my.worlds.len(), 1);
        job.step(40);
        assert!(!job.progress().my_stats.is_empty(), "回退路径仍产出建议所需统计");

        // K 非法 ⇒ 显式配置原因码回退。
        let job = open_belief_job(&state, 11, belief_setup(Some(domain), 0, vis));
        let bp = job.belief_progress().expect("回退有进度").clone();
        assert_eq!(bp.belief_source, "fallback_single_world");
        assert!(
            bp.fallback_reason
                .as_deref()
                .unwrap_or_default()
                .contains("belief_world_k_out_of_range"),
            "reason={:?}",
            bp.fallback_reason
        );
    }

    /// observed 红线：同公开观测、不同隐藏真值（敌方未揭示技能不同）⇒ 世界采样分布逐字段相同。
    #[test]
    fn belief_job_world_sampling_depends_only_on_public_observation() {
        let (state_a, domain) = belief_fixture();
        let mut state_b = state_a.clone();
        // 只改对手隐藏技能真值（公开观测：协议名单只揭示物种/形态，尚未有任何施放史）。
        state_b.sides[1].pets[0].spec.skills = vec![BattleSkillSpec {
            id: "咬碎".to_string(),
            name: "咬碎".to_string(),
            power: 50,
            r#type: "normal".to_string(),
            category: "physical".to_string(),
            energy_cost: 1,
            counter_type: "none".to_string(),
            ..Default::default()
        }];
        let vis = protocol_visibility(&state_a);
        assert_eq!(vis, protocol_visibility(&state_b), "公开观测一致");
        let ja = open_belief_job(&state_a, 460, belief_setup(Some(domain.clone()), 3, vis.clone()));
        let jb = open_belief_job(&state_b, 460, belief_setup(Some(domain), 3, vis));
        let pa = ja.belief_progress().unwrap();
        let pb = jb.belief_progress().unwrap();
        assert_eq!(pa.public_decision_seed, pb.public_decision_seed, "公开决策种子不得含隐藏真值");
        assert_eq!(pa.snapshot_hash, pb.snapshot_hash, "公开观测相同 ⇒ 信念快照哈希相同");
        assert_eq!(pa.world_hashes, pb.world_hashes, "隐藏真值不得改变世界采样");
        assert_eq!(pa.world_weights, pb.world_weights);
    }

    #[test]
    fn advisor_belief_host_config_defaults_and_validation() {
        let def = AdvisorBeliefHostConfig::from_json("{}").expect("缺省配置合法");
        assert!(!def.enabled, "默认关闭（旧行为不变）");
        assert_eq!(def.k, 3);
        assert_eq!(def.visibility_policy, BeliefVisibilityPolicy::ProtocolRoster);
        assert!(def.use_prior);

        let cfg = AdvisorBeliefHostConfig::from_json(
            r#"{"enabled":true,"k":4,"visibility_policy":"opponent_active_only_conservative"}"#,
        )
        .expect("显式配置合法");
        assert!(cfg.enabled);
        assert_eq!(cfg.k, 4);
        assert_eq!(
            cfg.visibility_policy,
            BeliefVisibilityPolicy::ActiveOnlyConservative
        );

        assert!(AdvisorBeliefHostConfig::from_json(r#"{"k":0}"#).is_err());
        assert!(AdvisorBeliefHostConfig::from_json(r#"{"k":33}"#).is_err());
        assert!(AdvisorBeliefHostConfig::from_json("{oops").is_err());
    }
}
