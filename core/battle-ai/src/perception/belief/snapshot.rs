//! 统一信念快照 `belief_snapshot/v1`（ADR-487 D1 · Batch A 只读契约）。
//!
//! ## 当前实际实现效果（Batch A）
//! - 纯函数组装（零 IO / 零全局状态，F12 / L2-004）：输入 = 引擎状态 + 观测可见性 +
//!   可选 `EnemyModel` / `TeamBelief` / 意图 `BeliefState` + 版本锚，输出一份可序列化、
//!   可哈希的 `BeliefSnapshot`；
//! - **只读、不改建议输出**：本模块不被搜索 / 军师主链消费，只供评估与审计；
//! - 静态隐藏配置只产出「合法区间 / 未知原因 / 来源」：敌方已揭示槽位的面板六维走
//!   ADR-478 `damage_core::stat_interval`（培养/个体/性格全未知，禁止用面板点值或
//!   baseStats 冒充当已知）；未揭示槽位不读取任何隐藏字段（L1-019 / observed 红线）；
//! - 每个字段带来源（`BeliefSource` 无视觉枚举，L1-020）；缺失/降级显式入
//!   `degradations` 与 `unknown_dimensions`；
//! - 规范化排序（BTreeMap / 排序 Vec）+ 稳定 FNV-1a64 哈希（`snapshot_hash`）。
//!
//! 尚未接入（按 ADR-487 D6 后续批）：多世界采样 / 搜索消费（Batch B）、LLM 上下文渲染
//! （Batch C）、训练样本字段（Batch D）、wasm/FFI 导出（additive，随 C 批绑定）。

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use battle_core::models::battle_pet_spec::PetStatsSpec;
use battle_core::models::battle_state::BattleState;
use battle_core::models::pet_battle_state::PetBattleState;
use battle_core::models::status_effect::StatusType;
use damage_core::cultivation::Cultivation;
use damage_core::stat_interval::{
    narrow_stat_interval_by_candidates, stat_interval, CultivationSpec, IntervalNarrowError,
    KnownStats, StatInterval,
};
use damage_core::{PetBaseStats, RoundingMode, StatType};

use crate::enemy_model::{EnemyModel, TacticalStyle};
use crate::perception::belief::stat_candidates::{ObservedSlotStatCandidates, ObservedStatKind};
use crate::perception::belief::usage_prior::SpeciesUsagePrior;
use crate::perception::belief::TeamBelief;
use crate::perception::intent::{BeliefState, TemplateVariant};

/// 契约版本（字段形态变化必须升版本）。
pub const BELIEF_SNAPSHOT_SCHEMA: &str = "belief_snapshot/v1";

/// 来源枚举（L1-020：**没有视觉来源**——视觉永不赋值）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BeliefSource {
    /// 协议真值（玩家可见的已确认事实）。
    Protocol,
    /// 引擎自身状态（己方配置 / 引擎统计量）。
    Engine,
    /// 宿主注入的使用率 / 元数据先验。
    PriorHost,
    /// ADR-478 面板合法区间。
    Interval,
    /// 静态信念推断（意图后验等）。
    Inference,
    /// 用户配置（己方队伍 / 偏好）。
    UserConfig,
}

impl BeliefSource {
    pub const fn as_str(self) -> &'static str {
        match self {
            BeliefSource::Protocol => "protocol",
            BeliefSource::Engine => "engine",
            BeliefSource::PriorHost => "prior_host",
            BeliefSource::Interval => "interval",
            BeliefSource::Inference => "inference",
            BeliefSource::UserConfig => "user_config",
        }
    }
}

/// 决策点类型（与 ADR-477 D2 同源，不另造时点）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DecisionKind {
    ActionSelection,
    ForcedSwitch,
}

impl Default for DecisionKind {
    fn default() -> Self {
        DecisionKind::ActionSelection
    }
}

impl DecisionKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            DecisionKind::ActionSelection => "action_selection",
            DecisionKind::ForcedSwitch => "forced_switch",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "action_selection" => Some(DecisionKind::ActionSelection),
            "forced_switch" => Some(DecisionKind::ForcedSwitch),
            _ => None,
        }
    }
}

/// 版本锚（引擎 / 规则 / 种子库；用于过期判定与跨版本对账）。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct VersionAnchors {
    #[serde(default)]
    pub engine_rev: String,
    #[serde(default)]
    pub rules_hash: String,
    #[serde(default)]
    pub db_hash: String,
    #[serde(default)]
    pub prior_version: Option<String>,
    #[serde(default)]
    pub calibration_version: Option<String>,
}

/// 观测可见性输入：调用方显式声明「玩家此刻已知哪些敌方信息」。
///
/// 默认全空 = 最保守（除己方配置外不暴露任何敌方字段）。任何未列入的槽位/技能/特性，
/// 构建器都不会读取引擎状态里的隐藏真值（observed 红线，ADR-140 / ADR-179）。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ObservedVisibility {
    /// 已揭示的敌方槽位（出场过 / 身份已知）。
    #[serde(default)]
    pub enemy_revealed_slots: BTreeSet<usize>,
    /// 敌方每槽已公开观测到的技能名（按槽位；无序集合，保留向后兼容）。
    #[serde(default)]
    pub enemy_revealed_skills: BTreeMap<usize, BTreeSet<String>>,
    /// ADR-487 Batch B：敌方每槽已揭示技能槽（技能面下标 0..4 → 技能名，保留号位顺序；
    /// 号位敏感技能依赖槽位语义，CORR-BATTLE-093 / 规则卡 rule-skill-face-dynamics）。
    #[serde(default)]
    pub enemy_revealed_skill_slots: BTreeMap<usize, BTreeMap<usize, String>>,
    /// ADR-487 Batch B：敌方已揭示形态（槽位 → form_uid；在场形态公开可见）。
    #[serde(default)]
    pub enemy_revealed_form_uids: BTreeMap<usize, String>,
    /// 敌方每槽已公开揭示的特性名。
    #[serde(default)]
    pub enemy_revealed_traits: BTreeMap<usize, String>,
    /// 敌方每槽已公开揭示的形态/首领化名。
    #[serde(default)]
    pub enemy_revealed_forms: BTreeMap<usize, String>,
    /// 当前出战敌方是否显示基础面板事实（HP/能量/状态）——仅在对应槽位已揭示时生效。
    #[serde(default)]
    pub enemy_active_basics_visible: bool,
}

/// 构建输入（只读借用；不在本模块做 IO）。
pub struct BeliefSnapshotInput<'a> {
    pub state: &'a BattleState,
    /// 观察者 / 行动侧（0 或 1）；敌方 = `1 - side`。
    pub side: usize,
    pub decision_kind: DecisionKind,
    /// 同纪元内的修订号（ADR-474 D1）。
    pub revision: u32,
    pub anchors: &'a VersionAnchors,
    pub visibility: &'a ObservedVisibility,
    pub enemy_model: Option<&'a EnemyModel>,
    pub team_belief: Option<&'a TeamBelief>,
    pub intent: Option<&'a BeliefState>,
}

// ─────────────────────────── 输出契约 ───────────────────────────

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SnapshotIdentity {
    /// 身份层指纹（ADR-474 D1：纪元，不含 hp/energy/冷却修订层）。
    #[serde(default)]
    pub epoch: String,
    /// 精确状态指纹（校验用，不驱动生命周期）。
    #[serde(default)]
    pub state_fingerprint: String,
    #[serde(default)]
    pub revision: u32,
    #[serde(default)]
    pub turn: i32,
    #[serde(default)]
    pub side: usize,
    #[serde(default)]
    pub decision_kind: DecisionKind,
    #[serde(default)]
    pub engine_rev: String,
    #[serde(default)]
    pub rules_hash: String,
    #[serde(default)]
    pub db_hash: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StatusOut {
    pub status: String,
    pub stacks: i32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OwnPetRevealed {
    pub slot: usize,
    pub species: String,
    pub form_uid: Option<String>,
    pub level: i32,
    pub hp: i32,
    pub max_hp: i32,
    pub energy: i32,
    pub energy_cap: i32,
    pub fainted: bool,
    pub active: bool,
    pub statuses: Vec<StatusOut>,
    /// 己方携带技能名（按携带面顺序；用户配置已知）。
    pub skills: Vec<String>,
    pub trait_name: Option<String>,
    pub nature_name: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OpponentRevealedPet {
    pub slot: usize,
    pub species: String,
    pub active: bool,
    pub hp: Option<i32>,
    pub max_hp: Option<i32>,
    pub energy: Option<i32>,
    pub statuses: Option<Vec<StatusOut>>,
    pub revealed_skills: Vec<String>,
    /// 已揭示技能槽（按技能面下标 0..4 保序：下标 → 技能名；ADR-487 Batch B 号位口径）。
    #[serde(default)]
    pub revealed_skill_slots: BTreeMap<usize, String>,
    pub revealed_trait: Option<String>,
    pub revealed_form: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct RevealedBlock {
    /// 己方队伍事实来源：用户配置（玩家知道自己的队伍）。
    #[serde(default)]
    pub own_source: BeliefSource,
    /// 对手已揭示事实来源：协议真值。
    #[serde(default)]
    pub opponent_source: BeliefSource,
    #[serde(default)]
    pub own_pets: Vec<OwnPetRevealed>,
    #[serde(default)]
    pub own_resonance_magic: Option<String>,
    #[serde(default)]
    pub opponent_pets: Vec<OpponentRevealedPet>,
}

impl Default for BeliefSource {
    fn default() -> Self {
        BeliefSource::Protocol
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UnknownField {
    pub field: String,
    pub reason: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct StatRangeOut {
    pub min: i32,
    pub max: i32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StatIntervalOut {
    pub hp: StatRangeOut,
    pub attack: StatRangeOut,
    pub magic_attack: StatRangeOut,
    pub defense: StatRangeOut,
    pub magic_defense: StatRangeOut,
    pub speed: StatRangeOut,
    pub assumptions: Vec<String>,
    pub joint_consistent: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct OpponentSlotBelief {
    pub slot: usize,
    pub revealed: bool,
    pub species: Option<String>,
    pub stat_interval: Option<StatIntervalOut>,
    /// `interval_from_base` | `interval_from_base_narrowed`（ADR-504 观测候选收窄 /
    /// ADR-540 使用率先验收窄；任一成功即 `_narrowed`）| `base_stats_missing` | `not_revealed`
    pub stats_status: String,
    pub unknown_fields: Vec<UnknownField>,
    #[serde(default)]
    pub provenance: BTreeMap<String, BeliefSource>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WeightedSpecies {
    pub species: String,
    pub probability: f64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct TeamBeliefOut {
    /// `provided` | `absent`
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub team_known: bool,
    #[serde(default)]
    pub revealed_species: Vec<String>,
    #[serde(default)]
    pub unrevealed_slots: usize,
    #[serde(default)]
    pub candidate_probs: Vec<WeightedSpecies>,
    #[serde(default)]
    pub source: Option<BeliefSource>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct StaticHiddenBlock {
    #[serde(default)]
    pub prior_version: Option<String>,
    #[serde(default)]
    pub team_belief: TeamBeliefOut,
    #[serde(default)]
    pub opponent_slots: Vec<OpponentSlotBelief>,
    #[serde(default)]
    pub unknown_dimensions: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct IntentHypothesisOut {
    pub id: u32,
    pub template: String,
    pub variant: String,
    pub phase: String,
    pub weight: f64,
    #[serde(default)]
    pub gamescript_label: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct IntentBlock {
    /// `available` | `disabled` | `no_evidence` | `invalid_weights`
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub alive_count: usize,
    #[serde(default)]
    pub top_weight: Option<f64>,
    #[serde(default)]
    pub effective_hypotheses: f64,
    #[serde(default)]
    pub hypotheses: Vec<IntentHypothesisOut>,
    #[serde(default)]
    pub source: Option<BeliefSource>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StylePosteriorOut {
    pub style: String,
    pub probability: f64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ActionKindCountOut {
    pub kind: String,
    pub count: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct IdentityCountOut {
    pub identity: String,
    pub count: u32,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct PolicyBlock {
    /// `available` | `absent` | `invalid_posterior`
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub observed_turns: usize,
    #[serde(default)]
    pub style_posterior: Vec<StylePosteriorOut>,
    #[serde(default)]
    pub action_kind_counts: Vec<ActionKindCountOut>,
    #[serde(default)]
    pub top_action_identities: Vec<IdentityCountOut>,
    #[serde(default)]
    pub source: Option<BeliefSource>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct UncertaintyBlock {
    #[serde(default)]
    pub calibration_version: Option<String>,
    #[serde(default)]
    pub unknown_dimensions: Vec<String>,
    #[serde(default)]
    pub known_dimensions: Vec<String>,
    /// 来自 `TeamBelief.candidate_probs` 的有效候选数（1/Σp²）；无候选先验 = None。
    #[serde(default)]
    pub effective_team_candidates: Option<f64>,
    /// 多世界搜索的有效世界数（Batch B 采样器接入后才有值；Batch A 恒 None）。
    #[serde(default)]
    pub effective_worlds: Option<f64>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct BeliefSnapshot {
    #[serde(default)]
    pub schema_version: String,
    #[serde(default)]
    pub identity: SnapshotIdentity,
    #[serde(default)]
    pub revealed: RevealedBlock,
    #[serde(default)]
    pub static_hidden: StaticHiddenBlock,
    #[serde(default)]
    pub intent: IntentBlock,
    #[serde(default)]
    pub policy: PolicyBlock,
    #[serde(default)]
    pub uncertainty: UncertaintyBlock,
    /// 字段路径 → 来源（每项显式；无视觉来源）。
    #[serde(default)]
    pub provenance: BTreeMap<String, BeliefSource>,
    /// 缺失/降级原因（显式、规范化排序）。
    #[serde(default)]
    pub degradations: Vec<String>,
    /// 规范化内容的稳定哈希（FNV-1a64；`snapshot_hash` 自身不参与计算）。
    #[serde(default)]
    pub snapshot_hash: String,
}

impl BeliefSnapshot {
    /// 规范化 JSON（serde_json 对象键按结构体顺序 / BTreeMap 排序，稳定）。
    pub fn canonical_json(&self) -> String {
        serde_json::to_string(self).expect("belief snapshot 必须可序列化")
    }

    /// 重算内容哈希（`snapshot_hash` 置空后对规范化 JSON 做 FNV-1a64）。
    pub fn compute_content_hash(&self) -> String {
        let mut clone = self.clone();
        clone.snapshot_hash.clear();
        let bytes = serde_json::to_vec(&clone).expect("belief snapshot 必须可序列化");
        fnv1a64_hex(&bytes)
    }

    /// 哈希是否与当前内容一致（审计/缓存键校验）。
    pub fn hash_is_valid(&self) -> bool {
        !self.snapshot_hash.is_empty() && self.snapshot_hash == self.compute_content_hash()
    }
}

/// 标准 FNV-1a64（与 deep_advisor 指纹同一常数；非密码学用途）。
pub(crate) fn fnv1a64_hex(bytes: &[u8]) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for &byte in bytes {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("{hash:016x}")
}

// ─────────────────────────── 构建实现 ───────────────────────────

fn statuses_out(pet: &PetBattleState) -> Vec<StatusOut> {
    let mut out: Vec<StatusOut> = pet
        .status_effects
        .iter()
        .map(|s| StatusOut {
            status: status_name(s.r#type).to_string(),
            stacks: s.stacks,
        })
        .collect();
    out.sort_by(|a, b| a.status.cmp(&b.status).then(a.stacks.cmp(&b.stacks)));
    out
}

fn status_name(status: StatusType) -> &'static str {
    match status {
        StatusType::Poison => "poison",
        StatusType::Burn => "burn",
        StatusType::Freeze => "freeze",
        StatusType::Parasite => "parasite",
        StatusType::Stun => "stun",
        StatusType::Paralysis => "paralysis",
    }
}

fn base_stats_from_spec(stats: &PetStatsSpec) -> Option<PetBaseStats> {
    if stats.hp > 0
        && stats.attack > 0
        && stats.magic_attack > 0
        && stats.defense > 0
        && stats.magic_defense > 0
        && stats.speed > 0
    {
        Some(PetBaseStats::new(
            stats.hp,
            stats.attack,
            stats.magic_attack,
            stats.defense,
            stats.magic_defense,
            stats.speed,
        ))
    } else {
        None
    }
}

fn stat_range_out(range: damage_core::stat_interval::StatRange) -> StatRangeOut {
    StatRangeOut {
        min: range.min,
        max: range.max,
    }
}

/// ADR-478 面板合法区间 → 契约输出（未知培养/个体/性格；不产出点值）。
///
/// ADR-478 I2 / ADR-504：若宿主提供该槽的观测候选约束（`enemy_beliefs` 解集投影），
/// 在 PVP 标准培养假说（等级 60 / 5 星 / 成长 50，与 `world_sampler` 采样域同口径）下
/// 用 `narrow_stat_interval_by_candidates` 逐维收窄（只收窄不扩域）。边界显式降级并
/// 保留原区间：等级未定（`level_down_stacks>0`/`level_override` 存在）、对手等级 ≠ 60、
/// 候选空集 / 与合法区间交集为空（L1-019）。
///
/// ADR-540：同一 PVP 标准假说下，若宿主提供物种使用率先验画像且无观测矛盾，再按先验
/// 六维变体（性格 × 个体边际支持，引擎公式）求交收窄（label `prior_conditioned[species]`）；
/// 与观测/合法区间交集为空时先验让位（保留观测收窄结果，不报错），并显式登记降级。
fn stat_interval_out(
    base: PetBaseStats,
    slot: usize,
    slot_candidates: Option<&ObservedSlotStatCandidates>,
    prior: Option<&SpeciesUsagePrior>,
    opp_level: i32,
    level_settled: bool,
    degradations: &mut Vec<String>,
) -> (StatIntervalOut, bool) {
    let known = KnownStats {
        cultivation: CultivationSpec::all_unknown(),
        ivs: None,
        nature: None,
    };
    let mut interval: StatInterval = stat_interval(base, known);
    let mut narrowed = false;
    if let Some(sc) = slot_candidates {
        let has_candidates = sc.by_stat.iter().any(|(_, list)| !list.is_empty());
        if has_candidates {
            if !level_settled {
                degradations.push(format!("opponent_slot_{slot}:stat_candidates_level_unsettled"));
            } else if opp_level != 60 {
                degradations.push(format!(
                    "opponent_slot_{slot}:stat_candidates_non_pvp_level_{opp_level}"
                ));
            } else {
                let cultivation = Cultivation {
                    level: 60,
                    ..Cultivation::pvp()
                };
                for (stat, candidates) in sc.to_damage_candidates() {
                    match narrow_stat_interval_by_candidates(
                        &interval,
                        &base,
                        stat,
                        &candidates,
                        cultivation,
                        RoundingMode::Normal,
                    ) {
                        Ok(next) => {
                            interval = next;
                            narrowed = true;
                        }
                        Err(IntervalNarrowError::EmptyCandidates) => {
                            degradations.push(format!(
                                "opponent_slot_{slot}:stat_candidates_empty_{}",
                                ObservedStatKind::from_stat_type(stat).as_str()
                            ));
                        }
                        Err(IntervalNarrowError::EmptyIntersection) => {
                            degradations.push(format!(
                                "opponent_slot_{slot}:stat_candidates_contradict_interval_{}",
                                ObservedStatKind::from_stat_type(stat).as_str()
                            ));
                        }
                    }
                }
            }
        }
    }
    // ADR-540：使用率先验收窄（PVP 标准培养假说下；先验 ≠ 真值，观测优先、冲突让位）。
    if let Some(prior) = prior {
        if level_settled && opp_level == 60 {
            if let Some(variants) =
                prior.stat_variants_at(&base, Cultivation::pvp(), RoundingMode::Normal)
            {
                let mut minmax: [(i32, i32); 6] = [(i32::MAX, i32::MIN); 6];
                for stats in &variants {
                    let vals = [
                        stats.hp,
                        stats.attack,
                        stats.magic_attack,
                        stats.defense,
                        stats.magic_defense,
                        stats.speed,
                    ];
                    for (i, v) in vals.into_iter().enumerate() {
                        minmax[i].0 = minmax[i].0.min(v);
                        minmax[i].1 = minmax[i].1.max(v);
                    }
                }
                let label = format!("prior_conditioned[{}]", prior.species);
                let mut applied_any = false;
                for (idx, (lo, hi)) in minmax.iter().enumerate() {
                    let stat = match idx {
                        0 => StatType::Hp,
                        1 => StatType::Attack,
                        2 => StatType::MagicAttack,
                        3 => StatType::Defense,
                        4 => StatType::MagicDefense,
                        _ => StatType::Speed,
                    };
                    match interval.narrow_by_range(
                        stat,
                        damage_core::stat_interval::StatRange {
                            min: *lo,
                            max: *hi,
                        },
                        &label,
                    ) {
                        Ok(next) => {
                            interval = next;
                            applied_any = true;
                        }
                        Err(_) => {
                            degradations.push(format!(
                                "opponent_slot_{slot}:prior_conditioned_empty_intersection_{}",
                                ObservedStatKind::from_stat_type(stat).as_str()
                            ));
                        }
                    }
                }
                if applied_any {
                    interval.assumptions.push(prior.assumption_line());
                    narrowed = true;
                }
            }
        }
    }
    let out = StatIntervalOut {
        hp: stat_range_out(interval.get(StatType::Hp)),
        attack: stat_range_out(interval.get(StatType::Attack)),
        magic_attack: stat_range_out(interval.get(StatType::MagicAttack)),
        defense: stat_range_out(interval.get(StatType::Defense)),
        magic_defense: stat_range_out(interval.get(StatType::MagicDefense)),
        speed: stat_range_out(interval.get(StatType::Speed)),
        assumptions: interval.assumptions,
        joint_consistent: interval.joint_consistent,
    };
    (out, narrowed)
}

pub(crate) fn opponent_dimension(field: &str) -> &'static str {
    match field {
        "species" => "opponent_species",
        "skills" => "opponent_skills",
        "stats" => "opponent_stats",
        "trait" => "opponent_traits",
        "form" => "opponent_forms",
        _ => "opponent_unknown",
    }
}

fn variant_name(variant: TemplateVariant) -> &'static str {
    match variant {
        TemplateVariant::Default => "default",
        TemplateVariant::A => "a",
        TemplateVariant::B => "b",
    }
}

/// 构建 `belief_snapshot/v1`（纯函数、只读；同输入逐字节一致）。
pub fn build_belief_snapshot(input: &BeliefSnapshotInput<'_>) -> BeliefSnapshot {
    build_belief_snapshot_impl(input, &[], &|_| None)
}

/// 构建 `belief_snapshot/v1`，并入宿主提供的观测候选约束（ADR-478 I2 / ADR-504）。
///
/// - 候选按槽生效于**已揭示**敌方槽位（未揭示槽位忽略，不读隐藏字段）；
/// - 空切片 / 全空候选与 [`build_belief_snapshot`] 逐字节一致（旧调用方零回归）；
/// - 只收窄不扩域；矛盾/空候选/非 PVP 等级/等级未定显式入 `degradations`（失败维
///   保留原区间，已成功收窄的其它维保留；不 panic、不扩域）；
/// - 收窄成功时 `stats_status = "interval_from_base_narrowed"` 且 `assumptions` 追加
///   `narrow[belief_candidates[n=...]]` 标签（沿用 `StatInterval::narrow_by_range`）。
pub fn build_belief_snapshot_with_stat_candidates(
    input: &BeliefSnapshotInput<'_>,
    observed_stat_candidates: &[ObservedSlotStatCandidates],
) -> BeliefSnapshot {
    build_belief_snapshot_impl(input, observed_stat_candidates, &|_| None)
}

/// 构建 `belief_snapshot/v1`，同时并入观测候选约束与物种使用率先验画像（ADR-540）。
///
/// 先验回调由宿主提供（如 `SpeciesUsagePrior::for_species`），使本函数本身仍保持
/// 纯函数/可复现（同一回调与输入 ⇒ 同输出）；未知物种/先验缺失时回调返回 `None`，
/// 结果与 [`build_belief_snapshot_with_stat_candidates`] 逐字节一致。
pub fn build_belief_snapshot_with_priors(
    input: &BeliefSnapshotInput<'_>,
    observed_stat_candidates: &[ObservedSlotStatCandidates],
    prior_for_species: &dyn Fn(&str) -> Option<SpeciesUsagePrior>,
) -> BeliefSnapshot {
    build_belief_snapshot_impl(input, observed_stat_candidates, prior_for_species)
}

fn build_belief_snapshot_impl(
    input: &BeliefSnapshotInput<'_>,
    observed_stat_candidates: &[ObservedSlotStatCandidates],
    prior_for_species: &dyn Fn(&str) -> Option<SpeciesUsagePrior>,
) -> BeliefSnapshot {
    let mut degradations: Vec<String> = Vec::new();
    let mut unknown_dimensions: BTreeSet<String> = BTreeSet::new();
    let mut known_dimensions: BTreeSet<String> = BTreeSet::new();
    let mut provenance: BTreeMap<String, BeliefSource> = BTreeMap::new();
    let mut observed_by_slot: BTreeMap<usize, &ObservedSlotStatCandidates> = BTreeMap::new();
    for sc in observed_stat_candidates {
        if observed_by_slot.contains_key(&sc.slot) {
            degradations.push(format!("observed_stat_candidates:duplicate_slot_{}", sc.slot));
            continue;
        }
        observed_by_slot.insert(sc.slot, sc);
    }

    let state = input.state;
    let own_side = state.sides.get(input.side);
    let opp_side = state.sides.get(1usize.wrapping_sub(input.side));
    if own_side.is_none() || opp_side.is_none() {
        degradations.push("invalid_side_or_missing_sidebar".to_string());
    }

    let identity = SnapshotIdentity {
        epoch: crate::deep_advisor::identity_fingerprint(state),
        state_fingerprint: crate::deep_advisor::state_fingerprint(state),
        revision: input.revision,
        turn: state.turn,
        side: input.side,
        decision_kind: input.decision_kind,
        engine_rev: input.anchors.engine_rev.clone(),
        rules_hash: input.anchors.rules_hash.clone(),
        db_hash: input.anchors.db_hash.clone(),
    };

    // ── revealed（己方用户配置 + 敌方协议已揭示事实）──
    let mut own_pets: Vec<OwnPetRevealed> = Vec::new();
    if let Some(own) = own_side {
        known_dimensions.insert("own_team".to_string());
        for (slot, pet) in own.pets.iter().enumerate() {
            own_pets.push(OwnPetRevealed {
                slot,
                species: pet.spec.name.clone(),
                form_uid: pet.spec.form_uid.clone(),
                level: pet.spec.level,
                hp: pet.current_hp,
                max_hp: pet.max_hp,
                energy: pet.energy,
                energy_cap: pet.energy_cap,
                fainted: pet.fainted,
                active: own.current_idx == slot,
                statuses: statuses_out(pet),
                skills: pet.spec.skills.iter().map(|s| s.name.clone()).collect(),
                trait_name: pet.spec.trait_name.clone(),
                nature_name: pet.spec.nature_name.clone(),
            });
        }
    }
    let own_resonance_magic = own_side.and_then(|s| s.team_spec.resonance_magic.clone());

    let mut opponent_pets: Vec<OpponentRevealedPet> = Vec::new();
    if let Some(opp) = opp_side {
        for slot in 0..opp.pets.len() {
            if !input.visibility.enemy_revealed_slots.contains(&slot) {
                continue;
            }
            let pet = &opp.pets[slot];
            if pet.is_placeholder {
                continue;
            }
            let active = opp.current_idx == slot;
            let basics_visible =
                active && input.visibility.enemy_active_basics_visible && !pet.is_placeholder;
            let mut revealed_skill_set: BTreeSet<String> = input
                .visibility
                .enemy_revealed_skills
                .get(&slot)
                .map(|s| s.iter().cloned().collect())
                .unwrap_or_default();
            let revealed_skill_slots: BTreeMap<usize, String> = input
                .visibility
                .enemy_revealed_skill_slots
                .get(&slot)
                .cloned()
                .unwrap_or_default();
            for name in revealed_skill_slots.values() {
                revealed_skill_set.insert(name.clone());
            }
            let revealed_skills: Vec<String> = revealed_skill_set.into_iter().collect();
            let revealed_form = input
                .visibility
                .enemy_revealed_form_uids
                .get(&slot)
                .cloned()
                .or_else(|| input.visibility.enemy_revealed_forms.get(&slot).cloned());
            opponent_pets.push(OpponentRevealedPet {
                slot,
                species: pet.spec.name.clone(),
                active,
                hp: basics_visible.then_some(pet.current_hp),
                max_hp: basics_visible.then_some(pet.max_hp),
                energy: basics_visible.then_some(pet.energy),
                statuses: basics_visible.then(|| statuses_out(pet)),
                revealed_skills,
                revealed_skill_slots,
                revealed_trait: input.visibility.enemy_revealed_traits.get(&slot).cloned(),
                revealed_form,
            });
        }
        if opponent_pets.iter().any(|p| p.active) {
            known_dimensions.insert("opponent_active_species".to_string());
        }
    }
    provenance.insert("revealed.own".to_string(), BeliefSource::UserConfig);
    provenance.insert("revealed.opponent".to_string(), BeliefSource::Protocol);

    // ── static_hidden（TeamBelief + 对手各槽隐藏配置 / 合法区间）──
    let enemy_slot_count = opp_side.map(|s| s.pets.len()).unwrap_or(0);
    let mut hidden_slots: Vec<OpponentSlotBelief> = Vec::new();
    for slot in 0..enemy_slot_count {
        let slot_is_placeholder = opp_side
            .and_then(|s| s.pets.get(slot))
            .map_or(false, |p| p.is_placeholder);
        let revealed = input.visibility.enemy_revealed_slots.contains(&slot) && !slot_is_placeholder;
        let mut unknown_fields: Vec<UnknownField> = Vec::new();
        let mut slot_provenance: BTreeMap<String, BeliefSource> = BTreeMap::new();
        if !revealed {
            for field in ["species", "skills", "stats", "trait", "form"] {
                unknown_fields.push(UnknownField {
                    field: field.to_string(),
                    reason: "not_revealed".to_string(),
                });
                unknown_dimensions.insert(opponent_dimension(field).to_string());
            }
            hidden_slots.push(OpponentSlotBelief {
                slot,
                revealed: false,
                species: None,
                stat_interval: None,
                stats_status: "not_revealed".to_string(),
                unknown_fields,
                provenance: slot_provenance,
            });
            continue;
        }

        let Some(opp) = opp_side else {
            continue;
        };
        let Some(pet) = opp.pets.get(slot) else {
            continue;
        };
        let species = pet.spec.name.clone();
        slot_provenance.insert("species".to_string(), BeliefSource::Protocol);

        let (stat_interval, stats_status) = match base_stats_from_spec(&pet.spec.base_stats) {
            Some(base) => {
                slot_provenance.insert("stats".to_string(), BeliefSource::Interval);
                provenance.insert("static_hidden.stats".to_string(), BeliefSource::Interval);
                unknown_fields.push(UnknownField {
                    field: "stats".to_string(),
                    reason: "cultivation_iv_nature_unknown".to_string(),
                });
                unknown_dimensions.insert("opponent_stats".to_string());
                let prior = prior_for_species(&species);
                let (interval, narrowed) = stat_interval_out(
                    base,
                    slot,
                    observed_by_slot.get(&slot).copied(),
                    prior.as_ref(),
                    pet.battle_level().max(1),
                    pet.level_down_stacks == 0 && pet.level_override.is_none(),
                    &mut degradations,
                );
                let status = if narrowed {
                    "interval_from_base_narrowed"
                } else {
                    "interval_from_base"
                };
                (Some(interval), status.to_string())
            }
            None => {
                unknown_fields.push(UnknownField {
                    field: "stats".to_string(),
                    reason: "base_stats_missing".to_string(),
                });
                unknown_dimensions.insert("opponent_stats".to_string());
                degradations.push(format!("opponent_slot_{slot}:base_stats_missing"));
                (None, "base_stats_missing".to_string())
            }
        };

        let revealed_skills = input
            .visibility
            .enemy_revealed_skills
            .get(&slot)
            .filter(|s| !s.is_empty());
        if revealed_skills.is_some() {
            slot_provenance.insert("skills".to_string(), BeliefSource::Protocol);
            unknown_fields.push(UnknownField {
                field: "skills".to_string(),
                reason: "revealed_subset_only".to_string(),
            });
            unknown_dimensions.insert("opponent_skills".to_string());
        } else {
            unknown_fields.push(UnknownField {
                field: "skills".to_string(),
                reason: "not_revealed".to_string(),
            });
            unknown_dimensions.insert("opponent_skills".to_string());
        }

        if let Some(trait_name) = input.visibility.enemy_revealed_traits.get(&slot) {
            slot_provenance.insert("trait".to_string(), BeliefSource::Protocol);
            let _ = trait_name; // 已揭示值只进 revealed 块；静态隐藏不重复
        } else {
            unknown_fields.push(UnknownField {
                field: "trait".to_string(),
                reason: "not_revealed".to_string(),
            });
            unknown_dimensions.insert("opponent_traits".to_string());
        }
        if input.visibility.enemy_revealed_forms.contains_key(&slot) {
            slot_provenance.insert("form".to_string(), BeliefSource::Protocol);
        } else {
            unknown_fields.push(UnknownField {
                field: "form".to_string(),
                reason: "not_revealed".to_string(),
            });
            unknown_dimensions.insert("opponent_forms".to_string());
        }

        unknown_fields.sort_by(|a, b| a.field.cmp(&b.field).then(a.reason.cmp(&b.reason)));
        hidden_slots.push(OpponentSlotBelief {
            slot,
            revealed: true,
            species: Some(species),
            stat_interval,
            stats_status,
            unknown_fields,
            provenance: slot_provenance,
        });
    }

    let team_belief = match input.team_belief {
        Some(tb) => {
            provenance.insert("static_hidden.team_belief".to_string(), BeliefSource::PriorHost);
            let mut revealed_species: Vec<String> = tb.revealed_species().iter().cloned().collect();
            revealed_species.sort();
            let mut candidate_probs: Vec<WeightedSpecies> = tb
                .candidate_probs()
                .into_iter()
                .filter(|(_, p)| p.is_finite() && *p > 0.0)
                .map(|(species, probability)| WeightedSpecies {
                    species,
                    probability,
                })
                .collect();
            candidate_probs.sort_by(|a, b| {
                b.probability
                    .total_cmp(&a.probability)
                    .then_with(|| a.species.cmp(&b.species))
            });
            if candidate_probs.is_empty() && !tb.team_known {
                degradations.push("team_belief:empty_candidates".to_string());
            }
            TeamBeliefOut {
                status: "provided".to_string(),
                team_known: tb.team_known,
                revealed_species,
                // 与 absent 分支同口径：按观测已揭示槽位计数（TeamBelief 自身的
                // unrevealed_slots 是 6−revealed_species，可能与本次观测槽位集合不同步）。
                unrevealed_slots: enemy_slot_count
                    .saturating_sub(input.visibility.enemy_revealed_slots.len()),
                candidate_probs,
                source: Some(BeliefSource::PriorHost),
            }
        }
        None => {
            degradations.push("team_belief:absent".to_string());
            unknown_dimensions.insert("opponent_team_belief".to_string());
            TeamBeliefOut {
                status: "absent".to_string(),
                team_known: false,
                revealed_species: Vec::new(),
                unrevealed_slots: enemy_slot_count
                    .saturating_sub(input.visibility.enemy_revealed_slots.len()),
                candidate_probs: Vec::new(),
                source: None,
            }
        }
    };

    // ── intent（ADR-138 实例层只读适配器）──
    let mut intent_out = IntentBlock {
        status: "disabled".to_string(),
        source: None,
        ..Default::default()
    };
    match input.intent {
        None => {
            degradations.push("intent:disabled".to_string());
            unknown_dimensions.insert("opponent_intent".to_string());
        }
        Some(belief) => {
            let alive: Vec<&crate::perception::intent::Hypothesis> = belief.alive().collect();
            if alive.is_empty() {
                intent_out.status = "no_evidence".to_string();
                degradations.push("intent:no_evidence".to_string());
                unknown_dimensions.insert("opponent_intent".to_string());
            } else {
                let sum: f64 = alive.iter().map(|h| h.w).sum();
                let valid = alive.iter().all(|h| h.w.is_finite() && h.w >= 0.0)
                    && sum.is_finite()
                    && sum > 0.0;
                if !valid {
                    intent_out.status = "invalid_weights".to_string();
                    degradations.push("intent:invalid_weights".to_string());
                    unknown_dimensions.insert("opponent_intent".to_string());
                } else {
                    let mut normalized: Vec<(f64, &crate::perception::intent::Hypothesis)> = alive
                        .iter()
                        .map(|h| (h.w / sum, *h))
                        .collect();
                    normalized.sort_by(|a, b| {
                        b.0.total_cmp(&a.0).then_with(|| a.1.id.cmp(&b.1.id))
                    });
                    let effective: f64 = normalized
                        .iter()
                        .filter(|(p, _)| *p > 0.0)
                        .map(|(p, _)| -*p * p.ln())
                        .sum::<f64>()
                        .exp();
                    let top_weight = normalized.first().map(|(p, _)| *p);
                    let hypotheses: Vec<IntentHypothesisOut> = normalized
                        .iter()
                        .take(5)
                        .map(|(p, h)| IntentHypothesisOut {
                            id: h.id,
                            template: h.template.name().to_string(),
                            variant: variant_name(h.variant).to_string(),
                            phase: h.current_phase().code().to_string(),
                            weight: *p,
                            gamescript_label: h.gamescript.as_ref().map(|g| g.label.clone()),
                        })
                        .collect();
                    provenance.insert("intent".to_string(), BeliefSource::Inference);
                    intent_out = IntentBlock {
                        status: "available".to_string(),
                        alive_count: normalized.len(),
                        top_weight,
                        effective_hypotheses: effective,
                        hypotheses,
                        source: Some(BeliefSource::Inference),
                    };
                }
            }
        }
    }

    // ── policy（EnemyModel 后验）──
    let mut policy = PolicyBlock {
        status: "absent".to_string(),
        source: None,
        ..Default::default()
    };
    match input.enemy_model {
        None => {
            degradations.push("policy:absent".to_string());
            unknown_dimensions.insert("opponent_policy".to_string());
        }
        Some(em) => {
            let posterior = em.posterior();
            let valid = posterior.len() == 5
                && posterior.iter().all(|p| p.is_finite() && *p >= 0.0)
                && posterior.iter().sum::<f64>() > 0.0;
            if !valid {
                policy.status = "invalid_posterior".to_string();
                degradations.push("policy:invalid_posterior".to_string());
                unknown_dimensions.insert("opponent_policy".to_string());
            } else {
                let habit = em.habit_snapshot(8);
                let observed_turns = em.observed_turns();
                provenance.insert("policy".to_string(), BeliefSource::Engine);
                known_dimensions.insert("opponent_policy".to_string());
                if observed_turns == 0 {
                    degradations.push("policy:no_observations".to_string());
                }
                policy = PolicyBlock {
                    status: if observed_turns == 0 {
                        "no_evidence".to_string()
                    } else {
                        "available".to_string()
                    },
                    observed_turns,
                    style_posterior: TacticalStyle::ALL
                        .iter()
                        .zip(posterior.iter())
                        .map(|(style, p)| StylePosteriorOut {
                            style: style.name().to_string(),
                            probability: *p,
                        })
                        .collect(),
                    action_kind_counts: vec![
                        ActionKindCountOut {
                            kind: "attack".to_string(),
                            count: habit.kind_counts[0],
                        },
                        ActionKindCountOut {
                            kind: "switch".to_string(),
                            count: habit.kind_counts[1],
                        },
                        ActionKindCountOut {
                            kind: "other".to_string(),
                            count: habit.kind_counts[2],
                        },
                    ],
                    top_action_identities: habit
                        .top_identities
                        .into_iter()
                        .map(|(identity, count)| IdentityCountOut { identity, count })
                        .collect(),
                    source: Some(BeliefSource::Engine),
                };
            }
        }
    }

    // ── uncertainty ──
    let effective_team_candidates = {
        let probs = &team_belief.candidate_probs;
        if probs.is_empty() {
            None
        } else {
            let sum_sq: f64 = probs.iter().map(|p| p.probability * p.probability).sum();
            if sum_sq.is_finite() && sum_sq > 0.0 {
                Some(1.0 / sum_sq)
            } else {
                None
            }
        }
    };
    degradations.push("effective_worlds:not_computed_in_batch_a".to_string());
    unknown_dimensions.insert("uncertainty.effective_worlds".to_string());

    // ADR-487 / DBT-AI-003 ②：版本锚缺失必须显式降级（不静默留空串；与协议观测适配器
    // `observed.rs` 同一码表，产品快照缺锚时在 degradations 里可审计）。
    if input.anchors.engine_rev.trim().is_empty() {
        degradations.push("anchors:engine_rev_missing".to_string());
    }
    if input.anchors.rules_hash.trim().is_empty() {
        degradations.push("anchors:rules_hash_missing".to_string());
    }
    if input.anchors.db_hash.trim().is_empty() {
        degradations.push("anchors:db_hash_missing".to_string());
    }

    let mut unknown_dimensions: Vec<String> = unknown_dimensions.into_iter().collect();
    unknown_dimensions.sort();
    let known_dimensions: Vec<String> = known_dimensions.into_iter().collect();
    degradations.sort();
    degradations.dedup();

    let mut snapshot = BeliefSnapshot {
        schema_version: BELIEF_SNAPSHOT_SCHEMA.to_string(),
        identity,
        revealed: RevealedBlock {
            own_source: BeliefSource::UserConfig,
            opponent_source: BeliefSource::Protocol,
            own_pets,
            own_resonance_magic,
            opponent_pets,
        },
        static_hidden: StaticHiddenBlock {
            prior_version: input.anchors.prior_version.clone(),
            team_belief,
            opponent_slots: hidden_slots,
            unknown_dimensions: unknown_dimensions.clone(),
        },
        intent: intent_out,
        policy,
        uncertainty: UncertaintyBlock {
            calibration_version: input.anchors.calibration_version.clone(),
            unknown_dimensions,
            known_dimensions,
            effective_team_candidates,
            effective_worlds: None,
        },
        provenance,
        degradations,
        snapshot_hash: String::new(),
    };
    snapshot.snapshot_hash = snapshot.compute_content_hash();
    snapshot
}

#[cfg(test)]
mod tests {
    use super::*;

    use battle_core::models::battle_action::BattleAction;
    use battle_core::models::battle_pet_spec::BattlePetSpec;
    use battle_core::models::battle_state::BattleSide;
    use battle_core::models::battle_team_spec::BattleTeamSpec;
    use battle_core::models::battle_skill_spec::BattleSkillSpec;
    use battle_core::models::pet_battle_state::PetBattleState;

    use crate::enemy_model::EnemyModel;
    use crate::perception::belief::stat_candidates::{
        ObservedNatureDirection, ObservedStatCandidate,
    };
    use crate::perception::intent::{Hypothesis, TemplateKind};

    fn mk_pet(name: &str, base: i32, skill: &str) -> PetBattleState {
        let stat = |v: i32| PetStatsSpec {
            hp: v,
            attack: v,
            magic_attack: v,
            defense: v,
            magic_defense: v,
            speed: v,
        };
        let spec = BattlePetSpec {
            id: format!("id-{name}"),
            name: name.to_string(),
            types: vec!["normal".to_string()],
            level: 60,
            trait_name: Some(format!("trait-{name}")),
            nature_name: Some("开朗".to_string()),
            skills: vec![BattleSkillSpec {
                id: format!("skill-{name}"),
                name: skill.to_string(),
                power: 80,
                r#type: "normal".to_string(),
                category: "physical".to_string(),
                ..Default::default()
            }],
            stats: stat(base + 50),
            base_stats: stat(base),
            ..Default::default()
        };
        let mut pet = PetBattleState::new(spec, 1, 300, 5, 10);
        pet.current_hp = 250;
        pet
    }

    fn mk_state() -> BattleState {
        let own = BattleSide {
            team_spec: BattleTeamSpec {
                player_id: "p0".into(),
                player_name: "own".into(),
                pets: vec![],
                resonance_magic: Some("光合治愈".into()),
            },
            pets: vec![mk_pet("己方甲", 120, "光合"), mk_pet("己方乙", 110, "撞击")],
            current_idx: 0,
            lives: 4,
            ..Default::default()
        };
        let enemy = BattleSide {
            team_spec: BattleTeamSpec {
                player_id: "p1".into(),
                player_name: "enemy".into(),
                pets: vec![],
                resonance_magic: None,
            },
            pets: vec![
                mk_pet("ENEMY_SECRET_SPECIES", 130, "SECRET_SKILL"),
                mk_pet("ENEMY_HIDDEN_BACKLINE", 100, "SECRET_SKILL_2"),
            ],
            current_idx: 0,
            lives: 4,
            ..Default::default()
        };
        BattleState {
            sides: vec![own, enemy],
            turn: 3,
            ..Default::default()
        }
    }

    fn anchors() -> VersionAnchors {
        VersionAnchors {
            engine_rev: "rev-test".into(),
            rules_hash: "rules-test".into(),
            db_hash: "db-test".into(),
            prior_version: None,
            calibration_version: None,
        }
    }

    #[test]
    fn fnv_reference_vector() {
        assert_eq!(fnv1a64_hex(b"a"), "af63dc4c8601ec8c");
    }

    #[test]
    fn hidden_fields_do_not_leak_when_nothing_revealed() {
        let state = mk_state();
        let anchors = anchors();
        let vis = ObservedVisibility::default();
        let snap = build_belief_snapshot(&BeliefSnapshotInput {
            state: &state,
            side: 0,
            decision_kind: DecisionKind::ActionSelection,
            revision: 0,
            anchors: &anchors,
            visibility: &vis,
            enemy_model: None,
            team_belief: None,
            intent: None,
        });
        let json = snap.canonical_json();
        for secret in [
            "ENEMY_SECRET_SPECIES",
            "ENEMY_HIDDEN_BACKLINE",
            "SECRET_SKILL",
            "SECRET_SKILL_2",
            "trait-ENEMY_SECRET_SPECIES",
            "trait-ENEMY_HIDDEN_BACKLINE",
        ] {
            assert!(
                !json.contains(secret),
                "未揭示敌方隐藏字段泄漏到快照: {secret}"
            );
        }
        assert_eq!(snap.schema_version, BELIEF_SNAPSHOT_SCHEMA);
        assert!(snap.revealed.opponent_pets.is_empty());
        assert!(snap
            .static_hidden
            .opponent_slots
            .iter()
            .all(|s| !s.revealed && s.species.is_none() && s.stat_interval.is_none()));
        assert!(snap.intent.status == "disabled");
        assert!(snap.intent.source.is_none());
        assert!(snap.policy.status == "absent");
        assert!(snap.unknown_dimensions_contains("opponent_team_belief"));
        assert!(snap.hash_is_valid());
    }

    impl BeliefSnapshot {
        fn unknown_dimensions_contains(&self, name: &str) -> bool {
            self.uncertainty.unknown_dimensions.iter().any(|d| d == name)
        }
    }

    #[test]
    fn revealed_active_slot_builds_interval_and_keeps_identity_coordinates() {
        let state = mk_state();
        let anchors = anchors();
        let mut vis = ObservedVisibility::default();
        vis.enemy_revealed_slots.insert(0);
        vis.enemy_active_basics_visible = true;
        let mut em = EnemyModel::new();
        em.observe_kind(
            crate::enemy_model::EnemyActionKind::Attack,
            "attack".to_string(),
        );
        let mut tb_pool = std::collections::HashMap::new();
        tb_pool.insert("己方甲".to_string(), 0.6);
        tb_pool.insert("己方乙".to_string(), 0.4);
        let tb = TeamBelief::new(tb_pool, false, None);
        let bs = BeliefState::new(vec![
            Hypothesis::from_template(1, TemplateKind::T1, TemplateVariant::Default, 0.7),
            Hypothesis::from_template(2, TemplateKind::T3, TemplateVariant::Default, 0.3),
        ]);
        let snap = build_belief_snapshot(&BeliefSnapshotInput {
            state: &state,
            side: 0,
            decision_kind: DecisionKind::ActionSelection,
            revision: 2,
            anchors: &anchors,
            visibility: &vis,
            enemy_model: Some(&em),
            team_belief: Some(&tb),
            intent: Some(&bs),
        });
        assert_eq!(snap.identity.epoch, crate::deep_advisor::identity_fingerprint(&state));
        assert_eq!(
            snap.identity.state_fingerprint,
            crate::deep_advisor::state_fingerprint(&state)
        );
        assert_eq!(snap.identity.revision, 2);
        assert_eq!(snap.revealed.own_pets.len(), 2);
        assert_eq!(snap.revealed.own_source, BeliefSource::UserConfig);
        assert_eq!(snap.revealed.opponent_pets.len(), 1);
        let op = &snap.revealed.opponent_pets[0];
        assert_eq!(op.species, "ENEMY_SECRET_SPECIES");
        assert_eq!(op.hp, Some(250));
        assert_eq!(op.revealed_skills.len(), 0);
        let slot0 = &snap.static_hidden.opponent_slots[0];
        assert!(slot0.revealed);
        assert_eq!(slot0.stats_status, "interval_from_base");
        let interval = slot0.stat_interval.as_ref().expect("合法区间");
        assert!(interval.hp.min <= interval.hp.max);
        assert!(!interval.joint_consistent, "未知个体/性格必须标保守外包");
        assert_eq!(snap.intent.status, "available");
        assert_eq!(snap.intent.hypotheses.len(), 2);
        assert!((snap.intent.hypotheses[0].weight - 0.7).abs() < 1e-12);
        assert_eq!(snap.policy.status, "available");
        assert_eq!(snap.policy.observed_turns, 1);
        assert_eq!(snap.policy.style_posterior.len(), 5);
        assert_eq!(snap.static_hidden.team_belief.status, "provided");
        assert!(snap
            .static_hidden
            .team_belief
            .candidate_probs
            .windows(2)
            .all(|w| w[0].probability >= w[1].probability));
        assert!(snap.uncertainty.effective_team_candidates.is_some());
        assert_eq!(snap.uncertainty.effective_worlds, None);
        assert_eq!(snap.provenance.get("revealed.own"), Some(&BeliefSource::UserConfig));
        assert_eq!(
            snap.provenance.get("static_hidden.stats"),
            Some(&BeliefSource::Interval)
        );
        assert_eq!(slot0.provenance.get("stats"), Some(&BeliefSource::Interval));
        assert!(snap.hash_is_valid());
    }

    #[test]
    fn deterministic_roundtrip_and_revision_changes_hash() {
        let state = mk_state();
        let anchors = anchors();
        let mut vis = ObservedVisibility::default();
        vis.enemy_revealed_slots.insert(0);
        let build = |revision: u32| {
            build_belief_snapshot(&BeliefSnapshotInput {
                state: &state,
                side: 0,
                decision_kind: DecisionKind::ForcedSwitch,
                revision,
                anchors: &anchors,
                visibility: &vis,
                enemy_model: None,
                team_belief: None,
                intent: None,
            })
        };
        let a = build(0);
        let b = build(0);
        assert_eq!(a.canonical_json(), b.canonical_json());
        assert_eq!(a.snapshot_hash, b.snapshot_hash);
        let c = build(1);
        assert_ne!(a.snapshot_hash, c.snapshot_hash);
        let rt: BeliefSnapshot = serde_json::from_str(&a.canonical_json()).unwrap();
        assert_eq!(rt, a);
        assert!(rt.hash_is_valid());
        // 缺省兼容：所有顶层/块字段带默认值，旧/最小载荷可反序列化（不 panic）。
        let minimal: BeliefSnapshot = serde_json::from_str("{}").unwrap();
        assert_eq!(minimal.schema_version, "");
        assert!(minimal.revealed.own_pets.is_empty());
    }

    #[test]
    fn missing_base_stats_is_explicit_unknown_not_point_value() {
        let mut state = mk_state();
        state.sides[1].pets[0].spec.base_stats = PetStatsSpec::default();
        let anchors = anchors();
        let mut vis = ObservedVisibility::default();
        vis.enemy_revealed_slots.insert(0);
        vis.enemy_active_basics_visible = true;
        let snap = build_belief_snapshot(&BeliefSnapshotInput {
            state: &state,
            side: 0,
            decision_kind: DecisionKind::ActionSelection,
            revision: 0,
            anchors: &anchors,
            visibility: &vis,
            enemy_model: None,
            team_belief: None,
            intent: None,
        });
        let slot0 = &snap.static_hidden.opponent_slots[0];
        assert_eq!(slot0.stats_status, "base_stats_missing");
        assert!(slot0.stat_interval.is_none());
        assert!(snap
            .degradations
            .iter()
            .any(|d| d == "opponent_slot_0:base_stats_missing"));
        // 面板点值 180 不得被当成已知静态属性输出
        assert!(!snap.canonical_json().contains("\"interval_from_base\""));
    }

    #[test]
    fn missing_version_anchors_are_explicit_degradations() {
        let state = mk_state();
        let vis = ObservedVisibility::default();
        let empty = VersionAnchors::default();
        let snap = build_belief_snapshot(&BeliefSnapshotInput {
            state: &state,
            side: 0,
            decision_kind: DecisionKind::ActionSelection,
            revision: 0,
            anchors: &empty,
            visibility: &vis,
            enemy_model: None,
            team_belief: None,
            intent: None,
        });
        for code in [
            "anchors:engine_rev_missing",
            "anchors:rules_hash_missing",
            "anchors:db_hash_missing",
        ] {
            assert!(
                snap.degradations.iter().any(|d| d == code),
                "缺锚必须显式降级: {code} / {:?}",
                snap.degradations
            );
        }
        // 锚齐全时不得出现缺失降级（产品路径锚非空）。
        let anchors = anchors();
        let snap_ok = build_belief_snapshot(&BeliefSnapshotInput {
            state: &state,
            side: 0,
            decision_kind: DecisionKind::ActionSelection,
            revision: 0,
            anchors: &anchors,
            visibility: &vis,
            enemy_model: None,
            team_belief: None,
            intent: None,
        });
        assert!(
            snap_ok
                .degradations
                .iter()
                .all(|d| !d.starts_with("anchors:")),
            "锚齐全不得报 anchors 缺失: {:?}",
            snap_ok.degradations
        );
    }

    #[test]
    fn source_enum_has_no_visual_authority() {
        let names = [
            BeliefSource::Protocol,
            BeliefSource::Engine,
            BeliefSource::PriorHost,
            BeliefSource::Interval,
            BeliefSource::Inference,
            BeliefSource::UserConfig,
        ];
        assert!(names.iter().all(|s| !s.as_str().contains("visual")));
        let json = serde_json::to_string(&names).unwrap();
        assert!(!json.contains("visual"));
    }

    #[test]
    fn intent_adapter_is_read_only_and_reports_no_evidence() {
        let state = mk_state();
        let anchors = anchors();
        let vis = ObservedVisibility::default();
        let empty = BeliefState::new(Vec::new());
        let snap = build_belief_snapshot(&BeliefSnapshotInput {
            state: &state,
            side: 0,
            decision_kind: DecisionKind::ActionSelection,
            revision: 0,
            anchors: &anchors,
            visibility: &vis,
            enemy_model: None,
            team_belief: None,
            intent: Some(&empty),
        });
        assert_eq!(snap.intent.status, "no_evidence");
        assert!(snap.intent.source.is_none());
        // 不允许把 BeliefAction 写入任何字段：本模块没有写入口（只读函数返回新快照）
        let _ = BattleAction::Wait;
    }

    fn revealed_slot0_vis() -> ObservedVisibility {
        let mut vis = ObservedVisibility::default();
        vis.enemy_revealed_slots.insert(0);
        vis
    }

    fn slot_cand(
        slot: usize,
        kind: ObservedStatKind,
        pairs: &[(i32, ObservedNatureDirection)],
    ) -> ObservedSlotStatCandidates {
        ObservedSlotStatCandidates {
            slot,
            by_stat: vec![(
                kind,
                pairs
                    .iter()
                    .map(|(iv, direction)| ObservedStatCandidate {
                        iv: *iv,
                        direction: *direction,
                    })
                    .collect(),
            )],
        }
    }

    fn input_for<'a>(
        state: &'a BattleState,
        anchors: &'a VersionAnchors,
        vis: &'a ObservedVisibility,
    ) -> BeliefSnapshotInput<'a> {
        BeliefSnapshotInput {
            state,
            side: 0,
            decision_kind: DecisionKind::ActionSelection,
            revision: 0,
            anchors,
            visibility: vis,
            enemy_model: None,
            team_belief: None,
            intent: None,
        }
    }

    #[test]
    fn stat_candidates_narrow_interval_and_empty_keeps_legacy() {
        let state = mk_state();
        let anchors = anchors();
        let vis = revealed_slot0_vis();
        let input = input_for(&state, &anchors, &vis);
        let base_snap = build_belief_snapshot(&input);
        // 空切片 / 全空候选 ⇒ 与旧路径逐字节一致。
        let empty_slice = build_belief_snapshot_with_stat_candidates(&input, &[]);
        assert_eq!(base_snap.canonical_json(), empty_slice.canonical_json());
        assert_eq!(base_snap.snapshot_hash, empty_slice.snapshot_hash);
        let empty_slot = ObservedSlotStatCandidates { slot: 0, by_stat: vec![] };
        let empty_slot_snap = build_belief_snapshot_with_stat_candidates(&input, &[empty_slot]);
        assert_eq!(base_snap.canonical_json(), empty_slot_snap.canonical_json());

        let cand = slot_cand(
            0,
            ObservedStatKind::Attack,
            &[(0, ObservedNatureDirection::Neutral)],
        );
        let narrowed = build_belief_snapshot_with_stat_candidates(&input, &[cand.clone()]);
        let narrowed_again = build_belief_snapshot_with_stat_candidates(&input, &[cand]);
        assert_eq!(narrowed.canonical_json(), narrowed_again.canonical_json());
        let slot_base = base_snap.static_hidden.opponent_slots[0]
            .stat_interval
            .as_ref()
            .expect("基础区间");
        let slot_narrow = narrowed.static_hidden.opponent_slots[0]
            .stat_interval
            .as_ref()
            .expect("收窄区间");
        assert_eq!(
            narrowed.static_hidden.opponent_slots[0].stats_status,
            "interval_from_base_narrowed"
        );
        assert_eq!(slot_narrow.hp.min, slot_base.hp.min);
        assert_eq!(slot_narrow.hp.max, slot_base.hp.max);
        assert!(slot_narrow.attack.min >= slot_base.attack.min);
        assert!(slot_narrow.attack.max <= slot_base.attack.max);
        assert!(
            slot_narrow.attack.max - slot_narrow.attack.min
                < slot_base.attack.max - slot_base.attack.min,
            "攻击区间必须收窄: base=[{},{}] narrow=[{},{}]",
            slot_base.attack.min,
            slot_base.attack.max,
            slot_narrow.attack.min,
            slot_narrow.attack.max
        );
        assert!(slot_narrow
            .assumptions
            .iter()
            .any(|a| a.contains("belief_candidates")));
        assert_ne!(base_snap.snapshot_hash, narrowed.snapshot_hash);

        // 未揭示槽位的候选被忽略（不读隐藏字段、不改快照）。
        let hidden_cand = slot_cand(
            1,
            ObservedStatKind::Attack,
            &[(0, ObservedNatureDirection::Neutral)],
        );
        let hidden_snap = build_belief_snapshot_with_stat_candidates(&input, &[hidden_cand]);
        assert_eq!(base_snap.canonical_json(), hidden_snap.canonical_json());
        assert!(hidden_snap.static_hidden.opponent_slots[1].stat_interval.is_none());
        assert_eq!(
            hidden_snap.static_hidden.opponent_slots[1].stats_status,
            "not_revealed"
        );
    }

    #[test]
    fn stat_candidates_contradiction_records_degradation_and_keeps_interval() {
        let state = mk_state();
        let anchors = anchors();
        let vis = revealed_slot0_vis();
        let input = input_for(&state, &anchors, &vis);
        let base_snap = build_belief_snapshot(&input);
        let bad = slot_cand(
            0,
            ObservedStatKind::Attack,
            &[(9999, ObservedNatureDirection::Neutral)],
        );
        let snap = build_belief_snapshot_with_stat_candidates(&input, &[bad]);
        assert_eq!(
            snap.static_hidden.opponent_slots[0].stats_status,
            "interval_from_base"
        );
        assert!(snap
            .degradations
            .iter()
            .any(|d| d == "opponent_slot_0:stat_candidates_contradict_interval_attack"));
        assert_eq!(
            snap.static_hidden.opponent_slots[0].stat_interval.as_ref().map(|s| s.attack.clone()),
            base_snap.static_hidden.opponent_slots[0].stat_interval.as_ref().map(|s| s.attack.clone()),
            "矛盾候选不得改写区间（保留旧区间 + 显式降级）"
        );
        // 重复槽位：保留首个，后续忽略并显式降级。
        let dup = build_belief_snapshot_with_stat_candidates(
            &input,
            &[
                slot_cand(0, ObservedStatKind::Attack, &[(0, ObservedNatureDirection::Neutral)]),
                slot_cand(0, ObservedStatKind::Attack, &[(42, ObservedNatureDirection::Neutral)]),
            ],
        );
        assert!(dup
            .degradations
            .iter()
            .any(|d| d == "observed_stat_candidates:duplicate_slot_0"));
    }

    #[test]
    fn stat_candidates_skip_when_level_unsettled_or_non_pvp() {
        let anchors = anchors();
        let vis = revealed_slot0_vis();
        let cand = slot_cand(
            0,
            ObservedStatKind::Attack,
            &[(0, ObservedNatureDirection::Neutral)],
        );

        let mut unsettled = mk_state();
        unsettled.sides[1].pets[0].level_down_stacks = 1;
        let input = input_for(&unsettled, &anchors, &vis);
        let snap = build_belief_snapshot_with_stat_candidates(&input, &[cand.clone()]);
        assert_eq!(
            snap.static_hidden.opponent_slots[0].stats_status,
            "interval_from_base"
        );
        assert!(snap
            .degradations
            .iter()
            .any(|d| d == "opponent_slot_0:stat_candidates_level_unsettled"));

        let mut non_pvp = mk_state();
        non_pvp.sides[1].pets[0].spec.level = 50;
        let input = input_for(&non_pvp, &anchors, &vis);
        let snap = build_belief_snapshot_with_stat_candidates(&input, &[cand]);
        assert_eq!(
            snap.static_hidden.opponent_slots[0].stats_status,
            "interval_from_base"
        );
        assert!(snap
            .degradations
            .iter()
            .any(|d| d == "opponent_slot_0:stat_candidates_non_pvp_level_50"));
    }

    /// ADR-540：有使用率先验的物种，在 PVP 标准假说下静态区间比合法全域更窄，
    /// 且先验来源/覆盖显式写入 assumptions；未知物种保持原宽区间（不套全局分布）。
    #[test]
    fn prior_narrows_stat_interval_only_for_known_species() {
        let anchors = anchors();
        let vis = revealed_slot0_vis();

        let mut state = mk_state();
        state.sides[1].pets[0].spec.name = "冥古龙".to_string();
        let input = input_for(&state, &anchors, &vis);
        let base = build_belief_snapshot(&input);
        let with_prior = build_belief_snapshot_with_priors(
            &input,
            &[],
            &SpeciesUsagePrior::for_species,
        );
        let base_iv = base.static_hidden.opponent_slots[0]
            .stat_interval
            .as_ref()
            .expect("合法区间");
        let prior_iv = with_prior.static_hidden.opponent_slots[0]
            .stat_interval
            .as_ref()
            .expect("先验区间");
        assert!(
            prior_iv
                .assumptions
                .iter()
                .any(|a| a.contains("prior_conditioned[species=冥古龙")),
            "先验假设须留痕: {:?}",
            prior_iv.assumptions
        );
        let width_sum = |iv: &StatIntervalOut| -> i64 {
            [
                iv.hp,
                iv.attack,
                iv.magic_attack,
                iv.defense,
                iv.magic_defense,
                iv.speed,
            ]
            .iter()
            .map(|r| (r.max - r.min) as i64)
            .sum()
        };
        let base_width = width_sum(base_iv);
        let prior_width = width_sum(prior_iv);
        assert!(
            prior_width < base_width,
            "先验区间应更窄: prior={prior_width} base={base_width}"
        );
        assert_eq!(
            with_prior.static_hidden.opponent_slots[0].stats_status,
            "interval_from_base_narrowed"
        );

        // 未知名物种：先验回调返回 None ⇒ 与无先验路径逐字节一致。
        let unknown_state = mk_state();
        let unknown_input = input_for(&unknown_state, &anchors, &vis);
        let a = build_belief_snapshot(&unknown_input);
        let b = build_belief_snapshot_with_priors(
            &unknown_input,
            &[],
            &SpeciesUsagePrior::for_species,
        );
        assert_eq!(a.canonical_json(), b.canonical_json());
        assert_eq!(a.snapshot_hash, b.snapshot_hash);
    }
}
