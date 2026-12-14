//! 伤害区间校验四态（ADR-478 I3 / D4）：观测伤害 vs 候选/区间伤害包络。
//!
//! 输入 = 一次伤害观测 + 攻/守两侧**伤害相关属性**的取值域 + 技能与上下文。
//! 用引擎 [`calculate_damage`] 在**有界组合**上枚举求 `[dmg_min, dmg_max]`，按 D4 输出四态：
//! [`DamageIntervalState::InRange`] / `OutOfRange` / `UnverifiedWide` / `UnverifiedNonMonotonic`。
//!
//! 口径（逐条对应 ADR-478 D4/D5）：
//! - **确定性**（V5）：无随机、无采样；候选值升序去重后全枚举，同输入逐字节一致；
//! - **有界**（V6）：攻×守组合数超过 [`DamageCheckLimits::max_combinations`] ⇒ 直接
//!   `UnverifiedWide`（不部分枚举、不采样）；预测伤害区间宽度超过
//!   [`DamageCheckLimits::max_damage_width`] 且观测落在区间内 ⇒ `UnverifiedWide`；
//! - **空候选显式 Unknown**（D5）：`Candidates([])` ⇒ `Err(EmptyCandidates)`，不猜不扩域；
//! - **非单调显式不判**（D4）：枚举发现伤害对攻（升序）或守（升序）非单调 ⇒
//!   `UnverifiedNonMonotonic`（即使观测落在 min/max 内也不判）；
//! - **OutOfRange 不等于引擎 bug**：可能为输入缺口 / 上下文缺乘区 / 未知维未覆盖；调用方
//!   必须附输入核对与可比闸状态（V4），本模块不下 bug 结论；
//! - 不写任何回放字段/训练标签（L1-020 权级零）。
//!
//! 合规：L1-016（正向公式单源 = `calculate_damage`，不另写公式）、L1-018、L1-019、L1-020。

use crate::damage_core::{
    calculate_damage, BattleContext, PetStats, Skill, SkillCategory, StatType,
};
use crate::stat_interval::StatRange;

/// 单侧伤害相关属性的取值域（D4 候选来源优先级：1 精确点值 > 2 候选集 > 3 逐维区间）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SideStatDomain {
    /// 精确面板点值（己方面板 / 自生成局）⇒ 退化为精确校验。
    Point(i32),
    /// 候选有效属性值集合（信念候选 / 逐观测反解映射而来）；空集 ⇒ `Err(EmptyCandidates)`。
    Candidates(Vec<i32>),
    /// 逐维区间 `[min,max]`（保守外包；`joint_consistent=false`）。
    Range(StatRange),
}

impl SideStatDomain {
    /// 逐维区间构造。
    pub fn range(min: i32, max: i32) -> Self {
        SideStatDomain::Range(StatRange { min, max })
    }

    /// 候选集构造（内部会在校验时排序去重）。
    pub fn candidates<I: IntoIterator<Item = i32>>(iter: I) -> Self {
        SideStatDomain::Candidates(iter.into_iter().collect())
    }

    fn is_range(&self) -> bool {
        matches!(self, SideStatDomain::Range(_))
    }
}

/// 校验限额（ADR-478 §6#4 阈值/性能预算初值；当前为暂定值，报告后校准）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DamageCheckLimits {
    /// 攻×守组合枚举上限（超过直接 `UnverifiedWide`，不采样不部分枚举）。
    pub max_combinations: usize,
    /// 预测伤害区间宽度阈值（观测落在区间内且 `max-min > max_damage_width` ⇒ `UnverifiedWide`）。
    pub max_damage_width: i32,
}

impl DamageCheckLimits {
    /// 暂定默认（待语料分布标定；ADR-478 §6#4 仍 `[TODO]`）。
    pub const fn provisional() -> Self {
        Self {
            max_combinations: 4096,
            max_damage_width: 200,
        }
    }
}

impl Default for DamageCheckLimits {
    fn default() -> Self {
        Self::provisional()
    }
}

/// 四态判定（ADR-478 D4）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DamageIntervalState {
    /// 观测落在模型可达伤害区间内（**不等于机制正确**，只说明与隐藏输入一致）。
    InRange,
    /// 观测落在模型区间外（可能 = 输入缺口 / 上下文缺乘区 / 未知维未覆盖；不得单凭此判引擎 bug）。
    OutOfRange,
    /// 区间过宽 / 组合数超限，无判别力。
    UnverifiedWide,
    /// 伤害对候选/区间端点非单调，无法外包，显式不判。
    UnverifiedNonMonotonic,
}

impl DamageIntervalState {
    /// 稳定字符串（报告/日志用）。
    pub fn as_str(self) -> &'static str {
        match self {
            DamageIntervalState::InRange => "InRange",
            DamageIntervalState::OutOfRange => "OutOfRange",
            DamageIntervalState::UnverifiedWide => "UnverifiedWide",
            DamageIntervalState::UnverifiedNonMonotonic => "UnverifiedNonMonotonic",
        }
    }
}

/// 一次校验的确定性输出。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DamageIntervalCheck {
    pub state: DamageIntervalState,
    pub observed: i32,
    /// 枚举得到的模型伤害包络；`None` = 组合数超限未枚举（此时 `state=UnverifiedWide`）。
    pub model_range: Option<StatRange>,
    /// 实际枚举的攻×守组合数（组合数超限未枚举时 = 0）。
    pub combinations: usize,
    /// 两侧均为点值/候选集 ⇒ true；任一侧是逐维区间（保守外包）⇒ false（D4）。
    pub joint_consistent: bool,
    /// 诊断说明（超限/TODO 阈值/非单调轴等；确定性顺序）。
    pub notes: Vec<String>,
}

/// 校验显式错误（D5：空候选/非法域不猜）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DamageCheckError {
    /// 候选集为空 ⇒ Unknown，不猜不扩域。
    EmptyCandidates,
    /// 取值域非法（非正属性 / `min > max`）。
    InvalidDomain,
    /// 观测伤害为负（无效观测）。
    InvalidObserved,
}

fn domain_size(domain: &SideStatDomain) -> Result<usize, DamageCheckError> {
    match domain {
        SideStatDomain::Point(value) => {
            if *value <= 0 {
                Err(DamageCheckError::InvalidDomain)
            } else {
                Ok(1)
            }
        }
        SideStatDomain::Candidates(values) => {
            if values.is_empty() {
                return Err(DamageCheckError::EmptyCandidates);
            }
            if values.iter().any(|v| *v <= 0) {
                return Err(DamageCheckError::InvalidDomain);
            }
            let mut sorted = values.clone();
            sorted.sort_unstable();
            sorted.dedup();
            Ok(sorted.len())
        }
        SideStatDomain::Range(range) => {
            if range.min <= 0 || range.min > range.max {
                Err(DamageCheckError::InvalidDomain)
            } else {
                Ok((i64::from(range.max) - i64::from(range.min) + 1) as usize)
            }
        }
    }
}

fn expand_domain(domain: &SideStatDomain) -> Vec<i32> {
    match domain {
        SideStatDomain::Point(value) => vec![*value],
        SideStatDomain::Candidates(values) => {
            let mut sorted = values.clone();
            sorted.sort_unstable();
            sorted.dedup();
            sorted
        }
        SideStatDomain::Range(range) => (range.min..=range.max).collect(),
    }
}

fn set_stat(stats: &mut PetStats, stat: StatType, value: i32) {
    match stat {
        StatType::Hp => stats.hp = value,
        StatType::Attack => stats.attack = value,
        StatType::MagicAttack => stats.magic_attack = value,
        StatType::Defense => stats.defense = value,
        StatType::MagicDefense => stats.magic_defense = value,
        StatType::Speed => stats.speed = value,
    }
}

/// 用引擎 [`calculate_damage`] 做伤害区间四态校验（ADR-478 I3 / D4 单一真源）。
///
/// `attacker_template` / `defender_template` 提供非伤害相关字段（hp/speed 等）以及被覆盖
/// 前的默认值；函数按技能类别覆盖攻方攻击维（物攻 / 魔攻）与守方防御维（物防 / 魔防）。
/// 两侧模板其余字段必须均为正数（引擎入参前置）。
#[allow(clippy::too_many_arguments)]
pub fn check_damage_interval(
    attacker_template: &PetStats,
    defender_template: &PetStats,
    skill: &Skill,
    context: &BattleContext,
    attack_domain: &SideStatDomain,
    defense_domain: &SideStatDomain,
    observed: i32,
    limits: DamageCheckLimits,
) -> Result<DamageIntervalCheck, DamageCheckError> {
    let (attack_stat, defense_stat) = match skill.category {
        SkillCategory::Physical => (StatType::Attack, StatType::Defense),
        SkillCategory::Magical => (StatType::MagicAttack, StatType::MagicDefense),
    };
    let mut attacker = *attacker_template;
    let mut defender = *defender_template;
    check_damage_interval_core(
        observed,
        attack_domain,
        defense_domain,
        limits,
        |attack_value, defense_value| {
            set_stat(&mut attacker, attack_stat, attack_value);
            set_stat(&mut defender, defense_stat, defense_value);
            calculate_damage(&attacker, &defender, skill, context).damage
        },
    )
}

/// 泛型核心（私有；生产只经 [`check_damage_interval`] 走引擎单源，单测经
/// `#[cfg(test)] check_damage_interval_with` 注入合成伤害函数验证四态/非单调）。
///
/// 步骤：
/// 1. 归一域（点值 / 候选去重排序 / 区间展开为整数集合）并做空集/非法域显式报错；
/// 2. 组合数超过上限 ⇒ `UnverifiedWide`（不枚举）；
/// 3. 全枚举并同时校验单调性：攻升序 ⇒ 伤害非减；守升序 ⇒ 伤害非增；
/// 4. 非单调 ⇒ `UnverifiedNonMonotonic`（显式不判）；
/// 5. 观测在区间外 ⇒ `OutOfRange`；区间内但宽度超阈值 ⇒ `UnverifiedWide`；否则 `InRange`。
fn check_damage_interval_core<F>(
    observed: i32,
    attack_domain: &SideStatDomain,
    defense_domain: &SideStatDomain,
    limits: DamageCheckLimits,
    mut damage_of: F,
) -> Result<DamageIntervalCheck, DamageCheckError>
where
    F: FnMut(i32, i32) -> i32,
{
    if observed < 0 {
        return Err(DamageCheckError::InvalidObserved);
    }
    let attack_count = domain_size(attack_domain)?;
    let defense_count = domain_size(defense_domain)?;
    let joint_consistent = !attack_domain.is_range() && !defense_domain.is_range();
    let combinations = attack_count.saturating_mul(defense_count);
    if combinations > limits.max_combinations {
        return Ok(DamageIntervalCheck {
            state: DamageIntervalState::UnverifiedWide,
            observed,
            model_range: None,
            combinations: 0,
            joint_consistent,
            notes: vec![format!(
                "combinations={combinations}>max_combinations={}",
                limits.max_combinations
            )],
        });
    }

    let attack_values = expand_domain(attack_domain);
    let defense_values = expand_domain(defense_domain);
    let mut damages: Vec<Vec<i32>> = Vec::with_capacity(attack_values.len());
    let mut min = i32::MAX;
    let mut max = i32::MIN;
    for &attack in &attack_values {
        let mut row = Vec::with_capacity(defense_values.len());
        for &defense in &defense_values {
            let damage = damage_of(attack, defense);
            min = min.min(damage);
            max = max.max(damage);
            row.push(damage);
        }
        damages.push(row);
    }

    // 单调性检查（D4）：攻升序非减、守升序非增；发现违例即显式不判（记录首个违例，确定性）。
    let mut violation: Option<String> = None;
    'attack_axis: for j in 0..defense_values.len() {
        for i in 1..attack_values.len() {
            if damages[i][j] < damages[i - 1][j] {
                violation = Some(format!(
                    "attack_non_monotonic:defense={} {}->{} damage {}->{}",
                    defense_values[j],
                    attack_values[i - 1],
                    attack_values[i],
                    damages[i - 1][j],
                    damages[i][j]
                ));
                break 'attack_axis;
            }
        }
    }
    if violation.is_none() {
        'defense_axis: for i in 0..attack_values.len() {
            for j in 1..defense_values.len() {
                if damages[i][j] > damages[i][j - 1] {
                    violation = Some(format!(
                        "defense_non_monotonic:attack={} {}->{} damage {}->{}",
                        attack_values[i],
                        defense_values[j - 1],
                        defense_values[j],
                        damages[i][j - 1],
                        damages[i][j]
                    ));
                    break 'defense_axis;
                }
            }
        }
    }
    let model_range = Some(StatRange { min, max });
    if let Some(note) = violation {
        return Ok(DamageIntervalCheck {
            state: DamageIntervalState::UnverifiedNonMonotonic,
            observed,
            model_range,
            combinations,
            joint_consistent,
            notes: vec![note],
        });
    }

    let width = max - min;
    let in_range = observed >= min && observed <= max;
    let mut notes = Vec::new();
    let state = if !in_range {
        DamageIntervalState::OutOfRange
    } else if width > limits.max_damage_width {
        notes.push(format!(
            "damage_width={width}>max_damage_width={}",
            limits.max_damage_width
        ));
        DamageIntervalState::UnverifiedWide
    } else {
        DamageIntervalState::InRange
    };
    Ok(DamageIntervalCheck {
        state,
        observed,
        model_range,
        combinations,
        joint_consistent,
        notes,
    })
}

/// 单测专用注入入口（`cfg(test)`；生产不编译、不可绕过引擎单源）。
#[cfg(test)]
fn check_damage_interval_with<F>(
    observed: i32,
    attack_domain: &SideStatDomain,
    defense_domain: &SideStatDomain,
    limits: DamageCheckLimits,
    damage_of: F,
) -> Result<DamageIntervalCheck, DamageCheckError>
where
    F: FnMut(i32, i32) -> i32,
{
    check_damage_interval_core(observed, attack_domain, defense_domain, limits, damage_of)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cultivation::Cultivation;
    use crate::damage_core::{
        calculate_pet_stats_at, IndividualValues, NatureModifier, PetBaseStats, RoundingMode,
    };
    use crate::stat_interval::{stat_interval, CultivationSpec, KnownStats, STAT_ORDER};

    fn attacker_pet(value: i32) -> PetStats {
        PetStats::new(1000, value, value, 100, 100, 100)
    }

    fn defender_pet(value: i32) -> PetStats {
        PetStats::new(1000, 100, 100, value, value, 100)
    }

    fn context() -> BattleContext {
        BattleContext::new(60, 0, 0.0, 0.0, 1.25, 1.0, 1.0, 1.0, RoundingMode::Normal)
    }

    fn limitless() -> DamageCheckLimits {
        DamageCheckLimits {
            max_combinations: 1_000_000,
            max_damage_width: i32::MAX,
        }
    }

    #[test]
    fn point_domains_match_engine_exact_and_out_of_range() {
        let skill = Skill::new("probe", 80, SkillCategory::Physical);
        let ctx = context();
        let expected = calculate_damage(&attacker_pet(246), &defender_pet(152), &skill, &ctx).damage;
        let ok = check_damage_interval(
            &attacker_pet(246),
            &defender_pet(152),
            &skill,
            &ctx,
            &SideStatDomain::Point(246),
            &SideStatDomain::Point(152),
            expected,
            DamageCheckLimits::provisional(),
        )
        .unwrap();
        assert_eq!(ok.state, DamageIntervalState::InRange);
        assert_eq!(ok.model_range, Some(StatRange { min: expected, max: expected }));
        assert_eq!(ok.combinations, 1);
        assert!(ok.joint_consistent);
        assert!(ok.notes.is_empty());

        let miss = check_damage_interval(
            &attacker_pet(246),
            &defender_pet(152),
            &skill,
            &ctx,
            &SideStatDomain::Point(246),
            &SideStatDomain::Point(152),
            expected + 1,
            DamageCheckLimits::provisional(),
        )
        .unwrap();
        assert_eq!(miss.state, DamageIntervalState::OutOfRange);
        assert_eq!(miss.model_range, Some(StatRange { min: expected, max: expected }));
    }

    #[test]
    fn magical_skill_selects_magic_stats() {
        let skill = Skill::new("probe", 80, SkillCategory::Magical);
        let ctx = context();
        // 模板里物攻/物防故意给极端值，确认选的是魔攻/魔防维。
        let att = PetStats::new(1000, 999, 180, 100, 100, 100);
        let def = PetStats::new(1000, 100, 100, 999, 240, 100);
        let expected = calculate_damage(&att, &def, &skill, &ctx).damage;
        let out = check_damage_interval(
            &att,
            &def,
            &skill,
            &ctx,
            &SideStatDomain::Point(180),
            &SideStatDomain::Point(240),
            expected,
            DamageCheckLimits::provisional(),
        )
        .unwrap();
        assert_eq!(out.state, DamageIntervalState::InRange);
    }

    #[test]
    fn candidates_are_sorted_dedup_and_range_marks_joint_consistency() {
        let skill = Skill::new("probe", 80, SkillCategory::Physical);
        let ctx = context();
        let expected = calculate_damage(&attacker_pet(246), &defender_pet(152), &skill, &ctx).damage;
        let out = check_damage_interval(
            &attacker_pet(246),
            &defender_pet(152),
            &skill,
            &ctx,
            &SideStatDomain::candidates(vec![246, 246, 200, 246]),
            &SideStatDomain::Point(152),
            expected,
            DamageCheckLimits::provisional(),
        )
        .unwrap();
        assert_eq!(out.combinations, 2);
        assert!(out.joint_consistent);
        assert_ne!(out.state, DamageIntervalState::OutOfRange);

        let ranged = check_damage_interval(
            &attacker_pet(246),
            &defender_pet(152),
            &skill,
            &ctx,
            &SideStatDomain::range(240, 250),
            &SideStatDomain::Point(152),
            expected,
            DamageCheckLimits::provisional(),
        )
        .unwrap();
        assert!(!ranged.joint_consistent, "逐维区间是保守外包，D4 要求 joint_consistent=false");
        assert_eq!(ranged.combinations, 11);
    }

    #[test]
    fn empty_candidates_and_invalid_inputs_are_explicit_errors() {
        let skill = Skill::new("probe", 80, SkillCategory::Physical);
        let ctx = context();
        let err = check_damage_interval(
            &attacker_pet(246),
            &defender_pet(152),
            &skill,
            &ctx,
            &SideStatDomain::Candidates(Vec::new()),
            &SideStatDomain::Point(152),
            10,
            DamageCheckLimits::provisional(),
        )
        .unwrap_err();
        assert_eq!(err, DamageCheckError::EmptyCandidates);

        assert_eq!(
            check_damage_interval_with(
                -1,
                &SideStatDomain::Point(1),
                &SideStatDomain::Point(1),
                DamageCheckLimits::provisional(),
                |_, _| 1,
            )
            .unwrap_err(),
            DamageCheckError::InvalidObserved
        );
        assert_eq!(
            check_damage_interval_with(
                1,
                &SideStatDomain::range(5, 1),
                &SideStatDomain::Point(1),
                DamageCheckLimits::provisional(),
                |_, _| 1,
            )
            .unwrap_err(),
            DamageCheckError::InvalidDomain
        );
        assert_eq!(
            check_damage_interval_with(
                1,
                &SideStatDomain::Point(0),
                &SideStatDomain::Point(1),
                DamageCheckLimits::provisional(),
                |_, _| 1,
            )
            .unwrap_err(),
            DamageCheckError::InvalidDomain
        );
    }

    #[test]
    fn wide_when_combinations_exceed_cap_without_enumerating() {
        let calls = std::cell::Cell::new(0);
        let out = check_damage_interval_with(
            10,
            &SideStatDomain::range(1, 500),
            &SideStatDomain::range(1, 500),
            DamageCheckLimits {
                max_combinations: 4096,
                max_damage_width: 200,
            },
            |_, _| {
                calls.set(calls.get() + 1);
                10
            },
        )
        .unwrap();
        assert_eq!(out.state, DamageIntervalState::UnverifiedWide);
        assert_eq!(out.model_range, None);
        assert_eq!(out.combinations, 0);
        assert_eq!(calls.get(), 0, "超限不得部分枚举/采样");
        assert!(out.notes.iter().any(|n| n.contains("combinations=250000")));
    }

    #[test]
    fn wide_when_damage_width_exceeds_threshold_but_out_of_range_still_reported() {
        let wide = check_damage_interval_with(
            20,
            &SideStatDomain::candidates(vec![1, 2, 3]),
            &SideStatDomain::Point(1),
            DamageCheckLimits {
                max_combinations: 100,
                max_damage_width: 5,
            },
            |a, _| a * 10,
        )
        .unwrap();
        // damages = [10, 20, 30], width 20 > 5, observed 20 inside ⇒ UnverifiedWide
        assert_eq!(wide.state, DamageIntervalState::UnverifiedWide);
        assert_eq!(wide.model_range, Some(StatRange { min: 10, max: 30 }));
        assert!(wide.notes.iter().any(|n| n.contains("damage_width=20")));

        let outside = check_damage_interval_with(
            99,
            &SideStatDomain::candidates(vec![1, 2, 3]),
            &SideStatDomain::Point(1),
            DamageCheckLimits {
                max_combinations: 100,
                max_damage_width: 5,
            },
            |a, _| a * 10,
        )
        .unwrap();
        assert_eq!(outside.state, DamageIntervalState::OutOfRange);
    }

    #[test]
    fn non_monotonic_is_explicitly_unverified() {
        let attack_non_monotonic = check_damage_interval_with(
            100,
            &SideStatDomain::candidates(vec![1, 2, 3]),
            &SideStatDomain::Point(1),
            DamageCheckLimits::provisional(),
            |a, _| if a == 2 { 100 } else { 10 },
        )
        .unwrap();
        assert_eq!(
            attack_non_monotonic.state,
            DamageIntervalState::UnverifiedNonMonotonic
        );
        assert!(attack_non_monotonic
            .notes
            .iter()
            .any(|n| n.contains("attack_non_monotonic")));

        let defense_non_monotonic = check_damage_interval_with(
            10,
            &SideStatDomain::Point(1),
            &SideStatDomain::candidates(vec![1, 2, 3]),
            DamageCheckLimits::provisional(),
            |_, d| if d == 2 { 999 } else { 10 },
        )
        .unwrap();
        assert_eq!(
            defense_non_monotonic.state,
            DamageIntervalState::UnverifiedNonMonotonic
        );
        assert!(defense_non_monotonic
            .notes
            .iter()
            .any(|n| n.contains("defense_non_monotonic")));
    }

    #[test]
    fn determinism_same_input_same_output() {
        let skill = Skill::new("probe", 120, SkillCategory::Physical);
        let ctx = context();
        let first = check_damage_interval(
            &attacker_pet(200),
            &defender_pet(150),
            &skill,
            &ctx,
            &SideStatDomain::candidates(vec![190, 210, 200, 200]),
            &SideStatDomain::candidates(vec![150, 140]),
            77,
            DamageCheckLimits::provisional(),
        )
        .unwrap();
        let second = check_damage_interval(
            &attacker_pet(200),
            &defender_pet(150),
            &skill,
            &ctx,
            &SideStatDomain::candidates(vec![200, 190, 210]),
            &SideStatDomain::candidates(vec![140, 150]),
            77,
            DamageCheckLimits::provisional(),
        )
        .unwrap();
        assert_eq!(first, second, "同输入（顺序无关归一）必须逐字段一致");
    }

    /// 确定性 LCG（测试用；不引入外部依赖）。
    struct Lcg(u64);
    impl Lcg {
        fn next(&mut self) -> u64 {
            self.0 = self
                .0
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            self.0 >> 33
        }
    }

    fn synth_ivs(rng: &mut Lcg, stage: i32) -> IndividualValues {
        // 原始个体合法档 {0,7,8,9,10}，最多 3 维非零（合法联合态）；按该星级换算公式个体。
        let mut raw = [0i32; 6];
        let mut chosen = [false; 6];
        let mut remaining = 1 + (rng.next() as usize) % 3; // 1..=3 维非零
        while remaining > 0 {
            let idx = (rng.next() as usize) % 6;
            if !chosen[idx] {
                chosen[idx] = true;
                raw[idx] = crate::cultivation::RAW_IV_VALUES
                    [1 + (rng.next() as usize) % 4];
                remaining -= 1;
            }
        }
        let eff = |v: i32| crate::cultivation::effective_iv(v, stage);
        IndividualValues::new(
            eff(raw[0]),
            eff(raw[1]),
            eff(raw[2]),
            eff(raw[3]),
            eff(raw[4]),
            eff(raw[5]),
        )
    }

    fn synth_nature(rng: &mut Lcg) -> NatureModifier {
        let all = crate::stat_reverse::all_natures();
        all[(rng.next() as usize) % all.len()]
    }

    /// 合法培养三维随机（等级 1..=60；星级 0..=10；成长 ≥ 10×min(星,5) 且 ≤50）。
    fn synth_cultivation(rng: &mut Lcg) -> Cultivation {
        let level = 1 + (rng.next() as i32) % 60;
        let stage = (rng.next() as i32) % 11;
        let min_growth = 10 * stage.min(5);
        let growth = min_growth + (rng.next() as i32) % (50 - min_growth + 1);
        Cultivation::with_growth_level(level, stage, growth)
    }

    /// ADR-478 V2：合成局（N≥200 伤害事件，隐藏培养三维 + IV + 性格；全维未知）——
    /// ①面板区间 100% 覆盖真值；②真实伤害 100% 落在伤害区间内（无 OutOfRange/非单调）。
    /// 每次事件隐藏一侧面板（交替攻/守）；两侧覆盖合计 200 事件。
    #[test]
    fn v2_synthetic_200_events_cover_truth() {
        let base_a = PetBaseStats::new(114, 84, 79, 111, 87, 80);
        let base_d = PetBaseStats::new(95, 110, 105, 90, 92, 100);
        // 全维未知（培养三维 + IV + 性格）→ 面板合法区间（与具体真值无关，预先算一次）。
        let interval_a = stat_interval(
            base_a,
            KnownStats {
                cultivation: CultivationSpec::all_unknown(),
                ivs: None,
                nature: None,
            },
        );
        let interval_d = stat_interval(
            base_d,
            KnownStats {
                cultivation: CultivationSpec::all_unknown(),
                ivs: None,
                nature: None,
            },
        );
        assert!(!interval_a.joint_consistent && !interval_d.joint_consistent);
        let mut rng = Lcg(0x5EED_2026_1215);
        let mut events = 0usize;
        let mut widths: Vec<i32> = Vec::new();
        while events < 200 {
            let cult_a = synth_cultivation(&mut rng);
            let cult_d = synth_cultivation(&mut rng);
            let ivs_a = synth_ivs(&mut rng, cult_a.breakthrough_stage);
            let nature_a = synth_nature(&mut rng);
            let ivs_d = synth_ivs(&mut rng, cult_d.breakthrough_stage);
            let nature_d = synth_nature(&mut rng);
            let truth_a = calculate_pet_stats_at(
                &base_a,
                &ivs_a,
                &nature_a,
                cult_a,
                RoundingMode::Normal,
            );
            let truth_d = calculate_pet_stats_at(
                &base_d,
                &ivs_d,
                &nature_d,
                cult_d,
                RoundingMode::Normal,
            );
            // ① 面板区间覆盖真值（六维）。
            for stat in STAT_ORDER {
                let (ta, td) = (stat_value_of(&truth_a, stat), stat_value_of(&truth_d, stat));
                let (ra, rd) = (interval_a.get(stat), interval_d.get(stat));
                assert!(
                    ra.min <= ta && ta <= ra.max,
                    "event {events} {stat:?} attacker {ra:?} truth={ta} cult={cult_a:?}"
                );
                assert!(
                    rd.min <= td && td <= rd.max,
                    "event {events} {stat:?} defender {rd:?} truth={td} cult={cult_d:?}"
                );
            }
            let physical = events % 2 == 0;
            let category = if physical {
                SkillCategory::Physical
            } else {
                SkillCategory::Magical
            };
            let (attack_stat, defense_stat) = if physical {
                (StatType::Attack, StatType::Defense)
            } else {
                (StatType::MagicAttack, StatType::MagicDefense)
            };
            let skill = Skill::new("synth", 40 + (events as i32 % 5) * 20, category);
            let ctx = BattleContext::new(
                60,
                0,
                0.0,
                0.0,
                if events % 3 == 0 { 1.25 } else { 1.0 },
                1.0,
                1.0,
                1.0,
                RoundingMode::Normal,
            );
            let observed = calculate_damage(&truth_a, &truth_d, &skill, &ctx).damage;
            // 交替隐藏一侧面板（全维未知区间；另一侧精确点值）——组合数 ~单侧宽，200 事件两侧都覆盖。
            let (attack_domain, defense_domain) = if events % 2 == 0 {
                (
                    SideStatDomain::Range(interval_a.get(attack_stat)),
                    SideStatDomain::Point(stat_value_of(&truth_d, defense_stat)),
                )
            } else {
                (
                    SideStatDomain::Point(stat_value_of(&truth_a, attack_stat)),
                    SideStatDomain::Range(interval_d.get(defense_stat)),
                )
            };
            let out = check_damage_interval(
                &truth_a,
                &truth_d,
                &skill,
                &ctx,
                &attack_domain,
                &defense_domain,
                observed,
                limitless(),
            )
            .unwrap();
            let range = out.model_range.expect("未超限必枚举出区间");
            assert!(
                range.min <= observed && observed <= range.max,
                "event {events} observed={observed} not in {range:?}"
            );
            assert_eq!(
                out.state,
                DamageIntervalState::InRange,
                "event {events} state={:?}",
                out.state
            );
            widths.push(range.width());
            events += 1;
        }
        assert_eq!(events, 200);
        widths.sort_unstable();
        let p10 = widths[widths.len() / 10];
        let median = widths[widths.len() / 2];
        let p90 = widths[(widths.len() * 9) / 10];
        let max = widths[widths.len() - 1];
        println!(
            "V2 synthetic 200 events: damage width p10={p10} median={median} p90={p90} max={max} \
             (panel interval widths attacker={:?} defender={:?})",
            interval_a.widths(),
            interval_d.widths()
        );
        assert!(median > 0 && max > 0, "宽度分布合理性");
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
}
