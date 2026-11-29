//! 表数据导出工具（ADR-064 D3 / D5）——把本 crate 的**全部协议枚举表**以稳定键序输出为 JSON 到
//! stdout，供主控生成 `lineupTables.generated.ts`（Web 渲染路径需**同步**表查询，无法 await WASM，
//! 见 ADR-064 D3）并由 `tools/check_lineup_tables_fresh.py --check` 比对防陈旧。
//!
//! 调用方式（在仓库 `core/` 目录或任意位置）：
//!
//! ```bash
//! cargo run -p loy-showdown-lineup-code --example dump_tables
//! ```
//!
//! 或将产物落盘（PowerShell / bash 均可）：
//!
//! ```bash
//! cargo run -p loy-showdown-lineup-code --example dump_tables > lineupTables.json
//! ```
//!
//! 稳定性保证：
//! - 顶层与各表均为**有序结构**（数值键升序 / 名键字典序 / 结构体字段声明序），
//!   与 serde_json 的 `preserve_order` feature 是否被其它 crate 打开无关；
//! - 输出为 `to_string_pretty`（2 空格缩进）+ 末尾换行，可逐字节 diff；
//! - **禁止手改**生成物（L1-016 / 知识库生成层同一治理），不一致须改 Rust 表后重跑。

use std::collections::BTreeMap;

use loy_showdown_lineup_code as lineup;
use serde::Serialize;

/// 性格修正（字段声明序 = 输出序，与 serde_json feature 无关）。
#[derive(Serialize)]
struct NatureModifier {
    increase: String,
    decrease: String,
}

/// 血脉表行（中文名 + 标识形态，同 id 空间两套序列化）。
#[derive(Serialize)]
struct BloodlineEntry {
    name: String,
    identifier: String,
    element: String,
}

/// 共鸣魔法表行。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct MagicEntry {
    item_id: i32,
    name: String,
}

/// 字段名小驼峰（`#[serde(rename_all = "camelCase")]` 于各字段上单独控制更直观，此处集中处理）。
fn camel(key: &str) -> String {
    let mut out = String::new();
    let mut upper_next = false;
    for ch in key.chars() {
        if ch == '_' {
            upper_next = true;
        } else if upper_next {
            out.extend(ch.to_uppercase());
            upper_next = false;
        } else {
            out.push(ch);
        }
    }
    out
}

/// 表数据顶层结构（JSON 顶层字段，小驼峰键；字段声明序 = 输出序）。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TablesDump {
    /// 结构版本（表结构变更时递增；主控生成器按此判定兼容）。
    schema_version: u32,
    /// 来源说明（单一真相源 = 本 crate）。
    source: &'static str,
    /// 性格 id → 中文名（`1..=30`）。
    nature_id_to_name: BTreeMap<i32, String>,
    /// 性格 id → `{increase, decrease}`（英文 stat key）。
    nature_id_to_modifier: BTreeMap<i32, NatureModifier>,
    /// 性格中文名 → id（反表；单一数据源派生）。
    nature_name_to_id: BTreeMap<String, i32>,
    /// 血脉 id → 中文血脉名（Kotlin `bloodIdToBloodlineName` 形态）。
    blood_id_to_bloodline_name: BTreeMap<i32, String>,
    /// 血脉 id → 标识形态（`leader` / `type:<属性>`；TS `bloodIdToBloodline` 形态）。
    blood_id_to_identifier: BTreeMap<i32, String>,
    /// 血脉 id → 属性英文枚举名（`19` = `leader`）。
    blood_id_to_element: BTreeMap<i32, String>,
    /// 血脉表行（`name` + `identifier` + `element` 三件套，便于生成器一次取全）。
    bloodline_table: Vec<(i32, BloodlineEntry)>,
    /// 非 PERCENT 属性（`posAttr`/`negAttr` 段）→ 本地属性名。
    non_percent_attr_to_stat: BTreeMap<i32, String>,
    /// PERCENT 属性（`natureData` 段 / IV 加点）→ 本地属性名。
    percent_attr_to_stat: BTreeMap<i32, String>,
    /// 本地属性名 → 非 PERCENT 属性类型。
    stat_to_non_percent_attr: BTreeMap<String, i32>,
    /// 本地属性名 → PERCENT 属性类型。
    stat_to_percent_attr: BTreeMap<String, i32>,
    /// 共鸣魔法本地枚举名 → 道具 itemId。
    magic_name_to_id: BTreeMap<String, i32>,
    /// 共鸣魔法道具 itemId → 本地枚举名。
    magic_id_to_name: BTreeMap<i32, String>,
    /// 共鸣魔法表行（表序稳定）。
    magic_table: Vec<MagicEntry>,
    /// 游戏 `unit_type` → 属性英文枚举名（随机精灵槽位）。
    game_unit_type_to_element: BTreeMap<i32, String>,
    /// 属性英文枚举名 → 游戏 `unit_type`。
    element_to_game_unit_type: BTreeMap<String, i32>,
    /// 随机精灵哨兵与段长常量。
    constants: BTreeMap<String, i64>,
}

fn main() {
    let nature_id_to_name: BTreeMap<i32, String> = lineup::nature_table()
        .iter()
        .map(|&(id, name, _, _)| (id, name.to_string()))
        .collect();
    let nature_id_to_modifier: BTreeMap<i32, NatureModifier> = lineup::nature_table()
        .iter()
        .map(|&(id, _, increase, decrease)| {
            (
                id,
                NatureModifier {
                    increase: increase.to_string(),
                    decrease: decrease.to_string(),
                },
            )
        })
        .collect();
    let nature_name_to_id: BTreeMap<String, i32> = nature_id_to_name
        .iter()
        .map(|(id, name)| (name.clone(), *id))
        .collect();

    let blood_id_to_bloodline_name: BTreeMap<i32, String> = lineup::bloodline_table()
        .iter()
        .map(|&(id, name, _)| (id, name.to_string()))
        .collect();
    let blood_id_to_element: BTreeMap<i32, String> = lineup::bloodline_table()
        .iter()
        .map(|&(id, _, element)| (id, element.to_string()))
        .collect();
    let blood_id_to_identifier: BTreeMap<i32, String> = blood_id_to_element
        .keys()
        .filter_map(|&id| lineup::blood_id_to_bloodline(id).map(|value| (id, value)))
        .collect();
    let bloodline_table: Vec<(i32, BloodlineEntry)> = lineup::bloodline_table()
        .iter()
        .map(|&(id, name, element)| {
            (
                id,
                BloodlineEntry {
                    name: name.to_string(),
                    identifier: lineup::blood_id_to_bloodline(id).unwrap_or_default(),
                    element: element.to_string(),
                },
            )
        })
        .collect();

    let non_percent_attr_to_stat: BTreeMap<i32, String> = lineup::non_percent_attr_table()
        .iter()
        .map(|&(attr, stat)| (attr, stat.to_string()))
        .collect();
    let percent_attr_to_stat: BTreeMap<i32, String> = lineup::percent_attr_table()
        .iter()
        .map(|&(attr, stat)| (attr, stat.to_string()))
        .collect();
    let stat_to_non_percent_attr: BTreeMap<String, i32> = non_percent_attr_to_stat
        .iter()
        .map(|(attr, stat)| (stat.clone(), *attr))
        .collect();
    let stat_to_percent_attr: BTreeMap<String, i32> = percent_attr_to_stat
        .iter()
        .map(|(attr, stat)| (stat.clone(), *attr))
        .collect();

    let magic_name_to_id: BTreeMap<String, i32> = lineup::magic_name_to_id()
        .iter()
        .map(|&(name, id)| (name.to_string(), id))
        .collect();
    let magic_id_to_name: BTreeMap<i32, String> = magic_name_to_id
        .iter()
        .map(|(name, id)| (*id, name.clone()))
        .collect();
    let magic_table: Vec<MagicEntry> = lineup::magic_name_to_id()
        .iter()
        .map(|&(name, item_id)| MagicEntry {
            item_id,
            name: name.to_string(),
        })
        .collect();

    let game_unit_type_to_element: BTreeMap<i32, String> = lineup::game_unit_type_table()
        .iter()
        .map(|&(unit_type, element)| (unit_type, element.to_string()))
        .collect();
    let element_to_game_unit_type: BTreeMap<String, i32> = game_unit_type_to_element
        .iter()
        .map(|(unit_type, element)| (element.clone(), *unit_type))
        .collect();

    let constants: BTreeMap<String, i64> = [
        ("randomPetBase", lineup::RANDOM_PET_BASE as i64),
        ("randomSkillGameId", lineup::RANDOM_SKILL_GAME_ID as i64),
        ("randomIvSentinel", lineup::RANDOM_IV_SENTINEL as i64),
        ("petSegmentLen", lineup::PET_SEGMENT_LEN as i64),
        ("attrSegmentLen", lineup::ATTR_SEGMENT_LEN as i64),
        ("versionLen", lineup::VERSION_LEN as i64),
        ("petNumLen", lineup::PET_NUM_LEN as i64),
        ("petNumMax", lineup::PET_NUM_MAX as i64),
        ("magicIdLen", lineup::MAGIC_ID_LEN as i64),
        ("teamTypeLen", lineup::TEAM_TYPE_LEN as i64),
    ]
    .into_iter()
    .map(|(key, value)| (camel(key), value))
    .collect();

    let dump = TablesDump {
        schema_version: 1,
        source: "core/lineup-code (ADR-064) · 协议枚举表单一真相源，禁止手改生成物",
        nature_id_to_name,
        nature_id_to_modifier,
        nature_name_to_id,
        blood_id_to_bloodline_name,
        blood_id_to_identifier,
        blood_id_to_element,
        bloodline_table,
        non_percent_attr_to_stat,
        percent_attr_to_stat,
        stat_to_non_percent_attr,
        stat_to_percent_attr,
        magic_name_to_id,
        magic_id_to_name,
        magic_table,
        game_unit_type_to_element,
        element_to_game_unit_type,
        constants,
    };

    // 顶层字段按结构体声明序输出；各 map 内部键序稳定（数值升序 / 字典序）。
    let mut json = serde_json::to_string_pretty(&dump).expect("表数据序列化不应失败");
    json.push('\n');
    print!("{json}");
}
