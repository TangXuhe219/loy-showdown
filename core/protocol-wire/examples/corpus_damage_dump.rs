//! 从安卓采集帧（`battle_replay/v1` 的 frames.jsonl）抽取 0x1324 表演流的**逐段伤害**。
//!
//! 与 `pcap_perform_dump` 的分工：那个吃 pcap（自己做密钥/解密），本文件吃**已解密的帧**
//! （`plain_b64` = 整段 TGCP 明文，方向 `dir` 已标注）。解密实现不在此重复——本文件只做
//! 「明文 → TGCP 定界 → `faint::extract_perform_events` → et=4 sync 块」编排，解析仍是
//! crate 内唯一实现（L1-016）。
//!
//! 用法：
//! `cargo run -q -p protocol-wire --example corpus_damage_dump -- <frames.jsonl 或目录> [out.jsonl]`
//!
//! 输出（stdout 或 out 文件，一行一条**段**）：
//! `file seq t_usec packet_index event_index ordinal skill_id actor_slot target damage hp_change hp_after overflow`
//!
//! 纪律：
//! - 只认 `damage` 字段（`f11` 优先 / 0 或缺失回落 `f13`，解析层已合并），无伤害字段的
//!   et=4 行（纯血量快照）**不猜**，跳过；
//! - `target` / `hp_after` 原样透传，不做簇号→侧别解码（消费端按簇槽编码判侧）；
//! - 段序 = `sync` 块出现顺序（协议下发顺序），不做排序、不做合计——**逐段保留**正是
//!   本工具的存在理由（`damage_ledger` 面向展示会合计，这里面向公式对拍要原始分段）。

use std::path::{Path, PathBuf};

use base64::Engine;
use protocol_wire::crypto::TRAILER_TAIL_LEN;
use protocol_wire::direction::Direction;
use protocol_wire::faint::extract_perform_events;
use protocol_wire::tgcp::parse_tgcp_header;

fn direction_of(label: &str) -> Direction {
    match label {
        "s2c" => Direction::S2c,
        "c2s" => Direction::C2s,
        _ => Direction::Unknown,
    }
}

/// 收集输入的帧文件：单文件 / 目录下的 `*.jsonl` / 目录树里的 `frames.jsonl`。
/// 返回 `(路径, 会话标签)`：`frames.jsonl` 用**父目录名**当会话（采集目录一局一目录），
/// 扁平 `*.jsonl` 用文件名去扩展名当会话。
fn jsonl_files(path: &Path) -> Vec<(PathBuf, String)> {
    if path.is_file() {
        let label = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("session")
            .to_string();
        return vec![(path.to_path_buf(), label)];
    }
    let mut out = Vec::new();
    let mut stack = vec![path.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in rd.flatten() {
            let p = entry.path();
            if p.is_dir() {
                stack.push(p);
                continue;
            }
            if p.extension().and_then(|e| e.to_str()) != Some("jsonl") {
                continue;
            }
            let is_frames = p.file_name().and_then(|n| n.to_str()) == Some("frames.jsonl");
            let label = if is_frames {
                p.parent()
                    .and_then(|d| d.file_name())
                    .and_then(|n| n.to_str())
                    .unwrap_or("session")
                    .to_string()
            } else {
                p.file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("session")
                    .to_string()
            };
            out.push((p, label));
        }
    }
    out.sort();
    out
}

fn main() {
    let mut args = std::env::args().skip(1);
    let Some(target) = args.next() else {
        eprintln!("用法: corpus_damage_dump <frames.jsonl 或目录> [out.jsonl]");
        std::process::exit(2);
    };
    let out_path = args.next();
    let root = Path::new(&target);

    let files = jsonl_files(root);
    if files.is_empty() {
        eprintln!("[错误] {} 下没有 *.jsonl", root.display());
        std::process::exit(2);
    }

    let b64 = base64::engine::general_purpose::STANDARD;
    let mut lines: Vec<String> = Vec::new();
    let mut frames_total = 0usize;
    let mut frames_perform = 0usize;
    let mut segments = 0usize;
    let mut decode_fail = 0usize;

    for (path, session_label) in &files {
        let Ok(text) = std::fs::read_to_string(path) else {
            eprintln!("[跳过] 读不到 {}", path.display());
            continue;
        };
        let file_name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("")
            .to_string();
        for raw in text.lines() {
            let raw = raw.trim();
            if raw.is_empty() {
                continue;
            }
            let Ok(frame) = serde_json::from_str::<serde_json::Value>(raw) else {
                continue;
            };
            frames_total += 1;
            let Some(plain_b64) = frame.get("plain_b64").and_then(|v| v.as_str()) else {
                continue;
            };
            let Some(msg_type) = frame.get("msg_type").and_then(|v| v.as_u64()) else {
                continue;
            };
            let dir_label = frame.get("dir").and_then(|v| v.as_str()).unwrap_or("unknown");
            let Ok(plaintext) = b64.decode(plain_b64) else {
                decode_fail += 1;
                continue;
            };
            let direction = direction_of(dir_label);
            let (_header, payload) = parse_tgcp_header(&plaintext, direction);
            // 采集帧的 trailer_ok 标记尾部 6 字节 TSF4G trailer；剥掉再走 protobuf，
            // 否则尾块会被当成字段解析（解析层不猜未知尾块）。
            let trailer_ok = frame
                .get("trailer_ok")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let end = if trailer_ok && payload.len() >= TRAILER_TAIL_LEN {
                payload.len() - TRAILER_TAIL_LEN
            } else {
                payload.len()
            };
            let events = extract_perform_events(&payload[..end], Some(msg_type as u16));
            if events.is_empty() {
                continue;
            }
            frames_perform += 1;
            let seq = frame.get("seq").and_then(|v| v.as_u64()).unwrap_or(0);
            let t_usec = frame.get("t_usec").and_then(|v| v.as_u64()).unwrap_or(0);
            for ev in events.iter().filter(|e| e.event_type == 4) {
                for sync in &ev.sync {
                    let Some(damage) = sync.damage else {
                        continue;
                    };
                    segments += 1;
                    let row = serde_json::json!({
                        "session": session_label,
                        "file": file_name,
                        "seq": seq,
                        "t_usec": t_usec,
                        "packet_index": ev.packet_index,
                        "event_index": ev.index,
                        "ordinal": ev.ordinal,
                        "skill_id": ev.skill_id,
                        "actor_slot": ev.actor_slot,
                        "target": sync.target,
                        "damage": damage,
                        "hp_change": sync.hp_change,
                        "hp_after": sync.hp_after,
                        "overflow": sync.overflow,
                    });
                    lines.push(row.to_string());
                }
            }
        }
    }

    let body = format!("{}\n", lines.join("\n"));
    match out_path {
        Some(p) => {
            if let Some(parent) = Path::new(&p).parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            if let Err(e) = std::fs::write(&p, body) {
                eprintln!("[错误] 写不出 {p}: {e}");
                std::process::exit(1);
            }
            eprintln!("已写出：{p}");
        }
        None => print!("{body}"),
    }
    eprintln!(
        "文件={} 帧={frames_total} 命中表演流={frames_perform} 伤害段={segments} b64失败={decode_fail}",
        files.len()
    );
}
