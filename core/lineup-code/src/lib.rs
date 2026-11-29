//! `loy-showdown-lineup-code` —— 阵容码编解码契约**单一实现**（ADR-064 D1）。
//!
//! 把此前两份独立实现（Android Kotlin `core/data/.../model/LineupCode.kt`、Web/Windows TS
//! `web-app/src/core/lineupCodeCore.ts`）**逐语义**收敛为一个纯逻辑 crate：
//! 填充式 Base64 编解码、精灵段 / 整码编解码、DJB2 哈希（i32 溢出语义）、备注解析
//! （精灵名 / 技能名 / 条目表）、协议枚举表（性格 id↔名↔±修正、血脉 id↔名、两套属性编码空间、
//! 共鸣魔法名↔id、随机槽哨兵与 `unit_type` 映射）。
//!
//! ## 分层纪律
//!
//! - **纯逻辑层**：零 IO、零平台依赖、零数据库（L1-001 / L1-002 / L2-004 可脱离平台独立单测）；
//! - **唯一真相源**：各端禁止复制协议实现（L1-016 / L1-018）；Android 经 UniFFI、Web/Windows
//!   经 WASM 运行时消费，枚举表经 `dump_tables` 生成 TS 消费（ADR-064 D2 / D3）；
//! - 展示层文案（属性中文名等）不属本 crate（ADR-064 §三），仅**协议用到的** id↔名映射在此。
//!
//! ## 严格化口径（ADR-063 D7）
//!
//! `decode_filled_base64` 对字母表外字符返回 [`LineupCodeError::IllegalCharacter`]（信息含具体
//! 字符，与两端异常文案逐字一致），不再静默返回 0；[`decode_lineup_code`] 顶层折叠为 `None`。
//!
//! ## 快速上手
//!
//! ```
//! use loy_showdown_lineup_code::{decode_lineup_code, encode_lineup_code, hash_lineup_code};
//!
//! let code = "B~Bq~~~~B~B~000000Bk~~~0000000000000000000A0000";
//! let decoded = decode_lineup_code(code).expect("合法阵容码");
//! assert_eq!(decoded.pet_num, 1);
//! assert_eq!(decoded.pets[0].base_conf_id, 42);
//! assert_eq!(encode_lineup_code(&decoded), code); // decode → encode 逐字符一致
//! assert_eq!(hash_lineup_code(code).len(), 8);
//! ```
//!
//! ✅ 符合 L1-001 / L1-002 / L1-012（契约先行）/ L1-016 / L1-018 / L2-004 / L2-015（ADR-064）。

#![forbid(unsafe_code)]

pub mod base64;
pub mod codec;
pub mod comment;
pub mod error;
pub mod model;
pub mod tables;

#[cfg(test)]
mod tests;

pub use base64::{decode_filled_base64, encode_filled_base64, is_alphabet_char, BASE64_CHARS};
pub use codec::{
    decode_lineup_code, decode_pet_info, encode_lineup_code, encode_lineup_code_with_slots,
    encode_pet_info, ATTR_SEGMENT_LEN, EMPTY_PET_SEGMENT, MAGIC_ID_LEN, PET_NUM_LEN, PET_NUM_MAX,
    PET_SEGMENT_LEN, TEAM_TYPE_LEN, VERSION_LEN,
};
pub use comment::{
    hash_lineup_code, parse_pet_comment_entries, parse_pet_names_from_comment,
    parse_skill_names_from_comment,
};
pub use error::LineupCodeError;
pub use model::{DecodedLineup, DecodedPetInfo, LineupToEncode, PetCommentEntry};
pub use tables::{
    blood_id_to_bloodline, blood_id_to_bloodline_name, blood_id_to_element, bloodline_to_blood_id,
    bloodline_table, element_to_game_unit_type, game_unit_type_table, game_unit_type_to_element,
    is_known_magic_id, is_random_pet, magic_id_by_name, magic_id_to_name, magic_name_to_id,
    nature_id_to_modifier, nature_id_to_name, nature_name_to_id, nature_table,
    non_percent_attr_table, non_percent_attr_to_stat, parse_bloodline_id, parse_nature_id,
    percent_attr_table, percent_attr_to_stat, random_pet_random_type, resolve_effective_nature_id,
    stat_to_non_percent_attr, stat_to_percent_attr, BLOOD_TABLE, GAME_UNIT_TYPE_TABLE,
    MAGIC_TABLE, NATURE_TABLE, NON_PERCENT_ATTR_TABLE, PERCENT_ATTR_TABLE, RANDOM_IV_SENTINEL,
    RANDOM_PET_BASE, RANDOM_SKILL_GAME_ID,
};
