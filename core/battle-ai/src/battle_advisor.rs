// AI 军师实时分析引擎（五区块完整输出）· Rust 版。
//
// 对齐 Flutter 参考端 `lib/application/battle_record/battle_advisor.dart`
// （MctsBattleAdvisor v1：MCTS + 贝叶斯倾向识别）。行为契约基准 = 参考端源码。
//
// 输出五区块（与 BattleAdvicePanel 渲染顺序一致）：
//   ① 局面总结 situation_summary（胜率% + 命数 → 优势/劣势/均势文案）
//   ② 风险提示 risk_alert（可选：高威胁敌技 + HP<30% + 命数劣势；无风险为 null）
//   ③ 我方建议 my_recommendation（MCTS 搜索：
//      bestAction + winRate + reason + 备选 Top3 + mixedStrategy 均衡频率表
//      （ADR-087 默认 NashRollout，2026-10-06 拍板切换；softmax(0.1) 为显式
//      回退态） + actionWinRates + longTermWinRate + annotations 决策标注）
//      【ADR-122 P0，2026-10-15】旧「三规则止损短路」（emergency_switch_check，
//      Flutter _emergencySwitchCheck 移植，命中即跳过 MCTS 并返回固定假胜率
//      0.45/0.40/0.35）已废除——建议本体永远来自搜索；三规则语义降级为
//      annotations 事实标注（引擎实算击杀威胁/死切机制/禁足/对位）。
//   ④ 敌方预测 enemy_prediction（敌方侧独立 MCTS：Top3 动作 + 概率(visits 占比)
//      + 威胁等级 + confidence）
//   ⑤ 博弈倾向 tendency（贝叶斯 5 风格后验：primary/secondary + 概率 +
//      置信度 + 应对建议 —— 复用 crate::enemy_model::EnemyModel 的会话内后验）
//
// 与参考端的工程差异（如实记录）：
// - 参考端桌面预算 我方 5s / 敌方 3s；本模块预算由调用方注入
//   （Android FFI 按 AI grade 折算，移动端单次军师请求需两次搜索，见 ffi 侧说明）。
// - softmax 复用 crate::starter_heuristic::softmax_scores（L2-011，禁复制实现）。
// - 动作名解析：UseSkill → runtimeSkills[idx].name；SwitchPet → 「换人→目标名」。
//
// 纯逻辑，可脱离平台单测（L2-004）；会话态（EnemyModel 后验）由 FFI 层持有。
//
// 【ADR-460（2026-12-06）】搜索与装配分离：搜索本体 = `advisor_search::AdvisorSearchJob`
// （可续跑、无预算、按决策点播种）；本文件的 `analyze*` 只负责同步宿主循环与装配。
// 「这个数字能不能给用户看」的判定单点在 `advisor_presentation`（逐动作充分性 / 整体
// 充分性 / 平局裁决 / 摘要同源）。动作展示名的统一口径 = 合法集投影
// （`deep_advisor::project_single_action`：换上·X / 共鸣魔法），经新增字段 `actions[]` /
// `best_action_label` 透出；上面「换人→目标名」的旧命名仍由 `best_action` /
// `action_win_rates` 等旧字段承载，保留到消费端迁移完成。

use std::collections::HashMap;

use battle_core::engine::battle_engine::TypeEffectivenessResolverFn;
use battle_core::models::battle_action::BattleAction;
use battle_core::models::skill_choice::SkillChoice;
use battle_core::models::battle_state::BattleSide;
use battle_core::models::battle_state::BattleState;
use battle_core::models::pet_battle_state::PetBattleState;
use battle_core::abilities::AbilityHooks;
use battle_core::BattleEngine;
use battle_core::{TraitAwareHooks, TraitRegistry};
use serde::{Deserialize, Serialize};
use web_time::{Duration, Instant};

use crate::advisor_presentation::{
    display_win_rate, is_support_setup_action, is_wasteful_gather, overall_sufficiency,
    opponent_free_turn, pick_recommended, rate_sufficiency, summary_win_pct,
    switch_entry_has_swift, RankedAction, FREE_TURN_SETUP_TOLERANCE, MIN_VISITS_FOR_RATE,
    SUFFICIENT_SIMS, TIE_TOLERANCE,
};
use crate::advisor_search::{
    AdvisorBeliefProgress, AdvisorBeliefSetup, AdvisorProgress, AdvisorSearchJob, AdvisorSide,
};
use crate::bounded_exploit::{exploit_prior_slots, BoundedExploitCtx, BoundedExploitOut};
use crate::enemy_model::{EnemyModel, TendencySummary};
use crate::equity_floor::{EquityFloorCtx, EquityFloorOut};
use crate::mcts_agent::{ActionStats, MctsAgent};
use crate::team_plan::PlanPriorHint;
use crate::nash_solver::NashSolver;
use crate::opponent_sampler::HabitWithUsagePriorSampler;
use crate::payoff_matrix::{solve_equilibrium, CellValuation, PayoffMatrixBuilder};
use crate::rng::SimpleRng;
use crate::starter_heuristic::softmax_scores;
use crate::value_network::StateValueEvaluator;

/// 混合策略输出模式（ADR-087 · 军师纳什混合接入）。
///
/// 只影响 `mixed_strategy` / `long_term_win_rate` 两个字段的口径；
/// `best_action` / `win_rate` / `alternatives` / Δ / visits 恒为 MCTS 证据。
///
/// 默认 = NashRollout（2026-10-06 用户拍板「可以切」；依据 = ADR-087 离线
/// 对比：rollout 臂格子精度 2.1× 优胜 + 玩家强度与 mcts 基线打平，延迟
/// ~0.3s/次（desktop release 实测 K=6 折算）叠加深档预算可承受）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum AdvisorMixingMode {
    /// softmax(胜率, 温度 0.1) 启发式折叠表（2026-10-06 前的历史默认；
    /// 现为显式回退态——矩阵构建失败 / 低档延迟敏感场景用）。
    Softmax,
    /// 纳什均衡频率（rollout 格子估值：无偏 / 高方差）。**默认态**。
    /// 延迟 = 军师搜索预算**之外**新增 ≈ 格子数 × K 次 rollout
    /// （~0.3s desktop release；Free 档 200ms 预算下占比显著，见 ADR-087 §三）。
    #[default]
    NashRollout,
    /// 纳什均衡频率（价值网格子估值：快 28× / 当前精度 2.1× 劣，边缘折损闸
    /// 44.5%）。实验位：需 [BattleAdvisor::with_value_evaluator] 挂评估器，
    /// 未挂回退 NashRollout；RL 重训后 MAE 追平 rollout 臂则候选翻转（DBT-ML-005）。
    NashValueNet,
}

/// 我方/敌方两次 MCTS 搜索的时间预算。
#[derive(Debug, Clone, Copy)]
pub struct AdvisorTimeConfig {
    /// 我方建议搜索预算（毫秒）。
    pub my_time_ms: u64,
    /// 敌方预测搜索预算（毫秒）。
    pub enemy_time_ms: u64,
    /// Rollout 最大回合数（防死循环）。实际生效值另受规则上限
    /// [`battle_core::models::match_format::RULE_MAX_TURNS`] 约束（ADR-298 D1）。
    pub max_turns: u32,
    /// 是否给 MCTS rollout 挂启发式策略（ADR-298 D5）。
    ///
    /// 旧行为恒为 `false`（`MctsAgent::new(..., None, ...)`）⇒ rollout 纯随机，
    /// 仿真里换人概率约一半、临时增益反复被清零（DBT-ML-014 ⑤）。
    /// 档位口径由 `AiConfig::use_heuristic_rollout` 单点决定
    /// （Standard/Elite = true，Free = false）。
    pub use_heuristic_rollout: bool,
}

/// 备选操作信息（我方建议内嵌）。
///
/// `Deserialize` 供决策快照边界层回读（ADR-293 P0-2：军师输出 → 契约评估行，
/// join 在 Rust 单点做，客户端不复制「展示名 → action_id」的映射逻辑）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AlternativeActionInfo {
    pub name: String,
    pub win_rate: f64,
}

/// 搜索状态（ADR-460 D3 / §8.0）：`running` = 作业仍在后台推进，`finished` = 搜索已结束
/// （同步路径跑完、决策点关闭、宿主停止）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SearchStatus {
    Running,
    Finished,
}

impl SearchStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            SearchStatus::Running => "running",
            SearchStatus::Finished => "finished",
        }
    }
}

/// 我方动作行（ADR-460 D4 / D4.5）：**以 `action_id` 为键**，label 取自合法集投影。
///
/// 旧的 `action_win_rates` / `action_visits` 以展示名为键，明/暗分支与共鸣组合会撞名
/// （展示名相同、动作不同，互相覆盖）；消费端迁移到本行后旧映射退役。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ActionRowOut {
    /// 动作主键（与合法动作集同一词法，见 `deep_advisor::action_id_for`）。
    pub action_id: String,
    /// 展示名，与合法动作集 label **逐字相同**（技能名〔明/暗〕〔＋共鸣〕/ 换上·X /
    /// 共鸣魔法 / 等待）。
    pub label: String,
    /// 根层访问次数。
    pub visits: u32,
    /// 平均回报 Q（原始值）。样本不足（[`Self::sufficiency`] = insufficient）时
    /// **不得当作胜率展示**，请用 [`Self::display_win_rate`]。
    pub win_rate: f64,
    /// Δ = Q − 局面基线；基线缺失为 None。
    pub delta: Option<f64>,
    /// 单动作样本充分性。
    pub sufficiency: crate::advisor_presentation::RateSufficiency,
    /// 可显示的胜率；样本不足为 None（消费端显示访问次数与「样本不足」）。
    pub display_win_rate: Option<f64>,
}

/// 敌方预测单条。
#[derive(Debug, Clone, Serialize)]
pub struct PredictedAction {
    /// 展示名（旧口径：技能名 / 换人→目标名 / 仅共鸣）。消费端迁移到 `label` 后退役。
    pub name: String,
    /// 动作主键（ADR-460 D4.5，与合法动作集同一词法）。
    pub action_id: String,
    /// 展示名（合法集投影口径，与合法动作集 label 逐字相同；ADR-460 D4.5）。
    pub label: String,
    pub probability: f64,
    /// 威胁等级（"high" / "medium" / "low"）。
    pub threat_level: String,
}

/// 敌方预测区块。
#[derive(Debug, Clone, Serialize)]
pub struct EnemyPredictionOut {
    pub confidence: f64,
    pub predictions: Vec<PredictedAction>,
}

/// 我方建议区块（含混合策略折叠表数据）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ActionRecommendationOut {
    /// 推荐动作展示名（技能名 / 换人→目标名 / 仅共鸣）。
    pub best_action: String,
    /// 推荐动作的结构化标识（与 deep_advisor 合法动作集同空间：`use_skill:{i}` /
    /// `switch_pet:{i}` / `resonance_only`）。深度参与档的「非法输出回落引擎首选」
    /// 依赖本字段锚定引擎首选（ADR-071 D2）；缺失时消费方只能退化为合法集首项。
    pub action_id: String,
    /// 估算胜率（0.0~1.0）。
    pub win_rate: f64,
    /// 推荐理由（属性克制 / 高胜率 / 止损等）。
    pub reason: String,
    /// 备选方案（按胜率降序，最多 3 个）。
    pub alternatives: Vec<AlternativeActionInfo>,
    /// 混合策略频率（动作名 → 最优使用频率）；null = 未计算（纯策略占优或信息不足）。
    /// 口径随 [crate::AdvisorMixingMode]：softmax 启发式（默认）或纳什均衡频率
    /// （ADR-087；被裁剪动作补 0.0，与 [action_win_rates] 同 key 集不变）。
    pub mixed_strategy: Option<HashMap<String, f64>>,
    /// 各动作即时胜率（动作名 → 胜率，与 [mixed_strategy] 同 key 集）。
    pub action_win_rates: Option<HashMap<String, f64>>,
    /// 展示名 → 动作主键（`action_id_for`：`use_skill:i[:light|dark][+resonance]` /
    /// `switch_pet:i` / `resonance_only`），与 [action_win_rates] 同 key 集。
    ///
    /// 为什么需要：`action_win_rates` 的键是**展示名**，而明/暗分支与共鸣组合会撞名
    /// （展示名相同、动作不同），消费端若拿名字当主键会互相覆盖；军师页两列同屏时必须
    /// 用 action_id 作主键（ADR-206 D4）。
    pub action_ids: Option<HashMap<String, String>>,
    /// 长期期望胜率（按混合策略频率加权的平均胜率）。
    pub long_term_win_rate: Option<f64>,
    /// 局面基线胜率 V_root（ADR-083 优势口径）：根节点回传均值 =
    /// 「双方按搜索策略走棋时当前局面的期望胜率」。注意 UCB1 会把访问集中到
    /// 好动作上，故它不是各动作胜率的平均，而是局面价值估计。
    /// null = 未跑真实 MCTS（止损短路 / 规则兜底路径）。
    pub baseline_win_rate: Option<f64>,
    /// 动作优势表（动作名 → Δ = 动作胜率 − [baseline_win_rate]，与
    /// [action_win_rates] 同 key 集）：正值 = 该动作相对局面基线赚到的胜率
    /// （单位 = 胜率小数，如 0.032 = +3.2pp）。null = 基线缺失（不可计算 Δ）。
    pub action_win_rate_deltas: Option<HashMap<String, f64>>,
    /// 动作访问次数（动作名 → visits，与 [action_win_rates] 同 key 集）：
    /// MCTS 置信度——访问越多该动作的胜率/Δ 越可信（二值回报下每动作几十次
    /// 访问的 Δ 标准误约 ±7pp，消费方应连同本值解读，勿过度读取个位数 pp 差异）。
    pub action_visits: Option<HashMap<String, u32>>,
    /// 本次搜索的 MCTS 迭代数（诊断字段，2026-11-06）。
    ///
    /// 用途：判定「预算是否真的够用」。根层合法动作数约 15~25，迭代数低于该值时
    /// 意味着部分动作只被评估 0~1 次——动作价值表不完整，此时的 `win_rate` 不应
    /// 当作结论展示（L1-019：不允许静默把"没算过"当"算过了"）。
    /// null = 未跑真实搜索（规则兜底路径）。
    /// `serde(default)`：旧决策快照 JSON 无此字段，缺省视为 null（§6.2 向后兼容）。
    #[serde(default)]
    pub simulations: Option<u32>,
    /// 决策标注（ADR-122 标注层，2026-10-15）：引擎实算的**事实提示**列表
    /// （击杀威胁/死切机制/禁足/对位），只做解释与警示，**不承载决策**——
    /// 建议本体永远来自搜索。取代旧三规则短路（假胜率 0.45/0.40/0.35 已废，
    /// 短路路径删除后 baseline 恒可算，仅规则兜底路径为 null）。
    /// null/空 = 无需要提示的事实。
    pub annotations: Option<Vec<String>>,
    /// 决策点回合号（ADR-298 D4-1）。
    ///
    /// 与 `battle_legal_actions_json` 同源：消费端必须比对两侧
    /// `turn + state_fingerprint`，不一致 = 建议与合法集不是同一决策点，
    /// **丢弃建议并显示「待重算」**，不得沿用旧快照。
    /// `serde(default)`：旧决策快照 JSON 无此字段（§6.2 向后兼容）。
    #[serde(default)]
    pub turn: Option<i32>,
    /// 决策点状态指纹（FNV-1a 64，见 `deep_advisor::state_fingerprint`）。
    /// 语义同 [Self::turn]：两侧不一致即丢弃建议。
    #[serde(default)]
    pub state_fingerprint: Option<String>,
    /// 身份层指纹（决策窗口键；issue #187 / ADR-474 批次 2）。
    ///
    /// 与 [Self::state_fingerprint] 同源，但只取身份层字段（谁在场 / 谁活着 / 谁阵亡，
    /// 见 `deep_advisor::identity_fingerprint`；回合是独立坐标，与本字段共同构成决策点身份）；hp / energy / 技能冷却属
    /// 「修订层」，其校正**不改本值**。消费方用它判定建议是否属于当前决策点——
    /// 与 `battle_legal_actions_json.identity_fingerprint` 不一致才丢弃建议；
    /// 仅修订层变化时应沿用建议、只刷新展示数值，不再整轮重算（2026-12-13 实机定因：
    /// 收束回灌滞后覆写 hp/energy ⇒ 全指纹 A→B→A ⇒ 17/18 决策点被顶）。
    /// `serde(default)`：旧决策快照 JSON 无此字段（§6.2 向后兼容）。
    #[serde(default)]
    pub identity_fingerprint: Option<String>,
    /// 是否已降级（ADR-298 D4-2）。
    ///
    /// `true` = 原始推荐不在合法动作集内，已落到合法集内 Q 最高者。
    /// **禁止静默**：消费端必须展示（L1-019），否则用户会把降级建议当搜索结论。
    #[serde(default)]
    pub degraded: bool,
    /// 降级原因（仅 `degraded = true` 时有值，人类可读）。
    #[serde(default)]
    pub degraded_reason: Option<String>,
    // ── ADR-460 D4 新增字段（全部带默认值：旧决策快照 JSON 可回读，§6.2 向后兼容）──
    /// 按 Q 降序的合法动作行（以 `action_id` 为键，label 取自合法集投影）。空 = 未走搜索。
    #[serde(default)]
    pub actions: Vec<ActionRowOut>,
    /// 推荐动作的展示名（合法集投影口径：换上·X / 共鸣魔法）。空串 = 无推荐。
    /// 与旧字段 [`Self::best_action`]（`换人→X` / `仅共鸣` 口径）并存到消费端迁移完成。
    #[serde(default)]
    pub best_action_label: String,
    /// 搜索状态：`running` / `finished`。「推演中（N 次）」只在 running 且未达样本阈值时显示；
    /// 搜索已结束仍未达阈值的照常给推荐并标注样本不足（§8.0）。
    #[serde(default)]
    pub search_status: String,
    /// 我方搜索树根节点访问数（= 已回传的模拟次数）。
    #[serde(default)]
    pub root_visits: u32,
    /// 整体样本充分性：`insufficient` / `sufficient` / `converged`。
    #[serde(default)]
    pub sufficiency: String,
    /// 主卡是否可给「推荐」（全部合法动作均有访问且模拟数达 `sufficient_sims`）。
    #[serde(default)]
    pub recommendation_ready: bool,
    /// 平局裁决是否生效（最高 Q 是换人，改选了同档非换人动作）。
    #[serde(default)]
    pub tie_break_applied: bool,
    /// 平局裁决说明（`tie_break_applied = true` 时有值）。
    #[serde(default)]
    pub tie_break_note: Option<String>,
    /// 阈值回显（消费端不得硬编码同一数字，L1-018）。
    #[serde(default)]
    pub min_visits_for_rate: u32,
    #[serde(default)]
    pub sufficient_sims: u32,
}

/// 博弈倾向区块。
#[derive(Debug, Clone, Serialize)]
pub struct TendencyOut {
    /// 主要战术风格（英文枚举名，对齐 Flutter TacticalStyle.name）。
    pub primary_style: String,
    /// 主要风格中文标签。
    pub primary_label: String,
    pub primary_probability: f64,
    /// 次要战术风格。
    pub secondary_style: String,
    pub secondary_label: String,
    pub secondary_probability: f64,
    /// 置信度（"low"/"medium"/"high"）。
    pub confidence: String,
    pub confidence_label: String,
    pub confidence_description: String,
    /// 应对建议。
    pub suggestion: String,
}

/// AI 军师完整分析结果（每回合输出，五区块）。
#[derive(Debug, Clone, Serialize)]
pub struct BattleAdviceOut {
    pub turn: i32,
    /// 局面总结（一句话）。
    pub situation_summary: String,
    /// 风险提示（null = 无特别风险）。
    pub risk_alert: Option<String>,
    pub my_recommendation: ActionRecommendationOut,
    pub enemy_prediction: EnemyPredictionOut,
    pub tendency: TendencyOut,
    /// ADR-487：信念多世界可观测块（additive；未启用时省略，保持旧 JSON 形状）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub belief: Option<AdvisorBeliefProgress>,
    /// ADR-584 P1 后段切片的均衡安全底展示块（additive；默认关，未启用时省略键）。
    /// **展示数据、无决策权**：不参与建议排序 / 搜索 / 推荐输出（见 `equity_floor` 模块）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub equity_floor: Option<EquityFloorOut>,
    /// ADR-590：对手倾向有界剥削块（additive；会话默认开，关闭时省略键）。
    /// 含倾向三轴投影（识别单源 = EnemyModel）+ 门控/预算读数 + 类偏移；
    /// 偏移经根层选择通道生效（`MctsAgent::with_exploit_prior`），门控关闭时偏移全 0。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bounded_exploit: Option<BoundedExploitOut>,
}

/// E4（ADR-206 D4 · B5 前置）：敌方单个动作的**我方视角**价值。
///
/// 语义固定为「若敌方这么做，且我方按最优应对回手，我方胜率 X%」——两列同视角，
/// 展示端不需要做 `1−x` 翻转（翻转符号错一次整体读反）。
#[derive(Debug, Clone, Serialize)]
pub struct EnemyActionValueOut {
    /// 动作主键（`use_skill:i[:light|dark][+resonance]` / `switch_pet:i` / `resonance_only`）。
    pub action_id: String,
    /// 展示名（技能名〔含明/暗〕/ 换上·X / 共鸣魔法）。
    pub label: String,
    /// 我方最优应对后的胜率 [0,1]（展示按升序：越低越危险）。
    pub my_win_rate: f64,
    /// 我方最优应对动作（主键 + 展示名 + 该动作胜率）。
    pub best_response_id: String,
    pub best_response_label: String,
    pub best_response_win_rate: f64,
}

/// E4 输出：敌方动作价值表（支付矩阵派生）。
#[derive(Debug, Clone, Serialize)]
pub struct EnemyActionValuesOut {
    pub ok: bool,
    /// `matrix_rollout`（每格 K 次 rollout）/ `matrix_valuenet`（价值网单次推理）。
    pub source: String,
    /// 建矩阵耗时（毫秒；延迟可见性）。
    pub build_ms: u64,
    /// 参与矩阵的我方动作数（裁剪 + 占优剔除后）。
    pub my_action_count: usize,
    /// 敌方动作行（按 `my_win_rate` **升序**：最危险在上）。
    pub enemy_actions: Vec<EnemyActionValueOut>,
}

/// MCTS 实现的 AI 军师（v1，对齐 Flutter MctsBattleAdvisor）。
///
/// 每回合调用 [analyze]；博弈倾向读会话内 [EnemyModel] 后验（由调用方在
/// 每回合敌方动作后 observe，本模块只读，保持无状态可测）。
pub struct BattleAdvisor<'a> {
    cfg: AdvisorTimeConfig,
    type_resolver: TypeEffectivenessResolverFn,
    /// 会话内敌方倾向模型（引用，不持有）。
    enemy_model: &'a EnemyModel,
    /// 我方阵营索引（对齐 Android AI 对战：玩家恒 side 0）。
    my_side: usize,
    /// 敌方阵营索引。
    enemy_side: usize,
    /// 混合策略输出模式（默认 NashRollout，ADR-087 · 2026-10-06 拍板切换）。
    mixing: AdvisorMixingMode,
    /// 状态价值评估器（NashValueNet **格子**估值用；None = 格子回退 rollout）。
    /// 岗位分离（ADR-175/179）：格子岗 = post-action 语义的 cell-net。
    value_evaluator: Option<StateValueEvaluator>,
    /// **搜索叶**评估器（我方建议/敌方预测 MCTS 的叶估值 + 截断自举；None = 随机 rollout）。
    /// 岗位分离：叶岗 = decision-point 语义的 student（对弈闸 p=0.0015 验证的岗位）。
    leaf_evaluator: Option<StateValueEvaluator>,
    /// 根层计划先验配置（S2 首片：权重/启用/来源标记；缺省 0.2 启用来源 Plan）。
    plan_prior_config: crate::mcts_agent::PlanPriorConfig,
    /// ADR-584 P1 后段切片：均衡安全底展示块上下文（`None` = 关闭，缺省；启用时限
    /// 跨回合观测累积并随当前状态重算；只输出展示数据，无决策权）。
    equity_floor_ctx: Option<EquityFloorCtx>,
    /// ADR-590：对手倾向有界剥削上下文（`None` = 关闭；**会话默认开**——wasm 会话
    /// 建立即 `Some(默认配置)`，用户 2026-12-30 拍板；回滚经 setter 置 `None`）。
    /// 每决策点从当前状态 + 累积观测解类偏移：门控开 ⇒ 注入我方建议树根层选择
    /// 通道（预算刹车 + 置信门控双保险）；门控关 ⇒ 无槽位，行为逐值不变。
    bounded_exploit_ctx: Option<BoundedExploitCtx>,
}

impl<'a> BattleAdvisor<'a> {
    pub fn new(
        cfg: AdvisorTimeConfig,
        type_resolver: TypeEffectivenessResolverFn,
        enemy_model: &'a EnemyModel,
        my_side: usize,
        enemy_side: usize,
    ) -> Self {
        Self {
            cfg,
            type_resolver,
            enemy_model,
            my_side,
            enemy_side,
            // 跟随枚举默认（2026-10-06 起为 NashRollout；单点真相 = 枚举 #[default]）
            mixing: AdvisorMixingMode::default(),
            value_evaluator: None,
            leaf_evaluator: None,
            plan_prior_config: crate::mcts_agent::PlanPriorConfig::default(),
            equity_floor_ctx: None,
            // 引擎级缺省 = 关闭（行为逐值不变）；「默认开」由 wasm 会话建立时显式
            // `Some(默认配置)` 传入（FFI/评测路径不静默改行为，L1-019）。
            bounded_exploit_ctx: None,
        }
    }

    /// 设置根层计划先验配置（S2 首片：权重/开关/来源标记）。
    /// 缺省不调用时保持 0.2 + 启用 + 来源 Plan（既有产品行为逐值不变）。
    pub fn with_plan_prior_config(
        mut self,
        config: crate::mcts_agent::PlanPriorConfig,
    ) -> Self {
        self.plan_prior_config = config;
        self
    }

    /// 挂载均衡安全底展示上下文（`None` = 关闭；缺省关闭 ⇒ 输出省略 `equity_floor` 键，
    /// 既有行为逐值不变）。挂载后每个决策点按「当前状态 + 上下文累积观测」重算展示块，
    /// 不改变建议排序 / 搜索 / 推荐（模块红线）。
    pub fn with_equity_floor(mut self, ctx: Option<EquityFloorCtx>) -> Self {
        self.equity_floor_ctx = ctx;
        self
    }

    /// ADR-590：挂载对手倾向有界剥削上下文（`None` = 关闭；会话默认开由调用方传入
    /// `Some`）。挂载后：①每个决策点开作业时把解出的类偏移写入**我方建议树**根层
    /// 选择通道（敌方预测树不偏置）；②装配输出 `bounded_exploit` 契约块。
    /// 门控关闭时偏移全 0 ⇒ 无槽位 ⇒ 建议行为与无剥削逐值一致。
    pub fn with_bounded_exploit(mut self, ctx: Option<BoundedExploitCtx>) -> Self {
        self.bounded_exploit_ctx = ctx;
        self
    }

    /// 设置混合策略输出模式（默认 NashRollout = 均衡频率表，ADR-087；
    /// Softmax = 显式回退态，低档延迟敏感 / 对比实验用）。
    pub fn with_mixing(mut self, mode: AdvisorMixingMode) -> Self {
        self.mixing = mode;
        self
    }

    /// 挂载状态价值评估器（NashValueNet **格子**估值为必需；挂载后 rollout 截断
    /// 自举同步生效——与 NashMixAgent 机体同口径；ADR-087）。
    pub fn with_value_evaluator(mut self, ve: StateValueEvaluator) -> Self {
        self.value_evaluator = Some(ve);
        self
    }

    /// 挂载**搜索叶**评估器（我方建议 / 敌方预测 MCTS 的叶估值；None = 随机 rollout）。
    /// ADR-179 A+B：叶岗用 decision-point 语义 student（治随机 rollout 换人虚高次因），
    /// 与格子岗（cell-net）分离——两岗两网，互不替代（ADR-175 岗位分离）。
    pub fn with_leaf_evaluator(mut self, ve: StateValueEvaluator) -> Self {
        self.leaf_evaluator = Some(ve);
        self
    }

    /// 同步分析（一次性跑完）：打开搜索作业 → 我方窗口 → 敌方窗口 → 装配五区块。
    ///
    /// ADR-460 D3（P1）：同步导出 `session_advice()` 仍走这里，既有字段行为不变。区别是
    /// 搜索本体已是一个可续跑作业（[`Self::open_search_job`]）：墙钟只在宿主侧循环里看，
    /// 作业内没有钟。P2 起后台宿主直接 step 作业并随时 [`Self::assemble`] 读进度。
    ///
    /// 时间线：
    /// - 预算划分与重构前相同：我方搜索**独占** `my_time_ms`，随后敌方预测**独占**
    ///   `enemy_time_ms`——两段顺序执行、各自满速。这里不按 4:1 轮转：轮转叠加更短的敌方
    ///   窗口，会把敌方预测的模拟数压到原来的约 1/5。
    /// - 只有一个合法动作的一侧同样占窗口、加深到到期——这类决策点要显示真实胜率
    ///   （用户 2026-12-07 裁定），见 [`AdvisorSearchJob::run_side_until`]。
    /// - **与重构前的唯一有意差异：铺根层不看钟。** 重构前「至少铺 1 个、墙钟一到就收手」，
    ///   单次模拟慢的局面下会铺出只含部分动作的价值表，推荐只能在这部分动作里挑。现在
    ///   根层一定铺满（每个合法动作至少 1 次真实模拟），铺满后到期收手；代价是这类局面下
    ///   该侧超出窗口，超出量 ≤ 根层动作数 × 单次模拟耗时。
    ///   依据：动作价值表必须全量（2026-10-15 回归防线）+ 先铺满再加深（2026-11-06）+
    ///   「先有效再谈预算」（2026-12-06）。
    ///
    /// `started` 在打开作业之前取，窗口含打开的毫秒级开销（两台机体构造 + 两份合法动作
    /// 生成）——方向保守（窗口只短不长）。
    pub fn analyze(&self, state: &BattleState) -> BattleAdviceOut {
        self.analyze_with_belief(state, None)
    }

    /// ADR-487：可传入信念多世界配置的同步分析（`belief = None` 与 [`Self::analyze`] 等价）。
    ///
    /// 同步路径下 `run_side_until` 的墙钟窗口不变；多世界时 `iterate` 在 K 个世界树间
    /// 轮转（预算不放大），故单棵树分到的样本约为单世界的 1/K。
    pub fn analyze_with_belief(
        &self,
        state: &BattleState,
        belief: Option<&AdvisorBeliefSetup>,
    ) -> BattleAdviceOut {
        let started = Instant::now();
        let mut job = self.open_search_job_with_belief(state, decision_seed(state), belief);
        job.run_side_until(
            AdvisorSide::My,
            started + Duration::from_millis(self.cfg.my_time_ms),
        );
        let enemy_started = Instant::now();
        job.run_side_until(
            AdvisorSide::Enemy,
            enemy_started + Duration::from_millis(self.cfg.enemy_time_ms),
        );
        self.assemble_with(state, &job.progress(), SearchStatus::Finished)
    }

    /// 打开绑定当前决策点的搜索作业（ADR-460 D3）。
    ///
    /// 输入不可变：状态深拷贝 + 敌方倾向快照 + 机体配置；按决策点确定性播种（种子 =
    /// [`decision_seed`]，宿主不传）。此后的推进由宿主决定（step 多少次、何时停）。
    pub fn open_search_job(&self, state: &BattleState, seed: u64) -> AdvisorSearchJob {
        self.open_search_job_with_belief(state, seed, None)
    }

    /// ADR-487：可传入信念多世界配置的作业打开（`belief = None` 与 [`Self::open_search_job`] 等价）。
    ///
    /// `belief = Some(setup)` 时作业按 `belief_snapshot/v1` 采样 K 个世界并为我方建议树 /
    /// 敌方预测树各建 K 棵世界树（详见 [`AdvisorSearchJob::open_with_belief`]）；未提供则
    /// 单世界旧行为（`progress.belief = None`）。
    pub fn open_search_job_with_belief(
        &self,
        state: &BattleState,
        seed: u64,
        belief: Option<&AdvisorBeliefSetup>,
    ) -> AdvisorSearchJob {
        self.open_search_job_with_belief_and_plan(state, seed, belief, None)
    }

    /// ADR-487 + RM-LINEUP-007 B：带可选计划步偏置提示打开搜索作业。
    ///
    /// `plan_prior` 只写入我方建议树根层偏置通道（`SearchTree.root_plan_prior`），
    /// 不写 Q 账、不限制合法动作；`None` 时与 [`Self::open_search_job_with_belief`] 等价。
    pub fn open_search_job_with_belief_and_plan(
        &self,
        state: &BattleState,
        seed: u64,
        belief: Option<&AdvisorBeliefSetup>,
        plan_prior: Option<&PlanPriorHint>,
    ) -> AdvisorSearchJob {
        // 我方建议机体：纯估值（关前置启发式）+ 叶评估器（无网 = 随机 rollout，旧行为）。
        let my_agent = self.build_search_machine(true);
        // ADR-590：有界剥削根层偏置——只注入我方建议机体（敌方预测树不偏置）。
        // 门控关闭（样本不足/预算压死）⇒ 偏移全 0 ⇒ 槽位空 map ⇒ 行为逐值不变。
        let my_agent = match self
            .bounded_exploit_ctx
            .as_ref()
            .and_then(|ctx| ctx.exploit_offsets(state, self.my_side, self.enemy_side))
        {
            Some(offsets) if offsets.iter().any(|o| o.abs() > 1e-9) => {
                // 根层合法动作与 open_tree 的展开口径同源（LegalActionGenerator 单点）。
                let root_actions =
                    battle_core::engine::legal_action_generator::LegalActionGenerator
                        .generate_actions(state, self.my_side);
                let slots = exploit_prior_slots(state, self.my_side, &root_actions, &offsets);
                if slots.is_empty() {
                    my_agent
                } else {
                    my_agent.with_exploit_prior(slots)
                }
            }
            _ => my_agent,
        };
        // 敌方预测机体：rollout 策略与旧实现一致（None）。P1 只做结构重构，不改搜索策略；
        // 「军师搜索统一机体」（ADR-460 D2.5）随 P2 零预算上线时切换。
        let enemy_agent = self.build_search_machine(false);
        AdvisorSearchJob::open_with_belief_and_plan(
            my_agent,
            enemy_agent,
            state,
            self.my_side,
            self.enemy_side,
            seed,
            belief.cloned(),
            plan_prior,
        )
    }

    /// 由进度快照装配五区块：不推进搜索树、不读时钟；同局面 + 同进度 ⇒ 同输出。
    ///
    /// **装配不是免费的**：混合策略区块经纳什覆盖层（[`Self::nash_mix_overlay`]）要跑一遍
    /// 支付矩阵 rollout（默认态 `NashRollout`，延迟 = 格子数 × K 次 rollout，见
    /// [`AdvisorMixingMode`]；种子按局面派生，所以结果确定）。同步导出一个决策点只装配
    /// 一次，与重构前相同；后台宿主**不要逐拍装配**——按决策点装配，或把覆盖层结果缓存
    /// 进作业（[TODO] ADR-460 P2 宿主节流口径）。
    ///
    /// 搜索状态：作业已被停止令牌置位 ⇒ `finished`，否则 `running`（宿主跑完同步路径时
    /// 请用 [`Self::assemble_with`] 显式给 `finished`）。
    pub fn assemble(&self, state: &BattleState, progress: &AdvisorProgress) -> BattleAdviceOut {
        let status = if progress.stopped {
            SearchStatus::Finished
        } else {
            SearchStatus::Running
        };
        self.assemble_with(state, progress, status)
    }

    /// [`Self::assemble`] 的显式状态版本。
    pub fn assemble_with(
        &self,
        state: &BattleState,
        progress: &AdvisorProgress,
        status: SearchStatus,
    ) -> BattleAdviceOut {
        let my_recommendation = self.assemble_my_recommendation(state, progress, status);
        let enemy_prediction = self.assemble_enemy_prediction(state, progress);
        let tendency = self.tendency_out();
        let risk_alert = self.build_risk_alert(state, &enemy_prediction);
        let situation_summary = build_situation_summary(state, &my_recommendation);
        // 均衡安全底展示块：默认关 ⇒ None（序列化省略键）；启用 ⇒ 只读展示、无决策权。
        let equity_floor = self
            .equity_floor_ctx
            .as_ref()
            .and_then(|ctx| ctx.evaluate(state, self.my_side, self.enemy_side));
        // ADR-590 对手倾向有界剥削块：会话默认开 ⇒ 输出契约块（倾向投影 + 门控/预算
        // 读数 + 类偏移）；关闭 ⇒ None（省略键）。决策偏置已在开作业时注入（此处纯读）。
        let bounded_exploit = self.bounded_exploit_ctx.as_ref().and_then(|ctx| {
            ctx.evaluate(state, self.my_side, self.enemy_side, self.enemy_model)
        });

        BattleAdviceOut {
            turn: state.turn,
            situation_summary,
            risk_alert,
            my_recommendation,
            enemy_prediction,
            tendency,
            belief: progress.belief.clone(),
            equity_floor,
            bounded_exploit,
        }
    }

    /// 搜索机体（军师三处 MCTS 同参的单点构造：对手 = 习惯采样器、关前置启发式）。
    ///
    /// `heuristic_rollout`：是否挂启发式 rollout 策略（档位口径，我方建议搜索用）；
    /// `false` = 纯随机 rollout（敌方预测搜索的既有口径）。
    fn build_search_machine(&self, heuristic_rollout: bool) -> MctsAgent {
        let rollout_policy = if heuristic_rollout {
            self.build_rollout_policy()
        } else {
            None
        };
        let mut agent = MctsAgent::new(
            Box::new(HabitWithUsagePriorSampler::from_model(self.enemy_model)),
            rollout_policy,
            self.cfg.my_time_ms,
            self.cfg.max_turns,
            self.type_resolver,
        )
        .without_frontier_heuristics()
        .with_plan_prior_config(self.plan_prior_config);
        // ADR-179 B：搜索叶挂 decision-point 语义 student；无叶网 = 随机 rollout（旧行为）。
        if let Some(ve) = &self.leaf_evaluator {
            agent = agent.with_value_evaluator(ve.clone());
        }
        agent
    }

    // ════════════════════════════════════════════════════════════
    //  我方操作建议
    // ════════════════════════════════════════════════════════════

    /// 按档位构造 rollout 策略（ADR-298 D5）。
    ///
    /// 军师三处 MCTS 机体（我方建议 / 敌方预测 / 纳什支付矩阵）必须同参，
    /// 否则"建议"和"估值"两处行为分叉（原注释即要求同参）。
    fn build_rollout_policy(&self) -> Option<Box<dyn crate::rollout_policy::RolloutPolicy>> {
        if self.cfg.use_heuristic_rollout {
            Some(Box::new(crate::rollout_policy::HeuristicRolloutPolicy::new(
                self.type_resolver,
            )))
        } else {
            None
        }
    }

    /// 我方建议装配（ADR-460 D3.2：装配与搜索分离——本函数**不搜索**）。
    ///
    /// 输入 = 作业进度快照里的我方根层统计。规则顺序：
    /// 1. 按 Q 降序（并列依次按 visits → 语义优先级 → action_id，见 [`rank_actions`]）；
    /// 2. 合法集硬闸（输出侧单点，覆盖搜索 / 降级全部路径）：搜索动作不在合法集 ⇒
    ///    落到合法集内 Q 最高者并置 degraded + 原因（L1-019 不静默）；
    /// 3. 全并列 = 搜索没有判别力 ⇒ 如实标降级（按动作优先级兜底）；
    /// 4. 平局裁决（ADR-460 D4.3）：最高 Q 是换人且存在同档非换人 ⇒ 改选非换人；
    /// 5. 呈现语义（ADR-460 D4）：逐动作充分性、整体充分性、摘要与动作表同源。
    fn assemble_my_recommendation(
        &self,
        state: &BattleState,
        progress: &AdvisorProgress,
        status: SearchStatus,
    ) -> ActionRecommendationOut {
        // ADR-122 P0（2026-10-15）：旧「三规则止损短路」已废——决策标注与建议一并产出，
        // 建议恒出搜索。
        let mut notes = self.build_decision_notes(state);

        // ADR-298 D4：输出侧合法集单点——**兜底与硬闸共用同一份**，禁止在
        // fallback 内自己从 runtime_skills 构造（那样会绕过冷却/蓄力/眩晕/槽位禁用）。
        let legal = battle_core::engine::legal_action_generator::LegalActionGenerator
            .generate_actions(state, self.my_side);
        let decision_turn = Some(state.turn);
        let decision_fp = Some(crate::deep_advisor::state_fingerprint(state));
        // 身份层指纹与全指纹同源现算（issue #187：hp/energy 校正不改身份层）。
        let decision_identity_fp = Some(crate::deep_advisor::identity_fingerprint(state));
        // 回填决策点坐标 / 标注 / 搜索状态（兜底与主路径共用；坐标每次由 state 现算，
        // 与主路径的 decision_turn / decision_fp 同源同值）。
        let with_meta = |mut out: ActionRecommendationOut,
                         notes: Vec<String>,
                         degraded: bool,
                         degraded_reason: Option<String>| {
            out.annotations = Some(notes);
            out.turn = Some(state.turn);
            out.state_fingerprint = Some(crate::deep_advisor::state_fingerprint(state));
            out.identity_fingerprint = Some(crate::deep_advisor::identity_fingerprint(state));
            if degraded {
                out.degraded = true;
                out.degraded_reason = degraded_reason;
            }
            out.search_status = status.as_str().to_string();
            out
        };

        let stats: HashMap<BattleAction, ActionStats> = progress.my_stats.iter().cloned().collect();
        // 按**平均回报 Q（= 胜率）**降序（2026-11-06 修，见 [rank_actions]）。
        // 旧口径按 total_reward = visits × Q 排序（注释称对齐 Flutter）：把访问次数
        // 混进了"哪个动作更好"——先展开/多拿访问的动作天然占优，会出现
        // 「推荐 0.60，而动作表里另有 0.90」的自相矛盾。
        let mut ranked_all = rank_actions(&stats, state, self.my_side);
        if ranked_all.is_empty() {
            let out = self.fallback_recommendation(state, &legal);
            return with_meta(out, notes, false, None);
        }
        // 2026-12-26：浪费聚能整行剔除（不再只跳过推荐）——能量已达浪费阈值（8）或满上限时，
        // 聚能只回 0~2 能量，MCTS 采样噪声仍可能把它顶到 Q 榜首，动作表显示「聚能 89%」
        // 会让玩家读成「该聚能」（实机：满能量优优聚能压过换人踩毒）。与 ActionPruner R2
        // 同源，直接移出 rank 列表（同时影响推荐/备选/动作表/胜率表），仅当移出后为空时
        // 保底保留（避免唯一合法动作被清空）。
        let mut wasteful_gather_note: Option<String> = None;
        if ranked_all
            .iter()
            .any(|(a, _)| legal.iter().any(|l| l == *a) && is_wasteful_gather(state, self.my_side, a))
        {
            let filtered: Vec<(&BattleAction, &ActionStats)> = ranked_all
                .iter()
                .copied()
                .filter(|(a, _)| !is_wasteful_gather(state, self.my_side, a))
                .collect();
            if !filtered.is_empty() {
                let pet = state.sides[self.my_side].current_pet();
                let gain = ((pet.energy + 5).min(pet.energy_cap) - pet.energy).max(0);
                wasteful_gather_note = Some(format!(
                    "「聚能」在当前能量 {}/{} 下收益过低（聚能仅回 {}），已从推荐/动作表剔除",
                    pet.energy, pet.energy_cap, gain
                ));
                ranked_all = filtered;
            }
        }
        let baseline = progress.my_baseline;

        // ADR-298 D4-2：推荐越界硬闸（输出侧，覆盖搜索/降级全部路径）。
        // 越界不得静默：落到合法集内 Q 最高者，并置 degraded + 原因透出（L1-019）。
        let mut degraded = false;
        let mut degraded_reason: Option<String> = None;
        let ranked: Vec<(&BattleAction, &ActionStats)> = ranked_all
            .iter()
            .copied()
            .filter(|(a, _)| legal.iter().any(|l| l == *a))
            .collect();
        if ranked.is_empty() {
            // 搜索动作与合法集完全不相交 = 搜索输入本身失效（不应发生）。
            // 回落规则兜底（自身走合法集），并明确标降级 + 原因。
            let out = self.fallback_recommendation(state, &legal);
            return with_meta(
                out,
                notes,
                true,
                Some("搜索动作与合法动作集不相交，已回落规则兜底".to_string()),
            );
        }
        if !legal.iter().any(|l| l == ranked_all[0].0) {
            degraded = true;
            degraded_reason = Some(format!(
                "原推荐 {} 不在合法动作集内，已降级为合法集内最高 Q 动作",
                battle_action_id(ranked_all[0].0)
            ));
        }

        // 2026-11-10：**全并列 = 搜索没有判别力**（占位假终局 / 估值饱和的典型形态）。
        // 此时"最优动作"只是并列里的第一个，必须如实标降级，并说明是按优先级兜底，
        // 不能让用户以为这是搜索算出来的最优解（L1-019 不把不知道包装成知道）。
        if !degraded && ranked.len() > 1 {
            let q0 = win_rate(ranked[0].1);
            let all_tied = ranked
                .windows(2)
                .all(|w| (win_rate(w[0].1) - win_rate(w[1].1)).abs() < 1e-9);
            if all_tied {
                degraded = true;
                degraded_reason = Some(format!(
                    "搜索估值全并列（Q={q0:.2}，疑似占位/终局判定失真），按动作优先级兜底"
                ));
            }
        }

        // 平局裁决（ADR-460 D4.3，原 TS / Kotlin 侧同义规则下沉）：最高 Q 是换人且
        // 存在同档（Q 相差 < 1%）的非换人动作 ⇒ 推荐非换人（换人有状态代价，平局不优先）。
        let rows: Vec<RankedAction> = ranked
            .iter()
            .map(|(a, s)| RankedAction {
                action: *a,
                visits: s.visits,
                win_rate: win_rate(s),
            })
            .collect();
        let mut pick = pick_recommended(&rows);
        // 2026-12-25：换入目标带迅捷入场（主动换入当回合自动释放迅捷技）时，「换人有
        // 状态代价」不成立——不平局降级，保留 Q 更高的换人（死切/迅捷场景误伤修复）。
        if pick.tie_break {
            if let Some(BattleAction::SwitchPet { pet_index, .. }) =
                rows.first().map(|r| r.action)
            {
                if switch_entry_has_swift(state, self.my_side, *pet_index) {
                    pick.index = 0;
                    pick.tie_break = false;
                }
            }
        }
        let mut pick_index = pick.index;
        let mut tie_break_applied = pick.tie_break;
        let mut best = ranked[pick_index];
        let mut tie_break_note = pick.tie_break.then(|| {
            format!(
                "「{}」与「{}」价值相同（相差不足 {}%），换人有状态代价，平局优先出招",
                action_label(state, self.my_side, best.0),
                action_label(state, self.my_side, ranked[0].0),
                (TIE_TOLERANCE * 100.0) as i32
            )
        });
        // 浪费聚能整行剔除说明（若同时有平局改选，两条说明合并，不丢信息）。
        if let Some(msg) = wasteful_gather_note.clone() {
            notes.push(msg.clone());
            if tie_break_applied {
                tie_break_note = Some(format!(
                    "{}；{}",
                    tie_break_note.unwrap_or_default(),
                    msg
                ));
            } else {
                tie_break_applied = true;
                tie_break_note = Some(msg);
            }
        }

        // 2026-12-25：自由回合铺场优先（职业选手审计 G3 确定性启发项）——对手能量不足以
        // 使用任何真实技能（只能聚能/换人）时，若当前推荐是纯伤害技且存在 Q 差在容差内
        // 的状态铺场技，改推铺场/强化；差得更多（可斩杀/明显收益更高）仍保留纯输出。
        if let Some(opp_energy) = opponent_free_turn(state, self.enemy_side) {
            let best_is_damage = match best.0 {
                BattleAction::UseSkill { skill_index, .. } => {
                    battle_core::engine::runtime_skills_for_side(state, self.my_side)
                        .get(*skill_index)
                        .is_some_and(|s| s.is_attack() && s.power > 0)
                }
                _ => false,
            };
            if best_is_damage {
                let best_q = win_rate(best.1);
                if let Some((idx, (action, _))) =
                    ranked.iter().enumerate().find(|(i, (a, s))| {
                        *i != pick_index
                            && is_support_setup_action(state, self.my_side, a)
                            && s.visits > 0
                            && best_q - win_rate(s) <= FREE_TURN_SETUP_TOLERANCE + 1e-9
                    })
                {
                    let msg = format!(
                        "自由回合：对手能量 {} 不足以使用任何非聚能技能（只能换人/聚能）→ 优先铺场/强化「{}」而非纯输出「{}」",
                        opp_energy,
                        action_label(state, self.my_side, action),
                        action_label(state, self.my_side, best.0),
                    );
                    notes.push(msg.clone());
                    pick_index = idx;
                    best = ranked[idx];
                    tie_break_applied = true;
                    tie_break_note = Some(msg);
                }
            }
        }

        let best_name = action_to_name(state, best.0, self.my_side);
        // 统一命名口径（ADR-460 D4.5）：与合法动作集 label 逐字相同。
        let best_label = action_label(state, self.my_side, best.0);
        let best_win_rate = win_rate(best.1);

        // 备选 = 排序里除推荐动作之外的前 3 个（平局裁决/启发项改选后，被让位者仍列在备选）。
        let alternatives = ranked
            .iter()
            .enumerate()
            .filter(|(i, _)| *i != pick_index)
            .take(3)
            .map(|(_, (action, s))| AlternativeActionInfo {
                name: action_to_name(state, action, self.my_side),
                win_rate: win_rate(s),
            })
            .collect::<Vec<_>>();

        let reason = self.build_recommendation_reason(state, best.0, best_win_rate);

        // 混合策略：softmax(胜率, 温度 0.1 偏利用)，对齐 Flutter softmaxSample(winRates, 0.1)
        // （下列以展示名为键的旧映射保留到消费端迁移到 `actions` 行为止。）
        let mut win_rates = HashMap::<String, f64>::new();
        let mut visits_map = HashMap::<String, u32>::new();
        let mut action_ids = HashMap::<String, String>::new();
        for (action, s) in &ranked_all {
            let name = action_to_name(state, action, self.my_side);
            win_rates.insert(name.clone(), win_rate(s));
            visits_map.insert(name.clone(), s.visits);
            action_ids.insert(name, crate::deep_advisor::action_id_for(action));
        }
        let softmax_mix = softmax_scores(&win_rates, 0.1);

        // 长期胜率 = Σ(混合频率 × 即时胜率)，对齐 Flutter longTermWinRate 计算
        let mut softmax_long_term = 0.0;
        for (key, freq) in &softmax_mix {
            let rate = win_rates.get(key).copied().unwrap_or(0.0);
            softmax_long_term += freq * rate;
        }

        // ADR-087 · Nash 混合覆盖：只覆盖 mixed_strategy（均衡频率，被裁剪动作
        // 补 0.0 保持与 action_win_rates 同 key 集）与 long_term_win_rate（= 博弈值）；
        // best_action / win_rate / alternatives / Δ / visits 维持 MCTS 证据不动。
        // 失败（矩阵不可构建 / 求解异常 / Softmax 态）回退 softmax 表——不产生新 null 路径。
        let (mixed_strategy, long_term_win_rate) = match self.nash_mix_overlay(state, best.0, &win_rates) {
            Some((freqs, game_value)) => (freqs, game_value),
            None => (softmax_mix, softmax_long_term),
        };

        // 优势口径（ADR-083）：Δ = 动作胜率 − V_root。基线存在才可算 Δ；
        // Δ 与 visits 同 key 集透出，消费方连同 visits 解读置信度。
        let (baseline_out, deltas) = match baseline {
            Some(b) => {
                let d = win_rates
                    .iter()
                    .map(|(k, v)| (k.clone(), v - b))
                    .collect::<HashMap<_, _>>();
                (Some(b), Some(d))
            }
            None => (None, None),
        };

        // 呈现语义（ADR-460 D4）：逐动作充分性 + 整体充分性，判定单点在
        // `advisor_presentation`；TS / Kotlin 只映射与渲染。
        let actions: Vec<ActionRowOut> = ranked
            .iter()
            .map(|(action, s)| {
                let q = win_rate(s);
                ActionRowOut {
                    action_id: battle_action_id(action),
                    label: action_label(state, self.my_side, action),
                    visits: s.visits,
                    win_rate: q,
                    delta: baseline.map(|b| q - b),
                    sufficiency: rate_sufficiency(s.visits),
                    display_win_rate: display_win_rate(s.visits, q),
                }
            })
            .collect();
        let sufficiency = overall_sufficiency(&rows, pick_index, progress.my_simulations);

        with_meta(
            ActionRecommendationOut {
                best_action: best_name,
                action_id: battle_action_id(best.0),
                win_rate: best_win_rate,
                reason,
                alternatives,
                mixed_strategy: Some(mixed_strategy),
                action_win_rates: Some(win_rates),
                action_ids: Some(action_ids),
                long_term_win_rate: Some(long_term_win_rate),
                baseline_win_rate: baseline_out,
                action_win_rate_deltas: deltas,
                action_visits: Some(visits_map),
                simulations: Some(progress.my_simulations),
                annotations: None,
                turn: decision_turn,
                state_fingerprint: decision_fp,
                identity_fingerprint: decision_identity_fp,
                degraded,
                degraded_reason,
                actions,
                best_action_label: best_label,
                search_status: status.as_str().to_string(),
                root_visits: progress.my_root_visits,
                sufficiency: sufficiency.as_str().to_string(),
                recommendation_ready: !matches!(
                    sufficiency,
                    crate::advisor_presentation::OverallSufficiency::Insufficient
                ),
                tie_break_applied,
                tie_break_note,
                min_visits_for_rate: MIN_VISITS_FOR_RATE,
                sufficient_sims: SUFFICIENT_SIMS,
            },
            notes,
            false,
            None,
        )
    }

    /// E4（ADR-206 D4 · B5 前置）：敌方动作价值表（**双列同视角**）。
    ///
    /// 为什么用支付矩阵而不是镜像 `analyze(side=1)`：镜像分析给的是**敌方视角**胜率，
    /// 展示端必须做 `1−x` 翻转，符号错一次整列读反；而矩阵格子值按定义就是我方胜率
    /// （`values[i][j]` = 我 i / 敌 j 时我方胜率），两列天然同视角（L1-016 单一实现）。
    ///
    /// 每列值 = `max_i values[i][j]`（我方最优应对后的胜率），并同时给出最优应对动作，
    /// 让「若敌方这么做 → 我方胜率 X%，最佳应对：Y」一句成句。行按胜率**升序**
    /// （最危险在上，用户 2026-10-28 拍板 D4）。
    ///
    /// 返回 None = 矩阵不可构建（任一方裁剪后无动作）或格子值全非有限。
    pub fn analyze_enemy_actions(&self, state: &BattleState) -> Option<EnemyActionValuesOut> {
        let valuation = match self.mixing {
            AdvisorMixingMode::NashValueNet if self.value_evaluator.is_some() => {
                CellValuation::ValueNet
            }
            _ => CellValuation::Rollout {
                rollouts_per_cell: 6,
            },
        };
        let source = match valuation {
            CellValuation::ValueNet => "matrix_valuenet",
            _ => "matrix_rollout",
        };
        // 机体与纳什覆盖层同参（同口径 rollout/价值自举，避免两处行为分叉）。
        let machine = MctsAgent::new(
            Box::new(HabitWithUsagePriorSampler::from_model(self.enemy_model)),
            self.build_rollout_policy(),
            self.cfg.my_time_ms,
            self.cfg.max_turns,
            self.type_resolver,
        )
        .without_frontier_heuristics();
        let machine = match &self.value_evaluator {
            Some(ve) => machine.with_value_evaluator(ve.clone()),
            None => machine,
        };
        // 种子与 nash_mix_overlay 区分（0x5BD1E995 = MurmurHash 常数），避免同回合两次
        // 建矩阵复用同一随机序列使两处结果强相关。
        let mut rng = SimpleRng::from_seed((state.turn as u32) ^ NashSolver::DEFAULT_SEED ^ 0x5BD1_E995);
        let matrix = PayoffMatrixBuilder::with_valuation(valuation).build(
            state,
            self.my_side,
            self.enemy_side,
            &machine,
            &[],
            &mut rng,
        )?;
        let mut rows: Vec<EnemyActionValueOut> = Vec::with_capacity(matrix.opp_actions.len());
        for (j, act) in matrix.opp_actions.iter().enumerate() {
            let mut best_i: Option<usize> = None;
            let mut best = f64::NEG_INFINITY;
            for (i, row) in matrix.values.iter().enumerate() {
                if let Some(v) = row.get(j) {
                    if v.is_finite() && *v > best {
                        best = *v;
                        best_i = Some(i);
                    }
                }
            }
            let Some(best_i) = best_i else { continue };
            let response = matrix.my_actions.get(best_i);
            rows.push(EnemyActionValueOut {
                action_id: crate::deep_advisor::action_id_for(act),
                label: action_to_name(state, act, self.enemy_side),
                my_win_rate: round3(best),
                best_response_id: response
                    .map(crate::deep_advisor::action_id_for)
                    .unwrap_or_default(),
                best_response_label: response
                    .map(|a| action_to_name(state, a, self.my_side))
                    .unwrap_or_default(),
                best_response_win_rate: round3(best),
            });
        }
        if rows.is_empty() {
            return None;
        }
        rows.sort_by(|a, b| {
            a.my_win_rate
                .partial_cmp(&b.my_win_rate)
                .unwrap_or(std::cmp::Ordering::Equal)
        });
        Some(EnemyActionValuesOut {
            ok: true,
            source: source.to_string(),
            build_ms: matrix.build_ms as u64,
            my_action_count: matrix.my_actions.len(),
            enemy_actions: rows,
        })
    }

    /// ADR-087 · Nash 混合覆盖层：支付矩阵 + 虚构博弈求均衡频率。
    ///
    /// - Softmax 态（显式回退）恒返回 None；
    /// - NashValueNet 未挂评估器 → 按 NashRollout 处理（配置容错，不产生新 null 路径）；
    /// - 强制行 = MCTS 最优动作（防 R5 启发式截断使均衡表与 best_action 脱钩）；
    /// - 求解 RNG 由回合号派生种子（同局面同回合 ⇒ 同建议表，可复现；这是军师
    ///   建议层而非引擎结算，不适用 CORR-BATTLE-001 真随机口径）。
    fn nash_mix_overlay(
        &self,
        state: &BattleState,
        mcts_best: &BattleAction,
        win_rates: &HashMap<String, f64>,
    ) -> Option<(HashMap<String, f64>, f64)> {
        if self.mixing == AdvisorMixingMode::Softmax {
            return None;
        }
        let valuation = match self.mixing {
            AdvisorMixingMode::NashValueNet if self.value_evaluator.is_some() => {
                CellValuation::ValueNet
            }
            _ => CellValuation::Rollout { rollouts_per_cell: 6 },
        };

        // rollout 机体：与搜索 agent 同参（rollout 策略同档位口径、对手 = 随机采样）；
        // 挂了评估器则截断自举同步生效（与 NashMixAgent 机体同口径）。
        let machine = MctsAgent::new(
            Box::new(HabitWithUsagePriorSampler::from_model(self.enemy_model)),
            self.build_rollout_policy(),
            self.cfg.my_time_ms,
            self.cfg.max_turns,
            self.type_resolver,
        )
        .without_frontier_heuristics();
        let machine = match &self.value_evaluator {
            Some(ve) => machine.with_value_evaluator(ve.clone()),
            None => machine,
        };

        let mut rng = SimpleRng::from_seed((state.turn as u32) ^ NashSolver::DEFAULT_SEED);
        let matrix = PayoffMatrixBuilder::with_valuation(valuation).build(
            state,
            self.my_side,
            self.enemy_side,
            &machine,
            std::slice::from_ref(mcts_best),
            &mut rng,
        )?;
        let (mixed, game_value) = solve_equilibrium(&matrix, &mut rng);

        // 均衡频率表：被裁剪动作补 0.0 —— 与 action_win_rates 同 key 集（契约不变）。
        // 矩阵的行取自合法集，而搜索统计只覆盖**已铺开**的根层动作；统计若只覆盖一部分
        // 合法动作，矩阵里其余动作不进表，否则 key 集越过 action_win_rates。
        let mut freqs: HashMap<String, f64> =
            win_rates.keys().map(|k| (k.clone(), 0.0)).collect();
        for (action, &prob) in matrix.my_actions.iter().zip(mixed.iter()) {
            let name = action_to_name(state, action, self.my_side);
            if freqs.contains_key(&name) {
                freqs.insert(name, prob);
            }
        }

        // 防御校验：混合策略 Σ ≈ 1（虚构博弈按计数归一，正常必过；异常回退 softmax）。
        let sum: f64 = mixed.iter().sum();
        if !(0.999..=1.001).contains(&sum) {
            return None;
        }
        Some((freqs, game_value))
    }

    /// 决策标注（ADR-122 标注层，2026-10-15 · CORR-BATTLE-018）。
    ///
    /// 产出引擎实算的**事实提示**，只做解释与警示，不承载决策（建议恒出搜索）：
    /// 1. 击杀威胁：敌方已揭示技能经 **BattleEngine::calculate_skill_damage 引擎实算**
    ///    （口径②「能够用引擎的必须用引擎，禁止粗公式」）≥ 当前 HP；
    /// 2. 死切机制提示（存在击杀威胁时）：留场阵亡可为后排换取免费入场与下回合
    ///    完整出手权；主动换人消耗本回合——把机制账摆在明面，取舍由搜索定；
    /// 3. 禁足：换人不可用（剩余回合）；
    /// 4. 对位：当前精灵打敌方最佳克制倍率 < 1.0 的事实提示（非阈值规则）。
    ///
    /// 【已废除】旧 emergency_switch_check（Flutter _emergencySwitchCheck 三规则
    /// 移植）：HP<30%/克制<0.5/粗公式击杀威胁 → 跳过 MCTS 返回固定假胜率
    /// 0.45/0.40/0.35。规则定死、维度缺失（无死切/无出手权账/无合法性闸），
    /// 2026-10-15 用户裁定重做（ADR-122 P0）。
    fn build_decision_notes(&self, state: &BattleState) -> Vec<String> {
        let my_side = &state.sides[self.my_side];
        let opp_side = &state.sides[self.enemy_side];
        let my_pet = my_side.current_pet();
        let opp_pet = opp_side.current_pet();
        let mut notes = Vec::new();

        // 0. F-111（2026-10-16 用户拍板「军师只接标注层」）：**先验假设标注**——敌方当前
        // 宠的技能面含使用率先验常见配置兜底（非观测确证）时，明示哪些技是先验假设（先验只
        // 解释建议、不决定建议；决策主链不动，防 mcts_prior 同款搜索污染）。
        let prior_db = crate::perception::belief::BuildPriorDB::current();
        if let Some(db) = prior_db.as_deref() {
            let runtime_skills = opp_pet.runtime_skills();
            let known: std::collections::HashSet<&str> = runtime_skills
                .iter()
                .map(|s| s.name.as_str())
                .collect();
            // 2026-11-01（报障 #53 生产实机）：多套常见配装同技重复——
            // `prior_skill_hints` 内部按名去重（L1-016 单点实现），取前 3。
            if let Some(assumed) = db.prior_skill_hints(&opp_pet.spec.name, &known, 3) {
                notes.push(format!(
                    "先验假设：敌方「{}」另有未揭示技按常见配置假设 {}（非真值，仅威胁预判参考）",
                    opp_pet.spec.name,
                    assumed.join("、")
                ));
            }
        }

        // 1. 击杀威胁（引擎实算，能耗足够的已揭示攻击技才构成本回合威胁）
        // 2026-12-25：改用 `predict_skill_damage`（与 1.9 预计算同源单点，含特性威力
        // 如冰钻 +10%/能耗点、永久技能覆写 `skill_power_delta` 如落雷累加 +40、固定威力
        // 通道与防御方减伤）；旧调用传 0 特性威力/0 固定威力 ⇒ 威胁被系统低估。
        let engine = BattleEngine::new(None, None, self.type_resolver);
        let mut kill_threats = 0usize;
        for skill in opp_pet.runtime_skills() {
            if is_non_attack_skill(&skill) || skill.power <= 0 {
                continue;
            }
            if skill.energy_cost > opp_pet.energy {
                continue;
            }
            let damage = battle_core::engine::pre_turn_phase_resolver::predict_skill_damage(
                state,
                &engine,
                self.enemy_side,
                self.my_side,
                &skill,
            );
            if damage >= my_pet.current_hp {
                kill_threats += 1;
                if kill_threats <= 2 {
                    notes.push(format!(
                        "击杀威胁：敌方【{}】引擎实算约 {} 伤害 ≥ 当前 HP {}",
                        skill.name, damage, my_pet.current_hp
                    ));
                }
            }
        }
        if kill_threats > 2 {
            notes.push(format!(
                "击杀威胁：敌方另有 {} 个已揭示技能可击杀当前精灵",
                kill_threats - 2
            ));
        }

        // 2. 死切机制提示（仅在存在击杀威胁时摆账；机制事实，非动作指令）
        if kill_threats > 0 {
            notes.push(
                "死切机制：留场阵亡可为后排换取免费入场与下回合完整出手权；\
                 主动换人消耗本回合（换入宠仅迅捷可动）"
                    .to_string(),
            );
        }

        // 3. 禁足（换人不可用——合法性由动作生成器保证，这里只做提示）
        if my_pet.switch_lock_turns > 0 {
            notes.push(format!(
                "禁足：换人不可用（剩余 {} 回合）",
                my_pet.switch_lock_turns
            ));
        }

        // 4. 对位事实
        let my_best_mult = best_attack_mult(my_pet, opp_pet, self.type_resolver);
        if my_best_mult < 1.0 {
            notes.push(format!(
                "对位：当前精灵打敌方最佳克制倍率仅 {:.1}（可能久攻不下，取舍见动作价值表）",
                my_best_mult
            ));
        }

        // 5. 或携未揭示技（P1-1 · 使用率先验，参考使用率）：只报「存在 + 使用率」，
        //    不估伤害——未揭示技能在引擎侧无威力/属性实参（技能表不入 Rust Core），
        //    口径②「能用引擎必须用引擎」之下禁止用粗公式补估（CORR-BATTLE-018②）。
        if let Some(db) = crate::perception::belief::BuildPriorDB::current() {
            let opp_skills = opp_pet.runtime_skills();
            let revealed: std::collections::HashSet<&str> =
                opp_skills.iter().map(|s| s.name.as_str()).collect();
            if let Some(shares) = db.skill_share.get(&opp_pet.spec.name) {
                let mut unrev: Vec<(&String, f64)> = shares
                    .iter()
                    .filter(|(n, _)| !revealed.contains(n.as_str()))
                    .map(|(n, s)| (n, *s))
                    .collect();
                unrev.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
                for (name, share) in unrev.iter().take(2) {
                    notes.push(format!(
                        "或携未揭示技【{}】（该形态参考使用率 {:.0}%）——威胁待其揭示后引擎实算",
                        name,
                        share * 100.0
                    ));
                }
            }
        }

        // 5b. 参考配装先验（性格/天分，非真值；使用率先验表热更；只作提示不承载决策）。
        if let Some(db) = prior_db.as_deref() {
            if let Some(parts) = db.prior_build_hints(&opp_pet.spec.name) {
                notes.push(format!("参考配装先验（非真值）：{}", parts.join("；")));
            }
        }

        // 6. 速度线（P1-2 · 速度线含特性影响）：有效速度经 effective_stats 计算，
        //    特性条件加成（TraitAwareHooks × TraitRegistry）已含在内——禁止只比裸速度。
        //    敌侧为协议可见基底口径（EV 不可见），以实际出手为准；同速 = 先手真实随机
        //    （CORR-BATTLE-016）。
        let hooks = TraitAwareHooks::new(TraitRegistry::default_registry());
        let my_speed = my_pet
            .effective_stats(&|stat| hooks.get_conditional_stat_bonus(state, self.my_side, stat))
            .speed;
        let opp_speed = opp_pet
            .effective_stats(&|stat| hooks.get_conditional_stat_bonus(state, self.enemy_side, stat))
            .speed;
        if my_speed == opp_speed {
            notes.push(format!("速度线：同速 {}（先手真实随机）", my_speed));
        } else {
            let (who, a, b) = if my_speed > opp_speed {
                ("我方", my_speed, opp_speed)
            } else {
                ("敌方", opp_speed, my_speed)
            };
            notes.push(format!(
                "速度线：{who}占先（有效速度 {a} vs {b}，含特性修正；以实际出手为准）"
            ));
        }

        // 7. 对手习惯（P2 · 局内动态观测，口径③）：动作档分布 + 残血行为倾向——
        //    只报本局在线统计（随会话丢弃），不做习惯库先验；观测不足不出数。
        if let Some(dist) = self.enemy_model.habit_kind_distribution() {
            let mut line = format!(
                "对手习惯（{} 回合观测）：攻击 {:.0}% / 换人 {:.0}% / 其他 {:.0}%",
                self.enemy_model.observed_turns(),
                dist[0] * 100.0,
                dist[1] * 100.0,
                dist[2] * 100.0
            );
            if let Some(low) = self.enemy_model.habit_low_hp_kind_distribution() {
                line.push_str(&format!(
                    "；残血时攻击 {:.0}% / 换人 {:.0}%",
                    low[0] * 100.0,
                    low[1] * 100.0
                ));
            }
            notes.push(line);
        }

        notes
    }

    fn build_recommendation_reason(
        &self,
        state: &BattleState,
        action: &BattleAction,
        win_rate: f64,
    ) -> String {
        let mut parts = Vec::<String>::new();
        let my_pet = state.sides[self.my_side].current_pet().clone();
        let enemy_pet = state.sides[self.enemy_side].current_pet().clone();

        if let BattleAction::UseSkill { skill_index, .. } = action {
            let skills = my_pet.runtime_skills();
            if let Some(skill) = skills.get(*skill_index) {
                if skill.power > 0 {
                    let mult = (self.type_resolver)(&skill.r#type, &enemy_pet.spec.types);
                    if mult > 1.0 {
                        parts.push(format!("属性克制（×{mult:.1}）"));
                    }
                }
            }
        }
        if let BattleAction::SwitchPet { .. } = action {
            parts.push("切换优势对位".to_string());
        }
        if win_rate > 0.6 {
            parts.push("高胜率操作".to_string());
        } else if win_rate < 0.4 {
            parts.push("当前局面不利，谨慎操作".to_string());
        }
        if parts.is_empty() {
            parts.push("MCTS 搜索最优解".to_string());
        }
        parts.join("，")
    }

    /// 规则兜底推荐（ADR-298 D4-3）：**只从合法集里选**。
    ///
    /// 旧实现自己从 `runtime_skills()` 构造 `use_skill:{i}`，只按「威力最高且
    /// 能量够」挑——不查冷却 / 蓄力锁定 / 槽位禁用 / 防御共享锁 / 眩晕，是
    /// 「给出不在合法动作内的决策」的直接来源之一（DBT-ML-014 / ADR-298 B6）。
    ///
    /// 现在 [legal] 由引擎 `LegalActionGenerator` 产出（同一决策点），本函数
    /// 只做**排序偏好**：最高威力伤害技 → 聚能 → 合法集首项。
    /// 合法集为空（终局 / 被跳过）时返回"无合法动作"并标 `degraded`
    /// （禁止静默给一个假推荐，L1-019）。
    fn fallback_recommendation(
        &self,
        state: &BattleState,
        legal: &[BattleAction],
    ) -> ActionRecommendationOut {
        let skills = battle_core::engine::runtime_skills_for_side(state, self.my_side);
        let base = |best_action: String,
                    best_label: String,
                    action_id: String,
                    reason: String,
                    degraded: bool,
                    degraded_reason: Option<String>| ActionRecommendationOut {
            best_action,
            action_id,
            win_rate: 0.5,
            reason,
            alternatives: Vec::new(),
            mixed_strategy: None,
            action_win_rates: None,
            action_ids: None,
            long_term_win_rate: None,
            baseline_win_rate: None,
            action_win_rate_deltas: None,
            action_visits: None,
            // 规则兜底不跑搜索：迭代数 0 而不是 null，便于消费方区分
            // 「搜索跑了但没迭代」与「根本没走搜索」（L1-019）。
            simulations: Some(0),
            annotations: None,
            turn: Some(state.turn),
            state_fingerprint: Some(crate::deep_advisor::state_fingerprint(state)),
            identity_fingerprint: Some(crate::deep_advisor::identity_fingerprint(state)),
            degraded,
            degraded_reason,
            // ADR-460 D4 新增字段的兜底缺省：规则兜底不跑搜索 ⇒ 无动作行、不充分。
            // `best_action_label` 照常给（统一命名口径），否则消费端迁移后主卡无字可显。
            actions: Vec::new(),
            best_action_label: best_label,
            search_status: SearchStatus::Finished.as_str().to_string(),
            root_visits: 0,
            sufficiency: crate::advisor_presentation::OverallSufficiency::Insufficient
                .as_str()
                .to_string(),
            recommendation_ready: false,
            tie_break_applied: false,
            tie_break_note: None,
            min_visits_for_rate: MIN_VISITS_FOR_RATE,
            sufficient_sims: SUFFICIENT_SIMS,
        };

        // 1) 合法集内的最高威力伤害技（能量/冷却/蓄力等已由引擎裁定，不再自查）
        let best_attack = legal
            .iter()
            .filter_map(|a| match a {
                BattleAction::UseSkill { skill_index, .. } => skills
                    .get(*skill_index)
                    .filter(|s| s.power > 0)
                    .map(|s| (*skill_index, s)),
                _ => None,
            })
            .max_by_key(|(_, s)| s.power);
        if let Some((idx, skill)) = best_attack {
            let action = BattleAction::UseSkill {
                skill_index: idx,
                use_resonance: false,
                skill_choice: None,
            };
            return base(
                skill.name.clone(),
                action_label(state, self.my_side, &action),
                crate::deep_advisor::action_id_for(&action),
                "基于规则推荐（合法集内最高威力技能）".to_string(),
                false,
                None,
            );
        }

        // 2) 聚能（引擎注入的通用回复技，合法集内才可用；浪费聚能同样跳过，
        // 满能量/高能量不因「能量不足，建议回复」规则兜底而误推聚能）
        if let Some((idx, _)) = legal.iter().find_map(|a| match a {
            BattleAction::UseSkill { skill_index, .. }
                if !is_wasteful_gather(state, self.my_side, a) =>
            {
                skills
                    .get(*skill_index)
                    .filter(|s| s.is_common)
                    .map(|s| (*skill_index, s))
            }
            _ => None,
        }) {
            let action = BattleAction::UseSkill {
                skill_index: idx,
                use_resonance: false,
                skill_choice: None,
            };
            return base(
                "聚能".to_string(),
                action_label(state, self.my_side, &action),
                crate::deep_advisor::action_id_for(&action),
                "能量不足，建议回复".to_string(),
                false,
                None,
            );
        }

        // 3) 合法集首项（换人 / 仅共鸣 / 等待）
        if let Some(action) = legal.first() {
            return base(
                action_to_name(state, action, self.my_side),
                action_label(state, self.my_side, action),
                crate::deep_advisor::action_id_for(action),
                "按合法动作集兜底".to_string(),
                false,
                None,
            );
        }

        // 4) 合法集为空：无法给出动作（终局 / 跳过方），明确标记而不是编一个
        base(
            "无合法动作".to_string(),
            String::new(),
            String::new(),
            "当前无合法动作（终局或本回合被跳过）".to_string(),
            true,
            Some("合法动作集为空：不产出可执行建议".to_string()),
        )
    }

    // ════════════════════════════════════════════════════════════
    //  敌方操作预测（敌方侧搜索在作业里；此处只装配）
    // ════════════════════════════════════════════════════════════

    /// 敌方预测装配（ADR-460 D3.2：不搜索，读作业里敌方树的根层统计）。
    fn assemble_enemy_prediction(
        &self,
        state: &BattleState,
        progress: &AdvisorProgress,
    ) -> EnemyPredictionOut {
        let stats: Vec<(BattleAction, ActionStats)> = progress.enemy_stats.clone();
        if stats.is_empty() {
            return EnemyPredictionOut {
                confidence: 0.0,
                predictions: Vec::new(),
            };
        }

        let total_visits: u64 = stats.iter().map(|s| u64::from(s.1.visits)).sum();
        if total_visits == 0 {
            return EnemyPredictionOut {
                confidence: 0.0,
                predictions: Vec::new(),
            };
        }

        // 按访问次数降序（对齐 Flutter _predictEnemyActions：visits 分布 ≈ 预测概率）
        let mut sorted: Vec<(&BattleAction, &ActionStats)> =
            stats.iter().map(|(a, s)| (a, s)).collect();
        sorted.sort_by(|a, b| {
            b.1.visits
                .cmp(&a.1.visits)
                .then_with(|| b.1.total_reward.partial_cmp(&a.1.total_reward).unwrap_or(std::cmp::Ordering::Equal))
        });

        let predictions: Vec<PredictedAction> = sorted
            .iter()
            .take(3)
            .map(|(action, s)| PredictedAction {
                name: action_to_name(state, action, self.enemy_side),
                action_id: battle_action_id(action),
                label: action_label(state, self.enemy_side, action),
                probability: s.visits as f64 / total_visits as f64,
                threat_level: self.assess_threat(state, action).to_string(),
            })
            .collect();

        let top_prob = predictions.first().map(|p| p.probability).unwrap_or(0.0);
        let confidence = top_prob * 0.7
            + ((total_visits as f64 / 800.0).min(1.0)) * 0.3;

        EnemyPredictionOut {
            confidence,
            predictions,
        }
    }

    /// 威胁等级评估（对齐 Flutter _assessThreat：高克制≥2.0 / 中克制>1.0 / 换人中 / 其余低）。
    fn assess_threat(&self, state: &BattleState, action: &BattleAction) -> ThreatLevel {
        let enemy_side = &state.sides[self.enemy_side];
        let my_side = &state.sides[self.my_side];
        if let BattleAction::UseSkill { skill_index, .. } = action {
            let enemy_pet = enemy_side.current_pet().clone();
            let my_pet = my_side.current_pet().clone();
            let skills = enemy_pet.runtime_skills();
            if let Some(skill) = skills.get(*skill_index) {
                if skill.power > 0 {
                    let mult = (self.type_resolver)(&skill.r#type, &my_pet.spec.types);
                    if mult >= 2.0 {
                        return ThreatLevel::High;
                    }
                    if mult > 1.0 {
                        return ThreatLevel::Medium;
                    }
                }
            }
        }
        if let BattleAction::SwitchPet { .. } = action {
            return ThreatLevel::Medium;
        }
        ThreatLevel::Low
    }

    // ════════════════════════════════════════════════════════════
    //  博弈倾向 + 风险提示 + 局面总结
    // ════════════════════════════════════════════════════════════

    fn tendency_out(&self) -> TendencyOut {
        let summary: TendencySummary = self.enemy_model.tendency();
        tendency_to_out(&summary)
    }

    fn build_risk_alert(&self, state: &BattleState, prediction: &EnemyPredictionOut) -> Option<String> {
        let mut alerts = Vec::<String>::new();

        if let Some(first) = prediction
            .predictions
            .iter()
            .find(|p| p.threat_level == "high" && p.probability > 0.3)
        {
            alerts.push(format!("敌方高概率使用 {}（威胁高）", first.name));
        }

        let my_pet = state.sides[self.my_side].current_pet();
        let my_hp_percent = hp_ratio(my_pet);
        if my_hp_percent < 0.3 {
            alerts.push("我方 HP 低于 30%，注意换人或防御".to_string());
        }

        let my_lives = state.sides[self.my_side].lives;
        let enemy_lives = state.sides[self.enemy_side].lives;
        if my_lives < enemy_lives {
            alerts.push(format!(
                "命数劣势（{my_lives} vs {enemy_lives}），不可再失"
            ));
        }

        if alerts.is_empty() {
            None
        } else {
            Some(alerts.join("；"))
        }
    }
}

/// 局面总结（对齐 Flutter _buildSituationSummary：胜率% + 命数）。
///
/// ADR-460 D4.4：摘要里的胜率与动作表**同源**——取推荐动作那一行的访问数与 Q，过同一道
/// 充分性闸；样本不足时不写百分比（如实说「评估中」），不再由前端改写摘要文本。
fn build_situation_summary(
    state: &BattleState,
    recommendation: &ActionRecommendationOut,
) -> String {
    let my_lives = state.sides[0].lives;
    let enemy_lives = state.sides[1].lives;
    let best = recommendation
        .actions
        .iter()
        .find(|row| row.action_id == recommendation.action_id);
    let Some(win_pct) = best.and_then(|row| summary_win_pct(row.visits, row.win_rate)) else {
        return format!(
            "局面评估中（已推演 {} 次，样本尚不足），命数 {my_lives} vs {enemy_lives}",
            recommendation.simulations.unwrap_or(0)
        );
    };

    if recommendation.win_rate > 0.6 {
        format!(
            "局面优势（胜率 {win_pct}%），命数 {my_lives} vs {enemy_lives}，保持压制"
        )
    } else if recommendation.win_rate < 0.4 {
        format!(
            "局面劣势（胜率 {win_pct}%），命数 {my_lives} vs {enemy_lives}，谨慎操作"
        )
    } else {
        format!("局面均势（胜率 {win_pct}%），命数 {my_lives} vs {enemy_lives}")
    }
}

/// 决策点种子（ADR-460 D3.4）：取决策点状态指纹——同一决策点（同局面）⇒ 同种子，
/// 分步搜索与一次性搜索、不同宿主之间可逐值对账。
///
/// 公开给 wasm / FFI 宿主：作业的种子必须由 Rust 从决策点派生，宿主不传（L1-018：
/// 入参不得接收引擎可推导的值），否则不同宿主各自播种就无法对账。
pub fn decision_seed(state: &BattleState) -> u64 {
    u64::from_str_radix(&crate::deep_advisor::state_fingerprint(state), 16).unwrap_or(0)
}

/// 动作展示名——**合法集投影口径**（ADR-460 D4.5 的统一命名：技能名〔明/暗〕〔＋共鸣〕/
/// 换上·X / 共鸣魔法 / 等待），与合法动作集 label 逐字相同。
/// 投影不可用（侧不存在）时回落旧命名，不产生空串。
fn action_label(state: &BattleState, side_idx: usize, action: &BattleAction) -> String {
    crate::deep_advisor::project_single_action(state, side_idx, action)
        .map(|row| row.label)
        .unwrap_or_else(|| action_to_name(state, action, side_idx))
}

/// 威胁等级（内部枚举，输出为 "high"/"medium"/"low" 字符串）。
enum ThreatLevel {
    Low,
    Medium,
    High,
}

impl ToString for ThreatLevel {
    fn to_string(&self) -> String {
        match self {
            ThreatLevel::High => "high",
            ThreatLevel::Medium => "medium",
            ThreatLevel::Low => "low",
        }
        .to_string()
    }
}

/// EnemyModel 倾向摘要 → 输出结构（含 UI 中文标签，对齐 Flutter TendencyAnalysis）。
fn tendency_to_out(summary: &TendencySummary) -> TendencyOut {
    TendencyOut {
        primary_style: summary.primary.name().to_string(),
        primary_label: summary.primary.label().to_string(),
        primary_probability: summary.primary_probability,
        secondary_style: summary.secondary.name().to_string(),
        secondary_label: summary.secondary.label().to_string(),
        secondary_probability: summary.secondary_probability,
        confidence: summary.confidence.name().to_string(),
        confidence_label: summary.confidence.label().to_string(),
        confidence_description: summary.confidence.description().to_string(),
        suggestion: summary.suggestion.clone(),
    }
}

// ════════════════════════════════════════════════════════════
//  辅助方法（对齐 Flutter _actionToName 等纯函数）
// ════════════════════════════════════════════════════════════

/// 动作 → 人类可读展示名。
///
/// 2026-10-24：补全 `use_resonance` 与 `skill_choice` 两个维度——此前两者都被丢弃，
/// 「火苗」与「火苗+共鸣」在 `action_win_rates` / `mixed_strategy`（以展示名为 key）
/// 里同名互相覆盖，推荐行也无法表达共鸣决策。
fn action_to_name(state: &BattleState, action: &BattleAction, side_idx: usize) -> String {
    let base = match action {
        BattleAction::UseSkill {
            skill_index,
            skill_choice,
            use_resonance,
        } => {
            // 2026-12-16（七问 Q2）：愿力强化 2.1 替换首技能（索引 0）为愿力冲击；决策期
            // runtime 仍是原技能名 ⇒ 按真实结算技能取名，避免把「愿力冲击＋共鸣」叫作
            // 「晒太阳＋共鸣」。
            let name = if *use_resonance && *skill_index == 0 {
                battle_core::engine::resonance_willpower_strike(state, side_idx)
                    .map(|w| w.name)
                    .unwrap_or_else(|| skill_name_at(state, side_idx, *skill_index))
            } else {
                skill_name_at(state, side_idx, *skill_index)
            };
            match skill_choice {
                Some(SkillChoice::Light) => format!("{name}（明）"),
                Some(SkillChoice::Dark) => format!("{name}（暗）"),
                None => name,
            }
        }
        BattleAction::SwitchPet { pet_index, .. } => {
            format!("换人→{}", pet_name_at(&state.sides[side_idx], *pet_index))
        }
        BattleAction::ResonanceOnly => "仅共鸣".to_string(),
        // 等待（眩晕时的空动作）：展示名「等待」。
        BattleAction::Wait => "等待".to_string(),
    };
    let use_resonance = match action {
        BattleAction::UseSkill { use_resonance, .. }
        | BattleAction::SwitchPet { use_resonance, .. } => *use_resonance,
        BattleAction::ResonanceOnly => false,
        BattleAction::Wait => false,
    };
    if use_resonance {
        format!("{base}＋共鸣")
    } else {
        base
    }
}

/// 动作 → 结构化标识（单点编码 = [`crate::deep_advisor::action_id_for`]，
/// 与合法动作集同一词法，深度参与档回落锚点，ADR-071 D2）。
fn battle_action_id(action: &BattleAction) -> String {
    crate::deep_advisor::action_id_for(action)
}

fn skill_name_at(state: &BattleState, side_idx: usize, skill_index: usize) -> String {
    // 索引空间 = 行动技能面（含共鸣「愿力强化」授予的愿力冲击；与合法动作 /
    // 伤害预览同源，否则愿力冲击会在此退化成「技能N」，与 deep_advisor 的
    // 「愿力冲击」标签撞成两套名字，`action_win_rates` 的 key 也会分叉）。
    let skills = battle_core::engine::runtime_skills_for_side(state, side_idx);
    skills
        .get(skill_index)
        .map(|s| s.name.clone())
        .unwrap_or_else(|| format!("技能{skill_index}"))
}

fn pet_name_at(side: &BattleSide, pet_index: usize) -> String {
    side.pets
        .get(pet_index)
        .map(|p| p.spec.name.clone())
        .unwrap_or_else(|| format!("精灵{pet_index}"))
}

fn win_rate(s: &ActionStats) -> f64 {
    if s.visits > 0 {
        s.total_reward / s.visits as f64
    } else {
        0.0
    }
}

/// 动作价值表排序（2026-11-06 修）：按**平均回报 Q（= 胜率）**降序。
///
/// **旧口径**（按 `total_reward` = visits × Q 降序，注释称对齐 Flutter
/// `_analyzeMyActions`）把访问次数混进了"哪个动作更好"：先展开、多拿访问的
/// 动作天然占优，于是会出现「推荐动作 0.60，而动作表里另一个动作 0.90」的
/// 自相矛盾——用户读到的"AI 决策无法理解"有一半来自这里。
///
/// **并列兜底**：Q 相同（含 visits=0 的并列）时依次按 visits 降序（证据更多者
/// 优先）、**语义动作优先级**、最后才 `action_id` 升序。
///
/// 2026-11-10 实机（用户报「军师最优打法一直显示仅共鸣」）：旧实现并列兜底直接比
/// `action_id` 字典序，而 `resonance_only`（r）恒小于 `switch_pet`（s）/`use_skill`（u）
/// ⇒ 一旦估值饱和或全并列（敌方占位假终局），推荐动作永远是「仅共鸣」。现在并列时先按
/// [`tie_break_key`] 取语义优先级（攻击技 > 其他技 > 聚能 > 换人 > 仅共鸣 > 等待），
/// 字符串序只作最终确定性兜底。
fn rank_actions<'a>(
    stats: &'a HashMap<BattleAction, ActionStats>,
    state: &BattleState,
    side_idx: usize,
) -> Vec<(&'a BattleAction, &'a ActionStats)> {
    let mut sorted: Vec<(&BattleAction, &ActionStats)> = stats.iter().collect();
    sorted.sort_by(|a, b| {
        win_rate(b.1)
            .partial_cmp(&win_rate(a.1))
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| b.1.visits.cmp(&a.1.visits))
            .then_with(|| {
                tie_break_key(state, side_idx, a.0).cmp(&tie_break_key(state, side_idx, b.0))
            })
            .then_with(|| {
                crate::deep_advisor::action_id_for(a.0)
                    .cmp(&crate::deep_advisor::action_id_for(b.0))
            })
    });
    sorted
}

/// 并列兜底的语义优先级（越小越优先）：攻击技（威力降序）> 其他技能 > 聚能 > 换人 >
/// 仅共鸣 > 等待。第二元素 = 攻击技按威力降序（存负值）。
fn tie_break_key(state: &BattleState, side_idx: usize, action: &BattleAction) -> (u8, i32) {
    match action {
        BattleAction::UseSkill { skill_index, .. } => {
            let skills = battle_core::engine::runtime_skills_for_side(state, side_idx);
            match skills.get(*skill_index) {
                Some(sk) if sk.power > 0 => (0, -(sk.power as i32)),
                Some(sk) if sk.is_common => (2, 0),
                _ => (1, 0),
            }
        }
        BattleAction::SwitchPet { .. } => (3, 0),
        BattleAction::ResonanceOnly => (4, 0),
        BattleAction::Wait => (5, 0),
    }
}

/// 三位小数取整（展示/契约用；避免 f64 尾差把 0.42 写成 0.41999999）。
fn round3(v: f64) -> f64 {
    (v * 1000.0).round() / 1000.0
}

fn hp_ratio(pet: &PetBattleState) -> f64 {
    if pet.max_hp > 0 {
        pet.current_hp as f64 / pet.max_hp as f64
    } else {
        1.0
    }
}

/// 是否技能是聚能/状态技能（对「克制倍率/击杀估算」忽略）。
fn is_non_attack_skill(skill: &battle_core::models::battle_skill_spec::BattleSkillSpec) -> bool {
    skill.name == "聚能" || skill.category == "status"
}

/// 精灵对敌方的最佳攻击克制倍率（遍历非聚能/状态技能取 max）。
fn best_attack_mult(
    attacker: &PetBattleState,
    opp_pet: &PetBattleState,
    resolver: TypeEffectivenessResolverFn,
) -> f64 {
    let mut best = 0.0;
    for skill in attacker.runtime_skills() {
        if is_non_attack_skill(&skill) {
            continue;
        }
        let mult = resolver(&skill.r#type, &opp_pet.spec.types);
        if mult > best {
            best = mult;
        }
    }
    best
}

/// 是否有健康后备（HP > 50% 且未阵亡且非当前出战）。
/// 【已废除】旧三规则短路专用辅助（has_healthy_backup/best_switch_target/
/// has_kill_threat）随 emergency_switch_check 一并删除（ADR-122 P0）；
/// 击杀威胁判定改用引擎实算（build_decision_notes 内 BattleEngine）。

#[cfg(test)]
mod tests {
    use super::*;
    use battle_core::models::battle_pet_spec::BattlePetSpec;
    use battle_core::models::battle_skill_spec::BattleSkillSpec;
    use battle_core::models::battle_state::BattleSide;
    use crate::enemy_model::TacticalStyle;

    /// 无捕获克制解析 mock（全 1.0 倍率）。
    fn mock_resolver(_attack: &str, _defend: &[String]) -> f64 {
        1.0
    }

    /// 2026-11-06：动作价值表按 **Q（胜率）** 排序，而不是 `visits × Q`。
    ///
    /// 旧口径下「9 次访问 × 60% = 5.4」压过「3 次访问 × 90% = 2.7」，于是
    /// 推荐 60% 的动作、而表里另有 90% 的动作——用户读到的"决策无法理解"
    /// 有一半来自这个口径错位。
    #[test]
    fn rank_actions_prefers_q_over_visits_times_q() {
        let low_q_many_visits = BattleAction::SwitchPet {
            pet_index: 1,
            use_resonance: false,
        };
        let high_q_few_visits = BattleAction::UseSkill {
            skill_index: 0,
            use_resonance: false,
            skill_choice: None,
        };
        let mut stats = HashMap::new();
        stats.insert(low_q_many_visits.clone(), ActionStats::new(9, 5.4)); // Q=0.60
        stats.insert(high_q_few_visits.clone(), ActionStats::new(3, 2.7)); // Q=0.90

        let st = state_with(
            100,
            100,
            vec![skill("撞击", 40, "normal", "physical", 5)],
            vec![skill("撞击", 40, "normal", "physical", 5)],
            100,
        );
        let ranked = rank_actions(&stats, &st, 0);

        assert_eq!(
            ranked[0].0, &high_q_few_visits,
            "Q=0.90 的动作必须排在 Q=0.60 之前（不得按累计回报排序）"
        );
        assert!((win_rate(ranked[0].1) - 0.9).abs() < 1e-9);
    }

    /// 同 Q 时必须确定性排序（visits 降序 → action_id 兜底）：
    /// `stats` 是 HashMap，不兜底则同一局面两次调用的推荐可能不同。
    #[test]
    fn rank_actions_is_deterministic_on_ties() {
        let a = BattleAction::UseSkill {
            skill_index: 1,
            use_resonance: false,
            skill_choice: None,
        };
        let b = BattleAction::SwitchPet {
            pet_index: 2,
            use_resonance: false,
        };
        let mut s1 = HashMap::new();
        s1.insert(a.clone(), ActionStats::new(4, 2.0));
        s1.insert(b.clone(), ActionStats::new(4, 2.0));
        let mut s2 = HashMap::new();
        s2.insert(b.clone(), ActionStats::new(4, 2.0));
        s2.insert(a.clone(), ActionStats::new(4, 2.0));

        let st = state_with(
            100,
            100,
            vec![skill("撞击", 40, "normal", "physical", 5)],
            vec![skill("撞击", 40, "normal", "physical", 5)],
            100,
        );
        let first = rank_actions(&s1, &st, 0);
        let second = rank_actions(&s2, &st, 0);

        assert_eq!(first[0].0, second[0].0, "并列时的首位必须稳定");
        assert_eq!(first[1].0, second[1].0, "并列时的次序必须稳定");
    }

    /// 2026-11-10 实机回归（用户报「军师最优打法一直显示仅共鸣」）：
    /// 估值全并列时（占位假终局 → 每个动作 Q 都是 1.00），旧实现按 `action_id`
    /// 字典序兜底，`resonance_only`（r）恒排最前 ⇒ 推荐永远是「仅共鸣」。
    /// 现口径：并列先按语义优先级——最高威力攻击技 > … > 仅共鸣。
    #[test]
    fn tied_actions_prefer_strongest_attack_over_resonance_only() {
        let st = state_with(
            100,
            100,
            vec![
                skill("弱击", 40, "normal", "physical", 5),
                skill("重击", 90, "normal", "physical", 5),
            ],
            vec![skill("撞击", 40, "normal", "physical", 5)],
            100,
        );
        let weak = BattleAction::UseSkill {
            skill_index: 0,
            use_resonance: false,
            skill_choice: None,
        };
        let strong = BattleAction::UseSkill {
            skill_index: 1,
            use_resonance: false,
            skill_choice: None,
        };
        let res = BattleAction::ResonanceOnly;
        let mut stats = HashMap::new();
        for a in [res.clone(), weak.clone(), strong.clone()] {
            // 全并列：Q=1.00、visits 相同（实机饱和形态）。
            stats.insert(a, ActionStats::new(8, 8.0));
        }

        let ranked = rank_actions(&stats, &st, 0);

        assert_eq!(ranked[0].0, &strong, "并列时取威力最高的攻击技");
        assert_eq!(ranked[1].0, &weak, "次高威力攻击技第二");
        assert_eq!(ranked[2].0, &res, "仅共鸣只能在并列末尾，不得因字典序抢首位");
    }

    /// 构造测试状态：side0 当前精灵 [name]（hp/max），后备一只健康；side1 一只。
    fn state_with(
        my_hp: i32,
        my_max: i32,
        my_skills: Vec<BattleSkillSpec>,
        opp_skills: Vec<BattleSkillSpec>,
        opp_hp: i32,
    ) -> BattleState {
        let pet = |name: &str, hp: i32, max_hp: i32, skills: Vec<BattleSkillSpec>| {
            let spec = BattlePetSpec {
                name: name.to_string(),
                stats: Default::default(),
                skills,
                ..Default::default()
            };
            PetBattleState {
                spec,
                current_hp: hp,
                max_hp,
                energy: 50,
                energy_cap: 50,
                ..Default::default()
            }
        };
        let side0 = BattleSide {
            pets: vec![
                pet("我方A", my_hp, my_max, my_skills),
                // 后备必须带可负担攻击技能：MCTS rollout 中登场后引擎技能阶段依赖
                // runtime skills 非空（skill_phase_resolver 按技能索引取 spec.skills）。
                pet("我方后备B", 90, 100, vec![skill("撞击", 40, "normal", "physical", 5)]),
            ],
            current_idx: 0,
            lives: 4,
            ..Default::default()
        };
        let side1 = BattleSide {
            pets: vec![pet("敌方X", opp_hp, opp_hp, opp_skills)],
            current_idx: 0,
            lives: 4,
            ..Default::default()
        };
        BattleState {
            sides: vec![side0, side1],
            turn: 2,
            ..Default::default()
        }
    }

    fn skill(name: &str, power: i32, r#type: &str, category: &str, cost: i32) -> BattleSkillSpec {
        BattleSkillSpec {
            name: name.to_string(),
            power,
            r#type: r#type.to_string(),
            category: category.to_string(),
            energy_cost: cost,
            ..Default::default()
        }
    }

    fn model_with_observations(count: usize) -> EnemyModel {
        let mut m = EnemyModel::new();
        for _ in 0..count {
            m.observe_kind(crate::enemy_model::EnemyActionKind::Attack, "测试".to_string());
        }
        m
    }

    /// ADR-298 D4-2 核心：**生产输出的 action_id 必须落在引擎合法集内**。
    /// 这条断言覆盖搜索路径 + 硬闸 + 兜底三段的合成结果。
    #[test]
    fn analyze_output_is_always_within_legal_actions() {
        use battle_core::engine::legal_action_generator::LegalActionGenerator;
        let empty_model = EnemyModel::new();
        let state = state_with(
            80,
            100,
            vec![
                skill("撞击", 40, "normal", "physical", 5),
                skill("强化", 0, "normal", "status", 3),
            ],
            vec![skill("水枪", 30, "water", "magical", 7)],
            150,
        );
        let legal_ids: std::collections::HashSet<String> = LegalActionGenerator
            .generate_actions(&state, 0)
            .iter()
            .map(crate::deep_advisor::action_id_for)
            .collect();
        assert!(!legal_ids.is_empty(), "夹具应至少有 1 个合法动作");

        let advisor = BattleAdvisor::new(
            AdvisorTimeConfig {
                my_time_ms: 30,
                enemy_time_ms: 20,
                max_turns: 40,
                use_heuristic_rollout: false,
            },
            mock_resolver,
            &empty_model,
            0,
            1,
        );
        let out = advisor.analyze(&state);
        assert!(
            legal_ids.contains(&out.my_recommendation.action_id),
            "推荐必须 ∈ 合法动作集：{} ∉ {:?}",
            out.my_recommendation.action_id,
            legal_ids
        );
        // D4-1：决策点坐标必须随建议透出（消费端据此与 legal_actions 比对）
        assert_eq!(out.my_recommendation.turn, Some(state.turn));
        assert!(
            out.my_recommendation.state_fingerprint.is_some(),
            "建议必须带状态指纹"
        );
    }

    /// ADR-298 D4-3：兜底只从传入的合法集里选——即使 runtime_skills 里存在
    /// 更高威力的技能，只要它不在 legal 内就**不得**推荐。
    #[test]
    fn fallback_picks_from_legal_set_not_runtime_skills() {
        let empty_model = EnemyModel::new();
        let state = state_with(
            80,
            100,
            vec![skill("撞击", 40, "normal", "physical", 5)],
            vec![skill("水枪", 30, "water", "magical", 7)],
            150,
        );
        let advisor = BattleAdvisor::new(
            AdvisorTimeConfig {
                my_time_ms: 30,
                enemy_time_ms: 20,
                max_turns: 40,
                use_heuristic_rollout: false,
            },
            mock_resolver,
            &empty_model,
            0,
            1,
        );
        // 合法集只给「换人」（模拟技能全在冷却/眩晕等场景）
        let legal = vec![BattleAction::SwitchPet {
            pet_index: 1,
            use_resonance: false,
        }];
        let out = advisor.fallback_recommendation(&state, &legal);
        assert_eq!(
            out.action_id, "switch_pet:1",
            "兜底必须服从合法集，不得自行从 runtime_skills 取技能：{}",
            out.action_id
        );
        assert!(!out.degraded, "有合法动作可选时不算降级");
    }

    /// ADR-298 D4-3：合法集为空（终局/被跳过）→ 明确降级，不编假推荐。
    #[test]
    fn fallback_with_empty_legal_marks_degraded() {
        let empty_model = EnemyModel::new();
        let state = state_with(
            80,
            100,
            vec![skill("撞击", 40, "normal", "physical", 5)],
            vec![skill("水枪", 30, "water", "magical", 7)],
            150,
        );
        let advisor = BattleAdvisor::new(
            AdvisorTimeConfig {
                my_time_ms: 30,
                enemy_time_ms: 20,
                max_turns: 40,
                use_heuristic_rollout: false,
            },
            mock_resolver,
            &empty_model,
            0,
            1,
        );
        let out = advisor.fallback_recommendation(&state, &[]);
        assert!(out.degraded, "空合法集必须标降级");
        assert!(out.degraded_reason.is_some(), "降级必须带原因（禁止静默）");
        assert!(out.action_id.is_empty(), "空合法集不得编造 action_id");
        assert_eq!(out.simulations, Some(0), "兜底路径迭代数恒 0");
    }

    /// ADR-122 P0：残血但无敌方击杀威胁 → 不再被三规则短路「劝换」，建议恒出
    /// 搜索（有搜索证据），annotations 不得出现死切提示（无威胁不摆死切账）。
    #[test]
    fn low_hp_without_threat_searches_no_forced_switch() {
        let empty_model = EnemyModel::new();
        let state = state_with(
            20,
            100,
            vec![skill("撞击", 40, "normal", "physical", 5)],
            vec![skill("水枪", 10, "water", "magical", 7)],
            150,
        );
        let advisor = BattleAdvisor::new(
            AdvisorTimeConfig { my_time_ms: 30, enemy_time_ms: 20, max_turns: 40, use_heuristic_rollout: false },
            mock_resolver,
            &empty_model,
            0,
            1,
        );
        let out = advisor.analyze(&state);
        assert!(
            !out.my_recommendation.reason.contains("紧急止损"),
            "旧止损短路文案不得复活: {}",
            out.my_recommendation.reason
        );
        assert!(
            out.my_recommendation.action_win_rates.is_some(),
            "建议必须来自真实搜索（短路已废）"
        );
        assert!(out.my_recommendation.baseline_win_rate.is_some(), "搜索路径应有基线");
        let notes = out.my_recommendation.annotations.clone().unwrap_or_default();
        assert!(
            !notes.iter().any(|n| n.contains("死切")),
            "无敌方击杀威胁时不应出现死切提示: {notes:?}"
        );
        // 总结含胜率与命数
        assert!(out.situation_summary.contains("命数 4 vs 4"));
    }

    /// ADR-122 P0：敌方引擎实算可击杀 → annotations 出「击杀威胁 + 死切机制」
    /// 事实提示，但**不得短路**——建议仍来自搜索（口径②：威胁判定必须引擎实算）。
    ///
    /// 🚨 **回归防线用例（2026-10-15 用户裁定）**：连同下方「全量动作价值表 ≥2 行」
    /// 断言构成强制通过项——禁止 `#[ignore]` / 删除 / 放宽断言；若未来改动使其失败，
    /// 说明 if-else 短路或单动作假 reward 表回潮（口径⑤），先修实现再谈改用例。
    #[test]
    fn kill_threat_annotation_without_short_circuit() {
        let empty_model = EnemyModel::new();
        let mut state = state_with(
            1,
            100,
            vec![skill("撞击", 40, "normal", "physical", 5)],
            vec![skill("重击", 80, "normal", "physical", 7)],
            150,
        );
        // 注入真实属性（避免兜底公式）：敌方高攻，确保引擎实算伤害 ≥ 我方当前 HP 1。
        state.sides[1].pets[0].spec.stats.attack = 200;
        state.sides[0].pets[0].spec.stats.defense = 50;
        let advisor = BattleAdvisor::new(
            AdvisorTimeConfig { my_time_ms: 30, enemy_time_ms: 20, max_turns: 40, use_heuristic_rollout: false },
            mock_resolver,
            &empty_model,
            0,
            1,
        );
        let out = advisor.analyze(&state);
        let notes = out.my_recommendation.annotations.clone().unwrap_or_default();
        assert!(
            notes.iter().any(|n| n.contains("击杀威胁")),
            "应有击杀威胁标注: {notes:?}"
        );
        assert!(
            notes.iter().any(|n| n.contains("死切机制")),
            "有击杀威胁时应摆死切机制账: {notes:?}"
        );
        assert!(
            out.my_recommendation.action_win_rates.is_some(),
            "存在击杀威胁也不得短路，建议必须来自搜索"
        );
        // ADR-122 P3-1：军师搜索关前置启发式——击杀威胁局面也必须出全量动作
        // 价值表（旧「紧急换人」启发式会短路成单行假 reward 1.0 表）。
        let awr = out.my_recommendation.action_win_rates.as_ref().unwrap();
        assert!(
            awr.len() >= 2,
            "军师搜索须出全量动作价值表（≥2 动作），实际被启发式短路: {awr:?}"
        );
        assert!(
            out.my_recommendation.baseline_win_rate.is_some(),
            "纯估值路径基线应可算（短路路径恒 None 是旧账）"
        );
        assert!(
            !out.my_recommendation.reason.contains("紧急止损"),
            "旧止损短路文案不得复活"
        );
    }

    /// ADR-122 P1-1：未揭示常见技标注（使用率先验）——敌方「一窝蜂」只揭示
    /// 1 技，使用率榜首的未揭示技能应作「或携未揭示技」提示；不带伤害估算
    /// （口径②禁粗公式：未揭示技能无引擎实参，威胁待揭示后实算）。
    #[test]
    fn unrevealed_common_skill_usage_prior_note() {
        let empty_model = EnemyModel::new();
        let mut state = state_with(
            100,
            100,
            vec![skill("撞击", 40, "normal", "physical", 5)],
            vec![skill("鸣叫", 0, "normal", "status", 0)],
            150,
        );
        // 先验键 = 形态展示名（一窝蜂常见配装榜首含「魔法增效」59%）
        state.sides[1].pets[0].spec.name = "一窝蜂".to_string();
        let advisor = BattleAdvisor::new(
            AdvisorTimeConfig { my_time_ms: 30, enemy_time_ms: 20, max_turns: 40, use_heuristic_rollout: false },
            mock_resolver,
            &empty_model,
            0,
            1,
        );
        let out = advisor.analyze(&state);
        let notes = out.my_recommendation.annotations.clone().unwrap_or_default();
        assert!(
            notes
                .iter()
                .any(|n| n.contains("或携未揭示技") && n.contains("魔法增效")),
            "应提示一窝蜂未揭示的高使用率技能（魔法增效），实际 {notes:?}"
        );
        assert!(
            notes
                .iter()
                .filter(|n| n.contains("或携未揭示技"))
                .all(|n| !n.contains("伤害约")),
            "未揭示技能禁止粗公式估伤"
        );
    }

    /// 2026-11-01（报障 #53 生产实机「敌=化蝶」）：先验假设注解必须**按名去重**。
    ///
    /// 旧实现 `builds.iter().flat_map(|b| b.skills.iter())` 不查重——化蝶 3 套常见配装都带
    /// 「晒太阳」时，注解原文成「按常见配置假设 晒太阳、晒太阳、晒太阳」，用户看到的是
    /// 机器拼串 + 被虚增的威胁面（L1-019：近似可以，但必须诚实呈现）。
    #[test]
    fn prior_assumption_note_dedup_by_name() {
        let empty_model = EnemyModel::new();
        let mut state = state_with(
            100,
            100,
            vec![skill("撞击", 40, "normal", "physical", 5)],
            // 与生产 #53 同形：化蝶已揭示这 4 技（其余为未揭示先验）。
            vec![
                skill("引燃", 0, "fire", "status", 2),
                skill("掩护", 0, "bug", "status", 2),
                skill("破罐破摔", 40, "bug", "physical", 3),
                skill("退化", 0, "bug", "status", 3),
            ],
            150,
        );
        // 生产实机同一只（0x131a creature 名）；先验键 = 形态展示名。
        state.sides[1].pets[0].spec.name = "化蝶".to_string();
        let advisor = BattleAdvisor::new(
            AdvisorTimeConfig { my_time_ms: 30, enemy_time_ms: 20, max_turns: 40, use_heuristic_rollout: false },
            mock_resolver,
            &empty_model,
            0,
            1,
        );
        let out = advisor.analyze(&state);
        let notes = out.my_recommendation.annotations.clone().unwrap_or_default();
        let prior = notes
            .iter()
            .find(|n| n.contains("先验假设"))
            .unwrap_or_else(|| panic!("化蝶应先验命中（生产 #53 原文有该注解），实际 {notes:?}"));
        // 取「假设 A、B、C（非真值…」之间的名单段，逐项查重。
        let list = prior
            .split("常见配置假设")
            .nth(1)
            .and_then(|s| s.split('（').next())
            .unwrap_or("");
        let names: Vec<&str> = list.split('、').map(str::trim).filter(|s| !s.is_empty()).collect();
        let unique: std::collections::HashSet<&str> = names.iter().copied().collect();
        assert_eq!(
            names.len(),
            unique.len(),
            "先验假设名单不得出现同名重复（实机「晒太阳、晒太阳、晒太阳」根因）：{prior}"
        );
    }

    /// ADR-122 P1-2：速度线标注（含特性修正的有效速度口径）——快者占先；
    /// 同速 = 先手真实随机（CORR-BATTLE-016）。
    #[test]
    fn speed_line_note_effective_speed() {
        let empty_model = EnemyModel::new();
        let mut state = state_with(
            100,
            100,
            vec![skill("撞击", 40, "normal", "physical", 5)],
            vec![skill("撞击", 40, "normal", "physical", 5)],
            150,
        );
        state.sides[0].pets[0].spec.stats.speed = 200;
        state.sides[1].pets[0].spec.stats.speed = 100;
        let advisor = BattleAdvisor::new(
            AdvisorTimeConfig { my_time_ms: 30, enemy_time_ms: 20, max_turns: 40, use_heuristic_rollout: false },
            mock_resolver,
            &empty_model,
            0,
            1,
        );
        let out = advisor.analyze(&state);
        let notes = out.my_recommendation.annotations.clone().unwrap_or_default();
        assert!(
            notes
                .iter()
                .any(|n| n.contains("速度线") && n.contains("我方占先")),
            "我方有效速度更高应标注占先，实际 {notes:?}"
        );

        state.sides[1].pets[0].spec.stats.speed = 200;
        let out2 = advisor.analyze(&state);
        let notes2 = out2.my_recommendation.annotations.clone().unwrap_or_default();
        assert!(
            notes2
                .iter()
                .any(|n| n.contains("速度线") && n.contains("同速") && n.contains("随机")),
            "同速应标注先手真实随机，实际 {notes2:?}"
        );
    }

    /// ADR-122 P2：对手习惯标注（局内动态观测）——观测 ≥3 回合出动作档分布；
    /// 观测不足不出数（不做习惯库先验，口径③）。
    #[test]
    fn habit_annotation_from_online_stats() {
        let mut model = EnemyModel::new();
        for _ in 0..4 {
            model.observe_kind(crate::enemy_model::EnemyActionKind::Attack, "测试".to_string());
        }
        let state = state_with(
            100,
            100,
            vec![skill("撞击", 40, "normal", "physical", 5)],
            vec![skill("水枪", 10, "water", "magical", 7)],
            150,
        );
        let advisor = BattleAdvisor::new(
            AdvisorTimeConfig { my_time_ms: 30, enemy_time_ms: 20, max_turns: 40, use_heuristic_rollout: false },
            mock_resolver,
            &model,
            0,
            1,
        );
        let out = advisor.analyze(&state);
        let notes = out.my_recommendation.annotations.clone().unwrap_or_default();
        assert!(
            notes
                .iter()
                .any(|n| n.contains("对手习惯") && n.contains("攻击")),
            "观测 4 回合应出对手习惯分布标注，实际 {notes:?}"
        );

        // 观测不足（2 回合）→ 不出习惯标注
        let sparse = model_with_observations(2);
        let advisor2 = BattleAdvisor::new(
            AdvisorTimeConfig { my_time_ms: 30, enemy_time_ms: 20, max_turns: 40, use_heuristic_rollout: false },
            mock_resolver,
            &sparse,
            0,
            1,
        );
        let out2 = advisor2.analyze(&state);
        let notes2 = out2.my_recommendation.annotations.clone().unwrap_or_default();
        assert!(
            !notes2.iter().any(|n| n.contains("对手习惯")),
            "观测不足不出习惯标注，实际 {notes2:?}"
        );
    }

    #[test]
    fn nash_rollout_mode_outputs_equilibrium_freq_table() {
        // ADR-087：NashRollout 态 mixed_strategy = 均衡频率表——与
        // action_win_rates 同 key 集、Σ≈1、被裁剪动作补 0.0；MCTS 证据字段不动。
        let state = state_with(
            100,
            100,
            vec![
                skill("撞击", 40, "normal", "physical", 5),
                skill("聚能", 0, "normal", "status", 0),
            ],
            vec![skill("水炮", 60, "water", "magical", 7)],
            150,
        );
        let model = model_with_observations(2);
        let advisor = BattleAdvisor::new(
            // 预算 30ms 时 MCTS 根动作访问数随机（2~3 个），「同 key 集」断言会偶发红
            // （2026-11-11 实测 5 次跑 2 红 3 绿）；固定到 300ms 保证全部合法动作都被
            // 评估，断言才是在测契约（ADR-087）而不是测调度抖动。
            AdvisorTimeConfig { my_time_ms: 300, enemy_time_ms: 20, max_turns: 40, use_heuristic_rollout: false },
            mock_resolver,
            &model,
            0,
            1,
        )
        .with_mixing(AdvisorMixingMode::NashRollout);
        let out = advisor.analyze(&state);
        let rec = &out.my_recommendation;
        let win_rates = rec.action_win_rates.as_ref().expect("真实 MCTS 路径应有即时胜率");
        let freqs = rec.mixed_strategy.as_ref().expect("Nash 态应输出均衡频率表");
        assert_eq!(freqs.len(), win_rates.len(), "与 action_win_rates 同 key 集");
        for k in win_rates.keys() {
            assert!(freqs.contains_key(k), "均衡表缺动作 {k}");
        }
        let sum: f64 = freqs.values().sum();
        assert!((sum - 1.0).abs() < 1e-3, "均衡频率 Σ={sum} ≠ 1");
        let game_value = rec.long_term_win_rate.expect("博弈值应存在");
        assert!((0.0..=1.0).contains(&game_value), "博弈值越界: {game_value}");
        // MCTS 证据字段不受覆盖影响（ADR-083 三件套仍在）
        assert!(rec.baseline_win_rate.is_some());
        assert!(rec.action_win_rate_deltas.is_some());
        assert!(rec.action_visits.is_some());
    }

    #[test]
    fn nash_valuenet_without_evaluator_falls_back_to_rollout() {
        // NashValueNet 未挂评估器 = 配置容错 → 按 Rollout 格子估值（仍出表，
        // 不产生新 null 路径；ADR-087 §一.3）。
        let state = state_with(
            100,
            100,
            vec![
                skill("撞击", 40, "normal", "physical", 5),
                skill("聚能", 0, "normal", "status", 0),
            ],
            vec![skill("水炮", 60, "water", "magical", 7)],
            150,
        );
        let model = model_with_observations(2);
        let advisor = BattleAdvisor::new(
            AdvisorTimeConfig { my_time_ms: 30, enemy_time_ms: 20, max_turns: 40, use_heuristic_rollout: false },
            mock_resolver,
            &model,
            0,
            1,
        )
        .with_mixing(AdvisorMixingMode::NashValueNet);
        let out = advisor.analyze(&state);
        let rec = &out.my_recommendation;
        let freqs = rec
            .mixed_strategy
            .as_ref()
            .expect("未挂评估器应回退 Rollout 仍出表");
        assert_eq!(
            freqs.len(),
            rec.action_win_rates.as_ref().unwrap().len(),
            "回退路径同 key 集"
        );
    }

    /// 统计只覆盖一部分合法动作时（例如宿主在根层铺满前就读进度装配），均衡频率表的
    /// key 集仍须等于 `action_win_rates`——矩阵里其余合法动作不进表。
    #[test]
    fn nash_overlay_keeps_key_set_when_stats_cover_a_subset_of_legal_actions() {
        let state = state_with(
            100,
            100,
            vec![
                skill("撞击", 40, "normal", "physical", 5),
                skill("聚能", 0, "normal", "status", 0),
            ],
            vec![skill("水炮", 60, "water", "magical", 7)],
            150,
        );
        let model = model_with_observations(2);
        let advisor = BattleAdvisor::new(
            AdvisorTimeConfig { my_time_ms: 30, enemy_time_ms: 20, max_turns: 40, use_heuristic_rollout: false },
            mock_resolver,
            &model,
            0,
            1,
        )
        .with_mixing(AdvisorMixingMode::NashValueNet);
        // 搜索统计里只有「撞击」一个动作（「聚能」尚未铺开）。
        let laid = BattleAction::UseSkill {
            skill_index: 0,
            use_resonance: false,
            skill_choice: None,
        };
        let mut win_rates = HashMap::new();
        win_rates.insert(action_to_name(&state, &laid, 0), 0.5);
        let (freqs, game_value) = advisor
            .nash_mix_overlay(&state, &laid, &win_rates)
            .expect("未挂评估器回退 Rollout 仍出表");
        assert!(
            freqs.len() == 1,
            "矩阵里其余合法动作不得越过统计 key 集: {freqs:?}"
        );
        assert_eq!(
            freqs.keys().collect::<Vec<_>>(),
            win_rates.keys().collect::<Vec<_>>()
        );
        assert!((0.0..=1.0).contains(&game_value), "{game_value}");
    }

    #[test]
    fn advisor_mixing_default_is_nash_rollout() {
        // 2026-10-06 用户拍板「可以切」：默认态 = NashRollout（ADR-087）。
        assert_eq!(AdvisorMixingMode::default(), AdvisorMixingMode::NashRollout);
    }

    #[test]
    fn softmax_mode_matches_softmax_scores() {
        // Softmax 显式回退态行为锁定：mixed_strategy ≡ softmax(action_win_rates, 0.1)
        //（2026-10-06 前的历史默认行为，作为回退路径保留）。
        let state = state_with(
            100,
            100,
            vec![
                skill("撞击", 40, "normal", "physical", 5),
                skill("聚能", 0, "normal", "status", 0),
            ],
            vec![skill("水炮", 60, "water", "magical", 7)],
            150,
        );
        let model = model_with_observations(2);
        let advisor = BattleAdvisor::new(
            AdvisorTimeConfig { my_time_ms: 30, enemy_time_ms: 20, max_turns: 40, use_heuristic_rollout: false },
            mock_resolver,
            &model,
            0,
            1,
        )
        .with_mixing(AdvisorMixingMode::Softmax);
        let out = advisor.analyze(&state);
        let rec = &out.my_recommendation;
        let win_rates = rec.action_win_rates.as_ref().unwrap();
        let expected = softmax_scores(win_rates, 0.1);
        assert_eq!(rec.mixed_strategy.as_ref().unwrap(), &expected);
    }

    #[test]
    fn tendency_reflects_observed_attacks() {
        // 全部攻击观测 → aggressive 主风格（似然 1.5 最高）
        let model = model_with_observations(5);
        let summary = model.tendency();
        assert_eq!(summary.primary, TacticalStyle::Aggressive);
        let out = tendency_to_out(&summary);
        assert_eq!(out.primary_style, "aggressive");
        assert_eq!(out.primary_label, "强攻型");
        assert_eq!(out.confidence, "medium"); // 5 次 → 4-6 档
        assert!(!out.suggestion.is_empty());
    }

    #[test]
    fn risk_alert_aggregates_hp_lives_threat() {
        let empty_model = EnemyModel::new();
        let state = state_with(
            25,
            100,
            vec![skill("撞击", 40, "normal", "physical", 5)],
            vec![skill("水炮", 60, "water", "magical", 7)],
            150,
        );
        // 模拟高威胁敌预（概率>0.3 的 high 威胁）触发第一条风险
        let prediction = EnemyPredictionOut {
            confidence: 0.8,
            predictions: vec![PredictedAction {
                name: "水炮".to_string(),
                action_id: "use_skill:0".to_string(),
                label: "水炮".to_string(),
                probability: 0.6,
                threat_level: "high".to_string(),
            }],
        };
        let advisor = BattleAdvisor::new(
            AdvisorTimeConfig { my_time_ms: 5, enemy_time_ms: 5, max_turns: 20, use_heuristic_rollout: false },
            mock_resolver,
            &empty_model,
            0,
            1,
        );
        let alert = advisor.build_risk_alert(&state, &prediction).unwrap_or_default();
        assert!(alert.contains("敌方高概率使用 水炮"), "alert={alert}");
        assert!(alert.contains("HP 低于 30%"), "alert={alert}");
    }

    #[test]
    fn no_risk_when_safe() {
        let empty_model = EnemyModel::new();
        let state = state_with(
            90,
            100,
            vec![skill("撞击", 40, "normal", "physical", 5)],
            vec![skill("水炮", 60, "water", "magical", 7)],
            150,
        );
        let prediction = EnemyPredictionOut {
            confidence: 0.3,
            predictions: vec![PredictedAction {
                name: "水炮".to_string(),
                action_id: "use_skill:0".to_string(),
                label: "水炮".to_string(),
                probability: 0.2,
                threat_level: "medium".to_string(),
            }],
        };
        let advisor = BattleAdvisor::new(
            AdvisorTimeConfig { my_time_ms: 5, enemy_time_ms: 5, max_turns: 20, use_heuristic_rollout: false },
            mock_resolver,
            &empty_model,
            0,
            1,
        );
        assert!(advisor.build_risk_alert(&state, &prediction).is_none());
    }

    #[test]
    fn full_advice_shape_via_mcts() {
        // 满血无克制 → 不触发紧急换人，走真实 MCTS（预算给足跑出多动作）
        let state = state_with(
            100,
            100,
            vec![
                skill("撞击", 40, "normal", "physical", 5),
                skill("聚能", 0, "normal", "status", 0),
            ],
            vec![skill("水炮", 60, "water", "magical", 7)],
            150,
        );
        let model = model_with_observations(2);
        let advisor = BattleAdvisor::new(
            AdvisorTimeConfig { my_time_ms: 30, enemy_time_ms: 20, max_turns: 40, use_heuristic_rollout: false },
            mock_resolver,
            &model,
            0,
            1,
        );
        let out = advisor.analyze(&state);
        assert!(!out.my_recommendation.best_action.is_empty());
        // ADR-071 D2 锚点：action_id 与 deep_advisor 合法动作集同空间，
        // 深度参与档「非法输出回落引擎首选」依赖它（缺失即回落退化合法集首项）。
        assert!(
            out.my_recommendation.action_id.starts_with("use_skill:")
                || out.my_recommendation.action_id.starts_with("switch_pet:")
                || out.my_recommendation.action_id == "resonance_only",
            "action_id 应为合法动作标识，实际 = {}",
            out.my_recommendation.action_id
        );
        assert!(!out.situation_summary.is_empty());
        assert!(out.tendency.primary_probability > 0.0);
        assert!(out.turn == 2);
        // enemy_prediction 结构合法（无合法动作时为空列表也允许）
        assert!(out.enemy_prediction.confidence >= 0.0);
        let json = serde_json::to_string(&out).expect("可序列化");
        assert!(json.contains("situation_summary"));
        assert!(json.contains("my_recommendation"));
        // ── ADR-083 优势口径：真实 MCTS 路径带出基线 / Δ / visits 三件套 ──
        let rec = &out.my_recommendation;
        let baseline = rec.baseline_win_rate.expect("真实 MCTS 路径应有基线");
        assert!(
            (0.0..=1.0).contains(&baseline),
            "baseline 应在 [0,1]，实际 = {baseline}"
        );
        let rates = rec.action_win_rates.as_ref().expect("action_win_rates 应存在");
        let deltas = rec
            .action_win_rate_deltas
            .as_ref()
            .expect("action_win_rate_deltas 应存在");
        let visits = rec.action_visits.as_ref().expect("action_visits 应存在");
        assert_eq!(deltas.len(), rates.len(), "Δ 表与胜率表应同 key 集");
        assert_eq!(visits.len(), rates.len(), "visits 表与胜率表应同 key 集");
        for (name, rate) in rates {
            let d = deltas.get(name).unwrap_or(&f64::NAN);
            assert!(
                (d - (rate - baseline)).abs() < 1e-9,
                "Δ({name}) 应 = 胜率−基线：d={d} rate={rate} baseline={baseline}"
            );
            assert!(
                visits.get(name).copied().unwrap_or(0) >= 1,
                "动作 {name} 应至少一次访问"
            );
        }
        // 数学不变式（军师链未挂虚拟先验）：V_root = Σ child.total / Σ child.visits
        // = 各动作胜率按 visits 的加权平均。
        let total_visits: u32 = visits.values().sum();
        assert!(total_visits >= 1);
        let weighted = rates
            .iter()
            .map(|(k, r)| r * visits.get(k).copied().unwrap_or(0) as f64)
            .sum::<f64>()
            / total_visits as f64;
        assert!(
            (weighted - baseline).abs() < 1e-9,
            "基线应 = 动作胜率的 visits 加权平均：weighted={weighted} baseline={baseline}"
        );
        // wasm/FFI JSON 消费契约：三字段必须透出
        assert!(json.contains("baseline_win_rate"));
        assert!(json.contains("action_win_rate_deltas"));
        assert!(json.contains("action_visits"));
    }

    // ════════════════════════════════════════════════════════════
    //  ADR-460 D3 / D4：搜索作业 + 装配分离 + 呈现语义
    // ════════════════════════════════════════════════════════════

    fn adr460_state() -> BattleState {
        state_with(
            100,
            100,
            vec![
                skill("撞击", 40, "normal", "physical", 5),
                skill("光之冲击", 60, "normal", "magical", 5),
                skill("聚能", 0, "normal", "status", 0),
            ],
            vec![skill("水炮", 60, "water", "magical", 7)],
            150,
        )
    }

    fn adr460_advisor(model: &EnemyModel) -> BattleAdvisor<'_> {
        BattleAdvisor::new(
            AdvisorTimeConfig {
                my_time_ms: 30,
                enemy_time_ms: 20,
                max_turns: 40,
                use_heuristic_rollout: false,
            },
            mock_resolver,
            model,
            0,
            1,
        )
    }

    /// 单合法动作决策点（用户 2026-12-07 裁定：显示真实胜率，不出「唯一可用动作」文案）。
    ///
    /// 经无钟路径推进（不看墙钟）后装配：访问数不够时照常不显示百分比；推过显示阈值后，
    /// 动作行给出这个动作**自己的平均回报**（不是占位的 100%），标签仍是合法集投影名。
    #[test]
    fn single_legal_action_decision_point_shows_its_real_win_rate() {
        let mut state = adr460_state();
        state.sides[0].pets.truncate(1);
        state.sides[0].pets[0].spec.skills.truncate(1);
        let legal = crate::deep_advisor::legal_actions(&state, 0);
        assert_eq!(legal.len(), 1, "夹具我方须只有 1 个合法动作");
        let model = model_with_observations(2);
        let advisor = adr460_advisor(&model);
        let mut job = advisor.open_search_job(&state, decision_seed(&state));

        // 样本不足：与多动作局面同一规则，不显示百分比。
        job.step(1);
        let out = advisor.assemble_with(&state, &job.progress(), SearchStatus::Finished);
        let rec = &out.my_recommendation;
        assert_eq!(rec.actions.len(), 1);
        assert_eq!(rec.actions[0].visits, 2, "首次迭代 = 铺那 1 个动作 + 加深 1 次");
        assert!(rec.actions[0].display_win_rate.is_none(), "样本不足时不显示百分比");
        assert!(!rec.recommendation_ready);

        // 推过显示阈值（每个配比周期我方拿 4 次迭代）。
        let period = crate::advisor_search::MY_ENEMY_ITERATION_RATIO.0
            + crate::advisor_search::MY_ENEMY_ITERATION_RATIO.1;
        let mut guard = 0;
        while job.progress().my_root_visits <= MIN_VISITS_FOR_RATE && guard < 50 {
            job.step(period);
            guard += 1;
        }
        let out = advisor.assemble_with(&state, &job.progress(), SearchStatus::Finished);
        let rec = &out.my_recommendation;
        assert_eq!(rec.actions.len(), 1);
        let row = &rec.actions[0];
        assert!(row.visits > MIN_VISITS_FOR_RATE, "夹具小、模拟快，应已推过显示阈值");
        let rate = row
            .display_win_rate
            .expect("访问数够了：单合法动作显示它自己的真实胜率");
        assert!((0.0..=1.0).contains(&rate));
        let stats = &job.progress().my_stats[0].1;
        let mean = stats.total_reward / f64::from(stats.visits);
        assert!(
            (rate - mean).abs() < 1e-9,
            "显示的胜率必须是这个动作的平均回报（{mean}），不是写死的值（{rate}）"
        );
        assert_eq!(row.label, legal[0].label, "标签仍是合法集投影名，不特殊化");
        assert!(!row.label.contains("唯一"), "不出「唯一可用动作」一类文案");
        // 单合法动作不特殊对待：访问数刚过显示阈值，但模拟数远未达 SUFFICIENT_SIMS ⇒
        // 整体仍是「样本不足」，不会因为「只有一个动作可选」就提前标成可推荐。
        assert!(job.progress().my_simulations < SUFFICIENT_SIMS, "夹具应停在显示阈值与整体阈值之间");
        assert_eq!(rec.sufficiency, "insufficient");
        assert!(!rec.recommendation_ready);

        // 同步路径（墙钟窗口）同样落到显示契约上：窗口内至少加深过一次；能不能显示百分比
        // 仍只取决于访问数（不断言窗口内一定搜够——重载下单次模拟变慢时本来就不够）。
        let mut job = advisor.open_search_job(&state, decision_seed(&state));
        let ran = job.run_side_until(AdvisorSide::My, Instant::now() + Duration::from_millis(200));
        assert!(ran >= 2, "单合法动作在墙钟窗口内也应继续加深，实际模拟数 {ran}");
        let out = advisor.assemble_with(&state, &job.progress(), SearchStatus::Finished);
        let row = &out.my_recommendation.actions[0];
        assert!(row.visits >= 2);
        assert_eq!(
            row.display_win_rate.is_some(),
            row.visits >= MIN_VISITS_FOR_RATE,
            "显示与否只取决于访问数（{}）",
            row.visits
        );
    }

    /// 同步 `analyze` 经作业计算：新增字段齐全、状态 finished、动作行与合法集逐项对齐。
    #[test]
    fn sync_analyze_reports_finished_with_presentation_fields() {
        let state = adr460_state();
        let model = model_with_observations(2);
        let advisor = adr460_advisor(&model);
        let out = advisor.analyze(&state);
        let rec = &out.my_recommendation;
        assert_eq!(rec.search_status, "finished");
        assert_eq!(rec.simulations.unwrap_or(0), rec.root_visits, "根访问数 = 模拟数");
        assert_eq!(rec.min_visits_for_rate, MIN_VISITS_FOR_RATE);
        assert_eq!(rec.sufficient_sims, SUFFICIENT_SIMS);
        assert_eq!(
            rec.recommendation_ready,
            rec.sufficiency != "insufficient",
            "recommendation_ready 与整体充分性同源"
        );

        // 动作行 = 合法集全体，以 action_id 为键，label 与合法集投影逐字相同。
        let legal = crate::deep_advisor::legal_actions(&state, 0);
        assert!(!legal.is_empty());
        assert_eq!(rec.actions.len(), legal.len(), "动作行应覆盖全部合法动作");
        for row in &rec.actions {
            let l = legal
                .iter()
                .find(|l| l.action_id == row.action_id)
                .unwrap_or_else(|| panic!("动作行 {} 不在合法集", row.action_id));
            assert_eq!(row.label, l.label, "label 必须取自合法集投影");
            assert!(row.visits >= 1, "根层铺满后每个动作至少 1 次访问");
            assert_eq!(
                row.display_win_rate.is_some(),
                row.visits >= MIN_VISITS_FOR_RATE,
                "样本不足的动作不得给出可显示胜率"
            );
            assert_eq!(row.sufficiency, rate_sufficiency(row.visits));
        }
        // 推荐行存在，统一命名口径与旧命名并存。
        let best = rec
            .actions
            .iter()
            .find(|r| r.action_id == rec.action_id)
            .expect("推荐动作应在动作行里");
        assert_eq!(best.label, rec.best_action_label);
        if best.action_id.starts_with("switch_pet:") {
            assert!(
                best.label.starts_with("换上·"),
                "换人统一命名为「换上·X」，实际 = {}",
                best.label
            );
            assert_eq!(rec.best_action, best.label.replace("换上·", "换人→"), "旧字段保持旧命名");
        }
        // 敌方预测每条都带 action_id 与统一命名的 label。
        for p in &out.enemy_prediction.predictions {
            assert!(!p.action_id.is_empty());
            assert!(!p.label.is_empty());
            assert!(!p.label.contains("换人→"), "统一命名不得再出现「换人→」");
        }
        let json = serde_json::to_string(&out).expect("可序列化");
        for key in [
            "\"actions\"",
            "\"best_action_label\"",
            "\"search_status\"",
            "\"sufficiency\"",
            "\"recommendation_ready\"",
            "\"root_visits\"",
        ] {
            assert!(json.contains(key), "JSON 缺 {key}");
        }
    }

    /// JSON 值比较（`serde_json::Value` 的对象键有序）：载荷里有多张 `HashMap`，其序列化
    /// 键序逐实例不同，不能直接比字符串。
    fn json_value(out: &BattleAdviceOut) -> serde_json::Value {
        serde_json::to_value(out).expect("可序列化")
    }

    /// 装配是纯函数：同一进度快照两次装配结果相同，且不推进搜索；
    /// 停止令牌置位后 `assemble` 给 finished。
    #[test]
    fn assemble_is_pure_and_reports_running_until_stopped() {
        let state = adr460_state();
        let model = model_with_observations(2);
        let advisor = adr460_advisor(&model);
        let mut job = advisor.open_search_job(&state, 42);
        assert_eq!(job.step(60), 60);
        let before = job.progress();
        let a = json_value(&advisor.assemble(&state, &before));
        let b = json_value(&advisor.assemble(&state, &before));
        assert_eq!(a, b, "装配不得消耗随机数或改变结果");
        assert_eq!(job.iterations(), 60, "装配不推进搜索");
        assert_eq!(a["my_recommendation"]["search_status"], "running");

        job.stop();
        let stopped = json_value(&advisor.assemble(&state, &job.progress()));
        assert_eq!(stopped["my_recommendation"]["search_status"], "finished");
    }

    /// ADR-460 D3.4：同一决策点同种子，分 4 步各 50 次与一次 200 次推进后，装配结果逐值相等。
    #[test]
    fn assembled_advice_is_identical_for_split_and_single_step() {
        let state = adr460_state();
        let model = model_with_observations(2);
        let advisor = adr460_advisor(&model);
        let mut once = advisor.open_search_job(&state, 460);
        once.step(200);
        let mut split = advisor.open_search_job(&state, 460);
        for _ in 0..4 {
            assert_eq!(split.step(50), 50);
        }
        let a = json_value(&advisor.assemble_with(&state, &once.progress(), SearchStatus::Finished));
        let b = json_value(&advisor.assemble_with(&state, &split.progress(), SearchStatus::Finished));
        assert_eq!(a, b, "分步推进与一次推进的装配结果必须逐值相等");
    }

    /// ADR-460 D4：由合成进度快照装配——平局裁决改选非换人；样本不足时摘要不写百分比、
    /// 动作不给可显示胜率；旧命名与统一命名并存。
    #[test]
    fn assemble_from_progress_applies_tie_break_and_summary_gate() {
        let state = adr460_state();
        let model = model_with_observations(3);
        let advisor = adr460_advisor(&model);
        let switch = BattleAction::SwitchPet {
            pet_index: 1,
            use_resonance: false,
        };
        let skill0 = BattleAction::UseSkill {
            skill_index: 0,
            use_resonance: false,
            skill_choice: None,
        };
        let skill1 = BattleAction::UseSkill {
            skill_index: 1,
            use_resonance: false,
            skill_choice: None,
        };
        // Q：换人 0.620 / 技能1 0.616（相差 0.4pp = 平局）/ 技能0 0.605。
        let tied = AdvisorProgress {
            my_stats: vec![
                (switch.clone(), ActionStats::new(200, 124.0)),
                (skill1.clone(), ActionStats::new(150, 92.4)),
                (skill0.clone(), ActionStats::new(180, 108.9)),
            ],
            my_baseline: Some(0.6),
            my_simulations: 530,
            my_root_visits: 530,
            enemy_stats: Vec::new(),
            enemy_simulations: 0,
            stopped: false,
            rebuilds: 0,
            belief: None,
        };
        let rec = advisor
            .assemble_with(&state, &tied, SearchStatus::Running)
            .my_recommendation;
        assert_eq!(rec.action_id, "use_skill:1", "平局优先非换人");
        assert!(rec.tie_break_applied);
        let note = rec.tie_break_note.expect("平局裁决须有说明");
        assert!(note.contains("换上·我方后备B"), "说明点名被让位的换人：{note}");
        assert!(note.contains("相差不足 1%"), "{note}");
        assert_eq!(rec.best_action_label, "光之冲击");
        assert!(!rec.degraded, "平局裁决不是降级");
        // 动作行按 Q 降序；换人行两种命名并存。
        assert_eq!(rec.actions.len(), 3);
        assert_eq!(rec.actions[0].label, "换上·我方后备B");
        assert!(rec.action_win_rates.as_ref().unwrap().contains_key("换人→我方后备B"));
        // 被让位的换人仍列在备选首位。
        assert_eq!(rec.alternatives[0].name, "换人→我方后备B");
        // 摘要与动作表同源：推荐行样本充足 ⇒ 写百分比（0.616 → 61%）。
        let summary = advisor
            .assemble_with(&state, &tied, SearchStatus::Running)
            .situation_summary;
        assert!(summary.contains("胜率 61%"), "{summary}");
        assert_eq!(rec.sufficiency, "sufficient", "与换人区间重叠，尚未分离");
        assert!(rec.recommendation_ready);
        assert!(rec.actions.iter().all(|r| r.display_win_rate.is_some()));

        // 样本不足：各动作 3~4 次访问 ⇒ 摘要不写百分比、不标推荐、不给可显示胜率。
        // （换人 Q 明显高于两个技能，不触发平局裁决 ⇒ 仍推荐换人。）
        let thin = AdvisorProgress {
            my_stats: vec![
                (switch.clone(), ActionStats::new(4, 2.8)),
                (skill0.clone(), ActionStats::new(3, 1.8)),
                (skill1.clone(), ActionStats::new(3, 1.8)),
            ],
            my_baseline: Some(0.63),
            my_simulations: 10,
            my_root_visits: 10,
            enemy_stats: Vec::new(),
            enemy_simulations: 0,
            stopped: false,
            rebuilds: 0,
            belief: None,
        };
        let out = advisor.assemble_with(&state, &thin, SearchStatus::Finished);
        assert!(
            out.situation_summary.contains("局面评估中") && !out.situation_summary.contains("胜率 "),
            "样本不足时摘要不得写百分比：{}",
            out.situation_summary
        );
        assert_eq!(out.my_recommendation.sufficiency, "insufficient");
        assert!(!out.my_recommendation.recommendation_ready);
        assert!(out.my_recommendation.actions.iter().all(|r| r.display_win_rate.is_none()));
        // 样本不足时仍给出推荐动作（搜索已结束：照常推荐并标注样本不足，§8.0）。
        assert_eq!(out.my_recommendation.action_id, "switch_pet:1");
        assert_eq!(out.my_recommendation.best_action_label, "换上·我方后备B");
    }

    /// 向后兼容：不含 ADR-460 新字段的旧决策快照 JSON 仍可回读，新字段取缺省。
    #[test]
    fn recommendation_deserializes_old_json_without_new_fields() {
        let old = r#"{"best_action":"撞击","action_id":"use_skill:0","win_rate":0.5,"reason":"x","alternatives":[],"mixed_strategy":null,"action_win_rates":null,"action_ids":null,"long_term_win_rate":null,"baseline_win_rate":null,"action_win_rate_deltas":null,"action_visits":null,"annotations":null,"degraded":false}"#;
        let rec: ActionRecommendationOut = serde_json::from_str(old).expect("旧 JSON 可回读");
        assert!(rec.actions.is_empty());
        assert_eq!(rec.search_status, "");
        assert_eq!(rec.root_visits, 0);
        assert!(!rec.recommendation_ready);
        assert!(!rec.tie_break_applied);
        // 序列化回去再读，无损。
        let json = serde_json::to_string(&rec).unwrap();
        let again: ActionRecommendationOut = serde_json::from_str(&json).unwrap();
        assert_eq!(again.best_action, "撞击");
        assert_eq!(again.action_id, "use_skill:0");
    }

    fn state_energies(
        my_energy: i32,
        my_cap: i32,
        my_skills: Vec<BattleSkillSpec>,
        opp_energy: i32,
        opp_skills: Vec<BattleSkillSpec>,
    ) -> BattleState {
        let mk = |name: &str, skills: Vec<BattleSkillSpec>, energy: i32, cap: i32| {
            let spec = BattlePetSpec {
                name: name.to_string(),
                skills,
                ..Default::default()
            };
            PetBattleState::new(spec, 1, 400, energy, cap)
        };
        BattleState {
            sides: vec![
                BattleSide {
                    pets: vec![mk("我方", my_skills, my_energy, my_cap)],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
                BattleSide {
                    pets: vec![mk("敌方", opp_skills, opp_energy, my_cap)],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
            ],
            turn: 2,
            ..Default::default()
        }
    }

    fn stat(visits: u32, q: f64) -> ActionStats {
        ActionStats::new(visits, visits as f64 * q)
    }

    /// 2026-12-25 反馈图 2：对手 1 能量（只能聚能/换人）时，天洪 78% vs 疫病吐息 77%
    /// （差 1pp < 2pp 容差）⇒ 自由回合启发项应改推铺场技「疫病吐息」并留说明。
    #[test]
    fn free_turn_prefers_status_setup_over_close_damage() {
        let state = state_energies(
            10,
            10,
            vec![
                skill("疫病吐息", 0, "poison", "status", 3),
                skill("天洪", 150, "water", "magical", 7),
            ],
            1,
            vec![skill("水炮", 60, "water", "magical", 5)],
        );
        let model = model_with_observations(2);
        let advisor = BattleAdvisor::new(
            AdvisorTimeConfig { my_time_ms: 30, enemy_time_ms: 20, max_turns: 40, use_heuristic_rollout: false },
            mock_resolver,
            &model,
            0,
            1,
        );
        let damage = BattleAction::UseSkill { skill_index: 1, use_resonance: false, skill_choice: None };
        let setup = BattleAction::UseSkill { skill_index: 0, use_resonance: false, skill_choice: None };
        let progress = AdvisorProgress {
            my_stats: vec![(damage, stat(200, 0.78)), (setup, stat(200, 0.77))],
            my_baseline: Some(0.77),
            my_simulations: 500,
            my_root_visits: 500,
            enemy_stats: Vec::new(),
            enemy_simulations: 0,
            stopped: false,
            rebuilds: 0,
            belief: None,
        };
        let rec = advisor
            .assemble_with(&state, &progress, SearchStatus::Finished)
            .my_recommendation;
        assert_eq!(rec.action_id, "use_skill:0", "自由回合应优先铺场技");
        assert!(rec.tie_break_applied);
        let note = rec.tie_break_note.unwrap_or_default();
        assert!(note.contains("自由回合") && note.contains("疫病吐息"), "{note}");
        let annotations = rec.annotations.unwrap_or_default();
        assert!(annotations.iter().any(|n| n.contains("自由回合")), "{annotations:?}");
    }

    /// 2026-12-25 反馈图 1：9/10 能量时聚能只回 1——即使 MCTS Q 最高也不推荐，
    /// 改选下一非浪费动作并留说明。
    #[test]
    fn wasteful_gather_is_not_recommended_at_high_energy() {
        let state = state_energies(
            9,
            10,
            vec![skill("水枪", 60, "water", "magical", 2)],
            10,
            vec![skill("水炮", 60, "water", "magical", 5)],
        );
        let model = model_with_observations(2);
        let advisor = BattleAdvisor::new(
            AdvisorTimeConfig { my_time_ms: 30, enemy_time_ms: 20, max_turns: 40, use_heuristic_rollout: false },
            mock_resolver,
            &model,
            0,
            1,
        );
        // runtime_skills = [水枪, 聚能]（聚能 = 通用 extra，索引 1）。
        let attack = BattleAction::UseSkill { skill_index: 0, use_resonance: false, skill_choice: None };
        let gather = BattleAction::UseSkill { skill_index: 1, use_resonance: false, skill_choice: None };
        let progress = AdvisorProgress {
            my_stats: vec![(gather, stat(200, 0.90)), (attack, stat(200, 0.85))],
            my_baseline: Some(0.85),
            my_simulations: 500,
            my_root_visits: 500,
            enemy_stats: Vec::new(),
            enemy_simulations: 0,
            stopped: false,
            rebuilds: 0,
            belief: None,
        };
        let rec = advisor
            .assemble_with(&state, &progress, SearchStatus::Finished)
            .my_recommendation;
        assert_eq!(rec.action_id, "use_skill:0", "9/10 能量不推荐聚能");
        assert!(rec.tie_break_applied);
        let note = rec.tie_break_note.unwrap_or_default();
        assert!(note.contains("聚能仅回 1"), "{note}");
        // 2026-12-26：浪费聚能整行剔除（不再出现在动作表/胜率表里显示 90%）。
        assert!(
            rec.actions.iter().all(|r| r.action_id != "use_skill:1"),
            "动作表不应保留浪费聚能行: {:?}",
            rec.actions.iter().map(|r| &r.action_id).collect::<Vec<_>>()
        );
        assert_eq!(rec.actions.len(), 1, "只剩非浪费动作");
        if let Some(rates) = rec.action_win_rates.as_ref() {
            assert!(
                !rates.contains_key("聚能"),
                "胜率表也不应保留浪费聚能：{rates:?}"
            );
        }
    }

    /// ADR-584 P1 后段切片：`equity_floor` 默认关（输出无键、行为逐值不变）；
    /// 启用后为 additive 展示块，**不影响既有推荐/预测字段**（无决策权）。
    #[test]
    fn equity_floor_is_opt_in_additive_and_has_no_decision_authority() {
        let state = state_with(
            80,
            100,
            vec![
                skill("撞击", 40, "normal", "physical", 5),
                skill("强化", 0, "normal", "status", 2),
            ],
            vec![
                skill("水枪", 30, "water", "magical", 7),
                skill("敌强化", 0, "normal", "status", 2),
            ],
            150,
        );
        let model = EnemyModel::new();
        let cfg = AdvisorTimeConfig {
            my_time_ms: 0,
            enemy_time_ms: 0,
            max_turns: 10,
            use_heuristic_rollout: false,
        };
        let empty_progress = || AdvisorProgress {
            my_stats: Vec::new(),
            my_baseline: None,
            my_simulations: 0,
            my_root_visits: 0,
            enemy_stats: Vec::new(),
            enemy_simulations: 0,
            stopped: false,
            rebuilds: 0,
            belief: None,
        };

        // 默认关：字段 None + JSON 省略键。
        let plain_advisor = BattleAdvisor::new(cfg, mock_resolver, &model, 0, 1);
        let plain = plain_advisor.assemble_with(
            &state,
            &empty_progress(),
            SearchStatus::Finished,
        );
        assert!(plain.equity_floor.is_none(), "缺省必须关闭");
        let plain_json = json_value(&plain);
        assert!(
            plain_json.get("equity_floor").is_none(),
            "默认关不得输出 equity_floor 键: {plain_json}"
        );

        // 启用：additive 输出，且既有建议/预测字段逐值不变（无决策权）。
        let ctx = EquityFloorCtx::new(0.02, 2);
        let advisor = BattleAdvisor::new(cfg, mock_resolver, &model, 0, 1)
            .with_equity_floor(Some(ctx));
        let out = advisor.assemble_with(&state, &empty_progress(), SearchStatus::Finished);
        let floor = out.equity_floor.as_ref().expect("启用后应输出展示块");
        assert_eq!(floor.schema, "equity_floor/v1");
        let enabled_json = json_value(&out);
        assert_eq!(
            enabled_json["equity_floor"]["schema"], "equity_floor/v1",
            "启用后应输出 additive 块: {enabled_json}"
        );
        assert_eq!(
            enabled_json["my_recommendation"], plain_json["my_recommendation"],
            "展示块不得影响建议输出"
        );
        assert_eq!(
            enabled_json["enemy_prediction"], plain_json["enemy_prediction"],
            "展示块不得影响敌方预测"
        );
        assert_eq!(
            enabled_json["tendency"], plain_json["tendency"],
            "展示块不得影响博弈倾向"
        );
    }
}
