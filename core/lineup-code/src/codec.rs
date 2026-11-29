//! 阵容码整码 / 精灵段编解码（对齐 Kotlin `LineupCode.kt` 与 TS `lineupCodeCore.ts`，逐语义移植）。
//!
//! 协议结构（`[version:2][petNum:1][pet1:35]…[pet6:35][magicID:4][teamType:1][attr1:4]…[attr6:4]`）：
//! - 精灵段 35 字符：`[baseConfId:5][bloodId:2][nature:2][natureData:6][skill1:5]…[skill4:5]`；
//! - `natureData:6` = 3 × 2 字符（**PERCENT 属性枚举 79..=84**，`"00"` = 该位空）；
//! - 属性段 4 字符：`[posAttr:2][negAttr:2]`（**非 PERCENT 枚举 1..=6**，性格道具修正）；
//! - 空槽位精灵段 = 35 个 `0`，解码时**跳过**（不进入 [`DecodedLineup::pets`]）；
//! - 长度白名单：`expected = 3 + 35*petNum + 5 + 4*petNum`，或 3v3 变体 `expected - 117`
//!   （命中变体时按 3 只 × 105 字符解析，`petNum` 仍回报码内字符值——照抄两端）。
//!
//! # 严格化（ADR-063 D7）
//!
//! [`decode_lineup_code`] 对一切格式 / 字符级非法统一返回 `None`（「阵容码格式无效」链路）；
//! 非法字符不再静默变 0（拒绝近似值流入下游，L1-019）。
//!
//! # 与两端的边界差异（见 ADR-064 报告「语义分歧 #3」）
//!
//! 整码解码前先做**字母表预扫**（[`crate::is_alphabet_char`]）：合法字符全为 ASCII，故后续按字节
//! 切片零 panic（FFI 边界安全），且「落在不被解码的区段（空槽位属性段）里的坏字符」也不会被静默
//! 放过——该方向比 Kotlin/TS **更严格**（两端仅在实际解码到该字符时才报错）。真实游戏码只含
//! `A-Za-z0-9-_.~`，不受影响。

use crate::base64::{decode_filled_base64, encode_filled_base64};
use crate::error::LineupCodeError;
use crate::model::{DecodedLineup, DecodedPetInfo, LineupToEncode};

/// 版本号段长度（2 字符）。
pub const VERSION_LEN: usize = 2;
/// 宠物数量段长度（1 字符）。
pub const PET_NUM_LEN: usize = 1;
/// 单只精灵段长度（35 字符）。
pub const PET_SEGMENT_LEN: usize = 35;
/// 共鸣魔法段长度（4 字符）。
pub const MAGIC_ID_LEN: usize = 4;
/// 队伍类型段长度（1 字符）。
pub const TEAM_TYPE_LEN: usize = 1;
/// 单只精灵属性段长度（4 字符：posAttr 2 + negAttr 2）。
pub const ATTR_SEGMENT_LEN: usize = 4;
/// 宠物数量上限（协议长白名单 `1..=6`）。
pub const PET_NUM_MAX: i32 = 6;
/// 空槽位精灵段（35 个 `0`）。
pub const EMPTY_PET_SEGMENT: &str = "00000000000000000000000000000000000";

/// 3v3 长度变体的精灵段总长（3 × 35）。
const PET_DATA_LEN_3V3: i32 = 105;
/// 3v3 长度变体的精灵数。
const PET_NUM_3V3: i32 = 3;
/// 3v3 长度变体与 `petNum` 声明长度的差值（两端常量 `117`）。
const LEN_DELTA_3V3: i32 = 117;

/// 解码阵容码字符串。
///
/// 支持两种输入：纯阵容码；或游戏复制的完整文本（含 `#` 注释行、说明文字、空行——逐行 trim 后
/// 过滤空行与 `#` 开头行，再拼接为纯码）。
///
/// 任何格式 / 字符级非法（含 ADR-063 D7 的非法字符）统一返回 `None`。
pub fn decode_lineup_code(encoded_str: &str) -> Option<DecodedLineup> {
    decode_lineup_code_impl(encoded_str).ok().flatten()
}

/// 解码实现：`Ok(None)` = 结构非法（两端返回 null 的分支），`Err` = 字符级非法（两端抛异常的分支）。
fn decode_lineup_code_impl(encoded_str: &str) -> Result<Option<DecodedLineup>, LineupCodeError> {
    // 过滤注释行与空行（两端同款：trim 后非空且不以 '#' 开头），拼接为纯阵容码。
    let code: String = encoded_str
        .split('\n')
        .filter(|line| {
            let trimmed = line.trim();
            !trimmed.is_empty() && !trimmed.starts_with('#')
        })
        .map(|line| line.trim())
        .collect();
    if code.is_empty() {
        return Ok(None);
    }

    // 整码字母表预扫（严格化，方向 = 更严格）：非法字符不再有「落在未解码区段而静默放过」的可能，
    // 同时保证后续按字节切片零 panic（合法字符全为 ASCII）。真实游戏码只含 A-Za-z0-9-_.~ 子集。
    for ch in code.chars() {
        if !crate::base64::is_alphabet_char(ch) {
            return Err(LineupCodeError::IllegalCharacter { ch });
        }
    }

    if code.len() < VERSION_LEN + PET_NUM_LEN {
        return Ok(None);
    }
    let pet_num = decode_filled_base64(&code[VERSION_LEN..VERSION_LEN + PET_NUM_LEN])?;
    if pet_num <= 0 || pet_num > PET_NUM_MAX {
        return Ok(None);
    }

    // 长度白名单（按 i32 计算：petNum ∈ 1..=3 时 3v3 变体为负数，恒不命中——与两端 Int 语义一致）。
    let pet_data_length = PET_SEGMENT_LEN as i32 * pet_num;
    let attr_data_length = ATTR_SEGMENT_LEN as i32 * pet_num;
    let expected_length = VERSION_LEN as i32 + PET_NUM_LEN as i32 + pet_data_length
        + MAGIC_ID_LEN as i32
        + TEAM_TYPE_LEN as i32
        + attr_data_length;
    let expected_length_3v3 = expected_length - LEN_DELTA_3V3;
    let code_length = code.len() as i32;
    if code_length != expected_length && code_length != expected_length_3v3 {
        return Ok(None);
    }

    let (actual_pet_data_length, actual_pet_num) = if code_length == expected_length_3v3 {
        (PET_DATA_LEN_3V3, PET_NUM_3V3)
    } else {
        (pet_data_length, pet_num)
    };

    let mut pos = VERSION_LEN + PET_NUM_LEN;
    let pet_data_str = &code[pos..pos + actual_pet_data_length as usize];
    pos += actual_pet_data_length as usize;
    let magic_id_str = &code[pos..pos + MAGIC_ID_LEN];
    pos += MAGIC_ID_LEN;
    let team_type_str = &code[pos..pos + TEAM_TYPE_LEN];
    pos += TEAM_TYPE_LEN;
    let attr_data_str = &code[pos..];

    let magic_id = if magic_id_str == "0000" {
        None
    } else {
        Some(decode_filled_base64(magic_id_str)?)
    };
    let team_type = decode_filled_base64(team_type_str)?;
    let version = decode_filled_base64(&code[..VERSION_LEN])?;

    let mut pets: Vec<DecodedPetInfo> = Vec::new();
    for i in 0..actual_pet_num as usize {
        let pet_str = &pet_data_str[i * PET_SEGMENT_LEN..(i + 1) * PET_SEGMENT_LEN];
        if pet_str == EMPTY_PET_SEGMENT {
            continue; // 全 0 = 空槽位 → 跳过（不产生条目）
        }
        let attr_str = &attr_data_str[i * ATTR_SEGMENT_LEN..(i + 1) * ATTR_SEGMENT_LEN];
        pets.push(decode_pet_info(pet_str, attr_str)?);
    }

    Ok(Some(DecodedLineup {
        version,
        pet_num,
        pets,
        magic_id,
        team_type,
    }))
}

/// 解码单只精灵信息（35 字符精灵段 + 4 字符属性段）。
///
/// 段长不足 → [`LineupCodeError::InvalidSegmentLength`]（两端 `substring` 会越界抛异常 /
/// 产出残缺结果；本 crate 收敛为显式错误，零 panic）；多余字符按前缀取用（与两端 `substring` 一致）。
pub fn decode_pet_info(pet: &str, attr: &str) -> Result<DecodedPetInfo, LineupCodeError> {
    let pet_chars: Vec<char> = pet.chars().collect();
    if pet_chars.len() < PET_SEGMENT_LEN {
        return Err(LineupCodeError::InvalidSegmentLength {
            segment: "pet",
            expected: PET_SEGMENT_LEN,
            actual: pet_chars.len(),
        });
    }
    let attr_chars: Vec<char> = attr.chars().collect();
    if attr_chars.len() < ATTR_SEGMENT_LEN {
        return Err(LineupCodeError::InvalidSegmentLength {
            segment: "attr",
            expected: ATTR_SEGMENT_LEN,
            actual: attr_chars.len(),
        });
    }

    let base_conf_id = decode_filled_base64(&slice_chars(&pet_chars, 0, 5))?;
    let blood_id = decode_filled_base64(&slice_chars(&pet_chars, 5, 2))?;
    let nature_id = decode_filled_base64(&slice_chars(&pet_chars, 7, 2))?;
    let nature_data = slice_chars(&pet_chars, 9, 6);
    let skills_str = slice_chars(&pet_chars, 15, 20);

    // 个体值加点：natureData 段 3 × 2 字符，`"00"` = 该位空（**PERCENT 枚举 79..=84**）
    let mut iv_attributes: Vec<i32> = Vec::new();
    let nature_chars: Vec<char> = nature_data.chars().collect();
    for i in 0..3 {
        let part = slice_chars(&nature_chars, i * 2, 2);
        if part != "00" {
            iv_attributes.push(decode_filled_base64(&part)?);
        }
    }

    // 技能：4 × 5 字符，`"00000"` = 空槽位（记 0）
    let mut skill_ids: Vec<i32> = Vec::new();
    let skill_chars: Vec<char> = skills_str.chars().collect();
    for i in 0..4 {
        let part = slice_chars(&skill_chars, i * 5, 5);
        skill_ids.push(if part == "00000" {
            0
        } else {
            decode_filled_base64(&part)?
        });
    }

    let pos_attr_type = decode_filled_base64(&slice_chars(&attr_chars, 0, 2))?;
    let neg_attr_type = decode_filled_base64(&slice_chars(&attr_chars, 2, 2))?;

    Ok(DecodedPetInfo {
        base_conf_id,
        blood_id,
        nature_id,
        iv_attributes,
        skill_ids,
        pos_attr_type,
        neg_attr_type,
    })
}

/// 编码阵容信息为阵容码字符串（与 [`decode_lineup_code`] 互为逆操作）。
///
/// 空槽位语义：`pets` 短于 `pet_num` 的槽位按空槽编码（35 个 `0` + 属性段 `"0000"`）；
/// `pet_num` 钳制到 `1..=6`。
///
/// `magic_id` 为 `Some(v)` 时**原样编码**（不做表校验），保证 `decode → encode` 逐字符往返保真
/// （ADR-064 D4 核心锚）；「未知魔法不编码」的 Web 既有策略（W-P1-14）由调用点用
/// [`crate::is_known_magic_id`] 过滤——见 ADR-064 报告「语义分歧 #1」。
pub fn encode_lineup_code(lineup: &DecodedLineup) -> String {
    let slots: Vec<Option<DecodedPetInfo>> = lineup.pets.iter().cloned().map(Some).collect();
    encode_lineup_code_with_slots(&LineupToEncode {
        version: lineup.version,
        pet_num: lineup.pet_num,
        pets: slots,
        magic_id: lineup.magic_id,
        team_type: lineup.team_type,
    })
}

/// 编码阵容信息为阵容码字符串（支持**显式空槽位**，含中间槽位；TS `LineupToEncode` 对等语义）。
pub fn encode_lineup_code_with_slots(lineup: &LineupToEncode) -> String {
    let pet_num = lineup.pet_num.clamp(1, PET_NUM_MAX);
    let mut sb = String::new();
    sb.push_str(&encode_filled_base64(lineup.version, VERSION_LEN));
    sb.push_str(&encode_filled_base64(pet_num, PET_NUM_LEN));

    let mut pets: Vec<Option<DecodedPetInfo>> = vec![None; pet_num as usize];
    for i in 0..pets.len().min(lineup.pets.len()) {
        pets[i] = lineup.pets[i].clone();
    }
    for pet in &pets {
        sb.push_str(&encode_pet_info(pet.as_ref()));
    }

    match lineup.magic_id {
        None => sb.push_str("0000"),
        Some(magic_id) => sb.push_str(&encode_filled_base64(magic_id, MAGIC_ID_LEN)),
    }
    sb.push_str(&encode_filled_base64(lineup.team_type, TEAM_TYPE_LEN));

    for pet in &pets {
        match pet {
            None => sb.push_str("0000"),
            Some(pet) => {
                sb.push_str(&encode_filled_base64(pet.pos_attr_type, 2));
                sb.push_str(&encode_filled_base64(pet.neg_attr_type, 2));
            }
        }
    }
    sb
}

/// 编码单只精灵信息（35 字符）。空槽位（`None` 或 `baseConfId == 0`）返回 35 个 `'0'`。
pub fn encode_pet_info(pet: Option<&DecodedPetInfo>) -> String {
    let Some(pet) = pet else {
        return EMPTY_PET_SEGMENT.to_string();
    };
    if pet.base_conf_id == 0 {
        return EMPTY_PET_SEGMENT.to_string();
    }

    let mut sb = String::new();
    sb.push_str(&encode_filled_base64(pet.base_conf_id, 5));
    sb.push_str(&encode_filled_base64(pet.blood_id, 2));
    sb.push_str(&encode_filled_base64(pet.nature_id, 2));
    // natureData：3 × 2 字符（PERCENT 枚举；0 / 缺位 → "00"）
    for i in 0..3 {
        let attr = pet.iv_attributes.get(i).copied().unwrap_or(0);
        if attr == 0 {
            sb.push_str("00");
        } else {
            sb.push_str(&encode_filled_base64(attr, 2));
        }
    }
    // 技能：4 × 5 字符（0 / 缺位 → "00000"）
    for i in 0..4 {
        let skill_id = pet.skill_ids.get(i).copied().unwrap_or(0);
        if skill_id == 0 {
            sb.push_str("00000");
        } else {
            sb.push_str(&encode_filled_base64(skill_id, 5));
        }
    }
    sb
}

/// 按**字符（码点）**取定长子串（零 panic；不足时补空串的语义由调用方前置校验保证）。
fn slice_chars(chars: &[char], start: usize, len: usize) -> String {
    let end = start.saturating_add(len).min(chars.len());
    if start >= chars.len() {
        return String::new();
    }
    chars[start..end].iter().collect()
}
