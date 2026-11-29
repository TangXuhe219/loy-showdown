//! 字段级建议：性格 / 个体 / 血脉 / 技能 / 精灵替换。
//!
//! 实际实现效果：
//! - 每条建议都必须有「阈值跨越」或「击杀/可接发数变化」作为证据，否则不输出；
//! - 数值全部来自 `damage_eval`（damage_core 权威公式）；
//! - 每类最多 `max_per_category` 条，按提升幅度降序、稳定键升序。
//!
//! 已知边界（L1-019 已登记）：
//! - 特性条件型数值未进伤害阈值（DBT-ANALYSIS-001）；
//! - 性格/个体是静态阈值目标，不是全量对局模拟（DBT-ANALYSIS-003）；
//! - 精灵替换复用 team_advisor v2 反制引擎 Top-1（DBT-ANALYSIS-005）；
//! - 血脉只建模可学技能/覆盖（DBT-ANALYSIS-007）。

use std::collections::{BTreeSet, HashSet};

use crate::damage_eval;
use crate::model::{
    EvidenceNumber, IvsInput, LineupAnalysisInput, LineupPetInput, NatureInput, Optimization,
    Reason, TeamPackageOut,
};
use crate::profile::{attack_direction, effective_stats_or_base, ResolvedPet};
use crate::stats;
use crate::tags;

#[derive(Debug, Clone)]
struct ThreatEval {
    threat: String,
    kills_in: i32,
    survives_hits: i32,
}

#[derive(Debug, Clone)]
struct Eval {
    stats: crate::model::StatBlock,
    threat_evals: Vec<ThreatEval>,
    score: f64,
}

fn speed_tier(speed: i64) -> i32 {
    let env = stats::env_speeds();
    if speed >= env.p90 {
        3
    } else if speed >= env.p75 {
        2
    } else if speed >= env.p50 {
        1
    } else {
        0
    }
}

fn bulk_total(stats: &crate::model::StatBlock) -> i64 {
    stats.hp + stats.defense + stats.magic_defense
}

/// 队伍里还有几只精灵提供该功能（含当前精灵）。核心包定义技能不能在「全队唯一」时被换掉。
fn team_tag_providers(resolved: &[ResolvedPet], tag: &str) -> usize {
    resolved
        .iter()
        .filter(|p| !p.input.is_empty_slot())
        .filter(|p| {
            p.input.skills.iter().any(|s| {
                let skill_tags = if s.uid.is_empty() {
                    tags::skill_tags_by_name(&s.name)
                } else {
                    tags::skill_tags(&s.uid)
                };
                skill_tags.iter().any(|t| t == tag)
            })
        })
        .count()
}

const PROTECTED_SKILL_TAGS: &[&str] = &[
    "hazard_clear",
    "weather",
    "recovery",
    "setup_speed",
    "setup_attack",
    "setup_magic",
    "setup_mixed",
    "interrupt",
    "priority",
    "counter",
    "switch_self",
    "defense",
    "shield",
    // 成长型技能（吹火/虫群/落雷/山火）的收益要跨回合兑现，静态伤害表算不出来；
    // 把它们换成同费平面伤害，等于把长线赢法拆掉。
    "power_scaling",
    "repeat_scaling",
    "switch_scaling",
];

/// 同一只精灵身上还有几个技能提供该功能。
fn pet_tag_providers(pet: &LineupPetInput, tag: &str) -> usize {
    pet.skills
        .iter()
        .filter(|s| {
            let tags = if s.uid.is_empty() {
                tags::skill_tags_by_name(&s.name)
            } else {
                tags::skill_tags(&s.uid)
            };
            tags.iter().any(|t| t == tag)
        })
        .count()
}

fn evaluate(
    pet: &LineupPetInput,
    cfg: &crate::model::AnalysisConfig,
    nature: &damage_core::NatureModifier,
    ivs: &IvsInput,
    threats: &[team_advisor::ThreatV2],
) -> Option<Eval> {
    let stats_block = stats::stats_exact(pet, cfg, nature, ivs)?;
    let our_stats = damage_eval::to_pet_stats(&stats_block);
    let our_types = damage_eval::type_list(&pet.types);

    let mut speed_score = match speed_tier(stats_block.speed) {
        3 => 3.5,
        2 => 2.5,
        1 => 1.5,
        _ => 0.5,
    };
    // 速度不是唯一目标：极慢的消耗队不该被强行拉速度，低分段降权。
    speed_score *= 1.2;

    let mut offense_score = 0.0;
    let mut bulk_score = 0.0;
    let mut threat_evals = Vec::new();
    for (idx, threat) in threats.iter().enumerate() {
        let weight = if idx < 3 { 1.0 } else { 0.5 };
        let threat_stats = team_advisor::threat_stats(&threat.stats, threat);
        let threat_types = damage_eval::type_list(&threat.defensive_types);
        let our = damage_eval::best_attack_damage(
            &our_stats,
            &our_types,
            &pet.skills,
            &threat_stats,
            &threat_types,
        );
        let kills_in = our
            .as_ref()
            .map(|(_, dmg)| damage_eval::kills_in(threat_stats.hp as i64, *dmg))
            .unwrap_or(99);
        let their = damage_eval::threat_best_attack(threat, &threat_stats, &our_stats, &our_types);
        let survives_hits = their
            .as_ref()
            .map(|(_, dmg)| damage_eval::survives_hits(stats_block.hp, *dmg))
            .unwrap_or(99);

        offense_score += weight
            * match kills_in {
                0 | 1 => 3.0,
                2 => 2.0,
                3 => 1.0,
                _ => 0.0,
            };
        bulk_score += weight
            * match survives_hits {
                0 | 1 => 0.0,
                2 => 1.0,
                3 => 1.6,
                _ => 2.0,
            };
        threat_evals.push(ThreatEval {
            threat: threat.pet_name.clone(),
            kills_in,
            survives_hits,
        });
    }

    Some(Eval {
        stats: stats_block,
        threat_evals,
        score: speed_score + offense_score + bulk_score * 0.6,
    })
}

fn has_meaningful_change(before: &Eval, after: &Eval) -> bool {
    if speed_tier(after.stats.speed) > speed_tier(before.stats.speed) {
        return true;
    }
    for (b, a) in before.threat_evals.iter().zip(after.threat_evals.iter()) {
        if a.kills_in < b.kills_in || a.survives_hits > b.survives_hits {
            return true;
        }
    }
    false
}

fn improvement(before: &Eval, after: &Eval) -> f64 {
    after.score - before.score
}

fn answered(eval: &Eval) -> usize {
    eval.threat_evals
        .iter()
        .filter(|t| t.kills_in <= 2 || t.survives_hits >= 3)
        .count()
}

fn confidence(base: f64, gain: f64) -> f64 {
    ((base + gain * 0.05).clamp(0.35, 0.92) * 100.0).round() / 100.0
}

fn fingerprint(pet: &LineupPetInput) -> String {
    pet.fingerprint()
}

fn reason(kind: &str, text: String, numbers: Vec<EvidenceNumber>) -> Reason {
    Reason {
        kind: kind.to_string(),
        text,
        numbers,
    }
}

fn speed_reason(before: &Eval, after: &Eval) -> Option<Reason> {
    if before.stats.speed == after.stats.speed {
        return None;
    }
    let env = stats::env_speeds();
    Some(reason(
        "speed_tier",
        format!(
            "速度 {}→{}（环境 p50/p75/p90/p95 = {}/{}/{}/{}）",
            before.stats.speed, after.stats.speed, env.p50, env.p75, env.p90, env.p95
        ),
        vec![
            EvidenceNumber::new("speed_before", before.stats.speed as f64),
            EvidenceNumber::new("speed_after", after.stats.speed as f64),
            EvidenceNumber::new("env_p75", env.p75 as f64),
            EvidenceNumber::new("env_p90", env.p90 as f64),
        ],
    ))
}

fn damage_reasons(before: &Eval, after: &Eval) -> Vec<Reason> {
    let mut out = Vec::new();
    for (b, a) in before.threat_evals.iter().zip(after.threat_evals.iter()) {
        if a.kills_in < b.kills_in {
            out.push(reason(
                "damage_threshold",
                format!("对 {} 的击杀从 {} 发→{} 发", a.threat, b.kills_in, a.kills_in),
                vec![
                    EvidenceNumber::new("kills_before", b.kills_in as f64),
                    EvidenceNumber::new("kills_after", a.kills_in as f64),
                ],
            ));
        }
        if a.survives_hits > b.survives_hits {
            out.push(reason(
                "damage_threshold",
                format!("对 {} 的可接发数从 {}→{}", a.threat, b.survives_hits, a.survives_hits),
                vec![
                    EvidenceNumber::new("survives_before", b.survives_hits as f64),
                    EvidenceNumber::new("survives_after", a.survives_hits as f64),
                ],
            ));
        }
        if out.len() >= 2 {
            break;
        }
    }
    out
}

fn current_nature(pet: &LineupPetInput) -> Option<damage_core::NatureModifier> {
    pet.nature.as_ref().and_then(stats::nature_modifier)
}

fn current_ivs(pet: &LineupPetInput) -> Option<IvsInput> {
    pet.ivs.clone().filter(IvsInput::is_valid)
}

fn nature_candidates() -> Vec<(String, damage_core::NatureModifier)> {
    loy_showdown_lineup_code::nature_table()
        .iter()
        .filter_map(|(_, name, _, _)| {
            let input = NatureInput {
                name: name.to_string(),
            };
            stats::nature_modifier(&input).map(|n| (name.to_string(), n))
        })
        .collect()
}

fn iv_candidates() -> &'static [IvsInput] {
    use std::sync::OnceLock;
    static CACHE: OnceLock<Vec<IvsInput>> = OnceLock::new();
    CACHE.get_or_init(|| {
        let stats = [
            "hp",
            "attack",
            "magic_attack",
            "defense",
            "magic_defense",
            "speed",
        ];
        let values = [0u8, 7, 10];
        let mut out = vec![IvsInput::default()];
        for a in 0..stats.len() {
            for va in values {
                if va == 0 {
                    continue;
                }
                out.push(IvsInput::default().with(stats[a], va));
            }
        }
        for a in 0..stats.len() {
            for b in (a + 1)..stats.len() {
                for va in values {
                    for vb in values {
                        if va == 0 || vb == 0 {
                            continue;
                        }
                        out.push(
                            IvsInput::default()
                                .with(stats[a], va)
                                .with(stats[b], vb),
                        );
                    }
                }
            }
        }
        for a in 0..stats.len() {
            for b in (a + 1)..stats.len() {
                for c in (b + 1)..stats.len() {
                    for va in values {
                        for vb in values {
                            for vc in values {
                                if va == 0 || vb == 0 || vc == 0 {
                                    continue;
                                }
                                out.push(
                                    IvsInput::default()
                                        .with(stats[a], va)
                                        .with(stats[b], vb)
                                        .with(stats[c], vc),
                                );
                            }
                        }
                    }
                }
            }
        }
        out
    })
}

fn iv_display(ivs: &IvsInput) -> String {
    let mut parts = Vec::new();
    for (key, value) in ivs.values() {
        if value > 0 {
            parts.push(format!("{key} {value}"));
        }
    }
    if parts.is_empty() {
        "全 0".to_string()
    } else {
        parts.join(" / ")
    }
}

fn nature_optimizations(
    input: &LineupAnalysisInput,
    resolved: &[ResolvedPet],
    locked_slots: &HashSet<usize>,
) -> Vec<(Optimization, f64)> {
    let mut out = Vec::new();
    for pet in resolved.iter().filter(|p| !p.input.is_empty_slot()) {
        let Some(before_nature) = current_nature(&pet.input) else {
            continue;
        };
        let Some(ivs) = current_ivs(&pet.input) else {
            continue;
        };
        let Some(before) = evaluate(
            &pet.input,
            &input.config,
            &before_nature,
            &ivs,
            &input.threats,
        ) else {
            continue;
        };
        let current_name = pet.input.nature.as_ref().map(|n| n.name.clone()).unwrap_or_default();

        let mut best: Option<(Optimization, f64)> = None;
        for (name, nature) in nature_candidates() {
            if name == current_name {
                continue;
            }
            let Some(after) = evaluate(&pet.input, &input.config, &nature, &ivs, &input.threats) else {
                continue;
            };
            // 不拿「原本能应答的威胁」换输出：有应答数下降的建议一律不展示。
            if answered(&after) < answered(&before) {
                continue;
            }
            // 速度档位不能倒退（273→236、260→225 这类「加伤害但丢出手权」不是优化）。
            if speed_tier(after.stats.speed) < speed_tier(before.stats.speed) {
                continue;
            }
            // 核心包成员（开天气/开印记/铺毒）不牺牲耐久换输出。
            if locked_slots.contains(&pet.input.slot)
                && bulk_total(&after.stats) < bulk_total(&before.stats)
                && after.stats.attack + after.stats.magic_attack
                    > before.stats.attack + before.stats.magic_attack
            {
                continue;
            }
            let gain = improvement(&before, &after);
            if gain < 0.8 || !has_meaningful_change(&before, &after) {
                continue;
            }
            let mut reasons = Vec::new();
            if let Some(r) = speed_reason(&before, &after) {
                reasons.push(r);
            }
            reasons.extend(damage_reasons(&before, &after));
            if reasons.is_empty() {
                continue;
            }
            let answered_before = answered(&before);
            let answered_after = answered(&after);
            let opt = Optimization {
                id: format!("opt-nature-{}-{}", pet.input.slot, name),
                category: "nature".to_string(),
                slot: pet.input.slot,
                pet: pet.input.pet_name.clone(),
                field: "nature".to_string(),
                before: current_name.clone(),
                after: name.clone(),
                patch: serde_json::json!({
                    "kind": "set_nature",
                    "slot": pet.input.slot,
                    "nature_name": name,
                }),
                reasons,
                expected_gain: format!(
                    "速度 {}→{}；有应答威胁 {}/{}→{}/{}",
                    before.stats.speed,
                    after.stats.speed,
                    answered_before,
                    before.threat_evals.len(),
                    answered_after,
                    after.threat_evals.len()
                ),
                confidence: confidence(0.5, gain),
                source: "engine".to_string(),
                depends_on: Vec::new(),
                fingerprint: fingerprint(&pet.input),
            };
            let better = best.as_ref().map(|(_, g)| gain > *g).unwrap_or(true);
            if better {
                best = Some((opt, gain));
            }
        }
        if let Some(v) = best {
            out.push(v);
        }
    }
    out
}

fn iv_optimizations(
    input: &LineupAnalysisInput,
    resolved: &[ResolvedPet],
    locked_slots: &HashSet<usize>,
) -> Vec<(Optimization, f64)> {
    let mut out = Vec::new();
    for pet in resolved.iter().filter(|p| !p.input.is_empty_slot()) {
        let Some(nature) = current_nature(&pet.input) else {
            continue;
        };
        let Some(current) = current_ivs(&pet.input) else {
            continue;
        };
        let Some(before) = evaluate(&pet.input, &input.config, &nature, &current, &input.threats) else {
            continue;
        };

        let direction = attack_direction(&pet.input);
        let mut best: Option<(Optimization, f64)> = None;
        for candidate in iv_candidates() {
            if *candidate == current {
                continue;
            }
            // 物攻手不把个体加点到魔攻，魔攻手反之（混合/无攻向不限制）。
            if direction == "physical" && candidate.magic_attack > 0 {
                continue;
            }
            if direction == "magical" && candidate.attack > 0 {
                continue;
            }
            let Some(after) = evaluate(&pet.input, &input.config, &nature, candidate, &input.threats) else {
                continue;
            };
            if answered(&after) < answered(&before) {
                continue;
            }
            if speed_tier(after.stats.speed) < speed_tier(before.stats.speed) {
                continue;
            }
            if locked_slots.contains(&pet.input.slot)
                && bulk_total(&after.stats) < bulk_total(&before.stats)
                && after.stats.attack + after.stats.magic_attack
                    > before.stats.attack + before.stats.magic_attack
            {
                continue;
            }
            let gain = improvement(&before, &after);
            if gain < 0.8 || !has_meaningful_change(&before, &after) {
                continue;
            }
            let mut reasons = Vec::new();
            let before_display = iv_display(&current);
            let after_display = iv_display(candidate);
            if before_display != after_display {
                reasons.push(reason(
                    "iv_allocation",
                    format!("个体分配 {before_display} → {after_display}"),
                    vec![],
                ));
            }
            if let Some(r) = speed_reason(&before, &after) {
                reasons.push(r);
            }
            reasons.extend(damage_reasons(&before, &after));
            if reasons.len() < 2 {
                continue;
            }
            let mut ivs_json = serde_json::Map::new();
            for (key, value) in candidate.values() {
                if value > 0 {
                    ivs_json.insert(key, serde_json::json!(value));
                }
            }
            let opt = Optimization {
                id: format!("opt-iv-{}-{}", pet.input.slot, after.stats.speed),
                category: "iv".to_string(),
                slot: pet.input.slot,
                pet: pet.input.pet_name.clone(),
                field: "ivs".to_string(),
                before: before_display,
                after: after_display,
                patch: serde_json::json!({
                    "kind": "set_ivs",
                    "slot": pet.input.slot,
                    "ivs": ivs_json,
                }),
                reasons,
                expected_gain: format!(
                    "速度 {}→{}；有应答威胁 {}→{}",
                    before.stats.speed,
                    after.stats.speed,
                    answered(&before),
                    answered(&after)
                ),
                confidence: confidence(0.45, gain),
                source: "engine".to_string(),
                depends_on: Vec::new(),
                fingerprint: fingerprint(&pet.input),
            };
            let better = best.as_ref().map(|(_, g)| gain > *g).unwrap_or(true);
            if better {
                best = Some((opt, gain));
            }
        }
        if let Some(v) = best {
            out.push(v);
        }
    }
    out
}

fn skill_pool(pet: &LineupPetInput, cap: usize) -> Vec<&crate::model::SkillInput> {
    let current: BTreeSet<String> = pet
        .skills
        .iter()
        .map(|s| if !s.uid.is_empty() { s.uid.clone() } else { s.name.clone() })
        .collect();
    let mut pool: Vec<&crate::model::SkillInput> = pet
        .learnable_skills
        .iter()
        .filter(|s| {
            let key = if !s.uid.is_empty() { s.uid.clone() } else { s.name.clone() };
            !current.contains(&key) && !s.name.is_empty()
        })
        .collect();
    pool.sort_by(|a, b| {
        b.usage_share
            .unwrap_or(0.0)
            .partial_cmp(&a.usage_share.unwrap_or(0.0))
            .unwrap_or(std::cmp::Ordering::Equal)
            .then(b.power.cmp(&a.power))
            .then(a.name.cmp(&b.name))
    });
    pool.truncate(cap);
    pool
}

fn skill_super_types(skill: &crate::model::SkillInput) -> Vec<String> {
    let chart = damage_core::type_chart::full_type_chart();
    let Some(attack) = team_advisor::parse_type(&skill.type_name) else {
        return Vec::new();
    };
    team_advisor::ALL_TYPES
        .iter()
        .filter(|def| chart.effectiveness_of(attack, **def) == damage_core::TypeEffectiveness::Weak)
        .map(|def| def.label().to_string())
        .collect()
}

fn skill_optimizations(
    input: &LineupAnalysisInput,
    resolved: &[ResolvedPet],
    profile: &crate::model::TeamProfile,
    locked_skills: &HashSet<(usize, String)>,
    locked_slots: &HashSet<usize>,
) -> Vec<(Optimization, f64)> {
    let mut out = Vec::new();
    for pet in resolved.iter().filter(|p| !p.input.is_empty_slot()) {
        let Some(nature) = current_nature(&pet.input) else {
            continue;
        };
        let Some(ivs) = current_ivs(&pet.input) else {
            continue;
        };
        let Some(before) = evaluate(&pet.input, &input.config, &nature, &ivs, &input.threats) else {
            continue;
        };
        if pet.input.skills.is_empty() {
            continue;
        }
        let pool = skill_pool(&pet.input, 24);
        let mut best: Option<(Optimization, f64)> = None;
        for (slot, candidate) in pool.iter().enumerate() {
            let _ = slot;
            for index in 0..pet.input.skills.len().min(4) {
                let current_skill = &pet.input.skills[index];
                if current_skill.name == candidate.name {
                    continue;
                }
                // 核心包定义技能（速冻/筑梦/击鼓传花/龙威/冬至）不可被技能建议替换：
                // 移除它不是「优化」，而是拆包（ADR-368 P2）。
                if locked_skills.contains(&(pet.input.slot, current_skill.name.clone())) {
                    continue;
                }
                // 攻击方向不混搭：物攻手不换魔攻技、魔攻手不换物攻技（除非本来就是混合向）。
                let direction = attack_direction(&pet.input);
                if direction == "physical"
                    && candidate.is_attack()
                    && candidate.category == "magical"
                {
                    continue;
                }
                if direction == "magical"
                    && candidate.is_attack()
                    && candidate.category == "physical"
                {
                    continue;
                }
                // 费用跨度保护：1 费碰爪换 8 费岩土暴击、3 费气泡换 7 费天洪，
                // 不是同一个能量节奏下的升级；静态伤害表会把「打得出来」当成默认。
                if candidate.cost > current_skill.cost + 2 {
                    continue;
                }
                // 功能技保护：倾泻/天气/回复/强化/打断只在「全队还有第二个提供者」时才允许换。
                let current_key = if current_skill.uid.is_empty() {
                    current_skill.name.as_str()
                } else {
                    current_skill.uid.as_str()
                };
                let candidate_key = if candidate.uid.is_empty() {
                    candidate.name.as_str()
                } else {
                    candidate.uid.as_str()
                };
                let current_tags = if current_skill.uid.is_empty() {
                    tags::skill_tags_by_name(current_key)
                } else {
                    tags::skill_tags(current_key)
                };
                let candidate_tags = if candidate.uid.is_empty() {
                    tags::skill_tags_by_name(candidate_key)
                } else {
                    tags::skill_tags(candidate_key)
                };
                let mut protected = false;
                for tag in PROTECTED_SKILL_TAGS {
                    if current_tags.iter().any(|t| t == tag)
                        && !candidate_tags.iter().any(|t| t == tag)
                        && team_tag_providers(resolved, tag) <= 1
                    {
                        protected = true;
                        break;
                    }
                }
                // 核心包成员（开天气/开印记/铺毒）的防御/回复件不换成纯输出。
                if locked_slots.contains(&pet.input.slot)
                    && current_tags
                        .iter()
                        .any(|t| t == "defense" || t == "recovery" || t == "shield")
                    && !candidate_tags
                        .iter()
                        .any(|t| t == "defense" || t == "recovery" || t == "shield")
                {
                    protected = true;
                }
                // 应对技（counter）是按时机打的反制手段，不按「队里还有几个」折算：
                // 火神的热身、寂灭骨龙的偷袭被换成纯伤害，会把精灵的职责改掉。
                if current_tags.iter().any(|t| t == "counter")
                    && !candidate_tags.iter().any(|t| t == "counter")
                {
                    protected = true;
                }
                // 状态技（速冻/风隐/热身/借用/伺机而动/假冒）是时机与功能件，
                // 不拿它换纯伤害：静态伤害表算不出「这一回合的开关」值多少。
                if current_tags.iter().any(|t| t == "status_move") && candidate.is_attack() {
                    protected = true;
                }
                // 成长型技能（吹火/山火/虫群/落雷）不按当前威力折算：它们的收益在
                // 后续回合兑现，静态表会系统性低估；直接保护，避免「越换越短视」。
                if current_tags.iter().any(|t| {
                    matches!(
                        t.as_str(),
                        "power_scaling" | "repeat_scaling" | "switch_scaling" | "team_buff"
                    )
                }) {
                    protected = true;
                }
                // 纯辅助位（没有攻击技能）不把状态/防御技换成攻击技。
                if direction == "none" && candidate.is_attack() && !current_skill.is_attack() {
                    protected = true;
                }
                // 本系唯一攻击不换：虫队的虫群、雪天的炎枪是 STAB 与打击面的根。
                if current_skill.is_attack()
                    && pet.input.types.iter().any(|t| t == &current_skill.type_name)
                    && !pet.input.types.iter().any(|t| t == &candidate.type_name)
                {
                    let stab_count = pet
                        .input
                        .skills
                        .iter()
                        .filter(|s| s.is_attack() && pet.input.types.contains(&s.type_name))
                        .count();
                    if stab_count <= 1 {
                        protected = true;
                    }
                }
                // 同一只精灵的「唯一功能件」也不换：例如火神的唯一强化、古卷的唯一先制、
                // 寂灭骨龙的唯一应对技。换掉它等于把这只精灵的职责改掉，不是优化。
                for tag in PROTECTED_SKILL_TAGS {
                    if current_tags.iter().any(|t| t == tag)
                        && !candidate_tags.iter().any(|t| t == tag)
                        && pet_tag_providers(&pet.input, tag) <= 1
                    {
                        protected = true;
                        break;
                    }
                }
                // 核心包成员的唯一覆盖技不换：例如水灵的寒风吹（草/地/飞覆盖）。
                if locked_slots.contains(&pet.input.slot) {
                    let current_super = skill_super_types(current_skill);
                    let candidate_super = skill_super_types(candidate);
                    let loses_coverage = current_super
                        .iter()
                        .any(|t| !candidate_super.iter().any(|c| c == t));
                    let gains_coverage = candidate_super
                        .iter()
                        .any(|t| !current_super.iter().any(|c| c == t));
                    if loses_coverage && !gains_coverage {
                        protected = true;
                    }
                }
                if protected {
                    continue;
                }
                let mut skills = pet.input.skills.clone();
                skills[index] = (*candidate).clone();
                let mut candidate_pet = pet.input.clone();
                candidate_pet.skills = skills;
                let Some(after) = evaluate(&candidate_pet, &input.config, &nature, &ivs, &input.threats)
                else {
                    continue;
                };
                if answered(&after) < answered(&before) {
                    continue;
                }
                let mut gain = improvement(&before, &after);

                // 功能缺口加分：全队没有的恢复/先制/防御，若新技能补上则加权。
                let gap_tags = if candidate.uid.is_empty() {
                    tags::skill_tags_by_name(&candidate.name)
                } else {
                    tags::skill_tags(&candidate.uid)
                };
                let has = |tag: &str| gap_tags.iter().any(|t| t == tag);
                let mut gap_reasons = Vec::new();
                if has("recovery") && profile.functions.recovery == 0 {
                    gain += 1.5;
                    gap_reasons.push("补足全队缺少的回复".to_string());
                }
                if has("priority") && profile.functions.priority == 0 {
                    gain += 1.0;
                    gap_reasons.push("补足全队缺少的先制".to_string());
                }
                if (has("defense") || has("shield")) && profile.functions.defense == 0 {
                    gain += 0.8;
                    gap_reasons.push("补足全队缺少的防御".to_string());
                }
                if has("weather") && profile.functions.weather == 0 {
                    gain += 0.6;
                    gap_reasons.push("补足全队缺少的天气".to_string());
                }
                // 能耗惩罚：新配置平均能耗过高。
                let avg_cost: f64 = candidate_pet
                    .skills
                    .iter()
                    .map(|s| s.cost as f64)
                    .sum::<f64>()
                    / candidate_pet.skills.len().max(1) as f64;
                if avg_cost > 4.2 {
                    gain -= 0.5;
                }

                if gain < 0.8 && gap_reasons.is_empty() {
                    continue;
                }
                if !has_meaningful_change(&before, &after) && gap_reasons.is_empty() {
                    continue;
                }

                let mut reasons = vec![reason(
                    "skill_swap",
                    format!(
                        "技能槽 {}：{} → {}",
                        index + 1,
                        current_skill.name,
                        candidate.name
                    ),
                    vec![EvidenceNumber::new("slot", (index + 1) as f64)],
                )];
                reasons.extend(damage_reasons(&before, &after));
                for text in gap_reasons {
                    reasons.push(reason("function_gap", text, vec![]));
                }
                let new_types = skill_super_types(candidate);
                if !new_types.is_empty() {
                    reasons.push(reason(
                        "coverage",
                        format!("新增克制覆盖：{}", new_types.join("、")),
                        vec![EvidenceNumber::new("super_types", new_types.len() as f64)],
                    ));
                }
                if reasons.len() < 2 {
                    continue;
                }

                let opt = Optimization {
                    id: format!("opt-skill-{}-{}", pet.input.slot, index),
                    category: "skill".to_string(),
                    slot: pet.input.slot,
                    pet: pet.input.pet_name.clone(),
                    field: format!("skill.{index}"),
                    before: current_skill.name.clone(),
                    after: candidate.name.clone(),
                    patch: serde_json::json!({
                        "kind": "set_skill",
                        "slot": pet.input.slot,
                        "index": index,
                        "skill_uid": candidate.uid,
                        "skill_id": candidate.id,
                        "skill_name": candidate.name,
                    }),
                    reasons,
                    expected_gain: format!(
                        "有应答威胁 {}→{}；平均能耗 {:.1}",
                        answered(&before),
                        answered(&after),
                        avg_cost
                    ),
                    confidence: confidence(0.45, gain.max(0.0)),
                    source: "engine".to_string(),
                    depends_on: Vec::new(),
                    fingerprint: fingerprint(&pet.input),
                };
                let better = best.as_ref().map(|(_, g)| gain > *g).unwrap_or(true);
                if better {
                    best = Some((opt, gain));
                }
            }
        }
        if let Some(v) = best {
            out.push(v);
        }
    }
    out
}

fn bloodline_optimizations(
    _input: &LineupAnalysisInput,
    resolved: &[ResolvedPet],
    profile: &crate::model::TeamProfile,
) -> Vec<(Optimization, f64)> {
    // 血脉建议只做「可学血脉技能是否补足全队未覆盖属性」这一条可验证收益；
    // 不建模血脉本身的隐藏被动（DBT-ANALYSIS-007），也不假装改血脉会自动换技能。
    let uncovered: BTreeSet<String> = profile.coverage.uncovered_types.iter().cloned().collect();
    let mut out = Vec::new();
    for pet in resolved.iter().filter(|p| !p.input.is_empty_slot()) {
        if pet.input.available_bloodlines.is_empty() {
            continue;
        }
        let current_kind = pet
            .input
            .bloodline
            .as_ref()
            .map(|b| format!("{}:{}", b.kind, b.type_name.clone().unwrap_or_default()))
            .unwrap_or_else(|| "none:".to_string());

        let mut best: Option<(Optimization, f64)> = None;
        for option in &pet.input.available_bloodlines {
            let option_key = format!(
                "{}:{}",
                option.kind,
                option.type_name.clone().unwrap_or_default()
            );
            if option_key == current_kind {
                continue;
            }
            let bloodline_skills: Vec<&crate::model::SkillInput> = pet
                .input
                .learnable_skills
                .iter()
                .filter(|s| s.learn_method == "bloodline")
                .filter(|s| match (&option.kind[..], &option.type_name) {
                    ("type", Some(t)) => &s.type_name == t,
                    ("leader", _) => true,
                    _ => false,
                })
                .collect();
            if bloodline_skills.is_empty() {
                continue;
            }
            let mut best_skill: Option<(&crate::model::SkillInput, Vec<String>)> = None;
            for skill in bloodline_skills {
                let covered: Vec<String> = skill_super_types(skill)
                    .into_iter()
                    .filter(|t| uncovered.contains(t))
                    .collect();
                if covered.is_empty() {
                    continue;
                }
                let better = best_skill
                    .as_ref()
                    .map(|(_, old)| covered.len() > old.len())
                    .unwrap_or(true);
                if better {
                    best_skill = Some((skill, covered));
                }
            }
            let Some((skill, covered)) = best_skill else {
                continue;
            };
            let gain = covered.len() as f64;
            let reason = reason(
                "bloodline_synergy",
                format!(
                    "改为{}血脉后可学「{}」，补足对 {} 的克制覆盖（需在技能槽替换一个技能）",
                    option
                        .type_name
                        .clone()
                        .unwrap_or_else(|| "首领".to_string()),
                    skill.name,
                    covered.join("、")
                ),
                vec![EvidenceNumber::new("covered_types", gain)],
            );
            let opt = Optimization {
                id: format!(
                    "opt-bloodline-{}-{}",
                    pet.input.slot,
                    option
                        .type_name
                        .clone()
                        .unwrap_or_else(|| "leader".to_string())
                ),
                category: "bloodline".to_string(),
                slot: pet.input.slot,
                pet: pet.input.pet_name.clone(),
                field: "bloodline".to_string(),
                before: current_kind.clone(),
                after: option_key.clone(),
                patch: serde_json::json!({
                    "kind": "set_bloodline",
                    "slot": pet.input.slot,
                    "bloodline": {
                        "kind": option.kind,
                        "type_name": option.type_name,
                    },
                }),
                reasons: vec![reason],
                expected_gain: format!("补足 {} 个未覆盖属性（需配合技能替换）", covered.len()),
                confidence: confidence(0.4, gain),
                source: "engine".to_string(),
                depends_on: Vec::new(),
                fingerprint: fingerprint(&pet.input),
            };
            let better = best.as_ref().map(|(_, g)| gain > *g).unwrap_or(true);
            if better {
                best = Some((opt, gain));
            }
        }
        if let Some(v) = best {
            out.push(v);
        }
    }
    out
}

/// 愿力血脉建议（CORR-LINEUP-037 / 用户 2026-11-21 口径）：
/// 愿力与血脉挂钩——共鸣为「愿力强化」时，系别血脉决定愿力冲击属性（威力 80 / 能耗 2，
/// 引擎 resonance_phase_resolver 实现口径）。对「无稳定解」的威胁，给**无特定血脉技能**
/// 的精灵换血脉，用愿力补打击面；首领化精灵不换（首领化是独立机制）。
fn wish_bloodline_optimizations(
    input: &LineupAnalysisInput,
    resolved: &[ResolvedPet],
    threat_rows: &[crate::model::ThreatRow],
) -> Vec<(Optimization, f64)> {
    if input.resonance_magic_name.as_deref() != Some("愿力强化") {
        return Vec::new();
    }
    // 无稳定解的威胁（answers 为空或最佳判定为「无解」）。
    let unanswered: Vec<&team_advisor::ThreatV2> = input
        .threats
        .iter()
        .filter(|t| {
            threat_rows.iter().any(|r| {
                r.threat == t.pet_name
                    && r.answers
                        .first()
                        .map(|a| a.assessment == "无解")
                        .unwrap_or(true)
            })
        })
        .collect();
    if unanswered.is_empty() {
        return Vec::new();
    }

    let chart = damage_core::type_chart::full_type_chart();
    // 我方现有打击面：技能属性 + 现有愿力面（系别血脉）。愿力不该重复补已有的面。
    let mut owned_attack_types: BTreeSet<String> = resolved
        .iter()
        .filter(|p| !p.input.is_empty_slot())
        .flat_map(|p| p.input.skills.iter().filter(|s| s.is_attack()).map(|s| s.type_name.clone()))
        .collect();
    let wish_covered: BTreeSet<String> = resolved
        .iter()
        .filter(|p| !p.input.is_empty_slot())
        .filter_map(|p| {
            p.input
                .bloodline
                .as_ref()
                .filter(|b| b.kind == "type")
                .and_then(|b| b.type_name.clone())
        })
        .collect();
    owned_attack_types.extend(wish_covered.iter().cloned());

    let mut out = Vec::new();
    let mut suggested: BTreeSet<usize> = BTreeSet::new();
    for threat in &unanswered {
        let def_types = damage_eval::type_list(&threat.defensive_types);
        if def_types.is_empty() {
            continue;
        }
        // 找对该威胁克制（复合 ≥2.0）且我方还没有的攻击属性。
        let mut target: Option<(String, &'static str)> = None;
        for def in team_advisor::ALL_TYPES {
            let english = format!("{def:?}").to_lowercase();
            if owned_attack_types.contains(&english) {
                continue;
            }
            if chart.multiplier_against(def, &def_types) >= 2.0 {
                target = Some((english.clone(), def.label()));
                break;
            }
        }
        let Some((target_type, target_label)) = target else {
            continue;
        };

        // 候选：系别/无血脉、未携带「血脉习得」技能（无特定血脉技能）、非首领化、未被本轮用过。
        let candidate = resolved.iter().find(|p| {
            !p.input.is_empty_slot()
                && !suggested.contains(&p.input.slot)
                && p.input
                    .available_bloodlines
                    .iter()
                    .any(|b| b.kind == "type" && b.type_name.as_deref() == Some(target_type.as_str()))
                && p.input
                    .bloodline
                    .as_ref()
                    .map(|b| b.kind == "none" || b.kind == "type")
                    .unwrap_or(true)
                && !p
                    .input
                    .skills
                    .iter()
                    .any(|s| s.learn_method == "bloodline")
        });
        let Some(pet) = candidate else {
            continue;
        };
        suggested.insert(pet.input.slot);
        owned_attack_types.insert(target_type.clone());

        let before = pet
            .input
            .bloodline
            .as_ref()
            .map(|b| format!("{}:{}", b.kind, b.type_name.clone().unwrap_or_default()))
            .unwrap_or_else(|| "none:".to_string());
        let gain = 1.5;
        let opt = Optimization {
            id: format!("opt-bloodline-wish-{}-{}", pet.input.slot, target_type),
            category: "bloodline".to_string(),
            slot: pet.input.slot,
            pet: pet.input.pet_name.clone(),
            field: "bloodline".to_string(),
            before,
            after: format!("type:{target_type}"),
            patch: serde_json::json!({
                "kind": "set_bloodline",
                "slot": pet.input.slot,
                "bloodline": {
                    "kind": "type",
                    "type_name": target_type,
                },
            }),
            reasons: vec![
                reason(
                    "wish_coverage",
                    format!(
                        "愿力冲击属性随血脉：换{target_label}血脉后，愿力强化（威力80/能耗2，每场2次）对 {} 转为克制",
                        threat.pet_name
                    ),
                    vec![
                        EvidenceNumber::new("wish_power", crate::tactics::WISH_STRIKE_POWER as f64),
                        EvidenceNumber::new("wish_cost", crate::tactics::WISH_STRIKE_COST as f64),
                    ],
                ),
                reason(
                    "no_bloodline_skill_load",
                    "该精灵未携带血脉习得技能：换血脉不损失既有配置（首领化精灵不参与此建议）".to_string(),
                    vec![],
                ),
            ],
            expected_gain: format!("愿力面 +{target_label}（补对 {} 的打击面）", threat.pet_name),
            confidence: confidence(0.5, gain),
            source: "engine".to_string(),
            depends_on: Vec::new(),
            fingerprint: fingerprint(&pet.input),
        };
        out.push((opt, gain));
        if out.len() >= 3 {
            break;
        }
    }
    out
}

fn weakest_slot(
    team: &[ResolvedPet],
    threat_rows: &[crate::model::ThreatRow],
    locked_slots: &HashSet<usize>,
) -> Option<usize> {
    // 空槽优先；否则取「应答威胁最少」的**未锁定**槽位。
    // 核心包成员禁止换精灵（locked_slots），但字段级微调仍由其它建议负责。
    if let Some(pet) = team.iter().find(|p| p.input.is_empty_slot()) {
        return Some(pet.input.slot);
    }
    let max_slot = team.iter().map(|p| p.input.slot).max().unwrap_or(0);
    let mut best_slot: Option<usize> = None;
    let mut best_count = usize::MAX;
    for slot in 0..=max_slot {
        if locked_slots.contains(&slot) {
            continue;
        }
        let count = threat_rows
            .iter()
            .filter(|row| {
                row.answers.iter().any(|a| {
                    a.slot == slot && matches!(a.assessment.as_str(), "稳定解" | "先手解" | "互换")
                })
            })
            .count();
        if count <= best_count {
            best_count = count;
            best_slot = Some(slot);
        }
    }
    best_slot
}

fn pet_swap_optimizations(
    input: &LineupAnalysisInput,
    team: &[ResolvedPet],
    threat_rows: &[crate::model::ThreatRow],
    locked_slots: &HashSet<usize>,
) -> Vec<(Optimization, f64)> {
    if !input.config.include_pet_swap || input.candidates.is_empty() {
        return Vec::new();
    }
    let members: Vec<team_advisor::MemberInput> = input
        .team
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
    let proposal = team_advisor::suggest_counter_pick_v2(&team_advisor::CounterPickV2Input {
        members,
        threats: input.threats.clone(),
        candidates: input.candidates.clone(),
        exclude_family_ids: Vec::new(),
        top_n: 1,
    });
    let Some(op) = proposal.candidates.first() else {
        return Vec::new();
    };
    let Some(slot) = weakest_slot(team, threat_rows, locked_slots) else {
        return Vec::new();
    };
    let before_pet = team
        .iter()
        .find(|p| p.input.slot == slot)
        .map(|p| p.input.pet_name.clone())
        .unwrap_or_else(|| "空槽".to_string());
    let mut reasons = Vec::new();
    for text in op.reasons.iter().take(2) {
        reasons.push(reason("threat_answer", text.clone(), vec![]));
    }
    for evidence in op.evidence.iter().take(2) {
        reasons.push(reason(
            "threat_answer",
            format!(
                "对 {}：我方「{}」{} 发击杀，可接 {} 发",
                evidence.threat, evidence.our_skill, evidence.kills_in, evidence.survives_hits
            ),
            vec![
                EvidenceNumber::new("kills_in", evidence.kills_in as f64),
                EvidenceNumber::new("survives_hits", evidence.survives_hits as f64),
            ],
        ));
    }
    if reasons.is_empty() {
        return Vec::new();
    }
    let fingerprint = team
        .iter()
        .find(|p| p.input.slot == slot)
        .map(|p| p.input.fingerprint())
        .unwrap_or_default();
    let opt = Optimization {
        id: format!("opt-pet-swap-{slot}"),
        category: "pet_swap".to_string(),
        slot,
        pet: before_pet.clone(),
        field: "pet".to_string(),
        before: before_pet,
        after: op.pet_name.clone(),
        patch: serde_json::json!({
            "kind": "set_pet",
            "slot": slot,
            "family_id": op.family_id,
            "pet_name": op.pet_name,
            "direction": op.direction,
            "skills": op.skills,
        }),
        reasons,
        expected_gain: op.reasons.first().cloned().unwrap_or_else(|| "针对当前威胁的实证替换".to_string()),
        confidence: 0.62,
        source: "engine".to_string(),
        depends_on: Vec::new(),
        fingerprint,
    };
    vec![(opt, 1.0)]
}

pub fn generate(
    input: &LineupAnalysisInput,
    resolved: &[ResolvedPet],
    profile: &crate::model::TeamProfile,
    threat_rows: &[crate::model::ThreatRow],
    packages: &[TeamPackageOut],
) -> Vec<Optimization> {
    let locked_slots: HashSet<usize> = packages
        .iter()
        .flat_map(|p| p.locked_slots.iter().copied())
        .collect();
    let locked_skills: HashSet<(usize, String)> = packages
        .iter()
        .flat_map(|p| {
            p.locked_skills
                .iter()
                .map(|lock| (lock.slot, lock.skill.clone()))
        })
        .collect();

    let mut scored: Vec<(Optimization, f64)> = Vec::new();
    scored.extend(pet_swap_optimizations(
        input,
        resolved,
        threat_rows,
        &locked_slots,
    ));
    scored.extend(nature_optimizations(input, resolved, &locked_slots));
    scored.extend(iv_optimizations(input, resolved, &locked_slots));
    scored.extend(bloodline_optimizations(input, resolved, profile));
    scored.extend(wish_bloodline_optimizations(input, resolved, threat_rows));
    scored.extend(skill_optimizations(
        input,
        resolved,
        profile,
        &locked_skills,
        &locked_slots,
    ));

    let cap = input.config.max_per_category.max(1);
    let mut by_category: std::collections::BTreeMap<String, Vec<(Optimization, f64)>> =
        std::collections::BTreeMap::new();
    for (opt, gain) in scored {
        by_category.entry(opt.category.clone()).or_default().push((opt, gain));
    }
    let mut out = Vec::new();
    for (_, mut items) in by_category {
        items.sort_by(|a, b| {
            b.1.partial_cmp(&a.1)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then(a.0.slot.cmp(&b.0.slot))
                .then(a.0.id.cmp(&b.0.id))
        });
        items.truncate(cap);
        out.extend(items.into_iter().map(|(opt, _)| opt));
    }
    out
}

/// 判断某槽位当前是否还有可攻击技能（避免建议把唯一攻击技换掉）。
pub fn has_attack_move(pet: &LineupPetInput) -> bool {
    pet.skills.iter().any(|s| s.is_attack() && s.power > 0)
}

/// 攻击方向辅助（给 UI/理由复用）。
pub fn direction_of(pet: &LineupPetInput) -> String {
    attack_direction(pet)
}

/// 队伍某槽位的有效属性（供投影/UI）。
pub fn slot_stats(pet: &ResolvedPet) -> Option<crate::model::StatBlock> {
    effective_stats_or_base(pet)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{AnalysisConfig, LineupPetInput};
    use crate::profile::resolve_team;
    use team_advisor::StatsLite;

    fn pet(slot: usize, name: &str) -> LineupPetInput {
        LineupPetInput {
            slot,
            form_uid: format!("form_{slot}"),
            pet_name: name.to_string(),
            base_stats: StatsLite {
                hp: 100,
                attack: 100,
                magic_attack: 100,
                defense: 100,
                magic_defense: 100,
                speed: 100,
            },
            ..Default::default()
        }
    }

    #[test]
    fn wish_bloodline_fills_unanswered_threat_only_with_resonance() {
        // 机械坦克威胁 + 全队只有默认（无技能）⇒ 无稳定解；地对机械克制。
        let threat = team_advisor::ThreatV2 {
            family_id: 1,
            pet_name: "钢壁".to_string(),
            defensive_types: vec!["machine".to_string()],
            stats: team_advisor::StatsLite {
                hp: 400, attack: 10, magic_attack: 10, defense: 300, magic_defense: 300, speed: 10,
            },
            attack_skills: vec![team_advisor::SkillLite {
                name: "撞击".to_string(),
                type_name: "normal".to_string(),
                category: "physical".to_string(),
                power: 10,
            }],
            nature_up: None,
            nature_down: None,
            talent_stats: Vec::new(),
        };
        let rows = vec![crate::model::ThreatRow {
            threat: "钢壁".to_string(),
            threat_types: vec!["machine".to_string()],
            weight: 1.0,
            answers: vec![],
        }];

        // 无可选血脉 ⇒ 没有可换目标，不输出（不猜）。
        let resolved = resolve_team(&[pet(0, "工具人")], &AnalysisConfig::default());
        let mut input = LineupAnalysisInput {
            resonance_magic_name: Some("愿力强化".to_string()),
            threats: vec![threat],
            ..Default::default()
        };
        assert!(wish_bloodline_optimizations(&input, &resolved, &rows).is_empty());

        // 补上候选血脉（火/水）：火已被现有血脉占用，水对机械克制 ⇒ 建议换水血脉。
        let mut q = pet(0, "工具人");
        q.available_bloodlines = vec![
            crate::model::BloodlineInput { kind: "type".into(), type_name: Some("fire".into()), skill_uids: vec![] },
            crate::model::BloodlineInput { kind: "type".into(), type_name: Some("water".into()), skill_uids: vec![] },
        ];
        q.bloodline = Some(crate::model::BloodlineInput { kind: "type".into(), type_name: Some("fire".into()), skill_uids: vec![] });
        let resolved2 = resolve_team(&[q], &AnalysisConfig::default());
        let out2 = wish_bloodline_optimizations(&input, &resolved2, &rows);
        assert_eq!(out2.len(), 1);
        assert_eq!(out2[0].0.after, "type:water");
        assert!(out2[0].0.reasons.iter().any(|r| r.kind == "wish_coverage"));

        // 共鸣不是愿力强化 ⇒ 不输出。
        input.resonance_magic_name = Some("进化之力".to_string());
        assert!(wish_bloodline_optimizations(&input, &resolved2, &rows).is_empty());
    }

    #[test]
    fn weakest_slot_skips_package_locked_slots() {
        let team = resolve_team(
            &[pet(0, "裘卡"), pet(1, "翡翠水母"), pet(2, "厉毒修萝")],
            &AnalysisConfig::default(),
        );
        let locked: HashSet<usize> = [0usize, 1usize].into_iter().collect();
        // 槽 2 未锁定；0/1 是核心包成员，不能被选为换宠目标。
        assert_eq!(weakest_slot(&team, &[], &locked), Some(2));
        let all: HashSet<usize> = [0usize, 1usize, 2usize].into_iter().collect();
        assert_eq!(weakest_slot(&team, &[], &all), None);
    }
}
