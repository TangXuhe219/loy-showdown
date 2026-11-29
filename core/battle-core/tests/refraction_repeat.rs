//! 折射（7060130）二次施放是否仍然上 buff —— 用户 2026-11-10 实机反馈复现。
//!
//! 现象：用户观察「第二次施放折射后，buff 图标数字没有变化」。
//! 本测试直接对引擎下判断：连续两次施放后，我方能力等级 buff 层数是否增长。
//!
//! 判读：
//! - 层数增长 ⇒ 引擎正常，问题在**呈现**（图标/层数没刷新）；
//! - 层数不增长 ⇒ 引擎缺陷，继续查 `apply_buff` 的叠加上限或派发守卫。

use battle_core::models::battle_pet_spec::PetStatsSpec;
use battle_core::{
    BattleAction, BattleEngine, BattlePetSpec, BattleSide, BattleSkillSpec, BattleState,
    BattleTeamSpec, PetBattleState,
};

fn engine() -> BattleEngine {
    BattleEngine::new(None, None, |_a, _b| 1.0)
}

fn skill(name: &str, power: i32, cost: i32, ty: &str, category: &str) -> BattleSkillSpec {
    BattleSkillSpec {
        id: name.to_string(),
        name: name.to_string(),
        power,
        r#type: ty.to_string(),
        category: category.to_string(),
        energy_cost: cost,
        counter_type: "none".to_string(),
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

/// 折射 + 一个光系技能（光→魔攻+3层/次）。连放两次，看魔攻层数是否翻倍。
#[test]
fn refraction_applies_buffs_twice() {
    let engine = engine();
    let (my_spec, my_state) = pet(
        "p1_0",
        "我方",
        vec![
            skill("折射", 60, 4, "phantom", "magical"),
            skill("圣光弹", 40, 1, "light", "magical"),
        ],
    );
    let (en_spec, en_state) = pet("p2_0", "敌方", vec![skill("敌撞", 30, 1, "normal", "physical")]);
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

    let magic_attack_stacks = |st: &BattleState| -> i32 {
        st.sides[0]
            .current_pet()
            .buffs
            .iter()
            .find(|(k, _)| format!("{:?}", k).contains("MagicAttack"))
            .map(|(_, e)| e.stacks)
            .unwrap_or(0)
    };

    engine.execute_pre_action(&mut state);
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));
    let after_first = magic_attack_stacks(&state);

    engine.execute_pre_action(&mut state);
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));
    let after_second = magic_attack_stacks(&state);

    assert!(
        after_first > 0,
        "第一次施放折射应给魔攻 buff（光系携带），实际 {after_first}；日志：{:#?}",
        state.log
    );
    assert!(
        after_second > after_first,
        "第二次施放折射应继续叠层（引擎若在此不增长即缺陷）：第一次={after_first} 第二次={after_second}"
    );
}
