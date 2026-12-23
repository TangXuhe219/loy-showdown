//! 不朽（骨龙线）力竭扣命 + 复活不返还 回归（2026-12-23 实机报障）
//!
//! 背景（本文件为谁而立）
//! ----------------------
//! 实机对局（feedback-payload-98-20261211）敌方寂灭骨龙倒下时引擎日志写
//! 「由于「不朽」特性，p2 没有扣除魔力值」——`BuXiuTrait` 曾覆写
//! `get_life_loss_reduction_on_faint` 恒返 1（免扣），但官方描述文本
//! （种子库 `traits.description` = CORR-BATTLE-003 语义真源）只有
//! 「力竭4回合后复活。」，**不含生命格减免**；对照「诈死」（文本明写
//! 「少损失1点魔力」）等减免系特性均有文本依据，不朽没有。
//!
//! 断言口径
//! --------
//! 1. 不朽力竭照常扣 1 魔力（基线扣 1，规则卡 `rule-faint-life-loss`），日志走普通分支（不得出现
//!    「没有扣除魔力值」）；
//! 2. 力竭 4 回合后满血复活，但**不返还**已扣生命格（CORR-BATTLE-024；
//!    正模标本链用户口径 2026-09-16「力竭正常消耗生命格」同源）；
//! 3. 复活后再力竭再扣 1（`faint_accounted` 随复活清零，单一计账点不吞）。
//!
//! ✅ 符合 L1-003（业务下沉 Rust Core）、L1-018（数值规则单一真相源 = 引擎）、
//!    L2-004（可脱离平台单测）、CORR-BATTLE-003（官方文本语义真源）

use battle_core::{
    BattleEngine, BattlePetSpec, BattleSide, BattleState, PetBattleState, PreTurnPhaseResolver,
};

/// 真实特性注册表引擎（默认 TraitAwareHooks，走 `BuXiuTrait` 真实现）。
fn engine() -> BattleEngine {
    BattleEngine::new(None, None, |_a, _b| 1.0)
}

fn pet(id: &str, name: &str, trait_name: Option<&str>, max_hp: i32) -> PetBattleState {
    let spec = BattlePetSpec {
        id: id.to_string(),
        name: name.to_string(),
        trait_name: trait_name.map(|s| s.to_string()),
        ..Default::default()
    };
    PetBattleState::new(spec, 1, max_hp, 10, 10)
}

/// 我方 = 寂灭骨龙（不朽）+ 队友（无特性，保证阵亡后有换人目标不判负）。
fn build_state() -> BattleState {
    let mut dragon = pet("p1_dragon", "寂灭骨龙", Some("不朽"), 240);
    dragon.current_hp = 0;
    dragon.fainted = true;
    BattleState {
        sides: vec![
            BattleSide {
                pets: vec![dragon, pet("p1_mate", "队友", None, 200)],
                current_idx: 0,
                lives: 4,
                ..Default::default()
            },
            BattleSide {
                pets: vec![pet("p2_0", "敌方", None, 200)],
                current_idx: 0,
                lives: 4,
                ..Default::default()
            },
        ],
        turn: 1,
        ..Default::default()
    }
}

/// 口径 1：不朽力竭照常扣 1 魔力，日志不得写「没有扣除魔力值」。
#[test]
fn bu_xiu_faint_deducts_one_life() {
    let mut state = build_state();
    let e = engine();
    e.faint_handler.process_faints(&mut state, &[0]);

    assert_eq!(state.sides[0].lives, 3, "不朽力竭应照常扣 1 魔力（规则卡 rule-faint-life-loss 基线）");
    let logs = state.log.join("\n");
    assert!(
        logs.contains("寂灭骨龙 倒下"),
        "应有普通阵亡日志，实际: {logs}"
    );
    assert!(
        !logs.contains("没有扣除魔力值"),
        "官方文本无减免依据，禁止走免扣分支，实际: {logs}"
    );
    // 力竭回合已记录（供 4 回合后复活），且当前位已切给队友
    assert_eq!(state.sides[0].pets[0].fainted_turn, Some(1));
    assert!(state.sides[0].pets[0].fainted, "4 回合未到不得复活");
    assert_eq!(state.sides[0].current_idx, 1, "阵亡自动换人到队友");
}

/// 口径 2：力竭 4 回合后满血复活，但不返还已扣生命格。
#[test]
fn bu_xiu_revive_after_four_turns_keeps_life_cost() {
    let mut state = build_state();
    let e = engine();
    e.faint_handler.process_faints(&mut state, &[0]);
    assert_eq!(state.sides[0].lives, 3, "前置：力竭已扣 1");

    // 力竭回合 1 → 第 5 回合（≥ fainted_turn + 4）触发复活
    state.turn = 5;
    PreTurnPhaseResolver::resolve(&mut state, &e, false);

    let dragon = &state.sides[0].pets[0];
    assert!(!dragon.fainted, "力竭满 4 回合应复活");
    assert_eq!(dragon.current_hp, dragon.max_hp, "复活回满血");
    assert_eq!(
        state.sides[0].lives,
        3,
        "复活不返还已扣生命格（CORR-BATTLE-024）"
    );
}

/// 口径 3：复活后再力竭，再扣 1（计账标记随复活清零）。
#[test]
fn bu_xiu_second_faint_costs_another_life() {
    let mut state = build_state();
    let e = engine();
    e.faint_handler.process_faints(&mut state, &[0]);
    state.turn = 5;
    PreTurnPhaseResolver::resolve(&mut state, &e, false);
    assert_eq!(state.sides[0].lives, 3, "前置：首刀扣 1 且复活不返还");

    // 复活宠再次力竭（切回首位后置阵亡）
    {
        state.sides[0].current_idx = 0;
        let dragon = &mut state.sides[0].pets[0];
        dragon.current_hp = 0;
        dragon.fainted = true;
    }
    state.turn = 6;
    e.faint_handler.process_faints(&mut state, &[0]);

    assert_eq!(
        state.sides[0].lives,
        2,
        "复活后再力竭应再扣 1（faint_accounted 已随复活清零）"
    );
}
