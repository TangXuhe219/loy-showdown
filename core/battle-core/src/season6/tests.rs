use super::*;

fn rows() -> (Vec<(&'static str, i32)>, Vec<(&'static str, f64)>) {
    (
        INTEGERS.iter().map(|&(key, min, _)| (key, min)).collect(),
        RATES.iter().map(|&(key, min, _)| (key, min)).collect(),
    )
}

fn rules() -> BattleRules {
    crate::balance::sample("synthetic", 2, "", 0., 0)
}

#[test]
fn isolated_by_layout_and_content() {
    let (mut integers, mut rates) = rows();
    let a = rules()
        .with_season6(Season::load(&integers, &rates).unwrap())
        .unwrap();
    assert_ne!(rules().identity(), a.identity());
    integers.reverse();
    rates.reverse();
    let b = rules()
        .with_season6(Season::load(&integers, &rates).unwrap())
        .unwrap();
    assert_eq!(a.identity(), b.identity());
    integers
        .iter_mut()
        .find(|row| row.0 == "s6.鲸涛.whale")
        .unwrap()
        .1 = 11;
    let c = rules()
        .with_season6(Season::load(&integers, &rates).unwrap())
        .unwrap();
    assert_ne!(a.identity(), c.identity());
    assert!(c
        .with_season6(Season::load(&integers, &rates).unwrap())
        .is_err());
    assert!(BattleRules::UPSTREAM
        .with_season6(Season::load(&integers, &rates).unwrap())
        .is_err());
}

#[test]
fn reject_partial_and_invalid_versions() {
    let (mut i, mut f) = rows();
    assert!(Season::load(&i[1..], &f).is_err());
    assert!(Season::load(&i, &f[1..]).is_err());
    i[I::StarPowerMin as usize].1 = 42;
    assert!(Season::load(&i, &f).is_err());
    i[I::StarPowerMax as usize].1 = 42;
    assert!(Season::load(&i, &f).is_ok());
    i[I::StarStep as usize].1 = 0;
    assert!(Season::load(&i, &f).is_err());
    let (mut i, _) = rows();
    i[0] = i[1];
    assert!(Season::load(&i, &f).is_err());
    i[0].0 = "unknown";
    assert!(Season::load(&i, &f).is_err());
    f[0].1 = f64::NAN;
    assert!(Season::load(&rows().0, &f).is_err());
}

use crate::models::battle_pet_spec::{LeaderFormInfo, PetStatsSpec};
use crate::test_helpers::test_helpers::create_test_battle_state;
use crate::{BattleEngine, BattleSkillSpec, BattleState, SkillPhaseResolver, Trait};

fn active() -> BattleEngine {
    let (mut ints, mut rates) = rows();
    ints[I::Spin as usize].1 = 17;
    ints[I::Whale as usize].1 = 2;
    ints[I::OathHits as usize].1 = 3;
    ints[I::Oath as usize].1 = 7;
    ints[I::Swarm as usize].1 = 3;
    rates[F::Double as usize].1 = 2.;
    rates[F::Echo2 as usize].1 = 0.4;
    rates[F::OathPenalty as usize].1 = 0.25;
    let config = Season::load(&ints, &rates).unwrap();
    BattleEngine::new(None, None, |_, _| 1.)
        .with_rules(Arc::new(rules().with_season6(config).unwrap()))
}

fn setup(e: &BattleEngine, trait_name: &str) -> BattleState {
    let mut s = create_test_battle_state();
    let p = s.sides[0].current_pet_mut();
    p.spec.trait_name = Some(trait_name.to_string());
    p.spec.skills[0].energy_cost = 7;
    e.bind_state_parameters(&mut s);
    s
}

#[test]
fn same_dex_variants_keep_the_form_supplied_by_the_host() {
    let e = active();
    for (n, (name, ty)) in [
        ("水翼飞升", "water"),
        ("网布窥天", "dark"),
        ("网布窥天", "poison"),
        ("向心加速度", "machine"),
        ("鲸涛", "water"),
        ("同调拟态", "light"),
        ("骑士誓言", "ice"),
    ]
    .iter()
    .copied()
    .enumerate()
    {
        let mut s = setup(&e, "");
        let target = format!("synthetic-{n}");
        let p = s.sides[0].current_pet_mut();
        let mut base = p.spec.base_stats;
        base.hp = 37;
        base.attack = 41;
        base.defense = 43;
        base.magic_attack = 47;
        base.magic_defense = 53;
        base.speed = 59 + n as i32;
        p.spec.has_leader_form = true;
        p.spec.leader_form_infos = vec![LeaderFormInfo {
            name: target.clone(),
            trait_name: Some(name.into()),
            types: vec![ty.to_string()],
            base_stats: Some(base),
        }];
        p.spec.skill_pool.push(BattleSkillSpec {
            name: "虫群".into(),
            id: "supplied".into(),
            power: 31,
            ..Default::default()
        });
        // The return value requests a choice of branch, not a success flag.
        assert!(!e.activate_evolution_power(&mut s, 0));
        assert!(s.sides[0].current_pet().is_leader_transformed);
        let pet = s.sides[0].current_pet();
        assert_eq!(pet.spec.name, target);
        assert_eq!(pet.spec.trait_name.as_deref(), Some(name));
        assert_eq!(pet.spec.types, [ty]);
        let PetStatsSpec {
            hp,
            attack,
            defense,
            magic_attack,
            magic_defense,
            speed,
        } = pet.spec.base_stats;
        assert_eq!(
            (hp, attack, defense, magic_attack, magic_defense, speed),
            (37, 41, 43, 47, 53, 59 + n as i32)
        );
        assert_eq!(pet.spec.skills[0].id == "supplied", name == "网布窥天");
        if name == "鲸涛" {
            assert_eq!(
                SkillPhaseResolver::preview_effective_energy_cost(&s, &e, 0, 0),
                5
            );
            s.turn += 1;
            assert_eq!(
                SkillPhaseResolver::preview_effective_energy_cost(&s, &e, 0, 0),
                7
            );
        }
        let before = s.events.len();
        assert!(!e.activate_evolution_power(&mut s, 0));
        assert_eq!(s.events.len(), before);
    }
}

#[test]
fn current_position_moves_power_and_discount_together() {
    let e = active();
    let mut s = setup(&e, "向心加速度");
    let p = s.sides[0].current_pet_mut();
    let first = p.spec.skills[0].clone();
    p.spec.skills.push(BattleSkillSpec {
        id: "other".into(),
        name: "other".into(),
        ..first.clone()
    });
    p.skill_slot_order = vec![0, 1];
    let trait_ = leaders::Leader("向心加速度", e.rules().season6.clone().unwrap());
    assert_eq!(trait_.get_fixed_power_modifier(&s, 0, &first), 17);
    s.sides[0].current_pet_mut().skill_slot_order.swap(0, 1);
    assert_eq!(trait_.get_fixed_power_modifier(&s, 0, &first), 0);
    assert_eq!(trait_.get_self_cost_increase(&s, 0, &first), -1);
}

#[test]
fn distinct_resonances_only_and_followups_read_carried_costs() {
    use crate::abilities::ability_hooks::DamageSource;
    let e = active();
    let mut s = setup(&e, "同调拟态");
    let cfg = e.rules().season6.clone().unwrap();
    let t = leaders::Leader("同调拟态", cfg.clone());
    for _ in 0..2 {
        leaders::resonate(&mut s, "a", &cfg);
    }
    assert_eq!(
        t.get_incoming_damage_modifier(&s, 0, "water", DamageSource::MainSkill, 1),
        0.6
    );
    leaders::end(s.sides[0].current_pet_mut());
    assert_eq!(
        t.get_incoming_damage_modifier(&s, 0, "water", DamageSource::MainSkill, 1),
        1.
    );
    s.sides[0].current_pet_mut().spec.trait_name = Some("骑士誓言".into());
    s.sides[1].current_pet_mut().spec.skills[0].energy_cost = 3;
    let (extra, hits) = leaders::follow_up(&s, &e, 0, 1).unwrap();
    assert_eq!((extra.power, hits), (21, 3));
    let t = leaders::Leader("骑士誓言", cfg);
    assert_eq!(t.get_power_percent_delta(&s, 0, &extra), 0.);
    assert_eq!(
        t.get_power_percent_delta(&s, 0, &s.sides[0].current_pet().spec.skills[0]),
        -0.25
    );
}
