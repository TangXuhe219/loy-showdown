//! R 闸骨架：可插拔统计量 + 双变量标准化 + 标定入口（规划稿 v1.5 §2.4 / ADR-138 AD-3）。
//!
//! 实际实现效果：
//! - [StatKind]：统计量可插拔（(a) plug-in + 奥卡姆补偿 / (b) 贝叶斯边际**除版**——
//!   `−2·log(Σw⁰L / Σw⁰)`，`÷Σw⁰` 是奥卡姆与 N 无关性的必要条件，F-1）；S-3 判别
//!   后由调用方钉死，本 skeleton 两种都可用；
//! - [marginal_stat]：**对数域计算**（logsumexp——L_i 可达 e^{−50}，先指数化必下溢，f-7）；
//! - [RGateParams]：`R = (stat − μT − c·n) / sqrt(σ²T + κn)`；**方差 ≤0 或非有限 ⇒ None**
//!   （调用方走 gate=0 保守档——D-3；禁止 fallback 1）；
//! - [calibrate_from_samples]：均值/方差双变量最小二乘拟合；非负约束不满足 ⇒ None
//!   （回落保守档，第四轮 σ²=−0.21 教训）。

use serde::{Deserialize, Serialize};

use super::bucket::BUCKET_COUNT;

/// 统计量种类（S-3 可插拔；P1 同构夹具判别后钉死）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StatKind {
    /// (a) plug-in best：2Σk·KL(ô‖π̂_best) + 2·ln N_eff
    PlugInBest,
    /// (b) 贝叶斯边际（除版，推荐）：−2·log(Σw⁰L / Σw⁰)
    Marginal,
}

/// 数值稳定的 log-sum-exp（空输入 → −∞）。
pub fn logsumexp(xs: &[f64]) -> f64 {
    if xs.is_empty() {
        return f64::NEG_INFINITY;
    }
    let m = xs.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    if !m.is_finite() {
        return m;
    }
    m + xs.iter().map(|x| (x - m).exp()).sum::<f64>().ln()
}

/// 贝叶斯边际统计量（除版）：`−2·log( Σ_{alive} w⁰·L / Σ_{alive} w⁰ )`——对数域。
///
/// `cum_log_l` = 各假设**全历史累积**多项对数似然（含系数，绝对刻度）。
/// 全剪（无存活假设或 w⁰ 全零）→ `+∞`（调用方走"未能归类 + gate=0 + 触发 expand"）。
pub fn marginal_stat(w0: &[f64], cum_log_l: &[f64], alive: &[bool]) -> f64 {
    debug_assert_eq!(w0.len(), cum_log_l.len());
    let mut num = Vec::with_capacity(w0.len());
    let mut den = Vec::with_capacity(w0.len());
    for i in 0..w0.len() {
        if alive.get(i).copied().unwrap_or(false) && w0[i] > 0.0 {
            num.push(w0[i].ln() + cum_log_l[i]);
            den.push(w0[i].ln());
        }
    }
    if num.is_empty() {
        return f64::INFINITY;
    }
    -2.0 * (logsumexp(&num) - logsumexp(&den))
}

/// plug-in best 统计量：`2·Σ k·KL(ô‖π̂_best) + 2·ln N_eff`（对照候选，S-3）。
pub fn plug_in_stat(
    batches: &[([u32; BUCKET_COUNT], [f64; BUCKET_COUNT])],
    n_eff: usize,
) -> f64 {
    let mut g2 = 0.0;
    for (counts, pi) in batches {
        let k: u32 = counts.iter().sum();
        if k == 0 {
            continue;
        }
        for (n, p) in counts.iter().zip(pi.iter()) {
            if *n > 0 {
                let o = *n as f64 / k as f64;
                g2 += 2.0 * (*n as f64) * (o / p.max(1e-12)).ln();
            }
        }
    }
    g2 + 2.0 * (n_eff.max(1) as f64).ln()
}

/// 双变量 R 闸参数（μ/c 均值项、σ²/κ 方差项；分档键 = 尖锐度×N_effective×批次结构族
/// ×混合 k 比例×假设集组成，五维由调用方索引）。
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct RGateParams {
    pub mu: f64,
    pub c: f64,
    pub sigma2: f64,
    pub kappa: f64,
}

impl RGateParams {
    /// `R = (stat − μT − c·n) / sqrt(σ²T + κn)`；方差 ≤0 或非有限 → `None`
    /// （**调用方必须走 gate=0 保守档**——D-3，禁 fallback 1）。
    pub fn r(&self, stat: f64, t: f64, n_batch: f64) -> Option<f64> {
        let var = self.sigma2 * t + self.kappa * n_batch;
        if !(var > 0.0) || !var.is_finite() || !stat.is_finite() {
            return None;
        }
        Some((stat - self.mu * t - self.c * n_batch) / var.sqrt())
    }
}

/// 标定：由样本 `(T, n_batch, stat)` 拟合双变量均值/方差模型（方差项 **NNLS**）。
///
/// - 均值：`stat ≈ μT + c·n`（普通 LS；μ/c 无符号约束——共同偏移被 μ 吸收）；
/// - 方差：`resid² ≈ σ²T + κn`，**非负约束最小二乘（NNLS）**：先解无约束，
///   若含负系数则枚举可行边界解（σ²=0 / κ=0 / 双零）取残差最小者；
/// - 若最优解为双零（预测方差 ≡ 0）或矩阵奇异 ⇒ **None**（拒绝该档，调用方回落
///   保守档——第四轮复算 σ²=−0.21 → NaN 硬故障的验收项，D-3）。
pub fn calibrate_from_samples(samples: &[(f64, f64, f64)]) -> Option<RGateParams> {
    if samples.len() < 3 {
        return None;
    }
    let (mut stt, mut stn, mut snn, mut sst, mut ssn) = (0.0, 0.0, 0.0, 0.0, 0.0);
    for &(t, n, s) in samples {
        stt += t * t;
        stn += t * n;
        snn += n * n;
        sst += s * t;
        ssn += s * n;
    }
    let det = stt * snn - stn * stn;
    if det.abs() < 1e-12 {
        return None;
    }
    let mu = (sst * snn - ssn * stn) / det;
    let c = (ssn * stt - sst * stn) / det;

    let rows: Vec<(f64, f64, f64)> = samples
        .iter()
        .map(|&(t, n, s)| (t, n, (s - mu * t - c * n).powi(2)))
        .collect();
    let (sigma2, kappa) = nnls_two_vars(&rows)?;
    Some(RGateParams { mu, c, sigma2, kappa })
}

/// 二维非负最小二乘：min Σ(y − a·x1 − b·x2)²，s.t. a,b ≥ 0。
///
/// 枚举 KKT 可行面（内点 / a=0 / b=0），取残差最小；双零解视为不可用（返回 None）。
fn nnls_two_vars(rows: &[(f64, f64, f64)]) -> Option<(f64, f64)> {
    let (mut x11, mut x12, mut x22, mut y1, mut y2, mut yy) = (0.0, 0.0, 0.0, 0.0, 0.0, 0.0);
    for &(x1, x2, y) in rows {
        x11 += x1 * x1;
        x12 += x1 * x2;
        x22 += x2 * x2;
        y1 += y * x1;
        y2 += y * x2;
        yy += y * y;
    }
    let sse = |a: f64, b: f64| yy - 2.0 * (a * y1 + b * y2) + a * a * x11 + 2.0 * a * b * x12 + b * b * x22;

    let mut best: Option<(f64, f64, f64)> = None; // (sse, a, b)
    let mut consider = |a: f64, b: f64| {
        if a >= 0.0 && b >= 0.0 && a.is_finite() && b.is_finite() {
            let e = sse(a, b);
            if best.map(|(be, _, _)| e < be).unwrap_or(true) {
                best = Some((e, a, b));
            }
        }
    };
    // 内点解
    let det = x11 * x22 - x12 * x12;
    if det.abs() > 1e-12 {
        consider((y1 * x22 - y2 * x12) / det, (y2 * x11 - y1 * x12) / det);
    }
    // 边界解 a=0 / b=0
    if x22 > 1e-12 {
        consider(0.0, y2 / x22);
    }
    if x11 > 1e-12 {
        consider(y1 / x11, 0.0);
    }
    match best {
        Some((_, a, b)) if a > 0.0 || b > 0.0 => Some((a, b)),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn logsumexp_is_numerically_stable() {
        assert!((logsumexp(&[1000.0, 1000.0]) - (1000.0 + 2.0f64.ln())).abs() < 1e-9);
        assert!(logsumexp(&[-1000.0, -1001.0]).is_finite());
        assert_eq!(logsumexp(&[]), f64::NEG_INFINITY);
        assert!((logsumexp(&[0.0]).exp() - 1.0).abs() < 1e-12);
    }

    #[test]
    fn marginal_stat_orders_fit_quality() {
        let w0 = [0.5, 0.5];
        let alive = [true, true];
        // logL=0（L=1）→ 0（完美边际一致；共同偏移会被 μ 档吸收，故 -10 时不为 0）
        assert!(marginal_stat(&w0, &[0.0, 0.0], &alive).abs() < 1e-9);
        // 拟合更差（似然更低）→ stat 更大（绝对值：共同偏移= −2·log 加权均值）
        let good = marginal_stat(&w0, &[-10.0, -10.0], &alive);
        let bad = marginal_stat(&w0, &[-30.0, -30.0], &alive);
        assert!((good - 20.0).abs() < 1e-9 && (bad - 60.0).abs() < 1e-9);
        assert!(bad > good);
        // 全剪 → +∞（gate=0 路径）
        assert!(marginal_stat(&w0, &[-10.0, -10.0], &[false, false]).is_infinite());
        // 对数域：极大负值不产生 NaN
        let v = marginal_stat(&w0, &[-1e4, -1e4], &alive);
        assert!(v.is_finite() && v > 0.0);
    }

    #[test]
    fn plug_in_stat_rewards_fit() {
        let mut counts = [0u32; BUCKET_COUNT];
        counts[0] = 3;
        let mut perfect = [0.0; BUCKET_COUNT];
        perfect[0] = 1.0;
        let mut off = [0.0; BUCKET_COUNT];
        off[1] = 0.9;
        off[0] = 0.1;
        let s_perfect = plug_in_stat(&[(counts, perfect)], 1);
        let s_off = plug_in_stat(&[(counts, off)], 1);
        assert!(s_perfect < s_off, "完美拟合的 G² 必须更小");
        assert!((s_perfect - 0.0).abs() < 1e-9);
    }

    #[test]
    fn r_rejects_nonpositive_variance() {
        let p = RGateParams { mu: 1.0, c: 2.0, sigma2: 0.0, kappa: 0.0 };
        assert!(p.r(10.0, 30.0, 10.0).is_none(), "方差=0 → None（调用方 gate=0）");
        let p2 = RGateParams { mu: 1.0, c: 2.0, sigma2: -1.0, kappa: 1.0 };
        assert!(p2.r(10.0, 1.0, 0.0).is_none(), "方差<0 → None");
        let p3 = RGateParams { mu: 1.0, c: 2.0, sigma2: 3.0, kappa: 4.0 };
        let r = p3.r(1.0 * 30.0 + 2.0 * 10.0, 30.0, 10.0).unwrap();
        assert!(r.abs() < 1e-12);
    }

    #[test]
    fn calibrate_recovers_synthetic_parameters() {
        let (mu, c, sigma2, kappa): (f64, f64, f64, f64) = (1.5, 2.0, 3.0, 4.0);
        // T 与 n 不得共线（n=T/3 会使法方程奇异 → calibrate 判 None，这本身是设计行为）
        let grid = [(6.0, 2.0), (15.0, 4.0), (30.0, 9.0), (60.0, 25.0)];
        let mut samples = Vec::new();
        for (t, n) in grid {
            let mean = mu * t + c * n;
            let sd = (sigma2 * t + kappa * n).sqrt();
            samples.push((t, n, mean + sd));
            samples.push((t, n, mean - sd));
        }
        let p = calibrate_from_samples(&samples).expect("合成网格应可标定");
        assert!((p.mu - mu).abs() < 1e-9, "mu");
        assert!((p.c - c).abs() < 1e-9, "c");
        assert!((p.sigma2 - sigma2).abs() < 1e-9, "sigma2");
        assert!((p.kappa - kappa).abs() < 1e-9, "kappa");
        // 样本不足 / 退化 → None
        assert!(calibrate_from_samples(&[(1.0, 1.0, 1.0)]).is_none());
        assert!(calibrate_from_samples(&[(1.0, 1.0, 1.0), (1.0, 1.0, 2.0), (1.0, 1.0, 3.0)]).is_none());
    }
}
