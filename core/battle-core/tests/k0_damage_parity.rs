//! ADR-423 D5 · 游戏公式 oracle 对拍（两层，职责不同）。
//!
//! ## 第一层：移植保真（硬断言 0 差异）
//!
//! `battle_core::game_formula::k0_damage` 是 k0-damage.js 的逐位移植。
//! `golden/k0_damage_parity.json` 由 JS 原件直接执行生成（生成器与源文件 SHA-256
//! 见夹具 meta）。本层要求**每一条**的 total / per_hit / segment_damages 完全相等；
//! 不等即移植代码有 bug，必须修移植，不许改夹具。
//!
//! ## 第二层：引擎 vs k0 分歧报告（不设通过线）
//!
//! 只在 `engine_comparable=true` 的子集上比较 `damage_core::calculate_damage`
//! 与 k0。ADR-423 D5 的定位是「定位分歧而非替换」：本层只产出分桶与数字，
//! 不因分歧而失败；但要求每条分歧都能落进**已知桶**，否则说明出现了未登记的新语义差。
//!
//! 已知桶（预期差异来源）：
//! - `effective_power_floor`：k0 在有效威力百分比为正时先 floor 威力，我方引擎保留精确值；
//! - `f32_precision_chain`：k0 全链 Math.fround（f32），我方引擎 f64 到最终 floor；
//! - `power_clamp_to_one`：k0 把 `power+flat` clamp 到 ≥1，我方引擎 ≤0 直接返回 0
//!   （该桶不在 `engine_comparable` 内，见 `k0_clamp_semantics_are_explicit`）。

use std::collections::BTreeMap;
use std::path::PathBuf;

use battle_core::game_formula::{k0_damage, K0Damage, K0Options};
use damage_core::damage_core::{
    calculate_damage, BattleContext, PetStats, RoundingMode, Skill, SkillCategory,
};
use serde::Deserialize;

// 缺夹具显式跳过（公开仓导出策略剥除 tests/golden，见 tools/test_support/fixture_gate.rs 口径）。
#[path = "../../../tools/test_support/fixture_gate.rs"]
mod fixture_gate;

#[derive(Debug, Deserialize)]
struct Fixture {
    schema: String,
    case_count: usize,
    source: Source,
    cases: Vec<Case>,
}

#[derive(Debug, Deserialize)]
struct Source {
    sha256: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Case {
    attack: f64,
    defense: f64,
    power: f64,
    effectiveness: f64,
    stab: bool,
    level: f64,
    flat_power_bonus: f64,
    effective_power_percent: f64,
    power_percent: f64,
    attack_modifier_percent: f64,
    defense_modifier_percent: f64,
    hit_count: f64,
    extra_damage: f64,
    uses: f64,
    display_misc_multiplier: f64,
    attacker_independent_multiplier: f64,
    defender_independent_multiplier: f64,
    damage_multiplier_percents: Vec<f64>,
    engine_comparable: bool,
    expected: Expected,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Expected {
    total: i64,
    per_hit: i64,
    segment_damages: Vec<i64>,
}

fn fixture_path() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("golden")
        .join("k0_damage_parity.json")
}

fn load_fixture() -> Option<Fixture> {
    let path = fixture_path();
    let text = fixture_gate::read_text_or_skip(&path)?;
    let fixture: Fixture = serde_json::from_str(&text)
        .unwrap_or_else(|e| panic!("夹具解析失败 {}: {e}", path.display()));
    Some(fixture)
}

fn options_of(case: &Case) -> K0Options {
    K0Options {
        flat_power_bonus: case.flat_power_bonus,
        effective_power_percent: case.effective_power_percent,
        power_percent: case.power_percent,
        attack_modifier_percent: case.attack_modifier_percent,
        defense_modifier_percent: case.defense_modifier_percent,
        hit_count: case.hit_count,
        extra_damage: case.extra_damage,
        uses: case.uses,
        display_misc_multiplier: case.display_misc_multiplier,
        attacker_independent_multiplier: case.attacker_independent_multiplier,
        defender_independent_multiplier: case.defender_independent_multiplier,
        damage_multiplier_percents: case.damage_multiplier_percents.clone(),
        attacker_level: case.level,
    }
}

fn port_of(case: &Case) -> K0Damage {
    k0_damage(
        case.attack,
        case.defense,
        case.power,
        case.effectiveness,
        case.stab,
        &options_of(case),
    )
}

/// 把一行夹具映射成我方引擎调用（仅 `engine_comparable` 行可用；映射纪律见夹具 mapping_note）。
fn engine_damage(case: &Case, base_power: i32, fixed_power_delta: i32, power_percent: f64) -> i64 {
    let attacker = PetStats::new(
        1000,
        case.attack as i32,
        case.attack as i32,
        100,
        100,
        100,
    );
    let defender = PetStats::new(
        1000,
        100,
        100,
        case.defense as i32,
        case.defense as i32,
        100,
    );
    let skill = Skill::new("k0-fixture", base_power, SkillCategory::Physical);
    let context = BattleContext::new(
        case.level as i32,
        fixed_power_delta,
        power_percent,
        0.0,
        if case.stab { 1.25 } else { 1.0 },
        case.effectiveness,
        1.0,
        case.display_misc_multiplier
            * case.attacker_independent_multiplier
            * case.defender_independent_multiplier,
        RoundingMode::Floor,
    );
    calculate_damage(&attacker, &defender, &skill, &context).damage as i64
}

#[test]
fn k0_port_matches_js_fixture_bit_exact() {
    // 缺夹具显式跳过（load_fixture 已打 [fixture-skip] 标记），不静默通过。
    let Some(fixture) = load_fixture() else { return; };
    assert_eq!(fixture.schema, "k0_damage_parity/v1");
    assert_eq!(
        fixture.cases.len(),
        fixture.case_count,
        "夹具 case_count 与 cases 长度不一致"
    );
    assert_eq!(
        fixture.source.sha256.len(),
        64,
        "夹具缺源文件 SHA-256，provenance 不完整"
    );

    let mut mismatches = Vec::new();
    for (index, case) in fixture.cases.iter().enumerate() {
        let got = port_of(case);
        if got.total != case.expected.total
            || got.per_hit != case.expected.per_hit
            || got.segment_damages != case.expected.segment_damages
        {
            mismatches.push(format!(
                "#{index} {:?}: port(total={}, per_hit={}, segments={:?}) != js(total={}, per_hit={}, segments={:?})",
                case,
                got.total,
                got.per_hit,
                got.segment_damages,
                case.expected.total,
                case.expected.per_hit,
                case.expected.segment_damages,
            ));
        }
    }

    assert!(
        mismatches.is_empty(),
        "移植与 JS 快照不一致 {} 条（移植有 bug，禁止改夹具）:\n{}",
        mismatches.len(),
        mismatches
            .iter()
            .take(10)
            .cloned()
            .collect::<Vec<_>>()
            .join("\n")
    );
}

/// 报告型测试：输出引擎 vs k0 的分歧数字与分桶，不设通过线（ADR-423 D5）。
///
/// 只断言「每条分歧都能归因到已知桶」——出现未登记桶即新增语义差，必须更新本测试的
/// 分桶与文档后再继续，禁止默默放行。
#[test]
fn engine_vs_k0_divergence_report() {
    // 缺夹具显式跳过（load_fixture 已打 [fixture-skip] 标记），不静默通过。
    let Some(fixture) = load_fixture() else { return; };

    let mut comparable = 0usize;
    let mut exact = 0usize;
    let mut bucket_counts: BTreeMap<&'static str, usize> = BTreeMap::new();
    let mut examples: Vec<String> = Vec::new();
    let mut unexplained: Vec<String> = Vec::new();

    for case in fixture.cases.iter().filter(|case| case.engine_comparable) {
        comparable += 1;
        let k0 = case.expected.total;
        let engine = engine_damage(
            case,
            case.power as i32,
            case.flat_power_bonus as i32,
            case.effective_power_percent / 100.0,
        );

        if engine == k0 {
            exact += 1;
            continue;
        }

        // 归因假设 1：k0 先 floor 有效威力，我方引擎保留精确值。
        let port = port_of(case);
        let floored_power = port.effective_power as i32;
        let engine_with_floored_power = engine_damage(case, floored_power, 0, 0.0);
        let delta = (engine - k0).abs();
        let bucket = if case.effective_power_percent > 0.0 && engine_with_floored_power == k0 {
            "effective_power_floor"
        } else if delta <= 2 {
            // 无威力百分比、或 floor 假设不成立时，残差只可能来自 f32 精度链 / 运算顺序；
            // 用 |Δ|≤2 兜住「逐位差 → floor 边界翻转 1 点」的量级，超过即视为未登记语义差。
            "f32_precision_chain"
        } else {
            "other"
        };

        *bucket_counts.entry(bucket).or_insert(0) += 1;
        if bucket == "other" {
            unexplained.push(format!(
                "attack={} defense={} power={} flat={} effPct={} stab={} type={} level={} → engine={} k0={}",
                case.attack,
                case.defense,
                case.power,
                case.flat_power_bonus,
                case.effective_power_percent,
                case.stab,
                case.effectiveness,
                case.level,
                engine,
                k0
            ));
        }
        if examples.len() < 12 {
            examples.push(format!(
                "{bucket}: attack={} defense={} power={} flat={} effPct={} stab={} type={} level={} → engine={} k0={} (Δ={})",
                case.attack,
                case.defense,
                case.power,
                case.flat_power_bonus,
                case.effective_power_percent,
                case.stab,
                case.effectiveness,
                case.level,
                engine,
                k0,
                engine - k0
            ));
        }
    }

    let diffs = comparable - exact;
    let rate = if comparable == 0 {
        0.0
    } else {
        diffs as f64 / comparable as f64 * 100.0
    };

    println!("── ADR-423 D5 公式对账（engine_comparable 子集）──");
    println!(
        "comparable={comparable} exact={exact} diff={diffs} ({rate:.2}%)"
    );
    println!("buckets={bucket_counts:?}");
    for line in &examples {
        println!("  {line}");
    }

    assert!(comparable > 0, "engine_comparable 子集为空，夹具失效");
    assert!(
        unexplained.is_empty(),
        "出现未登记分歧桶 {} 条（先归因再放行）:\n{}",
        unexplained.len(),
        unexplained
            .iter()
            .take(10)
            .cloned()
            .collect::<Vec<_>>()
            .join("\n")
    );
}

/// 显式钉住两条「不映射」的语义差，防止日后有人误以为 oracle 与引擎可互换：
/// - k0 把 `power+flat` clamp 到 ≥1；我方引擎 ≤0 直接 0；
/// - k0 正威力百分比先 floor；我方引擎保留精确值。
///
/// 只做文档性断言，不参与 engine_comparable 统计。
#[test]
fn k0_clamp_semantics_are_explicit() {
    let case = Case {
        attack: 300.0,
        defense: 250.0,
        power: 20.0,
        effectiveness: 1.0,
        stab: false,
        level: 60.0,
        flat_power_bonus: -50.0,
        effective_power_percent: 0.0,
        power_percent: 0.0,
        attack_modifier_percent: 0.0,
        defense_modifier_percent: 0.0,
        hit_count: 1.0,
        extra_damage: 0.0,
        uses: 1.0,
        display_misc_multiplier: 1.0,
        attacker_independent_multiplier: 1.0,
        defender_independent_multiplier: 1.0,
        damage_multiplier_percents: Vec::new(),
        engine_comparable: false,
        expected: Expected {
            total: 0,
            per_hit: 0,
            segment_damages: Vec::new(),
        },
    };

    // k0：z = max(1, 20-50) = 1 → 仍能打出伤害。
    let k0 = port_of(&case);
    assert!(k0.total > 0, "k0 应把 power+flat clamp 到 1，实际 {}", k0.total);
    // 引擎：power+flat = -30 ≤ 0 → 0。
    let engine = engine_damage(&case, 20, -50, 0.0);
    assert_eq!(engine, 0, "我方引擎在威力 ≤0 时应返回 0");
    assert_ne!(engine, k0.total, "两条语义差必须保持可观测（否则夹具/映射已漂移）");
}
