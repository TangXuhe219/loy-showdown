//! 防御技能基础冷却（2026-11-10 用户裁定）回归。
//!
//! ## 规则
//!
//! 「只要是『减伤』+『应对攻击』就是防御技能，防御技能使用后有 1 回合冷却」。
//! 文本反证：`壁垒` = 「减伤90%，应对攻击：**防御技能冷却-1**」——若防御技没有基础冷却，
//! 这条效果无对象可减。
//!
//! 冷却语义沿用 `add_skill_cooldown`：N 回合冷却 ⇒ 第 a 回合使用、第 a+N+1 回合可用；
//! 防御技 N=1 ⇒ **下一回合不可用**。
//!
//! ✅ 符合 L1-018（规则单点在引擎）/ L2-004（可脱离平台单测）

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

fn pet(id: &str, name: &str, skills: Vec<BattleSkillSpec>) -> (BattlePetSpec, PetBattleState) {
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
        types: vec!["normal".to_string()],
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
    let (my_spec, my_state) = pet("p1_0", "我方", my_skills);
    let (en_spec, en_state) = pet("p2_0", "敌方", enemy_skills);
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

/// 防御技能使用后挂 1 回合冷却（下一回合不可用）。
#[test]
fn defense_skill_gains_one_turn_cooldown() {
    let engine = engine();
    // 0 号位冰墙（防御）、1 号位撞击（攻击）
    let mut state = battle(
        vec![skill("冰墙", 0, 2, "defense"), skill("撞击", 40, 1, "physical")],
        vec![skill("敌撞", 40, 1, "physical")],
    );
    engine.execute_pre_action(&mut state);
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));

    let cd = state.sides[0].current_pet().skill_cooldowns.get("冰墙").copied().unwrap_or(0);
    assert_eq!(cd, 1, "防御技能使用后应挂 1 回合冷却，实际 {cd}");
    // 攻击技能不应因此被挂冷却
    let atk_cd = state.sides[0].current_pet().skill_cooldowns.get("撞击").copied().unwrap_or(0);
    assert_eq!(atk_cd, 0, "攻击技能无自带冷却，不应被挂冷却");
}

/// 攻击（非防御）技能不会被这条规则误伤：普通攻击使用后无冷却。
#[test]
fn attack_skill_has_no_cooldown() {
    let engine = engine();
    let mut state = battle(
        vec![skill("撞击", 40, 1, "physical"), skill("冰墙", 0, 2, "defense")],
        vec![skill("敌撞", 40, 1, "physical")],
    );
    engine.execute_pre_action(&mut state);
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));
    assert!(
        state.sides[0].current_pet().skill_cooldowns.is_empty(),
        "纯攻击技不应产生任何冷却，实际 {:?}",
        state.sides[0].current_pet().skill_cooldowns
    );
}

/// 壁垒应对成功 ⇒ 「防御技能冷却-1」⇒ 自身冷却回到 0（下回合仍可用）。
///
/// 这条同时反证「防御技有基础冷却」：若没有基础冷却，减 1 之后不可能是「从 1 变 0」的形态。
#[test]
fn barrier_counter_success_clears_own_cooldown() {
    let engine = engine();
    let mut state = battle(
        // 0 号位壁垒（防御，应对攻击）、1 号位撞击
        vec![skill("壁垒", 0, 2, "defense"), skill("撞击", 40, 1, "physical")],
        // 敌方用攻击技 ⇒ 触发防御的应对
        vec![skill("敌撞", 40, 1, "physical")],
    );
    engine.execute_pre_action(&mut state);
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));

    let countered = state.log.iter().any(|l| l.contains("应对成功"));
    assert!(countered, "防御技对攻击应判定应对成功；日志：{:#?}", state.log);
    let cd = state.sides[0].current_pet().skill_cooldowns.get("壁垒").copied().unwrap_or(0);
    assert_eq!(cd, 0, "壁垒应对成功应把自身防御冷却减到 0，实际 {cd}");
}

/// 行为级验证（2026-11-11 用户实测暴露的验证缺口）：冷却中的防御技能**提交会被拒绝**。
///
/// 之前的测试只验了「冷却表=1」，没验「用不了」——这正是用户还能连放的原因：
/// legal_action_generator 只过滤 AI 动作，人类提交路径没有消费方。
#[test]
fn cooldown_blocks_submission_on_human_path() {
    let engine = engine();
    let mut state = battle(
        vec![skill("冰墙", 0, 2, "defense"), skill("撞击", 40, 1, "physical")],
        vec![skill("敌撞", 40, 1, "physical")],
    );
    // 第 1 回合用冰墙 → 挂冷却
    engine.execute_pre_action(&mut state);
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));
    assert_eq!(state.sides[0].current_pet().skill_cooldowns.get("冰墙").copied(), Some(1));

    // 第 2 回合再提交冰墙 → 必须被拒绝（日志含「冷却中」）；
    // 回合末 tick 照常把冷却 1→0（第 3 回合恢复可用），被拒提交本身不得叠加。
    engine.execute_pre_action(&mut state);
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));
    assert!(
        state.log.iter().any(|l| l.contains("冷却中")),
        "提交冷却中的技能应被拒绝"
    );
    assert_eq!(
        state.sides[0].current_pet().skill_cooldowns.get("冰墙").copied(),
        None,
        "回合末递减 1→0 后键被移除（既有 retain 语义）；若为 2 说明被拒提交错误地叠加了冷却"
    );
}
