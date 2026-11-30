//! 单局协议事件流导出（0x1324 表演事件逐条归一，附回合号）——**脱敏**：
//! 不输出 player_id / uin / battleId / entityId；只保留对局内簇号与技能/效果 id。
//!
//! 用法：
//! `cargo run -q -p protocol-wire --example battle_events_dump -- <frames.jsonl 或采集目录> [out.jsonl]`
//!
//! 输出（一行一事件，按帧序）：
//! `{"session","turn","t_ms","kind":"cast|damage|effect|death|switch|weather|revive|supply|resonance","..."}`
//!
//! - `turn`：0x131a 的回合计数（`extract_turn_observation`）向前携带；缺则为 null（不猜）。
//! - `cast`：`actor`（簇）/ `skill` / `energyDelta` / `energyAfter`。
//! - `damage`：`actor` / `skill` / `target` / `damage` / `hpAfter` / `overflow`。
//! - `effect`：`effect` / `change`(1增2变3删) / `base` / `actor` / `target` / `stacks` / `leftRound`。
//! - `switch`：`from` / `to` / `isCmd`；`death`：`actor` / `target`；`weather`：`id` / `expire`。
//! - `resonance`：**共鸣魔法使用动作**（`0x130c magic_op_info` 的 ack，见
//!   `protocol_wire::resonance`）：`pet`(簇) / `skill`(共鸣技能 id，7010020=愿力强化 /
//!   7010070=进化之力…) / `name` / `state` / `upPet`(f5 原值) / `retInfo`。
//!   只导出 ack：实测 req 与 ack 恒一一配对（42/42），且 req 的 `f5` 语义未取证（不猜）。
//!
//! 去重：同一事件可能在多次 poll 的帧里重复出现 ⇒ 按
//! `(packet_index, index, ordinal, kind, 关键载荷)` 去重（与 damage_ledger 的 identity 同思路）。
//! 共鸣动作按 `(frame_seq, pet, skill, state, upPet)` 去重——只吃同帧重复，不吞跨回合的二次使用。

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

use base64::Engine;
use protocol_wire::crypto::TRAILER_TAIL_LEN;
use protocol_wire::direction::Direction;
use protocol_wire::faint::extract_perform_events;
use protocol_wire::resonance::{extract_resonance_ops, PUSHBACK_MSG_TYPE};
use protocol_wire::skill_names_extra_generated::skill_name_extra;
use protocol_wire::tgcp::parse_tgcp_header;
use protocol_wire::turn::extract_turn_observation;
use serde_json::{json, Value};

const MSG_PERFORM: u64 = 0x1324;
const MSG_TURN: u64 = 0x131a;
/// `0x130c ZoneBattleCmdPushbackRsp`：共鸣魔法**使用动作**（magic_op_info / magic_op）。
const MSG_PUSHBACK: u64 = PUSHBACK_MSG_TYPE as u64;

fn direction_of(label: &str) -> Direction {
    match label {
        "s2c" => Direction::S2c,
        "c2s" => Direction::C2s,
        _ => Direction::Unknown,
    }
}

fn frames_files(path: &Path) -> Vec<(PathBuf, String)> {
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
            if p.file_name().and_then(|n| n.to_str()) != Some("frames.jsonl") {
                continue;
            }
            let label = p
                .parent()
                .and_then(|d| d.file_name())
                .and_then(|n| n.to_str())
                .unwrap_or("session")
                .to_string();
            out.push((p, label));
        }
    }
    out.sort();
    out
}

fn main() {
    let mut args = std::env::args().skip(1);
    let Some(target) = args.next() else {
        eprintln!("用法: battle_events_dump <frames.jsonl 或采集目录> [out.jsonl]");
        std::process::exit(2);
    };
    let out_path = args.next();
    let files = frames_files(Path::new(&target));
    if files.is_empty() {
        eprintln!("[错误] {target} 下没有 frames.jsonl");
        std::process::exit(2);
    }

    let b64 = base64::engine::general_purpose::STANDARD;
    let mut lines: Vec<String> = Vec::new();

    for (path, label) in &files {
        let Ok(text) = std::fs::read_to_string(path) else {
            continue;
        };
        let mut turn: Option<u32> = None;
        let mut seen: BTreeSet<(u64, u64, u64, u64, u64, u64, u64, u64)> = BTreeSet::new();
        // 共鸣动作去重键（同帧重复 poll 才折叠）：(frame_seq, pet, skill, state, upPet)。
        let mut resonance_seen: BTreeSet<(u64, u64, u64, u64, u64)> = BTreeSet::new();
        for raw in text.lines() {
            let raw = raw.trim();
            if raw.is_empty() {
                continue;
            }
            let Ok(frame) = serde_json::from_str::<Value>(raw) else {
                continue;
            };
            let Some(plain_b64) = frame.get("plain_b64").and_then(|v| v.as_str()) else {
                continue;
            };
            let Some(msg_type) = frame.get("msg_type").and_then(|v| v.as_u64()) else {
                continue;
            };
            if msg_type != MSG_PERFORM && msg_type != MSG_TURN && msg_type != MSG_PUSHBACK {
                continue;
            }
            let Ok(plaintext) = b64.decode(plain_b64) else {
                continue;
            };
            let dir = direction_of(frame.get("dir").and_then(|v| v.as_str()).unwrap_or("unknown"));
            let (_h, payload) = parse_tgcp_header(&plaintext, dir);
            let trailer_ok = frame
                .get("trailer_ok")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let end = if trailer_ok && payload.len() >= TRAILER_TAIL_LEN {
                payload.len() - TRAILER_TAIL_LEN
            } else {
                payload.len()
            };
            let body = &payload[..end];
            let t_ms = frame.get("t_usec").and_then(|v| v.as_u64()).unwrap_or(0) / 1000;
            let frame_seq = frame.get("seq").and_then(|v| v.as_u64()).unwrap_or(0);

            if msg_type == MSG_TURN {
                if let Some(t) = extract_turn_observation(body, Some(0x131a)).turn {
                    turn = Some(t);
                }
                continue;
            }

            // 0x130c：共鸣魔法使用动作（愿力强化 / 进化之力 / 光合治愈…）——只取 ack 动作结果。
            if msg_type == MSG_PUSHBACK {
                for op in extract_resonance_ops(body, Some(PUSHBACK_MSG_TYPE)) {
                    if op.source != "ack" {
                        continue;
                    }
                    let key = (
                        frame_seq,
                        op.pet_id.unwrap_or(0),
                        op.skill_id.unwrap_or(0),
                        op.state.unwrap_or(0),
                        op.up_pet_id.unwrap_or(0),
                    );
                    if !resonance_seen.insert(key) {
                        continue;
                    }
                    let name = op
                        .skill_id
                        .and_then(|s| u32::try_from(s).ok())
                        .and_then(skill_name_extra);
                    lines.push(
                        json!({
                            "session": label,
                            "turn": turn,
                            "t_ms": t_ms,
                            "frame_seq": frame_seq,
                            "kind": "resonance",
                            "pet": op.pet_id,
                            "skill": op.skill_id,
                            "name": name,
                            "state": op.state,
                            "upPet": op.up_pet_id,
                            "retInfo": op.ret_info,
                        })
                        .to_string(),
                    );
                }
                continue;
            }

            for ev in extract_perform_events(body, Some(0x1324)) {
                let mut push = |kind: &str, payload: Value, key: (u64, u64, u64)| {
                    let (a, b, c) = key;
                    if !seen.insert((
                        ev.packet_index,
                        ev.index,
                        ev.ordinal,
                        a,
                        b,
                        c,
                        ev.event_type,
                        0,
                    )) {
                        return;
                    }
                    let mut row = json!({
                        "session": label,
                        "turn": turn,
                        "t_ms": t_ms,
                        "frame_seq": frame_seq,
                        "kind": kind,
                    });
                    if let (Some(obj), Some(extra)) = (row.as_object_mut(), payload.as_object()) {
                        for (k, v) in extra {
                            obj.insert(k.clone(), v.clone());
                        }
                    }
                    lines.push(row.to_string());
                };

                match ev.event_type {
                    1 => {
                        let energy = ev
                            .sync
                            .iter()
                            .find(|s| s.energy_delta.is_some() || s.energy_after.is_some());
                        let skill = ev.skill_id.unwrap_or(0);
                        push(
                            "cast",
                            json!({
                                "actor": ev.actor_slot,
                                "skill": skill,
                                "energyDelta": energy.and_then(|s| s.energy_delta),
                                "energyAfter": energy.and_then(|s| s.energy_after),
                            }),
                            (ev.actor_slot.unwrap_or(0), skill, 0),
                        );
                    }
                    4 => {
                        let skill = ev.skill_id.unwrap_or(0);
                        for s in &ev.sync {
                            let Some(damage) = s.damage else { continue };
                            push(
                                "damage",
                                json!({
                                    "actor": ev.actor_slot,
                                    "skill": skill,
                                    "target": s.target,
                                    "damage": damage,
                                    "hpAfter": s.hp_after,
                                    "overflow": s.overflow,
                                }),
                                (ev.actor_slot.unwrap_or(0), s.target.unwrap_or(0), damage),
                            );
                        }
                    }
                    2 | 3 | 10 => {
                        if let Some(e) = ev.effect.as_ref() {
                            push(
                                "effect",
                                json!({
                                    "effect": e.effect_id,
                                    "change": e.change_type,
                                    "base": e.effect_base,
                                    "actor": e.actor,
                                    "target": e.target,
                                    "stacks": e.buff.as_ref().map(|b| b.stacks),
                                    "leftRound": e.buff.as_ref().and_then(|b| b.left_round),
                                    "category": e.buff.as_ref().and_then(|b| b.category),
                                }),
                                (e.effect_id, e.actor.unwrap_or(0), e.target.unwrap_or(0)),
                            );
                        }
                    }
                    7 => {
                        push(
                            "death",
                            json!({
                                "actor": ev.actor_slot,
                                "target": ev.target_cluster,
                            }),
                            (ev.actor_slot.unwrap_or(0), ev.target_cluster.unwrap_or(0), 0),
                        );
                    }
                    13 => {
                        if let Some(c) = ev.change.as_ref() {
                            push(
                                "switch",
                                json!({
                                    "from": c.from_cluster,
                                    "to": c.to_cluster,
                                    "isCmd": c.is_cmd,
                                }),
                                (c.from_cluster.unwrap_or(0), c.to_cluster.unwrap_or(0), 0),
                            );
                        }
                    }
                    _ => {
                        if let Some(w) = ev.weather.as_ref() {
                            push(
                                "weather",
                                json!({
                                    "id": w.weather_id,
                                    "expire": w.expire_round,
                                }),
                                (w.weather_id, 0, 0),
                            );
                        }
                        if let Some(r) = ev.revive.as_ref() {
                            push(
                                "revive",
                                json!({ "caster": r.caster_id }),
                                (r.caster_id.unwrap_or(0), 0, 0),
                            );
                        }
                    }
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
    eprintln!("会话={} 事件={}", files.len(), lines.len());
}
