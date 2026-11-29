//! 蓄力技能机制回归测试（2026-09-21）
//!
//! 用途
//! ----
//! 锚定官方蓄力机制的四条时序规则（真源 = 官方描述文本 + 参考端
//! `skill_phase_resolver.dart` 阶段 2.4；CORR-BATTLE-003）：
//!   1. **蓄力开始**：`is_charge_skill` 且未在蓄力且无免蓄力标志 → 扣能量 →
//!      置 `charging_skill_index` → **跳过伤害结算**（该回合不出伤害）；
//!   2. **蓄力锁定**：蓄力期间引擎强制把实际执行的技能锁定为已蓄力技能
//!      （例外：聚能保留蓄力态 / 嫉妒类特性可用任一技能）；
//!   3. **释放**：再次使用已蓄力技能 → 清空蓄力态，**能耗绝对 0**，正常结算伤害；
//!   4. **免蓄力**（`next_skill_no_charge`）：跳过蓄力阶段，正常扣能量 + 伤害，
//!      标志一次性消费。
//!
//! 背景（本文件为谁而立）
//! ----------------------
//! 此前两处缺口叠加导致「蓄力技能一回合就释放」：
//!   * 边界快照 DTO（`boundary-common::snapshot::SnapSkill`）丢弃 `is_charge_skill`，
//!     本地对战（WASM / FFI）恒按无标记技能结算 —— DTO 侧回归见
//!     `boundary-common/src/snapshot.rs::skill_flags_map_into_spec`；
//!   * 引擎侧缺失 Dart 阶段 2.4 步骤 2.1 的**强制锁定**（只存在于
//!     `LegalActionGenerator` 这个查询 API 中），蓄力中改选其他技能会照常执行并让
//!     蓄力状态悬空 —— 断言见本文件 `lock_overrides_selected_skill`。
//!
//! 断言口径：只断言引擎对外可观察行为（日志 / HP / 能量 / `charging_skill_index`），
//! 不触碰私有实现细节。
//!
//! ✅ 符合 L1-003（业务下沉 Rust Core）、L1-018（规则单一真相源 = 引擎）、
//!    L2-004（可脱离平台单测）、L2-014（已知限制显式标注）

use battle_core::{
    BattleAction, BattleEngine, BattlePetSpec, BattleSide, BattleSkillSpec, BattleState,
    BattleTeamSpec, PetBattleState,
};

/// 无属性克制（1.0）的引擎：隔离技能机制，避免克制倍率干扰伤害断言。
fn engine() -> BattleEngine {
    BattleEngine::new(None, None, |_attack_type, _defender_types| 1.0)
}

/// 构造技能：`charge` 决定是否蓄力技能。
fn skill(name: &str, power: i32, energy_cost: i32, charge: bool) -> BattleSkillSpec {
    BattleSkillSpec {
        id: name.to_string(),
        name: name.to_string(),
        power,
        r#type: "normal".to_string(),
        category: if power > 0 { "physical" } else { "status" }.to_string(),
        priority: 0,
        energy_cost,
        is_charge_skill: charge,
        ..Default::default()
    }
}

/// 蓄力技（威力 100 / 能耗 3） + 聚能（0 费状态技） + 普通技（威力 50 / 能耗 2） 的三槽精灵。
fn skills() -> Vec<BattleSkillSpec> {
    vec![
        skill("升龙咆哮", 100, 3, true),
        skill("聚能", 0, 0, false),
        skill("撞击", 50, 2, false),
    ]
}

fn pet(id: &str, name: &str, skills: Vec<BattleSkillSpec>) -> (BattlePetSpec, PetBattleState) {
    let spec = BattlePetSpec {
        id: id.to_string(),
        name: name.to_string(),
        types: vec!["normal".to_string()],
        skills,
        ..Default::default()
    };
    let state = PetBattleState::new(spec.clone(), 1, 500, 10, 10);
    (spec, state)
}

/// 双方各 1 只：我方携带蓄力技，敌方（肉盾高 HP）只携带普通技。
fn state() -> BattleState {
    let (my_spec, my_state) = pet("p1_0", "我方", skills());
    let (en_spec, en_state) = pet(
        "p2_0",
        "敌方",
        vec![skill("撞击", 30, 2, false)],
    );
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

fn use_skill(index: usize) -> BattleAction {
    BattleAction::UseSkill {
        skill_index: index,
        use_resonance: false,
        skill_choice: None,
    }
}

fn log_contains(state: &BattleState, needle: &str) -> bool {
    state.log.iter().any(|line| line.contains(needle))
}

/// 规则 1 + 3：蓄力开始回合不出伤害；下一回合释放时才出伤害且能耗为 0。
#[test]
fn charge_takes_two_turns_and_release_costs_zero_energy() {
    let engine = engine();
    let mut state = state();
    engine.execute_pre_action(&mut state);

    let enemy_hp_before = state.sides[1].current_pet().current_hp;

    // ── 回合 1：使用蓄力技 → 进入蓄力，无伤害 ──
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));
    assert!(
        log_contains(&state, "进入蓄力状态"),
        "第 1 回合应进入蓄力状态；实际日志：{:#?}",
        state.log
    );
    assert!(!log_contains(&state, "使用 升龙咆哮"), "蓄力开始回合不结算技能");
    assert_eq!(
        state.sides[1].current_pet().current_hp, enemy_hp_before,
        "蓄力开始回合不得造成伤害（用户反馈的『一回合就释放』即此断言的反面）"
    );
    assert_eq!(
        state.sides[0].current_pet().charging_skill_index,
        Some(0),
        "蓄力开始后 charging_skill_index 应指向该技能槽"
    );
    let energy_before_release = state.sides[0].current_pet().energy;

    // ── 回合 2：再次使用同一技能 → 释放，能耗绝对 0 ──
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));
    assert!(
        log_contains(&state, "释放蓄力技能 升龙咆哮"),
        "第 2 回合应释放蓄力技能；实际日志：{:#?}",
        state.log
    );
    assert!(
        state.sides[1].current_pet().current_hp < enemy_hp_before,
        "释放回合应结算伤害"
    );
    assert_eq!(
        state.sides[0].current_pet().charging_skill_index, None,
        "释放后应清空蓄力状态"
    );
    assert_eq!(
        state.sides[0].current_pet().energy, energy_before_release,
        "释放回合能耗绝对为 0（不受任何修正影响）"
    );
}

/// 规则 2：蓄力期间引擎强制锁定技能 —— 提交其他技能索引也执行已蓄力技能。
#[test]
fn lock_overrides_selected_skill() {
    let engine = engine();
    let mut state = state();
    engine.execute_pre_action(&mut state);

    // 回合 1：进入蓄力（槽 0）
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));
    assert_eq!(state.sides[0].current_pet().charging_skill_index, Some(0));

    // 回合 2：故意提交槽 2（普通技）→ 引擎应锁定为槽 0（升龙咆哮）
    engine.execute_turn(&mut state, use_skill(2), use_skill(0));
    assert!(
        log_contains(&state, "技能锁定为升龙咆哮"),
        "蓄力中改选其他技能应被锁定为已蓄力技能；实际日志：{:#?}",
        state.log
    );
    assert!(
        log_contains(&state, "释放蓄力技能 升龙咆哮"),
        "锁定的技能执行的是蓄力释放路径"
    );
    assert!(
        !log_contains(&state, "p1 我方 使用 撞击"),
        "被覆盖的技能不得执行（敌方同名技能不受影响，故按行动方限定匹配）"
    );
    assert_eq!(
        state.sides[0].current_pet().charging_skill_index, None,
        "锁定释放后清空蓄力状态"
    );
}

/// 规则 2 例外：聚能保留蓄力状态，蓄力不因使用聚能而丢失。
#[test]
fn gathering_keeps_charging_state() {
    let engine = engine();
    let mut state = state();
    engine.execute_pre_action(&mut state);

    engine.execute_turn(&mut state, use_skill(0), use_skill(0));
    assert_eq!(state.sides[0].current_pet().charging_skill_index, Some(0));

    // 蓄力中使用聚能 → 允许（不锁定），蓄力状态保留
    engine.execute_turn(&mut state, use_skill(1), use_skill(0));
    assert!(
        log_contains(&state, "蓄力状态下使用聚能，蓄力状态保留"),
        "聚能应被允许且保留蓄力状态；实际日志：{:#?}",
        state.log
    );
    assert_eq!(
        state.sides[0].current_pet().charging_skill_index, Some(0),
        "聚能不得清空蓄力状态"
    );

    // 下回合仍可释放
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));
    assert!(
        log_contains(&state, "释放蓄力技能 升龙咆哮"),
        "聚能之后蓄力状态应仍可释放"
    );
}

/// 规则 4：免蓄力标志（龙血 / 架势等来源）跳过蓄力阶段，直接释放并消费标志。
#[test]
fn no_charge_flag_releases_immediately() {
    let engine = engine();
    let mut state = state();
    engine.execute_pre_action(&mut state);

    state.sides[0].current_pet_mut().next_skill_no_charge = true;
    let enemy_hp_before = state.sides[1].current_pet().current_hp;
    let energy_before = state.sides[0].current_pet().energy;

    engine.execute_turn(&mut state, use_skill(0), use_skill(0));

    assert!(
        log_contains(&state, "无需蓄力"),
        "免蓄力标志应被消费并记录；实际日志：{:#?}",
        state.log
    );
    assert!(
        state.sides[1].current_pet().current_hp < enemy_hp_before,
        "免蓄力应直接结算伤害"
    );
    assert_eq!(
        state.sides[0].current_pet().charging_skill_index, None,
        "免蓄力不得进入蓄力状态"
    );
    assert_eq!(
        state.sides[0].current_pet().energy,
        energy_before - 3,
        "免蓄力走正常结算流程（按技能能耗 3 扣除）"
    );
    assert!(
        !state.sides[0].current_pet().next_skill_no_charge,
        "免蓄力标志一次性消费"
    );
}

/// 回归防护（DTO 侧缺口的引擎侧对照）：非蓄力技能不得进入蓄力流程。
#[test]
fn non_charge_skill_resolves_same_turn() {
    let engine = engine();
    let mut state = state();
    engine.execute_pre_action(&mut state);

    let enemy_hp_before = state.sides[1].current_pet().current_hp;
    engine.execute_turn(&mut state, use_skill(2), use_skill(0));

    assert!(
        state.sides[1].current_pet().current_hp < enemy_hp_before,
        "普通技能当回合结算伤害"
    );
    assert!(
        !log_contains(&state, "进入蓄力状态"),
        "普通技能不得触发蓄力"
    );
    assert_eq!(state.sides[0].current_pet().charging_skill_index, None);
}
