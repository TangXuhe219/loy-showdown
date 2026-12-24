//! ADR-487 Batch B · 确定性信念世界采样器 `BeliefWorldSampler`（`belief_world/v1`）。
//!
//! ## 当前实际实现效果
//! - **纯函数**（F12 / L2-004，无 IO、无全局状态）：输入当前决策点的 `BeliefSnapshot` +
//!   调用方注入的合法域 `BeliefWorldDomain` + 可选使用率先验 `PriorBundle`，输出 K 个
//!   「对手隐藏配置世界」及后验权重；同输入/同 seed 逐值一致。
//! - **每决策点重采样**（CORR-BATTLE-093 / ADR-487 §5.2）：不开局冻结技能/特性集合；
//!   调用方在每个决策点重建 `belief_snapshot` 后再调本采样器，已揭示项逐步 pin 真、
//!   未揭示项保留分布。
//! - **技能面三源（不冻结单一 4 技能集合）**：
//!   1. 已揭示（协议观测/施放史，保留槽位下标）→ pin 到对应槽位（`observed`）；
//!   2. 未揭示槽 → 使用率/组建先验候选（`PriorBundle::builds_for` 有序组建 → 逐槽边际
//!      `skill_share` 收缩）；先验缺失时显式降级到学习面均匀（`prior_missing_uniform`）；
//!      号位顺序保留：先验组建本身是有序 4 技能，逐槽填充按下标；
//!   3. 随机/变形技能（借用/复写/取念/随机格）是引擎运行期逐回合行为，**不写入携带槽**、
//!      不冻结；本采样器在 `degradations` 显式登记 `skills:random_skill_channel_not_modeled`；
//! - **特性独立于技能**：已揭示 pin；未揭示取形态域候选分布（DB 形态特性）；域缺失时
//!   显式 `trait_domain_missing_assumed_none`；
//! - **物种**：已揭示槽 pin；未揭示槽按「阵容假设」动态先验——优先用 `PriorBundle`
//!   阵容模板（与已揭示物种一致的模板按 share 后验加权、每世界抽一个模板补足后备槽），
//!   无模板则退到 TeamBelief/使用率边际分布，再无则域均匀；全部降级显式登记；
//! - **面板六维**：在合法离散域（31 性格 × 合法个体档位 × PVP 标准培养）按世界种子采样
//!   点值，经引擎单点公式 `damage_core::calculate_pet_stats_at` 计算（L1-018 不手写公式）；
//!   快照给合法区间时做拒绝重采样约束；紧约束下 16 次拒绝耗尽时走确定性逐维恢复扫描
//!   （ADR-504：31 性格 × 逐维合法原始个体档 ≤3 维非零；命中留
//!   `stats:interval_rejection_exhausted_recovered_by_scan`，无可行解才留旧降级接受区间外）；
//! - **v2 公开先验消费（ADR-531 P2）**：
//!   - 性格 / 个体加点：优先阵容模板内单宠条件先验（`teams.templates[].members`），
//!     次之物种级先验（`species[].natures` / `iv_patterns`）；**低支持收缩（ADR-531
//!     P2.1）**：样本量低于 `min_species_samples` 时按 `alpha = n/(n+k)` 向父层
//!     （成员→物种→全局→合法域均匀）收缩，达到阈值才直采自身分布（来源标签带
//!     `_shrunk` 留痕）；缺失或全零显式回退域均匀（31 性格 × 合法个体域）并留降级码；
//!   - 阵容内条件配招：选中模板且该物种在模板内时优先 `members[].builds`（低支持同样
//!     向物种级 `builds_for` 收缩）/ `members[].skill_share`，否则回落物种级
//!     `builds_for` / `skill_share`；
//!   - 对手共鸣魔法：优先模板 `resonances`（次之 `resonance` 单值），否则全局
//!     `global.resonance`，按世界种子采样后写入 `SampledBeliefWorld.resonance_magic`，
//!     物化时按引擎 `resonance_max_uses` 初始化次数（剩余次数按满额假设，留降级码）；
//!     无来源时维持旧行为（按无共鸣 + `world:opponent_resonance_not_modeled_assumed_none`）；
//!   - 以上先验均只来自调用方注入的 `PriorBundle`（公开数据），**不读当前局隐藏真值**；
//!     同公开观测/同 prior/同 seed 逐值一致；
//! - **回退**：快照版本不匹配 / hash 无效 / 缺域 / 域缺物种或技能 / K 非法 → 返回
//!   `fallback_reason`（调用方走单世界旧行为并留原因码）；
//! - **世界权重**：阵容假设后验权重（或边际 1.0）归一化后给出；`effective_worlds`
//!   = 1/Σw²，随 K 与信念集中度变化（验收锚）。
//!
//! 合规：✅ L1-016 / L1-018 / L1-019 / L1-020 / ADR-140 / ADR-179 / ADR-531；F8 / F12。

use std::collections::{BTreeMap, BTreeSet, HashMap};

use serde::{Deserialize, Serialize};

use battle_core::engine::{resonance_max_uses, resonance_type_key};
use battle_core::models::battle_pet_spec::PetStatsSpec;
use battle_core::models::battle_skill_spec::BattleSkillSpec;
use battle_core::models::battle_state::BattleState;
use battle_core::models::pet_battle_state::PetBattleState;
use damage_core::cultivation::{effective_ivs, Cultivation, PVP_STANDARD_STAGE, RAW_IV_VALUES};
use damage_core::damage_core::{
    calculate_pet_stats_at, IndividualValues, NatureModifier, PetBaseStats, RoundingMode, StatType,
};
use damage_core::nature_modifier_by_bare_name;
use damage_core::stat_reverse::all_natures;

use crate::rng::SimpleRng;

use super::prior_bundle::{PriorBundle, SmoothedIvPrior, TeamMemberPrior};
use super::snapshot::{BeliefSnapshot, StatIntervalOut, BELIEF_SNAPSHOT_SCHEMA};

/// 世界集合契约版本。
pub const BELIEF_WORLD_SCHEMA: &str = "belief_world/v1";
/// 合法域版本字段缺省时的占位名。
pub const DOMAIN_VERSION_UNKNOWN: &str = "unknown";

/// 采样器世界数上限（防御配置爆炸；与 self-play `HiddenWorldConfig` 的 32 对齐）。
pub const MAX_WORLDS: u32 = 32;
/// 阵容假设数上限（预算参数默认值）。
pub const DEFAULT_MAX_LINEUP_HYPOTHESES: usize = 8;
/// 区间拒绝重采样最大尝试次数。
const INTERVAL_REJECTION_ATTEMPTS: u32 = 16;

// ─────────────────────────── 合法域（宿主注入） ───────────────────────────

/// 单个形态的合法域（宠物隐藏配置可取值来源；由宿主从种子库/数据源注入，纯数据）。
#[derive(Debug, Clone, PartialEq)]
pub struct FormDomain {
    pub form_uid: String,
    pub species: String,
    /// 六维种族值（HP/物攻/魔攻/物防/魔防/速度）。
    pub base_stats: [i32; 6],
    pub types: Vec<String>,
    /// 该形态的种族特性名（DB `pet_forms.trait_name`；None = 数据库无特性）。
    pub trait_name: Option<String>,
    /// 特性候选分布（当前实现 = `trait_name` 单元素；多特性来源留扩展）。
    pub trait_candidates: Vec<String>,
    /// 可学习技能面（有序去重；对应引擎 `skills_all_for_form` 口径）。
    pub learnable_skills: Vec<String>,
    /// 该形态特性对应的引擎初始能量 / 能量上限 / 初始生命百分比（域构建期经
    /// `TraitRegistry` 单点求得；L1-018，采样/物化不手写规则数值）。
    pub initial_energy: i32,
    pub energy_cap: i32,
    pub initial_hp_percent: f64,
}

/// 信念世界合法域：物种/形态 × 合法域 + 技能 full spec（供物化 `BattleState`）。
#[derive(Debug, Clone, Default)]
pub struct BeliefWorldDomain {
    /// 域版本锚（如 db_hash / prior_version；仅审计与报告用）。
    pub version: String,
    /// form_uid → 形态域。
    pub forms: BTreeMap<String, FormDomain>,
    /// 物种名（`BattlePetSpec.name`）→ 主形态 form_uid。
    pub by_species: BTreeMap<String, String>,
    /// 技能名 → 完整技能 spec（物化 `BattlePetSpec.skills` / 全局技能池用）。
    pub skills: BTreeMap<String, BattleSkillSpec>,
}

impl BeliefWorldDomain {
    /// 按物种名 + 可选已揭示 form_uid 解析形态域。
    pub fn form_for(&self, species: &str, revealed_form: Option<&str>) -> Option<&FormDomain> {
        if let Some(uid) = revealed_form {
            if let Some(f) = self.forms.get(uid) {
                if f.species == species || !self.by_species.contains_key(species) {
                    return Some(f);
                }
            }
        }
        let uid = self.by_species.get(species)?;
        self.forms.get(uid)
    }

    pub fn is_empty(&self) -> bool {
        self.forms.is_empty() || self.by_species.is_empty() || self.skills.is_empty()
    }
}

// ─────────────────────────── 采样配置与输出 ───────────────────────────

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BeliefWorldConfig {
    /// 采样世界数 K（1..=MAX_WORLDS）。
    pub k: u32,
    /// 阵容假设候选上限（预算参数）。
    pub max_lineup_hypotheses: usize,
}

impl Default for BeliefWorldConfig {
    fn default() -> Self {
        Self {
            k: 3,
            max_lineup_hypotheses: DEFAULT_MAX_LINEUP_HYPOTHESES,
        }
    }
}

impl BeliefWorldConfig {
    pub fn validate(&self) -> Result<(), String> {
        if self.k == 0 || self.k > MAX_WORLDS {
            return Err(format!("belief_world_k_out_of_range:{}", self.k));
        }
        if self.max_lineup_hypotheses == 0 {
            return Err("belief_world_lineup_budget_zero".to_string());
        }
        Ok(())
    }
}

/// 一个采样世界中的单个对手槽位配置。
#[derive(Debug, Clone, PartialEq)]
pub struct SampledBeliefSlot {
    pub slot: usize,
    pub species: String,
    pub form_uid: Option<String>,
    /// 有序携带技能面（已揭示槽位保持协议下标；未揭示槽按先验/均匀填充）。
    pub skills: Vec<String>,
    pub trait_name: Option<String>,
    /// 性格标签（"无修正" 或 "速度+ 物攻-"）。
    pub nature_label: String,
    pub iv_raw: [i32; 6],
    pub iv_effective: [i32; 6],
    /// 面板六维（HP/物攻/魔攻/物防/魔防/速度；引擎公式计算）。
    pub stats: [i32; 6],
    /// 字段 → 来源（`observed` / `prior_build` / `prior_marginal` / `domain_candidate` /
    /// `domain_uniform` / `lineup_template` / `marginal`）。
    pub provenance: BTreeMap<String, String>,
}

/// 一个采样世界（对手隐藏配置的一份具体化）。
#[derive(Debug, Clone, PartialEq)]
pub struct SampledBeliefWorld {
    pub world_index: u32,
    pub seed: u64,
    /// 归一化后验权重（K 世界求和 = 1）。
    pub weight: f64,
    /// 归一化前权重（阵容模板后验 share 或 1.0 边际）。
    pub raw_weight: f64,
    /// 世界假设标识（`lineup_template:<idx>` / `marginal:<source>` / `revealed_roster`）。
    pub hypothesis: String,
    pub slots: Vec<SampledBeliefSlot>,
    /// 对手队伍共鸣魔法（v2：由公开先验采样；None = 无来源/按无共鸣处理）。
    pub resonance_magic: Option<String>,
    /// 规范化内容哈希（FNV-1a64 hex）。
    pub hash: String,
    pub degradations: Vec<String>,
}

/// 阵容假设后验摘要（可观测）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LineupHypothesisOut {
    pub id: String,
    pub species: Vec<String>,
    pub weight: f64,
    pub samples: u32,
    /// `prior_template` | `team_belief` | `prior_usage` | `domain_uniform`
    pub source: String,
}

/// 世界集合输出。
#[derive(Debug, Clone, Default, PartialEq)]
pub struct BeliefWorldSet {
    pub schema: String,
    pub snapshot_hash: String,
    pub k_requested: u32,
    pub worlds: Vec<SampledBeliefWorld>,
    /// 1/Σ(w_norm²)（K 世界中按权重计的有效世界数；回退时 1.0）。
    pub effective_worlds: f64,
    pub degradations: Vec<String>,
    pub prior_version: Option<String>,
    pub domain_version: String,
    /// Some = 回退单世界（原因码）；None = 正常采样。
    pub fallback_reason: Option<String>,
    pub lineup_hypotheses: Vec<LineupHypothesisOut>,
}

impl BeliefWorldSet {
    pub fn is_fallback(&self) -> bool {
        self.fallback_reason.is_some()
    }

    fn fallback(snapshot_hash: &str, k_requested: u32, reason: impl Into<String>) -> Self {
        let reason = reason.into();
        Self {
            schema: BELIEF_WORLD_SCHEMA.to_string(),
            snapshot_hash: snapshot_hash.to_string(),
            k_requested,
            worlds: Vec::new(),
            effective_worlds: 1.0,
            degradations: vec![format!("fallback:{reason}")],
            prior_version: None,
            domain_version: DOMAIN_VERSION_UNKNOWN.to_string(),
            fallback_reason: Some(reason),
            lineup_hypotheses: Vec::new(),
        }
    }
}

// ─────────────────────────── 确定性工具 ───────────────────────────

fn mix64(mut z: u64) -> u64 {
    z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    z ^ (z >> 31)
}

fn tag(value: u64) -> u64 {
    mix64(value.wrapping_add(0x9E37_79B9_7F4A_7C15))
}

fn derive_rng(decision_seed: u64, world_index: u32, purpose: u64, extra: u64) -> SimpleRng {
    let mut z = decision_seed
        ^ ((world_index as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15))
        ^ tag(purpose)
        ^ tag(extra.wrapping_add(0xD1B5_4A32_D192_ED03));
    z = mix64(z);
    SimpleRng::from_seed((z ^ (z >> 32)) as u32)
}

/// 判定六维面板值是否落在快照合法区间内（拒绝采样接受条件 / 恢复扫描共用）。
fn stats_within_interval(stats: &[i32; 6], interval: &StatIntervalOut) -> bool {
    stats[0] >= interval.hp.min
        && stats[0] <= interval.hp.max
        && stats[1] >= interval.attack.min
        && stats[1] <= interval.attack.max
        && stats[2] >= interval.magic_attack.min
        && stats[2] <= interval.magic_attack.max
        && stats[3] >= interval.defense.min
        && stats[3] <= interval.defense.max
        && stats[4] >= interval.magic_defense.min
        && stats[4] <= interval.magic_defense.max
        && stats[5] >= interval.speed.min
        && stats[5] <= interval.speed.max
}

fn stat_at_dim(stats: &damage_core::PetStats, dim: usize) -> i32 {
    match dim {
        0 => stats.hp,
        1 => stats.attack,
        2 => stats.magic_attack,
        3 => stats.defense,
        4 => stats.magic_defense,
        _ => stats.speed,
    }
}

/// 拒绝重采样耗尽后的确定性恢复扫描（ADR-504）。
///
/// 区间收窄（观测候选约束）后随机采样命中率可能极低（紧约束 / 六维全钉时 < 1/8185），
/// 16 次拒绝重采样常耗尽。本函数利用引擎公式逐维独立：按 31 性格 × 合法原始个体档
/// （`RAW_IV_VALUES`，单只 ≤3 维非零，PVP 标准培养）逐维求满足区间的可行个体，再按
/// `(decision_seed, world_index, slot)` 确定性选一个可行解（至多 31×6×5 次公式计算）。
/// 无可行解 ⇒ `None`（调用方维持既有耗尽降级：接受区间外世界）。
fn recover_stats_within_interval(
    base: &PetBaseStats,
    interval: &StatIntervalOut,
    decision_seed: u64,
    world_index: u32,
    slot: usize,
) -> Option<(NatureModifier, [i32; 6], [i32; 6], [i32; 6])> {
    let ranges = [
        (interval.hp.min, interval.hp.max),
        (interval.attack.min, interval.attack.max),
        (interval.magic_attack.min, interval.magic_attack.max),
        (interval.defense.min, interval.defense.max),
        (interval.magic_defense.min, interval.magic_defense.max),
        (interval.speed.min, interval.speed.max),
    ];
    let mut rng = derive_rng(decision_seed, world_index, 7, slot as u64);
    let natures = all_natures();
    let mut feasible: Vec<(NatureModifier, [i32; 6], [i32; 6], [i32; 6])> = Vec::new();
    for nature in &natures {
        let mut iv_raw = [0i32; 6];
        let mut ok = true;
        for (dim, range) in ranges.iter().enumerate() {
            let mut matches: Vec<i32> = Vec::new();
            for &raw in RAW_IV_VALUES.iter() {
                let mut probe = [0i32; 6];
                probe[dim] = raw;
                let probe_ivs = IndividualValues::new(
                    probe[0], probe[1], probe[2], probe[3], probe[4], probe[5],
                );
                let eff = effective_ivs(&probe_ivs, PVP_STANDARD_STAGE);
                let stats = calculate_pet_stats_at(
                    base,
                    &eff,
                    nature,
                    Cultivation::pvp(),
                    RoundingMode::Normal,
                );
                let val = stat_at_dim(&stats, dim);
                if val >= range.0 && val <= range.1 {
                    matches.push(raw);
                }
            }
            if matches.is_empty() {
                ok = false;
                break;
            }
            // 优先 0（节省「≤3 维非零」预算）；需要非零时在可行档中确定性随机选。
            iv_raw[dim] = if matches.contains(&0) {
                0
            } else {
                matches[rng.gen_index(matches.len())]
            };
        }
        if !ok {
            continue;
        }
        if iv_raw.iter().filter(|v| **v != 0).count() > 3 {
            continue;
        }
        let raw_ivs = IndividualValues::new(
            iv_raw[0], iv_raw[1], iv_raw[2], iv_raw[3], iv_raw[4], iv_raw[5],
        );
        let eff = effective_ivs(&raw_ivs, PVP_STANDARD_STAGE);
        let eff_arr = [
            eff.hp,
            eff.attack,
            eff.magic_attack,
            eff.defense,
            eff.magic_defense,
            eff.speed,
        ];
        let stats = calculate_pet_stats_at(
            base,
            &eff,
            nature,
            Cultivation::pvp(),
            RoundingMode::Normal,
        );
        let arr = [
            stats.hp,
            stats.attack,
            stats.magic_attack,
            stats.defense,
            stats.magic_defense,
            stats.speed,
        ];
        if stats_within_interval(&arr, interval) {
            feasible.push((nature.clone(), iv_raw, eff_arr, arr));
        }
    }
    if feasible.is_empty() {
        return None;
    }
    Some(feasible.swap_remove(rng.gen_index(feasible.len())))
}

fn fnv1a64_hex(bytes: &[u8]) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for &byte in bytes {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("{hash:016x}")
}

fn stat_cn(stat: StatType) -> &'static str {
    match stat {
        StatType::Hp => "生命",
        StatType::Attack => "物攻",
        StatType::MagicAttack => "魔攻",
        StatType::Defense => "物防",
        StatType::MagicDefense => "魔防",
        StatType::Speed => "速度",
    }
}

fn nature_display(nature: &NatureModifier) -> String {
    match (nature.increased_stat, nature.decreased_stat) {
        (Some(up), Some(down)) => format!("{}+ {}-", stat_cn(up), stat_cn(down)),
        _ => "无修正".to_string(),
    }
}

/// v2 公开先验：按性格裸名分布加权采样（未知名/非正权重忽略；字典序 tie-break 保证确定）。
fn pick_nature_from_prior(
    dist: &HashMap<String, f64>,
    rng: &mut SimpleRng,
) -> Option<NatureModifier> {
    let mut items: Vec<(String, f64, NatureModifier)> = dist
        .iter()
        .filter_map(|(name, w)| {
            if w.is_finite() && *w > 0.0 {
                nature_modifier_by_bare_name(name).map(|m| (name.clone(), *w, m))
            } else {
                None
            }
        })
        .collect();
    if items.is_empty() {
        return None;
    }
    items.sort_by(|a, b| a.0.cmp(&b.0));
    let weights: Vec<f64> = items.iter().map(|(_, w, _)| *w).collect();
    let idx = weighted_pick(&weights, rng);
    Some(items[idx].2.clone())
}

/// v2 公开先验：按收缩后的个体加点分布采样（模式加权 + 合法域均匀残差；字典序 tie-break）。
///
/// `uniform_mass > 0` 时先按权重抽「模式 vs 均匀」：落到均匀分支调用 `sample_iv_uniform`
/// （低支持 / Top-K 截断残差）。非法档、超 3 维非零、非正份额忽略。
fn pick_iv_from_prior(prior: &SmoothedIvPrior, rng: &mut SimpleRng) -> Option<[i32; 6]> {
    let mut items: Vec<([i32; 6], f64)> = prior
        .patterns
        .iter()
        .filter_map(|p| {
            if !p.share.is_finite() || p.share <= 0.0 || p.ivs.len() != 6 {
                return None;
            }
            let mut arr = [0i32; 6];
            for (i, v) in p.ivs.iter().enumerate() {
                arr[i] = *v;
            }
            if arr.iter().any(|v| !RAW_IV_VALUES.contains(v)) {
                return None;
            }
            if arr.iter().filter(|v| **v != 0).count() > 3 {
                return None;
            }
            Some((arr, p.share))
        })
        .collect();
    items.sort_by(|a, b| a.0.cmp(&b.0));
    let pat_total: f64 = items.iter().map(|(_, w)| *w).sum();
    let uniform = if prior.uniform_mass.is_finite() && prior.uniform_mass > 0.0 {
        prior.uniform_mass
    } else {
        0.0
    };
    let total = pat_total + uniform;
    if total <= 0.0 {
        return None;
    }
    let roll = rng.next_f64() * total;
    if roll >= pat_total {
        return Some(sample_iv_uniform(rng));
    }
    let mut acc = 0.0;
    for (arr, w) in &items {
        acc += *w;
        if roll < acc {
            return Some(*arr);
        }
    }
    items.last().map(|(arr, _)| *arr)
}

/// 旧合法域均匀个体采样（保持原实现分布：洗维 + 0..=3 项非零 + 原始档）。
fn sample_iv_uniform(rng: &mut SimpleRng) -> [i32; 6] {
    let mut dims = [0usize, 1, 2, 3, 4, 5];
    for i in (1..dims.len()).rev() {
        let j = rng.gen_index(i + 1);
        dims.swap(i, j);
    }
    let nonzero = rng.gen_index(4); // 0..=3
    let mut iv_raw = [0i32; 6];
    for dim in dims.iter().take(nonzero) {
        iv_raw[*dim] = RAW_IV_VALUES[1 + rng.gen_index(RAW_IV_VALUES.len() - 1)];
    }
    iv_raw
}

/// v2 公开先验：共鸣分布采样；仅接受引擎识别的共鸣类型（unknown 不写空壳）。
fn pick_resonance_from_prior(
    dist: &HashMap<String, f64>,
    rng: &mut SimpleRng,
) -> Option<String> {
    let mut items: Vec<(String, f64)> = dist
        .iter()
        .filter_map(|(name, w)| {
            if w.is_finite() && *w > 0.0 && resonance_type_key(name) != "unknown" {
                Some((name.clone(), *w))
            } else {
                None
            }
        })
        .collect();
    if items.is_empty() {
        return None;
    }
    items.sort_by(|a, b| a.0.cmp(&b.0));
    let weights: Vec<f64> = items.iter().map(|(_, w)| *w).collect();
    let idx = weighted_pick(&weights, rng);
    Some(items[idx].0.clone())
}

fn weighted_pick(weights: &[f64], rng: &mut SimpleRng) -> usize {
    let total: f64 = weights.iter().filter(|w| **w > 0.0 && w.is_finite()).sum();
    if total <= 0.0 || !total.is_finite() {
        return rng.gen_index(weights.len().max(1));
    }
    let mut roll = rng.next_f64() * total;
    for (i, w) in weights.iter().enumerate() {
        let w = if w.is_finite() && *w > 0.0 { *w } else { 0.0 };
        if roll < w {
            return i;
        }
        roll -= w;
    }
    // 数值边界兜底：最后一个正权重项。
    weights
        .iter()
        .rposition(|w| w.is_finite() && *w > 0.0)
        .unwrap_or(0)
}

fn add_degradation(list: &mut Vec<String>, code: &str) {
    list.push(code.to_string());
}

fn dedupe_sorted(list: &mut Vec<String>) {
    list.sort();
    list.dedup();
}

// ─────────────────────────── 快照抽取 ───────────────────────────

#[derive(Debug, Clone, Default)]
struct RevealedSlot {
    species: String,
    form: Option<String>,
    /// 已揭示技能槽（下标 → 技能名；保留号位）。
    skill_slots: BTreeMap<usize, String>,
    trait_name: Option<String>,
    active: bool,
}

fn collect_revealed(snapshot: &BeliefSnapshot) -> (BTreeMap<usize, RevealedSlot>, usize) {
    let mut out: BTreeMap<usize, RevealedSlot> = BTreeMap::new();
    let mut max_slot_plus_one = snapshot.static_hidden.opponent_slots.len();
    for pet in &snapshot.revealed.opponent_pets {
        max_slot_plus_one = max_slot_plus_one.max(pet.slot + 1);
        let mut skill_slots: BTreeMap<usize, String> = BTreeMap::new();
        for (idx, name) in &pet.revealed_skill_slots {
            if *idx < 4 && !name.is_empty() {
                skill_slots.insert(*idx, name.clone());
            }
        }
        // 兼容旧快照（只有无序 revealed_skills 集合）：按字典序占前几个槽，显式降级
        // （真实号位未知时不得冒充已知——由调用方/采样器 degradations 记录）。
        if skill_slots.is_empty() && !pet.revealed_skills.is_empty() {
            for (i, name) in pet.revealed_skills.iter().enumerate() {
                if i < 4 && !name.is_empty() {
                    skill_slots.insert(i, name.clone());
                }
            }
        }
        out.insert(
            pet.slot,
            RevealedSlot {
                species: pet.species.clone(),
                form: pet.revealed_form.clone(),
                skill_slots,
                trait_name: pet.revealed_trait.clone(),
                active: pet.active,
            },
        );
    }
    (out, max_slot_plus_one)
}

// ─────────────────────────── 采样主体 ───────────────────────────

/// 从当前信念快照采样 K 个世界（确定性；同输入/同 seed 逐值一致）。
///
/// [decision_seed]：决策点种子（同决策点下世界种子由 `derive(decision_seed, world_index)`
/// 唯一决定；调用方通常传 `battle_advisor::decision_seed(state)` 或快照内容 hash 重解析值）。
/// [domain]：宿主注入的合法域（缺失 → 显式回退单世界）。
/// [prior]：可选使用率/阵容先验包（缺失 → 显式降级到域均匀/学习面均匀）。
pub fn sample_belief_worlds(
    snapshot: &BeliefSnapshot,
    decision_seed: u64,
    domain: Option<&BeliefWorldDomain>,
    prior: Option<&PriorBundle>,
    config: &BeliefWorldConfig,
) -> BeliefWorldSet {
    let prior_version = snapshot.static_hidden.prior_version.clone();
    if let Err(reason) = config.validate() {
        let mut set = BeliefWorldSet::fallback(&snapshot.snapshot_hash, config.k, reason);
        set.prior_version = prior_version;
        return set;
    }
    if snapshot.schema_version != BELIEF_SNAPSHOT_SCHEMA {
        let mut set = BeliefWorldSet::fallback(
            &snapshot.snapshot_hash,
            config.k,
            format!("snapshot_schema_mismatch:{}", snapshot.schema_version),
        );
        set.prior_version = prior_version;
        return set;
    }
    if !snapshot.hash_is_valid() {
        let mut set = BeliefWorldSet::fallback(&snapshot.snapshot_hash, config.k, "snapshot_hash_invalid");
        set.prior_version = prior_version;
        return set;
    }
    if snapshot.degradations.iter().any(|d| d == "invalid_side_or_missing_sidebar") {
        let mut set = BeliefWorldSet::fallback(
            &snapshot.snapshot_hash,
            config.k,
            "snapshot_invalid_side",
        );
        set.prior_version = prior_version;
        return set;
    }
    let Some(domain) = domain else {
        let mut set = BeliefWorldSet::fallback(&snapshot.snapshot_hash, config.k, "domain_missing");
        set.prior_version = prior_version;
        return set;
    };
    if domain.is_empty() {
        let mut set = BeliefWorldSet::fallback(&snapshot.snapshot_hash, config.k, "domain_empty");
        set.prior_version = prior_version;
        return set;
    }

    let (revealed, n_slots) = collect_revealed(snapshot);
    if n_slots == 0 {
        let mut set = BeliefWorldSet::fallback(
            &snapshot.snapshot_hash,
            config.k,
            "snapshot_no_opponent_slots",
        );
        set.prior_version = prior_version;
        return set;
    }

    let mut set_degradations: Vec<String> = vec![
        // 随机/变形技是引擎运行期逐回合行为，不写入携带槽、不冻结、不进信念候选（CORR-BATTLE-093）。
        "skills:random_skill_channel_not_modeled".to_string(),
        // 物化时后备槽按未观测重建（不继承真值运行时残留）；在场槽清空技能面覆写/冷却。
        "world:bench_runtime_state_reset_to_fresh".to_string(),
        "world:active_skill_face_runtime_overrides_cleared".to_string(),
    ];
    let unrevealed_slots: Vec<usize> = (0..n_slots)
        .filter(|s| !revealed.contains_key(s))
        .collect();

    // 旧快照缺有序技能槽时显式登记（无序集合按序占位只是近似）。
    for (slot, info) in &revealed {
        let pet = snapshot.revealed.opponent_pets.iter().find(|p| p.slot == *slot);
        if let Some(p) = pet {
            if info.skill_slots.is_empty() && !p.revealed_skills.is_empty() {
                add_degradation(
                    &mut set_degradations,
                    "skills:revealed_slots_unordered_legacy_order_placeholder",
                );
            }
        }
        // 已揭示槽位的物种必须可物化。
        if domain.form_for(&info.species, info.form.as_deref()).is_none() {
            let mut set = BeliefWorldSet::fallback(
                &snapshot.snapshot_hash,
                config.k,
                format!("domain_species_missing:{}", info.species),
            );
            set.prior_version = prior_version;
            return set;
        }
    }

    // ── 阵容假设（仅当存在未揭示槽位时需要）──
    let revealed_species: BTreeSet<String> = revealed.values().map(|r| r.species.clone()).collect();
    let mut lineup_candidates: Vec<LineupCandidate> = Vec::new();
    let mut marginal_kind = "none";
    let mut marginal_weights: BTreeMap<String, f64> = BTreeMap::new();
    let mut hypotheses_out: Vec<LineupHypothesisOut> = Vec::new();

    if !unrevealed_slots.is_empty() {
        if let Some(p) = prior {
            let templates = &p.teams.templates;
            for (idx, t) in templates.iter().enumerate() {
                if t.species.is_empty() {
                    continue;
                }
                let mut species: Vec<String> = Vec::new();
                let mut seen = BTreeSet::new();
                for s in &t.species {
                    if seen.insert(s.clone()) {
                        species.push(s.clone());
                    }
                }
                // 硬约束（协议真值）：已揭示物种必须全部属于该模板。
                if !revealed_species.iter().all(|r| species.contains(r)) {
                    continue;
                }
                // 模板物种必须全部可物化（域覆盖）。
                if !species.iter().all(|s| domain.by_species.contains_key(s)) {
                    continue;
                }
                let w = if t.share.is_finite() && t.share > 0.0 {
                    t.share
                } else if t.n > 0 {
                    t.n as f64
                } else {
                    1.0
                };
                lineup_candidates.push(LineupCandidate {
                    id: format!("lineup_template:{idx}"),
                    species,
                    weight: w,
                    samples: t.n,
                    template_index: Some(idx),
                });
            }
        }
        if !lineup_candidates.is_empty() {
            lineup_candidates.sort_by(|a, b| {
                b.weight
                    .total_cmp(&a.weight)
                    .then_with(|| a.id.cmp(&b.id))
            });
            lineup_candidates.truncate(config.max_lineup_hypotheses.max(1));
            add_degradation(
                &mut set_degradations,
                "species:lineup_template_posterior_approx_no_conditioning_factor",
            );
            let total: f64 = lineup_candidates.iter().map(|c| c.weight).sum();
            let count = lineup_candidates.len().max(1) as f64;
            for c in &mut lineup_candidates {
                c.weight = if total > 0.0 { c.weight / total } else { 1.0 / count };
            }
            hypotheses_out = lineup_candidates
                .iter()
                .map(|c| LineupHypothesisOut {
                    id: c.id.clone(),
                    species: c.species.clone(),
                    weight: c.weight,
                    samples: c.samples,
                    source: "prior_template".to_string(),
                })
                .collect();
        } else {
            if prior.is_some() {
                add_degradation(&mut set_degradations, "species:lineup_no_compatible_templates_marginal_fallback");
            }
            // 边际分布：TeamBelief（若快照提供）→ PriorBundle 使用率 → 域均匀。
            let tb_weights = team_belief_weights(snapshot, &revealed_species, domain);
            if let Some(w) = tb_weights {
                marginal_kind = "team_belief";
                marginal_weights = w;
            } else if let Some(p) = prior {
                let mut any = false;
                let mut w = BTreeMap::new();
                for species in domain.by_species.keys() {
                    if revealed_species.contains(species) {
                        continue;
                    }
                    if let Some(sp) = p.species.get(species) {
                        if sp.usage_share.is_finite() && sp.usage_share > 0.0 {
                            w.insert(species.clone(), sp.usage_share);
                            any = true;
                        }
                    }
                }
                if any {
                    marginal_kind = "prior_usage";
                    marginal_weights = w;
                } else {
                    marginal_kind = "domain_uniform";
                    add_degradation(&mut set_degradations, "species:prior_missing_uniform_domain");
                    for species in domain.by_species.keys() {
                        if !revealed_species.contains(species) {
                            w.insert(species.clone(), 1.0);
                        }
                    }
                    marginal_weights = w;
                }
            } else {
                marginal_kind = "domain_uniform";
                add_degradation(&mut set_degradations, "species:prior_missing_uniform_domain");
                for species in domain.by_species.keys() {
                    if !revealed_species.contains(species) {
                        marginal_weights.insert(species.clone(), 1.0);
                    }
                }
            }
            hypotheses_out = vec![LineupHypothesisOut {
                id: format!("marginal:{marginal_kind}"),
                species: Vec::new(),
                weight: 1.0,
                samples: 0,
                source: marginal_kind.to_string(),
            }];
            if marginal_weights.is_empty() {
                let mut set = BeliefWorldSet::fallback(
                    &snapshot.snapshot_hash,
                    config.k,
                    "species_marginal_domain_exhausted",
                );
                set.prior_version = prior_version;
                return set;
            }
        }
    } else {
        hypotheses_out = vec![LineupHypothesisOut {
            id: "revealed_roster".to_string(),
            species: revealed_species.iter().cloned().collect(),
            weight: 1.0,
            samples: 0,
            source: "protocol_roster".to_string(),
        }];
    }

    // ── 逐世界采样 ──
    let k = config.k;
    let mut worlds: Vec<SampledBeliefWorld> = Vec::with_capacity(k as usize);
    for world_index in 0..k {
        let mut world_degradations: Vec<String> = Vec::new();
        // 1) 物种槽位分配
        let mut slot_species: BTreeMap<usize, (String, Option<String>, &'static str)> = BTreeMap::new();
        for (slot, info) in &revealed {
            slot_species.insert(*slot, (info.species.clone(), info.form.clone(), "observed"));
        }
        let (hypothesis, raw_weight, selected_template_index) = if unrevealed_slots.is_empty() {
            ("revealed_roster".to_string(), 1.0, None)
        } else if !lineup_candidates.is_empty() {
            let weights: Vec<f64> = lineup_candidates.iter().map(|c| c.weight).collect();
            let mut rng = derive_rng(decision_seed, world_index, 1, 0);
            let chosen = weighted_pick(&weights, &mut rng);
            let cand = &lineup_candidates[chosen];
            let mut remaining: Vec<String> = cand
                .species
                .iter()
                .filter(|s| !revealed_species.contains(*s))
                .cloned()
                .collect();
            let mut assign_rng = derive_rng(decision_seed, world_index, 2, 0);
            for i in (1..remaining.len()).rev() {
                let j = assign_rng.gen_index(i + 1);
                remaining.swap(i, j);
            }
            let mut idx = 0usize;
            for slot in &unrevealed_slots {
                if let Some(sp) = remaining.get(idx) {
                    slot_species.insert(*slot, (sp.clone(), None, "lineup_template"));
                    idx += 1;
                }
            }
            if idx < unrevealed_slots.len() {
                // 模板不足：剩余槽位用边际分布补足（显式降级）。
                add_degradation(&mut world_degradations, "species:lineup_template_short_fill_marginal");
                let mut used: BTreeSet<String> = slot_species.values().map(|(s, _, _)| s.clone()).collect();
                for slot in unrevealed_slots.iter().skip(idx) {
                    let mut names: Vec<String> = Vec::new();
                    let mut ws: Vec<f64> = Vec::new();
                    for (sp, w) in &marginal_weights {
                        if !used.contains(sp) && *w > 0.0 {
                            names.push(sp.clone());
                            ws.push(*w);
                        }
                    }
                    if names.is_empty() {
                        for sp in domain.by_species.keys() {
                            if !used.contains(sp) {
                                names.push(sp.clone());
                                ws.push(1.0);
                            }
                        }
                    }
                    if names.is_empty() {
                        break;
                    }
                    let mut rng = derive_rng(decision_seed, world_index, 3, *slot as u64);
                    let pick = weighted_pick(&ws, &mut rng);
                    let sp = names[pick].clone();
                    used.insert(sp.clone());
                    slot_species.insert(*slot, (sp, None, "marginal"));
                }
            }
            (cand.id.clone(), cand.weight, cand.template_index)
        } else {
            // 边际采样（无放回）
            let mut used: BTreeSet<String> = revealed_species.clone();
            for slot in &unrevealed_slots {
                let mut names: Vec<String> = Vec::new();
                let mut ws: Vec<f64> = Vec::new();
                for (sp, w) in &marginal_weights {
                    if !used.contains(sp) && *w > 0.0 {
                        names.push(sp.clone());
                        ws.push(*w);
                    }
                }
                if names.is_empty() {
                    break;
                }
                let mut rng = derive_rng(decision_seed, world_index, 4, *slot as u64);
                let pick = weighted_pick(&ws, &mut rng);
                let sp = names[pick].clone();
                used.insert(sp.clone());
                slot_species.insert(*slot, (sp, None, "marginal"));
            }
            (format!("marginal:{marginal_kind}"), 1.0, None)
        };

        // v2：选中模板的引用（取阵容内单宠条件先验与阵容共鸣分布）。
        // 全部物种已揭示（unrevealed_slots 为空）时也按已揭示物种集合匹配模板，
        // 否则成员条件先验/阵容共鸣在「阵容已知」这一最常见场景反而用不上。
        let selected_template = if let Some(idx) = selected_template_index {
            prior.and_then(|p| p.teams.templates.get(idx))
        } else if unrevealed_slots.is_empty() {
            prior.and_then(|p| {
                let species: Vec<String> = revealed_species.iter().cloned().collect();
                p.template_for_species(&species)
            })
        } else {
            None
        };
        // v2：对手共鸣魔法按公开先验采样（模板 resonances → 模板单值 resonance → 全局 resonance）。
        // 无来源时保持旧行为（物化按无共鸣 + 显式降级）；只读 prior，不读本局隐藏真值。
        let mut world_resonance: Option<String> = None;
        if let Some(t) = selected_template {
            if !t.resonances.is_empty() {
                let mut rng = derive_rng(decision_seed, world_index, 13, 0);
                world_resonance = pick_resonance_from_prior(&t.resonances, &mut rng);
                if world_resonance.is_none() {
                    add_degradation(
                        &mut world_degradations,
                        "world:opponent_resonance_unknown_assumed_none",
                    );
                }
            } else if let Some(single) = t.resonance.as_ref() {
                if resonance_type_key(single) != "unknown" {
                    world_resonance = Some(single.clone());
                } else {
                    add_degradation(
                        &mut world_degradations,
                        "world:opponent_resonance_unknown_assumed_none",
                    );
                }
            }
        }
        if world_resonance.is_none() {
            if let Some(p) = prior {
                if !p.global.resonance.is_empty() {
                    let mut rng = derive_rng(decision_seed, world_index, 13, 0);
                    world_resonance = pick_resonance_from_prior(&p.global.resonance, &mut rng);
                    if world_resonance.is_none() {
                        add_degradation(
                            &mut world_degradations,
                            "world:opponent_resonance_unknown_assumed_none",
                        );
                    }
                }
            }
        }
        if world_resonance.is_some() {
            // 观测侧没有对手共鸣已用次数/冷却真值 → 按满额初始化并留痕（不静默）。
            add_degradation(
                &mut world_degradations,
                "world:opponent_resonance_prior_sampled_uses_assumed_full",
            );
        } else {
            // 无先验来源或全 unknown ⇒ 维持旧行为（按无共鸣处理）。
            add_degradation(
                &mut world_degradations,
                "world:opponent_resonance_not_modeled_assumed_none",
            );
        }

        // 2) 逐槽配置（技能/特性/面板）
        let mut slot_out: Vec<SampledBeliefSlot> = Vec::with_capacity(n_slots);
        let mut fallback_reason: Option<String> = None;
        for slot in 0..n_slots {
            let Some((species, revealed_form, species_source)) = slot_species.get(&slot) else {
                fallback_reason = Some(format!("species_slot_missing:{slot}"));
                break;
            };
            let revealed_info = revealed.get(&slot);
            let form = match domain.form_for(species, revealed_form.as_deref()) {
                Some(f) => f,
                None => {
                    fallback_reason = Some(format!("domain_species_missing:{species}"));
                    break;
                }
            };
            let mut provenance: BTreeMap<String, String> = BTreeMap::new();
            provenance.insert("species".to_string(), species_source.to_string());
            provenance.insert("form".to_string(), "domain_form".to_string());
            // v2：选中模板内该物种的条件先验（仅当物种属于该模板；边际补位不套用）。
            let member_prior: Option<&TeamMemberPrior> = selected_template
                .filter(|t| t.species.iter().any(|s| s == species))
                .and_then(|t| t.member(species));

            // 技能（有序槽位）
            let skills = match sample_skills(
                species,
                form,
                revealed_info,
                domain,
                member_prior,
                prior,
                decision_seed,
                world_index,
                slot as u64,
                &mut provenance,
                &mut world_degradations,
            ) {
                Ok(v) => v,
                Err(reason) => {
                    fallback_reason = Some(reason);
                    break;
                }
            };

            // 特性（独立于技能；已揭示 pin，未揭示候选分布）
            let trait_name = if let Some(t) = revealed_info.and_then(|r| r.trait_name.clone()) {
                provenance.insert("trait".to_string(), "observed".to_string());
                Some(t)
            } else {
                let mut cands: Vec<String> = form
                    .trait_candidates
                    .iter()
                    .filter(|s| !s.is_empty())
                    .cloned()
                    .collect();
                if cands.is_empty() {
                    if let Some(t) = form.trait_name.as_ref().filter(|s| !s.is_empty()) {
                        cands.push(t.clone());
                    }
                }
                cands.sort();
                cands.dedup();
                match cands.len() {
                    0 => {
                        provenance.insert("trait".to_string(), "none".to_string());
                        add_degradation(&mut world_degradations, "trait:domain_missing_assumed_none");
                        None
                    }
                    1 => {
                        provenance.insert("trait".to_string(), "domain_candidate".to_string());
                        Some(cands[0].clone())
                    }
                    _ => {
                        let mut rng = derive_rng(decision_seed, world_index, 5, slot as u64);
                        let idx = rng.gen_index(cands.len());
                        provenance.insert("trait".to_string(), "domain_candidate_sampled".to_string());
                        Some(cands[idx].clone())
                    }
                }
            };

            // 面板六维（合法域采样 + 引擎公式）
            let base = PetBaseStats::new(
                form.base_stats[0],
                form.base_stats[1],
                form.base_stats[2],
                form.base_stats[3],
                form.base_stats[4],
                form.base_stats[5],
            );
            if form.base_stats.iter().any(|v| *v <= 0) {
                fallback_reason = Some(format!("domain_base_stats_missing:{species}"));
                break;
            }
            let interval = snapshot
                .static_hidden
                .opponent_slots
                .iter()
                .find(|s| s.slot == slot)
                .and_then(|s| s.stat_interval.clone());
            // v2：性格/个体先验来源（阵容内条件优先 → 物种级）；样本量低于
            // min_species_samples 时经 PriorBundle::smoothed_* 向父层收缩（ADR-531 P2.1），
            // 达标才直采自身分布；来源标签带 `_shrunk` 留痕。无 v2 字段走旧合法域均匀。
            let species_n = prior
                .and_then(|p| p.species.get(species))
                .map(|s| s.n)
                .unwrap_or(0);
            let species_direct = prior.map_or(false, |p| p.has_direct_support(species_n));
            let nature_prior_src: Option<(&'static str, HashMap<String, f64>)> =
                if let Some(m) = member_prior {
                    if !m.natures.is_empty() {
                        let member_direct =
                            prior.map_or(false, |p| p.has_direct_support(m.n));
                        prior
                            .and_then(|p| p.smoothed_natures_for_member(species, m))
                            .map(|d| {
                                let src = if member_direct {
                                    "prior_member"
                                } else {
                                    "prior_member_shrunk"
                                };
                                (src, d)
                            })
                    } else {
                        prior
                            .and_then(|p| p.smoothed_natures_for_species(species))
                            .map(|d| {
                                let src = if species_direct {
                                    "prior_species"
                                } else {
                                    "prior_species_shrunk"
                                };
                                (src, d)
                            })
                    }
                } else {
                    prior
                        .and_then(|p| p.smoothed_natures_for_species(species))
                        .map(|d| {
                            let src = if species_direct {
                                "prior_species"
                            } else {
                                "prior_species_shrunk"
                            };
                            (src, d)
                        })
                };
            let iv_prior_src: Option<(&'static str, SmoothedIvPrior)> =
                if let Some(m) = member_prior {
                    if !m.iv_patterns.is_empty() {
                        let member_direct =
                            prior.map_or(false, |p| p.has_direct_support(m.n));
                        prior
                            .and_then(|p| p.smoothed_iv_patterns_for_member(species, m))
                            .map(|d| {
                                let src = if member_direct {
                                    "prior_member"
                                } else {
                                    "prior_member_shrunk"
                                };
                                (src, d)
                            })
                    } else {
                        prior
                            .and_then(|p| p.smoothed_iv_patterns_for_species(species))
                            .map(|d| {
                                let src = if species_direct {
                                    "prior_species"
                                } else {
                                    "prior_species_shrunk"
                                };
                                (src, d)
                            })
                    }
                } else {
                    prior
                        .and_then(|p| p.smoothed_iv_patterns_for_species(species))
                        .map(|d| {
                            let src = if species_direct {
                                "prior_species"
                            } else {
                                "prior_species_shrunk"
                            };
                            (src, d)
                        })
                };
            let stats_prior_mode = nature_prior_src.is_some() || iv_prior_src.is_some();
            let natures = all_natures();
            let mut chosen_nature = natures[0].clone();
            let mut chosen_iv_raw = [0i32; 6];
            let mut chosen_eff = [0i32; 6];
            let mut chosen_stats = [0i32; 6];
            let mut accepted = false;
            if !stats_prior_mode {
                for attempt in 0..INTERVAL_REJECTION_ATTEMPTS {
                    let mut rng = derive_rng(
                        decision_seed,
                        world_index,
                        6,
                        (slot as u64) * 100 + attempt as u64,
                    );
                    let nature = natures[rng.gen_index(natures.len())].clone();
                    let iv_raw = sample_iv_uniform(&mut rng);
                    let raw_ivs = IndividualValues::new(iv_raw[0], iv_raw[1], iv_raw[2], iv_raw[3], iv_raw[4], iv_raw[5]);
                    let eff = effective_ivs(&raw_ivs, PVP_STANDARD_STAGE);
                    let eff_arr = [eff.hp, eff.attack, eff.magic_attack, eff.defense, eff.magic_defense, eff.speed];
                    let stats = calculate_pet_stats_at(
                        &base,
                        &eff,
                        &nature,
                        Cultivation::pvp(),
                        RoundingMode::Normal,
                    );
                    let arr = [stats.hp, stats.attack, stats.magic_attack, stats.defense, stats.magic_defense, stats.speed];
                    chosen_nature = nature;
                    chosen_iv_raw = iv_raw;
                    chosen_eff = eff_arr;
                    chosen_stats = arr;
                    match &interval {
                        None => {
                            accepted = true;
                            break;
                        }
                        Some(iv) => {
                            if stats_within_interval(&arr, iv) {
                                accepted = true;
                                break;
                            }
                        }
                    }
                }
            } else {
                let mut nature_fallback_uniform = false;
                let mut iv_fallback_uniform = false;
                for attempt in 0..INTERVAL_REJECTION_ATTEMPTS {
                    let mut rng = derive_rng(
                        decision_seed,
                        world_index,
                        11,
                        (slot as u64) * 100 + attempt as u64,
                    );
                    let nature = match nature_prior_src.as_ref() {
                        Some((src, dist)) => match pick_nature_from_prior(dist, &mut rng) {
                            Some(n) => {
                                provenance.insert("nature".to_string(), (*src).to_string());
                                n
                            }
                            None => {
                                nature_fallback_uniform = true;
                                provenance.insert("nature".to_string(), "domain_uniform".to_string());
                                natures[rng.gen_index(natures.len())].clone()
                            }
                        },
                        None => {
                            provenance.insert("nature".to_string(), "domain_uniform".to_string());
                            natures[rng.gen_index(natures.len())].clone()
                        }
                    };
                    let iv_raw = match iv_prior_src.as_ref() {
                        Some((src, prior)) => match pick_iv_from_prior(prior, &mut rng) {
                            Some(v) => {
                                provenance.insert("ivs".to_string(), (*src).to_string());
                                v
                            }
                            None => {
                                iv_fallback_uniform = true;
                                provenance.insert("ivs".to_string(), "domain_uniform".to_string());
                                sample_iv_uniform(&mut rng)
                            }
                        },
                        None => {
                            provenance.insert("ivs".to_string(), "domain_uniform".to_string());
                            sample_iv_uniform(&mut rng)
                        }
                    };
                    let raw_ivs = IndividualValues::new(iv_raw[0], iv_raw[1], iv_raw[2], iv_raw[3], iv_raw[4], iv_raw[5]);
                    let eff = effective_ivs(&raw_ivs, PVP_STANDARD_STAGE);
                    let eff_arr = [eff.hp, eff.attack, eff.magic_attack, eff.defense, eff.magic_defense, eff.speed];
                    let stats = calculate_pet_stats_at(
                        &base,
                        &eff,
                        &nature,
                        Cultivation::pvp(),
                        RoundingMode::Normal,
                    );
                    let arr = [stats.hp, stats.attack, stats.magic_attack, stats.defense, stats.magic_defense, stats.speed];
                    chosen_nature = nature;
                    chosen_iv_raw = iv_raw;
                    chosen_eff = eff_arr;
                    chosen_stats = arr;
                    match &interval {
                        None => {
                            accepted = true;
                            break;
                        }
                        Some(iv) => {
                            if stats_within_interval(&arr, iv) {
                                accepted = true;
                                break;
                            }
                        }
                    }
                }
                if nature_fallback_uniform {
                    add_degradation(
                        &mut world_degradations,
                        "stats:nature_prior_empty_fallback_uniform",
                    );
                }
                if iv_fallback_uniform {
                    add_degradation(
                        &mut world_degradations,
                        "stats:iv_prior_empty_fallback_uniform",
                    );
                }
            }
            if !accepted {
                // ADR-504：紧约束下随机拒绝常耗尽 → 确定性逐维恢复扫描，命中则世界仍
                // 落在收窄区间内（显式降级码留痕）；无解才维持旧降级接受区间外世界。
                match interval.as_ref().and_then(|iv| {
                    recover_stats_within_interval(&base, iv, decision_seed, world_index, slot)
                }) {
                    Some((nature, iv_raw, eff_arr, arr)) => {
                        chosen_nature = nature;
                        chosen_iv_raw = iv_raw;
                        chosen_eff = eff_arr;
                        chosen_stats = arr;
                        if stats_prior_mode {
                            provenance.insert("nature".to_string(), "recovered_scan".to_string());
                            provenance.insert("ivs".to_string(), "recovered_scan".to_string());
                        }
                        add_degradation(
                            &mut world_degradations,
                            "stats:interval_rejection_exhausted_recovered_by_scan",
                        );
                    }
                    None => add_degradation(
                        &mut world_degradations,
                        "stats:interval_rejection_exhausted_accepted_outside",
                    ),
                }
            }
            provenance.insert("stats".to_string(), "legal_domain_sample_engine_formula".to_string());

            let form_uid = Some(form.form_uid.clone());
            slot_out.push(SampledBeliefSlot {
                slot,
                species: species.clone(),
                form_uid,
                skills,
                trait_name,
                nature_label: nature_display(&chosen_nature),
                iv_raw: chosen_iv_raw,
                iv_effective: chosen_eff,
                stats: chosen_stats,
                provenance,
            });
        }

        if let Some(reason) = fallback_reason {
            let mut set = BeliefWorldSet::fallback(&snapshot.snapshot_hash, config.k, reason);
            set.prior_version = prior_version;
            set.degradations.extend(set_degradations);
            dedupe_sorted(&mut set.degradations);
            return set;
        }

        dedupe_sorted(&mut world_degradations);
        // 3) 规范化哈希（不含 seed/weight，纯内容；同内容同 hash）
        let mut digest = serde_json::json!({
            "hypothesis": hypothesis,
            "slots": slot_out.iter().map(|s| serde_json::json!({
                "slot": s.slot,
                "species": s.species,
                "form_uid": s.form_uid,
                "skills": s.skills,
                "trait": s.trait_name,
                "nature": s.nature_label,
                "iv_raw": s.iv_raw,
                "stats": s.stats,
            })).collect::<Vec<_>>(),
        });
        if let Some(r) = world_resonance.as_ref() {
            digest["resonance"] = serde_json::json!(r);
        }
        let hash = fnv1a64_hex(serde_json::to_string(&digest).unwrap_or_default().as_bytes());
        let seed = mix64(
            decision_seed
                ^ ((world_index as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15))
                ^ tag(0xBEEF_0001),
        );
        let mut deg = world_degradations;
        dedupe_sorted(&mut deg);
        worlds.push(SampledBeliefWorld {
            world_index,
            seed,
            weight: 0.0,
            raw_weight,
            hypothesis,
            slots: slot_out,
            resonance_magic: world_resonance,
            hash,
            degradations: deg,
        });
    }

    // 权重归一化 + effective_worlds
    let sum_raw: f64 = worlds
        .iter()
        .map(|w| if w.raw_weight.is_finite() && w.raw_weight > 0.0 { w.raw_weight } else { 0.0 })
        .sum();
    let world_count = worlds.len().max(1) as f64;
    for w in &mut worlds {
        let raw = if w.raw_weight.is_finite() && w.raw_weight > 0.0 { w.raw_weight } else { 0.0 };
        w.weight = if sum_raw > 0.0 {
            raw / sum_raw
        } else {
            1.0 / world_count
        };
    }
    let sum_sq: f64 = worlds.iter().map(|w| w.weight * w.weight).sum();
    let effective_worlds = if sum_sq > 0.0 && sum_sq.is_finite() {
        1.0 / sum_sq
    } else {
        1.0
    };

    let mut degradations = set_degradations;
    for w in &worlds {
        degradations.extend(w.degradations.iter().cloned());
    }
    dedupe_sorted(&mut degradations);

    BeliefWorldSet {
        schema: BELIEF_WORLD_SCHEMA.to_string(),
        snapshot_hash: snapshot.snapshot_hash.clone(),
        k_requested: config.k,
        worlds,
        effective_worlds,
        degradations,
        prior_version,
        domain_version: domain.version.clone(),
        fallback_reason: None,
        lineup_hypotheses: hypotheses_out,
    }
}

#[derive(Debug, Clone)]
struct LineupCandidate {
    id: String,
    species: Vec<String>,
    weight: f64,
    samples: u32,
    /// 来源 `PriorBundle.teams.templates` 下标（v2：用于取阵容内单宠条件先验/共鸣）。
    template_index: Option<usize>,
}

fn team_belief_weights(
    snapshot: &BeliefSnapshot,
    revealed_species: &BTreeSet<String>,
    domain: &BeliefWorldDomain,
) -> Option<BTreeMap<String, f64>> {
    let tb = &snapshot.static_hidden.team_belief;
    if tb.status != "provided" {
        return None;
    }
    let mut out = BTreeMap::new();
    for w in &tb.candidate_probs {
        if revealed_species.contains(&w.species) {
            continue;
        }
        if !domain.by_species.contains_key(&w.species) {
            continue;
        }
        if w.probability.is_finite() && w.probability > 0.0 {
            out.insert(w.species.clone(), w.probability);
        }
    }
    if out.is_empty() {
        None
    } else {
        Some(out)
    }
}

/// 单槽技能面采样（有序 4 槽；已揭示下标 pin 真）。
/// 尝试用一组有序组建填充未揭示技能槽；返 `Ok(true)` 已填 / `Ok(false)` 无空槽可填 /
/// `Err(())` 有组建但全部与已揭示号位不兼容（调用方留显式降级码）。
#[allow(clippy::too_many_arguments)]
fn try_fill_from_builds(
    builds: &[(Vec<String>, f64)],
    pinned_mask: &[bool; 4],
    chosen: &mut [Option<String>; 4],
    unfilled: &[usize],
    used: &mut BTreeSet<String>,
    domain: &BeliefWorldDomain,
    decision_seed: u64,
    world_index: u32,
    slot: u64,
) -> Result<bool, ()> {
    let mut cands: Vec<(Vec<String>, f64)> = Vec::new();
    for (skills, weight) in builds {
        if skills.is_empty() {
            continue;
        }
        if !skills.iter().all(|s| domain.skills.contains_key(s)) {
            continue;
        }
        let compatible = pinned_mask.iter().enumerate().all(|(idx, pinned)| {
            if !*pinned {
                true
            } else {
                skills.get(idx).map(|s| Some(s.clone()) == chosen[idx]).unwrap_or(false)
            }
        });
        if compatible {
            let w = if weight.is_finite() && *weight > 0.0 { *weight } else { 1.0 };
            cands.push((skills.clone(), w));
        }
    }
    if cands.is_empty() {
        return Err(());
    }
    let weights: Vec<f64> = cands.iter().map(|(_, w)| *w).collect();
    let mut rng = derive_rng(decision_seed, world_index, 7, slot);
    let pick = weighted_pick(&weights, &mut rng);
    let build = &cands[pick].0;
    let mut filled = false;
    for idx in unfilled {
        if let Some(s) = build.get(*idx) {
            if !used.contains(s) && domain.skills.contains_key(s) {
                chosen[*idx] = Some(s.clone());
                used.insert(s.clone());
                filled = true;
            }
        }
    }
    Ok(filled)
}

#[allow(clippy::too_many_arguments)]
fn sample_skills(
    species: &str,
    form: &FormDomain,
    revealed: Option<&RevealedSlot>,
    domain: &BeliefWorldDomain,
    member: Option<&TeamMemberPrior>,
    prior: Option<&PriorBundle>,
    decision_seed: u64,
    world_index: u32,
    slot: u64,
    provenance: &mut BTreeMap<String, String>,
    degradations: &mut Vec<String>,
) -> Result<Vec<String>, String> {
    let mut chosen: [Option<String>; 4] = [None, None, None, None];
    let mut pinned_mask: [bool; 4] = [false; 4];
    let mut sources: Vec<&'static str> = Vec::new();
    if let Some(info) = revealed {
        for (idx, name) in &info.skill_slots {
            if *idx >= 4 {
                continue;
            }
            if !domain.skills.contains_key(name) {
                // L1-019：已观测技能名不在合法域（如引擎内建聚能/虚拟愿力冲击等非图鉴技能）
                // 不冒充携带槽、不使整批世界失效；显式降级留痕。
                degradations.push("skills:observed_not_in_domain_ignored".to_string());
                continue;
            }
            chosen[*idx] = Some(name.clone());
            pinned_mask[*idx] = true;
        }
        if pinned_mask.iter().any(|b| *b) {
            sources.push("observed");
        }
    }
    let learnable: Vec<String> = form
        .learnable_skills
        .iter()
        .filter(|s| domain.skills.contains_key(*s))
        .cloned()
        .collect();
    let unfilled: Vec<usize> = (0..4).filter(|i| chosen[*i].is_none()).collect();
    if unfilled.is_empty() {
        provenance.insert("skills".to_string(), "observed".to_string());
        return Ok(chosen.into_iter().flatten().collect());
    }
    let mut used: BTreeSet<String> = chosen.iter().flatten().cloned().collect();
    let mut build_source: Option<&'static str> = None;
    let mut marginal_source: &'static str = "prior_marginal";
    let mut fill_from_prior_marginal = false;
    let mut fill_uniform = false;

    // 1) 组建先验（有序 4 技能；与已揭示号位一致的组建优先）
    //    v2：选中阵容模板且该物种有成员条件组建时优先（members.builds；低支持时按
    //    ADR-531 P2.1 向物种级 builds_for 收缩），否则回落物种级 builds_for（ADR-531 P2）。
    //    组建 skills 顺序 = 技能栏号位顺序（export 导出器/prior_bundle 均不排序）；
    //    已揭示号位逐位匹配，不兼容即显式退边际（不把无序集合硬当有序）。
    let member_direct = prior
        .zip(member)
        .map_or(false, |(p, m)| p.has_direct_support(m.n));
    let member_builds: Vec<(Vec<String>, f64)> = match (prior, member) {
        (Some(p), Some(m)) => p
            .smoothed_member_builds_for(species, m)
            .into_iter()
            .filter(|b| !b.skills.is_empty())
            .map(|b| {
                let w = if b.probability.is_finite() && b.probability > 0.0 {
                    b.probability
                } else {
                    1.0
                };
                (b.skills, w)
            })
            .collect(),
        (None, Some(m)) => m
            .builds
            .iter()
            .filter(|b| !b.skills.is_empty())
            .map(|b| {
                let w = if b.share.is_finite() && b.share > 0.0 { b.share } else { 1.0 };
                (b.skills.clone(), w)
            })
            .collect(),
        _ => Vec::new(),
    };
    let species_builds: Vec<(Vec<String>, f64)> = prior
        .map(|p| {
            p.builds_for(species)
                .into_iter()
                .filter(|b| !b.skills.is_empty())
                .map(|b| {
                    let w = if b.probability.is_finite() && b.probability > 0.0 {
                        b.probability
                    } else {
                        1.0
                    };
                    (b.skills, w)
                })
                .collect()
        })
        .unwrap_or_default();
    let (builds, build_label): (&[(Vec<String>, f64)], &'static str) =
        if !member_builds.is_empty() {
            (
                &member_builds,
                if member_direct {
                    "prior_member_build"
                } else {
                    "prior_member_build_shrunk"
                },
            )
        } else {
            (&species_builds, "prior_build")
        };
    if !builds.is_empty() {
        match try_fill_from_builds(
            builds,
            &pinned_mask,
            &mut chosen,
            &unfilled,
            &mut used,
            domain,
            decision_seed,
            world_index,
            slot,
        ) {
            Ok(true) => build_source = Some(build_label),
            Ok(false) => {}
            Err(()) => add_degradation(degradations, "skills:build_inconsistent_fallback_marginal"),
        }
    }

    // 2) 边际先验 → 均匀（填充剩余空槽）
    let remaining: Vec<usize> = (0..4).filter(|i| chosen[*i].is_none()).collect();
    if !remaining.is_empty() {
        let mut marginal: Option<Vec<(String, f64)>> = None;
        // v2：阵容内单宠条件边际（members.skill_share）优先。
        if let Some(m) = member {
            if !m.skill_share.is_empty() {
                let mut cands: Vec<(String, f64)> = Vec::new();
                for s in &learnable {
                    if used.contains(s) {
                        continue;
                    }
                    if let Some(w) = m.skill_share.get(s).copied() {
                        if w.is_finite() && w > 0.0 {
                            cands.push((s.clone(), w));
                        }
                    }
                }
                if !cands.is_empty() {
                    marginal = Some(cands);
                    marginal_source = "prior_member_marginal";
                }
            }
        }
        if marginal.is_none() {
            if let Some(p) = prior {
                let mut cands: Vec<(String, f64)> = Vec::new();
                for s in &learnable {
                    if used.contains(s) {
                        continue;
                    }
                    if let Some(est) = p.skill_share(species, s) {
                        if est.value.is_finite() && est.value > 0.0 {
                            cands.push((s.clone(), est.value));
                        }
                    }
                }
                if !cands.is_empty() {
                    marginal = Some(cands);
                }
            }
        }
        match marginal {
            Some(mut cands) => {
                fill_from_prior_marginal = true;
                for idx in &remaining {
                    if cands.is_empty() {
                        break;
                    }
                    let ws: Vec<f64> = cands.iter().map(|(_, w)| *w).collect();
                    let mut rng = derive_rng(decision_seed, world_index, 8, slot * 10 + *idx as u64);
                    let pick = weighted_pick(&ws, &mut rng);
                    let (s, _) = cands.remove(pick);
                    used.insert(s.clone());
                    chosen[*idx] = Some(s);
                }
            }
            None => {
                fill_uniform = true;
                let mut pool: Vec<String> = learnable
                    .iter()
                    .filter(|s| !used.contains(*s))
                    .cloned()
                    .collect();
                let mut rng = derive_rng(decision_seed, world_index, 9, slot);
                for i in (1..pool.len()).rev() {
                    let j = rng.gen_index(i + 1);
                    pool.swap(i, j);
                }
                let mut it = pool.into_iter();
                for idx in &remaining {
                    let Some(s) = it.next() else { break };
                    used.insert(s.clone());
                    chosen[*idx] = Some(s);
                }
                if prior.is_some() || member.is_some() {
                    add_degradation(degradations, "skills:prior_zero_support_uniform_learnable");
                } else {
                    add_degradation(degradations, "skills:prior_missing_uniform_learnable");
                }
            }
        }
    }

    if let Some(src) = build_source {
        sources.push(src);
    }
    if fill_from_prior_marginal {
        sources.push(marginal_source);
    }
    if fill_uniform {
        sources.push("uniform_learnable");
    }
    // 去重保序
    let mut uniq: Vec<&'static str> = Vec::new();
    for s in sources {
        if !uniq.contains(&s) {
            uniq.push(s);
        }
    }
    let src = if uniq.is_empty() {
        "learnable".to_string()
    } else {
        uniq.join("+")
    };
    provenance.insert("skills".to_string(), src);

    // 防退化世界：4 技能全无伤害时从学习面有伤害池替换一个「非 observed pin」槽位。
    // 压缩下标时必须同步保留「该列表项是否为 observed pin」标记（稀疏槽位下
    // `list` 下标与原始 4 槽下标不再一一对应）。
    let mut list: Vec<String> = Vec::new();
    let mut list_pinned: Vec<bool> = Vec::new();
    for (idx, entry) in chosen.into_iter().enumerate() {
        if let Some(s) = entry {
            list.push(s);
            list_pinned.push(pinned_mask[idx]);
        }
    }
    let has_damage = list.iter().any(|s| {
        domain
            .skills
            .get(s)
            .map(|sk| sk.power > 0)
            .unwrap_or(false)
    });
    if !has_damage {
        let damaging: Vec<String> = learnable
            .iter()
            .filter(|s| {
                domain
                    .skills
                    .get(*s)
                    .map(|sk| sk.power > 0)
                    .unwrap_or(false)
            })
            .cloned()
            .collect();
        // 可替换的可选槽位（未被 observed pin）
        let replaceable: Vec<usize> = (0..list.len())
            .filter(|i| !list_pinned.get(*i).copied().unwrap_or(false))
            .collect();
        if !damaging.is_empty() && !replaceable.is_empty() {
            let mut rng = derive_rng(decision_seed, world_index, 10, slot);
            let pick = damaging[rng.gen_index(damaging.len())].clone();
            let at = replaceable[rng.gen_index(replaceable.len())];
            if !list.iter().any(|s| *s == pick) {
                list[at] = pick;
                add_degradation(degradations, "skills:no_damage_injected_damage_skill");
            }
        }
    }
    if list.len() < 4 {
        add_degradation(degradations, "skills:learnable_pool_lt_4");
    }
    Ok(list)
}

// ─────────────────────────── 物化世界状态 ───────────────────────────

/// 把采样世界物化成搜索用 `BattleState`（只改对手侧隐藏配置字段；己方侧保持原样）。
///
/// 当前实际实现效果：
/// - 对手每个非占位槽：species/form/types/skills/skill_pool/trait/stats/base_stats/nature_name
///   按采样世界覆盖（`spec.id` 保持不变以维持 `state.skill_pools` 键与实例身份）；
/// - 当前出战槽（公开事实 `current_idx`）保留其观测生命/能量（clamp 到新上限）；
/// - 其余（后备）槽位：当前生命按满血 × 特性初始生命百分比、能量按特性初始能量重置
///   （未观测生命不读取真值；降级由采样器/报告层显式登记）；
/// - 采样技能写入克隆状态的 `global_skill_pool` / `skill_pools`（变形/查找面完整）；
/// - 不修改引擎规则/数值（L1-018）。
pub fn materialize_world_state(
    base: &BattleState,
    observer_side: usize,
    world: &SampledBeliefWorld,
    domain: &BeliefWorldDomain,
) -> BattleState {
    let mut state = base.clone();
    let opp = 1usize.wrapping_sub(observer_side);
    if opp >= state.sides.len() {
        return state;
    }
    // 对手共鸣魔法：先清空真值通道（不读取当前局真值），再按采样世界写入公开先验
    // 采样结果（v2；未知类型/None = 按无共鸣处理）。次数单源引擎 resonance_max_uses。
    state.sides[opp].team_spec.resonance_magic = None;
    state.sides[opp].resonance_uses_left = 0;
    state.sides[opp].resonance_cooldown = 0;
    if let Some(r) = world.resonance_magic.as_deref() {
        if resonance_type_key(r) != "unknown" {
            state.sides[opp].team_spec.resonance_magic = Some(r.to_string());
            state.sides[opp].resonance_uses_left = resonance_max_uses(Some(r));
            state.sides[opp].resonance_cooldown = 0;
        }
    }
    let active_idx = state.sides[opp].current_idx;
    let pet_count = state.sides[opp].pets.len();
    for slot in 0..pet_count {
        let Some(sw) = world.slots.iter().find(|s| s.slot == slot) else {
            continue;
        };
        let Some(form) = sw
            .form_uid
            .as_deref()
            .and_then(|uid| domain.forms.get(uid))
        else {
            continue;
        };
        if state.sides[opp].pets[slot].is_placeholder {
            continue;
        }
        let truth_species = state.sides[opp].pets[slot].spec.name.clone();
        let truth_form = state.sides[opp].pets[slot].spec.form_uid.clone();
        let species_changed = truth_species != sw.species || truth_form != sw.form_uid;
        let pool: Vec<BattleSkillSpec> = form
            .learnable_skills
            .iter()
            .filter_map(|n| domain.skills.get(n).cloned())
            .collect();
        {
            let pet = &mut state.sides[opp].pets[slot];
            pet.spec.name = sw.species.clone();
            pet.spec.form_uid = sw.form_uid.clone();
            pet.spec.types = form.types.clone();
            pet.spec.skills = sw
                .skills
                .iter()
                .filter_map(|n| domain.skills.get(n).cloned())
                .collect();
            pet.spec.skill_pool = pool.clone();
            pet.spec.trait_name = sw.trait_name.clone();
            pet.spec.trait_uid = None;
            pet.spec.nature_name = Some(if sw.nature_label == "无修正" {
                "无修正".to_string()
            } else {
                format!("采样 {}", sw.nature_label)
            });
            pet.spec.stats = PetStatsSpec {
                hp: sw.stats[0],
                attack: sw.stats[1],
                magic_attack: sw.stats[2],
                defense: sw.stats[3],
                magic_defense: sw.stats[4],
                speed: sw.stats[5],
            };
            pet.spec.base_stats = PetStatsSpec {
                hp: form.base_stats[0],
                attack: form.base_stats[1],
                magic_attack: form.base_stats[2],
                defense: form.base_stats[3],
                magic_defense: form.base_stats[4],
                speed: form.base_stats[5],
            };
            pet.max_hp = sw.stats[0].max(1);
            pet.energy_cap = form.energy_cap.max(1);
            // ADR-487 / DBT-AI-002：隐藏配置/形态真值通道无条件清空（即使采样物种与真值
            // 相同；产品 wasm/FFI 输入源可能携带这些字段）——不为信念世界建模的个体值、
            // 咕噜球、正向进化目标、窃取特性一律不泄漏（observed 红线，L1-019）。
            pet.spec.evolution_form = None;
            pet.spec.ball_type = None;
            pet.spec.ivs = None;
            pet.stolen_trait_names.clear();
            if species_changed {
                // 物种/形态相关真值扩展字段未由信念域建模（采样物种与真值不同）→ 清空，
                // 不把真值物种的进化/血脉/首领信息漏进世界（observed 红线）。
                pet.spec.devolution_chain = None;
                pet.spec.leader_forms = None;
                pet.spec.leader_form_infos.clear();
                pet.spec.leader_trait_name = None;
                pet.spec.has_leader_form = false;
                pet.spec.has_branch_evolution = false;
                pet.spec.initial_evolution_index = None;
                pet.spec.natural_moe_cap = 0;
                pet.spec.weight = None;
                pet.spec.bloodline_element = None;
                pet.spec.bloodline_type = None;
                pet.evolution_stage_index = None;
                pet.max_evolution_stage_reached = None;
            }
        }
        if slot == active_idx {
            // 在场槽：保留公开观测到的生命/能量/状态/增益等运行时事实，但清掉「技能面
            // 覆写/变形/冷却」这类真值派生通道（观测层已把非变形施放 pin 进世界技能面）。
            let pet = &mut state.sides[opp].pets[slot];
            pet.current_hp = pet.current_hp.clamp(1, pet.max_hp);
            pet.energy = pet.energy.clamp(0, pet.energy_cap);
            pet.skill_morphs = None;
            pet.qiao_bian_morphs = None;
            pet.skill_replacements = None;
            pet.pending_skill_replacements = None;
            pet.carried_skills_override = None;
            pet.permanent_skill_replacements = None;
            pet.permanent_skill_name_replacements.clear();
            // 额外技能段只保留引擎内建通用技能「聚能」（授予技能属真值派生，不继承）。
            pet.extra_skills = vec![battle_core::models::common_skill::gather_energy_skill()];
            pet.extra_skills_granted = false;
            pet.last_morph_skill_name = None;
            // 技能面被世界替换后号位序复位为自然序（旧置换与真值技能面绑定）。
            pet.skill_slot_order = (0..pet.spec.skills.len() as i32).collect();
            // 冷却键 = 技能名（真值隐藏技能名的派生信息）→ 清空。
            pet.skill_cooldowns.clear();
            pet.cooldowns_applied_this_turn.clear();
            // DBT-AI-002：技能名键控账本（隐藏技能名/隐藏施放史的派生信息）同样清空，
            // 不把真值覆写/使用计数/迅捷授予/蓄力技能索引进信念世界。
            pet.skill_overrides.clear();
            pet.skill_use_counts.clear();
            pet.skill_choice_history.clear();
            pet.triggered_burst_skill_names.clear();
            pet.persistent_power_bonuses.clear();
            pet.permanent_swift_skill_names.clear();
            pet.released_swift_skill_names.clear();
            pet.mechanical_variant_reduction.clear();
            pet.charging_skill_index = None;
            pet.charged_enemy_power_accumulated = None;
        } else {
            // 后备槽：不继承任何真值运行时残留（技能冷却/状态/增益/变形/使用计数/入场标记…），
            // 用全新 PetBattleState 构造，仅保留槽位身份与公开的阵亡事实。
            let base_pet = &state.sides[opp].pets[slot];
            let spec = base_pet.spec.clone();
            let instance_id = base_pet.instance_id;
            let fainted = base_pet.fainted;
            let fainted_turn = base_pet.fainted_turn;
            let death_round = base_pet.death_round;
            let faint_accounted = base_pet.faint_accounted;
            let max_hp = spec.stats.hp.max(1);
            let hp_init = ((max_hp as f64) * form.initial_hp_percent).round() as i32;
            let mut fresh = PetBattleState::new(
                spec,
                instance_id,
                max_hp,
                form.initial_energy,
                form.energy_cap.max(1),
            );
            fresh.current_hp = if fainted {
                0
            } else {
                hp_init.clamp(1, fresh.max_hp)
            };
            fresh.fainted = fainted;
            fresh.fainted_turn = fainted_turn;
            fresh.death_round = death_round;
            fresh.faint_accounted = faint_accounted;
            state.sides[opp].pets[slot] = fresh;
        }
        // 技能查找面（全局池 + 按 spec.id 键的形态学习面）
        let spec_id = state.sides[opp].pets[slot].spec.id.clone();
        for sk in sw.skills.iter().filter_map(|n| domain.skills.get(n)) {
            state
                .global_skill_pool
                .entry(sk.name.clone())
                .or_insert_with(|| sk.clone());
        }
        for sk in &pool {
            state
                .global_skill_pool
                .entry(sk.name.clone())
                .or_insert_with(|| sk.clone());
        }
        state.skill_pools.insert(spec_id, pool);
    }
    state
}

/// ADR-487 Batch B：判定一次已选动作 `UseSkill { skill_index }` 是否对应「携带技能面
/// 原槽位」——是则返回槽位下标（0..4），否则 None。
///
/// 当前实际实现效果（公开观测的边界）：
/// - 携带技能面长度取 `carried_skills_override`（若存在）或 `spec.skills`，封顶 4；
///   追加在携带面之后的聚能/授予技能（`extra_skills`）下标 ≥ 面长 → 不算携带槽；
/// - 本回合变形（`skill_morphs` / `qiao_bian_morphs` / `skill_replacements`）命中该槽位
///   → 该次施放是变形技（CORR-BATTLE-056 每回合刷新），**不得 pin 进携带槽**（不冻结）。
pub fn observed_cast_face_index(
    state: &BattleState,
    actor_side: usize,
    acting_slot: usize,
    skill_index: usize,
) -> Option<usize> {
    let pet = state.sides.get(actor_side)?.pets.get(acting_slot)?;
    if pet.is_placeholder {
        return None;
    }
    let face_len = match &pet.carried_skills_override {
        Some(v) => v.len(),
        None => pet.spec.skills.len(),
    }
    .min(4);
    if skill_index >= face_len {
        return None;
    }
    let idx = skill_index as i32;
    if let Some(m) = &pet.skill_morphs {
        if m.contains_key(&idx) {
            return None;
        }
    }
    if let Some(m) = &pet.qiao_bian_morphs {
        if m.contains_key(&idx) {
            return None;
        }
    }
    if let Some(m) = &pet.skill_replacements {
        if m.contains_key(&idx) {
            return None;
        }
    }
    Some(skill_index)
}

// ─────────────────────────── 单元测试 ───────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use crate::enemy_model::EnemyModel;
    use crate::perception::belief::prior_bundle::{
        BuildPriorSpec, IvPatternPrior, PriorBundle, SeasonRef, SourceInfo, SpeciesPrior,
        TeamMemberPrior, TeamPrior, TeamTemplate,
    };
    use crate::perception::belief::snapshot::{
        build_belief_snapshot, BeliefSnapshotInput, DecisionKind, ObservedVisibility, VersionAnchors,
    };
    use battle_core::models::battle_action::BattleAction;
    use battle_core::models::battle_pet_spec::BattlePetSpec;
    use battle_core::models::battle_state::{BattleSide, BattleState, Weather};
    use battle_core::models::battle_team_spec::BattleTeamSpec;
    use battle_core::models::pet_battle_state::PetBattleState;

    fn skill_spec(name: &str, power: i32) -> BattleSkillSpec {
        BattleSkillSpec {
            id: format!("id-{name}"),
            name: name.to_string(),
            power,
            r#type: "normal".to_string(),
            category: if power > 0 { "physical".to_string() } else { "status".to_string() },
            ..Default::default()
        }
    }

    fn domain() -> BeliefWorldDomain {
        let skills = ["撞击", "飞叶快刀", "护盾", "水枪", "火焰", "电击", "咬碎", "光刃"]
            .iter()
            .enumerate()
            .map(|(i, n)| (n.to_string(), skill_spec(n, if i % 3 == 2 { 0 } else { 60 + i as i32 })))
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
        BeliefWorldDomain {
            version: "test-domain-v1".to_string(),
            forms,
            by_species,
            skills,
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
        let spec = BattlePetSpec {
            id: format!("id-{name}"),
            name: name.to_string(),
            types: vec!["normal".to_string()],
            level: 60,
            trait_name: Some(trait_name.to_string()),
            nature_name: Some("无修正".to_string()),
            skills: skills
                .iter()
                .map(|s| skill_spec(s, 60))
                .collect(),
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
        let mut state = BattleState::new(vec![own, opp]);
        state.weather = Weather::None;
        state
    }

    fn anchors() -> VersionAnchors {
        VersionAnchors {
            engine_rev: "test-engine".into(),
            rules_hash: "test-rules".into(),
            db_hash: "test-db".into(),
            prior_version: Some("prior-test".into()),
            calibration_version: None,
        }
    }

    fn build_snapshot(
        state: &BattleState,
        vis: &ObservedVisibility,
        prior_version: Option<&str>,
    ) -> BeliefSnapshot {
        let mut a = anchors();
        a.prior_version = prior_version.map(|s| s.to_string());
        let em = EnemyModel::new();
        let input = BeliefSnapshotInput {
            state,
            side: 0,
            decision_kind: DecisionKind::ActionSelection,
            revision: 0,
            anchors: &a,
            visibility: vis,
            enemy_model: Some(&em),
            team_belief: None,
            intent: None,
        };
        build_belief_snapshot(&input)
    }

    fn roster_visibility() -> ObservedVisibility {
        let mut vis = ObservedVisibility::default();
        vis.enemy_revealed_slots.insert(0);
        vis.enemy_revealed_slots.insert(1);
        vis.enemy_active_basics_visible = true;
        vis
    }

    fn simple_prior() -> PriorBundle {
        let mut species = std::collections::HashMap::new();
        species.insert(
            "电苗".to_string(),
            SpeciesPrior {
                usage_share: 0.3,
                n: 30,
                builds: vec![crate::perception::belief::prior_bundle::BuildPriorSpec {
                    skills: vec!["撞击".into(), "电击".into(), "护盾".into(), "光刃".into()],
                    share: 0.9,
                }],
                ..Default::default()
            },
        );
        PriorBundle {
            schema_version: "prior_bundle/v2".into(),
            generated_at: "2026-12-16".into(),
            season: SeasonRef::default(),
            segment: "test".into(),
            source: SourceInfo::default(),
            shrinkage_k: 20.0,
            min_species_samples: 30,
            species,
            families: Default::default(),
            type_combos: Default::default(),
            global: Default::default(),
            teams: TeamPrior::default(),
            coverage: Default::default(),
        }
    }

    #[test]
    fn deterministic_same_seed_and_k_changes_effective_worlds() {
        let state = mk_state();
        let vis = roster_visibility();
        let snap = build_snapshot(&state, &vis, Some("prior-test"));
        let dom = domain();
        let cfg1 = BeliefWorldConfig { k: 1, ..Default::default() };
        let cfg3 = BeliefWorldConfig { k: 3, ..Default::default() };
        let a = sample_belief_worlds(&snap, 42, Some(&dom), None, &cfg1);
        let b = sample_belief_worlds(&snap, 42, Some(&dom), None, &cfg1);
        assert_eq!(a.effective_worlds, 1.0);
        assert_eq!(a, b, "同 seed 同 K 必须逐值一致");
        let c = sample_belief_worlds(&snap, 42, Some(&dom), None, &cfg3);
        assert_eq!(c.worlds.len(), 3);
        assert!(c.effective_worlds > 1.0 && c.effective_worlds <= 3.0 + 1e-9);
        assert!((c.worlds.iter().map(|w| w.weight).sum::<f64>() - 1.0).abs() < 1e-9);
        let d = sample_belief_worlds(&snap, 43, Some(&dom), None, &cfg3);
        assert_ne!(c.worlds[0].hash, d.worlds[0].hash, "不同决策种子应改变采样");
    }

    #[test]
    fn revealed_skill_slots_are_pinned_in_order() {
        let state = mk_state();
        let mut vis = roster_visibility();
        let mut slots = BTreeMap::new();
        slots.insert(1usize, "电击".to_string());
        vis.enemy_revealed_skill_slots.insert(1, slots);
        vis.enemy_revealed_traits.insert(1, "助燃".to_string());
        let snap = build_snapshot(&state, &vis, None);
        let dom = domain();
        let cfg = BeliefWorldConfig { k: 2, ..Default::default() };
        let set = sample_belief_worlds(&snap, 7, Some(&dom), None, &cfg);
        assert!(!set.is_fallback());
        for w in &set.worlds {
            let slot1 = w.slots.iter().find(|s| s.slot == 1).unwrap();
            assert_eq!(slot1.skills.len(), 4);
            assert_eq!(slot1.skills[1], "电击", "已揭示技能必须 pin 到原槽位下标");
            assert_eq!(slot1.trait_name.as_deref(), Some("助燃"));
            assert_eq!(slot1.provenance.get("trait").map(String::as_str), Some("observed"));
            let slot0 = w.slots.iter().find(|s| s.slot == 0).unwrap();
            assert_eq!(slot0.skills.len(), 4, "4 槽顺序保留");
            assert_eq!(slot0.trait_name.as_deref(), Some("浸润"));
        }
    }

    #[test]
    fn unrevealed_skill_uses_usage_prior_build_and_fallback_codes() {
        let state = mk_state();
        let vis = roster_visibility();
        let snap = build_snapshot(&state, &vis, Some("prior-test"));
        let dom = domain();
        let prior = simple_prior();
        let cfg = BeliefWorldConfig { k: 1, ..Default::default() };
        let set = sample_belief_worlds(&snap, 11, Some(&dom), Some(&prior), &cfg);
        let w = &set.worlds[0];
        let slot1 = w.slots.iter().find(|s| s.slot == 1).unwrap();
        assert_eq!(slot1.skills, vec!["撞击", "电击", "护盾", "光刃"], "使用率组建应被采用");
        assert!(slot1.provenance.get("skills").unwrap().contains("prior_build"));
        // 无先验：均匀退化 + 显式降级码
        let set2 = sample_belief_worlds(&snap, 11, Some(&dom), None, &cfg);
        assert!(set2.degradations.iter().any(|d| d == "skills:prior_missing_uniform_learnable"));
    }

    #[test]
    fn prior_build_matches_revealed_slots_in_order() {
        let state = mk_state();
        let mut vis = roster_visibility();
        let mut slots = BTreeMap::new();
        slots.insert(1usize, "电击".to_string());
        slots.insert(3usize, "光刃".to_string());
        vis.enemy_revealed_skill_slots.insert(1, slots);
        let snap = build_snapshot(&state, &vis, Some("prior-test"));
        let dom = domain();
        let prior = simple_prior();
        let cfg = BeliefWorldConfig { k: 1, ..Default::default() };

        // 先验组建按号位顺序匹配已揭示槽 1/3 → 走 prior_build，不触发边际回退
        let set = sample_belief_worlds(&snap, 11, Some(&dom), Some(&prior), &cfg);
        let w = &set.worlds[0];
        let slot1 = w.slots.iter().find(|s| s.slot == 1).unwrap();
        assert_eq!(slot1.skills, vec!["撞击", "电击", "护盾", "光刃"]);
        assert_eq!(
            slot1.provenance.get("skills").map(String::as_str),
            Some("observed+prior_build")
        );
        assert!(!set
            .degradations
            .iter()
            .any(|d| d == "skills:build_inconsistent_fallback_marginal"));

        // 同集合但号位顺序不同 ⇒ 不兼容，显式退边际（禁止把集合硬当有序组建）
        let mut prior_reordered = simple_prior();
        prior_reordered
            .species
            .get_mut("电苗")
            .unwrap()
            .builds[0]
            .skills = vec!["撞击".into(), "护盾".into(), "电击".into(), "光刃".into()];
        let set_bad = sample_belief_worlds(&snap, 11, Some(&dom), Some(&prior_reordered), &cfg);
        assert!(set_bad
            .degradations
            .iter()
            .any(|d| d == "skills:build_inconsistent_fallback_marginal"));
    }

    #[test]
    fn fallback_reasons_for_bad_snapshot_or_missing_domain() {
        let state = mk_state();
        let vis = roster_visibility();
        let mut snap = build_snapshot(&state, &vis, None);
        let dom = domain();
        let cfg = BeliefWorldConfig::default();
        let set = sample_belief_worlds(&snap, 1, Some(&dom), None, &cfg);
        assert!(set.fallback_reason.is_none());
        // hash 损坏
        snap.snapshot_hash = "deadbeef".to_string();
        let set = sample_belief_worlds(&snap, 1, Some(&dom), None, &cfg);
        assert_eq!(set.fallback_reason.as_deref(), Some("snapshot_hash_invalid"));
        assert!(set.is_fallback());
        // 版本不匹配
        let mut snap = build_snapshot(&state, &vis, None);
        snap.schema_version = "belief_snapshot/v0".to_string();
        snap.snapshot_hash = snap.compute_content_hash();
        let set = sample_belief_worlds(&snap, 1, Some(&dom), None, &cfg);
        assert_eq!(set.fallback_reason.as_deref(), Some("snapshot_schema_mismatch:belief_snapshot/v0"));
        // 域缺失
        let snap = build_snapshot(&state, &vis, None);
        let set = sample_belief_worlds(&snap, 1, None, None, &cfg);
        assert_eq!(set.fallback_reason.as_deref(), Some("domain_missing"));
    }

    #[test]
    fn lineup_template_species_prior_for_unrevealed_slots() {
        let state = mk_state();
        let mut vis = ObservedVisibility::default();
        vis.enemy_revealed_slots.insert(0); // 仅首发可见
        vis.enemy_active_basics_visible = true;
        let snap = build_snapshot(&state, &vis, Some("prior-test"));
        let dom = domain();
        let mut prior = simple_prior();
        prior.teams.templates.push(TeamTemplate {
            species: vec!["水苗".into(), "电苗".into()],
            resonance: None,
            share: 0.7,
            n: 10,
            ..Default::default()
        });
        prior.teams.templates.push(TeamTemplate {
            species: vec!["水苗".into(), "草苗".into()],
            resonance: None,
            share: 0.3,
            n: 4,
            ..Default::default()
        });
        let cfg = BeliefWorldConfig { k: 4, ..Default::default() };
        let set = sample_belief_worlds(&snap, 5, Some(&dom), Some(&prior), &cfg);
        assert!(!set.is_fallback());
        assert!(set.lineup_hypotheses.iter().any(|h| h.id.contains("lineup_template")));
        for w in &set.worlds {
            let slot0 = w.slots.iter().find(|s| s.slot == 0).unwrap();
            assert_eq!(slot0.species, "水苗");
            let slot1 = w.slots.iter().find(|s| s.slot == 1).unwrap();
            assert!(slot1.species == "电苗" || slot1.species == "草苗", "后备槽应由兼容模板补足");
        }
    }

    #[test]
    fn materialize_overwrites_opponent_hidden_config_only() {
        let state = mk_state();
        let vis = roster_visibility();
        let snap = build_snapshot(&state, &vis, None);
        let dom = domain();
        let cfg = BeliefWorldConfig { k: 1, ..Default::default() };
        let set = sample_belief_worlds(&snap, 9, Some(&dom), None, &cfg);
        let world = &set.worlds[0];
        let masked = materialize_world_state(&state, 0, world, &dom);
        // 己方侧未被改动
        assert_eq!(masked.sides[0].pets[0].spec.name, state.sides[0].pets[0].spec.name);
        // 对手侧按世界配置覆盖（技能面 4 槽、面板来自世界、特性来自世界）
        let opp_pet = &masked.sides[1].pets[0];
        let w0 = world.slots.iter().find(|s| s.slot == 0).unwrap();
        assert_eq!(opp_pet.spec.skills.len(), 4);
        assert_eq!(opp_pet.spec.trait_name, w0.trait_name);
        assert_eq!(opp_pet.max_hp, w0.stats[0]);
        // 再次使用同世界物化：逐值一致（确定性）
        let masked2 = materialize_world_state(&state, 0, world, &dom);
        assert_eq!(crate::deep_advisor::state_fingerprint(&masked), crate::deep_advisor::state_fingerprint(&masked2));
    }

    #[test]
    fn materialize_sanitizes_unmodeled_truth_channels() {
        use crate::perception::belief::world_sampler::observed_cast_face_index;
        use battle_core::models::status_effect::{StatusEffect, StatusType};
        let mut state = mk_state();
        // 真值通道：对手共鸣魔法 / 后备槽冷却与状态 / 在场槽变形 / 物种扩展字段。
        state.sides[1].team_spec.resonance_magic = Some("进化之力".to_string());
        state.sides[1].resonance_uses_left = 2;
        state.sides[1].pets[1].skill_cooldowns.insert("电击".to_string(), 2);
        state.sides[1].pets[1].status_effects.push(StatusEffect {
            r#type: StatusType::Poison,
            stacks: 1,
            parasited_by: None,
        });
        state.sides[1].pets[1].spec.devolution_chain = Some(Vec::new());
        state.sides[1].pets[1].spec.has_leader_form = true;
        state.sides[1].pets[1].spec.leader_forms = Some(vec!["X".to_string()]);
        state.sides[1].pets[0].skill_morphs =
            Some(std::collections::HashMap::from([(0i32, skill_spec("水枪", 60))]));
        state.sides[1].pets[0].skill_cooldowns.insert("撞击".to_string(), 1);
        // ADR-487 / DBT-AI-002 残余真值通道：个体值 / 咕噜球 / 正向进化 / 窃取特性 /
        // 技能覆写与技能名键控账本 → 物化后必须全部清空。
        state.sides[1].pets[0].spec.evolution_form = Some(
            battle_core::models::battle_pet_spec::EvolutionForm {
                name: "真值进化形态".to_string(),
                trait_name: None,
                types: vec![],
                stats: Default::default(),
            },
        );
        state.sides[1].pets[0].spec.ball_type =
            Some(battle_core::models::ball_type::BallType::King);
        state.sides[1].pets[0].spec.ivs = Some(Default::default());
        state.sides[1].pets[0]
            .stolen_trait_names
            .push("真值窃取特性".to_string());
        state.sides[1].pets[0]
            .skill_overrides
            .insert("真值隐藏技".to_string(), battle_core::models::skill_override::SkillOverride::new());
        state.sides[1].pets[0]
            .skill_use_counts
            .insert("真值隐藏技".to_string(), 3);
        state.sides[1].pets[0]
            .persistent_power_bonuses
            .insert("真值隐藏技".to_string(), 50);
        state.sides[1].pets[0].charging_skill_index = Some(2);
        state.sides[1].pets[0]
            .triggered_burst_skill_names
            .insert("真值隐藏技".to_string());

        let vis = roster_visibility();
        let snap = build_snapshot(&state, &vis, None);
        let dom = domain();
        let cfg = BeliefWorldConfig { k: 1, ..Default::default() };
        let set = sample_belief_worlds(&snap, 13, Some(&dom), None, &cfg);
        // 强制 slot1 采样物种与真值（电苗）不同，以验证物种扩展字段不泄漏。
        let mut world = set.worlds[0].clone();
        let slot1 = world.slots.iter_mut().find(|s| s.slot == 1).unwrap();
        slot1.species = "草苗".to_string();
        slot1.form_uid = Some("uid-cao".to_string());
        let masked = materialize_world_state(&state, 0, &world, &dom);
        assert_eq!(masked.sides[1].team_spec.resonance_magic, None);
        assert_eq!(masked.sides[1].resonance_uses_left, 0);
        let bench = &masked.sides[1].pets[1];
        assert!(bench.status_effects.is_empty(), "后备槽状态不继承真值");
        assert!(bench.skill_cooldowns.is_empty(), "后备槽冷却不继承真值");
        assert!(bench.spec.devolution_chain.is_none(), "物种改变 → 清空真值进化链");
        assert!(!bench.spec.has_leader_form && bench.spec.leader_forms.is_none());
        let active = &masked.sides[1].pets[0];
        assert!(active.skill_morphs.is_none(), "在场槽变形不继承真值");
        assert!(active.skill_cooldowns.is_empty());
        assert!(active.spec.evolution_form.is_none(), "DBT-AI-002：正向进化目标清空");
        assert!(active.spec.ball_type.is_none(), "DBT-AI-002：咕噜球清空");
        assert!(active.spec.ivs.is_none(), "DBT-AI-002：个体值清空");
        assert!(active.stolen_trait_names.is_empty(), "DBT-AI-002：窃取特性清空（同物种也清）");
        assert!(active.skill_overrides.is_empty(), "DBT-AI-002：技能覆写清空");
        assert!(active.skill_use_counts.is_empty(), "技能名键控使用计数清空");
        assert!(active.persistent_power_bonuses.is_empty(), "技能名键控永久威力清空");
        assert!(active.triggered_burst_skill_names.is_empty());
        assert!(active.charging_skill_index.is_none());
        assert!(bench.spec.evolution_form.is_none() && bench.spec.ball_type.is_none() && bench.spec.ivs.is_none());

        // 施放观测边界：变形槽/追加技能（聚能等）不当作携带槽。
        assert_eq!(observed_cast_face_index(&state, 1, 0, 0), None, "本回合变形槽不 pin");
        assert_eq!(observed_cast_face_index(&state, 1, 0, 1), Some(1), "正常携带槽");
        state.sides[1].pets[0]
            .extra_skills
            .push(skill_spec("聚能", 0));
        assert_eq!(observed_cast_face_index(&state, 1, 0, 4), None, "追加技能不算携带槽");
    }

    #[test]
    fn unrevealed_hidden_truth_does_not_change_sampled_worlds() {
        let state_a = mk_state();
        let mut state_b = mk_state();
        // 隐藏真值差异：对手后备槽（未揭示）的技能/特性/面板完全不同。
        state_b.sides[1].pets[1].spec.skills = vec![skill_spec("光刃", 80)];
        state_b.sides[1].pets[1].spec.trait_name = Some("助燃".to_string());
        state_b.sides[1].pets[1].spec.stats = PetStatsSpec {
            hp: 999,
            attack: 999,
            magic_attack: 999,
            defense: 999,
            magic_defense: 999,
            speed: 999,
        };
        let mut vis = ObservedVisibility::default();
        vis.enemy_revealed_slots.insert(0);
        vis.enemy_active_basics_visible = true;
        let snap_a = build_snapshot(&state_a, &vis, None);
        let snap_b = build_snapshot(&state_b, &vis, None);
        assert_eq!(
            snap_a.snapshot_hash, snap_b.snapshot_hash,
            "快照只含观测可见内容：未揭示隐藏真值差异不得改变快照 hash"
        );
        let dom = domain();
        let cfg = BeliefWorldConfig { k: 3, ..Default::default() };
        let set_a = sample_belief_worlds(&snap_a, 77, Some(&dom), None, &cfg);
        let set_b = sample_belief_worlds(&snap_b, 77, Some(&dom), None, &cfg);
        assert_eq!(set_a.worlds, set_b.worlds, "未揭示隐藏真值不得影响世界采样（observed 红线）");
    }

    /// ADR-504：六维全钉的紧区间下 16 次拒绝重采样必耗尽，确定性恢复扫描应命中区间内
    /// 世界并留降级码（旧路径会接受区间外世界）。
    #[test]
    fn tight_stat_interval_recovers_by_deterministic_scan() {
        let state = mk_state();
        let vis = roster_visibility();
        let mut a = anchors();
        a.prior_version = None;
        let sol = damage_core::stat_reverse::NatureSolution {
            nature: NatureModifier::new(Some(StatType::Attack), Some(StatType::Speed)),
            per_stat_ivs: [vec![0], vec![42], vec![0], vec![0], vec![0], vec![48]],
        };
        let cand =
            crate::perception::belief::stat_candidates::ObservedSlotStatCandidates::from_solutions(
                0,
                &[sol],
            )
            .expect("有候选");
        let em = EnemyModel::new();
        let input = BeliefSnapshotInput {
            state: &state,
            side: 0,
            decision_kind: DecisionKind::ActionSelection,
            revision: 0,
            anchors: &a,
            visibility: &vis,
            enemy_model: Some(&em),
            team_belief: None,
            intent: None,
        };
        let snap =
            crate::perception::belief::snapshot::build_belief_snapshot_with_stat_candidates(
                &input,
                &[cand],
            );
        let interval = snap.static_hidden.opponent_slots[0]
            .stat_interval
            .as_ref()
            .expect("收窄区间")
            .clone();
        assert_eq!(interval.attack.min, interval.attack.max, "单候选应钉死攻维");
        assert_eq!(interval.speed.min, interval.speed.max, "单候选应钉死速维");
        let dom = domain();
        let cfg = BeliefWorldConfig { k: 3, ..Default::default() };
        let set = sample_belief_worlds(&snap, 42, Some(&dom), None, &cfg);
        assert!(set.fallback_reason.is_none(), "{:?}", set.fallback_reason);
        assert!(
            set.degradations
                .iter()
                .any(|d| d == "stats:interval_rejection_exhausted_recovered_by_scan"),
            "应走恢复扫描路径: {:?}",
            set.degradations
        );
        for w in &set.worlds {
            let slot0 = w.slots.iter().find(|s| s.slot == 0).expect("槽 0 世界");
            assert!(
                stats_within_interval(&slot0.stats, &interval),
                "世界 stats 必须落在收窄区间: {:?} interval={:?}",
                slot0.stats,
                interval
            );
        }
        // ADR-531 P2：v2 先验与观测区间冲突时，观测收窄优先（只收窄不覆盖）。
        let mut prior_conflict = simple_prior();
        if let Some(sp) = prior_conflict.species.get_mut("水苗") {
            sp.natures = HashMap::from([("开朗".to_string(), 1.0)]);
            sp.iv_patterns = vec![IvPatternPrior {
                ivs: vec![10, 10, 0, 0, 10, 0],
                share: 1.0,
            }];
        }
        let set_prior = sample_belief_worlds(&snap, 42, Some(&dom), Some(&prior_conflict), &cfg);
        assert!(
            set_prior.fallback_reason.is_none(),
            "{:?}",
            set_prior.fallback_reason
        );
        for w in &set_prior.worlds {
            let slot0 = w.slots.iter().find(|s| s.slot == 0).expect("槽 0 世界");
            assert!(
                stats_within_interval(&slot0.stats, &interval),
                "先验不得覆盖观测区间: {:?} interval={:?}",
                slot0.stats,
                interval
            );
        }
    }

    // ── ADR-531 P2：v2 公开先验消费（先验敏感性 + 隐藏不变性 + 确定性）──

    fn v2_species_prior(nature: &str, ivs: [i32; 6], resonance: &str) -> PriorBundle {
        let mut prior = simple_prior();
        if let Some(sp) = prior.species.get_mut("电苗") {
            sp.natures = HashMap::from([(nature.to_string(), 1.0)]);
            sp.iv_patterns = vec![IvPatternPrior {
                ivs: ivs.to_vec(),
                share: 1.0,
            }];
        }
        prior.global.resonance = HashMap::from([(resonance.to_string(), 1.0)]);
        prior
    }

    fn v2_member_template_prior() -> PriorBundle {
        let mut prior = simple_prior();
        prior.global.resonance = HashMap::from([("光合治愈".to_string(), 1.0)]);
        prior.teams.templates.push(TeamTemplate {
            species: vec!["水苗".into(), "电苗".into()],
            resonance: None,
            share: 1.0,
            n: 10,
            composition_key: Some("uid-dian-uid-shui".into()),
            resonances: HashMap::from([("进化之力".to_string(), 1.0)]),
            leads: HashMap::from([("水苗".to_string(), 1.0)]),
            members: HashMap::from([(
                "电苗".to_string(),
                TeamMemberPrior {
                    n: 30,
                    natures: HashMap::from([("开朗".to_string(), 1.0)]),
                    iv_patterns: vec![IvPatternPrior {
                        ivs: vec![10, 0, 0, 0, 10, 0],
                        share: 1.0,
                    }],
                    skill_share: Default::default(),
                    builds: vec![BuildPriorSpec {
                        skills: vec!["护盾".into(), "光刃".into(), "撞击".into(), "电击".into()],
                        share: 1.0,
                    }],
                    ..Default::default()
                },
            )]),
            ..Default::default()
        });
        prior
    }

    #[test]
    fn v2_species_prior_controls_nature_iv_resonance_and_is_sensitive() {
        let state = mk_state();
        let vis = roster_visibility();
        let snap = build_snapshot(&state, &vis, Some("prior-test"));
        let dom = domain();
        let cfg = BeliefWorldConfig { k: 1, ..Default::default() };
        let prior_a = v2_species_prior("固执", [10, 10, 0, 0, 10, 0], "愿力强化");
        let prior_b = v2_species_prior("胆小", [0, 0, 0, 10, 10, 10], "光合治愈");
        let set_a = sample_belief_worlds(&snap, 5, Some(&dom), Some(&prior_a), &cfg);
        let set_b = sample_belief_worlds(&snap, 5, Some(&dom), Some(&prior_b), &cfg);
        assert!(!set_a.is_fallback(), "{:?}", set_a.fallback_reason);
        assert!(!set_b.is_fallback(), "{:?}", set_b.fallback_reason);
        let w_a = &set_a.worlds[0];
        let w_b = &set_b.worlds[0];
        let s_a = w_a.slots.iter().find(|s| s.slot == 1).unwrap();
        let s_b = w_b.slots.iter().find(|s| s.slot == 1).unwrap();
        assert_eq!(s_a.nature_label, "物攻+ 魔攻-");
        assert_eq!(s_b.nature_label, "速度+ 物攻-");
        assert_eq!(s_a.iv_raw, [10, 10, 0, 0, 10, 0]);
        assert_eq!(s_b.iv_raw, [0, 0, 0, 10, 10, 10]);
        assert_eq!(
            s_a.provenance.get("nature").map(String::as_str),
            Some("prior_species")
        );
        assert_eq!(
            s_a.provenance.get("ivs").map(String::as_str),
            Some("prior_species")
        );
        assert_eq!(w_a.resonance_magic.as_deref(), Some("愿力强化"));
        assert_eq!(w_b.resonance_magic.as_deref(), Some("光合治愈"));
        assert_ne!(w_a.hash, w_b.hash, "同观测不同公开先验应改变世界内容");
        assert_ne!(w_a, w_b);

        // 物化：先清真值通道再写先验采样共鸣；次数走引擎 resonance_max_uses 单源。
        let mut truth = mk_state();
        truth.sides[1].team_spec.resonance_magic = Some("进化之力".to_string());
        truth.sides[1].resonance_uses_left = 1;
        let masked = materialize_world_state(&truth, 0, w_a, &dom);
        assert_eq!(
            masked.sides[1].team_spec.resonance_magic.as_deref(),
            Some("愿力强化")
        );
        assert_eq!(masked.sides[1].resonance_uses_left, 2);
        assert_eq!(masked.sides[1].resonance_cooldown, 0);
        let masked_b = materialize_world_state(&truth, 0, w_b, &dom);
        assert_eq!(
            masked_b.sides[1].team_spec.resonance_magic.as_deref(),
            Some("光合治愈")
        );
        assert_eq!(masked_b.sides[1].resonance_uses_left, 1);

        // 同输入同 seed 逐值一致
        let again = sample_belief_worlds(&snap, 5, Some(&dom), Some(&prior_a), &cfg);
        assert_eq!(set_a.worlds, again.worlds);
    }

    #[test]
    fn v2_member_prior_conditions_template_skills_and_config() {
        let state = mk_state();
        let mut vis = ObservedVisibility::default();
        vis.enemy_revealed_slots.insert(0);
        vis.enemy_active_basics_visible = true;
        let snap = build_snapshot(&state, &vis, Some("prior-test"));
        let dom = domain();
        let cfg = BeliefWorldConfig { k: 1, ..Default::default() };
        let prior = v2_member_template_prior();
        let set = sample_belief_worlds(&snap, 21, Some(&dom), Some(&prior), &cfg);
        assert!(!set.is_fallback(), "{:?}", set.fallback_reason);
        let w = &set.worlds[0];
        assert_eq!(w.hypothesis, "lineup_template:0");
        let slot1 = w.slots.iter().find(|s| s.slot == 1).unwrap();
        assert_eq!(slot1.species, "电苗");
        assert_eq!(slot1.skills, vec!["护盾", "光刃", "撞击", "电击"]);
        assert_eq!(
            slot1.provenance.get("skills").map(String::as_str),
            Some("prior_member_build"),
            "阵容内成员组建应优先于物种级组建"
        );
        assert_eq!(slot1.nature_label, "速度+ 魔攻-");
        assert_eq!(slot1.iv_raw, [10, 0, 0, 0, 10, 0]);
        assert_eq!(
            slot1.provenance.get("nature").map(String::as_str),
            Some("prior_member")
        );
        assert_eq!(
            slot1.provenance.get("ivs").map(String::as_str),
            Some("prior_member")
        );
        assert_eq!(w.resonance_magic.as_deref(), Some("进化之力"));
        assert!(set
            .degradations
            .iter()
            .any(|d| d == "world:opponent_resonance_prior_sampled_uses_assumed_full"));
        assert!(!set
            .degradations
            .iter()
            .any(|d| d == "world:opponent_resonance_not_modeled_assumed_none"));
        let masked = materialize_world_state(&state, 0, w, &dom);
        assert_eq!(
            masked.sides[1].team_spec.resonance_magic.as_deref(),
            Some("进化之力")
        );
        assert_eq!(masked.sides[1].resonance_uses_left, 1);
    }

    #[test]
    fn v2_member_prior_applies_when_full_roster_already_revealed() {
        let state = mk_state();
        let vis = roster_visibility();
        let snap = build_snapshot(&state, &vis, Some("prior-test"));
        let dom = domain();
        let cfg = BeliefWorldConfig { k: 1, ..Default::default() };
        let prior = v2_member_template_prior();
        let set = sample_belief_worlds(&snap, 31, Some(&dom), Some(&prior), &cfg);
        assert!(!set.is_fallback(), "{:?}", set.fallback_reason);
        let w = &set.worlds[0];
        assert_eq!(w.hypothesis, "revealed_roster");
        let slot1 = w.slots.iter().find(|s| s.slot == 1).unwrap();
        assert_eq!(slot1.species, "电苗");
        assert_eq!(slot1.skills, vec!["护盾", "光刃", "撞击", "电击"]);
        assert_eq!(
            slot1.provenance.get("skills").map(String::as_str),
            Some("prior_member_build"),
            "阵容已知时仍应按模板成员先验配招"
        );
        assert_eq!(slot1.nature_label, "速度+ 魔攻-");
        assert_eq!(
            slot1.provenance.get("nature").map(String::as_str),
            Some("prior_member")
        );
        assert_eq!(w.resonance_magic.as_deref(), Some("进化之力"));
    }

    #[test]
    fn v2_prior_is_hidden_truth_invariant_and_deterministic() {
        let state_a = mk_state();
        let mut state_b = mk_state();
        state_b.sides[1].pets[1].spec.skills = vec![skill_spec("光刃", 80)];
        state_b.sides[1].pets[1].spec.trait_name = Some("助燃".to_string());
        state_b.sides[1].pets[1].spec.stats = PetStatsSpec {
            hp: 999,
            attack: 999,
            magic_attack: 999,
            defense: 999,
            magic_defense: 999,
            speed: 999,
        };
        let mut vis = ObservedVisibility::default();
        vis.enemy_revealed_slots.insert(0);
        vis.enemy_active_basics_visible = true;
        let snap_a = build_snapshot(&state_a, &vis, Some("prior-test"));
        let snap_b = build_snapshot(&state_b, &vis, Some("prior-test"));
        assert_eq!(
            snap_a.snapshot_hash, snap_b.snapshot_hash,
            "快照只含观测可见内容"
        );
        let dom = domain();
        let cfg = BeliefWorldConfig { k: 3, ..Default::default() };
        let prior = v2_member_template_prior();
        let set_a = sample_belief_worlds(&snap_a, 77, Some(&dom), Some(&prior), &cfg);
        let set_b = sample_belief_worlds(&snap_b, 77, Some(&dom), Some(&prior), &cfg);
        assert_eq!(
            set_a.worlds, set_b.worlds,
            "v2 先验采样不得对未揭示隐藏真值敏感（observed 红线）"
        );
        let again = sample_belief_worlds(&snap_a, 77, Some(&dom), Some(&prior), &cfg);
        assert_eq!(set_a.worlds, again.worlds, "同 seed 必须逐值一致");
        assert!(set_a
            .worlds
            .iter()
            .all(|w| w.resonance_magic.as_deref() == Some("进化之力")));
    }

    // ── ADR-531 P2.1：v2 低支持收缩（性格 / 个体 / 成员组建）──

    #[test]
    fn v2_low_support_species_prior_is_shrunk_not_point_guessed() {
        let state = mk_state();
        let vis = roster_visibility();
        let snap = build_snapshot(&state, &vis, Some("prior-test"));
        let dom = domain();
        let mut prior = simple_prior();
        if let Some(sp) = prior.species.get_mut("电苗") {
            sp.n = 1;
            sp.natures = HashMap::from([("固执".to_string(), 1.0)]);
            sp.iv_patterns = vec![IvPatternPrior {
                ivs: vec![10, 10, 0, 0, 10, 0],
                share: 1.0,
            }];
        }
        let cfg = BeliefWorldConfig { k: 1, ..Default::default() };
        let mut natures = BTreeSet::new();
        let mut ivs = BTreeSet::new();
        for seed in 0..80u64 {
            let set = sample_belief_worlds(&snap, seed, Some(&dom), Some(&prior), &cfg);
            assert!(!set.is_fallback(), "{:?}", set.fallback_reason);
            let w = &set.worlds[0];
            let slot = w.slots.iter().find(|s| s.slot == 1).unwrap();
            assert_eq!(
                slot.provenance.get("nature").map(String::as_str),
                Some("prior_species_shrunk"),
                "低支持（n=1）性格必须走收缩来源标签"
            );
            assert_eq!(
                slot.provenance.get("ivs").map(String::as_str),
                Some("prior_species_shrunk"),
                "低支持（n=1）个体必须走收缩来源标签"
            );
            natures.insert(slot.nature_label.clone());
            ivs.insert(slot.iv_raw);
        }
        assert!(
            natures.len() > 1,
            "n=1 的先验不得把性格坍缩成 100% 点猜: {natures:?}"
        );
        assert!(
            ivs.len() > 1,
            "n=1 的先验不得把个体坍缩成 100% 点猜: {ivs:?}"
        );
    }

    #[test]
    fn v2_low_support_member_prior_shrinks_toward_species() {
        let state = mk_state();
        let mut vis = ObservedVisibility::default();
        vis.enemy_revealed_slots.insert(0);
        vis.enemy_active_basics_visible = true;
        let snap = build_snapshot(&state, &vis, Some("prior-test"));
        let dom = domain();
        let mut prior = v2_member_template_prior();
        // 物种层给足样本（直接采信）：固执 / 物种个体 / 物种组建。
        if let Some(sp) = prior.species.get_mut("电苗") {
            sp.n = 30;
            sp.natures = HashMap::from([("固执".to_string(), 1.0)]);
            sp.iv_patterns = vec![IvPatternPrior {
                ivs: vec![0, 0, 0, 10, 10, 10],
                share: 1.0,
            }];
            sp.builds = vec![BuildPriorSpec {
                skills: vec!["撞击".into(), "电击".into(), "护盾".into(), "光刃".into()],
                share: 1.0,
            }];
        }
        // 成员层低支持（n=10 < 30）：开朗 / 成员个体 / 成员组建按 1/3 权重保留。
        if let Some(tpl) = prior.teams.templates.last_mut() {
            if let Some(m) = tpl.members.get_mut("电苗") {
                m.n = 10;
            }
        }
        let cfg = BeliefWorldConfig { k: 1, ..Default::default() };
        let mut natures = BTreeSet::new();
        let mut ivs = BTreeSet::new();
        let mut skills = BTreeSet::new();
        for seed in 0..40u64 {
            let set = sample_belief_worlds(&snap, seed, Some(&dom), Some(&prior), &cfg);
            assert!(!set.is_fallback(), "{:?}", set.fallback_reason);
            let w = &set.worlds[0];
            let slot = w.slots.iter().find(|s| s.slot == 1).unwrap();
            assert_eq!(slot.species, "电苗");
            assert_eq!(
                slot.provenance.get("nature").map(String::as_str),
                Some("prior_member_shrunk")
            );
            assert_eq!(
                slot.provenance.get("ivs").map(String::as_str),
                Some("prior_member_shrunk")
            );
            assert_eq!(
                slot.provenance.get("skills").map(String::as_str),
                Some("prior_member_build_shrunk")
            );
            natures.insert(slot.nature_label.clone());
            ivs.insert(slot.iv_raw);
            skills.insert(slot.skills.join("\u{1f}"));
        }
        assert!(natures.contains("速度+ 魔攻-"), "成员原始性格仍应保留概率质量: {natures:?}");
        assert!(natures.contains("物攻+ 魔攻-"), "低支持成员性格应混入物种父层: {natures:?}");
        assert!(ivs.contains(&[0, 0, 0, 10, 10, 10]), "低支持成员个体应混入物种父层: {ivs:?}");
        assert!(
            skills.contains("护盾\u{1f}光刃\u{1f}撞击\u{1f}电击"),
            "成员组建仍应保留概率质量: {skills:?}"
        );
        assert!(
            skills.contains("撞击\u{1f}电击\u{1f}护盾\u{1f}光刃"),
            "低支持成员组建应混入物种父层: {skills:?}"
        );
    }
}
