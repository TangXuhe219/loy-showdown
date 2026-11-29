//! protobuf wire 走查原语（E-07 的**唯一**走查实现：探针生成模板 / 数据提取器受限走查同源）。
//!
//! 规范依据：`协议数据提取真值回路_实施规范_v1.md` §4.2 步骤 4 与 §7.1 验收行 E-07。
//! 移植来源：`tools/protocol/wire_walk.py`（按 ADR-014 Q1 / ADR-040 §3.3 路线 B 独立重写）。
//!
//! ---------------------------------------------------------------------------
//! 存在理由（L2-011 禁复制）
//! ---------------------------------------------------------------------------
//!
//! E-07 的「骨架判定」与「走查停点」必须由**同一套走查语义**派生：探针（测量并导出模板）与数据提取器
//! （校验骨架、定界尾块）若各写一份，停点口径极易分叉 ⇒ 模板不可复现（违反 L1-019：不留静默近似债）。
//! 故本模块是本仓 protobuf 走查的**唯一实现**，两侧共用同一份语义。
//!
//! ---------------------------------------------------------------------------
//! 职责边界（只测量，不解释）
//! ---------------------------------------------------------------------------
//!
//! - 只做**结构走查**：tag → `field_no` / wire type → 按 wire 跳步；**不解释任何字段语义**；
//! - **原值旁路**：同步采集每字段**原始值**（`WalkResult::values`，与 `fields` 同长同序、索引一一
//!   对齐）——varint → 无符号整数；fixed64 / length-delimited / fixed32 → 原始字节（**不递归解析**
//!   嵌套子消息、**不猜** bool / enum / 字符串 / 数值类型）；group(3/4) 无值（`WireValue::Group`）；
//! - **不赋含义**：原值仅供上层（E-07 布局解码 → E-10 事件 `payload`）如实上报；
//! - 支持全部 6 种 wire type（0/1/2/5/3/4，常量 `WIRE_*`）；
//! - 失败即**原地停住**（不跳步、不回溯），返回已成功字段 + 机械原因；恰好消费完 `[start, end)`
//!   记 `exact-end`；
//! - group（3/4）按深度计数配平：深度 0 遇 4 记 `多余end-group`，收尾 `depth != 0` 记 `group未闭合`；
//! - **合法性硬边界**：tag 解析出的 `field_no` 超过 protobuf 规范上限 `PROTOBUF_MAX_FIELD_NO`
//!   （2^29-1）即原地停住（记 `field_no超界(2^29)`）。此为**规范硬常量、非可调阈值**：越界 tag 在
//!   protobuf 语义下不可能存在，命中即说明该偏移并非真实字段边界（典型为二进制尾块字节被误读成 tag）。
//!
//! ---------------------------------------------------------------------------
//! 与 Python 侧的唯一形态差异（非语义差异）
//! ---------------------------------------------------------------------------
//!
//! - **`walk_proto` 返回 `Result`**：Python 侧对「`start > end` 或 `end` 超出 `data` 长度」这类
//!   **调用方参数错误**以 `IndexError` 表达；本 crate 按 `error.rs` 既定语义（参数错误 → `Err`、
//!   数据不符 → `Ok(..)` 承载事实）显式化为 `ProtocolWireError::WalkRangeOutOfBounds`，判定口径不变。
//! - **varint 值域取 `u128`**：Python 的无界 int 在本模块的可达范围是「10 字节上限」内的 `0..2^70`；
//!   `u64` 会在第 10 字节高位置发生截断，进而使 `tag >> 3` 的 `field_no` 判定与 Python 分叉（同一
//!   段字节得到不同 `reason`）。取 `u128` 使两者在**全部可达输入**上给出同一判定（不引入近似，L1-019）。
//! - **`reason` 为 `String`**：其中两条（`len越界(声明N/剩余M)` / `wire=N非法`）带运行期数值，与
//!   Python 侧 f-string 同形；其余为常量字符串，逐字一致。
//!
//! 合规：✅ 符合 L1-019（不猜 / 不静默兜底）、L2-008（单组件专注）、L2-011（单一实现不复制）。

use crate::error::ProtocolWireError;

// ---- 字段元组与原值 ----

/// 字段元组：`(field_no, wire, tag_pos, span)`；`tag_pos` 为 tag 起始绝对偏移，`span = pos - tag_pos`。
///
/// `field_no` 在此只承载**已通过合法性校验**的编号（≤ `PROTOBUF_MAX_FIELD_NO`），故 `u32` 足够；
/// 校验在宽类型（`u128`）上完成，见 `walk_proto`。
pub type WireField = (u32, u8, usize, usize);

/// 字段**原值**（与 `WireField` 同长同序）。**只承载原始事实、不赋含义**（L1-019）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WireValue {
    /// varint 原值（无符号）。宽类型理由见模块头「与 Python 侧的唯一形态差异」。
    Varint(u128),
    /// 定长 / length-delimited 原始字节（**不含长度前缀**，不递归解析）。
    Bytes(Vec<u8>),
    /// group(3/4) 无值（仅结构标记）。
    Group,
}

// ---- wire type 常量（protobuf 规范值；E-07 走查与契约校验同源引用，避免各处硬编码魔数，L2-011）----

/// wire type 0：varint。
pub const WIRE_VARINT: u8 = 0;
/// wire type 1：64 位定长。
pub const WIRE_FIXED64: u8 = 1;
/// wire type 2：length-delimited。
pub const WIRE_LENGTH_DELIMITED: u8 = 2;
/// wire type 3：start-group。
pub const WIRE_START_GROUP: u8 = 3;
/// wire type 4：end-group。
pub const WIRE_END_GROUP: u8 = 4;
/// wire type 5：32 位定长。
pub const WIRE_FIXED32: u8 = 5;

/// 走查**恰好消费完区间**时的 `reason`（其余取值均为失败原因）。
pub const WALK_EXACT: &str = "exact-end";

/// protobuf 规范字段编号上限（2^29-1）；超出即为非法 tag。**硬常量，非可调阈值**。
pub const PROTOBUF_MAX_FIELD_NO: u32 = (1 << 29) - 1;

/// varint 最长字节数（第 10 字节后 `shift` 已达 63，再续行即溢出失败）。
pub const MAX_VARINT_BYTES: usize = 10;

// ---- 机械原因字符串（与 `tools/protocol/wire_walk.py` 逐字一致）----

/// tag 自身的 varint 截断。
pub const REASON_TAG_VARINT_TRUNCATED: &str = "tag-varint截断";
/// `field_no == 0`（protobuf 不允许）。
pub const REASON_FIELD_NO_ZERO: &str = "field_no=0";
/// `field_no` 超出规范上限。
pub const REASON_FIELD_NO_OUT_OF_RANGE: &str = "field_no超界(2^29)";
/// varint 字段的值截断。
pub const REASON_VARINT_TRUNCATED: &str = "varint值截断";
/// fixed64 越过区间末端。
pub const REASON_FIXED64_OUT_OF_RANGE: &str = "fixed64越界";
/// length-delimited 的长度前缀截断。
pub const REASON_LEN_PREFIX_TRUNCATED: &str = "len前缀截断";
/// fixed32 越过区间末端。
pub const REASON_FIXED32_OUT_OF_RANGE: &str = "fixed32越界";
/// 深度 0 处出现 end-group。
pub const REASON_STRAY_END_GROUP: &str = "多余end-group";
/// 收尾时 group 深度不为 0。
pub const REASON_GROUP_UNCLOSED: &str = "group未闭合";

// ---- 走查结果 ----

/// 一次 wire 走查的结果。
///
/// `stop` 为**停止处的 tag 起始绝对偏移**（失败时）或 `== end`（恰好收尾）；
/// `reason` 为机械原因字符串；`fields` 为已成功解析的字段元组；
/// `values` 与 `fields` **同长同序、索引一一对齐**（零解释原值，见模块头「原值旁路」）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WalkResult {
    /// 已成功解析的字段元组，按出现顺序。
    pub fields: Vec<WireField>,
    /// 与 `fields` 同长同序的零解释原值。
    pub values: Vec<WireValue>,
    /// 停止偏移：失败时 = 出错 tag 的起始偏移；收尾时 = `end`。
    pub stop: usize,
    /// 机械原因（`WALK_EXACT` 表示恰好消费完区间）。
    pub reason: String,
}

impl WalkResult {
    /// 是否恰好消费完 `[start, end)`。
    pub fn exact(&self) -> bool {
        self.reason == WALK_EXACT
    }
}

/// 读一个 varint；成功返回 `(Some(value), next_pos)`，失败返回 `(None, pos)`（**不跳步**）。
///
/// 最长 10 字节（`shift > 63` 判溢出）；越界 / 未终止一律失败并回退到起始 `pos`。
///
/// 前置条件：`end <= data.len()`（由 `walk_proto` 校验）。`data` 短于 `end` 时按失败返回
/// （不 panic），与 Python 侧 `IndexError` 的差异仅在调用方违约时可达，不影响正常路径判定。
pub fn read_varint(data: &[u8], pos: usize, end: usize) -> (Option<u128>, usize) {
    let start = pos;
    let mut pos = pos;
    let mut value: u128 = 0;
    let mut shift: u32 = 0;
    while pos < end {
        let byte = match data.get(pos) {
            Some(byte) => *byte,
            None => return (None, start),
        };
        pos += 1;
        value |= ((byte & 0x7F) as u128) << shift;
        if byte & 0x80 == 0 {
            return (Some(value), pos);
        }
        shift += 7;
        if shift > 63 {
            // varint 最长 10 字节
            return (None, start);
        }
    }
    (None, start)
}

/// 从 `start` 走到 `end` 的 protobuf wire 走查（**只测量，不解释字段语义**）。
///
/// 与 `tgcp::payload_head_looks_like_tag` 的启发式不同：此处是**完整走查**并给出机械失败原因
/// （tag 截断 / `field_no=0` / `field_no` 超界 / wire 非法 / length 越界 / fixed 越界 / group 未闭合）。
/// 恰好消费完 `[start, end)` 才记 `exact-end`。
///
/// 同步采集每字段**原值**（`WalkResult::values`，与 `fields` 同长同序）：varint → 无符号整数；
/// fixed64 / length-delimited / fixed32 → 原始字节（不含长度前缀，**不递归解析**）；group(3/4) 无值。
///
/// # Errors
///
/// `start > end` 或 `end > data.len()` —— **调用方参数错误**（对应 Python 侧 `IndexError`），
/// 不以此掩盖数据事实。
pub fn walk_proto(data: &[u8], start: usize, end: usize) -> Result<WalkResult, ProtocolWireError> {
    if start > end || end > data.len() {
        return Err(ProtocolWireError::WalkRangeOutOfBounds {
            start,
            end,
            len: data.len(),
        });
    }

    let mut pos = start;
    let mut fields: Vec<WireField> = Vec::new();
    let mut values: Vec<WireValue> = Vec::new();
    let mut depth: usize = 0;

    //：局部收敛出口：始终「已成功字段 + 机械原因」一起返回，避免重复构造。
    macro_rules! stop {
        ($tag_pos:expr, $reason:expr) => {
            return Ok(WalkResult {
                fields,
                values,
                stop: $tag_pos,
                reason: $reason,
            })
        };
    }

    while pos < end {
        let tag_pos = pos;
        let (tag, next) = read_varint(data, pos, end);
        let tag = match tag {
            Some(tag) => tag,
            None => stop!(tag_pos, REASON_TAG_VARINT_TRUNCATED.to_string()),
        };
        pos = next;

        let field_no_wide = tag >> 3;
        let wire = (tag & 7) as u8;
        if field_no_wide == 0 {
            stop!(tag_pos, REASON_FIELD_NO_ZERO.to_string());
        }
        if field_no_wide > PROTOBUF_MAX_FIELD_NO as u128 {
            stop!(tag_pos, REASON_FIELD_NO_OUT_OF_RANGE.to_string());
        }
        // 已通过上限校验 ⇒ 必然落在 u32 内（不截断、不近似）
        let field_no = field_no_wide as u32;

        match wire {
            WIRE_VARINT => {
                let (value, next) = read_varint(data, pos, end);
                let value = match value {
                    Some(value) => value,
                    None => stop!(tag_pos, REASON_VARINT_TRUNCATED.to_string()),
                };
                pos = next;
                let span = pos - tag_pos;
                fields.push((field_no, wire, tag_pos, span));
                values.push(WireValue::Varint(value));
            }
            WIRE_FIXED64 => {
                if pos + 8 > end {
                    stop!(tag_pos, REASON_FIXED64_OUT_OF_RANGE.to_string());
                }
                let raw = data[pos..pos + 8].to_vec();
                pos += 8;
                let span = pos - tag_pos;
                fields.push((field_no, wire, tag_pos, span));
                values.push(WireValue::Bytes(raw));
            }
            WIRE_LENGTH_DELIMITED => {
                let (length, next) = read_varint(data, pos, end);
                let length = match length {
                    Some(length) => length,
                    None => stop!(tag_pos, REASON_LEN_PREFIX_TRUNCATED.to_string()),
                };
                pos = next;
                // `length` 可达 2^70，不能与 `pos` 相加（会溢出）；改与剩余长度比较，同判定
                let remaining = end - pos;
                if length > remaining as u128 {
                    stop!(
                        tag_pos,
                        format!("len越界(声明{length}/剩余{remaining})")
                    );
                }
                let length = length as usize;
                let raw = data[pos..pos + length].to_vec();
                pos += length;
                let span = pos - tag_pos;
                fields.push((field_no, wire, tag_pos, span));
                values.push(WireValue::Bytes(raw));
            }
            WIRE_FIXED32 => {
                if pos + 4 > end {
                    stop!(tag_pos, REASON_FIXED32_OUT_OF_RANGE.to_string());
                }
                let raw = data[pos..pos + 4].to_vec();
                pos += 4;
                let span = pos - tag_pos;
                fields.push((field_no, wire, tag_pos, span));
                values.push(WireValue::Bytes(raw));
            }
            WIRE_START_GROUP => {
                depth += 1;
                fields.push((field_no, wire, tag_pos, pos - tag_pos));
                values.push(WireValue::Group);
            }
            WIRE_END_GROUP => {
                if depth == 0 {
                    stop!(tag_pos, REASON_STRAY_END_GROUP.to_string());
                }
                depth -= 1;
                fields.push((field_no, wire, tag_pos, pos - tag_pos));
                values.push(WireValue::Group);
            }
            _ => {
                stop!(tag_pos, format!("wire={wire}非法"));
            }
        }
    }

    if depth != 0 {
        return Ok(WalkResult {
            fields,
            values,
            stop: pos,
            reason: REASON_GROUP_UNCLOSED.to_string(),
        });
    }
    Ok(WalkResult {
        fields,
        values,
        stop: pos,
        reason: WALK_EXACT.to_string(),
    })
}

/// 把字段元组降维成 `((field_no, wire), ...)` 类型骨架（丢位置 / 跨度）。
///
/// 注意：只含**成功走查**的字段，**不含**停点处那段未解析字节（即 E-07 的二进制尾块）。
pub fn field_sequence(fields: &[WireField]) -> Vec<(u32, u8)> {
    fields.iter().map(|(no, wire, _pos, _span)| (*no, *wire)).collect()
}

/// 遮蔽 `paths` 末级 leaf 的**值字节**（清零；tag / 长度前缀 / 字段号 / 层级全部保留）——
/// 供**落盘转储**做隐私裁剪（F-105：令牌类字段禁止落盘的红线），离线走查能力不受影响
/// （遮蔽后仍可 `walk_proto` exact、字段号与长度照旧可读，只是值全 0）。
///
/// - `paths`：字段号路径（绝对，自 `data[0..end]` 顶层起算），逐级必须为 length-delimited；
///   任一级不匹配 ⇒ 该路径静默跳过（帧形态各异，不猜，L1-019）；
/// - 末级 **repeated 字段全部遮蔽**（返回计数即遮蔽的 leaf 数）；
/// - 只处理 length-delimited leaf：varint / fixed 值不清零（清零会破坏 tag 语义），
///   实测令牌类字段均为 length-delimited（若未来出现 varint 令牌，须在调用方另作处置）；
/// - 走查失败（尾部停点等）⇒ 已解析部分照常处理，返回实际遮蔽数。
pub fn redact_paths(data: &mut [u8], end: usize, paths: &[&[u32]]) -> usize {
    paths
        .iter()
        .map(|path| redact_children(data, 0, end, path))
        .sum()
}

fn redact_children(data: &mut [u8], start: usize, end: usize, path: &[u32]) -> usize {
    let Some((target, rest)) = path.split_first() else {
        return 0;
    };
    let Ok(walk) = walk_proto(data, start, end) else {
        return 0;
    };
    let mut count = 0usize;
    for (idx, (no, wire, tag_pos, span)) in walk.fields.iter().enumerate() {
        if no != target || *wire != WIRE_LENGTH_DELIMITED {
            continue;
        }
        let Some(WireValue::Bytes(value)) = walk.values.get(idx) else {
            continue;
        };
        // 值区间 = 字段跨度去掉 tag 与长度前缀（用原值长度反推，免二次解析）。
        let value_start = tag_pos + span - value.len();
        if rest.is_empty() {
            data[value_start..value_start + value.len()].fill(0);
            count += 1;
        } else {
            count += redact_children(data, value_start, value_start + value.len(), rest);
        }
    }
    count
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seq(fields: &[WireField]) -> Vec<(u32, u8)> {
        field_sequence(fields)
    }

    #[test]
    fn read_varint_single_and_multi_byte() {
        // 0x96 0x01 = 150
        assert_eq!(read_varint(&[0x96, 0x01], 0, 2), (Some(150), 2));
        // 单字节 0x08 = 8
        assert_eq!(read_varint(&[0x08], 0, 1), (Some(8), 1));
        // 空区间 ⇒ 失败且不跳步
        assert_eq!(read_varint(&[0x08], 0, 0), (None, 0));
        // 续行位置截断 ⇒ 失败回退起始
        assert_eq!(read_varint(&[0x96], 0, 1), (None, 0));
    }

    #[test]
    fn read_varint_caps_at_ten_bytes() {
        // 10 字节全部带续行位 ⇒ 第 10 字节后 shift=70 > 63 ⇒ 失败回退
        let all_continuation = [0xFFu8; 10];
        assert_eq!(read_varint(&all_continuation, 0, 10), (None, 0));
        // 第 10 字节无续行位 ⇒ 成功，且值可达 2^70-1（u64 会在此截断 ⇒ 故用 u128）
        let mut bytes = [0xFFu8; 10];
        bytes[9] = 0x7F;
        assert_eq!(read_varint(&bytes, 0, 10), (Some((1u128 << 70) - 1), 10));
    }

    #[test]
    fn walk_exact_with_values() {
        // field 1 varint 150 ; field 2 length-delimited "hi" ; field 3 fixed32
        let data = [
            0x08, 0x96, 0x01, // (1, varint) = 150
            0x12, 0x02, b'h', b'i', // (2, len) = "hi"
            0x1D, 0x01, 0x02, 0x03, 0x04, // (3, fixed32)
        ];
        let walk = walk_proto(&data, 0, data.len()).expect("范围合法");
        assert!(walk.exact());
        assert_eq!(walk.stop, data.len());
        assert_eq!(seq(&walk.fields), vec![(1, 0), (2, 2), (3, 5)]);
        assert_eq!(
            walk.values,
            vec![
                WireValue::Varint(150),
                WireValue::Bytes(b"hi".to_vec()),
                WireValue::Bytes(vec![0x01, 0x02, 0x03, 0x04]),
            ]
        );
    }

    #[test]
    fn walk_stops_where_bytes_run_out() {
        // 一个完整字段 + 尾随未解释字节 "len越界" 前的等价情形：长度前缀声明超界
        let data = [0x08, 0x01, 0x12, 0x05, b'a'];
        let walk = walk_proto(&data, 0, data.len()).expect("范围合法");
        assert!(!walk.exact());
        assert_eq!(walk.reason, "len越界(声明5/剩余1)");
        assert_eq!(walk.stop, 2); // 停在出错 tag（0x12）的起始偏移
        assert_eq!(seq(&walk.fields), vec![(1, 0)]);
        assert_eq!(walk.values, vec![WireValue::Varint(1)]);
    }

    #[test]
    fn walk_reports_mechanical_reasons() {
        // tag-varint截断：区间只剩一个续行字节
        let walk = walk_proto(&[0x80], 0, 1).unwrap();
        assert_eq!(walk.reason, REASON_TAG_VARINT_TRUNCATED);
        assert_eq!(walk.stop, 0);

        // field_no=0：tag = 0 ⇒ field_no 0 / wire 0
        let walk = walk_proto(&[0x00], 0, 1).unwrap();
        assert_eq!(walk.reason, REASON_FIELD_NO_ZERO);

        // field_no超界(2^29)：tag = (2^29) << 3 = 2^32 ⇒ 10 字节 varint
        let mut tag = Vec::new();
        let mut value = (1u128 << 32) as u128;
        while value >= 0x80 {
            tag.push(((value & 0x7F) as u8) | 0x80);
            value >>= 7;
        }
        tag.push(value as u8);
        let walk = walk_proto(&tag, 0, tag.len()).unwrap();
        assert_eq!(walk.reason, REASON_FIELD_NO_OUT_OF_RANGE);

        // varint值截断：field 1 wire 0，但值只有续行字节
        let walk = walk_proto(&[0x08, 0x80], 0, 2).unwrap();
        assert_eq!(walk.reason, REASON_VARINT_TRUNCATED);
        assert_eq!(walk.stop, 0);

        // fixed64越界
        let walk = walk_proto(&[0x09, 0x01, 0x02], 0, 3).unwrap();
        assert_eq!(walk.reason, REASON_FIXED64_OUT_OF_RANGE);

        // len前缀截断
        let walk = walk_proto(&[0x12, 0x80], 0, 2).unwrap();
        assert_eq!(walk.reason, REASON_LEN_PREFIX_TRUNCATED);

        // fixed32越界
        let walk = walk_proto(&[0x1D, 0x01], 0, 2).unwrap();
        assert_eq!(walk.reason, REASON_FIXED32_OUT_OF_RANGE);

        // wire=N非法（wire 6 / 7）
        let walk = walk_proto(&[0x0E], 0, 1).unwrap();
        assert_eq!(walk.reason, "wire=6非法");
        let walk = walk_proto(&[0x0F], 0, 1).unwrap();
        assert_eq!(walk.reason, "wire=7非法");

        // 多余end-group
        let walk = walk_proto(&[0x0C], 0, 1).unwrap();
        assert_eq!(walk.reason, REASON_STRAY_END_GROUP);

        // group未闭合：start-group 后区间结束
        let walk = walk_proto(&[0x0B], 0, 1).unwrap();
        assert_eq!(walk.reason, REASON_GROUP_UNCLOSED);
        assert_eq!(walk.stop, 1);
    }

    #[test]
    fn walk_pairs_groups_by_depth() {
        // start-group(1) / varint(2)=7 / end-group(1)  ⇒ 恰好收尾
        let data = [0x0B, 0x10, 0x07, 0x0C];
        let walk = walk_proto(&data, 0, data.len()).unwrap();
        assert!(walk.exact());
        assert_eq!(seq(&walk.fields), vec![(1, 3), (2, 0), (1, 4)]);
        assert_eq!(
            walk.values,
            vec![WireValue::Group, WireValue::Varint(7), WireValue::Group]
        );
        // group 的 span 只覆盖 tag 本身
        assert_eq!(walk.fields[0].3, 1);
        assert_eq!(walk.fields[1].3, 2);
    }

    #[test]
    fn walk_subrange_offsets_are_absolute() {
        let data = [0xFF, 0xFF, 0x08, 0x01];
        let walk = walk_proto(&data, 2, 4).unwrap();
        assert!(walk.exact());
        assert_eq!(walk.fields, vec![(1, 0, 2, 2)]);
        assert_eq!(walk.stop, 4);
    }

    #[test]
    fn walk_rejects_caller_range_violations() {
        let data = [0x08, 0x01];
        assert_eq!(
            walk_proto(&data, 1, 0),
            Err(ProtocolWireError::WalkRangeOutOfBounds {
                start: 1,
                end: 0,
                len: 2
            })
        );
        assert_eq!(
            walk_proto(&data, 0, 3),
            Err(ProtocolWireError::WalkRangeOutOfBounds {
                start: 0,
                end: 3,
                len: 2
            })
        );
    }

    #[test]
    fn field_sequence_drops_positions() {
        let fields: Vec<WireField> = vec![(1, 0, 0, 2), (2, 2, 2, 4)];
        assert_eq!(seq(&fields), vec![(1, 0), (2, 2)]);
    }

    // ---- redact_paths（F-105 转储裁剪） ----

    fn varint(v: u64) -> Vec<u8> {
        let mut out = Vec::new();
        let mut v = v;
        loop {
            let byte = (v & 0x7F) as u8;
            v >>= 7;
            if v == 0 {
                out.push(byte);
                break;
            }
            out.push(byte | 0x80);
        }
        out
    }

    /// length-delimited 字段：tag + 长度 + 内容。
    fn ld(no: u32, bytes: &[u8]) -> Vec<u8> {
        let mut out = varint(((no as u64) << 3) | 2);
        out.extend_from_slice(&varint(bytes.len() as u64));
        out.extend_from_slice(bytes);
        out
    }

    #[test]
    fn redact_paths_zeroes_leaf_keeps_structure() {
        let token = b"\xDE\xAD\xBE\xEF\xDE\xAD\xBE\xEF";
        let mut profile = ld(11, token); // f92.11 = 令牌（目标）
        profile.extend_from_slice(&ld(18, b"10040714")); // f92.18 = uin（必须原样保留）
        let player = ld(2, &ld(92, &profile)); // f1.f2.f92
        let mut buf = ld(1, &player);
        // 尾部未解释字节（真实帧同款停点）——遮蔽不应受其影响
        let tail = buf.len();
        buf.extend_from_slice(&[0xFF, 0xFF, 0xFF, 0xFF]);

        let mut data = buf.clone();
        let n = redact_paths(&mut data, buf.len(), &[&[1, 2, 92, 11]]);
        assert_eq!(n, 1);
        // 令牌值全零；uin 原样；长度与尾部字节不变
        let walk = walk_proto(&data, 0, tail).unwrap();
        let root = match &walk.values[0] {
            WireValue::Bytes(b) => b.clone(),
            other => panic!("f1 应为 bytes: {other:?}"),
        };
        let inner = walk_proto(&root, 0, root.len()).unwrap();
        let WireValue::Bytes(player_bytes) = &inner.values[0] else {
            panic!("f1.f2 应为 bytes");
        };
        let pw = walk_proto(player_bytes, 0, player_bytes.len()).unwrap();
        let WireValue::Bytes(prof) = &pw.values[0] else {
            panic!("f2.f92 应为 bytes");
        };
        let prw = walk_proto(prof, 0, prof.len()).unwrap();
        assert_eq!(
            prw.values[0],
            WireValue::Bytes(vec![0u8; token.len()]),
            "令牌 leaf 值应全零"
        );
        assert_eq!(prw.values[1], WireValue::Bytes(b"10040714".to_vec()), "uin 不应被动");
        // 结构完好：遮蔽后仍可 exact 走查（离线走查能力保留）
        assert!(prw.exact());
        assert_eq!(data.len(), buf.len());
        assert_eq!(&data[buf.len() - 4..], &[0xFF, 0xFF, 0xFF, 0xFF], "尾部停点字节不动");
    }

    #[test]
    fn redact_paths_missing_or_mismatched_is_noop() {
        let buf = ld(1, &ld(2, &ld(92, &ld(18, b"1"))));
        let len = buf.len();
        let mut data = buf.clone();
        // 路径不存在 / 中间级字段号不符 / 末级字段号不符 ⇒ 0 且内容不变
        assert_eq!(redact_paths(&mut data, len, &[&[1, 2, 92, 30]]), 0);
        assert_eq!(redact_paths(&mut data, len, &[&[1, 2, 77, 18]]), 0);
        assert_eq!(redact_paths(&mut data, len, &[&[9, 2]]), 0);
        // 中间级是 varint（非 length-delimited）⇒ 不匹配
        let varint_mid = ld(1, &[0x08, 0x01]);
        let len2 = varint_mid.len();
        let mut data2 = varint_mid.clone();
        assert_eq!(redact_paths(&mut data2, len2, &[&[1, 1, 2]]), 0);
        assert_eq!(data, buf);
        assert_eq!(data2, varint_mid);
    }

    #[test]
    fn redact_paths_zeroes_all_repeated_leaves() {
        let mut profile = ld(30, b"\x01\x02\x03\x04");
        profile.extend_from_slice(&ld(30, b"\x05\x06\x07\x08"));
        let buf = ld(1, &ld(2, &ld(92, &profile)));
        let len = buf.len();
        let mut data = buf.clone();
        let n = redact_paths(&mut data, len, &[&[1, 2, 92, 30]]);
        assert_eq!(n, 2, "repeated 末级全部遮蔽");
        assert!(data.windows(4).all(|w| w != [0x01, 0x02, 0x03, 0x04]));
        assert!(data.windows(4).all(|w| w != [0x05, 0x06, 0x07, 0x08]));
    }
}
