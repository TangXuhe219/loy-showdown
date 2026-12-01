//! perform 事件类型普查（ADR-434 · 找出「没解出来」的事件族）。
//!
//! ## 为什么
//! 治疗类技能（休息回复 / 根吸收 / 光合治愈…）在 `battle_events` 里没有独立行，
//! 但协议一定发了 HP 变化。本探针把回合 perform 流的 `et` **全量**清点一遍，按 et 给出
//! 计数、字段集合与样例，用来定位「治疗是哪个 et / 哪个字段」——而不是断言它不存在。
//!
//! ## 输入 / 输出
//! stdin: `{"mode":"corpus","path":"<dir>"}`；输出 `perform_et_probe/v1`：
//! `et_histogram` / `field_keys`（每个 et 出现过的字段名）/ `samples`（每 et 最多 3 条）。
//!
//! 退出码 0 恒出报告（诊断工具）。

use std::collections::{BTreeMap, BTreeSet};
use std::io::Read;

use protocol_wire::faint::{extract_perform_events, perform_events_json, PERFORM_MSG_TYPE};
use protocol_wire::turn::{extract_turn_observation, TURN_MSG_TYPE};

/// HP 变化行（`et=5` 的 sync 块）：`hpChange` 正 = 治疗、负 = 受伤，`hpAfter` = 变化后 HP。
///
/// **这是治疗的唯一协议通道**（2026-12-01 实证）：`battle_events` 的七类事件里没有它，
/// 所以此前「治疗不可判」的结论是**解析缺口**而不是协议缺口。
#[derive(Debug, Clone, serde::Serialize)]
struct HpChangeRow {
    turn: i32,
    target: u64,
    hp_change: i32,
    hp_after: Option<i32>,
}

fn main() {
    let mut input = String::new();
    if std::io::stdin().read_to_string(&mut input).is_err() {
        eprintln!("读 stdin 失败");
        std::process::exit(2);
    }
    let req: serde_json::Value = match serde_json::from_str(input.trim()) {
        Ok(v) => v,
        Err(e) => {
            eprintln!("非法 JSON 请求: {e}");
            std::process::exit(2);
        }
    };
    let Some(path) = req.get("path").and_then(|v| v.as_str()) else {
        eprintln!("缺 path");
        std::process::exit(2);
    };
    let (frames, _skipped) = match boundary_common::probe_io::load_corpus_frames(
        std::path::Path::new(path),
        &[PERFORM_MSG_TYPE, TURN_MSG_TYPE],
    ) {
            Ok(v) => v,
            Err(e) => {
                eprintln!("读帧失败: {e}");
                std::process::exit(2);
            }
        };

    let mut histogram: BTreeMap<u64, u64> = BTreeMap::new();
    let mut field_keys: BTreeMap<u64, BTreeSet<String>> = BTreeMap::new();
    let mut samples: BTreeMap<String, Vec<serde_json::Value>> = BTreeMap::new();

    let mut cur_turn: i32 = 0;
    let mut hp_changes: Vec<HpChangeRow> = Vec::new();
    for frame in &frames {
        if frame.msg_type == TURN_MSG_TYPE {
            if let Some(t) = extract_turn_observation(&frame.proto, Some(TURN_MSG_TYPE)).turn {
                cur_turn = cur_turn.max(t as i32);
            }
            continue;
        }
        if frame.msg_type != PERFORM_MSG_TYPE {
            continue;
        }
        for event in extract_perform_events(&frame.proto, Some(PERFORM_MSG_TYPE)) {
            // HP 变化行（et=5）：治疗的唯一协议通道。
            if event.event_type == 5 {
                for sync in &event.sync {
                    if let (Some(target), Some(change)) = (sync.target, sync.hp_change) {
                        if change != 0 {
                            hp_changes.push(HpChangeRow {
                                turn: cur_turn.max(1),
                                target,
                                hp_change: change as i32,
                                hp_after: sync.hp_after.map(|v| v as i32),
                            });
                        }
                    }
                }
            }
            *histogram.entry(event.event_type).or_insert(0) += 1;
            let json: serde_json::Value =
                serde_json::from_str(&perform_events_json(std::slice::from_ref(&event)))
                    .unwrap_or(serde_json::Value::Null);
            if let Some(list) = json.as_array() {
                if let Some(obj) = list.first().and_then(|v| v.as_object()) {
                    let keys = field_keys.entry(event.event_type).or_default();
                    for key in obj.keys() {
                        keys.insert(key.clone());
                    }
                }
            }
            let entry = samples.entry(event.event_type.to_string()).or_default();
            if entry.len() < 3 {
                entry.push(json);
            }
        }
    }

    let keys_json: serde_json::Map<String, serde_json::Value> = field_keys
        .into_iter()
        .map(|(et, keys)| (et.to_string(), serde_json::json!(keys)))
        .collect();

    println!(
        "{}",
        serde_json::json!({
            "schema": "perform_et_probe/v1",
            "et_histogram": histogram,
            "field_keys": keys_json,
            "samples": samples,
            "hp_changes": hp_changes,
        })
    );
}
