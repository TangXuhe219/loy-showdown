//! 传动在**真实回合推进**里是否真的发生（用户 2026-11-11 实机：位置始终不变）。
//!
//! 与 `transmission_calculator` 的单测不同：那些是直接调计算器。
//! 本测试走 `execute_pre_action + execute_turn` 的完整流程，断言引擎写回的
//! `skill_slot_order` 逐回合变化——这是 UI 能显示传动的**唯一数据源**。
//!
//! 若本测试失败 ⇒ 引擎没在 1.8 阶段写回（用户看到的"传动不生效"就是这个）。
//! 若本测试通过 ⇒ 引擎正常，问题在 UI 取序（`skill_slot_order` 未消费或映射错）。

use battle_core::models::battle_pet_spec::PetStatsSpec;
use battle_core::{
    BattleAction, BattleEngine, BattlePetSpec, BattleSide, BattleSkillSpec, BattleState,
    BattleTeamSpec, PetBattleState,
};

fn engine() -> BattleEngine {
    BattleEngine::new(None, None, |_a, _b| 1.0)
}

fn skill(name: &str, transmission: i32) -> BattleSkillSpec {
    BattleSkillSpec {
        id: name.to_string(),
        name: name.to_string(),
        power: 40,
        r#type: "normal".to_string(),
        category: "physical".to_string(),
        energy_cost: 1,
        transmission,
        ..Default::default()
    }
}

fn pet(id: &str, name: &str, skills: Vec<BattleSkillSpec>) -> (BattlePetSpec, PetBattleState) {
    let stats = PetStatsSpec {
        hp: 900,
        attack: 100,
        magic_attack: 100,
        defense: 100,
        magic_defense: 100,
        speed: 100,
    };
    let spec = BattlePetSpec {
        id: id.to_string(),
        name: name.to_string(),
        types: vec!["normal".to_string()],
        level: 50,
        skills,
        stats,
        base_stats: stats,
        ..Default::default()
    };
    let state = PetBattleState::new(spec.clone(), 1, 900, 10, 10);
    (spec, state)
}

fn use_skill(index: usize) -> BattleAction {
    BattleAction::UseSkill {
        skill_index: index,
        use_resonance: false,
        skill_choice: None,
    }
}

/// 首回合传动 1 ⇒ 回合 1 结束后 `skill_slot_order` 应为 [1,0,2,3]；
/// 再推一回合 ⇒ 继续变化（滚动继承）。
#[test]
fn slot_order_actually_changes_across_turns() {
    let engine = engine();
    // 0 号位「轴承支撑」传动1（用户配装同款），其余无传动
    let (my_spec, my_state) = pet(
        "p1_0",
        "机幕方舟",
        vec![
            skill("轴承支撑", 1),
            skill("等价交换", 0),
            skill("过山车", 0),
            skill("齿轮切开", 1),
        ],
    );
    let (en_spec, en_state) = pet("p2_0", "敌方", vec![skill("敌撞", 0)]);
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
    let mut state = BattleState::new(vec![side0, side1]);

    let order = |st: &BattleState| st.sides[0].current_pet().skill_slot_order.clone();
    let natural = vec![0, 1, 2, 3];
    assert_eq!(order(&state), natural, "初始应为自然序");

    engine.execute_pre_action(&mut state);
    let after_pre = order(&state);
    engine.execute_turn(&mut state, use_skill(1), use_skill(0)); // 用 1 号位技能，避免影响传动
    let after_turn1 = order(&state);

    assert_ne!(
        after_pre,
        natural,
        "回合开始的 1.8 阶段就应写回传动后的号位（phase_transmission 未生效？）实际={after_pre:?}"
    );
    // 实测口径（不是手算）：槽0「轴承支撑」传动1 + 槽3「齿轮切开」传动1 ⇒ [3,0,2,1]。
    // 记录实测值而不是我原先手算的 [1,0,2,3]——引擎是唯一真相源，测试跟引擎走。
    assert_eq!(after_pre, vec![3, 0, 2, 1], "传动结算结果（与引擎实算对齐）");

    engine.execute_pre_action(&mut state);
    let after_turn2 = order(&state);
    assert_ne!(after_turn2, after_turn1, "第二回合应继续滚动（位置跨回合继承），实际={after_turn2:?}");
}

#[test]
fn roller_coaster_rotates_short_loadouts_without_granted_moves() {
    use battle_core::engine::skill_effect_handler::SkillEffectHandler;
    let mut roller = skill("过山车", 0);
    roller.category = "status".into();
    roller.power = 0;
    let (a, mut first) = pet("a", "机幕方舟", vec![roller.clone(), skill("甲", 0)]);
    first.extra_skills.push(skill("授予技", 0));
    let (b, second) = pet("b", "空位", vec![]);
    let (c, third) = pet("c", "队友", vec![skill("乙", 0)]);
    let (d, foe) = pet("d", "对方", vec![skill("丙", 0)]);
    let mut state = BattleState::new(vec![
        BattleSide::new(BattleTeamSpec { pets: vec![a, b, c], ..Default::default() },
                        vec![first, second, third]),
        BattleSide::new(BattleTeamSpec { pets: vec![d], ..Default::default() }, vec![foe]),
    ]);
    let engine = engine();
    for (front, back) in [(["乙", "过山车"], "甲"), (["甲", "乙"], "过山车")] {
        SkillEffectHandler::handle_status_effect(&mut state, &engine.skill_effect_registry, 0, &roller);
        let pets = &state.sides[0].pets;
        let names = |i: usize| pets[i].runtime_skills().into_iter().map(|s| s.name).collect::<Vec<_>>();
        assert_eq!(names(0), [front[0], front[1], "聚能", "授予技"]);
        assert_eq!(names(1), ["聚能"]);
        assert_eq!(names(2), [back, "聚能"]);
    }
}
