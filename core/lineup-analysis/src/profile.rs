//! 队伍特征层：最终属性、攻向、功能标签、速度带、克制覆盖、耐久与能耗。
//!
//! 实际实现效果：
//! - 只做「从已解析配置提取特征」，不做建议；
//! - 所有属性/速度来自 `stats`（其数值源 = damage_core）；
//! - 缺失配置 → 区间 + `data_quality`，不填默认值（L1-019）。

use std::collections::BTreeSet;

use damage_core::type_chart::full_type_chart;
use damage_core::TypeEffectiveness;

use crate::model::{
    AnalysisConfig, AttackDirectionCounts, BulkProfile, CoverageProfile, EnergyProfile,
    FunctionCounts, LineupPetInput, SpeedBand, StatBlock, StatRange, TeamProfile,
};
use crate::stats;
use crate::tags;

#[derive(Debug, Clone)]
pub struct ResolvedPet {
    pub input: LineupPetInput,
    pub stats: Option<StatBlock>,
    pub stats_range: Option<StatRange>,
    pub speed: Option<i64>,
    pub speed_min: Option<i64>,
    pub speed_max: Option<i64>,
    pub function_tags: Vec<String>,
    pub trait_tags: Vec<String>,
    /// 特性在开局是否成型：`ready` / `needs_setup` / `late_game` / `unknown`
    pub trait_readiness: String,
    /// 特性角色：`enabler` / `payoff` / `support` / `unknown`
    pub trait_role: String,
    pub trait_conditions: Vec<tags::TraitConditionEntry>,
    pub data_quality: Vec<String>,
}

/// 功能标签白名单（避免把 attack/mid_power 等通用标签塞进 UI 功能区）。
fn is_function_tag(tag: &str) -> bool {
    matches!(
        tag,
        "setup_speed"
            | "setup_attack"
            | "setup_magic"
            | "setup_defense"
            | "setup_mixed"
            | "recovery"
            | "priority"
            | "weather"
            | "hazard"
            | "hazard_clear"
            | "status"
            | "debuff"
            | "debuff_speed"
            | "debuff_defense"
            | "defense"
            | "shield"
            | "switch_self"
            | "self_destruct"
            | "counter"
            | "interrupt"
            | "energy_control"
            | "life_steal"
            | "stat_clear"
            | "trap"
            | "phazing"
            | "revive"
            | "power_scaling"
            | "repeat_scaling"
            | "switch_scaling"
            | "team_buff"
            | "stat_swap"
            | "debuff_double"
    )
}

fn infer_tags_from_fields(skill: &crate::model::SkillInput) -> Vec<String> {
    let mut tags = BTreeSet::new();
    if skill.is_defense() {
        tags.insert("defense".to_string());
        tags.insert("shield".to_string());
    }
    if skill.priority > 0 {
        tags.insert("priority".to_string());
    }
    tags.into_iter().collect()
}

pub fn resolve_pet(pet: &LineupPetInput, cfg: &AnalysisConfig) -> ResolvedPet {
    // 空槽：只报一条「空槽」，不再逐项报性格/个体/血脉/技能缺失。
    // 空槽的配置字段必然全空，逐项列出只是噪音（用户 2026-11-20 反馈）。
    if pet.is_empty_slot() {
        return ResolvedPet {
            input: pet.clone(),
            stats: None,
            stats_range: None,
            speed: None,
            speed_min: None,
            speed_max: None,
            function_tags: Vec::new(),
            trait_tags: Vec::new(),
            trait_readiness: "unknown".to_string(),
            trait_role: "unknown".to_string(),
            trait_conditions: Vec::new(),
            data_quality: vec!["空槽".to_string()],
        };
    }

    let (stats_block, stats_range) = stats::resolve_stats(pet, cfg);
    let (speed_min, speed_max) = stats::speed_bounds(pet, cfg);
    let speed = stats_block
        .as_ref()
        .map(|s| s.speed)
        .or_else(|| match (speed_min, speed_max) {
            (Some(min), Some(max)) if min == max => Some(min),
            _ => None,
        });

    let mut function_tags = BTreeSet::new();
    let mut data_quality = Vec::new();
    if pet.nature.is_none() {
        data_quality.push("性格未知，速度/伤害用区间".to_string());
    }
    if pet.ivs.is_none() {
        data_quality.push("个体未知，速度/伤害用区间".to_string());
    }
    if pet.skills.is_empty() {
        data_quality.push("未配置技能".to_string());
    }
    for skill in &pet.skills {
        if !skill.uid.is_empty() && tags::skill_entry(&skill.uid).is_none() {
            data_quality.push(format!("技能标签未收录：{}", skill.name));
        }
        let skill_tags = tags::skill_tags(&skill.uid);
        if skill_tags.is_empty() {
            for tag in infer_tags_from_fields(skill) {
                function_tags.insert(tag);
            }
        } else {
            for tag in skill_tags {
                if is_function_tag(tag) {
                    function_tags.insert(tag.clone());
                }
            }
        }
    }

    let trait_name = pet.trait_name.as_deref().unwrap_or("");
    let trait_tags = tags::trait_tags(trait_name).to_vec();
    let trait_readiness = tags::trait_readiness(trait_name).to_string();
    let trait_role = tags::trait_role(trait_name).to_string();
    let trait_conditions = tags::trait_conditions(trait_name).to_vec();
    if !trait_name.is_empty() && trait_tags.is_empty() {
        data_quality.push(format!("特性未收录材料：{trait_name}"));
    }
    if !trait_name.is_empty() && trait_tags.iter().any(|t| t == "dynamic_level") {
        data_quality.push(format!(
            "{trait_name} 为动态等级特性：速度/伤害按静态等级口径，实局随回合变化（ADR-338）"
        ));
    }

    ResolvedPet {
        input: pet.clone(),
        stats: stats_block,
        stats_range,
        speed,
        speed_min,
        speed_max,
        function_tags: function_tags.into_iter().collect(),
        trait_tags,
        trait_readiness,
        trait_role,
        trait_conditions,
        data_quality,
    }
}

pub fn resolve_team(team: &[LineupPetInput], cfg: &AnalysisConfig) -> Vec<ResolvedPet> {
    team.iter().map(|pet| resolve_pet(pet, cfg)).collect()
}

pub fn attack_direction(pet: &LineupPetInput) -> String {
    let mut physical = 0i64;
    let mut magical = 0i64;
    for skill in &pet.skills {
        if !skill.is_attack() || skill.power <= 0 {
            continue;
        }
        let value = skill.power * skill.hits_or_one() as i64;
        if skill.category == "physical" {
            physical += value;
        } else {
            magical += value;
        }
    }
    if physical == 0 && magical == 0 {
        return "none".to_string();
    }
    if magical == 0 {
        return "physical".to_string();
    }
    if physical == 0 {
        return "magical".to_string();
    }
    let (low, high) = if physical < magical {
        (physical, magical)
    } else {
        (magical, physical)
    };
    if (low as f64) / (high as f64) < 0.34 {
        if physical > magical {
            "physical".to_string()
        } else {
            "magical".to_string()
        }
    } else {
        "mixed".to_string()
    }
}

fn type_label(ty: damage_core::element_type::ElementType) -> String {
    ty.label().to_string()
}

pub fn coverage(team: &[LineupPetInput]) -> CoverageProfile {
    let chart = full_type_chart();
    let members: Vec<team_advisor::MemberInput> = team
        .iter()
        .filter(|p| !p.is_empty_slot())
        .map(|p| team_advisor::MemberInput {
            defensive_types: p.types.clone(),
            attack_skill_types: p
                .skills
                .iter()
                .filter(|s| s.is_attack())
                .map(|s| s.type_name.clone())
                .collect(),
        })
        .collect();

    let uncovered = team_advisor::compute_uncovered(&members)
        .into_iter()
        .map(type_label)
        .collect::<Vec<_>>();

    // 只统计**本队实际携带的攻击属性**（不是全 18 属性的全集）——
    // 否则任何队伍都会显示「覆盖 18 个属性」，把分析变成假绿。
    let mut our_attack_types: Vec<damage_core::element_type::ElementType> = Vec::new();
    for pet in team.iter().filter(|p| !p.is_empty_slot()) {
        for skill in pet.skills.iter().filter(|s| s.is_attack()) {
            if let Some(ty) = team_advisor::parse_type(&skill.type_name) {
                if !our_attack_types.contains(&ty) {
                    our_attack_types.push(ty);
                }
            }
        }
    }

    let mut super_effective = Vec::new();
    let mut resisted = Vec::new();
    for defend in team_advisor::ALL_TYPES {
        let has_super = our_attack_types
            .iter()
            .any(|attack| chart.effectiveness_of(*attack, defend) == TypeEffectiveness::Weak);
        if has_super {
            super_effective.push(type_label(defend));
        } else {
            resisted.push(type_label(defend));
        }
    }

    CoverageProfile {
        super_effective_types: super_effective,
        uncovered_types: uncovered,
        resisted_types: resisted,
    }
}

fn median(values: &[i64]) -> i64 {
    if values.is_empty() {
        return 0;
    }
    let mut sorted = values.to_vec();
    sorted.sort_unstable();
    sorted[sorted.len() / 2]
}

pub fn effective_stats_or_base(pet: &ResolvedPet) -> Option<StatBlock> {
    if let Some(stats) = &pet.stats {
        return Some(stats.clone());
    }
    if let Some(range) = &pet.stats_range {
        // 用区间中值做队伍特征，避免单侧偏置；具体建议不消费该值。
        return Some(StatBlock {
            hp: (range.min.hp + range.max.hp) / 2,
            attack: (range.min.attack + range.max.attack) / 2,
            magic_attack: (range.min.magic_attack + range.max.magic_attack) / 2,
            defense: (range.min.defense + range.max.defense) / 2,
            magic_defense: (range.min.magic_defense + range.max.magic_defense) / 2,
            speed: (range.min.speed + range.max.speed) / 2,
        });
    }
    let base = &pet.input.base_stats;
    if base.hp == 0 && base.speed == 0 {
        return None;
    }
    Some(StatBlock {
        hp: base.hp,
        attack: base.attack,
        magic_attack: base.magic_attack,
        defense: base.defense,
        magic_defense: base.magic_defense,
        speed: base.speed,
    })
}

pub fn team_profile(team: &[LineupPetInput], resolved: &[ResolvedPet]) -> TeamProfile {
    let mut attack_direction_counts = AttackDirectionCounts::default();
    for pet in team.iter().filter(|p| !p.is_empty_slot()) {
        match attack_direction(pet).as_str() {
            "physical" => attack_direction_counts.physical += 1,
            "magical" => attack_direction_counts.magical += 1,
            "mixed" => attack_direction_counts.mixed += 1,
            _ => attack_direction_counts.none += 1,
        }
    }

    let speeds: Vec<i64> = resolved
        .iter()
        .filter(|p| !p.input.is_empty_slot())
        .filter_map(|p| p.speed.or_else(|| match (p.speed_min, p.speed_max) {
            (Some(min), Some(max)) => Some((min + max) / 2),
            _ => None,
        }))
        .collect();
    let env = stats::env_speeds();
    let speed_band = SpeedBand {
        min: speeds.iter().copied().min().unwrap_or(0),
        median: median(&speeds),
        max: speeds.iter().copied().max().unwrap_or(0),
        p50: env.p50,
        p75: env.p75,
        p90: env.p90,
        p95: env.p95,
    };

    let mut bulk_physical = 0f64;
    let mut bulk_magical = 0f64;
    let mut bulk_count = 0usize;
    for pet in resolved.iter().filter(|p| !p.input.is_empty_slot()) {
        if let Some(stats) = effective_stats_or_base(pet) {
            bulk_physical += stats.hp as f64 * stats.defense as f64 / 1000.0;
            bulk_magical += stats.hp as f64 * stats.magic_defense as f64 / 1000.0;
            bulk_count += 1;
        }
    }

    let mut functions = FunctionCounts::default();
    for pet in resolved.iter().filter(|p| !p.input.is_empty_slot()) {
        for tag in &pet.function_tags {
            match tag.as_str() {
                "setup_speed" | "setup_attack" | "setup_magic" | "setup_defense" | "setup_mixed" => {
                    functions.setup += 1
                }
                "recovery" => functions.recovery += 1,
                "priority" => functions.priority += 1,
                "weather" => functions.weather += 1,
                "hazard" => functions.hazard += 1,
                "hazard_clear" => functions.hazard_clear += 1,
                "status" | "debuff" | "debuff_speed" | "debuff_defense" | "stat_swap" => {
                    functions.control += 1
                }
                "defense" => functions.defense += 1,
                "shield" => functions.shield += 1,
                "phazing" => functions.phazing += 1,
                "switch_self" => functions.switch_self += 1,
                "self_destruct" => functions.self_destruct += 1,
                _ => {}
            }
        }
    }

    let costs: Vec<i64> = team
        .iter()
        .flat_map(|p| p.skills.iter().map(|s| s.cost).collect::<Vec<_>>())
        .filter(|c| *c > 0)
        .collect();
    let all_costs: Vec<i64> = team
        .iter()
        .flat_map(|p| p.skills.iter().map(|s| s.cost).collect::<Vec<_>>())
        .collect();

    // P5.1 能耗账（用户 2026-11-21：回合制本质同卡牌游戏，能耗是配队维度）：
    // 0 费填充精灵 / 回能精灵 / 应对技计数 / 费用曲线 / 逐只待检查。
    let skill_tags_of = |s: &crate::model::SkillInput| -> &'static [String] {
        if !s.uid.is_empty() {
            tags::skill_tags(&s.uid)
        } else {
            tags::skill_tags_by_name(&s.name)
        }
    };
    let mut zero_cost_pets = 0usize;
    let mut energy_recovery_pets = 0usize;
    let mut counter_skills = 0usize;
    let mut checks = Vec::new();
    for pet in team.iter().filter(|p| !p.is_empty_slot()) {
        let has_zero = pet.skills.iter().any(|s| s.cost == 0);
        let has_recovery = pet.skills.iter().any(|s| skill_tags_of(s).iter().any(|t| t == "energy_gain"));
        let counter_count = pet
            .skills
            .iter()
            .filter(|s| skill_tags_of(s).iter().any(|t| t == "counter"))
            .count();
        counter_skills += counter_count;
        if has_zero {
            zero_cost_pets += 1;
        }
        if has_recovery {
            energy_recovery_pets += 1;
        }

        // 待检查（对齐同行「队伍检查 · 技能」的教学式口径）。
        let mut issues = Vec::new();
        let has_defense = pet.skills.iter().any(|s| s.is_defense());
        let has_status = pet.skills.iter().any(|s| skill_tags_of(s).iter().any(|t| t == "status_move"));
        if !has_defense && !has_status {
            issues.push("无防御/状态技".to_string());
        }
        if counter_count == 0 {
            issues.push("无应对技".to_string());
        }
        let pet_costs: Vec<i64> = pet.skills.iter().map(|s| s.cost).collect();
        let min_cost = pet_costs.iter().copied().min().unwrap_or(0);
        if !pet_costs.is_empty() && min_cost >= 3 {
            issues.push(format!("最低 {min_cost} 费起手（无低费填充）"));
        }
        if !issues.is_empty() {
            let mut advice = Vec::new();
            if issues.iter().any(|i| i.contains("防御")) {
                advice.push(
                    "防御/状态技给这只精灵攻击以外的选择（挡刀/强化）；均未携带时，不宜攻击的回合没有技能可用".to_string(),
                );
            }
            if issues.iter().any(|i| i.contains("应对")) {
                advice.push(
                    "对手使用对应类型技能时，应对技先手发动；未携带时即便预判到对手行动也无法反制".to_string(),
                );
            }
            if issues.iter().any(|i| i.contains("填充")) {
                advice.push(
                    "能量枯竭回合只能聚能；补一个 0-1 费技能让空能回合仍有输出或干扰".to_string(),
                );
            }
            checks.push(crate::model::EnergyCheck {
                slot: pet.slot,
                pet: if pet.pet_name.is_empty() {
                    format!("槽{}", pet.slot + 1)
                } else {
                    pet.pet_name.clone()
                },
                issues,
                advice: advice.join("；"),
            });
        }
    }

    let mut curve = [(0i64, 0usize), (1, 0), (2, 0), (3, 0), (4, 0)];
    for c in &all_costs {
        let idx = match *c {
            0 => 0,
            1 => 1,
            2 => 2,
            3 => 3,
            _ => 4,
        };
        curve[idx].1 += 1;
    }
    let cost_curve = curve
        .into_iter()
        .map(|(fee, count)| crate::model::CostBucket {
            label: if fee >= 4 { "4+".to_string() } else { fee.to_string() },
            count,
        })
        .collect();

    let energy = EnergyProfile {
        avg_cost: if costs.is_empty() {
            0.0
        } else {
            costs.iter().sum::<i64>() as f64 / costs.len() as f64
        },
        high_cost_count: costs.iter().filter(|c| **c >= 4).count(),
        zero_cost_pets,
        energy_recovery_pets,
        counter_skills,
        cost_curve,
        checks,
    };

    TeamProfile {
        attack_direction: attack_direction_counts,
        speed_band,
        coverage: coverage(team),
        bulk: BulkProfile {
            physical: if bulk_count > 0 {
                bulk_physical / bulk_count as f64
            } else {
                0.0
            },
            magical: if bulk_count > 0 {
                bulk_magical / bulk_count as f64
            } else {
                0.0
            },
        },
        functions,
        energy,
    }
}
