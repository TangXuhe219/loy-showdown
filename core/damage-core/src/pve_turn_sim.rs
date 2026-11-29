//! PVE 单回合会话（2026-11-06 · ADR-292 后续）：把「先手顺序 + 特性触发 + 觉醒极化/钝化」
//! 一次算清，供 PVE 计算器消费——UI 不再手工填属性修正百分比。
//!
//! 口径（用户 2026-11-06 拍板）：
//! - **特性交引擎**：迪莫「最好的伙伴」= 造成克制伤害后 攻/防/速 +20%（可叠层），
//!   触发时序 = 按先手顺序结算：我方先手时，我方打完就已触发，敌方随后吃已加成的防御；
//! - **极化/钝化 = 独立比值乘区**（2026-11-07 官方克制/抵抗表 72 格逐格定案，
//!   取代 2026-11-06 口述外推的「加法改基数」口径）：
//!   `ratio = (1 + 攻方极化%) / (1 + 受方钝化%)`，clamp `[0.6, 1.8]`；
//!   实际系数 = 图鉴/骰子基数 × ratio，对克制/抵抗/中性**所有技能**生效；
//! - 本系强化 = 0.25 + 0.15×层数（独立乘区，替代固定 1.25）；
//! - 仅 PVE 通道使用；PVP 引擎不引入本模块（PVP 觉醒恒 0 ⇒ ratio ≡ 1，退化为图鉴口径）。

use crate::damage_core::{
    calculate_damage, BattleContext, PetStats, RoundingMode, Skill, SkillCategory,
};

/// 觉醒档数值（层数 N = 觉醒次数，0 = 未觉醒）。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct AwakeningBonus {
    /// 系别极化：攻方每觉醒 1 层 +step（进比值分子；属性页实测 45%×N）。
    pub polarization_step: f64,
    /// 系别钝化：受方每觉醒 1 层 +step（进比值分母；同源 45%×N，独立字段便于未来区分来源）。
    pub passivation_step: f64,
    /// 本系技能强化：本系系数 = 1.25 + step×N（独立乘区，与比值无关）。
    pub same_type_step: f64,
}

/// 默认档位（2026-11-06 属性页实测：觉醒5 = 225% 极化/钝化、100% 本系强化）。
pub const DEFAULT_AWAKENING: AwakeningBonus = AwakeningBonus {
    polarization_step: 0.45,
    passivation_step: 0.45,
    same_type_step: 0.15,
};

/// 克制系数基值（图鉴默认 200%）。
pub const BASE_SE: f64 = 2.0;
/// 抵抗系数基值（图鉴默认 50%）。
pub const BASE_RESIST: f64 = 0.5;
/// 本系加成基值（觉醒 0 = 25%）。
pub const BASE_SAME_TYPE: f64 = 0.25;
/// 极化/钝化比值乘区下限（官方两表下限换算：克制 120%÷200% = 抵抗 30%÷50% = 0.6）。
pub const RATIO_MIN: f64 = 0.6;
/// 极化/钝化比值乘区上限（克制 360%÷200% = 抵抗 90%÷50% = 1.8；群友口述「最高是 1.8 倍」）。
pub const RATIO_MAX: f64 = 1.8;

/// 特性层数上限（防呆：单回合最多叠到 5 层）。
pub const MAX_TRAIT_STACKS: i32 = 5;
/// 每层特性加成（攻 / 防 / 速 各 +20%）。
pub const TRAIT_STACK_BONUS: f64 = 0.20;

/// 单侧参战配置。
#[derive(Debug, Clone, Copy)]
pub struct PveSide {
    /// 结算用的面板（已含培养/性格/高星封顶，由调用方用 `calculate_pet_stats_at` 算好）。
    pub stats: PetStats,
    /// 等级（伤害等级系数）。
    pub level: i32,
    /// 觉醒层数（0~5）。
    pub awaken: i32,
}

/// 单回合输入。
#[derive(Debug, Clone, Copy)]
pub struct PveTurnInput {
    pub our: PveSide,
    pub wild: PveSide,
    /// 我方先手（true）/ 野怪先手（false）。
    pub our_first: bool,
    /// 本回合开始时我方已有特性层数（跨回合累积由调用方维护）。
    pub our_stacks_start: i32,
    /// 本回合开始时野怪已有特性层数。
    pub wild_stacks_start: i32,
    /// 我方技能（威力 / 类别 / 是否本系）。
    pub our_skill: (i32, SkillCategory, bool),
    /// 野怪技能。
    pub wild_skill: (i32, SkillCategory, bool),
    /// 我方技能对野怪的克制判定（1.0 = 中性，>1 克制，<1 抵抗；由克制表给出）。
    pub our_type_relation: f64,
    /// 野怪技能对我方的克制判定。
    pub wild_type_relation: f64,
    /// 我方是否触发特性（造成克制伤害后触发；用于「最好的伙伴」这类）。
    pub our_trait_on_se: bool,
    /// 野怪是否触发同类特性。
    pub wild_trait_on_se: bool,
    /// 觉醒档位（双方通用；PVE 专用）。
    pub awakening: AwakeningBonus,
}

/// 单回合输出。
#[derive(Debug, Clone, Copy)]
pub struct PveTurnOutput {
    pub our_damage: i32,
    pub wild_damage: i32,
    /// 我方出手时的特性层数 / 我受击时的层数（供 UI 显示「特性已生效 ×N」）。
    pub our_stacks_at_our_hit: i32,
    pub our_stacks_at_their_hit: i32,
    /// 本回合结束时的层数（下一回合的起点）。
    pub our_stacks_end: i32,
    pub wild_stacks_end: i32,
    /// 本回合实际使用的克制系数（已含极化/钝化）。
    pub our_effective_se: f64,
    pub wild_effective_se: f64,
}

/// 觉醒层数 → 极化百分数（属性页实测定案 45%×N，ADR-290）。
pub fn awakening_polarization(awaken: i32, aw: AwakeningBonus) -> f64 {
    aw.polarization_step * awaken.clamp(0, 5) as f64
}

/// 觉醒层数 → 钝化百分数（同源 45%×N）。
pub fn awakening_passivation(awaken: i32, aw: AwakeningBonus) -> f64 {
    aw.passivation_step * awaken.clamp(0, 5) as f64
}

/// 极化/钝化比值乘区（2026-11-07 官方表 72 格逐格定案）。
///
/// `ratio = (1 + 攻方极化%) / (1 + 受方钝化%)`，clamp `[0.6, 1.8]`。
/// clamp 归属证据：两张官方表的上下限换算成**比值**是同一对数字
/// （克制 360%/120% ÷ 基数 200% = 1.8/0.6；抵抗 90%/30% ÷ 基数 50% = 1.8/0.6）
/// ⇒ 夹在比值上、不在最终倍率上；同层数对角线 `(1+a)/(1+a) ≡ 1`（克恒 200% / 抗恒 50%）。
pub fn polarization_ratio(pol_atk: f64, pas_def: f64) -> f64 {
    ((1.0 + pol_atk) / (1.0 + pas_def)).clamp(RATIO_MIN, RATIO_MAX)
}

/// 实际生效系数 = 基数（图鉴值或骰子替换值）× 极化/钝化比值乘区。
///
/// 独立乘区，对克制 / 抵抗 / 中性所有技能生效（实机口径「普通伤害也会计算」；
/// 官方表无中性行，clamp 沿用同一区间 —— L1-019 显式登记外推，见 CORR-BATTLE-058）。
pub fn effective_relation(
    base_relation: f64,
    our_awaken: i32,
    defender_awaken: i32,
    aw: AwakeningBonus,
) -> f64 {
    let pol = awakening_polarization(our_awaken, aw);
    let pas = awakening_passivation(defender_awaken, aw);
    base_relation * polarization_ratio(pol, pas)
}

/// 本系系数（觉醒改写：0.25 + 0.15×N 替代固定 1.25）。
pub fn effective_same_type(awaken: i32, aw: AwakeningBonus) -> f64 {
    1.0 + BASE_SAME_TYPE + aw.same_type_step * awaken.clamp(0, 5) as f64
}

fn apply_stacks(stats: &PetStats, stacks: i32) -> PetStats {
    let k = 1.0 + TRAIT_STACK_BONUS * stacks.clamp(0, MAX_TRAIT_STACKS) as f64;
    let inc = |v: i32| (v as f64 * k).round() as i32;
    PetStats::new(
        stats.hp,
        inc(stats.attack),
        inc(stats.magic_attack),
        inc(stats.defense),
        inc(stats.magic_defense),
        inc(stats.speed),
    )
}

fn strike(
    attacker: &PetStats,
    defender: &PetStats,
    attacker_level: i32,
    skill: (i32, SkillCategory, bool),
    relation: f64,
    same_type_awakened: f64,
) -> i32 {
    let (power, category, same_type) = skill;
    let core = Skill::new("pve", power, category);
    let ctx = BattleContext::new(
        attacker_level,
        0,
        0.0,
        0.0,
        if same_type { same_type_awakened } else { 1.0 },
        relation,
        1.0,
        1.0,
        RoundingMode::Normal,
    );
    calculate_damage(attacker, defender, &core, &ctx).damage
}

/// 单回合推演：先手顺序 → 技能结算 → 克制触发特性叠层 → 另一方用叠层后的面板受击。
pub fn simulate_turn(input: &PveTurnInput) -> PveTurnOutput {
    let mut our_stacks = input.our_stacks_start.clamp(0, MAX_TRAIT_STACKS);
    let mut wild_stacks = input.wild_stacks_start.clamp(0, MAX_TRAIT_STACKS);

    let our_stacks_at_our_hit = our_stacks;
    let wild_stacks_at_their_hit;

    // 极化/钝化比值乘区：攻方极化进分子、**受方钝化进分母**（2026-11-07 官方表口径，
    // 双方各按自己觉醒层数；基数 = 图鉴值或骰子替换值，由调用方给入）。
    let our_rel = effective_relation(
        input.our_type_relation,
        input.our.awaken,
        input.wild.awaken,
        input.awakening,
    );
    let wild_rel = effective_relation(
        input.wild_type_relation,
        input.wild.awaken,
        input.our.awaken,
        input.awakening,
    );
    // 本系强化按**攻方**觉醒档位（0.25 + 0.15×N，替代固定 1.25）
    let our_st = effective_same_type(input.our.awaken, input.awakening);
    let wild_st = effective_same_type(input.wild.awaken, input.awakening);

    let (our_damage, wild_damage, our_stacks_at_their_hit);
    if input.our_first {
        let our_stats = apply_stacks(&input.our.stats, our_stacks);
        let d = strike(
            &our_stats,
            &input.wild.stats,
            input.our.level,
            input.our_skill,
            our_rel,
            our_st,
        );
        // 我方造成克制伤害 → 触发特性，立即叠层（敌方随后吃新防御）
        if input.our_trait_on_se && input.our_type_relation > 1.0 {
            our_stacks = (our_stacks + 1).min(MAX_TRAIT_STACKS);
        }
        wild_stacks_at_their_hit = wild_stacks;
        our_stacks_at_their_hit = our_stacks;
        let wild_stats = apply_stacks(&input.wild.stats, wild_stacks);
        let d2 = strike(
            &wild_stats,
            &apply_stacks(&input.our.stats, our_stacks),
            input.wild.level,
            input.wild_skill,
            wild_rel,
            wild_st,
        );
        our_damage = d;
        wild_damage = d2;
    } else {
        // 野怪先手：我方受击时用「回合开始」的层数
        our_stacks_at_their_hit = our_stacks;
        let d2 = strike(
            &apply_stacks(&input.wild.stats, wild_stacks),
            &apply_stacks(&input.our.stats, our_stacks),
            input.wild.level,
            input.wild_skill,
            wild_rel,
            wild_st,
        );
        if input.wild_trait_on_se && input.wild_type_relation > 1.0 {
            wild_stacks = (wild_stacks + 1).min(MAX_TRAIT_STACKS);
        }
        wild_stacks_at_their_hit = wild_stacks;
        let d = strike(
            &apply_stacks(&input.our.stats, our_stacks),
            &apply_stacks(&input.wild.stats, wild_stacks),
            input.our.level,
            input.our_skill,
            our_rel,
            our_st,
        );
        if input.our_trait_on_se && input.our_type_relation > 1.0 {
            our_stacks = (our_stacks + 1).min(MAX_TRAIT_STACKS);
        }
        our_damage = d;
        wild_damage = d2;
    }

    let _ = wild_stacks_at_their_hit;
    PveTurnOutput {
        our_damage,
        wild_damage,
        our_stacks_at_our_hit,
        our_stacks_at_their_hit,
        our_stacks_end: our_stacks,
        wild_stacks_end: wild_stacks,
        our_effective_se: our_rel,
        wild_effective_se: wild_rel,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stats(atk: i32, def: i32) -> PetStats {
        PetStats::new(400, atk, atk, def, def, 200)
    }

    #[test]
    fn polarization_ratio_official_table_72_cells() {
        let aw = DEFAULT_AWAKENING;
        // 官方克制/抵抗表（行 = 攻方觉醒 0~5，列 = 受击方觉醒 0~5，单位 %）。
        // 来源：官方机制视频表格（2026-11-07 群友转述），72 格逐格校验 —— CORR-BATTLE-058。
        let se = [
            [200, 138, 120, 120, 120, 120],
            [290, 200, 153, 123, 120, 120],
            [360, 262, 200, 162, 136, 120],
            [360, 324, 247, 200, 168, 145],
            [360, 360, 295, 238, 200, 172],
            [360, 360, 342, 277, 232, 200],
        ];
        let res = [
            [50, 34, 30, 30, 30, 30],
            [73, 50, 38, 31, 30, 30],
            [90, 66, 50, 40, 34, 30],
            [90, 81, 62, 50, 42, 36],
            [90, 90, 74, 60, 50, 43],
            [90, 90, 86, 69, 58, 50],
        ];
        for (tab, base) in [(&se, BASE_SE), (&res, BASE_RESIST)] {
            for a in 0..6usize {
                for d in 0..6usize {
                    let got = (effective_relation(base, a as i32, d as i32, aw) * 100.0).round()
                        as i32;
                    assert_eq!(got, tab[a][d], "攻觉醒{a} vs 受觉醒{d}，基数 {base}");
                }
            }
        }
    }

    #[test]
    fn polarization_ratio_spots_neutral_and_same_type() {
        let aw = DEFAULT_AWAKENING;
        // 比值逐点（不取整口径；取整仅在对照官方表时使用）
        assert!((effective_relation(2.0, 1, 0, aw) - 2.9).abs() < 1e-9); // 200%×1.45
        assert!((effective_relation(2.0, 1, 1, aw) - 2.0).abs() < 1e-9); // 对角线严格抵消
        assert!((effective_relation(2.0, 5, 0, aw) - 3.6).abs() < 1e-9); // 3.25 → clamp 1.8
        assert!((effective_relation(0.5, 0, 5, aw) - 0.3).abs() < 1e-9); // 1/3.25 → clamp 0.6
        assert!((effective_relation(0.5, 5, 5, aw) - 0.5).abs() < 1e-9);
        // 中性：独立乘区对所有技能生效（官方表无中性行，L1-019 登记外推）
        assert!((effective_relation(1.0, 5, 0, aw) - 1.8).abs() < 1e-9);
        assert!((effective_relation(1.0, 0, 5, aw) - 0.6).abs() < 1e-9);
        assert!((effective_relation(1.0, 2, 2, aw) - 1.0).abs() < 1e-9);
        // 本系：觉醒 0 = 1.25；觉醒 5 = 2.0（独立乘区，与比值无关）
        assert!((effective_same_type(0, aw) - 1.25).abs() < 1e-9);
        assert!((effective_same_type(5, aw) - 2.0).abs() < 1e-9);
    }

    #[test]
    fn defender_passivation_reduces_incoming_se_damage() {
        let aw = DEFAULT_AWAKENING;
        let mk = |wild_awaken: i32| {
            let input = PveTurnInput {
                our: PveSide { stats: stats(200, 100), level: 60, awaken: 0 },
                wild: PveSide { stats: stats(200, 100), level: 40, awaken: wild_awaken },
                our_first: true,
                our_stacks_start: 0,
                wild_stacks_start: 0,
                our_skill: (80, SkillCategory::Physical, false),
                wild_skill: (80, SkillCategory::Physical, false),
                our_type_relation: 2.0,
                wild_type_relation: 1.0,
                our_trait_on_se: false,
                wild_trait_on_se: false,
                awakening: aw,
            };
            simulate_turn(&input)
        };
        let base = mk(0);
        let maxed = mk(5);
        assert!((base.our_effective_se - 2.0).abs() < 1e-9);
        // 受方觉醒 5 钝化 225% ⇒ 比值 1/3.25 → clamp 0.6 ⇒ 克制 200%→120%
        assert!((maxed.our_effective_se - 1.2).abs() < 1e-9);
        assert!(maxed.our_damage < base.our_damage);
    }

    #[test]
    fn our_first_makes_enemy_hit_into_boosted_defense() {
        let aw = DEFAULT_AWAKENING;
        let input = PveTurnInput {
            our: PveSide { stats: stats(200, 100), level: 60, awaken: 0 },
            wild: PveSide { stats: stats(200, 100), level: 40, awaken: 0 },
            our_first: true,
            our_stacks_start: 0,
            wild_stacks_start: 0,
            our_skill: (80, SkillCategory::Physical, true),
            wild_skill: (80, SkillCategory::Physical, true),
            our_type_relation: 2.0,
            wild_type_relation: 1.0,
            our_trait_on_se: true,
            wild_trait_on_se: false,
            awakening: aw,
        };
        let out = simulate_turn(&input);
        // 我方出手时 0 层，打完触发 → 敌方打过来时我方已 1 层（防御 +20%）
        assert_eq!(out.our_stacks_at_our_hit, 0);
        assert_eq!(out.our_stacks_at_their_hit, 1);
        assert_eq!(out.our_stacks_end, 1);
        // 同一输入但「敌方先手」时，我方受击时仍是 0 层 → 伤害应更高
        let mut second = input;
        second.our_first = false;
        let out2 = simulate_turn(&second);
        assert_eq!(out2.our_stacks_at_their_hit, 0);
        assert!(
            out2.wild_damage > out.wild_damage,
            "先手顺序必须改变受击伤害：{} vs {}",
            out.wild_damage,
            out2.wild_damage
        );
    }
}
