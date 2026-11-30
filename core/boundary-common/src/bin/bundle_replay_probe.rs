//! bundle 回放薄壳（**ADR-434 §13 T2b**）：`battle_session_replay/v1` → 驱动器 → 报告。
//!
//! 与 `engine_replay_probe` 的分工：本 bin 只吃**契约包**（种子/动作/观测已在包里），
//! 不解析协议帧；驱动与对拍全部在 `battle_core::session_replay_driver` 单点。
//!
//! 用法：
//! ```text
//! echo '{"bundle":"_tmp_bundle.json","anchor":"each_turn"}' | bundle_replay_probe
//! echo '{"bundle":"<SessionReplay JSON>","anchor":"start"}' | bundle_replay_probe
//! ```
//!
//! 输出 `bundle_replay_probe/v1`：三域计数 + 首分叉（带 comparable 回填）+ 原因直方图。
//! 退出码：0 成功；2 用法/解析失败（不产出半份报告）。

use std::collections::BTreeMap;
use std::io::Read;

use battle_core::session_replay_driver::{drive, Anchor, Divergence, DriveOptions};
use battle_record::session_replay::SessionReplay;
use boundary_common::replay_bundle::load_skill_specs;

fn main() {
    let mut buf = String::new();
    if std::io::stdin().read_to_string(&mut buf).is_err() {
        eprintln!("读 stdin 失败");
        std::process::exit(2);
    }
    let req: serde_json::Value = match serde_json::from_str(&buf) {
        Ok(value) => value,
        Err(error) => {
            eprintln!("stdin 不是合法 JSON: {error}");
            std::process::exit(2);
        }
    };
    let Some(source) = req["bundle"].as_str() else {
        eprintln!("stdin 缺 bundle（JSON 字符串或文件路径）");
        std::process::exit(2);
    };
    let anchor = req["anchor"].as_str().unwrap_or("start");
    let anchor = match anchor {
        "none" => Anchor::None,
        "start" => Anchor::Start,
        "each_turn" => Anchor::EachTurn,
        other => {
            eprintln!("anchor 只支持 none|start|each_turn，收到: {other}");
            std::process::exit(2);
        }
    };

    let raw = if source.trim_start().starts_with('{') {
        source.to_string()
    } else {
        match std::fs::read_to_string(source) {
            Ok(text) => text,
            Err(error) => {
                eprintln!("读 bundle 失败（{source}）：{error}");
                std::process::exit(2);
            }
        }
    };
    let replay = SessionReplay::from_json(&raw).unwrap_or_else(|error| {
        eprintln!("bundle 校验失败: {error}");
        std::process::exit(2);
    });

    let (skills, skills_loaded) = load_skill_specs(req["skills_path"].as_str());
    let result = drive(
        &replay,
        &skills,
        DriveOptions {
            anchor,
            watch_status: req["watch_status"].as_bool().unwrap_or(false),
        },
        |_attack, _defenders| 1.0,
    );

    let comparable_turns = replay.turns.iter().filter(|turn| turn.comparable.ok).count() as u64;
    let mut reasons: BTreeMap<String, u64> = BTreeMap::new();
    for turn in &replay.turns {
        for reason in &turn.comparable.reasons {
            *reasons.entry(reason.clone()).or_insert(0) += 1;
        }
    }
    let first_overall = result
        .first_overall
        .as_ref()
        .map(|divergence| divergence_json(divergence, &replay));
    let first_by_domain: serde_json::Map<String, serde_json::Value> = result
        .first_by_domain
        .iter()
        .map(|(domain, divergence)| {
            (domain.to_string(), divergence_json(divergence, &replay))
        })
        .collect();

    let out = serde_json::json!({
        "schema": "bundle_replay_probe/v1",
        "session": replay.meta.battle_id,
        "anchor": req["anchor"].as_str().unwrap_or("start"),
        "skills_table_loaded": skills_loaded,
        "bundle_notes": replay.notes,
        "turns_compared": result.turns_compared,
        "full_match": result.full_match,
        "full_match_rate_pct": rate(result.full_match, result.turns_compared),
        "hp": {
            "match": result.hp_match,
            "total": result.hp_total,
            "rate_pct": rate(result.hp_match, result.hp_total),
        },
        "on_field": {
            "match": result.of_match,
            "total": result.of_total,
            "rate_pct": rate(result.of_match, result.of_total),
        },
        "deaths_match_turns": result.deaths_match_turns,
        "fallback_actions": result.fallback_actions,
        "skill_missing": result.skill_missing,
        "actor_overrides": result.actor_overrides,
        "initial_anchor": result.initial_anchor,
        "first_divergence": {
            "step": if req["anchor"].as_str().unwrap_or("start") == "each_turn" {
                first_overall.clone().unwrap_or(serde_json::Value::Null)
            } else {
                serde_json::Value::Null
            },
            "cumulative": if req["anchor"].as_str().unwrap_or("start") != "each_turn" {
                first_overall.unwrap_or(serde_json::Value::Null)
            } else {
                serde_json::Value::Null
            },
        },
        "first_divergence_by_domain": first_by_domain,
        "comparable_turns": comparable_turns,
        "reasons_histogram": reasons,
        "status_snapshots": result.status_snapshots.iter().map(|snap| serde_json::json!({
            "turn": snap.turn,
            "side": snap.side,
            "slot": snap.slot,
            "status": snap.status,
            "stacks": snap.stacks,
        })).collect::<Vec<_>>(),
        "logs": result.logs.iter().map(|log| serde_json::json!({
            "turn": log.turn,
            "lines": log.lines,
        })).collect::<Vec<_>>(),
        "trait_buffs": result.trait_buffs.iter().map(|buff| serde_json::json!({
            "turn": buff.turn,
            "side": buff.side,
            "slot": buff.slot,
            "key": buff.key,
            "stacks": buff.stacks,
        })).collect::<Vec<_>>(),
        "turns": result.turns.iter().map(|turn| serde_json::json!({
            "turn": turn.turn,
            "compared": turn.compared,
            "fullMatch": turn.full_match,
        })).collect::<Vec<_>>(),
    });
    println!("{}", serde_json::to_string_pretty(&out).unwrap_or_default());
}

fn divergence_json(divergence: &Divergence, replay: &SessionReplay) -> serde_json::Value {
    let mut value = serde_json::json!({
        "turn": divergence.turn,
        "domain": divergence.domain,
        "side": divergence.side,
        "slot": divergence.slot,
        "engine": divergence.engine,
        "truth": divergence.truth,
    });
    if let Some(turn) = replay
        .turns
        .iter()
        .find(|turn| turn.turn == divergence.turn)
    {
        value["comparable"] = serde_json::json!(turn.comparable);
    }
    value
}

fn rate(matched: u64, total: u64) -> Option<f64> {
    (total > 0).then(|| (matched as f64 / total as f64 * 10000.0).round() / 100.0)
}
