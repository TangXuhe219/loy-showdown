//! 伤害公式三方对拍导出：**k0（游戏客户端公式）** vs **我们的引擎**，逐案输出。
//!
//! 用途：给协作方一份「输入 → 游戏公式期望 → 我方引擎实际」的逐案清单（ADR-423 D5 的
//! 数据集形态）。输入是扁平 JSONL（一行一案），输出在原行上追加 `k0` / `rust` 两段。
//!
//! 用法：
//! `cargo run -q -p battle-core --example k0_engine_dump -- <cases.jsonl> <out.jsonl>`
//!
//! 输入字段（缺省 = 0 / false / 1）：
//! `id attack defense power effectiveness stab level flat_power_bonus effective_power_percent
//!  power_percent attack_modifier_percent defense_modifier_percent hit_count extra_damage uses
//!  display_misc_multiplier attacker_independent_multiplier defender_independent_multiplier
//!  damage_multiplier_percents[]`
//!
//! 输出：
//! - `k0`：`total / per_hit / segments[] / effective_power / attack / defense`（游戏公式，**期望值**）；
//! - `rust`：`single`（单段）、`merged_total`（= single × hitCount × uses，我方现行「连击合并为
//!   一次扣血」口径）、`mappable`（该案能否无损映射进 `damage_core`；不能时 `mapping_note` 说明）。
//!
//! 纪律：本工具只读夹具与调用 `damage_core`，不改任何引擎行为；`rust` 段是**我方现状**，
//! 不是权威 —— 权威是 `k0`（游戏客户端 runtime.js L2734 的逐字移植）。

use std::path::Path;

use battle_core::game_formula::{k0_damage, K0Options};
use damage_core::damage_core::{
    calculate_damage, BattleContext, PetStats, RoundingMode, Skill, SkillCategory,
};
use serde_json::{json, Value};

fn f(v: &Value, key: &str, default: f64) -> f64 {
    v.get(key).and_then(|x| x.as_f64()).unwrap_or(default)
}

fn main() {
    let mut args = std::env::args().skip(1);
    let Some(input) = args.next() else {
        eprintln!("用法: k0_engine_dump <cases.jsonl> <out.jsonl>");
        std::process::exit(2);
    };
    let Some(output) = args.next() else {
        eprintln!("用法: k0_engine_dump <cases.jsonl> <out.jsonl>");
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
        if let Some(obj) = dump_case(&case) {
            out_lines.push(obj.to_string());
            n += 1;
        }
    }

    if let Some(parent) = Path::new(&output).parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let body = format!("{}\n", out_lines.join("\n"));
    if let Err(e) = std::fs::write(&output, body) {
        eprintln!("写不出 {output}: {e}");
        std::process::exit(1);
    }
    eprintln!("已写出 {output}（{n} 案）");
}

fn dump_case(case: &Value) -> Option<Value> {
    let attack = f(case, "attack", 1.0);
    let defense = f(case, "defense", 1.0);
    let power = f(case, "power", 0.0);
    let effectiveness = f(case, "effectiveness", 1.0);
    let stab = case.get("stab").and_then(|v| v.as_bool()).unwrap_or(false);
    let level = f(case, "level", 60.0);
    let percents: Vec<f64> = case
        .get("damage_multiplier_percents")
        .and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|x| x.as_f64()).collect())
        .unwrap_or_default();
    let options = K0Options {
        flat_power_bonus: f(case, "flat_power_bonus", 0.0),
        effective_power_percent: f(case, "effective_power_percent", 0.0),
        power_percent: f(case, "power_percent", 0.0),
        attack_modifier_percent: f(case, "attack_modifier_percent", 0.0),
        defense_modifier_percent: f(case, "defense_modifier_percent", 0.0),
        hit_count: f(case, "hit_count", 1.0),
        extra_damage: f(case, "extra_damage", 0.0),
        uses: f(case, "uses", 1.0),
        display_misc_multiplier: f(case, "display_misc_multiplier", 1.0),
        attacker_independent_multiplier: f(case, "attacker_independent_multiplier", 1.0),
        defender_independent_multiplier: f(case, "defender_independent_multiplier", 1.0),
        damage_multiplier_percents: percents.clone(),
        attacker_level: level,
    };
    let expected = k0_damage(attack, defense, power, effectiveness, stab, &options);

    // ── 映射进我方引擎（映射纪律与 tests/k0_damage_parity.rs 一致）──
    // - attack/defense 同时填物攻与魔攻（技能固定 physical，只读物攻/物防）；
    // - effectivePowerPercent/100 → power_percent_delta（**语义差异：k0 负值进伤害乘区，
    //   引擎为 (1+p) 线形作用在威力上**，故标 mappable=false，但数值仍给出供参考）；
    // - damageMultiplierPercents 合成 final_modifier（引擎一次性相乘，k0 逐步 f32 相乘，
    //   故非空时标 mappable=false）；
    // - hitCount/uses 不映射：引擎单次调用只算一段，`merged_total` 在外部相乘。
    //
    // `damage_core::calculate_damage` 前置条件是六项属性 > 0（assert）。k0 会把攻/守方
    // 属性 clamp 到 ≥1，因此 attack/defense < 1 的案**不下探引擎**（会被断死），
    // 显式记 skipped——这不是引擎 bug 的报告，只是映射前置不满足。
    let engine_skipped = if attack < 1.0 || defense < 1.0 {
        Some("攻击/防御 < 1：damage_core 要求六项属性 > 0，本工具不构造非法入参")
    } else {
        None
    };
    let mut final_modifier = f(case, "display_misc_multiplier", 1.0)
        * f(case, "attacker_independent_multiplier", 1.0)
        * f(case, "defender_independent_multiplier", 1.0);
    for p in &percents {
        final_modifier *= f64::max(0.0, 1.0 + p / 100.0);
    }
    let (single, merged_total) = if engine_skipped.is_some() {
        (None, None)
    } else {
        let attacker = PetStats::new(1000, attack as i32, attack as i32, 100, 100, 100);
        let defender = PetStats::new(1000, 100, 100, defense as i32, defense as i32, 100);
        let skill = Skill::new("k0-case", power as i32, SkillCategory::Physical);
        let context = BattleContext::new(
            level as i32,
            f(case, "flat_power_bonus", 0.0) as i32,
            f(case, "effective_power_percent", 0.0) / 100.0,
            0.0,
            if stab { 1.25 } else { 1.0 },
            effectiveness,
            1.0,
            final_modifier,
            RoundingMode::Floor,
        );
        let single = calculate_damage(&attacker, &defender, &skill, &context).damage as i64;
        let hits = options.hit_count.max(1.0).round() as i64;
        let uses = options.uses.max(1.0).round() as i64;
        (Some(single), Some(single * hits * uses))
    };

    // 「能否无损映射」= 与 `tests/k0_damage_parity.rs` 的 engineComparable 同一口径：
    // 单段 / 无附加 / 单次 / 无攻防百分比 / 无额外乘区步骤 / 威力百分比非负 /
    // 全整数 / 攻防 ≥1 / 威力+固定 ≥1 / 等级 ≥1。
    let integer_ok = [attack, defense, power, options.flat_power_bonus, level]
        .iter()
        .all(|v| v.fract() == 0.0);
    let mappable = percents.is_empty()
        && options.effective_power_percent >= 0.0
        && options.power_percent == 0.0
        && options.attack_modifier_percent == 0.0
        && options.defense_modifier_percent == 0.0
        && options.hit_count == 1.0
        && options.extra_damage == 0.0
        && options.uses == 1.0
        && integer_ok
        && attack >= 1.0
        && defense >= 1.0
        && power + options.flat_power_bonus >= 1.0
        && level >= 1.0;

    let mut notes: Vec<&str> = Vec::new();
    if !percents.is_empty() {
        notes.push("damageMultiplierPercents 由 final_modifier 一次性合成（k0 为逐步 f32 相乘）");
    }
    if options.effective_power_percent < 0.0 {
        notes.push("负 effectivePowerPercent：k0 进伤害乘区 (1+p/100)（-100 归零）；引擎作用在威力上 —— 语义不同");
    }
    if options.hit_count > 1.0 || options.uses > 1.0 {
        notes.push("k0 逐段 floor 后求和；引擎单段结果由本工具在外部乘段数（合并扣血口径）");
    }
    if power + options.flat_power_bonus < 1.0 {
        notes.push("威力 <1：k0 clamp 到 1；引擎 base_power_zone<=0 直接 0");
    }
    if let Some(reason) = engine_skipped {
        notes.push(reason);
    }

    // 输出保持**扁平**：输入字段原样 + `k0`（游戏公式期望）+ `rust`（我方现状）。
    // 消费方（verify.py / 协作方）不需要理解嵌套 case 结构。
    //
    // `k0` 优先沿用输入里已有的值（由 JS 原件直接执行生成的期望）；只有输入未带
    // `k0` 时才用本 crate 的移植算 —— 这样「期望值」的出处永不倒挂到被检验的移植上。
    let mut flat = case.clone();
    if let Some(obj) = flat.as_object_mut() {
        let k0_value = obj.get("k0").cloned().unwrap_or_else(|| {
            json!({
                "total": expected.total,
                "per_hit": expected.per_hit,
                "segments": expected.segment_damages,
                "effective_power": expected.effective_power,
                "attack": expected.attack,
                "defense": expected.defense,
                "source": "rust-port",
            })
        });
        obj.insert("k0".into(), k0_value);
        obj.insert(
            "rust".into(),
            json!({
                "single": single,
                "merged_total": merged_total,
                "mappable": mappable,
                "mapping_notes": notes,
            }),
        );
    }
    Some(flat)
}
