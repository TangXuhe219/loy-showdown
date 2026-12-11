//! 队伍形状特征（ADR-465）：把原型打分用的归一化特征抽成单一来源。
//!
//! 实际实现效果：纯函数，输入 team / resolved / profile，输出 `ShapeFeatures`；
//! 公式与 ADR-465 改造前的 `archetype.rs` 逐项一致（golden 由 `analysis_units` 兜底）。
//! 只做特征计算，不做判定/建议（L1-003）；本文件不读 IO。

use crate::model::{LineupPetInput, TeamProfile};
use crate::profile::ResolvedPet;
use crate::stats;
use crate::tags;

/// 归一化后的队伍特征快照；`archetype.rs` 与 `shape.rs` 共用。
#[derive(Debug, Clone)]
pub(crate) struct ShapeFeatures {
    /// 非空槽数量（至少 1，避免除零）。
    pub n: f64,
    pub env_p50: i64,
    pub env_p75: i64,
    pub env_p90: i64,
    pub fast_count: usize,
    pub fast_ratio: f64,
    pub very_fast_ratio: f64,
    pub median: i64,
    pub priority_norm: f64,
    pub setup_norm: f64,
    pub recovery_norm: f64,
    pub defense_norm: f64,
    pub control_norm: f64,
    pub weather_norm: f64,
    pub weather_traits: usize,
    pub hazard_norm: f64,
    pub bulk_norm: f64,
    pub super_count: usize,
    pub coverage_norm: f64,
    pub uncovered: usize,
    pub hp_count: usize,
    pub high_power_norm: f64,
    pub speed_high: f64,
    pub slow_norm: f64,
    pub attack_total: usize,
    pub attack_spread: i32,
    pub role_spread: f64,
}

/// `value / max` 截断到 0..1；`max <= 0` 返回 0。
pub(crate) fn norm(value: f64, max: f64) -> f64 {
    if max <= 0.0 {
        0.0
    } else {
        (value / max).clamp(0.0, 1.0)
    }
}

fn high_power_count(team: &[LineupPetInput]) -> usize {
    team.iter()
        .flat_map(|p| p.skills.iter())
        .filter(|s| tags::skill_has_tag(&s.uid, "high_power"))
        .count()
}

fn weather_trait_count(resolved: &[ResolvedPet]) -> usize {
    resolved
        .iter()
        .filter(|p| p.trait_tags.iter().any(|t| t == "weather_set"))
        .count()
}

/// 计算特征；与 `archetype.rs` 改造前逐项一致，不含任何判定。
pub(crate) fn compute(
    team: &[LineupPetInput],
    resolved: &[ResolvedPet],
    profile: &TeamProfile,
) -> ShapeFeatures {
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
    let hazard_norm = norm(
        (profile.functions.hazard + profile.functions.hazard_clear) as f64,
        4.0,
    );
    let bulk_avg = (profile.bulk.physical + profile.bulk.magical) / 2.0;
    let bulk_norm = norm(bulk_avg, 30.0);
    let super_count = profile.coverage.super_effective_types.len();
    let coverage_norm = norm(super_count as f64, 14.0);
    let uncovered = profile.coverage.uncovered_types.len();
    let hp_count = high_power_count(team);
    let high_power_norm = norm(hp_count as f64, 6.0);
    let speed_high = if median >= env.p75 {
        1.0
    } else {
        norm(median as f64, env.p75 as f64)
    };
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

    ShapeFeatures {
        n,
        env_p50: env.p50,
        env_p75: env.p75,
        env_p90: env.p90,
        fast_count,
        fast_ratio,
        very_fast_ratio,
        median,
        priority_norm,
        setup_norm,
        recovery_norm,
        defense_norm,
        control_norm,
        weather_norm,
        weather_traits,
        hazard_norm,
        bulk_norm,
        super_count,
        coverage_norm,
        uncovered,
        hp_count,
        high_power_norm,
        speed_high,
        slow_norm,
        attack_total,
        attack_spread,
        role_spread,
    }
}
