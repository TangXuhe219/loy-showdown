//! 开局回合前传动（2026-11-11 用户口径）行为级验证。
//!
//! 用户实测：第 1 回合**选技能前**面板仍是自然序，打完才变 ⇒「第二回合才第一次传动」。
//! 引擎规则本就有「回合开始前的传动阶段」，但它被排在 `execute_pre_action`（选技能后）里。
//!
//! 本批修法：`battle_session::start`（wasm/FFI）开局调
//! `BattleEngine::apply_opening_transmission`（1.7+1.8 一次）并置位
//! `opening_transmission_applied`；首次 `execute_pre_action` 检测到即跳过两段传动（防双传）。
//!
//! 行为断言（不是数据断言）：
//! 1. 开局调用后号位 **≠ 自然序**（选技能前就能看到传动）；
//! 2. 首次 `execute_pre_action` 后号位**不变**（防双传生效）；
//! 3. 该回合 `execute_turn` 后传动继续滚动（后续回合正常）。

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

fn use_skill(i: usize) -> BattleAction {
    BattleAction::UseSkill {
        skill_index: i,
        use_resonance: false,
        skill_choice: None,
    }
}

fn battle() -> BattleState {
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
    BattleState::new(vec![side0, side1])
}

#[test]
fn opening_transmission_visible_before_first_selection() {
    let engine = engine();
    let mut state = battle();
    let natural = vec![0, 1, 2, 3];

    // ① 开局回合前传动（= battle_session::start 里那一步）
    engine.apply_opening_transmission(&mut state);
    let after_opening = state.sides[0].current_pet().skill_slot_order.clone();
    assert_ne!(
        after_opening, natural,
        "开局传动后选技能前就必须能看到换位，实际 {after_opening:?}"
    );
    assert!(state.opening_transmission_applied, "防双传标记应置位");

    // ② 首次 execute_pre_action：跳过两段传动（号位不变），其余阶段照常
    engine.execute_pre_action(&mut state);
    assert_eq!(
        state.sides[0].current_pet().skill_slot_order,
        after_opening,
        "首次回合前不得再次传动（防双传）"
    );
    assert!(!state.opening_transmission_applied, "标记应已复位（只跳一次）");

    // ③ 该回合打完：后续轮次传动照常滚动
    engine.execute_turn(&mut state, use_skill(1), use_skill(0));
    engine.execute_pre_action(&mut state);
    assert_ne!(
        state.sides[0].current_pet().skill_slot_order,
        after_opening,
        "第 2 回合传动应继续滚动"
    );
}

/// 不调用开局传动（直接构造状态的路径，如既有测试/self-play）⇒ 行为完全不变。
#[test]
fn direct_constructed_states_keep_old_behavior() {
    let engine = engine();
    let mut state = battle();
    let natural = vec![0, 1, 2, 3];
    engine.execute_pre_action(&mut state);
    assert_ne!(
        state.sides[0].current_pet().skill_slot_order,
        natural,
        "未走开局传动的路径：回合前传动照旧在 pre_action 里发生"
    );
}
