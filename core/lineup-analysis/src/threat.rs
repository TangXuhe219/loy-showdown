//! 威胁应答矩阵：对每个环境威胁，找出我方「能杀 / 能接」的精灵与技能。
//!
//! 实际实现效果：
//! - 复用 `team_advisor::threat_stats` 的假设配装口径（无配装时 60 级 IV0 保守基准）；
//! - 伤害全部走 `damage_eval` → `team_advisor::duel_damage`（damage_core 权威公式）；
//! - 每只威胁输出 top3 应答；无应答 → 空数组（UI 显示「无解」，这是最大风险）。
//!
//! 注意：特性条件型增伤/减伤未进伤害阈值（DBT-ANALYSIS-001）；敌方技能使用率
//! 是环境先验/实测混用（DBT-ANALYSIS-006），这些由上层 `data_quality` 标注。

use crate::damage_eval;
use crate::model::{Answer, ThreatRow};
use crate::profile::{effective_stats_or_base, ResolvedPet};

pub fn build(team: &[ResolvedPet], threats: &[team_advisor::ThreatV2]) -> Vec<ThreatRow> {
    let mut rows = Vec::new();
    for threat in threats {
        let threat_stats = team_advisor::threat_stats(&threat.stats, threat);
        let threat_types = damage_eval::type_list(&threat.defensive_types);
        let threat_hp = threat_stats.hp as i64;

        let mut answers = Vec::new();
        for pet in team.iter().filter(|p| !p.input.is_empty_slot()) {
            let Some(stats) = effective_stats_or_base(pet) else {
                continue;
            };
            let our_stats = damage_eval::to_pet_stats(&stats);
            let our_types = damage_eval::type_list(&pet.input.types);
            let Some((skill_name, our_damage)) = damage_eval::best_attack_damage(
                &our_stats,
                &our_types,
                &pet.input.skills,
                &threat_stats,
                &threat_types,
            ) else {
                continue;
            };
            let kills_in = damage_eval::kills_in(threat_hp, our_damage);
            let (_, their_damage) =
                damage_eval::threat_best_attack(threat, &threat_stats, &our_stats, &our_types)
                    .unwrap_or_else(|| ("—".to_string(), 0));
            let survives_hits = damage_eval::survives_hits(stats.hp, their_damage);
            let assessment = if kills_in <= 2 && survives_hits >= 2 {
                "稳定解".to_string()
            } else if kills_in <= 2 && survives_hits == 1 {
                "互换".to_string()
            } else if kills_in <= 2 {
                "先手解".to_string()
            } else if survives_hits >= 3 {
                "可耗".to_string()
            } else {
                "无解".to_string()
            };
            answers.push(Answer {
                slot: pet.input.slot,
                pet: pet.input.pet_name.clone(),
                skill: skill_name,
                kills_in,
                survives_hits,
                assessment,
            });
        }

        answers.sort_by(|a, b| {
            let rank = |x: &Answer| match x.assessment.as_str() {
                "稳定解" => 0,
                "先手解" => 1,
                "互换" => 2,
                "可耗" => 3,
                _ => 4,
            };
            rank(a)
                .cmp(&rank(b))
                .then(a.kills_in.cmp(&b.kills_in))
                .then(b.survives_hits.cmp(&a.survives_hits))
                .then(a.slot.cmp(&b.slot))
        });
        answers.truncate(3);

        rows.push(ThreatRow {
            threat: threat.pet_name.clone(),
            threat_types: threat.defensive_types.clone(),
            weight: 1.0,
            answers,
        });
    }

    // 最大风险优先：无应答 / 应答少者在前。
    rows.sort_by(|a, b| {
        a.answers
            .len()
            .cmp(&b.answers.len())
            .then(a.threat.cmp(&b.threat))
    });
    rows
}

/// 统计「至少有一个稳定解/先手解/互换」的威胁数（投影用）。
pub fn answered_count(rows: &[ThreatRow]) -> usize {
    rows.iter()
        .filter(|row| {
            row.answers
                .iter()
                .any(|a| matches!(a.assessment.as_str(), "稳定解" | "先手解" | "互换"))
        })
        .count()
}
