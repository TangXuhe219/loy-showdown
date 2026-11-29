//! 从 pcap 抽取 0x1324 表演流中的**伤害条目**（et=4），供伤害公式对拍使用。
//!
//! 用法：
//! `cargo run -p protocol-wire --example pcap_perform_dump -- <pcap路径>`
//!
//! 流水线（全部复用 crate 内唯一实现，本文件只做编排）：
//! 1. 经典 pcap → 链路层帧（DLT_EN10MB / DLT_RAW）；
//! 2. `flows::scan_frames` → TCP 段 → `flows::reassemble` → 单向流 + run；
//! 3. `be21::scan_flow` → BE21 帧；
//! 4. key：同会话 `0x1002` 的 `header_extra[2..18]`（crypto.rs 文档口径）；
//! 5. `0x4013` → `crypto::decrypt_body` → `tgcp::parse_tgcp_header` → msg_type + payload；
//! 6. msg_type == 0x1324 → `faint::extract_perform_events` → et=4 的 sync 块（damage/hp_after）。
//!
//! 输出 TSV 到 stdout，诊断信息到 stderr。

use protocol_wire::be21::{scan_flow, Be21Packet};
use protocol_wire::crypto::decrypt_body;
use protocol_wire::direction::Direction;
use protocol_wire::faint::extract_perform_events;
use protocol_wire::flows::{reassemble, scan_frames, RawFrame};
use protocol_wire::tgcp::parse_tgcp_header;

const OP_ENCRYPTED: u16 = 0x4013;
const OP_KEY: u16 = 0x1002;
const MSG_PERFORM: u16 = 0x1324;

fn read_u32(buf: &[u8], off: usize, big_endian: bool) -> u32 {
    let b = [buf[off], buf[off + 1], buf[off + 2], buf[off + 3]];
    if big_endian { u32::from_be_bytes(b) } else { u32::from_le_bytes(b) }
}

fn read_pcap(path: &str) -> (i32, Vec<RawFrame>) {
    // 本地调试示例：入参由开发者命令行显式给出。仍先规范化并校验「普通文件」，
    // 避免相对路径/目录被误当 pcap 读（也给静态扫描一个明确的收敛点）。
    let resolved = std::fs::canonicalize(path).expect("pcap 路径可解析");
    assert!(resolved.is_file(), "pcap 必须是普通文件: {}", resolved.display());
    let bytes = std::fs::read(&resolved).expect("pcap 可读");
    assert!(bytes.len() >= 24, "pcap 头不足 24 字节");
    let magic_le = u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
    let (big_endian, nanos) = match magic_le {
        0xa1b2_c3d4 => (false, false),
        0xd4c3_b2a1 => (true, false),
        0xa1b2_3c4d => (false, true),
        0x4d3c_b2a1 => (true, true),
        0x0a0d_0d0a => panic!("这是 pcapng，本工具只支持经典 pcap"),
        other => panic!("未知 pcap 魔数 {other:#x}"),
    };
    let dlt = read_u32(&bytes, 20, big_endian) as i32;
    let mut frames = Vec::new();
    let mut off = 24usize;
    while off + 16 <= bytes.len() {
        let ts_sec = read_u32(&bytes, off, big_endian) as u64;
        let ts_frac = read_u32(&bytes, off + 4, big_endian) as u64;
        let incl = read_u32(&bytes, off + 8, big_endian) as usize;
        off += 16;
        if off + incl > bytes.len() { break; }
        let ts_usec = ts_sec * 1_000_000 + if nanos { ts_frac / 1000 } else { ts_frac };
        frames.push(RawFrame { ts_usec, data: bytes[off..off + incl].to_vec() });
        off += incl;
    }
    (dlt, frames)
}

/// 从 0x1002 帧取会话 key（`header_extra[2..18]`）。
fn find_key(packets: &[Be21Packet]) -> Option<Vec<u8>> {
    for pkt in packets {
        if pkt.cmd != OP_KEY { continue; }
        let extra = &pkt.header_extra;
        if extra.len() >= 18 {
            return Some(extra[2..18].to_vec());
        }
    }
    None
}

fn main() {
    let path = std::env::args().nth(1).expect("用法: pcap_perform_dump <pcap>");
    let (dlt, frames) = read_pcap(&path);
    eprintln!("pcap: dlt={dlt} frames={}", frames.len());
    let (segments, _stats) = scan_frames(&frames, dlt);
    let flows = reassemble(&segments);
    eprintln!("tcp segments={} flows={}", segments.len(), flows.len());

    // 每条流先切帧；frames 按流分组保留 packet 引用
    let mut per_flow: Vec<Vec<Be21Packet>> = Vec::new();
    for flow in &flows {
        let runs = &flow.runs;
        let wire: Vec<protocol_wire::be21::WireRun> = runs
            .iter()
            .map(|r| protocol_wire::be21::WireRun::new(r.start_seq, r.data.clone()))
            .collect();
        let scans = scan_flow(&wire);
        per_flow.push(scans.into_iter().flat_map(|s| s.packets).collect());
    }
    let total: usize = per_flow.iter().map(|v| v.len()).sum();
    eprintln!("be21 packets={total}");

    let key = per_flow.iter().flat_map(|v| v.iter()).find(|p| p.cmd == OP_KEY).and_then(|p| {
        if p.header_extra.len() >= 18 { Some(p.header_extra[2..18].to_vec()) } else { None }
    });
    let Some(key) = key else {
        eprintln!("未找到 0x1002 密钥帧，无法解密 0x4013（本流量采集不含握手）");
        return;
    };
    eprintln!("会话 key = {}", key.iter().map(|b| format!("{b:02x}")).collect::<String>());

    println!("flow\tframe\tmsg\tdir\tskill_id\tactor\ttarget\tdamage\thp_change\thp_after\toverflow");
    let mut decrypted = 0usize;
    let mut perform = 0usize;
    let mut rows = 0usize;
    let mut msg_hist: std::collections::BTreeMap<u16, usize> = std::collections::BTreeMap::new();
    for (fi, packets) in per_flow.iter().enumerate() {
        for (pi, pkt) in packets.iter().enumerate() {
            if pkt.cmd != OP_ENCRYPTED { continue; }
            let Ok(Some(plain)) = decrypt_body(&pkt.body, &key) else { continue };
            decrypted += 1;
            // 方向未知 ⇒ 两个判据都试一遍，取能解析的那个（方向不参与下游语义，仅用于 header 定界）
            let mut chosen = None;
            for dir in [Direction::S2c, Direction::C2s] {
                let (hdr, payload) = parse_tgcp_header(&plain, dir);
                if !hdr.is_parsed() { continue; }
                if let Some(mt) = hdr.msg_type {
                    *msg_hist.entry(mt).or_insert(0) += 1;
                }
                if hdr.msg_type == Some(MSG_PERFORM) {
                    chosen = Some((dir, payload.to_vec()));
                    break;
                }
            }
            let Some((dir, payload)) = chosen else { continue };
            let events = extract_perform_events(&payload, Some(MSG_PERFORM));
            if events.is_empty() { continue; }
            perform += 1;
            for ev in &events {
                if ev.event_type != 4 { continue; }
                for s in &ev.sync {
                    if s.damage.is_none() && s.hp_change.is_none() { continue; }
                    rows += 1;
                    println!(
                        "{fi}\t{pi}\t{MSG_PERFORM:#06x}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}",
                        dir.code(),
                        ev.skill_id.map(|v| v.to_string()).unwrap_or_default(),
                        ev.actor_slot.map(|v| v.to_string()).unwrap_or_default(),
                        s.target.map(|v| v.to_string()).unwrap_or_default(),
                        s.damage.map(|v| v.to_string()).unwrap_or_default(),
                        s.hp_change.map(|v| v.to_string()).unwrap_or_default(),
                        s.hp_after.map(|v| v.to_string()).unwrap_or_default(),
                        s.overflow.map(|v| v.to_string()).unwrap_or_default(),
                    );
                }
            }
        }
    }
    let top: Vec<String> = msg_hist
        .iter()
        .rev()
        .take(15)
        .map(|(k, v)| format!("{k:#06x}×{v}"))
        .collect();
    eprintln!("msg_type 直方图(前15): {}", top.join(" "));
    eprintln!("解密帧={decrypted} 0x1324 帧={perform} 伤害条目={rows}");
}
