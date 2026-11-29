//! 「游戏的本质」骰子效果集成回归（ADR-303 · S5 滴溜豚/滴廿豚）。
//!
//! 覆盖链路：
//! - `on_switch_in` 分发器：入场掷骰 → 全局账本 upsert + `DiceRolled` 事件
//!   （一阶/二阶判别：uid 权威、形态名兜底）；
//! - 对手切人 → 账本清空 + `DiceEffectsCleared` 事件（初始入场不清；镜像对局各清对方）；
//! - 结算漏斗：面板条件加成（物攻+50% 经 `get_conditional_stat_bonus`）、
//!   速度固定值（+50 经 `effective_speed`）、连击段数（±2 经 `derive_hit_count`）；
//! - 「行动后」效果触发判据 = 账本激活条目（清除后 holder 在场也不触发）。
//!
//! ✅ 符合 L1-003（业务下沉 Rust Core）/ L1-018（规则真源 = 引擎单点表）/
//!    CORR-BATTLE-001（确定性掷骰）/ L2-004（可脱离平台单测）

use battle_core::abilities::r#trait::EntryType;
use battle_core::{
    AbilityHooks, BattleEngine, BattlePetSpec, BattleSide, BattleSkillSpec, BattleState,
    BattleTeamSpec, PetBattleState, SkillPhaseResolver, StatusType, TraitAwareHooks, TraitRegistry,
};
use battle_core::models::dice_effect::{STAGE1, STAGE2, STAGE2_TRAIT_UID, DiceFieldEffect};

fn hooks() -> TraitAwareHooks {
    TraitAwareHooks::new(TraitRegistry::default_registry())
}

fn engine() -> BattleEngine {
    BattleEngine::new(None, None, |_a, _b| 1.0)
}

fn dice_pet(id: &str, name: &str, trait_uid: Option<&str>) -> (BattlePetSpec, PetBattleState) {
    let stats = battle_core::models::battle_pet_spec::PetStatsSpec {
        hp: 100,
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
        trait_name: Some("游戏的本质".to_string()),
        trait_uid: trait_uid.map(|s| s.to_string()),
        stats,
        base_stats: stats,
        ..Default::default()
    };
    let state = PetBattleState::new(spec.clone(), 1, 100, 10, 10);
    (spec, state)
}

fn plain_pet(id: &str, name: &str) -> (BattlePetSpec, PetBattleState) {
    let stats = battle_core::models::battle_pet_spec::PetStatsSpec {
        hp: 100,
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
        skills: vec![BattleSkillSpec {
            id: "撞击".to_string(),
            name: "撞击".to_string(),
            power: 40,
            r#type: "normal".to_string(),
            category: "physical".to_string(),
            energy_cost: 2,
            ..Default::default()
        }],
        stats,
        base_stats: stats,
        ..Default::default()
    };
    let state = PetBattleState::new(spec.clone(), 2, 100, 10, 10);
    (spec, state)
}

/// 双方各一只：side0 = 指定骰子精灵，side1 = 普通精灵（或第二只骰子精灵）。
fn two_side_state(
    dice: (BattlePetSpec, PetBattleState),
    other: (BattlePetSpec, PetBattleState),
) -> BattleState {
    let side0 = BattleSide::new(
        BattleTeamSpec {
            player_id: "p1".into(),
            player_name: "p1".into(),
            pets: vec![dice.0],
            ..Default::default()
        },
        vec![dice.1],
    );
    let side1 = BattleSide::new(
        BattleTeamSpec {
            player_id: "p2".into(),
            player_name: "p2".into(),
            pets: vec![other.0],
            ..Default::default()
        },
        vec![other.1],
    );
    BattleState::new(vec![side0, side1])
}

// ── 账本 upsert / 清除 ────────────────────────────────────────────────

/// 滴廿豚入场（形态名兜底，uid 缺省）：账本 upsert 二阶条目 + DiceRolled 事件。
#[test]
fn stage2_entry_upserts_ledger_by_name() {
    let state = two_side_state(dice_pet("d1", "滴廿豚", None), plain_pet("e1", "靶子"));
    let mut state = state;
    let h = hooks();
    h.on_switch_in(&mut state, 0, 0, EntryType::Initial);
    assert_eq!(state.dice_effects.len(), 1, "入场应写入一条账本");
    let e = &state.dice_effects[0];
    assert_eq!(e.holder_side, 0);
    assert_eq!(e.stage, STAGE2, "滴廿豚（形态名兜底）应为二阶");
    assert!((1..=20).contains(&e.roll), "二阶掷点 1~20：{}", e.roll);
    assert!(
        state.events.iter().any(|ev| matches!(
            ev,
            battle_core::models::BattleEvent::DiceRolled { roll, stage, .. }
                if *stage == STAGE2 && (1..=20).contains(roll)
        )),
        "应产出 DiceRolled 事件"
    );
}

/// uid 权威判别：形态名不含「廿」但 spec.trait_uid 为派生段 → 二阶。
#[test]
fn stage_detection_prefers_trait_uid() {
    let state = two_side_state(
        dice_pet("d1", "未知形态", Some(STAGE2_TRAIT_UID)),
        plain_pet("e1", "靶子"),
    );
    let mut state = state;
    hooks().on_switch_in(&mut state, 0, 0, EntryType::Initial);
    assert_eq!(state.dice_effects[0].stage, STAGE2, "uid 派生段应判二阶");
}

/// 对手切人（Active）清空 holder 条目 + DiceEffectsCleared 事件；
/// 初始入场（Initial）不清（开局双方同时入场互不为「对手切人」）。
#[test]
fn opponent_active_switch_clears_ledger() {
    let state = two_side_state(dice_pet("d1", "滴廿豚", None), plain_pet("e1", "靶子"));
    let mut state = state;
    let h = hooks();
    h.on_switch_in(&mut state, 0, 0, EntryType::Initial);
    assert_eq!(state.dice_effects.len(), 1);
    // 对手（方 1）初始入场：不清（开局同入场）
    h.on_switch_in(&mut state, 1, 0, EntryType::Initial);
    assert_eq!(state.dice_effects.len(), 1, "Initial 入场不清对方账本");
    // 对手主动换人（Active）：清
    h.on_switch_in(&mut state, 1, 0, EntryType::Active);
    assert!(state.dice_effects.is_empty(), "对手切人应清空 holder 条目");
    assert!(
        state
            .events
            .iter()
            .any(|ev| matches!(ev, battle_core::models::BattleEvent::DiceEffectsCleared { .. })),
        "应产出 DiceEffectsCleared 事件"
    );
}

/// 镜像对局：双方各持一只骰子豚——方 1 主动换人清掉方 0 的条目、保留自己的。
#[test]
fn mirror_match_clears_only_opponent_entry() {
    let state = two_side_state(
        dice_pet("d1", "滴廿豚", None),
        dice_pet("d2", "滴廿豚", None),
    );
    let mut state = state;
    let h = hooks();
    h.on_switch_in(&mut state, 0, 0, EntryType::Initial);
    h.on_switch_in(&mut state, 1, 0, EntryType::Initial);
    assert_eq!(state.dice_effects.len(), 2, "镜像对局两条并存（Initial 不互清）");
    // 方 1 主动换人：清方 0（对手）条目，保留方 1 自己的
    h.on_switch_in(&mut state, 1, 0, EntryType::Active);
    assert_eq!(state.dice_effects.len(), 1);
    assert_eq!(state.dice_effects[0].holder_side, 1, "仅保留切换方自身条目");
}

// ── 结算漏斗 ─────────────────────────────────────────────────────────

/// 面板条件加成经 hooks 聚合：一阶 2 点（物攻+50%）→ 双方在场 effective_stats
/// 物攻 ×1.5（TraitAwareHooks::get_conditional_stat_bonus 单点聚合）。
#[test]
fn stat_bonus_flows_through_hooks() {
    let state = two_side_state(dice_pet("d1", "滴廿豚", None), plain_pet("e1", "靶子"));
    let mut state = state;
    state.upsert_dice_effect(DiceFieldEffect {
        holder_side: 0,
        holder_pet_idx: 0,
        roll: 2,
        stage: STAGE1,
    });
    let h = hooks();
    let atk0 = h.get_conditional_stat_bonus(&state, 0, "physicalAttack");
    let atk1 = h.get_conditional_stat_bonus(&state, 1, "physicalAttack");
    assert!((atk0 - 0.5).abs() < 1e-9, "方0 物攻 +50%：{atk0}");
    assert!((atk1 - 0.5).abs() < 1e-9, "方1 物攻同享 +50%（场上所有精灵）：{atk1}");
    let stats = state.sides[0]
        .current_pet()
        .effective_stats(&|s| h.get_conditional_stat_bonus(&state, 0, s));
    assert_eq!(stats.attack, 150, "100 基础物攻 ×1.5 = 150");
}

/// 速度固定值经 effective_speed：一阶 6 点（速度+50）→ 100 + 50 = 150。
#[test]
fn speed_flat_flows_through_effective_speed() {
    let state = two_side_state(dice_pet("d1", "滴廿豚", None), plain_pet("e1", "靶子"));
    let mut state = state;
    state.upsert_dice_effect(DiceFieldEffect {
        holder_side: 0,
        holder_pet_idx: 0,
        roll: 6,
        stage: STAGE1,
    });
    let spd = engine().effective_speed(&state, 0);
    assert_eq!(spd, 150, "基础 100 + 骰子固定 50");
    assert_eq!(engine().effective_speed(&state, 1), 150, "对方在场同享");
}

/// 连击段数经 derive_hit_count：二阶 8 点（连击+2）→ 2 连击技变 4 段。
#[test]
fn hit_delta_flows_through_derive_hit_count() {
    let combo = BattleSkillSpec {
        id: "连打".to_string(),
        name: "连打".to_string(),
        power: 30,
        r#type: "normal".to_string(),
        category: "physical".to_string(),
        energy_cost: 2,
        max_hits: Some(2),
        is_combo: true,
        ..Default::default()
    };
    let (mut dspec, _) = plain_pet("d1", "滴廿豚");
    dspec.trait_name = Some("游戏的本质".to_string());
    dspec.skills = vec![combo.clone()];
    let dst = PetBattleState::new(dspec.clone(), 1, 100, 10, 10);
    let state = two_side_state((dspec, dst), plain_pet("e1", "靶子"));
    let mut state = state;
    state.upsert_dice_effect(DiceFieldEffect {
        holder_side: 0,
        holder_pet_idx: 0,
        roll: 8,
        stage: STAGE2,
    });
    let hits = SkillPhaseResolver::derive_hit_count(&state, &engine(), 0, &combo);
    assert_eq!(hits, 4, "基础 2 段 + 骰子 +2 = 4 段");
    // 二阶 5 点（连击-2）：2 - 2 → clamp ≥1 = 1 段
    state.dice_effects[0].roll = 5;
    let hits2 = SkillPhaseResolver::derive_hit_count(&state, &engine(), 0, &combo);
    assert_eq!(hits2, 1, "基础 2 - 2 → clamp 到 1 段");
}

// ── 行动后 / 回合末（账本激活判据）────────────────────────────────────

/// 对手切人清除账本后，「行动后」效果不再触发（激活判据 = 账本而非点数存储）。
#[test]
fn action_after_requires_active_ledger_entry() {
    let state = two_side_state(dice_pet("d1", "滴廿豚", None), plain_pet("e1", "靶子"));
    let mut state = state;
    state.upsert_dice_effect(DiceFieldEffect {
        holder_side: 0,
        holder_pet_idx: 0,
        roll: 3,
        stage: STAGE2,
    });
    // 对手（方 1）换人 → 清账本
    hooks().on_switch_in(&mut state, 1, 0, EntryType::Active);
    assert!(state.dice_effects.is_empty());
    battle_core::abilities::traits::you_xi_de_ben_zhi_trait::YouXiDeBenZhiTrait::apply_action_after_effects(
        &mut state, 0,
    );
    assert_eq!(
        state.sides[1].current_pet().status_stacks(StatusType::Burn),
        0,
        "账本已清 → 行动后灼烧不再触发"
    );
}
