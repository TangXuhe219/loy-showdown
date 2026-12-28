//! `ledger_recompute` —— 存量对局账本批量重算 CLI（ADR-583 P2）。
//!
//! 用法：`ledger_recompute <battle_ledger 根目录 | ledger.ndjson 路径>...`
//!
//! 输入 = 本地（或从服务器/NAS 拉下的）`battle_ledger` 目录：每局子目录内的
//! `ledger_*.ndjson`（结构化事件流——重算主料，见 ADR-583 §1 盘点）。
//! 输出 = 每局一行 JSON（stdout）：`{ledgerId, battleId, roundCount, rounds:[{round,
//! reason, actions:[…]}]}`——回合分组按**现行语义**（ADR-582 等）重放得出，供
//! 存量记录/语料修复管线消费。
//!
//! ## v1 已声明的近似（ADR-583 D2，与在线归属链的残差登记为对拍项）
//!
//! - `is_trait`：skill_id ∈ 200000..=299999（id 段近似；在线链另有 traits 表与
//!   300xxx 段扩展）；
//! - 侧别：`actorSlot >= 100` ⇒ enemy、1..=6 ⇒ my（实测 3=我方 / 402=敌方；
//!   空或异常 ⇒ unknown，不猜）；
//! - 只消费 `perform` 帧 `payload.events[]` 子事件（et=1/4/6/7）与
//!   `turn_observation`；`battle_action`（选操作指令同步帧）不参与归轮。
//!
//! 合规：✅ 符合 L1-016（归轮单源 = round_replay）/ L1-019（近似显式登记）/ L2-004。

use std::env;
use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};

use protocol_wire::round_replay::{replay_rounds, ReplayEvent};

/// et → kind 词汇（`RoundActionKind::parse` 输入）；其余 et（2/3/5…效果/印记 tick）
/// 在在线链不生成行动行（走状态栏/效果处理），重放同样跳过。
fn kind_of_et(et: u64) -> Option<&'static str> {
    match et {
        1 => Some("cast"),
        4 => Some("damage"),
        6 => Some("switch"),
        7 => Some("faint"),
        _ => None,
    }
}

fn is_trait_id(skill_id: i64) -> bool {
    (200_000..=299_999).contains(&skill_id)
}

/// 侧别 token（v1 近似：actorSlot 阈值；空/异常 = unknown 不猜）。
fn side_of_actor_slot(slot: Option<i64>) -> &'static str {
    match slot {
        Some(s) if (1..=6).contains(&s) => "my",
        Some(s) if s >= 100 => "enemy",
        _ => "",
    }
}

/// 解析一份 ledger ndjson → 重放事件流 + 元信息（ledger_id / battle_id）。
fn parse_ledger(path: &Path) -> (Vec<ReplayEvent>, String, Option<String>) {
    let mut events: Vec<ReplayEvent> = Vec::new();
    let mut ledger_id = String::new();
    let mut battle_id: Option<String> = None;
    let file = fs::File::open(path).unwrap_or_else(|e| panic!("打开失败 {}: {e}", path.display()));
    for line in BufReader::new(file).lines() {
        let Ok(line) = line else { continue };
        let Ok(o) = serde_json::from_str::<serde_json::Value>(&line) else { continue };
        match o.get("kind").and_then(|v| v.as_str()) {
            Some("header") => {
                if let Some(id) = o.get("ledger_id").and_then(|v| v.as_str()) {
                    ledger_id = id.to_string();
                }
            }
            Some("settle") => {
                if let Some(id) = o.get("battle_id").and_then(|v| v.as_str()) {
                    battle_id = Some(id.to_string());
                }
            }
            Some("event") => {
                let ek = o.get("event_kind").and_then(|v| v.as_str()).unwrap_or("");
                match ek {
                    "turn_observation" => {
                        let round_no =
                            o.get("round_no").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
                        events.push(ReplayEvent::TurnHint { round_no });
                    }
                    "perform" => {
                        // payload.events 可能是 JSON 字符串或数组（双形态兼容）。
                        let raw_events = o
                            .pointer("/payload/events")
                            .map(|v| {
                                if let Some(s) = v.as_str() {
                                    serde_json::from_str::<serde_json::Value>(s)
                                        .unwrap_or(serde_json::Value::Null)
                                } else {
                                    v.clone()
                                }
                            })
                            .unwrap_or(serde_json::Value::Null);
                        if let Some(arr) = raw_events.as_array() {
                            for ev in arr {
                                let et = ev.get("et").and_then(|v| v.as_u64()).unwrap_or(0);
                                let Some(kind) = kind_of_et(et) else {
                                    continue; // 效果/印记 tick 等不生成行动行（与在线链同口径）
                                };
                                let skill_id = ev
                                    .get("skillId")
                                    .and_then(|v| v.as_i64())
                                    .or_else(|| ev.get("skill_id").and_then(|v| v.as_i64()))
                                    .unwrap_or(-1);
                                let slot = ev
                                    .get("actorSlot")
                                    .and_then(|v| v.as_i64())
                                    .or_else(|| ev.get("actor_slot").and_then(|v| v.as_i64()));
                                let describe =
                                    ev.get("describe").and_then(|v| v.as_str()).unwrap_or("");
                                events.push(ReplayEvent::Action {
                                    side_or_direction: side_of_actor_slot(slot).to_string(),
                                    kind: kind.to_string(),
                                    is_trait: et == 1 && is_trait_id(skill_id),
                                    describe: describe.to_string(),
                                });
                            }
                        }
                    }
                    _ => {} // battle_action（选操作指令）/阵容/伤害通道 v1 不参与归轮
                }
            }
            _ => {}
        }
    }
    (events, ledger_id, battle_id)
}

/// 展开输入参数：目录 → 其下各子目录的 ledger_*.ndjson；文件原样返回。
fn expand(paths: Vec<PathBuf>) -> Vec<PathBuf> {
    let mut out = Vec::new();
    for p in paths {
        if p.is_dir() {
            let Ok(rd) = fs::read_dir(&p) else { continue };
            for entry in rd.flatten() {
                let sub = entry.path();
                if sub.is_dir() {
                    if let Ok(inner) = fs::read_dir(&sub) {
                        for f in inner.flatten() {
                            let fp = f.path();
                            if fp.extension().and_then(|e| e.to_str()) == Some("ndjson")
                                && fp.file_name()
                                    .and_then(|n| n.to_str())
                                    .map(|n| n.starts_with("ledger_"))
                                    .unwrap_or(false)
                            {
                                out.push(fp);
                            }
                        }
                    }
                }
            }
        } else {
            out.push(p);
        }
    }
    out
}

fn main() {
    let args: Vec<PathBuf> = env::args().skip(1).map(PathBuf::from).collect();
    if args.is_empty() {
        eprintln!("用法: ledger_recompute <battle_ledger 根目录 | ledger.ndjson>...");
        std::process::exit(2);
    }
    let stdout = std::io::stdout();
    let mut out = stdout.lock();
    for path in expand(args) {
        let (events, ledger_id, battle_id) = parse_ledger(&path);
        let rounds = replay_rounds(&events);
        let actions_summary: Vec<serde_json::Value> = rounds
            .iter()
            .map(|r| {
                serde_json::json!({
                    "round": r.round,
                    "reason": format!("{:?}", r.reason),
                    "actions": r.action_indices.iter().map(|&i| {
                        match &events[i] {
                            ReplayEvent::Action { side_or_direction, kind, is_trait, describe } =>
                                serde_json::json!({
                                    "side": side_or_direction, "kind": kind,
                                    "isTrait": is_trait, "describe": describe,
                                }),
                            ReplayEvent::TurnHint { .. } => serde_json::Value::Null,
                        }
                    }).collect::<Vec<_>>(),
                })
            })
            .collect();
        let line = serde_json::json!({
            "ledgerId": ledger_id,
            "battleId": battle_id,
            "roundCount": rounds.len(),
            "rounds": actions_summary,
        });
        writeln!(out, "{line}").ok();
    }
}
