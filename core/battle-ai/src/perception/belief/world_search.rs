//! ADR-487 Batch B · 信念多世界搜索接入（观测跟踪 + 加权根值 + 可观测统计）。
//!
//! ## 当前实际实现效果
//! - **观测跟踪** `BeliefObservationTracker`：只累积**公开可观测**信息（协议名单/在场物种与
//!   形态、施放史技能槽、对手动作类型），构建 `ObservedVisibility`；隐藏真值（未揭示配置、
//!   未观测生命）不进入信念输入（ADR-140 / ADR-179 / L1-020）。
//! - **多世界加权根值**：每个决策点（`belief_snapshot` 重建后）调用 `sample_belief_worlds`
//!   采样 K 个世界 → 逐世界物化对手视图状态 `materialize_world_state` → 每世界独立
//!   `MctsAgent`（复用既有树结构/预算机制，**不重写 MCTS 树**）→ 按动作 id 对齐后
//!   `Q(a) = Σ_k w_k·q_k(a)` 加权融合，并报告世界间方差；
//! - **预算口径不变**：总迭代预算在 K 个世界间均分（每个世界 `total/K` + 余数分摊），
//!   不放大搜索预算（ADR-460 D2）；`K=1` 即单世界信念搜索（与多世界同代码路径对照）。
//! - **确定性**：世界种子由 `derive(decision_seed, world_index)` 派生；每世界 MctsAgent 以
//!   派生种子进入既有种子态迭代预算路径 → 同 seed 重放逐值一致；动作排序按
//!   `(加权 Q, 加权访问数, action_id)` 确定平局，不依赖 HashMap 迭代序。
//! - **回退**：快照损坏/版本不匹配/缺域等 → `fallback_single_world` 跑单世界旧行为并留
//!   原因码（`fallback_reason`），不阻塞建议（ADR-487 D2.7）。
//! - **可观测**：`BeliefSearchAccumulator` 累计 effective_worlds（均值/最小/最大）、
//!   世界权重组、假设分布、回退次数与原因、降级原因计数 → 供进度/报告消费。
//!
//! 合规：✅ L1-016 / L1-018 / L1-019 / L1-020 / ADR-140 / ADR-179；F8 / F12。

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

use serde::{Deserialize, Serialize};

use battle_core::models::battle_action::BattleAction;
use battle_core::models::battle_state::BattleState;

use crate::action_pruner::ActionPruner;
use crate::enemy_model::EnemyModel;
use crate::mcts_agent::{tree_type_resolver, ActionStats, MctsAgent, PolicyMaskPolicy, PolicyPrior};
use crate::opponent_sampler::RandomOpponentSampler;
use crate::rollout_policy::{HeuristicRolloutPolicy, RandomRolloutPolicy, RolloutPolicy};
use crate::value_network::{PolicyNetClient, ValueNetFeatureMode};

use super::prior_bundle::PriorBundle;
use super::snapshot::{
    build_belief_snapshot, BeliefSnapshot, BeliefSnapshotInput, DecisionKind, ObservedVisibility,
    VersionAnchors,
};
use super::team_belief::TeamBelief;
use super::world_sampler::{
    materialize_world_state, sample_belief_worlds, BeliefWorldConfig, BeliefWorldDomain,
    LineupHypothesisOut, BELIEF_WORLD_SCHEMA,
};

/// 观测可见性策略（评测/产品可配置；默认协议名单口径）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum BeliefVisibilityPolicy {
    /// 协议真值口径：双方 6 槽物种名单在开局即可见（协议开局名单帧）；
    /// 形态/技能/特性按在场与施放史逐步揭示；未揭示槽位配置由信念世界采样填充。
    #[serde(rename = "protocol_roster_v1", alias = "protocol_roster")]
    ProtocolRoster,
    /// 保守口径（Batch A `opponent_active_only_conservative`）：仅当前出战槽可见；
    /// 后备物种由阵容假设先验（PriorBundle 模板）/边际先验/域均匀采样。
    #[serde(
        rename = "opponent_active_only_conservative",
        alias = "active_only_conservative"
    )]
    ActiveOnlyConservative,
}

fn default_belief_k() -> u32 {
    3
}

fn default_lineup_budget() -> usize {
    super::world_sampler::DEFAULT_MAX_LINEUP_HYPOTHESES
}

fn default_true() -> bool {
    true
}

/// 产品军师作业的信念多世界宿主配置（`advisor_belief_config/v1` JSON；wasm/FFI 共用）。
///
/// 默认 `enabled = false`：不配置 = 旧单世界行为不变（回滚位）。宿主显式开启后，
/// 合法域 / 先验缺失均按显式回退/降级处理（不阻塞建议，L1-019）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AdvisorBeliefHostConfig {
    #[serde(default)]
    pub enabled: bool,
    /// 世界数 K（1..=MAX_WORLDS；缺省 3，CORR-BATTLE-094 默认口径）。
    #[serde(default = "default_belief_k")]
    pub k: u32,
    /// 阵容假设候选上限（预算参数）。
    #[serde(default = "default_lineup_budget")]
    pub max_lineup_hypotheses: usize,
    /// 观测可见性策略（缺省协议名单口径）。
    #[serde(default = "default_visibility_policy")]
    pub visibility_policy: BeliefVisibilityPolicy,
    /// 是否消费 `PriorStore` 先验包（缺省 true；无包时采样器显式降级 uniform）。
    #[serde(default = "default_true")]
    pub use_prior: bool,
}

fn default_visibility_policy() -> BeliefVisibilityPolicy {
    BeliefVisibilityPolicy::ProtocolRoster
}

impl Default for AdvisorBeliefHostConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            k: default_belief_k(),
            max_lineup_hypotheses: default_lineup_budget(),
            visibility_policy: BeliefVisibilityPolicy::ProtocolRoster,
            use_prior: true,
        }
    }
}

impl AdvisorBeliefHostConfig {
    /// 解析宿主配置 JSON（缺省字段按默认；非法 K 明确报错）。
    pub fn from_json(raw: &str) -> Result<Self, String> {
        let cfg: Self = serde_json::from_str(raw)
            .map_err(|e| format!("advisor_belief_config_json_invalid: {e}"))?;
        cfg.world_config().validate()?;
        Ok(cfg)
    }

    pub fn world_config(&self) -> BeliefWorldConfig {
        BeliefWorldConfig {
            k: self.k,
            max_lineup_hypotheses: self.max_lineup_hypotheses.max(1),
        }
    }
}

impl BeliefVisibilityPolicy {
    pub fn as_str(self) -> &'static str {
        match self {
            BeliefVisibilityPolicy::ProtocolRoster => "protocol_roster_v1",
            BeliefVisibilityPolicy::ActiveOnlyConservative => "opponent_active_only_conservative",
        }
    }
}

/// 多世界搜索配置（K / 预算 / rollout / 可见性策略）。
#[derive(Debug, Clone, PartialEq)]
pub struct BeliefSearchConfig {
    pub world: BeliefWorldConfig,
    /// 总迭代预算（跨 K 世界均分；不按 K 放大，ADR-460 D2 零预算口径不变）。
    pub iterations: u32,
    pub rollout_turns: u32,
    pub heuristic_rollout: bool,
    /// 前置启发式（击杀优先/紧急换人）开关；军师/校准口径默认关。
    pub frontier_heuristics: bool,
    pub visibility_policy: BeliefVisibilityPolicy,
}

impl Default for BeliefSearchConfig {
    fn default() -> Self {
        Self {
            world: BeliefWorldConfig::default(),
            iterations: 100,
            rollout_turns: 20,
            heuristic_rollout: true,
            frontier_heuristics: false,
            visibility_policy: BeliefVisibilityPolicy::ProtocolRoster,
        }
    }
}

/// 信念世界搜索的可选根层 policy 先验配置（RM-AI-021 observed-consistent 强搜索）。
///
/// 每个信念世界独立构造一份 `PolicyPrior`（PUCT 根层先验，ADR-511 S0：只进选择
/// 公式、不写 visits/total_reward）；先验特征按 `features_mode` 编码——评测/军师
/// 侧用 `Observed` + 同一根曝光快照（不读隐藏真值）；世界状态本身由
/// `sample_belief_worlds` 从公开观测采样。缺省 None ⇒ 既有行为逐字节不变。
pub struct BeliefPolicyPriorConfig {
    pub client: Arc<dyn PolicyNetClient + Send + Sync>,
    pub pruner: ActionPruner,
    pub mask_policy: PolicyMaskPolicy,
    pub prior_weight: f64,
    pub features_mode: ValueNetFeatureMode,
    /// 观测口径的根层公开曝光快照（`[侧][宠槽 0..9][前4技能槽]`），与 `PolicyPrior` 同义。
    pub reveal: [[[bool; 4]; 9]; 2],
}

/// 观测跟踪器：只记录公开可观测信息（协议/引擎公开事实），不读隐藏真值。
#[derive(Debug, Clone)]
pub struct BeliefObservationTracker {
    policy: BeliefVisibilityPolicy,
    roster_seeded: bool,
    revealed_slots: BTreeSet<usize>,
    skill_slots: BTreeMap<usize, BTreeMap<usize, String>>,
    revealed_traits: BTreeMap<usize, String>,
    form_uids: BTreeMap<usize, String>,
    active_basics_visible: bool,
    enemy_model: EnemyModel,
}

impl BeliefObservationTracker {
    pub fn new(policy: BeliefVisibilityPolicy) -> Self {
        Self {
            policy,
            roster_seeded: false,
            revealed_slots: BTreeSet::new(),
            skill_slots: BTreeMap::new(),
            revealed_traits: BTreeMap::new(),
            form_uids: BTreeMap::new(),
            active_basics_visible: false,
            enemy_model: EnemyModel::new(),
        }
    }

    /// 决策点公开事实观测：对手当前出战槽（物种/形态/在场）可见；协议名单口径下首次
    /// 观测时播种对手全部非占位槽位的物种名单。
    pub fn observe_state(&mut self, state: &BattleState, observer_side: usize) {
        let opp = 1usize.wrapping_sub(observer_side);
        let Some(side) = state.sides.get(opp) else {
            return;
        };
        if self.policy == BeliefVisibilityPolicy::ProtocolRoster && !self.roster_seeded {
            self.roster_seeded = true;
            for (slot, pet) in side.pets.iter().enumerate() {
                if !pet.is_placeholder {
                    self.revealed_slots.insert(slot);
                }
            }
        }
        if let Some(pet) = side.pets.get(side.current_idx) {
            if !pet.is_placeholder {
                self.revealed_slots.insert(side.current_idx);
                if let Some(uid) = pet.spec.form_uid.as_ref().filter(|s| !s.is_empty()) {
                    self.form_uids
                        .insert(side.current_idx, uid.clone());
                }
                self.active_basics_visible = true;
            }
        }
    }

    /// 公开施放事件：记录对手在 [slot] 的 [face_index] 号位施放了 [skill_name]（保留号位）。
    pub fn observe_cast(&mut self, slot: usize, face_index: usize, skill_name: &str) {
        if skill_name.is_empty() {
            return;
        }
        self.revealed_slots.insert(slot);
        if face_index < 4 {
            self.skill_slots
                .entry(slot)
                .or_default()
                .insert(face_index, skill_name.to_string());
        }
    }

    /// 公开动作类型观测（EnemyModel 倾向/习惯账本；不读技能真值）。
    pub fn observe_opponent_action(&mut self, action: &BattleAction) {
        let kind = EnemyModel::kind_of(action);
        self.enemy_model
            .observe_kind(kind, format!("observed:{}", kind.name()));
    }

    pub fn enemy_model(&self) -> &EnemyModel {
        &self.enemy_model
    }

    /// 当前可见性（`ObservedVisibility`；不含隐藏真值）。
    pub fn visibility(&self) -> ObservedVisibility {
        let mut vis = ObservedVisibility::default();
        vis.enemy_revealed_slots = self.revealed_slots.clone();
        vis.enemy_revealed_skill_slots = self.skill_slots.clone();
        for (slot, slots) in &self.skill_slots {
            let set: BTreeSet<String> = slots.values().cloned().collect();
            if !set.is_empty() {
                vis.enemy_revealed_skills.insert(*slot, set);
            }
        }
        vis.enemy_revealed_traits = self.revealed_traits.clone();
        vis.enemy_revealed_form_uids = self.form_uids.clone();
        vis.enemy_active_basics_visible = self.active_basics_visible;
        vis
    }
}

/// 单个动作的多世界加权根值。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BeliefActionValueOut {
    pub action_id: String,
    /// 世界加权平均 Q（仅对该动作在对应世界有统计的世界加权并重归一）。
    pub q: f64,
    /// 世界加权访问数。
    pub visits: f64,
    /// 世界间 Q 的加权方差。
    pub q_variance: f64,
    /// 有该动作统计的世界数。
    pub worlds_with_stats: u32,
}

/// 一次多世界搜索的结果（可观测 + 可审计）。
#[derive(Debug, Clone)]
pub struct BeliefSearchOutcome {
    pub chosen: Option<BattleAction>,
    pub chosen_action_id: Option<String>,
    pub chosen_q: Option<f64>,
    pub baseline: Option<f64>,
    /// `belief_world_sampler` | `fallback_single_world`
    pub belief_source: String,
    pub fallback_reason: Option<String>,
    pub effective_worlds: f64,
    pub k_requested: u32,
    pub worlds_used: usize,
    pub world_weights: Vec<f64>,
    pub world_hashes: Vec<String>,
    pub world_hypotheses: Vec<String>,
    pub world_iterations: Vec<u32>,
    pub snapshot_hash: String,
    pub lineup_hypotheses: Vec<LineupHypothesisOut>,
    pub degradations: Vec<String>,
    pub actions: Vec<BeliefActionValueOut>,
    pub policy_observed_turns: usize,
    pub total_simulations: u32,
    /// 当前决策点快照的未知维度摘要（D2.4 可观测）。
    pub unknown_dimensions: Vec<String>,
    /// 本决策点归一化世界权重最大值（世界权重摘要；越接近 1 越集中）。
    pub max_world_weight: f64,
}

impl BeliefSearchOutcome {
    /// 单决策点可序列化进度视图片段（进度/日志/报告消费）。
    pub fn progress_out(&self) -> BeliefProgressOut {
        BeliefProgressOut {
            belief_source: self.belief_source.clone(),
            snapshot_hash: self.snapshot_hash.clone(),
            fallback_reason: self.fallback_reason.clone(),
            effective_worlds: self.effective_worlds,
            k_requested: self.k_requested,
            worlds_used: self.worlds_used,
            world_weights: self.world_weights.clone(),
            max_world_weight: self.max_world_weight,
            world_hypotheses: self.world_hypotheses.clone(),
            world_iterations: self.world_iterations.clone(),
            lineup_hypotheses: self.lineup_hypotheses.clone(),
            degradations: self.degradations.clone(),
            unknown_dimensions: self.unknown_dimensions.clone(),
            policy_observed_turns: self.policy_observed_turns,
            chosen_action_id: self.chosen_action_id.clone(),
            chosen_q: self.chosen_q,
            baseline: self.baseline,
            action_count: self.actions.len(),
            total_simulations: self.total_simulations,
        }
    }
}

/// 单决策点信念搜索进度快照（可序列化；`AdvisorProgress`/日志/报告消费口径）。
///
/// 字段覆盖 ADR-487 D2.4：belief_source / effective_worlds / 世界权重摘要（权重向量 +
/// 最大权重）/ 未知维度 / 降级原因 / 回退原因 / 入选动作与根基线。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BeliefProgressOut {
    pub belief_source: String,
    pub snapshot_hash: String,
    pub fallback_reason: Option<String>,
    pub effective_worlds: f64,
    pub k_requested: u32,
    pub worlds_used: usize,
    pub world_weights: Vec<f64>,
    pub max_world_weight: f64,
    pub world_hypotheses: Vec<String>,
    pub world_iterations: Vec<u32>,
    pub lineup_hypotheses: Vec<LineupHypothesisOut>,
    pub degradations: Vec<String>,
    pub unknown_dimensions: Vec<String>,
    pub policy_observed_turns: usize,
    pub chosen_action_id: Option<String>,
    pub chosen_q: Option<f64>,
    pub baseline: Option<f64>,
    pub action_count: usize,
    pub total_simulations: u32,
}

/// 跨决策聚合（供报告/日志消费；可序列化）。
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct BeliefSearchAccumulator {
    pub decisions: u64,
    pub fallback_decisions: u64,
    pub fallback_reasons: BTreeMap<String, u64>,
    pub degradation_counts: BTreeMap<String, u64>,
    pub belief_sources: BTreeMap<String, u64>,
    pub k_values: BTreeMap<u32, u64>,
    pub effective_worlds_sum: f64,
    pub effective_worlds_min: Option<f64>,
    pub effective_worlds_max: Option<f64>,
    pub world_hypothesis_counts: BTreeMap<String, u64>,
    pub lineup_hypothesis_counts: BTreeMap<String, u64>,
    pub unknown_dimension_counts: BTreeMap<String, u64>,
    pub max_world_weight_sum: f64,
    pub total_simulations: u64,
}

impl BeliefSearchAccumulator {
    pub fn record(&mut self, outcome: &BeliefSearchOutcome) {
        self.decisions += 1;
        if outcome.fallback_reason.is_some() {
            self.fallback_decisions += 1;
        }
        if let Some(r) = &outcome.fallback_reason {
            *self.fallback_reasons.entry(r.clone()).or_insert(0) += 1;
        }
        for d in &outcome.degradations {
            *self.degradation_counts.entry(d.clone()).or_insert(0) += 1;
        }
        *self
            .belief_sources
            .entry(outcome.belief_source.clone())
            .or_insert(0) += 1;
        *self.k_values.entry(outcome.k_requested).or_insert(0) += 1;
        self.effective_worlds_sum += outcome.effective_worlds;
        self.effective_worlds_min = Some(match self.effective_worlds_min {
            Some(v) => v.min(outcome.effective_worlds),
            None => outcome.effective_worlds,
        });
        self.effective_worlds_max = Some(match self.effective_worlds_max {
            Some(v) => v.max(outcome.effective_worlds),
            None => outcome.effective_worlds,
        });
        for h in &outcome.world_hypotheses {
            *self.world_hypothesis_counts.entry(h.clone()).or_insert(0) += 1;
        }
        for l in &outcome.lineup_hypotheses {
            *self.lineup_hypothesis_counts.entry(l.id.clone()).or_insert(0) += 1;
        }
        for d in &outcome.unknown_dimensions {
            *self.unknown_dimension_counts.entry(d.clone()).or_insert(0) += 1;
        }
        self.max_world_weight_sum += outcome.max_world_weight;
        self.total_simulations += outcome.total_simulations as u64;
    }

    pub fn merge(&mut self, other: &BeliefSearchAccumulator) {
        self.decisions += other.decisions;
        self.fallback_decisions += other.fallback_decisions;
        merge_counts(&mut self.fallback_reasons, &other.fallback_reasons);
        merge_counts(&mut self.degradation_counts, &other.degradation_counts);
        merge_counts(&mut self.belief_sources, &other.belief_sources);
        merge_counts(&mut self.k_values, &other.k_values);
        self.effective_worlds_sum += other.effective_worlds_sum;
        self.effective_worlds_min = match (self.effective_worlds_min, other.effective_worlds_min) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (a, b) => a.or(b),
        };
        self.effective_worlds_max = match (self.effective_worlds_max, other.effective_worlds_max) {
            (Some(a), Some(b)) => Some(a.max(b)),
            (a, b) => a.or(b),
        };
        merge_counts(&mut self.world_hypothesis_counts, &other.world_hypothesis_counts);
        merge_counts(&mut self.lineup_hypothesis_counts, &other.lineup_hypothesis_counts);
        merge_counts(&mut self.unknown_dimension_counts, &other.unknown_dimension_counts);
        self.max_world_weight_sum += other.max_world_weight_sum;
        self.total_simulations += other.total_simulations;
    }

    pub fn effective_worlds_mean(&self) -> Option<f64> {
        if self.decisions == 0 {
            None
        } else {
            Some(self.effective_worlds_sum / self.decisions as f64)
        }
    }

    /// 世界权重摘要：单决策点最大归一化世界权重的均值（越接近 1 越集中）。
    pub fn max_world_weight_mean(&self) -> Option<f64> {
        if self.decisions == 0 {
            None
        } else {
            Some(self.max_world_weight_sum / self.decisions as f64)
        }
    }

    pub fn to_json(&self) -> serde_json::Value {
        serde_json::json!({
            "decisions": self.decisions,
            "fallback_decisions": self.fallback_decisions,
            "fallback_reasons": self.fallback_reasons,
            "degradation_counts": self.degradation_counts,
            "belief_sources": self.belief_sources,
            "k_values": self.k_values.iter().map(|(k, v)| (k.to_string(), *v)).collect::<BTreeMap<_, _>>(),
            "effective_worlds_mean": self.effective_worlds_mean(),
            "effective_worlds_min": self.effective_worlds_min,
            "effective_worlds_max": self.effective_worlds_max,
            "world_hypothesis_counts": self.world_hypothesis_counts,
            "lineup_hypothesis_counts": self.lineup_hypothesis_counts,
            "unknown_dimension_counts": self.unknown_dimension_counts,
            "max_world_weight_mean": self.max_world_weight_mean(),
            "total_simulations": self.total_simulations,
        })
    }
}

fn merge_counts<K: Ord + Clone>(dst: &mut BTreeMap<K, u64>, src: &BTreeMap<K, u64>) {
    for (k, v) in src {
        *dst.entry(k.clone()).or_insert(0) += v;
    }
}

fn mix64(mut z: u64) -> u64 {
    z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    z ^ (z >> 31)
}

fn fnv1a64_u64(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for &byte in bytes {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

/// 观测口径决策点种子：只由公开事实派生（回合、行动侧、对局基准种子、调用序、观测
/// 可见性 JSON）——**不使用**含对手隐藏配置的全状态指纹（observed 红线：同观测不同
/// 隐藏真值必须给出相同世界的采样分布；ADR-487 D2.2 的 decision_seed 在此为公开派生）。
pub(crate) fn public_decision_seed(
    turn: i32,
    side_idx: usize,
    base_seed: u64,
    call_no: u64,
    vis: &ObservedVisibility,
) -> u64 {
    let vis_json = serde_json::to_string(vis).unwrap_or_default();
    let key = format!(
        "belief_world_decision_seed/v1:{turn}:{side_idx}:{base_seed}:{call_no}:{vis_json}"
    );
    fnv1a64_u64(key.as_bytes())
}

/// 产品军师作业的公开决策点种子：只由公开事实派生——回合 / 自然回合 / 行动侧 /
/// 决策点类型 / 修订号 / 双方在场槽位与命格（公开）/ 主场方 / 观测可见性 JSON。
///
/// **不读取**任何隐藏配置（对手未揭示技能/特性/面板/种族、后备物种名，也不取含全状态
/// 指纹的 `decision_seed`）⇒ 同公开观测、不同隐藏真值必得同一世界采样分布
/// （observed 红线，ADR-140 / ADR-179；ADR-487 Batch B 复核修订）。产品作业每个决策点
/// 重建一次 job（`call_no` 固定 0），不同决策点由上述公开字段区分。
pub fn public_job_decision_seed(
    state: &BattleState,
    side_idx: usize,
    vis: &ObservedVisibility,
    decision_kind: DecisionKind,
    revision: u32,
) -> u64 {
    let active = |s: usize| state.sides.get(s).map(|x| x.current_idx).unwrap_or(0);
    let lives = |s: usize| state.sides.get(s).map(|x| x.lives).unwrap_or(0);
    let vis_json = serde_json::to_string(vis).unwrap_or_default();
    let key = format!(
        "belief_job_decision_seed/v1:{turn}:{natural_round}:{side}:{kind}:{revision}:{active0}:{active1}:{lives0}:{lives1}:{home}:{vis_json}",
        turn = state.turn,
        natural_round = state.natural_round,
        side = side_idx,
        kind = decision_kind.as_str(),
        active0 = active(0),
        active1 = active(1),
        lives0 = lives(0),
        lives1 = lives(1),
        home = state.home_side_idx.map(|h| h as i64).unwrap_or(-1),
    );
    fnv1a64_u64(key.as_bytes())
}

fn derive_world_mcts_seed(decision_seed: u64, world_index: u32) -> u64 {
    mix64(
        decision_seed
            ^ (world_index as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15)
            ^ 0x51ED_270B_7C0F_1973,
    )
}

fn split_budget(total: u32, k: usize) -> Vec<u32> {
    let k = k.max(1);
    let base = total / k as u32;
    let rem = total % k as u32;
    (0..k)
        .map(|i| base + if (i as u32) < rem { 1 } else { 0 })
        .collect()
}

fn rollout_for(config: &BeliefSearchConfig) -> Box<dyn RolloutPolicy> {
    if config.heuristic_rollout {
        Box::new(HeuristicRolloutPolicy::new(tree_type_resolver))
    } else {
        Box::new(RandomRolloutPolicy::new())
    }
}

fn build_single_agent(
    config: &BeliefSearchConfig,
    iterations: u32,
    seed: u64,
    policy_prior: Option<&BeliefPolicyPriorConfig>,
) -> MctsAgent {
    let mut agent = MctsAgent::new(
        Box::new(RandomOpponentSampler::new()),
        Some(rollout_for(config)),
        0,
        config.rollout_turns.max(1),
        tree_type_resolver,
    )
    .with_seed(seed);
    if !config.frontier_heuristics {
        agent = agent.without_frontier_heuristics();
    }
    if let Some(p) = policy_prior {
        let prior = PolicyPrior::new(p.client.clone(), p.pruner.clone(), p.prior_weight)
            .with_mask_policy(p.mask_policy)
            .with_features_mode(p.features_mode);
        prior.set_reveal(p.reveal);
        agent = agent.with_policy_prior(prior);
    }
    agent.seeded_iteration_budget = iterations;
    agent
}

/// 把根节点统计表转成 `(action_id, BattleAction, q, visits)`（仅 visits>0）。
fn stats_to_rows(
    stats: &std::collections::HashMap<BattleAction, ActionStats>,
) -> Vec<(String, BattleAction, f64, u32)> {
    let mut rows: Vec<(String, BattleAction, f64, u32)> = stats
        .iter()
        .filter(|(_, st)| st.visits > 0)
        .map(|(a, st)| {
            (
                crate::deep_advisor::action_id_for(a),
                a.clone(),
                st.total_reward / st.visits as f64,
                st.visits,
            )
        })
        .collect();
    rows.sort_by(|a, b| a.0.cmp(&b.0));
    rows
}

fn rank_and_pick(
    actions: Vec<BeliefActionValueOut>,
    action_by_id: &BTreeMap<String, BattleAction>,
) -> (Option<String>, Option<BattleAction>, Option<f64>, Vec<BeliefActionValueOut>) {
    let mut ranked = actions;
    ranked.sort_by(|a, b| {
        b.q.total_cmp(&a.q)
            .then_with(|| b.visits.total_cmp(&a.visits))
            .then_with(|| a.action_id.cmp(&b.action_id))
    });
    let chosen_id = ranked.first().map(|a| a.action_id.clone());
    let chosen_q = ranked.first().map(|a| a.q);
    let chosen_action = chosen_id
        .as_ref()
        .and_then(|id| action_by_id.get(id).cloned());
    (chosen_id, chosen_action, chosen_q, ranked)
}

/// 多世界加权搜索（纯函数：不持有跨调用状态；同入参同 seed 逐值一致）。
///
/// 回退路径：`sample_belief_worlds` 返回 `fallback_reason` 时按旧行为单世界搜索
/// （`fallback_single_world`）并在 `fallback_reason` 留下原因码。
#[allow(clippy::too_many_arguments)]
pub fn run_belief_worlds_search(
    state: &BattleState,
    side_idx: usize,
    snapshot: &BeliefSnapshot,
    decision_seed: u64,
    domain: &BeliefWorldDomain,
    prior: Option<&PriorBundle>,
    config: &BeliefSearchConfig,
    resume_actions: Option<(BattleAction, BattleAction)>,
) -> BeliefSearchOutcome {
    run_belief_worlds_search_with_policy_prior(
        state,
        side_idx,
        snapshot,
        decision_seed,
        domain,
        prior,
        config,
        resume_actions,
        None,
    )
}

/// 同 [run_belief_worlds_search]，可选**根层 policy 先验**（RM-AI-021 observed-consistent
/// 强搜索：在观测信念世界内复用既有 `PolicyPrior` PUCT 通道）。
///
/// 世界采样 / 预算均分 / 加权融合 / 回退语义与无先验路径完全一致；唯一差异是每个
/// 世界内的 `MctsAgent` 挂载一份 `PolicyPrior`（同模型、同根曝光快照、同先验权重）。
/// 先验特征口径由 `BeliefPolicyPriorConfig.features_mode` 决定（observed 评测用
/// `Observed`，不读隐藏真值）；`None` 时既有行为逐字节不变。
#[allow(clippy::too_many_arguments)]
pub fn run_belief_worlds_search_with_policy_prior(
    state: &BattleState,
    side_idx: usize,
    snapshot: &BeliefSnapshot,
    decision_seed: u64,
    domain: &BeliefWorldDomain,
    prior: Option<&PriorBundle>,
    config: &BeliefSearchConfig,
    resume_actions: Option<(BattleAction, BattleAction)>,
    policy_prior: Option<&BeliefPolicyPriorConfig>,
) -> BeliefSearchOutcome {
    let policy_observed_turns = snapshot.policy.observed_turns;
    let world_set = sample_belief_worlds(
        snapshot,
        decision_seed,
        Some(domain),
        prior,
        &config.world,
    );
    if let Some(reason) = world_set.fallback_reason.clone() {
        // 回退单世界旧行为（不在信念域内搜索；显式原因码）。
        let agent = build_single_agent(
            config,
            config.iterations.max(1),
            decision_seed,
            policy_prior,
        );
        let res = agent.search_with_stats_for_display_with_resume(
            state,
            side_idx,
            resume_actions,
        );
        let mut action_by_id: BTreeMap<String, BattleAction> = BTreeMap::new();
        let mut actions: Vec<BeliefActionValueOut> = Vec::new();
        let mut baseline = None;
        if let Some((stats, base)) = res.as_ref() {
            baseline = *base;
            for (id, action, q, visits) in stats_to_rows(stats) {
                action_by_id.entry(id.clone()).or_insert(action);
                actions.push(BeliefActionValueOut {
                    action_id: id,
                    q,
                    visits: visits as f64,
                    q_variance: 0.0,
                    worlds_with_stats: 1,
                });
            }
        }
        let (chosen_id, chosen, chosen_q, ranked) = rank_and_pick(actions, &action_by_id);
        return BeliefSearchOutcome {
            chosen,
            chosen_action_id: chosen_id,
            chosen_q,
            baseline,
            belief_source: "fallback_single_world".to_string(),
            fallback_reason: Some(reason),
            effective_worlds: 1.0,
            k_requested: config.world.k,
            worlds_used: 0,
            world_weights: Vec::new(),
            world_hashes: Vec::new(),
            world_hypotheses: Vec::new(),
            world_iterations: Vec::new(),
            snapshot_hash: snapshot.snapshot_hash.clone(),
            lineup_hypotheses: world_set.lineup_hypotheses.clone(),
            degradations: world_set.degradations.clone(),
            actions: ranked,
            policy_observed_turns,
            total_simulations: agent.last_simulation_count.get(),
            unknown_dimensions: snapshot.uncertainty.unknown_dimensions.clone(),
            max_world_weight: 1.0,
        };
    }

    let k = world_set.worlds.len().max(1);
    let world_iters = split_budget(config.iterations, k);
    let mut per_world: Vec<BTreeMap<String, (BattleAction, f64, u32)>> = Vec::with_capacity(k);
    let mut per_world_baseline: Vec<Option<f64>> = Vec::with_capacity(k);
    let mut total_sims = 0u32;
    for (i, world) in world_set.worlds.iter().enumerate() {
        let masked = materialize_world_state(state, side_idx, world, domain);
        let seed = derive_world_mcts_seed(decision_seed, world.world_index);
        let agent = build_single_agent(config, world_iters[i], seed, policy_prior);
        let res = agent.search_with_stats_for_display_with_resume(
            &masked,
            side_idx,
            resume_actions.clone(),
        );
        total_sims = total_sims.saturating_add(agent.last_simulation_count.get());
        let mut map: BTreeMap<String, (BattleAction, f64, u32)> = BTreeMap::new();
        let mut base = None;
        if let Some((stats, b)) = res {
            base = b;
            for (id, action, q, visits) in stats_to_rows(&stats) {
                map.insert(id, (action, q, visits));
            }
        }
        per_world_baseline.push(base);
        per_world.push(map);
    }

    let weights: Vec<f64> = world_set.worlds.iter().map(|w| w.weight).collect();
    // 动作并集（按 id 排序保证确定序）
    let mut all_ids: BTreeSet<String> = BTreeSet::new();
    let mut action_by_id: BTreeMap<String, BattleAction> = BTreeMap::new();
    for map in &per_world {
        for (id, (action, _, _)) in map {
            all_ids.insert(id.clone());
            action_by_id.entry(id.clone()).or_insert_with(|| action.clone());
        }
    }
    let mut actions: Vec<BeliefActionValueOut> = Vec::with_capacity(all_ids.len());
    for id in all_ids {
        let mut w_sum = 0.0f64;
        let mut wq_sum = 0.0f64;
        let mut wv_sum = 0.0f64;
        let mut present = 0u32;
        let mut qs: Vec<(f64, f64)> = Vec::new();
        for (i, map) in per_world.iter().enumerate() {
            if let Some((_, q, visits)) = map.get(&id) {
                let w = weights.get(i).copied().unwrap_or(0.0);
                w_sum += w;
                wq_sum += w * *q;
                wv_sum += w * *visits as f64;
                present += 1;
                qs.push((w, *q));
            }
        }
        if present == 0 || w_sum <= 0.0 {
            continue;
        }
        let q = wq_sum / w_sum;
        let mut var = 0.0f64;
        for (w, qk) in qs {
            let p = w / w_sum;
            let d = qk - q;
            var += p * d * d;
        }
        actions.push(BeliefActionValueOut {
            action_id: id,
            q,
            visits: wv_sum,
            q_variance: var,
            worlds_with_stats: present,
        });
    }
    let (chosen_id, chosen, chosen_q, ranked) = rank_and_pick(actions, &action_by_id);

    // 基线：世界加权（仅对有基线的世界重归一）
    let mut bw_sum = 0.0f64;
    let mut b_sum = 0.0f64;
    for (i, b) in per_world_baseline.iter().enumerate() {
        if let Some(v) = b {
            let w = weights.get(i).copied().unwrap_or(0.0);
            bw_sum += w;
            b_sum += w * v;
        }
    }
    let baseline = if bw_sum > 0.0 {
        Some((b_sum / bw_sum).clamp(0.0, 1.0))
    } else {
        None
    };

    BeliefSearchOutcome {
        chosen,
        chosen_action_id: chosen_id,
        chosen_q,
        baseline,
        belief_source: BELIEF_WORLD_SCHEMA.to_string(),
        fallback_reason: None,
        effective_worlds: world_set.effective_worlds,
        k_requested: config.world.k,
        worlds_used: world_set.worlds.len(),
        world_weights: world_set.worlds.iter().map(|w| w.weight).collect(),
        world_hashes: world_set.worlds.iter().map(|w| w.hash.clone()).collect(),
        world_hypotheses: world_set.worlds.iter().map(|w| w.hypothesis.clone()).collect(),
        world_iterations: world_iters,
        snapshot_hash: snapshot.snapshot_hash.clone(),
        lineup_hypotheses: world_set.lineup_hypotheses.clone(),
        degradations: world_set.degradations.clone(),
        actions: ranked,
        policy_observed_turns,
        total_simulations: total_sims,
        unknown_dimensions: snapshot.uncertainty.unknown_dimensions.clone(),
        max_world_weight: world_set
            .worlds
            .iter()
            .map(|w| w.weight)
            .fold(0.0f64, f64::max),
    }
}

/// 由先验包 + 公开观测构建 `TeamBelief`（单点实现：评测代理与产品军师作业共用）。
///
/// 仅消费先验包中 `usage_share > 0` 的物种作为候选池；`revealed` 只包含可见性已揭示槽位
/// 的非占位物种（不读隐藏配置）。无先验/池为空返回 None（调用方按显式降级处理）。
pub fn build_team_belief_from_prior(
    state: &BattleState,
    side_idx: usize,
    vis: &ObservedVisibility,
    prior: Option<&PriorBundle>,
) -> Option<TeamBelief> {
    let prior = prior?;
    let mut pool: std::collections::HashMap<String, f64> = std::collections::HashMap::new();
    for (name, sp) in &prior.species {
        if sp.usage_share.is_finite() && sp.usage_share > 0.0 {
            pool.insert(name.clone(), sp.usage_share);
        }
    }
    if pool.is_empty() {
        return None;
    }
    let opp = 1usize.wrapping_sub(side_idx);
    let mut revealed = std::collections::HashSet::new();
    if let Some(opp_side) = state.sides.get(opp) {
        for slot in &vis.enemy_revealed_slots {
            if let Some(pet) = opp_side.pets.get(*slot) {
                if !pet.is_placeholder {
                    revealed.insert(pet.spec.name.clone());
                }
            }
        }
    }
    Some(TeamBelief::new(pool, false, Some(revealed)))
}

/// 有状态信念搜索代理（每局一份；跨决策累积观测与统计；self-play / 未来 wasm-FFI 共用）。
pub struct BeliefWorldsAgent {
    observer_side: usize,
    tracker: BeliefObservationTracker,
    domain: Arc<BeliefWorldDomain>,
    prior: Option<Arc<PriorBundle>>,
    anchors: VersionAnchors,
    config: BeliefSearchConfig,
    base_seed: u64,
    call_counter: u64,
    last_outcome: Option<BeliefSearchOutcome>,
    accumulator: BeliefSearchAccumulator,
}

impl BeliefWorldsAgent {
    pub fn new(
        observer_side: usize,
        domain: Arc<BeliefWorldDomain>,
        prior: Option<Arc<PriorBundle>>,
        anchors: VersionAnchors,
        config: BeliefSearchConfig,
    ) -> Self {
        Self {
            observer_side,
            tracker: BeliefObservationTracker::new(config.visibility_policy),
            domain,
            prior,
            anchors,
            config,
            base_seed: 0,
            call_counter: 0,
            last_outcome: None,
            accumulator: BeliefSearchAccumulator::default(),
        }
    }

    pub fn set_seed(&mut self, seed: u64) {
        self.base_seed = seed;
    }

    pub fn config(&self) -> &BeliefSearchConfig {
        &self.config
    }

    pub fn last_outcome(&self) -> Option<&BeliefSearchOutcome> {
        self.last_outcome.as_ref()
    }

    pub fn accumulator(&self) -> &BeliefSearchAccumulator {
        &self.accumulator
    }

    /// 最近一次决策点的进度快照（可序列化；`AdvisorProgress`/日志/报告消费）。
    pub fn progress_out(&self) -> Option<BeliefProgressOut> {
        self.last_outcome.as_ref().map(|o| o.progress_out())
    }

    /// 公开施放观测（对手在 [slot] 的 [face_index] 号位施放 [skill_name]）。
    pub fn observe_opponent_cast(&mut self, slot: usize, face_index: usize, skill_name: &str) {
        self.tracker.observe_cast(slot, face_index, skill_name);
    }

    /// 公开动作类型观测（对手本回合选择；下一决策点起影响 policy 块）。
    pub fn observe_opponent_action(&mut self, action: &BattleAction) {
        self.tracker.observe_opponent_action(action);
    }

    /// 当前观测跟踪器可见性（诊断/测试用）。
    pub fn visibility(&self) -> ObservedVisibility {
        self.tracker.visibility()
    }

    fn build_team_belief(
        &self,
        state: &BattleState,
        side_idx: usize,
        vis: &ObservedVisibility,
    ) -> Option<TeamBelief> {
        build_team_belief_from_prior(state, side_idx, vis, self.prior.as_deref())
    }

    /// 单决策点建议：重建信念快照 → 采样 K 世界 → 多世界加权搜索。
    pub fn search(&mut self, state: &BattleState, side_idx: usize) -> Option<BattleAction> {
        self.observer_side = side_idx;
        self.tracker.observe_state(state, side_idx);
        let vis = self.tracker.visibility();
        let decision_kind = match crate::forced_switch::pending_choice(state) {
            Some((side, _)) if side == side_idx => DecisionKind::ForcedSwitch,
            _ => DecisionKind::ActionSelection,
        };
        let team_belief = self.build_team_belief(state, side_idx, &vis);
        let snapshot = build_belief_snapshot(&BeliefSnapshotInput {
            state,
            side: side_idx,
            decision_kind,
            revision: self.call_counter as u32,
            anchors: &self.anchors,
            visibility: &vis,
            enemy_model: Some(self.tracker.enemy_model()),
            team_belief: team_belief.as_ref(),
            intent: None,
        });
        // 决策点种子：公开观测派生（不使用含隐藏真值的全状态指纹；同观测可复现）。
        let decision_seed = public_decision_seed(
            state.turn,
            side_idx,
            self.base_seed,
            self.call_counter,
            &vis,
        );
        let outcome = run_belief_worlds_search(
            state,
            side_idx,
            &snapshot,
            decision_seed,
            &self.domain,
            self.prior.as_deref(),
            &self.config,
            None,
        );
        self.accumulator.record(&outcome);
        let chosen = outcome.chosen.clone();
        self.last_outcome = Some(outcome);
        self.call_counter += 1;
        chosen
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::perception::belief::snapshot::ObservedVisibility;
    use crate::perception::belief::world_sampler::{
        BeliefWorldConfig, FormDomain, SampledBeliefSlot, SampledBeliefWorld,
    };
    use battle_core::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
    use battle_core::models::battle_skill_spec::BattleSkillSpec;
    use battle_core::models::battle_state::BattleSide;
    use battle_core::models::battle_team_spec::BattleTeamSpec;
    use battle_core::models::pet_battle_state::PetBattleState;

    fn skill(name: &str, power: i32) -> BattleSkillSpec {
        BattleSkillSpec {
            id: format!("id-{name}"),
            name: name.to_string(),
            power,
            r#type: "normal".to_string(),
            category: if power > 0 { "physical".into() } else { "status".into() },
            ..Default::default()
        }
    }

    fn mk_pet(name: &str, trait_name: &str, skills: &[&str]) -> PetBattleState {
        let stat = |v: i32| PetStatsSpec {
            hp: v,
            attack: v,
            magic_attack: v,
            defense: v,
            magic_defense: v,
            speed: v,
        };
        let form_uid = match name {
            "草苗" => Some("uid-cao".to_string()),
            "水苗" => Some("uid-shui".to_string()),
            "电苗" => Some("uid-dian".to_string()),
            _ => None,
        };
        let spec = BattlePetSpec {
            id: format!("id-{name}"),
            name: name.to_string(),
            form_uid,
            types: vec!["normal".to_string()],
            level: 60,
            trait_name: Some(trait_name.to_string()),
            nature_name: Some("无修正".to_string()),
            skills: skills.iter().map(|s| skill(s, 60)).collect(),
            stats: stat(180),
            base_stats: stat(60),
            ..Default::default()
        };
        PetBattleState::new(spec, 1, 300, 10, 10)
    }

    fn mk_state() -> BattleState {
        let own = BattleSide::new(
            BattleTeamSpec {
                player_id: "p0".into(),
                player_name: "p0".into(),
                pets: vec![],
                resonance_magic: None,
            },
            vec![mk_pet("草苗", "氧循环", &["撞击", "飞叶快刀", "护盾", "水枪"])],
        );
        let opp = BattleSide::new(
            BattleTeamSpec {
                player_id: "p1".into(),
                player_name: "p1".into(),
                pets: vec![],
                resonance_magic: None,
            },
            vec![
                mk_pet("水苗", "浸润", &["撞击", "水枪", "护盾", "火焰"]),
                mk_pet("电苗", "助燃", &["撞击", "电击", "护盾", "光刃"]),
            ],
        );
        BattleState::new(vec![own, opp])
    }

    fn domain() -> Arc<BeliefWorldDomain> {
        let skills = ["撞击", "飞叶快刀", "护盾", "水枪", "火焰", "电击", "咬碎", "光刃"]
            .iter()
            .enumerate()
            .map(|(i, n)| (n.to_string(), skill(n, if i % 3 == 2 { 0 } else { 60 + i as i32 })))
            .collect();
        let mut forms = BTreeMap::new();
        let mut by_species = BTreeMap::new();
        for (name, uid, learnable, trait_name) in [
            ("草苗", "uid-cao", vec!["撞击", "飞叶快刀", "护盾", "水枪"], Some("氧循环")),
            ("水苗", "uid-shui", vec!["撞击", "水枪", "护盾", "火焰"], Some("浸润")),
            ("电苗", "uid-dian", vec!["撞击", "电击", "护盾", "光刃"], Some("助燃")),
        ] {
            forms.insert(
                uid.to_string(),
                FormDomain {
                    form_uid: uid.to_string(),
                    species: name.to_string(),
                    base_stats: [60, 60, 60, 60, 60, 60],
                    types: vec!["normal".to_string()],
                    trait_name: trait_name.map(|s| s.to_string()),
                    trait_candidates: trait_name.map(|s| vec![s.to_string()]).unwrap_or_default(),
                    learnable_skills: learnable.into_iter().map(|s| s.to_string()).collect(),
                    initial_energy: 10,
                    energy_cap: 10,
                    initial_hp_percent: 1.0,
                },
            );
            by_species.insert(name.to_string(), uid.to_string());
        }
        Arc::new(BeliefWorldDomain {
            version: "test-domain-v1".to_string(),
            forms,
            by_species,
            skills,
        })
    }

    fn anchors() -> VersionAnchors {
        VersionAnchors {
            engine_rev: "test".into(),
            rules_hash: "test".into(),
            db_hash: "test".into(),
            prior_version: None,
            calibration_version: None,
        }
    }

    #[test]
    fn search_same_seed_replays_identically_and_k_changes_effective_worlds() {
        let state = mk_state();
        let dom = domain();
        let mut cfg1 = BeliefSearchConfig {
            world: BeliefWorldConfig { k: 1, ..Default::default() },
            iterations: 8,
            rollout_turns: 4,
            ..Default::default()
        };
        cfg1.visibility_policy = BeliefVisibilityPolicy::ProtocolRoster;
        let mut cfg3 = cfg1.clone();
        cfg3.world.k = 3;
        let run = |cfg: &BeliefSearchConfig| {
            let mut agent = BeliefWorldsAgent::new(0, dom.clone(), None, anchors(), cfg.clone());
            let a = agent.search(&state, 0);
            let out = agent.last_outcome().cloned().unwrap();
            (a, out)
        };
        let (a1, o1) = run(&cfg1);
        let (b1, o1b) = run(&cfg1);
        assert_eq!(a1, b1, "同 seed 同 K 决策必须一致");
        assert_eq!(o1.chosen_action_id, o1b.chosen_action_id);
        assert_eq!(o1.effective_worlds, 1.0);
        assert_eq!(o1.worlds_used, 1);
        let (a3, o3) = run(&cfg3);
        assert!(a3.is_some());
        assert!(o3.effective_worlds > 1.0 && o3.effective_worlds <= 3.0 + 1e-9);
        assert_eq!(o3.worlds_used, 3);
        assert_eq!(o3.world_iterations.iter().sum::<u32>(), 8, "预算均分不放大");
        assert!(o3.degradations.iter().any(|d| d == "skills:prior_missing_uniform_learnable"));
        // degradation 可见性：K=3 有效世界数随 K 变化（验收锚）
        assert_ne!(o1.effective_worlds, o3.effective_worlds);
        let _ = o1.actions.len();
    }

    #[test]
    fn observation_tracker_marks_cast_slots_and_protocol_roster() {
        let state = mk_state();
        let mut tr = BeliefObservationTracker::new(BeliefVisibilityPolicy::ProtocolRoster);
        tr.observe_state(&state, 0);
        let vis = tr.visibility();
        assert_eq!(vis.enemy_revealed_slots.len(), 2, "协议名单口径：全部非占位槽可见");
        assert!(vis.enemy_active_basics_visible);
        assert_eq!(vis.enemy_revealed_form_uids.get(&0).map(String::as_str), Some("uid-shui"));
        tr.observe_cast(1, 1, "电击");
        let vis = tr.visibility();
        assert_eq!(
            vis.enemy_revealed_skill_slots
                .get(&1)
                .and_then(|m| m.get(&1))
                .map(String::as_str),
            Some("电击")
        );
        assert!(vis.enemy_revealed_skills.get(&1).map(|s| s.contains("电击")).unwrap_or(false));

        let mut tr2 = BeliefObservationTracker::new(BeliefVisibilityPolicy::ActiveOnlyConservative);
        tr2.observe_state(&state, 0);
        let vis2 = tr2.visibility();
        assert_eq!(vis2.enemy_revealed_slots.len(), 1, "保守口径：仅出战槽可见");
    }

    #[test]
    fn fallback_when_snapshot_invalid_marks_reason_and_single_world() {
        let state = mk_state();
        let dom = domain();
        let mut snap = build_belief_snapshot(&BeliefSnapshotInput {
            state: &state,
            side: 0,
            decision_kind: DecisionKind::ActionSelection,
            revision: 0,
            anchors: &anchors(),
            visibility: &ObservedVisibility::default(),
            enemy_model: None,
            team_belief: None,
            intent: None,
        });
        snap.snapshot_hash = "bad".to_string();
        let cfg = BeliefSearchConfig {
            world: BeliefWorldConfig { k: 3, ..Default::default() },
            iterations: 8,
            rollout_turns: 4,
            ..Default::default()
        };
        let out = run_belief_worlds_search(&state, 0, &snap, 7, &dom, None, &cfg, None);
        assert_eq!(out.belief_source, "fallback_single_world");
        assert_eq!(out.fallback_reason.as_deref(), Some("snapshot_hash_invalid"));
        assert_eq!(out.effective_worlds, 1.0);
        assert!(out.chosen.is_some());
        let mut acc = BeliefSearchAccumulator::default();
        acc.record(&out);
        assert_eq!(acc.decisions, 1);
        assert_eq!(acc.fallback_decisions, 1);
        assert_eq!(acc.fallback_reasons.get("snapshot_hash_invalid"), Some(&1));
    }

    #[test]
    fn belief_agent_accumulates_observability_fields() {
        let state = mk_state();
        let dom = domain();
        let cfg = BeliefSearchConfig {
            world: BeliefWorldConfig { k: 2, ..Default::default() },
            iterations: 8,
            rollout_turns: 4,
            ..Default::default()
        };
        let mut agent = BeliefWorldsAgent::new(0, dom, None, anchors(), cfg);
        agent.set_seed(123);
        let _ = agent.search(&state, 0);
        agent.observe_opponent_cast(0, 1, "水枪");
        agent.observe_opponent_action(&BattleAction::UseSkill {
            skill_index: 0,
            use_resonance: false,
            skill_choice: None,
        });
        let _ = agent.search(&state, 0);
        let acc = agent.accumulator();
        assert_eq!(acc.decisions, 2);
        assert!(acc.effective_worlds_mean().unwrap() > 1.0);
        assert_eq!(acc.k_values.get(&2), Some(&2));
        assert_eq!(acc.belief_sources.get("belief_world/v1"), Some(&2));
        let out = agent.last_outcome().unwrap();
        assert_eq!(out.policy_observed_turns, 1, "上一次对手动作已进入 policy 观测");
        // 公开施放已被跟踪（第二决策点的 snapshot 已包含它；last_outcome 的 snapshot_hash 应变化）
        assert_ne!(out.snapshot_hash, "");
    }

    /// RM-AI-021 E2-A 机制闸：observed 信念搜索对未揭示隐藏真值不变；
    /// 反向 sanity：改动公开可见字段（敌方在场 HP）必须改变快照/搜索输入。
    #[test]
    fn belief_search_ignores_unrevealed_hidden_truth_and_reflects_visible_state() {
        let state_a = mk_state();
        let mut state_b = mk_state();
        // 未揭示隐藏真值：敌方后备槽技能/特性/面板完全不同（协议名单只揭示物种名）。
        state_b.sides[1].pets[1].spec.skills = vec![skill("光刃", 80)];
        state_b.sides[1].pets[1].spec.trait_name = Some("助燃".to_string());
        state_b.sides[1].pets[1].spec.stats = PetStatsSpec {
            hp: 999,
            attack: 999,
            magic_attack: 999,
            defense: 999,
            magic_defense: 999,
            speed: 999,
        };
        let dom = domain();
        let cfg = BeliefSearchConfig {
            world: BeliefWorldConfig { k: 1, ..Default::default() },
            iterations: 16,
            rollout_turns: 4,
            ..Default::default()
        };
        let run = |state: &BattleState| {
            let mut agent =
                BeliefWorldsAgent::new(0, dom.clone(), None, anchors(), cfg.clone());
            agent.set_seed(9);
            let a = agent.search(state, 0);
            let o = agent.last_outcome().cloned().unwrap();
            (a, o)
        };
        let (a1, o1) = run(&state_a);
        let (a2, o2) = run(&state_b);
        assert_eq!(o1.snapshot_hash, o2.snapshot_hash, "未揭示隐藏真值不得改变快照");
        assert_eq!(o1.chosen_action_id, o2.chosen_action_id, "未揭示隐藏真值不得改变搜索决策");
        assert_eq!(o1.actions, o2.actions, "未揭示隐藏真值不得改变根层动作 Q");

        let mut state_c = mk_state();
        state_c.sides[1].pets[0].current_hp -= 50;
        let (_a3, o3) = run(&state_c);
        assert_ne!(
            o1.snapshot_hash, o3.snapshot_hash,
            "公开可见字段（在场 HP）变化必须反映到快照（反向 sanity）"
        );
    }

    /// RM-AI-021 observed-consistent 强搜索机制闸：信念世界内挂根层 policy 先验
    /// （PUCT，observed 特征 + 根曝光快照）——同 seed 可复现、K 预算均分不变、
    /// 未揭示隐藏真值不改变决策/根层 Q（与无先验 E2-A 同一红线）。
    #[test]
    fn belief_policy_prior_search_is_observed_consistent_and_reproducible() {
        // Spy client：记录每次先验推理收到的特征向量（验证「先验真被调用」+「特征不泄漏隐藏真值」）。
        struct SpyPolicy {
            features: Arc<std::sync::Mutex<Vec<Vec<f64>>>>,
        }
        impl PolicyNetClient for SpyPolicy {
            fn logits(&self, features: &[f64]) -> Vec<f64> {
                self.features
                    .lock()
                    .expect("spy lock")
                    .push(features.to_vec());
                vec![0.0; 61]
            }
        }
        let state_a = mk_state();
        let mut state_b = mk_state();
        // 未揭示隐藏真值：敌方后备槽技能/面板完全不同（默认观测可见性下不可见）。
        state_b.sides[1].pets[1].spec.skills = vec![skill("光刃", 80)];
        state_b.sides[1].pets[1].spec.stats = PetStatsSpec {
            hp: 999,
            attack: 999,
            magic_attack: 999,
            defense: 999,
            magic_defense: 999,
            speed: 999,
        };
        let dom = domain();
        let cfg = BeliefSearchConfig {
            world: BeliefWorldConfig { k: 1, ..Default::default() },
            iterations: 16,
            rollout_turns: 4,
            ..Default::default()
        };
        let spy = Arc::new(std::sync::Mutex::new(Vec::new()));
        let prior_cfg = BeliefPolicyPriorConfig {
            client: Arc::new(SpyPolicy {
                features: spy.clone(),
            }),
            pruner: ActionPruner::new(64, 8.0),
            mask_policy: PolicyMaskPolicy::AllLegal,
            prior_weight: 1.25,
            features_mode: ValueNetFeatureMode::Observed,
            reveal: [[[false; 4]; 9]; 2],
        };
        let snapshot_of = |state: &BattleState| {
            build_belief_snapshot(&BeliefSnapshotInput {
                state,
                side: 0,
                decision_kind: DecisionKind::ActionSelection,
                revision: 0,
                anchors: &anchors(),
                visibility: &ObservedVisibility::default(),
                enemy_model: None,
                team_belief: None,
                intent: None,
            })
        };
        let snap_a = snapshot_of(&state_a);
        let snap_b = snapshot_of(&state_b);
        let run = |state: &BattleState, snap: &BeliefSnapshot, cfg: &BeliefSearchConfig| {
            run_belief_worlds_search_with_policy_prior(
                state,
                0,
                snap,
                9,
                &dom,
                None,
                cfg,
                None,
                Some(&prior_cfg),
            )
        };
        let take_calls = |from: usize| -> Vec<Vec<f64>> {
            spy.lock().expect("spy lock")[from..].to_vec()
        };
        let n0 = spy.lock().expect("spy lock").len();
        let o1 = run(&state_a, &snap_a, &cfg);
        let calls_a = take_calls(n0);
        assert_eq!(calls_a.len(), 1, "K=1 单世界应计算一次根层 policy 先验（先验挂载生效）");
        assert!(calls_a.iter().all(|v| !v.is_empty()), "先验特征向量非空");
        let o2 = run(&state_a, &snap_a, &cfg);
        assert_eq!(o1.chosen_action_id, o2.chosen_action_id, "同 seed 决策必须一致");
        assert_eq!(o1.actions, o2.actions, "同 seed 根层 Q 必须逐值一致");
        let n1 = spy.lock().expect("spy lock").len();
        let o3 = run(&state_b, &snap_b, &cfg);
        let calls_b = take_calls(n1);
        assert_eq!(snap_a.snapshot_hash, snap_b.snapshot_hash, "未揭示隐藏真值不得改变快照");
        assert_eq!(
            calls_a, calls_b,
            "observed 先验特征对未揭示隐藏真值必须逐值一致（防特征泄漏）"
        );
        assert_eq!(
            o1.chosen_action_id, o3.chosen_action_id,
            "先验↔世界路径对未揭示隐藏真值不得敏感"
        );
        assert_eq!(o1.actions, o3.actions, "先验↔世界路径根层 Q 不得泄漏隐藏真值");
        let mut cfg3 = cfg.clone();
        cfg3.world = BeliefWorldConfig { k: 3, ..Default::default() };
        let n2 = spy.lock().expect("spy lock").len();
        let o4 = run(&state_a, &snap_a, &cfg3);
        let calls_k3 = take_calls(n2);
        assert_eq!(calls_k3.len(), 3, "K=3 每个信念世界各计算一次根层先验");
        assert_eq!(o4.world_iterations.iter().sum::<u32>(), 16, "预算均分不放大");
        assert_eq!(o4.worlds_used, 3);
    }
}
