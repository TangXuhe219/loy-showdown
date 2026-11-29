use battle_core::abilities::r#trait::Trait;
use battle_core::abilities::trait_aware_hooks::TraitAwareHooks;
use battle_core::abilities::TraitRegistry;
use battle_core::abilities::ability_hooks::AbilityHooks;
use battle_core::models::battle_event::BattleEvent;
use battle_core::models::battle_pet_spec::{BattlePetSpec, EvolutionForm, PetStatsSpec};
use battle_core::models::battle_state::{BattleSide, BattleState};
use battle_core::models::counter_type::CounterType;
use battle_core::models::pet_battle_state::PetBattleState;

/// 构造带「腾挪」与正向进化目标的最小状态（side0 = 受测方，side1 = 占位）。
fn make_state(trait_name: &str, with_form: bool) -> BattleState {
    // 目标形态（棋绮后）：HP 种族值更高 → maxHp 重算后应显著增大
    let evolution_form = with_form.then(|| EvolutionForm {
        name: "棋绮后".to_string(),
        trait_name: Some("渗透".to_string()),
        types: vec!["ground".to_string()],
        stats: battle_core::models::battle_pet_spec::DevolutionStage {
            name: Some("棋绮后".to_string()),
            trait_name: Some("渗透".to_string()),
            hp: 200,
            attack: 150,
            magic_attack: 120,
            defense: 130,
            magic_defense: 120,
            speed: 110,
        },
    });
    let make_pet = |id: &str, trait_name: Option<&str>, form: Option<EvolutionForm>| {
        let spec = BattlePetSpec {
            id: id.to_string(),
            name: "棋棋".to_string(),
            types: vec!["ground".to_string()],
            level: 60,
            trait_name: trait_name.map(|s| s.to_string()),
            evolution_form: form,
            stats: PetStatsSpec {
                hp: 100,
                attack: 100,
                magic_attack: 100,
                defense: 100,
                magic_defense: 100,
                speed: 100,
            },
            ..Default::default()
        };
        PetBattleState {
            spec,
            instance_id: 1,
            max_hp: 100,
            current_hp: 40,
            energy: 3,
            energy_cap: 10,
            ..Default::default()
        }
    };
    let sides = vec![
        BattleSide {
            pets: vec![make_pet("p0", Some(trait_name), evolution_form)],
            current_idx: 0,
            lives: 4,
            ..Default::default()
        },
        BattleSide {
            pets: vec![make_pet("p1", None, None)],
            current_idx: 0,
            lives: 4,
            ..Default::default()
        },
    ];
    BattleState {
        sides,
        turn: 1,
        ..Default::default()
    }
}

fn hooks() -> TraitAwareHooks {
    TraitAwareHooks::new(TraitRegistry::default_registry())
}

/// 腾挪：防御应对攻击成功 → 形态跃迁 + maxHp 重算 + 回满 HP/能量 + FormTransform 事件。
#[test]
fn teng_nuo_transforms_on_counter_attack() {
    let mut state = make_state("腾挪", true);
    state.phase_context.last_counter_type = Some(CounterType::DefenseVsAttack);
    let h = hooks();
    h.on_counter_success(&mut state, 0);

    let pet = state.sides[0].current_pet();
    assert!(pet.is_evolution_transformed, "应完成形态跃迁");
    assert_eq!(pet.spec.name, "棋绮后", "名称应切换为目标形态");
    assert_eq!(pet.spec.trait_name.as_deref(), Some("渗透"), "特性应切换为目标特性");
    assert_eq!(pet.spec.types, vec!["ground".to_string()]);
    // maxHp 按目标形态种族值重算（hp 100 → 200 种族值 ⇒ 明显大于原 100）
    assert!(pet.max_hp > 100, "maxHp 应按目标形态重算（实际 {}）", pet.max_hp);
    assert_eq!(pet.current_hp, pet.max_hp, "应回满 HP");
    assert_eq!(pet.energy, pet.energy_cap, "应回满能量");
    // 兜底标记
    assert!(pet.trait_buffs.get("腾挪").copied().unwrap_or(0) > 0, "应落触发标记");
    // FormTransform 事件（此事件此前全库零构造点）
    assert!(
        state
            .events
            .iter()
            .any(|e| matches!(e, BattleEvent::FormTransform { .. })),
        "应产出 FormTransform 事件"
    );
}

/// 应对类型不符（攻击应对状态）→ 腾挪不触发。
#[test]
fn teng_nuo_ignores_other_counter_types() {
    let mut state = make_state("腾挪", true);
    state.phase_context.last_counter_type = Some(CounterType::AttackVsStatus);
    let h = hooks();
    h.on_counter_success(&mut state, 0);
    let pet = state.sides[0].current_pet();
    assert!(!pet.is_evolution_transformed, "非防御应对攻击不应触发");
    assert_eq!(pet.current_hp, 40, "HP 不应变化");
}

/// 无正向进化目标（evolution_form = None）→ 不触发、不落标记。
#[test]
fn teng_nuo_requires_evolution_form() {
    let mut state = make_state("腾挪", false);
    state.phase_context.last_counter_type = Some(CounterType::DefenseVsAttack);
    let h = hooks();
    h.on_counter_success(&mut state, 0);
    let pet = state.sides[0].current_pet();
    assert!(!pet.is_evolution_transformed);
    assert!(pet.trait_buffs.get("腾挪").copied().unwrap_or(0) == 0, "无目标形态不应落标记");
}

/// 保卫：第 1 次仅计数、第 2 次触发转化。
#[test]
fn bao_wei_transforms_after_two_counters() {
    let mut state = make_state("保卫", true);
    let h = hooks();
    // 第 1 次
    state.phase_context.last_counter_type = Some(CounterType::DefenseVsAttack);
    h.on_counter_success(&mut state, 0);
    {
        let pet = state.sides[0].current_pet();
        assert!(!pet.is_evolution_transformed, "第 1 次不应转化");
        assert_eq!(pet.trait_buffs.get("保卫").copied().unwrap_or(0), 1, "计数应为 1");
    }
    // 第 2 次
    state.phase_context.last_counter_type = Some(CounterType::DefenseVsAttack);
    h.on_counter_success(&mut state, 0);
    let pet = state.sides[0].current_pet();
    assert!(pet.is_evolution_transformed, "第 2 次应触发转化");
    assert_eq!(pet.spec.trait_name.as_deref(), Some("渗透"));
    assert_eq!(pet.current_hp, pet.max_hp, "应回满 HP");
}

/// 好像坏象：攻击应对状态成功 → 转化；防御应对攻击不触发。
#[test]
fn hao_xiang_transforms_on_counter_status_only() {
    let mut state = make_state("好象坏象", true);
    let h = hooks();
    // 先试防御应对攻击（不符）→ 不触发
    state.phase_context.last_counter_type = Some(CounterType::DefenseVsAttack);
    h.on_counter_success(&mut state, 0);
    assert!(!state.sides[0].current_pet().is_evolution_transformed);
    // 攻击应对状态 → 触发
    state.phase_context.last_counter_type = Some(CounterType::AttackVsStatus);
    h.on_counter_success(&mut state, 0);
    let pet = state.sides[0].current_pet();
    assert!(pet.is_evolution_transformed, "攻击应对状态应触发");
    assert_eq!(pet.spec.name, "棋绮后");
    assert_eq!(pet.energy, pet.energy_cap);
}

/// 已转化后重复派发不重复触发（幂等）。
#[test]
fn transform_is_idempotent() {
    let mut state = make_state("腾挪", true);
    state.phase_context.last_counter_type = Some(CounterType::DefenseVsAttack);
    let h = hooks();
    h.on_counter_success(&mut state, 0);
    let max_hp_after_first = state.sides[0].current_pet().max_hp;
    // 再派发一次（模拟同回合多次应对成功）
    h.on_counter_success(&mut state, 0);
    assert_eq!(
        state.sides[0].current_pet().max_hp,
        max_hp_after_first,
        "已转化不应再次重算 maxHp"
    );
}
