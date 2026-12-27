//! 回合开始变形家族行为测试（借用 / 取念 / 复写，2026-09-25）
//!
//! 背景
//! ----
//! 三个技能此前**只有实现没有测试**：注册齐全、被动监听名单齐全、1.9 阶段
//! `invoke_turn_start` 派发链完整、回合末 `skill_morphs.take()` 清空——但
//! 全仓无一条针对其行为的断言。本文件锁定其可观察行为（候选来源 / 排除规则 /
//! 能耗 -2 / 同态确定性 / **既有派发链端到端**）。
//!
//! 行为口径（与实现注释一致）
//! ----
//! - **借用**：候选 = 己方队伍**其他**精灵（含阵亡）的技能,排除通用技能（is_common）
//!   与传说专属，允许同名；无能耗折扣。
//! - **取念**：候选 = 敌方**所有**精灵（含阵亡）的技能,先随机选精灵再选技能;
//!   本次使用**能耗 -2**（仅当前槽，保留永久修正）。
//! - **复写**：候选 = 技能池（`state.skill_pools[spec.id]`）中**未携带**的技能,
//!   排除通用技能与自身;本次使用**能耗 -2**。
//! - 三者均：本回合生效（skill_morphs,key = spec.skills 槽位索引）,回合末清空,
//!   下回合重新变形;1/12 概率避免连续变形为同一技能;选取为确定性伪随机
//!   （回合号+实例ID+站点盐,同状态同结果）。
//!
//! ✅ 符合 L1-003 / L1-018（数值真源 = 引擎）/ L2-004（可脱离平台单测）

use battle_core::abilities::skill_effects::{
    FuXieSkillEffect, JieYongSkillEffect, QuNianSkillEffect,
};
use battle_core::abilities::SkillEffect;
use battle_core::engine::EngineContext;
use battle_core::models::battle_pet_spec::PetStatsSpec;
use battle_core::{
    BattleEngine, BattlePetSpec, BattleSide, BattleSkillSpec, BattleState, BattleTeamSpec,
    PetBattleState,
};

fn skill(name: &str) -> BattleSkillSpec {
    BattleSkillSpec {
        id: name.to_string(),
        name: name.to_string(),
        power: 40,
        r#type: "normal".to_string(),
        category: "physical".to_string(),
        energy_cost: 2,
        ..Default::default()
    }
}

fn common_skill_spec() -> BattleSkillSpec {
    BattleSkillSpec {
        name: "聚能".to_string(),
        is_common: true,
        category: "status".to_string(),
        energy_cost: 0,
        power: 0,
        ..Default::default()
    }
}

fn pet(
    id: &str,
    name: &str,
    skills: Vec<BattleSkillSpec>,
) -> (BattlePetSpec, PetBattleState) {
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
        skills,
        stats,
        base_stats: stats,
        ..Default::default()
    };
    let state = PetBattleState::new(spec.clone(), 1, 600, 10, 10);
    (spec, state)
}

fn battle(my_pets: Vec<(BattlePetSpec, PetBattleState)>, en_pets: Vec<(BattlePetSpec, PetBattleState)>) -> BattleState {
    let (my_specs, my_states): (Vec<_>, Vec<_>) = my_pets.into_iter().unzip();
    let (en_specs, en_states): (Vec<_>, Vec<_>) = en_pets.into_iter().unzip();
    let side0 = BattleSide::new(
        BattleTeamSpec {
            player_id: "p1".into(),
            player_name: "p1".into(),
            pets: my_specs,
            ..Default::default()
        },
        my_states,
    );
    let side1 = BattleSide::new(
        BattleTeamSpec {
            player_id: "p2".into(),
            player_name: "p2".into(),
            pets: en_specs,
            ..Default::default()
        },
        en_states,
    );
    BattleState::new(vec![side0, side1])
}

// ──────────────────────────────────────────────────────────────────────
// 借用：候选 = 己方其他精灵技能（排除通用）
// ──────────────────────────────────────────────────────────────────────

#[test]
fn jie_yong_borrows_from_teammates_excluding_common() {
    let jieyong = skill("借用");
    let (s0, p0) = pet("p1_0", "我方A", vec![jieyong.clone(), skill("撞A")]);
    // 队友：普通技「火苗X」+ 通用技「聚能」
    let (s1, p1) = pet(
        "p1_1",
        "我方B",
        vec![skill("火苗X"), common_skill_spec()],
    );
    let (es, ep) = pet("p2_0", "敌方", vec![skill("敌技Y")]);
    let mut state = battle(vec![(s0, p0), (s1, p1)], vec![(es, ep)]);

    {
        let mut ctx = EngineContext::new(&mut state, 0, 0);
        JieYongSkillEffect.on_turn_start(&mut ctx, 0, &jieyong, 1);
    }

    let pet = state.sides[0].current_pet();
    let morphs = pet.skill_morphs.as_ref().expect("借用应写入变形");
    let picked = &morphs[&0];
    assert_eq!(
        picked.name, "火苗X",
        "唯一非通用的队友技能应被选中（实际:{}）",
        picked.name
    );
    assert!(!picked.is_common, "通用技能不得成为借用目标");
    assert_eq!(pet.last_morph_skill_name.as_deref(), Some("火苗X"));
}

// ──────────────────────────────────────────────────────────────────────
// 取念：候选 = 敌方技能 + 本次使用能耗 -2
// ──────────────────────────────────────────────────────────────────────

#[test]
fn qu_nian_reads_enemy_skill_and_discounts_cost() {
    let qunian = skill("取念");
    let (s0, p0) = pet("p1_0", "我方", vec![qunian.clone(), skill("撞A")]);
    let (es, ep) = pet("p2_0", "敌方", vec![skill("敌技Y"), common_skill_spec()]);
    let mut state = battle(vec![(s0, p0)], vec![(es, ep)]);

    {
        let mut ctx = EngineContext::new(&mut state, 0, 0);
        QuNianSkillEffect.on_turn_start(&mut ctx, 0, &qunian, 1);
    }

    let pet = state.sides[0].current_pet();
    let picked = &pet.skill_morphs.as_ref().expect("取念应写入变形")[&0];
    assert_eq!(picked.name, "敌技Y", "应取自敌方技能（且排除通用技能）");
    let engine = BattleEngine::new(None, None, |_a, _b| 1.0);
    assert!(!pet.skill_overrides.contains_key(&picked.name));
    assert_eq!(
        battle_core::engine::SkillPhaseResolver::preview_effective_energy_cost(&state, &engine, 0, 0),
        (picked.energy_cost - 2).max(0),
        "取念本次使用应能耗 -2"
    );
}

// ──────────────────────────────────────────────────────────────────────
// 复写：候选 = 技能池未携带技能（排除已装备/通用/自身）+ 能耗 -2
// ──────────────────────────────────────────────────────────────────────

#[test]
fn fu_xie_copies_from_pool_excluding_equipped() {
    let fuxie = skill("复写");
    let (s0, p0) = pet("p1_0", "我方", vec![fuxie.clone(), skill("撞A")]);
    let (es, ep) = pet("p2_0", "敌方", vec![skill("敌技Y")]);
    let mut state = battle(vec![(s0, p0)], vec![(es, ep)]);
    // 技能池：已装备的「撞A」/ 通用「聚能」/ 自身「复写」都应被排除
    state.skill_pools.insert(
        "p1_0".to_string(),
        vec![
            skill("撞A"),
            skill("池技B"),
            skill("池技C"),
            common_skill_spec(),
            skill("复写"),
        ],
    );

    {
        let mut ctx = EngineContext::new(&mut state, 0, 0);
        FuXieSkillEffect.on_turn_start(&mut ctx, 0, &fuxie, 1);
    }

    let pet = state.sides[0].current_pet();
    let picked = &pet.skill_morphs.as_ref().expect("复写应写入变形")[&0];
    assert!(
        picked.name == "池技B" || picked.name == "池技C",
        "应取自技能池未携带技能（实际:{}）",
        picked.name
    );
    let engine = BattleEngine::new(None, None, |_a, _b| 1.0);
    assert!(!pet.skill_overrides.contains_key(&picked.name));
    assert_eq!(
        battle_core::engine::SkillPhaseResolver::preview_effective_energy_cost(&state, &engine, 0, 0),
        (picked.energy_cost - 2).max(0),
        "复写本次使用应能耗 -2"
    );
}

// ──────────────────────────────────────────────────────────────────────
// 确定性：同状态两次选取一致（确定性伪随机,非墙钟）
// ──────────────────────────────────────────────────────────────────────

#[test]
fn morph_pick_is_deterministic_for_identical_states() {
    let build = || {
        let jieyong = skill("借用");
        let (s0, p0) = pet("p1_0", "我方A", vec![jieyong.clone(), skill("撞A")]);
        let (s1, p1) = pet("p1_1", "我方B", vec![skill("火苗X"), skill("水枪Z"), skill("草针W")]);
        let (es, ep) = pet("p2_0", "敌方", vec![skill("敌技Y")]);
        (battle(vec![(s0, p0), (s1, p1)], vec![(es, ep)]), jieyong)
    };
    let pick = |state: &mut BattleState, sk: &BattleSkillSpec| -> String {
        let mut ctx = EngineContext::new(state, 0, 0);
        JieYongSkillEffect.on_turn_start(&mut ctx, 0, sk, 1);
        state.sides[0].current_pet().skill_morphs.as_ref().unwrap()[&0]
            .name
            .clone()
    };
    let (mut a, sk_a) = build();
    let (mut b, sk_b) = build();
    assert_eq!(
        pick(&mut a, &sk_a),
        pick(&mut b, &sk_b),
        "同状态重复选取必须一致（确定性伪随机口径）"
    );
}

// ──────────────────────────────────────────────────────────────────────
// 端到端派发：1.9 回合开始阶段真实调用链（phase → invoke_turn_start →
// 被动监听过滤 → on_turn_start）——证明三个技能在实战中真的会变形。
// ──────────────────────────────────────────────────────────────────────

#[test]
fn turn_start_phase_dispatches_morph_for_carrier() {
    let jieyong = skill("借用");
    let (s0, p0) = pet("p1_0", "我方A", vec![jieyong, skill("撞A")]);
    let (s1, p1) = pet("p1_1", "我方B", vec![skill("火苗X")]);
    let (es, ep) = pet("p2_0", "敌方", vec![skill("敌技Y")]);
    let mut state = battle(vec![(s0, p0), (s1, p1)], vec![(es, ep)]);
    let engine = BattleEngine::new(None, None, |_a, _b| 1.0);

    // 1.9 回合开始特性/被动监听阶段（含 invokeTurnStart）
    engine.execute_pre_action(&mut state);

    let pet = state.sides[0].current_pet();
    let morphs = pet
        .skill_morphs
        .as_ref()
        .expect("1.9 阶段应派发借用变形（被动监听链）");
    assert_eq!(
        morphs[&0].name, "火苗X",
        "变形目标应来自队友技能（实际:{}）",
        morphs[&0].name
    );
}

// ──────────────────────────────────────────────────────────────────────
// ADR-294 AD-1：槽位真值 = 变形后的技能（2026-11-06 群内报障回归）
// 修复前：skill_morphs 只写不读 ⇒ `runtime_skills()` 仍报「复写」、
// `resolve_skill_at` 执行「复写」本体，抽到的技能永远不生效。
// ──────────────────────────────────────────────────────────────────────

#[test]
fn runtime_skills_replaces_morph_slot_with_drawn_skill() {
    let fuxie = skill("复写");
    let drawn = skill("抽到的大招");
    let (mut s0, mut p0) = pet("p1_0", "我方A", vec![fuxie.clone(), skill("撞A")]);
    // 学习面（ADR-294 AD-6）：池里只有一个未携带技 ⇒ 复写必然抽到它
    let pool = vec![fuxie.clone(), skill("撞A"), drawn.clone()];
    s0.skill_pool = pool.clone();
    p0.spec.skill_pool = pool;
    let (es, ep) = pet("p2_0", "敌方", vec![skill("敌技Y")]);
    let mut state = battle(vec![(s0, p0)], vec![(es, ep)]);

    {
        let mut ctx = EngineContext::new(&mut state, 0, 0);
        FuXieSkillEffect.on_turn_start(&mut ctx, 0, &fuxie, 1);
    }
    let pet = state.sides[0].current_pet();
    let face = pet.runtime_skills();
    let morphs = pet.skill_morphs.as_ref().expect("复写应写入变形");
    let picked = &morphs[&0];
    assert_eq!(
        face[0].name, picked.name,
        "槽位 0 的展示面必须是抽到的技能（实际:{}，抽取:{}）",
        face[0].name, picked.name
    );
    assert_ne!(face[0].name, "复写", "变形技本体不得再占格显示");
    assert_eq!(
        pet.skill_morph_source(0),
        Some("复写"),
        "变形来源应可追溯到复写（UI 角标/切牌判定）"
    );
    // 未变形槽位不得被标成变形
    assert_eq!(pet.skill_morph_source(1), None);
}

/// 端到端：选「复写」槽时，实际用的是抽到的技能，且本次能耗-2。
///
/// `resolve_skill_at` 为私有，这里从公开面验证同一语义：槽位展示面 +
/// 有效能耗（`preview_effective_energy_cost` 内部走 `resolve_skill_at`）。
#[test]
fn morph_slot_energy_cost_uses_drawn_skill_with_discount() {
    let fuxie = skill("复写");
    let drawn = skill("抽到的大招");
    let (mut s0, mut p0) = pet("p1_0", "我方A", vec![fuxie.clone(), skill("撞A")]);
    let pool = vec![fuxie.clone(), skill("撞A"), drawn.clone()];
    s0.skill_pool = pool.clone();
    p0.spec.skill_pool = pool;
    let (es, ep) = pet("p2_0", "敌方", vec![skill("敌技Y")]);
    let mut state = battle(vec![(s0, p0)], vec![(es, ep)]);
    {
        let mut ctx = EngineContext::new(&mut state, 0, 0);
        FuXieSkillEffect.on_turn_start(&mut ctx, 0, &fuxie, 1);
    }
    let engine = BattleEngine::new(None, None, |_a, _b| 1.0);
    let drawn_cost = state.sides[0].current_pet().runtime_skills()[0].energy_cost;
    let effective =
        battle_core::engine::SkillPhaseResolver::preview_effective_energy_cost(&state, &engine, 0, 0);
    assert_eq!(
        effective,
        (drawn_cost - 2).max(0),
        "变形技本次使用能耗-2（抽取技能基础能耗 {drawn_cost}）"
    );
}

// ──────────────────────────────────────────────────────────────────────
// CORR-BATTLE-055 AD-3：合法集按「有效总能耗」判（不是基础能耗）
// ──────────────────────────────────────────────────────────────────────

#[test]
fn legal_actions_drop_skill_when_effective_cost_exceeds_energy() {
    use battle_core::engine::LegalActionGenerator;
    use battle_core::models::battle_action::BattleAction;

    let (s0, mut p0) = pet("p1_0", "我方A", vec![skill("二费技")]);
    let (es, ep) = pet("p2_0", "敌方", vec![skill("敌技Y")]);
    // 我方剩 4 能量；二费技基础 2（旧实现：2 <= 4 ⇒ 入列）
    p0.energy = 4;
    // 受影响精灵持有「全技能能耗+3」⇒ 有效能耗 5 > 4（新口径：不入列）
    p0.trait_buffs.insert("costIncrease".to_string(), 3);
    let state = battle(vec![(s0, p0)], vec![(es, ep)]);

    let engine = BattleEngine::new(None, None, |_a, _b| 1.0);
    let cost = |side| battle_core::engine::SkillPhaseResolver::preview_effective_energy_cost(&state, &engine, side, 0);
    assert_eq!(cost(0), 5);
    assert_eq!(cost(1), 2);
    let actions = LegalActionGenerator.generate_actions(&state, 0);
    let has_skill = actions
        .iter()
        .any(|a| matches!(a, BattleAction::UseSkill { skill_index, .. } if *skill_index == 0));
    assert!(
        !has_skill,
        "有效能耗 5 > 剩余 4：技能不得进入合法集（旧实现只看基础 2 ⇒ 会入列并白嫖）"
    );
    // 聚能恒可用（固定 0 能耗、不参与能耗修正）
    let has_charge = actions
        .iter()
        .any(|a| matches!(a, BattleAction::UseSkill { skill_index, .. } if *skill_index == 1));
    assert!(has_charge, "聚能应始终可用");
}

#[test]
fn borrowed_status_moves_can_include_the_source_name() {
    for source in ["借用", "取念"] {
        for candidate in ["借用", "取念", "复写"] {
            let status = |name: &str| BattleSkillSpec {
                category: "status".into(), power: 0, ..skill(name)
            };
            let mut state = battle(
                vec![pet("a", "我方", vec![status(source)]), pet("b", "队友", vec![status(candidate)])],
                vec![pet("c", "对方", vec![status(candidate)])],
            );
            let engine = BattleEngine::new(None, None, |_, _| 1.0);
            engine.execute_pre_action(&mut state);
            let actor = state.sides[0].current_pet();
            assert!(!actor.vacant_morph(0), "{source} -> {candidate}");
            assert_eq!(actor.skill_morphs.as_ref().unwrap()[&0].name, candidate);
            engine.execute_turn(&mut state, battle_core::BattleAction::UseSkill {
                skill_index: 0, use_resonance: false, skill_choice: None,
            }, battle_core::BattleAction::ResonanceOnly);
            let casts = state.events.iter().filter(|event| matches!(event,
                battle_core::models::battle_event::BattleEvent::SkillUsed {
                    pet_id, skill_name, category, ..
                } if pet_id == "a" && skill_name == candidate && category == "status"
            )).count();
            assert_eq!(casts, 1, "{source} -> {candidate}");
            assert!(state.sides[0].current_pet().skill_morphs.is_none());
            assert_eq!(state.sides[0].current_pet().spec.skills[0].name, source);
        }
    }
}

#[test]
fn exclusive_only_sources_leave_borrow_and_read_slots_empty() {
    for name in ["过山车", "疾风连袭", "恶念交换", "疾风涡轮", "做好事",
                 "吃独食", "月蚀", "荒芜之噬", "圣龙狂斩"] {
        for source in ["借用", "取念"] {
            let action = skill(source);
            let mut state = battle(
                vec![pet("a", "机幕方舟", vec![action.clone()]), pet("b", "队友", vec![skill(name)])],
                vec![pet("c", "对方", vec![skill(name)])],
            );
            let mut ctx = EngineContext::new(&mut state, 0, 0);
            if source == "借用" {
                JieYongSkillEffect.on_turn_start(&mut ctx, 0, &action, 1);
            } else {
                QuNianSkillEffect.on_turn_start(&mut ctx, 0, &action, 1);
            }
            assert!(state.sides[0].current_pet().vacant_morph(0), "{source} -> {name}");
        }
    }
    let mut future = skill("新专属");
    future.legendary_exclusive = true;
    assert!(!future.is_morph_target());
}
