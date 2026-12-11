//! 阵容原型判定（速攻 / 强化推队 / 消耗 / 天气 / 爆发 / 均衡 / 反环境）。
//!
//! 实际实现效果：基于队伍特征（速度带、功能计数、克制覆盖、耐久、能耗）做加权打分，
//! 输出 top1/top2 + 证据。规则是显式可读的启发式，不是训练模型；阈值改动会直接改变
//! 判定结果，必须同步测试 fixture（L1-019 已在 DBT-ANALYSIS-002/004 登记近似）。
//!
//! ADR-465：归一化特征抽到 `features.rs`，本文件与 `shape.rs` 共用；打分公式未改。

use crate::features::{self, ShapeFeatures};
use crate::model::{ArchetypeScore, ArchetypeVerdict, LineupPetInput, TeamProfile};
use crate::profile::ResolvedPet;

/// 计算全部原型分（不排序）；`detect` 与 `shape` 共用。
pub(crate) fn score_all(
    team: &[LineupPetInput],
    resolved: &[ResolvedPet],
    profile: &TeamProfile,
    opponent_present: bool,
) -> Vec<(ArchetypeScore, f64)> {
    let f = features::compute(team, resolved, profile);
    score_archetypes(&f, profile, opponent_present)
}

fn score_archetypes(
    f: &ShapeFeatures,
    profile: &TeamProfile,
    opponent_present: bool,
) -> Vec<(ArchetypeScore, f64)> {
    let n = f.n;

    let mut out = Vec::new();

    let mut speed_control = 0.35 * f.fast_ratio
        + 0.20 * f.very_fast_ratio
        + 0.20 * f.priority_norm
        + 0.15 * f.speed_high
        + 0.10 * f.coverage_norm;
    speed_control = speed_control.clamp(0.0, 1.0);
    out.push((
        ArchetypeScore {
            key: "speed_control".to_string(),
            label: "速攻".to_string(),
            score: round2(speed_control),
            confidence: 0.0,
            evidence: vec![
                format!(
                    "速度带 {}/{}/{}（环境 p50/p75/p90 = {}/{}/{}）",
                    profile.speed_band.min,
                    f.median,
                    profile.speed_band.max,
                    f.env_p50,
                    f.env_p75,
                    f.env_p90
                ),
                format!(
                    "快过 p75 的精灵 {}/{}；先制技 {} 个",
                    f.fast_count, n as usize, profile.functions.priority
                ),
            ],
        },
        speed_control,
    ));

    let mut setup_sweep = 0.40 * f.setup_norm
        + 0.25 * f.recovery_norm
        + 0.15 * f.speed_high
        + 0.10 * f.bulk_norm
        + 0.10 * f.coverage_norm;
    setup_sweep = setup_sweep.clamp(0.0, 1.0);
    out.push((
        ArchetypeScore {
            key: "setup_sweep".to_string(),
            label: "强化推队".to_string(),
            score: round2(setup_sweep),
            confidence: 0.0,
            evidence: vec![
                format!(
                    "强化技 {} 个；回复技 {} 个",
                    profile.functions.setup, profile.functions.recovery
                ),
                format!("速度中位 {}；克制覆盖 {}/18", f.median, f.super_count),
            ],
        },
        setup_sweep,
    ));

    let mut stall = 0.35 * f.recovery_norm
        + 0.25 * f.defense_norm
        + 0.20 * f.bulk_norm
        + 0.10 * f.slow_norm
        + 0.10 * f.control_norm;
    stall = stall.clamp(0.0, 1.0);
    out.push((
        ArchetypeScore {
            key: "stall".to_string(),
            label: "消耗".to_string(),
            score: round2(stall),
            confidence: 0.0,
            evidence: vec![
                format!(
                    "回复 {} / 防御 {} / 控场 {}",
                    profile.functions.recovery,
                    profile.functions.defense,
                    profile.functions.control
                ),
                format!(
                    "耐久指数 {:.1}/{:.1}；速度中位 {}（环境 p50 {}）",
                    profile.bulk.physical, profile.bulk.magical, f.median, f.env_p50
                ),
            ],
        },
        stall,
    ));

    let weather_presence = f
        .weather_norm
        .max(features::norm(f.weather_traits as f64, 2.0));
    let mut weather = 0.60 * weather_presence + 0.20 * f.coverage_norm + 0.20 * f.speed_high;
    weather = weather.clamp(0.0, 1.0);
    out.push((
        ArchetypeScore {
            key: "weather".to_string(),
            label: "天气".to_string(),
            score: round2(weather),
            confidence: 0.0,
            evidence: vec![
                format!(
                    "天气技 {} 个；天气特性 {} 只",
                    profile.functions.weather, f.weather_traits
                ),
                format!("克制覆盖 {}/18；速度中位 {}", f.super_count, f.median),
            ],
        },
        weather,
    ));

    let mut hyper_offense = 0.40 * f.high_power_norm
        + 0.25 * f.speed_high
        + 0.20 * (1.0 - f.defense_norm)
        + 0.15 * (1.0 - f.recovery_norm);
    hyper_offense = hyper_offense.clamp(0.0, 1.0);
    out.push((
        ArchetypeScore {
            key: "hyper_offense".to_string(),
            label: "爆发".to_string(),
            score: round2(hyper_offense),
            confidence: 0.0,
            evidence: vec![
                format!(
                    "高威力技 {} 个；防御技 {} 个 / 回复技 {} 个",
                    f.hp_count, profile.functions.defense, profile.functions.recovery
                ),
                format!(
                    "速度中位 {}；速度带 {}-{}",
                    f.median, profile.speed_band.min, profile.speed_band.max
                ),
            ],
        },
        hyper_offense,
    ));

    let mut balance = 0.28 * f.coverage_norm
        + 0.22 * (1.0 - (f.fast_ratio - 0.5).abs() * 2.0).max(0.0)
        + 0.18 * (1.0 - (f.setup_norm - 0.5).abs() * 2.0).max(0.0)
        + 0.14 * features::norm(f.role_spread, 2.0)
        + 0.10 * features::norm(f.attack_total as f64, 6.0)
        + 0.08 * f.hazard_norm;
    balance = balance.clamp(0.0, 1.0);
    out.push((
        ArchetypeScore {
            key: "balance".to_string(),
            label: "均衡".to_string(),
            score: round2(balance),
            confidence: 0.0,
            evidence: vec![
                format!(
                    "克制覆盖 {}/18；未覆盖 {}；双攻向 {}",
                    f.super_count, f.uncovered, f.attack_spread
                ),
                format!(
                    "速度/强化分布均衡度：快 {} / 强化 {} / 回复 {}",
                    f.fast_count, profile.functions.setup, profile.functions.recovery
                ),
            ],
        },
        balance,
    ));

    if opponent_present {
        let mut counter_meta = 0.45 * f.coverage_norm
            + 0.30 * (1.0 - features::norm(f.uncovered as f64, 18.0))
            + 0.25 * f.control_norm;
        counter_meta = counter_meta.clamp(0.0, 1.0);
        out.push((
            ArchetypeScore {
                key: "counter_meta".to_string(),
                label: "反环境".to_string(),
                score: round2(counter_meta),
                confidence: 0.0,
                evidence: vec!["对位威胁覆盖与控场评分（敌方在输入中）".to_string()],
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
    let mut scored = score_all(team, resolved, profile, opponent_present);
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

    ArchetypeVerdict { primary, secondary }
}
