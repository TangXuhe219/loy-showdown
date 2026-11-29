//! RM-ARCH-007 · 事件型探针 #1：**换人 / 阵亡事件序**（0x1324 perform 流）。
//!
//! ## 判定范围（先说清「不做什么」）
//!
//! 只做**协议内部事件序自洽**（不含引擎状态机比对——那属闸1 第二段，需 `battle_session`
//! 收敛）。抓的是「事件语义/归属错」这一类：解析错、簇号错、事件被吞/重放、阵亡与换人
//! 顺序错（局1 缺陷 #3/5/6/7 族同源）。
//!
//! | 判据 | 规则性预期 | 判失败 |
//! |---|---|---|
//! | `switch_chain_break` | 同侧连续换人首尾相接：本次 `from` == 上次 `to`（阵亡后当前簇转未知，重新播种） | ✅ |
//! | `double_death` | 同一簇不得二次阵亡 | ✅ |
//! | `switch_self` | `from == to` 事件（198 局实测 15 例**全部** `arg5=0`，且 `arg5=0` 里另有 47 次真换人 ⇒ 无法用 arg5 区分；更像刷新/复活类非换人事件，语义未取证） | ❌ 提示性（L1-019） |
//! | `switch_dead_cluster` | 已阵亡簇作为换出方（可能正是「阵亡→补位」的协议编码，未取证） | ❌ 提示性（L1-019） |
//! | `death_without_damage` | 阵亡当帧未见对它的伤害块 | ❌ 提示性（伤害可能在上一帧/被吞） |
//! | `switch_in_dead_cluster` | 换入已阵亡簇（可能是复活，机制未取证） | ❌ 提示性（L1-019） |
//!
//! 侧别判定（协议一手）：`<400` 我方 / `>=400` 敌方；`playerId → 侧` 由换人事件自学习，
//! 阵亡者侧 = `ownerId` 的侧（**不按 enemy/my 字段名猜**——实测两字段混排「击杀者/参与者」）。
//!
//! ## 输入 / 输出
//!
//! stdin JSON：`{"mode":"ledger|root","path":"…"}`；输出 `event_order_probe/v1`；
//! 退出码 `0` 无违例 / `1` 有违例 / `2` 用法错误。
//!
//! 合规：✅ L1-019（不猜复活机制与字段名；缺证据只提示）、L2-011（帧读取复用 `probe_io`，
//! 事件解析复用 `protocol_wire::faint`）。

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use boundary_common::probe_io::{
    collect_corpus_sessions, load_corpus_frames, load_ledger_frames, ProbeFrame,
};
use protocol_wire::battle_result::{
    extract_battle_result, RESULT_MSG_TYPE,
};
use protocol_wire::faint::{
    extract_perform_deaths, extract_perform_events, PerformEvent, PERFORM_MSG_TYPE,
};

/// 侧别空间分界（协议一手：<400 我方 / >=400 敌方）。
const ENEMY_CLUSTER_BASE: u64 = 400;

fn main() -> ExitCode {
    let mut input = String::new();
    if std::io::stdin().read_to_string(&mut input).is_err() {
        eprintln!("stdin 读取失败");
        return ExitCode::from(2);
    }
    let req: serde_json::Value = match serde_json::from_str(input.trim()) {
        Ok(v) => v,
        Err(e) => {
            eprintln!("请求 JSON 非法：{e}");
            return ExitCode::from(2);
        }
    };
    let Some(path) = req.get("path").and_then(|v| v.as_str()) else {
        eprintln!("缺 path");
        return ExitCode::from(2);
    };
    let mode = req.get("mode").and_then(|v| v.as_str()).unwrap_or("root");
    let sessions: Result<Vec<PathBuf>, String> = match mode {
        "ledger" => Ok(vec![PathBuf::from(path)]),
        "root" => collect_corpus_sessions(Path::new(path))
            .map_err(|e| format!("无法枚举语料根：{e}")),
        other => Err(format!("未知 mode：{other}（ledger|root）")),
    };
    let sessions = match sessions {
        Ok(s) => s,
        Err(e) => {
            eprintln!("{e}");
            return ExitCode::from(2);
        }
    };

    let mut reports = Vec::new();
    let mut total = Totals::default();
    for dir in &sessions {
        let loaded = match mode {
            "ledger" => load_ledger_frames(dir, &[PERFORM_MSG_TYPE, RESULT_MSG_TYPE]),
            _ => load_corpus_frames(dir, &[PERFORM_MSG_TYPE, RESULT_MSG_TYPE]),
        };
        let (frames, skipped) = match loaded {
            Ok(v) => v,
            Err(e) => {
                reports.push(serde_json::json!({
                    "session": dir.display().to_string(),
                    "status": "skipped",
                    "note": e,
                }));
                continue;
            }
        };
        let outcome = probe_session(dir, &frames, skipped);
        total.add(&outcome);
        reports.push(outcome);
    }

    // 硬判据只有两条：换人链断、二次阵亡（其余两类语义未取证，只提示不判红）。
    let ok = total.switch_chain_break == 0 && total.double_death == 0;
    let out = serde_json::json!({
        "schema": "event_order_probe/v1",
        "probe": "switch_faint_order",
        "scope": "protocol_internal（不含引擎状态机比对）",
        "sessions": reports,
        "summary": {
            "sessions": sessions.len(),
            "switchEvents": total.switch_events,
            "deathEvents": total.death_events,
            "switchSelf": total.switch_self,
            "switchChainBreak": total.switch_chain_break,
            "switchDeadCluster": total.switch_dead_cluster,
            "doubleDeath": total.double_death,
            "deathWithoutDamage": total.death_without_damage,
            "switchInDeadCluster": total.switch_in_dead,
            "forcedSwitches": total.forced_switches,
            "reviveEvents": total.revive_events,
            "reviveCleared": total.revive_cleared,
            "supplyEvents": total.supply_events,
            "resonanceEvents": total.resonance_events,
            "skippedFrames": total.skipped_frames,
            "violations": total.violations(),
            "hints": total.hints(),
        },
        "ok": ok,
    });
    println!("{}", serde_json::to_string_pretty(&out).unwrap_or_else(|_| "{}".into()));
    if ok {
        ExitCode::SUCCESS
    } else {
        ExitCode::from(1)
    }
}

#[derive(Default)]
struct Totals {
    switch_events: u64,
    death_events: u64,
    switch_self: u64,
    switch_chain_break: u64,
    switch_dead_cluster: u64,
    double_death: u64,
    death_without_damage: u64,
    switch_in_dead: u64,
    forced_switches: u64,
    revive_events: u64,
    revive_cleared: u64,
    supply_events: u64,
    resonance_events: u64,
    skipped_frames: u64,
}

impl Totals {
    fn add(&mut self, r: &serde_json::Value) {
        let s = r.get("summary");
        let gs = |k: &str| {
            s.and_then(|v| v.get(k))
                .and_then(|v| v.as_u64())
                .unwrap_or(0)
        };
        self.switch_events += gs("switchEvents");
        self.death_events += gs("deathEvents");
        self.switch_self += gs("switchSelf");
        self.switch_chain_break += gs("switchChainBreak");
        self.switch_dead_cluster += gs("switchDeadCluster");
        self.double_death += gs("doubleDeath");
        self.death_without_damage += gs("deathWithoutDamage");
        self.switch_in_dead += gs("switchInDeadCluster");
        self.forced_switches += gs("forcedSwitches");
        self.revive_events += gs("reviveEvents");
        self.revive_cleared += gs("reviveCleared");
        self.supply_events += gs("supplyEvents");
        self.resonance_events += gs("resonanceEvents");
        self.skipped_frames += gs("skippedFrames");
    }

    /// 硬违例（判失败）：链断 + 二次阵亡。
    fn violations(&self) -> u64 {
        self.switch_chain_break + self.double_death
    }

    /// 提示项（不判失败，供后续取证）。
    fn hints(&self) -> u64 {
        self.switch_self + self.switch_dead_cluster
    }
}

/// 自检：故意忽略「阵亡后当前簇未知」的重新播种（用于验证链断判据可证伪）。
fn ignore_death_for_selftest() -> bool {
    std::env::var("LOY_EVENT_PROBE_IGNORE_DEATH")
        .map(|v| v == "1")
        .unwrap_or(false)
}

fn belongs_to_enemy_space(cluster: u64) -> bool {
    cluster >= ENEMY_CLUSTER_BASE
}

/// 单局：先学 `playerId → 侧`，再按 seq 顺序应用换人/阵亡事件。
fn probe_session(dir: &Path, frames: &[ProbeFrame], skipped: usize) -> serde_json::Value {
    let mut stats = Stats::default();
    let mut player_is_enemy: HashMap<u64, bool> = HashMap::new();
    let mut seq_events: BTreeMap<u32, Vec<SessionEvent>> = BTreeMap::new();
    let mut damage_targets_by_seq: HashMap<u32, BTreeSet<u64>> = HashMap::new();

    for frame in frames {
        // 2026-11-10：共鸣魔法**动作**（0x130c magic_op_info）——独立操作，单独计数。
        if frame.msg_type == RESULT_MSG_TYPE {
            let result = extract_battle_result(&frame.proto, Some(frame.msg_type));
            for op in result.magic_ops {
                stats.resonance_events += 1;
                stats.resonance_skills.insert(op.skill_id.unwrap_or(0));
                stats.resonance_pets.insert(op.pet_id.unwrap_or(0));
            }
            continue;
        }
        let events: Vec<PerformEvent> = extract_perform_events(&frame.proto, Some(frame.msg_type));
        let mut targets = BTreeSet::new();
        for ev in &events {
            if let Some(ch) = &ev.change {
                if let (Some(from), Some(to)) = (ch.from_cluster, ch.to_cluster) {
                    // 用换入簇所在空间学习 playerId 侧（首次出现即定）。
                    player_is_enemy
                        .entry(ch.player_id)
                        .or_insert(belongs_to_enemy_space(to));
                    seq_events.entry(frame.seq).or_default().push(
                        SessionEvent::Switch {
                            from,
                            to,
                            player_id: ch.player_id,
                            is_cmd: ch.is_cmd,
                        },
                    );
                }
            }
            for sync in &ev.sync {
                if sync.damage.unwrap_or(0) > 0 {
                    if let Some(t) = sync.target {
                        targets.insert(t);
                    }
                }
            }
            if let Some(rv) = &ev.revive {
                seq_events.entry(frame.seq).or_default().push(SessionEvent::Revive {
                    caster: rv.caster_id,
                    uin: rv.uin,
                });
            }
            if let Some(sp) = &ev.supply {
                seq_events.entry(frame.seq).or_default().push(SessionEvent::Supply {
                    player_id: sp.player_id,
                    pets: sp.pets.iter().filter_map(|p| p.pet_id).collect(),
                });
            }
            if let Some(rs) = &ev.resonance {
                seq_events.entry(frame.seq).or_default().push(SessionEvent::Resonance {
                    pet_id: rs.pet_id,
                });
            }
        }
        if !targets.is_empty() {
            damage_targets_by_seq
                .entry(frame.seq)
                .or_default()
                .extend(targets);
        }
        // 阵亡走独立提取器（`PerformEvent.dead` 实测不填充，本探针 2026-11-10 实测）。
        let deaths = extract_perform_deaths(&frame.proto, Some(frame.msg_type));
        for d in deaths.deaths {
            let Some(owner) = d.owner_id else {
                continue; // 归属未知 ⇒ 死者侧不可判（不猜）。
            };
            let Some(is_enemy) = player_is_enemy.get(&owner).copied().or_else(|| {
                // 尚未学到该 owner：用「哪个字段落在敌空间」推断（按**字段值**，不按字段名）。
                let my_enemy = belongs_to_enemy_space(d.my_id);
                let enemy_enemy = belongs_to_enemy_space(d.enemy_id);
                if my_enemy != enemy_enemy {
                    Some(my_enemy)
                } else {
                    None
                }
            }) else {
                continue;
            };
            let victim = if is_enemy {
                if belongs_to_enemy_space(d.my_id) {
                    d.my_id
                } else {
                    d.enemy_id
                }
            } else if d.my_id != 0 && !belongs_to_enemy_space(d.my_id) {
                d.my_id
            } else {
                d.enemy_id
            };
            if victim == 0 || belongs_to_enemy_space(victim) != is_enemy {
                continue;
            }
            seq_events
                .entry(frame.seq)
                .or_default()
                .push(SessionEvent::Death { cluster: victim });
        }
    }

    // 顺序应用（同 seq 内先死亡后换人：阵亡当帧的换人是其后果，不应判链断）。
    let mut current: HashMap<bool, u64> = HashMap::new();
    let mut dead: BTreeSet<u64> = BTreeSet::new();
    let mut violations: Vec<serde_json::Value> = Vec::new();
    let mut hints: Vec<serde_json::Value> = Vec::new();

    for (seq, mut events) in seq_events {
        events.sort_by_key(|e| match e {
            SessionEvent::Death { .. } => 0,
            SessionEvent::Revive { .. } => 1,
            SessionEvent::Supply { .. } => 2,
            SessionEvent::Resonance { .. } => 3,
            SessionEvent::Switch { .. } => 4,
        });
        let damaged = damage_targets_by_seq.get(&seq);
        for event in events {
            match event {
                SessionEvent::Death { cluster } => {
                    stats.death_events += 1;
                    if !damaged.map(|d| d.contains(&cluster)).unwrap_or(false) {
                        stats.death_without_damage += 1;
                    }
                    if dead.contains(&cluster) && violations.len() < 32 {
                        stats.double_death += 1;
                        violations.push(serde_json::json!({
                            "class": "double_death", "seq": seq, "cluster": cluster,
                            "note": "同一簇二次阵亡",
                        }));
                    }
                    dead.insert(cluster);
                    // 阵亡后该侧当前簇未知（自动换上不发 change 事件，实测）⇒ 清空重新播种。
                    // 自检开关 `LOY_EVENT_PROBE_IGNORE_DEATH=1` 故意不播种：链断判据必须立刻变红，
                    // 否则说明这条判据是空判（本项目「可证伪才算探针」）。
                    if !ignore_death_for_selftest() {
                        current.remove(&belongs_to_enemy_space(cluster));
                    }
                }
                SessionEvent::Revive { caster, uin } => {
                    stats.revive_events += 1;
                    // 复活解除死名单（此前把复活后的精灵误判成「换入已阵亡簇」）。
                    for cl in [caster, uin].into_iter().flatten() {
                        if dead.remove(&cl) {
                            stats.revive_cleared += 1;
                        }
                    }
                }
                SessionEvent::Supply { player_id, pets } => {
                    stats.supply_events += 1;
                    for cl in pets {
                        // 补给/强制换入：该簇成为该侧在场（来源在协议里无 from，不判链）。
                        current.insert(belongs_to_enemy_space(cl), cl);
                        dead.remove(&cl);
                    }
                    let _ = player_id;
                }
                SessionEvent::Resonance { pet_id } => {
                    stats.resonance_events += 1;
                    let _ = pet_id;
                }
                SessionEvent::Switch {
                    from,
                    to,
                    player_id,
                    is_cmd,
                } => {
                    stats.switch_events += 1;
                    // **主动 vs 强制由协议 is_cmd 直读**（官方 schema `BattleChangePet.f5`）：
                    // 强制换人（阵亡补位/技能使然）没有「玩家上一次换入」的语义，
                    // 因此不参与换人链判定——旧实现把它当主动换人 ⇒ 误报链断。
                    let forced = matches!(is_cmd, Some(false));
                    if forced {
                        stats.forced_switches += 1;
                        if dead.contains(&to) {
                            stats.switch_in_dead += 1;
                        }
                        current.insert(belongs_to_enemy_space(to), to);
                        continue;
                    }
                    let is_enemy = belongs_to_enemy_space(from);
                    if from == to {
                        // **玩家指令换人**却 from==to = 不可能 ⇒ 硬违例（协议缺陷/解析错）。
                        // 强制换人里 from==to 的历史样本（15 例）现归 forced 分支，不在此列。
                        stats.switch_self += 1;
                        if violations.len() < 32 {
                            violations.push(serde_json::json!({
                                "class": "switch_self",
                                "seq": seq,
                                "cluster": from,
                                "isCmd": is_cmd,
                                "note": "is_cmd=true 却 from==to（玩家指令换到自己）",
                            }));
                        }
                    }
                    if dead.contains(&from) {
                        stats.switch_dead_cluster += 1;
                        if hints.len() < 32 {
                            hints.push(serde_json::json!({
                                "class": "switch_dead_cluster", "seq": seq,
                                "cluster": from, "to": to,
                                "note": "已阵亡簇作换出方（可能是阵亡→补位的协议编码）",
                            }));
                        }
                    }
                    if let Some(prev) = current.get(&is_enemy).copied() {
                        if prev != from && violations.len() < 32 {
                            stats.switch_chain_break += 1;
                            violations.push(serde_json::json!({
                                "class": "switch_chain_break", "seq": seq,
                                "side": if is_enemy { "enemy" } else { "my" },
                                "expectedFrom": prev, "actualFrom": from, "to": to,
                                "playerId": player_id,
                                "note": "换人链不连续（上次换上 ≠ 本次换下）",
                            }));
                        }
                    }
                    if dead.contains(&to) {
                        stats.switch_in_dead += 1;
                    }
                    current.insert(is_enemy, to);
                }
            }
        }
    }

    serde_json::json!({
        "session": dir.display().to_string(),
        "learnedPlayers": player_is_enemy.iter().map(|(p, e)| serde_json::json!({
            "playerId": p, "side": if *e { "enemy" } else { "my" },
        })).collect::<Vec<_>>(),
        "summary": {
            "switchEvents": stats.switch_events,
            "deathEvents": stats.death_events,
            "switchSelf": stats.switch_self,
            "switchChainBreak": stats.switch_chain_break,
            "switchDeadCluster": stats.switch_dead_cluster,
            "doubleDeath": stats.double_death,
            "deathWithoutDamage": stats.death_without_damage,
            "switchInDeadCluster": stats.switch_in_dead,
            "forcedSwitches": stats.forced_switches,
            "reviveEvents": stats.revive_events,
            "reviveCleared": stats.revive_cleared,
            "supplyEvents": stats.supply_events,
            "resonanceEvents": stats.resonance_events,
            "resonanceSkills": stats.resonance_skills.iter().copied().collect::<Vec<_>>(),
            "resonancePets": stats.resonance_pets.iter().copied().collect::<Vec<_>>(),
            "skippedFrames": skipped,
        },
        "violations": violations,
        "hints": hints,
    })
}

enum SessionEvent {
    Switch {
        from: u64,
        to: u64,
        player_id: u64,
        /// f5 `is_cmd`：`true` = 玩家主动换人；`false` = **强制换人**（阵亡补位/技能使然）。
        /// `None` = 旧帧无该字段（按主动处理以保持旧行为）。
        is_cmd: Option<bool>,
    },
    Death {
        cluster: u64,
    },
    /// 复活（et=8 f10）：解除该簇的「已阵亡」标记。
    Revive {
        caster: Option<u64>,
        uin: Option<u64>,
    },
    /// 补给 / 强制换入（et=37 f45）：登记计数，用于把「强制换人」的来源补齐。
    Supply {
        player_id: Option<u64>,
        pets: Vec<u64>,
    },
    /// 共鸣魔法（et=50 f51）：登记计数（本机语料 0 例，通道先建）。
    Resonance {
        pet_id: Option<u64>,
    },
}

#[derive(Default)]
struct Stats {
    switch_events: u64,
    death_events: u64,
    switch_self: u64,
    switch_chain_break: u64,
    switch_dead_cluster: u64,
    double_death: u64,
    death_without_damage: u64,
    switch_in_dead: u64,
    forced_switches: u64,
    revive_events: u64,
    revive_cleared: u64,
    supply_events: u64,
    resonance_events: u64,
    resonance_skills: BTreeSet<u64>,
    resonance_pets: BTreeSet<u64>,
}
