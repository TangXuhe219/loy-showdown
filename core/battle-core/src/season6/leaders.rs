//! Leader effects consume the caller's form descriptors and skill definitions.
//! No species list or species statistics are needed here.
use super::{Season, F, I};
use crate::{
    abilities::{ability_hooks::DamageSource, r#trait::Trait},
    engine::effect_context::{EffectContext, EngineContext},
    BattleEngine, BattleSkillSpec, BattleState, PetBattleState,
};
use std::sync::Arc;

pub(crate) const NAMES: &[&str] = &[
    "网布窥天",
    "向心加速度",
    "鲸涛",
    "共鸣拟态",
    "同调拟态",
    "虎啸",
    "骑士誓言",
];
pub(crate) struct Leader(pub &'static str, pub Arc<Season>);

const WHALE_TURN: &str = "鲸涛.首领回合";
const DURATION: &str = "共鸣拟态.剩余";
const SEEN: &str = "共鸣拟态.记录.";

pub(crate) fn persists(key: &str) -> bool {
    key == DURATION || key.starts_with(SEEN)
}

fn position(pet: &PetBattleState, skill: &BattleSkillSpec) -> Option<usize> {
    let slot = pet
        .spec
        .skills
        .iter()
        .position(|s| std::ptr::eq(s, skill))
        .or_else(|| {
            pet.spec
                .skills
                .iter()
                .position(|s| s.id == skill.id && s.name == skill.name)
        })?;
    pet.skill_slot_order
        .iter()
        .position(|&index| index == slot as i32)
        .or_else(|| pet.skill_slot_order.is_empty().then_some(slot))
}

impl Trait for Leader {
    fn get_transmission_overrides(
        &self,
        _: &BattleState,
        _: usize,
    ) -> Option<std::collections::HashMap<i32, i32>> {
        (self.0 == "向心加速度").then(|| {
            (0..self.1[I::Front])
                .map(|i| (i, self.1[I::Transmission]))
                .collect()
        })
    }
    fn get_fixed_power_modifier(&self, s: &BattleState, i: usize, k: &BattleSkillSpec) -> i32 {
        if self.0 == "向心加速度"
            && position(s.sides[i].current_pet(), k).is_some_and(|n| n < self.1[I::Front] as usize)
        {
            self.1[I::Spin]
        } else {
            0
        }
    }
    fn get_self_cost_increase(&self, s: &BattleState, i: usize, k: &BattleSkillSpec) -> i32 {
        if self.0 == "向心加速度"
            && position(s.sides[i].current_pet(), k).is_some_and(|n| n >= self.1[I::Front] as usize)
        {
            -self.1[I::Discount]
        } else {
            0
        }
    }
    fn get_energy_cost_change_multiplier(&self, _: &BattleState, _: usize) -> f64 {
        if self.0 == "鲸涛" {
            self.1[F::Double]
        } else {
            1.
        }
    }
    fn get_power_percent_delta(&self, _: &BattleState, _: usize, k: &BattleSkillSpec) -> f64 {
        if k.id == FOLLOW_UP {
            return 0.;
        }
        match self.0 {
            "虎啸" => -self.1[F::Penalty],
            "骑士誓言" => -self.1[F::OathPenalty],
            _ => 0.,
        }
    }
    fn get_incoming_damage_modifier(
        &self,
        s: &BattleState,
        defender: usize,
        _: &str,
        _: DamageSource,
        _: i32,
    ) -> f64 {
        if !matches!(self.0, "同调拟态" | "共鸣拟态")
            || !s.sides[defender]
                .current_pet()
                .trait_buffs
                .contains_key(DURATION)
        {
            return 1.;
        }
        1. - self.1[if self.0 == "共鸣拟态" {
            F::Echo
        } else {
            F::Echo2
        }]
    }
}

pub(crate) fn transform(s: &mut BattleState, i: usize) {
    match s.sides[i].current_pet().spec.trait_name.as_deref() {
        Some("鲸涛") => {
            s.sides[i]
                .current_pet_mut()
                .trait_buffs
                .insert(WHALE_TURN.into(), s.turn);
        }
        Some("网布窥天") => {
            let p = s.sides[i].current_pet();
            let swarm = s
                .global_skill_pool
                .get("虫群")
                .filter(|k| k.name == "虫群")
                .or_else(|| p.spec.skill_pool.iter().find(|k| k.name == "虫群"))
                .or_else(|| s.global_skill_pool.values().find(|k| k.name == "虫群"))
                .cloned();
            let Some(swarm) = swarm else {
                s.add_log("网布窥天缺少虫群技能定义，未替换技能".to_owned());
                return;
            };
            let p = s.sides[i].current_pet_mut();
            let first = p.skill_slot_order.first().copied().unwrap_or(0);
            if let Some(slot) = p.spec.skills.get_mut(first as usize) {
                *slot = swarm;
            } else if p.spec.skills.is_empty() {
                p.spec.skills.push(swarm);
                p.skill_slot_order = vec![0];
            }
        }
        _ => {}
    }
}

pub(crate) fn discount(s: &BattleState, i: usize, cfg: &Season) -> i32 {
    let p = s.sides[i].current_pet();
    if p.spec.trait_name.as_deref() == Some("鲸涛")
        && p.trait_buffs.get(WHALE_TURN) == Some(&s.turn)
    {
        cfg[I::Whale]
    } else {
        0
    }
}

pub(crate) fn resonate(s: &mut BattleState, key: &str, cfg: &Season) {
    if key.is_empty() {
        return;
    }
    let token = format!("{SEEN}{key}");
    for p in s.sides.iter_mut().flat_map(|h| &mut h.pets) {
        if p.fainted || p.trait_buffs.contains_key(&token) {
            continue;
        }
        let turns = match p.spec.trait_name.as_deref() {
            Some("共鸣拟态") => cfg[I::Short],
            Some("同调拟态") => cfg[I::Long],
            _ => continue,
        };
        p.trait_buffs.insert(token.clone(), 1);
        *p.trait_buffs.entry(DURATION.into()).or_default() += turns;
    }
}

pub(crate) fn end(p: &mut PetBattleState) {
    p.trait_buffs.remove(WHALE_TURN);
    if let Some(left) = p.trait_buffs.get_mut(DURATION) {
        *left -= 1;
        if *left <= 0 {
            p.trait_buffs.remove(DURATION);
        }
    }
}

pub(crate) fn reward(s: &mut BattleState, e: &BattleEngine, i: usize) {
    if s.sides[i].current_pet().spec.trait_name.as_deref() != Some("网布窥天") {
        return;
    }
    if let Some(cfg) = &e.rules().season6 {
        EngineContext::new_status(s, i)
            .with_rules(e.rules())
            .grant_random_devotion(i, cfg[I::Swarm]);
    }
}

const FOLLOW_UP: &str = "season6.follow_up";

/// Shared by preview and the real damage path. Use carried costs, before temporary adjustments.
pub(crate) fn follow_up(
    s: &BattleState,
    e: &BattleEngine,
    i: usize,
    j: usize,
) -> Option<(BattleSkillSpec, i32)> {
    let cfg = e.rules().season6.as_ref()?;
    let name = s.sides[i].current_pet().spec.trait_name.as_deref()?;
    let (hits, rate) = match name {
        "虎啸" => (cfg[I::RoarHits], cfg[I::Roar]),
        "骑士誓言" => (cfg[I::OathHits], cfg[I::Oath]),
        _ => return None,
    };
    let cost = s.sides[j]
        .current_pet()
        .spec
        .skills
        .iter()
        .filter(|k| !k.is_common)
        .fold(0i32, |n, k| n.saturating_add(k.energy_cost.max(0)));
    Some((
        BattleSkillSpec {
            id: FOLLOW_UP.into(),
            name: name.into(),
            power: cost.saturating_mul(rate),
            r#type: "ice".into(),
            category: "physical".into(),
            ..Default::default()
        },
        hits,
    ))
}
