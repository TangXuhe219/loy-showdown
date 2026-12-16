//! ADR-487 Batch D（D5）：决策样本的 `belief_summary/v1` 附加与导出一条龙。
//!
//! ## 当前实际实现效果
//! - **enrich 模式**：输入 `battle_decision_cli` 产出的逐视角 `decision_sample/v2` JSONL，
//!   按 `(game_uid, view)` 流式分组（视图内缓冲，内存有界；**输入须按视图连续分块**，
//!   同视图被交错切段即报错，拒绝静默重置观测累积），**只累积公开观测**重建对手可见性：
//!   - 揭示槽 = 该视角 `state.enemy[i]` 有物种身份（`conf_id` 非空，或 `name` 非空）——
//!     对齐 Batch B `BeliefVisibilityPolicy::ProtocolRoster`（协议开局名单口径：对手 6 槽
//!     物种 id 在协议回合帧全量可见）；物种名缺失时以 `conf_id:<id>` 不透明标识（不伪造
//!     名字）；`on_field=true` 但既无 `name` 也无 `conf_id` 时只计 `active_without_species`
//!     并保持未揭示（保守，不伪造物种）；
//!   - 累积按对手条目的 `cluster`（跨回合稳定身份）归键，数组下标仅作槽位序号输出；
//!   - 揭示技能 = 此前回合敌方实际施放的技能（`side=="enemy"` 且 `kind=="skill"` 且非
//!     `trait_proc`；以 `skill_id:<id>` 不透明标识记录，协议帧里的敌方技能栏**不采信**）；
//!   - active 基础值 = 仅当前出战槽的 `battle_attr[25]`（当前 HP）/ `battle_attr[1]`（HP
//!     上限）/ `vitals[active_cluster].energy`；后备槽不读（不泄漏双视角/引擎隐藏值）。
//!   - 每样本调用 `protocol-observed` 适配器 → `belief_snapshot/v1` →
//!     `summarize_belief_snapshot` → additive 写入 `sample.belief_summary` 并做契约校验；
//!     原样本其它字段逐字节保留。
//!   - `forced_switch` 样本用其阵亡回合决策前（上回合结束）的公开观测口径（保守：回合内
//!     刚施放的技能不追补进该决策点，避免越界泄漏）。
//! - **selfplay 模式**：读冻结集 `FrozenBundle`，用 `advisor_eval::replay_frozen_game`
//!   按引擎真值重放，每决策点双侧导出 `decision_sample/v2` 兼容样本：
//!   - `state` = 观察者可见投影（己方用户配置 + 对手仅已揭示槽/公开施放技能/active
//!     公开基础值；与引擎 `ObservedVisibility` 同源）；
//!   - `belief_summary` = 引擎态快照（`build_belief_snapshot` + `ObservedVisibility`）的
//!     统一摘要；
//!   - `teacher_truth` = **单独字段**存放全知真值（双方全部配置）+ 引擎身份指纹 +
//!     全量快照哈希（教师/审计侧，不进学生输入，ADR-140/179）。
//! - 两个模式都附带机器可读报告（样本数/降级计数/未知维度计数/mask 覆盖统计/校验错误数）。
//!
//! 合规：✅ L1-016 / L1-018 / L1-019 / L1-020；ADR-140 / ADR-179；F8 / F12。

use std::collections::{BTreeMap, BTreeSet};
use std::io::{BufRead, Write};

use anyhow::{bail, Context, Result};
use serde::Serialize;
use serde_json::{json, Value};

use battle_ai::perception::belief::observed::{
    build_protocol_belief_snapshot, ObservedOpponentSlot, ProtocolBeliefObservation,
    PROTOCOL_OBSERVATION_SCHEMA,
};
use battle_ai::perception::belief::snapshot::{
    build_belief_snapshot, BeliefSnapshot, BeliefSnapshotInput, DecisionKind, ObservedVisibility,
    VersionAnchors,
};
use battle_ai::perception::belief::summary::{
    summarize_belief_snapshot, validate_belief_summary, BeliefSummary,
};
use battle_core::models::battle_action::BattleAction;
use battle_core::models::battle_state::BattleState;

use crate::advisor_eval::{replay_frozen_game, DecisionVisit, FrozenBundle};

/// 报告的 schema 标识。
pub const ENRICH_REPORT_SCHEMA: &str = "belief_sample_enrich_report/v1";
pub const SELFPLAY_REPORT_SCHEMA: &str = "belief_sample_selfplay_report/v1";

/// mask 覆盖统计行。
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct MaskCoverageRow {
    pub known: u64,
    pub unknown: u64,
    pub total: u64,
    pub known_rate: Option<f64>,
}

impl MaskCoverageRow {
    fn record(&mut self, known: bool) {
        self.total += 1;
        if known {
            self.known += 1;
        } else {
            self.unknown += 1;
        }
        self.known_rate = (self.total > 0).then(|| self.known as f64 / self.total as f64);
    }
}

/// 公共摘要统计累加器（enrich / selfplay 共用）。
#[derive(Debug, Clone, Default)]
pub struct SummaryAccumulator {
    pub validation_errors: u64,
    pub validation_error_examples: Vec<String>,
    pub degraded_samples: u64,
    pub degradation_counts: BTreeMap<String, u64>,
    pub unknown_dimension_counts: BTreeMap<String, u64>,
    pub mask_coverage: BTreeMap<String, MaskCoverageRow>,
    pub summary_hashes: BTreeSet<String>,
}

impl SummaryAccumulator {
    pub fn record(&mut self, summary: &BeliefSummary) {
        if let Err(errors) = validate_belief_summary(summary) {
            self.validation_errors += 1;
            if self.validation_error_examples.len() < 8 {
                self.validation_error_examples.push(format!(
                    "{}: {}",
                    summary.identity.turn,
                    errors.join("; ")
                ));
            }
        }
        if summary.degraded {
            self.degraded_samples += 1;
        }
        for d in &summary.degradations {
            *self.degradation_counts.entry(d.clone()).or_insert(0) += 1;
        }
        for d in &summary.unknown_dimensions {
            *self.unknown_dimension_counts.entry(d.clone()).or_insert(0) += 1;
        }
        for (key, known) in &summary.mask {
            self.mask_coverage
                .entry(key.clone())
                .or_default()
                .record(*known);
        }
        self.summary_hashes.insert(summary.summary_hash.clone());
    }

    fn sorted_counts(map: &BTreeMap<String, u64>) -> BTreeMap<String, u64> {
        map.clone()
    }
}

/// enrich 模式报告。
#[derive(Debug, Clone, Default, Serialize)]
pub struct EnrichReport {
    pub schema: String,
    pub input_samples: u64,
    pub output_samples: u64,
    pub views: u64,
    pub by_decision: BTreeMap<String, u64>,
    pub validation_errors: u64,
    pub validation_error_examples: Vec<String>,
    pub degraded_samples: u64,
    pub degradation_counts: BTreeMap<String, u64>,
    pub unknown_dimension_counts: BTreeMap<String, u64>,
    pub mask_coverage: BTreeMap<String, MaskCoverageRow>,
    pub unique_summary_hashes: usize,
    pub active_without_species: u64,
    pub unattributed_enemy_casts: u64,
}

/// selfplay 模式报告。
#[derive(Debug, Clone, Default, Serialize)]
pub struct SelfplayReport {
    pub schema: String,
    pub games: u64,
    pub decisions: u64,
    pub by_decision: BTreeMap<String, u64>,
    pub by_side: BTreeMap<String, u64>,
    pub validation_errors: u64,
    pub validation_error_examples: Vec<String>,
    pub degraded_samples: u64,
    pub degradation_counts: BTreeMap<String, u64>,
    pub unknown_dimension_counts: BTreeMap<String, u64>,
    pub mask_coverage: BTreeMap<String, MaskCoverageRow>,
    pub unique_summary_hashes: usize,
}

/// enrich 选项（版本锚由调用方/CLI 显式传入；缺失由适配器记显式降级码）。
#[derive(Debug, Clone, Default)]
pub struct EnrichOptions {
    pub anchors: VersionAnchors,
}

/// 对手观测归键：优先 `cluster`（跨回合稳定身份），缺失时退回数组下标。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum ObsKey {
    Cluster(u64),
    Index(usize),
}

fn obs_key(idx: usize, creature: &Value) -> ObsKey {
    match creature.get("cluster").and_then(|v| v.as_u64()) {
        Some(cluster) => ObsKey::Cluster(cluster),
        None => ObsKey::Index(idx),
    }
}

/// 单视图公开观测累积状态（只含协议公开可见事实；按 `cluster` 归键抗数组重排）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
struct ViewObserver {
    /// 对手稳定身份 → 已揭示物种名（累积；名称出现后保持）。
    species_by_key: BTreeMap<ObsKey, String>,
    /// 对手稳定身份 → 已揭示技能标识集合（来自此前回合敌方实际施放）。
    revealed_skills: BTreeMap<ObsKey, BTreeSet<String>>,
}

impl ViewObserver {
    /// 从决策时 `state.enemy` 吸收公开观测（仅物种名非空；`on_field` 本身不改身份）。
    fn observe_state(&mut self, state: &Value) {
        let Some(enemy) = state.get("enemy").and_then(|v| v.as_array()) else {
            return;
        };
        for (idx, c) in enemy.iter().enumerate() {
            if let Some(name) = c
                .get("name")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
            {
                self.species_by_key
                    .insert(obs_key(idx, c), name.to_string());
            }
        }
    }

    /// 从本回合执行动作吸收公开施放事实（只认敌方实际施放的非特性技能）。
    fn observe_actions(&mut self, state: &Value, actions: &Value) -> u64 {
        let enemy = state
            .get("enemy")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        let mut unattributed = 0u64;
        let Some(actions) = actions.as_array() else {
            return 0;
        };
        for a in actions {
            if a.get("side").and_then(|v| v.as_str()) != Some("enemy") {
                continue;
            }
            if a.get("kind").and_then(|v| v.as_str()) != Some("skill") {
                continue;
            }
            if a.get("trait_proc").and_then(|v| v.as_bool()) == Some(true) {
                continue;
            }
            let Some(skill_id) = a.get("skill_id").and_then(|v| v.as_u64()) else {
                continue;
            };
            let actor_slot = a.get("actor_slot").and_then(|v| v.as_u64());
            // 先按当前敌方条目 cluster 精确匹配；匹配不到时仅当 401..406 对应下标条目
            // 自身缺 cluster（Index 键）才回退到下标；否则不猜（计 unattributed，避免把
            // 技能挂到永远读不到的孤儿 Cluster 键或错配到别的槽）。
            let key = actor_slot.and_then(|slot_id| {
                if let Some((i, c)) = enemy
                    .iter()
                    .enumerate()
                    .find(|(_, c)| c.get("cluster").and_then(|v| v.as_u64()) == Some(slot_id))
                {
                    return Some(obs_key(i, c));
                }
                if (401..=406).contains(&slot_id) {
                    let idx = (slot_id - 401) as usize;
                    if let Some(c) = enemy.get(idx) {
                        if c.get("cluster").and_then(|v| v.as_u64()).is_none() {
                            return Some(obs_key(idx, c));
                        }
                    }
                }
                None
            });
            match key {
                Some(key) => {
                    self.revealed_skills
                        .entry(key)
                        .or_default()
                        .insert(format!("skill_id:{skill_id}"));
                }
                None => unattributed += 1,
            }
        }
        unattributed
    }
}

fn json_i32(v: Option<&Value>) -> Option<i32> {
    v.and_then(|x| x.as_i64())
        .and_then(|n| i32::try_from(n).ok())
}

/// 由决策时 `state` + 累积观测构建 `ProtocolBeliefObservation`（只读公开字段）。
fn build_observation(
    sample: &Value,
    observer: &ViewObserver,
    anchors: &VersionAnchors,
) -> (ProtocolBeliefObservation, bool) {
    let round = json_i32(sample.get("round")).unwrap_or(0);
    let decision_kind = match sample
        .get("decision")
        .and_then(|v| v.as_str())
        .unwrap_or("action_selection")
    {
        "forced_switch" => DecisionKind::ForcedSwitch,
        _ => DecisionKind::ActionSelection,
    };
    let state = sample.get("state").cloned().unwrap_or(Value::Null);
    let enemy = state
        .get("enemy")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let vitals = state.get("vitals").and_then(|v| v.as_object());
    let mut active_without_species = false;
    let mut slots = Vec::with_capacity(enemy.len());
    for (idx, c) in enemy.iter().enumerate() {
        let cluster = c.get("cluster").and_then(|v| v.as_u64());
        let key = obs_key(idx, c);
        let active = c.get("on_field").and_then(|v| v.as_bool()).unwrap_or(false);
        let state_name = c
            .get("name")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string());
        // 协议名单口径：conf_id 是协议回合帧全量下发的物种身份（玩家可知）；名称缺失时用
        // 不透明 id 标识，不伪造名字。
        let conf_species = c
            .get("conf_id")
            .and_then(|v| v.as_u64())
            .filter(|id| *id > 0)
            .map(|id| format!("conf_id:{id}"));
        let species = observer
            .species_by_key
            .get(&key)
            .cloned()
            .or(state_name)
            .or(conf_species);
        if active && species.is_none() {
            active_without_species = true;
        }
        let (hp, max_hp, energy) = if active {
            let battle_attr = c.get("battle_attr").and_then(|v| v.as_array());
            let vital = cluster.and_then(|cl| vitals.and_then(|m| m.get(&cl.to_string())));
            let hp = json_i32(battle_attr.and_then(|a| a.get(25)))
                .or_else(|| json_i32(vital.and_then(|v| v.get("hp"))));
            let max_hp = json_i32(battle_attr.and_then(|a| a.get(1)));
            let energy = json_i32(vital.and_then(|v| v.get("energy")));
            (hp, max_hp, energy)
        } else {
            (None, None, None)
        };
        slots.push(ObservedOpponentSlot {
            slot: idx,
            species,
            active,
            hp,
            max_hp,
            energy,
            // 协议样本未提供可映射的对手状态效果名（effects 账为 effect_id 层数，
            // 不等于 StatusOut 名）→ 显式未知（None），不猜。
            statuses: None,
            revealed_skills: observer
                .revealed_skills
                .get(&key)
                .map(|s| s.iter().cloned().collect())
                .unwrap_or_default(),
            revealed_skill_slots: BTreeMap::new(),
            revealed_trait: None,
            revealed_form: None,
        });
    }
    (
        ProtocolBeliefObservation {
            schema_version: PROTOCOL_OBSERVATION_SCHEMA.to_string(),
            turn: round,
            revision: 0,
            decision_kind,
            anchors: anchors.clone(),
            opponent_slots: slots,
        },
        active_without_species,
    )
}

/// 处理单个视图的样本缓冲（严格保持输入顺序）。
fn flush_view(
    view_key: &(String, String),
    buffer: &mut Vec<Value>,
    options: &EnrichOptions,
    report: &mut EnrichReport,
    acc: &mut SummaryAccumulator,
    out: &mut impl Write,
) -> Result<()> {
    if buffer.is_empty() {
        return Ok(());
    }
    // ① 先为每个 action_selection 回合建档「决策前公开观测」（按回合升序；回合内动作
    //    不计入该回合决策点）。forced_switch 用其阵亡回合的决策前观测（保守口径）。
    let mut action_samples: Vec<(i32, usize)> = Vec::new();
    for (pos, sample) in buffer.iter().enumerate() {
        if sample
            .get("decision")
            .and_then(|v| v.as_str())
            .unwrap_or("action_selection")
            == "action_selection"
        {
            action_samples.push((json_i32(sample.get("round")).unwrap_or(0), pos));
        }
    }
    action_samples.sort_by_key(|(round, pos)| (*round, *pos));
    let mut observer = ViewObserver::default();
    let mut archive: BTreeMap<i32, ViewObserver> = BTreeMap::new();
    let mut unattributed_casts = 0u64;
    for (round, pos) in action_samples {
        if archive.contains_key(&round) {
            continue;
        }
        let sample = &buffer[pos];
        let state = sample.get("state").cloned().unwrap_or(Value::Null);
        observer.observe_state(&state);
        archive.insert(round, observer.clone());
        if let Some(actions) = sample.get("actions") {
            unattributed_casts += observer.observe_actions(&state, actions);
        }
    }
    report.unattributed_enemy_casts += unattributed_casts;

    // ② 逐样本生成 belief_summary（保持原顺序；原字段保留，仅 additive 加键）。
    for sample in buffer.drain(..) {
        let round = json_i32(sample.get("round")).unwrap_or(0);
        let decision = sample
            .get("decision")
            .and_then(|v| v.as_str())
            .unwrap_or("action_selection")
            .to_string();
        let observer_at = archive
            .range(..=round)
            .next_back()
            .map(|(_, obs)| obs.clone())
            .unwrap_or_default();
        let (obs, active_without_species) =
            build_observation(&sample, &observer_at, &options.anchors);
        if active_without_species {
            report.active_without_species += 1;
        }
        let snapshot = build_protocol_belief_snapshot(&obs);
        let summary = summarize_belief_snapshot(&snapshot);
        acc.record(&summary);
        *report.by_decision.entry(decision).or_insert(0) += 1;
        report.input_samples += 1;
        let mut out_sample = sample;
        out_sample["belief_summary"] =
            serde_json::to_value(&summary).context("belief_summary 序列化失败")?;
        let line = serde_json::to_string(&out_sample).context("样本序列化失败")?;
        writeln!(out, "{line}")?;
        report.output_samples += 1;
    }
    report.views += 1;
    report.validation_errors = acc.validation_errors;
    report.validation_error_examples = acc.validation_error_examples.clone();
    report.degraded_samples = acc.degraded_samples;
    report.degradation_counts = SummaryAccumulator::sorted_counts(&acc.degradation_counts);
    report.unknown_dimension_counts =
        SummaryAccumulator::sorted_counts(&acc.unknown_dimension_counts);
    report.mask_coverage = acc.mask_coverage.clone();
    report.unique_summary_hashes = acc.summary_hashes.len();
    let _ = view_key;
    Ok(())
}

/// enrich 流式入口：读 `reader`（逐视角 `decision_sample/v2` JSONL）→ 写 `out`。
pub fn enrich_view_samples(
    reader: impl BufRead,
    out: &mut impl Write,
    options: &EnrichOptions,
) -> Result<EnrichReport> {
    let mut report = EnrichReport {
        schema: ENRICH_REPORT_SCHEMA.to_string(),
        ..Default::default()
    };
    let mut acc = SummaryAccumulator::default();
    let mut current: Option<(String, String)> = None;
    let mut finished_blocks: BTreeSet<(String, String)> = BTreeSet::new();
    let mut buffer: Vec<Value> = Vec::new();
    let mut line_no = 0u64;
    for line in reader.lines() {
        line_no += 1;
        let line = line.with_context(|| format!("读取第 {line_no} 行失败"))?;
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let sample: Value =
            serde_json::from_str(line).with_context(|| format!("第 {line_no} 行不是合法 JSON"))?;
        let schema = sample.get("schema").and_then(|v| v.as_str()).unwrap_or("");
        if schema != "decision_sample/v2" {
            bail!("第 {line_no} 行 schema 非法：`{schema}`（本管线只消费 decision_sample/v2）");
        }
        let key = (
            sample
                .get("game_uid")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            sample
                .get("view")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
        );
        if current.as_ref() != Some(&key) {
            if let Some(prev) = current.as_ref() {
                flush_view(prev, &mut buffer, options, &mut report, &mut acc, out)?;
                finished_blocks.insert(prev.clone());
            }
            if finished_blocks.contains(&key) {
                bail!(
                    "第 {line_no} 行视图块交错/不连续：game_uid={} view={}（enrich 需按 (game_uid, view) 连续分块输入，拒绝静默重置观测累积）",
                    key.0,
                    key.1
                );
            }
            current = Some(key);
        }
        buffer.push(sample);
    }
    if let Some(prev) = current.as_ref() {
        flush_view(prev, &mut buffer, options, &mut report, &mut acc, out)?;
    }
    out.flush().context("写出 enrich JSONL 失败")?;
    Ok(report)
}

// ─────────────────────────── selfplay 导出（冻结集引擎重放）───────────────────────────

/// `BattleAction` → JSON（与决策样本 action 字段口径一致）。
pub fn action_json(action: &BattleAction) -> Value {
    match action {
        BattleAction::UseSkill {
            skill_index,
            use_resonance,
            skill_choice,
        } => {
            let choice = skill_choice.map(|c| match c {
                battle_core::models::skill_choice::SkillChoice::Light => "light",
                battle_core::models::skill_choice::SkillChoice::Dark => "dark",
            });
            json!({
                "kind": "skill",
                "skill_index": skill_index,
                "use_resonance": use_resonance,
                "skill_choice": choice,
            })
        }
        BattleAction::SwitchPet {
            pet_index,
            use_resonance,
        } => json!({
            "kind": "switch",
            "pet_index": pet_index,
            "use_resonance": use_resonance,
        }),
        BattleAction::ResonanceOnly => json!({"kind": "resonance_only"}),
        BattleAction::Wait => json!({"kind": "wait"}),
    }
}

fn pet_truth_json(
    side: usize,
    slot: usize,
    pet: &battle_core::models::pet_battle_state::PetBattleState,
) -> Value {
    let s = &pet.spec.stats;
    json!({
        "side": side,
        "slot": slot,
        "species": pet.spec.name,
        "level": pet.spec.level,
        "hp": pet.current_hp,
        "max_hp": pet.max_hp,
        "energy": pet.energy,
        "fainted": pet.fainted,
        "active": false,
        "skills": pet.spec.skills.iter().map(|k| k.name.clone()).collect::<Vec<_>>(),
        "trait_name": pet.spec.trait_name,
        "nature_name": pet.spec.nature_name,
        "stats": {
            "hp": s.hp,
            "attack": s.attack,
            "magic_attack": s.magic_attack,
            "defense": s.defense,
            "magic_defense": s.magic_defense,
            "speed": s.speed,
        },
    })
}

/// 学生可见投影（只含用户配置/己方全知 + 对手 `ObservedVisibility` 允许的公开事实）。
pub fn observed_state_json(state: &BattleState, side: usize, vis: &ObservedVisibility) -> Value {
    let own = state.sides.get(side);
    let opp = state.sides.get(1usize.wrapping_sub(side));
    let own_json = own.map(|s| {
        let pets: Vec<Value> = s
            .pets
            .iter()
            .enumerate()
            .map(|(slot, pet)| {
                let mut v = pet_truth_json(side, slot, pet);
                v["active"] = json!(s.current_idx == slot);
                v["is_placeholder"] = json!(pet.is_placeholder);
                v
            })
            .collect();
        json!({
            "current_idx": s.current_idx,
            "lives": s.lives,
            "resonance_magic": s.team_spec.resonance_magic,
            "pets": pets,
        })
    });
    let opp_json: Vec<Value> = opp
        .map(|s| {
            vis.enemy_revealed_slots
                .iter()
                .filter_map(|slot| {
                    let pet = s.pets.get(*slot)?;
                    if pet.is_placeholder {
                        return None;
                    }
                    let active = s.current_idx == *slot;
                    let basics = active && vis.enemy_active_basics_visible;
                    let mut skills: BTreeSet<String> = vis
                        .enemy_revealed_skills
                        .get(slot)
                        .cloned()
                        .unwrap_or_default();
                    if let Some(slots) = vis.enemy_revealed_skill_slots.get(slot) {
                        skills.extend(slots.values().cloned());
                    }
                    let form = vis
                        .enemy_revealed_form_uids
                        .get(slot)
                        .or_else(|| vis.enemy_revealed_forms.get(slot));
                    Some(json!({
                        "slot": slot,
                        "species": pet.spec.name,
                        "active": active,
                        "hp": basics.then_some(pet.current_hp),
                        "max_hp": basics.then_some(pet.max_hp),
                        "energy": basics.then_some(pet.energy),
                        "revealed_skills": skills.into_iter().collect::<Vec<_>>(),
                        "revealed_skill_slots": vis.enemy_revealed_skill_slots.get(slot).cloned().unwrap_or_default(),
                        "revealed_trait": vis.enemy_revealed_traits.get(slot),
                        "revealed_form": form,
                    }))
                })
                .collect()
        })
        .unwrap_or_default();
    json!({
        "turn": state.turn,
        "observer_side": side,
        "own": own_json,
        "opponent_observed": opp_json,
    })
}

/// 教师/审计侧全知真值（**单独字段**，绝不进学生输入；含引擎身份指纹与快照哈希）。
pub fn teacher_truth_json(state: &BattleState, side: usize, snapshot: &BeliefSnapshot) -> Value {
    let sides: Vec<Value> = state
        .sides
        .iter()
        .enumerate()
        .map(|(si, s)| {
            let pets: Vec<Value> = s
                .pets
                .iter()
                .enumerate()
                .map(|(slot, pet)| {
                    let mut v = pet_truth_json(si, slot, pet);
                    v["active"] = json!(s.current_idx == slot);
                    v["is_placeholder"] = json!(pet.is_placeholder);
                    v
                })
                .collect();
            json!({
                "side": si,
                "current_idx": s.current_idx,
                "lives": s.lives,
                "resonance_magic": s.team_spec.resonance_magic,
                "pets": pets,
            })
        })
        .collect();
    json!({
        "observer_side": side,
        "sides": sides,
        "engine_identity": {
            "epoch": snapshot.identity.epoch,
            "state_fingerprint": snapshot.identity.state_fingerprint,
            "snapshot_hash": snapshot.snapshot_hash,
        },
    })
}

fn action_for_visit(
    game: &crate::advisor_eval::FrozenGame,
    visit: &DecisionVisit<'_>,
) -> Option<BattleAction> {
    if let Some(pair) = visit.resume_actions.as_ref() {
        return pair.get(visit.side).cloned();
    }
    game.ops
        .get(visit.op_index)
        .and_then(|op| op.actions.as_ref())
        .and_then(|pair| pair.get(visit.side).cloned())
}

/// 从冻结集重放导出自主对弈决策样本（student observed + belief_summary + teacher_truth）。
pub fn export_frozen_samples(
    bundle: &FrozenBundle,
    max_games: Option<usize>,
) -> Result<(Vec<Value>, SelfplayReport)> {
    let mut report = SelfplayReport {
        schema: SELFPLAY_REPORT_SCHEMA.to_string(),
        ..Default::default()
    };
    let mut acc = SummaryAccumulator::default();
    let anchors = VersionAnchors {
        engine_rev: bundle.meta.engine_rev.clone(),
        rules_hash: bundle.meta.rule_hash.clone(),
        db_hash: bundle.meta.db_hash.clone(),
        prior_version: None,
        calibration_version: None,
    };
    let mut samples: Vec<Value> = Vec::new();
    let games: Vec<&crate::advisor_eval::FrozenGame> = bundle
        .source_games
        .iter()
        .take(max_games.unwrap_or(usize::MAX))
        .collect();
    for game in &games {
        let mut game_samples: Vec<Value> = Vec::new();
        replay_frozen_game(game, &bundle.global_pool, |visit| {
            let kind = DecisionKind::parse(visit.kind).unwrap_or(DecisionKind::ActionSelection);
            let snapshot = build_belief_snapshot(&BeliefSnapshotInput {
                state: visit.state,
                side: visit.side,
                decision_kind: kind,
                revision: 0,
                anchors: &anchors,
                visibility: &visit.visibility,
                enemy_model: Some(&visit.enemy_model),
                team_belief: None,
                intent: None,
            });
            let summary = summarize_belief_snapshot(&snapshot);
            acc.record(&summary);
            let actions: Vec<Value> = action_for_visit(game, visit)
                .map(|a| vec![action_json(&a)])
                .unwrap_or_default();
            let sample = json!({
                "schema": "decision_sample/v2",
                "source": "selfplay_frozen",
                "game_uid": game.game_id,
                "view": format!("{}_v{}", game.game_id, visit.side),
                "round": visit.turn,
                "decision": visit.kind,
                "action_semantics": "executed",
                "state": observed_state_json(visit.state, visit.side, &visit.visibility),
                "actions": actions,
                "belief_summary": summary,
                "teacher_truth": teacher_truth_json(visit.state, visit.side, &snapshot),
                "outcome": {"winner_idx": game.winner_idx, "end_reason": game.end_reason},
            });
            *report
                .by_decision
                .entry(visit.kind.to_string())
                .or_insert(0) += 1;
            *report.by_side.entry(visit.side.to_string()).or_insert(0) += 1;
            game_samples.push(sample);
            Ok(())
        })
        .map_err(|e| anyhow::anyhow!("重放 {} 失败: {e}", game.game_id))?;
        report.games += 1;
        report.decisions += game_samples.len() as u64;
        samples.extend(game_samples);
    }
    report.validation_errors = acc.validation_errors;
    report.validation_error_examples = acc.validation_error_examples.clone();
    report.degraded_samples = acc.degraded_samples;
    report.degradation_counts = SummaryAccumulator::sorted_counts(&acc.degradation_counts);
    report.unknown_dimension_counts =
        SummaryAccumulator::sorted_counts(&acc.unknown_dimension_counts);
    report.mask_coverage = acc.mask_coverage.clone();
    report.unique_summary_hashes = acc.summary_hashes.len();
    Ok((samples, report))
}

#[cfg(test)]
mod tests {
    use super::*;

    use battle_core::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
    use battle_core::models::battle_skill_spec::BattleSkillSpec;
    use battle_core::models::battle_state::BattleSide;
    use battle_core::models::battle_team_spec::BattleTeamSpec;
    use battle_core::models::pet_battle_state::PetBattleState;

    fn sample_line(
        view: &str,
        round: i32,
        enemy: Value,
        actions: Value,
        my_cluster: u64,
    ) -> String {
        let state = json!({
            "round": round,
            "players": {"my_uin": 1, "enemy_uin": 2},
            "enemy": enemy,
            "my_on_field": [{"cluster": my_cluster, "name": "己方宠"}],
            "vitals": {"401": {"hp": 443, "energy": 7}},
        });
        json!({
            "schema": "decision_sample/v2",
            "game_uid": "g1",
            "view": view,
            "round": round,
            "decision": "action_selection",
            "action_semantics": "executed",
            "state": state,
            "actions": actions,
            "completeness": {},
        })
        .to_string()
    }

    fn enemy_slots(revealed_name: &str, active: bool, hp: i32) -> Value {
        let mut arr = Vec::new();
        for i in 0..6u64 {
            if i == 0 {
                arr.push(json!({
                    "cluster": 401,
                    "conf_id": 3235,
                    "name": revealed_name,
                    "on_field": active,
                    "battle_attr": {
                        // 故意用对象避免稀疏数组语义；适配器按数组下标读，下面用数组构造。
                    },
                    "stats": null,
                }));
                // 覆盖为真实数组形态（长度 26，[1]=max_hp, [25]=hp）。
                let mut ba = vec![0i64; 26];
                ba[1] = 500;
                ba[25] = hp as i64;
                arr[0]["battle_attr"] = json!(ba);
            } else {
                arr.push(json!({
                    "cluster": 401 + i,
                    "conf_id": null,
                    "name": "",
                    "on_field": false,
                    "battle_attr": [],
                    // 隐藏真值诱饵：即使样本里带这些字段，摘要也不得反映。
                    "hidden_truth_decoy": "SECRET_DECOY_SKILL",
                }));
            }
        }
        Value::Array(arr)
    }

    #[test]
    fn enrich_attaches_summary_and_accumulates_public_observations() {
        let r1 = sample_line(
            "g1_v0",
            1,
            enemy_slots("帅帅魔偶", true, 443),
            json!([
                {"kind": "skill", "side": "my", "skill_id": 100, "actor_slot": 1, "in_skill_bar": true},
                {"kind": "skill", "side": "enemy", "skill_id": 7080131, "actor_slot": 401, "trait_proc": false},
                {"kind": "skill", "side": "enemy", "skill_id": 200188, "actor_slot": 401, "trait_proc": true}
            ]),
            1,
        );
        let r2 = sample_line("g1_v0", 2, enemy_slots("帅帅魔偶", true, 400), json!([]), 1);
        let input = format!("{r1}\n{r2}\n");
        let opts = EnrichOptions {
            anchors: VersionAnchors {
                engine_rev: "test-rev".into(),
                ..Default::default()
            },
        };
        let mut out: Vec<u8> = Vec::new();
        let report = enrich_view_samples(input.as_bytes(), &mut out, &opts).unwrap();
        assert_eq!(report.input_samples, 2);
        assert_eq!(report.output_samples, 2);
        assert_eq!(report.views, 1);
        assert_eq!(report.validation_errors, 0);
        assert_eq!(report.by_decision.get("action_selection"), Some(&2));
        assert_eq!(report.active_without_species, 0);

        let lines: Vec<Value> = String::from_utf8(out)
            .unwrap()
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        assert_eq!(lines.len(), 2);
        // round 1：揭示槽 1 个、技能 0 个（本回合施放尚未进入决策前观测）、active 可见基础值。
        let s1 = &lines[0]["belief_summary"];
        assert_eq!(s1["schema_version"], "belief_summary/v1");
        assert_eq!(s1["features"]["opp.revealed_slot_count"], 1.0);
        assert_eq!(s1["features"]["opp.revealed_skill_count_total"], 0.0);
        assert_eq!(s1["features"]["opp.active.hp"], 443.0);
        assert_eq!(s1["features"]["opp.active.max_hp"], 500.0);
        assert_eq!(s1["features"]["opp.active.energy"], 7.0);
        assert_eq!(s1["features"]["opp.slot.1.revealed"], 0.0);
        assert_eq!(s1["mask"]["opp.slot.1.revealed"], true);
        assert_eq!(s1["mask"]["opp.slot.1.stat.hp.min"], false);
        assert_eq!(s1["features"]["opp.active_revealed"], 1.0);
        // round 2：上一回合敌方实际施放（非特性）已揭示；特性触发不计入。
        let s2 = &lines[1]["belief_summary"];
        assert_eq!(s2["features"]["opp.revealed_skill_count_total"], 1.0);
        assert_eq!(s2["features"]["opp.slot.0.revealed"], 1.0);
        assert!(s2["identity"]["engine_rev"] == "test-rev");
        assert_eq!(s2["identity"]["turn"], 2);
        // 隐藏真值诱饵绝不进入摘要（原样本其它字段按 additive 原样保留）。
        let summary_joined = format!(
            "{}{}",
            lines[0]["belief_summary"], lines[1]["belief_summary"]
        );
        assert!(!summary_joined.contains("SECRET_DECOY_SKILL"));
        assert!(!summary_joined.contains("hidden_truth_decoy"));
        // 原样本字段保留（additive）。
        assert_eq!(lines[0]["schema"], "decision_sample/v2");
        assert_eq!(lines[0]["round"], 1);
        assert!(lines[0]["actions"].is_array());
        assert!(lines[0]["state"]["enemy"].is_array());
        assert!(report.mask_coverage.contains_key("opp.slot.0.stat.hp.min"));
        assert!(report.unique_summary_hashes >= 1);
        assert!(
            report
                .degradation_counts
                .get("opponent_slot_0:base_stats_unavailable")
                .copied()
                .unwrap_or(0)
                == 2
        );
        assert_eq!(
            report
                .degradation_counts
                .get("anchors:rules_hash_missing")
                .copied(),
            Some(2)
        );
    }

    #[test]
    fn enrich_reveals_conf_id_species_when_name_missing() {
        // 真实语料形态：敌方名称可能为空但 conf_id 在协议回合帧全量下发（协议名单口径）。
        let mut enemy = enemy_slots("", true, 321);
        enemy[1]["conf_id"] = json!(3108);
        let r1 = sample_line("g9_v0", 1, enemy, json!([]), 1);
        let mut out: Vec<u8> = Vec::new();
        let report =
            enrich_view_samples(r1.as_bytes(), &mut out, &EnrichOptions::default()).unwrap();
        assert_eq!(report.active_without_species, 0);
        let line: Value = serde_json::from_str(String::from_utf8(out).unwrap().trim()).unwrap();
        let s = &line["belief_summary"];
        assert_eq!(s["features"]["opp.active_revealed"], 1.0);
        assert_eq!(s["features"]["opp.active.hp"], 321.0);
        assert_eq!(s["features"]["opp.slot.0.revealed"], 1.0);
        assert_eq!(s["features"]["opp.slot.1.revealed"], 1.0);
        assert_eq!(s["features"]["opp.revealed_slot_count"], 2.0);
        assert_eq!(s["features"]["opp.slot.2.revealed"], 0.0);
    }

    #[test]
    fn enrich_keeps_original_order_and_handles_forced_switch() {
        let as_r1 = json!({
            "schema": "decision_sample/v2",
            "game_uid": "g1",
            "view": "g1_v0",
            "round": 1,
            "decision": "action_selection",
            "action_semantics": "executed",
            "state": {
                "round": 1,
                "enemy": enemy_slots("甲", true, 300),
                "vitals": {}
            },
            "actions": [{"kind": "skill", "side": "enemy", "skill_id": 999, "actor_slot": 401}],
        });
        let fs_r1 = json!({
            "schema": "decision_sample/v2",
            "game_uid": "g1",
            "view": "g1_v0",
            "round": 1,
            "decision": "forced_switch",
            "action_semantics": "executed",
            "state": {
                "round": 1,
                "enemy": enemy_slots("甲", true, 300),
                "vitals": {}
            },
            "decision_state": {"basis": "faint_packet_sync_vitals", "dead_side": "my", "dead_id": 1},
            "actions": [],
            "label_present": false,
            "label_round": null,
        });
        let input = format!("{as_r1}\n{fs_r1}\n");
        let mut out: Vec<u8> = Vec::new();
        let report =
            enrich_view_samples(input.as_bytes(), &mut out, &EnrichOptions::default()).unwrap();
        assert_eq!(report.input_samples, 2);
        let lines: Vec<Value> = String::from_utf8(out)
            .unwrap()
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        assert_eq!(lines[0]["decision"], "action_selection");
        assert_eq!(lines[1]["decision"], "forced_switch");
        assert_eq!(
            lines[0]["belief_summary"]["identity"]["decision_kind"],
            "action_selection"
        );
        assert_eq!(
            lines[1]["belief_summary"]["identity"]["decision_kind"],
            "forced_switch"
        );
        // forced_switch 用该回合决策前观测（不含同回合刚施放的技能）。
        assert_eq!(
            lines[1]["belief_summary"]["features"]["opp.revealed_skill_count_total"],
            0.0
        );
    }

    fn mk_state() -> BattleState {
        let stat = |v: i32| PetStatsSpec {
            hp: v,
            attack: v,
            magic_attack: v,
            defense: v,
            magic_defense: v,
            speed: v,
        };
        let pet = |name: &str, base: i32| {
            let spec = BattlePetSpec {
                id: format!("id-{name}"),
                name: name.to_string(),
                types: vec!["normal".to_string()],
                level: 60,
                trait_name: Some(format!("trait-{name}")),
                nature_name: Some("开朗".to_string()),
                skills: vec![BattleSkillSpec {
                    id: format!("skill-{name}"),
                    name: format!("技能-{name}"),
                    power: 80,
                    r#type: "normal".to_string(),
                    category: "physical".to_string(),
                    ..Default::default()
                }],
                stats: stat(base + 50),
                base_stats: stat(base),
                ..Default::default()
            };
            let mut p = PetBattleState::new(spec, 1, 300, 5, 10);
            p.current_hp = 250;
            p
        };
        let own = BattleSide {
            team_spec: BattleTeamSpec {
                player_id: "p0".into(),
                player_name: "own".into(),
                pets: vec![],
                resonance_magic: Some("光合治愈".into()),
            },
            pets: vec![pet("己方甲", 120)],
            current_idx: 0,
            lives: 4,
            ..Default::default()
        };
        let enemy = BattleSide {
            team_spec: BattleTeamSpec {
                player_id: "p1".into(),
                player_name: "enemy".into(),
                pets: vec![],
                resonance_magic: None,
            },
            pets: vec![pet("敌人甲", 130), pet("敌人乙", 100)],
            current_idx: 0,
            lives: 4,
            ..Default::default()
        };
        BattleState {
            sides: vec![own, enemy],
            turn: 2,
            ..Default::default()
        }
    }

    #[test]
    fn observed_state_only_exposes_visible_facts_and_teacher_truth_separates() {
        let state = mk_state();
        let mut vis = ObservedVisibility::default();
        vis.enemy_revealed_slots.insert(0);
        vis.enemy_active_basics_visible = true;
        vis.enemy_revealed_skills
            .entry(0)
            .or_default()
            .insert("技能-敌人甲".to_string());
        let observed = observed_state_json(&state, 0, &vis);
        // 观测投影：对手仅揭示槽 0；槽 1 隐藏物种/技能不存在。
        assert_eq!(observed["opponent_observed"].as_array().unwrap().len(), 1);
        assert_eq!(observed["opponent_observed"][0]["species"], "敌人甲");
        assert_eq!(observed["opponent_observed"][0]["hp"], 250);
        let observed_json = observed.to_string();
        assert!(!observed_json.contains("敌人乙"));
        assert!(!observed_json.contains("技能-敌人乙"));
        // 己方全知（用户配置）。
        assert_eq!(observed["own"]["pets"][0]["species"], "己方甲");

        // 教师侧真值单独成字段，含全量隐藏配置与引擎身份。
        let a = VersionAnchors::default();
        let snap = build_belief_snapshot(&BeliefSnapshotInput {
            state: &state,
            side: 0,
            decision_kind: DecisionKind::ActionSelection,
            revision: 0,
            anchors: &a,
            visibility: &vis,
            enemy_model: None,
            team_belief: None,
            intent: None,
        });
        let truth = teacher_truth_json(&state, 0, &snap);
        let truth_json = truth.to_string();
        assert!(truth_json.contains("敌人乙"));
        assert!(truth_json.contains("技能-敌人乙"));
        assert_eq!(
            truth["engine_identity"]["snapshot_hash"],
            snap.snapshot_hash
        );

        // 摘要对隐藏真值不敏感（与直接 summarize 的摘要一致，且不含隐藏名）。
        let summary = summarize_belief_snapshot(&snap);
        assert!(validate_belief_summary(&summary).is_ok());
        let summary_json = serde_json::to_string(&summary).unwrap();
        assert!(!summary_json.contains("敌人乙"));
        assert_eq!(summary.feature("opp.active.hp"), Some(250.0));
        assert_eq!(summary.feature("opp.revealed_skill_count_total"), Some(1.0));
    }

    #[test]
    fn action_json_maps_all_variants() {
        let skill = action_json(&BattleAction::UseSkill {
            skill_index: 2,
            use_resonance: true,
            skill_choice: Some(battle_core::models::skill_choice::SkillChoice::Dark),
        });
        assert_eq!(skill["kind"], "skill");
        assert_eq!(skill["skill_index"], 2);
        assert_eq!(skill["skill_choice"], "dark");
        let sw = action_json(&BattleAction::SwitchPet {
            pet_index: 3,
            use_resonance: false,
        });
        assert_eq!(sw["kind"], "switch");
        assert_eq!(sw["pet_index"], 3);
        assert_eq!(
            action_json(&BattleAction::ResonanceOnly)["kind"],
            "resonance_only"
        );
        assert_eq!(action_json(&BattleAction::Wait)["kind"], "wait");
    }

    #[test]
    fn enrich_rejects_interleaved_view_blocks() {
        let a = sample_line("g1_v0", 1, enemy_slots("甲", true, 300), json!([]), 1);
        let b = sample_line("g1_v1", 1, enemy_slots("乙", true, 300), json!([]), 2);
        let c = sample_line("g1_v0", 2, enemy_slots("甲", true, 290), json!([]), 1);
        let input = format!("{a}\n{b}\n{c}\n");
        let err = enrich_view_samples(input.as_bytes(), &mut Vec::new(), &EnrichOptions::default())
            .unwrap_err();
        assert!(
            err.to_string().contains("交错/不连续"),
            "应显式拒绝视图块交错，实际: {err}"
        );
    }

    #[test]
    fn cluster_identity_preserves_reveal_across_enemy_reorder() {
        let enemy = enemy_slots("甲", true, 300);
        let r1 = sample_line(
            "g2_v0",
            1,
            enemy.clone(),
            json!([{"kind": "skill", "side": "enemy", "skill_id": 555, "actor_slot": 401}]),
            1,
        );
        // round2：同一 cluster 401 移到数组末尾且 name/conf_id 均空、on_field=false；
        // 累积观测按 cluster 归键，仍把揭示物种/技能归到当前槽位 5。
        let mut enemy2 = enemy;
        {
            let arr = enemy2.as_array_mut().unwrap();
            arr[0]["name"] = json!("");
            arr[0]["on_field"] = json!(false);
            arr[0]["conf_id"] = json!(null);
            arr.rotate_left(1);
        }
        let r2 = sample_line("g2_v0", 2, enemy2, json!([]), 1);
        let input = format!("{r1}\n{r2}\n");
        let mut out: Vec<u8> = Vec::new();
        enrich_view_samples(input.as_bytes(), &mut out, &EnrichOptions::default()).unwrap();
        let lines: Vec<Value> = String::from_utf8(out)
            .unwrap()
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        let s2 = &lines[1]["belief_summary"];
        assert_eq!(s2["features"]["opp.slot.5.revealed"], 1.0);
        assert_eq!(s2["features"]["opp.slot.0.revealed"], 0.0);
        assert_eq!(s2["features"]["opp.revealed_skill_count_total"], 1.0);
        assert_eq!(s2["features"]["opp.revealed_slot_count"], 1.0);
    }
}
