//! 风格策略（激进/保守/均衡）消费局面画像分项（ADR-505 实验）。
//!
//! ## 当前实际实现效果
//! - `StyleActionFeatures::for_action`：把候选动作映射到局面画像分项：
//!   - 换人动作：结果对位判据、是否 `ko_now`、换入后能否吃下最佳一击、承伤占比、
//!     双换优势答案比例；
//!   - 技能动作：优先消费 `PositionProfile.skill_action_pairs` 的完整动作对（我方该技能 ×
//!     敌方最佳回应，含出手序与击杀打断：我方先手击杀→敌方不出手；敌方先手击杀→我方技能
//!     不执行）；无动作对（+resonance/明暗变体等带后缀）回退当前在场最佳技摘要/预览路径；
//!   - 其余动作（共鸣/等待）：当前在场对位基线。
//! - `style_score`：同一组分项按风格权重打分（默认 = `StyleWeights::calibrated_v3`
//!   v3 符号约束校准权重；`StyleWeights::legacy_prototype` 为 §4–§12 旧手设原型锚；
//!   仍可用 `style_score_with_weights` / `StyleAgent::with_weights` 注入实验权重）。
//! - `StyleAgent`：`MctsAgent` 搜索出根层各动作 Q → 叠加本风格画像分项打分 → 选动作。
//!   - **默认（未挂信念配置）**：单世界状态搜索，`QStats` 的 mean/low/high 同值；
//!   - **observed/belief 模式**（`with_belief`，ADR-487 同源信念链路）：每次决策只从
//!     公开观测构建 `belief_snapshot/v1` 并采样 K 个对手隐藏配置世界；每世界物化状态
//!     独立搜索（总预算跨 K 世界均分，不放大），按动作聚合加权 Q（mean / 加权下尾 low /
//!     加权上尾 high）与世界加权平均画像特征；不读取对手隐藏真值（observed 红线）。
//!     采样失败按 ADR-487 D2.7 显式回退单世界并登记原因码（统计可观测）。
//! - **决策轨迹（`with_trace()`，默认关闭）**：每次决策后追加 `StyleDecisionTrace`（合法动作
//!   全集 + 逐动作 Q/画像特征 + 世界加权基线 + 观测可见性快照），供 `style_cross_play`
//!   在实际对局中导出 teacher 软标签；不改变任何决策随机流/结果。
//! - 不含产品默认配置；只作 teacher/探针实验件。

use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;

use serde::{Deserialize, Serialize};

use battle_ai::deep_advisor::action_id_for;
use battle_ai::forced_switch::pending_choice;
use battle_ai::mcts_agent::{MctsAgent, TypeEffectivenessResolverFn};
use battle_ai::opponent_sampler::{OpponentSamplerKind, RandomOpponentSampler};
use battle_ai::perception::belief::prior_bundle::PriorBundle;
use battle_ai::perception::belief::snapshot::{
    build_belief_snapshot, BeliefSnapshotInput, DecisionKind, ObservedVisibility, VersionAnchors,
};
use battle_ai::perception::belief::world_sampler::{
    materialize_world_state, sample_belief_worlds, BeliefWorldConfig, BeliefWorldDomain,
    SampledBeliefWorld,
};
use battle_ai::perception::belief::world_search::{
    build_team_belief_from_prior, public_job_decision_seed, BeliefObservationTracker,
    BeliefVisibilityPolicy,
};
use battle_ai::rollout_policy::HeuristicRolloutPolicy;
use battle_core::engine::battle_engine::BattleEngine;
use battle_core::engine::legal_action_generator::LegalActionGenerator;
use battle_core::models::battle_action::BattleAction;
use battle_core::models::battle_state::BattleState;

use boundary_common::matchup_profile::{
    build_position_profile, preview_runtime_skill, ExchangeVerdict, PositionProfile, SpeedOrder,
    StrikeSummary,
};

use crate::manifest;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StyleKind {
    Balanced,
    Conservative,
    Aggressive,
}

impl StyleKind {
    pub fn parse(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "balanced" | "均衡" => Some(StyleKind::Balanced),
            "conservative" | "保守" => Some(StyleKind::Conservative),
            "aggressive" | "激进" => Some(StyleKind::Aggressive),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            StyleKind::Balanced => "balanced",
            StyleKind::Conservative => "conservative",
            StyleKind::Aggressive => "aggressive",
        }
    }
}

/// 动作的 Q 摘要（单世界三者同值；多世界 mean / 加权下尾 / 加权上尾）。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct QStats {
    pub mean: f64,
    pub low: f64,
    pub high: f64,
}

impl QStats {
    pub fn single(q: f64) -> Self {
        Self {
            mean: q,
            low: q,
            high: q,
        }
    }
}

/// 单个候选动作的局面画像特征（全部 clamp 到可比尺度）。
///
/// 多世界下各字段为世界加权平均：`ko_now` 是加权比例（单世界 0/1），布尔语义改为
/// `[0,1]` 强度以保留世界间差异（不再做「至少一个世界能杀」这类阈值化）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StyleActionFeatures {
    /// 结果对位判据（优 +1 / 均 0 / 劣 -1）。
    pub verdict: f64,
    /// 该动作后我方可在本回合/下一拍完成的 KO 威胁（单世界 0/1；多世界=加权比例）。
    pub ko_now: f64,
    /// 换入安全（留在场上 = 1）；换人时 = 是否吃下敌方最佳一击。
    pub safe: f64,
    /// 敌方最佳一击对当前/换入宠的当前 HP 占比（0..1）。
    pub incoming: f64,
    /// 本动作当前可造成的伤害占对方当前 HP 比例（换人 = 0；0..1）。
    pub attack_now: f64,
    /// 我方伤害比 − 敌方伤害比（clamp -1..1）。
    pub trade: f64,
    /// 预判对方换人时，该动作/结果可构成优势双换的比例（0..1）。
    pub ds: f64,
    pub is_switch: bool,
}

impl StyleActionFeatures {
    /// 从当前状态/画像提取某动作（`action_id` 词法：use_skill / switch_pet / resonance_only / wait）。
    pub fn for_action(
        state: &BattleState,
        side: usize,
        engine: &BattleEngine,
        profile: Option<&PositionProfile>,
        action_id: &str,
    ) -> Option<Self> {
        let pos = profile?;
        if let Some(slot) = switch_slot(action_id) {
            let opt = pos.retreat.my_switch_ins.iter().find(|o| o.slot == slot)?;
            let pair = &opt.pair;
            let ds_count = pos
                .enemy_switch_plans
                .iter()
                .filter(|p| {
                    p.my_bench_answers
                        .iter()
                        .any(|a| a.my_in_slot == slot && a.verdict == ExchangeVerdict::Favorable)
                })
                .count();
            let ds = ds_count as f64 / pos.enemy_switch_plans.len().max(1) as f64;
            let (trade, _attack_now) = trade_and_attack(pair, None);
            return Some(Self {
                verdict: verdict_score(pair.verdict),
                ko_now: if pair.my_ko_now { 1.0 } else { 0.0 },
                safe: if opt.survives_best_hit { 1.0 } else { 0.0 },
                incoming: clamp01(opt.incoming_damage_pct_of_current_hp / 100.0),
                attack_now: 0.0,
                trade,
                ds,
                is_switch: true,
            });
        }

        let active = pos.active.as_ref()?;
        let ds_count = pos
            .enemy_switch_plans
            .iter()
            .filter(|p| {
                p.my_active_stay
                    .as_ref()
                    .is_some_and(|s| s.verdict == ExchangeVerdict::Favorable)
            })
            .count();
        let ds = ds_count as f64 / pos.enemy_switch_plans.len().max(1) as f64;

        // 纯 `use_skill:<idx>`：优先消费画像的完整动作对（我方技能 × 敌方最佳回应），
        // 含出手序与击杀打断：我方先手击杀 → 敌方不出手（incoming=0）；敌方先手击杀 → 我方
        // 技能不执行（attack_now=0/ko_now=false）。
        if let Some(idx) = plain_skill_index(action_id) {
            if let Some(pair) = pos
                .skill_action_pairs
                .iter()
                .find(|p| p.skill_index == idx)
            {
                let my_damage_effective = pair
                    .my_strike
                    .as_ref()
                    .filter(|s| {
                        s.usable_now
                            && !(pair.action_order == SpeedOrder::EnemyFirst && pair.enemy_ko_now)
                    })
                    .map(|s| s.target_current_hp_percent)
                    .unwrap_or(0.0);
                let enemy_pct = pair.incoming_pct_of_current_hp;
                let attack_now = clamp01(my_damage_effective / 100.0);
                let trade = ((my_damage_effective - enemy_pct) / 100.0).clamp(-1.0, 1.0);
                let incoming = clamp01(enemy_pct / 100.0);
                return Some(Self {
                    verdict: verdict_score(pair.verdict),
                    ko_now: if pair.my_ko_now { 1.0 } else { 0.0 },
                    safe: 1.0,
                    incoming,
                    attack_now,
                    trade,
                    ds,
                    is_switch: false,
                });
            }
        }

        // 带后缀（+resonance / :light / :dark）或画像无该技能动作对时，回退当前在场
        // 最佳技摘要（不猜变体/共鸣后的技能替换）；兼容旧预览路径。
        let incoming = active
            .enemy_best
            .as_ref()
            .filter(|s| s.usable_now)
            .map(|s| s.damage as f64 / active.my.hp.max(1) as f64)
            .unwrap_or(0.0);
        let skill_strike = plain_skill_index(action_id)
            .and_then(|idx| preview_runtime_skill(state, engine, side, idx));
        let (trade, attack_now) = trade_and_attack(active, skill_strike.as_ref());
        let ko_now = match skill_strike.as_ref() {
            Some(s) => s.usable_now && s.damage >= active.enemy.hp,
            None => active.my_ko_now,
        };
        Some(Self {
            verdict: verdict_score(active.verdict),
            ko_now: if ko_now { 1.0 } else { 0.0 },
            safe: 1.0,
            incoming: clamp01(incoming),
            attack_now,
            trade,
            ds,
            is_switch: false,
        })
    }
}

/// 可校准的风格画像权重（7 个分项系数；Q 基准取法由 `StyleKind` 决定：
/// balanced=mean / conservative=low / aggressive=high）。
///
/// `prototype(style)` 精确保留 2026-12-19 原型权重（未用 oracle 调参），作为默认；
/// 校准时可用 [`style_score_with_weights`] / [`StyleAgent::with_weights`] 注入。
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct StyleWeights {
    pub verdict: f64,
    pub ko_now: f64,
    pub safe: f64,
    pub incoming: f64,
    pub attack_now: f64,
    pub trade: f64,
    pub ds: f64,
}

impl StyleWeights {
    pub fn zero() -> Self {
        Self {
            verdict: 0.0,
            ko_now: 0.0,
            safe: 0.0,
            incoming: 0.0,
            attack_now: 0.0,
            trade: 0.0,
            ds: 0.0,
        }
    }

    /// 旧手设原型权重（2026-12-19 §4–§12 历史实验锚；保留用于复现旧结果，不再作为默认）。
    pub fn legacy_prototype(style: StyleKind) -> Self {
        match style {
            StyleKind::Balanced => Self {
                verdict: 0.02,
                ko_now: 0.01,
                safe: 0.0,
                incoming: 0.0,
                attack_now: 0.015,
                trade: 0.015,
                ds: 0.01,
            },
            StyleKind::Conservative => Self {
                verdict: 0.03,
                ko_now: 0.01,
                safe: 0.04,
                incoming: -0.03,
                attack_now: 0.02,
                trade: 0.03,
                ds: 0.01,
            },
            StyleKind::Aggressive => Self {
                verdict: 0.03,
                ko_now: 0.03,
                safe: 0.0,
                incoming: -0.01,
                attack_now: 0.03,
                trade: 0.02,
                ds: 0.04,
            },
        }
    }

    /// 当前默认权重（ADR-505 §13 v3 约束校准：符号语义约束 + prototype 正则；
    /// 600 决策 5-fold CV、第三 seed 外评、同代码 rule 对位 144 局 sanity 均优于旧原型）。
    pub fn calibrated_v3(style: StyleKind) -> Self {
        match style {
            StyleKind::Balanced => Self {
                verdict: 0.015,
                ko_now: 0.0,
                safe: 0.035,
                incoming: -0.075,
                attack_now: 0.1,
                trade: 0.03,
                ds: 0.0,
            },
            StyleKind::Conservative => Self {
                verdict: 0.05,
                ko_now: 0.0,
                safe: 0.09,
                incoming: -0.09,
                attack_now: 0.095,
                trade: 0.055,
                ds: 0.0,
            },
            StyleKind::Aggressive => Self {
                verdict: 0.055,
                ko_now: 0.015,
                safe: 0.055,
                incoming: -0.01,
                attack_now: 0.065,
                trade: 0.0,
                ds: 0.04,
            },
        }
    }

    /// 兼容旧名：返回当前默认权重（calibrated_v3）。旧手设原型请用
    /// [`Self::legacy_prototype`]。
    pub fn prototype(style: StyleKind) -> Self {
        Self::calibrated_v3(style)
    }

    /// 以给定 Q 基准（mean/low/high 由调用方按风格选定）对特征向量线性打分。
    pub fn score(&self, q_base: f64, f: &StyleActionFeatures) -> f64 {
        q_base
            + self.verdict * f.verdict
            + self.ko_now * f.ko_now
            + self.safe * f.safe
            + self.incoming * f.incoming
            + self.attack_now * f.attack_now
            + self.trade * f.trade
            + self.ds * f.ds
    }
}

fn q_base_for(style: StyleKind, q: QStats) -> f64 {
    match style {
        StyleKind::Balanced => q.mean,
        StyleKind::Conservative => q.low,
        StyleKind::Aggressive => q.high,
    }
}

/// 三风格权重集合（JSON 可序列化；离线校准产物可直接 `--weights-json` 注入探针）。
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct StyleWeightSet {
    pub balanced: StyleWeights,
    pub conservative: StyleWeights,
    pub aggressive: StyleWeights,
}

impl StyleWeightSet {
    /// 当前默认权重集（= calibrated_v3）。
    pub fn prototype() -> Self {
        Self::calibrated_v3()
    }

    pub fn calibrated_v3() -> Self {
        Self {
            balanced: StyleWeights::calibrated_v3(StyleKind::Balanced),
            conservative: StyleWeights::calibrated_v3(StyleKind::Conservative),
            aggressive: StyleWeights::calibrated_v3(StyleKind::Aggressive),
        }
    }

    /// 旧手设原型权重集（复现 §4–§12 历史结果用）。
    pub fn legacy_prototype() -> Self {
        Self {
            balanced: StyleWeights::legacy_prototype(StyleKind::Balanced),
            conservative: StyleWeights::legacy_prototype(StyleKind::Conservative),
            aggressive: StyleWeights::legacy_prototype(StyleKind::Aggressive),
        }
    }

    pub fn for_style(&self, style: StyleKind) -> StyleWeights {
        match style {
            StyleKind::Balanced => self.balanced,
            StyleKind::Conservative => self.conservative,
            StyleKind::Aggressive => self.aggressive,
        }
    }
}

/// 风格打分（当前默认权重 = calibrated_v3；旧手设原型请显式用
/// `style_score_with_weights` + `StyleWeights::legacy_prototype`）。
pub fn style_score(style: StyleKind, q: QStats, f: &StyleActionFeatures) -> f64 {
    StyleWeights::prototype(style).score(q_base_for(style, q), f)
}

/// 带可校准权重的风格打分（Q 基准仍按风格取 mean/low/high）。
pub fn style_score_with_weights(
    style: StyleKind,
    weights: &StyleWeights,
    q: QStats,
    f: &StyleActionFeatures,
) -> f64 {
    weights.score(q_base_for(style, q), f)
}

fn trade_and_attack(
    pair: &boundary_common::matchup_profile::PairExchange,
    override_strike: Option<&StrikeSummary>,
) -> (f64, f64) {
    let my_strike = override_strike.or(pair.my_best.as_ref());
    let my_pct = my_strike
        .filter(|s| s.usable_now)
        .map(|s| s.target_current_hp_percent)
        .unwrap_or(0.0);
    let enemy_pct = pair
        .enemy_best
        .as_ref()
        .filter(|s| s.usable_now)
        .map(|s| s.target_current_hp_percent)
        .unwrap_or(0.0);
    let attack_now = clamp01(my_pct / 100.0);
    let trade = ((my_pct - enemy_pct) / 100.0).clamp(-1.0, 1.0);
    (trade, attack_now)
}

fn verdict_score(v: ExchangeVerdict) -> f64 {
    match v {
        ExchangeVerdict::Favorable => 1.0,
        ExchangeVerdict::Even => 0.0,
        ExchangeVerdict::Unfavorable => -1.0,
    }
}

fn clamp01(x: f64) -> f64 {
    if x.is_finite() {
        x.clamp(0.0, 1.0)
    } else {
        0.0
    }
}

fn switch_slot(action_id: &str) -> Option<usize> {
    let rest = action_id.strip_prefix("switch_pet:")?;
    let num = rest.split('+').next().unwrap_or(rest);
    num.parse::<usize>().ok()
}

/// 仅无后缀的 `use_skill:<idx>` 返回索引；`:light/:dark/+resonance` 返回 None（走回退）。
fn plain_skill_index(action_id: &str) -> Option<usize> {
    let rest = action_id.strip_prefix("use_skill:")?;
    if rest.contains(':') || rest.contains('+') {
        return None;
    }
    rest.parse::<usize>().ok()
}

// ─────────────────────────── observed / belief 多世界配置 ───────────────────────────

/// 多世界信念配置（observed 口径；复用 ADR-487 采样器/观测跟踪器，不另造信念引擎）。
#[derive(Clone)]
pub struct StyleBeliefConfig {
    /// 合法域（宿主从种子库构建；与 hidden_pool/advisor_eval 同一构建单点）。
    pub domain: Arc<BeliefWorldDomain>,
    /// 可选使用率/阵容先验包（None = 采样器显式降级 uniform）。
    pub prior: Option<Arc<PriorBundle>>,
    pub anchors: VersionAnchors,
    pub world: BeliefWorldConfig,
    pub visibility_policy: BeliefVisibilityPolicy,
    /// 世界间 Q 上下尾权重（保守 low / 激进 high；0<alpha<=0.5）。
    pub q_tail_alpha: f64,
}

/// 多世界决策统计（可序列化；交叉对弈/报告消费）。
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct StyleBeliefStats {
    pub decisions: u64,
    pub fallbacks: u64,
    pub fallback_reasons: BTreeMap<String, u64>,
    pub worlds_total: u64,
    pub effective_worlds_sum: f64,
    pub search_failed_worlds: u64,
    pub multi_world_decisions: u64,
}

impl StyleBeliefStats {
    pub fn merge(&mut self, other: &Self) {
        self.decisions += other.decisions;
        self.fallbacks += other.fallbacks;
        for (k, v) in &other.fallback_reasons {
            *self.fallback_reasons.entry(k.clone()).or_insert(0) += *v;
        }
        self.worlds_total += other.worlds_total;
        self.effective_worlds_sum += other.effective_worlds_sum;
        self.search_failed_worlds += other.search_failed_worlds;
        self.multi_world_decisions += other.multi_world_decisions;
    }

    pub fn mean_worlds(&self) -> f64 {
        if self.decisions == 0 {
            0.0
        } else {
            self.worlds_total as f64 / self.decisions as f64
        }
    }

    pub fn mean_effective_worlds(&self) -> f64 {
        if self.decisions == 0 {
            0.0
        } else {
            self.effective_worlds_sum / self.decisions as f64
        }
    }
}

/// 决策轨迹中的单个候选动作行（与 `actions` 同序）。
#[derive(Debug, Clone)]
pub struct StyleTraceAction {
    pub action_id: String,
    /// 世界加权 Q 统计；None = 所有世界均无该动作统计（导出按 0 兜底，与 style_probe 同口径）。
    pub q: Option<QStats>,
    /// 世界加权画像特征；None = 画像不可算或动作无特征。
    pub features: Option<StyleActionFeatures>,
}

/// 单次风格决策轨迹（`with_trace()` 开启后采集；供 teacher 标签导出，不影响决策本身）。
///
/// ## 当前实际实现效果
/// - `action_selection`：belief 模式 = K 世界加权 Q/画像特征 + MCTS 根基线；单世界 = 单次搜索
///   Q/特征与基线。
/// - `forced_switch`：belief 模式且 runner 传入被打断回合的 `resume` 动作对时，对 K 世界各跑
///   一次带恢复的根层搜索填充候选 Q/基线（与 `style_probe` 冻结导出同口径）；无 resume 时
///   Q/基线留空。强制换人的**选人**仍按既有特征打分（Q=0，行为不变），轨迹只服务标签导出。
/// - `fallback_reason` 非空 = 该决策走了信念采样/搜索回退（单世界旧路径），导出侧应跳过。
#[derive(Debug, Clone)]
pub struct StyleDecisionTrace {
    /// `action_selection` | `forced_switch`。
    pub kind: &'static str,
    pub side: usize,
    pub turn: i32,
    /// 决策时刻状态（候选编号/特征编码用）。
    pub state: BattleState,
    /// 观察者公开可见性快照（belief 模式 = 观测跟踪器快照；单世界全知 = None）。
    pub visibility: Option<ObservedVisibility>,
    /// 合法动作全集（`LegalActionGenerator.generate_actions` 原序）。
    pub actions: Vec<BattleAction>,
    /// 与 `actions` 逐项对齐的 Q/画像特征。
    pub rows: Vec<StyleTraceAction>,
    /// 世界加权 MCTS 根基线（0..1）；无搜索基线 = None。
    pub value_target: Option<f64>,
    /// 归一化世界权重（单世界 = [1.0]）。
    pub world_weights: Vec<f64>,
    pub effective_worlds: f64,
    /// 搜索失败的世界数（>0 = 该决策点有世界缺统计）。
    pub search_failed_worlds: u32,
    /// 信念采样/搜索回退原因（None = 正常 belief/单世界路径）。
    pub fallback_reason: Option<String>,
}

struct StyleBeliefRuntime {
    config: StyleBeliefConfig,
    tracker: BeliefObservationTracker,
    call_counter: u64,
    stats: StyleBeliefStats,
    /// 最近一次回退原因（`prepare` 开始时清空；供单世界回退路径的轨迹登记）。
    last_fallback_reason: Option<String>,
}

struct PreparedWorlds {
    worlds: Vec<SampledBeliefWorld>,
    weights: Vec<f64>,
    masked: Vec<BattleState>,
    decision_seed: u64,
    effective_worlds: f64,
}

impl StyleBeliefRuntime {
    fn record_fallback(&mut self, reason: &str) {
        self.last_fallback_reason = Some(reason.to_string());
        self.stats.fallbacks += 1;
        *self
            .stats
            .fallback_reasons
            .entry(reason.to_string())
            .or_insert(0) += 1;
    }

    /// 公开观测 → 信念快照 → K 世界采样 → 物化；任何失败返回原因码并计入 fallback。
    fn prepare(
        &mut self,
        state: &BattleState,
        side: usize,
        decision_kind: DecisionKind,
        base_seed: u64,
    ) -> Result<PreparedWorlds, String> {
        self.stats.decisions += 1;
        self.last_fallback_reason = None;
        self.tracker.observe_state(state, side);
        let vis = self.tracker.visibility();
        let revision = self.call_counter as u32;
        self.call_counter += 1;
        let team_belief =
            build_team_belief_from_prior(state, side, &vis, self.config.prior.as_deref());
        let snapshot = build_belief_snapshot(&BeliefSnapshotInput {
            state,
            side,
            decision_kind,
            revision,
            anchors: &self.config.anchors,
            visibility: &vis,
            enemy_model: Some(self.tracker.enemy_model()),
            team_belief: team_belief.as_ref(),
            intent: None,
        });
        // 决策点种子只由公开事实 + 对局基础种子派生（不含隐藏真值指纹；ADR-487 D2.2）。
        let public_seed = public_job_decision_seed(state, side, &vis, decision_kind, revision);
        let decision_seed =
            manifest::fnv1a64(format!("style_belief/v1:{base_seed}:{public_seed:016x}").as_bytes());
        let world_set = sample_belief_worlds(
            &snapshot,
            decision_seed,
            Some(self.config.domain.as_ref()),
            self.config.prior.as_deref(),
            &self.config.world,
        );
        if let Some(reason) = world_set.fallback_reason.clone() {
            self.record_fallback(&reason);
            return Err(reason);
        }
        if world_set.worlds.is_empty() {
            self.record_fallback("no_worlds_sampled");
            return Err("no_worlds_sampled".to_string());
        }
        let weight_sum: f64 = world_set
            .worlds
            .iter()
            .map(|w| w.weight)
            .filter(|w| w.is_finite() && *w > 0.0)
            .sum();
        if weight_sum <= 0.0 {
            self.record_fallback("zero_world_weight");
            return Err("zero_world_weight".to_string());
        }
        self.stats.worlds_total += world_set.worlds.len() as u64;
        self.stats.effective_worlds_sum += world_set.effective_worlds;
        if world_set.worlds.len() > 1 {
            self.stats.multi_world_decisions += 1;
        }
        let weights: Vec<f64> = world_set
            .worlds
            .iter()
            .map(|w| {
                if w.weight.is_finite() && w.weight > 0.0 {
                    w.weight / weight_sum
                } else {
                    0.0
                }
            })
            .collect();
        let masked: Vec<BattleState> = world_set
            .worlds
            .iter()
            .map(|w| materialize_world_state(state, side, w, self.config.domain.as_ref()))
            .collect();
        Ok(PreparedWorlds {
            worlds: world_set.worlds,
            weights,
            masked,
            decision_seed,
            effective_worlds: world_set.effective_worlds,
        })
    }
}

/// 风格行动体：MCTS 根层 Q + 局面画像分项 → 按风格选动作。
///
/// 默认单世界 MCTS（种子态固定迭代预算）搜索根层；`QStats` 的 mean/low/high 同值。
/// 通过 [`Self::with_belief`] 挂载 observed/belief 配置后，改为每次决策从公开观测采样
/// K 个信念世界：总预算跨 K 世界均分，动作 Q 取世界加权 mean/下尾/上尾，画像特征取
/// 世界加权平均；采样失败显式回退单世界并记录原因。
/// 画像不可用（如强制换人暂停）或动作无画像特征时回退到 Q 最高动作。
pub struct StyleAgent {
    pub style: StyleKind,
    /// 画像分项权重（默认为 `StyleWeights::calibrated_v3(style)`；可用 `with_weights` 注入实验值）。
    pub weights: StyleWeights,
    /// false = 纯 Q 对照（与风格机体同一条 MCTS 搜索路径，仅选动作时忽略画像分项）。
    pub profile_aware: bool,
    pub iterations: u32,
    rollout_turns: u32,
    type_resolver: TypeEffectivenessResolverFn,
    mcts: MctsAgent,
    /// 搜索 rollout 的对手采样假设（默认 random；CLI 可切 aggressive/conservative）。
    opponent_sampler_kind: OpponentSamplerKind,
    base_seed: u64,
    belief: Option<StyleBeliefRuntime>,
    /// 是否采集决策轨迹（默认关闭；开启后每次决策追加一条 `StyleDecisionTrace`）。
    trace_enabled: bool,
    traces: Vec<StyleDecisionTrace>,
}

impl StyleAgent {
    pub fn new(
        style: StyleKind,
        type_resolver: TypeEffectivenessResolverFn,
        iterations: u32,
        rollout_turns: u32,
        seed: u64,
    ) -> Self {
        let mut mcts = MctsAgent::new(
            Box::new(RandomOpponentSampler::new()),
            Some(Box::new(HeuristicRolloutPolicy::new(type_resolver))),
            0,
            rollout_turns.max(1),
            type_resolver,
        )
        .with_seed(seed)
        .without_frontier_heuristics();
        mcts.seeded_iteration_budget = iterations.max(1);
        Self {
            style,
            weights: StyleWeights::prototype(style),
            profile_aware: true,
            iterations: iterations.max(1),
            rollout_turns: rollout_turns.max(1),
            type_resolver,
            mcts,
            opponent_sampler_kind: OpponentSamplerKind::Random,
            base_seed: seed,
            belief: None,
            trace_enabled: false,
            traces: Vec::new(),
        }
    }

    /// 设置搜索 rollout 的对手采样假设（默认 `Random`；单世界与 belief 世界统一生效）。
    pub fn with_opponent_sampler(mut self, kind: OpponentSamplerKind) -> Self {
        self.opponent_sampler_kind = kind;
        self.mcts.opponent_sampler = kind.build(self.type_resolver);
        self
    }

    /// 纯 Q 对照：与风格机体共用 `search_with_stats_for_display` 搜索路径与预算，
    /// 选动作时只取 Q 最高（不看局面画像分项）——用于隔离画像分项的净效果。
    pub fn new_q_only(
        type_resolver: TypeEffectivenessResolverFn,
        iterations: u32,
        rollout_turns: u32,
        seed: u64,
    ) -> Self {
        let mut a = Self::new(
            StyleKind::Balanced,
            type_resolver,
            iterations,
            rollout_turns,
            seed,
        );
        a.profile_aware = false;
        a
    }

    /// 挂载 observed/belief 多世界配置（ADR-487 同源采样/观测链路）。
    pub fn with_belief(mut self, mut config: StyleBeliefConfig) -> Self {
        if !(config.q_tail_alpha.is_finite()
            && config.q_tail_alpha > 0.0
            && config.q_tail_alpha <= 0.5)
        {
            config.q_tail_alpha = 0.3;
        }
        let tracker = BeliefObservationTracker::new(config.visibility_policy);
        self.belief = Some(StyleBeliefRuntime {
            config,
            tracker,
            call_counter: 0,
            stats: StyleBeliefStats::default(),
            last_fallback_reason: None,
        });
        self
    }

    /// 注入校准后的画像权重（保留风格 Q 基准 mean/low/high 不变）。
    pub fn with_weights(mut self, weights: StyleWeights) -> Self {
        self.weights = weights;
        self
    }

    /// 开启决策轨迹采集（默认关闭；关闭时零额外开销）。
    pub fn with_trace(mut self) -> Self {
        self.trace_enabled = true;
        self
    }

    pub fn trace_enabled(&self) -> bool {
        self.trace_enabled
    }

    /// 取走已采集的决策轨迹（由调用方在每局/每阶段 drain）。
    pub fn take_traces(&mut self) -> Vec<StyleDecisionTrace> {
        std::mem::take(&mut self.traces)
    }

    fn score(&self, q: QStats, f: &StyleActionFeatures) -> f64 {
        style_score_with_weights(self.style, &self.weights, q, f)
    }

    pub fn set_seed(&mut self, seed: u64) {
        self.base_seed = seed;
        self.mcts.set_seed(Some(seed));
    }

    /// 公开动作类型观测（仅信念模式消费；进 EnemyModel 倾向账本）。
    pub fn observe_opponent_action(&mut self, action: &BattleAction) {
        if let Some(rt) = self.belief.as_mut() {
            rt.tracker.observe_opponent_action(action);
        }
    }

    /// 公开施放观测（对手在 `slot` 的 `face_index` 号位施放 `skill_name`）。
    pub fn observe_opponent_cast(&mut self, slot: usize, face_index: usize, skill_name: &str) {
        if let Some(rt) = self.belief.as_mut() {
            rt.tracker.observe_cast(slot, face_index, skill_name);
        }
    }

    pub fn belief_stats(&self) -> Option<&StyleBeliefStats> {
        self.belief.as_ref().map(|rt| &rt.stats)
    }

    /// 强制换人槽位选择（仅画像启用时生效；纯 Q 对照返回 None 走历史默认）。
    pub fn choose_forced_switch(
        &mut self,
        state: &BattleState,
        side: usize,
        alive_indices: &[usize],
    ) -> Option<usize> {
        self.choose_forced_switch_with_resume(state, side, alive_indices, None)
    }

    /// 同 [`Self::choose_forced_switch`]，额外接收被打断回合的原始动作对（runner 暂停恢复
    /// 语义，ADR-244 D4②）。`resume` 仅用于轨迹采集时对强制换人候选做带恢复的根层搜索
    /// （与 style_probe 冻结导出口径一致）；未开启轨迹时与旧行为完全等价。
    pub fn choose_forced_switch_with_resume(
        &mut self,
        state: &BattleState,
        side: usize,
        alive_indices: &[usize],
        resume: Option<&(BattleAction, BattleAction)>,
    ) -> Option<usize> {
        if !self.profile_aware || alive_indices.is_empty() {
            return None;
        }
        if self.belief.is_some() {
            match self.choose_forced_switch_belief(state, side, alive_indices, resume) {
                Ok(slot) => return slot,
                // 采样/搜索失败已登记 fallback；退回旧单世界画像选择（与 ADR-487 D2.7 回退语义一致）。
                Err(()) => {}
            }
        }
        self.choose_forced_switch_single(state, side, alive_indices)
    }

    fn choose_forced_switch_single(
        &mut self,
        state: &BattleState,
        side: usize,
        alive_indices: &[usize],
    ) -> Option<usize> {
        let engine = BattleEngine::new(None, None, self.type_resolver);
        let profile = build_position_profile(state, side, &engine)?;
        let mut best: Option<(f64, usize)> = None;
        for &slot in alive_indices {
            let aid = format!("switch_pet:{slot}");
            let Some(f) =
                StyleActionFeatures::for_action(state, side, &engine, Some(&profile), &aid)
            else {
                continue;
            };
            let score = self.score(QStats::single(0.0), &f);
            let better = match best {
                None => true,
                Some((bs, bslot)) => score.total_cmp(&bs).is_gt() || (score == bs && slot < bslot),
            };
            if better {
                best = Some((score, slot));
            }
        }
        if self.trace_enabled {
            let actions = LegalActionGenerator.generate_actions(state, side);
            let rows = actions
                .iter()
                .map(|action| {
                    let aid = action_id_for(action);
                    let features = StyleActionFeatures::for_action(
                        state,
                        side,
                        &engine,
                        Some(&profile),
                        &aid,
                    );
                    StyleTraceAction {
                        action_id: aid,
                        q: None,
                        features,
                    }
                })
                .collect();
            let fallback_reason = self
                .belief
                .as_ref()
                .and_then(|rt| rt.last_fallback_reason.clone());
            let visibility = self.belief.as_ref().map(|rt| rt.tracker.visibility());
            self.traces.push(StyleDecisionTrace {
                kind: "forced_switch",
                side,
                turn: state.turn,
                state: state.clone(),
                visibility,
                actions,
                rows,
                value_target: None,
                world_weights: vec![1.0],
                effective_worlds: 1.0,
                search_failed_worlds: 0,
                fallback_reason,
            });
        }
        best.map(|(_, slot)| slot)
    }

    fn choose_forced_switch_belief(
        &mut self,
        state: &BattleState,
        side: usize,
        alive_indices: &[usize],
        resume: Option<&(BattleAction, BattleAction)>,
    ) -> Result<Option<usize>, ()> {
        let prepared = match self.belief.as_mut().ok_or(())?.prepare(
            state,
            side,
            DecisionKind::ForcedSwitch,
            self.base_seed,
        ) {
            Ok(p) => p,
            Err(_) => return Err(()),
        };
        let engine = BattleEngine::new(None, None, self.type_resolver);
        let profiles: Vec<Option<PositionProfile>> = prepared
            .masked
            .iter()
            .map(|m| build_position_profile(m, side, &engine))
            .collect();
        let mut best: Option<(f64, usize)> = None;
        for &slot in alive_indices {
            let aid = format!("switch_pet:{slot}");
            let Some(f) = aggregate_action_features(
                &prepared.masked,
                side,
                &engine,
                &profiles,
                &prepared.weights,
                &aid,
            ) else {
                continue;
            };
            let score = self.score(QStats::single(0.0), &f);
            let better = match best {
                None => true,
                Some((bs, bslot)) => score.total_cmp(&bs).is_gt() || (score == bs && slot < bslot),
            };
            if better {
                best = Some((score, slot));
            }
        }
        match best {
            Some((_, slot)) => {
                if self.trace_enabled {
                    self.push_forced_switch_belief_trace(
                        state, side, &prepared, &engine, &profiles, resume,
                    );
                }
                Ok(Some(slot))
            }
            None => {
                if let Some(rt) = self.belief.as_mut() {
                    rt.record_fallback("forced_switch_no_feature");
                }
                Err(())
            }
        }
    }

    /// 强制换人轨迹（belief 模式）：选人已由特征打分决定，此处只为 teacher 标签补充候选 Q/基线。
    /// 有 `resume` 时对 K 世界各跑一次带恢复的根层搜索（与 style_probe 冻结导出同口径）；
    /// 无 `resume`（如回合开始前特性致死暂停）时 Q/基线留空，导出侧按兜底处理并计数。
    fn push_forced_switch_belief_trace(
        &mut self,
        state: &BattleState,
        side: usize,
        prepared: &PreparedWorlds,
        engine: &BattleEngine,
        profiles: &[Option<PositionProfile>],
        resume: Option<&(BattleAction, BattleAction)>,
    ) {
        let tail_alpha = self
            .belief
            .as_ref()
            .map(|rt| rt.config.q_tail_alpha)
            .unwrap_or(0.3);
        let k = prepared.worlds.len();
        let mut baselines: Vec<Option<f64>> = Vec::with_capacity(k);
        let mut per_world_q: Vec<BTreeMap<String, f64>> = Vec::with_capacity(k);
        let mut search_failed_worlds = 0u32;
        if resume.is_some() {
            let world_iters = split_budget(self.iterations, k.max(1));
            for (i, world) in prepared.worlds.iter().enumerate() {
                let masked = &prepared.masked[i];
                let world_seed = manifest::fnv1a64(
                    format!(
                        "style_belief_forced_world:{:016x}:{}",
                        prepared.decision_seed, world.world_index
                    )
                    .as_bytes(),
                );
                let mut agent = MctsAgent::new(
                    self.opponent_sampler_kind.build(self.type_resolver),
                    Some(Box::new(HeuristicRolloutPolicy::new(self.type_resolver))),
                    0,
                    self.rollout_turns,
                    self.type_resolver,
                )
                .with_seed(world_seed)
                .without_frontier_heuristics();
                agent.seeded_iteration_budget = world_iters[i].max(1);
                match agent.search_with_stats_for_display_with_resume(
                    masked,
                    side,
                    resume.cloned(),
                ) {
                    Some((stats, baseline)) => {
                        let mut map = BTreeMap::new();
                        for (action, st) in &stats {
                            if st.visits == 0 {
                                continue;
                            }
                            map.insert(action_id_for(action), st.total_reward / f64::from(st.visits));
                        }
                        per_world_q.push(map);
                        baselines.push(baseline);
                    }
                    None => {
                        search_failed_worlds += 1;
                        per_world_q.push(BTreeMap::new());
                        baselines.push(None);
                    }
                }
            }
        } else {
            for _ in 0..k {
                per_world_q.push(BTreeMap::new());
                baselines.push(None);
            }
        }
        let actions = LegalActionGenerator.generate_actions(state, side);
        let mut q_by_id: HashMap<String, QStats> = HashMap::new();
        for action in &actions {
            let aid = action_id_for(action);
            let mut pairs: Vec<(f64, f64)> = Vec::new();
            for (i, map) in per_world_q.iter().enumerate() {
                if let Some(q) = map.get(&aid) {
                    pairs.push((*q, prepared.weights.get(i).copied().unwrap_or(0.0)));
                }
            }
            if let Some(qstats) = summarize_q(&pairs, tail_alpha) {
                q_by_id.insert(aid, qstats);
            }
        }
        let rows = actions
            .iter()
            .map(|action| {
                let aid = action_id_for(action);
                let features = aggregate_action_features(
                    &prepared.masked,
                    side,
                    engine,
                    profiles,
                    &prepared.weights,
                    &aid,
                );
                StyleTraceAction {
                    q: q_by_id.get(&aid).copied(),
                    features,
                    action_id: aid,
                }
            })
            .collect();
        let visibility = self.belief.as_ref().map(|rt| rt.tracker.visibility());
        let value_target = weighted_value_target(&baselines, &prepared.weights);
        self.traces.push(StyleDecisionTrace {
            kind: "forced_switch",
            side,
            turn: state.turn,
            state: state.clone(),
            visibility,
            actions,
            rows,
            value_target,
            world_weights: prepared.weights.clone(),
            effective_worlds: prepared.effective_worlds,
            search_failed_worlds,
            fallback_reason: None,
        });
    }

    pub fn search(&mut self, state: &BattleState, side_idx: usize) -> Option<BattleAction> {
        if self.belief.is_some() {
            if let Some(action) = self.search_belief(state, side_idx) {
                return Some(action);
            }
            // 采样/搜索失败已在 belief 路径登记原因；按 ADR-487 D2.7 回退单世界旧行为。
        }
        self.search_single_world(state, side_idx)
    }

    fn search_single_world(&mut self, state: &BattleState, side_idx: usize) -> Option<BattleAction> {
        let (stats, baseline) = self.mcts.search_with_stats_for_display(state, side_idx)?;
        let chosen = if stats.is_empty() {
            self.mcts.search(state, side_idx)
        } else {
            let engine = BattleEngine::new(None, None, self.type_resolver);
            let profile = if self.profile_aware {
                build_position_profile(state, side_idx, &engine)
            } else {
                None
            };
            let mut best: Option<(f64, f64, String, BattleAction)> = None;
            for (action, st) in &stats {
                if st.visits == 0 {
                    continue;
                }
                let q = st.total_reward / f64::from(st.visits);
                let aid = action_id_for(action);
                let score = if self.profile_aware {
                    match StyleActionFeatures::for_action(
                        state,
                        side_idx,
                        &engine,
                        profile.as_ref(),
                        &aid,
                    ) {
                        Some(f) => self.score(QStats::single(q), &f),
                        None => q,
                    }
                } else {
                    q
                };
                let better = match &best {
                    None => true,
                    Some((bs, bq, bid, _)) => {
                        score.total_cmp(bs).is_gt()
                            || (score == *bs
                                && (q.total_cmp(bq).is_gt() || (q == *bq && aid < *bid)))
                    }
                };
                if better {
                    best = Some((score, q, aid, action.clone()));
                }
            }
            best.map(|b| b.3)
                .or_else(|| self.mcts.search(state, side_idx))
        };
        if self.trace_enabled {
            let engine = BattleEngine::new(None, None, self.type_resolver);
            let profile = if self.profile_aware {
                build_position_profile(state, side_idx, &engine)
            } else {
                None
            };
            let actions = LegalActionGenerator.generate_actions(state, side_idx);
            let q_by_id: HashMap<String, f64> = stats
                .iter()
                .filter(|(_, st)| st.visits > 0)
                .map(|(action, st)| {
                    (
                        action_id_for(action),
                        st.total_reward / f64::from(st.visits),
                    )
                })
                .collect();
            let rows = actions
                .iter()
                .map(|action| {
                    let aid = action_id_for(action);
                    let q = q_by_id.get(&aid).copied().map(QStats::single);
                    let features = if self.profile_aware {
                        StyleActionFeatures::for_action(
                            state,
                            side_idx,
                            &engine,
                            profile.as_ref(),
                            &aid,
                        )
                    } else {
                        None
                    };
                    StyleTraceAction {
                        action_id: aid,
                        q,
                        features,
                    }
                })
                .collect();
            let fallback_reason = self
                .belief
                .as_ref()
                .and_then(|rt| rt.last_fallback_reason.clone());
            let visibility = self.belief.as_ref().map(|rt| rt.tracker.visibility());
            self.traces.push(StyleDecisionTrace {
                kind: "action_selection",
                side: side_idx,
                turn: state.turn,
                state: state.clone(),
                visibility,
                actions,
                rows,
                value_target: weighted_value_target(&[baseline], &[1.0]),
                world_weights: vec![1.0],
                effective_worlds: 1.0,
                search_failed_worlds: 0,
                fallback_reason,
            });
        }
        chosen
    }

    fn search_belief(&mut self, state: &BattleState, side_idx: usize) -> Option<BattleAction> {
        let decision_kind = decision_kind_for(state, side_idx);
        let prepared = {
            let rt = self.belief.as_mut()?;
            match rt.prepare(state, side_idx, decision_kind, self.base_seed) {
                Ok(p) => p,
                Err(_) => return None,
            }
        };
        let tail_alpha = self
            .belief
            .as_ref()
            .map(|rt| rt.config.q_tail_alpha)
            .unwrap_or(0.3);
        let engine = BattleEngine::new(None, None, self.type_resolver);
        let k = prepared.worlds.len();
        let world_iters = split_budget(self.iterations, k);
        let mut per_world: Vec<BTreeMap<String, (BattleAction, f64, u32)>> = Vec::with_capacity(k);
        let mut profiles: Vec<Option<PositionProfile>> = Vec::with_capacity(k);
        let mut baselines: Vec<Option<f64>> = Vec::with_capacity(k);
        let mut world_failed = 0u64;
        for (i, world) in prepared.worlds.iter().enumerate() {
            let masked = &prepared.masked[i];
            let world_seed = manifest::fnv1a64(
                format!(
                    "style_belief_world:{:016x}:{}",
                    prepared.decision_seed, world.world_index
                )
                .as_bytes(),
            );
            let mut agent = MctsAgent::new(
                self.opponent_sampler_kind.build(self.type_resolver),
                Some(Box::new(HeuristicRolloutPolicy::new(self.type_resolver))),
                0,
                self.rollout_turns,
                self.type_resolver,
            )
            .with_seed(world_seed)
            .without_frontier_heuristics();
            agent.seeded_iteration_budget = world_iters[i].max(1);
            let mut map: BTreeMap<String, (BattleAction, f64, u32)> = BTreeMap::new();
            if let Some((stats, baseline)) = agent.search_with_stats_for_display(masked, side_idx)
            {
                for (action, st) in &stats {
                    if st.visits == 0 {
                        continue;
                    }
                    let id = action_id_for(action);
                    let q = st.total_reward / f64::from(st.visits);
                    map.insert(id, (action.clone(), q, st.visits));
                }
                baselines.push(baseline);
            } else {
                world_failed += 1;
                baselines.push(None);
            }
            per_world.push(map);
            profiles.push(if self.profile_aware {
                build_position_profile(masked, side_idx, &engine)
            } else {
                None
            });
        }
        if world_failed > 0 {
            if let Some(rt) = self.belief.as_mut() {
                rt.stats.search_failed_worlds += world_failed;
            }
        }

        let mut action_by_id: BTreeMap<String, BattleAction> = BTreeMap::new();
        for map in &per_world {
            for (id, (action, _, _)) in map {
                action_by_id
                    .entry(id.clone())
                    .or_insert_with(|| action.clone());
            }
        }
        if action_by_id.is_empty() {
            if let Some(rt) = self.belief.as_mut() {
                rt.record_fallback("all_world_search_empty");
            }
            return None;
        }

        let mut best: Option<(f64, f64, String, BattleAction)> = None;
        for (aid, action) in &action_by_id {
            let mut q_pairs: Vec<(f64, f64)> = Vec::new();
            for (i, map) in per_world.iter().enumerate() {
                if let Some((_, q, _)) = map.get(aid) {
                    q_pairs.push((*q, prepared.weights[i]));
                }
            }
            let Some(qstats) = summarize_q(&q_pairs, tail_alpha) else {
                continue;
            };
            let q_mean = qstats.mean;
            let score = if self.profile_aware {
                match aggregate_action_features(
                    &prepared.masked,
                    side_idx,
                    &engine,
                    &profiles,
                    &prepared.weights,
                    aid,
                ) {
                    Some(f) => self.score(qstats, &f),
                    None => q_mean,
                }
            } else {
                q_mean
            };
            let better = match &best {
                None => true,
                Some((bs, bq, bid, _)) => {
                    score.total_cmp(bs).is_gt()
                        || (score == *bs
                            && (q_mean.total_cmp(bq).is_gt()
                                || (q_mean == *bq && aid.as_str() < bid.as_str())))
                }
            };
            if better {
                best = Some((score, q_mean, aid.clone(), action.clone()));
            }
        }
        let chosen = best.map(|b| b.3);
        if self.trace_enabled && chosen.is_some() {
            let actions = LegalActionGenerator.generate_actions(state, side_idx);
            let mut q_by_id: HashMap<String, QStats> = HashMap::new();
            for action in &actions {
                let aid = action_id_for(action);
                let mut pairs: Vec<(f64, f64)> = Vec::new();
                for (i, map) in per_world.iter().enumerate() {
                    if let Some((_, q, _)) = map.get(&aid) {
                        pairs.push((*q, prepared.weights.get(i).copied().unwrap_or(0.0)));
                    }
                }
                if let Some(qstats) = summarize_q(&pairs, tail_alpha) {
                    q_by_id.insert(aid, qstats);
                }
            }
            let rows = actions
                .iter()
                .map(|action| {
                    let aid = action_id_for(action);
                    let features = if self.profile_aware {
                        aggregate_action_features(
                            &prepared.masked,
                            side_idx,
                            &engine,
                            &profiles,
                            &prepared.weights,
                            &aid,
                        )
                    } else {
                        None
                    };
                    StyleTraceAction {
                        q: q_by_id.get(&aid).copied(),
                        features,
                        action_id: aid,
                    }
                })
                .collect();
            let visibility = self.belief.as_ref().map(|rt| rt.tracker.visibility());
            let value_target = weighted_value_target(&baselines, &prepared.weights);
            self.traces.push(StyleDecisionTrace {
                kind: "action_selection",
                side: side_idx,
                turn: state.turn,
                state: state.clone(),
                visibility,
                actions,
                rows,
                value_target,
                world_weights: prepared.weights.clone(),
                effective_worlds: prepared.effective_worlds,
                search_failed_worlds: world_failed as u32,
                fallback_reason: None,
            });
        }
        chosen
    }
}

fn decision_kind_for(state: &BattleState, side_idx: usize) -> DecisionKind {
    match pending_choice(state) {
        Some((side, _)) if side == side_idx => DecisionKind::ForcedSwitch,
        _ => DecisionKind::ActionSelection,
    }
}

fn split_budget(total: u32, k: usize) -> Vec<u32> {
    let k = k.max(1);
    let base = total / k as u32;
    let rem = total % k as u32;
    (0..k)
        .map(|i| base + if (i as u32) < rem { 1 } else { 0 })
        .collect()
}

/// 多世界动作 Q 聚合：权重在该动作有统计的世界内重新归一；mean=加权均值，
/// low/high=加权上下尾均值（尾权重 `alpha`，单世界三者同值）。
fn summarize_q(pairs: &[(f64, f64)], alpha: f64) -> Option<QStats> {
    let mut norm: Vec<(f64, f64)> = pairs
        .iter()
        .filter(|(q, w)| q.is_finite() && w.is_finite() && *w > 0.0)
        .copied()
        .collect();
    if norm.is_empty() {
        return None;
    }
    let w_sum: f64 = norm.iter().map(|(_, w)| *w).sum();
    if w_sum <= 0.0 {
        return None;
    }
    for (_, w) in &mut norm {
        *w /= w_sum;
    }
    if norm.len() == 1 {
        return Some(QStats::single(norm[0].0));
    }
    let mean = norm.iter().map(|(q, w)| q * w).sum::<f64>();
    norm.sort_by(|a, b| a.0.total_cmp(&b.0));
    let low = weighted_tail(&norm, alpha, true).unwrap_or(mean);
    let high = weighted_tail(&norm, alpha, false).unwrap_or(mean);
    Some(QStats { mean, low, high })
}

/// 世界加权 MCTS 根基线（value_target；无有效基线 = None，导出侧按 0.5 兜底并计数）。
fn weighted_value_target(baselines: &[Option<f64>], weights: &[f64]) -> Option<f64> {
    let mut b_w = 0.0;
    let mut b_v = 0.0;
    for (i, baseline) in baselines.iter().enumerate() {
        let Some(v) = baseline else { continue };
        let w = weights.get(i).copied().unwrap_or(0.0);
        if w.is_finite() && w > 0.0 && v.is_finite() {
            b_w += w;
            b_v += w * v;
        }
    }
    if b_w > 0.0 {
        Some((b_v / b_w).clamp(0.0, 1.0))
    } else {
        None
    }
}

/// 加权尾部均值：lower=true 取最小 alpha 权重部分；否则取最大 alpha 权重部分（输入已按 Q 升序）。
fn weighted_tail(sorted_asc: &[(f64, f64)], alpha: f64, lower: bool) -> Option<f64> {
    let total_w: f64 = sorted_asc.iter().map(|(_, p)| *p).sum();
    if total_w <= 0.0 {
        return None;
    }
    let target = total_w * alpha.clamp(1e-9, 0.5);
    let iter: Vec<(f64, f64)> = if lower {
        sorted_asc.to_vec()
    } else {
        sorted_asc.iter().rev().copied().collect()
    };
    let mut acc_w = 0.0;
    let mut acc_q = 0.0;
    for (q, p) in iter {
        if p <= 0.0 {
            continue;
        }
        let take = p.min(target - acc_w);
        if take <= 0.0 {
            break;
        }
        acc_q += q * take;
        acc_w += take;
        if acc_w >= target - 1e-12 {
            break;
        }
    }
    if acc_w <= 0.0 {
        None
    } else {
        Some(acc_q / acc_w)
    }
}

/// 逐世界动作特征加权聚合（仅在画像可算且特征可取的世界加权）。
/// 公开供 `style_probe` 离线特征导出/权重校准复用（与 StyleAgent 同口径）。
pub fn aggregate_action_features(
    masked: &[BattleState],
    side: usize,
    engine: &BattleEngine,
    profiles: &[Option<PositionProfile>],
    weights: &[f64],
    action_id: &str,
) -> Option<StyleActionFeatures> {
    let mut parts: Vec<(StyleActionFeatures, f64)> = Vec::new();
    for (i, profile) in profiles.iter().enumerate() {
        let Some(profile) = profile.as_ref() else {
            continue;
        };
        let Some(f) =
            StyleActionFeatures::for_action(&masked[i], side, engine, Some(profile), action_id)
        else {
            continue;
        };
        let w = weights.get(i).copied().unwrap_or(0.0);
        if w.is_finite() && w > 0.0 {
            parts.push((f, w));
        }
    }
    aggregate_features(&parts)
}

fn aggregate_features(parts: &[(StyleActionFeatures, f64)]) -> Option<StyleActionFeatures> {
    let w_sum: f64 = parts
        .iter()
        .filter(|(_, w)| w.is_finite() && *w > 0.0)
        .map(|(_, w)| *w)
        .sum();
    if w_sum <= 0.0 {
        return None;
    }
    let accent = |get: fn(&StyleActionFeatures) -> f64| -> f64 {
        parts
            .iter()
            .filter(|(_, w)| w.is_finite() && *w > 0.0)
            .map(|(f, w)| get(f) * w)
            .sum::<f64>()
            / w_sum
    };
    let is_switch = parts
        .iter()
        .find(|(_, w)| w.is_finite() && *w > 0.0)
        .map(|(f, _)| f.is_switch)?;
    Some(StyleActionFeatures {
        verdict: accent(|f| f.verdict),
        ko_now: clamp01(accent(|f| f.ko_now)),
        safe: clamp01(accent(|f| f.safe)),
        incoming: clamp01(accent(|f| f.incoming)),
        attack_now: clamp01(accent(|f| f.attack_now)),
        trade: accent(|f| f.trade).clamp(-1.0, 1.0),
        ds: clamp01(accent(|f| f.ds)),
        is_switch,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use battle_ai::perception::belief::world_sampler::FormDomain;
    use battle_core::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
    use battle_core::models::battle_skill_spec::BattleSkillSpec;
    use battle_core::models::battle_state::BattleSide;
    use battle_core::models::pet_battle_state::PetBattleState;

    #[test]
    fn parse_style_kind_accepts_ascii_and_chinese() {
        assert_eq!(StyleKind::parse("balanced"), Some(StyleKind::Balanced));
        assert_eq!(StyleKind::parse("保守"), Some(StyleKind::Conservative));
        assert_eq!(StyleKind::parse("AGGRESSIVE"), Some(StyleKind::Aggressive));
        assert_eq!(StyleKind::parse("x"), None);
    }

    #[test]
    fn action_id_parsers_handle_suffixes() {
        assert_eq!(switch_slot("switch_pet:3"), Some(3));
        assert_eq!(switch_slot("switch_pet:3+resonance"), Some(3));
        assert_eq!(switch_slot("use_skill:3"), None);
        assert_eq!(plain_skill_index("use_skill:2"), Some(2));
        assert_eq!(plain_skill_index("use_skill:2+resonance"), None);
        assert_eq!(plain_skill_index("use_skill:2:light"), None);
        assert_eq!(plain_skill_index("resonance_only"), None);
    }

    #[test]
    fn style_weights_prefer_expected_behaviors() {
        let base = QStats {
            mean: 0.5,
            low: 0.4,
            high: 0.6,
        };
        let safe_stay = StyleActionFeatures {
            verdict: 0.0,
            ko_now: 0.0,
            safe: 1.0,
            incoming: 0.1,
            attack_now: 0.2,
            trade: 0.0,
            ds: 0.0,
            is_switch: false,
        };
        let risky_switch = StyleActionFeatures {
            verdict: 1.0,
            ko_now: 1.0,
            safe: 0.0,
            incoming: 1.0,
            attack_now: 0.0,
            trade: 0.5,
            ds: 0.9,
            is_switch: true,
        };
        // 保守在同一 Q 下更偏安全留场；激进更偏高上限换人。
        assert!(
            style_score(StyleKind::Conservative, base, &safe_stay)
                > style_score(StyleKind::Conservative, base, &risky_switch)
        );
        assert!(
            style_score(StyleKind::Aggressive, base, &risky_switch)
                > style_score(StyleKind::Aggressive, base, &safe_stay)
        );
    }

    #[test]
    fn summarize_q_weighted_mean_and_tails_are_ordered() {
        let q = summarize_q(&[(0.2, 1.0), (0.5, 1.0), (0.8, 1.0)], 0.3).unwrap();
        assert!((q.mean - 0.5).abs() < 1e-12);
        assert!((q.low - 0.2).abs() < 1e-12, "alpha=0.3 应覆盖最差世界");
        assert!((q.high - 0.8).abs() < 1e-12, "alpha=0.3 应覆盖最好世界");
        let single = summarize_q(&[(0.42, 1.0)], 0.3).unwrap();
        assert_eq!(single, QStats::single(0.42));
        // 权重集中在高 Q 世界时均值应靠近高 Q；无有效对返回 None。
        let skewed = summarize_q(&[(0.1, 1.0), (0.9, 3.0)], 0.3).unwrap();
        assert!((skewed.mean - 0.7).abs() < 1e-12);
        assert!(summarize_q(&[(0.1, 0.0)], 0.3).is_none());
    }

    #[test]
    fn aggregate_features_weighted_average() {
        let a = StyleActionFeatures {
            verdict: 1.0,
            ko_now: 1.0,
            safe: 1.0,
            incoming: 0.2,
            attack_now: 0.4,
            trade: 0.5,
            ds: 0.0,
            is_switch: true,
        };
        let b = StyleActionFeatures {
            verdict: -1.0,
            ko_now: 0.0,
            safe: 0.0,
            incoming: 0.8,
            attack_now: 0.0,
            trade: -0.5,
            ds: 1.0,
            is_switch: true,
        };
        let agg = aggregate_features(&[(a, 3.0), (b, 1.0)]).unwrap();
        assert!((agg.verdict - 0.5).abs() < 1e-12);
        assert!((agg.ko_now - 0.75).abs() < 1e-12);
        assert!((agg.incoming - 0.35).abs() < 1e-12);
        assert!((agg.ds - 0.25).abs() < 1e-12);
        assert!(agg.is_switch);
        assert!(aggregate_features(&[]).is_none());
    }

    fn fixture_skill(name: &str, power: i32) -> BattleSkillSpec {
        BattleSkillSpec {
            id: format!("id-{name}"),
            name: name.to_string(),
            power,
            r#type: "normal".to_string(),
            category: if power > 0 {
                "physical".into()
            } else {
                "status".into()
            },
            energy_cost: 1,
            ..Default::default()
        }
    }

    fn fixture_pet(name: &str, id: i32, skills: &[&str]) -> PetBattleState {
        let stats = PetStatsSpec {
            hp: 200,
            attack: 80,
            magic_attack: 80,
            defense: 80,
            magic_defense: 80,
            speed: 100,
        };
        let spec = BattlePetSpec {
            id: format!("fixture_pet_{id}"),
            name: name.to_string(),
            types: vec!["normal".to_string()],
            level: 60,
            stats,
            base_stats: stats,
            skills: skills.iter().map(|s| fixture_skill(s, 60)).collect(),
            ..Default::default()
        };
        PetBattleState::new(spec, id, 200, 10, 10)
    }

    fn fixture_state() -> BattleState {
        let side0 = BattleSide {
            pets: vec![
                fixture_pet(
                    "fixture_ao",
                    0,
                    &["fixture_qi", "fixture_shou", "fixture_hui", "fixture_po"],
                ),
                fixture_pet(
                    "fixture_ao2",
                    1,
                    &["fixture_qi", "fixture_shou", "fixture_hui", "fixture_po"],
                ),
            ],
            current_idx: 0,
            lives: 4,
            ..Default::default()
        };
        let side1 = BattleSide {
            pets: vec![
                fixture_pet(
                    "fixture_enemy_a",
                    2,
                    &["fixture_qi", "fixture_shou", "fixture_hui", "fixture_po"],
                ),
                fixture_pet(
                    "fixture_enemy_b",
                    3,
                    &["fixture_qi", "fixture_shou", "fixture_hui", "fixture_po"],
                ),
            ],
            current_idx: 0,
            lives: 4,
            ..Default::default()
        };
        BattleState::new(vec![side0, side1])
    }

    fn fixture_domain() -> BeliefWorldDomain {
        let names = [
            "fixture_ao",
            "fixture_ao2",
            "fixture_enemy_a",
            "fixture_enemy_b",
        ];
        let skill_names = ["fixture_qi", "fixture_shou", "fixture_hui", "fixture_po"];
        let mut forms = BTreeMap::new();
        let mut by_species = BTreeMap::new();
        for (i, name) in names.iter().enumerate() {
            let uid = format!("uid-{i}");
            forms.insert(
                uid.clone(),
                FormDomain {
                    form_uid: uid.clone(),
                    species: (*name).to_string(),
                    base_stats: [80, 80, 80, 80, 80, 80],
                    types: vec!["normal".to_string()],
                    trait_name: None,
                    trait_candidates: Vec::new(),
                    learnable_skills: skill_names.iter().map(|s| s.to_string()).collect(),
                    initial_energy: 10,
                    energy_cap: 10,
                    initial_hp_percent: 1.0,
                },
            );
            by_species.insert((*name).to_string(), uid);
        }
        let skills = skill_names
            .iter()
            .enumerate()
            .map(|(i, n)| {
                let p = if i == 0 {
                    60
                } else if i == 1 {
                    0
                } else {
                    50
                };
                ((*n).to_string(), fixture_skill(n, p))
            })
            .collect();
        BeliefWorldDomain {
            version: "fixture-domain-v1".to_string(),
            forms,
            by_species,
            skills,
        }
    }

    fn fixture_belief_cfg(k: u32) -> StyleBeliefConfig {
        StyleBeliefConfig {
            domain: Arc::new(fixture_domain()),
            prior: None,
            anchors: VersionAnchors {
                engine_rev: "test".into(),
                rules_hash: "test".into(),
                db_hash: "test".into(),
                prior_version: None,
                calibration_version: None,
            },
            world: BeliefWorldConfig {
                k,
                ..Default::default()
            },
            visibility_policy: BeliefVisibilityPolicy::ProtocolRoster,
            q_tail_alpha: 0.3,
        }
    }

    #[test]
    fn belief_world_style_agent_runs_and_counts_worlds() {
        let state = fixture_state();
        let resolver = crate::runner::default_type_resolver;
        let mut agent = StyleAgent::new(StyleKind::Balanced, resolver, 4, 6, 123)
            .with_belief(fixture_belief_cfg(2));
        let action = agent.search(&state, 0).expect("belief style 应产出动作");
        let stats = agent.belief_stats().expect("belief stats").clone();
        assert_eq!(stats.decisions, 1);
        assert_eq!(stats.fallbacks, 0, "合法域下不应回退: {:?}", stats);
        assert_eq!(stats.worlds_total, 2);
        assert_eq!(stats.multi_world_decisions, 1);
        assert!((stats.mean_worlds() - 2.0).abs() < 1e-12);

        // 同种子双跑确定性。
        let mut again = StyleAgent::new(StyleKind::Balanced, resolver, 4, 6, 123)
            .with_belief(fixture_belief_cfg(2));
        let action2 = again.search(&state, 0).expect("belief style 复跑");
        assert_eq!(action, action2);
        assert_eq!(again.belief_stats().unwrap().worlds_total, 2);

        // K=1 对照：单世界但走同一 belief 采样路径。
        let mut k1 = StyleAgent::new(StyleKind::Balanced, resolver, 4, 6, 123)
            .with_belief(fixture_belief_cfg(1));
        assert!(k1.search(&state, 0).is_some());
        let s1 = k1.belief_stats().unwrap();
        assert_eq!(s1.worlds_total, 1);
        assert_eq!(s1.multi_world_decisions, 0);
        assert_eq!(s1.fallbacks, 0);
    }

    #[test]
    fn belief_world_sampling_ignores_opponent_hidden_truth() {
        // 两个状态仅在敌方后备槽隐藏配置（面板/性格/技能）上不同；公开观测相同。
        let a = fixture_state();
        let mut b = a.clone();
        let bench = &mut b.sides[1].pets[1];
        bench.spec.stats.attack += 60;
        bench.spec.nature_name = Some("速度+ 物攻-".to_string());
        bench.spec.skills.reverse();
        bench.energy = 0;

        let mk_runtime = || {
            let tracker = BeliefObservationTracker::new(BeliefVisibilityPolicy::ProtocolRoster);
            StyleBeliefRuntime {
                config: fixture_belief_cfg(2),
                tracker,
                call_counter: 0,
                stats: StyleBeliefStats::default(),
                last_fallback_reason: None,
            }
        };
        let mut ra = mk_runtime();
        let mut rb = mk_runtime();
        let pa = ra
            .prepare(&a, 0, DecisionKind::ActionSelection, 555)
            .expect("prepare a");
        let pb = rb
            .prepare(&b, 0, DecisionKind::ActionSelection, 555)
            .expect("prepare b");
        assert_eq!(pa.decision_seed, pb.decision_seed);
        assert_eq!(pa.worlds, pb.worlds, "隐藏后备配置不得影响信念世界采样");
        assert_eq!(pa.weights, pb.weights);

        // 端到端：两个隐藏真值不同但公开观测相同的状态应选同一动作。
        let resolver = crate::runner::default_type_resolver;
        let mut aa = StyleAgent::new(StyleKind::Aggressive, resolver, 4, 6, 555)
            .with_belief(fixture_belief_cfg(2));
        let mut ab = StyleAgent::new(StyleKind::Aggressive, resolver, 4, 6, 555)
            .with_belief(fixture_belief_cfg(2));
        assert_eq!(aa.search(&a, 0), ab.search(&b, 0));
    }

    #[test]
    fn belief_world_forced_switch_returns_alive_slot() {
        let mut state = fixture_state();
        state.sides[0].pets[0].fainted = true;
        let resolver = crate::runner::default_type_resolver;
        let mut agent = StyleAgent::new(StyleKind::Conservative, resolver, 4, 6, 77)
            .with_belief(fixture_belief_cfg(2));
        let choice = agent.choose_forced_switch(&state, 0, &[1]);
        assert_eq!(choice, Some(1));
        let stats = agent.belief_stats().unwrap();
        assert_eq!(stats.decisions, 1);
        assert_eq!(stats.fallbacks, 0, "{:?}", stats);
        assert_eq!(stats.worlds_total, 2);
    }

    #[test]
    fn style_weights_prototype_and_override_are_linear() {
        let q = QStats {
            mean: 0.5,
            low: 0.4,
            high: 0.6,
        };
        let f = StyleActionFeatures {
            verdict: 1.0,
            ko_now: 0.5,
            safe: 0.0,
            incoming: 0.4,
            attack_now: 0.3,
            trade: -0.2,
            ds: 0.25,
            is_switch: false,
        };
        for style in [
            StyleKind::Balanced,
            StyleKind::Conservative,
            StyleKind::Aggressive,
        ] {
            let proto = StyleWeights::prototype(style);
            assert_eq!(
                style_score(style, q, &f),
                style_score_with_weights(style, &proto, q, &f)
            );
            let zero = StyleWeights::zero();
            let q_base = match style {
                StyleKind::Balanced => q.mean,
                StyleKind::Conservative => q.low,
                StyleKind::Aggressive => q.high,
            };
            assert_eq!(style_score_with_weights(style, &zero, q, &f), q_base);
        }
        let custom = StyleWeights {
            verdict: 1.0,
            ..StyleWeights::zero()
        };
        assert!(
            (style_score_with_weights(StyleKind::Conservative, &custom, q, &f)
                - (q.low + f.verdict))
                .abs()
                < 1e-12
        );
    }

    #[test]
    fn skill_feature_uses_complete_action_pair() {
        use boundary_common::matchup_profile::preview_skill_action_pair;
        let state = fixture_state();
        let engine = BattleEngine::new(None, None, crate::runner::default_type_resolver);
        let profile = build_position_profile(&state, 0, &engine).expect("profile");
        let pair = preview_skill_action_pair(&state, &engine, 0, 0).expect("pair");
        let f = StyleActionFeatures::for_action(&state, 0, &engine, Some(&profile), "use_skill:0")
            .expect("features");
        assert_eq!(f.verdict, verdict_score(pair.verdict));
        assert_eq!(f.ko_now, if pair.my_ko_now { 1.0 } else { 0.0 });
        assert!((f.incoming - clamp01(pair.incoming_pct_of_current_hp / 100.0)).abs() < 1e-12);
        let expected_my = pair
            .my_strike
            .as_ref()
            .filter(|s| {
                s.usable_now
                    && !(pair.action_order == SpeedOrder::EnemyFirst && pair.enemy_ko_now)
            })
            .map(|s| s.target_current_hp_percent)
            .unwrap_or(0.0);
        assert!((f.attack_now - clamp01(expected_my / 100.0)).abs() < 1e-12);
        assert!(
            (f.trade - ((expected_my - pair.incoming_pct_of_current_hp) / 100.0).clamp(-1.0, 1.0))
                .abs()
                < 1e-12
        );
    }

    #[test]
    fn trace_disabled_by_default_and_belief_action_selection_trace_is_complete() {
        let state = fixture_state();
        let resolver = crate::runner::default_type_resolver;
        let mut plain = StyleAgent::new(StyleKind::Balanced, resolver, 4, 6, 321)
            .with_belief(fixture_belief_cfg(2));
        assert!(!plain.trace_enabled());
        let plain_action = plain.search(&state, 0).expect("plain search");
        assert!(plain.take_traces().is_empty());

        let mut traced = StyleAgent::new(StyleKind::Balanced, resolver, 4, 6, 321)
            .with_belief(fixture_belief_cfg(2))
            .with_trace();
        assert!(traced.trace_enabled());
        let traced_action = traced.search(&state, 0).expect("traced search");
        assert_eq!(traced_action, plain_action, "轨迹采集不得改变决策");
        let traces = traced.take_traces();
        assert_eq!(traces.len(), 1);
        assert!(traced.take_traces().is_empty(), "take_traces 应清空");
        let t = &traces[0];
        assert_eq!(t.kind, "action_selection");
        assert_eq!(t.side, 0);
        assert_eq!(t.turn, state.turn);
        assert!(!t.actions.is_empty());
        assert_eq!(t.rows.len(), t.actions.len());
        for (i, row) in t.rows.iter().enumerate() {
            assert_eq!(row.action_id, action_id_for(&t.actions[i]));
        }
        assert!(t.rows.iter().any(|r| r.q.is_some()), "至少一个候选带 K 世界 Q");
        assert!(t.rows.iter().any(|r| r.features.is_some()), "画像特征可用");
        assert!(t.value_target.is_some_and(|v| (0.0..=1.0).contains(&v)));
        assert!(t.visibility.is_some());
        assert_eq!(t.world_weights.len(), 2);
        assert!((t.world_weights.iter().sum::<f64>() - 1.0).abs() < 1e-9);
        assert!(t.effective_worlds > 0.0);
        assert_eq!(t.search_failed_worlds, 0);
        assert!(t.fallback_reason.is_none());
    }

    #[test]
    fn trace_single_world_records_q_without_visibility() {
        let state = fixture_state();
        let resolver = crate::runner::default_type_resolver;
        let mut agent =
            StyleAgent::new(StyleKind::Conservative, resolver, 4, 6, 77).with_trace();
        assert!(agent.search(&state, 0).is_some());
        let traces = agent.take_traces();
        assert_eq!(traces.len(), 1);
        let t = &traces[0];
        assert_eq!(t.kind, "action_selection");
        assert!(t.visibility.is_none());
        assert!(t.value_target.is_some());
        assert!(t.rows.iter().any(|r| r.q.is_some()));
        assert_eq!(t.world_weights, vec![1.0]);
        assert!(t.fallback_reason.is_none());
    }

    #[test]
    fn trace_forced_switch_with_resume_records_search_q_and_baseline() {
        use battle_core::models::battle_state::PendingSwitchRequest;
        let mut state = fixture_state();
        state.sides[0].pets[0].fainted = true;
        state.pending_switch = Some(PendingSwitchRequest {
            side_idx: 0,
            alive_indices: vec![1],
            source: "faint".to_string(),
            is_faint: true,
            choice: None,
            ..Default::default()
        });
        let resume = (
            BattleAction::UseSkill {
                skill_index: 0,
                use_resonance: false,
                skill_choice: None,
            },
            BattleAction::UseSkill {
                skill_index: 0,
                use_resonance: false,
                skill_choice: None,
            },
        );
        let resolver = crate::runner::default_type_resolver;
        let mut agent = StyleAgent::new(StyleKind::Aggressive, resolver, 4, 6, 77)
            .with_belief(fixture_belief_cfg(2))
            .with_trace();
        let choice = agent.choose_forced_switch_with_resume(&state, 0, &[1], Some(&resume));
        assert_eq!(choice, Some(1));
        let traces = agent.take_traces();
        assert_eq!(traces.len(), 1);
        let t = &traces[0];
        assert_eq!(t.kind, "forced_switch");
        assert_eq!(t.actions.len(), 1);
        assert_eq!(t.rows.len(), 1);
        assert_eq!(t.rows[0].action_id, "switch_pet:1");
        assert!(t.rows.iter().any(|r| r.q.is_some()), "resume 搜索应给出候选 Q");
        assert!(t.value_target.is_some());
        assert!(t.rows[0].features.is_some());
        assert!(t.visibility.is_some());
        assert!(t.fallback_reason.is_none());
    }
}
