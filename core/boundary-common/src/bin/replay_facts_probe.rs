//! RM-ARCH-014 · 六域对拍 v2 基座：语料/账本 → `replay_facts/v1` 真值时间轴。
//!
//! ## 这是什么、不是什么
//!
//! **是**：把一局帧流（corpus `frames.jsonl` 或桌面 ledger）装配成
//! [`battle_core::replay_facts::ReplayFacts`]（ADR-333 P2 单一实现）——逐回合
//! 在场位 / HP 变化 / 阵亡的**协议真值时间轴**。复用 `ingest_snapshot` 的全部校验
//! （回合回退/重复/越界如实拒收并计数），是「引擎推演 vs 实测」对拍（#7，按回合计 ≥90%）
//! 的真值侧；下一棒 `engine_replay_probe` 消费同一份 JSON 驱动 BattleEngine。
//!
//! **不是**：不做引擎比对（本探针零引擎依赖）、不猜未观测字段（簇无法归属的 HP 条目
//! 如实计数丢弃，不编槽位）。
//!
//! ## 装配口径（全部来自既有提取器，零新解析）
//!
//! - 回合号/在场：`0x131a` `extract_turn_observation`（turn）+ `extract_round_creatures`
//!   （my_on_field / enemy 的 on_field 标志）；
//! - HP 真值：`0x1324` `extract_perform_events` 同步块 `PetSyncInfo.hp_after`（权威绝对值），
//!   目标簇 → (侧,槽) 经 `0x1316`/`0x131a` creature 的 `cluster_id` 映射；
//! - 最大 HP 真值：`0x131a` creature `battle_attr[1]`（ADR-256 口径；ADR-506 §D5 回放链
//!   萌化退化 max_hp 根修），槽位解析与在场位同链（实体锚优先/簇锚回落），未定槽跳过；
//! - 阵亡：按**本回合末**各槽最后一次 HP 观测（`hp_after == 0`）维护当前阵亡集合，
//!   `ingest_snapshot` 单点做差；同回合 0→>0 的免疫回血（化茧）与后续复活（不朽）
//!   不留在死亡集合（ADR-560）；
//! - 侧别锚：只认簇映射；映射不上的条目计入 `cluster_unresolved`（L1-019）。
//!
//! 用法：`echo '{"mode":"corpus","path":"_tmp_corpus/<dir>"}' | cargo run -p boundary-common
//! --bin replay_facts_probe`（stdin JSON 与兄弟探针同契约；输出恒 JSON，exit 2 = 用法错误）。
//!
//! 合规：✅ L1-003/L2-011（语义全在 Rust 既有提取器，本探针只装配）、L1-019（未观测/未归属
//! 全部如实计数，不静默不猜）。

use std::collections::BTreeMap;
use std::io::Read;

use battle_core::replay_facts::{ReplayFacts, Side};
use protocol_wire::battle_creatures::{
    extract_lineup_creatures, extract_round_creatures_including_unnamed,
};
use protocol_wire::battle_roster::extract_battle_roster;
use protocol_wire::faint::{extract_perform_events, PERFORM_MSG_TYPE};
use protocol_wire::turn::{extract_turn_observation, TURN_MSG_TYPE};

const LINEUP_MSG: u16 = 0x1316;
const SETTLE_MSG: u16 = 0x132c;
/// 簇已入账但槽位未知（1316 缺席、仅 131a 补锚）的哨兵——不得进 TurnFact。
const SLOT_UNKNOWN: u8 = u8::MAX;

/// 簇 id → (侧, 槽)。槽 = 阵容顺序下标（0..=5）。
type ClusterMap = BTreeMap<u64, (Side, u8)>;
/// 实体 id → (侧, 槽)。槽 = 0x132c roster 组内序（组 = player_id）。
type EntityMap = BTreeMap<u64, (Side, u8)>;

fn main() {
    let mut buf = String::new();
    if std::io::stdin().read_to_string(&mut buf).is_err() {
        eprintln!("读 stdin 失败");
        std::process::exit(2);
    }
    let req: serde_json::Value = match serde_json::from_str(&buf) {
        Ok(v) => v,
        Err(e) => {
            eprintln!("stdin 不是合法 JSON: {e}");
            std::process::exit(2);
        }
    };
    let Some(path) = req["path"].as_str() else {
        eprintln!("stdin 缺 path");
        std::process::exit(2);
    };
    let dir = std::path::PathBuf::from(path);
    let mode = req["mode"].as_str().unwrap_or("corpus");
    let wanted = [LINEUP_MSG, TURN_MSG_TYPE, PERFORM_MSG_TYPE, SETTLE_MSG];
    let (frames, skipped) = if mode == "ledger" {
        boundary_common::probe_io::load_ledger_frames(&dir, &wanted)
    } else {
        boundary_common::probe_io::load_corpus_frames(&dir, &wanted)
    }
    .unwrap_or_else(|e| {
        eprintln!("读帧失败: {e}");
        std::process::exit(2);
    });

    // ── 预扫 0：0x132c roster（结算帧，全帧内存已读）建「实体→(侧,槽)」锚 ──
    // 组 = player_id（同组同值），组内出现序 = 槽 0..5；我方组 = 含 0x131a my_on_field
    // 任一实体 id 的组（先扫一帧 my_on_field 实体）。结算帧在局末到达，但槽位全程不变，
    // 两遍扫描即可给全程在场位定槽（首版 0/1499 的根修）。
    let mut clusters: ClusterMap = BTreeMap::new();
    let mut my_entities: std::collections::BTreeSet<u64> = Default::default();
    for frame in &frames {
        if frame.msg_type != TURN_MSG_TYPE {
            continue;
        }
        let rc = extract_round_creatures_including_unnamed(&frame.proto, Some(TURN_MSG_TYPE));
        if rc.applicable {
            for c in &rc.my_on_field {
                my_entities.insert(c.entity_id);
            }
        }
    }
    let mut entities: EntityMap = BTreeMap::new();
    let mut my_player: Option<u64> = None;
    for frame in &frames {
        if frame.msg_type != SETTLE_MSG {
            continue;
        }
        let roster = extract_battle_roster(&frame.proto, Some(SETTLE_MSG));
        if !roster.applicable {
            continue;
        }
        // 按 player_id 分组保序；同组重出现（多帧结算）幂等。
        let mut group_idx: BTreeMap<u64, u8> = BTreeMap::new();
        for pet in &roster.pets {
            if pet.is_display_only() {
                continue;
            }
            let next = group_idx.entry(pet.player_id).or_insert(0);
            if *next > 5 {
                continue;
            }
            let side = if my_player == Some(pet.player_id)
                || (my_player.is_none() && my_entities.contains(&pet.entity_id))
            {
                my_player = Some(pet.player_id);
                Side::My
            } else {
                Side::Enemy
            };
            entities.insert(pet.entity_id, (side, *next));
            if pet.cluster_id > 0 {
                clusters.insert(pet.cluster_id, (side, *next));
            }
            *next += 1;
        }
        break; // 只取第一帧结算 roster（幂等锚，多帧不再重排）
    }
    let session = dir.file_name().and_then(|s| s.to_str()).unwrap_or("session").to_string();
    let mut facts = ReplayFacts::new(session.clone(), "offline-probe", "2026-11-14");
    let mut unresolved = 0u64;
    let mut hp_entries = 0u64;
    let mut dead_cumulative: Vec<(u8, u8)> = Vec::new();
    let mut turn_frames = 0u64;
    let mut perform_frames = 0u64;

    // 当前回合的累积事实（在下一个 0x131a 回合边界 flush 给 ingest_snapshot）。
    let mut cur_turn: Option<i32> = None;
    let mut cur_my_on_field: Option<u8> = None;
    let mut cur_enemy_on_field: Option<u8> = None;
    let mut cur_hp: Vec<(u8, u8, i32)> = Vec::new();
    // 本回合观测到的最大 HP（0x131a battle_attr[1]；未定槽簇如实跳过不猜）。
    let mut cur_hp_max: Vec<(u8, u8, i32)> = Vec::new();
    let mut hp_max_entries = 0u64;

    fn flush(
        facts: &mut ReplayFacts,
        cur_turn: Option<i32>,
        my_of: Option<u8>,
        en_of: Option<u8>,
        hp: &mut Vec<(u8, u8, i32)>,
        hp_max: &mut Vec<(u8, u8, i32)>,
        dead: &mut Vec<(u8, u8)>,
    ) {
        if let Some(turn) = cur_turn {
            // ADR-560：按**回合末最后 HP** 维护当前阵亡集合（替代「任一时刻 hp=0
            // 永久累计」）。化茧免疫同回合 0→>0、不朽跨回合复活必须从集合移除；
            // 否则观测 deaths 永久把复活槽锁死（Table2 提前判负/演员已阵亡主因）。
            let mut last_hp: BTreeMap<(u8, u8), i32> = BTreeMap::new();
            for &(side, slot, value) in hp.iter() {
                last_hp.insert((side, slot), value);
            }
            for (key, value) in last_hp {
                if value == 0 {
                    if !dead.contains(&key) {
                        dead.push(key);
                    }
                } else {
                    dead.retain(|entry| *entry != key);
                }
            }
            let dead_snapshot = dead.clone();
            // 拒收（回退/重复/越界）由 ingest 计数进 dropped——本探针如实转述，不吞。
            // ★ingest 收切片不清空：调用方必须自己 drain，否则条目跨回合累积 →
            // 超 MAX_HP_ENTRIES_PER_TURN 整回合被拒（首跑 9 dropped 的根因）。
            let _ = facts.ingest_snapshot_with_hp_max(
                turn, my_of, en_of, hp, hp_max, &dead_snapshot,
            );
            hp.clear();
            hp_max.clear();
        }
    }

    for frame in &frames {
        let payload = frame.proto.as_slice();
        match frame.msg_type {
            LINEUP_MSG => {
                let lu = extract_lineup_creatures(payload, Some(LINEUP_MSG));
                if !lu.applicable {
                    continue;
                }
                for (side, list) in [(Side::My, &lu.my), (Side::Enemy, &lu.enemy)] {
                    for (slot, c) in list.iter().enumerate().take(6) {
                        if let Some(cluster) = c.cluster_id {
                            // 1316 带真实阵容序——只有它能定槽；已定槽不覆盖。
                            clusters.entry(cluster).or_insert((side, slot as u8));
                        }
                    }
                }
            }
            TURN_MSG_TYPE => {
                let obs = extract_turn_observation(payload, Some(TURN_MSG_TYPE));
                let rc = extract_round_creatures_including_unnamed(payload, Some(TURN_MSG_TYPE));
                turn_frames += 1;
                // 0x131a creature 增量补簇锚（敌方 1316 残缺时的主源；槽位未知挂哨兵）。
                for (side, list) in [
                    (Side::My, &rc.my_on_field),
                    (Side::Enemy, &rc.enemy),
                ] {
                    for c in list {
                        if let Some(cluster) = c.cluster_id {
                            clusters.entry(cluster).or_insert((side, SLOT_UNKNOWN));
                        }
                    }
                }
                // 我方在场：my_on_field 恰 1 只才可判（ADR-258 口径）；槽位优先走 0x132c
                // roster 实体锚（全程稳定），缺锚回落簇锚（1316 序），都缺 = 未观测。
                let my_of = (rc.my_on_field.len() == 1)
                    .then(|| {
                        let c = &rc.my_on_field[0];
                        entities
                            .get(&c.entity_id)
                            .copied()
                            .or_else(|| c.cluster_id.and_then(|k| clusters.get(&k).copied()))
                    })
                    .flatten()
                    .filter(|(side, slot)| *side == Side::My && *slot != SLOT_UNKNOWN)
                    .map(|(_, slot)| slot);
                // 敌方在场：on_field 恰 1 只才可判；槽位走 0x132c roster 实体锚 /
                // 簇锚（与 hpMax/my_of 同链），**不再取 enemy 列表下标**——旧实现用
                // 严格提取器丢无名块后的列表下标，名单缺名即整体前移（ADR-557 F1 /
                // ADR-560：Table2 观测 on_field 错槽率 side1 38%）。
                let enemy_on_field: Vec<&_> = rc.enemy.iter().filter(|c| c.on_field).collect();
                let en_of = (enemy_on_field.len() == 1)
                    .then(|| {
                        let c = enemy_on_field[0];
                        entities
                            .get(&c.entity_id)
                            .copied()
                            .or_else(|| c.cluster_id.and_then(|k| clusters.get(&k).copied()))
                    })
                    .flatten()
                    .filter(|(side, slot)| *side == Side::Enemy && *slot != SLOT_UNKNOWN)
                    .map(|(_, slot)| slot);

                let Some(turn) = obs.turn else { continue };
                let turn = turn as i32;
                if cur_turn.is_some() && cur_turn != Some(turn) {
                    flush(&mut facts, cur_turn, cur_my_on_field, cur_enemy_on_field,
                          &mut cur_hp, &mut cur_hp_max, &mut dead_cumulative);
                }
                cur_turn = Some(turn);
                if my_of.is_some() {
                    cur_my_on_field = my_of;
                }
                if en_of.is_some() {
                    cur_enemy_on_field = en_of;
                }
                // hpMax 真值（ADR-506 §D5）：0x131a creature `battle_attr[1]`（ADR-256
                // 口径：[1]=最大HP、[25]=当前HP；desktop 生产 hp_of 同源消费）。
                // 槽位解析与 my_of 同链（实体锚优先、簇锚回落），未定槽如实跳过不猜。
                // 帧口径：0x131a 每回合 1–2 帧（实测 38 回合 54 帧），同回合多帧后写
                // 覆盖前写 = 取末帧 ⇒ 语义为「回合帧 hpMax」，滞后至多一回合。
                // 覆盖面不对称（协议形态所致）：我方只发在战位（my_on_field）⇒ 我方
                // 后排槽本通道不可见；敌方全列表 6 槽可见——如实缺口，不猜不补。
                for (side, list) in [
                    (Side::My, &rc.my_on_field),
                    (Side::Enemy, &rc.enemy),
                ] {
                    for c in list {
                        let anchor = entities
                            .get(&c.entity_id)
                            .copied()
                            .or_else(|| c.cluster_id.and_then(|k| clusters.get(&k).copied()));
                        let Some((anchor_side, slot)) = anchor else { continue };
                        if anchor_side != side || slot == SLOT_UNKNOWN {
                            continue;
                        }
                        let Some(&max_hp) = c.battle_attr.get(1) else { continue };
                        // 防截断（L1-019）：越界/非正值不 `as i32` 硬转，跳过并保持计数。
                        if max_hp <= 0 || max_hp > i32::MAX as i64 {
                            continue;
                        }
                        let key = (side.index(), slot);
                        if let Some(entry) = cur_hp_max
                            .iter_mut()
                            .find(|(s, sl, _)| (*s, *sl) == key)
                        {
                            entry.2 = max_hp as i32;
                        } else {
                            cur_hp_max.push((side.index(), slot, max_hp as i32));
                            // 计数口径：仅统计**去重后的新槽位写入**（跨帧覆盖不重复
                            // 计），与 hp_entries（逐同步事件累计）不同口径，并排读时
                            // 注意分母含义不同。
                            hp_max_entries += 1;
                        }
                    }
                }
            }
            PERFORM_MSG_TYPE => {
                let events = extract_perform_events(payload, Some(PERFORM_MSG_TYPE));
                if events.is_empty() {
                    continue;
                }
                perform_frames += 1;
                for ev in &events {
                    for s in &ev.sync {
                        let (Some(target), Some(hp_after)) = (s.target, s.hp_after) else {
                            continue;
                        };
                        // ADR-560：sync.target 是**簇号**（与 0x132c roster 的 cluster_id
                        // 同空间）。旧实现按 1..6=我方槽 / 401..406=敌方槽的 F-80 槽位编码
                        // 解释：仅在每局簇号恰好与槽编码重合时正确；side 簇号互换的局
                        // （如 869382 / 144236：我方 401..406、敌方 1..6）会把 HP 写到
                        // 对侧槽 → 误判阵亡/存活（Table2 actor_fainted/early_end 主因）。
                        // roster 簇锚优先；无 roster 时才回退旧槽位编码（兼容旧账本）。
                        let side_slot = clusters.get(&target).copied().or_else(|| {
                            if clusters.is_empty() {
                                match target {
                                    1..=6 => Some((Side::My, (target - 1) as u8)),
                                    401..=406 => Some((Side::Enemy, (target - 401) as u8)),
                                    _ => None,
                                }
                            } else {
                                None
                            }
                        });
                        let Some((side, slot)) = side_slot else {
                            unresolved += 1;
                            continue;
                        };
                        // 防截断（与 hpMax 采集同款，L1-019）：越界值不 `as i32` 硬转，
                        // 如实计数 unresolved 并跳过（负值 HP 也不是合法观测）。
                        if !(0..=i32::MAX as u64).contains(&hp_after) {
                            unresolved += 1;
                            continue;
                        }
                        hp_entries += 1;
                        cur_hp.push((side.index(), slot, hp_after as i32));
                    }
                }
            }
            _ => {}
        }
    }
    flush(&mut facts, cur_turn, cur_my_on_field, cur_enemy_on_field,
          &mut cur_hp, &mut cur_hp_max, &mut dead_cumulative);

    let summary = serde_json::json!({
        "schema": "replay_facts_probe/v1",
        "session": session,
        "mode": mode,
        "frames": frames.len(),
        "skipped_frames": skipped,
        "turn_frames": turn_frames,
        "perform_frames": perform_frames,
        "turns_ingested": facts.turn_count(),
        "dropped_by_ingest": facts.dropped(),
        "hp_entries": hp_entries,
        "hp_max_entries": hp_max_entries,
        "deaths_total": dead_cumulative.len(),
        "cluster_unresolved": unresolved,
        // ADR-453 D9：raw 解出的 (cluster → side/slot) 一并透出，供身份回放工具在
        // 0x132c roster 缺席的旧账本上补锚（只读事实，不参与本探针归约）。
        "clusters": clusters.iter().map(|(cluster, (side, slot))| serde_json::json!({
            "cluster": cluster,
            "side": side.index(),
            "slot": slot,
        })).collect::<Vec<_>>(),
        "facts": serde_json::from_str::<serde_json::Value>(&facts.to_json())
            .unwrap_or_default(),
    });
    println!("{}", serde_json::to_string_pretty(&summary).unwrap_or_default());
}
