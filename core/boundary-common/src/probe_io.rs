//! RM-ARCH-007 探针共用 IO：把「一局」读成有序的 `(seq, msg_type, proto 区)` 序列。
//!
//! 两个探针（`level_state_probe` / `event_order_probe`）共用本模块，避免各自重写
//! base64 / TGCP 头 / trailer 处理（L2-011）。**只做取帧，不做任何语义判断**。
//!
//! 支持两种来源（与 ADR-308 闸1 同口径）：
//! - `ledger`：桌面端 `battle_ledger/<id>/`，`<id>.ndjson` 的 `kind=raw` 记录给出
//!   `seq` / `msg_type` / 相对路径；`.bin` 为裸 protobuf 帧体（`artifact_kind=proto_region`）。
//! - `corpus`：ADR-308 语料会话目录（`frames.jsonl`，`plain_b64` = 整段 TGCP 明文）。
//!
//! 合规：✅ L1-019（缺字段/坏帧跳过并计数，不猜）、L2-011（单点复用）。

use protocol_wire::battle_replay::{load_frames_jsonl, Frame};
use protocol_wire::crypto::TRAILER_TAIL_LEN;
use protocol_wire::tgcp::parse_tgcp_header;
use std::path::{Path, PathBuf};

/// 一帧的可消费视图。
#[derive(Debug, Clone)]
pub struct ProbeFrame {
    /// 解码序（ledger = ndjson seq；corpus = frames.jsonl seq）。
    pub seq: u32,
    pub msg_type: u16,
    /// proto 区（已按方向切 header、按 trailer 标志裁尾）。
    pub proto: Vec<u8>,
}

/// 读取单局 ledger 目录中指定消息号的帧（按 seq 升序）。
///
/// 返回 `(frames, skipped)`——`skipped` = 读不到文件/路径非法而跳过的条数（如实计数）。
pub fn load_ledger_frames(dir: &Path, wanted: &[u16]) -> Result<(Vec<ProbeFrame>, usize), String> {
    let name = dir
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(|| "ledger 目录名不可解".to_string())?;
    let ndjson = dir.join(format!("{name}.ndjson"));
    let text = std::fs::read_to_string(&ndjson).map_err(|e| format!("读 ndjson 失败：{e}"))?;
    let mut raws: Vec<(u64, u16, String)> = Vec::new();
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let Ok(v) = serde_json::from_str::<serde_json::Value>(line) else {
            continue;
        };
        if v.get("kind").and_then(|k| k.as_str()) != Some("raw") {
            continue;
        }
        let (Some(seq), Some(msg_type), Some(path)) = (
            v.get("seq").and_then(|x| x.as_u64()),
            v.get("msg_type").and_then(|x| x.as_u64()),
            v.get("path").and_then(|x| x.as_str()),
        ) else {
            continue;
        };
        let msg_type = u16::try_from(msg_type).unwrap_or(0);
        if !wanted.contains(&msg_type) {
            continue;
        }
        raws.push((seq, msg_type, path.to_string()));
    }
    raws.sort_by_key(|(seq, _, _)| *seq);
    let mut out = Vec::with_capacity(raws.len());
    let mut skipped = 0usize;
    for (seq, msg_type, rel) in raws {
        // 路径限定在 ledger 目录内（拒 `..` 穿越；raw 记录由本机采集写入）。
        if rel.split(['/', '\\']).any(|c| c == "..") {
            skipped += 1;
            continue;
        }
        match std::fs::read(dir.join(&rel)) {
            Ok(bytes) => out.push(ProbeFrame {
                seq: u32::try_from(seq).unwrap_or(u32::MAX),
                msg_type,
                proto: bytes,
            }),
            Err(_) => skipped += 1,
        }
    }
    Ok((out, skipped))
}

/// 枚举语料根下含 `frames.jsonl` 的会话目录。
pub fn collect_corpus_sessions(root: &Path) -> std::io::Result<Vec<PathBuf>> {
    let mut out = Vec::new();
    for entry in std::fs::read_dir(root)? {
        let entry = entry?;
        let p = entry.path();
        if p.is_dir() && p.join("frames.jsonl").is_file() {
            out.push(p);
        }
    }
    out.sort();
    Ok(out)
}

/// 读取单个语料会话中指定消息号的帧（按 seq 升序）。
pub fn load_corpus_frames(dir: &Path, wanted: &[u16]) -> Result<(Vec<ProbeFrame>, usize), String> {
    let text = std::fs::read_to_string(dir.join("frames.jsonl"))
        .map_err(|e| format!("读 frames.jsonl 失败：{e}"))?;
    let frames = load_frames_jsonl(&text).map_err(|(line, e)| format!("第 {line} 行非法：{e}"))?;
    let mut out = Vec::new();
    let mut skipped = 0usize;
    for frame in &frames {
        let Some(msg_type) = frame.msg_type else {
            skipped += 1;
            continue;
        };
        if !wanted.contains(&msg_type) {
            continue;
        }
        match corpus_proto(frame) {
            Some(proto) => out.push(ProbeFrame {
                seq: frame.seq,
                msg_type,
                proto,
            }),
            None => skipped += 1,
        }
    }
    Ok((out, skipped))
}

/// `Frame.plain_b64` → proto 区（按方向切 TGCP header；语料 `trailer_ok=true` 时裁尾）。
fn corpus_proto(frame: &Frame) -> Option<Vec<u8>> {
    if frame.plain_b64.is_empty() {
        return None;
    }
    let bytes = base64_decode(&frame.plain_b64)?;
    let (_header, payload) = parse_tgcp_header(&bytes, frame.dir);
    let proto = match frame.trailer_ok {
        Some(true) if payload.len() > TRAILER_TAIL_LEN => &payload[..payload.len() - TRAILER_TAIL_LEN],
        _ => payload,
    };
    Some(proto.to_vec())
}

/// 标准 base64 解码（语料由本仓编码器产出；`=` 与换行忽略）。
fn base64_decode(s: &str) -> Option<Vec<u8>> {
    fn val(c: u8) -> Option<u8> {
        match c {
            b'A'..=b'Z' => Some(c - b'A'),
            b'a'..=b'z' => Some(c - b'a' + 26),
            b'0'..=b'9' => Some(c - b'0' + 52),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        }
    }
    let mut out = Vec::with_capacity(s.len() * 3 / 4);
    let mut buf = 0u32;
    let mut bits = 0u8;
    for &c in s.as_bytes() {
        if c == b'=' || c == b'\n' || c == b'\r' {
            continue;
        }
        let v = val(c)?;
        buf = (buf << 6) | u32::from(v);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xFF) as u8);
        }
    }
    Some(out)
}
