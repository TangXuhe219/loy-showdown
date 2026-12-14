//! 实机资质页面板对拍语料（属性链 v3 真值守卫，2026-10-27 定案）。
//!
//! 语料来源：用户提供的游戏内「基础属性」资质页截图 21 只 / 126 点值
//! （fixture：`tests/fixtures/stat_panel_corpus.json`，每只带 source 溯源字段）。
//! 每张资质页同屏给出**面板 + 种族/个体资质 + 每维成长值 + 性格箭头**，是当前
//! 唯一同时已知全部输入的实机真值源（远优于第三方模型输出）。
//!
//! 定案结论（ADR-190 修订十一）：游戏属性链按 **float32 逐步运算且先除后乘**——
//!
//! ```text
//! lv        = 等级 + 25 (HP) / 等级 + 50 (非HP)
//! base_term = f32(f32(2×种族 / 100 or 200) * lv)
//! iv_term   = f32(f32(公式个体 / 100 or 200) * lv)
//! HP   : base_term + iv_term + 等级 + 10
//! 非HP : base_term + iv_term + 10
//! stat = RoundToInt(stat_raw)  →  ×性格  →  RoundToInt  →  + 成长值
//! ```
//!
//! 2026-12-14 修订（由协议 f14 面板 40974 维实证触发）：`2×种族` 与 `公式个体` **分两项各自
//! f32 除乘后再相加**（旧实现先合并 `core=2×种族+个体` 再除，在 .5 边界差 ±1）。
//! 分项后 `÷100/200` 先落 f32 的表示误差仍决定 `.5` 落点（雪灵 物防/魔防 125.5→125、
//! 速度 136.5→137）；并且原先登记的两个偏离点（迪莫4星魔攻、叮叮恶魔速度）也随之命中。
//!
//! 本测试断言 126/126（fixture `expected_hits` 同步更新），任何口径变动都会在此红灯。

use damage_core::cultivation::Cultivation;
use damage_core::damage_core::{
    calculate_pet_stats_at, IndividualValues, NatureModifier, PetBaseStats, RoundingMode, StatType,
};
use std::path::Path;

// 缺夹具显式跳过（公开仓导出策略剥除 tests/fixtures，见 tools/test_support/fixture_gate.rs）。
#[path = "../../../tools/test_support/fixture_gate.rs"]
mod fixture_gate;

const STAT_KEYS: [&str; 6] = [
    "hp",
    "attack",
    "magic_attack",
    "defense",
    "magic_defense",
    "speed",
];

fn stat_of(key: &str) -> StatType {
    match key {
        "hp" => StatType::Hp,
        "attack" => StatType::Attack,
        "magic_attack" => StatType::MagicAttack,
        "defense" => StatType::Defense,
        "magic_defense" => StatType::MagicDefense,
        "speed" => StatType::Speed,
        other => panic!("未知 stat key: {other}"),
    }
}

struct Pet {
    name: String,
    level: i32,
    stage: i32,
    growth_level: i32,
    up: Option<StatType>,
    down: Option<StatType>,
    base: [i32; 6],
    formula_iv: [i32; 6],
    panel: [i32; 6],
}

fn arr6(value: &serde_json::Value, what: &str) -> [i32; 6] {
    let arr = value.as_array().unwrap_or_else(|| panic!("{what} 必须是数组"));
    assert_eq!(arr.len(), 6, "{what} 必须是六维");
    std::array::from_fn(|i| arr[i].as_i64().expect("六维元素为整数") as i32)
}

fn opt_stat(value: &serde_json::Value) -> Option<StatType> {
    value.as_str().map(stat_of)
}

fn load() -> Option<(serde_json::Value, Vec<Pet>)> {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/stat_panel_corpus.json");
    let raw = fixture_gate::read_text_or_skip(Path::new(path))?;
    let doc: serde_json::Value = serde_json::from_str(&raw).expect("语料 JSON 合法");
    let pets = doc["pets"]
        .as_array()
        .expect("pets 为数组")
        .iter()
        .map(|p| Pet {
            name: p["name"].as_str().expect("name").to_string(),
            level: p["level"].as_i64().expect("level") as i32,
            stage: p["stage"].as_i64().expect("stage") as i32,
            growth_level: p["growth_level"].as_i64().expect("growth_level") as i32,
            up: opt_stat(&p["nature"]["up"]),
            down: opt_stat(&p["nature"]["down"]),
            base: arr6(&p["base"], "base"),
            formula_iv: arr6(&p["formula_iv"], "formula_iv"),
            panel: arr6(&p["panel"], "panel"),
        })
        .collect();
    Some((doc, pets))
}

fn collect_stats(p: &Pet) -> [i32; 6] {
    let stats = calculate_pet_stats_at(
        &PetBaseStats::new(p.base[0], p.base[1], p.base[2], p.base[3], p.base[4], p.base[5]),
        &IndividualValues::new(
            p.formula_iv[0],
            p.formula_iv[1],
            p.formula_iv[2],
            p.formula_iv[3],
            p.formula_iv[4],
            p.formula_iv[5],
        ),
        &NatureModifier::new(p.up, p.down),
        Cultivation::with_growth_level(p.level, p.stage, p.growth_level),
        RoundingMode::Normal,
    );
    [
        stats.hp,
        stats.attack,
        stats.magic_attack,
        stats.defense,
        stats.magic_defense,
        stats.speed,
    ]
}

/// 主断言：126 点全中（2026-12-14 base/iv 分项 f32 修正后）；偏离点若出现必须与
/// fixture `known_deviations` 完全一致（当前应为空）。
#[test]
fn panel_corpus_hits_all_points() {
    // 缺夹具显式跳过（已打 [fixture-skip] 标记），不静默通过。
    let Some((doc, pets)) = load() else { return; };
    assert_eq!(pets.len(), 21, "语料规模漂移：新增实机样本须同步更新 expected_total");

    let expected_hits = doc["expected_hits"].as_i64().expect("expected_hits") as usize;
    let expected_total = doc["expected_total"].as_i64().expect("expected_total") as usize;

    let mut hits = 0usize;
    let mut misses: Vec<(String, String, i32, i32)> = Vec::new();
    for pet in &pets {
        let got = collect_stats(pet);
        for (i, key) in STAT_KEYS.iter().enumerate() {
            if got[i] == pet.panel[i] {
                hits += 1;
            } else {
                misses.push((pet.name.clone(), (*key).to_string(), got[i], pet.panel[i]));
            }
        }
    }

    assert_eq!(
        pets.len() * 6,
        expected_total,
        "点值总数漂移（fixture 自述 {expected_total}）"
    );
    let mut miss_desc: Vec<String> = misses
        .iter()
        .map(|(n, s, got, want)| format!("{n}/{s}: 算 {got} 实 {want}"))
        .collect();
    miss_desc.sort();
    assert_eq!(
        hits, expected_hits,
        "命中率漂移：属性链口径被改动过，须整体复核。偏离点：{miss_desc:?}"
    );

    // 偏离点必须与 fixture 的 known_deviations 完全一致（数量 + 身份 + 数值）
    let known = doc["known_deviations"].as_array().expect("known_deviations 数组");
    assert_eq!(misses.len(), known.len(), "偏离点数量与登记不符：{miss_desc:?}");
    let mut known_desc: Vec<String> = known
        .iter()
        .map(|k| {
            format!(
                "{}/{}: 算 {} 实 {}",
                k["pet"].as_str().expect("pet"),
                k["stat"].as_str().expect("stat"),
                k["computed"].as_i64().expect("computed"),
                k["expected"].as_i64().expect("expected")
            )
        })
        .collect();
    known_desc.sort();
    assert_eq!(miss_desc, known_desc, "偏离点与登记不一致（须先改 fixture 再改断言）");
}

/// 回归守卫：f32「先除后乘」是**.5 落点的唯一判据**，换任何等价写法都会破坏语料。
///
/// 这里直接钉住四个代表性 .5 案例的 f32 中间值语义——它们分别代表
/// 「漂移到 .5 下方（向下）」「弹回精确 .5（向上）」「精确 .5（向上）」。
#[test]
fn panel_corpus_pins_f32_tie_semantics() {
    // 缺夹具显式跳过（已打 [fixture-skip] 标记），不静默通过。
    let Some((_, pets)) = load() else { return; };
    let by_name = |name: &str| {
        pets.iter()
            .find(|p| p.name == name)
            .unwrap_or_else(|| panic!("语料缺 {name}"))
    };

    // 雪灵：物防 105 与速度 115 在同等级、同 pet 下**方向相反**
    let xueling = by_name("雪灵#a");
    let s = collect_stats(xueling);
    assert_eq!(s[3], 138, "物防（125.5 漂移到下方，向下 → 125×1.1=137.5→138）");
    assert_eq!(s[4], 125, "魔防（125.5 漂移到下方，向下 → 125）");
    assert_eq!(s[5], 137, "速度（136.5 精确落在 .5 → RoundToInt 向上 → 137）");

    // 迪莫：物防 105（个体 0，向下 125）与魔攻（个体 50，向上 126→166）不同项
    // —— 2026-12-14 base/iv 分项 f32 修正后两者分别命中（旧合并 core 口径把魔攻也压到 165）。
    let dimo = by_name("迪莫4星");
    let d = collect_stats(dimo);
    assert_eq!(d[3], 165, "物防 105 个体 0：f32(210/200)=1.04999995 → 125.49999 → 125 → 成长后 165");
    assert_eq!(d[2], 166, "魔攻 个体 50 分项后 166（= 资质页实机；旧口径 165 已作废）");
}
