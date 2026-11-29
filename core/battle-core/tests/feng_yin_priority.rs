//! 风隐（priority -1）与「脱离方避免被攻击」的结算顺序回归（2026-11-07 · CORR-BATTLE-060 连带项）。
//!
//! 报障原话（2026-11-07 实机）：「高脚鹬首领化第一回合风隐（此时没有先手+1 抵消风隐的 -1，
//! 应该是 -1 必定后手），对面用攻击技能，打到的应该是高脚鹬，但实机打到我方后来切上来的人」。
//!
//! 结论：这是旧实现「相争无条件给全部技能 +1」的**连带现象**——风隐 -1 被抬成 0 后按速度序
//! 先手（高脚鹬速度高），先执行脱离再吃对方技能，攻击自然落到新换上场的精灵。修正后
//! （+1 只作用于迅捷技能）两条用例分别锁定：
//! 1. 风隐未获迅捷 ⇒ priority -1 必后手 ⇒ 对方攻击**先打高脚鹬**，脱离在其后，替补不掉血；
//! 2. 风隐已获永久迅捷 + 相争 ⇒ -1+1=0 ⇒ 按速度先手脱离 ⇒ 对方攻击落到**新换上场的精灵**
//!    （引擎设计「脱离方避免被攻击」，见 `skill_phase_resolver` 步骤 5.5）。
//!
//! ✅ 符合 L1-003 / L1-018（规则真源 = 引擎）、L2-004（可脱离平台单测）

use battle_core::abilities::{TraitAwareHooks, TraitRegistry};
use battle_core::models::battle_pet_spec::PetStatsSpec;
use battle_core::{
    BattleAction, BattleEngine, BattlePetSpec, BattleSide, BattleSkillSpec, BattleState,
    PetBattleState,
};

fn engine() -> BattleEngine {
    BattleEngine::new(
        Some(Box::new(TraitAwareHooks::new(
            TraitRegistry::default_registry(),
        ))),
        None,
        |_, _| 1.0,
    )
}

fn skill(name: &str, category: &str, cost: i32, priority: i32, power: i32) -> BattleSkillSpec {
    BattleSkillSpec {
        id: name.to_string(),
        name: name.to_string(),
        power,
        r#type: "flying".to_string(),
        category: category.to_string(),
        energy_cost: cost,
        priority,
        ..Default::default()
    }
}

fn pet(
    name: &str,
    trait_name: Option<&str>,
    speed: i32,
    skills: Vec<BattleSkillSpec>,
) -> PetBattleState {
    let spec = BattlePetSpec {
        id: name.to_string(),
        name: name.to_string(),
        types: vec!["flying".to_string()],
        level: 60,
        trait_name: trait_name.map(|s| s.to_string()),
        skills,
        stats: PetStatsSpec {
            hp: 500,
            attack: 100,
            magic_attack: 100,
            defense: 100,
            magic_defense: 100,
            speed,
        },
        ..Default::default()
    };
    PetBattleState::new(spec, 0, 500, 10, 10)
}

/// side0：高脚鹬（相争，风隐，速度 200）+ 替补；side1：敌方（普通攻击，速度 50）+ 替补。
fn make_state() -> BattleState {
    BattleState {
        sides: vec![
            BattleSide {
                pets: vec![
                    pet(
                        "高脚鹬",
                        Some("相争"),
                        200,
                        vec![skill("风隐", "status", 1, -1, 0)],
                    ),
                    pet(
                        "我方替补",
                        None,
                        100,
                        vec![skill("普通攻击", "physical", 2, 0, 50)],
                    ),
                ],
                current_idx: 0,
                lives: 4,
                ..Default::default()
            },
            BattleSide {
                pets: vec![
                    pet("敌方", None, 50, vec![skill("普通攻击", "physical", 2, 0, 50)]),
                    pet(
                        "敌方替补",
                        None,
                        50,
                        vec![skill("普通攻击", "physical", 2, 0, 50)],
                    ),
                ],
                current_idx: 0,
                lives: 4,
                ..Default::default()
            },
        ],
        turn: 1,
        natural_round: 1,
        ..Default::default()
    }
}

fn use_skill(skill_index: usize) -> BattleAction {
    BattleAction::UseSkill {
        skill_index,
        use_resonance: false,
        skill_choice: None,
    }
}

/// 风隐未获迅捷（本场第一次使用）⇒ priority -1 必后手：
/// 对方攻击先结算并命中**高脚鹬本体**；随后风隐才执行脱离，替补不吃伤害。
#[test]
fn feng_yin_minus_one_acts_last_so_attack_hits_its_user() {
    let mut state = make_state();
    engine().execute_turn(&mut state, use_skill(0), use_skill(0));

    let highleg = &state.sides[0].pets[0];
    assert!(
        highleg.permanent_swift_skill_names.contains("风隐"),
        "首次使用风隐应已授予永久迅捷，实际 {:?}",
        highleg.permanent_swift_skill_names
    );
    assert_eq!(
        highleg.current_hp, 444,
        "priority -1 ⇒ 敌方普通攻击先命中高脚鹬本体，实际 HP={} log={:?}",
        highleg.current_hp, state.log
    );
    assert_eq!(
        state.sides[0].pets[1].current_hp, 500,
        "替补在敌方出手时尚未上场，不应掉血（旧实现 +1 时会出现此错位）"
    );
    assert_eq!(
        state.sides[0].current_idx, 1,
        "风隐结算后高脚鹬应脱离换人"
    );
}

/// 风隐已获永久迅捷 + 相争 +1 ⇒ 净先手 0（速度优先）⇒ 先脱离再吃技能：
/// 敌方攻击落到**新换上场的精灵**（引擎设计「脱离方避免被攻击」）。
#[test]
fn feng_yin_with_swift_and_plus_one_avoids_the_attack() {
    let mut state = make_state();
    // 模拟「本场已用过风隐」：永久迅捷已在技能身份层
    state.sides[0].pets[0]
        .permanent_swift_skill_names
        .insert("风隐".to_string());

    engine().execute_turn(&mut state, use_skill(0), use_skill(0));

    assert_eq!(
        state.sides[0].pets[0].current_hp, 500,
        "迅捷风隐（-1+1=0，速度 200 先手）应先脱离，本体不吃伤害"
    );
    assert_eq!(
        state.sides[0].pets[1].current_hp, 444,
        "敌方攻击应落到新换上场的替补（脱离方避免被攻击），实际 HP={} log={:?}",
        state.sides[0].pets[1].current_hp,
        state.log
    );
    assert_eq!(state.sides[0].current_idx, 1);
}
