//! ADR-389 奉献语义回归：5 类真源 + `FlyCut`/`Swarm` 历史别名归一。
//!
//! 覆盖用户可见链路：虫队技能的授予类型、受奉献影响技能（虫群/啃咬）的条件威力/连击、
//! 假寐缺失授予、旧状态别名兼容、随机奉献只抽 5 类。
//!
//! ✅ 符合 L1-018（规则真源=引擎+官方文本）、L2-004（脱离平台单测）。

use battle_core::abilities::skill_effects::combo_skill_effects::ChongQunGuoJingSkillEffect;
use battle_core::abilities::skill_effects::remaining_skill_effects_1::JiaMeiSkillEffect;
use battle_core::abilities::skill_effects::remaining_skill_effects_2::{
    ChongQunSkillEffect, FeiDuanSkillEffect, KenYaoSkillEffect,
};
use battle_core::abilities::skill_effects::remaining_skill_effects_3::ZhenChiSkillEffect;
use battle_core::abilities::skill_effect::SkillEffect;
use battle_core::engine::effect_context::EngineContext;
use battle_core::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
use battle_core::models::battle_state::{BattleSide, BattleState, Weather};
use battle_core::models::pet_battle_state::PetBattleState;
use battle_core::{BattleSkillSpec, DamageResult, DevotionType, SkillChoice};

fn skill(id: &str, name: &str, category: &str) -> BattleSkillSpec {
    BattleSkillSpec {
        id: id.to_string(),
        name: name.to_string(),
        power: if category == "status" { 0 } else { 30 },
        r#type: "bug".to_string(),
        category: category.to_string(),
        energy_cost: 2,
        ..Default::default()
    }
}

fn make_pet(id: &str, skills: Vec<BattleSkillSpec>) -> PetBattleState {
    let spec = BattlePetSpec {
        id: id.to_string(),
        name: format!("测试虫{id}"),
        types: vec!["bug".to_string()],
        level: 60,
        trait_name: None,
        skills,
        stats: PetStatsSpec {
            hp: 600,
            attack: 100,
            magic_attack: 100,
            defense: 100,
            magic_defense: 100,
            speed: 100,
        },
        ..Default::default()
    };
    PetBattleState {
        spec,
        instance_id: 1,
        max_hp: 600,
        current_hp: 600,
        energy: 5,
        energy_cap: 10,
        ..Default::default()
    }
}

fn make_state() -> BattleState {
    let my_skills = vec![
        skill("7130130", "虫群", "physical"),
        skill("7130100", "啃咬", "physical"),
        skill("7130180", "假寐", "status"),
        skill("7130110", "飞断", "physical"),
        skill("7130120", "虫群过境", "physical"),
        skill("7130330", "振翅", "status"),
    ];
    let enemy_skills = vec![skill("s_enemy", "撞击", "physical")];
    BattleState {
        sides: vec![
            BattleSide {
                pets: vec![make_pet("pet_my", my_skills)],
                current_idx: 0,
                lives: 4,
                ..Default::default()
            },
            BattleSide {
                pets: vec![make_pet("pet_en", enemy_skills)],
                current_idx: 0,
                lives: 4,
                ..Default::default()
            },
        ],
        turn: 1,
        weather: Weather::None,
        ..Default::default()
    }
}

#[test]
fn jia_mei_grants_doze_devotion_and_energy() {
    let mut state = make_state();
    state.sides[0].current_pet_mut().energy = 5;
    let s = skill("7130180", "假寐", "status");
    {
        let mut ctx = EngineContext::new_status(&mut state, 0);
        JiaMeiSkillEffect.apply_status_effect(&mut ctx, 0, &s);
    }
    assert_eq!(state.sides[0].current_pet().energy, 7, "假寐：+2 能量");
    assert_eq!(
        state.sides[0].devotions.get(&DevotionType::Doze).copied(),
        Some(1),
        "假寐：官方文本「奉献：能耗-2」必须授予 Doze"
    );
}

#[test]
fn fei_duan_grants_canonical_power_only() {
    let mut state = make_state();
    let s = skill("7130110", "飞断", "physical");
    let result = DamageResult::new(30, 30, 30, 1.0, 1, 100);
    {
        let mut ctx = EngineContext::new_status(&mut state, 0);
        FeiDuanSkillEffect.apply_after_damage(&mut ctx, 0, 1, &s, &result);
    }
    assert_eq!(
        state.sides[0].devotions.get(&DevotionType::Power).copied(),
        Some(1),
        "飞断：官方文本「奉献：威力+20」写入语义类型 Power"
    );
    assert_eq!(
        state.sides[0].devotions.get(&DevotionType::FlyCut).copied(),
        None,
        "不得再产生历史别名键"
    );
}

#[test]
fn zhen_chi_light_and_dark_grant_combo_and_power() {
    let mut state = make_state();
    let s = skill("7130330", "振翅", "status");
    {
        let mut ctx = EngineContext::new_status(&mut state, 0);
        ZhenChiSkillEffect.apply_status_effect_with_choice(&mut ctx, 0, &s, SkillChoice::Light);
    }
    {
        let mut ctx = EngineContext::new_status(&mut state, 0);
        ZhenChiSkillEffect.apply_status_effect_with_choice(&mut ctx, 0, &s, SkillChoice::Dark);
    }
    assert_eq!(
        state.sides[0].devotions.get(&DevotionType::Combo).copied(),
        Some(1),
        "振翅·明：连击+1"
    );
    assert_eq!(
        state.sides[0].devotions.get(&DevotionType::Power).copied(),
        Some(1),
        "振翅·暗：威力+20"
    );
}

#[test]
fn chong_qun_guo_jing_grants_combo() {
    let mut state = make_state();
    let s = skill("7130120", "虫群过境", "physical");
    let result = DamageResult::new(30, 30, 30, 1.0, 2, 100);
    {
        let mut ctx = EngineContext::new_status(&mut state, 0);
        ChongQunGuoJingSkillEffect.apply_after_damage(&mut ctx, 0, 1, &s, &result);
    }
    assert_eq!(
        state.sides[0].devotions.get(&DevotionType::Combo).copied(),
        Some(1)
    );
}

#[test]
fn affected_skills_consume_canonical_power_and_combo() {
    let mut state = make_state();
    state.sides[0].devotions.insert(DevotionType::Power, 2);
    state.sides[0].devotions.insert(DevotionType::Combo, 3);
    let chong_qun = skill("7130130", "虫群", "physical");
    let ken_yao = skill("7130100", "啃咬", "physical");

    assert_eq!(
        ChongQunSkillEffect.get_conditional_fixed_power_bonus(&state, 0, &chong_qun),
        40,
        "威力奉献 2 层 → 威力+40"
    );
    assert_eq!(
        ChongQunSkillEffect.get_conditional_hit_count_delta(&state, 0, &chong_qun, 1),
        3,
        "连击奉献 3 层 → 连击+3"
    );
    assert_eq!(
        KenYaoSkillEffect.get_conditional_fixed_power_bonus(&state, 0, &ken_yao),
        40,
        "啃咬与虫群同钩子：威力奉献 2 层 → 威力+40"
    );
    assert_eq!(
        KenYaoSkillEffect.get_conditional_hit_count_delta(&state, 0, &ken_yao, 1),
        3,
        "啃咬与虫群同钩子：连击奉献 3 层 → 连击+3"
    );
}

#[test]
fn legacy_alias_states_still_count() {
    let mut state = make_state();
    // 模拟旧对局状态：只有历史键。
    state.sides[0].devotions.insert(DevotionType::FlyCut, 1);
    state.sides[0].devotions.insert(DevotionType::Swarm, 2);
    let chong_qun = skill("7130130", "虫群", "physical");

    assert_eq!(
        ChongQunSkillEffect.get_conditional_fixed_power_bonus(&state, 0, &chong_qun),
        20,
        "旧 FlyCut 状态按 Power 计入"
    );
    assert_eq!(
        ChongQunSkillEffect.get_conditional_hit_count_delta(&state, 0, &chong_qun, 1),
        2,
        "旧 Swarm 状态按 Combo 计入"
    );
    assert_eq!(state.sides[0].devotion_stacks(DevotionType::Power), 1);
    assert_eq!(state.sides[0].devotion_stacks(DevotionType::Combo), 2);
    assert_eq!(state.sides[0].total_devotion_stacks(), 3);
}

#[test]
fn canonical_devotions_merge_aliases() {
    let mut state = make_state();
    state.sides[0].devotions.insert(DevotionType::Power, 2);
    state.sides[0].devotions.insert(DevotionType::FlyCut, 1);
    state.sides[0].devotions.insert(DevotionType::Combo, 3);
    state.sides[0].devotions.insert(DevotionType::Swarm, 2);

    let map = state.sides[0].canonical_devotions();
    let find = |t: DevotionType| map.iter().find(|(k, _)| *k == t).map(|(_, v)| *v).unwrap();
    assert_eq!(find(DevotionType::Power), 3);
    assert_eq!(find(DevotionType::Combo), 5);
    assert_eq!(map.len(), 5, "输出固定 5 类（不出现别名键）");
}

#[test]
fn random_devotion_pool_is_five_canonical_types() {
    assert_eq!(DevotionType::all().len(), 5);
    for t in DevotionType::all() {
        assert!(!t.is_legacy_alias(), "随机池不得含历史别名：{t:?}");
    }
}
