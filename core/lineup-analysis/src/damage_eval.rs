//! 伤害评估共用件（威胁应答 / 性格 / 个体 / 技能建议）。
//!
//! 实际实现效果：所有伤害都走 `team_advisor::duel_damage`（damage_core 权威公式）；
//! 本模块只负责「从输入取技能/属性 → 选最优技能 → 算击杀/可接发数」，不复制公式。

use crate::model::{SkillInput, StatBlock};
use crate::profile::ResolvedPet;

pub fn type_list(names: &[String]) -> Vec<damage_core::element_type::ElementType> {
    names
        .iter()
        .filter_map(|n| team_advisor::parse_type(n))
        .collect()
}

pub fn to_pet_stats(block: &StatBlock) -> damage_core::PetStats {
    damage_core::PetStats::new(
        block.hp as i32,
        block.attack as i32,
        block.magic_attack as i32,
        block.defense as i32,
        block.magic_defense as i32,
        block.speed as i32,
    )
}

pub fn best_attack_damage(
    attacker: &damage_core::PetStats,
    attacker_types: &[damage_core::element_type::ElementType],
    skills: &[SkillInput],
    defender: &damage_core::PetStats,
    defender_types: &[damage_core::element_type::ElementType],
) -> Option<(String, i64)> {
    let mut best: Option<(String, i64)> = None;
    for skill in skills.iter().filter(|s| s.is_attack() && s.power > 0) {
        let lite = skill.to_skill_lite();
        let damage = team_advisor::duel_damage(
            attacker,
            attacker_types,
            &lite,
            defender,
            defender_types,
        );
        if damage <= 0 {
            continue;
        }
        let better = match &best {
            None => true,
            Some((_, current)) => damage as i64 > *current,
        };
        if better {
            best = Some((skill.name.clone(), damage as i64));
        }
    }
    best
}

pub fn threat_best_attack(
    threat: &team_advisor::ThreatV2,
    threat_stats: &damage_core::PetStats,
    defender: &damage_core::PetStats,
    defender_types: &[damage_core::element_type::ElementType],
) -> Option<(String, i64)> {
    let threat_types = type_list(&threat.defensive_types);
    let mut best: Option<(String, i64)> = None;
    for skill in &threat.attack_skills {
        if skill.power <= 0 || !(skill.category == "physical" || skill.category == "magical") {
            continue;
        }
        let damage = team_advisor::duel_damage(
            threat_stats,
            &threat_types,
            skill,
            defender,
            defender_types,
        );
        if damage <= 0 {
            continue;
        }
        let better = match &best {
            None => true,
            Some((_, current)) => damage as i64 > *current,
        };
        if better {
            best = Some((skill.name.clone(), damage as i64));
        }
    }
    best
}

pub fn kills_in(hp: i64, damage: i64) -> i32 {
    if damage <= 0 {
        return 99;
    }
    (((hp + damage - 1) / damage) as i32).min(9)
}

pub fn survives_hits(hp: i64, damage: i64) -> i32 {
    if damage <= 0 {
        return 99;
    }
    (((hp + damage - 1) / damage) as i32).min(9)
}

/// 对一只已解析精灵 + 指定威胁，给出我方最优技能与击杀数。
pub fn answer_for(
    pet: &ResolvedPet,
    stats: &StatBlock,
    threat_stats: &damage_core::PetStats,
    threat_types: &[damage_core::element_type::ElementType],
) -> Option<(String, i32)> {
    let attacker = to_pet_stats(stats);
    let attacker_types = type_list(&pet.input.types);
    let (skill, damage) =
        best_attack_damage(&attacker, &attacker_types, &pet.input.skills, threat_stats, threat_types)?;
    Some((skill, kills_in(threat_stats.hp as i64, damage)))
}
