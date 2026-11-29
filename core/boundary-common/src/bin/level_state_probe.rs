//! RM-ARCH-007 · 状态型探针 #1：**等级真值对拍**（ADR-338 / CORR-BATTLE-066）。
//!
//! ## 做什么
//!
//! 把协议观测到的「当前有效等级」`0x1316/0x131a state.f91` 当作 **oracle**，对拍
//! 引擎（battle-core 单一真相源）由规则生成的**等级阶梯**：
//!
//! ```text
//! ladder(L) = PetBattleState {
//!     level_override = Some(基础等级 + 恶龙的奢望::INITIAL_BONUS),   // 引擎常量
//!     level_down_stacks = L,                                        // 降级层
//! }.battle_level()                                                  // 引擎钳界 1..100
//! ```
//!
//! 判据（每条观测一次）：
//! - `match`：`f91` 落在阶梯上 ⇒ 引擎规则与协议一致（并回报对应层数 L）；
//! - `engine_rule_mismatch`：`f91` 不在阶梯上（例如每层不是 10 级 / 钳界不符）；
//! - `protocol_missing`：帧内无 `f91` 或 `f10`（不猜，如实计数）；
//! - `mapping_error`：同一 entity 的 `f91` 出现**上升**（等级不会自涨，除荒芜之噬类
//!   已建模来源；本探针只报不改，供归因）。
//!
//! **为什么是「阶梯」而不是直接算**：探针内**不重抄任何规则数值**（每层 10 级 / 上限 /
//! 下限全部来自 battle-core 的公有常量与方法，L1-018）——协议给出「实际到了几级」，
//! 引擎给出「按规则该有哪几级」，两侧对不上就是引擎或理解错，须归因（四分类见上）。
//!
//! ## 输入（stdin JSON；路径走 stdin，不在 argv 暴露）
//!
//! ```json
//! {"mode":"ledger","path":"C:/Users/.../battle_ledger/ledger_1794242613205_39804_1"}
//! {"mode":"root","path":"_tmp_corpus"}
//! {"mode":"root","path":"_tmp_corpus","confId":3798,"maxLayers":64}
//! ```
//!
//! - `ledger`：桌面端 `battle_ledger` 单局目录（`<name>.ndjson` 的 `kind=raw` 记录给出
//!   `msg_type` + `path`；原始帧为裸 protobuf 帧体）。
//! - `root`：ADR-308 语料根（`<session>/frames.jsonl`，`plain_b64` 为整段 TGCP 明文——
//!   与闸1 同源同口径，按 `msg_type` 走既有提取器）。
//!
//! ## 输出
//!
//! 恒为 JSON（`level_state_probe/v1`）；退出码 `0` 无失配 / `1` 有失配 / `2` 用法错误。
//! 失配**不改变已发布数据**，只产定位线索（探针不写任何业务字段）。
//!
//! 合规：✅ L1-001（边界层组合，不反向依赖）、L1-018（规则数值单源=battle-core）、
//! L1-019（缺字段如实计 `protocol_missing`，不猜）、L2-011（复用既有提取器不重写解析）、
//! L2-015（零 unwrap 于输入路径）。

use std::collections::{BTreeMap, HashMap};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use battle_core::abilities::traits::ELongDeSheWangTrait;
use battle_core::models::battle_pet_spec::BattlePetSpec;
use battle_core::models::pet_battle_state::PetBattleState;
use protocol_wire::battle_creatures::{
    extract_lineup_creatures, extract_round_creatures_including_unnamed, BattleCreature,
};
use boundary_common::probe_io::{collect_corpus_sessions, load_corpus_frames, load_ledger_frames};
use protocol_wire::buff_state::extract_pet_buffs;

/// 冥古龙图鉴 conf（`pets.json game_base_conf_id`；ADR-338 取证口径）。
const DEFAULT_CONF_ID: u64 = 3798;
/// 阶梯层数上限（防护异常层数导致长循环；正常对局远低于此）。
const DEFAULT_MAX_LAYERS: i32 = 64;
/// 消息号：回合观测 / 阵容快照（creature 块宿主）。
/// 降级层 buff id（恶龙的奢望，协议一手：type=2 减益，在场每回合末 +1 层）。
const LEVEL_DOWN_BUFF_ID: u64 = 23_032_730;
const TURN_MSG_TYPE: u16 = 0x131A;
const LINEUP_MSG_TYPE: u16 = 0x1316;

fn debug_enabled() -> bool {
    std::env::var("LOY_LEVEL_PROBE_DEBUG").map(|v| v == "1").unwrap_or(false)
}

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
    let conf_id = req
        .get("confId")
        .and_then(|v| v.as_u64())
        .unwrap_or(DEFAULT_CONF_ID);
    let max_layers = req
        .get("maxLayers")
        .and_then(|v| v.as_i64())
        .map(|v| v.clamp(0, 512) as i32)
        .unwrap_or(DEFAULT_MAX_LAYERS);

    let sessions = match mode {
        "ledger" => vec![PathBuf::from(path)],
        "file" => {
            // 单帧诊断：直接喂一份裸 protobuf 帧体（探针开发/归因用）。
            let msg_type = req
                .get("msgType")
                .and_then(|v| v.as_u64())
                .unwrap_or(u64::from(TURN_MSG_TYPE)) as u16;
            let Ok(bytes) = std::fs::read(path) else {
                eprintln!("读文件失败：{path}");
                return ExitCode::from(2);
            };
            let mut acc = Accumulator::new(conf_id, max_layers);
            acc.feed_frame(0, msg_type, &bytes);
            let out = serde_json::json!({
                "schema": "level_state_probe/v1",
                "probe": "level_truth_ladder",
                "confId": conf_id,
                "sessions": [acc.finish(path.to_string())],
                "summary": { "sessions": 1 },
                "ok": true,
            });
            println!("{}", serde_json::to_string_pretty(&out).unwrap_or_else(|_| "{}".into()));
            return ExitCode::SUCCESS;
        }
        "root" => match collect_corpus_sessions(Path::new(path)) {
            Ok(list) => list,
            Err(e) => {
                eprintln!("无法枚举语料根：{e}");
                return ExitCode::from(2);
            }
        },
        other => {
            eprintln!("未知 mode：{other}（ledger|root|file）");
            return ExitCode::from(2);
        }
    };

    let mut report_sessions = Vec::new();
    let mut total = Summary::default();
    for session in &sessions {
        let outcome = match mode {
            "ledger" => probe_ledger(session, conf_id, max_layers),
            _ => probe_corpus_session(session, conf_id, max_layers),
        };
        let mut session_json = match outcome {
            Ok(v) => v,
            Err(note) => {
                serde_json::json!({
                    "session": session.display().to_string(),
                    "status": "skipped",
                    "note": note,
                })
            }
        };
        if let Some(summary) = session_json.get("summary").cloned() {
            total.add(&summary);
        }
        session_json["mode"] = serde_json::json!(mode);
        report_sessions.push(session_json);
    }

    // 探针 #1（f91 阶梯）与探针 #2（层数↔等级双信号）任一失配都判失败。
    let ok = total.engine_rule_mismatch == 0
        && total.mapping_error == 0
        && total.layer_mismatch == 0;
    let out = serde_json::json!({
        "schema": "level_state_probe/v1",
        "probe": "level_truth_ladder",
        "confId": conf_id,
        "sessions": report_sessions,
        "summary": {
            "sessions": sessions.len(),
            "points": total.points,
            "match": total.matched,
            "engineRuleMismatch": total.engine_rule_mismatch,
            "protocolMissing": total.protocol_missing,
            "mappingError": total.mapping_error,
            "layerMatch": total.layer_matched,
            "layerMismatch": total.layer_mismatch,
            "layerJoinMissing": total.layer_join_missing,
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
struct Summary {
    points: u64,
    matched: u64,
    engine_rule_mismatch: u64,
    protocol_missing: u64,
    mapping_error: u64,
    layer_matched: u64,
    layer_mismatch: u64,
    layer_join_missing: u64,
}

impl Summary {
    fn add(&mut self, s: &serde_json::Value) {
        let g = |k: &str| s.get(k).and_then(|v| v.as_u64()).unwrap_or(0);
        self.points += s.get("points").and_then(|v| v.as_u64()).unwrap_or(0);
        self.matched += g("match");
        self.engine_rule_mismatch += g("engineRuleMismatch");
        self.protocol_missing += g("protocolMissing");
        self.mapping_error += g("mappingError");
        self.layer_matched += g("layerMatch");
        self.layer_mismatch += g("layerMismatch");
        self.layer_join_missing += g("layerJoinMissing");
    }
}

type ProbeResult = Result<serde_json::Value, String>;

/// 单局：语料会话（`frames.jsonl`；帧读取复用 `probe_io`，与事件探针同源）。
fn probe_corpus_session(dir: &Path, conf_id: u64, max_layers: i32) -> ProbeResult {
    let (frames, _skipped) = load_corpus_frames(dir, &[TURN_MSG_TYPE, LINEUP_MSG_TYPE])?;
    let mut acc = Accumulator::new(conf_id, max_layers);
    for frame in &frames {
        acc.feed_frame(frame.seq, frame.msg_type, &frame.proto);
    }
    Ok(acc.finish(dir.display().to_string()))
}

/// 单局：桌面 ledger 目录（帧读取复用 `probe_io`）。
fn probe_ledger(dir: &Path, conf_id: u64, max_layers: i32) -> ProbeResult {
    let (frames, _skipped) = load_ledger_frames(dir, &[TURN_MSG_TYPE, LINEUP_MSG_TYPE])?;
    let mut acc = Accumulator::new(conf_id, max_layers);
    for frame in &frames {
        acc.feed_frame(frame.seq, frame.msg_type, &frame.proto);
    }
    Ok(acc.finish(dir.display().to_string()))
}

/// 单局累加器：协议侧观测 + 引擎阶梯对拍。
struct Accumulator {
    conf_id: u64,
    max_layers: i32,
    /// 引擎阶梯（基础等级 → 有序等级序列）：base 不同则阶梯不同（+39 后封顶受影响）。
    ladders: HashMap<i32, Vec<i32>>,
    /// 每个 entity 的最近观测（seq, f91, 是否在场）。
    last_level: BTreeMap<u64, (u32, i32, bool)>,
    points: u64,
    matched: u64,
    engine_rule_mismatch: u64,
    protocol_missing: u64,
    mapping_error: u64,
    /// 失配明细（最多保留 32 条，避免异常语料爆内存）。
    mismatches: Vec<serde_json::Value>,
    /// 命中分布（层数 → 次数），用于证明探针真的分档走过。
    layer_hits: BTreeMap<i32, u64>,
    /// 场下/结算帧的 f91 分布（只登记不判失配；DBT-ENGINE-044 ⑥）。
    off_field_levels: BTreeMap<i32, u64>,
    /// 探针 #2（层数↔等级双信号）计数。
    layer_join_checked: u64,
    layer_matched: u64,
    layer_mismatch: u64,
    layer_join_missing: u64,
    base_levels: BTreeMap<i32, u64>,
    entities: BTreeMap<u64, u64>,
    /// 诊断：已打印帧数（`LOY_LEVEL_PROBE_DEBUG=1` 时生效，不影响报告）。
    debug_frames: u32,
}

impl Accumulator {
    fn new(conf_id: u64, max_layers: i32) -> Self {
        Self {
            conf_id,
            max_layers,
            ladders: HashMap::new(),
            last_level: BTreeMap::new(),
            points: 0,
            matched: 0,
            engine_rule_mismatch: 0,
            protocol_missing: 0,
            mapping_error: 0,
            mismatches: Vec::new(),
            layer_hits: BTreeMap::new(),
            off_field_levels: BTreeMap::new(),
            layer_join_checked: 0,
            layer_matched: 0,
            layer_mismatch: 0,
            layer_join_missing: 0,
            base_levels: BTreeMap::new(),
            entities: BTreeMap::new(),
            debug_frames: 0,
        }
    }

    /// 引擎阶梯：L = 0..=maxLayers 的 `battle_level()`（去重保序）。
    fn ladder(&mut self, base: i32) -> &Vec<i32> {
        self.ladders.entry(base).or_insert_with(|| {
            let mut out: Vec<i32> = Vec::new();
            for l in 0..=self.max_layers {
                let mut spec = BattlePetSpec::default();
                spec.level = base;
                spec.trait_name = Some("恶龙的奢望".to_string());
                let mut pet = PetBattleState::new(spec, 0, 100, 10, 10);
                // 永久加成（+39）由引擎常量给出，探针不重抄数值（L1-018）。
                pet.level_override = Some(base + ELongDeSheWangTrait::INITIAL_BONUS);
                pet.level_down_stacks = l;
                let lv = pet.battle_level();
                if out.last().copied() != Some(lv) {
                    out.push(lv);
                }
            }
            out
        })
    }

    fn feed_frame(&mut self, seq: u32, msg_type: u16, proto: &[u8]) {
        let creatures: Vec<BattleCreature> = if msg_type == TURN_MSG_TYPE {
            // 探针专用入口：保留帧内名字为空的块（敌方未揭示时 f3 为空，严格口径会整只丢样本）。
            let round = extract_round_creatures_including_unnamed(proto, Some(msg_type));
            if debug_enabled() && self.debug_frames < 6 {
                eprintln!(
                    "[debug] seq={seq} 0x131a applicable={} my_on_field={} enemy={} dropped={} note={}",
                    round.applicable,
                    round.my_on_field.len(),
                    round.enemy.len(),
                    round.dropped,
                    round.note
                );
            }
            round
                .my_on_field
                .into_iter()
                .chain(round.enemy.into_iter())
                .collect()
        } else {
            let lineup = extract_lineup_creatures(proto, Some(msg_type));
            if debug_enabled() && self.debug_frames < 6 {
                eprintln!(
                    "[debug] seq={seq} 0x1316 applicable={} my={} enemy={} dropped={} note={}",
                    lineup.applicable,
                    lineup.my.len(),
                    lineup.enemy.len(),
                    lineup.dropped,
                    lineup.note
                );
            }
            lineup.my.into_iter().chain(lineup.enemy).collect()
        };
        if debug_enabled() && self.debug_frames < 6 {
            self.debug_frames += 1;
            for c in &creatures {
                eprintln!(
                    "[debug]   entity={} conf={:?} form={} name={:?} f10={:?} f91={:?} on_field={}",
                    c.entity_id, c.conf_id, c.form_conf, c.name, c.level, c.live_level, c.on_field
                );
            }
        }
        // RM-ARCH-007 探针 #2：协议 buff 账本（按簇号 = pet_id 连接 creature）。
        // 只在 0x131a 上可用（快照/增量都在该帧型）；其它帧型不带 ⇒ 本轮不做层数判定。
        let layers_by_cluster: Option<HashMap<u64, i32>> = if msg_type == TURN_MSG_TYPE {
            let scan = extract_pet_buffs(proto, Some(msg_type));
            if scan.applicable {
                Some(
                    scan.pets
                        .iter()
                        .map(|snap| {
                            let stacks = snap
                                .entries
                                .iter()
                                .filter(|e| e.buff_id == LEVEL_DOWN_BUFF_ID)
                                .map(|e| e.stacks.max(0) as i32)
                                .sum::<i32>();
                            (snap.pet_id, stacks)
                        })
                        .collect(),
                )
            } else {
                None
            }
        } else {
            None
        };
        // 同一帧内去重（0x131a 我方出战可能同时出现在两条路径）。
        let mut seen = Vec::new();
        for c in creatures {
            if c.conf_id != Some(self.conf_id) {
                continue;
            }
            if seen.contains(&c.entity_id) {
                continue;
            }
            seen.push(c.entity_id);
            self.observe(seq, &c, layers_by_cluster.as_ref());
        }
    }

    fn observe(&mut self, seq: u32, c: &BattleCreature, layers_by_cluster: Option<&HashMap<u64, i32>>) {
        self.points += 1;
        *self.entities.entry(c.entity_id).or_insert(0) += 1;
        let (Some(base), Some(f91)) = (c.level.map(|v| v as i32), c.live_level.map(|v| v as i32))
        else {
            self.protocol_missing += 1;
            return;
        };
        *self.base_levels.entry(base).or_insert(0) += 1;
        // 场下/结算帧：协议 f91 回落到**基础等级**（A 局末段实测，DBT-ENGINE-044 ⑥）。
        // 规则阶梯只对**在场**帧成立（场下不衰减是另一条已证事实）⇒ 场下只登记不判失配。
        if !c.on_field {
            *self.off_field_levels.entry(f91).or_insert(0) += 1;
            self.last_level.insert(c.entity_id, (seq, f91, false));
            return;
        }
        let ladder = self.ladder(base).clone();
        // RM-ARCH-007 探针 #2（**双信号**）：协议 buff 层数（23032730）经引擎阶梯换算出的
        // 等级，必须与协议 f91 一致——两条独立协议信号 + 引擎规则三方对齐才算通过。
        if let Some(map) = layers_by_cluster {
            match c.cluster_id.and_then(|cl| map.get(&cl).copied()) {
                Some(layers) => {
                    let expected = ladder
                        .get(layers as usize)
                        .copied()
                        .unwrap_or_else(|| *ladder.last().unwrap_or(&f91));
                    if expected == f91 {
                        self.layer_matched += 1;
                        *self.layer_hits.entry(layers).or_insert(0) += 1;
                    } else {
                        self.layer_mismatch += 1;
                        if self.mismatches.len() < 32 {
                            self.mismatches.push(serde_json::json!({
                                "class": "layer_ladder_mismatch",
                                "seq": seq,
                                "entityId": c.entity_id,
                                "clusterId": c.cluster_id,
                                "layerStacks": layers,
                                "expectedFromLayers": expected,
                                "protocolLevel": f91,
                                "note": "协议 buff 层数换算的等级 ≠ 协议 f91（两条协议信号冲突）",
                            }));
                        }
                    }
                }
                None => {
                    // 帧内没带该簇的 buff 快照 ⇒ 不判（不猜 0 层，L1-019）。
                    self.layer_join_missing += 1;
                }
            }
        }
        self.layer_join_checked += u64::from(layers_by_cluster.is_some());
        match ladder.iter().position(|&lv| lv == f91) {
            Some(idx) => {
                self.matched += 1;
                *self.layer_hits.entry(idx as i32).or_insert(0) += 1;
            }
            None => {
                self.engine_rule_mismatch += 1;
                if self.mismatches.len() < 32 {
                    self.mismatches.push(serde_json::json!({
                        "class": "engine_rule_mismatch",
                        "seq": seq,
                        "entityId": c.entity_id,
                        "baseLevel": base,
                        "protocolLevel": f91,
                        "engineLadder": ladder,
                        "note": "在场帧 f91 不在引擎等级阶梯上（每层步长/钳界不符）",
                    }));
                }
            }
        }
        // 等级不会自涨（荒芜之噬 +20 属已知来源，出现即登记供归因，不计失配）。
        // 只比「两条在场观测」：场下回落基础等级不算上升。
        if let Some((prev_seq, prev, was_on_field)) = self.last_level.get(&c.entity_id).copied() {
            if was_on_field && f91 > prev && self.mismatches.len() < 32 {
                self.mapping_error += 1;
                self.mismatches.push(serde_json::json!({
                    "class": "mapping_error",
                    "seq": seq,
                    "prevSeq": prev_seq,
                    "entityId": c.entity_id,
                    "prevLevel": prev,
                    "protocolLevel": f91,
                    "note": "同一 entity 在场等级上升（须确认是否荒芜之噬击败+20）",
                }));
            }
        }
        self.last_level.insert(c.entity_id, (seq, f91, true));
    }

    fn finish(self, session: String) -> serde_json::Value {
        serde_json::json!({
            "session": session,
            "confId": self.conf_id,
            "entities": self.entities.iter().map(|(e, n)| serde_json::json!({
                "entityId": e, "observations": n,
            })).collect::<Vec<_>>(),
            "baseLevels": self.base_levels.iter().map(|(b, n)| serde_json::json!({
                "baseLevel": b, "observations": n,
            })).collect::<Vec<_>>(),
            "layerHits": self.layer_hits.iter().map(|(l, n)| serde_json::json!({
                "layers": l, "observations": n,
            })).collect::<Vec<_>>(),
            "offFieldLevels": self.off_field_levels.iter().map(|(lv, n)| serde_json::json!({
                "level": lv, "observations": n,
            })).collect::<Vec<_>>(),
            "layerJoin": {
                "checkedFrames": self.layer_join_checked,
                "match": self.layer_matched,
                "mismatch": self.layer_mismatch,
                "joinMissing": self.layer_join_missing,
            },
            "mismatches": self.mismatches,
            "summary": {
                "points": self.points,
                "match": self.matched,
                "engineRuleMismatch": self.engine_rule_mismatch,
                "protocolMissing": self.protocol_missing,
                "mappingError": self.mapping_error,
                "layerMatch": self.layer_matched,
                "layerMismatch": self.layer_mismatch,
                "layerJoinMissing": self.layer_join_missing,
            },
        })
    }
}
