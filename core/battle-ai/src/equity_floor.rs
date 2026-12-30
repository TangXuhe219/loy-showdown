//! 均衡安全底产品化（ADR-584 P1 后段切片）· `equity_floor/v1` 展示块。
//!
//! ## 当前实际实现效果
//! - 本模块只产出**展示数据**，**没有任何决策权**：不参与 `BattleAdvisor` 的建议排序、
//!   MCTS 搜索、opponent 采样或任何既有决策字段；未启用时输出省略该键、行为逐值不变。
//! - 抽象动作类复用 `multi_turn_solver::engine_action_class` 的既有 5 类抽象
//!   （攻击 / 防御 / 状态 / 聚能 / 换人；仅共鸣/等待/未知技能归入状态类）。
//! - 类级支付矩阵：当前状态双方合法动作按类取确定性代表动作（每类首个合法动作），
//!   每格经既有 `payoff_matrix::apply_action_pair` 推进一回合，再用既有
//!   `MctsAgent::static_state_value`（命格差主导 + 势能 tie-break 的静态叶值）估值。
//! - 均衡与有界偏移读数**不另写第二套求解器**（L1-016）：复用
//!   `offset_policy::bounded_exploit_solution`（NashSolver 均衡底 + Dirichlet 后验 +
//!   exploitability 预算刹车门控）。观测来源 = 会话内跨回合累积的敌方抽象动作类计数。
//! - 近似登记（L1-019）：单回合同时行动 + 类级聚类 + 静态叶值都是粗近似；`note`
//!   显式说明其为展示口径，不得当终局真值或训练真值。叶值无随机性（确定性纯函数）。
//!
//! 合规：✅ L1-003/L1-016/L1-018/L1-019，L2-004/L2-015，F8/F12。

use battle_core::engine::legal_action_generator::LegalActionGenerator;
use battle_core::models::battle_action::BattleAction;
use battle_core::models::battle_state::BattleState;
use serde::{Deserialize, Serialize};

use crate::mcts_agent::MctsAgent;
use crate::multi_turn_solver::engine_action_class;
use crate::offset_policy::{
    bounded_exploit_solution, uniform_dist, BoundedExploitConfig,
};
use crate::payoff_matrix::apply_action_pair;

/// 契约 schema 标识（消费端按此判形态）。
pub const EQUITY_FLOOR_SCHEMA: &str = "equity_floor/v1";

/// 默认 exploitability 预算（与 `BoundedExploitConfig::default` 同口径）。
pub const DEFAULT_EQUITY_FLOOR_BUDGET: f64 = 0.02;
/// 默认最少观测样本数（不足 ⇒ gate_closed，用均衡底）。
pub const DEFAULT_EQUITY_FLOOR_MIN_SAMPLES: u32 = 4;
/// 默认 Dirichlet 先验浓度（与 `BoundedExploitConfig::default` 同口径）。
pub const DEFAULT_EQUITY_FLOOR_KAPPA: f64 = 8.0;

/// 抽象动作类数量（攻击/防御/状态/聚能/换人）。
pub const EQUITY_CLASS_COUNT: usize = 5;

/// 抽象动作类标签（下标 = 类序号；下标 0..5 与 `engine_action_class` 的 0..5 一致）。
pub const EQUITY_CLASS_LABELS: [&str; EQUITY_CLASS_COUNT] =
    ["attack", "defense", "status", "charge", "switch"];

/// 展示块固定说明（L1-019：显式标注近似口径，不冒充真值）。
pub const EQUITY_FLOOR_NOTE: &str = "展示口径：GTO 均衡安全底 + 置信度门控有界剥削读数；类级 5×5 单回合近似、静态叶值估值，无决策权，不作终局真值或训练真值";

/// 均衡安全底展示块（`BattleAdviceOut.equity_floor` 的契约体）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EquityFloorOut {
    /// 契约版本（固定 `equity_floor/v1`）。
    pub schema: String,
    /// 均衡安全底混合（抽象动作类 → 概率；5 类固定顺序，Σ=1，不可用类为 0）。
    pub equilibrium: Vec<EquityClassProb>,
    /// 均衡混合中概率最高的类（并列按固定类序取先）。
    pub top_class: String,
    /// 后验置信度 `n/(n+κ)`（无观测为 0）。
    pub confidence: f64,
    /// 生效偏移比例 `min(λ_budget, confidence)`（门控关闭为 0）。
    pub lambda: f64,
    /// 生效策略的 exploitability（矩阵尺度，`≤ budget` 时即预算内）。
    pub exploitability: f64,
    /// 本次使用的 exploitability 预算 ε（∈[0,1]）。
    pub budget: f64,
    /// 门控状态（样本/收益/预算是否放行偏移）。
    pub gate: EquityFloorGate,
    /// 口径说明（固定文案，显式标注展示性质）。
    pub note: String,
}

/// 单个抽象动作类的均衡概率。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EquityClassProb {
    /// 类标签（attack / defense / status / charge / switch）。
    pub class: String,
    /// 归一化概率（[0,1]，全部类之和 = 1）。
    pub prob: f64,
}

/// 门控状态枚举。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EquityFloorGateStatus {
    /// 门控放行（λ > 0，有界偏移生效）。
    GateOpen,
    /// 门控关闭（λ = 0，使用均衡安全底）。
    GateClosed,
}

impl EquityFloorGateStatus {
    /// JSON 形态字符串（与 serde snake_case 一致）。
    pub fn as_str(self) -> &'static str {
        match self {
            EquityFloorGateStatus::GateOpen => "gate_open",
            EquityFloorGateStatus::GateClosed => "gate_closed",
        }
    }
}

/// 门控状态 + 机器可读原因。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EquityFloorGate {
    pub status: EquityFloorGateStatus,
    /// 原因码：`min_samples` / `margin` / `exploitability_budget` / `confidence_gate_passed`。
    pub reason: String,
}

/// 均衡安全底配置（会话级；由 wasm/ffi setter 写入）。
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct EquityFloorConfig {
    /// exploitability 预算 ε ∈ [0,1]。
    pub budget: f64,
    /// 最少观测样本数（n < min_samples ⇒ gate_closed）。
    pub min_samples: u32,
    /// Dirichlet 先验浓度 κ ≥ 0。
    pub kappa: f64,
}

impl Default for EquityFloorConfig {
    fn default() -> Self {
        Self {
            budget: DEFAULT_EQUITY_FLOOR_BUDGET,
            min_samples: DEFAULT_EQUITY_FLOOR_MIN_SAMPLES,
            kappa: DEFAULT_EQUITY_FLOOR_KAPPA,
        }
    }
}

impl EquityFloorConfig {
    /// 用外部（setter）参数构造：budget 夹到 [0,1]，kappa 固定默认值。
    pub fn from_setter(budget: f64, min_samples: u32) -> Self {
        Self {
            budget: if budget.is_finite() {
                budget.clamp(0.0, 1.0)
            } else {
                DEFAULT_EQUITY_FLOOR_BUDGET
            },
            min_samples,
            kappa: DEFAULT_EQUITY_FLOOR_KAPPA,
        }
    }
}

/// 重复观测去重键（同回合同侧同动作只计一次——宿主重复回调幂等）。
///
/// pub(crate)：`bounded_exploit` 上下文共用同一观测累积单点（L1-016，不复制观测逻辑）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct ObservationKey {
    turn: i32,
    side: u8,
    kind: u8,
    index: u32,
}

/// 观测去重表上限（防跨长局无限膨胀；超出丢最旧）。
pub(crate) const MAX_OBSERVATION_KEYS: usize = 256;

/// 观测累积单点（equity_floor / bounded_exploit 两个上下文共用）：按动作发生时的
/// 状态归类 → 去重键查重 → 类计数 +1。返回 `true` = 本次计数生效。
pub(crate) fn observe_class_counts(
    state: &BattleState,
    opp_side: usize,
    action: &BattleAction,
    counts: &mut [u32; EQUITY_CLASS_COUNT],
    observed_keys: &mut Vec<ObservationKey>,
) -> bool {
    if opp_side >= state.sides.len() || state.winner.is_some() {
        return false;
    }
    let cls = equity_class_of(state, opp_side, action);
    let (kind, index) = crate::payoff_matrix::action_key(action);
    let key = ObservationKey {
        turn: state.turn,
        side: opp_side.min(255) as u8,
        kind,
        index: index as u32,
    };
    if observed_keys.iter().any(|k| *k == key) {
        return false;
    }
    if observed_keys.len() >= MAX_OBSERVATION_KEYS {
        observed_keys.remove(0);
    }
    observed_keys.push(key);
    counts[cls] = counts[cls].saturating_add(1);
    true
}

/// 跨回合观测累积上下文（会话级；`None` = 关闭）。
///
/// 生命周期：随会话创建为空（关闭）；`advisor_set_equity_floor(true, ...)` 启用并建立
/// 本上下文；每回合敌方指令动作结算后调用 [`Self::observe`] 累积抽象动作类计数；
/// 每个决策点经 [`Self::evaluate`] 从「当前状态 + 累积观测」重算输出（纯函数，不缓
/// 存旧结论）；关闭时丢弃上下文（重新启用从空观测重新累积，不继承旧局/旧会话）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EquityFloorCtx {
    config: EquityFloorConfig,
    /// 累积观测的抽象动作类计数（下标 = 类序号 0..5）。
    counts: [u32; EQUITY_CLASS_COUNT],
    /// 去重键（同事件重复 observe 不再计数）。
    observed_keys: Vec<ObservationKey>,
}

impl Default for EquityFloorCtx {
    fn default() -> Self {
        Self::with_config(EquityFloorConfig::default())
    }
}

impl EquityFloorCtx {
    /// 用默认配置（budget 0.02 / min_samples 4 / kappa 8）建立空观测上下文。
    pub fn new(budget: f64, min_samples: u32) -> Self {
        Self::with_config(EquityFloorConfig::from_setter(budget, min_samples))
    }

    /// 用显式配置建立空观测上下文（测试/内部用）。
    pub fn with_config(config: EquityFloorConfig) -> Self {
        let mut cfg = config;
        if !cfg.budget.is_finite() {
            cfg.budget = DEFAULT_EQUITY_FLOOR_BUDGET;
        }
        cfg.budget = cfg.budget.clamp(0.0, 1.0);
        if !cfg.kappa.is_finite() {
            cfg.kappa = DEFAULT_EQUITY_FLOOR_KAPPA;
        }
        cfg.kappa = cfg.kappa.max(0.0);
        Self {
            config: cfg,
            counts: [0u32; EQUITY_CLASS_COUNT],
            observed_keys: Vec::new(),
        }
    }

    /// 更新配置（保留已累积观测；用于会话中途调预算/门槛）。
    pub fn set_config(&mut self, budget: f64, min_samples: u32) {
        self.config = EquityFloorConfig::from_setter(budget, min_samples);
    }

    /// 当前配置。
    pub fn config(&self) -> EquityFloorConfig {
        self.config
    }

    /// 累积观测计数快照（诊断/单测用）。
    pub fn observed_counts(&self) -> &[u32; EQUITY_CLASS_COUNT] {
        &self.counts
    }

    /// 喂入一条敌方已观测动作（按动作发生时的状态归类；重复事件幂等不重复计数）。
    ///
    /// 返回 `true` = 本次计数生效；`false` = 重复事件 / 非法侧 / 死状态（未计数）。
    pub fn observe(&mut self, state: &BattleState, opp_side: usize, action: &BattleAction) -> bool {
        observe_class_counts(
            state,
            opp_side,
            action,
            &mut self.counts,
            &mut self.observed_keys,
        )
    }

    /// 从当前状态 + 累积观测重算展示块（决策点调用；纯函数语义、同输入同输出）。
    pub fn evaluate(
        &self,
        state: &BattleState,
        my_side: usize,
        opp_side: usize,
    ) -> Option<EquityFloorOut> {
        compute_equity_floor(state, my_side, opp_side, &self.counts, &self.config)
    }
}

/// 动作 → 抽象动作类下标（0..5）。
///
/// 复用 `multi_turn_solver::engine_action_class` 单点（L1-016）；其「其他」类（仅共鸣 /
/// 等待 / 未知技能）并入状态类，不新增第六类。
/// pub(crate)：`bounded_exploit` 决策接线共用同一类抽象（不复制归类逻辑）。
pub(crate) fn equity_class_of(state: &BattleState, side: usize, action: &BattleAction) -> usize {
    match engine_action_class(state, side, action) {
        0 => 0,
        1 => 1,
        2 => 2,
        3 => 3,
        4 => 4,
        _ => 2,
    }
}

/// 按类取确定性代表动作（每类取合法动作列表中首个；类序固定 0..5）。
/// pub(crate)：`bounded_exploit` 决策接线共用同一代表动作口径。
pub(crate) fn representative_actions(
    state: &BattleState,
    side: usize,
    legal: &[BattleAction],
) -> Vec<(usize, BattleAction)> {
    let mut reps = Vec::new();
    for cls in 0..EQUITY_CLASS_COUNT {
        if let Some(action) = legal
            .iter()
            .find(|a| equity_class_of(state, side, a) == cls)
        {
            reps.push((cls, action.clone()));
        }
    }
    reps
}

/// 单格估值：推进一回合后静态叶值（终局直接 1/0；否则既有 `static_state_value`）。
/// pub(crate)：`bounded_exploit` 决策接线共用同一格估值口径。
pub(crate) fn cell_value(
    state: &BattleState,
    my_side: usize,
    my_action: &BattleAction,
    opp_action: &BattleAction,
) -> f64 {
    let next = apply_action_pair(state, my_side, my_action, opp_action);
    if let Some(winner) = next.winner {
        return if winner == my_side { 1.0 } else { 0.0 };
    }
    MctsAgent::static_state_value(&next, my_side).clamp(0.0, 1.0)
}

/// 纯函数：从当前状态 + 会话累积观测计数算 `equity_floor/v1` 展示块。
///
/// 任一侧无合法动作 / 矩阵退化 ⇒ `None`（不伪造）；否则产出 5 类均衡混合与门控读数。
/// 不修改任何状态、无随机性、不引入第二套求解器（复用 `bounded_exploit_solution`）。
pub fn compute_equity_floor(
    state: &BattleState,
    my_side: usize,
    opp_side: usize,
    observed_counts: &[u32; EQUITY_CLASS_COUNT],
    config: &EquityFloorConfig,
) -> Option<EquityFloorOut> {
    if state.winner.is_some() || my_side >= state.sides.len() || opp_side >= state.sides.len() {
        return None;
    }
    let my_legal = LegalActionGenerator.generate_actions(state, my_side);
    let opp_legal = LegalActionGenerator.generate_actions(state, opp_side);
    let my_reps = representative_actions(state, my_side, &my_legal);
    let opp_reps = representative_actions(state, opp_side, &opp_legal);
    if my_reps.is_empty() || opp_reps.is_empty() {
        return None;
    }

    // 类级支付矩阵（行 = 我方类代表动作，列 = 敌方类代表动作）。
    let mut values: Vec<Vec<f64>> = Vec::with_capacity(my_reps.len());
    for (_, my_action) in &my_reps {
        let mut row = Vec::with_capacity(opp_reps.len());
        for (_, opp_action) in &opp_reps {
            row.push(cell_value(state, my_side, my_action, opp_action));
        }
        values.push(row);
    }

    // 观测计数投影到当前敌方列（按类匹配；无命中列不传计数）。
    let counts: Vec<(usize, u32)> = opp_reps
        .iter()
        .enumerate()
        .filter_map(|(col, (cls, _))| {
            let n = observed_counts.get(*cls).copied().unwrap_or(0);
            (n > 0).then_some((col, n))
        })
        .collect();
    let prior = uniform_dist(opp_reps.len());

    let mut cfg = BoundedExploitConfig {
        budget: config.budget.clamp(0.0, 1.0),
        kappa: config.kappa.max(0.0),
        min_samples: config.min_samples,
        margin: 0.0,
        state_conditional: false,
    };
    if !cfg.budget.is_finite() {
        cfg.budget = 0.0;
    }
    let sol = bounded_exploit_solution(&values, &counts, &prior, &cfg)?;

    // 均衡混合回填到 5 类固定顺序（不可用类 = 0），并归一。
    let mut probs = [0.0f64; EQUITY_CLASS_COUNT];
    for (row, (cls, _)) in my_reps.iter().enumerate() {
        if let Some(base) = sol.base_strategy.get(row) {
            if base.is_finite() {
                probs[*cls] += *base;
            }
        }
    }
    let sum: f64 = probs.iter().sum();
    if sum > 0.0 && sum.is_finite() {
        for p in &mut probs {
            *p /= sum;
        }
    } else {
        // 求解器已兜底均匀；这里再保险一次（不 panic）。
        let m = my_reps.len() as f64;
        for (row, (cls, _)) in my_reps.iter().enumerate() {
            let _ = row;
            probs[*cls] = if m > 0.0 { 1.0 / m } else { 0.0 };
        }
    }

    let mut top_idx = 0usize;
    for i in 1..EQUITY_CLASS_COUNT {
        if probs[i] > probs[top_idx] {
            top_idx = i;
        }
    }
    let equilibrium: Vec<EquityClassProb> = (0..EQUITY_CLASS_COUNT)
        .map(|i| EquityClassProb {
            class: EQUITY_CLASS_LABELS[i].to_string(),
            prob: probs[i],
        })
        .collect();

    // 门控状态机：样本不足 ⇒ gate_closed(min_samples)；收益/预算压死 ⇒ 对应原因。
    let gate = if sol.lambda > 0.0 {
        EquityFloorGate {
            status: EquityFloorGateStatus::GateOpen,
            reason: "confidence_gate_passed".to_string(),
        }
    } else if sol.n_obs < cfg.min_samples {
        EquityFloorGate {
            status: EquityFloorGateStatus::GateClosed,
            reason: "min_samples".to_string(),
        }
    } else if sol.gain < cfg.margin {
        EquityFloorGate {
            status: EquityFloorGateStatus::GateClosed,
            reason: "margin".to_string(),
        }
    } else {
        EquityFloorGate {
            status: EquityFloorGateStatus::GateClosed,
            reason: "exploitability_budget".to_string(),
        }
    };

    Some(EquityFloorOut {
        schema: EQUITY_FLOOR_SCHEMA.to_string(),
        equilibrium,
        top_class: EQUITY_CLASS_LABELS[top_idx].to_string(),
        confidence: sol.confidence,
        lambda: sol.lambda,
        exploitability: sol.exploitability,
        budget: cfg.budget,
        gate,
        note: EQUITY_FLOOR_NOTE.to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use battle_core::{BattlePetSpec, BattleSide, BattleTeamSpec, PetBattleState};
    use battle_core::models::battle_skill_spec::BattleSkillSpec;

    fn skill(name: &str, power: i32, category: &str, cost: i32) -> BattleSkillSpec {
        BattleSkillSpec {
            name: name.to_string(),
            power,
            r#type: "normal".to_string(),
            category: category.to_string(),
            energy_cost: cost,
            ..Default::default()
        }
    }

    fn gather() -> BattleSkillSpec {
        BattleSkillSpec {
            name: "聚能".to_string(),
            power: 0,
            r#type: "normal".to_string(),
            category: "status".to_string(),
            energy_cost: 0,
            is_common: true,
            ..Default::default()
        }
    }

    fn pet(name: &str, hp: i32, skills: Vec<BattleSkillSpec>) -> PetBattleState {
        let spec = BattlePetSpec {
            name: name.to_string(),
            skills,
            ..Default::default()
        };
        let mut p = PetBattleState::new(spec, 1, hp, 10, 10);
        p.current_hp = hp;
        p
    }

    /// 构造双侧状态：我方 4 类（攻击/防御/状态/聚能）+ 后备可换人；敌方 3 类（攻击/状态/换人）。
    fn fixture_state() -> BattleState {
        let my_spec = BattlePetSpec {
            name: "我方A".to_string(),
            skills: vec![
                skill("撞击", 40, "physical", 5),
                skill("铁壁", 0, "defense", 2),
                skill("强化", 0, "status", 2),
                gather(),
            ],
            ..Default::default()
        };
        let my_pet = PetBattleState::new(my_spec.clone(), 1, 150, 10, 10);
        let bench_spec = BattlePetSpec {
            name: "我方B".to_string(),
            skills: vec![skill("撞击", 40, "physical", 5)],
            ..Default::default()
        };
        let bench = PetBattleState::new(bench_spec.clone(), 2, 150, 10, 10);

        let opp_spec = BattlePetSpec {
            name: "敌方X".to_string(),
            skills: vec![
                skill("敌攻", 50, "physical", 5),
                skill("敌强化", 0, "status", 2),
            ],
            ..Default::default()
        };
        let opp_pet = PetBattleState::new(opp_spec.clone(), 3, 150, 10, 10);
        let opp_bench_spec = BattlePetSpec {
            name: "敌方Y".to_string(),
            skills: vec![skill("敌攻", 50, "physical", 5)],
            ..Default::default()
        };
        let opp_bench = PetBattleState::new(opp_bench_spec.clone(), 4, 150, 10, 10);

        let side0 = BattleSide::new(
            BattleTeamSpec {
                player_id: "p0".into(),
                player_name: "p0".into(),
                pets: vec![my_spec, bench_spec],
                ..Default::default()
            },
            vec![my_pet, bench],
        );
        let side1 = BattleSide::new(
            BattleTeamSpec {
                player_id: "p1".into(),
                player_name: "p1".into(),
                pets: vec![opp_spec, opp_bench_spec],
                ..Default::default()
            },
            vec![opp_pet, opp_bench],
        );
        BattleState::new(vec![side0, side1])
    }

    #[test]
    fn pure_compute_schema_normalized_and_gate_closed_without_obs() {
        let state = fixture_state();
        let counts = [0u32; EQUITY_CLASS_COUNT];
        let cfg = EquityFloorConfig::default();
        let out = compute_equity_floor(&state, 0, 1, &counts, &cfg).expect("应产出展示块");
        assert_eq!(out.schema, "equity_floor/v1");
        assert_eq!(out.equilibrium.len(), EQUITY_CLASS_COUNT);
        let sum: f64 = out.equilibrium.iter().map(|e| e.prob).sum();
        assert!((sum - 1.0).abs() < 1e-9, "均衡混合应归一: {sum}");
        for e in &out.equilibrium {
            assert!(e.prob.is_finite() && e.prob >= 0.0 && e.prob <= 1.0);
        }
        // 不可用类（换人未在代表行? 我方有后备可换人 ⇒ 换人类应可用）检查标签集合。
        let labels: Vec<&str> = out.equilibrium.iter().map(|e| e.class.as_str()).collect();
        assert_eq!(labels, vec!["attack", "defense", "status", "charge", "switch"]);
        // 无观测 ⇒ 门控关闭、λ=0、用均衡底。
        assert_eq!(out.gate.status, EquityFloorGateStatus::GateClosed);
        assert_eq!(out.gate.reason, "min_samples");
        assert_eq!(out.confidence, 0.0);
        assert_eq!(out.lambda, 0.0);
        assert_eq!(out.budget, cfg.budget);
        assert!(out.exploitability >= 0.0);
        assert!(!out.note.is_empty());
        let max_prob = out
            .equilibrium
            .iter()
            .map(|e| e.prob)
            .fold(f64::NEG_INFINITY, f64::max);
        assert!(
            out.equilibrium
                .iter()
                .any(|e| e.class == out.top_class && (e.prob - max_prob).abs() < 1e-12),
            "top_class 应为均衡混合最大项"
        );
    }

    #[test]
    fn gate_stays_closed_when_samples_insufficient() {
        let state = fixture_state();
        let mut ctx = EquityFloorCtx::new(0.5, 4);
        let opp_action = BattleAction::UseSkill {
            skill_index: 0,
            use_resonance: false,
            skill_choice: None,
        };
        assert!(ctx.observe(&state, 1, &opp_action));
        let out = ctx.evaluate(&state, 0, 1).expect("应产出展示块");
        assert_eq!(out.gate.status, EquityFloorGateStatus::GateClosed);
        assert_eq!(out.gate.reason, "min_samples");
        assert_eq!(out.lambda, 0.0, "样本不足不得偏移");
        assert!(out.confidence > 0.0, "置信度是后验量（不因门控关闭而归零）");
        let sum: f64 = out.equilibrium.iter().map(|e| e.prob).sum();
        assert!((sum - 1.0).abs() < 1e-9, "门控关闭仍输出归一均衡底");
    }

    #[test]
    fn gate_opens_with_enough_samples_and_respects_budget() {
        let state = fixture_state();
        // kappa=0 ⇒ 有样本即全信数据（便于确认门控放行动作）；预算 0.2。
        let cfg = EquityFloorConfig {
            budget: 0.2,
            min_samples: 2,
            kappa: 0.0,
        };
        let mut ctx = EquityFloorCtx::with_config(cfg);
        let opp_actions = LegalActionGenerator.generate_actions(&state, 1);
        assert!(opp_actions.len() >= 2, "夹具敌方应有多类合法动作");
        // 用不同回合号喂入同动作，避免去重；凑足样本。
        let mut observed = 0u32;
        for turn in 1..=12 {
            let mut st = state.clone();
            st.turn = turn;
            let action = &opp_actions[(turn as usize) % opp_actions.len()];
            if ctx.observe(&st, 1, action) {
                observed += 1;
            }
        }
        assert!(observed >= cfg.min_samples, "应累积足够观测: {observed}");
        let out = ctx.evaluate(&state, 0, 1).expect("应产出展示块");
        assert!(out.confidence > 0.0, "有观测应有置信度: {out:?}");
        assert_eq!(out.budget, 0.2);
        assert!(
            out.exploitability <= out.budget + 1e-6,
            "有界剥削 exploitability 不得超预算: {out:?}"
        );
        let sum: f64 = out.equilibrium.iter().map(|e| e.prob).sum();
        assert!((sum - 1.0).abs() < 1e-9, "均衡混合应归一: {out:?}");
        assert!(out.lambda >= 0.0 && out.lambda <= 1.0);
        assert_eq!(
            out.gate.status,
            EquityFloorGateStatus::GateOpen,
            "样本/预算足够且矩阵有可读增益时应放行偏移: {out:?}"
        );
        assert!(out.lambda > 0.0, "门控放行应有 λ>0: {out:?}");
        assert_eq!(out.gate.reason, "confidence_gate_passed");
    }

    #[test]
    fn observe_is_idempotent_for_duplicate_event() {
        let state = fixture_state();
        let mut ctx = EquityFloorCtx::new(0.02, 4);
        let action = BattleAction::UseSkill {
            skill_index: 0,
            use_resonance: false,
            skill_choice: None,
        };
        assert!(ctx.observe(&state, 1, &action), "首次观测应计数");
        let before = *ctx.observed_counts();
        assert!(!ctx.observe(&state, 1, &action), "同事件重复观测应幂等");
        assert_eq!(*ctx.observed_counts(), before, "重复观测不得改变计数");
        // 不同回合同动作 = 新事件，应计数。
        let mut next_turn = state.clone();
        next_turn.turn += 1;
        assert!(ctx.observe(&next_turn, 1, &action), "新回合同动作应计数");
        let after = *ctx.observed_counts();
        let sum_before: u32 = before.iter().sum();
        let sum_after: u32 = after.iter().sum();
        assert_eq!(sum_after, sum_before + 1, "只新增一条观测");
    }

    #[test]
    fn recompute_follows_current_state_on_different_decision_points() {
        let state_a = fixture_state();
        let mut state_b = fixture_state();
        // 决策点 B：我方只剩单宠 + 仅攻击技（无换人/防御/状态）——当前状态变化 ⇒
        // 输出必须跟随当前状态重算（旧决策点结论不得沿用）。
        state_b.sides[0].pets.truncate(1);
        state_b.sides[0].team_spec.pets.truncate(1);
        state_b.sides[0].current_idx = 0;
        state_b.sides[0].pets[0].spec.skills = vec![skill("撞击", 40, "physical", 5)];
        state_b.turn = 5;

        let mut ctx = EquityFloorCtx::new(0.2, 2);
        let opp_actions = LegalActionGenerator.generate_actions(&state_a, 1);
        for (i, action) in opp_actions.iter().enumerate() {
            let mut st = state_a.clone();
            st.turn = (i + 1) as i32;
            ctx.observe(&st, 1, action);
        }

        let out_a = ctx.evaluate(&state_a, 0, 1).expect("A 产出");
        let out_a_again = ctx.evaluate(&state_a, 0, 1).expect("A 再算");
        assert_eq!(out_a, out_a_again, "同输入重算幂等");
        let out_b = ctx.evaluate(&state_b, 0, 1).expect("B 产出");
        assert_ne!(
            out_a.equilibrium, out_b.equilibrium,
            "当前状态变化（可用动作类变化）应触发输出重算"
        );
        let switch_b = out_b
            .equilibrium
            .iter()
            .find(|e| e.class == "switch")
            .map(|e| e.prob)
            .unwrap_or(-1.0);
        assert_eq!(switch_b, 0.0, "单宠状态不可换人 ⇒ 换人类概率归零");
        // 同一会话上下文累积观测不随状态变化被清空（跨回合保留）。
        assert!(ctx.observed_counts().iter().sum::<u32>() > 0);
    }
}
