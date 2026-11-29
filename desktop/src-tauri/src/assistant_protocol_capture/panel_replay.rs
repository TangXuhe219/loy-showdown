//! ADR-345 · 面板真值回放器：`battle_ledger/v1` → 同一语义分发 → 逐帧 tick 流 + 事实表。
//!
//! ## 为什么存在（2026-11-14）
//!
//! 局11/局12 的面板缺陷（敌我串侧 / 名单串档 / 号位错序 / 乱码名）全部出在
//! **消费链**（Rust 缓存 → TS `protocolTruthFeed` → 面板），而既有验证只有解析层对拍
//! （`replay_tests.rs`）与合成输入单测——30 天 `fix : verify = 501 : 30`（1.3%），
//! 每个包都要靠用户开一局真实对局暴露下一条断链。
//!
//! 本模块把**本机全部真实对局账本**（app_data/battle_ledger，解密后的 proto 区 +
//! 解析事件）离线重放进与 live **同一条**语义分发（`ProtocolPipeline::replay_proto_frame`
//! → `dispatch_decoded`），每 3s（live 轮询节拍）一个 tick，落盘：
//!
//! - `ticks/<ledger_id>.jsonl`：首行 = 局事实表（`facts`，来自账本**记录事件**——独立于
//!   回放态，断言的地面真值）；其后每 tick = Feed 载荷序列 + TS 轮询命令的**真实答案**
//!   （直接调用同一批 `#[tauri::command]` 函数，不走网络/不走壳）。
//! - `report.json` + 摘要表：逐局指标（帧数/名单/回合/施放/阵亡）与不变量违例计数。
//!
//! TS 侧断言器（`tests/panelTruthReplay.test.ts`）吃 tick 流：mock `invoke` 按序供答案 →
//! `applyProtocolFeed` 重放载荷 → `pollProtocolTruthNow()` 驱动真轮询 → 用导出的只读
//! getter 对照 `facts` 断言。**两层都不造第二份实现**（L1-016）。
//!
//! ## 边界（显式登记）
//!
//! - 不回放视觉链（账本 `vision:false`）；不回放引擎（wasm 在 TS 侧，不在此层）。
//! - 跨局进程级缓存**刻意保留**（roster/技能池缓存跨局不请空正是实机缺陷形态，
//!   live 同样保留）——回放按局序连续跑，才能复现「敌方死亡挂旧局」类污染。
//! - 0x3bc raw 的令牌 leaf 在落账时已遮蔽（F-105）；回放读到的就是遮蔽后的字节，
//!   令牌类字段不出现在 tick 流（隐私红线 R-3 不因回放破例）。
//!
//! ## 用法
//!
//! ```text
//! cargo test -p loy-showdown-desktop --lib panel_replay -- --ignored --nocapture
//!   # 环境变量：LOY_PANEL_REPLAY_ROOT（缺省 %APPDATA%/com.loyshowdown.desktop/battle_ledger）
//!   #          LOY_PANEL_REPLAY_OUT  （缺省 <repo>/_tmp_panel_replay）
//!   #          LOY_PANEL_REPLAY_STRICT=1 → 摘要有不变量违例即 fail
//! ```

use std::collections::BTreeMap;
use std::fs;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::task::{Context, Poll, RawWaker, RawWakerVTable, Waker};

use serde_json::{json, Map, Value};

use super::pipeline::ProtocolPipeline;
use super::ProtocolFeedPayload;
use protocol_wire::direction::Direction;

/// tick 粒度 = live TS 轮询节拍（3s；protocolTruthFeed `setInterval(poll, 3000)`）。
const TICK_US: u64 = 3_000_000;

// ── 微型 block-on（这些命令体内无 .await，首个 poll 必完成；不引运行时依赖） ──

static NOOP_WAKER_VTABLE: RawWakerVTable = RawWakerVTable::new(
    |_| RawWaker::new(std::ptr::null(), &NOOP_WAKER_VTABLE),
    |_| {},
    |_| {},
    |_| {},
);

fn block_on_simple<F: Future>(fut: F) -> F::Output {
    let waker = unsafe { Waker::from_raw(RawWaker::new(std::ptr::null(), &NOOP_WAKER_VTABLE)) };
    let mut cx = Context::from_waker(&waker);
    let mut fut = Box::pin(fut);
    loop {
        match fut.as_mut().poll(&mut cx) {
            Poll::Ready(v) => return v,
            Poll::Pending => std::thread::yield_now(),
        }
    }
}

// ── 账本读取 ──────────────────────────────────────────────────────────────

struct RawFrameRec {
    seq: u64,
    t_wall_us: u64,
    mt: u16,
    direction: Direction,
    rel_path: String,
    byte_len: u64,
}

struct EventRec {
    #[allow(dead_code)]
    seq: u64,
    kind: String,
    payload: Value,
}

struct LedgerGame {
    ledger_id: String,
    dir: PathBuf,
    frames: Vec<RawFrameRec>,
    events: Vec<EventRec>,
    /// settle 记录的 rounds（None = 本局无 settle）。
    settle_rounds: Option<u64>,
}

fn direction_of(code: &str) -> Direction {
    match code {
        "c2s" => Direction::C2s,
        "s2c" => Direction::S2c,
        _ => Direction::Unknown,
    }
}

/// 读一个账本目录（`<ledger_id>.ndjson` + `raw/`）。
fn load_ledger(dir: &Path) -> Result<LedgerGame, String> {
    let ndjson = fs::read_dir(dir)
        .map_err(|e| format!("读目录失败 {}: {e}", dir.display()))?
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .find(|p| p.extension().is_some_and(|x| x == "ndjson"))
        .ok_or_else(|| format!("无 .ndjson：{}", dir.display()))?;
    let ledger_id = ndjson
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .to_string();
    let text = fs::read_to_string(&ndjson).map_err(|e| format!("读账本失败: {e}"))?;
    let mut frames = Vec::new();
    let mut events = Vec::new();
    let mut settle_rounds = None;
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(line) else {
            return Err(format!("账本行解析失败 {ledger_id}: 前 80 字节 {}", &line[..line.len().min(80)]));
        };
        let seq = v.get("seq").and_then(|x| x.as_u64()).unwrap_or(0);
        let kind = v.get("kind").and_then(|x| x.as_str()).unwrap_or("").to_string();
        let t_wall_us = v.get("t_wall_us").and_then(|x| x.as_u64()).unwrap_or(0);
        match kind.as_str() {
            "raw" => {
                // raw 记录：msg_type 为数字、direction 为字符串、path 相对本目录。
                let Some(mt) = v.get("msg_type").and_then(|x| x.as_u64()).and_then(|x| u16::try_from(x).ok()) else {
                    continue;
                };
                let dir_code = v.get("direction").and_then(|x| x.as_str()).unwrap_or("");
                let rel_path = v.get("path").and_then(|x| x.as_str()).unwrap_or("").to_string();
                if rel_path.is_empty() {
                    continue;
                }
                let byte_len = v.get("byte_len").and_then(|x| x.as_u64()).unwrap_or(0);
                frames.push(RawFrameRec {
                    seq,
                    t_wall_us,
                    mt,
                    direction: direction_of(dir_code),
                    rel_path,
                    byte_len,
                });
            }
            "event" => {
                let event_kind = v
                    .get("event_kind")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_string();
                let payload = v.get("payload").cloned().unwrap_or(Value::Null);
                events.push(EventRec { seq, kind: event_kind, payload });
            }
            "settle" => {
                settle_rounds = v.get("rounds").and_then(|x| x.as_u64());
            }
            _ => {}
        }
    }
    frames.sort_by_key(|f| f.seq);
    Ok(LedgerGame { ledger_id, dir: dir.to_path_buf(), frames, events, settle_rounds })
}

// ── 事实表（断言的地面真值；来源 = 账本记录事件，独立于回放态） ─────────────

/// 账本事件 payload 里的数组字段常以 **JSON 字符串** 形态存储（如 perform.events、
/// faint.deaths、enter_lineup.lineup_json、battle_roster.roster）——统一按
/// 「数组直取 / 字符串再解析」两态展开，解析失败返回空（不猜，L1-019）。
fn array_field(payload: &Value, key: &str) -> Vec<Value> {
    let v = match payload.get(key) {
        Some(v) => v,
        None => return Vec::new(),
    };
    if let Some(arr) = v.as_array() {
        return arr.clone();
    }
    if let Some(s) = v.as_str() {
        if let Ok(parsed) = serde_json::from_str::<Value>(s) {
            if let Some(arr) = parsed.as_array() {
                return arr.clone();
            }
        }
    }
    Vec::new()
}

/// 同 [`array_field`]，但对象字段（enter_lineup.lineup_json 可能是对象或字符串）。
fn object_field(payload: &Value, key: &str) -> Value {
    let Some(v) = payload.get(key) else { return Value::Null };
    if v.is_object() {
        return v.clone();
    }
    if let Some(s) = v.as_str() {
        if let Ok(parsed) = serde_json::from_str::<Value>(s) {
            if parsed.is_object() {
                return parsed;
            }
        }
    }
    Value::Null
}

fn facts_from_events(game: &LedgerGame) -> Value {
    let mut enter_lineup = Value::Null;
    let mut rosters: Vec<Value> = Vec::new();
    let mut turns: Vec<Value> = Vec::new();
    let mut perform_events: Vec<Value> = Vec::new();
    let mut faints: Vec<Value> = Vec::new();
    let mut actions: Vec<Value> = Vec::new();
    for ev in &game.events {
        match ev.kind.as_str() {
            "enter_lineup" => {
                let lu = object_field(&ev.payload, "lineup_json");
                if lu.is_object() {
                    enter_lineup = lu;
                }
            }
            "battle_roster" => {
                for row in array_field(&ev.payload, "roster") {
                    rosters.push(row);
                }
            }
            "turn_observation" => turns.push(ev.payload.clone()),
            "perform" => perform_events.extend(array_field(&ev.payload, "events")),
            "faint" => faints.extend(array_field(&ev.payload, "deaths")),
            "battle_action" => actions.push(ev.payload.get("action").cloned().unwrap_or(Value::Null)),
            _ => {}
        }
    }
    // 记录回合序列（A 类不变量素材：局内回退 = 会话重开，后续归属全错）。
    let turn_seq: Vec<u64> = turns
        .iter()
        .filter_map(|t| t.get("turn").and_then(|x| x.as_u64()))
        .collect();
    let turn_regressions = turn_seq
        .windows(2)
        .filter(|w| w[1] < w[0])
        .count();
    json!({
        "enterLineup": enter_lineup,
        "rosters": rosters,
        "turns": turns,
        "turnRegressions": turn_regressions,
        "castEvents": perform_events,
        "deaths": faints,
        "battleActions": actions,
    })
}

fn cast_death_counts(facts: &Value) -> (u64, u64) {
    let casts = facts
        .get("castEvents")
        .and_then(|x| x.as_array())
        .map(|a| {
            a.iter()
                .filter(|e| e.get("et").and_then(|x| x.as_u64()) == Some(1))
                .count() as u64
        })
        .unwrap_or(0);
    let deaths = facts
        .get("deaths")
        .and_then(|x| x.as_array())
        .map(|a| a.len() as u64)
        .unwrap_or(0);
    (casts, deaths)
}

// ── 命令答案快照（TS 轮询消费面；直接调命令函数本体，不走壳） ───────────────

fn snapshot_answers() -> Map<String, Value> {
    let mut answers = Map::new();
    macro_rules! snap {
        ($name:literal, $call:expr) => {{
            let v: Result<String, String> = block_on_simple($call);
            answers.insert(
                $name.into(),
                match v {
                    Ok(s) => json!({ "ok": s }),
                    Err(e) => json!({ "err": e }),
                },
            );
        }};
    }
    snap!("assistant_protocol_roster", super::assistant_protocol_roster());
    snap!("assistant_protocol_battle_creatures", super::assistant_protocol_battle_creatures());
    snap!("assistant_protocol_skills", super::assistant_protocol_skills());
    snap!("assistant_protocol_battle_action", super::assistant_protocol_battle_action());
    // 批 1（ADR-353）：决策指令环 drain——回放侧即 live 消费面（drain 破坏性读，
    // 每 tick 快照一次 = TS 每 poll 取走一次，语义一致）。
    snap!(
        "assistant_protocol_decision_commands_drain",
        super::assistant_protocol_decision_commands_drain()
    );
    snap!(
        "assistant_protocol_battle_init_slots",
        super::assistant_protocol_battle_init_slots()
    );
    snap!("assistant_protocol_buffs", super::assistant_protocol_buffs());
    snap!("assistant_protocol_perform_events", super::assistant_protocol_perform_events());
    snap!(
        "assistant_protocol_perform_events_drain",
        super::assistant_protocol_perform_events_drain()
    );
    // ★ ADR-423 D1/D2：伤害账 + 能力矩阵（回放面与 live 同源快照——DMG-DIRECT / CAP-MATRIX
    // 机判键的数据入口；回放时能力矩阵的 elapsed 由账本帧钟推得，见 replay 侧刷新）。
    snap!("assistant_protocol_damage_ledger", super::assistant_protocol_damage_ledger());
    snap!("assistant_protocol_capability", super::assistant_protocol_capability());
    snap!("assistant_protocol_turn_hint", super::assistant_protocol_turn_hint());
    snap!("assistant_protocol_magic_usage", super::assistant_protocol_magic_usage());
    snap!("assistant_protocol_resonance", super::assistant_protocol_resonance());
    snap!("assistant_protocol_resonance_ops", super::assistant_protocol_resonance_ops());
    snap!("assistant_protocol_seed", super::assistant_protocol_seed());
    answers
}

// ── 回放一局 ──────────────────────────────────────────────────────────────

fn payload_to_value(p: &ProtocolFeedPayload) -> Value {
    serde_json::to_value(p).unwrap_or(Value::Null)
}

/// 回放一局并落盘 tick 流；返回该局摘要。
fn replay_one(pipeline: &mut ProtocolPipeline, game: &LedgerGame, ticks_dir: &Path) -> Result<Value, String> {
    pipeline.replay_reset();
    let facts = facts_from_events(game);
    let (cast_count, death_count) = cast_death_counts(&facts);
    let ticks_path = ticks_dir.join(format!("{}.jsonl", game.ledger_id));
    let mut out = String::with_capacity(64 * 1024);
    out.push_str(
        &json!({
            "type": "game",
            "ledgerId": game.ledger_id,
            "settleRounds": game.settle_rounds,
            "frameCount": game.frames.len(),
            "facts": facts,
        })
        .to_string(),
    );
    out.push('\n');

    let mut payload_kinds: BTreeMap<String, u64> = BTreeMap::new();
    let mut tick_count = 0u64;
    let mut decoded_frames = 0u64;
    // 3s 分桶（对齐首帧时刻）；每桶末快照一次命令答案（= TS 一次 poll 看到的世界）。
    let mut bucket_start: Option<u64> = None;
    let mut bucket_payloads: Vec<Value> = Vec::new();
    let mut bucket_frames: Vec<Value> = Vec::new();

    fn flush_tick(
        out: &mut String,
        t_end: u64,
        bucket_frames: &mut Vec<Value>,
        bucket_payloads: &mut Vec<Value>,
        tick_count: &mut u64,
    ) {
        if bucket_frames.is_empty() {
            return;
        }
        let answers = snapshot_answers();
        out.push_str(
            &json!({
                "type": "tick",
                "tWallUs": t_end,
                "frames": std::mem::take(bucket_frames),
                "payloads": std::mem::take(bucket_payloads),
                "answers": answers,
            })
            .to_string(),
        );
        out.push('\n');
        *tick_count += 1;
    }

    for f in &game.frames {
        if bucket_start.is_none() {
            bucket_start = Some(f.t_wall_us);
        }
        let t0 = bucket_start.unwrap();
        if f.t_wall_us.saturating_sub(t0) >= TICK_US {
            flush_tick(&mut out, f.t_wall_us, &mut bucket_frames, &mut bucket_payloads, &mut tick_count);
            bucket_start = Some(f.t_wall_us);
        }
        let bytes = match fs::read(game.dir.join(&f.rel_path)) {
            Ok(b) => b,
            Err(e) => {
                return Err(format!(
                    "raw 读取失败 {}/{}, seq={}: {e}",
                    game.ledger_id, f.rel_path, f.seq
                ))
            }
        };
        let payloads = pipeline.replay_proto_frame(f.mt, f.direction, Some(f.t_wall_us), &bytes);
        decoded_frames += 1;
        for p in &payloads {
            let kind = serde_json::to_value(p)
                .ok()
                .and_then(|v| v.get("kind").and_then(|k| k.as_str()).map(|s| s.to_string()))
                .unwrap_or_default();
            *payload_kinds.entry(kind).or_default() += 1;
            bucket_payloads.push(payload_to_value(p));
        }
        bucket_frames.push(json!({ "seq": f.seq, "mt": format!("0x{:04x}", f.mt), "len": f.byte_len }));
    }
    flush_tick(
        &mut out,
        bucket_start.map(|t| t + TICK_US).unwrap_or(0),
        &mut bucket_frames,
        &mut bucket_payloads,
        &mut tick_count,
    );

    fs::write(&ticks_path, out).map_err(|e| format!("tick 落盘失败 {}: {e}", ticks_path.display()))?;

    let enter_seen = facts
        .get("enterLineup")
        .map(|v| v.is_object() && v.get("applicable") == Some(&json!(true)))
        .unwrap_or(false);
    let roster_seen = facts
        .get("rosters")
        .and_then(|x| x.as_array())
        .map(|a| !a.is_empty())
        .unwrap_or(false);
    let turn_max = facts
        .get("turns")
        .and_then(|x| x.as_array())
        .and_then(|a| a.iter().filter_map(|t| t.get("turn").and_then(|x| x.as_u64())).max())
        .unwrap_or(0);
    let turn_regressions = facts
        .get("turnRegressions")
        .and_then(|x| x.as_u64())
        .unwrap_or(0);
    Ok(json!({
        "ledgerId": game.ledger_id,
        "frames": decoded_frames,
        "ticks": tick_count,
        "payloadKinds": payload_kinds,
        "enterSeen": enter_seen,
        "rosterSeen": roster_seen,
        "turnMax": turn_max,
        "turnRegressions": turn_regressions,
        "casts": cast_count,
        "deaths": death_count,
        "settleRounds": game.settle_rounds,
    }))
}

// ── 全量入口 ──────────────────────────────────────────────────────────────

fn default_root() -> PathBuf {
    if let Ok(p) = std::env::var("LOY_PANEL_REPLAY_ROOT") {
        return PathBuf::from(p);
    }
    let appdata = std::env::var("APPDATA").unwrap_or_default();
    Path::new(&appdata).join("com.loyshowdown.desktop").join("battle_ledger")
}

fn default_out() -> PathBuf {
    if let Ok(p) = std::env::var("LOY_PANEL_REPLAY_OUT") {
        return PathBuf::from(p);
    }
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../_tmp_panel_replay")
}

/// 回放 `root` 下全部账本（按 ledger_id 时间序连续跑——跨局缓存保留 = live 语义），
/// tick 流落 `out/ticks/`，摘要落 `out/report.json`。返回总摘要。
pub fn run_all(root: &Path, out: &Path) -> Result<Value, String> {
    let mut game_dirs: Vec<PathBuf> = fs::read_dir(root)
        .map_err(|e| format!("账本根不可读 {}: {e}", root.display()))?
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| p.is_dir())
        .collect();
    game_dirs.sort();
    // 诊断用：LOY_PANEL_REPLAY_ONLY=<ledger_id 子串> 只回放命中局（不动其余 tick 文件）。
    if let Ok(only) = std::env::var("LOY_PANEL_REPLAY_ONLY") {
        if !only.trim().is_empty() {
            let before = game_dirs.len();
            game_dirs.retain(|p| p.to_string_lossy().contains(only.trim()));
            eprintln!(
                "[panel-replay] 只回放命中「{}」的局：{} / {}",
                only.trim(),
                game_dirs.len(),
                before
            );
        }
    }
    let ticks_dir = out.join("ticks");
    fs::create_dir_all(&ticks_dir).map_err(|e| format!("建输出目录失败: {e}"))?;

    let mut pipeline = ProtocolPipeline::new();
    let mut games = Vec::new();
    let mut failures = Vec::new();
    for dir in &game_dirs {
        match load_ledger(dir).and_then(|g| replay_one(&mut pipeline, &g, &ticks_dir)) {
            Ok(summary) => games.push(summary),
            Err(e) => failures.push(json!({ "dir": dir.display().to_string(), "error": e })),
        }
    }

    let total_frames: u64 = games.iter().filter_map(|g| g.get("frames").and_then(|x| x.as_u64())).sum();
    let games_with_enter = games.iter().filter(|g| g.get("enterSeen") == Some(&json!(true))).count();
    let games_with_roster = games.iter().filter(|g| g.get("rosterSeen") == Some(&json!(true))).count();
    let turn_regression_games =
        games.iter().filter(|g| g.get("turnRegressions").and_then(|x| x.as_u64()).unwrap_or(0) > 0).count();
    let summary = json!({
        "schema": "panel_replay_report/v1",
        "root": root.display().to_string(),
        "out": out.display().to_string(),
        "games": games.len(),
        "gamesFailed": failures.len(),
        "totalFrames": total_frames,
        "gamesWithEnterLineup": games_with_enter,
        "gamesWithRoster": games_with_roster,
        "turnRegressionGames": turn_regression_games,
        "perGame": games,
        "failures": failures,
    });
    fs::write(out.join("report.json"), serde_json::to_string_pretty(&summary).unwrap_or_default())
        .map_err(|e| format!("report 落盘失败: {e}"))?;
    Ok(summary)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn panel_replay_smoke_empty_root() {
        let tmp = std::env::temp_dir().join(format!("loy_panel_replay_smoke_{}", std::process::id()));
        fs::create_dir_all(&tmp).unwrap();
        let summary = run_all(&tmp, &tmp.join("out")).expect("空目录必须可回放（0 局）");
        assert_eq!(summary["games"].as_u64(), Some(0), "空目录 = 0 局，不报错");
        fs::remove_dir_all(&tmp).ok();
    }

    /// 全量账本回放（本机数据，CI 不可复现 ⇒ #[ignore]）：
    /// `cargo test -p loy-showdown-desktop --lib panel_replay_full_corpus -- --ignored --nocapture`
    #[test]
    #[ignore = "需要本机 battle_ledger 数据；LOY_PANEL_REPLAY_STRICT=1 时违例即 fail"]
    fn panel_replay_full_corpus() {
        let summary = run_all(&default_root(), &default_out()).expect("全量回放");
        println!(
            "[panel-replay] 局数={} 失败={} 帧数={} 有0x1316={} 有0x132c={} 回合回退局={}",
            summary["games"], summary["gamesFailed"], summary["totalFrames"],
            summary["gamesWithEnterLineup"], summary["gamesWithRoster"], summary["turnRegressionGames"],
        );
        for g in summary["perGame"].as_array().unwrap_or(&vec![]) {
            println!(
                "  {} 帧={} tick={} 0x1316={} 0x132c={} turnMax={} 施放={} 阵亡={} settle={:?}",
                g["ledgerId"].as_str().unwrap_or("?"),
                g["frames"], g["ticks"],
                if g["enterSeen"] == json!(true) { "✓" } else { "-" },
                if g["rosterSeen"] == json!(true) { "✓" } else { "-" },
                g["turnMax"], g["casts"], g["deaths"],
                g["settleRounds"],
            );
        }
        if std::env::var("LOY_PANEL_REPLAY_STRICT").ok().as_deref() == Some("1") {
            let regressions =
                summary["turnRegressionGames"].as_u64().unwrap_or(0);
            assert_eq!(regressions, 0, "局内回合回退（A 类不变量）存在 ⇒ 回放数据/解析异常");
        }
    }
}
