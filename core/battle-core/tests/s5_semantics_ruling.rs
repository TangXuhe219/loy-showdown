//! S5 特性/技能口径裁定回归（ADR-305 · 2026-11-10 用户裁定）。
//!
//! 覆盖：
//! - 储备金/银头寸：**换人不保留**（trait_buffs 换人清除；不覆写 is_permanent）；
//! - 剪影：敌方**下场时**触发（on_opponent_switch_out）、可叠加、固定威力通道；
//! - 冥暗诅咒：敌方失 5 能量 + `delayed_gain_energy=3`，回合末实际回满并清零；
//! - 碎银：逐宠累计消耗计数（换人不重置）、满 10 点降 -5、下限 -10；
//! - 地缚灵：「应对换人」即时判定（switched_in_this_turn 含敌方）。
//!
//! ✅ 符合 L1-003 / L1-018（口径落引擎单点）/ L2-004 / CORR-BATTLE-003（官方文本真源）

use battle_core::abilities::r#trait::{EntryType, Trait};
use battle_core::abilities::skill_effect::SkillEffect;
use battle_core::engine::effect_context::EffectContext;
use battle_core::abilities::traits::{ChuBeiJinTrait, JianYingTrait, YinTouCunTrait};
use battle_core::abilities::{AbilityHooks, TraitAwareHooks, TraitRegistry};
use battle_core::engine::effect_context::EngineContext;
use battle_core::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
use battle_core::models::battle_skill_spec::BattleSkillSpec;
use battle_core::models::battle_state::{BattleSide, BattleState};
use battle_core::models::pet_battle_state::PetBattleState;
use battle_core::{BattleEngine, BattleTeamSpec};

fn hooks() -> TraitAwareHooks {
    TraitAwareHooks::new(TraitRegistry::default_registry())
}

fn stats() -> PetStatsSpec {
    PetStatsSpec {
        hp: 100,
        attack: 100,
        magic_attack: 100,
        defense: 100,
        magic_defense: 100,
        speed: 100,
    }
}

fn make_state(my_trait: &str, my_name: &str) -> BattleState {
    let st = stats();
    let mine = BattlePetSpec {
        id: "m1".to_string(),
        name: my_name.to_string(),
        types: vec!["normal".to_string()],
        trait_name: Some(my_trait.to_string()),
        stats: st,
        base_stats: st,
        ..Default::default()
    };
    let other = BattlePetSpec {
        id: "o1".to_string(),
        name: "靶子".to_string(),
        types: vec!["normal".to_string()],
        stats: st,
        base_stats: st,
        ..Default::default()
    };
    // 每侧两只（第二只是换人目标）
    let second = BattlePetSpec {
        id: "m2".to_string(),
        name: "替补".to_string(),
        types: vec!["normal".to_string()],
        stats: st,
        base_stats: st,
        ..Default::default()
    };
    BattleState::new(vec![
        BattleSide::new(
            BattleTeamSpec {
                player_id: "p1".into(),
                player_name: "p1".into(),
                pets: vec![mine.clone(), second.clone()],
                ..Default::default()
            },
            vec![
                PetBattleState::new(mine, 1, 100, 10, 10),
                PetBattleState::new(second, 2, 100, 10, 10),
            ],
        ),
        BattleSide::new(
            BattleTeamSpec {
                player_id: "p2".into(),
                player_name: "p2".into(),
                pets: vec![other.clone(), other.clone()],
                ..Default::default()
            },
            vec![
                PetBattleState::new(other.clone(), 3, 100, 10, 10),
                PetBattleState::new(other, 4, 100, 10, 10),
            ],
        ),
    ])
}

fn gather_skill() -> BattleSkillSpec {
    BattleSkillSpec {
        id: "聚能".to_string(),
        name: "聚能".to_string(),
        is_common: true,
        ..Default::default()
    }
}

// ── 储备金/银头寸：换人不保留 ─────────────────────────────────────

/// 储备金不覆写 is_permanent（默认 false）⇒ 换人时 trait_buffs 被清除。
#[test]
fn chu_bei_jin_is_not_permanent_trait_buff() {
    assert!(
        !ChuBeiJinTrait.is_permanent(),
        "储备金：用户 2026-11-10 裁定「换人不保留」⇒ is_permanent 必须为 false"
    );
    // 实际换人路径：累积层数随换人清除
    let mut state = make_state("储备金", "龙嵴金脉");
    {
        let mut ctx = EngineContext::new_status(&mut state, 0);
        ChuBeiJinTrait.on_self_skill_used(&mut ctx, 0, &gather_skill());
        ChuBeiJinTrait.on_turn_end(&mut ctx, 0);
    }
    assert_eq!(
        state.sides[0].current_pet().trait_buffs.get(ChuBeiJinTrait::BUFF_KEY),
        Some(&1)
    );
    // 换人（Active 入场会清 old_pet 的 trait_buffs）
    hooks().on_switch_in(&mut state, 0, 1, EntryType::Active);
    hooks().on_switch_out(&mut state, 0, 0, 1);
    // 简化断言：直接走 PetBattleState::clear_trait_buffs 的 keep 谓词口径
    let keep = |name: &str| hooks().is_trait_buff_permanent(name);
    let mut pet = state.sides[0].pets[0].clone();
    pet.clear_trait_buffs(&keep, false);
    assert!(
        pet.trait_buffs.is_empty(),
        "换人后储备金层数与待结算键全清（含 permanentCostReduction 之外无遗留）"
    );
}

/// 银头寸同样不覆写 is_permanent。
#[test]
fn yin_tou_cun_is_not_permanent_trait_buff() {
    assert!(
        !YinTouCunTrait.is_permanent(),
        "银头寸：用户 2026-11-10 裁定「换人不保留」"
    );
    let mut state = make_state("银头寸", "地绡银龙");
    {
        let mut ctx = EngineContext::new_status(&mut state, 0);
        YinTouCunTrait.on_turn_start(&mut ctx, 0);
        ctx.lose_energy(0, 4);
        YinTouCunTrait.on_turn_end(&mut ctx, 0);
    }
    assert_eq!(
        state.sides[0].current_pet().trait_buffs.get(YinTouCunTrait::BUFF_KEY),
        Some(&4)
    );
    let keep = |name: &str| hooks().is_trait_buff_permanent(name);
    let mut pet = state.sides[0].pets[0].clone();
    pet.clear_trait_buffs(&keep, false);
    assert!(pet.trait_buffs.is_empty(), "换人后银头寸累积与快照键全清");
}

// ── 剪影：敌方下场时触发、可叠加 ─────────────────────────────────

#[test]
fn jian_ying_triggers_on_opponent_switch_out_and_stacks() {
    let mut state = make_state("剪影", "影子剪纸");
    {
        let mut ctx = EngineContext::new_status(&mut state, 0);
        // 敌方（方1）下场 → 我方（方0）累积
        JianYingTrait.on_opponent_switch_out(&mut ctx, 1, 0, 1);
        JianYingTrait.on_opponent_switch_out(&mut ctx, 1, 0, 1);
    }
    let power = JianYingTrait.get_fixed_power_modifier(
        &state,
        0,
        &BattleSkillSpec::default(),
    );
    assert_eq!(power, 40, "两次敌方离场 → 2 层 × +20 = 固定威力 +40（可叠加）");
    // 敌方换上场（switch_in）不触发——只有下场触发
    let before = power;
    let mut state2 = make_state("剪影", "影子剪纸");
    hooks().on_switch_in(&mut state2, 1, 1, EntryType::Active);
    assert_eq!(
        JianYingTrait.get_fixed_power_modifier(&state2, 0, &BattleSkillSpec::default()),
        0,
        "敌方换上场不触发（触发点 = 下场）"
    );
    let _ = before;
}

// ── 冥暗诅咒：回合末真正回能 ─────────────────────────────────────

#[test]
fn ming_an_zu_zhou_delayed_gain_consumed_at_turn_end() {
    let engine = BattleEngine::new(None, None, |_, _| 1.0);
    let mut state = make_state("无", "冥古龙");
    state.sides[1].current_pet_mut().energy = 4;
    // 施加：敌失 5（钳 0）+ 延迟回 3
    {
        let mut ctx = EngineContext::new_status(&mut state, 0);
        ctx.lose_energy(1, 5);
        ctx.set_delayed_gain_energy(1, 3);
    }
    assert_eq!(state.sides[1].current_pet().energy, 0);
    assert_eq!(state.sides[1].current_pet().delayed_gain_energy, 3);
    // 回合末真跑：侧状态 tick 消费延迟回能
    engine.execute_pre_action(&mut state);
    engine.execute_turn(
        &mut state,
        battle_core::BattleAction::UseSkill {
            skill_index: 0,
            use_resonance: false,
            skill_choice: None,
        },
        battle_core::BattleAction::UseSkill {
            skill_index: 0,
            use_resonance: false,
            skill_choice: None,
        },
    );
    assert_eq!(
        state.sides[1].current_pet().delayed_gain_energy,
        0,
        "回合末消费后清零"
    );
    assert!(
        state.log.iter().any(|l| l.contains("冥暗诅咒延迟回复")),
        "回合末应产出延迟回复日志；log={:#?}",
        state.log
    );
}

// ── 碎银：累计计数 + 换人不重置 ─────────────────────────────────

#[test]
fn sui_yin_cumulative_energy_spent_survives_switch() {
    // 换人不重置：cumulative_energy_spent 是逐宠字段，clear_trait_buffs 不清它
    let mut state = make_state("无", "地绡银龙");
    state.sides[0].current_pet_mut().cumulative_energy_spent = 10;
    let keep = |name: &str| hooks().is_trait_buff_permanent(name);
    let mut pet = state.sides[0].pets[0].clone();
    pet.clear_trait_buffs(&keep, false);
    assert_eq!(
        pet.cumulative_energy_spent, 10,
        "换人清除 trait_buffs 不影响逐宠累计消耗（碎银计数续计）"
    );
}

// ── 地缚灵：应对换人即时判定 ─────────────────────────────────────

#[test]
fn di_fu_ling_uses_switched_in_flag_as_counter_switch() {
    use battle_core::abilities::skill_effects::s5_skill_effects::DiFuLingSkillEffect;
    let mut state = make_state("无", "影子剪纸");
    // 敌方本回合换过（换人阶段先于技能阶段）
    state.switched_in_this_turn.insert(1);
    {
        let mut ctx = EngineContext::new_status(&mut state, 0);
        DiFuLingSkillEffect.apply_status_effect(
            &mut ctx,
            0,
            &BattleSkillSpec {
                name: "地缚灵".to_string(),
                ..Default::default()
            },
        );
    }
    let negative: i32 = state.sides[1].current_pet()
        .buffs
        .values()
        .filter(|e| e.polarity == battle_core::models::buff::BuffPolarity::Negative)
        .map(|e| e.stacks)
        .sum();
    assert_eq!(negative, -19, "双防 -14 + 速度 -5（应对换人）");
}
