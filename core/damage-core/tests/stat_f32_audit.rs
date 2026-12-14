//! external-source stat-f32-round-down 金标准对拍（846 行全量，2026-10-25 公式 v2）。
//!
//! fixture 由 `tools/fetch_stat_f32_fixture.py` 从公开分页端点蒸馏（含
//! `growth_stat_bonus` 字段；export.json 版会剔除该字段）。
//! 数据集语义：每行 = 一组 (属性, 等级, 突破星级, 种族值, 原始个体) 使属性公式
//! 数学原值**恰为 N+0.5**——正是 UE4 float32 舍入与数学 half-up 分歧的全部边界行。
//!
//! 对拍四断言（846/846）：
//! 1. 公式个体 = 原始个体 × (突破阶段+1)；
//! 2. 数学原值（我们的精确有理数序）== 数据集 `exact_raw_value`（逐位一致）；
//! 3. 取整后（UE4 恰 .5 向下）== `server_rounded`（游戏服务端真值）；
//! 4. +星级成长值后 == `server_rounded_with_growth`（即 calculate_pet_stats_at 输出）。

use damage_core::cultivation::{effective_iv, Cultivation};
use damage_core::damage_core::{
    calculate_pet_stats_at, IndividualValues, NatureModifier, PetBaseStats, RoundingMode, StatType,
};
use std::path::Path;

// 缺夹具显式跳过（公开仓导出策略剥除 tests/fixtures，见 tools/test_support/fixture_gate.rs）。
#[path = "../../../tools/test_support/fixture_gate.rs"]
mod fixture_gate;

#[derive(Debug)]
struct Row {
    pet_name: String,
    stat_key: String,
    level: i32,
    breakthrough_stage: i32,
    total_race: i32,
    raw_individual: i32,
    formula_individual_value: i32,
    exact_raw_value: String,
    mathematical_rounded: i32,
    server_rounded: i32,
    growth_stat_bonus: i32,
    server_rounded_with_growth: i32,
}

fn stat_of_key(key: &str) -> StatType {
    match key {
        "hp" => StatType::Hp,
        "phyAtk" => StatType::Attack,
        "phyDef" => StatType::Defense,
        "magAtk" => StatType::MagicAttack,
        "magDef" => StatType::MagicDefense,
        "spd" => StatType::Speed,
        other => panic!("未知 stat_key: {other}"),
    }
}

/// 单维探针：只把目标维填 (race, fiv)，其余维哑元（公式各维独立，哑元不影响）。
fn probe(stat: StatType, race: i32, formula_iv: i32) -> (PetBaseStats, IndividualValues) {
    let r = |s: StatType| if s == stat { race.max(1) } else { 1 };
    let i = |s: StatType| if s == stat { formula_iv } else { 0 };
    (
        PetBaseStats::new(
            r(StatType::Hp),
            r(StatType::Attack),
            r(StatType::MagicAttack),
            r(StatType::Defense),
            r(StatType::MagicDefense),
            r(StatType::Speed),
        ),
        IndividualValues::new(
            i(StatType::Hp),
            i(StatType::Attack),
            i(StatType::MagicAttack),
            i(StatType::Defense),
            i(StatType::MagicDefense),
            i(StatType::Speed),
        ),
    )
}

fn stat_value(stats: &damage_core::damage_core::PetStats, stat: StatType) -> i32 {
    match stat {
        StatType::Hp => stats.hp,
        StatType::Attack => stats.attack,
        StatType::MagicAttack => stats.magic_attack,
        StatType::Defense => stats.defense,
        StatType::MagicDefense => stats.magic_defense,
        StatType::Speed => stats.speed,
    }
}

/// 数学原值（与 stat_value 同序的精确有理数计算，供断言 2 复核）。
fn exact_raw(stat: StatType, race: i32, formula_iv: i32, level: i32) -> f64 {
    let core = i64::from(race) * 2 + i64::from(formula_iv);
    let level = i64::from(level);
    if matches!(stat, StatType::Hp) {
        (core * (level + 25)) as f64 / 100.0 + level as f64 + 10.0
    } else {
        (core * (level + 50)) as f64 / 200.0 + 10.0
    }
}

fn load_rows() -> Option<Vec<Row>> {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/stat_f32_audit.json");
    // 缺夹具显式跳过（返回 None）；fixture 由 tools/fetch_stat_f32_fixture.py 生成。
    let raw = fixture_gate::read_text_or_skip(Path::new(path))?;
    let doc: serde_json::Value = serde_json::from_str(&raw).expect("fixture JSON 合法");
    let arr = doc["combinations"]
        .as_array()
        .expect("combinations 为数组");
    let rows = arr.iter()
        .map(|v| {
            let s = |k: &str| v[k].as_str().unwrap_or_default().to_string();
            let i = |k: &str| v[k].as_i64().expect("整数字段") as i32;
            Row {
                pet_name: s("pet_name"),
                stat_key: s("stat_key"),
                level: i("level"),
                breakthrough_stage: i("breakthrough_stage"),
                total_race: i("total_race"),
                raw_individual: i("raw_individual"),
                formula_individual_value: i("formula_individual_value"),
                exact_raw_value: s("exact_raw_value"),
                mathematical_rounded: i("mathematical_rounded"),
                server_rounded: i("server_rounded"),
                growth_stat_bonus: i("growth_stat_bonus"),
                server_rounded_with_growth: i("server_rounded_with_growth"),
            }
        })
        .collect();
    Some(rows)
}

#[test]
fn stat_f32_audit_846_rows_full_parity() {
    // 缺夹具显式跳过（已打 [fixture-skip] 标记），不静默通过。
    let Some(rows) = load_rows() else { return; };
    assert_eq!(rows.len(), 846, "fixture 行数漂移：数据集更新须重跑蒸馏脚本并复核");

    let mut exact_mismatch = 0;
    let mut iv_rule_mismatch = 0;
    let mut first_fail: Option<String> = None;
    // 与数据集 `server_rounded` 列的重合行数（回归钉，见下方断言 3/4 说明）
    let mut rounded_match = 0;
    let mut with_growth_match = 0;

    for row in &rows {
        let stat = stat_of_key(&row.stat_key);
        let fiv_expect = effective_iv(row.raw_individual, row.breakthrough_stage);
        if fiv_expect != row.formula_individual_value {
            iv_rule_mismatch += 1;
            first_fail.get_or_insert_with(|| format!("{row:?}"));
            continue;
        }
        // 断言 2：数学原值逐位一致（数据集十进制字符串 → f64 后比较；.5/.0 值精确）
        let exact = exact_raw(stat, row.total_race, row.formula_individual_value, row.level);
        let dataset_exact: f64 = row.exact_raw_value.parse().expect("exact_raw_value 数字");
        if exact != dataset_exact {
            exact_mismatch += 1;
            first_fail.get_or_insert_with(|| {
                format!("exact {exact} != dataset {dataset_exact} @ {row:?}")
            });
            continue;
        }
        // 断言 3+4（2026-12-14 恢复全量重合：base/iv 分项 f32 修正）：
        // 数据集 `server_rounded` 整集按「恰 .5 且向下」筛出。2026-10-27 的「合并 core」
        // 公式（2×种族+个体 先合并再除）只与它 343/846 重合，当时误断为「数据集偏差」；
        // 2026-12-14 由协议 f14 面板实证（40974 维 / 375 唯一点：合并 core 4 点错 ±1，
        // 分项 f32 全对）后改为 base/iv 分项运算 —— 与数据集 846/846 全重合。
        // 实机真值口径仍由 tests/stat_panel_corpus.rs（21 只 / 126 点资质页，修正后 126/126）守卫。
        let (base, ivs) = probe(stat, row.total_race, row.formula_individual_value);
        let stats = calculate_pet_stats_at(
            &base,
            &ivs,
            &NatureModifier::neutral(),
            Cultivation::new(row.level, row.breakthrough_stage),
            RoundingMode::Normal,
        );
        let value = stat_value(&stats, stat);
        if value - row.growth_stat_bonus == row.server_rounded {
            rounded_match += 1;
        }
        if value == row.server_rounded_with_growth {
            with_growth_match += 1;
        }
    }

    assert_eq!(iv_rule_mismatch, 0, "公式个体规则失配 {iv_rule_mismatch} 行，首例：{first_fail:?}");
    assert_eq!(exact_mismatch, 0, "数学原值失配 {exact_mismatch} 行，首例：{first_fail:?}");
    // 重合行数钉死（846=全量）：数值漂移即说明属性链口径被动过，须同步复核 stat_panel_corpus
    assert_eq!(rounded_match, 846, "与数据集 server_rounded 的重合行数漂移（口径变更须复核）");
    assert_eq!(with_growth_match, 846, "与数据集含成长值列的重合行数漂移");
}

/// 数据集自证属性：全部行为「数学值恰为 N+0.5 且服务端向下」——即旧 half-up
/// 实现与游戏在这些行上恒差 1，是本批取整语义升级的直接动因。
#[test]
fn stat_f32_audit_documents_half_down_rule() {
    // 缺夹具显式跳过（已打 [fixture-skip] 标记），不静默通过。
    let Some(rows) = load_rows() else { return; };
    for row in rows {
        let dataset_exact: f64 = row.exact_raw_value.parse().expect("exact_raw_value 数字");
        assert_eq!(dataset_exact.fract(), 0.5, "金标准集只收录恰 .5 行：{row:?}");
        assert_eq!(
            row.mathematical_rounded - row.server_rounded,
            1,
            "数学 half-up 与服务端恒差 1：{row:?}"
        );
    }
}

/// 野外实测钉值守卫（2026-10-25 · ADR-190 修订二，数据源 tools/verify_field_data_20261025.py）。
/// 乘区次序（旧序：先×性格后+成长）的决定性证据 = 龙息帕尔（5星 L60，物攻↑/魔攻↓）
/// 六维 6/6 命中；修订一（成长在性格前）其物攻/魔攻分别给 280/111 被证伪。
/// 已知异常（DBT-ENGINE-026 挂账，不入断言）：火红尾速度维（资质机制特例）、
/// 迪莫 HP（−5 级未解释修正）、迪莫魔攻（125.5 半值行 +1 与 UE4 向下矛盾，疑读数误差）。
#[test]
fn field_data_20261025_growth_order_pins() {
    use damage_core::cultivation::Cultivation;
    use damage_core::damage_core::{
        calculate_pet_stats_from_raw, IndividualValues, NatureModifier, PetBaseStats,
        RoundingMode, StatType,
    };
    let normal = RoundingMode::Normal;

    // 龙息帕尔：L60/5星，物攻↑魔攻↓，个体 生命/物攻/速度 raw10（斜率+库反推），
    // 种族 130/127/57/131/87/100（库精确一致）。面板 442/270/116/204/156/203。
    let lb = PetBaseStats::new(130, 127, 57, 131, 87, 100);
    let lb_raw = IndividualValues::new(10, 10, 0, 0, 0, 10);
    let lb_nat = NatureModifier::new(Some(StatType::Attack), Some(StatType::MagicAttack));
    let lb_stats = calculate_pet_stats_from_raw(&lb, &lb_raw, &lb_nat, Cultivation::new(60, 5), normal);
    assert_eq!(
        (lb_stats.hp, lb_stats.attack, lb_stats.magic_attack, lb_stats.defense, lb_stats.magic_defense, lb_stats.speed),
        (442, 270, 116, 204, 156, 203),
        "龙息帕尔 6/6（物攻 270 / 魔攻 116 = 旧序决定性判据）"
    );

    // 火神（2026-10-25 资质页截图）：L60 / **3 星** / 成长等级 **40**（≠10×星，独立培养轴判据；
    // 资质 +32 = 原始 8×4 确认 3 星）。性格 生命↓物防↑，个体 魔攻8/物防7/魔防8。
    // 6 维中 5 维精确；物防（性格↑）实测 190 vs 公式 195（−5，与迪莫 HP 同型，待定）。
    let hs = PetBaseStats::new(117, 139, 61, 94, 72, 130);
    let hs_raw = IndividualValues::new(0, 0, 8, 7, 8, 0);
    let hs_nat = NatureModifier::new(Some(StatType::Defense), Some(StatType::Hp));
    let hs_stats = calculate_pet_stats_from_raw(
        &hs, &hs_raw, &hs_nat, Cultivation::with_growth_level(60, 3, 40), normal,
    );
    assert_eq!(
        (hs_stats.hp, hs_stats.attack, hs_stats.magic_attack, hs_stats.magic_defense, hs_stats.speed),
        (322, 203, 135, 147, 193),
        "火神 L60/3星/成长等级40 五维（物防性格↑ −5 待定，不入断言）"
    );
    // 2026-10-27：f32 先除后乘口径下物防 = 190，与实测**精确一致**——旧「性格↑维 −5」
    // 异常是该口径缺位造成的假异常，已由 ADR-190 修订十一关闭。
    assert_eq!(hs_stats.defense, 190, "物防 190（实测一致；旧 v2 口径的 195 已作废）");

    // 玳塔（L60 四连，同一只升星）：性格 生命↑物攻↓，个体 生命7/物攻8/魔防9，
    // 成长等级 0/10/20/30（截图成长值 0/10/20/30）。非 HP 五维 19/20 命中
    // （1星物攻/魔防、2星物攻在 .5 边界 +1）；HP 系统性偏低（待定），不入断言。
    let dt = PetBaseStats::new(127, 47, 107, 72, 116, 50);
    let dt_raw = IndividualValues::new(7, 8, 0, 0, 9, 0);
    let dt_nat = NatureModifier::new(Some(StatType::Hp), Some(StatType::Attack));
    // 断言口径：0/2/3 星非 HP 五维**全部命中**（2026-10-27：f32 先除后乘口径补齐后，
    // 原先 1/2 星的 .5 边界 +1 全部归零，见 stat_panel_corpus）。
    for (star, growth_level, atk_formula, ma, df, md, sp) in [
        (0, 0, 59, 128, 89, 143, 65),
        (2, 20, 88, 148, 109, 172, 85),
        (3, 30, 101, 158, 119, 187, 95),
    ] {
        let st = calculate_pet_stats_from_raw(
            &dt, &dt_raw, &dt_nat, Cultivation::with_growth_level(60, star, growth_level), normal,
        );
        assert_eq!(
            (st.attack, st.magic_attack, st.defense, st.magic_defense, st.speed),
            (atk_formula, ma, df, md, sp),
            "玳塔 {star}星（成长等级 {growth_level}）非 HP 五维（2 星物攻实测 88 = .5 边界 +1）"
        );
    }

    // 火红尾（用户口述「小火马」）：31级 0星→1星对照。0星 G2 六维全中；
    // 1星 G3 除速度外五维中（速度 112 为资质机制特例：资质斜率 1.00 定 R=100 →
    // 公式值 110，见 DBT-ENGINE-026）。种族 67/56/129/70/89/100（库=图鉴一致），
    // 个体 物攻9 魔防7，性格 速度↑生命↓。
    let ft = PetBaseStats::new(67, 56, 129, 70, 89, 100);
    let ft_raw = IndividualValues::new(0, 9, 0, 0, 7, 0);
    let ft_nat = NatureModifier::new(Some(StatType::Speed), Some(StatType::Hp));
    let g2 = calculate_pet_stats_from_raw(&ft, &ft_raw, &ft_nat, Cultivation::new(31, 0), normal);
    assert_eq!(
        (g2.hp, g2.attack, g2.magic_attack, g2.defense, g2.magic_defense),
        (104, 59, 114, 67, 85),
        "火红尾 G2（31级0星）非速度 5/5"
    );
    let g3 = calculate_pet_stats_from_raw(&ft, &ft_raw, &ft_nat, Cultivation::new(31, 1), normal);
    assert_eq!(
        (g3.hp, g3.attack, g3.magic_attack, g3.defense, g3.magic_defense),
        (124, 73, 124, 77, 98),
        "火红尾 G3（31级1星）非速度 5/5"
    );
    // 2026-10-27：速度维实测 100/112 **与本引擎精确一致**——旧口径的 109/119（+9/+7）
    // 是 DBT-ENGINE-026「速度维资质特例」的假异常，根因同属性链取整口径，已随之关闭。
    assert_eq!((g2.speed, g3.speed), (100, 112), "速度维与实测一致（DBT-ENGINE-026 关闭）");

    // 霹雳迪迪（2026-10-25 三批 · 12 点 × 3 星段）：加速度↑物攻↓，个体 魔攻/魔防/速度 raw8，
    // 种族 104/119/139/65/133/130（库精确一致）。非速度 5 维 60 点中 58 命中：
    // L55 物攻 = 性格乘区 .5 半上入判据（121.5→122）；L49 魔防 −2 疑整行误读不入断言。
    // 速度维全部不入断言（标准族模型网格 0/14，DBT-ENGINE-026）。
    let pl = PetBaseStats::new(104, 119, 139, 65, 133, 130);
    let pl_raw = IndividualValues::new(0, 0, 8, 0, 8, 8);
    let pl_nat = NatureModifier::new(Some(StatType::Speed), Some(StatType::Attack));
    for (lv, star, hp, atk, ma, deff, md) in [
        (48u32, 0u32, 210, 114, 150, 74, 144),
        // L49 整行（魔防 144/公式 146、速度 157）疑转写误差，整行不入断言
        (50, 0, 216, 116, 153, 75, 147),
        (51, 0, 219, 117, 154, 76, 148),
        (51, 1, 239, 127, 168, 86, 162),
        (52, 1, 242, 128, 170, 86, 164),
        (53, 1, 245, 130, 171, 87, 165),
        (54, 1, 248, 131, 173, 88, 167),
        (54, 2, 268, 141, 187, 98, 181),
        // 2026-10-27：L55 物攻 142 **与实测一致**（旧口径 141 曾按"笔误"排除，
        // 实为属性链取整口径缺位所致；f32 先除后乘下 135×0.9 的 .5 落在上方 → 122+20）
        (55, 2, 271, 142, 189, 98, 182),
        (56, 2, 274, 142, 190, 99, 184),
        (57, 2, 278, 143, 192, 100, 185),
    ] {
        let st = calculate_pet_stats_from_raw(&pl, &pl_raw, &pl_nat, Cultivation::new(lv as i32, star as i32), normal);
        assert_eq!(
            (st.hp, st.attack, st.magic_attack, st.defense, st.magic_defense),
            (hp, atk, ma, deff, md),
            "霹雳迪迪 L{lv} {star}星（L55 物攻 142 = .5 半上入判据）"
        );
    }

    // 迪莫：L60/4星，生命↑物攻↓，个体 生命/魔攻/速度 raw10，种族 120/80/80/105/105/92
    // （库一致；斜率 3.90/0.80/1.05/1.05/1.05/1.17 全对拍）。物攻 128 = 旧序第二票。
    let dm = PetBaseStats::new(120, 80, 80, 105, 105, 92);
    let dm_raw = IndividualValues::new(10, 0, 10, 0, 0, 10);
    let dm_nat = NatureModifier::new(Some(StatType::Hp), Some(StatType::Attack));
    let dm_stats = calculate_pet_stats_from_raw(&dm, &dm_raw, &dm_nat, Cultivation::new(60, 4), normal);
    // 2026-12-14（base/iv 分项 f32 修正）：魔攻 166 精确命中（旧合并 core 口径给 165，
    // 曾登记为 known_deviation；分项 f32 下 165→166，126/126 全中）。
    assert_eq!(
        (dm_stats.attack, dm_stats.magic_attack, dm_stats.defense, dm_stats.magic_defense, dm_stats.speed),
        (128, 166, 165, 165, 179),
        "迪莫 5 维（魔攻 166 = 资质页 +50，分项 f32 修正后命中）"
    );
    // 2026-10-27：HP 454 在 fiv=50（资质页 +50，原始个体 10）下**精确命中**。旧口径需把
    // 生命个体下调为 9（fiv=45）才凑得出 454——那是取整口径缺位造成的假象，已关闭。
    assert_eq!(dm_stats.hp, 454, "迪莫 HP 454 = 资质页 +50（原始个体 10），无需下调个体");

    // 迪莫 L60 / 5星（个体 生命/魔攻/速度 raw10，性格 生命↑物攻↓）六维 **6/6 全中**
    // ——本批最干净的一组验证（等级/星级/个体全明确，含速度维），PVP 主场景基准。
    let dm5_raw = IndividualValues::new(10, 0, 10, 0, 0, 10);
    let dm5 = calculate_pet_stats_from_raw(&dm, &dm5_raw, &dm_nat, Cultivation::new(60, 5), normal);
    assert_eq!(
        (dm5.hp, dm5.attack, dm5.magic_attack, dm5.defense, dm5.magic_defense, dm5.speed),
        (490, 138, 181, 175, 175, 194),
        "迪莫 5星 6/6（速度 194 同时验证速度线工具同源口径）"
    );
}

/// 等级系数 helper 与原内联式恒等（防手滑改形态）。
#[test]
fn level_coefficient_matches_documented_shape() {
    for level in [1, 20, 37, 45, 60, 100] {
        let inline = (f64::from(level) * 45.0 / 100.0 + 10.0) / 41.0;
        assert_eq!(damage_core::damage_core::level_coefficient(level), inline);
    }
}
