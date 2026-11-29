//! 通用技能「聚能」回归测试（2026-09-21）
//!
//! 用途
//! ----
//! 锚定通用技能（`is_common`，**目前唯一 = 聚能**，用户口径 2026-09-21）在引擎侧的
//! 四条不变量（对齐参考端 core 层注入 `_kGatherEnergyCoreSkill`）：
//!   1. **注入**：每只精灵的战斗状态自带聚能（`extra_skills` 首位），
//!      本地对战 / 联机 / AI 会话一致——客户端无需自行拼装；
//!   2. **索引空间**：聚能位于 `runtime_skills()` 末段（携带技能之后），
//!      合法动作与 `resolve_skill_at` 同源，客户端按该索引提交可正常执行；
//!   3. **能耗免疫**：通用技能固定能耗，不受任何能耗修正影响（Dart 早返回口径）；
//!   4. **越界拒绝**：非法技能下标一律拒绝而非 panic（WASM 边界 panic 会带崩会话）。
//!
//! 背景：此前新架构**没有**引擎侧注入（Web 本地对战无聚能、越界索引直接 panic），
//! 通用技能标记 `is_common` 也从未被赋值 → 「复写 / 取念 / 借用 / 多人宿舍」等
//! 依赖 `is_common` 的排除逻辑恒不生效（见 `docs/数据债台账.md` DBT-DATA-015）。
//!
//! ✅ 符合 L1-003（业务下沉 Rust Core）、L1-016（单点注入，禁各端复制）、
//!    L1-018（规则单一真相源 = 引擎）、L2-004（可脱离平台单测）

use battle_core::{
    BattleAction, BattleEngine, BattlePetSpec, BattleSide, BattleSkillSpec, BattleState,
    BattleTeamSpec, LegalActionGenerator, PetBattleState,
};
use battle_core::engine::effect_context::{EffectContext, EngineContext};

fn engine() -> BattleEngine {
    BattleEngine::new(None, None, |_attack_type, _defender_types| 1.0)
}

fn skill(name: &str, category: &str, energy_cost: i32) -> BattleSkillSpec {
    BattleSkillSpec {
        id: name.to_string(),
        name: name.to_string(),
        power: if category == "status" { 0 } else { 50 },
        r#type: "normal".to_string(),
        category: category.to_string(),
        energy_cost,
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

/// 我方 4 技能（无聚能——由引擎注入），敌方 1 技能。
fn state() -> BattleState {
    let (my_spec, my_state) = pet(
        "p1_0",
        "我方",
        vec![
            skill("物理技", "physical", 2),
            skill("魔法技", "magical", 3),
            skill("防御技", "defense", 2),
            skill("状态技", "status", 1),
        ],
    );
    let (en_spec, en_state) = pet("p2_0", "敌方", vec![skill("撞击", "physical", 2)]);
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

/// 不变量 1 + 2：聚能由引擎注入，位于携带技能之后的索引（4）。
#[test]
fn gather_energy_injected_after_carried_skills() {
    let state = state();
    let pet = state.sides[0].current_pet();
    let runtime = pet.runtime_skills();
    assert_eq!(runtime.len(), 5, "4 携带技能 + 1 通用技能（聚能）");
    assert_eq!(runtime[4].name, "聚能", "聚能位于索引 4");
    assert!(runtime[4].is_common, "聚能应带 is_common 标记");
    assert_eq!(pet.spec.skills.len(), 4, "聚能不得进入 spec.skills（不参与传动）");
    assert!(
        pet.has_granted_extra_skills() == false,
        "聚能不算「授予的额外技能」（不影响重选暂停判定）"
    );
}

/// 不变量 2：合法动作包含聚能，且使用后回复 5 能量、能耗为 0。
#[test]
fn gather_energy_is_legal_action_and_recovers_energy() {
    let engine = engine();
    let mut state = state();
    engine.execute_pre_action(&mut state);

    let actions = LegalActionGenerator.generate_actions(&state, 0);
    assert!(
        actions.iter().any(|a| matches!(
            a,
            BattleAction::UseSkill { skill_index: 4, .. }
        )),
        "聚能（索引 4）应为合法动作：{:?}",
        actions
    );

    // 先把能量压低（否则 gain 5 会被上限截断）
    state.sides[0].current_pet_mut().energy = 0;
    engine.execute_turn(&mut state, use_skill(4), use_skill(0));

    assert!(
        log_contains(&state, "使用 聚能（能耗:0"),
        "聚能应 0 能耗执行；实际日志：{:#?}",
        state.log
    );
    assert_eq!(
        state.sides[0].current_pet().energy, 5,
        "聚能回复 5 点能量（0 → 5）"
    );
}

/// 不变量 3：通用技能能耗免疫 —— 敌方能耗标记 + 一次性 delta 都不作用于聚能。
#[test]
fn gather_energy_immune_to_cost_modifiers() {
    let engine = engine();
    let mut state = state();
    engine.execute_pre_action(&mut state);

    // 敌方标记：全技能能耗 +2（冰冻光线口径）；再挂一次性「下次技能能耗 +3」
    state.sides[1]
        .current_pet_mut()
        .trait_buffs
        .insert("costIncrease".to_string(), 2);
    state.sides[0].current_pet_mut().next_skill_cost_delta = Some(3);
    state.sides[0].current_pet_mut().energy = 0;

    engine.execute_turn(&mut state, use_skill(4), use_skill(0));

    assert!(
        log_contains(&state, "使用 聚能（能耗:0"),
        "聚能应免疫全部能耗修正（恒 0）；实际日志：{:#?}",
        state.log
    );
    assert_eq!(state.sides[0].current_pet().energy, 5, "免疫修正后仍回复 5 能量");
    assert_eq!(
        state.sides[0].current_pet().next_skill_cost_delta,
        Some(3),
        "通用技能不消费一次性能耗 delta（对齐 Dart 早返回：标记顺延给下一个受限技能）"
    );
}

/// 不变量 5（B3 · 2026-10-27）：首领化授予额外技能后，聚能必须保留——
/// extra_skills 契约 = [聚能] + 授予技（8 槽 = 4 携带 + 聚能 + 3 授予）。
/// 原实现 `pet.extra_skills = selected` 整体覆盖导致聚能丢失（runtime 7 槽）。
#[test]
fn leader_grant_preserves_gather_energy() {
    use battle_core::engine::effect_context::{EffectContext, EngineContext};

    let mut st = state();
    // 我方当前精灵的可学习池：3 个未携带、异系、非通用技能（满足候选/系别互斥规则）。
    let mut mk = |name: &str, ty: &str| BattleSkillSpec {
        r#type: ty.to_string(),
        ..skill(name, "active", 2)
    };
    let pool = vec![
        mk("水枪", "water"),
        mk("十万伏特", "electric"),
        mk("飞叶风暴", "grass"),
    ];
    let pet_id = st.sides[0].current_pet().spec.id.clone();
    st.skill_pools.insert(pet_id, pool);

    let granted = {
        let mut ctx = EngineContext::new(&mut st, 0, 1);
        ctx.grant_extra_skills_on_leader(0)
    };
    assert_eq!(granted, 3, "3 个异系候选应全部授予");

    let extra: Vec<String> = st.sides[0]
        .current_pet()
        .extra_skills
        .iter()
        .map(|s| s.name.clone())
        .collect();
    assert_eq!(extra.first().map(String::as_str), Some("聚能"), "聚能必须保留在 extra_skills 首位");
    assert_eq!(extra.len(), 4, "聚能 + 3 授予技 = 4（8 槽契约的前后段）");
}

/// 不变量 4：越界技能索引被拒绝而不是 panic（WASM 边界曾因此崩会话）。
#[test]
fn out_of_range_skill_index_is_rejected_without_panic() {
    let engine = engine();
    let mut state = state();
    engine.execute_pre_action(&mut state);

    let my_hp_before = state.sides[1].current_pet().current_hp;
    engine.execute_turn(&mut state, use_skill(99), use_skill(0));

    assert!(
        log_contains(&state, "越界"),
        "越界索引应记录拒绝日志；实际日志：{:#?}",
        state.log
    );
    assert_eq!(
        state.sides[1].current_pet().current_hp, my_hp_before,
        "越界动作不应产生任何伤害"
    );
}
