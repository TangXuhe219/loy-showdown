//! 本 crate 的错误类型。
//!
//! **刻意不引入 `thiserror`**：`core/` 全仓 `Cargo.toml` 均无该依赖，为保持零新增依赖
//! （构建可复现、离线可构建），此处手写 `Display` + `std::error::Error`。
//!
//! 语义分界（与 `tools/protocol/` 的 `ValueError` 口径一致）：
//! - **调用方参数错误 → 返回 `Err`**（key 长度不对、flow run 越界）；
//! - **数据不符格式 → 返回 `Ok(None)`**（长度不够、判据不中），**不用错误掩盖数据事实**（L1-019）。

use std::fmt;

/// 协议数据提取（参考口径 / BE21）过程中的参数类错误。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ProtocolWireError {
    /// key 长度必须为 16 字节（调用方错误，**不用 `None` 掩盖**）。
    InvalidKeyLength {
        /// 实际传入的字节数。
        actual: usize,
    },
    /// key 文本无法解析为 16 字节 key（十六进制形态 / ASCII 令牌形态均不成立）。
    InvalidKeyText {
        /// 原始文本（仅诊断用）。
        text: String,
    },
    /// `packet.run_index` 越界（该帧不属于这条流）。
    FlowRunIndexOutOfRange {
        /// 帧上登记的 run 下标。
        index: usize,
        /// 该流实际拥有的 run 数量。
        runs: usize,
    },
    /// wire 走查区间越界（调用方错误：`start > end` 或 `end > data.len()`）。
    ///
    /// 对应 Python 侧 `wire_walk.walk_proto` 对同类违约抛出的 `IndexError`；
    /// **仅为调用方参数错误**，正常的「数据不符格式」一律以 `Ok(WalkResult)` 承载事实（L1-019）。
    WalkRangeOutOfBounds {
        /// 调用方给出的起始偏移（含）。
        start: usize,
        /// 调用方给出的结束偏移（不含）。
        end: usize,
        /// 实际可供走查的数据长度。
        len: usize,
    },
    /// 帧级墙钟反查失败（调用方未能给出该帧的时刻）。
    ///
    /// 对应 Python 侧 `flow.ts_at` 返回 `None` 时上抛的 `ProtocolEnvError`；
    /// **禁止填 0 兜底**（L1-019）——`Be21Packet` 自身不携带时间戳，帧墙钟只能由取流层
    /// （平台受限层，R-2a）的反查结果给出，反查不到即说明重组结果与该帧偏移不一致。
    FrameWallClockUnavailable {
        /// 该帧所属流在本次流量采集中的位次（诊断定位用）。
        flow_index: usize,
        /// 帧上登记的 run 下标。
        run_index: usize,
        /// 帧首字节在所属 run 内的偏移。
        stream_offset: usize,
    },
    /// 方向未判定（调用方给出的 `Direction::Unknown`）。
    ///
    /// 对应 Python 侧 `_direction_of` 返回 `DIR_UNKNOWN` 时上抛的 `ValueError`：
    /// 契约要求每条事件的 `dir` 必为 `s2c` / `c2s`（非空），**不猜方向**（L1-019）。
    DirectionUndetermined {
        /// 该帧所属流在本次流量采集中的位次（诊断定位用）。
        flow_index: usize,
    },
    /// trailer 命中但 payload 短于 trailer 尾部长度，无法定界 proto 区末端。
    ///
    /// 对应 Python 侧 `len(payload) - TRAILER_TAIL_LEN` 得到负值后由 `walk_proto` 上抛的
    /// `IndexError`；此处显式报错，**不静默截断为 0**（L1-019）。
    TrailerTailOutOfRange {
        /// 该帧 payload（TGCP header 之后）的实际长度。
        payload_len: usize,
    },

    // ---- 链路层 / IPv4 / TCP 解析（对应 `tools/protocol/flows.py` 抛出的 `ProtocolEnvError`）----
    /// 链路层类型不在本 crate 支持面内（仅 NULL / EN10MB / RAW）。
    UnsupportedDlt {
        /// 传入的 DLT 值。
        dlt: i32,
    },
    /// 链路层帧过短（以太网需 ≥14 字节 / loopback 需 ≥4 字节 / RAW 需 ≥1 字节）。
    LinkFrameTooShort {
        /// 该帧的 DLT。
        dlt: i32,
        /// 实际长度。
        len: usize,
        /// 该 DLT 的最小长度。
        need: usize,
    },
    /// 以太网 802.1Q / QinQ VLAN 标签被截断。
    VlanTagTruncated {
        /// 帧总长。
        len: usize,
        /// 标签起始偏移。
        offset: usize,
    },
    /// IPv4 报文过短（< 20 字节固定头）。
    Ipv4TooShort {
        /// 实际长度。
        len: usize,
    },
    /// IPv4 版本号不是 4。
    Ipv4VersionMismatch {
        /// 实际版本号。
        version: u8,
    },
    /// IPv4 头长度非法（< 20 或超出报文长度）。
    Ipv4HeaderLenInvalid {
        /// 由 IHL 推出的头长度。
        header_len: usize,
        /// 报文实际长度。
        len: usize,
    },
    /// IPv4 `total_len` 小于头长度。
    Ipv4TotalLenBelowHeader {
        /// 头内 `total_len`。
        total_len: usize,
        /// 头长度。
        header_len: usize,
    },
    /// IPv4 `total_len` 超出实际捕获长度（流量采集被 snaplen 截断 → **不按不完整数据解析**）。
    Ipv4Truncated {
        /// 头内 `total_len`。
        total_len: usize,
        /// 实际捕获长度。
        captured: usize,
    },
    /// IPv6 报文过短（< 40 字节固定头）。
    Ipv6TooShort {
        /// 实际长度。
        len: usize,
    },
    /// IPv6 版本号不是 6。
    Ipv6VersionMismatch {
        /// 实际版本号。
        version: u8,
    },
    /// IPv6 `payload_len` 超出实际捕获长度（流量采集被截断 → **不按不完整数据解析**）。
    Ipv6Truncated {
        /// 头内 payload length。
        payload_len: usize,
        /// 实际捕获长度。
        captured: usize,
    },
    /// IPv6 扩展头长度非法（越界或不足 8 字节）。
    Ipv6ExtensionHeaderInvalid {
        /// 扩展头起始偏移。
        offset: usize,
        /// 头内声明的头长度。
        header_len: usize,
        /// 报文实际长度。
        len: usize,
    },
    /// TCP 段过短（< 20 字节固定头）。
    TcpTooShort {
        /// 实际长度。
        len: usize,
    },
    /// TCP 头长度非法（< 20 或超出段长）。
    TcpHeaderLenInvalid {
        /// 由 data offset 推出的头长度。
        header_len: usize,
        /// 段实际长度。
        len: usize,
    },
    /// 当前构建不含协议解密 / 帧切分实现（**公开版专有**）。
    ///
    /// 公开仓库只分发接口形态，不含协议实现（见根目录 `NOTICE.md`）。
    /// 该错误表示「本构建不支持」，**不等于**「数据不可解密」——
    /// 调用方必须把两者分开呈现，禁止静默降级为「无数据」（L1-019）。
    UnsupportedProtocolCrypto,
}

impl fmt::Display for ProtocolWireError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ProtocolWireError::InvalidKeyLength { actual } => {
                write!(f, "key 长度必须为 16 字节，实为 {actual} 字节")
            }
            ProtocolWireError::InvalidKeyText { .. } => write!(
                f,
                "key 无法解析为 16 字节 key：十六进制形态需 32 位 hex（可带 0x 前缀 / 空格），\
                 或直接给出 16 个可打印 ASCII 字符（如实测 token 形态）"
            ),
            ProtocolWireError::FlowRunIndexOutOfRange { index, runs } => {
                write!(f, "run_index 越界：{index}（共 {runs} 个 run）")
            }
            ProtocolWireError::WalkRangeOutOfBounds { start, end, len } => {
                write!(f, "走查区间越界：start={start} / end={end}（data.len()={len}）")
            }
            ProtocolWireError::FrameWallClockUnavailable {
                flow_index,
                run_index,
                stream_offset,
            } => write!(
                f,
                "帧级墙钟反查失败：flow[{flow_index}] run#{run_index} off={stream_offset}\
                 （取流层未能反查该帧时刻，禁止填 0 兜底）"
            ),
            ProtocolWireError::DirectionUndetermined { flow_index } => write!(
                f,
                "方向未判定：flow[{flow_index}]（dir 必须为 s2c / c2s，不猜方向）"
            ),
            ProtocolWireError::TrailerTailOutOfRange { payload_len } => write!(
                f,
                "payload 长度 {payload_len} 不足以剥离 trailer 尾部（需 >= 6 字节）"
            ),
            ProtocolWireError::UnsupportedDlt { dlt } => write!(
                f,
                "不支持的 DLT={dlt}；仅支持 0(NULL) / 1(EN10MB) / 101(RAW)"
            ),
            ProtocolWireError::LinkFrameTooShort { dlt, len, need } => {
                write!(f, "链路层帧过短：DLT={dlt} 实为 {len} 字节 < {need} 字节头")
            }
            ProtocolWireError::VlanTagTruncated { len, offset } => {
                write!(f, "以太网帧 VLAN 标签被截断：帧长 {len}，标签起始 {offset}")
            }
            ProtocolWireError::Ipv4TooShort { len } => {
                write!(f, "IPv4 报文过短：{len} 字节 < 20 字节头")
            }
            ProtocolWireError::Ipv4VersionMismatch { version } => {
                write!(f, "IPv4 版本号不符：{version}")
            }
            ProtocolWireError::Ipv4HeaderLenInvalid { header_len, len } => {
                write!(f, "IPv4 头长度非法：{header_len} 字节（报文仅 {len} 字节）")
            }
            ProtocolWireError::Ipv4TotalLenBelowHeader {
                total_len,
                header_len,
            } => write!(
                f,
                "IPv4 total_len({total_len}) 小于头长度({header_len})"
            ),
            ProtocolWireError::Ipv4Truncated {
                total_len,
                captured,
            } => write!(
                f,
                "IPv4 total_len({total_len}) 超出实际捕获长度({captured})，帧被截断"
            ),
            ProtocolWireError::Ipv6TooShort { len } => {
                write!(f, "IPv6 报文过短：{len} 字节 < 40 字节头")
            }
            ProtocolWireError::Ipv6VersionMismatch { version } => {
                write!(f, "IPv6 版本号不符：{version}")
            }
            ProtocolWireError::Ipv6Truncated {
                payload_len,
                captured,
            } => write!(
                f,
                "IPv6 payload_len({payload_len}) 超出实际捕获长度({captured})，帧被截断"
            ),
            ProtocolWireError::Ipv6ExtensionHeaderInvalid {
                offset,
                header_len,
                len,
            } => write!(
                f,
                "IPv6 扩展头非法：offset={offset} header_len={header_len}（报文 {len} 字节）"
            ),
            ProtocolWireError::TcpTooShort { len } => {
                write!(f, "TCP 段过短：{len} 字节 < 20 字节头")
            }
            ProtocolWireError::TcpHeaderLenInvalid { header_len, len } => write!(
                f,
                "TCP 头长度非法：{header_len} 字节（段长 {len} 字节）"
            ),
            ProtocolWireError::UnsupportedProtocolCrypto => write!(
                f,
                "当前构建不含协议解密 / 帧切分实现（公开版不随仓分发协议实现，见 NOTICE.md）"
            ),
        }
    }
}

impl std::error::Error for ProtocolWireError {}
