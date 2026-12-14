//! 反向区间盲测 · 正式出口示例（ADR-478 §6.7 / 数据卡 §7.5）。
//!
//! 输入 JSONL 每行 = 一条清洁伤害观测（由 `_loy_teardown/reverse_probe_prep.py` 从
//! 双视角盲测清洁子集导出）：
//! `observed / category / power / level / effectiveness / stab / attack / defense /
//!  att_base[6] / def_base[6] / unknown_side / 可选 damage_multiplier_percents`。
//!
//! 每条算四样（全部走 damage-core 既有正式 API，不另写公式）：
//! 1. [`stat_interval_from_damage`]：隐藏攻击 / 隐藏防御时，产生该观测伤害的**整数有效
//!    属性区间**（攻击侧单调增 / 防御侧单调减，二分求区间）；
//! 2. [`reverse_attacker_stat_from_damage_at`] / [`reverse_defender_stat_from_damage_at`]：
//!    「种族值（图鉴）+ PVP 满培养」格内的（个体档 × 性格方向）候选，并把候选映射回
//!    隐含有效属性集合（正向 `calculate_pet_stats_at`，不写公式）。
//!
//! 用法：
//! `cargo run -q -p damage-core --example damage_reverse_probe -- <in.jsonl> <out.jsonl>`

use std::io::Write;

use damage_core::cultivation::Cultivation;
use damage_core::damage_core::{
    calculate_damage, calculate_pet_stats_at, BattleContext, IndividualValues, NatureModifier,
    PetBaseStats, PetStats, RoundingMode, Skill, SkillCategory, StatType,
};
use damage_core::damage_reverse::{
    reverse_attacker_stat_from_damage_at, reverse_defender_stat_from_damage_at,
    stat_interval_from_damage,
};
use damage_core::stat_reverse::{NatureDirection, StatCandidate};
use serde_json::{json, Value};

/// PVP 5 星公式个体域上界（`effective_iv_domain(5, 60)` = [0,42,48,54,60]）。
const IV_MAX_PVP: i32 = 60;
/// 区间搜索上界（覆盖合法面板范围；超界即无解返回 None）。
const STAT_SEARCH_MAX: i32 = 4000;

/// `[hp, attack, magic_attack, defense, magic_defense, speed]` → 种族值。
fn base6(v: &Value) -> PetBaseStats {
    let a = v.as_array().cloned().unwrap_or_default();
    let g = |i: usize| a.get(i).and_then(|x| x.as_i64()).unwrap_or(1) as i32;
    PetBaseStats::new(g(0), g(1), g(2), g(3), g(4), g(5))
}

/// 攻/防探针：伤害公式只消费与技能类别对应的单维；成对填同值（对齐 k0_engine_dump 同款
/// 哑元构造，避免魔法/物理分叉）。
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

/// 候选 (iv, 性格方向) → 隐含有效属性（正向公式，复用 `calculate_pet_stats_at`）。
fn implied_stat(base: &PetBaseStats, stat: StatType, cand: &StatCandidate) -> i32 {
    let ivs = match stat {
        StatType::Hp => IndividualValues::new(cand.iv, 0, 0, 0, 0, 0),
        StatType::Attack => IndividualValues::new(0, cand.iv, 0, 0, 0, 0),
        StatType::MagicAttack => IndividualValues::new(0, 0, cand.iv, 0, 0, 0),
        StatType::Defense => IndividualValues::new(0, 0, 0, cand.iv, 0, 0),
        StatType::MagicDefense => IndividualValues::new(0, 0, 0, 0, cand.iv, 0),
        StatType::Speed => IndividualValues::new(0, 0, 0, 0, 0, cand.iv),
    };
    let nature = match cand.direction {
        NatureDirection::Up => NatureModifier::new(Some(stat), None),
        NatureDirection::Down => NatureModifier::new(None, Some(stat)),
        NatureDirection::Neutral => NatureModifier::new(None, None),
    };
    let s = calculate_pet_stats_at(base, &ivs, &nature, Cultivation::pvp(), RoundingMode::Normal);
    match stat {
        StatType::Hp => s.hp,
        StatType::Attack => s.attack,
        StatType::MagicAttack => s.magic_attack,
        StatType::Defense => s.defense,
        StatType::MagicDefense => s.magic_defense,
        StatType::Speed => s.speed,
    }
}

fn summarize_candidates(
    base: &PetBaseStats,
    stat: StatType,
    cands: &[StatCandidate],
    truth: i32,
) -> Value {
    let mut implied: Vec<i32> = cands
        .iter()
        .map(|c| implied_stat(base, stat, c))
        .collect();
    implied.sort_unstable();
    implied.dedup();
    let contains = implied.contains(&truth);
    // 格点全集（PVP 5 星有效个体域 × 3 方向）——诊断「无候选」是真值不在格内还是其它。
    let domain = damage_core::cultivation::effective_iv_domain(5, IV_MAX_PVP);
    let mut grid: Vec<i32> = Vec::new();
    for direction in [NatureDirection::Up, NatureDirection::Neutral, NatureDirection::Down] {
        for &iv in &domain {
            grid.push(implied_stat(base, stat, &StatCandidate { iv, direction }));
        }
    }
    grid.sort_unstable();
    grid.dedup();
    json!({
        "count": cands.len(),
        "implied": implied,
        "implied_min": implied.first().copied(),
        "implied_max": implied.last().copied(),
        "contains_truth": contains,
        "truth_in_grid": grid.contains(&truth),
        "grid_min": grid.first().copied(),
        "grid_max": grid.last().copied(),
    })
}

fn main() {
    let mut args = std::env::args().skip(1);
    let Some(input) = args.next() else {
        eprintln!("用法: damage_reverse_probe <cases.jsonl> <out.jsonl>");
        std::process::exit(2);
    };
    let Some(output) = args.next() else {
        eprintln!("用法: damage_reverse_probe <cases.jsonl> <out.jsonl>");
        std::process::exit(2);
    };
    let text = std::fs::read_to_string(&input).unwrap_or_else(|e| {
        eprintln!("读不到 {input}: {e}");
        std::process::exit(2);
    });
    let mut out_lines: Vec<String> = Vec::new();
    let mut n = 0usize;
    for (lineno, line) in text.lines().enumerate() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let case: Value = match serde_json::from_str(line) {
            Ok(v) => v,
            Err(e) => {
                eprintln!("第 {} 行解析失败: {e}", lineno + 1);
                continue;
            }
        };
        let Some(id) = case.get("id").and_then(|x| x.as_str()) else {
            continue;
        };
        let observed = case.get("observed").and_then(|x| x.as_i64()).unwrap_or(0) as i32;
        let power = case.get("power").and_then(|x| x.as_i64()).unwrap_or(0) as i32;
        let attack_truth = case.get("attack").and_then(|x| x.as_i64()).unwrap_or(0) as i32;
        let defense_truth = case.get("defense").and_then(|x| x.as_i64()).unwrap_or(0) as i32;
        let att_base = base6(case.get("att_base").unwrap_or(&Value::Null));
        let def_base = base6(case.get("def_base").unwrap_or(&Value::Null));
        let cat = match case.get("category").and_then(|x| x.as_str()) {
            Some("magical") => SkillCategory::Magical,
            _ => SkillCategory::Physical,
        };
        let skill = Skill::new("probe", power, cat);
        let ctx = context_of(&case);

        let attack_interval = stat_interval_from_damage(observed, true, 1, STAT_SEARCH_MAX, |s| {
            calculate_damage(&attacker_pet(s), &defender_pet(defense_truth), &skill, &ctx).damage
        });
        let defense_interval = stat_interval_from_damage(observed, false, 1, STAT_SEARCH_MAX, |s| {
            calculate_damage(&attacker_pet(attack_truth), &defender_pet(s), &skill, &ctx).damage
        });

        let (atk_stat, def_stat) = match cat {
            SkillCategory::Physical => (StatType::Attack, StatType::Defense),
            _ => (StatType::MagicAttack, StatType::MagicDefense),
        };
        let att_cands = reverse_attacker_stat_from_damage_at(
            &att_base,
            &defender_pet(defense_truth),
            &skill,
            &ctx,
            observed,
            IV_MAX_PVP,
            Cultivation::pvp(),
        );
        let def_cands = reverse_defender_stat_from_damage_at(
            &attacker_pet(attack_truth),
            &def_base,
            &skill,
            &ctx,
            observed,
            IV_MAX_PVP,
            Cultivation::pvp(),
        );

        let row = json!({
            "id": id,
            "observed": observed,
            "unknown_side": case.get("unknown_side").cloned().unwrap_or(Value::Null),
            "truth_attack": attack_truth,
            "truth_defense": defense_truth,
            "attack_interval": attack_interval.map(|(lo, hi)| json!([lo, hi])),
            "defense_interval": defense_interval.map(|(lo, hi)| json!([lo, hi])),
            "attack_candidates": summarize_candidates(&att_base, atk_stat, &att_cands, attack_truth),
            "defense_candidates": summarize_candidates(&def_base, def_stat, &def_cands, defense_truth),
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
