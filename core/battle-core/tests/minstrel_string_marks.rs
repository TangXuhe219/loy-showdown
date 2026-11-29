//! 「吟游之弦」印记共存机制回归（2026-09-21 落地）。
//!
//! 种子库语义：「赋予的印记不会替换其他印记，而是同时生效。」
//! 对齐 Dart `BattleState.hasMinstrelString` / `applyMark` /
//! `_addCoexistingMark` / `_replaceOrStackMark`：
//! - 在场时：同类型叠加层数，异类型追加 extras 共存，**只施加目标方**
//!   （2026-10-17 用户裁定：「同时生效」=与已有印记共存，**不镜像给对手方**；
//!   此前 Dart 对齐的「双方同加」已废）；
//! - 不在场时：同类型叠加，异类型**替换**主印记，仅施加目标方；
//! - 里拉鳐在场期间产生的 extras **不因其下场而回收**（2026-10-17 裁定）。
//!
//! 此前 Rust `BattleSide::add_mark` 把共存行为硬编码为默认（无主印记槽就
//! push extras），等价于「全员自带吟游之弦」——语义反向。本文件锁定修正后行为。
//!
//! 印记极性（team_mark.rs）：Wet/Attack/Charge 为正面，Meteor/Slow 为负面。
//!
//! ✅ 符合 L1-003（业务下沉 Rust Core）、L1-018（规则真源 = 引擎 + 官方文本）、L2-004

use battle_core::models::battle_pet_spec::PetStatsSpec;
use battle_core::models::team_mark::MarkType;
use battle_core::{
    BattlePetSpec, BattleSide, BattleState, BattleTeamSpec, PetBattleState,
};

fn pet(id: &str, name: &str, trait_name: Option<&str>) -> (BattlePetSpec, PetBattleState) {
    let stats = PetStatsSpec {
        hp: 600,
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
        trait_name: trait_name.map(|s| s.to_string()),
        skills: vec![],
        stats,
        base_stats: stats,
        ..Default::default()
    };
    let state = PetBattleState::new(spec.clone(), 1, 600, 10, 10);
    (spec, state)
}

fn battle_state(my_trait: Option<&str>) -> BattleState {
    let (my_spec, my_state) = pet("p1_0", "我方", my_trait);
    let (en_spec, en_state) = pet("p2_0", "敌方", None);
    let side0 = BattleSide::new(
        BattleTeamSpec { player_id: "p1".into(), player_name: "p1".into(), pets: vec![my_spec], ..Default::default() },
        vec![my_state],
    );
    let side1 = BattleSide::new(
        BattleTeamSpec { player_id: "p2".into(), player_name: "p2".into(), pets: vec![en_spec], ..Default::default() },
        vec![en_state],
    );
    BattleState::new(vec![side0, side1])
}

/// 常规模式：同极性异类型印记**替换**主印记（无吟游之弦）。
#[test]
fn normal_mode_different_type_replaces_primary() {
    let mut state = battle_state(None);
    state.apply_mark(0, MarkType::Wet, 2);
    state.apply_mark(0, MarkType::Attack, 3);
    let side = &state.sides[0];
    assert_eq!(
        side.pos_mark.as_ref().map(|m| (m.r#type, m.stacks)),
        Some((MarkType::Attack, 3)),
        "异类型应替换主印记"
    );
    assert!(side.extra_pos_marks.is_empty(), "常规模式不产生 extras");
}

/// 常规模式：同类型印记叠加层数。
#[test]
fn normal_mode_same_type_stacks() {
    let mut state = battle_state(None);
    state.apply_mark(0, MarkType::Wet, 2);
    state.apply_mark(0, MarkType::Wet, 1);
    assert_eq!(
        state.sides[0].pos_mark.as_ref().map(|m| (m.r#type, m.stacks)),
        Some((MarkType::Wet, 3)),
        "同类型应叠加 2+1=3 层"
    );
}

/// 常规模式：仅目标方被施加。
#[test]
fn normal_mode_applies_to_target_side_only() {
    let mut state = battle_state(None);
    state.apply_mark(0, MarkType::Wet, 2);
    assert!(state.sides[0].pos_mark.is_some(), "目标方应持有印记");
    assert!(state.sides[1].pos_mark.is_none(), "对手方不应被波及");
}

/// 吟游之弦在场：同极性异类型**共存**（对齐 Dart `_addCoexistingMark`：
/// 主印记为空时也追加 extras——共存模式下印记全部落 extras，主槽保持空；
/// 查询侧 stacks_of 聚合两处，展示侧遍历 primary+extras，行为等价）。
#[test]
fn minstrel_mode_different_type_coexists() {
    let mut state = battle_state(Some("吟游之弦"));
    state.apply_mark(0, MarkType::Wet, 2);
    state.apply_mark(0, MarkType::Attack, 3);
    let side = &state.sides[0];
    assert!(
        side.pos_mark.is_none(),
        "共存模式下主槽保持空（对齐 Dart）"
    );
    let flat: Vec<(MarkType, i32)> = side
        .extra_pos_marks
        .iter()
        .map(|m| (m.r#type, m.stacks))
        .collect();
    assert_eq!(
        flat,
        vec![(MarkType::Wet, 2), (MarkType::Attack, 3)],
        "两类印记应共存于 extras 且不互相替换"
    );
}

/// 吟游之弦在场：同类型叠加同一 extras 条目层数（不产生重复条目）。
#[test]
fn minstrel_mode_same_type_stacks_entry() {
    let mut state = battle_state(Some("吟游之弦"));
    state.apply_mark(0, MarkType::Wet, 2);
    state.apply_mark(0, MarkType::Wet, 1);
    let side = &state.sides[0];
    assert_eq!(side.extra_pos_marks.len(), 1, "同类型不产生重复条目");
    assert_eq!(
        side.extra_pos_marks.first().map(|m| (m.r#type, m.stacks)),
        Some((MarkType::Wet, 3)),
        "同类型叠加 2+1=3 层"
    );
}

/// 吟游之弦在场：印记**只施加给目标方**，不镜像（2026-10-17 用户裁定：
/// 「施加给某一方就是施加给某一方」，旧「双方同加」系误读「同时生效」已废）。
#[test]
fn minstrel_mode_applies_to_target_side_only() {
    let mut state = battle_state(Some("吟游之弦"));
    state.apply_mark(0, MarkType::Wet, 2);
    assert_eq!(state.sides[0].stacks_of(MarkType::Wet), 2, "目标方被施加");
    assert_eq!(state.sides[1].stacks_of(MarkType::Wet), 0, "对手方不应被镜像");
}

/// 吟游之弦在场期间产生的 extras 不因其下场而回收（2026-10-17 裁定）：
/// 换下里拉鳐（特性消失）后 extras 保留；此后常规替换只动主槽、不触及 extras。
#[test]
fn minstrel_extras_survive_holder_leaving() {
    let mut state = battle_state(Some("吟游之弦"));
    state.apply_mark(0, MarkType::Wet, 2); // 共存模式：落 extras
    state.apply_mark(0, MarkType::Attack, 3); // extras
    // 里拉鳐下场（换为无特性精灵）
    state.sides[0].current_pet_mut().spec.trait_name = None;
    assert!(
        !state.sides[0].extra_pos_marks.is_empty(),
        "extras 不因里拉鳐下场回收"
    );
    // 此后常规替换模式：新印记落主槽，extras 不受影响（多印记持续存在）
    state.apply_mark(0, MarkType::Charge, 1);
    assert_eq!(state.sides[0].stacks_of(MarkType::Wet), 2, "extras 存续");
    assert_eq!(state.sides[0].stacks_of(MarkType::Attack), 3, "extras 存续");
    assert_eq!(state.sides[0].stacks_of(MarkType::Charge), 1, "新印记落主槽");
    // 同极再施加只替换主槽，extras 仍不动
    state.apply_mark(0, MarkType::Wind, 1);
    assert_eq!(state.sides[0].stacks_of(MarkType::Charge), 0, "主槽被替换");
    assert_eq!(state.sides[0].stacks_of(MarkType::Wind), 1);
    assert_eq!(state.sides[0].stacks_of(MarkType::Wet), 2, "替换不触及 extras");
}

/// 吟游之弦在场：异类型共存时 stacks_of 聚合两处层数（星痕/多维击打查询口径）。
#[test]
fn minstrel_mode_stacks_of_aggregates_extras() {
    let mut state = battle_state(Some("吟游之弦"));
    state.apply_mark(0, MarkType::Wet, 2);
    state.apply_mark(0, MarkType::Attack, 3);
    assert_eq!(state.sides[0].stacks_of(MarkType::Wet), 2);
    assert_eq!(state.sides[0].stacks_of(MarkType::Attack), 3);
}

/// 任一方在场持有即生效：我方无特性、敌方在场持有 → 共存触发。
#[test]
fn minstrel_requires_on_field_any_side() {
    let mut state = battle_state(None);
    // 手动把敌方在场精灵特性改为吟游之弦（模拟对方持有）
    state.sides[1].current_pet_mut().spec.trait_name = Some("吟游之弦".to_string());
    state.apply_mark(0, MarkType::Wet, 2);
    state.apply_mark(0, MarkType::Attack, 3);
    assert!(
        !state.sides[0].extra_pos_marks.is_empty(),
        "任一方在场持有即触发共存"
    );
}
