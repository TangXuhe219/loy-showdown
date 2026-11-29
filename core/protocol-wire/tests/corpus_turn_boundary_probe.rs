//! **可选探针**：用真实对局语料核验 `0x131a` 回合收束口径（ADR-333 P2b 前置判据）。
//!
//! 为什么需要它：回放事实以「一回合一行」为前提，而回合边界若被误判，回放会静默错位。
//! 2026-11-10 用两局 `real_match` 语料（`fidelity=A`）实测结论：
//! - 34 个 `0x131a` 帧 ⇒ 31 个回合（turn 1..31 严格递增）；
//! - **turn 11 / 13 / 31 各出现重复帧** ⇒ 「同回合多帧，以首次为准」，幂等去重是**必需**而非优化。
//!
//! 运行（需外部语料目录，含 `frames.jsonl`）：
//! ```text
//! CORPUS_DIR=<corpus/游戏局目录> cargo test -p protocol-wire --test corpus_turn_boundary_probe -- --nocapture
//! ```
//!
//! 未设置 `CORPUS_DIR` ⇒ **显式跳过**（打印「跳过」，不静默：CI 里它不会假装通过）。
//! 该探针不依赖实机——语料本身就是真实对局帧。

use std::path::PathBuf;

use protocol_wire::battle_replay::load_frames_jsonl;
use protocol_wire::turn::extract_turn_observation;

#[test]
fn corpus_131a_turns_are_strictly_increasing() {
    let Ok(dir) = std::env::var("CORPUS_DIR") else {
        eprintln!("跳过：未设置 CORPUS_DIR（可选探针，需外部真实语料）");
        return;
    };
    let path = PathBuf::from(dir).join("frames.jsonl");
    let text = std::fs::read_to_string(&path).expect("读取 frames.jsonl");
    let frames = load_frames_jsonl(&text).expect("解析语料");

    let mut turns: Vec<(u32, usize)> = Vec::new();
    let mut applicable = 0usize;
    let mut duplicates = 0usize;
    for frame in &frames {
        let Some(plain) = frame.plain_bytes() else { continue };
        // 与采集同口径：TGCP 帧头 → payload →（trailer 命中才）裁尾 6 字节。
        let (header, payload) = protocol_wire::tgcp::parse_tgcp_header(&plain, frame.dir);
        if !header.is_parsed() {
            continue;
        }
        let proto_end = if frame.trailer_ok == Some(true) {
            payload
                .len()
                .saturating_sub(protocol_wire::crypto::TRAILER_TAIL_LEN)
        } else {
            payload.len()
        };
        let obs = extract_turn_observation(&payload[..proto_end], header.msg_type);
        if !obs.applicable {
            continue;
        }
        applicable += 1;
        match obs.turn {
            Some(turn) => match turns.last() {
                Some((last, _)) if turn == *last => duplicates += 1,
                _ => turns.push((turn, frame.seq as usize)),
            },
            None => eprintln!(
                "turn=None seq={} walk_exact={} note={}",
                frame.seq, obs.walk_exact, obs.note
            ),
        }
    }
    eprintln!(
        "0x131a 帧数={applicable} 不同回合数={} 重复帧={duplicates}",
        turns.len()
    );
    eprintln!(
        "回合序列(首 12)={:?} 尾 6={:?}",
        turns.iter().take(12).map(|(t, _)| *t).collect::<Vec<_>>(),
        turns.iter().rev().take(6).map(|(t, _)| *t).collect::<Vec<_>>()
    );

    assert!(!turns.is_empty(), "语料里必须至少有一个 0x131a 回合观测");
    // 判据：回合号严格递增（允许跳号——丢帧/截断是事实，不可回填）。
    for window in turns.windows(2) {
        assert!(
            window[1].0 > window[0].0,
            "回合号必须严格递增：{} -> {}",
            window[0].0,
            window[1].0
        );
    }
    // 判据：重复帧若存在，只允许相邻重复（= 同回合第二次确认），不允许乱序回退。
    assert!(
        duplicates < applicable,
        "重复帧数不可能等于全部帧数（口径异常）"
    );
}
