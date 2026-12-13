//! 面板六维区间（ADR-478 I0）：未知个体/性格下的**合法区间**，只做底座，不做点值。
//!
//! ## 口径
//! - 公式唯一真源 = [`crate::calculate_pet_stats_at`]（不另写 HP/非 HP/性格/觉醒公式）。
//! - 本批（I0）要求**培养三维已知**（`Cultivation` = level/stage/growth）；未知培养的
//!   枚举属 I1，未实现前调用方必须提供已知培养（`[TODO]`，不猜）。
//! - 未知维只枚举**游戏合法域**：个体用 [`crate::cultivation::effective_iv_domain`]
//!   （离散档位，不是连续 0..=iv_max）；性格用「中性 + 6×5 增减对」全集（中性是否合法
//!   待确认，保守先收）。
//! - 输出逐维 `[min,max]` + `assumptions` + `joint_consistent`；**禁止**把中点/单点当面板值。
//! - **任一维未知 ⇒ `joint_consistent=false`**：性格增/减跨维耦合，且个体有
//!   「单只最多 3 维非零」规则（`stat_reverse` 已按用户口径落地）⇒ 逐维极值不可联合达成，
//!   逐维区间只是保守外包。
//!
//! ## 与 `damage_reverse::stat_interval_from_damage` 的区别
//! 本模块 = 「已知 base + 已知/未知 IV/性格 → 面板区间」；后者 = 「伤害观测 → 反解区间」。
//! 两者都叫 interval 但方向相反，消费方勿混用。
//!
//! 合规：L1-018（公式只来自引擎）、L1-019（区间/未知维显式、不猜）。

use crate::cultivation::{effective_iv_domain, Cultivation};
use crate::damage_core::{
    calculate_pet_stats_at, IndividualValues, NatureModifier, PetBaseStats, PetStats,
    RoundingMode, StatType,
};

/// 六维固定顺序（与 [`PetStats`] 字段序一致）。
pub const STAT_ORDER: [StatType; 6] = [
    StatType::Hp,
    StatType::Attack,
    StatType::MagicAttack,
    StatType::Defense,
    StatType::MagicDefense,
    StatType::Speed,
];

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

/// 全性格集（中性 + 6×5 增减对；不重复增=减）。
///
/// `[TODO]`：游戏性格全集与中性是否合法待官方/数据确认；未确认前按保守全集。
fn all_natures() -> Vec<NatureModifier> {
    let mut out = vec![NatureModifier::neutral()];
    for inc in STAT_ORDER {
        for dec in STAT_ORDER {
            if inc != dec {
                out.push(NatureModifier::new(Some(inc), Some(dec)));
            }
        }
    }
    out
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
}
