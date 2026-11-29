//! RM-ARCH-007 · 数值型探针：**等级变化下的伤害响应**（`damage_level_response`）。
//!
//! ## 为什么这条判据成立
//!
//! 引擎伤害式（`damage_core::calculate_damage`）：
//!
//! ```text
//! damage = floor( 攻击 × 有效威力 × 同系 × 克制 × 等级修正 × 终伤系数 / 防御 )
//!        = floor( K × level_coefficient(L) )              // K = 上式除等级修正外的一切
//! ```
//!
//! 同一只攻击者对同一目标用同一技能、且**双方状态未变**时 K 恒定 ⇒ 只要等级变了，
//! 伤害必须按 `level_coefficient(L)` 成比例变化。于是可以**完全不猜 K**：
//!
//! ```text
//! 第一次观测 d1 @ L1  ⇒  K ∈ [d1 / c(L1), (d1+1) / c(L1))
//! 预测第二次         ⇒  d2 ∈ [floor(Kmin·c(L2)), floor(Kmax·c(L2))]（宽度通常 0~1）
//! ```
//!
//! `level_coefficient` 直接取 `damage_core` 的实现（**不重抄系数**，L1-018）。
//!
//! ## 分类
//!
//! | 类别 | 含义 |
//! |---|---|
//! | `match` | 观测落进预测区间 ⇒ 等级确实进了伤害公式 |
//! | `level_not_applied` | 伤害与上次几乎相同（±1）而预测明显不同 ⇒ **等级没生效**（最可疑） |
//! | `damage_drift` | 既不等于上次、也不在预测区间 ⇒ 另有因子变化（需归因，不直接判引擎错） |
//! | `skipped_state_changed` | 两次之间双方 buff 快照变化 ⇒ 不判（K 不恒定，不猜） |
//! | `skipped_level_unknown` | 观测时该簇等级未知 ⇒ 不判 |
//!
//! 判定纪律：只有 `level_not_applied` 判失败；`damage_drift` 只计数+留样（可能是暴击、
//! 天气、特性触发等未建模因子，L1-019 不猜）。
//!
//! ## 输入 / 输出
//!
//! stdin JSON：`{"mode":"ledger|root","path":"…"}`；输出 `damage_level_probe/v1`；
//! 退出码 `0` 无 `level_not_applied` / `1` 有 / `2` 用法错误。
//!
//! 合规：✅ L1-018（系数单点取引擎）、L1-019（K 未知用区间传播；状态变化即跳过）、
//! L2-011（帧读取复用 `probe_io`）。

use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use boundary_common::probe_io::{
    collect_corpus_sessions, load_corpus_frames, load_ledger_frames, ProbeFrame,
};
use damage_core::level_coefficient;
use protocol_wire::battle_creatures::extract_round_creatures_including_unnamed;
use protocol_wire::buff_state::extract_pet_buffs;
use protocol_wire::faint::{extract_perform_events, PERFORM_MSG_TYPE};

const TURN_MSG_TYPE: u16 = 0x131A;
/// et=4 = 伤害/血量同步块。
const EVENT_TYPE_DAMAGE: u64 = 4;
/// et=1 = 技能施放（用于追踪「目标最近用了什么技能」——防御/减伤在协议里是动作，
/// 不是 buff，不纳入指纹就会把「目标开防御」误判成伤害漂移）。
const EVENT_TYPE_CAST: u64 = 1;
/// 真技能 id 下限（技能 id 为 7 位如 7170290；印记/状态行是 6 位 2xxxxx，
/// 实测会混进 et=4 ⇒ 必须按 id 空间区分，否则「印记跳伤」被当技能伤害）。
const MIN_SKILL_ID: u64 = 1_000_000;
/// 等级机制自身携带的 buff（恶龙的奢望：降级层 / 初始加成 / 易伤标记）。
///
/// 它们随等级一起变，**不能算作「K 变了」**——否则每次等级变化都被判成状态变化而跳过，
/// 探针永远判不了（首版实测 44/44 全跳过即此因）。其余 buff 仍严格比对。
const LEVEL_MECHANISM_BUFFS: [u64; 3] = [23_032_730, 23_000_100, 23_000_080];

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
            "ledger" => load_ledger_frames(dir, &[TURN_MSG_TYPE, PERFORM_MSG_TYPE]),
            _ => load_corpus_frames(dir, &[TURN_MSG_TYPE, PERFORM_MSG_TYPE]),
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

    // 只有抓到「等级未生效」判失败；样本不足既不算通过也不算失败（verdict 标注）。
    let ok = total.level_not_applied == 0;
    let out = serde_json::json!({
        "schema": "damage_level_probe/v1",
        "probe": "damage_level_response",
        "sessions": reports,
        // 结论分部（**不许把漂移说成一致**）：样本不足 / 抓到等级未生效 / 全漂移待归因 /
        // 部分一致 / 全一致。
        "verdict": if total.comparisons == 0 {
            "insufficient_sample"
        } else if total.level_not_applied > 0 {
            "level_not_applied_detected"
        } else if total.matched == 0 {
            "unexplained_drift"
        } else if total.damage_drift > 0 {
            "mixed"
        } else {
            "level_response_consistent"
        },
        "summary": {
            "sessions": sessions.len(),
            "comparisons": total.comparisons,
            "match": total.matched,
            "levelNotApplied": total.level_not_applied,
            "damageDrift": total.damage_drift,
            "skippedStateChanged": total.skipped_state_changed,
            "skippedLevelUnknown": total.skipped_level_unknown,
            "skippedFrames": total.skipped_frames,
            "paramModelComparisons": total.param_model_comparisons,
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
    comparisons: u64,
    matched: u64,
    level_not_applied: u64,
    damage_drift: u64,
    skipped_state_changed: u64,
    skipped_level_unknown: u64,
    /// 两次观测**都带** damage_param 的比较数（H1 假设检验的有效样本）。
    param_model_comparisons: u64,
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
        self.comparisons += gs("comparisons");
        self.matched += gs("match");
        self.level_not_applied += gs("levelNotApplied");
        self.damage_drift += gs("damageDrift");
        self.skipped_state_changed += gs("skippedStateChanged");
        self.skipped_level_unknown += gs("skippedLevelUnknown");
        self.skipped_frames += gs("skippedFrames");
        self.param_model_comparisons += gs("paramModelComparisons");
    }
}

/// 一次伤害观测（用于同一 (攻击者, 技能, 目标) 组内比较）。
#[derive(Clone)]
struct DamageObs {
    seq: u32,
    actor: u64,
    target: u64,
    skill: u64,
    damage: i64,
    level: i32,
    /// 目标当时等级（等级只作为**攻击方**输入进公式；目标等级变 ⇒ 其防御也变，
    /// 属未建模项，直接跳过比较）。
    target_level: i32,
    /// 双方 buff 快照指纹（buff_id:stacks 排序拼接）——不一致即 K 不恒定，跳过比较。
    state: String,
    /// 施放者该技能的 `damage_params`（百分数；100=1.0）。**语义未取证**——
    /// 本探针把它当「假设 H1：伤害 ∝ 参数百分数」来**检验**，不当作已知真值。
    damage_param: Option<i64>,
}

/// A/B 开关：`LOY_DAMAGE_PROBE_IGNORE_TARGET_ACTION=1` ⇒ 目标最近动作不进 K 指纹。
///
/// 用途 = **假设检验**：H1「damage = floor(K × damage_param/100 × level_coefficient)」。
/// 若 H1 成立，则目标动作变化应被 `damage_param` 吸收 ⇒ 放开指纹后仍能命中预测区间；
/// 若不成立，会出现成片 `damageDrift`（如实计数，不掩盖）。
fn ignore_target_action() -> bool {
    std::env::var("LOY_DAMAGE_PROBE_IGNORE_TARGET_ACTION")
        .map(|v| v == "1")
        .unwrap_or(false)
}

fn debug_enabled() -> bool {
    std::env::var("LOY_DAMAGE_PROBE_DEBUG").map(|v| v == "1").unwrap_or(false)
}

fn probe_session(dir: &Path, frames: &[ProbeFrame], skipped: usize) -> serde_json::Value {
    let _ = ignore_target_action();
    let mut levels: HashMap<u64, i32> = HashMap::new();
    let mut buff_fingerprint: HashMap<u64, String> = HashMap::new();
    let mut last_skill: HashMap<u64, u64> = HashMap::new();
    let mut weather: u64 = 0;
    // (cluster, skill_id) → damage_param（百分数）；仅取该宠自己的 pet_id 条目。
    let mut damage_params: HashMap<(u64, u64), i64> = HashMap::new();
    let mut groups: BTreeMap<(u64, u64, u64), Vec<DamageObs>> = BTreeMap::new();

    for frame in frames {
        if frame.msg_type == TURN_MSG_TYPE {
            let round = extract_round_creatures_including_unnamed(&frame.proto, Some(frame.msg_type));
            for c in round.my_on_field.iter().chain(round.enemy.iter()) {
                let Some(cluster) = c.cluster_id else { continue };
                if let Some(lv) = c.live_level {
                    levels.insert(cluster, i32::try_from(lv).unwrap_or(0));
                }
                for sk in &c.dynamic_skills {
                    // 只取 pet_id 匹配本簇（或未标注）的条目，取第一个正值。
                    if let Some(dp) = sk
                        .damage_params
                        .iter()
                        .find(|d| d.pet_id.is_none() || d.pet_id == Some(cluster))
                        .and_then(|d| d.damage_param)
                    {
                        if dp > 0 {
                            damage_params.insert((cluster, sk.skill_id), dp);
                        }
                    }
                }
            }
            let scan = extract_pet_buffs(&frame.proto, Some(frame.msg_type));
            if scan.applicable {
                for snap in &scan.pets {
                    let mut items: Vec<(u64, i64)> = snap
                        .entries
                        .iter()
                        .filter(|e| e.stacks != 0)
                        .filter(|e| !LEVEL_MECHANISM_BUFFS.contains(&e.buff_id))
                        .map(|e| (e.buff_id, e.stacks))
                        .collect();
                    items.sort_unstable();
                    let fp = items
                        .iter()
                        .map(|(id, st)| format!("{id}:{st}"))
                        .collect::<Vec<_>>()
                        .join(",");
                    buff_fingerprint.insert(snap.pet_id, fp);
                }
            }
            continue;
        }
        // 0x1324：伤害观测。同一帧同 (actor,skill,target) 的多段（连击）**聚合为一次**——
        // 分段伤害各自受取整影响，逐段比较会把取整误差当漂移。
        let events = extract_perform_events(&frame.proto, Some(frame.msg_type));
        // 先更新「动作/天气」状态（同帧内伤害在其后结算，取更新后的状态是对的）。
        for ev in &events {
            if ev.event_type == EVENT_TYPE_CAST {
                if let (Some(actor), Some(skill)) = (ev.actor_slot, ev.skill_id) {
                    last_skill.insert(actor, skill);
                }
            }
            if let Some(w) = &ev.weather {
                weather = w.weather_id;
            }
        }
        let mut hits: BTreeMap<(u64, u64, u64), i64> = BTreeMap::new();
        for ev in &events {
            if ev.event_type != EVENT_TYPE_DAMAGE {
                continue;
            }
            let (Some(actor), Some(skill)) = (ev.actor_slot, ev.skill_id) else {
                continue;
            };
            if skill < MIN_SKILL_ID {
                continue; // 印记/状态跳伤行，不是技能伤害（口径见 MIN_SKILL_ID）
            }
            for sync in &ev.sync {
                let (Some(target), Some(damage)) = (sync.target, sync.damage) else {
                    continue;
                };
                if damage == 0 || target == actor {
                    continue; // 自伤/自身印记行：不构成「打对手」的等级响应样本
                }
                *hits.entry((actor, skill, target)).or_insert(0) +=
                    i64::try_from(damage).unwrap_or(0);
            }
        }
        // 本帧聚合结果 → 一次技能实例观测（等级/状态取当前已知快照）。
        for ((actor, skill, target), total) in hits {
            let level = levels.get(&actor).copied().unwrap_or(i32::MIN);
            let target_level = levels.get(&target).copied().unwrap_or(i32::MIN);
            let act_fp = buff_fingerprint.get(&actor).cloned().unwrap_or_default();
            let tgt_fp = buff_fingerprint.get(&target).cloned().unwrap_or_default();
            // K 稳定性 = buff 指纹 + 天气 + 目标最近动作（防御/减伤属动作，不在 buff 账本里）。
            let tgt_action = last_skill.get(&target).copied().unwrap_or(0);
            groups.entry((actor, skill, target)).or_default().push(DamageObs {
                seq: frame.seq,
                actor,
                target,
                skill,
                damage: total,
                level,
                target_level,
                state: if ignore_target_action() {
                    // A/B 开关：目标动作不进指纹 ⇒ 样本量大增，靠 damage_param 吸收乘区差。
                    format!("{act_fp}|{tgt_fp}|w{weather}")
                } else {
                    format!("{act_fp}|{tgt_fp}|w{weather}|a{tgt_action}")
                },
                damage_param: damage_params.get(&(actor, skill)).copied(),
            });
        }
    }

    let mut stats = Stats::default();
    let mut examples: Vec<serde_json::Value> = Vec::new();
    let mut seen_skills: HashSet<u64> = HashSet::new();

    for ((actor, skill, target), obs) in &groups {
        seen_skills.insert(*skill);
        for pair in obs.windows(2) {
            let (a, b) = (&pair[0], &pair[1]);
            if a.level == i32::MIN || b.level == i32::MIN {
                stats.skipped_level_unknown += 1;
                continue;
            }
            if a.state != b.state || a.target_level != b.target_level {
                stats.skipped_state_changed += 1;
                if debug_enabled() && stats.skipped_state_changed <= 6 {
                    eprintln!(
                        "[debug] skip actor={actor} skill={skill} target={target} L{}→{} :: {:?} → {:?}",
                        a.level, b.level, a.state, b.state
                    );
                }
                continue;
            }
            if a.level == b.level {
                continue; // 等级没变：不构成等级响应判据
            }
            stats.comparisons += 1;
            // 假设 H1：`damage = floor(K × (damage_param/100) × level_coefficient)`。
            // 参数缺失 ⇒ 按 1.0（等价于旧模型），并在统计里区分（paramModel 计数）。
            let p1 = a.damage_param.map(|v| v as f64 / 100.0).unwrap_or(1.0);
            let p2 = b.damage_param.map(|v| v as f64 / 100.0).unwrap_or(1.0);
            if p1 <= 0.0 || p2 <= 0.0 {
                continue;
            }
            if a.damage_param.is_some() && b.damage_param.is_some() {
                stats.param_model_comparisons += 1;
            }
            let c1 = level_coefficient(a.level) * p1;
            let c2 = level_coefficient(b.level) * p2;
            if c1 <= 0.0 {
                continue;
            }
            // K 区间（由第一次观测反推）：[d1/c1, (d1+1)/c1)
            let kmin = a.damage as f64 / c1;
            let kmax = (a.damage as f64 + 1.0) / c1;
            let lo = (kmin * c2).floor() as i64;
            let hi = (kmax * c2).floor() as i64;
            let observed = b.damage;
            if observed >= lo && observed <= hi {
                stats.matched += 1;
            } else if (observed - a.damage).abs() <= 1 && (lo - observed).abs() > 1 {
                // 伤害几乎没变，但按等级应有明显变化 ⇒ 等级没进伤害公式。
                stats.level_not_applied += 1;
                if examples.len() < 16 {
                    examples.push(serde_json::json!({
                        "class": "level_not_applied",
                        "actor": actor, "skill": skill, "target": target,
                        "seqPrev": a.seq, "seqNow": b.seq,
                        "levelPrev": a.level, "levelNow": b.level,
                        "damagePrev": a.damage, "damageNow": observed,
                        "predicted": [lo, hi],
                    }));
                }
            } else {
                stats.damage_drift += 1;
                if examples.len() < 16 {
                    examples.push(serde_json::json!({
                        "class": "damage_drift",
                        "actor": actor, "skill": skill, "target": target,
                        "seqPrev": a.seq, "seqNow": b.seq,
                        "levelPrev": a.level, "levelNow": b.level,
                        "damagePrev": a.damage, "damageNow": observed,
                        "predicted": [lo, hi],
                        "note": "另有因子变化（暴击/天气/特性等未建模项），不直接判引擎错",
                    }));
                }
            }
        }
    }

    serde_json::json!({
        "session": dir.display().to_string(),
        "groups": groups.len(),
        "skills": seen_skills.len(),
        "summary": {
            "comparisons": stats.comparisons,
            "match": stats.matched,
            "levelNotApplied": stats.level_not_applied,
            "damageDrift": stats.damage_drift,
            "skippedStateChanged": stats.skipped_state_changed,
            "skippedLevelUnknown": stats.skipped_level_unknown,
            "skippedFrames": skipped,
            "paramModelComparisons": stats.param_model_comparisons,
        },
        "examples": examples,
    })
}

#[derive(Default)]
struct Stats {
    comparisons: u64,
    matched: u64,
    level_not_applied: u64,
    damage_drift: u64,
    skipped_state_changed: u64,
    skipped_level_unknown: u64,
    param_model_comparisons: u64,
}
