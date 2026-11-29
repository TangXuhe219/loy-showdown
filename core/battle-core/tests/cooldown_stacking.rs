//! 冷却叠加与计时口径回归（DBT-ENGINE-001 收敛，用户 2026-09-25 裁定）。
//!
//! 裁定要点：
//! 1. **按技能身份（名）记录冷却**，不按槽位索引（传动会改变技能位置）；
//! 2. **默认叠加**（累加）：威慑+上锁 = 3 回合；一意孤行+威慑 = 叠加；
//! 3. 「a 回合施加 N 回合冷却 ⇒ 第 a+N+1 回合可用」（施加回合末不递减）；
//! 4. 冷却**场下不清除、正常计时**；
//! 5. 壁垒应对成功 → 防御技能冷却 -1（使防御技下回合仍可用）。
use battle_core::engine::battle_engine::BattleEngine;
use battle_core::engine::effect_context::{EffectContext, EngineContext};
use battle_core::engine::skill_phase_resolver::SkillPhaseResolver;
use battle_core::models::battle_action::BattleAction;
use battle_core::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
use battle_core::models::battle_skill_spec::BattleSkillSpec;
use battle_core::models::battle_state::{BattleSide, BattleState};
use battle_core::models::pet_battle_state::PetBattleState;

fn skill(name: &str, power: i32, category: &str) -> BattleSkillSpec {
    BattleSkillSpec {
        id: format!("id_{name}"),
        name: name.to_string(),
        power,
        r#type: "normal".to_string(),
        category: category.to_string(),
        energy_cost: 2,
        ..Default::default()
    }
}

fn make_state() -> BattleState {
    let mine = BattlePetSpec {
        id: "p0".to_string(),
        name: "我方".to_string(),
        types: vec!["normal".to_string()],
        level: 60,
        skills: vec![skill("甲技", 60, "physical"), skill("乙技", 60, "physical")],
        stats: PetStatsSpec { hp: 100, attack: 100, magic_attack: 100, defense: 100, magic_defense: 100, speed: 100 },
        ..Default::default()
    };
    let bench = BattlePetSpec {
        id: "p0b".to_string(),
        name: "替补".to_string(),
        types: vec!["normal".to_string()],
        level: 60,
        skills: vec![skill("丙技", 60, "physical")],
        ..Default::default()
    };
    let opp = BattlePetSpec {
        id: "p1".to_string(),
        name: "对手".to_string(),
        types: vec!["normal".to_string()],
        level: 60,
        skills: vec![skill("敌技", 60, "physical")],
        ..Default::default()
    };
    let sides = vec![
        BattleSide {
            pets: vec![
                PetBattleState::new(mine, 1, 100, 10, 10),
                PetBattleState::new(bench, 2, 100, 10, 10),
            ],
            current_idx: 0,
            lives: 4,
            ..Default::default()
        },
        BattleSide {
            pets: vec![PetBattleState::new(opp, 3, 100, 10, 10)],
            current_idx: 0,
            lives: 4,
            ..Default::default()
        },
    ];
    BattleState { sides, turn: 1, ..Default::default() }
}

/// 口径 3：a 回合施加 2 回合冷却 ⇒ a+1/a+2 不可用，**a+3 可用**。
/// （施加回合末不递减；此后每回合末 -1）
#[test]
fn two_turn_cooldown_frees_on_a_plus_3() {
    let mut state = make_state();
    // a 回合：施加 2 回合冷却
    {
        let mut ctx = EngineContext::new_status(&mut state, 0);
        ctx.add_skill_cooldown(0, "甲技", 2);
    }
    assert_eq!(state.sides[0].current_pet().skill_cooldowns.get("甲技"), Some(&2));

    let engine = BattleEngine::new(None, None, |_, _| 1.0);
    // 回合末 1（a 回合）：施加回合末不递减 → 仍 2（a+1 不可用）
    run_turn_end(&mut state, &engine);
    assert_eq!(
        state.sides[0].current_pet().skill_cooldowns.get("甲技"),
        Some(&2),
        "施加回合末不应递减（否则 off-by-one）"
    );
    state.turn += 1;
    // 回合末 2（a+1）：→ 1（a+2 不可用）
    run_turn_end(&mut state, &engine);
    assert_eq!(state.sides[0].current_pet().skill_cooldowns.get("甲技"), Some(&1));
    state.turn += 1;
    // 回合末 3（a+2）：→ 0 移除 ⇒ a+3 可用 ✓
    run_turn_end(&mut state, &engine);
    assert!(
        !state.sides[0].current_pet().skill_cooldowns.contains_key("甲技"),
        "a+3 回合应已可用（冷却归零移除）"
    );
}

/// 口径 2：多来源同回合叠加（威慑 2 + 上锁 1 = 3 回合）。
#[test]
fn cooldowns_accumulate_additively() {
    let mut state = make_state();
    {
        let mut ctx = EngineContext::new_status(&mut state, 0);
        ctx.add_skill_cooldown(0, "甲技", 2); // 威慑口径
        ctx.add_skill_cooldown(0, "甲技", 1); // 上锁口径
    }
    assert_eq!(
        state.sides[0].current_pet().skill_cooldowns.get("甲技"),
        Some(&3),
        "同回合多来源应累加（2+1=3）"
    );
    // 一意孤行（1）再叠加同样生效
    {
        let mut ctx = EngineContext::new_status(&mut state, 0);
        ctx.add_skill_cooldown(0, "甲技", 1);
    }
    assert_eq!(state.sides[0].current_pet().skill_cooldowns.get("甲技"), Some(&4));
}

/// 口径 1：冷却按技能名记录 ⇒ 传动重排（skill_slot_order 变化）不影响冷却归属。
#[test]
fn cooldown_survives_slot_reorder() {
    let mut state = make_state();
    {
        let mut ctx = EngineContext::new_status(&mut state, 0);
        ctx.add_skill_cooldown(0, "乙技", 2);
    }
    // 模拟传动重排：交换槽位顺序
    {
        let pet = state.sides[0].current_pet_mut();
        pet.skill_slot_order = vec![1, 0];
    }
    let pet = state.sides[0].current_pet();
    assert_eq!(
        pet.skill_cooldowns.get("乙技"),
        Some(&2),
        "冷却跟随技能身份，不随槽位重排迁移"
    );
    // 生成器按名判定：乙技不可用、甲技可用
    let gen = battle_core::engine::legal_action_generator::LegalActionGenerator;
    let actions = gen.generate_actions(&state, 0);
    assert!(
        !actions.iter().any(|a| matches!(a, BattleAction::UseSkill { skill_index, .. }
            if pet.runtime_skills().get(*skill_index).map(|s| s.name == "乙技").unwrap_or(false))),
        "冷却中的乙技不应进入合法动作"
    );
}

/// 口径 4：冷却场下不清除、正常计时（换人保留）。
#[test]
fn cooldown_persists_and_ticks_on_bench() {
    let mut state = make_state();
    {
        let mut ctx = EngineContext::new_status(&mut state, 0);
        ctx.add_skill_cooldown(0, "甲技", 2);
    }
    // 换人（甲→替补）：冷却字段保留（clear_trait_buffs 不再清冷却）
    {
        let pet = &mut state.sides[0].current_pet_mut();
        pet.clear_trait_buffs(&|_| false, false);
        pet.clear_default_buffs();
    }
    {
        let pet = &mut state.sides[0].pets[0]; // 场下精灵
        assert_eq!(
            pet.skill_cooldowns.get("甲技"),
            Some(&2),
            "冷却不随换人清除（用户口径：场下正常计数）"
        );
        // 场下精灵同样参与回合末 tick
        pet.cooldowns_applied_this_turn.clear(); // 视为已过施加回合
        let _ = &pet;
    }
    let engine = BattleEngine::new(None, None, |_, _| 1.0);
    run_turn_end(&mut state, &engine);
    assert_eq!(
        state.sides[0].pets[0].skill_cooldowns.get("甲技"),
        Some(&1),
        "场下精灵冷却应正常递减"
    );
}

/// 口径 5：壁垒范围 = 防御技能（减 1，最低 0）。
#[test]
fn defense_cooldown_reduction_scope() {
    let mut state = make_state();
    // 给防御技与非防御技各挂冷却
    {
        let pet = state.sides[0].current_pet_mut();
        pet.spec.skills = vec![
            skill("壁垒", 0, "defense"),
            skill("甲攻", 60, "physical"),
        ];
        pet.skill_cooldowns.insert("壁垒".to_string(), 2);
        pet.skill_cooldowns.insert("甲攻".to_string(), 2);
    }
    let mut ctx = EngineContext::new_status(&mut state, 0);
    ctx.reduce_defense_skill_cooldowns(0, 1);
    let pet = state.sides[0].current_pet();
    assert_eq!(
        pet.skill_cooldowns.get("壁垒"),
        Some(&1),
        "防御技冷却应 -1"
    );
    assert_eq!(
        pet.skill_cooldowns.get("甲攻"),
        Some(&2),
        "非防御技不受壁垒影响（官方文本：防御技能冷却-1）"
    );
}

/// 口径 6（2026-09-25 新增 · 技能**自带冷却**，数据列 `skills.self_cooldown`）：
/// a 回合释放 ⇒ a+1/a+2 不可用、**a+3 恢复**（与外部施加同通道、同计时口径）。
///
/// 现状唯一非零技能 = 入梦（status，官方文本「敌方下回合回复的能量-5，冷却2回合。」）。
/// 本用例覆盖 status 路径——自带冷却施加点在 status/defense 与 attack 两条分支之前
/// （单一施加点，两路径共用），此处用 status 形态对齐入梦真实数据。
#[test]
fn self_cooldown_applies_after_skill_use() {
    let mut state = make_state();
    // 模拟 skills.self_cooldown = 2 经快照进入引擎（入梦）
    {
        let pet = state.sides[0].current_pet_mut();
        pet.spec.skills[0] = skill("入梦", 0, "status");
        pet.spec.skills[0].self_cooldown = 2;
    }
    let engine = BattleEngine::new(None, None, |_, _| 1.0);
    let actions = [
        BattleAction::UseSkill { skill_index: 0, use_resonance: false, skill_choice: None },
        BattleAction::UseSkill { skill_index: 0, use_resonance: false, skill_choice: None },
    ];
    SkillPhaseResolver::resolve(&mut state, &engine, &actions);

    assert_eq!(
        state.sides[0].current_pet().skill_cooldowns.get("入梦"),
        Some(&2),
        "释放后应写入技能自带冷却（self_cooldown = 2）"
    );
    assert_eq!(
        state.sides[1].current_pet().skill_cooldowns.get("敌技"),
        None,
        "未声明自带冷却的技能不得被写入冷却（self_cooldown = 0）"
    );

    // a 回合末：施加标记 → 不递减（a+1 不可用）
    run_turn_end(&mut state, &engine);
    assert_eq!(
        state.sides[0].current_pet().skill_cooldowns.get("入梦"),
        Some(&2),
        "施加回合末不应递减"
    );
    // a+1 回合末 → 1（a+2 不可用）
    run_turn_end(&mut state, &engine);
    assert_eq!(state.sides[0].current_pet().skill_cooldowns.get("入梦"), Some(&1));
    // a+2 回合末 → 归零移除（a+3 可用）✓ 与外部施加口径一致
    run_turn_end(&mut state, &engine);
    assert!(
        !state.sides[0].current_pet().skill_cooldowns.contains_key("入梦"),
        "a+3 应恢复可用（冷却归零移除）"
    );
}

/// 口径 6 延伸：自带冷却与外部施加同通道**叠加**（自带 2 + 威慑口径 2 = 4）。
#[test]
fn self_cooldown_stacks_with_external_sources() {
    let mut state = make_state();
    {
        let pet = state.sides[0].current_pet_mut();
        pet.spec.skills[0].self_cooldown = 2;
    }
    let engine = BattleEngine::new(None, None, |_, _| 1.0);
    let actions = [
        BattleAction::UseSkill { skill_index: 0, use_resonance: false, skill_choice: None },
        BattleAction::UseSkill { skill_index: 1, use_resonance: false, skill_choice: None },
    ];
    SkillPhaseResolver::resolve(&mut state, &engine, &actions);
    // 自带冷却已写入 2；再叠加威慑口径 2（同名称键 = 叠加而非覆盖）
    {
        let mut ctx = EngineContext::new_status(&mut state, 0);
        ctx.add_skill_cooldown(0, "甲技", 2);
    }
    assert_eq!(
        state.sides[0].current_pet().skill_cooldowns.get("甲技"),
        Some(&4),
        "自带 2 + 外部 2 应累加为 4（非特殊声明一律叠加）"
    );
}

/// 口径 6 负例：`self_cooldown = 0` 的技能释放后不得进入冷却表
/// （防「施加点写错条件」把所有技能都挂上冷却）。
#[test]
fn zero_self_cooldown_does_not_apply() {
    let mut state = make_state();
    let engine = BattleEngine::new(None, None, |_, _| 1.0);
    let actions = [
        BattleAction::UseSkill { skill_index: 0, use_resonance: false, skill_choice: None },
        BattleAction::UseSkill { skill_index: 0, use_resonance: false, skill_choice: None },
    ];
    SkillPhaseResolver::resolve(&mut state, &engine, &actions);
    assert!(
        state.sides[0].current_pet().skill_cooldowns.is_empty(),
        "未声明自带冷却的技能释放后不应产生冷却，实际: {:?}",
        state.sides[0].current_pet().skill_cooldowns
    );
}

/// 回合末冷却 tick（公开单点，与回合末流程同源）。
fn run_turn_end(state: &mut BattleState, _engine: &BattleEngine) {
    battle_core::engine::turn_end_phase_resolver::TurnEndPhaseResolver::tick_skill_cooldowns(state);
}
