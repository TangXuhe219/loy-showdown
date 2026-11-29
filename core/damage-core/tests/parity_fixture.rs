//! 伤害公式钉值守卫（L1-019 防漂移：Web `damageCore.ts` TS 拷贝在 wasm 双兜底
//! 设计下常驻，本测试把当前引擎口径的期望值钉死——Web 侧
//! `web-app/tests/damage-parity.test.ts` 断言同一组值，任一侧改动即双侧红灯，
//! 强制有意识的同步再解禁）。
//!
//! 钉值生成：2026-09-25 由 scratch 打印（输入向量见断言注释）。
use damage_core::damage_core::*;
use damage_core::TypeEffectiveness;

#[test]
fn parity_fixture_pins_current_engine_values() {
    // parse_nature_modifier("固执 物攻 魔攻") → 物攻升 / 魔攻降
    let nat = parse_nature_modifier(Some("固执 物攻 魔攻"));
    assert_eq!(nat.increased_stat, Some(StatType::Attack));
    assert_eq!(nat.decreased_stat, Some(StatType::MagicAttack));
    // parse_nature_modifier(None) → 中性
    let neutral = parse_nature_modifier(None);
    assert_eq!(neutral.increased_stat, None);
    assert_eq!(neutral.decreased_stat, None);

    // calculate_pet_stats(base=300/250/200/180/170/220, ivs=42/54/30/42/24/60, 固执, normal)
    let base = PetBaseStats { hp: 300, attack: 250, magic_attack: 200, defense: 180, magic_defense: 170, speed: 220 };
    let ivs = IndividualValues { hp: 42, attack: 54, magic_attack: 30, defense: 42, magic_defense: 24, speed: 60 };
    let st = calculate_pet_stats(&base, &ivs, &nat, RoundingMode::Normal);
    // 2026-10-27 公式 v3（f32 先除后乘 + RoundToInt）唯一差异：魔攻 271→**272**
    // （246.5 在 f32 下落到 246.500015… ⇒ 向上取整）。旧 v2「恰 .5 向下」已作废。
    // ⚠️ 本钉值 Web 侧 web-app/tests/damage-parity.test.ts 同步持有，改动须双侧一起过
    // （属性链镜像批次，见 ADR-190 修订十一）。
    assert_eq!(
        (st.hp, st.attack, st.magic_attack, st.defense, st.magic_defense, st.speed),
        (716, 428, 272, 281, 260, 335)
    );

    // calculate_type_modifier：一克一抗=1 / 双克=3 / 双抗=0.25 / 空=1
    assert_eq!(calculate_type_modifier(&[TypeEffectiveness::Weak, TypeEffectiveness::Resist]), 1.0);
    assert_eq!(calculate_type_modifier(&[TypeEffectiveness::Weak, TypeEffectiveness::Weak]), 3.0);
    assert_eq!(calculate_type_modifier(&[TypeEffectiveness::Resist, TypeEffectiveness::Resist]), 0.25);
    assert_eq!(calculate_type_modifier(&[]), 1.0);

    // 攻防等级系数 (0.3, 0.2, 0.1, 0.0)
    assert!((calculate_attack_defense_rank_modifier(0.3, 0.2, 0.1, 0.0) - 1.3636363636363635).abs() < 1e-12);
    // 最终修正 (加算 30%，乘算 [1.5, 0.8])
    assert!((calculate_final_modifier(30.0, &[1.5, 0.8]) - 37.2).abs() < 1e-12);

    // 星陨印记引爆：4 层 → 威力 88，攻 202 / 防 147（CORR-BATTLE-072；
    // 输入即 2026-11-14 群友截图行「星陨继承目空：202攻、4层」）。
    // 60 级 = 37/41 → 109（旧写死 0.9 会得 108）；100 级 = 55/41 → 162。
    // ⚠️ 本钉值 Web 侧 web-app/tests/damage-parity.test.ts 同步持有，改动须双侧一起过。
    let sf_attacker = PetStats::new(400, 150, 202, 150, 150, 120);
    let sf_defender = PetStats::new(400, 147, 147, 147, 147, 120);
    let sf_lv60 = calculate_starfall_mark_explosion(
        &sf_attacker,
        &sf_defender,
        SkillCategory::Magical,
        4,
        60,
        0.0,
        0.0,
        0.0,
        0.0,
        1.0,
        0.0,
    );
    assert_eq!(sf_lv60.damage, 109);
    assert_eq!(sf_lv60.breakdown.power, 88);
    let sf_lv100 = calculate_starfall_mark_explosion(
        &sf_attacker,
        &sf_defender,
        SkillCategory::Magical,
        4,
        100,
        0.0,
        0.0,
        0.0,
        0.0,
        1.0,
        0.0,
    );
    assert_eq!(sf_lv100.damage, 162);
}
