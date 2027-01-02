//! 技能永久能耗覆写（skill_overrides.cost_delta）中央聚合回归（2026-09-21）
//!
//! 用途
//! ----
//! 锚定「技能永久能耗变化」的**生效路径**：`skill_overrides[技能名].cost_delta`
//! 由引擎在 `execute_skill_for_side` 的能耗计算中**中央聚合**（对齐 Dart
//! `PetBattleState.totalCostReduction` 第 6 通道 / `totalCostIncrease`），
//! 可正可负、下限 0。
//!
//! 为什么需要本文件
//! ----------------
//! 该聚合此前在 Rust 侧**缺失**：若干效果（冲撞/抛石/岩土暴击/水炮/蓄能轰击/重击/
//! 啮合传递）各自覆写 `get_conditional_cost_delta` 读回存储值作为逐技能近似，
//! 于是**没有注册效果**的技能（典型：巧变变形的目标技能、瞬间零度对敌方技能的
//! +3）拿不到自己的 cost_delta。改为中央聚合后，本条以「无注册效果的技能」
//! 作为断言样本，锁死该改进。
//!
//! ✅ 符合 L1-003（业务下沉 Rust Core）、L1-018（规则单一真相源 = 引擎）、
//!    L2-004（可脱离平台单测）

use battle_core::{
    BattleAction, BattleEngine, BattlePetSpec, BattleSide, BattleSkillSpec, BattleState,
    BattleTeamSpec, PetBattleState,
};

fn engine() -> BattleEngine {
    BattleEngine::new(None, None, |_attack_type, _defender_types| 1.0)
}

fn skill(name: &str, energy_cost: i32) -> BattleSkillSpec {
    BattleSkillSpec {
        id: name.to_string(),
        name: name.to_string(),
        power: 40,
        r#type: "normal".to_string(),
        category: "physical".to_string(),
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
        // 注入实际属性（全 100）：属性全 0 时伤害公式退化为裸威力，
        // 威力百分比通道（雨天等）将无法在断言中体现
        stats: battle_core::models::battle_pet_spec::PetStatsSpec {
            hp: 100,
            attack: 100,
            magic_attack: 100,
            defense: 100,
            magic_defense: 100,
            speed: 100,
        },
        ..Default::default()
    };
    let state = PetBattleState::new(spec.clone(), 1, 500, 10, 10);
    (spec, state)
}

/// 双方各 1 只：我方技能「无名招式」——**故意不带任何注册效果**，
/// 用于证明中央聚合不依赖 `SkillEffect` 存在。
fn state() -> BattleState {
    let (my_spec, my_state) = pet("p1_0", "我方", vec![skill("无名招式", 5)]);
    let (en_spec, en_state) = pet("p2_0", "敌方", vec![skill("撞击", 2)]);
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

#[test]
fn negative_cost_delta_applies_without_registered_effect() {
    let engine = engine();
    let mut state = state();
    engine.execute_pre_action(&mut state);

    // 模拟「巧变变形」等写入的永久能耗覆写：-2
    state.sides[0]
        .current_pet_mut()
        .skill_overrides
        .entry("无名招式".to_string())
        .or_insert_with(battle_core::SkillOverride::new)
        .cost_delta = -2;

    let energy_before = state.sides[0].current_pet().energy;
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));

    assert_eq!(
        state.sides[0].current_pet().energy,
        energy_before - (5 - 2),
        "能耗 5 - 2 = 3 应被扣除（中央聚合，无需注册效果）"
    );
}

#[test]
fn positive_cost_delta_applies() {
    let engine = engine();
    let mut state = state();
    engine.execute_pre_action(&mut state);

    // 正增量（重击式惩罚 / 瞬间零度对敌方技能 +3 同通道）
    state.sides[0]
        .current_pet_mut()
        .skill_overrides
        .entry("无名招式".to_string())
        .or_insert_with(battle_core::SkillOverride::new)
        .cost_delta = 3;

    let energy_before = state.sides[0].current_pet().energy;
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));

    assert_eq!(
        state.sides[0].current_pet().energy,
        energy_before - (5 + 3),
        "能耗 5 + 3 = 8 应被扣除（正增量同通道）"
    );
}

#[test]
fn cost_delta_floored_at_zero() {
    let engine = engine();
    let mut state = state();
    engine.execute_pre_action(&mut state);

    // 减免超过基础能耗 → 下限 0（不返还能量）
    state.sides[0]
        .current_pet_mut()
        .skill_overrides
        .entry("无名招式".to_string())
        .or_insert_with(battle_core::SkillOverride::new)
        .cost_delta = -99;

    let energy_before = state.sides[0].current_pet().energy;
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));

    assert_eq!(
        state.sides[0].current_pet().energy, energy_before,
        "能耗下限 0：不扣能量也不返还"
    );
}

#[test]
fn permanent_cost_delta_survives_switch_out() {
    // 2026-10-13 双查裁决（CORR-BATTLE-003，用户实证「光能聚集换人不清空」）：
    // 换人只清瞬态字段，**永久变化量（cost_delta/power_delta/hit_count_delta）存续**、
    // 空条目回收。2026-10-17 更新为新语义；2026-12-26 ADR-561 续修把 hit_count_delta
    // 纳入永久字段（趁火打劫/叠势/乘胜追击/孢子爆散官方文本均为永久连击累积）。
    // （skill_overrides 是精灵绑定字段，存续≠跨精灵继承——换上的新精灵有自己的表。）
    let engine = engine();
    let mut state = state();
    engine.execute_pre_action(&mut state);

    {
        let pet = state.sides[0].current_pet_mut();
        let ov = pet
            .skill_overrides
            .entry("无名招式".to_string())
            .or_insert_with(battle_core::SkillOverride::new);
        ov.cost_delta = -2; // 永久字段：存续
        ov.hit_count_delta = 3; // 永久连击累积：存续
        pet.skill_overrides
            .entry("纯瞬态招式".to_string())
            .or_insert_with(battle_core::SkillOverride::new)
            .counter_cost_delta = 1;
    }

    state.sides[0].current_pet_mut().clear_trait_buffs(&|_| false, false);

    let ov = state.sides[0]
        .current_pet()
        .skill_overrides
        .get("无名招式")
        .expect("永久 cost_delta 条目应存续");
    assert_eq!(ov.cost_delta, -2, "永久变化量换人不清");
    assert_eq!(ov.hit_count_delta, 3, "永久连击累积换人存续");
    assert!(
        !state.sides[0]
            .current_pet()
            .skill_overrides
            .contains_key("纯瞬态招式"),
        "纯瞬态条目应被回收"
    );
}

// ══════════════════════════════════════════════════════════════
// 天气能耗/气沉丹田通道（CORR-BATTLE-012 补接回归，2026-09-24）
// ══════════════════════════════════════════════════════════════

#[test]
fn sandstorm_halves_ground_skill_cost() {
    let engine = engine();
    let mut state = state();
    // 地系技能，能耗 5
    state.sides[0].current_pet_mut().spec.skills[0].r#type = "ground".to_string();
    state.weather = battle_core::Weather::Sandstorm;
    engine.execute_pre_action(&mut state);

    let energy_before = state.sides[0].current_pet().energy;
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));

    assert_eq!(
        state.sides[0].current_pet().energy,
        energy_before - (5 / 2),
        "沙暴下地系技能能耗减半（整除取小：5 → 2）"
    );
}

#[test]
fn sandstorm_does_not_affect_non_ground_skill() {
    let engine = engine();
    let mut state = state();
    state.weather = battle_core::Weather::Sandstorm;
    engine.execute_pre_action(&mut state);

    let energy_before = state.sides[0].current_pet().energy;
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));

    assert_eq!(
        state.sides[0].current_pet().energy,
        energy_before - 5,
        "非地系技能不受沙暴能耗减半影响"
    );
}

#[test]
fn counter_cost_delta_reduces_energy_cost() {
    let engine = engine();
    let mut state = state();
    engine.execute_pre_action(&mut state);

    // 气沉丹田通道：应对成功累积的 counterCostDelta（-2）参与任意技能能耗
    state.sides[0]
        .current_pet_mut()
        .skill_overrides
        .entry("气沉丹田".to_string())
        .or_insert_with(battle_core::SkillOverride::new)
        .counter_cost_delta = -2;

    let energy_before = state.sides[0].current_pet().energy;
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));

    assert_eq!(
        state.sides[0].current_pet().energy,
        energy_before - (5 - 2),
        "counter_cost_delta=-2 应使能耗 5 → 3（totalCostReduction 第7通道）"
    );
}

#[test]
fn wet_reduces_skill_cost_via_cost_change() {
    let engine = engine();
    let mut state = state();
    // 湿润印记 2 层（正类印记，存主印记位）
    state.sides[0].pos_mark =
        Some(battle_core::TeamMark { r#type: battle_core::MarkType::Wet, stacks: 2 });
    engine.execute_pre_action(&mut state);

    let energy_before = state.sides[0].current_pet().energy;
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));

    assert_eq!(
        state.sides[0].current_pet().energy,
        energy_before - (5 - 2),
        "湿润印记全技能能耗 -1/层（乘区通道，2 层 = -2）"
    );
}

#[test]
fn anke_light_skill_instant_self_switch_keeps_skill_overrides() {
    let engine = engine();
    let mut state = state();
    // 光系技能触发安可（skill.type == 'light'）
    state.sides[0].current_pet_mut().spec.skills[0].r#type = "light".to_string();
    state.sides[0].current_pet_mut().spec.trait_name = Some("安可".to_string());
    // 预置：临时 trait_buff（安可应清）+ 永久技能覆写（安可应保留，落雷口径）
    {
        let pet = state.sides[0].current_pet_mut();
        pet.trait_buffs.insert("临时标记".to_string(), 1);
        pet.skill_overrides
            .entry("无名招式".to_string())
            .or_insert_with(battle_core::SkillOverride::new)
            .power_delta = 40;
    }
    engine.execute_pre_action(&mut state);
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));

    let pet = state.sides[0].current_pet();
    assert!(!pet.pending_an_ke_switch, "安可标记应已被步骤9.5消费");
    assert!(
        !pet.trait_buffs.contains_key("临时标记"),
        "非永久 trait_buff 应被清（下场再上场完整周期）"
    );
    assert!(
        pet.skill_overrides.contains_key("无名招式"),
        "skillOverrides 应保留（keepSkillOverrides=true，落雷等永久累积不丢）"
    );
}

#[test]
fn non_light_skill_does_not_trigger_anke() {
    let engine = engine();
    let mut state = state();
    state.sides[0].current_pet_mut().spec.trait_name = Some("安可".to_string());
    engine.execute_pre_action(&mut state);
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));

    let pet = state.sides[0].current_pet();
    assert!(
        !pet.pending_an_ke_switch,
        "非光系技能不触发安可"
    );
}

#[test]
fn shou_hu_zhe_snapshot_reduces_skill_cost() {
    let engine = engine();
    let mut state = state();
    // 守护者入场快照：3 层萌化 → 全技能能耗 -3
    state.sides[0]
        .current_pet_mut()
        .trait_buffs
        .insert("守护者".to_string(), 3);
    engine.execute_pre_action(&mut state);

    let energy_before = state.sides[0].current_pet().energy;
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));

    assert_eq!(
        state.sides[0].current_pet().energy,
        energy_before - (5 - 3),
        "守护者快照每层全技能能耗-1（3层=能耗5→2）"
    );
}

#[test]
fn rain_boosts_water_skill_damage() {
    let engine = engine();
    let mut state = state();
    state.sides[0].current_pet_mut().spec.skills[0].r#type = "water".to_string();
    engine.execute_pre_action(&mut state);
    let hp_without_rain = {
        let mut s2 = state.clone();
        engine.execute_turn(&mut s2, use_skill(0), use_skill(0));
        s2.sides[1].current_pet().current_hp
    };

    state.weather = battle_core::Weather::Rain;
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));
    let hp_with_rain = state.sides[1].current_pet().current_hp;

    assert!(
        hp_with_rain < hp_without_rain,
        "雨天水系技能伤害应更高（powerPercent +75%）：rain={hp_with_rain} < none={hp_without_rain}"
    );
}

#[test]
fn rain_does_not_boost_non_water_skill_damage() {
    let engine = engine();
    let mut state = state();
    engine.execute_pre_action(&mut state);
    let hp_without_rain = {
        let mut s2 = state.clone();
        engine.execute_turn(&mut s2, use_skill(0), use_skill(0));
        s2.sides[1].current_pet().current_hp
    };

    state.weather = battle_core::Weather::Rain;
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));
    let hp_with_rain = state.sides[1].current_pet().current_hp;

    assert_eq!(
        hp_with_rain, hp_without_rain,
        "非水系技能不受雨天威力加成影响"
    );
}

#[test]
fn thunder_does_not_boost_electric_skill_damage() {
    // DBT-ENGINE-010 收敛（2026-09-24 裁决）：官方现行 desc_3021 雷鸣仅定义
    // 「每回合结束双方+1层引电」，旧 Dart 口径「电系技能威力+50%」已移除。
    // 注：state() 未置 weather_turns，回合末引电 tick 不触发，本测试隔离于
    // 威力通道断言。
    let engine = engine();
    let mut state = state();
    state.sides[0].current_pet_mut().spec.skills[0].r#type = "electric".to_string();
    engine.execute_pre_action(&mut state);
    let hp_without_thunder = {
        let mut s2 = state.clone();
        engine.execute_turn(&mut s2, use_skill(0), use_skill(0));
        s2.sides[1].current_pet().current_hp
    };

    state.weather = battle_core::Weather::Thunder;
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));
    let hp_with_thunder = state.sides[1].current_pet().current_hp;

    assert_eq!(
        hp_with_thunder, hp_without_thunder,
        "雷鸣不应再提供电系威力加成（官方现行无此效果）：thunder={hp_with_thunder} vs none={hp_without_thunder}"
    );
}


#[test]
fn leader_wave_retains_soak_discount_without_growing_old_stacks() {
    use battle_core::engine::SkillPhaseResolver;
    use battle_core::models::battle_pet_spec::LeaderFormInfo;

    let engine = engine();
    for layers in 0..=2 {
        let mut s = state();
        let pet = s.sides[0].current_pet_mut();
        pet.spec.trait_name = Some("浸润".into());
        pet.spec.has_leader_form = true;
        pet.spec.leader_form_infos = vec![LeaderFormInfo {
            name: "圣水守护".into(),
            trait_name: Some("浪潮".into()),
            types: vec!["water".into()],
            base_stats: None,
        }];
        let mut water = skill("测试水招", 2);
        water.r#type = "water".into();
        pet.spec.skills = vec![water, skill("测试普通招", 5)];

        for _ in 0..layers {
            engine.execute_turn(&mut s, use_skill(0), BattleAction::Wait);
        }
        engine.activate_evolution_power(&mut s, 0);
        assert!(s.sides[0].current_pet().is_leader_transformed);

        for waves in 0..=2 {
            let pet = s.sides[0].current_pet();
            assert_eq!(pet.trait_buffs.get("浸润").copied().unwrap_or(0), layers);
            assert_eq!(pet.trait_buffs.get("浪潮").copied().unwrap_or(0), waves);
            for (slot, base) in [2_i32, 5].into_iter().enumerate() {
                let expected = (base - layers - 2 * waves).max(0);
                let preview = SkillPhaseResolver::preview_effective_energy_cost(&s, &engine, 0, slot);
                assert_eq!(preview, expected, "浸润 {layers} 浪潮 {waves} 槽 {slot}");
                let mut trial = s.clone();
                engine.execute_turn(&mut trial, use_skill(slot), BattleAction::Wait);
                assert_eq!(pet.energy - trial.sides[0].current_pet().energy, expected);
            }
            if waves < 2 {
                engine.execute_turn(&mut s, use_skill(0), BattleAction::Wait);
            }
        }
    }
}
