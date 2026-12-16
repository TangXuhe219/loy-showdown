//! 协议观测口径的 `belief_snapshot/v1` 适配器（ADR-487 D5 · Batch D 真实双视角语料）。
//!
//! ## 当前实际实现效果
//! - 输入 = `ProtocolBeliefObservation`（**仅公开观测事实**：对手各槽是否已揭示物种 /
//!   是否在场 / 在场可见基础值 / 已揭示技能/特性/形态；由样本侧按公开观测累积，绝不读
//!   隐藏真值）。输出 = 与引擎构建器**同一契约**的 `BeliefSnapshot`（同 schema、同来源
//!   闭集、同 FNV-1a64 `snapshot_hash`），供 `summarize_belief_snapshot` 统一投影。
//! - 协议语料无引擎态，故以下维度**显式 unknown + 降级原因码**（L1-019，不造假点值）：
//!   - `static_hidden.opponent_slots[*].stats_status = "base_stats_unavailable"`
//!     （无种族值底座 ⇒ ADR-478 面板区间不可得；`opponent_slot_{i}:base_stats_unavailable`）；
//!   - `revealed.own_pets` 不序列化（己方事实在样本 observed state / 用户配置里；
//!     `protocol_observed:own_pets_not_serialized`）；
//!   - `team_belief:absent` / `intent:disabled` / `policy:absent` /
//!     `effective_worlds:not_computed_in_batch_a`（与引擎构建器同码）；
//!   - 版本锚缺失显式原因码（`anchors:engine_rev_missing` 等）。
//! - **身份坐标**：`identity.epoch` / `state_fingerprint` = 规范化协议观测输入的
//!   FNV-1a64 摘要（`side` 归一化为观察者 0；不含任何隐藏真值）；`revision/turn/
//!   decision_kind` 与样本一致。与引擎态的快照哈希不同源（显式 `protocol_observed:*`
//!   降级可辨识），不冒充 ADR-474 引擎态指纹。
//! - 协议样本无技能名表时，`revealed_skills` / `revealed_skill_slots` 允许以
//!   `skill_id:<id>` 不透明标识表示已揭示技能（可审计、不伪造名称；有名称表时用名称）。
//!
//! 合规：✅ L1-016（复用同一快照契约与摘要投影）/ L1-019 / L1-020；ADR-140 / ADR-179。

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use super::snapshot::{
    fnv1a64_hex, opponent_dimension, BeliefSnapshot, BeliefSource, DecisionKind, IntentBlock,
    OpponentRevealedPet, OpponentSlotBelief, PolicyBlock, RevealedBlock, SnapshotIdentity,
    StaticHiddenBlock, StatusOut, TeamBeliefOut, UncertaintyBlock, UnknownField, VersionAnchors,
    BELIEF_SNAPSHOT_SCHEMA,
};

/// 协议观测输入契约版本。
pub const PROTOCOL_OBSERVATION_SCHEMA: &str = "protocol_belief_observation/v1";

fn default_observation_schema() -> String {
    PROTOCOL_OBSERVATION_SCHEMA.to_string()
}

/// 对手单槽公开观测事实（`species=None` 表示该槽尚未揭示物种；调用方不得把隐藏真值
/// 塞入本结构）。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ObservedOpponentSlot {
    pub slot: usize,
    /// 已揭示物种名（None/空 = 未揭示）。仅协议公开可确认的物种才填。
    #[serde(default)]
    pub species: Option<String>,
    /// 是否当前出战（在场形态/基础事实公开可见）。
    #[serde(default)]
    pub active: bool,
    /// 在场可见基础值（仅 active；未公开则 None，不猜）。
    #[serde(default)]
    pub hp: Option<i32>,
    #[serde(default)]
    pub max_hp: Option<i32>,
    #[serde(default)]
    pub energy: Option<i32>,
    #[serde(default)]
    pub statuses: Option<Vec<StatusOut>>,
    /// 已揭示技能（无序集合；可为技能名或 `skill_id:<id>` 不透明标识）。
    #[serde(default)]
    pub revealed_skills: Vec<String>,
    /// 已揭示技能号位（技能面下标 → 标识；仅在能由公开观测确定号位时填）。
    #[serde(default)]
    pub revealed_skill_slots: BTreeMap<usize, String>,
    #[serde(default)]
    pub revealed_trait: Option<String>,
    #[serde(default)]
    pub revealed_form: Option<String>,
}

/// 协议观测输入（纯公开事实；序列化后参与规范化摘要指纹）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProtocolBeliefObservation {
    #[serde(default = "default_observation_schema")]
    pub schema_version: String,
    /// 回合号（与样本 `round` 同源）。
    pub turn: i32,
    /// 同纪元修订号（ADR-474 D1；协议样本无修订层，缺省 0 并显式记录于降级）。
    #[serde(default)]
    pub revision: u32,
    #[serde(default)]
    pub decision_kind: DecisionKind,
    #[serde(default)]
    pub anchors: VersionAnchors,
    /// 对手槽位公开观测（按 slot 升序规范化；通常覆盖 0..6 全槽）。
    #[serde(default)]
    pub opponent_slots: Vec<ObservedOpponentSlot>,
}

impl Default for ProtocolBeliefObservation {
    fn default() -> Self {
        Self {
            schema_version: default_observation_schema(),
            turn: 0,
            revision: 0,
            decision_kind: DecisionKind::ActionSelection,
            anchors: VersionAnchors::default(),
            opponent_slots: Vec::new(),
        }
    }
}

/// 协议观测 → `belief_snapshot/v1`（纯函数、无 IO、同输入逐字节一致）。
///
/// 只读入参公开事实；引擎专属维度（区间/TeamBelief/意图/policy）显式未知并降级，
/// 不向快照写入任何点值假设（L1-019 / ADR-179）。
pub fn build_protocol_belief_snapshot(obs: &ProtocolBeliefObservation) -> BeliefSnapshot {
    // ── 规范化（排序 + 去重）并计算观测摘要指纹 ──
    let mut canon = obs.clone();
    canon.schema_version = PROTOCOL_OBSERVATION_SCHEMA.to_string();
    canon.opponent_slots.sort_by_key(|s| s.slot);
    for slot in &mut canon.opponent_slots {
        let mut set: BTreeSet<String> = slot.revealed_skills.iter().cloned().collect();
        for name in slot.revealed_skill_slots.values() {
            set.insert(name.clone());
        }
        slot.revealed_skills = set.into_iter().collect();
    }
    let digest =
        fnv1a64_hex(&serde_json::to_vec(&canon).expect("protocol belief observation 必须可序列化"));

    let mut degradations: Vec<String> = Vec::new();
    let mut unknown_dimensions: BTreeSet<String> = BTreeSet::new();
    let mut known_dimensions: BTreeSet<String> = BTreeSet::new();
    let mut provenance: BTreeMap<String, BeliefSource> = BTreeMap::new();
    provenance.insert("revealed.own".to_string(), BeliefSource::UserConfig);
    provenance.insert("revealed.opponent".to_string(), BeliefSource::Protocol);

    let slot_count = canon
        .opponent_slots
        .iter()
        .map(|s| s.slot + 1)
        .max()
        .unwrap_or(0)
        .max(canon.opponent_slots.len());
    if slot_count > super::summary::BELIEF_SUMMARY_SLOTS {
        // 非标准 6v6 之外的槽位（协议偶见 7..9 槽）：快照保留，摘要 catalog 仅覆盖
        // 槽 0..6；显式降级留痕，不静默截断（`opp.revealed_slot_count` 仍计全量）。
        degradations.push("protocol_observed:opponent_slots_exceed_6".to_string());
    }
    if slot_count == 0 {
        // 对手观测缺失/畸形不得当作「自信的零」：显式降级 + 未知维度（L1-019）。
        degradations.push("protocol_observed:opponent_observation_empty".to_string());
        for field in ["species", "skills", "stats", "trait", "form"] {
            unknown_dimensions.insert(opponent_dimension(field).to_string());
        }
    }

    let mut opponent_pets: Vec<OpponentRevealedPet> = Vec::new();
    let mut hidden_slots: Vec<OpponentSlotBelief> = Vec::new();
    let mut revealed_count = 0usize;

    for slot_idx in 0..slot_count {
        let obs_slot = canon.opponent_slots.iter().find(|s| s.slot == slot_idx);
        let revealed = obs_slot
            .and_then(|s| s.species.as_ref().filter(|name| !name.is_empty()))
            .is_some();
        if !revealed {
            let mut unknown_fields = Vec::new();
            for field in ["species", "skills", "stats", "trait", "form"] {
                unknown_fields.push(UnknownField {
                    field: field.to_string(),
                    reason: "not_revealed".to_string(),
                });
                unknown_dimensions.insert(opponent_dimension(field).to_string());
            }
            hidden_slots.push(OpponentSlotBelief {
                slot: slot_idx,
                revealed: false,
                species: None,
                stat_interval: None,
                stats_status: "not_revealed".to_string(),
                unknown_fields,
                provenance: BTreeMap::new(),
            });
            continue;
        }
        let os = obs_slot.expect("revealed slot exists");
        let species = os.species.clone().unwrap_or_default();
        revealed_count += 1;
        let active = os.active;
        if active {
            known_dimensions.insert("opponent_active_species".to_string());
        }
        opponent_pets.push(OpponentRevealedPet {
            slot: slot_idx,
            species: species.clone(),
            active,
            hp: if active { os.hp } else { None },
            max_hp: if active { os.max_hp } else { None },
            energy: if active { os.energy } else { None },
            statuses: if active { os.statuses.clone() } else { None },
            revealed_skills: os.revealed_skills.clone(),
            revealed_skill_slots: os.revealed_skill_slots.clone(),
            revealed_trait: os.revealed_trait.clone(),
            revealed_form: os.revealed_form.clone(),
        });

        let mut slot_provenance: BTreeMap<String, BeliefSource> = BTreeMap::new();
        slot_provenance.insert("species".to_string(), BeliefSource::Protocol);
        let mut unknown_fields: Vec<UnknownField> = Vec::new();
        // 协议来源无种族值底座 ⇒ ADR-478 面板区间不可得（显式未知 + 降级）。
        unknown_fields.push(UnknownField {
            field: "stats".to_string(),
            reason: "base_stats_unavailable".to_string(),
        });
        unknown_dimensions.insert("opponent_stats".to_string());
        degradations.push(format!("opponent_slot_{slot_idx}:base_stats_unavailable"));
        if os.revealed_skills.is_empty() && os.revealed_skill_slots.is_empty() {
            unknown_fields.push(UnknownField {
                field: "skills".to_string(),
                reason: "not_revealed".to_string(),
            });
        } else {
            slot_provenance.insert("skills".to_string(), BeliefSource::Protocol);
            unknown_fields.push(UnknownField {
                field: "skills".to_string(),
                reason: "revealed_subset_only".to_string(),
            });
        }
        unknown_dimensions.insert("opponent_skills".to_string());
        if os.revealed_trait.is_some() {
            slot_provenance.insert("trait".to_string(), BeliefSource::Protocol);
        } else {
            unknown_fields.push(UnknownField {
                field: "trait".to_string(),
                reason: "not_revealed".to_string(),
            });
            unknown_dimensions.insert("opponent_traits".to_string());
        }
        if os.revealed_form.is_some() {
            slot_provenance.insert("form".to_string(), BeliefSource::Protocol);
        } else {
            unknown_fields.push(UnknownField {
                field: "form".to_string(),
                reason: "not_revealed".to_string(),
            });
            unknown_dimensions.insert("opponent_forms".to_string());
        }
        unknown_fields.sort_by(|a, b| a.field.cmp(&b.field).then(a.reason.cmp(&b.reason)));
        hidden_slots.push(OpponentSlotBelief {
            slot: slot_idx,
            revealed: true,
            species: Some(species),
            stat_interval: None,
            stats_status: "base_stats_unavailable".to_string(),
            unknown_fields,
            provenance: slot_provenance,
        });
    }

    // team_belief / intent / policy：协议语料未注入先验/意图/对手倾向 → 显式 absent/disabled。
    degradations.push("team_belief:absent".to_string());
    unknown_dimensions.insert("opponent_team_belief".to_string());
    let team_belief = TeamBeliefOut {
        status: "absent".to_string(),
        team_known: false,
        revealed_species: Vec::new(),
        unrevealed_slots: slot_count.saturating_sub(revealed_count),
        candidate_probs: Vec::new(),
        source: None,
    };

    degradations.push("intent:disabled".to_string());
    unknown_dimensions.insert("opponent_intent".to_string());
    let intent_out = IntentBlock {
        status: "disabled".to_string(),
        source: None,
        ..Default::default()
    };

    degradations.push("policy:absent".to_string());
    unknown_dimensions.insert("opponent_policy".to_string());
    let policy = PolicyBlock {
        status: "absent".to_string(),
        source: None,
        ..Default::default()
    };

    degradations.push("effective_worlds:not_computed_in_batch_a".to_string());
    unknown_dimensions.insert("uncertainty.effective_worlds".to_string());

    // 协议观测适配器特有显式降级（可辨识、可审计）。
    degradations.push("protocol_observed:own_pets_not_serialized".to_string());
    if canon.anchors.engine_rev.trim().is_empty() {
        degradations.push("anchors:engine_rev_missing".to_string());
    }
    if canon.anchors.rules_hash.trim().is_empty() {
        degradations.push("anchors:rules_hash_missing".to_string());
    }
    if canon.anchors.db_hash.trim().is_empty() {
        degradations.push("anchors:db_hash_missing".to_string());
    }
    degradations.sort();
    degradations.dedup();

    let unknown_dimensions: Vec<String> = unknown_dimensions.into_iter().collect();
    let known_dimensions: Vec<String> = known_dimensions.into_iter().collect();

    let mut snapshot = BeliefSnapshot {
        schema_version: BELIEF_SNAPSHOT_SCHEMA.to_string(),
        identity: SnapshotIdentity {
            epoch: digest.clone(),
            state_fingerprint: digest,
            revision: canon.revision,
            turn: canon.turn,
            side: 0,
            decision_kind: canon.decision_kind,
            engine_rev: canon.anchors.engine_rev.clone(),
            rules_hash: canon.anchors.rules_hash.clone(),
            db_hash: canon.anchors.db_hash.clone(),
        },
        revealed: RevealedBlock {
            own_source: BeliefSource::UserConfig,
            opponent_source: BeliefSource::Protocol,
            own_pets: Vec::new(),
            own_resonance_magic: None,
            opponent_pets,
        },
        static_hidden: StaticHiddenBlock {
            prior_version: canon.anchors.prior_version.clone(),
            team_belief,
            opponent_slots: hidden_slots,
            unknown_dimensions: unknown_dimensions.clone(),
        },
        intent: intent_out,
        policy,
        uncertainty: UncertaintyBlock {
            calibration_version: canon.anchors.calibration_version.clone(),
            unknown_dimensions,
            known_dimensions,
            effective_team_candidates: None,
            effective_worlds: None,
        },
        provenance,
        degradations,
        snapshot_hash: String::new(),
    };
    snapshot.snapshot_hash = snapshot.compute_content_hash();
    snapshot
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::perception::belief::summary::{summarize_belief_snapshot, validate_belief_summary};

    fn anchors() -> VersionAnchors {
        VersionAnchors {
            engine_rev: "protocol-corpus:test".into(),
            rules_hash: "rules-test".into(),
            db_hash: "db-test".into(),
            prior_version: None,
            calibration_version: None,
        }
    }

    fn obs_with_active() -> ProtocolBeliefObservation {
        let mut slots: Vec<ObservedOpponentSlot> = (0..6)
            .map(|slot| ObservedOpponentSlot {
                slot,
                ..Default::default()
            })
            .collect();
        slots[0] = ObservedOpponentSlot {
            slot: 0,
            species: Some("帅帅魔偶".into()),
            active: true,
            hp: Some(443),
            max_hp: Some(443),
            energy: Some(7),
            statuses: Some(vec![]),
            revealed_skills: vec!["skill_id:7080131".into()],
            revealed_skill_slots: BTreeMap::new(),
            revealed_trait: None,
            revealed_form: None,
        };
        ProtocolBeliefObservation {
            schema_version: PROTOCOL_OBSERVATION_SCHEMA.to_string(),
            turn: 3,
            revision: 0,
            decision_kind: DecisionKind::ActionSelection,
            anchors: anchors(),
            opponent_slots: slots,
        }
    }

    #[test]
    fn protocol_snapshot_is_deterministic_and_valid() {
        let obs = obs_with_active();
        let a = build_protocol_belief_snapshot(&obs);
        let b = build_protocol_belief_snapshot(&obs);
        assert_eq!(a.canonical_json(), b.canonical_json());
        assert_eq!(a.snapshot_hash, b.snapshot_hash);
        assert!(a.hash_is_valid());
        assert_eq!(a.schema_version, BELIEF_SNAPSHOT_SCHEMA);
        assert_eq!(a.identity.side, 0);
        assert_eq!(a.identity.turn, 3);
        assert_eq!(a.identity.epoch, a.identity.state_fingerprint);
        assert_eq!(a.identity.epoch.len(), 16);
        assert_eq!(a.revealed.opponent_pets.len(), 1);
        assert_eq!(a.revealed.opponent_pets[0].species, "帅帅魔偶");
        assert_eq!(a.revealed.opponent_pets[0].hp, Some(443));
        assert_eq!(a.revealed.opponent_pets[0].energy, Some(7));
        assert_eq!(a.static_hidden.opponent_slots.len(), 6);
        assert!(a.static_hidden.opponent_slots[0].revealed);
        assert_eq!(
            a.static_hidden.opponent_slots[0].stats_status,
            "base_stats_unavailable"
        );
        assert!(!a.static_hidden.opponent_slots[1].revealed);
        assert!(a
            .degradations
            .contains(&"opponent_slot_0:base_stats_unavailable".to_string()));
        assert!(a
            .degradations
            .contains(&"protocol_observed:own_pets_not_serialized".to_string()));
        assert!(a.degradations.contains(&"team_belief:absent".to_string()));
        assert!(a.degradations.contains(&"intent:disabled".to_string()));
        assert!(a.degradations.contains(&"policy:absent".to_string()));
        assert!(a.revealed.own_pets.is_empty());

        let summary = summarize_belief_snapshot(&a);
        assert!(validate_belief_summary(&summary).is_ok());
        assert_eq!(summary.feature("opp.active_revealed"), Some(1.0));
        assert_eq!(summary.feature("opp.active.hp"), Some(443.0));
        assert_eq!(summary.feature("opp.revealed_skill_count_total"), Some(1.0));
        assert_eq!(summary.feature("opp.slot.0.revealed"), Some(1.0));
        assert_eq!(
            summary.feature("opp.slot.0.stats_interval_available"),
            Some(0.0)
        );
        assert!(!summary.is_known("opp.slot.0.stat.hp.min"));
        assert_eq!(summary.feature("opp.slot.1.revealed"), Some(0.0));
        assert_eq!(
            summary.sources.get("opp.slot.0.stat.hp.min"),
            Some(&BeliefSource::Interval)
        );
        assert_eq!(
            summary.sources.get("opp.active.hp"),
            Some(&BeliefSource::Protocol)
        );
        assert!(summary.degraded);
    }

    #[test]
    fn empty_opponent_observation_is_explicit_degraded() {
        let obs = ProtocolBeliefObservation {
            anchors: anchors(),
            ..Default::default()
        };
        let snap = build_protocol_belief_snapshot(&obs);
        assert!(snap.hash_is_valid());
        assert!(snap
            .degradations
            .contains(&"protocol_observed:opponent_observation_empty".to_string()));
        assert!(snap
            .uncertainty
            .unknown_dimensions
            .contains(&"opponent_species".to_string()));
        assert!(snap.static_hidden.opponent_slots.is_empty());
        let summary = summarize_belief_snapshot(&snap);
        assert!(validate_belief_summary(&summary).is_ok());
        assert_eq!(summary.feature("opp.revealed_slot_count"), Some(0.0));
        assert_eq!(summary.feature("opp.slot.0.present"), Some(0.0));
        assert_eq!(summary.feature("opp.slot.0.revealed"), Some(0.0));
    }

    #[test]
    fn normalization_sorts_slots_and_skills() {
        let mut obs = obs_with_active();
        obs.opponent_slots.reverse();
        obs.opponent_slots[5].revealed_skills =
            vec!["skill_id:7080131".into(), "skill_id:7080131".into()];
        let a = build_protocol_belief_snapshot(&obs);
        let b = build_protocol_belief_snapshot(&obs_with_active());
        assert_eq!(a.snapshot_hash, b.snapshot_hash);
    }

    #[test]
    fn observed_change_changes_digest_and_hidden_fields_do_not_exist_in_input() {
        let a = build_protocol_belief_snapshot(&obs_with_active());
        let mut obs2 = obs_with_active();
        obs2.opponent_slots[0].hp = Some(400);
        let b = build_protocol_belief_snapshot(&obs2);
        assert_ne!(a.snapshot_hash, b.snapshot_hash);
        assert_ne!(a.identity.state_fingerprint, b.identity.state_fingerprint);

        // 入参结构本身无隐藏真值字段（serde deny 未声明键由调用方控制；这里断言
        // 关键词不会出现在快照 JSON：未揭示槽的 species/skills 为 None/空）。
        let snap_json = a.canonical_json();
        for i in 1..6 {
            let s = &a.static_hidden.opponent_slots[i];
            assert!(s.species.is_none());
            assert!(s.stat_interval.is_none());
        }
        assert!(snap_json.contains("not_revealed"));
    }
}
