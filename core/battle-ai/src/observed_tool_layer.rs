//! observed 工具层 `harness_tools/v1`（A 轨 LLM harness 教师 / B 轨反事实复盘共用）。
//!
//! ## 当前实际实现效果
//! - **唯一目的**：把「教师/复盘器可用的观察与工具」收口为纯函数封装，所有输出按
//!   ADR-531 的 observed 口径：**对当前局隐藏真值不敏感 + 允许并消费公开先验**
//!   （先验仅分布/权重/软特征；观测收窄先验；不读隐藏真值/视觉）。
//! - 提供：
//!   - `build_state_projection`：observed 状态投影（己方公开态 + `belief_snapshot/v1` +
//!     合法动作 + 公开先验摘要 `prior_ref`/模板/共鸣分布）；不输出敌方隐藏字段；
//!   - `build_legal_actions`：复用 `deep_advisor::legal_actions`（引擎单源，不裁剪）；
//!   - `belief_worlds_out`：`sample_belief_worlds` 的 observed-consistent 世界摘要
//!     （权重/假设/物种/配招/性格/来源/`effective_worlds`/降级码/`prior_version`）；
//!   - `evaluate_actions_out`：复用 `run_belief_worlds_search` 做信念世界内动作估值
//!     （Q / visits / 世界间方差 / 世界数；不是全知 oracle Q）；
//!   - `rule_codex_lookup` / `rule_codex_facts`：引擎单源规则/图鉴材料查询（LLM 不自行算数值）。
//! - **不做**：不提供全知模拟/隐藏真值/oracle 2×500 Q；不改引擎规则/搜索默认行为；
//!   不做 IO/网络（L2-004 / F12）；不造第二套信念引擎（复用现有模块，L1-016）。
//! - **已知边界**：`evaluate_actions_out` 的世界搜索内部使用既有 `run_belief_worlds_search`
//!   （其 materialize/观测口径由 world_sampler/world_search 负责；隐藏不变性与先验敏感性
//!   由本模块测试 + 既有测试共同覆盖）；回退单世界时显式返回 `fallback_reason`。

use std::collections::BTreeMap;

use battle_core::models::battle_action::BattleAction;
use battle_core::models::battle_state::BattleState;
use battle_core::rule_export::rule_facts;
use serde::Serialize;
use serde_json::{json, Value};

use crate::deep_advisor::{legal_actions, LegalAction};
use crate::materials::{noun_materials_map, skill_materials_map, trait_materials_map};
use crate::perception::belief::prior_bundle::{PriorBundle, TeamTemplate};
use crate::perception::belief::snapshot::BeliefSnapshot;
use crate::perception::belief::world_sampler::{
    sample_belief_worlds, BeliefWorldConfig, BeliefWorldDomain, BeliefWorldSet,
};
use crate::perception::belief::world_search::{run_belief_worlds_search, BeliefSearchConfig};

/// 工具契约版本（与 `docs/contracts/harness_tool_v1.md` 同步；变更即 bump）。
pub const HARNESS_TOOLS_SCHEMA: &str = "harness_tools/v1";
pub const STATE_PROJECTION_SCHEMA: &str = "observed_state_projection/v1";
pub const BELIEF_WORLDS_OUT_SCHEMA: &str = "harness_belief_worlds/v1";
pub const ACTION_EVAL_OUT_SCHEMA: &str = "harness_action_eval/v1";

#[derive(Debug, Clone, Serialize)]
pub struct OwnPetView {
    pub slot: usize,
    pub name: String,
    pub active: bool,
    pub hp: i32,
    pub max_hp: i32,
    pub energy: i32,
    pub statuses: Vec<String>,
    pub skills: Vec<String>,
    pub cooldowns: BTreeMap<String, i32>,
}

#[derive(Debug, Clone, Serialize)]
pub struct OwnSideView {
    pub side: usize,
    pub active_idx: usize,
    pub lives: i32,
    pub resonance_magic: Option<String>,
    pub resonance_uses_left: i32,
    pub pets: Vec<OwnPetView>,
}

#[derive(Debug, Clone, Serialize)]
pub struct PriorTemplateView {
    pub species: Vec<String>,
    pub resonance: Option<String>,
    pub share: f64,
    pub n: u32,
}

#[derive(Debug, Clone, Serialize)]
pub struct PriorSummary {
    pub schema_version: String,
    pub segment: String,
    pub source_kind: String,
    pub source_rows: u64,
    pub source_window: String,
    pub species_count: usize,
    pub team_template_count: usize,
    pub team_templates: Vec<PriorTemplateView>,
    pub global_resonance: BTreeMap<String, f64>,
    pub global_n: u32,
}

#[derive(Debug, Clone, Serialize)]
pub struct ObservedStateProjection {
    pub schema: String,
    pub side: usize,
    pub turn: i32,
    pub snapshot: BeliefSnapshot,
    pub own_side: OwnSideView,
    pub legal_actions: Vec<LegalAction>,
    pub prior: Option<PriorSummary>,
    pub tool_notes: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct BeliefSlotView {
    pub slot: usize,
    pub species: String,
    pub skills: Vec<String>,
    pub trait_name: Option<String>,
    pub nature_label: String,
    pub stats: [i32; 6],
    pub provenance: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct BeliefWorldView {
    pub world_index: u32,
    pub weight: f64,
    pub raw_weight: f64,
    pub hypothesis: String,
    pub slots: Vec<BeliefSlotView>,
    pub degradations: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct BeliefWorldsOut {
    pub schema: String,
    pub snapshot_hash: String,
    pub k_requested: u32,
    pub effective_worlds: f64,
    pub prior_version: Option<String>,
    pub domain_version: String,
    pub fallback_reason: Option<String>,
    pub degradations: Vec<String>,
    pub worlds: Vec<BeliefWorldView>,
    pub lineup_hypotheses: Vec<Value>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ActionValueView {
    pub action_id: String,
    pub q: f64,
    pub visits: f64,
    pub q_variance: f64,
    pub worlds_with_stats: u32,
}

#[derive(Debug, Clone, Serialize)]
pub struct ActionEvalOut {
    pub schema: String,
    pub snapshot_hash: String,
    pub belief_source: String,
    pub fallback_reason: Option<String>,
    pub effective_worlds: f64,
    pub k_requested: u32,
    pub worlds_used: usize,
    pub world_weights: Vec<f64>,
    pub world_hypotheses: Vec<String>,
    pub lineup_hypotheses: Vec<Value>,
    pub degradations: Vec<String>,
    pub chosen_action_id: Option<String>,
    pub chosen_q: Option<f64>,
    pub baseline: Option<f64>,
    pub total_simulations: u32,
    pub actions: Vec<ActionValueView>,
    pub unknown_dimensions: Vec<String>,
}

fn own_side_view(state: &BattleState, side_idx: usize) -> Option<OwnSideView> {
    let side = state.sides.get(side_idx)?;
    let pets = side
        .pets
        .iter()
        .enumerate()
        .map(|(slot, pet)| OwnPetView {
            slot,
            name: pet.spec.name.clone(),
            active: slot == side.current_idx,
            hp: pet.current_hp,
            max_hp: pet.max_hp,
            energy: pet.energy,
            statuses: pet
                .status_effects
                .iter()
                .map(|s| format!("{:?}", s.r#type))
                .collect(),
            skills: pet.spec.skills.iter().map(|s| s.name.clone()).collect(),
            cooldowns: pet
                .skill_cooldowns
                .iter()
                .map(|(k, v)| (k.clone(), *v))
                .collect(),
        })
        .collect();
    Some(OwnSideView {
        side: side_idx,
        active_idx: side.current_idx,
        lives: side.lives,
        resonance_magic: side.team_spec.resonance_magic.clone(),
        resonance_uses_left: side.resonance_uses_left,
        pets,
    })
}

fn prior_template_view(t: &TeamTemplate) -> PriorTemplateView {
    PriorTemplateView {
        species: t.species.clone(),
        resonance: t.resonance.clone(),
        share: t.share,
        n: t.n,
    }
}

/// 公开先验摘要（只输出公开统计；不输出任何隐藏真值；`None` 显式表示无先验）。
pub fn summarize_prior(prior: &PriorBundle) -> PriorSummary {
    let mut templates: Vec<PriorTemplateView> = prior
        .teams
        .templates
        .iter()
        .take(20)
        .map(prior_template_view)
        .collect();
    // 稳定排序：share 降序 → species 字典序（同 share 跨环境可复现）。
    templates.sort_by(|a, b| {
        b.share
            .partial_cmp(&a.share)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.species.cmp(&b.species))
    });
    let global_resonance: BTreeMap<String, f64> = prior.global.resonance.iter().map(|(k, v)| (k.clone(), *v)).collect();
    PriorSummary {
        schema_version: prior.schema_version.clone(),
        segment: prior.segment.clone(),
        source_kind: prior.source.kind.clone(),
        source_rows: prior.source.rows,
        source_window: prior.source.window.clone(),
        species_count: prior.species.len(),
        team_template_count: prior.teams.templates.len(),
        team_templates: templates,
        global_resonance,
        global_n: prior.global.n,
    }
}

/// 生成 teacher/复盘器可见的 observed-consistent 快照：剥掉引擎态指纹字段
/// （`identity.epoch` / `identity.state_fingerprint` 来自完整 BattleState，含隐藏真值，
/// 不满足 ADR-531 隐藏不变性），改用 observed 内容重算身份与 `snapshot_hash`。
///
/// 可见字段变化（HP/能量/已揭示）仍会改变该 hash（反向 sanity 见单测）。
pub fn observed_consistent_snapshot(snapshot: &BeliefSnapshot) -> BeliefSnapshot {
    let mut s = snapshot.clone();
    s.identity.epoch.clear();
    s.identity.state_fingerprint.clear();
    s.snapshot_hash.clear();
    let observed_hash = s.compute_content_hash();
    s.identity.epoch = observed_hash.clone();
    s.identity.state_fingerprint = observed_hash;
    s.snapshot_hash = s.compute_content_hash();
    s
}

/// 构建 observed 状态投影（工具 `state_projection`）。
///
/// 说明：输入的 `snapshot` 若来自完整引擎态（identity 指纹含隐藏真值），本函数会先经
/// [`observed_consistent_snapshot`] 脱敏，确保同 observed 不同隐藏真值得到相同输出。
pub fn build_state_projection(
    state: &BattleState,
    side_idx: usize,
    snapshot: &BeliefSnapshot,
    prior: Option<&PriorBundle>,
) -> ObservedStateProjection {
    let snapshot = observed_consistent_snapshot(snapshot);
    let own_side = own_side_view(state, side_idx).unwrap_or(OwnSideView {
        side: side_idx,
        active_idx: 0,
        lives: 0,
        resonance_magic: None,
        resonance_uses_left: 0,
        pets: Vec::new(),
    });
    let mut tool_notes = vec![
        "observed_state_projection: prior only as distribution/summary; hidden truth excluded".to_string(),
    ];
    if prior.is_none() {
        tool_notes.push("prior_missing: belief worlds fallback to legal_uniform/sentinel".to_string());
    }
    ObservedStateProjection {
        schema: STATE_PROJECTION_SCHEMA.to_string(),
        side: side_idx,
        turn: state.turn,
        snapshot,
        own_side,
        legal_actions: legal_actions(state, side_idx),
        prior: prior.map(summarize_prior),
        tool_notes,
    }
}

/// 合法动作（工具 `legal_actions`；引擎单源，不裁剪）。
pub fn build_legal_actions(state: &BattleState, side_idx: usize) -> Vec<LegalAction> {
    legal_actions(state, side_idx)
}

/// 信念世界摘要（工具 `belief_worlds`；observed-consistent，消费公开先验）。
pub fn belief_worlds_out(
    snapshot: &BeliefSnapshot,
    decision_seed: u64,
    domain: Option<&BeliefWorldDomain>,
    prior: Option<&PriorBundle>,
    k: u32,
) -> BeliefWorldsOut {
    let snapshot = observed_consistent_snapshot(snapshot);
    let config = BeliefWorldConfig {
        k: k.clamp(1, 32),
        ..Default::default()
    };
    let set: BeliefWorldSet = sample_belief_worlds(&snapshot, decision_seed, domain, prior, &config);
    let worlds = set
        .worlds
        .iter()
        .map(|w| BeliefWorldView {
            world_index: w.world_index,
            weight: w.weight,
            raw_weight: w.raw_weight,
            hypothesis: w.hypothesis.clone(),
            slots: w
                .slots
                .iter()
                .map(|s| BeliefSlotView {
                    slot: s.slot,
                    species: s.species.clone(),
                    skills: s.skills.clone(),
                    trait_name: s.trait_name.clone(),
                    nature_label: s.nature_label.clone(),
                    stats: s.stats,
                    provenance: s.provenance.clone(),
                })
                .collect(),
            degradations: w.degradations.clone(),
        })
        .collect();
    let lineup_hypotheses = serde_json::to_value(&set.lineup_hypotheses).unwrap_or(Value::Null);
    BeliefWorldsOut {
        schema: BELIEF_WORLDS_OUT_SCHEMA.to_string(),
        snapshot_hash: set.snapshot_hash,
        k_requested: set.k_requested,
        effective_worlds: set.effective_worlds,
        prior_version: set.prior_version,
        domain_version: set.domain_version,
        fallback_reason: set.fallback_reason,
        degradations: set.degradations,
        worlds,
        lineup_hypotheses: match lineup_hypotheses {
            Value::Array(items) => items,
            _ => Vec::new(),
        },
    }
}

/// 信念世界内动作估值（工具 `engine_simulate` / `evaluation` 的只读汇总形态）。
///
/// 复用 `run_belief_worlds_search`：返回根层各合法动作的加权 Q / visits / 世界间方差；
/// 不含全知 oracle Q；预算由 `iterations`/`rollout_turns`/`k` 指定（显式调用参数）。
pub fn evaluate_actions_out(
    state: &BattleState,
    side_idx: usize,
    snapshot: &BeliefSnapshot,
    decision_seed: u64,
    domain: &BeliefWorldDomain,
    prior: Option<&PriorBundle>,
    iterations: u32,
    rollout_turns: u32,
    k: u32,
) -> ActionEvalOut {
    evaluate_actions_out_with_resume(
        state,
        side_idx,
        snapshot,
        decision_seed,
        domain,
        prior,
        iterations,
        rollout_turns,
        k,
        None,
    )
}

/// 同 [`evaluate_actions_out`]，额外支持 `forced_switch` 决策点的 `resume_actions`
///（与 `advisor_eval` belief 臂同口径；普通决策传 None）。
pub fn evaluate_actions_out_with_resume(
    state: &BattleState,
    side_idx: usize,
    snapshot: &BeliefSnapshot,
    decision_seed: u64,
    domain: &BeliefWorldDomain,
    prior: Option<&PriorBundle>,
    iterations: u32,
    rollout_turns: u32,
    k: u32,
    resume_actions: Option<(BattleAction, BattleAction)>,
) -> ActionEvalOut {
    let snapshot = observed_consistent_snapshot(snapshot);
    let config = BeliefSearchConfig {
        world: BeliefWorldConfig {
            k: k.clamp(1, 32),
            ..Default::default()
        },
        iterations: iterations.max(1),
        rollout_turns: rollout_turns.max(1),
        heuristic_rollout: true,
        frontier_heuristics: false,
        visibility_policy: crate::perception::belief::world_search::BeliefVisibilityPolicy::ProtocolRoster,
    };
    let out = run_belief_worlds_search(
        state,
        side_idx,
        &snapshot,
        decision_seed,
        domain,
        prior,
        &config,
        resume_actions,
    );
    let lineup = serde_json::to_value(&out.lineup_hypotheses).unwrap_or(Value::Null);
    ActionEvalOut {
        schema: ACTION_EVAL_OUT_SCHEMA.to_string(),
        snapshot_hash: out.snapshot_hash,
        belief_source: out.belief_source,
        fallback_reason: out.fallback_reason,
        effective_worlds: out.effective_worlds,
        k_requested: out.k_requested,
        worlds_used: out.worlds_used,
        world_weights: out.world_weights,
        world_hypotheses: out.world_hypotheses,
        lineup_hypotheses: match lineup {
            Value::Array(items) => items,
            _ => Vec::new(),
        },
        degradations: out.degradations,
        chosen_action_id: out.chosen_action_id,
        chosen_q: out.chosen_q,
        baseline: out.baseline,
        total_simulations: out.total_simulations,
        actions: out
            .actions
            .into_iter()
            .map(|a| ActionValueView {
                action_id: a.action_id,
                q: a.q,
                visits: a.visits,
                q_variance: a.q_variance,
                worlds_with_stats: a.worlds_with_stats,
            })
            .collect(),
        unknown_dimensions: out.unknown_dimensions,
    }
}

/// 规则/图鉴事实（引擎单源 `rule_export`；不含 LLM 自算数值）。
pub fn rule_codex_facts() -> Value {
    serde_json::to_value(rule_facts()).unwrap_or(Value::Null)
}

/// 按名称查技能/特性/名词材料（引擎单源 materials）；未命中返回 None（不猜）。
pub fn rule_codex_lookup(kind: &str, name: &str) -> Option<Value> {
    let map = match kind {
        "skill" => skill_materials_map(),
        "trait" => trait_materials_map(),
        "noun" => noun_materials_map(),
        _ => return None,
    };
    map.get(name).map(|text| json!({"kind": kind, "name": name, "text": text}))
}

#[cfg(test)]
mod tests {
    use super::*;

    use battle_core::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
    use battle_core::models::battle_skill_spec::BattleSkillSpec;
    use battle_core::models::battle_state::BattleSide;
    use battle_core::models::battle_team_spec::BattleTeamSpec;
    use battle_core::models::pet_battle_state::PetBattleState;

    use crate::perception::belief::snapshot::{
        build_belief_snapshot, BeliefSnapshotInput, DecisionKind, ObservedVisibility, VersionAnchors,
    };
    use crate::perception::belief::world_sampler::FormDomain;

    fn skill_spec(name: &str, power: i32) -> BattleSkillSpec {
        BattleSkillSpec {
            id: format!("id-{name}"),
            name: name.to_string(),
            power,
            r#type: "normal".to_string(),
            category: if power > 0 { "physical".to_string() } else { "status".to_string() },
            ..Default::default()
        }
    }

    fn domain() -> BeliefWorldDomain {
        let skills = ["撞击", "飞叶快刀", "护盾", "水枪", "火焰", "电击", "咬碎", "光刃"]
            .iter()
            .enumerate()
            .map(|(i, n)| (n.to_string(), skill_spec(n, if i % 3 == 2 { 0 } else { 60 + i as i32 })))
            .collect();
        let mut forms = BTreeMap::new();
        let mut by_species = BTreeMap::new();
        for (name, uid, learnable, trait_name) in [
            ("草苗", "uid-cao", vec!["撞击", "飞叶快刀", "护盾", "水枪"], Some("氧循环")),
            ("水苗", "uid-shui", vec!["撞击", "水枪", "护盾", "火焰"], Some("浸润")),
            ("电苗", "uid-dian", vec!["撞击", "电击", "护盾", "光刃"], Some("助燃")),
        ] {
            forms.insert(
                uid.to_string(),
                FormDomain {
                    form_uid: uid.to_string(),
                    species: name.to_string(),
                    base_stats: [60, 60, 60, 60, 60, 60],
                    types: vec!["normal".to_string()],
                    trait_name: trait_name.map(|s| s.to_string()),
                    trait_candidates: trait_name.map(|s| vec![s.to_string()]).unwrap_or_default(),
                    learnable_skills: learnable.into_iter().map(|s| s.to_string()).collect(),
                    initial_energy: 10,
                    energy_cap: 10,
                    initial_hp_percent: 1.0,
                },
            );
            by_species.insert(name.to_string(), uid.to_string());
        }
        BeliefWorldDomain {
            version: "test-domain-v1".to_string(),
            forms,
            by_species,
            skills,
        }
    }

    fn mk_pet(name: &str, trait_name: &str, skills: &[&str]) -> PetBattleState {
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
            trait_name: Some(trait_name.to_string()),
            nature_name: Some("无修正".to_string()),
            skills: skills.iter().map(|s| skill_spec(s, 60)).collect(),
            stats: stat(180),
            base_stats: stat(60),
            ..Default::default()
        };
        PetBattleState::new(spec, 1, 300, 10, 10)
    }

    fn mk_state(enemy_species: &str, enemy_skills: &[&str]) -> BattleState {
        let own = BattleSide::new(
            BattleTeamSpec {
                player_id: "p0".into(),
                player_name: "p0".into(),
                pets: vec![],
                resonance_magic: None,
            },
            vec![mk_pet("草苗", "氧循环", &["撞击", "飞叶快刀", "护盾", "水枪"])],
        );
        let opp = BattleSide::new(
            BattleTeamSpec {
                player_id: "p1".into(),
                player_name: "p1".into(),
                pets: vec![],
                resonance_magic: None,
            },
            vec![
                mk_pet(enemy_species, "浸润", enemy_skills),
                mk_pet("电苗", "助燃", &["撞击", "电击", "护盾", "光刃"]),
            ],
        );
        BattleState::new(vec![own, opp])
    }

    fn anchors() -> VersionAnchors {
        VersionAnchors {
            engine_rev: "test-engine".into(),
            rules_hash: "test-rules".into(),
            db_hash: "test-db".into(),
            prior_version: Some("prior-test".into()),
            calibration_version: None,
        }
    }

    fn build_snapshot(state: &BattleState) -> BeliefSnapshot {
        let em = crate::enemy_model::EnemyModel::new();
        let vis = ObservedVisibility::default();
        let a = anchors();
        build_belief_snapshot(&BeliefSnapshotInput {
            state,
            side: 0,
            decision_kind: DecisionKind::ActionSelection,
            revision: 0,
            anchors: &a,
            visibility: &vis,
            enemy_model: Some(&em),
            team_belief: None,
            intent: None,
        })
    }

    fn prior_with_template(species: Vec<&str>, resonance: Option<&str>, share: f64) -> PriorBundle {
        use crate::perception::belief::prior_bundle::{SeasonRef, SourceInfo, TeamPrior};
        let mut p = PriorBundle {
            schema_version: "prior_bundle/v2".into(),
            generated_at: "2026-12-24".into(),
            season: SeasonRef::default(),
            segment: "test".into(),
            source: SourceInfo {
                kind: "test".into(),
                rows: 10,
                window: "test".into(),
                ..Default::default()
            },
            shrinkage_k: 20.0,
            min_species_samples: 30,
            species: Default::default(),
            families: Default::default(),
            type_combos: Default::default(),
            global: Default::default(),
            teams: TeamPrior::default(),
            coverage: Default::default(),
        };
        p.teams.templates.push(TeamTemplate {
            species: species.into_iter().map(|s| s.to_string()).collect(),
            resonance: resonance.map(|s| s.to_string()),
            share,
            n: 10,
            ..Default::default()
        });
        p
    }

    /// ① 隐藏哨兵不变性：同 observed、不同敌方隐藏配置 ⇒ 投影/世界摘要/动作估值逐字节一致。
    #[test]
    fn tool_layer_is_hidden_truth_invariant() {
        let state_a = mk_state("水苗", &["撞击", "水枪", "护盾", "火焰"]);
        let state_b = mk_state("SECRET_ENEMY_SPECIES", &["SECRET_SKILL_A", "SECRET_SKILL_B"]);
        let snap_a = build_snapshot(&state_a);
        let snap_b = build_snapshot(&state_b);
        // 引擎态快照 identity 指纹含完整 state（隐藏物种会改变它）→ 工具层先脱敏再使用。
        let clean_a = observed_consistent_snapshot(&snap_a);
        let clean_b = observed_consistent_snapshot(&snap_b);
        assert_eq!(
            clean_a.canonical_json(),
            clean_b.canonical_json(),
            "fixture: 脱敏后两状态应生成同一 observed 快照"
        );
        assert!(clean_a.hash_is_valid());
        let dom = domain();
        let prior = prior_with_template(vec!["水苗", "电苗"], Some("光合治愈"), 0.8);
        let proj_a = build_state_projection(&state_a, 0, &snap_a, Some(&prior));
        let proj_b = build_state_projection(&state_b, 0, &snap_b, Some(&prior));
        assert_eq!(
            serde_json::to_string(&proj_a).unwrap(),
            serde_json::to_string(&proj_b).unwrap(),
            "state_projection 不得依赖隐藏真值"
        );
        let worlds_a = belief_worlds_out(&snap_a, 42, Some(&dom), Some(&prior), 3);
        let worlds_b = belief_worlds_out(&snap_b, 42, Some(&dom), Some(&prior), 3);
        assert_eq!(
            serde_json::to_string(&worlds_a).unwrap(),
            serde_json::to_string(&worlds_b).unwrap(),
            "belief_worlds 不得依赖隐藏真值"
        );
        let eval_a = evaluate_actions_out(&state_a, 0, &snap_a, 42, &dom, Some(&prior), 4, 4, 1);
        let eval_b = evaluate_actions_out(&state_b, 0, &snap_b, 42, &dom, Some(&prior), 4, 4, 1);
        assert_eq!(
            serde_json::to_string(&eval_a).unwrap(),
            serde_json::to_string(&eval_b).unwrap(),
            "evaluate_actions 不得依赖隐藏真值"
        );
    }

    /// ② 先验敏感性：同 observed、不同公开先验 ⇒ 世界摘要/先验摘要变化（先验确实被消费）。
    #[test]
    fn tool_layer_is_prior_sensitive() {
        let state = mk_state("水苗", &["撞击", "水枪", "护盾", "火焰"]);
        let snap = build_snapshot(&state);
        let dom = domain();
        let prior_a = prior_with_template(vec!["水苗", "电苗"], Some("光合治愈"), 0.9);
        let prior_b = prior_with_template(vec!["草苗", "电苗"], Some("愿力冲击"), 0.9);
        let wa = belief_worlds_out(&snap, 7, Some(&dom), Some(&prior_a), 2);
        let wb = belief_worlds_out(&snap, 7, Some(&dom), Some(&prior_b), 2);
        assert_eq!(wa.fallback_reason, None, "fixture 应正常采样");
        assert_eq!(wb.fallback_reason, None, "fixture 应正常采样");
        assert_ne!(
            serde_json::to_string(&wa).unwrap(),
            serde_json::to_string(&wb).unwrap(),
            "换公开先验必须改变世界采样/摘要"
        );
        assert_ne!(
            summarize_prior(&prior_a).team_templates[0].species,
            summarize_prior(&prior_b).team_templates[0].species
        );
    }

    #[test]
    fn tool_layer_legal_actions_non_empty_and_rule_codex_works() {
        let state = mk_state("水苗", &["撞击", "水枪", "护盾", "火焰"]);
        let snap = build_snapshot(&state);
        let proj = build_state_projection(&state, 0, &snap, None);
        assert!(!proj.legal_actions.is_empty(), "合法动作不应为空");
        assert!(proj.prior.is_none());
        assert!(proj.tool_notes.iter().any(|n| n.contains("prior_missing")));
        let facts = rule_codex_facts();
        assert!(facts.is_object());
        // 不存在的键返回 None（不猜），未知 kind 返回 None。
        assert!(rule_codex_lookup("skill", "不存在的技能").is_none());
        assert!(rule_codex_lookup("unknown", "x").is_none());
    }
}
