//! 流量采集文件读取（离线回放 / 测试共用）：经典 pcap 与 pcapng 两种容器。
//!
//! 为什么放 protocol-wire：盒子回放验收、主应用离线对账、CI 语料测试都要「读一份流量采集 →
//! 得到 (时刻, 帧)」，此前这段解析散落在测试与工具里；收敛成一处（L1-016），
//! 只做容器解析，不做链路层/IP/TCP 解析（那在 flows.rs 的 extract_tcp）。
//!
//! 边界：只读出 (ts_usec, frame bytes)。非本仓流量采集工具产出的畸形文件 ⇒ 跳过尾部/整体报错，
//! 不猜结构（L1-019）。

use std::io;
use std::path::Path;

/// 一条流量采集记录：到达时刻（微秒）+ 原始链路层帧。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CaptureRecord {
    pub ts_usec: u64,
    pub frame: Vec<u8>,
}

fn read_u32(bytes: &[u8], offset: usize, le: bool) -> u32 {
    let raw = [bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]];
    if le {
        u32::from_le_bytes(raw)
    } else {
        u32::from_be_bytes(raw)
    }
}

/// 读一份流量采集文件（自动识别 pcap / pcapng）。
pub fn read_records(path: impl AsRef<Path>) -> io::Result<Vec<CaptureRecord>> {
    let bytes = std::fs::read(path)?;
    if bytes.len() < 24 {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "流量采集文件过短"));
    }
    if bytes[..4] == [0x0a, 0x0d, 0x0d, 0x0a] {
        return Ok(read_pcapng(&bytes));
    }
    read_classic_pcap(&bytes)
}

fn read_classic_pcap(bytes: &[u8]) -> io::Result<Vec<CaptureRecord>> {
    let magic = u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
    let (le, nano) = match magic {
        0xa1b2c3d4 => (true, false),
        0xa1b23c4d => (true, true),
        0xd4c3b2a1 => (false, false),
        0x4d3cb2a1 => (false, true),
        _ => {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "未知 pcap magic"));
        }
    };
    let mut out = Vec::new();
    let mut offset = 24usize;
    while offset + 16 <= bytes.len() {
        let sec = read_u32(bytes, offset, le) as u64;
        let frac = read_u32(bytes, offset + 4, le) as u64;
        let incl = read_u32(bytes, offset + 8, le) as usize;
        if offset + 16 + incl > bytes.len() {
            break;
        }
        let ts = sec * 1_000_000 + if nano { frac / 1_000 } else { frac };
        out.push(CaptureRecord {
            ts_usec: ts,
            frame: bytes[offset + 16..offset + 16 + incl].to_vec(),
        });
        offset += 16 + incl;
    }
    Ok(out)
}

fn read_pcapng(bytes: &[u8]) -> Vec<CaptureRecord> {
    let mut out = Vec::new();
    let mut offset = 0usize;
    while offset + 12 <= bytes.len() {
        let block_type = read_u32(bytes, offset, true);
        let block_len = read_u32(bytes, offset + 4, true) as usize;
        if block_len < 12 || offset + block_len > bytes.len() {
            break;
        }
        // EPB（type 6）：interface_id / ts_high / ts_low / cap_len / orig_len / data
        if block_type == 6 && block_len >= 32 {
            let ts_high = read_u32(bytes, offset + 12, true) as u64;
            let ts_low = read_u32(bytes, offset + 16, true) as u64;
            let cap_len = read_u32(bytes, offset + 20, true) as usize;
            let start = offset + 28;
            if start + cap_len <= bytes.len() {
                out.push(CaptureRecord {
                    ts_usec: (ts_high << 32) | ts_low,
                    frame: bytes[start..start + cap_len].to_vec(),
                });
            }
        }
        offset += block_len;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 本地语料（gitignore）：只验容器解析能读出记录，不做业务断言。
    #[test]
    #[ignore]
    fn reads_local_capture() {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../tools/protocol/captures/battle_20261105_211355.pcap"
        );
        let records = read_records(path).expect("读取本地流量采集");
        assert!(records.len() > 1000, "记录数 {}", records.len());
        assert!(records[0].frame.len() > 14, "至少含以太网头");
    }
}
