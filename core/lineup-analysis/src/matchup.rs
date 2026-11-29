//! 赛前 6v6 对位（ADR-368 P3 首批）。
//!
//! 输入已有 `opponent`（协议 0x3bc / 用户粘贴 / 先验技能），输出：
//! - 6×6 对位矩阵：先后手、我方确N / 可接N发、敌方确N / 可接N发、优劣势；
//! - 敌方首发候选（速度先验，无历史不给假概率）；
//! - 我方对每个敌方首发的应对；对每只敌方精灵的处理方案。
//!
//! 伤害全部走 `damage_eval`（damage_core 权威公式）；敌方技能未知时只给先后手/未知，
//! 不脑补伤害（L1-019）。霞光梦境只反转速度层，priority 不在本模块建模。

use crate::damage_eval;
use crate::model::{
    EnemyHandling, LeadCandidate, LineupAnalysisInput, MatchupCell, MatchupSection, OurLeadAnswer,
};
use crate::profile::ResolvedPet;

pub fn build(
    input: &LineupAnalysisInput,
    team: &[ResolvedPet],
    opponent: &[ResolvedPet],
    order_mode: &str,
) -> Option<MatchupSection> {
    if input.opponent.is_empty() || !input.config.include_opponent_plan {
        return None;
    }
    let our: Vec<&ResolvedPet> = team.iter().filter(|p| !p.input.is_empty_slot()).collect();
    let enemy: Vec<&ResolvedPet> = opponent.iter().filter(|p| !p.input.is_empty_slot()).collect();
    if our.is_empty() || enemy.is_empty() {
        return None;
    }

    let mut matrix = Vec::new();
    for a in &our {
        for d in &enemy {
            matrix.push(cell(a, d, order_mode, &input.config));
        }
    }
    matrix.sort_by(|a, b| {
        a.our_slot
            .cmp(&b.our_slot)
            .then(a.enemy_slot.cmp(&b.enemy_slot))
    });

    let mut leads: Vec<&ResolvedPet> = enemy.clone();
    leads.sort_by(|a, b| {
        b.speed
            .unwrap_or(b.input.base_stats.speed)
            .cmp(&a.speed.unwrap_or(a.input.base_stats.speed))
            .then(a.input.slot.cmp(&b.input.slot))
    });
    let lead_candidates: Vec<LeadCandidate> = leads
        .iter()
        .take(3)
        .map(|p| LeadCandidate {
            slot: p.input.slot,
            pet: p.input.pet_name.clone(),
            probability: None,
            source: "speed_prior".to_string(),
            confidence: "低".to_string(),
        })
        .collect();

    let our_lead_answers = lead_candidates
        .iter()
        .map(|lead| our_lead_answer(lead, &matrix, &our))
        .collect();

    let enemy_handling = enemy
        .iter()
        .map(|d| enemy_handling(d, &matrix))
        .collect();

    let mut notes = vec![
        "敌方首发按「可见名单 + 速度先验」排序；无对局历史时不给假概率".to_string(),
        "敌方技能/性格/个体可能是先验或未知；伤害只在技能已知时计算".to_string(),
    ];
    if order_mode == "inverted_if_dreamland" {
        notes.push("霞光梦境生效时速度顺序反转；本矩阵已按该模式比较先后手".to_string());
    }

    Some(MatchupSection {
        opponent_archetype: crate::archetype::detect(
            &input.opponent,
            opponent,
            &crate::profile::team_profile(&input.opponent, opponent),
            true,
        ),
        lead_candidates,
        matrix,
        our_lead_answers,
        enemy_handling,
        notes,
    })
}

fn stats(p: &ResolvedPet) -> Option<crate::model::StatBlock> {
    p.stats.clone().or_else(|| {
        let b = &p.input.base_stats;
        Some(crate::model::StatBlock {
            hp: b.hp,
            attack: b.attack,
            magic_attack: b.magic_attack,
            defense: b.defense,
            magic_defense: b.magic_defense,
            speed: b.speed,
        })
    })
}

fn faster(a: &ResolvedPet, d: &ResolvedPet, order_mode: &str) -> &'static str {
    let sa = a.speed.unwrap_or(a.input.base_stats.speed);
    let sd = d.speed.unwrap_or(d.input.base_stats.speed);
    let inverted = order_mode == "inverted_if_dreamland";
    let our_first = if inverted { sa < sd } else { sa > sd };
    if sa == sd {
        "tie"
    } else if our_first {
        "our_first"
    } else {
        "enemy_first"
    }
}

fn cell(
    a: &ResolvedPet,
    d: &ResolvedPet,
    order_mode: &str,
    _cfg: &crate::model::AnalysisConfig,
) -> MatchupCell {
    let a_stats = stats(a);
    let d_stats = stats(d);
    let (our_skill, our_damage, our_kills, our_survives) =
        match (a_stats.as_ref(), d_stats.as_ref()) {
            (Some(a_s), Some(d_s)) => {
                let a_pet = damage_eval::to_pet_stats(a_s);
                let d_pet = damage_eval::to_pet_stats(d_s);
                let a_types = damage_eval::type_list(&a.input.types);
                let d_types = damage_eval::type_list(&d.input.types);
                let attack = damage_eval::best_attack_damage(
                    &a_pet,
                    &a_types,
                    &a.input.skills,
                    &d_pet,
                    &d_types,
                );
                match attack {
                    Some((name, dmg)) => (
                        Some(name),
                        Some(dmg),
                        Some(damage_eval::kills_in(d_s.hp, dmg)),
                        Some(damage_eval::survives_hits(a_s.hp, dmg)),
                    ),
                    None => (None, None, None, None),
                }
            }
            _ => (None, None, None, None),
        };
    let (enemy_skill, enemy_damage, enemy_kills, enemy_survives) =
        match (a_stats.as_ref(), d_stats.as_ref()) {
            (Some(a_s), Some(d_s)) => {
                let a_pet = damage_eval::to_pet_stats(a_s);
                let d_pet = damage_eval::to_pet_stats(d_s);
                let a_types = damage_eval::type_list(&a.input.types);
                let d_types = damage_eval::type_list(&d.input.types);
                let attack = damage_eval::best_attack_damage(
                    &d_pet,
                    &d_types,
                    &d.input.skills,
                    &a_pet,
                    &a_types,
                );
                match attack {
                    Some((name, dmg)) => (
                        Some(name),
                        Some(dmg),
                        Some(damage_eval::kills_in(a_s.hp, dmg)),
                        Some(damage_eval::survives_hits(d_s.hp, dmg)),
                    ),
                    None => (None, None, None, None),
                }
            }
            _ => (None, None, None, None),
        };

    let speed_order = faster(a, d, order_mode);
    let assessment = assess(
        speed_order,
        our_kills,
        enemy_kills,
        our_damage.is_some(),
        enemy_damage.is_some(),
    );

    MatchupCell {
        our_slot: a.input.slot,
        our_pet: a.input.pet_name.clone(),
        enemy_slot: d.input.slot,
        enemy_pet: d.input.pet_name.clone(),
        speed_order: speed_order.to_string(),
        our_skill,
        our_damage,
        our_kills_in: our_kills,
        our_survives_hits: our_survives,
        enemy_skill,
        enemy_damage,
        enemy_kills_in: enemy_kills,
        enemy_survives_hits: enemy_survives,
        assessment: assessment.to_string(),
    }
}

fn assess(
    speed_order: &str,
    our_kills: Option<i32>,
    enemy_kills: Option<i32>,
    our_damage: bool,
    enemy_damage: bool,
) -> &'static str {
    if !our_damage && !enemy_damage {
        return "未知";
    }
    if !our_damage {
        return "劣势";
    }
    if !enemy_damage {
        return "优势";
    }
    let our_k = our_kills.unwrap_or(99);
    let enemy_k = enemy_kills.unwrap_or(99);
    if speed_order == "our_first" && our_k <= enemy_k {
        return "优势";
    }
    if speed_order == "enemy_first" && enemy_k <= our_k {
        return "劣势";
    }
    if our_k < enemy_k {
        "优势"
    } else if enemy_k < our_k {
        "劣势"
    } else {
        "均势"
    }
}

fn our_lead_answer(
    lead: &LeadCandidate,
    matrix: &[MatchupCell],
    our: &[&ResolvedPet],
) -> OurLeadAnswer {
    let mut candidates: Vec<(&ResolvedPet, &MatchupCell)> = our
        .iter()
        .filter_map(|p| {
            matrix
                .iter()
                .find(|c| c.our_slot == p.input.slot && c.enemy_slot == lead.slot)
                .map(|c| (*p, c))
        })
        .collect();
    candidates.sort_by(|(pa, ca), (pb, cb)| {
        score(cb)
            .partial_cmp(&score(ca))
            .unwrap_or(std::cmp::Ordering::Equal)
            .then(pa.input.slot.cmp(&pb.input.slot))
    });
    let (pet, cell) = match candidates.first() {
        Some(v) => *v,
        None => {
            return OurLeadAnswer {
                our_slot: 0,
                our_pet: String::new(),
                enemy_lead: lead.pet.clone(),
                enemy_slot: lead.slot,
                plan: vec!["无可用对位（我方名单为空）".to_string()],
                confidence: 0.0,
            }
        }
    };
    let mut plan = Vec::new();
    if cell.assessment == "优势" {
        plan.push(format!(
            "用{}首发对{}：{}，{}发可击杀",
            pet.input.pet_name,
            lead.pet,
            speed_text(&cell.speed_order),
            cell.our_kills_in.unwrap_or(9)
        ));
    } else if cell.assessment == "劣势" {
        plan.push(format!(
            "不建议{}硬留对{}：{}，优先换人/先手控",
            pet.input.pet_name, lead.pet, speed_text(&cell.speed_order)
        ));
    } else {
        plan.push(format!(
            "{}对{}：{}，按{}发换血节奏处理",
            pet.input.pet_name,
            lead.pet,
            speed_text(&cell.speed_order),
            cell.our_kills_in.unwrap_or(9)
        ));
    }
    if let Some(skill) = &cell.our_skill {
        plan.push(format!("首选技能：{}", skill));
    }
    OurLeadAnswer {
        our_slot: pet.input.slot,
        our_pet: pet.input.pet_name.clone(),
        enemy_lead: lead.pet.clone(),
        enemy_slot: lead.slot,
        plan,
        confidence: if cell.assessment == "未知" { 0.4 } else { 0.75 },
    }
}

fn enemy_handling(d: &ResolvedPet, matrix: &[MatchupCell]) -> EnemyHandling {
    let mut candidates: Vec<&MatchupCell> = matrix
        .iter()
        .filter(|c| c.enemy_slot == d.input.slot)
        .collect();
    candidates.sort_by(|a, b| {
        score(b)
            .partial_cmp(&score(a))
            .unwrap_or(std::cmp::Ordering::Equal)
            .then(a.our_slot.cmp(&b.our_slot))
    });
    let best = candidates.first().copied();
    let (answer_slot, answer_pet, plan, assessment) = match best {
        Some(c) => {
            let mut plan = vec![format!(
                "{}对{}：{}，{}发击杀；可接{}发",
                c.our_pet,
                c.enemy_pet,
                speed_text(&c.speed_order),
                c.our_kills_in.unwrap_or(9),
                c.our_survives_hits.unwrap_or(9)
            )];
            if let Some(skill) = &c.our_skill {
                plan.push(format!("用技能：{}", skill));
            }
            (c.our_slot, c.our_pet.clone(), plan, c.assessment.clone())
        }
        None => (0, String::new(), vec!["无可用答案".to_string()], "未知".to_string()),
    };
    EnemyHandling {
        enemy_slot: d.input.slot,
        enemy_pet: d.input.pet_name.clone(),
        answer_slot,
        answer_pet,
        assessment,
        plan,
        risk: String::new(),
    }
}

fn score(c: &MatchupCell) -> f64 {
    let rank = match c.assessment.as_str() {
        "优势" => 3.0,
        "均势" => 2.0,
        "劣势" => 1.0,
        _ => 0.0,
    };
    let kills = c.our_kills_in.unwrap_or(9) as f64;
    let survives = c.our_survives_hits.unwrap_or(0) as f64;
    let speed = if c.speed_order == "our_first" { 1.0 } else { 0.0 };
    rank * 10.0 + (10.0 - kills) + survives.min(4.0) + speed
}

fn speed_text(order: &str) -> &'static str {
    match order {
        "our_first" => "我方先手",
        "enemy_first" => "敌方先手",
        "tie" => "同速（按 priority/随机）",
        _ => "速度未知",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{AnalysisConfig, LineupPetInput, SkillInput};
    use crate::profile::resolve_team;
    use team_advisor::StatsLite;

    fn pet(slot: usize, name: &str, speed: i64, with_attack: bool) -> LineupPetInput {
        let mut skills = Vec::new();
        if with_attack {
            skills.push(SkillInput {
                uid: format!("s{slot}"),
                id: slot as i64 + 1,
                name: "测试攻击".to_string(),
                type_name: "normal".to_string(),
                category: "physical".to_string(),
                power: 100,
                cost: 2,
                priority: 0,
                hits: 1,
                ..Default::default()
            });
        }
        LineupPetInput {
            slot,
            form_uid: format!("form_{slot}"),
            pet_name: name.to_string(),
            types: vec!["normal".to_string()],
            base_stats: StatsLite {
                hp: 200,
                attack: 150,
                magic_attack: 80,
                defense: 100,
                magic_defense: 100,
                speed,
            },
            level: Some(60),
            nature: Some(crate::model::NatureInput {
                name: "坦率".to_string(),
            }),
            ivs: Some(crate::model::IvsInput {
                speed: 10,
                attack: 10,
                ..Default::default()
            }),
            skills,
            ..Default::default()
        }
    }

    fn build_case(
        our: Vec<LineupPetInput>,
        enemy: Vec<LineupPetInput>,
        order_mode: &str,
    ) -> MatchupSection {
        let cfg = AnalysisConfig::default();
        let input = LineupAnalysisInput {
            version: 1,
            source: crate::model::AnalysisSource::OwnTeam,
            config: cfg.clone(),
        resonance_magic_name: None,
            team: our.clone(),
            opponent: enemy.clone(),
            threats: Vec::new(),
            candidates: Vec::new(),
        };
        let our_r = resolve_team(&our, &cfg);
        let enemy_r = resolve_team(&enemy, &cfg);
        super::build(&input, &our_r, &enemy_r, order_mode).expect("应输出对位")
    }

    #[test]
    fn faster_attacker_is_advantage_and_can_kill() {
        let out = build_case(
            vec![pet(0, "我方快", 200, true)],
            vec![pet(0, "敌方慢", 100, true)],
            "normal",
        );
        assert_eq!(out.matrix.len(), 1);
        let cell = &out.matrix[0];
        assert_eq!(cell.speed_order, "our_first");
        assert_eq!(cell.assessment, "优势");
        assert!(cell.our_kills_in.unwrap_or(9) <= 5);
        assert!(cell.our_damage.unwrap_or(0) > 0);
        assert_eq!(out.our_lead_answers.len(), 1);
        assert_eq!(out.enemy_handling.len(), 1);
        assert!(out.enemy_handling[0].plan.join(" ").contains("发击杀"));
    }

    #[test]
    fn dreamland_inverts_speed_comparison_only() {
        let out = build_case(
            vec![pet(0, "我方慢", 100, true)],
            vec![pet(0, "敌方快", 200, true)],
            "inverted_if_dreamland",
        );
        assert_eq!(out.matrix[0].speed_order, "our_first");
        // 反转只影响先后手判断，不改变伤害/确N 字段。
        assert!(out.matrix[0].our_kills_in.is_some());
    }

    #[test]
    fn missing_enemy_skills_do_not_fabricate_damage() {
        let out = build_case(
            vec![pet(0, "我方", 120, true)],
            vec![pet(0, "敌方", 100, false)],
            "normal",
        );
        let cell = &out.matrix[0];
        assert!(cell.enemy_damage.is_none());
        assert!(cell.enemy_kills_in.is_none());
        assert_eq!(cell.assessment, "优势");
    }
}
