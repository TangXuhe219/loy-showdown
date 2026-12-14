//! 面板六维区间（ADR-478 I0/I2）：未知个体/性格下的**合法区间** + 反解观测收窄。
//!
//! ## 口径
//! - 公式唯一真源 = [`crate::calculate_pet_stats_at`]（不另写 HP/非 HP/性格/觉醒公式）。
//! - 本批（I0/I2）要求**培养三维已知**（`Cultivation` = level/stage/growth）；未知培养的
//!   枚举属 I1，未实现前调用方必须提供已知培养（`[TODO]`，不猜）。
//! - 未知维只枚举**游戏合法域**：个体用 [`crate::cultivation::effective_iv_domain`]
//!   （离散档位，不是连续 0..=iv_max）；性格用「中性 + 6×5 增减对」全集（中性是否合法
//!   待确认，保守先收）。
//! - 输出逐维 `[min,max]` + `assumptions` + `joint_consistent`；**禁止**把中点/单点当面板值。
//! - **任一维未知 ⇒ `joint_consistent=false`**：性格增/减跨维耦合，且个体有
//!   「单只最多 3 维非零」规则（`stat_reverse` 已按用户口径落地）⇒ 逐维极值不可联合达成，
//!   逐维区间只是保守外包。
//! - **I2 收窄**（[`narrow_stat_interval_by_effective_range`] /
//!   [`narrow_stat_interval_by_candidates`]）：把伤害反解的有效属性区间 / `StatCandidate`
//!   候选集 hull 与面板区间求交，只收窄不扩域；空候选 / 空交集显式报错（D5：不猜）。
//!   收窄不改变 `joint_consistent`（单维收窄不创造联合可达性）。
//!
//! ## 与 `damage_reverse::stat_interval_from_damage` 的区别
//! 本模块 = 「已知 base + 已知/未知 IV/性格 → 面板区间」；后者 = 「伤害观测 → 反解区间」。
//! 两者都叫 interval 但方向相反，消费方勿混用；I2 的收窄函数把两者接起来（本模块消费后者口径）。
//!
//! 合规：L1-018（公式只来自引擎）、L1-019（区间/未知维显式、不猜）。

use crate::cultivation::{effective_iv_domain, Cultivation};
use crate::damage_core::{
    calculate_pet_stats_at, IndividualValues, NatureModifier, PetBaseStats, PetStats,
    RoundingMode, StatType,
};
use crate::stat_reverse::{all_natures, stat_candidate_hull, StatCandidate};

/// 六维固定顺序（与 [`PetStats`] 字段序一致）。
///
/// 单一真相源在 [`crate::stat_reverse::STAT_ORDER`]，此处重导出保持模块路径兼容。
pub use crate::stat_reverse::STAT_ORDER;

/// 单维区间。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StatRange {
    pub min: i32,
    pub max: i32,
}

impl StatRange {
    pub fn point(value: i32) -> Self {
        Self {
            min: value,
            max: value,
        }
    }

    pub fn width(&self) -> i32 {
        self.max - self.min
    }
}

/// 区间收窄失败（ADR-478 D5：空候选 / 空交集一律显式报错，不猜不扩域）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IntervalNarrowError {
    /// 候选集为空（反解无解 / 观测与公式空间矛盾）⇒ Unknown。
    EmptyCandidates,
    /// 约束区间非法或与当前区间交集为空 ⇒ 不猜。
    EmptyIntersection,
}

/// 已确证的输入（未确证的维走合法域枚举）。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct KnownStats {
    /// 培养三维（本批必填；未知培养枚举属 I1）。
    pub cultivation: Cultivation,
    /// 公式个体（`effective_iv` 口径，不是原始 0/7..10）；`None` = 未知。
    pub ivs: Option<IndividualValues>,
    /// 性格；`None` = 未知（枚举中性 + 6×5 增减对）。
    pub nature: Option<NatureModifier>,
}

/// 逐维区间 + 假设登记。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StatInterval {
    /// 顺序 = [`STAT_ORDER`]（HP / 物攻 / 魔攻 / 物防 / 魔防 / 速度）。
    pub per_stat: [StatRange; 6],
    /// 未知维/枚举域，逐条显式（L1-019）。
    pub assumptions: Vec<String>,
    /// `false` = 逐维区间是保守外包（性格未知，增/减跨维不可同时满足）。
    pub joint_consistent: bool,
}

impl StatInterval {
    pub fn get(&self, stat: StatType) -> StatRange {
        self.per_stat[stat_index(stat)]
    }

    pub fn widths(&self) -> [i32; 6] {
        let mut out = [0; 6];
        for (i, r) in self.per_stat.iter().enumerate() {
            out[i] = r.width();
        }
        out
    }

    /// 用单维约束区间收窄（ADR-478 I2）：与 `range` 求交，**只收窄不扩域**。
    ///
    /// - `label` 写入 `assumptions`（如 `effective_range` / `belief_candidates[n=3]`）；
    /// - 约束非法（`min > max` 或 `max < 1`）或交集为空 ⇒ `Err(EmptyIntersection)`；
    /// - `joint_consistent` 保持不变（单维收窄不创造联合可达性）。
    pub fn narrow_by_range(
        &self,
        stat: StatType,
        range: StatRange,
        label: &str,
    ) -> Result<StatInterval, IntervalNarrowError> {
        let idx = stat_index(stat);
        if range.min > range.max || range.max < 1 {
            return Err(IntervalNarrowError::EmptyIntersection);
        }
        let current = self.per_stat[idx];
        let min = current.min.max(range.min);
        let max = current.max.min(range.max);
        if min > max {
            return Err(IntervalNarrowError::EmptyIntersection);
        }
        let mut out = self.clone();
        out.per_stat[idx] = StatRange { min, max };
        out.assumptions
            .push(format!("narrow[{label}]:{stat:?}=[{},{}]", range.min, range.max));
        Ok(out)
    }
}

fn stat_index(stat: StatType) -> usize {
    match stat {
        StatType::Hp => 0,
        StatType::Attack => 1,
        StatType::MagicAttack => 2,
        StatType::Defense => 3,
        StatType::MagicDefense => 4,
        StatType::Speed => 5,
    }
}

fn stat_value(stats: &PetStats, stat: StatType) -> i32 {
    match stat {
        StatType::Hp => stats.hp,
        StatType::Attack => stats.attack,
        StatType::MagicAttack => stats.magic_attack,
        StatType::Defense => stats.defense,
        StatType::MagicDefense => stats.magic_defense,
        StatType::Speed => stats.speed,
    }
}

fn set_iv(ivs: &mut IndividualValues, stat: StatType, value: i32) {
    match stat {
        StatType::Hp => ivs.hp = value,
        StatType::Attack => ivs.attack = value,
        StatType::MagicAttack => ivs.magic_attack = value,
        StatType::Defense => ivs.defense = value,
        StatType::MagicDefense => ivs.magic_defense = value,
        StatType::Speed => ivs.speed = value,
    }
}

/// 某维在「性格未知」时可能出现的修正档位（-0.1 / 0.0 / +0.2，按 ×100 去重）。
fn nature_modifier_buckets(stat: StatType) -> Vec<i32> {
    let mut buckets: Vec<i32> = all_natures()
        .iter()
        .map(|n| (n.modifier_for(stat) * 100.0).round() as i32)
        .collect();
    buckets.sort_unstable();
    buckets.dedup();
    buckets
}

/// 把「某维修正档位」还原成一个能产生该档位的 `NatureModifier`（用于调引擎公式）。
fn nature_for_bucket(stat: StatType, bucket: i32) -> NatureModifier {
    let other = STAT_ORDER
        .iter()
        .copied()
        .find(|s| *s != stat)
        .expect("六维必有另一维");
    match bucket {
        20 => NatureModifier::new(Some(stat), Some(other)),
        -10 => NatureModifier::new(Some(other), Some(stat)),
        _ => NatureModifier::neutral(),
    }
}

/// 面板六维区间（ADR-478 I0）。
///
/// - `ivs`/`nature` 都已知 ⇒ 区间退化为点值（与 [`calculate_pet_stats_at`] 逐位一致）。
/// - 任一维未知 ⇒ 逐维枚举，`joint_consistent=false`（保守外包）。
///
/// **前置**：`known.cultivation` 必须合法（level 1..=60 / stage 0..=10 / growth 0..=50）；
/// 本函数不做培养维枚举（I1）。注意引擎 `validate_cultivation` 只机械校验 level≥1 与
/// stage 0..=10，**不校验 level 上界与 growth**——调用方自负（`[TODO]` I1 补兜底）。
pub fn stat_interval(base: PetBaseStats, known: KnownStats) -> StatInterval {
    let cultivation = known.cultivation;
    let mut assumptions = Vec::new();
    if known.ivs.is_none() {
        let domain = effective_iv_domain(cultivation.breakthrough_stage, i32::MAX);
        assumptions.push(format!("iv_unknown:effective_iv_domain={domain:?}"));
        // 单只最多 3 维非零（stat_reverse 已落地）⇒ 逐维极值不可联合达成。
        assumptions.push("iv_unknown:per_stat_independent(ignores_max3_nonzero)".to_string());
    }
    if known.nature.is_none() {
        assumptions.push("nature_unknown:neutral+6x5_pairs".to_string());
        assumptions.push("per_stat_independent(conservative_hull)".to_string());
    }

    // 已知点值：走同一公式一次，区间退化为 [p,p]。
    if let (Some(ivs), Some(nature)) = (known.ivs, known.nature) {
        let point = calculate_pet_stats_at(&base, &ivs, &nature, cultivation, RoundingMode::Normal);
        let mut per_stat = [StatRange::point(0); 6];
        for stat in STAT_ORDER {
            per_stat[stat_index(stat)] = StatRange::point(stat_value(&point, stat));
        }
        return StatInterval {
            per_stat,
            assumptions,
            joint_consistent: true,
        };
    }

    // 未知维逐维枚举：IV 合法域 × 该维可能修正档位；调用引擎公式取 min/max。
    let iv_domain = effective_iv_domain(cultivation.breakthrough_stage, i32::MAX);
    let base_ivs = known.ivs.unwrap_or(IndividualValues::new(0, 0, 0, 0, 0, 0));
    let mut per_stat = [StatRange::point(0); 6];
    for stat in STAT_ORDER {
        let mut ivs = base_ivs;
        let iv_candidates: Vec<i32> = match known.ivs {
            Some(_) => vec![match stat {
                StatType::Hp => ivs.hp,
                StatType::Attack => ivs.attack,
                StatType::MagicAttack => ivs.magic_attack,
                StatType::Defense => ivs.defense,
                StatType::MagicDefense => ivs.magic_defense,
                StatType::Speed => ivs.speed,
            }],
            None => iv_domain.clone(),
        };
        let nature_candidates: Vec<NatureModifier> = match known.nature {
            Some(n) => vec![n],
            None => nature_modifier_buckets(stat)
                .into_iter()
                .map(|bucket| nature_for_bucket(stat, bucket))
                .collect(),
        };
        let mut min = i32::MAX;
        let mut max = i32::MIN;
        for iv in &iv_candidates {
            set_iv(&mut ivs, stat, *iv);
            for nature in &nature_candidates {
                let point =
                    calculate_pet_stats_at(&base, &ivs, nature, cultivation, RoundingMode::Normal);
                let value = stat_value(&point, stat);
                min = min.min(value);
                max = max.max(value);
            }
        }
        per_stat[stat_index(stat)] = StatRange { min, max };
    }

    StatInterval {
        per_stat,
        assumptions,
        // 只有「点值」才联合一致；任一维未知 ⇒ 逐维外包（IV max3 + 性格跨维）。
        joint_consistent: known.ivs.is_some() && known.nature.is_some(),
    }
}

/// 用伤害反解给出的**有效属性区间**收窄面板区间（ADR-478 I2）。
///
/// 对应 `damage_reverse::stat_interval_from_damage` 的返回区间；调用方须保证该区间与
/// `interval` 使用同一培养口径（`stat_interval` 的培养三维 + 伤害上下文）。
/// 只求交不扩域；交集为空 ⇒ `Err(EmptyIntersection)`。
pub fn narrow_stat_interval_by_effective_range(
    interval: &StatInterval,
    stat: StatType,
    range: StatRange,
) -> Result<StatInterval, IntervalNarrowError> {
    interval.narrow_by_range(stat, range, "effective_range")
}

/// 用信念/反解候选集 `StatCandidate` 的 hull 收窄面板区间（ADR-478 I2 / D5）。
///
/// hull = 全部候选经引擎公式映射出的隐含有效属性 `[min,max]`（
/// [`crate::stat_reverse::stat_candidate_hull`]）。空候选 ⇒ `Err(EmptyCandidates)`（显式
/// Unknown，不回退原区间、不扩域）。
pub fn narrow_stat_interval_by_candidates(
    interval: &StatInterval,
    base: &PetBaseStats,
    stat: StatType,
    candidates: &[StatCandidate],
    cultivation: Cultivation,
    rounding_mode: RoundingMode,
) -> Result<StatInterval, IntervalNarrowError> {
    let Some((min, max)) = stat_candidate_hull(base, stat, candidates, cultivation, rounding_mode)
    else {
        return Err(IntervalNarrowError::EmptyCandidates);
    };
    let label = format!("belief_candidates[n={}]", candidates.len());
    interval.narrow_by_range(stat, StatRange { min, max }, &label)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cultivation::Cultivation;

    fn base() -> PetBaseStats {
        PetBaseStats::new(114, 84, 79, 111, 87, 80)
    }

    fn cultivation() -> Cultivation {
        Cultivation::new(60, 5)
    }

    fn point(
        base: &PetBaseStats,
        ivs: &IndividualValues,
        nature: &NatureModifier,
    ) -> PetStats {
        calculate_pet_stats_at(base, ivs, nature, cultivation(), RoundingMode::Normal)
    }

    #[test]
    fn known_point_degenerates_to_point() {
        // 合法联合态：3 维非零以内（单只最多 3 维非零）。
        let ivs = IndividualValues::new(60, 42, 0, 0, 0, 0);
        let nature = NatureModifier::new(Some(StatType::Hp), Some(StatType::Attack));
        let p = point(&base(), &ivs, &nature);
        let interval = stat_interval(
            base(),
            KnownStats {
                cultivation: cultivation(),
                ivs: Some(ivs),
                nature: Some(nature),
            },
        );
        assert!(interval.assumptions.is_empty());
        assert!(interval.joint_consistent);
        for stat in STAT_ORDER {
            assert_eq!(interval.get(stat), StatRange::point(stat_value(&p, stat)));
        }
    }

    #[test]
    fn unknown_iv_covers_true_point() {
        // 合法联合态：2 维非零；区间按逐维外包（忽略 max3），必须标 joint_consistent=false。
        let true_ivs = IndividualValues::new(0, 42, 0, 54, 0, 0);
        let nature = NatureModifier::new(Some(StatType::Hp), Some(StatType::Attack));
        let p = point(&base(), &true_ivs, &nature);
        let interval = stat_interval(
            base(),
            KnownStats {
                cultivation: cultivation(),
                ivs: None,
                nature: Some(nature),
            },
        );
        assert!(!interval.assumptions.is_empty());
        assert!(
            !interval.joint_consistent,
            "IV 未知 ⇒ 单只最多 3 维非零，逐维极值不可联合达成"
        );
        assert!(
            interval
                .assumptions
                .iter()
                .any(|a| a.contains("max3_nonzero")),
            "必须登记忽略 max3 约束: {:?}",
            interval.assumptions
        );
        for stat in STAT_ORDER {
            let truth = stat_value(&p, stat);
            let r = interval.get(stat);
            assert!(r.min <= truth && truth <= r.max, "{stat:?} {r:?} truth={truth}");
        }
    }

    #[test]
    fn unknown_nature_covers_true_point_and_is_conservative() {
        // 合法联合态：2 维非零。
        let ivs = IndividualValues::new(60, 42, 0, 0, 0, 0);
        let nature = NatureModifier::new(Some(StatType::Speed), Some(StatType::Defense));
        let p = point(&base(), &ivs, &nature);
        let interval = stat_interval(
            base(),
            KnownStats {
                cultivation: cultivation(),
                ivs: Some(ivs),
                nature: None,
            },
        );
        assert!(!interval.joint_consistent, "性格未知 ⇒ 逐维是保守外包");
        for stat in STAT_ORDER {
            let truth = stat_value(&p, stat);
            let r = interval.get(stat);
            assert!(r.min <= truth && truth <= r.max, "{stat:?} {r:?} truth={truth}");
        }
        // 至少一维宽度 > 0（性格确实影响面板）。
        assert!(interval.widths().iter().any(|w| *w > 0));
    }

    #[test]
    fn unknown_both_covers_true_point() {
        let true_ivs = IndividualValues::new(0, 60, 0, 60, 0, 60);
        let nature = NatureModifier::new(Some(StatType::MagicAttack), Some(StatType::Speed));
        let p = point(&base(), &true_ivs, &nature);
        let interval = stat_interval(
            base(),
            KnownStats {
                cultivation: cultivation(),
                ivs: None,
                nature: None,
            },
        );
        assert!(!interval.joint_consistent);
        for stat in STAT_ORDER {
            let truth = stat_value(&p, stat);
            let r = interval.get(stat);
            assert!(r.min <= truth && truth <= r.max, "{stat:?} {r:?} truth={truth}");
        }
    }

    #[test]
    fn nature_domain_is_conservative() {
        // 中性 + 6×5 增减对 = 31；某维可能档位 = {-10, 0, 20}。
        assert_eq!(all_natures().len(), 31);
        let buckets = nature_modifier_buckets(StatType::Speed);
        assert_eq!(buckets, vec![-10, 0, 20]);
    }

    #[test]
    fn narrow_by_effective_range_covers_truth_and_shrinks() {
        let true_ivs = IndividualValues::new(42, 60, 0, 48, 0, 0);
        let nature = NatureModifier::new(Some(StatType::Speed), Some(StatType::Defense));
        let truth = point(&base(), &true_ivs, &nature);
        let truth_attack = stat_value(&truth, StatType::Attack);
        let interval = stat_interval(
            base(),
            KnownStats {
                cultivation: cultivation(),
                ivs: None,
                nature: None,
            },
        );
        let before = interval.get(StatType::Attack);
        assert!(before.min <= truth_attack && truth_attack <= before.max);

        let constraint = StatRange {
            min: truth_attack - 2,
            max: truth_attack + 2,
        };
        let narrowed =
            narrow_stat_interval_by_effective_range(&interval, StatType::Attack, constraint)
                .expect("真值在两侧区间内，交集必非空");
        let after = narrowed.get(StatType::Attack);
        assert!(after.min <= truth_attack && truth_attack <= after.max);
        assert!(after.width() < before.width(), "伤害反解须收窄区间");
        assert!(after.min >= constraint.min && after.max <= constraint.max);
        assert!(
            narrowed.assumptions.iter().any(|a| a.contains("effective_range")),
            "收窄来源须写入 assumptions"
        );
        assert!(!narrowed.joint_consistent, "收窄不创造联合可达性");
        for stat in STAT_ORDER {
            if stat != StatType::Attack {
                assert_eq!(narrowed.get(stat), interval.get(stat), "其余维不得变动");
            }
        }
    }

    #[test]
    fn narrow_by_candidates_hull_covers_truth_and_rejects_empty() {
        use crate::stat_reverse::reverse_single_stat_at;

        let true_ivs = IndividualValues::new(0, 48, 60, 0, 0, 42);
        let nature = NatureModifier::new(Some(StatType::Attack), Some(StatType::MagicAttack));
        let truth = point(&base(), &true_ivs, &nature);
        let truth_attack = stat_value(&truth, StatType::Attack);
        let interval = stat_interval(
            base(),
            KnownStats {
                cultivation: cultivation(),
                ivs: None,
                nature: None,
            },
        );
        let candidates = reverse_single_stat_at(
            StatType::Attack,
            base().attack,
            truth_attack,
            RoundingMode::Normal,
            60,
            cultivation(),
        );
        assert!(!candidates.is_empty());
        let narrowed = narrow_stat_interval_by_candidates(
            &interval,
            &base(),
            StatType::Attack,
            &candidates,
            cultivation(),
            RoundingMode::Normal,
        )
        .expect("候选非空且真值在区间内");
        assert_eq!(
            narrowed.get(StatType::Attack),
            StatRange::point(truth_attack),
            "精确 total 反解的候选 hull 应收窄到真值点"
        );
        assert!(narrowed
            .assumptions
            .iter()
            .any(|a| a.contains("belief_candidates")));

        let err = narrow_stat_interval_by_candidates(
            &interval,
            &base(),
            StatType::Attack,
            &[],
            cultivation(),
            RoundingMode::Normal,
        )
        .unwrap_err();
        assert_eq!(err, IntervalNarrowError::EmptyCandidates);
    }

    #[test]
    fn narrow_empty_intersection_and_invalid_range_error() {
        let interval = stat_interval(
            base(),
            KnownStats {
                cultivation: cultivation(),
                ivs: None,
                nature: None,
            },
        );
        let range = interval.get(StatType::Defense);
        let disjoint = StatRange {
            min: range.max + 1,
            max: range.max + 5,
        };
        assert_eq!(
            narrow_stat_interval_by_effective_range(&interval, StatType::Defense, disjoint)
                .unwrap_err(),
            IntervalNarrowError::EmptyIntersection
        );
        assert_eq!(
            narrow_stat_interval_by_effective_range(
                &interval,
                StatType::Defense,
                StatRange { min: 10, max: 5 },
            )
            .unwrap_err(),
            IntervalNarrowError::EmptyIntersection
        );
        assert_eq!(
            narrow_stat_interval_by_effective_range(
                &interval,
                StatType::Defense,
                StatRange { min: 0, max: 5 },
            )
            .unwrap_err(),
            IntervalNarrowError::EmptyIntersection
        );
    }

    /// ADR-478 V3：用 HP total / 先手观测收窄后 width 下降且真值仍在区间内。
    #[test]
    fn v3_hp_total_and_speed_ordering_narrowing_keeps_truth() {
        use crate::stat_reverse::{
            reverse_single_stat_at, reverse_speed_from_ordering_at, SpeedOrdering,
        };

        let true_ivs = IndividualValues::new(48, 0, 0, 0, 0, 54);
        let nature = NatureModifier::new(Some(StatType::Hp), Some(StatType::Speed));
        let truth = point(&base(), &true_ivs, &nature);
        let truth_hp = stat_value(&truth, StatType::Hp);
        let truth_speed = stat_value(&truth, StatType::Speed);
        let interval = stat_interval(
            base(),
            KnownStats {
                cultivation: cultivation(),
                ivs: None,
                nature: None,
            },
        );

        // HP total 观测：精确 total ⇒ 候选 hull 点值。
        let hp_candidates = reverse_single_stat_at(
            StatType::Hp,
            base().hp,
            truth_hp,
            RoundingMode::Normal,
            60,
            cultivation(),
        );
        assert!(!hp_candidates.is_empty());
        let after_hp = narrow_stat_interval_by_candidates(
            &interval,
            &base(),
            StatType::Hp,
            &hp_candidates,
            cultivation(),
            RoundingMode::Normal,
        )
        .unwrap();
        assert_eq!(after_hp.get(StatType::Hp), StatRange::point(truth_hp));
        assert!(after_hp.get(StatType::Hp).width() < interval.get(StatType::Hp).width());

        // 先手观测（我方先手 ⇒ 敌速 ≤ 我速=真值速度）：候选 hull 上界 = 真值速度。
        let speed_candidates = reverse_speed_from_ordering_at(
            base().speed,
            truth_speed,
            SpeedOrdering::OurFirst,
            RoundingMode::Normal,
            60,
            cultivation(),
        );
        assert!(!speed_candidates.is_empty());
        let after_speed = narrow_stat_interval_by_candidates(
            &interval,
            &base(),
            StatType::Speed,
            &speed_candidates,
            cultivation(),
            RoundingMode::Normal,
        )
        .unwrap();
        let speed_range = after_speed.get(StatType::Speed);
        assert!(speed_range.min <= truth_speed && truth_speed <= speed_range.max);
        assert!(speed_range.max <= truth_speed);
        assert!(
            speed_range.width() < interval.get(StatType::Speed).width(),
            "先手观测须收窄速度区间：{:?} -> {:?}",
            interval.get(StatType::Speed),
            speed_range
        );
        assert!(after_speed
            .assumptions
            .iter()
            .any(|a| a.contains("belief_candidates")));
    }
}
