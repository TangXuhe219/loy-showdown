//! 奉献层数「回合级」对表探针（ADR-368 批 1.2 · P0 续）。
//!
//! 用途：用户在实机某一回合报出「奉献种类 + 层数」，用本工具把同一回合的
//! `0x1324` buff_change 事件逐条打出来，直接对照，不再靠猜。
//!
//! 关键事实（本工具依赖的已解析字段）：
//! - `0x1324` 的 `BattlePerformCmd.f3` = **回合号**（官方 schema）；
//! - `et=2` 的 `buff_change`：`f3 buff_id / f4 BuffChangeType(1=ADD/2=CHANGE/3=REMOVE) /
//!   f8 BattleBuffInfo{f2 buff_id, f4 stack(变化后层数), f3 append_round, f6 buff_type,
//!   f32 left_round}`；
//! - 20172450/60/70/80/90 = 奉献 威力/连击/中毒/能耗/吸血（`devotion_buff.rs`）。
//!
//! 用法：
//!   cargo run -p protocol-wire --example probe_devotion_turn -- <frames.jsonl> --round 3
//!   cargo run -p protocol-wire --example probe_devotion_turn -- <frames.jsonl> --round 3 --all-buffs
//!
//! 输出：
//! - `EVENT`：该回合每一条 buff_change（默认只列奉献 id；`--all-buffs` 列全部）；
//! - `STATE`：该回合结束时账本里每只精灵的奉献层数（ADD/CHANGE/REMOVE 依次应用）。
//!
//! 注意：`plain_b64` 是带 10 字节帧头的原始载荷（前 4 字节大端 = msg_type）；
//! 解析器本身吃纯 proto，所以这里先剥头再喂 `extract_perform_events` / `extract_pet_buffs`。

use std::collections::BTreeMap;
use std::fs::File;
use std::io::{BufRead, BufReader};

use base64::Engine;
use protocol_wire::buff_state::{CHANGE_ADD, CHANGE_CHANGE, CHANGE_REMOVE};
use protocol_wire::devotion_buff::{devotion_buff_kind, is_devotion_buff};
use protocol_wire::devotion_state::DevotionCounter;
use protocol_wire::effect_names_generated::effect_name;
use protocol_wire::faint::{extract_perform_events, PERFORM_MSG_TYPE};
use protocol_wire::wire_walk::{
    walk_proto, WireValue, WIRE_LENGTH_DELIMITED, WIRE_VARINT,
};

fn proto_area(payload: &[u8], msg_type: u16) -> &[u8] {
    if payload.len() > 10 {
        let be = u32::from_be_bytes([payload[0], payload[1], payload[2], payload[3]]);
        if be == u32::from(msg_type) {
            return &payload[10..];
        }
    }
    payload
}

/// `0x1324` → `BattlePerformCmd.f3` 回合号。
fn perform_round(proto: &[u8]) -> Option<u64> {
    let top = walk_proto(proto, 0, proto.len()).ok()?;
    let cmd = top
        .fields
        .iter()
        .zip(top.values.iter())
        .find_map(|(f, v)| {
            if f.0 == 1 && f.1 == WIRE_LENGTH_DELIMITED {
                if let WireValue::Bytes(b) = v {
                    return Some(b.as_slice());
                }
            }
            None
        })?;
    let cw = walk_proto(cmd, 0, cmd.len()).ok()?;
    for (f, v) in cw.fields.iter().zip(cw.values.iter()) {
        if f.0 == 3 && f.1 == WIRE_VARINT {
            if let WireValue::Varint(x) = v {
                return Some(u64::try_from(*x).unwrap_or(0));
            }
        }
    }
    None
}

fn op_name(op: Option<u64>) -> &'static str {
    match op {
        Some(CHANGE_ADD) => "ADD",
        Some(CHANGE_CHANGE) => "CHANGE",
        Some(CHANGE_REMOVE) => "REMOVE",
        Some(_) => "UNKNOWN_OP",
        None => "-",
    }
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.is_empty() {
        eprintln!(
            "usage: probe_devotion_turn <frames.jsonl> [--round N] [--all-buffs]"
        );
        std::process::exit(2);
    }
    let mut path: Option<&str> = None;
    let mut want_round: Option<u64> = None;
    let mut all_buffs = false;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--round" => {
                i += 1;
                want_round = args.get(i).and_then(|s| s.parse().ok());
                if want_round.is_none() {
                    eprintln!("--round 缺少合法回合号");
                    std::process::exit(2);
                }
            }
            "--all-buffs" => all_buffs = true,
            other if other.starts_with("--") => {
                eprintln!("未知参数：{other}");
                std::process::exit(2);
            }
            other => path = Some(other),
        }
        i += 1;
    }
    let Some(path) = path else {
        eprintln!("缺少 frames.jsonl 路径");
        std::process::exit(2);
    };
    let file = match File::open(path) {
        Ok(f) => f,
        Err(e) => {
            eprintln!("[skip] {path}: {e}");
            std::process::exit(1);
        }
    };

    // 只由 buff_change 事件维护的奉献状态：不碰快照（快照不含奉献，整组替换会误清）。
    let mut devotion_state: BTreeMap<(u64, u64), i64> = BTreeMap::new();
    // 游戏内 ×N 口径：本局累计获得层数（DBT-PROTO-077 实机对表）。
    let mut counter = DevotionCounter::new();
    let mut current_round: Option<u64> = None;
    // 本回合待输出的事件（round, seq, target, buff_id, op, stacks, category, append_round, left_round）
    let mut rows: Vec<(u64, u64, u64, u64, Option<u64>, Option<i64>, Option<u64>, Option<u64>, Option<u64>)> =
        Vec::new();

    let flush = |round: u64,
                 rows: &Vec<(u64, u64, u64, u64, Option<u64>, Option<i64>, Option<u64>, Option<u64>, Option<u64>)>,
                 state: &BTreeMap<(u64, u64), i64>,
                 counter: &DevotionCounter,
                 want_round: Option<u64>,
                 all_buffs: bool| {
        if let Some(want) = want_round {
            if want != round {
                return;
            }
        }
        println!("== round {round} ==");
        for (r, seq, target, buff_id, op, stacks, category, append_round, left_round) in rows {
            if !all_buffs && !is_devotion_buff(*buff_id) {
                continue;
            }
            let kind = devotion_buff_kind(*buff_id)
                .map(|k| k.as_str())
                .unwrap_or("non-devotion");
            let name = effect_name(u32::try_from(*buff_id).unwrap_or(0)).unwrap_or("");
            println!(
                "EVENT round={r} seq={seq} target={target} buff={buff_id} kind={kind} \
                 op={} stacks={:?} category={:?} append_round={:?} left_round={:?} name={name}",
                op_name(*op),
                stacks,
                category,
                append_round,
                left_round
            );
        }
        // 按 pet 汇总（事件累计值；不含快照，不代表开局前的未知层数）。
        let mut by_pet: BTreeMap<u64, Vec<String>> = BTreeMap::new();
        for ((pet, buff_id), stacks) in state.iter() {
            if !is_devotion_buff(*buff_id) {
                continue;
            }
            let kind = devotion_buff_kind(*buff_id)
                .map(|k| k.as_str())
                .unwrap_or("?");
            by_pet
                .entry(*pet)
                .or_default()
                .push(format!("{kind}={stacks}"));
        }
        for (pet, parts) in by_pet {
            println!("STATE round={round} pet={pet} {}", parts.join(" "));
        }
        // 游戏内 ×N 口径（实机对表）：本局累计获得层数。
        let totals = counter.totals();
        if !totals.is_empty() {
            let parts: Vec<String> = totals
                .iter()
                .map(|(id, n)| {
                    let kind = devotion_buff_kind(*id).map(|k| k.as_str()).unwrap_or("?");
                    format!("{kind}={n}")
                })
                .collect();
            println!("CUM round={round} {}", parts.join(" "));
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
        let seq = obj.get("seq").and_then(|v| v.as_u64()).unwrap_or(0);
        let proto = proto_area(&payload, msg_type as u16);

        // 快照帧与奉献无关：奉献不在 BattleInsidePetInfo.buffs 快照里，
        // 这里不灌快照（避免整组替换把事件累计的奉献状态误清）。
        if msg_type != u64::from(PERFORM_MSG_TYPE) {
            continue;
        }
        let Some(round) = perform_round(proto) else {
            continue;
        };
        if current_round != Some(round) {
            if let Some(prev) = current_round {
                flush(prev, &rows, &devotion_state, &counter, want_round, all_buffs);
                rows.clear();
            }
            current_round = Some(round);
        }

        let events = extract_perform_events(proto, Some(PERFORM_MSG_TYPE));
        for event in &events {
            if event.event_type != 2 {
                continue;
            }
            let Some(effect) = event.effect.as_ref() else {
                continue;
            };
            let Some(buff) = effect.buff.as_ref() else {
                continue;
            };
            let target = effect.target.unwrap_or(0);
            rows.push((
                round,
                seq,
                target,
                buff.buff_id,
                effect.change_type,
                Some(buff.stacks),
                buff.category,
                buff.append_round,
                buff.left_round,
            ));
            match effect.change_type {
                Some(CHANGE_REMOVE) => {
                    devotion_state.remove(&(target, buff.buff_id));
                }
                Some(CHANGE_ADD) | Some(CHANGE_CHANGE) => {
                    if buff.stacks > 0 {
                        devotion_state.insert((target, buff.buff_id), buff.stacks);
                    } else {
                        devotion_state.remove(&(target, buff.buff_id));
                    }
                }
                _ => {}
            }
            counter.apply_change(
                target,
                buff.buff_id,
                effect.change_type.unwrap_or(0),
                Some(buff.stacks),
            );
        }
    }
    if let Some(round) = current_round {
        flush(round, &rows, &devotion_state, &counter, want_round, all_buffs);
    }
}
