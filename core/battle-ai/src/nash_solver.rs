use battle_core::models::battle_action::BattleAction;

use crate::rng::SimpleRng;

/// 2×2 博弈的支付矩阵（我方行、对手列）。
///
/// 所有 value ∈ [0,1]，表示我方胜率。
#[derive(Debug, Clone, Copy)]
pub struct PayoffMatrix {
    /// 我方动作 0 vs 对手动作 0 时的我方胜率。
    pub a00: f64,
    /// 我方动作 0 vs 对手动作 1 时的我方胜率。
    pub a01: f64,
    /// 我方动作 1 vs 对手动作 0 时的我方胜率。
    pub a10: f64,
    /// 我方动作 1 vs 对手动作 1 时的我方胜率。
    pub a11: f64,
}

impl PayoffMatrix {
    pub const fn new(a00: f64, a01: f64, a10: f64, a11: f64) -> Self {
        Self { a00, a01, a10, a11 }
    }

    /// 校验所有元素在 [0,1] 范围内。
    pub fn is_valid(&self) -> bool {
        self.a00 >= 0.0
            && self.a00 <= 1.0
            && self.a01 >= 0.0
            && self.a01 <= 1.0
            && self.a10 >= 0.0
            && self.a10 <= 1.0
            && self.a11 >= 0.0
            && self.a11 <= 1.0
    }
}

/// 通用支付矩阵（m×n，零和博弈，我方行、对手列）。
#[derive(Debug, Clone)]
pub struct GeneralPayoffMatrix {
    /// m×n 支付矩阵，values[i][j] = 我方选动作 i、对手选动作 j 时的胜率。
    pub values: Vec<Vec<f64>>,
    /// 我方动作列表（行标签，长度 = m）。
    pub my_actions: Vec<BattleAction>,
    /// 对手动作列表（列标签，长度 = n）。
    pub opp_actions: Vec<BattleAction>,
}

impl GeneralPayoffMatrix {
    pub fn new(
        values: Vec<Vec<f64>>,
        my_actions: Vec<BattleAction>,
        opp_actions: Vec<BattleAction>,
    ) -> Self {
        Self {
            values,
            my_actions,
            opp_actions,
        }
    }

    /// 行数（我方动作数）。
    pub fn m(&self) -> usize {
        self.values.len()
    }

    /// 列数（对手动作数）。
    pub fn n(&self) -> usize {
        if self.values.is_empty() {
            0
        } else {
            self.values[0].len()
        }
    }

    /// 校验所有元素在 [0,1] 范围内。
    pub fn is_valid(&self) -> bool {
        if self.values.is_empty() {
            return false;
        }
        let cols = self.values[0].len();
        for row in &self.values {
            if row.len() != cols {
                return false;
            }
            for &v in row {
                if v < 0.0 || v > 1.0 {
                    return false;
                }
            }
        }
        true
    }
}

/// 混合策略纳什均衡解。
#[derive(Debug, Clone, Copy)]
pub struct NashEquilibrium {
    /// 我方动作 0 的最优频率。
    pub my_action_0_prob: f64,
    /// 我方动作 1 的最优频率（= 1 - my_action_0_prob）。
    pub my_action_1_prob: f64,
    /// 长期期望胜率。
    pub expected_value: f64,
}

impl NashEquilibrium {
    pub const fn new(my_action_0_prob: f64, my_action_1_prob: f64, expected_value: f64) -> Self {
        Self {
            my_action_0_prob,
            my_action_1_prob,
            expected_value,
        }
    }
}

/// 虚构博弈求解结果。
#[derive(Debug, Clone)]
pub struct ZeroSumSolution {
    /// 我方混合策略（长度 = m，Σ = 1.0）。
    pub mixed_strategy: Vec<f64>,
    /// 博弈值（我方期望胜率）。
    pub game_value: f64,
}

impl ZeroSumSolution {
    pub fn new(mixed_strategy: Vec<f64>, game_value: f64) -> Self {
        Self {
            mixed_strategy,
            game_value,
        }
    }
}

/// 通用零和博弈求解器。
///
/// 能力：
/// 1. 标准 2×2 博弈：解析求解混合策略纳什均衡（O(1)）。
/// 2. 递归 2×2 博弈：支付矩阵含递归引用时，自洽迭代解二次方程。
/// 3. 通用 m×n 零和博弈：虚构博弈迭代求解（O(N_iter × m × n)）。
pub struct NashSolver;

impl NashSolver {
    // ── 2×2 解析求解 ──

    /// 求解标准 2×2 博弈的混合策略纳什均衡。
    ///
    /// 返回 None 表示纯策略占优（无需混合，直接选最优纯策略即可）。
    /// 返回的 [NashEquilibrium.my_action_0_prob] 在 [0,1] 范围内。
    pub fn solve_standard(&self, matrix: &PayoffMatrix) -> Option<NashEquilibrium> {
        if !matrix.is_valid() {
            return None;
        }

        let a00 = matrix.a00;
        let a01 = matrix.a01;
        let a10 = matrix.a10;
        let a11 = matrix.a11;

        // 计算分母 D = a00 - a01 - a10 + a11
        let d = a00 - a01 - a10 + a11;

        // 纯策略占优检测
        // 如果某一行的两个值都大于另一行，则纯策略占优
        if a00 >= a10 && a01 >= a11 && (a00 > a10 || a01 > a11) {
            // 我方动作 0 占优
            return None;
        }
        if a10 >= a00 && a11 >= a01 && (a10 > a00 || a11 > a01) {
            // 我方动作 1 占优
            return None;
        }

        // 分母为零 → 无混合均衡情况（或退化），回退
        if d.abs() < 1e-12 {
            return None;
        }

        // 我方混合策略频率 p = (a11 - a10) / d
        let mut p = (a11 - a10) / d;
        // 对手混合策略频率 q = (a11 - a01) / d
        let mut q = (a11 - a01) / d;

        // 截断到 [0,1] 范围（浮点误差修正）
        p = p.clamp(0.0, 1.0);
        q = q.clamp(0.0, 1.0);

        // 计算期望胜率
        let ev = p * q * a00
            + p * (1.0 - q) * a01
            + (1.0 - p) * q * a10
            + (1.0 - p) * (1.0 - q) * a11;

        Some(NashEquilibrium::new(p, 1.0 - p, ev))
    }

    /// 求解递归 2×2 博弈。
    ///
    /// [fill_recursive] 回调：给定当前整体胜率 P，返回填充后的支付矩阵。
    /// 通过自洽迭代（≤10 轮）收敛到精确纳什均衡。
    pub fn solve_recursive(
        &self,
        fill_recursive: impl Fn(f64) -> PayoffMatrix,
    ) -> NashEquilibrium {
        // 初始猜测 P = 0.5
        let mut p = 0.5;
        const MAX_ITER: usize = 10;
        const TOLERANCE: f64 = 1e-8;

        for _ in 0..MAX_ITER {
            let matrix = fill_recursive(p);
            if let Some(eq) = self.solve_standard(&matrix) {
                let new_p = eq.expected_value;
                if (new_p - p).abs() < TOLERANCE {
                    return eq;
                }
                p = new_p;
            } else {
                // 纯策略占优，直接返回
                return NashEquilibrium::new(1.0, 0.0, 1.0);
            }
        }

        // 未收敛，返回最后一次结果
        let matrix = fill_recursive(p);
        self.solve_standard(&matrix)
            .unwrap_or(NashEquilibrium::new(1.0, 0.0, 1.0))
    }

    // ── 通用 m×n 零和博弈求解（虚构博弈） ──

    /// 用虚构博弈求解 m×n 零和博弈的纳什均衡。
    ///
    /// [payoff_matrix]：m×n 支付矩阵，payoff_matrix[i][j] = 我方选 i、对手选 j 时的胜率。
    /// [max_iterations]：最大迭代次数（默认 10⁵，对 4×4 耗时 <1ms）。
    ///
    /// 返回 [ZeroSumSolution]，包含我方混合策略和博弈值。
    ///
    /// 算法原理（fictitious play，保证零和博弈收敛）：
    /// 1. 双方各自维护累计策略计数
    /// 2. 每轮：我方对对手历史平均策略做最优响应，对手对我方历史平均策略做最优响应
    /// 3. 等值时随机打破平局（避免早期偏差锁定）
    /// 4. 返回我方平均策略作为近似纳什均衡
    /// 默认种子（虚构博弈并列响应平局的确定性打破；审计 P1：此前 from_entropy）。
    pub const DEFAULT_SEED: u32 = 0x4E41_5348; // "NASH"

    /// 零和博弈求解（确定性默认种子）。
    ///
    /// 便捷入口：同支付矩阵 ⇒ 同解（并列响应平局经 [Self::DEFAULT_SEED] 伪随机打破）。
    /// 需要与会话随机流对齐时用 [Self::solve_zero_sum_with_rng]。
    pub fn solve_zero_sum(
        &self,
        payoff_matrix: &[Vec<f64>],
    ) -> ZeroSumSolution {
        let mut rng = SimpleRng::from_seed(Self::DEFAULT_SEED);
        self.solve_zero_sum_with_rng(payoff_matrix, &mut rng)
    }

    /// 零和博弈求解（虚构博弈，注入随机流）。
    ///
    /// [rng]：并列最优响应之间的选择用；调用方传会话流 ⇒ 与整体决策可复现
    ///（对弈闸确定性契约）。
    pub fn solve_zero_sum_with_rng(
        &self,
        payoff_matrix: &[Vec<f64>],
        rng: &mut SimpleRng,
    ) -> ZeroSumSolution {
        let m = payoff_matrix.len();
        let n = payoff_matrix[0].len();
        let max_iterations = 100_000usize;

        // 累计策略计数
        let mut row_counts = vec![0.0f64; m];
        let mut col_counts = vec![0.0f64; n];

        // 预计算转置以便快速访问列
        let transposed: Vec<Vec<f64>> = (0..n)
            .map(|j| (0..m).map(|i| payoff_matrix[i][j]).collect())
            .collect();

        for t in 0..max_iterations {
            let denom = (t + 1) as f64;

            // ── 我方（行玩家，最大化）对对手历史平均策略的最优响应 ──
            let col_avg: Vec<f64> = col_counts.iter().map(|c| c / denom).collect();
            let row_values: Vec<f64> = (0..m)
                .map(|i| {
                    let mut val = 0.0;
                    for j in 0..n {
                        val += payoff_matrix[i][j] * col_avg[j];
                    }
                    val
                })
                .collect();
            let max_row_val = row_values
                .iter()
                .cloned()
                .fold(f64::NEG_INFINITY, f64::max);
            let best_rows: Vec<usize> = (0..m)
                .filter(|&i| (row_values[i] - max_row_val).abs() < 1e-12)
                .collect();
            let chosen_row = best_rows[rng.gen_index(best_rows.len())];
            row_counts[chosen_row] += 1.0;

            // ── 对手（列玩家，最小化）对我方历史平均策略的最优响应 ──
            let row_avg: Vec<f64> = row_counts.iter().map(|c| c / denom).collect();
            let col_values: Vec<f64> = (0..n)
                .map(|j| {
                    let mut val = 0.0;
                    for i in 0..m {
                        val += transposed[j][i] * row_avg[i];
                    }
                    val
                })
                .collect();
            let min_col_val = col_values
                .iter()
                .cloned()
                .fold(f64::INFINITY, f64::min);
            let best_cols: Vec<usize> = (0..n)
                .filter(|&j| (col_values[j] - min_col_val).abs() < 1e-12)
                .collect();
            let chosen_col = best_cols[rng.gen_index(best_cols.len())];
            col_counts[chosen_col] += 1.0;
        }

        // 我方平均策略 = 累计计数 / 总迭代数
        let total = max_iterations as f64;
        let mixed_strategy: Vec<f64> = row_counts.iter().map(|c| c / total).collect();

        // 计算博弈值 = 我方平均策略下的期望胜率
        let mut game_value = 0.0;
        for i in 0..m {
            for j in 0..n {
                game_value += mixed_strategy[i] * (col_counts[j] / total) * payoff_matrix[i][j];
            }
        }

        ZeroSumSolution::new(mixed_strategy, game_value)
    }
}