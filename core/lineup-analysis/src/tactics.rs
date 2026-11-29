//! 通用战术画像（ADR-368 P5）：对**任意阵容**恒常输出的分析维度，
//! 不依赖命名包/知识条命中。方法论来源 = 《洛手PVP圣经》/网课第七期/电鹿/冥古龙队
//! 视频教学（用户 2026-11-21 拍板「抽通用做法适配任意阵容」）。
//!
//! 五个维度：
//! - 压力六维（属性/速度/击杀/能量/魔力值/场下）：score 0..1 + 证据；
//! - 起点终点：谁抢资源（首发候选）/ 谁是资源受益人（终端）；
//! - 有效种族值：按攻向砍掉用不到的攻击项；
//! - MU 姿态：对环境打法逐个判「稳扎稳打 / 大胆猜拳」；
//! - 愿力经济学：血脉→愿力冲击打击面账（引擎实现口径，CORR-LINEUP-037）。
//!
//! 数值全部复用 damage_eval / 既有 profile；不引入新的伤害实现（L1-016/L1-018）。
//! ✅ 符合 L1-003（纯逻辑）/ L1-019（近似在 evidence 里显式说明）

use std::collections::BTreeSet;

use serde::Deserialize;

use crate::damage_eval;
use crate::model::{
    BstRow, EffectiveBst, MetaStance, PressureDim, RoleAssignment, RoleSlot, TacticalProfile,
    ThreatRow, WishPowerSection, WishRow,
};
use crate::profile::{attack_direction, effective_stats_or_base, ResolvedPet};
use crate::tags;

/// 愿力冲击引擎参数（battle-core resonance_phase_resolver 实现真值）。
pub const WISH_STRIKE_POWER: i64 = 80;
pub const WISH_STRIKE_COST: i64 = 2;

const META_PETS_JSON: &str = include_str!("../data/meta_pets.json");
const BLOODLINE_MOVES_JSON: &str = include_str!("../data/bloodline_moves.json");
const PLAYBOOKS_JSON: &str = include_str!("../../../assets/seed_data/lineup_playbooks.json");

#[derive(Debug, Default, Deserialize)]
struct MetaPetFile {
    #[serde(default)]
    pets: std::collections::BTreeMap<String, MetaPetEntry>,
}

#[derive(Debug, Clone, Deserialize)]
struct MetaPetEntry {
    #[serde(default)]
    types: Vec<String>,
    #[serde(default)]
    stats: team_advisor::StatsLite,
    #[serde(default)]
    attacks: Vec<MetaAttack>,
}

#[derive(Debug, Clone, Deserialize)]
struct MetaAttack {
    #[serde(default)]
    name: String,
    #[serde(default)]
    r#type: String,
    #[serde(default)]
    category: String,
    #[serde(default)]
    power: i64,
}

#[derive(Debug, Default, Deserialize)]
struct BloodlineFile {
    #[serde(default)]
    by_form_uid: std::collections::BTreeMap<String, BloodlineForm>,
}

#[derive(Debug, Default, Deserialize)]
struct BloodlineForm {
    #[serde(default)]
    moves: std::collections::BTreeMap<String, BloodlineMove>,
}

#[derive(Debug, Clone, Default, Deserialize)]
struct BloodlineMove {
    #[serde(default)]
    name: String,
    #[serde(default)]
    category: String,
    #[serde(default)]
    power: i64,
}

#[derive(Debug, Default, Deserialize)]
struct PlaybookFile {
    #[serde(default)]
    playbooks: Vec<PlaybookEntry>,
}

#[derive(Debug, Default, Deserialize)]
struct PlaybookEntry {
    #[serde(default)]
    id: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    signature_pets: Vec<String>,
}

fn meta_pets() -> MetaPetFile {
    serde_json::from_str(META_PETS_JSON).unwrap_or_default()
}

fn bloodline_moves() -> BloodlineFile {
    serde_json::from_str(BLOODLINE_MOVES_JSON).unwrap_or_default()
}

fn playbook_entries() -> Vec<PlaybookEntry> {
    serde_json::from_str::<PlaybookFile>(PLAYBOOKS_JSON)
        .unwrap_or_default()
        .playbooks
}

/// 主入口：`team` = 已解析队伍；`threat_rows` / `profile` 由 lib.rs 传入（同一口径复用）。
#[allow(clippy::too_many_arguments)]
pub fn build(
    team: &[ResolvedPet],
    threat_rows: &[ThreatRow],
    resonance: Option<&str>,
    env: &crate::stats::EnvSpeeds,
) -> TacticalProfile {
    let live: Vec<&ResolvedPet> = team.iter().filter(|p| !p.input.is_empty_slot()).collect();
    TacticalProfile {
        pressure: pressure(&live, threat_rows, env),
        roles: roles(&live, env),
        effective_bst: effective_bst(&live),
        meta_stance: meta_stance(&live),
        wish_power: wish_power(&live, threat_rows, resonance),
    }
}

fn label(kind: &str) -> &'static str {
    match kind {
        "type" => "属性压力",
        "speed" => "速度压力",
        "kill" => "击杀压力",
        "energy" => "能量余裕",
        "magic" => "魔力值/愿力",
        "bench" => "场下压力",
        _ => "未知",
    }
}

fn pressure(
    live: &[&ResolvedPet],
    threat_rows: &[ThreatRow],
    env: &crate::stats::EnvSpeeds,
) -> Vec<PressureDim> {
    let mut out = Vec::new();

    // 属性压力：克制覆盖 / 18。
    let se_count = live
        .iter()
        .flat_map(|p| super_types_of(p))
        .collect::<BTreeSet<_>>()
        .len();
    let mut evidence = vec![format!("克制覆盖 {se_count}/18 属性")];
    if se_count < 12 {
        evidence.push("覆盖偏窄：对手容易找到全队打不动的联防位".to_string());
    }
    out.push(PressureDim {
        kind: "type".into(),
        label: label("type").into(),
        score: (se_count as f64 / 18.0).clamp(0.0, 1.0),
        evidence,
    });

    // 速度压力：环境 p50 以上占比 + 最高速。
    let speeds: Vec<i64> = live
        .iter()
        .filter_map(|p| effective_stats_or_base(p).map(|s| s.speed))
        .collect();
    let above_p50 = speeds.iter().filter(|s| **s >= env.p50).count();
    let max_speed = speeds.iter().copied().max().unwrap_or(0);
    let ratio = if speeds.is_empty() {
        0.0
    } else {
        above_p50 as f64 / speeds.len() as f64
    };
    out.push(PressureDim {
        kind: "speed".into(),
        label: label("speed").into(),
        score: ratio,
        evidence: vec![
            format!("环境 p50（{}）以上 {above_p50}/{} 只", env.p50, speeds.len()),
            format!("全队最高速 {max_speed}（环境 p90={} p95={}）", env.p90, env.p95),
        ],
    });

    // 击杀压力：环境威胁稳定应答率。
    let answered = crate::threat::answered_count(threat_rows);
    let total = threat_rows.len();
    let ratio = if total == 0 {
        0.0
    } else {
        answered as f64 / total as f64
    };
    let mut evidence = vec![format!("对环境威胁有稳定应答 {answered}/{total}")];
    if total > 0 && ratio < 0.5 {
        evidence.push("过半威胁无稳定解：要么补打击面，要么按愿力经济学做交换预算".to_string());
    }
    out.push(PressureDim {
        kind: "kill".into(),
        label: label("kill").into(),
        score: ratio,
        evidence,
    });

    // 能量余裕：平均能耗越低越充裕（avg 2.0 ≈ 0.71；3.5 以上归零）。
    // 与 profile.energy.avg_cost 同口径：0 费不计入均值（0 费单独计数），避免同报告两个平均数。
    let costs: Vec<i64> = live
        .iter()
        .flat_map(|p| p.input.skills.iter().map(|s| s.cost))
        .filter(|c| *c > 0)
        .collect();
    let avg_cost = if costs.is_empty() {
        0.0
    } else {
        costs.iter().sum::<i64>() as f64 / costs.len() as f64
    };
    let high_cost = live
        .iter()
        .filter(|p| p.input.skills.iter().any(|s| s.cost >= 4))
        .count();
    // 能耗账四要素（对齐同行「能量」卡组；用户 2026-11-21 拍板能耗 = 配队维度）。
    let zero_pets = live
        .iter()
        .filter(|p| p.input.skills.iter().any(|s| s.cost == 0))
        .count();
    let recovery_pets = live
        .iter()
        .filter(|p| {
            p.input.skills.iter().any(|s| {
                let t = if s.uid.is_empty() {
                    tags::skill_tags_by_name(&s.name)
                } else {
                    tags::skill_tags(&s.uid)
                };
                t.iter().any(|x| x == "energy_gain")
            })
        })
        .count();
    let counter_skills: usize = live
        .iter()
        .map(|p| {
            p.input
                .skills
                .iter()
                .filter(|s| {
                    let t = if s.uid.is_empty() {
                        tags::skill_tags_by_name(&s.name)
                    } else {
                        tags::skill_tags(&s.uid)
                    };
                    t.iter().any(|x| x == "counter")
                })
                .count()
        })
        .sum();
    let mut energy_evidence = vec![
        format!("平均能耗 {avg_cost:.2}（≥3.5 视为枯竭）"),
        format!("携带 4 费以上技能的精灵 {high_cost}/{} 只", live.len()),
        format!("0 费填充精灵 {zero_pets}/{} 只（空能回合仍有事做）", live.len()),
        format!("回能精灵 {recovery_pets}/{} 只；应对技 {counter_skills} 个（先手反制）", live.len()),
    ];
    if zero_pets == 0 && recovery_pets == 0 {
        energy_evidence.push(
            "无 0 费填充且无回能：能量枯竭回合只能聚能，对手会抓这个空窗".to_string(),
        );
    }
    out.push(PressureDim {
        kind: "energy".into(),
        label: label("energy").into(),
        score: (1.0 - (avg_cost / 3.5).clamp(0.0, 1.0)).max(0.0),
        evidence: energy_evidence,
    });

    // 魔力值/愿力：系别血脉数（愿力面宽度）。
    let type_bloodlines = live
        .iter()
        .filter(|p| {
            p.input
                .bloodline
                .as_ref()
                .map(|b| b.kind == "type")
                .unwrap_or(false)
        })
        .count();
    let ratio = if live.is_empty() {
        0.0
    } else {
        type_bloodlines as f64 / live.len() as f64
    };
    out.push(PressureDim {
        kind: "magic".into(),
        label: label("magic").into(),
        score: ratio,
        evidence: vec![
            format!("系别血脉 {type_bloodlines}/{} 只（首领化不吃愿力冲击）", live.len()),
            "愿力是容错来源不是强度来源：留给全队打不动的对位".to_string(),
        ],
    });

    // 场下压力：成型后威胁大的 payoff / 高威力位数量。
    let bench: Vec<String> = live
        .iter()
        .filter(|p| {
            let high_power = p.input.skills.iter().any(|s| s.is_attack() && s.power >= 90);
            let growth = p
                .input
                .skills
                .iter()
                .any(|s| tags::skill_tags_or_empty(&s.uid, &s.name).iter().any(|t| {
                    matches!(
                        t.as_str(),
                        "power_scaling" | "repeat_scaling" | "switch_scaling" | "team_buff"
                    )
                }));
            (p.trait_role == "payoff" || p.trait_readiness == "late_game" || growth)
                && (high_power || growth)
        })
        .map(|p| p.input.pet_name.clone())
        .collect();
    let ratio = if live.is_empty() {
        0.0
    } else {
        (bench.len() as f64 / (live.len() as f64 / 2.0)).clamp(0.0, 1.0)
    };
    let mut evidence = Vec::new();
    if bench.is_empty() {
        evidence.push("没有典型「成型后威胁」位：对手不用为你的场下预留操作".to_string());
    } else {
        evidence.push(format!("成型后高威胁位：{}（对手必须预留应对）", bench.join("、")));
    }
    out.push(PressureDim {
        kind: "bench".into(),
        label: label("bench").into(),
        score: ratio,
        evidence,
    });

    out
}

fn super_types_of(p: &ResolvedPet) -> Vec<String> {
    let chart = damage_core::type_chart::full_type_chart();
    let mut out = BTreeSet::new();
    for skill in &p.input.skills {
        if !skill.is_attack() {
            continue;
        }
        let Some(attack) = team_advisor::parse_type(&skill.type_name) else {
            continue;
        };
        for def in team_advisor::ALL_TYPES {
            if chart.effectiveness_of(attack, def) == damage_core::TypeEffectiveness::Weak {
                out.insert(def.label().to_string());
            }
        }
    }
    out.into_iter().collect()
}

fn roles(live: &[&ResolvedPet], env: &crate::stats::EnvSpeeds) -> RoleAssignment {
    let mut candidates = Vec::new();
    let mut finishers = Vec::new();
    for p in live {
        let speed = effective_stats_or_base(p).map(|s| s.speed).unwrap_or(0);
        let percentile = crate::stats::speed_percentile(speed).unwrap_or(0.0);
        let is_payoff = p.trait_role == "payoff" || p.trait_readiness == "late_game";
        let has_attack = p.input.skills.iter().any(|s| s.is_attack() && s.power > 0);
        // 起点候选：开局成型 + 有输出手段 + 非终端；按速度分位排序取前 3（《圣经》：
        // 起点是为队伍争取资源优势的人，一般作为首发——速度压力是最直接的资源）。
        if p.trait_readiness == "ready" && !is_payoff && has_attack {
            candidates.push((
                percentile,
                p.input.slot,
                p.input.pet_name.clone(),
                speed,
                p.input.trait_name.clone().unwrap_or_else(|| "无特性".into()),
            ));
        }
        if is_payoff {
            finishers.push(RoleSlot {
                slot: p.input.slot,
                pet: p.input.pet_name.clone(),
                why: format!(
                    "终端/成型位（{}：{}）：等队友铺好再上，不要因为快就首发",
                    p.input.trait_name.as_deref().unwrap_or("无特性"),
                    p.trait_readiness,
                ),
            });
        }
    }
    candidates.sort_by(|a, b| {
        b.0.partial_cmp(&a.0)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then(a.1.cmp(&b.1))
    });
    let starters = candidates
        .into_iter()
        .take(3)
        .map(|(percentile, slot, pet, speed, trait_name)| RoleSlot {
            slot,
            pet,
            why: format!(
                "特性开局成型（{trait_name}），速度 {speed}（环境分位 {:.0}%）",
                percentile * 100.0,
            ),
        })
        .collect::<Vec<_>>();
    let mut notes = Vec::new();
    if starters.is_empty() {
        notes.push("没有天然起点：按对位硬选首发，接受开局博弈".to_string());
    }
    if finishers.is_empty() {
        notes.push("没有典型终端：全队偏工具/摔炮，赢法靠轮转累积而不是成型推队".to_string());
    }
    RoleAssignment {
        starters,
        finishers,
        notes,
    }
}

fn effective_bst(live: &[&ResolvedPet]) -> EffectiveBst {
    let mut rows = Vec::new();
    let mut team_raw = 0i64;
    let mut team_effective = 0i64;
    for p in live {
        let s = &p.input.base_stats;
        let raw = s.hp + s.attack + s.magic_attack + s.defense + s.magic_defense + s.speed;
        let direction = attack_direction(&p.input);
        let dropped: Vec<String> = match direction.as_str() {
            "physical" => vec!["magic_attack".to_string()],
            "magical" => vec!["attack".to_string()],
            _ => Vec::new(),
        };
        let lost: i64 = if direction == "physical" {
            s.magic_attack
        } else if direction == "magical" {
            s.attack
        } else {
            0
        };
        let effective = raw - lost;
        team_raw += raw;
        team_effective += effective;
        rows.push(BstRow {
            slot: p.input.slot,
            pet: p.input.pet_name.clone(),
            raw,
            effective,
            dropped,
        });
    }
    EffectiveBst {
        rows,
        team_raw,
        team_effective,
    }
}

fn meta_stance(live: &[&ResolvedPet]) -> Vec<MetaStance> {
    let meta = meta_pets();
    let mut out = Vec::new();
    for entry in playbook_entries() {
        // 取该打法签名精灵中在环境档案里的前 4 只（按速度降序），作为迷你敌方队。
        let mut enemies: Vec<(&str, &MetaPetEntry)> = entry
            .signature_pets
            .iter()
            .filter_map(|n| meta.pets.get(n).map(|e| (n.as_str(), e)))
            .take(4)
            .collect();
        if enemies.is_empty() {
            continue;
        }
        enemies.sort_by(|(_, a), (_, b)| b.stats.speed.cmp(&a.stats.speed));

        let mut answered = 0usize;
        let mut why = Vec::new();
        for (name, enemy) in &enemies {
            let threat = enemy_threat(name, enemy);
            let enemy_stats = team_advisor::threat_stats(&enemy.stats, &threat);
            let enemy_types = damage_eval::type_list(&enemy.types);
            let enemy_hp = enemy_stats.hp as i64;
            // 与 threat.rs 同一条「稳定解」门槛：存在一只精灵 杀≤2发 且 接≥2发。
            // 不能拆成「全队最快杀」+「全队最耐接」两张皮——那会全员 steady。
            let mut stable = false;
            let mut best_kills = i32::MAX;
            for p in live {
                let Some(stats) = effective_stats_or_base(p) else {
                    continue;
                };
                let our_stats = damage_eval::to_pet_stats(&stats);
                let our_types = damage_eval::type_list(&p.input.types);
                let kills = damage_eval::best_attack_damage(
                    &our_stats,
                    &our_types,
                    &p.input.skills,
                    &enemy_stats,
                    &enemy_types,
                )
                .map(|(_, dmg)| damage_eval::kills_in(enemy_hp, dmg))
                .unwrap_or(i32::MAX);
                let survives = damage_eval::threat_best_attack(
                    &threat,
                    &enemy_stats,
                    &our_stats,
                    &our_types,
                )
                .map(|(_, their)| damage_eval::survives_hits(stats.hp, their))
                .unwrap_or(0);
                best_kills = best_kills.min(kills);
                if kills <= 2 && survives >= 2 {
                    stable = true;
                }
            }
            if stable {
                answered += 1;
            } else {
                why.push(format!(
                    "对 {name} 无稳定解（最快 {} 发杀；稳定解=杀≤2 且 接≥2）",
                    if best_kills == i32::MAX { "—".to_string() } else { best_kills.to_string() }
                ));
            }
        }
        let total = enemies.len();
        let ratio = answered as f64 / total as f64;
        let stance = if ratio >= 0.75 { "steady" } else { "gamble" };
        why.insert(0, format!("签名精灵稳定应答 {answered}/{total}"));
        if stance == "steady" {
            why.push("阵容相性偏优：稳扎稳打，少做高风险猜拳".to_string());
        } else {
            why.push("阵容相性偏劣：大胆博弈/猜拳，别按部就班被磨死".to_string());
        }
        out.push(MetaStance {
            enemy: entry.title.clone(),
            stance: stance.into(),
            why,
        });
    }
    out.truncate(6);
    out
}

fn enemy_threat(name: &str, enemy: &MetaPetEntry) -> team_advisor::ThreatV2 {
    team_advisor::ThreatV2 {
        family_id: 0,
        pet_name: name.to_string(),
        defensive_types: enemy.types.clone(),
        stats: enemy.stats.clone(),
        attack_skills: enemy
            .attacks
            .iter()
            .map(|a| team_advisor::SkillLite {
                name: a.name.clone(),
                type_name: a.r#type.clone(),
                category: a.category.clone(),
                power: a.power,
            })
            .collect(),
        nature_up: None,
        nature_down: None,
        talent_stats: Vec::new(),
    }
}

fn wish_power(
    live: &[&ResolvedPet],
    threat_rows: &[ThreatRow],
    resonance: Option<&str>,
) -> WishPowerSection {
    let active = resonance == Some("愿力强化");
    let bl = bloodline_moves();
    let mut rows = Vec::new();
    let mut covered = BTreeSet::new();
    for p in live {
        let Some(b) = p.input.bloodline.as_ref() else {
            continue;
        };
        if b.kind != "type" {
            continue;
        }
        let Some(ty) = b.type_name.as_deref() else {
            continue;
        };
        covered.insert(ty.to_string());
        let entry = bl.by_form_uid.get(p.input.form_uid.as_str());
        let mv = entry.and_then(|e| e.moves.get(ty));
        rows.push(WishRow {
            slot: p.input.slot,
            pet: p.input.pet_name.clone(),
            bloodline: ty.to_string(),
            bloodline_move: mv.map(|m| m.name.clone()).unwrap_or_else(|| "—".into()),
            bloodline_move_category: mv
                .map(|m| m.category.clone())
                .unwrap_or_else(|| "unknown".into()),
            bloodline_move_power: mv.map(|m| m.power).unwrap_or(0),
        });
    }
    let mut notes = vec![
        format!(
            "愿力冲击：威力 {WISH_STRIKE_POWER} / 能耗 {WISH_STRIKE_COST} / 属性 = 血脉系别（引擎实现口径）"
        ),
        "每场 2 次、冷却 3 回合；首领化血脉不吃愿力冲击".to_string(),
    ];
    if !active {
        notes.insert(
            0,
            "当前共鸣不是「愿力强化」：愿力冲击不在行动面，血脉只影响血脉技".to_string(),
        );
    }
    let exchanges: Vec<String> = threat_rows
        .iter()
        .filter(|row| {
            row.answers
                .first()
                .map(|a| a.assessment == "无解")
                .unwrap_or(true)
        })
        .map(|row| {
            format!(
                "对 {} 无稳定解：预算一次愿力/换人把它换掉，不要硬打",
                row.threat
            )
        })
        .collect();
    if !exchanges.is_empty() {
        notes.push(format!(
            "无稳定解对位 {} 个：这些是愿力与换人预算的去处（愿力是容错来源，不是强度来源）",
            exchanges.len()
        ));
    }
    WishPowerSection {
        resonance: resonance.map(str::to_string),
        active,
        rows,
        covered_types: covered.into_iter().collect(),
        notes,
        exchanges,
    }
}

/// 动态等级特性标记（恶龙的奢望族）：静态 60 级口径会错判，data_quality 显式说明。
pub fn dynamic_level_note(pet: &ResolvedPet) -> Option<String> {
    let name = pet.input.trait_name.as_deref()?;
    if tags::trait_has_tag(name, "dynamic_level") {
        Some(format!(
            "{name} 为动态等级特性（等级随回合变化）：速度/伤害按静态 60 级口径，实局按 ADR-338 等级三通道结算"
        ))
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{AnalysisConfig, BloodlineInput, LineupPetInput, SkillInput, ThreatRow, Answer};
    use crate::profile::resolve_team;
    use team_advisor::StatsLite;

    fn pet(slot: usize, name: &str, skills: &[(&str, &str, i64, &str)]) -> LineupPetInput {
        LineupPetInput {
            slot,
            form_uid: format!("form_{slot}"),
            pet_name: name.to_string(),
            base_stats: StatsLite {
                hp: 100,
                attack: 120,
                magic_attack: 40,
                defense: 90,
                magic_defense: 90,
                speed: 200,
            },
            skills: skills
                .iter()
                .map(|(n, ty, power, cat)| SkillInput {
                    name: n.to_string(),
                    type_name: ty.to_string(),
                    category: cat.to_string(),
                    power: *power,
                    ..Default::default()
                })
                .collect(),
            ..Default::default()
        }
    }

    #[test]
    fn effective_bst_drops_unused_offense() {
        let team = vec![
            pet(0, "物攻手", &[("拍击", "normal", 90, "physical")]),
            pet(1, "魔攻手", &[("光弹", "light", 90, "magical")]),
        ];
        let resolved = resolve_team(&team, &AnalysisConfig::default());
        let live: Vec<&crate::profile::ResolvedPet> =
            resolved.iter().filter(|p| !p.input.is_empty_slot()).collect();
        let bst = effective_bst(&live);
        // 物攻手砍魔攻 40；魔攻手砍物攻 120（《PVP圣经》有效种族值口径）。
        assert_eq!(bst.rows[0].dropped, vec!["magic_attack".to_string()]);
        assert_eq!(bst.rows[0].effective, bst.rows[0].raw - 40);
        assert_eq!(bst.rows[1].dropped, vec!["attack".to_string()]);
        assert_eq!(bst.rows[1].effective, bst.rows[1].raw - 120);
        assert_eq!(bst.team_effective, bst.team_raw - 160);
    }

    #[test]
    fn wish_power_follows_engine_truth() {
        let mut team = vec![
            pet(0, "系别血脉", &[("拍击", "normal", 90, "physical")]),
            pet(1, "首领血脉", &[("拍击", "normal", 90, "physical")]),
        ];
        team[0].bloodline = Some(BloodlineInput {
            kind: "type".into(),
            type_name: Some("fire".into()),
            skill_uids: vec![],
        });
        team[1].bloodline = Some(BloodlineInput {
            kind: "leader".into(),
            type_name: None,
            skill_uids: vec![],
        });
        let resolved = resolve_team(&team, &AnalysisConfig::default());
        let live: Vec<&crate::profile::ResolvedPet> =
            resolved.iter().filter(|p| !p.input.is_empty_slot()).collect();

        let on = wish_power(&live, &[], Some("愿力强化"));
        assert!(on.active);
        assert_eq!(on.covered_types, vec!["fire".to_string()]);
        assert_eq!(on.rows.len(), 1, "首领化血脉不进愿力面");
        assert!(on.notes.iter().any(|n| n.contains("80")));

        let off = wish_power(&live, &[], Some("进化之力"));
        assert!(!off.active);
        assert!(off.notes[0].contains("不是"));
    }

    #[test]
    fn meta_stance_discriminates_hard_matchups() {
        // 全队只有普通系 40 威力技能：对环境签名精灵不可能「杀≤2 且 接≥2」。
        let team = vec![pet(0, "弱队", &[("撞击", "normal", 40, "physical")])];
        let resolved = resolve_team(&team, &AnalysisConfig::default());
        let live: Vec<&crate::profile::ResolvedPet> =
            resolved.iter().filter(|p| !p.input.is_empty_slot()).collect();
        let stances = meta_stance(&live);
        assert!(!stances.is_empty());
        assert!(
            stances.iter().all(|s| s.stance == "gamble"),
            "明显劣势阵容应判为大胆猜拳，实际：{:?}",
            stances
                .iter()
                .map(|s| (s.enemy.clone(), s.stance.clone()))
                .collect::<Vec<_>>()
        );
    }

    #[test]
    fn unanswered_threat_becomes_wish_exchange() {
        let team = vec![pet(0, "普通队", &[("撞击", "normal", 40, "physical")])];
        let resolved = resolve_team(&team, &AnalysisConfig::default());
        let live: Vec<&crate::profile::ResolvedPet> =
            resolved.iter().filter(|p| !p.input.is_empty_slot()).collect();
        let rows = vec![ThreatRow {
            threat: "钢壁".to_string(),
            threat_types: vec!["machine".into()],
            weight: 1.0,
            answers: vec![Answer {
                slot: 0,
                pet: "普通队".to_string(),
                skill: "撞击".to_string(),
                kills_in: 9,
                survives_hits: 1,
                assessment: "无解".to_string(),
            }],
        }];
        let wp = wish_power(&live, &rows, Some("愿力强化"));
        assert_eq!(wp.exchanges.len(), 1);
        assert!(wp.exchanges[0].contains("钢壁"));
    }
}
