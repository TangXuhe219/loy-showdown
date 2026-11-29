//! TGCP internal header 定界（E-06）：把解密后的 plaintext 切成「header + payload 原文」。
//!
//! 规范依据：`协议数据提取真值回路_实施规范_v1.md` §4.2 步骤 3（「TGCP internal header 字段表定稿」）
//! 与 §7.1 验收行 E-06。移植来源：`tools/protocol/tgcp.py`（按 ADR-014 Q1 / ADR-040 §3.3 路线 B
//! 独立重写）。
//!
//! ---------------------------------------------------------------------------
//! 职责边界（与相邻验收行的分工，禁止越界）
//! ---------------------------------------------------------------------------
//!
//! - **E-04 / E-05（`crypto`）**：`0x4013` body → AES-CBC 解密 → plaintext + TSF4G trailer 校验。
//! - **E-06（本模块）**：plaintext → header 定界（**s2c 10 字节 / c2s 14 字节**）→ payload 原文保留。
//! - **E-07（未实现）**：payload 区分段规则未解（从 offset 起走 protobuf wire 恰好走到 `len-6`
//!   仅 42/632（s2c）、36/271（c2s））⇒ 本模块**不做任何 protobuf 解释、不对 payload 内部结构
//!   下结论**，只把字节原样交给下游。
//!
//! ---------------------------------------------------------------------------
//! 字段表（实测口径，与 `crypto` 模块 / 规范 §4.2 步骤 3 同源）
//! ---------------------------------------------------------------------------
//!
//! **s2c header = 10 字节**（632 帧零反例；162036 227/227）：
//!
//! ```text
//! [0:2]   00 00（恒定）            组内恒定 16/16 组
//! [2:4]   消息类型 BE u16          分组依据（85 组）
//! [4:6]   55 aa（恒定）            2 字节扫描 100%
//! [6:10]  00 00 00 00（510/632）或 1..23 小整数（122 帧，多在大帧）
//!         **非全局计数器**（仅 0x1896 组步长 1 = 42/45；0x0414 225 帧全 0）
//! payload 起于 [10]
//! ```
//!
//! **c2s header = 14 字节**（271 帧）：
//!
//! ```text
//! [0:2]   未定（已证伪：非 TCP 绝对序号低 16 位、非 len(T)、非 CRC16）
//! [2:4]   消息类型 BE u16
//! [4:6]   0x10 + 会话相关字节（[4] 跨会话恒 0x10；[5] 随会话变 ⇒ 非全局魔数）
//! [6:8]   对侧 s2c 消息类型 − 1（217/271 命中；对照「同值」0/271）
//! [8:10]  93 a8 魔数（254/271 = 94%）
//! [10:14] 00 00 00 XX 计数（随 TCP 绝对序号递增 121/270，范围 [0,122]）
//! payload 起于 [14]
//! ```
//!
//! **已知例外帧（c2s，实测 len=32 且无 `93 a8`）**：`0x0040`（整帧恒定、纯头无载荷）与 `0xD368`
//! ——两类的 `[4] != 0x10` 与「缺 `93 a8`」完全重合。⇒ `93 a8` **不是 c2s 硬性魔数**，本模块须
//! 容纳该例外：不为它们硬编码字段偏移，只据「c2s 判据未通过 + 消息类型命中例外表」贴标签，其余
//! 字段原样上报（L1-019）。
//!
//! ---------------------------------------------------------------------------
//! 设计纪律（L1-019）
//! ---------------------------------------------------------------------------
//!
//! - **payload 原文保留**：已解析时 payload = `plaintext[header_len..]`（**含尾部 `tsf4g`
//!   trailer**），本模块不剥离 trailer（E-05 只做校验）、不解释 protobuf（E-07）。
//! - **不猜方向**：`Direction::Unknown` 时按「试 s2c 判据 → 否则试 c2s 判据」**显式判定并记录所用
//!   判据**；两者皆不中 → `TgcpStatus::Unparsed`（`header_len = 0`，payload = 整段 plaintext，
//!   **不切分、不丢字节**），**禁止静默套用某一方向**。
//! - **长度不足即拒绝**：方向已显式给定但明文短于该方向 header 长度 → 同样 `Unparsed` 并记原因，
//!   **不补齐、不猜长度**。
//! - **未知语义不解释**：`[0:2]`（c2s）、`[5]`（会话字节）、`[6:10]`（s2c）等只作**原值上报**。
//! - **参数错误无需以 `Unparsed` 掩盖**：Python 侧非法的 `direction` 字符串在本 crate 由
//!   `Direction` 枚举从类型上消解（不存在该错误路径），而非以「未解析」冒充。
//!
//! 统计聚合的**并列排序口径**：Python 侧 `Counter.most_common()` 的并列项顺序取决于插入顺序
//! （跨运行不稳定）；本 crate 统一为「次数降序 → 契约取值/数值升序」的确定性口径，属收紧而非改义。

use std::collections::BTreeMap;

use crate::crypto::{S2C_HEAD_PREFIX, S2C_MAGIC};
use crate::direction::Direction;

// ---- header 定界（实测：两方向长度不同，必须分开解析）----

/// s2c internal header = 10 字节（632 帧零反例；162036 227/227）。
pub const S2C_HEADER_LEN: usize = 10;

/// c2s internal header = 14 字节（271 帧；含 `0x0040` / `0xD368` 例外）。
pub const C2S_HEADER_LEN: usize = 14;

/// c2s 判据之一：`T[4]` 跨会话恒为 `0x10`（`T[5]` 随会话变，非全局魔数）。
pub const C2S_SESSION_PREFIX: u8 = 0x10;

/// c2s 判据之二：`T[8:10]` 为 `93 a8` 魔数（254/271 = 94%；例外帧无此魔数）。
pub const C2S_MAGIC: &[u8; 2] = b"\x93\xa8";

/// protobuf wire type 合法集（0=varint / 1=64bit / 2=length-delimited / 5=32bit）。
pub const TAG_WIRE_TYPES: [u8; 4] = [0, 1, 2, 5];

/// 已知例外帧（c2s）消息类型 → 标签：**只作标签，不携带字段偏移断言**（L1-019）。
pub const EXCEPTION_MSG_TYPES: &[(u16, &str)] = &[
    (
        0x0040,
        "例外 0x0040（无 93 a8、[4]!=0x10；实测纯头无载荷样本）",
    ),
    (0xD368, "例外 0xD368（无 93 a8、[4]!=0x10；实测纯头样本）"),
];

// ---- 解析状态 ----

/// header 定界状态（对应 Python `STATUS_PARSED` / `STATUS_UNPARSED`）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum TgcpStatus {
    /// 已定界（`header_len` > 0）。
    Parsed,
    /// 未定界：`header_len = 0`、`raw` 为空、字段全 `None`，由 `reason` 说明原因。
    Unparsed,
}

impl TgcpStatus {
    /// 契约取值（与 Python 侧字符串同义，改则升版本）。
    pub fn code(self) -> &'static str {
        match self {
            TgcpStatus::Parsed => "parsed",
            TgcpStatus::Unparsed => "unparsed",
        }
    }

    /// 中文标签（仅用于诊断输出，不参与契约比对）。
    pub fn label(self) -> &'static str {
        match self {
            TgcpStatus::Parsed => "已解析",
            TgcpStatus::Unparsed => "未解析",
        }
    }

    /// 契约取值 → 枚举；非法取值返回 `None`（**不用默认值兜底**，L1-019）。
    pub fn from_code(code: &str) -> Option<TgcpStatus> {
        match code {
            "parsed" => Some(TgcpStatus::Parsed),
            "unparsed" => Some(TgcpStatus::Unparsed),
            _ => None,
        }
    }
}

/// 判定所用判据（未知方向时**必须记录「凭什么判定的」**，禁止无记录套用某一方向）。
///
/// 变体声明顺序 = 并列排序时的确定性次序（见模块说明）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Criteria {
    /// 调用方已显式给定方向。
    Explicit,
    /// `T[0:2] = 00 00` 且 `T[4:6] = 55 aa`。
    S2c,
    /// `T[4] == 0x10` 且 `T[8:10] = 93 a8`。
    C2s,
    /// 两向判据皆不中。
    None,
}

impl Criteria {
    /// 原值上报口径（与 Python 侧判据串**逐字一致**，供跨工具输出比对；改则升版本）。
    pub fn code(self) -> &'static str {
        match self {
            Criteria::Explicit => "direction-explicit（调用方给定方向）",
            Criteria::S2c => "s2c_crit（T[0:2]=00 00 + T[4:6]=55 aa）",
            Criteria::C2s => "c2s_crit（T[4]==0x10 + T[8:10]=93 a8）",
            Criteria::None => "none（两向判据皆不中）",
        }
    }
}

// ---- 判据函数 ----

/// payload 首字节是否「像 protobuf tag」（field number ≥ 1 且 wire type ∈ {0,1,2,5}）。
///
/// **这是观测标记，不是判定依据**（payload 分段规则属 E-07，未解）。payload 为空时返回 `None`
/// ——不填 `false`，避免把「无字节」与「有字节但不像 tag」混为一谈（如实区分，L1-019）。
pub fn payload_head_looks_like_tag(payload: &[u8]) -> Option<bool> {
    let first = *payload.first()?;
    Some((first >> 3) >= 1 && TAG_WIRE_TYPES.contains(&(first & 0x07)))
}

/// s2c 头判据：`T[0:2] = 00 00` 且 `T[4:6] = 55 aa`（实测零反例）。
pub fn s2c_criteria_ok(plaintext: &[u8]) -> bool {
    plaintext.len() >= S2C_HEADER_LEN
        && &plaintext[..2] == S2C_HEAD_PREFIX.as_slice()
        && &plaintext[4..6] == S2C_MAGIC.as_slice()
}

/// c2s 头判据：`T[4] = 0x10` 且 `T[8:10] = 93 a8`（254/271、68/81；例外见 [`EXCEPTION_MSG_TYPES`]）。
pub fn c2s_criteria_ok(plaintext: &[u8]) -> bool {
    plaintext.len() >= C2S_HEADER_LEN
        && plaintext[4] == C2S_SESSION_PREFIX
        && &plaintext[8..10] == C2S_MAGIC.as_slice()
}

/// 已知例外帧标签查表（未收录 → `None`，**不兜造标签**）。
pub fn exception_label(msg_type: u16) -> Option<&'static str> {
    EXCEPTION_MSG_TYPES
        .iter()
        .find(|(value, _)| *value == msg_type)
        .map(|(_, label)| *label)
}

// ---- 单帧解析结果 ----

/// 一帧 TGCP internal header 的解析结果（**只描述定界与常量比对，不解释 payload 语义**）。
///
/// `status == Unparsed` 时：`header_len == 0`、`raw` 为空、字段属性全为 `None`，并由 `reason`
/// 说明未解析原因（长度不足 / 两向判据皆不中）——**不猜方向、不猜长度**（L1-019）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TgcpHeader {
    /// 定界状态。
    pub status: TgcpStatus,
    /// 采用的解析口径（s2c / c2s / unknown）。
    pub direction: Direction,
    /// 判定所用判据（未知方向必带；显式方向记 `Explicit`）。
    pub criteria: Criteria,
    /// 消费字节数（未解析为 0）。
    pub header_len: usize,
    /// header 原始字节（长度 = `header_len`）。
    pub raw: Vec<u8>,
    /// `T[2:4]` BE u16（两方向同位置）。
    pub msg_type: Option<u16>,
    /// 已知例外帧标签；非例外为 `None`。
    pub exception: Option<&'static str>,
    /// 未解析原因（已解析时为空串）。
    pub reason: String,
}

impl TgcpHeader {
    /// 是否已定界。
    pub fn is_parsed(&self) -> bool {
        self.status == TgcpStatus::Parsed
    }

    // ---- s2c 专属字段（header_len == 10 时才有值）----

    /// `T[0:2]`：实测恒 `00 00`。
    pub fn s2c_head_prefix(&self) -> Option<&[u8]> {
        (self.header_len == S2C_HEADER_LEN).then(|| &self.raw[..2])
    }

    /// `T[0:2]` 是否 `00 00`。
    pub fn s2c_head_prefix_ok(&self) -> Option<bool> {
        self.s2c_head_prefix()
            .map(|prefix| prefix == S2C_HEAD_PREFIX.as_slice())
    }

    /// `T[4:6]` 是否 `55 aa`。
    pub fn s2c_magic_ok(&self) -> Option<bool> {
        (self.header_len == S2C_HEADER_LEN)
            .then(|| &self.raw[4..6] == S2C_MAGIC.as_slice())
    }

    /// `T[6:10]`：`00 00 00 00`（510/632）或 1..23 小整数（122 帧）；**非全局计数器**。
    pub fn s2c_tail_u32(&self) -> Option<u32> {
        (self.header_len == S2C_HEADER_LEN).then(|| be_u32(&self.raw, 6))
    }

    // ---- c2s 专属字段（header_len == 14 时才有值）----

    /// `T[0:2]`：**语义未定**（非 TCP 序号低 16 位 / 非 `len(T)` / 非 CRC16，均已证伪）。
    pub fn c2s_field_0_2(&self) -> Option<&[u8]> {
        (self.header_len == C2S_HEADER_LEN).then(|| &self.raw[..2])
    }

    /// `T[4]` 是否 `0x10`（判据之一）。
    pub fn c2s_session_prefix_ok(&self) -> Option<bool> {
        (self.header_len == C2S_HEADER_LEN).then(|| self.raw[4] == C2S_SESSION_PREFIX)
    }

    /// `T[5]`：随会话变——只作原值上报。
    pub fn c2s_session_byte(&self) -> Option<u8> {
        (self.header_len == C2S_HEADER_LEN).then(|| self.raw[5])
    }

    /// `T[6:8]`：对侧 s2c 消息类型 − 1（217/271 命中；对照「同值」0/271）。
    pub fn c2s_peer_type_minus1(&self) -> Option<u16> {
        (self.header_len == C2S_HEADER_LEN).then(|| be_u16(&self.raw, 6))
    }

    /// `T[8:10]` 是否 `93 a8`（判据之二；已知例外帧为 `false`）。
    pub fn c2s_magic_ok(&self) -> Option<bool> {
        (self.header_len == C2S_HEADER_LEN)
            .then(|| &self.raw[8..10] == C2S_MAGIC.as_slice())
    }

    /// `T[10:14]`：`00 00 00 XX` 计数（随 TCP 绝对序号递增 121/270，范围 [0,122]）。
    pub fn c2s_count(&self) -> Option<u32> {
        (self.header_len == C2S_HEADER_LEN).then(|| be_u32(&self.raw, 10))
    }
}

fn be_u16(data: &[u8], offset: usize) -> u16 {
    u16::from_be_bytes([data[offset], data[offset + 1]])
}

fn be_u32(data: &[u8], offset: usize) -> u32 {
    u32::from_be_bytes([
        data[offset],
        data[offset + 1],
        data[offset + 2],
        data[offset + 3],
    ])
}

// ---- 解析 ----

/// 按已定方向切出 header（**方向必须是 s2c / c2s**，长度由调用方保证）。
fn parsed(plaintext: &[u8], direction: Direction, criteria: Criteria) -> TgcpHeader {
    let header_len = if direction == Direction::S2c {
        S2C_HEADER_LEN
    } else {
        C2S_HEADER_LEN
    };
    let msg_type = be_u16(plaintext, 2);
    TgcpHeader {
        status: TgcpStatus::Parsed,
        direction,
        criteria,
        header_len,
        raw: plaintext[..header_len].to_vec(),
        msg_type: Some(msg_type),
        exception: (direction == Direction::C2s)
            .then(|| exception_label(msg_type))
            .flatten(),
        reason: String::new(),
    }
}

/// 如实记录「未解析」：不填任何猜测字段（L1-019）。
fn unparsed(direction: Direction, criteria: Criteria, reason: String) -> TgcpHeader {
    TgcpHeader {
        status: TgcpStatus::Unparsed,
        direction,
        criteria,
        header_len: 0,
        raw: Vec::new(),
        msg_type: None,
        exception: None,
        reason,
    }
}

/// E-06：把解密后的 plaintext 切成 `(header, payload)`；payload **原样返回、零拷贝、不做 protobuf 解释**。
///
/// 口径（规范 §4.2 步骤 3「E-06 实现口径」）：
/// 1. `Direction::S2c` → 取 10 字节 header；
/// 2. `Direction::C2s` → 取 14 字节 header；
/// 3. `Direction::Unknown` → **不猜**：先试 s2c 判据，不中再试 c2s 判据，**记录所用判据**；
///    两者皆不中 → `Unparsed`（`header_len = 0`，payload = 整段 plaintext，**不切分**）；
/// 4. 方向已显式给定但明文长度不足该方向 header → 同样 `Unparsed` 并记原因（**不补齐、不猜**）。
///
/// 已解析时 payload = `plaintext[header_len..]`（**含尾部 `tsf4g` trailer**）——按规范「保留 payload
/// 原文」，本模块既不剥 trailer（E-05 只做校验）也不解释其结构（E-07）。
///
/// 未解析时 payload = 整段 `plaintext`（不丢字节；调用方须据 `status` 判定，不得当作切分结果）。
pub fn parse_tgcp_header(plaintext: &[u8], direction: Direction) -> (TgcpHeader, &[u8]) {
    match direction {
        Direction::S2c => {
            if plaintext.len() < S2C_HEADER_LEN {
                return (
                    unparsed(
                        direction,
                        Criteria::Explicit,
                        format!(
                            "长度不足（{} < {} 字节），不补齐、不猜",
                            plaintext.len(),
                            S2C_HEADER_LEN
                        ),
                    ),
                    plaintext,
                );
            }
            (
                parsed(plaintext, Direction::S2c, Criteria::Explicit),
                &plaintext[S2C_HEADER_LEN..],
            )
        }
        Direction::C2s => {
            if plaintext.len() < C2S_HEADER_LEN {
                return (
                    unparsed(
                        direction,
                        Criteria::Explicit,
                        format!(
                            "长度不足（{} < {} 字节），不补齐、不猜",
                            plaintext.len(),
                            C2S_HEADER_LEN
                        ),
                    ),
                    plaintext,
                );
            }
            (
                parsed(plaintext, Direction::C2s, Criteria::Explicit),
                &plaintext[C2S_HEADER_LEN..],
            )
        }
        Direction::Unknown => {
            let (header_direction, criteria) = if s2c_criteria_ok(plaintext) {
                (Direction::S2c, Criteria::S2c)
            } else if c2s_criteria_ok(plaintext) {
                (Direction::C2s, Criteria::C2s)
            } else {
                return (
                    unparsed(
                        Direction::Unknown,
                        Criteria::None,
                        "s2c 判据与 c2s 判据皆不中，禁止静默套用某一方向（L1-019）".to_string(),
                    ),
                    plaintext,
                );
            };
            let header = parsed(plaintext, header_direction, criteria);
            let header_len = header.header_len;
            (header, &plaintext[header_len..])
        }
    }
}

// ---- 统计聚合（按方向分别计数；纯数据，不做打印）----

/// 某一方向上的 header 解析统计（**如实计数，禁止用 0 冒充未知**）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct HeaderTally {
    /// 该方向参与解析的帧数（已解密）。
    pub frames: usize,
    /// 未解析帧数。
    pub unparsed: usize,
    /// 判据分布（键 = 判据契约取值）。
    pub by_criteria: BTreeMap<Criteria, usize>,
    /// 消息类型 `T[2:4]`（BE u16）分布。
    pub msg_types: BTreeMap<u16, usize>,
    /// 已知例外帧标签分布。
    pub exceptions: BTreeMap<&'static str, usize>,
    /// s2c `T[0:2] = 00 00` 命中帧数。
    pub s2c_prefix_ok: usize,
    /// s2c `T[4:6] = 55 aa` 命中帧数。
    pub s2c_magic_ok: usize,
    /// c2s `T[4] = 0x10` 命中帧数。
    pub c2s_prefix_ok: usize,
    /// c2s `T[8:10] = 93 a8` 命中帧数。
    pub c2s_magic_ok: usize,
    /// payload 为空字节的帧数（`payload_head_looks_like_tag` 返回 `None`）。
    pub payload_empty: usize,
    /// payload 首字节不像 protobuf tag 的帧数。
    pub payload_non_tag: usize,
}

impl HeaderTally {
    /// 已解析帧数（= 帧数 − 未解析）。
    pub fn parsed(&self) -> usize {
        self.frames - self.unparsed
    }

    /// 累加一帧。
    pub fn add(&mut self, header: &TgcpHeader, payload: &[u8]) {
        self.frames += 1;
        *self.by_criteria.entry(header.criteria).or_insert(0) += 1;
        if !header.is_parsed() {
            self.unparsed += 1;
            return;
        }
        if let Some(msg_type) = header.msg_type {
            *self.msg_types.entry(msg_type).or_insert(0) += 1;
        }
        if let Some(label) = header.exception {
            *self.exceptions.entry(label).or_insert(0) += 1;
        }
        if header.s2c_head_prefix_ok() == Some(true) {
            self.s2c_prefix_ok += 1;
        }
        if header.s2c_magic_ok() == Some(true) {
            self.s2c_magic_ok += 1;
        }
        if header.c2s_session_prefix_ok() == Some(true) {
            self.c2s_prefix_ok += 1;
        }
        if header.c2s_magic_ok() == Some(true) {
            self.c2s_magic_ok += 1;
        }
        match payload_head_looks_like_tag(payload) {
            None => self.payload_empty += 1,
            Some(false) => self.payload_non_tag += 1,
            Some(true) => {}
        }
    }

    /// 给诊断输出的一组明细行（原值上报，不含语义结论）。
    pub fn detail_lines(&self) -> Vec<String> {
        let parsed = self.parsed();
        let mut lines = Vec::new();
        lines.push(format!(
            "帧数={}  已解析={}  未解析={}",
            self.frames, parsed, self.unparsed
        ));
        lines.push(format!("判据：{}", join_counts_by_criteria(&self.by_criteria)));
        if !self.msg_types.is_empty() {
            let mut top = join_counts_by_u16(&self.msg_types, 6, |value| {
                format!("0x{value:04X}")
            });
            if self.msg_types.len() > 6 {
                top.push_str(&format!("  …（共 {} 种消息类型）", self.msg_types.len()));
            }
            lines.push(format!("消息类型 T[2:4]（BE u16）：{top}"));
        }
        if !self.exceptions.is_empty() {
            let items: Vec<(&&'static str, &usize)> = sorted_by_count(&self.exceptions);
            lines.push(format!(
                "已知例外帧（实测无 93 a8）：{}",
                items
                    .iter()
                    .map(|(label, count)| format!("{label}={count}"))
                    .collect::<Vec<_>>()
                    .join("  ")
            ));
        }
        if self.s2c_prefix_ok != 0 || self.s2c_magic_ok != 0 {
            lines.push(format!(
                "s2c 判据复核：T[0:2]=00 00 {}/{}  T[4:6]=55 aa {}/{}",
                self.s2c_prefix_ok, parsed, self.s2c_magic_ok, parsed
            ));
        }
        if self.c2s_prefix_ok != 0 || self.c2s_magic_ok != 0 {
            lines.push(format!(
                "c2s 判据复核：T[4]=0x10 {}/{}  T[8:10]=93 a8 {}/{}",
                self.c2s_prefix_ok, parsed, self.c2s_magic_ok, parsed
            ));
        }
        if self.payload_empty != 0 || self.payload_non_tag != 0 {
            lines.push(format!(
                "payload 观测（不构成判定，分段规则属 E-07）：空载荷={}  首字节非 protobuf tag={}",
                self.payload_empty, self.payload_non_tag
            ));
        }
        lines
    }
}

/// 三个方向标签 → 空统计（调用方按帧方向累加）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct HeaderTallies {
    /// 客户端 → 服务端。
    pub c2s: HeaderTally,
    /// 服务端 → 客户端。
    pub s2c: HeaderTally,
    /// 方向未知。
    pub unknown: HeaderTally,
}

impl HeaderTallies {
    /// 三个方向的空统计。
    pub fn new() -> HeaderTallies {
        HeaderTallies::default()
    }

    /// 按方向取统计（只读）。
    pub fn tally(&self, direction: Direction) -> &HeaderTally {
        match direction {
            Direction::C2s => &self.c2s,
            Direction::S2c => &self.s2c,
            Direction::Unknown => &self.unknown,
        }
    }

    /// 按方向取统计（可变，供累加）。
    pub fn tally_mut(&mut self, direction: Direction) -> &mut HeaderTally {
        match direction {
            Direction::C2s => &mut self.c2s,
            Direction::S2c => &mut self.s2c,
            Direction::Unknown => &mut self.unknown,
        }
    }
}

// ---- 并列排序助手（统一「次数降序 → 键升序」，见模块说明）----

/// 通用：按（次数降序，键升序）产出引用对。
fn sorted_by_count<'a, K: Ord>(counts: &'a BTreeMap<K, usize>) -> Vec<(&'a K, &'a usize)> {
    let mut items: Vec<(&K, &usize)> = counts.iter().collect();
    items.sort_by(|left, right| right.1.cmp(left.1).then(left.0.cmp(right.0)));
    items
}

/// 判据分布：`判据契约取值=次数`。
fn join_counts_by_criteria(counts: &BTreeMap<Criteria, usize>) -> String {
    sorted_by_count(counts)
        .iter()
        .map(|(criteria, count)| format!("{}={count}", criteria.code()))
        .collect::<Vec<_>>()
        .join("  ")
}

/// 数值键分布：按 `render` 格式化键，取前 `limit` 项。
fn join_counts_by_u16<F: Fn(u16) -> String>(
    counts: &BTreeMap<u16, usize>,
    limit: usize,
    render: F,
) -> String {
    sorted_by_count(counts)
        .iter()
        .take(limit)
        .map(|(value, count)| format!("{}={count}", render(**value)))
        .collect::<Vec<_>>()
        .join("  ")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::crypto::TRAILER;

    fn s2c_plaintext(msg_type: u16, tail_u32: u32, payload: &[u8]) -> Vec<u8> {
        let mut data = vec![0x00, 0x00];
        data.extend_from_slice(&msg_type.to_be_bytes());
        data.extend_from_slice(S2C_MAGIC);
        data.extend_from_slice(&tail_u32.to_be_bytes());
        data.extend_from_slice(payload);
        data
    }

    fn c2s_plaintext(msg_type: u16, session_byte: u8, peer_minus1: u16, count: u32) -> Vec<u8> {
        let mut data = vec![0xAB, 0xCD];
        data.extend_from_slice(&msg_type.to_be_bytes());
        data.push(C2S_SESSION_PREFIX);
        data.push(session_byte);
        data.extend_from_slice(&peer_minus1.to_be_bytes());
        data.extend_from_slice(C2S_MAGIC);
        data.extend_from_slice(&count.to_be_bytes());
        data
    }

    #[test]
    fn explicit_s2c_takes_ten_bytes_and_keeps_payload_verbatim() {
        let mut payload = vec![0x08, 0x01, 0x12, 0x03, 0xAA, 0xBB, 0xCC];
        payload.extend_from_slice(TRAILER);
        payload.push(0x00);
        let plaintext = s2c_plaintext(0x1896, 0, &payload);

        let (header, rest) = parse_tgcp_header(&plaintext, Direction::S2c);
        assert_eq!(header.status, TgcpStatus::Parsed);
        assert!(header.is_parsed());
        assert_eq!(header.direction, Direction::S2c);
        assert_eq!(header.criteria, Criteria::Explicit);
        assert_eq!(header.header_len, S2C_HEADER_LEN);
        assert_eq!(header.raw, plaintext[..S2C_HEADER_LEN]);
        assert_eq!(header.msg_type, Some(0x1896));
        assert_eq!(header.exception, None);
        assert_eq!(header.reason, "");
        assert_eq!(header.s2c_head_prefix(), Some(&[0x00u8, 0x00][..]));
        assert_eq!(header.s2c_head_prefix_ok(), Some(true));
        assert_eq!(header.s2c_magic_ok(), Some(true));
        assert_eq!(header.s2c_tail_u32(), Some(0));
        // s2c 专属字段对 c2s 口径不得给值
        assert_eq!(header.c2s_count(), None);
        // payload 原样（含尾部 trailer，不剥离）
        assert_eq!(rest, payload.as_slice());
    }

    #[test]
    fn explicit_c2s_takes_fourteen_bytes_and_reports_raw_fields() {
        let mut payload = vec![0x0A, 0x02, 0x01, 0x02];
        payload.extend_from_slice(TRAILER);
        payload.push(0x07);
        let mut plaintext = c2s_plaintext(0x2001, 0xE6, 0x1895, 121);
        plaintext.extend_from_slice(&payload);

        let (header, rest) = parse_tgcp_header(&plaintext, Direction::C2s);
        assert!(header.is_parsed());
        assert_eq!(header.direction, Direction::C2s);
        assert_eq!(header.criteria, Criteria::Explicit);
        assert_eq!(header.header_len, C2S_HEADER_LEN);
        assert_eq!(header.msg_type, Some(0x2001));
        assert_eq!(header.c2s_field_0_2(), Some(&[0xABu8, 0xCD][..]));
        assert_eq!(header.c2s_session_prefix_ok(), Some(true));
        assert_eq!(header.c2s_session_byte(), Some(0xE6));
        assert_eq!(header.c2s_peer_type_minus1(), Some(0x1895));
        assert_eq!(header.c2s_magic_ok(), Some(true));
        assert_eq!(header.c2s_count(), Some(121));
        // c2s 专属字段对 s2c 口径不得给值
        assert_eq!(header.s2c_tail_u32(), None);
        assert_eq!(rest, payload.as_slice());
    }

    #[test]
    fn short_plaintext_is_unparsed_without_padding_and_payload_not_split() {
        let plaintext = vec![0x00, 0x00, 0x18, 0x96, 0x55];

        let (header, rest) = parse_tgcp_header(&plaintext, Direction::S2c);
        assert_eq!(header.status, TgcpStatus::Unparsed);
        assert!(!header.is_parsed());
        assert_eq!(header.criteria, Criteria::Explicit);
        assert_eq!(header.header_len, 0);
        assert!(header.raw.is_empty());
        assert_eq!(header.msg_type, None);
        assert_eq!(header.exception, None);
        assert_eq!(header.reason, "长度不足（5 < 10 字节），不补齐、不猜");
        assert_eq!(rest, plaintext.as_slice());

        let (header, rest) = parse_tgcp_header(&plaintext, Direction::C2s);
        assert_eq!(header.reason, "长度不足（5 < 14 字节），不补齐、不猜");
        assert_eq!(rest, plaintext.as_slice());
    }

    #[test]
    fn unknown_direction_uses_explicit_criteria_and_never_guesses() {
        // s2c 判据命中
        let s2c = s2c_plaintext(0x2002, 3, &[0x08, 0x01]);
        let (header, rest) = parse_tgcp_header(&s2c, Direction::Unknown);
        assert_eq!(header.direction, Direction::S2c);
        assert_eq!(header.criteria, Criteria::S2c);
        assert_eq!(header.header_len, S2C_HEADER_LEN);
        assert_eq!(rest, &s2c[S2C_HEADER_LEN..]);

        // c2s 判据命中（c2s 明文不含 s2c 判据）
        let c2s = c2s_plaintext(0x2001, 0x44, 0x1895, 7);
        let (header, rest) = parse_tgcp_header(&c2s, Direction::Unknown);
        assert_eq!(header.direction, Direction::C2s);
        assert_eq!(header.criteria, Criteria::C2s);
        assert_eq!(header.header_len, C2S_HEADER_LEN);
        assert_eq!(rest, &c2s[C2S_HEADER_LEN..]);

        // 两向判据皆不中 → 不切分、不丢字节
        let neither = vec![0x11u8; 32];
        let (header, rest) = parse_tgcp_header(&neither, Direction::Unknown);
        assert_eq!(header.status, TgcpStatus::Unparsed);
        assert_eq!(header.direction, Direction::Unknown);
        assert_eq!(header.criteria, Criteria::None);
        assert_eq!(header.header_len, 0);
        assert_eq!(
            header.reason,
            "s2c 判据与 c2s 判据皆不中，禁止静默套用某一方向（L1-019）"
        );
        assert_eq!(rest, neither.as_slice());
    }

    #[test]
    fn exception_frames_are_labelled_only_when_c2s_is_explicit() {
        // 例外帧无 c2s 魔数 ⇒ 未知方向上判据不中、只能显式按 c2s 解析
        let mut plaintext = vec![0x00, 0x00, 0x00, 0x40];
        plaintext.extend_from_slice(&[0x00u8; C2S_HEADER_LEN - 4]);
        plaintext.extend_from_slice(TRAILER);
        plaintext.push(0x00);

        let (header, _) = parse_tgcp_header(&plaintext, Direction::Unknown);
        assert_eq!(header.status, TgcpStatus::Unparsed);
        assert_eq!(header.criteria, Criteria::None);

        let (header, _) = parse_tgcp_header(&plaintext, Direction::C2s);
        assert!(header.is_parsed());
        assert_eq!(header.c2s_magic_ok(), Some(false));
        assert_eq!(header.c2s_session_prefix_ok(), Some(false));
        assert_eq!(header.exception, exception_label(0x0040));

        let (header, _) = parse_tgcp_header(&plaintext, Direction::S2c);
        assert_eq!(header.exception, None, "例外标签只在 c2s 口径下给出");
    }

    #[test]
    fn payload_head_tag_marker_distinguishes_empty_from_non_tag() {
        assert_eq!(payload_head_looks_like_tag(&[]), None);
        assert_eq!(payload_head_looks_like_tag(&[0x08]), Some(true));
        assert_eq!(payload_head_looks_like_tag(&[0x0A]), Some(true));
        assert_eq!(payload_head_looks_like_tag(&[0x0D]), Some(true));
        assert_eq!(payload_head_looks_like_tag(&[0x00]), Some(false));
        assert_eq!(payload_head_looks_like_tag(&[0x0B]), Some(false));
    }

    #[test]
    fn status_contract_codes_round_trip() {
        for status in [TgcpStatus::Parsed, TgcpStatus::Unparsed] {
            assert_eq!(TgcpStatus::from_code(status.code()), Some(status));
        }
        assert_eq!(TgcpStatus::from_code("PARSED"), None);
    }

    #[test]
    fn tally_counts_per_direction_and_reports_detail_lines() {
        let mut tallies = HeaderTallies::new();
        let s2c = s2c_plaintext(0x1896, 5, &[0x08, 0x01]);
        let (header, payload) = parse_tgcp_header(&s2c, Direction::S2c);
        tallies.tally_mut(Direction::S2c).add(&header, payload);

        let empty = s2c_plaintext(0x1896, 0, &[]);
        let (header, payload) = parse_tgcp_header(&empty, Direction::S2c);
        tallies.tally_mut(Direction::S2c).add(&header, payload);

        let c2s = c2s_plaintext(0x2001, 0xE6, 0x1895, 9);
        // 走「方向未知 → 判据判向」的真实链路，判据记为 Criteria::C2s
        let (header, payload) = parse_tgcp_header(&c2s, Direction::Unknown);
        assert_eq!(header.direction, Direction::C2s);
        tallies.tally_mut(Direction::C2s).add(&header, payload);

        let neither = vec![0x11u8; 32];
        let (header, payload) = parse_tgcp_header(&neither, Direction::Unknown);
        tallies.tally_mut(Direction::Unknown).add(&header, payload);

        let s2c_tally = tallies.tally(Direction::S2c);
        assert_eq!(s2c_tally.frames, 2);
        assert_eq!(s2c_tally.parsed(), 2);
        assert_eq!(s2c_tally.unparsed, 0);
        assert_eq!(s2c_tally.by_criteria.get(&Criteria::Explicit), Some(&2));
        assert_eq!(s2c_tally.msg_types.get(&0x1896), Some(&2));
        assert_eq!(s2c_tally.s2c_prefix_ok, 2);
        assert_eq!(s2c_tally.s2c_magic_ok, 2);
        assert_eq!(s2c_tally.c2s_prefix_ok, 0, "s2c 帧不得计入 c2s 判据");
        assert_eq!(s2c_tally.payload_empty, 1);
        assert_eq!(s2c_tally.payload_non_tag, 0);

        let c2s_tally = tallies.tally(Direction::C2s);
        assert_eq!(c2s_tally.msg_types.get(&0x2001), Some(&1));
        assert_eq!(c2s_tally.c2s_prefix_ok, 1);
        assert_eq!(c2s_tally.c2s_magic_ok, 1);
        assert_eq!(c2s_tally.s2c_prefix_ok, 0, "c2s 帧不得计入 s2c 判据");

        let unknown_tally = tallies.tally(Direction::Unknown);
        assert_eq!(unknown_tally.frames, 1);
        assert_eq!(unknown_tally.unparsed, 1);
        assert_eq!(unknown_tally.parsed(), 0);
        assert_eq!(unknown_tally.by_criteria.get(&Criteria::None), Some(&1));
        assert!(unknown_tally.msg_types.is_empty());

        let lines = c2s_tally.detail_lines();
        assert_eq!(lines[0], "帧数=1  已解析=1  未解析=0");
        assert!(lines[1].contains("c2s_crit（T[4]==0x10 + T[8:10]=93 a8）=1"));
        assert_eq!(lines[2], "消息类型 T[2:4]（BE u16）：0x2001=1");
        assert!(lines[3].contains("c2s 判据复核：T[4]=0x10 1/1  T[8:10]=93 a8 1/1"));
        assert!(lines[4].contains("空载荷=1"));
        // 帧数 / 判据 / 消息类型 / s2c 判据复核 / payload 观测 = 5 行
        // （无例外帧、无 c2s 判据命中 ⇒ 这两行不出现）
        assert_eq!(s2c_tally.detail_lines().len(), 5, "空载荷行须与其它行并存");
    }

    #[test]
    fn detail_lines_list_exception_labels_and_cap_message_types() {
        let mut tally = HeaderTally::default();
        for msg_type in 0x0001u16..=0x0008 {
            let mut plaintext = vec![0x00, 0x00];
            plaintext.extend_from_slice(&msg_type.to_be_bytes());
            plaintext.extend_from_slice(&[0x00u8; C2S_HEADER_LEN - 4]);
            let (header, payload) = parse_tgcp_header(&plaintext, Direction::C2s);
            tally.add(&header, payload);
        }
        // 例外帧：消息类型 0x0040，同一帧累加两次以验证标签计数
        let mut exception_plaintext = vec![0x00, 0x00, 0x00, 0x40];
        exception_plaintext.extend_from_slice(&[0x00u8; C2S_HEADER_LEN - 4]);
        let (header, payload) = parse_tgcp_header(&exception_plaintext, Direction::C2s);
        tally.add(&header, payload);
        tally.add(&header, payload);

        let lines = tally.detail_lines();
        assert_eq!(tally.frames, 10, "8 帧常规 + 例外帧累加 2 次");
        assert_eq!(
            tally.exceptions.get(exception_label(0x0040).unwrap()),
            Some(&2)
        );
        let exception_line = lines
            .iter()
            .find(|line| line.starts_with("已知例外帧"))
            .expect("例外帧行应存在");
        assert!(exception_line.contains("=2"));
        let type_line = lines
            .iter()
            .find(|line| line.starts_with("消息类型"))
            .expect("消息类型行应存在");
        assert!(type_line.contains("…（共 9 种消息类型）"), "超出 6 种须标注总数");
        assert_eq!(type_line.matches('=').count(), 6, "至多列出 6 项");
    }
}
