// 支付矩阵构建与纳什混合（ADR-087 · 军师纳什混合接入）。
//
// 本模块补齐博弈层的缺失环节——「矩阵操作层」：NashSolver / GameTheoryLayer /
// ActionPruner / MixedStrategySampler 四件套此前全仓零消费方，且无人构建
// 支付矩阵（半接线）。本模块负责：
//
//   1. `PayoffMatrixBuilder`：双方合法动作 → ActionPruner 裁剪（≤4×4）→
//      逐格推进引擎（preAction + 双方**指定**动作的 execute_turn，镜像
//      MctsAgent::run_turn 时序但对手动作不采样）→ 格子估值 → R4 行侧占优剔除；
//   2. `CellValuation` 双评估器（**接口即实验位**，L1-016）：
//      - `Rollout{K}`：每格 K 次 rollout 取均值——无偏 / 高方差（贴引擎真相）；
//      - `ValueNet`：每格单次 StateValueEvaluator 推理——快 / 带模型偏差；
//      每次价值网重训后重跑 `self-play nash-eval` 与对弈闸，默认值跟着数据走；
//   3. `NashMixAgent`：self-play 对弈闸消费方——每回合建矩阵 → 虚构博弈求解 →
//      按均衡混合**采样执行**（军师消费方走频率表，见 battle_advisor，两条
//      消费路径不同：玩家要掷骰子、军师给建议）。
//
// 近似债登记（DBT-ML-005）：矩阵为**单回合同时行动博弈**近似（忽略跨回合
// 策略结构）；R5 启发式截断的动作集近似；ValueNet 格子模型偏差（二值 MAE
// 0.3363）/ Rollout 格子 K 均值方差。
//
// 纯逻辑，可脱离平台单测（L2-004）。

use std::cell::{Cell, RefCell};

use battle_core::engine::battle_engine::BattleEngine;
use battle_core::models::battle_action::BattleAction;
use battle_core::models::battle_state::BattleState;
use battle_core::state_encoder::StateEncoder;

use crate::action_pruner::ActionPruner;
use crate::mcts_agent::{tree_type_resolver, MctsAgent};
use crate::nash_solver::NashSolver;
use crate::opponent_sampler::RandomOpponentSampler;
use crate::rng::SimpleRng;
use crate::value_network::StateValueEvaluator;

/// 格子估值方式（双线实验位，ADR-087 §一.2）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CellValuation {
    /// 每格 K 次随机 rollout 取均值（无偏 / 高方差；截断回退与 MCTS 同款：
    /// 机体挂了评估器则价值自举，否则 HP 差异启发式）。
    Rollout { rollouts_per_cell: u32 },
    /// 每格单次价值网推理（快 / 偏差型误差；终局直接 1/0 精确值）。
    /// 要求机体（[MctsAgent]）已挂 [StateValueEvaluator]，否则该格回退 0.5。
    ValueNet,
}

/// 支付矩阵构建结果。
pub struct PayoffMatrixResult {
    /// 行标签：裁剪 + R4 占优剔除后的我方动作（保序）。
    pub my_actions: Vec<BattleAction>,
    /// 列标签：裁剪后的敌方动作。
    pub opp_actions: Vec<BattleAction>,
    /// `values[i][j]` = 我方动作 i、敌方动作 j 时的我方胜率 [0,1]。
    pub values: Vec<Vec<f64>>,
    /// 建矩阵耗时（毫秒，延迟度量用）。
    pub build_ms: u128,
}

/// 支付矩阵构建器（「矩阵操作层」，ADR-087）。
pub struct PayoffMatrixBuilder {
    /// 动作裁剪器（双方各 ≤ pruner.max_actions）。
    pub pruner: ActionPruner,
    /// 格子估值方式。
    pub valuation: CellValuation,
}

impl PayoffMatrixBuilder {
    /// 默认裁剪参数（与 [ActionPruner] 文档口径一致：4×4 覆盖 90%+ 场景）。
    pub const DEFAULT_MAX_ACTIONS: usize = 4;
    /// 默认聚能裁剪能量阈值。
    pub const DEFAULT_GATHER_THRESHOLD: f64 = 8.0;

    pub fn new(pruner: ActionPruner, valuation: CellValuation) -> Self {
        Self { pruner, valuation }
    }

    /// 默认裁剪参数 + 指定估值方式（军师覆盖层 / NashMixAgent 统一入口，
    /// 避免两处调用点各自硬编码裁剪参数分叉）。
    pub fn with_valuation(valuation: CellValuation) -> Self {
        Self::new(
            ActionPruner::new(Self::DEFAULT_MAX_ACTIONS, Self::DEFAULT_GATHER_THRESHOLD),
            valuation,
        )
    }

    /// 构建支付矩阵（R1~R5 裁剪 + 逐格估值 + R4 行侧占优剔除）。
    ///
    /// [machine]：rollout 机体（复用 MctsAgent 的 rollout_from_state /
    /// generate_legal_actions；ValueNet 格子估值也经其挂载的评估器）。
    /// [forced_rows]：必须保留在行集内的动作（如军师 MCTS 最优动作——防 R5
    /// 启发式截断把搜索证据最优行裁掉，导致均衡表与 best_action 脱钩）。
    ///
    /// 返回 None = 任一方裁剪后无动作（矩阵不可构建）。
    pub fn build(
        &self,
        state: &BattleState,
        my_side: usize,
        opp_side: usize,
        machine: &MctsAgent,
        forced_rows: &[BattleAction],
        rng: &mut SimpleRng,
    ) -> Option<PayoffMatrixResult> {
        let raw = self.build_raw(state, my_side, opp_side, machine, forced_rows, rng)?;

        // R4：行侧严格占优剔除（剔除后矩阵更小，虚构博弈收敛更快）。
        // 剔除依赖格子值——不同估值方式的 R4 结果可能不同，需要**跨臂格子
        // 可比**的场合（保真度探针）用 [Self::build_raw]。
        let kept = ActionPruner::prune_dominated(&raw.values, &raw.my_actions);
        let kept_idx: Vec<usize> = kept.iter().map(|(i, _)| *i).collect();
        let my_actions = kept.into_iter().map(|(_, a)| a).collect();
        let values = kept_idx.iter().map(|&i| raw.values[i].clone()).collect();

        Some(PayoffMatrixResult {
            my_actions,
            opp_actions: raw.opp_actions,
            values,
            build_ms: raw.build_ms,
        })
    }

    /// [Self::build] 的探针形态：跳过 R4（裁剪 R1/R2/R3/R5 只依赖状态、不依赖
    /// 格子值 ⇒ 同状态下各臂动作集恒同，格子逐一可比；ADR-087 保真度探针用）。
    pub fn build_raw(
        &self,
        state: &BattleState,
        my_side: usize,
        opp_side: usize,
        machine: &MctsAgent,
        forced_rows: &[BattleAction],
        rng: &mut SimpleRng,
    ) -> Option<PayoffMatrixResult> {
        let my_legal = machine.generate_legal_actions(state, my_side);
        let opp_legal = machine.generate_legal_actions(state, opp_side);
        if my_legal.is_empty() || opp_legal.is_empty() {
            return None;
        }

        let (mut my_pruned, opp_pruned) =
            self.pruner
                .prune(state, my_side, opp_side, &my_legal, &opp_legal);

        // 强制行保障：forced_rows 中被裁掉且确属合法动作的，补回行集。
        for fr in forced_rows {
            if !my_pruned.contains(fr) && my_legal.contains(fr) {
                my_pruned.push(fr.clone());
            }
        }
        if my_pruned.is_empty() || opp_pruned.is_empty() {
            return None;
        }

        // 必须走 web-time（Cargo.toml 既有红线：wasm32 映射 performance.now，
        // std::time::Instant 在 wasm 直接 panic「time not implemented」——本行
        // 曾误用 std 致 wasm 侧 session_advice 整链崩溃，2026-10-15 修复）。
        let start = web_time::Instant::now();
        let mut values = Vec::with_capacity(my_pruned.len());
        for my_action in &my_pruned {
            let mut row = Vec::with_capacity(opp_pruned.len());
            for opp_action in &opp_pruned {
                row.push(self.evaluate_cell(
                    state, my_side, my_action, opp_action, machine, rng,
                ));
            }
            values.push(row);
        }

        Some(PayoffMatrixResult {
            my_actions: my_pruned,
            opp_actions: opp_pruned,
            values,
            build_ms: start.elapsed().as_millis(),
        })
    }

    /// 评估单格：推进一回合（双方指定动作）后估值。
    fn evaluate_cell(
        &self,
        state: &BattleState,
        my_side: usize,
        my_action: &BattleAction,
        opp_action: &BattleAction,
        machine: &MctsAgent,
        rng: &mut SimpleRng,
    ) -> f64 {
        let next = apply_action_pair(state, my_side, my_action, opp_action);
        match self.valuation {
            CellValuation::Rollout { rollouts_per_cell } => {
                mc_rollout_mean(&next, my_side, machine, rng, rollouts_per_cell)
            }
            CellValuation::ValueNet => {
                if let Some(winner) = next.winner {
                    return if winner == my_side { 1.0 } else { 0.0 };
                }
                machine
                    .value_evaluator()
                    .map(|ve| ve.evaluate_state(&next, my_side).clamp(0.0, 1.0))
                    .unwrap_or(0.5)
            }
        }
    }

    /// 格子估值训练标签采样（ADR-175 P2-B）：对 R1~R5 裁剪后动作集的每个
    /// (my_action, opp_action) 返回「post-action 局面特征 + MC 回报标签」。
    ///
    /// 标签语义与 `evaluate_cell` 的 Rollout 分支**逐位同源**（同一
    /// `apply_action_pair` + 同一 `mc_rollout_mean`），特征 = `StateEncoder::encode`
    /// （v8 全知 3008，类型占位 provider，与 t6 teacher 批次线口径一致）。
    /// 不做 R4 占优剔除（同 `build_raw`：裁剪只依赖状态，训练要全格覆盖）。
    /// RNG 由调用方派生（逐状态确定性，与线程数无关）。
    pub fn harvest_cell_labels(
        &self,
        state: &BattleState,
        my_side: usize,
        opp_side: usize,
        machine: &MctsAgent,
        rng: &mut SimpleRng,
        rollouts_per_cell: u32,
        reveals: &[[[bool; 4]; 9]; 2],
    ) -> Vec<HarvestCell> {
        let my_legal = machine.generate_legal_actions(state, my_side);
        let opp_legal = machine.generate_legal_actions(state, opp_side);
        let (my_pruned, opp_pruned) = self
            .pruner
            .prune(state, my_side, opp_side, &my_legal, &opp_legal);
        // 施放时在场宠槽（execute_turn 前口径；曝光语义同 TurnRecorder::mark_revealed）。
        let my_slot = state.sides[my_side].current_idx;
        let opp_slot = state.sides[opp_side].current_idx;
        let mut out = Vec::with_capacity(my_pruned.len() * opp_pruned.len());
        for my_action in &my_pruned {
            for opp_action in &opp_pruned {
                let next = apply_action_pair(state, my_side, my_action, opp_action);
                let value = mc_rollout_mean(&next, my_side, machine, rng, rollouts_per_cell);
                // post-action 状态的信息集 = 基线曝光 + 本动作对刚施放的技能（施放即公开）。
                let mut reveal_next = *reveals;
                if let BattleAction::UseSkill { skill_index, .. } = my_action {
                    if my_slot < 9 && *skill_index < 4 {
                        reveal_next[my_side][my_slot][*skill_index] = true;
                    }
                }
                if let BattleAction::UseSkill { skill_index, .. } = opp_action {
                    if opp_slot < 9 && *skill_index < 4 {
                        reveal_next[opp_side][opp_slot][*skill_index] = true;
                    }
                }
                out.push(HarvestCell {
                    features: StateEncoder.encode(&next, my_side),
                    features_observed: StateEncoder.encode_observed(&next, my_side, &reveal_next, None),
                    value,
                });
            }
        }
        out
    }
}

/// `PayoffMatrixBuilder::harvest_cell_labels` 的标签行（ADR-175 P2-B）。
pub struct HarvestCell {
    /// post-action 局面的 v8 全知特征（3008，类型占位口径）。
    pub features: Vec<f64>,
    /// post-action 局面的**观测口径**特征（3008）：基线曝光 + 本动作对施放技能，
    /// `StateEncoder::encode_observed` 唯一配方（ADR-179：observed cell-net 训练用）。
    pub features_observed: Vec<f64>,
    /// MC 回报标签 = `mc_rollout_mean`（clamp [0,1]）。
    pub value: f64,
}

/// MC 回报均值：从 `next` 起 k 次 rollout 的均值（clamp [0,1]）。
/// `evaluate_cell` Rollout 分支与 harvest 标签共用（L2-011 估值语义单源）。
fn mc_rollout_mean(
    next: &BattleState,
    my_side: usize,
    machine: &MctsAgent,
    rng: &mut SimpleRng,
    k: u32,
) -> f64 {
    let k = k.max(1);
    let mut sum = 0.0;
    for _ in 0..k {
        sum += machine.rollout_from_state(next, my_side, rng);
    }
    (sum / k as f64).clamp(0.0, 1.0)
}

/// 推进一回合：preAction + 双方**指定**动作的 execute_turn。
///
/// 镜像 [MctsAgent::run_turn] 时序（先 execute_pre_action，返回 true 表示
/// 传动 / 复活扫描消耗本回合，动作不执行——同 run_turn 语义），唯一差别是
/// 对手动作不采样、由调用方指定（矩阵列）。
pub(crate) fn apply_action_pair(
    state: &BattleState,
    my_side: usize,
    my_action: &BattleAction,
    opp_action: &BattleAction,
) -> BattleState {
    let mut next = state.clone();
    let engine = BattleEngine::new(None, None, tree_type_resolver);
    if engine.execute_pre_action(&mut next) {
        return next;
    }
    // ADR-244 D4①：pre-turn 暂停解析（与 MCTS 同口径）
    if crate::forced_switch::resolve_pre_action_pause(
        &engine,
        &mut next,
        crate::forced_switch::pick_highest_hp,
    ) && next.winner.is_some()
    {
        return next;
    }
    let (a0, a1) = if my_side == 0 {
        (my_action.clone(), opp_action.clone())
    } else {
        (opp_action.clone(), my_action.clone())
    };
    // ADR-244 D4①：与 MCTS 同一补位解析口径（阵亡点不再终止/不再污染状态）
    crate::forced_switch::step_turn_resolving(
        &engine,
        &mut next,
        a0,
        a1,
        crate::forced_switch::pick_highest_hp,
    );
    next
}

/// 求解均衡：返回（我方混合策略（与 result.my_actions 等长，Σ=1），博弈值 =
/// 我方均衡期望胜率）。确定性（同矩阵 + 同 rng 态 ⇒ 同解）。
pub fn solve_equilibrium(
    result: &PayoffMatrixResult,
    rng: &mut SimpleRng,
) -> (Vec<f64>, f64) {
    let sol = NashSolver.solve_zero_sum_with_rng(&result.values, rng);
    (sol.mixed_strategy, sol.game_value)
}

/// 纳什混合玩家（self-play 对弈闸消费方，ADR-087 §一.4）。
///
/// 决策链：前置启发式（击杀优先 / 紧急换人，与 MCTS 基线**同款对齐**——闸
/// 可比性：短路差异不混入对比）→ 建矩阵 → 虚构博弈求解 → 按均衡混合采样执行。
/// 确定性：挂种子后 RNG 由 seed ^ 回合号 ^ 调用序 派生（镜像 MctsAgent::derive_rng）。
pub struct NashMixAgent {
    builder: PayoffMatrixBuilder,
    machine: MctsAgent,
    seed: Option<u64>,
    call_counter: Cell<u64>,
    last_game_value: Cell<f64>,
    /// 对手原型层（规划_对手原型层 §2）：`Some` ⇒ 决策改走「安全底 + 有界偏移」，
    /// 替代均衡混合采样；`None` = ADR-087 纳什语义**逐字节不变**（默认零破坏）。
    offset: Option<crate::offset_policy::OffsetPolicy>,
    /// 前置启发式短路（击杀优先 / 紧急换人）——默认 `true`（ADR-087 闸可比性）；
    /// 原型层置 `false`：实测短路会让速杀局（5.75 回合）几乎每次都抢先返回，
    /// 有界偏移无从上场（该批的**显式偏离项**，同 ADR-122 P3-1 对军师搜索的处理）。
    frontier_heuristics: bool,
    /// P-c 真读源原料（旧口径）：**已观测到的对手动作**计数（键 = [`action_key`] 动作面索引；
    /// 有界 64 键，超上限停计）。保留给只调用 `observe_opponent_action` 的旧路径/单测。
    observed_opponent: Vec<((u8, usize), u32)>,
    /// RM-AI-020 强 exploiter 读源：按**动作身份**计数的对手观测
    /// （`EnemyModel::action_identity`：`skill:{技能名}` / `switch` / `other`；有界 128 键）。
    /// 修复旧 `action_key` 只用技能面索引导致跨物种/形态同号位技能混键的问题；有状态观测时
    /// `ObservedFrequencies` 优先消费本表，空表时回退旧表（旧行为/单测逐值不变）。
    observed_identity: Vec<(String, u32)>,
    /// RM-AI-020 Batch 0 状态条件读源：`(state_bucket, action_identity) → 次数`（有界 512 键）。
    /// `ReadingSource::ObservedStateFrequencies` 优先消费当前 bucket（样本不足回退全局身份表）。
    observed_state_identity: Vec<((String, String), u32)>,
    /// RM-AI-020 Batch 1：置信度门控有界剥削（`Some` ⇒ 决策走
    /// `offset_policy::bounded_exploit_solution`；`None` = 旧路径逐值不变）。
    bounded_exploit: Option<crate::offset_policy::BoundedExploitConfig>,
    /// 最近一次 bounded 决策诊断（λ/置信度/样本/exploitability）。
    last_bounded_exploit: Cell<crate::offset_policy::BoundedExploitTrace>,
    /// RM-AI-020 Batch 1 定因：bounded 决策累计统计（λ 是否真打开/门控拦截分布）。
    bounded_stats: RefCell<crate::offset_policy::BoundedExploitStats>,
}

/// 公开状态 bucket（仅公开信息：对手在场物种/形态、双方能量/HP 分箱、回合分箱）。
fn observed_state_bucket(state: &BattleState, side_idx: usize, opp_side: usize) -> String {
    let ebin = |e: i32| -> usize {
        if e <= 1 {
            0
        } else if e <= 3 {
            1
        } else if e <= 5 {
            2
        } else if e <= 7 {
            3
        } else {
            4
        }
    };
    let hbin = |h: i32| -> usize {
        if h <= 100 {
            0
        } else if h <= 250 {
            1
        } else if h <= 400 {
            2
        } else {
            3
        }
    };
    let opp_pet = state
        .sides
        .get(opp_side)
        .and_then(|s| s.pets.get(s.current_idx));
    let my_pet = state
        .sides
        .get(side_idx)
        .and_then(|s| s.pets.get(s.current_idx));
    let opp_species = opp_pet
        .map(|p| {
            format!(
                "{}:{}",
                p.spec.name,
                p.spec.form_uid.clone().unwrap_or_default()
            )
        })
        .unwrap_or_default();
    let opp_e = opp_pet.map(|p| ebin(p.energy)).unwrap_or(0);
    let opp_h = opp_pet.map(|p| hbin(p.current_hp)).unwrap_or(0);
    let my_e = my_pet.map(|p| ebin(p.energy)).unwrap_or(0);
    let my_h = my_pet.map(|p| hbin(p.current_hp)).unwrap_or(0);
    let turn_bin = if state.turn <= 5 {
        0
    } else if state.turn <= 15 {
        1
    } else {
        2
    };
    format!("{opp_species}|{}|{}|{}|{}|{}", opp_e, opp_h, my_e, my_h, turn_bin)
}

/// 动作规范化键（观测与矩阵列**共用**——键不一致则读源定位落空）。
/// `UseSkill` → `(0, skill_index)`；`SwitchPet` → `(1, pet_index)`；其余 → `(2, 0)`。
pub fn action_key(action: &BattleAction) -> (u8, usize) {
    match action {
        BattleAction::UseSkill { skill_index, .. } => (0, *skill_index),
        BattleAction::SwitchPet { pet_index, .. } => (1, *pet_index),
        _ => (2, 0),
    }
}

impl NashMixAgent {
    /// [value] = Some 时两种估值都受益（Rollout 截断自举 + ValueNet 格子直评）。
    pub fn new(
        valuation: CellValuation,
        max_rollout_turns: u32,
        value: Option<StateValueEvaluator>,
        seed: Option<u64>,
    ) -> Self {
        // time_limit_ms = 0：矩阵格子按固定次数 rollout，无墙钟搜索预算
        //（区别于 MCTS 搜索；MctsAgent 的时限字段在本用法下不参与）。
        let machine = MctsAgent::new(
            Box::new(RandomOpponentSampler),
            None,
            0,
            max_rollout_turns,
            tree_type_resolver,
        );
        let machine = match value {
            Some(v) => machine.with_value_evaluator(v),
            None => machine,
        };
        Self {
            builder: PayoffMatrixBuilder::with_valuation(valuation),
            machine,
            seed,
            call_counter: Cell::new(0),
            last_game_value: Cell::new(0.5),
            offset: None,
            frontier_heuristics: true,
            observed_opponent: Vec::new(),
            observed_identity: Vec::new(),
            observed_state_identity: Vec::new(),
            bounded_exploit: None,
            last_bounded_exploit: Cell::new(crate::offset_policy::BoundedExploitTrace::default()),
            bounded_stats: RefCell::new(crate::offset_policy::BoundedExploitStats::default()),
        }
    }

    /// P-c 真读源：观测对手本回合动作（键 = [`action_key`]；去重上限 64 键，超出停计不静默扩表）。
    pub fn observe_opponent_action(&mut self, action: &BattleAction) {
        let key = action_key(action);
        if let Some(entry) = self.observed_opponent.iter_mut().find(|(k, _)| *k == key) {
            entry.1 = entry.1.saturating_add(1);
            return;
        }
        if self.observed_opponent.len() < 64 {
            self.observed_opponent.push((key, 1));
        }
    }

    /// RM-AI-020 强 exploiter：带状态观测对手本回合动作，按动作身份
    /// （`EnemyModel::action_identity`：`skill:{技能名}`/`switch`/`other`）计数，
    /// 跨物种/形态不再因技能面索引相同而混键；去重上限 128 键，超限停计。
    pub fn observe_opponent_action_with_state(
        &mut self,
        state: &BattleState,
        opp_side: usize,
        action: &BattleAction,
    ) {
        let key = crate::enemy_model::EnemyModel::action_identity(state, opp_side, action);
        if let Some(entry) = self.observed_identity.iter_mut().find(|(k, _)| *k == key) {
            entry.1 = entry.1.saturating_add(1);
        } else if self.observed_identity.len() < 128 {
            self.observed_identity.push((key.clone(), 1));
        }
        let my_side = 1usize.saturating_sub(opp_side.min(1));
        let bucket = observed_state_bucket(state, my_side, opp_side);
        let skey = (bucket, key);
        if let Some(entry) = self.observed_state_identity.iter_mut().find(|(k, _)| *k == skey) {
            entry.1 = entry.1.saturating_add(1);
        } else if self.observed_state_identity.len() < 512 {
            self.observed_state_identity.push((skey, 1));
        }
    }

    /// 观测身份计数快照（诊断/单测用；不暴露可变引用）。
    pub fn observed_identity_counts(&self) -> &[(String, u32)] {
        &self.observed_identity
    }

    /// 状态条件观测计数快照（诊断/单测用）。
    pub fn observed_state_identity_counts(&self) -> &[((String, String), u32)] {
        &self.observed_state_identity
    }

    /// 挂/清偏移策略（对手原型层；`None` 恢复纳什语义）。
    pub fn set_offset(&mut self, policy: Option<crate::offset_policy::OffsetPolicy>) {
        self.offset = policy;
    }

    /// 挂/清置信度门控有界剥削（RM-AI-020 Batch 1；`None` 恢复旧路径）。
    pub fn set_bounded_exploit(
        &mut self,
        config: Option<crate::offset_policy::BoundedExploitConfig>,
    ) {
        self.bounded_exploit = config;
    }

    /// 最近一次 bounded 决策诊断（未启用/未决策时 Default）。
    pub fn last_bounded_exploit(&self) -> crate::offset_policy::BoundedExploitTrace {
        self.last_bounded_exploit.get()
    }

    /// bounded 累计诊断（λ 是否真打开/门控拦截分布）。
    pub fn bounded_exploit_stats(&self) -> crate::offset_policy::BoundedExploitStats {
        *self.bounded_stats.borrow()
    }

    /// bounded 读源计数：优先当前公开状态 bucket（样本足），否则全局动作身份计数；
    /// 两者皆空时回退旧 `action_key` 观测表（与旧偏移读源口径兼容）。
    fn bounded_column_counts(
        &self,
        state: &BattleState,
        side_idx: usize,
        opp_side: usize,
        opp_actions: &[BattleAction],
        cfg: crate::offset_policy::BoundedExploitConfig,
    ) -> Vec<(usize, u32)> {
        let n = opp_actions.len();
        if n == 0 {
            return Vec::new();
        }
        let bucket = observed_state_bucket(state, side_idx, opp_side);
        let mut global = vec![0u32; n];
        let mut state_counts = vec![0u32; n];
        for (col, a) in opp_actions.iter().enumerate() {
            let key = crate::enemy_model::EnemyModel::action_identity(state, opp_side, a);
            for (k, cnt) in &self.observed_identity {
                if *k == key {
                    global[col] = global[col].saturating_add(*cnt);
                }
            }
            if cfg.state_conditional {
                for ((b, k), cnt) in &self.observed_state_identity {
                    if *b == bucket && *k == key {
                        state_counts[col] = state_counts[col].saturating_add(*cnt);
                    }
                }
            }
        }
        let state_total: u32 = state_counts.iter().fold(0u32, |a, b| a.saturating_add(*b));
        let global_total: u32 = global.iter().fold(0u32, |a, b| a.saturating_add(*b));
        let chosen = if cfg.state_conditional && state_total >= cfg.min_samples.max(1) {
            state_counts
        } else if global_total > 0 {
            global
        } else {
            // 兼容只调用旧 `observe_opponent_action` 的路径
            let mut legacy = vec![0u32; n];
            for (col, a) in opp_actions.iter().enumerate() {
                let key = action_key(a);
                if let Some((_, cnt)) = self.observed_opponent.iter().find(|(k, _)| *k == key) {
                    legacy[col] = legacy[col].saturating_add(*cnt);
                }
            }
            legacy
        };
        chosen
            .into_iter()
            .enumerate()
            .filter(|(_, c)| *c > 0)
            .map(|(i, c)| (i, c))
            .collect()
    }

    /// 前置启发式短路开关（见字段文档；`false` 让有界偏移真正上场）。
    pub fn set_frontier_heuristics(&mut self, enabled: bool) {
        self.frontier_heuristics = enabled;
    }

    pub fn set_seed(&mut self, seed: Option<u64>) {
        self.seed = seed;
    }

    /// 最近一次决策的博弈值（己方均衡期望胜率，evaluate 语义透出）。
    pub fn last_game_value(&self) -> f64 {
        self.last_game_value.get()
    }

    fn derive_rng(&self, state: &BattleState, side_idx: usize) -> SimpleRng {
        match self.seed {
            None => SimpleRng::from_entropy(),
            Some(seed) => {
                let call_no = self.call_counter.get() + 1;
                self.call_counter.set(call_no);
                let mix = seed
                    ^ ((state.turn as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15))
                    ^ (call_no.wrapping_mul(0xBF58_476D_1CE4_E5B9))
                    ^ ((side_idx as u64) << 1);
                let mixed = mix ^ (mix >> 32);
                SimpleRng::from_seed(mixed as u32)
            }
        }
    }

    /// 决策入口（self-play 逐回合调用）。矩阵不可构建时回退首个合法动作。
    pub fn search(&mut self, state: &BattleState, side_idx: usize) -> Option<BattleAction> {
        let opp_side = if side_idx == 0 { 1 } else { 0 };
        let root_actions = self.machine.generate_legal_actions(state, side_idx);
        if root_actions.is_empty() {
            return None;
        }
        if root_actions.len() == 1 {
            return Some(root_actions[0].clone());
        }
        // 前置启发式（与 MctsAgent::search 同款，闸可比性）。原型层由
        // `set_frontier_heuristics(false)` 关闭——否则速杀局短路抢先返回，偏移不上场。
        if self.frontier_heuristics {
            if let Some(quick_kill) = self
                .machine
                .find_quick_kill_action(state, side_idx, &root_actions)
            {
                return Some(quick_kill);
            }
            if let Some(emergency) = self
                .machine
                .find_emergency_switch_action(state, side_idx, &root_actions)
            {
                return Some(emergency);
            }
        }

        let mut rng = self.derive_rng(state, side_idx);
        let matrix = self
            .builder
            .build(state, side_idx, opp_side, &self.machine, &[], &mut rng)?;
        // RM-AI-020 Batch 1：置信度门控有界剥削（后验倾向 + Nash 安全底 + exploitability 预算）。
        if let Some(cfg) = self.bounded_exploit {
            {
                let mut stats = self.bounded_stats.borrow_mut();
                stats.calls = stats.calls.saturating_add(1);
            }
            let counts =
                self.bounded_column_counts(state, side_idx, opp_side, &matrix.opp_actions, cfg);
            let prior = crate::offset_policy::uniform_dist(matrix.opp_actions.len());
            if let Some(sol) = crate::offset_policy::bounded_exploit_solution(
                &matrix.values,
                &counts,
                &prior,
                &cfg,
            ) {
                self.bounded_stats.borrow_mut().record(&cfg, &sol);
                self.last_bounded_exploit
                    .set(crate::offset_policy::BoundedExploitTrace {
                        lambda: sol.lambda,
                        confidence: sol.confidence,
                        n_obs: sol.n_obs,
                        exploitability: sol.exploitability,
                        base_exploitability: sol.base_exploitability,
                        br_row: sol.br_row,
                    });
                self.last_game_value.set(sol.game_value);
                let r = rng.next_f64();
                let mut cumulative = 0.0;
                for (i, &prob) in sol.strategy.iter().enumerate() {
                    cumulative += prob;
                    if r < cumulative {
                        return Some(matrix.my_actions[i].clone());
                    }
                }
                return matrix.my_actions.last().cloned();
            } else {
                let mut stats = self.bounded_stats.borrow_mut();
                stats.solution_none = stats.solution_none.saturating_add(1);
            }
        }
        // 对手原型层（规划_对手原型层 §2）：安全底 + 有界偏移（λ = budget×confidence×trigger）。
        // 读模型 = 朴素「对手按直觉压我均匀收益」软最优响应（τ=0.1；真画像/局内观测接入属 P-c）。
        // 偏移 = **确定性 argmax**（对弈闸可复现）；last_game_value 留痕为合成值最优行值
        //（与均衡博弈值**不同口径**——原型层语义，仅供诊断）。
        if let Some(policy) = self.offset {
            // P-c：读源可切换（朴素二阶读 / oracle 习惯读——后者仅闸内实验，见 ReadingSource）。
            let dist = match policy.reading {
                crate::offset_policy::ReadingSource::NaiveSoftGreedy => {
                    crate::offset_policy::greedy_softmax_dist(&matrix.values, 0.1)
                }
                crate::offset_policy::ReadingSource::OracleHabitual { mass } => {
                    let n = matrix.values.first().map(|r| r.len()).unwrap_or(0);
                    // 习惯列定位 = 第一个技能类动作（与 `HabitualAgent` 偏置口径一致；找不到 ⇒ 均匀）
                    match matrix
                        .opp_actions
                        .iter()
                        .position(|a| matches!(a, BattleAction::UseSkill { .. }))
                    {
                        Some(col) if col < n => crate::offset_policy::point_mass_dist(n, col, mass),
                        _ => crate::offset_policy::uniform_dist(n),
                    }
                }
                crate::offset_policy::ReadingSource::ObservedFrequencies { prior_mix } => {
                    let n = matrix.values.first().map(|r| r.len()).unwrap_or(0);
                    // RM-AI-020：精确身份观测表非空时按 `action_identity` 命中（跨物种/形态
                    // 技能名键）；否则回退旧 `action_key` 动作面索引口径（旧单测/旧调用逐值不变）。
                    let matched: Vec<(usize, u32)> = if !self.observed_identity.is_empty() {
                        matrix
                            .opp_actions
                            .iter()
                            .enumerate()
                            .filter_map(|(col, a)| {
                                let key = crate::enemy_model::EnemyModel::action_identity(
                                    state, opp_side, a,
                                );
                                self.observed_identity
                                    .iter()
                                    .find(|(k, _)| *k == key)
                                    .map(|(_, cnt)| (col, *cnt))
                            })
                            .collect()
                    } else {
                        matrix
                            .opp_actions
                            .iter()
                            .enumerate()
                            .filter_map(|(col, a)| {
                                let key = action_key(a);
                                self.observed_opponent
                                    .iter()
                                    .find(|(k, _)| *k == key)
                                    .map(|(_, cnt)| (col, *cnt))
                            })
                            .collect()
                    };
                    crate::offset_policy::observed_column_dist(n, &matched, prior_mix)
                }
                crate::offset_policy::ReadingSource::ObservedStateFrequencies {
                    prior_mix,
                    min_samples,
                } => {
                    let n = matrix.values.first().map(|r| r.len()).unwrap_or(0);
                    let bucket = observed_state_bucket(state, side_idx, opp_side);
                    let matched_state: Vec<(usize, u32)> = matrix
                        .opp_actions
                        .iter()
                        .enumerate()
                        .filter_map(|(col, a)| {
                            let key = crate::enemy_model::EnemyModel::action_identity(
                                state, opp_side, a,
                            );
                            self.observed_state_identity
                                .iter()
                                .find(|((b, k), _)| *b == bucket && *k == key)
                                .map(|(_, cnt)| (col, *cnt))
                        })
                        .collect();
                    let state_total: u32 = matched_state.iter().map(|(_, c)| *c).sum();
                    let matched: Vec<(usize, u32)> = if state_total >= min_samples.max(1) {
                        matched_state
                    } else if !self.observed_identity.is_empty() {
                        // 当前 bucket 样本不足 → 回退全局身份频率（L1-019 显式降级）
                        matrix
                            .opp_actions
                            .iter()
                            .enumerate()
                            .filter_map(|(col, a)| {
                                let key = crate::enemy_model::EnemyModel::action_identity(
                                    state, opp_side, a,
                                );
                                self.observed_identity
                                    .iter()
                                    .find(|(k, _)| *k == key)
                                    .map(|(_, cnt)| (col, *cnt))
                            })
                            .collect()
                    } else {
                        matrix
                            .opp_actions
                            .iter()
                            .enumerate()
                            .filter_map(|(col, a)| {
                                let key = action_key(a);
                                self.observed_opponent
                                    .iter()
                                    .find(|(k, _)| *k == key)
                                    .map(|(_, cnt)| (col, *cnt))
                            })
                            .collect()
                    };
                    crate::offset_policy::observed_column_dist(n, &matched, prior_mix)
                }
            };
            let blend = crate::offset_policy::blend_rows(&matrix.values, &dist, &policy);
            self.last_game_value.set(
                blend
                    .blended
                    .iter()
                    .cloned()
                    .fold(f64::NEG_INFINITY, f64::max),
            );
            if let Some(row) = crate::offset_policy::select_row(&blend) {
                return Some(matrix.my_actions[row].clone());
            }
        }
        let (mixed, game_value) = solve_equilibrium(&matrix, &mut rng);
        self.last_game_value.set(game_value);

        // 均衡采样：累积分布抽签（浮点 Σ<1 的余量归最后动作兜底）。
        let r = rng.next_f64();
        let mut cumulative = 0.0;
        for (i, &prob) in mixed.iter().enumerate() {
            cumulative += prob;
            if r < cumulative {
                return Some(matrix.my_actions[i].clone());
            }
        }
        matrix.my_actions.last().cloned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use battle_core::models::battle_pet_spec::BattlePetSpec;
    use battle_core::models::battle_skill_spec::BattleSkillSpec;
    use battle_core::models::battle_state::{BattleSide, BattleState};
    use battle_core::models::pet_battle_state::PetBattleState;

    fn pet(name: &str, hp: i32, max_hp: i32, skills: Vec<BattleSkillSpec>) -> PetBattleState {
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
    }

    fn skill(name: &str, power: i32) -> BattleSkillSpec {
        BattleSkillSpec {
            name: name.to_string(),
            power,
            r#type: "normal".to_string(),
            category: "physical".to_string(),
            energy_cost: 5,
            ..Default::default()
        }
    }

    /// 2×2 局面：双方各两技能（强/弱），我方带健康后备。
    fn state_2x2() -> BattleState {
        let side0 = BattleSide {
            pets: vec![
                pet(
                    "我方A",
                    90,
                    100,
                    vec![skill("强技", 60), skill("弱技", 20)],
                ),
                pet("后备B", 90, 100, vec![skill("撞击", 40)]),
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
                vec![skill("敌强技", 50), skill("敌弱技", 15)],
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

    fn machine() -> MctsAgent {
        MctsAgent::new(
            Box::new(RandomOpponentSampler),
            None,
            0,
            20,
            tree_type_resolver,
        )
    }

    #[test]
    fn build_matrix_rollout_shapes_and_range() {
        let builder = PayoffMatrixBuilder::new(
            ActionPruner::new(4, 8.0),
            CellValuation::Rollout { rollouts_per_cell: 4 },
        );
        let state = state_2x2();
        let mut rng = SimpleRng::from_seed(42);
        let m = builder
            .build(&state, 0, 1, &machine(), &[], &mut rng)
            .expect("2×2 局面应能建矩阵");
        assert!(!m.my_actions.is_empty() && !m.opp_actions.is_empty());
        assert_eq!(m.values.len(), m.my_actions.len());
        for row in &m.values {
            assert_eq!(row.len(), m.opp_actions.len());
            for &v in row {
                assert!((0.0..=1.0).contains(&v), "格子值越界: {v}");
            }
        }
    }

    #[test]
    fn build_matrix_deterministic_under_seed() {
        // Rollout 格子有随机性，但同种子 + 同局面 ⇒ 同矩阵（确定性契约）。
        let builder = PayoffMatrixBuilder::new(
            ActionPruner::new(4, 8.0),
            CellValuation::Rollout { rollouts_per_cell: 3 },
        );
        let state = state_2x2();
        let m1 = builder
            .build(&state, 0, 1, &machine(), &[], &mut SimpleRng::from_seed(7))
            .unwrap();
        let m2 = builder
            .build(&state, 0, 1, &machine(), &[], &mut SimpleRng::from_seed(7))
            .unwrap();
        assert_eq!(m1.values, m2.values);
        assert_eq!(m1.my_actions.len(), m2.my_actions.len());
    }

    #[test]
    fn forced_row_survives_pruning() {
        // 强制行 = 后备换人（R5 评分低，正常会被裁），必须出现在行集内。
        let builder = PayoffMatrixBuilder::new(
            ActionPruner::new(2, 8.0), // max_actions=2 强制触发 R5 截断
            CellValuation::Rollout { rollouts_per_cell: 2 },
        );
        let state = state_2x2();
        let mac = machine();
        let forced = mac
            .generate_legal_actions(&state, 0)
            .into_iter()
            .find(|a| matches!(a, BattleAction::SwitchPet { .. }))
            .expect("2 宠阵容应有换人动作");
        let mut rng = SimpleRng::from_seed(1);
        let m = builder
            .build(&state, 0, 1, &mac, &[forced.clone()], &mut rng)
            .unwrap();
        assert!(m.my_actions.contains(&forced), "强制行被裁掉了");
    }

    #[test]
    fn equilibrium_mix_sums_to_one_and_value_in_range() {
        let builder = PayoffMatrixBuilder::new(
            ActionPruner::new(4, 8.0),
            CellValuation::Rollout { rollouts_per_cell: 2 },
        );
        let state = state_2x2();
        let mut rng = SimpleRng::from_seed(9);
        let m = builder
            .build(&state, 0, 1, &machine(), &[], &mut rng)
            .unwrap();
        let (mixed, value) = solve_equilibrium(&m, &mut rng);
        assert_eq!(mixed.len(), m.my_actions.len());
        let sum: f64 = mixed.iter().sum();
        assert!((sum - 1.0).abs() < 1e-6, "混合策略 Σ={sum} ≠ 1");
        assert!((0.0..=1.0).contains(&value), "博弈值越界: {value}");
    }

    #[test]
    fn nash_agent_search_returns_legal_and_deterministic() {
        let state = state_2x2();
        // 确定性 = 同种子同起点的两个 agent 首次决策一致（agent 内调用序计数器
        // 逐次推进 RNG，镜像 MctsAgent 语义：重放同一调用序列 ⇒ 同决策序列）。
        let mut agent_a = NashMixAgent::new(
            CellValuation::Rollout { rollouts_per_cell: 2 },
            20,
            None,
            Some(123),
        );
        let mut agent_b = NashMixAgent::new(
            CellValuation::Rollout { rollouts_per_cell: 2 },
            20,
            None,
            Some(123),
        );
        let a = agent_a.search(&state, 0);
        let b = agent_b.search(&state, 0);
        assert_eq!(a, b, "同种子同起点应确定性决策");
        let action = a.expect("应产出动作");
        let legal = machine().generate_legal_actions(&state, 0);
        assert!(legal.contains(&action), "决策必须属于合法动作集");
    }

    #[test]
    fn bounded_exploit_agent_is_legal_deterministic_and_gated_without_obs() {
        let state = state_2x2();
        let mut a = NashMixAgent::new(
            CellValuation::Rollout { rollouts_per_cell: 1 },
            4,
            None,
            Some(17),
        );
        let mut b = NashMixAgent::new(
            CellValuation::Rollout { rollouts_per_cell: 1 },
            4,
            None,
            Some(17),
        );
        a.set_bounded_exploit(Some(crate::offset_policy::BoundedExploitConfig::default()));
        b.set_bounded_exploit(Some(crate::offset_policy::BoundedExploitConfig::default()));
        a.set_frontier_heuristics(false);
        b.set_frontier_heuristics(false);
        let act_a = a.search(&state, 0).expect("action");
        let act_b = b.search(&state, 0).expect("action");
        assert_eq!(act_a, act_b, "同种子同起点确定性");
        let legal = machine().generate_legal_actions(&state, 0);
        assert!(legal.contains(&act_a), "有界剥削决策必须合法");
        let tr = a.last_bounded_exploit();
        assert_eq!(tr.n_obs, 0, "无观测时 n_obs=0");
        assert_eq!(tr.confidence, 0.0);
        assert_eq!(tr.lambda, 0.0, "无观测走门控关闭（λ=0）");
        assert!(tr.exploitability <= 1.0 + 1e-9);
        let st = a.bounded_exploit_stats();
        assert_eq!(st.calls, 1);
        assert_eq!(st.decisions, 1);
        assert_eq!(st.lambda_positive, 0);
        assert_eq!(st.gate_min_samples, 1);
    }

    #[test]
    fn value_net_cell_falls_back_without_evaluator() {
        // 无评估器时 ValueNet 格子回退 0.5（不 panic、矩阵仍可建）。
        let builder = PayoffMatrixBuilder::new(
            ActionPruner::new(4, 8.0),
            CellValuation::ValueNet,
        );
        let state = state_2x2();
        let mut rng = SimpleRng::from_seed(3);
        let m = builder
            .build(&state, 0, 1, &machine(), &[], &mut rng)
            .expect("无评估器也应建出矩阵（格子 0.5）");
        for row in &m.values {
            for &v in row {
                assert!((0.0..=1.0).contains(&v));
            }
        }
    }

    #[test]
    fn observed_identity_key_distinguishes_skill_names_across_pets() {
        let state = state_2x2();
        let mut agent = NashMixAgent::new(
            CellValuation::Rollout { rollouts_per_cell: 1 },
            4,
            None,
            Some(1),
        );
        let skill0 = BattleAction::UseSkill {
            skill_index: 0,
            use_resonance: false,
            skill_choice: None,
        };
        // 敌方当前宠技能面[0] = 敌强技
        agent.observe_opponent_action_with_state(&state, 1, &skill0);
        // 同一技能面索引、另一只宠（技能名不同）不应混到同一个身份键
        let mut other = state.clone();
        other.sides[1].pets[0].spec.skills[0] = skill("敌弱技", 15);
        agent.observe_opponent_action_with_state(&other, 1, &skill0);
        agent.observe_opponent_action_with_state(&other, 1, &skill0);
        let counts = agent.observed_identity_counts();
        assert_eq!(
            counts.iter().find(|(k, _)| k == "skill:敌强技").map(|(_, c)| *c),
            Some(1)
        );
        assert_eq!(
            counts.iter().find(|(k, _)| k == "skill:敌弱技").map(|(_, c)| *c),
            Some(2)
        );
        // 旧接口仍可用（动作面索引键，向后兼容路径）
        let mut legacy = NashMixAgent::new(
            CellValuation::Rollout { rollouts_per_cell: 1 },
            4,
            None,
            Some(1),
        );
        legacy.observe_opponent_action(&skill0);
        assert!(legacy.observed_identity_counts().is_empty());
    }

    #[test]
    fn observed_state_frequencies_bucket_and_fallback() {
        let state = state_2x2();
        let skill0 = BattleAction::UseSkill {
            skill_index: 0,
            use_resonance: false,
            skill_choice: None,
        };
        let mut agent = NashMixAgent::new(
            CellValuation::Rollout { rollouts_per_cell: 1 },
            4,
            None,
            Some(1),
        );
        agent.set_offset(Some(
            crate::offset_policy::OffsetPolicy::aggressive(1.0).with_reading(
                crate::offset_policy::ReadingSource::ObservedStateFrequencies {
                    prior_mix: 0.0,
                    min_samples: 2,
                },
            ),
        ));
        agent.observe_opponent_action_with_state(&state, 1, &skill0);
        let mut low_e = state.clone();
        low_e.sides[1].pets[0].energy = 0;
        agent.observe_opponent_action_with_state(&low_e, 1, &skill0);
        let sc = agent.observed_state_identity_counts();
        assert_eq!(sc.len(), 2, "不同公开状态 bucket 应分开计数: {sc:?}");
        assert_eq!(sc.iter().map(|(_, c)| *c).sum::<u32>(), 2);
        // 同 bucket 再观测一次达到 min_samples；search 应正常产出合法动作（非 panic）。
        agent.observe_opponent_action_with_state(&state, 1, &skill0);
        let action = agent.search(&state, 0).expect("应产出动作");
        let legal = machine().generate_legal_actions(&state, 0);
        assert!(legal.contains(&action));
    }
}
