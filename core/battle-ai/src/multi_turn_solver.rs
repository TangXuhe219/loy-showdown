//! RM-AI-020 Batch 0：有限期同时行动零和博弈求解器原型（离线能力，不接产品）。
//!
//! ## 当前实际实现效果
//! - 通用 trait [`SimultaneousMoveGame`]：状态/动作 + `step` 确定性转移 + 终局/叶值；
//! - [`solve_finite_horizon`]：按剩余层数回溯（backward induction），每个非终局状态的
//!   同时行动收益矩阵用 **regret matching+（CFR+ 风格）** [`solve_matrix_regret_plus`]
//!   求混合策略；返回每状态策略、博弈值与 exploitability；
//! - [`exploitability`]：对给定策略表计算 row / col 最优响应价值与 BR gap
//!   （`row_gap = row_br − value`，`col_gap = value − col_br`，取最大值为 exploitability）；
//! - [`EngineDuelGame`]：真实引擎适配——状态 = `BattleState`，动作类按 **攻击 / 防御 /
//!   状态 / 聚能 / 换人** 聚类取代表合法动作，转移走既有
//!   [`crate::payoff_matrix::apply_action_pair`] 真实结算，叶值用确定性随机 rollout；
//!   不复制伤害/规则公式（L1-018）。
//!
//! 边界（L1-019）：本模块是 **原型**，状态按 `BattleState` 整棵展开、动作类聚类与
//! 叶值 rollout 都是粗近似；不替换 `payoff_matrix` / `NashMixAgent` 旧语义，不接产品
//! 默认路径。`solve_finite_horizon` 的策略表按 `(ply, state_key)` 记忆（公开状态 Markov
//! 策略口径）；同时行动按双方当前策略联合求期望，不做 private history 建模。
//!
//! 合规：✅ L1-001/L1-003/L1-016/L1-018/L1-019；F8/F12。

use std::collections::HashMap;

use battle_core::engine::legal_action_generator::LegalActionGenerator;
use battle_core::engine::runtime_skills_for_side;
use battle_core::models::battle_action::BattleAction;
use battle_core::models::battle_state::BattleState;

use crate::action_pruner::ActionPruner;
use crate::mcts_agent::{tree_type_resolver, MctsAgent};
use crate::opponent_sampler::RandomOpponentSampler;
use crate::rng::SimpleRng;
use crate::value_network::StateValueEvaluator;

/// 有限期同时行动零和博弈接口（player 0 视角收益 ∈ [0, 1]，player 1 相反）。
pub trait SimultaneousMoveGame {
    type State: Clone;
    type Action: Clone;

    fn initial_state(&self) -> Self::State;
    /// 稳定状态键（用于策略表/记忆；不得含隐藏真值随机性）。
    fn state_key(&self, state: &Self::State) -> String;
    /// 当前状态玩家可选动作（确定性顺序）。
    fn actions(&self, state: &Self::State, player: usize) -> Vec<Self::Action>;
    /// 同时行动后确定性转移。
    fn step(&self, state: &Self::State, a0: &Self::Action, a1: &Self::Action) -> Self::State;
    /// 终局收益（player 0 视角 ∈ [0, 1]）；非终局返回 None。
    fn terminal_value(&self, state: &Self::State) -> Option<f64>;
    /// 非终局但达到展开深度上限时的叶值（player 0 视角 ∈ [0, 1]）。
    fn leaf_value(&self, state: &Self::State) -> f64;
    /// 最大展开层数（每层 = 一个同时行动回合计）。
    fn max_plies(&self) -> usize;
}

/// 单状态同时行动矩阵博弈求解结果。
#[derive(Debug, Clone, PartialEq)]
pub struct MatrixSolution {
    /// player 0（最大化行玩家）混合策略。
    pub row_strategy: Vec<f64>,
    /// player 1（最小化列玩家）混合策略。
    pub col_strategy: Vec<f64>,
    /// 双方混合策略下的期望收益（player 0 视角）。
    pub value: f64,
    /// 双方最优响应 gap 的最大值（`max(row_br − value, value − col_br)`，≥0）。
    pub exploitability: f64,
    pub iterations: usize,
}

fn uniform(n: usize) -> Vec<f64> {
    if n == 0 {
        Vec::new()
    } else {
        vec![1.0 / n as f64; n]
    }
}

fn regret_matching(regrets: &[f64]) -> Vec<f64> {
    let sum: f64 = regrets.iter().filter(|r| **r > 0.0).sum();
    if sum > 0.0 {
        regrets
            .iter()
            .map(|r| if *r > 0.0 { *r / sum } else { 0.0 })
            .collect()
    } else {
        uniform(regrets.len())
    }
}

fn normalize(mut v: Vec<f64>) -> Vec<f64> {
    let sum: f64 = v.iter().sum();
    if sum > 0.0 && sum.is_finite() {
        for x in &mut v {
            *x /= sum;
        }
        v
    } else {
        uniform(v.len())
    }
}

/// 同时行动零和矩阵博弈：regret matching+（CFR+ 风格，正 regret 截断 + 线性平均）。
///
/// 空/畸形矩阵返回空策略与 0.5 值（不 panic）。`iterations=0` 退化为均匀策略。
pub fn solve_matrix_regret_plus(matrix: &[Vec<f64>], iterations: usize) -> MatrixSolution {
    let m = matrix.len();
    let n = matrix.first().map(Vec::len).unwrap_or(0);
    if m == 0 || n == 0 || matrix.iter().any(|r| r.len() != n) {
        return MatrixSolution {
            row_strategy: uniform(m),
            col_strategy: uniform(n),
            value: 0.5,
            exploitability: 0.5,
            iterations,
        };
    }
    let mut row_regret = vec![0.0f64; m];
    let mut col_regret = vec![0.0f64; n];
    let mut row_sum = vec![0.0f64; m];
    let mut col_sum = vec![0.0f64; n];
    let mut last_row = uniform(m);
    let mut last_col = uniform(n);

    for t in 1..=iterations {
        let row = regret_matching(&row_regret);
        let col = regret_matching(&col_regret);
        last_row = row.clone();
        last_col = col.clone();
        let mut row_vals = vec![0.0f64; m];
        let mut col_vals = vec![0.0f64; n];
        for i in 0..m {
            for j in 0..n {
                row_vals[i] += matrix[i][j] * col[j];
                col_vals[j] += row[i] * matrix[i][j];
            }
        }
        let value: f64 = row.iter().zip(row_vals.iter()).map(|(p, v)| p * v).sum();
        for i in 0..m {
            let r = row_regret[i] + (row_vals[i] - value);
            row_regret[i] = r.max(0.0);
        }
        for j in 0..n {
            // 列玩家最小化收益：选择 j 的收益 lower => regret = value - col_vals[j]
            let r = col_regret[j] + (value - col_vals[j]);
            col_regret[j] = r.max(0.0);
        }
        let w = t as f64;
        for i in 0..m {
            row_sum[i] += w * row[i];
        }
        for j in 0..n {
            col_sum[j] += w * col[j];
        }
    }

    let row_strategy = normalize(if iterations == 0 { last_row } else { row_sum });
    let col_strategy = normalize(if iterations == 0 { last_col } else { col_sum });
    let mut value = 0.0f64;
    for i in 0..m {
        for j in 0..n {
            value += row_strategy[i] * col_strategy[j] * matrix[i][j];
        }
    }
    let row_br = (0..m)
        .map(|i| (0..n).map(|j| matrix[i][j] * col_strategy[j]).sum::<f64>())
        .fold(f64::NEG_INFINITY, f64::max);
    let col_br = (0..n)
        .map(|j| (0..m).map(|i| row_strategy[i] * matrix[i][j]).sum::<f64>())
        .fold(f64::INFINITY, f64::min);
    let row_gap = (row_br - value).max(0.0);
    let col_gap = (value - col_br).max(0.0);
    MatrixSolution {
        row_strategy,
        col_strategy,
        value,
        exploitability: row_gap.max(col_gap),
        iterations,
    }
}

/// 单状态节点求解结果（策略数组与 `actions0` / `actions1` 同序）。
#[derive(Debug, Clone)]
pub struct NodeSolution<A> {
    pub actions0: Vec<A>,
    pub actions1: Vec<A>,
    pub strategy0: Vec<f64>,
    pub strategy1: Vec<f64>,
    pub value: f64,
    pub exploitability: f64,
}

/// 有限期多回合求解结果。
#[derive(Debug, Clone)]
pub struct MultiTurnSolution<A> {
    pub value: f64,
    /// 键 = `format!("{ply}|{}", game.state_key(state))`。
    pub strategies: HashMap<String, NodeSolution<A>>,
    pub states_solved: usize,
    pub leaf_evaluations: usize,
}

/// 求解预算（0 = 不限制）；用于防止状态/转移爆炸卡死。
/// 超预算时不是报错，而是**显式降级为叶值**并置 `budget_exceeded`（L1-019 不静默）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct SolverBudget {
    /// 最多展开的矩阵节点数（含根；0 = 不限制）。
    pub max_states: usize,
    /// 最多叶值评估次数（含预算降级叶；0 = 不限制）。
    pub max_leaf_evaluations: usize,
    /// 最多状态转移 `step` 调用次数（0 = 不限制）。
    pub max_transitions: usize,
}

impl SolverBudget {
    pub fn unlimited() -> Self {
        Self::default()
    }

    pub fn is_unlimited(&self) -> bool {
        self.max_states == 0 && self.max_leaf_evaluations == 0 && self.max_transitions == 0
    }
}

/// 带预算求解结果（预算触顶时 value/策略为显式近似的叶值降级）。
#[derive(Debug, Clone)]
pub struct BudgetedSolution<A> {
    pub solution: MultiTurnSolution<A>,
    pub budget_exceeded: bool,
    /// 实际 `game.step` 调用次数。
    pub transitions: usize,
    /// 实际展开的矩阵节点数。
    pub states_expanded: usize,
    /// 因预算触顶改为直接取叶值的次数。
    pub budget_fallbacks: usize,
}

fn node_key<G: SimultaneousMoveGame>(game: &G, state: &G::State, ply: usize) -> String {
    format!("{ply}|{}", game.state_key(state))
}

struct Solver<'a, G: SimultaneousMoveGame> {
    game: &'a G,
    iterations: usize,
    values: HashMap<String, f64>,
    strategies: HashMap<String, NodeSolution<G::Action>>,
    states_solved: usize,
    leaf_evaluations: usize,
    budget: SolverBudget,
    transitions: usize,
    states_expanded: usize,
    budget_exceeded: bool,
    budget_fallbacks: usize,
}

impl<'a, G: SimultaneousMoveGame> Solver<'a, G> {
    fn budget_hit(&self) -> bool {
        (self.budget.max_states > 0 && self.states_expanded >= self.budget.max_states)
            || (self.budget.max_leaf_evaluations > 0
                && self.leaf_evaluations >= self.budget.max_leaf_evaluations)
            || (self.budget.max_transitions > 0 && self.transitions >= self.budget.max_transitions)
    }

    fn leaf_fallback(&mut self, state: &G::State) -> f64 {
        self.budget_fallbacks += 1;
        self.leaf_evaluations += 1;
        self.game.leaf_value(state).clamp(0.0, 1.0)
    }

    fn value(&mut self, state: &G::State, ply: usize) -> f64 {
        if let Some(v) = self.game.terminal_value(state) {
            return v.clamp(0.0, 1.0);
        }
        if ply >= self.game.max_plies() {
            self.leaf_evaluations += 1;
            return self.game.leaf_value(state).clamp(0.0, 1.0);
        }
        let key = node_key(self.game, state, ply);
        if let Some(v) = self.values.get(&key) {
            return *v;
        }
        if self.budget_hit() {
            self.budget_exceeded = true;
            return self.leaf_fallback(state);
        }
        let a0 = self.game.actions(state, 0);
        let a1 = self.game.actions(state, 1);
        if a0.is_empty() || a1.is_empty() {
            self.leaf_evaluations += 1;
            let v = self.game.leaf_value(state).clamp(0.0, 1.0);
            self.values.insert(key, v);
            return v;
        }
        self.states_expanded += 1;
        let mut matrix = Vec::with_capacity(a0.len());
        for x in &a0 {
            let mut row = Vec::with_capacity(a1.len());
            for y in &a1 {
                if self.budget_hit() {
                    self.budget_exceeded = true;
                    row.push(self.leaf_fallback(state));
                } else {
                    self.transitions += 1;
                    let next = self.game.step(state, x, y);
                    row.push(self.value(&next, ply + 1));
                }
            }
            matrix.push(row);
        }
        let sol = solve_matrix_regret_plus(&matrix, self.iterations);
        self.strategies.insert(
            key.clone(),
            NodeSolution {
                actions0: a0,
                actions1: a1,
                strategy0: sol.row_strategy.clone(),
                strategy1: sol.col_strategy.clone(),
                value: sol.value,
                exploitability: sol.exploitability,
            },
        );
        self.values.insert(key, sol.value);
        self.states_solved += 1;
        sol.value
    }
}

/// 有限期同时行动零和博弈回溯求解（无预算；旧行为不变）。
pub fn solve_finite_horizon<G: SimultaneousMoveGame>(
    game: &G,
    matrix_iterations: usize,
) -> MultiTurnSolution<G::Action> {
    solve_finite_horizon_with_budget(game, matrix_iterations, SolverBudget::unlimited()).solution
}

/// 有限期同时行动零和博弈回溯求解（带节点/叶值/转移预算；超预算显式降级叶值）。
pub fn solve_finite_horizon_with_budget<G: SimultaneousMoveGame>(
    game: &G,
    matrix_iterations: usize,
    budget: SolverBudget,
) -> BudgetedSolution<G::Action> {
    let initial = game.initial_state();
    let mut solver = Solver {
        game,
        iterations: matrix_iterations,
        values: HashMap::new(),
        strategies: HashMap::new(),
        states_solved: 0,
        leaf_evaluations: 0,
        budget,
        transitions: 0,
        states_expanded: 0,
        budget_exceeded: false,
        budget_fallbacks: 0,
    };
    let value = solver.value(&initial, 0);
    let budget_exceeded = solver.budget_exceeded;
    let transitions = solver.transitions;
    let states_expanded = solver.states_expanded;
    let budget_fallbacks = solver.budget_fallbacks;
    let solution = MultiTurnSolution {
        value,
        strategies: solver.strategies,
        states_solved: solver.states_solved,
        leaf_evaluations: solver.leaf_evaluations,
    };
    BudgetedSolution {
        solution,
        budget_exceeded,
        transitions,
        states_expanded,
        budget_fallbacks,
    }
}

/// 策略 exploitability 报告（player 0 视角收益）。
#[derive(Debug, Clone, PartialEq)]
pub struct ExploitabilityReport {
    pub value: f64,
    pub row_best_response: f64,
    pub col_best_response: f64,
    pub row_gap: f64,
    pub col_gap: f64,
    pub exploitability: f64,
}

fn strategy_or_uniform<A: Clone>(
    sol: &MultiTurnSolution<A>,
    key: &str,
    player: usize,
    n_actions: usize,
) -> Vec<f64> {
    if let Some(ns) = sol.strategies.get(key) {
        let s = if player == 0 { &ns.strategy0 } else { &ns.strategy1 };
        if s.len() == n_actions {
            return s.clone();
        }
    }
    uniform(n_actions)
}

struct BrCalc<'a, G: SimultaneousMoveGame> {
    game: &'a G,
    sol: &'a MultiTurnSolution<G::Action>,
    memo_row: HashMap<String, f64>,
    memo_col: HashMap<String, f64>,
}

impl<'a, G: SimultaneousMoveGame> BrCalc<'a, G> {
    fn br_row(&mut self, state: &G::State, ply: usize) -> f64 {
        if let Some(v) = self.game.terminal_value(state) {
            return v.clamp(0.0, 1.0);
        }
        if ply >= self.game.max_plies() {
            return self.game.leaf_value(state).clamp(0.0, 1.0);
        }
        let key = node_key(self.game, state, ply);
        if let Some(v) = self.memo_row.get(&key) {
            return *v;
        }
        let a0 = self.game.actions(state, 0);
        let a1 = self.game.actions(state, 1);
        if a0.is_empty() || a1.is_empty() {
            return self.game.leaf_value(state).clamp(0.0, 1.0);
        }
        let opp = strategy_or_uniform(self.sol, &key, 1, a1.len());
        let mut best = f64::NEG_INFINITY;
        for x in &a0 {
            let mut ev = 0.0;
            for (j, y) in a1.iter().enumerate() {
                let next = self.game.step(state, x, y);
                ev += opp[j] * self.br_row(&next, ply + 1);
            }
            best = best.max(ev);
        }
        self.memo_row.insert(key, best);
        best
    }

    fn br_col(&mut self, state: &G::State, ply: usize) -> f64 {
        if let Some(v) = self.game.terminal_value(state) {
            return v.clamp(0.0, 1.0);
        }
        if ply >= self.game.max_plies() {
            return self.game.leaf_value(state).clamp(0.0, 1.0);
        }
        let key = node_key(self.game, state, ply);
        if let Some(v) = self.memo_col.get(&key) {
            return *v;
        }
        let a0 = self.game.actions(state, 0);
        let a1 = self.game.actions(state, 1);
        if a0.is_empty() || a1.is_empty() {
            return self.game.leaf_value(state).clamp(0.0, 1.0);
        }
        let opp = strategy_or_uniform(self.sol, &key, 0, a0.len());
        let mut best = f64::INFINITY;
        for y in &a1 {
            let mut ev = 0.0;
            for (i, x) in a0.iter().enumerate() {
                let next = self.game.step(state, x, y);
                ev += opp[i] * self.br_col(&next, ply + 1);
            }
            best = best.min(ev);
        }
        self.memo_col.insert(key, best);
        best
    }
}

/// 对给定解的策略表计算 best-response exploitability。
pub fn exploitability<G: SimultaneousMoveGame>(
    game: &G,
    sol: &MultiTurnSolution<G::Action>,
) -> ExploitabilityReport {
    let initial = game.initial_state();
    let mut calc = BrCalc {
        game,
        sol,
        memo_row: HashMap::new(),
        memo_col: HashMap::new(),
    };
    let row_br = calc.br_row(&initial, 0).clamp(0.0, 1.0);
    let col_br = calc.br_col(&initial, 0).clamp(0.0, 1.0);
    let value = sol.value.clamp(0.0, 1.0);
    let row_gap = (row_br - value).max(0.0);
    let col_gap = (value - col_br).max(0.0);
    ExploitabilityReport {
        value,
        row_best_response: row_br,
        col_best_response: col_br,
        row_gap,
        col_gap,
        exploitability: row_gap.max(col_gap),
    }
}

/// 简化 FNV-1a 32-bit（仅用于叶值 rollout 的确定性种子派生；非安全用途）。
fn fnv1a32(bytes: &[u8]) -> u32 {
    let mut h: u32 = 0x811c_9dc5;
    for b in bytes {
        h ^= u32::from(*b);
        h = h.wrapping_mul(0x0100_0193);
    }
    h | 1
}

/// 引擎适配动作抽象档位（Stage 1 探矿用；原型，不接产品）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ActionAbstraction {
    /// 粗：Attack/Defense/Status/Gather/Switch 5 类各取首个合法代表动作（Batch 0 既有行为）。
    Coarse,
    /// 细：复用 `ActionPruner` 裁剪后的实际合法动作（保留技能身份；每方 ≤ max_actions）。
    Fine { max_actions: usize },
    /// 类别保序：每类（攻/防/状态/聚能/换人/其他）先取启发式分最高代表，再按优先级保留
    /// 最多 `max_actions` 个类别（应对三角优先；低能量聚能优先于换人，否则换人优先；Other 最后）。
    CategoryBalanced { max_actions: usize },
}

/// 叶值评估档位（探矿用；原型，不接产品）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LeafEvalMode {
    /// 既有 behavior：确定性 rollout（`rollout_turns` 截断后走截断回报）。
    Rollout,
    /// 便宜静态叶：零 rollout，直接用 `MctsAgent::static_state_value`
    /// （命格差主导 + 同命格下能量/成长/HP 势能 tie-break；非精确终局值）。
    StaticHeuristic,
    /// 价值网叶：调用挂载的 `StateValueEvaluator`（特征口径/维度由调用方按模型卡配置）。
    /// 未挂载评估器时显式回退 `StaticHeuristic`（调用方应显式加载，不应依赖回退）。
    ValueNet,
}

/// 类别保序裁剪（`ActionAbstraction::CategoryBalanced` 实现）：
/// 先按动作类各取启发式分最高代表，再按优先级保留最多 `max_actions` 类；
/// 优先级 = 攻/防/状态（应对三角）→ 低能量（<5）时聚能优先于换人、否则换人优先 → Other。
fn category_balanced_actions(
    state: &BattleState,
    side: usize,
    legal: Vec<BattleAction>,
    max_actions: usize,
) -> Vec<BattleAction> {
    let n = max_actions.max(1);
    let pruner = ActionPruner::new(n, 8.0);
    let mut best: Vec<Option<(usize, BattleAction, f64)>> = (0..6).map(|_| None).collect();
    for (idx, a) in legal.into_iter().enumerate() {
        let c = engine_action_class(state, side, &a).min(5);
        let score = pruner.heuristic_score(state, side, &a);
        let take = match &best[c] {
            None => true,
            Some((_, _, s)) => score > *s,
        };
        if take {
            best[c] = Some((idx, a, score));
        }
    }
    let energy = state
        .sides
        .get(side)
        .map(|s| s.current_pet().energy)
        .unwrap_or(0);
    let mut order = vec![0usize, 1, 2];
    if energy < 5 {
        order.push(3);
        order.push(4);
    } else {
        order.push(4);
        order.push(3);
    }
    order.push(5);
    let mut chosen: Vec<(usize, BattleAction)> = Vec::new();
    for c in order {
        if chosen.len() >= n {
            break;
        }
        if let Some((idx, a, _)) = best[c].take() {
            chosen.push((idx, a));
        }
    }
    chosen.sort_by_key(|(idx, _)| *idx);
    chosen.into_iter().map(|(_, a)| a).collect()
}

/// 引擎动作类：0=Attack / 1=Defense / 2=Status / 3=Gather / 4=Switch / 5=Other。
///
/// 与 `EngineDuelGame` 粗抽象同一分类实现（公开给探矿/策略映射复用，避免复制分类规则）。
pub fn engine_action_class(state: &BattleState, side: usize, action: &BattleAction) -> usize {
    match action {
        BattleAction::UseSkill { skill_index, .. } => {
            let skills = runtime_skills_for_side(state, side);
            match skills.get(*skill_index) {
                Some(s) if s.name == "聚能" || s.is_common => 3,
                Some(s) if s.is_attack() && s.power > 0 => 0,
                Some(s) if s.is_defense() || s.category == "defense" => 1,
                Some(s) if s.is_status() || s.category == "status" => 2,
                _ => 5,
            }
        }
        BattleAction::SwitchPet { .. } => 4,
        BattleAction::ResonanceOnly | BattleAction::Wait => 5,
    }
}

/// 真实引擎适配：`BattleState` 作为状态，动作按 5 类聚类取代表合法动作，
/// 转移用既有 `payoff_matrix::apply_action_pair` 引擎结算，叶值用确定性 rollout。
///
/// Stage 1 扩展：`row_side`（视角，默认 0 = 旧行为）与 `abstraction`（粗/细两档，默认粗）。
pub struct EngineDuelGame {
    root: BattleState,
    max_plies: usize,
    rollout_turns: u32,
    rollout_samples: u32,
    row_side: usize,
    abstraction: ActionAbstraction,
    heuristic_leaf: bool,
    leaf_mode: LeafEvalMode,
    /// `LeafEvalMode::ValueNet` 使用的状态价值评估器（含特征口径/曝光快照）。
    value_evaluator: Option<StateValueEvaluator>,
}

impl EngineDuelGame {
    pub fn new(root: BattleState, max_plies: usize, rollout_turns: u32) -> Self {
        Self {
            root,
            max_plies: max_plies.max(1),
            rollout_turns: rollout_turns.max(1),
            rollout_samples: 1,
            row_side: 0,
            abstraction: ActionAbstraction::Coarse,
            heuristic_leaf: false,
            leaf_mode: LeafEvalMode::Rollout,
            value_evaluator: None,
        }
    }

    /// 叶值档位：默认 `Rollout`（旧行为）；`StaticHeuristic` 为便宜静态叶（非精确）；
    /// `ValueNet` 为状态价值评估器叶（需同时 `with_value_evaluator`）。
    pub fn with_leaf_mode(mut self, leaf_mode: LeafEvalMode) -> Self {
        self.leaf_mode = leaf_mode;
        self
    }

    /// 挂载价值网叶评估器（`LeafEvalMode::ValueNet` 消费；评估器内含特征口径/曝光快照）。
    pub fn with_value_evaluator(mut self, value_evaluator: StateValueEvaluator) -> Self {
        self.value_evaluator = Some(value_evaluator);
        self
    }

    pub fn with_rollout_samples(mut self, samples: u32) -> Self {
        self.rollout_samples = samples.max(1);
        self
    }

    /// 叶值 rollout 是否用引擎启发式 rollout 策略（默认 false = 旧随机 rollout）。
    pub fn with_heuristic_leaf(mut self, enabled: bool) -> Self {
        self.heuristic_leaf = enabled;
        self
    }

    /// row 玩家视角（0 或 1；非 0 一律按 1）。默认 0 = Batch 0 旧行为。
    pub fn with_row_side(mut self, side: usize) -> Self {
        self.row_side = if side == 0 { 0 } else { 1 };
        self
    }

    pub fn with_abstraction(mut self, abstraction: ActionAbstraction) -> Self {
        self.abstraction = abstraction;
        self
    }

    pub fn row_side(&self) -> usize {
        self.row_side
    }

    pub fn abstraction(&self) -> ActionAbstraction {
        self.abstraction
    }

    /// `player` 是 row/col 视角（0=row, 1=col）→ 引擎实际侧号。
    fn actual_side(&self, player: usize) -> usize {
        if player == 0 {
            self.row_side
        } else {
            1 - self.row_side
        }
    }

    /// 动作类（保留旧关联函数名；实现单点在 [`engine_action_class`]）。
    fn action_class(state: &BattleState, side: usize, action: &BattleAction) -> usize {
        engine_action_class(state, side, action)
    }
}

impl SimultaneousMoveGame for EngineDuelGame {
    type State = BattleState;
    type Action = BattleAction;

    fn initial_state(&self) -> Self::State {
        self.root.clone()
    }

    fn state_key(&self, state: &Self::State) -> String {
        crate::deep_advisor::state_fingerprint(state)
    }

    fn actions(&self, state: &Self::State, player: usize) -> Vec<Self::Action> {
        let side = self.actual_side(player);
        let legal = LegalActionGenerator.generate_actions(state, side);
        match self.abstraction {
            ActionAbstraction::Coarse => {
                let mut seen = [false; 6];
                let mut out = Vec::new();
                for a in legal {
                    let c = Self::action_class(state, side, &a);
                    if c < seen.len() && !seen[c] {
                        seen[c] = true;
                        out.push(a);
                    }
                }
                out
            }
            ActionAbstraction::Fine { max_actions } => {
                let pruner = ActionPruner::new(max_actions.max(1), 8.0);
                pruner.prune_one_side(state, side, &legal)
            }
            ActionAbstraction::CategoryBalanced { max_actions } => {
                category_balanced_actions(state, side, legal, max_actions)
            }
        }
    }

    fn step(&self, state: &Self::State, a0: &Self::Action, a1: &Self::Action) -> Self::State {
        crate::payoff_matrix::apply_action_pair(state, self.row_side, a0, a1)
    }

    fn terminal_value(&self, state: &Self::State) -> Option<f64> {
        state
            .winner
            .map(|w| if w == self.row_side { 1.0 } else { 0.0 })
    }

    fn leaf_value(&self, state: &Self::State) -> f64 {
        match self.leaf_mode {
            LeafEvalMode::StaticHeuristic => {
                return MctsAgent::static_state_value(state, self.row_side).clamp(0.0, 1.0);
            }
            LeafEvalMode::ValueNet => {
                if let Some(ve) = &self.value_evaluator {
                    return ve.evaluate_state(state, self.row_side).clamp(0.0, 1.0);
                }
                // 显式降级：未挂评估器时退静态叶（调用方应预检；不 panic 以免中断批量探矿）。
                return MctsAgent::static_state_value(state, self.row_side).clamp(0.0, 1.0);
            }
            LeafEvalMode::Rollout => {}
        }
        let seed = fnv1a32(self.state_key(state).as_bytes());
        let mut rng = SimpleRng::from_seed(seed);
        let rollout: Option<Box<dyn crate::rollout_policy::RolloutPolicy>> = if self.heuristic_leaf
        {
            Some(Box::new(crate::rollout_policy::HeuristicRolloutPolicy::new(
                tree_type_resolver,
            )))
        } else {
            None
        };
        let machine = MctsAgent::new(
            Box::new(RandomOpponentSampler::new()),
            rollout,
            0,
            self.rollout_turns,
            tree_type_resolver,
        );
        let k = self.rollout_samples.max(1);
        let mut sum = 0.0;
        for _ in 0..k {
            sum += machine.rollout_from_state(state, self.row_side, &mut rng);
        }
        (sum / f64::from(k)).clamp(0.0, 1.0)
    }

    fn max_plies(&self) -> usize {
        self.max_plies
    }
}

/// 固定对手策略下 row 玩家 best-response 的价值报告。
#[derive(Debug, Clone, PartialEq)]
pub struct PolicyBrReport {
    /// row 玩家最优响应期望收益（player 0 视角 ∈ [0,1]）。
    pub value: f64,
    /// 展开的非终局节点数。
    pub nodes: usize,
    /// 对手策略缺失/长度不符/全零 ⇒ 均匀回退的节点数（L1-019 显式降级）。
    pub fallback_nodes: usize,
}

struct PolicyBrCalc<'a, G: SimultaneousMoveGame, F> {
    game: &'a G,
    policy: &'a mut F,
    memo: HashMap<String, f64>,
    nodes: usize,
    fallback_nodes: usize,
}

impl<'a, G: SimultaneousMoveGame, F> PolicyBrCalc<'a, G, F>
where
    F: FnMut(&G::State, &[G::Action]) -> Option<Vec<f64>>,
{
    fn value(&mut self, state: &G::State, ply: usize) -> f64 {
        if let Some(v) = self.game.terminal_value(state) {
            return v.clamp(0.0, 1.0);
        }
        if ply >= self.game.max_plies() {
            return self.game.leaf_value(state).clamp(0.0, 1.0);
        }
        let key = node_key(self.game, state, ply);
        if let Some(v) = self.memo.get(&key) {
            return *v;
        }
        let a0 = self.game.actions(state, 0);
        let a1 = self.game.actions(state, 1);
        if a0.is_empty() || a1.is_empty() {
            let v = self.game.leaf_value(state).clamp(0.0, 1.0);
            self.memo.insert(key, v);
            return v;
        }
        let probs = match (self.policy)(state, &a1) {
            Some(p)
                if p.len() == a1.len()
                    && p.iter().all(|x| x.is_finite() && *x >= 0.0)
                    && p.iter().sum::<f64>() > 0.0 =>
            {
                let sum: f64 = p.iter().sum();
                p.into_iter().map(|x| x / sum).collect::<Vec<f64>>()
            }
            _ => {
                self.fallback_nodes += 1;
                uniform(a1.len())
            }
        };
        let mut best = f64::NEG_INFINITY;
        for x in &a0 {
            let mut ev = 0.0;
            for (j, y) in a1.iter().enumerate() {
                let next = self.game.step(state, x, y);
                ev += probs[j] * self.value(&next, ply + 1);
            }
            best = best.max(ev);
        }
        let best = best.clamp(0.0, 1.0);
        self.memo.insert(key, best);
        self.nodes += 1;
        best
    }
}

/// row 玩家对固定对手策略（col 玩家）的 best-response 价值。
///
/// `policy(state, actions1)` 返回与 `actions1` 等长的 col 动作概率分布；缺失/长度不符/
/// 全零 ⇒ 均匀回退并计入 `fallback_nodes`（不静默、不 panic）。
pub fn best_response_against_policy<G, F>(game: &G, policy: &mut F) -> PolicyBrReport
where
    G: SimultaneousMoveGame,
    F: FnMut(&G::State, &[G::Action]) -> Option<Vec<f64>>,
{
    let initial = game.initial_state();
    let mut calc = PolicyBrCalc {
        game,
        policy,
        memo: HashMap::new(),
        nodes: 0,
        fallback_nodes: 0,
    };
    let value = calc.value(&initial, 0).clamp(0.0, 1.0);
    PolicyBrReport {
        value,
        nodes: calc.nodes,
        fallback_nodes: calc.fallback_nodes,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use battle_core::models::battle_pet_spec::BattlePetSpec;
    use battle_core::models::battle_skill_spec::BattleSkillSpec;
    use battle_core::models::battle_state::BattleSide;
    use battle_core::models::pet_battle_state::PetBattleState;

    /// 非传递 RPS 单步矩阵（row 玩家收益，tie=0.5）。
    struct RpsGame;
    impl SimultaneousMoveGame for RpsGame {
        type State = Option<(usize, usize)>;
        type Action = usize;
        fn initial_state(&self) -> Self::State {
            None
        }
        fn state_key(&self, s: &Self::State) -> String {
            format!("{s:?}")
        }
        fn actions(&self, _s: &Self::State, _p: usize) -> Vec<Self::Action> {
            vec![0, 1, 2]
        }
        fn step(&self, _s: &Self::State, a0: &Self::Action, a1: &Self::Action) -> Self::State {
            Some((*a0, *a1))
        }
        fn terminal_value(&self, s: &Self::State) -> Option<f64> {
            let (a, b) = (*s)?;
            let m = [
                [0.5, 0.0, 1.0], // rock vs scissors
                [1.0, 0.5, 0.0], // paper
                [0.0, 1.0, 0.5], // scissors
            ];
            Some(m[a][b])
        }
        fn leaf_value(&self, _s: &Self::State) -> f64 {
            0.5
        }
        fn max_plies(&self) -> usize {
            1
        }
    }

    #[test]
    fn rps_matrix_regret_matching_reaches_near_uniform_equilibrium() {
        let m = vec![
            vec![0.5, 0.0, 1.0],
            vec![1.0, 0.5, 0.0],
            vec![0.0, 1.0, 0.5],
        ];
        let sol = solve_matrix_regret_plus(&m, 4000);
        assert!((sol.value - 0.5).abs() < 0.05, "RPS 值应≈0.5，实际 {}", sol.value);
        assert!(sol.exploitability < 0.05, "exploitability 应小，实际 {}", sol.exploitability);
        for p in &sol.row_strategy {
            assert!(*p > 0.2 && *p < 0.47, "RPS 均衡应近均匀: {:?}", sol.row_strategy);
        }
        let sum: f64 = sol.row_strategy.iter().sum();
        assert!((sum - 1.0).abs() < 1e-9);
    }

    #[test]
    fn rps_finite_horizon_solver_matches_equilibrium_and_br_gap_small() {
        let sol = solve_finite_horizon(&RpsGame, 3000);
        assert!((sol.value - 0.5).abs() < 0.06);
        let rep = exploitability(&RpsGame, &sol);
        assert!(
            rep.exploitability < 0.06,
            "equilibrium BR gap 应小: {rep:?}"
        );
        assert_eq!(sol.states_solved, 1);
    }

    /// 能量/冷却 + 非传递攻击/防御/状态/聚能 的抽象多回合博弈（测试夹具，非引擎物理）。
    #[derive(Clone, Debug)]
    struct DuelState {
        ply: usize,
        hp: [i32; 2],
        energy: [i32; 2],
        cd: [i32; 2],
    }

    struct EnergyDuelGame;
    impl EnergyDuelGame {
        fn cost(action: usize) -> i32 {
            match action {
                0 => 2, // Attack
                1 | 2 => 1, // Defend / Status
                _ => 0, // Gather
            }
        }
        fn damage(a0: usize, a1: usize) -> (i32, i32) {
            match (a0, a1) {
                (0, 0) => (1, 1),
                (0, 1) => (0, 1),
                (0, 2) => (2, 0),
                (0, 3) => (2, 0),
                (1, 0) => (1, 0),
                (1, 2) => (0, 2),
                (2, 0) => (0, 2),
                (2, 1) => (2, 0),
                (2, 3) => (1, 0),
                (3, 0) => (0, 2),
                (3, 2) => (0, 1),
                _ => (0, 0),
            }
        }
    }
    impl SimultaneousMoveGame for EnergyDuelGame {
        type State = DuelState;
        type Action = usize;
        fn initial_state(&self) -> Self::State {
            DuelState {
                ply: 0,
                hp: [6, 6],
                energy: [2, 2],
                cd: [0, 0],
            }
        }
        fn state_key(&self, s: &Self::State) -> String {
            format!("{}:{}:{}:{}:{}:{}:{}", s.ply, s.hp[0], s.hp[1], s.energy[0], s.energy[1], s.cd[0], s.cd[1])
        }
        fn actions(&self, s: &Self::State, player: usize) -> Vec<Self::Action> {
            let mut out = Vec::new();
            for a in 0..4usize {
                if a == 0 && s.cd[player] > 0 {
                    continue;
                }
                if a != 3 && s.energy[player] < Self::cost(a) {
                    continue;
                }
                out.push(a);
            }
            if out.is_empty() {
                out.push(3); // 聚能兜底
            }
            out
        }
        fn step(&self, s: &Self::State, a0: &Self::Action, a1: &Self::Action) -> Self::State {
            let mut n = s.clone();
            n.ply += 1;
            let (d0, d1) = Self::damage(*a0, *a1);
            n.hp[0] = (n.hp[0] - d1).max(0);
            n.hp[1] = (n.hp[1] - d0).max(0);
            for p in 0..2 {
                let a = if p == 0 { *a0 } else { *a1 };
                n.cd[p] = (n.cd[p] - 1).max(0);
                if a == 3 {
                    n.energy[p] = (n.energy[p] + 2).min(4);
                } else {
                    n.energy[p] = (n.energy[p] - Self::cost(a)).max(0);
                    if a == 0 {
                        n.cd[p] = 1;
                    }
                }
            }
            n
        }
        fn terminal_value(&self, s: &Self::State) -> Option<f64> {
            if s.hp[0] <= 0 && s.hp[1] <= 0 {
                return Some(0.5);
            }
            if s.hp[1] <= 0 {
                return Some(1.0);
            }
            if s.hp[0] <= 0 {
                return Some(0.0);
            }
            None
        }
        fn leaf_value(&self, s: &Self::State) -> f64 {
            let total = (s.hp[0] + s.hp[1]).max(1) as f64;
            (s.hp[0] as f64 / total).clamp(0.0, 1.0)
        }
        fn max_plies(&self) -> usize {
            3
        }
    }

    #[test]
    fn solver_budget_degrades_to_leaf_and_flags() {
        let game = EnergyDuelGame;
        let capped = solve_finite_horizon_with_budget(
            &game,
            600,
            SolverBudget {
                max_states: 1,
                ..SolverBudget::default()
            },
        );
        assert!(capped.budget_exceeded);
        assert!(capped.solution.value.is_finite());
        assert!((0.0..=1.0).contains(&capped.solution.value));
        assert_eq!(capped.states_expanded, 1);
        assert!(capped.budget_fallbacks > 0);

        let leaf_capped = solve_finite_horizon_with_budget(
            &game,
            600,
            SolverBudget {
                max_leaf_evaluations: 1,
                ..SolverBudget::default()
            },
        );
        assert!(leaf_capped.budget_exceeded);

        let unlimited = solve_finite_horizon_with_budget(&game, 600, SolverBudget::unlimited());
        assert!(!unlimited.budget_exceeded);
        assert_eq!(unlimited.budget_fallbacks, 0);
    }

    #[test]
    fn energy_cooldown_multiturn_solver_returns_valid_strategy_and_small_gap() {
        let game = EnergyDuelGame;
        let sol = solve_finite_horizon(&game, 600);
        assert!(sol.value >= 0.0 && sol.value <= 1.0);
        assert!(sol.states_solved > 1, "多回合应有多个状态被求解");
        for (k, ns) in &sol.strategies {
            assert!((ns.strategy0.iter().sum::<f64>() - 1.0).abs() < 1e-6, "row 策略未归一: {k}");
            assert!((ns.strategy1.iter().sum::<f64>() - 1.0).abs() < 1e-6, "col 策略未归一: {k}");
            assert!(ns.strategy0.iter().all(|p| *p >= 0.0));
            assert!(ns.strategy1.iter().all(|p| *p >= 0.0));
        }
        let rep = exploitability(&game, &sol);
        assert!(rep.exploitability.is_finite());
        assert!(rep.exploitability < 0.15, "抽象多回合 BR gap 应受控: {rep:?}");
        // 同参数双跑确定性
        let sol2 = solve_finite_horizon(&game, 600);
        assert_eq!(sol.value, sol2.value);
        assert_eq!(sol.states_solved, sol2.states_solved);
    }

    fn engine_test_state() -> BattleState {
        let skill = |name: &str, power: i32, category: &str| BattleSkillSpec {
            name: name.to_string(),
            power,
            r#type: "normal".to_string(),
            category: category.to_string(),
            energy_cost: 1,
            ..Default::default()
        };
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
                energy: 10,
                energy_cap: 10,
                ..Default::default()
            }
        };
        let side0 = BattleSide {
            pets: vec![
                pet(
                    "我方A",
                    90,
                    100,
                    vec![skill("撞击", 60, "physical"), skill("护盾", 0, "defense")],
                ),
                pet("后备B", 90, 100, vec![skill("撞击", 40, "physical")]),
            ],
            current_idx: 0,
            lives: 4,
            ..Default::default()
        };
        let side1 = BattleSide {
            pets: vec![pet(
                "敌方X",
                70,
                70,
                vec![skill("敌击", 50, "physical"), skill("敌盾", 0, "defense")],
            )],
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

    #[test]
    fn engine_duel_game_smoke_horizon_one_is_deterministic() {
        let game = EngineDuelGame::new(engine_test_state(), 1, 2);
        assert_eq!(game.row_side(), 0);
        assert_eq!(game.abstraction(), ActionAbstraction::Coarse);
        let sol = solve_finite_horizon(&game, 200);
        assert!(sol.value.is_finite() && (0.0..=1.0).contains(&sol.value));
        let rep = exploitability(&game, &sol);
        assert!(rep.exploitability.is_finite());
        assert!(!sol.strategies.is_empty(), "应至少求解根节点");
        let sol2 = solve_finite_horizon(&game, 200);
        assert_eq!(sol.value, sol2.value);
        assert_eq!(sol.strategies.len(), sol2.strategies.len());
    }

    #[test]
    fn category_balanced_keeps_triangle_before_switch_under_cap() {
        let state = engine_test_state();
        let game = EngineDuelGame::new(state.clone(), 1, 2)
            .with_abstraction(ActionAbstraction::CategoryBalanced { max_actions: 2 });
        let acts = game.actions(&state, 0);
        assert_eq!(acts.len(), 2);
        let classes: Vec<usize> = acts
            .iter()
            .map(|a| engine_action_class(&state, 0, a))
            .collect();
        assert!(classes.contains(&0), "应保留攻击类: {classes:?}");
        assert!(classes.contains(&1), "应保留防御类（应对三角）: {classes:?}");
    }

    #[test]
    fn value_net_leaf_uses_evaluator_and_falls_back_when_missing() {
        struct ConstNet(f64);
        impl crate::value_network::ValueNetClient for ConstNet {
            fn evaluate(&self, _features: &[f64]) -> f64 {
                self.0
            }
            fn evaluate_batch(&self, features_batch: &[Vec<f64>]) -> Vec<f64> {
                vec![self.0; features_batch.len()]
            }
        }
        let state = engine_test_state();
        let ev = crate::value_network::StateValueEvaluator::new(Box::new(ConstNet(0.73)), None);
        let g = EngineDuelGame::new(state.clone(), 1, 2)
            .with_leaf_mode(LeafEvalMode::ValueNet)
            .with_value_evaluator(ev);
        let v = SimultaneousMoveGame::leaf_value(&g, &state);
        assert!((v - 0.73).abs() < 1e-9, "应调用挂载价值网: {v}");

        let g_missing =
            EngineDuelGame::new(state.clone(), 1, 2).with_leaf_mode(LeafEvalMode::ValueNet);
        let v_missing = SimultaneousMoveGame::leaf_value(&g_missing, &state);
        let static_leaf = SimultaneousMoveGame::leaf_value(
            &EngineDuelGame::new(state.clone(), 1, 2)
                .with_leaf_mode(LeafEvalMode::StaticHeuristic),
            &state,
        );
        assert!((v_missing - static_leaf).abs() < 1e-9, "未挂评估器应显式回退静态叶");
    }

    #[test]
    fn static_heuristic_leaf_is_zero_sum_and_rollout_free() {
        let state = engine_test_state();
        let g0 = EngineDuelGame::new(state.clone(), 1, 20)
            .with_row_side(0)
            .with_leaf_mode(LeafEvalMode::StaticHeuristic);
        let g1 = EngineDuelGame::new(state.clone(), 1, 20)
            .with_row_side(1)
            .with_leaf_mode(LeafEvalMode::StaticHeuristic);
        let v0 = SimultaneousMoveGame::leaf_value(&g0, &state);
        let v1 = SimultaneousMoveGame::leaf_value(&g1, &state);
        assert!((0.0..=1.0).contains(&v0) && (0.0..=1.0).contains(&v1));
        assert!((v0 + v1 - 1.0).abs() < 1e-9, "静态叶应零和: {v0} + {v1}");
        assert_eq!(v0, SimultaneousMoveGame::leaf_value(&g0, &state));
    }

    #[test]
    fn best_response_against_policy_on_rps_matches_closed_form() {
        let game = RpsGame;
        // col 固定出剪刀（index 2）=> row 固定出石头（index 0）得 1.0
        let mut fixed = |_s: &Option<(usize, usize)>, actions: &[usize]| {
            Some(
                actions
                    .iter()
                    .map(|a| if *a == 2 { 1.0 } else { 0.0 })
                    .collect(),
            )
        };
        let r = best_response_against_policy(&game, &mut fixed);
        assert!((r.value - 1.0).abs() < 1e-9, "固定对手应可被 BR 到 1.0: {r:?}");
        assert_eq!(r.fallback_nodes, 0);
        assert!(r.nodes >= 1);

        // 均匀对手 => BR = 0.5
        let mut unif = |_s: &Option<(usize, usize)>, actions: &[usize]| {
            Some(vec![1.0 / actions.len() as f64; actions.len()])
        };
        let r = best_response_against_policy(&game, &mut unif);
        assert!((r.value - 0.5).abs() < 1e-9, "均匀对手 BR 应≈0.5: {r:?}");

        // 策略缺失/长度不符 => 均匀回退并计数
        let mut missing = |_s: &Option<(usize, usize)>, _a: &[usize]| None;
        let r = best_response_against_policy(&game, &mut missing);
        assert!((r.value - 0.5).abs() < 1e-9);
        assert_eq!(r.fallback_nodes, 1);

        let mut bad_len = |_s: &Option<(usize, usize)>, _a: &[usize]| Some(vec![1.0]);
        let r = best_response_against_policy(&game, &mut bad_len);
        assert!((r.value - 0.5).abs() < 1e-9);
        assert_eq!(r.fallback_nodes, 1);
    }

    #[test]
    fn engine_duel_game_row_side_and_fine_abstraction_are_consistent() {
        let state = engine_test_state();
        let default_game = EngineDuelGame::new(state.clone(), 1, 2);
        let mut winner_state = state.clone();
        winner_state.winner = Some(1);
        assert_eq!(default_game.terminal_value(&winner_state), Some(0.0));
        let row1_game = EngineDuelGame::new(state.clone(), 1, 2)
            .with_row_side(1)
            .with_abstraction(ActionAbstraction::Fine { max_actions: 4 });
        assert_eq!(row1_game.row_side(), 1);
        assert_eq!(
            row1_game.abstraction(),
            ActionAbstraction::Fine { max_actions: 4 }
        );
        assert_eq!(row1_game.terminal_value(&winner_state), Some(1.0));
        let row_actions = row1_game.actions(&state, 0);
        let col_actions = row1_game.actions(&state, 1);
        assert!(!row_actions.is_empty() && !col_actions.is_empty());
        assert!(row_actions.len() <= 4 && col_actions.len() <= 4, "细抽象每方 ≤4");
        let legal_side1 = LegalActionGenerator.generate_actions(&state, 1);
        assert!(row_actions.iter().all(|a| legal_side1.contains(a)));
        let sol = solve_finite_horizon(&row1_game, 120);
        assert!(sol.value.is_finite() && (0.0..=1.0).contains(&sol.value));
        let rep = exploitability(&row1_game, &sol);
        assert!(rep.exploitability.is_finite());
        // 同参数双跑确定
        let sol2 = solve_finite_horizon(&row1_game, 120);
        assert_eq!(sol.value, sol2.value);
    }
}
