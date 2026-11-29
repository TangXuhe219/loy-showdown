//! BE21 帧切分 —— **公开版接口占位**。
//!
//! 公开版本**不随仓分发帧切分实现**（帧头布局、magic 定位、字段偏移、会话 key 提取位置
//! 等均属协议实现细节），见根目录 `NOTICE.md`「协议解密实现」。本文件保留与私有发行版
//! **同名同签名**的接口与数据模型，使 `core/ffi`、`core/protocol-wire` 内部消费方
//! 无需改动即可编译（L1-012 契约一致）。
//!
//! 公开版行为（**不静默降级**，L1-019）：
//! - [`scan_run`] / [`scan_flow`] / [`scan_flows`] 不产出任何帧：全部输入字节都登记为
//!   `TailReason::NoMagic` 的尾余字节（「本版不解析」而非「没有帧」）；
//! - [`validate_be21_header`] 恒为 `false`、[`header_reject_reason`] 恒给出拒绝原因；
//! - [`session_key`] 恒为 `None`（公开版不提取会话密钥）；
//! - 纯数据模型、命令名表、直方图 / 汇总等**无算法**的助手保持完整实现。
//!
//! 私有发行版为完整实现；两者接口与出参结构一致。

use std::collections::BTreeMap;

use crate::error::ProtocolWireError;

// ---- 契约常量 ----

/// 业务数据帧 opcode（消费方按名引用）。
pub const CMD_DATA: u16 = 0x4013;

/// 会话建立 ACK 帧 opcode（消费方按名引用）。
pub const CMD_ACK: u16 = 0x1002;

/// 未收录 cmd 的显式名（不猜、不省略）。
pub const CMD_NAMES_UNKNOWN: &str = "UNKNOWN";

/// 命令名表（opcode → 名称；只有名称，不含帧结构）。
pub const TGCP_COMMAND_NAMES: &[(u16, &str)] = &[
    (0x1001, "SYN"),
    (0x1002, "ACK"),
    (0x2001, "AUTH_REQ"),
    (0x2002, "AUTH_RSP"),
    (0x4013, "DATA"),
    (0x5002, "SSTOP"),
    (0x6002, "BINGO"),
    (0x9001, "HEARTBEAT"),
];

/// 已知命令的取值下界（含）。
const KNOWN_CMD_MIN: u16 = 0x0001;

/// 已知命令的取值上界（不含）。
const KNOWN_CMD_MAX_EXCL: u16 = 0x8000;

/// 单帧 reject 快照的保留上限（统计口径，非帧结构）。
pub const MAX_REJECT_SAMPLES: usize = 4;

// ---- 尾部剩余字节的定因（扫描结束时登记，禁止静默丢弃）----

/// 扫描结束时尾部剩余字节的定因。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Default)]
pub enum TailReason {
    /// 缓冲恰好帧边界对齐，无剩余。
    #[default]
    None,
    /// 剩余字节内已无 magic：疑似噪声尾 / 本就不是帧数据。
    NoMagic,
    /// 剩余含 magic 但不足以判定帧头（跨段缺口 / 被截断）。
    ShortHeader,
    /// 头部合法但整包超出缓冲末尾（缺口 / 被截断）。
    TruncatedPacket,
}

impl TailReason {
    /// 四个契约取值（与 `tools/protocol/be21.py` 的 `TAIL_*` 同名同义，L1-012）。
    pub fn code(self) -> &'static str {
        match self {
            TailReason::None => "none",
            TailReason::NoMagic => "no_magic",
            TailReason::ShortHeader => "short_header",
            TailReason::TruncatedPacket => "truncated_packet",
        }
    }

    /// 中文标签（仅用于诊断输出，不参与契约比对）。
    pub fn label(self) -> &'static str {
        match self {
            TailReason::None => "无剩余",
            TailReason::NoMagic => "尾部无 magic",
            TailReason::ShortHeader => "固定头不足",
            TailReason::TruncatedPacket => "整包越界",
        }
    }
}

// ---- 头校验失败定因 ----

/// 头校验失败的原因（`header_reject_reason` 的唯一真值源）。
///
/// **变体声明顺序 = `code()` 的字典序**，使派生的 `Ord` 与 `tools/protocol/be21.py`
/// 中「按原因名字典序」的排序口径一致（L1-012）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum RejectReason {
    /// 缓冲不足，无法校验。
    BufferShort,
    /// `cmd` 不在已知范围内。
    CmdOutOfRange,
    /// 头长度小于固定头长度。
    HdrBelowFixed,
    /// 整包长度超上限。
    LenOverLimit,
}

impl RejectReason {
    /// 四个 `RejectReason`（固定顺序，供计数容器建表）。
    pub const ALL: [RejectReason; 4] = [
        RejectReason::BufferShort,
        RejectReason::CmdOutOfRange,
        RejectReason::HdrBelowFixed,
        RejectReason::LenOverLimit,
    ];

    /// 四个契约取值（与 `tools/protocol/be21.py` 的 `REASON_*` 同名同义）。
    pub fn code(self) -> &'static str {
        match self {
            RejectReason::BufferShort => "buffer_short",
            RejectReason::CmdOutOfRange => "cmd_out_of_range",
            RejectReason::HdrBelowFixed => "hdr_len_below_fixed",
            RejectReason::LenOverLimit => "packet_len_over_limit",
        }
    }

    /// 中文标签（仅用于诊断输出）。
    pub fn label(self) -> &'static str {
        match self {
            RejectReason::BufferShort => "缓冲不足",
            RejectReason::CmdOutOfRange => "cmd 超出已知范围",
            RejectReason::HdrBelowFixed => "hdr_len 小于固定头",
            RejectReason::LenOverLimit => "整包超上限",
        }
    }
}

// ---- 最小输入结构（使切分不依赖任何 pcap 层）----

/// 一段**连续**的会话字节流（对应 `tools/protocol/flows.py` 的 `FlowRun`）。
///
/// 平台取流适配层负责把抓到的 TCP 段重组成若干 run 后传入本 crate ——
/// **取流本身不得进入本 crate**（R-2a）。run 之间必有缺口，本 crate **绝不跨 run 拼接**。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WireRun {
    /// 该 run 首字节在 TCP 序号空间中的绝对序号（用于 [`packet_abs_seq`]）。
    pub start_seq: u32,
    /// run 内连续字节。
    pub data: Vec<u8>,
}

impl WireRun {
    /// 便利构造。
    pub fn new(start_seq: u32, data: Vec<u8>) -> WireRun {
        WireRun { start_seq, data }
    }
}

// ---- 数据模型 ----

/// 切分出的一帧（只含原始字节与头字段，**不含任何语义解释**）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Be21Packet {
    /// 所属 run 下标（在传入的 run 列表中的位置）。
    pub run_index: usize,
    /// 帧首字节在所属 run 内的偏移。
    pub stream_offset: usize,
    /// 头内 opcode。
    pub cmd: u16,
    /// 序号（大端 u32）。
    pub seq: u32,
    /// 整头长度。
    pub hdr_len: u32,
    /// body 长度。
    pub body_len: u32,
    /// 固定头原字节：**只作原字节归档**，不参与任何解析判定。
    pub fixed_header: Vec<u8>,
    /// 固定头之后、body 之前的原始字节（**字段语义未确认**，本 crate 不解释）。
    pub header_extra: Vec<u8>,
    /// body 原始字节（`0x4013` 时为密文，见 `crypto`）。
    pub body: Vec<u8>,
}

impl Be21Packet {
    /// 整帧长度 = `hdr_len + body_len`。
    pub fn pkt_len(&self) -> usize {
        self.hdr_len as usize + self.body_len as usize
    }

    /// 命令名；未收录的值显式返回 `UNKNOWN`。
    pub fn cmd_name(&self) -> &'static str {
        command_name(self.cmd)
    }
}

/// 一个「magic 命中但头校验失败」的原始字段快照（人工定因用，**不做任何解释**）。
///
/// 各字段读不到时为 `None` —— **读不到就是读不到**，禁止用 0 冒充（L1-019）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Be21HeaderReject {
    /// 被拒位置在所属 run 内的偏移。
    pub stream_offset: usize,
    /// 被拒原因。
    pub reason: RejectReason,
    /// 头内 opcode（读不到时为 `None`）。
    pub cmd: Option<u16>,
    /// 整头长度（读不到时为 `None`）。
    pub hdr_len: Option<u32>,
    /// body 长度（读不到时为 `None`）。
    pub body_len: Option<u32>,
    /// 被拒处的原始字节（不足固定头时按实长截取）。
    pub raw: Vec<u8>,
}

impl Be21HeaderReject {
    /// 一行人类可读描述（原值上报，不含任何推断）。
    pub fn describe(&self) -> String {
        let mut parts = vec![
            format!("off={}", self.stream_offset),
            self.reason.label().to_string(),
        ];
        if let Some(cmd) = self.cmd {
            parts.push(format!("cmd=0x{cmd:04X}"));
        }
        if let Some(hdr_len) = self.hdr_len {
            parts.push(format!("hdr_len={hdr_len}"));
        }
        if let Some(body_len) = self.body_len {
            parts.push(format!("body_len={body_len}"));
        }
        parts.push(format!("raw={}", hex_spaced(&self.raw)));
        parts.join("  ")
    }
}

/// 单次扫描（一个连续 run 或一段内存缓冲）的如实统计。
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Be21ScanStats {
    /// 参与切分的字节数。
    pub scanned_bytes: usize,
    /// 成功切出的帧数。
    pub packets: usize,
    /// 字节未对齐到 magic 时向后搜索的次数。
    pub resync_events: usize,
    /// magic 命中但头校验失败的次数。
    pub header_rejects: usize,
    /// 扫描停止位置的偏移。
    pub stopped_at: usize,
    /// 尾部剩余字节的定因。
    pub tail_reason: TailReason,
    /// 未参与切分的尾部字节数。
    pub trailing_bytes: usize,
    /// 假头按原因的分类计数（键序 = `RejectReason` 的 `code()` 字典序）。
    pub reject_reasons: BTreeMap<RejectReason, usize>,
    /// 至多 [`MAX_REJECT_SAMPLES`] 个被拒头快照。
    pub reject_samples: Vec<Be21HeaderReject>,
}

impl Be21ScanStats {
    /// 扫描是否恰好停在帧边界（无未解释剩余字节）。
    pub fn aligned_end(&self) -> bool {
        self.trailing_bytes == 0
    }

    /// 尾部剩余字节的一行描述（无剩余时只说「无剩余」，不报定因标签）。
    pub fn describe_tail(&self) -> String {
        if self.trailing_bytes == 0 {
            return TailReason::None.label().to_string();
        }
        format!("{}(+{}B)", self.tail_reason.label(), self.trailing_bytes)
    }
}

/// 单个连续 run 的扫描结果（帧 + 统计），供诊断逐 run 呈现。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Be21RunScan {
    /// 该 run 在流内的下标。
    pub run_index: usize,
    /// 该 run 切出的帧。
    pub packets: Vec<Be21Packet>,
    /// 该 run 的扫描统计。
    pub stats: Be21ScanStats,
}

// ---- 展示助手（无算法）----

/// 小写十六进制 + 单空格分隔（对应 Python `bytes.hex(" ")`）。
fn hex_spaced(bytes: &[u8]) -> String {
    let mut text = String::with_capacity(bytes.len() * 3);
    for (index, byte) in bytes.iter().enumerate() {
        if index > 0 {
            text.push(' ');
        }
        text.push_str(&format!("{byte:02x}"));
    }
    text
}

// ---- 帧头校验与切分（公开版：不解析）----

/// 返回该位置**被拒的原因**；可读且结构合法时返回 `None`。
///
/// **公开版不做帧头判定**：无法判定即视为不可解析，恒返回拒绝原因
/// （结构上读不到时给 [`RejectReason::BufferShort`]，否则给
/// [`RejectReason::CmdOutOfRange`]），不返回 `None` 以免调用方误以为校验通过。
pub fn header_reject_reason(data: &[u8], off: usize) -> Option<RejectReason> {
    if off > data.len() {
        return Some(RejectReason::BufferShort);
    }
    Some(RejectReason::CmdOutOfRange)
}

/// 把被拒头部的原始字段抠出来留档。
///
/// 公开版不读任何头字段（字段语义属协议实现细节），故 `cmd` / `hdr_len` / `body_len`
/// 恒为 `None`；`raw` 取被拒位置起的原字节供调用方自行留证。
pub fn make_reject_sample(data: &[u8], off: usize, reason: RejectReason) -> Be21HeaderReject {
    let raw = if off <= data.len() {
        data[off..].to_vec()
    } else {
        Vec::new()
    };
    Be21HeaderReject {
        stream_offset: off,
        reason,
        cmd: None,
        hdr_len: None,
        body_len: None,
        raw,
    }
}

/// 判断 `data[off..]` 处是否是**可信的**帧头。
///
/// **公开版不做帧头判定**，恒为 `false`（不把未校验的数据当帧）。
pub fn validate_be21_header(data: &[u8], off: usize) -> bool {
    let _ = (data, off);
    false
}

/// 在**连续**字节缓冲内切分帧。
///
/// **公开版不切分**：返回 0 帧，并把 `data[start..]` 全部字节登记为
/// `TailReason::NoMagic` 的尾余字节 —— 明确表达「本版没有解析」，而不是伪造帧。
pub fn scan_run(data: &[u8], start: usize, run_index: usize) -> (Vec<Be21Packet>, Be21ScanStats) {
    let size = data.len();
    let off = start.min(size);
    let _ = run_index;
    let stats = Be21ScanStats {
        scanned_bytes: size - off,
        packets: 0,
        resync_events: 0,
        header_rejects: 0,
        stopped_at: off,
        tail_reason: TailReason::NoMagic,
        trailing_bytes: size - off,
        reject_reasons: BTreeMap::new(),
        reject_samples: Vec::new(),
    };
    (Vec::new(), stats)
}

/// 逐 run 切分一条单向流的帧（**跨缺口不拼接**，L1-019）。
pub fn scan_flow(runs: &[WireRun]) -> Vec<Be21RunScan> {
    runs.iter()
        .enumerate()
        .map(|(run_index, run)| {
            let (packets, stats) = scan_run(&run.data, 0, run_index);
            Be21RunScan {
                run_index,
                packets,
                stats,
            }
        })
        .collect()
}

/// 切分多条单向流：返回 `(全部帧的扁平列表, 每条流的逐 run 扫描结果)`。
pub fn scan_flows(flows: &[Vec<WireRun>]) -> (Vec<Be21Packet>, Vec<Vec<Be21RunScan>>) {
    let mut all_packets: Vec<Be21Packet> = Vec::new();
    let mut per_flow: Vec<Vec<Be21RunScan>> = Vec::with_capacity(flows.len());
    for runs in flows {
        let scans = scan_flow(runs);
        for scan in &scans {
            all_packets.extend(scan.packets.iter().cloned());
        }
        per_flow.push(scans);
    }
    (all_packets, per_flow)
}

/// 把一条流内各 run 的「假头分类计数 + 样例」合并（诊断输出用）。
///
/// 返回 `(按次数降序的原因计数, 全部样例)`，排序键 = `(次数降序, 原因名字典序)`。
pub fn summarize_rejects(
    scans: &[Be21RunScan],
) -> (Vec<(RejectReason, usize)>, Vec<Be21HeaderReject>) {
    let mut totals: BTreeMap<RejectReason, usize> = BTreeMap::new();
    let mut samples: Vec<Be21HeaderReject> = Vec::new();
    for scan in scans {
        for (reason, count) in &scan.stats.reject_reasons {
            *totals.entry(*reason).or_insert(0) += count;
        }
        samples.extend(scan.stats.reject_samples.iter().cloned());
    }
    let mut items: Vec<(RejectReason, usize)> = totals.into_iter().collect();
    items.sort_by(|left, right| right.1.cmp(&left.1).then(left.0.cmp(&right.0)));
    (items, samples)
}

/// 帧首字节在 TCP 序号空间中的绝对序号（诊断时与流量采集工具对齐用）。
///
/// `packet.run_index` 越界视为调用方错误 → `Err`（**不用 0 兜底**，L1-019）。
pub fn packet_abs_seq(runs: &[WireRun], packet: &Be21Packet) -> Result<u32, ProtocolWireError> {
    let run = runs
        .get(packet.run_index)
        .ok_or(ProtocolWireError::FlowRunIndexOutOfRange {
            index: packet.run_index,
            runs: runs.len(),
        })?;
    Ok(run.start_seq.wrapping_add(packet.stream_offset as u32))
}

// ---- 命令名 / 汇总 / 会话 key ----

/// `cmd` 是否落在已知命令范围内。
pub fn is_known_command(cmd: u16) -> bool {
    (KNOWN_CMD_MIN..KNOWN_CMD_MAX_EXCL).contains(&cmd)
}

/// cmd → 命令名；未收录的值显式返回 `UNKNOWN`（不猜、不省略）。
pub fn command_name(cmd: u16) -> &'static str {
    TGCP_COMMAND_NAMES
        .iter()
        .find(|(known, _)| *known == cmd)
        .map(|(_, name)| *name)
        .unwrap_or(CMD_NAMES_UNKNOWN)
}

/// cmd 直方图，按 `(出现次数降序, cmd 升序)` 排列。
pub fn command_histogram(packets: &[Be21Packet]) -> Vec<(u16, usize)> {
    let mut counts: BTreeMap<u16, usize> = BTreeMap::new();
    for packet in packets {
        *counts.entry(packet.cmd).or_insert(0) += 1;
    }
    let mut items: Vec<(u16, usize)> = counts.into_iter().collect();
    items.sort_by(|left, right| right.1.cmp(&left.1).then(left.0.cmp(&right.0)));
    items
}

/// 未收录进命令名表的 cmd（非空即说明命令表需要补充）。
pub fn unknown_commands(packets: &[Be21Packet]) -> Vec<(u16, usize)> {
    command_histogram(packets)
        .into_iter()
        .filter(|(cmd, _)| TGCP_COMMAND_NAMES.iter().all(|(known, _)| known != cmd))
        .collect()
}

/// 从会话建立 ACK 帧提取 16 字节会话 key。
///
/// **公开版不提取会话密钥**（提取位置属协议实现细节），恒返回 `None`。
/// 调用方需按「未取得 key」处理，不得把 `None` 当作「该帧不是 ACK」的唯一解释。
pub fn session_key(packet: &Be21Packet) -> Option<Vec<u8>> {
    let _ = packet;
    None
}

/// key 全为可打印 ASCII 时返回其文本形态（key 常是 ASCII 令牌，便于人工核对）。
pub fn key_ascii(key: &[u8]) -> Option<String> {
    if key.iter().all(|byte| (32..127).contains(byte)) {
        String::from_utf8(key.to_vec()).ok()
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn public_build_reports_no_frames_and_keeps_bytes_as_tail() {
        let data = vec![0x33, 0x66, 0x00, 0x0b];
        let (packets, stats) = scan_run(&data, 0, 0);
        assert!(packets.is_empty(), "公开版不产出帧");
        assert_eq!(stats.packets, 0);
        assert_eq!(stats.scanned_bytes, data.len());
        assert_eq!(stats.trailing_bytes, data.len());
        assert_eq!(stats.tail_reason, TailReason::NoMagic);
        assert!(!stats.aligned_end());
    }

    #[test]
    fn public_build_never_validates_headers() {
        let data = vec![0u8; 64];
        assert!(!validate_be21_header(&data, 0));
        assert_eq!(
            header_reject_reason(&data, 0),
            Some(RejectReason::CmdOutOfRange)
        );
        // 越界位置同样给出原因，但不 panic
        assert_eq!(
            header_reject_reason(&data, data.len() + 1),
            Some(RejectReason::BufferShort)
        );
    }

    #[test]
    fn public_build_does_not_extract_session_key() {
        let packet = Be21Packet {
            run_index: 0,
            stream_offset: 0,
            cmd: CMD_ACK,
            seq: 1,
            hdr_len: 21,
            body_len: 0,
            fixed_header: Vec::new(),
            header_extra: vec![0u8; 32],
            body: Vec::new(),
        };
        assert_eq!(session_key(&packet), None);
    }

    #[test]
    fn packet_abs_seq_reports_out_of_range_instead_of_zero() {
        let runs = vec![WireRun::new(1000, vec![0u8; 8])];
        let packet = Be21Packet {
            run_index: 3,
            stream_offset: 0,
            cmd: CMD_DATA,
            seq: 1,
            hdr_len: 21,
            body_len: 0,
            fixed_header: Vec::new(),
            header_extra: Vec::new(),
            body: Vec::new(),
        };
        assert_eq!(
            packet_abs_seq(&runs, &packet).unwrap_err(),
            ProtocolWireError::FlowRunIndexOutOfRange { index: 3, runs: 1 }
        );
    }

    #[test]
    fn command_names_and_histogram_stay_intact() {
        assert_eq!(command_name(CMD_DATA), "DATA");
        assert_eq!(command_name(0x1234), CMD_NAMES_UNKNOWN);
        assert!(is_known_command(CMD_ACK));
    }
}
