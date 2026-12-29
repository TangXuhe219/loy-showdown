//! 隐藏信息对抗池 + 校准（ADR-486 Batch B）。
//!
//! ## 当前实际实现效果
//! - **池扩展**：在 `ai_bench::PoolConfig` v2 上编排「受测方 × 对手池」：
//!   - 旧 7 类对手（`legacy`）保持原固定队伍口径（回归连续性，不改基线口径）；
//!   - 隐藏信息变体（`hidden_variant`，`world_policy=hidden`）：对手队伍按
//!     `world_sampler::sample_world` 采样 K 个隐藏配置世界（性格/合法 IV/学习面技能/首发；
//!     PVP 标准培养；面板走引擎公式）；
//!   - 强搜索臂 `mcts`（同引擎更高迭代预算，版本化标注）、人类行为克隆臂
//!     `human_clone`（单列不混统计）、剧本计划臂 `gamescript_plan`（单列不混统计）。
//!   - ADR-505 风格臂（v2 扩展）：`style_balanced` / `style_conservative` /
//!     `style_aggressive`（`StyleAgent` + `StyleBeliefConfig`：观测可见性 + K 世界信念 Q +
//!     画像分项；含风格机体的对位走阵亡暂停引擎让 `choose_forced_switch` 接管补位）；
//!     矩阵行 additive 增 `self_style_belief`，summary 与报告顶层增 `style_belief` 可观测统计。
//! - **单/多 world 两列**：fixed 对手只跑 `single_world`（world 0）；hidden 对手跑 K 个
//!   世界：`single_world` = `single_world_index` 指定世界的结果，`multi_world` = K 世界
//!   按先验权重合成期望（pooled 分母 + Wilson 95% CI + 每 world 明细）。世界 seed 由
//!   `derive_world_seed(seed, 对手下标, world_index)` 派生 ⇒ 与 self 臂/线程无关。
//! - **校准（L3）**：`calib_mcts` 自测臂每决策记录根节点回传均值（「局势分」），
//!   按局分组切分 train/held-out（`fnv1a64("cal_split_v1:"+group) % 10 < 3`）；
//!   held-out 上分别报 raw 与 `reliability_bins_10` 校准后的 ECE / Brier / 可靠性分箱；
//!   样本不足显式 `insufficient_samples`，不伪造指标。
//! - **显式占位/降级**：exploitability / Nash `not_integrated`；使用率/元数据先验未注入
//!   （`legal_uniform_v1`）；受测方仍按引擎全知状态运行（观测掩码/信念入搜索属 ADR-487 B）；
//!   人类克隆臂为频率型行为先验（物种级）；详细见报告 degradations/notes。
//! - **确定性**：同 seed 双跑去时间戳 JSON 与 Markdown 逐字节一致（`--selftest`）。
//!
//! 合规：✅ L1-016（复用 ai_bench/runner/world_sampler，不造第二套对局）/ L1-018 /
//! L1-019（降级与样本不足显式）/ L1-020（无视觉）/ ADR-140/179（报告区分全知口径）。

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use anyhow::{anyhow, bail, Context, Result};
use serde_json::{json, Value};

use battle_ai::gamescript_agent::{
    load_authored_skeleton, load_mined_skeleton, parse_mined_skeleton_id, AuthoredSkeletonEntry,
    GamescriptAgent,
};
use battle_ai::perception::belief::prior_bundle::PriorBundle;
use battle_ai::perception::belief::snapshot::VersionAnchors;
use battle_ai::perception::belief::world_sampler::{
    BeliefWorldConfig, BeliefWorldDomain, DEFAULT_MAX_LINEUP_HYPOTHESES,
};
use battle_ai::perception::belief::world_search::{
    BeliefSearchAccumulator, BeliefSearchConfig, BeliefVisibilityPolicy, BeliefWorldsAgent,
};
use battle_ai::rng::SimpleRng;
use battle_core::gamescript::{
    ClusterId, EffectBindings, GoalVocabFile,
};
use battle_core::models::battle_skill_spec::BattleSkillSpec;

use crate::ai_bench::{self, build_team, AgentDef, BuiltTeam, PoolConfig, MIRROR_BAND};
use crate::calib_agent::CalibDecisionRecord;
use crate::db::Db;
use crate::gamescript_event_adapter::EngineEventAdapter;
use crate::human_clone::{HumanCloneAgent, HumanCloneModel};
use crate::manifest;
use crate::recorder::TurnRecorder;
use crate::runner::{
    default_type_resolver, game_seed, run_game_guarded_opts, run_game_guarded_opts_paused_faints,
    ScriptedOpts, SelfPlayAgent,
};
use crate::sampler::SourcedSide;
use crate::style_policy::{StyleAgent, StyleBeliefConfig, StyleBeliefStats};
use crate::world_sampler::{
    derive_world_seed, sample_world, HiddenWorldConfig, SampledWorld, SampledWorldTeam,
};

/// 隐藏信息池报告 schema。
pub const SCHEMA_POOL: &str = "hidden_info_pool/v1";
/// 校准报告 schema。
pub const SCHEMA_CALIBRATION: &str = "advisor_calibration/v1";
/// 生成器版本（进报告锚）。
pub const GENERATOR_VERSION: &str = "hidden-pool-v1";

/// 校准样本充分性阈值（不足显式不报；均为决策点计数/组计数）。
pub const MIN_TRAIN_DECISIONS: usize = 50;
pub const MIN_TEST_DECISIONS: usize = 50;
pub const MIN_GROUPS_PER_SPLIT: usize = 2;
/// 可靠性分箱数（ECE / 可靠性表）。
pub const CALIBRATION_BINS: usize = 10;

const SPLIT_MOD: u64 = 10;
const HELD_OUT_BUCKETS: u64 = 3;

// ─────────────────────────── 计数与结果 ───────────────────────────

#[derive(Debug, Clone, Default)]
struct MatchupCounters {
    games: usize,
    wins: usize,
    losses: usize,
    timeouts: usize,
    engine_errors: usize,
    turns_sum: i64,
    end_reasons: BTreeMap<String, usize>,
}

impl MatchupCounters {
    fn record(&mut self, winner_idx: usize, end_reason: &str, turns: i32) {
        self.games += 1;
        self.turns_sum += turns.max(0) as i64;
        *self
            .end_reasons
            .entry(end_reason.to_string())
            .or_insert(0) += 1;
        match end_reason {
            "engine_error" => self.engine_errors += 1,
            "max_turns" => self.timeouts += 1,
            _ => {
                if winner_idx == 0 {
                    self.wins += 1;
                } else {
                    self.losses += 1;
                }
            }
        }
    }

    fn decided(&self) -> usize {
        self.wins + self.losses
    }

    fn win_rate(&self) -> Option<f64> {
        if self.decided() == 0 {
            None
        } else {
            Some(self.wins as f64 / self.decided() as f64)
        }
    }

    fn avg_turns(&self) -> f64 {
        if self.games == 0 {
            0.0
        } else {
            self.turns_sum as f64 / self.games as f64
        }
    }

    fn add(&mut self, other: &MatchupCounters) {
        self.games += other.games;
        self.wins += other.wins;
        self.losses += other.losses;
        self.timeouts += other.timeouts;
        self.engine_errors += other.engine_errors;
        self.turns_sum += other.turns_sum;
        for (k, v) in &other.end_reasons {
            *self.end_reasons.entry(k.clone()).or_insert(0) += *v;
        }
    }
}

#[derive(Debug, Clone)]
struct WorldRunResult {
    world_index: u32,
    weight: f64,
    counters: MatchupCounters,
    /// ADR-505 §18.17：逐局结果（配对分析用；仅报告追加，零行为改动）。
    game_outcomes: Vec<GameOutcomeRecord>,
    /// ADR-510 Q2 前置：逐回合轨迹（`--trace-games N` 时每 (对手 × world) 前 N 局）。
    game_traces: Vec<GameTraceRecord>,
}

/// 单局结果记录（ADR-505 §18.17 预登记验证用；不改变游戏种子/策略/原有统计）。
#[derive(Debug, Clone)]
struct GameOutcomeRecord {
    world_index: u32,
    g: usize,
    seed0: u32,
    seed1: u32,
    rng_seed: u32,
    self_team: String,
    opp_team: String,
    winner_idx: usize,
    end_reason: String,
    total_turns: i32,
    /// ADR-507 后续 S1b 前置：GamescriptAgent 失效指标（仅 gamescript 侧 Some；零行为改动，仅报告）。
    gamescript_self: Option<GameScriptStats>,
    gamescript_opp: Option<GameScriptStats>,
}

/// ADR-510 Q2 前置：逐回合动作轨迹（`--trace-games N` 时，每 (对手 × world) 前 N 局记录）。
/// 从 `replay_gate::TraceSink` 提取最小字段（不含局初快照/队伍/全局技能池——避免报告膨胀）；
/// 零行为改动，仅记录（`TraceSink` 只旁路观测，不参与任何决策）。
#[derive(Debug, Clone, serde::Serialize)]
struct GameTraceRecord {
    world_index: u32,
    g: usize,
    winner_idx: usize,
    end_reason: String,
    total_turns: i32,
    /// 引擎 `turn` 调用的动作对序列（`pre_action` 帧无动作，不记）。
    turns: Vec<TraceTurnRecord>,
}

/// 单回合双方动作（`actions[0]`=side0/self，`actions[1]`=side1/opp）。
#[derive(Debug, Clone, serde::Serialize)]
struct TraceTurnRecord {
    turn: i32,
    a0: TraceActionRecord,
    a1: TraceActionRecord,
}

/// 动作最小字段（`battle_core::BattleAction` 枚举的平铺）：`skill_index`/`pet_index`
/// 为 runtime 面索引，技能名/宠物名由分析侧按队伍配置对表还原。
#[derive(Debug, Clone, serde::Serialize)]
struct TraceActionRecord {
    kind: &'static str,
    skill_index: Option<usize>,
    pet_index: Option<usize>,
    use_resonance: bool,
}

fn trace_action_of(a: &battle_core::models::battle_action::BattleAction) -> TraceActionRecord {
    use battle_core::models::battle_action::BattleAction;
    match a {
        BattleAction::UseSkill {
            skill_index,
            use_resonance,
            ..
        } => TraceActionRecord {
            kind: "use_skill",
            skill_index: Some(*skill_index),
            pet_index: None,
            use_resonance: *use_resonance,
        },
        BattleAction::SwitchPet {
            pet_index,
            use_resonance,
        } => TraceActionRecord {
            kind: "switch_pet",
            skill_index: None,
            pet_index: Some(*pet_index),
            use_resonance: *use_resonance,
        },
        BattleAction::ResonanceOnly => TraceActionRecord {
            kind: "resonance_only",
            skill_index: None,
            pet_index: None,
            use_resonance: true,
        },
        BattleAction::Wait => TraceActionRecord {
            kind: "wait",
            skill_index: None,
            pet_index: None,
            use_resonance: false,
        },
    }
}

/// 从轨迹收集器提取逐回合记录（panic 局 sink 停在 panic 前，轨迹如实截断）。
fn extract_turn_records(sink: &crate::replay_gate::TraceSink) -> Vec<TraceTurnRecord> {
    sink.ops
        .iter()
        .filter(|op| op.actions.is_some() && op.frame.op == "turn")
        .filter_map(|op| {
            let actions = op.actions.as_ref()?;
            Some(TraceTurnRecord {
                turn: op.frame.turn,
                a0: trace_action_of(&actions[0]),
                a1: trace_action_of(&actions[1]),
            })
        })
        .collect()
}

/// GamescriptAgent 局末失效/执行统计（来自 decision_log + annotation）。
#[derive(Debug, Clone, serde::Serialize)]
struct GameScriptStats {
    decision_records: usize,
    script_actions: usize,
    skipped_records: usize,
    takeover_records: usize,
    fail_triggers: usize,
    fallback_turns: usize,
    permanent_fallback_turns: usize,
    satisfied_goals: usize,
    completed_transitions: usize,
    lost_transitions: usize,
    steps_total: usize,
    steps_with_emitted: usize,
    actions_emitted_total: usize,
}

fn collect_gamescript_stats(agent: &SelfPlayAgent) -> Option<GameScriptStats> {
    let SelfPlayAgent::Gamescript(a) = agent else {
        return None;
    };
    let log = a.decision_log();
    let ann = a.annotation();
    let mut script_actions = 0usize;
    let mut skipped_records = 0usize;
    let mut takeover_records = 0usize;
    for rec in log {
        match rec.kind {
            "skipped" => skipped_records += 1,
            "takeover" => takeover_records += 1,
            "skill" | "switch" | "resonance_item" => script_actions += 1,
            _ => {}
        }
    }
    let completed_transitions = ann
        .goal_transitions
        .iter()
        .filter(|t| t.kind == "completed")
        .count();
    let lost_transitions = ann.goal_transitions.len() - completed_transitions;
    let steps_total = ann.step_progress.len();
    let steps_with_emitted = ann
        .step_progress
        .iter()
        .filter(|s| s.actions_emitted > 0)
        .count();
    let actions_emitted_total = ann.step_progress.iter().map(|s| s.actions_emitted).sum();
    let permanent_fallback_turns = ann
        .fallback_turns
        .iter()
        .filter(|f| f.permanent)
        .count();
    Some(GameScriptStats {
        decision_records: log.len(),
        script_actions,
        skipped_records,
        takeover_records,
        fail_triggers: ann.fail_triggers.len(),
        fallback_turns: ann.fallback_turns.len(),
        permanent_fallback_turns,
        satisfied_goals: ann.satisfied_goals.len(),
        completed_transitions,
        lost_transitions,
        steps_total,
        steps_with_emitted,
        actions_emitted_total,
    })
}

#[derive(Debug, Clone)]
struct CalibSample {
    group: String,
    decision_index: usize,
    predicted: f64,
    outcome: f64,
}

#[derive(Default)]
struct MatchupResult {
    worlds: Vec<WorldRunResult>,
    calib_samples: Vec<CalibSample>,
    calib_games_total: usize,
    calib_excluded_timeouts: usize,
    calib_excluded_engine_errors: usize,
    /// ADR-487 Batch B：受测方（side 0）为 belief_mcts 时的信念搜索累计统计。
    belief_stats: BeliefSearchAccumulator,
    /// ADR-505：受测方（side 0）为 style_* 时的 observed/belief 决策统计。
    style_belief_stats: StyleBeliefStats,
    /// RM-AI-020 Batch 1 定因：受测方 bounded 决策累计统计（λ 是否真打开/门控拦截）。
    bounded_self_stats: battle_ai::offset_policy::BoundedExploitStats,
    /// RM-AI-020 Batch 1 定因：对手 bounded 臂累计统计。
    bounded_opp_stats: battle_ai::offset_policy::BoundedExploitStats,
}

// ─────────────────────────── 运行时上下文（资产/模型） ───────────────────────────

struct GamescriptPlanAssets {
    vocab: GoalVocabFile,
    bindings: EffectBindings,
    skill_names: HashMap<u64, String>,
    skill_refs: HashMap<String, u64>,
    identity: HashMap<String, (i64, i64, Option<i64>)>,
    skeletons: HashMap<String, AuthoredSkeletonEntry>,
}

fn read_json_file(path: &Path) -> Result<Value> {
    let raw = std::fs::read_to_string(path)
        .with_context(|| format!("读取 JSON 失败: {}", path.display()))?;
    serde_json::from_str(&raw).with_context(|| format!("解析 JSON 失败: {}", path.display()))
}

fn load_identity_map(path: &Path) -> HashMap<String, (i64, i64, Option<i64>)> {
    let mut out = HashMap::new();
    let Ok(v) = read_json_file(path) else {
        return out;
    };
    let Some(pets) = v["pets"].as_array() else {
        return out;
    };
    for p in pets {
        let family = p["id"].as_i64();
        let Some(forms) = p["forms"].as_array() else {
            continue;
        };
        for f in forms {
            let Some(uid) = f["form_uid"].as_str() else {
                continue;
            };
            out.insert(
                uid.to_string(),
                (
                    family.unwrap_or_default(),
                    f["id"].as_i64().unwrap_or_default(),
                    f["game_base_conf_id"].as_i64(),
                ),
            );
        }
    }
    out
}

fn load_skill_maps(path: &Path) -> Result<(HashMap<u64, String>, HashMap<String, u64>)> {
    let v = read_json_file(path)?;
    let mut by_id = HashMap::new();
    let mut by_name = HashMap::new();
    for s in v["skills"].as_array().into_iter().flatten() {
        let (Some(id), Some(name)) = (s["id"].as_u64(), s["name"].as_str()) else {
            continue;
        };
        by_id.insert(id, name.to_string());
        by_name.insert(name.to_string(), id);
    }
    Ok((by_id, by_name))
}

impl GamescriptPlanAssets {
    fn load(seed_data_dir: &Path, skeleton_ids: &[String]) -> Result<Self> {
        let p = |name: &str| seed_data_dir.join(name);
        let vocab: GoalVocabFile = serde_json::from_value(read_json_file(&p(
            "gamescript_goal_vocab.json",
        ))?)
        .context("解析 gamescript_goal_vocab.json 失败")?;
        let bindings: EffectBindings = serde_json::from_value(read_json_file(&p(
            "gamescript_effect_bindings.json",
        ))?)
        .context("解析 gamescript_effect_bindings.json 失败")?;
        let (skill_names, skill_refs) = load_skill_maps(&p("skills.json"))?;
        let identity = load_identity_map(&p("pets.json"));
        if identity.is_empty() {
            bail!(
                "gamescript_plan 资产缺失：{} 无 pets.json 身份表（检查 --seed-data-dir）",
                seed_data_dir.display()
            );
        }
        let authored_path = p("gamescript_authored_v1.json");
        let library_path = p("gamescript_library.json");
        let mut skeletons = HashMap::new();
        for sid in skeleton_ids {
            // RM-LINEUP-007 P2：`mined_e<idx>_v<variant>` 走 mined→AuthoredSkeletonEntry 适配；
            // 其它 id 保持 authored 库原路径。mined 适配 warning（低支持/截断/动作跳过）
            // 显式打印到 stderr，不静默（L1-019）。
            let entry = if parse_mined_skeleton_id(sid).is_some() {
                let conv = load_mined_skeleton(&library_path, sid)
                    .map_err(|e| anyhow!("加载 mined 骨架 `{sid}` 失败: {e}"))?;
                if !conv.warnings.is_empty() {
                    eprintln!(
                        "[gamescript_plan] mined 骨架 {sid} 适配警告（{} 条）: {}",
                        conv.warnings.len(),
                        conv.warnings.join(", ")
                    );
                }
                conv.skeleton
            } else {
                load_authored_skeleton(&authored_path, sid)
                    .map_err(|e| anyhow!("加载 authored 骨架 `{sid}` 失败: {e}"))?
            };
            if entry.vocab_version != vocab.vocab_version {
                bail!(
                    "gamescript_plan 骨架 `{sid}` vocab_version {} ≠ 词表 {}（ADR-466 D1 单源约束）",
                    entry.vocab_version,
                    vocab.vocab_version
                );
            }
            skeletons.insert(sid.clone(), entry);
        }
        Ok(Self {
            vocab,
            bindings,
            skill_names,
            skill_refs,
            identity,
            skeletons,
        })
    }

    fn build_agent(
        &self,
        def: &AgentDef,
        team: &BuiltTeam,
        script_side: usize,
    ) -> Result<GamescriptAgent> {
        let skeleton_id = def.skeleton.as_deref().unwrap_or("authored_snow_v1");
        let skeleton = self
            .skeletons
            .get(skeleton_id)
            .cloned()
            .ok_or_else(|| anyhow!("gamescript_plan 未预载骨架 `{skeleton_id}`"))?;
        let slot_identity: Vec<Option<(i64, i64)>> = team
            .pets
            .iter()
            .map(|p| {
                p.form_uid
                    .as_deref()
                    .and_then(|u| self.identity.get(u))
                    .map(|(f, m, _)| (*f, *m))
            })
            .collect();
        let mut slot_map: Vec<(i64, i64, usize)> = Vec::new();
        for step in &skeleton.steps {
            if let Some(m) = step.member {
                match slot_identity
                    .iter()
                    .position(|s| *s == Some((m.family_id, m.form_id)))
                {
                    Some(pos) => slot_map.push((m.family_id, m.form_id, pos)),
                    None => bail!(
                        "gamescript_plan 骨架步进 member {}/{} 不在队伍 {} 六槽（身份表缺口或队变动）",
                        m.family_id,
                        m.form_id,
                        team.id
                    ),
                }
            }
        }
        // 骨架指纹 vs 构建队 conf 多集（不一致说明队伍/身份表漂移，结果无意义，直接拒跑）
        let mut fp = skeleton.fingerprint.clone();
        fp.sort();
        let mut built: Vec<i64> = team
            .pets
            .iter()
            .filter_map(|p| {
                p.form_uid
                    .as_deref()
                    .and_then(|u| self.identity.get(u))
                    .and_then(|(_, _, conf)| *conf)
            })
            .collect();
        built.sort();
        if !fp.is_empty() && fp != built {
            bail!(
                "gamescript_plan 骨架指纹 {:?} ≠ 构建队 {} conf 多集 {:?}",
                fp,
                team.id,
                built
            );
        }
        // 集群空间（adapter 约定）：剧本执行方集群与对手集群不相交。
        // side 0 = 1..6 / 对手 401..406；side 1 = 401..406 / 对手 1..6。
        let (members, opponents): (HashSet<ClusterId>, HashSet<ClusterId>) = if script_side == 0
        {
            ((1..=6).collect(), (401..=406).collect())
        } else {
            ((401..=406).collect(), (1..=6).collect())
        };
        let adapter = EngineEventAdapter::new(
            self.vocab.clone(),
            self.bindings.clone(),
            members,
            opponents,
            self.skill_refs.clone(),
        );
        Ok(GamescriptAgent::new(
            skeleton,
            slot_map,
            self.skill_names.clone(),
            Box::new(adapter),
        ))
    }
}

struct HiddenPoolCtx {
    human_models: HashMap<String, Arc<HumanCloneModel>>,
    human_meta: HashMap<String, Value>,
    gamescript: Option<GamescriptPlanAssets>,
    // ADR-487 Batch B：信念多世界臂上下文（合法域 + 可选使用率/阵容先验 + 版本锚）。
    belief_domain: Option<Arc<BeliefWorldDomain>>,
    belief_prior: Option<Arc<PriorBundle>>,
    anchors: VersionAnchors,
}

impl HiddenPoolCtx {
    fn build(
        cfg: &PoolConfig,
        seed_data_dir: &Path,
        human_prior_override: Option<&Path>,
        db: &Db,
        db_hash: &str,
        rule_hash: &str,
        belief_prior: Option<Arc<PriorBundle>>,
        prior_version: Option<String>,
    ) -> Result<Self> {
        let mut human_models = HashMap::new();
        let mut human_meta = HashMap::new();
        let mut skeleton_ids: Vec<String> = Vec::new();
        let mut needs_belief_domain = false;
        for d in cfg.self_agents.iter().chain(cfg.opponents.iter()) {
            if d.kind == "human_clone" {
                let key = d.model.clone().unwrap_or_default();
                if human_models.contains_key(&key) {
                    continue;
                }
                let path = match human_prior_override {
                    Some(p) => p.to_path_buf(),
                    None => ai_bench::resolve_input(Path::new(&key)),
                };
                let raw = std::fs::read_to_string(&path)
                    .with_context(|| format!("读取 human_clone 先验失败: {}", path.display()))?;
                let model = HumanCloneModel::from_json_str(&raw)
                    .with_context(|| format!("human_clone 先验校验失败: {}", path.display()))?;
                let file: crate::human_clone::HumanClonePriorFile =
                    serde_json::from_str(&raw).context("解析 human_clone_prior 元数据失败")?;
                let meta = json!({
                    "path": ai_bench::display_path(&path),
                    "artifact_hash": format!("{:016x}", manifest::fnv1a64(raw.as_bytes())),
                    "schema": file.schema,
                    "generator_version": file.generator_version,
                    "source": file.source,
                    "held_out_eval": file.held_out_eval,
                });
                human_models.insert(key.clone(), Arc::new(model));
                human_meta.insert(key, meta);
            }
            if d.kind == "gamescript_plan" {
                let sid = d
                    .skeleton
                    .clone()
                    .unwrap_or_else(|| "authored_snow_v1".to_string());
                if !skeleton_ids.contains(&sid) {
                    skeleton_ids.push(sid);
                }
            }
            if d.kind == "belief_mcts" || ai_bench::parse_style_kind(&d.kind).is_some() {
                needs_belief_domain = true;
            }
        }
        let gamescript = if skeleton_ids.is_empty() {
            None
        } else {
            Some(GamescriptPlanAssets::load(seed_data_dir, &skeleton_ids)?)
        };
        let belief_domain = if needs_belief_domain {
            let domain = crate::world_sampler::build_belief_domain(db, db_hash)?;
            Some(Arc::new(domain))
        } else {
            None
        };
        Ok(Self {
            human_models,
            human_meta,
            gamescript,
            belief_domain,
            belief_prior,
            anchors: VersionAnchors {
                engine_rev: manifest::git_rev(),
                rules_hash: rule_hash.to_string(),
                db_hash: db_hash.to_string(),
                prior_version,
                calibration_version: None,
            },
        })
    }
}

// ─────────────────────────── 小工具 ───────────────────────────

fn round4(v: f64) -> f64 {
    (v * 10_000.0).round() / 10_000.0
}

fn round6(v: f64) -> f64 {
    (v * 1_000_000.0).round() / 1_000_000.0
}

fn bounded_stats_json(s: &battle_ai::offset_policy::BoundedExploitStats) -> Value {
    let calls = s.calls.max(1) as f64;
    let decisions = s.decisions.max(1) as f64;
    json!({
        "calls": s.calls,
        "solution_none": s.solution_none,
        "decisions": s.decisions,
        "lambda_positive": s.lambda_positive,
        "lambda_positive_rate_all_calls": round4(s.lambda_positive as f64 / calls),
        "lambda_positive_rate_solved": round4(s.lambda_positive as f64 / decisions),
        "mean_lambda": round4(s.lambda_sum / decisions),
        "mean_lambda_budget": round4(s.lambda_budget_sum / decisions),
        "mean_confidence": round4(s.confidence_sum / decisions),
        "mean_n_obs": round4(s.n_obs_sum as f64 / decisions),
        "mean_gain": round4(s.gain_sum / decisions),
        "mean_exploitability": round4(s.exploitability_sum / decisions),
        "mean_base_exploitability": round4(s.base_exploitability_sum / decisions),
        "budget_zero": s.budget_zero,
        "budget_zero_rate": round4(s.budget_zero as f64 / decisions),
        "gate_min_samples": s.gate_min_samples,
        "gate_min_samples_rate": round4(s.gate_min_samples as f64 / decisions),
        "gate_margin": s.gate_margin,
        "gate_margin_rate": round4(s.gate_margin as f64 / decisions),
        "lambda_confidence_capped": s.lambda_confidence_capped,
        "lambda_confidence_capped_rate": round4(s.lambda_confidence_capped as f64 / decisions),
    })
}

fn opponent_category(def: &AgentDef) -> String {
    if let Some(c) = &def.category {
        return c.clone();
    }
    match def.kind.as_str() {
        "human_clone" => "human_clone".to_string(),
        "gamescript_plan" => "gamescript_plan".to_string(),
        "mcts" | "calib_mcts" => "strong_search".to_string(),
        "mirror" => "legacy".to_string(),
        _ => "legacy".to_string(),
    }
}

fn world_policy_of(def: &AgentDef) -> String {
    def.world_policy
        .clone()
        .unwrap_or_else(|| "fixed".to_string())
}

fn is_hidden_world(def: &AgentDef) -> bool {
    world_policy_of(def) == "hidden"
}

fn counters_json(c: &MatchupCounters) -> Value {
    let (_rate, lo, hi) = crate::advisor_eval::wilson_ci(c.wins, c.decided());
    json!({
        "games": c.games,
        "wins": c.wins,
        "losses": c.losses,
        "timeouts": c.timeouts,
        "engine_errors": c.engine_errors,
        "decided": c.decided(),
        "win_rate": c.win_rate().map(round4),
        "wilson_lo": lo.map(round4),
        "wilson_hi": hi.map(round4),
        "avg_turns": round4(c.avg_turns()),
        "end_reasons": c.end_reasons,
    })
}

/// 由多世界计数合成「按先验权重期望胜率」：仅世界内 decided>0 的世界参与加权；
/// 无任何已决世界 ⇒ None。
fn weighted_expected_rate(worlds: &[(f64, MatchupCounters)]) -> Option<f64> {
    let mut num = 0.0;
    let mut den = 0.0;
    for (w, c) in worlds {
        if let Some(rate) = c.win_rate() {
            if *w > 0.0 {
                num += *w * rate;
                den += *w;
            }
        }
    }
    if den > 0.0 {
        Some(num / den)
    } else {
        None
    }
}

/// ADR-487 Batch B / ADR-505：受测方有效世界数（belief_mcts/style_* 取实测均值；
/// 其它臂恒 1）。
fn self_def_effective_worlds(
    def: &AgentDef,
    stats: &BeliefSearchAccumulator,
    style_stats: Option<&StyleBeliefStats>,
) -> f64 {
    if def.kind == "belief_mcts" {
        stats
            .effective_worlds_mean()
            .map(round4)
            .unwrap_or(def.belief_k.unwrap_or(3) as f64)
    } else if ai_bench::parse_style_kind(&def.kind).is_some() {
        style_stats
            .filter(|s| s.decisions > 0)
            .map(|s| round4(s.mean_worlds()))
            .unwrap_or(def.belief_k.unwrap_or(3) as f64)
    } else {
        1.0
    }
}

// ─────────────────────────── agent 构建（隐藏池专用） ───────────────────────────

fn build_arm_agent(
    def: &AgentDef,
    cfg: &PoolConfig,
    all: &HashMap<String, AgentDef>,
    ctx: &HiddenPoolCtx,
    team_for_def: &BuiltTeam,
    side_idx: usize,
) -> Result<SelfPlayAgent> {
    match def.kind.as_str() {
        "human_clone" => {
            let key = def.model.clone().unwrap_or_default();
            let model = ctx
                .human_models
                .get(&key)
                .cloned()
                .ok_or_else(|| anyhow!("human_clone {} 的模型未加载: {key}", def.id))?;
            Ok(SelfPlayAgent::HumanClone(Box::new(HumanCloneAgent::new(
                model, None,
            ))))
        }
        "gamescript_plan" => {
            let assets = ctx
                .gamescript
                .as_ref()
                .ok_or_else(|| anyhow!("gamescript_plan {} 资产未加载", def.id))?;
            let agent = assets.build_agent(def, team_for_def, side_idx)?;
            Ok(SelfPlayAgent::Gamescript(Box::new(agent)))
        }
        "belief_mcts" => {
            let domain = ctx
                .belief_domain
                .clone()
                .ok_or_else(|| anyhow!("belief_mcts {} 缺合法域（内部错误）", def.id))?;
            let k = def.belief_k.unwrap_or(3);
            let visibility_policy = match def.belief_visibility.as_deref() {
                None | Some("protocol_roster_v1") => BeliefVisibilityPolicy::ProtocolRoster,
                Some("opponent_active_only_conservative") => {
                    BeliefVisibilityPolicy::ActiveOnlyConservative
                }
                Some(other) => bail!("belief_mcts {} 的 belief_visibility 未知: {other}", def.id),
            };
            let rollout_turns = def.rollout_turns.or(cfg.rollout_turns).unwrap_or(20);
            let heuristic_rollout = match def.rollout_policy.as_deref().unwrap_or("heuristic") {
                "heuristic" => true,
                "random" => false,
                other => bail!("belief_mcts {} 的 rollout_policy 未知: {other}", def.id),
            };
            let config = BeliefSearchConfig {
                world: BeliefWorldConfig {
                    k,
                    max_lineup_hypotheses: DEFAULT_MAX_LINEUP_HYPOTHESES,
                },
                iterations: def.iterations.unwrap_or(100).max(1),
                rollout_turns,
                heuristic_rollout,
                frontier_heuristics: def.frontier_heuristics.unwrap_or(false),
                visibility_policy,
            };
            let agent = BeliefWorldsAgent::new(
                side_idx,
                domain,
                ctx.belief_prior.clone(),
                ctx.anchors.clone(),
                config,
            );
            Ok(SelfPlayAgent::Belief(Box::new(agent)))
        }
        kind if ai_bench::parse_style_kind(kind).is_some() => {
            let style = ai_bench::parse_style_kind(kind).expect("checked style kind");
            let domain = ctx
                .belief_domain
                .clone()
                .ok_or_else(|| anyhow!("{} 缺合法域（内部错误）", def.id))?;
            let k = def.belief_k.unwrap_or(3);
            let visibility_policy = match def.belief_visibility.as_deref() {
                None | Some("protocol_roster_v1") => BeliefVisibilityPolicy::ProtocolRoster,
                Some("opponent_active_only_conservative") => {
                    BeliefVisibilityPolicy::ActiveOnlyConservative
                }
                Some(other) => bail!("{} 的 belief_visibility 未知: {other}", def.id),
            };
            let rollout_turns = def.rollout_turns.or(cfg.rollout_turns).unwrap_or(20);
            let iterations = def.iterations.unwrap_or(30).max(1);
            let agent =
                StyleAgent::new(style, default_type_resolver, iterations, rollout_turns, 0)
                    .with_belief(StyleBeliefConfig {
                        domain,
                        prior: ctx.belief_prior.clone(),
                        anchors: ctx.anchors.clone(),
                        world: BeliefWorldConfig {
                            k,
                            max_lineup_hypotheses: DEFAULT_MAX_LINEUP_HYPOTHESES,
                        },
                        visibility_policy,
                        q_tail_alpha: 0.3,
                    });
            Ok(SelfPlayAgent::Style(Box::new(agent)))
        }
        _ => ai_bench::build_agent(def, cfg, all, 0),
    }
}

fn pick_base_teams(
    self_def: &AgentDef,
    opp_def: &AgentDef,
    g: usize,
    bench_ids: &[String],
    team_by_id: &HashMap<String, BuiltTeam>,
) -> Result<(BuiltTeam, BuiltTeam)> {
    let n = bench_ids.len();
    if n == 0 {
        bail!("bench_teams 解析后为空");
    }
    let get = |id: &str| -> Result<BuiltTeam> {
        team_by_id
            .get(id)
            .cloned()
            .ok_or_else(|| anyhow!("队伍未定义: {id}"))
    };
    let self_base = if let Some(t) = &self_def.team {
        get(t)?
    } else {
        get(&bench_ids[g % n])?
    };
    let opp_base = if opp_def.kind == "mirror" {
        self_base.clone()
    } else if let Some(t) = &opp_def.team {
        get(t)?
    } else {
        get(&bench_ids[(g + 1) % n])?
    };
    Ok((self_base, opp_base))
}

// ─────────────────────────── 单对位运行 ───────────────────────────

#[allow(clippy::too_many_arguments)]
fn run_hidden_matchup(
    self_idx: usize,
    opp_idx: usize,
    self_def: &AgentDef,
    opp_def: &AgentDef,
    cfg: &PoolConfig,
    all: &HashMap<String, AgentDef>,
    global_pool: &HashMap<String, BattleSkillSpec>,
    bench_ids: &[String],
    team_by_id: &HashMap<String, BuiltTeam>,
    games_per_matchup: usize,
    seed: u32,
    worlds: Option<&[SampledWorldTeam]>,
    pvp_baseline: &HashMap<String, SourcedSide>,
    ctx: &HiddenPoolCtx,
    trace_games: u32,
) -> Result<MatchupResult> {
    let matchup_linear = self_idx * cfg.opponents.len() + opp_idx;
    let hidden = is_hidden_world(opp_def);
    let mut out = MatchupResult::default();
    let world_count = if hidden {
        worlds
            .map(|w| w.len())
            .ok_or_else(|| anyhow!("hidden 对手 {} 缺世界集合", opp_def.id))?
    } else {
        1
    };
    // ADR-505：含风格机体的对位用阵亡暂停引擎，让 `StyleAgent::choose_forced_switch`
    // 接管补位；其余对位保持既有 run_game_guarded_opts 行为不变。
    let paused_faints = ai_bench::parse_style_kind(&self_def.kind).is_some()
        || ai_bench::parse_style_kind(&opp_def.kind).is_some();
    let k = cfg.hidden_world.as_ref().map(|h| h.k).unwrap_or(1);
    let weight = if hidden && k > 0 {
        1.0 / k as f64
    } else {
        1.0
    };
    // RM-AI-020 抗剥削探针：`proto_observed` / `proto_uniform` 的 NashMixAgent 在重复
    // 对局间复用同一实例，使 `observed_opponent` 观测计数跨局累积（在线适应）；其余臂
    // 维持每局新建（既有行为零变化）。跨局状态按对位隔离（matchup 并行不共享）。
    let adaptive_kind = |kind: &str| {
        matches!(
            kind,
            "proto_observed"
                | "proto_uniform"
                | "proto_state_observed"
                | "proto_bounded"
                | "exploit_strong_br"
        )
    };
    let keep_self = adaptive_kind(&self_def.kind);
    let keep_opp = adaptive_kind(&opp_def.kind)
        && !(opp_def.kind == "mirror" && opp_def.of.as_deref() == Some("self"));
    let mut persistent_a0: Option<SelfPlayAgent> = None;
    let mut persistent_a1: Option<SelfPlayAgent> = None;

    for world_index in 0..world_count {
        let mut counters = MatchupCounters::default();
        let mut game_outcomes: Vec<GameOutcomeRecord> = Vec::with_capacity(games_per_matchup);
        let mut game_traces: Vec<GameTraceRecord> = Vec::new();
        for g in 0..games_per_matchup {
            let key = (matchup_linear as u64)
                .wrapping_mul(1_000_003)
                .wrapping_add((world_index as u64).wrapping_mul(10_000_019))
                .wrapping_add(g as u64);
            let seed0 = game_seed(seed, key.wrapping_mul(2).wrapping_add(1));
            let seed1 = game_seed(seed, key.wrapping_mul(2).wrapping_add(2));
            let rng_seed = game_seed(seed, key.wrapping_mul(2).wrapping_add(9));

            let (self_base, opp_base) =
                pick_base_teams(self_def, opp_def, g, bench_ids, team_by_id)?;
            let opp_team: SourcedSide = if hidden {
                worlds
                    .expect("hidden 必有 worlds")
                    .get(world_index as usize)
                    .ok_or_else(|| anyhow!("world_index 越界"))?
                    .sourced
                    .clone()
            } else {
                opp_base.sourced.clone()
            };

            if keep_self && persistent_a0.is_none() {
                persistent_a0 = Some(build_arm_agent(self_def, cfg, all, ctx, &self_base, 0)?);
            }
            if keep_opp && persistent_a1.is_none() {
                persistent_a1 = Some(build_arm_agent(opp_def, cfg, all, ctx, &opp_base, 1)?);
            }
            let mut fresh_a0;
            let mut fresh_a1;
            let a0: &mut SelfPlayAgent = match persistent_a0.as_mut() {
                Some(p) => p,
                None => {
                    fresh_a0 = build_arm_agent(self_def, cfg, all, ctx, &self_base, 0)?;
                    &mut fresh_a0
                }
            };
            let a1: &mut SelfPlayAgent = match persistent_a1.as_mut() {
                Some(p) => p,
                None => {
                    fresh_a1 = if opp_def.kind == "mirror" && opp_def.of.as_deref() == Some("self")
                    {
                        build_arm_agent(self_def, cfg, all, ctx, &opp_base, 1)?
                    } else {
                        build_arm_agent(opp_def, cfg, all, ctx, &opp_base, 1)?
                    };
                    &mut fresh_a1
                }
            };
            a0.set_seed(seed0 as u64);
            a1.set_seed(seed1 as u64);

            let self_sourced: &SourcedSide = if hidden {
                pvp_baseline
                    .get(&self_base.id)
                    .ok_or_else(|| anyhow!("缺自测方 PVP 基线: {}", self_base.id))?
            } else {
                &self_base.sourced
            };
            let mut rng = SimpleRng::from_seed(rng_seed);
            let mut rec = TurnRecorder::benchmark();
            // ADR-510 Q2 前置：前 trace_games 局改走 traced 路径（同一内核，仅多记录
            // 轨迹）；风格臂的阵亡暂停引擎不提供 traced 变体，显式拒绝组合。
            let traced_this_game = trace_games > 0 && (g as u32) < trace_games;
            if traced_this_game && paused_faints {
                anyhow::bail!(
                    "trace_games>0 与风格臂（阵亡暂停引擎）组合暂不支持：self={} opp={}",
                    self_def.id,
                    opp_def.id
                );
            }
            let (outcome, trace_record) = if traced_this_game {
                let (outcome, sink) = crate::runner::run_game_guarded_opts_sink(
                    g,
                    self_sourced,
                    &opp_team,
                    global_pool,
                    &mut rng,
                    &mut rec,
                    a0,
                    a1,
                    None,
                    &ScriptedOpts::default(),
                );
                let turns = extract_turn_records(&sink);
                (
                    outcome,
                    Some(GameTraceRecord {
                        world_index: world_index as u32,
                        g,
                        winner_idx: 0,
                        end_reason: String::new(),
                        total_turns: 0,
                        turns,
                    }),
                )
            } else {
                let outcome = if paused_faints {
                    run_game_guarded_opts_paused_faints(
                        g,
                        self_sourced,
                        &opp_team,
                        global_pool,
                        &mut rng,
                        &mut rec,
                        a0,
                        a1,
                        None,
                        &ScriptedOpts::default(),
                    )
                } else {
                    run_game_guarded_opts(
                        g,
                        self_sourced,
                        &opp_team,
                        global_pool,
                        &mut rng,
                        &mut rec,
                        a0,
                        a1,
                        None,
                        &ScriptedOpts::default(),
                    )
                };
                (outcome, None)
            };
            counters.record(outcome.winner_idx, &outcome.end_reason, outcome.total_turns);
            if let Some(mut tr) = trace_record {
                tr.winner_idx = outcome.winner_idx;
                tr.end_reason = outcome.end_reason.clone();
                tr.total_turns = outcome.total_turns;
                game_traces.push(tr);
            }
            let gamescript_self = collect_gamescript_stats(a0);
            let gamescript_opp = collect_gamescript_stats(a1);
            game_outcomes.push(GameOutcomeRecord {
                world_index: world_index as u32,
                g,
                seed0,
                seed1,
                rng_seed,
                self_team: self_base.id.clone(),
                opp_team: opp_base.id.clone(),
                winner_idx: outcome.winner_idx,
                end_reason: outcome.end_reason.clone(),
                total_turns: outcome.total_turns,
                gamescript_self,
                gamescript_opp,
            });
            if let Some(acc) = a0.belief_accumulator() {
                out.belief_stats.merge(acc);
            }
            if let Some(st) = a0.style_belief_stats() {
                out.style_belief_stats.merge(&st);
            }
            if self_def.kind == "calib_mcts" {
                out.calib_games_total += 1;
                match outcome.end_reason.as_str() {
                    "max_turns" => out.calib_excluded_timeouts += 1,
                    "engine_error" => out.calib_excluded_engine_errors += 1,
                    _ => {}
                }
            }
            if let SelfPlayAgent::CalibMcts(a) = a0 {
                let records: Vec<CalibDecisionRecord> = a.take_records();
                if outcome.end_reason != "max_turns" && outcome.end_reason != "engine_error" {
                    let y = if outcome.winner_idx == 0 { 1.0 } else { 0.0 };
                    for (idx, rec) in records.into_iter().enumerate() {
                        if rec.side != 0 {
                            continue;
                        }
                        if let Some(pred) = rec.baseline {
                            out.calib_samples.push(CalibSample {
                                group: format!(
                                    "s{}:o{}:w{}:g{}",
                                    self_def.id, opp_def.id, world_index, g
                                ),
                                decision_index: idx,
                                predicted: pred.clamp(0.0, 1.0),
                                outcome: y,
                            });
                        }
                    }
                }
            }
        }
        out.worlds.push(WorldRunResult {
            world_index: world_index as u32,
            weight,
            counters,
            game_outcomes,
            game_traces,
        });
    }
    if let Some(p) = persistent_a0.as_ref() {
        if let Some(st) = p.bounded_exploit_stats() {
            out.bounded_self_stats = st;
        }
    }
    if let Some(p) = persistent_a1.as_ref() {
        if let Some(st) = p.bounded_exploit_stats() {
            out.bounded_opp_stats = st;
        }
    }
    Ok(out)
}

// ─────────────────────────── 校准聚合 ───────────────────────────

fn bin_of(p: f64) -> usize {
    ((p.clamp(0.0, 1.0) * CALIBRATION_BINS as f64).floor() as usize).min(CALIBRATION_BINS - 1)
}

fn metrics_for(samples: &[(f64, f64)]) -> (Option<f64>, Option<f64>, Vec<Value>) {
    if samples.is_empty() {
        return (None, None, Vec::new());
    }
    let n = samples.len();
    let brier = samples
        .iter()
        .map(|(p, y)| (p - y) * (p - y))
        .sum::<f64>()
        / n as f64;
    let mut bins: Vec<(usize, f64, f64)> = vec![(0, 0.0, 0.0); CALIBRATION_BINS];
    for (p, y) in samples {
        let b = bin_of(*p);
        bins[b].0 += 1;
        bins[b].1 += *p;
        bins[b].2 += *y;
    }
    let mut ece = 0.0;
    let mut out = Vec::with_capacity(CALIBRATION_BINS);
    for (i, (cnt, sum_p, sum_y)) in bins.iter().enumerate() {
        let lo = i as f64 / CALIBRATION_BINS as f64;
        let hi = (i + 1) as f64 / CALIBRATION_BINS as f64;
        let weight = *cnt as f64 / n as f64;
        let (mean_p, mean_y, gap) = if *cnt > 0 {
            let mp = *sum_p / *cnt as f64;
            let my = *sum_y / *cnt as f64;
            (Some(mp), Some(my), Some((mp - my).abs()))
        } else {
            (None, None, None)
        };
        if let Some(g) = gap {
            ece += weight * g;
        }
        out.push(json!({
            "bin": i,
            "lo": lo,
            "hi": hi,
            "n": *cnt,
            "weight": round6(weight),
            "mean_pred": mean_p.map(round6),
            "mean_outcome": mean_y.map(round6),
            "gap": gap.map(round6),
        }));
    }
    (Some(ece), Some(brier), out)
}

/// 校准聚合（显式 3 元统计：总局数/超时/异常）。
fn aggregate_calibration_full(
    samples: &mut [CalibSample],
    calib_games_total: usize,
    calib_excluded_timeouts: usize,
    calib_excluded_engine_errors: usize,
    manifest_common: &Value,
    calib_arm: &str,
) -> Value {
    samples.sort_by(|a, b| {
        a.group
            .cmp(&b.group)
            .then(a.decision_index.cmp(&b.decision_index))
            .then(a.predicted.total_cmp(&b.predicted))
            .then(a.outcome.total_cmp(&b.outcome))
    });
    let is_test = |group: &str| -> bool {
        manifest::fnv1a64(format!("cal_split_v1:{group}").as_bytes()) % SPLIT_MOD
            < HELD_OUT_BUCKETS
    };
    let mut train_groups = HashSet::new();
    let mut test_groups = HashSet::new();
    let mut train: Vec<(f64, f64)> = Vec::new();
    let mut test: Vec<(f64, f64)> = Vec::new();
    let mut all_groups = HashSet::new();
    for s in samples.iter() {
        all_groups.insert(s.group.clone());
        if is_test(&s.group) {
            test_groups.insert(s.group.clone());
            test.push((s.predicted, s.outcome));
        } else {
            train_groups.insert(s.group.clone());
            train.push((s.predicted, s.outcome));
        }
    }

    let mut reasons: Vec<String> = Vec::new();
    if train.len() < MIN_TRAIN_DECISIONS {
        reasons.push(format!(
            "train_decisions {} < {MIN_TRAIN_DECISIONS}",
            train.len()
        ));
    }
    if test.len() < MIN_TEST_DECISIONS {
        reasons.push(format!(
            "test_decisions {} < {MIN_TEST_DECISIONS}",
            test.len()
        ));
    }
    if train_groups.len() < MIN_GROUPS_PER_SPLIT {
        reasons.push(format!(
            "train_groups {} < {MIN_GROUPS_PER_SPLIT}",
            train_groups.len()
        ));
    }
    if test_groups.len() < MIN_GROUPS_PER_SPLIT {
        reasons.push(format!(
            "test_groups {} < {MIN_GROUPS_PER_SPLIT}",
            test_groups.len()
        ));
    }
    let sufficient = reasons.is_empty();

    let dataset = json!({
        "groups_total": all_groups.len(),
        "train_groups": train_groups.len(),
        "test_groups": test_groups.len(),
        "decisions_total": samples.len(),
        "train_decisions": train.len(),
        "test_decisions": test.len(),
        "calib_games_total": calib_games_total,
        "calib_excluded_timeouts": calib_excluded_timeouts,
        "calib_excluded_engine_errors": calib_excluded_engine_errors,
    });

    let thresholds = json!({
        "min_train_decisions": MIN_TRAIN_DECISIONS,
        "min_test_decisions": MIN_TEST_DECISIONS,
        "min_groups_per_split": MIN_GROUPS_PER_SPLIT,
        "num_bins": CALIBRATION_BINS,
    });

    let (raw, calibrated) = if sufficient {
        let (rawn_ece, raw_brier, raw_bins) = metrics_for(&test);
        // train 侧 10 分箱可靠性映射；空箱回退原始预测值（记录 applied_value=null）
        let mut train_cnt = vec![0usize; CALIBRATION_BINS];
        let mut train_sum = vec![0.0f64; CALIBRATION_BINS];
        for (p, y) in &train {
            let b = bin_of(*p);
            train_cnt[b] += 1;
            train_sum[b] += *y;
        }
        let mapping: Vec<Option<f64>> = (0..CALIBRATION_BINS)
            .map(|b| {
                if train_cnt[b] > 0 {
                    Some(round6(train_sum[b] / train_cnt[b] as f64))
                } else {
                    None
                }
            })
            .collect();
        let calibrated_test: Vec<(f64, f64)> = test
            .iter()
            .map(|(p, y)| {
                let b = bin_of(*p);
                (mapping[b].unwrap_or(*p), *y)
            })
            .collect();
        let (cal_ece, cal_brier, cal_bins) = metrics_for(&calibrated_test);
        let mapping_json: Vec<Value> = (0..CALIBRATION_BINS)
            .map(|b| {
                json!({
                    "bin": b,
                    "lo": b as f64 / CALIBRATION_BINS as f64,
                    "hi": (b + 1) as f64 / CALIBRATION_BINS as f64,
                    "train_n": train_cnt[b],
                    "train_mean_outcome": if train_cnt[b] > 0 {
                        Some(round6(train_sum[b] / train_cnt[b] as f64))
                    } else { None },
                    "applied_value": mapping[b],
                })
            })
            .collect();
        let raw = json!({
            "status": "reported",
            "reason": Value::Null,
            "n": test.len(),
            "ece": rawn_ece.map(round6),
            "brier": raw_brier.map(round6),
            "bins": raw_bins,
        });
        let calibrated = json!({
            "status": "reported",
            "reason": Value::Null,
            "n": test.len(),
            "ece": cal_ece.map(round6),
            "brier": cal_brier.map(round6),
            "bins": cal_bins,
            "mapping": mapping_json,
        });
        (raw, calibrated)
    } else {
        let reason = reasons.join("; ");
        let raw = json!({
            "status": "insufficient_samples",
            "reason": reason,
            "n": test.len(),
            "ece": Value::Null,
            "brier": Value::Null,
            "bins": [],
        });
        let calibrated = json!({
            "status": "insufficient_samples",
            "reason": reason,
            "n": test.len(),
            "ece": Value::Null,
            "brier": Value::Null,
            "bins": [],
            "mapping": [],
        });
        (raw, calibrated)
    };

    json!({
        "schema": SCHEMA_CALIBRATION,
        "generator_version": GENERATOR_VERSION,
        "manifest": {
            "predicted_arm": calib_arm,
            "predicted_key": "root_baseline",
            "terminology": "raw 值称「局势分」(situation_score)；仅 calibrated 称 calibrated_win_probability 并绑定本校准版本",
            "calibration_method": "reliability_bins_10",
            "split_rule": "fnv1a64('cal_split_v1:' + group) % 10 < 3 => held_out (group = self:opp:world:game)",
            "anchor": manifest_common,
        },
        "dataset": dataset,
        "thresholds": thresholds,
        "raw": raw,
        "calibrated": calibrated,
        "belief_interval_calibration": {
            "status": "referenced_adr487_batch_a",
            "report": "docs/evals/advisor/belief_coverage_seed20261215.json",
            "reason": "区间覆盖基线见 ADR-487 Batch A；TeamBelief absent / intent disabled，无信念概率标签，本批不伪造 Brier/ECE",
        },
        "degradations": [
            "calibration_samples_correlated_within_game：同一局多个决策共享同一胜负标签，按局分组切分防泄漏，但置信区间仍受组内相关影响；本报告只报点估计与分箱，不做显著性检验",
            "reliability_bins_10：先上线 10 分箱可靠性映射；空箱回退原始预测值（applied_value=null），样本量增长后再选 isotonic/Platt",
            "predicted_score_is_situation_score：raw = MCTS 根节点回传均值，未经校准不叫胜率",
        ],
        "notes": [
            "group = self 臂 id : 对手 id : world_index : game_index；同一局所有决策同组，不跨 train/held-out",
            "样本不足时 raw/calibrated 均显式 status=insufficient_samples 且 ece/brier=null、bins=[]",
        ],
    })
}

// ─────────────────────────── 报告装配 ───────────────────────────

fn aggregate_cell_counters(
    rows: &[Value],
    category_filter: Option<&str>,
    self_filter: Option<&str>,
    mode: &str,
) -> (MatchupCounters, usize) {
    let mut total = MatchupCounters::default();
    let mut cells = 0usize;
    for row in rows {
        let cat = row["opponent_category"].as_str().unwrap_or("");
        if let Some(cf) = category_filter {
            if cat != cf {
                continue;
            }
        }
        if let Some(sf) = self_filter {
            if row["self"].as_str().unwrap_or("") != sf {
                continue;
            }
        }
        let cell = if mode == "single" {
            &row["single_world"]
        } else {
            if row["multi_world"]["status"] != "measured" {
                continue;
            }
            &row["multi_world"]
        };
        cells += 1;
        let mut c = MatchupCounters::default();
        c.games = cell["games"].as_u64().unwrap_or(0) as usize;
        c.wins = cell["wins"].as_u64().unwrap_or(0) as usize;
        c.losses = cell["losses"].as_u64().unwrap_or(0) as usize;
        c.timeouts = cell["timeouts"].as_u64().unwrap_or(0) as usize;
        c.engine_errors = cell["engine_errors"].as_u64().unwrap_or(0) as usize;
        total.add(&c);
    }
    (total, cells)
}

fn rate_summary_json(c: &MatchupCounters) -> Value {
    let (_, lo, hi) = crate::advisor_eval::wilson_ci(c.wins, c.decided());
    json!({
        "games": c.games,
        "wins": c.wins,
        "losses": c.losses,
        "timeouts": c.timeouts,
        "engine_errors": c.engine_errors,
        "decided": c.decided(),
        "win_rate": c.win_rate().map(round4),
        "wilson_lo": lo.map(round4),
        "wilson_hi": hi.map(round4),
    })
}

fn render_pool_markdown(report: &Value) -> String {
    let m = &report["manifest"];
    let mut s = String::new();
    s.push_str("# 隐藏信息对抗池报告（ADR-486 Batch B · L2）\n\n");
    s.push_str(&format!(
        "- schema: `{}` · generator: `{}`\n- seed: `{}` · games/matchup: `{}` · worlds K: `{}` · total games: `{}` · threads_config: `{}`\n",
        report["schema"].as_str().unwrap_or(""),
        report["generator_version"].as_str().unwrap_or(""),
        m["seed"],
        m["games_per_matchup"],
        m["worlds_k"],
        m["total_games"],
        m["threads_config"],
    ));
    let dims = m["world_sampling"]["dimensions"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|v| v.as_str())
                .collect::<Vec<_>>()
                .join(", ")
        })
        .unwrap_or_default();
    s.push_str(&format!(
        "- engine_rev: `{}` · engine_source_hash: `{}` · db_hash: `{}` · rule_hash: `{}`\n- config: `{}` · config_fnv1a64: `{}` · rollout_turns: `{}`\n- world prior: `{}` · cultivation: `{}` · dimensions: `{}`\n\n",
        m["engine_rev"].as_str().unwrap_or(""),
        m["engine_source_hash"].as_str().unwrap_or(""),
        m["db_hash"].as_str().unwrap_or(""),
        m["rule_hash"].as_str().unwrap_or(""),
        m["config_path"].as_str().unwrap_or(""),
        m["config_fnv1a64"].as_str().unwrap_or(""),
        m["rollout_turns"],
        m["world_sampling"]["prior"].as_str().unwrap_or(""),
        m["world_sampling"]["cultivation"].as_str().unwrap_or(""),
        dims,
    ));

    s.push_str("## 单 world vs 多 world 胜率矩阵\n\n");
    s.push_str("> 单元格 = `单 world 胜/已决 (胜率)` / `多 world 胜/已决 (胜率)`；多世界为 K 世界 pooled（游戏数 = K×局数；胜率分母 = 已决局 decided，排除超时/异常；Wilson 95% CI 见 JSON）；fixed 对手多 world 不适用。\n\n");
    s.push_str("| self \\ opponent (category) | single_world | multi_world |\n|---|---|---|\n");
    for row in report["matrix"].as_array().into_iter().flatten() {
        let single = &row["single_world"];
        let multi = &row["multi_world"];
        let multi_str = if multi["status"] == "measured" {
            format!(
                "{}/{} ({:.1}%) · Wilson [{:.3}, {:.3}]",
                multi["wins"],
                multi["decided"],
                multi["win_rate"].as_f64().unwrap_or(0.0) * 100.0,
                multi["wilson_lo"].as_f64().unwrap_or(0.0),
                multi["wilson_hi"].as_f64().unwrap_or(0.0),
            )
        } else {
            format!("—（{}）", multi["status"].as_str().unwrap_or("not_applicable"))
        };
        let single_str = format!(
            "{}/{} ({:.1}%) · Wilson [{:.3}, {:.3}]",
            single["wins"],
            single["decided"],
            single["win_rate"].as_f64().unwrap_or(0.0) * 100.0,
            single["wilson_lo"].as_f64().unwrap_or(0.0),
            single["wilson_hi"].as_f64().unwrap_or(0.0),
        );
        let mut extra = String::new();
        let to = single["timeouts"].as_u64().unwrap_or(0);
        let ee = single["engine_errors"].as_u64().unwrap_or(0);
        if to > 0 || ee > 0 {
            extra.push_str(&format!(" · 超时 {to} · 异常 {ee}"));
        }
        s.push_str(&format!(
            "| `{}` × `{}` ({}) | {}{} | {} |\n",
            row["self"].as_str().unwrap_or(""),
            row["opponent"].as_str().unwrap_or(""),
            row["opponent_category"].as_str().unwrap_or(""),
            single_str,
            extra,
            multi_str,
        ));
    }
    s.push('\n');

    s.push_str("## 分世界明细（hidden_variant）\n\n");
    for row in report["matrix"].as_array().into_iter().flatten() {
        if row["opponent_world_policy"] != "hidden" {
            continue;
        }
        let per = row["multi_world"]["per_world"].as_array().cloned().unwrap_or_default();
        if per.is_empty() {
            continue;
        }
        s.push_str(&format!(
            "- `{}` × `{}`：\n",
            row["self"].as_str().unwrap_or(""),
            row["opponent"].as_str().unwrap_or("")
        ));
        for w in per {
            s.push_str(&format!(
            "  - world {}（weight {:.3}）：{}/{} ({:.1}%) · Wilson [{:.3}, {:.3}]\n",
            w["world_index"],
            w["weight"].as_f64().unwrap_or(0.0),
            w["wins"],
            w["decided"],
            w["win_rate"].as_f64().unwrap_or(0.0) * 100.0,
            w["wilson_lo"].as_f64().unwrap_or(0.0),
            w["wilson_hi"].as_f64().unwrap_or(0.0),
            ));
        }
    }
    s.push('\n');

    if report["belief_search"].is_object() {
        s.push_str("## 信念多世界搜索（belief_mcts）\n\n");
        if let Some(arms) = report["belief_search"]["arms"].as_object() {
            for (arm_id, arm) in arms {
                let st = &arm["stats"];
                let deg = st["degradation_counts"]
                    .as_object()
                    .map(|m| {
                        m.iter()
                            .map(|(k, v)| format!("`{k}`×{v}"))
                            .collect::<Vec<_>>()
                            .join(", ")
                    })
                    .unwrap_or_default();
                let fmt_opt = |v: &Value| -> String {
                    v.as_f64()
                        .map(|x| format!("{x:.4}"))
                        .unwrap_or_else(|| "—".to_string())
                };
                s.push_str(&format!(
                    "- `{arm_id}`：K=`{}` · iterations=`{}` · visibility=`{}` · decisions=`{}` · effective_worlds mean=`{}`（min `{}` / max `{}`）· max_world_weight_mean=`{}` · fallback=`{}`\n  - degradation_counts: {}\n",
                    arm["k"],
                    arm["iterations"],
                    arm["visibility_policy"].as_str().unwrap_or(""),
                    st["decisions"],
                    fmt_opt(&st["effective_worlds_mean"]),
                    fmt_opt(&st["effective_worlds_min"]),
                    fmt_opt(&st["effective_worlds_max"]),
                    fmt_opt(&st["max_world_weight_mean"]),
                    st["fallback_decisions"],
                    if deg.is_empty() { "—".to_string() } else { deg },
                ));
            }
        }
        s.push('\n');
    }

    s.push_str("## 汇总拆解\n\n");
    s.push_str("| 组 | single_world (wins/decided, rate, CI) | multi_world (wins/decided, rate, CI) |\n|---|---|---|\n");
    for (key, row) in [
        ("self_play(legacy+hidden+strong)", &report["summary"]["self_play"]),
        ("human_clone(单列)", &report["summary"]["human_clone"]),
        ("gamescript_plan(单列)", &report["summary"]["gamescript_plan"]),
    ] {
        let fmt = |v: &Value| -> String {
            if v["decided"].as_u64().unwrap_or(0) == 0 && v["status"].as_str() == Some("not_applicable") {
                "—（not_applicable）".to_string()
            } else if v["status"].as_str() == Some("no_self_play_cells") {
                "—（无自对弈格）".to_string()
            } else {
                format!(
                    "{}/{} ({:.1}%) · [{:.3}, {:.3}]",
                    v["wins"],
                    v["decided"],
                    v["win_rate"].as_f64().unwrap_or(0.0) * 100.0,
                    v["wilson_lo"].as_f64().unwrap_or(0.0),
                    v["wilson_hi"].as_f64().unwrap_or(0.0),
                )
            }
        };
        s.push_str(&format!(
            "| {key} | {} | {} |\n",
            fmt(&row["single_world"]),
            fmt(&row["multi_world"])
        ));
    }
    s.push('\n');

    if let Some(cats) = report["summary"]["self_play"]["by_category"].as_object() {
        s.push_str("### 自对弈汇总 · 按对手类别\n\n| 类别 | single_world | multi_world |\n|---|---|---|\n");
        for (cat, v) in cats {
            let fmt = |x: &Value| -> String {
                if x["status"].as_str() == Some("not_applicable") {
                    "—（not_applicable）".to_string()
                } else {
                    format!(
                        "{}/{} ({:.1}%)",
                        x["wins"],
                        x["decided"],
                        x["win_rate"].as_f64().unwrap_or(0.0) * 100.0
                    )
                }
            };
            s.push_str(&format!(
                "| `{cat}` | {} | {} |\n",
                fmt(&v["single_world"]),
                fmt(&v["multi_world"])
            ));
        }
        s.push('\n');
    }

    s.push_str("## 显式占位\n\n");
    s.push_str(&format!(
        "- exploitability / Nash：`{}`（{}）\n\n",
        report["exploitability_nash"]["status"].as_str().unwrap_or(""),
        report["exploitability_nash"]["reason"].as_str().unwrap_or("")
    ));

    s.push_str("## 镜像 sanity\n\n");
    let san = &report["sanity"];
    if san["status"] == "ok" {
        s.push_str(&format!(
            "- opponent: `{}`（of `{}`）\n- 胜率: {} · 已决 {}/{} · 超时 {}\n- 宽容带: {:.0}%~{:.0}% · in_band: `{}`\n- note: {}\n\n",
            san["opponent"].as_str().unwrap_or(""),
            san["of"].as_str().unwrap_or(""),
            san["win_rate"].as_f64().map(|v| format!("{:.1}%", v * 100.0)).unwrap_or_else(|| "—".into()),
            san["decided"],
            san["games"],
            san["timeouts"],
            MIRROR_BAND.0 * 100.0,
            MIRROR_BAND.1 * 100.0,
            san["in_band"],
            san["note"].as_str().unwrap_or(""),
        ));
    } else {
        s.push_str(&format!(
            "- status: `{}` · reason: {}\n\n",
            san["status"].as_str().unwrap_or(""),
            san["reason"].as_str().unwrap_or("")
        ));
    }

    s.push_str("## 显式登记的口径退化\n\n");
    for d in report["degradations"].as_array().into_iter().flatten() {
        s.push_str(&format!("- {}\n", d.as_str().unwrap_or("")));
    }
    s.push_str("\n## 口径说明\n\n");
    for n in report["notes"].as_array().into_iter().flatten() {
        s.push_str(&format!("- {}\n", n.as_str().unwrap_or("")));
    }
    s.push_str("\n> 复现：同 `--config` / `--seed` / `--games-per-matchup` 重跑，去时间戳报告逐字节一致（`--selftest` 机械校验）。\n\n");
    s.push_str("## 复现命令（仓库根；私有数据环境）\n\n```bash\n");
    s.push_str(&format!(
        "cargo run --manifest-path core/Cargo.toml --release -p self-play --bin advisor_pool -- \\\n  --config {} --db {} --out docs/evals/advisor \\\n  --games-per-matchup {} --seed {} --threads {}\n",
        m["config_path"].as_str().unwrap_or("docs/evals/ai-bench/pool_v2.json"),
        m["db_path"].as_str().unwrap_or(".dev_data/loy_showdown.sqlite"),
        m["games_per_matchup"].as_u64().unwrap_or(4),
        m["seed"].as_u64().unwrap_or(20261215),
        m["threads_config"].as_u64().unwrap_or(0),
    ));
    s.push_str("```\n\n> 同参数加 `--selftest` 可验双跑逐字节一致；`--seed-data-dir` 缺省 `assets/seed_data`（gamescript_plan 臂需要 vocab/bindings/skills/pets/authored 资产）；`--human-clone-prior` 缺省取配置 `model` 字段。\n");
    s
}

fn render_calibration_markdown(cal: &Value) -> String {
    let mut s = String::new();
    s.push_str("# 军师校准报告（ADR-486 Batch B · L3）\n\n");
    s.push_str(&format!(
        "- schema: `{}` · generator: `{}`\n- 预测臂: `{}` · 指标键: `{}` · 方法: `{}`\n- 切分: {}\n\n",
        cal["schema"].as_str().unwrap_or(""),
        cal["generator_version"].as_str().unwrap_or(""),
        cal["manifest"]["predicted_arm"].as_str().unwrap_or(""),
        cal["manifest"]["predicted_key"].as_str().unwrap_or(""),
        cal["manifest"]["calibration_method"].as_str().unwrap_or(""),
        cal["manifest"]["split_rule"].as_str().unwrap_or(""),
    ));
    let d = &cal["dataset"];
    s.push_str(&format!(
        "- 数据：总组 {}（train {} / test {}）· 决策 {}（train {} / test {}）· 校准臂局数 {}（排除超时 {} / 异常 {}）\n\n",
        d["groups_total"], d["train_groups"], d["test_groups"],
        d["decisions_total"], d["train_decisions"], d["test_decisions"],
        d["calib_games_total"], d["calib_excluded_timeouts"], d["calib_excluded_engine_errors"],
    ));
    s.push_str("## Held-out 指标（raw 局势分 vs calibrated）\n\n");
    s.push_str("| 口径 | status | n | ECE | Brier |\n|---|---|---|---|---|\n");
    for (name, obj) in [("raw（局势分）", &cal["raw"]), ("calibrated（10 分箱）", &cal["calibrated"])] {
        s.push_str(&format!(
            "| {name} | `{}` | {} | {} | {} |\n",
            obj["status"].as_str().unwrap_or(""),
            obj["n"],
            obj["ece"].as_f64().map(|v| format!("{v:.6}")).unwrap_or_else(|| "—".into()),
            obj["brier"].as_f64().map(|v| format!("{v:.6}")).unwrap_or_else(|| "—".into()),
        ));
    }
    s.push('\n');
    for (name, obj) in [("raw 可靠性分箱", &cal["raw"]), ("calibrated 可靠性分箱", &cal["calibrated"])] {
        s.push_str(&format!("### {name}\n\n"));
        if obj["status"] != "reported" {
            s.push_str(&format!("- status: `{}` · reason: {}\n\n", obj["status"].as_str().unwrap_or(""), obj["reason"].as_str().unwrap_or("")));
            continue;
        }
        s.push_str("| bin | 区间 | n | weight | mean_pred | mean_outcome | gap |\n|---|---|---|---|---|---|---|\n");
        for b in obj["bins"].as_array().into_iter().flatten() {
            let right = if b["bin"].as_u64() == Some((CALIBRATION_BINS - 1) as u64) {
                ']'
            } else {
                ')'
            };
            s.push_str(&format!(
                "| {} | [{:.1}, {:.1}{} | {} | {} | {} | {} | {} |\n",
                b["bin"], b["lo"].as_f64().unwrap_or(0.0), b["hi"].as_f64().unwrap_or(0.0), right,
                b["n"], b["weight"],
                b["mean_pred"].as_f64().map(|v| format!("{v:.4}")).unwrap_or_else(|| "—".into()),
                b["mean_outcome"].as_f64().map(|v| format!("{v:.4}")).unwrap_or_else(|| "—".into()),
                b["gap"].as_f64().map(|v| format!("{v:.4}")).unwrap_or_else(|| "—".into()),
            ));
        }
        s.push('\n');
    }
    s.push_str(&format!(
        "## 区间/信念校准\n\n- status: `{}` · report: `{}`\n- reason: {}\n\n",
        cal["belief_interval_calibration"]["status"].as_str().unwrap_or(""),
        cal["belief_interval_calibration"]["report"].as_str().unwrap_or(""),
        cal["belief_interval_calibration"]["reason"].as_str().unwrap_or(""),
    ));
    s.push_str("## 退化与说明\n\n");
    for x in cal["degradations"].as_array().into_iter().flatten() {
        s.push_str(&format!("- {}\n", x.as_str().unwrap_or("")));
    }
    for x in cal["notes"].as_array().into_iter().flatten() {
        s.push_str(&format!("- {}\n", x.as_str().unwrap_or("")));
    }
    s.push_str("\n> 复现：同 `hidden_info_pool` 报告命令（`advisor_pool --config ... --db ... --games-per-matchup ... --seed ...`）会同时写出本 `calibration_seed<seed>.{json,md}`；同参数加 `--selftest` 可验双跑逐字节一致。\n");
    s
}

// ─────────────────────────── 顶层运行 ───────────────────────────

pub struct HiddenPoolRun {
    pub pool_report: Value,
    pub pool_markdown: String,
    pub calibration_report: Value,
    pub calibration_markdown: String,
    pub total_games: usize,
}

#[derive(Debug, Clone)]
pub struct HiddenPoolConfig {
    pub pool: PoolConfig,
    pub pool_bytes: Vec<u8>,
    pub pool_path: PathBuf,
    pub db_path: PathBuf,
    pub games_per_matchup: usize,
    pub seed: u32,
    pub threads: usize,
    pub seed_data_dir: PathBuf,
    pub human_clone_prior: Option<PathBuf>,
    /// ADR-487 Batch B：可选使用率/阵容先验包（`prior_bundle/v1` JSON）；缺省 →
    /// belief_mcts 臂显式降级到学习面均匀（报告 degradation 计数可见）。
    pub belief_prior: Option<PathBuf>,
    /// ADR-510 Q2 前置：每 (对手 × world) 前 N 局记录逐回合轨迹（0 = 关）。
    pub trace_games: u32,
}

pub fn run_hidden_pool(cfg: &HiddenPoolConfig) -> Result<HiddenPoolRun> {
    if cfg.pool.version < 2 {
        bail!(
            "advisor_pool 需要池配置 version 2（实际 {}）",
            cfg.pool.version
        );
    }
    if cfg.games_per_matchup == 0 {
        bail!("games_per_matchup 必须 ≥1");
    }
    let hw_cfg: HiddenWorldConfig = cfg
        .pool
        .hidden_world
        .clone()
        .unwrap_or_else(HiddenWorldConfig::default);
    hw_cfg.validate()?;
    let any_hidden = cfg
        .pool
        .opponents
        .iter()
        .any(|d| is_hidden_world(d));
    if any_hidden && cfg.pool.hidden_world.is_none() {
        bail!("存在 world_policy=hidden 对手但配置缺 hidden_world");
    }
    if cfg.pool.self_agents.iter().any(|d| is_hidden_world(d)) {
        bail!("self 臂 world_policy=hidden 暂不支持（隐藏世界只作用于对手侧，ADR-486 Batch B 口径）");
    }

    let effective_threads = if cfg.threads == 0 {
        std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(1)
            .clamp(1, 8)
    } else {
        cfg.threads.max(1)
    };
    let db = Db::open(&cfg.db_path)
        .with_context(|| format!("打开种子库失败: {}", cfg.db_path.display()))?;
    let db_hash = manifest::hash_file(&cfg.db_path).unwrap_or_else(|_| "unreadable".into());
    let rule_hash = db.rule_hash();
    let global_pool: HashMap<String, BattleSkillSpec> = db
        .all_skills()?
        .iter()
        .map(|r| (r.name.clone(), crate::convert::skill_row_to_spec(r)))
        .collect();
    if global_pool.is_empty() {
        bail!("种子库技能表为空");
    }

    // ADR-487 Batch B：可选使用率/阵容先验包（宿主注入；带版本锚；缺省显式降级）。
    let (belief_prior, belief_prior_meta, prior_version) = match &cfg.belief_prior {
        Some(p) => {
            let path = ai_bench::resolve_input(p);
            let raw = std::fs::read_to_string(&path)
                .with_context(|| format!("读取 belief_prior 失败: {}", path.display()))?;
            let bundle = PriorBundle::from_json(&raw).map_err(|issues| {
                let first = issues
                    .first()
                    .map(|i| format!("{}: {}", i.code, i.message))
                    .unwrap_or_default();
                anyhow!("belief_prior 校验失败（{} 条问题；首个: {first}）", issues.len())
            })?;
            let hash = manifest::fnv1a64(raw.as_bytes());
            let meta = json!({
                "path": ai_bench::display_path(&path),
                "artifact_hash": format!("{hash:016x}"),
                "schema": bundle.schema_version,
                "generated_at": bundle.generated_at,
                "season": bundle.season,
                "segment": bundle.segment,
                "species_count": bundle.species.len(),
                "templates_count": bundle.teams.templates.len(),
            });
            let ver = format!("{}@{:016x}", bundle.schema_version, hash);
            (Some(Arc::new(bundle)), Some(meta), Some(ver))
        }
        None => (None, None, None),
    };
    let ctx = HiddenPoolCtx::build(
        &cfg.pool,
        &cfg.seed_data_dir,
        cfg.human_clone_prior.as_deref(),
        &db,
        &db_hash,
        &rule_hash,
        belief_prior,
        prior_version,
    )?;

    // 队伍构建（与 ai_bench 同单点路径）
    let built_teams: Vec<BuiltTeam> = cfg
        .pool
        .teams
        .iter()
        .map(|t| build_team(t, &db))
        .collect::<Result<_>>()?;
    let team_by_id: HashMap<String, BuiltTeam> = built_teams
        .iter()
        .map(|t| (t.id.clone(), t.clone()))
        .collect();
    let bench_ids: Vec<String> = if cfg.pool.bench_teams.is_empty() {
        built_teams.iter().map(|t| t.id.clone()).collect()
    } else {
        cfg.pool.bench_teams.clone()
    };
    if bench_ids.is_empty() {
        bail!("bench_teams 解析后为空");
    }

    // 世界集合：按对手下标 × world_index 派生（与 self 臂无关 ⇒ 配对可比的隐藏世界）
    let mut worlds_by_opp: HashMap<usize, Vec<SampledWorldTeam>> = HashMap::new();
    for (opp_idx, opp_def) in cfg.pool.opponents.iter().enumerate() {
        if !is_hidden_world(opp_def) {
            continue;
        }
        let team_id = opp_def
            .team
            .as_deref()
            .ok_or_else(|| anyhow!("hidden 对手 {} 缺 team", opp_def.id))?;
        let base = team_by_id
            .get(team_id)
            .ok_or_else(|| anyhow!("hidden 对手 {} 引用未定义队伍: {team_id}", opp_def.id))?;
        let mut worlds = Vec::with_capacity(hw_cfg.k as usize);
        for w in 0..hw_cfg.k {
            let ws = derive_world_seed(cfg.seed, opp_idx, w);
            let sampled = sample_world(base, &db, &hw_cfg, ws, w)?;
            worlds.push(sampled);
        }
        worlds_by_opp.insert(opp_idx, worlds);
    }

    // 隐藏变体对局的自测方面板基线：PVP 标准培养 + 中性性格 + 零个体（仅面板物化，
    // 不改技能/首发），避免 base-stat 自测方 vs PVP 隐藏对手的尺度错配；旧 7 对手对位
    // 仍使用原 base-stat 口径（回归连续）。
    let baseline_cfg = HiddenWorldConfig {
        dimensions: Vec::new(),
        ..Default::default()
    };
    let mut pvp_baseline: HashMap<String, SourcedSide> = HashMap::new();
    if any_hidden {
        for t in &built_teams {
            let sw = sample_world(t, &db, &baseline_cfg, 0, 0)?;
            pvp_baseline.insert(t.id.clone(), sw.sourced);
        }
    }

    let all: HashMap<String, AgentDef> = cfg
        .pool
        .self_agents
        .iter()
        .chain(cfg.pool.opponents.iter())
        .map(|d| (d.id.clone(), d.clone()))
        .collect();

    let total_matchups = cfg.pool.self_agents.len() * cfg.pool.opponents.len();
    let mut results: Vec<Option<MatchupResult>> = (0..total_matchups).map(|_| None).collect();
    let next = std::sync::atomic::AtomicUsize::new(0);
    let run_one = |i: usize| -> Result<MatchupResult> {
        let self_idx = i / cfg.pool.opponents.len();
        let opp_idx = i % cfg.pool.opponents.len();
        let self_def = &cfg.pool.self_agents[self_idx];
        let opp_def = &cfg.pool.opponents[opp_idx];
        let worlds = worlds_by_opp.get(&opp_idx).map(|v| v.as_slice());
        run_hidden_matchup(
            self_idx,
            opp_idx,
            self_def,
            opp_def,
            &cfg.pool,
            &all,
            &global_pool,
            &bench_ids,
            &team_by_id,
            cfg.games_per_matchup,
            cfg.seed,
            worlds,
            &pvp_baseline,
            &ctx,
            cfg.trace_games,
        )
    };

    if effective_threads <= 1 {
        for i in 0..total_matchups {
            results[i] = Some(run_one(i)?);
        }
    } else {
        use std::sync::mpsc;
        let (tx, rx) = mpsc::channel::<(usize, Result<MatchupResult>)>();
        std::thread::scope(|scope| {
            for _ in 0..effective_threads.min(total_matchups) {
                let tx = tx.clone();
                let next = &next;
                let run_one = &run_one;
                scope.spawn(move || loop {
                    let i = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                    if i >= total_matchups {
                        break;
                    }
                    if tx.send((i, run_one(i))).is_err() {
                        break;
                    }
                });
            }
            drop(tx);
            for (i, r) in rx {
                match r {
                    Ok(v) => results[i] = Some(v),
                    Err(e) => eprintln!("[advisor-pool] matchup {i} 失败: {e:#}"),
                }
            }
        });
        for (i, slot) in results.iter().enumerate() {
            if slot.is_none() {
                bail!("matchup {i} 未产出结果（线程失败，见 stderr）");
            }
        }
    }

    let mut matrix: Vec<Value> = Vec::new();
    let mut total_games = 0usize;
    let mut world_json: BTreeMap<String, Vec<Value>> = BTreeMap::new();
    let mut calib_samples: Vec<CalibSample> = Vec::new();
    let mut calib_games_total = 0usize;
    let mut calib_excluded_timeouts = 0usize;
    let mut calib_excluded_engine_errors = 0usize;
    let mut calib_arm_id = String::new();
    let mut self_belief_totals: BTreeMap<String, BeliefSearchAccumulator> = BTreeMap::new();
    let mut style_belief_totals: BTreeMap<String, StyleBeliefStats> = BTreeMap::new();

    // 预计算世界摘要
    for (opp_idx, worlds) in &worlds_by_opp {
        let opp_def = &cfg.pool.opponents[*opp_idx];
        let normalized_w = 1.0 / worlds.len().max(1) as f64;
        let entries: Vec<Value> = worlds
            .iter()
            .map(|w| world_json_entry(&w.world, normalized_w))
            .collect();
        world_json.insert(opp_def.id.clone(), entries);
    }

    for i in 0..total_matchups {
        let r = results[i].take().expect("已断言非空");
        let self_idx = i / cfg.pool.opponents.len();
        let opp_idx = i % cfg.pool.opponents.len();
        let self_def = &cfg.pool.self_agents[self_idx];
        let opp_def = &cfg.pool.opponents[opp_idx];
        let category = opponent_category(opp_def);
        let hidden = is_hidden_world(opp_def);
        total_games += r.worlds.iter().map(|w| w.counters.games).sum::<usize>();
        // 汇总口径与 self_play 一致（排除单列臂 human_clone / gamescript_plan）；
        // 矩阵行自身仍保留逐格 self_belief（含单列对位明细）。
        if r.belief_stats.decisions > 0
            && category != "human_clone"
            && category != "gamescript_plan"
        {
            self_belief_totals
                .entry(self_def.id.clone())
                .or_default()
                .merge(&r.belief_stats);
        }
        if r.style_belief_stats.decisions > 0
            && category != "human_clone"
            && category != "gamescript_plan"
        {
            style_belief_totals
                .entry(self_def.id.clone())
                .or_default()
                .merge(&r.style_belief_stats);
        }
        if self_def.kind == "calib_mcts" {
            calib_arm_id = self_def.id.clone();
            calib_games_total += r.calib_games_total;
            calib_excluded_timeouts += r.calib_excluded_timeouts;
            calib_excluded_engine_errors += r.calib_excluded_engine_errors;
            calib_samples.extend(r.calib_samples.iter().cloned());
        }

        let single_idx = if hidden {
            hw_cfg.single_world_index.min(r.worlds.len().saturating_sub(1) as u32) as usize
        } else {
            0
        };
        let single_w = &r.worlds[single_idx];
        let mut single_json = counters_json(&single_w.counters);
        single_json["world_index"] = json!(single_w.world_index);

        let multi_json = if hidden {
            let mut pooled = MatchupCounters::default();
            let weighted_pairs: Vec<(f64, MatchupCounters)> = r
                .worlds
                .iter()
                .map(|w| (w.weight, w.counters.clone()))
                .collect();
            for w in &r.worlds {
                pooled.add(&w.counters);
            }
            let per_world: Vec<Value> = r
                .worlds
                .iter()
                .map(|w| {
                    let (_, lo, hi) = crate::advisor_eval::wilson_ci(w.counters.wins, w.counters.decided());
                    json!({
                        "world_index": w.world_index,
                        "weight": round6(w.weight),
                        "games": w.counters.games,
                        "wins": w.counters.wins,
                        "losses": w.counters.losses,
                        "timeouts": w.counters.timeouts,
                        "engine_errors": w.counters.engine_errors,
                        "decided": w.counters.decided(),
                        "win_rate": w.counters.win_rate().map(round4),
                        "wilson_lo": lo.map(round4),
                        "wilson_hi": hi.map(round4),
                    })
                })
                .collect();
            let (_, lo, hi) = crate::advisor_eval::wilson_ci(pooled.wins, pooled.decided());
            json!({
                "status": "measured",
                "k": r.worlds.len(),
                "games": pooled.games,
                "wins": pooled.wins,
                "losses": pooled.losses,
                "timeouts": pooled.timeouts,
                "engine_errors": pooled.engine_errors,
                "decided": pooled.decided(),
                "win_rate": pooled.win_rate().map(round4),
                "weighted_expected_win_rate": weighted_expected_rate(&weighted_pairs).map(round4),
                "wilson_lo": lo.map(round4),
                "wilson_hi": hi.map(round4),
                "per_world": per_world,
                "pooling_note": "Wilson CI 按 K 世界 pooled 计数计算（非独立样口径，保守看每 world 明细）",
            })
        } else {
            json!({
                "status": "not_applicable_fixed_team",
                "reason": "该对手为 fixed 队伍（world_policy=fixed），不采样隐藏世界",
            })
        };

        let game_outcomes_json: Vec<Value> = r
            .worlds
            .iter()
            .flat_map(|w| {
                w.game_outcomes.iter().map(|g| {
                    json!({
                        "world_index": g.world_index,
                        "g": g.g,
                        "seed0": g.seed0,
                        "seed1": g.seed1,
                        "rng_seed": g.rng_seed,
                        "self_team": g.self_team,
                        "opp_team": g.opp_team,
                        "winner_idx": g.winner_idx,
                        "end_reason": g.end_reason,
                        "total_turns": g.total_turns,
                        "gamescript_self": g.gamescript_self.as_ref().map(|s| serde_json::to_value(s).unwrap_or(Value::Null)),
                        "gamescript_opp": g.gamescript_opp.as_ref().map(|s| serde_json::to_value(s).unwrap_or(Value::Null)),
                    })
                })
            })
            .collect();
        // ADR-510 Q2 前置：逐回合轨迹（trace_games=0 时为空数组；非空时不进入任何统计）。
        let game_traces_json: Vec<Value> = r
            .worlds
            .iter()
            .flat_map(|w| w.game_traces.iter())
            .map(|t| serde_json::to_value(t).unwrap_or(Value::Null))
            .collect();
        let self_bounded_stats_json = if r.bounded_self_stats.is_empty() {
            Value::Null
        } else {
            bounded_stats_json(&r.bounded_self_stats)
        };
        let opp_bounded_stats_json = if r.bounded_opp_stats.is_empty() {
            Value::Null
        } else {
            bounded_stats_json(&r.bounded_opp_stats)
        };
        matrix.push(json!({
            "self": self_def.id,
            "self_label": self_def.label.clone().unwrap_or_else(|| self_def.id.clone()),
            "self_kind": self_def.kind,
            "self_effective_worlds": self_def_effective_worlds(
                self_def,
                &r.belief_stats,
                Some(&r.style_belief_stats),
            ),
            "self_belief": if r.belief_stats.decisions > 0 {
                r.belief_stats.to_json()
            } else {
                Value::Null
            },
            "self_style_belief": if r.style_belief_stats.decisions > 0 {
                serde_json::to_value(&r.style_belief_stats).unwrap_or(Value::Null)
            } else {
                Value::Null
            },
            "opponent": opp_def.id,
            "opponent_label": opp_def.label.clone().unwrap_or_else(|| opp_def.id.clone()),
            "opponent_kind": opp_def.kind,
            "opponent_category": category,
            "opponent_world_policy": world_policy_of(opp_def),
            "single_world": single_json,
            "multi_world": multi_json,
            "game_outcomes": game_outcomes_json,
            "game_traces": game_traces_json,
            "self_bounded_stats": self_bounded_stats_json,
            "opponent_bounded_stats": opp_bounded_stats_json,
        }));
    }

    // 汇总（human_clone / gamescript_plan 单列，不混入 self_play）
    let self_play_rows: Vec<Value> = matrix
        .iter()
        .filter(|r| {
            let c = r["opponent_category"].as_str().unwrap_or("");
            c != "human_clone" && c != "gamescript_plan"
        })
        .cloned()
        .collect();
    let mut by_self = serde_json::Map::new();
    for sdef in &cfg.pool.self_agents {
        let (sc, _) = aggregate_cell_counters(&self_play_rows, None, Some(&sdef.id), "single");
        let (mc, mc_cells) = aggregate_cell_counters(&self_play_rows, None, Some(&sdef.id), "multi");
        let belief_total = self_belief_totals.get(&sdef.id);
        let style_total = style_belief_totals.get(&sdef.id);
        let effective_worlds = if let Some(st) = style_total {
            round4(st.mean_worlds())
        } else {
            belief_total
                .and_then(|a| a.effective_worlds_mean())
                .map(round4)
                .unwrap_or_else(|| if sdef.kind == "belief_mcts" {
                    sdef.belief_k.unwrap_or(3) as f64
                } else {
                    1.0
                })
        };
        by_self.insert(
            sdef.id.clone(),
            json!({
                "self_effective_worlds": effective_worlds,
                "self_belief": belief_total.map(|a| a.to_json()).unwrap_or(Value::Null),
                "self_style_belief": style_total
                    .map(|s| serde_json::to_value(s).unwrap_or(Value::Null))
                    .unwrap_or(Value::Null),
                "single_world": rate_summary_json(&sc),
                "multi_world": if mc_cells == 0 {
                    json!({"status":"not_applicable"})
                } else {
                    let mut v = rate_summary_json(&mc);
                    v["status"] = json!("measured");
                    v["cells"] = json!(mc_cells);
                    v
                },
            }),
        );
    }
    let mut by_category = serde_json::Map::new();
    let categories: Vec<String> = self_play_rows
        .iter()
        .filter_map(|r| r["opponent_category"].as_str().map(|s| s.to_string()))
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    for cat in categories {
        let (sc, _) = aggregate_cell_counters(&self_play_rows, Some(&cat), None, "single");
        let (mc, mc_cells) = aggregate_cell_counters(&self_play_rows, Some(&cat), None, "multi");
        by_category.insert(
            cat,
            json!({
                "single_world": rate_summary_json(&sc),
                "multi_world": if mc_cells == 0 {
                    json!({"status":"not_applicable"})
                } else {
                    let mut v = rate_summary_json(&mc);
                    v["status"] = json!("measured");
                    v["cells"] = json!(mc_cells);
                    v
                },
            }),
        );
    }
    let (sp_single, sp_single_cells) = aggregate_cell_counters(&self_play_rows, None, None, "single");
    let (sp_multi, sp_multi_cells) = aggregate_cell_counters(&self_play_rows, None, None, "multi");

    let summarize_category = |cat_name: &str| -> Value {
        let rows: Vec<Value> = matrix
            .iter()
            .filter(|r| r["opponent_category"].as_str() == Some(cat_name))
            .cloned()
            .collect();
        let (sc, sc_cells) = aggregate_cell_counters(&rows, None, None, "single");
        let (mc, mc_cells) = aggregate_cell_counters(&rows, None, None, "multi");
        let mut v = json!({
            "single_world": if sc_cells == 0 { json!({"status":"not_applicable"}) } else { rate_summary_json(&sc) },
            "multi_world": if mc_cells == 0 { json!({"status":"not_applicable"}) } else {
                let mut m = rate_summary_json(&mc);
                m["status"] = json!("measured");
                m["cells"] = json!(mc_cells);
                m
            },
            "cells": sc_cells,
        });
        if cat_name == "human_clone" {
            let arms: Vec<Value> = cfg
                .pool
                .opponents
                .iter()
                .filter(|d| opponent_category(d) == "human_clone")
                .map(|d| {
                    let key = d.model.clone().unwrap_or_default();
                    json!({
                        "id": d.id,
                        "label": d.label,
                        "artifact": ctx.human_meta.get(&key).cloned().unwrap_or(Value::Null),
                    })
                })
                .collect();
            v["arms"] = json!(arms);
            v["note"] = json!("单列：不混入 self_play 汇总；频率型行为先验 v1（非神经 BC）");
        }
        if cat_name == "gamescript_plan" {
            let arm_ids: Vec<String> = cfg
                .pool
                .opponents
                .iter()
                .filter(|d| opponent_category(d) == "gamescript_plan")
                .map(|d| d.id.clone())
                .collect();
            v["arm_ids"] = json!(arm_ids);
            v["note"] = json!("单列：既有剧本计划执行器（GamescriptAgent），不与自对弈混统计");
        }
        v
    };

    let mut summary = json!({
        "self_play": {
            "note": "排除 human_clone 与 gamescript_plan（单列）；含 legacy + hidden_variant + strong_search",
            "single_world": rate_summary_json(&sp_single),
            "multi_world": if sp_multi_cells == 0 { json!({"status":"not_applicable"}) } else {
                let mut v = rate_summary_json(&sp_multi);
                v["status"] = json!("measured");
                v["cells"] = json!(sp_multi_cells);
                v
            },
            "single_world_cells": sp_single_cells,
            "by_self": by_self,
            "by_category": by_category,
        },
        "human_clone": summarize_category("human_clone"),
        "gamescript_plan": summarize_category("gamescript_plan"),
    });
    if cfg.pool.self_agents.iter().any(|d| d.kind == "belief_mcts") {
        let arms: serde_json::Map<String, Value> = cfg
            .pool
            .self_agents
            .iter()
            .filter(|d| d.kind == "belief_mcts")
            .map(|d| {
                (
                    d.id.clone(),
                    json!({
                        "k": d.belief_k.unwrap_or(3),
                        "iterations": d.iterations.unwrap_or(100),
                        "visibility_policy": d.belief_visibility.clone().unwrap_or_else(|| "protocol_roster_v1".into()),
                        "stats": self_belief_totals.get(&d.id).map(|a| a.to_json()).unwrap_or(Value::Null),
                    }),
                )
            })
            .collect();
        summary["belief_search"] = json!({
            "arms": arms,
            "note": "ADR-487 Batch B 信念多世界搜索可观测统计（effective_worlds/回退/降级计数/假设分布）",
        });
    }
    if cfg
        .pool
        .self_agents
        .iter()
        .any(|d| ai_bench::parse_style_kind(&d.kind).is_some())
    {
        let arms: serde_json::Map<String, Value> = cfg
            .pool
            .self_agents
            .iter()
            .filter(|d| ai_bench::parse_style_kind(&d.kind).is_some())
            .map(|d| {
                (
                    d.id.clone(),
                    json!({
                        "k": d.belief_k.unwrap_or(3),
                        "iterations": d.iterations.unwrap_or(30),
                        "visibility_policy": d.belief_visibility.clone().unwrap_or_else(|| "protocol_roster_v1".into()),
                        "stats": style_belief_totals.get(&d.id)
                            .map(|s| serde_json::to_value(s).unwrap_or(Value::Null))
                            .unwrap_or(Value::Null),
                    }),
                )
            })
            .collect();
        summary["style_belief"] = json!({
            "arms": arms,
            "note": "ADR-505 observed/belief 风格机体可观测统计（worlds/回退/调降）",
        });
    }

    // 镜像 sanity（fixed legacy mirror，仅 single_world）
    let sanity = build_sanity(&cfg.pool, &matrix);

    let teams_report: Vec<Value> = built_teams
        .iter()
        .map(|t| {
            json!({
                "id": t.id,
                "label": t.label,
                "source": t.source,
                "note": t.note,
                "degradations": t.degradations,
                "pets": t.pets.iter().map(|p| json!({
                    "name": p.name,
                    "form_uid": p.form_uid,
                    "trait": p.trait_name,
                    "skills": p.skills.iter().map(|s| s.name.clone()).collect::<Vec<_>>(),
                })).collect::<Vec<_>>(),
            })
        })
        .collect();

    let worlds_k = if any_hidden { hw_cfg.k } else { 0 };
    let manifest_common = json!({
        "seed": cfg.seed,
        "engine_rev": manifest::git_rev(),
        "engine_source_hash": manifest::engine_source_hash(),
        "db_hash": db_hash,
        "rule_hash": rule_hash,
        "config_fnv1a64": format!("{:016x}", manifest::fnv1a64(&cfg.pool_bytes)),
        "config_path": ai_bench::display_path(&cfg.pool_path),
        "db_path": ai_bench::display_path(&cfg.db_path),
        "generator_code_rev": manifest::git_rev(),
    });
    let belief_arms_config: Vec<Value> = cfg
        .pool
        .self_agents
        .iter()
        .filter(|d| d.kind == "belief_mcts")
        .map(|d| {
            json!({
                "id": d.id,
                "k": d.belief_k.unwrap_or(3),
                "iterations": d.iterations.unwrap_or(100),
                "visibility_policy": d.belief_visibility.clone().unwrap_or_else(|| "protocol_roster_v1".into()),
                "rollout_policy": d.rollout_policy.clone().unwrap_or_else(|| "heuristic".into()),
                "frontier_heuristics": d.frontier_heuristics.unwrap_or(false),
            })
        })
        .collect();
    let manifest = json!({
        "seed": cfg.seed,
        "games_per_matchup": cfg.games_per_matchup,
        "trace_games": cfg.trace_games,
        "worlds_k": worlds_k,
        "single_world_index": hw_cfg.single_world_index,
        "engine_rev": manifest_common["engine_rev"],
        "engine_source_hash": manifest_common["engine_source_hash"],
        "db_hash": manifest_common["db_hash"],
        "rule_hash": manifest_common["rule_hash"],
        "db_path": manifest_common["db_path"],
        "config_path": manifest_common["config_path"],
        "config_fnv1a64": manifest_common["config_fnv1a64"],
        "pool_version": cfg.pool.version,
        "pool_name": cfg.pool.name,
        "total_games": total_games,
        "threads_config": cfg.threads,
        "rollout_turns": cfg.pool.rollout_turns.unwrap_or(20),
        "world_sampling": hw_cfg,
        "hidden_matchup_self_baseline": "pvp_standard_neutral_zero_iv",
        "belief_search": {
            "schema": "belief_world/v1",
            "arms": belief_arms_config,
            "prior": belief_prior_meta,
        },
    });

    let mut degradations: Vec<String> = Vec::new();
    if cfg
        .pool
        .self_agents
        .iter()
        .any(|d| d.kind != "belief_mcts" && ai_bench::parse_style_kind(&d.kind).is_none())
    {
        degradations.push(
            "omniscient_self_arms: 非 belief_mcts / style_* 受测方仍以引擎全知状态运行（formal_v1 既有口径）；belief_mcts 与 style_* 臂按观测可见性 + 信念世界采样运行（ADR-487 Batch B / ADR-505）".into(),
        );
    }
    if cfg.pool.self_agents.iter().any(|d| d.kind == "belief_mcts") {
        degradations.push("belief_mcts_observed_input: belief_mcts 受测方只消费观测可见性（协议名单物种 + 在场形态/生命 + 施放史有序技能槽 + 对手动作类型），不读取隐藏真值（ADR-140/179 observed 红线）".into());
        degradations.push("belief_bench_hp_assumed_full: 物化信念世界时后备槽未观测生命按满血×特性初始生命百分比重置、能量按特性初始能量重置（不读取真值；显式近似）".into());
        degradations.push("belief_trait_from_domain: 未揭示特性取形态域候选取值（DB pet_forms.trait_name；未揭示前只作候选分布，不标已确认）".into());
        degradations.push("belief_world_stats_pvp_standard: 信念世界面板按合法离散域（31 性格 × 合法原始个体档位 ≤3 维非零 × PVP 标准培养 60/5/成长 50）采样点值 + 引擎公式 calculate_pet_stats_at 计算（L1-018）".into());
        degradations.push("belief_skill_slots_ordered: 已揭示技能保留技能面号位下标（号位敏感技能依赖槽位语义，CORR-BATTLE-093）；未揭示槽按使用率组建/边际先验或学习面均匀按位填充".into());
        degradations.push("belief_random_skill_channel_not_modeled: 借用/复写/取念等随机变形技由引擎每回合动态结算，不由信念采样写入携带槽（不冻结、不建模进信念候选）".into());
        degradations.push("belief_form_unrevealed_default_primary: 未出场槽形态未揭示，取物种主形态域（DB 非首领主形态优先）；在场形态公开观测".into());
        degradations.push("belief_world_rebuilt_per_decision: 每个决策点重建 belief_snapshot 并重采样 K 个世界（不整局冻结技能/特性面），已揭示项逐步 pin 真（CORR-BATTLE-093 / ADR-487 §5.2）".into());
        degradations.push("belief_materialize_sanitized: 物化对手世界时清空未建模的真值通道（team_spec.resonance_magic→None；物种/形态改变的槽清空进化/血脉/首领扩展字段；后备槽以全新运行时状态重建；在场槽清空技能变形/覆写/冷却）".into());
        degradations.push("belief_trait_from_domain_vs_bench: 隐藏池对手队伍未显式配置特性（真值 trait=None）；信念世界按形态域候选为未揭示特性取值（真实游戏口径）——输入前提差异只影响绝对胜率，K=1/K=3 同口径".into());
        if belief_prior_meta.is_none() {
            degradations.push("belief_usage_prior_not_injected: belief_mcts 臂未注入 prior_bundle 使用率/阵容先验 → 未揭示技能均匀学习面 / 未揭示物种域均匀（逐臂 self_belief.degradation_counts 计数；显式降级不冒充）".into());
        }
    }
    if cfg
        .pool
        .self_agents
        .iter()
        .any(|d| ai_bench::parse_style_kind(&d.kind).is_some())
    {
        degradations.push("style_observed_input: style_* 受测方挂 StyleBeliefConfig（观测可见性 + K 世界信念采样 + 风格画像分项）；不读取对手隐藏真值（ADR-505/487）".into());
        if belief_prior_meta.is_none() {
            degradations.push("style_usage_prior_not_injected: style_* 臂未注入 prior_bundle → 未揭示技能/物种走显式均匀降级（style_belief.arms[*].stats.fallback_reasons 计数）".into());
        }
    }
    degradations.extend([
        "usage_prior_not_injected: 隐藏世界先验为 legal_uniform_v1（各维均匀），使用率/元数据先验未注入，显式降级不冒充".to_string(),
        "hidden_panel_cultivation_pvp_standard: 隐藏变体面板固定 PVP 标准培养（60 级 / 5 星 / 成长 50）+ 合法性格/IV/技能/首发；旧 7 对手保持 base-stat 口径回归连续".to_string(),
        "hidden_matchup_self_pvp_baseline: 隐藏变体对位中自测方队伍也按 PVP 标准/中性性格/零个体面板物化（不改技能与首发），避免自测方 base-stat vs 隐藏对手 PVP 的尺度错配；旧 7 对手对位仍为 base-stat 口径".to_string(),
        "skill_sampling_learnable_uniform: 隐藏变体技能从学习面均匀不放回抽 4 个（空学习面回退原携带技；若 4 技能全无伤害则从学习面有伤害技能替换一个并登记 fallback；防退化世界）".to_string(),
        "skill_sampling_domain_all_learnable: 技能采样面 = db.skills_all_for_form 全学习面（含 learn_method=bloodline/blood 等；与既有随机技能选择面同口径），未按 PVP 可装备面额外过滤".to_string(),
        "human_clone_arm_v1_frequency: 人类克隆臂为频率型行为先验（物种级，非神经 BC），单列统计不混入自对弈汇总；语料按 game_uid 分组切分，离线指标见 artifact".to_string(),
        "gamescript_plan_single_listed: 剧本计划执行器单列不与自对弈混统计；adapter 集群空间按剧本侧 0/1 分派".to_string(),
        "multi_world_ci_pooled: 多 world 的 Wilson CI 按 K 世界 pooled 计数计算（世界间非独立，逐 world 明细并列）".to_string(),
        "weighted_expected_rate_decided_only: weighted_expected_win_rate 仅对 decided>0 的世界按先验权重加权并重归一（decided=0 的超时/异常世界不参与，避免 0/0 冒充 0%）；pooled win_rate 分母仍为已决局 decided".to_string(),
        "mirror_fixed_only: mirror 对手仅跑 single_world（镜像需同队同配，不采样隐藏世界）".to_string(),
    ]);
    if !any_hidden {
        degradations.push("no_hidden_opponents: 配置中没有 world_policy=hidden 对手，多 world 列均为 not_applicable".into());
    }
    let notes: Vec<String> = vec![
        "单 world 胜率 = wins / decided（排除 max_turns 与 engine_error 局）；多 world pooled 胜率 = Σ wins / Σ decided（K 世界），weighted_expected_win_rate 按先验权重合成".into(),
        "世界 seed = game_seed(game_seed(seed, opp_key(opp_index)), world_index)；同 seed 与线程/完成顺序无关，所有 self 臂共享同一对手世界集合".into(),
        "世界创建顺序：同一对手的 K 个世界由 opponent_index + world_index 固定；single_world 取 single_world_index 指定世界".into(),
        "hidden 变体面板六维由 damage_core::calculate_pet_stats_at(base_stats, effective_ivs, nature, Cultivation::pvp(), Normal) 单点计算；IV 遵守原始合法域 {0,7,8,9,10} 且单只最多 3 维非零".into(),
        "本报告为 L2 对抗强度基线；L3 校准见 calibration_seed*.json/md；L1 冻结集见 advisor_eval_seed*.json/md；ADR-487 Batch B 将以本报告单/多 world 对照验收".into(),
        "exploitability / Nash 缺口显式 not_integrated，不冒充已有（沿用 ai_bench 降级口径）".into(),
    ];

    let pool_report = json!({
        "schema": SCHEMA_POOL,
        "generator_version": GENERATOR_VERSION,
        "manifest": manifest,
        "pool": {
            "self": cfg.pool.self_agents,
            "opponents": cfg.pool.opponents,
        },
        "teams": teams_report,
        "worlds": world_json,
        "matrix": matrix,
        "summary": summary,
        "belief_search": summary.get("belief_search").cloned().unwrap_or(Value::Null),
        "style_belief": summary.get("style_belief").cloned().unwrap_or(Value::Null),
        "sanity": sanity,
        "exploitability_nash": {
            "status": "not_integrated",
            "reason": "纳什混合/混合策略消费尚未接入；本批按 ADR-486 L2 显式占位，不冒充已有",
        },
        "degradations": degradations,
        "notes": notes,
    });
    let pool_markdown = render_pool_markdown(&pool_report);

    let mut calib_report = aggregate_calibration_full(
        &mut calib_samples,
        calib_games_total,
        calib_excluded_timeouts,
        calib_excluded_engine_errors,
        &manifest_common,
        if calib_arm_id.is_empty() {
            "calib_mcts(未配置)"
        } else {
            &calib_arm_id
        },
    );
    if calib_arm_id.is_empty() {
        calib_report["degradations"]
            .as_array_mut()
            .map(|a| a.push(json!("no_calib_arm: 配置中没有 calib_mcts 自测臂，校准样本为空")));
    }
    let calib_markdown = render_calibration_markdown(&calib_report);

    Ok(HiddenPoolRun {
        pool_report,
        pool_markdown,
        calibration_report: calib_report,
        calibration_markdown: calib_markdown,
        total_games,
    })
}

fn world_json_entry(w: &SampledWorld, normalized_weight: f64) -> Value {
    json!({
        "world_index": w.world_index,
        "seed": w.seed,
        "weight": round6(normalized_weight),
        "prior_weight": w.weight,
        "hash": w.hash,
        "lead": w.lead,
        "pets": w.pets,
        "fallbacks": w.fallbacks,
    })
}

fn build_sanity(cfg: &PoolConfig, matrix: &[Value]) -> Value {
    let Some(mirror) = cfg.opponents.iter().find(|d| d.kind == "mirror") else {
        return json!({
            "status": "not_configured",
            "reason": "对手池未配置 mirror 条目",
            "band": [MIRROR_BAND.0, MIRROR_BAND.1],
        });
    };
    let rows: Vec<&Value> = matrix
        .iter()
        .filter(|r| r["opponent"] == mirror.id.as_str())
        .collect();
    let mut games = 0usize;
    let mut wins = 0usize;
    let mut decided = 0usize;
    let mut timeouts = 0usize;
    for r in &rows {
        let s = &r["single_world"];
        games += s["games"].as_u64().unwrap_or(0) as usize;
        wins += s["wins"].as_u64().unwrap_or(0) as usize;
        decided += s["decided"].as_u64().unwrap_or(0) as usize;
        timeouts += s["timeouts"].as_u64().unwrap_or(0) as usize;
    }
    let rate = if decided == 0 {
        None
    } else {
        Some(wins as f64 / decided as f64)
    };
    let in_band = rate
        .map(|r| r >= MIRROR_BAND.0 && r <= MIRROR_BAND.1)
        .unwrap_or(false);
    json!({
        "status": "ok",
        "opponent": mirror.id,
        "of": mirror.of,
        "games": games,
        "wins": wins,
        "decided": decided,
        "timeouts": timeouts,
        "win_rate": rate.map(round4),
        "band": [MIRROR_BAND.0, MIRROR_BAND.1],
        "in_band": in_band,
        "note": if in_band {
            "镜像胜率在宽容带内。".to_string()
        } else {
            format!(
                "镜像胜率 {:.1}% 不在 {:.0}%~{:.0}% 宽容带内（games {} decided {}）：小样本波动或先后手偏差；按验收口径标注，不隐藏。",
                rate.unwrap_or(0.0) * 100.0,
                MIRROR_BAND.0 * 100.0,
                MIRROR_BAND.1 * 100.0,
                games,
                decided
            )
        },
    })
}

// ─────────────────────────── 落盘 / 自检 ───────────────────────────

pub fn write_outputs(out_dir: &Path, seed: u32, run: &HiddenPoolRun) -> Result<(PathBuf, PathBuf, PathBuf, PathBuf)> {
    write_outputs_tagged(out_dir, seed, None, run)
}

/// [write_outputs] 变体：带 `tag` 时文件名插入标签（如 `hidden_info_pool_belief_seed20261215.*`），
/// 避免覆盖既有 ADR-486 基线报告产物。
pub fn write_outputs_tagged(
    out_dir: &Path,
    seed: u32,
    tag: Option<&str>,
    run: &HiddenPoolRun,
) -> Result<(PathBuf, PathBuf, PathBuf, PathBuf)> {
    std::fs::create_dir_all(out_dir)
        .with_context(|| format!("创建输出目录失败: {}", out_dir.display()))?;
    let infix = match tag {
        Some(t) if !t.is_empty() => format!("_{t}"),
        _ => String::new(),
    };
    let pool_json = out_dir.join(format!("hidden_info_pool{infix}_seed{seed}.json"));
    let pool_md = out_dir.join(format!("hidden_info_pool{infix}_seed{seed}.md"));
    let cal_json = out_dir.join(format!("calibration{infix}_seed{seed}.json"));
    let cal_md = out_dir.join(format!("calibration{infix}_seed{seed}.md"));
    std::fs::write(&pool_json, serde_json::to_string_pretty(&run.pool_report)? + "\n")?;
    std::fs::write(&pool_md, &run.pool_markdown)?;
    std::fs::write(&cal_json, serde_json::to_string_pretty(&run.calibration_report)? + "\n")?;
    std::fs::write(&cal_md, &run.calibration_markdown)?;
    Ok((pool_json, pool_md, cal_json, cal_md))
}

/// 同参数双跑逐字节一致（去时间戳 JSON + Markdown；报告本身不含时间字段）。
pub fn self_test(cfg: &HiddenPoolConfig) -> Result<usize> {
    let a = run_hidden_pool(cfg)?;
    let b = run_hidden_pool(cfg)?;
    for (label, x, y) in [
        (
            "pool_json",
            canonical_json(&a.pool_report),
            canonical_json(&b.pool_report),
        ),
        ("pool_markdown", a.pool_markdown.clone(), b.pool_markdown.clone()),
        (
            "calibration_json",
            canonical_json(&a.calibration_report),
            canonical_json(&b.calibration_report),
        ),
        (
            "calibration_markdown",
            a.calibration_markdown.clone(),
            b.calibration_markdown.clone(),
        ),
    ] {
        if x != y {
            let pos = x
                .bytes()
                .zip(y.bytes())
                .position(|(p, q)| p != q)
                .unwrap_or(x.len().min(y.len()));
            bail!("selftest 失败（{label}）：同参数双跑不一致（首个差异字节 {pos}）");
        }
    }
    Ok(a.total_games)
}

fn canonical_json(v: &Value) -> String {
    let mut v = v.clone();
    ai_bench::strip_timestamps(&mut v);
    serde_json::to_string(&v).expect("JSON Value 可序列化")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai_bench::{AgentDef, PetDef, TeamDef};

    fn test_pool(hidden: bool) -> PoolConfig {
        let pets = vec![PetDef {
            name: "草苗".into(),
            form_uid: None,
            form_name: None,
            trait_name: None,
            skills: vec!["撞击".into()],
            leader_forms: vec![],
            leader_trait_name: None,
            nature_name: None,
            ivs: None,
        }];
        let team = TeamDef {
            id: "t".into(),
            label: Some("测试队".into()),
            source: Some("hand".into()),
            note: None,
            resonance_magic: None,
            script_skeleton: None,
            pets,
        };
        let mk = |id: &str, kind: &str, extra: Option<(&str, &str)>| AgentDef {
            id: id.into(),
            kind: kind.into(),
            label: None,
            tier: None,
            epsilon: None,
            iterations: if kind == "calib_mcts" || kind == "mcts" { Some(1) } else { None },
            of: None,
            team: extra.map(|(t, _)| t.to_string()),
            template: None,
            variant: None,
            script_turns: None,
            batch_len: None,
            rollout_turns: Some(2),
            world_policy: extra.map(|(_, p)| p.to_string()),
            category: None,
            model: None,
            skeleton: None,
            rollout_policy: if kind == "mcts" || kind == "calib_mcts" {
                Some("heuristic".into())
            } else {
                None
            },
            frontier_heuristics: None,
            belief_k: None,
            belief_visibility: None,
            nash_rollouts_per_cell: None,
            bounded_budget: None,
            bounded_kappa: None,
            bounded_min_samples: None,
            bounded_margin: None,
            bounded_state_conditional: None,
        };
        let mut opponents = vec![
            mk("rule_based", "rule_based", None),
            mk("habitual", "habitual", None),
            mk("mirror", "mirror", None),
        ];
        // 保证对手池 ≥6（mirror 补 of）
        opponents[2].of = Some("self".into());
        opponents.push(mk("archetype_snow", "archetype", Some(("t", "fixed"))));
        opponents.push(mk("strong_mcts", "mcts", None));
        if hidden {
            opponents.push(mk("hidden_rule", "rule_based", Some(("t", "hidden"))));
        } else {
            opponents.push(mk("rule_based2", "rule_based", None));
        }
        let self_agents = vec![mk("self_cal", "calib_mcts", None)];
        PoolConfig {
            version: if hidden { 2 } else { 2 },
            name: Some("hidden-pool-test".into()),
            db: None,
            notes: vec![],
            corpus: None,
            teams: vec![team],
            self_agents,
            opponents,
            bench_teams: vec!["t".into()],
            rollout_turns: Some(2),
            hidden_world: if hidden {
                Some(HiddenWorldConfig {
                    k: 2,
                    single_world_index: 0,
                    prior: "legal_uniform_v1".into(),
                    dimensions: vec!["nature".into(), "iv".into(), "lead".into()],
                    cultivation: "pvp_standard".into(),
                    skills_mode: "learnable_uniform_v1".into(),
                })
            } else {
                None
            },
        }
    }

    fn write_db() -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("seed.sqlite");
        crate::db::test_support::write_test_db(&path);
        (dir, path)
    }

    #[test]
    fn hidden_pool_reproducible_and_structure() {
        let (_dir, db_path) = write_db();
        let pool = test_pool(true);
        let bytes = serde_json::to_vec(&pool).unwrap();
        let cfg = HiddenPoolConfig {
            pool,
            pool_bytes: bytes,
            pool_path: PathBuf::from("pool_v2.json"),
            db_path: db_path.clone(),
            games_per_matchup: 1,
            seed: 11,
            threads: 1,
            seed_data_dir: PathBuf::from("assets/seed_data"),
            human_clone_prior: None,
            belief_prior: None,
            trace_games: 0,
        };
        let a = run_hidden_pool(&cfg).unwrap();
        let b = run_hidden_pool(&cfg).unwrap();
        assert_eq!(
            canonical_json(&a.pool_report),
            canonical_json(&b.pool_report),
            "同 seed 双跑池报告必须逐字节一致"
        );
        assert_eq!(a.pool_markdown, b.pool_markdown);
        assert_eq!(
            canonical_json(&a.calibration_report),
            canonical_json(&b.calibration_report),
            "同 seed 双跑校准报告必须逐字节一致"
        );
        let rep = &a.pool_report;
        assert_eq!(rep["schema"], json!(SCHEMA_POOL));
        let matrix = rep["matrix"].as_array().unwrap();
        assert!(!matrix.is_empty());
        let hidden_row = matrix
            .iter()
            .find(|r| r["opponent"] == "hidden_rule")
            .unwrap();
        assert_eq!(hidden_row["opponent_world_policy"], "hidden");
        assert_eq!(hidden_row["multi_world"]["status"], "measured");
        assert_eq!(hidden_row["multi_world"]["k"], 2);
        if hidden_row["multi_world"]["decided"].as_u64().unwrap() > 0 {
            assert!(hidden_row["multi_world"]["wilson_lo"].is_number());
        }
        assert_eq!(
            hidden_row["multi_world"]["decided"].as_u64().unwrap(),
            hidden_row["multi_world"]["wins"].as_u64().unwrap()
                + hidden_row["multi_world"]["losses"].as_u64().unwrap()
        );
        let fixed_row = matrix
            .iter()
            .find(|r| r["opponent"] == "rule_based")
            .unwrap();
        assert_eq!(
            fixed_row["multi_world"]["status"],
            "not_applicable_fixed_team"
        );
        assert_eq!(rep["exploitability_nash"]["status"], "not_integrated");
        assert!(rep["worlds"]["hidden_rule"].as_array().unwrap().len() == 2);
        // 单/多 world 口径：single 只含 single_world_index 世界（1 局）；multi 含 K×局数
        assert_eq!(hidden_row["single_world"]["games"], 1);
        assert_eq!(hidden_row["multi_world"]["games"], 2);
        // ADR-505 §18.17：逐局结果（配对分析用；按 world/g 记录，含种子与队伍）
        let hidden_games = hidden_row["game_outcomes"].as_array().unwrap();
        assert_eq!(hidden_games.len(), 2, "hidden 行 K=2 × 1 局应输出 2 条 game_outcomes");
        assert_eq!(
            hidden_games
                .iter()
                .map(|g| g["world_index"].as_u64().unwrap())
                .collect::<Vec<_>>(),
            vec![0, 1]
        );
        for g in hidden_games {
            for key in [
                "g",
                "seed0",
                "seed1",
                "rng_seed",
                "self_team",
                "opp_team",
                "winner_idx",
                "end_reason",
                "total_turns",
            ] {
                assert!(!g[key].is_null(), "game_outcomes 缺字段 {key}");
            }
            assert_eq!(g["self_team"], json!("t"));
            assert_eq!(g["opp_team"], json!("t"));
        }
        let fixed_games = fixed_row["game_outcomes"].as_array().unwrap();
        assert_eq!(fixed_games.len(), 1, "fixed 行 1 局应输出 1 条 game_outcomes");
        assert_eq!(fixed_games[0]["world_index"], 0);
        // 校准：样本量不足时应显式不报（此单测仅 1 局且决策少）
        assert!(matches!(
            a.calibration_report["raw"]["status"].as_str(),
            Some("insufficient_samples") | Some("reported")
        ));
        if a.calibration_report["raw"]["status"] == "insufficient_samples" {
            assert!(a.calibration_report["raw"]["ece"].is_null());
            assert_eq!(a.calibration_report["raw"]["bins"], json!([]));
        }
    }

    #[test]
    fn calibration_reported_path_and_group_split() {
        let mut samples: Vec<CalibSample> = Vec::new();
        for i in 0..200usize {
            let pred = if i % 2 == 0 { 0.2 } else { 0.8 };
            let outcome = if i % 3 == 0 { 1.0 } else { 0.0 };
            samples.push(CalibSample {
                group: format!("g{i:03}"),
                decision_index: 0,
                predicted: pred,
                outcome,
            });
        }
        let manifest_common = json!({"seed": 1, "engine_rev": "test"});
        let rep = aggregate_calibration_full(&mut samples, 200, 0, 0, &manifest_common, "self_cal");
        assert_eq!(rep["schema"], json!(SCHEMA_CALIBRATION));
        assert_eq!(rep["raw"]["status"], "reported", "样本充足时应实际报 ECE/Brier");
        assert_eq!(rep["calibrated"]["status"], "reported");
        assert!(rep["raw"]["ece"].is_number());
        assert!(rep["raw"]["brier"].is_number());
        assert!(rep["calibrated"]["ece"].is_number());
        assert_eq!(rep["raw"]["bins"].as_array().unwrap().len(), CALIBRATION_BINS);
        assert_eq!(rep["calibrated"]["mapping"].as_array().unwrap().len(), CALIBRATION_BINS);
        let d = &rep["dataset"];
        assert_eq!(
            d["train_decisions"].as_u64().unwrap() + d["test_decisions"].as_u64().unwrap(),
            200
        );
        assert!(d["train_groups"].as_u64().unwrap() >= 2);
        assert!(d["test_groups"].as_u64().unwrap() >= 2);
        assert_eq!(d["calib_games_total"], 200);
        // 确定性：同输入重跑一致
        let mut again: Vec<CalibSample> = (0..200usize)
            .map(|i| CalibSample {
                group: format!("g{i:03}"),
                decision_index: 0,
                predicted: if i % 2 == 0 { 0.2 } else { 0.8 },
                outcome: if i % 3 == 0 { 1.0 } else { 0.0 },
            })
            .collect();
        let rep2 = aggregate_calibration_full(&mut again, 200, 0, 0, &manifest_common, "self_cal");
        assert_eq!(canonical_json(&rep), canonical_json(&rep2));
    }

    #[test]
    fn calibration_metrics_basic() {
        let test = vec![(0.1, 0.0), (0.9, 1.0), (0.5, 0.0), (0.5, 1.0)];
        let (ece, brier, bins) = metrics_for(&test);
        assert!(ece.unwrap() >= 0.0 && ece.unwrap() <= 1.0);
        assert!(brier.unwrap() >= 0.0 && brier.unwrap() <= 1.0);
        assert_eq!(bins.len(), CALIBRATION_BINS);
        let total_n: u64 = bins.iter().map(|b| b["n"].as_u64().unwrap()).sum();
        assert_eq!(total_n, 4);
        assert!(metrics_for(&[]).0.is_none());
    }

    #[test]
    fn belief_mcts_arm_runs_and_observability_is_reported() {
        let (_dir, db_path) = write_db();
        let mut pool = test_pool(true);
        // 两个受测臂：belief K=1（单世界信念）与 K=2（多世界加权）
        let orig_cal = pool.self_agents[0].clone();
        let mut k1 = pool.self_agents[0].clone();
        k1.id = "self_belief_k1".into();
        k1.kind = "belief_mcts".into();
        k1.iterations = Some(2);
        k1.belief_k = Some(1);
        k1.belief_visibility = Some("protocol_roster_v1".into());
        k1.rollout_policy = Some("heuristic".into());
        k1.frontier_heuristics = Some(false);
        let mut k2 = k1.clone();
        k2.id = "self_belief_k2".into();
        k2.belief_k = Some(2);
        pool.self_agents = vec![k1, k2, orig_cal];
        let bytes = serde_json::to_vec(&pool).unwrap();
        let cfg = HiddenPoolConfig {
            pool,
            pool_bytes: bytes,
            pool_path: PathBuf::from("pool_v2_belief_test.json"),
            db_path: db_path.clone(),
            games_per_matchup: 1,
            seed: 17,
            threads: 1,
            seed_data_dir: PathBuf::from("assets/seed_data"),
            human_clone_prior: None,
            belief_prior: None,
            trace_games: 0,
        };
        let a = run_hidden_pool(&cfg).unwrap();
        let b = run_hidden_pool(&cfg).unwrap();
        assert_eq!(
            canonical_json(&a.pool_report),
            canonical_json(&b.pool_report),
            "含 belief_mcts 臂的同 seed 双跑必须逐字节一致"
        );
        let rep = &a.pool_report;
        let k1_row = rep["matrix"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["self"] == "self_belief_k1" && r["opponent"] == "rule_based")
            .unwrap();
        let k2_row = rep["matrix"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["self"] == "self_belief_k2" && r["opponent"] == "rule_based")
            .unwrap();
        assert_eq!(k1_row["self_effective_worlds"], 1.0);
        assert_eq!(k2_row["self_effective_worlds"], 2.0, "等权双世界 effective_worlds=2");
        assert_eq!(k1_row["self_belief"]["belief_sources"]["belief_world/v1"].as_u64().unwrap() > 0, true);
        assert!(k2_row["self_belief"]["degradation_counts"]["skills:prior_missing_uniform_learnable"]
            .as_u64()
            .unwrap_or(0)
            > 0);
        assert_eq!(k2_row["self_belief"]["k_values"]["2"].as_u64().unwrap() > 0, true);
        assert_eq!(rep["belief_search"]["arms"]["self_belief_k2"]["k"], 2);
        assert_eq!(rep["summary"]["belief_search"]["arms"]["self_belief_k1"]["k"], 1);
        // 既有非 belief 臂行仍无 self_belief 统计
        let cal_row = rep["matrix"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["self"] == "self_cal" && r["opponent"] == "rule_based")
            .unwrap();
        assert!(cal_row["self_belief"].is_null());
        assert_eq!(cal_row["self_effective_worlds"], 1.0);
    }

    #[test]
    fn style_arm_runs_with_belief_stats_and_reproducible() {
        let (_dir, db_path) = write_db();
        let mut pool = test_pool(true);
        let mut style = pool.self_agents[0].clone();
        style.id = "self_style_balanced".into();
        style.kind = "style_balanced".into();
        style.iterations = Some(2);
        style.belief_k = Some(2);
        style.belief_visibility = Some("protocol_roster_v1".into());
        style.rollout_policy = Some("heuristic".into());
        style.frontier_heuristics = Some(false);
        pool.self_agents = vec![style];
        let bytes = serde_json::to_vec(&pool).unwrap();
        let cfg = HiddenPoolConfig {
            pool,
            pool_bytes: bytes,
            pool_path: PathBuf::from("pool_v2_style_test.json"),
            db_path: db_path.clone(),
            games_per_matchup: 1,
            seed: 23,
            threads: 1,
            seed_data_dir: PathBuf::from("assets/seed_data"),
            human_clone_prior: None,
            belief_prior: None,
            trace_games: 0,
        };
        let a = run_hidden_pool(&cfg).unwrap();
        let b = run_hidden_pool(&cfg).unwrap();
        assert_eq!(
            canonical_json(&a.pool_report),
            canonical_json(&b.pool_report),
            "含 style_* 臂的同 seed 双跑必须逐字节一致"
        );
        let rep = &a.pool_report;
        let row = rep["matrix"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["self"] == "self_style_balanced" && r["opponent"] == "rule_based")
            .unwrap();
        assert_eq!(row["self_kind"], "style_balanced");
        assert!(row["self_belief"].is_null());
        let stats = &row["self_style_belief"];
        assert!(stats["decisions"].as_u64().unwrap() > 0, "style 统计应非空: {stats}");
        assert_eq!(stats["fallbacks"].as_u64().unwrap(), 0);
        assert_eq!(stats["multi_world_decisions"].as_u64().unwrap(), stats["decisions"].as_u64().unwrap());
        assert!(stats["worlds_total"].as_u64().unwrap() == stats["decisions"].as_u64().unwrap() * 2);
        assert_eq!(row["self_effective_worlds"], 2.0);
        assert_eq!(rep["style_belief"]["arms"]["self_style_balanced"]["k"], 2);
        // hidden 对手（world_policy=hidden）对位也应可跑且带风格统计
        let hidden_row = rep["matrix"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["self"] == "self_style_balanced" && r["opponent"] == "hidden_rule")
            .unwrap();
        assert_eq!(hidden_row["multi_world"]["status"], "measured");
        assert!(hidden_row["self_style_belief"]["decisions"].as_u64().unwrap() > 0);
    }

    #[test]
    fn gamescript_stats_helper_is_none_for_non_gamescript() {
        let agent = SelfPlayAgent::rule(default_type_resolver);
        assert!(collect_gamescript_stats(&agent).is_none());
    }

    /// ADR-510 Q2 前置：`trace_games` 零行为改动——同 config 下开关 trace 前后
    /// 池统计逐字节一致；trace 行结构合法且与 game_outcomes 对得上。
    #[test]
    fn trace_games_records_turns_without_behavior_change() {
        let (_dir, db_path) = write_db();
        let pool = test_pool(true);
        let bytes = serde_json::to_vec(&pool).unwrap();
        let mk_cfg = |trace_games: u32| HiddenPoolConfig {
            pool: pool.clone(),
            pool_bytes: bytes.clone(),
            pool_path: PathBuf::from("pool_v2_trace_test.json"),
            db_path: db_path.clone(),
            games_per_matchup: 1,
            seed: 29,
            threads: 1,
            seed_data_dir: PathBuf::from("assets/seed_data"),
            human_clone_prior: None,
            belief_prior: None,
            trace_games,
        };
        let plain = run_hidden_pool(&mk_cfg(0)).unwrap();
        let traced = run_hidden_pool(&mk_cfg(1)).unwrap();
        // 零行为改动：去 trace 相关字段后池报告逐字节一致
        let strip = |run: &HiddenPoolRun| -> Value {
            let mut v = serde_json::to_value(&run.pool_report).unwrap();
            for row in v["matrix"].as_array_mut().unwrap() {
                row.as_object_mut().unwrap().remove("game_traces");
            }
            v.as_object_mut()
                .unwrap()
                .get_mut("manifest")
                .unwrap()
                .as_object_mut()
                .unwrap()
                .remove("trace_games");
            v
        };
        assert_eq!(strip(&plain), strip(&traced), "trace 开关不得改变任何既有统计");
        // 每行都有 game_traces；hidden 对手（K=2 世界）trace = 2 局
        let m_traced = traced.pool_report;
        let m_plain = plain.pool_report;
        for row in m_plain["matrix"].as_array().unwrap() {
            // 关闭时为空数组
            assert_eq!(row["game_traces"].as_array().unwrap().len(), 0);
        }
        let hidden_row_traced = m_traced["matrix"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["opponent"] == "hidden_rule")
            .unwrap();
        let traces = hidden_row_traced["game_traces"].as_array().unwrap();
        assert_eq!(traces.len(), 2, "hidden 行 K=2 × 1 局应各留一条轨迹");
        for t in traces {
            let turns = t["turns"].as_array().unwrap();
            assert!(!turns.is_empty(), "轨迹必须有回合记录");
            // `total_turns` 为终局回合计数（state.turn）：max_turns 局最后一回合在
            // pre_action 判超时结束、不执行动作对，故动作对数允许少 1。
            let n = turns.len() as u64;
            let total = t["total_turns"].as_u64().unwrap();
            assert!(n == total || n + 1 == total, "动作对数 {n} 应≈total_turns {total}");
            // 与 game_outcomes 逐局对得上（world/g/winner/end_reason/turns 一致）
            let matched = hidden_row_traced["game_outcomes"]
                .as_array()
                .unwrap()
                .iter()
                .any(|g| {
                    g["world_index"] == t["world_index"]
                        && g["g"] == t["g"]
                        && g["winner_idx"] == t["winner_idx"]
                        && g["end_reason"] == t["end_reason"]
                        && g["total_turns"] == t["total_turns"]
                });
            assert!(matched, "trace 记录必须与 game_outcomes 一一对应");
        }
        // manifest 记录 trace_games
        assert_eq!(m_traced["manifest"]["trace_games"], json!(1));
    }

    /// RM-AI-020 抗剥削探针：`proto_observed` / `proto_uniform` 池臂可运行，重复局
    /// （跨局复用同一 NashMixAgent 累积观测计数）确定性可复现。
    #[test]
    fn proto_observed_arm_replays_across_repeated_games() {
        let (_dir, db_path) = write_db();
        let mut pool = test_pool(false);
        let mut victim = pool.self_agents[0].clone();
        victim.id = "self_rule".into();
        victim.kind = "rule_based".into();
        victim.iterations = None;
        victim.rollout_policy = None;
        let mut obs = victim.clone();
        obs.id = "proto_observed".into();
        obs.kind = "proto_observed".into();
        obs.nash_rollouts_per_cell = Some(1);
        let mut uni = obs.clone();
        uni.id = "proto_uniform".into();
        uni.kind = "proto_uniform".into();
        let mut opponents = vec![obs, uni];
        while opponents.len() < 6 {
            let mut r = victim.clone();
            r.id = format!("rule_filler_{}", opponents.len());
            opponents.push(r);
        }
        pool.self_agents = vec![victim];
        pool.opponents = opponents;
        let bytes = serde_json::to_vec(&pool).unwrap();
        let cfg = HiddenPoolConfig {
            pool,
            pool_bytes: bytes,
            pool_path: PathBuf::from("pool_v2_exploit_probe_test.json"),
            db_path,
            games_per_matchup: 2,
            seed: 31,
            threads: 1,
            seed_data_dir: PathBuf::from("assets/seed_data"),
            human_clone_prior: None,
            belief_prior: None,
            trace_games: 0,
        };
        let a = run_hidden_pool(&cfg).unwrap();
        let b = run_hidden_pool(&cfg).unwrap();
        assert_eq!(canonical_json(&a.pool_report), canonical_json(&b.pool_report));
        let rows = a.pool_report["matrix"].as_array().unwrap();
        for id in ["proto_observed", "proto_uniform"] {
            let row = rows
                .iter()
                .find(|r| r["self"] == "self_rule" && r["opponent"] == id)
                .unwrap();
            assert_eq!(row["game_outcomes"].as_array().unwrap().len(), 2);
            assert_eq!(row["single_world"]["games"], 2);
        }
    }
}
