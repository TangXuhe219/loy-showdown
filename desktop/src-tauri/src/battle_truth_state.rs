//! `battle_truth_state` —— ADR-260 P1：`BattleTruth` reducer 的宿主接入层。
//!
//! 职责单一（L1-002）：持有全局 `BattleTruth`（`core/protocol-wire` 纯状态机的唯一实例），
//! 提供 pipeline 帧事件的**喂入口**与 TS 消费端的**只读快照命令**。真相归约全部在
//! `protocol-wire::battle_truth`（可脱离平台单测）；本文件不含任何仲裁逻辑。
//!
//! 视觉证据（P3）：TS `identifyActivePetFromSkillBar` 唯一匹配后经
//! `assistant_battle_truth_vision_evidence` 上报——视觉链从此只产证据，不直写显示态。

use std::sync::{Mutex, OnceLock};

use protocol_wire::battle_truth::{BattleTruth, CreatureSnap, PoolSnap, Side};

use crate::assistant_protocol_capture::BattleCreatureEntry;

static BATTLE_TRUTH: OnceLock<Mutex<BattleTruth>> = OnceLock::new();

fn truth() -> &'static Mutex<BattleTruth> {
    BATTLE_TRUTH.get_or_init(|| Mutex::new(BattleTruth::new()))
}

/// 0x3bc 新对局：epoch 推进 + 双侧名单硬复位。
pub fn truth_new_battle(epoch: u64, my: &[String], enemy: &[String]) {
    if let Ok(mut bt) = truth().lock() {
        bt.new_battle(epoch, my, enemy);
    }
    // ADR-333 P2b：新对局 ⇒ 上一局的事实行作废（否则会把两局拼成一条回放）。
    replay_reset();
}

/// 0x1316 阵容快照 → creature 证据（双侧实体分块 = side join 主源）。
pub fn truth_on_creatures(my: &[BattleCreatureEntry], enemy: &[BattleCreatureEntry], t_wall_usec: Option<u64>) {
    let at = t_wall_usec.unwrap_or(0);
    let conv = |c: &BattleCreatureEntry| -> CreatureSnap {
        CreatureSnap {
            species: c.pet_name.clone().unwrap_or_default(),
            name: c.name.clone(),
            entity: c.entity_id,
            cluster_hint: 0,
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
        bt.on_creatures(&my.iter().map(conv).collect::<Vec<_>>(), &enemy.iter().map(conv).collect::<Vec<_>>());
    }
}

/// 0x131a 回合观测 → 出战 creature（on_field 证据 + HP + f12/动态栏面）。
pub fn truth_on_round(
    my_on_field: &[BattleCreatureEntry],
    enemy: &[BattleCreatureEntry],
    t_wall_usec: Option<u64>,
) {
    let at = t_wall_usec.unwrap_or(0);
    // 敌列表按下标 = 簇序（f44.8.f3[N]）⇒ cluster_hint 可推；我方出战 wrapper 无簇锚（0）。
    let conv = |c: &BattleCreatureEntry, cluster_hint: u64| -> CreatureSnap {
        CreatureSnap {
            species: c.pet_name.clone().unwrap_or_default(),
            name: c.name.clone(),
            entity: c.entity_id,
            cluster_hint,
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
        bt.on_round_creatures(
            &my_on_field.iter().map(|c| conv(c, 0)).collect::<Vec<_>>(),
            &enemy
                .iter()
                .enumerate()
                .map(|(i, c)| conv(c, cluster_nth(i)))
                .collect::<Vec<_>>(),
            at,
        );
    }
}

/// 敌列表第 i 只的簇锚（401..406 / 1..6 段由 roster join 侧别后归位；hint 只作 f12/动态栏账本键）。
fn cluster_nth(i: usize) -> u64 {
    401 + i as u64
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
}

/// 0x132c 名单行 → roster 覆盖（cluster/entity 锚 + conf→物种名）。
pub fn truth_on_roster(rows: &[protocol_wire::battle_roster::RosterPet]) {
    if let Ok(mut bt) = truth().lock() {
        for r in rows {
            let name = protocol_wire::pet_conf_name(r.conf_id)
                .map(|(p, _, _)| p)
                .unwrap_or_default();
            bt.upsert_pet_ref(name, r.cluster_id, r.entity_id);
        }
    }
}

/// et=1 施放（actor_slot = 簇）。
pub fn truth_on_cast(actor_slot: u64, t_wall_usec: Option<u64>) {
    if let Ok(mut bt) = truth().lock() {
        bt.on_cast(actor_slot, t_wall_usec.unwrap_or(0));
    }
}

/// et=13 换人。
pub fn truth_on_switch(from: u64, to: u64, t_wall_usec: Option<u64>) {
    if let Ok(mut bt) = truth().lock() {
        bt.on_switch(from, to, t_wall_usec.unwrap_or(0));
    }
}

/// et=7 / dead_info 死亡原子（终态）。
pub fn truth_on_death(dead_id: u64, t_wall_usec: Option<u64>) {
    if let Ok(mut bt) = truth().lock() {
        bt.on_death(dead_id, "", t_wall_usec.unwrap_or(0));
    }
}

/// et=35/20 技能栏（pet_id = 簇）。
pub fn truth_on_skill_bar(cluster: u64, ids: &[u64]) {
    if let Ok(mut bt) = truth().lock() {
        bt.on_skill_bar(cluster, ids);
    }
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

/// P3：视觉技能栏证据（TS 唯一匹配后上报；错识别只降置信度，不直写显示态）。
pub fn truth_on_vision_evidence(side: &str, pet: &str, matched: u8, total: u8, at_ms: u64) {
    let side = match side {
        "my" => Side::My,
        "enemy" => Side::Enemy,
        _ => return,
    };
    if let Ok(mut bt) = truth().lock() {
        bt.on_vision_skill_bar(side, pet, matched, total, at_ms * 1000);
    }
}

/// TS 消费端：对局真相快照（roster/active/deaths/hp/turns/skillFaces，per-field source+confirmed）。
///
/// ADR-264 D2：快照**头部**附 `captureHealth`（采集计数，见 [`merge_capture_health`]）——
/// 「真相是否可判」与「真相是什么」同帧下发，黑匣子与面板同源（L1-019 诚实降级）。
#[tauri::command]
pub async fn assistant_battle_truth_snapshot() -> Result<String, String> {
    match truth().lock() {
        Ok(bt) => Ok(merge_capture_health(bt.snapshot_json())),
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
    let base = truth().lock().ok().map(|bt| bt.snapshot_json())?;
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

/// P3：视觉技能栏证据上报（`{side, pet, matched, total, atMs}`）。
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
