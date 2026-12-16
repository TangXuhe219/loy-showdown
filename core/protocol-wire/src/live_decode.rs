//! 在线解密管线（段 → 重组 → BE21 → 采钥 → 解密 → TGCP → 明文字段）。
//!
//! 用途：盒子（ADR-426）与后续 Agent 采集共用同一条线上解码逻辑。此前该逻辑只存在于
//! Windows 壳的 pipeline 里；盒子要独立出数据就必须有一份不依赖 Tauri 的实现——放在
//! protocol-wire（纯逻辑，零平台依赖），避免盒子与主应用各写一套（L1-016）。
//!
//! 口径与 pipeline 逐条对齐：
//! - 每流独立重组 + 增量扫描（只扫 cursor.. 后缀，不重扫整 run）；
//! - 0x1002 采钥：写所属流 + 全局兜底钥，方向锚 = 该帧接收侧 IP；
//! - 0x4013 解密：本流钥 → 全局兜底钥；inspect_body 返回 Ok(None) = 非本钥密文（计数）；
//! - TGCP 定界失败 ⇒ 丢弃该帧（不猜）；trailer_ok 时按 TRAILER_TAIL_LEN 裁 proto 区；
//! - 不缓存采钥前帧（盒子的盒子数据由开盒子触发，登录后才会开；回放缓冲属对战域，不在本模块）。
//!
//! 合规：L1-001（纯逻辑）、L1-016（线上解码单点）、L1-019（解不开如实计数不伪造）。

use std::collections::HashMap;
use std::net::IpAddr;

use crate::be21::{self, Be21Packet};
use crate::crypto::{self, TRAILER_TAIL_LEN};
use crate::direction::Direction;
use crate::flows::{FlowKey, FlowReassembler, TcpSegment, ONLINE_GAP_RESYNC_WAIT_USEC};
use crate::tgcp;

/// 一条解出的明文消息（已裁掉 trailer）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DecodedFrame {
    /// 所属单向流（调用方据此归会话）。
    pub flow: FlowKey,
    /// 协议消息号（TGCP 头未带时为 None）。
    pub msg_type: Option<u16>,
    /// 明文（已裁 trailer）。
    pub payload: Vec<u8>,
}

struct FlowState {
    reassembler: FlowReassembler,
    /// 每 run 已消费游标（同 pipeline 口径：绝对偏移）。
    scanned_to: Vec<usize>,
    /// 本流会话密钥（0x1002 采纳；同流后写覆盖）。
    key: Option<[u8; 16]>,
}

impl FlowState {
    fn new(key: FlowKey) -> Self {
        Self { reassembler: FlowReassembler::new(key), scanned_to: Vec::new(), key: None }
    }
}

/// 在线解码器（进程级；跨登录存活，密钥只留内存，不落盘）。
#[derive(Default)]
pub struct LiveDecoder {
    flows: HashMap<FlowKey, FlowState>,
    /// 全局兜底钥（采集晚于握手的流回退用）。
    global_key: Option<[u8; 16]>,
    /// 方向锚（0x1002 接收侧 IP）。
    anchor: Option<IpAddr>,
    decoded: u64,
    undecryptable: u64,
}

impl LiveDecoder {
    pub fn new() -> Self {
        Self::default()
    }

    /// 是否已采到会话密钥（盒子/UI 用它显示「等待登录握手」）。
    pub fn key_ready(&self) -> bool {
        self.global_key.is_some() || self.flows.values().any(|flow| flow.key.is_some())
    }

    pub fn decoded_count(&self) -> u64 {
        self.decoded
    }

    pub fn undecryptable_count(&self) -> u64 {
        self.undecryptable
    }

    /// 投喂一个 TCP 段，返回本次新增的明文消息（可能为空）。
    pub fn on_segment(&mut self, segment: TcpSegment) -> Vec<DecodedFrame> {
        let flow_key = segment.key();
        let mut packets: Vec<Be21Packet> = Vec::new();
        {
            let state = self
                .flows
                .entry(flow_key)
                .or_insert_with(|| FlowState::new(flow_key));
            state.reassembler.add(&segment);
            // 在线缺口超时重同步（与 Windows pipeline / FFI FfiFlowCollector 同口径，常量单点）：
            // 抓包/通道丢帧造成永久缺口时 pending 永滞留 ⇒ 超时另起 run 续扫，否则本流解码永久停住。
            let resync_now_ts = state.reassembler.last_ts_usec;
            let _ = state
                .reassembler
                .resync_stale_gaps(resync_now_ts, ONLINE_GAP_RESYNC_WAIT_USEC);
            let snapshot = state.reassembler.snapshot();
            for (run_index, run) in snapshot.runs.iter().enumerate() {
                let cursor = state.scanned_to.get(run_index).copied().unwrap_or(0);
                if run.data.len() <= cursor {
                    continue;
                }
                let (found, stats) = be21::scan_run(&run.data[cursor..], 0, run_index);
                packets.extend(found);
                let next = cursor + stats.stopped_at;
                if let Some(slot) = state.scanned_to.get_mut(run_index) {
                    *slot = next;
                } else {
                    state.scanned_to.push(next);
                }
            }
        }

        let mut out = Vec::new();
        for packet in &packets {
            self.process_packet(flow_key, packet, &mut out);
        }
        out
    }

    fn process_packet(&mut self, flow_key: FlowKey, packet: &Be21Packet, out: &mut Vec<DecodedFrame>) {
        if packet.cmd == be21::CMD_ACK {
            let adopted = be21::session_key(packet).and_then(|raw| <[u8; 16]>::try_from(raw).ok());
            if let Some(key) = adopted {
                if let Some(state) = self.flows.get_mut(&flow_key) {
                    state.key = Some(key);
                }
                self.global_key = Some(key);
                self.anchor = Some(flow_key.dst);
            }
            return;
        }
        if packet.cmd != be21::CMD_DATA {
            return;
        }
        let key = self
            .flows
            .get(&flow_key)
            .and_then(|state| state.key)
            .or(self.global_key);
        let (Some(key), Some(anchor)) = (key, self.anchor) else {
            return;
        };
        let direction = if flow_key.src == anchor {
            Direction::C2s
        } else {
            Direction::S2c
        };
        match crypto::inspect_body(&packet.body, &key) {
            Ok(Some(skeleton)) => {
                let (header, payload) = tgcp::parse_tgcp_header(&skeleton.plaintext, direction);
                if !header.is_parsed() {
                    return;
                }
                let proto_end = if skeleton.trailer_ok {
                    payload.len().saturating_sub(TRAILER_TAIL_LEN)
                } else {
                    payload.len()
                };
                out.push(DecodedFrame {
                    flow: flow_key,
                    msg_type: header.msg_type,
                    payload: payload[..proto_end].to_vec(),
                });
                self.decoded += 1;
            }
            // 长度不符 = 非本钥密文：正常流量里 c2s 常有少量，计数不中止。
            Ok(None) => {
                self.undecryptable += 1;
            }
            Err(_) => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::capture_file::read_records;
    use crate::flows::{extract_tcp, DLT_EN10MB};

    /// 在线缺口超时重同步（2026-12-16 实机回合流停滞根因，盒子路径同型修复）：
    /// 缺口后段滞留 pending，超 500ms 另起 run 并登记 gap，后续段落到新 run。
    #[test]
    fn on_segment_resyncs_stale_gap_after_threshold() {
        let seg = |seq: u32, payload: &[u8], ts_usec: u64| TcpSegment {
            ts_usec,
            src: crate::ipv4_addr([10, 0, 0, 2]),
            dst: crate::ipv4_addr([10, 0, 0, 1]),
            src_port: 8195,
            dst_port: 50000,
            seq,
            ack: 0,
            flags: 0x18,
            payload: payload.to_vec(),
        };
        let mut decoder = LiveDecoder::new();
        let _ = decoder.on_segment(seg(100, b"aaaa", 1_000_000));
        let _ = decoder.on_segment(seg(110, b"cccc", 1_200_000)); // 缺 104..110 → pending
        {
            let state = decoder.flows.values().next().expect("flow");
            assert_eq!(state.reassembler.snapshot().pending_count, 1);
            assert_eq!(state.reassembler.snapshot().runs.len(), 1);
        }
        // 距 oldest pending 1.2s → 1.7s = 500ms：触发重同步（另起 run 110 并续 114）
        let _ = decoder.on_segment(seg(114, b"dd", 1_700_000));
        let state = decoder.flows.values().next().expect("flow");
        let snap = state.reassembler.snapshot();
        assert_eq!(snap.pending_count, 0);
        assert_eq!(snap.runs.len(), 2);
        assert_eq!(snap.runs[0].data, b"aaaa");
        assert_eq!(snap.runs[1].start_seq, 110);
        assert_eq!(snap.runs[1].data, b"ccccdd");
        assert_eq!(snap.gaps, [(104, 6)]);
    }

    /// 真实对局流量采集回放：段 → 解码 → 能解出消息且能命中精灵盒子形状。
    ///
    /// 默认 ignore：语料在 tools/protocol/captures/ 下被 gitignore（87MB），CI 无此文件。
    /// 本地跑：cargo test -p protocol-wire live_decode -- --ignored --nocapture
    #[test]
    #[ignore]
    fn replay_real_capture_decodes_pet_box_frames() {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../tools/protocol/captures/battle_20261105_211355.pcap"
        );
        let records = read_records(path).expect("读取真实流量采集（见测试注释的路径）");
        let mut decoder = LiveDecoder::new();
        let mut frames: Vec<DecodedFrame> = Vec::new();
        for record in records {
            let Ok(Some(segment)) = extract_tcp(&record.frame, DLT_EN10MB, record.ts_usec) else {
                continue;
            };
            if segment.src_port != 8195 && segment.dst_port != 8195 {
                continue;
            }
            frames.extend(decoder.on_segment(segment));
        }

        assert!(decoder.key_ready(), "应采到会话密钥（0x1002）");
        assert!(frames.len() > 50, "应解出可观数量的消息，实际 {}", frames.len());
        let pet_hit = frames.iter().any(|frame| {
            let scan = crate::pet_box::scan_payload(&frame.payload);
            !scan.pets.is_empty() || !scan.boxes.is_empty() || !scan.profiles.is_empty()
        });
        assert!(pet_hit, "真实对局流量采集里应至少命中一条精灵盒子形状");
        println!(
            "decoded={} undecryptable={} frames={}",
            decoder.decoded_count(),
            decoder.undecryptable_count(),
            frames.len()
        );
    }
}
