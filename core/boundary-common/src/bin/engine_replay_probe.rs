//! RM-ARCH-014 · 六域对拍 v2 引擎侧：真值时间轴驱动 BattleEngine → 按回合计对拍。
//!
//! ## 数据流（与 replay_facts_probe 成对）
//!
//! ```text
//! replay_facts_probe（真值卷子：在场位/HP/阵亡 逐回合）
//!        │ req.facts = 其输出 JSON
//!        ▼
//! 本探针：0x1316/0x131a/0x1324/0x132c 播种 + 动作流（et=1 施放 / et=13 换人）
//!        → BattleEngine::execute_turn 逐回合推演 → 与真值对拍
//! ```
//!
//! ## 口径（近似全部显式登记，L1-019——这是「引擎规则保真度」测量，非生产同步路径）
//!
//! - 播种：名字/HP上限/等级来自 roster+lineup；技能面来自 0x131a carried_skill_ids
//!   （÷技能表 name 映射）；**我方六维取 0x1316 stats，敌方六维协议不带 → 引擎兜底**；
//! - 能量初值 10/10（session_replay 先例；协议初始能量不在此层——漂移源）；
//! - 克制表：无平台注入 ⇒ **中性 1.0**（伤害漂移源之一）；
//! - 动作缺失侧用「首个攻击技 / 聚能」兜底并计数（`fallback_actions`）；
//! - 未知技能（表外/未揭示）计数 `skill_missing`，不猜索引。
//!
//! 输出：`engine_replay_probe/v1`——`turns_compared / full_match（按回合计一致率，#7 口径）/
//! 分域一致（hp/onField/deaths）/ 兜底与漂移计数`。exit 0 恒出报告，2 = 用法错误。
//!
//! 合规：✅ L1-003（引擎单点 BattleEngine，零并行实现）、L1-019（近似与缺口全部计数）、
//! L2-011（真值装配复用 replay_facts_probe，不重写）。

use std::collections::BTreeMap;
use std::io::Read;

use battle_core::engine::legal_action_generator::LegalActionGenerator;
use battle_core::engine::BattleEngine;
use battle_core::models::battle_action::{action_slot, BattleAction, ACTION_SLOT_COUNT};
use battle_core::models::{BattlePetSpec, BattleSide, BattleSkillSpec, BattleState, BattleTeamSpec, PetBattleState};
use battle_core::replay_facts::{ReplayFacts, TurnFact};
use battle_core::state_encoder::StateEncoder;
use protocol_wire::battle_action::{extract_battle_action, ACTION_DECLARE_MSG_TYPE};
use protocol_wire::battle_creatures::{
    extract_lineup_creatures, extract_round_creatures, extract_round_creatures_including_unnamed,
    BattleCreature,
};
use protocol_wire::battle_roster::{battle_result_name, extract_battle_roster};
use protocol_wire::buff_state::{extract_pet_buffs, weather_key};
use protocol_wire::faint::{extract_perform_events, PERFORM_MSG_TYPE};
use protocol_wire::turn::{extract_turn_observation, extract_turn_skill_pools, TURN_MSG_TYPE};

// ADR-434 §13 T1：种子/动作类型与回放包装配单点都在 `replay_bundle`，本 bin 只做探测编排。
use boundary_common::replay_bundle::{
    build_session_replay, load_alias_names, load_counter_pairs, load_form_base_stats,
    load_form_devolution_chain, load_form_traits, load_form_types, load_skill_specs,
    ActionsByTurn, BundleInput, FedAction, Observed, SeedPet,
};
use battle_record::session_replay::{
    ActionKind, PetSkillRuntimeObs, Provenance, SessionReplay, SkillStateObs, TypeChart,
    WeatherObs,
};

const LINEUP_MSG: u16 = 0x1316;
const SETTLE_MSG: u16 = 0x132c;

/// f14 六维块 → (面板终值, 种族值)。dim 序在回填处按 HP 吻合自检；不是 6 维 = 不认。
fn stats_block(dims: &[protocol_wire::creature::StatValue]) -> Option<([i32; 6], [i32; 6])> {
    if dims.len() != 6 {
        return None;
    }
    Some((
        [
            dims[0].total as i32,
            dims[1].total as i32,
            dims[2].total as i32,
            dims[3].total as i32,
            dims[4].total as i32,
            dims[5].total as i32,
        ],
        [
            dims[0].base as i32,
            dims[1].base as i32,
            dims[2].base as i32,
            dims[3].base as i32,
            dims[4].base as i32,
            dims[5].base as i32,
        ],
    ))
}

/// 克制：`damage-core` 单点表（双属性复合口径，与 ffi/wasm 生产路径同源）。
///
/// ADR-434 伤害域：此前恒 1.0（中性）——伤害数值域因此没有判定资格。接上后
/// bundle 的 measurement 声明 `type_chart = Table`；仍缺的是**敌方六维**
/// （0x1316 敌侧结构性不带），见近似登记。
fn neutral_type_resolver(attack: &str, defenders: &[String]) -> f64 {
    boundary_common::parse::type_multiplier(attack, defenders)
}

/// 协议天气 id → 契约天气观测（未建模 id 记 `unknown:<id>`，驱动器拒写并计数）。
fn weather_obs_from_id(weather_id: u64, expire_round: Option<u64>) -> WeatherObs {
    WeatherObs {
        key: weather_key(weather_id)
            .map(str::to_string)
            .unwrap_or_else(|| format!("unknown:{weather_id}")),
        expire_round: expire_round.map(|v| v as i64),
    }
}

/// 单只 creature 的动态技能态 → 契约行（按簇/实体锚到 side/slot；锚不到不猜）。
fn skill_runtime_row_from_creature(
    pet: &BattleCreature,
    clusters: &BTreeMap<u64, (usize, u8)>,
    entities: &BTreeMap<u64, (usize, u8)>,
    skill_specs: &BTreeMap<u64, BattleSkillSpec>,
) -> Option<PetSkillRuntimeObs> {
    let (side, slot) = pet
        .cluster_id
        .and_then(|cluster| clusters.get(&cluster).copied())
        .or_else(|| entities.get(&pet.entity_id).copied())?;
    let skills: Vec<SkillStateObs> = pet
        .dynamic_skills
        .iter()
        .map(|s| SkillStateObs {
            skill_id: Some(s.skill_id),
            name: skill_specs.get(&s.skill_id).map(|spec| spec.name.clone()),
            state: s.state.and_then(|v| i32::try_from(v).ok()),
            slot: s.slot.and_then(|v| i32::try_from(v).ok()),
            cd_round: s.cd_round.and_then(|v| i32::try_from(v).ok()),
        })
        .collect();
    if skills.is_empty() && pet.charging_skill_id.is_none() {
        return None;
    }
    let charging_skill_name = pet
        .charging_skill_id
        .filter(|id| *id > 0)
        .and_then(|id| skill_specs.get(&id).map(|spec| spec.name.clone()));
    Some(PetSkillRuntimeObs {
        side: side as u8,
        slot,
        skills,
        charging_skill_id: pet.charging_skill_id,
        charging_skill_name,
    })
}

/// 按 (side, slot) 合并技能态行：新帧带技能列表则整组覆盖；带蓄力观测则覆盖。
fn merge_skill_runtime_rows(
    current: &mut Vec<PetSkillRuntimeObs>,
    incoming: Vec<PetSkillRuntimeObs>,
) {
    for row in incoming {
        if let Some(existing) = current
            .iter_mut()
            .find(|r| r.side == row.side && r.slot == row.slot)
        {
            if !row.skills.is_empty() {
                existing.skills = row.skills;
            }
            if row.charging_skill_id.is_some() {
                existing.charging_skill_id = row.charging_skill_id;
                existing.charging_skill_name = row.charging_skill_name;
            }
        } else {
            current.push(row);
        }
    }
}

/// ADR-434 T2：把一回合的**协议观测**写入引擎态（起始锚 / 逐回合重锚用）。
/// 只写观测到的槽位；未观测的不动（不猜）。
/// ADR-558：先写增量阵亡再写实测 HP；`hp>0` 是协议证实的复活/存活，
/// 与 `session_replay_driver::apply_observed` / `protocol_apply::revive_now` 同口径。
fn apply_fact_to_state(state: &mut BattleState, fact: &TurnFact) {
    for (side, slot) in &fact.deaths {
        if let Some(pet) = state
            .sides
            .get_mut(side.index() as usize)
            .and_then(|sd| sd.pets.get_mut(*slot as usize))
        {
            pet.fainted = true;
            pet.current_hp = 0;
            pet.faint_accounted = true;
        }
    }
    for (side, slot, hp) in &fact.hp {
        if let Some(pet) = state
            .sides
            .get_mut(side.index() as usize)
            .and_then(|sd| sd.pets.get_mut(*slot as usize))
        {
            pet.current_hp = *hp;
            if *hp > 0 && pet.fainted {
                pet.fainted = false;
                pet.faint_accounted = false;
                pet.death_round = None;
            }
            if pet.current_hp > pet.max_hp {
                pet.max_hp = pet.current_hp;
            }
        }
    }
    if let Some(slot) = fact.my_on_field {
        state.sides[0].current_idx = slot as usize;
    }
    if let Some(slot) = fact.enemy_on_field {
        state.sides[1].current_idx = slot as usize;
    }
    state.turn = fact.turn;
    state.natural_round = fact.turn;
}

/// 首分叉记录：整体只留最早一条，分域各留最早一条。
fn record_divergence(
    first_overall: &mut Option<serde_json::Value>,
    by_domain: &mut BTreeMap<&'static str, serde_json::Value>,
    domain: &'static str,
    value: serde_json::Value,
) {
    if first_overall.is_none() {
        *first_overall = Some(value.clone());
    }
    by_domain.entry(domain).or_insert(value);
}

/// 给首分叉补上该回合的 `comparable`（来自 bundle 的机械判定，不手写）。
fn enrich_divergence(mut value: serde_json::Value, replay: &SessionReplay) -> serde_json::Value {
    if let Some(turn) = value.get("turn").and_then(|v| v.as_i64()) {
        if let Some(record) = replay.turns.iter().find(|t| t.turn as i64 == turn) {
            value["comparable"] = serde_json::json!(record.comparable);
        }
    }
    value
}

fn fed_action_record(
    state: &BattleState,
    side: usize,
    action: &BattleAction,
    source: Provenance,
    actor_slot: Option<u8>,
    counter_variant: bool,
) -> FedAction {
    match action {
        BattleAction::UseSkill { skill_index, .. } => {
            // ADR-565：动作记录的技能身份必须取**运行时技能面**（与 skill_index
            // 索引空间一致）。此前读 pet.spec.skills：借用/复写/取念把槽位整格变形
            // 后，同一下标在 spec 面是变形前的「借用」，记录成借用动作 ⇒ bundle
            // 驱动器按借用执行无伤害（ADEL 156844 T5 等 7 组 only_obs 根因）。
            let spec = battle_core::engine::runtime_skills_for_side(state, side)
                .get(*skill_index)
                .cloned();
            FedAction {
                kind: ActionKind::Cast,
                actor_slot,
                skill_id: spec
                    .as_ref()
                    .and_then(|s| s.id.strip_prefix("skill_"))
                    .and_then(|v| v.parse().ok()),
                skill_name: spec.map(|s| s.name),
                counter_variant,
                to_slot: None,
                swift_skill_id: None,
                skill_choice: None,
                source,
            }
        }
        BattleAction::SwitchPet { pet_index, .. } => FedAction {
            kind: ActionKind::Switch,
            actor_slot,
            skill_id: None,
            skill_name: None,
            counter_variant: false,
            to_slot: u8::try_from(*pet_index).ok(),
            swift_skill_id: None,
            skill_choice: None,
            source,
        },
        _ => FedAction {
            kind: ActionKind::Cast,
            actor_slot,
            skill_id: None,
            skill_name: None,
            counter_variant: false,
            to_slot: None,
            swift_skill_id: None,
            skill_choice: None,
            source,
        },
    }
}

fn observed_actor_slot(observed: &Observed) -> Option<u8> {
    match observed {
        Observed::Cast { actor_slot, .. } | Observed::Switch { actor_slot, .. } => *actor_slot,
    }
}

/// 批 0 决策样本导出计数（RM-ML-001；全部如实上报，L1-019）。
#[derive(Default, Clone, Copy)]
struct SampleStats {
    turns: u64,
    emitted: u64,
    drop_no_command: u64,
    drop_no_value: u64,
    drop_skill_not_in_face: u64,
    drop_action_no_v1_slot: u64,
    drop_switch_unresolved: u64,
    drop_null_slot: u64,
    drop_empty_candidates: u64,
    chosen_outside_legal: u64,
    cmds_total: u64,
    cmds_sync_empty: u64,
    cmds_other_side: u64,
    cmds_side_unknown: u64,
    cmds_incomplete: u64,
    cmds_dup_turn: u64,
    shift_h1_match: u64,
    shift_h0_only: u64,
    shift_unmatched: u64,
    caster_from_slot: u64,
    caster_fallback_current: u64,
    caster_absent: u64,
    caster_enemy_slot: u64,
    caster_extra_slot: u64,
    switch_entity_hit: u64,
    switch_cluster_hit: u64,
    switch_miss: u64,
    face_truncated_pets: u64,
    face_empty_pets: u64,
    skills_missing_in_table_face: u64,
    pool_cluster_unmapped: u64,
    feature_dim: usize,
    feature_nonzero_last: usize,
}

impl SampleStats {
    fn json(&self) -> serde_json::Value {
        serde_json::json!({
            "turns": self.turns,
            "emitted": self.emitted,
            "drop_no_command": self.drop_no_command,
            "drop_no_value": self.drop_no_value,
            "drop_skill_not_in_face": self.drop_skill_not_in_face,
            "drop_action_no_v1_slot": self.drop_action_no_v1_slot,
            "drop_switch_unresolved": self.drop_switch_unresolved,
            "drop_null_slot": self.drop_null_slot,
            "drop_empty_candidates": self.drop_empty_candidates,
            "chosen_outside_legal": self.chosen_outside_legal,
            "cmds_total": self.cmds_total,
            "cmds_sync_empty": self.cmds_sync_empty,
            "cmds_other_side": self.cmds_other_side,
            "cmds_side_unknown": self.cmds_side_unknown,
            "cmds_incomplete": self.cmds_incomplete,
            "cmds_dup_turn": self.cmds_dup_turn,
            "turn_shift_diagnostic": {
                "h1_match_cur_plus_1": self.shift_h1_match,
                "h0_only_cur": self.shift_h0_only,
                "unmatched": self.shift_unmatched,
            },
            "caster": {
                "from_slot": self.caster_from_slot,
                "fallback_current": self.caster_fallback_current,
                "absent": self.caster_absent,
                "enemy_slot": self.caster_enemy_slot,
                "extra_slot": self.caster_extra_slot,
            },
            "switch": {
                "entity_hit": self.switch_entity_hit,
                "cluster_hit": self.switch_cluster_hit,
                "miss": self.switch_miss,
            },
            "face_truncated_pets": self.face_truncated_pets,
            "face_empty_pets": self.face_empty_pets,
            "skills_missing_in_table_face": self.skills_missing_in_table_face,
            "pool_cluster_unmapped": self.pool_cluster_unmapped,
            "feature_dim": self.feature_dim,
            "feature_nonzero_last": self.feature_nonzero_last,
        })
    }
}

/// 我方指令（0x1322 非空、player_uin == 我方）。
#[derive(Clone, Debug)]
struct MyCommand {
    skill_id: Option<u64>,
    special: Option<String>,
    change_in: Option<u64>,
    /// `cast_skill.f2`：施放者实体 id（2026-11-14 起解析）。
    caster: Option<u64>,
}

/// FNV-1a（样本指纹；只用于同局相邻判重，不做安全用途）。
fn fnv1a(bytes: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in bytes {
        h ^= *b as u64;
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    h
}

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
    let Some(facts_raw) = req["facts"].as_str() else {
        eprintln!("stdin 缺 facts（replay_facts_probe 输出 JSON）");
        std::process::exit(2);
    };
    let facts = ReplayFacts::from_json(facts_raw).unwrap_or_else(|e| {
        eprintln!("facts 解析失败: {e}");
        std::process::exit(2);
    });

    let dir = std::path::PathBuf::from(path);
    let mode = req["mode"].as_str().unwrap_or("corpus");
    // ADR-434 T2：锚定模式。默认 start（局中开始的采集不再满血起跑）。
    let anchor = req["anchor"].as_str().unwrap_or("start");
    if !matches!(anchor, "none" | "start" | "each_turn") {
        eprintln!("anchor 只支持 none|start|each_turn，收到: {anchor}");
        std::process::exit(2);
    }
    let wanted = [LINEUP_MSG, TURN_MSG_TYPE, PERFORM_MSG_TYPE, SETTLE_MSG, ACTION_DECLARE_MSG_TYPE];
    let (frames, _skipped) = if mode == "ledger" {
        boundary_common::probe_io::load_ledger_frames(&dir, &wanted)
    } else {
        boundary_common::probe_io::load_corpus_frames(&dir, &wanted)
    }
    .unwrap_or_else(|e| {
        eprintln!("读帧失败: {e}");
        std::process::exit(2);
    });

    // ── 技能表：id → BattleSkillSpec（单点在 replay_bundle） ──────────────
    let (skill_specs, skills_loaded) = load_skill_specs(req["skills_path"].as_str());
    // PF-002：confId → 特性名（协议不给特性；缺失 = 未知，不猜）。
    let form_traits = load_form_traits(req["form_traits_path"].as_str());
    // confId → 属性（静态游戏数据；协议帧不带属性，缺了克制就恒中性）。
    let form_types = load_form_types(req["form_types_path"].as_str());
    // ADR-477 D3：种族值静态底座（pets.json forms[].base_stats）。只填 base_stats，
    // 不填 stats（面板终值）、不计入 stats_injected。**默认关闭**：`spec.base_stats`
    // 会被驱动器/信念/等级重算消费（复核 W2），默认开启会改变既有回放行为；
    // 显式 `static_base_stats=true` 才启用。`loaded=false` 可区分资产缺席（公开仓）。
    let static_base_stats = req["static_base_stats"].as_bool().unwrap_or(false);
    let form_base_stats = load_form_base_stats(req["pets_path"].as_str());
    let form_base_stats_loaded = !form_base_stats.is_empty();
    // ADR-560：confId → 退化链（化茧/萌化/进化之力；静态 pets.json 家族链）。
    let form_devolution = load_form_devolution_chain(req["pets_path"].as_str());

    // ── 锚与播种材料（口径与 replay_facts_probe 一致：roster 实体锚 + 131a 增补） ──
    // 批 0 诊断开关（只影响输出体积，不影响语义）。
    let debug_samples = req
        .get("samples")
        .and_then(|s| s.get("debug"))
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let mut seed_debug: Vec<String> = Vec::new();
    let mut pool_cluster_unmapped: u64 = 0;
    let mut entities: BTreeMap<u64, (usize, u8)> = BTreeMap::new(); // entity→(side_idx, slot)
    let mut clusters: BTreeMap<u64, (usize, u8)> = BTreeMap::new();
    let mut seeds: [Vec<SeedPet>; 2] = [vec![SeedPet::default(); 6], vec![SeedPet::default(); 6]];
    let mut my_entities: std::collections::BTreeSet<u64> = Default::default();
    let mut names_by_entity: BTreeMap<u64, String> = BTreeMap::new();
    // entity → 六维原始块（面板终值 + 种族值；dim 1..6，语义序在回填处按 HP 吻合判定）。
    let mut stats_by_entity: BTreeMap<u64, ([i32; 6], [i32; 6])> = BTreeMap::new();
    // entity → 协议 f47 blood_id（0x1316/0x131a 双方每只都带；ADR-313 P1）。
    let mut blood_by_entity: BTreeMap<u64, u64> = BTreeMap::new();
    let mut stats_hp_mismatch: u64 = 0;
    // 维序已验证（种族值命中 HP-first）但面板 HP 与 roster hp_max 不一致的槽数。
    let mut stats_hp_total_mismatch: u64 = 0;
    // ADR-477 批 B 可观测面：0x1316 我方 f14 覆盖（6/6 是预期；缺失如实计数）。
    // 只统计**首个**可用 0x1316 帧（与 lineup_names 同口径），避免重连/多帧把分母累加超 6。
    let mut lineup_my_with_f14: u64 = 0;
    let mut lineup_my_without_f14: u64 = 0;
    let mut lineup_stats_counted = false;
    for frame in &frames {
        // ADR-477 批 B：0x1316 我方 6/6 带 f14（敌方结构性不带，缺失如实留空）。
        // 先于 0x131a 收集，roster 回填时六槽都能命中（此前只覆盖上过场的 189/618）。
        if frame.msg_type == LINEUP_MSG {
            let lu = extract_lineup_creatures(&frame.proto, Some(LINEUP_MSG));
            if !lu.applicable {
                continue;
            }
            if !lineup_stats_counted {
                for c in &lu.my {
                    if c.stats.is_some() {
                        lineup_my_with_f14 += 1;
                    } else {
                        lineup_my_without_f14 += 1;
                    }
                }
                lineup_stats_counted = true;
            }
            for c in &lu.my {
                // 0x1316 my 块 = 阵容分组锚（与 lineup_names 同源）；entity_id 跨帧稳定。
                my_entities.insert(c.entity_id);
            }
            for c in lu.my.iter().chain(lu.enemy.iter()) {
                if let Some((panel, base)) = c.stats.as_deref().and_then(stats_block) {
                    stats_by_entity.entry(c.entity_id).or_insert((panel, base));
                }
                if let Some(bid) = c.blood_id.filter(|v| *v > 0) {
                    blood_by_entity.entry(c.entity_id).or_insert(bid);
                }
            }
            continue;
        }
        if frame.msg_type != TURN_MSG_TYPE {
            continue;
        }
        let rc = extract_round_creatures(&frame.proto, Some(TURN_MSG_TYPE));
        if !rc.applicable {
            continue;
        }
        // 我方实体 = 仅 my_on_field（roster 分组判侧的依据；首版占位函数空转 ⇒ 全判敌侧、
        // 我方全是 HP100 假人——drift 样例「引擎=100 真值=351」即此）。
        for c in &rc.my_on_field {
            my_entities.insert(c.entity_id);
        }
        for c in rc.my_on_field.iter().chain(rc.enemy.iter()) {
            names_by_entity.entry(c.entity_id).or_insert_with(|| c.name.clone());
        }
        // 六维（ADR-434 伤害域）：f14 六维块，**我方侧实测带、敌侧实测不带**。
        // 取 `StatValue.total = calc + bonus`（面板终值）。dim 序在回填处按 HP 吻合
        // 自检判定（对不上就丢弃并计数，不猜顺序）。
        for c in rc.my_on_field.iter().chain(rc.enemy.iter()) {
            if let Some((panel, base)) = c.stats.as_deref().and_then(stats_block) {
                stats_by_entity.entry(c.entity_id).or_insert((panel, base));
            }
            if let Some(bid) = c.blood_id.filter(|v| *v > 0) {
                blood_by_entity.entry(c.entity_id).or_insert(bid);
            }
        }
    }
    // 1316 名字序（我方主源；敌方残缺可后补）。六维由上面的 stats_by_entity 按
    // entity 回填（敌侧 0x1316 结构性不带 ⇒ 缺失走近似登记）。
    let mut lineup_names: [Vec<String>; 2] = [Vec::new(), Vec::new()];
    for frame in &frames {
        if frame.msg_type != LINEUP_MSG {
            continue;
        }
        let lu = extract_lineup_creatures(&frame.proto, Some(LINEUP_MSG));
        if !lu.applicable {
            continue;
        }
        for (idx, list) in [(0usize, &lu.my), (1usize, &lu.enemy)] {
            for c in list.iter().take(6) {
                lineup_names[idx].push(c.name.clone());
            }
        }
        break;
    }
    // roster（0x132c）锚 + hp/level + 我方侧判定。
    let mut my_player: Option<u64> = None;
    for frame in &frames {
        if frame.msg_type != SETTLE_MSG {
            continue;
        }
        let roster = extract_battle_roster(&frame.proto, Some(SETTLE_MSG));
        if !roster.applicable {
            continue;
        }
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
                0usize
            } else {
                1usize
            };
            let slot = *next;
            entities.insert(pet.entity_id, (side, slot));
            if pet.cluster_id > 0 {
                clusters.insert(pet.cluster_id, (side, slot));
            }
            if debug_samples && seed_debug.len() < 40 {
                seed_debug.push(format!(
                    "roster pid={} cluster={} entity={} -> side{side} slot{slot}",
                    pet.player_id, pet.cluster_id, pet.entity_id
                ));
            }
            let seed = &mut seeds[side][slot as usize];
            if pet.cluster_id > 0 {
                seed.cluster = Some(pet.cluster_id);
            }
            seed.hp_max = pet.hp_max.max(1) as i32;
            seed.level = pet.level.clamp(1, 100) as i32;
            seed.name = names_by_entity
                .get(&pet.entity_id)
                .cloned()
                .or_else(|| lineup_names[side].get(slot as usize).cloned())
                .unwrap_or_else(|| format!("pet{}_{}", side, slot));
            if let Some(info) = form_traits.get(&pet.conf_id) {
                seed.trait_name = info.trait_name.clone();
                seed.trait_uid = info.trait_uid.clone();
            }
            // 属性回填（决定克制：伤害 + 中毒/灼烧 tick）。缺失 ⇒ 空，驱动器回退中性。
            if let Some(types) = form_types.get(&pet.conf_id) {
                seed.types = types.clone();
            }
            // 血脉回填（协议 f47 逐只；敌方同样带）：缺失 = None，驱动器不猜。
            if let Some(bid) = blood_by_entity.get(&pet.entity_id).copied() {
                seed.blood_id = Some(bid);
            }
            // 六维回填（我方路径有数据）：dim 序按「含 maxHp 的那一维」自检后映射。
            // dims 原始序与 Stats6 字段序若不一致会被 HP 自检抓出（丢弃 + 计数），
            // 不猜顺序（数据债可查 stats_hp_mismatch）。
            if let Some((panel, base)) = stats_by_entity.get(&pet.entity_id) {
                // dim 序自检：优先「面板 HP == roster hp_max」；不一致时用**种族值**复核
                // （f14 base 与 pets.json 形态表同源）——base 命中 idx0 说明序仍是
                // HP-first，只是面板 HP 与 roster hp_max 口径不同（等级/成长/变身），
                // 保留面板值并单独计数，不猜顺序。
                let static_base_hp = form_base_stats.get(&pet.conf_id).map(|b| b.hp);
                let hp_idx = panel
                    .iter()
                    .position(|v| *v == pet.hp_max as i32)
                    .or_else(|| static_base_hp.and_then(|hp| base.iter().position(|v| *v == hp)));
                match hp_idx {
                    // 契约 Stats6 序：hp, attack, magic_attack, defense, magic_defense, speed。
                    Some(0) if panel[0] == pet.hp_max as i32 => {
                        let s = battle_record::session_replay::Stats6 {
                            hp: panel[0],
                            attack: panel[1],
                            magic_attack: panel[2],
                            defense: panel[3],
                            magic_defense: panel[4],
                            speed: panel[5],
                        };
                        let b = battle_record::session_replay::Stats6 {
                            hp: base[0],
                            attack: base[1],
                            magic_attack: base[2],
                            defense: base[3],
                            magic_defense: base[4],
                            speed: base[5],
                        };
                        seed.stats = Some(s);
                        seed.base_stats = Some(b);
                    }
                    Some(0) => {
                        // 维序由种族值复核为 HP-first，但面板 HP ≠ roster hp_max（等级/成长/
                        // 变身口径未定）——**保留不动**：不猜哪个是引擎所需，只登记缺口。
                        stats_hp_total_mismatch += 1;
                        if seed_debug.len() < 60 {
                            seed_debug.push(format!(
                                "stats dropped(hp total mismatch) entity={} hp_max={} panel_hp={} base={base:?}",
                                pet.entity_id, pet.hp_max, panel[0]
                            ));
                        }
                    }
                    _ => {
                        stats_hp_mismatch += 1;
                        if seed_debug.len() < 60 {
                            seed_debug.push(format!(
                                "stats dropped(order unverified) entity={} hp_max={} static_base_hp={static_base_hp:?} panel={panel:?} base={base:?}",
                                pet.entity_id, pet.hp_max
                            ));
                        }
                    }
                }
            }
            // ADR-477 D3：base_stats 静态底座（pets.json 种族值）——只填 base，
            // 不填 stats（面板终值）、不计入 stats_injected；缺失如实留空。
            if static_base_stats && seed.base_stats.is_none() {
                if let Some(base) = form_base_stats.get(&pet.conf_id) {
                    seed.base_stats = Some(*base);
                }
            }
            // ADR-560：退化链注入（化茧 natural_moe_cap / 萌化退化 / 进化之力）。
            // 引擎 `DevolutionStage` 六维与 `spec.stats` 同口径（面板值）：pets.json
            // 给的是种族值，按当前宠面板/种族比逐维缩放到同宠面板（近似登记：
            // 各阶个体/性格同当前宠；无当前面板则保留种族值，后续回合由动态面板覆盖）。
            if let Some(chain) = form_devolution.get(&pet.conf_id) {
                let cur_base = seed
                    .base_stats
                    .or_else(|| form_base_stats.get(&pet.conf_id).copied());
                let cur_panel = seed.stats;
                seed.devolution_chain = chain
                    .iter()
                    .map(|stage| {
                        let mut out = stage.clone();
                        if let (Some(panel), Some(base)) = (cur_panel, cur_base) {
                            let scale = |v: i32, panel_v: i32, base_v: i32| -> i32 {
                                if v > 0 && panel_v > 0 && base_v > 0 {
                                    ((v as f64) * (panel_v as f64) / (base_v as f64)).round() as i32
                                } else {
                                    v
                                }
                            };
                            out.hp = scale(stage.hp, panel.hp, base.hp);
                            out.attack = scale(stage.attack, panel.attack, base.attack);
                            out.magic_attack =
                                scale(stage.magic_attack, panel.magic_attack, base.magic_attack);
                            out.defense = scale(stage.defense, panel.defense, base.defense);
                            out.magic_defense =
                                scale(stage.magic_defense, panel.magic_defense, base.magic_defense);
                            out.speed = scale(stage.speed, panel.speed, base.speed);
                        }
                        out
                    })
                    .collect();
            }
            *next += 1;
        }
        break;
    }
    // 技能面主源：0x131a skill_pools（回合 1 起的携带真值；结构注释明言 carried_skill_ids
    // 首发帧恒空——首版只读 carried ⇒ skill_missing 52/62 的根因）。池按 player 判侧、
    // 落位到**本帧该侧在场槽**（池只给出战精灵）；equipped 空回落全量池（不猜）。
    let mut skills_missing_in_table = 0u64;
    // ADR-481 D4：表外 id 清单（进 supplement / 数据债分流用；只计数不够定因）。
    let mut skills_missing_ids: std::collections::BTreeSet<u64> = Default::default();
    for frame in &frames {
        if frame.msg_type != TURN_MSG_TYPE {
            continue;
        }
        let rc = extract_round_creatures(&frame.proto, Some(TURN_MSG_TYPE));
        let pools = extract_turn_skill_pools(&frame.proto, Some(TURN_MSG_TYPE));
        if pools.is_empty() || !rc.applicable {
            continue;
        }
        let my_of = (rc.my_on_field.len() == 1)
            .then(|| rc.my_on_field[0].entity_id)
            .and_then(|e| entities.get(&e).copied())
            .filter(|(s, _)| *s == 0)
            .map(|(_, slot)| slot);
        // 敌方在场槽 = 在场那只在本帧列表中的下标（与 replay_facts_probe 同口径——
        // 首版用 roster 实体锚，敌侧实体空间对不上 ⇒ 敌方池 0 落位的根因）。
        let onf: Vec<usize> = rc
            .enemy
            .iter()
            .enumerate()
            .filter(|(_, c)| c.on_field)
            .map(|(i, _)| i)
            .collect();
        let en_of = (onf.len() == 1).then(|| onf[0]).filter(|i| *i <= 5).map(|i| i as u8);
        let Some(mp) = my_player else { continue; };
        for pool in &pools {
            let side = if pool.player_id == mp { 0usize } else { 1usize };
            // **出战簇锚优先**：`f44.f7.f1` 直接给出该池对应精灵的簇 id。旧实现按
            // creatures 列表推测在场槽 ⇒ 全队 6 只的携带面被并进同一个槽（2026-11-15
            // 批 0 取证：slot5 聚合了 6 套 equipped，导致「技能不在携带面」24/24）。
            let by_cluster = clusters
                .get(&pool.cluster_id)
                .and_then(|(s, sl)| (*s == side).then_some(*sl));
            // 簇锚不到（供给/召唤类额外簇 7..12 等）= 不属于 6 槽阵容 ⇒ **丢弃并计数**。
            // 旧实现在此回落 `my_of`，把 7/8/9 的携带面全并进当前槽（批 0 取证：
            // slot0 面被 3 套额外簇污染，导致玩家指令映射不到槽）。
            let Some(slot) = by_cluster else {
                pool_cluster_unmapped += 1;
                continue;
            };
            // 携带面取「携带 ∪ 全量池」：观测施放可能落在 4 技携带外的变体/号位技
            // （诊断实证：相位移动在池全量不在携带 4 技），并集防漏。
            let seed = &mut seeds[side][slot as usize];
            for id in pool.equipped_ids.iter().chain(pool.skill_ids.iter()) {
                if !seed.skill_ids.contains(id) {
                    seed.skill_ids.push(*id);
                }
            }
            // 携带 4 技单独留一份（样本可选面；跨回合按出现序并集，防形态切换漏槽）。
            for id in &pool.equipped_ids {
                if !seed.equipped.contains(id) {
                    seed.equipped.push(*id);
                }
            }
            if debug_samples && seed_debug.len() < 40 {
                seed_debug.push(format!(
                    "pool pid={} side{side} slot{slot} cluster={} my_of={my_of:?} en_of={en_of:?} equipped={:?}",
                    pool.player_id, pool.cluster_id, pool.equipped_ids
                ));
            }
        }
    }
    // 技能栏（et=35）补全：协议下发**双方**每只精灵的完整技能栏（权威真值），而
    // 0x131a 池只覆盖出战精灵 ⇒ 面缺失（2026-12-01 实测 855 只里 441 只面缺，含全空）。
    // 按簇锚并集进技能面，补全敌方与未出场精灵。**id 口径**：该族对 200xxxxx 段是 ×100
    // 的（栏 `20028800` ↔ 表 `200288`），≥1e7 时 ÷100 归一。
    let mut bar_faces_filled = 0u64;
    let mut bar_skill_ids = 0u64;
    // A/B 开关：`skip_skill_bar=true` 时退回「只靠 0x131a 池」的旧口径（仅供对照测量）。
    let skip_skill_bar = req["skip_skill_bar"].as_bool().unwrap_or(false);
    for frame in &frames {
        if skip_skill_bar {
            break;
        }
        if frame.msg_type != PERFORM_MSG_TYPE {
            continue;
        }
        for event in extract_perform_events(&frame.proto, Some(PERFORM_MSG_TYPE)) {
            if event.event_type != 35 || event.skill_bar.is_empty() {
                continue;
            }
            let Some(cluster) = event.pet_id else { continue };
            let Some((side, slot)) = clusters.get(&cluster).copied() else { continue };
            let seed = &mut seeds[side as usize][slot as usize];
            let before = seed.skill_ids.len();
            // ADR-565：技能栏 pos=1..4 是携带四技的**初始号位**（1号位=1）。协议表
            // 的 seed.skill_ids 之前按池/观测出现序拼接，首 4 位未必是携带四技且顺序
            // 非号位序 ⇒ 引擎 1.8 传动/号位判定在 >4 技能面上按错误 n 旋转（钢铁洪流
            // 1号位+90 整批缺失、齿轮扭矩位置变化计数错）。按 pos 升序把携带四技排到
            // skill_ids 最前，其余技能（聚能/特性伪技/观测学习）排后。
            let mut carried_by_pos: BTreeMap<u64, u64> = BTreeMap::new();
            for entry in &event.skill_bar {
                let raw = entry.skill_id;
                let id = if raw >= 10_000_000 { raw / 100 } else { raw };
                if let Some(pos) = entry.pos {
                    if (1..=4).contains(&pos) {
                        carried_by_pos.entry(pos).or_insert(id);
                    }
                }
                if id > 0 && !seed.skill_ids.contains(&id) {
                    seed.skill_ids.push(id);
                    bar_skill_ids += 1;
                }
            }
            if carried_by_pos.len() >= 2 {
                let mut ordered: Vec<u64> = carried_by_pos.values().copied().collect();
                for id in seed.skill_ids.drain(..) {
                    if !ordered.contains(&id) {
                        ordered.push(id);
                    }
                }
                seed.skill_ids = ordered;
            }
            if seed.skill_ids.len() > before {
                bar_faces_filled += 1;
            }
        }
    }
    // carried_skill_ids 兜底（仅填充仍为空的槽；首发帧恒空，基本不生效）。
    for frame in &frames {
        if frame.msg_type != TURN_MSG_TYPE {
            continue;
        }
        let rc = extract_round_creatures(&frame.proto, Some(TURN_MSG_TYPE));
        if !rc.applicable {
            continue;
        }
        for c in rc.my_on_field.iter().chain(rc.enemy.iter()) {
            let Some((side, slot)) = entities.get(&c.entity_id).copied() else {
                continue;
            };
            if seeds[side][slot as usize].skill_ids.is_empty() && !c.carried_skill_ids.is_empty() {
                seeds[side][slot as usize].skill_ids = c.carried_skill_ids.clone();
            }
        }
    }
    // 敌方技能面：协议不下发（f44 池只带本机玩家——技能面 0 落位的根因），唯一真源 =
    // **观测施放**（et=1 actor_slot 401..406 归槽），按槽并集「学习」。这与产品侧
    // 「敌方技能靠观察推断」同构；学不到的槽保持聚能兜底。
    for frame in &frames {
        if frame.msg_type != PERFORM_MSG_TYPE {
            continue;
        }
        for ev in extract_perform_events(&frame.proto, Some(PERFORM_MSG_TYPE)) {
            if ev.event_type != 1 {
                continue;
            }
            let (Some(slot), Some(skill_id)) = (ev.actor_slot, ev.skill_id) else {
                continue;
            };
            if (401..=406).contains(&slot) {
                let seed = &mut seeds[1][(slot - 401) as usize];
                if !seed.skill_ids.contains(&skill_id) {
                    seed.skill_ids.push(skill_id);
                }
            }
            // 双侧都记「观测施放」：我方号位/变体技（不在携带 4 技也不在池里）只在这里
            // 出现——批 0 样本可选面要它，否则该动作映射不到槽位只能弃用。
            if (1..=6).contains(&slot) {
                let seed = &mut seeds[0][(slot - 1) as usize];
                if !seed.observed.contains(&skill_id) {
                    seed.observed.push(skill_id);
                }
            } else if (401..=406).contains(&slot) {
                let seed = &mut seeds[1][(slot - 401) as usize];
                if !seed.observed.contains(&skill_id) {
                    seed.observed.push(skill_id);
                }
            }
        }
    }
    // 初始在场位：取首个观测到的在场槽（首发不一定是 0 号槽——默认 cur=0 会把动作
    // 全安到错误宠身上，「相位移动不在携带面」的根因之一）。
    let mut first_on_field: [Option<u8>; 2] = [None, None];
    for frame in &frames {
        if frame.msg_type != TURN_MSG_TYPE {
            continue;
        }
        let rc = extract_round_creatures_including_unnamed(&frame.proto, Some(TURN_MSG_TYPE));
        if !rc.applicable {
            continue;
        }
        if first_on_field[0].is_none() {
            if let Some((_, slot)) = (rc.my_on_field.len() == 1)
                .then(|| {
                    let c = &rc.my_on_field[0];
                    entities
                        .get(&c.entity_id)
                        .copied()
                        .or_else(|| c.cluster_id.and_then(|k| clusters.get(&k).copied()))
                })
                .flatten()
                .filter(|(s, slot)| *s == 0 && *slot != u8::MAX)
            {
                first_on_field[0] = Some(slot);
            }
        }
        if first_on_field[1].is_none() {
            // ADR-560：以 roster 实体/簇锚定槽，不再用 enemy 列表下标（严格提取器
            // 丢无名块后下标整体前移，ADR-557 F1）。
            let onf: Vec<&BattleCreature> = rc.enemy.iter().filter(|c| c.on_field).collect();
            if onf.len() == 1 {
                let c = onf[0];
                if let Some((_, slot)) = entities
                    .get(&c.entity_id)
                    .copied()
                    .or_else(|| c.cluster_id.and_then(|k| clusters.get(&k).copied()))
                    .filter(|(s, slot)| *s == 1 && *slot != u8::MAX)
                {
                    first_on_field[1] = Some(slot);
                }
            }
        }
    }

    // ── 播种 BattleState（我方=sides[0]，与 facts 的 Side::My 同位） ─────────
    let gather_skill = |spec: BattleSkillSpec, list: &mut Vec<BattleSkillSpec>| {
        if !list.iter().any(|s| s.name == spec.name) {
            list.push(spec);
        }
    };
    let mut sides: Vec<BattleSide> = Vec::new();
    for side in 0..2 {
        let mut pets_state = Vec::new();
        let mut team_pets = Vec::new();
        for slot in 0..6usize {
            let seed = &seeds[side][slot];
            let mut skills: Vec<BattleSkillSpec> = Vec::new();
            for id in &seed.skill_ids {
                match skill_specs.get(id) {
                    Some(sp) => {
                        let attack = seed.stats.as_ref().map(|s| s.attack).unwrap_or(0);
                        let magic_attack = seed
                            .stats
                            .as_ref()
                            .map(|s| s.magic_attack)
                            .unwrap_or(0);
                        let sp = sp
                            .hydrate_willpower_strike(attack, magic_attack)
                            .unwrap_or_else(|| sp.clone());
                        gather_skill(sp, &mut skills);
                    }
                    None => {
                        skills_missing_in_table += 1;
                        skills_missing_ids.insert(*id);
                    }
                }
            }
            if skills.is_empty() {
                // 兜底聚能（引擎动作回退需要至少一个技能；session_replay 同款）。
                skills.push(BattleSkillSpec {
                    id: "stub_gather".into(),
                    name: "聚能".into(),
                    r#type: "normal".into(),
                    category: "status".into(),
                    power: 0,
                    energy_cost: 0,
                    ..Default::default()
                });
            }
            let spec = BattlePetSpec {
                id: format!("s{side}p{slot}"),
                name: seed.name.clone(),
                // 属性：种子库形态表（confId → types）。空 = 未观测 ⇒ 中性。
                // 克制直接影响伤害与中毒/灼烧 tick（引擎 `type_resolver("poison", types)`）。
                types: if seed.types.is_empty() {
                    vec!["normal".into()]
                } else {
                    seed.types.clone()
                },
                level: if seed.level > 0 { seed.level } else { 60 },
                skills,
                ..Default::default()
            };
            let max_hp = if seed.hp_max > 0 { seed.hp_max } else { 100 };
            pets_state.push(PetBattleState::new(spec.clone(), slot as i32, max_hp, 10, 10));
            team_pets.push(spec);
        }
        let team = BattleTeamSpec {
            player_id: format!("side{side}"),
            player_name: format!("side{side}"),
            pets: team_pets,
            resonance_magic: None,
        };
        sides.push(BattleSide::new(team, pets_state));
    }
    let mut state = BattleState::new(sides);
    for (side, of) in first_on_field.iter().enumerate() {
        if let Some(slot) = of {
            if let Some(sd) = state.sides.get_mut(side) {
                sd.current_idx = *slot as usize;
            }
        }
    }
    let engine = BattleEngine::new(None, None, neutral_type_resolver);

    // ── 批 0（RM-ML-001）：决策样本导出（真值锚定状态，非引擎推演）────────────
    //
    // 口径（近似全部在输出/manifest 登记，L1-019）：
    // - 状态：每回合开始前由**协议真值**重建（HP/阵亡/在场 = replay_facts；能量 =
    //   0x1324 sync 的 `energy_after` 终值）。**不用引擎推演的回合态**——对拍基线
    //   仅 3.9%，把漂移状态当观测喂模型等于学错前提；
    // - 标签：`0x1322` 我方指令（player_uin 判定）→ 引擎 `skill_index` → `action_slot` v1；
    // - 候选：`LegalActionGenerator`（按重建态判能耗/存活；不建模眩晕/冷却）；
    // - 特征：`StateEncoder`（缺省 v5-312 对齐 ADR-137 真实局口径；`"encoder":"v8"` 切 3008）。
    let samples_cfg = req.get("samples").cloned().unwrap_or(serde_json::Value::Null);
    let samples_enabled = !samples_cfg.is_null();
    let samples_out = samples_cfg
        .get("out")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let use_v8 = samples_cfg
        .get("encoder")
        .and_then(|v| v.as_str())
        .map(|s| s == "v8")
        .unwrap_or(false);
    let emit_unlabeled = samples_cfg
        .get("emit_unlabeled")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let mut stats = SampleStats::default();
    stats.pool_cluster_unmapped = pool_cluster_unmapped;
    let mut sample_lines: Vec<String> = Vec::new();
    let mut sample_debug: Vec<String> = Vec::new();
    let session_id = dir
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("session")
        .to_string();

    // 结算码（我方视角）⇒ value_target：WIN*=1 / LOSE*=0 / 其它（逃跑等）=0.5 / 无 ⇒ 弃用。
    let mut settle_code: Option<u64> = None;
    for frame in &frames {
        if frame.msg_type != SETTLE_MSG {
            continue;
        }
        let roster = extract_battle_roster(&frame.proto, Some(SETTLE_MSG));
        if let Some(st) = roster.settle {
            settle_code = Some(st.result_code);
        }
        break;
    }
    let value_target: Option<f64> = settle_code.and_then(|c| {
        battle_result_name(c).map(|name| match name {
            "WIN" | "WIN_DEFEAT" | "WIN_CATCH" | "WIN_HP" => 1.0,
            "LOSE" | "LOSE_HP" => 0.0,
            _ => 0.5,
        })
    });

    // 我方指令 + 施放序列（回合移位诊断）+ 能量终值（按回合窗）。
    let mut my_cmds: BTreeMap<i32, MyCommand> = BTreeMap::new();
    // ADR-481 D2：0x1322 指令 caster 表（**双侧**）：(turn, skill_id) → [(player 侧, 原始实体 id)…]。
    // 供 et=1 施放行 actor 缺席时按协议事实回填（歧义/无命中不回填，消费侧判）。
    let mut declare_casters: BTreeMap<(i32, u64), Vec<(Option<usize>, u64)>> = BTreeMap::new();
    let mut declare_debug: Vec<serde_json::Value> = Vec::new();
    let mut perf_casts: BTreeMap<i32, Vec<u64>> = BTreeMap::new();
    let mut energy_by_turn: BTreeMap<i32, Vec<(u8, u8, u64)>> = BTreeMap::new();
    // 协议效果账（2026-12-01 注入批）：簇 → 效果id → 层数，按时序维护；每个回合帧
    // 收束点**先**拍「回合开始前」快照（给驱动器注入），再推进回合号。
    // 口径：毒减益(20070010) 换下清（switch from）；毒印(20070011/12) 队伍级不清；
    // 其余效果按协议 ADD/CHANGE 设值、REMOVE 清。
    let mut effects_before_turn: BTreeMap<i32, BTreeMap<u64, BTreeMap<u64, i32>>> = BTreeMap::new();
    // 队伍级印记（**最新写入**口径，覆盖全部可判定印记族：毒/湿/光合/星陨/减速/龙噬/
    // 荆棘/降灵/风起/蓄势/攻击/蓄电）：协议按簇下发印记，但语义是队伍级单值——各簇
    // 残值是不同时刻的陈旧快照（s060：401=11 写于 T26 / 403=9 写于 T25 / 405=1 写于
    // T14，同时共存于按簇账）。按帧序逐侧跟踪最新值，快照进 marks_before_turn；
    // 驱动器优先消费它（按簇路径只是旧包回退，max/last 都是猜）。
    let mut marks_fresh: [BTreeMap<u64, i32>; 2] = Default::default();
    let mut marks_before_turn: BTreeMap<i32, BTreeMap<u8, BTreeMap<u64, i32>>> = BTreeMap::new();
    // 回合开始前能量快照（A 档：协议权威覆盖）：ledger 按 (side, slot) 记最新 energy_after。
    let mut energy_before_turn: BTreeMap<i32, [Vec<Option<i32>>; 2]> = BTreeMap::new();
    // Gate 2：回合开始天气 + 技能回合态（冷却/蓄力）快照 —— 契约 additive 字段。
    let mut weather_before_turn: BTreeMap<i32, WeatherObs> = BTreeMap::new();
    let mut skill_states_before_turn: BTreeMap<i32, Vec<PetSkillRuntimeObs>> = BTreeMap::new();
    // ADR-565：选择技能暗分支的协议瞬态效果（21080114「仅精灵威力+100」）——
    // 在 cast 同一帧下发后立即消失（left_round=0）；按 (turn, side, slot) 记下，
    // 供动作记录携带 skill_choice=dark（下注暗分支 +100 威力等）。
    let mut dark_choice_slots: BTreeMap<(i32, usize, u8), ()> = BTreeMap::new();
    {
        let mut cur: i32 = 0;
        let mut effect_ledger: BTreeMap<u64, BTreeMap<u64, i32>> = BTreeMap::new();
        let mut energy_ledger: [Vec<Option<i32>>; 2] = [vec![None; 6], vec![None; 6]];
        // 当前天气（0x1316 初始化 + perform f29 变化）；当前技能回合态（lineup + 回合帧最新）。
        let mut weather_current: Option<WeatherObs> = None;
        let mut skill_rows_current: Vec<PetSkillRuntimeObs> = Vec::new();
        for frame in &frames {
            match frame.msg_type {
                LINEUP_MSG => {
                    // 开局天气（f13/f19）与 lineup dynamicSkills（turn1 冷却覆盖）。
                    let scan = extract_pet_buffs(&frame.proto, Some(LINEUP_MSG));
                    if let Some(w) = scan.weather {
                        let key = w
                            .key
                            .map(str::to_string)
                            .unwrap_or_else(|| weather_obs_from_id(w.weather_id, w.expire_round).key);
                        weather_current = Some(WeatherObs {
                            key,
                            expire_round: w.expire_round.map(|v| v as i64),
                        });
                    }
                    let lu = extract_lineup_creatures(&frame.proto, Some(LINEUP_MSG));
                    let lineup_rows: Vec<PetSkillRuntimeObs> = lu
                        .my
                        .iter()
                        .chain(lu.enemy.iter())
                        .filter_map(|pet| {
                            skill_runtime_row_from_creature(
                                pet,
                                &clusters,
                                &entities,
                                &skill_specs,
                            )
                        })
                        .collect();
                    merge_skill_runtime_rows(&mut skill_rows_current, lineup_rows);
                }
                TURN_MSG_TYPE => {
                    // 回合帧携带当前回合开始时的 dynamicSkills（先并入再拍快照）。
                    let rc = extract_round_creatures_including_unnamed(
                        &frame.proto,
                        Some(TURN_MSG_TYPE),
                    );
                    let turn_rows: Vec<PetSkillRuntimeObs> = rc
                        .my_on_field
                        .iter()
                        .chain(rc.enemy.iter())
                        .filter_map(|pet| {
                            skill_runtime_row_from_creature(
                                pet,
                                &clusters,
                                &entities,
                                &skill_specs,
                            )
                        })
                        .collect();
                    merge_skill_runtime_rows(&mut skill_rows_current, turn_rows);
                    let obs = extract_turn_observation(&frame.proto, Some(TURN_MSG_TYPE));
                    if let Some(t) = obs.turn {
                        let t = t as i32;
                        if t > cur {
                            effects_before_turn.entry(t).or_insert_with(|| effect_ledger.clone());
                            marks_before_turn.entry(t).or_insert_with(|| {
                                (0..2)
                                    .map(|side| (side as u8, marks_fresh[side].clone()))
                                    .collect()
                            });
                            energy_before_turn.entry(t).or_insert_with(|| energy_ledger.clone());
                            if let Some(weather) = weather_current.clone() {
                                weather_before_turn.entry(t).or_insert(weather);
                            }
                            if !skill_rows_current.is_empty() {
                                skill_states_before_turn.insert(t, skill_rows_current.clone());
                            }
                            cur = t;
                        } else if t == cur && !skill_rows_current.is_empty() {
                            // ADR-560：同回合可能存在多帧 0x131a（如 T18 先发旧号位
                            // seq782、传动/状态更新后 seq808 为当回合有效号位）；
                            // 技能回合态取同回合**最后一帧**（与 hp/hpMax last-wins 同口径）。
                            skill_states_before_turn.insert(t, skill_rows_current.clone());
                        }
                    }
                }
                PERFORM_MSG_TYPE => {
                    for ev in extract_perform_events(&frame.proto, Some(PERFORM_MSG_TYPE)) {
                        if let Some(w) = &ev.weather {
                            weather_current = Some(weather_obs_from_id(w.weather_id, w.expire_round));
                        }
                        if ev.event_type == 1 {
                            if let Some(sid) = ev.skill_id {
                                perf_casts.entry(cur.max(1)).or_default().push(sid);
                            }
                            if debug_samples && seed_debug.len() < 90 {
                                seed_debug.push(format!(
                                    "perf T{} actor_slot={:?} actor_side={:?} skill={:?}",
                                    cur.max(1),
                                    ev.actor_slot,
                                    ev.actor_side,
                                    ev.skill_id
                                ));
                            }
                        }
                        // 效果账：et=2/3/10 效果行（change_type 1/2 设值、3 清）。
                        if let Some(effect) = &ev.effect {
                            if let Some(target) = effect.target {
                                let eid = effect.effect_id;
                                // 21080114 = 通用暗分支瞬态「仅精灵威力+100」；
                                // 21080290 = 应对！友谊满溢的暗分支瞬态「本次技能威力+100%」
                                // （skill_result cm6；319797 T14 观测 167 vs 引擎 83——旧只认
                                // 21080114 ⇒ 动作无 choice 信息、默认明分支漏 +100%）。
                                if (eid == 21080114 || eid == 21080290) && effect.change_type != Some(3) {
                                    if let Some((side, slot)) = clusters.get(&target).copied() {
                                        dark_choice_slots.insert((cur.max(1), side, slot), ());
                                    }
                                }
                                // 效果快照 = 回合开始时的持续效果。`left_round == 0`
                                // 是**当前行动瞬态**（如 20231140 威力提升50%、21080114
                                // 下注威力）——协议常不补 REMOVE，若写入账本会被后续每回合
                                // 重复注入（已实证：20231140 残留使 Table2 精确组 150→137）。
                                let transient = effect
                                    .buff
                                    .as_ref()
                                    .and_then(|b| b.left_round)
                                    == Some(0);
                                // 队伍级印记：逐侧跟踪最新写入（簇只用于判侧，不承载值）。
                                if battle_core::protocol_effects::protocol_mark_type(eid).is_some() {
                                    if let Some((side, _)) = clusters.get(&target) {
                                        match effect.change_type {
                                            Some(1) | Some(2) => {
                                                if transient {
                                                    marks_fresh[*side as usize].remove(&eid);
                                                } else {
                                                    let stacks = effect
                                                        .buff
                                                        .as_ref()
                                                        .map(|b| b.stacks as i32)
                                                        .unwrap_or(1);
                                                    marks_fresh[*side as usize].insert(eid, stacks);
                                                }
                                            }
                                            Some(3) => {
                                                marks_fresh[*side as usize].remove(&eid);
                                            }
                                            _ => {}
                                        }
                                    }
                                }
                                match effect.change_type {
                                    Some(1) | Some(2) => {
                                        if transient {
                                            if let Some(m) = effect_ledger.get_mut(&target) {
                                                m.remove(&eid);
                                            }
                                        } else {
                                            let stacks = effect
                                                .buff
                                                .as_ref()
                                                .map(|b| b.stacks as i32)
                                                .unwrap_or(1);
                                            effect_ledger.entry(target).or_default().insert(eid, stacks);
                                        }
                                    }
                                    Some(3) => {
                                        if let Some(m) = effect_ledger.get_mut(&target) {
                                            m.remove(&eid);
                                        }
                                    }
                                    _ => {}
                                }
                            }
                        }
                        // 换人（et=13）：毒减益换下清；毒印队伍级不清。
                        if ev.event_type == 13 {
                            if let Some(change) = &ev.change {
                                if let Some(from) = change.from_cluster {
                                    if let Some(m) = effect_ledger.get_mut(&from) {
                                        m.remove(&20070010);
                                    }
                                }
                            }
                        }
                        for s in &ev.sync {
                            let (Some(target), Some(e)) = (s.target, s.energy_after) else {
                                continue;
                            };
                            // 同动作装配：侧别单源 = roster cluster 映射，不按簇号段位推断。
                            let slot = clusters.get(&target).map(|(s, sl)| (*s as u8, *sl));
                            if let Some((side, slot)) = slot {
                                energy_by_turn
                                    .entry(cur.max(1))
                                    .or_default()
                                    .push((side, slot, e));
                                if let Some(cell) = energy_ledger[side as usize].get_mut(slot as usize) {
                                    *cell = Some(e as i32);
                                }
                            }
                        }
                    }
                }
                ACTION_DECLARE_MSG_TYPE => {
                    let Some(a) =
                        extract_battle_action(&frame.proto, Some(ACTION_DECLARE_MSG_TYPE))
                    else {
                        continue;
                    };
                    stats.cmds_total += 1;
                    if a.sync_empty {
                        stats.cmds_sync_empty += 1;
                        continue;
                    }
                    if a.incomplete {
                        stats.cmds_incomplete += 1;
                        continue;
                    }
                    // 回合归属：指令在上一回合收束帧之后、本回合执行帧之前 ⇒ cur+1。
                    let turn = cur.max(0) + 1;
                    // ADR-481 D2：双侧 caster 入表（原样实体 id；侧/槽位在消费侧按
                    // roster cluster 映射解析，查不到再落数值假设）。
                    if declare_debug.len() < 24 {
                        declare_debug.push(serde_json::json!({
                            "turn": turn,
                            "skill_id": a.skill_id,
                            "caster": a.caster_pet_id,
                            "special": a.special.clone(),
                            "change_in": a.change_in_pet_id,
                            "player": a.player_uin,
                        }));
                    }
                    if let Some(sid) = a.skill_id {
                        let side_from_player = match (my_player, a.player_uin) {
                            (Some(mp), Some(u)) => Some(if u == mp { 0usize } else { 1usize }),
                            _ => None,
                        };
                        if let Some(caster) = a.caster_pet_id {
                            declare_casters
                                .entry((turn, sid))
                                .or_default()
                                .push((side_from_player, caster));
                        }
                    }
                    match (my_player, a.player_uin) {
                        (Some(mp), Some(u)) if u == mp => {}
                        (Some(_), Some(_)) => {
                            stats.cmds_other_side += 1;
                            continue;
                        }
                        _ => {
                            stats.cmds_side_unknown += 1;
                            continue;
                        }
                    }
                    if my_cmds.contains_key(&turn) {
                        stats.cmds_dup_turn += 1;
                    }
                    my_cmds.insert(
                        turn,
                        MyCommand {
                            skill_id: a.skill_id,
                            special: a.special.clone(),
                            change_in: a.change_in_pet_id,
                            caster: a.caster_pet_id,
                        },
                    );
                }
                _ => {}
            }
        }
    }
    if std::env::var("LOY_PROBE_DEBUG_EFFECTS").is_ok() {
        eprintln!(
            "[effects] snapshots={} last_snapshot_clusters={}",
            effects_before_turn.len(),
            effects_before_turn
                .values()
                .next_back()
                .map(|m| m.len())
                .unwrap_or(0)
        );
    }
    // 移位诊断：技能标签在「cur+1」与「cur」两个假设下能否命中同回合施放序列。
    for (turn, cmd) in &my_cmds {
        if let Some(sid) = cmd.skill_id {
            let h1 = perf_casts.get(turn).is_some_and(|v| v.contains(&sid));
            let h0 = perf_casts
                .get(&(*turn - 1))
                .is_some_and(|v| v.contains(&sid));
            if h1 {
                stats.shift_h1_match += 1;
            } else if h0 {
                stats.shift_h0_only += 1;
            } else {
                stats.shift_unmatched += 1;
            }
        }
    }
    // 真值锚定状态（与引擎推演的 `state` 分离：样本只读它）。
    let mut truth_state = state.clone();
    // 样本态技能面 = **可选面**：携带 4 技（顺序即 runtime 槽序）+ 观测施放学到的号位/
    // 变体技，截断到槽位表上界 8。回放用的「携带 ∪ 全量学习池」并集**不用于样本**
    // （池是学习面，不是玩家可选面；并集会让 40 技挤进同一只宠）。
    if samples_enabled {
        for side_idx in 0..2usize {
            for slot in 0..6usize {
                let seed = &seeds[side_idx][slot];
                let mut ids: Vec<u64> = Vec::new();
                for id in seed.equipped.iter().chain(seed.observed.iter()) {
                    if !ids.contains(id) {
                        ids.push(*id);
                    }
                }
                let mut skills: Vec<BattleSkillSpec> = Vec::new();
                for id in &ids {
                    match skill_specs.get(id) {
                        Some(sp) => {
                            if !skills.iter().any(|s| s.name == sp.name) {
                                skills.push(sp.clone());
                            }
                        }
                        None => stats.skills_missing_in_table_face += 1,
                    }
                }
                if skills.len() > 8 {
                    skills.truncate(8);
                    stats.face_truncated_pets += 1;
                }
                if skills.is_empty() {
                    stats.face_empty_pets += 1;
                    continue;
                }
                if let Some(pet) = truth_state
                    .sides
                    .get_mut(side_idx)
                    .and_then(|sd| sd.pets.get_mut(slot))
                {
                    pet.spec.skills = skills;
                }
            }
        }
    }

    // ADR-565：用协议技能状态行里最早的号位（f25 slot 1..=4）确定携带四技的
    // **初始号位序**。event35 skill_bar 的 pos 在部分对局是中途/传动后快照（同一只
    // 果实立方人各局排序不同），会把钢铁洪流初始位置放错；skillStates 最早一次出现
    // 的号位才是战斗开始布局（钢铁洪流初始 3 号位 → 首回合 1.8 传动 2 格到 1 号位
    // 触发 +90）。缺号位不猜，按现有顺序补空位。
    let mut initial_slots: BTreeMap<(usize, u8), BTreeMap<i32, u64>> = BTreeMap::new();
    for rows in skill_states_before_turn.values() {
        for row in rows {
            let key = (row.side as usize, row.slot);
            let entry = initial_slots.entry(key).or_default();
            for s in &row.skills {
                if let (Some(pos), Some(id)) = (s.slot, s.skill_id) {
                    if (1..=4).contains(&pos) {
                        entry.entry(pos).or_insert(id);
                    }
                }
            }
        }
    }
    for ((side, slot), by_pos) in &initial_slots {
        if by_pos.is_empty() {
            continue;
        }
        let Some(seed) = seeds
            .get_mut(*side)
            .and_then(|row| row.get_mut(*slot as usize))
        else {
            continue;
        };
        let mut bar: Vec<Option<u64>> = vec![None; 4];
        for (pos, id) in by_pos {
            if (1..=4).contains(pos) {
                bar[(*pos - 1) as usize] = Some(*id);
            }
        }
        let used: std::collections::BTreeSet<u64> = bar.iter().flatten().copied().collect();
        let mut fill = seed
            .skill_ids
            .iter()
            .copied()
            .filter(|id| !used.contains(id))
            .collect::<Vec<_>>()
            .into_iter();
        for cell in bar.iter_mut() {
            if cell.is_none() {
                if let Some(id) = fill.next() {
                    *cell = Some(id);
                }
            }
        }
        let mut ordered: Vec<u64> = bar.into_iter().flatten().collect();
        for id in &seed.skill_ids {
            if !ordered.contains(id) {
                ordered.push(*id);
            }
        }
        seed.skill_ids = ordered;
    }

    // ── 动作流：0x1324 et=1 施放 / et=13 换人，按回合窗聚合 ────────────────
    let mut actions_by_turn: ActionsByTurn = BTreeMap::new();
    let mut side_fallback_numeric: u64 = 0;
    let mut trait_cast_rows: u64 = 0;
    // ADR-565：协议特性触发伪技能（et=1 id<1M，如 280016 超级电池）是「该精灵本场
    // 实际特性」的直接协议事实；形态映射表（conf_id→trait）在部分形态升级/首领化
    // 上给的是基础特性（爵士鹿 3359 蓄电池 vs 实战 280016 超级电池、鼓气 vs 三鼓
    // 作气等 26 只）。按观测触发名覆盖 seed.trait_name，避免引擎用错特性/层数键。
    let mut observed_traits: BTreeMap<(usize, u8), String> = BTreeMap::new();
    let trait_registry = battle_core::abilities::TraitRegistry::default_registry();
    let mut cur_turn: i32 = 0;
    let mut unhandled_switch = 0u64;
    let mut unknown_actor = 0u64;
    // ADR-481 D2：经 0x1322 指令 caster 回填 actor 的行数（协议事实回填，非推断）。
    let mut actor_recovered_from_cmd = 0u64;
    // ADR-481 D5：观测到愿力冲击施放但引擎未授予 wish 槽（共鸣状态漂移）的行数。
    let mut wish_not_granted = 0u64;
    // ADR-481 定因诊断：actor 双缺被丢弃的行（turn, skill_id）。
    let mut unknown_actor_rows: Vec<serde_json::Value> = Vec::new();
    let mut mapped_rows: Vec<serde_json::Value> = Vec::new();
    for frame in &frames {
        let payload = frame.proto.as_slice();
        match frame.msg_type {
            TURN_MSG_TYPE => {
                let obs = extract_turn_observation(payload, Some(TURN_MSG_TYPE));
                if let Some(t) = obs.turn {
                    cur_turn = cur_turn.max(t as i32);
                }
            }
            PERFORM_MSG_TYPE => {
                for ev in extract_perform_events(payload, Some(PERFORM_MSG_TYPE)) {
                    if ev.event_type == 1 {
                        let Some(skill_id) = ev.skill_id else { continue };
                        // 特性触发行（et=1 也会发：id 为 6 位 trait_id，如 200204 侵蚀）不是技能施放，
                        // 跳过——否则会抢占「同回合第一条动作」导致真技能映射不到（s060 T31 根因）。
                        if skill_id < 1_000_000 {
                            trait_cast_rows += 1;
                            if let Some((side, slot)) =
                                ev.actor_slot.and_then(|c| clusters.get(&c).copied())
                            {
                                let name = skill_specs
                                    .get(&skill_id)
                                    .map(|s| s.name.clone())
                                    .or_else(|| {
                                        protocol_wire::skill_names_extra_generated::skill_name_extra(
                                            skill_id as u32,
                                        )
                                        .map(str::to_string)
                                    });
                                if let Some(name) = name {
                                    if trait_registry.resolve(&name).is_some() {
                                        observed_traits
                                            .entry((side, slot))
                                            .or_insert(name);
                                    }
                                }
                            }
                            continue;
                        }
                        // actor_slot：1..6=我方槽 / 401..406=敌方槽（F-80 口径）。
                        // 侧别单源 = roster 的 cluster 映射（0x1316 分组 + 0x131a my_on_field 判我方）。
                        // **禁止**按「簇号 < 400 = 我方」推断——ADR-409 实证每局不固定；
                        // 此处旧实现正是该假设，s005 等局动作被整体装到对侧。
                        // 映射查不到（roster 缺席 / 额外簇）才回落数值假设并计数。
                        let side = match ev.actor_slot.and_then(|c| clusters.get(&c).copied()) {
                            Some((side, slot)) => Some((side, slot)),
                            None => match ev.actor_slot {
                                Some(s @ 1..=6) => {
                                    side_fallback_numeric += 1;
                                    Some((0usize, (s - 1) as u8))
                                }
                                Some(s @ 401..=406) => {
                                    side_fallback_numeric += 1;
                                    Some((1usize, (s - 401) as u8))
                                }
                                // actor_slot 缺席时按 actor_side（1/401）判侧、槽位未知。
                                _ => match ev.actor_side {
                                    Some(1) => Some((0usize, u8::MAX)),
                                    Some(401) => Some((1usize, u8::MAX)),
                                    _ => None,
                                },
                            },
                        };
                        // ADR-481 D2：actor 缺席/槽位未知时用 0x1322 指令流同回合同
                        // skill_id 的记录回填（协议事实：侧=player_uin、槽=实体 id 映射；
                        // 同技能多记录=歧义不回填；禁止按「技能在谁的面上」推断 actor）。
                        // 匹配窗含 cur/cur+1 两个回合假设（移位未决，见 D5 开放项）。
                        let declared: Option<(usize, u8)> = [cur_turn.max(1), cur_turn.max(1) + 1]
                            .iter()
                            .find_map(|t| {
                                let v = declare_casters.get(&(*t, skill_id))?;
                                let uniq: std::collections::BTreeSet<_> =
                                    v.iter().copied().collect();
                                if uniq.len() != 1 {
                                    return None;
                                }
                                let (pside, caster) = *uniq.iter().next().unwrap();
                                let mapped = clusters.get(&caster).copied().or_else(|| match caster {
                                    x @ 1..=6 => Some((0usize, (x - 1) as u8)),
                                    x @ 401..=406 => Some((1usize, (x - 401) as u8)),
                                    _ => None,
                                });
                                let side = pside.or_else(|| mapped.map(|(s, _)| s))?;
                                let slot = mapped.map(|(_, s)| s).unwrap_or(u8::MAX);
                                Some((side, slot))
                            });
                        match side {
                            Some((side, slot)) => {
                                if mapped_rows.len() < 24 {
                                    mapped_rows.push(serde_json::json!({
                                        "turn": cur_turn.max(1),
                                        "skill_id": skill_id,
                                        "side": side,
                                        "slot": (slot != u8::MAX).then_some(slot),
                                    }));
                                }
                                let mut actor_slot = (slot != u8::MAX).then_some(slot);
                                if actor_slot.is_none() {
                                    if let Some((d_side, d_slot)) = declared {
                                        if d_side == side && d_slot != u8::MAX {
                                            actor_slot = Some(d_slot);
                                            actor_recovered_from_cmd += 1;
                                        }
                                    }
                                }
                                actions_by_turn
                                    .entry(cur_turn.max(1))
                                    .or_default()[side]
                                    .push((side, Observed::Cast { skill_id, actor_slot }));
                            }
                            None => {
                                // D2b：槽位不可解析（供给/召唤额外簇 caster=7/9 等）时，
                                // declared 仍可能以 player 侧 + 槽位未知的形式命中——
                                // 槽位沿用「actor_slot None ⇒ 当前宠」既有约定（与
                                // actor_side 兜底同形，不算猜槽）。
                                match declared {
                                    Some((side, slot)) => {
                                        actor_recovered_from_cmd += 1;
                                        let actor_slot = (slot != u8::MAX).then_some(slot);
                                        actions_by_turn
                                            .entry(cur_turn.max(1))
                                            .or_default()[side]
                                            .push((
                                                side,
                                                Observed::Cast { skill_id, actor_slot },
                                            ));
                                    }
                                    None => {
                                        unknown_actor += 1;
                                        if unknown_actor_rows.len() < 24 {
                                            unknown_actor_rows.push(serde_json::json!({
                                                "turn": cur_turn.max(1),
                                                "skill_id": skill_id,
                                            }));
                                        }
                                    }
                                }
                            }
                        }
                    } else if ev.event_type == 13 {
                        let Some(change) = &ev.change else { continue };
                        let to = change
                            .to_cluster
                            .and_then(|c| clusters.get(&c).copied());
                        match to {
                            Some((side, slot)) => {
                                actions_by_turn
                                    .entry(cur_turn.max(1))
                                    .or_default()[side]
                                    .push((side, Observed::Switch { to_slot: slot, actor_slot: None }));
                            }
                            None => unhandled_switch += 1,
                        }
                    }
                }
            }
            _ => {}
        }
    }

    // ADR-565：应用观测特性触发名覆盖（只改与 seed 不同的；未知/未注册不覆盖）。
    for ((side, slot), name) in &observed_traits {
        if let Some(seed) = seeds
            .get_mut(*side)
            .and_then(|row| row.get_mut(*slot as usize))
        {
            if seed.trait_name.as_deref() != Some(name.as_str()) {
                seed.trait_name = Some(name.clone());
                seed.trait_uid = form_traits
                    .values()
                    .find(|info| info.trait_name.as_deref() == Some(name.as_str()))
                    .and_then(|info| info.trait_uid.clone());
            }
        }
    }

    // ── 驱动 + 对拍（facts.turns 按回合升序；观测 N = 第 N 回合收束后） ──────
    let mut fallback_actions = 0u64;
    let mut skill_missing = 0u64;
    let mut turns_compared = 0u64;
    let mut full_match = 0u64;
    let mut hp_match = 0u64;
    let mut hp_total = 0u64;
    let mut hp_drift_abs: i64 = 0;
    let mut of_match = 0u64;
    let mut of_total = 0u64;
    let mut deaths_match_turns = 0u64;
    let mut truth_dead: std::collections::BTreeSet<(u8, u8)> = Default::default();
    let mut examples: Vec<String> = Vec::new();
    // ADR-434 T1：本回合实际喂给引擎的动作（bundle 的 input 侧）与采集窗口原点。
    let mut fed_actions: BTreeMap<i32, [Option<FedAction>; 2]> = BTreeMap::new();
    let capture_started_mid_game = facts.turns().first().map(|f| f.turn > 1).unwrap_or(false);
    // ADR-434 T2：锚定与前序回合、首分叉（整体 + 分域）。
    let mut prev_fact: Option<&TurnFact> = None;
    let mut initial_anchor: Option<serde_json::Value> = None;
    let mut first_overall: Option<serde_json::Value> = None;
    let mut first_by_domain: BTreeMap<&'static str, serde_json::Value> = BTreeMap::new();

    let fallback_action = |state: &BattleState, side: usize| -> BattleAction {
        let pet = state.sides[side]
            .pets
            .get(state.sides[side].current_idx)
            .cloned()
            .unwrap_or_default();
        let skills = &pet.spec.skills;
        for (i, s) in skills.iter().enumerate() {
            if (s.category == "physical" || s.category == "magical") && pet.energy >= s.energy_cost {
                return BattleAction::UseSkill { skill_index: i, use_resonance: false, skill_choice: None };
            }
        }
        let idx = skills
            .iter()
            .position(|s| s.name == "聚能")
            .unwrap_or(skills.len().saturating_sub(1));
        BattleAction::UseSkill { skill_index: idx, use_resonance: false, skill_choice: None }
    };

    let mut miss_examples: Vec<String> = Vec::new();
    let mut skill_face_learned: u64 = 0;
    let mut miss_out_of_table: u64 = 0;
    let mut miss_out_of_table_ids: std::collections::BTreeSet<u64> = Default::default();
    let mut miss_no_pet: u64 = 0;
    let mut miss_after_learn: u64 = 0;
    let mut miss_in_face_unmapped: u64 = 0;
    // ── 应对变体归一（ADR-434 · 2026-12-01）：协议施放行可能下发变体 id（显示名带
    // 「应对！」前缀，= 基础 id + 1 的配对族）。此前直接查 specs 查不到 ⇒ 整回合兜底
    // ⇒ input_complete=false ⇒ 回合失去计数域判定资格（s060 T31「应对！防御」实证，
    // 全语料 279 次变体施放 / 78 局）。归一口径 = alias policy ④：显示按游戏原名，
    // 归属归一到基础技能。路由顺序：
    //   ① 变体名剥前缀后按名**唯一**命中 specs（60/66 覆盖；引擎效果本就按名分发）；
    //   ② counterPairs 的 id 配对（重名行如 铁蒺藜/相位移动 各 2 行时名字路由不可用）；
    // 两者都不中 ⇒ 维持原 miss 计数（愿力冲击 7700xxx 族表外，登记不猜）。
    // 应对成功语义不在此注入：引擎 `check_counter_success` 按技能对自行推导，分歧会
    // 显现在 explain_hit_count 的 counter_override 通道（可归因）。
    let specs_by_name: BTreeMap<&str, Vec<&BattleSkillSpec>> = {
        let mut m: BTreeMap<&str, Vec<&BattleSkillSpec>> = BTreeMap::new();
        for sp in skill_specs.values() {
            m.entry(sp.name.as_str()).or_default().push(sp);
        }
        m
    };
    let counter_pairs = load_counter_pairs(None);
    // SKILL_CONF 名字基线（policy ①）：id 在基线里有**非**「应对！」名 ⇒ 它不是变体
    // （防陈旧回填名误判：7090430 回填「应对！冰点」vs 基线「冷凝」——按基线是表外
    // 基础技，走 miss 计数，不猜成 冰点 的变体）。
    let alias_names = load_alias_names(None);
    // Cell：闭包内累加、闭包外读取（避免 FnMut 互斥借用挡住输出 JSON）。
    let counter_variant_mapped = std::cell::Cell::new(0u64);
    let resolve_cast_spec = |skill_id: u64| -> Option<&BattleSkillSpec> {
        if let Some(sp) = skill_specs.get(&skill_id) {
            return Some(sp);
        }
        // ① 名字路由：变体显示名剥「应对！」前缀 ⇒ 基础名，唯一命中才用。
        // 前置守卫：SKILL_CONF 基线已给这个 id 一个非变体名 ⇒ 回填名陈旧，不路由。
        let baseline_conflict = alias_names
            .get(&skill_id)
            .is_some_and(|n| !n.starts_with(BattleSkillSpec::COUNTER_SKILL_PREFIX));
        if !baseline_conflict {
            if let Some(name) = protocol_wire::skill_names_extra_generated::skill_name_extra(skill_id as u32) {
                if let Some(base) = name.strip_prefix(BattleSkillSpec::COUNTER_SKILL_PREFIX) {
                    if let Some(hits) = specs_by_name.get(base) {
                        if hits.len() == 1 {
                            counter_variant_mapped.set(counter_variant_mapped.get() + 1);
                            return Some(hits[0]);
                        }
                    }
                }
            }
        }
        // ② counterPairs id 路由。
        if let Some(base_id) = counter_pairs.get(&skill_id) {
            if let Some(sp) = skill_specs.get(base_id) {
                counter_variant_mapped.set(counter_variant_mapped.get() + 1);
                return Some(sp);
            }
        }
        None
    };

    let mut observed_to_action = |state: &mut BattleState, side: usize, obs: &Observed,
                              miss_examples: &mut Vec<String>, turn: i32| -> Option<BattleAction> {
        match obs {
            Observed::Cast { skill_id, .. } => {
                let cur = state.sides[side].current_idx;
                if state.sides.get(side).and_then(|sd| sd.pets.get(cur)).is_none() {
                    return None;
                }
                let Some(sp) = resolve_cast_spec(*skill_id) else {
                    if miss_examples.len() < 3 {
                        miss_examples.push(format!("T{turn} 表外技能 {skill_id}"));
                    }
                    return None;
                };
                // 愿力冲击协议 id 族（770000x/770010x）官方表 category=status；
                // 观测到施放即证据 ⇒ 按表内系别/ID族 + 当前宠双攻构造 willpower_strike
                // 并入面（离线回放诊断；不改产品运行时）。
                let wish_name = "愿力冲击";
                let is_wish = BattleSkillSpec::is_willpower_strike_display_name(&sp.name);
                let name = if is_wish {
                    wish_name.to_string()
                } else {
                    sp.name.clone()
                };
                if is_wish {
                    let element = if !sp.r#type.trim().is_empty() {
                        Some(sp.r#type.clone())
                    } else {
                        BattleSkillSpec::willpower_element_from_id(*skill_id).map(str::to_string)
                    };
                    if let (Some(element), Some(pet)) = (
                        element,
                        state
                            .sides
                            .get_mut(side)
                            .and_then(|sd| sd.pets.get_mut(cur)),
                    ) {
                        if !pet.spec.skills.iter().any(|s| s.name == wish_name) {
                            let wish = BattleSkillSpec::willpower_strike(
                                format!("skill_{skill_id}"),
                                &element,
                                pet.spec.stats.attack,
                                pet.spec.stats.magic_attack,
                            );
                            pet.spec.skills.push(wish);
                        }
                    }
                }
                // ADR-481 D5：索引空间 = 引擎行动技能面 `runtime_skills_for_side`
                // （携带面/覆写面 + 授予 + 愿力冲击虚拟末位）——与 resolve_skill_at /
                // LegalActionGenerator 同空间。此前按 `spec.skills` 定位：覆写面
                // （过山车/隐藏条款覆写）短于 spec 面时索引错位、执行期越界 panic。
                let face = battle_core::engine::runtime_skills_for_side(state, side);
                match face.iter().position(|s| s.name == name) {
                    Some(i) => Some(BattleAction::UseSkill { skill_index: i, use_resonance: false, skill_choice: None }),
                    None => {
                        if name == wish_name {
                            wish_not_granted += 1;
                        }
                        if miss_examples.len() < 3 {
                            miss_examples.push(format!(
                                "T{turn} side{side} cur{cur} 技能[{}]不在行动面[{}]",
                                name,
                                face.iter().map(|s| s.name.as_str()).collect::<Vec<_>>().join(",")
                            ));
                        }
                        None
                    }
                }
            }
            Observed::Switch { to_slot, .. } => Some(BattleAction::SwitchPet {
                pet_index: *to_slot as usize,
                use_resonance: false,
            }),
        }
    };

    for fact in facts.turns() {
        let turn = fact.turn;
        // 锚定用的「上一回合」必须在任何 continue 之前固定（样本分支里的 continue 不得吃掉）。
        let previous = prev_fact;
        prev_fact = Some(fact);

        // ── 双视角 744 专用：每回合开始前（truth_state 尚未应用本回合结果）导出双方
        //    StateEncoder 312 维特征（无命令/无标签；供双视角语料专用状态编码入口）──
        if samples_enabled && emit_unlabeled {
            for side_idx in 0..2usize {
                let features = if use_v8 {
                    StateEncoder.encode(&truth_state, side_idx)
                } else {
                    StateEncoder.encode_snapshot_v5(&truth_state, side_idx)
                };
                let mut raw = Vec::with_capacity(features.len() * 8);
                for f in &features {
                    raw.extend_from_slice(&f.to_bits().to_le_bytes());
                }
                let row = serde_json::json!({
                    "schema_version": "replay_state_feature/v1",
                    "session_id": session_id,
                    "turn_no": turn,
                    "side_idx": side_idx,
                    "state_fingerprint": format!("{:016x}", fnv1a(&raw)),
                    "features": features,
                    "encoder_version": if use_v8 { "v8-3008-rust" } else { "v5-312-rust" },
                });
                sample_lines.push(serde_json::to_string(&row).unwrap_or_default());
                stats.emitted += 1;
            }
        }

        // ── 决策样本：本回合**开始前**的真值锚定状态（先发样本，再应用本回合结果）──
        if samples_enabled {
            stats.turns += 1;
            match (my_cmds.get(&turn).cloned(), value_target) {
                (None, _) => stats.drop_no_command += 1,
                (Some(_), None) => stats.drop_no_value += 1,
                (Some(cmd), Some(vt)) => {
                    // 施放者槽位：`caster_pet_id` 与 0x1324 `actor_slot` **同一空间**
                    // （1..6=我方槽 / 401..406=敌方槽 / 其它=供给·召唤类额外槽）。
                    // 取证：T13/T14 的 perform et=1 actor_slot=9 与 0x1322 caster=9 同值。
                    // 额外槽不在 6 槽阵容内 ⇒ 弃用并计数（不猜映射）。
                    let actor_slot = match cmd.caster {
                        Some(c @ 1..=6) => {
                            stats.caster_from_slot += 1;
                            Some((c - 1) as usize)
                        }
                        Some(c @ 401..=406) => {
                            stats.caster_enemy_slot += 1;
                            let _ = c;
                            None
                        }
                        Some(_) => {
                            stats.caster_extra_slot += 1;
                            None
                        }
                        None => {
                            stats.caster_absent += 1;
                            None
                        }
                    };
                    let cur_idx = match actor_slot {
                        Some(s) => s,
                        None => {
                            stats.caster_fallback_current += 1;
                            truth_state.sides[0].current_idx
                        }
                    };
                    let pet_skills: Vec<BattleSkillSpec> = truth_state
                        .sides
                        .get(0)
                        .and_then(|sd| sd.pets.get(cur_idx))
                        .map(|p| p.spec.skills.clone())
                        .unwrap_or_default();
                    if debug_samples && sample_debug.len() < 24 {
                        let face: Vec<&str> =
                            pet_skills.iter().take(8).map(|s| s.name.as_str()).collect();
                        let hit = cmd.skill_id.map(|sid| {
                            pet_skills.iter().any(|s| s.id == format!("skill_{sid}"))
                        });
                        // 该技能在**全队**哪个槽的面上（定位 caster 映射是否错位）。
                        let holders: Vec<String> = cmd
                            .skill_id
                            .map(|sid| {
                                let want = format!("skill_{sid}");
                                let mut v = Vec::new();
                                for si in 0..2usize {
                                    if let Some(sd) = truth_state.sides.get(si) {
                                        for (pi, p) in sd.pets.iter().enumerate() {
                                            if p.spec.skills.iter().any(|s| s.id == want) {
                                                v.push(format!("s{si}p{pi}"));
                                            }
                                        }
                                    }
                                }
                                v
                            })
                            .unwrap_or_default();
                        sample_debug.push(format!(
                            "T{turn} caster={:?} actor={cur_idx} skill={:?} face_size={} id_hit={hit:?} holders={holders:?} face={face:?}",
                            cmd.caster,
                            cmd.skill_id,
                            pet_skills.len()
                        ));
                    }
                    let mut chosen: Option<BattleAction> = None;
                    let mut drop: Option<&'static str> = None;
                    if let Some(sid) = cmd.skill_id {
                        let by_id = pet_skills
                            .iter()
                            .position(|s| s.id == format!("skill_{sid}"));
                        let by_name = by_id.or_else(|| {
                            skill_specs.get(&sid).and_then(|sp| {
                                pet_skills.iter().position(|s| s.name == sp.name)
                            })
                        });
                        match by_name {
                            Some(i) => {
                                chosen = Some(BattleAction::UseSkill {
                                    skill_index: i,
                                    use_resonance: false,
                                    skill_choice: None,
                                })
                            }
                            None => drop = Some("skill_not_in_face"),
                        }
                    } else if cmd.special.as_deref() == Some("换人") {
                        // 换人目标 id 空间未定：先按 roster 实体锚，再按 0x131a 簇锚（两套都
                        // 如实计数；都不中 ⇒ 弃用该样本，不猜槽位）。
                        let by_entity = cmd.change_in.and_then(|e| entities.get(&e).copied());
                        let by_cluster = cmd.change_in.and_then(|e| clusters.get(&e).copied());
                        match (by_entity, by_cluster) {
                            (Some((0, slot)), _) => {
                                stats.switch_entity_hit += 1;
                                chosen = Some(BattleAction::SwitchPet {
                                    pet_index: slot as usize,
                                    use_resonance: false,
                                });
                            }
                            (_, Some((0, slot))) => {
                                stats.switch_cluster_hit += 1;
                                chosen = Some(BattleAction::SwitchPet {
                                    pet_index: slot as usize,
                                    use_resonance: false,
                                });
                            }
                            _ => {
                                stats.switch_miss += 1;
                                drop = Some("switch_unresolved");
                            }
                        }
                    } else if cmd.special.as_deref() == Some("共鸣") {
                        chosen = Some(BattleAction::ResonanceOnly);
                    } else {
                        drop = Some("action_no_v1_slot");
                    }
                    if let Some(reason) = drop {
                        match reason {
                            "skill_not_in_face" => stats.drop_skill_not_in_face += 1,
                            "switch_unresolved" => stats.drop_switch_unresolved += 1,
                            _ => stats.drop_action_no_v1_slot += 1,
                        }
                    } else if let Some(chosen_action) = chosen {
                        match action_slot(&chosen_action) {
                            None => stats.drop_null_slot += 1,
                            Some(chosen_slot) => {
                                let legal =
                                    LegalActionGenerator.generate_actions(&truth_state, 0);
                                if legal.is_empty() {
                                    stats.drop_empty_candidates += 1;
                                } else {
                                    let mut slots: Vec<u16> = Vec::new();
                                    let mut rows: Vec<serde_json::Value> = Vec::new();
                                    for a in &legal {
                                        let Some(slot) = action_slot(a) else { continue };
                                        if slots.contains(&slot) {
                                            continue;
                                        }
                                        let (kind, cost) = match a {
                                            BattleAction::UseSkill {
                                                skill_index,
                                                use_resonance,
                                                ..
                                            } => (
                                                if *use_resonance {
                                                    "use_skill_resonance"
                                                } else {
                                                    "use_skill"
                                                },
                                                pet_skills
                                                    .get(*skill_index)
                                                    .map(|s| s.energy_cost)
                                                    .unwrap_or(0),
                                            ),
                                            BattleAction::SwitchPet { use_resonance, .. } => (
                                                if *use_resonance {
                                                    "switch_pet_resonance"
                                                } else {
                                                    "switch_pet"
                                                },
                                                0,
                                            ),
                                            BattleAction::ResonanceOnly => ("resonance_only", 0),
                                            BattleAction::Wait => ("wait", 0),
                                        };
                                        slots.push(slot);
                                        rows.push(serde_json::json!({
                                            "kind": kind,
                                            "slot": slot,
                                            "energy_cost": cost,
                                        }));
                                    }
                                    if !slots.contains(&chosen_slot) {
                                        stats.chosen_outside_legal += 1;
                                        let cost = match &chosen_action {
                                            BattleAction::UseSkill { skill_index, .. } => pet_skills
                                                .get(*skill_index)
                                                .map(|s| s.energy_cost)
                                                .unwrap_or(0),
                                            _ => 0,
                                        };
                                        slots.push(chosen_slot);
                                        rows.push(serde_json::json!({
                                            "kind": "chosen_not_in_legal",
                                            "slot": chosen_slot,
                                            "energy_cost": cost,
                                        }));
                                    }
                                    let chosen_pos =
                                        slots.iter().position(|s| *s == chosen_slot).unwrap_or(0);
                                    let policy: Vec<f64> = slots
                                        .iter()
                                        .map(|s| if *s == chosen_slot { 1.0 } else { 0.0 })
                                        .collect();
                                    let advantage: Vec<f64> = vec![0.0; slots.len()];
                                    let features = if use_v8 {
                                        StateEncoder.encode(&truth_state, 0)
                                    } else {
                                        StateEncoder.encode_snapshot_v5(&truth_state, 0)
                                    };
                                    let mut raw = Vec::with_capacity(features.len() * 8);
                                    for f in &features {
                                        raw.extend_from_slice(&f.to_bits().to_le_bytes());
                                    }
                                    stats.feature_dim = features.len();
                                    stats.feature_nonzero_last =
                                        features.iter().filter(|v| **v != 0.0).count();
                                    let sample = serde_json::json!({
                                        "schema_version": "teacher_label/v3",
                                        "sample_id": format!("{session_id}#{}", stats.emitted),
                                        "source": "real_pvp_ledger",
                                        "game_id": session_id,
                                        "decision_idx": stats.emitted,
                                        "turn_no": turn,
                                        "root_side": "my",
                                        "root_side_idx": 0,
                                        "state_fingerprint": format!("{:016x}", fnv1a(&raw)),
                                        "candidates": rows,
                                        "policy_target": policy,
                                        "top_k": [{"idx": chosen_pos, "prob": 1.0}],
                                        "value_target": vt,
                                        "advantage": advantage,
                                        "features": features,
                                        "encoder_version": if use_v8 { "v8-3008-rust" } else { "v5-312-rust" },
                                        "action_slot_count": ACTION_SLOT_COUNT,
                                        "evaluator_version": "real_pvp_bc/batch0",
                                        "quality": {
                                            "chosen_outside_legal": !legal.iter().any(|a| action_slot(a) == Some(chosen_slot)),
                                            "chosen_skill_id": cmd.skill_id,
                                            "chosen_special": cmd.special,
                                            "settle_code": settle_code,
                                        },
                                        "human_verdict": "unverified",
                                    });
                                    sample_lines.push(serde_json::to_string(&sample).unwrap_or_default());
                                    stats.emitted += 1;
                                }
                            }
                        }
                    }
                }
            }
        }

        // 应用本回合真值到样本态（HP/阵亡/在场/能量；供下一回合使用）。
        if samples_enabled {
            for (side, slot, hp) in &fact.hp {
                if let Some(p) = truth_state
                    .sides
                    .get_mut(side.index() as usize)
                    .and_then(|sd| sd.pets.get_mut(*slot as usize))
                {
                    p.current_hp = *hp;
                    if p.current_hp > p.max_hp {
                        p.max_hp = p.current_hp;
                    }
                }
            }
            for (side, slot) in &fact.deaths {
                if let Some(p) = truth_state
                    .sides
                    .get_mut(side.index() as usize)
                    .and_then(|sd| sd.pets.get_mut(*slot as usize))
                {
                    p.fainted = true;
                    p.current_hp = 0;
                }
            }
            if let Some(of) = fact.my_on_field {
                truth_state.sides[0].current_idx = of as usize;
            }
            if let Some(of) = fact.enemy_on_field {
                truth_state.sides[1].current_idx = of as usize;
            }
            if let Some(list) = energy_by_turn.get(&turn) {
                for (side, slot, e) in list {
                    if let Some(p) = truth_state
                        .sides
                        .get_mut(*side as usize)
                        .and_then(|sd| sd.pets.get_mut(*slot as usize))
                    {
                        p.energy = (*e).min(99) as i32;
                    }
                }
            }
        }

        // ── ADR-434 T2 锚定（放在样本之后：样本只读协议真值，不受引擎态影响）──
        // 局中开始（首回合 > 1）时，回合开始前的状态不可知：
        //   start    = 用首回合观测锚定一次，跳过该回合比较，后续自由跑；
        //   each_turn= 每回合用**上一回合观测**重锚，只比本回合转移（步进定位，不继承漂移）。
        match anchor {
            "start" if previous.is_none() && turn > 1 => {
                apply_fact_to_state(&mut state, fact);
                initial_anchor = Some(serde_json::json!({
                    "turn": turn,
                    "reason": "capture_started_mid_game",
                }));
                continue;
            }
            "each_turn" => {
                if let Some(prev) = previous {
                    apply_fact_to_state(&mut state, prev);
                } else if turn > 1 {
                    apply_fact_to_state(&mut state, fact);
                    initial_anchor = Some(serde_json::json!({
                        "turn": turn,
                        "reason": "capture_started_mid_game",
                    }));
                    continue;
                }
            }
            _ => {}
        }

        // 驱动第 turn 回合（观测 = 收束后 ⇒ 先推演再对拍）。
        // Gate 2：天气 + 技能回合态在回合开始前注入（与 bundle 驱动器同口径）。
        if let Some(weather) = weather_before_turn.get(&turn) {
            battle_core::protocol_effects::apply_weather_truth(
                &mut state,
                &weather.key,
                weather.expire_round,
            );
        }
        if let Some(rows) = skill_states_before_turn.get(&turn) {
            for row in rows {
                if let Some(pet) = state
                    .sides
                    .get_mut(row.side as usize)
                    .and_then(|sd| sd.pets.get_mut(row.slot as usize))
                {
                    let _ = battle_core::protocol_apply::apply_skill_runtime_obs(pet, row);
                }
            }
        }
        let mut observed_death_preferred = [None, None];
        for (side, slot) in &fact.deaths {
            let i = side.index() as usize;
            if i < 2 && observed_death_preferred[i].is_none() {
                observed_death_preferred[i] = Some(*slot);
            }
        }
        for _ in 0..4 {
            if engine.execute_pre_action(&mut state) {
                break;
            }
            if (BattleEngine::is_paused(&state) || state.pending_evolution_direction.is_some())
                && battle_core::session_replay_driver::auto_choose_pending(
                    &mut state,
                    [fact.my_on_field, fact.enemy_on_field],
                    observed_death_preferred,
                )
            {
                continue;
            }
            break;
        }
        // 阵亡换人暂停兜底：首个存活候选（与 session_replay/estimator 同口径）。
        while let Some(req) = state.pending_switch.as_mut() {
            if req.choice.is_some() {
                break;
            }
            let choice = req.alive_indices.first().copied().unwrap_or(0);
            req.choice = Some(choice);
        }
        let empty: Vec<(usize, Observed)> = Vec::new();
        let acts = actions_by_turn.get(&turn);
        let my_obs: &[(usize, Observed)] = acts.map(|a| &a[0]).map(|v| v.as_slice()).unwrap_or(&empty);
        let en_obs: &[(usize, Observed)] = acts.map(|a| &a[1]).map(|v| v.as_slice()).unwrap_or(&empty);
        // 协议施放者槽位优先：当前宠与 actor 不一致时先纠正（否则技能在错误宠的面上找不到，
        // 整回合兜底——s060 T31 厉毒修萝的 7140230 被裘卡面挡掉的根因）。
        for (side, obs) in [(0usize, my_obs), (1usize, en_obs)] {
            if let Some(slot) = obs.first().and_then(|(_, observed)| observed_actor_slot(observed)) {
                if (slot as usize) < state.sides[side].pets.len() {
                    state.sides[side].current_idx = slot as usize;
                }
            }
        }
        let mut action_of = |state: &mut BattleState, side: usize, obs: &[(usize, Observed)]| -> (BattleAction, Option<FedAction>) {
            // ADR-559：无观测动作 = 协议事实（该侧未行动），喂 Wait（bundle 侧 None），
            // 不得用首个攻击技兜底造伤害并抢先后手。
            if obs.is_empty() {
                fallback_actions += 1;
                return (BattleAction::Wait, None);
            }
            // 同一回合可能有多条 et=1（特性触发如 200204 + 真正技能）；只取第一条会
            // 把不可映射的特性行当技能、导致整回合兜底。这里按序找到**第一条可映射**的技能。
            let attach_swift_hint = |mut rec: FedAction,
                                     action: &BattleAction,
                                     obs: &[(usize, Observed)]|
             -> FedAction {
                // ADR-560：换人 + 同回合 et=1 施放 = 入场迅捷触发事实。把观测技能 id
                // 挂到 swap 动作上，驱动器据此把目标技能排到 1 号位（翼轴/快锤/飓风），
                // 否则敌方号位快照未到回合会按技能面下标选错迅捷技。
                if matches!(action, BattleAction::SwitchPet { .. }) {
                    if let Some(Observed::Cast { skill_id, .. }) = obs.iter().find_map(|(_, o)| {
                        matches!(o, Observed::Cast { .. }).then_some(o)
                    }) {
                        rec.swift_skill_id = Some(*skill_id);
                    }
                }
                rec
            };
            let mut actor_slot = None;
            for (_, o) in obs {
                if actor_slot.is_none() {
                    actor_slot = observed_actor_slot(o);
                }
                // 变体施放判定（协议事实，随 FedAction 透传给 bundle/驱动器）：
                // 协议观测到「应对！X」施放即本次按应对成功结算。旧判据仅看
                // `skill_specs.get(id).is_none()`，三表合并后官方表已含变体行 ⇒ 恒 false，
                // 导致追打 3 连击/虫击无视抵抗等应对语义丢失。改按解析后的规格名判定；
                // 官方表已预乘威力的变体由 `counter_power_preapplied` 在引擎侧跳过
                // 威力再加成（防早前全量判定双计回归）。
                let is_variant = match o {
                    Observed::Cast { skill_id, .. } => {
                        BattleSkillSpec::is_counter_variant_name(
                            resolve_cast_spec(*skill_id).map(|s| s.name.as_str()).unwrap_or(""),
                        ) || (skill_specs.get(skill_id).is_none()
                            && resolve_cast_spec(*skill_id).is_some())
                    }
                    _ => false,
                };
                if let Some(mut a) = observed_to_action(state, side, o, &mut miss_examples, turn) {
                    let choice = actor_slot
                        .or(Some(state.sides[side].current_idx as u8))
                        .and_then(|sl| {
                            dark_choice_slots
                                .contains_key(&(turn, side, sl))
                                .then(|| "dark".to_string())
                        });
                    if choice.as_deref() == Some("dark") {
                        if let BattleAction::UseSkill { skill_choice, .. } = &mut a {
                            *skill_choice =
                                Some(battle_core::models::skill_choice::SkillChoice::Dark);
                        }
                    }
                    let mut record = attach_swift_hint(
                        fed_action_record(state, side, &a, Provenance::Observed, actor_slot, is_variant),
                        &a,
                        obs,
                    );
                    record.skill_choice = choice;
                    return (a, Some(record));
                }
                // 技能在表里但不在该宠当前技能面（过山车/传动/形态切换/观测学习）：
                // 协议说「它用了 X」就是技能面事实 ⇒ 把 X 补进这只宠的面再映射。
                // 不是猜——观测施放是技能面的真源（与敌方技能面「观测学习」同口径）。
                if let Observed::Cast { skill_id, actor_slot: aslot } = o {
                    match resolve_cast_spec(*skill_id) {
                        None => {
                            miss_out_of_table += 1;
                            miss_out_of_table_ids.insert(*skill_id);
                        }
                        Some(sp) => {
                            // 愿力冲击 = 共鸣授予的虚拟末位技能（ADR-481 D5），不 learn 进面。
                            if sp.name == "愿力冲击" {
                                continue;
                            }
                            let slot = aslot.map(|v| v as usize).unwrap_or(state.sides[side].current_idx);
                            let learned_here = match state.sides[side].pets.get_mut(slot) {
                                Some(pet) => {
                                    // 观测施放是技能面真源 ⇒ 补进**现行行动面**：
                                    // 覆写面（carried_skills_override，过山车/隐藏条款）优先，
                                    // 否则 spec 面（ADR-481 D5 索引空间一致性）。
                                    let face = pet
                                        .carried_skills_override
                                        .as_mut()
                                        .unwrap_or(&mut pet.spec.skills);
                                    if !face.iter().any(|s| s.name == sp.name) {
                                        face.push(sp.clone());
                                        skill_face_learned += 1;
                                        true
                                    } else {
                                        false
                                    }
                                }
                                None => {
                                    miss_no_pet += 1;
                                    false
                                }
                            };
                            if learned_here {
                                if let Some(mut a) = observed_to_action(state, side, o, &mut miss_examples, turn) {
                                    let choice = actor_slot
                                        .or(Some(state.sides[side].current_idx as u8))
                                        .and_then(|sl| {
                                            dark_choice_slots
                                                .contains_key(&(turn, side, sl))
                                                .then(|| "dark".to_string())
                                        });
                                    if choice.as_deref() == Some("dark") {
                                        if let BattleAction::UseSkill { skill_choice, .. } = &mut a {
                                            *skill_choice = Some(
                                                battle_core::models::skill_choice::SkillChoice::Dark,
                                            );
                                        }
                                    }
                                    let mut record = attach_swift_hint(
                                        fed_action_record(state, side, &a, Provenance::Observed, actor_slot, is_variant),
                                        &a,
                                        obs,
                                    );
                                    record.skill_choice = choice;
                                    return (a, Some(record));
                                }
                                miss_after_learn += 1;
                            } else if miss_no_pet == 0 {
                                // 技能已在面上却没映射到 = observed_to_action 走了别的分支（如 actor 不在场）。
                                miss_in_face_unmapped += 1;
                            }
                        }
                    }
                }
            }
            if !obs.is_empty() {
                skill_missing += 1;
            }
            fallback_actions += 1;
            let action = fallback_action(state, side);
            let record = fed_action_record(state, side, &action, Provenance::Fallback, actor_slot, false);
            (action, Some(record))
        };
        let (a0, r0) = action_of(&mut state, 0, my_obs);
        let (a1, r1) = action_of(&mut state, 1, en_obs);
        // 协议应对事实（ADR-434）：本回合有变体施放 ⇒ 该侧按应对成功结算（引擎
        // check_counter_success 优先消费；技能对启发式推不出攻击型应对）。
        state.protocol_counter_success_hint = if r0.as_ref().is_some_and(|r| r.counter_variant) {
            Some(0)
        } else if r1.as_ref().is_some_and(|r| r.counter_variant) {
            Some(1)
        } else {
            None
        };
        fed_actions.insert(turn, [r0, r1]);
        for _ in 0..8 {
            let winner = engine.execute_turn(&mut state, a0.clone(), a1.clone());
            if winner.is_some() || state.winner.is_some() {
                break;
            }
            if (BattleEngine::is_paused(&state) || state.pending_evolution_direction.is_some())
                && battle_core::session_replay_driver::auto_choose_pending(
                    &mut state,
                    [fact.my_on_field, fact.enemy_on_field],
                    observed_death_preferred,
                )
            {
                continue;
            }
            break;
        }

        // ── 对拍本回合真值 ──
        turns_compared += 1;
        let mut all_ok = true;
        let mut hp_last: BTreeMap<(u8, u8), i32> = BTreeMap::new();
        for (side_idx, slot, hp) in &fact.hp {
            hp_last.insert((side_idx.index(), *slot), *hp);
        }
        for ((side_idx, slot), truth_hp) in &hp_last {
            hp_total += 1;
            let Some(sd) = state.sides.get(*side_idx as usize) else { continue };
            let Some(pet) = sd.pets.get(*slot as usize) else { continue };
            if pet.current_hp == *truth_hp {
                hp_match += 1;
            } else {
                all_ok = false;
                hp_drift_abs += (pet.current_hp - *truth_hp).abs() as i64;
                record_divergence(
                    &mut first_overall,
                    &mut first_by_domain,
                    "hp",
                    serde_json::json!({
                        "turn": turn,
                        "domain": "hp",
                        "side": side_idx,
                        "slot": slot,
                        "engine": pet.current_hp,
                        "truth": truth_hp,
                    }),
                );
                if examples.len() < 5 {
                    examples.push(format!(
                        "T{turn} hp[{side_idx}][{slot}] 引擎={} 真值={}",
                        pet.current_hp, truth_hp
                    ));
                }
            }
        }
        for (truth_of, engine_idx, label) in [
            (fact.my_on_field, state.sides.first().map(|s| s.current_idx), "my"),
            (fact.enemy_on_field, state.sides.get(1).map(|s| s.current_idx), "en"),
        ] {
            if let Some(t) = truth_of {
                of_total += 1;
                let e = engine_idx.unwrap_or(usize::MAX);
                if e == t as usize {
                    of_match += 1;
                } else {
                    all_ok = false;
                    let domain = if label == "my" { "on_field_my" } else { "on_field_enemy" };
                    record_divergence(
                        &mut first_overall,
                        &mut first_by_domain,
                        domain,
                        serde_json::json!({
                            "turn": turn,
                            "domain": domain,
                            "side": if label == "my" { 0 } else { 1 },
                            "engine": e,
                            "truth": t,
                        }),
                    );
                    if examples.len() < 8 {
                        examples.push(format!("T{turn} onField[{label}] 引擎={e} 真值={t}"));
                    }
                }
            }
        }
        // ADR-558：当前阵亡位 = 累计 deaths 减去实测 hp>0 的复活槽。
        for (side_idx, slot) in &fact.deaths {
            truth_dead.insert((side_idx.index(), *slot));
        }
        for (side_idx, slot, hp) in &fact.hp {
            if *hp > 0 {
                truth_dead.remove(&(side_idx.index(), *slot));
            }
        }
        let mut engine_dead: std::collections::BTreeSet<(u8, u8)> = Default::default();
        for (side_idx, sd) in state.sides.iter().enumerate() {
            for (slot, pet) in sd.pets.iter().enumerate() {
                if pet.fainted || pet.current_hp <= 0 {
                    engine_dead.insert((side_idx as u8, slot as u8));
                }
            }
        }
        if engine_dead == truth_dead {
            deaths_match_turns += 1;
        } else {
            all_ok = false;
            let engine_list: Vec<String> =
                engine_dead.iter().map(|(s, sl)| format!("{s}:{sl}")).collect();
            let truth_list: Vec<String> =
                truth_dead.iter().map(|(s, sl)| format!("{s}:{sl}")).collect();
            record_divergence(
                &mut first_overall,
                &mut first_by_domain,
                "deaths",
                serde_json::json!({
                    "turn": turn,
                    "domain": "deaths",
                    "engine": engine_list,
                    "truth": truth_list,
                }),
            );
        }
        if all_ok {
            full_match += 1;
        }
    }

    let session = dir.file_name().and_then(|s| s.to_str()).unwrap_or("session").to_string();
    // （上面 for 循环的收口在上一行——首版手滑漏了一层，深度检查器抓的。）
    // ADR-434 T1/T2：bundle 恒定装配（首分叉的 comparable 也取自它），写盘可选。
    let meta_json: Option<serde_json::Value> = std::fs::read_to_string(dir.join("meta.json"))
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok());
    let read_meta = |key: &str| -> Option<String> {
        meta_json
            .as_ref()
            .and_then(|v| v.get(key))
            .and_then(|v| v.as_str())
            .map(str::to_string)
    };
    let skill_names: BTreeMap<u64, String> = skill_specs
        .iter()
        .map(|(id, spec)| (*id, spec.name.clone()))
        .collect();
    let bundle = build_session_replay(BundleInput {
        battle_id: facts.battle_id().to_string(),
        source: read_meta("source").unwrap_or_else(|| "unknown".into()),
        fidelity: read_meta("fidelity"),
        captured_at: read_meta("started_at"),
        seeds: &seeds,
        fed_actions: &fed_actions,
        facts: &facts,
        skill_names: &skill_names,
        effects_before_turn: &effects_before_turn,
        marks_before_turn: &marks_before_turn,
        energy_before_turn: &energy_before_turn,
        weather_before_turn: &weather_before_turn,
        skill_states_before_turn: &skill_states_before_turn,
        initial_my_on_field: first_on_field[0],
        initial_enemy_on_field: first_on_field[1],
        capture_started_mid_game,
        // 探针运行时的引擎/驱动器都用 damage-core 单点克制表（`type_multiplier`），
        // 故 bundle 的测量口径如实声明 Table（此前恒 neutral 是「没接」而不是「表不对」）。
        type_chart: TypeChart::Table,
    });
    let bundle_written = if let Some(path) = req["bundle_out"].as_str() {
        match std::fs::write(path, bundle.to_json()) {
            Ok(()) => Some(path.to_string()),
            Err(e) => {
                eprintln!("bundle 写盘失败（{path}）：{e}");
                std::process::exit(2);
            }
        }
    } else {
        None
    };
    let comparable_turns = bundle.turns.iter().filter(|t| t.comparable.ok).count() as u64;
    let mut reasons_histogram: BTreeMap<String, u64> = BTreeMap::new();
    for turn in &bundle.turns {
        for reason in &turn.comparable.reasons {
            *reasons_histogram.entry(reason.clone()).or_insert(0) += 1;
        }
    }
    let first_divergence = first_overall.map(|value| enrich_divergence(value, &bundle));
    let first_by_domain: serde_json::Map<String, serde_json::Value> = first_by_domain
        .into_iter()
        .map(|(domain, value)| (domain.to_string(), enrich_divergence(value, &bundle)))
        .collect();
    // 样本落盘（可选）：一次写盘，失败如实报错不退 0。
    let mut samples_written = 0u64;
    if samples_enabled {
        if let Some(path) = &samples_out {
            let body = sample_lines.join("\n");
            match std::fs::write(path, if body.is_empty() { String::new() } else { format!("{body}\n") }) {
                Ok(()) => samples_written = sample_lines.len() as u64,
                Err(e) => {
                    eprintln!("样本写盘失败（{path}）：{e}");
                    std::process::exit(2);
                }
            }
        }
    }
    // ADR-477 批 B 可观测面：六槽级 stats/base_stats 覆盖率（分母 6/侧）。
    let my_stats_slots = seeds[0].iter().filter(|s| s.stats.is_some()).count();
    let my_base_slots = seeds[0].iter().filter(|s| s.base_stats.is_some()).count();
    let enemy_stats_slots = seeds[1].iter().filter(|s| s.stats.is_some()).count();
    let enemy_base_slots = seeds[1].iter().filter(|s| s.base_stats.is_some()).count();
    // 复核 W6：f14 实体未命中任何 roster 槽 = 可观测暗角，如实计数（不静默闲置）。
    let stats_entities_unmapped = stats_by_entity
        .keys()
        .filter(|entity| !entities.contains_key(*entity))
        .count();
    let rate = |m: u64, t: u64| if t > 0 { Some((m as f64 / t as f64 * 10000.0).round() / 100.0) } else { None };
    let out = serde_json::json!({
        "schema": "engine_replay_probe/v1",
        "session": session,
        "skills_table_loaded": skills_loaded,
        "bundle_written": bundle_written,
        "capture_started_mid_game": capture_started_mid_game,
        "anchor": anchor,
        "stats_slots": {
            "my_panel": my_stats_slots,
            "my_base": my_base_slots,
            "enemy_panel": enemy_stats_slots,
            "enemy_base": enemy_base_slots,
            "lineup_my_with_f14": lineup_my_with_f14,
            "lineup_my_without_f14": lineup_my_without_f14,
            "stats_entities": stats_by_entity.len(),
            "stats_entities_unmapped": stats_entities_unmapped,
            "stats_hp_mismatch": stats_hp_mismatch,
            "stats_hp_total_mismatch": stats_hp_total_mismatch,
            "static_base_stats_enabled": static_base_stats,
            "form_base_stats_loaded": form_base_stats_loaded,
        },
        "initial_anchor": initial_anchor,
        "first_divergence": {
            "step": if anchor == "each_turn" {
                first_divergence.clone().unwrap_or(serde_json::Value::Null)
            } else {
                serde_json::Value::Null
            },
            "cumulative": if anchor != "each_turn" {
                first_divergence.clone().unwrap_or(serde_json::Value::Null)
            } else {
                serde_json::Value::Null
            },
        },
        "first_divergence_by_domain": first_by_domain,
        "comparable_turns": comparable_turns,
        "reasons_histogram": reasons_histogram,
        "turns_compared": turns_compared,
        "full_match": full_match,
        "full_match_rate_pct": rate(full_match, turns_compared),
        "hp": {"match": hp_match, "total": hp_total, "rate_pct": rate(hp_match, hp_total), "drift_abs_sum": hp_drift_abs},
        "on_field": {"match": of_match, "total": of_total, "rate_pct": rate(of_match, of_total)},
        "deaths_match_turns": deaths_match_turns,
        "counters": {
            "fallback_actions": fallback_actions,
            "skill_missing_on_pet": skill_missing,
        "skill_face_learned": skill_face_learned,
        "wish_not_granted": wish_not_granted,
        "actor_recovered_from_cmd": actor_recovered_from_cmd,
        "miss_out_of_table": miss_out_of_table,
        "miss_no_pet": miss_no_pet,
        "miss_after_learn": miss_after_learn,
        "miss_in_face_unmapped": miss_in_face_unmapped,
            "skills_missing_in_table": skills_missing_in_table,
            "unhandled_switch": unhandled_switch,
            "unknown_actor": unknown_actor,
        "trait_cast_rows_skipped": trait_cast_rows,
        "side_fallback_numeric": side_fallback_numeric,
        "counter_variant_mapped": counter_variant_mapped.get(),
        "skill_bar_faces_filled": bar_faces_filled,
        "skill_bar_ids_added": bar_skill_ids,
        },
        "samples": if samples_enabled {
            let mut v = stats.json();
            v["written"] = serde_json::json!(samples_written);
            v["out"] = serde_json::json!(samples_out);
            v["my_player_uin"] = serde_json::json!(my_player);
            v["settle_code"] = serde_json::json!(settle_code);
            v["value_target"] = serde_json::json!(value_target);
            v["encoder"] = serde_json::json!(if use_v8 { "v8-3008-rust" } else { "v5-312-rust" });
            if debug_samples {
                v["debug"] = serde_json::json!(sample_debug);
                v["debug_seed"] = serde_json::json!(seed_debug);
            }
            v
        } else {
            serde_json::Value::Null
        },
        "registered_approximations": [
            "敌方六维协议不带→引擎兜底（伤害/速度漂移源）",
            "克制表中性 1.0（无平台注入）",
            "能量初值 10/10（session_replay 先例）",
            "动作缺失侧回退首攻/聚能",
            "批0样本态=协议真值锚定（非引擎推演）；能量取 0x1324 energy_after 终值，初值 10 且只按回合窗覆盖",
            "批0样本不建模眩晕/冷却/buff（LegalActionGenerator 只看能耗+存活）",
        ],
        "drift_examples": examples,
        "debug": {
            "seed_skills_len": [
                seeds[0].iter().map(|s| s.skill_ids.len()).collect::<Vec<_>>(),
                seeds[1].iter().map(|s| s.skill_ids.len()).collect::<Vec<_>>(),
            ],
            "miss_examples": miss_examples,
            // ADR-481 D4/D5 定因诊断：表外 id 清单（进 supplement / 数据债分流）、
            // 逐回合观测行分布（空回合-侧 = 兜底主类定位）、actor 双缺行（0x1322
            // 回填为何不命中的证据）。
            "skills_missing_in_table_ids": skills_missing_ids,
            "miss_out_of_table_ids": miss_out_of_table_ids,
            "obs_rows_by_turn": actions_by_turn
                .iter()
                .map(|(t, a)| {
                    serde_json::json!({"turn": t, "my": a[0].len(), "enemy": a[1].len()})
                })
                .collect::<Vec<_>>(),
            "unknown_actor_rows": unknown_actor_rows,
            "mapped_rows": mapped_rows,
            "declare_keys": declare_casters.len(),
            "declare_rows": declare_debug,
        },
    });
    println!("{}", serde_json::to_string_pretty(&out).unwrap_or_default());
}
