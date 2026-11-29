//! 速度区：队伍/敌方速度行 + 环境分位 + 关键超越关系。
//!
//! 实际实现效果：
//! - 我方完整配置 → 单一速度；缺性格/个体 → min/max 区间；
//! - 环境分位 = 图鉴 662 形态满速分布（DBT-ANALYSIS-002）；
//! - 对位关系只做「快/慢/不确定」三态，不把区间中值伪装成确定速度。

use crate::model::{SpeedPercentile, SpeedRelation, SpeedRow, SpeedSection};
use crate::profile::ResolvedPet;
use crate::stats;

fn row(side: &str, pet: &ResolvedPet) -> SpeedRow {
    SpeedRow {
        side: side.to_string(),
        slot: pet.input.slot,
        pet: if pet.input.pet_name.is_empty() {
            format!("槽{}", pet.input.slot + 1)
        } else {
            pet.input.pet_name.clone()
        },
        speed: pet.speed,
        speed_min: pet.speed_min,
        speed_max: pet.speed_max,
        percentile: pet.speed.and_then(stats::speed_percentile),
        known: pet.speed.is_some(),
    }
}

fn relation(our: &ResolvedPet, their: &ResolvedPet) -> SpeedRelation {
    let mut relation = "uncertain".to_string();
    let mut margin = 0i64;
    match (our.speed, their.speed) {
        (Some(a), Some(b)) => {
            margin = a - b;
            relation = match a.cmp(&b) {
                std::cmp::Ordering::Greater => "outspeed",
                std::cmp::Ordering::Less => "outsped",
                std::cmp::Ordering::Equal => "tie",
            }
            .to_string();
        }
        (Some(a), None) => match (their.speed_min, their.speed_max) {
            (Some(min), Some(max)) => {
                if a < min {
                    relation = "outsped".to_string();
                    margin = a - min;
                } else if a > max {
                    relation = "outspeed".to_string();
                    margin = a - max;
                } else {
                    relation = "uncertain".to_string();
                    margin = 0;
                }
            }
            _ => {}
        },
        _ => {}
    }
    SpeedRelation {
        our_slot: our.input.slot,
        their_slot: their.input.slot,
        relation,
        margin,
    }
}

pub fn build(
    team: &[ResolvedPet],
    opponent: &[ResolvedPet],
    include_opponent: bool,
    rule_modifiers: &[crate::model::RuleModifierOut],
) -> SpeedSection {
    let env = stats::env_speeds();
    let env_percentiles = vec![
        SpeedPercentile {
            label: "环境p50".to_string(),
            value: env.p50,
        },
        SpeedPercentile {
            label: "环境p75".to_string(),
            value: env.p75,
        },
        SpeedPercentile {
            label: "环境p90".to_string(),
            value: env.p90,
        },
        SpeedPercentile {
            label: "环境p95".to_string(),
            value: env.p95,
        },
    ];

    let mut rows: Vec<SpeedRow> = team
        .iter()
        .filter(|p| !p.input.is_empty_slot())
        .map(|p| row("team", p))
        .collect();
    if include_opponent {
        rows.extend(
            opponent
                .iter()
                .filter(|p| !p.input.is_empty_slot())
                .map(|p| row("opponent", p)),
        );
    }

    let mut key_relations = Vec::new();
    if include_opponent {
        for ours in team.iter().filter(|p| !p.input.is_empty_slot()) {
            for theirs in opponent.iter().filter(|p| !p.input.is_empty_slot()) {
                key_relations.push(relation(ours, theirs));
            }
        }
    }

    let mut order_mode = "normal".to_string();
    let mut notes = Vec::new();
    for rule in rule_modifiers {
        match rule.kind.as_str() {
            "weather" => {
                let inverted = rule
                    .capability
                    .get("speed_order")
                    .and_then(|v| v.as_str())
                    .map(|v| v == "inverted")
                    .unwrap_or(false);
                if inverted {
                    order_mode = "inverted_if_dreamland".to_string();
                    notes.push(format!(
                        "{} 可开霞光梦境：天气生效期间速度层反转（慢者先手；priority/应对分支不受影响）",
                        rule.pet
                    ));
                }
            }
            "enemy_mark" => {
                let mark = rule.capability.get("mark").and_then(|v| v.as_str()).unwrap_or("");
                if mark == "slow" {
                    let stacks = rule.capability.get("stacks").and_then(|v| v.as_i64()).unwrap_or(0);
                    let per = rule.capability.get("per_stack").and_then(|v| v.as_i64()).unwrap_or(10);
                    notes.push(format!(
                        "{} 的减速印记：命中后敌方 -{} 速度（{} 层 × {}）",
                        rule.pet,
                        stacks * per,
                        stacks,
                        per
                    ));
                }
            }
            _ => {}
        }
    }

    SpeedSection {
        env_percentiles,
        rows,
        key_relations,
        order_mode,
        notes,
    }
}
