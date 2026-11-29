//! 累积型特性「层数 → 属性通道」回归测试（2026-09-21）
//!
//! 背景（本文件为谁而立）
//! ----------------------
//! 音速犬「专注力」等一批**累积型百分比特性**此前只做了「层数记账」：
//! 入场写入 `trait_buffs[...]`、行动后清层，但**全引擎无读取方**把层数换算成
//! 属性加成（Dart 参考端由 `PetBattleState._traitBuffMultiplier` 统一换算，
//! Rust 改为「每个特性自己实现 `get_conditional_stat_bonus`」，这批特性漏了这一半）。
//! 症状：面板上能看见「专注力 ×5」（= 官方文案的 +100%），但有效物攻与伤害
//! **完全不变**（等于白板）。
//!
//! 断言口径
//! --------
//! 只断言引擎对外可观察行为：`effective_stats()` 的六维、`trait_buffs` 层数、
//! 造成伤害的**相对关系**（不写死伤害绝对值，避免受伤害公式微调牵连）。
//! 数值真源 = 官方描述文本（种子库 `traits.description`，L1-018 / CORR-BATTLE-003）。
//!
//! ✅ 符合 L1-003（业务下沉 Rust Core）、L1-018（数值规则单一真相源 = 引擎）、
//!    L2-004（可脱离平台单测）

use battle_core::models::battle_pet_spec::PetStatsSpec;
use battle_core::{
    BattleAction, BattleEngine, BattlePetSpec, BattleSide, BattleSkillSpec, BattleState,
    BattleTeamSpec, PetBattleState,
};

/// 无属性克制（1.0）的引擎：隔离克制倍率对伤害倍数断言的干扰。
fn engine() -> BattleEngine {
    BattleEngine::new(None, None, |_a, _b| 1.0)
}

fn skill(name: &str, power: i32, cost: i32, ty: &str, category: &str) -> BattleSkillSpec {
    BattleSkillSpec {
        id: name.to_string(),
        name: name.to_string(),
        power,
        r#type: ty.to_string(),
        category: if power > 0 { category } else { "status" }.to_string(),
        priority: 0,
        energy_cost: cost,
        ..Default::default()
    }
}

fn pet(
    id: &str,
    name: &str,
    trait_name: Option<&str>,
    attack: i32,
    types: &[&str],
    skills: Vec<BattleSkillSpec>,
) -> (BattlePetSpec, PetBattleState) {
    let stats = PetStatsSpec {
        hp: 500,
        attack,
        magic_attack: 100,
        defense: 100,
        magic_defense: 100,
        speed: 100,
    };
    let spec = BattlePetSpec {
        id: id.to_string(),
        name: name.to_string(),
        types: types.iter().map(|t| (*t).to_string()).collect(),
        level: 50,
        trait_name: trait_name.map(|s| s.to_string()),
        skills,
        stats,
        base_stats: stats,
        ..Default::default()
    };
    let state = PetBattleState::new(spec.clone(), 1, 500, 10, 10);
    (spec, state)
}

/// 我方 = 被测精灵（音速犬线默认技能组），敌方 = 高 HP 靶子。
fn build(trait_name: Option<&str>, my_skills: Vec<BattleSkillSpec>, enemy_attack: i32) -> BattleState {
    let (my_spec, my_state) = pet("p1_0", "音速犬", trait_name, 100, &["fire"], my_skills);
    let (en_spec, en_state) = pet(
        "p2_0",
        "靶子",
        None,
        enemy_attack,
        &["normal"],
        vec![skill("撞击", 30, 2, "normal", "physical")],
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

/// 我方当前有效物攻（经特性条件加成通道聚合）。
fn my_attack(engine: &BattleEngine, state: &BattleState) -> i32 {
    let pet = state.sides[0].current_pet();
    pet.effective_stats(&|stat| {
        engine
            .ability_hooks
            .get_conditional_stat_bonus(state, 0, stat)
    })
    .attack
}

fn my_magic_attack(engine: &BattleEngine, state: &BattleState) -> i32 {
    let pet = state.sides[0].current_pet();
    pet.effective_stats(&|stat| {
        engine
            .ability_hooks
            .get_conditional_stat_bonus(state, 0, stat)
    })
    .magic_attack
}

fn trait_stacks(state: &BattleState, key: &str) -> i32 {
    state.sides[0]
        .current_pet()
        .trait_buffs
        .get(key)
        .copied()
        .unwrap_or(0)
}

/// 音速犬「专注力」：入场 5 层 = 物攻 +100%（有效物攻翻倍）；
/// 首次行动后整条清零 → 有效物攻回到基础值。
///
/// 这是用户 2026-09-21 反馈的场景：层数记账正确但加成不生效（未接线时本断言失败）。
#[test]
fn focus_trait_doubles_physical_attack_until_first_action() {
    let engine = engine();
    let mut state = build(
        Some("专注力"),
        vec![
            skill("撞击", 50, 2, "normal", "physical"),
            skill("聚能", 0, 0, "normal", "status"),
        ],
        100,
    );
    engine.execute_pre_action(&mut state);

    assert_eq!(trait_stacks(&state, "专注力"), 5, "入场应写入 5 层");
    assert_eq!(my_attack(&engine, &state), 200, "5 层 × 20% = 物攻 +100%（100 → 200）");
    assert_eq!(my_magic_attack(&engine, &state), 100, "仅物攻通道：魔攻不变");

    // 首次行动（状态技同样算「释放技能」）→ 整条清零
    engine.execute_turn(&mut state, use_skill(1), use_skill(0));
    assert_eq!(trait_stacks(&state, "专注力"), 0, "行动一次后应整条清零（无中间态）");
    assert_eq!(my_attack(&engine, &state), 100, "清零后有效物攻回到基础值");

    // 再行动一回合不应恢复（重新入场才刷新）
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));
    assert_eq!(my_attack(&engine, &state), 100, "未重新入场不得恢复加成");
}

/// 对照：同一技能、带不带「专注力」，首回合伤害必须不同（证明加成真的进了伤害公式）。
#[test]
fn focus_trait_changes_first_turn_damage_only() {
    let engine = engine();
    let damage_of = |trait_name: Option<&str>| -> (i32, i32) {
        let mut state = build(
            trait_name,
            vec![skill("撞击", 50, 2, "normal", "physical")],
            100,
        );
        engine.execute_pre_action(&mut state);
        let hp0 = state.sides[1].current_pet().current_hp;
        engine.execute_turn(&mut state, use_skill(0), use_skill(0));
        let dmg1 = hp0 - state.sides[1].current_pet().current_hp;
        let hp1 = state.sides[1].current_pet().current_hp;
        engine.execute_turn(&mut state, use_skill(0), use_skill(0));
        let dmg2 = hp1 - state.sides[1].current_pet().current_hp;
        (dmg1, dmg2)
    };
    let (with_trait_1, with_trait_2) = damage_of(Some("专注力"));
    let (without_1, without_2) = damage_of(None);
    assert!(
        with_trait_1 > without_1,
        "首回合（加成生效）伤害应更高：带特性 {with_trait_1} vs 不带 {without_1}"
    );
    assert_eq!(
        with_trait_2, without_2,
        "第二回合（加成已清零）伤害应与不带特性一致：{with_trait_2} vs {without_2}"
    );
}

/// 风暴战犬「全神贯注」：入场 5 层（+100%），每次行动 -20%（逐层衰减，非整条清零）。
#[test]
fn quan_shen_guan_zhu_decays_twenty_percent_per_action() {
    let engine = engine();
    let mut state = build(
        Some("全神贯注"),
        vec![skill("撞击", 50, 2, "normal", "physical")],
        100,
    );
    engine.execute_pre_action(&mut state);
    assert_eq!(my_attack(&engine, &state), 200, "入场 5 层 = +100%");

    engine.execute_turn(&mut state, use_skill(0), use_skill(0));
    assert_eq!(trait_stacks(&state, "全神贯注"), 4);
    assert_eq!(my_attack(&engine, &state), 180, "4 层 = +80%（-20%/次）");

    engine.execute_turn(&mut state, use_skill(0), use_skill(0));
    assert_eq!(trait_stacks(&state, "全神贯注"), 3);
    assert_eq!(my_attack(&engine, &state), 160, "3 层 = +60%");

    // 再行动 3 次 → 层数归零并删条目
    for _ in 0..3 {
        engine.execute_turn(&mut state, use_skill(0), use_skill(0));
    }
    assert_eq!(trait_stacks(&state, "全神贯注"), 0, "5 次行动后清零（0 层删条目）");
    assert_eq!(my_attack(&engine, &state), 100, "加成归零");
}

/// 助燃：使用火系技能后每层 +20% 双攻（物攻与魔攻同步提升）。
#[test]
fn zhu_ran_stacks_boost_both_attacks_after_fire_skill() {
    let engine = engine();
    let mut state = build(
        Some("助燃"),
        vec![
            skill("火花冲击", 40, 1, "fire", "physical"),
            skill("撞击", 50, 2, "normal", "physical"),
        ],
        100,
    );
    engine.execute_pre_action(&mut state);
    assert_eq!(my_attack(&engine, &state), 100, "未触发时无加成");

    // 火系技能 → +20%/层
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));
    assert_eq!(trait_stacks(&state, "助燃"), 1);
    assert_eq!(my_attack(&engine, &state), 120, "1 层 = 物攻 +20%");
    assert_eq!(my_magic_attack(&engine, &state), 120, "双攻通道：魔攻同步 +20%");

    // 非火系技能不再叠加
    engine.execute_turn(&mut state, use_skill(1), use_skill(0));
    assert_eq!(trait_stacks(&state, "助燃"), 1, "非火系技能不叠层");
}

/// 虫群鼓舞：按「其他虫系队友数」每只 +10% 攻防速。
#[test]
fn chong_qun_gu_wu_scales_with_bug_teammates() {
    let engine = engine();
    // 我方 3 只：1 只虫系持特性 + 2 只虫系队友 → 2 只队友 = +20%
    let (trait_spec, trait_state) = pet(
        "p1_0",
        "女王蜂",
        Some("虫群鼓舞"),
        100,
        &["bug"],
        vec![skill("撞击", 50, 2, "normal", "physical")],
    );
    let (m1, m1s) = pet(
        "p1_1",
        "虫队友一",
        None,
        100,
        &["bug"],
        vec![skill("撞击", 50, 2, "normal", "physical")],
    );
    let (m2, m2s) = pet(
        "p1_2",
        "虫队友二",
        None,
        100,
        &["bug"],
        vec![skill("撞击", 50, 2, "normal", "physical")],
    );
    let (en_spec, en_state) = pet(
        "p2_0",
        "靶子",
        None,
        100,
        &["normal"],
        vec![skill("撞击", 30, 2, "normal", "physical")],
    );
    let side0 = BattleSide::new(
        BattleTeamSpec {
            player_id: "p1".into(),
            player_name: "p1".into(),
            pets: vec![trait_spec, m1, m2],
            ..Default::default()
        },
        vec![trait_state, m1s, m2s],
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
    engine.execute_pre_action(&mut state);

    assert_eq!(trait_stacks(&state, "虫群鼓舞"), 2, "2 只虫系队友 → 2 层");
    assert_eq!(my_attack(&engine, &state), 120, "2 层 × 10% = 物攻 +20%");
    let pet_state = state.sides[0].current_pet();
    let stats = pet_state.effective_stats(&|stat| {
        engine
            .ability_hooks
            .get_conditional_stat_bonus(&state, 0, stat)
    });
    assert_eq!(stats.defense, 120, "双防同步 +20%");
    assert_eq!(stats.speed, 120, "速度百分比通道 +20%（100 → 120）");
}

/// 图书守卫者：入场时己方剩余生命格为 1 → 双攻 +100%（入场快照）。
#[test]
fn tu_shu_shou_wei_zhe_snapshots_lives_at_entry() {
    let engine = engine();
    let mut state = build(
        Some("图书守卫者"),
        vec![skill("撞击", 50, 2, "normal", "physical")],
        100,
    );
    // 默认生命格 4 → 不触发
    engine.execute_pre_action(&mut state);
    assert_eq!(trait_stacks(&state, "图书守卫者"), 0, "生命格 ≠ 1 时不触发");
    assert_eq!(my_attack(&engine, &state), 100);

    // 生命格 1 → 触发
    let mut state2 = build(
        Some("图书守卫者"),
        vec![skill("撞击", 50, 2, "normal", "physical")],
        100,
    );
    state2.sides[0].lives = 1;
    engine.execute_pre_action(&mut state2);
    assert_eq!(trait_stacks(&state2, "图书守卫者"), 1, "生命格 = 1 → 写入 1 层");
    assert_eq!(my_attack(&engine, &state2), 200, "1 层 × 100% = 双攻 +100%");
}

/// 冻土：每携带 1 个冰系技能，地系技能威力 +10%（`get_power_percent_delta`）。
///
/// 2026-10-23 回归：该通道此前只在预估路径消费，实战伤害链漏接，导致
/// 观星/冻土/目空/冰雪魂魄等 11 个特性静默失效；本测试锁定实战伤害必须提升。
#[test]
fn percent_power_trait_channel_reaches_live_damage() {
    let engine = engine();
    let damage_of = |trait_name: Option<&str>| -> i32 {
        let mut state = build(
            trait_name,
            vec![
                skill("震击", 50, 2, "ground", "physical"),
                skill("冰冻", 0, 2, "ice", "status"),
                skill("冰锥", 0, 2, "ice", "status"),
            ],
            100,
        );
        engine.execute_pre_action(&mut state);
        let hp0 = state.sides[1].current_pet().current_hp;
        engine.execute_turn(&mut state, use_skill(0), use_skill(0));
        hp0 - state.sides[1].current_pet().current_hp
    };
    let with_trait = damage_of(Some("冻土"));
    let without_trait = damage_of(None);
    assert!(
        with_trait > without_trait,
        "冻土 +20% 地系威力应提高实战伤害：带特性 {with_trait} vs 不带 {without_trait}"
    );
}

/// 变形活画：敌方每 1 层**增益**本次行动威力 +10%（官方术语 desc_1012，含「连击数」）。
///
/// 2026-11-10 用户实机报障：鸭吉吉使用「热身运动」（自己获得连击数+3）后，
/// 对面画间沉铁兽的「变形活画」没有把这 3 层算进增伤。旧实现只数 `enemy.buffs`
/// （能力等级表），而连击数写在 `trait_buffs["hitCount"]` ⇒ 特性恒按 0 层结算。
#[test]
fn bianxinghuohua_counts_enemy_gain_layers_in_live_damage() {
    let engine = engine();
    // 攻击技能必须无「连击数」卸除类附加效果：震击（ZhenJiSkillEffect）命中后会给敌方
    // 连击 -3，会把本用例预置的 3 层增益打回 0（调试陷阱，2026-11-10 实测踩到）。
    let atk_skill = skill("撞击", 60, 2, "normal", "physical");

    let build_with_layers = |layers: i32| -> BattleState {
        let mut state = build(Some("变形活画"), vec![atk_skill.clone()], 100);
        state.sides[1]
            .current_pet_mut()
            .trait_buffs
            .insert("hitCount".into(), layers);
        state
    };

    // ① 特性通道本身：敌方 3 层增益 = +30%（数值口径锁死）
    let state = build_with_layers(3);
    let delta = engine
        .ability_hooks
        .get_power_percent_delta(&state, 0, &atk_skill);
    assert!(
        (delta - 0.30).abs() < 1e-9,
        "敌方 3 层增益应给变形活画 +30%，实际 {delta}"
    );

    // ② 实战伤害链：带 3 层必须打出更高伤害（防「通道有值、伤害不涨」的静默失效）
    let damage_of = |layers: i32| -> i32 {
        let mut state = build_with_layers(layers);
        engine.execute_pre_action(&mut state);
        let hp0 = state.sides[1].current_pet().current_hp;
        engine.execute_turn(&mut state, use_skill(0), use_skill(0));
        hp0 - state.sides[1].current_pet().current_hp
    };
    let with_layers = damage_of(3);
    let without = damage_of(0);
    assert!(
        with_layers > without,
        "敌方 3 层增益应提高变形活画伤害：3 层 {with_layers} vs 0 层 {without}"
    );
}

/// 变形活画速度 buff 是「本次行动」类普通增益：回合内存在、回合末清除；
/// 下回合由 `on_turn_start` 按敌方**当时**层数重新赋值（用户 2026-11-10 口径）。
///
/// 若不清理，双方都带该特性时彼此的 speed buff 会作为「敌方增益层」被对方再计入，
/// 层数跨回合互相放大（ADR-339 D2）。
#[test]
fn bianxinghuohua_speed_buff_is_reassigned_per_turn_and_cleared_at_turn_end() {
    let engine = engine();
    let mut state = build(Some("变形活画"), vec![skill("撞击", 60, 2, "normal", "physical")], 100);
    state
        .sides[1]
        .current_pet_mut()
        .trait_buffs
        .insert("hitCount".into(), 3);

    engine.execute_pre_action(&mut state);
    assert_eq!(
        state.sides[0].current_pet().trait_buffs.get("变形活画").copied(),
        Some(3),
        "回合开始按敌方 3 层增益赋速度 buff 3 层"
    );

    engine.execute_turn(&mut state, use_skill(0), use_skill(0));
    assert_eq!(
        state.sides[0].current_pet().trait_buffs.get("变形活画"),
        None,
        "回合末清除（不跨回合累积）"
    );
}

/// 端到端（用户报障原场景）：敌方**实际使用**「热身运动」（连击数+3）后，
/// 下一回合我方画间沉铁兽的「变形活画」必须打出更高伤害。
///
/// 与上一条的区别：不手工塞层数，走「技能效果 → trait_buffs → 增益层数 → 特性 → 伤害」
/// 全链，防「单元测试手工建态过了、实战链路没接」的假绿。
#[test]
fn warmup_skill_from_enemy_feeds_bianxinghuohua_next_turn() {
    let engine = engine();
    let damage_after_round1 = |enemy_uses_warmup: bool| -> i32 {
        let (my_spec, my_state) = pet(
            "p1_0",
            "画间沉铁兽",
            Some("变形活画"),
            100,
            &["normal"],
            // 撞击：无附加效果（震击命中会给敌方连击 -3，会抵消热身运动的层数）
            vec![skill("撞击", 60, 2, "normal", "physical")],
        );
        let (en_spec, en_state) = pet(
            "p2_0",
            "鸭吉吉",
            None,
            100,
            &["normal"],
            vec![
                skill("热身运动", 0, 2, "normal", "status"),
                skill("撞击", 30, 2, "normal", "physical"),
            ],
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
        let mut state = BattleState::new(vec![side0, side1]);

        // 回合 1：敌方（鸭吉吉）用热身运动 → 自己获得连击数+3
        engine.execute_pre_action(&mut state);
        let first_enemy_action = if enemy_uses_warmup { use_skill(0) } else { use_skill(1) };
        engine.execute_turn(&mut state, use_skill(0), first_enemy_action);
        let stacks = state.sides[1]
            .current_pet()
            .trait_buffs
            .get("hitCount")
            .copied()
            .unwrap_or(0);
        assert_eq!(
            stacks,
            if enemy_uses_warmup { 3 } else { 0 },
            "前置：热身运动必须真写入连击数 3 层（否则本用例退化成无效对照）；trait_buffs={:?}",
            state.sides[1].current_pet().trait_buffs
        );

        // 回合 2：我方（画间沉铁兽）震击 → 量敌方掉血
        engine.execute_pre_action(&mut state);
        let hp0 = state.sides[1].current_pet().current_hp;
        engine.execute_turn(&mut state, use_skill(0), use_skill(1));
        hp0 - state.sides[1].current_pet().current_hp
    };

    let with_warmup = damage_after_round1(true);
    let without = damage_after_round1(false);
    assert!(
        with_warmup > without,
        "热身运动给的 3 层连击应让变形活画 +30% 威力：有热身 {with_warmup} vs 无热身 {without}"
    );
}

/// 2026-11-22 用户实机 combo（ADR-381）：
/// 阿布入场前己方用 3 次 3 耗技能 → 心愿把等级抬到 66 → 进化之力首领化 →
/// 守护「每提升1级 +5% 物攻」必须吃这 6 级。
///
/// 旧实现只在 `EffectContext::add_level` 里累计「守护_升级数」，而心愿入场
/// 直接写 `level_override`（那时特性还是心愿）⇒ 计数恒 0，首领化后物攻不加。
#[test]
fn abu_wish_entry_levels_feed_guardian_attack_after_leader_transform() {
    use battle_core::abilities::traits::sheng_long_de_xin_yuan_trait::ShengLongDeXinYuanTrait;

    let mut state = build(
        Some("圣龙的心愿"),
        vec![skill("撞击", 40, 2, "normal", "physical")],
        100,
    );
    {
        let pet = &mut state.sides[0].pets[0];
        pet.spec.level = 60;
        pet.spec.has_leader_form = true;
        pet.spec.leader_trait_name = Some("圣龙的守护".to_string());
    }
    state.cost3_skill_use_count[0] = 3;
    ShengLongDeXinYuanTrait::apply_entry_level_gain(&mut state, 0, 0);
    assert_eq!(
        state.sides[0].current_pet().battle_level(),
        66,
        "60 + 2×3"
    );
    assert!(
        state.sides[0].current_pet_mut().transform_to_leader(),
        "阿布应可首领化"
    );
    assert_eq!(
        state.sides[0].current_pet().spec.trait_name.as_deref(),
        Some("圣龙的守护")
    );

    let engine = engine();
    let stats66 = state.sides[0]
        .current_pet()
        .stats_at_battle_level()
        .expect("66 级应能按官方公式重算六维");
    let attack = my_attack(&engine, &state);
    assert_eq!(
        attack,
        (stats66.attack as f64 * 1.30).round() as i32,
        "66 级面板 × (1 + 6×5%)；旧实现会少这 30%"
    );
}

