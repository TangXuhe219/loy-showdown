use battle_core::models::battle_action::BattleAction;

use crate::rng::SimpleRng;
use crate::action_value_distribution::ActionValueDistribution;
use crate::mixed_strategy_sampler::MixedStrategySampler;
use crate::nash_solver::{GeneralPayoffMatrix, NashSolver, PayoffMatrix};

/// 博弈层（具体类，薄编排层）。
///
/// 决策流水线：
///   确定性短路 → Nash 求解（若提供支付矩阵）→ softmax 回退
///
/// Nash 求解策略（按优先级）：
///   1. 2×2 支付矩阵 → [NashSolver::solve_standard] 解析解（O(1)）
///   2. 3×3 ~ 5×5 通用支付矩阵 → [NashSolver::solve_zero_sum] 虚构博弈
///   3. >5×5 或未提供矩阵 → softmax 回退
pub struct GameTheoryLayer {
    nash_solver: NashSolver,
    sampler: MixedStrategySampler,
    temperature: f64,
}

impl GameTheoryLayer {
    pub fn new(temperature: f64) -> Self {
        Self {
            nash_solver: NashSolver,
            sampler: MixedStrategySampler,
            temperature,
        }
    }

    /// 决策入口：确定性短路 → Nash 求解 → softmax 回退。
    ///
    /// [matrix_2x2]：2×2 支付矩阵（快速路径，由操作层构建）。
    /// [general_matrix]：m×n 通用支付矩阵（3×3 ~ 5×5，由操作层构建）。
    /// [my_actions]：对应矩阵行序的我方动作列表。
    ///
    /// 优先级：matrix_2x2 > general_matrix > softmax 回退。
    pub fn sample(
        &self,
        dist: &ActionValueDistribution,
        matrix_2x2: Option<&PayoffMatrix>,
        general_matrix: Option<&GeneralPayoffMatrix>,
        my_actions: Option<&[BattleAction]>,
        rng: &mut SimpleRng,
    ) -> BattleAction {
        // 1) 确定性短路（击杀 / 紧急换人）
        if let Some(shortcut) = self.deterministic_shortcut(dist) {
            return shortcut;
        }

        // 2) 2×2 快速路径（解析解）
        if let (Some(matrix), Some(actions)) = (matrix_2x2, my_actions) {
            if actions.len() == 2 {
                if let Some(eq) = self.nash_solver.solve_standard(matrix) {
                    let r: f64 = rng.next_f64();
                    return if r < eq.my_action_0_prob {
                        actions[0].clone()
                    } else {
                        actions[1].clone()
                    };
                }
                // eq == None → 纯策略占优，回退 softmax
            }
        }

        // 3) 通用 m×n 路径（虚构博弈，3×3 ~ 5×5）
        if let (Some(matrix), Some(actions)) = (general_matrix, my_actions) {
            if matrix.is_valid() && matrix.m() <= 5 && matrix.n() <= 5 {
                // 注入会话随机流（审计 P1 确定性：求解不再取熵源）
                let solution = self.nash_solver.solve_zero_sum_with_rng(&matrix.values, rng);
                let r: f64 = rng.next_f64();
                let mut cumulative = 0.0;
                for (i, &prob) in solution.mixed_strategy.iter().enumerate() {
                    cumulative += prob;
                    if r < cumulative {
                        return actions[i].clone();
                    }
                }
                return actions.last().cloned().expect("actions 不应为空");
            }
        }

        // 4) 大状态空间回退：softmax 近似
        self.sampler.sample(dist, rng, self.temperature)
    }

    /// 基于 ActionValueDistribution 元数据的确定性短路。
    /// 优先级：kill_actions > emergency_switch_actions > None。
    fn deterministic_shortcut(&self, dist: &ActionValueDistribution) -> Option<BattleAction> {
        if !dist.kill_actions.is_empty() {
            return dist.kill_actions.iter().next().cloned();
        }
        if !dist.emergency_switch_actions.is_empty() {
            return dist.emergency_switch_actions.iter().next().cloned();
        }
        None
    }
}