//! 状态技能（category = status）效果派发回归（2026-11-30）
//!
//! 背景
//! ----
//! 引擎对状态技能只派发 `apply_status_effect`（`SkillEffectHandler::handle_status_effect`），
//! 但「毒雾 / 落井下毒 / 飞羽 / 食腐 / 焚尽 / 焚烧烙印」的注册效果写在
//! `apply_after_damage`（攻击路径钩子）⇒ 真实回合内**从不触发**（复现：毒雾后敌方
//! 增益原样保留、中毒 0 层）。同时它们的旧内联分支也放在 `handle_after_damage`
//! 的 match 里（不可达），属于双份死代码。
//!
//! 本文件走**真实回合**（`execute_pre_action` + `execute_turn`）验证派发链，
//! 避免「直调 handler 所以测试绿、产品死」的假绿。
//!
//! ✅ 符合 L1-003 / L1-018 / L2-004

use battle_core::models::buff::{BuffEntry, BuffKey, BuffPolarity, BuffType};
use battle_core::models::status_effect::StatusType;
use battle_core::models::team_mark::MarkType;
use battle_core::{
    BattleAction, BattleEngine, BattlePetSpec, BattleSide, BattleSkillSpec, BattleState,
    BattleTeamSpec, PetBattleState,
};

fn engine() -> BattleEngine {
    BattleEngine::new(None, None, |_a, _b| 1.0)
}

fn skill(name: &str, power: i32, cost: i32, category: &str) -> BattleSkillSpec {
    BattleSkillSpec {
        id: name.into(),
        name: name.into(),
        power,
        r#type: "normal".into(),
        category: category.into(),
        energy_cost: cost,
        ..Default::default()
    }
}

fn pet(name: &str, skills: Vec<BattleSkillSpec>) -> (BattlePetSpec, PetBattleState) {
    let stats = battle_core::models::battle_pet_spec::PetStatsSpec {
        hp: 600,
        attack: 100,
        magic_attack: 100,
        defense: 100,
        magic_defense: 100,
        speed: 100,
    };
    let spec = BattlePetSpec {
        id: name.into(),
        name: name.into(),
        types: vec!["normal".into()],
        level: 50,
        skills,
        stats,
        base_stats: stats,
        ..Default::default()
    };
    let st = PetBattleState::new(spec.clone(), 1, 600, 10, 10);
    (spec, st)
}

fn use_skill(i: usize) -> BattleAction {
    BattleAction::UseSkill {
        skill_index: i,
        use_resonance: false,
        skill_choice: None,
    }
}

/// 我方用 status 技能（index 0），敌方用普通攻击。
fn insert_buff(state: &mut BattleState, side: usize, buff_type: BuffType, stacks: i32, polarity: BuffPolarity) {
    let key = BuffKey::Typed {
        buff_type,
        halved: false,
        source: None,
        from_trait: false,
    };
    state.sides[side].current_pet_mut().buffs.insert(
        key,
        BuffEntry {
            stacks,
            polarity,
            parasite_source: None,
            duration: None,
        },
    );
}

fn status_stacks(state: &BattleState, side: usize, status: StatusType) -> i32 {
    state.sides[side]
        .current_pet()
        .status_effects
        .iter()
        .find(|s| s.r#type == status)
        .map(|s| s.stacks)
        .unwrap_or(0)
}

/// 毒雾：敌方正面增益 N 层 → 清除增益 → 获得 N 层中毒。
#[test]
fn du_wu_converts_positive_buffs_to_poison() {
    let engine = engine();
    // 先建状态再动手（run_status_skill 内部消耗回合）
    let mut state = {
        let (my, myst) = pet(
            "我方",
            vec![skill("毒雾", 0, 2, "status"), skill("撞击", 40, 1, "physical")],
        );
        let (en, enst) = pet("敌方", vec![skill("敌撞", 40, 1, "physical")]);
        let side0 = BattleSide::new(
            BattleTeamSpec { player_id: "p1".into(), player_name: "p1".into(), pets: vec![my], ..Default::default() },
            vec![myst],
        );
        let side1 = BattleSide::new(
            BattleTeamSpec { player_id: "p2".into(), player_name: "p2".into(), pets: vec![en], ..Default::default() },
            vec![enst],
        );
        BattleState::new(vec![side0, side1])
    };
    insert_buff(&mut state, 1, BuffType::Attack, 3, BuffPolarity::Positive);
    insert_buff(&mut state, 1, BuffType::Defense, 1, BuffPolarity::Positive);
    engine.execute_pre_action(&mut state);
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));
    assert_eq!(
        status_stacks(&state, 1, StatusType::Poison),
        4,
        "毒雾应把敌方 3+1 层增益转为 4 层中毒"
    );
    assert!(
        state.sides[1]
            .current_pet()
            .buffs
            .iter()
            .all(|(_, e)| e.polarity != BuffPolarity::Positive),
        "敌方正面增益应被清除"
    );
}

/// 落井下毒：敌方负面减益层数翻倍。
#[test]
fn luo_jing_xia_du_doubles_negative_buffs() {
    let engine = engine();
    let mut state = {
        let (my, myst) = pet(
            "我方",
            vec![skill("落井下毒", 0, 2, "status"), skill("撞击", 40, 1, "physical")],
        );
        let (en, enst) = pet("敌方", vec![skill("敌撞", 40, 1, "physical")]);
        let side0 = BattleSide::new(
            BattleTeamSpec { player_id: "p1".into(), player_name: "p1".into(), pets: vec![my], ..Default::default() },
            vec![myst],
        );
        let side1 = BattleSide::new(
            BattleTeamSpec { player_id: "p2".into(), player_name: "p2".into(), pets: vec![en], ..Default::default() },
            vec![enst],
        );
        BattleState::new(vec![side0, side1])
    };
    insert_buff(&mut state, 1, BuffType::Defense, -3, BuffPolarity::Negative);
    engine.execute_pre_action(&mut state);
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));
    let def = state.sides[1].current_pet();
    let stacks: i32 = def
        .buffs
        .iter()
        .filter(|(k, _)| matches!(k, BuffKey::Typed { buff_type: BuffType::Defense, .. }))
        .map(|(_, e)| e.stacks)
        .sum();
    assert_eq!(stacks, -6, "落井下毒应把敌方物防 -3 翻倍为 -6");
}

/// 飞羽：移除敌方 1 个正面增益。
#[test]
fn fei_yu_removes_one_positive_buff() {
    let engine = engine();
    let mut state = {
        let (my, myst) = pet(
            "我方",
            vec![skill("飞羽", 0, 1, "status"), skill("撞击", 40, 1, "physical")],
        );
        let (en, enst) = pet("敌方", vec![skill("敌撞", 40, 1, "physical")]);
        let side0 = BattleSide::new(
            BattleTeamSpec { player_id: "p1".into(), player_name: "p1".into(), pets: vec![my], ..Default::default() },
            vec![myst],
        );
        let side1 = BattleSide::new(
            BattleTeamSpec { player_id: "p2".into(), player_name: "p2".into(), pets: vec![en], ..Default::default() },
            vec![enst],
        );
        BattleState::new(vec![side0, side1])
    };
    insert_buff(&mut state, 1, BuffType::Attack, 2, BuffPolarity::Positive);
    insert_buff(&mut state, 1, BuffType::Speed, 2, BuffPolarity::Positive);
    engine.execute_pre_action(&mut state);
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));
    let positive = state.sides[1]
        .current_pet()
        .buffs
        .iter()
        .filter(|(_, e)| e.polarity == BuffPolarity::Positive)
        .count();
    assert_eq!(positive, 1, "飞羽应移除敌方 1 个正面增益（剩 1 个）");
}

/// 食腐：驱散敌方印记，每层回复自身 10% 最大生命。
#[test]
fn shi_fu_clears_enemy_marks_and_heals() {
    let engine = engine();
    let mut state = {
        let (my, myst) = pet(
            "我方",
            vec![skill("食腐", 0, 2, "status"), skill("撞击", 40, 1, "physical")],
        );
        let (en, enst) = pet("敌方", vec![skill("敌撞", 0, 1, "status")]);
        let side0 = BattleSide::new(
            BattleTeamSpec { player_id: "p1".into(), player_name: "p1".into(), pets: vec![my], ..Default::default() },
            vec![myst],
        );
        let side1 = BattleSide::new(
            BattleTeamSpec { player_id: "p2".into(), player_name: "p2".into(), pets: vec![en], ..Default::default() },
            vec![enst],
        );
        BattleState::new(vec![side0, side1])
    };
    state.sides[1].add_mark(MarkType::Attack, 1);
    state.sides[1].add_mark(MarkType::Slow, 1);
    state.sides[0].current_pet_mut().current_hp = 300;
    engine.execute_pre_action(&mut state);
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));
    assert_eq!(
        state.sides[1].stacks_of(MarkType::Attack) + state.sides[1].stacks_of(MarkType::Slow),
        0,
        "食腐应驱散敌方全部印记"
    );
    // 2 层 → 2 × 10% × 600 = 120 回复
    assert_eq!(
        state.sides[0].current_pet().current_hp, 420,
        "食腐按驱散层数回复 10%/层（2 层 = 120）"
    );
}

/// 焚尽：驱散自身印记，每层 +50% 物攻（+5 层攻击 buff）。
#[test]
fn fen_jin_clears_own_marks_and_buffs_attack() {
    let engine = engine();
    let mut state = {
        let (my, myst) = pet(
            "我方",
            vec![skill("焚尽", 0, 2, "status"), skill("撞击", 40, 1, "physical")],
        );
        let (en, enst) = pet("敌方", vec![skill("敌撞", 0, 1, "status")]);
        let side0 = BattleSide::new(
            BattleTeamSpec { player_id: "p1".into(), player_name: "p1".into(), pets: vec![my], ..Default::default() },
            vec![myst],
        );
        let side1 = BattleSide::new(
            BattleTeamSpec { player_id: "p2".into(), player_name: "p2".into(), pets: vec![en], ..Default::default() },
            vec![enst],
        );
        BattleState::new(vec![side0, side1])
    };
    state.sides[0].add_mark(MarkType::Attack, 1);
    state.sides[0].add_mark(MarkType::Slow, 1);
    engine.execute_pre_action(&mut state);
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));
    assert_eq!(
        state.sides[0].stacks_of(MarkType::Attack) + state.sides[0].stacks_of(MarkType::Slow),
        0,
        "焚尽应驱散自身全部印记"
    );
    let attack_stacks: i32 = state.sides[0]
        .current_pet()
        .buffs
        .iter()
        .filter(|(k, _)| matches!(k, BuffKey::Typed { buff_type: BuffType::Attack, .. }))
        .map(|(_, e)| e.stacks)
        .sum();
    assert_eq!(attack_stacks, 10, "2 层印记 → 物攻 +5/层 = +10（攻击 buff 10 层）");
}

/// 焚烧烙印：驱散双方印记，每驱散 1 层敌方获得 5 层灼烧。
#[test]
fn fen_shao_lao_yin_burns_per_cleared_mark() {
    let engine = engine();
    let mut state = {
        let (my, myst) = pet(
            "我方",
            vec![skill("焚烧烙印", 0, 2, "status"), skill("撞击", 40, 1, "physical")],
        );
        let (en, enst) = pet("敌方", vec![skill("敌撞", 40, 1, "physical")]);
        let side0 = BattleSide::new(
            BattleTeamSpec { player_id: "p1".into(), player_name: "p1".into(), pets: vec![my], ..Default::default() },
            vec![myst],
        );
        let side1 = BattleSide::new(
            BattleTeamSpec { player_id: "p2".into(), player_name: "p2".into(), pets: vec![en], ..Default::default() },
            vec![enst],
        );
        BattleState::new(vec![side0, side1])
    };
    // 双方各 1 层 → 合计 2 层 → 敌方 10 层灼烧（回合末灼烧衰减减半 ⇒ 快照 5）
    state.sides[0].add_mark(MarkType::Attack, 1);
    state.sides[1].add_mark(MarkType::Attack, 1);
    engine.execute_pre_action(&mut state);
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));
    assert_eq!(
        status_stacks(&state, 1, StatusType::Burn),
        5,
        "2 层印记 × 5 = 10 层灼烧 → 回合末减半 = 5"
    );
}
