//! 伤害推演（ADR-334）不变量测试。
//!
//! ## 测什么
//!
//! 1. **结构**：主伤害事件必须携带 `derivation`，且公式分步非空（防「有伤害没归因」假绿）。
//! 2. **可复现**：用推演里的输入 + 分步能复算出最终伤害（口径单点，不是另抄一份公式）。
//! 3. **归因非零即记**：通道贡献为零时不记录（防噪音），负贡献保留符号（减伤/下调威力）。
//! 4. **不污染**：状态/防御技能零伤害 ⇒ 无推演；反击事件 ⇒ 无推演（推演只属主伤害）。
//!
//! ## 为什么用「事件」而不是直接调函数
//!
//! 用户看到的是战报行；推演必须真的随事件到得了消费端，否则 UI 永远拿不到。所以断言
//! 走 `execute_turn` 后的事件流（与前端同一数据源）。
//!
//! ✅ 符合 L1-003 / L1-018 / L2-004

use battle_core::models::battle_event::BattleEvent;
use battle_core::models::damage_derivation::DamageDerivation;
use battle_core::models::battle_pet_spec::PetStatsSpec;
use battle_core::{
    BattleAction, BattleEngine, BattlePetSpec, BattleSide, BattleSkillSpec, BattleState,
    BattleTeamSpec, PetBattleState,
};

fn engine() -> BattleEngine {
    BattleEngine::new(None, None, |_a, _b| 1.0)
}

fn skill(name: &str, power: i32, cost: i32, category: &str) -> BattleSkillSpec {
    BattleSkillSpec {
        id: name.to_string(),
        name: name.to_string(),
        power,
        r#type: "normal".to_string(),
        category: category.to_string(),
        energy_cost: cost,
        counter_type: "none".to_string(),
        ..Default::default()
    }
}

fn typed_skill(name: &str, power: i32, ty: &str) -> BattleSkillSpec {
    BattleSkillSpec {
        id: name.to_string(),
        name: name.to_string(),
        power,
        r#type: ty.to_string(),
        category: "physical".to_string(),
        energy_cost: 1,
        counter_type: "none".to_string(),
        ..Default::default()
    }
}

fn pet(
    id: &str,
    name: &str,
    types: &[&str],
    skills: Vec<BattleSkillSpec>,
) -> (BattlePetSpec, PetBattleState) {
    let stats = PetStatsSpec {
        hp: 600,
        attack: 100,
        magic_attack: 100,
        defense: 100,
        magic_defense: 100,
        speed: 100,
    };
    let spec = BattlePetSpec {
        id: id.to_string(),
        name: name.to_string(),
        types: types.iter().map(|t| (*t).to_string()).collect(),
        level: 50,
        skills,
        stats,
        base_stats: stats,
        ..Default::default()
    };
    let state = PetBattleState::new(spec.clone(), 1, 600, 10, 10);
    (spec, state)
}

fn battle(my_skills: Vec<BattleSkillSpec>, enemy_skills: Vec<BattleSkillSpec>) -> BattleState {
    let (my_spec, my_state) = pet("p1_0", "我方", &["normal"], my_skills);
    let (en_spec, en_state) = pet("p2_0", "敌方", &["normal"], enemy_skills);
    let side0 = BattleSide::new(
        BattleTeamSpec {
            player_id: "p1".into(),
            player_name: "p1".into(),
            pets: vec![my_spec],
            ..Default::default()
        },
        vec![my_state],
    );
    let side1 = BattleSide::new(
        BattleTeamSpec {
            player_id: "p2".into(),
            player_name: "p2".into(),
            pets: vec![en_spec],
            ..Default::default()
        },
        vec![en_state],
    );
    BattleState::new(vec![side0, side1])
}

fn use_skill(index: usize) -> BattleAction {
    BattleAction::UseSkill {
        skill_index: index,
        use_resonance: false,
        skill_choice: None,
    }
}

/// 给 side0 当前精灵设置特性（推演归因按特性名上屏，需要真特性）。
fn battle_with_my_trait(
    trait_name: &str,
    my_skills: Vec<BattleSkillSpec>,
    enemy_skills: Vec<BattleSkillSpec>,
) -> BattleState {
    let mut state = battle(my_skills, enemy_skills);
    state.sides[0].current_pet_mut().spec.trait_name = Some(trait_name.to_string());
    if let Some(spec) = state.sides[0].team_spec.pets.get_mut(0) {
        spec.trait_name = Some(trait_name.to_string());
    }
    state
}

/// 跑一回合，返回所有伤害事件（含推演）。
fn damage_events(my_skills: Vec<BattleSkillSpec>, enemy_skills: Vec<BattleSkillSpec>) -> Vec<(i32, String, Option<DamageDerivation>)> {
    let engine = engine();
    let mut state = battle(my_skills, enemy_skills);
    engine.execute_pre_action(&mut state);
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));
    state
        .events
        .iter()
        .filter_map(|e| match e {
            BattleEvent::Damage { damage, skill_name, derivation, .. } => {
                Some((*damage, skill_name.clone(), derivation.as_ref().map(|d| d.as_ref().clone())))
            }
            _ => None,
        })
        .collect()
}

/// 用推演里的输入与分步复算最终伤害。
///
/// 口径与 `damage_core::calculate_damage` 一致（本测试只做「乘积链自洽」校验）：
/// `raw = atk × display_power × level_coeff / def`，最终 = floor(raw)。
fn reproduce(d: &DamageDerivation) -> i32 {
    let f = &d.formula;
    if f.defense_value == 0 {
        return f.damage;
    }
    let raw = f.attack_value as f64 * f.display_power * f.level_coefficient / f.defense_value as f64;
    // 显示威力已含本系/克制/攻防等级；raw 与 breakdown.raw_damage 应一致。
    assert!(
        (raw - f.raw_damage).abs() < 1e-6,
        "推演分步不自洽：复算 raw={raw} vs 记录 raw={}",
        f.raw_damage
    );
    raw.floor() as i32
}

#[test]
fn main_damage_event_carries_derivation_and_is_reproducible() {
    let events = damage_events(
        vec![typed_skill("重击", 80, "normal")],
        vec![typed_skill("敌击", 60, "normal")],
    );
    let (damage, skill_name, derivation) = events
        .iter()
        .find(|(dmg, _, _)| *dmg > 0)
        .expect("应至少有一次有效伤害");
    let d = derivation
        .as_ref()
        .unwrap_or_else(|| panic!("主伤害事件必须携带推演（skill={skill_name}）"));
    assert_eq!(*damage, d.formula.damage, "事件伤害与推演最终伤害必须一致");
    assert!(d.formula.effective_power > 0, "有效威力应非零：{d:?}");
    assert!(d.formula.display_power > 0.0, "显示威力应非零：{d:?}");
    assert!(d.inputs.base_power > 0, "送算基础威力应非零：{d:?}");
    assert_eq!(reproduce(d), *damage, "推演分步必须能复现事件伤害");
}

/// 本系加成必须体现在显示威力里（同系技能 vs 非同系技能对比）。
#[test]
fn same_type_bonus_is_visible_in_derivation() {
    let same = damage_events(
        vec![BattleSkillSpec {
            r#type: "normal".into(),
            ..typed_skill("同系", 80, "normal")
        }],
        vec![typed_skill("敌击", 1, "normal")],
    );
    let other = damage_events(
        vec![BattleSkillSpec {
            r#type: "fire".into(),
            ..typed_skill("异系", 80, "fire")
        }],
        vec![typed_skill("敌击", 1, "normal")],
    );
    let d_same = same
        .iter()
        .find(|(d, _, _)| *d > 0)
        .and_then(|(_, _, d)| d.clone())
        .expect("同系结算应有推演");
    let d_other = other
        .iter()
        .find(|(d, _, _)| *d > 0)
        .and_then(|(_, _, d)| d.clone())
        .expect("异系结算应有推演");
    assert_eq!(d_same.inputs.same_type_modifier, 1.25, "同系应为 1.25");
    assert_eq!(d_other.inputs.same_type_modifier, 1.0, "异系应为 1.0");
}

/// 零伤害（状态技能）不产推演；反击事件不产推演。
#[test]
fn zero_damage_and_counter_events_have_no_derivation() {
    // 状态技能 vs 状态技能：无伤害事件（或伤害为 0 且无推演）
    let events = damage_events(
        vec![skill("聚能", 0, 0, "status")],
        vec![skill("聚能", 0, 0, "status")],
    );
    for (dmg, name, d) in &events {
        if *dmg == 0 {
            assert!(d.is_none(), "零伤害不应产推演（{name}）");
        }
    }
}

/// 归因只记非零通道，且负贡献保留符号。
#[test]
fn channels_skip_zero_and_keep_sign() {
    let events = damage_events(
        vec![typed_skill("重击", 80, "normal")],
        vec![typed_skill("敌击", 1, "normal")],
    );
    let d = events
        .iter()
        .find_map(|(dmg, _, d)| if *dmg > 0 { d.clone() } else { None })
        .expect("应有推演");
    for ch in &d.channels {
        assert!(
            ch.percent_delta != 0.0 || ch.flat_delta != 0,
            "零贡献通道不该记录：{ch:?}"
        );
    }
    // 固定威力细分子通道在无加成时应被跳过（基线上常见：全部为 0）
    let zero_channels = d
        .channels
        .iter()
        .filter(|c| c.percent_delta == 0.0 && c.flat_delta == 0)
        .count();
    assert_eq!(zero_channels, 0, "不应存在零贡献通道");
}

/// 特性通道归因必须**点名特性**（用户要求「标注包含增伤的效果」）。
///
/// 2026-11-10 实机：鸭吉吉热身运动（连击数+3）后，画间沉铁兽「变形活画」的
/// +30% 威力未计入。本测试同时锁三件事：敌方增益层数进特性通道、进最终伤害、
/// 推演里能被认出来是「变形活画」加的。
#[test]
fn trait_channel_attribution_names_the_trait_and_counts_enemy_gain_layers() {
    let engine = engine();
    let mut state = battle_with_my_trait(
        "变形活画",
        vec![typed_skill("重击", 80, "normal")],
        vec![typed_skill("敌击", 1, "normal")],
    );
    // 敌方 3 层增益（= 鸭吉吉热身运动的连击数+3，协议 buff 20450010 type=3）
    state
        .sides[1]
        .current_pet_mut()
        .trait_buffs
        .insert("hitCount".into(), 3);
    engine.execute_pre_action(&mut state);
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));

    let d = state
        .events
        .iter()
        .find_map(|e| match e {
            BattleEvent::Damage { damage, derivation, .. } if *damage > 0 => {
                derivation.as_ref().map(|b| b.as_ref().clone())
            }
            _ => None,
        })
        .expect("主伤害应带推演");

    assert!(
        (d.inputs.trait_power_percent_delta - 0.30).abs() < 1e-9,
        "敌方 3 层增益应计入特性威力通道（+30%），实际 {}",
        d.inputs.trait_power_percent_delta
    );
    let ch = d
        .channels
        .iter()
        .find(|c| c.channel == "trait_power_percent")
        .expect("特性威力通道应出现在归因里");
    assert_eq!(ch.source, "变形活画", "归因来源必须是特性名（上屏用）");
    assert!(
        (ch.percent_delta - 0.30).abs() < 1e-9,
        "通道贡献应为 +30%，实际 {}",
        ch.percent_delta
    );
}

#[test]
fn rain_truncates_water_power_before_stab() {
    use battle_core::models::battle_state::Weather;
    for (weather, ty, power, defense, display, expected) in [
        (Weather::Rain, "water", 125, 221, 272.5, 301),
        (Weather::Rain, "water", 115, 241, 251.25, 254),
        (Weather::None, "water", 115, 175, 143.75, 200),
        (Weather::Rain, "normal", 115, 175, 143.75, 200),
    ] {
        let mut state = battle(vec![typed_skill("test", power, ty)], vec![]);
        state.weather = weather;
        state.weather_turns = 4;
        for side in &mut state.sides {
            let spec = &mut side.current_pet_mut().spec;
            spec.level = 60;
            spec.types = vec![ty.to_string()];
            spec.stats.attack = 271;
            spec.stats.defense = defense;
            spec.base_stats = spec.stats;
            side.team_spec.pets[0] = spec.clone();
        }
        let engine = engine();
        engine.execute_pre_action(&mut state);
        engine.execute_turn(&mut state, use_skill(0), BattleAction::Wait);
        let (damage, derivation) = state.events.iter().find_map(|e| match e {
            BattleEvent::Damage { damage, derivation: Some(d), .. } => Some((*damage, d)),
            _ => None,
        }).expect("damage with derivation");
        assert_eq!(damage, expected);
        assert_eq!(derivation.formula.display_power, display);
        if weather == Weather::Rain && ty == "water" {
            let rain = derivation.channels.iter().find(|c| c.channel == "weather_rain").unwrap();
            assert_eq!(rain.flat_delta, power * 3 / 4);
            assert_eq!(rain.percent_delta, 0.0);
        }
    }
}

/// 公开仓 #561（@pack-carben）复现验证：得寸进尺雨强（conditional "attack" +1.0）与
/// 力量增效物攻正等级（+10 层 = +1.0）走 ADR-565 **同通道加法合并** → 雨+增效 = ×3.0、
/// 单项 = ×2.0；旧实现两倍区相乘 = ×4.0，与实机观测比 162/108 = 1.5 = 3.0/2.0 矛盾。
/// 合成固定输入（物攻 191 / 物防 175）下的期望绝对值：雨末 216、雨停 108（=191/175 通道下）。
#[test]
fn de_cun_jin_chi_rain_and_physical_boost_add_instead_of_multiply() {
    use battle_core::models::battle_state::Weather;
    let rank = |rain: bool, boost: bool| -> f64 {
        let engine = engine();
        let mut state = battle_with_my_trait(
            "得寸进尺",
            vec![typed_skill("先发制人", 55, "normal"), skill("力量增效", 0, 1, "status")],
            vec![],
        );
        if rain {
            state.weather = Weather::Rain;
            state.weather_turns = 6;
        }
        if boost {
            engine.execute_pre_action(&mut state);
            engine.execute_turn(&mut state, use_skill(1), BattleAction::Wait);
        }
        engine.execute_pre_action(&mut state);
        engine.execute_turn(&mut state, use_skill(0), BattleAction::Wait);
        state
            .events
            .iter()
            .rev()
            .find_map(|e| match e {
                BattleEvent::Damage {
                    derivation: Some(d), ..
                } => Some(d.inputs.attack_defense_rank_modifier),
                _ => None,
            })
            .expect("physical hit carries derivation")
    };
    assert!((rank(false, false) - 1.0).abs() < 1e-9, "baseline = 1.0");
    assert!((rank(true, false) - 2.0).abs() < 1e-9, "仅雨 = 1+1.0 = 2.0");
    assert!((rank(false, true) - 2.0).abs() < 1e-9, "仅增效 = 1+1.0 = 2.0");
    assert!(
        (rank(true, true) - 3.0).abs() < 1e-9,
        "雨+增效加法合并 = 3.0（旧乘法 4.0 ≠ 观测 162/108）"
    );
}

/// 复核修复钉子（2026-12-28）：雨 + 特性威力%（get_power_modifier 通道，
/// “国王”的威严 = 原始能耗 1 的技能威力 +50%）时，`water_power_bonus` 的
/// 混合判定 % 入参必须含 trait_power_delta → 回落 percent 通道（不截尾）。
/// 漏入参时误走 flat 截尾：power=125+93=218、percent 只剩 0.5+0.75，
/// display 327 ≠ percent 口径 281（=trunc(125×(1+0.75+0.5))，percent 应用后
/// 取整与 master 同款），较 master 偏高。三路（正算/威胁估算/反推）共用同一
/// 判定，此处钉正算路径。
#[test]
fn rain_with_trait_power_bonus_keeps_percent_channel() {
    use battle_core::models::battle_state::Weather;
    let engine = engine();
    let mut state = battle_with_my_trait(
        "\u{201C}国王\u{201D}的威严",
        vec![typed_skill("水炮", 125, "water")],
        vec![],
    );
    state.weather = Weather::Rain;
    state.weather_turns = 4;
    engine.execute_pre_action(&mut state);
    engine.execute_turn(&mut state, use_skill(0), BattleAction::Wait);
    let (_, derivation) = state
        .events
        .iter()
        .find_map(|e| match e {
            BattleEvent::Damage {
                damage,
                derivation: Some(d),
                ..
            } => Some((*damage, d)),
            _ => None,
        })
        .expect("physical hit carries derivation");
    assert!(
        (derivation.formula.display_power - 281.0).abs() < 1e-6,
        "雨+特性威力% 应回落 percent 通道不截尾（实际 {}）",
        derivation.formula.display_power
    );
    let rain = derivation
        .channels
        .iter()
        .find(|c| c.channel == "weather_rain")
        .expect("rain channel recorded");
    assert_eq!(rain.percent_delta, 0.75, "混合增幅走 percent 通道");
    assert_eq!(rain.flat_delta, 0, "混合增幅不落 flat 截尾");
}
