//! 阵容码 DTO（跨 FFI / WASM 契约，ADR-064 D1；字段类型与两端一致）。
//!
//! 字段名对齐两端（TS `DecodedPetInfo` / `DecodedLineup` / `LineupToEncode`，Kotlin 同名 data class）；
//! serde 采用小驼峰键（`baseConfId` / `magicId` / …）以与 Web 端同形，并统一 `default`
//! 便于后续**增量字段**（L1-012：新增字段可选/带默认值，防老客户端破坏）。

use serde::{Deserialize, Serialize};

/// 解码后的单只精灵信息（Kotlin `DecodedPetInfo` / TS `DecodedPetInfo`）。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DecodedPetInfo {
    /// 游戏精灵基础配置 ID（对应本地 `pokedex_no`；随机精灵为 `10000 + unit_type` 哨兵）。
    pub base_conf_id: i32,
    /// 游戏血脉 ID。
    pub blood_id: i32,
    /// 游戏性格 ID。
    pub nature_id: i32,
    /// 个体值加点的属性类型列表（最多 3 个；**PERCENT 枚举 79..=84**；空 = 无加点）。
    pub iv_attributes: Vec<i32>,
    /// 技能 ID 列表（4 个，`0` = 空槽位；随机精灵为 4 个 [`crate::RANDOM_SKILL_GAME_ID`] 哨兵）。
    pub skill_ids: Vec<i32>,
    /// 性格正面属性类型（非 PERCENT，1..=6；0 = 未修正）。
    pub pos_attr_type: i32,
    /// 性格负面属性类型（非 PERCENT，1..=6；0 = 未修正）。
    pub neg_attr_type: i32,
}

impl DecodedPetInfo {
    /// 是否随机精灵位（`baseConfId ∈ [10000, 10100)`；Kotlin `isRandom` / TS `isRandomPet`）。
    pub fn is_random(&self) -> bool {
        crate::is_random_pet(self.base_conf_id)
    }

    /// 随机精灵指定属性（英文枚举名，如 `"grass"`；占位 `unit_type` 兜底 `None`）。
    pub fn random_type(&self) -> Option<String> {
        crate::random_pet_random_type(self.base_conf_id)
    }
}

/// 解码后的阵容信息（Kotlin `DecodedLineup` / TS `DecodedLineup`）。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DecodedLineup {
    /// 阵容码版本号。
    pub version: i32,
    /// 码内宠物数量（含空槽位；3v3 长度变体下仍为码内 petNum 字符值，见 [`crate::decode_lineup_code`]）。
    pub pet_num: i32,
    /// 解码后的宠物列表（**已跳过空槽位**，故长度可能小于 [`Self::pet_num`]）。
    pub pets: Vec<DecodedPetInfo>,
    /// 共鸣魔法道具 ID（`None` = 不携带；码内 `"0000"` 段）。
    pub magic_id: Option<i32>,
    /// 队伍类型。
    pub team_type: i32,
}

/// 编码输入（TS `LineupToEncode` 的对等物）：允许**显式空槽位**（含中间槽位）。
///
/// [`crate::encode_lineup_code`] 接收紧凑的 [`DecodedLineup`]（空槽位只能落在尾部）；
/// 需要表达「中间空槽」（如 Web 导出侧的 `Array<DecodedPetInfo | null>`）时用本类型 +
/// [`crate::encode_lineup_code_with_slots`]。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LineupToEncode {
    /// 阵容码版本号。
    pub version: i32,
    /// 待编码槽位数（编码时钳制到 `1..=6`）。
    pub pet_num: i32,
    /// 各槽位宠物（`None` = 空槽 → 精灵段 35 个 `0`、属性段 `"0000"`）。
    pub pets: Vec<Option<DecodedPetInfo>>,
    /// 共鸣魔法道具 ID（`None` → `"0000"`）。
    pub magic_id: Option<i32>,
    /// 队伍类型（`None` 语义由调用方以 0 表达；本字段为 `i32`，与 Kotlin 一致）。
    pub team_type: i32,
}

/// 阵容码备注行解析条目（精灵名 + 备注技能名列表）。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PetCommentEntry {
    /// 精灵名（备注行 `# 精灵名：…` 的精灵名，已 trim）。
    pub pet_name: String,
    /// 备注中 `{…}` 内的技能名列表（按 `、` / `,` 切分并 trim，空项剔除）。
    pub skill_names: Vec<String>,
}
