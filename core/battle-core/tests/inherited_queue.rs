//! 增益继承队列语义回归（ADR-122 P0 · CORR-BATTLE-018①，2026-10-15）
//!
//! 背景（本文件为谁而立）
//! ----------------------
//! `apply_inherited_*` 三通道此前「消费不清槽」——队列会向之后**每一次**换入
//! 重复送达（茶多芬回血、击鼓传花增益快照、掩护减伤反复生效），违反「一次性消费」
//! 文档契约；且阵亡换入也会送达，等于「死切送增益」，违反游戏规则
//! （用户 2026-10-15 裁定「死切没法送增益」）。
//!
//! 断言口径（官方描述文本 = 语义真源，CORR-BATTLE-003）
//! ----------------------------------------------
//! - 击鼓传花：「自己脱离，下个入场精灵继承自己增益。」→ 继承与脱离绑定；
//! - 掩护：「减伤70%，紧急脱离，应对攻击：下个入场精灵获得减伤。」
//!   → 紧急脱离（非阵亡）的接位宠**必须送达**；
//! - 阵亡换入不送达、队列作废（用户裁定）。
//!
//! ✅ 符合 L1-018（数值/规则真源 = 引擎）、L2-004（可脱离平台单测）

use battle_core::models::battle_state::InheritedSwitchInBuff;
use battle_core::{
    BattlePetSpec, BattleSide, BattleState, BattleTeamSpec, FaintHandler, PetBattleState,
};

fn pet(id: &str, name: &str, max_hp: i32, current_hp: i32) -> (BattlePetSpec, PetBattleState) {
    let spec = BattlePetSpec {
        id: id.to_string(),
        name: name.to_string(),
        types: vec!["normal".to_string()],
        level: 50,
        ..Default::default()
    };
    let mut state = PetBattleState::new(spec.clone(), 1, max_hp, 10, 10);
    state.current_hp = current_hp;
    (spec, state)
}

/// 单侧两宠（0=当前 max500/cur300，1=接位 max500/cur200），敌侧一只靶子。
fn build_side() -> BattleState {
    let (s0, p0) = pet("a0", "在场", 500, 300);
    let (s1, p1) = pet("a1", "接位", 500, 200);
    let (e0, ep0) = pet("b0", "靶子", 999, 999);
    let side0 = BattleSide::new(
        BattleTeamSpec {
            player_id: "p1".into(),
            player_name: "p1".into(),
            pets: vec![s0, s1],
            ..Default::default()
        },
        vec![p0, p1],
    );
    let side1 = BattleSide::new(
        BattleTeamSpec {
            player_id: "p2".into(),
            player_name: "p2".into(),
            pets: vec![e0],
            ..Default::default()
        },
        vec![ep0],
    );
    BattleState::new(vec![side0, side1])
}

/// 队列样本：回血 20% + 减伤 0.3 + 一条增益快照。
fn queue_sample(side: &mut BattleSide) {
    side.inherited_switch_in_buff = Some(InheritedSwitchInBuff {
        heal_ratio: 0.2,
        buff_key: None,
        buff_stacks: 0,
        default_buff_entries: None,
        immune_statuses: Default::default(),
        energy_recovery: 0,
    });
    side.inherited_damage_reduction = Some(0.30);
}

/// 一次性消费：apply 两次只送达一次（回血只加一次、减伤只乘一次）。
#[test]
fn inherited_queue_is_one_shot() {
    let mut state = build_side();
    queue_sample(&mut state.sides[0]);

    // 第一次消费：接位宠（当前在场 idx=0 持有 300/500）吃到回血与减伤。
    state.sides[0].apply_inherited_switch_in_buff();
    state.sides[0].apply_inherited_damage_reduction();
    let hp_after_first = state.sides[0].current_pet().current_hp;
    let mult_after_first = state.sides[0].current_pet().incoming_damage_multiplier_this_turn;
    assert_eq!(hp_after_first, 300 + 100, "回血 20%×500 应只送达一次");
    assert_eq!(mult_after_first, Some(0.30), "减伤应为 0.30（一次）");

    // 第二次消费：队列已清，不得重复送达。
    state.sides[0].apply_inherited_switch_in_buff();
    state.sides[0].apply_inherited_damage_reduction();
    assert_eq!(
        state.sides[0].current_pet().current_hp,
        hp_after_first,
        "队列清槽后二次 apply 不得再回血"
    );
    assert_eq!(
        state.sides[0].current_pet().incoming_damage_multiplier_this_turn,
        Some(0.30),
        "队列清槽后二次 apply 不得把减伤叠成 0.09"
    );
}

/// 阵亡换入不送达：队列作废，接位宠无任何继承收益（CORR-BATTLE-018①「死切不送增益」）。
#[test]
fn faint_switch_delivers_nothing_and_drops_queue() {
    let mut state = build_side();
    queue_sample(&mut state.sides[0]);

    let handler = FaintHandler::default();
    handler.complete_faint_switch(&mut state, 0, 1);

    assert_eq!(state.sides[0].current_idx, 1, "应换到接位宠");
    assert_eq!(
        state.sides[0].current_pet().current_hp, 200,
        "阵亡换入不得吃到继承回血"
    );
    assert!(
        state.sides[0].current_pet().incoming_damage_multiplier_this_turn.is_none(),
        "阵亡换入不得吃到继承减伤"
    );
    assert!(state.sides[0].inherited_switch_in_buff.is_none(), "队列应作废");
    assert!(state.sides[0].inherited_damage_reduction.is_none(), "队列应作废");
    assert!(state.sides[0].inherited_stat_buffs.is_none(), "队列应作废");
    assert!(state.sides[0].inherited_permanent_buffs.is_none(), "队列应作废");
}

/// 赤子之心「全技能永久能耗-2」：击鼓传花快照 → 接位宠继承，且一次性消费。
#[test]
fn permanent_cost_reduction_inherits_once() {
    let mut state = build_side();
    state.sides[0]
        .current_pet_mut()
        .trait_buffs
        .insert("permanentCostReduction".to_string(), 4);
    // 接位宠自身已有 2 层：继承后应相加为 6（不是覆盖）。
    state.sides[0].pets[1]
        .trait_buffs
        .insert("permanentCostReduction".to_string(), 2);
    state.sides[0].snapshot_permanent_cost_reduction_to_inherited();
    assert_eq!(
        state.sides[0].inherited_permanent_cost_reduction,
        Some(4),
        "快照应记录当前精灵的永久减耗层数"
    );

    let handler = FaintHandler::default();
    handler.complete_force_switch(&mut state, 0, 1, false, true, false);

    assert_eq!(
        state.sides[0]
            .current_pet()
            .trait_buffs
            .get("permanentCostReduction"),
        Some(&6),
        "接位宠应继承 4 层并叠加自身 2 层"
    );
    assert!(
        state.sides[0].inherited_permanent_cost_reduction.is_none(),
        "继承必须一次性消费"
    );

    // 二次消费不得重复叠加。
    state.sides[0].apply_inherited_stat_buffs();
    assert_eq!(
        state.sides[0]
            .current_pet()
            .trait_buffs
            .get("permanentCostReduction"),
        Some(&6),
        "队列清槽后二次 apply 不得再叠加"
    );
}

/// 阵亡换入不送达永久减耗（CORR-BATTLE-018①「死切不送增益」）。
#[test]
fn faint_switch_drops_permanent_cost_reduction() {
    let mut state = build_side();
    state.sides[0]
        .current_pet_mut()
        .trait_buffs
        .insert("permanentCostReduction".to_string(), 4);
    state.sides[0].snapshot_permanent_cost_reduction_to_inherited();

    let handler = FaintHandler::default();
    handler.complete_faint_switch(&mut state, 0, 1);

    assert_eq!(
        state.sides[0]
            .current_pet()
            .trait_buffs
            .get("permanentCostReduction"),
        None,
        "阵亡换入不得继承永久减耗"
    );
    assert!(
        state.sides[0].inherited_permanent_cost_reduction.is_none(),
        "阵亡换入应作废继承队列"
    );
}

/// 紧急/技能脱离换入照常送达一次（掩护语义：「紧急脱离……下个入场精灵获得减伤」）。
#[test]
fn force_switch_delivers_once() {
    let mut state = build_side();
    queue_sample(&mut state.sides[0]);

    let handler = FaintHandler::default();
    // trigger_full_entry=false = 紧急脱离（掩护/羽刃）语义，skip_new_pet_to_end=true。
    handler.complete_force_switch(&mut state, 0, 1, false, true, false);

    assert_eq!(state.sides[0].current_idx, 1, "应换到接位宠");
    assert_eq!(
        state.sides[0].current_pet().current_hp,
        200 + 100,
        "紧急脱离的接位宠应吃到继承回血（20%×500）"
    );
    assert_eq!(
        state.sides[0].current_pet().incoming_damage_multiplier_this_turn,
        Some(0.30),
        "紧急脱离的接位宠应吃到继承减伤"
    );
    assert!(
        state.sides[0].inherited_switch_in_buff.is_none()
            && state.sides[0].inherited_damage_reduction.is_none(),
        "送达后队列必须清槽（一次性消费）"
    );
}
