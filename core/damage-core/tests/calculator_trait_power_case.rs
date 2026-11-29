//! 计算器特性威力回归锁（ADR-315）。
//!
//! 用户 2026-11-08 实测样本：
//! - 攻方：圣凯布米龙（火/虫，固执 = 加物攻减魔攻，个体满物攻/生命/物防）
//! - 守方：小丑公爵（恶，加生命减物攻，个体满生命/魔攻/物防）
//! - 技能：草虫冲击（虫系 / 物理 / 威力 75 / 售价 3）
//! - 攻方特性：热成像（上回合双方有精灵使用火系 → 本回合自己虫系技能威力 +100%）
//!
//! 实战 = 471，而计算器（无特性通道）给出 235。本测试把两个数都钉死：
//! 235 是「75 威力」的正确值，471 是「150 威力」的正确值——差的就是特性那一路。

use damage_core::damage_core::{
    calculate_damage, calculate_pet_stats_at, BattleContext, IndividualValues, NatureModifier,
    PetBaseStats, RoundingMode, Skill, SkillCategory, StatType,
};
use damage_core::cultivation::Cultivation;

fn shengkai() -> PetBaseStats {
    // 圣凯布米龙：火/虫
    PetBaseStats::new(79, 116, 29, 120, 120, 105)
}

fn clown_duke() -> PetBaseStats {
    // 小丑公爵：恶
    PetBaseStats::new(111, 145, 147, 82, 124, 120)
}

/// 固执：+物攻 −魔攻
fn adamant() -> NatureModifier {
    NatureModifier::new(Some(StatType::Attack), Some(StatType::MagicAttack))
}

/// 加生命 −物攻
fn hp_up_atk_down() -> NatureModifier {
    NatureModifier::new(Some(StatType::Hp), Some(StatType::Attack))
}

fn ivs_all(v: i32) -> IndividualValues {
    IndividualValues::new(v, v, v, v, v, v)
}

/// PVP 满配属性（60 级 / 5 星 / 成长 50 / 公式个体 60）。
#[test]
fn pvp_max_stats_match_hand_calc() {
    let cultivation = Cultivation::pvp();
    let attacker = calculate_pet_stats_at(
        &shengkai(),
        &ivs_all(60),
        &adamant(),
        cultivation,
        RoundingMode::Normal,
    );
    let defender = calculate_pet_stats_at(
        &clown_duke(),
        &ivs_all(60),
        &hp_up_atk_down(),
        cultivation,
        RoundingMode::Normal,
    );
    // (116×2+60)/200×110+10 = 170.6→171；性格 +20% → 205；+成长 50
    assert_eq!(attacker.attack, 255, "攻方物攻");
    // (82×2+60)/200×110+10 = 133.2→133；防御中性；+成长 50
    assert_eq!(defender.defense, 183, "守方物防");
}

fn calc(trait_power_percent_delta: f64) -> i32 {
    let cultivation = Cultivation::pvp();
    let attacker = calculate_pet_stats_at(
        &shengkai(),
        &ivs_all(60),
        &adamant(),
        cultivation,
        RoundingMode::Normal,
    );
    let defender = calculate_pet_stats_at(
        &clown_duke(),
        &ivs_all(60),
        &hp_up_atk_down(),
        cultivation,
        RoundingMode::Normal,
    );
    let skill = Skill::new("草虫冲击", 75, SkillCategory::Physical);
    let ctx = BattleContext::new(
        60,
        0,
        0.0,
        trait_power_percent_delta,
        // 圣凯布米龙副属性为虫 → 本系 1.25
        1.25,
        // 虫 → 恶 = 克制 2.0
        2.0,
        1.0,
        1.0,
        RoundingMode::Normal,
    );
    calculate_damage(&attacker, &defender, &skill, &ctx).damage
}

/// 无特性：255×75×1.25×2.0×(37/41)÷183 = 235.78 → 235（= 计算器当时给出的数）。
#[test]
fn without_trait_is_235() {
    assert_eq!(calc(0.0), 235);
}

/// 热成像生效：威力 75 → 150，255×150×1.25×2.0×(37/41)÷183 = 471.57 → 471（= 实战）。
#[test]
fn with_re_cheng_xiang_is_471() {
    assert_eq!(calc(1.0), 471);
}
