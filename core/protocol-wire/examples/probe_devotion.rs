//! 奉献 buff 协议探针（ADR-368 批 1.2 · P0）。
//!
//! 读取解码后的帧语料（`frames.jsonl`：`msg_type` + `plain_b64`），调用
//! `buff_state::extract_pet_buffs`，只打印可识别的奉献 buff（20172450..90）及其层数。
//!
//! 用法：
//!   cargo run -p protocol-wire --example probe_devotion -- <frames.jsonl> [...]
//!
//! 输出字段：file / seq / msg_type / pet_id / buff_id / kind / stacks / full。
//! 结论口径：能看到行 = 协议 buff 账本确实带该奉献层数；看不到 = 本局未出现/未解析，
//! 不据此推断“协议没有”。

use std::fs::File;
use std::io::{BufRead, BufReader};

use base64::Engine;
use protocol_wire::buff_state::extract_pet_buffs;
use protocol_wire::devotion_buff::{devotion_buff_kind, is_devotion_buff};

fn varint(mut n: u64) -> Vec<u8> {
    let mut out = Vec::new();
    loop {
        let b = (n & 0x7f) as u8;
        n >>= 7;
        if n == 0 {
            out.push(b);
            return out;
        }
        out.push(b | 0x80);
    }
}

fn count_occurrences(haystack: &[u8], needle: &[u8]) -> usize {
    if needle.is_empty() || haystack.len() < needle.len() {
        return 0;
    }
    haystack
        .windows(needle.len())
        .filter(|w| *w == needle)
        .count()
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.is_empty() {
        eprintln!("usage: probe_devotion <frames.jsonl> [...]");
        std::process::exit(2);
    }

    let mut total_hits = 0usize;
    let mut total_raw_hits = 0usize;
    for path in &args {
        let file = match File::open(path) {
            Ok(f) => f,
            Err(e) => {
                eprintln!("[skip] {path}: {e}");
                continue;
            }
        };
        for line in BufReader::new(file).lines() {
            let Ok(line) = line else { continue };
            let Ok(obj) = serde_json::from_str::<serde_json::Value>(&line) else {
                continue;
            };
            let Some(msg_type) = obj.get("msg_type").and_then(|v| v.as_u64()) else {
                continue;
            };
            if obj.get("decrypt").and_then(|v| v.as_str()) != Some("ok") {
                continue;
            }
            let Some(b64) = obj.get("plain_b64").and_then(|v| v.as_str()) else {
                continue;
            };
            let Ok(payload) = base64::engine::general_purpose::STANDARD.decode(b64) else {
                continue;
            };
            // 先做原始字节扫描：奉献 id 可能出现在 perform/effect 块，而不是 buff 列表。
            for id in 20172450u64..=20172490 {
                if (id - 20172450) % 10 != 0 {
                    continue;
                }
                let n = count_occurrences(&payload, &varint(id));
                if n > 0 {
                    total_raw_hits += n;
                    println!(
                        "{path}\tseq={}\tmsg=0x{:04x}\traw_effect_id={id}\tcount={n}\t(不在 buff 账本，层数语义待确认)",
                        obj.get("seq").and_then(|v| v.as_u64()).unwrap_or(0),
                        msg_type
                    );
                }
            }

            let scan = extract_pet_buffs(&payload, Some(msg_type as u16));
            if !scan.applicable {
                continue;
            }
            for pet in &scan.pets {
                for entry in &pet.entries {
                    if !is_devotion_buff(entry.buff_id) {
                        continue;
                    }
                    total_hits += 1;
                    let kind = devotion_buff_kind(entry.buff_id)
                        .map(|k| k.as_str())
                        .unwrap_or("unmapped");
                    println!(
                        "{path}\tseq={}\tmsg=0x{:04x}\tpet={}\tbuff={}\tkind={kind}\tstacks={}\tfull={}",
                        obj.get("seq").and_then(|v| v.as_u64()).unwrap_or(0),
                        msg_type,
                        pet.pet_id,
                        entry.buff_id,
                        entry.stacks,
                        pet.full
                    );
                }
            }
        }
    }
    eprintln!(
        "[probe_devotion] buff_hits={total_hits} raw_effect_hits={total_raw_hits}"
    );
    if total_hits == 0 && total_raw_hits > 0 {
        eprintln!(
            "[probe_devotion] 结论：奉献 id 在帧内出现，但不在 BattleInsidePetInfo.buffs 快照；层数在 0x1324 的 BattleBuffChange.buff_info.stack（用 probe_devotion_turn 逐回合读）"
        );
    } else if total_hits == 0 && total_raw_hits == 0 {
        eprintln!(
            "[probe_devotion] 未发现奉献 id：本局可能未出现；不据此判定协议缺失"
        );
    }
}
