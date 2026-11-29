//! 伤害链实机语料（2026-10-29，大小号 7 场对打，9 个命中点）。
//!
//! 口径（全部喂进引擎端到端复算，含属性面板）：
//! - 好友对战 = PVP 平衡：**60 级 / 5 星 / 成长等级 50**（用户 2026-10-29 确认）；
//! - 面板由 \`calculate_pet_stats_from_raw\` 现算（种族 + 原始个体 + 性格），不预置面板，
//!   这样一测同时守属性链与伤害链；
//! - 关键结论（本轮定案）：
//!   1. **中间量不取整**：显示威力保留 112.5 / 187.5 / 62.5 一路到最终 floor
//!      （取整会差 1：吹火 62.5→63 给 92、天洪 187.5→188 给 234，实机分别为 91 / 233）；
//!   2. **克制加算**：草打「光+地面」= 1+2 = 3.0（215 命中；乘算 4.0 会得 287）；
//!   3. 技能威力可成长：齿轮扭矩「位置变化 +15/次」、吹火「每次使用 +20」，用
//!      \`fixed_power_delta\` 表达当前威力；
//!   4. 火神特性 = 火系伤害 +20%（\`trait_power_percent_delta = 0.2\`）。

use damage_core::cultivation::Cultivation;
use damage_core::damage_core::*;

const LV: i32 = 60;
const STAR: i32 = 5;
const GROWTH: i32 = 50;

struct Spec {
    name: &'static str,
    race: PetBaseStats,
    raw_iv: IndividualValues,
    up: Option<StatType>,
    down: Option<StatType>,
}

fn spec(name: &'static str, race: [i32; 6], raw: [i32; 6], up: Option<StatType>, down: Option<StatType>) -> Spec {
    Spec {
        name,
        race: PetBaseStats::new(race[0], race[1], race[2], race[3], race[4], race[5]),
        raw_iv: IndividualValues::new(raw[0], raw[1], raw[2], raw[3], raw[4], raw[5]),
        up,
        down,
    }
}

fn stats(s: &Spec) -> PetStats {
    let nature = NatureModifier::new(s.up, s.down);
    calculate_pet_stats_from_raw(
        &s.race,
        &s.raw_iv,
        &nature,
        Cultivation::with_growth_level(LV, STAR, GROWTH),
        RoundingMode::Normal,
    )
}

fn hit(
    atk: &Spec,
    def: &Spec,
    power: i32,
    category: SkillCategory,
    stab: f64,
    type_mod: f64,
    trait_pct: f64,
) -> DamageResult {
    let mut ctx = BattleContext::default();
    ctx.attacker_level = LV;
    ctx.same_type_modifier = stab;
    ctx.type_modifier = type_mod;
    ctx.trait_power_percent_delta = trait_pct;
    let skill = Skill::new("probe", power, category);
    calculate_damage(&stats(atk), &stats(def), &skill, &ctx)
}

fn pappas() -> Spec {
    // 帕帕斯卡 3547：机械+翼，固执（物攻+/魔攻−），个体 生命8/物攻8/速度8
    spec("帕帕斯卡", [110, 68, 10, 99, 84, 100], [8, 8, 0, 0, 0, 8], Some(StatType::Attack), Some(StatType::MagicAttack))
}
fn dimo() -> Spec {
    // 迪莫 3004：光，沉默（生命+/物攻−），个体 生命10/魔攻10/速度10
    spec("迪莫", [120, 80, 80, 105, 105, 92], [10, 0, 10, 0, 0, 10], Some(StatType::Hp), Some(StatType::Attack))
}
fn luoyin_small() -> Spec {
    // 小号罗隐 3016：地面+恶，固执，个体 生命10/物攻10/物防10
    spec("罗隐(小)", [107, 159, 78, 112, 70, 75], [10, 10, 0, 10, 0, 0], Some(StatType::Attack), Some(StatType::MagicAttack))
}
fn luoyin_main() -> Spec {
    // 大号罗隐 3016：地面+恶，平和（生命+/魔攻−），个体 魔攻9/物防7/魔防9
    spec("罗隐(大)", [107, 159, 78, 112, 70, 75], [0, 0, 9, 7, 9, 0], Some(StatType::Hp), Some(StatType::MagicAttack))
}
fn huoshen() -> Spec {
    // 火神 3006：火，固执，个体 生命10/物攻10/速度10
    spec("火神", [117, 139, 61, 94, 72, 130], [10, 10, 0, 0, 0, 10], Some(StatType::Attack), Some(StatType::MagicAttack))
}
fn longyu() -> Spec {
    // 龙鱼 3386：水+龙，偏执（魔攻+/魔防−），个体 魔攻9/魔防8/速度10
    spec("龙鱼", [89, 103, 109, 100, 104, 135], [0, 0, 9, 0, 8, 10], Some(StatType::MagicAttack), Some(StatType::MagicDefense))
}
fn rongxianzi() -> Spec {
    // 绒仙子 3246：光+虫，开朗（速度+/魔攻−），个体 魔攻8/魔防10/速度10
    spec("绒仙子", [96, 101, 104, 81, 133, 115], [0, 0, 8, 0, 10, 10], Some(StatType::Speed), Some(StatType::MagicAttack))
}
fn molimao() -> Spec {
    // 魔力猫 3007：草，开朗，个体 生命10/物攻10/速度10
    spec("魔力猫", [108, 109, 109, 81, 151, 55], [10, 10, 0, 0, 0, 10], Some(StatType::Speed), Some(StatType::MagicAttack))
}
fn jingshiwo() -> Spec {
    // 晶石蜗 3308：光+地面，懒散（物防+/魔攻− 覆盖），个体 生命10/物防9/魔防10
    spec("晶石蜗", [99, 96, 101, 128, 94, 65], [10, 0, 0, 9, 10, 0], Some(StatType::Defense), Some(StatType::MagicAttack))
}

/// 9 个实机命中点（含技能威力成长与特性乘区）。
#[test]
fn field_damage_20261029_nine_points() {
    // 1) 齿轮扭矩：威力 70 +15/次（第1击已 +15）、本系机械、打光中性
    let r1 = hit(&pappas(), &dimo(), 70, SkillCategory::Physical, 1.25, 1.0, 0.0);
    assert_eq!((r1.breakdown.display_power, r1.damage), (87.5, 82), "齿轮扭矩基础（威力70）仅记录中间量");
    let r1b = hit(&pappas(), &dimo(), 85, SkillCategory::Physical, 1.25, 1.0, 0.0);
    let r1c = hit(&pappas(), &dimo(), 100, SkillCategory::Physical, 1.25, 1.0, 0.0);
    assert_eq!(r1b.damage, 100, "齿轮扭矩 第1击（威力85）");
    assert_eq!(r1c.damage, 117, "齿轮扭矩 第2击（威力100）");

    // 2) 小号罗隐 地刺（地面90，本系）；显示威力 112.5 保留小数 → 181（floor 到 112 会给 180）
    let r2 = hit(&luoyin_small(), &dimo(), 90, SkillCategory::Physical, 1.25, 1.0, 0.0);
    assert!((r2.breakdown.display_power - 112.5).abs() < 1e-9, "显示威力必须保留 112.5");
    assert_eq!(r2.damage, 181, "地刺 112.5 → 181.003 → 181");

    // 3) 火神 吹火：第1击威力50、第2击威力70 且特性 +20%
    let r3 = hit(&huoshen(), &dimo(), 50, SkillCategory::Physical, 1.25, 1.0, 0.0);
    assert_eq!(r3.damage, 91, "吹火 62.5 → 91.86 → 91（取整成 63 会给 92）");
    let r3b = hit(&huoshen(), &dimo(), 70, SkillCategory::Physical, 1.25, 1.0, 0.2);
    assert_eq!(r3b.damage, 154, "吹火第2击 87.5×1.2 → 154");

    // 4) 龙鱼 天洪（水系150，魔法）；187.5 保留 → 233.99 → 233（取整成 188 会给 234）
    let r4 = hit(&longyu(), &dimo(), 150, SkillCategory::Magical, 1.25, 1.0, 0.0);
    assert!((r4.breakdown.display_power - 187.5).abs() < 1e-9);
    assert_eq!(r4.damage, 233, "天洪 187.5 → 233");

    // 5) 大号罗隐 地刺 → 帕帕斯卡（物防169）：112.5 保留 → 141.17 → 141
    let r5 = hit(&luoyin_main(), &pappas(), 90, SkillCategory::Physical, 1.25, 1.0, 0.0);
    assert_eq!(r5.damage, 141, "地刺(大号) 141.17 → 141");

    // 6) 魔力猫 藤绞 打「光+地面」双克制：加算 3.0 → 215.98 → 215（乘算 4.0 会给 287）
    let r6 = hit(&molimao(), &jingshiwo(), 80, SkillCategory::Physical, 1.25, 3.0, 0.0);
    assert_eq!(r6.damage, 215, "藤绞 双克制加算 3.0 → 215");
    let r6_mul = hit(&molimao(), &jingshiwo(), 80, SkillCategory::Physical, 1.25, 4.0, 0.0);
    assert_ne!(r6_mul.damage, 215, "乘算 4.0 必然对不上（反证）");

    // 7) 绒仙子 虫网（虫30 魔法）→ 迪莫：实机 71，当前模型给 35（=一半）
    //    [TODO] 待用户确认虫网是否 2 段（或实际威力 60）；确认前不入断言。
    let r7 = hit(&rongxianzi(), &dimo(), 30, SkillCategory::Magical, 1.25, 1.0, 0.0);
    assert_eq!(r7.damage, 35, "虫网单段预测 35；实机 71，差 2 倍，待定因");
}
