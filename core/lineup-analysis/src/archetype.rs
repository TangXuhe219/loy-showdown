//! 阵容原型判定（速攻 / 强化推队 / 消耗 / 天气 / 爆发 / 均衡 / 反环境）。
//!
//! 实际实现效果：基于队伍特征（速度带、功能计数、克制覆盖、耐久、能耗）做加权打分，
//! 输出 top1/top2 + 证据。规则是显式可读的启发式，不是训练模型；阈值改动会直接改变
//! 判定结果，必须同步测试 fixture（L1-019 已在 DBT-ANALYSIS-002/004 登记近似）。

use crate::model::{ArchetypeScore, ArchetypeVerdict, LineupPetInput, TeamProfile};
use crate::profile::ResolvedPet;
use crate::stats;

fn norm(value: f64, max: f64) -> f64 {
    if max <= 0.0 {
        0.0
    } else {
        (value / max).clamp(0.0, 1.0)
    }
}

fn high_power_count(team: &[LineupPetInput]) -> usize {
    team.iter()
        .flat_map(|p| p.skills.iter())
        .filter(|s| crate::tags::skill_has_tag(&s.uid, "high_power"))
        .count()
}

fn weather_trait_count(resolved: &[ResolvedPet]) -> usize {
    resolved
        .iter()
        .filter(|p| p.trait_tags.iter().any(|t| t == "weather_set"))
        .count()
}

fn score_archetypes(
    team: &[LineupPetInput],
    resolved: &[ResolvedPet],
    profile: &TeamProfile,
    opponent_present: bool,
) -> Vec<(ArchetypeScore, f64)> {
    let n = resolved
        .iter()
        .filter(|p| !p.input.is_empty_slot())
        .count()
        .max(1) as f64;
    let env = stats::env_speeds();
    let fast_count = resolved
        .iter()
        .filter(|p| p.speed.map(|s| s >= env.p75).unwrap_or(false))
        .count();
    let very_fast_count = resolved
        .iter()
        .filter(|p| p.speed.map(|s| s >= env.p90).unwrap_or(false))
        .count();
    let median = profile.speed_band.median;
    let speed_range = (env.p95 - env.p50).max(1) as f64;
    let fast_ratio = fast_count as f64 / n;
    let very_fast_ratio = very_fast_count as f64 / n;
    let priority_norm = norm(profile.functions.priority as f64, 4.0);
    let setup_norm = norm(profile.functions.setup as f64, 4.0);
    let recovery_norm = norm(profile.functions.recovery as f64, 3.0);
    let defense_norm = norm(profile.functions.defense as f64, 4.0);
    let control_norm = norm(profile.functions.control as f64, 4.0);
    let weather_norm = norm(profile.functions.weather as f64, 2.0);
    let weather_traits = weather_trait_count(resolved);
    let hazard_norm = norm((profile.functions.hazard + profile.functions.hazard_clear) as f64, 4.0);
    let bulk_avg = (profile.bulk.physical + profile.bulk.magical) / 2.0;
    let bulk_norm = norm(bulk_avg, 30.0);
    let super_count = profile.coverage.super_effective_types.len() as f64;
    let coverage_norm = norm(super_count, 14.0);
    let uncovered = profile.coverage.uncovered_types.len() as f64;
    let hp_count = high_power_count(team) as f64;
    let high_power_norm = norm(hp_count, 6.0);
    let speed_high = if median >= env.p75 { 1.0 } else { norm(median as f64, env.p75 as f64) };
    let slow_norm = if median <= env.p50 {
        1.0
    } else {
        (1.0 - (median - env.p50) as f64 / speed_range).clamp(0.0, 1.0)
    };
    let attack_total = profile.attack_direction.physical
        + profile.attack_direction.magical
        + profile.attack_direction.mixed
        + profile.attack_direction.none;
    let attack_spread = (profile.attack_direction.physical > 0) as i32
        + (profile.attack_direction.magical > 0) as i32
        + (profile.attack_direction.mixed > 0) as i32;
    let role_spread = attack_spread as f64 / 3.0 + (bulk_norm > 0.4) as i32 as f64 + priority_norm;

    let mut out = Vec::new();

    let mut speed_control = 0.35 * fast_ratio
        + 0.20 * very_fast_ratio
        + 0.20 * priority_norm
        + 0.15 * speed_high
        + 0.10 * coverage_norm;
    speed_control = speed_control.clamp(0.0, 1.0);
    out.push((
        ArchetypeScore {
            key: "speed_control".to_string(),
            label: "速攻".to_string(),
            score: round2(speed_control),
            confidence: 0.0,
            evidence: vec![
                format!("速度带 {}/{}/{}（环境 p50/p75/p90 = {}/{}/{}）", profile.speed_band.min, median, profile.speed_band.max, env.p50, env.p75, env.p90),
                format!("快过 p75 的精灵 {}/{}；先制技 {} 个", fast_count, n as usize, profile.functions.priority),
            ],
        },
        speed_control,
    ));

    let mut setup_sweep = 0.40 * setup_norm
        + 0.25 * recovery_norm
        + 0.15 * speed_high
        + 0.10 * bulk_norm
        + 0.10 * coverage_norm;
    setup_sweep = setup_sweep.clamp(0.0, 1.0);
    out.push((
        ArchetypeScore {
            key: "setup_sweep".to_string(),
            label: "强化推队".to_string(),
            score: round2(setup_sweep),
            confidence: 0.0,
            evidence: vec![
                format!("强化技 {} 个；回复技 {} 个", profile.functions.setup, profile.functions.recovery),
                format!("速度中位 {}；克制覆盖 {}/18", median, super_count as usize),
            ],
        },
        setup_sweep,
    ));

    let mut stall = 0.35 * recovery_norm
        + 0.25 * defense_norm
        + 0.20 * bulk_norm
        + 0.10 * slow_norm
        + 0.10 * control_norm;
    stall = stall.clamp(0.0, 1.0);
    out.push((
        ArchetypeScore {
            key: "stall".to_string(),
            label: "消耗".to_string(),
            score: round2(stall),
            confidence: 0.0,
            evidence: vec![
                format!("回复 {} / 防御 {} / 控场 {}", profile.functions.recovery, profile.functions.defense, profile.functions.control),
                format!("耐久指数 {:.1}/{:.1}；速度中位 {}（环境 p50 {}）", profile.bulk.physical, profile.bulk.magical, median, env.p50),
            ],
        },
        stall,
    ));

    let weather_presence = weather_norm.max(norm(weather_traits as f64, 2.0));
    let mut weather = 0.60 * weather_presence + 0.20 * coverage_norm + 0.20 * speed_high;
    weather = weather.clamp(0.0, 1.0);
    out.push((
        ArchetypeScore {
            key: "weather".to_string(),
            label: "天气".to_string(),
            score: round2(weather),
            confidence: 0.0,
            evidence: vec![
                format!("天气技 {} 个；天气特性 {} 只", profile.functions.weather, weather_traits),
                format!("克制覆盖 {}/18；速度中位 {}", super_count as usize, median),
            ],
        },
        weather,
    ));

    let mut hyper_offense = 0.40 * high_power_norm
        + 0.25 * speed_high
        + 0.20 * (1.0 - defense_norm)
        + 0.15 * (1.0 - recovery_norm);
    hyper_offense = hyper_offense.clamp(0.0, 1.0);
    out.push((
        ArchetypeScore {
            key: "hyper_offense".to_string(),
            label: "爆发".to_string(),
            score: round2(hyper_offense),
            confidence: 0.0,
            evidence: vec![
                format!("高威力技 {} 个；防御技 {} 个 / 回复技 {} 个", hp_count as usize, profile.functions.defense, profile.functions.recovery),
                format!("速度中位 {}；速度带 {}-{}", median, profile.speed_band.min, profile.speed_band.max),
            ],
        },
        hyper_offense,
    ));

    let mut balance = 0.28 * coverage_norm
        + 0.22 * (1.0 - (fast_ratio - 0.5).abs() * 2.0).max(0.0)
        + 0.18 * (1.0 - (setup_norm - 0.5).abs() * 2.0).max(0.0)
        + 0.14 * norm(role_spread, 2.0)
        + 0.10 * norm(attack_total as f64, 6.0)
        + 0.08 * hazard_norm;
    balance = balance.clamp(0.0, 1.0);
    out.push((
        ArchetypeScore {
            key: "balance".to_string(),
            label: "均衡".to_string(),
            score: round2(balance),
            confidence: 0.0,
            evidence: vec![
                format!("克制覆盖 {}/18；未覆盖 {}；双攻向 {}", super_count as usize, uncovered as usize, attack_spread),
                format!("速度/强化分布均衡度：快 {} / 强化 {} / 回复 {}", fast_count, profile.functions.setup, profile.functions.recovery),
            ],
        },
        balance,
    ));

    if opponent_present {
        let mut counter_meta = 0.45 * coverage_norm + 0.30 * (1.0 - norm(uncovered, 18.0)) + 0.25 * control_norm;
        counter_meta = counter_meta.clamp(0.0, 1.0);
        out.push((
            ArchetypeScore {
                key: "counter_meta".to_string(),
                label: "反环境".to_string(),
                score: round2(counter_meta),
                confidence: 0.0,
                evidence: vec![format!("对位威胁覆盖与控场评分（敌方在输入中）")],
            },
            counter_meta,
        ));
    }

    out
}

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

pub fn detect(
    team: &[LineupPetInput],
    resolved: &[ResolvedPet],
    profile: &TeamProfile,
    opponent_present: bool,
) -> ArchetypeVerdict {
    let mut scored = score_archetypes(team, resolved, profile, opponent_present);
    scored.sort_by(|a, b| {
        b.1.partial_cmp(&a.1)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.0.key.cmp(&b.0.key))
    });

    let (mut primary, top_score) = scored
        .first()
        .cloned()
        .unwrap_or_else(|| (ArchetypeScore::default(), 0.0));
    let second = scored.get(1).cloned();

    primary.confidence = round2((0.45 + top_score * 0.55).clamp(0.0, 0.95));
    let secondary = second.and_then(|(mut s, score)| {
        if score >= 0.30 && score >= top_score * 0.55 {
            s.confidence = round2((0.35 + score * 0.5).clamp(0.0, 0.85));
            Some(s)
        } else {
            None
        }
    });

    if top_score <= 0.0 {
        return ArchetypeVerdict {
            primary: ArchetypeScore {
                key: "unknown".to_string(),
                label: "未知".to_string(),
                score: 0.0,
                confidence: 0.0,
                evidence: vec!["阵容为空或数据不足，无法判定原型".to_string()],
            },
            secondary: None,
        };
    }

    ArchetypeVerdict {
        primary,
        secondary,
    }
}
