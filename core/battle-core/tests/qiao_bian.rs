//! 巧变变形机制回归测试（2026-09-21）
//!
//! 用途
//! ----
//! 锚定官方巧变机制（术语 desc_id=3011）的两向语义，移植自参考端
//! `skill_phase_resolver.dart`（`_triggerQiaoBianMorph` + 使用变形技能后的还原）：
//!   1. **变形**：使用巧变技能后，变为范围内**随机**技能，该技能**能耗-1**；
//!      范围内无候选 → 原槽留空；
//!   2. **还原**：使用变形技能后变回原技能（清变形条目 + 撤下能耗覆写）；
//!   3. **随换人清空**：变形状态精灵绑定，换人后新精灵不继承。
//!
//! 背景
//! ----
//! 此前 Rust 侧只有字段与查询通道（`QiaoBianScope` / `get_granted_qiao_bian_scope`），
//! 变形逻辑**完全未移植**（`qiao_bian_morphs` 恒 None），且数据列 584 行全 NULL
//! （见 `docs/数据债台账.md` DBT-ENGINE-004，本批已收敛）。本文件为移植后的行为锚。
//!
//! ✅ 符合 L1-003（业务下沉 Rust Core）、L1-018（规则单一真相源 = 引擎）、
//!    L2-004（可脱离平台单测）

use battle_core::{
    BattleAction, BattleEngine, BattlePetSpec, BattleSide, BattleSkillSpec, BattleState,
    BattleTeamSpec, PetBattleState, QiaoBianScope,
};

fn engine() -> BattleEngine {
    BattleEngine::new(None, None, |_attack_type, _defender_types| 1.0)
}

fn skill(
    name: &str,
    category: &str,
    energy_cost: i32,
    scope: Option<QiaoBianScope>,
) -> BattleSkillSpec {
    BattleSkillSpec {
        id: name.to_string(),
        name: name.to_string(),
        power: 40,
        r#type: "normal".to_string(),
        category: category.to_string(),
        energy_cost,
        qiao_bian_scope: scope,
        ..Default::default()
    }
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

/// 我方携带「巧变技能（范围：魔攻技能）」+ 普通物攻技能；敌方为肉盾。
/// 全局技能池只放**一个**范围内候选（火球术），使变形目标确定、断言可写死。
fn state() -> BattleState {
    let scope = QiaoBianScope {
        r#type: None,
        category: Some("magical".to_string()),
        special: None,
    };
    let (my_spec, my_state) = pet(
        "p1_0",
        "我方",
        vec![
            skill("巧变技能", "magical", 3, Some(scope)),
            skill("撞击", "physical", 2, None),
        ],
    );
    let (en_spec, en_state) = pet("p2_0", "敌方", vec![skill("撞击", "physical", 2, None)]);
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
    let mut state = BattleState::new(vec![side0, side1]);
    // 全局技能池（Dart globalSkillPool 等价物）：生产路径由边界层填充，
    // 此处手工构造——范围（魔攻）内仅「火球术」一个候选。
    for s in [
        skill("巧变技能", "magical", 3, None),
        skill("撞击", "physical", 2, None),
        skill("火球术", "magical", 4, None),
    ] {
        state.global_skill_pool.insert(s.name.clone(), s);
    }
    state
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

/// 变形：使用巧变技能 → 变为范围内技能 + 能耗-1（写 skill_overrides）。
#[test]
fn morph_triggers_with_cost_minus_one() {
    let engine = engine();
    let mut state = state();
    engine.execute_pre_action(&mut state);

    engine.execute_turn(&mut state, use_skill(0), use_skill(0));

    assert!(
        log_contains(&state, "变形为「火球术」（能耗-1）"),
        "应触发巧变变形；实际日志：{:#?}",
        state.log
    );
    let morphs = state.sides[0].current_pet().qiao_bian_morphs.clone();
    assert_eq!(
        morphs.as_ref().and_then(|m| m.get(&0)).map(|s| s.name.as_str()),
        Some("火球术"),
        "槽 0 的变形目标应为范围内唯一候选"
    );
    // 能耗-1 为槽位级应用（不写入 skill_overrides，避免技能名键污染同名技能累积）
    assert!(
        state.sides[0]
            .current_pet()
            .skill_overrides
            .get("火球术")
            .is_none(),
        "变形能耗-1 不应污染 skill_overrides（Rust 以技能名为键，Dart 以技能 id）"
    );
}

/// 还原：使用变形技能后变回原技能（清变形 + 撤下能耗覆写），且本次按变形技能结算。
#[test]
fn using_morphed_skill_restores_original() {
    let engine = engine();
    let mut state = state();
    engine.execute_pre_action(&mut state);

    engine.execute_turn(&mut state, use_skill(0), use_skill(0)); // 触发变形
    let energy_before = state.sides[0].current_pet().energy;

    engine.execute_turn(&mut state, use_skill(0), use_skill(0)); // 使用变形技能

    assert!(
        log_contains(&state, "使用变形技能「火球术」后变回原技能"),
        "使用变形技能后应变回原技能；实际日志：{:#?}",
        state.log
    );
    assert!(
        log_contains(&state, "使用 火球术"),
        "本次执行的是变形后的技能（resolve_skill_at 优先取变形条目）"
    );
    assert!(
        state.sides[0].current_pet().qiao_bian_morphs.is_none(),
        "还原后变形条目应清空"
    );
    assert!(
        !state.sides[0]
            .current_pet()
            .skill_overrides
            .contains_key("火球术"),
        "变形全程不写 skill_overrides（能耗-1 为槽位级应用）"
    );
    // 火球术能耗 4 → 变形态 -1 → 本次扣除 3（槽位级应用）
    assert_eq!(
        state.sides[0].current_pet().energy,
        energy_before - 3,
        "变形技能按「自身能耗 - 1」结算"
    );
}

/// 无候选时仅原槽留空，不能回退到原技能。
#[test]
fn no_candidate_leaves_source_slot_vacant() {
    let engine = engine();
    let mut state = state();
    engine.execute_pre_action(&mut state);

    // 清空全局技能池 → 范围内无候选
    state.global_skill_pool.clear();
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));

    assert_eq!(state.sides[0].current_pet().vacant_qiao_slots, 1);
    assert!(log_contains(&state, "巧变槽留空"));
    assert!(
        state.sides[0].current_pet().qiao_bian_morphs.is_none(),
        "不得写入空变形状态"
    );
}

/// 换人清空：变形状态精灵绑定（对齐 Dart clearQiaoBianMorphs）。
#[test]
fn morph_cleared_on_switch_out() {
    let engine = engine();
    let mut state = state();
    engine.execute_pre_action(&mut state);

    engine.execute_turn(&mut state, use_skill(0), use_skill(0));
    assert!(state.sides[0].current_pet().qiao_bian_morphs.is_some());

    state.sides[0].current_pet_mut().clear_trait_buffs(&|_| false, false);
    assert!(
        state.sides[0].current_pet().qiao_bian_morphs.is_none(),
        "换人（clear_trait_buffs）应清空巧变变形"
    );
}

/// 特性授予通道（换碟 / 魔术帽）：技能自身无 qiao_bian_scope 时，
/// 由 `AbilityHooks::get_granted_qiao_bian_scope` 提供范围（sameType → 同系别候选）。
#[test]
fn granted_scope_from_trait_triggers_morph() {
    let engine = engine();
    let (my_spec, my_state) = pet(
        "p1_0",
        "戴帽者",
        vec![skill("原技", "magical", 3, None)], // 自身无范围
    );
    let mut my_spec = my_spec;
    my_spec.trait_name = Some("魔术帽".to_string()); // 在场时双方技能获得巧变：同系别
    let my_state = {
        let mut s = my_state;
        s.spec.trait_name = Some("魔术帽".to_string());
        s
    };
    let (en_spec, en_state) = pet("p2_0", "敌方", vec![skill("撞击", "physical", 2, None)]);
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
    let mut state = BattleState::new(vec![side0, side1]);
    // 全局技能池：与原技**同系别**（normal）的候选「同系他技」+ 异系技能「异系技」
    for s in [
        skill("原技", "magical", 3, None),
        skill("同系他技", "magical", 4, None),
        skill("异系技", "physical", 4, None),
    ] {
        state.global_skill_pool.insert(s.name.clone(), s);
    }
    // 「异系技」改为不同系别，验证 sameType 的二次筛选
    if let Some(s) = state.global_skill_pool.get_mut("异系技") {
        s.r#type = "fire".to_string();
    }

    engine.execute_pre_action(&mut state);
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));

    assert!(
        log_contains(&state, "变形为「同系他技」"),
        "特性授予的 sameType 范围应触发变形且只选同系别候选；实际日志：{:#?}",
        state.log
    );
}

/// 非巧变技能不触发变形（范围为空 → 直通）。
#[test]
fn non_qiao_bian_skill_does_not_morph() {
    let engine = engine();
    let mut state = state();
    engine.execute_pre_action(&mut state);

    engine.execute_turn(&mut state, use_skill(1), use_skill(0)); // 槽 1 = 撞击（无范围）

    assert!(
        !log_contains(&state, "[巧变]"),
        "非巧变技能不得触发变形；实际日志：{:#?}",
        state.log
    );
    assert!(state.sides[0].current_pet().qiao_bian_morphs.is_none());
}

#[test]
fn legacy_pool_cannot_offer_exclusive_moves_to_their_owner() {
    let engine = engine();
    for (owner, exclusive) in [("机幕方舟", "过山车"), ("圣羽翼王", "疾风连袭")] {
        let mut state = state();
        state.sides[0].current_pet_mut().spec.name = owner.into();
        engine.execute_pre_action(&mut state);
        state.global_skill_pool.clear();
        // Match the scope deliberately so only the exclusive rule can reject it.
        let candidate = skill(exclusive, "magical", 3, None);
        state.global_skill_pool.insert(exclusive.into(), candidate);
        engine.execute_turn(&mut state, use_skill(0), use_skill(0));
        assert_eq!(state.sides[0].current_pet().vacant_qiao_slots, 1, "{exclusive}");
    }
}
