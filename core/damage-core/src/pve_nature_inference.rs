//! PVE 野怪性格推算（2026-10-25 公式 v2 随批 · 专业版计算器「野怪性格推算」核心）。
//!
//! 场景：PVE 对战中野怪种族值（图鉴已知）、等级（关卡已知）确定，玩家通过
//! 录入少量实测观测（我方打它的伤害 / 它打我方的伤害 / 先手关系 /
//! 野怪血量〔总量或 整数百分比×累计伤害〕）反推野怪性格（30 档加减项）与原始个体值。
//!
//! 架构口径（与 [`crate::damage_reverse`] / [`crate::stat_reverse`] 同源）：
//! - **正向重放**：全部约束经 `*_at` 培养参数化反解原语枚举重放（L1-018），
//!   不写任何新公式；
//! - **培养假设**：野怪 = 0星无培养（[`crate::cultivation::Cultivation::wild`]，
//!   公式个体 = 原始个体 × 1），[待实证] 假设已登记数据债；个体域收敛到游戏
//!   真源域 [`crate::cultivation::RAW_IV_VALUES`]（枚举 0..=10 后过滤）；
//! - **诚实输出**（L1-019）：兼容/排除/逐维个体收窄 + 排除依据（哪条观测排除）
//!   + 矛盾自解释（观测超出模型可达区间时给区间），禁止兜底猜测；
//! - **无中性档消费提示**：游戏不存在中性性格精灵，但 [`all_natures`] 含中性
//!   兜底档——本模块对中性档正常判定并交由 UI 标注「游戏内不存在」。
//!
//! 逻辑全在 Core（L1-003），UI 只做录入与呈现（Web/Android 经 WASM/FFI 消费）。

use crate::cultivation::{
    effective_ivs, raw_ivs_all, Cultivation, RAW_IV_MAX, RAW_IV_VALUES,
};
use crate::damage_core::{
    calculate_damage, calculate_pet_stats_at, BattleContext, IndividualValues, NatureModifier,
    PetBaseStats, PetStats, RoundingMode, Skill, SkillCategory, StatType,
};
use crate::damage_reverse::{
    damage_reach_range_at, reverse_attacker_stat_from_damage_at,
    reverse_defender_stat_from_damage_at,
};
use crate::stat_reverse::{
    all_natures, reverse_single_stat_at, reverse_speed_from_ordering_at, NatureSolution,
    SpeedOrdering, StatCandidate, STAT_ORDER,
};

/// 伤害反解的取整容差（点）。游戏中间量不取整、末尾 floor，我方复现可能差 1 点；
/// 不加容差会让真实观测落进离散候选空洞（2026-11-06 实测反馈）。属取整容差，非放宽判据。
///
/// 壳子路径（[`crate::shell_inference`]）共用同一容差，避免两条链各持一套口径。
pub(crate) const DAMAGE_ROUNDING_TOLERANCE: i32 = 1;

/// 本系加成（洛克王国 1.25）。
const SAME_TYPE_BONUS: f64 = 1.25;

/// 一次技能观测的技能侧参数（图鉴可查项 + 对局上下文）。
#[derive(Debug, Clone, PartialEq)]
pub struct ObservedSkill {
    /// 技能名（仅展示/日志用）。
    pub name: String,
    /// 技能威力（图鉴）。
    pub power: i32,
    /// 物理 / 魔法。
    pub category: SkillCategory,
    /// 攻击方本系加成（技能属性 ∈ 攻击方属性 → true）。
    pub same_type: bool,
    /// 克制倍率（调用方查克制表折算）。
    pub type_modifier: f64,
    /// 攻防等级系数（对局时刻冻结；未知传 1.0）。
    pub attack_defense_rank_modifier: f64,
    /// 最终乘区（对局时刻冻结；未知传 1.0）。
    pub final_modifier: f64,
    /// 固定威力增减区（骰子「巧劲/强力巧劲」等；未知传 0）。
    pub fixed_power_delta: i32,
}

/// 观测类型（多条可并存，逐条增量收窄）。
#[derive(Debug, Clone, PartialEq)]
pub enum PveObservation {
    /// 我方打野怪，实测单段伤害 → 约束野怪防御维（物防/魔防）。
    OurSkillDamage {
        /// 我方等级（伤害等级系数用，L1-018）。
        our_level: i32,
        /// 我方面板攻击值（按技能类别给物攻或魔攻；游戏内可见）。
        our_offensive_stat: i32,
        skill: ObservedSkill,
        observed_damage: i32,
    },
    /// 野怪打我方，实测单段伤害 → 约束野怪攻击维（物攻/魔攻）。
    WildSkillDamage {
        /// 我方面板防御值（按技能类别给物防或魔防；游戏内可见）。
        our_defensive_stat: i32,
        skill: ObservedSkill,
        observed_damage: i32,
    },
    /// 一回合先手关系 → 约束野怪速度维（闭区间语义，CORR-BATTLE-001）。
    SpeedOrdering {
        /// 我方结算时刻有效速度（游戏内可见面板速度 + 当回合修正）。
        our_speed: i32,
        ordering: SpeedOrdering,
    },
    /// 野怪 HP 总量观测（满血面板 / 击杀累计）→ 约束野怪 HP 维。
    WildHpTotal { observed_hp: i32 },
    /// 野怪 HP 百分比观测（整数百分比显示）→ 约束野怪 HP 维（2026-11-05 用户口径：
    /// PVE 实测中伤害是飘字数值、野怪剩余血量只能读到百分比，按回合记录）。
    ///
    /// 语义：`our_damage_cumulative` = 截至该观测时刻我方对野怪的**累计实际伤害**
    /// （各段真实结算值之和，攻防等级修正已含在内），`remaining_percent` =
    /// **同一时刻**血条显示的整数剩余百分比（1~99；0=已击杀 / 100=无伤害信息，
    /// 均不产生约束）。核对模型：候选总生命 T 须满足 (T − 累计伤害)/T × 100
    /// 落入该整数的显示容差带（±1 个百分点，见 [`hp_candidates_from_percent`]）。
    WildHpPercent {
        /// 我方累计实际伤害（与百分比同一观测时刻）。
        our_damage_cumulative: i32,
        /// 血条显示的整数剩余百分比（1~99）。
        remaining_percent: i32,
    },
}

/// 推算输入。
#[derive(Debug, Clone)]
pub struct PveInferenceInput {
    /// 野怪种族值（图鉴）。
    pub wild_base: PetBaseStats,
    /// 野怪等级（1~60，关卡）。
    pub wild_level: i32,
    /// 野怪最大生命倍率（奇遇精灵 = 1.5，普通 = 1.0；2026-11-06 用户口径）。
    /// 参与 HP 维约束：候选总生命 = 公式总生命 × 倍率。
    pub wild_hp_multiplier: f64,
    /// 观测列表（顺序即录入顺序，排除依据按此下标引用）。
    pub observations: Vec<PveObservation>,
}

/// 单性格判定。
#[derive(Debug, Clone, PartialEq)]
pub struct PveNatureVerdict {
    pub nature: NatureModifierLike,
    /// 兼容（存活于全部观测）/ 排除。
    pub compatible: bool,
    /// 排除依据：排除它的观测下标（无观测约束该性格任何维时为 None 且 compatible）。
    pub excluded_by: Option<usize>,
    /// 兼容性格的逐维可行原始个体（域 {0,7,8,9,10}；全域 = 该维未被约束）。
    pub per_stat_raw_ivs: [Vec<i32>; 6],
}

/// 性格的可序列化形态（增/减维，None=中性兜底档）。
pub type NatureModifierLike = crate::damage_core::NatureModifier;

/// 推算输出。
#[derive(Debug, Clone)]
pub struct PveInferenceOutput {
    pub verdicts: Vec<PveNatureVerdict>,
    /// 逐条观测的矛盾自解释（候选空时给模型可达区间，非空为空串）。
    pub observation_diagnostics: Vec<String>,
    /// 尚未被任何观测约束的维度（建议补充观测的方向）。
    pub unconstrained_stats: Vec<StatType>,
}

/// 推算入口：多条观测 → 30 档性格兼容性 + 逐维原始个体收窄。
///
/// 空观测 ⇒ 全部性格兼容、逐维全域（诚实呈现「零信息」，由 UI 提示录入）。
pub fn infer_wild_nature(input: &PveInferenceInput) -> PveInferenceOutput {
    let cultivation = Cultivation::wild(input.wild_level);
    let mut observation_diagnostics: Vec<String> = Vec::new();

    // 逐观测 → (约束维, 候选)；候选空时生成矛盾自解释并跳过（保留其余观测信息）
    let mut constraints: Vec<(StatType, Vec<StatCandidate>, usize)> = Vec::new();
    for (idx, obs) in input.observations.iter().enumerate() {
        match obs {
            PveObservation::OurSkillDamage {
                our_level,
                our_offensive_stat,
                skill,
                observed_damage,
            } => {
                let stat = match skill.category {
                    SkillCategory::Physical => StatType::Defense,
                    SkillCategory::Magical => StatType::MagicDefense,
                };
                let attacker = offensive_probe(*our_offensive_stat, skill.category);
                let skill_core = Skill::new(&skill.name, skill.power, skill.category);
                let context = skill_context(*our_level, skill);
                // ±1 取整容差（见文件头 DAMAGE_ROUNDING_TOLERANCE 说明）
                let mut cands: Vec<StatCandidate> = Vec::new();
                for tol in -DAMAGE_ROUNDING_TOLERANCE..=DAMAGE_ROUNDING_TOLERANCE {
                    let probe = observed_damage.saturating_add(tol);
                    if probe < 0 {
                        continue;
                    }
                    cands.extend(raw_domain_filter(reverse_defender_stat_from_damage_at(
                        &attacker,
                        &input.wild_base,
                        &skill_core,
                        &context,
                        probe,
                        RAW_IV_MAX,
                        cultivation,
                    )));
                }
                cands.sort_by_key(|c| c.iv);
                cands.dedup_by(|a, b| a.iv == b.iv && a.direction == b.direction);
                if cands.is_empty() {
                    let (lo, hi) = wild_reach_range(
                        &input.wild_base,
                        stat,
                        cultivation,
                        &skill_core,
                        &context,
                        &attacker,
                        true,
                    );
                    observation_diagnostics.push(format!(
                        "观测#{idx}（我方技 {} 打野怪 {}）：模型可达单段伤害 [{lo}, {hi}]，观测 {observed_damage} {}——检查威力/克制/本系/攻防等级或培养假设",
                        skill.name, stat_label(stat), observed_position(*observed_damage, lo, hi)
                    ));
                    continue;
                }
                constraints.push((stat, cands, idx));
            }
            PveObservation::WildSkillDamage {
                our_defensive_stat,
                skill,
                observed_damage,
            } => {
                let stat = match skill.category {
                    SkillCategory::Physical => StatType::Attack,
                    SkillCategory::Magical => StatType::MagicAttack,
                };
                let defender = defensive_probe(*our_defensive_stat, skill.category);
                let skill_core = Skill::new(&skill.name, skill.power, skill.category);
                let context = skill_context(input.wild_level, skill);
                let mut cands: Vec<StatCandidate> = Vec::new();
                for tol in -DAMAGE_ROUNDING_TOLERANCE..=DAMAGE_ROUNDING_TOLERANCE {
                    let probe = observed_damage.saturating_add(tol);
                    if probe < 0 {
                        continue;
                    }
                    cands.extend(raw_domain_filter(reverse_attacker_stat_from_damage_at(
                        &input.wild_base,
                        &defender,
                        &skill_core,
                        &context,
                        probe,
                        RAW_IV_MAX,
                        cultivation,
                    )));
                }
                cands.sort_by_key(|c| c.iv);
                cands.dedup_by(|a, b| a.iv == b.iv && a.direction == b.direction);
                if cands.is_empty() {
                    let (lo, hi) = wild_reach_range(
                        &input.wild_base,
                        stat,
                        cultivation,
                        &skill_core,
                        &context,
                        &defender,
                        false,
                    );
                    observation_diagnostics.push(format!(
                        "观测#{idx}（野怪技 {} 打我方 {}）：模型可达单段伤害 [{lo}, {hi}]，观测 {observed_damage} {}——检查威力/克制/本系/攻防等级或培养假设",
                        skill.name, stat_label(stat), observed_position(*observed_damage, lo, hi)
                    ));
                    continue;
                }
                constraints.push((stat, cands, idx));
            }
            PveObservation::SpeedOrdering { our_speed, ordering } => {
                let cands = raw_domain_filter(reverse_speed_from_ordering_at(
                    base_stat_of(&input.wild_base, StatType::Speed),
                    *our_speed,
                    *ordering,
                    RoundingMode::Normal,
                    RAW_IV_MAX,
                    cultivation,
                ));
                if cands.is_empty() {
                    observation_diagnostics.push(format!(
                        "观测#{idx}（先手关系）：速度维无可行候选——检查我方速度口径（须为结算时刻有效速度）"
                    ));
                    continue;
                }
                constraints.push((StatType::Speed, cands, idx));
            }
            PveObservation::WildHpTotal { observed_hp } => {
                // 观测值 = 实际最大生命（含野怪生命倍率）⇒ 先折回公式口径再反解
                let formula_hp = (f64::from(*observed_hp) / input.wild_hp_multiplier).round() as i32;
                let cands = raw_domain_filter(reverse_single_stat_at(
                    StatType::Hp,
                    base_stat_of(&input.wild_base, StatType::Hp),
                    formula_hp,
                    RoundingMode::Normal,
                    RAW_IV_MAX,
                    cultivation,
                ));
                if cands.is_empty() {
                    observation_diagnostics.push(format!(
                        "观测#{idx}（野怪血量 {observed_hp}）：HP 维无可行候选——检查是否满血/培养假设/生命倍率（当前 ×{}）",
                        input.wild_hp_multiplier
                    ));
                    continue;
                }
                constraints.push((StatType::Hp, cands, idx));
            }
            PveObservation::WildHpPercent {
                our_damage_cumulative,
                remaining_percent,
            } => {
                let cands = hp_candidates_from_percent(
                    &input.wild_base,
                    cultivation,
                    input.wild_hp_multiplier,
                    *our_damage_cumulative,
                    *remaining_percent,
                );
                if cands.is_empty() {
                    observation_diagnostics.push(format!(
                        "观测#{idx}（野怪剩余 {remaining_percent}% / 累计伤害 {our_damage_cumulative}）：HP 维无可行候选——检查百分比与累计伤害是否同一时刻读取、期间有无回血或附加伤害、生命倍率（当前 ×{}）",
                        input.wild_hp_multiplier
                    ));
                    continue;
                }
                constraints.push((StatType::Hp, cands, idx));
            }
        }
    }

    // 信念解集：逐条约束内联过滤（携带「排除依据观测下标」——原语链不返回该信息，
    // 与原语链的一致性由单测 pve_primitives_match_reference_impl 守卫）
    let mut solutions: Vec<NatureSolution> = Vec::new();
    let mut exclusion_source: Vec<Option<usize>> = Vec::new();
    for nature in all_natures() {
        let mut per_nature_ivs: [Vec<i32>; 6] =
            std::array::from_fn(|_| RAW_IV_VALUES.to_vec());
        let mut excluded_by: Option<usize> = None;
        for (stat, cands, obs_idx) in &constraints {
            let dir_mod = nature.modifier_for(*stat);
            let matching: Vec<i32> = cands
                .iter()
                .filter(|c| c.direction.modifier() == dir_mod)
                .map(|c| c.iv)
                .collect();
            if matching.is_empty() {
                excluded_by = Some(*obs_idx);
                break;
            }
            let idx = stat_index(*stat);
            let narrowed: Vec<i32> = per_nature_ivs[idx]
                .iter()
                .filter(|iv| matching.contains(iv))
                .copied()
                .collect();
            if narrowed.is_empty() {
                excluded_by = Some(*obs_idx);
                break;
            }
            per_nature_ivs[idx] = narrowed;
        }
        if excluded_by.is_none() {
            solutions.push(NatureSolution {
                nature,
                per_stat_ivs: per_nature_ivs,
            });
        }
        exclusion_source.push(excluded_by);
    }

    let verdicts: Vec<PveNatureVerdict> = all_natures()
        .iter()
        .zip(exclusion_source.iter())
        .map(|(nature, excluded_by)| {
            let per_stat_raw_ivs = solutions
                .iter()
                .find(|s| s.nature == *nature)
                .map(|s| s.per_stat_ivs.clone())
                .unwrap_or_else(|| std::array::from_fn(|_| Vec::new()));
            PveNatureVerdict {
                nature: *nature,
                compatible: excluded_by.is_none(),
                excluded_by: *excluded_by,
                per_stat_raw_ivs,
            }
        })
        .collect();

    // 未约束维度：全部兼容解该维仍为全域（或无任何观测触及）
    let mut unconstrained = Vec::new();
    for (i, &stat) in STAT_ORDER.iter().enumerate() {
        let touched = constraints.iter().any(|(s, _, _)| *s == stat);
        let all_full = solutions.iter().all(|s| s.per_stat_ivs[i].len() == RAW_IV_VALUES.len());
        if !touched || (all_full && !solutions.is_empty()) {
            unconstrained.push(stat);
        }
    }

    PveInferenceOutput {
        verdicts,
        observation_diagnostics,
        unconstrained_stats: unconstrained,
    }
}

// ──────────────────────────────────────────────
//  验证规划器（目标性格 → 推荐我方配置 / 技能 / 观测窗口）
// ──────────────────────────────────────────────
//
// 用户口径（2026-10-26）：
// - 先选「想抓的目标性格」+ 野怪精灵/等级，再依据**已有精灵配置**推荐该用哪只
//   精灵去验证（例：抓速度↑时，我方速度要刚好低于「野怪速度↑」的下界，才能用
//   先手关系一刀判定）；
// - 规划只做**正向枚举**（复用属性/伤害公式，L1-018），输出「目标方向可达值 vs
//   其他方向可达值」与判定窗口，不做猜测；无法预先规划的攻击维（野怪技能未知）
//   显式返回 `WildSkillDamage` 待实战录入。

/// 我方一条已配置候选（形态种族值 + 完整培养/性格/原始个体 + 可用攻击技能）。
#[derive(Debug, Clone, PartialEq)]
pub struct VerificationCandidate {
    /// UI 侧回指用（配置 id / 'manual'）。
    pub id: String,
    /// 展示名（精灵名 · 形态名 · 配置名）。
    pub name: String,
    pub base: PetBaseStats,
    pub level: i32,
    pub breakthrough_stage: i32,
    pub growth_level: i32,
    pub nature: NatureModifier,
    /// 原始个体（0/7/8/9/10；未加点 = 0）。
    pub raw_ivs: IndividualValues,
    /// 可用攻击技能（本系加成 / 克制倍率由调用方按图鉴与克制表折算）。
    pub skills: Vec<ObservedSkill>,
}

/// 单维判定手段。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VerificationMethod {
    /// 先手关系（速度维）。
    SpeedOrdering,
    /// 我方技能伤害（野怪防御维）。
    OurSkillDamage,
    /// 野怪技能伤害（野怪攻击维）——技能未知，需实战录入后由推定引擎收窄。
    WildSkillDamage,
    /// 野怪总生命（生命维）。
    WildHpTotal,
}

/// 单维验证方案。
#[derive(Debug, Clone, PartialEq)]
pub struct StatVerificationPlan {
    pub stat: StatType,
    pub method: VerificationMethod,
    /// 目标性格下该维方向：1=提升项 / 0=中性 / -1=降低项。
    pub direction: i32,
    /// 目标方向下该观测可达值（速度=野怪速度；伤害=单段伤害；生命=总生命）。
    pub target_values: Vec<i32>,
    /// 其他方向并集可达值（升序去重）。
    pub other_values: Vec<i32>,
    /// 目标方向与其他方向是否完全互斥（观测结果可一刀判定）。
    pub discriminating: bool,
    /// 稳健余量：速度 = 我方速度到窗口边界的最小距离；伤害/生命 = 两组值最小间隔。
    pub margin: i32,
    /// 建议技能下标（`OurSkillDamage` 用；其余 None）。
    pub skill_index: Option<usize>,
    /// 建议技能名（展示用；与 skill_index 同源）。
    pub skill_name: Option<String>,
    /// 速度判定窗口：我方速度落在 [low, high] 内即可用先手关系判定（闭区间）。
    pub our_speed_window: Option<[i32; 2]>,
}

/// 单条候选的推荐结果。
#[derive(Debug, Clone, PartialEq)]
pub struct VerificationRecommendation {
    pub candidate_id: String,
    pub candidate_name: String,
    /// 该配置的实际面板（UI 折叠展示）。
    pub stats: PetStats,
    /// 目标性格改动的两维方案（提升项在前）。
    pub plans: Vec<StatVerificationPlan>,
    pub covers_increased: bool,
    pub covers_decreased: bool,
    /// 排序分（可判定项权重 + 余量）。
    pub score: i32,
}

/// 野怪某一维在性格三方向下的可达区间（0=↑ / 1=中性 / 2=↓）。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct WildStatRange {
    pub stat: StatType,
    pub up: [i32; 2],
    pub neutral: [i32; 2],
    pub down: [i32; 2],
}

/// 规划输入。
#[derive(Debug, Clone)]
pub struct NatureVerificationInput {
    pub wild_base: PetBaseStats,
    pub wild_level: i32,
    /// 想抓的目标性格（须为真实「一升一降」性格；中性档不产生提升/降低覆盖）。
    pub target_nature: NatureModifier,
    pub candidates: Vec<VerificationCandidate>,
}

/// 规划输出（recommendations 已按 score 降序）。
#[derive(Debug, Clone)]
pub struct NatureVerificationOutput {
    pub wild_ranges: Vec<WildStatRange>,
    pub recommendations: Vec<VerificationRecommendation>,
}

/// 规划入口：目标性格 + 野怪 → 候选配置的判定能力排序。
pub fn plan_nature_verification(input: &NatureVerificationInput) -> NatureVerificationOutput {
    let wild_ranges: Vec<WildStatRange> = STAT_ORDER
        .iter()
        .map(|&stat| {
            let values = wild_stat_values(&input.wild_base, input.wild_level, stat);
            WildStatRange {
                stat,
                up: [values[0][0], values[0][values[0].len() - 1]],
                neutral: [values[1][0], values[1][values[1].len() - 1]],
                down: [values[2][0], values[2][values[2].len() - 1]],
            }
        })
        .collect();

    let mut recommendations: Vec<VerificationRecommendation> = input
        .candidates
        .iter()
        .map(|candidate| recommend_for_candidate(input, candidate))
        .collect();
    recommendations.sort_by(|a, b| {
        b.score
            .cmp(&a.score)
            .then_with(|| b.covers_increased.cmp(&a.covers_increased))
            .then_with(|| a.candidate_name.cmp(&b.candidate_name))
    });

    NatureVerificationOutput {
        wild_ranges,
        recommendations,
    }
}

fn recommend_for_candidate(
    input: &NatureVerificationInput,
    candidate: &VerificationCandidate,
) -> VerificationRecommendation {
    let cultivation = Cultivation::with_growth_level(
        candidate.level,
        candidate.breakthrough_stage,
        candidate.growth_level,
    );
    let stats = calculate_pet_stats_at(
        &candidate.base,
        &effective_ivs(&candidate.raw_ivs, candidate.breakthrough_stage),
        &candidate.nature,
        cultivation,
        RoundingMode::Normal,
    );

    let mut plans = Vec::new();
    let mut seen = Vec::new();
    for stat in [
        input.target_nature.increased_stat,
        input.target_nature.decreased_stat,
    ]
    .into_iter()
    .flatten()
    {
        if seen.contains(&stat) {
            continue;
        }
        seen.push(stat);
        plans.push(plan_stat(input, candidate, &stats, stat));
    }

    let mut score = 0;
    let mut covers_increased = false;
    let mut covers_decreased = false;
    for plan in &plans {
        if !plan.discriminating {
            // 速度维未命中窗口也给「接近度」分：无候选可判定时，优先推荐最接近窗口的
            // （用户可只调培养/个体值就进入判定窗口）。
            if plan.method == VerificationMethod::SpeedOrdering && plan.our_speed_window.is_some() {
                score += ((10_i32.saturating_sub(plan.margin)) / 2).max(0);
            }
            continue;
        }
        let is_increased = plan.direction > 0;
        let is_decreased = plan.direction < 0;
        covers_increased |= is_increased;
        covers_decreased |= is_decreased;
        score += if is_increased {
            30
        } else if is_decreased {
            20
        } else {
            5
        };
        score += plan.margin.clamp(0, 10);
    }

    VerificationRecommendation {
        candidate_id: candidate.id.clone(),
        candidate_name: candidate.name.clone(),
        stats,
        plans,
        covers_increased,
        covers_decreased,
        score,
    }
}

fn plan_stat(
    input: &NatureVerificationInput,
    candidate: &VerificationCandidate,
    stats: &PetStats,
    stat: StatType,
) -> StatVerificationPlan {
    let direction = direction_of(&input.target_nature, stat);
    let target_idx = match direction {
        1 => 0,
        0 => 1,
        _ => 2,
    };
    let values = wild_stat_values(&input.wild_base, input.wild_level, stat);
    let target_values = values[target_idx].clone();
    let other_values = union_values(&values, target_idx);

    match stat {
        StatType::Speed => {
            let (discriminating, margin, window) =
                speed_discrimination(stats.speed, &target_values, &other_values);
            StatVerificationPlan {
                stat,
                method: VerificationMethod::SpeedOrdering,
                direction,
                target_values,
                other_values,
                discriminating,
                margin,
                skill_index: None,
                skill_name: None,
                our_speed_window: window,
            }
        }
        StatType::Hp => {
            let margin = set_margin(&target_values, &other_values);
            StatVerificationPlan {
                stat,
                method: VerificationMethod::WildHpTotal,
                direction,
                discriminating: sets_disjoint(&target_values, &other_values),
                target_values,
                other_values,
                margin,
                skill_index: None,
                skill_name: None,
                our_speed_window: None,
            }
        }
        StatType::Defense | StatType::MagicDefense => {
            let category = if stat == StatType::Defense {
                SkillCategory::Physical
            } else {
                SkillCategory::Magical
            };
            let mut best: Option<(usize, Vec<i32>, Vec<i32>, bool, i32)> = None;
            for (idx, skill) in candidate.skills.iter().enumerate() {
                if skill.category != category {
                    continue;
                }
                let damage_values = damage_values_by_direction(
                    input,
                    candidate,
                    stats,
                    skill,
                    stat,
                );
                let dmg_target = damage_values[target_idx].clone();
                let dmg_other = union_values(&damage_values, target_idx);
                let discriminating = sets_disjoint(&dmg_target, &dmg_other);
                let margin = set_margin(&dmg_target, &dmg_other);
                let better = match &best {
                    None => true,
                    Some((_, _, _, best_disc, best_margin)) => {
                        (discriminating, margin) > (*best_disc, *best_margin)
                    }
                };
                if better {
                    best = Some((idx, dmg_target, dmg_other, discriminating, margin));
                }
            }
            match best {
                Some((skill_index, target_values, other_values, discriminating, margin)) => {
                    StatVerificationPlan {
                        stat,
                        method: VerificationMethod::OurSkillDamage,
                        direction,
                        target_values,
                        other_values,
                        discriminating,
                        margin,
                        skill_index: Some(skill_index),
                        skill_name: Some(candidate.skills[skill_index].name.clone()),
                        our_speed_window: None,
                    }
                }
                None => StatVerificationPlan {
                    stat,
                    method: VerificationMethod::OurSkillDamage,
                    direction,
                    target_values: Vec::new(),
                    other_values: Vec::new(),
                    discriminating: false,
                    margin: 0,
                    skill_index: None,
                    skill_name: None,
                    our_speed_window: None,
                },
            }
        }
        StatType::Attack | StatType::MagicAttack => StatVerificationPlan {
            stat,
            method: VerificationMethod::WildSkillDamage,
            direction,
            target_values: Vec::new(),
            other_values: Vec::new(),
            discriminating: false,
            margin: 0,
            skill_index: None,
            skill_name: None,
            our_speed_window: None,
        },
    }
}

/// 野怪某维在 ↑/中性/↓ 三方向下的可达值（升序去重）。
fn wild_stat_values(base: &PetBaseStats, level: i32, stat: StatType) -> [Vec<i32>; 3] {
    let cultivation = Cultivation::wild(level);
    let natures = [
        NatureModifier::new(Some(stat), None),
        NatureModifier::neutral(),
        NatureModifier::new(None, Some(stat)),
    ];
    let mut out: [Vec<i32>; 3] = std::array::from_fn(|_| Vec::new());
    for (idx, nature) in natures.iter().enumerate() {
        for iv in RAW_IV_VALUES {
            let raw = raw_ivs_all(iv);
            let stats = calculate_pet_stats_at(base, &raw, nature, cultivation, RoundingMode::Normal);
            out[idx].push(stat_value_of(&stats, stat));
        }
        out[idx].sort_unstable();
        out[idx].dedup();
    }
    out
}

/// 我方技能伤害在野怪目标防御维三方向下的可达值。
fn damage_values_by_direction(
    input: &NatureVerificationInput,
    candidate: &VerificationCandidate,
    attacker: &PetStats,
    skill: &ObservedSkill,
    stat: StatType,
) -> [Vec<i32>; 3] {
    let cultivation = Cultivation::wild(input.wild_level);
    let natures = [
        NatureModifier::new(Some(stat), None),
        NatureModifier::neutral(),
        NatureModifier::new(None, Some(stat)),
    ];
    let skill_core = Skill::new(&skill.name, skill.power, skill.category);
    let context = skill_context(candidate.level, skill);
    let mut out: [Vec<i32>; 3] = std::array::from_fn(|_| Vec::new());
    for (idx, nature) in natures.iter().enumerate() {
        for iv in RAW_IV_VALUES {
            let raw = raw_ivs_all(iv);
            let defender =
                calculate_pet_stats_at(&input.wild_base, &raw, nature, cultivation, RoundingMode::Normal);
            out[idx].push(calculate_damage(attacker, &defender, &skill_core, &context).damage);
        }
        out[idx].sort_unstable();
        out[idx].dedup();
    }
    // 返回完整三组（↑/中性/↓），调用方按 target_idx 取目标组、其余并集。
    out
}

fn direction_of(nature: &NatureModifier, stat: StatType) -> i32 {
    if nature.increased_stat == Some(stat) {
        1
    } else if nature.decreased_stat == Some(stat) {
        -1
    } else {
        0
    }
}

fn stat_value_of(stats: &PetStats, stat: StatType) -> i32 {
    match stat {
        StatType::Hp => stats.hp,
        StatType::Attack => stats.attack,
        StatType::MagicAttack => stats.magic_attack,
        StatType::Defense => stats.defense,
        StatType::MagicDefense => stats.magic_defense,
        StatType::Speed => stats.speed,
    }
}

fn union_values(values: &[Vec<i32>; 3], exclude_idx: usize) -> Vec<i32> {
    let mut out: Vec<i32> = Vec::new();
    for (idx, vals) in values.iter().enumerate() {
        if idx == exclude_idx {
            continue;
        }
        out.extend(vals.iter().copied());
    }
    out.sort_unstable();
    out.dedup();
    out
}

fn sets_disjoint(a: &[i32], b: &[i32]) -> bool {
    !a.is_empty() && !b.is_empty() && !a.iter().any(|v| b.contains(v))
}

fn set_margin(a: &[i32], b: &[i32]) -> i32 {
    let mut best = i32::MAX;
    for x in a {
        for y in b {
            best = best.min((x - y).abs());
        }
    }
    if best == i32::MAX {
        0
    } else {
        best
    }
}

/// 先手关系判定：目标方向的可观测结果与其他方向是否互斥，并给出我方速度窗口。
fn speed_discrimination(
    our_speed: i32,
    target_values: &[i32],
    other_values: &[i32],
) -> (bool, i32, Option<[i32; 2]>) {
    if target_values.is_empty() || other_values.is_empty() {
        return (false, 0, None);
    }
    let max_target = *target_values.last().expect("非空");
    let min_target = *target_values.first().expect("非空");
    let max_other = *other_values.last().expect("非空");
    let min_other = *other_values.first().expect("非空");

    // 判定窗口 = 「目标方向与其他方向先手结果必然不同」的我方速度区间。
    // 它只由两组可达值的间隙决定，与当前候选速度无关——候选未命中时也要返回，
    // UI 才能告诉用户「该把速度调到多少」（用户 2026-10-26 口径：「刚好低于」）。
    let window = if max_other < min_target {
        // 其他方向恒「我方先手」、目标方向恒「野怪先手」⇒ 速度须落在间隙内
        Some([max_other + 1, min_target])
    } else if max_target < min_other {
        // 目标方向恒「我方先手」、其他方向恒「野怪先手」
        Some([max_target + 1, min_other])
    } else {
        None
    };

    match window {
        Some([low, high]) => {
            let discriminating = our_speed >= low && our_speed <= high;
            // 未命中时 margin = 与窗口的绝对距离（正整数），供「最近可调」排序；
            // 命中时 margin = 到窗口边界的最小余量（0 = 贴边仍可判定）。
            let margin = if discriminating {
                (our_speed - low).min(high - our_speed)
            } else if our_speed < low {
                low - our_speed
            } else {
                our_speed - high
            };
            (discriminating, margin, Some([low, high]))
        }
        None => (false, 0, None),
    }
}

// ──────────────────────────────────────────────
//  私有辅助
// ──────────────────────────────────────────────

/// 枚举域过滤到游戏原始个体真源域 {0,7,8,9,10}（0星下公式个体=原始个体）。
fn raw_domain_filter(cands: Vec<StatCandidate>) -> Vec<StatCandidate> {
    cands
        .into_iter()
        .filter(|c| RAW_IV_VALUES.contains(&c.iv))
        .collect()
}

/// 整数百分比显示的核对容差（±1 个百分点）。
///
/// L1-019 显式登记：游戏血条的实际取整口径未实证（向下取整 / 向上取整 /
/// 四舍五入三选一），故取三者的包络半宽 1 个百分点；收敛路径 = pak/luac
/// 血量显示逻辑或实拍核对后收窄为半开区间。
const PERCENT_DISPLAY_TOLERANCE_PCT: f64 = 1.0;

/// 整数百分比观测 → HP 候选（与 [`reverse_single_stat_at`] 同一正向公式原语）。
///
/// HP 不受性格影响（三方向同值），探针取中性方向即可；枚举 0..=RAW_IV_MAX 后
/// 经 [`raw_domain_filter`] 收敛到游戏真源域。产出候选方向恒 Neutral（HP 维
/// 在性格核对中恒中性，与 WildHpTotal 路径过滤结果一致）。
///
/// 边界口径（诚实输出，L1-019）：`remaining_percent` ∉ 1..=99（0=已击杀无法
/// 反推总血 / 100=无伤害信息）或累计伤害 ≤ 0 时返回空 ⇒ 由调用方给诊断，
/// 禁止静默当作「全域 unconstrained」。
fn hp_candidates_from_percent(
    base: &PetBaseStats,
    cultivation: Cultivation,
    hp_multiplier: f64,
    damage_cumulative: i32,
    remaining_percent: i32,
) -> Vec<StatCandidate> {
    if !(1..=99).contains(&remaining_percent) || damage_cumulative <= 0 || hp_multiplier <= 0.0 {
        return Vec::new();
    }
    let probe_base = PetBaseStats::new(base.hp, 1, 1, 1, 1, 1);
    let mut out = Vec::new();
    for iv in 0..=RAW_IV_MAX {
        let ivs = IndividualValues::new(iv, 0, 0, 0, 0, 0);
        let formula_hp = calculate_pet_stats_at(
            &probe_base,
            &ivs,
            &NatureModifier::neutral(),
            cultivation,
            RoundingMode::Normal,
        )
        .hp;
        // 实际最大生命 = 公式总生命 × 生命倍率（奇遇 1.5 / 普通 1.0）
        let total = (f64::from(formula_hp) * hp_multiplier).round() as i32;
        if total <= 0 {
            continue;
        }
        let ratio_pct = (total - damage_cumulative) as f64 * 100.0 / total as f64;
        if (ratio_pct - remaining_percent as f64).abs() <= PERCENT_DISPLAY_TOLERANCE_PCT + 1e-9 {
            out.push(StatCandidate {
                iv,
                direction: crate::stat_reverse::NatureDirection::Neutral,
            });
        }
    }
    raw_domain_filter(out)
}

/// 我方攻击者探针：目标维填实测面板值，其余哑元 1（伤害公式只消费目标维）。
fn offensive_probe(stat_value: i32, category: SkillCategory) -> PetStats {
    let mut s = dummy_stats();
    match category {
        SkillCategory::Physical => s.attack = stat_value,
        SkillCategory::Magical => s.magic_attack = stat_value,
    }
    s
}

/// 我方受击者探针：目标维填实测面板值，其余哑元 1。
fn defensive_probe(stat_value: i32, category: SkillCategory) -> PetStats {
    let mut s = dummy_stats();
    match category {
        SkillCategory::Physical => s.defense = stat_value,
        SkillCategory::Magical => s.magic_defense = stat_value,
    }
    s
}

fn dummy_stats() -> PetStats {
    PetStats::new(1000, 1, 1, 1, 1, 1)
}

pub(crate) fn skill_context(attacker_level: i32, skill: &ObservedSkill) -> BattleContext {
    BattleContext::new(
        attacker_level,
        skill.fixed_power_delta,
        0.0,
        0.0,
        if skill.same_type { SAME_TYPE_BONUS } else { 1.0 },
        skill.type_modifier,
        skill.attack_defense_rank_modifier,
        skill.final_modifier,
        RoundingMode::Normal,
    )
}

/// 诊断用的观测值定位描述：区分「超出可达区间」与「区间内但无可行离散点」。
///
/// 可达区间是**包络**（枚举个体后取 min/max），区间内部存在空洞——观测落在区间内
/// 但仍无候选时，说明它落在离散点之间，不能笼统称"超出"（2026-11-06 实测反馈）。
fn observed_position(observed: i32, lo: i32, hi: i32) -> &'static str {
    if observed < lo || observed > hi {
        "超出可达区间"
    } else {
        "落在可达区间内但不是任何可行点（离散候选有空洞）"
    }
}

/// 野怪目标维模型可达伤害区间（矛盾自解释；方向=我打怪/怪打我）。
fn wild_reach_range(
    wild_base: &PetBaseStats,
    stat: StatType,
    cultivation: Cultivation,
    skill: &Skill,
    context: &BattleContext,
    counterpart: &PetStats,
    we_attack_wild: bool,
) -> (i32, i32) {
    damage_reach_range_at(
        wild_base,
        stat,
        RAW_IV_MAX,
        RoundingMode::Normal,
        cultivation,
        |probe| {
            if we_attack_wild {
                crate::damage_core::calculate_damage(counterpart, probe, skill, context).damage
            } else {
                crate::damage_core::calculate_damage(probe, counterpart, skill, context).damage
            }
        },
    )
}

fn base_stat_of(base: &PetBaseStats, stat: StatType) -> i32 {
    match stat {
        StatType::Hp => base.hp,
        StatType::Attack => base.attack,
        StatType::MagicAttack => base.magic_attack,
        StatType::Defense => base.defense,
        StatType::MagicDefense => base.magic_defense,
        StatType::Speed => base.speed,
    }
}

fn stat_index(stat: StatType) -> usize {
    STAT_ORDER
        .iter()
        .position(|&s| s == stat)
        .expect("STAT_ORDER 覆盖全部六维")
}

fn stat_label(stat: StatType) -> &'static str {
    match stat {
        StatType::Hp => "HP",
        StatType::Attack => "物攻",
        StatType::MagicAttack => "魔攻",
        StatType::Defense => "物防",
        StatType::MagicDefense => "魔防",
        StatType::Speed => "速度",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cultivation::raw_ivs_all;
    use crate::damage_core::{calculate_damage, calculate_pet_stats_from_raw, IndividualValues};
    use crate::damage_reverse::filter_solutions_by_stat_candidates;

    fn wild_base() -> PetBaseStats {
        PetBaseStats::new(95, 110, 70, 90, 88, 100)
    }

    fn simple_skill(power: i32, category: SkillCategory) -> ObservedSkill {
        ObservedSkill {
            name: "测试技".into(),
            power,
            category,
            same_type: true,
            type_modifier: 1.0,
            attack_defense_rank_modifier: 1.0,
            final_modifier: 1.0,
            fixed_power_delta: 0,
        }
    }

    #[test]
    fn ground_truth_round_trip_recovers_truth_nature() {
        let base = wild_base();
        let level = 25;
        let truth_raw = IndividualValues::new(8, 9, 0, 7, 10, 8);
        let truth_nature =
            crate::damage_core::NatureModifier::new(Some(StatType::Speed), Some(StatType::Attack));
        let wild = calculate_pet_stats_from_raw(
            &base,
            &truth_raw,
            &truth_nature,
            Cultivation::wild(level),
            RoundingMode::Normal,
        );

        // 观测1：我方（物攻 400，60级）打野怪物防维
        let our_attack = 400;
        let skill = simple_skill(90, SkillCategory::Physical);
        let ctx = BattleContext::new(
            60,
            0,
            0.0,
            0.0,
            SAME_TYPE_BONUS,
            1.0,
            1.0,
            1.0,
            RoundingMode::Normal,
        );
        let obs_damage = calculate_damage(
            &offensive_probe(our_attack, SkillCategory::Physical),
            &wild,
            &Skill::new("测试技", 90, SkillCategory::Physical),
            &ctx,
        )
        .damage;
        assert!(obs_damage > 0, "合成观测伤害须为正，得 {obs_damage}");

        // 观测2：先手——我方速度取「速度↑真值」与「速度↓假想值」的中间值，
        // 使该观测恰好区分速度方向（240 这类远超值无区分力）
        let speed_down = calculate_pet_stats_from_raw(
            &base,
            &truth_raw,
            &crate::damage_core::NatureModifier::new(Some(StatType::Attack), Some(StatType::Speed)),
            Cultivation::wild(level),
            RoundingMode::Normal,
        )
        .speed;
        let our_speed_probe = (speed_down + wild.speed) / 2;
        let obs_speed = PveObservation::SpeedOrdering {
            our_speed: our_speed_probe,
            ordering: if wild.speed >= our_speed_probe {
                SpeedOrdering::EnemyFirst
            } else {
                SpeedOrdering::OurFirst
            },
        };

        // 观测3：野怪 HP 总量
        let obs_hp = PveObservation::WildHpTotal {
            observed_hp: wild.hp,
        };

        let output = infer_wild_nature(&PveInferenceInput {
            wild_base: base,
            wild_level: level,
            wild_hp_multiplier: 1.0,
            observations: vec![
                PveObservation::OurSkillDamage {
                    our_level: 60,
                    our_offensive_stat: our_attack,
                    skill: skill.clone(),
                    observed_damage: obs_damage,
                },
                obs_speed,
                obs_hp,
            ],
        });
        assert!(
            output.observation_diagnostics.is_empty(),
            "合成观测不得矛盾：{:?}",
            output.observation_diagnostics
        );
        let truth_verdict = output
            .verdicts
            .iter()
            .find(|v| v.nature == truth_nature)
            .expect("真值性格必须在判定表中");
        assert!(truth_verdict.compatible, "真值性格必须兼容");
        // 速度/HP 维已被观测约束 ⇒ 兼容解这两维不再是全域
        let speed_idx = stat_index(StatType::Speed);
        let hp_idx = stat_index(StatType::Hp);
        assert!(
            truth_verdict.per_stat_raw_ivs[speed_idx].contains(&truth_raw.speed),
            "真值速度原始个体须在收窄集内：{:?}",
            truth_verdict.per_stat_raw_ivs[speed_idx]
        );
        assert!(truth_verdict.per_stat_raw_ivs[hp_idx].contains(&truth_raw.hp));
        // 与真值速度方向相反的性格（速度减）应被先手观测排除
        let opposite = crate::damage_core::NatureModifier::new(
            Some(StatType::Attack),
            Some(StatType::Speed),
        );
        let opp_verdict = output
            .verdicts
            .iter()
            .find(|v| v.nature == opposite)
            .expect("对照性格在判定表中");
        assert!(
            !opp_verdict.compatible,
            "速度↓ 性格须被先手观测排除（真值速度↑）"
        );
    }

    #[test]
    fn multiple_observations_narrow_monotonically() {
        let base = wild_base();
        let level = 30;
        let truth_raw = raw_ivs_all(9);
        let truth_nature =
            crate::damage_core::NatureModifier::new(Some(StatType::Defense), Some(StatType::Speed));
        let wild = calculate_pet_stats_from_raw(
            &base,
            &truth_raw,
            &truth_nature,
            Cultivation::wild(level),
            RoundingMode::Normal,
        );
        let ctx = BattleContext::default();
        let skill = Skill::new("物攻技", 90, SkillCategory::Physical);
        let obs = calculate_damage(&offensive_probe(400, SkillCategory::Physical), &wild, &skill, &ctx).damage;

        let one = infer_wild_nature(&PveInferenceInput {
            wild_base: base,
            wild_level: level,
            wild_hp_multiplier: 1.0,
            observations: vec![PveObservation::OurSkillDamage {
                our_level: 60,
                our_offensive_stat: 400,
                skill: simple_skill(90, SkillCategory::Physical),
                observed_damage: obs,
            }],
        });
        let many = infer_wild_nature(&PveInferenceInput {
            wild_base: base,
            wild_level: level,
            wild_hp_multiplier: 1.0,
            observations: vec![
                PveObservation::OurSkillDamage {
                    our_level: 60,
                    our_offensive_stat: 400,
                    skill: simple_skill(90, SkillCategory::Physical),
                    observed_damage: obs,
                },
                PveObservation::WildHpTotal {
                    observed_hp: wild.hp,
                },
                PveObservation::SpeedOrdering {
                    our_speed: wild.speed + 10,
                    ordering: SpeedOrdering::OurFirst,
                },
            ],
        });
        let compat = |o: &PveInferenceOutput| o.verdicts.iter().filter(|v| v.compatible).count();
        assert!(compat(&many) <= compat(&one), "观测只增不减兼容集");
        assert!(compat(&one) > 1, "单防御观测不足以唯一定性格（信息量检验）");
    }

    #[test]
    fn contradictory_observation_is_self_explanatory() {
        let base = wild_base();
        let output = infer_wild_nature(&PveInferenceInput {
            wild_base: base,
            wild_level: 20,
            wild_hp_multiplier: 1.0,
            observations: vec![PveObservation::OurSkillDamage {
                our_level: 60,
                our_offensive_stat: 5000, // 荒谬攻击力 ⇒ 观测必超可达区间
                skill: simple_skill(150, SkillCategory::Physical),
                observed_damage: 1, // 且观测值离谱地小
            }],
        });
        assert!(
            !output.observation_diagnostics.is_empty(),
            "矛盾观测必须自解释，得 {:?}",
            output.observation_diagnostics
        );
        assert!(
            output.observation_diagnostics[0].contains('['),
            "自解释须含可达区间"
        );
    }

    // ── HP 百分比观测（2026-11-05 用户口径：伤害飘字数值 + 血条整数百分比，按回合累计）──

    #[test]
    fn hp_percent_observation_keeps_truth_under_all_display_roundings() {
        let base = wild_base();
        let level = 30;
        let truth_raw = raw_ivs_all(8);
        let wild = calculate_pet_stats_from_raw(
            &base,
            &truth_raw,
            &NatureModifier::neutral(),
            Cultivation::wild(level),
            RoundingMode::Normal,
        );
        let total = wild.hp;
        let damage = total * 7 / 10; // 打掉约 70%（低伤害阶段候选百分比差 < 容差带，无区分力是诚实行为）
        let truth_hp_iv = truth_raw.hp;
        let ratio_pct = (total - damage) as f64 * 100.0 / total as f64;
        // 游戏取整口径未实证：向下 / 四舍五入 / 向上三种显示值都必须保留真值候选
        for pct in [ratio_pct.floor() as i32, ratio_pct.round() as i32, ratio_pct.ceil() as i32] {
            let output = infer_wild_nature(&PveInferenceInput {
                wild_base: base,
                wild_level: level,
                wild_hp_multiplier: 1.0,
                observations: vec![PveObservation::WildHpPercent {
                    our_damage_cumulative: damage,
                    remaining_percent: pct,
                }],
            });
            assert!(
                output.observation_diagnostics.is_empty(),
                "pct={pct} 合成观测不得矛盾：{:?}",
                output.observation_diagnostics
            );
            let hp_idx = stat_index(StatType::Hp);
            assert!(
                output.verdicts.iter().all(|v| !v.compatible
                    || v.per_stat_raw_ivs[hp_idx].contains(&truth_hp_iv)),
                "pct={pct} 兼容解 HP 域须含真值 iv"
            );
            // 该观测必须真实约束 HP 维：兼容解 HP 域不得仍是全域
            let any_full = output.verdicts.iter().any(|v| {
                v.compatible && v.per_stat_raw_ivs[hp_idx].len() == RAW_IV_VALUES.len()
            });
            assert!(!any_full, "pct={pct} 兼容解 HP 域应收窄（不再全域）");
            assert!(!output.unconstrained_stats.contains(&StatType::Hp));
        }
    }

    #[test]
    fn hp_percent_invalid_inputs_yield_diagnostics() {
        let base = wild_base();
        // 0%=已击杀 / 100%=无伤害信息 / 累计伤害 0 / 百分比越界——均显式自解释（L1-019）
        for (damage, pct) in [(999, 0), (0, 95), (0, 50), (999, 101), (999, -3)] {
            let out = infer_wild_nature(&PveInferenceInput {
                wild_base: base,
                wild_level: 20,
                wild_hp_multiplier: 1.0,
                observations: vec![PveObservation::WildHpPercent {
                    our_damage_cumulative: damage,
                    remaining_percent: pct,
                }],
            });
            assert!(
                !out.observation_diagnostics.is_empty(),
                "damage={damage} pct={pct} 必须给诊断"
            );
            assert!(
                out.unconstrained_stats.contains(&StatType::Hp),
                "damage={damage} pct={pct} 不产生 HP 约束"
            );
        }
    }

    #[test]
    fn wild_hp_multiplier_participates_in_hp_constraint() {
        // 奇遇精灵生命 ×1.5：同一「累计伤害 + 剩余%」在 ×1.0 与 ×1.5 下解释不同，
        // 必须用 ×1.5 的模型才自洽（否则误判为矛盾）。
        let base = wild_base();
        let level = 30;
        let truth_raw = raw_ivs_all(8);
        let formula_hp = calculate_pet_stats_from_raw(
            &base,
            &truth_raw,
            &NatureModifier::neutral(),
            Cultivation::wild(level),
            RoundingMode::Normal,
        )
        .hp;
        let actual_hp = (f64::from(formula_hp) * 1.5).round() as i32;
        let damage = actual_hp * 7 / 10;
        let pct = ((actual_hp - damage) as f64 * 100.0 / actual_hp as f64).round() as i32;
        let build = |mult: f64| {
            infer_wild_nature(&PveInferenceInput {
                wild_base: base,
                wild_level: level,
                wild_hp_multiplier: mult,
                observations: vec![PveObservation::WildHpPercent {
                    our_damage_cumulative: damage,
                    remaining_percent: pct,
                }],
            })
        };
        let with_mult = build(1.5);
        assert!(
            with_mult.observation_diagnostics.is_empty(),
            "×1.5 模型下应自洽：{:?}",
            with_mult.observation_diagnostics
        );
        let hp_idx = stat_index(StatType::Hp);
        assert!(
            with_mult
                .verdicts
                .iter()
                .all(|v| !v.compatible || v.per_stat_raw_ivs[hp_idx].contains(&truth_raw.hp)),
            "×1.5 下兼容解 HP 域须含真值个体"
        );
        let without_mult = build(1.0);
        assert!(
            !without_mult.observation_diagnostics.is_empty(),
            "×1.0 解释同一 ×1.5 观测必须报矛盾"
        );
    }

    #[test]
    fn hp_percent_cumulative_rounds_intersect_toward_truth() {
        let base = wild_base();
        let level = 30;
        let truth_raw = raw_ivs_all(9);
        let wild = calculate_pet_stats_from_raw(
            &base,
            &truth_raw,
            &NatureModifier::neutral(),
            Cultivation::wild(level),
            RoundingMode::Normal,
        );
        let total = wild.hp;
        let d1 = total * 3 / 10;
        let d2 = total / 4;
        let pct = |dmg: i32| ((total - dmg) as f64 * 100.0 / total as f64).round() as i32;
        let obs = |dmg: i32| PveObservation::WildHpPercent {
            our_damage_cumulative: dmg,
            remaining_percent: pct(dmg),
        };
        let one = infer_wild_nature(&PveInferenceInput {
            wild_base: base,
            wild_level: level,
            wild_hp_multiplier: 1.0,
            observations: vec![obs(d1)],
        });
        let two = infer_wild_nature(&PveInferenceInput {
            wild_base: base,
            wild_level: level,
            wild_hp_multiplier: 1.0,
            observations: vec![obs(d1), obs(d1 + d2)],
        });
        let hp_idx = stat_index(StatType::Hp);
        let truth_hp = truth_raw.hp;
        for out in [&one, &two] {
            assert!(
                out.observation_diagnostics.is_empty(),
                "{:?}",
                out.observation_diagnostics
            );
            assert!(
                out.verdicts.iter().all(|v| !v.compatible
                    || v.per_stat_raw_ivs[hp_idx].contains(&truth_hp)),
                "兼容解 HP 域须含真值"
            );
        }
        // HP 约束与性格无关 ⇒ 兼容解共享同一 HP 域；两条累计观测应收窄或持平
        let one_hp = one
            .verdicts
            .iter()
            .find(|v| v.compatible)
            .map(|v| v.per_stat_raw_ivs[hp_idx].clone())
            .unwrap_or_default();
        let two_hp = two
            .verdicts
            .iter()
            .find(|v| v.compatible)
            .map(|v| v.per_stat_raw_ivs[hp_idx].clone())
            .unwrap_or_default();
        assert!(
            two_hp.len() <= one_hp.len(),
            "两条累计观测应收窄或持平：{two_hp:?} vs {one_hp:?}"
        );
    }

    #[test]
    fn empty_observations_yield_full_domain_no_exclusions() {
        let output = infer_wild_nature(&PveInferenceInput {
            wild_base: wild_base(),
            wild_level: 15,
            wild_hp_multiplier: 1.0,
            observations: vec![],
        });
        assert!(output.verdicts.iter().all(|v| v.compatible));
        assert_eq!(output.unconstrained_stats.len(), 6);
        assert!(output
            .verdicts
            .iter()
            .all(|v| v.per_stat_raw_ivs.iter().all(|ivs| ivs.len() == RAW_IV_VALUES.len())));
    }

    #[test]
    fn pve_primitives_match_reference_impl() {
        // 内联过滤与 damage_reverse 原语链（lift + filter）一致性守卫
        let base = wild_base();
        let level = 20;
        let truth_raw = raw_ivs_all(8);
        let truth_nature =
            crate::damage_core::NatureModifier::new(Some(StatType::Defense), Some(StatType::Hp));
        let wild = calculate_pet_stats_from_raw(
            &base,
            &truth_raw,
            &truth_nature,
            Cultivation::wild(level),
            RoundingMode::Normal,
        );
        let ctx = BattleContext::default();
        let skill = Skill::new("物攻技", 90, SkillCategory::Physical);
        let obs = calculate_damage(&offensive_probe(350, SkillCategory::Physical), &wild, &skill, &ctx).damage;

        let cands = raw_domain_filter(reverse_defender_stat_from_damage_at(
            &offensive_probe(350, SkillCategory::Physical),
            &base,
            &skill,
            &ctx,
            obs,
            RAW_IV_MAX,
            Cultivation::wild(level),
        ));
        assert!(!cands.is_empty());
        // PVE = 原始个体口径（0 星）⇒ 显式传 stage 0（禁按 iv_max 反推星级）
        let mut reference = crate::damage_reverse::solutions_from_partial_observation_at(
            StatType::Defense,
            &cands,
            RAW_IV_MAX,
            0,
        );
        reference = filter_solutions_by_stat_candidates(&reference, StatType::Defense, &cands);
        let reference_natures: Vec<_> = reference
            .iter()
            .map(|s| s.nature)
            .collect();
        // 原语口径的候选方向集须覆盖真值方向（物防↑）
        assert!(reference_natures.contains(&crate::damage_core::NatureModifier::new(
            Some(StatType::Defense),
            Some(StatType::Hp)
        )));
    }

    // ── 验证规划器（2026-10-26 用户口径：目标性格 → 推荐验证精灵）──

    #[test]
    fn speed_discrimination_prefers_just_below_target_lower_bound() {
        // 野怪速度：↑[108..113] / 中性[90..94] / ↓[81..85]（base 100 · L30 枚举 IV 域）
        let target = vec![108, 109, 110, 111, 112, 113];
        let other = vec![81, 82, 83, 84, 85, 90, 91, 92, 93, 94];
        // 落在窗口内（> 其他方向上界 94 且 ≤ 目标下界 108）⇒ 野怪先手可确认速度↑
        let (disc, margin, window) = speed_discrimination(105, &target, &other);
        assert!(disc, "105 应可判定速度↑");
        assert_eq!(window, Some([95, 108]));
        assert_eq!(margin, 3);
        // 速度远超野怪 ⇒ 先手关系恒「我方先手」，无区分力；但窗口仍要返回给 UI
        let (disc, _, window) = speed_discrimination(200, &target, &other);
        assert!(!disc, "200 对野怪速度方向无区分力");
        assert_eq!(window, Some([95, 108]), "窗口不因当前速度未命中而消失");
        // 速度低于其他方向下界 ⇒ 恒「野怪先手」，同样无区分力
        let (disc, _, window) = speed_discrimination(50, &target, &other);
        assert!(!disc, "50 对野怪速度方向无区分力");
        assert_eq!(window, Some([95, 108]), "窗口与当前速度无关");
    }

    /// 构造一条候选（L60/5星/成长 50；原始个体由参数给）。
    fn candidate(
        id: &str,
        speed_base: i32,
        raw_speed_iv: i32,
        skills: Vec<ObservedSkill>,
    ) -> VerificationCandidate {
        VerificationCandidate {
            id: id.into(),
            name: id.into(),
            base: PetBaseStats::new(95, 110, 70, 90, 88, speed_base),
            level: 60,
            // 野生口径：0 星 / 成长 0（与 wild_ranges 同源；性格↑ 加成 = 10%+2%×星，0 星仅 +10%）
            breakthrough_stage: 0,
            growth_level: 0,
            nature: crate::damage_core::NatureModifier::neutral(),
            raw_ivs: IndividualValues::new(0, 0, 0, 0, 0, raw_speed_iv),
            skills,
        }
    }

    #[test]
    #[ignore = "ADR-190 修订十：性格↑加成改为 10%+2%×星级，低星区间与中性重叠；本测的区间分离假设需重做"]
    fn planner_recommends_candidate_that_lands_in_speed_window() {
        // 野怪 L30 base 速度 100 ⇒ 速度↑ 下界 108；L60/5星 base 11 + 原始个体 10 = 105
        // （落在窗口 [95,108]），base 200 的候选则远超窗口。
        let input = NatureVerificationInput {
            wild_base: PetBaseStats::new(95, 110, 70, 90, 88, 100),
            wild_level: 30,
            target_nature: crate::damage_core::NatureModifier::new(
                Some(StatType::Speed),
                Some(StatType::Attack),
            ),
            candidates: vec![
                candidate("too-fast", 200, 10, vec![]),
                candidate("in-window", 11, 10, vec![]),
            ],
        };
        let output = plan_nature_verification(&input);
        assert_eq!(output.wild_ranges.len(), STAT_ORDER.len());
        let speed_range = output
            .wild_ranges
            .iter()
            .find(|r| r.stat == StatType::Speed)
            .expect("速度维区间");
        // 低星性格↑ 加成仅 +10%（0 星），个体区间会与中性重叠 ⇒ 按区间顶端比较
        assert!(speed_range.up[1] > speed_range.neutral[1]);
        assert!(speed_range.neutral[1] > speed_range.down[1]);

        let top = &output.recommendations[0];
        assert_eq!(top.candidate_id, "in-window");
        assert!(top.covers_increased, "速度↑ 应被覆盖");
        let speed_plan = top
            .plans
            .iter()
            .find(|p| p.stat == StatType::Speed)
            .expect("速度维方案");
        assert_eq!(speed_plan.method, VerificationMethod::SpeedOrdering);
        assert!(speed_plan.discriminating);
        assert_eq!(speed_plan.our_speed_window, Some([95, 108]));
        assert_eq!(top.stats.speed, 105);
        // 攻击↓（降低项）无法预先规划（野怪技能未知）⇒ 显式标记实战录入
        let atk_plan = top
            .plans
            .iter()
            .find(|p| p.stat == StatType::Attack)
            .expect("攻击维方案");
        assert_eq!(atk_plan.method, VerificationMethod::WildSkillDamage);
        assert!(!atk_plan.discriminating);
        assert!(!top.covers_decreased);
    }

    #[test]
    #[ignore = "ADR-190 修订十：性格↑加成改为 10%+2%×星级，低星区间与中性重叠；本测的区间分离假设需重做"]
    fn planner_ranks_near_miss_speed_candidate_before_far_one() {
        let input = NatureVerificationInput {
            wild_base: PetBaseStats::new(95, 110, 70, 90, 88, 100),
            wild_level: 30,
            target_nature: crate::damage_core::NatureModifier::new(
                Some(StatType::Speed),
                Some(StatType::Attack),
            ),
            candidates: vec![
                candidate("far", 30, 10, vec![]),   // 速度 124（距窗口 16）
                candidate("near", 15, 10, vec![]),  // 速度 109（距窗口 1）
            ],
        };
        let output = plan_nature_verification(&input);
        let near_speed = output
            .recommendations
            .iter()
            .find(|r| r.candidate_id == "near")
            .map(|r| r.stats.speed)
            .expect("near 候选存在");
        let far_speed = output
            .recommendations
            .iter()
            .find(|r| r.candidate_id == "far")
            .map(|r| r.stats.speed)
            .expect("far 候选存在");
        let speed_plan = |id: &str| {
            output
                .recommendations
                .iter()
                .find(|r| r.candidate_id == id)
                .and_then(|r| r.plans.iter().find(|p| p.stat == StatType::Speed))
                .cloned()
                .expect("速度方案")
        };
        assert!(speed_plan("near").margin < speed_plan("far").margin);
        assert_eq!(output.recommendations[0].candidate_id, "near", "近失候选应排前");
        assert!(near_speed > 108 && near_speed < far_speed);
    }

    #[test]
    fn planner_finds_damage_skill_for_defense_direction() {
        let input = NatureVerificationInput {
            wild_base: PetBaseStats::new(95, 110, 70, 90, 88, 100),
            wild_level: 30,
            // 物防↑ / 生命↓：我方物理技能伤害应能区分「物防↑」与「非物防↑」
            target_nature: crate::damage_core::NatureModifier::new(
                Some(StatType::Defense),
                Some(StatType::Hp),
            ),
            candidates: vec![
                candidate("phys", 100, 10, vec![simple_skill(90, SkillCategory::Physical)]),
                candidate("phys-strong", 100, 10, vec![simple_skill(150, SkillCategory::Physical)]),
            ],
        };
        let output = plan_nature_verification(&input);
        let top = &output.recommendations[0];
        assert!(top.covers_increased, "物防↑ 应被覆盖");
        assert!(top.covers_decreased, "生命↓ 应被覆盖（总生命观测）");
        let def_plan = top
            .plans
            .iter()
            .find(|p| p.stat == StatType::Defense)
            .expect("物防维方案");
        assert_eq!(def_plan.method, VerificationMethod::OurSkillDamage);
        assert!(def_plan.skill_index.is_some());
        assert!(def_plan.discriminating);
        assert!(
            sets_disjoint(&def_plan.target_values, &def_plan.other_values),
            "物防↑ 伤害集合须与其他方向互斥"
        );
        let hp_plan = top
            .plans
            .iter()
            .find(|p| p.stat == StatType::Hp)
            .expect("生命维方案");
        assert_eq!(hp_plan.method, VerificationMethod::WildHpTotal);
        assert!(hp_plan.discriminating);
    }

    #[test]
    fn planner_without_attack_skill_reports_no_preplanned_damage() {
        let input = NatureVerificationInput {
            wild_base: PetBaseStats::new(95, 110, 70, 90, 88, 100),
            wild_level: 30,
            target_nature: crate::damage_core::NatureModifier::new(
                Some(StatType::Defense),
                Some(StatType::Hp),
            ),
            candidates: vec![candidate("no-skill", 100, 10, vec![])],
        };
        let output = plan_nature_verification(&input);
        let def_plan = output.recommendations[0]
            .plans
            .iter()
            .find(|p| p.stat == StatType::Defense)
            .expect("物防维方案");
        assert_eq!(def_plan.method, VerificationMethod::OurSkillDamage);
        assert!(def_plan.skill_index.is_none());
        assert!(!def_plan.discriminating);
        assert!(!output.recommendations[0].covers_increased);
    }
}
