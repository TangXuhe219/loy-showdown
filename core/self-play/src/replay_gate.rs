//! 逐帧精确回放闸（**RM 线 1a · ADR-467 排期 · CORR-BATTLE-089 红利落点**）。
//!
//! ## 为什么可以做「逐帧精确」闸
//!
//! 战斗转移是确定性的（CORR-BATTLE-089：无暴击 / 无随机伤害浮动 / 无命中判定）⇒
//! **同输入必同输出**。因此「生成一遍 → 重放一遍」得到的两条引擎调用轨迹必须
//! 逐帧逐事件相等；任何差异只能是引擎 bug 或非确定源（RNG 误用 / 跨局状态泄漏），
//! 不是方差。本模块把这条性质做成机器闸。
//!
//! ## 两层
//!
//! 1. **自生成局逐帧重放**（本模块）：用 `self-play` runner 固定种子生成一局
//!    （输入完整是构造保证），记录**每次引擎调用**的（前态指纹 / 动作 / 后态指纹 /
//!    新增事件）；再用同一初始快照 + 同一动作序列重放一遍，逐帧比对
//!    （[`battle_record::frame_diff`]）；
//! 2. **跨局隔离**：同一进程连续重放多局，验证历史债「全量回放跨局泄漏」不再发生。
//!
//! ## 帧 = 一次引擎调用的可观测结果
//!
//! - `pre_action`：`BattleEngine::execute_pre_action`（回合前传动 / 复活 / 入场）；
//! - `turn`：`BattleEngine::execute_turn`（技能/换人结算），附带**调用前已确定的
//!   暂停恢复选择**（引擎状态是输入的一部分，必须被重放精确复原）。
//!
//! ## 状态指纹口径
//!
//! 指纹 = 状态**检查投影**的规范化 JSON（不含日志/事件本体，事件单独成帧）：
//! 回合推进、双方在场位/命格/共鸣、每只精灵的 HP/能量/上限/阵亡账/状态层/增益减益/
//! 冷却/进化标记/首领化/计数字段，以及暂停请求的完整内容。
//!
//! **不缓存**：每次调用现算（闸不是热路径），避免「指纹缓存漂移」自证清白。
//!
//! 事件串 = `serde_json::to_string(&BattleEvent)`（枚举字段全为标量/字符串/Vec，
//! 无 `HashMap`，输出逐字节稳定）；`DamageDerivation.channels` 是 `Vec`（按引擎
//! 累加顺序），顺序即语义，不做排序。
//!
//! ## 边界（L1-019）
//!
//! - 只**读**引擎状态，不改引擎行为；重放侧不允许调用 agent 搜索（动作全部来自脚本）；
//! - 不修引擎：出现失配时原样登记「第几帧 / 哪个域 / 两侧值」，归因交主会话裁决；
//! - 报告不含时间戳/绝对路径，保证 `--selftest` 同种子双跑逐字节一致。

use std::collections::{BTreeMap, HashMap};

use battle_core::engine::battle_engine::TypeEffectivenessResolverFn;
use battle_core::engine::BattleEngine;
use battle_core::models::battle_action::BattleAction;
use battle_core::models::battle_skill_spec::BattleSkillSpec;
use battle_core::models::BattleState;
use battle_core::session_replay_driver::{drive, Anchor, Divergence, DriveOptions};
use battle_record::frame_diff::{Frame, FrameDiff};
use battle_record::session_replay::SessionReplay;
use boundary_common::snapshot::{build_state_with_registry, SnapBattle};
use serde::Serialize;
use serde_json::{json, Value};

use crate::sampler::SourcedSide;

/// 报告 schema（改语义必须升版本）。
pub const SCHEMA: &str = "replay_gate/v1";
/// 历史债标签（ADR-467 / RM 线 1a）：跨局重放曾出现状态泄漏。
pub const HISTORICAL_LEAK_DEBT: &str = "全量回放跨局泄漏 5";

// ───────────────────────────── 状态指纹 ─────────────────────────────

/// 状态指纹（规范化 JSON；键序由 `serde_json::json!` 的 BTreeMap 固定）。
pub fn state_fingerprint(state: &BattleState) -> String {
    let sides: Vec<Value> = state.sides.iter().map(side_fingerprint).collect();
    let value = json!({
        "turn": state.turn,
        "naturalRound": state.natural_round,
        "winner": state.winner,
        "weather": to_value_or_null(&state.weather),
        "weatherTurns": state.weather_turns,
        "homeSideIdx": state.home_side_idx,
        "totalEnergySpent": state.total_energy_spent,
        "currentPhase": state.current_phase,
        "currentTurnPhase": to_value_or_null(&state.current_turn_phase),
        "turnResumeStep": state.turn_resume_step,
        "turnEndLoopIteration": state.turn_end_loop_iteration,
        "turnEndTriggerCount": state.turn_end_trigger_count,
        "turnEndSideOrder": state.turn_end_side_order,
        "pendingSwitch": pending_switch_view(state),
        "deferredSwitchCount": state.deferred_switch.len(),
        "needsSkillReselection": state.needs_skill_reselection,
        "pauseAfterResonance": state.pause_after_resonance,
        "pendingEvolution": pending_evolution_view(state),
        "counterSuccessSideThisTurn": state.counter_success_side_this_turn,
        "skillFirstIdxThisTurn": state.skill_first_idx_this_turn,
        "eventCount": state.events.len(),
        "sides": sides,
    });
    serde_json::to_string(&value).expect("状态指纹序列化不应失败")
}

fn side_fingerprint(side: &battle_core::models::BattleSide) -> Value {
    let pets: Vec<Value> = side.pets.iter().map(pet_fingerprint).collect();
    json!({
        "currentIdx": side.current_idx,
        "lives": side.lives,
        "resonanceUsesLeft": side.resonance_uses_left,
        "resonanceCooldown": side.resonance_cooldown,
        "posMark": to_value_or_null(&side.pos_mark),
        "negMark": to_value_or_null(&side.neg_mark),
        "extraPosMarks": to_value_or_null(&side.extra_pos_marks),
        "extraNegMarks": to_value_or_null(&side.extra_neg_marks),
        "skipToEnd": side.skip_to_end,
        "devotions": sorted_entries(&side.devotions),
        "pendingSwitchOutReason": side.pending_switch_out_reason,
        "pets": pets,
    })
}

fn pet_fingerprint(pet: &battle_core::models::PetBattleState) -> Value {
    let mut statuses: Vec<String> = pet
        .status_effects
        .iter()
        .map(|status| canonical_json_string(status))
        .collect();
    statuses.sort();
    json!({
        "id": pet.spec.id,
        "name": pet.spec.name,
        "instanceId": pet.instance_id,
        "maxHp": pet.max_hp,
        "hp": pet.current_hp,
        "energy": pet.energy,
        "energyCap": pet.energy_cap,
        "fainted": pet.fainted,
        "faintedTurn": pet.fainted_turn,
        "faintAccounted": pet.faint_accounted,
        "offField": pet.is_off_field,
        "placeholder": pet.is_placeholder,
        "leader": pet.is_leader_transformed,
        "evolution": pet.is_evolution_transformed,
        "evolutionStageIndex": pet.evolution_stage_index,
        "retainsLeaderTraits": pet.retains_leader_traits,
        "concealed": pet.is_concealed,
        "disguised": pet.is_disguised,
        "moeStacks": pet.moe_stacks,
        "traitLocked": pet.trait_locked,
        "photosynthesisHotTurns": pet.photosynthesis_hot_turns,
        "statuses": statuses,
        "statusEffectObjects": to_value_or_null(&pet.status_effects),
        "traitBuffs": sorted_entries(&pet.trait_buffs),
        "buffs": sorted_entries(&pet.buffs),
        "permanentBuffs": sorted_entries(&pet.permanent_buffs),
        "permanentDebuffs": sorted_entries(&pet.permanent_debuffs),
        "skillCooldowns": sorted_entries(&pet.skill_cooldowns),
        "skillSlotOrder": pet.skill_slot_order,
        "skillUseCounts": sorted_entries(&pet.skill_use_counts),
        "extraSkillNames": sorted_spec_names(&pet.extra_skills),
        "energyRecoveryDeltaNextTurn": pet.next_turn_energy_recovery_delta,
        "pendingEnergyRecoveryDelta": pet.pending_energy_recovery_delta_next_turn,
        "incomingDamageMultiplierThisTurn": pet.incoming_damage_multiplier_this_turn,
        "hasInitiallyEntered": pet.has_initially_entered,
        "everEnteredBattle": pet.ever_entered_battle,
        "chargingSkillIndex": pet.charging_skill_index,
        "transmissionConsumed": pet.transmission_consumed,
    })
}

fn pending_switch_view(state: &BattleState) -> Value {
    match &state.pending_switch {
        None => Value::Null,
        Some(req) => json!({
            "id": req.id,
            "createdTurn": req.created_turn,
            "createdPhase": req.created_phase,
            "sideIdx": req.side_idx,
            "aliveIndices": req.alive_indices,
            "isEmergency": req.is_emergency,
            "source": req.source,
            "choice": req.choice,
        }),
    }
}

fn pending_evolution_view(state: &BattleState) -> Value {
    match &state.pending_evolution_direction {
        None => Value::Null,
        Some(req) => json!({
            "sideIdx": req.side_idx,
            "petId": req.pet_id,
            "directions": req.directions,
            "choice": req.choice,
        }),
    }
}

fn to_value_or_null<T: Serialize>(value: &T) -> Value {
    serde_json::to_value(value).unwrap_or(Value::Null)
}

fn canonical_json_string<T: Serialize>(value: &T) -> String {
    serde_json::to_string(value).unwrap_or_else(|_| "<unserializable>".to_string())
}

/// `HashMap` 条目 → 按键序列化串排序的 `[key, value]` 数组（消除迭代序方差）。
fn sorted_entries<K: Serialize, V: Serialize>(map: &HashMap<K, V>) -> Vec<Value> {
    let mut rows: Vec<(String, String)> = map
        .iter()
        .map(|(key, value)| (canonical_json_string(key), canonical_json_string(value)))
        .collect();
    rows.sort();
    rows.into_iter()
        .map(|(key, value)| json!([key, value]))
        .collect()
}

fn sorted_spec_names(specs: &[BattleSkillSpec]) -> Vec<String> {
    let mut names: Vec<String> = specs.iter().map(|spec| spec.name.clone()).collect();
    names.sort();
    names
}

// ───────────────────────────── 轨迹记录（生成侧） ─────────────────────────────

/// 生成侧记录的暂停恢复选择（必须是**精确值**：引擎状态是输入的一部分）。
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Resolutions {
    pub pending_switch: Option<PendingSwitchShim>,
    pub pending_evolution: Option<PendingEvolutionShim>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PendingSwitchShim {
    pub id: u64,
    pub side_idx: usize,
    pub choice: Option<usize>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PendingEvolutionShim {
    pub side_idx: usize,
    pub pet_id: String,
    pub choice: Option<usize>,
}

impl Resolutions {
    fn capture(state: &BattleState) -> Self {
        Self {
            pending_switch: state.pending_switch.as_ref().map(|req| PendingSwitchShim {
                id: req.id,
                side_idx: req.side_idx,
                choice: req.choice,
            }),
            pending_evolution: state.pending_evolution_direction.as_ref().map(|req| {
                PendingEvolutionShim {
                    side_idx: req.side_idx,
                    pet_id: req.pet_id.clone(),
                    choice: req.choice,
                }
            }),
        }
    }
}

/// 一次引擎调用 + 重放所需的输入。
#[derive(Debug, Clone)]
pub struct TracedOp {
    /// 帧契约（可直接与重放侧逐帧比对）。
    pub frame: Frame,
    /// `turn` 调用的动作对；`pre_action` 为 `None`。
    pub actions: Option<[BattleAction; 2]>,
    /// 调用前已确定的暂停恢复选择。
    pub resolutions: Resolutions,
}

/// 生成侧轨迹收集器（runner 只写；不做任何判定）。
#[derive(Default)]
pub struct TraceSink {
    /// 局初快照（含 `rng_seed`，重放侧据此重建同一初始状态）。
    pub snap: Option<SnapBattle>,
    pub ops: Vec<TracedOp>,
    next_seq: u64,
}

impl TraceSink {
    fn take_seq(&mut self) -> u64 {
        let seq = self.next_seq;
        self.next_seq += 1;
        seq
    }

    fn push(
        &mut self,
        seq: u64,
        op: &str,
        pre: String,
        state: &BattleState,
        events_from: usize,
        detail: Option<String>,
        actions: Option<[BattleAction; 2]>,
        resolutions: Resolutions,
    ) {
        let events: Vec<String> = state.events[events_from..]
            .iter()
            .map(canonical_json_string)
            .collect();
        self.ops.push(TracedOp {
            frame: Frame {
                seq,
                turn: state.turn,
                op: op.to_string(),
                pre,
                post: state_fingerprint(state),
                events,
                detail,
            },
            actions,
            resolutions,
        });
    }
}

/// 引擎调用包装（生成侧）：`execute_pre_action` + 帧记录。
pub fn traced_pre_action(
    engine: &BattleEngine,
    state: &mut BattleState,
    trace: &mut Option<&mut TraceSink>,
) -> bool {
    let Some(sink) = trace.as_deref_mut() else {
        return engine.execute_pre_action(state);
    };
    let seq = sink.take_seq();
    let pre = state_fingerprint(state);
    let events_from = state.events.len();
    // 暂停恢复协议：pre_action 前可能已由驱动层写入 pending_switch.choice
    // （auto_switch=false 的交互引擎；ADR-486 暂停模式源对局）。必须随帧记录，
    // 否则重放侧按 choice=None 重跑会分叉。无暂停时与 Resolutions::default() 等价。
    let resolutions = Resolutions::capture(state);
    let ended = engine.execute_pre_action(state);
    sink.push(
        seq,
        "pre_action",
        pre,
        state,
        events_from,
        Some(ended.to_string()),
        None,
        resolutions,
    );
    ended
}

/// 引擎调用包装（生成侧）：`execute_turn` + 帧记录。
pub fn traced_execute_turn(
    engine: &BattleEngine,
    state: &mut BattleState,
    my_action: BattleAction,
    enemy_action: BattleAction,
    trace: &mut Option<&mut TraceSink>,
) -> Option<usize> {
    let Some(sink) = trace.as_deref_mut() else {
        return engine.execute_turn(state, my_action, enemy_action);
    };
    let seq = sink.take_seq();
    let pre = state_fingerprint(state);
    let events_from = state.events.len();
    let resolutions = Resolutions::capture(state);
    let actions = [my_action.clone(), enemy_action.clone()];
    let winner = engine.execute_turn(state, my_action, enemy_action);
    sink.push(
        seq,
        "turn",
        pre,
        state,
        events_from,
        None,
        Some(actions),
        resolutions,
    );
    winner
}

/// 生成侧一局的完整输入（重放所需的一切；不含时间/路径）。
#[derive(Clone)]
pub struct TracedGame {
    pub snap: SnapBattle,
    pub teams: (SourcedSide, SourcedSide),
    pub global_pool: HashMap<String, BattleSkillSpec>,
    pub ops: Vec<TracedOp>,
    pub winner_idx: usize,
    pub end_reason: String,
    pub total_turns: i32,
}

// ───────────────────────────── 重放 ─────────────────────────────

/// 重放失败（脚本侧问题；不是引擎分叉）。引擎分叉由帧比对报告。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReplayError {
    MissingSnap,
    MissingRngSeed,
    MissingActions { frame: usize },
    ResolutionMismatch { frame: usize, detail: String },
}

impl std::fmt::Display for ReplayError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ReplayError::MissingSnap => write!(f, "轨迹缺局初快照"),
            ReplayError::MissingRngSeed => write!(f, "局初快照缺 rng_seed（无法逐位重建）"),
            ReplayError::MissingActions { frame } => write!(f, "第 {frame} 帧 turn 缺动作对"),
            ReplayError::ResolutionMismatch { frame, detail } => {
                write!(f, "第 {frame} 帧暂停请求与生成侧不一致：{detail}")
            }
        }
    }
}

/// 重放一局：**只**消费脚本（动作/选择），不跑 agent、不改引擎。
pub fn replay_game(game: &TracedGame) -> Result<Vec<Frame>, ReplayError> {
    if game.snap.rng_seed.is_none() {
        return Err(ReplayError::MissingRngSeed);
    }
    let registry = battle_core::abilities::TraitRegistry::default_registry();
    let mut state = build_state_with_registry(&game.snap, &registry);
    for (side_idx, team) in [&game.teams.0, &game.teams.1].into_iter().enumerate() {
        for (slot, pool) in team.slot_pools.iter().enumerate() {
            if let Some(pet) = state.sides[side_idx].pets.get(slot) {
                state.skill_pools.insert(pet.spec.id.clone(), pool.clone());
            }
        }
    }
    for (name, spec) in &game.global_pool {
        state.global_skill_pool.insert(name.clone(), spec.clone());
    }
    let engine = BattleEngine::new(None, None, crate::runner::default_type_resolver);
    let mut frames = Vec::with_capacity(game.ops.len());
    for (index, op) in game.ops.iter().enumerate() {
        apply_resolutions(&mut state, &op.resolutions, index)?;
        let pre = state_fingerprint(&state);
        let events_from = state.events.len();
        let detail = match &op.actions {
            None => Some(engine.execute_pre_action(&mut state).to_string()),
            Some(actions) => {
                engine.execute_turn(&mut state, actions[0].clone(), actions[1].clone());
                None
            }
        };
        let events: Vec<String> = state.events[events_from..]
            .iter()
            .map(canonical_json_string)
            .collect();
        frames.push(Frame {
            seq: op.frame.seq,
            turn: op.frame.turn,
            op: op.frame.op.clone(),
            pre,
            post: state_fingerprint(&state),
            events,
            detail,
        });
    }
    Ok(frames)
}

fn apply_resolutions(
    state: &mut BattleState,
    resolutions: &Resolutions,
    frame: usize,
) -> Result<(), ReplayError> {
    if let Some(expected) = &resolutions.pending_switch {
        let request =
            state
                .pending_switch
                .as_mut()
                .ok_or_else(|| ReplayError::ResolutionMismatch {
                    frame,
                    detail: format!("期望 pending_switch id={}，实际无请求", expected.id),
                })?;
        if request.id != expected.id || request.side_idx != expected.side_idx {
            return Err(ReplayError::ResolutionMismatch {
                frame,
                detail: format!(
                    "pending_switch 期望 id={} side={}，实际 id={} side={}",
                    expected.id, expected.side_idx, request.id, request.side_idx
                ),
            });
        }
        request.choice = expected.choice;
    }
    if let Some(expected) = &resolutions.pending_evolution {
        let request = state.pending_evolution_direction.as_mut().ok_or_else(|| {
            ReplayError::ResolutionMismatch {
                frame,
                detail: format!("期望 pending_evolution pet={}，实际无请求", expected.pet_id),
            }
        })?;
        if request.side_idx != expected.side_idx || request.pet_id != expected.pet_id {
            return Err(ReplayError::ResolutionMismatch {
                frame,
                detail: format!(
                    "pending_evolution 期望 side={} pet={}，实际 side={} pet={}",
                    expected.side_idx, expected.pet_id, request.side_idx, request.pet_id
                ),
            });
        }
        request.choice = expected.choice;
    }
    Ok(())
}

/// 单局闸结果（生成轨迹 vs 重放轨迹）。
#[derive(Debug, Clone)]
pub struct GameGateResult {
    pub game: usize,
    pub seed: u32,
    pub winner_idx: usize,
    pub end_reason: String,
    pub total_turns: i32,
    pub diff: FrameDiff,
    pub replay_error: Option<String>,
    /// 本次生成里**暂停恢复选择**参与过的帧数（进化方向 / 强制换人）。
    /// 0 = 本轮没击穿暂停分支（覆盖度事实，不隐藏）。
    pub pause_frames: usize,
}

impl GameGateResult {
    pub fn strict_match(&self) -> bool {
        self.replay_error.is_none() && self.diff.is_match()
    }
}

// ───────────────────────────── 报告 ─────────────────────────────

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportMismatch {
    pub frame: usize,
    pub seq: u64,
    pub turn: i32,
    pub domain: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub event_index: Option<usize>,
    pub expected: String,
    pub actual: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameReport {
    pub game: usize,
    pub seed: u32,
    pub winner_idx: usize,
    pub end_reason: String,
    pub total_turns: i32,
    pub frames: usize,
    pub matched_frames: usize,
    /// 暂停恢复选择参与过的帧数（覆盖度事实）。
    pub pause_frames: usize,
    pub strict_match: bool,
    pub mismatch_total: usize,
    /// 每条失配的原文（上限 `MISMATCH_DETAIL_CAP`；截断只影响展示，`mismatchTotal` 是全量）。
    pub mismatches: Vec<ReportMismatch>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub replay_error: Option<String>,
}

/// 报告里逐条失配的展示上限（全量计数不受影响）。
pub const MISMATCH_DETAIL_CAP: usize = 50;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IsolationReport {
    /// 历史债标签（原样登记，便于检索）。
    pub historical_debt: String,
    /// 参与隔离检查的局数（同进程连续重放）。
    pub games_checked: usize,
    /// 每局重放次数（含首次）。
    pub replays_per_game: usize,
    /// 跨局泄漏计数：重放结果与「本局基准帧」不一致的次数。
    pub leaks: usize,
    /// 泄漏现象（最小形态：局号 + 第几次重放 + 首个失配）。
    pub leak_details: Vec<String>,
    /// 是否复现历史债。
    pub reproduced: bool,
}

/// 语料侧跨局隔离（可选层）：同一进程把 N 个**回放包**连续 `drive` 多轮，
/// 任一轮摘要与首轮不同 ⇒ 跨局泄漏（引擎/驱动器级别的全局态污染）。
///
/// 与 [IsolationReport] 分栏：后者用自生成局（自对弈输入），本项用真实语料包，
/// 覆盖「协议侧输入 + 驱动器」这条链路的跨局污染。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CorpusIsolationReport {
    pub bundles_checked: usize,
    pub rounds: usize,
    pub leaks: usize,
    pub leak_details: Vec<String>,
}

/// 回放包驱动摘要（跨轮可比；只收确定性标量 + 首分叉原文）。
pub fn corpus_bundle_signature(
    replay: &SessionReplay,
    skills: &BTreeMap<u64, BattleSkillSpec>,
    resolver: TypeEffectivenessResolverFn,
) -> String {
    let result = drive(
        replay,
        skills,
        DriveOptions {
            anchor: Anchor::EachTurn,
            watch_status: false,
        },
        resolver,
    );
    let first_by_domain: BTreeMap<&'static str, Value> = result
        .first_by_domain
        .iter()
        .map(|(domain, divergence)| (*domain, divergence_signature(divergence)))
        .collect();
    json!({
        "turnsCompared": result.turns_compared,
        "fullMatch": result.full_match,
        "hp": [result.hp_match, result.hp_total],
        "of": [result.of_match, result.of_total],
        "deathsMatchTurns": result.deaths_match_turns,
        "initialAnchor": result.initial_anchor,
        "fallbackActions": result.fallback_actions,
        "skillMissing": result.skill_missing,
        "actorOverrides": result.actor_overrides,
        "injectedEffects": result.injected_effects,
        "unmappedEffects": result.unmapped_effects,
        "effectsTurnsSkipped": result.effects_turns_skipped,
        "firstOverall": result.first_overall.as_ref().map(divergence_signature),
        "firstByDomain": first_by_domain,
    })
    .to_string()
}

fn divergence_signature(divergence: &Divergence) -> Value {
    json!({
        "turn": divergence.turn,
        "domain": divergence.domain,
        "side": divergence.side,
        "slot": divergence.slot,
        "engine": divergence.engine,
        "truth": divergence.truth,
    })
}

/// 语料包跨局隔离：`rounds ≥ 2` 轮连续驱动，逐包比较摘要。
pub fn run_corpus_isolation(
    bundles: &[SessionReplay],
    skills: &BTreeMap<u64, BattleSkillSpec>,
    resolver: TypeEffectivenessResolverFn,
    rounds: usize,
) -> CorpusIsolationReport {
    let rounds = rounds.max(2);
    let mut baselines: Vec<String> = Vec::with_capacity(bundles.len());
    let mut leaks = 0usize;
    let mut leak_details = Vec::new();
    for round in 0..rounds {
        for (index, bundle) in bundles.iter().enumerate() {
            let signature = corpus_bundle_signature(bundle, skills, resolver);
            if round == 0 {
                baselines.push(signature);
                continue;
            }
            if baselines.get(index) != Some(&signature) {
                leaks += 1;
                if leak_details.len() < 20 {
                    leak_details.push(format!(
                        "包 {} 第 {round} 轮：{}",
                        bundle.meta.battle_id, signature
                    ));
                }
            }
        }
    }
    CorpusIsolationReport {
        bundles_checked: bundles.len(),
        rounds,
        leaks,
        leak_details,
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GateReport {
    pub schema: String,
    pub seed: u32,
    pub games_requested: usize,
    pub games_completed: usize,
    /// 逐帧严格一致的局数（M）。
    pub strict_games: usize,
    /// 汇总行（人类可读，与字段同义）。
    pub summary: String,
    pub total_frames: usize,
    pub matched_frames: usize,
    /// 全部局里暂停恢复选择参与过的帧数（0 = 暂停分支未被端到端击穿，属覆盖度限制）。
    pub pause_path_frames: usize,
    pub per_game: Vec<GameReport>,
    pub isolation: IsolationReport,
    /// 语料包跨局隔离（`--corpus-bundles` 提供时才有；`None` = 本轮未接入）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub corpus_isolation: Option<CorpusIsolationReport>,
    /// 自检标记（`--selftest` = 双跑逐字节一致）。
    pub selftest: Option<SelftestReport>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SelftestReport {
    pub runs: usize,
    pub byte_identical: bool,
    /// 首处差异（不一致时给出，便于定位非确定源）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub first_diff_at: Option<usize>,
}

impl GateReport {
    pub fn to_json_pretty(&self) -> String {
        serde_json::to_string_pretty(self).expect("回放闸报告序列化不应失败")
    }
}

/// 把逐局结果聚合成报告（纯函数，方便单测/重跑比对）。
pub fn build_report(
    seed: u32,
    games_requested: usize,
    results: &[GameGateResult],
    isolation: IsolationReport,
    corpus_isolation: Option<CorpusIsolationReport>,
) -> GateReport {
    let per_game: Vec<GameReport> = results
        .iter()
        .map(|result| {
            let mismatches: Vec<ReportMismatch> = result
                .diff
                .mismatches
                .iter()
                .take(MISMATCH_DETAIL_CAP)
                .map(|mismatch| ReportMismatch {
                    frame: mismatch.frame,
                    seq: mismatch.seq,
                    turn: mismatch.turn,
                    domain: mismatch.domain.clone(),
                    event_index: mismatch.event_index,
                    expected: truncate(&mismatch.expected, 400),
                    actual: truncate(&mismatch.actual, 400),
                })
                .collect();
            GameReport {
                game: result.game,
                seed: result.seed,
                winner_idx: result.winner_idx,
                end_reason: result.end_reason.clone(),
                total_turns: result.total_turns,
                frames: result.diff.frames_expected,
                matched_frames: result.diff.matched_frames,
                pause_frames: result.pause_frames,
                strict_match: result.strict_match(),
                mismatch_total: result.diff.mismatches.len(),
                mismatches,
                replay_error: result.replay_error.clone(),
            }
        })
        .collect();
    let strict_games = results
        .iter()
        .filter(|result| result.strict_match())
        .count();
    let total_frames = results
        .iter()
        .map(|result| result.diff.frames_expected)
        .sum::<usize>();
    let matched_frames = results
        .iter()
        .map(|result| result.diff.matched_frames)
        .sum::<usize>();
    let pause_path_frames = results
        .iter()
        .map(|result| result.pause_frames)
        .sum::<usize>();
    let mut summary = format!(
        "逐帧一致 {strict_games}/{}（帧 {matched_frames}/{total_frames}；泄漏 {}；暂停分支帧 {pause_path_frames}）",
        games_requested, isolation.leaks
    );
    if let Some(corpus) = &corpus_isolation {
        summary.push_str(&format!(
            "；语料跨局泄漏 {}/{} 包",
            corpus.leaks, corpus.bundles_checked
        ));
    }
    GateReport {
        schema: SCHEMA.to_string(),
        seed,
        games_requested,
        games_completed: results.len(),
        strict_games,
        summary,
        total_frames,
        matched_frames,
        pause_path_frames,
        per_game,
        isolation,
        corpus_isolation,
        selftest: None,
    }
}

fn truncate(value: &str, max_chars: usize) -> String {
    if value.chars().count() <= max_chars {
        return value.to_string();
    }
    let mut out: String = value.chars().take(max_chars).collect();
    out.push_str("…（截断）");
    out
}

// ───────────────────────────── 单测 ─────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use battle_record::frame_diff::compare_frames;
    use battle_record::frame_diff::{DOMAIN_EVENT, DOMAIN_POST_STATE};

    /// 指纹必须对 `HashMap` 迭代序免疫：同内容不同插入顺序 ⇒ 同指纹。
    #[test]
    fn fingerprint_is_independent_of_insertion_order() {
        let mut state = simple_state();
        let trait_buffs = &mut state.sides[0].pets[0].trait_buffs;
        trait_buffs.insert("b".into(), 2);
        trait_buffs.insert("a".into(), 1);
        let first = state_fingerprint(&state);
        state.sides[0].pets[0].trait_buffs.clear();
        state.sides[0].pets[0].trait_buffs.insert("a".into(), 1);
        state.sides[0].pets[0].trait_buffs.insert("b".into(), 2);
        let second = state_fingerprint(&state);
        assert_eq!(first, second);
    }

    #[test]
    fn fingerprint_tracks_hp_energy_and_turn() {
        let mut state = simple_state();
        let baseline = state_fingerprint(&state);
        state.sides[0].pets[0].current_hp -= 1;
        assert_ne!(baseline, state_fingerprint(&state));
        state.sides[0].pets[0].current_hp += 1;
        assert_eq!(baseline, state_fingerprint(&state));
        state.sides[1].pets[0].energy += 1;
        assert_ne!(baseline, state_fingerprint(&state));
        state.sides[1].pets[0].energy -= 1;
        assert_eq!(baseline, state_fingerprint(&state));
        state.turn += 1;
        assert_ne!(baseline, state_fingerprint(&state));
    }

    fn simple_state() -> BattleState {
        let mut pet = battle_core::models::PetBattleState::default();
        pet.spec.id = "pet_1".into();
        pet.spec.name = "测试精灵".into();
        pet.instance_id = 1;
        pet.max_hp = 100;
        pet.current_hp = 100;
        pet.energy = 10;
        pet.energy_cap = 10;
        let mut side = battle_core::models::BattleSide::default();
        side.pets = vec![pet.clone(), pet];
        side.current_idx = 0;
        let mut state = BattleState::default();
        state.sides = vec![side.clone(), side];
        state
    }

    #[test]
    fn resolutions_replay_switch_and_evolution_choices_exactly() {
        use battle_core::models::battle_state::{PendingEvolutionDirection, PendingSwitchRequest};

        let mut state = simple_state();
        state.pending_switch = Some(PendingSwitchRequest {
            id: 7,
            created_turn: 3,
            created_phase: "round-end".into(),
            side_idx: 0,
            alive_indices: vec![1],
            is_emergency: false,
            source: "faint".into(),
            trigger_full_entry: true,
            is_faint: true,
            skip_new_pet_to_end: false,
            clears_stun_eligibility: false,
            choice: None,
        });
        state.pending_evolution_direction = Some(PendingEvolutionDirection {
            side_idx: 1,
            pet_id: "pet_1".into(),
            directions: vec!["方向A".into(), "方向B".into()],
            choice: None,
        });

        // 生成侧捕获（未选择）→ 重放侧必须复原成同样的「未选择」。
        let captured = Resolutions::capture(&state);
        apply_resolutions(&mut state, &captured, 0).unwrap();
        assert_eq!(state.pending_switch.as_ref().unwrap().choice, None);

        // 生成侧已选择 → 精确回放。
        let picked = Resolutions {
            pending_switch: Some(PendingSwitchShim {
                id: 7,
                side_idx: 0,
                choice: Some(1),
            }),
            pending_evolution: Some(PendingEvolutionShim {
                side_idx: 1,
                pet_id: "pet_1".into(),
                choice: Some(1),
            }),
        };
        apply_resolutions(&mut state, &picked, 4).unwrap();
        assert_eq!(state.pending_switch.as_ref().unwrap().choice, Some(1));
        assert_eq!(
            state.pending_evolution_direction.as_ref().unwrap().choice,
            Some(1)
        );

        // 请求身份不一致（id / 侧别）⇒ 脚本错误，绝不静默套用。
        let wrong = Resolutions {
            pending_switch: Some(PendingSwitchShim {
                id: 8,
                side_idx: 0,
                choice: Some(0),
            }),
            ..Default::default()
        };
        assert!(matches!(
            apply_resolutions(&mut state, &wrong, 5),
            Err(ReplayError::ResolutionMismatch { frame: 5, .. })
        ));
    }

    #[test]
    fn report_summary_counts_strict_games() {
        let frame = |seq: u64, post: &str| Frame {
            seq,
            turn: 1,
            op: "turn".into(),
            pre: "s0".into(),
            post: post.into(),
            events: Vec::new(),
            detail: None,
        };
        let ok = compare_frames(&[frame(0, "s1")], &[frame(0, "s1")]);
        let drift = compare_frames(&[frame(1, "s2")], &[frame(1, "s3")]);
        let results = vec![
            GameGateResult {
                game: 0,
                seed: 11,
                winner_idx: 0,
                end_reason: "lives_depleted".into(),
                total_turns: 5,
                diff: ok,
                replay_error: None,
                pause_frames: 0,
            },
            GameGateResult {
                game: 1,
                seed: 12,
                winner_idx: 1,
                end_reason: "all_pets_fainted".into(),
                total_turns: 7,
                diff: drift,
                replay_error: None,
                pause_frames: 2,
            },
        ];
        let isolation = IsolationReport {
            historical_debt: HISTORICAL_LEAK_DEBT.into(),
            games_checked: 2,
            replays_per_game: 10,
            leaks: 0,
            leak_details: Vec::new(),
            reproduced: false,
        };
        let report = build_report(20261211, 2, &results, isolation, None);
        assert_eq!(report.strict_games, 1);
        assert_eq!(report.games_completed, 2);
        assert_eq!(report.per_game[1].mismatches[0].domain, DOMAIN_POST_STATE);
        assert!(report.summary.contains("逐帧一致 1/2"));
        // 报告逐字节可复现（同输入两次序列化完全相同）。
        assert_eq!(report.to_json_pretty(), report.to_json_pretty());
        let _ = DOMAIN_EVENT;
    }
}
