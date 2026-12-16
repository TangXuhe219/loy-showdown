//! 链路层 / IPv4·IPv6 / TCP 解析、逐帧扫描与 TCP 流重组（`tools/protocol/flows.py` 的 Rust 同构实现）。
//!
//! 为何在 `core/`：`flows.py` 本身按 L1-001 属 Python 开发机工具层（Npcap 平台依赖）**不得进 core**；
//! 但按 ADR-040 §3.3 / §4.3（路线 B）其中「裸 IP 包 → IPv4 / TCP → TCP 段 → 连续 run」是
//! **零平台依赖的纯逻辑**，而 Android 自取流（`VpnService + TUN`，TUN 出口 = 裸 IP 包 = `DLT_RAW`）
//! 必须有一条不依赖 Npcap 的实现。按 R-2b 收敛为 `core/protocol-wire` 内的**唯一实现**（L1-016），
//! 各端禁止再复制副本。
//!
//! 边界（R-2a 未被突破）：本模块只做**取流之后的字节层**。读包（Npcap / VpnService）与「读到一批包
//! 的时刻登记」仍属平台取流适配层；本模块接收的是已带到达时刻的帧 / 段。
//!
//! 与 `flows.py` 的**差异（如实登记，L1-019）**：
//! - 诊断专用能力（`find_pattern` / `PatternHit` / `hexdump` / `summarize_flows` / `opcode_patterns` /
//!   `parse_hex_pattern`）**未移植**：它们只服务 PC 侧 `--inspect-pcap` 人工核对，不在取流链路上；
//! - `FrameScanStats` **新增** `proto_histogram`：ADR-040 D7 / §6.3 要求实测 IP 协议分布
//!   （PC 侧只计 `non_tcp`，回答不了「游戏是否走 UDP」），故按协议号如实分类计数。
//!
//! 纪律（与 `flows.py` 一致）：
//! - **不猜测**：不支持的 DLT / 头长度非法 / 帧被截断一律 `Err`，不静默兜底（L1-019）；
//! - **不伪装**：非 IPv4/IPv6 / 非 TCP / IP 分片 → `None`，由统计计数，绝不假装成 TCP 段；
//! - **不跨缺口拼接**：重组结果按「连续 run」切分（[`ReassembledFlow::runs`]），run 之间必有缺口；
//! - **逐段时刻无损**：[`FlowChunk`] 登记「哪一段字节由哪个 TCP 段（何时到达）贡献」，
//!   [`ReassembledFlow`] 即 `session::FrameClock` 的**生产实现**——帧墙钟只能由此反查，
//!   禁止用流级 `first/last_ts_usec` 近似（L1-019）。

use std::collections::hash_map::Entry;
use std::collections::{BTreeMap, HashMap};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

use crate::be21::WireRun;
use crate::error::ProtocolWireError;
use crate::session::FrameClock;

// ---- 数据链路类型（pcap_datalink 公开常量，与 `tools/protocol/wpcap.py` 同值）----
/// BSD loopback：4 字节地址族头。
pub const DLT_NULL: i32 = 0;
/// 以太网。
pub const DLT_EN10MB: i32 = 1;
/// 裸 IP（无链路层头）——`VpnService + TUN` 的出口形态。
pub const DLT_RAW: i32 = 101;

/// 在线流重组缺口超时重同步默认阈值（微秒）：正常 TCP 乱序重传窗口通常 <200ms；
/// 最早的 pending 段滞留 ≥ 该阈值仍未被前序补齐 ⇒ 判为采集/通道丢包造成的永久缺口
/// （继续等待永远不会成功），按 `finalize` 同口径另起 run 续扫。Windows pipeline 与
/// FFI `FfiFlowCollector` 两类在线消费方共用本常量（L1-016 单点，禁止各写一份）。
pub const ONLINE_GAP_RESYNC_WAIT_USEC: u64 = 500_000;

// ---- 以太网类型 ----
/// IPv4 ethertype。
pub const ETHERTYPE_IPV4: u16 = 0x0800;
/// IPv6 ethertype。
pub const ETHERTYPE_IPV6: u16 = 0x86DD;
/// 802.1Q VLAN 标签。
pub const ETHERTYPE_VLAN: u16 = 0x8100;
/// 802.1ad QinQ 标签。
pub const ETHERTYPE_QINQ: u16 = 0x88A8;

const ETH_HEADER_LEN: usize = 14;
const VLAN_TAG_LEN: usize = 4;
/// `DLT_NULL` 的地址族取值：2 = AF_INET。
const AF_INET: u32 = 2;
/// IPv6 地址族在各平台不一致（Linux 23 / BSD·macOS 28 / 30）。
const AF_INET6: [u32; 4] = [23, 24, 28, 30];

/// IPv4 固定头长度。
pub const IPV4_MIN_HEADER: usize = 20;
/// IPv6 固定头长度。
pub const IPV6_MIN_HEADER: usize = 40;
/// IPv6 扩展头：逐跳选项。
const IPV6_EXT_HOP_BY_HOP: u8 = 0;
/// IPv6 扩展头：路由。
const IPV6_EXT_ROUTING: u8 = 43;
/// IPv6 扩展头：分片。
const IPV6_EXT_FRAGMENT: u8 = 44;
/// IPv6 扩展头：目标选项。
const IPV6_EXT_DEST_OPTS: u8 = 60;
/// IPv6 扩展头：认证头（AH）。
const IPV6_EXT_AUTH: u8 = 51;
/// TCP 协议号。
pub const IPPROTO_TCP: u8 = 6;
/// TCP 固定头长度。
pub const TCP_MIN_HEADER: usize = 20;

// ---- TCP 标志位（诊断输出顺序：高位 → 低位）----
const TCP_FLAG_BITS: [(u16, &str); 9] = [
    (0x100, "NS"),
    (0x080, "CWR"),
    (0x040, "ECE"),
    (0x020, "URG"),
    (0x010, "ACK"),
    (0x008, "PSH"),
    (0x004, "RST"),
    (0x002, "SYN"),
    (0x001, "FIN"),
];

/// 网络层分类（`parse_link` 的返回之一；IPv4 / IPv6 均进入后续 TCP 解析，其他如实分类计数）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NetworkLayer {
    /// IPv4。
    Ipv4,
    /// IPv6。
    Ipv6,
    /// 其它（ARP / 未知 ethertype 等）。
    Other,
}

impl NetworkLayer {
    /// 契约码（与 `flows.py` 的 `NET_*` 常量同名同义）。
    pub fn code(self) -> &'static str {
        match self {
            NetworkLayer::Ipv4 => "ipv4",
            NetworkLayer::Ipv6 => "ipv6",
            NetworkLayer::Other => "other",
        }
    }
}

fn be_u16(b: &[u8]) -> u16 {
    u16::from_be_bytes([b[0], b[1]])
}

/// 剥掉链路层头，返回 `(网络层类别, 网络层字节)`。
///
/// 支持 EN10MB（含 802.1Q / QinQ VLAN 标签）/ NULL（BSD loopback）/ RAW（裸 IP）。
/// DLT 不受支持 → `Err`（**不猜测、不静默当成 IP 解析**）。
pub fn parse_link(frame: &[u8], dlt: i32) -> Result<(NetworkLayer, &[u8]), ProtocolWireError> {
    match dlt {
        DLT_EN10MB => {
            if frame.len() < ETH_HEADER_LEN {
                return Err(ProtocolWireError::LinkFrameTooShort {
                    dlt,
                    len: frame.len(),
                    need: ETH_HEADER_LEN,
                });
            }
            let mut ethertype = be_u16(&frame[12..14]);
            let mut offset = ETH_HEADER_LEN;
            while ethertype == ETHERTYPE_VLAN || ethertype == ETHERTYPE_QINQ {
                if frame.len() < offset + VLAN_TAG_LEN {
                    return Err(ProtocolWireError::VlanTagTruncated {
                        len: frame.len(),
                        offset,
                    });
                }
                ethertype = be_u16(&frame[offset + 2..offset + 4]);
                offset += VLAN_TAG_LEN;
            }
            Ok((layer_of_ethertype(ethertype), &frame[offset..]))
        }
        DLT_NULL => {
            if frame.len() < 4 {
                return Err(ProtocolWireError::LinkFrameTooShort {
                    dlt,
                    len: frame.len(),
                    need: 4,
                });
            }
            // BSD loopback 的地址族按主机字节序存放，且 Windows / BSD 写法不一 → 两种字节序都试。
            let raw = [frame[0], frame[1], frame[2], frame[3]];
            let mut af = u32::from_be_bytes(raw);
            if af != AF_INET && !AF_INET6.contains(&af) {
                af = u32::from_le_bytes(raw);
            }
            let layer = if af == AF_INET {
                NetworkLayer::Ipv4
            } else if AF_INET6.contains(&af) {
                NetworkLayer::Ipv6
            } else {
                NetworkLayer::Other
            };
            Ok((layer, &frame[4..]))
        }
        DLT_RAW => match frame.first() {
            None => Err(ProtocolWireError::LinkFrameTooShort {
                dlt,
                len: 0,
                need: 1,
            }),
            Some(first) => {
                let layer = match first >> 4 {
                    4 => NetworkLayer::Ipv4,
                    6 => NetworkLayer::Ipv6,
                    _ => NetworkLayer::Other,
                };
                Ok((layer, frame))
            }
        },
        other => Err(ProtocolWireError::UnsupportedDlt { dlt: other }),
    }
}

fn layer_of_ethertype(ethertype: u16) -> NetworkLayer {
    match ethertype {
        ETHERTYPE_IPV4 => NetworkLayer::Ipv4,
        ETHERTYPE_IPV6 => NetworkLayer::Ipv6,
        _ => NetworkLayer::Other,
    }
}

// ---- IPv4 ----

/// IPv4 报文（仅承载解析所需字段；本 crate 不做 IP 分片重组）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Ipv4Packet<'a> {
    /// 源地址（4 字节网络序）。
    pub src: [u8; 4],
    /// 目的地址（4 字节网络序）。
    pub dst: [u8; 4],
    /// 上层协议号。
    pub protocol: u8,
    /// 头长度（由 IHL 推出）。
    pub header_len: usize,
    /// 头内 `total_len`。
    pub total_len: usize,
    /// 上层载荷（`header_len..total_len`）。
    pub payload: &'a [u8],
    /// MF 置位或分片偏移 != 0 → `payload` **不是**完整上层报文。
    pub fragmented: bool,
    /// 分片偏移（单位 8 字节，原始 13 位字段值）。
    pub fragment_offset: u16,
}

/// IPv4 地址 → 点分十进制串。
pub fn ipv4_str(addr: &[u8; 4]) -> String {
    format!("{}.{}.{}.{}", addr[0], addr[1], addr[2], addr[3])
}

impl Ipv4Packet<'_> {
    /// 源地址点分十进制串。
    pub fn src_str(&self) -> String {
        ipv4_str(&self.src)
    }

    /// 目的地址点分十进制串。
    pub fn dst_str(&self) -> String {
        ipv4_str(&self.dst)
    }
}

/// 解析 IPv4 头；任何越界 / 版本不符 → `Err`（**禁止错位解析**）。
pub fn parse_ipv4(pkt: &[u8]) -> Result<Ipv4Packet<'_>, ProtocolWireError> {
    if pkt.len() < IPV4_MIN_HEADER {
        return Err(ProtocolWireError::Ipv4TooShort { len: pkt.len() });
    }
    let version = pkt[0] >> 4;
    if version != 4 {
        return Err(ProtocolWireError::Ipv4VersionMismatch { version });
    }
    let header_len = usize::from(pkt[0] & 0x0F) * 4;
    if header_len < IPV4_MIN_HEADER || pkt.len() < header_len {
        return Err(ProtocolWireError::Ipv4HeaderLenInvalid {
            header_len,
            len: pkt.len(),
        });
    }
    let total_len = usize::from(be_u16(&pkt[2..4]));
    if total_len < header_len {
        return Err(ProtocolWireError::Ipv4TotalLenBelowHeader {
            total_len,
            header_len,
        });
    }
    if total_len > pkt.len() {
        // 流量采集被 snaplen 截断 → 显式失败，禁止按不完整数据解析。
        return Err(ProtocolWireError::Ipv4Truncated {
            total_len,
            captured: pkt.len(),
        });
    }
    let frag_field = be_u16(&pkt[6..8]);
    let fragment_offset = frag_field & 0x1FFF;
    Ok(Ipv4Packet {
        src: [pkt[12], pkt[13], pkt[14], pkt[15]],
        dst: [pkt[16], pkt[17], pkt[18], pkt[19]],
        protocol: pkt[9],
        header_len,
        total_len,
        payload: &pkt[header_len..total_len],
        fragmented: (frag_field & 0x2000) != 0 || fragment_offset != 0,
        fragment_offset,
    })
}

// ---- IPv6 ----

/// IPv4 4 字节网络序 → 统一 `IpAddr`（流键跨 IPv4/IPv6 同类型）。
pub fn ipv4_addr(addr: [u8; 4]) -> IpAddr {
    IpAddr::V4(Ipv4Addr::from(addr))
}

/// IPv6 16 字节网络序 → `IpAddr`。
pub fn ipv6_addr(addr: [u8; 16]) -> IpAddr {
    IpAddr::V6(Ipv6Addr::from(addr))
}

/// IPv6 报文（仅承载解析所需字段；不支持分片重组）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Ipv6Packet<'a> {
    /// 源地址。
    pub src: IpAddr,
    /// 目的地址。
    pub dst: IpAddr,
    /// 扩展头链走完后的上层协议号（TCP = 6）。
    pub next_header: u8,
    /// 固定头 + 扩展头长度。
    pub header_len: usize,
    /// 固定头 + payload length。
    pub total_len: usize,
    /// 上层载荷（`header_len..total_len`）。
    pub payload: &'a [u8],
    /// 出现分片扩展头 → `payload` **不是**完整上层报文。
    pub fragmented: bool,
}

impl Ipv6Packet<'_> {
    /// 源地址串。
    pub fn src_str(&self) -> String {
        self.src.to_string()
    }

    /// 目的地址串。
    pub fn dst_str(&self) -> String {
        self.dst.to_string()
    }
}

/// 解析 IPv6 头与扩展头链；任何越界 / 版本不符 → `Err`（**禁止错位解析**）。
///
/// 支持 Hop-by-Hop / Routing / Destination Options / AH；遇到 Fragment 扩展头时
/// 标记 `fragmented=true` 并停止（TCP 分片不在本层重组；扫描统计按分片计数）。
pub fn parse_ipv6(pkt: &[u8]) -> Result<Ipv6Packet<'_>, ProtocolWireError> {
    if pkt.len() < IPV6_MIN_HEADER {
        return Err(ProtocolWireError::Ipv6TooShort { len: pkt.len() });
    }
    let version = pkt[0] >> 4;
    if version != 6 {
        return Err(ProtocolWireError::Ipv6VersionMismatch { version });
    }
    let payload_len = usize::from(be_u16(&pkt[4..6]));
    let total_len = IPV6_MIN_HEADER + payload_len;
    if total_len > pkt.len() {
        return Err(ProtocolWireError::Ipv6Truncated {
            payload_len,
            captured: pkt.len(),
        });
    }
    let src = ipv6_addr(pkt[8..24].try_into().expect("IPv6 src 固定 16 字节"));
    let dst = ipv6_addr(pkt[24..40].try_into().expect("IPv6 dst 固定 16 字节"));
    let mut next_header = pkt[6];
    let mut offset = IPV6_MIN_HEADER;
    let mut fragmented = false;
    loop {
        match next_header {
            IPV6_EXT_HOP_BY_HOP | IPV6_EXT_ROUTING | IPV6_EXT_DEST_OPTS => {
                if total_len < offset + 2 {
                    return Err(ProtocolWireError::Ipv6ExtensionHeaderInvalid {
                        offset,
                        header_len: 0,
                        len: total_len,
                    });
                }
                let header_len = (usize::from(pkt[offset + 1]) + 1) * 8;
                if total_len < offset + header_len {
                    return Err(ProtocolWireError::Ipv6ExtensionHeaderInvalid {
                        offset,
                        header_len,
                        len: total_len,
                    });
                }
                next_header = pkt[offset];
                offset += header_len;
            }
            IPV6_EXT_AUTH => {
                if total_len < offset + 2 {
                    return Err(ProtocolWireError::Ipv6ExtensionHeaderInvalid {
                        offset,
                        header_len: 0,
                        len: total_len,
                    });
                }
                let header_len = (usize::from(pkt[offset + 1]) + 2) * 4;
                if total_len < offset + header_len {
                    return Err(ProtocolWireError::Ipv6ExtensionHeaderInvalid {
                        offset,
                        header_len,
                        len: total_len,
                    });
                }
                next_header = pkt[offset];
                offset += header_len;
            }
            IPV6_EXT_FRAGMENT => {
                // 分片报文不重组：保留首片头之后的载荷不可当作完整 TCP 段。
                fragmented = true;
                break;
            }
            _ => break,
        }
    }
    Ok(Ipv6Packet {
        src,
        dst,
        next_header,
        header_len: offset,
        total_len,
        payload: &pkt[offset..total_len],
        fragmented,
    })
}

// ---- TCP ----

/// TCP 头（含切出的载荷）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TcpHeader<'a> {
    /// 源端口。
    pub src_port: u16,
    /// 目的端口。
    pub dst_port: u16,
    /// 序号。
    pub seq: u32,
    /// 确认号。
    pub ack: u32,
    /// 标志位（低 9 位）。
    pub flags: u16,
    /// 头长度（由 data offset 推出）。
    pub header_len: usize,
    /// 载荷。
    pub payload: &'a [u8],
}

/// 解析 TCP 头并切出载荷；头长非法 / 越界 → `Err`。
pub fn parse_tcp(seg: &[u8]) -> Result<TcpHeader<'_>, ProtocolWireError> {
    if seg.len() < TCP_MIN_HEADER {
        return Err(ProtocolWireError::TcpTooShort { len: seg.len() });
    }
    let src_port = be_u16(&seg[0..2]);
    let dst_port = be_u16(&seg[2..4]);
    let seq = u32::from_be_bytes([seg[4], seg[5], seg[6], seg[7]]);
    let ack = u32::from_be_bytes([seg[8], seg[9], seg[10], seg[11]]);
    let offset_flags = be_u16(&seg[12..14]);
    let header_len = usize::from(offset_flags >> 12) * 4;
    if header_len < TCP_MIN_HEADER || seg.len() < header_len {
        return Err(ProtocolWireError::TcpHeaderLenInvalid {
            header_len,
            len: seg.len(),
        });
    }
    Ok(TcpHeader {
        src_port,
        dst_port,
        seq,
        ack,
        flags: offset_flags & 0x01FF,
        header_len,
        payload: &seg[header_len..],
    })
}

/// TCP 标志位 → 可读串（如 `SYN,ACK`），用于诊断输出。
pub fn tcp_flag_names(flags: u16) -> String {
    let names: Vec<&str> = TCP_FLAG_BITS
        .iter()
        .filter(|(bit, _)| flags & bit != 0)
        .map(|(_, name)| *name)
        .collect();
    if names.is_empty() {
        "-".to_string()
    } else {
        names.join(",")
    }
}

// ---- 单向流标识与段 ----

/// 单向流标识（src→dst）。双向会话由 [`FlowKey::conversation`] 归一。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct FlowKey {
    /// 源地址（IPv4 / IPv6 统一类型）。
    pub src: IpAddr,
    /// 源端口。
    pub src_port: u16,
    /// 目的地址（IPv4 / IPv6 统一类型）。
    pub dst: IpAddr,
    /// 目的端口。
    pub dst_port: u16,
}

impl FlowKey {
    /// 反向流标识。
    pub fn reverse(&self) -> FlowKey {
        FlowKey {
            src: self.dst,
            src_port: self.dst_port,
            dst: self.src,
            dst_port: self.src_port,
        }
    }

    /// 无序端点对：同一条双向连接的两个方向得到相同结果。
    pub fn conversation(&self) -> ((IpAddr, u16), (IpAddr, u16)) {
        let a = (self.src, self.src_port);
        let b = (self.dst, self.dst_port);
        if a <= b {
            (a, b)
        } else {
            (b, a)
        }
    }

    /// 可读标签：`1.2.3.4:5678 -> 5.6.7.8:80` / `[fd00::2]:5678 -> [2408::1]:80`。
    pub fn label(&self) -> String {
        format!(
            "{}:{} -> {}:{}",
            self.src, self.src_port, self.dst, self.dst_port
        )
    }
}

/// 一帧的原始字节与其**到达时刻**（墙钟微秒，§4.3 口径：与 NDJSON `t_wall` 同钟）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RawFrame {
    /// 到达时刻（微秒）。
    pub ts_usec: u64,
    /// 链路层帧字节（TUN 出口 = 裸 IP 包）。
    pub data: Vec<u8>,
}

/// 一个 TCP 段（含其所属单向流标识）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TcpSegment {
    /// 到达时刻（微秒）。
    pub ts_usec: u64,
    /// 源地址（IPv4 / IPv6 统一类型）。
    pub src: IpAddr,
    /// 目的地址（IPv4 / IPv6 统一类型）。
    pub dst: IpAddr,
    /// 源端口。
    pub src_port: u16,
    /// 目的端口。
    pub dst_port: u16,
    /// 序号。
    pub seq: u32,
    /// 确认号。
    pub ack: u32,
    /// 标志位。
    pub flags: u16,
    /// 载荷（自持有，供重组层搬运）。
    pub payload: Vec<u8>,
}

impl TcpSegment {
    /// 所属单向流标识。
    pub fn key(&self) -> FlowKey {
        FlowKey {
            src: self.src,
            src_port: self.src_port,
            dst: self.dst,
            dst_port: self.dst_port,
        }
    }
}

/// 帧 → TCP 段；非 IPv4/IPv6 / 非 TCP / IP 分片 → `Ok(None)`（由统计计数，**不伪装成 TCP**）。
pub fn extract_tcp(
    frame: &[u8],
    dlt: i32,
    ts_usec: u64,
) -> Result<Option<TcpSegment>, ProtocolWireError> {
    let (net, payload) = parse_link(frame, dlt)?;
    let (src, dst, protocol, fragmented, tcp_payload) = match net {
        NetworkLayer::Ipv4 => {
            let ip = parse_ipv4(payload)?;
            (
                ipv4_addr(ip.src),
                ipv4_addr(ip.dst),
                ip.protocol,
                ip.fragmented,
                ip.payload,
            )
        }
        NetworkLayer::Ipv6 => {
            let ip = parse_ipv6(payload)?;
            (ip.src, ip.dst, ip.next_header, ip.fragmented, ip.payload)
        }
        NetworkLayer::Other => return Ok(None),
    };
    if protocol != IPPROTO_TCP || fragmented {
        return Ok(None);
    }
    let tcp = parse_tcp(tcp_payload)?;
    Ok(Some(TcpSegment {
        ts_usec,
        src,
        dst,
        src_port: tcp.src_port,
        dst_port: tcp.dst_port,
        seq: tcp.seq,
        ack: tcp.ack,
        flags: tcp.flags,
        payload: tcp.payload.to_vec(),
    }))
}

// ---- 帧扫描统计（诊断用：非 TCP / 截断 / 解析错误如实计数，不静默丢弃）----

/// 逐帧扫描的累计统计。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct FrameScanStats {
    /// 传入帧总数。
    pub frames: u64,
    /// IPv4 帧数。
    pub ipv4: u64,
    /// IPv6 帧数。
    pub ipv6: u64,
    /// 其它链路类型帧数。
    pub other_link: u64,
    /// IPv4/IPv6 中非 TCP 帧数。
    pub non_tcp: u64,
    /// IPv4/IPv6 分片帧数（IPv6 Fragment 扩展头不重组）。
    pub ip_fragments: u64,
    /// TCP 帧数。
    pub tcp_frames: u64,
    /// 带载荷的 TCP 帧数。
    pub tcp_with_payload: u64,
    /// 解析失败帧数。
    pub parse_errors: u64,
    /// 解析失败样例（最多 [`FrameScanStats::MAX_ERROR_SAMPLES`] 条，其余靠计数）。
    pub error_messages: Vec<String>,
    /// IP 协议号 → 帧数（ADR-040 D7：实测游戏 proto 分布；分片帧同样计入）。
    pub proto_histogram: BTreeMap<u8, u64>,
}

impl FrameScanStats {
    /// 错误样例上限。
    pub const MAX_ERROR_SAMPLES: usize = 5;

    /// 记一次解析失败：计数 + 留样例（超出上限只计数）。
    pub fn note_error(&mut self, msg: String) {
        self.parse_errors += 1;
        if self.error_messages.len() < Self::MAX_ERROR_SAMPLES {
            self.error_messages.push(msg);
        }
    }
}

/// 遍历帧，提取全部 TCP 段并累计统计。
///
/// 单帧解析失败**不中止整轮扫描**（真实流量采集偶有残缺帧），但会如实计数并保留样例错误，
/// 在上层报告中显式呈现（L1-019 允许显式降级，禁止静默吞掉）。
pub fn scan_frames(frames: &[RawFrame], dlt: i32) -> (Vec<TcpSegment>, FrameScanStats) {
    let mut stats = FrameScanStats::default();
    let mut segments: Vec<TcpSegment> = Vec::new();
    for frame in frames {
        stats.frames += 1;
        match parse_link(&frame.data, dlt) {
            Err(exc) => {
                stats.note_error(exc.to_string());
                continue;
            }
            Ok((NetworkLayer::Ipv6, payload)) => {
                stats.ipv6 += 1;
                let ip = match parse_ipv6(payload) {
                    Err(exc) => {
                        stats.note_error(exc.to_string());
                        continue;
                    }
                    Ok(ip) => ip,
                };
                *stats.proto_histogram.entry(ip.next_header).or_insert(0) += 1;
                if ip.fragmented {
                    stats.ip_fragments += 1;
                    continue;
                }
                if ip.next_header != IPPROTO_TCP {
                    stats.non_tcp += 1;
                    continue;
                }
                stats.tcp_frames += 1;
                match parse_tcp(ip.payload) {
                    Err(exc) => {
                        stats.note_error(exc.to_string());
                        continue;
                    }
                    Ok(tcp) => {
                        if !tcp.payload.is_empty() {
                            stats.tcp_with_payload += 1;
                        }
                        segments.push(TcpSegment {
                            ts_usec: frame.ts_usec,
                            src: ip.src,
                            dst: ip.dst,
                            src_port: tcp.src_port,
                            dst_port: tcp.dst_port,
                            seq: tcp.seq,
                            ack: tcp.ack,
                            flags: tcp.flags,
                            payload: tcp.payload.to_vec(),
                        });
                    }
                }
            }
            Ok((NetworkLayer::Other, _)) => {
                stats.other_link += 1;
                continue;
            }
            Ok((NetworkLayer::Ipv4, payload)) => {
                stats.ipv4 += 1;
                let ip = match parse_ipv4(payload) {
                    Err(exc) => {
                        stats.note_error(exc.to_string());
                        continue;
                    }
                    Ok(ip) => ip,
                };
                *stats.proto_histogram.entry(ip.protocol).or_insert(0) += 1;
                if ip.fragmented {
                    stats.ip_fragments += 1;
                    continue;
                }
                if ip.protocol != IPPROTO_TCP {
                    stats.non_tcp += 1;
                    continue;
                }
                stats.tcp_frames += 1;
                match parse_tcp(ip.payload) {
                    Err(exc) => {
                        stats.note_error(exc.to_string());
                        continue;
                    }
                    Ok(tcp) => {
                        if !tcp.payload.is_empty() {
                            stats.tcp_with_payload += 1;
                        }
                        segments.push(TcpSegment {
                            ts_usec: frame.ts_usec,
                            src: ipv4_addr(ip.src),
                            dst: ipv4_addr(ip.dst),
                            src_port: tcp.src_port,
                            dst_port: tcp.dst_port,
                            seq: tcp.seq,
                            ack: tcp.ack,
                            flags: tcp.flags,
                            payload: tcp.payload.to_vec(),
                        });
                    }
                }
            }
        }
    }
    (segments, stats)
}

// ---- TCP 流重组（按 seq，含 32 位回绕与缺口）----

/// 32 位序号模数。
pub const SEQ_MOD: u64 = 0x1_0000_0000;
/// 32 位序号半程。
pub const SEQ_HALF: u64 = 0x8000_0000;

/// `a - b` 的 32 位回绕有符号差值（`|差| < 2^31` 时语义正确）。
pub fn seq_delta(a: u32, b: u32) -> i64 {
    let d = u64::from(a.wrapping_sub(b));
    if d >= SEQ_HALF {
        d as i64 - SEQ_MOD as i64
    } else {
        d as i64
    }
}

/// run 内一段由**单个 TCP 段载荷**贡献的字节及其到达时刻。
///
/// `offset` 是该段载荷首字节在所在 run 内的偏移（重传重叠前缀已扣除）；
/// `length` 是它实际贡献的字节数；`ts_usec` 是该段的到达时刻。
///
/// 这是「字节 → 到达时刻」映射的唯一无损来源：`Be21Packet` 自身不携带时间戳，
/// 帧的墙钟时刻只能由此反查（禁止用流级 `first/last_ts_usec` 近似，L1-019）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FlowChunk {
    /// 该段载荷首字节在 run 内的偏移。
    pub offset: usize,
    /// 实际贡献的字节数。
    pub length: usize,
    /// 该段的到达时刻（微秒）。
    pub ts_usec: u64,
}

/// 一段**连续**的会话字节流（run 之间必有缺口，禁止当成连续流跨读）。
///
/// `chunks` 逐段登记「哪一段字节由哪个 TCP 段（何时到达）贡献」，
/// 使 run 内任意偏移都能无损映射到真实到达时刻。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FlowRun {
    /// 起始序号。
    pub start_seq: u32,
    /// 连续字节。
    pub data: Vec<u8>,
    /// 逐段到达时刻登记。
    pub chunks: Vec<FlowChunk>,
}

impl FlowRun {
    /// run 内 `offset` 处字节的到达时刻（承载它的段）；越界或无映射 → `None`。
    pub fn ts_at(&self, offset: usize) -> Option<u64> {
        self.chunks
            .iter()
            .find(|c| c.offset <= offset && offset < c.offset + c.length)
            .map(|c| c.ts_usec)
    }
}

/// 单向流的重组结果（乱序 / 重传 / 缺口如实登记）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReassembledFlow {
    /// 单向流标识。
    pub key: FlowKey,
    /// 连续 run 序列（run 之间必有缺口）。
    pub runs: Vec<FlowRun>,
    /// 参与重组的带载荷段数。
    pub segments: u64,
    /// 乱序段数。
    pub out_of_order: u64,
    /// 重传（重叠）字节数。
    pub retransmitted_bytes: u64,
    /// 缺口列表：`(缺失起始 seq, 缺失字节数)`。
    pub gaps: Vec<(u32, usize)>,
    /// 首个带载荷段的到达时刻（`0` = 无带载荷段，同 `flows.py` 哨兵语义）。
    pub first_ts_usec: u64,
    /// 末个带载荷段的到达时刻。
    pub last_ts_usec: u64,
}

impl ReassembledFlow {
    /// 全部 run 的字节总数（**不含**缺口字节）。
    pub fn total_bytes(&self) -> usize {
        self.runs.iter().map(|r| r.data.len()).sum()
    }

    /// 是否存在缺口。
    pub fn has_gap(&self) -> bool {
        !self.gaps.is_empty()
    }

    /// `(run_index, offset)` 处字节的到达时刻（帧 `t_wall` 的取得入口）；越界 → `None`。
    pub fn ts_at(&self, run_index: usize, offset: usize) -> Option<u64> {
        self.runs.get(run_index).and_then(|r| r.ts_at(offset))
    }

    /// 转换为 `be21` 层入参的 run 序列（`scan_flow` / `scan_run` 的输入）。
    pub fn wire_runs(&self) -> Vec<WireRun> {
        self.runs
            .iter()
            .map(|r| WireRun::new(r.start_seq, r.data.clone()))
            .collect()
    }
}

impl FrameClock for ReassembledFlow {
    fn ts_at(&self, run_index: usize, stream_offset: usize) -> Option<u64> {
        ReassembledFlow::ts_at(self, run_index, stream_offset)
    }
}

/// 按 TCP seq 重组单向流；乱序进 pending 缓冲，缺口显式登记。
#[derive(Debug, Clone)]
pub struct FlowReassembler {
    /// 单向流标识。
    pub key: FlowKey,
    runs: Vec<Vec<u8>>,
    run_starts: Vec<u32>,
    run_chunks: Vec<Vec<FlowChunk>>,
    next_seq: Option<u32>,
    /// seq → (载荷, 到达时刻)；时刻随载荷一并暂存，补齐时才能正确落到 run 的对应字节。
    pending: HashMap<u32, (Vec<u8>, u64)>,
    /// 参与重组的带载荷段数。
    pub segments: u64,
    /// 乱序段数。
    pub out_of_order: u64,
    /// 重传（重叠）字节数。
    pub retransmitted_bytes: u64,
    /// 缺口列表。
    pub gaps: Vec<(u32, usize)>,
    /// 首个带载荷段的到达时刻。
    pub first_ts_usec: u64,
    /// 末个带载荷段的到达时刻。
    pub last_ts_usec: u64,
}

impl FlowReassembler {
    /// 新建某单向流的重组器。
    pub fn new(key: FlowKey) -> FlowReassembler {
        FlowReassembler {
            key,
            runs: Vec::new(),
            run_starts: Vec::new(),
            run_chunks: Vec::new(),
            next_seq: None,
            pending: HashMap::new(),
            segments: 0,
            out_of_order: 0,
            retransmitted_bytes: 0,
            gaps: Vec::new(),
            first_ts_usec: 0,
            last_ts_usec: 0,
        }
    }

    /// 喂入一个 TCP 段。
    pub fn add(&mut self, seg: &TcpSegment) {
        let payload = &seg.payload;
        if payload.is_empty() {
            return; // 纯 ACK / SYN / FIN 无载荷，不参与字节流
        }
        self.segments += 1;
        if self.first_ts_usec == 0 {
            self.first_ts_usec = seg.ts_usec;
        }
        self.last_ts_usec = seg.ts_usec;

        let next = match self.next_seq {
            None => {
                self.start_run(seg.seq, payload, seg.ts_usec);
                self.flush_pending();
                return;
            }
            Some(next) => next,
        };

        let delta = seq_delta(seg.seq, next);
        if delta == 0 {
            self.append(payload, seg.ts_usec);
            self.flush_pending();
            return;
        }
        if delta < 0 {
            // 起点早于期望 → 重传 / 部分重叠：截掉已知前缀，仅追加新增部分
            let overlap = (-delta) as usize;
            if overlap >= payload.len() {
                self.retransmitted_bytes += payload.len() as u64;
                return;
            }
            self.retransmitted_bytes += overlap as u64;
            self.append(&payload[overlap..], seg.ts_usec);
            self.flush_pending();
            return;
        }
        // delta > 0：乱序（中间有缺口）→ 暂存，等缺失段到达；已有更短的暂存载荷则替换为更长的
        self.out_of_order += 1;
        let replace = match self.pending.get(&seg.seq) {
            Some((existing, _)) => payload.len() > existing.len(),
            None => true,
        };
        if replace {
            self.pending.insert(seg.seq, (payload.clone(), seg.ts_usec));
        }
    }

    fn start_run(&mut self, start_seq: u32, payload: &[u8], ts_usec: u64) {
        self.runs.push(payload.to_vec());
        self.run_starts.push(start_seq);
        self.run_chunks.push(vec![FlowChunk {
            offset: 0,
            length: payload.len(),
            ts_usec,
        }]);
        self.next_seq = Some(start_seq.wrapping_add(payload.len() as u32));
    }

    fn append(&mut self, payload: &[u8], ts_usec: u64) {
        let offset = self.runs.last().map(|r| r.len()).unwrap_or(0);
        if let Some(run) = self.runs.last_mut() {
            run.extend_from_slice(payload);
        }
        if let Some(chunks) = self.run_chunks.last_mut() {
            chunks.push(FlowChunk {
                offset,
                length: payload.len(),
                ts_usec,
            });
        }
        if let Some(next) = self.next_seq {
            self.next_seq = Some(next.wrapping_add(payload.len() as u32));
        }
    }

    fn flush_pending(&mut self) {
        while let Some(next) = self.next_seq {
            match self.pending.remove(&next) {
                None => return,
                Some((payload, ts_usec)) => self.append(&payload, ts_usec),
            }
        }
    }

    /// 在线缺口重同步：把滞留 `pending` 按 [`finalize`] 同口径判为缺口并另起 run。
    ///
    /// 实时管线在**采集链路丢包造成永久缺口**时调用（缺失段永不到达，`pending` 会无限滞留，
    /// 在线 `snapshot()` 又恒不含 pending ⇒ 解码永久停住）；不消费 `self`，返回本次新登记
    /// 的缺口数（0 = 无 pending 或仍能补齐）。调用方须先按到达时刻确认超时（见
    /// [`Self::resync_stale_gaps`]），否则会把正常跨批乱序误判为缺口。
    pub fn flush_pending_gaps(&mut self) -> usize {
        let Some(&anchor) = self.run_starts.first() else {
            self.pending.clear();
            return 0;
        };
        let gaps_before = self.gaps.len();
        let mut seqs: Vec<u32> = self.pending.keys().copied().collect();
        seqs.sort_by_key(|s| seq_delta(*s, anchor));
        for seq in seqs {
            let (payload, ts_usec) = match self.pending.remove(&seq) {
                Some(entry) => entry,
                None => continue,
            };
            let next = match self.next_seq {
                // 理论不可达（已有 run 则必有 next_seq）
                None => {
                    self.start_run(seq, &payload, ts_usec);
                    continue;
                }
                Some(next) => next,
            };
            let delta = seq_delta(seq, next);
            if delta == 0 {
                self.append(&payload, ts_usec);
                continue;
            }
            if delta < 0 {
                let overlap = (-delta) as usize;
                if overlap >= payload.len() {
                    self.retransmitted_bytes += payload.len() as u64;
                    continue;
                }
                self.retransmitted_bytes += overlap as u64;
                self.append(&payload[overlap..], ts_usec);
                continue;
            }
            self.gaps.push((next, delta as usize));
            self.start_run(seq, &payload, ts_usec);
        }
        self.gaps.len() - gaps_before
    }

    /// 在线缺口**超时**重同步：仅当最早的 pending 段到达时刻距 `now_ts_usec` 已达
    /// `max_wait_usec` 时才执行 [`Self::flush_pending_gaps`]。正常 TCP 乱序重传通常毫秒级
    /// 补齐；超时仍未补齐 = 采集链路丢包造成的永久缺口，继续等待永远不会成功。
    /// 返回本次新登记缺口数（0 = 无 pending 或未超时）。
    pub fn resync_stale_gaps(&mut self, now_ts_usec: u64, max_wait_usec: u64) -> usize {
        let oldest = self.pending.values().map(|(_, ts)| *ts).min();
        match oldest {
            Some(ts) if now_ts_usec.saturating_sub(ts) >= max_wait_usec => self.flush_pending_gaps(),
            _ => 0,
        }
    }

    /// 收尾：仍留在 pending 的段说明其前序字节没抓到，据实登记缺口后另起 run。
    pub fn finalize(mut self) -> ReassembledFlow {
        self.flush_pending_gaps();
        self.pending.clear();

        let runs: Vec<FlowRun> = std::mem::take(&mut self.run_starts)
            .into_iter()
            .zip(std::mem::take(&mut self.runs))
            .zip(std::mem::take(&mut self.run_chunks))
            .map(|((start_seq, data), chunks)| FlowRun {
                start_seq,
                data,
                chunks,
            })
            .collect();
        ReassembledFlow {
            key: self.key,
            runs,
            segments: self.segments,
            out_of_order: self.out_of_order,
            retransmitted_bytes: self.retransmitted_bytes,
            gaps: self.gaps,
            first_ts_usec: self.first_ts_usec,
            last_ts_usec: self.last_ts_usec,
        }
    }
}

/// `FlowReassembler` 的在线只读视图：单个已连续 run（`snapshot()` 产物；借用，零数据拷贝）。
///
/// 与 [`FlowRun`]（`finalize` 物化产物）同形；`to_wire_run` 物化为 be21 层入参，
/// 增量消费方应优先借用 `data` 切片直扫（避免整 run 拷贝，L1-015）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SnapshotRun<'a> {
    /// 起始序号。
    pub start_seq: u32,
    /// 连续字节（借用）。
    pub data: &'a [u8],
    /// 逐段到达时刻登记（借用）。
    pub chunks: &'a [FlowChunk],
}

impl SnapshotRun<'_> {
    /// run 内 `offset` 处字节的到达时刻（同 [`FlowRun::ts_at`]）；越界或无映射 → `None`。
    pub fn ts_at(&self, offset: usize) -> Option<u64> {
        self.chunks
            .iter()
            .find(|c| c.offset <= offset && offset < c.offset + c.length)
            .map(|c| c.ts_usec)
    }

    /// 物化为 be21 层入参（**数据拷贝**；仅整 run 消费场景使用）。
    pub fn to_wire_run(&self) -> WireRun {
        WireRun::new(self.start_seq, self.data.to_vec())
    }
}

/// `FlowReassembler` 的在线只读快照（`snapshot()` 产物；`finalize` 的**非消费**姊妹出口）。
///
/// 与 [`ReassembledFlow`] 字段同形，语义差异（如实登记）：`finalize` 消费 self 并把残留
/// `pending` 判缺口后另起 run；`snapshot` 不消费、不动状态，残留 pending **保持 pending**——
/// 因此带残留 pending 时两者不等价，且 `runs` 恒不含 pending 字节（**绝不跨缺口拼接**）；
/// 全部段已按序落 run 时两者逐条一致。在线取流（B2-2）按此增量消费，禁再走
/// `clone().finalize()` 绕行（那会把 pending 伪造成缺口）；丢包导致的永久缺口须由管线先
/// 调用 [`FlowReassembler::resync_stale_gaps`] 显式另起 run（会登记 `gaps`），否则 pending
/// 会无限滞留、在线解码停在缺口处。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Snapshot<'a> {
    /// 已连续成 run 的段序列（run 之间必有缺口；pending 字节不在其中）。
    pub runs: Vec<SnapshotRun<'a>>,
    /// 已登记缺口（`finalize`，或在线 `flush_pending_gaps` / `resync_stale_gaps` 显式重同步时
    /// 登记；保留字段以与 `finalize` 产物同形对账）。
    pub gaps: &'a [(u32, usize)],
    /// 仍滞留 pending 的段数（乱序等待前序补齐；诊断用）。
    pub pending_count: usize,
}

impl FlowReassembler {
    /// 在线只读快照：**不消费 self、不改任何内部状态**（离线 `finalize` / 在线 `snapshot`
    /// 两出口并存，L1-016：同一条重组逻辑，两种消费形态）。
    pub fn snapshot(&self) -> Snapshot<'_> {
        Snapshot {
            runs: self
                .runs
                .iter()
                .zip(&self.run_starts)
                .zip(&self.run_chunks)
                .map(|((data, start_seq), chunks)| SnapshotRun {
                    start_seq: *start_seq,
                    data,
                    chunks,
                })
                .collect(),
            gaps: &self.gaps,
            pending_count: self.pending.len(),
        }
    }
}

/// 按单向流分组重组；返回顺序 = **各流首次出现顺序**（确定性，同 `flows.py`）。
pub fn reassemble(segments: &[TcpSegment]) -> Vec<ReassembledFlow> {
    let mut groups: HashMap<FlowKey, FlowReassembler> = HashMap::new();
    let mut order: Vec<FlowKey> = Vec::new();
    for seg in segments {
        let key = seg.key();
        match groups.entry(key) {
            Entry::Occupied(mut slot) => slot.get_mut().add(seg),
            Entry::Vacant(slot) => {
                order.push(key);
                slot.insert(FlowReassembler::new(key)).add(seg);
            }
        }
    }
    order
        .into_iter()
        .filter_map(|key| groups.remove(&key))
        .map(FlowReassembler::finalize)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 构造 IPv4 + TCP 帧（校验和一律填 0：本层不校验和，只做结构解析）。
    fn ipv4_tcp(
        src: [u8; 4],
        dst: [u8; 4],
        sport: u16,
        dport: u16,
        seq: u32,
        payload: &[u8],
    ) -> Vec<u8> {
        ipv4_tcp_flagged(src, dst, sport, dport, seq, 0x18, payload)
    }

    fn ipv4_tcp_flagged(
        src: [u8; 4],
        dst: [u8; 4],
        sport: u16,
        dport: u16,
        seq: u32,
        flags: u16,
        payload: &[u8],
    ) -> Vec<u8> {
        let total = IPV4_MIN_HEADER + TCP_MIN_HEADER + payload.len();
        let mut pkt = vec![0u8; IPV4_MIN_HEADER + TCP_MIN_HEADER];
        pkt[0] = 0x45;
        pkt[2..4].copy_from_slice(&(total as u16).to_be_bytes());
        pkt[8] = 64;
        pkt[9] = IPPROTO_TCP;
        pkt[12..16].copy_from_slice(&src);
        pkt[16..20].copy_from_slice(&dst);
        pkt[20..22].copy_from_slice(&sport.to_be_bytes());
        pkt[22..24].copy_from_slice(&dport.to_be_bytes());
        pkt[24..28].copy_from_slice(&seq.to_be_bytes());
        pkt[32] = 0x50;
        pkt[33] = (flags & 0xFF) as u8;
        pkt.extend_from_slice(payload);
        pkt
    }

    /// 构造 IPv6 + TCP 帧（无扩展头；校验和填 0，本层不校验）。
    fn ipv6_tcp(
        src: [u8; 16],
        dst: [u8; 16],
        sport: u16,
        dport: u16,
        seq: u32,
        payload: &[u8],
    ) -> Vec<u8> {
        let payload_len = TCP_MIN_HEADER + payload.len();
        let mut pkt = vec![0u8; IPV6_MIN_HEADER + TCP_MIN_HEADER];
        pkt[0] = 0x60;
        pkt[4..6].copy_from_slice(&(payload_len as u16).to_be_bytes());
        pkt[6] = IPPROTO_TCP;
        pkt[7] = 64;
        pkt[8..24].copy_from_slice(&src);
        pkt[24..40].copy_from_slice(&dst);
        pkt[40..42].copy_from_slice(&sport.to_be_bytes());
        pkt[42..44].copy_from_slice(&dport.to_be_bytes());
        pkt[44..48].copy_from_slice(&seq.to_be_bytes());
        pkt[52] = 0x50;
        pkt[53] = 0x18;
        pkt.extend_from_slice(payload);
        pkt
    }

    #[test]
    fn raw_dlt_classifies_by_version() {
        let frame = ipv4_tcp([10, 0, 0, 1], [10, 0, 0, 2], 1, 2, 0, b"hi");
        let (layer, body) = parse_link(&frame, DLT_RAW).unwrap();
        assert_eq!(layer, NetworkLayer::Ipv4);
        assert_eq!(body.len(), frame.len());
        assert_eq!(layer.code(), "ipv4");

        let mut v6 = frame.clone();
        v6[0] = 0x60;
        assert_eq!(parse_link(&v6, DLT_RAW).unwrap().0, NetworkLayer::Ipv6);

        let mut other = frame.clone();
        other[0] = 0x00;
        assert_eq!(parse_link(&other, DLT_RAW).unwrap().0, NetworkLayer::Other);

        assert!(matches!(
            parse_link(&[], DLT_RAW),
            Err(ProtocolWireError::LinkFrameTooShort { len: 0, .. })
        ));
    }

    #[test]
    fn en10mb_and_vlan_and_null() {
        let ippkt = ipv4_tcp([1, 1, 1, 1], [2, 2, 2, 2], 80, 90, 5, b"x");
        let mut eth = vec![0u8; ETH_HEADER_LEN];
        eth[12..14].copy_from_slice(&ETHERTYPE_IPV4.to_be_bytes());
        eth.extend_from_slice(&ippkt);
        assert_eq!(parse_link(&eth, DLT_EN10MB).unwrap().0, NetworkLayer::Ipv4);

        // 802.1Q：ethertype 换 VLAN，真实类型在标签 +2..+4
        let mut tagged = vec![0u8; ETH_HEADER_LEN];
        tagged[12..14].copy_from_slice(&ETHERTYPE_VLAN.to_be_bytes());
        let mut tag = vec![0u8; VLAN_TAG_LEN];
        tag[2..4].copy_from_slice(&ETHERTYPE_IPV4.to_be_bytes());
        tagged.extend_from_slice(&tag);
        tagged.extend_from_slice(&ippkt);
        assert_eq!(parse_link(&tagged, DLT_EN10MB).unwrap().0, NetworkLayer::Ipv4);

        let mut lo = 2u32.to_be_bytes().to_vec();
        lo.extend_from_slice(&ippkt);
        assert_eq!(parse_link(&lo, DLT_NULL).unwrap().0, NetworkLayer::Ipv4);
        let mut lo_le = 2u32.to_le_bytes().to_vec();
        lo_le.extend_from_slice(&ippkt);
        assert_eq!(parse_link(&lo_le, DLT_NULL).unwrap().0, NetworkLayer::Ipv4);

        assert!(matches!(
            parse_link(&[0u8; 10], DLT_EN10MB),
            Err(ProtocolWireError::LinkFrameTooShort { need: 14, .. })
        ));
        assert!(matches!(
            parse_link(&[0u8; 4], 999),
            Err(ProtocolWireError::UnsupportedDlt { dlt: 999 })
        ));
    }

    #[test]
    fn ipv4_fragments_and_truncation_are_explicit() {
        let mut pkt = ipv4_tcp([10, 0, 0, 1], [10, 0, 0, 2], 1, 2, 0, b"abc");
        pkt[6..8].copy_from_slice(&0x2000u16.to_be_bytes()); // MF
        let ip = parse_ipv4(&pkt).unwrap();
        assert!(ip.fragmented);
        assert_eq!(ip.src_str(), "10.0.0.1");

        let mut truncated = ipv4_tcp([10, 0, 0, 1], [10, 0, 0, 2], 1, 2, 0, b"abc");
        truncated.truncate(30);
        assert!(matches!(
            parse_ipv4(&truncated),
            Err(ProtocolWireError::Ipv4Truncated { .. })
        ));
    }

    #[test]
    fn tcp_parse_and_flags() {
        let pkt = ipv4_tcp_flagged([10, 0, 0, 1], [10, 0, 0, 2], 1234, 5678, 9, 0x12, b"body");
        let seg = extract_tcp(&pkt, DLT_RAW, 42).unwrap().unwrap();
        assert_eq!(seg.seq, 9);
        assert_eq!(seg.payload, b"body");
        assert_eq!(seg.ts_usec, 42);
        assert_eq!(
            seg.key(),
            FlowKey {
                src: ipv4_addr([10, 0, 0, 1]),
                src_port: 1234,
                dst: ipv4_addr([10, 0, 0, 2]),
                dst_port: 5678
            }
        );
        assert_eq!(seg.key().label(), "10.0.0.1:1234 -> 10.0.0.2:5678");
        assert_eq!(tcp_flag_names(0x12), "ACK,SYN");
        assert_eq!(tcp_flag_names(0), "-");

        let mut short = vec![0u8; 10];
        short[0] = 0x45;
        assert!(matches!(
            parse_tcp(&short),
            Err(ProtocolWireError::TcpTooShort { len: 10 })
        ));
    }

    #[test]
    fn ipv6_tcp_parse_and_flow_key() {
        let src = [0xfd, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2];
        let dst = [0x24, 0x08, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1];
        let pkt = ipv6_tcp(src, dst, 1234, 5678, 9, b"body");
        let seg = extract_tcp(&pkt, DLT_RAW, 42).unwrap().unwrap();
        assert_eq!(seg.src, ipv6_addr(src));
        assert_eq!(seg.dst, ipv6_addr(dst));
        assert_eq!(seg.seq, 9);
        assert_eq!(seg.payload, b"body");
        assert_eq!(seg.ts_usec, 42);
        assert_eq!(seg.key().label(), "fd00::2:1234 -> 2408:101:101::1:5678");

        // 扩展头：Hop-by-Hop（8 字节）后接 TCP
        let mut ext = Vec::new();
        ext.extend_from_slice(&pkt[..40]);
        ext[6] = IPV6_EXT_HOP_BY_HOP;
        let tcp = &pkt[40..];
        ext.extend_from_slice(&[IPPROTO_TCP, 0, 0, 0, 0, 0, 0, 0]);
        ext.extend_from_slice(tcp);
        let payload_len = 8 + tcp.len();
        ext[4..6].copy_from_slice(&(payload_len as u16).to_be_bytes());
        let ip = parse_ipv6(&ext).unwrap();
        assert_eq!(ip.next_header, IPPROTO_TCP);
        assert_eq!(ip.header_len, 48);
        assert_eq!(ip.payload, tcp);

        // 分片头：显式 fragmented，不伪装成完整 TCP
        let mut frag = ext[..40].to_vec();
        frag[6] = IPV6_EXT_FRAGMENT;
        frag[4..6].copy_from_slice(&8u16.to_be_bytes());
        frag.extend_from_slice(&[0u8; 8]);
        let ip = parse_ipv6(&frag).unwrap();
        assert!(ip.fragmented);
        assert_eq!(ip.header_len, IPV6_MIN_HEADER);

        // 截断：payload_len 超出实际捕获
        let mut truncated = pkt.clone();
        truncated[4..6].copy_from_slice(&999u16.to_be_bytes());
        assert!(matches!(
            parse_ipv6(&truncated),
            Err(ProtocolWireError::Ipv6Truncated { .. })
        ));
    }

    #[test]
    fn scan_frames_counts_everything() {
        let tcp = ipv4_tcp([10, 0, 0, 1], [10, 0, 0, 2], 1, 2, 0, b"a");
        let mut udp = ipv4_tcp([10, 0, 0, 1], [10, 0, 0, 2], 1, 2, 0, b"a");
        udp[9] = 17;
        let mut frag = ipv4_tcp([10, 0, 0, 1], [10, 0, 0, 2], 1, 2, 0, b"a");
        frag[6..8].copy_from_slice(&0x2000u16.to_be_bytes());
        let frames = vec![
            RawFrame {
                ts_usec: 1,
                data: tcp,
            },
            RawFrame {
                ts_usec: 2,
                data: udp,
            },
            RawFrame {
                ts_usec: 3,
                data: frag,
            },
            RawFrame {
                ts_usec: 4,
                data: ipv6_tcp(
                    [0xfd, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2],
                    [0x24, 0x08, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1],
                    3,
                    4,
                    0,
                    b"b",
                ),
            },
            RawFrame {
                ts_usec: 5,
                data: Vec::new(), // 空帧 → 解析失败（如实计数，不静默丢弃）
            },
            RawFrame {
                ts_usec: 6,
                data: vec![0x00, 0x11], // 版本号 0 → 其它链路类型
            },
        ];
        let (segments, stats) = scan_frames(&frames, DLT_RAW);
        assert_eq!(segments.len(), 2);
        assert_eq!(segments[0].payload, b"a");
        assert_eq!(segments[1].payload, b"b");
        assert_eq!(stats.frames, 6);
        assert_eq!(stats.ipv4, 3);
        assert_eq!(stats.ipv6, 1);
        assert_eq!(stats.other_link, 1);
        assert_eq!(stats.non_tcp, 1);
        assert_eq!(stats.ip_fragments, 1);
        assert_eq!(stats.tcp_frames, 2);
        assert_eq!(stats.tcp_with_payload, 2);
        assert_eq!(stats.proto_histogram.get(&IPPROTO_TCP), Some(&3));
        assert_eq!(stats.proto_histogram.get(&17), Some(&1));
        assert_eq!(stats.parse_errors, 1);
        assert_eq!(stats.error_messages.len(), 1);
    }

    /// 构造单向流（10.0.0.1:1000 → 10.0.0.2:2000）上的一个 TCP 段。
    fn seg(seq: u32, payload: &[u8], ts_usec: u64) -> TcpSegment {
        TcpSegment {
            ts_usec,
            src: ipv4_addr([10, 0, 0, 1]),
            dst: ipv4_addr([10, 0, 0, 2]),
            src_port: 1000,
            dst_port: 2000,
            seq,
            ack: 0,
            flags: 0x18,
            payload: payload.to_vec(),
        }
    }

    #[test]
    fn seq_delta_handles_wraparound() {
        assert_eq!(seq_delta(110, 100), 10);
        assert_eq!(seq_delta(100, 110), -10);
        assert_eq!(seq_delta(100, 100), 0);
        // 32 位回绕：0xFFFF_FFFF 之后是 0
        assert_eq!(seq_delta(0, 0xFFFF_FFFF), 1);
        assert_eq!(seq_delta(0xFFFF_FFFF, 0), -1);
    }

    #[test]
    fn reassemble_in_order_keeps_per_segment_clock() {
        let segments = vec![
            seg(100, b"abc", 10),
            seg(103, b"def", 20),
            seg(106, b"", 30), // 纯 ACK：不参与字节流，也不影响时刻
        ];
        let flows = reassemble(&segments);
        assert_eq!(flows.len(), 1);
        let flow = &flows[0];
        assert_eq!(flow.key.label(), "10.0.0.1:1000 -> 10.0.0.2:2000");
        assert_eq!(flow.runs.len(), 1);
        assert_eq!(flow.runs[0].data, b"abcdef");
        assert_eq!(flow.runs[0].start_seq, 100);
        assert_eq!(flow.total_bytes(), 6);
        assert!(!flow.has_gap());
        assert_eq!(flow.segments, 2);
        assert_eq!(flow.out_of_order, 0);
        assert_eq!(flow.first_ts_usec, 10);
        assert_eq!(flow.last_ts_usec, 20);
        // 逐段时刻无损：run 内每个偏移都能反查到承载它的段
        assert_eq!(flow.ts_at(0, 0), Some(10));
        assert_eq!(flow.ts_at(0, 2), Some(10));
        assert_eq!(flow.ts_at(0, 3), Some(20));
        assert_eq!(flow.ts_at(0, 5), Some(20));
        assert_eq!(flow.ts_at(0, 6), None);
        assert_eq!(flow.ts_at(1, 0), None);
        // FrameClock 生产实现：帧侧只能经此反查墙钟
        let clock: &dyn FrameClock = flow;
        assert_eq!(clock.ts_at(0, 4), Some(20));
        // 喂 be21 层的 run 序列
        let runs = flow.wire_runs();
        assert_eq!(runs.len(), 1);
        assert_eq!(runs[0].data, b"abcdef");
    }

    #[test]
    fn reassemble_out_of_order_splits_runs_at_gap() {
        let segments = vec![
            seg(200, b"aaaa", 5),
            seg(210, b"cccc", 7), // 乱序（缺 206..210）→ pending
            seg(204, b"bb", 6),   // 补齐到 206
        ];
        let flows = reassemble(&segments);
        assert_eq!(flows.len(), 1);
        let flow = &flows[0];
        assert_eq!(flow.out_of_order, 1);
        assert!(flow.has_gap());
        assert_eq!(flow.gaps, vec![(206, 4)]);
        // 缺口处断开：绝不跨缺口拼接
        assert_eq!(flow.runs.len(), 2);
        assert_eq!(flow.runs[0].data, b"aaaabb");
        assert_eq!(flow.runs[1].data, b"cccc");
        assert_eq!(flow.runs[1].start_seq, 210);
        assert_eq!(flow.total_bytes(), 10);
        // run 间的时刻各自独立
        assert_eq!(flow.ts_at(0, 5), Some(6));
        assert_eq!(flow.ts_at(1, 0), Some(7));
    }

    #[test]
    fn reassemble_truncates_retransmission_overlap() {
        let segments = vec![
            seg(300, b"hello", 1),
            seg(302, b"llo world", 2), // 重叠 3 字节：只追加 " world"
            seg(300, b"hello", 3),     // 完全重传：不贡献字节
        ];
        let flows = reassemble(&segments);
        let flow = &flows[0];
        assert_eq!(flow.runs.len(), 1);
        assert_eq!(flow.runs[0].data, b"hello world");
        assert_eq!(flow.retransmitted_bytes, 3 + 5);
        assert_eq!(flow.out_of_order, 0);
        assert_eq!(flow.ts_at(0, 5), Some(2));
    }

    #[test]
    fn reassemble_groups_flows_in_first_seen_order() {
        let mut other = seg(1, b"z", 9);
        other.src_port = 5555;
        let segments = vec![seg(0, b"a", 1), other, seg(1, b"b", 2)];
        let flows = reassemble(&segments);
        assert_eq!(flows.len(), 2);
        assert_eq!(flows[0].key.src_port, 1000);
        assert_eq!(flows[0].runs[0].data, b"ab");
        assert_eq!(flows[1].key.src_port, 5555);
        // 反向流的 key 与 conversation 归一
        assert_eq!(flows[1].key.reverse().src_port, 2000);
        assert_eq!(flows[1].key.conversation(), flows[1].key.reverse().conversation());
    }

    /// 喂完一段序列（两个出口各喂一份，互不影响）。
    fn feed_all(reassembler: &mut FlowReassembler, segments: &[TcpSegment]) {
        for s in segments {
            reassembler.add(s);
        }
    }

    fn assert_runs_identical(snapshot: &Snapshot<'_>, flow: &ReassembledFlow) {
        assert_eq!(snapshot.runs.len(), flow.runs.len(), "run 数不一致");
        for (index, (s, f)) in snapshot.runs.iter().zip(&flow.runs).enumerate() {
            assert_eq!(s.start_seq, f.start_seq, "run#{index} 起始序号不一致");
            assert_eq!(s.data, f.data.as_slice(), "run#{index} 字节不一致");
            assert_eq!(s.chunks, f.chunks.as_slice(), "run#{index} 逐段时刻不一致");
        }
        // 逐点时刻反查一致（帧墙钟唯一合法来源，禁流级近似）
        for (index, f) in flow.runs.iter().enumerate() {
            for off in (0..f.data.len()).step_by(3) {
                assert_eq!(
                    snapshot.runs[index].ts_at(off),
                    f.ts_at(off),
                    "run#{index}@{} 时刻反查不一致",
                    off
                );
            }
        }
    }

    #[test]
    fn snapshot_equals_finalize_for_fully_delivered_stream() {
        // 乱序 + 补齐后全部落 run（无残留 pending）⇒ 两出口逐条一致
        let segments = vec![
            seg(200, b"aaaa", 5),
            seg(206, b"ghi", 30), // 乱序（缺 204..206）→ pending
            seg(204, b"ef", 6),   // 补齐 + flush pending
        ];
        let mut online = FlowReassembler::new(segments[0].key());
        feed_all(&mut online, &segments);
        let mut offline = FlowReassembler::new(segments[0].key());
        feed_all(&mut offline, &segments);
        let snapshot = online.snapshot();
        let flow = offline.finalize();
        assert_eq!(snapshot.pending_count, 0);
        assert!(snapshot.gaps.is_empty());
        assert_eq!(flow.runs.len(), 1);
        assert_eq!(flow.runs[0].data, b"aaaaefghi");
        assert_runs_identical(&snapshot, &flow);
    }

    #[test]
    fn snapshot_keeps_pending_and_never_crosses_gap() {
        // 残留 pending（缺口未补齐）：snapshot 不跨缺口拼接，finalize 判缺口另起 run
        let segments = vec![seg(200, b"aaaa", 5), seg(210, b"cccc", 7)];
        let mut online = FlowReassembler::new(segments[0].key());
        feed_all(&mut online, &segments);
        let mut offline = FlowReassembler::new(segments[0].key());
        feed_all(&mut offline, &segments);
        let snapshot = online.snapshot();
        let flow = offline.finalize();
        // snapshot 侧：pending 1 段、仅 1 个 run、不含 pending 字节
        assert_eq!(snapshot.pending_count, 1);
        assert_eq!(snapshot.runs.len(), 1);
        assert_eq!(snapshot.runs[0].data, b"aaaa");
        assert_eq!(snapshot.runs[0].start_seq, 200);
        assert!(snapshot.gaps.is_empty());
        // finalize 侧：把同一段 pending 判为缺口 (204,6) 后另起 run
        assert_eq!(flow.gaps, vec![(204, 6)]);
        assert_eq!(flow.runs.len(), 2);
        assert_eq!(flow.runs[1].data, b"cccc");
        // 已落 run 部分两出口一致（前缀稳定）
        assert_eq!(snapshot.runs[0].data, flow.runs[0].data.as_slice());
        assert_eq!(snapshot.runs[0].chunks, flow.runs[0].chunks.as_slice());
    }

    #[test]
    fn snapshot_resync_stale_gap_restarts_run_and_records_gap() {
        // 采集链路丢包缺口永远补不齐：pending 超时后另起 run（与 finalize 同口径），
        // 后续段落到新 run，在线解码可继续（BE21 scan_run 自行 resync magic）。
        let mut r = FlowReassembler::new(seg(200, b"aaaa", 1_000_000).key());
        r.add(&seg(200, b"aaaa", 1_000_000));
        r.add(&seg(210, b"cccc", 1_000_000)); // 缺 204..210 → pending（ts=1.0s）
        assert_eq!(r.snapshot().pending_count, 1);
        assert_eq!(r.snapshot().runs.len(), 1);
        // 未到超时阈值：保持 pending，不另起 run
        assert_eq!(r.resync_stale_gaps(1_200_000, 500_000), 0);
        assert_eq!(r.snapshot().pending_count, 1);
        assert_eq!(r.snapshot().runs.len(), 1);
        assert!(r.snapshot().gaps.is_empty());
        // 到达超时阈值（1.5s-1.0s=500ms）：判缺口 (204,6) 并另起 run 210
        assert_eq!(r.resync_stale_gaps(1_500_000, 500_000), 1);
        let snap = r.snapshot();
        assert_eq!(snap.pending_count, 0);
        assert_eq!(snap.runs.len(), 2);
        assert_eq!(snap.runs[0].data, b"aaaa");
        assert_eq!(snap.runs[1].start_seq, 210);
        assert_eq!(snap.runs[1].data, b"cccc");
        assert_eq!(snap.gaps, [(204, 6)]);
        // 后续段续到新 run（不再受旧缺口影响）
        r.add(&seg(214, b"dd", 1_600_000));
        let snap2 = r.snapshot();
        assert_eq!(snap2.runs.len(), 2);
        assert_eq!(snap2.runs[1].data, b"ccccdd");
        assert_eq!(snap2.runs[1].start_seq, 210);
        assert_eq!(snap2.gaps, [(204, 6)]);
    }

    #[test]
    fn resync_ignores_filled_out_of_order_gap() {
        // 正常跨批乱序（缺口被补齐）：pending 已 flush，超时重同步不得伪造缺口
        let mut r = FlowReassembler::new(seg(100, b"aaaa", 1_000_000).key());
        r.add(&seg(100, b"aaaa", 1_000_000));
        r.add(&seg(106, b"ccc", 1_000_000)); // 乱序 → pending
        r.add(&seg(104, b"bb", 1_100_000)); // 补齐 + flush pending
        assert_eq!(r.resync_stale_gaps(2_000_000, 500_000), 0);
        let snap = r.snapshot();
        assert_eq!(snap.pending_count, 0);
        assert_eq!(snap.runs.len(), 1);
        assert_eq!(snap.runs[0].data, b"aaaabbccc");
        assert!(snap.gaps.is_empty());
    }

    #[test]
    fn online_resync_matches_finalize_on_permanent_gap() {
        // 永久缺口：在线 resync 后 snapshot 与离线 finalize 逐条一致（同一条重组逻辑）
        let segments = vec![
            seg(200, b"aaaa", 5),
            seg(210, b"cccc", 7),
            seg(214, b"dd", 9),
            seg(222, b"ee", 11),
        ];
        let mut online = FlowReassembler::new(segments[0].key());
        feed_all(&mut online, &segments);
        let mut offline = FlowReassembler::new(segments[0].key());
        feed_all(&mut offline, &segments);
        assert_eq!(online.resync_stale_gaps(1_000_000, 500_000), 2);
        let snapshot = online.snapshot();
        let flow = offline.finalize();
        assert_eq!(snapshot.gaps, flow.gaps.as_slice());
        assert_eq!(snapshot.runs.len(), flow.runs.len());
        assert_runs_identical(&snapshot, &flow);
    }

    #[test]
    fn snapshot_is_repeatable_and_grows_monotonically() {
        let mut r = FlowReassembler::new(seg(0, b"", 0).key());
        r.add(&seg(0, b"ab", 1));
        let (data1, pending1) = {
            let snap1 = r.snapshot();
            (snap1.runs[0].data.to_vec(), snap1.pending_count)
        };
        assert_eq!(data1, b"ab");
        assert_eq!(pending1, 0);
        // 快照不改状态：再取一次结果相同
        {
            let snap1b = r.snapshot();
            assert_eq!(snap1b.runs[0].data, b"ab");
        }
        // 继续喂入：快照随数据单调增长，旧字节不动
        r.add(&seg(2, b"cde", 2));
        let snap2 = r.snapshot();
        assert_eq!(snap2.runs.len(), 1);
        assert_eq!(snap2.runs[0].data, b"abcde");
        assert_eq!(&snap2.runs[0].data[..data1.len()], data1.as_slice());
        // 新字节的时刻由新 chunk 承载
        assert_eq!(snap2.runs[0].ts_at(2), Some(2));
        assert_eq!(snap2.runs[0].ts_at(1), Some(1));
        // 物化出口与 finalize 的 wire_runs 同形
        let wire = snap2.runs[0].to_wire_run();
        assert_eq!(wire.start_seq, 0);
        assert_eq!(wire.data, b"abcde");
    }
}
