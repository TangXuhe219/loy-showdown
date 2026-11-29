//! 溶解扩散/溶解腐蚀（千棘盔族特性）回归（2026-10-14 用户实机报「甩水没挂毒」根修）。
//!
//! 官方文本（CORR-BATTLE-003 语义真源）：「每携带 1 个毒系技能进入战斗，
//! **水系技能**使敌方获得 1 层中毒」（腐蚀版每技能 2 层）。
//!
//! 旧实现双 bug：①入场立即给敌方挂毒（文本限定水系技能触发）；②水系命中时读的
//! trait_buff 从未写入（恒 0）→ 水系技能永不挂毒。本文件锁定修复后语义：
//! - 入场**不**施加中毒（敌方 0 层）；
//! - 携带毒系技能数 N + 水系技能命中 → 敌方获得 N 层（腐蚀版 N×2）；
//! - 非水系技能命中不触发。
//!
//! ✅ 符合 L1-018（官方文本=语义真源）、L2-004（引擎单测独立于平台）

use battle_core::models::battle_pet_spec::PetStatsSpec;
use battle_core::{
    BattleAction, BattleEngine, BattlePetSpec, BattleSide, BattleSkillSpec, BattleState,
    BattleTeamSpec, PetBattleState,
};

fn engine() -> BattleEngine {
    BattleEngine::new(None, None, |_a, _b| 1.0)
}

fn typed_skill(name: &str, type_: &str, power: i32) -> BattleSkillSpec {
    BattleSkillSpec {
        id: name.to_string(),
        name: name.to_string(),
        power,
        r#type: type_.to_string(),
        category: "magical".to_string(),
        energy_cost: 1,
        ..Default::default()
    }
}

fn pet(id: &str, trait_name: Option<&str>, skills: Vec<BattleSkillSpec>) -> (BattlePetSpec, PetBattleState) {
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
        name: id.to_string(),
        types: vec!["water".to_string()],
        level: 50,
        trait_name: trait_name.map(|s| s.to_string()),
        skills,
        stats,
        base_stats: stats,
        ..Default::default()
    };
    let state = PetBattleState::new(spec.clone(), 1, 600, 10, 10);
    (spec, state)
}

fn build_state(attacker_trait: &str, attacker_skills: Vec<BattleSkillSpec>) -> BattleState {
    let (my_spec, my_state) = pet("攻击方", Some(attacker_trait), attacker_skills);
    let (en_spec, en_state) = pet("防守方", None, vec![typed_skill("撞击", "normal", 10)]);
    let side0 = BattleSide::new(
        BattleTeamSpec { player_id: "p1".into(), player_name: "p1".into(), pets: vec![my_spec], ..Default::default() },
        vec![my_state],
    );
    let side1 = BattleSide::new(
        BattleTeamSpec { player_id: "p2".into(), player_name: "p2".into(), pets: vec![en_spec], ..Default::default() },
        vec![en_state],
    );
    BattleState::new(vec![side0, side1])
}

fn use_skill(index: usize) -> BattleAction {
    BattleAction::UseSkill { skill_index: index, use_resonance: false, skill_choice: None }
}

fn enemy_poison_stacks(state: &BattleState) -> i32 {
    state.sides[1]
        .current_pet()
        .status_effects
        .iter()
        .find(|e| matches!(e.r#type, battle_core::models::status_effect::StatusType::Poison))
        .map(|e| e.stacks)
        .unwrap_or(0)
}

#[test]
fn rong_jie_kuo_san_entry_does_not_poison() {
    let mut state = build_state(
        "溶解扩散",
        vec![
            typed_skill("毒雾", "poison", 20),
            typed_skill("毒刺", "poison", 30),
            typed_skill("甩水", "water", 30),
        ],
    );
    let engine = engine();
    engine.execute_pre_action(&mut state);
    // 首回合入场（EntryType::Initial）只统计毒技数，不施加中毒（官方文本）
    assert_eq!(enemy_poison_stacks(&state), 0, "入场不得给敌方挂毒");
}

#[test]
fn rong_jie_kuo_san_water_skill_applies_poison_per_carried_poison_skill() {
    let mut state = build_state(
        "溶解扩散",
        vec![
            typed_skill("毒雾", "poison", 20),
            typed_skill("毒刺", "poison", 30),
            typed_skill("甩水", "water", 30),
        ],
    );
    let engine = engine();
    engine.execute_pre_action(&mut state);
    // 我方（速度同值随机先后手——用攻击技能互打不影响断言：防守方 normal 技不触发其无特性）
    engine.execute_turn(&mut state, use_skill(2), use_skill(0));
    assert_eq!(
        enemy_poison_stacks(&state),
        2,
        "携带 2 个毒系技能 + 水系技能命中 → 敌方 2 层中毒；日志：{:#?}",
        state.log
    );
}

#[test]
fn rong_jie_kuo_san_non_water_skill_does_not_apply_poison() {
    let mut state = build_state(
        "溶解扩散",
        vec![
            typed_skill("毒雾", "poison", 20),
            typed_skill("火苗", "fire", 30),
        ],
    );
    let engine = engine();
    engine.execute_pre_action(&mut state);
    engine.execute_turn(&mut state, use_skill(1), use_skill(0));
    assert_eq!(enemy_poison_stacks(&state), 0, "非水系技能（火苗）命中不触发中毒");
}

#[test]
fn rong_jie_kuo_san_without_poison_skills_never_poisons() {
    let mut state = build_state(
        "溶解扩散",
        vec![typed_skill("甩水", "water", 30), typed_skill("火苗", "fire", 20)],
    );
    let engine = engine();
    engine.execute_pre_action(&mut state);
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));
    assert_eq!(enemy_poison_stacks(&state), 0, "未携带毒系技能 → 水系命中也无中毒");
}

#[test]
fn rong_jie_fu_shi_water_skill_applies_double_layers() {
    let mut state = build_state(
        "溶解腐蚀",
        vec![
            typed_skill("毒雾", "poison", 20),
            typed_skill("甩水", "water", 30),
        ],
    );
    let engine = engine();
    engine.execute_pre_action(&mut state);
    assert_eq!(enemy_poison_stacks(&state), 0, "入场不挂毒（腐蚀版同口径）");
    engine.execute_turn(&mut state, use_skill(1), use_skill(0));
    assert_eq!(
        enemy_poison_stacks(&state),
        2,
        "腐蚀版：1 毒技 × 2 层 = 2 层；日志：{:#?}",
        state.log
    );
}

#[test]
fn rong_jie_reentry_does_not_double_stacks() {
    // 重复入场（换下再上）计数覆写不叠加：1 毒技 → 水系命中恒 1 层
    let (my_spec, my_state) = pet(
        "攻击方",
        Some("溶解扩散"),
        vec![typed_skill("毒雾", "poison", 20), typed_skill("甩水", "water", 30)],
    );
    let (b_spec, b_state) = pet("替补", None, vec![typed_skill("撞击", "normal", 10)]);
    let (en_spec, en_state) = pet("防守方", None, vec![typed_skill("撞击", "normal", 10)]);
    let side0 = BattleSide::new(
        BattleTeamSpec { player_id: "p1".into(), player_name: "p1".into(), pets: vec![my_spec, b_spec], ..Default::default() },
        vec![my_state, b_state],
    );
    let side1 = BattleSide::new(
        BattleTeamSpec { player_id: "p2".into(), player_name: "p2".into(), pets: vec![en_spec], ..Default::default() },
        vec![en_state],
    );
    let mut state = BattleState::new(vec![side0, side1]);
    let engine = engine();
    engine.execute_pre_action(&mut state);
    // 换下（上替补）再换回（换人流程由 SwitchPhase 驱动，此处直接驱动两个回合的换人动作）
    engine.execute_turn(&mut state, BattleAction::SwitchPet { pet_index: 1, use_resonance: false }, use_skill(0));
    engine.execute_turn(&mut state, BattleAction::SwitchPet { pet_index: 0, use_resonance: false }, use_skill(0));
    // 再用水系技能：计数应为覆写后的 1（非叠加 2）
    engine.execute_turn(&mut state, use_skill(1), use_skill(0));
    assert_eq!(
        enemy_poison_stacks(&state),
        1,
        "重复入场计数覆写（1 毒技恒 1 层，不叠加）；日志：{:#?}",
        state.log
    );
}
