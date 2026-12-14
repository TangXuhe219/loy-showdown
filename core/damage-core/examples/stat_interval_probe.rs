//! ADR-478 I2/I3 语料探针：区间收窄（反向区间 / 候选 hull）+ 伤害区间四态校验。
//!
//! 输入 JSONL 每行（`_loy_teardown/stat_interval_probe_prep.py` 从双视角盲测 948 案导出）：
//! `id / observed / category / power / level / effectiveness / stab / 可选
//!  damage_multiplier_percents / hidden_side(attacker|defender) / att_base[6] / def_base[6] /
//!  attack_truth / defense_truth / clean`。
//!
//! 每条输出（全部走 damage-core 正式 API，不另写公式）：
//! 1. `prior_range`：隐藏侧相关的伤害属性在 `stat_interval(base, PVP 已知培养 + 未知 IV/性格)`
//!    下的合法区间（+是否罩住真值）；
//! 2. `effective_interval`：`damage_reverse::stat_interval_from_damage` 反解有效属性区间；
//!    `narrow_effective`：I2 把该区间并进面板区间（`narrow_stat_interval_by_effective_range`）
//!    的结果（覆盖真值 / 收窄后宽度 / 空交集错误）；
//! 3. `reverse_candidates`：`reverse_*_from_damage_at` 的 `(iv,方向)` 候选集 → hull；
//!    `narrow_candidates`：I2 用候选 hull 收窄面板区间（`narrow_stat_interval_by_candidates`）；
//! 4. `check`：I3 `check_damage_interval` 四态（已知侧点值 + 隐藏侧 prior 区间）+
//!    重复调用一致性（V5 确定性）。
//!
//! 用法：
//! `cargo run -q -p damage-core --example stat_interval_probe -- <in.jsonl> <out.jsonl>`

use std::io::Write;

use damage_core::cultivation::Cultivation;
use damage_core::damage_core::{
    calculate_damage, BattleContext, PetBaseStats, PetStats, RoundingMode, Skill, SkillCategory,
    StatType,
};
use damage_core::damage_interval_check::{check_damage_interval, DamageCheckLimits, SideStatDomain};
use damage_core::damage_reverse::{
    reverse_attacker_stat_from_damage_at, reverse_defender_stat_from_damage_at,
    stat_interval_from_damage,
};
use damage_core::stat_interval::{
    narrow_stat_interval_by_candidates, narrow_stat_interval_by_effective_range, stat_interval,
    CultivationSpec, KnownStats, StatRange,
};
use damage_core::stat_reverse::stat_candidate_hull;
use serde_json::{json, Value};

/// PVP 5 星公式个体域上界（`effective_iv_domain(5, 60)` = [0,42,48,54,60]）。
const IV_MAX_PVP: i32 = 60;
/// 有效属性搜索上界（与 `damage_reverse_probe.rs` 同口径）。
const STAT_SEARCH_MAX: i32 = 4000;

fn base6(v: &Value) -> PetBaseStats {
    let a = v.as_array().cloned().unwrap_or_default();
    let g = |i: usize| a.get(i).and_then(|x| x.as_i64()).unwrap_or(1) as i32;
    PetBaseStats::new(g(0), g(1), g(2), g(3), g(4), g(5))
}

fn attacker_pet(value: i32) -> PetStats {
    PetStats::new(1000, value, value, 100, 100, 100)
}

fn defender_pet(value: i32) -> PetStats {
    PetStats::new(1000, 100, 100, value, value, 100)
}

fn context_of(case: &Value) -> BattleContext {
    let level = case.get("level").and_then(|x| x.as_i64()).unwrap_or(60) as i32;
    let stab = case.get("stab").and_then(|x| x.as_bool()).unwrap_or(false);
    let eff = case.get("effectiveness").and_then(|x| x.as_f64()).unwrap_or(1.0);
    let mut final_mod = 1.0_f64;
    if let Some(arr) = case.get("damage_multiplier_percents").and_then(|x| x.as_array()) {
        for p in arr.iter().filter_map(|x| x.as_f64()) {
            final_mod *= f64::max(0.0, 1.0 + p / 100.0);
        }
    }
    BattleContext::new(
        level,
        0,
        0.0,
        0.0,
        if stab { 1.25 } else { 1.0 },
        eff,
        1.0,
        final_mod,
        RoundingMode::Normal,
    )
}

fn err_str(e: damage_core::stat_interval::IntervalNarrowError) -> &'static str {
    match e {
        damage_core::stat_interval::IntervalNarrowError::EmptyCandidates => "EmptyCandidates",
        damage_core::stat_interval::IntervalNarrowError::EmptyIntersection => "EmptyIntersection",
    }
}

fn range_json(r: StatRange) -> Value {
    json!([r.min, r.max])
}

fn main() {
    let mut args = std::env::args().skip(1);
    let (Some(input), Some(output)) = (args.next(), args.next()) else {
        eprintln!("用法: stat_interval_probe <cases.jsonl> <out.jsonl>");
        std::process::exit(2);
    };
    let text = std::fs::read_to_string(&input).unwrap_or_else(|e| {
        eprintln!("读不到 {input}: {e}");
        std::process::exit(2);
    });
    let mut out_lines: Vec<String> = Vec::new();
    let mut n = 0usize;
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let case: Value = match serde_json::from_str(line) {
            Ok(v) => v,
            Err(e) => {
                eprintln!("解析失败: {e}");
                continue;
            }
        };
        let Some(id) = case.get("id").and_then(|x| x.as_str()) else {
            continue;
        };
        let observed = case.get("observed").and_then(|x| x.as_i64()).unwrap_or(0) as i32;
        let power = case.get("power").and_then(|x| x.as_i64()).unwrap_or(0) as i32;
        let attack_truth = case.get("attack_truth").and_then(|x| x.as_i64()).unwrap_or(0) as i32;
        let defense_truth = case.get("defense_truth").and_then(|x| x.as_i64()).unwrap_or(0) as i32;
        let att_base = base6(case.get("att_base").unwrap_or(&Value::Null));
        let def_base = base6(case.get("def_base").unwrap_or(&Value::Null));
        let hidden_attacker = case.get("hidden_side").and_then(|x| x.as_str()) == Some("attacker");
        let physical = case.get("category").and_then(|x| x.as_str()) != Some("magical");
        let category = if physical {
            SkillCategory::Physical
        } else {
            SkillCategory::Magical
        };
        let (attack_stat, defense_stat) = if physical {
            (StatType::Attack, StatType::Defense)
        } else {
            (StatType::MagicAttack, StatType::MagicDefense)
        };
        let hidden_stat = if hidden_attacker { attack_stat } else { defense_stat };
        let truth_stat = if hidden_attacker { attack_truth } else { defense_truth };
        let hidden_base = if hidden_attacker { att_base } else { def_base };
        let skill = Skill::new("probe", power, category);
        let ctx = context_of(&case);
        let cultivation = Cultivation::pvp();

        // ① 面板先验区间（PVP 培养已知、IV/性格未知）。
        let prior = stat_interval(
            hidden_base,
            KnownStats {
                cultivation: CultivationSpec::known(cultivation),
                ivs: None,
                nature: None,
            },
        );
        let prior_range = prior.get(hidden_stat);
        let prior_contains = prior_range.min <= truth_stat && truth_stat <= prior_range.max;

        // ② 伤害反解有效属性区间（正式出口）。
        let effective_interval = if hidden_attacker {
            stat_interval_from_damage(observed, true, 1, STAT_SEARCH_MAX, |s| {
                calculate_damage(&attacker_pet(s), &defender_pet(defense_truth), &skill, &ctx).damage
            })
        } else {
            stat_interval_from_damage(observed, false, 1, STAT_SEARCH_MAX, |s| {
                calculate_damage(&attacker_pet(attack_truth), &defender_pet(s), &skill, &ctx).damage
            })
        };
        let narrow_effective = match effective_interval {
            None => json!({"ok": false, "error": "Unreachable"}),
            Some((lo, hi)) => match narrow_stat_interval_by_effective_range(
                &prior,
                hidden_stat,
                StatRange { min: lo, max: hi },
            ) {
                Ok(narrowed) => {
                    let r = narrowed.get(hidden_stat);
                    json!({
                        "ok": true,
                        "range": range_json(r),
                        "width": r.width(),
                        "contains_truth": r.min <= truth_stat && truth_stat <= r.max,
                    })
                }
                Err(e) => json!({"ok": false, "error": err_str(e)}),
            },
        };

        // ③ `StatCandidate` 反解候选 → hull → 收窄。
        let candidates = if hidden_attacker {
            reverse_attacker_stat_from_damage_at(
                &att_base,
                &defender_pet(defense_truth),
                &skill,
                &ctx,
                observed,
                IV_MAX_PVP,
                cultivation,
            )
        } else {
            reverse_defender_stat_from_damage_at(
                &attacker_pet(attack_truth),
                &def_base,
                &skill,
                &ctx,
                observed,
                IV_MAX_PVP,
                cultivation,
            )
        };
        let candidate_hull = stat_candidate_hull(
            &hidden_base,
            hidden_stat,
            &candidates,
            cultivation,
            RoundingMode::Normal,
        );
        let narrow_candidates = match narrow_stat_interval_by_candidates(
            &prior,
            &hidden_base,
            hidden_stat,
            &candidates,
            cultivation,
            RoundingMode::Normal,
        ) {
            Ok(narrowed) => {
                let r = narrowed.get(hidden_stat);
                json!({
                    "ok": true,
                    "range": range_json(r),
                    "width": r.width(),
                    "contains_truth": r.min <= truth_stat && truth_stat <= r.max,
                })
            }
            Err(e) => json!({"ok": false, "error": err_str(e)}),
        };

        // ④ I3 四态：已知侧点值 + 隐藏侧先验区间。
        let attack_domain = if hidden_attacker {
            SideStatDomain::Range(prior_range)
        } else {
            SideStatDomain::Point(attack_truth)
        };
        let defense_domain = if hidden_attacker {
            SideStatDomain::Point(defense_truth)
        } else {
            SideStatDomain::Range(prior_range)
        };
        let limits = DamageCheckLimits::provisional();
        let started = std::time::Instant::now();
        let first = check_damage_interval(
            &attacker_pet(attack_truth),
            &defender_pet(defense_truth),
            &skill,
            &ctx,
            &attack_domain,
            &defense_domain,
            observed,
            limits,
        );
        let elapsed_us = started.elapsed().as_micros();
        let second = check_damage_interval(
            &attacker_pet(attack_truth),
            &defender_pet(defense_truth),
            &skill,
            &ctx,
            &attack_domain,
            &defense_domain,
            observed,
            limits,
        );
        let deterministic = first == second;
        let check = match first {
            Ok(c) => json!({
                "state": c.state.as_str(),
                "observed": c.observed,
                "model_min": c.model_range.map(|r| r.min),
                "model_max": c.model_range.map(|r| r.max),
                "combinations": c.combinations,
                "joint_consistent": c.joint_consistent,
                "notes": c.notes,
                "elapsed_us": elapsed_us,
                "deterministic": deterministic,
            }),
            Err(e) => json!({"error": format!("{e:?}"), "deterministic": deterministic}),
        };

        let row = json!({
            "id": id,
            "observed": observed,
            "hidden_side": if hidden_attacker { "attacker" } else { "defender" },
            "hidden_stat": format!("{hidden_stat:?}"),
            "truth_hidden": truth_stat,
            "prior_range": range_json(prior_range),
            "prior_width": prior_range.width(),
            "prior_contains_truth": prior_contains,
            "effective_interval": effective_interval.map(|(lo, hi)| json!([lo, hi])),
            "narrow_effective": narrow_effective,
            "reverse_candidates": {
                "count": candidates.len(),
                "hull": candidate_hull.map(|(lo, hi)| json!([lo, hi])),
            },
            "narrow_candidates": narrow_candidates,
            "check": check,
            "clean": case.get("clean").and_then(|x| x.as_bool()).unwrap_or(false),
        });
        out_lines.push(row.to_string());
        n += 1;
    }
    let body = format!("{}\n", out_lines.join("\n"));
    let mut f = std::fs::File::create(&output).unwrap_or_else(|e| {
        eprintln!("写不出 {output}: {e}");
        std::process::exit(2);
    });
    if let Err(e) = f.write_all(body.as_bytes()) {
        eprintln!("写 {output} 失败: {e}");
        std::process::exit(2);
    }
    eprintln!("已写出 {output}（{n} 案）");
}
