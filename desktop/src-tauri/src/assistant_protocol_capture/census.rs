//! DBT-PROTO-083 采集取证：连接普查（全 TCP 会话聚合 + 疑似 BE21 帧探测）。
//!
//! 背景（2026-11-25 实机局）：连接在、解密零失败，但整局只解出 `0x131a命中=1`、
//! `0x1324命中=0`（同一台机上一条会话是 `0x131a=144 / 0x1324=24`）。首要假设 =
//! **对战流量走了未被采集的连接 / 端口**（`PROTOCOL_PORT=8195` 是实测归纳口径，
//! 单端口近似债见 L1-019）。现有计数（`total_frames` / `hit_frames` / 各帧类命中）都是
//! **全局总量**，回答不了「哪条连接、什么端口、各类帧各多少」——本模块只补这一层观测。
//!
//! 观测口径：
//! - 输入 = **所有** TCP 段（含非 [`super::PROTOCOL_PORT`]，由 [`super::FrameFilter::OffPort`]
//!   分流进来），按**双向会话**（无序端点对，与 `FlowKey::conversation` 同口径）聚合：
//!   帧数 / 载荷字节 / 首末时刻 / 是否见过 SYN / 首段是否中途加入；
//! - 对非协议端口会话额外做 **BE21 帧头探测**：magic `33 66` + `hdr_len ∈ {21,25}` +
//!   `cmd` 在已知命令表内（严格层），另记 `validate_be21_header` 的宽松层计数。
//!   严格层命中即证明「同一套协议帧出现在别的连接上」——这正是 DBT 的首要假设的判据；
//! - 本模块**不参与解析、不改采集行为**。端口口径的升级（单端口 → 按握手特征识别）必须
//!   等实机取证坐实后再走 ADR（L1-019 禁近似长期债，也禁无证据先改口径）。
//!
//! 容量：会话表上限 [`CONN_CENSUS_CAP`]（超出淘汰帧数最小的会话并计数，防浏览器等
//! 海量短连接把内存拉爆）；单段扫描上限 [`BE21_SCAN_LIMIT`]（防御巨段）。

use std::collections::HashMap;
use std::net::SocketAddr;

use protocol_wire::be21;
use protocol_wire::flows::TcpSegment;

use super::PROTOCOL_PORT;

/// 会话表上限（帧数最小的先淘汰）。
pub(crate) const CONN_CENSUS_CAP: usize = 512;

/// 单段 BE21 探测的扫描上限（字节；MTU 级正常段远低于此）。
const BE21_SCAN_LIMIT: usize = 64 * 1024;

/// 单段内最多校验的 magic 候选数（乱码段防御；正常段个位数）。
const BE21_MAX_CANDIDATES: usize = 256;

/// TCP SYN 标志位（RFC 793；`flags` 为原始 16 位标志字段）。
const TCP_FLAG_SYN: u16 = 0x002;

/// 端点（ip, port）。
type Endpoint = (std::net::IpAddr, u16);

/// 双向会话键：两个端点排序后归一（与 `FlowKey::conversation` 同口径）。
type ConvKey = (Endpoint, Endpoint);

/// 单会话累计观测。
#[derive(Debug, Clone, Default)]
pub(crate) struct ConnStat {
    /// 观测到的 TCP 段数（双向合计）。
    pub frames: u64,
    /// 载荷字节数（不含量头）。
    pub bytes: u64,
    /// 首段到达时刻（pcap 墙钟微秒）。
    pub first_usec: u64,
    /// 末段到达时刻（pcap 墙钟微秒）。
    pub last_usec: u64,
    /// 是否观测到 SYN（连接在本次采集期间建立）。
    pub syn_seen: bool,
    /// 首段既无 SYN 又带载荷 ⇒ 采集开始时连接已建立（登录握手可能已错过）。
    pub joined_midstream: bool,
    /// 任一端端口 == [`PROTOCOL_PORT`]。
    pub protocol_port: bool,
    /// 严格层疑似 BE21 帧头数（仅非协议端口会话探测）。
    pub be21_strict: u64,
    /// 宽松层（`validate_be21_header`）疑似 BE21 帧头数（仅非协议端口会话探测）。
    pub be21_loose: u64,
    /// 严格层首次命中是否已告警（每会话一条日志，防轰炸）。
    pub alerted: bool,
}

/// 本段观测结果（供调用方打日志；普查本身不做 IO）。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct ObserveOutcome {
    /// 本段是否开启了新会话。
    pub new_conversation: bool,
    /// 本段是否让该会话的严格层 BE21 计数从 0 变正（首次命中 ⇒ 调用方告警）。
    pub be21_first_hit: bool,
}

/// 连接普查器（容量有界；线程内独占，无内部锁）。
pub(crate) struct ConnCensus {
    stats: HashMap<ConvKey, ConnStat>,
    cap: usize,
    /// 普查起点（构造时刻墙钟微秒；日志/快照的相对时间基准）。
    since_usec: u64,
    /// 因容量上限淘汰的会话数（如实计数，不静默）。
    evicted: u64,
    /// 观测段总数（含被淘汰会话的段）。
    observed_segments: u64,
}

impl ConnCensus {
    /// 以默认容量构造（`since_usec` 取当前墙钟）。
    pub(crate) fn new() -> Self {
        Self::with_cap(CONN_CENSUS_CAP)
    }

    /// 指定容量构造（测试用）。
    pub(crate) fn with_cap(cap: usize) -> Self {
        Self {
            stats: HashMap::new(),
            cap: cap.max(1),
            since_usec: now_usec(),
            evicted: 0,
            observed_segments: 0,
        }
    }

    /// 喂一个 TCP 段（协议端口命中段与非命中段都喂——命中段由流水线解码，这里只做会话层聚合）。
    pub(crate) fn observe(&mut self, seg: &TcpSegment) -> ObserveOutcome {
        let a: Endpoint = (seg.src, seg.src_port);
        let b: Endpoint = (seg.dst, seg.dst_port);
        let key: ConvKey = if a <= b { (a, b) } else { (b, a) };
        self.observed_segments += 1;
        let mut outcome = ObserveOutcome::default();
        if !self.stats.contains_key(&key) {
            if self.stats.len() >= self.cap {
                // 淘汰帧数最小的会话（O(cap)，仅溢出时发生）。
                if let Some(victim) = self
                    .stats
                    .iter()
                    .min_by_key(|(_, s)| s.frames)
                    .map(|(k, _)| *k)
                {
                    self.stats.remove(&victim);
                    self.evicted += 1;
                }
            }
            outcome.new_conversation = true;
        }
        let protocol_port = seg.src_port == PROTOCOL_PORT || seg.dst_port == PROTOCOL_PORT;
        let syn = seg.flags & TCP_FLAG_SYN != 0;
        let entry = self.stats.entry(key).or_default();
        if entry.frames == 0 {
            entry.first_usec = seg.ts_usec;
            entry.syn_seen = syn;
            // 首段无 SYN 且带载荷 = 采集挂上时连接已建立（DBT 收敛路径 ④ 的时点证据）。
            entry.joined_midstream = !syn && !seg.payload.is_empty();
        } else if syn {
            entry.syn_seen = true;
        }
        entry.frames += 1;
        entry.bytes += seg.payload.len() as u64;
        entry.last_usec = seg.ts_usec;
        entry.protocol_port = entry.protocol_port || protocol_port;
        if !protocol_port {
            let (strict, loose) = scan_be21_headers(&seg.payload);
            if strict > 0 && entry.be21_strict == 0 && !entry.alerted {
                entry.alerted = true;
                outcome.be21_first_hit = true;
            }
            entry.be21_strict += strict;
            entry.be21_loose += loose;
        }
        outcome
    }

    /// 给调用方格式化一条告警（非协议端口出现协议帧 —— DBT-PROTO-083 的冒烟信号）。
    pub(crate) fn be21_alert_line(&self, seg: &TcpSegment) -> String {
        let a = SocketAddr::new(seg.src, seg.src_port);
        let b = SocketAddr::new(seg.dst, seg.dst_port);
        format!(
            "疑似协议帧出现在非 {PROTOCOL_PORT} 端口会话 {a} ↔ {b}（严格层 BE21 头），\
             端口口径可能漏采——按 DBT-PROTO-083 收敛路径记录该连接的全部帧分布"
        )
    }

    /// 快照（黑匣子 / 诊断页）：总量 + 帧数 top-N 会话。
    pub(crate) fn snapshot_json(&self, top_n: usize) -> serde_json::Value {
        let mut all: Vec<(&ConvKey, &ConnStat)> = self.stats.iter().collect();
        all.sort_by(|a, b| b.1.frames.cmp(&a.1.frames).then_with(|| a.0.cmp(b.0)));
        let protocol_conversations = all.iter().filter(|(_, s)| s.protocol_port).count();
        let off_port_be21 = all
            .iter()
            .filter(|(_, s)| !s.protocol_port)
            .map(|(_, s)| s.be21_strict)
            .sum::<u64>();
        let top: Vec<serde_json::Value> = all
            .iter()
            .take(top_n)
            .map(|(key, stat)| {
                serde_json::json!({
                    "a": SocketAddr::new(key.0 .0, key.0 .1).to_string(),
                    "b": SocketAddr::new(key.1 .0, key.1 .1).to_string(),
                    "frames": stat.frames,
                    "bytes": stat.bytes,
                    "protocolPort": stat.protocol_port,
                    "syn": stat.syn_seen,
                    "midstream": stat.joined_midstream,
                    "be21Strict": stat.be21_strict,
                    "be21Loose": stat.be21_loose,
                    "firstMs": stat.first_usec.saturating_sub(self.since_usec) / 1000,
                    "lastMs": stat.last_usec.saturating_sub(self.since_usec) / 1000,
                })
            })
            .collect();
        serde_json::json!({
            "schema": 1,
            "sinceUsec": self.since_usec,
            "conversations": self.stats.len(),
            "protocolConversations": protocol_conversations,
            "offPortConversations": self.stats.len().saturating_sub(protocol_conversations),
            "observedSegments": self.observed_segments,
            "evicted": self.evicted,
            "offPortBe21Strict": off_port_be21,
            "top": top,
        })
    }

    /// 60s 统计日志用的一行人话（top-N 会话）。
    pub(crate) fn summary_line(&self, top_n: usize) -> String {
        let mut all: Vec<(&ConvKey, &ConnStat)> = self.stats.iter().collect();
        all.sort_by(|a, b| b.1.frames.cmp(&a.1.frames).then_with(|| a.0.cmp(b.0)));
        let mut parts: Vec<String> = Vec::new();
        for (key, stat) in all.iter().take(top_n) {
            let a = SocketAddr::new(key.0 .0, key.0 .1);
            let b = SocketAddr::new(key.1 .0, key.1 .1);
            parts.push(format!(
                "{a}↔{b} 段={} 字节={}{}{}{}{}",
                stat.frames,
                stat.bytes,
                if stat.protocol_port { " 协议端口" } else { "" },
                if stat.syn_seen { "" } else { " 未见SYN" },
                if stat.joined_midstream { " 中途加入" } else { "" },
                if stat.be21_strict > 0 {
                    format!(" 疑似BE21={}(宽{})", stat.be21_strict, stat.be21_loose)
                } else {
                    String::new()
                }
            ));
        }
        let protocol_conversations = all.iter().filter(|(_, s)| s.protocol_port).count();
        format!(
            "连接普查 会话={}（协议端口 {protocol_conversations} / 其它 {}）观测段={} 淘汰={} | {}",
            self.stats.len(),
            self.stats.len().saturating_sub(protocol_conversations),
            self.observed_segments,
            self.evicted,
            if parts.is_empty() {
                "-".to_string()
            } else {
                parts.join("；")
            }
        )
    }
}

/// 单段 BE21 帧头探测：返回 `(严格层, 宽松层)` 命中数。
///
/// 严格层 = magic + `hdr_len ∈ {21, 25}`（本项目实测过的两种头长）+ `cmd` 在已知命令表内
/// ——随机字节的误报率可忽略；宽松层 = [`be21::validate_be21_header`]（只作对照，不告警）。
fn scan_be21_headers(payload: &[u8]) -> (u64, u64) {
    let mut strict = 0u64;
    let mut loose = 0u64;
    let data = &payload[..payload.len().min(BE21_SCAN_LIMIT)];
    let mut from = 0usize;
    let mut candidates = 0usize;
    while from + be21::MAGIC.len() <= data.len() && candidates < BE21_MAX_CANDIDATES {
        let Some(pos) = data[from..]
            .windows(be21::MAGIC.len())
            .position(|w| w == be21::MAGIC)
        else {
            break;
        };
        let off = from + pos;
        candidates += 1;
        if data.len() - off >= be21::FIXED_HDR_LEN {
            let cmd = u16::from_be_bytes([data[off + be21::OFF_CMD], data[off + be21::OFF_CMD + 1]]);
            let hdr_len = u32::from_be_bytes([
                data[off + be21::OFF_HDR_LEN],
                data[off + be21::OFF_HDR_LEN + 1],
                data[off + be21::OFF_HDR_LEN + 2],
                data[off + be21::OFF_HDR_LEN + 3],
            ]);
            if (hdr_len == 21 || hdr_len == 25)
                && be21::command_name(cmd) != be21::CMD_NAMES_UNKNOWN
                && be21::validate_be21_header(data, off)
            {
                strict += 1;
            }
            if be21::validate_be21_header(data, off) {
                loose += 1;
            }
        }
        from = off + 1;
    }
    (strict, loose)
}

/// 当前墙钟（微秒；仅作普查相对时间基准，不参与协议判定）。
fn now_usec() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_micros() as u64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::Ipv4Addr;

    fn seg(
        src: [u8; 4],
        sport: u16,
        dst: [u8; 4],
        dport: u16,
        payload: &[u8],
        flags: u16,
        ts: u64,
    ) -> TcpSegment {
        TcpSegment {
            ts_usec: ts,
            src: std::net::IpAddr::V4(Ipv4Addr::from(src)),
            dst: std::net::IpAddr::V4(Ipv4Addr::from(dst)),
            src_port: sport,
            dst_port: dport,
            seq: 0,
            ack: 0,
            flags,
            payload: payload.to_vec(),
        }
    }

    /// 造一个严格层能认出的 BE21 帧头（cmd=0x4013 DATA，hdr_len=21，body=0）。
    fn be21_frame() -> Vec<u8> {
        let mut frame = vec![0u8; be21::FIXED_HDR_LEN];
        frame[0..2].copy_from_slice(be21::MAGIC);
        frame[be21::OFF_CMD..be21::OFF_CMD + 2].copy_from_slice(&be21::CMD_DATA.to_be_bytes());
        frame[be21::OFF_HDR_LEN..be21::OFF_HDR_LEN + 4]
            .copy_from_slice(&(be21::FIXED_HDR_LEN as u32).to_be_bytes());
        frame[be21::OFF_BODY_LEN..be21::OFF_BODY_LEN + 4].copy_from_slice(&0u32.to_be_bytes());
        frame
    }

    #[test]
    fn 双向合并为同一会话() {
        let mut census = ConnCensus::with_cap(8);
        census.observe(&seg([10, 0, 0, 2], 50000, [1, 2, 3, 4], 8195, b"a", 0x002, 1000));
        census.observe(&seg([1, 2, 3, 4], 8195, [10, 0, 0, 2], 50000, b"bb", 0, 2000));
        let json = census.snapshot_json(8);
        assert_eq!(json["conversations"], 1);
        assert_eq!(json["top"][0]["frames"], 2);
        assert_eq!(json["top"][0]["bytes"], 3);
        assert_eq!(json["top"][0]["protocolPort"], true);
        assert_eq!(json["top"][0]["syn"], true);
        assert_eq!(json["top"][0]["midstream"], false);
    }

    #[test]
    fn 中途加入与协议端口标记() {
        let mut census = ConnCensus::with_cap(8);
        let out = census.observe(&seg([10, 0, 0, 2], 50000, [1, 2, 3, 4], 443, b"x", 0x010, 1000));
        assert!(out.new_conversation);
        let json = census.snapshot_json(8);
        assert_eq!(json["top"][0]["midstream"], true);
        assert_eq!(json["top"][0]["protocolPort"], false);
        assert_eq!(json["protocolConversations"], 0);
        assert_eq!(json["offPortConversations"], 1);
    }

    #[test]
    fn 非协议端口出现协议帧即告警一次() {
        let mut census = ConnCensus::with_cap(8);
        let frame = be21_frame();
        let first = census.observe(&seg([10, 0, 0, 2], 50000, [1, 2, 3, 4], 9000, &frame, 0x010, 1));
        assert!(first.be21_first_hit, "首次严格命中必须告警");
        let second =
            census.observe(&seg([10, 0, 0, 2], 50000, [1, 2, 3, 4], 9000, &frame, 0x010, 2));
        assert!(!second.be21_first_hit, "同一会话只告警一次");
        let json = census.snapshot_json(8);
        assert_eq!(json["top"][0]["be21Strict"], 2);
        assert_eq!(json["offPortBe21Strict"], 2);
    }

    #[test]
    fn 普通文本不误报() {
        let mut census = ConnCensus::with_cap(8);
        let text = b"GET / HTTP/1.1\r\nHost: example.com\r\n\r\n".to_vec();
        let out = census.observe(&seg([10, 0, 0, 2], 50000, [1, 2, 3, 4], 80, &text, 0x010, 1));
        assert!(!out.be21_first_hit);
        let json = census.snapshot_json(8);
        assert_eq!(json["top"][0]["be21Strict"], 0);
    }

    #[test]
    fn 容量上限淘汰最小会话且如实计数() {
        let mut census = ConnCensus::with_cap(2);
        census.observe(&seg([10, 0, 0, 2], 50000, [1, 1, 1, 1], 80, b"a", 0x010, 1));
        census.observe(&seg([10, 0, 0, 2], 50000, [1, 1, 1, 1], 80, b"a", 0x010, 2));
        census.observe(&seg([10, 0, 0, 2], 50001, [2, 2, 2, 2], 80, b"b", 0x010, 3));
        // 第三条新会话：淘汰帧数最小者（第二会话 frames=1）。
        census.observe(&seg([10, 0, 0, 2], 50002, [3, 3, 3, 3], 80, b"c", 0x010, 4));
        let json = census.snapshot_json(8);
        assert_eq!(json["conversations"], 2);
        assert_eq!(json["evicted"], 1);
    }
}
