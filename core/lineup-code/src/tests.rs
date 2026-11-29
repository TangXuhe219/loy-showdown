//! 金标测试（ADR-064 D4：Rust 侧为**唯一验证仲裁者**）。
//!
//! 向量来源：
//! - 真实用户阵容码 `USER_CODE`：与 Web `tests/lineup-code-import-regression.test.ts`、
//!   Android `LineupCodeTest.kt` 同源 fixture（跨端一致性锚）；
//! - 哈希向量：Web `tests/lineup-code-repair.test.ts` 的 5 个已知值 + 长串溢出向量（自算，见用例注释）；
//! - 构造码：Android `LineupCodeTest.kt` 的编解码往返用例语义。

use crate::*;

// ──────────────────────────────────────────────
// 公共 fixture
// ──────────────────────────────────────────────

/// 用户提供的真实阵容码（6v6，无备注文本）。
///
/// 与 Web `lineup-code-import-regression.test.ts::USER_CODE`、Android `LineupCodeTest.kt::userCode`
/// **逐字符一致**。解码结果（独立 Python 参考实现核对）：version=1、petNum=6、magicId=104002、
/// teamType=5，六只 baseConfId = 3141/3013/3179/3400/3753/3527
/// （与 `docs/基准与溯源注册表_v1.md` L196「真实码解码 3141/3013/3179/3400/3753/3527 全部对上 pak
/// 同名条目」一致）。
const USER_CODE: &str = "B~GxF~~~D~c~BSBPBTayIs~bMzQ~bMwS~bMza~vF~~~N~c~BSBPBTbRq-~bRpG~bMzQ~bMv-~xr~~~J~B~BQBPBUayBM~bY-y~bMwm~bZCE~1I~~~N~Z~BQBPBUbMxE~bMwS~ayJK~bRrm~6p~~~D~a~BSBPBTbMxE~ayJy~bRq0~ayJK~3H~~~R~L~BPBRBUa5PO~a-Ge~bDBy~a5QU~ZZC~FA~A~A~A~A~D~A~D~A~A~A~A~";

/// 构造码（1 只精灵，对齐 Android `LineupCodeTest.kt::decode 6v6 lineup code` 用例构造语义）。
///
/// 注意其属性段是 Android 测试**手工拼接**的 `"0000"`（空槽位形态）；该段解码为
/// `pos = neg = 3380`（=`'0'` 在字母表内为 index 52 → `"00"` → 52*64+52）——这正是
/// `RANDOM_IV_SENTINEL = 3380` 的来源；`encode_filled_base64(3380, 2)` 回得 `"00"`，
/// 故本形态 `decode → encode` 仍逐字符一致。
const CONSTRUCTED_1V1: &str = "B~Bq~~~~B~B~000000Bk~~~0000000000000000000A0000";

/// 同内容但属性段为**编码器规范形态** `"A~A~"`（pos/neg 各 0；游戏真实码同形，见 `USER_CODE` 尾段）。
const CONSTRUCTED_1V1_ZERO_ATTR: &str = "B~Bq~~~~B~B~000000Bk~~~0000000000000000000AA~A~";

/// 构造码（2 只精灵，对齐 Android `LineupCodeTest.kt::encode and decode lineup code roundtrip`）。
const CONSTRUCTED_2V2: &str =
    "B~Cq~~~~D~F~000000Bk~~~DI~~~0000000000H~~~~B~K~BP0000Es~~~GQ~~~H0~~~000000000AA~A~B~C~";

/// 3v3 长度变体码（petNum 字符 = 6，总长 125 = 242 - 117；照抄两端「命中变体 → 按 3 只解析」语义）。
const CONSTRUCTED_3V3: &str = "B~Gq~~~~B~B~000000Bk~~~000000000000000q~~~~D~F~00BP00Bk~~~DI~~~0000000000H~~~~B~K~000000Es~~~GQ~~~H0~~~000000000A000000000000";

/// 长串哈希向量样例（68 字符，够长以致中间步远超 i32：33 倍增长两步即溢出）。
const LONG_HASH_SAMPLE: &str =
    "B~G6X~~~Q~C~A~C~A~C~A~C~A~C~A~C~A~C~A~C~A~C~A~C~A~C~A~C~A~C~A~C~A~C~";

// ──────────────────────────────────────────────
// 1. 真实码：逐字符往返 + 字段不变量
// ──────────────────────────────────────────────

#[test]
fn golden_user_code_roundtrip_char_identical() {
    let decoded = decode_lineup_code(USER_CODE).expect("真实阵容码应可解码");
    assert_eq!(decoded.pet_num, 6);
    assert_eq!(decoded.pets.len(), 6);
    assert_eq!(decoded.magic_id, Some(104002)); // 愿力强化
    let re_encoded = encode_lineup_code(&decoded);
    assert_eq!(re_encoded.len(), USER_CODE.len());
    assert_eq!(
        re_encoded, USER_CODE,
        "decode → encode 必须与原码逐字符一致（跨端一致性锚，ADR-064 D4）"
    );
}

#[test]
fn golden_user_code_field_values() {
    let decoded = decode_lineup_code(USER_CODE).unwrap();
    assert_eq!(decoded.version, 1);
    assert_eq!(decoded.team_type, 5);
    assert_eq!(
        decoded.pets.iter().map(|p| p.base_conf_id).collect::<Vec<_>>(),
        vec![3141, 3013, 3179, 3400, 3753, 3527]
    );
    // 随机精灵判定（该码全部为普通精灵）
    assert!(decoded.pets.iter().all(|p| !p.is_random()));
    // 空槽位跳过语义：本码 6 槽全满，pets 长度 == petNum
    assert_eq!(decoded.pets.len(), decoded.pet_num as usize);
}

#[test]
fn golden_user_code_iv_attributes_in_percent_space() {
    let decoded = decode_lineup_code(USER_CODE).unwrap();
    for pet in &decoded.pets {
        assert!(
            !pet.iv_attributes.is_empty(),
            "该码每只精灵都携带 IV 加点（base={}）",
            pet.base_conf_id
        );
        for attr in &pet.iv_attributes {
            assert!(
                (79..=84).contains(attr),
                "ivAttribute {attr} 应为 PERCENT 枚举（79-84）——旧实现用 1-6 表解码全 miss"
            );
            assert!(percent_attr_to_stat(*attr).is_some());
        }
    }
    // 精灵 1（花衣蝶）：物防 82 / 生命 79 / 魔防 83
    assert_eq!(
        decoded.pets[0]
            .iv_attributes
            .iter()
            .map(|a| percent_attr_to_stat(*a))
            .collect::<Vec<_>>(),
        vec![Some("defense"), Some("hp"), Some("magicDefense")]
    );
    // 技能槽：4 个且无空槽（该码每只精灵 4 技能）
    for pet in &decoded.pets {
        assert_eq!(pet.skill_ids.len(), 4);
        assert!(pet.skill_ids.iter().all(|id| *id != 0));
    }
}

#[test]
fn golden_user_code_nature_modifier_segments() {
    let decoded = decode_lineup_code(USER_CODE).unwrap();
    // 精灵 3（恶魔红钻）：原始大胆（物攻+物防-）+ negAttr=3（魔攻-）→ 实际固执(2)
    assert_eq!(
        (
            decoded.pets[2].nature_id,
            decoded.pets[2].pos_attr_type,
            decoded.pets[2].neg_attr_type
        ),
        (1, 0, 3)
    );
    assert_eq!(resolve_effective_nature_id(1, 0, 3), Some(2));
    // 精灵 4（陨星虫）：原始热情（速度+生命-）+ negAttr=3（魔攻-）→ 实际开朗(23)
    assert_eq!(
        (
            decoded.pets[3].nature_id,
            decoded.pets[3].pos_attr_type,
            decoded.pets[3].neg_attr_type
        ),
        (25, 0, 3)
    );
    assert_eq!(resolve_effective_nature_id(25, 0, 3), Some(23));
    // 精灵 1：平和（hp+ 魔攻-），无道具修正
    assert_eq!(
        (
            decoded.pets[0].nature_id,
            decoded.pets[0].pos_attr_type,
            decoded.pets[0].neg_attr_type
        ),
        (28, 0, 0)
    );
    assert_eq!(resolve_effective_nature_id(28, 0, 0), Some(28));
}

// ──────────────────────────────────────────────
// 2. 构造码（对齐 Android LineupCodeTest 构造语义）
// ──────────────────────────────────────────────

#[test]
fn constructed_single_pet_code_exact_literal() {
    let expected = [
        encode_filled_base64(1, VERSION_LEN),
        encode_filled_base64(1, PET_NUM_LEN),
        encode_filled_base64(42, 5),
        encode_filled_base64(1, 2),
        encode_filled_base64(1, 2),
        "000000".to_string(),
        encode_filled_base64(100, 5),
        "000000000000000".to_string(),
        "0000".to_string(),
        encode_filled_base64(0, TEAM_TYPE_LEN),
        "0000".to_string(),
    ]
    .concat();
    assert_eq!(expected, CONSTRUCTED_1V1);
    assert_eq!(expected.len(), 47);

    let decoded = decode_lineup_code(CONSTRUCTED_1V1).expect("构造码应可解码");
    assert_eq!(decoded.version, 1);
    assert_eq!(decoded.pet_num, 1);
    assert_eq!(decoded.magic_id, None);
    assert_eq!(decoded.pets.len(), 1);
    let pet = &decoded.pets[0];
    assert_eq!(pet.base_conf_id, 42);
    assert_eq!(pet.blood_id, 1);
    assert_eq!(pet.nature_id, 1);
    assert_eq!(pet.skill_ids, vec![100, 0, 0, 0]);
    assert!(pet.iv_attributes.is_empty());
    // 属性段 `"0000"`：`'0'` 在字母表内 = index 52 → `decode("00") = 52*64+52 = 3380`
    // （= RANDOM_IV_SENTINEL 的来源；两端同款行为，见常量注释）
    assert_eq!(
        (pet.pos_attr_type, pet.neg_attr_type),
        (RANDOM_IV_SENTINEL, RANDOM_IV_SENTINEL)
    );
    // `encode(3380, 2) == "00"` → 该形态仍逐字符往返一致
    assert_eq!(encode_lineup_code(&decoded), CONSTRUCTED_1V1);
}

#[test]
fn constructed_single_pet_code_with_zero_attr_segment() {
    // 编码器规范形态：pos/neg 各 0 → `"A~A~"`（游戏真实码同形）
    let decoded = decode_lineup_code(CONSTRUCTED_1V1_ZERO_ATTR).expect("规范形态构造码应可解码");
    assert_eq!(decoded.pets[0].base_conf_id, 42);
    assert_eq!(decoded.pets[0].skill_ids, vec![100, 0, 0, 0]);
    assert_eq!(
        (decoded.pets[0].pos_attr_type, decoded.pets[0].neg_attr_type),
        (0, 0)
    );
    assert_eq!(encode_lineup_code(&decoded), CONSTRUCTED_1V1_ZERO_ATTR);
}

#[test]
fn constructed_two_pet_roundtrip() {
    let original = DecodedLineup {
        version: 1,
        pet_num: 2,
        pets: vec![
            DecodedPetInfo {
                base_conf_id: 42,
                blood_id: 3,
                nature_id: 5,
                iv_attributes: vec![],
                skill_ids: vec![100, 200, 0, 0],
                pos_attr_type: 0,
                neg_attr_type: 0,
            },
            DecodedPetInfo {
                base_conf_id: 7,
                blood_id: 1,
                nature_id: 10,
                iv_attributes: vec![79],
                skill_ids: vec![300, 400, 500, 0],
                pos_attr_type: 1,
                neg_attr_type: 2,
            },
        ],
        magic_id: None,
        team_type: 0,
    };

    let encoded = encode_lineup_code(&original);
    assert_eq!(encoded, CONSTRUCTED_2V2);
    assert_eq!(encoded.len(), 86);

    let decoded = decode_lineup_code(&encoded).expect("往返码应可解码");
    assert_eq!(decoded.version, original.version);
    assert_eq!(decoded.pet_num, original.pet_num);
    assert_eq!(decoded.pets.len(), 2);
    assert_eq!(decoded.pets[0].base_conf_id, 42);
    assert_eq!(decoded.pets[0].blood_id, 3);
    assert_eq!(decoded.pets[0].nature_id, 5);
    assert_eq!(decoded.pets[0].skill_ids, vec![100, 200, 0, 0]);
    assert!(decoded.pets[0].iv_attributes.is_empty());
    assert_eq!(decoded.pets[1].base_conf_id, 7);
    assert_eq!(decoded.pets[1].skill_ids, vec![300, 400, 500, 0]);
    assert_eq!(decoded.pets[1].iv_attributes, vec![79]);
    assert_eq!(
        (decoded.pets[1].pos_attr_type, decoded.pets[1].neg_attr_type),
        (1, 2)
    );
    assert_eq!(encode_lineup_code(&decoded), CONSTRUCTED_2V2);
}

#[test]
fn constructed_empty_slot_is_35_zeros_and_skipped_on_decode() {
    let lineup = DecodedLineup {
        version: 1,
        pet_num: 2,
        pets: vec![DecodedPetInfo {
            base_conf_id: 42,
            blood_id: 3,
            nature_id: 5,
            iv_attributes: vec![],
            skill_ids: vec![100, 0, 0, 0],
            pos_attr_type: 0,
            neg_attr_type: 0,
        }],
        magic_id: None,
        team_type: 0,
    };
    let encoded = encode_lineup_code(&lineup);
    assert_eq!(encoded.len(), 3 + 70 + 4 + 1 + 8);
    // 第 2 槽位于 2+1+35 起 → 35 个 '0'
    assert_eq!(
        &encoded[3 + PET_SEGMENT_LEN..3 + 2 * PET_SEGMENT_LEN],
        EMPTY_PET_SEGMENT
    );
    // 第 2 槽属性段（尾 4 字符）为 "0000"
    assert_eq!(&encoded[encoded.len() - 4..], "0000");

    let decoded = decode_lineup_code(&encoded).expect("含空槽的码应可解码");
    assert_eq!(decoded.pets.len(), 1, "空槽位应被跳过");
    assert!(decoded.pets.iter().all(|p| p.base_conf_id != 0));
    assert_eq!(decoded.pets[0].base_conf_id, 42);
}

#[test]
fn constructed_interior_empty_slot_via_slots_api() {
    // TS `LineupToEncode` 对等语义：中间空槽必须保位（紧凑 Vec 表达不了）
    let pet_a = DecodedPetInfo {
        base_conf_id: 42,
        blood_id: 1,
        nature_id: 1,
        iv_attributes: vec![],
        skill_ids: vec![100, 0, 0, 0],
        pos_attr_type: 0,
        neg_attr_type: 0,
    };
    let pet_c = DecodedPetInfo {
        base_conf_id: 7,
        blood_id: 1,
        nature_id: 10,
        iv_attributes: vec![],
        skill_ids: vec![300, 0, 0, 0],
        pos_attr_type: 0,
        neg_attr_type: 0,
    };
    let lineup = LineupToEncode {
        version: 1,
        pet_num: 3,
        pets: vec![Some(pet_a), None, Some(pet_c.clone())],
        magic_id: None,
        team_type: 0,
    };
    let code = encode_lineup_code_with_slots(&lineup);
    assert_eq!(code.len(), 3 + 3 * PET_SEGMENT_LEN + 4 + 1 + 12);
    assert_eq!(
        &code[3 + PET_SEGMENT_LEN..3 + 2 * PET_SEGMENT_LEN],
        EMPTY_PET_SEGMENT,
        "中间空槽应编码为 35 个 '0'"
    );
    assert_eq!(
        &code[3 + 2 * PET_SEGMENT_LEN..3 + 3 * PET_SEGMENT_LEN],
        encode_pet_info(Some(&pet_c)).as_str()
    );
    // 空槽属性段为 "0000"
    assert_eq!(&code[code.len() - 8..code.len() - 4], "0000");

    let decoded = decode_lineup_code(&code).expect("含中间空槽的码应可解码");
    assert_eq!(decoded.pet_num, 3);
    assert_eq!(decoded.pets.len(), 2, "空槽跳过，其余按序保留");
    assert_eq!(decoded.pets[0].base_conf_id, 42);
    assert_eq!(decoded.pets[1].base_conf_id, 7);
}

#[test]
fn encode_pet_info_none_or_zero_base_conf_id_is_35_zeros() {
    assert_eq!(encode_pet_info(None), EMPTY_PET_SEGMENT);
    assert_eq!(encode_pet_info(None).len(), PET_SEGMENT_LEN);
    assert_eq!(
        encode_pet_info(Some(&DecodedPetInfo::default())),
        EMPTY_PET_SEGMENT
    );
    assert_eq!(EMPTY_PET_SEGMENT.len(), PET_SEGMENT_LEN);
    assert!(EMPTY_PET_SEGMENT.chars().all(|c| c == '0'));
}

#[test]
fn base64_roundtrip_vectors() {
    // 对齐 Android LineupCodeTest：0/1/42/999/123456/123456789 × 若干位宽
    for (num, bits) in [
        (0, 1),
        (0, 2),
        (0, 5),
        (1, 1),
        (1, 2),
        (1, 5),
        (42, 2),
        (42, 5),
        (999, 3),
        (999, 5),
        (123456, 5),
        (123456789, 5),
    ] {
        let encoded = encode_filled_base64(num, bits);
        assert_eq!(encoded.len(), bits, "编码长度应为 {bits}: num={num}");
        assert_eq!(
            decode_filled_base64(&encoded).unwrap(),
            num,
            "往返应一致: num={num} bits={bits}"
        );
    }
}

#[test]
fn base64_special_chars_and_negative_clamp() {
    // `-`/`_` 是 `+`/`/` 的替换字符
    assert_eq!(decode_filled_base64("A~").unwrap(), 0);
    assert_eq!(decode_filled_base64("B~").unwrap(), 1);
    assert_eq!(decode_filled_base64("_~").unwrap(), 63); // '/' → '_'
    assert_eq!(decode_filled_base64("~~").unwrap(), 0); // 纯填充 = 空段
    assert_eq!(encode_filled_base64(63, 2), "_~");
    assert_eq!(encode_filled_base64(0, 5), "A~~~~");
    // 负数口径 = TS 钳 0（≠ Kotlin 的全 `~`；两者解码均为 0，见 base64 模块文档「语义分歧 #2」）
    assert_eq!(encode_filled_base64(-5, 2), "A~");
    assert_eq!(decode_filled_base64(&encode_filled_base64(-5, 2)).unwrap(), 0);
    // 超长输入：i32 wrapping（Kotlin Int 环绕）——不 panic、结果确定
    assert_eq!(decode_filled_base64("AAAAAAAA").unwrap(), 0);
    // 字母表判定（整码预扫用）
    assert!(is_alphabet_char('A'));
    assert!(is_alphabet_char('~'));
    assert!(!is_alphabet_char('?'));
    assert!(!is_alphabet_char('固'));
    assert!(!is_alphabet_char('ł'));
}

// ──────────────────────────────────────────────
// 3. 哈希向量（DJB2 / i32 溢出）
// ──────────────────────────────────────────────

#[test]
fn hash_known_vectors_match_python_reference() {
    // 参考值由 Python 按「(h*33+码点) 环绕到 Int32 → and 0x7FFFFFFF」独立计算
    // （Web `lineup-code-repair.test.ts` 同表；本 crate 与 TS 实现交叉一致）
    assert_eq!(hash_lineup_code("AB"), "005972e8");
    assert_eq!(hash_lineup_code("B~G6X~~~Q~C"), "1407a186");
    assert_eq!(hash_lineup_code("洛奕"), "0067d415");
    assert_eq!(hash_lineup_code("### 测试队伍"), "61263cda");
    assert_eq!(hash_lineup_code("empty"), "0f605c34");
}

#[test]
fn hash_empty_and_whitespace_sentinel() {
    assert_eq!(hash_lineup_code(""), "empty");
    assert_eq!(hash_lineup_code("   \n\t "), "empty");
}

#[test]
fn hash_long_string_with_kotlin_int_overflow() {
    // 自算依据（ADR-064 报告第 3 节）：按 Kotlin `Int` 环绕语义
    //   `h = ((h shl 5) + h + 码点) and 0x7FFFFFFF`（每步掩码），
    // 用独立 Python 参考实现计算，并与 Web 测试内的 `djb2Reference`（Math.imul 表述）交叉一致。
    // 以下三条均远超 i32（33 倍增长两步即溢出），用于钉死「环绕 + 每步掩码」语义：
    assert_eq!(LONG_HASH_SAMPLE.len(), 68);
    assert_eq!(hash_lineup_code(LONG_HASH_SAMPLE), "56dfdf44");
    // 用户真实码（242 字符）
    assert_eq!(hash_lineup_code(USER_CODE), "5f741aec");
    // 增补平面 emoji：按**码点**迭代（不是 UTF-16 码元），与 Kotlin `codePoints()` / TS `for…of` 同口径
    assert_eq!(hash_lineup_code("emoji 🐉↔增补平面 + 中文混排"), "6902e9d6");
    assert_eq!(hash_lineup_code("# 卡瓦重：地系血脉、{猛撞、守护}"), "31d18589");
}

// ──────────────────────────────────────────────
// 4. 非法字符（ADR-063 D7）
// ──────────────────────────────────────────────

#[test]
fn illegal_char_decode_filled_base64_reports_char() {
    let err = decode_filled_base64("A?").expect_err("非法字符应报错");
    assert_eq!(
        err,
        LineupCodeError::IllegalCharacter { ch: '?' },
        "错误应携带具体字符"
    );
    assert!(
        err.to_string().contains("非法字符") && err.to_string().contains('?'),
        "错误文案应与两端一致：{}",
        err
    );
    assert_eq!(
        err.to_string(),
        "阵容码含非法字符: '?'",
        "文案须与 Kotlin/TS 异常信息逐字一致"
    );
    // 中间位置的 `~` 也是非法字符（两端只剥离尾部填充）
    assert_eq!(
        decode_filled_base64("A~B").unwrap_err(),
        LineupCodeError::IllegalCharacter { ch: '~' }
    );
    // 非 ASCII 字符同样拒绝（不再有静默 0）
    assert!(decode_filled_base64("固").is_err());
}

#[test]
fn illegal_char_in_lineup_code_returns_none() {
    let corrupted: String = {
        let mut chars: Vec<char> = USER_CODE.chars().collect();
        chars[10] = '?';
        chars.into_iter().collect()
    };
    assert_ne!(corrupted, USER_CODE);
    assert_eq!(
        decode_lineup_code(&corrupted),
        None,
        "含非法字符的码应整码拒绝（不再静默把字段变 0）"
    );
    // 非 ASCII 混入同样整码拒绝（整码字母表预扫）
    let chinese: String = {
        let mut chars: Vec<char> = USER_CODE.chars().collect();
        chars[10] = '固';
        chars.into_iter().collect()
    };
    assert_eq!(decode_lineup_code(&chinese), None);
}

#[test]
fn decode_pet_info_segment_length_guard() {
    let err = decode_pet_info("short", "0000").unwrap_err();
    assert!(matches!(
        err,
        LineupCodeError::InvalidSegmentLength {
            segment: "pet",
            expected: 35,
            ..
        }
    ));
    let err = decode_pet_info(EMPTY_PET_SEGMENT, "00").unwrap_err();
    assert!(matches!(
        err,
        LineupCodeError::InvalidSegmentLength {
            segment: "attr",
            expected: 4,
            ..
        }
    ));
}

// ──────────────────────────────────────────────
// 5. 性格表（30 双射 + parseNatureId）
// ──────────────────────────────────────────────

#[test]
fn nature_table_is_30_and_bijective() {
    let table = nature_table();
    assert_eq!(table.len(), 30);
    assert_eq!(NATURE_TABLE.len(), 30);
    for (index, &(id, name, increase, decrease)) in table.iter().enumerate() {
        assert_eq!(id, index as i32 + 1, "id 应为 1..=30 连续");
        assert_eq!(nature_id_to_name(id).as_deref(), Some(name));
        assert_eq!(nature_name_to_id(name), Some(id));
        assert_eq!(
            nature_id_to_modifier(id),
            Some((increase.to_string(), decrease.to_string()))
        );
        assert_ne!(increase, decrease);
    }
    assert_eq!(nature_id_to_name(0), None);
    assert_eq!(nature_id_to_name(31), None);
    assert_eq!(nature_name_to_id("不存在"), None);
    // 30 个「增/减」组合互异 → resolve_effective_nature_id 反查无歧义
    let combos: std::collections::BTreeSet<(&str, &str)> =
        table.iter().map(|&(_, _, inc, dec)| (inc, dec)).collect();
    assert_eq!(combos.len(), 30);
}

#[test]
fn parse_nature_id_vectors() {
    assert_eq!(parse_nature_id("固执 物攻+ 魔攻-"), 2);
    assert_eq!(parse_nature_id("大胆 物攻+ 物防-"), 1);
    assert_eq!(parse_nature_id("踏实 生命+ 速度-"), 30);
    assert_eq!(parse_nature_id("开朗"), 23);
    // 未知性格兜底 1（两端口径）
    assert_eq!(parse_nature_id("未知性格"), 1);
    assert_eq!(parse_nature_id(""), 1);
    assert_eq!(parse_nature_id("   "), 1);
    // 前导空白：trim-first（= TS `naturePrefix`；Kotlin 先取空格前会得空串 → 1，见 tables 模块文档）
    assert_eq!(parse_nature_id("  固执 物攻+ 魔攻-"), 2);
}

// ──────────────────────────────────────────────
// 6. 血脉（中文名 + 历史兼容反查）
// ──────────────────────────────────────────────

#[test]
fn bloodline_name_key_items() {
    assert_eq!(blood_id_to_bloodline_name(0), None);
    // 1 = proto `PetBloodType.PBT_COMMON`（普通系血脉），不是「无血脉」
    // （2026-11-20 用户口径：游戏中不存在无血脉，默认血脉 = 首个系别）。
    assert_eq!(blood_id_to_bloodline_name(1).as_deref(), Some("普通系血脉"));
    assert_eq!(blood_id_to_bloodline_name(2).as_deref(), Some("草系血脉"));
    assert_eq!(blood_id_to_bloodline_name(3).as_deref(), Some("火系血脉"));
    assert_eq!(blood_id_to_bloodline_name(5).as_deref(), Some("光系血脉"));
    assert_eq!(blood_id_to_bloodline_name(6).as_deref(), Some("地系血脉"));
    assert_eq!(blood_id_to_bloodline_name(15).as_deref(), Some("幽系血脉"));
    assert_eq!(blood_id_to_bloodline_name(16).as_deref(), Some("恶系血脉"));
    assert_eq!(blood_id_to_bloodline_name(19).as_deref(), Some("首领血脉"));
    // 20~24 = 奇遇/变异血脉（2026-11-06 按同类工具 Qf 表 + 实机卡补齐；此前断言 20 → None
    // 是表只到 19 时的口径，ADR-317 一并修正）。
    assert_eq!(blood_id_to_bloodline_name(20).as_deref(), Some("巨兽血脉"));
    assert_eq!(blood_id_to_bloodline_name(21).as_deref(), Some("黑魔法血脉"));
    assert_eq!(blood_id_to_bloodline_name(22).as_deref(), Some("异核血脉"));
    assert_eq!(blood_id_to_bloodline_name(23).as_deref(), Some("污染血脉"));
    assert_eq!(blood_id_to_bloodline_name(24).as_deref(), Some("奇异血脉"));
    assert_eq!(blood_id_to_bloodline_name(25), None);
    // 血脉名口径：1..=18 = 属性中文名 +「系血脉」；19 = 首领血脉；
    // 20..=24 = 奇遇/变异血脉（「X血脉」，非属性衍生）。
    for &(id, name, _) in bloodline_table() {
        let ok = match id {
            19 => name == "首领血脉",
            20..=24 => name.ends_with("血脉"),
            _ => name.ends_with("系血脉"),
        };
        assert!(ok, "血脉名口径异常: {name}");
    }
    assert!(!bloodline_table()
        .iter()
        .any(|&(_, name, _)| name.contains("石") || name.contains("幽灵") || name.contains("恶魔")));
}

#[test]
fn bloodline_element_identifier_forms() {
    // TS `bloodIdToBloodline` / `bloodlineToBloodId` 形态（Web 队伍槽位消费）
    assert_eq!(blood_id_to_bloodline(0), None);
    assert_eq!(blood_id_to_bloodline(1).as_deref(), Some("type:normal"));
    assert_eq!(blood_id_to_bloodline(19).as_deref(), Some("leader"));
    assert_eq!(blood_id_to_bloodline(6).as_deref(), Some("type:ground"));
    assert_eq!(blood_id_to_bloodline(16).as_deref(), Some("type:dark"));
    assert_eq!(blood_id_to_element(1), Some("normal"));
    assert_eq!(blood_id_to_element(19), Some("leader"));
    assert_eq!(bloodline_to_blood_id(Some("leader")), 19);
    assert_eq!(bloodline_to_blood_id(Some("type:normal")), 1);
    assert_eq!(bloodline_to_blood_id(Some("type:ground")), 6);
    assert_eq!(bloodline_to_blood_id(Some("type:ghost")), 15);
    assert_eq!(bloodline_to_blood_id(Some("type:unicorn")), 1);
    // None / 空：结构性兜底 1（普通系血脉）；调用方必须先按形态主系兜底，
    // 不得把非普通系的空血脉直接写成 1（见 bloodline_to_blood_id 文档）。
    assert_eq!(bloodline_to_blood_id(None), 1);
    assert_eq!(bloodline_to_blood_id(Some("")), 1);
    // 两套形态同 id 空间：中文名 ↔ 标识一一对应
    for &(id, name, element) in bloodline_table() {
        assert_eq!(blood_id_to_bloodline_name(id).as_deref(), Some(name));
        assert_eq!(blood_id_to_element(id), Some(element));
    }
}

#[test]
fn parse_bloodline_id_with_legacy_compat() {
    assert_eq!(parse_bloodline_id("地系血脉"), 6);
    assert_eq!(parse_bloodline_id("石系血脉"), 6, "历史兼容（旧存档 ground）");
    assert_eq!(parse_bloodline_id("幽系血脉"), 15);
    assert_eq!(
        parse_bloodline_id("幽灵系血脉"),
        15,
        "历史兼容（含「幽」天然命中）"
    );
    assert_eq!(parse_bloodline_id("恶系血脉"), 16);
    assert_eq!(
        parse_bloodline_id("恶魔系血脉"),
        16,
        "历史兼容（含「恶」天然命中）"
    );
    assert_eq!(parse_bloodline_id("首领血脉"), 19);
    assert_eq!(parse_bloodline_id("普通系血脉"), 1);
    assert_eq!(parse_bloodline_id("type:normal"), 1);
    assert_eq!(parse_bloodline_id("草系血脉"), 2);
    assert_eq!(parse_bloodline_id("机械系血脉"), 17);
    assert_eq!(parse_bloodline_id("幻系血脉"), 18);
    assert_eq!(parse_bloodline_id("光系血脉"), 5);
    // 未知 / 空 → 1（普通系血脉，结构性兜底；调用方须先按形态主系兜底）
    assert_eq!(parse_bloodline_id(""), 1);
    assert_eq!(parse_bloodline_id("不存在的血脉"), 1);
    // 20~24 奇遇/变异血脉（ADR-317：表与解析器必须同覆盖，否则 UI 能选、保存落回普通系血脉）
    assert_eq!(parse_bloodline_id("巨兽血脉"), 20);
    assert_eq!(parse_bloodline_id("黑魔法血脉"), 21);
    assert_eq!(parse_bloodline_id("异核血脉"), 22);
    assert_eq!(parse_bloodline_id("污染血脉"), 23);
    assert_eq!(parse_bloodline_id("奇异血脉"), 24);
}

#[test]
fn parse_bloodline_id_covers_whole_table() {
    // 反脆弱断言：BLOOD_TABLE 新增条目而忘记加解析分支时，本测试直接失败。
    // （2026-11-08 实际踩过：表已有 20~24，解析器只到 18。）
    for &(id, name, _element) in bloodline_table() {
        assert_eq!(
            parse_bloodline_id(name),
            id,
            "血脉「{name}」未覆盖或被错误解析（表 id={id}）"
        );
    }
    // 全表往返：中文名 → id
    for &(id, name, _) in bloodline_table() {
        assert_eq!(parse_bloodline_id(name), id);
    }
}

// ──────────────────────────────────────────────
// 7. 备注解析（同名多形态不去重 / CORR-RECOG-003）
// ──────────────────────────────────────────────

#[test]
fn comment_entries_multiline_format() {
    let full = [
        "### 雨林先锋",
        "",
        "# 卡瓦重：地系血脉、{猛撞、守护、祝福、冰冻光束}",
        "B~G6X~~~Q~C~A~C~A~C~A~C~A~C~A~C~A~C~A~C~",
        "",
        "# 岚鸟：本来的样子、{暴风、休息}",
        "使用说明：粘贴到游戏内导入。",
        "B~G6X~~~Q~C~A~C~A~C~A~C~A~C~A~C~A~C~A~C~",
    ]
    .join("\n");
    let entries = parse_pet_comment_entries(&full);
    assert_eq!(
        entries,
        vec![
            PetCommentEntry {
                pet_name: "卡瓦重".to_string(),
                skill_names: vec![
                    "猛撞".to_string(),
                    "守护".to_string(),
                    "祝福".to_string(),
                    "冰冻光束".to_string()
                ],
            },
            PetCommentEntry {
                pet_name: "岚鸟".to_string(),
                skill_names: vec!["暴风".to_string(), "休息".to_string()],
            },
        ]
    );
}

#[test]
fn comment_entries_keep_duplicate_names_in_order() {
    // CORR-RECOG-003：好友对战 4×同精灵，同名多形态**不去重**、按出场顺序保留
    let full = [
        "# 化蝶：平常的样子、{鳞粉、蝶舞}",
        "# 化蝶：平常的样子、{虫鸣、守住}",
        "# 化蝶：平常的样子、{催眠粉、蝶舞}",
        "# 化蝶：平常的样子、{鳞粉、虫鸣}",
    ]
    .join("\n");
    let entries = parse_pet_comment_entries(&full);
    assert_eq!(entries.len(), 4);
    assert!(entries.iter().all(|e| e.pet_name == "化蝶"));
    assert_eq!(
        entries
            .iter()
            .map(|e| e.skill_names[0].clone())
            .collect::<Vec<_>>(),
        vec!["鳞粉", "虫鸣", "催眠粉", "鳞粉"]
    );
    // 去重接口（按名索引 / 名单）语义照抄两端
    let by_pet = parse_skill_names_from_comment(&full);
    assert_eq!(by_pet.len(), 1);
    assert_eq!(
        by_pet.get("化蝶").cloned(),
        Some(vec!["鳞粉".to_string(), "虫鸣".to_string()])
    );
    assert_eq!(parse_pet_names_from_comment(&full), vec!["化蝶".to_string()]);
}

#[test]
fn comment_entries_halfwidth_colon_and_single_line_multi_hash() {
    assert_eq!(
        parse_pet_comment_entries("#卡瓦重: {猛撞}"),
        vec![PetCommentEntry {
            pet_name: "卡瓦重".to_string(),
            skill_names: vec!["猛撞".to_string()],
        }]
    );
    let single = "前缀说明 # 卡瓦重：{猛撞、守护} 尾注 # 岚鸟：{暴风}";
    assert_eq!(
        parse_pet_comment_entries(single)
            .iter()
            .map(|e| e.pet_name.clone())
            .collect::<Vec<_>>(),
        vec!["卡瓦重".to_string(), "岚鸟".to_string()]
    );
    // 贪婪回溯语义：`.*\{([^}]*)\}` 取最靠后且其后仍有 `}` 的 `{`
    assert_eq!(
        parse_pet_comment_entries("# 卡瓦重：{猛撞、守护} 尾注 {x}")[0].skill_names,
        vec!["x".to_string()]
    );
    assert_eq!(
        parse_pet_comment_entries("# 甲：{}")[0].skill_names,
        Vec::<String>::new()
    );
}

#[test]
fn comment_entries_ignore_lines_without_braces() {
    assert_eq!(
        parse_pet_comment_entries("### 队伍名\n使用说明：粘贴导入。"),
        vec![]
    );
    assert_eq!(parse_pet_comment_entries("# 只有注释"), vec![]);
    assert_eq!(parse_pet_comment_entries(""), vec![]);
    assert!(parse_skill_names_from_comment("### 队伍名").is_empty());
}

#[test]
fn comment_map_and_names_dedup_semantics() {
    let full = ["# 甲：{a、b}", "# 乙：{c}", "# 甲：{d}"].join("\n");
    let by_pet = parse_skill_names_from_comment(&full);
    assert_eq!(by_pet.get("甲"), Some(&vec!["d".to_string()]));
    assert_eq!(by_pet.get("乙"), Some(&vec!["c".to_string()]));
    assert_eq!(
        parse_pet_names_from_comment(&full),
        vec!["甲".to_string(), "乙".to_string()],
        "名单按出场顺序首现去重"
    );
}

// ──────────────────────────────────────────────
// 8. 3v3 与边界
// ──────────────────────────────────────────────

#[test]
fn three_v3_length_variant_decodes() {
    assert_eq!(CONSTRUCTED_3V3.len(), 125);
    assert_eq!(CONSTRUCTED_3V3.len(), 242 - 117);
    let decoded = decode_lineup_code(CONSTRUCTED_3V3).expect("3v3 变体长度应可解码");
    // 照抄两端语义：petNum 回报码内字符值（6），实际按 3 只解析
    assert_eq!(decoded.pet_num, 6);
    assert_eq!(decoded.pets.len(), 3);
    assert_eq!(
        decoded.pets.iter().map(|p| p.base_conf_id).collect::<Vec<_>>(),
        vec![42, 42, 7]
    );
    assert_eq!(decoded.pets[1].iv_attributes, vec![79]);
    assert_eq!(decoded.magic_id, None);
    assert!(!decoded.pets[0].is_random());
}

#[test]
fn decode_invalid_inputs_return_none() {
    assert_eq!(decode_lineup_code(""), None);
    assert_eq!(decode_lineup_code("   \n\t"), None);
    assert_eq!(decode_lineup_code("# 只有注释"), None);
    assert_eq!(decode_lineup_code("AB"), None, "过短");
    assert_eq!(decode_lineup_code("AA~"), None, "petNum=0 非法");
    assert_eq!(decode_lineup_code("B~H"), None, "petNum=7 超上限");
    assert_eq!(
        decode_lineup_code(&USER_CODE[..USER_CODE.len() - 1]),
        None,
        "长度白名单外"
    );
    assert_eq!(decode_lineup_code("B~B~~~~~~~~"), None, "长度不足");
}

#[test]
fn decode_accepts_game_pasted_text_with_comment_lines() {
    // 游戏复制的完整文本：`### 队伍名` + 空行 + 说明行 + CRLF 行尾 + 首尾空白
    let pasted = format!(
        "### 我的队伍\r\n\r\n# 迪莫：光系血脉、{{光之冲击、聚能}}\r\n\r\n  {USER_CODE}  \r\n"
    );
    let decoded = decode_lineup_code(&pasted).expect("含备注文本的完整粘贴应可解码");
    assert_eq!(decoded.pet_num, 6);
    assert_eq!(encode_lineup_code(&decoded), USER_CODE);
    // 备注解析与码解码互不干扰
    assert_eq!(
        parse_pet_comment_entries(&pasted)[0].pet_name,
        "迪莫".to_string()
    );
}

// ──────────────────────────────────────────────
// 9. 随机精灵 / 共鸣魔法 / 属性映射 / DTO 契约
// ──────────────────────────────────────────────

/// 用户 2026-10-27 提供的四组真实随机队伍码（游戏内导出）。
/// 覆盖：18 种指定属性（三组各 6 只，合起来正好 18）+ 纯随机（10000，二版β分支前 5 槽）。
const RANDOM_CODE_ELEMENTAL_A: &str = "B~GCca~~A~A~00000000000000000000000000Ccb~~A~A~00000000000000000000000000Ccc~~A~A~00000000000000000000000000Ccd~~A~A~00000000000000000000000000Ccg~~A~A~00000000000000000000000000Ccj~~A~A~00000000000000000000000000ZZC~FA~A~A~A~A~A~A~A~A~A~A~A~";
const RANDOM_CODE_ELEMENTAL_B: &str = "B~GCcS~~A~A~00000000000000000000000000CcT~~A~A~00000000000000000000000000CcU~~A~A~00000000000000000000000000CcV~~A~A~00000000000000000000000000CcW~~A~A~00000000000000000000000000CcY~~A~A~00000000000000000000000000ZZC~FA~A~A~A~A~A~A~A~A~A~A~A~";
const RANDOM_CODE_ELEMENTAL_C: &str = "B~GCcZ~~A~A~00000000000000000000000000Cce~~A~A~00000000000000000000000000Ccf~~A~A~00000000000000000000000000Cch~~A~A~00000000000000000000000000Cci~~A~A~00000000000000000000000000Cck~~A~A~00000000000000000000000000ZZC~FA~A~A~A~A~A~A~A~A~A~A~A~";
const RANDOM_CODE_PURE: &str = "B~GCcQ~~A~A~00000000000000000000000000CcQ~~A~A~00000000000000000000000000CcQ~~A~A~00000000000000000000000000CcQ~~A~A~00000000000000000000000000CcQ~~A~A~00000000000000000000000000Cck~~A~A~00000000000000000000000000ZZC~FA~A~A~A~A~A~A~A~A~A~A~A~";

/// 真实随机码回归（2026-10-27）：解码 → 明细断言 → 再编码逐字符一致。
///
/// 三组指定属性码合起来必须覆盖全部 18 种属性（游戏 unit_type 2..6,8..20）；
/// 纯随机槽 baseConfId=10000（random_type=None，UI 显示「?」不伪造属性）。
#[test]
fn real_random_lineup_codes_decode_and_roundtrip() {
    let elemental = [
        (RANDOM_CODE_ELEMENTAL_A, ["dragon", "electric", "poison", "bug", "cute", "machine"]),
        (RANDOM_CODE_ELEMENTAL_B, ["normal", "grass", "fire", "water", "light", "ground"]),
        (RANDOM_CODE_ELEMENTAL_C, ["ice", "fighting", "flying", "ghost", "dark", "phantom"]),
    ];
    let mut seen = std::collections::BTreeSet::new();
    for (code, expected) in elemental {
        let decoded = decode_lineup_code(code).expect("合法随机阵码");
        assert_eq!(decoded.pet_num, 6);
        assert_eq!(decoded.pets.len(), 6);
        for (i, pet) in decoded.pets.iter().enumerate() {
            assert!(pet.is_random(), "槽 {i} 应为随机位");
            assert_eq!(pet.random_type().as_deref(), Some(expected[i]), "槽 {i} 属性");
            assert_eq!(pet.base_conf_id, RANDOM_PET_BASE + element_to_game_unit_type(expected[i]).unwrap());
            // 实测游戏导出：随机位技能段与加点段均为 0/空（不是哨兵；哨兵仅为旧码兼容）。
            assert_eq!(pet.skill_ids, vec![0; 4], "随机位技能段为 0");
            assert!(pet.iv_attributes.is_empty(), "随机位无加点");
            seen.insert(expected[i]);
        }
        assert_eq!(encode_lineup_code(&decoded), code, "指定属性随机码 round-trip 逐字符一致");
    }
    assert_eq!(seen.len(), 18, "三组随机队必须覆盖全部 18 种属性：{seen:?}");

    // 纯随机（10000）：random_type=None；前 5 槽纯随机 + 末槽幻属性。
    let pure = decode_lineup_code(RANDOM_CODE_PURE).expect("合法纯随机码");
    for pet in &pure.pets[..5] {
        assert_eq!(pet.base_conf_id, RANDOM_PET_BASE);
        assert_eq!(pet.random_type(), None, "纯随机不伪造属性");
    }
    assert_eq!(pure.pets[5].random_type().as_deref(), Some("phantom"));
    assert_eq!(encode_lineup_code(&pure), RANDOM_CODE_PURE, "纯随机码 round-trip 逐字符一致");
}

/// 全部 18 种属性随机位的编解码互逆（导出侧 `element_to_game_unit_type` 反表覆盖）。
#[test]
fn all_eighteen_random_types_roundtrip() {
    for (unit_type, element) in game_unit_type_table() {
        assert_eq!(element_to_game_unit_type(element), Some(*unit_type));
        let pet = DecodedPetInfo {
            base_conf_id: RANDOM_PET_BASE + unit_type,
            skill_ids: vec![RANDOM_SKILL_GAME_ID; 4],
            iv_attributes: vec![RANDOM_IV_SENTINEL; 3],
            ..Default::default()
        };
        assert!(pet.is_random());
        assert_eq!(pet.random_type().as_deref(), Some(*element));
    }
    // 纯随机 10000 不属于 18 属性表（random_type=None）。
    assert_eq!(random_pet_random_type(RANDOM_PET_BASE), None);
}

#[test]
fn random_pet_sentinels_and_type_mapping() {
    assert_eq!(RANDOM_PET_BASE, 10000);
    assert_eq!(RANDOM_SKILL_GAME_ID, 886263092);
    assert_eq!(RANDOM_IV_SENTINEL, 3380);
    assert!(!is_random_pet(RANDOM_PET_BASE - 1));
    assert!(is_random_pet(RANDOM_PET_BASE));
    assert!(is_random_pet(RANDOM_PET_BASE + 99));
    assert!(!is_random_pet(RANDOM_PET_BASE + 100));
    // baseConfId = 10000 + unit_type（3=草 / 4=火 / 8=地，实测用户阵容码）
    assert_eq!(random_pet_random_type(10003).as_deref(), Some("grass"));
    assert_eq!(random_pet_random_type(10004).as_deref(), Some("fire"));
    assert_eq!(random_pet_random_type(10008).as_deref(), Some("ground"));
    assert_eq!(random_pet_random_type(10007), None, "占位 unit_type 无属性语义");
    assert_eq!(random_pet_random_type(3141), None, "非随机位");
    // 反表（导出随机槽位编码用）
    assert_eq!(element_to_game_unit_type("grass"), Some(3));
    assert_eq!(element_to_game_unit_type("ground"), Some(8));
    assert_eq!(element_to_game_unit_type("unicorn"), None);
    // DTO 便捷方法
    let pet = DecodedPetInfo {
        base_conf_id: 10003,
        ..Default::default()
    };
    assert!(pet.is_random());
    assert_eq!(pet.random_type().as_deref(), Some("grass"));
}

#[test]
fn magic_table_vectors() {
    assert_eq!(magic_name_to_id().len(), 3);
    assert_eq!(magic_id_by_name("photosynthesisHeal"), Some(104001));
    assert_eq!(magic_id_by_name("willpowerEnhance"), Some(104002));
    assert_eq!(magic_id_by_name("evolutionPower"), Some(104007));
    assert_eq!(magic_id_to_name(104002), Some("willpowerEnhance"));
    assert_eq!(magic_id_to_name(104003), None);
    assert!(is_known_magic_id(104001));
    assert!(!is_known_magic_id(104003));
}

#[test]
fn attr_mapping_two_encoding_spaces() {
    // PERCENT（natureData 段 / IV 加点）
    assert_eq!(percent_attr_to_stat(79), Some("hp"));
    assert_eq!(percent_attr_to_stat(80), Some("attack"));
    assert_eq!(percent_attr_to_stat(81), Some("magicAttack"));
    assert_eq!(percent_attr_to_stat(82), Some("defense"));
    assert_eq!(percent_attr_to_stat(83), Some("magicDefense"));
    assert_eq!(percent_attr_to_stat(84), Some("speed"));
    assert_eq!(percent_attr_to_stat(1), None, "1-6 属另一编码空间");
    assert_eq!(percent_attr_to_stat(85), None);
    // 非 PERCENT（posAttr/negAttr 段 / 性格 ±属性）
    assert_eq!(non_percent_attr_to_stat(1), Some("hp"));
    assert_eq!(non_percent_attr_to_stat(6), Some("speed"));
    assert_eq!(non_percent_attr_to_stat(79), None);
    assert_eq!(non_percent_attr_to_stat(0), None);
    // 反表
    for &(attr, stat) in percent_attr_table() {
        assert_eq!(stat_to_percent_attr(stat), Some(attr));
    }
    for &(attr, stat) in non_percent_attr_table() {
        assert_eq!(stat_to_non_percent_attr(stat), Some(attr));
    }
    assert_eq!(stat_to_percent_attr("nope"), None);
    assert_eq!(stat_to_non_percent_attr("nope"), None);
    // 两套空间互不重叠
    for &(attr, _) in percent_attr_table() {
        assert_eq!(non_percent_attr_to_stat(attr), None);
    }
    for &(attr, _) in non_percent_attr_table() {
        assert_eq!(percent_attr_to_stat(attr), None);
    }
}

#[test]
fn resolve_effective_nature_id_vectors() {
    // 无修正 → 原始性格
    assert_eq!(resolve_effective_nature_id(28, 0, 0), Some(28));
    // negAttr 单独覆盖：大胆(1) + neg=3（magicAttack）→ 固执(2)
    assert_eq!(resolve_effective_nature_id(1, 0, 3), Some(2));
    assert_eq!(nature_id_to_name(2).as_deref(), Some("固执"));
    // 热情(25) + neg=3 → 开朗(23)
    assert_eq!(resolve_effective_nature_id(25, 0, 3), Some(23));
    assert_eq!(nature_id_to_name(23).as_deref(), Some("开朗"));
    // posAttr 单独覆盖：平和(28 hp+/magicAttack-) + pos=6（speed）→ 开朗(23)
    assert_eq!(resolve_effective_nature_id(28, 6, 0), Some(23));
    // pos/neg 同时覆盖：固执(2 attack+/magicAttack-) + pos=4（defense）+ neg=6（speed）→ 悠闲(9)
    assert_eq!(resolve_effective_nature_id(2, 4, 6), Some(9));
    // natureId 无效且 pos/neg 均 0 → 无法组合
    assert_eq!(resolve_effective_nature_id(0, 0, 0), None);
    assert_eq!(resolve_effective_nature_id(31, 0, 0), None);
    // natureId 无效但 pos/neg 补全两方向 → 可组合（attack+/defense- = 大胆 1）
    assert_eq!(resolve_effective_nature_id(0, 2, 4), Some(1));
    // 非法 posAttr（表外）→ 保持原始性格方向
    assert_eq!(resolve_effective_nature_id(28, 99, 0), Some(28));
    // 全量：30 性格 × 无修正恒等
    for id in 1..=30 {
        assert_eq!(resolve_effective_nature_id(id, 0, 0), Some(id));
    }
}

#[test]
fn dto_serde_contract_is_camel_case_and_forward_compatible() {
    let pet = DecodedPetInfo {
        base_conf_id: 3141,
        blood_id: 3,
        nature_id: 28,
        iv_attributes: vec![82, 79, 83],
        skill_ids: vec![7021100, 0, 0, 0],
        pos_attr_type: 0,
        neg_attr_type: 3,
    };
    let json = serde_json::to_string(&pet).unwrap();
    for key in [
        "baseConfId",
        "bloodId",
        "natureId",
        "ivAttributes",
        "skillIds",
        "posAttrType",
        "negAttrType",
    ] {
        assert!(json.contains(key), "JSON 键应为小驼峰：{key} / {json}");
    }
    assert_eq!(serde_json::from_str::<DecodedPetInfo>(&json).unwrap(), pet);

    let lineup = DecodedLineup {
        version: 1,
        pet_num: 1,
        pets: vec![pet.clone()],
        magic_id: Some(104002),
        team_type: 0,
    };
    let json = serde_json::to_string(&lineup).unwrap();
    assert!(json.contains("\"magicId\":104002"), "{json}");
    assert!(json.contains("\"petNum\":1"), "{json}");
    assert_eq!(serde_json::from_str::<DecodedLineup>(&json).unwrap(), lineup);
    // 缺字段容错（default）：老客户端缺新增字段不应反序列化失败（L1-012）
    let partial: DecodedPetInfo = serde_json::from_str("{\"baseConfId\":7}").unwrap();
    assert_eq!(partial.base_conf_id, 7);
    assert_eq!(partial.blood_id, 0);
    assert!(partial.iv_attributes.is_empty());
    // magicId 可空（TS `number | null` / Kotlin `Int?`）
    let no_magic: DecodedLineup = serde_json::from_str("{\"magicId\":null}").unwrap();
    assert_eq!(no_magic.magic_id, None);
}
