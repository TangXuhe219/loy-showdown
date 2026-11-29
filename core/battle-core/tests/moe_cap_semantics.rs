//! 萌化上限系统回归（2026-09-21 用户口径，权威语义）。
//!
//! 用户口径原文要点：
//! - 3 阶形态（无首领化）精灵：最多受 2 层萌化退回到第一阶；
//! - 有首领化形态的精灵：萌化先退回首领化前一形态，再被萌化按无首领链
//!   继续退化（严格按照进化链退化）；被萌化时特性保留首领化的特性；
//! - 「无忧无虑」精灵（菊花梨，单形态）：可被无限萌化——形态不变、
//!   层数一直叠加、下场不清除；
//! - 本身无进化链的单形态精灵不受萌化影响；首领化的单形态精灵被萌化后退回。
//!
//! ✅ 符合 L1-003（业务下沉 Rust Core）、L1-018（规则真源 = 引擎 + 用户拍板）、L2-004

use battle_core::engine::{EffectContext, EngineContext};
use battle_core::models::battle_pet_spec::{BattlePetSpec, DevolutionStage, PetStatsSpec};
use battle_core::{BattleSide, BattleState, BattleTeamSpec, PetBattleState};

fn pet(id: &str, trait_name: Option<&str>, chain_stages: Option<usize>) -> PetBattleState {
    let stats = PetStatsSpec {
        hp: 60,
        attack: 100,
        magic_attack: 100,
        defense: 100,
        magic_defense: 100,
        speed: 100,
    };
    let spec = BattlePetSpec {
        id: id.to_string(),
        name: "测试精灵".to_string(),
        types: vec!["normal".to_string()],
        level: 50,
        trait_name: trait_name.map(|s| s.to_string()),
        skills: vec![],
        stats,
        base_stats: stats,
        ..Default::default()
    };
    let mut pet = PetBattleState::new(spec, 1, 600, 10, 10);
    if let Some(n) = chain_stages {
        // 退化链各阶六维用非零值（recompute_max_hp 的数据完整性防御要求 > 0）
        pet.spec.devolution_chain = Some(
            (0..n)
                .map(|i| DevolutionStage {
                    hp: 60,
                    attack: 100 + i as i32,
                    magic_attack: 100,
                    defense: 100,
                    magic_defense: 100,
                    speed: 100,
                    name: None,
                    trait_name: None,
                })
                .collect(),
        );
    }
    pet
}

fn state_with(my: PetBattleState) -> BattleState {
    let spec = my.spec.clone();
    let side0 = BattleSide::new(
        BattleTeamSpec {
            player_id: "p1".into(),
            player_name: "p1".into(),
            pets: vec![spec],
            ..Default::default()
        },
        vec![my],
    );
    let enemy = pet("p2_0", None, None);
    let en_spec = enemy.spec.clone();
    let side1 = BattleSide::new(
        BattleTeamSpec {
            player_id: "p2".into(),
            player_name: "p2".into(),
            pets: vec![en_spec],
            ..Default::default()
        },
        vec![enemy],
    );
    BattleState::new(vec![side0, side1])
}

fn moe(state: &mut BattleState, stacks: i32) {
    let mut ctx = EngineContext::new_status(state, 0);
    ctx.add_moe_stacks(0, stacks);
}

/// 3 阶精灵：最多受 2 层萌化退回到第一阶，第 3 层被拒绝。
#[test]
fn three_stage_pet_caps_at_two_moe() {
    let mut state = state_with(pet("p1_0", None, Some(3)));
    moe(&mut state, 1);
    assert_eq!(state.sides[0].current_pet().moe_stacks, 1);
    moe(&mut state, 1);
    assert_eq!(state.sides[0].current_pet().moe_stacks, 2);
    // 已到链首（第一阶），第 3 层无效
    moe(&mut state, 1);
    assert_eq!(state.sides[0].current_pet().moe_stacks, 2, "达上限后不再叠加");
}

/// 无进化链单形态精灵：不受萌化影响（层数不叠加）。
#[test]
fn chainless_single_form_pet_immune_to_moe() {
    let mut state = state_with(pet("p1_0", None, None));
    moe(&mut state, 3);
    assert_eq!(
        state.sides[0].current_pet().moe_stacks, 0,
        "无链单形态精灵不受萌化影响"
    );
}

/// 无忧无虑（菊花梨形态：单条链）：无限萌化——层数一直叠加。
#[test]
fn carefree_pet_stacks_without_limit() {
    let mut state = state_with(pet("p1_0", Some("无忧无虑"), Some(1)));
    for i in 1..=5 {
        moe(&mut state, 1);
        assert_eq!(state.sides[0].current_pet().moe_stacks, i, "层数持续叠加");
    }
}

/// 无忧无虑单链精灵：形态不变（名称/特性不变、层数叠加）。
#[test]
fn carefree_pet_form_unchanged() {
    let mut state = state_with(pet("p1_0", Some("无忧无虑"), Some(1)));
    let name_before = state.sides[0].current_pet().spec.name.clone();
    moe(&mut state, 3);
    let p = state.sides[0].current_pet();
    assert_eq!(p.spec.name, name_before, "形态名不变");
    assert_eq!(p.spec.trait_name.as_deref(), Some("无忧无虑"), "特性不变");
    assert_eq!(p.moe_stacks, 3);
}

/// 首领化精灵被萌化：首层退回首领化前一形态，特性保留首领特性
/// （retains_leader_traits），后续层按无首领链继续退化。
#[test]
fn leader_form_retreats_to_preleader_then_chain() {
    let mut my = pet("p1_0", None, Some(3));
    my.spec.has_leader_form = true;
    let mut state = state_with(my);
    // 首领化：链末位 + has_leader_form → 直接首领化（对齐 Dart transformToLeader）
    assert!(state.sides[0].current_pet_mut().transform_to_leader());
    {
        let p = state.sides[0].current_pet();
        assert!(p.is_leader_transformed, "前置：已首领化");
    }
    // 第 1 层萌化：退出首领化 → 前一形态（index 保持链末 = 首领化前一形态），
    // 特性保留首领特性（retains_leader_traits）
    moe(&mut state, 1);
    {
        let p = state.sides[0].current_pet();
        assert!(!p.is_leader_transformed, "首层萌化退出首领化");
        assert!(p.retains_leader_traits, "特性保留首领特性");
        assert_eq!(p.evolution_stage_index, Some(2), "停在前一形态位");
        assert_eq!(p.moe_stacks, 1);
    }
    // 第 2 层：按无首领链继续退化 → index 1
    moe(&mut state, 1);
    {
        let p = state.sides[0].current_pet();
        assert_eq!(p.evolution_stage_index, Some(1), "继续链内退化");
        assert_eq!(p.moe_stacks, 2);
    }
    // 第 3 层：→ index 0（第一阶）
    moe(&mut state, 1);
    {
        let p = state.sides[0].current_pet();
        assert_eq!(p.evolution_stage_index, Some(0), "退到第一阶");
        assert_eq!(p.moe_stacks, 3);
    }
    // 第 4 层：链首，拒绝
    moe(&mut state, 1);
    assert_eq!(state.sides[0].current_pet().moe_stacks, 3, "链首后拒绝");
}

/// 首领化的无链单形态精灵：被萌化退回首领化（1 层后拒绝）。
#[test]
fn chainless_leader_form_retreats_once() {
    let mut my = pet("p1_0", None, None);
    my.spec.has_leader_form = true;
    let mut state = state_with(my);
    state.sides[0].current_pet_mut().transform_to_leader();
    assert!(state.sides[0].current_pet().is_leader_transformed);
    moe(&mut state, 1);
    {
        let p = state.sides[0].current_pet();
        assert!(!p.is_leader_transformed, "首领化被萌化退回");
        assert_eq!(p.moe_stacks, 1);
    }
    moe(&mut state, 1);
    assert_eq!(state.sides[0].current_pet().moe_stacks, 1, "无链，后续拒绝");
}

/// 萌化层数下场不清除：clear_default_buffs（换人清增益）不影响 moe_stacks。
#[test]
fn moe_stacks_survive_switch_clear() {
    let mut state = state_with(pet("p1_0", Some("无忧无虑"), Some(1)));
    moe(&mut state, 2);
    state.sides[0].current_pet_mut().clear_default_buffs();
    assert_eq!(
        state.sides[0].current_pet().moe_stacks, 2,
        "萌化层数下场不清除"
    );
}

/// 退化切换六维与名称（链内退化生效，与 Dart _applyDevolution 的表现切换一致）。
#[test]
fn devolution_applies_stage_stats() {
    let stats = PetStatsSpec {
        hp: 60,
        attack: 200,
        magic_attack: 100,
        defense: 100,
        magic_defense: 100,
        speed: 100,
    };
    let spec = BattlePetSpec {
        id: "p1_0".to_string(),
        name: "三阶形态".to_string(),
        types: vec!["normal".to_string()],
        level: 50,
        skills: vec![],
        stats,
        base_stats: stats,
        ..Default::default()
    };
    let mut my = PetBattleState::new(spec, 1, 600, 10, 10);
    my.spec.devolution_chain = Some(vec![
        DevolutionStage {
            name: Some("一阶形态".to_string()),
            attack: 80,
            hp: 60,
            magic_attack: 100,
            defense: 100,
            magic_defense: 100,
            speed: 100,
            trait_name: None,
        },
        DevolutionStage {
            name: Some("二阶形态".to_string()),
            attack: 140,
            hp: 60,
            magic_attack: 100,
            defense: 100,
            magic_defense: 100,
            speed: 100,
            trait_name: None,
        },
        DevolutionStage {
            name: Some("三阶形态".to_string()),
            attack: 200,
            hp: 60,
            magic_attack: 100,
            defense: 100,
            magic_defense: 100,
            speed: 100,
            trait_name: None,
        },
    ]);
    let mut state = state_with(my);
    moe(&mut state, 1);
    {
        let p = state.sides[0].current_pet();
        assert_eq!(p.evolution_stage_index, Some(1));
        assert_eq!(p.spec.name, "二阶形态", "退化后名称切换");
        assert_eq!(p.spec.stats.attack, 140, "退化后六维切换");
    }
    moe(&mut state, 1);
    {
        let p = state.sides[0].current_pet();
        assert_eq!(p.evolution_stage_index, Some(0));
        assert_eq!(p.spec.name, "一阶形态");
        assert_eq!(p.spec.stats.attack, 80);
    }
}
