//! 「狂欢开始」随机精灵交换规则（规则A，2026-11-20 用户裁定）回归。
//!
//! 规则（DB 特性原文「背包变化出随机精灵（只能与本精灵互换）」+ 用户拍板）：
//! ① 随机宠在场 ⇒ 只能换回持有者（既有行为，回归锚）
//! ② 普通队友在场 ⇒ 随机宠不可换入（只有持有者为当前出战才允许换入）
//! ③ 持有者（方舟）阵亡 ⇒ 随机宠永久锁死（用户新规则：方舟阵亡后无法换上随机 3 只）
//!
//! 单一实现 = `BattleSide::switch_in_candidates` / `faint_switch_candidates`；
//! 消费面 = legal_action_generator / switch_phase_resolver / faint_handler /
//! refresh_pending_switch_alive_indices / skill_phase_resolver(脱离) / wasm 边界。
//! 本文件锁定前三面的可观察行为 + 暂停刷新不丢过滤。
//!
//! ✅ 符合 L1-003（业务下沉 Rust Core）、L1-016（规则单一实现）、L1-018

use battle_core::engine::legal_action_generator::LegalActionGenerator;
use battle_core::models::battle_state::PendingSwitchRequest;
use battle_core::{
    BattleAction, BattlePetSpec, BattleSide, BattleSkillSpec, BattleState, BattleTeamSpec,
    PetBattleState,
};

fn spec(id: &str, name: &str) -> BattlePetSpec {
    BattlePetSpec {
        id: id.to_string(),
        name: name.to_string(),
        types: vec!["normal".to_string()],
        skills: vec![BattleSkillSpec {
            id: format!("{id}_s"),
            name: "撞击".to_string(),
            power: 40,
            r#type: "normal".to_string(),
            category: "physical".to_string(),
            energy_cost: 1,
            ..Default::default()
        }],
        ..Default::default()
    }
}

fn pet(id: &str, name: &str) -> PetBattleState {
    PetBattleState::new(spec(id, name), 1, 600, 10, 10)
}

/// 我方阵容（索引固定）：0=方舟持有者，1/2=随机精灵（source=0），3/4=普通队友。
/// `fainted` 列出阵亡索引；敌方（side1）单只存活。
fn carnival_state(current: usize, fainted: &[usize]) -> BattleState {
    let mut pets = vec![
        pet("p1_0", "方舟"),
        pet("p1_1", "随机A"),
        pet("p1_2", "随机B"),
        pet("p1_3", "队友A"),
        pet("p1_4", "队友B"),
    ];
    pets[1].is_random_pet = true;
    pets[1].random_pet_source_idx = Some(0);
    pets[2].is_random_pet = true;
    pets[2].random_pet_source_idx = Some(0);
    for (i, p) in pets.iter_mut().enumerate() {
        if fainted.contains(&i) {
            p.fainted = true;
        }
    }
    let specs: Vec<BattlePetSpec> = pets.iter().map(|p| p.spec.clone()).collect();
    let side0 = BattleSide::new(
        BattleTeamSpec {
            player_id: "p1".into(),
            player_name: "我方".into(),
            pets: specs,
            ..Default::default()
        },
        pets,
    );
    let side1 = BattleSide::new(
        BattleTeamSpec {
            player_id: "p2".into(),
            player_name: "敌方".into(),
            pets: vec![spec("p2_0", "敌方")],
            ..Default::default()
        },
        vec![pet("p2_0", "敌方")],
    );
    let mut state = BattleState::new(vec![side0, side1]);
    state.sides[0].current_idx = current;
    state
}

fn switch_targets(state: &BattleState) -> Vec<usize> {
    LegalActionGenerator
        .generate_actions(state, 0)
        .into_iter()
        .filter_map(|a| match a {
            BattleAction::SwitchPet { pet_index, .. } => Some(pet_index),
            _ => None,
        })
        .collect()
}

/// ① 随机宠在场 ⇒ 换人目标只有持有者（既有狂欢锁，回归锚）。
#[test]
fn random_pet_on_field_only_owner_switchable() {
    let state = carnival_state(1, &[]);
    assert_eq!(switch_targets(&state), vec![0], "随机宠在场只能换回方舟");
    assert_eq!(state.sides[0].switch_in_candidates(), vec![0]);
}

/// ②a 持有者（方舟）在场 ⇒ 随机宠与普通队友都可换入（方舟→队友是普通换人）。
#[test]
fn owner_on_field_random_pets_switchable() {
    let state = carnival_state(0, &[]);
    assert_eq!(switch_targets(&state), vec![1, 2, 3, 4]);
}

/// ②b 普通队友在场 ⇒ 随机宠不可换入（随机宠只与持有者互换，DB 原文口径）。
#[test]
fn normal_pet_on_field_blocks_random_switch_in() {
    let state = carnival_state(3, &[]);
    let targets = switch_targets(&state);
    assert!(
        !targets.contains(&1) && !targets.contains(&2),
        "普通队友在场不可换入随机宠，实际 {targets:?}"
    );
    assert!(targets.contains(&0), "持有者可换入（普通换人）");
    assert!(targets.contains(&4), "其他普通队友可换入");
}

/// ③ 持有者阵亡 ⇒ 随机宠永久锁死（规则A：方舟阵亡后无法换上随机 3 只）。
#[test]
fn dead_owner_locks_random_pets_forever() {
    let state = carnival_state(3, &[0]);
    let targets = switch_targets(&state);
    assert!(
        !targets.contains(&1) && !targets.contains(&2),
        "方舟阵亡后随机宠不可换入，实际 {targets:?}"
    );
    assert_eq!(targets, vec![4], "只剩普通队友可换");
}

/// 阵亡补位：随机宠阵亡 ⇒ 替补只能是持有者（既有阶段E-4，回归锚）。
#[test]
fn faint_random_pet_replacement_owner_only() {
    let state = carnival_state(1, &[1]);
    assert_eq!(state.sides[0].faint_switch_candidates(), vec![0]);
}

/// 阵亡补位：持有者阵亡 ⇒ 随机宠不进候选（规则A）。
#[test]
fn faint_owner_replacement_excludes_random_pets() {
    let state = carnival_state(0, &[0]);
    assert_eq!(state.sides[0].faint_switch_candidates(), vec![3, 4]);
}

/// 阵亡补位：普通队友阵亡 ⇒ 随机宠不进候选（口径②）。
#[test]
fn faint_normal_pet_replacement_excludes_random_pets() {
    let state = carnival_state(3, &[3]);
    let cands = state.sides[0].faint_switch_candidates();
    assert!(!cands.contains(&1) && !cands.contains(&2), "实际 {cands:?}");
    assert_eq!(cands, vec![0, 4]);
}

/// 暂停刷新（协议注入路径）不得把候选扩回全量：随机宠阵亡 ⇒ 刷新后仍只留持有者。
#[test]
fn refresh_pending_switch_preserves_carnival_filter() {
    let mut state = carnival_state(1, &[1]);
    state.pending_switch = Some(PendingSwitchRequest {
        side_idx: 0,
        alive_indices: vec![0, 3, 4], // 过期快照（未含狂欢过滤）
        is_emergency: false,
        source: "faint".to_string(),
        trigger_full_entry: true,
        is_faint: true,
        skip_new_pet_to_end: false,
        clears_stun_eligibility: false,
        choice: None,
                    ..Default::default()
                });
    let refreshed = state.refresh_pending_switch_alive_indices();
    assert_eq!(refreshed, Some(vec![0]), "刷新后候选应保持「只回持有者」");
    assert_eq!(state.pending_switch.as_ref().unwrap().alive_indices, vec![0]);
}

/// 暂停刷新对方舟阵亡的补位同样生效：不得把随机宠重新列入。
#[test]
fn refresh_pending_switch_owner_dead_excludes_random() {
    let mut state = carnival_state(0, &[0]);
    state.pending_switch = Some(PendingSwitchRequest {
        side_idx: 0,
        alive_indices: vec![1, 3, 4], // 过期快照（含随机宠）
        is_emergency: false,
        source: "faint".to_string(),
        trigger_full_entry: true,
        is_faint: true,
        skip_new_pet_to_end: false,
        clears_stun_eligibility: false,
        choice: None,
                    ..Default::default()
                });
    let refreshed = state.refresh_pending_switch_alive_indices();
    assert_eq!(refreshed, Some(vec![3, 4]));
}

#[test]
fn carnival_draws_three_once_and_binds_them_to_the_owner() {
    use battle_core::abilities::r#trait::EntryType;
    let mut state = carnival_state(3, &[]);
    let side = &mut state.sides[0];
    side.pets[3].spec.trait_name = Some("狂欢开始".into());
    state.random_pet_pool = ["甲", "乙", "丙", "丁"].iter().map(|name| pet(name, name)).collect();
    let hooks = battle_core::BattleEngine::new(None, None, |_, _| 1.0).ability_hooks;
    let start = state.sides[0].pets.len();
    hooks.on_switch_in(&mut state, 0, 3, EntryType::Initial);
    let team = &state.sides[0].pets;
    assert_eq!(team.len(), start + 3);
    for p in &team[start..] {
        assert!(p.is_random_pet);
        assert_eq!(p.random_pet_source_idx, Some(3));
    }
    assert_eq!(state.random_pet_pool.len(), 1);
    hooks.on_switch_in(&mut state, 0, 3, EntryType::Active);
    assert_eq!(state.sides[0].pets.len(), start + 3);
    assert_eq!(state.random_pet_pool.len(), 1);
}
