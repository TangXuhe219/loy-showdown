//! `battle_truth_state` —— ADR-260 P1：`BattleTruth` reducer 的宿主接入层。
//!
//! 职责单一（L1-002）：持有全局 `BattleTruth`（`core/protocol-wire` 纯状态机的唯一实例），
//! 提供 pipeline 帧事件的**喂入口**与 TS 消费端的**只读快照命令**。真相归约全部在
//! `protocol-wire::battle_truth`（可脱离平台单测）；本文件不含任何仲裁逻辑。
//!
//! 视觉证据（P3/L1-020）：TS 唯一匹配后经命令上报——视觉链只写 `visionConflicts`，
//! 不直写显示态、不参与任何字段仲裁（ADR-452 S1）。

use std::sync::{Mutex, OnceLock};

use protocol_wire::battle_truth::{BattleTruth, CreatureSnap, DeathEvidence, PoolSnap, Side};
use tauri::{AppHandle, Emitter};

use crate::assistant_protocol_capture::BattleCreatureEntry;

static BATTLE_TRUTH: OnceLock<Mutex<BattleTruth>> = OnceLock::new();
/// ADR-452 S2-b：Tauri 事件句柄（setup 时注入；测试/无壳环境缺席 ⇒ 只轮询兜底）。
static APP_HANDLE: OnceLock<AppHandle> = OnceLock::new();

fn truth() -> &'static Mutex<BattleTruth> {
    BATTLE_TRUTH.get_or_init(|| Mutex::new(BattleTruth::new()))
}

/// ADR-452 S2-b：由 Tauri setup 注入 AppHandle（只 set 一次）。
pub fn set_app_handle(app: AppHandle) {
    let _ = APP_HANDLE.set(app);
}

/// 真相变更 → 发轻量通知（不含快照体；TS 收到后拉 `assistant_battle_truth_snapshot`）。
fn emit_truth_changed() {
    let Some(app) = APP_HANDLE.get() else {
        return;
    };
    let meta = truth()
        .lock()
        .ok()
        .map(|bt| (bt.epoch(), bt.version(), bt.current_turn()));
    if let Some((epoch, version, turn)) = meta {
        let _ = app.emit(
            "loy:protocol:truth-updated",
            serde_json::json!({ "epoch": epoch, "version": version, "turn": turn }),
        );
    }
}

/// 0x3bc 新对局：epoch 推进 + 双侧名单硬复位。
pub fn truth_new_battle(epoch: u64, my: &[String], enemy: &[String]) {
    if let Ok(mut bt) = truth().lock() {
        bt.new_battle(epoch, my, enemy);
    }
    // ADR-333 P2b：新对局 ⇒ 上一局的事实行作废（否则会把两局拼成一条回放）。
    replay_reset();
    emit_truth_changed();
}

/// ADR-444 D4.1：账本富化用的 truth 快照（短锁克隆；调用方只在序列化时用）。
pub fn truth_clone() -> Option<protocol_wire::battle_truth::BattleTruth> {
    truth().lock().ok().map(|bt| bt.clone())
}

/// ADR-444 D1.2：簇 id → 名单槽提示（1..6 / 401..406 ⇒ 0..5；7..9/407..409 供给/随机 ⇒ None）。
fn slot_hint_from_cluster(cid: u64) -> Option<u8> {
    match cid {
        1..=6 => Some((cid - 1) as u8),
        401..=406 => Some((cid - 401) as u8),
        _ => None,
    }
}

/// ADR-453 D10：active 变化留痕（old/new/source）。只读日志，不参与仲裁。
fn log_active_delta(
    tag: &str,
    side: Side,
    before: Option<(String, u64)>,
    after: Option<(String, u64)>,
) {
    if before == after {
        return;
    }
    fn fmt(v: &Option<(String, u64)>) -> String {
        match v {
            Some((name, cluster)) => format!("{name}@{cluster}"),
            None => "-".to_string(),
        }
    }
    log::info!(
        "[truth·出战] tag={tag} side={side:?} old={} new={}",
        fmt(&before),
        fmt(&after)
    );
}

/// ADR-454 P0：`0x1316` 逐槽事实 → `BattleTruth` 6 槽锚定（`petId` 段内偏移 = 槽序）。
///
/// 侧别只来自帧侧块（`slots.my` / `slots.enemy`）；**不合成 cluster**（等 0x131a/0x132c
/// 按 `entity` join 回填）。`slot_index == 6`（越界哨兵）由 Core 拒绝并留痕。
pub fn truth_on_init_slots(slots: &protocol_wire::battle_init_slots::BattleInitSlots) {
    if !slots.applicable {
        return;
    }
    let conv = |s: &protocol_wire::battle_init_slots::InitSlot| protocol_wire::battle_truth::SlotSnap {
        slot: s.slot_index,
        pet_id: s.pet_id,
        entity: s.entity,
        name: s.name.clone(),
        conf_id: s.conf_id,
        base_conf_id: s.base_conf_id,
    };
    let my: Vec<_> = slots.my.iter().map(conv).collect();
    let enemy: Vec<_> = slots.enemy.iter().map(conv).collect();
    if my.is_empty() && enemy.is_empty() {
        return;
    }
    if let Ok(mut bt) = truth().lock() {
        bt.on_init_slots(&my, &enemy);
    }
    emit_truth_changed();
}

/// ADR-454 D3：宿主侧交叉审计留痕（`0x3bc` 槽序 vs `0x1316` 槽序的 `form_conf` 比对）。
pub fn truth_note_conflict(msg: String) {
    if let Ok(mut bt) = truth().lock() {
        bt.note_conflict(msg);
    }
    emit_truth_changed();
}

/// 0x1316 阵容快照 → creature 证据（双侧实体分块 = side join 主源）。
pub fn truth_on_creatures(my: &[BattleCreatureEntry], enemy: &[BattleCreatureEntry], t_wall_usec: Option<u64>) {    let at = t_wall_usec.unwrap_or(0);
    let conv = |c: &BattleCreatureEntry| -> CreatureSnap {
        let cluster_hint = c.cluster_id.unwrap_or(0);
        CreatureSnap {
            species: c.pet_name.clone().unwrap_or_default(),
            name: c.name.clone(),
            entity: c.entity_id,
            cluster_hint,
            slot_hint: c.cluster_id.and_then(slot_hint_from_cluster),
            on_field: c.on_field,
            enter_index: c.enter_index,
            carried: c.carried_skill_ids.clone(),
            dynamic: c.dynamic_skills.iter().map(|s| s.skill_id).collect(),
            hp: hp_of(c, false),
            hp_max: hp_of(c, true),
            at,
        }
    };
    if let Ok(mut bt) = truth().lock() {
        let before_my = bt.active_brief(Side::My);
        let before_enemy = bt.active_brief(Side::Enemy);
        bt.on_creatures(&my.iter().map(conv).collect::<Vec<_>>(), &enemy.iter().map(conv).collect::<Vec<_>>());
        log_active_delta("on_creatures", Side::My, before_my, bt.active_brief(Side::My));
        log_active_delta("on_creatures", Side::Enemy, before_enemy, bt.active_brief(Side::Enemy));
    }
    emit_truth_changed();
}

/// 0x131a 回合观测 → 出战 creature（on_field 证据 + HP + f12/动态栏面）。
pub fn truth_on_round(
    my_on_field: &[BattleCreatureEntry],
    enemy: &[BattleCreatureEntry],
    t_wall_usec: Option<u64>,
) {
    let at = t_wall_usec.unwrap_or(0);
    // ADR-453 D3：0x131a creature 的 state.f1 已带双侧真实 cluster_id（双方同一解析函数）；
    // 直接使用，缺失才 0（不猜、不合成）。
    let conv = |c: &BattleCreatureEntry, cluster_hint: u64| -> CreatureSnap {
        CreatureSnap {
            species: c.pet_name.clone().unwrap_or_default(),
            name: c.name.clone(),
            entity: c.entity_id,
            cluster_hint,
            slot_hint: slot_hint_from_cluster(cluster_hint),
            on_field: c.on_field,
            enter_index: c.enter_index,
            carried: c.carried_skill_ids.clone(),
            dynamic: c.dynamic_skills.iter().map(|s| s.skill_id).collect(),
            hp: hp_of(c, false),
            hp_max: hp_of(c, true),
            at,
        }
    };
    if let Ok(mut bt) = truth().lock() {
        let before_my = bt.active_brief(Side::My);
        let before_enemy = bt.active_brief(Side::Enemy);
        bt.on_round_creatures(
            &my_on_field
                .iter()
                .map(|c| conv(c, c.cluster_id.unwrap_or(0)))
                .collect::<Vec<_>>(),
            &enemy
                .iter()
                .map(|c| conv(c, c.cluster_id.unwrap_or(0)))
                .collect::<Vec<_>>(),
            at,
        );
        log_active_delta("on_round", Side::My, before_my, bt.active_brief(Side::My));
        log_active_delta("on_round", Side::Enemy, before_enemy, bt.active_brief(Side::Enemy));
    }
    emit_truth_changed();
}

/// ADR-454 D9：账本 `battle_roster.rows` 的侧别化行（含 `side/slot/sideSource`）。
pub fn truth_roster_rows_json() -> String {
    truth()
        .lock()
        .ok()
        .map(|bt| bt.roster_rows_json())
        .unwrap_or_else(|| "[]".to_string())
}

/// ADR-454 D5：身份判定结果 + 证据来源（快照 `sideAudit` 透出）。
pub fn truth_set_identity(my_player_id: Option<u64>, side_source: Option<&'static str>) {
    if let Ok(mut bt) = truth().lock() {
        bt.set_identity(my_player_id, side_source);
    }
    emit_truth_changed();
}

/// `battle_attr`：[1]=最大HP、[25]=当前HP（ADR-256 实测钉死口径）。
fn hp_of(c: &BattleCreatureEntry, max: bool) -> i64 {
    let idx = if max { 1 } else { 25 };
    c.battle_attr.get(idx).copied().unwrap_or(0)
}

/// 0x131a 技能池（f25 携带面）。
pub fn truth_on_skill_pools(pools: &[protocol_wire::PetSkillPool]) {
    let snaps: Vec<PoolSnap> = pools
        .iter()
        .map(|p| PoolSnap {
            cluster: p.cluster_id,
            player_id: p.player_id,
            skill_ids: p.skill_ids.clone(),
            equipped: p.equipped_ids.clone(),
        })
        .collect();
    if let Ok(mut bt) = truth().lock() {
        bt.on_skill_pools(&snaps);
    }
    emit_truth_changed();
}

/// 0x132c 名单行 → roster 覆盖（cluster/entity 锚 + conf→物种名）。
///
/// ADR-453 D2：`playerId` 是我方判定的权威侧别源；已知则直接带侧写入，
/// 不再等 0x131a 逐只在场才补侧（观战/晚到 roster 也能一次归位）。
pub fn truth_on_roster(
    rows: &[protocol_wire::battle_roster::RosterPet],
    my_player_id: Option<u64>,
) {
    let my_pid = my_player_id.filter(|p| *p != 0);
    if let Ok(mut bt) = truth().lock() {
        // 只在 roster 给出新的正 pid 时补写；不覆盖 identity 判定写入的 sideSource。
        if my_pid.is_some() && bt.my_player_id() != my_pid {
            bt.set_my_player_id(my_pid);
        }
        for r in rows {
            let name = protocol_wire::pet_conf_name(r.conf_id)
                .map(|(p, _, _)| p)
                .unwrap_or_default();
            let side = match (my_pid, r.player_id) {
                (Some(pid), player) if player != 0 => Some(if player == pid {
                    protocol_wire::battle_truth::Side::My
                } else {
                    protocol_wire::battle_truth::Side::Enemy
                }),
                _ => None,
            };
            let slot_hint = match r.cluster_id {
                1..=6 => Some((r.cluster_id - 1) as u8),
                401..=406 => Some((r.cluster_id - 401) as u8),
                _ => None,
            };
            bt.upsert_pet_ref_sided(name, r.cluster_id, r.entity_id, slot_hint, side, "roster");
        }
    }
    emit_truth_changed();
}

/// et=1 施放（actor_slot = 簇）。
pub fn truth_on_cast(actor_slot: u64, t_wall_usec: Option<u64>) {
    if let Ok(mut bt) = truth().lock() {
        let before_my = bt.active_brief(Side::My);
        let before_enemy = bt.active_brief(Side::Enemy);
        bt.on_cast(actor_slot, t_wall_usec.unwrap_or(0));
        log_active_delta("cast", Side::My, before_my, bt.active_brief(Side::My));
        log_active_delta("cast", Side::Enemy, before_enemy, bt.active_brief(Side::Enemy));
    }
    emit_truth_changed();
}

/// et=13 换人。
pub fn truth_on_switch(from: u64, to: u64, t_wall_usec: Option<u64>) {
    if let Ok(mut bt) = truth().lock() {
        let before_my = bt.active_brief(Side::My);
        let before_enemy = bt.active_brief(Side::Enemy);
        bt.on_switch(from, to, t_wall_usec.unwrap_or(0));
        log_active_delta("switch", Side::My, before_my, bt.active_brief(Side::My));
        log_active_delta("switch", Side::Enemy, before_enemy, bt.active_brief(Side::Enemy));
    }
    emit_truth_changed();
}

/// 0x1324/0x130c HP 观测（簇 id + hp_after；ADR-452 S2-c：0x1324 的 HP 也进 reducer）。
pub fn truth_on_hp(cluster: u64, hp: i64, hp_max: Option<i64>, t_wall_usec: Option<u64>) {
    if let Ok(mut bt) = truth().lock() {
        bt.on_hp_observed(cluster, hp, hp_max, t_wall_usec.unwrap_or(0));
    }
    emit_truth_changed();
}

/// ADR-452 S3：使用率/常见配装先验（静态输入；只填空，不覆盖 observed/inferred）。
pub fn truth_on_skill_prior(cluster: u64, pet: &str, ids: &[u64]) {
    if cluster == 0 || ids.is_empty() {
        return;
    }
    if let Ok(mut bt) = truth().lock() {
        bt.on_skill_prior(cluster, pet, ids);
    }
    emit_truth_changed();
}

/// et=7 / dead_info 死亡原子（ADR-452 S2-a：原始两端 id + 判别器交给 reducer）。
///
/// **不在宿主层选死者**：owner/target_side 二义时 reducer 只记 `deathUnconfirmed`，
/// 不会把两个 id 都登记成死亡。
pub fn truth_on_death_evidence(
    killer_id: u64,
    dead_id: u64,
    owner_id: Option<u64>,
    my_player_id: Option<u64>,
    target_side: Option<u64>,
    dead_type: u64,
    t_wall_usec: Option<u64>,
) {
    // 取证留痕：保留原始角色，事后可复核「为什么这只死/为什么未判定」。
    log::info!(
        "[truth·死亡证据] killer={killer_id} dead={dead_id} owner={owner_id:?} my_pid={my_player_id:?} target_side={target_side:?} dead_type={dead_type}"
    );
    let outcome = if let Ok(mut bt) = truth().lock() {
        Some(bt.on_death_evidence(DeathEvidence {
            killer_id,
            dead_id,
            owner_id,
            my_player_id,
            target_side,
            dead_type,
            at_usec: t_wall_usec.unwrap_or(0),
        }))
    } else {
        None
    };
    match outcome {
        Some(protocol_wire::battle_truth::DeathOutcome::Registered { side, pet, cluster }) => {
            log::info!(
                "[truth·死亡登记] side={side:?} cluster={cluster} pet={pet} killer={killer_id} dead={dead_id} owner={owner_id:?}"
            );
        }
        Some(protocol_wire::battle_truth::DeathOutcome::Unconfirmed { reason }) => {
            log::warn!(
                "[truth·死亡拒绝] reason={reason} killer={killer_id} dead={dead_id} owner={owner_id:?} my_pid={my_player_id:?} target_side={target_side:?}"
            );
        }
        None => log::warn!("[truth·死亡拒绝] reason=truth_lock_failed"),
    }
    emit_truth_changed();
}

/// et=35/20 技能栏（pet_id = 簇）。
pub fn truth_on_skill_bar(cluster: u64, ids: &[u64]) {
    if let Ok(mut bt) = truth().lock() {
        bt.on_skill_bar(cluster, ids);
    }
    emit_truth_changed();
}

/// 0x131a turn 观测（回合时间区间主键）+ **ADR-333 P2b 回合收束点**。
///
/// 本帧的 creature / HP / 在场已在上游 `truth_on_round` 应用完（同一次帧处理里先于本函数），
/// 且同回合重复帧已在上游按值去重 ⇒ 此处投影一行逐回合事实，天然满足「一回合一行」。
pub fn truth_on_turn(turn: u32, t_wall_usec: u64) {
    if let Ok(mut bt) = truth().lock() {
        bt.on_turn(turn, t_wall_usec);
        if let Ok(mut rows) = replay_rows().lock() {
            // 上限保护：单局 200 回合（与契约 `MAX_TURNS` 同口径）。
            if rows.len() < REPLAY_ROW_CAP {
                rows.push(bt.turn_fact(turn));
            }
        }
    }
    emit_truth_changed();
}

/// 逐回合事实行上限（与 `battle_core::replay_facts::MAX_TURNS` 同口径）。
const REPLAY_ROW_CAP: usize = 200;

static REPLAY_ROWS: OnceLock<Mutex<Vec<protocol_wire::battle_truth::TurnFactRow>>> = OnceLock::new();

fn replay_rows() -> &'static Mutex<Vec<protocol_wire::battle_truth::TurnFactRow>> {
    REPLAY_ROWS.get_or_init(|| Mutex::new(Vec::new()))
}

/// 清空本局事实行（新对局 / 手动复位）。
pub fn replay_reset() {
    if let Ok(mut rows) = replay_rows().lock() {
        rows.clear();
    }
}

/// 当前累积行数（诊断用；0 = 本局还没有回合观测）。
pub fn replay_row_count() -> usize {
    replay_rows().lock().map(|rows| rows.len()).unwrap_or(0)
}

/// 累积行 → `replay_facts/v1` JSON（ADR-333 P2b 的**单一**下游出口）。
///
/// - `battle_id` / `captured_at` 由调用方给（0x132c 结算帧才知道 battleId，故不在采集期决定）；
/// - 构建走 `battle_core::replay_facts`（契约唯一实现），阵亡增量在其中单点做差；
/// - 无行 ⇒ 返回空串（调用方不上传，服务端也会 400）。
pub fn replay_facts_json(battle_id: &str, platform: &str, captured_at: &str) -> String {
    let rows: Vec<protocol_wire::battle_truth::TurnFactRow> = match replay_rows().lock() {
        Ok(rows) => rows.clone(),
        Err(error) => error.into_inner().clone(),
    };
    if rows.is_empty() {
        return String::new();
    }
    let mut facts = battle_core::replay_facts::ReplayFacts::new(
        battle_id.to_string(),
        platform.to_string(),
        captured_at.to_string(),
    );
    for row in &rows {
        let hp: Vec<(u8, u8, i32)> = row
            .hp
            .iter()
            .map(|(side, slot, value)| (side_code(*side), *slot, *value))
            .collect();
        let dead: Vec<(u8, u8)> = row
            .dead
            .iter()
            .map(|(side, slot)| (side_code(*side), *slot))
            .collect();
        // 单行拒收（回合回退/越界）不阻断整局：`dropped` 由契约内部计数并随 JSON 上报。
        let _ = facts.ingest_snapshot(
            row.turn as i32,
            row.my_on_field,
            row.enemy_on_field,
            &hp,
            &dead,
        );
    }
    if facts.is_empty() {
        return String::new();
    }
    facts.to_json()
}

/// `Side` → 契约侧别码（0 = 我方 / 1 = 敌方，与 `battle_core::replay_facts::Side` 同口径）。
fn side_code(side: protocol_wire::battle_truth::Side) -> u8 {
    match side {
        protocol_wire::battle_truth::Side::My => 0,
        protocol_wire::battle_truth::Side::Enemy => 1,
    }
}

/// P3/L1-020：视觉技能栏证据（TS 唯一匹配后上报）——**只记冲突，不写 active**。
pub fn truth_on_vision_evidence(side: &str, pet: &str, matched: u8, total: u8, at_ms: u64) {
    let side = match side {
        "my" => Side::My,
        "enemy" => Side::Enemy,
        _ => return,
    };
    if let Ok(mut bt) = truth().lock() {
        bt.on_vision_skill_bar(side, pet, matched, total, at_ms * 1000);
    }
    emit_truth_changed();
}

/// L1-020：通用视觉冲突上报（active/hp/fainted/skill_face 等）——只留痕，不写字段。
pub fn truth_on_vision_conflict(side: &str, field: &str, proposed: &str, detail: &str, at_ms: u64) {
    let side = match side {
        "my" => Side::My,
        "enemy" => Side::Enemy,
        _ => return,
    };
    if let Ok(mut bt) = truth().lock() {
        bt.on_vision_conflict(side, field, proposed, detail, at_ms * 1000);
    }
    emit_truth_changed();
}

/// 墙钟 usec（快照 `snapshotAtUsec`；0 = 未知，不伪造）。
fn now_usec() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_micros() as u64)
        .unwrap_or(0)
}

/// TS 消费端：对局真相快照（roster/active/deaths/hp/turns/skillFaces，per-field source+confirmed）。
///
/// ADR-264 D2：快照**头部**附 `captureHealth`（采集计数，见 [`merge_capture_health`]）——
/// 「真相是否可判」与「真相是什么」同帧下发，黑匣子与面板同源（L1-019 诚实降级）。
#[tauri::command]
pub async fn assistant_battle_truth_snapshot() -> Result<String, String> {
    match truth().lock() {
        Ok(bt) => Ok(merge_capture_health(bt.snapshot_json_at(now_usec()))),
        Err(e) => Err(format!("battle_truth lock: {e}")),
    }
}

/// ADR-333 P2b：本局回放事实（`replay_facts/v1` JSON；空串 = 本局无回合观测）。
///
/// 语义：`battle_id` 由调用方给（结算帧 `0x132c` 解析出的游戏对局 id）；返回的 JSON
/// 由 `battle_core::replay_facts` 构建（契约唯一实现），前端**原样上传**即可。
/// 空串是正常空态（还没打到回合 / 非协议局），不是错误。
#[tauri::command]
pub async fn assistant_replay_facts(battle_id: String) -> Result<String, String> {
    Ok(replay_facts_json(
        battle_id.trim(),
        "windows",
        &chrono::Utc::now().to_rfc3339(),
    ))
}

/// 同 [`assistant_battle_truth_snapshot`] 的同步只读访问（供面板真值适配层内部使用，
/// 不跨 Tauri 边界）。锁失败 ⇒ None（调用方按「无会话」处理，不猜）。
///
/// 合并 `captureHealth` 在**宿主层**做（不在 `protocol-wire` Core 内）：Core 是无平台
/// 概念的纯状态机（L1-001/L1-002），采集计数属进程能力，不得下沉。
pub(crate) fn snapshot_json() -> Option<String> {
    let base = truth()
        .lock()
        .ok()
        .map(|bt| bt.snapshot_json_at(now_usec()))?;
    Some(merge_capture_health(base))
}

/// 把 `captureHealth` 并入快照 JSON（解析失败 ⇒ 原样返回，绝不吞掉真相载荷）。
fn merge_capture_health(base: String) -> String {
    let Ok(mut v) = serde_json::from_str::<serde_json::Value>(&base) else {
        return base;
    };
    let Some(obj) = v.as_object_mut() else {
        return base;
    };
    obj.insert(
        "captureHealth".to_string(),
        crate::assistant_protocol_capture::capture_health_json(),
    );
    serde_json::to_string(&v).unwrap_or(base)
}

/// P3/L1-020：视觉技能栏证据上报（`{side, pet, matched, total, atMs}`）——只记冲突。
#[tauri::command]
pub async fn assistant_battle_truth_vision_evidence(json: String) -> Result<bool, String> {
    #[derive(serde::Deserialize)]
    struct Evidence {
        side: String,
        pet: String,
        matched: u8,
        total: u8,
        #[serde(default)]
        at_ms: u64,
    }
    let ev: Evidence = serde_json::from_str(&json).map_err(|e| e.to_string())?;
    let at = if ev.at_ms > 0 {
        ev.at_ms
    } else {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0)
    };
    truth_on_vision_evidence(&ev.side, &ev.pet, ev.matched, ev.total, at);
    Ok(true)
}

/// L1-020：通用视觉冲突上报（`{side, field, proposed, detail, atMs}`）——只留痕。
#[tauri::command]
pub async fn assistant_battle_truth_vision_conflict(json: String) -> Result<bool, String> {
    #[derive(serde::Deserialize)]
    struct Conflict {
        side: String,
        field: String,
        #[serde(default)]
        proposed: String,
        #[serde(default)]
        detail: String,
        #[serde(default)]
        at_ms: u64,
    }
    let ev: Conflict = serde_json::from_str(&json).map_err(|e| e.to_string())?;
    let at = if ev.at_ms > 0 {
        ev.at_ms
    } else {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0)
    };
    truth_on_vision_conflict(&ev.side, &ev.field, &ev.proposed, &ev.detail, at);
    Ok(true)
}

/// ADR-452 S3：使用率先验上报（`{cluster, pet, ids}`）——只填空，不覆盖观测面。
#[tauri::command]
pub async fn assistant_battle_truth_skill_prior(json: String) -> Result<bool, String> {
    #[derive(serde::Deserialize)]
    struct Prior {
        cluster: u64,
        pet: String,
        #[serde(default)]
        ids: Vec<u64>,
    }
    let ev: Prior = serde_json::from_str(&json).map_err(|e| e.to_string())?;
    truth_on_skill_prior(ev.cluster, &ev.pet, &ev.ids);
    Ok(true)
}
