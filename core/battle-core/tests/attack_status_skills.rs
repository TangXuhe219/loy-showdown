//! 攻击技能的「命中附加异常状态」回归（官方文本口径，2026-11-30）
//!
//! 背景
//! ----
//! 「毒囊 / 炙热波动 / 滚雪球 / 寒潮」是**攻击技能**（category = physical/magical，
//! 毒囊/炙热波动等还带 `counter_status` 应对标记），引擎只在攻击路径派发
//! `apply_after_damage` / `apply_on_counter_success`；它们此前只实现了
//! `apply_status_effect`（仅状态/防御技能派发）⇒ 中毒/灼烧/冻结**从不生效**。
//! 用户实机反馈：「裘卡毒囊应对到没有中毒效果，无法获取毒印记」——毒囊不施加中毒
//! ⇒ 特性「蚀刻」（回合结束敌方每 2 层中毒 → 1 层中毒印记）拿不到原料，印记为 0。
//!
//! 本文件同时锁「应对改写」语义：
//! - 毒囊文本为「**改为**获得6层」⇒ 应对成功时基础 2 层被跳过，单次 6 层（非 2+6=8）；
//! - 炙热波动「赋予灼烧翻倍」⇒ 4 层 + 额外 4 层 = 8 层（回合末灼烧衰减减半前）。
//!
//! 读数口径：断言取**回合结束快照**，故需计入回合末状态结算——
//! 中毒/冻结不衰减，灼烧回合末减半（`turn_end_phase_resolver` 2.5.3）。
//! 敌方用 `normal` 系：毒/火/冰系会免疫对应异常（`is_immune_to_status`）。
//!
//! ✅ 符合 L1-003 / L1-018（数值真源 = 引擎 + 官方文本）/ L2-004

use battle_core::models::status_effect::StatusType;
use battle_core::models::team_mark::MarkType;
use battle_core::{
    BattleAction, BattleEngine, BattlePetSpec, BattleSide, BattleSkillSpec, BattleState,
    BattleTeamSpec, PetBattleState,
};

fn engine() -> BattleEngine {
    BattleEngine::new(None, None, |_a, _b| 1.0)
}

fn skill(name: &str, power: i32, cost: i32, category: &str, counter_type: &str) -> BattleSkillSpec {
    BattleSkillSpec {
        id: name.to_string(),
        name: name.to_string(),
        power,
        r#type: "normal".to_string(),
        category: category.to_string(),
        energy_cost: cost,
        counter_type: counter_type.to_string(),
        ..Default::default()
    }
}

fn pet(
    name: &str,
    types: &[&str],
    trait_name: Option<&str>,
    skills: Vec<BattleSkillSpec>,
) -> (BattlePetSpec, PetBattleState) {
    let stats = battle_core::models::battle_pet_spec::PetStatsSpec {
        hp: 600,
        attack: 100,
        magic_attack: 100,
        defense: 100,
        magic_defense: 100,
        speed: 100,
    };
    let spec = BattlePetSpec {
        id: name.to_string(),
        name: name.to_string(),
        types: types.iter().map(|t| (*t).to_string()).collect(),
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

fn use_skill(index: usize) -> BattleAction {
    BattleAction::UseSkill {
        skill_index: index,
        use_resonance: false,
        skill_choice: None,
    }
}

fn build(
    my_trait: Option<&str>,
    my_skill: BattleSkillSpec,
    enemy_skill: BattleSkillSpec,
) -> BattleState {
    let (my_spec, my_state) = pet(
        "裘卡",
        &["poison"],
        my_trait,
        vec![my_skill, skill("撞击", 40, 1, "physical", "none")],
    );
    // 敌方 normal 系：避免毒/火/冰系异常免疫干扰读数
    let (en_spec, en_state) = pet("敌方", &["normal"], None, vec![enemy_skill]);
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

fn enemy_status(state: &BattleState, status: StatusType) -> i32 {
    state.sides[1]
        .current_pet()
        .status_effects
        .iter()
        .find(|s| s.r#type == status)
        .map(|s| s.stacks)
        .unwrap_or(0)
}

/// 毒囊基础命中：敌方获得 2 层中毒（官方文本「造成物伤，敌方获得2层中毒」）。
#[test]
fn du_nang_base_hit_applies_2_poison() {
    let engine = engine();
    let mut state = build(
        None,
        skill("毒囊", 25, 2, "physical", "counter_status"),
        skill("撞击", 40, 1, "physical", "none"),
    );
    engine.execute_pre_action(&mut state);
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));
    assert_eq!(
        enemy_status(&state, StatusType::Poison),
        2,
        "毒囊基础命中应施加 2 层中毒（中毒回合末不衰减）"
    );
}

/// 毒囊应对状态成功：改为 6 层（不是 2+6=8）。
#[test]
fn du_nang_counter_status_applies_6_poison_not_8() {
    let engine = engine();
    let mut state = build(
        None,
        skill("毒囊", 25, 2, "physical", "counter_status"),
        skill("聚能", 0, 1, "status", "none"),
    );
    engine.execute_pre_action(&mut state);
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));
    assert_eq!(
        enemy_status(&state, StatusType::Poison),
        6,
        "毒囊应对状态成功应改为 6 层中毒（基础 2 层被跳过）"
    );
}

/// 复现用户场景：裘卡（特性「蚀刻」）用毒囊 → 回合末蚀刻把中毒转成中毒印记。
#[test]
fn du_nang_with_shike_trait_yields_poison_mark() {
    let engine = engine();
    // 基础 2 层中毒 → 1 层中毒印记
    let mut state = build(
        Some("蚀刻"),
        skill("毒囊", 25, 2, "physical", "counter_status"),
        skill("撞击", 40, 1, "physical", "none"),
    );
    engine.execute_pre_action(&mut state);
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));
    assert_eq!(
        state.sides[1].stacks_of(MarkType::Poison),
        1,
        "2 层中毒经蚀刻应转化为 1 层中毒印记（回合末中毒 {} 层）",
        enemy_status(&state, StatusType::Poison)
    );

    // 应对成功 6 层中毒 → 3 层中毒印记
    let mut state = build(
        Some("蚀刻"),
        skill("毒囊", 25, 2, "physical", "counter_status"),
        skill("聚能", 0, 1, "status", "none"),
    );
    engine.execute_pre_action(&mut state);
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));
    assert_eq!(
        state.sides[1].stacks_of(MarkType::Poison),
        3,
        "应对成功的 6 层中毒经蚀刻应转化为 3 层中毒印记（回合末中毒 {} 层）",
        enemy_status(&state, StatusType::Poison)
    );
}

/// 炙热波动：基础 4 层灼烧；应对状态成功时「赋予灼烧翻倍」= 8 层。
/// 回合末灼烧衰减减半 ⇒ 快照读数 2 / 4。
#[test]
fn zhi_re_bo_dong_burn_base_and_counter() {
    let engine = engine();
    let run = |enemy_skill: BattleSkillSpec| -> i32 {
        let mut state = build(
            None,
            skill("炙热波动", 40, 2, "magical", "counter_status"),
            enemy_skill,
        );
        engine.execute_pre_action(&mut state);
        engine.execute_turn(&mut state, use_skill(0), use_skill(0));
        enemy_status(&state, StatusType::Burn)
    };
    assert_eq!(
        run(skill("撞击", 40, 1, "physical", "none")),
        2,
        "炙热波动基础施加 4 层灼烧 → 回合末减半 = 2"
    );
    assert_eq!(
        run(skill("聚能", 0, 1, "status", "none")),
        4,
        "炙热波动应对状态成功：赋予的灼烧 4 → 8 层（翻倍）→ 回合末减半 = 4"
    );
}

/// 滚雪球 / 寒潮：基础层数 + 应对额外层数（官方文本均为「额外获得」，冻结不衰减）。
#[test]
fn gun_xue_qiu_and_han_chao_freeze_base_and_counter() {
    let engine = engine();
    let run = |skill_name: &str, category: &str, enemy: BattleSkillSpec| -> i32 {
        let mut state = build(
            None,
            skill(skill_name, 30, 2, category, "counter_status"),
            enemy,
        );
        engine.execute_pre_action(&mut state);
        engine.execute_turn(&mut state, use_skill(0), use_skill(0));
        enemy_status(&state, StatusType::Freeze)
    };
    let attack = || skill("撞击", 40, 1, "physical", "none");
    let status = || skill("聚能", 0, 1, "status", "none");

    assert_eq!(run("滚雪球", "physical", attack()), 2, "滚雪球基础 2 层冻结");
    assert_eq!(
        run("滚雪球", "physical", status()),
        4,
        "滚雪球应对额外 2 层（合计 4 层）"
    );
    assert_eq!(run("寒潮", "magical", attack()), 1, "寒潮基础 1 层冻结");
    assert_eq!(
        run("寒潮", "magical", status()),
        5,
        "寒潮应对额外 4 层（合计 5 层）"
    );
}
