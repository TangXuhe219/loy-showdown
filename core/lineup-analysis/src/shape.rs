//! 队伍画像 v1（ADR-465）：二维坐标 + 六轴特征。
//!
//! 实际实现效果：复用 `features.rs` 与 `archetype::score_all` 的现有分，
//! 输出确定性 0~1 值；不预测对局、不读 meta 语料。公式变更必须 bump `SHAPE_REV`
//! 并同步 DBT-ANALYSIS-019；空队/数据不足返回 `None`（不得补 0）。

use crate::archetype;
use crate::features;
use crate::model::{LineupPetInput, TeamProfile, TeamShape, TeamShapeAxis, TeamShapeMap};
use crate::profile::ResolvedPet;

pub(crate) const SHAPE_VERSION: u32 = 1;
pub(crate) const SHAPE_REV: &str = "team-shape/1.0.0";

fn round2(v: f64) -> f64 {
    if v.is_finite() {
        (v * 100.0).round() / 100.0
    } else {
        0.0
    }
}

fn axis(key: &str, label: &str, value: f64, evidence: Vec<String>) -> TeamShapeAxis {
    TeamShapeAxis {
        key: key.to_string(),
        label: label.to_string(),
        value: round2(value.clamp(0.0, 1.0)),
        evidence,
    }
}

/// 计算队伍画像；`opponent_present` 只影响 `counter_meta` 分（本函数不消费该轴）。
pub(crate) fn analyze(
    team: &[LineupPetInput],
    resolved: &[ResolvedPet],
    profile: &TeamProfile,
    opponent_present: bool,
) -> Option<TeamShape> {
    if team.iter().all(|p| p.is_empty_slot()) {
        return None;
    }

    let f = features::compute(team, resolved, profile);
    let scores = archetype::score_all(team, resolved, profile, opponent_present);
    let get = |key: &str| scores.iter().find(|(s, _)| s.key == key).map(|(_, v)| *v);

    let speed_control = get("speed_control")?;
    let setup_sweep = get("setup_sweep")?;
    let weather = get("weather")?;
    let hyper_offense = get("hyper_offense")?;
    let stall = get("stall")?;

    // 主动执行 − 被动应对，映射到 [-1, 1] 后再归一到 [0, 1]。
    let proactive = (speed_control + setup_sweep + weather + hyper_offense) / 4.0;
    let self_containment = (proactive - stall + 1.0) / 2.0;
    let tempo = f.speed_high;
    let burst = f.high_power_norm;
    let bulk = (f.bulk_norm + f.defense_norm + f.recovery_norm) / 3.0;
    let coverage = f.coverage_norm;
    // 资源：低均费 + 回能精灵 + 0 费填充，高 = 更可持续。
    let resource = 0.4 * (1.0 - features::norm(profile.energy.avg_cost, 4.0))
        + 0.3 * features::norm(profile.energy.energy_recovery_pets as f64, 3.0)
        + 0.3 * features::norm(profile.energy.zero_cost_pets as f64, 6.0);

    let self_axis = axis(
        "self_containment",
        "自闭度",
        self_containment,
        vec![
            format!("主动均分 {:.2}；消耗 {:.2}", proactive, stall),
            format!("应对技 {} 个", profile.energy.counter_skills),
        ],
    );
    let tempo_axis = axis(
        "tempo",
        "节奏",
        tempo,
        vec![format!(
            "速度中位 {}（环境 p50/p75 = {}/{}）",
            f.median, f.env_p50, f.env_p75
        )],
    );
    let burst_axis = axis(
        "burst",
        "爆发",
        burst,
        vec![format!("高威力技 {} 个", f.hp_count)],
    );
    let bulk_axis = axis(
        "bulk",
        "耐久",
        bulk,
        vec![
            format!(
                "物耐 {:.1} / 魔耐 {:.1}",
                profile.bulk.physical, profile.bulk.magical
            ),
            format!(
                "回复 {} / 防御 {}",
                profile.functions.recovery, profile.functions.defense
            ),
        ],
    );
    let coverage_axis = axis(
        "coverage",
        "覆盖",
        coverage,
        vec![
            format!("克制覆盖 {}/18", f.super_count),
            format!("未覆盖 {}", f.uncovered),
        ],
    );
    let resource_axis = axis(
        "resource",
        "资源",
        resource,
        vec![
            format!("均费 {:.1}", profile.energy.avg_cost),
            format!("回能精灵 {}", profile.energy.energy_recovery_pets),
            format!("0 费精灵 {}", profile.energy.zero_cost_pets),
        ],
    );

    let x = self_axis.value;
    let y = tempo_axis.value;
    Some(TeamShape {
        version: SHAPE_VERSION,
        shape_rev: SHAPE_REV.to_string(),
        calibration: "absolute_0_1".to_string(),
        map: TeamShapeMap {
            x,
            y,
            x_key: "self_containment".to_string(),
            y_key: "tempo".to_string(),
            x_label: "自闭度".to_string(),
            y_label: "节奏".to_string(),
        },
        axes: vec![
            self_axis,
            tempo_axis,
            burst_axis,
            bulk_axis,
            coverage_axis,
            resource_axis,
        ],
    })
}
