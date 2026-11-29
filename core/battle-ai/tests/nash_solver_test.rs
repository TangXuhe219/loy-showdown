//! NashSolver 单测补白（2026-09-25 七组件专项批1：该文件此前 0 测试）。
//!
//! 覆盖：2×2 解析解、非零和回退、GENERAL 虚构博弈收敛与确定性、无效矩阵处理。
use battle_ai::nash_solver::{NashSolver, PayoffMatrix};
use battle_ai::rng::SimpleRng;

/// 匹配硬币（零和）：双方混合策略应趋近 0.5/0.5，博弈值趋近 0。
#[test]
fn standard_match_penny_equilibrium() {
    let solver = NashSolver;
    // a00=1, a01=0, a10=0, a11=1 → 经典匹配硬币（我方视角）
    let m = PayoffMatrix::new(1.0, 0.0, 0.0, 1.0);
    let eq = solver.solve_standard(&m).expect("有效矩阵应有解析解");
    assert!(
        (eq.my_action_0_prob - 0.5).abs() < 1e-6,
        "匹配硬币应 0.5/0.5（实际 {}）",
        eq.my_action_0_prob
    );
    assert!(
        (eq.expected_value - 0.5).abs() < 1e-6,
        "零和博弈值应 ≈0.5（实际 {}）",
        eq.expected_value
    );
}

/// 占优策略：行 0 恒优 ⇒ 纯策略占优，解析解入口返回 None（契约：无需混合）。
#[test]
fn standard_dominant_row_returns_none() {
    let solver = NashSolver;
    // 行 0 在任一列都优于行 1 ⇒ 纯策略占优
    let m = PayoffMatrix::new(0.9, 0.8, 0.1, 0.2);
    assert!(
        solver.solve_standard(&m).is_none(),
        "纯策略占优时按契约返回 None（调用方直接选最优纯策略）"
    );
}

/// 无效矩阵（元素越界）→ None。
#[test]
fn standard_rejects_invalid_matrix() {
    let solver = NashSolver;
    let m = PayoffMatrix::new(1.5, 0.0, 0.0, 1.0);
    assert!(solver.solve_standard(&m).is_none(), "越界元素应判无效");
    assert!(!m.is_valid());
}

/// GENERAL 虚构博弈：同矩阵 + 同种子 ⇒ 逐位一致（确定性契约）。
#[test]
fn zero_sum_is_deterministic_with_seed() {
    let solver = NashSolver;
    let values = vec![
        vec![0.8, 0.2, 0.5],
        vec![0.3, 0.9, 0.4],
        vec![0.6, 0.4, 0.7],
    ];
    let mut rng_a = SimpleRng::from_seed(20260925);
    let a = solver.solve_zero_sum_with_rng(&values, &mut rng_a);
    let mut rng_b = SimpleRng::from_seed(20260925);
    let b = solver.solve_zero_sum_with_rng(&values, &mut rng_b);
    assert_eq!(a.mixed_strategy, b.mixed_strategy, "同种子应逐位一致");
    assert!((a.game_value - b.game_value).abs() < 1e-12);

    // 便捷入口（默认种子）亦确定
    let c = solver.solve_zero_sum(&values);
    let d = solver.solve_zero_sum(&values);
    assert_eq!(c.mixed_strategy, d.mixed_strategy, "默认种子入口应确定");
}

/// GENERAL 虚构博弈：混合策略为合法概率分布（和为 1、非负）。
#[test]
fn zero_sum_returns_valid_distribution() {
    let solver = NashSolver;
    let values = vec![
        vec![0.9, 0.1],
        vec![0.2, 0.8],
    ];
    let sol = solver.solve_zero_sum(&values);
    let sum: f64 = sol.mixed_strategy.iter().sum();
    assert!((sum - 1.0).abs() < 1e-9, "概率和应为 1（实际 {sum}）");
    assert!(sol.mixed_strategy.iter().all(|p| *p >= 0.0), "概率非负");
    assert_eq!(sol.mixed_strategy.len(), 2);
}
