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
#![recursion_limit = "256"]

use std::collections::BTreeMap;
use std::io::Read;

use battle_core::models::BattleEvent;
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
        // 克制表：驱动器与引擎共用 damage-core 单点表（`type_multiplier`，含双属性
        // 复合口径）——此前恒 1.0 中性是「没接」，不是「表不可用」。
        boundary_common::parse::type_multiplier,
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

    // ── 判定闸（2026-12-01，用户要求「探针近似被当成引擎行为」不再犯）──
    // 只有 `comparable.ok == true` 的回合，其引擎结果才有「判定引擎对错」的资格。
    // 其余回合的引擎输出是「探针在近似输入下跑了什么」，**不是引擎行为**——
    // 此前三次误判（回旋风暴/侵蚀/星陨）都是读了不可比回合的数字就下结论。
    // 结构性堵法：不可比回合的引擎结果不进 verdict 栏，且顶层显式给出资格计数。
    let comparable_turn_set: std::collections::BTreeSet<i32> = replay
        .turns
        .iter()
        .filter(|turn| turn.comparable.ok)
        .map(|turn| turn.turn)
        .collect();
    let eligible_turns = result
        .turns
        .iter()
        .filter(|turn| comparable_turn_set.contains(&turn.turn))
        .collect::<Vec<_>>();
    let count_eligible: std::collections::BTreeSet<i32> = replay
        .turns
        .iter()
        .filter(|turn| turn.comparable.count_domain_ok)
        .map(|turn| turn.turn)
        .collect();
    let count_eligible_turns = result
        .turns
        .iter()
        .filter(|t| count_eligible.contains(&t.turn))
        .collect::<Vec<_>>();
    let verdict_gate = serde_json::json!({
        "rule": "verdict 只允许基于 eligible_turns；non_verdict_turns 的引擎输出 = 探针近似输入下的运行结果，不得用于判定引擎",
        "eligible_turns": eligible_turns.len(),
        "eligible_full_match": eligible_turns.iter().filter(|t| t.full_match).count(),
        "non_verdict_turns": result.turns.len() - eligible_turns.len(),
        "can_issue_verdict": !eligible_turns.is_empty(),
        "count_domain": {
            "rule": "段数/层数/触发/顺序等计数类判定可用；不含伤害数值",
            "eligible_turns": count_eligible_turns.len(),
            "eligible_turn_numbers": count_eligible_turns.iter().map(|t| t.turn).collect::<Vec<_>>(),
            "can_issue_verdict": !count_eligible_turns.is_empty(),
        },
        "first_divergence_in_eligible": result
            .turns
            .iter()
            .filter(|t| comparable_turn_set.contains(&t.turn) && t.compared && !t.full_match)
            .map(|t| t.turn)
            .min(),
        "blocking_reasons_histogram": reasons,
    });
    // 首分叉也分两份：仅资格内 vs 全部（全部那份只供诊断，不供判定）。
    let first_overall_eligible = result
        .first_overall
        .as_ref()
        .filter(|d| comparable_turn_set.contains(&d.turn))
        .map(|d| divergence_json(d, &replay));

    // ── 计数域对拍（只对 count_domain_ok 回合）──
    // 引擎侧：每回合主伤害事件的 hit_count（按 side 归：attacker_id "s{side}p{slot}"）。
    // 协议侧：bundle.turns[].targets[].hit_count（damage 行条数）。
    // 只比段数，不比伤害值（伤害域需六维/克制，另批）。
    let mut count_rows: Vec<serde_json::Value> = Vec::new();
    let mut count_no_engine = 0u64;
    for turn_events in &result.events {
        let Some(record) = replay.turns.iter().find(|t| t.turn == turn_events.turn) else { continue };
        if !record.comparable.count_domain_ok { continue; }
        // 引擎：本回合每侧**施放技能对应**的主伤害 hit_count——按 actions[side].skill_name
        // 匹配 Damage 事件的 skill_name。不取「该侧首条 Damage」：同回合可能有反击 /
        // 另一技能 / tick 伤害，按首条取会把别的技能的段数算到这个动作上
        // （s031 T17：side0 虫群过境 2 段被算到 side1 折射 1 段上 ⇒ 假 2→1 不一致）。
        let mut engine_hits: [Option<i32>; 2] = [None, None];
        // 伤害域诊断（ADR-434）：同一次施放内的伤害合计（引擎侧）。**只作量级诊断**，
        // 不作判定——六维/克制/敌方六维仍缺（见 measurement.registered_approximations）。
        let mut engine_damage: [i64; 2] = [0, 0];
        let want: [Option<String>; 2] = [
            record.actions[0].as_ref().and_then(|a| a.skill_name.clone()),
            record.actions[1].as_ref().and_then(|a| a.skill_name.clone()),
        ];
        for event in &turn_events.events {
            if let BattleEvent::Damage { attacker_id, hit_count, damage, skill_name, .. } = event {
                if *damage <= 0 { continue; }
                let side = attacker_id.strip_prefix('s').and_then(|r| r.split('p').next()).and_then(|s| s.parse::<usize>().ok());
                if let Some(side) = side {
                    if side < 2 && want[side].as_deref() == Some(skill_name.as_str()) {
                        if engine_hits[side].is_none() {
                            engine_hits[side] = Some(*hit_count);
                        }
                        engine_damage[side] += *damage as i64;
                    }
                }
            }
        }
        // 协议侧段数真源 = casts.jsonl 的 targets[].hit_count（提取器产出），由外层脚本按
        // (session, turn, side=actor所在侧) join；探针只输出引擎侧。
        for side in 0..2 {
            match engine_hits[side] {
                Some(h) => count_rows.push(serde_json::json!({
                    "turn": turn_events.turn, "side": side, "engine_hit_count": h,
                    "engine_damage": engine_damage[side],
                })),
                None => { count_no_engine += 1; }
            }
        }
    }
    let out = serde_json::json!({
        "schema": "bundle_replay_probe/v1",
        "count_domain_rows": count_rows,
        "hit_explanations": result.hit_explanations,
        // HP 变化域对拍原料：每回合每只的引擎 HP 前后值（协议侧由 events_full 的
        // hpChange 行按 (turn, cluster) 汇总，二者相减即两边的「单回合净变化」）。
        "hp_deltas": result.hp_deltas,
        // 能量域对拍原料：每回合每只的引擎能量前后值（协议侧来自 energyChange 行的 energyAfter）。
        "energy_deltas": result.energy_deltas,
        // 特性触发域对拍原料：引擎认为本回合触发了特性的 (side, slot)。
        "trait_triggered": result.trait_triggered,
        // 特性生效点（ADR-434 C31 后的正确引擎侧信号）：逐特性×六维的非中性贡献。
        "trait_effects": result.trait_effects,
        "session": replay.meta.battle_id,
        "anchor": req["anchor"].as_str().unwrap_or("start"),
        "skills_table_loaded": skills_loaded,
        "bundle_notes": replay.notes,
        "verdict_gate": verdict_gate,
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
        "injected_effects": result.injected_effects,
        "unmapped_effects": result.unmapped_effects,
        "unmapped_effect_ids": result.unmapped_effect_ids,
        "effects_turns_skipped": result.effects_turns_skipped,
        "weather_applied": result.weather_applied,
        "weather_unknown": result.weather_unknown,
        "skill_runtime_applied": result.skill_runtime_applied,
        "skill_runtime_missing": result.skill_runtime_missing,
        "observed_cast_cleared_cooldown": result.observed_cast_cleared_cooldown,
        "pause_resumes": result.pause_resumes,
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
        "first_divergence_in_eligible": first_overall_eligible,
        "comparable_turns": comparable_turns,
        "reasons_histogram": reasons,
        "_section_non_verdict": "以下 status_snapshots / trait_buffs / logs / events / turns 来自全部回合（含不可比）；仅供诊断输入缺失，不得用于判定引擎",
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
        "events": result.events.iter().map(|turn| {
            let rows: Vec<serde_json::Value> = turn.events.iter().zip(turn.phases.iter())
                .map(|(event, phase)| {
                    let mut value = boundary_common::snapshot::battle_event_to_json(event);
                    value["phase"] = serde_json::json!(phase);
                    value
                })
                .collect();
            serde_json::json!({ "turn": turn.turn, "events": rows })
        }).collect::<Vec<_>>(),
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
