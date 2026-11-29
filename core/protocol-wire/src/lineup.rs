//! `0x1316` 阵容快照抽名（线 A 第一段：协议 → 视觉约束，产物供 E-20 注入 `set_recognition_whitelist`）。
//!
//! 规范依据：`协议数据提取真值回路_实施规范_v1.md` §3（真值 → `RecognitionWhitelist` 链路）、
//! §5.1 数据契约行（数据提取真值 → 运行时白名单）。
//!
//! ---------------------------------------------------------------------------
//! 为什么不经布局解码（E-07）
//! ---------------------------------------------------------------------------
//!
//! `0x1316` **无布局模板**（`tools/protocol/layouts/` 下无 `s2c_1316.json`）⇒ `layout::decode_payload`
//! 必然落入 `STATUS_UNMODELED` 且 `fields` 为空。故本模块直接复用 `wire_walk::walk_proto`（本仓
//! protobuf 走查的**唯一实现**，L2-011）按**已实测的字段路径**逐级下降取名字节。
//!
//! ---------------------------------------------------------------------------
//! 字段路径（三帧实机 dump 实测）
//! ---------------------------------------------------------------------------
//!
//! 取证：`tools/protocol/state/campaign_20260916_2243/_dump1316_all3_deep.txt`。
//!
//! ```text
//! 帧体
//! └ f6   (bytes)                 顶层第 6 字段（实体块）
//!   ├ f6.5 (bytes)               我方侧
//!   │ └ f6.5.2 (bytes)           精灵块列表容器
//!   │   └ f6.5.2.2 (bytes, 重复)  单只精灵块
//!   │     └ f6.5.2.2.3 (bytes)   ★精灵名（UTF-8 明文，实测 6 条）
//!   └ f6.6 (bytes)               敌方侧（与 F6.5 同构）
//!     └ f6.6.2 (bytes)
//!       └ f6.6.2.2 (bytes, 重复)  ★同构
//!         └ f6.6.2.2.3 (bytes)   ★精灵名（实测见 `冰钻布鲁斯`）
//! ```
//!
//! `f6.20.3.2` 亦含同一批精灵名（镜像块，`f6.20.1` 与 `f6.6.1.1` 同值），**本模块不使用**，避免重复计数。
//!
//! ---------------------------------------------------------------------------
//! 消费口径（实测确定，非推断）
//! ---------------------------------------------------------------------------
//!
//! - **只产 `pet_name`、`form_name` 留空**：`recognition_pipeline::filter_template_pools_by_whitelist`
//!   的 `keep` 语义为「form 无精确命中 ⇒ 视为不限定形态、放行该精灵全部形态」，故留空不丢召回；且
//!   `0x1316` 的 `.2`（疑 form/配置 ID）语义未解，不得当形态名用（L1-019 不猜）。
//! - **不累积历史帧**：实测 `f6.5.2.2` 逐帧变化（帧1 寂灭骨龙… → 帧2 克莱因龙… → 帧3 寂灭骨龙…），
//!   该块是「对战双方可见阵容快照」而非固定队伍 ⇒ 调用方须**只取最新一帧**注入，否则收紧过头丢召回。
//!
//! ---------------------------------------------------------------------------
//! 纪律
//! ---------------------------------------------------------------------------
//!
//! - 只认已实测锚点，**不解释其余字段语义**（E-07 语义未解仍成立）；
//! - **不猜不兜底（L1-019）**：非 UTF-8 / 空串 / 走查停点一律**如实丢弃并记录**，绝不补默认名；
//! - 零新增依赖（仅用已锁 `serde_json` 产出注入 JSON）、生产路径零 `unwrap`（`core/` 全仓同律）。
//!
//! 合规：✅ 符合 L1-001（纯逻辑层，零平台依赖）、L1-012（注入 JSON 与 FFI 白名单契约同形）、
//! L1-016 / L2-011（复用唯一走查实现，不另写第二份）、L1-019（不猜 / 不静默兜底）、
//! L2-008（单组件专注）、L2-015（零 panic、无新增依赖）。

use crate::wire_walk::{walk_proto, WireValue, WIRE_LENGTH_DELIMITED};

// ---- 帧类型与字段号（实测锚点；改锚点须同步 `_dump1316_all3_deep.txt` 取证结论）----

/// `0x1316`（十进制 4886，s2c）——对战阵容快照帧的 `msg_type`。
pub const LINEUP_MSG_TYPE: u16 = 0x1316;

/// 顶层实体块字段号（帧体第 6 字段）。
pub const LINEUP_FIELD_ENTITY: u32 = 6;
/// 我方侧字段号（`f6.5`）。
pub const LINEUP_FIELD_MY_SIDE: u32 = 5;
/// 敌方侧字段号（`f6.6`）。
pub const LINEUP_FIELD_ENEMY_SIDE: u32 = 6;
/// 精灵块列表容器字段号（`f6.<side>.2`）。
pub const LINEUP_FIELD_MEMBER_LIST: u32 = 2;
/// 单只精灵块字段号（`f6.<side>.2.2`，重复出现）。
pub const LINEUP_FIELD_MEMBER: u32 = 2;
/// 精灵名字段号（`f6.<side>.2.2.3`，bytes / UTF-8）。
pub const LINEUP_FIELD_PET_NAME: u32 = 3;

// ---- 抽取结果 ----

/// 一帧 `0x1316` 的阵容抽名结果（**如实承载事实**：不适用 / 走查停点均显式记录，不静默吞掉）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LineupSnapshot {
    /// 载荷是否为 `0x1316`；`false` 时其余字段为空值（见 `note`）。
    pub applicable: bool,
    /// 我方精灵名，按快照中出现顺序（**不去重、不排序**，原样承载帧内事实）。
    pub my_pets: Vec<String>,
    /// 敌方精灵名，同上。
    pub enemy_pets: Vec<String>,
    /// 载荷走查是否恰好消费完区间；`false` 表示尾部有停点（见 `note`），已抽到的名字仍然有效。
    pub walk_exact: bool,
    /// 机械说明：不适用原因 / 走查停点 / 丢弃条数；一切正常时为空串。
    pub note: String,
}

impl LineupSnapshot {
    /// 我方阵容 → `set_recognition_whitelist(my_json, enemy_json)` 的 `my_json`。
    pub fn my_whitelist_json(&self) -> String {
        whitelist_json(&self.my_pets)
    }

    /// 敌方阵容 → 同上的 `enemy_json`。
    pub fn enemy_whitelist_json(&self) -> String {
        whitelist_json(&self.enemy_pets)
    }
}

/// 从 `0x1316` 帧体（已解密业务载荷）抽出双方阵容精灵名。
///
/// `msg_type` 非 `0x1316` ⇒ 返回 `applicable = false` 的空结果（**不报错**：不适用是事实，不是失败）。
/// 载荷走查未收尾 ⇒ `walk_exact = false` + `note`，但停点**之前**已抽到的名字照常返回。
pub fn extract_lineup_snapshot(payload: &[u8], msg_type: Option<u16>) -> LineupSnapshot {
    if msg_type != Some(LINEUP_MSG_TYPE) {
        return LineupSnapshot {
            applicable: false,
            my_pets: Vec::new(),
            enemy_pets: Vec::new(),
            walk_exact: false,
            note: format!("非 0x1316（msg_type={msg_type:?}）⇒ 不适用"),
        };
    }

    let mut snapshot = LineupSnapshot {
        applicable: true,
        my_pets: Vec::new(),
        enemy_pets: Vec::new(),
        walk_exact: false,
        note: String::new(),
    };

    let walk = match walk_proto(payload, 0, payload.len()) {
        Ok(walk) => walk,
        // 区间恒为 `0..len`，此分支不可达；仅为零 panic 纪律显式承载（不 `unwrap`）。
        Err(err) => {
            snapshot.note = format!("载荷走查失败: {err}");
            return snapshot;
        }
    };
    snapshot.walk_exact = walk.exact();
    if !snapshot.walk_exact {
        snapshot.note = format!("载荷走查未收尾: {}", walk.reason);
    }

    let mut dropped = 0usize;
    for (field, value) in walk.fields.iter().zip(walk.values.iter()) {
        if field.0 != LINEUP_FIELD_ENTITY || field.1 != WIRE_LENGTH_DELIMITED {
            continue;
        }
        let WireValue::Bytes(entity) = value else {
            continue;
        };
        for side in children(entity, LINEUP_FIELD_MY_SIDE) {
            snapshot.my_pets.extend(collect_pet_names(&side, &mut dropped));
        }
        for side in children(entity, LINEUP_FIELD_ENEMY_SIDE) {
            snapshot.enemy_pets.extend(collect_pet_names(&side, &mut dropped));
        }
    }

    if dropped > 0 {
        append_note(&mut snapshot.note, &format!("丢弃 {dropped} 条不可用名字（空串 / 非 UTF-8 / 含控制字符）"));
    }
    snapshot
}

// ---- 内部走查 ----

/// 取 `block` 中全部 `field_no` 且 wire=2 的子块原字节（按出现顺序）。
///
/// 每次调用新建一份 `WalkResult`；本模块只在阵容快照帧上运行（每局数帧），非热路径（L1-015），
/// 故按清晰优先取 `Vec<Vec<u8>>`，不做跨层借用优化。
pub(crate) fn children(block: &[u8], field_no: u32) -> Vec<Vec<u8>> {
    let Ok(walk) = walk_proto(block, 0, block.len()) else {
        return Vec::new();
    };
    walk.fields
        .iter()
        .zip(walk.values.iter())
        .filter(|(field, _)| field.0 == field_no && field.1 == WIRE_LENGTH_DELIMITED)
        .filter_map(|(_, value)| match value {
            WireValue::Bytes(bytes) => Some(bytes.clone()),
            _ => None,
        })
        .collect()
}

/// `f6.<side>` → `.<2>` 精灵块列表 → `.<2>` 单只精灵块 → `.<3>` 精灵名。
fn collect_pet_names(side: &[u8], dropped: &mut usize) -> Vec<String> {
    let mut names = Vec::new();
    for list in children(side, LINEUP_FIELD_MEMBER_LIST) {
        for member in children(&list, LINEUP_FIELD_MEMBER) {
            for raw in children(&member, LINEUP_FIELD_PET_NAME) {
                match printable_name(&raw) {
                    Some(name) => names.push(name),
                    None => *dropped += 1,
                }
            }
        }
    }
    names
}

/// 不可见的格式字符（2026-10-23 实机定案：协议名混入零宽字符——日志 `petName=​​霹雳迪迪`
/// 名头带零宽符，导致「全名精确匹配必失败」：Android 面板搜索输全名搜不到、图鉴反查 6/12 未中）。
/// 全量剥离**不可见格式字符**（零宽/软连字符/双向控制/隔离符）；可见内容一律不动。
const INVISIBLE_FORMAT_CHARS: &[char] = &[
    '\u{00AD}', // SOFT HYPHEN
    '\u{200B}', // ZERO WIDTH SPACE
    '\u{200C}', // ZERO WIDTH NON-JOINER
    '\u{200D}', // ZERO WIDTH JOINER
    '\u{2060}', // WORD JOINER
    '\u{FEFF}', // ZERO WIDTH NO-BREAK SPACE（BOM）
    '\u{202A}', '\u{202B}', '\u{202C}', '\u{202D}', '\u{202E}', // 双向格式控制
    '\u{2066}', '\u{2067}', '\u{2068}', '\u{2069}', // 双向隔离符
];

/// 名字字节 → 文本；空串 / 非 UTF-8 / 含控制字符一律判为**不可用**（不猜、不替换占位符）。
///
/// 名单名是**身份/匹配键**：零宽字符会让「精确匹配、搜索、图鉴反查」全部静默失败
/// （下游肉眼无法发现），故在此单点剥离（L1-016）；剥离后为空 = 整名皆隐形字符 ⇒ 不可用。
pub(crate) fn printable_name(raw: &[u8]) -> Option<String> {
    let text = std::str::from_utf8(raw).ok()?;
    if text.is_empty() || text.chars().any(char::is_control) {
        return None;
    }
    let cleaned: String = text
        .chars()
        .filter(|c| !INVISIBLE_FORMAT_CHARS.contains(c))
        .collect();
    if cleaned.is_empty() {
        return None;
    }
    Some(cleaned)
}

/// 阵容名 → `set_recognition_whitelist` 入参 JSON：`[[pet_name, form_name], ...]`。
///
/// `form_name` 恒为空串（口径见模块头「消费口径」）；空阵容产出 `[]`（FFI 侧语义 = 全量匹配）。
pub(crate) fn whitelist_json(pets: &[String]) -> String {
    let pairs: Vec<(&str, &str)> = pets.iter().map(|name| (name.as_str(), "")).collect();
    serde_json::to_string(&pairs).unwrap_or_else(|_| "[]".to_string())
}

/// 说明串累加（多处事实用 `；` 连接，避免后写覆盖前写）。
fn append_note(note: &mut String, extra: &str) {
    if !note.is_empty() {
        note.push('；');
    }
    note.push_str(extra);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wire_walk::WIRE_VARINT;

    // ---- 名字清洗（2026-10-23 实机：0x3bc 名字带零宽字符 ⇒ 全名匹配必失败）----

    /// 实机日志原样复现：`petName=​​霹雳迪迪`（名头两个零宽符）。
    #[test]
    fn printable_name_strips_invisible_format_chars() {
        // 零宽空格 + BOM 前缀：清洗后应等于裸名（精确匹配/搜索的期望输入）。
        let raw = "\u{200B}\u{FEFF}霹雳迪迪".as_bytes();
        assert_eq!(printable_name(raw).as_deref(), Some("霹雳迪迪"));
        // 名中混入（不止前缀）：同样剥离。
        assert_eq!(printable_name("加油\u{200D}蟹".as_bytes()).as_deref(), Some("加油蟹"));
        // 双向控制符（界面文字方向伪装）：剥离。
        assert_eq!(printable_name("\u{202E}青霜".as_bytes()).as_deref(), Some("青霜"));
        // 正常名字不动一个字节。
        assert_eq!(printable_name("水灵".as_bytes()).as_deref(), Some("水灵"));
        // 整名皆隐形字符 ⇒ None（视为不可取名，丢弃计数）。
        assert_eq!(printable_name("\u{200B}\u{FEFF}".as_bytes()), None);
    }

    // ---- 合成载荷构造（与实测字段路径同形）----

    fn varint(mut value: u64) -> Vec<u8> {
        let mut out = Vec::new();
        loop {
            let byte = (value & 0x7f) as u8;
            value >>= 7;
            if value == 0 {
                out.push(byte);
                return out;
            }
            out.push(byte | 0x80);
        }
    }

    fn f_varint(field_no: u32, value: u64) -> Vec<u8> {
        let mut out = varint(((field_no as u64) << 3) | WIRE_VARINT as u64);
        out.extend(varint(value));
        out
    }

    fn f_bytes(field_no: u32, body: &[u8]) -> Vec<u8> {
        let mut out = varint(((field_no as u64) << 3) | WIRE_LENGTH_DELIMITED as u64);
        out.extend(varint(body.len() as u64));
        out.extend_from_slice(body);
        out
    }

    /// 单只精灵块 `f6.<side>.2.2`：`.1` 实体 ID / `.2` 配置 ID / `.3` 名字 / `.5` 序号。
    fn member(name: &[u8]) -> Vec<u8> {
        let mut out = f_bytes(1, &varint(2_197_815_494));
        out.extend(f_bytes(2, &varint(20_000_000)));
        out.extend(f_bytes(3, name));
        out.extend(f_bytes(5, &varint(0)));
        out
    }

    /// 一侧 `f6.<side>`：`.1` 玩家本体块（不参与抽名）/ `.2` 精灵块列表容器。
    fn side(names: &[&[u8]]) -> Vec<u8> {
        let mut list = Vec::new();
        for name in names {
            list.extend(f_bytes(LINEUP_FIELD_MEMBER, &member(name)));
        }
        let mut out = f_bytes(1, &varint(604_988_215));
        out.extend(f_bytes(LINEUP_FIELD_MEMBER_LIST, &list));
        out
    }

    /// 完整 `0x1316` 帧体：`f1` 子型 / `f4` 时间戳 / `f6` 实体块（含双方 + 镜像块）。
    fn payload(my: &[&[u8]], enemy: &[&[u8]]) -> Vec<u8> {
        let mut inner = f_bytes(LINEUP_FIELD_MY_SIDE, &side(my));
        inner.extend(f_bytes(LINEUP_FIELD_ENEMY_SIDE, &side(enemy)));
        // 镜像块 `f6.20`：同形含名字，本模块不得从中取（防重复计数）。
        inner.extend(f_bytes(20, &f_bytes(3, &f_bytes(2, "镜像名".as_bytes()))));

        let mut out = f_varint(1, 22);
        out.extend(f_varint(2, 1));
        out.extend(f_varint(3, 0));
        out.extend(f_varint(4, 1_789_569_937_601));
        out.extend(f_bytes(LINEUP_FIELD_ENTITY, &inner));
        out
    }

    #[test]
    fn extracts_both_sides_from_snapshot() {
        let bytes = payload(&["寂灭骨龙".as_bytes(), "水灵".as_bytes()], &["冰钻布鲁斯".as_bytes()]);
        let snapshot = extract_lineup_snapshot(&bytes, Some(LINEUP_MSG_TYPE));
        assert!(snapshot.applicable);
        assert!(snapshot.walk_exact);
        assert_eq!(snapshot.note, "");
        assert_eq!(snapshot.my_pets, vec!["寂灭骨龙".to_string(), "水灵".to_string()]);
        assert_eq!(snapshot.enemy_pets, vec!["冰钻布鲁斯".to_string()]);
    }

    #[test]
    fn ignores_mirror_block() {
        let bytes = payload(&[], &[]);
        let snapshot = extract_lineup_snapshot(&bytes, Some(LINEUP_MSG_TYPE));
        assert!(snapshot.walk_exact);
        assert!(snapshot.my_pets.is_empty());
        assert!(snapshot.enemy_pets.is_empty());
    }

    #[test]
    fn not_applicable_when_msg_type_differs() {
        let bytes = payload(&[b"A"], &[b"B"]);
        for msg_type in [Some(0x1314u16), None] {
            let snapshot = extract_lineup_snapshot(&bytes, msg_type);
            assert!(!snapshot.applicable);
            assert!(snapshot.my_pets.is_empty() && snapshot.enemy_pets.is_empty());
            assert!(!snapshot.note.is_empty());
        }
    }

    #[test]
    fn walk_stop_is_reported_but_names_kept() {
        let mut bytes = payload(&[b"A"], &[b"B"]);
        bytes.push(0xff); // 尾部残 tag ⇒ 走查原地停住
        let snapshot = extract_lineup_snapshot(&bytes, Some(LINEUP_MSG_TYPE));
        assert!(snapshot.applicable);
        assert!(!snapshot.walk_exact);
        assert!(snapshot.note.contains("未收尾"));
        assert_eq!(snapshot.my_pets, vec!["A".to_string()]);
        assert_eq!(snapshot.enemy_pets, vec!["B".to_string()]);
    }

    #[test]
    fn drops_empty_and_non_utf8_names() {
        let bytes = payload(&[b"", b"\xff\xfe", b"A"], &[]);
        let snapshot = extract_lineup_snapshot(&bytes, Some(LINEUP_MSG_TYPE));
        assert_eq!(snapshot.my_pets, vec!["A".to_string()]);
        assert!(snapshot.note.contains("丢弃 2 条"));
    }

    #[test]
    fn empty_payload_is_exact_and_empty() {
        let snapshot = extract_lineup_snapshot(&[], Some(LINEUP_MSG_TYPE));
        assert!(snapshot.applicable);
        assert!(snapshot.walk_exact);
        assert_eq!(snapshot.note, "");
        assert!(snapshot.my_pets.is_empty() && snapshot.enemy_pets.is_empty());
    }

    #[test]
    fn whitelist_json_matches_ffi_contract() {
        let bytes = payload(&["寂灭骨龙".as_bytes()], &[]);
        let snapshot = extract_lineup_snapshot(&bytes, Some(LINEUP_MSG_TYPE));
        assert_eq!(snapshot.my_whitelist_json(), r#"[["寂灭骨龙",""]]"#);
        // 空阵容 ⇒ `[]`（FFI 侧语义 = 全量匹配，向后兼容）。
        assert_eq!(snapshot.enemy_whitelist_json(), "[]");
    }
}
