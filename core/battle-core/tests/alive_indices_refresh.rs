//! ADR-298 D4-4（RM-OVL-006）· battle-core 侧回归：协议注入刷新 `pending_switch.alive_indices`。
//!
//! 背景（2026-11-10 实机局1 缺陷 #7/#3 族）：`pending_switch` 是阵亡时算出的**快照**；
//! 协议真值可在快照之后改写「某只已阵亡」⇒ 补位推荐指向死槽（军师推荐已下场精灵 /
//! 敌方技能面残留旧宠）。本批先落 **battle-core 侧单点**（`BattleSide::alive_pet_indices`
//! 上收 + `BattleState::refresh_pending_switch_alive_indices`）；wasm/ffi 注入接线在
//! 边界层文件释放后另行落地（两边界各一处调用）。
//!
//! 用例覆盖：快照过期剔除已阵亡 / 占位槽不进候选 / 无暂停无操作 / 变化留痕 /
//! `BattleSide::alive_pet_indices` 与 `FaintHandler` 委托壳同口径。

use battle_core::models::battle_pet_spec::PetStatsSpec;
use battle_core::models::battle_state::{BattleState, PendingSwitchRequest};
use battle_core::{BattlePetSpec, BattleSide, BattleTeamSpec, PetBattleState};

fn pet(id: &str, name: &str) -> (BattlePetSpec, PetBattleState) {
    let stats = PetStatsSpec {
        hp: 500,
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
        trait_name: None,
        skills: vec![],
        stats,
        base_stats: stats,
        ..Default::default()
    };
    let state = PetBattleState::new(spec.clone(), 1, 500, 10, 10);
    (spec, state)
}

/// 我方 4 只（槽 0 出战，槽 1/2/3 候补）+ 敌方 1 只。
fn build_state() -> BattleState {
    let mut my_pets = Vec::new();
    let mut my_specs = Vec::new();
    for i in 0..4 {
        let (spec, st) = pet(&format!("p1_{i}"), &format!("宠{i}"));
        my_specs.push(spec);
        my_pets.push(st);
    }
    let (en_spec, en_state) = pet("p2_0", "靶子");
    let side0 = BattleSide::new(
        BattleTeamSpec {
            player_id: "p1".into(),
            player_name: "p1".into(),
            pets: my_specs,
            ..Default::default()
        },
        my_pets,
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

#[test]
fn 刷新剔除快照内已阵亡的候选() {
    let mut s = build_state();
    // 快照：阵亡时 1/2/3 全存活
    s.pending_switch = Some(PendingSwitchRequest {
        side_idx: 0,
        alive_indices: vec![1, 2, 3],
        is_emergency: true,
        source: "test".to_string(),
        trigger_full_entry: false,
        is_faint: true,
        skip_new_pet_to_end: false,
        clears_stun_eligibility: false,
        choice: None,
                    ..Default::default()
                });
    // 协议真值后到：槽 2 已阵亡
    s.sides[0].pets[2].current_hp = 0;
    let refreshed = s.refresh_pending_switch_alive_indices().expect("有暂停应重算");
    assert_eq!(refreshed, vec![1, 3], "已阵亡的槽 2 必须从补位候选剔除");
    assert_eq!(s.pending_switch.as_ref().unwrap().alive_indices, vec![1, 3]);
    // 留痕：变化发生时引擎日志必须有据可查（L1-019）
    assert!(
        s.log.iter().any(|l| l.contains("D4-4 协议注入刷新补位候选")),
        "候选变化必须留痕，日志：{:?}",
        s.log
    );
}

#[test]
fn 刷新不把占位槽当候选() {
    let mut s = build_state();
    s.pending_switch = Some(PendingSwitchRequest {
        side_idx: 0,
        alive_indices: vec![1, 2, 3],
        is_emergency: false,
        source: "test".to_string(),
        trigger_full_entry: false,
        is_faint: true,
        skip_new_pet_to_end: false,
        clears_stun_eligibility: false,
        choice: None,
                    ..Default::default()
                });
    // 槽 1 变为占位（阵容未揭示语义）
    s.sides[0].pets[1].is_placeholder = true;
    let refreshed = s.refresh_pending_switch_alive_indices().expect("有暂停应重算");
    assert_eq!(refreshed, vec![2, 3], "占位槽不可作为换人目标（真全灭不撑过）");
}

#[test]
fn 无暂停时刷新是无操作() {
    let mut s = build_state();
    assert!(s.refresh_pending_switch_alive_indices().is_none());
    assert!(s.pending_switch.is_none());
    assert!(s.log.is_empty(), "无变化不得留痕");
}

#[test]
fn battle_side_口径_排除当前出战与阵亡() {
    // FaintHandler::alive_pet_indices 已是 pub(crate) 委托壳（crate 内编译保证同口径），
    // 集成测试只锁 BattleSide 公有面的语义。
    let mut s = build_state();
    s.sides[0].pets[2].current_hp = 0; // 槽 2 阵亡
    let ids = s.sides[0].alive_pet_indices();
    assert_eq!(ids, vec![1, 3]);
    assert!(!ids.contains(&s.sides[0].current_idx), "排除当前出战");
}

#[test]
fn 候选未变化时不留痕() {
    let mut s = build_state();
    s.pending_switch = Some(PendingSwitchRequest {
        side_idx: 0,
        alive_indices: vec![1, 2, 3],
        is_emergency: false,
        source: "test".to_string(),
        trigger_full_entry: false,
        is_faint: true,
        skip_new_pet_to_end: false,
        clears_stun_eligibility: false,
        choice: None,
                    ..Default::default()
                });
    let _ = s.refresh_pending_switch_alive_indices();
    assert!(
        !s.log.iter().any(|l| l.contains("D4-4")),
        "候选未变化不得留痕（防日志刷屏）"
    );
}
