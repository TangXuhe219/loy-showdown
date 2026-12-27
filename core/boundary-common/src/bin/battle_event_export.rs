//! 完整事件流导出（ADR-434 · 2026-12-01）：把 perform 流的**全部** `et` 归一成事件行。
//!
//! ## 为什么要有这个 bin
//!
//! 协作者数据集里的 `battle_events.jsonl` 只导出了七类事件（cast / damage / effect /
//! switch / death / weather / resonance），**没有 `et=5`（HP 变化）**——于是「治疗」在我们的
//! 分析里完全消失，只剩回合末净 HP，一度被误判成「协议不给治疗」（C26 已推翻）。
//!
//! 本 bin 自己从原始帧导出**全量**事件，成为我们分析层的事件真相源（不再受协作者导出
//! 口径限制）。输出按 `(session 由调用方指定, turn, 帧序)` 排序，一行一事件。
//!
//! ## 事件族（归一 `kind`）
//!
//! | et | kind | 关键字段 |
//! |---|---|---|
//! | 1 | `cast` | skill / actorSlot / actorPlayerId / energyDelta |
//! | 4 | `damage` | target / damage / hpChange / hpAfter / overflow |
//! | **5** | **`hpChange`** | target / hpChange / hpAfter（**正 = 治疗、负 = 受伤**） |
//! | **6** | **`energyChange`** | target / energyDelta / energyAfter |
//! | 2 / 3 / 10 | `effect` | effect / change / stacks / actor / target / category / buffId / effectBase / leftRound |
//! | 7 | `death` | targetSide / ownerId |
//! | 8 | `revive` | — |
//! | 9 | `skillLink` | skill / actorSlot / targetCluster |
//! | 13 | `switch` | from / to / isCmd |
//! | 20 / 35 | `skillBar` | petId / slots |
//! | 37 | `supply` / 50 `resonance` / 29 `other` | 原样透传关键字段 |
//! | 0（元事件） | `weather` | 4886 f13/f19 初始化 + perform f29 变化：weatherId / weatherKey / expireRound |
//! | 0（元事件） | `buffSnapshot` | 4886/4890 全量 buff 快照（category/caster/stacks） |
//! | 0（元事件） | `skillState` | 4890/4886 creature dynamicSkills（state/castCnt/costEnergy/cdRound） |
//! | 0（元事件） | `energyInit` | 4886 f33 初始能量（缺失不补 10） |
//!
//! ## 用法
//!
//! ```text
//! echo '{"path":"_tmp_corpus/<source>","session":"s001"}' | battle_event_export
//! ```
//! 输出 JSONL（stdout）；`--out` 由调用方重定向，本 bin 不写盘。

use std::collections::BTreeMap;
use std::io::{Read, Write};

use protocol_wire::battle_creatures::{
    extract_lineup_creatures, extract_round_creatures_including_unnamed,
};
use protocol_wire::battle_init_slots::extract_init_energy;
use protocol_wire::buff_state::{category_name, extract_pet_buffs, weather_key};
use protocol_wire::damage_origin::{
    cast_group_key, classify_et4_origin_with_meta, Et4OriginEvidence, SkillMetaHint,
};
use protocol_wire::faint::{extract_perform_events, PERFORM_MSG_TYPE};
use protocol_wire::turn::{extract_turn_observation, TURN_MSG_TYPE};
use protocol_wire::LINEUP_MSG_TYPE;

fn main() {
    let mut input = String::new();
    if std::io::stdin().read_to_string(&mut input).is_err() {
        eprintln!("读 stdin 失败");
        std::process::exit(2);
    }
    let req: serde_json::Value = match serde_json::from_str(input.trim()) {
        Ok(v) => v,
        Err(e) => {
            eprintln!("非法 JSON: {e}");
            std::process::exit(2);
        }
    };
    let Some(path) = req.get("path").and_then(|v| v.as_str()) else {
        eprintln!("缺 path");
        std::process::exit(2);
    };
    let session = req
        .get("session")
        .and_then(|v| v.as_str())
        .unwrap_or("unknown")
        .to_string();

    // ADR-553 / prereg v2：可选技能元数据提示（离线映射表，见 tools/ml/pilot_a_skill_meta.py）。
    // 缺省则退化为 heuristic_v0（仅协议证据），不改旧行为。
    let skill_meta: BTreeMap<String, (String, i64)> = req
        .get("skill_meta")
        .and_then(|v| v.as_str())
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
        .and_then(|v| v.get("skills").and_then(|m| m.as_object()).cloned())
        .map(|m| {
            m.iter()
                .filter_map(|(k, v)| {
                    let cat = v.get("category")?.as_str()?.to_string();
                    let power = v.get("power").and_then(|p| p.as_i64()).unwrap_or(0);
                    Some((k.clone(), (cat, power)))
                })
                .collect()
        })
        .unwrap_or_default();
    let classifier_version = if skill_meta.is_empty() {
        "heuristic_v0"
    } else {
        "heuristic_v1"
    };

    let (frames, _skipped) = match boundary_common::probe_io::load_corpus_frames(
        std::path::Path::new(path),
        &[PERFORM_MSG_TYPE, TURN_MSG_TYPE, LINEUP_MSG_TYPE],
    ) {
        Ok(v) => v,
        Err(e) => {
            eprintln!("读帧失败: {e}");
            std::process::exit(2);
        }
    };

    // 注：cast 只带**槽位编码**（1..6 我方 / 401..406 敌方）；簇号映射由消费端按
    // `battle_events` 已验口径做（本项目 2026-12-01 实测自算映射易错，不重复实现）。
    // 缺失族（hpChange / energyChange / skillLink / skillBar / supply）的 target 本身
    // 就是簇号，消费端按 (session, turn, 簇) 直接关联即可。

    let stdout = std::io::stdout();
    let mut out = std::io::BufWriter::new(stdout.lock());
    let mut turn: i32 = 0;
    let mut seq: u64 = 0;
    // ADR-553 Gate 0：最近同 (turn, actorSlot, skill) 的 et=1 施放帧 seq，
    // 供 et=4 多段伤害按施放归组（不含 per-hit seq）。
    let mut cast_frame_seq: BTreeMap<(i32, Option<u64>, Option<u64>), u32> = BTreeMap::new();

    for frame in &frames {
        // Gate 1：开局帧（4886）顶层天气（f13/f19）——weather 事件初始化锚。
        if frame.msg_type == LINEUP_MSG_TYPE {
            let scan = extract_pet_buffs(&frame.proto, Some(frame.msg_type));
            if let Some(w) = scan.weather {
                seq += 1;
                let obj = serde_json::json!({
                    "session": session,
                    "turn": 1,
                    "seq": seq,
                    "et": 0,
                    "kind": "weather",
                    "weatherId": w.weather_id,
                    "weatherKey": w.key.or_else(|| weather_key(w.weather_id)),
                    "expireRound": w.expire_round,
                    "weatherSource": w.source,
                });
                let _ = writeln!(out, "{obj}");
            }
            for snap in &scan.pets {
                seq += 1;
                let entries: Vec<serde_json::Value> = snap
                    .entries
                    .iter()
                    .map(|b| {
                        serde_json::json!({
                            "buffId": b.buff_id,
                            "stacks": b.stacks,
                            "category": b.category,
                            "categoryName": category_name(b.category),
                            "leftRound": b.left_round,
                            "casterId": b.caster_id,
                            "hidden": b.hidden,
                            "appendRound": b.append_round,
                        })
                    })
                    .collect();
                let obj = serde_json::json!({
                    "session": session,
                    "turn": 1,
                    "seq": seq,
                    "et": 0,
                    "kind": "buffSnapshot",
                    "snapshotSource": "lineup",
                    "petId": snap.pet_id,
                    "full": snap.full,
                    "traitId": snap.trait_id,
                    "stateBits": snap.state_bits,
                    "entries": entries,
                });
                let _ = writeln!(out, "{obj}");
            }
            // Gate 1：开局 4886 的 lineup creature 也带动态技能态（补 turn1 冷却覆盖）。
            let lineup = extract_lineup_creatures(&frame.proto, Some(frame.msg_type));
            for (side, pets) in [("my", &lineup.my), ("enemy", &lineup.enemy)] {
                for pet in pets {
                    if pet.dynamic_skills.is_empty() {
                        continue;
                    }
                    seq += 1;
                    let skills: Vec<serde_json::Value> = pet
                        .dynamic_skills
                        .iter()
                        .map(|s| {
                            serde_json::json!({
                                "skill": s.skill_id,
                                "slot": s.slot,
                                "state": s.state,
                                "castCnt": s.cast_cnt,
                                "costEnergy": s.cost_energy,
                                "cdRound": s.cd_round,
                                "disableConfDamType": s.disable_conf_dam_type,
                            })
                        })
                        .collect();
                    let obj = serde_json::json!({
                        "session": session,
                        "turn": 1,
                        "seq": seq,
                        "et": 0,
                        "kind": "skillState",
                        "snapshotSource": "lineup",
                        "side": side,
                        "petId": pet.cluster_id,
                        "entityId": pet.entity_id,
                        "name": pet.name.as_str(),
                        "chargingSkillId": pet.charging_skill_id,
                        "skills": skills,
                    });
                    let _ = writeln!(out, "{obj}");
                }
            }
            // Gate 1：4886 初始能量（f33）→ energyInit；缺失不补 10。
            for (pet_id, energy) in extract_init_energy(&frame.proto) {
                seq += 1;
                let obj = serde_json::json!({
                    "session": session,
                    "turn": 1,
                    "seq": seq,
                    "et": 0,
                    "kind": "energyInit",
                    "snapshotSource": "lineup",
                    "petId": pet_id,
                    "energy": energy,
                });
                let _ = writeln!(out, "{obj}");
            }
            continue;
        }
        if frame.msg_type == TURN_MSG_TYPE {
            if let Some(t) = extract_turn_observation(&frame.proto, Some(TURN_MSG_TYPE)).turn {
                turn = turn.max(t as i32);
            }
            // Gate 1：回合观测里的 buff 全量快照（category/caster/stacks；状态已知性锚）。
            let scan = extract_pet_buffs(&frame.proto, Some(TURN_MSG_TYPE));
            for snap in &scan.pets {
                seq += 1;
                let entries: Vec<serde_json::Value> = snap
                    .entries
                    .iter()
                    .map(|b| {
                        serde_json::json!({
                            "buffId": b.buff_id,
                            "stacks": b.stacks,
                            "category": b.category,
                            "categoryName": category_name(b.category),
                            "leftRound": b.left_round,
                            "casterId": b.caster_id,
                            "hidden": b.hidden,
                            "appendRound": b.append_round,
                        })
                    })
                    .collect();
                let obj = serde_json::json!({
                    "session": session,
                    "turn": turn.max(1),
                    "seq": seq,
                    "et": 0,
                    "kind": "buffSnapshot",
                    "snapshotSource": "turn",
                    "petId": snap.pet_id,
                    "full": snap.full,
                    "traitId": snap.trait_id,
                    "stateBits": snap.state_bits,
                    "entries": entries,
                });
                let _ = writeln!(out, "{obj}");
            }
            // Gate 1：回合观测里的 creature 动态技能态（state / cast_cnt / cost_energy / cd_round）。
            let rc = extract_round_creatures_including_unnamed(&frame.proto, Some(TURN_MSG_TYPE));
            for (side, pets) in [("my", &rc.my_on_field), ("enemy", &rc.enemy)] {
                for pet in pets {
                    if pet.dynamic_skills.is_empty() {
                        continue;
                    }
                    seq += 1;
                    let skills: Vec<serde_json::Value> = pet
                        .dynamic_skills
                        .iter()
                        .map(|s| {
                            serde_json::json!({
                                "skill": s.skill_id,
                                "slot": s.slot,
                                "state": s.state,
                                "castCnt": s.cast_cnt,
                                "costEnergy": s.cost_energy,
                                "cdRound": s.cd_round,
                                "disableConfDamType": s.disable_conf_dam_type,
                            })
                        })
                        .collect();
                    let obj = serde_json::json!({
                        "session": session,
                        "turn": turn.max(1),
                        "seq": seq,
                        "et": 0,
                        "kind": "skillState",
                        "side": side,
                        "petId": pet.cluster_id,
                        "entityId": pet.entity_id,
                        "name": pet.name.as_str(),
                        "chargingSkillId": pet.charging_skill_id,
                        "skills": skills,
                    });
                    let _ = writeln!(out, "{obj}");
                }
            }
            continue;
        }
        if frame.msg_type != PERFORM_MSG_TYPE {
            continue;
        }
        for event in extract_perform_events(&frame.proto, Some(PERFORM_MSG_TYPE)) {
            seq += 1;
            let et = event.event_type;
            let base = serde_json::json!({
                "session": session,
                "turn": turn.max(1),
                "seq": seq,
                "et": et,
            });
            // Gate 1：perform f29 天气变化（weather_id / expire_round），与主事件同 seq、先落行。
            if let Some(w) = &event.weather {
                let mut obj = base.clone();
                if let Some(map) = obj.as_object_mut() {
                    map.insert("kind".into(), serde_json::json!("weather"));
                    map.insert("weatherId".into(), serde_json::json!(w.weather_id));
                    map.insert(
                        "weatherKey".into(),
                        serde_json::json!(weather_key(w.weather_id)),
                    );
                    map.insert("expireRound".into(), serde_json::json!(w.expire_round));
                    map.insert("weatherSource".into(), serde_json::json!("change"));
                }
                let _ = writeln!(out, "{obj}");
            }
            let mut emit = |kind: &str, extra: serde_json::Value| {
                let mut obj = base.clone();
                let map = obj.as_object_mut().expect("object");
                map.insert("kind".into(), serde_json::json!(kind));
                if let Some(extra_map) = extra.as_object() {
                    for (key, value) in extra_map {
                        map.insert(key.clone(), value.clone());
                    }
                }
                let _ = writeln!(out, "{obj}");
            };

            match et {
                1 => {
                    cast_frame_seq.insert(
                        (turn.max(1), event.actor_slot, event.skill_id),
                        frame.seq,
                    );
                    let energy = event.sync.first();
                    emit(
                        "cast",
                        serde_json::json!({
                            "skill": event.skill_id,
                            "actorSlot": event.actor_slot,
                            "actorPlayerId": event.actor_player_id,
                            "energyDelta": energy.and_then(|s| s.energy_delta),
                            "energyAfter": energy.and_then(|s| s.energy_after),
                        }),
                    );
                }
                // 一次命中在协议里发**两个 sync 块**（一块带 `damage` 未截断真伤害、
                // 一块带 `hp_change`/`hp_after` 实扣）⇒ 必须按目标合并成**一行**，否则
                // 按行数算段数会翻倍（2026-12-01 实测 4568 vs 协作者 2284）。
                4 => {
                    let mut by_target: BTreeMap<Option<u64>, (Option<u64>, Option<i64>, Option<u64>, Option<i64>)> =
                        BTreeMap::new();
                    for sync in &event.sync {
                        let entry = by_target.entry(sync.target).or_insert((None, None, None, None));
                        if sync.damage.is_some() {
                            entry.0 = entry.0.or(sync.damage);
                        }
                        if sync.hp_change.is_some() {
                            entry.1 = entry.1.or(sync.hp_change);
                        }
                        if sync.hp_after.is_some() {
                            entry.2 = sync.hp_after;
                        }
                        if sync.overflow.is_some() {
                            entry.3 = entry.3.or(sync.overflow);
                        }
                    }
                    let cast_anchor = cast_frame_seq
                        .get(&(turn.max(1), event.actor_slot, event.skill_id))
                        .copied();
                    for (target, (damage, hp_change, hp_after, overflow)) in by_target {
                        let hint = event.skill_id.and_then(|sid| skill_meta.get(&sid.to_string())).map(
                            |(category, power)| SkillMetaHint {
                                category: category.as_str(),
                                power: *power,
                            },
                        );
                        let cls = classify_et4_origin_with_meta(
                            Et4OriginEvidence {
                                skill_id: event.skill_id,
                                actor_slot: event.actor_slot,
                                target,
                            },
                            hint,
                        );
                        let group = cast_group_key(
                            &session,
                            turn.max(1),
                            event.actor_slot,
                            event.skill_id,
                            target,
                            frame.seq,
                            cast_anchor,
                        );
                        emit(
                            "damage",
                            serde_json::json!({
                                "skill": event.skill_id,
                                "actorSlot": event.actor_slot,
                                "target": target,
                                "damage": damage,
                                "hpChange": hp_change,
                                "hpAfter": hp_after,
                                "overflow": overflow,
                                // ADR-553 Gate 0：additive 离线归因字段（L1-019 未知标 unresolved）。
                                "damageOrigin": cls.origin.as_str(),
                                "originMethod": cls.method,
                                "classifierVersion": classifier_version,
                                "performFrameAnchor": frame.seq,
                                "castFrameSeq": cast_anchor,
                                "castGroupKey": group,
                            }),
                        );
                    }
                }
                // ★ HP 变化行（治疗的唯一通道）：正 = 治疗、负 = 受伤。
                5 => {
                    for sync in &event.sync {
                        emit(
                            "hpChange",
                            serde_json::json!({
                                "target": sync.target,
                                "hpChange": sync.hp_change,
                                "hpAfter": sync.hp_after,
                            }),
                        );
                    }
                }
                // 能量变化行。
                6 => {
                    for sync in &event.sync {
                        emit(
                            "energyChange",
                            serde_json::json!({
                                "target": sync.target,
                                "energyDelta": sync.energy_delta,
                                "energyAfter": sync.energy_after,
                            }),
                        );
                    }
                }
                2 | 3 | 10 => {
                    if let Some(effect) = &event.effect {
                        emit(
                            "effect",
                            serde_json::json!({
                                "effect": effect.effect_id,
                                "change": effect.change_type,
                                "stacks": effect.buff.as_ref().map(|b| b.stacks),
                                "actor": effect.actor,
                                "target": effect.target,
                                "leftRound": effect.buff.as_ref().and_then(|b| b.left_round),
                                // Gate 1：et=2 buff_info 分类与归属（status/mark 判别不走硬编码 id）。
                                "buffId": effect.buff.as_ref().map(|b| b.buff_id),
                                "category": effect.buff.as_ref().and_then(|b| b.category),
                                "categoryName": effect
                                    .buff
                                    .as_ref()
                                    .and_then(|b| b.category)
                                    .map(category_name),
                                "effectBase": effect.effect_base,
                                "performType": effect.perform_type,
                                "hidden": effect.buff.as_ref().map(|b| b.hidden),
                                "appendRound": effect.buff.as_ref().and_then(|b| b.append_round),
                            }),
                        );
                    }
                }
                7 => {
                    if let Some(dead) = &event.dead {
                        emit(
                            "death",
                            serde_json::json!({
                                "targetSide": dead.target_side,
                                "ownerId": dead.owner_id,
                            }),
                        );
                    }
                }
                8 => emit("revive", serde_json::json!({})),
                // et=9 = 归属/链路块（f13：f1=actorCluster / f2=targetCluster / f3=skillId）。
                // **f1 是簇号、不是槽位编码**（解析层注释实证）——字段名如实写 actorCluster，
                // 避免下游按 `1..6/401..406` 误读（本项目已两次踩过同类坑）。
                9 => emit(
                    "skillLink",
                    serde_json::json!({
                        "skill": event.skill_id,
                        "actorCluster": event.actor_slot,
                        "targetCluster": event.target_cluster,
                    }),
                ),
                13 => {
                    if let Some(change) = &event.change {
                        emit(
                            "switch",
                            serde_json::json!({
                                "from": change.from_cluster,
                                "to": change.to_cluster,
                                "isCmd": change.is_cmd,
                                "playerId": change.player_id,
                            }),
                        );
                    }
                }
                20 | 35 => emit(
                    "skillBar",
                    serde_json::json!({
                        "petId": event.pet_id,
                        "slots": event.skill_bar.iter().map(|s| s.skill_id).collect::<Vec<_>>(),
                    }),
                ),
                37 => emit("supply", serde_json::json!({})),
                50 => emit("resonance", serde_json::json!({})),
                _ => emit(
                    "other",
                    serde_json::json!({
                        "skill": event.skill_id,
                        "actorSlot": event.actor_slot,
                        "actorPlayerId": event.actor_player_id,
                        "targetCluster": event.target_cluster,
                    }),
                ),
            }
        }
    }
    let _ = out.flush();
}
