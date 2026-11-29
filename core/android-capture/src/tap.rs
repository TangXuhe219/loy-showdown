//! 逐包登记与批次聚合（纯逻辑，平台无关）。
//!
//! 口径（ADR-181 AD-2 / AD-5）：
//! - **逐包时刻**由调用方给（TUN 读/写返回瞬间的单调时钟微秒），禁止流级首末包近似（ADR-040 §4.4）；
//! - 接受 **IPv4 / IPv6 裸包**（TUN `IFF_NO_PI` ⇒ `DLT_RAW`）；其他网络层 / 截断 / 超长一律
//!   **计数后丢弃**，不猜、不静默（L1-019）；
//! - 批次到达阈值即交出，由调用方投递；投递失败必须 [`PacketTap::note_dropped`] 记账；
//! - 时刻回退（不应发生）**计数并钳到上一包时刻**，保证 `protocol-wire` 的稳定排序前缀不变。

use std::net::IpAddr;

use protocol_wire::{
    ipv4_addr, parse_ipv4, parse_ipv6, parse_link, parse_tcp, RawFrame, DLT_RAW, IPPROTO_TCP,
    NetworkLayer,
};

/// 单包方向。TUN 读 = 客户端→服务端（c2s）；TUN 写 = 服务端→客户端（s2c）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TapDirection {
    ClientToServer,
    ServerToClient,
}

impl TapDirection {
    pub fn label(self) -> &'static str {
        match self {
            Self::ClientToServer => "c2s",
            Self::ServerToClient => "s2c",
        }
    }
}

/// 登记结果：是否需要立即交出当前批次。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RecordOutcome {
    /// 已入批，未达阈值。
    Buffered,
    /// 已入批且达到阈值 ⇒ 调用方应立即 [`PacketTap::take_batch`]。
    FlushNow,
}

/// 批次聚合配置。
#[derive(Debug, Clone, Copy)]
pub struct TapConfig {
    /// 一批最多多少包（达到即交出）。默认 32。
    ///
    /// 为什么从 512 降到 32：TUN 只有攒满一批才交出，512 包在实战约 40 包/秒时需要
    /// ~12s 才 flush，Android 端因此比 Windows（事件逐包推送）慢一个量级。32 包 + 100ms
    /// 时间上限把上界压到亚秒级，同时保留批量摊销。
    pub max_batch_packets: usize,
    /// 单包上限（字节）。超过即计数丢弃。默认 9216（覆盖 jumbo，同时挡住异常长度）。
    pub max_packet_len: usize,
    /// 一批最多等待多少微秒（从首包到达算起，下一包到达时判定）。默认 100ms。
    ///
    /// 纯包数阈值在「一波协议帧后短暂无包」时仍会压批；时间上限保证下一包一到就
    /// 把旧批交出。`0` = 关闭时间上限（测试/批量导入场景）。
    pub max_batch_delay_usec: u64,
}

impl Default for TapConfig {
    fn default() -> Self {
        Self {
            max_batch_packets: 32,
            max_packet_len: 9216,
            max_batch_delay_usec: 100_000,
        }
    }
}

/// 采集计数（全部为**事实计数**，供状态面板与降级判定消费）。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct TapStats {
    /// TUN 读到的包数（c2s）。
    pub read_packets: u64,
    /// TUN 写回的包数（s2c）。
    pub write_packets: u64,
    /// c2s 字节数（IPv4 / IPv6 合法包）。
    pub read_bytes: u64,
    /// s2c 字节数（IPv4 / IPv6 合法包）。
    pub write_bytes: u64,
    /// IPv6 包数（已接收，不再丢弃）。
    pub ipv6: u64,
    /// 非 IPv4 / IPv6（其他网络层）包数。
    pub non_ipv4: u64,
    /// 短于 20 字节、不足以构成 IPv4 头的包数。
    pub runts: u64,
    /// 超过 `max_packet_len` 的包数。
    pub oversize: u64,
    /// 已入批的包数。
    pub queued_packets: u64,
    /// 已交出批次数。
    pub batches: u64,
    /// 已交出的包数。
    pub delivered_packets: u64,
    /// 投递失败（通道满/关闭）而丢弃的包数。
    pub dropped_packets: u64,
    /// 到达时刻回退次数（应恒为 0；非 0 说明时钟源有问题）。
    pub clock_regressions: u64,
    /// 首个 c2s 包的 `(src, dst, sport, dport)`：**仅诊断方向锚**，不参与判定。
    pub sample_c2s: Option<(IpAddr, IpAddr, u16, u16)>,
    /// 首个 s2c 包的 `(src, dst, sport, dport)`：同上。
    pub sample_s2c: Option<(IpAddr, IpAddr, u16, u16)>,
}

impl TapStats {
    /// 丢弃总量（含非 IPv4 / 截断 / 超长）——用于状态面板一眼判断「是不是没采到」。
    pub fn rejected_total(&self) -> u64 {
        self.non_ipv4 + self.runts + self.oversize + self.dropped_packets
    }
}

/// 一批待投递的裸 IP 帧。
pub struct TapBatch {
    pub frames: Vec<RawFrame>,
    /// 本批首/末包时刻（微秒，仅供诊断；帧级时刻逐包保留在 `frames` 内）。
    pub first_ts_usec: u64,
    pub last_ts_usec: u64,
    /// 交出本批的时刻（微秒，采集时钟；`TeeDevice` 填写，`take_batch` 直调为 0）。
    /// `flushed_at_usec - first_ts_usec` = 本批在采集侧被压了多久（端到端延迟上限）。
    pub flushed_at_usec: u64,
    /// 本批 c2s / s2c 包数。
    pub c2s_packets: u64,
    pub s2c_packets: u64,
}

/// 逐包登记器。
pub struct PacketTap {
    cfg: TapConfig,
    pending: Vec<RawFrame>,
    stats: TapStats,
    last_ts_usec: Option<u64>,
    batch_c2s: u64,
    batch_s2c: u64,
    /// 当前 pending 批的首包时刻（时间上限判定用；take_batch 清空）。
    pending_first_ts_usec: Option<u64>,
}

impl PacketTap {
    pub fn new(cfg: TapConfig) -> Self {
        Self {
            cfg,
            pending: Vec::with_capacity(cfg.max_batch_packets.min(4096)),
            stats: TapStats::default(),
            last_ts_usec: None,
            batch_c2s: 0,
            batch_s2c: 0,
            pending_first_ts_usec: None,
        }
    }

    /// 登记一包。`bytes` 是 TUN 交付的完整裸 IP 包（`IFF_NO_PI` / `DLT_RAW`）。
    pub fn record(&mut self, dir: TapDirection, ts_usec: u64, bytes: &[u8]) -> RecordOutcome {
        match dir {
            TapDirection::ClientToServer => self.stats.read_packets += 1,
            TapDirection::ServerToClient => self.stats.write_packets += 1,
        }

        if bytes.is_empty() {
            self.stats.runts += 1;
            return RecordOutcome::Buffered;
        }
        if bytes.len() > self.cfg.max_packet_len {
            self.stats.oversize += 1;
            return RecordOutcome::Buffered;
        }
        let version = bytes[0] >> 4;
        match version {
            4 if bytes.len() < 20 => {
                self.stats.runts += 1;
                return RecordOutcome::Buffered;
            }
            6 if bytes.len() < 40 => {
                self.stats.runts += 1;
                return RecordOutcome::Buffered;
            }
            4 | 6 => {}
            _ => {
                // 非 IP 网络层（ARP / 异常版本）：如实计数后丢弃。
                self.stats.non_ipv4 += 1;
                return RecordOutcome::Buffered;
            }
        }
        if version == 6 {
            self.stats.ipv6 += 1;
        }

        // 单调钳制：仅防御，正常时钟不触发；触发即留痕（L1-019）
        let mut ts = ts_usec;
        if let Some(last) = self.last_ts_usec {
            if ts < last {
                self.stats.clock_regressions += 1;
                ts = last;
            }
        }
        self.last_ts_usec = Some(ts);

        match dir {
            TapDirection::ClientToServer => {
                self.stats.read_bytes += bytes.len() as u64;
                if self.stats.sample_c2s.is_none() {
                    self.stats.sample_c2s = packet_sample(bytes);
                }
                self.batch_c2s += 1;
            }
            TapDirection::ServerToClient => {
                self.stats.write_bytes += bytes.len() as u64;
                if self.stats.sample_s2c.is_none() {
                    self.stats.sample_s2c = packet_sample(bytes);
                }
                self.batch_s2c += 1;
            }
        }
        if self.pending.is_empty() {
            self.pending_first_ts_usec = Some(ts);
        }
        self.pending.push(RawFrame {
            ts_usec: ts,
            data: bytes.to_vec(),
        });
        self.stats.queued_packets += 1;

        let count_full = self.pending.len() >= self.cfg.max_batch_packets;
        let time_full = self.cfg.max_batch_delay_usec > 0
            && self
                .pending_first_ts_usec
                .is_some_and(|first| ts.saturating_sub(first) >= self.cfg.max_batch_delay_usec);
        if count_full || time_full {
            RecordOutcome::FlushNow
        } else {
            RecordOutcome::Buffered
        }
    }

    /// 取走当前批次；无包 ⇒ `None`（不构造空批次）。
    pub fn take_batch(&mut self) -> Option<TapBatch> {
        if self.pending.is_empty() {
            return None;
        }
        let frames = std::mem::take(&mut self.pending);
        let first_ts_usec = frames.first().map(|f| f.ts_usec).unwrap_or(0);
        let last_ts_usec = frames.last().map(|f| f.ts_usec).unwrap_or(0);
        self.stats.batches += 1;
        self.stats.delivered_packets += frames.len() as u64;
        let batch = TapBatch {
            frames,
            first_ts_usec,
            last_ts_usec,
            flushed_at_usec: 0,
            c2s_packets: self.batch_c2s,
            s2c_packets: self.batch_s2c,
        };
        self.batch_c2s = 0;
        self.batch_s2c = 0;
        self.pending_first_ts_usec = None;
        Some(batch)
    }

    /// 投递失败记账（批量级）。调用方必须在通道满/关闭时调用。
    pub fn note_dropped(&mut self, packets: u64) {
        self.stats.dropped_packets += packets;
    }

    pub fn stats(&self) -> TapStats {
        self.stats
    }

    /// 当前未交出的包数（停止时应为 0 或被显式 flush）。
    pub fn pending_len(&self) -> usize {
        self.pending.len()
    }
}

/// 取一个包的 `(src, dst, sport, dport)` 供**方向锚诊断**（不参与任何判定）。
/// IPv4 / IPv6 均支持；非 TCP（协议号 ≠ 6）时端口记 0；解析失败返回 `None`。
fn packet_sample(bytes: &[u8]) -> Option<(IpAddr, IpAddr, u16, u16)> {
    let (layer, payload) = parse_link(bytes, DLT_RAW).ok()?;
    let (src, dst, protocol, l4_payload) = match layer {
        NetworkLayer::Ipv4 => {
            let ip = parse_ipv4(payload).ok()?;
            (ipv4_addr(ip.src), ipv4_addr(ip.dst), ip.protocol, ip.payload)
        }
        NetworkLayer::Ipv6 => {
            let ip = parse_ipv6(payload).ok()?;
            (ip.src, ip.dst, ip.next_header, ip.payload)
        }
        NetworkLayer::Other => return None,
    };
    let (sport, dport) = if protocol == IPPROTO_TCP {
        parse_tcp(l4_payload)
            .map(|tcp| (tcp.src_port, tcp.dst_port))
            .unwrap_or((0, 0))
    } else {
        (0, 0)
    };
    Some((src, dst, sport, dport))
}

#[cfg(test)]
mod tests {
    use super::*;
    use protocol_wire::{ipv6_addr, IPV6_MIN_HEADER, TCP_MIN_HEADER};

    fn ipv6_tcp(src: [u8; 16], dst: [u8; 16], sport: u16, dport: u16) -> Vec<u8> {
        let mut pkt = vec![0u8; IPV6_MIN_HEADER + TCP_MIN_HEADER];
        pkt[0] = 0x60;
        pkt[4..6].copy_from_slice(&(TCP_MIN_HEADER as u16).to_be_bytes());
        pkt[6] = IPPROTO_TCP;
        pkt[7] = 64;
        pkt[8..24].copy_from_slice(&src);
        pkt[24..40].copy_from_slice(&dst);
        pkt[40..42].copy_from_slice(&sport.to_be_bytes());
        pkt[42..44].copy_from_slice(&dport.to_be_bytes());
        pkt[52] = 0x50;
        pkt
    }

    #[test]
    fn accepts_ipv6_and_samples_it() {
        let src = [0xfd, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2];
        let dst = [0x24, 0x08, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1];
        let pkt = ipv6_tcp(src, dst, 1234, 5678);
        let mut tap = PacketTap::new(TapConfig::default());
        assert_eq!(
            tap.record(TapDirection::ClientToServer, 1, &pkt),
            RecordOutcome::Buffered
        );
        let stats = tap.stats();
        assert_eq!(stats.read_packets, 1);
        assert_eq!(stats.ipv6, 1);
        assert_eq!(stats.non_ipv4, 0);
        assert_eq!(stats.runts, 0);
        assert_eq!(
            stats.sample_c2s,
            Some((ipv6_addr(src), ipv6_addr(dst), 1234, 5678))
        );
        assert_eq!(tap.pending_len(), 1);
    }

    #[test]
    fn rejects_non_ip_and_short_ipv6_with_counts() {
        let mut tap = PacketTap::new(TapConfig::default());
        // 版本 3：非 IP
        assert_eq!(
            tap.record(TapDirection::ServerToClient, 1, &[0x30u8; 20]),
            RecordOutcome::Buffered
        );
        // IPv6 但不足 40 字节
        assert_eq!(
            tap.record(TapDirection::ServerToClient, 2, &[0x60u8; 24]),
            RecordOutcome::Buffered
        );
        let stats = tap.stats();
        assert_eq!(stats.non_ipv4, 1);
        assert_eq!(stats.runts, 1);
        assert_eq!(stats.ipv6, 0);
        assert_eq!(tap.pending_len(), 0);
    }
}
