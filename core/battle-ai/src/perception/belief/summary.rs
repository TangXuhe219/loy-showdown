//! `belief_summary/v1`：信念快照 → 决策样本 / 训练特征摘要（ADR-487 D5 · Batch D）。
//!
//! ## 当前实际实现效果
//! - **单一投影**：`summarize_belief_snapshot(&BeliefSnapshot) -> BeliefSummary` 是
//!   信念快照到训练/诊断特征的唯一出口（不另拼特征，L1-016）；纯函数、无 IO、同输入
//!   逐字节一致（BTreeMap 规范化 + FNV-1a64 `summary_hash`）。
//! - **未知显式 mask**：`mask` 覆盖固定 feature catalog 全键；`mask=true` ⇔ 键在
//!   `features` 且值为有限数；`mask=false` 的键**不得**出现在 `features`（未知不填点值，
//!   L1-019）。
//! - **来源闭集**：`sources` 给出每个特征键的预期来源（`BeliefSource`，无视觉来源，
//!   L1-020）；`validate_belief_summary` 校验与 catalog 一致。
//! - **身份与版本锚**：`SummaryIdentity` 只含学生侧安全坐标（ADR-474 D1 的 revision /
//!   turn / side / decision_kind + engine_rev / rules_hash / db_hash）与
//!   `anchors.{prior_version, calibration_version}`；刻意不含引擎态 `epoch` /
//!   `state_fingerprint`（是对全知状态的哈希），保证摘要对未揭示隐藏真值不变。
//! - **降级显式**：`degraded = !degradations.is_empty()`；原因码原样透传快照
//!   `degradations`。
//! - **own 侧事实不在 features 中**（属样本 observed state / 用户配置，避免重复与漂移）；
//!   摘要聚焦对手信念、不确定性、降级与版本锚。
//!
//! 合规：✅ L1-016 / L1-018 / L1-019 / L1-020；ADR-140 / ADR-179 observed 红线；F12。

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use super::snapshot::{
    fnv1a64_hex, BeliefSnapshot, BeliefSource, DecisionKind, BELIEF_SNAPSHOT_SCHEMA,
};

/// 契约版本（字段形态/特征键集变化必须升版本）。
pub const BELIEF_SUMMARY_SCHEMA: &str = "belief_summary/v1";
/// 固定槽位表覆盖的对手槽位数（6v6 标准；槽位 0..6 的特征键恒在 catalog 中）。
pub const BELIEF_SUMMARY_SLOTS: usize = 6;
/// 面板六维名（与 ADR-478 `StatIntervalOut` / `belief_snapshot` 字段名同源）。
pub const BELIEF_SUMMARY_STAT_DIMS: [&str; 6] = [
    "hp",
    "attack",
    "magic_attack",
    "defense",
    "magic_defense",
    "speed",
];

/// 版本锚摘要（与快照 `static_hidden.prior_version` / `uncertainty.calibration_version`
/// 同源；缺失为 None，不伪造版本串）。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SummaryAnchors {
    #[serde(default)]
    pub prior_version: Option<String>,
    #[serde(default)]
    pub calibration_version: Option<String>,
}

/// 决策点坐标（学生侧安全子集）：只含与隐藏真值无关的坐标与版本锚。
///
/// 刻意不含引擎态 `epoch` / `state_fingerprint`：两者是对**全知状态**（含未揭示对手
/// 配置/血量）的哈希，不得进入学生输入（ADR-140/179 observed 红线）；需要审计全知
/// 身份时由教师/诊断侧单独留存。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SummaryIdentity {
    #[serde(default)]
    pub revision: u32,
    #[serde(default)]
    pub turn: i32,
    /// 观察者侧：引擎源（selfplay/在线快照）为真实侧 0/1（= 观察者）；协议观测适配器
    /// 固定 0（视图内观察者归一，样本 `view` 区分视角；dual 合并用 `_a`/`_b` 键区分）。
    #[serde(default)]
    pub side: usize,
    #[serde(default)]
    pub decision_kind: DecisionKind,
    #[serde(default)]
    pub engine_rev: String,
    #[serde(default)]
    pub rules_hash: String,
    #[serde(default)]
    pub db_hash: String,
}

/// 决策样本里的信念摘要（`belief_summary/v1`，additive 挂在 `decision_sample/v2`）。
///
/// 学生输入安全：仅由信念快照的观测/信念块投影而来，对未揭示隐藏真值不变
/// （`summary_hash` 同输入确定）。
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct BeliefSummary {
    #[serde(default)]
    pub schema_version: String,
    #[serde(default)]
    pub source_snapshot_schema: String,
    /// 本摘要自身内容哈希（FNV-1a64；`summary_hash` 字段置空后对规范化 JSON 计算）。
    #[serde(default)]
    pub summary_hash: String,
    /// 决策点坐标（学生侧安全子集；不含全知状态指纹）。
    #[serde(default)]
    pub identity: SummaryIdentity,
    #[serde(default)]
    pub anchors: SummaryAnchors,
    /// 任一降级/缺失原因码存在（= `!degradations.is_empty()`）。
    #[serde(default)]
    pub degraded: bool,
    #[serde(default)]
    pub degradations: Vec<String>,
    /// 已知数值特征（键 ∈ catalog；**仅** `mask=true` 的键有值）。
    #[serde(default)]
    pub features: BTreeMap<String, f64>,
    /// 特征可用性掩码（覆盖 catalog 全键；false = 未知/缺失，特征值不得填点值）。
    #[serde(default)]
    pub mask: BTreeMap<String, bool>,
    /// 每个特征键的预期来源（BeliefSource 闭集；无视觉来源，L1-020）。
    #[serde(default)]
    pub sources: BTreeMap<String, BeliefSource>,
    #[serde(default)]
    pub unknown_dimensions: Vec<String>,
    #[serde(default)]
    pub known_dimensions: Vec<String>,
}

impl BeliefSummary {
    /// 规范化 JSON（serde_json 对象键按结构体顺序 / BTreeMap 排序，稳定）。
    pub fn canonical_json(&self) -> String {
        serde_json::to_string(self).expect("belief summary 必须可序列化")
    }

    /// 重算内容哈希（`summary_hash` 置空后对规范化 JSON 做 FNV-1a64）。
    pub fn compute_content_hash(&self) -> String {
        let mut clone = self.clone();
        clone.summary_hash.clear();
        let bytes = serde_json::to_vec(&clone).expect("belief summary 必须可序列化");
        fnv1a64_hex(&bytes)
    }

    /// 哈希是否与当前内容一致（审计/缓存键校验）。
    pub fn hash_is_valid(&self) -> bool {
        !self.summary_hash.is_empty() && self.summary_hash == self.compute_content_hash()
    }

    /// 取已知特征值（mask=false ⇒ None；调用方勿把 None 当 0 用）。
    pub fn feature(&self, key: &str) -> Option<f64> {
        self.features.get(key).copied()
    }

    /// 特征是否已知（mask=true）。
    pub fn is_known(&self, key: &str) -> bool {
        self.mask.get(key).copied().unwrap_or(false)
    }
}

/// 固定特征 catalog：键 → 预期来源（单一真相源；`summarize` 与 `validate` 共用）。
///
/// 特征键语义（`opp.*` = 对手可见/信念；`team_belief.*` = 队伍候选先验；
/// `intent.*` = 意图后验；`policy.*` = 对手倾向；`uncertainty.*` = 不确定性摘要）：
/// - `snapshot.hash_valid` / `degradation.count`：快照内容自洽性与降级计数；
/// - `opp.revealed_slot_count` / `opp.active_revealed`：已揭示槽数与是否可见当前出战；
/// - `opp.active.{hp,max_hp,energy,status_count}`：仅 active 可见基础事实（缺失 mask=false）；
/// - `opp.revealed_skill_count_total` / `opp.revealed_skill_slot_count_total`：
///   已揭示技能数（无序/保序号位）合计；`opp.revealed_trait_count` /
///   `opp.revealed_form_count`：已揭示特性/形态槽数；
/// - `opp.slot.{i}.{present,revealed,stats_interval_available,unknown_field_count}`：
///   槽位静态信念摘要；`opp.slot.{i}.stat.{dim}.{min,max}`：ADR-478 合法区间端点
///   （仅区间可得时 mask=true，未知培养/个体/性格，禁止点值）；
/// - `team_belief.*`：队伍候选概率摘要（provided/team_known/unrevealed_slots/
///   revealed_species_count/candidate_count/top_candidate_prob）；
/// - `intent.*`：意图后验摘要（available/alive_count/hypothesis_count/top_weight/
///   effective_hypotheses，非 available 时 top_weight/effective 为 mask=false）；
/// - `policy.*`：对手倾向摘要（available/observed_turns/style_posterior_count/
///   top_style_prob/attack|switch|other_count/top_action_identity_count）；
/// - `uncertainty.*`：未知/已知维度计数、有效队伍候选数、有效世界数（Batch B+ 才有）。
pub fn feature_catalog() -> BTreeMap<String, BeliefSource> {
    let mut m = BTreeMap::new();
    let mut add = |key: String, src: BeliefSource| {
        m.insert(key, src);
    };
    add("snapshot.hash_valid".into(), BeliefSource::Engine);
    add("degradation.count".into(), BeliefSource::Engine);
    add(
        "uncertainty.unknown_dimension_count".into(),
        BeliefSource::Engine,
    );
    add(
        "uncertainty.known_dimension_count".into(),
        BeliefSource::Engine,
    );
    add(
        "uncertainty.effective_team_candidates".into(),
        BeliefSource::PriorHost,
    );
    add("uncertainty.effective_worlds".into(), BeliefSource::Engine);

    add("opp.revealed_slot_count".into(), BeliefSource::Protocol);
    add("opp.active_revealed".into(), BeliefSource::Protocol);
    add("opp.active.hp".into(), BeliefSource::Protocol);
    add("opp.active.max_hp".into(), BeliefSource::Protocol);
    add("opp.active.energy".into(), BeliefSource::Protocol);
    add("opp.active.status_count".into(), BeliefSource::Protocol);
    add(
        "opp.revealed_skill_count_total".into(),
        BeliefSource::Protocol,
    );
    add(
        "opp.revealed_skill_slot_count_total".into(),
        BeliefSource::Protocol,
    );
    add("opp.revealed_trait_count".into(), BeliefSource::Protocol);
    add("opp.revealed_form_count".into(), BeliefSource::Protocol);

    for i in 0..BELIEF_SUMMARY_SLOTS {
        add(format!("opp.slot.{i}.present"), BeliefSource::Protocol);
        add(format!("opp.slot.{i}.revealed"), BeliefSource::Protocol);
        add(
            format!("opp.slot.{i}.stats_interval_available"),
            BeliefSource::Interval,
        );
        add(
            format!("opp.slot.{i}.unknown_field_count"),
            BeliefSource::Protocol,
        );
        for dim in BELIEF_SUMMARY_STAT_DIMS {
            add(
                format!("opp.slot.{i}.stat.{dim}.min"),
                BeliefSource::Interval,
            );
            add(
                format!("opp.slot.{i}.stat.{dim}.max"),
                BeliefSource::Interval,
            );
        }
    }

    for (key, src) in [
        ("team_belief.provided", BeliefSource::PriorHost),
        ("team_belief.team_known", BeliefSource::PriorHost),
        ("team_belief.unrevealed_slots", BeliefSource::PriorHost),
        (
            "team_belief.revealed_species_count",
            BeliefSource::PriorHost,
        ),
        ("team_belief.candidate_count", BeliefSource::PriorHost),
        ("team_belief.top_candidate_prob", BeliefSource::PriorHost),
    ] {
        add(key.into(), src);
    }

    for (key, src) in [
        ("intent.available", BeliefSource::Inference),
        ("intent.alive_count", BeliefSource::Inference),
        ("intent.hypothesis_count", BeliefSource::Inference),
        ("intent.top_weight", BeliefSource::Inference),
        ("intent.effective_hypotheses", BeliefSource::Inference),
    ] {
        add(key.into(), src);
    }

    for (key, src) in [
        ("policy.available", BeliefSource::Engine),
        ("policy.observed_turns", BeliefSource::Engine),
        ("policy.style_posterior_count", BeliefSource::Engine),
        ("policy.top_style_prob", BeliefSource::Engine),
        ("policy.attack_count", BeliefSource::Engine),
        ("policy.switch_count", BeliefSource::Engine),
        ("policy.other_count", BeliefSource::Engine),
        ("policy.top_action_identity_count", BeliefSource::Engine),
    ] {
        add(key.into(), src);
    }
    m
}

/// 从 `belief_snapshot/v1` 生成 `belief_summary/v1`（纯函数、只读快照字段）。
///
/// 该函数不读写快照之外任何隐藏真值；同一快照两次调用逐字节一致。
pub fn summarize_belief_snapshot(snapshot: &BeliefSnapshot) -> BeliefSummary {
    let catalog = feature_catalog();
    let mut mask: BTreeMap<String, bool> = catalog.keys().map(|k| (k.clone(), false)).collect();
    let sources = catalog;
    let mut features: BTreeMap<String, f64> = BTreeMap::new();

    let mut set = |key: &str, value: f64| {
        // 只接受有限数且仅写 catalog 内键；未知/非法值保持 mask=false（不填点值）。
        if value.is_finite() && mask.contains_key(key) {
            features.insert(key.to_string(), value);
            mask.insert(key.to_string(), true);
        }
    };

    // ── 快照元信息 ──
    set(
        "snapshot.hash_valid",
        if snapshot.hash_is_valid() { 1.0 } else { 0.0 },
    );
    set("degradation.count", snapshot.degradations.len() as f64);

    // ── uncertainty ──
    set(
        "uncertainty.unknown_dimension_count",
        snapshot.uncertainty.unknown_dimensions.len() as f64,
    );
    set(
        "uncertainty.known_dimension_count",
        snapshot.uncertainty.known_dimensions.len() as f64,
    );
    if let Some(v) = snapshot.uncertainty.effective_team_candidates {
        set("uncertainty.effective_team_candidates", v);
    }
    if let Some(v) = snapshot.uncertainty.effective_worlds {
        set("uncertainty.effective_worlds", v);
    }

    // ── revealed（对手公开事实；own 侧不入摘要）──
    let opp = &snapshot.revealed.opponent_pets;
    set("opp.revealed_slot_count", opp.len() as f64);
    let active = opp.iter().find(|p| p.active);
    set(
        "opp.active_revealed",
        if active.is_some() { 1.0 } else { 0.0 },
    );
    if let Some(a) = active {
        if let Some(v) = a.hp {
            set("opp.active.hp", v as f64);
        }
        if let Some(v) = a.max_hp {
            set("opp.active.max_hp", v as f64);
        }
        if let Some(v) = a.energy {
            set("opp.active.energy", v as f64);
        }
        if let Some(statuses) = &a.statuses {
            set("opp.active.status_count", statuses.len() as f64);
        }
    }
    set(
        "opp.revealed_skill_count_total",
        opp.iter()
            .map(|p| p.revealed_skills.len() as u64)
            .sum::<u64>() as f64,
    );
    set(
        "opp.revealed_skill_slot_count_total",
        opp.iter()
            .map(|p| p.revealed_skill_slots.len() as u64)
            .sum::<u64>() as f64,
    );
    set(
        "opp.revealed_trait_count",
        opp.iter().filter(|p| p.revealed_trait.is_some()).count() as f64,
    );
    set(
        "opp.revealed_form_count",
        opp.iter().filter(|p| p.revealed_form.is_some()).count() as f64,
    );

    // ── static_hidden 对手槽位（0..6 固定键）──
    for i in 0..BELIEF_SUMMARY_SLOTS {
        let prefix = format!("opp.slot.{i}");
        let entry = snapshot
            .static_hidden
            .opponent_slots
            .iter()
            .find(|s| s.slot == i);
        match entry {
            None => {
                set(&format!("{prefix}.present"), 0.0);
                set(&format!("{prefix}.revealed"), 0.0);
                set(&format!("{prefix}.stats_interval_available"), 0.0);
                set(&format!("{prefix}.unknown_field_count"), 0.0);
            }
            Some(slot) => {
                set(&format!("{prefix}.present"), 1.0);
                set(
                    &format!("{prefix}.revealed"),
                    if slot.revealed { 1.0 } else { 0.0 },
                );
                set(
                    &format!("{prefix}.unknown_field_count"),
                    slot.unknown_fields.len() as f64,
                );
                if let Some(interval) = &slot.stat_interval {
                    set(&format!("{prefix}.stats_interval_available"), 1.0);
                    let ranges = [
                        ("hp", &interval.hp),
                        ("attack", &interval.attack),
                        ("magic_attack", &interval.magic_attack),
                        ("defense", &interval.defense),
                        ("magic_defense", &interval.magic_defense),
                        ("speed", &interval.speed),
                    ];
                    for (dim, range) in ranges {
                        set(&format!("{prefix}.stat.{dim}.min"), range.min as f64);
                        set(&format!("{prefix}.stat.{dim}.max"), range.max as f64);
                    }
                } else {
                    set(&format!("{prefix}.stats_interval_available"), 0.0);
                }
            }
        }
    }

    // ── team_belief ──
    let tb = &snapshot.static_hidden.team_belief;
    set(
        "team_belief.provided",
        if tb.status == "provided" { 1.0 } else { 0.0 },
    );
    set(
        "team_belief.team_known",
        if tb.team_known { 1.0 } else { 0.0 },
    );
    set("team_belief.unrevealed_slots", tb.unrevealed_slots as f64);
    set(
        "team_belief.revealed_species_count",
        tb.revealed_species.len() as f64,
    );
    set(
        "team_belief.candidate_count",
        tb.candidate_probs.len() as f64,
    );
    let top_candidate = tb
        .candidate_probs
        .iter()
        .map(|c| c.probability)
        .filter(|p| p.is_finite())
        .fold(None::<f64>, |acc, p| Some(acc.map_or(p, |a| a.max(p))));
    if let Some(v) = top_candidate {
        set("team_belief.top_candidate_prob", v);
    }

    // ── intent ──
    let it = &snapshot.intent;
    let intent_available = it.status == "available";
    set("intent.available", if intent_available { 1.0 } else { 0.0 });
    set("intent.alive_count", it.alive_count as f64);
    set("intent.hypothesis_count", it.hypotheses.len() as f64);
    if let Some(v) = it.top_weight {
        set("intent.top_weight", v);
    }
    if intent_available {
        set("intent.effective_hypotheses", it.effective_hypotheses);
    }

    // ── policy ──
    let pol = &snapshot.policy;
    let policy_available = pol.status == "available";
    set("policy.available", if policy_available { 1.0 } else { 0.0 });
    set("policy.observed_turns", pol.observed_turns as f64);
    set(
        "policy.style_posterior_count",
        pol.style_posterior.len() as f64,
    );
    let top_style = pol
        .style_posterior
        .iter()
        .map(|s| s.probability)
        .filter(|p| p.is_finite())
        .fold(None::<f64>, |acc, p| Some(acc.map_or(p, |a| a.max(p))));
    if let Some(v) = top_style {
        set("policy.top_style_prob", v);
    }
    if !pol.action_kind_counts.is_empty() {
        for (kind, key) in [
            ("attack", "policy.attack_count"),
            ("switch", "policy.switch_count"),
            ("other", "policy.other_count"),
        ] {
            if let Some(c) = pol.action_kind_counts.iter().find(|c| c.kind == kind) {
                set(key, c.count as f64);
            }
        }
    }
    set(
        "policy.top_action_identity_count",
        pol.top_action_identities.len() as f64,
    );

    let mut summary = BeliefSummary {
        schema_version: BELIEF_SUMMARY_SCHEMA.to_string(),
        source_snapshot_schema: snapshot.schema_version.clone(),
        summary_hash: String::new(),
        identity: SummaryIdentity {
            revision: snapshot.identity.revision,
            turn: snapshot.identity.turn,
            side: snapshot.identity.side,
            decision_kind: snapshot.identity.decision_kind,
            engine_rev: snapshot.identity.engine_rev.clone(),
            rules_hash: snapshot.identity.rules_hash.clone(),
            db_hash: snapshot.identity.db_hash.clone(),
        },
        anchors: SummaryAnchors {
            prior_version: snapshot.static_hidden.prior_version.clone(),
            calibration_version: snapshot.uncertainty.calibration_version.clone(),
        },
        degraded: !snapshot.degradations.is_empty(),
        degradations: snapshot.degradations.clone(),
        features,
        mask,
        sources,
        unknown_dimensions: snapshot.uncertainty.unknown_dimensions.clone(),
        known_dimensions: snapshot.uncertainty.known_dimensions.clone(),
    };
    summary.summary_hash = summary.compute_content_hash();
    summary
}

fn is_hex16(s: &str) -> bool {
    s.len() == 16 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

fn is_sorted_unique(v: &[String]) -> bool {
    v.windows(2).all(|w| w[0] < w[1])
}

/// 校验摘要与 `belief_summary/v1` 契约（样本 schema/版本闸 + mask/来源不变量）。
///
/// 失败返回全部违规项（不短路，便于数据闸一次报告全部问题）。
pub fn validate_belief_summary(summary: &BeliefSummary) -> Result<(), Vec<String>> {
    let mut errs: Vec<String> = Vec::new();
    let catalog = feature_catalog();

    if summary.schema_version != BELIEF_SUMMARY_SCHEMA {
        errs.push(format!(
            "schema_version 非法: `{}`（预期 `{BELIEF_SUMMARY_SCHEMA}`）",
            summary.schema_version
        ));
    }
    if summary.source_snapshot_schema != BELIEF_SNAPSHOT_SCHEMA {
        errs.push(format!(
            "source_snapshot_schema 非法: `{}`（预期 `{BELIEF_SNAPSHOT_SCHEMA}`）",
            summary.source_snapshot_schema
        ));
    }
    if !is_hex16(&summary.summary_hash) {
        errs.push("summary_hash 必须为 16 位十六进制".to_string());
    }
    if summary.summary_hash != summary.compute_content_hash() {
        errs.push("summary_hash 与内容不一致".to_string());
    }
    if summary.degraded != !summary.degradations.is_empty() {
        errs.push("degraded 必须等于 degradations 非空".to_string());
    }
    if !is_sorted_unique(&summary.degradations) {
        errs.push("degradations 必须升序且去重".to_string());
    }
    if !is_sorted_unique(&summary.unknown_dimensions) {
        errs.push("unknown_dimensions 必须升序且去重".to_string());
    }
    if !is_sorted_unique(&summary.known_dimensions) {
        errs.push("known_dimensions 必须升序且去重".to_string());
    }

    let catalog_keys: Vec<&String> = catalog.keys().collect();
    let mask_keys: Vec<&String> = summary.mask.keys().collect();
    if catalog_keys != mask_keys {
        errs.push("mask 键集必须与 feature catalog 完全一致".to_string());
    }
    let source_keys: Vec<&String> = summary.sources.keys().collect();
    if catalog_keys != source_keys {
        errs.push("sources 键集必须与 feature catalog 完全一致".to_string());
    }

    for (key, expected_source) in &catalog {
        if let Some(src) = summary.sources.get(key) {
            if src != expected_source {
                errs.push(format!(
                    "sources[{key}]={} 与 catalog 预期 {} 不一致",
                    src.as_str(),
                    expected_source.as_str()
                ));
            }
        }
        let known = summary.mask.get(key).copied().unwrap_or(false);
        match (known, summary.features.get(key)) {
            (true, Some(v)) if v.is_finite() => {}
            (true, Some(_)) => errs.push(format!("features[{key}] 非有限数")),
            (true, None) => errs.push(format!("mask[{key}]=true 但 features 缺值")),
            (false, Some(_)) => errs.push(format!(
                "mask[{key}]=false 但 features 填了点值（未知项不得填点值，L1-019）"
            )),
            (false, None) => {}
        }
    }
    for key in summary.features.keys() {
        if !catalog.contains_key(key) {
            errs.push(format!("features 含 catalog 外键 `{key}`"));
        }
    }

    if errs.is_empty() {
        Ok(())
    } else {
        Err(errs)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    use battle_core::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
    use battle_core::models::battle_skill_spec::BattleSkillSpec;
    use battle_core::models::battle_state::{BattleSide, BattleState};
    use battle_core::models::battle_team_spec::BattleTeamSpec;
    use battle_core::models::pet_battle_state::PetBattleState;

    use crate::perception::belief::snapshot::{
        build_belief_snapshot, BeliefSnapshotInput, DecisionKind, ObservedVisibility,
        VersionAnchors,
    };

    fn mk_pet(name: &str, base: i32, skill: &str) -> PetBattleState {
        let stat = |v: i32| PetStatsSpec {
            hp: v,
            attack: v,
            magic_attack: v,
            defense: v,
            magic_defense: v,
            speed: v,
        };
        let spec = BattlePetSpec {
            id: format!("id-{name}"),
            name: name.to_string(),
            types: vec!["normal".to_string()],
            level: 60,
            trait_name: Some(format!("trait-{name}")),
            nature_name: Some("开朗".to_string()),
            skills: vec![BattleSkillSpec {
                id: format!("skill-{name}"),
                name: skill.to_string(),
                power: 80,
                r#type: "normal".to_string(),
                category: "physical".to_string(),
                ..Default::default()
            }],
            stats: stat(base + 50),
            base_stats: stat(base),
            ..Default::default()
        };
        let mut pet = PetBattleState::new(spec, 1, 300, 5, 10);
        pet.current_hp = 250;
        pet
    }

    fn mk_state(enemy_backline_name: &str, enemy_skill: &str) -> BattleState {
        let own = BattleSide {
            team_spec: BattleTeamSpec {
                player_id: "p0".into(),
                player_name: "own".into(),
                pets: vec![],
                resonance_magic: Some("光合治愈".into()),
            },
            pets: vec![mk_pet("己方甲", 120, "光合"), mk_pet("己方乙", 110, "撞击")],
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
            pets: vec![
                mk_pet("ENEMY_SECRET_SPECIES", 130, enemy_skill),
                mk_pet(enemy_backline_name, 100, "SECRET_SKILL_2"),
            ],
            current_idx: 0,
            lives: 4,
            ..Default::default()
        };
        BattleState {
            sides: vec![own, enemy],
            turn: 3,
            ..Default::default()
        }
    }

    fn anchors() -> VersionAnchors {
        VersionAnchors {
            engine_rev: "rev-test".into(),
            rules_hash: "rules-test".into(),
            db_hash: "db-test".into(),
            prior_version: None,
            calibration_version: None,
        }
    }

    fn visible_active_only() -> ObservedVisibility {
        let mut vis = ObservedVisibility::default();
        vis.enemy_revealed_slots.insert(0);
        vis.enemy_active_basics_visible = true;
        vis
    }

    fn build(state: &BattleState, vis: &ObservedVisibility) -> BeliefSnapshot {
        let a = anchors();
        build_belief_snapshot(&BeliefSnapshotInput {
            state,
            side: 0,
            decision_kind: DecisionKind::ActionSelection,
            revision: 0,
            anchors: &a,
            visibility: vis,
            enemy_model: None,
            team_belief: None,
            intent: None,
        })
    }

    #[test]
    fn summary_is_deterministic_and_valid() {
        let state = mk_state("ENEMY_HIDDEN_BACKLINE", "SECRET_SKILL");
        let vis = visible_active_only();
        let snap = build(&state, &vis);
        let a = summarize_belief_snapshot(&snap);
        let b = summarize_belief_snapshot(&snap);
        assert_eq!(a.canonical_json(), b.canonical_json());
        assert_eq!(a.summary_hash, b.summary_hash);
        assert!(a.hash_is_valid());
        assert_eq!(a.schema_version, BELIEF_SUMMARY_SCHEMA);
        assert_eq!(a.source_snapshot_schema, BELIEF_SNAPSHOT_SCHEMA);
        assert_eq!(a.identity.decision_kind, DecisionKind::ActionSelection);
        assert_eq!(a.identity.turn, 3);
        assert_eq!(a.identity.engine_rev, "rev-test");
        assert!(validate_belief_summary(&a).is_ok());
        assert!(a.degraded);
        assert!(a.degradations.contains(&"team_belief:absent".to_string()));
        assert!(a.degradations.contains(&"intent:disabled".to_string()));
        assert!(a.degradations.contains(&"policy:absent".to_string()));
        assert_eq!(a.degradations, {
            let mut d = a.degradations.clone();
            d.sort();
            d.dedup();
            d
        });
    }

    #[test]
    fn hidden_truth_change_does_not_change_summary() {
        let vis = visible_active_only();
        let s1 = mk_state("ENEMY_HIDDEN_BACKLINE", "SECRET_SKILL");
        let s2 = mk_state("ANOTHER_HIDDEN_NAME", "OTHER_SECRET_SKILL");
        let a = summarize_belief_snapshot(&build(&s1, &vis));
        let b = summarize_belief_snapshot(&build(&s2, &vis));
        assert_eq!(a.canonical_json(), b.canonical_json());
        assert_eq!(a.summary_hash, b.summary_hash);
        // 摘要文本不得出现未揭示隐藏真值（技能/后备物种名）。
        let text = a.canonical_json();
        assert!(!text.contains("ANOTHER_HIDDEN_NAME"));
        assert!(!text.contains("OTHER_SECRET_SKILL"));
        assert!(!text.contains("SECRET_SKILL_2"));
    }

    #[test]
    fn mask_false_never_carries_point_values() {
        // 默认可见性：不揭示任何敌方槽位（最保守）。
        let state = mk_state("ENEMY_HIDDEN_BACKLINE", "SECRET_SKILL");
        let vis = ObservedVisibility::default();
        let snap = build(&state, &vis);
        let s = summarize_belief_snapshot(&snap);
        assert!(validate_belief_summary(&s).is_ok());
        assert_eq!(s.feature("opp.revealed_slot_count"), Some(0.0));
        assert_eq!(s.feature("opp.active_revealed"), Some(0.0));
        assert!(!s.is_known("opp.active.hp"));
        assert_eq!(s.feature("opp.slot.0.revealed"), Some(0.0));
        assert!(!s.is_known("opp.slot.0.stat.hp.min"));
        assert!(!s.is_known("opp.slot.0.stat.speed.max"));
        assert!(!s.is_known("intent.top_weight"));
        assert!(!s.is_known("policy.top_style_prob"));
        assert_eq!(s.feature("opp.slot.0.present"), Some(1.0));
        assert_eq!(s.feature("opp.slot.0.revealed"), Some(0.0));
        // 未知项不得有任何点值落入 features。
        assert!(s
            .features
            .keys()
            .all(|k| !k.contains("stat.") && !k.ends_with(".hp")));
        // mask=false ⇔ features 无键（validate 已查；此处再直接断言）。
        for (k, known) in &s.mask {
            assert_eq!(*known, s.features.contains_key(k), "key={k}");
        }
    }

    #[test]
    fn revealed_facts_and_interval_drive_features() {
        let state = mk_state("ENEMY_HIDDEN_BACKLINE", "SECRET_SKILL");
        let mut vis = visible_active_only();
        vis.enemy_revealed_skills
            .entry(0)
            .or_default()
            .insert("SECRET_SKILL".to_string());
        vis.enemy_revealed_skill_slots
            .entry(0)
            .or_default()
            .insert(1, "SECRET_SKILL".to_string());
        vis.enemy_revealed_traits
            .insert(0, "trait-ENEMY_SECRET_SPECIES".to_string());
        let snap = build(&state, &vis);
        let s = summarize_belief_snapshot(&snap);
        assert!(validate_belief_summary(&s).is_ok());
        assert_eq!(s.feature("opp.active_revealed"), Some(1.0));
        assert_eq!(s.feature("opp.active.hp"), Some(250.0));
        assert_eq!(s.feature("opp.active.max_hp"), Some(300.0));
        assert_eq!(s.feature("opp.active.energy"), Some(5.0));
        assert_eq!(s.feature("opp.active.status_count"), Some(0.0));
        assert_eq!(s.feature("opp.revealed_slot_count"), Some(1.0));
        assert_eq!(s.feature("opp.revealed_skill_count_total"), Some(1.0));
        assert_eq!(s.feature("opp.revealed_skill_slot_count_total"), Some(1.0));
        assert_eq!(s.feature("opp.revealed_trait_count"), Some(1.0));
        assert_eq!(s.feature("opp.slot.0.revealed"), Some(1.0));
        assert_eq!(s.feature("opp.slot.0.stats_interval_available"), Some(1.0));
        assert!(s.is_known("opp.slot.0.stat.hp.min"));
        assert!(s.is_known("opp.slot.0.stat.hp.max"));
        assert!(
            s.feature("opp.slot.0.stat.hp.max").unwrap()
                >= s.feature("opp.slot.0.stat.hp.min").unwrap()
        );
        assert_eq!(s.feature("opp.slot.1.revealed"), Some(0.0));
        assert!(!s.is_known("opp.slot.1.stat.hp.min"));
        assert_eq!(
            s.sources.get("opp.slot.0.stat.hp.min"),
            Some(&BeliefSource::Interval)
        );
        assert_eq!(
            s.sources.get("opp.active.hp"),
            Some(&BeliefSource::Protocol)
        );
        assert_eq!(
            s.sources.get("policy.observed_turns"),
            Some(&BeliefSource::Engine)
        );
        assert_eq!(
            s.sources.get("team_belief.candidate_count"),
            Some(&BeliefSource::PriorHost)
        );
        assert_eq!(
            s.sources.get("intent.available"),
            Some(&BeliefSource::Inference)
        );
        // 视觉不是合法来源（BeliefSource 无 Vision 枚举）。
        assert!(s.sources.values().all(|src| src.as_str() != "vision"));
    }

    #[test]
    fn structured_blocks_map_to_features() {
        let mut snap = BeliefSnapshot::default();
        snap.schema_version = BELIEF_SNAPSHOT_SCHEMA.to_string();
        snap.static_hidden.team_belief.status = "provided".into();
        snap.static_hidden.team_belief.team_known = false;
        snap.static_hidden.team_belief.unrevealed_slots = 3;
        snap.static_hidden
            .team_belief
            .revealed_species
            .push("甲".into());
        snap.static_hidden.team_belief.candidate_probs = vec![
            super::super::snapshot::WeightedSpecies {
                species: "乙".into(),
                probability: 0.7,
            },
            super::super::snapshot::WeightedSpecies {
                species: "丙".into(),
                probability: 0.3,
            },
        ];
        snap.intent.status = "available".into();
        snap.intent.alive_count = 2;
        snap.intent.top_weight = Some(0.6);
        snap.intent.effective_hypotheses = 1.8;
        snap.policy.status = "available".into();
        snap.policy.observed_turns = 4;
        snap.policy.style_posterior = vec![
            super::super::snapshot::StylePosteriorOut {
                style: "aggro".into(),
                probability: 0.4,
            },
            super::super::snapshot::StylePosteriorOut {
                style: "control".into(),
                probability: 0.6,
            },
        ];
        snap.policy.action_kind_counts = vec![
            super::super::snapshot::ActionKindCountOut {
                kind: "attack".into(),
                count: 3,
            },
            super::super::snapshot::ActionKindCountOut {
                kind: "switch".into(),
                count: 1,
            },
            super::super::snapshot::ActionKindCountOut {
                kind: "other".into(),
                count: 2,
            },
        ];
        snap.uncertainty.effective_team_candidates = Some(2.0);
        snap.uncertainty.effective_worlds = Some(3.0);
        snap.snapshot_hash = snap.compute_content_hash();

        let s = summarize_belief_snapshot(&snap);
        assert!(validate_belief_summary(&s).is_ok());
        assert_eq!(s.feature("team_belief.provided"), Some(1.0));
        assert_eq!(s.feature("team_belief.team_known"), Some(0.0));
        assert_eq!(s.feature("team_belief.unrevealed_slots"), Some(3.0));
        assert_eq!(s.feature("team_belief.revealed_species_count"), Some(1.0));
        assert_eq!(s.feature("team_belief.candidate_count"), Some(2.0));
        assert_eq!(s.feature("team_belief.top_candidate_prob"), Some(0.7));
        assert_eq!(s.feature("intent.available"), Some(1.0));
        assert_eq!(s.feature("intent.alive_count"), Some(2.0));
        assert_eq!(s.feature("intent.top_weight"), Some(0.6));
        assert_eq!(s.feature("intent.effective_hypotheses"), Some(1.8));
        assert_eq!(s.feature("policy.available"), Some(1.0));
        assert_eq!(s.feature("policy.observed_turns"), Some(4.0));
        assert_eq!(s.feature("policy.top_style_prob"), Some(0.6));
        assert_eq!(s.feature("policy.attack_count"), Some(3.0));
        assert_eq!(s.feature("policy.switch_count"), Some(1.0));
        assert_eq!(s.feature("policy.other_count"), Some(2.0));
        assert_eq!(
            s.feature("uncertainty.effective_team_candidates"),
            Some(2.0)
        );
        assert_eq!(s.feature("uncertainty.effective_worlds"), Some(3.0));
        assert_eq!(s.feature("snapshot.hash_valid"), Some(1.0));
        // 空意图/缺候选时 top 值 mask=false（不填 0 冒充）。
        let mut empty = snap.clone();
        empty.intent.status = "disabled".into();
        empty.intent.top_weight = None;
        let s2 = summarize_belief_snapshot(&empty);
        assert!(!s2.is_known("intent.top_weight"));
        assert!(!s2.is_known("intent.effective_hypotheses"));
        assert!(validate_belief_summary(&s2).is_ok());
    }

    #[test]
    fn validation_catches_tampering() {
        let state = mk_state("ENEMY_HIDDEN_BACKLINE", "SECRET_SKILL");
        let snap = build(&state, &visible_active_only());
        let base = summarize_belief_snapshot(&snap);
        assert!(validate_belief_summary(&base).is_ok());

        // ① mask=false 键塞入点值（未知项近似）。
        let mut bad = base.clone();
        bad.mask.insert("opp.slot.1.stat.hp.min".into(), false);
        bad.features.insert("opp.slot.1.stat.hp.min".into(), 123.0);
        assert!(validate_belief_summary(&bad).is_err());

        // ② 伪造来源（与服务来源不一致）。
        let mut bad = base.clone();
        bad.sources
            .insert("opp.active.hp".into(), BeliefSource::PriorHost);
        assert!(validate_belief_summary(&bad).is_err());

        // ③ schema 版本错误。
        let mut bad = base.clone();
        bad.schema_version = "belief_summary/v0".into();
        assert!(validate_belief_summary(&bad).is_err());

        // ④ 哈希不一致。
        let mut bad = base.clone();
        bad.summary_hash = "0000000000000000".into();
        assert!(validate_belief_summary(&bad).is_err());

        // ⑤ mask=true 但缺值。
        let mut bad = base.clone();
        bad.mask.insert("opp.active.hp".into(), true);
        bad.features.remove("opp.active.hp");
        assert!(validate_belief_summary(&bad).is_err());

        // ⑥ catalog 外键进入 features。
        let mut bad = base.clone();
        bad.features.insert("injected.hidden_truth".into(), 1.0);
        assert!(validate_belief_summary(&bad).is_err());
    }

    #[test]
    fn catalog_matches_contract_json() {
        // 单一真相源 = 本模块 feature_catalog()；仓内 JSON 供 Python 数据闸读取，
        // 此测锁定两者不漂移（`belief_samples catalog` 可重生成该文件）。
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../tools/ml/belief_summary_v1_catalog.json");
        let text = std::fs::read_to_string(&path)
            .unwrap_or_else(|e| panic!("读取 catalog 契约 JSON 失败 {}: {e}", path.display()));
        let v: serde_json::Value = serde_json::from_str(&text).expect("catalog JSON 合法");
        assert_eq!(v["schema_version"], BELIEF_SUMMARY_SCHEMA);
        assert_eq!(v["snapshot_schema"], BELIEF_SNAPSHOT_SCHEMA);
        let features = v["features"].as_object().expect("features 对象");
        let catalog = feature_catalog();
        assert_eq!(
            features.len(),
            catalog.len(),
            "catalog 键数漂移，请重生成 JSON"
        );
        for (key, source) in &catalog {
            assert_eq!(
                features.get(key).and_then(|v| v.as_str()),
                Some(source.as_str()),
                "catalog 键 {key} 与 JSON 不一致（请运行 belief_samples catalog 重生成）"
            );
        }
    }
}
