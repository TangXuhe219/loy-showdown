//! 物种使用率先验画像（ADR-540）：把麦满分/使用率先验表与 `prior_bundle/v2` 的公开统计
//! 收敛为**先验（非真值）**，供伤害预览区间、信念静态区间、观测解集排序/收窄共用。
//!
//! ## 当前实际实现效果
//! - **数据源优先级** = 已安装 `prior_bundle/v2`（`PriorStore::snapshot`）> 热更/内嵌
//!   `usage_priors.json`（`BuildPriorDB::current`）；读取的是公开统计，不读本局隐藏真值。
//! - **四类字段**：
//!   - 性格：`natures` 分布（裸名 → `NatureModifier`），带 `nature_coverage`（原始 Top-K
//!     覆盖率，未列出的尾部性格不在分布内，L1-019 显式登记）；
//!   - 个体：逐维边际支持集 `iv_support[6]`（公式个体档，5 星口径）——`prior_bundle/v2`
//!     优先 `iv_stat_share` 边际，其次 `iv_patterns`，仅 `usage_priors.json` 时由天分
//!     （`talents`）边际**近似**派生（登记为 `talents_marginal_approx`）；
//!   - 天分/血脉/技能：分布列表（血脉供提示/假设留痕；**不注入引擎 spec**，ADR-313 D5 +
//!     “先验不是真值”）；
//!   - 强度：`iv_uniform_mass > 0.05`（低支持收缩残差大）时 `range_eligible=false`，
//!     调用方回落完整枚举/合法区间（不拿噪声先验硬收窄）。
//! - **不改真值**：提供纯函数 [`SpeciesUsagePrior::stat_variants_at`]（先验范围）、
//!   [`scope_solutions_with_prior`]（观测后把先验作为排序与未观测维收窄；先验与观测冲突
//!   时先验让位，返回原解集）。
//!
//! 合规：✅ L1-016（单点实现）/ L1-018（全部数值经引擎 `calculate_pet_stats_at`）/
//! L1-019（先验来源/近似/尾部覆盖显式登记，不冒充真值）/ L2-004（可脱离平台单测）。

use std::collections::HashSet;

use damage_core::cultivation::{
    effective_iv, Cultivation, PVP_STANDARD_STAGE, RAW_IV_VALUES,
};
use damage_core::stat_reverse::NatureSolution;
use damage_core::{
    calculate_pet_stats_at, nature_modifier_by_bare_name, IndividualValues, NatureModifier,
    PetBaseStats, PetStats, RoundingMode, StatType,
};

use super::build_prior_db::BuildPriorDB;
use super::prior_store::PriorStore;

/// 先验画像来源（审计/假设标签用）。
pub const SOURCE_PRIOR_BUNDLE: &str = "prior_bundle";
/// 热更或内嵌 `usage_priors.json` 来源。
pub const SOURCE_USAGE_TABLE: &str = "usage_priors";

/// 六维键序（与 `STAT_ORDER` / `IV_STAT_KEYS` 一致）。
const STAT_KEYS: [&str; 6] = [
    "hp",
    "attack",
    "magic_attack",
    "defense",
    "magic_defense",
    "speed",
];

/// 天分中文类别 → 六维键（`usage_priors.json` 的 `talents[].name` 口径）。
const TALENT_STAT_NAMES: [&str; 6] = ["生命", "物攻", "魔攻", "物防", "魔防", "速度"];

/// 低支持收缩残差阈值：超过即认为先验不足以收窄范围（回落完整合法域，L1-019）。
pub const MAX_UNIFORM_MASS_FOR_RANGE: f64 = 0.05;

/// 性格 Top-K 覆盖下限：低于该值说明使用率样本的性格分布分散（Top-8 已丢失大量
/// 尾部质量，如石刺蜥 40.9%），不得把「Top-K 先验」冒充为收窄范围（回落完整枚举）；
/// 观测后仍保留先验排序与个体支持收窄，但不按先验性格删除其它观测一致性格。
/// 70% 覆盖以下按先验性格过滤会系统性漏真值（L1-019 禁静默近似）。
pub const MIN_NATURE_COVERAGE_FOR_NARROWING: f64 = 0.70;

/// 配置优先验组合数上限（防御爆炸；正常边际只有 0/10 两档 ⇒ ≤42 组合）。
const MAX_IV_COMBINATIONS: usize = 512;

/// 分布条目（名称 + 占比；排序后展示/留痕用）。
#[derive(Debug, Clone, PartialEq)]
pub struct PriorShare {
    pub name: String,
    pub share: f64,
}

/// 性格先验条目（已解析为引擎修正）。
#[derive(Debug, Clone, PartialEq)]
pub struct PriorNature {
    pub name: String,
    pub modifier: NatureModifier,
    pub share: f64,
}

/// 物种使用率先验画像（先验 ≠ 真值；观测始终优先）。
#[derive(Debug, Clone, PartialEq)]
pub struct SpeciesUsagePrior {
    pub species: String,
    /// `prior_bundle` | `usage_priors`（数据源，审计用）。
    pub source: String,
    /// 性格分布（按占比降序、已归一化）。
    pub natures: Vec<PriorNature>,
    /// Top-K 性格列表对原始分布的覆盖（`natures` 未列出的尾部占比 = 1 - coverage）。
    pub nature_coverage: f64,
    /// 逐维公式个体支持集（5 星口径，升序去重）；空 = 该维无先验。
    pub iv_support: [Vec<i32>; 6],
    /// 个体先验来源：`iv_stat_share_marginal` | `iv_patterns` | `talents_marginal_approx` | `none`。
    pub iv_source: String,
    /// `iv_patterns` 收缩的域均匀残差质量（> 阈值 ⇒ `range_eligible=false`）。
    pub iv_uniform_mass: f64,
    /// 血脉分布（按占比降序；公开使用率统计，非协议 f47）。
    pub bloodlines: Vec<PriorShare>,
    /// 天分分布（按占比降序）。
    pub talents: Vec<PriorShare>,
    /// 技能使用率分布（按占比降序）。
    pub skills: Vec<PriorShare>,
}

impl SpeciesUsagePrior {
    /// 按物种名取当前生效先验画像（无数据/物种不存在 ⇒ None，不猜）。
    ///
    /// 读取顺序与 `BuildPriorDB::current()` 一致：已安装 `prior_bundle/v2` 优先；否则
    /// `usage_priors.json`（热更 > 内嵌）。仅当物种确实出现在对应数据源时返回画像，
    /// 不用全局分布冒充物种先验。
    pub fn for_species(species: &str) -> Option<Self> {
        let key = species.trim();
        if key.is_empty() {
            return None;
        }
        let store = PriorStore::global();
        if let Some(snapshot) = store.snapshot() {
            if let Some(profile) = from_bundle(&snapshot.bundle, key) {
                return Some(profile);
            }
        }
        if let Some(db) = BuildPriorDB::current() {
            if let Some(profile) = from_build_prior_db(&db, key) {
                return Some(profile);
            }
        }
        None
    }

    /// 是否具备可用于收窄/排序的属性先验（性格 Top-K 覆盖达标 + 完整六维个体支持 +
    /// 收缩残差可接受）。覆盖不足（如性格分散的物种）时返回 false，调用方回落完整枚举，
    /// 避免把 Top-K 截断先验冒充全合法域（L1-019）。
    pub fn range_eligible(&self) -> bool {
        !self.natures.is_empty()
            && self.nature_coverage >= MIN_NATURE_COVERAGE_FOR_NARROWING
            && self.iv_source != "none"
            && self.iv_support.iter().all(|v| !v.is_empty())
            && self.iv_uniform_mass <= MAX_UNIFORM_MASS_FOR_RANGE
    }

    /// 逐维个体支持集是否可用于观测后收窄（只需至少一维有数据）。
    pub fn has_iv_support(&self) -> bool {
        self.iv_support.iter().any(|v| !v.is_empty())
    }

    /// 先验六维变体（引擎公式单源：`calculate_pet_stats_at`；性格 × 合法个体组合）。
    ///
    /// 返回按「性格序 → 个体组合序」保序去重的六维面板值；`None` = 先验不足（无性格/
    /// 无个体支持/残差过大/无合法组合），调用方应回落完整枚举。`cultivation` 由调用方给
    /// （伤害预览用实战等级 + 5 星标准，静态区间用 PVP 标准）。
    pub fn stat_variants_at(
        &self,
        base: &PetBaseStats,
        cultivation: Cultivation,
        rounding: RoundingMode,
    ) -> Option<Vec<PetStats>> {
        if !self.range_eligible() {
            return None;
        }
        let combos = iv_combinations(&self.iv_support)?;
        if combos.is_empty() {
            return None;
        }
        let mut seen: HashSet<[i32; 6]> = HashSet::new();
        let mut out: Vec<PetStats> = Vec::new();
        for nature in &self.natures {
            for ivs in &combos {
                let stats = calculate_pet_stats_at(
                    base,
                    ivs,
                    &nature.modifier,
                    cultivation,
                    rounding,
                );
                let key = [
                    stats.hp,
                    stats.attack,
                    stats.magic_attack,
                    stats.defense,
                    stats.magic_defense,
                    stats.speed,
                ];
                if seen.insert(key) {
                    out.push(stats);
                }
            }
        }
        if out.is_empty() {
            None
        } else {
            Some(out)
        }
    }

    /// 先验画像的一句话假设（L1-019 留痕：来源、覆盖、近似口径、血脉/天分提示）。
    pub fn assumption_line(&self) -> String {
        let natures: Vec<String> = self
            .natures
            .iter()
            .take(3)
            .map(|n| format!("{} {:.0}%", n.name, n.share * 100.0))
            .collect();
        let bloodlines: Vec<String> = self
            .bloodlines
            .iter()
            .take(3)
            .map(|b| format!("{} {:.0}%", b.name, b.share * 100.0))
            .collect();
        let iv = match &self.iv_source[..] {
            "talents_marginal_approx" => "talents_marginal_approx",
            other => other,
        };
        format!(
            "prior_conditioned[species={};source={};natures={}({:.1}%;top={});iv={};uniform_mass={:.3};bloodlines={}]",
            self.species,
            self.source,
            self.natures.len(),
            self.nature_coverage * 100.0,
            if natures.is_empty() { "-".to_string() } else { natures.join("/") },
            iv,
            self.iv_uniform_mass,
            if bloodlines.is_empty() { "-".to_string() } else { bloodlines.join("/") },
        )
    }
}

/// 观测后把先验作为**排序 + 未观测维收窄**（先验 ≠ 真值，冲突时先验让位）。
///
/// 规则：
/// 1. 性格：
///    - 覆盖达标（`nature_coverage >= 0.70`）：保留解集中属于先验分布的性格（按先验
///      占比降序排序）；若交集为空（观测已否定先验性格）⇒ 先验让位，原样返回；
///    - 覆盖不足（Top-K 截断严重）：不删除任何观测一致性格，只把先验性格排前、其余
///      保序排后（避免漏真值，L1-019）；
/// 2. 个体：逐维与先验支持集求交；交集非空则收窄（未观测维由完整合法域收窄到先验支持），
///    交集为空则保留观测值（观测优先）；
/// 3. 排序：按先验性格占比降序（先验最可能的解先被计算/展示）；同性格/非先验保序；
/// 4. 输出永不为空（输入非空时）。
pub fn scope_solutions_with_prior(
    prior: &SpeciesUsagePrior,
    full: &[NatureSolution],
) -> Vec<NatureSolution> {
    if full.is_empty() {
        return Vec::new();
    }
    let prune_to_prior = prior.nature_coverage >= MIN_NATURE_COVERAGE_FOR_NARROWING;
    let rank_of = |sol: &NatureSolution| -> usize {
        prior
            .natures
            .iter()
            .position(|n| n.modifier == sol.nature)
            .unwrap_or(usize::MAX)
    };
    let mut matched: Vec<(usize, NatureSolution)> = Vec::new();
    if prune_to_prior {
        for sol in full {
            let rank = rank_of(sol);
            if rank != usize::MAX {
                matched.push((rank, sol.clone()));
            }
        }
        // 观测否定全部先验性格 ⇒ 先验让位（保留观测解集原序）。
        if matched.is_empty() {
            return full.to_vec();
        }
    } else {
        // 覆盖不足：保留全部观测一致性格，先验性格排前（排序名次 = 先验名次，其余 MAX）。
        for sol in full {
            matched.push((rank_of(sol), sol.clone()));
        }
    }
    // 2) 逐维个体支持交集收窄（空交集 = 观测值不在先验支持内 ⇒ 保留观测值）。
    for (_, sol) in matched.iter_mut() {
        for (idx, support) in prior.iv_support.iter().enumerate() {
            if support.is_empty() {
                continue;
            }
            let intersected: Vec<i32> = sol.per_stat_ivs[idx]
                .iter()
                .copied()
                .filter(|v| support.contains(v))
                .collect();
            if !intersected.is_empty() {
                sol.per_stat_ivs[idx] = intersected;
            }
        }
    }
    // 3) 先验性格占比降序（稳定排序保持同性格/非先验内的原序/升序）。
    matched.sort_by_key(|(rank, _)| *rank);
    matched.into_iter().map(|(_, sol)| sol).collect()
}

/// 按物种名查先验并做观测后收窄（无先验/无数据 ⇒ 原样返回）。
pub fn scope_solutions_by_species_prior(
    species: &str,
    full: &[NatureSolution],
) -> Vec<NatureSolution> {
    match SpeciesUsagePrior::for_species(species) {
        Some(prior) => scope_solutions_with_prior(&prior, full),
        None => full.to_vec(),
    }
}

/// 按物种名取先验六维变体（供伤害预览/静态区间共用；无先验 ⇒ None）。
pub fn species_stat_variants(
    species: &str,
    base: &PetBaseStats,
    cultivation: Cultivation,
    rounding: RoundingMode,
) -> Option<(Vec<PetStats>, String)> {
    let prior = SpeciesUsagePrior::for_species(species)?;
    let variants = prior.stat_variants_at(base, cultivation, rounding)?;
    Some((variants, prior.assumption_line()))
}

// ─────────────────────────── 数据源提取 ───────────────────────────

fn from_bundle(bundle: &super::prior_bundle::PriorBundle, species: &str) -> Option<SpeciesUsagePrior> {
    let sp = bundle.species.get(species)?;
    let natures = build_natures_from_map(
        &bundle
            .smoothed_natures_for_species(species)
            .unwrap_or_default(),
    );
    let nature_coverage = raw_nature_coverage(&sp.natures);
    let (iv_support, iv_source, iv_uniform_mass) = bundle_iv_support(bundle, sp, species);
    let bloodlines = sorted_shares(&sp.bloodlines);
    let talents = sorted_shares(&sp.talents);
    let skills = sorted_shares(&sp.skill_share);
    Some(SpeciesUsagePrior {
        species: species.to_string(),
        source: SOURCE_PRIOR_BUNDLE.to_string(),
        natures,
        nature_coverage,
        iv_support,
        iv_source,
        iv_uniform_mass,
        bloodlines,
        talents,
        skills,
    })
}

fn from_build_prior_db(db: &BuildPriorDB, species: &str) -> Option<SpeciesUsagePrior> {
    // 物种必须在该表（技能边缘或性格/血脉/天分任一存在）才认；否则 None。
    let has_any = db.skill_share.contains_key(species)
        || db.nature_priors.contains_key(species)
        || db.bloodline_priors.contains_key(species)
        || db.talent_priors.contains_key(species);
    if !has_any {
        return None;
    }
    let raw_natures = db.nature_priors.get(species);
    let natures = raw_natures
        .map(build_natures_from_map)
        .unwrap_or_default();
    let nature_coverage = raw_natures
        .map(raw_nature_coverage)
        .unwrap_or(0.0);
    let talents_map = db.talent_priors.get(species);
    let (iv_support, iv_source, iv_uniform_mass) = match talents_map {
        Some(map) if !map.is_empty() => (
            iv_support_from_talents(map),
            "talents_marginal_approx".to_string(),
            0.0,
        ),
        _ => (
            std::array::from_fn(|_| Vec::new()),
            "none".to_string(),
            0.0,
        ),
    };
    let bloodlines = db
        .bloodline_prior_for(species)
        .map(sorted_shares)
        .unwrap_or_default();
    let talents = talents_map.map(sorted_shares).unwrap_or_default();
    let skills = db
        .skill_share
        .get(species)
        .map(sorted_shares)
        .unwrap_or_default();
    Some(SpeciesUsagePrior {
        species: species.to_string(),
        source: SOURCE_USAGE_TABLE.to_string(),
        natures,
        nature_coverage,
        iv_support,
        iv_source,
        iv_uniform_mass,
        bloodlines,
        talents,
        skills,
    })
}

fn bundle_iv_support(
    bundle: &super::prior_bundle::PriorBundle,
    sp: &super::prior_bundle::SpeciesPrior,
    species: &str,
) -> ([Vec<i32>; 6], String, f64) {
    // 1) 逐维边际（最贴近使用率统计：每个属性的 0/10 占比，不把 Top-3 单模式当唯一真相）。
    if let Some(shares) = bundle.iv_stat_share_for(species) {
        let support = iv_support_from_stat_share(shares);
        if support.iter().any(|v| !v.is_empty()) {
            return (support, "iv_stat_share_marginal".to_string(), 0.0);
        }
    }
    // 2) 个体组合 Top-K 的并集支持 + 收缩残差。
    if let Some(smoothed) = bundle.smoothed_iv_patterns_for_species(species) {
        let mut support: [Vec<i32>; 6] = std::array::from_fn(|_| Vec::new());
        for pattern in &smoothed.patterns {
            if pattern.ivs.len() != 6 || pattern.share <= 0.0 {
                continue;
            }
            let raw = pattern.ivs.clone();
            for (idx, v) in raw.iter().enumerate() {
                if RAW_IV_VALUES.contains(v) {
                    let eff = effective_iv(*v, PVP_STANDARD_STAGE);
                    if !support[idx].contains(&eff) {
                        support[idx].push(eff);
                    }
                }
            }
        }
        for list in support.iter_mut() {
            list.sort_unstable();
        }
        if support.iter().any(|v| !v.is_empty()) {
            return (support, "iv_patterns".to_string(), smoothed.uniform_mass);
        }
    }
    // 3) 仅天分边际（`usage_priors`/旧包）：显式近似。
    if !sp.talents.is_empty() {
        return (
            iv_support_from_talents(&sp.talents),
            "talents_marginal_approx".to_string(),
            0.0,
        );
    }
    (
        std::array::from_fn(|_| Vec::new()),
        "none".to_string(),
        0.0,
    )
}

fn build_natures_from_map(raw: &std::collections::HashMap<String, f64>) -> Vec<PriorNature> {
    let mut list: Vec<(String, f64, NatureModifier)> = raw
        .iter()
        .filter(|(_, w)| w.is_finite() && **w > 0.0)
        .filter_map(|(name, w)| {
            nature_modifier_by_bare_name(name).map(|m| (name.clone(), *w, m))
        })
        .collect();
    let total: f64 = list.iter().map(|(_, w, _)| *w).sum();
    if total <= 0.0 {
        return Vec::new();
    }
    for (_, w, _) in list.iter_mut() {
        *w /= total;
    }
    list.sort_by(|a, b| {
        b.1.partial_cmp(&a.1)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.0.cmp(&b.0))
    });
    list.into_iter()
        .map(|(name, share, modifier)| PriorNature {
            name,
            modifier,
            share,
        })
        .collect()
}

fn raw_nature_coverage(raw: &std::collections::HashMap<String, f64>) -> f64 {
    let total: f64 = raw
        .iter()
        .filter(|(name, w)| {
            w.is_finite() && **w > 0.0 && nature_modifier_by_bare_name(name).is_some()
        })
        .map(|(_, w)| *w)
        .sum();
    total.clamp(0.0, 1.0)
}

fn sorted_shares(map: &std::collections::HashMap<String, f64>) -> Vec<PriorShare> {
    let mut list: Vec<PriorShare> = map
        .iter()
        .filter(|(_, w)| w.is_finite() && **w > 0.0)
        .map(|(name, w)| PriorShare {
            name: name.clone(),
            share: *w,
        })
        .collect();
    list.sort_by(|a, b| {
        b.share
            .partial_cmp(&a.share)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.name.cmp(&b.name))
    });
    list
}

fn iv_support_from_stat_share(
    shares: &std::collections::HashMap<String, std::collections::HashMap<String, f64>>,
) -> [Vec<i32>; 6] {
    let mut out: [Vec<i32>; 6] = std::array::from_fn(|_| Vec::new());
    for (key, by_value) in shares {
        let Some(idx) = stat_index_from_key(key) else {
            continue;
        };
        for (raw_key, share) in by_value {
            if !(share.is_finite() && *share > 0.0) {
                continue;
            }
            let Ok(raw) = raw_key.parse::<i32>() else {
                continue;
            };
            if !RAW_IV_VALUES.contains(&raw) {
                continue;
            }
            let eff = effective_iv(raw, PVP_STANDARD_STAGE);
            if !out[idx].contains(&eff) {
                out[idx].push(eff);
            }
        }
        out[idx].sort_unstable();
    }
    out
}

/// 天分类别占比 → 逐维个体支持（近似：`share` 视为该维取满档 10 的边际概率，其余为 0；
/// 缺失类别按 0 份额处理）。登记 `talents_marginal_approx`（L1-019）。
fn iv_support_from_talents(
    talents: &std::collections::HashMap<String, f64>,
) -> [Vec<i32>; 6] {
    let mut out: [Vec<i32>; 6] = std::array::from_fn(|_| Vec::new());
    for (idx, cn_name) in TALENT_STAT_NAMES.iter().enumerate() {
        let share = talents.get(*cn_name).copied().unwrap_or(0.0);
        let share = if share.is_finite() { share.clamp(0.0, 1.0) } else { 0.0 };
        let raw: Vec<i32> = if share >= 1.0 - 1e-6 {
            vec![10]
        } else if share <= 1e-6 {
            vec![0]
        } else {
            vec![0, 10]
        };
        let mut eff: Vec<i32> = raw
            .into_iter()
            .map(|v| effective_iv(v, PVP_STANDARD_STAGE))
            .collect();
        eff.sort_unstable();
        eff.dedup();
        out[idx] = eff;
    }
    out
}

fn stat_index_from_key(key: &str) -> Option<usize> {
    STAT_KEYS.iter().position(|k| *k == key)
}

/// 六维个体支持集 → 合法组合（单只最多 3 维非零；超上限返回 None，交由调用方回落）。
fn iv_combinations(support: &[Vec<i32>; 6]) -> Option<Vec<IndividualValues>> {
    if support.iter().any(|v| v.is_empty()) {
        return None;
    }
    let mut out: Vec<IndividualValues> = Vec::new();
    let mut current = [0i32; 6];
    fn walk(
        dim: usize,
        support: &[Vec<i32>; 6],
        nonzero: usize,
        current: &mut [i32; 6],
        out: &mut Vec<IndividualValues>,
    ) -> bool {
        if out.len() > MAX_IV_COMBINATIONS {
            return false;
        }
        if dim == 6 {
            out.push(IndividualValues::new(
                current[0],
                current[1],
                current[2],
                current[3],
                current[4],
                current[5],
            ));
            return true;
        }
        for &v in &support[dim] {
            let next_nonzero = nonzero + usize::from(v != 0);
            if next_nonzero > 3 {
                continue;
            }
            current[dim] = v;
            if !walk(dim + 1, support, next_nonzero, current, out) {
                return false;
            }
        }
        true
    }
    if walk(0, support, 0, &mut current, &mut out) {
        Some(out)
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base() -> PetBaseStats {
        PetBaseStats::new(100, 120, 100, 100, 100, 100)
    }

    fn prior() -> SpeciesUsagePrior {
        SpeciesUsagePrior {
            species: "甲".to_string(),
            source: "test".to_string(),
            natures: vec![
                PriorNature {
                    name: "固执".to_string(),
                    modifier: nature_modifier_by_bare_name("固执").unwrap(),
                    share: 0.8,
                },
                PriorNature {
                    name: "开朗".to_string(),
                    modifier: nature_modifier_by_bare_name("开朗").unwrap(),
                    share: 0.2,
                },
            ],
            nature_coverage: 1.0,
            iv_support: [
                vec![0, 60],
                vec![60],
                vec![0],
                vec![0],
                vec![0],
                vec![0, 60],
            ],
            iv_source: "iv_stat_share_marginal".to_string(),
            iv_uniform_mass: 0.0,
            bloodlines: vec![PriorShare {
                name: "火".to_string(),
                share: 0.6,
            }],
            talents: vec![],
            skills: vec![],
        }
    }

    #[test]
    fn prior_stat_variants_narrow_and_use_engine_formula() {
        let p = prior();
        let variants = p
            .stat_variants_at(&base(), Cultivation::pvp(), RoundingMode::Normal)
            .expect("先验变体");
        assert!(!variants.is_empty());
        // 攻击固定满个体：攻击先验值 = 引擎公式单点。
        let ivs = IndividualValues::new(60, 60, 0, 0, 0, 0);
        let expected = calculate_pet_stats_at(
            &base(),
            &ivs,
            &nature_modifier_by_bare_name("开朗").unwrap(),
            Cultivation::pvp(),
            RoundingMode::Normal,
        );
        assert!(variants.iter().any(|v| v.attack == expected.attack));
        // 性格被先验限制 ⇒ 魔攻（固执/开朗均减魔攻）恒低于中性基准。
        let neutral = calculate_pet_stats_at(
            &base(),
            &IndividualValues::new(0, 0, 0, 0, 0, 0),
            &NatureModifier::neutral(),
            Cultivation::pvp(),
            RoundingMode::Normal,
        );
        assert!(variants.iter().all(|v| v.magic_attack < neutral.magic_attack));
    }

    #[test]
    fn scope_narrows_unobserved_ivs_and_falls_back_on_contradiction() {
        let p = prior();
        // 模拟观测解集：3 种性格（含先验外「胆小」），攻击个体已观测 {0,42}，其余未观测全集。
        let sol = |nature_name: &str, atk: Vec<i32>| NatureSolution {
            nature: nature_modifier_by_bare_name(nature_name).unwrap(),
            per_stat_ivs: [
                vec![0, 42, 48, 54, 60],
                atk,
                vec![0, 42, 48, 54, 60],
                vec![0, 42, 48, 54, 60],
                vec![0, 42, 48, 54, 60],
                vec![0, 42, 48, 54, 60],
            ],
        };
        let full = vec![
            sol("开朗", vec![0, 42]),
            sol("胆小", vec![0, 42]),
            sol("固执", vec![0, 42]),
        ];
        let scoped = scope_solutions_with_prior(&p, &full);
        // 先验性格保留（固执/开朗），先验外性格剔除；顺序按先验占比（固执先）。
        assert_eq!(scoped.len(), 2);
        assert_eq!(
            scoped[0].nature,
            nature_modifier_by_bare_name("固执").unwrap()
        );
        // 攻击支持集 [60] 与观测 {0,42} 无交集 ⇒ 观测优先保留。
        assert_eq!(scoped[0].per_stat_ivs[1], vec![0, 42]);
        // 未观测 HP/速度支持集 [0,60] ⇒ 收窄掉 42/48/54。
        assert_eq!(scoped[0].per_stat_ivs[0], vec![0, 60]);
        assert_eq!(scoped[0].per_stat_ivs[5], vec![0, 60]);

        // 观测只留下先验外性格 ⇒ 先验让位，原样返回。
        let only_other = vec![sol("胆小", vec![42])];
        let yielded = scope_solutions_with_prior(&p, &only_other);
        assert_eq!(yielded, only_other);
        assert!(scope_solutions_with_prior(&p, &[]).is_empty());
    }

    #[test]
    fn low_coverage_prior_does_not_prune_natures_or_range() {
        let mut p = prior();
        p.nature_coverage = 0.41; // 类似石刺蜥 Top-8 仅覆盖 40.9%
        assert!(!p.range_eligible(), "覆盖不足不得出 prior 区间");
        assert!(
            p.stat_variants_at(&base(), Cultivation::pvp(), RoundingMode::Normal)
                .is_none(),
            "覆盖不足应回落完整枚举"
        );
        let sol = |nature_name: &str| NatureSolution {
            nature: nature_modifier_by_bare_name(nature_name).unwrap(),
            per_stat_ivs: [
                vec![0, 42, 48, 54, 60],
                vec![60],
                vec![0, 42, 48, 54, 60],
                vec![0, 42, 48, 54, 60],
                vec![0, 42, 48, 54, 60],
                vec![0, 42, 48, 54, 60],
            ],
        };
        let full = vec![sol("胆小"), sol("冷静"), sol("开朗"), sol("固执")];
        let scoped = scope_solutions_with_prior(&p, &full);
        assert_eq!(scoped.len(), 4, "低覆盖不得删除任何观测一致性格");
        // 先验性格排前（固执 > 开朗），非先验保序排后。
        assert_eq!(scoped[0].nature, nature_modifier_by_bare_name("固执").unwrap());
        assert_eq!(scoped[1].nature, nature_modifier_by_bare_name("开朗").unwrap());
        assert_eq!(scoped[2].nature, nature_modifier_by_bare_name("胆小").unwrap());
        assert_eq!(scoped[3].nature, nature_modifier_by_bare_name("冷静").unwrap());
        // 个体支持收窄仍生效（HP 未观测维：先验 [0,60] 收窄掉 42/48/54）。
        assert_eq!(scoped[0].per_stat_ivs[0], vec![0, 60]);
    }

    #[test]
    fn assumption_line_is_explicit_about_prior_and_coverage() {
        let line = prior().assumption_line();
        assert!(line.contains("prior_conditioned"));
        assert!(line.contains("source=test"));
        assert!(line.contains("bloodlines=火 60%"));
        assert!(line.contains("iv=iv_stat_share_marginal"));
    }

    #[test]
    fn embedded_usage_table_builds_profile_with_bloodline_and_iv_support() {
        // 内嵌使用率表应可读出冥古龙画像（不依赖宿主安装先验包）。
        let p = SpeciesUsagePrior::for_species("冥古龙").expect("内嵌表含冥古龙");
        assert!(!p.natures.is_empty());
        assert!(!p.bloodlines.is_empty());
        assert!(!p.iv_source.is_empty());
        if p.source == SOURCE_USAGE_TABLE {
            assert_eq!(p.iv_source, "talents_marginal_approx");
        }
        let (variants, line) = species_stat_variants(
            "冥古龙",
            &PetBaseStats::new(100, 120, 100, 100, 100, 100),
            Cultivation::pvp(),
            RoundingMode::Normal,
        )
        .expect("冥古龙应有先验变体");
        assert!(!variants.is_empty());
        assert!(line.contains("species=冥古龙"));
    }

    #[test]
    fn missing_species_returns_none_not_global_prior() {
        assert!(SpeciesUsagePrior::for_species("不存在的测试物种XYZ").is_none());
        assert!(
            scope_solutions_by_species_prior("不存在的测试物种XYZ", &[]).is_empty(),
            "空解集原样返回"
        );
    }
}
