//! 「半接线」修复回归（DBT-ENGINE-008）：为原先**无引擎调用点**的钩子补上调用点后，
//! 锁定其可观察行为。
//!
//! 覆盖：
//! - `SkillEffect::get_counter_success_hit_count`（应对连击覆写：「散手」6 连击）
//! - `AbilityHooks::check_bench_switch_in_at_turn_end`（回合末场下替换：「星地善良」）
//! - `AbilityHooks::notify_opponent_switch_in`（敌方换入通知：场下观察型特性依赖；
//!   本文件以「换人时不 panic 且日志正常」作最低保证，具体特性行为由各特性测试覆盖）
//!
//! ✅ 符合 L1-003（业务下沉 Rust Core）、L1-018（规则真源 = 引擎 + 官方文本）、L2-004

use battle_core::models::battle_pet_spec::PetStatsSpec;
use battle_core::{
    BattleAction, BattleEngine, BattlePetSpec, BattleSide, BattleSkillSpec, BattleState,
    BattleTeamSpec, PetBattleState,
};

fn engine() -> BattleEngine {
    BattleEngine::new(None, None, |_a, _b| 1.0)
}

fn skill(name: &str, power: i32, cost: i32, category: &str, counter_type: &str, max_hits: i32) -> BattleSkillSpec {
    BattleSkillSpec {
        id: name.to_string(),
        name: name.to_string(),
        power,
        r#type: "normal".to_string(),
        category: category.to_string(),
        energy_cost: cost,
        counter_type: counter_type.to_string(),
        max_hits: if max_hits > 1 { Some(max_hits) } else { None },
        is_combo: max_hits > 1,
        ..Default::default()
    }
}

fn pet(
    id: &str,
    name: &str,
    trait_name: Option<&str>,
    skills: Vec<BattleSkillSpec>,
    energy: i32,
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
        trait_name: trait_name.map(|s| s.to_string()),
        skills,
        stats,
        base_stats: stats,
        ..Default::default()
    };
    let state = PetBattleState::new(spec.clone(), 1, 600, energy, 10);
    (spec, state)
}

fn use_skill(index: usize) -> BattleAction {
    BattleAction::UseSkill {
        skill_index: index,
        use_resonance: false,
        skill_choice: None,
    }
}

/// 散手（攻击 vs 状态，`counter_status`）：官方文本「造成物伤，2连击，应对状态：
/// 本技能改为6连击」——应对成功时连击段数被覆写为 6（原先该钩子无调用点 ⇒ 仍为 2 段）。
#[test]
fn counter_success_hit_count_override_is_applied() {
    let engine = engine();
    let (my_spec, my_state) = pet(
        "p1_0",
        "我方",
        None,
        vec![skill("散手", 40, 1, "physical", "counter_status", 2)],
        10,
    );
    let (en_spec, en_state) = pet(
        "p2_0",
        "敌方",
        None,
        vec![skill("聚气", 0, 0, "status", "none", 1)],
        10,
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
        "散手应能应对状态技能；日志：{:#?}",
        state.log
    );
    assert!(
        state.log.iter().any(|l| l.contains("连击 6 段")),
        "官方文本「应对状态：本技能改为6连击」→ 连击段数应被覆写为 6；日志：{:#?}",
        state.log
    );
}

/// 星地善良：回合结束时场上精灵能量为 0 ⇒ 持有该特性的**场下**精灵替换上场。
///
/// 覆盖 `AbilityHooks::check_bench_switch_in_at_turn_end` +
/// `TurnEndPhaseResolver::apply_bench_switch_in`（二者此前均无调用点 ⇒ 该特性为死特性）。
#[test]
fn xing_di_shan_liang_bench_switch_in_at_turn_end() {
    let engine = engine();
    // 场上精灵能量 0；场下精灵持「星地善良」
    let (front_spec, front_state) = pet(
        "p1_0",
        "场上",
        None,
        vec![skill("撞击", 40, 1, "physical", "none", 1)],
        0,
    );
    let (bench_spec, bench_state) = pet(
        "p1_1",
        "场下善良",
        Some("星地善良"),
        vec![skill("撞击", 40, 1, "physical", "none", 1)],
        10,
    );
    let (en_spec, en_state) = pet(
        "p2_0",
        "敌方",
        None,
        vec![skill("敌撞", 30, 1, "physical", "none", 1)],
        10,
    );
    let side0 = BattleSide::new(
        BattleTeamSpec { player_id: "p1".into(), player_name: "p1".into(), pets: vec![front_spec, bench_spec], ..Default::default() },
        vec![front_state, bench_state],
    );
    let side1 = BattleSide::new(
        BattleTeamSpec { player_id: "p2".into(), player_name: "p2".into(), pets: vec![en_spec], ..Default::default() },
        vec![en_state],
    );
    let mut state = BattleState::new(vec![side0, side1]);
    engine.execute_pre_action(&mut state);
    assert_eq!(state.sides[0].current_idx, 0, "起始场上为 0 号");

    engine.execute_turn(&mut state, use_skill(0), use_skill(0));

    assert!(
        state.log.iter().any(|l| l.contains("[回合末换人]")),
        "官方文本「回合结束时，若场上的己方精灵能量等于0，自己立即替换此精灵」；日志：{:#?}",
        state.log
    );
    assert_eq!(
        state.sides[0].current_idx, 1,
        "场下持「星地善良」的精灵应替换上场"
    );
    // 注：`skip_to_end` 为回合内标记，回合末流程结束后即被清除，
    // 故此处不断言（换人语义由日志与 current_idx 锁定）。
}

/// 对照：场上精灵能量 > 0 时不触发替换（避免误触发）。
#[test]
fn xing_di_shan_liang_does_not_trigger_with_energy() {
    let engine = engine();
    let (front_spec, front_state) = pet(
        "p1_0",
        "场上",
        None,
        vec![skill("撞击", 40, 1, "physical", "none", 1)],
        10,
    );
    let (bench_spec, bench_state) = pet(
        "p1_1",
        "场下善良",
        Some("星地善良"),
        vec![skill("撞击", 40, 1, "physical", "none", 1)],
        10,
    );
    let (en_spec, en_state) = pet(
        "p2_0",
        "敌方",
        None,
        vec![skill("敌撞", 30, 1, "physical", "none", 1)],
        10,
    );
    let side0 = BattleSide::new(
        BattleTeamSpec { player_id: "p1".into(), player_name: "p1".into(), pets: vec![front_spec, bench_spec], ..Default::default() },
        vec![front_state, bench_state],
    );
    let side1 = BattleSide::new(
        BattleTeamSpec { player_id: "p2".into(), player_name: "p2".into(), pets: vec![en_spec], ..Default::default() },
        vec![en_state],
    );
    let mut state = BattleState::new(vec![side0, side1]);
    engine.execute_pre_action(&mut state);
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));

    assert!(
        !state.log.iter().any(|l| l.contains("[回合末换人]")),
        "能量 > 0 时不应触发替换；日志：{:#?}",
        state.log
    );
}

/// 缩壳（被动型）：携带的防御技能能耗 -2（攻击技能不受影响）。
///
/// 此前 `shell_tuck_trait.rs` 为空壳、`get_self_cost_increase` 无该特性覆写
/// ⇒ 减免完全不生效（DBT-ENGINE-008 E 段）。
#[test]
fn shell_tuck_reduces_defense_skill_cost() {
    let engine = engine();
    let defense_skill = skill("铁壁", 0, 4, "defense", "none", 1);
    let attack_skill = skill("撞击", 40, 3, "physical", "none", 1);
    let (my_spec, my_state) = pet(
        "p1_0",
        "缩壳精灵",
        Some("缩壳"),
        vec![defense_skill, attack_skill],
        10,
    );
    let (en_spec, en_state) = pet(
        "p2_0",
        "敌方",
        None,
        vec![skill("敌撞", 30, 1, "physical", "none", 1)],
        10,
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

    // 用防御技能：能耗应显示 4 - 2 = 2
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));
    assert!(
        state.log.iter().any(|l| l.contains("使用 铁壁（能耗:2")),
        "缩壳防御技能能耗应为 4-2=2；日志：{:#?}",
        state.log
    );
}

/// 缩壳对照：攻击技能能耗不受影响（仅防御技能生效）。
#[test]
fn shell_tuck_does_not_affect_attack_skill_cost() {
    let engine = engine();
    let (my_spec, my_state) = pet(
        "p1_0",
        "缩壳精灵",
        Some("缩壳"),
        vec![skill("撞击", 40, 3, "physical", "none", 1)],
        10,
    );
    let (en_spec, en_state) = pet(
        "p2_0",
        "敌方",
        None,
        vec![skill("敌撞", 30, 1, "physical", "none", 1)],
        10,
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
        state.log.iter().any(|l| l.contains("使用 撞击（能耗:3")),
        "缩壳不影响攻击技能能耗；日志：{:#?}",
        state.log
    );
}

/// 连续负荷：入场写 `trait_buffs['连续负荷']=1`（引擎迸发段读该键延长窗口 1 回合）。
///
/// 此前该特性为空壳（**有读无写**）：引擎读 `连续负荷` 键，但没人写入。
#[test]
fn continuous_load_writes_burst_extend_marker_on_entry() {
    let engine = engine();
    let mut burst_skill = skill("爆裂冲击", 50, 2, "physical", "none", 1);
    burst_skill.has_burst = true;
    let (my_spec, my_state) = pet(
        "p1_0",
        "负荷精灵",
        Some("连续负荷"),
        vec![burst_skill, skill("撞击", 10, 1, "physical", "none", 1)],
        10,
    );
    let (en_spec, en_state) = pet(
        "p2_0",
        "敌方",
        None,
        vec![skill("敌撞", 10, 1, "physical", "none", 1)],
        10,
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

    // 回合 1：入场回合使用迸发技能 → 迸发触发（窗口内）
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));
    assert!(
        state.log.iter().any(|l| l.contains("触发迸发效果")),
        "入场回合使用迸发技能应触发迸发；日志：{:#?}",
        state.log
    );
    // 标记存在（换人清除语义由 clear_trait_buffs 统一保证，不在此重复断言）
    assert_eq!(
        state.sides[0].current_pet().trait_buffs.get("连续负荷").copied(),
        Some(1),
        "入场标记应持续存在（供后续回合的迸发窗口延长判定）"
    );
}

/// 防御技能共享锁定（LegalActionGenerator，阶段3.14e）：
/// 上回合用防御 ⇒ 本回合防御技能不可选（generate_actions 不生成）；
/// 壁垒应对成功（defense_override_next_turn）豁免。
#[test]
fn defense_lock_and_bilei_override() {
    use battle_core::engine::legal_action_generator::LegalActionGenerator;

    let engine = engine();
    let defense_skill = skill("铁壁", 0, 1, "defense", "none", 1);
    let attack_skill = skill("撞击", 40, 1, "physical", "none", 1);
    let (my_spec, my_state) = pet(
        "p1_0",
        "我方",
        None,
        vec![defense_skill, attack_skill],
        10,
    );
    let (en_spec, en_state) = pet(
        "p2_0",
        "敌方",
        None,
        vec![skill("敌撞", 30, 1, "physical", "none", 1)],
        10,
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

    let generator = LegalActionGenerator;

    // 锁定：used_defense_last_turn=true 且无豁免 → 防御不可选、攻击仍可选
    state.sides[0].current_pet_mut().used_defense_last_turn = true;
    state.sides[0].current_pet_mut().defense_override_next_turn = false;
    let locked = generator.generate_actions(&state, 0);
    assert!(
        !locked.iter().any(|a| matches!(
            a, BattleAction::UseSkill { skill_index: 0, .. }
        )),
        "上回合用防御 ⇒ 本回合防御技能应被锁定；动作：{:#?}",
        locked
    );
    assert!(
        locked.iter().any(|a| matches!(
            a, BattleAction::UseSkill { skill_index: 1, .. }
        )),
        "锁定只针对防御技能"
    );

    // 壁垒豁免：defense_override_next_turn=true → 防御重新可选
    state.sides[0].current_pet_mut().defense_override_next_turn = true;
    let unlocked = generator.generate_actions(&state, 0);
    assert!(
        unlocked.iter().any(|a| matches!(
            a, BattleAction::UseSkill { skill_index: 0, .. }
        )),
        "壁垒豁免（defense_override_next_turn）应解除锁定；动作：{:#?}",
        unlocked
    );
}

/// 掩护（紧急脱离）：脱离换人走 faint 入场语义（不触发完整入场链），
/// 且 emergency 标记随脱离消费清除。
#[test]
fn yan_hu_emergency_switch_out_uses_faint_entry() {
    let engine = engine();
    let defense_skill = skill("掩护", 0, 1, "defense", "none", 1);
    let (my_spec, my_state) = pet(
        "p1_0",
        "掩护精灵",
        None,
        vec![defense_skill],
        10,
    );
    let (bench_spec, bench_state) = pet(
        "p1_1",
        "替补",
        None,
        vec![skill("撞击", 40, 1, "physical", "none", 1)],
        10,
    );
    let (en_spec, en_state) = pet(
        "p2_0",
        "敌方",
        None,
        vec![skill("敌撞", 30, 1, "physical", "none", 1)],
        10,
    );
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

    // 脱离换人已发生（current_idx 变化）
    assert_ne!(
        state.sides[0].current_idx, idx_before,
        "掩护紧急脱离应换人；日志：{:#?}",
        state.log
    );
    // 换上的新精灵不继承紧急标记
    assert!(
        !state.sides[0].current_pet().pending_switch_out_is_emergency,
        "脱离完成后紧急标记应清除"
    );
    // faint 入场语义：新精灵跳过本回合剩余阶段
    assert!(
        state.sides[0].skip_to_end || state.log.iter().any(|l| l.contains("紧急脱离")),
        "紧急脱离应留下日志或跳过标记；日志：{:#?}",
        state.log
    );
}

/// 镜像反射（防御 vs 攻击）：应对成功后**复制被应对技能**——本技能槽位下回合
/// 按被应对技能结算（一次性持续 1 回合）。
///
/// 覆盖 `pending_skill_replacements → skill_replacements` 两阶段轮转（此前镜像反射
/// 为「减伤-only」，复制语义因缺槽位替换写入端未接）。
#[test]
fn mirror_reflection_copies_countered_skill() {
    let engine = engine();
    let mirror = skill("镜像反射", 0, 1, "defense", "none", 1);
    let (my_spec, my_state) = pet(
        "p1_0",
        "我方",
        None,
        vec![mirror, skill("撞击", 40, 1, "physical", "none", 1)],
        10,
    );
    // 被应对技能：敌撞（威力 90）
    let countered = skill("敌撞", 90, 1, "physical", "none", 1);
    let (en_spec, en_state) = pet("p2_0", "敌方", None, vec![countered], 10);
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

    // 回合 1：应对成功 → 挂起复制；回合边界轮转激活
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));
    assert!(
        state.log.iter().any(|l| l.contains("应对成功")),
        "镜像反射应能应对攻击技能；日志：{:#?}",
        state.log
    );

    // 回合 2：提交槽 0（镜像反射槽）→ 实际按被复制的「敌撞」结算（威力 90）
    let enemy_hp_before = state.sides[1].current_pet().current_hp;
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));
    let dealt = enemy_hp_before - state.sides[1].current_pet().current_hp;
    assert!(
        state.log.iter().any(|l| l.contains("使用 敌撞")),
        "镜像反射槽应按被复制的「敌撞」结算；日志：{:#?}",
        state.log
    );
    assert!(dealt > 0, "复制的敌撞应对敌方造成伤害（实际 {dealt}）");
}

/// 选择系统（9.5/9.6）：固有选择技能（振翅）使用后
/// - 记录 `skill_choice_history`（按 choice 计数）与 `choice_skill_use_count`；
/// - 持「一意孤行」时额外触发**相同** choice（历史再 +1）；
/// - 一意孤行仅给实际释放的技能增加 1 回合冷却。
#[test]
fn choice_system_records_and_yiyiguxing_extra_triggers() {
    let engine = engine();
    // 振翅 = 固有选择技能（状态类，明/暗两分支）
    let mut zhen_chi = skill("振翅", 0, 1, "status", "none", 1);
    let attack = skill("撞击", 40, 1, "physical", "none", 1);
    let (my_spec, my_state) = pet(
        "p1_0",
        "我方",
        Some("一意孤行"),
        vec![zhen_chi.clone(), attack.clone()],
        10,
    );
    let (en_spec, en_state) = pet(
        "p2_0",
        "敌方",
        None,
        vec![skill("敌撞", 30, 1, "physical", "none", 1)],
        10,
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
    let dark = BattleAction::UseSkill {
        skill_index: 0,
        use_resonance: false,
        skill_choice: Some(battle_core::models::skill_choice::SkillChoice::Dark),
    };
    engine.execute_turn(&mut state, dark, use_skill(0));

    let pet = state.sides[0].current_pet();
    // 9.5 记录 + 9.6 额外触发（相同 choice）→ dark 计 2 次
    let dark_count = pet
        .skill_choice_history
        .get("振翅")
        .and_then(|h| h.get(&battle_core::models::skill_choice::SkillChoice::Dark))
        .copied()
        .unwrap_or(0);
    assert_eq!(dark_count, 2, "9.5 记录 1 次 + 一意孤行额外触发 1 次 = dark ×2");
    assert_eq!(pet.choice_skill_use_count, 2, "累计使用次数同步 +2");
    assert!(
        state.log.iter().any(|l| l.contains("[选择系统]")),
        "应输出选择系统日志；日志：{:#?}",
        state.log
    );
    // 冷却写入（2026-09-25 口径修正）：官方文本「使用任意技能后，**该技能**冷却
    // 1回合」⇒ 仅本次使用的技能 +1，其余技能不受影响；施加回合末不递减（避免
    // off-by-one）⇒ tick 后仍为 1（下回合锁定、再下回合可用）。
    assert_eq!(
        pet.skill_cooldowns.get("振翅").copied(),
        Some(1),
        "一意孤行：该技能 +1 回合冷却（施加回合末不递减）"
    );
    assert!(
        !pet.skill_cooldowns.contains_key("撞击"),
        "其余技能不应被冷却（此前实现误对所有技能生效）"
    );
}

/// 宝剑王牌（槽位禁用）：仅可使用 0/2 号位（1、3 号位禁用）。
#[test]
fn bao_jian_wang_pai_disables_slots_one_and_three() {
    use battle_core::engine::legal_action_generator::LegalActionGenerator;

    let engine = engine();
    let s0 = skill("技零", 40, 1, "physical", "none", 1);
    let s1 = skill("技一", 40, 1, "physical", "none", 1);
    let s2 = skill("技二", 40, 1, "physical", "none", 1);
    let s3 = skill("技三", 40, 1, "physical", "none", 1);
    let (my_spec, my_state) = pet(
        "p1_0",
        "宝剑精灵",
        Some("宝剑王牌"),
        vec![s0, s1, s2, s3],
        10,
    );
    let (en_spec, en_state) = pet(
        "p2_0",
        "敌方",
        None,
        vec![skill("敌撞", 30, 1, "physical", "none", 1)],
        10,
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

    let generator = LegalActionGenerator;
    let actions = generator.generate_actions(&state, 0);
    let usable: Vec<usize> = actions
        .iter()
        .filter_map(|a| match a {
            BattleAction::UseSkill { skill_index, .. } => Some(*skill_index as usize),
            _ => None,
        })
        .collect();
    assert!(
        usable.contains(&0) && usable.contains(&2),
        "0/2 号位应可用：{usable:?}"
    );
    assert!(
        !usable.contains(&1) && !usable.contains(&3),
        "1/3 号位应被禁用：{usable:?}"
    );
}

/// 踏雷（状态类）：迸发复制——已触发过「引雷」迸发后使用踏雷，
/// 下次攻击获得威力+20（`next_attack_power_flat_bonus` 一次性通道）。
#[test]
fn talei_copies_triggered_burst_to_next_attack() {
    let engine = engine();
    let mut burst_skill = skill("引雷", 60, 1, "physical", "none", 1);
    burst_skill.has_burst = true;
    let (my_spec, my_state) = pet(
        "p1_0",
        "踏雷精灵",
        None,
        vec![
            burst_skill,
            skill("踏雷", 0, 1, "status", "none", 1),
            skill("撞击", 50, 1, "physical", "none", 1),
        ],
        10,
    );
    let (en_spec, en_state) = pet(
        "p2_0",
        "敌方",
        None,
        vec![skill("敌撞", 10, 1, "physical", "none", 1)],
        10,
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

    // 回合 1：迸发技入场窗口内使用 → 触发迸发（记录"引雷"到已触发集合）
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));
    assert!(
        state.sides[0]
            .current_pet()
            .triggered_burst_skill_names
            .contains("引雷"),
        "回合 1 应记录引雷迸发；日志：{:#?}",
        state.log
    );

    // 回合 2：踏雷（返场 + 复制 1 个迸发 → 引雷威力+20 进一次性通道）
    engine.execute_turn(&mut state, use_skill(1), use_skill(0));
    assert_eq!(
        state.sides[0].current_pet().next_attack_power_flat_bonus,
        Some(20),
        "踏雷应复制「引雷」威力+20 到下次攻击"
    );

    // 回合 3：攻击 → 消耗一次性 +20 威力（用后清除）
    let hp_before = state.sides[1].current_pet().current_hp;
    engine.execute_turn(&mut state, use_skill(2), use_skill(0));
    assert_eq!(
        state.sides[0].current_pet().next_attack_power_flat_bonus,
        None,
        "一次性威力加成用后清除"
    );
    let boosted = hp_before - state.sides[1].current_pet().current_hp;

    // 对照：无加成的普通攻击（50 威力）伤害应明显小于 +20 后的
    let mut control = {
        let (my_spec, my_state) = pet(
            "p1_0",
            "对照",
            None,
            vec![skill("引雷", 60, 1, "physical", "none", 1)],
            10,
        );
        let (en_spec, en_state) = pet(
            "p2_0",
            "敌方",
            None,
            vec![skill("敌撞", 10, 1, "physical", "none", 1)],
            10,
        );
        let side0 = BattleSide::new(
            BattleTeamSpec { player_id: "p1".into(), player_name: "p1".into(), pets: vec![my_spec], ..Default::default() },
            vec![my_state],
        );
        let side1 = BattleSide::new(
            BattleTeamSpec { player_id: "p2".into(), player_name: "p2".into(), pets: vec![en_spec], ..Default::default() },
            vec![en_state],
        );
        let mut s = BattleState::new(vec![side0, side1]);
        engine.execute_pre_action(&mut s);
        s
    };
    engine.execute_turn(&mut control, use_skill(0), use_skill(0));
    let hp_c = control.sides[1].current_pet().current_hp;
    engine.execute_turn(&mut control, use_skill(0), use_skill(0));
    let _ = hp_c;
    let plain = hp_c - control.sides[1].current_pet().current_hp;

    assert!(
        boosted > plain,
        "+20 威力后的攻击应高于普通攻击（+20 后 {boosted} vs 普通 {plain}）"
    );
}

/// 大火球（火系计数特性）：使用 2 种不同火系技能后，
/// `pending_no_charge_next_skill` 置位 → 下次技能执行开头转移为免蓄力。
#[test]
fn da_huo_qiu_grants_no_charge_after_two_distinct_fire_skills() {
    let engine = engine();
    let mut fire_a = skill("火苗甲", 40, 1, "physical", "none", 1);
    fire_a.r#type = "fire".to_string();
    let mut fire_b = skill("火苗乙", 40, 1, "physical", "none", 1);
    fire_b.r#type = "fire".to_string();
    let (my_spec, my_state) = pet(
        "p1_0",
        "爆焰仔",
        Some("大火球"),
        vec![fire_a, fire_b],
        10,
    );
    let (en_spec, en_state) = pet(
        "p2_0",
        "敌方",
        None,
        vec![skill("敌撞", 10, 1, "physical", "none", 1)],
        10,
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

    // 回合 1：第一种火系 → 计数 1/2
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));
    assert!(
        state.log.iter().any(|l| l.contains("已记录 1/2")),
        "第一种火系应计数 1/2；日志：{:#?}",
        state.log
    );

    // 回合 2：第二种（不同）火系 → 计数满足，置持久标志
    engine.execute_turn(&mut state, use_skill(1), use_skill(0));
    assert!(
        state.log.iter().any(|l| l.contains("下次技能无需蓄力")),
        "2 种不同火系后应触发免蓄力；日志：{:#?}",
        state.log
    );

    // 回合 3：技能执行开头转移 → 日志出现「持久免蓄力标志生效」
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));
    assert!(
        state.log.iter().any(|l| l.contains("[持久免蓄力]")),
        "下次技能执行时应转移为免蓄力；日志：{:#?}",
        state.log
    );
}

/// 大雪球（冰系计数特性）：使用 2 种不同冰系技能后，敌方获得 4 层冻结。
#[test]
fn da_xue_qiu_freezes_after_two_distinct_ice_skills() {
    let engine = engine();
    let mut ice_a = skill("冰锥甲", 40, 1, "physical", "none", 1);
    ice_a.r#type = "ice".to_string();
    let mut ice_b = skill("冰锥乙", 40, 1, "physical", "none", 1);
    ice_b.r#type = "ice".to_string();
    let (my_spec, my_state) = pet(
        "p1_0",
        "雪怪",
        Some("大雪球"),
        vec![ice_a, ice_b],
        10,
    );
    let (en_spec, en_state) = pet(
        "p2_0",
        "敌方",
        None,
        vec![skill("敌撞", 10, 1, "physical", "none", 1)],
        10,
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
    engine.execute_turn(&mut state, use_skill(1), use_skill(0));

    assert!(
        state.log.iter().any(|l| l.contains("[大雪球]")),
        "大雪球应触发；日志：{:#?}",
        state.log
    );
    let freeze = state.sides[1]
        .current_pet()
        .status_effects
        .iter()
        .find(|s| s.r#type == battle_core::models::status_effect::StatusType::Freeze)
        .map(|s| s.stacks)
        .unwrap_or(0);
    assert!(freeze >= 4, "敌方应获得至少 4 层冻结（实际 {freeze}）");
}

/// 整点报时（回合末特性）：累计消耗能量恰好 12 → 回满能量和生命（每场 1 次）。
///
/// 只计施招精灵的实际支出，另测余额不足时未达门槛。
#[test]
fn zheng_dian_bao_shi_restores_at_exact_twelve_spent() {
    let engine = engine();
    let expensive = skill("重击", 0, 6, "physical", "none", 1);
    let cheap = skill("撞击", 40, 6, "physical", "none", 1);
    let (my_spec, my_state) = pet(
        "p1_0",
        "报时精灵",
        Some("整点报时"),
        vec![expensive, cheap],
        10,
    );
    let (en_spec, en_state) = pet(
        "p2_0",
        "敌方",
        None,
        vec![skill("敌撞", 10, 1, "physical", "none", 1)],
        10,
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
    // 预扣生命，制造回满空间
    state.sides[0].current_pet_mut().current_hp = 300;
    engine.execute_pre_action(&mut state);

    // 回合 1：花 6 能量（10 → 4）
    engine.execute_turn(&mut state, use_skill(0), use_skill(0));
    // 先补足 2 点，确保第二次实付 6 点。只有 4 点时实际累计为 10。
    assert_eq!(state.sides[0].current_pet().energy, 4);
    let mut insufficient = state.clone();
    engine.execute_turn(&mut insufficient, use_skill(1), use_skill(0));
    assert_eq!(insufficient.sides[0].current_pet().cumulative_energy_spent, 10);
    assert!(!insufficient.log.iter().any(|l| l.contains("[整点报时]")));
    state.sides[0].current_pet_mut().energy = 6;
    engine.execute_turn(&mut state, use_skill(1), use_skill(0));

    assert!(
        state.log.iter().any(|l| l.contains("[整点报时]")),
        "累计消耗 12 时应触发整点报时；日志：{:#?}",
        state.log
    );
    let pet_state = state.sides[0].current_pet();
    assert_eq!(
        pet_state.current_hp, pet_state.max_hp,
        "回满能量和生命（HP {}/{}）",
        pet_state.current_hp, pet_state.max_hp
    );
    assert_eq!(pet_state.energy, pet_state.energy_cap, "能量应回满");
}

/// 退化链专项：evolve_up / retreat_stage / restore_to_max_stage 全链路。
///
/// 链：[基础(0), 二阶(1)]，首领形态不在链中（has_leader_form 承载链末尾首领位）。
/// 语义对齐 Dart evolveUp / addMoe 退化分支 / removeMoe 尾段。
#[test]
fn devolution_chain_full_lifecycle() {
    use battle_core::models::battle_pet_spec::DevolutionStage;

    let stats = PetStatsSpec { hp: 600, attack: 100, magic_attack: 100, defense: 100, magic_defense: 100, speed: 100 };
    let spec = BattlePetSpec {
        id: "chain".into(),
        name: "链精灵".into(),
        types: vec!["normal".into()],
        level: 50,
        trait_name: Some("基础特性".into()),
        skills: vec![skill("撞击", 40, 1, "physical", "none", 1)],
        stats,
        base_stats: stats,
        has_leader_form: true,
        leader_trait_name: Some("首领特性".into()),
        initial_evolution_index: Some(0),
        devolution_chain: Some(vec![
            DevolutionStage { name: Some("基础".into()), trait_name: Some("基础特性".into()), hp: 600, attack: 100, magic_attack: 100, defense: 100, magic_defense: 100, speed: 100 },
            DevolutionStage { name: Some("二阶".into()), trait_name: Some("二阶特性".into()), hp: 650, attack: 120, magic_attack: 120, defense: 110, magic_defense: 110, speed: 110 },
        ]),
        ..Default::default()
    };
    let mut p = PetBattleState::new(spec, 1, 600, 10, 10);

    // 懒初始化：new() 不设置，首次进化时从 initial_evolution_index(0) 起
    assert_eq!(p.evolution_stage_index, None);

    // 进化之力：0 → 1（链末尾），max 同步，首领化置位，特性跟随二阶
    assert!(p.evolve_up(), "首次进化应成功");
    assert_eq!(p.evolution_stage_index, Some(1));
    assert_eq!(p.max_evolution_stage_reached, Some(1));
    assert!(p.is_leader_transformed, "链末尾 + has_leader_form → 首领化");
    assert_eq!(p.spec.trait_name.as_deref(), Some("二阶特性"), "未锁定时特性跟随新阶");

    // 萌化退化：1 → 0，特性锁定置位
    assert_eq!(p.retreat_stage(), Some(0));
    assert!(p.trait_locked);

    // 退化后再进化：index 回 1，特性保持（锁定 = 不切换；退化本身不回退特性名，
    // 故仍是第一次进化切换到的「二阶特性」——这正是 trait_locked 的语义）
    assert!(p.evolve_up());
    assert_eq!(p.evolution_stage_index, Some(1));
    assert_eq!(
        p.spec.trait_name.as_deref(),
        Some("二阶特性"),
        "trait_locked：退化后再进化，特性保持不变"
    );

    // 再退化 + 完全清除萌化 → 恢复到曾到达最高位（1），首领化恢复
    assert_eq!(p.retreat_stage(), Some(0));
    assert!(p.restore_to_max_stage());
    assert_eq!(p.evolution_stage_index, Some(1));
    assert!(p.is_leader_transformed, "最高位是首领位 → 恢复首领化");
    assert!(!p.retains_leader_traits);
}

fn en_state_unused() {}
fn my_pet_for_chain_tests() -> PetBattleState {
    use battle_core::models::battle_pet_spec::DevolutionStage;
    let s = skill("撞击", 40, 1, "physical", "none", 1);
    let stats = PetStatsSpec { hp: 600, attack: 100, magic_attack: 100, defense: 100, magic_defense: 100, speed: 100 };
    let spec = BattlePetSpec {
        id: "chain".into(),
        name: "链精灵".into(),
        types: vec!["normal".into()],
        level: 50,
        trait_name: Some("基础特性".into()),
        skills: vec![s],
        stats,
        base_stats: stats,
        has_leader_form: true,
        leader_trait_name: Some("首领特性".into()),
        initial_evolution_index: Some(0),
        devolution_chain: Some(vec![
            DevolutionStage { name: Some("基础".into()), trait_name: Some("基础特性".into()), hp: 600, attack: 100, magic_attack: 100, defense: 100, magic_defense: 100, speed: 100 },
            DevolutionStage { name: Some("二阶".into()), trait_name: Some("二阶特性".into()), hp: 650, attack: 120, magic_attack: 120, defense: 110, magic_defense: 110, speed: 110 },
        ]),
        ..Default::default()
    };
    PetBattleState::new(spec, 1, 600, 10, 10)
}

/// 狂欢开始：随机精灵池注入 → on_switch_in 取 3 只入队（is_random_pet/source_idx 标记）。
#[test]
fn carnival_spawns_random_pets_from_pool() {
    let engine = engine();
    // 池：2 只可入队
    let pool: Vec<PetBattleState> = (0..2)
        .map(|i| {
            let (s, st) = pet(&format!("pool_{}", i), &format!("随机{}", i), None, vec![skill("撞击", 30, 1, "physical", "none", 1)], 10);
            st
        })
        .collect();
    let (my_spec, my_state) = pet(
        "p1_0",
        "持有者",
        Some("狂欢开始"),
        vec![skill("撞击", 40, 1, "physical", "none", 1)],
        10,
    );
    let (en_spec, en_state) = pet(
        "p2_0",
        "敌方",
        None,
        vec![skill("敌撞", 10, 1, "physical", "none", 1)],
        10,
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
    state.random_pet_pool = pool;
    assert_eq!(state.sides[0].pets.len(), 1, "初始 1 只");
    engine.execute_pre_action(&mut state);
    // 入场触发狂欢开始 → 2 只随机精灵入队（池只有 2 条）
    assert_eq!(state.sides[0].pets.len(), 3, "1 持有者 + 2 随机 = 3");
    assert!(state.sides[0].pets[1].is_random_pet);
    assert_eq!(state.sides[0].pets[1].random_pet_source_idx, Some(0));
}
