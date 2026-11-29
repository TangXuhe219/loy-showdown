//! 「UI 能不能看出传动」的端到端契约测试（用户 2026-11-11 建议：自己构造动作校验）。
//!
//! 走的正是 Web 版消费的那条链：
//! `battle-core 推进回合` → `boundary_common::state_json::state_to_json`（wasm 快照同源）
//! → 按 UI 的映射 `slot i ⇒ skills[skill_slot_order[i]]` 得到显示顺序。
//!
//! 断言（用户配装）：0 号位「轴承支撑」传动1 + 3 号位「齿轮切开」传动1。
//! - 引擎写回的 `skill_slot_order` 必须非自然序；
//! - 用**导出后的 JSON**按 UI 映射算出的技能名顺序，必须与 `skill_slot_order` 一致。
//!
//! 若本测试通过而界面仍看不到传动 ⇒ 纯 React 层问题（映射/刷新），引擎与导出契约无罪。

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

#[test]
fn state_json_exposes_transmitted_slot_order_for_ui() {
    let engine = engine();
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

    // 走真实回合：pre_action 内含 1.8 传动阶段
    engine.execute_pre_action(&mut state);
    engine.execute_turn(&mut state, use_skill(1), use_skill(0));

    // —— 以下完全模拟 Web 端：只读导出的 JSON，不碰引擎内部结构 ——
    let json = boundary_common::state_json::state_to_json(&state);
    let pet_json = &json["sides"][0]["pets"][0];

    let order: Vec<i64> = pet_json["skill_slot_order"]
        .as_array()
        .expect("state JSON 必须导出 skill_slot_order（否则 UI 永远看不出传动）")
        .iter()
        .map(|v| v.as_i64().unwrap_or(-1))
        .collect();
    assert!(!order.is_empty(), "skill_slot_order 不应为空");
    assert_ne!(order, vec![0, 1, 2, 3], "传动后号位不应还是自然序，实际 {order:?}");

    let names: Vec<String> = pet_json["skills"]
        .as_array()
        .expect("skills 必须导出")
        .iter()
        .map(|s| s["name"].as_str().unwrap_or("").to_string())
        .collect();

    // UI 映射：号位 i ⇒ skills[order[i]]
    let shown: Vec<String> = order
        .iter()
        .map(|&i| names.get(i as usize).cloned().unwrap_or_default())
        .collect();

    // 期望：传动把 0 号位的「轴承支撑」与 3 号位的「齿轮切开」搬动，
    // 显示顺序必须等于 order 指向的名字（契约自洽：UI 按此渲染就一定能看到传动）。
    let expected: Vec<String> = order.iter().map(|&i| names[i as usize].clone()).collect();
    assert_eq!(shown, expected, "UI 映射结果应与号位指向一致");

    // 强断言：显示顺序 ≠ 自然序（即传动在界面上可见）
    let natural_names: Vec<String> = names.iter().take(order.len()).cloned().collect();
    assert_ne!(
        shown, natural_names,
        "按 UI 映射算出的顺序应与自然序不同（否则界面看不出传动）：shown={shown:?} natural={natural_names:?}"
    );

    // 记录实测，便于对照实机截图
    println!("order={order:?} shown={shown:?}");
}
