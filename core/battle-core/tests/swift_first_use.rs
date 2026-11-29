//! 起飞加速 / 相争「本场战斗首次使用的技能获得迅捷」回归（2026-11-07 · CORR-BATTLE-060）。
//!
//! 报障原话（群友，2026-11-07）：「高脚鹬首领化风隐没做适配，没有办法迅捷风隐」。
//! 根因：两条特性旧实现都只有「先手+1」（相争更是无条件全技能 +1），**没有任何
//! 迅捷通道**；风隐 `is_swift=false`，只能靠特性授予 ⇒ 永远进不了换入自动释放。
//!
//! 用户口径（2026-11-07）：「第一次用过后永久带迅捷」——首次**使用**该技能后，
//! 该技能整场带 `permanent_swift_granted`；此后每次主动换入都由 `check_swift`
//! 自动释放（可多次，释放不消费永久标记）。
//!
//! 端到端覆盖：首次换入不触发（尚未用过）→ 使用风隐（授予永久迅捷 + 风隐自身
//! 双方脱离）→ 再次主动换入 → 引擎自动释放风隐并记日志。
//!
//! ✅ 符合 L1-003（业务下沉 Rust Core）、L1-018（规则单一真相源 = 引擎）、
//!    L2-004（可脱离平台单测）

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

fn skill(name: &str, category: &str, energy_cost: i32, priority: i32) -> BattleSkillSpec {
    BattleSkillSpec {
        id: name.to_string(),
        name: name.to_string(),
        power: if category == "status" { 0 } else { 50 },
        r#type: "flying".to_string(),
        category: category.to_string(),
        energy_cost,
        priority,
        ..Default::default()
    }
}

fn pet(name: &str, trait_name: Option<&str>, skills: Vec<BattleSkillSpec>) -> PetBattleState {
    let spec = BattlePetSpec {
        id: name.to_string(),
        name: name.to_string(),
        types: vec!["flying".to_string()],
        level: 60,
        trait_name: trait_name.map(|s| s.to_string()),
        skills,
        stats: PetStatsSpec {
            // HP 拉高：避免被对方普通攻击两下打死而中断「首次使用 → 再换入」链路
            hp: 500,
            attack: 100,
            magic_attack: 100,
            defense: 100,
            magic_defense: 100,
            speed: 100,
        },
        ..Default::default()
    };
    PetBattleState::new(spec, 0, 500, 10, 10)
}

/// side0：0=先锋(首发) / 1=高脚鹬(起飞加速，带风隐) / 2=替补；
/// side1：三只靶子（供风隐「双方脱离」各自换人）。
fn make_state(trait_name: &str) -> BattleState {
    let normal = || skill("普通攻击", "physical", 2, 0);
    let feng_yin = || skill("风隐", "status", 1, -1);
    BattleState {
        sides: vec![
            BattleSide {
                pets: vec![
                    pet("p0_先锋", None, vec![normal()]),
                    pet("p0_高脚鹬", Some(trait_name), vec![normal(), feng_yin()]),
                    pet("p0_替补", None, vec![normal()]),
                ],
                current_idx: 0,
                lives: 4,
                ..Default::default()
            },
            BattleSide {
                pets: vec![
                    pet("p1_先锋", None, vec![normal()]),
                    pet("p1_替补", None, vec![normal()]),
                    pet("p1_替补2", None, vec![normal()]),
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

fn switch_to(pet_index: usize) -> BattleAction {
    BattleAction::SwitchPet {
        pet_index,
        use_resonance: false,
    }
}

fn run_swift_report_scenario(trait_name: &str) {
    let mut state = make_state(trait_name);
    let engine = engine();

    // ── 第 1 回合：主动换入高脚鹬。此时它本场还没用过技能 ⇒ 不触发迅捷。
    engine.execute_turn(&mut state, switch_to(1), use_skill(0));
    assert_eq!(state.sides[0].current_idx, 1, "应完成主动换人");
    let pet = state.sides[0].current_pet();
    assert!(
        pet.released_swift_skill_names.is_empty(),
        "尚未使用过任何技能 ⇒ 不得凭空触发迅捷，实际 released={:?}",
        pet.released_swift_skill_names
    );
    assert!(
        pet.skill_overrides.is_empty() && pet.permanent_swift_skill_names.is_empty(),
        "尚未使用过技能 ⇒ 不得有迅捷授予，实际 overrides={:?} permanent={:?}",
        pet.skill_overrides,
        pet.permanent_swift_skill_names
    );

    // ── 第 2 回合：用风隐（本场首次使用的技能）⇒ 永久获得迅捷；
    //    风隐自身效果「敌方和自己均脱离」会把高脚鹬换下场。
    engine.execute_turn(&mut state, use_skill(1), use_skill(0));
    let highleg = &state.sides[0].pets[1];
    assert!(
        highleg.permanent_swift_skill_names.contains("风隐"),
        "本场首次使用的技能「风隐」应获得永久迅捷，实际 permanent={:?} trait={:?} buffs={:?} log={:?}",
        highleg.permanent_swift_skill_names,
        highleg.spec.trait_name,
        highleg.trait_buffs,
        state.log
    );
    assert!(
        !highleg
            .skill_overrides
            .get("风隐")
            .map(|o| o.is_swift_granted)
            .unwrap_or(false),
        "不得写成一次性授予（会被 check_swift 消费掉，之后不再迅捷）"
    );
    assert_ne!(
        state.sides[0].current_idx, 1,
        "风隐「敌方和自己均脱离」应把高脚鹬换下场"
    );

    // ── 第 3 回合：再次主动换入高脚鹬 ⇒ 永久迅捷生效，引擎自动释放风隐。
    engine.execute_turn(&mut state, switch_to(1), use_skill(0));
    assert_eq!(state.sides[0].current_idx, 1, "应再次换入高脚鹬");
    let pet = state.sides[0].current_pet();
    assert!(
        pet.released_swift_skill_names.contains("风隐"),
        "永久迅捷应在换入当回合自动释放风隐，实际 released={:?}",
        pet.released_swift_skill_names
    );
    assert!(
        state
            .log
            .iter()
            .any(|l| l.contains("触发迅捷") && l.contains("风隐")),
        "日志应记录「触发迅捷：风隐」，实际日志：{:?}",
        state.log
    );
    assert!(
        pet.permanent_swift_skill_names.contains("风隐"),
        "永久标记不得因释放被消费"
    );
}

/// 起飞加速（高脚鹬本体）端到端：首次使用风隐后，再次换入自动释放风隐。
#[test]
fn qi_fei_jia_su_releases_feng_yin_after_first_use() {
    run_swift_report_scenario("起飞加速");
}

/// 相争（首领化形态 高帽鹬者）共用同一授予通道。
#[test]
fn xiang_zheng_releases_feng_yin_after_first_use() {
    run_swift_report_scenario("相争");
}
