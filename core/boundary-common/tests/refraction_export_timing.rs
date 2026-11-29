//! 折射「慢一拍」定位（用户 2026-11-11：第一次不显示、第二次才显示第一次的量）。
//!
//! 只看**导出的 state JSON**（= Web 端消费的那份），逐步断言：
//! - 第 1 次折射结算后，buff 是否已经出现在 JSON 里（若否 ⇒ 引擎/导出时序问题）；
//! - 第 2 次后是否继续叠加（若第 1 次就有、第 2 次不增 ⇒ 叠加问题）。
//!
//! 三种可能结局对应三条修法：
//! 1. 第 1 次 JSON 就没有 → 导出发生在效果之前（时序）；
//! 2. 第 1 次有、第 2 次不增 → 叠加被拦（上限/覆盖）；
//! 3. 两次都对 → 纯 React 刷新问题（页面拿到新快照但没重算）。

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
        ..Default::default()
    }
}

fn pet(id: &str, name: &str, skills: Vec<BattleSkillSpec>) -> (BattlePetSpec, PetBattleState) {
    let stats = PetStatsSpec {
        hp: 1200,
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
    let state = PetBattleState::new(spec.clone(), 1, 1200, 10, 10);
    (spec, state)
}

fn use_skill(i: usize) -> BattleAction {
    BattleAction::UseSkill {
        skill_index: i,
        use_resonance: false,
        skill_choice: None,
    }
}

/// 从导出的 state JSON 里读「魔攻」类 buff 的层数（UI 就是从这里渲染图标的）。
fn magic_attack_stacks_from_json(json: &serde_json::Value) -> i64 {
    let pets = json["sides"][0]["pets"].as_array().cloned().unwrap_or_default();
    let pet = &pets[0];
    for key in ["buffs", "permanent_buffs"] {
        if let Some(list) = pet[key].as_array() {
            for b in list {
                let k = b["key"].as_str().unwrap_or("");
                let disp = b["display"].as_str().unwrap_or("");
                if k.to_lowercase().contains("magicattack") || disp.contains("魔攻") {
                    return b["stacks"].as_i64().unwrap_or(0);
                }
            }
        }
    }
    0
}

#[test]
fn refraction_buff_visible_in_json_after_first_cast() {
    let engine = engine();
    let (my_spec, my_state) = pet(
        "p1_0",
        "彩虹独角兽",
        vec![
            skill("折射", 50, 4, "phantom", "magical"),
            skill("圣光弹", 40, 1, "light", "magical"),
        ],
    );
    let (en_spec, en_state) = pet("p2_0", "敌方", vec![skill("敌撞", 20, 1, "normal", "physical")]);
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

    engine.execute_pre_action(&mut state);
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));
    let after_1 = magic_attack_stacks_from_json(&boundary_common::state_json::state_to_json(&state));

    engine.execute_pre_action(&mut state);
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));
    let after_2 = magic_attack_stacks_from_json(&boundary_common::state_json::state_to_json(&state));

    println!("after_1={after_1} after_2={after_2}");
    assert!(
        after_1 > 0,
        "第 1 次折射结算后，导出的 JSON 里就应有魔攻 buff（否则 UI 必然『慢一拍』）：after_1={after_1}"
    );
    assert!(
        after_2 > after_1,
        "第 2 次折射应继续叠加：after_1={after_1} after_2={after_2}"
    );
}
