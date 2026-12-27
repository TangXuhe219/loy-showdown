//! 防御 / 应对类技能效果回归（官方文本口径，2026-09-21）
//!
//! 背景
//! ----
//! `defense_skill_effects.rs` 曾把**所有**减伤写死 0.50、并给 status 类技能也赋减伤，
//! 且多数技能只有"占位效果"（如「放晴」被实现成自身魔防+5、「热身」被实现成物攻+3）。
//! 本文件按官方描述文本（种子库 `skills.description`）锁定修正后的可观察行为。
//!
//! 应对关系的引擎口径（`SkillPhaseResolver::can_counter`）
//! ----------------------------------------------------
//! - **防御技能 vs 攻击技能**：内置规则，无需数据标记（本文件多数用例走这条）；
//! - **状态技能 vs 防御技能 / 攻击技能 vs 状态技能**：需 `skills.counter_type` 显式标记
//!   （当前种子库该列全为 `none` ⇒ 这两类应对在实战中不触发，
//!   见 `docs/数据债台账.md` DBT-ENGINE-007；本文件用显式 counter_type 的 spec
//!   覆盖该分支的行为，保证效果实现本身可验证）。
//!
//! ✅ 符合 L1-003 / L1-018（数值真源 = 引擎 + 官方文本）/ L2-004

use battle_core::models::battle_pet_spec::PetStatsSpec;
use battle_core::{
    BattleAction, BattleEngine, BattlePetSpec, BattleSide, BattleSkillSpec, BattleState,
    BattleTeamSpec, PetBattleState,
};

fn engine() -> BattleEngine {
    BattleEngine::new(None, None, |_a, _b| 1.0)
}

fn skill(name: &str, power: i32, cost: i32, category: &str, counter_type: &str) -> BattleSkillSpec {
    BattleSkillSpec {
        id: name.to_string(),
        name: name.to_string(),
        power,
        r#type: "normal".to_string(),
        category: category.to_string(),
        energy_cost: cost,
        counter_type: counter_type.to_string(),
        ..Default::default()
    }
}

fn pet(
    id: &str,
    name: &str,
    trait_name: Option<&str>,
    types: &[&str],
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
        types: types.iter().map(|t| (*t).to_string()).collect(),
        level: 50,
        trait_name: trait_name.map(|s| s.to_string()),
        skills,
        stats,
        base_stats: stats,
        ..Default::default()
    };
    let state = PetBattleState::new(spec.clone(), 1, 600, 10, 10);
    (spec, state)
}

/// 我方用 [my_defense_skill]（防御/状态类），敌方用普通攻击技能。
fn battle_with_defense(my_skill: BattleSkillSpec) -> BattleState {
    let (my_spec, my_state) = pet(
        "p1_0",
        "我方",
        None,
        &["ice"],
        vec![my_skill, skill("撞击", 40, 1, "physical", "none")],
    );
    let (en_spec, en_state) = pet(
        "p2_0",
        "敌方",
        None,
        &["normal"],
        vec![skill("敌撞", 40, 1, "physical", "none")],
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

/// ADR-373：取「应对成功方事件」下发的被应对技能类别。
///
/// 客户端据此编排「被应对动作先出 → 30% 应对动作插入」；即使被应对技能被
/// 打断（不产生自己的事件），该字段仍能提供动作类别。
fn countered_category_of_counter_event(state: &BattleState) -> Option<String> {
    use battle_core::models::battle_event::BattleEvent;
    state.events.iter().find_map(|e| match e {
        BattleEvent::Damage {
            is_counter_success,
            countered_skill_category,
            ..
        }
        | BattleEvent::SkillUsed {
            is_counter_success,
            countered_skill_category,
            ..
        } if *is_counter_success => countered_skill_category.clone(),
        _ => None,
    })
}

fn enemy_status_stacks(state: &BattleState, status: battle_core::models::status_effect::StatusType) -> i32 {
    state.sides[1]
        .current_pet()
        .status_effects
        .iter()
        .find(|s| s.r#type == status)
        .map(|s| s.stacks)
        .unwrap_or(0)
}

fn my_multiplier(state: &BattleState) -> Option<f64> {
    state.sides[0]
        .current_pet()
        .incoming_damage_multiplier_this_turn
}

use battle_core::models::status_effect::StatusType;

/// 冰墙（防御 vs 攻击内置应对）：减伤80%；应对成功 → 敌方 2 层冻结。
///
/// 断言走**受击伤害对比**：受击倍率为"本回合"字段，回合末会被清理，
/// 故以「用防御技能 vs 用普通攻击技能」两种打法下我方掉血之比衡量减伤。
#[test]
fn counter_attack_defense_reduces_and_applies_counter_effect() {
    let engine = engine();
    let hp_loss = |defense_skill: Option<BattleSkillSpec>| -> i32 {
        let mut my_skills = Vec::new();
        if let Some(s) = defense_skill {
            my_skills.push(s);
        }
        my_skills.push(skill("撞击", 40, 1, "physical", "none"));
        let (my_spec, my_state) = pet("p1_0", "我方", None, &["ice"], my_skills);
        let (en_spec, en_state) = pet(
            "p2_0",
            "敌方",
            None,
            &["normal"],
            vec![skill("敌撞", 100, 1, "physical", "none")],
        );
        let side0 = BattleSide::new(
            BattleTeamSpec { player_id: "p1".into(), player_name: "p1".into(), pets: vec![my_spec], ..Default::default() },
            vec![my_state],
        );
        let side1 = BattleSide::new(
            BattleTeamSpec { player_id: "p2".into(), player_name: "p2".into(), pets: vec![en_spec], ..Default::default() },
            vec![en_state],
        );
        let mut state = BattleState::new(vec![side0, side1]);
        engine.execute_pre_action(&mut state);
        let hp0 = state.sides[0].current_pet().current_hp;
        engine.execute_turn(&mut state, use_skill(0), use_skill(0));
        hp0 - state.sides[0].current_pet().current_hp
    };

    // 防御技能路径（冰墙：减伤80%，应对成功 → 敌方冻结）
    let mut with_defense = battle_with_defense(skill("冰墙", 0, 1, "defense", "none"));
    // 注意：battle_with_defense 的敌方威力为 40，而上面的 hp_loss() 走威力 100 的独立构造；
    // 减伤比例断言以 hp_loss(Some(冰墙)) 的同源对照为准，本段只验应对分支效果。
    engine.execute_pre_action(&mut with_defense);
    engine.execute_turn(&mut with_defense, use_skill(0), use_skill(0));
    assert!(
        with_defense.log.iter().any(|l| l.contains("应对成功")),
        "防御技能应对攻击应判定成功；日志：{:#?}",
        with_defense.log
    );
    assert_eq!(
        enemy_status_stacks(&with_defense, StatusType::Freeze),
        2,
        "官方文本「应对攻击：敌方获得2层冻结」"
    );
    assert_eq!(
        countered_category_of_counter_event(&with_defense).as_deref(),
        Some("physical"),
        "ADR-373：防御应对攻击应下发被应对技能类别（physical）"
    );

    // 同一敌方（威力 100）下的满伤对照 + 冰墙减伤对照
    let full_loss = hp_loss(None);
    let with_defense_loss = hp_loss(Some(skill("冰墙", 0, 1, "defense", "none")));
    let expected = (full_loss as f64 * 0.2).round() as i32;
    assert!(
        (with_defense_loss - expected).abs() <= 2,
        "官方文本「减伤80%」→ 受击应约为原伤害的 20%（实际 {with_defense_loss} vs 期望≈{expected}，满伤 {full_loss}）"
    );
}

/// 火焰护盾同型对照：减伤70%、应对外加 6 层灼烧（验证逐技能数值不再一律 0.5）。
#[test]
fn fire_shield_reduction_and_burn_counter() {
    let engine = engine();
    let mut state = battle_with_defense(skill("火焰护盾", 0, 1, "defense", "none"));
    engine.execute_pre_action(&mut state);
    let hp0 = state.sides[0].current_pet().current_hp;
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));
    let reduced_loss = hp0 - state.sides[0].current_pet().current_hp;

    // 对照：同样的敌方伤害下，不做减伤时的掉血
    let mut control = battle_with_defense(skill("撞击", 40, 1, "physical", "none"));
    engine.execute_pre_action(&mut control);
    let hp0c = control.sides[0].current_pet().current_hp;
    engine.execute_turn(&mut control, use_skill(0), use_skill(0));
    let full_loss = hp0c - control.sides[0].current_pet().current_hp;

    let expected = (full_loss as f64 * 0.3).round() as i32;
    assert!(
        (reduced_loss - expected).abs() <= 2,
        "官方文本「减伤70%」→ 受击应约为原伤害的 30%（实际 {reduced_loss} vs 期望≈{expected}，满伤 {full_loss}）"
    );
    // 应对成功写入 6 层灼烧；回合末灼烧按半数衰减 ⇒ 回合结束后剩 3 层
    assert_eq!(
        enemy_status_stacks(&state, StatusType::Burn),
        3,
        "官方文本「应对攻击：敌方获得6层灼烧」（回合末灼烧衰减半数 → 3）"
    );
}

#[test]
fn listening_bridge_tracks_one_hit_before_reduction() {
    let run = |name: &str, multiplier, hits, attack_type: &str| {
        let engine = engine();
        let mut state = battle_with_defense(skill(name, 0, 1, "defense", "none"));
        let attacker = state.sides[1].current_pet_mut();
        attacker.next_attack_power_multiplier = multiplier;
        attacker.spec.skills[0].max_hits = Some(hits);
        attacker.spec.skills[0].r#type = attack_type.into();
        engine.execute_pre_action(&mut state);
        let hp = state.sides[1].current_pet().current_hp;
        engine.execute_turn(&mut state, use_skill(0), use_skill(0));
        (hp - state.sides[1].current_pet().current_hp, state.sides[0].current_pet().current_hp)
    };
    let (base, remaining) = run("听桥", None, 1, "normal");
    let (boosted, after_boost) = run("听桥", Some(2.0), 1, "normal");
    assert!(base > 0 && (boosted - base * 2).abs() <= 1, "{base} -> {boosted}");
    assert!(after_boost < remaining, "预览不能消耗下次攻击倍率");
    assert_eq!(run("听桥", None, 2, "normal").0, base);
    assert!(run("听桥", None, 1, "fire").0 < base);
    assert_eq!(run("硬门", Some(2.0), 1, "normal").0, run("硬门", None, 1, "normal").0);
}

/// 硬门（防御 vs 攻击）：无减伤（数据列 0.0），应对成功必须**打断**被应对技能。
#[test]
fn hard_gate_interrupts_on_counter() {
    let engine = engine();
    let mut state = battle_with_defense(skill("硬门", 0, 2, "defense", "none"));
    engine.execute_pre_action(&mut state);
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));

    assert_eq!(my_multiplier(&state), None, "硬门数据列减伤 0.0，不写受击倍率");
    assert!(
        state.log.iter().any(|l| l.contains("打断")),
        "官方文本「应对攻击：打断被应对技能」；日志：{:#?}",
        state.log
    );
}

/// 剧毒（状态 vs 防御，需显式 `counter_type = counter_defense`）：
/// 基础 3 层中毒；应对成功改为 8 层（基础 3 + 应对追加 5）。
#[test]
fn poison_status_counter_upgrades_to_eight_stacks() {
    let engine = engine();
    let (my_spec, my_state) = pet(
        "p1_0",
        "我方",
        None,
        &["poison"],
        vec![skill("剧毒", 0, 1, "status", "counter_defense")],
    );
    let (en_spec, en_state) = pet(
        "p2_0",
        "敌方",
        None,
        &["normal"],
        vec![skill("防御", 0, 1, "defense", "none")],
    );
    let side0 = BattleSide::new(
        BattleTeamSpec { player_id: "p1".into(), player_name: "p1".into(), pets: vec![my_spec], ..Default::default() },
        vec![my_state],
    );
    let side1 = BattleSide::new(
        BattleTeamSpec { player_id: "p2".into(), player_name: "p2".into(), pets: vec![en_spec], ..Default::default() },
        vec![en_state],
    );
    let mut state = BattleState::new(vec![side0, side1]);
    engine.execute_pre_action(&mut state);
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));

    assert_eq!(
        enemy_status_stacks(&state, StatusType::Poison),
        8,
        "官方文本「敌方获得3层中毒，应对防御：改为获得8层」"
    );
    assert_eq!(
        countered_category_of_counter_event(&state).as_deref(),
        Some("defense"),
        "ADR-373：状态应对防御应下发被应对技能类别（defense）"
    );
}

/// 放晴（状态技能）：光系技能威力永久+50%；应对防御追加至 +100%。
///
/// 断言走伤害路径（同一技能、同一对手，仅系别不同对比最终威力）：
/// 光系技能应吃到 +50% 威力乘区，非光系技能不吃。
#[test]
fn sunny_weather_buffs_light_skill_power_percent() {
    let engine = engine();
    let light_attack = skill("光弹", 50, 1, "physical", "none");
    let mut light_attack = light_attack;
    light_attack.r#type = "light".to_string();
    let normal_attack = skill("撞击", 50, 1, "physical", "none");

    let run = |use_sunny: bool| -> (i32, i32) {
        let (my_spec, my_state) = pet(
            "p1_0",
            "我方",
            None,
            &["light"],
            vec![
                skill("放晴", 0, 1, "status", "none"),
                light_attack.clone(),
                normal_attack.clone(),
            ],
        );
        let (en_spec, en_state) = pet("p2_0", "靶子", None, &["normal"], vec![skill("敌撞", 30, 2, "physical", "none")]);
        let side0 = BattleSide::new(
            BattleTeamSpec { player_id: "p1".into(), player_name: "p1".into(), pets: vec![my_spec], ..Default::default() },
            vec![my_state],
        );
        let side1 = BattleSide::new(
            BattleTeamSpec { player_id: "p2".into(), player_name: "p2".into(), pets: vec![en_spec], ..Default::default() },
            vec![en_state],
        );
        let mut state = BattleState::new(vec![side0, side1]);
        engine.execute_pre_action(&mut state);
        if use_sunny {
            // 先放晴，再打光系技能与非光系技能各一次
            engine.execute_turn(&mut state, use_skill(0), use_skill(0));
        }
        let hp0 = state.sides[1].current_pet().current_hp;
        engine.execute_turn(&mut state, use_skill(1), use_skill(0));
        let light_dmg = hp0 - state.sides[1].current_pet().current_hp;
        let hp1 = state.sides[1].current_pet().current_hp;
        engine.execute_turn(&mut state, use_skill(2), use_skill(0));
        let normal_dmg = hp1 - state.sides[1].current_pet().current_hp;
        (light_dmg, normal_dmg)
    };

    let (light_with, normal_with) = run(true);
    assert!(
        light_with > normal_with,
        "放晴后光系技能应吃到威力+50%（光系 {light_with} vs 非光系 {normal_with}）"
    );
}

/// 泥浆铠甲（状态技能）：基础 物攻+物防+60%（各 6 层）；应对防御 → 自身增益翻倍。
#[test]
fn mud_armor_doubles_own_buffs_on_counter() {
    let engine = engine();
    let (my_spec, my_state) = pet(
        "p1_0",
        "我方",
        None,
        &["ground"],
        vec![skill("泥浆铠甲", 0, 1, "status", "counter_defense")],
    );
    let (en_spec, en_state) = pet(
        "p2_0",
        "敌方",
        None,
        &["normal"],
        vec![skill("防御", 0, 1, "defense", "none")],
    );
    let side0 = BattleSide::new(
        BattleTeamSpec { player_id: "p1".into(), player_name: "p1".into(), pets: vec![my_spec], ..Default::default() },
        vec![my_state],
    );
    let side1 = BattleSide::new(
        BattleTeamSpec { player_id: "p2".into(), player_name: "p2".into(), pets: vec![en_spec], ..Default::default() },
        vec![en_state],
    );
    let mut state = BattleState::new(vec![side0, side1]);
    engine.execute_pre_action(&mut state);
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));

    let pet_state = state.sides[0].current_pet();
    let stacks = |t: battle_core::models::buff::BuffType| -> i32 {
        pet_state
            .buffs
            .iter()
            .filter(|(k, _)| matches!(k, battle_core::models::buff::BuffKey::Typed { buff_type, .. } if *buff_type == t))
            .map(|(_, e)| e.stacks)
            .sum()
    };
    // 应对成功：基础 6 层 → 翻倍 12 层
    assert_eq!(
        stacks(battle_core::models::buff::BuffType::Attack),
        12,
        "官方文本「物攻和物防+60%，应对防御：额外使自己的增益翻倍」→ 物攻 12 层"
    );
    assert_eq!(stacks(battle_core::models::buff::BuffType::Defense), 12, "物防同为 12 层");
}

/// 重金属粉尘：携带的攻击技能获得「命中附加中毒」（基础 3 / 应对 6），
/// 攻击命中后由技能阶段消费写入敌方异常。
#[test]
fn heavy_metal_dust_grants_poison_on_hit() {
    let engine = engine();
    let (my_spec, my_state) = pet(
        "p1_0",
        "我方",
        None,
        &["poison"],
        vec![
            skill("重金属粉尘", 0, 1, "status", "none"),
            skill("撞击", 50, 1, "physical", "none"),
        ],
    );
    let (en_spec, en_state) = pet("p2_0", "靶子", None, &["normal"], vec![skill("敌撞", 30, 2, "physical", "none")]);
    let side0 = BattleSide::new(
        BattleTeamSpec { player_id: "p1".into(), player_name: "p1".into(), pets: vec![my_spec], ..Default::default() },
        vec![my_state],
    );
    let side1 = BattleSide::new(
        BattleTeamSpec { player_id: "p2".into(), player_name: "p2".into(), pets: vec![en_spec], ..Default::default() },
        vec![en_state],
    );
    let mut state = BattleState::new(vec![side0, side1]);
    engine.execute_pre_action(&mut state);

    // 先施加「命中附加中毒3」
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));
    // 再用攻击技能命中
    engine.execute_turn(&mut state, use_skill(1), use_skill(0));

    assert_eq!(
        enemy_status_stacks(&state, StatusType::Poison),
        3,
        "官方文本「携带的攻击技能获得附加中毒3」"
    );
}

/// 崩拳（攻击 vs 状态，需 `counter_type = counter_status`）：
/// 官方文本「应对状态：自己获得物攻+100%」→ 应对成功时 +10 层物攻。
///
/// 该关系此前因种子库 `skills.counter_type` 全为 `none` 而**永不触发**；
/// 2026-09-21 数据侧按描述标记派生（见 DBT-ENGINE-007）后生效。
#[test]
fn beng_quan_counters_status_and_gains_attack() {
    let engine = engine();
    let (my_spec, my_state) = pet(
        "p1_0",
        "我方",
        None,
        &["fighting"],
        vec![skill("崩拳", 65, 1, "physical", "counter_status")],
    );
    let (en_spec, en_state) = pet(
        "p2_0",
        "敌方",
        None,
        &["normal"],
        vec![skill("聚气", 0, 0, "status", "none")],
    );
    let side0 = BattleSide::new(
        BattleTeamSpec { player_id: "p1".into(), player_name: "p1".into(), pets: vec![my_spec], ..Default::default() },
        vec![my_state],
    );
    let side1 = BattleSide::new(
        BattleTeamSpec { player_id: "p2".into(), player_name: "p2".into(), pets: vec![en_spec], ..Default::default() },
        vec![en_state],
    );
    let mut state = BattleState::new(vec![side0, side1]);
    engine.execute_pre_action(&mut state);
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));

    assert!(
        state.log.iter().any(|l| l.contains("应对成功")),
        "攻击技能应能应对状态技能（counter_status）；日志：{:#?}",
        state.log
    );
    assert_eq!(
        countered_category_of_counter_event(&state).as_deref(),
        Some("status"),
        "ADR-373：攻击应对状态应下发被应对技能类别（status）"
    );
    let stacks: i32 = state.sides[0]
        .current_pet()
        .buffs
        .iter()
        .filter(|(k, _)| {
            matches!(k, battle_core::models::buff::BuffKey::Typed { buff_type, .. }
                if *buff_type == battle_core::models::buff::BuffType::Attack)
        })
        .map(|(_, e)| e.stacks)
        .sum();
    assert_eq!(stacks, 10, "官方文本「应对状态：自己获得物攻+100%」= 10 层");
}

/// 电磁偏转（防御 vs 攻击）：应对成功后写入「下回合所选技能使用次数+1」，
/// 该额度在下一次技能行动兑现（同技能额外释放一次，不扣能量）。
///
/// 覆盖引擎新增的额外释放消费端（`pendingSkillUsageBonusNextTurn` /
/// `SkillEffect::get_extra_use_count`）——该计数此前**只写不读**。
#[test]
fn extra_skill_use_bonus_is_consumed_next_action() {
    let engine = engine();
    let mut state = battle_with_defense(skill("电磁偏转", 0, 1, "defense", "none"));
    engine.execute_pre_action(&mut state);

    // 第 1 回合：防御技能应对敌方攻击 → 写入使用次数 +1
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));
    assert_eq!(
        state.sides[0].current_pet().pending_skill_usage_bonus_next_turn,
        1,
        "应对成功应写入「下回合所选技能使用次数+1」"
    );

    // 第 2 回合：改用攻击技能 → 应额外释放一次（伤害约为单次的 2 倍）
    let hp_before = state.sides[1].current_pet().current_hp;
    engine.execute_turn(&mut state, use_skill(1), use_skill(0));
    let doubled = hp_before - state.sides[1].current_pet().current_hp;

    assert!(
        state.log.iter().any(|l| l.contains("[额外释放]")),
        "应输出额外释放日志；日志：{:#?}",
        state.log
    );
    assert_eq!(
        state.sides[0].current_pet().pending_skill_usage_bonus_next_turn,
        0,
        "额度为一次性：用掉后清零"
    );

    // 对照：无额度时同样的攻击技能只结算一次
    let mut control = battle_with_defense(skill("撞击", 40, 1, "physical", "none"));
    engine.execute_pre_action(&mut control);
    let hp0 = control.sides[1].current_pet().current_hp;
    engine.execute_turn(&mut control, use_skill(0), use_skill(0));
    let single = hp0 - control.sides[1].current_pet().current_hp;

    assert!(
        doubled >= single * 2 - 2,
        "额外释放应造成约两倍伤害（实际 {doubled} vs 单次 {single}）"
    );
}

/// 瞬间零度（状态技能）：基础分支写入「敌方本回合选中技能能耗+3」，
/// 应对防御分支改为「敌方全技能能耗+3」。
#[test]
fn instant_zero_writes_enemy_cost_channels() {
    let engine = engine();
    let mut state = battle_with_defense(skill("瞬间零度", 0, 1, "status", "none"));
    engine.execute_pre_action(&mut state);
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));
    assert_eq!(
        state.sides[1].current_pet().trait_buffs.get("selectedSkillCostIncrease").copied(),
        Some(3),
        "官方文本「本回合敌方使用的技能能耗+3」→ selectedSkillCostIncrease 3"
    );

    let (my_spec, my_state) = pet(
        "p1_0",
        "我方",
        None,
        &["ice"],
        vec![skill("瞬间零度", 0, 1, "status", "counter_defense")],
    );
    let (en_spec, en_state) = pet("p2_0", "敌方", None, &["normal"], vec![skill("防御", 0, 1, "defense", "none")]);
    let side0 = BattleSide::new(
        BattleTeamSpec { player_id: "p1".into(), player_name: "p1".into(), pets: vec![my_spec], ..Default::default() },
        vec![my_state],
    );
    let side1 = BattleSide::new(
        BattleTeamSpec { player_id: "p2".into(), player_name: "p2".into(), pets: vec![en_spec], ..Default::default() },
        vec![en_state],
    );
    let mut countered = BattleState::new(vec![side0, side1]);
    engine.execute_pre_action(&mut countered);
    engine.execute_turn(&mut countered, use_skill(0), use_skill(0));
    assert_eq!(
        countered.sides[1].current_pet().trait_buffs.get("costIncrease").copied(),
        Some(3),
        "官方文本「应对防御：改为全技能能耗+3」→ costIncrease 3"
    );
}

/// 恶意逃离（状态技能）：基础脱离；应对防御额外给敌方**攻击技能**能耗+4
/// （`attackCostIncrease` 通道，仅攻击技能命中时计入）。
#[test]
fn malicious_escape_writes_attack_cost_increase_on_counter() {
    let engine = engine();
    let (my_spec, my_state) = pet(
        "p1_0",
        "我方",
        None,
        &["dark"],
        vec![skill("恶意逃离", 0, 1, "status", "counter_defense")],
    );
    // 带替补：脱离需有可换上的精灵才会兑现（引擎按脱离流程选替补）
    let (bench_spec, bench_state) = pet(
        "p1_1",
        "替补",
        None,
        &["dark"],
        vec![skill("撞击", 40, 1, "physical", "none")],
    );
    let (en_spec, en_state) = pet("p2_0", "敌方", None, &["normal"], vec![skill("防御", 0, 1, "defense", "none")]);
    let side0 = BattleSide::new(
        BattleTeamSpec { player_id: "p1".into(), player_name: "p1".into(), pets: vec![my_spec, bench_spec], ..Default::default() },
        vec![my_state, bench_state],
    );
    let side1 = BattleSide::new(
        BattleTeamSpec { player_id: "p2".into(), player_name: "p2".into(), pets: vec![en_spec], ..Default::default() },
        vec![en_state],
    );
    let mut state = BattleState::new(vec![side0, side1]);
    engine.execute_pre_action(&mut state);
    let idx_before = state.sides[0].current_idx;
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));

    // 基础分支「脱离」：回合末按脱离流程换上替补（标记已被消费 → 断言实际换人）
    assert_ne!(
        state.sides[0].current_idx, idx_before,
        "基础分支应脱离换人；日志：{:#?}",
        state.log
    );
    assert_eq!(
        state.sides[1].current_pet().trait_buffs.get("attackCostIncrease").copied(),
        Some(4),
        "官方文本「应对防御：额外使敌方攻击技能能耗+4」→ attackCostIncrease 4"
    );
}

/// 龙血（防御技能）：**可在蓄力状态下使用**（技能级例外）——蓄力中改选龙血
/// 不应被引擎锁定为已蓄力技能，且蓄力状态随之清空。
#[test]
fn dragon_blood_is_usable_while_charging() {
    let engine = engine();
    let mut charge_skill = skill("升龙咆哮", 100, 3, "physical", "none");
    charge_skill.is_charge_skill = true;
    let (my_spec, my_state) = pet(
        "p1_0",
        "我方",
        None,
        &["fire"],
        vec![charge_skill, skill("龙血", 0, 1, "defense", "none")],
    );
    let (en_spec, en_state) = pet(
        "p2_0",
        "敌方",
        None,
        &["normal"],
        vec![skill("敌撞", 30, 1, "physical", "none")],
    );
    let side0 = BattleSide::new(
        BattleTeamSpec { player_id: "p1".into(), player_name: "p1".into(), pets: vec![my_spec], ..Default::default() },
        vec![my_state],
    );
    let side1 = BattleSide::new(
        BattleTeamSpec { player_id: "p2".into(), player_name: "p2".into(), pets: vec![en_spec], ..Default::default() },
        vec![en_state],
    );
    let mut state = BattleState::new(vec![side0, side1]);
    engine.execute_pre_action(&mut state);

    engine.execute_turn(&mut state, use_skill(0), use_skill(0));
    assert_eq!(
        state.sides[0].current_pet().charging_skill_index,
        Some(0),
        "首回合应进入蓄力"
    );

    engine.execute_turn(&mut state, use_skill(1), use_skill(0));
    assert!(
        !state.log.iter().any(|l| l.contains("技能锁定为升龙咆哮")),
        "龙血可在蓄力状态下使用，不应被锁定；日志：{:#?}",
        state.log
    );
    assert!(
        state.log.iter().any(|l| l.contains("在蓄力状态下使用 龙血")),
        "应记录「蓄力状态下使用龙血」；日志：{:#?}",
        state.log
    );
    assert_eq!(
        state.sides[0].current_pet().charging_skill_index,
        None,
        "使用龙血后蓄力状态清空"
    );
}

/// 硬门（防御 vs 攻击）：无减伤，应对成功后打断 + 对敌方造成 90 威力物伤。
///
/// 覆盖引擎新增的「受击后反击伤害」消费端（`counter_damage_on_hit`）——
/// 此前防御技能无法发起反击伤害（参考端 `_dealCounterDamage` 无 Rust 对应通道）。
#[test]
fn hard_gate_deals_counter_damage_on_counter() {
    let engine = engine();
    let mut state = battle_with_defense(skill("硬门", 0, 1, "defense", "none"));
    engine.execute_pre_action(&mut state);

    let enemy_hp_before = state.sides[1].current_pet().current_hp;
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));
    let dealt = enemy_hp_before - state.sides[1].current_pet().current_hp;

    assert!(
        state.log.iter().any(|l| l.contains("[应对反击]")),
        "应输出应对反击日志；日志：{:#?}",
        state.log
    );
    assert!(dealt > 0, "官方文本「并造成90威力物伤」→ 敌方应掉血（实际 {dealt}）");
}

/// 无畏之心（防御 vs 攻击）：减伤 100% ⇒ 本回合不受伤，且被减免的伤害转为回复。
#[test]
fn fearless_heart_converts_reduced_damage_to_heal() {
    let engine = engine();
    let mut state = battle_with_defense(skill("无畏之心", 0, 1, "defense", "none"));
    engine.execute_pre_action(&mut state);
    // 先自伤，制造可回复空间（满血时回复会被截断，看不出转回复）
    state.sides[0].current_pet_mut().current_hp = 300;

    let hp_before = state.sides[0].current_pet().current_hp;
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));
    let hp_after = state.sides[0].current_pet().current_hp;

    assert!(
        hp_after > hp_before,
        "官方文本「减免的伤害变为回复自己生命」→ 应回血（{hp_before} → {hp_after}）"
    );
    assert!(
        state
            .log
            .iter()
            .any(|l| l.contains("[无畏之心] 减免伤害转为回复")),
        "应输出转回复日志；日志：{:#?}",
        state.log
    );
}

// ──────────────────────────────────────────────────────────────────────
// 透镜实验 · 暗分支（DBT-ENGINE-016 收敛,2026-09-25）
//
// 官方文本：「造成物伤,选择:敌方携带光系技能时威力+50 或 应对状态时
// 被应对的技能变为透射。」——「变为透射」= 把敌方被应对的技能**整场替换**
// 为「透射」技能（光系物攻、能耗 1）。
//
// 用户口径（2026-09-25）：「不要直接替换技能槽,而是直接替换对应的技能——
// 因为游戏里有传动的机制,技能位置会变动」⇒ 替换必须**身份键**（随技能本身走）。
// ──────────────────────────────────────────────────────────────────────

use battle_core::abilities::skill_effects::TouJingShiYanSkillEffect;
use battle_core::abilities::SkillEffect;
use battle_core::engine::EngineContext;
use battle_core::models::damage_result::DamageResult;
use battle_core::models::skill_choice::SkillChoice;

/// 构造:我方携带「透镜实验」,敌方携带 [静电(状态), 撞击];全局池注入「透射」,
/// 并预填应对检测结果（被应对技能 = 敌方「静电」）。
fn lens_battle() -> BattleState {
    let lens = skill("透镜实验", 45, 3, "physical", "counter_status");
    let jingdian = skill("静电", 0, 3, "status", "none");
    let (my_spec, my_state) = pet("p1_0", "我方", None, &["normal"], vec![lens]);
    let (en_spec, en_state) = pet(
        "p2_0",
        "敌方",
        None,
        &["normal"],
        vec![jingdian.clone(), skill("撞击", 40, 2, "physical", "none")],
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
    state.global_skill_pool.insert(
        "透射".to_string(),
        BattleSkillSpec {
            name: "透射".to_string(),
            r#type: "light".to_string(),
            category: "physical".to_string(),
            energy_cost: 1,
            power: 60,
            ..Default::default()
        },
    );
    state.phase_context.countered_skill_specs.insert(0, jingdian);
    state
}

#[test]
fn lens_dark_replaces_countered_skill_with_toushe_identity_keyed() {
    let lens = skill("透镜实验", 45, 3, "physical", "counter_status");
    let mut state = lens_battle();
    let log_before = state.log.len();
    {
        let mut ctx = EngineContext::new(&mut state, 0, 1);
        TouJingShiYanSkillEffect.apply_on_counter_success_with_choice(
            &mut ctx,
            0,
            1,
            &lens,
            &DamageResult::new(100, 80, 80, 1.0, 1, 100),
            SkillChoice::Dark,
        );
    }
    assert!(state.log.len() > log_before, "替换应留日志");
    let enemy = state.sides[1].current_pet();
    assert_eq!(
        enemy
            .permanent_skill_name_replacements
            .get("静电")
            .map(|s| s.name.as_str()),
        Some("透射"),
        "被应对技能应被整场替换为「透射」"
    );

    // ①运行时消费：槽位0（静电所在）显示「透射」,其它槽不受影响
    let rs = state.sides[1].current_pet().runtime_skills();
    assert_eq!(rs[0].name, "透射");
    assert_eq!(rs[1].name, "撞击");

    // ②身份键（核心断言）：模拟传动移位——交换「静电」与「撞击」的位置
    // （走过山车同款 carried_skills_override 通道）：
    // 替换必须**跟随技能本身**移到新位置,而不是钉死在旧槽位。
    let jingdian = skill("静电", 0, 3, "status", "none");
    let zhuang = skill("撞击", 40, 2, "physical", "none");
    state.sides[1].current_pet_mut().carried_skills_override = Some(vec![zhuang, jingdian]);
    let rs = state.sides[1].current_pet().runtime_skills();
    assert_eq!(rs[0].name, "撞击", "未替换技能不应被波及");
    assert_eq!(
        rs[1].name, "透射",
        "替换随技能身份移位（槽位键实现会漂移到其它技能上）"
    );
}

#[test]
fn lens_light_branch_does_not_replace() {
    let lens = skill("透镜实验", 45, 3, "physical", "counter_status");
    let mut state = lens_battle();
    {
        let mut ctx = EngineContext::new(&mut state, 0, 1);
        TouJingShiYanSkillEffect.apply_on_counter_success_with_choice(
            &mut ctx,
            0,
            1,
            &lens,
            &DamageResult::new(100, 80, 80, 1.0, 1, 100),
            SkillChoice::Light,
        );
    }
    assert!(
        state.sides[1]
            .current_pet()
            .permanent_skill_name_replacements
            .is_empty(),
        "明分支不得触发替换"
    );
    assert_eq!(state.sides[1].current_pet().runtime_skills()[0].name, "静电");
}

// ──────────────────────────────────────────────────────────────────────
// 隐藏条款（DBT-ENGINE-015 收敛,2026-09-25）
//
// 官方文本：「与敌方交换携带的技能。」用户口径：**全量交换场上双方技能
// （含「隐藏条款」自身）**,列表级通道（双方槽数可不等）,整场持续。
// ──────────────────────────────────────────────────────────────────────

use battle_core::abilities::skill_effects::YinCangTiaoKuanSkillEffect;

#[test]
fn hidden_clause_swaps_full_carried_lists_including_itself() {
    let clause = skill("隐藏条款", 0, 2, "status", "none");
    let my_attack = skill("我方撞", 40, 2, "physical", "none");
    let en_a = skill("敌方A", 40, 2, "physical", "none");
    let en_b = skill("敌方B", 40, 2, "physical", "none");
    let (my_spec, my_state) = pet(
        "p1_0",
        "我方",
        None,
        &["normal"],
        vec![clause.clone(), my_attack],
    );
    let (en_spec, en_state) = pet(
        "p2_0",
        "敌方",
        None,
        &["normal"],
        vec![en_a, en_b],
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

    {
        let mut ctx = EngineContext::new(&mut state, 0, 1);
        YinCangTiaoKuanSkillEffect.apply_status_effect(&mut ctx, 0, &clause);
    }

    let names = |st: &BattleState, side: usize| -> Vec<String> {
        st.sides[side]
            .current_pet()
            .carried_skills()
            .iter()
            .map(|s| s.name.clone())
            .collect()
    };
    // 我方 → 敌方原列表;敌方 → 我方原列表（**含「隐藏条款」自身**）
    assert_eq!(names(&state, 0), vec!["敌方A", "敌方B"]);
    assert_eq!(names(&state, 1), vec!["隐藏条款", "我方撞"]);
    // 列表级通道已落（覆写）
    assert!(state.sides[0].current_pet().carried_skills_override.is_some());
    assert!(state.sides[1].current_pet().carried_skills_override.is_some());
    assert!(state
        .log
        .iter()
        .any(|l| l.contains("[隐藏条款] 双方携带技能已按号位交换")));

    // 可逆性：再次交换 → 复原（覆盖感知读取当前列表）
    {
        let mut ctx = EngineContext::new(&mut state, 0, 1);
        YinCangTiaoKuanSkillEffect.apply_status_effect(&mut ctx, 0, &clause);
    }
    assert_eq!(names(&state, 0), vec!["隐藏条款", "我方撞"]);
    assert_eq!(names(&state, 1), vec!["敌方A", "敌方B"]);
}

/// 2026-11-07 号位口径修订（朋友实机）：隐藏条款**按当前号位**交换，
/// **位置锁定技能（锁芯/主轴）所在号位不参与交换**——双方在该位保留原技能。
#[test]
fn hidden_clause_keeps_position_locked_slots() {
    let clause = skill("隐藏条款", 0, 2, "status", "none");
    // 我方：[主轴(锁定), 我方A, 我方B]；敌方：[敌方X, 敌方Y, 敌方Z]
    let (my_spec, my_state) = pet(
        "p1_0",
        "我方",
        None,
        &["machine"],
        vec![
            skill("主轴", 40, 2, "physical", "none"),
            skill("我方A", 40, 2, "physical", "none"),
            skill("我方B", 40, 2, "physical", "none"),
        ],
    );
    let (en_spec, en_state) = pet(
        "p2_0",
        "敌方",
        None,
        &["machine"],
        vec![
            skill("敌方X", 40, 2, "physical", "none"),
            skill("敌方Y", 40, 2, "physical", "none"),
            skill("敌方Z", 40, 2, "physical", "none"),
        ],
    );
    let mut state = BattleState::new(
        vec![
            BattleSide::new(
                BattleTeamSpec {
                    player_id: "p1".into(),
                    player_name: "p1".into(),
                    pets: vec![my_spec],
                    ..Default::default()
                },
                vec![my_state],
            ),
            BattleSide::new(
                BattleTeamSpec {
                    player_id: "p2".into(),
                    player_name: "p2".into(),
                    pets: vec![en_spec],
                    ..Default::default()
                },
                vec![en_state],
            ),
        ],
    );
    {
        let mut ctx = EngineContext::new(&mut state, 0, 1);
        YinCangTiaoKuanSkillEffect.apply_status_effect(&mut ctx, 0, &clause);
    }
    let names = |st: &BattleState, side: usize| -> Vec<String> {
        st.sides[side]
            .current_pet()
            .carried_skills()
            .iter()
            .map(|s| s.name.clone())
            .collect()
    };
    // 0 号位：我方主轴锁定 ⇒ 我方保留主轴、**对方该号位变空**（敌方X 消失）；
    // 1/2 号位照常逐位交换（整份列表互换，敌方列表变短）。
    assert_eq!(names(&state, 0), vec!["主轴", "敌方Y", "敌方Z"]);
    assert_eq!(names(&state, 1), vec!["我方A", "我方B"]);

    // 敌方 0 号位换成锁芯后再次交换：双方 0 号位各自锁定 ⇒ 都保留；
    // 1 号位照常交换；我方多出的 2 号位整体移交对方（对方列表变长）。
    let lock_enemy = skill("锁芯", 40, 2, "magical", "none");
    state.sides[1].current_pet_mut().carried_skills_override = Some(vec![
        lock_enemy,
        skill("敌方Y2", 40, 2, "physical", "none"),
    ]);
    {
        let mut ctx = EngineContext::new(&mut state, 0, 1);
        YinCangTiaoKuanSkillEffect.apply_status_effect(&mut ctx, 0, &clause);
    }
    // 我方结果 = 敌方列表（2 槽）＋我方锁定前的原位：主轴 保留在 0 号位、1 号位收敌方Y2；
    // 敌方结果 = 我方列表：锁芯 保 0 号位、1 号位收敌方Y、2 号位收我方原 2 号位
    assert_eq!(names(&state, 0), vec!["主轴", "敌方Y2"]);
    assert_eq!(names(&state, 1), vec!["锁芯", "敌方Y", "敌方Z"]);
}

/// 实机玩法（2026-11-07 用户）：只带「隐藏条款」一个技能、其余槽位留空，
/// 交换后敌方只剩「隐藏条款」（其余技能全部失去）。
#[test]
fn hidden_clause_single_skill_empties_enemy_carried_list() {
    let clause = skill("隐藏条款", 0, 2, "status", "none");
    let (my_spec, my_state) = pet(
        "p1_0",
        "我方",
        None,
        &["dark"],
        vec![clause.clone()],
    );
    let (en_spec, en_state) = pet(
        "p2_0",
        "敌方",
        None,
        &["normal"],
        vec![
            skill("敌方X", 40, 2, "physical", "none"),
            skill("敌方Y", 40, 2, "physical", "none"),
            skill("敌方Z", 40, 2, "physical", "none"),
        ],
    );
    let mut state = BattleState::new(
        vec![
            BattleSide::new(
                BattleTeamSpec {
                    player_id: "p1".into(),
                    player_name: "p1".into(),
                    pets: vec![my_spec],
                    ..Default::default()
                },
                vec![my_state],
            ),
            BattleSide::new(
                BattleTeamSpec {
                    player_id: "p2".into(),
                    player_name: "p2".into(),
                    pets: vec![en_spec],
                    ..Default::default()
                },
                vec![en_state],
            ),
        ],
    );
    {
        let mut ctx = EngineContext::new(&mut state, 0, 1);
        YinCangTiaoKuanSkillEffect.apply_status_effect(&mut ctx, 0, &clause);
    }
    let names = |st: &BattleState, side: usize| -> Vec<String> {
        st.sides[side]
            .current_pet()
            .carried_skills()
            .iter()
            .map(|s| s.name.clone())
            .collect()
    };
    // 我方拿到敌方全部 3 个技能；敌方只剩「隐藏条款」
    assert_eq!(names(&state, 0), vec!["敌方X", "敌方Y", "敌方Z"]);
    assert_eq!(names(&state, 1), vec!["隐藏条款"]);
}

/// 接收方该号位是锁定技时，换过来的技能**丢弃**、不顺延（用户 2026-11-09 确认：现状即正确）。
///
/// 具体例：敌方只带「隐藏条款」（0 号位），我方 0 号位是「主轴」⇒ 隐藏条款换不过来，
/// 双方都拿不到（不是顺延到我方 1 号位）。
#[test]
fn hidden_clause_drops_incoming_skill_when_receiver_slot_is_locked() {
    let clause = skill("隐藏条款", 0, 2, "status", "none");
    // 我方：0 号位主轴（锁定）+ 两个普通技能
    let (my_spec, my_state) = pet(
        "p1_0",
        "我方",
        None,
        &["machine"],
        vec![
            skill("主轴", 40, 2, "physical", "none"),
            skill("我方A", 40, 2, "physical", "none"),
            skill("我方B", 40, 2, "physical", "none"),
        ],
    );
    // 敌方：只带隐藏条款
    let (en_spec, en_state) = pet("p2_0", "敌方", None, &["dark"], vec![clause.clone()]);
    let mut state = BattleState::new(
        vec![
            BattleSide::new(
                BattleTeamSpec {
                    player_id: "p1".into(),
                    player_name: "p1".into(),
                    pets: vec![my_spec],
                    ..Default::default()
                },
                vec![my_state],
            ),
            BattleSide::new(
                BattleTeamSpec {
                    player_id: "p2".into(),
                    player_name: "p2".into(),
                    pets: vec![en_spec],
                    ..Default::default()
                },
                vec![en_state],
            ),
        ],
    );
    // 敌方（side 1）使用隐藏条款
    {
        let mut ctx = EngineContext::new(&mut state, 1, 0);
        YinCangTiaoKuanSkillEffect.apply_status_effect(&mut ctx, 1, &clause);
    }
    let names = |st: &BattleState, side: usize| -> Vec<String> {
        st.sides[side]
            .current_pet()
            .carried_skills()
            .iter()
            .map(|s| s.name.clone())
            .collect()
    };
    // 我方：锁定号位保留主轴，非锁定技能已移交敌方 ⇒ 只剩主轴（没拿到隐藏条款）
    assert_eq!(names(&state, 0), vec!["主轴"]);
    // 敌方：拿到我方非锁定技能；隐藏条款因我方 0 号位锁定而**丢弃**（不得顺延）
    assert_eq!(names(&state, 1), vec!["我方A", "我方B"]);
    assert!(
        !names(&state, 1).iter().any(|n| n == "隐藏条款"),
        "锁定号位撞车时换来的技能必须丢弃，禁止顺延到其他号位"
    );
}

// ──────────────────────────────────────────────────────────────────────
// 镜像反射（DBT-ENGINE-006 残留项 c 收敛,2026-09-25）
//
// 官方文本：「减伤70%,应对攻击:本技能变为被应对的技能。」
// 用户口径（2026-09-25 更正）：**本局持续,仅应对成功时变**（当次即变,
// 非「下回合生效/持续一回合」——旧槽位挂起读法已废弃）。
// ──────────────────────────────────────────────────────────────────────

use battle_core::abilities::skill_effects::JingXiangFanSheSkillEffect;

/// 构造:我方携带 [镜像反射, 撞A];敌方携带 [敌方大招];预填被应对技能。
fn mirror_battle() -> BattleState {
    let mirror = skill("镜像反射", 0, 2, "defense", "counter_attack");
    let (my_spec, my_state) = pet(
        "p1_0",
        "我方",
        None,
        &["normal"],
        vec![mirror, skill("撞A", 40, 2, "physical", "none")],
    );
    let (en_spec, en_state) = pet(
        "p2_0",
        "敌方",
        None,
        &["normal"],
        vec![skill("敌方大招", 120, 4, "physical", "none")],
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
    state
        .phase_context
        .countered_skill_specs
        .insert(0, skill("敌方大招", 120, 4, "physical", "none"));
    state
}

#[test]
fn mirror_reflection_becomes_countered_skill_for_whole_battle() {
    let mirror = skill("镜像反射", 0, 2, "defense", "counter_attack");
    let mut state = mirror_battle();
    {
        let mut ctx = EngineContext::new(&mut state, 0, 1);
        JingXiangFanSheSkillEffect.apply_on_counter_success(
            &mut ctx,
            0,
            1,
            &mirror,
            &DamageResult::new(100, 80, 80, 1.0, 1, 100),
        );
    }
    // ①应对成功当次即变：本技能（镜像反射）→ 被应对技能;本局持续（身份键字段）
    let pet = state.sides[0].current_pet();
    assert_eq!(
        pet.permanent_skill_name_replacements
            .get("镜像反射")
            .map(|s| s.name.as_str()),
        Some("敌方大招"),
        "本技能应变为被应对的技能（本局）"
    );
    let rs = pet.runtime_skills();
    assert_eq!(rs[0].name, "敌方大招", "替换后按被应对技能结算");
    assert_eq!(rs[1].name, "撞A", "同宠其它技能不受影响");
    assert!(state
        .log
        .iter()
        .any(|l| l.contains("[镜像反射] 本技能变为被应对的技能")));

    // ②身份键：传动换位后替换跟随技能本身（不钉旧槽位）
    let mirror_again = skill("镜像反射", 0, 2, "defense", "counter_attack");
    let zhuang = skill("撞A", 40, 2, "physical", "none");
    state.sides[0].current_pet_mut().carried_skills_override =
        Some(vec![zhuang, mirror_again]);
    let rs = state.sides[0].current_pet().runtime_skills();
    assert_eq!(rs[0].name, "撞A", "未替换技能不应被波及");
    assert_eq!(rs[1].name, "敌方大招", "替换随技能身份移位");

    // ③阴性：无被应对技能时不变
    let mut state2 = mirror_battle();
    state2.phase_context.countered_skill_specs.clear();
    {
        let mut ctx = EngineContext::new(&mut state2, 0, 1);
        JingXiangFanSheSkillEffect.apply_on_counter_success(
            &mut ctx,
            0,
            1,
            &mirror,
            &DamageResult::new(100, 80, 80, 1.0, 1, 100),
        );
    }
    assert!(
        state2.sides[0]
            .current_pet()
            .permanent_skill_name_replacements
            .is_empty(),
        "无被应对技能时不应发生替换"
    );
}
